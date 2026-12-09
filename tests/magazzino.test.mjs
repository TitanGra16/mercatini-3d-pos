import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

function makeMagazzinoEnv() {
  const values = new Map(), formulas = new Map(), props = new Map(), notices = [], logs = [];
  const key = (r,c) => r + ':' + c;
  const set = (r,c,v) => { if (v === '' || v === undefined) values.delete(key(r,c)); else values.set(key(r,c),v); };
  const get = (r,c) => {
    if (c === 6 && r >= 6 && r <= 115) {
      if (get(r,3) === '') return '';
      return Number(get(r,3) || 0) + Number(get(r,9) || 0) + Number(get(r,10) || 0) - Number(get(r,5) || 0);
    }
    return values.has(key(r,c)) ? values.get(key(r,c)) : '';
  };
  function parseRef(a1) {
    const m = /^(\w+)(\d+)(?::(\w+)(\d+))?$/.exec(a1);
    if (!m) throw Error('A1 sconosciuto: ' + a1);
    const col = s => [...s].reduce((n,x) => n*26 + x.charCodeAt(0)-64,0);
    const r=Number(m[2]), c=col(m[1]), r2=Number(m[4]||m[2]),c2=col(m[3]||m[1]);
    return [r,c,r2-r+1,c2-c+1];
  }
  const sheet = {
    getName: () => 'Magazzino', getSheetId:()=>71021, getMaxRows:()=>300, getMaxColumns:()=>12,
    hideColumns:()=>{},
    getRange(...args) {
      const [r,c,nr,nc] = typeof args[0]==='string' ? parseRef(args[0]):[args[0],args[1],args[2]||1,args[3]||1];
      const range = {
        getRow:()=>r, getLastRow:()=>r+nr-1,getNumRows:()=>nr,getColumn:()=>c,getNumColumns:()=>nc,getSheet:()=>sheet,
        getValue:()=>get(r,c),getValues:()=>Array.from({length:nr},(_,i)=>Array.from({length:nc},(_,j)=>get(r+i,c+j))),
        setValue:v=>{set(r,c,v);return range;},setValues:matrix=>{matrix.forEach((row,i)=>row.forEach((v,j)=>set(r+i,c+j,v)));return range;},
        getFormulas:()=>Array.from({length:nr},(_,i)=>Array.from({length:nc},(_,j)=>formulas.get(key(r+i,c+j))||'')),
        setFormulas:matrix=>{matrix.forEach((row,i)=>row.forEach((v,j)=>formulas.set(key(r+i,c+j),v)));return range;},
        clearContent:()=>{for(let i=0;i<nr;i++)for(let j=0;j<nc;j++)set(r+i,c+j,'');return range;},
        setNote:()=>range,setBackground:()=>range,setDataValidation:()=>range
      };
      return range;
    }
  };
  ['Codice','Articolo','Pezzi contati','Stampati dopo','Venduti nuovi','Disponibili','Scorta min.','Stato'].forEach((v,i)=>set(5,i+1,v));
  set(6,1,'ART-001');set(6,2,'Bradipo Flexi');set(6,5,0);
  set(7,1,'ART-002');set(7,2,'Camaleonte Flexi');set(7,5,0);
  for(let r=6;r<=115;r++)formulas.set(key(r,6),'=IF(A'+r+'="";"";C'+r+'-E'+r+')');
  const ui={ButtonSet:{OK:'OK',OK_CANCEL:'OK_CANCEL',YES_NO:'YES_NO'},Button:{OK:'OK',YES:'YES'},
    alert:(...args)=>{notices.push(args.map(x=>String(x)).join('|'));return 'YES';},
    prompt:()=>({getSelectedButton:()=> 'OK', getResponseText:()=>''}),
    createMenu:()=>({addItem(){return this;},addSeparator(){return this;},addToUi(){return this;}})
  };
  let locked=false;
  const ss={getSheetByName:n=>['Magazzino'].includes(n)?sheet:n==='Catalogo'||n==='Registro Vendite'?{}:null,
    toast:m=>notices.push(String(m)),getName:()=> 'Test',getId:()=> 'test'};
  const sandbox={SpreadsheetApp:{getActiveSpreadsheet:()=>ss,getUi:()=>ui,flush:()=>{},
    newDataValidation:()=>({requireNumberGreaterThan(){return this;},setAllowInvalid(){return this;},setHelpText(){return this;},build(){return {};}})},
    LockService:{getDocumentLock:()=>({tryLock:()=>{if(locked)return false;locked=true;return true;},releaseLock:()=>{locked=false;}})},
    PropertiesService:{getDocumentProperties:()=>({getProperty:k=>props.get(k)||null,setProperty:(k,v)=>props.set(k,v),deleteProperty:k=>props.delete(k)})},
    console:{log:x=>logs.push(x),error:x=>logs.push(x)},Logger:{log:x=>logs.push(x)},
    Date,JSON,Number,String,Object,Array,Math,RegExp};
  vm.createContext(sandbox);
  const source=fs.readFileSync(path.resolve('apps-script/Magazzino.gs'),'utf8');
  vm.runInContext(source,sandbox,{filename:'Magazzino.gs'});
  const edit=(row,amount,numRows=1)=>{set(row,4,amount);sandbox.onEdit({source:ss,range:sheet.getRange(row,4,numRows,1),value:String(amount)});};
  return {sandbox,sheet,ss,set,get,props,notices,logs,ui,edit};
}

describe('Inventía — Magazzino semplice (senza toccare il POS)',()=>{
 it('attivazione esplicita, stampe progressive e svuotamento ingresso',()=>{
   const e=makeMagazzinoEnv();
   e.set(6,3,3);
   e.edit(6,2);
   assert.equal(e.get(6,4),2,'senza attivazione D deve restare visibile');
   assert.equal(e.get(6,9),'');
   e.set(6,4,'');
   e.sandbox.inventiaConfiguraMagazzino();
   assert.equal(e.get(5,9),'Stampe aggiunte [AUTO]');
   assert.equal(e.get(5,10),'Rettifiche [AUTO]');
   e.edit(6,2);
   assert.equal(e.get(6,4),'');
   assert.equal(e.get(6,9),2);
   assert.equal(e.get(6,6),5);
   e.edit(6,4);
   assert.equal(e.get(6,4),'');
   assert.equal(e.get(6,9),6);
   assert.equal(e.get(6,6),9);
   assert.ok(e.props.get('INVENTIA_MAGAZZINO_READY_V1'));
 });
 it('rifiuta incrementi decimali, zero e modifiche a prodotti non contati',()=>{
   const e=makeMagazzinoEnv();e.sandbox.inventiaConfiguraMagazzino();e.set(6,3,2);
   for(const n of [0,-1,1.5]){e.edit(6,n);assert.equal(e.get(6,9),'');assert.equal(e.get(6,4),n);}
   e.edit(7,3);assert.equal(e.get(7,9),'');assert.equal(e.get(7,4),3);
   assert.ok(e.notices.some(x=>x.includes('non confermate')));
 });
 it('annulla l’ultima aggiunta senza toccare conteggio iniziale o storico',()=>{
   const e=makeMagazzinoEnv();e.sandbox.inventiaConfiguraMagazzino();e.set(6,3,3);
   e.edit(6,2);e.edit(6,4);
   e.sandbox.inventiaAnnullaUltimaOperazione();
   assert.equal(e.get(6,9),2);assert.equal(e.get(6,6),5);assert.equal(e.get(6,3),3);
   assert.equal(e.props.get('INVENTIA_MAGAZZINO_LAST_V1'),undefined);
 });
 it('sottrae le vendite dal registro tramite formula senza attivare onEdit',()=>{
   const e=makeMagazzinoEnv();e.sandbox.inventiaConfiguraMagazzino();e.set(6,3,3);e.edit(6,4);
   e.set(6,5,2);
   assert.equal(e.get(6,6),5);
   assert.equal(e.get(6,9),4);
 });
 it('non registra due volte un’operazione pending e recupera senza doppio incremento',()=>{
   const e=makeMagazzinoEnv();e.sandbox.inventiaConfiguraMagazzino();e.set(6,3,3);
   const p={type:'add',createdAt:Date.now(),items:[{row:6,code:'ART-001',column:9,before:'',after:4,increment:4}]};
   e.props.set('INVENTIA_MAGAZZINO_PENDING_V1',JSON.stringify(p));
   e.set(6,9,4);e.set(6,4,4);
   e.sandbox.inventiaRecuperaOperazione();
   assert.equal(e.get(6,9),4);assert.equal(e.get(6,4),'');assert.equal(e.get(6,6),7);
   assert.equal(e.props.get('INVENTIA_MAGAZZINO_PENDING_V1'),undefined);
 });
 it('test aritmetico interno non scrive celle',()=>{
   const e=makeMagazzinoEnv();e.sandbox.inventiaTestLogicaMagazzino();
   assert.equal(e.get(6,9),'');assert.equal(e.get(6,3),'');
 });
});
