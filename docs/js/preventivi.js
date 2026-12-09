/* Inventía · Preventivi cliente. Solo dati locali: nessuna API, vendita o storage automatico. */
'use strict';
import { buildQuoteReceipt, normalizedQuoteKey } from './quote-receipts.js';
import { saveReceipt, readReceipts } from './receipts.js';

const $ = (id) => document.getElementById(id);
const money = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const numberFormat = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 2 });
const LINE_TYPES = ['Articolo', 'Pacchetto regalo', 'Personalizzazione', 'Accessorio', 'Lavorazione', 'Spedizione', 'Altro'];
const FIELDS = [
  'business-name', 'business-tagline', 'business-phone', 'business-email', 'business-address',
  'quote-number', 'quote-date', 'quote-expiry', 'delivery-date',
  'client-name', 'client-phone', 'client-email', 'client-address', 'delivery-method',
  'global-discount', 'shipping-fee', 'other-fees', 'tax-amount', 'deposit',
  'payment-terms', 'quote-notes', 'quote-terms'
];
const linesContainer = $('lines-editor');
let changed = false;

function cents(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num * 100) : 0;
}
function currency(valueInCents) { return money.format(valueInCents / 100); }
function nonNegativeCents(id) { return Math.max(0, cents($(id).value)); }
function localDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}
function niceDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return 'Da definire';
  const p = value.split('-');
  return p[2] + '/' + p[1] + '/' + p[0];
}
function showStatus(message, isError) {
  const el = $('status-message');
  el.textContent = message || '';
  el.classList.toggle('is-error', !!isError);
  if (message) el.scrollIntoView({ behavior: 'auto', block: 'nearest' });
}
function makeInput(key, type, placeholder, min, step) {
  const el = document.createElement('input');
  el.dataset.key = key;
  el.type = type;
  if (placeholder) el.placeholder = placeholder;
  if (min !== undefined) el.min = String(min);
  if (step !== undefined) el.step = String(step);
  if (key === 'name') el.maxLength = 180;
  if (key === 'detail') el.maxLength = 300;
  if (key === 'group') el.setAttribute('aria-label', 'Gruppo articolo');
  if (key === 'qty') el.setAttribute('aria-label', 'Quantità');
  if (key === 'internalCost') el.setAttribute('aria-label', 'Costo interno unitario');
  if (key === 'salePrice') el.setAttribute('aria-label', 'Prezzo cliente unitario');
  if (type === 'number') el.inputMode = key === 'qty' || key === 'group' ? 'numeric' : 'decimal';
  return el;
}
function addLine(type, group, initial) {
  const line = initial || {};
  const tr = document.createElement('tr');
  tr.className = type === 'Articolo' ? 'item-row' : 'extra-row';
  const cell = (node) => {
    const td = document.createElement('td');
    td.append(node);
    tr.append(td);
    return td;
  };
  const grp = makeInput('group', 'number', '', 1, 1);
  grp.value = String(line.group || group || 1);
  cell(grp);
  const select = document.createElement('select');
  select.dataset.key = 'type';
  select.setAttribute('aria-label', 'Tipo voce');
  LINE_TYPES.forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v;
    opt.textContent = v;
    select.append(opt);
  });
  select.value = LINE_TYPES.includes(line.type) ? line.type : type;
  cell(select);
  const name = makeInput('name', 'text', 'Articolo / confezione');
  name.value = line.name || '';
  cell(name);
  const detail = makeInput('detail', 'text', 'Colore, misura, materiale...');
  detail.value = line.detail || '';
  cell(detail);
  const qty = makeInput('qty', 'number', '', 1, 1);
  qty.value = line.qty !== undefined ? String(line.qty) : '1';
  cell(qty);
  const internalCost = makeInput('internalCost', 'number', '€', 0, '0.01');
  internalCost.value = line.internalCost === '' || line.internalCost === undefined ? '' : String(line.internalCost);
  cell(internalCost);
  const salePrice = makeInput('salePrice', 'number', '€', 0, '0.01');
  salePrice.value = line.salePrice === '' || line.salePrice === undefined ? '' : String(line.salePrice);
  cell(salePrice);
  const rowTotal = document.createElement('span');
  rowTotal.className = 'row-total';
  rowTotal.textContent = '—';
  cell(rowTotal);
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'line-remove';
  remove.textContent = '×';
  remove.setAttribute('aria-label', 'Rimuovi voce');
  remove.addEventListener('click', () => {
    tr.remove();
    changed = true;
    render();
  });
  cell(remove);

  tr.addEventListener('input', () => { changed = true; render(); });
  tr.addEventListener('change', () => {
    tr.classList.toggle('extra-row', select.value !== 'Articolo');
    changed = true;
    render();
  });
  linesContainer.append(tr);
  render();
  return tr;
}
function readLines() {
  return Array.from(linesContainer.children).map((tr) => {
    const get = (key) => tr.querySelector('[data-key="' + key + '"]').value;
    return {
      group: Math.max(1, Math.trunc(Number(get('group'))) || 1),
      type: get('type'),
      name: get('name').trim(),
      detail: get('detail').trim(),
      qty: Number(get('qty')),
      internalCost: get('internalCost'),
      salePrice: get('salePrice')
    };
  });
}
function nextGroup() {
  return readLines().reduce((max, line) => Math.max(max, line.group), 0) + 1;
}
function lastGroup() {
  const lines = readLines();
  return lines.length ? lines[lines.length - 1].group : 1;
}
function appendText(id, value) { $(id).textContent = value || ''; }
function setOptionalRow(id, labelId, value) {
  const row = $(id);
  row.hidden = !value;
  if (labelId) $(labelId).textContent = value || '';
}

function render() {
  const data = Object.fromEntries(FIELDS.map((id) => [id, $(id).value]));
  const lines = readLines();
  appendText('p-business-name', data['business-name'].trim() || 'Inventía');
  appendText('p-business-tagline', data['business-tagline'].trim());
  $('p-business-contact').textContent = [data['business-phone'], data['business-email'], data['business-address']].map(s => s.trim()).filter(Boolean).join('\n');
  appendText('p-number', data['quote-number'].trim() || 'Da assegnare');
  appendText('p-date', niceDate(data['quote-date']));
  appendText('p-expiry', niceDate(data['quote-expiry']));
  appendText('p-client-name', data['client-name'].trim() || 'Cliente da inserire');
  $('p-client-contact').textContent = [data['client-phone'], data['client-email'], data['client-address']].map(s => s.trim()).filter(Boolean).join('\n');
  appendText('p-delivery-method', data['delivery-method'].trim() || 'Da definire');
  appendText('p-delivery-date', data['delivery-date'] ? 'Prevista: ' + niceDate(data['delivery-date']) : '');

  $('p-lines').replaceChildren();
  let subtotal = 0, internal = 0, costsUnknown = false, linesWithPrice = 0, previousGroup = null;
  for (const [i, line] of lines.entries()) {
    const qty = Number.isFinite(line.qty) && line.qty > 0 ? line.qty : 0;
    const saleCents = cents(line.salePrice);
    const costCents = cents(line.internalCost);
    const saleTotal = Math.round(saleCents * qty);
    const internalTotal = Math.round(costCents * qty);
    subtotal += saleTotal;
    internal += internalTotal;
    if (line.name && line.internalCost === '') costsUnknown = true;
    if (line.name && line.salePrice !== '') linesWithPrice++;
    linesContainer.children[i].querySelector('.row-total').textContent = line.salePrice === '' ? '—' : currency(saleTotal);
    if (!line.name) continue;

    if (line.group !== previousGroup) {
      const row = document.createElement('tr');
      row.className = 'group-row';
      const th = document.createElement('th');
      th.colSpan = 4;
      th.scope = 'rowgroup';
      th.textContent = 'ARTICOLO / GRUPPO ' + line.group;
      row.append(th);
      $('p-lines').append(row);
      previousGroup = line.group;
    }
    const tr = document.createElement('tr');
    if (line.type !== 'Articolo') tr.className = 'extra-line';
    const nameCell = document.createElement('td');
    const strong = document.createElement('strong');
    strong.textContent = line.type === 'Articolo' ? line.name : line.type + ' · ' + line.name;
    nameCell.append(strong);
    if (line.detail) {
      const small = document.createElement('small');
      small.textContent = line.detail;
      nameCell.append(small);
    }
    tr.append(nameCell);
    [numberFormat.format(qty), line.salePrice === '' ? '—' : currency(saleCents), line.salePrice === '' ? '—' : currency(saleTotal)].forEach((value) => {
      const td = document.createElement('td');
      td.className = 'numeric';
      td.textContent = value;
      tr.append(td);
    });
    $('p-lines').append(tr);
  }
  $('empty-lines').hidden = linesWithPrice > 0 || lines.some(line => line.name);
  const discount = nonNegativeCents('global-discount');
  const shipping = nonNegativeCents('shipping-fee');
  const other = nonNegativeCents('other-fees');
  const tax = nonNegativeCents('tax-amount');
  const deposit = nonNegativeCents('deposit');
  const total = Math.max(0, subtotal - discount + shipping + other + tax);
  const balance = Math.max(0, total - deposit);
  appendText('editor-total', currency(total));
  appendText('p-subtotal', currency(subtotal));
  appendText('p-total', currency(total));
  appendText('internal-cost', costsUnknown ? 'Parziale: ' + currency(internal) : currency(internal));
  appendText('internal-margin', costsUnknown ? 'Costi da completare' : currency(subtotal - discount - internal));
  setOptionalRow('p-discount-wrap', 'p-discount', discount ? '−' + currency(discount) : '');
  setOptionalRow('p-shipping-wrap', 'p-shipping', shipping ? currency(shipping) : '');
  setOptionalRow('p-other-wrap', 'p-other', other ? currency(other) : '');
  setOptionalRow('p-tax-wrap', 'p-tax', tax ? currency(tax) : '');
  setOptionalRow('p-deposit-wrap', 'p-deposit', deposit ? currency(deposit) : '');
  setOptionalRow('p-balance-wrap', 'p-balance', deposit ? currency(balance) : '');
  for (const [row, target, key] of [
    ['p-notes-wrap','p-notes','quote-notes'],
    ['p-payment-wrap','p-payment','payment-terms'],
    ['p-terms-wrap','p-terms','quote-terms']
  ]) {
    const value = data[key].trim();
    $(row).hidden = !value;
    appendText(target, value);
  }
}
function validateQuote() {
  if (!$('business-name').value.trim()) return 'Inserisci il nome della tua attività.';
  if (!$('quote-number').value.trim()) return 'Inserisci il numero del preventivo prima di stamparlo.';
  if (!$('client-name').value.trim()) return 'Inserisci il nome del cliente prima di stamparlo.';
  const lines = readLines();
  const useful = lines.filter(line => line.name || line.detail || line.salePrice !== '');
  if (!useful.length) return 'Aggiungi almeno un articolo con prezzo.';
  for (const [i, line] of lines.entries()) {
    if (!line.name && line.salePrice === '' && !line.detail) continue;
    if (!line.name) return 'Inserisci la descrizione per la voce ' + (i + 1) + '.';
    if (!Number.isInteger(line.qty) || line.qty < 1) return 'Controlla la quantità nella voce ' + (i + 1) + '.';
    if (line.salePrice === '' || !Number.isFinite(Number(line.salePrice)) || Number(line.salePrice) < 0) return 'Inserisci un prezzo cliente valido nella voce ' + (i + 1) + '.';
  }
  const subtotal = lines.reduce((acc, line) => acc + cents(line.salePrice) * (Number.isInteger(line.qty) ? line.qty : 0), 0);
  if (nonNegativeCents('global-discount') > subtotal) return 'Lo sconto supera il subtotale delle voci.';
  const total = subtotal - nonNegativeCents('global-discount') + nonNegativeCents('shipping-fee') + nonNegativeCents('other-fees') + nonNegativeCents('tax-amount');
  if (nonNegativeCents('deposit') > total) return "L'acconto richiesto è superiore al totale preventivo.";
  return '';
}
/* Ricevuta da preventivo: conferma manuale del pagamento, nessuna nuova vendita POS. */
function quoteSnapshot() {
  return {
    format: 'inventia-preventivo-v1',
    createdAt: new Date().toISOString(),
    fields: Object.fromEntries(FIELDS.map(id => [id, $(id).value])),
    lines: readLines()
  };
}
function activeQuoteTotalCents() {
  const values = readLines().reduce((sum, line) => {
    return sum + (Number.isInteger(line.qty) && line.qty > 0
      ? cents(line.salePrice) * line.qty : 0);
  }, 0);
  return Math.max(0, values - nonNegativeCents('global-discount') +
    nonNegativeCents('shipping-fee') + nonNegativeCents('other-fees') +
    nonNegativeCents('tax-amount'));
}
function existingQuotePayments() {
  const number = normalizedQuoteKey($('quote-number').value);
  return number ? readReceipts(localStorage).filter(rec =>
    rec.kind === 'quote-manual' && rec.quoteKey === number) : [];
}
function previousQuotePayments() {
  const records = existingQuotePayments();
  const total = activeQuoteTotalCents();
  if (records.some(rec => rec.totalCents !== total ||
      rec.clientName !== $('client-name').value.trim() ||
      rec.businessName !== $('business-name').value.trim())) {
    throw new Error('Il preventivo è cambiato rispetto alle ricevute già emesse: verifica il numero e i prezzi.');
  }
  return records.reduce((sum,rec) => sum + (Number(rec.paidCents) || 0),0);
}
function updateQuoteReceiptBalance() {
  const total = activeQuoteTotalCents(), paid = cents($('quote-receipt-paid').value);
  $('quote-receipt-order-total').textContent = currency(total);
  try {
    const previous = previousQuotePayments();
    $('quote-receipt-previous').textContent = currency(previous);
    $('quote-receipt-balance').textContent = currency(Math.max(0,total-previous-paid));
  } catch (error) {
    $('quote-receipt-previous').textContent = 'Da verificare';
    $('quote-receipt-balance').textContent = 'Da verificare';
  }
}
function closeQuoteReceiptPanel() {
  $('quote-receipt-panel').hidden = true;
  $('quote-receipt-confirmed').checked = false;
}
function openQuoteReceiptPanel() {
  const err = validateQuote();
  if (err) return showStatus(err,true);
  $('quote-receipt-panel').hidden = false;
  $('quote-receipt-confirmed').checked = false;
  try {
    $('quote-receipt-paid').value = (Math.max(0,activeQuoteTotalCents()-previousQuotePayments())/100).toFixed(2);
  } catch(error) {
    $('quote-receipt-paid').value = '';
    showStatus(error.message,true);
  }
  $('quote-receipt-cash').value = '';
  updateQuoteReceiptBalance();
  $('quote-receipt-panel').scrollIntoView({behavior:'auto',block:'start'});
}
function createPaidQuoteReceipt() {
  const err = validateQuote();
  if (err) return showStatus(err,true);
  if (!$('quote-receipt-confirmed').checked) {
    return showStatus('Conferma prima che il pagamento sia stato realmente incassato.',true);
  }
  try {
    const snapshot = quoteSnapshot();
    const previous = previousQuotePayments();
    const receipt = buildQuoteReceipt(snapshot, {
      payment:$('quote-receipt-payment').value,
      paidAmount:$('quote-receipt-paid').value,
      cashReceived:$('quote-receipt-cash').value,
      alreadyPaidCents: previous
    });
    saveReceipt(localStorage,receipt);
    closeQuoteReceiptPanel();
    changed = false;
    window.location.assign('./ricevuta.html?id='+encodeURIComponent(receipt.id));
  } catch (error) {
    showStatus(error instanceof Error ? error.message : 'Impossibile creare la ricevuta.',true);
  }
}

function exportJson() {
  const obj = {
    format: 'inventia-preventivo-v1',
    createdAt: new Date().toISOString(),
    fields: Object.fromEntries(FIELDS.map((id) => [id, $(id).value])),
    lines: readLines()
  };
  const text = JSON.stringify(obj, null, 2);
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const safeNumber = ($('quote-number').value.trim() || 'senza-numero').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 42);
  anchor.href = url;
  anchor.download = 'Inventia-preventivo-' + safeNumber + '.json';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  changed = false;
  showStatus('Bozza esportata sul dispositivo. Il file JSON contiene i dati del cliente: non pubblicarlo su GitHub e non inviarlo al cliente.', false);
}
function applyDraft(obj) {
  closeQuoteReceiptPanel();
  if (!obj || obj.format !== 'inventia-preventivo-v1' || !obj.fields || !Array.isArray(obj.lines)) {
    throw new Error('Il file non è una bozza Inventía compatibile.');
  }
  if (obj.lines.length > 100) throw new Error('La bozza contiene troppe voci.');
  for (const id of FIELDS) {
    const value = obj.fields[id];
    $(id).value = typeof value === 'string' ? value.slice(0, 1800) : '';
  }
  linesContainer.replaceChildren();
  for (const item of obj.lines) {
    if (!item || typeof item !== 'object') continue;
    const type = LINE_TYPES.includes(item.type) ? item.type : 'Altro';
    addLine(type, 1, {
      group: Number.isInteger(Number(item.group)) && Number(item.group) >= 1 ? Number(item.group) : 1,
      type,
      name: String(item.name || '').slice(0, 180),
      detail: String(item.detail || '').slice(0, 300),
      qty: Number.isFinite(Number(item.qty)) && Number(item.qty) >= 1 ? Math.trunc(Number(item.qty)) : 1,
      internalCost: item.internalCost === '' || item.internalCost == null ? '' : Math.max(0, Number(item.internalCost) || 0),
      salePrice: item.salePrice === '' || item.salePrice == null ? '' : Math.max(0, Number(item.salePrice) || 0)
    });
  }
  if (!linesContainer.children.length) addLine('Articolo', 1);
  render();
  changed = false;
}
function resetQuote() {
  closeQuoteReceiptPanel();
  $('quote-form').reset();
  linesContainer.replaceChildren();
  const now = new Date();
  $('quote-date').value = localDate(now);
  const expiry = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 15);
  $('quote-expiry').value = localDate(expiry);
  addLine('Articolo', 1);
  changed = false;
  showStatus('', false);
}
$('open-quote-receipt').addEventListener('click', openQuoteReceiptPanel);
$('close-quote-receipt').addEventListener('click', closeQuoteReceiptPanel);
$('create-quote-receipt').addEventListener('click', createPaidQuoteReceipt);
$('quote-receipt-paid').addEventListener('input', updateQuoteReceiptBalance);
$('quote-form').addEventListener('input', () => { if (!$('quote-receipt-panel').hidden) updateQuoteReceiptBalance(); });
$('quote-form').addEventListener('submit', (e) => e.preventDefault());
$('quote-form').addEventListener('input', () => { changed = true; render(); });
$('quote-form').addEventListener('change', () => { changed = true; render(); });
$('add-item').addEventListener('click', () => { addLine('Articolo', nextGroup()); changed = true; });
$('add-extra').addEventListener('click', () => { addLine('Pacchetto regalo', lastGroup()); changed = true; });
$('new-quote').addEventListener('click', () => {
  if (!changed || window.confirm('Creare un nuovo preventivo? I dati non esportati andranno persi.')) resetQuote();
});
$('export-quote').addEventListener('click', exportJson);
$('import-quote').addEventListener('change', async (event) => {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  event.target.value = '';
  if (file.size > 1024 * 1024) return showStatus('Bozza troppo grande: massimo 1 MB.', true);
  try {
    const draft = JSON.parse(await file.text());
    if (changed && !window.confirm('Caricare la bozza sostituendo il preventivo attuale?')) return;
    applyDraft(draft);
    showStatus('Bozza caricata dal dispositivo. Controlla prezzi e condizioni prima di stamparla.', false);
  } catch (e) { showStatus(e instanceof Error ? e.message : 'Impossibile leggere la bozza.', true); }
});
$('print-quote').addEventListener('click', () => {
  const err = validateQuote();
  if (err) { showStatus(err, true); return; }
  showStatus('', false);
  render();
  window.print();
});
resetQuote();
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
