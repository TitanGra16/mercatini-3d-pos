import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGasTestEnv } from './mocks/gas-mock.mjs';
import { createApiClient } from '../docs/js/api.js';

const PIN='482910';
const sale=(id,change={})=>({
  txId:id,date:'2026-12-09',market:'Mercatino Natale 2026',
  code:'ART-001',qty:1,unitPrice:3,discount:0,payment:'Contanti',
  ...change
});
const post=(e, sales)=>e.callPost({pin:PIN,sales});

describe('Inventía — ID vendita permanenti / annullamento protetto',()=>{
  it('una vendita A:N salva il suo ID, le formule I/K e l’evento nel journal',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite'),j=e.sheets.get('Transazioni POS [AUTO]');
    const r=post(e,[sale('tx_safe_001',{qty:2})]);
    assert.equal(r.ok,true);
    assert.equal(r.inserted[0].row,75);
    assert.equal(v.getCellValue(75,14),'tx_safe_001');
    assert.equal(v.getCellValue(75,6),2);
    assert.ok(v.getCellFormula(75,9));
    assert.ok(v.getCellFormula(75,11));
    assert.equal(j.getCellValue(2,2),'tx_safe_001');
    assert.equal(j.getCellValue(2,3),'VENDITA');
    assert.equal(j.getCellValue(2,4),75);
    assert.equal(e.callGet({pin:PIN}).recentSales[0].txId,'tx_safe_001');
    assert.equal(e.callGet({pin:PIN,action:'ping'}).txLedgerVersion,1);
  });

  it('un POST ripetuto a distanza non addebita una seconda volta',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite');
    const one=sale('tx_replay');
    assert.equal(post(e,[one]).inserted.length,1);
    e.propsStore.delete('PROCESSED_TX_IDS');
    assert.equal(post(e,[one]).skippedDuplicates.length,1);
    assert.equal(v.getCellValue(76,3),'');
    assert.equal(e.sheets.get('Magazzino').getCellValue(6,6),2);
  });

  it('un batch con lo stesso ID due volte inserisce una sola vendita',()=>{
    const e=createGasTestEnv();
    const res=post(e,[sale('tx_in_batch'),sale('tx_in_batch')]);
    assert.equal(res.inserted.length,1);
    assert.equal(res.skippedDuplicates.length,1);
    assert.equal(e.sheets.get('Transazioni POS [AUTO]').getLastRow(),2);
  });

  it('se si perde la risposta dopo la scrittura, N recupera l’evento mancante',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite'),j=e.sheets.get('Transazioni POS [AUTO]');
    const originalAppend=j.appendRow.bind(j);
    let fail=true;
    j.appendRow=(row)=>{if(fail){fail=false;throw new Error('Failure injecting journal write');}return originalAppend(row);};
    const first=post(e,[sale('tx_crash')]);
    assert.equal(first.ok,false);
    assert.equal(v.getCellValue(75,14),'tx_crash');
    const repeat=post(e,[sale('tx_crash')]);
    assert.equal(repeat.ok,true);
    assert.equal(repeat.skippedDuplicates.length,1);
    assert.equal(repeat.inserted.length,0);
    assert.equal(j.getCellValue(2,2),'tx_crash');
    assert.equal(v.getCellValue(76,3),'');
  });

  it('l’annullamento richiede il txId esatto della riga, non soltanto il codice',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite');
    post(e,[sale('tx_first'),sale('tx_second')]);
    const old=v.getCellValue(75,3);
    const wrong=e.callPost({pin:PIN,action:'undoSale',row:75,code:'ART-001',txId:'tx_second'});
    assert.equal(wrong.ok,false);
    assert.match(wrong.error,/ID/i);
    assert.equal(v.getCellValue(75,3),old);
    const missing=e.callPost({pin:PIN,action:'undoSale',row:75,code:'ART-001'});
    assert.equal(missing.ok,false);
    assert.equal(v.getCellValue(75,14),'tx_first');
  });

  it('annulla con ID giusto senza cancellare formule, poi vieta la ripetizione offline',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite'),j=e.sheets.get('Transazioni POS [AUTO]');
    post(e,[sale('tx_void')]);
    const undo=e.callPost({pin:PIN,action:'undoSale',row:75,code:'ART-001',txId:'tx_void'});
    assert.equal(undo.ok,true);
    for(const column of [1,2,3,4,5,6,7,8,10,12,13,14]){
      assert.equal(v.getCellValue(75,column),'');
    }
    assert.ok(v.getCellFormula(75,9));
    assert.ok(v.getCellFormula(75,11));
    assert.equal(j.getCellValue(3,3),'ANNULLATA');
    const replay=post(e,[sale('tx_void')]);
    assert.equal(replay.inserted.length,0);
    assert.equal(replay.skippedDuplicates.length,1);
    assert.equal(v.getCellValue(75,3),'');
    // La riga liberata può servire a una VENDITA NUOVA con un ALTRO ID.
    const next=post(e,[sale('tx_new')]);
    assert.equal(next.inserted[0].row,75);
    assert.equal(v.getCellValue(75,14),'tx_new');
  });

  it('un ID con un altro codice è sempre un conflitto, mai una nuova vendita',()=>{
    const e=createGasTestEnv();
    post(e,[sale('tx_clash')]);
    const r=post(e,[sale('tx_clash',{code:'ART-002'})]);
    assert.equal(r.inserted.length,0);
    assert.equal(r.errors[0].codeError,'TX_ID_CONFLICT');
  });

  it('non accetta ID mancanti, invalidi o normalizzati in modo ambiguo',()=>{
    const e=createGasTestEnv();
    for(const id of ['',null,'tx|bad','tx+bad','x'.repeat(65)]){
      const res=post(e,[sale(id)]);
      assert.equal(res.inserted.length,0);
      assert.equal(res.errors[0].codeError,'TX_ID_REQUIRED');
    }
  });

  it('N4/journal assenti bloccano scritture finché non viene eseguito il setup',()=>{
    const e=createGasTestEnv({journalReady:false}),v=e.sheets.get('Registro Vendite');
    assert.equal(post(e,[sale('tx_before_setup')]).ok,false);
    assert.equal(v.getCellValue(75,3),'');
    e.context.inventiaPreparaTransazioniPOS();
    assert.equal(v.getCellValue(4,14),'ID transazione [AUTO]');
    assert.equal(v.hiddenColumn,14);
    assert.equal(e.sheets.get('Transazioni POS [AUTO]').hidden,true);
    assert.equal(post(e,[sale('tx_after_setup')]).inserted.length,1);
    e.context.inventiaPreparaTransazioniPOS(); // riavvio idempotente
    assert.equal(v.getCellValue(75,14),'tx_after_setup');
  });

  it('i vecchi ID delle proprietà diventano permanenti nel journal',()=>{
    const e=createGasTestEnv(),j=e.sheets.get('Transazioni POS [AUTO]');
    const oldIDs=Array.from({length:400},(_,i)=>'legacy_'+i);
    e.propsStore.set('PROCESSED_TX_IDS',JSON.stringify(oldIDs));
    const r=post(e,[sale('legacy_0')]);
    assert.equal(r.skippedDuplicates.length,1);
    assert.equal(j.getLastRow(),401);
    // Simula un backend che ha dimenticato i vecchi 400 ID.
    e.propsStore.set('PROCESSED_TX_IDS','[]');
    assert.equal(post(e,[sale('legacy_0')]).skippedDuplicates.length,1);
    assert.equal(j.getLastRow(),401);
  });

  it('non sovrascrive una riga di vendita parzialmente compilata da un operatore',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite');
    v.setCellValue(75,1,'2026-12-09');
    v.setCellValue(75,2,'Appunti manuali');
    const r=post(e,[sale('tx_safe_row')]);
    assert.equal(r.inserted[0].row,76);
    assert.equal(v.getCellValue(75,2),'Appunti manuali');
  });

  it('ping segnala la funzione disponibile solo dopo setup tecnico',()=>{
    const e=createGasTestEnv({journalReady:false});
    assert.equal(e.callGet({pin:PIN,action:'ping'}).txLedgerVersion,0);
    e.context.inventiaPreparaTransazioniPOS();
    assert.equal(e.callGet({pin:PIN,action:'ping'}).txLedgerVersion,1);
  });

  it('frontend NON invia annullamenti a backend senza verifica degli ID', async()=>{
    const methods=[];
    const api=createApiClient({fetchFn:async(_url,opts)=>{
      methods.push(opts.method);
      return {status:200,text:async()=>JSON.stringify({ok:true,schema:'inventia-pos-v2',txLedgerVersion:0})};
    }});
    const url='https://script.google.com/macros/s/TEST_123/exec';
    await assert.rejects(api.undoSale(url,PIN,{row:75,code:'ART-001',txId:'tx_valid'}),
      /backend non aggiornato/i);
    assert.deepEqual(methods,['GET']); // Nessun POST al backend vecchio.
    await assert.rejects(api.undoSale(url,PIN,{row:75,code:'ART-001',txId:''}),/ID verificabile/i);
    assert.deepEqual(methods,['GET']);
  });

  it('frontend passa il vero ID dopo il ping, con un solo GET',async()=>{
    const methods=[],bodies=[];
    const api=createApiClient({fetchFn:async(_url,opts)=>{
      methods.push(opts.method);
      if(opts.method==='POST')bodies.push(JSON.parse(opts.body));
      return {status:200,text:async()=>JSON.stringify({
        ok:true,schema:'inventia-pos-v2',txLedgerVersion:1,undone:{row:75}
      })};
    }});
    const url='https://script.google.com/macros/s/TEST_123/exec';
    await api.undoSale(url,PIN,{row:75,code:'ART-001',txId:'tx_valid'});
    assert.deepEqual(methods,['GET','POST']);
    assert.equal(bodies[0].txId,'tx_valid');
    assert.equal(bodies[0].action,'undoSale');
  });

  it('vietato annullare una vendita v2 precedente senza ID permanente',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite');
    v.setCellValue(75,3,'ART-001');
    v.setCellValue(75,6,1);
    const res=e.callPost({pin:PIN,action:'undoSale',row:75,code:'ART-001',txId:'tx_unknown'});
    assert.equal(res.ok,false);
    assert.match(res.error,/ID/i);
    assert.equal(v.getCellValue(75,3),'ART-001');
  });
});
