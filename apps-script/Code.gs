/**
 * Mercatini 3D — Backend Google Apps Script
 * Calibrato sul foglio "Gestione Mercatini 3D":
 *  - Catalogo : righe 6..115 (TOTALI riga 116); Magazzino righe 6..115
 *  - Registro Vendite : storico 5..74, vendite nuove da 75 (TOTALI iniziale riga 308)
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
  SHEET_TX_LEDGER: 'Transazioni POS [AUTO]',
  TX_ID_COLUMN: 14, // Registro Vendite!N: ID persistente della riga
  TX_ID_HEADER: 'ID transazione [AUTO]',
  TX_LEDGER_HEADERS: ['Data operazione', 'ID transazione', 'Evento', 'Riga vendita', 'Codice articolo'],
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

    if (action === 'marketReport') {
      return jsonResponse_({ok:true,schema:CONFIG.API_SCHEMA,marketReportVersion:1,action:'marketReport',timestamp:new Date().toISOString(),...readMarketReport_(ss)});
    }

    if (action === 'ping') {
      return jsonResponse_({
        ok: true,
        action: 'ping',
        schema: CONFIG.API_SCHEMA,
        txLedgerVersion: isTxLedgerReady_(ss) ? 1 : 0,
        fastUndoVersion: isTxLedgerReady_(ss) ? 1 : 0,
        paidSaleReconciliationVersion: 1,
        marketReportVersion: 1,
        spreadsheetName: ss.getName(),
        timestamp: new Date().toISOString()
      });
    }

    return jsonResponse_({
      ok: true,
      schema: CONFIG.API_SCHEMA,
      txLedgerVersion: isTxLedgerReady_(ss) ? 1 : 0,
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
        reconciliationWarnings: result.reconciliationWarnings,
        products: readCatalog_(ss),
        recentSales: readRecentSales_(ss, CONFIG.RECENT_SALES_LIMIT)
      });
    }

    if (action === 'undoSale' || action === 'undoSaleChecked') {
      // undoSaleChecked è un'azione NUOVA: le vecchie versioni del backend
      // la rifiutano. Il client può quindi inviarla subito senza ping iniziale.
      // Entrambi i percorsi usano gli stessi controlli su txId/riga/codice.
      const undoResult = undoSale_(ss, payload);
      SpreadsheetApp.flush();

      if (action === 'undoSaleChecked') {
        // Non rileggere tutto il Catalogo e lo Storico dentro il lock:
        // il client aggiornerà questi dati separatamente dopo la conferma.
        return jsonResponse_({
          ok: true,
          action: 'undoSaleChecked',
          timestamp: new Date().toISOString(),
          undone: undoResult
        });
      }
      // Vecchio protocollo conservato per i dispositivi non aggiornati.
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
  // Colonne A (1) .. N (14). La N contiene l'ID duraturo della vendita.
  const values = sheet.getRange(CONFIG.VENDITE_START_ROW, 1, numRows, 14).getValues();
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
      note: String(row[12] || '').trim(),
      txId: sanitizeTxId_(row[13]) || null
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
  const txLog = loadTxLedger_(ss, sheet);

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
  const reconciliationWarnings = [];

  // Trova tutte le righe libere correnti in colonna C tra VENDITE_START_ROW e totalRow - 1
  let freeRows = findSafeSalesRows_(sheet, CONFIG.VENDITE_WRITE_START_ROW, totalRow - 1);

  for (let i = 0; i < salesList.length; i++) {
    const item = salesList[i] && typeof salesList[i] === 'object' ? salesList[i] : {};
    const txId = sanitizeTxId_(item.txId);
    const code = sanitizeCode_(item.code);

    if (!txId) {
      errors.push({index:i,code,codeError:'TX_ID_REQUIRED',
        error:'ID transazione mancante o non valido: aggiorna la Cassa e riprova.'});
      continue;
    }
    const previous = txLog.used.get(txId);
    if (previous || processedSet.has(txId)) {
      if (previous && previous.code && previous.code !== code) {
        errors.push({index:i,txId,code,codeError:'TX_ID_CONFLICT',
          error:'ID transazione già usato per un altro articolo. Non ripetere la vendita.'});
      } else {
        skippedDuplicates.push({txId,code});
      }
      continue;
    }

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

    const stockInfo = stockByCode.get(code);
    // Solo una vendita già incassata sul dispositivo può superare un'anomalia
    // del Magazzino. Il PIN e il txId restano obbligatori; non si inventano codici
    // o prezzi, e l'anomalia viene salvata in modo visibile nel Registro.
    const paidLocally = item.paidLocally === true;
    if (!stockInfo) {
      errors.push({index:i,txId,code,codeError:'PRODUCT_NOT_FOUND',
        error:'Vendita incassata da verificare: articolo '+code+' non più presente nel Catalogo. Non cancellare dalla coda.'});
      continue;
    }
    if (!stockInfo.marketActive && !paidLocally) {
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
    const rawAvailable = stockInfo.remaining;
    const knownStock = rawAvailable !== null && rawAvailable !== undefined &&
      Number.isFinite(Number(rawAvailable));
    const available = knownStock ? Math.floor(Number(rawAvailable)) : null;
    const needsReview = !stockInfo.marketActive || available === null || qty > available;
    if (needsReview && !paidLocally) {
      if (available === null) {
        errors.push({index:i,txId,code,codeError:'STOCK_NOT_COUNTED',
          error:'Conta prima la scorta reale in Magazzino!C per ' + code + '.'});
      } else {
        errors.push({index:i,txId,code,codeError:available <= 0?'OUT_OF_STOCK':'INSUFFICIENT_STOCK',
          available:Math.max(0,available),
          error:'Disponibilità insufficiente per '+code+': richiesti '+qty+
            ', disponibili '+Math.max(0,available)+'.'});
      }
      continue;
    }
    const stockWarning = needsReview
      ? 'SCORTE DA VERIFICARE' + (!stockInfo.marketActive ? ' - articolo disattivato' : '') +
        (available === null ? ' - conteggio mancante' :
          ' - disponibili '+available+', venduti '+qty)
      : '';
    // Non correggere artificialmente il Magazzino: una scorta negativa deve
    // restare visibile come "Verificare", perché i pezzi sono stati consegnati.
    if (available !== null) stockInfo.remaining = available - qty;

    // Se le righe libere stanno per finire, espande automaticamente prima della riga TOTALI
    if (freeRows.length === 0) {
      totalRow = expandSalesRows_(sheet, totalRow, CONFIG.EXPAND_ROWS_CHUNK);
      freeRows = findSafeSalesRows_(sheet, CONFIG.VENDITE_WRITE_START_ROW, totalRow - 1);
      if (freeRows.length === 0) {
        throw new Error('Impossibile trovare o creare righe libere in "' + CONFIG.SHEET_VENDITE + '".');
      }
    }

    const targetRow = freeRows.shift();
    const saleDate = parseSpreadsheetDate_(ss, item.date);
    const market = sanitizeCellText_(item.market, CONFIG.MAX_MARKET_LEN);
    const payment = normalizePayment_(item.payment, validPayments);
    const rawNote = String(item.note || '');
    const note = sanitizeCellText_(
      stockWarning ? '[SCORTE DA VERIFICARE] '+rawNote : rawNote,
      CONFIG.MAX_NOTE_LEN
    );

    // Scrittura coerente A:N in UN SOLO setValues, mantenendo le formule I e K.
    // N conserva l'ID per verificare l'annullamento e recuperare POST interrotti.
    const unitCost = stockInfo.unitCost === null ? 0 : stockInfo.unitCost;
    const formulas = sheet.getRange(targetRow, 9, 1, 3).getFormulas()[0];
    if (!formulas[0] || !formulas[2]) {
      throw new Error('Formule I/K mancanti alla riga '+targetRow+
        ': nessuna vendita scritta. Ripristina prima le formule.');
    }
    sheet.getRange(targetRow, 1, 1, CONFIG.TX_ID_COLUMN).setValues([[
      saleDate, market, code, stockInfo.name, stockInfo.category, qty, price, discount,
      formulas[0], roundCurrency_(qty * unitCost), formulas[2], payment, note, txId
    ]]);
    SpreadsheetApp.flush(); // N rende riconoscibile la vendita anche se la risposta si perde.
    txLog.sheet.appendRow([new Date(), txId, 'VENDITA', targetRow, code]);
    txLog.used.set(txId, {row:targetRow,code});
    processedSet.add(txId);
    if (stockWarning) {
      reconciliationWarnings.push({txId,code,row:targetRow,
        codeError:'STOCK_RECONCILIATION',message:stockWarning});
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
    errors: errors,
    reconciliationWarnings: reconciliationWarnings
  };
}

function undoSale_(ss, payload) {
  const rowNum = parseInt(payload.row, 10);
  const expectedCode = sanitizeCode_(payload.code);
  const txId = sanitizeTxId_(payload.txId);

  if (!txId) {
    throw new Error('Annullamento protetto: ID transazione obbligatorio. Le vecchie righe senza ID vanno verificate manualmente.');
  }
  if (!rowNum || !expectedCode) {
    throw new Error('Parametri "row" e "code" obbligatori e validi per annullare una vendita.');
  }

  const sheet = getRequiredSheet_(ss, CONFIG.SHEET_VENDITE);
  const totalRow = findTotalRow_(sheet, CONFIG.VENDITE_START_ROW, CONFIG.VENDITE_TOTAL_LABEL);

  if (rowNum < CONFIG.VENDITE_WRITE_START_ROW || (totalRow > 0 && rowNum >= totalRow)) {
    throw new Error('Numero di riga fuori intervallo: ' + rowNum);
  }

  const txLog = loadTxLedger_(ss, sheet);
  const currentCode = String(sheet.getRange(rowNum, 3).getValue() || '').trim().toUpperCase();
  const storedTxId = sanitizeTxId_(sheet.getRange(rowNum,CONFIG.TX_ID_COLUMN).getValue());
  if (!storedTxId || storedTxId !== txId) {
    throw new Error('Annullamento bloccato: ID della vendita diverso o assente nella riga '+rowNum+'.');
  }
  const registered = txLog.used.get(txId);
  if (!registered || registered.code !== expectedCode || registered.row !== rowNum) {
    throw new Error('Annullamento bloccato: ID non coerente con il Registro permanente.');
  }
  if (currentCode !== expectedCode) {
    throw new Error(
      'Verifica fallita alla riga ' + rowNum + ': atteso ' + expectedCode + ', trovato ' + (currentCode || 'vuoto') + '.'
    );
  }

  // Il registro degli ID è APPEND-ONLY: non eliminare mai l'ID dalla memoria
  // dei processati, neppure dopo annullamento. Un replay offline non deve
  // ricreare una vendita intenzionalmente annullata.
  const formulas = sheet.getRange(rowNum,9,1,3).getFormulas()[0];
  if (!formulas[0] || !formulas[2]) {
    throw new Error('Formule I/K mancanti: annullamento bloccato.');
  }
  txLog.sheet.appendRow([new Date(), txId, 'ANNULLATA', rowNum, expectedCode]);
  sheet.getRange(rowNum,1,1,CONFIG.TX_ID_COLUMN).setValues([[
    '', '', '', '', '', '', '', '', formulas[0], '', formulas[2], '', '', ''
  ]]);

  return { row: rowNum, code: expectedCode, txId };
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

/**
 * Journal immutabile degli ID: resta anche dopo l'annullamento e non ruota
 * dopo 400 vendite. N di Registro Vendite conserva la corrispondenza riga/ID.
 * Ogni POST è già serializzato da ScriptLock in doPost.
 */
function isTxLedgerReady_(ss) {
  const sales=ss.getSheetByName(CONFIG.SHEET_VENDITE);
  const journal=ss.getSheetByName(CONFIG.SHEET_TX_LEDGER);
  if(!sales || !journal)return false;
  const header=String(sales.getRange(4,CONFIG.TX_ID_COLUMN).getValue()||'');
  if(header!==CONFIG.TX_ID_HEADER)return false;
  const titles=journal.getRange(1,1,1,5).getValues()[0].map(String);
  return titles.join('|')===CONFIG.TX_LEDGER_HEADERS.join('|');
}

function loadTxLedger_(ss, salesSheet) {
  const journal = ss.getSheetByName(CONFIG.SHEET_TX_LEDGER);
  const header = String(salesSheet.getRange(4,CONFIG.TX_ID_COLUMN).getValue()||'');
  if (!journal || header !== CONFIG.TX_ID_HEADER) {
    throw new Error('Registro ID POS non configurato. Esegui inventiaPreparaTransazioniPOS dal progetto Apps Script prima di vendere.');
  }
  const headings = journal.getRange(1,1,1,5).getValues()[0].map(String);
  if (headings.join('|') !== CONFIG.TX_LEDGER_HEADERS.join('|')) {
    throw new Error('Intestazioni del registro ID POS modificate. Operazione interrotta per sicurezza.');
  }
  const used = new Map();
  const logged = new Set();
  const count = journal.getLastRow() - 1;
  if(count>0) {
    const entries = journal.getRange(2,1,count,5).getValues();
    for(let i=0;i<entries.length;i++) {
      const row = entries[i];
      const id = sanitizeTxId_(row[1]),event=String(row[2]||'').trim();
      if(!id || !['VENDITA','ANNULLATA','PRECEDENTE'].includes(event)) {
        throw new Error('Registro ID POS incoerente alla riga '+(i+2)+'.');
      }
      if(event==='VENDITA' || event==='PRECEDENTE') {
        const code = event==='VENDITA' ? sanitizeCode_(row[4]) : '';
        const saleRow = event==='VENDITA' ? Number(row[3]) : 0;
        if(event==='VENDITA' && (!code || !Number.isInteger(saleRow) ||
             saleRow<CONFIG.VENDITE_WRITE_START_ROW)) {
          throw new Error('Registro ID POS danneggiato alla riga '+(i+2)+'.');
        }
        if(used.has(id)) throw new Error('ID duplicato nel Registro ID POS: '+id);
        used.set(id,{code,row:saleRow});
        logged.add(id);
      }
    }
  }
  // Salva in modo definitivo gli ultimi ID del backend precedente (massimo 400).
  // Le operazioni più vecchie, già dimenticate dal backend precedente, non
  // possono essere ricostruite retroattivamente: non inventiamo associazioni.
  const legacy = loadProcessedTxIds_();
  for(const id of legacy) {
    const clean = sanitizeTxId_(id);
    if(clean && !used.has(clean)) {
      journal.appendRow([new Date(),clean,'PRECEDENTE',0,'']);
      used.set(clean,{code:'',row:0});
      logged.add(clean);
    }
  }
  // Ripara il caso: vendita A:N completata ma journal non scritto per perdita rete
  // o interruzione successiva. N + riga esistente fanno fede.
  const total = findTotalRow_(salesSheet,CONFIG.VENDITE_WRITE_START_ROW,CONFIG.VENDITE_TOTAL_LABEL);
  if(total<=CONFIG.VENDITE_WRITE_START_ROW) throw new Error('Riga TOTALI vendite non trovata.');
  const active = salesSheet.getRange(CONFIG.VENDITE_WRITE_START_ROW,3,
    total-CONFIG.VENDITE_WRITE_START_ROW,CONFIG.TX_ID_COLUMN-2).getValues();
  for(let i=0;i<active.length;i++) {
    const code = String(active[i][0]||'').trim().toUpperCase();
    const id = sanitizeTxId_(active[i][CONFIG.TX_ID_COLUMN-3]);
    const rawId = String(active[i][CONFIG.TX_ID_COLUMN-3]||'').trim();
    if(rawId && !id) throw new Error('ID malformato in Registro Vendite!N'+(i+CONFIG.VENDITE_WRITE_START_ROW));
    if(!id)continue;
    if(!code) throw new Error('ID presente senza codice nella riga '+(i+CONFIG.VENDITE_WRITE_START_ROW)+'. Verifica prima di vendere.');
    const rowNum = i + CONFIG.VENDITE_WRITE_START_ROW;
    const previous = used.get(id);
    if(previous && (previous.code && (previous.code!==code || previous.row!==rowNum))) {
      throw new Error('ID incongruente tra Registro e Journal: '+id);
    }
    if(!logged.has(id)) {
      journal.appendRow([new Date(),id,'VENDITA',rowNum,code]);
      logged.add(id);
      used.set(id,{code,row:rowNum});
    } else if(previous && !previous.code) {
      // Un ID PRECEDENTE e una vendita attiva associata non devono entrare in conflitto.
      used.set(id,{code,row:rowNum});
    }
  }
  return {sheet:journal,used};
}

/** Setup ESPLICITO, idempotente e non distruttivo per il Registro ID POS. */
function inventiaPreparaTransazioniPOS() {
  const lock=LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss=SpreadsheetApp.getActiveSpreadsheet();
    const sales=getRequiredSheet_(ss,CONFIG.SHEET_VENDITE);
    if(sales.getMaxColumns()<CONFIG.TX_ID_COLUMN) {
      throw new Error('Registro Vendite senza colonna N: crea prima una copia e verifica la struttura.');
    }
    const current=String(sales.getRange(4,CONFIG.TX_ID_COLUMN).getValue()||'');
    if(current && current!==CONFIG.TX_ID_HEADER) {
      throw new Error('N4 già occupata: non la sovrascrivo.');
    }
    let log=ss.getSheetByName(CONFIG.SHEET_TX_LEDGER);
    if(!log) log=ss.insertSheet(CONFIG.SHEET_TX_LEDGER);
    if(log.getLastRow()===0) log.getRange(1,1,1,5).setValues([CONFIG.TX_LEDGER_HEADERS]);
    else if(log.getRange(1,1,1,5).getValues()[0].join('|')!==CONFIG.TX_LEDGER_HEADERS.join('|')) {
      throw new Error('Registro ID POS già esistente con intestazioni diverse.');
    }
    if(!current) sales.getRange(4,CONFIG.TX_ID_COLUMN).setValue(CONFIG.TX_ID_HEADER);
    // Nessuna cella storica o nuova viene toccata.
    loadTxLedger_(ss,sales);
    sales.hideColumns(CONFIG.TX_ID_COLUMN);
    log.hideSheet();
    SpreadsheetApp.flush();
    Logger.log('Registro ID POS pronto. Le vendite esistenti senza ID rimangono inalterate.');
  }finally{lock.releaseLock();}
}

/** Controllo in sola lettura, utilizzabile prima di un aggiornamento. */
function inventiaVerificaTransazioniPOS() {
  const ss=SpreadsheetApp.getActiveSpreadsheet();
  const log=ss.getSheetByName(CONFIG.SHEET_TX_LEDGER);
  const sales=getRequiredSheet_(ss,CONFIG.SHEET_VENDITE);
  if(!log || String(sales.getRange(4,CONFIG.TX_ID_COLUMN).getValue()||'')!==CONFIG.TX_ID_HEADER) {
    throw new Error('Registro ID POS da preparare.');
  }
  const rows=log.getLastRow();
  Logger.log('Registro ID POS: '+Math.max(0,rows-1)+' eventi memorizzati. N4 configurata.');
}

function findSafeSalesRows_(sheet, startRow, endRow) {
  if (endRow < startRow) return [];
  const data = sheet.getRange(startRow,1,endRow-startRow+1,CONFIG.TX_ID_COLUMN).getValues();
  const free=[];
  // I/K sono formule precompilate; qualsiasi altro contenuto segnala una
  // vendita incompleta o una riga riservata che NON possiamo sovrascrivere.
  const inputIdx = [0,1,2,3,4,5,6,7,9,11,12,13];
  for(let i=0;i<data.length;i++) {
    if(inputIdx.every(k=>data[i][k]===''||data[i][k]===null))free.push(startRow+i);
  }
  return free;
}

/**
 * Inserisce nuove righe PRIMA dell'ultima riga dati (totalRow - 1) in modo che
 * Google Sheets espanda automaticamente i riferimenti $5:$304 in tutti i SUMIF
 * dei fogli "Catalogo" e "Mercatini & Spese", copiando formule e validazioni.
 */
function expandSalesRows_(sheet, totalRow, count) {
  const anchorRow = totalRow - 1;
  sheet.insertRowsBefore(anchorRow, count);

  const templateRow = anchorRow - 1;
  const formulaCols = [9, 11]; // Le altre colonne sono SNAPSHOT, non formule da copiare.
  for (let c = 0; c < formulaCols.length; c++) {
    const col = formulaCols[c];
    const src = sheet.getRange(templateRow, col);
    const dst = sheet.getRange(anchorRow, col, count, 1);
    src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMULA, false);
    src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  }

  // Copia la convalida dati e il formato di colonna L (Pagamento) e celle di input
  const inputCols = [1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 13, 14];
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
  // Vietato modificare silenziosamente gli ID: due ID diversi non devono
  // mai diventare uguali dopo la sanitizzazione.
  return /^[A-Za-z0-9_-]{1,64}$/.test(cleaned) ? cleaned : '';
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

// Le formule storiche dei prezzi non vengono mai rigenerate: usiamo snapshot fissi.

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

function healSalesSheetFormulas_() {
  throw new Error('Riparazione automatica delle vendite disabilitata per proteggere lo storico.');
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

function healWorkbookFormulas_() {
  throw new Error('Riparazione automatica legacy disabilitata per proteggere lo storico.');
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
 * IL VECCHIO ALLINEAMENTO 3D-xxx È STATO RIMOSSO.
 * Era incompatibile con il Catalogo ART-xxx e poteva sovrascrivere prezzi,
 * nomi e categorie di prodotti reali.
 * ============================================================================ */
function syncMarketCatalog_() {
  throw new Error('Allineamento catalogo legacy disabilitato.');
}
function allineaCatalogoMercatini() {
  throw new Error('Funzione legacy disabilitata. Aggiungi i prodotti nel Catalogo.');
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


// Resoconto: sola lettura, nessuna modifica alle celle o ai dati storici.
function buildMarketReport_(sales, events, costs, methods) {
  const clean=v=>String(v==null?'':v).trim();
  const number=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
  const money=v=>Math.round((v+Number.EPSILON)*100)/100;
  const key=v=>clean(v).toUpperCase();
  const costMap=new Map(), duplicateCosts=new Set();
  for(const r of costs){const c=key(r[6]);if(!c)continue;if(costMap.has(c))duplicateCosts.add(c);costMap.set(c,number(r[2]));}
  const labels=[...new Set(methods.map(clean).filter(Boolean))];
  const eventMap=new Map();
  function bucket(name){
    if(!eventMap.has(name))eventMap.set(name,{name,date:'',place:'',eventRows:0,articleIncome:0,fishingIncome:0,registeredCost:0,placeCost:0,extraCost:0,prizeCost:0,qty:0,lines:0,discount:0,missingHistorical:0,zeroHistorical:0,missingPrize:0,invalid:0,missingTechnicalQty:0,uncoveredIncome:0,technicalCost:0,payments:new Map(labels.map(x=>[x,0])),unattributed:0,products:new Map()});
    return eventMap.get(name);
  }
  for(const r of events){const name=clean(r[0]);if(!name)continue;const b=bucket(name);b.eventRows++;if(b.eventRows===1){b.date=clean(r[1]);b.place=clean(r[2]);}else{b.date='Più date';b.place='Più righe evento';}
    for(const [prop,i] of [['placeCost',3],['extraCost',4],['fishingIncome',12],['prizeCost',13]]){const n=number(r[i]);if(n===null&&clean(r[i])!=='')b.invalid++;else if(n!==null){if(n<0)b.invalid++;b[prop]+=n;}}
    if((number(r[12])||0)>0&&number(r[13])===null)b.missingPrize++;
  }
  for(const r of sales){
    const c=key(r[2]);if(!/^ART-/.test(c))continue;
    const b=bucket(clean(r[1]));const q=number(r[5]), income=number(r[8]), historic=number(r[9]), discount=number(r[7]);
    if(q===null||q<=0||!Number.isInteger(q)||income===null||income<0){b.invalid++;continue;}
    if(discount===null&&clean(r[7])!==''||discount!==null&&discount<0)b.invalid++;
    b.qty+=q;b.lines++;b.articleIncome+=income;b.discount+=discount||0;
    if(historic===null||historic<0)b.missingHistorical+=q;else{b.registeredCost+=historic;if(historic===0)b.zeroHistorical+=q;}
    const pay=labels.find(x=>key(x)===key(r[11]));if(pay)b.payments.set(pay,b.payments.get(pay)+income);else b.unattributed+=income;
    let p=b.products.get(c);if(!p){const candidate=costMap.get(c);p={code:c,name:clean(r[3])||c,qty:0,income:0,unitCost:!duplicateCosts.has(c)&&candidate!=null&&candidate>0?candidate:null};b.products.set(c,p);}
    p.qty+=q;p.income+=income;
  }
  const groups=[...eventMap.values()];
  function summarize(selected){
    const r={articleIncome:0,fishingIncome:0,registeredCost:0,placeCost:0,extraCost:0,prizeCost:0,qty:0,lines:0,discount:0,missingHistorical:0,zeroHistorical:0,missingPrize:0,invalid:0,missingTechnicalQty:0,uncoveredIncome:0,technicalCost:0,unattributed:0};
    const products=new Map(), payments=new Map(labels.map(x=>[x,0]));
    for(const b of selected){
      for(const k of Object.keys(r))r[k]+=b[k]||0;
      for(const [k,v] of b.payments)payments.set(k,(payments.get(k)||0)+v);
      for(const p of b.products.values()){const a=products.get(p.code)||{...p,qty:0,income:0};a.qty+=p.qty;a.income+=p.income;products.set(p.code,a);}
    }
    const items=[...products.values()].map(p=>{
      if(p.unitCost===null){r.missingTechnicalQty+=p.qty;r.uncoveredIncome+=p.income;return {...p,technicalCost:null,margin:null};}
      const total=p.qty*p.unitCost;r.technicalCost+=total;return {...p,technicalCost:total,margin:p.income-total};
    }).sort((a,b)=>b.income-a.income||a.code.localeCompare(b.code));
    r.totalIncome=money(r.articleIncome+r.fishingIncome);r.expenses=r.placeCost+r.extraCost+r.prizeCost;
    r.historicalProfit=r.totalIncome-r.registeredCost-r.expenses;
    r.historicalMargin=r.totalIncome>0?r.historicalProfit/r.totalIncome:null;
    r.technicalProfit=r.missingTechnicalQty||r.missingPrize||r.invalid?null:r.totalIncome-r.technicalCost-r.expenses;
    r.payments=[...payments].map(([label,amount])=>({label,amount:money(amount)}));r.products=items;
    r.unattributed=money(r.unattributed);return r;
  }
  return {all:summarize(groups),markets:groups.map(b=>({name:b.name,date:b.date,place:b.place,eventRows:b.eventRows,report:summarize([b])})).sort((a,b)=>a.name.localeCompare(b.name))};
}

function readMarketReport_(ss) {
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(10000))throw new Error('Vendite in sincronizzazione: riprova fra poco.');
  try {
    const sales=getRequiredSheet_(ss,CONFIG.SHEET_VENDITE), events=getRequiredSheet_(ss,CONFIG.SHEET_MERCATINI), costs=getRequiredSheet_(ss,'Costi Mercatino');
    const salesEnd=findTotalRow_(sales,CONFIG.VENDITE_START_ROW,CONFIG.VENDITE_TOTAL_LABEL), eventEnd=findTotalRow_(events,CONFIG.MERCATINI_START_ROW,CONFIG.MERCATINI_TOTAL_LABEL);
    if(salesEnd<CONFIG.VENDITE_START_ROW||eventEnd<CONFIG.MERCATINI_START_ROW)throw new Error('Riga TOTALI non trovata: resoconto non disponibile.');
    const read=(sheet,start,end,width)=>end>=start?sheet.getRange(start,1,end-start+1,width).getValues():[];
    const eventRows=read(events,CONFIG.MERCATINI_START_ROW,eventEnd-1,14).map(r=>{r[1]=formatSpreadsheetDate_(ss,r[1]);return r;});
    return buildMarketReport_(read(sales,CONFIG.VENDITE_START_ROW,salesEnd-1,12),eventRows,read(costs,5,costs.getLastRow(),7),readPaymentMethods_(ss));
  } finally {lock.releaseLock();}
}
