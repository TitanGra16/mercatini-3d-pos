/**
 * INVENTÍA | Sincronizzazione incrementale Catalogo -> Magazzino
 *
 * Copia SOLO i codici ART mancanti in righe vuote sicure.
 * Non sposta righe, non modifica C/D/G/I/J, prezzi o Registro Vendite.
 * Il codice resta fisso nel Magazzino: nessuna formula A collegata a
 * posizioni del Catalogo. Include anche Mercatino=No; la colonna U decide
 * soltanto cosa appare nel POS.
 *
 * Richiede Magazzino.gs installato e inventiaConfiguraMagazzino già eseguito.
 * Non definisce onOpen/onEdit: usa le funzioni richiamate da Magazzino.gs.
 */
function inventiaSincronizzaCatalogo() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ui = SpreadsheetApp.getUi();
  var sheet = inventiaFoglioVerificato_(ss);
  if (!inventiaAttivo_(inventiaProprieta_(), sheet)) {
    ui.alert('Attiva prima il Magazzino con "1 · Attiva / aggiorna".');
    return;
  }
  var lock = inventiaBlocca_();
  try {
    var report = inventiaSincronizzaCatalogoInterna_(ss, sheet);
    ui.alert('Sincronizzazione completata',
      'Nuovi articoli aggiunti: ' + report.added.length +
      '\nArticoli nel Catalogo: ' + report.catalogCount +
      '\nArticoli nel Magazzino: ' + report.stockCount +
      '\n\nNessuna quantità o vendita modificata.',
      ui.ButtonSet.OK);
  } catch (error) {
    ui.alert('Sincronizzazione fermata per sicurezza', error.message, ui.ButtonSet.OK);
  } finally { lock.releaseLock(); }
}

/** Trigger richiamato quando si modifica manualmente A o B del Catalogo. */
function inventiaCatalogoOnEdit_(e) {
  var ss = e.source || SpreadsheetApp.getActiveSpreadsheet();
  var sheet = inventiaFoglioVerificato_(ss);
  if (!inventiaAttivo_(inventiaProprieta_(), sheet)) return;
  var lock = inventiaBlocca_();
  try {
    var report = inventiaSincronizzaCatalogoInterna_(ss, sheet);
    if (report.added.length) inventiaAvvisa_(ss,
      'Articoli sincronizzati: ' + report.added.join(', '));
  } finally { lock.releaseLock(); }
}

/** Controlla ogni codice e ogni destinazione PRIMA di scrivere. */
function inventiaSincronizzaCatalogoInterna_(ss, sheet) {
  var cfg = INVENTIA_MAG_CFG;
  var props = inventiaProprieta_();
  if (props.getProperty(cfg.propPending)) {
    throw new Error('Recupera prima l’operazione di magazzino interrotta.');
  }
  var catalog = ss.getSheetByName(cfg.catalog);
  var catalogLast = catalog.getLastRow();
  if (catalogLast < cfg.first) throw new Error('Catalogo vuoto.');
  var list = catalog.getRange(cfg.first, 1, catalogLast - cfg.first + 1, 2).getValues();
  var items = [], byCode = Object.create(null);
  list.forEach(function (pair, idx) {
    var code = String(pair[0] || '').trim().toUpperCase();
    var name = String(pair[1] || '').trim();
    if (!code || code === 'TOTALI' || !name) return;
    if (!/^ART-[0-9]{3,}$/.test(code)) {
      throw new Error('Codice non valido in Catalogo alla riga ' +
        (idx + cfg.first) + ': ' + code);
    }
    if (byCode[code]) throw new Error('Codice duplicato in Catalogo: ' + code);
    byCode[code] = true;
    items.push({code: code, name: name});
  });
  var n = cfg.last - cfg.first + 1;
  var rows = sheet.getRange(cfg.first, 1, n, cfg.colCorrections).getValues();
  var aFormulas = sheet.getRange(cfg.first, cfg.colCode, n, 1).getFormulas();
  var existing = Object.create(null), slots = [];
  rows.forEach(function (v, i) {
    var row = cfg.first + i;
    var code = String(v[0] || '').trim().toUpperCase();
    if (code) {
      if (existing[code]) throw new Error('Codice duplicato in Magazzino: ' + code);
      if (!byCode[code]) throw new Error('Codice ' + code +
        ' presente nel Magazzino ma assente dal Catalogo: non lo riassegno.');
      if (aFormulas[i][0]) throw new Error('Codice collegato a una riga variabile: A' +
        row + '. Occorre fissarlo prima di attivare la sincronizzazione.');
      existing[code] = row;
      return;
    }
    // Riga libera SOLO se non contiene codici dinamici, quantità o vecchie soglie G.
    // C/D/I/J non si toccano mai.
    if (!aFormulas[i][0] &&
        v[2] === '' && v[3] === '' && v[6] === '' &&
        v[8] === '' && v[9] === '') slots.push(row);
  });
  var missing = items.filter(function (item) { return !existing[item.code]; });
  if (missing.length > slots.length) {
    throw new Error('Righe libere sicure insufficienti: necessarie ' +
      missing.length + ', disponibili ' + slots.length +
      '. Esamina le vecchie soglie G nelle righe senza codice.');
  }
  var salesRef = "'" + cfg.sales.replace(/'/g, "''") + "'!";
  missing.forEach(function (item, i) {
    var row = slots[i];
    // Idempotente: se il processo si interrompe, il successivo confronto dei
    // codici già scritti impedisce di aggiungere di nuovo lo stesso articolo.
    sheet.getRange(row, cfg.colCode).setValue(item.code);
    sheet.getRange(row, cfg.colName).setFormula(
      '=IF(A' + row + '="";"";IFERROR(VLOOKUP(A' + row +
      ';Catalogo!$A$6:$B;2;FALSE);"Codice non trovato"))');
    sheet.getRange(row, cfg.colSold).setFormula(
      '=IF(A' + row + '="";"";SUMIF(' + salesRef + '$C$75:$C;A' + row +
      ';' + salesRef + '$F$75:$F))');
    sheet.getRange(row, cfg.colAvailable).setFormula(
      '=IF(OR(A' + row + '="";C' + row + '="");"";N(C' + row +
      ')+N(I' + row + ')+N(J' + row + ')-N(E' + row + '))');
    sheet.getRange(row, cfg.colStatus).setFormula(
      '=IF(A' + row + '="";"";IF(C' + row + '="";"Da contare";IF(F' +
      row + '<0;"Verificare";IF(F' + row + '=0;"Esaurito";IF(F' +
      row + '<=N(G' + row + ');"Ristampare";"Disponibile")))))');
  });
  if (missing.length) SpreadsheetApp.flush();
  return {
    added: missing.map(function (item) { return item.code; }),
    catalogCount: items.length,
    stockCount: Object.keys(existing).length + missing.length
  };
}
