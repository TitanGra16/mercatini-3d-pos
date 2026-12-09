/**
 * Store locale (localStorage) per la PWA Mercatini 3D.
 * Modulo puro e testabile in Node passando un oggetto storage in-memory.
 */

export const STORAGE_KEYS = {
  SETTINGS: 'm3d_pos_settings_v1',
  CATALOG: 'm3d_pos_catalog_v1',
  QUEUE: 'm3d_pos_pending_queue_v1',
  CART: 'm3d_pos_cart_v1'
};

export const DEFAULT_PAYMENTS = [
  'Contanti',
  'POS / Carta',
  'Satispay',
  'Bonifico',
  'Altro'
];

export const DEFAULT_SETTINGS = {
  apiUrl: '',
  pin: '',
  activeMarket: '',
  operatorName: '',
  autoRefreshEnabled: true,
  burstCartMode: true, // Compatibilità: la Cassa usa sempre scontrino unico.
  soundEnabled: true,
  vibrateEnabled: true
};

const APPS_SCRIPT_EXEC_RE = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;

export function sanitizeOperatorName(rawName) {
  return String(rawName || '')
    .trim()
    .replace(/[\[\]\r\n]/g, '')
    .replace(/^[=+\-@]+/, '')
    .slice(0, 32);
}

export function formatOperatorNote(operatorName, rawNote) {
  const cleanOp = sanitizeOperatorName(operatorName);
  const note = String(rawNote || '').trim();
  if (!cleanOp) return note.slice(0, 250);
  const tag = `[${cleanOp}]`;
  if (note.toLowerCase().startsWith(tag.toLowerCase())) {
    return note.slice(0, 250);
  }
  return (note ? `${tag} ${note}` : tag).slice(0, 250);
}

/**
 * Codifica in modo sicuro un QR di pairing locale tra colleghi (senza mai esporre PIN in URL pubblici).
 */
export function encodeTeamPairingPayload({ apiUrl, pin, activeMarket = '' } = {}) {
  const cleanUrl = String(apiUrl || '').trim();
  const cleanPin = String(pin || '').trim();
  if (!APPS_SCRIPT_EXEC_RE.test(cleanUrl)) {
    throw new Error('URL Apps Script non valido per generare il QR team.');
  }
  if (!cleanPin || cleanPin.length > 64) {
    throw new Error('PIN non valido per generare il QR team.');
  }
  const cleanMarket = String(activeMarket || '')
    .trim()
    .replace(/^[=+\-@]+/, '')
    .slice(0, 80);
  return JSON.stringify({
    v: 1,
    type: 'm3d_pair',
    u: cleanUrl,
    p: cleanPin,
    m: cleanMarket
  });
}

/**
 * Valida e decodifica un QR di pairing scansionato da un collega. Restituisce null se non è un QR di pairing valido.
 */
export function parseTeamPairingPayload(rawText) {
  if (rawText === null || rawText === undefined) return null;
  const text = String(rawText).trim();
  if (!text.startsWith('{') || !text.includes('m3d_pair')) return null;
  try {
    const obj = JSON.parse(text);
    if (!obj || typeof obj !== 'object' || obj.type !== 'm3d_pair' || obj.v !== 1) {
      return null;
    }
    const apiUrl = String(obj.u || '').trim();
    const pin = String(obj.p || '').trim();
    if (!APPS_SCRIPT_EXEC_RE.test(apiUrl)) return null;
    if (!pin || pin.length > 64) return null;
    const activeMarket = String(obj.m || '')
      .trim()
      .replace(/^[=+\-@]+/, '')
      .slice(0, 80);
    return { apiUrl, pin, activeMarket };
  } catch (_) {
    return null;
  }
}

export const DEFAULT_CATALOG_STATE = {
  products: [],
  markets: [],
  paymentMethods: [...DEFAULT_PAYMENTS],
  recentSales: [],
  spreadsheetName: '',
  lastSync: null
};

/**
 * Estrae e normalizza un codice articolo da una scansione QR o input manuale.
 * Supporta codici puri ("3D-001"), testi con spazi/minuscole o query param (?code=3D-001).
 */
export function extractProductCode(rawText) {
  if (rawText === null || rawText === undefined) return '';
  let text = String(rawText).trim();
  if (!text) return '';

  // Se il QR contiene un URL con ?code=... o ?c=...
  try {
    if (/^https?:\/\//i.test(text)) {
      const parsed = new URL(text);
      const fromQuery = parsed.searchParams.get('code') || parsed.searchParams.get('c');
      if (fromQuery) {
        text = fromQuery.trim();
      } else {
        const lastSeg = parsed.pathname.split('/').filter(Boolean).pop();
        if (lastSeg) text = lastSeg.trim();
      }
    }
  } catch (_) {
    // Non è un URL valido, continua come testo semplice
  }

  const normalized = text.toUpperCase();
  if (normalized.length > 32) return '';
  if (!/^[A-Z0-9][A-Z0-9._-]*$/.test(normalized)) return '';
  return normalized;
}

export function generateTxId() {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return 'tx_' + globalThis.crypto.randomUUID().replace(/-/g, ''); // ID completo da 128 bit
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return 'tx_' + Date.now().toString(36) + '_' + rand;
}

export function todayIsoLocal(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function computeSaleTotal(unitPrice, qty, discount) {
  if (unitPrice === null || unitPrice === undefined || unitPrice === '') return null;
  const p = Number(unitPrice);
  const rawQty = Number(qty);
  if (rawQty === 0) return 0;
  const q = Math.max(1, Math.round(rawQty || 1));
  const d = Math.max(0, Number(discount) || 0);
  if (!isFinite(p) || p < 0) return null;
  const raw = p * q - d;
  return Math.max(0, Math.round(raw * 100) / 100);
}

/** null = prezzo ancora da inserire; 0 = prezzo gratuito scelto esplicitamente. */
export function normalizeUnitPrice(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 10000) {
    throw new Error('Prezzo non valido: inserisci un importo tra 0 e 10.000 €.');
  }
  return Math.round(n * 100) / 100;
}

export const DEFAULT_CART_STATE = {
  items: [],
  cartDiscount: 0,
  cartNote: ''
};

/**
 * Restituisce la quantità massima acquistabile per un articolo:
 * - se `remaining` è null/undefined ("Da inserire"), restituisce 999;
 * - altrimenti restituisce `Math.max(0, Math.floor(remaining))` (mai negativa).
 */
export function getMaxPurchasableQty(product) {
  if (!product || product.remaining === null || product.remaining === undefined) {
    return 999;
  }
  const r = Number(product.remaining);
  if (!isFinite(r)) return 999;
  return Math.max(0, Math.floor(r));
}

/**
 * Calcola il riepilogo economico del carrello multi-articolo.
 */
export function computeCartTotals(cartState) {
  const items = Array.isArray(cartState && cartState.items) ? cartState.items : [];
  let itemsCount = 0;
  let linesSubtotalCents = 0;
  let knownPriceLines = 0;
  let hasUnknownPrice = false;

  for (const item of items) {
    const q = Math.max(1, Math.round(Number(item.qty) || 1));
    itemsCount += q;
    const lineNet = computeSaleTotal(item.unitPrice, q, item.discount);
    if (lineNet === null) {
      hasUnknownPrice = true;
    } else {
      knownPriceLines += 1;
      linesSubtotalCents += Math.round(lineNet * 100);
    }
  }

  const extraDiscount = Math.max(0, Math.min(10000, Math.round((Number(cartState && cartState.cartDiscount) || 0) * 100) / 100));
  const linesSubtotal = Math.round(linesSubtotalCents) / 100;
  const grandTotal = items.length > 0 && (hasUnknownPrice || extraDiscount > linesSubtotal)
    ? null : Math.max(0, Math.round(linesSubtotalCents - Math.round(extraDiscount * 100)) / 100);

  return {
    itemsCount,
    linesCount: items.length,
    linesSubtotal,
    extraDiscount,
    grandTotal,
    hasUnknownPrice
  };
}

export function createStore(storageBackend) {
  const storage = storageBackend || globalThis.localStorage;

  function readJson(key, fallback) {
    try {
      const raw = storage.getItem(key);
      if (!raw) return structuredClone(fallback);
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : structuredClone(fallback);
    } catch (_) {
      return structuredClone(fallback);
    }
  }

  function writeJson(key, value) {
    const encoded = JSON.stringify(value);
    storage.setItem(key, encoded);
    // Non confermare mai un incasso se il browser non ha conservato i dati.
    if (key === STORAGE_KEYS.QUEUE && storage.getItem(key) !== encoded) {
      throw new Error('Salvataggio delle vendite non verificato: non chiudere la cassa o cancellare i dati dell’app.');
    }
  }

  function getSettings() {
    return { ...DEFAULT_SETTINGS, ...readJson(STORAGE_KEYS.SETTINGS, DEFAULT_SETTINGS) };
  }

  function saveSettings(partial) {
    const next = { ...getSettings(), ...partial };
    next.apiUrl = String(next.apiUrl || '').trim();
    next.pin = String(next.pin || '').trim();
    next.activeMarket = String(next.activeMarket || '').trim();
    next.operatorName = sanitizeOperatorName(next.operatorName);
    next.autoRefreshEnabled = next.autoRefreshEnabled !== undefined
      ? Boolean(next.autoRefreshEnabled)
      : true;
    next.burstCartMode = Boolean(next.burstCartMode);
    next.soundEnabled = Boolean(next.soundEnabled);
    next.vibrateEnabled = Boolean(next.vibrateEnabled);
    writeJson(STORAGE_KEYS.SETTINGS, next);
    return next;
  }

  function getCatalogState() {
    const data = readJson(STORAGE_KEYS.CATALOG, DEFAULT_CATALOG_STATE);
    return {
      ...DEFAULT_CATALOG_STATE,
      ...data,
      products: Array.isArray(data.products)
        ? data.products.filter((p) => p && p.marketActive !== false)
        : [],
      markets: Array.isArray(data.markets) ? data.markets : [],
      paymentMethods:
        Array.isArray(data.paymentMethods) && data.paymentMethods.length > 0
          ? data.paymentMethods
          : [...DEFAULT_PAYMENTS],
      recentSales: Array.isArray(data.recentSales) ? data.recentSales : []
    };
  }

  function saveCatalogState(partial) {
    const current = getCatalogState();
    const next = {
      ...current,
      ...partial,
      lastSync: partial.lastSync !== undefined ? partial.lastSync : new Date().toISOString()
    };
    writeJson(STORAGE_KEYS.CATALOG, next);
    return next;
  }

  function getPendingQueue() {
    const raw = readJson(STORAGE_KEYS.QUEUE, []);
    // Le vendite già in coda prima di v16 erano state incassate: non lasciarle
    // rifiutare per una giacenza ormai diversa quando tornano online.
    return Array.isArray(raw) ? raw.map(item=>({
      ...item,paidLocally: item.paidLocally !== false
    })) : [];
  }

  function savePendingQueue(queue) {
    if (!Array.isArray(queue)) throw new Error('Coda vendite non valida.');
    writeJson(STORAGE_KEYS.QUEUE, queue);
    return queue;
  }

  function getPendingSummary() {
    const queue = getPendingQueue();
    let totalCents = 0, pieces = 0, errors = 0;
    for (const item of queue) {
      const amount = computeSaleTotal(item.unitPrice,item.qty,item.discount);
      if (amount !== null) totalCents += Math.round(amount*100);
      pieces += Math.max(0,Number(item.qty)||0);
      if (item.syncError) errors++;
    }
    return {sales:queue.length,pieces,total:totalCents/100,errors};
  }

  function markPendingSyncErrors(errors) {
    const byId = new Map((Array.isArray(errors)?errors:[])
      .filter(e=>e&&e.txId).map(e=>[String(e.txId),String(e.error||'Da verificare')]));
    const queue = getPendingQueue().map(item=>({
      ...item,syncError:byId.get(String(item.txId)) || item.syncError || ''
    }));
    return savePendingQueue(queue);
  }

  function restorePendingSnapshot(snapshot) {
    const current = getPendingQueue();
    if (!Array.isArray(snapshot)) throw new Error('Archivio di emergenza non valido.');
    const ids = new Set(current.map(x=>String(x.txId)));
    const added = [];
    for (const item of snapshot) {
      if (!item || typeof item !== 'object' ||
          !/^[A-Za-z0-9_-]{1,64}$/.test(String(item.txId||'')) ||
          !extractProductCode(item.code) || !Number.isInteger(Number(item.qty)) ||
          Number(item.qty)<1 || Number(item.qty)>999 || normalizeUnitPrice(item.unitPrice)===null ||
          !String(item.payment||'').trim() || !String(item.market||'').trim() ||
          !Number.isFinite(Number(item.discount||0)) ||
          Number(item.discount||0)<0 || Number(item.discount||0)>10000 ||
          Number(item.discount||0)>Number(item.qty)*Number(item.unitPrice)) {
        throw new Error('Archivio di emergenza danneggiato: nessuna vendita ripristinata.');
      }
      if (!ids.has(String(item.txId))) {
        added.push({...item,paidLocally:true});
        ids.add(String(item.txId));
      }
    }
    if (added.length) savePendingQueue([...current,...added]);
    return added.length;
  }

  function enqueueSale(saleInput) {
    const code = extractProductCode(saleInput.code);
    if (!code) {
      throw new Error('Codice articolo non valido.');
    }

    const queue = getPendingQueue();
    if (saleInput.txId && queue.some((item) => item.txId === saleInput.txId)) {
      return queue.find((item) => item.txId === saleInput.txId);
    }

    const qty = Math.max(1, Math.min(999, Math.round(Number(saleInput.qty) || 1)));
    const existing = findProductByCode(code);
    if (!existing) throw new Error('Articolo non trovato nel catalogo aggiornato.');
    if (existing.remaining === null || existing.remaining === undefined) {
      throw new Error('Conta prima la scorta reale di ' + code + ' nel Magazzino.');
    }
    if (existing && existing.remaining !== null && existing.remaining !== undefined) {
      const avail = getMaxPurchasableQty(existing);
      if (avail <= 0) {
        throw new Error(`Articolo ${code} esaurito (0 disponibili).`);
      }
      if (qty > avail) {
        throw new Error(`Disponibilità insufficiente per ${code}: massimo ${avail} pezzi.`);
      }
    }

    const discount = Math.max(0, Math.min(10000, Math.round((Number(saleInput.discount) || 0) * 100) / 100));
    const unitPrice = normalizeUnitPrice(saleInput.unitPrice === undefined ? existing.price : saleInput.unitPrice);
    if (unitPrice === null) throw new Error('Inserisci il prezzo per questa vendita.');
    if (discount > Math.round(unitPrice * qty * 100)/100) {
      throw new Error('Lo sconto supera il totale dell’articolo.');
    }
    const operatorName = saleInput.operatorName !== undefined
      ? saleInput.operatorName
      : getSettings().operatorName;

    const entry = {
      txId: saleInput.txId || generateTxId(),
      paidLocally: true, // Cliente ha già pagato; sincronizzare anche con differenze di scorta.
      date: saleInput.date || todayIsoLocal(),
      market: String(saleInput.market || '').trim(),
      code,
      productName: String(saleInput.productName || '').trim(),
      unitPrice,
      qty,
      discount,
      payment: String(saleInput.payment || DEFAULT_PAYMENTS[0]).trim(),
      note: formatOperatorNote(operatorName, saleInput.note),
      createdAt: new Date().toISOString()
    };

    queue.push(entry);
    savePendingQueue(queue);
    return entry;
  }

  function removePendingByTxIds(txIds) {
    const toRemove = new Set(txIds);
    const next = getPendingQueue().filter((item) => !toRemove.has(item.txId));
    savePendingQueue(next);
    return next;
  }

  function clearPendingQueue() {
    savePendingQueue([]);
  }

  function getCart() {
    const data = readJson(STORAGE_KEYS.CART, DEFAULT_CART_STATE);
    return {
      ...DEFAULT_CART_STATE,
      ...data,
      items: Array.isArray(data.items) ? data.items : [],
      cartDiscount: Math.max(0, Math.min(10000, Math.round((Number(data.cartDiscount) || 0) * 100) / 100)),
      cartNote: String(data.cartNote || '')
    };
  }

  function saveCart(cartState) {
    const normalized = {
      items: Array.isArray(cartState.items) ? cartState.items : [],
      cartDiscount: Math.max(0, Math.min(10000, Math.round((Number(cartState.cartDiscount) || 0) * 100) / 100)),
      cartNote: String(cartState.cartNote || '')
    };
    writeJson(STORAGE_KEYS.CART, normalized);
    return normalized;
  }

  function clearCart() {
    return saveCart(DEFAULT_CART_STATE);
  }

  function setCartMeta(partial = {}) {
    const cart = getCart();
    if (partial.cartDiscount !== undefined) {
      cart.cartDiscount = Math.max(0, Math.min(10000, Math.round((Number(partial.cartDiscount) || 0) * 100) / 100));
    }
    if (partial.cartNote !== undefined) {
      cart.cartNote = String(partial.cartNote || '').slice(0, 250);
    }
    return saveCart(cart);
  }

  function addToCart(itemInput) {
    const code = extractProductCode(itemInput.code);
    if (!code) {
      throw new Error('Codice articolo non valido.');
    }

    const qty = Math.max(1, Math.min(999, Math.round(Number(itemInput.qty) || 1)));
    const discount = Math.max(0, Math.min(10000, Math.round((Number(itemInput.discount) || 0) * 100) / 100));
    const note = String(itemInput.note || '').trim().slice(0, 250);
    const unitPrice = normalizeUnitPrice(itemInput.unitPrice === undefined
      ? (getCatalogState().products.find((p) => p.code === code)?.price ?? null)
      : itemInput.unitPrice);

    // Verifica giacenza residua (già al netto di coda offline E articoli già nel carrello)
    const existing = findProductByCode(code);
    if (!existing) throw new Error('Articolo non presente nel Catalogo aggiornato.');
    if (existing.remaining === null || existing.remaining === undefined) {
      throw new Error('Conta prima i pezzi disponibili di ' + code + ' nel Magazzino.');
    }
    if (existing && existing.remaining !== null && existing.remaining !== undefined) {
      const avail = getMaxPurchasableQty(existing);
      if (avail <= 0) {
        throw new Error(`Articolo ${code} esaurito (0 disponibili).`);
      }
      if (qty > avail) {
        throw new Error(`Disponibilità insufficiente per ${code}: massimo ${avail} pezzi.`);
      }
    }

    const cart = getCart();
    // Se l'articolo è già nel carrello senza sconti/note personalizzate di riga, somma la quantità
    const mergeTarget = discount === 0 && !note
      ? cart.items.find((it) => it.code === code && (Number(it.discount) || 0) === 0 && !it.note && it.unitPrice === unitPrice)
      : null;

    if (mergeTarget) {
      mergeTarget.qty = Math.min(999, mergeTarget.qty + qty);
      if (itemInput.productName) {
        mergeTarget.productName = String(itemInput.productName).trim();
      }
    } else {
      cart.items.push({
        id: itemInput.id || generateTxId(),
        code,
        productName: String(itemInput.productName || (existing ? existing.name : code)).trim(),
        unitPrice,
        qty,
        discount,
        note
      });
    }

    saveCart(cart);
    return cart;
  }

  function updateCartItemPrice(itemId, rawPrice) {
    const cart = getCart();
    const item = cart.items.find((it) => it.id === itemId);
    if (!item) return cart;
    const price = normalizeUnitPrice(rawPrice);
    if (price !== null && Number(item.discount || 0) > Math.round(price * item.qty * 100) / 100) {
      throw new Error('Lo sconto della riga supera il nuovo prezzo.');
    }
    item.unitPrice = price;
    return saveCart(cart);
  }

  function updateCartItemQty(itemId, nextQtyRaw) {
    const cart = getCart();
    const idx = cart.items.findIndex((it) => it.id === itemId);
    if (idx === -1) return cart;

    const item = cart.items[idx];
    const nextQty = Math.round(Number(nextQtyRaw) || 0);
    if (nextQty <= 0) {
      cart.items.splice(idx, 1);
      if (cart.items.length === 0) {
        cart.cartDiscount = 0;
        cart.cartNote = '';
      }
      return saveCart(cart);
    }

    const clampedNext = Math.min(999, nextQty);
    const delta = clampedNext - item.qty;
    if (delta > 0) {
      const existing = findProductByCode(item.code);
      if (existing && existing.remaining !== null && existing.remaining !== undefined) {
        const availExtra = getMaxPurchasableQty(existing);
        if (delta > availExtra) {
          throw new Error(`Disponibilità insufficiente per ${item.code}: massimo ${item.qty + availExtra} pezzi.`);
        }
      }
    }

    item.qty = clampedNext;
    return saveCart(cart);
  }

  function removeCartItem(itemId) {
    const cart = getCart();
    cart.items = cart.items.filter((it) => it.id !== itemId);
    if (cart.items.length === 0) {
      cart.cartDiscount = 0;
      cart.cartNote = '';
    }
    return saveCart(cart);
  }

  /**
   * Converte atomicamente il carrello in righe vendita nella coda offline/sync,
   * ripartendo eventuale sconto extra sul totale al centesimo senza mai mandare una riga sotto 0 €.
   */
  function checkoutCart(options = {}) {
    const cart = getCart();
    if (cart.items.length === 0) {
      throw new Error('Il carrello è vuoto.');
    }

    const market = String(options.market || '').trim();
    const date = options.date || todayIsoLocal();
    const payment = String(options.payment || DEFAULT_PAYMENTS[0]).trim();
    const extraDiscount = options.cartDiscount !== undefined
      ? Math.max(0, Math.min(10000, Math.round((Number(options.cartDiscount) || 0) * 100) / 100))
      : cart.cartDiscount;
    const cartNote = options.cartNote !== undefined
      ? String(options.cartNote || '').trim()
      : String(cart.cartNote || '').trim();

    // Verifica giacenza per codice rispetto al catalogo al netto della sola coda offline
    const productsAfterQueue = getProductsWithOptimisticStock({ includeCart: false });
    const stockMap = new Map(
      productsAfterQueue.map((p) => [String(p.code || '').toUpperCase(), p])
    );

    const requestedByCode = new Map();
    for (const it of cart.items) {
      requestedByCode.set(it.code, (requestedByCode.get(it.code) || 0) + (Number(it.qty) || 0));
    }
    for (const [code, totalReq] of requestedByCode.entries()) {
      const prod = stockMap.get(code);
      if (!prod || prod.remaining === null || prod.remaining === undefined) {
        throw new Error('Magazzino da contare per ' + code + '.');
      }
      if (prod && prod.remaining !== null && prod.remaining !== undefined) {
        const avail = getMaxPurchasableQty(prod);
        if (avail <= 0) {
          throw new Error(`Articolo ${code} esaurito (0 disponibili).`);
        }
        if (totalReq > avail) {
          throw new Error(`Disponibilità insufficiente per ${code}: richiesti ${totalReq}, disponibili ${avail}.`);
        }
      }
    }

    // Nessuna vendita può entrare in coda senza un prezzo effettivo esplicito.
    for (const it of cart.items) {
      const price = normalizeUnitPrice(it.unitPrice);
      if (price === null) throw new Error('Inserisci il prezzo di ' + it.code + ' nel carrello.');
      if (Number(it.discount || 0) > Math.round(price * it.qty * 100) / 100) {
        throw new Error('Sconto troppo alto per ' + it.code + '.');
      }
    }

    // Calcola la quota di sconto extra di carrello per ciascuna riga (in centesimi)
    const lineNetsCents = cart.items.map((it) => {
      const net = computeSaleTotal(it.unitPrice, it.qty, it.discount);
      return net === null ? null : Math.round(net * 100);
    });
    const sumKnownNetCents = lineNetsCents.reduce((acc, v) => acc + (v !== null ? v : 0), 0);
    const extraCentsRequested = Math.round(extraDiscount * 100);
    if (extraCentsRequested > sumKnownNetCents) throw new Error('Sconto carrello superiore al totale.');
    const extraShareCents = new Array(cart.items.length).fill(0);

    if (extraCentsRequested > 0) {
      if (sumKnownNetCents > 0) {
        const distributable = Math.min(extraCentsRequested, sumKnownNetCents);
        let allocated = 0;
        for (let i = 0; i < cart.items.length; i++) {
          const cap = lineNetsCents[i];
          if (cap && cap > 0) {
            const share = Math.min(cap, Math.floor((distributable * cap) / sumKnownNetCents));
            extraShareCents[i] = share;
            allocated += share;
          }
        }
        let remainder = distributable - allocated;
        for (let i = cart.items.length - 1; i >= 0 && remainder > 0; i--) {
          const cap = lineNetsCents[i];
          if (cap !== null && extraShareCents[i] < cap) {
            const add = Math.min(remainder, cap - extraShareCents[i]);
            extraShareCents[i] += add;
            remainder -= add;
          }
        }
      } else {
        // Tutti gli articoli hanno prezzo calcolato solo sul foglio: assegna lo sconto alla prima riga
        extraShareCents[0] = extraCentsRequested;
      }
    }

    const operatorName = options.operatorName !== undefined
      ? options.operatorName
      : getSettings().operatorName;
    const queue = getPendingQueue();
    const createdAt = new Date().toISOString();
    const entries = cart.items.map((it, idx) => {
      const rowDiscount = Math.round(((Number(it.discount) || 0) * 100) + extraShareCents[idx]) / 100;
      const rawCombined = [it.note, cartNote].filter(Boolean).join(' · ');
      const combinedNote = formatOperatorNote(operatorName, rawCombined);
      return {
        txId: generateTxId(),
        paidLocally: true,
        date,
        market,
        code: it.code,
        productName: it.productName,
        unitPrice: it.unitPrice !== undefined ? it.unitPrice : null,
        qty: Math.max(1, Math.min(999, Math.round(Number(it.qty) || 1))),
        discount: Math.max(0, Math.min(10000, rowDiscount)),
        payment,
        note: combinedNote,
        createdAt
      };
    });

    queue.push(...entries);
    savePendingQueue(queue);
    clearCart();
    return entries;
  }

  /**
   * Restituisce i prodotti con le rimanenze aggiornate in modo ottimistico
   * sottraendo sia la coda offline non ancora sincronizzata sia gli articoli nel carrello attivo.
   */
  function getProductsWithOptimisticStock({ includeCart = true } = {}) {
    const { products } = getCatalogState();
    const queue = getPendingQueue();
    const cartItems = includeCart ? getCart().items : [];
    if (queue.length === 0 && cartItems.length === 0) return products;

    const pendingQtyByCode = new Map();
    for (const item of queue) {
      const c = String(item.code || '').toUpperCase();
      pendingQtyByCode.set(c, (pendingQtyByCode.get(c) || 0) + (Number(item.qty) || 0));
    }

    const cartQtyByCode = new Map();
    for (const item of cartItems) {
      const c = String(item.code || '').toUpperCase();
      cartQtyByCode.set(c, (cartQtyByCode.get(c) || 0) + (Number(item.qty) || 0));
    }

    return products.map((p) => {
      const codeKey = String(p.code || '').toUpperCase();
      const pendingDelta = pendingQtyByCode.get(codeKey) || 0;
      const cartDelta = cartQtyByCode.get(codeKey) || 0;
      const totalDelta = pendingDelta + cartDelta;
      if (totalDelta === 0) return p;

      const updatedSold = (Number(p.sold) || 0) + totalDelta;
      const updatedRemaining = p.remaining === null || p.remaining === undefined
        ? null
        : p.remaining - totalDelta;

      let updatedStatus = p.stockStatus;
      if (updatedRemaining !== null) {
        if (updatedRemaining <= 0) updatedStatus = 'Esaurito';
        else if (p.minStock !== null && updatedRemaining <= p.minStock) updatedStatus = 'Ristampare';
        else updatedStatus = 'Disponibile';
      }

      return {
        ...p,
        sold: updatedSold,
        remaining: updatedRemaining,
        stockStatus: updatedStatus,
        pendingQty: pendingDelta,
        cartQty: cartDelta
      };
    });
  }

  function findProductByCode(rawCode) {
    const code = extractProductCode(rawCode);
    if (!code) return null;
    return getProductsWithOptimisticStock().find(
      (p) => String(p.code || '').toUpperCase() === code
    ) || null;
  }

  return {
    getSettings,
    saveSettings,
    getCatalogState,
    saveCatalogState,
    getPendingQueue,
    savePendingQueue,
    getPendingSummary,
    markPendingSyncErrors,
    restorePendingSnapshot,
    enqueueSale,
    removePendingByTxIds,
    clearPendingQueue,
    getCart,
    saveCart,
    clearCart,
    setCartMeta,
    addToCart,
    updateCartItemPrice,
    updateCartItemQty,
    removeCartItem,
    checkoutCart,
    getProductsWithOptimisticStock,
    findProductByCode
  };
}
