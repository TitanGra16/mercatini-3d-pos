import { describe,it } from 'node:test';
import assert from 'node:assert/strict';
import { createGasTestEnv } from './mocks/gas-mock.mjs';
import { createApiClient } from '../docs/js/api.js';

const PIN='482910';
const URL='https://script.google.com/macros/s/TEST_123/exec';
const sale=(txId)=>({
  txId,date:'2026-12-09',market:'Stiffe',code:'ART-001',
  qty:1,unitPrice:3,discount:0,payment:'Contanti',paidLocally:true
});

describe('Annullamento rapido con ID protetto',()=>{
  it('il nuovo endpoint risponde senza rileggere il Catalogo e preserva le formule',()=>{
    const e=createGasTestEnv();
    const sheet=e.sheets.get('Registro Vendite');
    e.callPost({pin:PIN,sales:[sale('tx_fast_valid')]});
    const result=e.callPost({pin:PIN,action:'undoSaleChecked',
      row:75,code:'ART-001',txId:'tx_fast_valid'});
    assert.equal(result.ok,true);
    assert.equal(result.action,'undoSaleChecked');
    assert.deepEqual(result.undone,{row:75,code:'ART-001',txId:'tx_fast_valid'});
    assert.equal('products' in result,false);
    assert.equal('recentSales' in result,false);
    assert.equal(sheet.getCellValue(75,3),'');
    assert.ok(sheet.getCellFormula(75,9));
    assert.ok(sheet.getCellFormula(75,11));
    assert.equal(e.sheets.get('Transazioni POS [AUTO]').getCellValue(3,3),'ANNULLATA');
    assert.equal(e.callPost({pin:PIN,sales:[sale('tx_fast_valid')]}).skippedDuplicates.length,1);
  });

  it('non annulla una riga di un altro acquisto anche se il codice è lo stesso',()=>{
    const e=createGasTestEnv();
    const sheet=e.sheets.get('Registro Vendite');
    e.callPost({pin:PIN,sales:[sale('tx_first'),sale('tx_second')]});
    const res=e.callPost({pin:PIN,action:'undoSaleChecked',row:75,
      code:'ART-001',txId:'tx_second'});
    assert.equal(res.ok,false);
    assert.match(res.error,/ID/i);
    assert.equal(sheet.getCellValue(75,3),'ART-001');
    assert.equal(sheet.getCellValue(76,3),'ART-001');
  });

  it('con backend nuovo invia un SOLO POST, senza ping aggiuntivo',async()=>{
    const methods=[];
    const api=createApiClient({fetchFn:async(_url,opts)=>{
      methods.push(opts.method);
      const body=opts.method==='POST'?JSON.parse(opts.body):null;
      return {status:200,text:async()=>JSON.stringify(body
        ? {ok:true,action:'undoSaleChecked',undone:{
            row:body.row,code:body.code,txId:body.txId}}
        : {ok:true,schema:'inventia-pos-v2',txLedgerVersion:1,fastUndoVersion:1})};
    }});
    const result=await api.undoSaleFast(URL,PIN,{row:75,code:'ART-001',txId:'tx_valid'});
    assert.equal(result.action,'undoSaleChecked');
    assert.deepEqual(methods,['POST']);
  });

  it('backend precedente conosciuto: evita POST inutile e usa GET+POST protetti',async()=>{
    const methods=[],actions=[];
    const api=createApiClient({fetchFn:async(_url,opts)=>{
      methods.push(opts.method);
      const body=opts.method==='POST'?JSON.parse(opts.body):null;
      if(body)actions.push(body.action);
      return {status:200,text:async()=>JSON.stringify(body
        ? {ok:true,action:'undoSale',undone:{row:75,code:'ART-001',txId:'tx_valid'},
          products:[],recentSales:[]}
        : {ok:true,schema:'inventia-pos-v2',txLedgerVersion:1})};
    }});
    await api.ping(URL,PIN);
    const res=await api.undoSaleFast(URL,PIN,{row:75,code:'ART-001',txId:'tx_valid'});
    assert.equal(res.action,'undoSale');
    assert.deepEqual(methods,['GET','GET','POST']);
    assert.deepEqual(actions,['undoSale']);
  });

  it('backend precedente non ancora noto: un POST non supportato e fallback verificato',async()=>{
    const methods=[],actions=[];
    const api=createApiClient({fetchFn:async(_url,opts)=>{
      methods.push(opts.method);
      const body=opts.method==='POST'?JSON.parse(opts.body):null;
      if(body) actions.push(body.action);
      const response=body?.action==='undoSaleChecked'
        ? {ok:false,error:'Azione non supportata: undoSaleChecked'}
        : body ? {ok:true,action:'undoSale',
          undone:{row:75,code:'ART-001',txId:'tx_valid'},products:[],recentSales:[]}
        : {ok:true,schema:'inventia-pos-v2',txLedgerVersion:1};
      return {status:200,text:async()=>JSON.stringify(response)};
    }});
    const res=await api.undoSaleFast(URL,PIN,{row:75,code:'ART-001',txId:'tx_valid'});
    assert.equal(res.action,'undoSale');
    assert.deepEqual(methods,['POST','GET','POST']);
    assert.deepEqual(actions,['undoSaleChecked','undoSale']);
  });

  it('rifiuta risposte incongruenti, senza ripetere una possibile scrittura',async()=>{
    const methods=[];
    const api=createApiClient({fetchFn:async(_url,opts)=>{
      methods.push(opts.method);
      return {status:200,text:async()=>JSON.stringify({ok:true,
        action:'undoSaleChecked',undone:{row:76,code:'ART-001',txId:'tx_valid'}})};
    }});
    await assert.rejects(api.undoSaleFast(URL,PIN,{row:75,code:'ART-001',txId:'tx_valid'}),
      /non verificabile/i);
    assert.deepEqual(methods,['POST']);
  });

  it('input invalido non invia richieste al backend',async()=>{
    let calls=0;
    const api=createApiClient({fetchFn:async()=>{calls++;throw Error('should not call');}});
    await assert.rejects(api.undoSaleFast(URL,PIN,{row:5,code:'ART-001',txId:'tx_valid'}),/riga/i);
    await assert.rejects(api.undoSaleFast(URL,PIN,{row:75,code:'ART-001',txId:''}),/ID/i);
    assert.equal(calls,0);
  });
});
