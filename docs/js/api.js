/**
 * Client HTTP per Google Apps Script Web App.
 * Usa Content-Type: text/plain;charset=utf-8 sui POST per evitare preflight CORS OPTIONS.
 * Valida rigorosamente l'URL endpoint per impedire invio del PIN a host non autorizzati.
 */

const DEFAULT_TIMEOUT_MS = 15000;

export function isValidAppsScriptUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'https:') return false;
    if (u.hostname !== 'script.google.com') return false;
    return /^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(u.pathname);
  } catch (_) {
    return false;
  }
}

export function createApiClient({ fetchFn, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const doFetch = fetchFn || ((...args) => globalThis.fetch(...args));

  function ensureConfig(apiUrl, pin) {
    if (!isValidAppsScriptUrl(apiUrl)) {
      throw new Error(
        'URL Apps Script non valido. Deve iniziare con https://script.google.com/macros/s/... e terminare con /exec.'
      );
    }
    const cleanPin = String(pin || '').trim();
    if (!cleanPin) {
      throw new Error('Inserisci il PIN nelle Impostazioni prima di connetterti.');
    }
    return { url: apiUrl.trim(), pin: cleanPin };
  }

  async function requestWithTimeout(url, options) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const response = await doFetch(url, {
        ...options,
        redirect: 'follow',
        signal: controller ? controller.signal : undefined
      });
      const text = await response.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch (_) {
        throw new Error(
          `Risposta non valida dal server (HTTP ${response.status}). Controlla che il deployment Apps Script sia impostato su "Chiunque".`
        );
      }
      if (!data || data.ok !== true) {
        throw new Error((data && data.error) || `Errore dal backend (HTTP ${response.status}).`);
      }
      return data;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('Timeout di connessione: segnale troppo debole o assente.');
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function ping(apiUrl, pin) {
    const cfg = ensureConfig(apiUrl, pin);
    const target = `${cfg.url}?pin=${encodeURIComponent(cfg.pin)}&action=ping`;
    return requestWithTimeout(target, { method: 'GET', cache: 'no-store' });
  }

  async function fetchBootstrap(apiUrl, pin) {
    const cfg = ensureConfig(apiUrl, pin);
    const target = `${cfg.url}?pin=${encodeURIComponent(cfg.pin)}&action=bootstrap`;
    return requestWithTimeout(target, { method: 'GET', cache: 'no-store' });
  }

  async function postAction(apiUrl, pin, bodyObj) {
    const cfg = ensureConfig(apiUrl, pin);
    return requestWithTimeout(cfg.url, {
      method: 'POST',
      headers: {
        // Evita CORS preflight OPTIONS non supportato da Google Apps Script
        'Content-Type': 'text/plain;charset=utf-8'
      },
      body: JSON.stringify({ ...bodyObj, pin: cfg.pin })
    });
  }

  async function recordSales(apiUrl, pin, sales) {
    return postAction(apiUrl, pin, { action: 'recordSales', sales });
  }

  async function undoSale(apiUrl, pin, { row, code, txId }) {
    return postAction(apiUrl, pin, { action: 'undoSale', row, code, txId });
  }

  async function addMarket(apiUrl, pin, { name, date, place }) {
    return postAction(apiUrl, pin, { action: 'addMarket', name, date, place });
  }

  async function syncMarketCatalog(apiUrl, pin) {
    return postAction(apiUrl, pin, { action: 'syncMarketCatalog' });
  }

  return {
    ping,
    fetchBootstrap,
    recordSales,
    undoSale,
    addMarket,
    syncMarketCatalog
  };
}
