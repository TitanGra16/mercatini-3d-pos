import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGasTestEnv } from './mocks/gas-mock.mjs';
const PIN='482910';
const sale=(id,change={})=>({txId:id,date:'2026-12-09',market:'Mercatino Natale 2026',code:'ART-001',qty:1,unitPrice:3,discount:0,payment:'Contanti',...change});
describe('Inventia POS v2 — vendite sicure',()=>{
  it('ping espone lo schema e Catalogo legge Magazzino',()=>{
    const e=createGasTestEnv();
    assert.equal(e.callGet({pin:PIN,action:'ping'}).schema,'inventia-pos-v2');
    const data=e.callGet({pin:PIN});
    assert.equal(data.products[0].remaining,3);
    assert.equal(data.products[2].remaining,null);
    assert.equal(data.products[2].price,null);
  });
  it('registra sulla riga 75 senza cambiare la riga 5',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite');
    const original=v.getCellValue(5,7);
    const res=e.callPost({pin:PIN,sales:[sale('test-v2',{qty:2,unitPrice:2.5,discount:0.5})]});
    assert.equal(res.inserted[0].row,75);
    assert.equal(v.getCellValue(75,7),2.5);
    assert.equal(v.getCellValue(75,4),'Bradipo Articolato');
    assert.equal(v.getCellFormula(75,7),null);
    assert.ok(v.getCellFormula(75,9));
    assert.equal(v.getCellValue(5,7),original);
    assert.equal(e.sheets.get('Magazzino').getCellValue(6,6),1);
  });
  it('impedisce doppie registrazioni e quantità insufficienti',()=>{
    const e=createGasTestEnv(),one=sale('offline',{qty:2});
    const res=e.callPost({pin:PIN,sales:[one,sale('extra',{qty:2})]});
    assert.equal(res.inserted.length,1);
    assert.equal(res.errors[0].codeError,'INSUFFICIENT_STOCK');
    assert.equal(e.callPost({pin:PIN,sales:[one]}).skippedDuplicates.length,1);
  });
  it('nessuna vendita senza conteggio scorte',()=>{
    const e=createGasTestEnv();
    const res=e.callPost({pin:PIN,sales:[sale('unknown',{code:'ART-003',unitPrice:4})]});
    assert.equal(res.errors[0].codeError,'STOCK_NOT_COUNTED');
  });
  it('non annulla le vendite vecchie e blocca codice del client vecchio',()=>{
    const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite');
    assert.equal(e.callPost({pin:PIN,action:'undoSale',row:5,code:'ART-001'}).ok,false);
    assert.equal(e.callPost({pin:PIN,clientSchema:'legacy',sales:[sale('bad')]}).ok,false);
    assert.equal(v.getCellValue(5,3),'ART-001');
    assert.equal(v.getCellValue(75,3),'');
  });
});
