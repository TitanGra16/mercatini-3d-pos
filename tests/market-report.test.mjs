import test from 'node:test';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
function backendChecks(source){
 let count=0; const eq=(a,b)=>{if(!Object.is(a,b))throw Error(`${a} != ${b}`);count++;};
 const row=(m,c,q,i,h,p,d=0)=>['',m,c,c,'',q,0,d,i,h,'',p],event=(n,fee=0,fishing=0,prize='')=>[n,'2026-12-13','',fee,0,'','','','','','','',fishing,prize],cost=(code,n)=>['','',n,'','','',code],methods=['Contanti','POS / Carta','Satispay','Bonifico','Altro'];
 let sales=[...Array.from({length:35},()=>row('A','ART-001',1,3,.1,'Contanti')),row('A','ART-002',2,7,1.8,'POS / Carta',1),row('B','ART-003',1,12,0,'Non noto')],events=[event('A',15),event('B',2,5),event('C',20)],costs=[cost('ART-001',.1),cost('ART-002',.9)];
 let reads=0,locks=0,releases=0,lockAllowed=true,omitTotal=false,omitCosts=false;
 const sheet=(start,rows)=>({getLastRow:()=>start+rows.length-1,getRange:(r,c,h,w)=>({getValues:()=>{reads++;return Array.from({length:h},(_,i)=>Array.from({length:w},(_,j)=>rows[r-start+i]?.[c-1+j]??''));}})});
 const ss={getSheetByName:n=>n==='Registro Vendite'?sheet(5,[...sales,...(omitTotal?[]:[['TOTALI']])]):n==='Mercatini & Spese'?sheet(5,[...events,['TOTALI MERCATINI']]):n==='Costi Mercatino'&&!omitCosts?sheet(5,costs):n==='Costi & Parametri'?sheet(6,methods.map(m=>['','','','','',m])):null};
 const doGet=new Function('SpreadsheetApp','PropertiesService','ContentService','LockService',source+'\nreturn doGet;')({getActiveSpreadsheet:()=>ss},{getScriptProperties:()=>({getProperty:()=> 'TEST-PIN'})},{MimeType:{JSON:'json'},createTextOutput:s=>({setMimeType:()=>JSON.parse(s)})},{getScriptLock:()=>({tryLock:()=>{locks++;return lockAllowed;},releaseLock:()=>{releases++;}})});
 const request=pin=>doGet({parameter:{action:'marketReport',pin}});
 eq(request('bad').ok,false);eq(reads,0);eq(locks,0);const r=request('TEST-PIN');eq(r.ok,true);eq(r.action,'marketReport');eq(r.marketReportVersion,1);eq(r.markets.length,3);eq(r.all.lines,37);eq(r.all.qty,38);eq(r.all.articleIncome,124);eq(r.all.totalIncome,129);eq(r.all.discount,1);eq(Math.round(r.all.registeredCost*10),53);eq(Math.round(r.all.historicalProfit*10),867);eq(r.all.missingTechnicalQty,1);eq(r.all.technicalProfit,null);eq(r.all.missingPrize,1);eq(r.all.zeroHistorical,1);eq(r.all.unattributed,12);eq(r.all.products[0].code,'ART-001');eq(r.markets.find(m=>m.name==='C').report.historicalProfit,-20);eq(r.markets.find(m=>m.name==='C').report.historicalMargin,null);eq(releases,1);
 lockAllowed=false;eq(request('TEST-PIN').ok,false);eq(releases,1);lockAllowed=true;omitTotal=true;eq(request('TEST-PIN').ok,false);eq(releases,2);omitTotal=false;omitCosts=true;eq(request('TEST-PIN').ok,false);eq(releases,3);omitCosts=false;
 sales=[row('A','ART-001',1,3,1,'Contanti'),row('A','ART-002',0,7,1,'Contanti'),row('A','ART-003',1,4,'#REF!','Contanti'),row('A','NON-ART',1,100,1,'Contanti')];costs=[cost('ART-001',1),cost('ART-001',2)];const bad=request('TEST-PIN').all;eq(bad.qty,2);eq(bad.invalid,1);eq(bad.missingHistorical,1);eq(bad.missingTechnicalQty,2);
 sales=[];events=[event('A',5,0,0)];costs=[];const empty=request('TEST-PIN').all;eq(empty.qty,0);eq(empty.historicalProfit,-5);eq(empty.products.length,0);return count;
}
async function apiChecks(source,URLClass){
 let count=0;const eq=(a,b)=>{if(a!==b)throw Error(`${a} != ${b}`);count++;};
 const create=new Function('setTimeout','clearTimeout','URL',source.replace(/^export /gm,'')+'\nreturn createApiClient;')(()=>0,()=>{},URLClass);
 const schema='inventia-pos-v2',sample={ok:true,schema,marketReportVersion:1,action:'marketReport',markets:[],all:{products:[],payments:[]}},url='https://script.google.com/macros/s/test/exec';
 let calls=[],version=1,report=sample;const api=create({fetchFn:async(u,opts)=>{calls.push({u,opts});return{status:200,text:async()=>JSON.stringify(u.includes('action=ping')?{ok:true,schema,marketReportVersion:version}:report)};}});
 eq((await api.fetchMarketReport(url,'fake')).action,'marketReport');eq(calls.length,2);eq(calls[1].opts.method,'GET');eq(calls[1].opts.cache,'no-store');
 const reject=async(fn,pattern)=>{let error='';try{await fn();}catch(e){error=e.message;}eq(pattern.test(error),true);};
 calls=[];version=0;await reject(()=>api.fetchMarketReport(url,'fake'),/non ancora attivo/);eq(calls.length,1);version=1;calls=[];await reject(()=>api.fetchMarketReport('https://example.com/exec','fake'),/URL Apps Script non valido/);eq(calls.length,0);
 report={ok:true,schema,products:[]};await reject(()=>api.fetchMarketReport(url,'fake'),/non compatibile/);report={ok:false,error:'Accesso negato'};await reject(()=>api.fetchMarketReport(url,'fake'),/Accesso negato/);return count;
}
function staticChecks(html,ui,index,sw){
 let count=0;const check=(x,s)=>{if(!x)throw Error(s);count++;};
 for(const [,id] of ui.matchAll(/\$\('([^']+)'\)/g))check(html.includes('id="'+id+'"'),'id '+id);
 for(const path of ['./resoconto.html','./resoconto.css','./js/resoconto.js'])check(sw.includes("'"+path+"'"),'precache '+path);
 check(index.split('href="./resoconto.html"').length===3,'due accessi');check(!/\.innerHTML\s*=/.test(ui),'no innerHTML');check(!/onclick=|<script>(?!<)/i.test(html),'CSP');check(sw.includes("url.origin !== self.location.origin"),'API esterna non cache');check(html.includes('lang="it"'),'lingua italiana');
 new Function(ui.replace(/^import .*;\n/gm,''));count++;return count;
}
test('Resoconto: backend reale con mock Apps Script, autenticazione, lock e aggregazione',()=>backendChecks(read('apps-script/Code.gs')));
test('Resoconto: API reale con mock HTTP e compatibilità',()=>apiChecks(read('docs/js/api.js'),URL));
test('Resoconto: collegamenti, DOM, precache, CSP e sintassi',()=>staticChecks(read('docs/resoconto.html'),read('docs/js/resoconto.js'),read('docs/index.html'),read('docs/sw.js')));
