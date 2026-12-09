import { describe,it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createGasTestEnv } from './mocks/gas-mock.mjs';
import { createStore, STORAGE_KEYS } from '../docs/js/store.js';
import { saveQueueBackup, readQueueBackup } from '../docs/js/offline-vault.js';

const PIN='482910';
const sale=(id,change={})=>({
  txId:id,date:'2026-12-09',market:'Mercatino Natale 2026',
  code:'ART-001',qty:1,unitPrice:3,discount:0,payment:'Contanti',
  paidLocally:true,...change
});
const memory=()=>{
  const values=new Map();
  return {values,getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)};
};
const product=(remaining)=>({
  code:'ART-001',name:'Bradipo Articolato',category:'Mini Animali',
  price:3,remaining,marketActive:true,unitCost:.02
});

describe('Inventía — Vendite già incassate e riconciliazione offline',()=>{
  it('due telefoni offline: entrambe le vendite entrano nel Registro, una segnala differenza',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite'),m=e.sheets.get('Magazzino');
    const first=e.callPost({pin:PIN,sales:[sale('device_a',{qty:2})]});
    const second=e.callPost({pin:PIN,sales:[sale('device_b',{qty:2})]});
    assert.equal(first.inserted.length,1);
    assert.equal(second.inserted.length,1);
    assert.equal(second.errors.length,0);
    assert.equal(second.reconciliationWarnings.length,1);
    assert.equal(second.reconciliationWarnings[0].codeError,'STOCK_RECONCILIATION');
    assert.equal(v.getCellValue(75,6),2);
    assert.equal(v.getCellValue(76,6),2);
    assert.equal(v.getCellValue(76,14),'device_b');
    assert.match(v.getCellValue(76,13),/SCORTE DA VERIFICARE/);
    assert.equal(m.getCellValue(6,6),-1);
    assert.equal(m.getCellValue(6,8),'Verificare');
  });

  it('riprova dopo connessione interrotta: la vendita già registrata non viene duplicata',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite');
    e.callPost({pin:PIN,sales:[sale('offline_saved',{qty:3})]});
    const response=e.callPost({pin:PIN,sales:[sale('offline_saved',{qty:3})]});
    assert.equal(response.inserted.length,0);
    assert.equal(response.skippedDuplicates.length,1);
    assert.equal(v.getCellValue(76,3),'');
  });

  it('anche una vendita con giacenza mai contata viene registrata con avviso, senza inventare scorte',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite'),m=e.sheets.get('Magazzino');
    const response=e.callPost({pin:PIN,sales:[sale('unknown_count',{code:'ART-003',qty:1,unitPrice:4})]});
    assert.equal(response.inserted.length,1);
    assert.equal(response.reconciliationWarnings.length,1);
    assert.match(v.getCellValue(75,13),/conteggio mancante|SCORTE DA VERIFICARE/);
    assert.equal(m.getCellValue(8,3),'');
    assert.equal(m.getCellValue(8,6),'');
  });

  it('un articolo successivamente disattivato resta registrabile se già incassato',()=>{
    const e=createGasTestEnv(),cat=e.sheets.get('Catalogo');
    cat.setCellValue(6,21,'No');
    const response=e.callPost({pin:PIN,sales:[sale('sold_before_hidden')]});
    assert.equal(response.inserted.length,1);
    assert.equal(response.reconciliationWarnings.length,1);
  });

  it('un prodotto cancellato non è inventato: l’errore deve restare in coda',()=>{
    const e=createGasTestEnv();
    const response=e.callPost({pin:PIN,sales:[sale('missing_code',{code:'ART-999'})]});
    assert.equal(response.inserted.length,0);
    assert.equal(response.errors[0].codeError,'PRODUCT_NOT_FOUND');
  });

  it('il protocollo precedente SENZA paidLocally continua a bloccare i pezzi insufficienti',()=>{
    const e=createGasTestEnv();
    const response=e.callPost({pin:PIN,sales:[sale('old_stock',{qty:5,paidLocally:false})]});
    assert.equal(response.inserted.length,0);
    assert.equal(response.errors[0].codeError,'INSUFFICIENT_STOCK');
  });

  it('vendita registrata ha ID persistente e il backend annuncia riconciliazione v1',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite');
    assert.equal(e.callGet({pin:PIN,action:'ping'}).paidSaleReconciliationVersion,1);
    const response=e.callPost({pin:PIN,sales:[sale('paid_tx')]});
    assert.equal(response.inserted[0].txId,'paid_tx');
    assert.equal(v.getCellValue(75,14),'paid_tx');
  });
});

describe('Inventía — Coda locale protetta',()=>{
  it('la vendita nuova è marcata incassata, con importo e quantità in attesa',()=>{
    const s=createStore(memory());
    s.saveCatalogState({products:[product(10)]});
    s.enqueueSale({code:'ART-001',qty:2,unitPrice:2.5,discount:.5,market:'Test',payment:'Contanti'});
    assert.equal(s.getPendingQueue()[0].paidLocally,true);
    assert.deepEqual(s.getPendingSummary(),{sales:1,pieces:2,total:4.5,errors:0});
  });

  it('vecchia vendita salvata prima di v16 viene riconosciuta come già incassata',()=>{
    const storage=memory(),s=createStore(storage);
    storage.setItem(STORAGE_KEYS.QUEUE,JSON.stringify([sale('legacy_sale',{paidLocally:undefined})]));
    assert.equal(s.getPendingQueue()[0].paidLocally,true);
  });

  it('se il salvataggio localStorage non viene conservato, non confermare l’incasso',()=>{
    const storage=memory(),get=storage.getItem.bind(storage);
    storage.getItem=k=>k===STORAGE_KEYS.QUEUE?null:get(k);
    const s=createStore(storage);
    s.saveCatalogState({products:[product(10)]});
    assert.throws(()=>s.enqueueSale({code:'ART-001',qty:1,unitPrice:3,market:'Test'}),
      /salvataggio.*non verificato/i);
  });

  it('errori di sincronizzazione restano associati all’ID anche dopo riavvio',()=>{
    const storage=memory(),s=createStore(storage);
    s.saveCatalogState({products:[product(10)]});
    const entry=s.enqueueSale({code:'ART-001',qty:1,unitPrice:3,market:'Test'});
    s.markPendingSyncErrors([{txId:entry.txId,error:'Codice articolo da verificare'}]);
    const s2=createStore(storage);
    assert.equal(s2.getPendingSummary().errors,1);
    assert.match(s2.getPendingQueue()[0].syncError,/verificare/);
  });

  it('ripristino emergenza mantiene ID originali senza duplicati e rifiuta dati incompleti',()=>{
    const s=createStore(memory());
    const row=sale('backup_one');
    assert.equal(s.restorePendingSnapshot([row,row]),1);
    assert.equal(s.getPendingQueue().length,1);
    assert.equal(s.restorePendingSnapshot([row]),0);
    assert.throws(()=>s.restorePendingSnapshot([{txId:'bad',code:'ART-001',qty:2}]),/danneggiato/i);
  });

  it('il vault è facoltativo quando IndexedDB non è disponibile',async()=>{
    assert.equal(await saveQueueBackup([sale('a')],{indexedDBImpl:null}),false);
    assert.equal(await readQueueBackup({indexedDBImpl:null}),null);
  });

  it('interfaccia mostra incassi sospesi, nessun Rimuovi e permette backup e ripristino',()=>{
    const html=fs.readFileSync('docs/index.html','utf8');
    const app=fs.readFileSync('docs/js/app.js','utf8');
    const sw=fs.readFileSync('docs/sw.js','utf8');
    for(const id of ['pending-money-amount','pending-money-detail','btn-export-pending',
      'btn-recover-pending','offline-queue-banner']){
      assert.match(html,new RegExp('id="'+id+'"'));
    }
    assert.doesNotMatch(app,/text:\s*'Rimuovi'/);
    assert.match(app,/saveQueueBackup\(store\.getPendingQueue\(\)\)/);
    assert.match(app,/store\.markPendingSyncErrors\(rejectedErrors\)/);
    assert.match(sw,/offline-vault\.js/);
    assert.match(sw,/mercatini-3d-pos-v17-offline-audit/);
  });
});
