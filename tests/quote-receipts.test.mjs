import test from 'node:test';
import assert from 'node:assert/strict';
import { buildQuoteReceipt } from '../docs/js/quote-receipts.js';
import { saveReceipt, receiptById, receiptStatus } from '../docs/js/receipts.js';

const draft = () => ({
 format:'inventia-preventivo-v1',
 fields:{
  'business-name':'Inventía',
  'quote-number':'PREV-007',
  'client-name':'Cliente Test',
  'global-discount':'2',
  'shipping-fee':'3',
  'other-fees':'',
  'tax-amount':'',
  'client-phone':'3331234567',
  'client-email':'test@example.com',
  'client-address':'Indirizzo test',
  'quote-notes':'Costo interno da non mostrare'
 },
 lines:[
  {group:1,type:'Articolo',name:'Decorazione',detail:'Rosso',qty:2,salePrice:'10.00',internalCost:'3.50'},
  {group:1,type:'Pacchetto regalo',name:'Confezione',detail:'Fiocco oro',qty:1,salePrice:'2.00',internalCost:'0.50'}
 ]
});
class MemStore {
 constructor(){this.data = new Map();}
 getItem(k){return this.data.get(k)??null;}
 setItem(k,v){this.data.set(k,String(v));}
}
test('preventivo saldato: stesso totale, dettagli e nessun acconto',()=>{
 const r=buildQuoteReceipt(draft(),{payment:'Contanti',cashReceived:'30'});
 assert.equal(r.kind,'quote-manual');
 assert.equal(r.grossCents,2500);
 assert.equal(r.discountCents,200);
 assert.equal(r.totalCents,2300);
 assert.equal(r.paidCents,2300);
 assert.equal(r.remainingCents,0);
 assert.equal(r.cashReceivedCents,3000);
 assert.equal(r.changeCents,700);
 assert.deepEqual(r.lines.map(x=>x.totalCents),[2000,0,300]);
 assert.equal(r.lines[1].name,'Pacchetto regalo · Confezione');
 assert.equal(r.lines[1].detail,'Fiocco oro');
 assert.equal(receiptStatus(r),'manuale');
 assert.ok(r.reference.includes('PREV-007'));
 const raw=JSON.stringify(r);
 for(const sensitive of ['3331234567','test@example.com','Indirizzo test','Costo interno','internalCost','margin']) {
  assert.ok(!raw.includes(sensitive),sensitive+' must not appear');
 }
 const storage=new MemStore();
 saveReceipt(storage,r);
 assert.equal(receiptById(storage,r.id).totalCents,2300);
 assert.equal(saveReceipt(storage,r),r.id);
});
test('nessun pagamento parziale e prezzi invalidi',()=>{
 assert.throws(()=>buildQuoteReceipt(draft(),{payment:'Contanti',cashReceived:'10'}),/Contanti ricevuti/);
 const zero=draft();zero.lines=[{type:'Articolo',name:'Gratis',qty:1,salePrice:'0'}];zero.fields['global-discount']='0';zero.fields['shipping-fee']='0';
 assert.throws(()=>buildQuoteReceipt(zero,{payment:'Contanti'}),/maggiore di zero/);
 const bad=draft();bad.lines[0].salePrice='';
 assert.throws(()=>buildQuoteReceipt(bad,{payment:'Contanti'}),/Importo non valido/);
 const invalid=draft();invalid.fields['global-discount']='100';
 assert.throws(()=>buildQuoteReceipt(invalid,{payment:'Contanti'}),/sconto supera/);
});
test('extra con righe vuote: identificatori univoci',()=>{
 const d=draft();
 d.lines.unshift({type:'Articolo',name:'',detail:'',qty:1,salePrice:''});
 const r=buildQuoteReceipt(d,{payment:'POS / Carta'});
 const ids=r.lines.map(x=>x.txId);
 assert.equal(new Set(ids).size,ids.length);
 assert.equal(r.paidCents,r.totalCents);
});
