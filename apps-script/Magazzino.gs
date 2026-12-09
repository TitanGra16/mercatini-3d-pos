/**
 * INVENTÍA | MAGAZZINO SEMPLICE
 * File da aggiungere ALLO STESSO progetto Apps Script collegato a Gestione_Mercatini_3D.
 *
 * STRUTTURA (senza nuovi fogli e senza nuove colonne VISIBILI)
 * Magazzino!A:H: codice, nome, conteggio iniziale C, aggiunta D, venduto E,
 *                  disponibile F, scorta minima G, stato H.
 * Magazzino!I:J: accumulatori tecnici NASCOSTI (I stampe, J rettifiche).
 *
 * USO
 * 1. Esegui UNA volta inventiaConfiguraMagazzino() dal menu / editor, su una COPIA.
 * 2. In C scrivi la quantità realmente contata (0 è un valore valido).
 * 3. In D scrivi SOLO i pezzi nuovi, es. 4, e premi Invio:
 *    lo script li somma a I e svuota D. La disponibilità è C+I+J-E.
 * 4. Da "Inventía · Magazzino" puoi verificare, correggere e annullare.
 *
 * SICUREZZA
 * - Nessuna vendita, codice prodotto, prezzo o formula fuori da F viene modificata.
 * - NESSUNA funzione del vecchio POS viene avviata.
 * - Non esegue nulla prima della configurazione esplicita.
 * - Non inserire/eliminare/spostare/ordinare le righe del Magazzino.
 * - Le vendite scritte via API NON attivano onEdit: E viene calcolato dal Registro.
 * - Il POS esistente NON è ancora compatibile con il foglio separato: non usarlo
 *   per vendite reali finché il backend non sarà adeguato e testato.
 *
 * ATTENZIONE: nella stessa applicazione deve esserci UN SOLO onEdit(e) e onOpen(e).
 * Nel Code.gs attuale di questo repository non ne esistono.
 */
var INVENTIA_MAG_CFG = Object.freeze({
  sheet: 'Magazzino',
  catalog: 'Catalogo',
  sales: 'Registro Vendite',
  first: 6,
  last: 115,
  colCode: 1,
  colName: 2,
  colBase: 3,
  colInput: 4,
  colSold: 5,
  colAvailable: 6,
  colMinimum: 7,
  colStatus: 8,
  colAdded: 9,
  colCorrections: 10,
  maxIncrement: 100000,
  maxStock: 10000000,
  propReady: 'INVENTIA_MAGAZZINO_READY_V1',
  propPending: 'INVENTIA_MAGAZZINO_PENDING_V1',
  propUndo: 'INVENTIA_MAGAZZINO_LAST_V1'
});

/** Menu disponibile quando apri il foglio, anche prima dell'attivazione. */
function onOpen(e) {
  SpreadsheetApp.getUi()
    .createMenu('Inventía · Magazzino')
    .addItem('1 · Attiva / aggiorna', 'inventiaConfiguraMagazzino')
    .addItem('Sincronizza nuovi articoli dal Catalogo', 'inventiaSincronizzaCatalogo')
    .addSeparator()
    .addItem('Verifica il magazzino', 'inventiaVerificaMagazzino')
    .addItem('Correggi la disponibilità reale', 'inventiaCorreggiDisponibilita')
    .addItem('Annulla l’ultima operazione', 'inventiaAnnullaUltimaOperazione')
    .addItem('Recupera operazione interrotta', 'inventiaRecuperaOperazione')
    .addSeparator()
    .addItem('Test logica (senza scrivere)', 'inventiaTestLogicaMagazzino')
    .addToUi();
}

/** Attivato SOLO per modifiche manuali alla colonna D del Magazzino. */
function onEdit(e) {
  if (!e || !e.range) return;
  var range = e.range;
  var sheet = range.getSheet();
  var cfg = INVENTIA_MAG_CFG;
  if (sheet.getName() === cfg.catalog && range.getLastRow() >= cfg.first &&
      range.getColumn() <= 2 && range.getLastColumn() >= 1) {
    try { inventiaCatalogoOnEdit_(e); }
    catch (error) {
      console.error('Inventía Catalogo onEdit: ' + String(error));
      inventiaAvvisa_(e.source, 'Nuovo articolo non sincronizzato: ' + error.message);
    }
    return;
  }
  if (sheet.getName() !== cfg.sheet ||
      range.getColumn() !== cfg.colInput || range.getNumColumns() !== 1 ||
      range.getRow() < cfg.first ||
      range.getLastRow() > cfg.last) return;
  try {
    inventiaRegistraStampe_(e);
  } catch (error) {
    console.error('Inventía onEdit: ' + String(error));
    inventiaAvvisa_(e.source, 'Stampe non confermate: ' + error.message);
  }
}

/** CONFIGURAZIONE: non modifica dati storici né quantità già contate. */
function inventiaConfiguraMagazzino() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var cfg = INVENTIA_MAG_CFG;
  var ui = SpreadsheetApp.getUi();
  var sheet = inventiaFoglioVerificato_(ss);
  var lock = inventiaBlocca_();
  try {
    var props = inventiaProprieta_();
    if (props.getProperty(cfg.propPending)) {
      throw new Error('È presente una operazione interrotta: recuperala prima di configurare.');
    }
    var marker = sheet.getRange(5, 9, 1, 2).getValues()[0];
    var isConfigured = marker[0] === 'Stampe aggiunte [AUTO]' &&
                       marker[1] === 'Rettifiche [AUTO]';
    if ((marker[0] !== '' || marker[1] !== '') && !isConfigured) {
      throw new Error('Le colonne I:J contengono intestazioni non riconosciute. Nessun dato modificato.');
    }
    var hiddenData = sheet.getRange(cfg.first, 9, cfg.last - cfg.first + 1, 2).getValues();
    if (!isConfigured && hiddenData.some(function (r) { return r[0] !== '' || r[1] !== ''; })) {
      throw new Error('Le colonne tecniche I:J contengono dati. Non le sovrascrivo.');
    }
    var inputs = sheet.getRange(cfg.first, cfg.colInput, cfg.last - cfg.first + 1, 1).getValues();
    if (inputs.some(function (r) { return r[0] !== ''; })) {
      throw new Error('Nella colonna D ci sono già valori: svuota SOLO i campi non ancora registrati prima dell’attivazione.');
    }

    var formulas = sheet.getRange(cfg.first, cfg.colAvailable, cfg.last - cfg.first + 1, 1).getFormulas();
    if (formulas.some(function (r) { return !r[0] || r[0].charAt(0) !== '='; })) {
      throw new Error('Alcune formule F6:F115 mancano: fermati e verifica il foglio prima di procedere.');
    }

    sheet.getRange('I5:J5').setValues([['Stampe aggiunte [AUTO]', 'Rettifiche [AUTO]']]);
    sheet.getRange('D5').setValue('Aggiungi pezzi (+)');
    sheet.getRange('C5').setValue('Pezzi iniziali');
    sheet.getRange('A2').setValue(
      'INIZIO: compila una volta C con i pezzi reali contati (anche 0). Le nuove stampe si aggiungono SOLO in D.'
    );
    sheet.getRange('A3').setValue(
      'NUOVA STAMPA: scrivi per esempio 4 in D e premi Invio. Il sistema accumula i 4 e svuota D. ' +
      'F = pezzi iniziali + stampe + rettifiche - vendite. Per correggere una giacenza usa il menu Inventía.'
    );
    sheet.getRange('C5').setNote(
      'Prima attivazione del prodotto: conta i pezzi reali, inserisci un numero intero anche 0. ' +
      'Per i successivi pezzi stampati usa D. Per un conteggio correttivo usa il menu Inventía.'
    );
    sheet.getRange('D5').setNote(
      'Campo temporaneo: scrivi SOLO i pezzi appena stampati e premi Invio. ' +
      'La cella torna vuota e i pezzi si sommano automaticamente. ' +
      'La funzione richiede Magazzino.gs attivato. Non inserire un totale cumulativo.'
    );
    sheet.getRange('F5').setNote(
      'Calcolo: pezzi iniziali C + stampe accumulate I + rettifiche J - vendite nuove E. ' +
      'I e J sono colonne tecniche nascoste. Non modificare la formula.'
    );
    sheet.getRange('I5').setNote('Totale incrementi registrati da D. Automatico: non compilare a mano.');
    sheet.getRange('J5').setNote('Correzioni della giacenza eseguite dal menu. Può essere negativo.');
    var n = cfg.last - cfg.first + 1;
    var newFormulas = [];
    for (var i = 0; i < n; i++) {
      var row = cfg.first + i;
      newFormulas.push([
        '=IF(OR(A' + row + '="";C' + row + '="");"";N(C' + row +
        ')+N(I' + row + ')+N(J' + row + ')-N(E' + row + '))'
      ]);
    }
    sheet.getRange(cfg.first, cfg.colAvailable, n, 1).setFormulas(newFormulas);
    var validation = SpreadsheetApp.newDataValidation()
      .requireNumberGreaterThan(0)
      .setAllowInvalid(false)
      .setHelpText('Inserisci solo il numero dei NUOVI pezzi (intero positivo).')
      .build();
    sheet.getRange(cfg.first, cfg.colInput, n, 1).setDataValidation(validation);
    sheet.getRange('I5:J5').setBackground('#E8F0F5');
    sheet.hideColumns(9, 2);
    SpreadsheetApp.flush();
    props.setProperty(cfg.propReady, JSON.stringify({
      sheetId: sheet.getSheetId(),
      version: 1,
      configuredAt: new Date().toISOString()
    }));
    ui.alert(
      'Magazzino pronto',
      'Ora inserisci il conteggio iniziale in C. Ogni nuova stampa si scrive in D: ' +
      'lo script la aggiunge e svuota D. Le vendite sono sottratte dalla colonna E.\n\n' +
      'IMPORTANTE: la webapp di vendita va ancora adeguata al nuovo foglio.',
      ui.ButtonSet.OK
    );
  } finally {
    lock.releaseLock();
  }
}

/** Un evento può contenere una o più righe incollate in D. */
function inventiaRegistraStampe_(e) {
  var cfg = INVENTIA_MAG_CFG;
  var props = inventiaProprieta_();
  var ss = e.source || SpreadsheetApp.getActiveSpreadsheet();
  var sheet = e.range.getSheet();
  if (!inventiaAttivo_(props, sheet)) {
    inventiaAvvisa_(ss, 'Prima attiva Inventía · Magazzino dal menu.');
    return; // Il numero resta visibile: non è stato sommato.
  }
  var lock = inventiaBlocca_();
  try {
    if (props.getProperty(cfg.propPending)) {
      inventiaAvvisa_(ss, 'Operazione interrotta: usa Inventía → Recupera operazione.');
      return;
    }
    var first = e.range.getRow();
    var n = e.range.getNumRows();
    var values = sheet.getRange(first, 1, n, cfg.colCorrections).getValues();
    var items = [];
    var stored = [];
    for (var i = 0; i < n; i++) {
      var row = first + i, cells = values[i];
      var code = String(cells[cfg.colCode - 1] || '').trim();
      var name = String(cells[cfg.colName - 1] || '').trim();
      var input = cells[cfg.colInput - 1];
      var base = cells[cfg.colBase - 1];
      var addedRaw = cells[cfg.colAdded - 1];
      var added = inventiaIntero_(addedRaw, true, 'Stampe già registrate', row);
      stored.push([addedRaw]);
      if (input === '') continue;
      if (!code || !name || name === 'Codice non trovato') {
        throw new Error('Riga ' + row + ': aggiungi prima il prodotto nel Catalogo.');
      }
      inventiaIntero_(base, false, 'Pezzi iniziali', row);
      var increment = inventiaIntero_(input, false, 'Nuovi pezzi', row);
      if (increment <= 0 || increment > cfg.maxIncrement) {
        throw new Error('Riga ' + row + ': i nuovi pezzi devono essere tra 1 e ' + cfg.maxIncrement + '.');
      }
      if (added + increment > cfg.maxStock) {
        throw new Error('Riga ' + row + ': superato il limite di sicurezza delle quantità.');
      }
      var after = added + increment;
      stored[i] = [after];
      items.push({
        row: row, code: code, column: cfg.colAdded,
        before: addedRaw, after: after, increment: increment
      });
    }
    if (!items.length) return;
    // Se qualcuno ha sovrascritto la stessa cella prima del trigger, non inventiamo vendite/stampe.
    if (n === 1 && e.value !== undefined &&
        Number(e.value) !== Number(values[0][cfg.colInput - 1])) {
      throw new Error('La cella è stata modificata prima del conteggio: riprova dopo aver verificato D.');
    }
    var transaction = { type: 'add', createdAt: Date.now(), items: items };
    props.setProperty(cfg.propPending, JSON.stringify(transaction));
    // Prima l'accumulatore, POI la pulizia del campo. Se si interrompe,
    // "Recupera operazione" riconosce le righe già aggiornate.
    sheet.getRange(first, cfg.colAdded, n, 1).setValues(stored);
    sheet.getRange(first, cfg.colInput, n, 1).clearContent();
    SpreadsheetApp.flush();
    props.setProperty(cfg.propUndo, JSON.stringify(transaction));
    props.deleteProperty(cfg.propPending);
    var sum = items.reduce(function (a, x) { return a + x.increment; }, 0);
    inventiaAvvisa_(ss, 'Aggiunti ' + sum + ' pezzi in ' + items.length + ' riga/e.');
  } finally {
    lock.releaseLock();
  }
}

/** Corregge il risultato "Disponibili" senza toccare lo storico vendite. */
function inventiaCorreggiDisponibilita() {
  var cfg = INVENTIA_MAG_CFG;
  var ui = SpreadsheetApp.getUi();
  var sheet = inventiaFoglioVerificato_(SpreadsheetApp.getActiveSpreadsheet());
  if (!inventiaAttivo_(inventiaProprieta_(), sheet)) {
    ui.alert('Attiva prima il Magazzino dal menu.'); return;
  }
  var codePrompt = ui.prompt(
    'Correggi disponibilità', 'Inserisci il codice articolo (per esempio ART-001).',
    ui.ButtonSet.OK_CANCEL
  );
  if (codePrompt.getSelectedButton() !== ui.Button.OK) return;
  var code = String(codePrompt.getResponseText() || '').trim().toUpperCase();
  var lookup = sheet.getRange(cfg.first, 1, cfg.last - cfg.first + 1, 1).getValues();
  var index = lookup.findIndex(function (r) { return String(r[0]).toUpperCase() === code; });
  if (index < 0 || !code) { ui.alert('Codice non presente nel Magazzino.'); return; }
  var row = cfg.first + index;
  var oldAvailable = sheet.getRange(row, cfg.colAvailable).getValue();
  if (oldAvailable === '') {
    ui.alert('Prima inserisci la quantità iniziale in C per questo articolo.'); return;
  }
  var quantityPrompt = ui.prompt(
    'Correzione ' + code,
    'Disponibili ora: ' + oldAvailable + '. Quanti pezzi hai REALMENTE adesso? (intero, anche 0)',
    ui.ButtonSet.OK_CANCEL
  );
  if (quantityPrompt.getSelectedButton() !== ui.Button.OK) return;
  var proposed = String(quantityPrompt.getResponseText() || '').trim();
  if (!/^\d+$/.test(proposed) || Number(proposed) > cfg.maxStock) {
    ui.alert('Inserisci un numero intero da 0 a ' + cfg.maxStock + '.'); return;
  }
  var desired = Number(proposed);
  if (ui.alert('Conferma correzione', code + ': da ' + oldAvailable +
      ' disponibili a ' + desired + '. Confermi?', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var lock = inventiaBlocca_();
  try {
    var props = inventiaProprieta_();
    if (props.getProperty(cfg.propPending)) {
      throw new Error('Prima recupera l’operazione interrotta.');
    }
    var v = sheet.getRange(row, 1, 1, cfg.colCorrections).getValues()[0];
    if (String(v[0]).trim().toUpperCase() !== code) {
      throw new Error('Il prodotto è cambiato: ricomincia la correzione.');
    }
    var base = inventiaIntero_(v[2], false, 'Pezzi iniziali', row);
    var sold = inventiaIntero_(v[4], true, 'Venduti', row);
    var printed = inventiaIntero_(v[8], true, 'Stampe accumulate', row);
    var oldAdjustment = inventiaIntero_(v[9], true, 'Rettifiche', row, true);
    var computed = inventiaDisponibili_(base, printed, oldAdjustment, sold);
    if (computed !== Number(oldAvailable)) {
      throw new Error('La giacenza è cambiata nel frattempo. Riapri la correzione.');
    }
    var newAdjustment = desired - base - printed + sold;
    var transaction = {type:'adjust',createdAt:Date.now(),items:[{
      row:row,code:code,column:cfg.colCorrections,
      before:v[9],after:newAdjustment,increment:newAdjustment-oldAdjustment
    }]};
    sheet.getRange(row, cfg.colCorrections).setValue(newAdjustment);
    props.setProperty(cfg.propUndo, JSON.stringify(transaction));
    SpreadsheetApp.flush();
    ui.alert('Disponibilità corretta: ' + code + ' = ' + desired + ' pezzi.');
  } catch (err) {
    ui.alert('Correzione non effettuata: ' + err.message);
  } finally { lock.releaseLock(); }
}

/** Recupera un'operazione interrotta, senza applicare due volte la stessa somma. */
function inventiaRecuperaOperazione() {
  var ui = SpreadsheetApp.getUi();
  var sheet = inventiaFoglioVerificato_(SpreadsheetApp.getActiveSpreadsheet());
  var cfg = INVENTIA_MAG_CFG, lock = inventiaBlocca_();
  try {
    var props = inventiaProprieta_();
    var raw = props.getProperty(cfg.propPending);
    if (!raw) { ui.alert('Nessuna operazione interrotta da recuperare.'); return; }
    var tx = JSON.parse(raw);
    if (tx.type !== 'add' || !Array.isArray(tx.items)) {
      throw new Error('Registro di recupero non riconosciuto.');
    }
    // Convalida TUTTE le righe PRIMA di toccare celle.
    tx.items.forEach(function (item) {
      var v = sheet.getRange(item.row, 1, 1, cfg.colCorrections).getValues()[0];
      if (String(v[0]) !== item.code) throw new Error('Codice articolo cambiato alla riga ' + item.row);
      var current = inventiaIntero_(v[8], true, 'Stampe accumulate', item.row);
      var before = inventiaIntero_(item.before, true, 'Stampe precedenti', item.row);
      if (current !== before && current !== item.after) {
        throw new Error('Somme modificate da altri alla riga ' + item.row);
      }
      if (v[3] !== '' && Number(v[3]) !== item.increment) {
        throw new Error('Ingresso D modificato alla riga ' + item.row);
      }
    });
    tx.items.forEach(function (item) {
      var cellI = sheet.getRange(item.row, cfg.colAdded);
      if (Number(cellI.getValue() || 0) !== item.after) cellI.setValue(item.after);
      var cellD = sheet.getRange(item.row, cfg.colInput);
      if (cellD.getValue() !== '') cellD.clearContent();
    });
    SpreadsheetApp.flush();
    props.setProperty(cfg.propUndo, JSON.stringify(tx));
    props.deleteProperty(cfg.propPending);
    ui.alert('Operazione recuperata. Nessun incremento duplicato.');
  } catch (err) {
    ui.alert('Recupero bloccato per sicurezza: ' + err.message);
  } finally { lock.releaseLock(); }
}

/** Ripristina la SOMMA o RETTIFICA più recente, solo se i valori coincidono. */
function inventiaAnnullaUltimaOperazione() {
  var cfg = INVENTIA_MAG_CFG;
  var ui = SpreadsheetApp.getUi();
  var sheet = inventiaFoglioVerificato_(SpreadsheetApp.getActiveSpreadsheet());
  var lock = inventiaBlocca_();
  try {
    var props = inventiaProprieta_();
    if (props.getProperty(cfg.propPending)) throw new Error('Recupera prima l’operazione interrotta.');
    var raw = props.getProperty(cfg.propUndo);
    if (!raw) { ui.alert('Nessuna operazione recente da annullare.'); return; }
    var tx = JSON.parse(raw);
    tx.items.forEach(function (item) {
      var code = String(sheet.getRange(item.row, cfg.colCode).getValue());
      var actual = sheet.getRange(item.row, item.column).getValue();
      if (code !== item.code || Number(actual || 0) !== item.after) {
        throw new Error('Dati cambiati per ' + item.code + '. Non annullo automaticamente.');
      }
      var a = sheet.getRange(item.row, 1, 1, cfg.colCorrections).getValues()[0];
      var base = inventiaIntero_(a[2], false, 'Pezzi iniziali', item.row);
      var printed = inventiaIntero_(a[8], true, 'Stampe', item.row);
      var adjustment = inventiaIntero_(a[9], true, 'Rettifiche', item.row, true);
      var sold = inventiaIntero_(a[4], true, 'Venduti', item.row);
      var before = inventiaIntero_(item.before, true, 'Valore precedente', item.row, item.column === cfg.colCorrections);
      if (item.column === cfg.colAdded) printed = before;
      else adjustment = before;
      if (inventiaDisponibili_(base, printed, adjustment, sold) < 0) {
        throw new Error('Annullando, ' + item.code + ' andrebbe sotto zero. Controlla prima le vendite.');
      }
    });
    if (ui.alert('Annulla ultima operazione?', tx.items.length +
        ' riga/e; verranno ripristinati i valori precedenti.',
        ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
    tx.items.forEach(function (item) {
      var cell = sheet.getRange(item.row, item.column);
      if (item.before === '') cell.clearContent();
      else cell.setValue(item.before);
    });
    SpreadsheetApp.flush();
    props.deleteProperty(cfg.propUndo);
    ui.alert('Ultima operazione annullata.');
  } catch (err) {
    ui.alert('Annullamento non effettuato: ' + err.message);
  } finally { lock.releaseLock(); }
}

/** Controlli di coerenza, SOLO lettura. */
function inventiaVerificaMagazzino() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var cfg = INVENTIA_MAG_CFG, ui = SpreadsheetApp.getUi();
  var sheet = inventiaFoglioVerificato_(ss), props = inventiaProprieta_();
  if (!inventiaAttivo_(props, sheet)) {
    ui.alert('Magazzino non ancora attivato. Esegui "1 · Attiva / aggiorna" su una COPIA di prova.');
    return;
  }
  var rows = sheet.getRange(cfg.first, 1, cfg.last - cfg.first + 1, 10).getValues();
  var errors = [], counted = 0, uncounted = 0, pendingInput = 0, products = 0, shortage = 0;
  var codes = {};
  rows.forEach(function (v, i) {
    var row = cfg.first + i;
    var code = String(v[0] || '').trim();
    if (!code) return;
    products++;
    if (codes[code]) errors.push('Codice duplicato ' + code);
    codes[code] = true;
    if (v[2] === '') { uncounted++; return; }
    try {
      var base = inventiaIntero_(v[2], false, 'Iniziali', row);
      var sold = inventiaIntero_(v[4], true, 'Venduti', row);
      var added = inventiaIntero_(v[8], true, 'Stampati', row);
      var adjustments = inventiaIntero_(v[9], true, 'Rettifiche', row, true);
      var computed = inventiaDisponibili_(base, added, adjustments, sold);
      if (computed < 0) shortage++;
      if (v[5] !== computed) errors.push('Totale inatteso alla riga ' + row);
      counted++;
    } catch (err) { errors.push(err.message); }
  });
  rows.forEach(function (v) { if (v[3] !== '') pendingInput++; });
  var msg = 'Articoli con codice: ' + products +
    '\nConteggi iniziali inseriti: ' + counted +
    '\nDa contare: ' + uncounted +
    '\nIncrementi ancora scritti in D: ' + pendingInput +
    '\nScorte negative da verificare: ' + shortage +
    '\nOperazione da recuperare: ' + (props.getProperty(cfg.propPending) ? 'SÌ' : 'no') +
    '\nAnomalie: ' + errors.length;
  if (errors.length) msg += '\n\n' + errors.slice(0, 6).join('\n');
  ui.alert('Verifica Magazzino', msg, ui.ButtonSet.OK);
}

/** Test di calcolo: non apre né modifica alcun foglio. */
function inventiaTestLogicaMagazzino() {
  var checks = [
    [3, 2, 0, 0, 5],
    [3, 6, 0, 0, 9],
    [3, 6, 0, 2, 7],
    [3, 6, -2, 2, 5],
    [0, 0, 0, 0, 0]
  ];
  checks.forEach(function (v) {
    if (inventiaDisponibili_(v[0], v[1], v[2], v[3]) !== v[4]) {
      throw new Error('Test Magazzino fallito: ' + JSON.stringify(v));
    }
  });
  Logger.log('Inventía: %s test di calcolo superati, nessuna cella modificata.', checks.length);
  try { SpreadsheetApp.getUi().alert('Superati ' + checks.length + ' test senza modificare dati.'); }
  catch (_) { /* Nei test automatici non esiste la UI. */ }
}

function inventiaDisponibili_(base, added, adjustment, sold) {
  return base + added + adjustment - sold;
}

function inventiaIntero_(raw, allowBlank, label, row, allowNegative) {
  if (allowBlank && (raw === '' || raw === null || raw === undefined)) return 0;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) ||
      (!allowNegative && raw < 0) || Math.abs(raw) > INVENTIA_MAG_CFG.maxStock) {
    throw new Error(label + ' non valido alla riga ' + row + '. Serve un intero' +
      (allowNegative ? '' : ' non negativo') + '.');
  }
  return raw;
}

function inventiaFoglioVerificato_(ss) {
  var cfg = INVENTIA_MAG_CFG;
  var sheet = ss.getSheetByName(cfg.sheet);
  if (!sheet || !ss.getSheetByName(cfg.catalog) || !ss.getSheetByName(cfg.sales)) {
    throw new Error('Servono le schede Catalogo, Magazzino e Registro Vendite.');
  }
  if (sheet.getMaxRows() < cfg.last || sheet.getMaxColumns() < cfg.colCorrections) {
    throw new Error('Il Magazzino non ha abbastanza righe o colonne.');
  }
  var headers = sheet.getRange('A5:H5').getValues()[0];
  if (headers[0] !== 'Codice' || headers[1] !== 'Articolo' ||
      headers[4] !== 'Venduti nuovi' || headers[5] !== 'Disponibili') {
    throw new Error('Intestazioni del Magazzino diverse da quelle previste. Non modifico il foglio.');
  }
  return sheet;
}

function inventiaProprieta_() {
  var p = PropertiesService.getDocumentProperties();
  if (!p) throw new Error('Aggiungi Magazzino.gs al progetto Apps Script DEL FOGLIO, non standalone.');
  return p;
}

function inventiaAttivo_(props, sheet) {
  var raw = props.getProperty(INVENTIA_MAG_CFG.propReady);
  if (!raw) return false;
  try {
    var marker = JSON.parse(raw);
    return marker.version === 1 && marker.sheetId === sheet.getSheetId() &&
      sheet.getRange('I5').getValue() === 'Stampe aggiunte [AUTO]' &&
      sheet.getRange('J5').getValue() === 'Rettifiche [AUTO]';
  } catch (error) { return false; }
}

function inventiaBlocca_() {
  var lock = LockService.getDocumentLock();
  if (!lock || !lock.tryLock(8000)) throw new Error('Magazzino occupato. Riprova tra poco.');
  return lock;
}

function inventiaAvvisa_(ss, message) {
  try { ss.toast(message, 'Inventía · Magazzino', 7); } catch (_) { console.log(message); }
}
