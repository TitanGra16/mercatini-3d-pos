/**
 * Mercatini 3D — Backend Google Apps Script
 * Calibrato sul foglio "Gestione Mercatini 3D":
 *  - Catalogo & Magazzino : righe 6..125 (TOTALI a riga 126)
 *  - Registro Vendite     : righe 5..304 (TOTALI a riga 305)
 *  - Mercatini & Spese    : righe 5..44  (TOTALI MERCATINI a riga 45)
 *  - Costi & Parametri    : metodi pagamento in F6:F10
 *
 * Endpoint Web App:
 *  - GET  ?pin=...                       -> catalogo, giacenze, mercatini, pagamenti, ultime vendite
 *  - GET  ?pin=...&action=ping           -> verifica connessione e PIN
 *  - POST { pin, sales: [...] }          -> registra una o più vendite (anche batch offline)
 *  - POST { pin, action: 'undoSale', ...}-> annulla una vendita pulendo solo le celle di input
 *  - POST { pin, action: 'addMarket', ...}-> aggiunge un nuovo mercatino in "Mercatini & Spese"
 */

const CONFIG = {
  SHEET_CATALOGO: 'Catalogo & Magazzino',
  CATALOGO_START_ROW: 6,
  CATALOGO_TOTAL_LABEL: 'TOTALI',

  SHEET_VENDITE: 'Registro Vendite',
  VENDITE_START_ROW: 5,
  VENDITE_TOTAL_LABEL: 'TOTALI',

  SHEET_MERCATINI: 'Mercatini & Spese',
  MERCATINI_START_ROW: 5,
  MERCATINI_TOTAL_LABEL: 'TOTALI MERCATINI',

  SHEET_PARAMETRI: 'Costi & Parametri',
  PAGAMENTI_RANGE: 'F6:F10',

  DEFAULT_PAYMENT: 'Contanti',
  PROP_API_PIN: 'API_PIN',
  PROP_TX_HISTORY: 'PROCESSED_TX_IDS',
  MAX_TX_HISTORY: 400,
  RECENT_SALES_LIMIT: 20,
  EXPAND_ROWS_CHUNK: 50,
  MAX_BATCH_SIZE: 200,
  MAX_QTY: 999,
  MAX_DISCOUNT: 10000,
  MAX_CODE_LEN: 32,
  MAX_MARKET_LEN: 80,
  MAX_PLACE_LEN: 80,
  MAX_NOTE_LEN: 250
};

/* ============================================================================
 * ENTRYPOINTS WEB APP
 * ============================================================================ */

function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const authError = checkPin_(params.pin);
    if (authError) {
      return jsonResponse_({ ok: false, error: authError });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const action = String(params.action || 'bootstrap').trim();

    if (action === 'ping') {
      return jsonResponse_({
        ok: true,
        action: 'ping',
        spreadsheetName: ss.getName(),
        timestamp: new Date().toISOString()
      });
    }

    return jsonResponse_({
      ok: true,
      timestamp: new Date().toISOString(),
      spreadsheetName: ss.getName(),
      products: readCatalog_(ss),
      markets: readMarkets_(ss),
      paymentMethods: readPaymentMethods_(ss),
      recentSales: readRecentSales_(ss, CONFIG.RECENT_SALES_LIMIT)
    });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, error: 'Body POST mancante.' });
    }

    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse_({ ok: false, error: 'JSON non valido nel body POST.' });
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return jsonResponse_({ ok: false, error: 'Payload JSON deve essere un oggetto.' });
    }

    const authError = checkPin_(payload.pin);
    if (authError) {
      return jsonResponse_({ ok: false, error: authError });
    }

    lock.waitLock(15000);

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const action = String(payload.action || 'recordSales').trim();

    if (action === 'recordSales') {
      const salesList = Array.isArray(payload.sales)
        ? payload.sales
        : (payload.sale ? [payload.sale] : []);

      if (salesList.length === 0) {
        return jsonResponse_({ ok: false, error: 'Nessuna vendita fornita.' });
      }
      if (salesList.length > CONFIG.MAX_BATCH_SIZE) {
        return jsonResponse_({
          ok: false,
          error: 'Batch troppo grande (massimo ' + CONFIG.MAX_BATCH_SIZE + ' vendite per richiesta).'
        });
      }

      const result = recordSales_(ss, salesList);
      SpreadsheetApp.flush();

      return jsonResponse_({
        ok: true,
        action: 'recordSales',
        timestamp: new Date().toISOString(),
        inserted: result.inserted,
        skippedDuplicates: result.skippedDuplicates,
        errors: result.errors,
        products: readCatalog_(ss),
        recentSales: readRecentSales_(ss, CONFIG.RECENT_SALES_LIMIT)
      });
    }

    if (action === 'undoSale') {
      const undoResult = undoSale_(ss, payload);
      SpreadsheetApp.flush();

      return jsonResponse_({
        ok: true,
        action: 'undoSale',
        timestamp: new Date().toISOString(),
        undone: undoResult,
        products: readCatalog_(ss),
        recentSales: readRecentSales_(ss, CONFIG.RECENT_SALES_LIMIT)
      });
    }

    if (action === 'addMarket') {
      const marketResult = addMarket_(ss, payload);
      SpreadsheetApp.flush();

      return jsonResponse_({
        ok: true,
        action: 'addMarket',
        timestamp: new Date().toISOString(),
        market: marketResult,
        markets: readMarkets_(ss)
      });
    }

    return jsonResponse_({ ok: false, error: 'Azione non supportata: ' + action });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  } finally {
    try {
      lock.releaseLock();
    } catch (_) {
      // Lock non acquisito: ignora
    }
  }
}

/* ============================================================================
 * LETTURA DATI (CATALOGO, MERCATINI, PAGAMENTI, ULTIME VENDITE)
 * ============================================================================ */

function readCatalog_(ss) {
  const sheet = getRequiredSheet_(ss, CONFIG.SHEET_CATALOGO);
  const totalRow = findTotalRow_(sheet, CONFIG.CATALOGO_START_ROW, CONFIG.CATALOGO_TOTAL_LABEL);
  const lastDataRow = totalRow > CONFIG.CATALOGO_START_ROW
    ? totalRow - 1
    : sheet.getLastRow();

  if (lastDataRow < CONFIG.CATALOGO_START_ROW) {
    return [];
  }

  const numRows = lastDataRow - CONFIG.CATALOGO_START_ROW + 1;
  // Colonne A (1) .. P (16)
  const values = sheet.getRange(CONFIG.CATALOGO_START_ROW, 1, numRows, 16).getValues();
  const products = [];

  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const code = String(row[0] || '').trim();
    if (!code) continue;

    products.push({
      row: CONFIG.CATALOGO_START_ROW + i,
      code: code,
      name: String(row[1] || '').trim(),
      category: String(row[2] || '').trim(),
      material: String(row[3] || '').trim(),
      variant: String(row[4] || '').trim(),
      price: toNullableNumber_(row[9]),      // Col J: Prezzo Vendita (€)
      produced: toNullableNumber_(row[11]),  // Col L: Qtà Prodotta
      sold: toNumber_(row[12], 0),           // Col M: Qtà Venduta
      remaining: toNullableNumber_(row[13]), // Col N: Rimanenti
      minStock: toNullableNumber_(row[14]),  // Col O: Scorta Min.
      stockStatus: String(row[15] || '').trim() // Col P: Stato Scorta
    });
  }

  return products;
}

function readMarkets_(ss) {
  const sheet = getRequiredSheet_(ss, CONFIG.SHEET_MERCATINI);
  const totalRow = findTotalRow_(sheet, CONFIG.MERCATINI_START_ROW, CONFIG.MERCATINI_TOTAL_LABEL);
  const lastDataRow = totalRow > CONFIG.MERCATINI_START_ROW
    ? totalRow - 1
    : sheet.getLastRow();

  if (lastDataRow < CONFIG.MERCATINI_START_ROW) {
    return [];
  }

  const numRows = lastDataRow - CONFIG.MERCATINI_START_ROW + 1;
  const values = sheet.getRange(CONFIG.MERCATINI_START_ROW, 1, numRows, 3).getValues();
  const markets = [];

  for (let i = 0; i < values.length; i++) {
    const name = String(values[i][0] || '').trim();
    if (!name) continue;
    markets.push({
      row: CONFIG.MERCATINI_START_ROW + i,
      name: name,
      date: formatDateValue_(values[i][1]),
      place: String(values[i][2] || '').trim()
    });
  }

  return markets;
}

function readPaymentMethods_(ss) {
  const sheet = getRequiredSheet_(ss, CONFIG.SHEET_PARAMETRI);
  const values = sheet.getRange(CONFIG.PAGAMENTI_RANGE).getValues();
  const methods = [];

  for (let i = 0; i < values.length; i++) {
    const label = String(values[i][0] || '').trim();
    if (label) methods.push(label);
  }

  return methods.length > 0
    ? methods
    : ['Contanti', 'POS / Carta', 'Satispay', 'Bonifico', 'Altro'];
}

function readRecentSales_(ss, limit) {
  const sheet = getRequiredSheet_(ss, CONFIG.SHEET_VENDITE);
  const totalRow = findTotalRow_(sheet, CONFIG.VENDITE_START_ROW, CONFIG.VENDITE_TOTAL_LABEL);
  const lastDataRow = totalRow > CONFIG.VENDITE_START_ROW
    ? totalRow - 1
    : sheet.getLastRow();

  if (lastDataRow < CONFIG.VENDITE_START_ROW) {
    return [];
  }

  const numRows = lastDataRow - CONFIG.VENDITE_START_ROW + 1;
  // Colonne A (1) .. M (13)
  const values = sheet.getRange(CONFIG.VENDITE_START_ROW, 1, numRows, 13).getValues();
  const sales = [];

  for (let i = values.length - 1; i >= 0 && sales.length < limit; i--) {
    const row = values[i];
    const code = String(row[2] || '').trim(); // Col C: Codice Articolo
    if (!code) continue;

    sales.push({
      row: CONFIG.VENDITE_START_ROW + i,
      date: formatDateValue_(row[0]),
      market: String(row[1] || '').trim(),
      code: code,
      name: String(row[3] || '').trim(),
      category: String(row[4] || '').trim(),
      qty: toNumber_(row[5], 0),
      unitPrice: toNumber_(row[6], 0),
      discount: toNumber_(row[7], 0),
      total: toNumber_(row[8], 0),
      payment: String(row[11] || '').trim(),
      note: String(row[12] || '').trim()
    });
  }

  return sales;
}

/* ============================================================================
 * SCRITTURA VENDITE, ANNULLAMENTO E NUOVO MERCATINO
 * ============================================================================ */

function recordSales_(ss, salesList) {
  const sheet = getRequiredSheet_(ss, CONFIG.SHEET_VENDITE);
  const validPayments = readPaymentMethods_(ss);
  const processedSet = loadProcessedTxIds_();

  let totalRow = findTotalRow_(sheet, CONFIG.VENDITE_START_ROW, CONFIG.VENDITE_TOTAL_LABEL);
  if (totalRow < CONFIG.VENDITE_START_ROW) {
    throw new Error('Riga TOTALI non trovata nel foglio "' + CONFIG.SHEET_VENDITE + '".');
  }

  const inserted = [];
  const skippedDuplicates = [];
  const errors = [];

  // Trova tutte le righe libere correnti in colonna C tra VENDITE_START_ROW e totalRow - 1
  let freeRows = findFreeRowsInColumnC_(sheet, CONFIG.VENDITE_START_ROW, totalRow - 1);

  for (let i = 0; i < salesList.length; i++) {
    const item = salesList[i] && typeof salesList[i] === 'object' ? salesList[i] : {};
    const txId = sanitizeTxId_(item.txId);
    const code = sanitizeCode_(item.code);

    if (!code) {
      errors.push({ index: i, txId: txId, error: 'Codice articolo mancante o non valido.' });
      continue;
    }

    const qty = parseBoundedInt_(item.qty, 1, 1, CONFIG.MAX_QTY);
    if (qty === null) {
      errors.push({ index: i, txId: txId, code: code, error: 'Quantità non valida (1..' + CONFIG.MAX_QTY + ').' });
      continue;
    }

    const discount = parseBoundedCurrency_(item.discount, 0, 0, CONFIG.MAX_DISCOUNT);
    if (discount === null) {
      errors.push({ index: i, txId: txId, code: code, error: 'Sconto non valido (0..' + CONFIG.MAX_DISCOUNT + ').' });
      continue;
    }

    if (txId && processedSet.has(txId)) {
      skippedDuplicates.push({ txId: txId, code: code });
      continue;
    }

    // Se le righe libere stanno per finire, espande automaticamente prima della riga TOTALI
    if (freeRows.length === 0) {
      totalRow = expandSalesRows_(sheet, totalRow, CONFIG.EXPAND_ROWS_CHUNK);
      freeRows = findFreeRowsInColumnC_(sheet, CONFIG.VENDITE_START_ROW, totalRow - 1);
      if (freeRows.length === 0) {
        throw new Error('Impossibile trovare o creare righe libere in "' + CONFIG.SHEET_VENDITE + '".');
      }
    }

    const targetRow = freeRows.shift();
    const saleDate = parseLocalDate_(item.date);
    const market = sanitizeCellText_(item.market, CONFIG.MAX_MARKET_LEN);
    const payment = normalizePayment_(item.payment, validPayments);
    const note = sanitizeCellText_(item.note, CONFIG.MAX_NOTE_LEN);

    // Scrive SOLO le colonne di input (A, B, C, F, H, L, M) lasciando intatte D, E, G, I, J, K
    sheet.getRange(targetRow, 1, 1, 3).setValues([[saleDate, market, code]]);
    sheet.getRange(targetRow, 6).setValue(qty);
    sheet.getRange(targetRow, 8).setValue(discount);
    sheet.getRange(targetRow, 12, 1, 2).setValues([[payment, note]]);
    // Auto-riparazione: se una cella formula (es. D5) conteneva testo fisso, ripristina la formula
    ensureSalesRowFormulas_(ss, sheet, targetRow);

    if (txId) {
      processedSet.add(txId);
    }

    inserted.push({
      row: targetRow,
      txId: txId || null,
      code: code,
      qty: qty,
      discount: discount,
      payment: payment,
      market: market,
      date: formatDateValue_(saleDate)
    });
  }

  saveProcessedTxIds_(processedSet);

  return {
    inserted: inserted,
    skippedDuplicates: skippedDuplicates,
    errors: errors
  };
}

function undoSale_(ss, payload) {
  const rowNum = parseInt(payload.row, 10);
  const expectedCode = sanitizeCode_(payload.code);
  const txId = sanitizeTxId_(payload.txId);

  if (!rowNum || !expectedCode) {
    throw new Error('Parametri "row" e "code" obbligatori e validi per annullare una vendita.');
  }

  const sheet = getRequiredSheet_(ss, CONFIG.SHEET_VENDITE);
  const totalRow = findTotalRow_(sheet, CONFIG.VENDITE_START_ROW, CONFIG.VENDITE_TOTAL_LABEL);

  if (rowNum < CONFIG.VENDITE_START_ROW || (totalRow > 0 && rowNum >= totalRow)) {
    throw new Error('Numero di riga fuori intervallo: ' + rowNum);
  }

  const currentCode = String(sheet.getRange(rowNum, 3).getValue() || '').trim().toUpperCase();
  if (currentCode !== expectedCode) {
    throw new Error(
      'Verifica fallita alla riga ' + rowNum + ': atteso ' + expectedCode + ', trovato ' + (currentCode || 'vuoto') + '.'
    );
  }

  // Pulisce SOLO le colonne di input (A, B, C, F, H, L, M) preservando tutte le formule
  sheet.getRange(rowNum, 1, 1, 3).clearContent();
  sheet.getRange(rowNum, 6).clearContent();
  sheet.getRange(rowNum, 8).clearContent();
  sheet.getRange(rowNum, 12, 1, 2).clearContent();
  // Auto-riparazione: se una colonna calcolata (es. D5) aveva testo hardcoded, ripristina la formula così si svuota
  ensureSalesRowFormulas_(ss, sheet, rowNum);

  if (txId) {
    const processedSet = loadProcessedTxIds_();
    if (processedSet.delete(txId)) {
      saveProcessedTxIds_(processedSet);
    }
  }

  return { row: rowNum, code: expectedCode };
}

function addMarket_(ss, payload) {
  const name = sanitizeCellText_(payload.name, CONFIG.MAX_MARKET_LEN);
  if (!name) {
    throw new Error('Il nome del mercatino è obbligatorio.');
  }

  const sheet = getRequiredSheet_(ss, CONFIG.SHEET_MERCATINI);
  const totalRow = findTotalRow_(sheet, CONFIG.MERCATINI_START_ROW, CONFIG.MERCATINI_TOTAL_LABEL);
  const lastDataRow = totalRow > CONFIG.MERCATINI_START_ROW
    ? totalRow - 1
    : sheet.getLastRow();

  const numRows = Math.max(0, lastDataRow - CONFIG.MERCATINI_START_ROW + 1);
  const existingValues = numRows > 0
    ? sheet.getRange(CONFIG.MERCATINI_START_ROW, 1, numRows, 3).getValues()
    : [];

  let firstFreeRow = -1;
  for (let i = 0; i < existingValues.length; i++) {
    const existingName = String(existingValues[i][0] || '').trim();
    if (existingName.toLowerCase() === name.toLowerCase()) {
      return {
        created: false,
        row: CONFIG.MERCATINI_START_ROW + i,
        name: existingName,
        date: formatDateValue_(existingValues[i][1]),
        place: String(existingValues[i][2] || '').trim()
      };
    }
    if (!existingName && firstFreeRow === -1) {
      firstFreeRow = CONFIG.MERCATINI_START_ROW + i;
    }
  }

  if (firstFreeRow === -1) {
    throw new Error('Nessuna riga libera rimasta nel foglio "' + CONFIG.SHEET_MERCATINI + '".');
  }

  const marketDate = payload.date ? parseLocalDate_(payload.date) : new Date();
  const place = sanitizeCellText_(payload.place, CONFIG.MAX_PLACE_LEN);

  // Compila solo A (Nome), B (Data), C (Luogo), lasciando intatte le formule in F..K
  sheet.getRange(firstFreeRow, 1, 1, 3).setValues([[name, marketDate, place]]);

  return {
    created: true,
    row: firstFreeRow,
    name: name,
    date: formatDateValue_(marketDate),
    place: place
  };
}

/* ============================================================================
 * HELPERS INTERNI
 * ============================================================================ */

function getRequiredSheet_(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (!sheet) {
    throw new Error('Foglio "' + name + '" non trovato.');
  }
  return sheet;
}

function findTotalRow_(sheet, startRow, label) {
  const lastRow = sheet.getLastRow();
  if (lastRow < startRow) return -1;
  const target = String(label).trim().toUpperCase();
  const colA = sheet.getRange(startRow, 1, lastRow - startRow + 1, 1).getValues();

  for (let i = colA.length - 1; i >= 0; i--) {
    const val = String(colA[i][0] || '').trim().toUpperCase();
    if (val === target) {
      return startRow + i;
    }
  }
  return -1;
}

function findFreeRowsInColumnC_(sheet, startRow, endRow) {
  if (endRow < startRow) return [];
  const colC = sheet.getRange(startRow, 3, endRow - startRow + 1, 1).getValues();
  const free = [];
  for (let i = 0; i < colC.length; i++) {
    if (String(colC[i][0] || '').trim() === '') {
      free.push(startRow + i);
    }
  }
  return free;
}

/**
 * Inserisce nuove righe PRIMA dell'ultima riga dati (totalRow - 1) in modo che
 * Google Sheets espanda automaticamente i riferimenti $5:$304 in tutti i SUMIF
 * dei fogli "Catalogo & Magazzino" e "Mercatini & Spese", copiando formule e validazioni.
 */
function expandSalesRows_(sheet, totalRow, count) {
  const anchorRow = totalRow - 1;
  sheet.insertRowsBefore(anchorRow, count);

  const templateRow = anchorRow - 1;
  const formulaCols = [4, 5, 7, 9, 10, 11]; // D, E, G, I, J, K
  for (let c = 0; c < formulaCols.length; c++) {
    const col = formulaCols[c];
    sheet.getRange(templateRow, col).copyTo(
      sheet.getRange(anchorRow, col, count, 1),
      SpreadsheetApp.CopyPasteType.PASTE_NORMAL,
      false
    );
  }

  // Copia la convalida dati e il formato di colonna L (Pagamento) e celle di input
  const inputCols = [1, 2, 3, 6, 8, 12, 13];
  for (let c = 0; c < inputCols.length; c++) {
    const col = inputCols[c];
    sheet.getRange(templateRow, col).copyTo(
      sheet.getRange(anchorRow, col, count, 1),
      SpreadsheetApp.CopyPasteType.PASTE_FORMAT,
      false
    );
  }
  sheet.getRange(templateRow, 12).copyTo(
    sheet.getRange(anchorRow, 12, count, 1),
    SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION,
    false
  );

  return totalRow + count;
}

function checkPin_(providedPin) {
  const storedPin = PropertiesService.getScriptProperties().getProperty(CONFIG.PROP_API_PIN);
  if (!storedPin) {
    return 'PIN non configurato lato Apps Script. Imposta API_PIN nelle Proprietà dello script (o esegui setupPin).';
  }
  const cleanProvided = String(providedPin === undefined || providedPin === null ? '' : providedPin).trim();
  const cleanStored = String(storedPin).trim();
  if (!cleanProvided || !constantTimeEqual_(cleanProvided, cleanStored)) {
    return 'Accesso negato: PIN non valido.';
  }
  return null;
}

function constantTimeEqual_(a, b) {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= (ca ^ cb);
  }
  return diff === 0;
}

/**
 * Valida e normalizza il codice articolo (es. "3D-001").
 * Consente solo caratteri alfanumerici, trattini, underscore e punti (max 32 caratteri),
 * impedendo qualsiasi injection di formule o testo arbitrario in colonna C.
 */
function sanitizeCode_(rawCode) {
  if (rawCode === null || rawCode === undefined) return '';
  const cleaned = String(rawCode).trim().toUpperCase();
  if (!cleaned || cleaned.length > CONFIG.MAX_CODE_LEN) return '';
  if (!/^[A-Z0-9][A-Z0-9._-]*$/.test(cleaned)) return '';
  return cleaned;
}

function sanitizeTxId_(rawTxId) {
  if (rawTxId === null || rawTxId === undefined) return '';
  const cleaned = String(rawTxId).trim();
  if (!cleaned) return '';
  return cleaned.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

/**
 * Protezione contro Spreadsheet Formula Injection (CWE-1236):
 * rimuove caratteri di controllo, limita la lunghezza e prefissa con apostrofo
 * qualsiasi testo che inizi con =, +, -, @ (caratteri interpretati come formule).
 */
function sanitizeCellText_(rawText, maxLen) {
  if (rawText === null || rawText === undefined) return '';
  let text = String(rawText)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim();
  if (!text) return '';
  if (text.length > maxLen) {
    text = text.slice(0, maxLen).trim();
  }
  if (/^[=+\-@]/.test(text)) {
    text = "'" + text;
  }
  return text;
}

function parseBoundedInt_(raw, defaultVal, min, max) {
  if (raw === '' || raw === null || raw === undefined) return defaultVal;
  const n = Number(raw);
  if (!isFinite(n) || Math.floor(n) !== n || n < min || n > max) return null;
  return n;
}

function parseBoundedCurrency_(raw, defaultVal, min, max) {
  if (raw === '' || raw === null || raw === undefined) return defaultVal;
  const n = Number(raw);
  if (!isFinite(n) || n < min || n > max) return null;
  return roundCurrency_(n);
}

function normalizePayment_(payment, validPayments) {
  const raw = String(payment || '').trim();
  if (!raw) return validPayments[0] || CONFIG.DEFAULT_PAYMENT;

  // Match esatto (case-insensitive)
  for (let i = 0; i < validPayments.length; i++) {
    if (validPayments[i].toLowerCase() === raw.toLowerCase()) {
      return validPayments[i];
    }
  }

  // Alias comuni (es. "POS" -> "POS / Carta")
  const lower = raw.toLowerCase();
  if (lower === 'pos' || lower === 'carta' || lower === 'bancomat') {
    for (let i = 0; i < validPayments.length; i++) {
      if (validPayments[i].toLowerCase().indexOf('pos') !== -1) {
        return validPayments[i];
      }
    }
  }

  return validPayments[0] || CONFIG.DEFAULT_PAYMENT;
}

function parseLocalDate_(dateInput) {
  if (dateInput instanceof Date && !isNaN(dateInput.getTime())) {
    return dateInput;
  }
  const str = String(dateInput || '').trim();
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
  }
  const itMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (itMatch) {
    return new Date(Number(itMatch[3]), Number(itMatch[2]) - 1, Number(itMatch[1]));
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function formatDateValue_(val) {
  if (!val) return '';
  if (val instanceof Date && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  return String(val).trim();
}

function toNumber_(val, fallback) {
  if (val === '' || val === null || val === undefined) return fallback;
  const n = Number(val);
  return isNaN(n) ? fallback : n;
}

function toNullableNumber_(val) {
  if (val === '' || val === null || val === undefined) return null;
  const n = Number(val);
  return isNaN(n) ? null : n;
}

function roundCurrency_(val) {
  return Math.round(val * 100) / 100;
}

function loadProcessedTxIds_() {
  const raw = PropertiesService.getScriptProperties().getProperty(CONFIG.PROP_TX_HISTORY);
  if (!raw) return new Set();
  try {
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr : []);
  } catch (_) {
    return new Set();
  }
}

function saveProcessedTxIds_(txSet) {
  const arr = Array.from(txSet);
  const trimmed = arr.length > CONFIG.MAX_TX_HISTORY
    ? arr.slice(arr.length - CONFIG.MAX_TX_HISTORY)
    : arr;
  PropertiesService.getScriptProperties().setProperty(
    CONFIG.PROP_TX_HISTORY,
    JSON.stringify(trimmed)
  );
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ============================================================================
 * FUNZIONI DI SETUP E TEST (eseguibili direttamente dall'editor Apps Script)
 * ============================================================================ */

/**
 * Esegui questa funzione UNA VOLTA dall'editor Apps Script per impostare il PIN,
 * oppure imposta manualmente la proprietà "API_PIN" in Impostazioni progetto -> Proprietà script.
 */
function setupPin() {
  const props = PropertiesService.getScriptProperties();
  const existing = props.getProperty(CONFIG.PROP_API_PIN);
  if (existing) {
    Logger.log('API_PIN è già configurato (lunghezza: ' + existing.length + ' caratteri).');
    Logger.log('Per cambiarlo, modifica API_PIN in Impostazioni progetto -> Proprietà script.');
    return;
  }
  // Genera un PIN casuale a 6 cifre
  const pin = String(Math.floor(100000 + Math.random() * 900000));
  props.setProperty(CONFIG.PROP_API_PIN, pin);
  Logger.log('PIN generato e salvato in API_PIN: ' + pin);
  Logger.log('Conserva questo PIN: ti servirà nelle Impostazioni della PWA.');
}

/**
 * Test in sola lettura: verifica che lo script legga correttamente catalogo, mercatini e pagamenti.
 * Non modifica alcuna cella del foglio.
 */
function testLetturaCatalogo() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const products = readCatalog_(ss);
  const markets = readMarkets_(ss);
  const payments = readPaymentMethods_(ss);
  const recent = readRecentSales_(ss, 5);

  Logger.log('Foglio: ' + ss.getName());
  Logger.log('Articoli trovati: ' + products.length);
  Logger.log('Primi 3 articoli: ' + JSON.stringify(products.slice(0, 3), null, 2));
  Logger.log('Mercatini trovati: ' + JSON.stringify(markets));
  Logger.log('Metodi pagamento: ' + JSON.stringify(payments));
  Logger.log('Ultime vendite: ' + JSON.stringify(recent));
}

function getCatalogEndRow_(ss) {
  const catSheet = ss.getSheetByName(CONFIG.SHEET_CATALOGO);
  if (!catSheet) return 125;
  const totalRow = findTotalRow_(catSheet, CONFIG.CATALOGO_START_ROW, CONFIG.CATALOGO_TOTAL_LABEL);
  return totalRow > CONFIG.CATALOGO_START_ROW ? totalRow - 1 : 125;
}

/**
 * Verifica che le 6 colonne calcolate (D, E, G, I, J, K) della riga `rowNum`
 * contengano realmente una formula (e non testo fisso inserito a mano, come era successo in D5).
 * Ripristina solo le celle prive di formula senza toccare quelle già integre.
 */
function ensureSalesRowFormulas_(ss, sheet, rowNum) {
  const catEnd = getCatalogEndRow_(ss);
  const r = rowNum;
  const canonical = {
    4: '=IF(C' + r + '="","",IFERROR(INDEX(\'Catalogo & Magazzino\'!$B$6:$B$' + catEnd + ',MATCH(C' + r + ',\'Catalogo & Magazzino\'!$A$6:$A$' + catEnd + ',0)),"Codice non trovato"))',
    5: '=IF(C' + r + '="","",IFERROR(INDEX(\'Catalogo & Magazzino\'!$C$6:$C$' + catEnd + ',MATCH(C' + r + ',\'Catalogo & Magazzino\'!$A$6:$A$' + catEnd + ',0)),""))',
    7: '=IF(C' + r + '="","",IFERROR(N(INDEX(\'Catalogo & Magazzino\'!$J$6:$J$' + catEnd + ',MATCH(C' + r + ',\'Catalogo & Magazzino\'!$A$6:$A$' + catEnd + ',0))),0))',
    9: '=IF(C' + r + '="","",N(F' + r + ')*N(G' + r + ')-N(H' + r + '))',
    10: '=IF(C' + r + '="","",N(F' + r + ')*IFERROR(N(INDEX(\'Catalogo & Magazzino\'!$I$6:$I$' + catEnd + ',MATCH(C' + r + ',\'Catalogo & Magazzino\'!$A$6:$A$' + catEnd + ',0))),0))',
    11: '=IF(C' + r + '="","",I' + r + '-J' + r + ')'
  };

  const currentFormulas = sheet.getRange(r, 1, 1, 11).getFormulas()[0];
  let repaired = 0;
  const cols = [4, 5, 7, 9, 10, 11];
  for (let i = 0; i < cols.length; i++) {
    const col = cols[i];
    if (!currentFormulas[col - 1]) {
      sheet.getRange(r, col).setFormula(canonical[col]);
      repaired++;
    }
  }
  return repaired;
}

/**
 * Funzione eseguibile dall'editor Apps Script per controllare e riparare in un colpo solo
 * tutte le formule mancanti in "Registro Vendite" (es. cella D5 con testo fisso).
 */
function riparaFormuleRegistroVendite() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getRequiredSheet_(ss, CONFIG.SHEET_VENDITE);
  const totalRow = findTotalRow_(sheet, CONFIG.VENDITE_START_ROW, CONFIG.VENDITE_TOTAL_LABEL);
  const endRow = totalRow > CONFIG.VENDITE_START_ROW ? totalRow - 1 : sheet.getLastRow();

  let totalRepaired = 0;
  for (let r = CONFIG.VENDITE_START_ROW; r <= endRow; r++) {
    totalRepaired += ensureSalesRowFormulas_(ss, sheet, r);
  }
  SpreadsheetApp.flush();
  Logger.log('Controllo completato (righe ' + CONFIG.VENDITE_START_ROW + '..' + endRow + '). Formule ripristinate: ' + totalRepaired);
  return totalRepaired;
}
