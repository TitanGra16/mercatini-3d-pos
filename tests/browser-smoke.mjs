import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import assert from 'node:assert/strict';

const docRoot=resolve('docs');
const types={'.html':'text/html;charset=utf-8','.css':'text/css;charset=utf-8',
  '.js':'text/javascript;charset=utf-8','.json':'application/json;charset=utf-8',
  '.svg':'image/svg+xml','.png':'image/png'};
const server=createServer((req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  const rel=decodeURIComponent(pathname)==='/'?'index.html':decodeURIComponent(pathname).slice(1);
  const target=resolve(docRoot,rel);
  if(!target.startsWith(docRoot+sep) || !existsSync(target) || !statSync(target).isFile()){
    res.writeHead(404);res.end('Not found');return;
  }
  res.writeHead(200,{'Content-Type':types[extname(target)]||'application/octet-stream',
    'Cache-Control':'no-store'});
  createReadStream(target).pipe(res);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const port=server.address().port,base='http://127.0.0.1:'+port;
const browser=await chromium.launch({headless:true});
const context=await browser.newContext({
  viewport:{width:390,height:844},isMobile:true,hasTouch:true,acceptDownloads:true
});
const page=await context.newPage();
const pageErrors=[];
page.on('pageerror',err=>pageErrors.push(err.message));
const queue=()=>page.evaluate(()=>{
  try {return JSON.parse(localStorage.getItem('m3d_pos_pending_queue_v1')||'[]');}
  catch {return null;}
});
try {
  // Misura gli spostamenti visivi della pagina PRIMA della configurazione:
  // è il caso Lighthouse che precedentemente mostrava CLS 0,186.
  const auditPage = await context.newPage();
  await auditPage.addInitScript(() => {
    window.__inventiaLayoutShifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) window.__inventiaLayoutShifts.push(entry.value);
      }
    }).observe({type:'layout-shift',buffered:true});
  });
  await auditPage.goto(base+'/',{waitUntil:'networkidle'});
  await auditPage.waitForTimeout(350);
  const audit = await auditPage.evaluate(() => ({
    cls: (window.__inventiaLayoutShifts||[]).reduce((a,b)=>a+b,0),
    booting: document.querySelector('.app-shell')?.classList.contains('is-booting'),
    bannerVisible: getComputedStyle(document.querySelector('#setup-banner')).display!=='none',
    ariaRole: document.querySelector('#category-strip')?.getAttribute('role'),
    pressed: [...document.querySelectorAll('#category-strip button')].map(e=>e.getAttribute('aria-pressed')),
    resources: performance.getEntriesByType('resource').map(e=>e.name)
  }));
  assert.ok(audit.cls <= 0.1,'CLS iniziale troppo alto: '+JSON.stringify(audit));
  assert.equal(audit.booting,false);
  assert.equal(audit.bannerVisible,true);
  assert.equal(audit.ariaRole,'group');
  assert.ok(audit.pressed.length>=1);
  assert.ok(audit.pressed.every(x=>x==='true'||x==='false'));
  assert.ok(!audit.resources.some(x=>x.endsWith('/vendor/html5-qrcode.min.js')),
    'Libreria camera non necessaria al primo caricamento');
  assert.ok(!audit.resources.some(x=>x.endsWith('/vendor/qrcode.js')),
    'Generatore QR non necessario al primo caricamento');
  console.log('PASS: CLS iniziale '+audit.cls.toFixed(3)+' · filtri ARIA corretti · vendor QR differiti');
  await auditPage.close();

  await page.goto(base+'/?demo=1',{waitUntil:'networkidle'});
  await page.locator('#catalog-list .catalog-item').first().waitFor({state:'visible'});
  assert.equal(await page.locator('#demo-banner').isVisible(),true,'Demo inizializzata');
  console.log('PASS: Demo e catalogo caricati su viewport smartphone');

  // Effettua una vendita dimostrativa ONLINE, senza alcun endpoint Apps Script.
  await page.locator('#catalog-list .catalog-item').first().click();
  assert.equal(await page.locator('#cart-card').isVisible(),true);
  assert.equal(await page.locator('#active-sale-card').isVisible(),false);
  assert.equal(await page.locator('#cart-count-pill').textContent(),'1 pezzo');
  await page.locator('#btn-cart-checkout').click();
  await page.locator('#checkout-dialog').waitFor({state:'visible'});
  await page.locator('#checkout-payment-primary button').first().click();
  await page.waitForFunction(()=>{
    const x=JSON.parse(localStorage.getItem('m3d_pos_pending_queue_v1')||'[]');
    return x.length===0;
  });
  assert.equal((await queue()).length,0);
  console.log('PASS: carrello → pagamento Demo online, nessuna coda pendente');

  // Il service worker deve installarsi prima della prova realmente offline.
  await page.evaluate(async()=>{
    if(!('serviceWorker' in navigator))throw new Error('Service worker non disponibile');
    await navigator.serviceWorker.ready;
  });
  await page.reload({waitUntil:'networkidle'});
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await page.locator('#catalog-list .catalog-item').first().waitFor({state:'visible'});
  console.log('PASS: service worker installato e controllante');

  await context.setOffline(true);
  // Le librerie QR non si scaricano al caricamento, ma DEVONO funzionare
  // anche senza rete dopo il primo precache della PWA.
  await page.locator('button[data-view="settings"]').click();
  await page.locator('#input-api-url').fill('https://script.google.com/macros/s/FAKE_QR_TEST/exec');
  await page.locator('#input-api-pin').fill('000000');
  await page.locator('#btn-show-team-qr').click();
  await page.locator('#team-qr-drawer').waitFor({state:'visible',timeout:15000});
  assert.equal(await page.evaluate(()=>typeof window.qrcode),'function');
  assert.ok(await page.locator('#team-qr-svg-wrap svg').count()>0);
  await page.locator('#btn-hide-team-qr').click();
  await page.locator('button[data-view="pos"]').click();
  await page.locator('#btn-toggle-scanner').click();
  await page.waitForFunction(()=>typeof window.Html5Qrcode==='function',
    null,{timeout:15000});
  await page.waitForFunction(()=>!document.getElementById('btn-toggle-scanner').disabled,
    null,{timeout:15000});
  if (await page.locator('#scanner-controls').isVisible()) {
    await page.locator('#btn-stop-scanner').click();
  }
  console.log('PASS: librerie per pairing e scanner QR disponibili dalla cache anche offline');

  await page.locator('#catalog-list .catalog-item').first().click();
  await page.locator('#btn-demo-scan').click(); // QR simulato: aggiunge un altro pezzo subito.
  assert.equal(await page.locator('#cart-count-pill').textContent(),'2 pezzi');
  assert.equal(await page.locator('#cart-card').isVisible(),true);
  await page.locator('#btn-cart-checkout').click();
  await page.locator('#checkout-dialog').waitFor({state:'visible'});
  await page.locator('#checkout-payment-primary button').first().click();
  await page.waitForFunction(()=>
    JSON.parse(localStorage.getItem('m3d_pos_pending_queue_v1')||'[]').length===1);
  const before=await queue();
  assert.equal(before.length,1);
  assert.equal(before[0].paidLocally,true);
  assert.match(before[0].txId,/^tx_[a-z0-9_-]+$/i);
  console.log('PASS: vendita Demo pagata offline salvata con ID permanente');

  await page.locator('button[data-view="history"]').click();
  assert.equal(await page.locator('#pending-money-amount').isVisible(),true);
  assert.equal(await page.locator('#btn-export-pending').isEnabled(),true);
  assert.equal(await page.locator('#pending-list .is-pending').count(),1);
  console.log('PASS: importo in coda, ID e storico visibili');

  const [download]=await Promise.all([
    page.waitForEvent('download',{timeout:10000}),
    page.locator('#btn-export-pending').click()
  ]);
  const exported=JSON.parse(readFileSync(await download.path(),'utf8'));
  assert.equal(exported.format,'inventia-pending-sales-v1');
  assert.equal(exported.sales[0].txId,before[0].txId);
  assert.equal(Object.hasOwn(exported,'pin'),false);
  console.log('PASS: esportazione backup JSON con ID invariato e senza credenziali');

  // Il reload non deve cancellare la coda Demo solo perché ?demo=1 è presente.
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>
    JSON.parse(localStorage.getItem('m3d_pos_pending_queue_v1')||'[]').length===1);
  assert.equal((await queue()).length,1);
  assert.equal((await queue())[0].txId,before[0].txId);
  console.log('PASS: PWA ricaricata OFFLINE senza perdere incassi');

  const overflow=await page.evaluate(()=>({
    viewport:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth
  }));
  assert.ok(overflow.scroll<=overflow.viewport+3,
    'Interfaccia mobile deborda: '+JSON.stringify(overflow));
  console.log('PASS: layout smartphone senza overflow orizzontale');

  await context.setOffline(false);
  await page.locator('button[data-view="history"]').click();
  await page.locator('#btn-sync-now').click();
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('m3d_pos_pending_queue_v1')||'[]').length===0);
  assert.equal((await queue()).length,0);
  assert.deepEqual(pageErrors,[]);
  console.log('PASS: conferma sincronizzazione Demo, coda azzerata solo dopo registrazione');
  console.log('BROWSER E2E: 11 CONTROLLI SUPERATI');

  // Resoconto: nuovo contesto, credenziali fittizie, nessun accesso al foglio reale.
  const reportCtx=await browser.newContext({viewport:{width:320,height:740},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  try {
    const reportPage=await reportCtx.newPage();
    const errors=[];
    reportPage.on('pageerror',err=>errors.push(err.message));
    const fake={articleIncome:30,fishingIncome:0,totalIncome:30,historicalProfit:13.2,historicalMargin:.44,qty:5,lines:4,discount:1,registeredCost:1.8,placeCost:15,extraCost:0,prizeCost:0,expenses:15,missingTechnicalQty:3,uncoveredIncome:23,technicalCost:1.799894,technicalProfit:null,missingHistorical:0,zeroHistorical:3,missingPrize:0,invalid:0,unattributed:0,payments:[{label:'Contanti',amount:18},{label:'POS / Carta',amount:12}],products:[{code:'ART-013',name:'<img src=x onerror=alert(1)>',qty:2,income:7,unitCost:.899947,technicalCost:1.799894,margin:5.200106}]};
    let version=1,requests=0;
    await reportCtx.route('https://script.google.com/**',route=>{
      requests++;
      const action=new URL(route.request().url()).searchParams.get('action');
      const common={ok:true,schema:'inventia-pos-v2',marketReportVersion:version};
      const response=action==='ping'?common:{...common,action:'marketReport',timestamp:'2026-12-13T14:00:00Z',all:{...fake,totalIncome:50},markets:[{name:'Evento A',date:'2026-12-13',place:'Test',eventRows:1,report:fake}]};
      return route.fulfill({status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify(response)});
    });
    await reportPage.addInitScript(()=>{
      if(localStorage.getItem('report-test-initialized'))return;
      localStorage.setItem('report-test-initialized','1');
      localStorage.setItem('m3d_pos_settings_v1',JSON.stringify({apiUrl:'https://script.google.com/macros/s/FAKE_REPORT/exec',pin:'TEST',activeMarket:'Evento A'}));
      localStorage.setItem('m3d_pos_pending_queue_v1',JSON.stringify([{txId:'fake-report',market:'Evento A',qty:1,unitPrice:3,discount:0}]));
    });
    await reportPage.goto(base+'/resoconto.html');
    await reportPage.locator('#report-results').waitFor({state:'visible'});
    assert.match(await reportPage.locator('#report-kpis').textContent(),/30,00/);
    assert.match(await reportPage.locator('#report-kpis').textContent(),/13,20/);
    assert.match(await reportPage.locator('#report-queue').textContent(),/3,00/);
    assert.match(await reportPage.locator('#report-technical').textContent(),/N\/D/);
    assert.equal(await reportPage.locator('#report-products img').count(),0);
    await reportPage.locator('#market-report-select').selectOption('all');
    assert.match(await reportPage.locator('#report-kpis').textContent(),/50,00/);
    assert.equal(await reportPage.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+3),true);
    version=0;await reportPage.locator('#report-refresh').click();
    await reportPage.waitForFunction(()=>document.getElementById('report-status').textContent.includes('non ancora attivo'));
    assert.equal(await reportPage.locator('#report-results').isVisible(),false);
    version=1;await reportPage.locator('#report-refresh').click();
    await reportPage.locator('#report-results').waitFor({state:'visible'});
    await reportCtx.setOffline(true);
    await reportPage.waitForFunction(()=>document.getElementById('report-status').textContent.includes('Offline'));
    assert.equal(await reportPage.locator('#report-results').isVisible(),false);
    await reportCtx.setOffline(false);
    await reportPage.evaluate(()=>localStorage.setItem('m3d_pos_demo_mode_v1','1'));
    const beforeDemo=requests;
    await reportPage.locator('#report-refresh').click();
    await reportPage.waitForFunction(()=>document.getElementById('report-status').textContent.includes('Demo'));
    assert.equal(requests,beforeDemo,'Demo non deve inviare richieste reali');
    assert.deepEqual(errors,[]);
    console.log('PASS: resoconto mobile, filtri, coda separata, costi N/D, XSS, backend precedente, offline, Demo');
  } finally {await reportCtx.close();}
} finally {
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
