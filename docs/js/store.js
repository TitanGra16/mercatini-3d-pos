/**
 * Store locale (localStorage) per la PWA Mercatini 3D.
 * Modulo puro e testabile in Node passando un oggetto storage in-memory.
 */

export const STORAGE_KEYS = {
  SETTINGS: 'm3d_pos_settings_v1',
  CATALOG: 'm3d_pos_catalog_v1',
  QUEUE: 'm3d_pos_pending_queue_v1'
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
  soundEnabled: true,
  vibrateEnabled: true
};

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
    return 'tx_' + globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 20);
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
    storage.setItem(key, JSON.stringify(value));
  }

  function getSettings() {
    return { ...DEFAULT_SETTINGS, ...readJson(STORAGE_KEYS.SETTINGS, DEFAULT_SETTINGS) };
  }

  function saveSettings(partial) {
    const next = { ...getSettings(), ...partial };
    next.apiUrl = String(next.apiUrl || '').trim();
    next.pin = String(next.pin || '').trim();
    next.activeMarket = String(next.activeMarket || '').trim();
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
      products: Array.isArray(data.products) ? data.products : [],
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
    return Array.isArray(raw) ? raw : [];
  }

  function savePendingQueue(queue) {
    writeJson(STORAGE_KEYS.QUEUE, queue);
    return queue;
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

    const entry = {
      txId: saleInput.txId || generateTxId(),
      date: saleInput.date || todayIsoLocal(),
      market: String(saleInput.market || '').trim(),
      code,
      productName: String(saleInput.productName || '').trim(),
      unitPrice: saleInput.unitPrice !== undefined ? saleInput.unitPrice : null,
      qty,
      discount,
      payment: String(saleInput.payment || DEFAULT_PAYMENTS[0]).trim(),
      note: String(saleInput.note || '').trim(),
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

  /**
   * Restituisce i prodotti con le rimanenze aggiornate in modo ottimistico
   * sottraendo le quantità presenti nella coda offline non ancora sincronizzata.
   */
  function getProductsWithOptimisticStock() {
    const { products } = getCatalogState();
    const queue = getPendingQueue();
    if (queue.length === 0) return products;

    const pendingQtyByCode = new Map();
    for (const item of queue) {
      const c = String(item.code || '').toUpperCase();
      pendingQtyByCode.set(c, (pendingQtyByCode.get(c) || 0) + (Number(item.qty) || 0));
    }

    return products.map((p) => {
      const delta = pendingQtyByCode.get(String(p.code || '').toUpperCase()) || 0;
      if (delta === 0) return p;

      const updatedSold = (Number(p.sold) || 0) + delta;
      const updatedRemaining = p.remaining === null || p.remaining === undefined
        ? null
        : p.remaining - delta;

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
        pendingQty: delta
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
    enqueueSale,
    removePendingByTxIds,
    clearPendingQueue,
    getProductsWithOptimisticStock,
    findProductByCode
  };
}
