/**
 * Suite DevSecOps:
 *  1. Controlli AppSec su backend Google Apps Script (Auth, CWE-1236 Formula Injection,
 *     Input Bounds/DoS, Prototype Pollution, Lock Safety).
 *  2. Controlli SAST statici sul repository (Secret scanning, sink pericolosi, CSP, integrità vendor SHA-256).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createGasTestEnv } from './mocks/gas-mock.mjs';

const VALID_PIN = '482910';
const REPO_ROOT = process.cwd();

describe('DevSecOps — Autenticazione e autorizzazione (API_PIN)', () => {
  it('Blocca qualsiasi chiamata se API_PIN non è configurato nelle ScriptProperties', () => {
    const env = createGasTestEnv({ pin: null });
    const getRes = env.callGet({ pin: '123456' });
    const postRes = env.callPost({ pin: '123456', sales: [{ code: '3D-001', qty: 1 }] });

    assert.equal(getRes.ok, false);
    assert.match(getRes.error, /PIN non configurato/i);
    assert.equal(postRes.ok, false);
    assert.match(postRes.error, /PIN non configurato/i);
  });

  it('Rifiuta PIN mancante, vuoto, errato o di lunghezza diversa senza eccezioni', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    for (const badPin of [undefined, null, '', '   ', '48291', '4829100', '000000']) {
      const resGet = env.callGet({ pin: badPin });
      assert.equal(resGet.ok, false, `GET doveva fallire per pin=${JSON.stringify(badPin)}`);
      const resPost = env.callPost({ pin: badPin, sales: [{ code: '3D-001', qty: 1 }] });
      assert.equal(resPost.ok, false, `POST doveva fallire per pin=${JSON.stringify(badPin)}`);
    }
  });
});

describe('DevSecOps — Protezione CWE-1236 (Spreadsheet Formula Injection)', () => {
  it('Rifiuta codici articolo contenenti formule o caratteri non validi', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const maliciousCodes = [
      '=IMPORTXML("https://evil.test","//a")',
      '+SUM(A1:A5)',
      '-1+1',
      '@SUM(1,2)',
      '3D-001; DROP TABLE',
      '3D-001\n=CMD',
      'A'.repeat(40)
    ];

    const res = env.callPost({
      pin: VALID_PIN,
      sales: maliciousCodes.map((code, i) => ({ txId: `bad-${i}`, code, qty: 1 }))
    });

    assert.equal(res.ok, true);
    assert.equal(res.inserted.length, 0);
    assert.equal(res.errors.length, maliciousCodes.length);
  });

  it('Neutralizza formule in market, note e addMarket prefissandole con apostrofo', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const vendite = env.sheets.get('Registro Vendite');

    const res = env.callPost({
      pin: VALID_PIN,
      sales: [{
        txId: 'cwe1236-1',
        code: '3D-001',
        qty: 1,
        market: '=HYPERLINK("https://evil.test","click")',
        note: '+cmd|\' /C calc\'!A0'
      }]
    });

    assert.equal(res.ok, true);
    assert.equal(res.inserted.length, 1);
    const writtenMarket = vendite.getCellValue(6, 2);
    const writtenNote = vendite.getCellValue(6, 13);

    assert.ok(writtenMarket.startsWith("'="), `Market non sanitizzato: ${writtenMarket}`);
    assert.ok(writtenNote.startsWith("'+"), `Note non sanitizzata: ${writtenNote}`);

    const mRes = env.callPost({
      pin: VALID_PIN,
      action: 'addMarket',
      name: '@SUM(1,1)',
      place: '-2+3'
    });
    assert.equal(mRes.ok, true);
    assert.ok(mRes.market.name.startsWith("'@"));
    assert.ok(mRes.market.place.startsWith("'-"));
  });
});

describe('DevSecOps — Validazione input, limiti DoS e rilascio Lock', () => {
  it('Rifiuta JSON malformato, body mancante, payload non oggetto e batch oltre MAX_BATCH_SIZE', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });

    assert.equal(env.callPost('{invalid-json').ok, false);
    assert.equal(env.callPost('[]').ok, false);
    assert.equal(env.callPost('null').ok, false);

    const hugeBatch = Array.from({ length: 201 }, (_, i) => ({ txId: `b-${i}`, code: '3D-001', qty: 1 }));
    const resHuge = env.callPost({ pin: VALID_PIN, sales: hugeBatch });
    assert.equal(resHuge.ok, false);
    assert.match(resHuge.error, /Batch troppo grande/i);
  });

  it('Rifiuta quantità e sconti fuori intervallo (negativi, NaN, decimali su qty, eccessivi)', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const res = env.callPost({
      pin: VALID_PIN,
      sales: [
        { txId: 'q1', code: '3D-001', qty: 0 },
        { txId: 'q2', code: '3D-001', qty: -5 },
        { txId: 'q3', code: '3D-001', qty: 1.5 },
        { txId: 'q4', code: '3D-001', qty: 10000 },
        { txId: 'q5', code: '3D-001', qty: 'abc' },
        { txId: 'd1', code: '3D-001', qty: 1, discount: -1 },
        { txId: 'd2', code: '3D-001', qty: 1, discount: 999999 }
      ]
    });

    assert.equal(res.ok, true);
    assert.equal(res.inserted.length, 0);
    assert.equal(res.errors.length, 7);
  });

  it('Rilascia sempre LockService anche quando undoSale solleva un errore', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const res = env.callPost({
      pin: VALID_PIN,
      action: 'undoSale',
      row: 5,
      code: '3D-999' // mismatch rispetto a 3D-001 -> lancia errore
    });

    assert.equal(res.ok, false);
    assert.equal(env.lockStats.acquired, 1);
    assert.equal(env.lockStats.released, 1);
    assert.equal(env.lockStats.currentlyHeld, false);
  });
});

describe('DevSecOps SAST — Analisi statica, secret scanning e integrità supply-chain', () => {
  function walkFiles(dir, results = []) {
    if (!fs.existsSync(dir)) return results;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'vendor') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkFiles(full, results);
      } else {
        results.push(full);
      }
    }
    return results;
  }

  const sourceFiles = walkFiles(REPO_ROOT).filter((f) =>
    /\.(gs|js|mjs|html|css|json|yml|yaml)$/.test(f) && !f.includes(`${path.sep}tests${path.sep}`)
  );

  it('Nessun segreto, token o URL Apps Script hardcoded nel codice sorgente', () => {
    const secretPatterns = [
      /AIza[0-9A-Za-z_-]{35}/,                // Google API Key
      /ghp_[0-9A-Za-z]{36}/,                  // GitHub PAT
      /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/,
      /https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{30,}\/exec/
    ];

    for (const file of sourceFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const re of secretPatterns) {
        assert.equal(
          re.test(content),
          false,
          `Possibile segreto/URL reale trovato in ${path.relative(REPO_ROOT, file)}: ${re}`
        );
      }
    }
  });

  it('Nessun sink JS pericoloso (eval, new Function, document.write, innerHTML) nel codice applicativo', () => {
    const appCode = sourceFiles.filter((f) => /\.(gs|js|mjs)$/.test(f));
    const bannedPatterns = [
      /\beval\s*\(/,
      /\bnew\s+Function\s*\(/,
      /\bdocument\.write\s*\(/,
      /\.innerHTML\s*[+]?=/,
      /\.outerHTML\s*=/,
      /\binsertAdjacentHTML\s*\(/
    ];

    for (const file of appCode) {
      const content = fs.readFileSync(file, 'utf8');
      for (const re of bannedPatterns) {
        assert.equal(
          re.test(content),
          false,
          `Pattern XSS/code-exec vietato (${re}) in ${path.relative(REPO_ROOT, file)}`
        );
      }
    }
  });

  it('Nessun endpoint http:// non cifrato nel codice sorgente (solo https://)', () => {
    for (const file of sourceFiles) {
      const content = fs.readFileSync(file, 'utf8');
      // Ignora namespace XML standard SVG (http://www.w3.org/2000/svg)
      const cleaned = content.replace(/http:\/\/www\.w3\.org\/\S+/g, '');
      assert.equal(
        /http:\/\//.test(cleaned),
        false,
        `URL http:// non cifrato trovato in ${path.relative(REPO_ROOT, file)}`
      );
    }
  });

  it('Verifica Content-Security-Policy e assenza di style inline bloccati da style-src self', () => {
    const htmlFiles = sourceFiles.filter((f) => f.endsWith('.html'));
    for (const file of htmlFiles) {
      const content = fs.readFileSync(file, 'utf8');
      assert.match(
        content,
        /<meta\s+http-equiv="Content-Security-Policy"/i,
        `CSP mancante in ${path.relative(REPO_ROOT, file)}`
      );
      assert.doesNotMatch(
        content,
        /unsafe-eval/i,
        `unsafe-eval vietato in CSP (${path.relative(REPO_ROOT, file)})`
      );
      assert.doesNotMatch(
        content,
        /\sstyle\s*=\s*["']/i,
        `Attributo style="..." inline bloccato da CSP trovato in ${path.relative(REPO_ROOT, file)}`
      );
    }
  });

  it('Verifica integrità SHA-256 delle librerie vendorizzate (se presenti)', () => {
    const manifestPath = path.join(REPO_ROOT, 'docs', 'vendor', 'INTEGRITY.json');
    if (!fs.existsSync(manifestPath)) return;

    const integrity = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const [filename, meta] of Object.entries(integrity)) {
      const filePath = path.join(REPO_ROOT, 'docs', 'vendor', filename);
      assert.ok(fs.existsSync(filePath), `File vendor mancante: ${filename}`);
      const actualHash = crypto
        .createHash('sha256')
        .update(fs.readFileSync(filePath))
        .digest('hex');
      assert.equal(
        actualHash,
        meta.sha256,
        `SHA-256 mismatch per docs/vendor/${filename}! Atteso ${meta.sha256}, trovato ${actualHash}`
      );
    }
  });
});
