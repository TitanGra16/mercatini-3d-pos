import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createStore, normalizeUnitPrice, extractProductCode, computeCartTotals } from '../docs/js/store.js';
import { createApiClient, isValidAppsScriptUrl } from '../docs/js/api.js';
const memory=()=>{const m=new Map();return {getItem:k=>m.get(k)||null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};};
const product=(code,stock=5,price=3)=>({code,name:'Prodotto '+code,price,remaining:stock,minStock:1,stockStatus:stock===null?'Da contare':'Disponibile',marketActive:true});
const storeWith=(products)=>{const s=createStore(memory());s.saveCatalogState({products});return s;};
describe('Inventia webapp v2 — vendite, prezzi e scorte',()=>{
 it('codice QR ART e codici mai inventati',()=>{
   assert.equal(extractProductCode('art-001'),'ART-001');
   assert.equal(extractProductCode('https://example.it/?code=art-017'),'ART-017');
   assert.equal(extractProductCode('ART 001'),'');
 });
 it('prezzi personalizzabili e importi validi',()=>{
   assert.equal(normalizeUnitPrice('2.50'),2.5);
   assert.equal(normalizeUnitPrice(''),null);
   assert.equal(normalizeUnitPrice(0),0);
   assert.throws(()=>normalizeUnitPrice(-1),/prezzo/i);
 });
 it('non accoda vendite senza inventario verificato',()=>{
   const s=storeWith([product('ART-001',null)]);
   assert.throws(()=>s.enqueueSale({code:'ART-001',qty:1,unitPrice:3}),/conta prima/i);
   assert.equal(s.getPendingQueue().length,0);
 });
 it('non accoda vendite senza prezzo, anche con giacenza',()=>{
   const s=storeWith([product('ART-001',4,null)]);
   assert.throws(()=>s.enqueueSale({code:'ART-001',qty:1,unitPrice:null}),/prezzo/i);
   assert.equal(s.getPendingQueue().length,0);
 });
 it('vendita singola conserva il prezzo scelto e scala la coda offline',()=>{
   const s=storeWith([product('ART-001',5,3)]);
   const sold=s.enqueueSale({code:'ART-001',qty:2,unitPrice:2.5,discount:0.5});
   assert.equal(sold.unitPrice,2.5);
   assert.equal(s.findProductByCode('ART-001').remaining,3);
   assert.equal(s.getPendingQueue().length,1);
 });
 it('righe uguali con prezzo diverso NON si fondono',()=>{
   const s=storeWith([product('ART-001',5,3)]);
   s.addToCart({code:'ART-001',unitPrice:3,qty:1});
   s.addToCart({code:'ART-001',unitPrice:2,qty:1});
   assert.equal(s.getCart().items.length,2);
   s.addToCart({code:'ART-001',unitPrice:3,qty:1});
   assert.equal(s.getCart().items.length,2);
   assert.equal(s.getCart().items[0].qty,2);
 });
 it('prezzo carrello modificabile senza cambiare listino',()=>{
   const s=storeWith([product('ART-001',3,4)]);
   const cart=s.addToCart({code:'ART-001',qty:1});
   assert.equal(cart.items[0].unitPrice,4);
   s.updateCartItemPrice(cart.items[0].id,'1.75');
   assert.equal(s.getCart().items[0].unitPrice,1.75);
   assert.equal(s.findProductByCode('ART-001').price,4);
   const entries=s.checkoutCart({market:'Stiffe',payment:'Contanti'});
   assert.equal(entries[0].unitPrice,1.75);
 });
 it('sconto eccessivo non passa al checkout',()=>{
   const s=storeWith([product('ART-001',4,3)]);
   s.addToCart({code:'ART-001',qty:1});
   assert.throws(()=>s.checkoutCart({market:'Stiffe',cartDiscount:100}),/sconto/i);
   assert.equal(s.getCart().items.length,1);
 });
 it('nel carrello incompleto il totale non inventa un prezzo',()=>{
   const cart={items:[{code:'ART-001',qty:1,unitPrice:null,discount:0}],cartDiscount:0};
   assert.equal(computeCartTotals(cart).grandTotal,null);
 });
 it('endpoint Apps Script validato prima di inviare PIN',()=>{
   assert.equal(isValidAppsScriptUrl('https://script.google.com/macros/s/TEST_123/exec'),true);
   assert.equal(isValidAppsScriptUrl('https://example.com/macros/s/TEST_123/exec'),false);
 });
 it('client rifiuta backend legacy senza fare POST',async()=>{
   let calls=[];
   const api=createApiClient({fetchFn:async(url,opts)=>{calls.push(opts.method);return {status:200,text:async()=>JSON.stringify({ok:true,action:'ping'})};}});
   await assert.rejects(api.recordSales('https://script.google.com/macros/s/TEST_123/exec','123456',[]),/backend precedente/i);
   assert.deepEqual(calls,['GET']);
 });
 it('client invia il codice di versione e prezzo solo dopo ping compatibile',async()=>{
   let bodies=[];
   const api=createApiClient({fetchFn:async(url,opts)=>{
     if(opts.method==='POST') {bodies.push(JSON.parse(opts.body));return {status:200,text:async()=>JSON.stringify({ok:true,inserted:[]})};}
     return {status:200,text:async()=>JSON.stringify({ok:true,action:'ping',schema:'inventia-pos-v2'})};
   }});
   await api.recordSales('https://script.google.com/macros/s/TEST_123/exec','123456',[{code:'ART-001',unitPrice:2.5}]);
   assert.equal(bodies.length,1);
   assert.equal(bodies[0].clientSchema,'inventia-pos-v2');
   assert.equal(bodies[0].sales[0].unitPrice,2.5);
 });
 it('interfaccia ha campi prezzo e non contiene il comando catalogo legacy',()=>{
   const html=fs.readFileSync('docs/index.html','utf8');
   const app=fs.readFileSync('docs/js/app.js','utf8');
   assert.match(html,/id="sale-price"/);
   assert.match(app,/handleCartPriceChange/);
   assert.doesNotMatch(html,/btn-sync-market-catalog/);
   assert.match(app,/Number\(sale\.row\) >= 75/);
 });
});
