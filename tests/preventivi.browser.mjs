import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync, readFileSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import assert from 'node:assert/strict';

const docRoot = resolve('docs');
const types = {'.html':'text/html;charset=utf-8','.css':'text/css;charset=utf-8',
  '.js':'text/javascript;charset=utf-8','.svg':'image/svg+xml','.json':'application/json'};
const server = createServer((req, res) => {
  const relative = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html';
  const file = resolve(docRoot, relative);
  if (!file.startsWith(docRoot + sep) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404); res.end('Not found'); return;
  }
  res.writeHead(200, {'Content-Type':types[extname(file)] || 'application/octet-stream',
    'Cache-Control':'no-store'});
  createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({headless:true});
const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,
  hasTouch:true,acceptDownloads:true});
const page = await context.newPage();
const exceptions = [], externalRequests = [];
const normalizeSpace = (s) => s.replace(/[\u00a0\u202f]/g, ' ');
page.on('pageerror', err => exceptions.push(err.message));
page.on('request', req => {
  if (!req.url().startsWith(base) && !req.url().startsWith('data:')) externalRequests.push(req.url());
});
try {
  await page.goto(base + '/preventivi.html', {waitUntil:'networkidle'});
  assert.equal(await page.locator('#p-business-name').innerText(), 'Inventía');
  assert.equal(normalizeSpace(await page.locator('#p-total').innerText()), '0,00 €');

  // Nessuna stampa con dati incompleti.
  await page.evaluate(() => { window.__printCalls = 0; window.print = () => { window.__printCalls++; }; });
  await page.locator('#print-quote').click();
  assert.equal(await page.evaluate(() => window.__printCalls), 0);
  assert.match(await page.locator('#status-message').innerText(), /numero del preventivo/);

  await page.locator('#quote-number').fill('P-001');
  await page.locator('#client-name').fill('Cliente di prova');
  const first = page.locator('#lines-editor tr').first();
  await first.locator('[data-key="name"]').fill('Decorazione personalizzata');
  await first.locator('[data-key="qty"]').fill('2');
  await first.locator('[data-key="internalCost"]').fill('4');
  await first.locator('[data-key="salePrice"]').fill('10');
  const mobileViewport = await page.evaluate(() => ({
    width:window.innerWidth,
    height:window.innerHeight,
    docWidth:document.documentElement.scrollWidth
  }));
  assert.ok(mobileViewport.width <= 430 && mobileViewport.docWidth <= 430,
    'La pagina preventivi non deve allargare lo schermo: ' + JSON.stringify(mobileViewport));
  await page.locator('#add-extra').scrollIntoViewIfNeeded();
  await page.locator('#add-extra').click();
  const extra = page.locator('#lines-editor tr').last();
  await extra.locator('[data-key="name"]').fill('Pacchetto regalo');
  await extra.locator('[data-key="internalCost"]').fill('1');
  await extra.locator('[data-key="salePrice"]').fill('3');
  await page.locator('#shipping-fee').fill('4');
  await page.locator('#global-discount').fill('2');
  assert.equal(normalizeSpace(await page.locator('#p-subtotal').innerText()), '23,00 €');
  assert.equal(normalizeSpace(await page.locator('#p-total').innerText()), '25,00 €');
  assert.match(await page.locator('#p-lines').innerText(), /Pacchetto regalo/);
  assert.equal(normalizeSpace(await page.locator('#internal-cost').innerText()), '9,00 €');
  assert.equal(normalizeSpace(await page.locator('#internal-margin').innerText()), '12,00 €');
  assert.doesNotMatch(normalizeSpace(await page.locator('#quote-preview').innerText()), /Costo interno|Margine stimato|9,00 €/);

  await page.locator('#print-quote').click();
  assert.equal(await page.evaluate(() => window.__printCalls), 1);

  // L'output PDF nasconde tutti i campi interni, mantenendo la stampa A4.
  await page.emulateMedia({media:'print'});
  assert.equal(await page.locator('.editor').evaluate(el => getComputedStyle(el).display), 'none');
  assert.notEqual(await page.locator('#quote-preview').evaluate(el => getComputedStyle(el).display), 'none');
  await page.emulateMedia({media:'screen'});

  // Il file JSON con i contatti è scaricato localmente, mai inviato a un server.
  const downloadWait = page.waitForEvent('download');
  await page.locator('#export-quote').click();
  const download = await downloadWait;
  const draft = JSON.parse(readFileSync(await download.path(), 'utf8'));
  assert.equal(draft.format, 'inventia-preventivo-v1');
  assert.equal(draft.fields['client-name'], 'Cliente di prova');
  assert.equal(draft.lines.length, 2);
  assert.equal(draft.lines[1].type, 'Pacchetto regalo');
  await page.evaluate(() => {window.confirm = () => true;});
  await page.locator('#new-quote').click();
  assert.equal(await page.locator('#client-name').inputValue(), '');
  await page.locator('#import-quote').setInputFiles({
    name:'bozza.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(draft))
  });
  await page.waitForFunction(() => document.getElementById('client-name').value === 'Cliente di prova');
  assert.equal(await page.locator('#client-name').inputValue(), 'Cliente di prova');
  assert.equal(normalizeSpace(await page.locator('#p-total').innerText()), '25,00 €');
  // Da un preventivo già caricato: pagamento INTERO, nessun acconto,
  // copia fedele di articoli/extra/prezzi nella ricevuta di cortesia.
  await page.locator('#open-quote-receipt').click();
  await page.locator('#quote-receipt-panel').waitFor({state:'visible'});
  assert.equal(normalizeSpace(await page.locator('#quote-receipt-order-total').innerText()), '25,00 €');
  assert.equal(await page.locator('#quote-receipt-paid').count(),0);
  await page.locator('#create-quote-receipt').click();
  assert.match(await page.locator('#status-message').innerText(),/Conferma/);
  await page.locator('#quote-receipt-cash').fill('30');
  await page.locator('#quote-receipt-confirmed').check();
  await page.locator('#create-quote-receipt').click();
  await page.waitForURL(/ricevuta\.html\?id=quote_/);
  await page.locator('#receipt-sheet').waitFor({state:'visible'});
  assert.equal(normalizeSpace(await page.locator('#total').innerText()),'25,00 €');
  assert.equal(normalizeSpace(await page.locator('#change').innerText()),'5,00 €');
  assert.equal(await page.locator('#source-quote-number').innerText(),'P-001');
  assert.equal(await page.locator('#quote-client-name').innerText(),'Cliente di prova');
  assert.match(await page.locator('#receipt-lines').innerText(),/Pacchetto regalo/);
  assert.match(await page.locator('#receipt-status').innerText(),/manualmente/);
  assert.doesNotMatch(await page.locator('#receipt-sheet').innerText(),/Costo interno|Margine stimato|9,00 €/);
  assert.equal(await page.locator('#manual-balance-wrap').count(),0);
  const quoteReceipts = await page.evaluate(() => JSON.parse(localStorage.getItem('m3d_pos_receipts_v1')||'[]'));
  assert.equal(quoteReceipts.length,1);
  assert.equal(quoteReceipts[0].paidCents,quoteReceipts[0].totalCents);
  assert.equal(quoteReceipts[0].remainingCents,0);
  assert.equal(quoteReceipts[0].lines.length,3);
  assert.ok(!JSON.stringify(quoteReceipts[0]).includes('internalCost'));
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('m3d_pos_pending_queue_v1')||'[]').length),0);
  const originalId = quoteReceipts[0].id;

  // Una nuova richiesta con lo stesso preventivo ristampa la ricevuta esistente.
  await page.goto(base+'/preventivi.html',{waitUntil:'networkidle'});
  await page.locator('#import-quote').setInputFiles({
    name:'bozza.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(draft))
  });
  await page.waitForFunction(() => document.getElementById('client-name').value === 'Cliente di prova');
  await page.locator('#open-quote-receipt').click();
  await page.locator('#quote-receipt-confirmed').check();
  await page.locator('#create-quote-receipt').click();
  await page.waitForURL(/ricevuta\.html\?id=quote_/);
  const receiptsAgain = await page.evaluate(() => JSON.parse(localStorage.getItem('m3d_pos_receipts_v1')||'[]'));
  assert.equal(receiptsAgain.length,1);
  assert.equal(receiptsAgain[0].id,originalId);

  assert.equal(exceptions.length, 0, 'Errori JavaScript: ' + exceptions.join('; '));
  assert.deepEqual(externalRequests, [], 'Sono partite richieste esterne');
  console.log('Preventivi: stampa, totali, privacy e salvataggio bozza OK.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
