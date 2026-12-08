import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createStore,
  extractProductCode,
  computeSaleTotal,
  computeCartTotals,
  formatOperatorNote,
  encodeTeamPairingPayload,
  parseTeamPairingPayload,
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

  it('Carrello multi-articolo: scala le rimanenze in tempo reale, unisce righe identiche, blocca eccessi di giacenza e fa checkout atomico con sconto extra ripartito al centesimo', () => {
    const store = createStore(createMemoryStorage());
    store.saveCatalogState({
      products: [
        { code: '3D-001', name: 'Bradipo', price: 3, produced: 9, sold: 6, remaining: 3, minStock: 4, stockStatus: 'Ristampare' },
        { code: '3D-004', name: 'Squalo', price: 4, produced: 10, sold: 5, remaining: 5, minStock: 4, stockStatus: 'Disponibile' }
      ]
    });

    // Aggiungo 1 Bradipo e poi altri 1 Bradipo senza note -> si fondono in una sola riga da 2
    store.addToCart({ code: '3D-001', qty: 1 });
    store.addToCart({ code: '3D-001', qty: 1 });
    assert.equal(store.getCart().items.length, 1);
    assert.equal(store.getCart().items[0].qty, 2);

    // Rimanenza ottimistica di 3D-001 scende subito da 3 a 1 (cartQty = 2)
    const liveBradipo = store.findProductByCode('3D-001');
    assert.equal(liveBradipo.remaining, 1);
    assert.equal(liveBradipo.cartQty, 2);

    // Provare ad aggiungerne altri 2 (o portare la riga a 4) deve fallire perché ne resta solo 1!
    assert.throws(() => store.addToCart({ code: '3D-001', qty: 2 }), /massimo 1/i);
    const bradipoItemId = store.getCart().items[0].id;
    assert.throws(() => store.updateCartItemQty(bradipoItemId, 4), /massimo 3/i);

    // Aggiungo 1 Squalo con nota personalizzata (2×3€ + 1×4€ = 10€) e applico sconto scontrino di 1,50 € -> totale 8,50 €
    store.addToCart({ code: '3D-004', qty: 1, note: 'Blu metallizzato' });
    store.setCartMeta({ cartDiscount: 1.5, cartNote: 'Pacchetto regalo' });

    const summary = computeCartTotals(store.getCart());
    assert.equal(summary.itemsCount, 3);
    assert.equal(summary.linesSubtotal, 10);
    assert.equal(summary.extraDiscount, 1.5);
    assert.equal(summary.grandTotal, 8.5);

    // Checkout atomico del carrello
    const entries = store.checkoutCart({
      date: '2026-12-08',
      market: 'Stiffe',
      payment: 'POS / Carta'
    });

    assert.equal(entries.length, 2);
    assert.equal(store.getCart().items.length, 0, 'Il carrello deve svuotarsi dopo il checkout');
    assert.equal(store.getPendingQueue().length, 2, 'Le righe devono finire in coda vendite');

    // Verifica che la somma degli sconti ripartiti sia esattamente 1.50 € e il totale netto sia 8.50 €
    const totalDiscount = Math.round(entries.reduce((s, e) => s + e.discount, 0) * 100) / 100;
    const totalNet = Math.round(
      entries.reduce((s, e) => s + computeSaleTotal(e.unitPrice, e.qty, e.discount), 0) * 100
    ) / 100;
    assert.equal(totalDiscount, 1.5);
    assert.equal(totalNet, 8.5);
    assert.equal(entries[0].note, 'Pacchetto regalo');
    assert.equal(entries[1].note, 'Blu metallizzato · Pacchetto regalo');

    // La rimanenza ottimistica dopo il passaggio da carrello a coda resta identica (1 Bradipo, 4 Squali)
    assert.equal(store.findProductByCode('3D-001').remaining, 1);
    assert.equal(store.findProductByCode('3D-004').remaining, 4);
  });

  it('UI Mercatino & Carrello: avviso mercatino presente in HTML e guardia ensureMarketSelected attiva sia su vendita singola che su carrello', async () => {
    const fs = await import('node:fs');
    const html = fs.readFileSync('docs/index.html', 'utf8');
    const js = fs.readFileSync('docs/js/app.js', 'utf8');

    assert.match(html, /id="no-market-warning"/);
    assert.match(html, /id="cart-card"/);
    assert.match(html, /id="btn-add-to-cart"/);
    assert.match(js, /async function handleCheckoutCart[\s\S]{0,160}if \(!ensureMarketSelected\(\)\) return;/);
    assert.match(js, /async function handleRecordSale[\s\S]{0,160}if \(!ensureMarketSelected\(\)\) return;/);
  });

  it('Team multi-operatore: firma automaticamente le note con [Operatore], sanifica tentativi di injection e non duplica il tag', () => {
    assert.equal(formatOperatorNote('Marco', ''), '[Marco]');
    assert.equal(formatOperatorNote('Marco', 'Colore verde'), '[Marco] Colore verde');
    assert.equal(formatOperatorNote('Marco', '[Marco] Colore verde'), '[Marco] Colore verde');
    assert.equal(formatOperatorNote('=SUM(A1)[Giulia]', 'Regalo'), '[SUM(A1)Giulia] Regalo');

    const store = createStore(createMemoryStorage());
    store.saveSettings({ operatorName: 'Giulia' });
    store.saveCatalogState({
      products: [{ code: '3D-001', name: 'Bradipo', price: 3, produced: 9, sold: 0, remaining: 9, minStock: 4, stockStatus: 'Disponibile' }]
    });

    const single = store.enqueueSale({ code: '3D-001', qty: 1, payment: 'Contanti', note: 'Fiocco rosso' });
    assert.equal(single.note, '[Giulia] Fiocco rosso');

    store.addToCart({ code: '3D-001', qty: 2 });
    const cartEntries = store.checkoutCart({ market: 'Stiffe', payment: 'Satispay' });
    assert.equal(cartEntries[0].note, '[Giulia]');
  });

  it('Team QR Pairing DevSecOps: codifica/decodifica solo URL HTTPS Apps Script /exec validi e rifiuta host malevoli o payload alterati', () => {
    const validUrl = 'https://script.google.com/macros/s/AKfycbTeamDeploy123/exec';
    const qrPayload = encodeTeamPairingPayload({
      apiUrl: validUrl,
      pin: '482910',
      activeMarket: 'Stiffe'
    });

    // Non deve mai essere confuso con un codice articolo
    assert.equal(extractProductCode(qrPayload), '');

    const decoded = parseTeamPairingPayload(qrPayload);
    assert.deepEqual(decoded, {
      apiUrl: validUrl,
      pin: '482910',
      activeMarket: 'Stiffe'
    });

    // Rifiuta URL di phishing / esfiltrazione PIN
    assert.throws(() => encodeTeamPairingPayload({ apiUrl: 'https://evil.example/macros/s/abc/exec', pin: '1234' }));
    const forged = JSON.stringify({
      v: 1,
      type: 'm3d_pair',
      u: 'https://attacker.example/macros/s/AKfycb123/exec',
      p: '482910',
      m: 'Stiffe'
    });
    assert.equal(parseTeamPairingPayload(forged), null);
    assert.equal(parseTeamPairingPayload('3D-001'), null);
  });

  it('Auto-aggiornamento giacenze e UI Team presenti in index.html e app.js con scadenza automatica QR', async () => {
    const fs = await import('node:fs');
    const html = fs.readFileSync('docs/index.html', 'utf8');
    const js = fs.readFileSync('docs/js/app.js', 'utf8');

    assert.match(html, /id="input-operator-name"/);
    assert.match(html, /id="toggle-auto-refresh"/);
    assert.match(html, /id="btn-show-team-qr"/);
    assert.match(html, /id="btn-scan-team-qr"/);
    assert.match(html, /id="catalog-sync-pill"/);
    assert.match(html, /src="\.\/vendor\/qrcode\.js"/);
    assert.match(js, /async function runBackgroundStockRefresh\(\)/);
    assert.match(js, /TEAM_QR_TTL_SEC = 60/);
  });

  it('Scansione Continua a Raffica -> Carrello: persiste impostazione, somma +1 a raffica fino al limite giacenza e collega HUD e barra rapida', async () => {
    const store = createStore(createMemoryStorage());
    assert.equal(store.getSettings().burstCartMode, false);
    store.saveSettings({ burstCartMode: true });
    assert.equal(store.getSettings().burstCartMode, true);

    store.saveCatalogState({
      products: [
        { code: '3D-001', name: 'Bradipo', price: 3, produced: 9, sold: 7, remaining: 2, minStock: 4, stockStatus: 'Ristampare' },
        { code: '3D-004', name: 'Squalo', price: 4, produced: 10, sold: 0, remaining: 10, minStock: 4, stockStatus: 'Disponibile' }
      ]
    });

    // Sequenza raffica stile supermercato: Bradipo -> Squalo -> Bradipo -> 3° Bradipo (bloccato!)
    store.addToCart({ code: '3D-001', qty: 1 });
    store.addToCart({ code: '3D-004', qty: 1 });
    store.addToCart({ code: '3D-001', qty: 1 });

    const totals = computeCartTotals(store.getCart());
    assert.equal(totals.itemsCount, 3);
    assert.equal(totals.linesCount, 2);
    assert.equal(totals.grandTotal, 10);
    assert.equal(store.findProductByCode('3D-001').remaining, 0);
    assert.throws(() => store.addToCart({ code: '3D-001', qty: 1 }), /esaurito/i);

    const fs = await import('node:fs');
    const html = fs.readFileSync('docs/index.html', 'utf8');
    const js = fs.readFileSync('docs/js/app.js', 'utf8');
    assert.match(html, /id="scan-mode-bar"/);
    assert.match(html, /id="btn-mode-burst"/);
    assert.match(html, /id="scanner-burst-hud"/);
    assert.match(html, /id="btn-burst-repeat"/);
    assert.match(html, /id="btn-burst-checkout"/);
    assert.match(js, /function handleBurstScanToCart\(rawCode\)/);
  });

  it('Design System Inventía (UI/UX Pro Max & Frontend Design): palette ufficiale, barra carrello thumb-zone, safe-area e prefers-reduced-motion', async () => {
    const fs = await import('node:fs');
    const html = fs.readFileSync('docs/index.html', 'utf8');
    const css = fs.readFileSync('docs/styles.css', 'utf8');
    const labelsJs = fs.readFileSync('docs/js/labels.js', 'utf8');

    assert.match(html, /id="floating-cart-bar"/);
    assert.match(html, /id="btn-floating-cart"/);
    assert.match(css, /--brand:\s*#2F767C/i);
    assert.match(css, /--gold:\s*#C29342/i);
    assert.match(css, /--bg:\s*#F8F5EF/i);
    assert.match(css, /env\(safe-area-inset-top/);
    assert.match(css, /env\(safe-area-inset-bottom/);
    assert.match(css, /prefers-reduced-motion:\s*reduce/);
    assert.match(labelsJs, /qr-label-star/);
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

  it('Il dataset Demo contiene i 31 articoli reali da mercatino con codici validi e prezzi confermati', async () => {
    const { DEMO_DATASET } = await import('../docs/js/demo-data.js');
    assert.equal(DEMO_DATASET.products.length, 31);
    assert.ok(DEMO_DATASET.markets.length >= 2);
    assert.deepEqual(DEMO_DATASET.paymentMethods, ['Contanti', 'POS / Carta', 'Satispay', 'Bonifico', 'Altro']);
    for (const p of DEMO_DATASET.products) {
      assert.equal(extractProductCode(p.code), p.code);
      assert.equal(typeof p.price, 'number');
      assert.equal(p.marketActive, true);
      assert.equal(/conigli/i.test(p.name), false);
    }

    // Store filtra eventuali articoli con marketActive: false in cache
    const store = createStore(createMemoryStorage());
    store.saveCatalogState({
      products: [
        { code: '3D-001', name: 'Bradipo Flexi', price: 3, marketActive: true },
        { code: '3D-012', name: 'Mucca Articolata', price: 3, marketActive: false }
      ]
    });
    assert.equal(store.getCatalogState().products.length, 1);
    assert.equal(store.getCatalogState().products[0].code, '3D-001');
  });
});

