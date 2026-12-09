/**
 * Inventía | Etichette QR POS v2
 *
 * I QR codificano esclusivamente il codice articolo ART-xxx del Catalogo.
 * Il catalogo è condiviso con la Cassa e, se possibile, aggiornato da Apps Script
 * tramite il client API v2 (solo GET). Stampa senza scrivere né vendite né scorte.
 *
 * Nessun HTML non attendibile: i testi del Catalogo entrano solo in textContent.
 */
import { createStore } from './store.js';
import { createApiClient, isValidAppsScriptUrl } from './api.js';

export const MAX_PRINT_LABELS = 200;
export const MAX_COPIES_PER_PRODUCT = 20;
const SVG_NS = 'http://www.w3.org/2000/svg';
const REAL_CODE_PATTERN = /^ART-\d{3,}$/;
const DEMO_FLAG_KEY = 'm3d_pos_demo_mode_v1';

/** Rende stampabili soltanto prodotti reali, attivi e con codice/nome validi. */
export function prepareLabelProducts(rawProducts) {
  const found = new Set();
  const result = [];
  if (!Array.isArray(rawProducts)) return result;

  for (const product of rawProducts) {
    if (!product || product.marketActive === false) continue;
    const code = String(product.code || '').trim().toUpperCase();
    const name = String(product.name || '').trim();
    if (!REAL_CODE_PATTERN.test(code) || !name) continue;
    if (found.has(code)) {
      throw new Error('Codice duplicato nel catalogo etichette: ' + code);
    }
    found.add(code);
    result.push({ ...product, code, name });
  }
  return result;
}

/** Quantità per articolo: numero intero positivo, massimo 20. */
export function validateLabelCopies(value) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= MAX_COPIES_PER_PRODUCT ? n : null;
}

/**
 * Piano di stampa puro: rispetta esattamente i codici selezionati e le copie.
 * Non aggiunge articoli filtrati/nascosti, non inventa un prezzo.
 */
export function buildLabelPlan(products, selectedCodes, copiesByCode) {
  const lines = [];
  let total = 0;
  let missingPrice = 0;
  for (const product of products) {
    if (!selectedCodes.has(product.code)) continue;
    const copies = validateLabelCopies(copiesByCode.get(product.code) ?? 1);
    if (copies === null) {
      throw new Error('Numero di copie non valido per ' + product.code);
    }
    lines.push({ product, copies });
    total += copies;
    if (product.price === null || product.price === undefined || product.price === '') {
      missingPrice++;
    }
  }
  return {
    lines,
    total,
    missingPrice,
    overLimit: total > MAX_PRINT_LABELS
  };
}

export function formatLabelPrice(value) {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '';
  return n.toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
}

/** QR vettoriale offline: riutilizzato anche per l'associazione dei telefoni. */
export function buildQrSvg(text, qrFactory = globalThis.qrcode) {
  if (typeof qrFactory !== 'function') {
    throw new Error('Generatore QR non caricato: ricarica la pagina Etichette.');
  }
  // Non convertire in maiuscolo né alterare JSON di pairing o altri payload QR.
  const payload = String(text === null || text === undefined ? '' : text);
  if (!payload || payload.length > 2048) {
    throw new Error('Contenuto QR vuoto o troppo lungo.');
  }
  const qr = qrFactory(0, 'M');
  qr.addData(payload);
  qr.make();
  const count = qr.getModuleCount();
  const margin = 4;
  const total = count + margin * 2;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${total} ${total}`);
  svg.setAttribute('role', 'img');
  // Non esporre in aria-label il PIN contenuto nei QR di pairing team.
  svg.setAttribute('aria-label', REAL_CODE_PATTERN.test(payload)
    ? 'QR articolo ' + payload : 'Codice QR di associazione');
  svg.setAttribute('shape-rendering', 'crispEdges');

  const bg = document.createElementNS(SVG_NS, 'rect');
  bg.setAttribute('width', String(total));
  bg.setAttribute('height', String(total));
  bg.setAttribute('fill', '#ffffff');
  svg.appendChild(bg);

  const modules = [];
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) {
        modules.push(`M${c + margin} ${r + margin}h1v1h-1z`);
      }
    }
  }
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', modules.join(''));
  path.setAttribute('fill', '#111111');
  svg.appendChild(path);
  return svg;
}

function el(tag, className = '', text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function createLabelCard(product, showPrice, showVariant) {
  const card = el('article', 'qr-label-card');
  const brand = el('div', 'qr-label-brand', 'Inventía');
  card.appendChild(brand);

  const qrWrap = el('div', 'qr-svg-wrap');
  qrWrap.appendChild(buildQrSvg(product.code));
  card.appendChild(qrWrap);

  card.appendChild(el('div', 'qr-label-code', product.code));
  card.appendChild(el('div', 'qr-label-name', product.name));

  if (showVariant && product.variant) {
    card.appendChild(el('div', 'qr-label-variant', product.variant));
  }
  if (showPrice) {
    const price = formatLabelPrice(product.price);
    if (price) card.appendChild(el('div', 'qr-label-price', price));
  }
  return card;
}

function initLabelsPage() {
  if (typeof document === 'undefined') return;

  const store = createStore();
  const api = createApiClient();
  const $ = (id) => document.getElementById(id);
  const catalogSelect = $('filter-category');
  const search = $('filter-search');
  const sizeSelect = $('select-size');
  const showPrice = $('toggle-price');
  const showVariant = $('toggle-variant');
  const status = $('labels-sync-status');
  const productList = $('labels-product-list');
  const grid = $('labels-grid');
  const summary = $('labels-summary');
  const warning = $('labels-warning');
  const refreshButton = $('btn-refresh-labels');
  const printButton = $('btn-print');
  const selectVisibleButton = $('btn-select-visible');
  const clearSelectionButton = $('btn-clear-selection');

  if (![catalogSelect, search, sizeSelect, showPrice, showVariant, status,
    productList, grid, summary, warning, refreshButton, printButton,
    selectVisibleButton, clearSelectionButton].every(Boolean)) return;

  const selectedCodes = new Set();
  const copiesByCode = new Map();
  let products = [];
  let catalogError = '';

  function isDemoMode() {
    try { return globalThis.localStorage?.getItem(DEMO_FLAG_KEY) === '1'; }
    catch (_) { return false; }
  }

  function setStatus(message, kind = 'neutral') {
    status.textContent = message;
    status.dataset.kind = kind;
  }

  function lastUpdatedLabel() {
    const lastSync = store.getCatalogState().lastSync;
    if (!lastSync) return 'Orario aggiornamento non disponibile';
    const date = new Date(lastSync);
    return Number.isNaN(date.getTime())
      ? 'Orario aggiornamento non disponibile'
      : 'Ultimo aggiornamento: ' + date.toLocaleString('it-IT');
  }

  function loadCachedProducts() {
    const catalog = store.getCatalogState();
    try {
      const current = prepareLabelProducts(catalog.products);
      catalogError = '';
      products = current;
      const available = new Set(current.map((p) => p.code));
      for (const code of selectedCodes) if (!available.has(code)) selectedCodes.delete(code);
      for (const code of copiesByCode.keys()) if (!available.has(code)) copiesByCode.delete(code);
    } catch (error) {
      catalogError = error.message || 'Catalogo non valido';
      products = [];
    }
    const selectedCategory = catalogSelect.value;
    clearNode(catalogSelect);
    const all = el('option', '', 'Tutte le categorie');
    all.value = 'Tutti';
    catalogSelect.appendChild(all);
    const categories = [...new Set(products.map((p) => p.category).filter(Boolean))]
      .sort((a, b) => String(a).localeCompare(String(b), 'it'));
    for (const category of categories) {
      const option = el('option', '', category);
      option.value = category;
      catalogSelect.appendChild(option);
    }
    catalogSelect.value = categories.includes(selectedCategory) ? selectedCategory : 'Tutti';
    renderAll();
  }

  function visibleProducts() {
    const category = catalogSelect.value;
    const query = search.value.trim().toLocaleLowerCase('it');
    return products.filter((p) => {
      if (category !== 'Tutti' && p.category !== category) return false;
      if (!query) return true;
      return [p.code, p.name, p.variant, p.category].some((x) =>
        String(x || '').toLocaleLowerCase('it').includes(query)
      );
    });
  }

  function renderProducts() {
    clearNode(productList);
    const visible = visibleProducts();
    selectVisibleButton.disabled = visible.length === 0;
    clearSelectionButton.disabled = selectedCodes.size === 0;

    if (!visible.length) {
      productList.appendChild(el('p', 'labels-empty-message',
        catalogError || (products.length === 0
          ? 'Nessun articolo ART disponibile. Aggiorna il Catalogo dalla Cassa o da questa pagina.'
          : 'Nessun articolo corrisponde alla ricerca.')));
      return;
    }

    const frag = document.createDocumentFragment();
    for (const p of visible) {
      const selected = selectedCodes.has(p.code);
      const line = el('div', 'labels-product-row' + (selected ? ' is-selected' : ''));

      const label = el('label', 'labels-product-choice');
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selected;
      checkbox.setAttribute('aria-label', 'Stampa etichette per ' + p.name);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedCodes.add(p.code);
        else selectedCodes.delete(p.code);
        if (!copiesByCode.has(p.code)) copiesByCode.set(p.code, 1);
        renderAll();
      });
      const detail = el('span', 'labels-product-detail');
      detail.appendChild(el('strong', 'labels-product-name', p.name));
      const info = [p.code, p.category || '', formatLabelPrice(p.price) || 'Prezzo da definire']
        .filter(Boolean).join(' · ');
      detail.appendChild(el('span', 'labels-product-meta', info));
      label.appendChild(checkbox);
      label.appendChild(detail);
      line.appendChild(label);

      const copiesLabel = el('label', 'labels-copies-label');
      const caption = el('span', '', 'Copie');
      const input = el('input', 'text-field labels-copies-input');
      input.type = 'number';
      input.inputMode = 'numeric';
      input.min = '1';
      input.max = String(MAX_COPIES_PER_PRODUCT);
      input.step = '1';
      input.value = String(copiesByCode.get(p.code) || 1);
      input.disabled = !selected;
      input.setAttribute('aria-label', 'Numero copie ' + p.name);
      input.addEventListener('change', () => {
        const newCopies = validateLabelCopies(input.value);
        if (newCopies === null) {
          input.value = String(copiesByCode.get(p.code) || 1);
          warning.textContent = 'Copie non valide: inserisci un numero intero da 1 a 20.';
          return;
        }
        copiesByCode.set(p.code, newCopies);
        renderPreview();
      });
      copiesLabel.appendChild(caption);
      copiesLabel.appendChild(input);
      line.appendChild(copiesLabel);
      frag.appendChild(line);
    }
    productList.appendChild(frag);
  }

  function renderPreview() {
    clearNode(grid);
    grid.classList.toggle('size-compact', sizeSelect.value === 'compact');
    printButton.disabled = true;

    if (catalogError) {
      warning.textContent = catalogError + ' · Correggi il Catalogo prima di stampare.';
      summary.textContent = 'Catalogo da verificare';
      return;
    }

    const plan = buildLabelPlan(products, selectedCodes, copiesByCode);
    summary.textContent = `${plan.total} etichette · ${plan.lines.length} articoli selezionati`;
    if (plan.total === 0) {
      warning.textContent = '';
      grid.appendChild(el('p', 'labels-preview-empty',
        'Seleziona uno o più articoli sopra per preparare i QR da stampare.'));
      return;
    }
    if (plan.overLimit) {
      warning.textContent = `Hai scelto ${plan.total} etichette. Massimo ${MAX_PRINT_LABELS} per stampa: riduci le copie o fai due stampe.`;
      grid.appendChild(el('p', 'labels-preview-empty', 'Riduci il numero di etichette per generare l’anteprima.'));
      return;
    }

    if (isDemoMode()) {
      warning.textContent = 'Modalità Demo attiva: esci dalla Demo nella Cassa prima di stampare etichette reali.';
      return;
    }

    try {
      const frag = document.createDocumentFragment();
      for (const { product, copies } of plan.lines) {
        for (let copy = 0; copy < copies; copy++) {
          frag.appendChild(createLabelCard(product, showPrice.checked, showVariant.checked));
        }
      }
      grid.appendChild(frag);
      printButton.disabled = false;
      warning.textContent = showPrice.checked && plan.missingPrice
        ? `${plan.missingPrice} articoli senza prezzo di listino: i loro cartellini avranno solo nome e QR.`
        : '';
    } catch (error) {
      printButton.disabled = true;
      clearNode(grid);
      warning.textContent = 'Impossibile creare i codici QR: ' + (error.message || String(error));
    }
  }

  function renderAll() {
    renderProducts();
    renderPreview();
  }

  async function refreshCatalog({ automatic = false } = {}) {
    if (isDemoMode()) {
      setStatus('Modalità Demo attiva. Esci dalla Demo nella Cassa prima di preparare etichette reali.', 'warning');
      return;
    }
    const settings = store.getSettings();
    if (!isValidAppsScriptUrl(settings.apiUrl) || !settings.pin) {
      setStatus(products.length
        ? 'Catalogo salvato sul dispositivo · ' + lastUpdatedLabel() + '. Configura URL e PIN nella Cassa per aggiornare.'
        : 'Per caricare le etichette, collega prima la Cassa a Google Sheets nelle Impostazioni.', 'warning');
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setStatus(products.length
        ? 'Offline: puoi stampare i prodotti già salvati · ' + lastUpdatedLabel()
        : 'Offline e nessun prodotto salvato: torna online per aggiornare.', 'warning');
      return;
    }

    refreshButton.disabled = true;
    setStatus(automatic ? 'Controllo aggiornamenti del Catalogo...' : 'Aggiornamento Catalogo in corso...');
    try {
      const data = await api.fetchBootstrap(settings.apiUrl, settings.pin);
      store.saveCatalogState({
        products: data.products,
        markets: data.markets,
        paymentMethods: data.paymentMethods,
        recentSales: data.recentSales,
        spreadsheetName: data.spreadsheetName,
        lastSync: data.timestamp || new Date().toISOString()
      });
      loadCachedProducts();
      setStatus(`Catalogo aggiornato · ${products.length} articoli ART attivi · ${lastUpdatedLabel()}`, 'success');
    } catch (error) {
      setStatus(
        `Aggiornamento non riuscito: ${error.message || String(error)}. ` +
        (products.length ? 'Restano disponibili i dati salvati: controlla che siano aggiornati.' : 'Nessun dato stampabile in cache.'),
        'warning'
      );
    } finally {
      refreshButton.disabled = false;
    }
  }

  catalogSelect.addEventListener('change', renderAll);
  search.addEventListener('input', renderProducts);
  sizeSelect.addEventListener('change', renderPreview);
  showPrice.addEventListener('change', renderPreview);
  showVariant.addEventListener('change', renderPreview);

  selectVisibleButton.addEventListener('click', () => {
    for (const p of visibleProducts()) {
      selectedCodes.add(p.code);
      if (!copiesByCode.has(p.code)) copiesByCode.set(p.code, 1);
    }
    renderAll();
  });
  clearSelectionButton.addEventListener('click', () => {
    selectedCodes.clear();
    renderAll();
  });
  refreshButton.addEventListener('click', () => refreshCatalog());
  printButton.addEventListener('click', () => {
    if (!printButton.disabled) window.print();
  });

  loadCachedProducts();
  setStatus(products.length
    ? 'Catalogo locale · ' + lastUpdatedLabel()
    : 'Nessun articolo ART salvato sul dispositivo.');
  void refreshCatalog({ automatic: true });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLabelsPage);
  } else {
    initLabelsPage();
  }
}
