/* Inventía · Stampa ricevuta di cortesia: legge solo l'archivio locale. */
import { receiptById, receiptStatus, receiptEur } from './receipts.js';

const $ = id => document.getElementById(id);
const FORMAT_KEY = 'm3d_pos_receipt_format_v1';
const formats = new Set(['58', '80', 'a4']);
let selectedReceipt = null;

function addElement(parent, tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = String(value);
  parent.append(node);
  return node;
}
function dateTime(iso) {
  const d = new Date(String(iso || ''));
  if (!Number.isFinite(d.getTime())) return String(iso || '—');
  return new Intl.DateTimeFormat('it-IT', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  }).format(d);
}
function formatQty(qty) { return new Intl.NumberFormat('it-IT').format(qty); }
function showError(message) {
  $('receipt-sheet').hidden = true;
  $('print-button').disabled = true;
  $('receipt-message').textContent = message;
}
function validAmounts(receipt) {
  if (!receipt || !Array.isArray(receipt.lines) || !receipt.lines.length) return false;
  let gross = 0, discounts = 0, total = 0;
  for (const line of receipt.lines) {
    if (!Number.isInteger(line.qty) || line.qty < 1 ||
        !Number.isInteger(line.unitPriceCents) || line.unitPriceCents < 0 ||
        !Number.isInteger(line.discountCents) || line.discountCents < 0 ||
        !Number.isInteger(line.totalCents) || line.totalCents < 0 ||
        line.unitPriceCents * line.qty - line.discountCents !== line.totalCents) return false;
    gross += line.unitPriceCents * line.qty;
    discounts += line.discountCents;
    total += line.totalCents;
  }
  return gross === receipt.grossCents &&
    discounts === receipt.discountCents && total === receipt.totalCents;
}
function setFormat(value) {
  const fmt = formats.has(value) ? value : '80';
  $('paper-format').value = fmt;
  $('receipt-sheet').dataset.format = fmt;
  try { localStorage.setItem(FORMAT_KEY, fmt); } catch (_) {}
}
function render(receipt) {
  if (!validAmounts(receipt)) return showError('La ricevuta è incompleta o i totali non sono verificabili. Non stamparla.');
  selectedReceipt = receipt;
  $('receipt-sheet').hidden = false;
  $('receipt-message').textContent = '';
  $('reference').textContent = receipt.reference;
  $('date-time').textContent = dateTime(receipt.createdAt);
  $('market').textContent = receipt.market;
  $('payment').textContent = receipt.payment;
  const fromQuote = receipt.kind === 'quote-manual';
  $('quote-origin').hidden = !fromQuote;
  $('source-quote-number').textContent = fromQuote ? (receipt.quoteNumber || '—') : '';
  $('quote-client-name').textContent = fromQuote ? (receipt.clientName || '—') : '';
  $('receipt-sheet').querySelector('h1').textContent = fromQuote
    ? (receipt.businessName || 'Inventía') : 'Inventía';
  $('demo-watermark').hidden = !receipt.demo;
  const tbody = $('receipt-lines');
  tbody.replaceChildren();

  for (const line of receipt.lines) {
    const row = addElement(tbody, 'tr');
    const description = addElement(row, 'td');
    addElement(description, 'strong', '', line.name);
    const base = (line.code ? line.code + ' · ' : '') +
      formatQty(line.qty) + ' × ' + receiptEur(line.unitPriceCents);
    addElement(description, 'small', '', base);
    if (line.detail) addElement(description, 'small', '', line.detail);
    if (line.discountCents > 0) {
      addElement(description, 'small', '', 'Sconto sulla voce: −' + receiptEur(line.discountCents));
    }
    addElement(row, 'td', 'number', formatQty(line.qty));
    addElement(row, 'td', 'number', receiptEur(line.totalCents));
  }

  $('subtotal').textContent = receiptEur(receipt.grossCents);
  const hasDiscount = receipt.discountCents > 0;
  $('discount-wrap').hidden = !hasDiscount;
  $('discount').textContent = hasDiscount ? '−' + receiptEur(receipt.discountCents) : '';
  $('total').textContent = receiptEur(receipt.totalCents);
  $('total-label').textContent = fromQuote ? 'TOTALE ORDINE' : 'TOTALE PAGATO';
  $('manual-paid-wrap').hidden = !fromQuote;
  $('manual-balance-wrap').hidden = !fromQuote;
  $('manual-paid').textContent = fromQuote ? receiptEur(receipt.paidCents) : '';
  $('manual-balance').textContent = fromQuote ? receiptEur(receipt.remainingCents) : '';
  const cash = receipt.cashReceivedCents !== null &&
    receipt.cashReceivedCents !== undefined && receipt.cashReceivedCents >= receipt.totalCents;
  $('cash-wrap').hidden = !cash;
  $('change-wrap').hidden = !cash;
  $('cash-given').textContent = cash ? receiptEur(receipt.cashReceivedCents) : '';
  $('change').textContent = cash ? receiptEur(receipt.cashReceivedCents - receipt.totalCents) : '';

  const status = receiptStatus(receipt);
  const copy = {
    confermata: 'Vendita registrata nel gestionale · Copia di cortesia.',
    manuale: 'Pagamento dichiarato manualmente dal venditore · NON registrato automaticamente nel POS o in Google Sheets.',
    in_attesa: 'Pagamento incassato sul dispositivo · Sincronizzazione con Google Sheets ancora da confermare.',
    demo: 'SIMULAZIONE DEMO · Nessuna vendita reale.',
    demo_offline: 'SIMULAZIONE DEMO OFFLINE · Nessuna vendita reale.',
    annullata: 'ATTENZIONE: vendita annullata o modificata · Ristampa disabilitata.',
    non_verificabile: 'Stato della vendita non verificabile · Ristampa disabilitata.'
  };
  $('receipt-status').textContent = copy[status] || copy.non_verificabile;
  if (status === 'annullata' || status === 'non_verificabile') {
    $('print-button').disabled = true;
    $('receipt-message').textContent = 'Questa ricevuta contiene una vendita annullata o non verificabile: non può essere ristampata.';
  } else {
    $('print-button').disabled = false;
  }
}

$('paper-format').addEventListener('change', event => setFormat(event.target.value));
$('print-button').addEventListener('click', () => {
  if (!selectedReceipt || !validAmounts(selectedReceipt) ||
      ['annullata', 'non_verificabile'].includes(receiptStatus(selectedReceipt))) {
    showError('Ricevuta non stampabile. Verifica prima la vendita nello Storico.');
    return;
  }
  window.print();
});

let paper = '80';
try { paper = localStorage.getItem(FORMAT_KEY) || '80'; } catch (_) {}
setFormat(paper);

const id = new URLSearchParams(location.search).get('id');
const receipt = receiptById(localStorage, id);
if (!receipt) {
  showError('Ricevuta non disponibile su questo dispositivo. Le copie di cortesia sono salvate soltanto nel telefono/browser che ha incassato la vendita.');
} else {
  render(receipt);
}
