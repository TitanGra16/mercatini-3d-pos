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
  await page.locator('#add-extra').scrollIntoViewIfNeeded();
  const clickDebug = await page.locator('#add-extra').evaluate((el) => {
    const rect = el.getBoundingClientRect(), x=rect.x+rect.width/2, y=rect.y+rect.height/2;
    const target = document.elementFromPoint(x,y);
    return {rect:{x:rect.x,y:rect.y,w:rect.width,h:rect.height},scrollY:window.scrollY,
      viewportH:window.innerHeight,viewportW:window.innerWidth,docW:document.documentElement.scrollWidth,
      visualW:window.visualViewport?.width,visualH:window.visualViewport?.height,
      hit:target?.id || target?.className || target?.tagName};
  });
  console.log('PREVENTIVO-CLICK-DIAG', JSON.stringify(clickDebug));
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
  assert.equal(await page.locator('#client-name').inputValue(), 'Cliente di prova');
  assert.equal(normalizeSpace(await page.locator('#p-total').innerText()), '25,00 €');
  assert.equal(exceptions.length, 0, 'Errori JavaScript: ' + exceptions.join('; '));
  assert.deepEqual(externalRequests, [], 'Sono partite richieste esterne');
  console.log('Preventivi: stampa, totali, privacy e salvataggio bozza OK.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
