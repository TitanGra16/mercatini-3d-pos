/**
 * INVENTÍA | REVISIONE ASSISTITA DELLE VENDITE STORICHE
 * Installare nello stesso progetto Apps Script ASSOCIATO al Google Sheet.
 *
 * Non modifica nessun dato all'installazione: attivare manualmente dal
 * menu dell'editor inventiaAttivaRevisioneVenditeStoriche().
 *
 * Per le righe 5:74 del Registro, quando l'utente modifica SOLO C (codice):
 *   - D/E: nome e categoria copiati dal Catalogo, foto statica del dato;
 *   - G: propone il PREZZO ATTUALE solo se la cella è vuota, con nota;
 *   - J: propone il COSTO ATTUALE x QUANTITÀ solo se J è vuota, con nota;
 *   - I/K: ripristina le formule SOLO se sono vuote, senza cancellare importi.
 * Quando l'utente cambia F (quantità), aggiorna J solo se J era una stima
 * automatica riconoscibile dalla nota. Se cambia G/J manualmente, la stima
 * diventa un dato confermato dall'utente, senza ulteriori sovrascritture.
 *
 * NON indovina date, mercato, quantità, prezzo storico, pagamenti, sconti.
 * NON tocca la riga 75+ e non sostituisce cifre o note già esistenti.
 * Usa trigger installabili con nomi dedicati, NON definisce onEdit/onOpen:
 * può convivere con Magazzino.gs e SincronizzaCatalogo.gs.
 */
var INVENTIA_STORICO_CFG = Object.freeze({
  sheet: 'Registro Vendite',
  catalog: 'Catalogo',
  first: 5,
  last: 74,
  enabledProperty: 'INVENTIA_STORICO_REVIEW_ENABLED_V1',
  marker: '[INVENTIA_STORICO_STIMA_V1]',
  editHandler: 'inventiaRevisioneVenditeOnEdit',
  openHandler: 'inventiaRevisioneVenditeOnOpen'
});

/** Test preliminare, senza nessuna scrittura sul foglio. */
function inventiaTestRevisioneVenditeStoriche() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  inventiaStoricoVerificaStruttura_(ss);
  var codes = inventiaStoricoCatalogo_(ss);
  var count = Object.keys(codes).length;
  if (!count) throw new Error('Nessun prodotto nel Catalogo.');
  var msg = 'Struttura valida; articoli trovati: ' + count +
    '. Nessuna vendita modificata. Ora puoi attivare la revisione sulla COPIA di prova.';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (ignore) {}
}

function inventiaAttivaRevisioneVenditeStoriche() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  inventiaStoricoVerificaStruttura_(ss);
  var props = PropertiesService.getDocumentProperties();
  if (!props) throw new Error('Apri lo script collegato al foglio, non uno standalone.');
  var list = ScriptApp.getProjectTriggers();
  var handlers = [INVENTIA_STORICO_CFG.editHandler, INVENTIA_STORICO_CFG.openHandler];
  // Non si eliminano mai trigger non appartenenti a questo modulo.
  handlers.forEach(function (name) {
    var found = list.some(function (t) { return t.getHandlerFunction() === name; });
    if (!found) {
      var builder = ScriptApp.newTrigger(name).forSpreadsheet(ss);
      if (name === INVENTIA_STORICO_CFG.editHandler) builder.onEdit().create();
      else builder.onOpen().create();
    }
  });
  props.setProperty(INVENTIA_STORICO_CFG.enabledProperty,
    JSON.stringify({spreadsheetId: ss.getId(), enabled: true}));
  inventiaRevisioneVenditeOnOpen();
  SpreadsheetApp.getUi().alert('Revisione storica attiva',
    'Da ora, soltanto modificando il codice in C5:C74 verranno completati nome e categoria. Prezzo e costo vengono proposti solo quando mancanti e contrassegnati come STIME, da verificare col quaderno. Nessuna riga esistente è stata modificata ora.',
    SpreadsheetApp.getUi().ButtonSet.OK);
}

function inventiaDisattivaRevisioneVenditeStoriche() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getDocumentProperties();
  if (props) props.deleteProperty(INVENTIA_STORICO_CFG.enabledProperty);
  var handlers = [INVENTIA_STORICO_CFG.editHandler, INVENTIA_STORICO_CFG.openHandler];
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (handlers.indexOf(trigger.getHandlerFunction()) !== -1) {
      ScriptApp.deleteTrigger(trigger);
    }
  });
  SpreadsheetApp.getUi().alert('Revisione assistita disattivata. I dati restano invariati. Non è stata applicata alcuna sigillatura.');
}

function inventiaRevisioneVenditeOnOpen(e) {
  SpreadsheetApp.getUi().createMenu('Inventía · Revisione vendite')
    .addItem('Completa vendita selezionata dal codice', 'inventiaCompletaVenditaStoricaSelezionata')
    .addItem('Termina revisione assistita', 'inventiaDisattivaRevisioneVenditeStoriche')
    .addToUi();
}

function inventiaCompletaVenditaStoricaSelezionata() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = inventiaStoricoVerificaStruttura_(ss);
  if (!inventiaStoricoAbilitato_(ss)) {
    SpreadsheetApp.getUi().alert('Attiva prima la revisione storica dal menu dell’editor.');
    return;
  }
  if (ss.getActiveSheet().getName() !== INVENTIA_STORICO_CFG.sheet) {
    SpreadsheetApp.getUi().alert('Apri prima la scheda Registro Vendite.');
    return;
  }
  var range = sheet.getActiveRange();
  if (!range || range.getRow() < INVENTIA_STORICO_CFG.first ||
      range.getLastRow() > INVENTIA_STORICO_CFG.last) {
    SpreadsheetApp.getUi().alert('Seleziona prima una cella di una vendita storica, nelle righe 5:74.');
    return;
  }
  var lock = LockService.getDocumentLock();
  if (!lock || !lock.tryLock(10000)) throw new Error('Registro occupato: riprova.');
  try {
    var result = inventiaStoricoCompletaCodici_(ss, sheet, range.getRow(), range.getLastRow());
    SpreadsheetApp.getUi().alert('Revisione assistita',
      'Righe completate: ' + result.completed +
      '\nCodici da verificare: ' + result.invalid.join(', ') +
      '\nRicorda: prezzi e costi mancanti sono solo proposte attuali, non incassi storici certi.',
      SpreadsheetApp.getUi().ButtonSet.OK);
  } finally { lock.releaseLock(); }
}

/** Il trigger installabile ignora ogni riga nuova da 75 in poi. */
function inventiaRevisioneVenditeOnEdit(e) {
  if (!e || !e.range) return;
  var cfg = INVENTIA_STORICO_CFG;
  var rg = e.range, sheet = rg.getSheet();
  if (sheet.getName() !== cfg.sheet ||
      rg.getRow() < cfg.first || rg.getLastRow() > cfg.last ||
      rg.getNumColumns() !== 1) return;
  var col = rg.getColumn();
  if ([3, 6, 7, 10].indexOf(col) === -1) return;
  var ss = e.source || SpreadsheetApp.getActiveSpreadsheet();
  if (!inventiaStoricoAbilitato_(ss)) return;
  var lock = LockService.getDocumentLock();
  if (!lock || !lock.tryLock(10000)) {
    ss.toast('Revisione occupata: seleziona la riga e usa il menu Revisione vendite.', 'Inventía', 7);
    return;
  }
  try {
    if (col === 3) {
      var result = inventiaStoricoCompletaCodici_(ss, sheet, rg.getRow(), rg.getLastRow());
      if (result.invalid.length) {
        ss.toast('Codici non trovati, non modifico i relativi dati: ' +
          result.invalid.join(', '), 'Inventía · Revisione', 8);
      } else if (result.completed) {
        ss.toast(result.completed + ' vendita/e completate. Controlla il prezzo con il quaderno.',
          'Inventía · Revisione', 6);
      }
    } else {
      inventiaStoricoGestisciCampo_(ss, sheet, rg.getRow(), rg.getLastRow(), col);
    }
  } catch (error) {
    console.error('Inventía revisione vendite: ' + String(error));
    ss.toast('Revisione incompleta: ' + error.message,
      'Inventía · Revisione', 8);
  } finally { lock.releaseLock(); }
}

function inventiaStoricoCompletaCodici_(ss, sheet, firstRow, lastRow) {
  var catalog = inventiaStoricoCatalogo_(ss);
  var result = {completed:0, invalid:[]};
  // Legge tutti i dati PRIMA di cambiare qualsiasi riga; nessuna correzione
  // viene fatta per codici sconosciuti o vuoti.
  var rows = sheet.getRange(firstRow, 1, lastRow - firstRow + 1, 13).getValues();
  rows.forEach(function (values, i) {
    var row = firstRow + i;
    var code = String(values[2] || '').trim().toUpperCase();
    if (!code) return;
    if (!catalog[code]) {
      result.invalid.push('C' + row + ' (' + code + ')');
      return;
    }
    var item = catalog[code];
    sheet.getRange(row, 4, 1, 2).setValues([[item.name, item.category]]);
    inventiaStoricoProponiPrezzo_(sheet, row, values, item);
    inventiaStoricoProponiCosto_(sheet, row, values, item);
    inventiaStoricoRipristinaFormuleVuote_(sheet, row);
    result.completed++;
  });
  return result;
}

function inventiaStoricoGestisciCampo_(ss, sheet, firstRow, lastRow, col) {
  var catalog = col === 6 ? inventiaStoricoCatalogo_(ss) : null;
  for (var row = firstRow; row <= lastRow; row++) {
    if (col === 7 || col === 10) {
      var manual = sheet.getRange(row, col);
      var note = manual.getNote() || '';
      if (note.indexOf(INVENTIA_STORICO_CFG.marker) === 0) manual.setNote('');
    }
    if (col === 6) {
      var vals = sheet.getRange(row, 1, 1, 13).getValues()[0];
      var code = String(vals[2] || '').trim().toUpperCase();
      if (catalog[code]) inventiaStoricoProponiCosto_(sheet, row, vals, catalog[code]);
    }
    // Ripristina soltanto formule mancanti; lascia intatti snapshot fissati.
    if (col === 6 || col === 7) inventiaStoricoRipristinaFormuleVuote_(sheet, row);
  }
}

function inventiaStoricoProponiPrezzo_(sheet, row, values, item) {
  var cell = sheet.getRange(row, 7);
  var note = String(cell.getNote() || '');
  var old = values[6];
  if ((old === '' || note.indexOf(INVENTIA_STORICO_CFG.marker) === 0) &&
      typeof item.price === 'number' && item.price > 0) {
    cell.setValue(item.price);
    cell.setNote(INVENTIA_STORICO_CFG.marker +
      ' Prezzo di listino ATTUALE proposto, NON prezzo storico verificato. ' +
      'Controllalo sul quaderno e riscrivilo anche se coincide; poi la nota sparirà.');
  }
}

function inventiaStoricoProponiCosto_(sheet, row, values, item) {
  var cell = sheet.getRange(row, 10);
  var note = String(cell.getNote() || '');
  var qty = values[5];
  if ((values[9] === '' || note.indexOf(INVENTIA_STORICO_CFG.marker) === 0) &&
      typeof qty === 'number' && Number.isInteger(qty) && qty > 0 &&
      typeof item.unitCost === 'number' && item.unitCost >= 0) {
    cell.setValue(Math.round(qty * item.unitCost * 1000000) / 1000000);
    cell.setNote(INVENTIA_STORICO_CFG.marker +
      ' Stima sul costo unitario ATTUALE del Catalogo e quantità indicata. ' +
      'Verifica il costo storico prima di sigillare. Riscrivilo per confermarlo.');
  }
}

/** I/K esistenti (valori o formule) non vengono sovrascritti. */
function inventiaStoricoRipristinaFormuleVuote_(sheet, row) {
  var money = sheet.getRange(row, 9);
  if (money.getValue() === '' && !money.getFormula()) {
    money.setFormula('=IF(OR(C' + row + '="";F' + row + '="";G' + row +
      '="");"";N(F' + row + ')*N(G' + row + ')-N(H' + row + '))');
  }
  var margin = sheet.getRange(row, 11);
  if (margin.getValue() === '' && !margin.getFormula()) {
    margin.setFormula('=IF(OR(I' + row + '="";J' + row + '="");"";I' +
      row + '-J' + row + ')');
  }
}

/** Catalogo letto per codice, non per posizione; prezzi e costi sono proposte. */
function inventiaStoricoCatalogo_(ss) {
  var sheet = ss.getSheetByName(INVENTIA_STORICO_CFG.catalog);
  if (!sheet) throw new Error('Manca la scheda Catalogo.');
  var last = sheet.getLastRow();
  if (last < 6) throw new Error('Il Catalogo è vuoto.');
  var values = sheet.getRange(6, 1, last - 5, 10).getValues();
  var items = Object.create(null);
  values.forEach(function (r) {
    var code = String(r[0] || '').trim().toUpperCase();
    if (!/^ART-[0-9]{3,}$/.test(code) || !String(r[1] || '').trim()) return;
    if (items[code]) throw new Error('Codice duplicato in Catalogo: ' + code);
    items[code] = {
      name: String(r[1]).trim(),
      category: String(r[2] || '').trim(),
      price: r[9],
      unitCost: r[8]
    };
  });
  return items;
}

function inventiaStoricoVerificaStruttura_(ss) {
  var s = ss.getSheetByName(INVENTIA_STORICO_CFG.sheet);
  if (!s || !ss.getSheetByName(INVENTIA_STORICO_CFG.catalog) ||
      s.getMaxRows() < INVENTIA_STORICO_CFG.last) {
    throw new Error('Mancano Catalogo, Registro Vendite o almeno 74 righe.');
  }
  var header = s.getRange(4, 1, 1, 11).getValues()[0];
  if (header[2] !== 'Codice Articolo' || header[3] !== 'Nome Articolo' ||
      header[4] !== 'Categoria' || header[5] !== 'Qtà Venduta' ||
      header[6] !== 'Prezzo per pezzo (€)' || header[9] !== 'Costo Merce (€)') {
    throw new Error('Intestazioni Registro Vendite diverse dal previsto: nessuna modifica.');
  }
  return s;
}

function inventiaStoricoAbilitato_(ss) {
  var props = PropertiesService.getDocumentProperties();
  if (!props) return false;
  try {
    var state = JSON.parse(props.getProperty(INVENTIA_STORICO_CFG.enabledProperty) || '{}');
    return state.enabled === true && state.spreadsheetId === ss.getId();
  } catch (e) { return false; }
}
