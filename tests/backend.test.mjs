import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGasTestEnv } from './mocks/gas-mock.mjs';

const VALID_PIN = '482910';

describe('Backend Google Apps Script — Test funzionali e integrità foglio', () => {
  it('doGet?action=ping risponde ok:true con PIN valido', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const res = env.callGet({ pin: VALID_PIN, action: 'ping' });
    assert.equal(res.ok, true);
    assert.equal(res.action, 'ping');
    assert.equal(res.spreadsheetName, 'Gestione Mercatini 3D (Test)');
  });

  it('doGet bootstrap legge catalogo, mercatini, metodi pagamento e ultime vendite', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const res = env.callGet({ pin: VALID_PIN });

    assert.equal(res.ok, true);
    assert.equal(res.products.length, 4);
    assert.equal(res.products[0].code, '3D-001');
    assert.equal(res.products[0].remaining, 3);
    assert.equal(res.products[2].price, null);

    assert.equal(res.markets.length, 1);
    assert.equal(res.markets[0].name, 'Mercatino Natale 2026');

    assert.deepEqual(res.paymentMethods, ['Contanti', 'POS / Carta', 'Satispay', 'Bonifico', 'Altro']);
    assert.equal(res.recentSales.length, 1);
    assert.equal(res.recentSales[0].row, 5);
  });

  it('doPost registra vendita sulla prima riga libera (riga 6) lasciando INTATTE tutte le formule (D,E,G,I,J,K)', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const vendite = env.sheets.get('Registro Vendite');

    const res = env.callPost({
      pin: VALID_PIN,
      sales: [{
        txId: 'tx-001',
        date: '2026-12-08',
        market: 'Mercatino Natale 2026',
        code: '3d-001',
        qty: 2,
        discount: 0.5,
        payment: 'POS', // alias -> deve normalizzarsi in "POS / Carta"
        note: 'Cliente abituale'
      }]
    });

    assert.equal(res.ok, true);
    assert.equal(res.inserted.length, 1);
    assert.equal(res.inserted[0].row, 6);
    assert.equal(res.inserted[0].code, '3D-001');
    assert.equal(res.inserted[0].payment, 'POS / Carta');

    // Verifica colonne di input scritte
    assert.equal(vendite.getCellValue(6, 2), 'Mercatino Natale 2026');
    assert.equal(vendite.getCellValue(6, 3), '3D-001');
    assert.equal(vendite.getCellValue(6, 6), 2);
    assert.equal(vendite.getCellValue(6, 8), 0.5);
    assert.equal(vendite.getCellValue(6, 12), 'POS / Carta');
    assert.equal(vendite.getCellValue(6, 13), 'Cliente abituale');

    // Verifica CRITICA: le formule nelle colonne D(4), E(5), G(7), I(9), J(10), K(11) NON sono state toccate
    for (const formulaCol of [4, 5, 7, 9, 10, 11]) {
      assert.ok(
        vendite.getCellFormula(6, formulaCol),
        `Formula mancante nella colonna ${formulaCol} riga 6!`
      );
    }

    // Verifica rimanenza aggiornata dopo flush (9 prodotti - 6 iniziali - 2 venduti = 1)
    const prod1 = res.products.find((p) => p.code === '3D-001');
    assert.equal(prod1.remaining, 1);

    // Verifica rilascio del lock
    assert.equal(env.lockStats.acquired, 1);
    assert.equal(env.lockStats.released, 1);
    assert.equal(env.lockStats.currentlyHeld, false);
  });

  it('Idempotenza: sincronizzare due volte lo stesso txId non crea duplicati', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const sale = {
      txId: 'offline-sync-uuid-123',
      date: '2026-12-08',
      market: 'Mercatino Natale 2026',
      code: '3D-002',
      qty: 1,
      discount: 0,
      payment: 'Satispay'
    };

    const first = env.callPost({ pin: VALID_PIN, sales: [sale] });
    assert.equal(first.inserted.length, 1);
    assert.equal(first.skippedDuplicates.length, 0);

    const second = env.callPost({ pin: VALID_PIN, sales: [sale] });
    assert.equal(second.inserted.length, 0);
    assert.equal(second.skippedDuplicates.length, 1);
    assert.equal(second.skippedDuplicates[0].txId, 'offline-sync-uuid-123');
  });

  it('undoSale pulisce solo le celle di input e preserva tutte le formule + permette riutilizzo riga', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const vendite = env.sheets.get('Registro Vendite');

    const created = env.callPost({
      pin: VALID_PIN,
      sales: [{ txId: 'tx-undo', code: '3D-002', qty: 3, payment: 'Contanti' }]
    });
    const row = created.inserted[0].row;
    assert.equal(row, 6);

    const undone = env.callPost({
      pin: VALID_PIN,
      action: 'undoSale',
      row,
      code: '3D-002',
      txId: 'tx-undo'
    });
    assert.equal(undone.ok, true);
    assert.equal(vendite.getCellValue(6, 3), '');
    assert.equal(vendite.getCellValue(6, 6), '');

    // Le formule devono restare integre
    for (const formulaCol of [4, 5, 7, 9, 10, 11]) {
      assert.ok(vendite.getCellFormula(6, formulaCol));
    }

    // Rimanenza di 3D-002 torna a 12
    const prod2 = undone.products.find((p) => p.code === '3D-002');
    assert.equal(prod2.remaining, 12);

    // La vendita successiva riutilizza la riga 6
    const next = env.callPost({
      pin: VALID_PIN,
      sales: [{ txId: 'tx-undo', code: '3D-002', qty: 1, payment: 'Contanti' }]
    });
    assert.equal(next.inserted.length, 1);
    assert.equal(next.inserted[0].row, 6);
  });

  it('Espansione automatica: quando Registro Vendite si riempie, inserisce righe prima di TOTALI preservando formule e validazioni', () => {
    // Simuliamo un foglio piccolo con 3 righe dati (5, 6, 7) e TOTALI a riga 8
    const env = createGasTestEnv({ pin: VALID_PIN, salesRows: 3 });
    const vendite = env.sheets.get('Registro Vendite');
    assert.equal(vendite.getCellValue(8, 1), 'TOTALI');

    // Riga 5 è già occupata, quindi 6 e 7 sono libere; inseriamo 4 vendite per forzare l'espansione
    const res = env.callPost({
      pin: VALID_PIN,
      sales: [
        { txId: 'e1', code: '3D-001', qty: 1, payment: 'Contanti' },
        { txId: 'e2', code: '3D-002', qty: 1, payment: 'Contanti' },
        { txId: 'e3', code: '3D-001', qty: 1, payment: 'Satispay' },
        { txId: 'e4', code: '3D-002', qty: 1, payment: 'POS / Carta' }
      ]
    });

    assert.equal(res.ok, true);
    assert.equal(res.inserted.length, 4);
    // TOTALI deve essersi spostato da 8 a 58 (+50 righe)
    assert.equal(vendite.getCellValue(58, 1), 'TOTALI');
    // Le righe appena create devono avere le formule e la validazione di colonna L
    assert.ok(vendite.getCellFormula(8, 4));
    assert.ok(vendite.getCellFormula(8, 9));
    assert.ok(vendite.validations.get('8:12'));
  });

  it('addMarket aggiunge un nuovo mercatino senza duplicare quelli esistenti e senza toccare formule', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const mercatini = env.sheets.get('Mercatini & Spese');

    // Tentativo duplicato (case-insensitive)
    const dup = env.callPost({
      pin: VALID_PIN,
      action: 'addMarket',
      name: 'mercatino natale 2026'
    });
    assert.equal(dup.ok, true);
    assert.equal(dup.market.created, false);
    assert.equal(dup.markets.length, 1);

    // Nuovo mercatino
    const created = env.callPost({
      pin: VALID_PIN,
      action: 'addMarket',
      name: 'Fiera Primavera',
      date: '2027-04-12',
      place: 'Parco Centrale'
    });
    assert.equal(created.ok, true);
    assert.equal(created.market.created, true);
    assert.equal(created.market.row, 6);
    assert.equal(created.markets.length, 2);
    // Formule F, G, H intatte sulla riga 6
    assert.ok(mercatini.getCellFormula(6, 6));
    assert.ok(mercatini.getCellFormula(6, 7));
    assert.ok(mercatini.getCellFormula(6, 8));
  });

  it('Regressione D5: se D5 aveva testo fisso "Bradipo Articolato" senza formula, undoSale e recordSales ripristinano la formula e 3D-004 mostra "Squalo Articolato"', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const vendite = env.sheets.get('Registro Vendite');

    // Simula il bug esatto del foglio originale: D5 ha testo hardcoded invece della formula INDEX/MATCH
    vendite.setCellValue(5, 4, 'Bradipo Articolato');
    assert.equal(vendite.getCellFormula(5, 4), null);

    // 1. Annulla la riga 5 (3D-001): deve svuotare D5 ripristinando la formula
    const undone = env.callPost({
      pin: VALID_PIN,
      action: 'undoSale',
      row: 5,
      code: '3D-001'
    });
    assert.equal(undone.ok, true);
    assert.ok(vendite.getCellFormula(5, 4), 'La formula in D5 deve essere ripristinata dopo undoSale');
    assert.equal(vendite.getCellValue(5, 4), '', 'D5 deve svuotarsi quando C5 è vuota');

    // 2. Registra una nuova vendita 3D-004 che riutilizza la riga 5
    const sale = env.callPost({
      pin: VALID_PIN,
      sales: [{ txId: 'tx-squalo', date: '2026-12-06', market: 'Tussio', code: '3D-004', qty: 1, payment: 'Contanti' }]
    });
    assert.equal(sale.ok, true);
    assert.equal(sale.inserted[0].row, 5);
    assert.equal(vendite.getCellValue(5, 4), 'Squalo Articolato');
    assert.equal(sale.recentSales[0].code, '3D-004');
    assert.equal(sale.recentSales[0].name, 'Squalo Articolato');
  });

  it('riparaFormuleRegistroVendite ripara tutte le celle formula corrotte senza toccare le altre', () => {
    const env = createGasTestEnv({ pin: VALID_PIN, salesRows: 10 });
    const vendite = env.sheets.get('Registro Vendite');

    // Corrompe D5 (testo fisso) e G7 (valore fisso)
    vendite.setCellValue(5, 4, 'Bradipo Articolato');
    vendite.setCellValue(7, 7, 999);
    assert.equal(vendite.getCellFormula(5, 4), null);
    assert.equal(vendite.getCellFormula(7, 7), null);

    const repaired = env.context.riparaFormuleRegistroVendite();
    assert.equal(repaired, 2);
    assert.match(vendite.getCellFormula(5, 4), /INDEX\('Catalogo & Magazzino'!\$B\$6:\$B\$125/);
    assert.match(vendite.getCellFormula(7, 7), /INDEX\('Catalogo & Magazzino'!\$J\$6:\$J\$125/);
    assert.notEqual(vendite.getCellValue(5, 4), '#ERROR!');
    assert.notEqual(vendite.getCellValue(7, 7), '#ERROR!');
  });

  it('Regressione locale it_IT (#ERROR! + riga 6 cancellata): doGet bootstrap auto-ripara sia #ERROR! che righe svuotate usando punto e virgola', () => {
    const env = createGasTestEnv({ pin: VALID_PIN, salesRows: 10, locale: 'it_IT' });
    const vendite = env.sheets.get('Registro Vendite');

    // Simula lo stato reale del foglio: riga 5 con formule US (virgole -> #ERROR! in it_IT)
    for (const col of [4, 5, 7, 9, 10, 11]) {
      vendite.setCellFormula(5, col, '=IF(C5="","",I5-J5)');
      assert.equal(vendite.getCellValue(5, col), '#ERROR!');
    }
    vendite.setCellValue(5, 2, 'Stiffe');
    vendite.setCellValue(5, 3, '3D-001');
    vendite.setCellValue(5, 6, 1);

    // E riga 6 cancellata a mano (tutte le formule assenti)
    for (const col of [4, 5, 7, 9, 10, 11]) {
      vendite.clearCellValue(6, col);
      assert.equal(vendite.getCellFormula(6, col), null);
    }

    // Basta una chiamata bootstrap (es. pulsante "Aggiorna" nella PWA) per auto-guarire tutto!
    const res = env.callGet({ pin: VALID_PIN });
    assert.equal(res.ok, true);
    assert.equal(res.recentSales.length, 1);
    assert.equal(res.recentSales[0].code, '3D-001');
    assert.equal(res.recentSales[0].name, 'Bradipo Articolato');
    assert.equal(res.recentSales[0].total, 3);

    for (const r of [5, 6]) {
      for (const col of [4, 5, 7, 9, 10, 11]) {
        assert.ok(vendite.getCellFormula(r, col), `Formula mancante in (${r},${col})`);
        assert.notEqual(vendite.getCellValue(r, col), '#ERROR!', `#ERROR! rimasto in (${r},${col})`);
      }
    }
  });

  it('Fallback locale-aware: anche se TUTTE le righe sono state cancellate, genera formule valide con ";" in it_IT e "," in en_US', () => {
    for (const locale of ['it_IT', 'en_US']) {
      const env = createGasTestEnv({ pin: VALID_PIN, salesRows: 4, locale });
      const vendite = env.sheets.get('Registro Vendite');
      for (let r = 5; r <= 8; r++) {
        for (const col of [4, 5, 7, 9, 10, 11]) {
          vendite.clearCellValue(r, col);
        }
      }
      const repaired = env.context.riparaFormuleRegistroVendite();
      assert.equal(repaired, 24);
      assert.equal(vendite.getCellValue(5, 4), 'Bradipo Articolato');
      assert.notEqual(vendite.getCellValue(5, 9), '#ERROR!');
    }
  });

  it('Regressione fuso orario (.xlsx America/Los_Angeles vs script Europe/Rome): non scala mai la data al giorno prima e riallinea le date .625', () => {
    const env = createGasTestEnv({
      pin: VALID_PIN,
      salesRows: 10,
      locale: 'it_IT',
      spreadsheetTz: 'America/Los_Angeles',
      scriptTz: 'Europe/Rome'
    });
    const vendite = env.sheets.get('Registro Vendite');

    // 1. Nuova vendita registrata il 2026-12-07: deve restare 2026-12-07 (mai 2026-12-06!)
    const saleRes = env.callPost({
      pin: VALID_PIN,
      sales: [{ txId: 'tz-1', date: '2026-12-07', market: 'Stiffe', code: '3D-001', qty: 1, payment: 'Contanti' }]
    });
    assert.equal(saleRes.ok, true);
    assert.equal(saleRes.inserted[0].date, '2026-12-07');
    assert.equal(saleRes.recentSales[0].date, '2026-12-07');

    // 2. Simula una vecchia data corrotta (2026-12-07 00:00 Europe/Rome = 2026-12-06 15:00 PST -> 46362.625)
    const shiftedDate = new Date('2026-12-06T23:00:00Z'); // mezzanotte CET del 07/12/2026
    vendite.setCellValue(5, 1, shiftedDate);
    assert.equal(env.callGet({ pin: VALID_PIN }).recentSales.find((s) => s.row === 5).date, '2026-12-06');

    // Eseguendo riparaFormuleRegistroVendite, la data .625 torna esattamente 2026-12-07!
    env.context.riparaFormuleRegistroVendite();
    assert.equal(env.callGet({ pin: VALID_PIN }).recentSales.find((s) => s.row === 5).date, '2026-12-07');
  });
  it('Limite giacenza: vendere più pezzi di quelli disponibili viene rifiutato (INSUFFICIENT_STOCK), nessuna riga scritta, rimanenza mai negativa', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const vendite = env.sheets.get('Registro Vendite');

    // 3D-001 ha 3 rimanenti: chiedere 11 deve fallire
    const res = env.callPost({
      pin: VALID_PIN,
      sales: [{ txId: 'stock-1', code: '3D-001', qty: 11, payment: 'Contanti' }]
    });
    assert.equal(res.ok, true);
    assert.equal(res.inserted.length, 0);
    assert.equal(res.errors.length, 1);
    assert.equal(res.errors[0].codeError, 'INSUFFICIENT_STOCK');
    assert.equal(res.errors[0].available, 3);
    assert.equal(vendite.getCellValue(6, 3), '', 'Nessuna riga deve essere scritta');
    assert.equal(res.products.find((p) => p.code === '3D-001').remaining, 3);

    // Nessun prodotto può avere rimanenza negativa
    for (const p of res.products) {
      if (p.remaining !== null) assert.ok(p.remaining >= 0, `Rimanenza negativa per ${p.code}`);
    }
  });

  it('Limite giacenza: vendere esattamente il disponibile funziona, la vendita successiva è OUT_OF_STOCK e il retry idempotente resta duplicato', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });

    const first = env.callPost({
      pin: VALID_PIN,
      sales: [{ txId: 'ex-1', code: '3D-001', qty: 3, payment: 'Contanti' }]
    });
    assert.equal(first.inserted.length, 1);
    assert.equal(first.products.find((p) => p.code === '3D-001').remaining, 0);

    const second = env.callPost({
      pin: VALID_PIN,
      sales: [{ txId: 'ex-2', code: '3D-001', qty: 1, payment: 'Contanti' }]
    });
    assert.equal(second.inserted.length, 0);
    assert.equal(second.errors[0].codeError, 'OUT_OF_STOCK');
    assert.equal(second.products.find((p) => p.code === '3D-001').remaining, 0);

    // Il retry della prima vendita (stesso txId) NON deve diventare un errore
    const retry = env.callPost({
      pin: VALID_PIN,
      sales: [{ txId: 'ex-1', code: '3D-001', qty: 3, payment: 'Contanti' }]
    });
    assert.equal(retry.skippedDuplicates.length, 1);
    assert.equal(retry.errors.length, 0);
  });

  it('Limite giacenza nello stesso batch: due vendite che insieme superano il disponibile -> la seconda viene rifiutata', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const res = env.callPost({
      pin: VALID_PIN,
      sales: [
        { txId: 'b-1', code: '3D-001', qty: 2, payment: 'Contanti' },
        { txId: 'b-2', code: '3D-001', qty: 2, payment: 'Contanti' }
      ]
    });
    assert.equal(res.inserted.length, 1);
    assert.equal(res.errors.length, 1);
    assert.equal(res.errors[0].codeError, 'INSUFFICIENT_STOCK');
    assert.equal(res.errors[0].available, 1);
    assert.equal(res.products.find((p) => p.code === '3D-001').remaining, 1);
  });

  it('Articoli senza Qtà Prodotta ("Da inserire") restano vendibili senza limite', () => {
    const env = createGasTestEnv({ pin: VALID_PIN });
    const res = env.callPost({
      pin: VALID_PIN,
      sales: [{ txId: 'free-1', code: '3D-003', qty: 20, payment: 'Contanti' }]
    });
    assert.equal(res.inserted.length, 1);
    assert.equal(res.errors.length, 0);
  });

  it('Nuovo mercatino: la data scelta dall\'utente viene scritta sul foglio (anche futura/passata), non quella di oggi', () => {
    const env = createGasTestEnv({ pin: VALID_PIN, locale: 'it_IT', spreadsheetTz: 'America/Los_Angeles', scriptTz: 'Europe/Rome' });
    const created = env.callPost({
      pin: VALID_PIN,
      action: 'addMarket',
      name: 'Stiffe',
      date: '2027-03-21',
      place: 'Stiffe (AQ)'
    });
    assert.equal(created.market.created, true);
    assert.equal(created.market.date, '2027-03-21');
    assert.equal(created.markets.find((m) => m.name === 'Stiffe').date, '2027-03-21');
  });

  it('PWA: il form "nuovo mercatino" ha un campo data obbligatorio e app.js usa la data scelta (non todayIsoLocal) per addMarket', async () => {
    const fs = await import('node:fs');
    const html = fs.readFileSync('docs/index.html', 'utf8');
    assert.match(html, /<input id="new-market-date" type="date"[^>]*required/);
    const js = fs.readFileSync('docs/js/app.js', 'utf8');
    assert.match(js, /date: marketDate/);
    assert.doesNotMatch(js, /api\.addMarket\([\s\S]{0,120}date: todayIsoLocal\(\)/);
  });

  it('syncMarketCatalog (allineaCatalogoMercatini): espande foglio da 20 a 21 colonne (Col U Mercatino), allinea i 31 prodotti, archivia i non-mercatino senza cancellarli, preserva Qtà Prodotta/formule ed è idempotente', () => {
    const env = createGasTestEnv({ pin: VALID_PIN, locale: 'it_IT' });
    const catalogo = env.sheets.get('Catalogo & Magazzino');
    assert.equal(catalogo.getMaxColumns(), 20);

    // Aggiungiamo sul foglio anche articoli non da mercatino (es. T-Rex 3D-009, Mucca 3D-012, Fiocco neve 3D-029)
    catalogo.setCellValue(10, 1, '3D-009');
    catalogo.setCellValue(10, 2, 'T-Rex Articolato');
    catalogo.setCellValue(10, 12, 2); // Qtà prodotta = 2
    catalogo.setCellValue(11, 1, '3D-012');
    catalogo.setCellValue(11, 2, 'Mucca Articolata');
    catalogo.setCellValue(12, 1, '3D-029');
    catalogo.setCellValue(12, 2, 'Orecchini Fiocco di Neve (Paio)');

    // Prima di syncMarketCatalog tutti i 7 articoli sono visibili (retrocompatibilità foglio a 20 colonne)
    const before = env.callGet({ pin: VALID_PIN });
    assert.equal(before.products.length, 7);

    // Eseguiamo syncMarketCatalog via POST API
    const synced = env.callPost({ pin: VALID_PIN, action: 'syncMarketCatalog' });
    assert.equal(synced.ok, true);
    assert.equal(catalogo.getMaxColumns(), 21);
    assert.equal(catalogo.getCellValue(5, 21), 'Mercatino');
    assert.equal(synced.products.length, 31);
    assert.equal(synced.sync.activeCount, 31);
    assert.equal(synced.sync.archivedCount, 3);

    // Verifica che la Qtà Prodotta esistente su 3D-001 (9) e 3D-009 (2) NON sia stata toccata
    assert.equal(catalogo.getCellValue(6, 12), 9);
    assert.equal(catalogo.getCellValue(10, 12), 2);
    assert.equal(catalogo.getCellValue(10, 21), 'No');
    assert.equal(catalogo.getCellValue(11, 21), 'No');
    assert.equal(catalogo.getCellValue(12, 21), 'No');

    // Verifica prezzi confermati e assenza di Coniglio / Mucca / Tigre / T-Rex
    const byCode = new Map(synced.products.map((p) => [p.code, p]));
    assert.equal(byCode.get('3D-015').price, 4);  // Pallina con iniziale
    assert.equal(byCode.get('3D-017').price, 4);  // Pallina Grinch multicolore
    assert.equal(byCode.get('3D-023').price, 8);  // Presepe Grande
    assert.equal(byCode.get('3D-069').price, 5);  // Presepe Piccolo
    assert.equal(byCode.get('3D-042').price, 12); // Porta Foto Mamma
    assert.equal(byCode.get('3D-073').price, 10); // Porta Foto Nonni
    assert.equal(byCode.get('3D-057').price, 8);  // Tris con Scatola
    assert.equal(byCode.get('3D-025').price, 10); // Portatovaglioli Grande
    assert.equal(byCode.get('3D-070').price, 5);  // Portatovaglioli Piccolo
    assert.equal(byCode.get('3D-058').price, 6);  // Reggi Telefono Scrivania
    assert.equal(byCode.get('3D-059').price, 5);  // Reggi Telefono Viaggio
    assert.equal(byCode.get('3D-071').price, 5);  // Orecchini Grinch
    assert.equal(byCode.get('3D-028').price, 3);  // Orecchini Mandala
    assert.equal(byCode.get('3D-030').price, 3);  // Orecchini Zampetta
    assert.equal(byCode.get('3D-039').price, 4);  // Segnalibro Loch Ness
    assert.equal(byCode.get('3D-072').price, 3);  // Portachiavi One Piece Luffy
    assert.equal(byCode.get('3D-003').price, 3);  // Apina Flexi 3€
    assert.equal(byCode.get('3D-011').price, 3);  // Dinosauro Mini Flexi 3€
    assert.equal(byCode.has('3D-009'), false);
    assert.equal(byCode.has('3D-012'), false);
    assert.equal(synced.products.some((p) => /conigli/i.test(p.name)), false);

    // Verifica idempotenza eseguendolo una seconda volta (0 nuovi inserimenti duplicati!)
    const syncedAgain = env.callPost({ pin: VALID_PIN, action: 'syncMarketCatalog' });
    assert.equal(syncedAgain.ok, true);
    assert.equal(syncedAgain.products.length, 31);
    assert.equal(syncedAgain.sync.insertedCount, 0);
    assert.equal(syncedAgain.sync.updatedCount, 31);

    // Anche per un articolo archiviato (3D-009 con 2 pz), recordSales controlla comunque lo stock!
    const archSale = env.callPost({
      pin: VALID_PIN,
      sales: [{ txId: 'arch-over', code: '3D-009', qty: 5, payment: 'Contanti' }]
    });
    assert.equal(archSale.inserted.length, 0);
    assert.equal(archSale.errors[0].codeError, 'INSUFFICIENT_STOCK');
  });
});


