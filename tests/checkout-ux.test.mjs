import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createStore, computeCartTotals } from '../docs/js/store.js';

const read=(path)=>fs.readFileSync(path,'utf8');
const memory=()=>{
  const vals=new Map();
  return {getItem:(k)=>vals.get(k)??null,setItem:(k,v)=>vals.set(k,v),removeItem:(k)=>vals.delete(k)};
};
const mockProduct=(code,stock=10,price=3)=>({
  code,name:'Prodotto '+code,category:'Mini Animali',price,remaining:stock,
  marketActive:true,minStock:1,stockStatus:stock===null?'Da contare':'Disponibile'
});
const configuredStore=()=>{
  const s=createStore(memory());
  s.saveSettings({activeMarket:'Stiffe',operatorName:'Mario'});
  s.saveCatalogState({products:[mockProduct('ART-001'),mockProduct('ART-002',4,null)]});
  return s;
};

describe('Inventía — Cassa semplice e scontrino affidabile',()=>{
  it('un solo pulsante pagamento principale e opzioni facoltative chiuse',()=>{
    const html=read('docs/index.html');
    assert.match(html,/id="btn-cart-checkout"/);
    assert.match(html,/id="cart-more-options" class="cart-more-options"/);
    assert.match(html,/id="cart-cash-given"/);
    assert.match(html,/id="cart-note"/);
    assert.match(html,/id="cart-discount"/);
    assert.match(html,/id="cart-items-list"/);
    assert.doesNotMatch(html,/<details[^>]+cart-more-options[^>]+open/);
    assert.match(html,/Scontrino in corso/);
    assert.match(html,/Continua al pagamento/);
  });
  it('pagamento unico per uno o più articoli, senza vendita singola separata',()=>{
    const html=read('docs/index.html');
    assert.match(html,/<dialog id="checkout-dialog"/);
    assert.match(html,/id="checkout-payment-primary"/);
    assert.match(html,/id="checkout-payment-secondary"/);
    assert.match(html,/id="checkout-total"/);
    assert.doesNotMatch(html,/id="scan-mode-bar"/);
    assert.doesNotMatch(html,/id="btn-mode-single"/);
    assert.doesNotMatch(html,/id="btn-mode-burst"/);
    assert.doesNotMatch(html,/id="btn-single-checkout"/);
    assert.doesNotMatch(html,/<details id="single-sale-details"/);
    assert.match(html,/Ogni prodotto toccato o QR letto aggiunge subito/);
    assert.match(html,/id="checkout-market"/);
    assert.match(html,/id="btn-back-checkout"/);
    assert.match(html,/id="btn-close-checkout"/);
  });
  it('interazioni carrello pagamenti e chiusura sempre collegate',()=>{
    const js=read('docs/js/app.js');
    assert.match(js,/function openCheckoutDialog\(mode\)/);
    assert.match(js,/function closeCheckoutDialog\(\)/);
    assert.match(js,/onPay:\s*\(method\) =>/);
    assert.match(js,/handleCheckoutCart\(method\)/);
    assert.match(js,/handleBurstScanToCart\(product.code\)/);
    assert.match(js,/export function onQrCodeDetected\(rawText\) \{\s*handleBurstScanToCart\(rawText\)/);
    assert.match(js,/openCheckoutDialog\('cart'\)/);
    assert.doesNotMatch(js,/openCheckoutDialog\('single'\)/);
    assert.match(js,/undoSaleFast\(/);
    assert.match(js,/checkout-dialog'\)\.addEventListener\('close'/);
    assert.doesNotMatch(js,/renderPaymentButtons\(\$\('cart-payment-primary'\)/);
    assert.doesNotMatch(js,/renderPaymentButtons\(\$\('payment-primary'\)/);
  });
  it('singolo articolo entra direttamente nello stesso scontrino e può essere incassato',()=>{
    const s=configuredStore();
    assert.equal(s.getSettings().burstCartMode,true);
    s.addToCart({code:'ART-001',qty:1,unitPrice:3});
    assert.equal(computeCartTotals(s.getCart()).itemsCount,1);
    const entries=s.checkoutCart({market:'Stiffe',payment:'Contanti'});
    assert.equal(entries.length,1);
    assert.equal(entries[0].qty,1);
    assert.equal(s.getCart().items.length,0);
  });

  it('due tocchi dello stesso prodotto sommano le quantità, senza creare due pagamenti',()=>{
    const s=configuredStore();
    s.addToCart({code:'ART-001',qty:1,unitPrice:3});
    s.addToCart({code:'ART-001',qty:1,unitPrice:3});
    assert.equal(s.getCart().items.length,1);
    assert.equal(s.getCart().items[0].qty,2);
    assert.equal(computeCartTotals(s.getCart()).grandTotal,6);
    assert.equal(s.checkoutCart({market:'Stiffe',payment:'POS / Carta'}).length,1);
  });

  it('totale ed eventuale sconto corretti prima del pagamento',()=>{
    const s=configuredStore();
    s.addToCart({code:'ART-001',qty:2,unitPrice:3});
    s.addToCart({code:'ART-002',qty:1,unitPrice:4.5});
    s.setCartMeta({cartDiscount:1.5});
    const sum=computeCartTotals(s.getCart());
    assert.equal(sum.itemsCount,3);
    assert.equal(sum.grandTotal,9);
    const entries=s.checkoutCart({market:'Stiffe',payment:'POS / Carta'});
    assert.equal(entries.length,2);
    assert.equal(s.getCart().items.length,0);
    assert.equal(s.getPendingQueue().length,2);
    assert.equal(entries.reduce((x,e)=>x + (e.qty*e.unitPrice-e.discount),0),9);
    assert.ok(entries.every(e=>e.market==='Stiffe'&&e.payment==='POS / Carta'));
  });
  it('prezzo assente impedisce di chiudere senza inventare importi',()=>{
    const s=configuredStore();
    s.addToCart({code:'ART-002',qty:1,unitPrice:null});
    assert.equal(computeCartTotals(s.getCart()).grandTotal,null);
    assert.throws(()=>s.checkoutCart({market:'Stiffe',payment:'Contanti'}),/prezzo/i);
    assert.equal(s.getCart().items.length,1);
    assert.equal(s.getPendingQueue().length,0);
  });
  it('carrello resta salvato dopo ricarica su stesso dispositivo',()=>{
    const storage=memory(), s1=createStore(storage);
    s1.saveCatalogState({products:[mockProduct('ART-001')]});
    s1.addToCart({code:'ART-001',qty:2,unitPrice:3});
    const s2=createStore(storage);
    assert.equal(s2.getCart().items[0].qty,2);
    assert.equal(s2.getCart().items[0].code,'ART-001');
  });
  it('scontrino offline con ID unici non viene duplicato ad ogni revisione',()=>{
    const s=configuredStore();
    s.addToCart({code:'ART-001',qty:1,unitPrice:3});
    const sale=s.checkoutCart({market:'Stiffe',payment:'Contanti'});
    assert.equal(sale.length,1);
    assert.ok(sale[0].txId);
    assert.throws(()=>s.checkoutCart({market:'Stiffe',payment:'Contanti'}),/vuoto/i);
    assert.equal(s.getPendingQueue().length,1);
  });
  it('Demo salva e ripristina lo stato reale, senza perdere la coda',()=>{
    const app=read('docs/js/app.js');
    assert.match(app,/DEMO_BACKUP_KEY/);
    assert.match(app,/hasOpenRealWork/);
    assert.match(app,/localStorage\.setItem\(DEMO_BACKUP_KEY/);
    assert.match(app,/store\.saveCatalogState\(previousState\.catalog\)/);
    assert.match(app,/store\.saveSettings\(\{ activeMarket: previousState\.activeMarket/);
    assert.match(app,/realPendingWork/);
    assert.match(app,/modalità Demo non avviata|Modalità Demo non avviata/);
  });
  it('nuova cache aggiorna anche la PWA installata',()=>{
    const sw=read('docs/sw.js');
    assert.match(sw,/mercatini-3d-pos-v17-offline-audit/);
    const html=read('docs/index.html');
    assert.match(html,/id="btn-floating-cart"/);
    assert.match(html,/floating-cart-cta">Apri</);
  });
  it('dialogo leggibile su mobile e piena compatibilità con preferenze di moto',()=>{
    const css=read('docs/styles.css');
    assert.match(css,/\.checkout-dialog/);
    assert.match(css, /\.checkout-dialog::backdrop/);
    assert.match(css, /@media \(max-width: 600px\)/);
    assert.match(css, /prefers-reduced-motion/);
  });
});
