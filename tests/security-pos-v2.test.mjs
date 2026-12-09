import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createGasTestEnv } from './mocks/gas-mock.mjs';
const PIN='482910';
const sale=(id,change={})=>({txId:id,date:'2026-12-09',market:'Stiffe',code:'ART-001',qty:1,unitPrice:3,discount:0,payment:'Contanti',...change});
describe('Inventia POS v2 — controlli sicurezza',()=>{
 it('API senza PIN configurato non concede letture né scritture',()=>{
   const e=createGasTestEnv({pin:null});
   assert.equal(e.callGet({pin:PIN}).ok,false);
   assert.equal(e.callPost({pin:PIN,sales:[sale('wrong')]}).ok,false);
 });
 it('PIN errati non modificano il registro',()=>{
   const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite');
   for(const pin of ['',null,'123456','4829100']){
     assert.equal(e.callGet({pin}).ok,false);
     assert.equal(e.callPost({pin,sales:[sale('wrong-'+pin)]}).ok,false);
   }
   assert.equal(v.getCellValue(75,3),'');
 });
 it('codici non validi non generano una vendita',()=>{
   const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite');
   const res=e.callPost({pin:PIN,sales:[sale('invalid',{code:'CODICE CON SPAZI'})]});
   assert.equal(res.inserted.length,0);
   assert.equal(v.getCellValue(75,3),'');
 });
 it('sconto negativo o oltre il totale viene rifiutato',()=>{
   const e=createGasTestEnv();
   const r=e.callPost({pin:PIN,sales:[
      sale('a',{discount:-2}),sale('b',{discount:4}),sale('c',{qty:0})
   ]});
   assert.equal(r.inserted.length,0);
   assert.equal(r.errors.length,3);
 });
 it('tutti i dati vendita di testo vengono sanificati',()=>{
   const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite');
   const r=e.callPost({pin:PIN,sales:[sale('text',{market:'=3+4',note:'=F6'})]});
   assert.equal(r.inserted.length,1);
   assert.equal(v.getCellValue(75,2).startsWith("'"),true);
   assert.equal(v.getCellValue(75,13).startsWith("'"),true);
 });
 it('annullamento storico bloccato anche con codice esatto',()=>{
   const e=createGasTestEnv();
   assert.equal(e.callPost({pin:PIN,action:'undoSale',row:5,code:'ART-001'}).ok,false);
 });
 it('allineamento legacy non scrive sul nuovo Catalogo',()=>{
   const e=createGasTestEnv(),cat=e.sheets.get('Catalogo');
   const p=cat.getCellValue(6,10),u=cat.getCellValue(6,21);
   assert.equal(e.callPost({pin:PIN,action:'syncMarketCatalog'}).ok,false);
   assert.equal(cat.getCellValue(6,10),p);
   assert.equal(cat.getCellValue(6,21),u);
 });
 it('formato vendite e formule non sovrascrivono la cronologia',()=>{
   const e=createGasTestEnv(),v=e.sheets.get('Registro Vendite');
   const a=v.getCellValue(5,3);
   e.callPost({pin:PIN,sales:[sale('new')]});
   assert.equal(v.getCellValue(5,3),a);
   assert.equal(v.getCellFormula(75,9)!==null,true);
 });
 it('CSP, HTTPS e asset della PWA sono previsti',()=>{
   const html=fs.readFileSync('docs/index.html','utf8');
   const sw=fs.readFileSync('docs/sw.js','utf8');
   const api=fs.readFileSync('docs/js/api.js','utf8');
   assert.match(html,/Content-Security-Policy/i);
   assert.match(api,/https:/);
   assert.match(sw,/Network-Only/i);
   assert.match(sw,/mercatini-3d-pos-v14-checkout-simple/);
 });
});
