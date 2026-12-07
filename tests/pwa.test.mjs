import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createStore,
  extractProductCode,
  computeSaleTotal,
  getMaxPurchasableQty
} from '../docs/js/store.js';
import { createApiClient, isValidAppsScriptUrl } from '../docs/js/api.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
}

describe('PWA Store — Parsing QR, calcolo totali, coda offline e rimanenze ottimistiche', () => {
  it('extractProductCode normalizza codici puri, spazi, minuscole, URL con ?code= e rifiuta injection', () => {
    assert.equal(extractProductCode('3d-001'), '3D-001');
    assert.equal(extractProductCode('  3D-042  '), '3D-042');
    assert.equal(extractProductCode('https://example.org/?code=3d-007'), '3D-007');
    assert.equal(extractProductCode('=IMPORTXML("https://evil.test","/")'), '');
    assert.equal(extractProductCode('<script>alert(1)</script>'), '');
    assert.equal(extractProductCode('A'.repeat(40)), '');
  });

  it('computeSaleTotal calcola correttamente con sconti e non scende sotto zero', () => {
    assert.equal(computeSaleTotal(3, 2, 0), 6);
    assert.equal(computeSaleTotal(3, 2, 1.5), 4.5);
    assert.equal(computeSaleTotal(3, 1, 10), 0);
    assert.equal(computeSaleTotal(null, 2, 0), null);
  });

  it('Aggiorna le rimanenze in modo ottimistico quando ci sono vendite in coda offline', () => {
    const store = createStore(createMemoryStorage());
    store.saveCatalogState({
      products: [
        { code: '3D-001', name: 'Bradipo', price: 3, produced: 9, sold: 4, remaining: 5, minStock: 4, stockStatus: 'Disponibile' },
        { code: '3D-002', name: 'Camaleonte', price: 3, produced: 10, sold: 9, remaining: 1, minStock: 4, stockStatus: 'Ristampare' }
      ]
    });

    // Vendo 2 pezzi di 3D-001 offline -> rimanenza scende a 3 (<= minStock 4 -> "Ristampare")
    const e1 = store.enqueueSale({ code: '3D-001', qty: 2, payment: 'Contanti' });
    // Vendo 1 pezzo di 3D-002 offline -> rimanenza scende a 0 -> "Esaurito"
    const e2 = store.enqueueSale({ code: '3D-002', qty: 1, payment: 'Satispay' });

    const p1 = store.findProductByCode('3D-001');
    const p2 = store.findProductByCode('3D-002');
    assert.equal(p1.remaining, 3);
    assert.equal(p1.pendingQty, 2);
    assert.equal(p1.stockStatus, 'Ristampare');
    assert.equal(p2.remaining, 0);
    assert.equal(p2.stockStatus, 'Esaurito');

    // Dopo la sync rimuoviamo e1 dalla coda
    store.removePendingByTxIds([e1.txId]);
    assert.equal(store.getPendingQueue().length, 1);
    assert.equal(store.getPendingQueue()[0].txId, e2.txId);
    assert.equal(store.findProductByCode('3D-001').remaining, 5);
  });

  it('Evita duplicati in coda locale se lo stesso txId viene accodato due volte', () => {
    const store = createStore(createMemoryStorage());
    store.enqueueSale({ txId: 'tx_dup_1', code: '3D-001', qty: 1, payment: 'Contanti' });
    store.enqueueSale({ txId: 'tx_dup_1', code: '3D-001', qty: 1, payment: 'Contanti' });
    assert.equal(store.getPendingQueue().length, 1);
  });

  it('getMaxPurchasableQty: mai negativa, 999 se la giacenza non è impostata', () => {
    assert.equal(getMaxPurchasableQty({ remaining: 9 }), 9);
    assert.equal(getMaxPurchasableQty({ remaining: 0 }), 0);
    assert.equal(getMaxPurchasableQty({ remaining: -3 }), 0);
    assert.equal(getMaxPurchasableQty({ remaining: null }), 999);
    assert.equal(getMaxPurchasableQty(null), 999);
  });

  it('enqueueSale NON permette di superare la giacenza (11 bradipi con 9 disponibili) né sommando vendite in coda', () => {
    const store = createStore(createMemoryStorage());
    store.saveCatalogState({
      products: [
        { code: '3D-001', name: 'Bradipo', price: 3, produced: 9, sold: 0, remaining: 9, minStock: 4, stockStatus: 'Disponibile' },
        { code: '3D-009', name: 'Senza stock', price: 3, produced: null, sold: 0, remaining: null, minStock: 4, stockStatus: 'Da inserire' }
      ]
    });

    assert.throws(() => store.enqueueSale({ code: '3D-001', qty: 11, payment: 'Contanti' }), /massimo 9/i);
    assert.equal(store.getPendingQueue().length, 0);

    store.enqueueSale({ code: '3D-001', qty: 6, payment: 'Contanti' });
    assert.throws(() => store.enqueueSale({ code: '3D-001', qty: 4, payment: 'Contanti' }), /massimo 3/i);
    store.enqueueSale({ code: '3D-001', qty: 3, payment: 'Contanti' });
    assert.equal(store.findProductByCode('3D-001').remaining, 0);
    assert.throws(() => store.enqueueSale({ code: '3D-001', qty: 1, payment: 'Contanti' }), /esaurito/i);

    // Articolo senza giacenza impostata: resta vendibile
    store.enqueueSale({ code: '3D-009', qty: 50, payment: 'Contanti' });
    assert.equal(store.getPendingQueue().length, 3);
  });
});

describe('PWA API Client — Sicurezza URL, CORS-safe POST e gestione errori', () => {
  const VALID_URL = 'https://script.google.com/macros/s/AKfycbTestMockDeploymentId123/exec';

  it('isValidAppsScriptUrl accetta solo URL HTTPS Google Apps Script /exec', () => {
    assert.equal(isValidAppsScriptUrl(VALID_URL), true);
    assert.equal(isValidAppsScriptUrl('http://script.google.com/macros/s/abc/exec'), false);
    assert.equal(isValidAppsScriptUrl('https://evil.example.com/macros/s/abc/exec'), false);
    assert.equal(isValidAppsScriptUrl('https://script.google.com/macros/s/abc/dev'), false);
    assert.equal(isValidAppsScriptUrl('javascript:alert(1)'), false);
  });

  it('recordSales invia POST con Content-Type text/plain;charset=utf-8 per evitare CORS preflight', async () => {
    let capturedUrl = null;
    let capturedOptions = null;

    const api = createApiClient({
      fetchFn: async (url, options) => {
        capturedUrl = url;
        capturedOptions = options;
        return {
          status: 200,
          text: async () => JSON.stringify({ ok: true, inserted: [{ row: 6, txId: 't1' }], products: [], recentSales: [] })
        };
      }
    });

    const res = await api.recordSales(VALID_URL, '482910', [{ txId: 't1', code: '3D-001', qty: 1 }]);
    assert.equal(res.ok, true);
    assert.equal(capturedUrl, VALID_URL);
    assert.equal(capturedOptions.method, 'POST');
    assert.equal(capturedOptions.headers['Content-Type'], 'text/plain;charset=utf-8');
    const body = JSON.parse(capturedOptions.body);
    assert.equal(body.pin, '482910');
    assert.equal(body.action, 'recordSales');
    assert.equal(body.sales.length, 1);
  });

  it('Rifiuta di inviare il PIN verso host non autorizzati', async () => {
    let fetchCalled = false;
    const api = createApiClient({
      fetchFn: async () => {
        fetchCalled = true;
        throw new Error('Non deve mai chiamare fetch!');
      }
    });

    await assert.rejects(
      () => api.ping('https://attacker.example/steal', '482910'),
      /URL Apps Script non valido/i
    );
    assert.equal(fetchCalled, false);
  });
});

describe('PWA Scanner — Debounce anti-letture multiple', () => {
  it('Ignora lo stesso codice durante il cooldown e accetta subito codici diversi o dopo cooldown', async () => {
    const { createScanDebouncer } = await import('../docs/js/scanner.js');
    let now = 1000;
    const debouncer = createScanDebouncer({ cooldownMs: 1500, nowFn: () => now });

    assert.equal(debouncer.accept('3d-001'), '3D-001');
    now = 1500;
    assert.equal(debouncer.accept('3D-001'), null); // dentro cooldown
    assert.equal(debouncer.accept('3D-002'), '3D-002'); // codice diverso accettato subito
    now = 3500;
    assert.equal(debouncer.accept('3D-002'), '3D-002'); // passato cooldown -> accettato
    assert.equal(debouncer.accept('=EVIL()'), null); // codice malevolo rifiutato
  });
});

describe('PWA Offline — Coerenza Manifest e Service Worker', () => {
  it('Tutte le icone dichiarate in docs/manifest.json esistono su disco', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const manifest = JSON.parse(fs.readFileSync(path.resolve('docs/manifest.json'), 'utf8'));
    assert.ok(manifest.icons.length >= 2);
    for (const icon of manifest.icons) {
      const target = path.resolve('docs', icon.src);
      assert.ok(fs.existsSync(target), `Icona manifest mancante: ${icon.src}`);
    }
  });

  it('Tutti gli asset in PRECACHE_ASSETS di docs/sw.js esistono in docs/', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const swCode = fs.readFileSync(path.resolve('docs/sw.js'), 'utf8');
    const match = swCode.match(/PRECACHE_ASSETS\s*=\s*\[([\s\S]*?)\]/);
    assert.ok(match, 'PRECACHE_ASSETS non trovato in docs/sw.js');
    const entries = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.ok(entries.length >= 8);
    for (const rel of entries) {
      if (rel === './') continue;
      const target = path.resolve('docs', rel);
      assert.ok(fs.existsSync(target), `Asset SW precache mancante: ${rel}`);
    }
  });

  it('La libreria vendorizzata qrcode.js genera matrici QR valide per i codici articolo (es. 3D-001)', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const vm = await import('node:vm');
    const src = fs.readFileSync(path.resolve('docs/vendor/qrcode.js'), 'utf8');
    const sandbox = {};
    vm.runInNewContext(src, sandbox);
    assert.equal(typeof sandbox.qrcode, 'function');

    const qr = sandbox.qrcode(0, 'M');
    qr.addData('3D-001');
    qr.make();
    assert.ok(qr.getModuleCount() >= 21);
    assert.equal(qr.isDark(0, 0), true); // angolo del finder pattern sempre scuro
  });

  it('Il dataset Demo ha codici validi, mercatini e metodi di pagamento allineati al foglio Google', async () => {
    const { DEMO_DATASET } = await import('../docs/js/demo-data.js');
    assert.ok(DEMO_DATASET.products.length >= 8);
    assert.ok(DEMO_DATASET.markets.length >= 1);
    assert.deepEqual(DEMO_DATASET.paymentMethods, ['Contanti', 'POS / Carta', 'Satispay', 'Bonifico', 'Altro']);
    for (const p of DEMO_DATASET.products) {
      assert.equal(extractProductCode(p.code), p.code);
      assert.equal(typeof p.price, 'number');
    }
  });
});
