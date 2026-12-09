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
        const value = matrix[r][c];
        if (typeof value === 'string' && value.startsWith('=')) {
          this.sheet.setCellFormula(this.row + r, this.col + c, value);
        } else {
          this.sheet.setCellValue(this.row + r, this.col + c, value);
        }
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
        if (copyPasteType === 'PASTE_NORMAL' || copyPasteType === 'PASTE_FORMULA') {
          const f = this.sheet.getCellFormula(srcRow, srcCol);
          if (f) {
            const deltaRow = dstRow - srcRow;
            const adjusted = f.replace(/(\$?[A-Z]+)(\$?)(\d+)/g, (m, colPart, rowDollar, rowDigits) => {
              if (rowDollar === '$') return m;
              return `${colPart}${Number(rowDigits) + deltaRow}`;
            });
            this.sheet.setCellFormula(dstRow, dstCol, adjusted);
          }
        } else if (copyPasteType === 'PASTE_DATA_VALIDATION') {
          const dv = this.sheet.validations.get(`${srcRow}:${srcCol}`);
          if (dv) this.sheet.validations.set(`${dstRow}:${dstCol}`, dv);
        }
      }
    }
  }
}

function hasInvalidLocaleSeparator(formula, locale) {
  const stripped = String(formula || '')
    .replace(/"[^"]*"/g, '""')
    .replace(/'[^']*'/g, "''");
  const isDotDecimal = /^(en|ja|zh|ko|he|ar|th|hi|ms|fil)/i.test(String(locale || 'it_IT'));
  if (!isDotDecimal && stripped.includes(',')) {
    return true; // In it_IT la virgola non quotata genera #ERROR! (Formula parse error)
  }
  return false;
}

export class MockSheet {
  constructor(name, locale = 'it_IT', maxCol = 26) {
    this.name = name;
    this.locale = locale;
    this.cells = new Map();       // "r:c" -> value
    this.formulas = new Map();    // "r:c" -> formula string
    this.validations = new Map(); // "r:c" -> validation rule
    this.maxRow = 0;
    this.maxCol = maxCol;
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
    if (c > this.maxCol) this.maxCol = c;
  }

  clearCellValue(r, c) {
    const k = this.key(r, c);
    if (this.formulas.has(k)) {
      this.formulas.delete(k);
    }
    this.cells.delete(k);
  }

  setCellFormula(r, c, formula) {
    const k = this.key(r, c);
    this.formulas.set(k, formula);
    if (hasInvalidLocaleSeparator(formula, this.locale)) {
      this.cells.set(k, '#ERROR!');
    } else if (this.cells.get(k) === '#ERROR!') {
      this.cells.set(k, '');
    }
    if (r > this.maxRow) this.maxRow = r;
    if (c > this.maxCol) this.maxCol = c;
  }

  getCellFormula(r, c) {
    return this.formulas.get(this.key(r, c)) || null;
  }

  getLastRow() {
    return this.maxRow;
  }

  appendRow(rowValues) {
    const next = this.maxRow + 1;
    rowValues.forEach((v, i) => this.setCellValue(next, i + 1, v));
    return this;
  }

  hideSheet() { this.hidden = true; return this; }
  hideColumns(col) { this.hiddenColumn = col; return this; }

  getMaxColumns() {
    return this.maxCol;
  }

  insertColumnAfter(afterCol) {
    const shiftMap = (map) => {
      const next = new Map();
      for (const [k, v] of map.entries()) {
        const [r, c] = k.split(':').map(Number);
        const newC = c > afterCol ? c + 1 : c;
        next.set(`${r}:${newC}`, v);
      }
      return next;
    };
    this.cells = shiftMap(this.cells);
    this.formulas = shiftMap(this.formulas);
    this.validations = shiftMap(this.validations);
    this.maxCol += 1;
    return this;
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
      if (c2 > this.maxCol) {
        throw new Error(`Exception: Those columns are out of bounds (requested col ${c2}, maxCol ${this.maxCol})`);
      }
      return new MockRange(this, r1, c1, r2 - r1 + 1, c2 - c1 + 1);
    }
    if (col + numCols - 1 > this.maxCol) {
      throw new Error(`Exception: Those columns are out of bounds (requested col ${col + numCols - 1}, maxCol ${this.maxCol})`);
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

function formatInTz(date, timeZone, fmt) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  if (fmt === 'HH:mm') return `${map.hour}:${map.minute}`;
  return `${map.year}-${map.month}-${map.day}`;
}

function parseInTz(str, timeZone) {
  const m = String(str).match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}):(\d{2}):(\d{2}))?/);
  if (!m) return new Date(str);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const hh = Number(m[4] || 0);
  const mm = Number(m[5] || 0);
  const ss = Number(m[6] || 0);
  // Trova l'istante UTC che formattato in `timeZone` corrisponde esattamente a y-mo-d hh:mm:ss
  const utcGuess = Date.UTC(y, mo - 1, d, hh, mm, ss);
  const probe = new Date(utcGuess);
  const tzParts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(probe);
  const tzMap = Object.fromEntries(tzParts.map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(
    Number(tzMap.year),
    Number(tzMap.month) - 1,
    Number(tzMap.day),
    Number(tzMap.hour),
    Number(tzMap.minute),
    Number(tzMap.second)
  );
  return new Date(utcGuess - (asUtc - utcGuess));
}

export function createGasTestEnv({
  pin = '482910',
  salesRows = 303,
  locale = 'it_IT',
  spreadsheetTz = 'Europe/Rome',
  scriptTz = 'Europe/Rome',
  journalReady = true
} = {}) {
  const sep = /^(en|ja|zh|ko)/i.test(locale) ? ',' : ';';
  const sheets = new Map();

  // 1. Catalogo (righe 6..125, TOTALI a 126, 20 colonne A..T come il foglio originale)
  const catalogo = new MockSheet('Catalogo', locale, 21);
  const sampleProducts = [
    [6, 'ART-001', 'Bradipo Articolato', 'Mini Animali Articolati', 'PLA', 'Grigio / Azzurro', 3, 9, 6, 3, 4, 'Ristampare'],
    [7, 'ART-002', 'Camaleonte Flexi', 'Mini Animali Articolati', 'PLA', 'Verde', 3, 12, 0, 12, 4, 'Disponibile'],
    [8, 'ART-003', 'Apina (BabyBee)', 'Mini Animali Articolati', 'PLA Silk / Multicolore', 'Giallo / Nero', '', '', 0, '', 4, 'Da inserire'],
    [9, 'ART-004', 'Squalo Articolato', 'Mini Animali Articolati', 'PLA', 'Blu', 3, 10, 0, 10, 4, 'Disponibile']
  ];
  for (const [r, code, name, cat, mat, variant, price, prod, sold, rem, minS, status] of sampleProducts) {
    catalogo.setCellValue(r, 1, code);
    catalogo.setCellValue(r, 2, name);
    catalogo.setCellValue(r, 3, cat);
    catalogo.setCellValue(r, 4, mat);
    catalogo.setCellValue(r, 5, variant);
    catalogo.setCellFormula(r, 9, `=IF(A${r}=""${sep}""${sep}0.02)`);
    catalogo.setCellValue(r, 10, price);
    catalogo.setCellValue(r, 12, prod);
    catalogo.setCellFormula(r, 13, `=IF(A${r}=""${sep}""${sep}SUMIF('Registro Vendite'!$C$5:$C$304${sep}A${r}${sep}'Registro Vendite'!$F$5:$F$304))`);
    catalogo.cells.set(catalogo.key(r, 13), sold);
    catalogo.setCellValue(r, 14, rem);
    catalogo.setCellValue(r, 15, minS);
    catalogo.setCellValue(r, 16, status);
    catalogo.setCellValue(r, 21, 'Sì');
  }
  catalogo.setCellValue(116, 1, 'TOTALI');
  sheets.set('Catalogo', catalogo);

  // Le scorte verificate sono SOLO nel nuovo Magazzino.
  const magazzino = new MockSheet('Magazzino', locale, 10);
  sampleProducts.forEach(([row,code,name,, , , , , ,remaining,min, status]) => {
    magazzino.setCellValue(row,1,code);
    magazzino.setCellValue(row,2,name);
    if (remaining !== '') magazzino.setCellValue(row,3,remaining);
    magazzino.setCellValue(row,5,0);
    if (remaining !== '') magazzino.setCellValue(row,6,remaining);
    magazzino.setCellValue(row,7,min);
    magazzino.setCellValue(row,8,status);
  });
  sheets.set('Magazzino', magazzino);

  // 2. Registro Vendite (righe 5..(5+salesRows-1), TOTALI alla riga successiva)
  const vendite = new MockSheet('Registro Vendite', locale);
  const venditeEndRow = 5 + salesRows - 1;
  const venditeTotalRow = venditeEndRow + 1;
  for (let r = 5; r <= venditeEndRow; r++) {
    vendite.setCellFormula(r, 4, `=IF(C${r}=""${sep}""${sep}INDEX('Catalogo'!$B$6:$B$125${sep}MATCH(C${r}${sep}'Catalogo'!$A$6:$A$125${sep}0)))`);
    vendite.setCellFormula(r, 5, `=IF(C${r}=""${sep}""${sep}INDEX('Catalogo'!$C$6:$C$125${sep}MATCH(C${r}${sep}'Catalogo'!$A$6:$A$125${sep}0)))`);
    vendite.setCellFormula(r, 7, `=IF(C${r}=""${sep}""${sep}N(INDEX('Catalogo'!$J$6:$J$125${sep}MATCH(C${r}${sep}'Catalogo'!$A$6:$A$125${sep}0))))`);
    vendite.setCellFormula(r, 9, `=IF(C${r}=""${sep}""${sep}N(F${r})*N(G${r})-N(H${r}))`);
    vendite.setCellFormula(r, 10, `=IF(C${r}=""${sep}""${sep}N(F${r})*0.02)`);
    vendite.setCellFormula(r, 11, `=IF(C${r}=""${sep}""${sep}I${r}-J${r})`);
    vendite.validations.set(`${r}:12`, "'Costi & Parametri'!$F$6:$F$10");
  }
  // Riga 5 storica: non deve MAI essere toccata dalle nuove registrazioni.
  vendite.setCellValue(5, 3, 'ART-001');
  vendite.setCellValue(5, 4, 'Bradipo Articolato');
  vendite.setCellValue(5, 6, 6);
  vendite.setCellValue(5, 7, 3);
  vendite.setCellValue(5, 8, 0);
  vendite.setCellValue(5, 12, 'Contanti');
  vendite.setCellValue(venditeTotalRow, 1, 'TOTALI');
  if (journalReady) vendite.setCellValue(4,14,'ID transazione [AUTO]');
  sheets.set('Registro Vendite', vendite);
  if (journalReady) {
    const journal = new MockSheet('Transazioni POS [AUTO]', locale, 5);
    ['Data operazione','ID transazione','Evento','Riga vendita','Codice articolo']
      .forEach((v,i)=>journal.setCellValue(1,i+1,v));
    sheets.set('Transazioni POS [AUTO]',journal);
  }

  // 3. Mercatini & Spese (righe 5..44, TOTALI MERCATINI a 45)
  const mercatini = new MockSheet('Mercatini & Spese', locale);
  for (let r = 5; r <= 44; r++) {
    mercatini.setCellFormula(r, 6, `=IF(A${r}=""${sep}""${sep}N(D${r})+N(E${r}))`);
    mercatini.setCellFormula(r, 7, `=IF(A${r}=""${sep}""${sep}SUMIF('Registro Vendite'!$B$5:$B$304${sep}A${r}${sep}'Registro Vendite'!$F$5:$F$304))`);
    mercatini.setCellFormula(r, 8, `=IF(A${r}=""${sep}""${sep}SUMIF('Registro Vendite'!$B$5:$B$304${sep}A${r}${sep}'Registro Vendite'!$I$5:$I$304))`);
    mercatini.setCellFormula(r, 9, `=IF(A${r}=""${sep}""${sep}SUMIF('Registro Vendite'!$B$5:$B$304${sep}A${r}${sep}'Registro Vendite'!$J$5:$J$304))`);
    mercatini.setCellFormula(r, 10, `=IF(A${r}=""${sep}""${sep}H${r}-I${r}-F${r})`);
    mercatini.setCellFormula(r, 11, `=IF(A${r}=""${sep}""${sep}IFERROR(J${r}/H${r}${sep}0))`);
  }
  mercatini.setCellValue(5, 1, 'Mercatino Natale 2026');
  mercatini.setCellValue(5, 2, parseInTz('2026-12-08 00:00:00', spreadsheetTz));
  mercatini.setCellValue(5, 3, 'Piazza Duomo');
  mercatini.setCellValue(45, 1, 'TOTALI MERCATINI');
  sheets.set('Mercatini & Spese', mercatini);

  // 4. Costi & Parametri (metodi pagamento in F6:F10)
  const parametri = new MockSheet('Costi & Parametri', locale);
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

  // Simula ricalcolo formule di Catalogo e Registro Vendite al flush()
  function recalculateFormulas() {
    const prodByCode = new Map();
    for (let r = 6; r <= 115; r++) {
      const code = String(catalogo.getCellValue(r, 1) || '').trim().toUpperCase();
      if (code) {
        prodByCode.set(code, {
          name: String(catalogo.getCellValue(r, 2) || '').trim(),
          cat: String(catalogo.getCellValue(r, 3) || '').trim(),
          price: Number(catalogo.getCellValue(r, 10) || 0)
        });
      }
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
      // Ricalcola colonne formula solo se la formula è valida (non #ERROR! di sintassi)
      for (const fc of [4, 5, 7, 9, 10, 11]) {
        const f = vendite.getCellFormula(r, fc);
        if (!f) continue;
        if (hasInvalidLocaleSeparator(f, locale)) {
          vendite.cells.set(vendite.key(r, fc), '#ERROR!');
          continue;
        }
        if (!code) {
          vendite.cells.set(vendite.key(r, fc), '');
          continue;
        }
        const info = prodByCode.get(code);
        const qty = Number(vendite.getCellValue(r, 6) || 0);
        const disc = Number(vendite.getCellValue(r, 8) || 0);
        if (fc === 4) vendite.cells.set(vendite.key(r, 4), info ? info.name : 'Codice non trovato');
        else if (fc === 5) vendite.cells.set(vendite.key(r, 5), info ? info.cat : '');
        else if (fc === 7) vendite.cells.set(vendite.key(r, 7), info ? info.price : 0);
        else if (fc === 9) vendite.cells.set(vendite.key(r, 9), qty * Number(vendite.getCellValue(r,7) || 0) - disc);
        else if (fc === 10) vendite.cells.set(vendite.key(r, 10), qty * 0.02);
        else if (fc === 11) vendite.cells.set(vendite.key(r, 11), Number(vendite.getCellValue(r,9) || 0) - Number(vendite.getCellValue(r,10) || 0));
      }

      if (!code) continue;
      const qty = Number(vendite.getCellValue(r, 6) || 0);
      soldByCode.set(code, (soldByCode.get(code) || 0) + qty);
    }
    for (let r = 6; r <= 115; r++) {
      const code = String(catalogo.getCellValue(r, 1) || '').trim().toUpperCase();
      if (!code) continue;
      const sold = soldByCode.get(code) || 0;
      catalogo.cells.set(catalogo.key(r, 13), sold);
      const prod = catalogo.getCellValue(r, 12);
      if (prod !== '' && prod !== null && prod !== undefined) {
        const rem = Number(prod) - sold;
        catalogo.cells.set(catalogo.key(r, 14), rem);
        const minS = Number(catalogo.getCellValue(r, 15) || 0);
        const st = rem <= 0 ? 'Esaurito' : (rem <= minS ? 'Ristampare' : 'Disponibile');
        if (!catalogo.getCellFormula(r, 16) || !hasInvalidLocaleSeparator(catalogo.getCellFormula(r, 16), locale)) {
          catalogo.cells.set(catalogo.key(r, 16), st);
        }
      } else {
        catalogo.cells.set(catalogo.key(r, 14), '');
        if (!catalogo.getCellFormula(r, 16) || !hasInvalidLocaleSeparator(catalogo.getCellFormula(r, 16), locale)) {
          catalogo.cells.set(catalogo.key(r, 16), 'Da inserire');
        }
      }
    }
    // Il registro nuove vendite modifica solo le scorte di Magazzino.
    for (let r=6;r<=115;r++) {
      const code=String(magazzino.getCellValue(r,1) || '');
      if (!code) continue;
      let soldNew=0;
      for(let v=75;v<totalRow;v++) {
        if (String(vendite.getCellValue(v,3) || '').toUpperCase()===code) {
          soldNew+=Number(vendite.getCellValue(v,6) || 0);
        }
      }
      magazzino.cells.set(magazzino.key(r,5),soldNew);
      const count=magazzino.getCellValue(r,3);
      if (count === '') {
        magazzino.cells.set(magazzino.key(r,6),'');
        magazzino.cells.set(magazzino.key(r,8),'Da contare');
      } else {
        const avail=Number(count)+Number(magazzino.getCellValue(r,9)||0)+Number(magazzino.getCellValue(r,10)||0)-soldNew;
        magazzino.cells.set(magazzino.key(r,6),avail);
        const minimum=Number(magazzino.getCellValue(r,7)||0);
        magazzino.cells.set(magazzino.key(r,8),avail<0?'Verificare':avail===0?'Esaurito':avail<=minimum?'Ristampare':'Disponibile');
      }
    }
  }

  recalculateFormulas();

  const logs = [];
  const sandbox = {
    SpreadsheetApp: {
      CopyPasteType: {
        PASTE_NORMAL: 'PASTE_NORMAL',
        PASTE_FORMULA: 'PASTE_FORMULA',
        PASTE_FORMAT: 'PASTE_FORMAT',
        PASTE_DATA_VALIDATION: 'PASTE_DATA_VALIDATION'
      },
      getActiveSpreadsheet: () => ({
        getName: () => 'Gestione Mercatini 3D (Test)',
        getSpreadsheetLocale: () => locale,
        getSpreadsheetTimeZone: () => spreadsheetTz,
        getSheetByName: (name) => sheets.get(name) || null,
        insertSheet: (name) => {
          if (sheets.has(name)) throw new Error('Already exists');
          const sheet = new MockSheet(name,locale);
          sheets.set(name,sheet);
          return sheet;
        }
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
        tryLock: () => {
          lockStats.acquired++;
          lockStats.currentlyHeld = true;
          return true;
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
      formatDate: (d, tz, fmt) => formatInTz(d, tz || scriptTz, fmt),
      parseDate: (str, tz, _fmt) => parseInTz(str, tz || scriptTz)
    },
    Session: {
      getScriptTimeZone: () => scriptTz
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
      : JSON.stringify({clientSchema:'inventia-pos-v2',...payloadObjOrRaw});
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
