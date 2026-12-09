import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createStore, STORAGE_KEYS } from '../docs/js/store.js';
import { saveQueueBackup, readQueueBackup } from '../docs/js/offline-vault.js';
import { createGasTestEnv } from './mocks/gas-mock.mjs';

const PIN = '482910';
const product = (code,remaining=10,price=3)=>({
  code,name:'Prodotto '+code,category:'Mini Animali',price,remaining,
  stockStatus:'Disponibile',marketActive:true,minStock:1
});
const memory = ()=>{
  const data = new Map();
  return {
    data,
    getItem:k=>data.get(k)??null,
    setItem:(k,v)=>data.set(k,String(v)),
    removeItem:k=>data.delete(k)
  };
};
const initialStore = (storage=memory())=>{
  const s = createStore(storage);
  s.saveCatalogState({products:[product('ART-001'),product('ART-002')]});
  s.saveSettings({activeMarket:'Stiffe',operatorName:'Test'});
  return s;
};
const sample = (txId,change={})=>({
  txId,date:'2026-12-09',market:'Stiffe',code:'ART-001',qty:1,
  unitPrice:3,discount:0,payment:'Contanti',paidLocally:true,
  ...change
});

/** Simula le API IndexedDB senza dipendere da un browser o da librerie esterne. */
function fakeIndexedDB({failWrites=false,failReads=false}={}) {
  const stored=new Map();
  let created=false;
  const adapter={
    stored,
    open(){
      const req={result:null};
      const db={
        objectStoreNames:{contains:()=>created},
        createObjectStore:()=>{created=true;},
        close(){},
        transaction(_name,mode){
          const tx={
            error:null,
            objectStore:()=>({
              put(data,key){
                setImmediate(()=>{
                  if(failWrites) {
                    tx.error=new Error('Disk full');
                    tx.onabort?.();
                  } else {
                    stored.set(key,structuredClone(data));
                    tx.oncomplete?.();
                  }
                });
              },
              get(key){
                const getReq={result:undefined,error:null};
                setImmediate(()=>{
                  if(failReads){
                    getReq.error=new Error('Read failed');
                    getReq.onerror?.();
                  } else {
                    getReq.result=structuredClone(stored.get(key));
                    getReq.onsuccess?.();
                  }
                });
                return getReq;
              }
            })
          };
          return tx;
        }
      };
      req.result=db;
      setImmediate(()=>{
        if(!created)req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    }
  };
  return adapter;
}

describe('Audit release v16 — persistenza e recupero della coda offline',()=>{
  it('IndexedDB salva un backup con ID, importi e metadati senza alterarli',async()=>{
    const indexedDBImpl=fakeIndexedDB();
    const sales=[sample('t_1',{qty:2,unitPrice:2.5}),sample('t_2',{payment:'POS / Carta'})];
    assert.equal(await saveQueueBackup(sales,{indexedDBImpl}),true);
    const backup=await readQueueBackup({indexedDBImpl});
    assert.ok(backup.savedAt);
    assert.deepEqual(backup.items,sales);
  });

  it('backup vuoto sostituisce correttamente il precedente dopo la sincronizzazione',async()=>{
    const indexedDBImpl=fakeIndexedDB();
    assert.equal(await saveQueueBackup([sample('t_old')],{indexedDBImpl}),true);
    assert.equal(await saveQueueBackup([],{indexedDBImpl}),true);
    assert.deepEqual((await readQueueBackup({indexedDBImpl})).items,[]);
  });

  it('errore scrittura IndexedDB non falsifica il successo e non distrugge il backup precedente',async()=>{
    const indexedDBImpl=fakeIndexedDB();
    await saveQueueBackup([sample('saved')],{indexedDBImpl});
    const oldSnapshot=structuredClone(indexedDBImpl.stored.get('pending-sales'));
    const failing=fakeIndexedDB({failWrites:true});
    assert.equal(await saveQueueBackup([sample('lost')],{indexedDBImpl:failing}),false);
    assert.deepEqual(indexedDBImpl.stored.get('pending-sales'),oldSnapshot);
  });

  it('errore lettura IndexedDB restituisce null: mai una coda inventata',async()=>{
    const indexedDBImpl=fakeIndexedDB({failReads:true});
    assert.equal(await readQueueBackup({indexedDBImpl}),null);
  });

  it('se localStorage esaurisce quota, lo scontrino non viene svuotato',()=>{
    const storage=memory(),s=initialStore(storage);
    s.addToCart({code:'ART-001',qty:2,unitPrice:3});
    const old=storage.setItem.bind(storage);
    storage.setItem=(key,value)=>{
      if(key===STORAGE_KEYS.QUEUE)throw new Error('QuotaExceededError');
      old(key,value);
    };
    assert.throws(()=>s.checkoutCart({market:'Stiffe',payment:'Contanti'}),/QuotaExceededError/);
    assert.equal(s.getCart().items.length,1);
    assert.equal(s.getCart().items[0].qty,2);
    assert.equal(s.getPendingQueue().length,0);
  });

  it('se il salvataggio localStorage non resta scritto, lo scontrino non viene svuotato',()=>{
    const storage=memory(),s=initialStore(storage);
    s.addToCart({code:'ART-001',qty:2,unitPrice:3});
    const old=storage.setItem.bind(storage);
    storage.setItem=(key,value)=>{
      if(key!==STORAGE_KEYS.QUEUE)old(key,value);
    };
    assert.throws(()=>s.checkoutCart({market:'Stiffe',payment:'Contanti'}),/non verificato/i);
    assert.equal(s.getCart().items.length,1);
    assert.equal(s.getPendingQueue().length,0);
  });

  it('la conferma parziale rimuove solo gli ID realmente confermati dal server',()=>{
    const s=initialStore();
    const a=s.enqueueSale({code:'ART-001',qty:2,unitPrice:3,market:'Stiffe'});
    const b=s.enqueueSale({code:'ART-002',qty:1,unitPrice:4,market:'Stiffe'});
    s.removePendingByTxIds([a.txId]);
    const q=s.getPendingQueue();
    assert.equal(q.length,1);
    assert.equal(q[0].txId,b.txId);
    assert.equal(s.getPendingSummary().total,4);
    s.markPendingSyncErrors([{txId:b.txId,error:'Prodotto disattivato'}]);
    assert.equal(s.getPendingSummary().errors,1);
  });

  it('un backup con una sola riga invalida non importa nemmeno le righe valide',()=>{
    const s=initialStore();
    assert.throws(()=>s.restorePendingSnapshot([
      sample('valid_import'),sample('invalid_import',{discount:-1})
    ]),/danneggiato/i);
    assert.equal(s.getPendingQueue().length,0);
  });

  it('un ID esportato e reimportato è deduplicato dal backend',()=>{
    const s=initialStore();
    s.restorePendingSnapshot([sample('backup_replayed')]);
    const e=createGasTestEnv();
    const first=e.callPost({pin:PIN,sales:s.getPendingQueue()});
    const second=e.callPost({pin:PIN,sales:s.getPendingQueue()});
    assert.equal(first.inserted.length,1);
    assert.equal(second.inserted.length,0);
    assert.equal(second.skippedDuplicates.length,1);
    assert.equal(e.sheets.get('Registro Vendite').getCellValue(76,3),'');
  });

  it('le vendite offline conservano il metodo di pagamento e il totale esatto',()=>{
    const s=initialStore();
    const a=s.enqueueSale({
      code:'ART-001',qty:3,unitPrice:1.75,discount:.25,
      payment:'Satispay',market:'Stiffe'
    });
    assert.equal(a.payment,'Satispay');
    assert.equal(a.paidLocally,true);
    assert.deepEqual(s.getPendingSummary(),{sales:1,pieces:3,total:5,errors:0});
  });

  it('la PWA tiene in cache il modulo vault e non intercetta le API esterne',()=>{
    const sw=fs.readFileSync('docs/sw.js','utf8');
    assert.match(sw,/\.\/js\/offline-vault\.js/);
    assert.match(sw,/url\.origin !== self\.location\.origin/);
    assert.match(sw,/mercatini-3d-pos-v17-offline-audit/);
  });

  it('la Cassa conserva incassi pendenti e mostra un avviso chiaro',()=>{
    const html=fs.readFileSync('docs/index.html','utf8');
    const app=fs.readFileSync('docs/js/app.js','utf8');
    for(const id of ['offline-queue-banner','pending-money-amount','btn-sync-now',
      'btn-export-pending','btn-import-pending','btn-recover-pending']){
      assert.ok(html.includes('id="'+id+'"'),'Manca controllo '+id);
    }
    assert.ok(app.includes('store.markPendingSyncErrors(rejectedErrors)'));
    assert.ok(app.includes('store.removePendingByTxIds(doneIds)'));
    assert.doesNotMatch(app,/text:\s*'Rimuovi'/);
  });
});
