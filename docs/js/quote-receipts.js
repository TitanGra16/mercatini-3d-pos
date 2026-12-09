/**
 * Collega un preventivo Inventía a una ricevuta di cortesia di un acquisto GIÀ incassato.
 * Mai crea vendite, cambia prezzi registrati nel POS o modifica Google Sheets.
 * Snapshot pubblico: elimina costi interni, contatti e condizioni private.
 */
import { readReceipts, receiptStatus, RECEIPTS_KEY } from './receipts.js';

const TYPES = new Set(['Articolo','Pacchetto regalo','Personalizzazione','Accessorio','Lavorazione','Spedizione','Altro']);
const LIMIT_CENTS = 100000000;

function safeText(value, maxLength) {
  return String(typeof value === 'string' ? value : '').trim().slice(0, maxLength);
}
function toCents(value, label) {
  if (value === '' || value === null || value === undefined) return 0;
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(label + ': valore non valido.');
  const raw = String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) throw new Error(label + ': inserisci un importo valido con massimo 2 decimali.');
  const [whole, fraction=''] = raw.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2,'0'));
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > LIMIT_CENTS) {
    throw new Error(label + ': importo troppo alto.');
  }
  return cents;
}
function rawInput(fields, key) {
  return typeof fields[key] === 'string' || typeof fields[key] === 'number' ? fields[key] : '';
}
export function normalizeQuoteForReceipt(draft) {
  if (!draft || draft.format !== 'inventia-preventivo-v1' ||
      !draft.fields || typeof draft.fields !== 'object' ||
      !Array.isArray(draft.lines) || draft.lines.length > 100) {
    throw new Error('Serve una bozza Inventía compatibile, salvata con «Salva bozza».');
  }
  const fields = draft.fields;
  const number = safeText(fields['quote-number'],48);
  const businessName = safeText(fields['business-name'],100) || 'Inventía';
  const clientName = safeText(fields['client-name'],160);
  if (!number || !clientName) throw new Error('Completa numero preventivo e nome cliente.');
  const lines = [];
  let subtotalCents = 0;
  for (const [i, line] of draft.lines.entries()) {
    if (!line || typeof line !== 'object') continue;
    const name = safeText(line.name,180);
    const detail = safeText(line.detail,300);
    if (!name && !detail && (line.salePrice === '' || line.salePrice == null)) continue;
    if (!name) throw new Error('Descrizione mancante nella voce '+(i+1)+'.');
    const qty = Number(line.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 999) {
      throw new Error('Quantità non valida nella voce '+(i+1)+'.');
    }
    if (line.salePrice === '' || line.salePrice == null) {
      throw new Error('Prezzo cliente mancante nella voce '+(i+1)+'.');
    }
    const unitPriceCents = toCents(line.salePrice,'Prezzo voce '+(i+1));
    const totalCents = qty * unitPriceCents;
    if (!Number.isSafeInteger(totalCents) || totalCents > LIMIT_CENTS) {
      throw new Error('Totale della voce '+(i+1)+' troppo alto.');
    }
    subtotalCents += totalCents;
    if (subtotalCents > LIMIT_CENTS) throw new Error('Subtotale preventivo troppo alto.');
    const group = Number(line.group);
    lines.push({
      group: Number.isInteger(group) && group >= 1 && group <= 999 ? group : 1,
      type: TYPES.has(line.type) ? line.type : 'Altro',
      name,
      detail,
      qty,
      unitPriceCents,
      totalCents
    });
  }
  if (!lines.length) throw new Error('Il preventivo non contiene articoli con prezzo.');
  const discountCents = toCents(rawInput(fields,'global-discount'),'Sconto');
  const shippingCents = toCents(rawInput(fields,'shipping-fee'),'Consegna');
  const otherCents = toCents(rawInput(fields,'other-fees'),'Altri addebiti');
  const taxCents = toCents(rawInput(fields,'tax-amount'),'Imposte');
  const depositCents = toCents(rawInput(fields,'deposit'),'Acconto');
  if (discountCents > subtotalCents) throw new Error('Lo sconto supera il subtotale.');
  const quoteTotalCents = subtotalCents - discountCents + shippingCents + otherCents + taxCents;
  if (!Number.isSafeInteger(quoteTotalCents) || quoteTotalCents > LIMIT_CENTS) throw new Error('Totale preventivo troppo alto.');
  if (depositCents > quoteTotalCents) throw new Error('L’acconto supera il totale preventivo.');
  return {
    version:1,
    number,
    businessName,
    clientName,
    quoteDate: safeText(fields['quote-date'],10),
    lines,
    subtotalCents,
    discountCents,
    shippingCents,
    otherCents,
    taxCents,
    depositCents,
    quoteTotalCents
  };
}
export function quoteReceiptMatch(quote,receipt) {
  if (!quote || !receipt || !Number.isSafeInteger(receipt.totalCents)) return null;
  const status = receiptStatus(receipt);
  if (status === 'annullata' || status === 'non_verificabile') return null;
  if (receipt.totalCents === quote.quoteTotalCents) return 'saldo';
  if (quote.depositCents > 0 && quote.depositCents < quote.quoteTotalCents &&
      receipt.totalCents === quote.depositCents) return 'acconto';
  return null;
}
export function eligibleReceipts(storage, draft) {
  const quote = normalizeQuoteForReceipt(draft);
  const available = readReceipts(storage).map(receipt => ({
    id:receipt.id,
    reference:receipt.reference,
    totalCents:receipt.totalCents,
    market:receipt.market,
    date:receipt.date,
    demo:receipt.demo,
    status:receiptStatus(receipt),
    mode:quoteReceiptMatch(quote,receipt)
  })).filter(item => item.mode);
  return {quote,available};
}
export function attachQuoteToReceipt(storage,id,draft) {
  const quote = normalizeQuoteForReceipt(draft);
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    throw new Error('Archivio locale delle ricevute non disponibile.');
  }
  const raw = storage.getItem(RECEIPTS_KEY);
  let records;
  try { records = JSON.parse(raw); } catch (_) { throw new Error('Archivio ricevute non leggibile.'); }
  if (!Array.isArray(records)) throw new Error('Archivio ricevute non valido.');
  const idx = records.findIndex(r=>r && r.id === id);
  if (idx === -1) throw new Error('Vendita incassata non trovata su questo dispositivo.');
  const receipt = records[idx];
  const mode = quoteReceiptMatch(quote,receipt);
  if (!mode) throw new Error('Importo non corrispondente. Il pagamento POS deve essere pari al totale del preventivo o al suo acconto.');
  const attached = {
    ...quote,
    mode,
    paidCents:receipt.totalCents,
    remainingCents:quote.quoteTotalCents - receipt.totalCents
  };
  records[idx] = {...receipt, quote:attached};
  storage.setItem(RECEIPTS_KEY,JSON.stringify(records));
  return records[idx];
}
export function validQuoteAttachment(receipt) {
  const q = receipt?.quote;
  if (!q || q.version !== 1 || !Array.isArray(q.lines) || !q.lines.length ||
      q.lines.length > 100 || !Number.isSafeInteger(receipt.totalCents) ||
      !Number.isSafeInteger(q.subtotalCents) || !Number.isSafeInteger(q.quoteTotalCents)) return false;
  const sum = q.lines.reduce((a,line)=>{
    if (!Number.isInteger(line.qty) || line.qty < 1 || !Number.isSafeInteger(line.unitPriceCents) ||
        line.unitPriceCents < 0 || line.qty*line.unitPriceCents !== line.totalCents) return NaN;
    return a + line.totalCents;
  },0);
  if (sum !== q.subtotalCents) return false;
  const s = [q.discountCents,q.shippingCents,q.otherCents,q.taxCents,q.paidCents,q.remainingCents,q.depositCents];
  if (!s.every(v=>Number.isSafeInteger(v) && v>=0)) return false;
  if (q.discountCents>q.subtotalCents || q.subtotalCents-q.discountCents+q.shippingCents+q.otherCents+q.taxCents!==q.quoteTotalCents) return false;
  if (q.paidCents!==receipt.totalCents || q.quoteTotalCents-q.paidCents!==q.remainingCents) return false;
  return q.mode==='saldo' ? q.quoteTotalCents===receipt.totalCents
    : q.mode==='acconto' && q.depositCents===receipt.totalCents && receipt.totalCents<q.quoteTotalCents;
}
