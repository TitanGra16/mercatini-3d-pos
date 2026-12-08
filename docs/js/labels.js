/**
 * Generatore etichette QR 100% offline basato su qrcode-generator (vendored).
 * Costruisce SVG vettoriali sicuri con createElementNS (zero innerHTML).
 */
import { createStore } from './store.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Crea un nodo SVG vettoriale per il testo QR fornito usando window.qrcode.
 */
export function buildQrSvg(text, qrFactory = globalThis.qrcode) {
  if (typeof qrFactory !== 'function') {
    throw new Error('Libreria qrcode non caricata.');
  }
  const qr = qrFactory(0, 'M');
  qr.addData(String(text));
  qr.make();

  const count = qr.getModuleCount();
  const margin = 2;
  const total = count + margin * 2;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${total} ${total}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `QR ${text}`);
  svg.setAttribute('shape-rendering', 'crispEdges');

  const bg = document.createElementNS(SVG_NS, 'rect');
  bg.setAttribute('width', String(total));
  bg.setAttribute('height', String(total));
  bg.setAttribute('fill', '#ffffff');
  svg.appendChild(bg);

  const pathParts = [];
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) {
        pathParts.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }

  const pathEl = document.createElementNS(SVG_NS, 'path');
  pathEl.setAttribute('d', pathParts.join(''));
  pathEl.setAttribute('fill', '#111111');
  svg.appendChild(pathEl);

  return svg;
}

function formatEur(val) {
  if (val === null || val === undefined || val === '' || isNaN(Number(val))) return '';
  return Number(val).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
}

function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function initLabelsPage() {
  if (typeof document === 'undefined') return;

  const store = createStore();
  const { products } = store.getCatalogState();

  const catSelect = document.getElementById('filter-category');
  const searchInput = document.getElementById('filter-search');
  const copiesInput = document.getElementById('input-copies');
  const sizeSelect = document.getElementById('select-size');
  const priceToggle = document.getElementById('toggle-price');
  const summaryEl = document.getElementById('labels-summary');
  const gridEl = document.getElementById('labels-grid');
  const printBtn = document.getElementById('btn-print');
  if (!gridEl || !catSelect) return;

  const categories = [...new Set(products.map((p) => p.category).filter(Boolean))];
  for (const cat of categories) {
    const opt = document.createElement('option');
    opt.value = cat;
    opt.textContent = cat;
    catSelect.appendChild(opt);
  }

  function render() {
    clearNode(gridEl);
    gridEl.classList.toggle('size-compact', sizeSelect.value === 'compact');

    const selectedCat = catSelect.value;
    const query = searchInput.value.trim().toLowerCase();
    const copies = Math.max(1, Math.min(20, Math.round(Number(copiesInput.value) || 1)));
    const showPrice = priceToggle.checked;

    const filtered = products.filter((p) => {
      if (selectedCat !== 'Tutti' && p.category !== selectedCat) return false;
      if (!query) return true;
      return (
        String(p.code).toLowerCase().includes(query) ||
        String(p.name).toLowerCase().includes(query)
      );
    });

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state labels-empty';
      empty.textContent = products.length === 0
        ? 'Catalogo vuoto in cache: torna alla Cassa, configura la connessione o avvia la Demo.'
        : 'Nessun articolo corrisponde ai filtri.';
      gridEl.appendChild(empty);
      summaryEl.textContent = '0 etichette pronte';
      return;
    }

    let totalRendered = 0;
    const frag = document.createDocumentFragment();

    for (const product of filtered) {
      for (let i = 0; i < copies; i++) {
        const card = document.createElement('article');
        card.className = 'qr-label-card';

        const brandEl = document.createElement('div');
        brandEl.className = 'qr-label-brand';
        const brandSpan = document.createElement('span');
        brandSpan.textContent = 'Inventía';
        const starSvg = document.createElementNS(SVG_NS, 'svg');
        starSvg.setAttribute('viewBox', '0 0 24 24');
        starSvg.setAttribute('fill', 'currentColor');
        starSvg.setAttribute('aria-hidden', 'true');
        starSvg.setAttribute('class', 'qr-label-star');
        const starPath = document.createElementNS(SVG_NS, 'path');
        starPath.setAttribute('d', 'M12 2C12.6 8.2 13.8 9.4 20 10C13.8 10.6 12.6 11.8 12 18C11.4 11.8 10.2 10.6 4 10C10.2 9.4 11.4 8.2 12 2Z');
        starSvg.appendChild(starPath);
        brandEl.appendChild(brandSpan);
        brandEl.appendChild(starSvg);
        card.appendChild(brandEl);

        const svgWrap = document.createElement('div');
        svgWrap.className = 'qr-svg-wrap';
        svgWrap.appendChild(buildQrSvg(product.code));
        card.appendChild(svgWrap);

        const codeEl = document.createElement('div');
        codeEl.className = 'qr-label-code';
        codeEl.textContent = product.code;
        card.appendChild(codeEl);

        const nameEl = document.createElement('div');
        nameEl.className = 'qr-label-name';
        nameEl.textContent = product.name || product.code;
        card.appendChild(nameEl);

        if (showPrice) {
          const priceStr = formatEur(product.price);
          if (priceStr) {
            const priceEl = document.createElement('div');
            priceEl.className = 'qr-label-price';
            priceEl.textContent = priceStr;
            card.appendChild(priceEl);
          }
        }

        frag.appendChild(card);
        totalRendered++;
      }
    }

    gridEl.appendChild(frag);
    summaryEl.textContent = `${totalRendered} etichette pronte (${filtered.length} articoli × ${copies})`;
  }

  catSelect.addEventListener('change', render);
  searchInput.addEventListener('input', render);
  copiesInput.addEventListener('input', render);
  sizeSelect.addEventListener('change', render);
  priceToggle.addEventListener('change', render);
  printBtn.addEventListener('click', () => window.print());

  render();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLabelsPage);
  } else {
    initLabelsPage();
  }
}
