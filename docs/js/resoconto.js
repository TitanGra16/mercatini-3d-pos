import { createApiClient } from './api.js';
import { createStore, computeSaleTotal } from './store.js';

const store = createStore();
const api = createApiClient({timeoutMs: 30000});
const $ = id => document.getElementById(id);
const select = $('market-report-select'), refresh = $('report-refresh'), results = $('report-results');
const status = $('report-status');
let data = null, loading = false;
const fmt = new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'});
const unitFmt = new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',maximumFractionDigits:4});
const euros = n => typeof n === 'number' && Number.isFinite(n) ? fmt.format(n) : 'N/D';
const percent = n => typeof n === 'number' && Number.isFinite(n) ? new Intl.NumberFormat('it-IT',{style:'percent',maximumFractionDigits:1}).format(n) : 'N/D';
const node = (tag,text) => {const e=document.createElement(tag);if(text!==undefined)e.textContent=String(text);return e;};
function list(container,entries){
  container.replaceChildren(...entries.map(([label,value])=>{const d=node('div');d.append(node('dt',label),node('dd',value));return d;}));
}
function isDemo(){
  return new URLSearchParams(location.search).get('demo')==='1' || localStorage.getItem('m3d_pos_demo_mode_v1')==='1';
}
function selectedMarket(){return data && select.value!=='all' ? data.markets[Number(select.value)] : null;}
function queueNotice(){
  const market=selectedMarket();
  const pending=store.getPendingQueue().filter(x=>!market||String(x.market||'').trim()===market.name);
  const sum=pending.reduce((a,x)=>a+Math.round((computeSaleTotal(x.unitPrice,x.qty,x.discount)??0)*100),0)/100;
  $('report-queue').textContent=(pending.length ? 'Coda locale esclusa dai totali: '+pending.length+' righe, '+euros(sum)+'. ' : 'Nessuna vendita in coda per questa selezione su questo dispositivo. ')+'Verifica e sincronizza anche gli altri telefoni prima della chiusura del mercatino.';
}
function render(){
  if(!data)return;
  const market=selectedMarket(), r=market?market.report:data.all;
  $('report-event').textContent=market?(market.name||'Mercatino non attribuito'):'Tutti i mercatini';
  $('report-event-details').textContent=market?[market.date||'Data da indicare',market.place||'Luogo da indicare',market.eventRows===0?'Evento assente da Mercatini & Spese':market.eventRows>1?'Più righe evento con lo stesso nome':''].filter(Boolean).join(' · '):'Tutte le date e località';
  list($('report-kpis'),[['Incasso articoli',euros(r.articleIncome)],['Incasso pesca',euros(r.fishingIncome)],['Incasso complessivo',euros(r.totalIncome)],['Utile da registro*',euros(r.historicalProfit)],['Pezzi venduti',r.qty],['Margine storico*',percent(r.historicalMargin)]]);
  const warnings=['* Utile calcolato sui costi storici registrati, non sul costo tecnico aggiornato.'];
  if(r.missingHistorical)warnings.push(r.missingHistorical+' pezzi con costo storico assente o non valido: utile incompleto.');
  if(r.zeroHistorical)warnings.push(r.zeroHistorical+' pezzi con costo storico zero: da verificare.');
  if(r.missingPrize)warnings.push('Pesca: costo premi mancante in '+r.missingPrize+' eventi.');
  if(r.invalid)warnings.push(r.invalid+' anomalie nei dati: totali parziali, verificare il foglio.');
  if(r.missingTechnicalQty)warnings.push(r.missingTechnicalQty+' pezzi senza costo tecnico: utile tecnico N/D.');
  if(market && market.eventRows!==1)warnings.push('Metadati/spese evento da verificare.');
  $('report-quality').textContent=warnings.join(' ');
  list($('report-expenses'),[['Righe vendita',r.lines],['Sconti già sottratti',euros(r.discount)],['Costo merce registrato',euros(r.registeredCost)],['Costo posto',euros(r.placeCost)],['Spese extra',euros(r.extraCost)],['Costo premi pesca',euros(r.prizeCost)],['Spese totali',euros(r.expenses)]]);
  list($('report-payments'),[...r.payments.map(p=>[p.label,euros(p.amount)]),['Non attribuito',euros(r.unattributed)],['Totale metodi attribuiti',euros(r.payments.reduce((a,p)=>a+p.amount,0))],['Controllo',Math.abs(r.unattributed)<.005?'OK':'DA VERIFICARE']]);
  list($('report-technical'),[['Pezzi senza costo tecnico',r.missingTechnicalQty],['Incasso non coperto',euros(r.uncoveredIncome)],['Costi tecnici noti',euros(r.technicalCost)],['Utile tecnico stimato',euros(r.technicalProfit)]]);
  const products=$('report-products');
  products.replaceChildren(...r.products.map(p=>{
    const article=node('article');article.className='report-product';
    article.append(node('h3',p.name),node('p',p.code));
    const dl=node('dl');dl.className='report-list';
    list(dl,[['Pezzi',p.qty],['Incasso',euros(p.income)],['Costo/pezzo',p.unitCost===null?'N/D':unitFmt.format(p.unitCost)],['Costo tecnico totale',euros(p.technicalCost)],['Margine tecnico',euros(p.margin)],['Stato',p.unitCost===null?'Manca costo':'Stima da verificare']]);
    article.append(dl);return article;
  }));
  if(!r.products.length)products.append(node('p','Nessuna vendita registrata per questa selezione.'));
  queueNotice();results.hidden=false;
}
async function load(){
  if(loading)return;
  loading=true;refresh.disabled=true;select.disabled=true;
  const old=selectedMarket()?.name;
  data=null;results.hidden=true;
  status.textContent='Caricamento dal registro vendite…';
  try {
    if(isDemo())throw Error('Resoconto reale non disponibile in modalità Demo. Torna alla cassa ed esci dalla Demo.');
    queueNotice();
    if(!navigator.onLine)throw Error('Offline: impossibile leggere il registro aggiornato. Riconnettiti e premi Aggiorna.');
    const cfg=store.getSettings();
    data=await api.fetchMarketReport(cfg.apiUrl,cfg.pin);
    if(isDemo())throw Error('Modalità Demo attiva: nessun dato reale visualizzato.');
    if(!navigator.onLine)throw Error('Offline: riconnettiti per aggiornare il resoconto.');
    const options=[node('option','Tutti i mercatini')];options[0].value='all';
    data.markets.forEach((market,i)=>{const option=node('option',market.name||'Mercatino non attribuito');option.value=String(i);options.push(option);});
    select.replaceChildren(...options);
    const preferred=old??cfg.activeMarket;
    const i=data.markets.findIndex(m=>m.name===preferred);
    select.value=i>=0?String(i):'all';
    render();select.disabled=false;
    const date=new Date(data.timestamp);
    status.textContent='Dati registrati · aggiornati '+(Number.isNaN(date.getTime())?'ora':date.toLocaleString('it-IT',{timeZone:'Europe/Rome'}));
  }catch(err){
    data=null;results.hidden=true;select.disabled=true;
    status.textContent='Resoconto non disponibile. '+(err?.message||'Errore di connessione.');
  }finally{loading=false;refresh.disabled=false;}
}
select.addEventListener('change',()=>{if(data)render();});
refresh.addEventListener('click',load);
window.addEventListener('offline',()=>{data=null;results.hidden=true;select.disabled=true;status.textContent='Offline: riconnettiti per aggiornare il resoconto.';});
window.addEventListener('storage',()=>{if(data){if(isDemo()){data=null;results.hidden=true;select.disabled=true;status.textContent='Modalità Demo attiva.';}else queueNotice();}});
load();
