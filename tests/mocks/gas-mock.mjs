/**
 * In-memory mock del runtime Google Apps Script per testare apps-script/Code.gs
 * riproducendo la struttura esatta del foglio "Gestione Mercatini 3D".
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

class MockRange {
  constructor(sheet, row, col, numRows = 1, numCols = 1) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows;
    this.numCols = numCols;
  }

  getValue() {
    return this.sheet.getCellValue(this.row, this.col);
  }

  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const line = [];
      for (let c = 0; c < this.numCols; c++) {
        line.push(this.sheet.getCellValue(this.row + r, this.col + c));
      }
      out.push(line);
    }
    return out;
  }

  setValue(val) {
    this.sheet.setCellValue(this.row, this.col, val);
    return this;
  }

  setValues(matrix) {
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < matrix[r].length; c++) {
        this.sheet.setCellValue(this.row + r, this.col + c, matrix[r][c]);
      }
    }
    return this;
  }

  getFormula() {
    return this.sheet.getCellFormula(this.row, this.col) || '';
  }

  getFormulas() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const line = [];
      for (let c = 0; c < this.numCols; c++) {
        line.push(this.sheet.getCellFormula(this.row + r, this.col + c) || '');
      }
      out.push(line);
    }
    return out;
  }

  setFormula(formula) {
    this.sheet.setCellFormula(this.row, this.col, formula);
    return this;
  }

  clearContent() {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) {
        this.sheet.clearCellValue(this.row + r, this.col + c);
      }
    }
    return this;
  }

  copyTo(destRange, copyPasteType) {
    for (let r = 0; r < destRange.numRows; r++) {
      for (let c = 0; c < destRange.numCols; c++) {
        const srcRow = this.row + (r % this.numRows);
        const srcCol = this.col + (c % this.numCols);
        const dstRow = destRange.row + r;
        const dstCol = destRange.col + c;
        if (copyPasteType === 'PASTE_NORMAL') {
          const f = this.sheet.getCellFormula(srcRow, srcCol);
          if (f) this.sheet.setCellFormula(dstRow, dstCol, f);
        } else if (copyPasteType === 'PASTE_DATA_VALIDATION') {
          const dv = this.sheet.validations.get(`${srcRow}:${srcCol}`);
          if (dv) this.sheet.validations.set(`${dstRow}:${dstCol}`, dv);
        }
      }
    }
  }
}

export class MockSheet {
  constructor(name) {
    this.name = name;
    this.cells = new Map();       // "r:c" -> value
    this.formulas = new Map();    // "r:c" -> formula string
    this.validations = new Map(); // "r:c" -> validation rule
    this.maxRow = 0;
  }

  key(r, c) {
    return `${r}:${c}`;
  }

  getCellValue(r, c) {
    const val = this.cells.get(this.key(r, c));
    return val === undefined ? '' : val;
  }

  setCellValue(r, c, val) {
    const k = this.key(r, c);
    // Se si sovrascrive una cella con formula, rimuove la formula (così i test beccano subito errori!)
    if (this.formulas.has(k)) {
      this.formulas.delete(k);
    }
    this.cells.set(k, val);
    if (r > this.maxRow) this.maxRow = r;
  }

  clearCellValue(r, c) {
    const k = this.key(r, c);
    if (this.formulas.has(k)) {
      this.formulas.delete(k);
    }
    this.cells.delete(k);
  }

  setCellFormula(r, c, formula) {
    this.formulas.set(this.key(r, c), formula);
    if (r > this.maxRow) this.maxRow = r;
  }

  getCellFormula(r, c) {
    return this.formulas.get(this.key(r, c)) || null;
  }

  getLastRow() {
    return this.maxRow;
  }

  insertRowsBefore(beforeRow, count) {
    const shiftMap = (map) => {
      const next = new Map();
      for (const [k, v] of map.entries()) {
        const [r, c] = k.split(':').map(Number);
        const newR = r >= beforeRow ? r + count : r;
        next.set(`${newR}:${c}`, v);
      }
      return next;
    };
    this.cells = shiftMap(this.cells);
    this.formulas = shiftMap(this.formulas);
    this.validations = shiftMap(this.validations);
    this.maxRow += count;
  }

  getRange(rowOrA1, col, numRows = 1, numCols = 1) {
    if (typeof rowOrA1 === 'string') {
      const match = rowOrA1.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/i);
      if (!match) throw new Error(`Range A1 non supportato nel mock: ${rowOrA1}`);
      const c1 = colToIndex(match[1]);
      const r1 = Number(match[2]);
      const c2 = match[3] ? colToIndex(match[3]) : c1;
      const r2 = match[4] ? Number(match[4]) : r1;
      return new MockRange(this, r1, c1, r2 - r1 + 1, c2 - c1 + 1);
    }
    return new MockRange(this, rowOrA1, col, numRows, numCols);
  }
}

function colToIndex(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n;
}

export function createGasTestEnv({ pin = '482910', salesRows = 300 } = {}) {
  const sheets = new Map();

  // 1. Catalogo & Magazzino (righe 6..125, TOTALI a 126)
  const catalogo = new MockSheet('Catalogo & Magazzino');
  const sampleProducts = [
    [6, '3D-001', 'Bradipo Articolato', 'Mini Animali Articolati', 'PLA', 'Grigio / Azzurro', 3, 9, 6, 3, 4, 'Ristampare'],
    [7, '3D-002', 'Camaleonte Flexi', 'Mini Animali Articolati', 'PLA', 'Verde', 3, 12, 0, 12, 4, 'Disponibile'],
    [8, '3D-003', 'Apina (BabyBee)', 'Mini Animali Articolati', 'PLA Silk / Multicolore', 'Giallo / Nero', '', '', 0, '', 4, 'Da inserire'],
    [9, '3D-004', 'Squalo Articolato', 'Mini Animali Articolati', 'PLA', 'Blu', 3, 10, 0, 10, 4, 'Disponibile']
  ];
  for (const [r, code, name, cat, mat, variant, price, prod, sold, rem, minS, status] of sampleProducts) {
    catalogo.setCellValue(r, 1, code);
    catalogo.setCellValue(r, 2, name);
    catalogo.setCellValue(r, 3, cat);
    catalogo.setCellValue(r, 4, mat);
    catalogo.setCellValue(r, 5, variant);
    catalogo.setCellValue(r, 10, price);
    catalogo.setCellValue(r, 12, prod);
    catalogo.setCellValue(r, 13, sold);
    catalogo.setCellValue(r, 14, rem);
    catalogo.setCellValue(r, 15, minS);
    catalogo.setCellValue(r, 16, status);
  }
  catalogo.setCellValue(126, 1, 'TOTALI');
  sheets.set('Catalogo & Magazzino', catalogo);

  // 2. Registro Vendite (righe 5..(5+salesRows-1), TOTALI alla riga successiva)
  const vendite = new MockSheet('Registro Vendite');
  const venditeEndRow = 5 + salesRows - 1;
  const venditeTotalRow = venditeEndRow + 1;
  for (let r = 5; r <= venditeEndRow; r++) {
    vendite.setCellFormula(r, 4, `=IF(C${r}="","",INDEX(...))`);
    vendite.setCellFormula(r, 5, `=IF(C${r}="","",INDEX(...))`);
    vendite.setCellFormula(r, 7, `=IF(C${r}="","",INDEX(...))`);
    vendite.setCellFormula(r, 9, `=IF(C${r}="","",N(F${r})*N(G${r})-N(H${r}))`);
    vendite.setCellFormula(r, 10, `=IF(C${r}="","",N(F${r})*INDEX(...))`);
    vendite.setCellFormula(r, 11, `=IF(C${r}="","",I${r}-J${r})`);
    vendite.validations.set(`${r}:12`, "'Costi & Parametri'!$F$6:$F$10");
  }
  // Riga 5 già compilata come nel foglio reale
  vendite.setCellValue(5, 3, '3D-001');
  vendite.setCellValue(5, 6, 6);
  vendite.setCellValue(5, 8, 0);
  vendite.setCellValue(5, 12, 'Contanti');
  vendite.setCellValue(venditeTotalRow, 1, 'TOTALI');
  sheets.set('Registro Vendite', vendite);

  // 3. Mercatini & Spese (righe 5..44, TOTALI MERCATINI a 45)
  const mercatini = new MockSheet('Mercatini & Spese');
  for (let r = 5; r <= 44; r++) {
    mercatini.setCellFormula(r, 6, `=IF(A${r}="","",N(D${r})+N(E${r}))`);
    mercatini.setCellFormula(r, 7, `=IF(A${r}="","",SUMIF(...))`);
    mercatini.setCellFormula(r, 8, `=IF(A${r}="","",SUMIF(...))`);
  }
  mercatini.setCellValue(5, 1, 'Mercatino Natale 2026');
  mercatini.setCellValue(5, 2, new Date(2026, 11, 8));
  mercatini.setCellValue(5, 3, 'Piazza Duomo');
  mercatini.setCellValue(45, 1, 'TOTALI MERCATINI');
  sheets.set('Mercatini & Spese', mercatini);

  // 4. Costi & Parametri (metodi pagamento in F6:F10)
  const parametri = new MockSheet('Costi & Parametri');
  ['Contanti', 'POS / Carta', 'Satispay', 'Bonifico', 'Altro'].forEach((m, idx) => {
    parametri.setCellValue(6 + idx, 6, m);
  });
  sheets.set('Costi & Parametri', parametri);

  // Script Properties mock
  const propsStore = new Map();
  if (pin !== null) {
    propsStore.set('API_PIN', pin);
  }

  // LockService mock con contatori per verificare rilascio garantito
  const lockStats = { acquired: 0, released: 0, currentlyHeld: false };

  // Simula ricalcolo formule di Catalogo & Magazzino e Registro Vendite al flush()
  function recalculateFormulas() {
    const nameByCode = new Map();
    for (let r = 6; r <= 125; r++) {
      const code = String(catalogo.getCellValue(r, 1) || '').trim().toUpperCase();
      if (code) nameByCode.set(code, String(catalogo.getCellValue(r, 2) || '').trim());
    }

    const totalRow = (() => {
      for (let r = vendite.getLastRow(); r >= 5; r--) {
        if (String(vendite.getCellValue(r, 1)).trim().toUpperCase() === 'TOTALI') return r;
      }
      return venditeTotalRow;
    })();
    const soldByCode = new Map();
    for (let r = 5; r < totalRow; r++) {
      const code = String(vendite.getCellValue(r, 3) || '').trim().toUpperCase();
      // Ricalcola D solo se la cella contiene davvero una formula (come Google Sheets!)
      if (vendite.getCellFormula(r, 4)) {
        const computedName = code ? (nameByCode.get(code) || 'Codice non trovato') : '';
        vendite.cells.set(vendite.key(r, 4), computedName);
      }
      if (!code) continue;
      const qty = Number(vendite.getCellValue(r, 6) || 0);
      soldByCode.set(code, (soldByCode.get(code) || 0) + qty);
    }
    for (let r = 6; r <= 125; r++) {
      const code = String(catalogo.getCellValue(r, 1) || '').trim().toUpperCase();
      if (!code) continue;
      const sold = soldByCode.get(code) || 0;
      catalogo.setCellValue(r, 13, sold);
      const prod = catalogo.getCellValue(r, 12);
      if (prod !== '' && prod !== null && prod !== undefined) {
        catalogo.setCellValue(r, 14, Number(prod) - sold);
      }
    }
  }

  const logs = [];
  const sandbox = {
    SpreadsheetApp: {
      CopyPasteType: {
        PASTE_NORMAL: 'PASTE_NORMAL',
        PASTE_FORMAT: 'PASTE_FORMAT',
        PASTE_DATA_VALIDATION: 'PASTE_DATA_VALIDATION'
      },
      getActiveSpreadsheet: () => ({
        getName: () => 'Gestione Mercatini 3D (Test)',
        getSheetByName: (name) => sheets.get(name) || null
      }),
      flush: () => recalculateFormulas()
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (propsStore.has(k) ? propsStore.get(k) : null),
        setProperty: (k, v) => propsStore.set(k, String(v))
      })
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: () => {
          lockStats.acquired++;
          lockStats.currentlyHeld = true;
        },
        releaseLock: () => {
          if (lockStats.currentlyHeld) {
            lockStats.released++;
            lockStats.currentlyHeld = false;
          }
        }
      })
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (content) => ({
        content,
        mimeType: null,
        setMimeType(mt) {
          this.mimeType = mt;
          return this;
        },
        getContent() {
          return this.content;
        }
      })
    },
    Utilities: {
      formatDate: (d, _tz, _fmt) => {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
      }
    },
    Session: {
      getScriptTimeZone: () => 'Europe/Rome'
    },
    Logger: {
      log: (msg) => logs.push(String(msg))
    }
  };

  const codePath = path.resolve(process.cwd(), 'apps-script/Code.gs');
  const source = fs.readFileSync(codePath, 'utf8');
  const context = vm.createContext(sandbox);
  vm.runInContext(source, context, { filename: 'apps-script/Code.gs' });

  function callGet(parameter = {}) {
    const res = context.doGet({ parameter });
    return JSON.parse(res.getContent());
  }

  function callPost(payloadObjOrRaw) {
    const contents = typeof payloadObjOrRaw === 'string'
      ? payloadObjOrRaw
      : JSON.stringify(payloadObjOrRaw);
    const res = context.doPost({ postData: { contents } });
    return JSON.parse(res.getContent());
  }

  return {
    context,
    sheets,
    propsStore,
    lockStats,
    logs,
    callGet,
    callPost
  };
}
