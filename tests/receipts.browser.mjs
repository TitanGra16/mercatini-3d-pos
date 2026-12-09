import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import assert from 'node:assert/strict';

const docRoot = resolve('docs');
const types = {'.html':'text/html;charset=utf-8','.css':'text/css;charset=utf-8',
  '.js':'text/javascript;charset=utf-8','.svg':'image/svg+xml','.json':'application/json'};
const server = createServer((req,res) => {
  const relative = decodeURIComponent(new URL(req.url,'http://localhost').pathname)
    .replace(/^\/+/,'') || 'index.html';
  const file = resolve(docRoot,relative);
  if (!file.startsWith(docRoot+sep) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404); res.end('Not found'); return;
  }
  res.writeHead(200,{'Content-Type':types[extname(file)] || 'application/octet-stream',
    'Cache-Control':'no-store'});
  createReadStream(file).pipe(res);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({headless:true});
const context = await browser.newContext({
  viewport:{width:390,height:844},isMobile:true,hasTouch:true,acceptDownloads:true
});
const page = await context.newPage();
const errors = [], external = [];
page.on('pageerror',error=>errors.push(error.message));
page.on('request',req=>{
  if (!req.url().startsWith(base) && !req.url().startsWith('data:')) external.push(req.url());
});
const normalize = text=>text.replace(/[\u00a0\u202f]/g,' ');

try {
  await page.goto(base+'/?demo=1',{waitUntil:'networkidle'});
  await page.locator('#catalog-list .catalog-item').first().waitFor({state:'visible'});
  assert.equal(await page.locator('#last-receipt-card').isVisible(),false);

  // Uno scontrino composto da due articoli (3 € + 3 €) e sconto complessivo 1 €.
  await page.locator('#catalog-list .catalog-item').first().click();
  await page.locator('#catalog-list .catalog-item').nth(1).click();
  assert.equal(await page.locator('#cart-count-pill').textContent(),'2 pezzi');
  await page.locator('#cart-more-options summary').click();
  await page.locator('#cart-discount').fill('1');
  await page.locator('#cart-cash-given').fill('10');
  await page.locator('#btn-cart-checkout').click();
  await page.locator('#checkout-dialog').waitFor({state:'visible'});
  await page.locator('#checkout-payment-primary button').first().click();

  await page.locator('#last-receipt-card').waitFor({state:'visible'});
  const receiptHref = await page.locator('#last-receipt-link').getAttribute('href');
  assert.match(receiptHref,/^\.\/ricevuta\.html\?id=tx_/);
  const receipts = await page.evaluate(()=>JSON.parse(localStorage.getItem('m3d_pos_receipts_v1')||'[]'));
  assert.equal(receipts.length,1);
  assert.equal(receipts[0].lines.length,2);
  assert.equal(receipts[0].totalCents,500);
  assert.equal(receipts[0].discountCents,100);
  assert.equal(receipts[0].changeCents,500);
  assert.equal(receipts[0].demo,true);
  assert.equal(receipts[0].lines.every(line=>line.confirmed),true);
  assert.doesNotMatch(JSON.stringify(receipts[0]),/pin|OPERATORE|internalCost/i);

  await page.locator('#last-receipt-link').click();
  await page.locator('#receipt-sheet').waitFor({state:'visible'});
  assert.equal(await page.locator('.not-fiscal').innerText(),'NON FISCALE');
  assert.equal(normalize(await page.locator('#subtotal').innerText()),'6,00 €');
  assert.equal(normalize(await page.locator('#discount').innerText()),'−1,00 €');
  assert.equal(normalize(await page.locator('#total').innerText()),'5,00 €');
  assert.equal(normalize(await page.locator('#cash-given').innerText()),'10,00 €');
  assert.equal(normalize(await page.locator('#change').innerText()),'5,00 €');
  assert.equal(await page.locator('#receipt-lines tr').count(),2);
  assert.equal(await page.locator('#demo-watermark').isVisible(),true);
  assert.match(await page.locator('footer').innerText(),/Non sostituisce/i);
  assert.equal(await page.locator('#print-button').isEnabled(),true);

  await page.locator('#paper-format').selectOption('58');
  assert.equal(await page.locator('#receipt-sheet').getAttribute('data-format'),'58');
  await page.locator('#paper-format').selectOption('a4');
  assert.equal(await page.locator('#receipt-sheet').getAttribute('data-format'),'a4');
  await page.evaluate(()=>{window.__printCalls=0;window.print=()=>{window.__printCalls++;};});
  await page.locator('#print-button').click();
  assert.equal(await page.evaluate(()=>window.__printCalls),1);
  await page.emulateMedia({media:'print'});
  assert.equal(await page.locator('.receipt-toolbar').evaluate(el=>getComputedStyle(el).display),'none');
  assert.notEqual(await page.locator('#receipt-sheet').evaluate(el=>getComputedStyle(el).display),'none');
  await page.emulateMedia({media:'screen'});

  await page.locator('.back-link').click();
  await page.locator('button[data-view="history"]').click();
  assert.equal(await page.locator('#receipt-history-list .receipt-history-item').count(),1);
  assert.equal(await page.locator('#receipt-history-list a').count(),1);
  assert.match(await page.locator('#receipt-history-list').innerText(),/Ristampa/);
  const queue = await page.evaluate(()=>JSON.parse(localStorage.getItem('m3d_pos_pending_queue_v1')||'[]'));
  assert.equal(queue.length,0,'La stampa non genera altre vendite');

  // Un annullamento reale del singolo articolo invalida il vecchio documento.
  await page.locator('#recent-sales-list .undo-btn').first().click();
  await page.locator('#receipt-history-list').getByText('Annullata: non ristampabile').waitFor({state:'visible'});
  assert.equal(await page.locator('#receipt-history-list a').count(),0);
  await page.goto(base+'/'+receiptHref.slice(2),{waitUntil:'networkidle'});
  assert.equal(await page.locator('#print-button').isDisabled(),true);
  assert.match(await page.locator('#receipt-message').innerText(),/non può essere ristampata/);

  assert.deepEqual(errors, [],'Errori JavaScript: '+errors.join('; '));
  assert.deepEqual(external, [],'Nessuna chiamata a sistemi esterni: '+external.join('; '));
  console.log('Ricevuta Inventía: totali, resto, formato, stampa, ristampa e annullamento OK.');
} finally {
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
