/* Conversione di un preventivo Inventía in ricevuta di cortesia MANUALE.
 * NON scrive alcuna vendita nel POS/Registro e non scala le scorte.
 * Copia SOLO il nome del cliente, mai telefono, email, indirizzo o costi interni.
 */
const MAX_LINES = 100;
const QUOTE_FORMAT = 'inventia-preventivo-v1';
function cents(raw, label, { optional = false } = {}) {
  if ((raw === '' || raw === undefined || raw === null) && optional) return 0;
  if (raw === '' || raw === undefined || raw === null ||
      !Number.isFinite(Number(raw)) || Number(raw) < 0 || Number(raw) > 1000000) {
    throw new Error('Importo non valido: ' + label + '.');
  }
  return Math.round(Number(raw) * 100);
}
function cleaned(value, length = 200) {
  return String(value || '').trim().slice(0, length);
}
function makeId() {
  const values = new Uint32Array(2);
  crypto.getRandomValues(values);
  return 'quote_' + Array.from(values).map(v => v.toString(16).padStart(8, '0')).join('');
}
export function normalizedQuoteKey(number) {
  return cleaned(number, 48).toLocaleLowerCase('it-IT');
}
export function buildQuoteReceipt(draft, { payment, paidAmount, cashReceived = '', alreadyPaidCents = 0 } = {}) {
  if (!draft || draft.format !== QUOTE_FORMAT || !draft.fields ||
      !Array.isArray(draft.lines) || draft.lines.length < 1 || draft.lines.length > MAX_LINES) {
    throw new Error('Preventivo mancante o non compatibile.');
  }
  const fields = draft.fields, quoteNumber = cleaned(fields['quote-number'], 48);
  const businessName = cleaned(fields['business-name'], 100);
  const clientName = cleaned(fields['client-name'], 160);
  const method = cleaned(payment, 70);
  if (!quoteNumber || !businessName || !clientName || !method) {
    throw new Error('Completa numero preventivo, attività, cliente e metodo di pagamento.');
  }
  const id = makeId();
  const lines = [];
  let gross = 0;
  for (const [i, line] of draft.lines.entries()) {
    if (!line || typeof line !== 'object') continue;
    const name = cleaned(line.name, 180), detail = cleaned(line.detail, 300);
    const isBlank = !name && !detail &&
      (line.salePrice === '' || line.salePrice === null || line.salePrice === undefined);
    if (isBlank) continue;
    if (!name) throw new Error('Voce ' + (i + 1) + ': inserisci la descrizione.');
    const qty = Number(line.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 999) {
      throw new Error('Voce ' + (i + 1) + ': quantità non valida.');
    }
    const price = cents(line.salePrice, 'prezzo voce ' + (i + 1));
    const total = price * qty;
    if (!Number.isSafeInteger(total)) throw new Error('Prezzo totale troppo alto.');
    const category = cleaned(line.type, 50);
    const description = (category && category !== 'Articolo' ? category + ' · ' : '') + name;
    lines.push({
      txId: id + '_' + i,
      code: '',
      name: description.slice(0, 180),
      detail, qty,
      unitPriceCents: price,
      rowGrossCents: total,
      discountCents: 0,
      totalCents: total,
      confirmed: true,
      voided: false
    });
    gross += total;
  }
  if (!lines.length) throw new Error('Il preventivo non contiene articoli con prezzo.');
  const discount = cents(fields['global-discount'], 'sconto generale', { optional: true });
  if (discount > gross) throw new Error('Lo sconto supera il subtotale delle voci.');
  let rest = discount;
  // Sconto generale ripartito in centesimi senza nessuna riga negativa.
  for (let i = lines.length - 1; i >= 0 && rest > 0; i--) {
    const taken = Math.min(rest, lines[i].totalCents);
    lines[i].discountCents += taken;
    lines[i].totalCents -= taken;
    rest -= taken;
  }
  if (rest !== 0) throw new Error('Sconto non distribuibile.');
  function charge(name, raw) {
    const value = cents(raw, name, {optional:true});
    if (value) {
      lines.push({txId: id + '_' + lines.length, code:'',
        name, detail:'', qty:1, unitPriceCents:value, rowGrossCents:value,
        discountCents:0, totalCents:value, confirmed:true, voided:false});
      gross += value;
    }
  }
  charge('Consegna aggiuntiva', fields['shipping-fee']);
  charge('Altri addebiti', fields['other-fees']);
  charge('IVA / imposte indicate nel preventivo', fields['tax-amount']);
  const orderTotalCents = gross - discount;
  if (!Number.isSafeInteger(alreadyPaidCents) || alreadyPaidCents < 0 ||
      alreadyPaidCents >= orderTotalCents) throw new Error('Il preventivo risulta già interamente saldato.');
  const paidCents = cents(paidAmount, 'somma effettivamente incassata');
  if (paidCents <= 0 || paidCents > orderTotalCents - alreadyPaidCents) {
    throw new Error("L'importo incassato deve essere maggiore di zero e non superare il totale.");
  }
  let givenCents = null;
  if (/contant/i.test(method) && cashReceived !== '') {
    givenCents = cents(cashReceived, 'contanti ricevuti');
    if (givenCents < paidCents) throw new Error('Contanti ricevuti inferiori alla somma incassata.');
  }
  const now = new Date();
  const iso = now.toISOString();
  return {
    version: 1,
    kind: 'quote-manual',
    id,
    quoteKey: normalizedQuoteKey(quoteNumber),
    quoteNumber,
    businessName,
    clientName,
    reference: 'RP-' + cleaned(quoteNumber.replace(/[^A-Za-z0-9_-]/g, '-'), 24) +
      '-' + id.slice(-6).toUpperCase(),
    date: [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-'),
    createdAt: iso,
    market: 'Ordine da preventivo',
    payment: method,
    demo: false,
    grossCents: gross,
    discountCents: discount,
    totalCents: orderTotalCents,
    paidCents,
    alreadyPaidCents,
    remainingCents: orderTotalCents - alreadyPaidCents - paidCents,
    cashReceivedCents: givenCents,
    changeCents: givenCents === null ? null : givenCents - paidCents,
    // Nessun dato di contatto, nota operatore, costo unitario interno o margine.
    lines
  };
}
