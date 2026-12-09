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
  API_SCHEMA: 'inventia-pos-v2',
  SHEET_CATALOGO: 'Catalogo',
  SHEET_MAGAZZINO: 'Magazzino',
  CATALOGO_START_ROW: 6,
  CATALOGO_TOTAL_LABEL: 'TOTALI',
  CATALOGO_MARKET_COL: 21, // Colonna U: "Mercatino" ("Sì" / "No")

  SHEET_VENDITE: 'Registro Vendite',
  VENDITE_START_ROW: 5,   // Lettura dello storico
  VENDITE_WRITE_START_ROW: 75, // Prima riga riservata alle NUOVE vendite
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
        schema: CONFIG.API_SCHEMA,
        spreadsheetName: ss.getName(),
        timestamp: new Date().toISOString()
      });
    }

    return jsonResponse_({
      ok: true,
      schema: CONFIG.API_SCHEMA,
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
    // Impedisce alle copie/cache della vecchia PWA di scrivere nel foglio nuovo.
    if (payload.clientSchema !== CONFIG.API_SCHEMA) {
      return jsonResponse_({ok:false,error:'Versione della webapp incompatibile. Aggiorna la cassa prima di registrare dati.'});
    }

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

    if (action === 'syncMarketCatalog') {
      return jsonResponse_({ok:false,error:'Allineamento vecchio catalogo DISABILITATO: potrebbe sovrascrivere i tuoi prodotti.'});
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

function isMarketActiveFlag_(rawVal) {
  const v = String(rawVal === null || rawVal === undefined ? '' : rawVal).trim().toUpperCase();
  // Solo Sì è vendibile: un nuovo prodotto lasciato vuoto NON appare nella cassa.
  return v === 'SÌ' || v === 'SI' || v === 'TRUE' || v === '1';
}

function readCatalog_(ss, options) {
  const includeInactive = Boolean(options && options.includeInactive);
  const catalog = getRequiredSheet_(ss, CONFIG.SHEET_CATALOGO);
  const inventory = getRequiredSheet_(ss, CONFIG.SHEET_MAGAZZINO);
  const catalogTotal = findTotalRow_(catalog, CONFIG.CATALOGO_START_ROW, CONFIG.CATALOGO_TOTAL_LABEL);
  if (catalogTotal < CONFIG.CATALOGO_START_ROW) throw new Error('Riga TOTALI Catalogo non trovata.');
  const end = catalogTotal - 1;
  const catalogRows = catalog.getRange(CONFIG.CATALOGO_START_ROW, 1, end - CONFIG.CATALOGO_START_ROW + 1, CONFIG.CATALOGO_MARKET_COL).getValues();
  // La riga di Magazzino è associata tramite codice, mai tramite la posizione.
  const stockRows = inventory.getRange(6, 1, 110, 8).getValues();
  const byCode = new Map();
  stockRows.forEach((s) => {
    const code = String(s[0] || '').trim().toUpperCase();
    if (!code) return;
    if (byCode.has(code)) throw new Error('Codice duplicato in Magazzino: ' + code);
    byCode.set(code, s);
  });
  const products = [], used = new Set();
  for (let i=0; i<catalogRows.length; i++) {
    const r = catalogRows[i], code = String(r[0] || '').trim().toUpperCase();
    const name = String(r[1] || '').trim();
    if (!code || !name) continue; // Le righe predisposte con solo codice NON sono prodotti.
    if (used.has(code)) throw new Error('Codice duplicato nel Catalogo: ' + code);
    used.add(code);
    const marketActive = isMarketActiveFlag_(r[20]);
    if (!includeInactive && !marketActive) continue;
    const s = byCode.get(code);
    const counted = Boolean(s && s[2] !== '' && s[2] !== null);
    const remaining = counted ? toNullableNumber_(s[5]) : null;
    products.push({
      row: CONFIG.CATALOGO_START_ROW + i,
      code, name, category:String(r[2] || '').trim(),
      material:String(r[3] || '').trim(),variant:String(r[4] || '').trim(),
      price:toNullableNumber_(r[9]),
      unitCost:toNullableNumber_(r[8]),
      produced:null, // Quantità storiche nascoste NON sono giacenze verificate.
      sold:s ? toNumber_(s[4],0) : 0,
      remaining,
      minStock:s ? toNullableNumber_(s[6]) : null,
      stockStatus:counted ? String(s[7] || '').trim() : 'Da contare',
      marketActive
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
      date: formatSpreadsheetDate_(ss, values[i][1]),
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
      date: formatSpreadsheetDate_(ss, row[0]),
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

  const catalogItems = readCatalog_(ss, { includeInactive: true });
  const stockByCode = new Map();
  for (let c = 0; c < catalogItems.length; c++) {
    const p = catalogItems[c];
    stockByCode.set(String(p.code || '').toUpperCase(), {
      remaining: p.remaining,
      name: p.name,
      category: p.category,
      unitCost: p.unitCost,
      price: p.price,
      marketActive: p.marketActive
    });
  }

  let totalRow = findTotalRow_(sheet, CONFIG.VENDITE_START_ROW, CONFIG.VENDITE_TOTAL_LABEL);
  if (totalRow <= CONFIG.VENDITE_WRITE_START_ROW) {
    throw new Error('Riga TOTALI non trovata nel foglio "' + CONFIG.SHEET_VENDITE + '".');
  }

  const inserted = [];
  const skippedDuplicates = [];
  const errors = [];

  // Trova tutte le righe libere correnti in colonna C tra VENDITE_START_ROW e totalRow - 1
  let freeRows = findFreeRowsInColumnC_(sheet, CONFIG.VENDITE_WRITE_START_ROW, totalRow - 1);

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

    const stockInfo = stockByCode.get(code);
    if (!stockInfo) {
      errors.push({index:i,txId,code,error:'Codice non presente nel Catalogo.'});
      continue;
    }
    if (!stockInfo.marketActive) {
      errors.push({index:i,txId,code,error:'Articolo disattivato nel Catalogo (Mercatino = No).'});
      continue;
    }
    const price = item.unitPrice === undefined || item.unitPrice === null || item.unitPrice === ''
      ? stockInfo.price : parseBoundedCurrency_(item.unitPrice, null, 0, CONFIG.MAX_DISCOUNT);
    if (price === null || price === undefined) {
      errors.push({index:i,txId,code,error:'Inserisci un prezzo per questa vendita.'});
      continue;
    }
    if (discount > Math.round(qty * price * 100) / 100) {
      errors.push({index:i,txId,code,error:'Lo sconto supera il totale della vendita.'});
      continue;
    }
    // Senza conteggio iniziale il POS non può sottrarre scorte affidabili.
    // Impedisce di contare a posteriori le stesse vendite due volte.
    if (stockInfo.remaining === null || stockInfo.remaining === undefined) {
      errors.push({index:i,txId,code,codeError:'STOCK_NOT_COUNTED',
        error:'Conta prima la scorta reale in Magazzino!C per ' + code + '.'});
      continue;
    }
    if (stockInfo.remaining !== null && stockInfo.remaining !== undefined) {
      const avail = Math.max(0, Math.floor(Number(stockInfo.remaining)));
      if (avail <= 0) {
        errors.push({
          index: i,
          txId: txId,
          code: code,
          codeError: 'OUT_OF_STOCK',
          available: 0,
          error: 'Articolo ' + code + ' esaurito (0 disponibili).'
        });
        continue;
      }
      if (qty > avail) {
        errors.push({
          index: i,
          txId: txId,
          code: code,
          codeError: 'INSUFFICIENT_STOCK',
          available: avail,
          error: 'Disponibilità insufficiente per ' + code + ': richiesti ' + qty + ', disponibili ' + avail + '.'
        });
        continue;
      }
      // Scala subito la disponibilità in memoria per eventuali altre vendite nello stesso batch
      stockInfo.remaining = avail - qty;
    }

    // Se le righe libere stanno per finire, espande automaticamente prima della riga TOTALI
    if (freeRows.length === 0) {
      totalRow = expandSalesRows_(sheet, totalRow, CONFIG.EXPAND_ROWS_CHUNK);
      freeRows = findFreeRowsInColumnC_(sheet, CONFIG.VENDITE_WRITE_START_ROW, totalRow - 1);
      if (freeRows.length === 0) {
        throw new Error('Impossibile trovare o creare righe libere in "' + CONFIG.SHEET_VENDITE + '".');
      }
    }

    const targetRow = freeRows.shift();
    const saleDate = parseSpreadsheetDate_(ss, item.date);
    const market = sanitizeCellText_(item.market, CONFIG.MAX_MARKET_LEN);
    const payment = normalizePayment_(item.payment, validPayments);
    const note = sanitizeCellText_(item.note, CONFIG.MAX_NOTE_LEN);

    // Snapshot: prezzo/categoria/nome/costo rimangono quelli della vendita,
    // anche se in futuro il Catalogo cambia. I e K restano formule di riga.
    const unitCost = stockInfo.unitCost === null ? 0 : stockInfo.unitCost;
    sheet.getRange(targetRow, 1, 1, 8).setValues([[
      saleDate, market, code, stockInfo.name, stockInfo.category, qty, price, discount
    ]]);
    sheet.getRange(targetRow, 10).setValue(roundCurrency_(qty * unitCost));
    sheet.getRange(targetRow, 12, 1, 2).setValues([[payment, note]]);

    if (txId) {
      processedSet.add(txId);
    }

    inserted.push({
      row: targetRow,
      txId: txId || null,
      code: code,
      qty: qty,
      unitPrice: price,
      discount: discount,
      payment: payment,
      market: market,
      date: formatSpreadsheetDate_(ss, saleDate)
    });
  }

  // Non riparare mai automaticamente le vecchie vendite: contengono snapshot storici.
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

  if (rowNum < CONFIG.VENDITE_WRITE_START_ROW || (totalRow > 0 && rowNum >= totalRow)) {
    throw new Error('Numero di riga fuori intervallo: ' + rowNum);
  }

  const currentCode = String(sheet.getRange(rowNum, 3).getValue() || '').trim().toUpperCase();
  if (currentCode !== expectedCode) {
    throw new Error(
      'Verifica fallita alla riga ' + rowNum + ': atteso ' + expectedCode + ', trovato ' + (currentCode || 'vuoto') + '.'
    );
  }

  // Solo vendite NUOVE. Svuota gli snapshot; I/K restano intatti.
  sheet.getRange(rowNum, 1, 1, 8).clearContent();
  sheet.getRange(rowNum, 10).clearContent();
  sheet.getRange(rowNum, 12, 1, 2).clearContent();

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
        date: formatSpreadsheetDate_(ss, existingValues[i][1]),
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

  const marketDate = parseSpreadsheetDate_(ss, payload.date);
  const place = sanitizeCellText_(payload.place, CONFIG.MAX_PLACE_LEN);

  // Compila solo A (Nome), B (Data), C (Luogo), lasciando intatte le formule in F..K
  sheet.getRange(firstFreeRow, 1, 1, 3).setValues([[name, marketDate, place]]);
  healMarketsSheetFormulas_(ss);

  return {
    created: true,
    row: firstFreeRow,
    name: name,
    date: formatSpreadsheetDate_(ss, marketDate),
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
  const formulaCols = [4, 5, 9, 10, 11]; // G è prezzo inserito, non una formula
  for (let c = 0; c < formulaCols.length; c++) {
    const col = formulaCols[c];
    const src = sheet.getRange(templateRow, col);
    const dst = sheet.getRange(anchorRow, col, count, 1);
    src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMULA, false);
    src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  }

  // Copia la convalida dati e il formato di colonna L (Pagamento) e celle di input
  const inputCols = [1, 2, 3, 6, 7, 8, 12, 13];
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

function isDateObject_(val) {
  return Boolean(val && typeof val.getTime === 'function' && !isNaN(val.getTime()));
}

function getSpreadsheetTimeZone_(ss) {
  if (ss && typeof ss.getSpreadsheetTimeZone === 'function') {
    const tz = ss.getSpreadsheetTimeZone();
    if (tz) return tz;
  }
  return Session.getScriptTimeZone() || 'Europe/Rome';
}

/**
 * Costruisce una Data corrispondente alla mezzanotte esatta (00:00:00) nel fuso orario
 * del foglio Google (`ss.getSpreadsheetTimeZone()`), evitando lo slittamento al giorno
 * precedente (es. 06/12 ore 15:00 invece di 07/12) quando il foglio importato da .xlsx
 * ha un fuso diverso da quello dello script.
 */
function parseSpreadsheetDate_(ss, dateInput) {
  if (isDateObject_(dateInput)) {
    return dateInput;
  }
  const sheetTz = getSpreadsheetTimeZone_(ss);
  const str = String(dateInput || '').trim();
  let ymd = '';

  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    ymd = isoMatch[1] + '-' + isoMatch[2] + '-' + isoMatch[3];
  } else {
    const itMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (itMatch) {
      ymd = itMatch[3] + '-' + itMatch[2] + '-' + itMatch[1];
    } else {
      ymd = Utilities.formatDate(new Date(), 'Europe/Rome', 'yyyy-MM-dd');
    }
  }

  if (typeof Utilities.parseDate === 'function') {
    return Utilities.parseDate(ymd + ' 00:00:00', sheetTz, 'yyyy-MM-dd HH:mm:ss');
  }
  const parts = ymd.split('-');
  return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
}

function formatSpreadsheetDate_(ss, val) {
  if (!val) return '';
  if (isDateObject_(val)) {
    return Utilities.formatDate(val, getSpreadsheetTimeZone_(ss), 'yyyy-MM-dd');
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

function getSalesEndRow_(ss) {
  const salesSheet = ss.getSheetByName(CONFIG.SHEET_VENDITE);
  if (!salesSheet) return 304;
  const totalRow = findTotalRow_(salesSheet, CONFIG.VENDITE_START_ROW, CONFIG.VENDITE_TOTAL_LABEL);
  return totalRow > CONFIG.VENDITE_START_ROW ? totalRow - 1 : 304;
}

function isSpreadsheetErrorValue_(val) {
  if (typeof val !== 'string') return false;
  const t = val.trim().toUpperCase();
  return (
    t === '#ERROR!' ||
    t === '#REF!' ||
    t === '#NAME?' ||
    t === '#VALUE!' ||
    t === '#N/A' ||
    t === '#DIV/0!' ||
    t === '#NUM!'
  );
}

/**
 * Rileva automaticamente il separatore degli argomenti formula del foglio Google:
 * ";" per impostazioni internazionali con virgola decimale (es. Italia it_IT),
 * "," per impostazioni anglosassoni (es. en_US).
 */
function getFormulaArgSeparator_(ss) {
  // 1. Ispeziona una formula multi-argomento già presente nel workbook
  const probes = [
    [CONFIG.SHEET_CATALOGO, 'I6'],
    [CONFIG.SHEET_CATALOGO, 'M6'],
    [CONFIG.SHEET_MERCATINI, 'G5'],
    [CONFIG.SHEET_VENDITE, 'D7']
  ];
  for (let i = 0; i < probes.length; i++) {
    const sh = ss.getSheetByName(probes[i][0]);
    if (!sh) continue;
    const f = String(sh.getRange(probes[i][1]).getFormula() || '');
    if (!f) continue;
    const stripped = f.replace(/"[^"]*"/g, '').replace(/'[^']*'/g, '');
    if (stripped.indexOf(';') !== -1) return ';';
    if (stripped.indexOf(',') !== -1) return ',';
  }

  // 2. Fallback su getSpreadsheetLocale()
  if (ss && typeof ss.getSpreadsheetLocale === 'function') {
    const locale = String(ss.getSpreadsheetLocale() || '').toLowerCase();
    if (/^(en|ja|zh|ko|he|ar|th|hi|ms|fil)/.test(locale)) {
      return ',';
    }
    if (locale) {
      return ';';
    }
  }

  return ';';
}

function buildCanonicalSalesFormulas_(rowNum, catEnd, sep) {
  const r = rowNum;
  return {
    4: '=IF(C' + r + '=""' + sep + '""' + sep + 'IFERROR(INDEX(\'Catalogo & Magazzino\'!$B$6:$B$' + catEnd + sep + 'MATCH(C' + r + sep + '\'Catalogo & Magazzino\'!$A$6:$A$' + catEnd + sep + '0))' + sep + '"Codice non trovato"))',
    5: '=IF(C' + r + '=""' + sep + '""' + sep + 'IFERROR(INDEX(\'Catalogo & Magazzino\'!$C$6:$C$' + catEnd + sep + 'MATCH(C' + r + sep + '\'Catalogo & Magazzino\'!$A$6:$A$' + catEnd + sep + '0))' + sep + '""))',
    7: '=IF(C' + r + '=""' + sep + '""' + sep + 'IFERROR(N(INDEX(\'Catalogo & Magazzino\'!$J$6:$J$' + catEnd + sep + 'MATCH(C' + r + sep + '\'Catalogo & Magazzino\'!$A$6:$A$' + catEnd + sep + '0)))' + sep + '0))',
    9: '=IF(C' + r + '=""' + sep + '""' + sep + 'N(F' + r + ')*N(G' + r + ')-N(H' + r + '))',
    10: '=IF(C' + r + '=""' + sep + '""' + sep + 'N(F' + r + ')*IFERROR(N(INDEX(\'Catalogo & Magazzino\'!$I$6:$I$' + catEnd + sep + 'MATCH(C' + r + sep + '\'Catalogo & Magazzino\'!$A$6:$A$' + catEnd + sep + '0)))' + sep + '0))',
    11: '=IF(C' + r + '=""' + sep + '""' + sep + 'I' + r + '-J' + r + ')'
  };
}

function buildCanonicalMarketsFormulas_(rowNum, salesEnd, sep) {
  const r = rowNum;
  return {
    6: '=IF(A' + r + '=""' + sep + '""' + sep + 'N(D' + r + ')+N(E' + r + '))',
    7: '=IF(A' + r + '=""' + sep + '""' + sep + 'SUMIF(\'Registro Vendite\'!$B$5:$B$' + salesEnd + sep + 'A' + r + sep + '\'Registro Vendite\'!$F$5:$F$' + salesEnd + '))',
    8: '=IF(A' + r + '=""' + sep + '""' + sep + 'SUMIF(\'Registro Vendite\'!$B$5:$B$' + salesEnd + sep + 'A' + r + sep + '\'Registro Vendite\'!$I$5:$I$' + salesEnd + '))',
    9: '=IF(A' + r + '=""' + sep + '""' + sep + 'SUMIF(\'Registro Vendite\'!$B$5:$B$' + salesEnd + sep + 'A' + r + sep + '\'Registro Vendite\'!$J$5:$J$' + salesEnd + '))',
    10: '=IF(A' + r + '=""' + sep + '""' + sep + 'H' + r + '-I' + r + '-F' + r + ')',
    11: '=IF(A' + r + '=""' + sep + '""' + sep + 'IFERROR(J' + r + '/H' + r + sep + '0))'
  };
}

function needsSheetFormulaHealing_(sheet, startRow, totalLabel, formulaCols) {
  if (!sheet) return false;
  const totalRow = findTotalRow_(sheet, startRow, totalLabel);
  const endRow = totalRow > startRow ? totalRow - 1 : sheet.getLastRow();
  if (endRow < startRow) return false;

  const minCol = formulaCols[0];
  const maxCol = formulaCols[formulaCols.length - 1];
  const numRows = endRow - startRow + 1;
  const numCols = maxCol - minCol + 1;

  const range = sheet.getRange(startRow, minCol, numRows, numCols);
  const formulas = range.getFormulas();
  const values = range.getValues();

  for (let i = 0; i < numRows; i++) {
    for (let c = 0; c < formulaCols.length; c++) {
      const offset = formulaCols[c] - minCol;
      if (!formulas[i][offset] || isSpreadsheetErrorValue_(values[i][offset])) {
        return true;
      }
    }
  }
  return false;
}

function needsWorkbookFormulaHealing_(ss) {
  const salesSheet = ss.getSheetByName(CONFIG.SHEET_VENDITE);
  if (needsSheetFormulaHealing_(salesSheet, CONFIG.VENDITE_START_ROW, CONFIG.VENDITE_TOTAL_LABEL, [4, 5, 7, 9, 10, 11])) {
    return true;
  }
  const marketsSheet = ss.getSheetByName(CONFIG.SHEET_MERCATINI);
  return needsSheetFormulaHealing_(marketsSheet, CONFIG.MERCATINI_START_ROW, CONFIG.MERCATINI_TOTAL_LABEL, [6, 7, 8, 9, 10, 11]);
}

/**
 * Ripara tutte le celle formula mancanti o in #ERROR! nel foglio indicato.
 * Strategia primaria (100% immune alla lingua it_IT / en_US): copia la formula con PASTE_FORMULA
 * da una riga sana dello stesso foglio (Google Sheets adatta da solo i riferimenti relativi).
 * Strategia fallback (se tutte le righe fossero state cancellate): usa il separatore locale (";" o ",").
 */
function healSheetFormulas_(ss, sheet, startRow, totalLabel, formulaCols, fallbackBuilder) {
  if (!sheet) return 0;
  const totalRow = findTotalRow_(sheet, startRow, totalLabel);
  const endRow = totalRow > startRow ? totalRow - 1 : sheet.getLastRow();
  if (endRow < startRow) return 0;

  const minCol = formulaCols[0];
  const maxCol = formulaCols[formulaCols.length - 1];
  const numRows = endRow - startRow + 1;
  const numCols = maxCol - minCol + 1;

  const range = sheet.getRange(startRow, minCol, numRows, numCols);
  const formulas = range.getFormulas();
  const values = range.getValues();

  // Cerca una riga modello completamente sana (tutte le formule presenti e zero errori #)
  let healthyRow = -1;
  for (let i = 0; i < numRows; i++) {
    let rowOk = true;
    for (let c = 0; c < formulaCols.length; c++) {
      const offset = formulaCols[c] - minCol;
      if (!formulas[i][offset] || isSpreadsheetErrorValue_(values[i][offset])) {
        rowOk = false;
        break;
      }
    }
    if (rowOk) {
      healthyRow = startRow + i;
      break;
    }
  }

  const sep = healthyRow === -1 ? getFormulaArgSeparator_(ss) : null;
  let repaired = 0;

  for (let i = 0; i < numRows; i++) {
    const rowNum = startRow + i;
    let fallbackMap = null;
    for (let c = 0; c < formulaCols.length; c++) {
      const col = formulaCols[c];
      const offset = col - minCol;
      if (!formulas[i][offset] || isSpreadsheetErrorValue_(values[i][offset])) {
        const dst = sheet.getRange(rowNum, col);
        if (healthyRow !== -1) {
          const src = sheet.getRange(healthyRow, col);
          src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMULA, false);
          src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
        } else {
          if (!fallbackMap) fallbackMap = fallbackBuilder(rowNum, sep);
          dst.setFormula(fallbackMap[col]);
        }
        repaired++;
      }
    }
  }

  return repaired;
}

function healSalesSheetFormulas_(ss, salesSheet) {
  const sheet = salesSheet || ss.getSheetByName(CONFIG.SHEET_VENDITE);
  const catEnd = getCatalogEndRow_(ss);
  return healSheetFormulas_(
    ss,
    sheet,
    CONFIG.VENDITE_START_ROW,
    CONFIG.VENDITE_TOTAL_LABEL,
    [4, 5, 7, 9, 10, 11],
    function (rowNum, sep) {
      return buildCanonicalSalesFormulas_(rowNum, catEnd, sep);
    }
  );
}

function healMarketsSheetFormulas_(ss) {
  const sheet = ss.getSheetByName(CONFIG.SHEET_MERCATINI);
  const salesEnd = getSalesEndRow_(ss);
  return healSheetFormulas_(
    ss,
    sheet,
    CONFIG.MERCATINI_START_ROW,
    CONFIG.MERCATINI_TOTAL_LABEL,
    [6, 7, 8, 9, 10, 11],
    function (rowNum, sep) {
      return buildCanonicalMarketsFormulas_(rowNum, salesEnd, sep);
    }
  );
}

function healWorkbookFormulas_(ss) {
  let total = healSalesSheetFormulas_(ss);
  if (total > 0) {
    // Ricalcola Registro Vendite prima di controllare Mercatini & Spese,
    // così gli #ERROR! derivati dai SUMIF spariscono già da soli.
    SpreadsheetApp.flush();
  }
  total += healMarketsSheetFormulas_(ss);
  return total;
}

/**
 * Corregge eventuali date scritte con orario frazionario (es. 06/12 15:00 invece di 07/12 00:00)
 * a causa di mismatch tra fuso orario dello script (Europe/Rome) e fuso del file .xlsx importato.
 */
function normalizeShiftedDatesInColumn_(ss, sheet, startRow, totalLabel, dateCol) {
  if (!sheet) return 0;
  const totalRow = findTotalRow_(sheet, startRow, totalLabel);
  const endRow = totalRow > startRow ? totalRow - 1 : sheet.getLastRow();
  if (endRow < startRow) return 0;

  const sheetTz = getSpreadsheetTimeZone_(ss);
  if (sheetTz === 'Europe/Rome') return 0;

  const numRows = endRow - startRow + 1;
  const values = sheet.getRange(startRow, dateCol, numRows, 1).getValues();
  let fixed = 0;

  for (let i = 0; i < numRows; i++) {
    const val = values[i][0];
    if (!isDateObject_(val)) continue;
    const sheetHm = Utilities.formatDate(val, sheetTz, 'HH:mm');
    const romeHm = Utilities.formatDate(val, 'Europe/Rome', 'HH:mm');
    if (sheetHm !== '00:00' && romeHm === '00:00') {
      const intendedYmd = Utilities.formatDate(val, 'Europe/Rome', 'yyyy-MM-dd');
      const corrected = parseSpreadsheetDate_(ss, intendedYmd);
      sheet.getRange(startRow + i, dateCol).setValue(corrected);
      fixed++;
    }
  }
  return fixed;
}

/**
 * Funzione eseguibile dall'editor Apps Script per controllare e riparare in un colpo solo
 * tutte le formule mancanti o in #ERROR! in "Registro Vendite" e "Mercatini & Spese"
 * e riallineare eventuali date sfalsate di fuso orario.
 */
function riparaFormuleRegistroVendite() {
  throw new Error('Riparazione storica disabilitata: non modificare le vendite antecedenti alla riga 75.');
}

/* ============================================================================
 * ALLINEAMENTO CATALOGO MERCATINI (31 ARTICOLI ATTIVI + FILTRO COLONNA U)
 * ============================================================================ */

const MARKET_PRODUCTS_CATALOG_ = [
  // 1. Mini Animali Articolati (tutti 3 €, esclusi Coniglio, Mucca, Tigre, T-Rex, Dino Largo)
  { code: '3D-001', name: 'Bradipo Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Nero / Bianco / Grigio', weight: 6.1, hours: 0.53, extra: 0, price: 3, minStock: 4, note: 'Scheda tecnica: piatto 10 pz (48g+13g scarti)' },
  { code: '3D-002', name: 'Camaleonte Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Verde', weight: 5.0, hours: 0.22, extra: 0, price: 3, minStock: 4, note: 'Piatto 01/12 (~12 pz)' },
  { code: '3D-003', name: 'Apina Flexi', category: 'Mini Animali Articolati', material: 'PLA Silk / Multicolore', variant: 'Giallo / Nero', weight: 4.5, hours: 0.30, extra: 0, price: 3, minStock: 4, note: 'Scheda tecnica: piatto 10 pz (33g+12g scarti)' },
  { code: '3D-004', name: 'Squalo Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Azzurro / Nero', weight: 5.2, hours: 0.32, extra: 0, price: 3, minStock: 3, note: 'Scheda tecnica: piatto 10 pz (42g+10g scarti)' },
  { code: '3D-005', name: 'Lontra Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Marrone / Nero', weight: 3.2, hours: 0.20, extra: 0, price: 3, minStock: 3, note: 'Scheda tecnica: piatto 5 pz (11g+5g scarti)' },
  { code: '3D-006', name: 'Dromedario Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Marrone / Nero / Bianco', weight: 6.0, hours: 0.41, extra: 0, price: 3, minStock: 2, note: 'Scheda tecnica: piatto 5 pz (24g+6g scarti)' },
  { code: '3D-007', name: 'Maialino Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Rosa / Nero', weight: 7.4, hours: 0.49, extra: 0, price: 3, minStock: 2, note: 'Scheda tecnica: piatto 5 pz (32g+5g scarti)' },
  { code: '3D-008', name: 'Manta Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Azzurro / Nero / Bianco', weight: 5.6, hours: 0.40, extra: 0, price: 3, minStock: 2, note: 'Scheda tecnica: piatto 5 pz (21g+7g scarti)' },
  { code: '3D-011', name: 'Dinosauro Mini Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Rosso / Bianco / Giallo', weight: 7.2, hours: 0.44, extra: 0, price: 3, minStock: 2, note: 'Scheda tecnica: piatto 5 pz (16g+20g scarti)' },
  { code: '3D-014', name: 'Sdentato Flexi', category: 'Mini Animali Articolati', material: 'PLA Silk / Multicolore', variant: 'Nero / Bianco / Rosso / Verde', weight: 5.2, hours: 0.38, extra: 0, price: 3, minStock: 2, note: 'Scheda tecnica: piatto 5 pz (15g+11g scarti)' },
  { code: '3D-066', name: 'Furia Chiara Flexi', category: 'Mini Animali Articolati', material: 'PLA Silk / Multicolore', variant: 'Bianco / Azzurro / Nero', weight: 4.8, hours: 0.36, extra: 0, price: 3, minStock: 2, note: 'Scheda tecnica: piatto 5 pz (13g+11g scarti)' },
  { code: '3D-067', name: 'Draghetto Flexi', category: 'Mini Animali Articolati', material: 'PLA Silk / Multicolore', variant: 'Blu / Rosso / Bianco', weight: 7.5, hours: 0.45, extra: 0, price: 3, minStock: 3, note: 'Scheda tecnica: Draghetti blu / mini rossi' },
  { code: '3D-068', name: 'Coccodrillo Flexi', category: 'Mini Animali Articolati', material: 'PLA', variant: 'Verde / Bianco / Nero', weight: 4.7, hours: 0.39, extra: 0, price: 3, minStock: 2, note: 'Scheda tecnica: piatto Lontre e Coccodrilli' },

  // 2. Addobbi & Natale
  { code: '3D-015', name: 'Pallina di Natale con Iniziale', category: 'Addobbi & Natale', material: 'PLA', variant: 'Bianco / Rosso / Blu / Verde', weight: 5.5, hours: 0.33, extra: 0.10, price: 4, minStock: 10, note: 'Codice QR unico (include nastro 0,10 €)' },
  { code: '3D-017', name: 'Pallina Grinch Multicolore', category: 'Addobbi & Natale', material: 'PLA Silk / Multicolore', variant: 'Verde / Rosso / Bianco / Nero', weight: 10.8, hours: 0.76, extra: 0, price: 4, minStock: 4, note: 'Scheda tecnica: piatto 6 pz (53g+12g scarti)' },
  { code: '3D-023', name: 'Presepe Grande', category: 'Addobbi & Natale', material: 'PLA', variant: 'Bianco / Rosso', weight: 56.0, hours: 1.83, extra: 0, price: 8, minStock: 1, note: 'Scheda tecnica: 48g+8g scarti (QR unico Bianco/Rosso)' },
  { code: '3D-069', name: 'Presepe Piccolo', category: 'Addobbi & Natale', material: 'PLA', variant: 'Bianco / Rosso', weight: 28.0, hours: 0.95, extra: 0, price: 5, minStock: 2, note: 'Formato piccolo (QR unico Bianco/Rosso)' },
  { code: '3D-025', name: 'Portatovaglioli Natalizio Grande', category: 'Addobbi & Natale', material: 'PLA', variant: 'Rosso / Bianco', weight: 67.0, hours: 2.10, extra: 0, price: 10, minStock: 1, note: 'Scheda tecnica: Porta tovaglioli albero 67g' },
  { code: '3D-070', name: 'Portatovaglioli Natalizio Piccolo', category: 'Addobbi & Natale', material: 'PLA', variant: 'Bianco / Rosso', weight: 34.0, hours: 1.10, extra: 0, price: 5, minStock: 2, note: 'Scheda tecnica: Albero con palline 34g' },

  // 3. Orecchini & Gioielli (Fiocco di neve escluso)
  { code: '3D-071', name: 'Orecchini Grinch (Paio)', category: 'Orecchini & Gioielli', material: 'PLA Silk / Multicolore', variant: 'Verde / Rosso / Bianco / Nero', weight: 2.8, hours: 0.14, extra: 0.15, price: 5, minStock: 2, note: 'Scheda tecnica: Orecchini mano Grinch (include minuterie)' },
  { code: '3D-028', name: 'Orecchini Mandala (Paio)', category: 'Orecchini & Gioielli', material: 'PLA', variant: 'Bianco / Nero', weight: 2.0, hours: 0.15, extra: 0.15, price: 3, minStock: 4, note: 'Include ganci, anellini e bustina' },
  { code: '3D-030', name: 'Orecchini Zampetta di Cane (Paio)', category: 'Orecchini & Gioielli', material: 'PLA', variant: 'Rosso / Nero / Bianco', weight: 0.7, hours: 0.09, extra: 0.15, price: 3, minStock: 3, note: 'Include base lobo e bustina' },

  // 4. Portachiavi & Segnalibri
  { code: '3D-032', name: 'Portachiavi Lettera', category: 'Portachiavi & Segnalibri', material: 'PLA', variant: 'Blu / Rosso / Giallo', weight: 3.4, hours: 0.15, extra: 0.11, price: 3, minStock: 10, note: 'QR unico Blu/Rosso/Giallo (include anello + packaging 0,11 €)' },
  { code: '3D-034', name: 'Portachiavi Logo F1', category: 'Portachiavi & Segnalibri', material: 'PLA Silk / Multicolore', variant: 'Rosso / Bianco / Nero', weight: 24.4, hours: 0.35, extra: 0.11, price: 3, minStock: 4, note: 'Scheda tecnica: 73,2g/3 pz con spurgo + anello/packaging' },
  { code: '3D-072', name: 'Portachiavi One Piece Luffy', category: 'Portachiavi & Segnalibri', material: 'PLA', variant: 'Bianco / Multicolore', weight: 3.7, hours: 0.23, extra: 0.11, price: 3, minStock: 4, note: 'Scheda tecnica: Teste Luffy piatto 10 pz + anello/packaging' },
  { code: '3D-039', name: 'Segnalibro Loch Ness', category: 'Portachiavi & Segnalibri', material: 'PLA', variant: 'Azzurro', weight: 3.3, hours: 0.13, extra: 0, price: 4, minStock: 3, note: 'Scheda tecnica: Mostro Loch Ness azzurro (13g/4 pz)' },

  // 5. Decorazioni Casa & Regali
  { code: '3D-042', name: 'Porta Foto Mamma', category: 'Decorazioni Casa & Regali', material: 'PLA', variant: 'Rosso / Bianco', weight: 104.0, hours: 3.17, extra: 0, price: 12, minStock: 1, note: 'Scheda tecnica: Mamma porta foto 104g (190 min)' },
  { code: '3D-073', name: 'Porta Foto Nonni', category: 'Decorazioni Casa & Regali', material: 'PLA', variant: 'Bianco', weight: 39.0, hours: 1.25, extra: 0, price: 10, minStock: 1, note: 'Scheda tecnica: Nonni porta foto 39g (75 min)' },

  // 6. Giochi, Modellini & Tech
  { code: '3D-057', name: 'Tris con Scatola', category: 'Giochi, Modellini & Tech', material: 'PLA', variant: 'Nero / Blu / Bianco / Giallo', weight: 76.0, hours: 2.25, extra: 0, price: 8, minStock: 2, note: 'Set completo: scatola/tappo 64g + 5 X (6g) + 5 O (6g)' },
  { code: '3D-058', name: 'Reggi Telefono da Scrivania', category: 'Giochi, Modellini & Tech', material: 'PLA', variant: 'Rosa / Rosso / Ottanio', weight: 38.0, hours: 1.28, extra: 0, price: 6, minStock: 2, note: 'Scheda tecnica: Stand telefono scrivania (36g+2g)' },
  { code: '3D-059', name: 'Reggi Telefono da Viaggio', category: 'Giochi, Modellini & Tech', material: 'PLA', variant: 'Azzurro / Blu', weight: 31.0, hours: 1.08, extra: 0, price: 5, minStock: 2, note: 'Scheda tecnica: Supporto telefono compatto viaggio (30g+1g)' }
];

function buildCanonicalCatalogFormulas_(rowNum, salesEnd, sep) {
  const r = rowNum;
  return {
    9: '=IF(A' + r + '=""' + sep + '""' + sep + 'N(F' + r + ')*IFERROR(INDEX(\'Costi & Parametri\'!$C$14:$C$19' + sep + 'MATCH(D' + r + sep + '\'Costi & Parametri\'!$A$14:$A$19' + sep + '0))' + sep + '0)*(1+\'Costi & Parametri\'!$B$9)+N(G' + r + ')*\'Costi & Parametri\'!$B$8+N(H' + r + '))',
    11: '=IF(OR(A' + r + '=""' + sep + 'J' + r + '="")' + sep + '""' + sep + 'J' + r + '-I' + r + ')',
    13: '=IF(A' + r + '=""' + sep + '""' + sep + 'SUMIF(\'Registro Vendite\'!$C$5:$C$' + salesEnd + sep + 'A' + r + sep + '\'Registro Vendite\'!$F$5:$F$' + salesEnd + '))',
    14: '=IF(OR(A' + r + '=""' + sep + 'L' + r + '="")' + sep + '""' + sep + 'L' + r + '-M' + r + ')',
    16: '=IF(A' + r + '=""' + sep + '""' + sep + 'IF(L' + r + '=""' + sep + '"Da inserire"' + sep + 'IF(N' + r + '<=0' + sep + '"Esaurito"' + sep + 'IF(N' + r + '<=O' + r + sep + '"Ristampare"' + sep + '"Disponibile"))))',
    17: '=IF(OR(A' + r + '=""' + sep + 'J' + r + '="")' + sep + '""' + sep + 'IFERROR(K' + r + '/J' + r + sep + '0))',
    18: '=IF(A' + r + '=""' + sep + '""' + sep + 'SUMIF(\'Registro Vendite\'!$C$5:$C$' + salesEnd + sep + 'A' + r + sep + '\'Registro Vendite\'!$I$5:$I$' + salesEnd + '))',
    19: '=IF(OR(A' + r + '=""' + sep + 'J' + r + '=""' + sep + 'N' + r + '="")' + sep + '""' + sep + 'MAX(0' + sep + 'N' + r + ')*J' + r + ')'
  };
}

function ensureCatalogRowFormulas_(ss, sheet, targetRow, salesEnd, sep) {
  const formulaCols = [9, 11, 13, 14, 16, 17, 18, 19];
  const fallbackMap = buildCanonicalCatalogFormulas_(targetRow, salesEnd, sep);
  const templateRow = CONFIG.CATALOGO_START_ROW;

  for (let i = 0; i < formulaCols.length; i++) {
    const col = formulaCols[i];
    const dst = sheet.getRange(targetRow, col);
    const existingFormula = dst.getFormula();
    if (existingFormula && !isSpreadsheetErrorValue_(dst.getValue())) {
      continue;
    }
    const src = targetRow !== templateRow ? sheet.getRange(templateRow, col) : null;
    if (src && src.getFormula() && !isSpreadsheetErrorValue_(src.getValue())) {
      src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMULA, false);
      src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    } else {
      dst.setFormula(fallbackMap[col]);
    }
  }
}

/**
 * Allinea in modo non distruttivo "Catalogo & Magazzino" ai 31 prodotti portati ai mercatini:
 *  - Aggiunge la colonna U ("Mercatino": "Sì" / "No") se non esiste ancora;
 *  - Aggiorna nomi, varianti, pesi (g), tempi (h), costi extra (€) e prezzi (€) dei 31 articoli attivi;
 *  - Imposta "No" sugli articoli di laboratorio non portati ai mercatini senza cancellarli;
 *  - NON modifica MAI la colonna L ("Qtà Prodotta") né sovrascrive le formule (I, K, M, N, P, Q, R, S).
 */
function syncMarketCatalog_(ss) {
  throw new Error('Funzione legacy disabilitata: il Catalogo non deve essere sovrascritto dai vecchi codici 3D-.');
  const sheet = getRequiredSheet_(ss, CONFIG.SHEET_CATALOGO);
  const mCol = CONFIG.CATALOGO_MARKET_COL;

  if (typeof sheet.getMaxColumns === 'function' && sheet.getMaxColumns() < mCol) {
    while (sheet.getMaxColumns() < mCol) {
      sheet.insertColumnAfter(sheet.getMaxColumns());
    }
  }

  // Intestazioni colonna U (riga 4 e riga 5)
  const tHeader4 = sheet.getRange(4, 20);
  const uHeader4 = sheet.getRange(4, mCol);
  if (typeof tHeader4.copyTo === 'function') {
    tHeader4.copyTo(uHeader4, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    sheet.getRange(5, 20).copyTo(sheet.getRange(5, mCol), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  }
  uHeader4.setValue('FILTRO POS');
  sheet.getRange(5, mCol).setValue('Mercatino');

  let totalRow = findTotalRow_(sheet, CONFIG.CATALOGO_START_ROW, CONFIG.CATALOGO_TOTAL_LABEL);
  if (totalRow < CONFIG.CATALOGO_START_ROW) {
    throw new Error('Riga TOTALI non trovata nel foglio "' + CONFIG.SHEET_CATALOGO + '".');
  }

  const specByCode = new Map();
  for (let i = 0; i < MARKET_PRODUCTS_CATALOG_.length; i++) {
    const spec = MARKET_PRODUCTS_CATALOG_[i];
    specByCode.set(spec.code.toUpperCase(), spec);
  }

  let lastDataRow = totalRow - 1;
  const numRows = Math.max(0, lastDataRow - CONFIG.CATALOGO_START_ROW + 1);
  const existingValues = numRows > 0
    ? sheet.getRange(CONFIG.CATALOGO_START_ROW, 1, numRows, mCol).getValues()
    : [];

  const seenActiveCodes = new Set();
  const freeRows = [];
  let updatedCount = 0;
  let archivedCount = 0;
  let insertedCount = 0;

  const sep = getFormulaArgSeparator_(ss);
  const salesEnd = getSalesEndRow_(ss);

  for (let rIdx = 0; rIdx < existingValues.length; rIdx++) {
    const rowNum = CONFIG.CATALOGO_START_ROW + rIdx;
    const row = existingValues[rIdx];
    const rawCode = String(row[0] || '').trim().toUpperCase();

    if (!rawCode) {
      freeRows.push(rowNum);
      continue;
    }

    const spec = specByCode.get(rawCode);
    if (spec) {
      // Aggiorna solo colonne di input B..H (2..8), J (10), O (15 se vuota), T (20 se vuota) e U (21)
      sheet.getRange(rowNum, 2, 1, 7).setValues([[
        spec.name,
        spec.category,
        spec.material,
        spec.variant,
        spec.weight,
        spec.hours,
        spec.extra > 0 ? spec.extra : ''
      ]]);
      sheet.getRange(rowNum, 10).setValue(spec.price);
      if (row[14] === '' || row[14] === null || row[14] === undefined) {
        sheet.getRange(rowNum, 15).setValue(spec.minStock);
      }
      if (!String(row[19] || '').trim() && spec.note) {
        sheet.getRange(rowNum, 20).setValue(spec.note);
      }
      sheet.getRange(rowNum, mCol).setValue('Sì');
      ensureCatalogRowFormulas_(ss, sheet, rowNum, salesEnd, sep);
      seenActiveCodes.add(rawCode);
      updatedCount++;
    } else {
      // Articolo di laboratorio non portato ai mercatini -> resta in archivio con "No"
      sheet.getRange(rowNum, mCol).setValue('No');
      archivedCount++;
    }
  }

  // Inserisce i nuovi articoli mercatino non ancora presenti sul foglio
  const missingSpecs = [];
  for (let i = 0; i < MARKET_PRODUCTS_CATALOG_.length; i++) {
    const spec = MARKET_PRODUCTS_CATALOG_[i];
    if (!seenActiveCodes.has(spec.code.toUpperCase())) {
      missingSpecs.push(spec);
    }
  }

  if (missingSpecs.length > freeRows.length) {
    const needed = missingSpecs.length - freeRows.length;
    sheet.insertRowsBefore(totalRow, needed);
    for (let addIdx = 0; addIdx < needed; addIdx++) {
      freeRows.push(totalRow + addIdx);
    }
    totalRow += needed;
    lastDataRow = totalRow - 1;
  }

  for (let mIdx = 0; mIdx < missingSpecs.length; mIdx++) {
    const spec = missingSpecs[mIdx];
    const targetRow = freeRows.shift();

    sheet.getRange(targetRow, 1, 1, 8).setValues([[
      spec.code,
      spec.name,
      spec.category,
      spec.material,
      spec.variant,
      spec.weight,
      spec.hours,
      spec.extra > 0 ? spec.extra : ''
    ]]);
    sheet.getRange(targetRow, 10).setValue(spec.price);
    sheet.getRange(targetRow, 15).setValue(spec.minStock);
    sheet.getRange(targetRow, 20, 1, 2).setValues([[spec.note || '', 'Sì']]);
    ensureCatalogRowFormulas_(ss, sheet, targetRow, salesEnd, sep);
    insertedCount++;
  }

  // Formula conteggio attivi sulla riga TOTALI in colonna U + menu a tendina Sì/No (se disponibile)
  sheet.getRange(totalRow, mCol).setFormula(
    '=COUNTIF(U' + CONFIG.CATALOGO_START_ROW + ':U' + lastDataRow + sep + '"Sì")&" attivi"'
  );

  if (typeof SpreadsheetApp.newDataValidation === 'function') {
    const rule = SpreadsheetApp.newDataValidation()
      .requireValueInList(['Sì', 'No'], true)
      .setAllowInvalid(false)
      .build();
    const flagRange = sheet.getRange(CONFIG.CATALOGO_START_ROW, mCol, lastDataRow - CONFIG.CATALOGO_START_ROW + 1, 1);
    if (typeof flagRange.setDataValidation === 'function') {
      flagRange.setDataValidation(rule);
    }
  }

  // Se il catalogo si è espanso oltre riga 125, riallinea anche i range di Registro Vendite
  healWorkbookFormulas_(ss);

  return {
    activeCount: MARKET_PRODUCTS_CATALOG_.length,
    updatedCount: updatedCount,
    insertedCount: insertedCount,
    archivedCount: archivedCount,
    totalCatalogRows: updatedCount + insertedCount + archivedCount
  };
}

/**
 * Funzione eseguibile con 1 clic dall'editor Google Apps Script (menu funzioni -> Esegui)
 * per aggiornare il foglio "Catalogo & Magazzino" ai 31 articoli reali da mercatino.
 */
function allineaCatalogoMercatini() {
  throw new Error('Funzione legacy disabilitata. Aggiungi i prodotti nel Catalogo del foglio.');
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const res = syncMarketCatalog_(ss);
  SpreadsheetApp.flush();
  Logger.log(
    'Allineamento Catalogo Mercatini completato! Attivi: ' +
      res.activeCount +
      ' (aggiornati: ' +
      res.updatedCount +
      ', nuovi aggiunti: ' +
      res.insertedCount +
      ') | Archiviati (No): ' +
      res.archivedCount
  );
  return res;
}


/**
 * MIGRAZIONE ESPLICITA SOLO DA EDITOR, su una COPIA del foglio dopo verifica.
 * Congela i valori attuali dello storico (D/E/G/J) senza cambiare
 * le somme: futuri prezzi del Catalogo non riscrivono le vendite passate.
 * NON è mai chiamata automaticamente dal POS o dal bootstrap.
 */
function inventiaCongelaStoricoVendite() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ui = SpreadsheetApp.getUi();
  const sheet = getRequiredSheet_(ss, CONFIG.SHEET_VENDITE);
  const props = PropertiesService.getDocumentProperties();
  if (!props) throw new Error('Esegui dal progetto Apps Script collegato al foglio.');
  const marker = 'INVENTIA_STORICO_FROZEN_V2';
  if (props.getProperty(marker)) {
    ui.alert('Storico già congelato. Nessuna modifica effettuata.');
    return;
  }
  const first = CONFIG.VENDITE_START_ROW, last = CONFIG.VENDITE_WRITE_START_ROW - 1;
  const n = last-first+1;
  const data = sheet.getRange(first,3,n,8).getValues();
  let filled = 0;
  data.forEach((v,i)=>{
    const code = String(v[0] || '').trim();
    if (!code) return;
    if (typeof v[4] !== 'number' || !isFinite(v[4]) ||
        typeof v[7] !== 'number' || !isFinite(v[7])) {
      throw new Error('Riga storica '+(first+i)+': prezzo/costo non numerico. Verifica prima di congelare.');
    }
    filled++;
  });
  const result = ui.alert('Conferma congelamento storico',
    'Saranno fissati i valori ATTUALI di nome, categoria, prezzo e costo per '+
    filled+' righe già registrate (righe '+first+'-'+last+'). Prima controlla il totale delle vendite e crea un backup. Continuare?',
    ui.ButtonSet.YES_NO);
  if (result !== ui.Button.YES) return;
  const lock=LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    if (props.getProperty(marker)) return;
    // Rilegge sotto lock, perché altri utenti potrebbero aver modificato il foglio.
    const rows = sheet.getRange(first,3,n,8).getValues();
    sheet.getRange(first,4,n,2).setValues(rows.map(v=>[v[1],v[2]]));
    sheet.getRange(first,7,n,1).setValues(rows.map(v=>[v[4]]));
    sheet.getRange(first,10,n,1).setValues(rows.map(v=>[v[7]]));
    SpreadsheetApp.flush();
    props.setProperty(marker,JSON.stringify({sheetId:sheet.getSheetId(),at:new Date().toISOString(),count:filled}));
    ui.alert('Storico congelato. Controlla che incassi e costi coincidano con il backup.');
  } finally { lock.releaseLock(); }
}
