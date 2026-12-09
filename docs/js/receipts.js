/**
 * Inventía · Ricevute di cortesia (NON FISCALI).
 * Snapshot di acquisti già incassati: mai crea vendite o scrive sul foglio.
 * Le ricevute restano nel localStorage del dispositivo; niente dati del cliente.
 */
export const RECEIPTS_KEY = 'm3d_pos_receipts_v1';
export const RECEIPTS_LIMIT = 50;
const TX_ID_PATTERN = /^[A-Za-z0-9_-]{1,90}$/;

function eurosToCents(value) {
  if (value === null || value === undefined || value === '') {
    throw new Error('Prezzo non valido per la ricevuta.');
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 1000000) {
    throw new Error('Prezzo non valido per la ricevuta.');
  }
  return Math.round(num * 100);
}

function parseStored(storage) {
  if (!storage || typeof storage.getItem !== 'function') throw new Error('Archivio ricevute non disponibile.');
  const raw = storage.getItem(RECEIPTS_KEY);
  if (!raw) return [];
  let records;
  try { records = JSON.parse(raw); } catch (_) {
    throw new Error('Archivio ricevute non leggibile: non sovrascrivere i dati.');
  }
  if (!Array.isArray(records)) throw new Error('Formato archivio ricevute non valido.');
  return records.filter(item => item && item.version === 1 && TX_ID_PATTERN.test(String(item.id || '')));
}

export function readReceipts(storage) {
  try { return parseStored(storage); } catch (_) { return []; }
}

export function buildReceipt(entries, { demo = false, cashReceived = null } = {}) {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 100) {
    throw new Error('Ricevuta senza articoli validi.');
  }
  const first = entries[0] || {};
  const id = String(first.txId || '');
  if (!TX_ID_PATTERN.test(id)) throw new Error('ID vendita non valido.');
  const payment = String(first.payment || '').trim();
  const market = String(first.market || '').trim();
  if (!payment || !market) throw new Error('Mercatino o pagamento non disponibili.');
  const txIds = new Set();
  let grossCents = 0, discountCents = 0, totalCents = 0;
  const lines = entries.map((entry) => {
    const txId = String(entry.txId || '');
    if (!TX_ID_PATTERN.test(txId) || txIds.has(txId)) throw new Error('ID riga duplicato o non valido.');
    txIds.add(txId);
    if (entry.market !== first.market || entry.payment !== first.payment) {
      throw new Error('Le righe dello scontrino non appartengono allo stesso pagamento.');
    }
    const qty = Number(entry.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 999) throw new Error('Quantità non valida.');
    const unitPriceCents = eurosToCents(entry.unitPrice);
    const rowDiscountCents = eurosToCents(entry.discount || 0);
    const rowGrossCents = unitPriceCents * qty;
    if (rowDiscountCents > rowGrossCents) throw new Error('Sconto superiore al prezzo.');
    const rowTotalCents = rowGrossCents - rowDiscountCents;
    grossCents += rowGrossCents;
    discountCents += rowDiscountCents;
    totalCents += rowTotalCents;
    return {
      txId,
      code: String(entry.code || '').slice(0, 40),
      name: String(entry.productName || entry.code || 'Articolo').slice(0, 180),
      qty,
      unitPriceCents,
      rowGrossCents,
      discountCents: rowDiscountCents,
      totalCents: rowTotalCents,
      confirmed: false,
      voided: false
    };
  });
  const timestamp = String(first.createdAt || new Date().toISOString());
  const date = String(first.date || timestamp.slice(0, 10));
  let paidCashCents = null;
  if (cashReceived !== null && cashReceived !== undefined && String(cashReceived).trim() !== '' &&
      /contanti/i.test(payment)) {
    const proposed = eurosToCents(cashReceived);
    if (proposed >= totalCents) paidCashCents = proposed;
  }
  return {
    version: 1,
    id,
    reference: 'R-' + date.replace(/[^0-9]/g, '') + '-' + id.slice(-8).toUpperCase(),
    createdAt: timestamp,
    date,
    market,
    payment,
    demo: Boolean(demo),
    grossCents,
    discountCents,
    totalCents,
    cashReceivedCents: paidCashCents,
    changeCents: paidCashCents === null ? null : paidCashCents - totalCents,
    lines
  };
}

export function saveReceipt(storage, receipt) {
  if (!receipt || receipt.version !== 1 || !TX_ID_PATTERN.test(String(receipt.id || ''))) {
    throw new Error('Ricevuta non valida.');
  }
  const list = parseStored(storage);
  if (list.some(item => item.id === receipt.id)) return receipt.id;
  const next = [receipt, ...list].slice(0, RECEIPTS_LIMIT);
  storage.setItem(RECEIPTS_KEY, JSON.stringify(next));
  return receipt.id;
}

export function receiptById(storage, id) {
  if (!TX_ID_PATTERN.test(String(id || ''))) return null;
  return readReceipts(storage).find(item => item.id === id) || null;
}

function updateReceiptLines(storage, txIds, callback) {
  const ids = new Set((Array.isArray(txIds) ? txIds : []).filter(id => TX_ID_PATTERN.test(String(id))));
  if (!ids.size) return 0;
  const records = parseStored(storage);
  let changed = 0;
  const updated = records.map(receipt => {
    let touched = false;
    const lines = receipt.lines.map(line => {
      if (!ids.has(line.txId)) return line;
      const result = callback(line);
      if (result === line) return line;
      touched = true;
      return result;
    });
    if (!touched) return receipt;
    changed++;
    return { ...receipt, lines };
  });
  if (changed) storage.setItem(RECEIPTS_KEY, JSON.stringify(updated));
  return changed;
}

export function confirmReceiptLines(storage, txIds) {
  return updateReceiptLines(storage, txIds, line =>
    line.confirmed ? line : { ...line, confirmed: true });
}

export function voidReceiptLines(storage, txIds) {
  return updateReceiptLines(storage, txIds, line =>
    line.voided ? line : { ...line, voided: true });
}

export function receiptStatus(receipt) {
  if (!receipt || !Array.isArray(receipt.lines) || !receipt.lines.length) return 'non_verificabile';
  if (receipt.lines.some(line => line.voided)) return 'annullata';
  if (receipt.kind === 'quote-manual') return 'manuale';
  if (receipt.demo) return receipt.lines.every(line => line.confirmed) ? 'demo' : 'demo_offline';
  return receipt.lines.every(line => line.confirmed) ? 'confermata' : 'in_attesa';
}

export function clearDemoReceipts(storage) {
  const records = parseStored(storage);
  const filtered = records.filter(record => !record.demo);
  if (filtered.length !== records.length) {
    storage.setItem(RECEIPTS_KEY, JSON.stringify(filtered));
  }
  return records.length - filtered.length;
}

export function receiptEur(cents) {
  return new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format((Number(cents) || 0) / 100);
}
