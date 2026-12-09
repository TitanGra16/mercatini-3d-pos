import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RECEIPTS_KEY, RECEIPTS_LIMIT, buildReceipt, saveReceipt, readReceipts,
  receiptById, receiptStatus, confirmReceiptLines, voidReceiptLines,
  clearDemoReceipts, receiptEur
} from '../docs/js/receipts.js';

class MemoryStorage {
  data = new Map();
  getItem(key) { return this.data.get(key) ?? null; }
  setItem(key, value) { this.data.set(key, String(value)); }
  removeItem(key) { this.data.delete(key); }
}

const basic = (txId = 'tx_001', rest = {}) => ({
  txId, market:'Tussio', date:'2026-12-09', createdAt:'2026-12-09T14:02:00.000Z',
  code:'ART-001', productName:'Bradipo Flexi', qty:1, unitPrice:3, discount:0,
  payment:'Contanti', note:'[OPERATORE] dati interni riservati', ...rest
});

test('scontrino multi-articolo: sconti ripartiti, importi in centesimi e resto esatti', () => {
  const receipt = buildReceipt([
    basic('tx_A', {qty:2,unitPrice:3.5,discount:1.33}),
    basic('tx_B', {code:'ART-015',productName:'Pallina Natale',qty:1,unitPrice:4,discount:0.67})
  ], {cashReceived:'10.00'});
  assert.equal(receipt.lines.length, 2);
  assert.equal(receipt.grossCents, 1100);
  assert.equal(receipt.discountCents, 200);
  assert.equal(receipt.totalCents, 900);
  assert.equal(receipt.cashReceivedCents, 1000);
  assert.equal(receipt.changeCents, 100);
  assert.equal(receipt.lines[0].totalCents, 567);
  assert.equal(receipt.lines[1].totalCents, 333);
  assert.match(receipt.reference, /^R-20261209-[A-Z0-9_]+$/);
  assert.doesNotMatch(JSON.stringify(receipt), /OPERATORE|riservati/);
  assert.equal(receiptStatus(receipt), 'in_attesa');
  assert.match(receiptEur(receipt.totalCents), /9,00/);
});

test('la stampa non è una seconda vendita e le ricevute sono locali per dispositivo', () => {
  const storage = new MemoryStorage(), another = new MemoryStorage();
  const receipt = buildReceipt([basic()]);
  assert.equal(saveReceipt(storage, receipt), 'tx_001');
  assert.equal(saveReceipt(storage, receipt), 'tx_001');
  assert.equal(readReceipts(storage).length, 1);
  assert.equal(receiptById(storage, 'tx_001').lines[0].code, 'ART-001');
  assert.equal(receiptById(another, 'tx_001'), null);
  assert.equal(receiptById(storage, '../../etc/passwd'), null);
  assert.ok(storage.getItem(RECEIPTS_KEY).includes('Tussio'));
});

test('sincronizzazione parziale non produce ricevuta falsamente confermata', () => {
  const storage = new MemoryStorage();
  const receipt = buildReceipt([basic('tx_1'), basic('tx_2')]);
  saveReceipt(storage, receipt);
  assert.equal(confirmReceiptLines(storage, ['tx_1']), 1);
  assert.equal(receiptStatus(receiptById(storage, 'tx_1')), 'in_attesa');
  assert.equal(confirmReceiptLines(storage, ['tx_2']), 1);
  assert.equal(receiptStatus(receiptById(storage, 'tx_1')), 'confermata');
  assert.equal(voidReceiptLines(storage, ['tx_2']), 1);
  assert.equal(receiptStatus(receiptById(storage, 'tx_1')), 'annullata');
  assert.equal(voidReceiptLines(storage, ['tx_2']), 0);
});

test('demo e dati reali sono separati: pulizia demo senza toccare le vendite', () => {
  const storage = new MemoryStorage();
  saveReceipt(storage, buildReceipt([basic('tx_real')]));
  saveReceipt(storage, buildReceipt([basic('tx_demo')], {demo:true}));
  confirmReceiptLines(storage,['tx_demo']);
  assert.equal(receiptStatus(receiptById(storage, 'tx_demo')), 'demo');
  assert.equal(clearDemoReceipts(storage), 1);
  assert.equal(receiptById(storage, 'tx_demo'), null);
  assert.equal(receiptStatus(receiptById(storage, 'tx_real')), 'in_attesa');
});

test('archivio limitato, input invalidi rifiutati e nessuna perdita silenziosa se corrotto', () => {
  const storage = new MemoryStorage();
  for (let i=0;i<RECEIPTS_LIMIT+8;i++) {
    saveReceipt(storage, buildReceipt([basic('tx_'+i)]));
  }
  assert.equal(readReceipts(storage).length, RECEIPTS_LIMIT);
  assert.equal(receiptById(storage, 'tx_0'), null);
  assert.throws(() => buildReceipt([basic('tx_wrong', {qty:1,unitPrice:2,discount:3})]), /Sconto/);
  assert.throws(() => buildReceipt([basic('tx_wrong', {unitPrice:null})]), /Prezzo/);
  assert.throws(() => buildReceipt([basic('tx_wrong'), basic('tx_wrong')]), /duplicato/);
  storage.setItem(RECEIPTS_KEY, '{"broken"');
  assert.deepEqual(readReceipts(storage), []);
  assert.throws(() => saveReceipt(storage, buildReceipt([basic('tx_new')])), /non leggibile/);
});
