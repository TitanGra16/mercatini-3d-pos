/**
 * Controller principale della PWA Mercatini 3D POS.
 * Costruzione DOM 100% sicura (solo createElement + textContent, zero innerHTML).
 */
import {
  createStore,
  extractProductCode,
  computeSaleTotal,
  computeCartTotals,
  encodeTeamPairingPayload,
  getMaxPurchasableQty,
  todayIsoLocal
} from './store.js';
import { createApiClient, isValidAppsScriptUrl } from './api.js';
import { DEMO_DATASET } from './demo-data.js';
import { buildQrSvg } from './labels.js';
import { saveQueueBackup, readQueueBackup } from './offline-vault.js';
import { buildReceipt, saveReceipt, readReceipts, receiptStatus, confirmReceiptLines, voidReceiptLines, clearDemoReceipts } from './receipts.js';

const DEMO_FLAG_KEY = 'm3d_pos_demo_mode_v1';
const DEMO_BACKUP_KEY = 'm3d_pos_demo_previous_state_v1';
const AUTO_REFRESH_INTERVAL_MS = 45000;
const RESUME_REFRESH_MIN_AGE_MS = 20000;
const TEAM_QR_TTL_SEC = 60;

const store = createStore();
const api = createApiClient();

const uiState = {
  activeView: 'pos',
  selectedCode: null,
  qty: 1,
  unitPrice: null,
  discount: 0,
  cashGiven: '',
  selectedCategory: 'Tutti',
  searchQuery: '',
  isSyncing: false,
  isRecording: false,
  undoInFlightTxId: null,
  rejectedQueueHold: false,
  isBackgroundRefreshing: false,
  lastCatalogCheckAt: 0,
  teamQrTimerId: null,
  lastBurstCode: null,
  burstHudTimerId: null,
  burstFlashTimerId: null,
  scannerController: null,
  demoMode: false,
  demoScanIndex: 0,
  checkoutMode: null,
  lastOfflineBackupOk: null,
  lastReceiptId: null
};

/* ============================================================================
 * HELPER DOM SICURI (ZERO innerHTML)
 * ============================================================================ */

function $(id) {
  return document.getElementById(id);
}

function clearNode(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === null || val === false) continue;
    if (key === 'className') node.className = val;
    else if (key === 'text') node.textContent = String(val);
    else if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (key.startsWith('data-')) {
      node.setAttribute(key, String(val));
    } else {
      node.setAttribute(key, val === true ? '' : String(val));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function formatEur(val) {
  if (val === null || val === undefined || isNaN(Number(val))) return 'Prezzo n/d';
  return Number(val).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
}

function formatDateIt(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(isoDate || '');
}

/* Ricevute locali di cortesia: si creano solo DOPO che la vendita è stata incassata.
 * Lo storico delle ricevute non è sincronizzato tra telefoni, non contiene dati cliente
 * e non è un sostituto del Registro Vendite / della documentazione fiscale.
 */
function receiptHref(id) {
  return './ricevuta.html?id=' + encodeURIComponent(id);
}

function renderLastReceiptAction() {
  const panel = $('last-receipt-card');
  if (!panel) return;
  // Solo la vendita appena incassata in questa sessione viene proposta qui.
  // Le ricevute più vecchie restano disponibili nello Storico, senza ambiguità.
  const receipt = uiState.lastReceiptId
    ? readReceipts(localStorage).find(item => item.id === uiState.lastReceiptId &&
        item.demo === uiState.demoMode &&
        !['annullata', 'non_verificabile'].includes(receiptStatus(item)))
    : null;
  panel.classList.toggle('hidden', !receipt);
  if (!receipt) return;
  $('last-receipt-link').href = receiptHref(receipt.id);
  $('last-receipt-title').textContent = receipt.reference + ' · ' + formatEur(receipt.totalCents / 100);
  const state = receiptStatus(receipt);
  $('last-receipt-subtitle').textContent = state === 'in_attesa' || state === 'demo_offline'
    ? 'Incasso salvato sul telefono · in attesa di sincronizzazione.'
    : (receipt.demo ? 'Simulazione DEMO' : 'Vendita registrata nel gestionale.');
}

function rememberReceipt(entries, { cashReceived = null } = {}) {
  try {
    const snapshot = buildReceipt(entries, { demo: uiState.demoMode, cashReceived });
    saveReceipt(localStorage, snapshot);
    uiState.lastReceiptId = snapshot.id;
    renderLastReceiptAction();
    return true;
  } catch (error) {
    // Non offrire la ricevuta PRECEDENTE se è fallito il salvataggio attuale.
    uiState.lastReceiptId = null;
    renderLastReceiptAction();
    // L'errore di stampa non può mai ripetere una vendita già incassata.
    showToast('Vendita incassata, ma copia per la ricevuta non salvata: ' +
      (error.message || 'archivio locale non disponibile'), 'error');
    return false;
  }
}

function updateReceiptRecords(action, txIds) {
  try {
    action(localStorage, txIds);
    renderLastReceiptAction();
  } catch (_) {
    showToast('Ricevuta locale non aggiornata: verifica la vendita prima di ristampare.', 'error');
  }
}

let toastTimer = null;
function showToast(message, type = 'default') {
  const node = $('toast');
  node.textContent = message;
  node.className = 'toast is-visible' + (type !== 'default' ? ` is-${type}` : '');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.classList.remove('is-visible');
  }, 3000);
}

function triggerFeedback(kind = 'ok') {
  const settings = store.getSettings();
  if (settings.vibrateEnabled && typeof navigator.vibrate === 'function') {
    navigator.vibrate(kind === 'ok' ? 60 : [80, 40, 80]);
  }
  if (!settings.soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = kind === 'ok' ? 880 : 320;
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.15);
  } catch (_) {
    // Audio bloccato o non supportato
  }
}

/* ============================================================================
 * NAVIGAZIONE & STATO RETE
 * ============================================================================ */

function switchView(viewName) {
  uiState.activeView = viewName;
  for (const name of ['pos', 'history', 'settings']) {
    const section = $(`view-${name}`);
    if (section) section.classList.toggle('hidden', name !== viewName);
  }
  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-view') === viewName);
  });
  if (viewName !== 'pos' && uiState.scannerController) {
    uiState.scannerController.stop().catch(() => {});
  }
  if (viewName !== 'settings') {
    hideTeamQr();
  }
  renderFloatingCartBar();
  if (viewName === 'history') renderHistory();
  if (viewName === 'settings') renderSettings();
}

function renderAutoSyncIndicator() {
  const pill = $('catalog-sync-pill');
  if (!pill) return;
  const settings = store.getSettings();
  const configured = isValidAppsScriptUrl(settings.apiUrl) && Boolean(settings.pin);

  if (uiState.demoMode || !configured || !settings.autoRefreshEnabled) {
    pill.classList.add('hidden');
    pill.classList.remove('is-refreshing');
    return;
  }

  pill.classList.remove('hidden');
  pill.classList.toggle('is-refreshing', uiState.isBackgroundRefreshing);
  if (uiState.isBackgroundRefreshing) {
    pill.textContent = 'Sync...';
    return;
  }

  const lastIso = store.getCatalogState().lastSync;
  if (lastIso) {
    const d = new Date(lastIso);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    pill.textContent = `Live ${hh}:${mm}`;
  } else {
    pill.textContent = 'Live 45s';
  }
}

function renderNetworkStatus() {
  const online = navigator.onLine;
  const pill = $('network-pill');
  const label = $('network-label');
  pill.classList.toggle('is-online', online);
  pill.classList.toggle('is-offline', !online);
  label.textContent = online ? 'Online' : 'Offline';
}

function renderPendingBadges() {
  const summary = store.getPendingSummary();
  const count = summary.sales;
  $('pending-count-header').textContent = String(count);
  $('btn-sync-header').classList.toggle('hidden', count === 0);

  const navBadge = $('nav-pending-badge');
  navBadge.textContent = String(count);
  navBadge.classList.toggle('hidden', count === 0);

  const banner = $('offline-queue-banner');
  if (banner) {
    banner.classList.toggle('hidden', uiState.demoMode || count === 0);
    banner.classList.toggle('has-errors', summary.errors > 0);
    $('offline-queue-banner-text').textContent = summary.errors
      ? `${summary.sales} righe da verificare · ${formatEur(summary.total)} ancora in coda`
      : `${summary.sales} vendite · ${formatEur(summary.total)} da sincronizzare su questo telefono`;
  }
}

async function saveOfflineRecoveryCopy() {
  const result = await saveQueueBackup(store.getPendingQueue());
  uiState.lastOfflineBackupOk = result;
  return result;
}

function exportPendingSales() {
  const queue = store.getPendingQueue();
  if (!queue.length) {
    showToast('Nessuna vendita offline da esportare.');
    return;
  }
  // Nessuna credenziale, PIN o URL della webapp nel file di emergenza.
  const content = JSON.stringify({
    format:'inventia-pending-sales-v1',exportedAt:new Date().toISOString(),
    summary:store.getPendingSummary(),sales:queue
  },null,2);
  const blob = new Blob([content],{type:'application/json;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  const anchor=document.createElement('a');
  anchor.href=url;
  anchor.download='inventia-coda-offline-'+todayIsoLocal()+'.json';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
  showToast('Copia delle vendite creata. Conservala in modo sicuro.', 'success');
}

async function importPendingSalesFile(file) {
  if (!file) return;
  if (uiState.demoMode) {
    showToast('Esci dalla Demo prima di importare vendite reali.', 'error');
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    showToast('File troppo grande: verifica che sia un backup Inventía.', 'error');
    return;
  }
  try {
    const data=JSON.parse(await file.text());
    if (!data || data.format!=='inventia-pending-sales-v1' ||
        !Array.isArray(data.sales)) {
      throw new Error('Il file non è un backup di vendite Inventía riconosciuto.');
    }
    const s=store.getSettings();
    if (!isValidAppsScriptUrl(s.apiUrl) || !s.pin) {
      throw new Error('Configura prima il collegamento al gestionale corretto.');
    }
    if (!window.confirm(
      'Importare '+data.sales.length+' righe già incassate dal backup?\n'+
      'Verifica che il telefono sia collegato al medesimo Google Sheet.\n'+
      'Gli ID originali saranno conservati per evitare duplicati.'
    )) return;
    const count=store.restorePendingSnapshot(data.sales);
    await saveOfflineRecoveryCopy();
    renderPendingBadges();
    renderCatalog();
    renderHistory();
    showToast(count
      ? 'Importate '+count+' vendite in coda. Controlla e sincronizza.'
      : 'Tutte le vendite erano già presenti nella coda.',
      count ? 'success':'default');
  }catch(error){
    showToast('Importazione non riuscita: '+(error.message||String(error)),'error');
  }
}

async function recoverPendingSales() {
  if (uiState.demoMode) {
    showToast('Esci dalla Demo per ripristinare vendite reali.', 'error');
    return;
  }
  const snapshot=await readQueueBackup();
  if (!snapshot || !Array.isArray(snapshot.items) || snapshot.items.length===0) {
    showToast('Nessuna copia di emergenza trovata su questo telefono.', 'error');
    return;
  }
  if (!window.confirm(
    `La copia contiene ${snapshot.items.length} vendite del ${new Date(snapshot.savedAt).toLocaleString('it-IT')}.\n`+
    'Ripristinare solo le vendite mancanti? Quelle già confermate saranno ignorate dal server grazie al loro ID.'
  )) return;
  try {
    const n=store.restorePendingSnapshot(snapshot.items);
    await saveOfflineRecoveryCopy();
    renderPendingBadges();
    renderCatalog();
    renderHistory();
    showToast(n ? `Ripristinate ${n} vendite: sincronizzale e verifica.`
      : 'Tutte le vendite del backup erano già nella coda.');
  } catch (error) {
    showToast('Ripristino non riuscito: '+error.message,'error');
  }
}

/* ============================================================================
 * RENDERING MERCATINI, CATALOGO E SCHEDA VENDITA
 * ============================================================================ */

function stockPillClass(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'disponibile') return 'ok';
  if (s === 'ristampare') return 'warn';
  if (s === 'esaurito') return 'danger';
  return 'neutral';
}

function stockPillLabel(product) {
  if (product.remaining === null || product.remaining === undefined) {
    return product.stockStatus || 'Da inserire';
  }
  const tags = [];
  if (product.cartQty) tags.push(`${product.cartQty} carrello`);
  if (product.pendingQty) tags.push(`${product.pendingQty} in coda`);
  const suffix = tags.length > 0 ? ` (${tags.join(', ')})` : '';
  return `Rim: ${product.remaining}${suffix}`;
}

function renderHeaderAndMarkets() {
  const settings = store.getSettings();
  const { markets } = store.getCatalogState();
  const select = $('market-select');

  clearNode(select);
  select.appendChild(el('option', { value: '', text: 'Seleziona mercatino del giorno...' }));

  const names = new Set();
  for (const m of markets) {
    names.add(m.name);
    const label = m.date ? `${m.name} (${formatDateIt(m.date)})` : m.name;
    select.appendChild(el('option', { value: m.name, text: label }));
  }
  if (settings.activeMarket && !names.has(settings.activeMarket)) {
    select.appendChild(el('option', { value: settings.activeMarket, text: settings.activeMarket }));
  }

  select.value = settings.activeMarket || '';
  const headerParts = [];
  if (settings.activeMarket) headerParts.push(settings.activeMarket);
  if (settings.operatorName) headerParts.push(`Op: ${settings.operatorName}`);
  $('header-market').textContent = headerParts.length > 0
    ? headerParts.join(' · ')
    : "L'arte di creare emozioni";

  const configured = isValidAppsScriptUrl(settings.apiUrl) && Boolean(settings.pin);
  const missingMarket = (configured || uiState.demoMode) && !settings.activeMarket;

  select.classList.toggle('is-missing', missingMarket);
  const marketWarn = $('no-market-warning');
  if (marketWarn) {
    marketWarn.classList.toggle('hidden', !missingMarket);
  }

  $('demo-banner').classList.toggle('hidden', !uiState.demoMode);
  $('setup-banner').classList.toggle('hidden', configured || uiState.demoMode);
  renderAutoSyncIndicator();
}

function ensureMarketSelected() {
  const activeMarket = String(store.getSettings().activeMarket || '').trim();
  if (activeMarket) return true;

  renderHeaderAndMarkets();
  triggerFeedback('error');
  showToast('Seleziona prima il mercatino di oggi in alto!', 'error');

  const select = $('market-select');
  if (select) {
    if (typeof select.scrollIntoView === 'function') {
      select.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    select.classList.remove('is-shaking');
    // Forza reflow per riavviare l'animazione se premuto più volte
    void select.offsetWidth;
    select.classList.add('is-shaking');
    setTimeout(() => select.classList.remove('is-shaking'), 460);
    select.focus();
  }
  return false;
}

function renderCatalog() {
  const products = store.getProductsWithOptimisticStock();
  $('catalog-count').textContent = products.length === 1
    ? '1 articolo'
    : `${products.length} articoli`;

  // Categorie
  const categories = ['Tutti', ...new Set(products.map((p) => p.category).filter(Boolean))];
  const strip = $('category-strip');
  clearNode(strip);
  for (const cat of categories) {
    strip.appendChild(
      el('button', {
        type: 'button',
        className: 'chip' + (uiState.selectedCategory === cat ? ' is-active' : ''),
        'aria-pressed': uiState.selectedCategory === cat ? 'true' : 'false',
        text: cat,
        onClick: () => {
          uiState.selectedCategory = cat;
          renderCatalog();
        }
      })
    );
  }

  const query = uiState.searchQuery.trim().toLowerCase();
  const filtered = products.filter((p) => {
    if (uiState.selectedCategory !== 'Tutti' && p.category !== uiState.selectedCategory) {
      return false;
    }
    if (!query) return true;
    return (
      String(p.code).toLowerCase().includes(query) ||
      String(p.name).toLowerCase().includes(query) ||
      String(p.variant || '').toLowerCase().includes(query)
    );
  });

  const list = $('catalog-list');
  clearNode(list);

  if (filtered.length === 0) {
    list.appendChild(
      el('div', {
        className: 'empty-state',
        text: products.length === 0
          ? 'Nessun articolo in cache. Configura la connessione o avvia la Demo.'
          : 'Nessun articolo corrisponde ai filtri selezionati.'
      })
    );
    return;
  }

  for (const product of filtered) {
    const subParts = [product.category, product.variant].filter(Boolean);

    const isExhausted = getMaxPurchasableQty(product) === 0 ||
      product.remaining === null || product.remaining === undefined;

    const itemBtn = el(
      'button',
      {
        type: 'button',
        className:
          'catalog-item' +
          (uiState.selectedCode === product.code ? ' is-selected' : '') +
          (isExhausted ? ' is-exhausted' : ''),
        onClick: () => handleBurstScanToCart(product.code)
      },
      el(
        'div',
        { className: 'catalog-item-main' },
        el(
          'div',
          { className: 'catalog-item-top' },
          el('span', { className: 'catalog-item-code', text: product.code }),
          el('span', { className: 'catalog-item-title', text: product.name || product.code })
        ),
        el('div', { className: 'catalog-item-sub', text: subParts.join(' · ') || 'Articolo catalogo' })
      ),
      el(
        'div',
        { className: 'catalog-item-right' },
        el('span', { className: 'price-tag', text: formatEur(product.price) }),
        el('span', {
          className: `stock-pill ${stockPillClass(product.stockStatus)}`,
          text: stockPillLabel(product)
        })
      )
    );
    list.appendChild(itemBtn);
  }
}

function renderScanModeUi() {
  // Un solo percorso per tutti gli articoli: scansione/tocco = +1 nello scontrino.
  const burst = true;

  const cameraRunning = Boolean(
    uiState.scannerController &&
    typeof uiState.scannerController.isRunning === 'function' &&
    uiState.scannerController.isRunning()
  );

  const btnLabel = $('scanner-btn-label');
  if (btnLabel && !cameraRunning) {
    btnLabel.textContent = 'Scansiona QR e aggiungi +1';
  }

  const hint = $('scanner-status-text');
  if (hint && !cameraRunning) {
    hint.textContent = 'Ogni QR letto o prodotto toccato aggiunge 1 pezzo allo scontrino.';
  }

  const quickBar = $('burst-quick-bar');
  const repeatBtn = $('btn-burst-repeat');
  const checkoutBtn = $('btn-burst-checkout');
  if (!quickBar || !repeatBtn || !checkoutBtn) return;

  const cart = store.getCart();
  const summary = computeCartTotals(cart);
  const lastCode = uiState.lastBurstCode;
  const lastProd = lastCode ? store.findProductByCode(lastCode) : null;
  const showRepeat = burst && Boolean(lastProd);
  const showCheckout = burst && cart.items.length > 0;

  quickBar.classList.toggle('hidden', !showRepeat && !showCheckout);

  repeatBtn.classList.toggle('hidden', !showRepeat);
  if (showRepeat) {
    const canAddMore = getMaxPurchasableQty(lastProd) > 0;
    repeatBtn.disabled = !canAddMore;
    repeatBtn.textContent = `+1 ${lastProd.code}`;
    repeatBtn.title = `Aggiungi un altro ${lastProd.name}`;
  }

  checkoutBtn.classList.toggle('hidden', !showCheckout);
  if (showCheckout) {
    const piecesLabel = summary.itemsCount === 1 ? '1 pezzo' : `${summary.itemsCount} pezzi`;
    const pricePart = summary.grandTotal !== null ? ` · ${formatEur(summary.grandTotal)}` : '';
    checkoutBtn.textContent = `Apri scontrino (${piecesLabel}${pricePart})`;
  }
}

function flashScannerHud(message, kind = 'ok') {
  const hud = $('scanner-burst-hud');
  const box = $('scanner-box');
  if (hud) {
    hud.textContent = message;
    hud.classList.toggle('is-error', kind === 'error');
    hud.classList.remove('hidden');
    if (uiState.burstHudTimerId) clearTimeout(uiState.burstHudTimerId);
    uiState.burstHudTimerId = setTimeout(() => {
      hud.classList.add('hidden');
    }, 3200);
  }
  if (box && !box.classList.contains('is-collapsed')) {
    box.classList.remove('is-flash-ok', 'is-flash-err');
    void box.offsetWidth;
    box.classList.add(kind === 'error' ? 'is-flash-err' : 'is-flash-ok');
    if (uiState.burstFlashTimerId) clearTimeout(uiState.burstFlashTimerId);
    uiState.burstFlashTimerId = setTimeout(() => {
      box.classList.remove('is-flash-ok', 'is-flash-err');
    }, 550);
  }
}

function handleBurstScanToCart(rawCode) {
  const code = extractProductCode(rawCode);
  if (!code) {
    triggerFeedback('error');
    flashScannerHud('Codice QR non riconosciuto', 'error');
    showToast('Codice QR non riconosciuto.', 'error');
    return false;
  }

  const product = store.findProductByCode(code);
  if (!product) {
    triggerFeedback('error');
    flashScannerHud(`Non in catalogo: ${code}`, 'error');
    showToast(`Codice ${code} non trovato nel catalogo in cache.`, 'error');
    return false;
  }

  try {
    store.addToCart({
      code,
      productName: product.name,
      unitPrice: product.price,
      qty: 1,
      discount: 0,
      note: ''
    });
  } catch (err) {
    triggerFeedback('error');
    flashScannerHud(`Non disponibile: ${product.name}`, 'error');
    showToast(err.message || `Articolo ${code} esaurito.`, 'error');
    renderScanModeUi();
    return false;
  }

  uiState.lastBurstCode = code;
  if (uiState.selectedCode) {
    uiState.selectedCode = null;
    renderActiveSaleCard();
  }
  renderCartCard();
  renderCatalog();
  renderScanModeUi();
  triggerFeedback('ok');

  const summary = computeCartTotals(store.getCart());
  const totalLabel = summary.grandTotal !== null ? formatEur(summary.grandTotal) : 'foglio';
  const msg = `+1 ${product.name} · Scontrino: ${summary.itemsCount} (${totalLabel})`;
  flashScannerHud(msg, 'ok');
  showToast(msg, 'success');
  return true;
}

async function jumpToCartCheckout() {
  if (uiState.scannerController && uiState.scannerController.isRunning()) {
    await uiState.scannerController.stop().catch(() => {});
  }
  renderScanModeUi();
  const cartCard = $('cart-card');
  if (cartCard && !cartCard.classList.contains('hidden') && typeof cartCard.scrollIntoView === 'function') {
    cartCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function selectProduct(rawCode) {
  const code = extractProductCode(rawCode);
  if (!code) {
    showToast('Codice QR non riconosciuto.', 'error');
    triggerFeedback('error');
    return;
  }

  const product = store.findProductByCode(code);
  const maxQty = getMaxPurchasableQty(product);

  uiState.selectedCode = code;
  const stockCounted = product && product.remaining !== null && product.remaining !== undefined;
  uiState.qty = !stockCounted || maxQty === 0 ? 0 : 1;
  uiState.unitPrice = product && product.price !== null && product.price !== undefined ? Number(product.price) : null;
  uiState.discount = 0;
  $('sale-discount').value = '0';
  $('sale-note').value = '';

  if (!product) {
    showToast(`Codice ${code} non trovato nel catalogo in cache.`, 'error');
    triggerFeedback('error');
  } else if (product.remaining === null || product.remaining === undefined) {
    showToast('Conta prima le scorte di ' + code + ' nel Magazzino.', 'error');
    triggerFeedback('error');
  } else if (maxQty === 0) {
    showToast(`Articolo ${code} esaurito (0 pezzi disponibili).`, 'error');
    triggerFeedback('error');
  } else {
    triggerFeedback('ok');
  }

  renderActiveSaleCard();
  renderCatalog();

  const card = $('active-sale-card');
  if (card && typeof card.scrollIntoView === 'function') {
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function paymentButtonClass(label) {
  const lower = String(label || '').toLowerCase();
  if (lower.includes('contant')) return 'pay-cash';
  if (lower.includes('pos') || lower.includes('carta')) return 'pay-pos';
  if (lower.includes('satispay')) return 'pay-satispay';
  return 'pay-other';
}

function buildPaymentIconSvg(label) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const lower = String(label || '').toLowerCase();
  if (lower.includes('contant')) {
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', '2');
    rect.setAttribute('y', '6');
    rect.setAttribute('width', '20');
    rect.setAttribute('height', '12');
    rect.setAttribute('rx', '2');
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', '12');
    circle.setAttribute('cy', '12');
    circle.setAttribute('r', '2.5');
    svg.appendChild(rect);
    svg.appendChild(circle);
  } else if (lower.includes('pos') || lower.includes('carta')) {
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', '2');
    rect.setAttribute('y', '5');
    rect.setAttribute('width', '20');
    rect.setAttribute('height', '14');
    rect.setAttribute('rx', '2');
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', '2');
    line.setAttribute('y1', '10');
    line.setAttribute('x2', '22');
    line.setAttribute('y2', '10');
    svg.appendChild(rect);
    svg.appendChild(line);
  } else {
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', '6');
    rect.setAttribute('y', '2');
    rect.setAttribute('width', '12');
    rect.setAttribute('height', '20');
    rect.setAttribute('rx', '2.5');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'm9.5 12 1.8 1.8 3.4-3.6');
    svg.appendChild(rect);
    svg.appendChild(path);
  }
  return svg;
}

function renderActiveSaleCard() {
  const card = $('active-sale-card');
  if (!uiState.selectedCode) {
    card.classList.add('hidden');
    return;
  }

  const product = store.findProductByCode(uiState.selectedCode) || {
    code: uiState.selectedCode,
    name: 'Articolo non in catalogo',
    category: '',
    variant: '',
    price: null,
    remaining: null,
    stockStatus: 'Sconosciuto'
  };

  const maxQty = getMaxPurchasableQty(product);
  const hasStockCap = product.remaining !== null && product.remaining !== undefined;
  const stockNotCounted = !hasStockCap;
  const isExhausted = maxQty === 0;
  const cannotSell = isExhausted || stockNotCounted;
  uiState.qty = cannotSell ? 0 : Math.max(1, Math.min(uiState.qty, maxQty));

  card.classList.remove('hidden');
  $('sale-code').textContent = product.code;
  $('sale-name').textContent = product.name;
  $('sale-meta').textContent = [
    product.category,
    product.variant,
    product.price !== null ? `Listino ${formatEur(product.price)}` : 'Prezzo non impostato sul foglio'
  ].filter(Boolean).join(' · ');

  const pill = $('sale-stock-pill');
  pill.className = `stock-pill ${stockPillClass(product.stockStatus)}`;
  pill.textContent = stockPillLabel(product);

  const qtyLabel = $('qty-control-label');
  if (qtyLabel) {
    qtyLabel.textContent = hasStockCap ? `Quantità (max ${maxQty})` : 'Quantità';
  }
  $('sale-qty').textContent = String(uiState.qty);
  const priceField = $('sale-price');
  if (priceField && document.activeElement !== priceField) {
    priceField.value = uiState.unitPrice === null ? '' : String(uiState.unitPrice);
  }
  $('btn-qty-minus').disabled = cannotSell || uiState.qty <= 1;
  $('btn-qty-plus').disabled = cannotSell || uiState.qty >= maxQty;

  document.querySelectorAll('#discount-chips .chip').forEach((chip) => {
    chip.classList.toggle('is-active', Number(chip.getAttribute('data-discount')) === uiState.discount);
  });

  const total = computeSaleTotal(uiState.unitPrice, uiState.qty, uiState.discount);
  const priceReady = uiState.unitPrice !== null && Number.isFinite(uiState.unitPrice) &&
    uiState.unitPrice >= 0 && uiState.discount <= Math.round(uiState.unitPrice * uiState.qty * 100) / 100;
  $('sale-total').textContent = priceReady && total !== null ? formatEur(total) : 'Inserisci prezzo / controlla sconto';

  const cart = store.getCart();
  const cartSummary = computeCartTotals(cart);
  const hasCartItems = cart.items.length > 0;

  const addCartBtn = $('btn-add-to-cart');
  if (addCartBtn) {
    addCartBtn.disabled = uiState.isRecording || cannotSell;
    addCartBtn.classList.toggle('is-active-cart', hasCartItems);
  }
  const addCartLabel = $('add-to-cart-label');
  if (addCartLabel) {
    addCartLabel.textContent = hasCartItems
      ? `Aggiungi allo scontrino · ${cartSummary.itemsCount} pezzi`
      : 'Aggiungi allo scontrino';
  }

  const payLabel = $('pay-section-label');
  if (payLabel) {
    if (stockNotCounted) {
      payLabel.textContent = 'Conta prima i pezzi nel Magazzino';
    } else if (isExhausted) {
      payLabel.textContent = 'Articolo esaurito — 0 pezzi disponibili';
    } else if (hasCartItems) {
      payLabel.textContent = 'Questa vendita sarà separata dallo scontrino in corso.';
    } else {
      payLabel.textContent = 'Usa questa opzione solo se vendi un articolo senza carrello.';
    }
    payLabel.className = cannotSell ? 'pay-section-label is-exhausted' : 'pay-section-label';
  }

  const singleButton = $('btn-single-checkout');
  if (singleButton) {
    singleButton.disabled = uiState.isRecording || cannotSell || !priceReady;
  }
}

function renderPaymentButtons(primaryWrap, secondaryWrap, { disabled = false, onPay }) {
  if (!primaryWrap || !secondaryWrap) return;
  const { paymentMethods } = store.getCatalogState();
  clearNode(primaryWrap);
  clearNode(secondaryWrap);

  const primaryMethods = paymentMethods.slice(0, 3);
  const secondaryMethods = paymentMethods.slice(3);

  for (const method of primaryMethods) {
    primaryWrap.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: `pay-btn ${paymentButtonClass(method)}`,
          disabled,
          onClick: () => onPay(method)
        },
        buildPaymentIconSvg(method),
        el('span', { text: method })
      )
    );
  }

  secondaryWrap.classList.toggle('hidden', secondaryMethods.length === 0);
  for (const method of secondaryMethods) {
    secondaryWrap.appendChild(
      el('button', {
        type: 'button',
        className: 'pay-btn pay-other',
        disabled,
        text: method,
        onClick: () => onPay(method)
      })
    );
  }
}

function buildTrashCloseSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M18 6 6 18M6 6l12 12');
  svg.appendChild(p);
  return svg;
}

function renderCashChange(grandTotal) {
  const out = $('cart-change-output');
  if (!out) return;
  const raw = String(uiState.cashGiven || '').trim();
  if (!raw || grandTotal === null || grandTotal === undefined) {
    out.textContent = 'Resto: —';
    out.className = 'change-output';
    return;
  }
  const given = Number(raw);
  if (!isFinite(given) || given <= 0) {
    out.textContent = 'Resto: —';
    out.className = 'change-output';
    return;
  }
  const diff = Math.round((given - grandTotal) * 100) / 100;
  if (diff >= 0) {
    out.textContent = `Resto: ${formatEur(diff)}`;
    out.className = 'change-output is-ready';
  } else {
    out.textContent = `Mancano ${formatEur(Math.abs(diff))}`;
    out.className = 'change-output is-short';
  }
}

function renderFloatingCartBar() {
  const bar = $('floating-cart-bar');
  if (!bar) return;
  const cart = store.getCart();
  const visible = uiState.activeView === 'pos' && cart.items.length > 0;
  bar.classList.toggle('hidden', !visible);
  document.body.classList.toggle('has-floating-cart', visible);
  if (!visible) return;

  const summary = computeCartTotals(cart);
  const badge = $('floating-cart-badge');
  const totalEl = $('floating-cart-total');
  if (badge) badge.textContent = String(summary.itemsCount);
  if (totalEl) {
    totalEl.textContent = summary.grandTotal !== null ? formatEur(summary.grandTotal) : 'Prezzo da inserire';
  }
}

function renderCartCard() {
  const card = $('cart-card');
  if (!card) return;
  const cart = store.getCart();
  if (cart.items.length === 0) {
    card.classList.add('hidden');
    renderScanModeUi();
    renderFloatingCartBar();
    return;
  }

  card.classList.remove('hidden');
  renderFloatingCartBar();
  const summary = computeCartTotals(cart);
  $('cart-count-pill').textContent = summary.itemsCount === 1
    ? '1 pezzo'
    : `${summary.itemsCount} pezzi`;

  const list = $('cart-items-list');
  clearNode(list);

  for (const item of cart.items) {
    const liveProduct = store.findProductByCode(item.code);
    const availExtra = getMaxPurchasableQty(liveProduct);
    const lineNet = computeSaleTotal(item.unitPrice, item.qty, item.discount);

    const subDetails = [
      item.unitPrice !== null ? `${formatEur(item.unitPrice)} cad.` : 'Prezzo da inserire',
      item.discount > 0 ? `sconto −${formatEur(item.discount)}` : '',
      lineNet !== null ? `Tot: ${formatEur(lineNet)}` : '',
      item.note ? `“${item.note}”` : ''
    ].filter(Boolean).join(' · ');

    list.appendChild(
      el(
        'div',
        { className: 'cart-item' },
        el(
          'div',
          { className: 'cart-item-info' },
          el(
            'div',
            { className: 'cart-item-top' },
            el('span', { className: 'cart-item-code', text: item.code }),
            el('span', { className: 'cart-item-name', text: item.productName || item.code })
          ),
          el('div', { className: 'cart-item-sub', text: subDetails }),
          el('label', { className: 'cart-price-label' },
            'Prezzo unitario (€)',
            el('input', {
              type: 'number', min: '0', max: '10000', step: '0.01',
              inputmode: 'decimal', className: 'text-field cart-price-input',
              value: item.unitPrice === null || item.unitPrice === undefined ? '' : String(item.unitPrice),
              'aria-label': 'Prezzo unitario ' + item.code,
              onChange: (event) => handleCartPriceChange(item.id, event.target.value)
            })
          )
        ),
        el(
          'div',
          { className: 'cart-item-actions' },
          el(
            'div',
            { className: 'cart-mini-stepper' },
            el('button', {
              type: 'button',
              className: 'cart-step-btn',
              'aria-label': `Riduci quantità ${item.code}`,
              text: '−',
              onClick: () => handleCartQtyChange(item.id, item.qty - 1)
            }),
            el('span', { className: 'cart-step-val', text: String(item.qty) }),
            el('button', {
              type: 'button',
              className: 'cart-step-btn',
              'aria-label': `Aumenta quantità ${item.code}`,
              disabled: availExtra <= 0,
              text: '+',
              onClick: () => handleCartQtyChange(item.id, item.qty + 1)
            })
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'cart-remove-btn',
              title: 'Rimuovi dal carrello',
              'aria-label': `Rimuovi ${item.code} dal carrello`,
              onClick: () => handleRemoveCartItem(item.id)
            },
            buildTrashCloseSvg()
          )
        )
      )
    );
  }

  const discountInput = $('cart-discount');
  if (discountInput && document.activeElement !== discountInput) {
    discountInput.value = String(cart.cartDiscount || 0);
  }
  document.querySelectorAll('#cart-discount-chips .chip').forEach((chip) => {
    chip.classList.toggle(
      'is-active',
      Number(chip.getAttribute('data-cart-discount')) === Number(cart.cartDiscount || 0)
    );
  });

  const noteInput = $('cart-note');
  if (noteInput && document.activeElement !== noteInput) {
    noteInput.value = cart.cartNote || '';
  }

  const subHint = $('cart-subtotal-hint');
  if (subHint) {
    if (summary.extraDiscount > 0 && summary.grandTotal !== null) {
      subHint.textContent = `Subtotale ${formatEur(summary.linesSubtotal)} − Sconto ${formatEur(summary.extraDiscount)}`;
      subHint.classList.remove('hidden');
    } else {
      subHint.textContent = '';
      subHint.classList.add('hidden');
    }
  }

  $('cart-total').textContent = summary.grandTotal !== null
    ? formatEur(summary.grandTotal)
    : 'Prezzi da completare';

  const hasUnverifiedStock = cart.items.some((item) => {
    const product = store.findProductByCode(item.code);
    return !product || product.remaining === null || product.remaining === undefined;
  });
  const canCheckout = !uiState.isRecording &&
    summary.grandTotal !== null && !summary.hasUnknownPrice &&
    !hasUnverifiedStock && summary.itemsCount > 0;
  const checkoutButton = $('btn-cart-checkout');
  if (checkoutButton) checkoutButton.disabled = !canCheckout;
  const readyHint = $('cart-ready-hint');
  if (readyHint) {
    readyHint.textContent = hasUnverifiedStock
      ? 'Un articolo non ha una scorta verificata nel Magazzino: aggiorna il catalogo.'
      : canCheckout
        ? 'Controlla i prodotti, poi scegli il metodo di pagamento.'
        : 'Inserisci i prezzi mancanti oppure correggi lo sconto prima di continuare.';
  }
  renderCashChange(summary.grandTotal);
  renderScanModeUi();
}

/**
 * Passaggio unico di pagamento: niente cinque pulsanti diversi disseminati
 * tra scheda articolo e carrello. Conferma sempre mercatino e totale.
 */
function closeCheckoutDialog() {
  const dialog = $('checkout-dialog');
  if (!dialog) return;
  if (typeof dialog.close === 'function' && dialog.open) dialog.close();
  else dialog.classList.remove('is-open');
  uiState.checkoutMode = null;
}

function openCheckoutDialog(mode) {
  if (uiState.isRecording || uiState.isSyncing) {
    showToast('Una sincronizzazione è in corso: verifica prima il risultato.', 'error');
    return;
  }
  if (!ensureMarketSelected()) return;
  const validMode = mode === 'single' ? 'single' : 'cart';
  const dialog = $('checkout-dialog');
  if (!dialog) return;
  let amount, count;
  if (validMode === 'cart') {
    const cart = store.getCart();
    const summary = computeCartTotals(cart);
    const missingStock = cart.items.some((item) => {
      const prod = store.findProductByCode(item.code);
      return !prod || prod.remaining === null || prod.remaining === undefined;
    });
    if (!cart.items.length || missingStock || summary.grandTotal === null || summary.hasUnknownPrice) {
      showToast('Completa tutti i prezzi e controlla lo sconto.', 'error');
      renderCartCard();
      return;
    }
    amount = summary.grandTotal;
    count = summary.itemsCount;
  } else {
    const product = uiState.selectedCode && store.findProductByCode(uiState.selectedCode);
    const total = computeSaleTotal(uiState.unitPrice, uiState.qty, uiState.discount);
    if (!product || !Number.isInteger(uiState.qty) || uiState.qty <= 0 ||
        product.remaining === null || product.remaining === undefined ||
        total === null || uiState.discount > uiState.unitPrice * uiState.qty) {
      showToast('Verifica disponibilità, quantità, prezzo e sconto.', 'error');
      return;
    }
    amount = total;
    count = uiState.qty;
  }
  uiState.checkoutMode = validMode;
  $('checkout-title').textContent = validMode === 'cart' ? 'Paga lo scontrino' : 'Paga questo articolo';
  $('checkout-market').textContent = 'Mercatino: ' + store.getSettings().activeMarket;
  $('checkout-count').textContent = count + (count === 1 ? ' pezzo' : ' pezzi');
  $('checkout-total').textContent = formatEur(amount);
  renderPaymentButtons($('checkout-payment-primary'), $('checkout-payment-secondary'), {
    onPay: (method) => {
      if (!uiState.checkoutMode) return;
      const chosenMode = uiState.checkoutMode;
      closeCheckoutDialog();
      if (chosenMode === 'cart') void handleCheckoutCart(method);
      else void handleRecordSale(method);
    }
  });
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.classList.add('is-open');
}

/* ============================================================================
 * AZIONI VENDITA, CARRELLO, SINCRONIZZAZIONE E ANNULLAMENTO
 * ============================================================================ */

function enableDemoMode({ showFeedback = true } = {}) {
  // Mai azzerare coda o carrello reali entrando in Demo.
  const hasOpenRealWork = store.getPendingQueue().length > 0 ||
    store.getCart().items.length > 0;
  if (!uiState.demoMode && hasOpenRealWork) {
    showToast('Prima della Demo, sincronizza la coda e completa o svuota lo scontrino reale.', 'error');
    return false;
  }
  // Salva il catalogo e il mercatino reali per ripristinarli al termine della prova.
  // Non salva credenziali aggiuntive, che restano nelle Impostazioni del telefono.
  try {
    if (!uiState.demoMode) {
      localStorage.setItem(DEMO_BACKUP_KEY, JSON.stringify({
        catalog: store.getCatalogState(),
        activeMarket: store.getSettings().activeMarket
      }));
    }
    localStorage.setItem(DEMO_FLAG_KEY, '1');
  } catch (_) {
    showToast('Non posso salvare lo stato prima della Demo: operazione annullata.', 'error');
    return false;
  }
  uiState.demoMode = true;
  uiState.lastReceiptId = null;
  store.clearPendingQueue();
  store.clearCart();
  store.saveCatalogState({
    spreadsheetName: DEMO_DATASET.spreadsheetName,
    products: structuredClone(DEMO_DATASET.products),
    markets: structuredClone(DEMO_DATASET.markets),
    paymentMethods: [...DEMO_DATASET.paymentMethods],
    recentSales: structuredClone(DEMO_DATASET.recentSales)
  });
  store.saveSettings({ activeMarket: DEMO_DATASET.markets[0].name });
  renderPendingBadges();
  renderHeaderAndMarkets();
  renderCatalog();
  renderActiveSaleCard();
  renderCartCard();
  renderLastReceiptAction();
  if (uiState.activeView === 'history') renderHistory();
  if (showFeedback) {
    showToast('Modalità Demo attiva! Prova "Simula QR" o tocca un articolo.', 'success');
  }
  return true;
}

function exitDemoMode() {
  let previousState = null;
  try {
    const raw = localStorage.getItem(DEMO_BACKUP_KEY);
    if (raw) previousState = JSON.parse(raw);
    localStorage.removeItem(DEMO_FLAG_KEY);
    localStorage.removeItem(DEMO_BACKUP_KEY);
  } catch (_) {}
  uiState.demoMode = false;
  uiState.lastReceiptId = null;
  // Queste righe riguardano SOLO eventuali scontrini e code dimostrativi.
  store.clearPendingQueue();
  store.clearCart();
  try { clearDemoReceipts(localStorage); } catch (_) {}
  renderLastReceiptAction();
  if (previousState && previousState.catalog &&
      Array.isArray(previousState.catalog.products)) {
    store.saveCatalogState(previousState.catalog);
    store.saveSettings({ activeMarket: previousState.activeMarket || '' });
  } else {
    store.saveCatalogState({
      spreadsheetName: '',
      products: [],
      markets: [],
      recentSales: [],
      lastSync: null
    });
    store.saveSettings({ activeMarket: '' });
  }
  renderPendingBadges();
  renderHeaderAndMarkets();
  renderCatalog();
  renderActiveSaleCard();
  renderCartCard();
  const settings = store.getSettings();
  const configured = isValidAppsScriptUrl(settings.apiUrl) && Boolean(settings.pin);
  switchView(configured ? 'pos' : 'settings');
  if (configured && navigator.onLine) void refreshBootstrap({ showFeedback: false });
  showToast(configured
    ? 'Demo terminata: ripristinati catalogo e mercatino reali.'
    : 'Demo terminata: collega la Cassa al gestionale.', 'success');
}

function applyDemoSales(salesEntries) {
  const state = store.getCatalogState();
  const products = structuredClone(state.products);
  const recentSales = structuredClone(state.recentSales);
  let nextRow = recentSales.reduce((m, s) => Math.max(m, Number(s.row) || 5), 5) + 1;

  for (const entry of salesEntries) {
    const prod = products.find((p) => p.code === entry.code);
    if (prod && prod.remaining !== null && prod.remaining !== undefined) {
      if (entry.qty > Math.max(0, prod.remaining)) {
        continue;
      }
      prod.sold = (Number(prod.sold) || 0) + entry.qty;
      prod.remaining = Math.max(0, prod.remaining - entry.qty);
      if (prod.remaining <= 0) prod.stockStatus = 'Esaurito';
      else if (prod.minStock !== null && prod.remaining <= prod.minStock) prod.stockStatus = 'Ristampare';
      else prod.stockStatus = 'Disponibile';
    } else if (prod) {
      prod.sold = (Number(prod.sold) || 0) + entry.qty;
    }

    const unitPrice = entry.unitPrice;
    const total = computeSaleTotal(unitPrice, entry.qty, entry.discount) || 0;
    recentSales.unshift({
      row: nextRow++,
      date: entry.date,
      market: entry.market,
      code: entry.code,
      name: prod ? prod.name : entry.productName,
      category: prod ? prod.category : '',
      qty: entry.qty,
      unitPrice: unitPrice || 0,
      discount: entry.discount,
      total,
      payment: entry.payment,
      note: entry.note,
      txId: entry.txId
    });
  }

  store.saveCatalogState({
    products,
    recentSales: recentSales.slice(0, 20)
  });
  updateReceiptRecords(confirmReceiptLines, salesEntries.map(entry => entry.txId));
}

function handleAddToCart() {
  if (uiState.isRecording || !uiState.selectedCode) return;
  const product = store.findProductByCode(uiState.selectedCode);
  const addedQty = uiState.qty;
  const addedName = product ? product.name : uiState.selectedCode;

  try {
    store.addToCart({
      code: uiState.selectedCode,
      productName: addedName,
      unitPrice: uiState.unitPrice,
      qty: addedQty,
      discount: uiState.discount,
      note: $('sale-note').value
    });
  } catch (err) {
    showToast(err.message || 'Quantità non disponibile.', 'error');
    triggerFeedback('error');
    renderActiveSaleCard();
    return;
  }

  uiState.selectedCode = null;
  uiState.qty = 1;
  uiState.unitPrice = null;
  uiState.discount = 0;
  renderActiveSaleCard();
  renderCartCard();
  renderCatalog();
  triggerFeedback('ok');
  showToast(`Aggiunto: ${addedQty}× ${addedName}. Apri lo scontrino per incassare.`, 'success');
}

function handleCartPriceChange(itemId, rawPrice) {
  try {
    store.updateCartItemPrice(itemId, rawPrice);
  } catch (err) {
    showToast(err.message || 'Prezzo non valido.', 'error');
    triggerFeedback('error');
  }
  renderCartCard();
}

function handleCartQtyChange(itemId, nextQty) {
  try {
    store.updateCartItemQty(itemId, nextQty);
  } catch (err) {
    showToast(err.message || 'Disponibilità massima raggiunta.', 'error');
    triggerFeedback('error');
  }
  renderCartCard();
  renderActiveSaleCard();
  renderCatalog();
}

function handleRemoveCartItem(itemId) {
  store.removeCartItem(itemId);
  if (store.getCart().items.length === 0) {
    uiState.cashGiven = '';
    uiState.lastBurstCode = null;
    const cashInput = $('cart-cash-given');
    if (cashInput) cashInput.value = '';
  }
  renderCartCard();
  renderActiveSaleCard();
  renderCatalog();
}

function handleClearCart() {
  if (store.getCart().items.length > 0 &&
      !window.confirm('Vuoi svuotare lo scontrino? Gli articoli selezionati verranno rimossi.')) {
    return;
  }
  store.clearCart();
  uiState.cashGiven = '';
  uiState.lastBurstCode = null;
  const cashInput = $('cart-cash-given');
  if (cashInput) cashInput.value = '';
  renderCartCard();
  renderActiveSaleCard();
  renderCatalog();
  showToast('Carrello svuotato.');
}

async function handleCheckoutCart(paymentMethod) {
  if (uiState.isRecording) return;
  if (!ensureMarketSelected()) return;
  uiState.isRecording = true;

  const settings = store.getSettings();
  let entries;
  try {
    entries = store.checkoutCart({
      date: todayIsoLocal(),
      market: settings.activeMarket,
      payment: paymentMethod,
      cartDiscount: Number($('cart-discount').value) || 0,
      cartNote: $('cart-note').value
    });
  } catch (err) {
    uiState.isRecording = false;
    showToast(err.message || 'Impossibile chiudere il carrello.', 'error');
    triggerFeedback('error');
    renderCartCard();
    return;
  }

  // snapshot post-pagamento: include l'intero scontrino e lo sconto ripartito per riga.
  const paidCash = /contanti/i.test(paymentMethod) ? $('cart-cash-given')?.value : null;
  rememberReceipt(entries, { cashReceived: paidCash });

  const backupOk = uiState.demoMode ? true : await saveOfflineRecoveryCopy();
  uiState.isRecording = false;
  uiState.rejectedQueueHold = false; // Nuove vendite: riprova la coda, anche se c'erano errori.
  const totalPieces = entries.reduce((sum, e) => sum + (Number(e.qty) || 0), 0);
  uiState.cashGiven = '';
  uiState.lastBurstCode = null;
  const cashInput = $('cart-cash-given');
  if (cashInput) cashInput.value = '';

  renderCartCard();
  renderActiveSaleCard();
  renderCatalog();
  renderPendingBadges();
  triggerFeedback('ok');

  if (uiState.demoMode) {
    if (navigator.onLine) {
      applyDemoSales(entries);
      store.removePendingByTxIds(entries.map((e) => e.txId));
      renderPendingBadges();
      renderCatalog();
      showToast(`Demo: scontrino registrato (${totalPieces} pezzi · ${paymentMethod})`, 'success');
    } else {
      showToast(`Demo offline: scontrino (${totalPieces} pezzi) salvato in coda.`);
    }
    return;
  }

  const canSendNow = navigator.onLine && isValidAppsScriptUrl(settings.apiUrl) && Boolean(settings.pin);
  if (!canSendNow) {
    showToast(backupOk
      ? `Incasso salvato offline (${totalPieces} pezzi). Resta in coda finché non è sincronizzato.`
      : 'Incasso nella coda locale, ma copia aggiuntiva non disponibile: esporta la coda da Storico.',
      backupOk ? 'default':'error');
    return;
  }

  await syncPendingSales({
    silentSuccessLabel: `Scontrino registrato: ${totalPieces} pezzi (${paymentMethod})`,
    expectedBatchCount: entries.length
  });
}

async function handleRecordSale(paymentMethod) {
  if (uiState.isRecording || !uiState.selectedCode) return;
  if (!ensureMarketSelected()) return;
  uiState.isRecording = true;

  const settings = store.getSettings();
  const product = store.findProductByCode(uiState.selectedCode);
  let entry;
  try {
    entry = store.enqueueSale({
      date: todayIsoLocal(),
      market: settings.activeMarket,
      code: uiState.selectedCode,
      productName: product ? product.name : uiState.selectedCode,
      unitPrice: uiState.unitPrice,
      qty: uiState.qty,
      discount: uiState.discount,
      payment: paymentMethod,
      note: $('sale-note').value
    });
  } catch (err) {
    uiState.isRecording = false;
    showToast(err.message || 'Quantità non disponibile.', 'error');
    triggerFeedback('error');
    renderActiveSaleCard();
    return;
  }

  // La ricezione del pagamento è già registrata nella coda prima di offrire la stampa.
  rememberReceipt([entry]);

  const backupOk = uiState.demoMode ? true : await saveOfflineRecoveryCopy();
  uiState.isRecording = false;
  uiState.rejectedQueueHold = false;
  // Chiude subito la scheda per la prossima scansione (UX 2 secondi!)
  uiState.selectedCode = null;
  uiState.qty = 1;
  uiState.discount = 0;
  renderActiveSaleCard();
  renderCartCard();
  renderCatalog();
  renderPendingBadges();
  triggerFeedback('ok');

  if (uiState.demoMode) {
    if (navigator.onLine) {
      applyDemoSales([entry]);
      store.removePendingByTxIds([entry.txId]);
      renderPendingBadges();
      renderCatalog();
      showToast(`Demo: registrato ${entry.code} (${paymentMethod})`, 'success');
    } else {
      showToast(`Demo offline: ${entry.code} salvato in coda locale.`);
    }
    return;
  }

  const canSendNow = navigator.onLine && isValidAppsScriptUrl(settings.apiUrl) && Boolean(settings.pin);
  if (!canSendNow) {
    showToast(backupOk
      ? `Incasso ${entry.code} salvato offline: sincronizzalo quando torna la rete.`
      : 'Incasso nella coda locale, ma copia aggiuntiva non disponibile: esporta la coda da Storico.',
      backupOk ? 'default':'error');
    return;
  }

  await syncPendingSales({
    silentSuccessLabel: `Registrato: ${entry.code} (${paymentMethod})`,
    expectedBatchCount: 1
  });
}

async function syncPendingSales({ silentSuccessLabel, expectedBatchCount = 1, silentAutoSync = false } = {}) {
  if (uiState.isSyncing || (silentAutoSync && uiState.rejectedQueueHold)) return;
  const settings = store.getSettings();
  const queue = store.getPendingQueue();
  if (queue.length === 0) {
    if (!silentAutoSync) {
      showToast('Nessuna vendita in coda da sincronizzare.');
    }
    return;
  }

  if (uiState.demoMode) {
    applyDemoSales(queue);
    store.clearPendingQueue();
    renderPendingBadges();
    renderCatalog();
    if (uiState.activeView === 'history') renderHistory();
    showToast(`Demo: sincronizzate ${queue.length} vendite dalla coda offline!`, 'success');
    return;
  }

  if (!isValidAppsScriptUrl(settings.apiUrl) || !settings.pin) {
    if (!silentAutoSync) {
      showToast('Configura URL Apps Script e PIN nelle Impostazioni.', 'error');
    }
    return;
  }

  uiState.isSyncing = true;
  renderPendingBadges();
  try {
    const res = await api.recordSales(settings.apiUrl, settings.pin, queue);
    const rejectedErrors = Array.isArray(res.errors) ? res.errors : [];
    // Le vendite rifiutate rimangono in coda, visibili e recuperabili.
    const doneIds = [
      ...(res.inserted || []).map((x) => x.txId),
      ...(res.skippedDuplicates || []).map((x) => x.txId)
    ].filter(Boolean);

    store.removePendingByTxIds(doneIds);
    // Solo i txId confermati dal backend possono diventare "registrati" sulla ricevuta.
    updateReceiptRecords(confirmReceiptLines, doneIds);
    if (rejectedErrors.length) store.markPendingSyncErrors(rejectedErrors);
    const backupOk = await saveOfflineRecoveryCopy();
    store.saveCatalogState({
      products: res.products,
      recentSales: res.recentSales
    });
    uiState.lastCatalogCheckAt = Date.now();

    if (rejectedErrors.length > 0) {
      uiState.rejectedQueueHold = true;
      triggerFeedback('error');
      showToast(`Incasso ancora in coda: ${rejectedErrors[0].error}. Non cancellare: verifica prima di ritentare.`, 'error');
    } else {
      uiState.rejectedQueueHold = false;
      const warnings = Array.isArray(res.reconciliationWarnings)
        ? res.reconciliationWarnings : [];
      const msg = warnings.length
        ? `${res.inserted.length} vendite registrate. ${warnings.length} scorte da verificare nel Registro.`
        : silentSuccessLabel && queue.length === expectedBatchCount
          ? silentSuccessLabel
          : `Sincronizzate ${res.inserted.length} vendite sul foglio Google!`;
      showToast(msg, warnings.length ? 'error':'success');
    }
    if (!backupOk && store.getPendingQueue().length>0 && !silentAutoSync) {
      showToast('Coda salvata, ma copia di recupero non aggiornata: esportala da Storico.', 'error');
    }
  } catch (err) {
    if (!silentAutoSync) {
      showToast(`Offline / errore invio: vendite salvate in coda locale. (${err.message})`, 'error');
    }
  } finally {
    uiState.isSyncing = false;
    renderPendingBadges();
    renderCatalog();
    renderActiveSaleCard();
    renderCartCard();
    renderAutoSyncIndicator();
    if (uiState.activeView === 'history') renderHistory();
  }
}

async function refreshBootstrap({ showFeedback = true } = {}) {
  if (uiState.demoMode) {
    enableDemoMode({ showFeedback: false });
    if (showFeedback) showToast('Catalogo Demo ricaricato (10 articoli).', 'success');
    return true;
  }

  const settings = store.getSettings();
  if (!isValidAppsScriptUrl(settings.apiUrl) || !settings.pin) {
    if (showFeedback) showToast('Configura prima URL Apps Script e PIN.', 'error');
    return false;
  }
  if (!navigator.onLine) {
    if (showFeedback) showToast('Sei offline: uso il catalogo salvato in cache.', 'default');
    return false;
  }

  const btn = $('btn-refresh-catalog');
  if (btn) btn.disabled = true;
  try {
    const data = await api.fetchBootstrap(settings.apiUrl, settings.pin);
    store.saveCatalogState({
      products: data.products,
      markets: data.markets,
      paymentMethods: data.paymentMethods,
      recentSales: data.recentSales,
      spreadsheetName: data.spreadsheetName
    });
    uiState.lastCatalogCheckAt = Date.now();
    renderHeaderAndMarkets();
    renderCatalog();
    renderActiveSaleCard();
    renderCartCard();
    renderAutoSyncIndicator();
    if (uiState.activeView === 'history') renderHistory();
    if (uiState.activeView === 'settings') renderSettings();
    if (showFeedback) {
      showToast(`Catalogo aggiornato: ${data.products.length} articoli.`, 'success');
    }
    return true;
  } catch (err) {
    if (showFeedback) showToast(`Errore aggiornamento: ${err.message}`, 'error');
    return false;
  } finally {
    if (btn) btn.disabled = false;
  }
}

/**
 * Polling leggero e silenzioso in background per sincronizzare le giacenze tra 3-4 telefoni.
 * Non interrompe mai la selezione corrente o il carrello e salta se c'è un invio in corso.
 */
async function runBackgroundStockRefresh() {
  if (uiState.demoMode || !navigator.onLine) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (uiState.isSyncing || uiState.isRecording || uiState.isBackgroundRefreshing) return;

  const settings = store.getSettings();
  if (!settings.autoRefreshEnabled) return;
  if (!isValidAppsScriptUrl(settings.apiUrl) || !settings.pin) return;

  // Se ci sono vendite offline in coda e la rete è tornata, le invia e riceve già le giacenze fresche
  if (store.getPendingQueue().length > 0 && !uiState.rejectedQueueHold) {
    await syncPendingSales({ silentAutoSync: true });
    return;
  }

  uiState.isBackgroundRefreshing = true;
  renderAutoSyncIndicator();
  try {
    const data = await api.fetchBootstrap(settings.apiUrl, settings.pin);
    // Guardia di concorrenza: se durante la richiesta è partita una vendita locale, non sovrascrivere
    if (uiState.isSyncing || store.getPendingQueue().length > 0) return;

    store.saveCatalogState({
      products: data.products,
      markets: data.markets,
      paymentMethods: data.paymentMethods,
      recentSales: data.recentSales,
      spreadsheetName: data.spreadsheetName
    });
    uiState.lastCatalogCheckAt = Date.now();

    renderHeaderAndMarkets();
    renderCatalog();
    renderActiveSaleCard();
    renderCartCard();
    if (uiState.activeView === 'history') renderHistory();
    if (uiState.activeView === 'settings') renderSettings();
  } catch (_) {
    // Silenzioso in background per non disturbare l'operatore in caso di micro-cali di segnale
  } finally {
    uiState.isBackgroundRefreshing = false;
    renderAutoSyncIndicator();
  }
}

function hideTeamQr() {
  if (uiState.teamQrTimerId) {
    clearInterval(uiState.teamQrTimerId);
    uiState.teamQrTimerId = null;
  }
  const drawer = $('team-qr-drawer');
  const wrap = $('team-qr-svg-wrap');
  if (wrap) clearNode(wrap);
  if (drawer) drawer.classList.add('hidden');
}

let teamQrLibraryPromise = null;

async function loadTeamQrLibrary() {
  if (typeof globalThis.qrcode === 'function') return;
  if (!teamQrLibraryPromise) {
    teamQrLibraryPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = './vendor/qrcode.js';
      script.async = true;
      script.onload = () => typeof globalThis.qrcode === 'function'
        ? resolve()
        : reject(new Error('Generatore QR non disponibile'));
      script.onerror = () => reject(new Error('Impossibile caricare il generatore QR'));
      document.head.appendChild(script);
    }).catch((err) => {
      teamQrLibraryPromise = null; // Permette un nuovo tentativo dopo un errore temporaneo.
      throw err;
    });
  }
  return teamQrLibraryPromise;
}

async function showTeamQr() {
  const settings = store.getSettings();
  const apiUrl = ($('input-api-url') && $('input-api-url').value.trim()) || settings.apiUrl;
  const pin = ($('input-api-pin') && $('input-api-pin').value.trim()) || settings.pin;

  if (!isValidAppsScriptUrl(apiUrl) || !pin) {
    showToast('Salva prima URL Apps Script e PIN su questo telefono.', 'error');
    triggerFeedback('error');
    return;
  }

  let payload;
  try {
    payload = encodeTeamPairingPayload({
      apiUrl,
      pin,
      activeMarket: settings.activeMarket
    });
  } catch (err) {
    showToast(err.message || 'Configurazione non valida per il QR.', 'error');
    return;
  }

  // Il generatore (13 KiB) si scarica solo se l'operatore sceglie
  // di mostrare il QR per collegare un collega. È già in cache offline PWA.
  try {
    await loadTeamQrLibrary();
  } catch (err) {
    showToast('Generatore QR non disponibile: riprova dopo il caricamento.', 'error');
    return;
  }
  hideTeamQr();
  const wrap = $('team-qr-svg-wrap');
  const drawer = $('team-qr-drawer');
  const timerEl = $('team-qr-timer');
  if (!wrap || !drawer) return;

  try {
    const svg = buildQrSvg(payload);
    wrap.appendChild(svg);
  } catch (err) {
    showToast('Generatore QR in caricamento, riprova tra un istante.', 'error');
    return;
  }

  drawer.classList.remove('hidden');
  let remainingSec = TEAM_QR_TTL_SEC;
  if (timerEl) {
    timerEl.textContent = `Chiusura automatica di sicurezza tra ${remainingSec}s`;
  }

  uiState.teamQrTimerId = setInterval(() => {
    remainingSec -= 1;
    if (remainingSec <= 0) {
      hideTeamQr();
    } else if (timerEl) {
      timerEl.textContent = `Chiusura automatica di sicurezza tra ${remainingSec}s`;
    }
  }, 1000);
}

async function startTeamQrScan() {
  hideTeamQr();
  switchView('pos');
  if (!uiState.scannerController) {
    showToast('Scanner fotocamera in caricamento, riprova tra un istante.');
    return;
  }
  if (!uiState.scannerController.isRunning()) {
    await uiState.scannerController.start();
  }
  showToast('Inquadra il QR mostrato sul telefono del tuo collega.');
}

async function handleUndoRemoteSale(sale) {
  if (uiState.undoInFlightTxId) return; // Il doppio tocco non invia due annullamenti.
  if (uiState.demoMode) {
    const state = store.getCatalogState();
    const products = structuredClone(state.products);
    const prod = products.find((p) => p.code === sale.code);
    if (prod) {
      prod.sold = Math.max(0, (Number(prod.sold) || 0) - sale.qty);
      if (prod.remaining !== null && prod.remaining !== undefined) {
        prod.remaining = prod.remaining + sale.qty;
        if (prod.remaining <= 0) prod.stockStatus = 'Esaurito';
        else if (prod.minStock !== null && prod.remaining <= prod.minStock) prod.stockStatus = 'Ristampare';
        else prod.stockStatus = 'Disponibile';
      }
    }
    const recentSales = state.recentSales.filter((s) => !(s.row === sale.row && s.code === sale.code));
    store.saveCatalogState({ products, recentSales });
    if (sale.txId) updateReceiptRecords(voidReceiptLines, [sale.txId]);
    renderCatalog();
    renderHistory();
    showToast(`Demo: vendita ${sale.code} annullata.`, 'success');
    return;
  }

  const settings = store.getSettings();
  if (!navigator.onLine) {
    showToast('Serve connessione per annullare una vendita già sul foglio.', 'error');
    return;
  }
  if (!sale.txId) {
    showToast('Questa vendita non ha un ID verificabile: non posso annullarla automaticamente.', 'error');
    return;
  }
  if (!window.confirm(`Annullare la vendita ${sale.code} (${sale.name || ''}, riga ${sale.row})?\nID: ${sale.txId}`)) {
    return;
  }
  uiState.undoInFlightTxId = sale.txId;
  renderHistory(); // Feedback immediato e pulsanti disabilitati.
  try {
    const res = await api.undoSaleFast(settings.apiUrl, settings.pin, {
      row: sale.row,
      code: sale.code,
      txId: sale.txId
    });
    if (Array.isArray(res.products) && Array.isArray(res.recentSales)) {
      // Compatibilità con il backend v16: risposta completa.
      store.saveCatalogState({
        products: res.products,
        recentSales: res.recentSales
      });
    } else {
      // Nuovo backend rapido: lo Storico viene aggiornato appena il server
      // conferma, senza attendere una seconda rilettura di tutte le righe.
      const state = store.getCatalogState();
      store.saveCatalogState({
        recentSales: state.recentSales.filter(item =>
          !(Number(item.row) === Number(sale.row) && item.txId === sale.txId))
      });
    }
    updateReceiptRecords(voidReceiptLines, [sale.txId]);
    renderCatalog();
    renderHistory();
    showToast(`Vendita ${sale.code} annullata. Scorte in aggiornamento.`, 'success');
    if (!Array.isArray(res.products) || !Array.isArray(res.recentSales)) {
      // Le scorte vengono poi riallineate dal foglio, senza bloccare l'utente.
      void refreshBootstrap({ showFeedback: false });
    }
  } catch (err) {
    showToast(`Impossibile annullare: ${err.message}`, 'error');
  } finally {
    uiState.undoInFlightTxId = null;
    renderHistory();
  }
}

/* ============================================================================
 * RENDERING STORICO & IMPOSTAZIONI
 * ============================================================================ */

function renderHistory() {
  const queue = store.getPendingQueue();
  const summary = store.getPendingSummary();
  const pendingWrap = $('pending-list');
  clearNode(pendingWrap);

  $('pending-subtitle').textContent = queue.length === 0
    ? 'Nessun incasso in sospeso su questo telefono'
    : `${queue.length} righe di vendita ancora da sincronizzare`;
  $('pending-money-amount').textContent = formatEur(summary.total);
  $('pending-money-detail').textContent = summary.sales
    ? `${summary.pieces} pezzi · ${summary.sales} righe · ${summary.errors} con errore da verificare`
    : 'Nessun incasso da sincronizzare su questo dispositivo.';
  $('pending-reconciliation-message').textContent = summary.errors
    ? 'ATTENZIONE: alcune vendite già incassate sono state rifiutate dal server. Restano salvate qui: esporta una copia e verifica gli errori.'
    : 'Ogni incasso resta sul telefono finché Google Sheets non lo conferma. Non cancellare i dati dell’app.';
  $('btn-sync-now').disabled = queue.length === 0 || uiState.isSyncing;
  $('btn-export-pending').disabled = queue.length === 0;

  if (queue.length === 0) {
    pendingWrap.appendChild(el('div', { className: 'empty-state', text: 'Nessuna vendita in coda offline.' }));
  } else {
    for (const item of queue) {
      const total = computeSaleTotal(item.unitPrice, item.qty, item.discount);
      pendingWrap.appendChild(
        el(
          'div',
          { className: 'sale-log-item is-pending' },
          el(
            'div',
            {},
            el('strong', { text: `${item.code} · ${item.productName || ''}` }),
            el('div', {
              className: 'sale-log-meta',
              text: `Qtà ${item.qty} · ${item.payment}${total !== null ? ' · ' + formatEur(total) : ''}${item.market ? ' · ' + item.market : ''}${item.note ? ' · ' + item.note : ''}`
            }),
            el('div', {
              className: item.syncError ? 'pending-error-copy' : 'pending-wait-copy',
              text: item.syncError
                ? 'DA VERIFICARE · '+item.syncError
                : 'INCASSATA · attende conferma Google Sheets'
            })
          )
        )
      );
    }
  }

  // Solo ricevute dei pagamenti incassati dal dispositivo attuale.
  const receiptsWrap = $('receipt-history-list');
  if (receiptsWrap) {
    clearNode(receiptsWrap);
    const receipts = readReceipts(localStorage).filter(item => item.demo === uiState.demoMode);
    if (!receipts.length) {
      receiptsWrap.appendChild(el('div', {
        className: 'empty-state',
        text: 'Nessuna ricevuta salvata su questo telefono.'
      }));
    } else {
      for (const receipt of receipts) {
        const status = receiptStatus(receipt);
        const invalid = status === 'annullata' || status === 'non_verificabile';
        const label = status === 'confermata' ? 'Confermata su Google Sheets'
          : status === 'in_attesa' ? 'Da sincronizzare / verificare'
          : status === 'manuale' ? 'Preventivo saldato · dichiarato manualmente, non registrato nel POS'
          : status === 'annullata' ? 'Annullata: non ristampabile'
          : status === 'demo' || status === 'demo_offline' ? 'SIMULAZIONE'
          : 'Stato non verificabile';
        receiptsWrap.appendChild(el('div', { className: 'sale-log-item receipt-history-item' },
          el('div', {},
            el('strong', { text: receipt.reference + ' · ' + formatEur(receipt.totalCents / 100) }),
            el('div', { className: 'sale-log-meta',
              text: formatDateIt(receipt.date) + ' · ' + receipt.market +
                ' · ' + receipt.lines.length + (receipt.lines.length === 1 ? ' voce' : ' voci') }),
            el('div', { className: invalid ? 'pending-error-copy' : 'receipt-history-state', text: label })
          ),
          invalid ? el('span', { className: 'receipt-blocked-label', text: 'Bloccata' })
            : el('a', { href: receiptHref(receipt.id), className: 'btn btn-secondary btn-sm', text: 'Ristampa' })
        ));
      }
    }
  }

  const { recentSales } = store.getCatalogState();
  const recentWrap = $('recent-sales-list');
  clearNode(recentWrap);

  if (recentSales.length === 0) {
    recentWrap.appendChild(el('div', { className: 'empty-state', text: 'Nessuna vendita recente in cache.' }));
  } else {
    for (const sale of recentSales) {
      recentWrap.appendChild(
        el(
          'div',
          { className: 'sale-log-item' },
          el(
            'div',
            {},
            el('strong', { text: `${sale.code} · ${sale.name || ''}` }),
            el('div', {
              className: 'sale-log-meta',
              text: `Riga ${sale.row} · Qtà ${sale.qty} · ${sale.payment} · ${formatEur(sale.total)}${sale.market ? ' · ' + sale.market : ''}${sale.note ? ' · ' + sale.note : ''}`
            })
          ),
          (uiState.demoMode || (Number(sale.row) >= 75 && sale.txId)) ? el('button', {
            type: 'button',
            className: 'undo-btn',
            disabled: Boolean(uiState.undoInFlightTxId),
            text: uiState.undoInFlightTxId === sale.txId ? 'Annullamento…' : 'Annulla',
            onClick: () => handleUndoRemoteSale(sale)
          }) : el('span', {
            className: 'sale-log-meta',
            text: Number(sale.row) >= 75 && !uiState.demoMode ? 'Vendita precedente · verifica manuale' : ''
          })
        )
      );
    }
  }
}

function renderSettings() {
  const settings = store.getSettings();
  const catalog = store.getCatalogState();

  const opInput = $('input-operator-name');
  if (opInput && document.activeElement !== opInput) {
    opInput.value = settings.operatorName || '';
  }
  $('input-api-url').value = settings.apiUrl;
  $('input-api-pin').value = settings.pin;
  const autoToggle = $('toggle-auto-refresh');
  if (autoToggle) {
    autoToggle.checked = settings.autoRefreshEnabled !== false;
  }
  $('toggle-sound').checked = settings.soundEnabled;
  $('toggle-vibrate').checked = settings.vibrateEnabled;

  $('settings-sync-info').textContent = catalog.lastSync
    ? `Foglio: ${catalog.spreadsheetName || 'Gestione Mercatini 3D'} · Ultimo aggiornamento: ${new Date(catalog.lastSync).toLocaleString('it-IT')} (${catalog.products.length} articoli)`
    : 'Nessuna sincronizzazione eseguita.';
}

/* ============================================================================
 * EVENT LISTENERS & AVVIO
 * ============================================================================ */

function bindEvents() {
  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.getAttribute('data-view')));
  });

  $('btn-open-setup').addEventListener('click', () => switchView('settings'));
  const bannerPairBtn = $('btn-banner-pair');
  if (bannerPairBtn) {
    bannerPairBtn.addEventListener('click', () => startTeamQrScan());
  }
  $('btn-start-demo').addEventListener('click', () => enableDemoMode({ showFeedback: true }));
  $('btn-exit-demo').addEventListener('click', () => exitDemoMode());
  $('btn-demo-scan').addEventListener('click', () => {
    const sampleCodes = DEMO_DATASET.products.map((p) => p.code);
    const code = sampleCodes[uiState.demoScanIndex % sampleCodes.length];
    uiState.demoScanIndex++;
    onQrCodeDetected(code);
  });
  $('btn-refresh-catalog').addEventListener('click', () => refreshBootstrap({ showFeedback: true }));
  $('btn-sync-header').addEventListener('click', () => syncPendingSales());
  $('btn-sync-now').addEventListener('click', () => syncPendingSales());
  $('offline-queue-banner').addEventListener('click', () => switchView('history'));
  $('btn-export-pending').addEventListener('click', exportPendingSales);
  $('btn-recover-pending').addEventListener('click', () => void recoverPendingSales());
  $('btn-import-pending').addEventListener('click', () => $('pending-import-file').click());
  $('pending-import-file').addEventListener('change', (event) => {
    const file=event.target.files?.[0];
    event.target.value='';
    if (file) void importPendingSalesFile(file);
  });

  const btnBurstRepeat = $('btn-burst-repeat');
  if (btnBurstRepeat) {
    btnBurstRepeat.addEventListener('click', () => {
      if (uiState.lastBurstCode) {
        handleBurstScanToCart(uiState.lastBurstCode);
      }
    });
  }
  const btnBurstCheckout = $('btn-burst-checkout');
  if (btnBurstCheckout) {
    btnBurstCheckout.addEventListener('click', () => jumpToCartCheckout());
  }

  $('market-select').addEventListener('change', (e) => {
    store.saveSettings({ activeMarket: e.target.value });
    renderHeaderAndMarkets();
  });

  $('btn-toggle-new-market').addEventListener('click', () => {
    const form = $('new-market-form');
    form.classList.toggle('hidden');
    const dateInput = $('new-market-date');
    if (!form.classList.contains('hidden') && !dateInput.value) {
      dateInput.value = todayIsoLocal();
    }
  });

  $('new-market-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('new-market-name').value.trim();
    const place = $('new-market-place').value.trim();
    const marketDate = $('new-market-date').value;
    if (!name) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(marketDate)) {
      showToast('Scegli la data del mercatino.', 'error');
      return;
    }

    const settings = store.getSettings();
    if (uiState.demoMode || !navigator.onLine || !isValidAppsScriptUrl(settings.apiUrl) || !settings.pin) {
      if (uiState.demoMode) {
        const state = store.getCatalogState();
        const markets = [...state.markets, { row: state.markets.length + 5, name, date: marketDate, place }];
        store.saveCatalogState({ markets });
      }
      store.saveSettings({ activeMarket: name });
      $('new-market-form').reset();
      $('new-market-form').classList.add('hidden');
      renderHeaderAndMarkets();
      showToast(`Mercatino "${name}" impostato in locale.`);
      return;
    }

    try {
      const res = await api.addMarket(settings.apiUrl, settings.pin, {
        name,
        date: marketDate,
        place
      });
      store.saveCatalogState({ markets: res.markets });
      store.saveSettings({ activeMarket: res.market.name });
      $('new-market-form').reset();
      $('new-market-form').classList.add('hidden');
      renderHeaderAndMarkets();
      if (res.market.created === false) {
        showToast(`Mercatino "${res.market.name}" esiste già (${res.market.date || 'senza data'}): selezionato.`);
      } else {
        showToast(`Mercatino "${res.market.name}" del ${res.market.date} pronto sul foglio!`, 'success');
      }
    } catch (err) {
      showToast(`Errore creazione mercatino: ${err.message}`, 'error');
    }
  });

  $('search-input').addEventListener('input', (e) => {
    uiState.searchQuery = e.target.value;
    renderCatalog();
  });

  $('search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const exact = extractProductCode(e.target.value);
      if (exact && store.findProductByCode(exact)) {
        onQrCodeDetected(exact);
      }
    }
  });

  function currentMaxQty() {
    if (!uiState.selectedCode) return 0;
    const product = store.findProductByCode(uiState.selectedCode);
    if (!product || product.remaining === null || product.remaining === undefined) return 0;
    return getMaxPurchasableQty(product);
  }

  $('btn-qty-minus').addEventListener('click', () => {
    if (currentMaxQty() === 0) {
      uiState.qty = 0;
    } else {
      uiState.qty = Math.max(1, uiState.qty - 1);
    }
    renderActiveSaleCard();
  });

  $('btn-qty-plus').addEventListener('click', () => {
    const maxQty = currentMaxQty();
    if (maxQty === 0) {
      uiState.qty = 0;
    } else if (uiState.qty >= maxQty) {
      uiState.qty = maxQty;
      showToast(`Massimo disponibile: ${maxQty} pezzi.`, 'error');
    } else {
      uiState.qty = uiState.qty + 1;
    }
    renderActiveSaleCard();
  });

  $('sale-price').addEventListener('input', (e) => {
    const raw = e.target.value;
    const value = raw === '' ? null : Number(raw);
    uiState.unitPrice = value !== null && Number.isFinite(value) && value >= 0 && value <= 10000
      ? value : null;
    renderActiveSaleCard();
  });

  $('sale-discount').addEventListener('input', (e) => {
    const val = Math.max(0, Math.min(10000, Number(e.target.value) || 0));
    uiState.discount = val;
    renderActiveSaleCard();
  });

  document.querySelectorAll('#discount-chips .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      uiState.discount = Number(chip.getAttribute('data-discount')) || 0;
      $('sale-discount').value = String(uiState.discount);
      renderActiveSaleCard();
    });
  });

  $('btn-cancel-selection').addEventListener('click', () => {
    uiState.selectedCode = null;
    renderActiveSaleCard();
    renderCatalog();
  });

  $('btn-add-to-cart').addEventListener('click', () => handleAddToCart());
  $('btn-cart-checkout').addEventListener('click', () => openCheckoutDialog('cart'));
  $('btn-close-checkout').addEventListener('click', closeCheckoutDialog);
  $('btn-back-checkout').addEventListener('click', closeCheckoutDialog);
  $('checkout-dialog').addEventListener('close', () => { uiState.checkoutMode = null; });
  $('btn-clear-cart').addEventListener('click', () => handleClearCart());
  const floatingCartBtn = $('btn-floating-cart');
  if (floatingCartBtn) {
    floatingCartBtn.addEventListener('click', () => jumpToCartCheckout());
  }

  $('cart-discount').addEventListener('input', (e) => {
    const val = Math.max(0, Math.min(10000, Number(e.target.value) || 0));
    store.setCartMeta({ cartDiscount: val });
    renderCartCard();
  });

  document.querySelectorAll('#cart-discount-chips .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const val = Number(chip.getAttribute('data-cart-discount')) || 0;
      $('cart-discount').value = String(val);
      store.setCartMeta({ cartDiscount: val });
      renderCartCard();
    });
  });

  $('cart-note').addEventListener('input', (e) => {
    store.setCartMeta({ cartNote: e.target.value });
  });

  $('cart-cash-given').addEventListener('input', (e) => {
    uiState.cashGiven = e.target.value;
    const summary = computeCartTotals(store.getCart());
    renderCashChange(summary.grandTotal);
  });

  document.querySelectorAll('#cart-cash-chips .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const cash = chip.getAttribute('data-cash') || '';
      uiState.cashGiven = cash;
      $('cart-cash-given').value = cash;
      const summary = computeCartTotals(store.getCart());
      renderCashChange(summary.grandTotal);
    });
  });

  const opInput = $('input-operator-name');
  if (opInput) {
    opInput.addEventListener('input', (e) => {
      store.saveSettings({ operatorName: e.target.value });
      renderHeaderAndMarkets();
    });
  }

  const autoRefreshToggle = $('toggle-auto-refresh');
  if (autoRefreshToggle) {
    autoRefreshToggle.addEventListener('change', (e) => {
      store.saveSettings({ autoRefreshEnabled: e.target.checked });
      renderAutoSyncIndicator();
      if (e.target.checked) {
        runBackgroundStockRefresh();
      }
    });
  }

  const showTeamQrBtn = $('btn-show-team-qr');
  if (showTeamQrBtn) {
    showTeamQrBtn.addEventListener('click', () => showTeamQr());
  }
  const hideTeamQrBtn = $('btn-hide-team-qr');
  if (hideTeamQrBtn) {
    hideTeamQrBtn.addEventListener('click', () => hideTeamQr());
  }
  const scanTeamQrBtn = $('btn-scan-team-qr');
  if (scanTeamQrBtn) {
    scanTeamQrBtn.addEventListener('click', () => startTeamQrScan());
  }

  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const apiUrl = $('input-api-url').value.trim();
    const pin = $('input-api-pin').value.trim();

    if (!isValidAppsScriptUrl(apiUrl)) {
      showToast('URL non valido: deve iniziare con https://script.google.com/macros/s/... e finire con /exec', 'error');
      return;
    }

    uiState.demoMode = false;
    try {
      localStorage.removeItem(DEMO_FLAG_KEY);
    } catch (_) {}

    store.saveSettings({
      apiUrl,
      pin,
      operatorName: $('input-operator-name') ? $('input-operator-name').value : store.getSettings().operatorName,
      autoRefreshEnabled: $('toggle-auto-refresh') ? $('toggle-auto-refresh').checked : true,
      soundEnabled: $('toggle-sound').checked,
      vibrateEnabled: $('toggle-vibrate').checked
    });

    renderHeaderAndMarkets();
    const ok = await refreshBootstrap({ showFeedback: true });
    if (ok) switchView('pos');
  });

  $('btn-test-connection').addEventListener('click', async () => {
    const apiUrl = $('input-api-url').value.trim();
    const pin = $('input-api-pin').value.trim();
    try {
      const res = await api.ping(apiUrl, pin);
      showToast(`Connessione OK: ${res.spreadsheetName}`, 'success');
    } catch (err) {
      showToast(`Ping fallito: ${err.message}`, 'error');
    }
  });

  // Fallback scanner button finché non viene caricato il modulo scanner.js
  $('btn-toggle-scanner').addEventListener('click', async () => {
    if (!uiState.scannerController) {
      showToast('Modulo scanner fotocamera in caricamento...');
      return;
    }
    await uiState.scannerController.toggle();
  });

  $('btn-stop-scanner').addEventListener('click', async () => {
    if (uiState.scannerController) {
      await uiState.scannerController.stop();
    }
  });

  window.addEventListener('online', () => {
    renderNetworkStatus();
    if (store.getPendingQueue().length > 0) {
      showToast('Connessione tornata! Invio automatico della coda in corso...', 'success');
    }
    runBackgroundStockRefresh();
  });

  window.addEventListener('offline', () => {
    renderNetworkStatus();
    showToast('Sei offline: le vendite verranno salvate localmente.');
  });

  document.addEventListener('visibilitychange', () => {
    if (
      document.visibilityState === 'visible' &&
      Date.now() - uiState.lastCatalogCheckAt >= RESUME_REFRESH_MIN_AGE_MS
    ) {
      runBackgroundStockRefresh();
    }
  });
}

/**
 * Permette al modulo scanner.js di agganciarsi senza accoppiamento forte.
 */
export function registerScannerController(controller) {
  uiState.scannerController = controller;
  renderScanModeUi();
}

export function onQrCodeDetected(rawText) {
  handleBurstScanToCart(rawText);
}

export async function onTeamPairingDetected(pairing) {
  if (!pairing || !isValidAppsScriptUrl(pairing.apiUrl) || !pairing.pin) {
    showToast('QR configurazione non valido.', 'error');
    triggerFeedback('error');
    return;
  }

  if (uiState.scannerController && uiState.scannerController.isRunning()) {
    await uiState.scannerController.stop().catch(() => {});
  }

  uiState.demoMode = false;
  try {
    localStorage.removeItem(DEMO_FLAG_KEY);
  } catch (_) {}

  const current = store.getSettings();
  store.saveSettings({
    apiUrl: pairing.apiUrl,
    pin: pairing.pin,
    activeMarket: pairing.activeMarket || current.activeMarket
  });

  triggerFeedback('ok');
  renderHeaderAndMarkets();
  const ok = await refreshBootstrap({ showFeedback: false });

  if (!store.getSettings().operatorName) {
    switchView('settings');
    const opInput = $('input-operator-name');
    if (opInput) opInput.focus();
    showToast(
      ok
        ? 'Foglio collegato via QR! Inserisci il tuo Nome Operatore.'
        : 'Credenziali importate via QR. Verifica la connessione.',
      ok ? 'success' : 'error'
    );
  } else {
    switchView('pos');
    showToast('Telefono collegato e catalogo sincronizzato via QR!', 'success');
  }
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
        // Service Worker non registrato (es. contesto non HTTPS locale)
      });
    });
  }
}

function init() {
  // Gli errori rifiutati sono persistenti: non creare retry infiniti dopo un riavvio.
  uiState.rejectedQueueHold = store.getPendingSummary().errors > 0;
  bindEvents();
  registerServiceWorker();
  renderNetworkStatus();
  renderScanModeUi();

  // Polling leggero periodico (ogni 45s) per sincronizzare le giacenze tra 3-4 operatori
  setInterval(() => {
    runBackgroundStockRefresh();
  }, AUTO_REFRESH_INTERVAL_MS);

  const params = new URLSearchParams(window.location.search);
  const settings = store.getSettings();
  const hasRealConfig = isValidAppsScriptUrl(settings.apiUrl) && Boolean(settings.pin);
  let savedDemo = false;
  try {
    savedDemo = localStorage.getItem(DEMO_FLAG_KEY) === '1';
  } catch (_) {}

  const wantsDemo = params.get('demo') === '1' || savedDemo;
  const realPendingWork = !savedDemo &&
    (store.getPendingQueue().length > 0 || store.getCart().items.length > 0);
  if (wantsDemo && !realPendingWork) {
    const existing = store.getCatalogState();
    // Se stavamo già usando la Demo, riaprila senza sovrascrivere il backup.
    uiState.demoMode = savedDemo;
    // La query ?demo=1 serve ad avviare la Demo, NON ad azzerare la coda
    // ogni volta che il telefono ricarica la pagina mentre è offline.
    if (!savedDemo || (existing.products.length === 0 &&
        store.getPendingQueue().length === 0)) {
      enableDemoMode({ showFeedback: false });
    } else {
      uiState.demoMode = true;
      renderPendingBadges();
      renderHeaderAndMarkets();
      renderCatalog();
      renderCartCard();
    }
    renderLastReceiptAction();
    return;
  }

  if (wantsDemo && realPendingWork) {
    showToast('Modalità Demo non avviata: conserva e sincronizza prima le vendite reali.', 'error');
  }
  renderPendingBadges();
  renderHeaderAndMarkets();
  renderCatalog();
  renderCartCard();
  renderLastReceiptAction();

  if (navigator.onLine && hasRealConfig) {
    refreshBootstrap({ showFeedback: false });
  }
}

try {
  init();
} finally {
  // La sezione POS non viene resa visibile finché non è noto se mostrare
  // il banner di setup/demo: evita spostamenti di layout durante l'avvio.
  document.querySelector('.app-shell')?.classList.remove('is-booting');
}
