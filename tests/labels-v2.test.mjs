import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  prepareLabelProducts,
  buildLabelPlan,
  validateLabelCopies,
  formatLabelPrice,
  buildQrSvg,
  MAX_PRINT_LABELS
} from '../docs/js/labels.js';

const item=(code,name,other={})=>({code,name,category:'Mini Animali',price:3,marketActive:true,...other});

describe('Inventía — Etichette POS v2',()=>{
  it('stampa solo prodotti ART reali, attivi e con nome',()=>{
    const result=prepareLabelProducts([
      item('art-001','Bradipo Flexi'),
      item('ART-002','Camaleonte',{marketActive:false}),
      item('DEMO-003','Dati prova'),
      item('3D-004','Codice vecchio'),
      item('ART-005','  '),
      item('ART-006','Pallina',{price:null})
    ]);
    assert.deepEqual(result.map(x=>x.code),['ART-001','ART-006']);
    assert.equal(result[1].price,null);
  });
  it('non stampa QR ambigui con lo stesso codice articolo',()=>{
    assert.throws(()=>prepareLabelProducts([
      item('ART-001','Bradipo'),
      item('art-001','Bradipo duplicato')
    ]),/duplicato/i);
  });
  it('copie per prodotto: numeri validi da 1 a 20, niente frazioni',()=>{
    for(const n of [1,2,20,'20']) assert.equal(validateLabelCopies(n),Number(n));
    for(const n of ['',null,0,-1,21,1.2,'tre']) assert.equal(validateLabelCopies(n),null);
  });
  it('piano di stampa usa soltanto prodotti selezionati e le rispettive copie',()=>{
    const products=[item('ART-001','Bradipo'),item('ART-002','Camaleonte'),item('ART-003','Apina',{price:null})];
    const plan=buildLabelPlan(products,new Set(['ART-001','ART-003']),new Map([['ART-001',3],['ART-003',2]]));
    assert.deepEqual(plan.lines.map(x=>[x.product.code,x.copies]),[['ART-001',3],['ART-003',2]]);
    assert.equal(plan.total,5);
    assert.equal(plan.missingPrice,1);
    assert.equal(plan.overLimit,false);
  });
  it('stampa vuota non genera etichette; troppe copie sono bloccate',()=>{
    const products=Array.from({length:11},(_,i)=>item('ART-'+String(i+1).padStart(3,'0'),'Articolo '+i));
    const empty=buildLabelPlan(products,new Set(),new Map());
    assert.equal(empty.total,0);
    const all=new Set(products.map(p=>p.code));
    const counts=new Map(products.map(p=>[p.code,20]));
    const oversized=buildLabelPlan(products,all,counts);
    assert.equal(oversized.total,220);
    assert.equal(oversized.overLimit,true);
    assert.equal(MAX_PRINT_LABELS,200);
  });
  it('listino nullo rimane senza prezzo; zero esplicito stampa 0,00 €',()=>{
    assert.equal(formatLabelPrice(null),'');
    assert.equal(formatLabelPrice(''),'');
    assert.equal(formatLabelPrice(undefined),'');
    assert.equal(formatLabelPrice(-2),'');
    assert.match(formatLabelPrice(0),/0,00/);
    assert.match(formatLabelPrice(3.5),/3,50/);
  });
  it('QR articolo codifica esattamente ART-001, senza altre informazioni',()=>{
    const data=[],nodes=[];
    const fakeDocument={createElementNS:(ns,tag)=>{
      const node={tag,attrs:{},children:[],setAttribute(k,v){this.attrs[k]=v;},appendChild(child){this.children.push(child);}};
      nodes.push(node);return node;
    }};
    const before=globalThis.document;globalThis.document=fakeDocument;
    try{
      const svg=buildQrSvg('ART-001',()=>({
        addData:v=>data.push(v),
        make:()=>{},
        getModuleCount:()=>3,
        isDark:(r,c)=>r===c
      }));
      assert.deepEqual(data,['ART-001']);
      assert.equal(svg.attrs['aria-label'],'QR articolo ART-001');
      assert.equal(svg.children.length,2);
    }finally{
      if(before===undefined)delete globalThis.document;else globalThis.document=before;
    }
  });
  it('generatore QR condiviso non cambia payload di associazione team',()=>{
    const payload=JSON.stringify({type:'m3d_pair',u:'https://script.google.com/macros/s/TEST/exec',p:'12Aa!3'});
    const values=[];
    const previous=globalThis.document;
    globalThis.document={createElementNS:(ns,tag)=>({
      tag,attrs:{},children:[],setAttribute(k,v){this.attrs[k]=v;},appendChild(x){this.children.push(x);}
    })};
    try{
      const svg=buildQrSvg(payload,()=>({
        addData:x=>values.push(x),make:()=>{},getModuleCount:()=>2,isDark:()=>true
      }));
      assert.deepEqual(values,[payload]);
      assert.equal(svg.attrs['aria-label'].includes('12Aa!3'),false);
      assert.match(svg.attrs['aria-label'],/associazione/i);
    }finally{
      if(previous===undefined)delete globalThis.document;else globalThis.document=previous;
    }
  });
  it('pagina mostra selezione, copie, stato sync e prezzi opzionali',()=>{
    const html=fs.readFileSync('docs/labels.html','utf8');
    for(const id of ['btn-refresh-labels','labels-product-list','labels-grid',
      'btn-select-visible','btn-clear-selection','labels-sync-status','toggle-price',
      'toggle-variant','select-size','btn-print']){
      assert.match(html,new RegExp('id="'+id+'"'));
    }
    assert.match(html,/ART-001/);
    assert.doesNotMatch(html,/3D-001/);
    assert.match(html,/Content-Security-Policy/);
    assert.match(html, /connect-src[^"]*https:\/\/script\.google\.com/);
  });
  it('stampa usa il formato A4 con 4 o 5 colonne; selettori mai in stampa',()=>{
    const css=fs.readFileSync('docs/labels.css','utf8');
    assert.match(css,/@media print/);
    assert.match(css,/@page\s*\{\s*size:\s*A4/);
    assert.match(css,/\.no-print\s*\{\s*display:\s*none/);
    assert.match(css,/repeat\(4, minmax\(0, 1fr\)\)/);
    assert.match(css,/repeat\(5, minmax\(0, 1fr\)\)/);
  });
  it('sincronizzazione etichette legge la stessa API del POS senza POST',()=>{
    const js=fs.readFileSync('docs/js/labels.js','utf8');
    assert.match(js,/api\.fetchBootstrap\(settings\.apiUrl, settings\.pin\)/);
    assert.doesNotMatch(js,/api\.recordSales|api\.postAction|api\.syncMarketCatalog/);
    const sw=fs.readFileSync('docs/sw.js','utf8');
    assert.match(sw,/mercatini-3d-pos-v14-checkout-simple/);
  });
});
