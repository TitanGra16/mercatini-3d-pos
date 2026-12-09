/**
 * Inventía: copia di recupero della coda incassata in IndexedDB.
 * La coda operativa resta in localStorage per compatibilità con il POS v2.
 * L'archivio NON sincronizza in autonomia e NON può garantire il recupero
 * dopo cancellazione dei dati del browser o perdita del telefono.
 */
const DB_NAME = 'inventia-offline-safe-v1';
const STORE_NAME = 'snapshots';
const KEY = 'pending-sales';
const VERSION = 1;

function openDatabase(indexedDBImpl) {
  return new Promise((resolve,reject)=>{
    const req=indexedDBImpl.open(DB_NAME,VERSION);
    req.onupgradeneeded=()=>{
      const db=req.result;
      if(!db.objectStoreNames.contains(STORE_NAME))db.createObjectStore(STORE_NAME);
    };
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error || new Error('Archivio locale non disponibile'));
    req.onblocked=()=>reject(new Error('Archivio locale bloccato da un’altra scheda'));
  });
}

function withTimeout(promise,limitMs=2500) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('Archivio locale non risponde')),limitMs);
    })
  ]).finally(()=>clearTimeout(timer));
}

/** Salva tutte le vendite correnti, compresa la coda vuota dopo la sincronizzazione. */
export async function saveQueueBackup(queue,{indexedDBImpl=globalThis.indexedDB}={}) {
  if(!Array.isArray(queue))throw new Error('Coda non valida');
  if(!indexedDBImpl)return false;
  try {
    await withTimeout((async()=>{
      const db=await openDatabase(indexedDBImpl);
      try {
        await new Promise((resolve,reject)=>{
          const tx=db.transaction(STORE_NAME,'readwrite');
          tx.objectStore(STORE_NAME).put({
            savedAt:new Date().toISOString(),
            items:structuredClone(queue)
          },KEY);
          tx.oncomplete=resolve;
          tx.onabort=()=>reject(tx.error || new Error('Salvataggio annullato'));
          tx.onerror=()=>reject(tx.error || new Error('Errore di archiviazione'));
        });
      } finally {db.close();}
    })());
    return true;
  }catch(_){return false;}
}

/** Legge una fotografia di emergenza; non reinvia e non ripristina automaticamente. */
export async function readQueueBackup({indexedDBImpl=globalThis.indexedDB}={}) {
  if(!indexedDBImpl)return null;
  try {
    return await withTimeout((async()=>{
      const db=await openDatabase(indexedDBImpl);
      try {
        return await new Promise((resolve,reject)=>{
          const tx=db.transaction(STORE_NAME,'readonly');
          const req=tx.objectStore(STORE_NAME).get(KEY);
          req.onsuccess=()=>resolve(req.result && Array.isArray(req.result.items)
            ? req.result : null);
          req.onerror=()=>reject(req.error || new Error('Lettura archivio non riuscita'));
        });
      }finally{db.close();}
    })());
  }catch(_){return null;}
}
