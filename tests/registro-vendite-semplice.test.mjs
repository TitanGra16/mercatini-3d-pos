import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

function makeEnv() {
  const values = new Map(), formulas = new Map(), notes = new Map(), props = new Map();
  const key=(r,c)=>r+':'+c;
  const get=(r,c)=>values.has(key(r,c))?values.get(key(r,c)):'';
  const set=(r,c,v)=>values.set(key(r,c),v);
  const items=[
    ['ART-014','Orecchini Grinch intero','Addobbi & Natale','','','','','',0.05124,5],
    ['ART-042','Draghetto blu con ali Flexi','Mini Animali Articolati','','','','','',0.1569,3],
    ['ART-041','Lettera Grande con Nome Personalizzato','Su Richiesta / Custom','','','','','',0.1281,'']
  ];
  const sh={
    getName:()=> 'Registro Vendite',
    getLastRow:()=>307,
    getRange(r,c,n=1,m=1){
      return {
        getValue:()=>get(r,c),getNote:()=>notes.get(key(r,c))||'',
        getValues:()=>Array.from({length:n},(_,i)=>Array.from({length:m},(_,j)=>get(r+i,c+j))),
        setValue(v){set(r,c,v);return this;},
        setValues(v){v.forEach((row,i)=>row.forEach((v,j)=>set(r+i,c+j,v)));return this;},
        setFormula(v){formulas.set(key(r,c),v);return this;},
        getFormula:()=>formulas.get(key(r,c))||'',
        setNote(v){notes.set(key(r,c),v);return this;},
        clearNote(){notes.delete(key(r,c));return this;},
        clearContent(){set(r,c,'');return this;},
        getRow:()=>r,getLastRow:()=>r+n-1,getColumn:()=>c,getLastColumn:()=>c+m-1,
        getSheet:()=>sh
      };
    }
  };
  const cat={getLastRow:()=>8,getRange:()=>({getValues:()=>items})};
  const ledger={getLastRow:()=>2,getRange:()=>({getValues:()=>[[new Date(),'TX-A','VENDITA',75,'ART-042']]})};
  const ss={getId:()=> 'unit-test-sheet',
    getSheetByName:n=>n==='Registro Vendite'?sh:n==='Catalogo'?cat:n==='Transazioni POS [AUTO]'?ledger:null,
    toast:()=>{}};
  set(307,1,'TOTALI');
  ['Data','Mercatino','Codice Articolo','Nome Articolo','Categoria',
    'Qtà Venduta','Prezzo per pezzo (€)','Sconto aggiuntivo (€)','Incasso (€)',
    'Costo Merce (€)','Margine (€)','Pagamento','Note','ID transazione [AUTO]']
    .forEach((v,i)=>set(4,i+1,v));
  [new Date(2026,10,28),'Bazzano','ART-042','Draghetto blu con ali Flexi',
    'Mini Animali Articolati',1,3,0,3,0.1569,2.8431,'Contanti','Draghetto','']
    .forEach((v,i)=>set(5,i+1,v));
  props.set('INVENTIA_REGISTRO_SEMPLICE_ATTIVO_V1','unit-test-sheet');
  const sandbox={
    PropertiesService:{getDocumentProperties:()=>({
      getProperty:k=>props.get(k)||null,setProperty:(k,v)=>props.set(k,v),
      deleteProperty:k=>props.delete(k)
    })},
    SpreadsheetApp:{getActiveSpreadsheet:()=>ss,getUi:()=>({alert:()=>{},createMenu:()=>({addItem(){return this;},addSeparator(){return this;},addToUi(){return this;}})})},
    LockService:{getDocumentLock:()=>({tryLock:()=>true,releaseLock:()=>{}})},
    console,Logger:{log:()=>{}},Date,Number,Object,Array,String,Math,JSON
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.resolve('apps-script/RegistroVenditeSemplice.gs'),'utf8'),sandbox);
  function edit(r,c,v,old) {
    set(r,c,v);
    sandbox.inventiaRegistroSempliceOnEdit({source:ss,oldValue:old,
      range:sh.getRange(r,c,1,1)});
  }
  return {sandbox,ss,sh,get,set,edit,formulas,notes};
}

describe('Inventía — Registro editabile e prezzi storici fissi',()=>{
  it('cambio C sovrascrive TUTTI i dati del prodotto, inclusi prezzo e costo preesistenti',()=>{
    const e=makeEnv();
    e.edit(5,3,'ART-014','ART-042');
    assert.equal(e.get(5,4),'Orecchini Grinch intero');
    assert.equal(e.get(5,5),'Addobbi & Natale');
    assert.equal(e.get(5,7),5);
    assert.equal(e.get(5,10),0.05124);
    assert.match(e.formulas.get('5:9'),/F5/);
    assert.match(e.formulas.get('5:11'),/I5-J5/);
    assert.equal(e.get(5,13),'Draghetto','nota originale conservata');
  });
  it('quantità aggiorna costo automatico; prezzo manuale rimane valore fisso',()=>{
    const e=makeEnv();
    e.edit(5,3,'ART-014','ART-042');
    e.edit(5,6,2,1);
    assert.equal(e.get(5,10),0.10248);
    e.edit(5,7,3,5);
    assert.equal(e.get(5,7),3);
    e.set(5,3,'ART-014');
    assert.equal(e.get(5,7),3,'listino non collegato con formula');
  });
  it('codice assente in Catalogo ripristinato; prezzo mancante lascia G vuota',()=>{
    const e=makeEnv();
    e.edit(5,3,'ART-999','ART-042');
    assert.equal(e.get(5,3),'ART-042');
    e.edit(5,3,'ART-041','ART-042');
    assert.equal(e.get(5,4),'Lettera Grande con Nome Personalizzato');
    assert.equal(e.get(5,7),'');
    assert.match(e.notes.get('5:7'),/PREZZO ASSENTE/);
  });
  it('codice di una vendita POS con ID viene ripristinato dal journal immutabile',()=>{
    const e=makeEnv();
    e.set(75,3,'ART-042');e.set(75,4,'Draghetto blu con ali Flexi');e.set(75,14,'TX-A');
    e.edit(75,3,'ART-014','ART-042');
    assert.equal(e.get(75,3),'ART-042');
    assert.equal(e.get(75,4),'Draghetto blu con ali Flexi');
  });
  it('congelamento blocca codici riassegnati a prodotti diversi',()=>{
    const e=makeEnv();
    const row=[new Date(),'Bazzano','ART-042','Draghetto blu con ali Flexi',
      'Mini Animali Articolati',1,3,0,3,0.1569,2.8431,'Contanti','',''];
    const current={'ART-042':{name:'Lettera Grande con Nome Personalizzato 20 cm',
      category:'Su Richiesta / Custom',price:12,unitCost:null}};
    assert.match(e.sandbox.inventiaRvControllaChiusura_([row],5,current)[0],
      /codice\/nome\/categoria/);
  });
  it('sigillatura rifiuta incasso incoerente e accetta importi verificati',()=>{
    const e=makeEnv();
    const good=[[new Date(),'Bazzano','ART-014','Orecchini Grinch intero',
      'Addobbi & Natale',1,5,0,5,0.05124,4.94876,'Contanti','','']];
    assert.equal(e.sandbox.inventiaRvControllaChiusura_(good,5).length,0);
    good[0][8]=3;
    assert.equal(e.sandbox.inventiaRvControllaChiusura_(good,5).length,1);
  });
});
