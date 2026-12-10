/**
 * INVENTÍA | REGISTRO VENDITE SEMPLICE
 *
 * Un codice in Registro Vendite!C5:C... aggiorna SEMPRE i dati del prodotto:
 * D nome, E categoria, G prezzo di listino, J costo (I Catalogo x quantità),
 * I incasso e K margine. Prezzo e costo vengono scritti come NUMERI FISSI:
 * modificare il listino in futuro NON modifica una vendita già registrata.
 *
 * A data, B mercatino, F quantità, H sconto, L pagamento, M note e N ID POS
 * non sono indovinabili da un codice e sono SEMPRE preservati.
 *
 * Un comando esplicito, dopo conferma umana, sigilla A:N fino a una riga,
 * fotografa tutti i valori, crea una copia Drive e protegge le righe storiche.
 * Un altro comando consente di riaprire, lasciando intatta la copia di sicurezza.
 *
 * Trigger INSTALLABILI con nomi dedicati. NON definisce onEdit() né onOpen().
 * NON installato semplicemente copiando il file su GitHub.
 */
var INVENTIA_RV = Object.freeze({
  sheet: 'Registro Vendite',
  catalog: 'Catalogo',
  first: 5,
  codeColumn: 3,
  idColumn: 14,
  target: 2000,
  archive: '_INVENTIA_REGISTRO_SIGILLATO',
  propEnabled: 'INVENTIA_REGISTRO_SEMPLICE_ATTIVO_V1',
  propFrozen: 'INVENTIA_REGISTRO_BLOCCATO_FINO_V1',
  protectionPrefix: 'INVENTIA_REGISTRO_SIGILLATO_V1:',
  autoCostMarker: '[INVENTIA_COSTO_AUTOMATICO_V1]'
});

/** Test della struttura, SOLO LETTURA: non installa trigger né modifica celle. */
function inventiaRegistroTest() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var reg = inventiaRvCheck_(ss);
  var catalog = inventiaRvCatalog_(ss);
  var totale = inventiaRvTotal_(reg);
  var msg = 'Struttura OK. Prodotti ' + Object.keys(catalog).length +
    ', righe dati disponibili 5:' + (totale - 1) +
    ', bloccate fino a ' + inventiaRvFrozen_(ss) + '. Nessuna modifica eseguita.';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (ignore) {}
}

/** Installa una sola automazione e disattiva la precedente RevisioneVenditeStoriche. */
function inventiaRegistroInstalla() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  inventiaRvCheck_(ss);
  var p = PropertiesService.getDocumentProperties();
  if (!p) throw new Error('Apri Apps Script dal foglio Google: Estensioni > Apps Script.');
  // Rimuove SOLTANTO i trigger creati da queste due automazioni.
  var owned = ['inventiaRevisioneVenditeOnEdit','inventiaRevisioneVenditeOnOpen',
               'inventiaRegistroSempliceOnEdit','inventiaRegistroSempliceOnOpen'];
  ScriptApp.getProjectTriggers().forEach(function(t){
    if (owned.indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t);
  });
  p.deleteProperty('INVENTIA_STORICO_REVIEW_ENABLED_V1');
  ScriptApp.newTrigger('inventiaRegistroSempliceOnEdit').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('inventiaRegistroSempliceOnOpen').forSpreadsheet(ss).onOpen().create();
  p.setProperty(INVENTIA_RV.propEnabled, ss.getId());
  inventiaRegistroSempliceOnOpen();
  SpreadsheetApp.getUi().alert('Automazione installata.\n' +
    'Modifica UN CODICE per volta nella colonna C, poi verifica prezzo e sconto dal quaderno.\n' +
    'Per le righe fino a 2000 esegui il comando "Prepara 2000 righe" una volta sola.');
}

function inventiaRegistroSempliceOnOpen() {
  SpreadsheetApp.getUi().createMenu('Inventía · Registro')
    .addItem('Controlla configurazione', 'inventiaRegistroTest')
    .addItem('Controlla codici storici prima di sigillare', 'inventiaRegistroControllaCodici')
    .addItem('Prepara fino a riga 2000', 'inventiaRegistroPrepara2000')
    .addItem('Aggiorna vendita selezionata dal codice', 'inventiaRegistroAggiornaSelezionata')
    .addSeparator()
    .addItem('Congela vendite revisionate', 'inventiaRegistroCongela')
    .addItem('Riapri registro congelato', 'inventiaRegistroRiapri')
    .addSeparator()
    .addItem('Disattiva automatismo', 'inventiaRegistroDisinstalla')
    .addToUi();
}

function inventiaRegistroDisinstalla() {
  var p = PropertiesService.getDocumentProperties();
  if (p) p.deleteProperty(INVENTIA_RV.propEnabled);
  ['inventiaRegistroSempliceOnEdit','inventiaRegistroSempliceOnOpen'].forEach(function(n){
    ScriptApp.getProjectTriggers().forEach(function(t){
      if (t.getHandlerFunction() === n) ScriptApp.deleteTrigger(t);
    });
  });
  SpreadsheetApp.getUi().alert('Automazione disattivata. Nessuna vendita modificata. ' +
    'Gli eventuali blocchi di righe sigillate rimangono in vigore.');
}

/** Controlla in sola lettura i codici dello storico rispetto al Catalogo attuale.
 * Non corregge nulla: il quaderno determina il prodotto realmente venduto. */
function inventiaRegistroControllaCodici() {
  var ss=SpreadsheetApp.getActiveSpreadsheet(),sh=inventiaRvCheck_(ss);
  var map=inventiaRvCatalog_(ss),total=inventiaRvTotal_(sh);
  var rows=sh.getRange(5,3,total-5,3).getValues(),problems=[];
  rows.forEach(function(r,i) {
    var code=String(r[0]||'').trim().toUpperCase();
    if (!code) return;
    var item=map[code];
    if (!item) problems.push('Riga '+(i+5)+': '+code+' non presente/completo nel Catalogo');
    else if (String(r[1]||'').trim()!==item.name ||
             String(r[2]||'').trim()!==item.category)
      problems.push('Riga '+(i+5)+': '+code+' / '+String(r[1]||'')+
        ' → Catalogo: '+item.name);
  });
  SpreadsheetApp.getUi().alert(problems.length
    ? 'Da verificare col quaderno: '+problems.length+' righe.\n'+problems.slice(0,30).join('\n')+
      (problems.length>30?'\n... e altre '+(problems.length-30):'')
    : 'Nessuna incongruenza codice/nome/categoria rilevata. Verifica comunque prezzi, date e sconti col quaderno.');
}

function inventiaRegistroSempliceOnEdit(e) {
  if (!e || !e.range) return;
  var rg = e.range, sh = rg.getSheet(), cfg = INVENTIA_RV;
  if (sh.getName() !== cfg.sheet || rg.getLastRow() < cfg.first) return;
  var ss = e.source || SpreadsheetApp.getActiveSpreadsheet();
  if (PropertiesService.getDocumentProperties().getProperty(cfg.propEnabled) !== ss.getId()) return;
  var total = inventiaRvTotal_(sh);
  if (rg.getRow() >= total) return;
  var start = Math.max(cfg.first,rg.getRow());
  var end = Math.min(total-1,rg.getLastRow());
  var lock = LockService.getDocumentLock();
  if (!lock || !lock.tryLock(8000)) {
    ss.toast('Registro occupato: usa il menu per aggiornare la riga.', 'Inventía',7);
    return;
  }
  try {
    var frozen = inventiaRvFrozen_(ss);
    if (start <= frozen) {
      inventiaRvRipristinaSigillate_(ss, sh, start, Math.min(end,frozen));
      ss.toast('Vendita congelata: modifica annullata. Per cambiarla usa "Riapri registro".',
        'Inventía',8);
      return;
    }
    if (start > end) return;
    var c0=rg.getColumn(), c1=rg.getLastColumn();
    if (c0 <= 3 && c1 >= 3) {
      var n=end-start+1;
      var ids=sh.getRange(start,14,n,1).getValues();
      var posRows=[];
      for (var x=0;x<n;x++) if (String(ids[x][0]||'').trim()) posRows.push(start+x);
      if (posRows.length) {
        // Il backend POS usa un journal append-only: cambiare il codice C
        // senza una rettifica transazionale invaliderebbe gli annullamenti.
        // Ripristina C direttamente dal journal, anche dopo un incolla multiplo.
        var ledger=inventiaRvJournalByRow_(ss);
        posRows.forEach(function(r){
          if (!ledger[r] || ledger[r].id!==String(ids[r-start][0]).trim())
            throw new Error('Journal POS non coerente alla riga '+r+
              '. Non cambiare codice o ID; usa la Cassa e il backup.');
          sh.getRange(r,3).setValue(ledger[r].code);
        });
        ss.toast('Codici POS protetti e ripristinati: '+posRows.join(', ')+
          '. Per rettificare una vendita POS serve una correzione nel backend, non editare il journal.',
          'Inventía · Registro',9);
      }
      var items = inventiaRvCatalog_(ss);
      var codes = sh.getRange(start,3,n,1).getValues();
      var invalid=[];
      for (var i=0;i<codes.length;i++) {
        var code=String(codes[i][0]||'').trim().toUpperCase();
        if (posRows.indexOf(start+i)!==-1) continue;
        if (code && !items[code]) invalid.push({row:start+i,code:code});
      }
      if (invalid.length) {
        if (start===end && c0===3 && c1===3) {
          var cell=sh.getRange(start,3);
          if (e.oldValue!==undefined) cell.setValue(e.oldValue);
          else cell.clearContent();
        }
        ss.toast('Codice NON trovato nel Catalogo: ' +
          invalid.map(function(v){return v.code+' (riga '+v.row+')';}).slice(0,5).join(', ') +
          '. Nessun dato prodotto aggiornato; controlla i codici.', 'Inventía',10);
        return;
      }
      if (codes.length>40) {
        ss.toast('Incolla al massimo 40 codici per volta o usa le righe una alla volta.',
          'Inventía',10);
        return;
      }
      for (var k=0;k<codes.length;k++) {
        if (posRows.indexOf(start+k)!==-1) continue;
        var c=String(codes[k][0]||'').trim().toUpperCase();
        inventiaRvCompletaRiga_(sh,start+k,c ? items[c] : null);
      }
    } else if (c0 <= 10 && c1 >= 6) {
      for (var row=start;row<=end;row++) {
        inventiaRvRicalcolaDopoModifica_(ss,sh,row,c0,c1);
      }
    }
  } catch(err) {
    console.error('Registro: '+String(err));
    ss.toast('Errore: '+err.message, 'Inventía',10);
  } finally {lock.releaseLock();}
}

/** Codice autorevole delle vendite POS attive, letto SENZA mai modificare
 * il journal append-only `Transazioni POS [AUTO]`. */
function inventiaRvJournalByRow_(ss) {
  var sh=ss.getSheetByName('Transazioni POS [AUTO]');
  if (!sh) throw new Error('Registro tecnico POS mancante.');
  var n=sh.getLastRow(),byRow=Object.create(null);
  if(n<2) return byRow;
  sh.getRange(2,1,n-1,5).getValues().forEach(function(v){
    if (String(v[2]||'').trim()!=='VENDITA') return;
    var row=Number(v[3]),id=String(v[1]||'').trim(),
        code=String(v[4]||'').trim().toUpperCase();
    if (Number.isInteger(row) && row>=75 && id && /^ART-[0-9]{3,}$/.test(code))
      byRow[row]={id:id,code:code};
  });
  return byRow;
}

/** Lo stesso aggiornamento può essere richiesto dal menu se C non è stato cambiato. */
function inventiaRegistroAggiornaSelezionata() {
  var ss=SpreadsheetApp.getActiveSpreadsheet(),sh=inventiaRvCheck_(ss),r=sh.getActiveRange();
  if (ss.getActiveSheet().getName()!==INVENTIA_RV.sheet ||
      !r || r.getNumRows()!==1 || r.getRow()<5 || r.getRow()>=inventiaRvTotal_(sh)) {
    SpreadsheetApp.getUi().alert('Seleziona UNA riga nella scheda Registro Vendite.');
    return;
  }
  if (r.getRow()<=inventiaRvFrozen_(ss)) throw new Error('Riga congelata: riapri prima il registro.');
  var code=String(sh.getRange(r.getRow(),3).getValue()||'').trim().toUpperCase();
  var item=inventiaRvCatalog_(ss)[code];
  if (!item) throw new Error('Codice non presente in Catalogo: '+code);
  var ui=SpreadsheetApp.getUi(),yes=ui.alert('Aggiorna riga '+r.getRow()+'?',
    'Il prezzo e il costo GIÀ presenti verranno sostituiti con quelli attuali del Catalogo. '+
    'Confronta il prezzo con il quaderno prima di congelare.',ui.ButtonSet.YES_NO);
  if (yes!==ui.Button.YES) return;
  inventiaRvCompletaRiga_(sh,r.getRow(),item);
  ui.alert('Riga aggiornata. Data, quantità, sconto, mercatino, pagamento e note sono rimasti invariati.');
}

/** Tutti i campi derivati dal codice vengono aggiornati, senza trattenere
 * prezzi o costi di prodotti precedenti e senza formule collegate al listino. */
function inventiaRvCompletaRiga_(sh,row,item) {
  if (!item) {
    sh.getRange(row,4,1,2).clearContent();
    sh.getRange(row,7).clearContent();
    sh.getRange(row,10).clearContent().clearNote();
    inventiaRvFormule_(sh,row);
    return;
  }
  var qty=sh.getRange(row,6).getValue();
  sh.getRange(row,4,1,2).setValues([[item.name,item.category]]);
  var priceCell=sh.getRange(row,7);
  if (typeof item.price==='number') {
    priceCell.setValue(item.price); // VALORE FISSO, non formula Catalogo
    priceCell.clearNote();
  } else {
    priceCell.clearContent();
    priceCell.setNote('PREZZO ASSENTE IN CATALOGO: ricavalo dal quaderno e inseriscilo qui prima di congelare.');
  }
  var cost=sh.getRange(row,10);
  if (typeof qty==='number' && Number.isInteger(qty) && qty>0 &&
      typeof item.unitCost==='number') {
    cost.setValue(inventiaRvRound_(qty*item.unitCost));
  } else {
    cost.clearContent();
  }
  cost.setNote(INVENTIA_RV.autoCostMarker + ' Costo x quantità calcolato dal Catalogo ' +
    'quando è stato inserito il codice; se lo correggi manualmente non sarà più sostituito.');
  inventiaRvFormule_(sh,row);
}

function inventiaRvRicalcolaDopoModifica_(ss,sh,row,colStart,colEnd) {
  var changedQty=colStart<=6&&colEnd>=6;
  var changedCost=colStart<=10&&colEnd>=10;
  if (changedCost) {
    var editedCost=sh.getRange(row,10);
    if (String(editedCost.getNote()||'').indexOf(INVENTIA_RV.autoCostMarker)===0) {
      editedCost.clearNote(); // Da ora costo scritto a mano.
    }
  }
  if (changedQty) {
    var cost=sh.getRange(row,10);
    if (String(cost.getNote()||'').indexOf(INVENTIA_RV.autoCostMarker)===0) {
      var code=String(sh.getRange(row,3).getValue()||'').trim().toUpperCase();
      var item=inventiaRvCatalog_(ss)[code];
      var qty=sh.getRange(row,6).getValue();
      if (item) {
        if (typeof qty==='number'&&Number.isInteger(qty)&&qty>0 &&
            typeof item.unitCost==='number') {
          cost.setValue(inventiaRvRound_(qty*item.unitCost));
        } else cost.clearContent();
      }
    }
  }
  inventiaRvFormule_(sh,row);
}

function inventiaRvFormule_(sh,row) {
  sh.getRange(row,9).setFormula('=IF(OR(C'+row+'="";F'+row+
    '="";G'+row+'="");"";N(F'+row+')*N(G'+row+')-N(H'+row+'))');
  sh.getRange(row,11).setFormula('=IF(OR(I'+row+'="";J'+row+
    '="");"";I'+row+'-J'+row+')');
}
function inventiaRvRound_(n){return Math.round((Number(n)+Number.EPSILON)*1000000)/1000000;}

/** Allestisce righe 5:2000 SENZA spostare una vendita, inserendo le nuove
 * righe prima di TOTALI. Non tocca le righe 5:(total-1) esistenti. */
function inventiaRegistroPrepara2000() {
  var ss=SpreadsheetApp.getActiveSpreadsheet(),sh=inventiaRvCheck_(ss);
  var ui=SpreadsheetApp.getUi(),tot=inventiaRvTotal_(sh),last=tot-1;
  if (last>=INVENTIA_RV.target) {ui.alert('Già disponibili fino alla riga '+last+'.');return;}
  if (inventiaRvFrozen_(ss)>=tot-1) throw new Error('Registro congelato fino all’ultima riga: riapri prima.');
  var add=INVENTIA_RV.target-last;
  if (ui.alert('Prepara fino a riga 2000?',
      'Saranno inserite '+add+' righe VUOTE prima di TOTALI. '+
      'Le vendite già presenti e gli ID POS non verranno spostati. '+
      'Le formule e i riepiloghi verranno estesi.',ui.ButtonSet.YES_NO)!==ui.Button.YES) return;
  var ref=tot-1;
  var fI=sh.getRange(ref,9).getFormula(),fK=sh.getRange(ref,11).getFormula();
  if (!fI || !fK) throw new Error('Formule I/K mancanti alla riga '+ref+
    '. Non inserisco righe; correggi prima il template del POS.');
  sh.insertRowsBefore(tot,add);
  // Nuove righe hanno solo formule finanziarie e struttura; D/E/G/J vuoti.
  [9,11].forEach(function(c){
    sh.getRange(ref,c).copyTo(sh.getRange(tot,c,add,1),
      SpreadsheetApp.CopyPasteType.PASTE_FORMULA,false);
    sh.getRange(ref,c).copyTo(sh.getRange(tot,c,add,1),
      SpreadsheetApp.CopyPasteType.PASTE_FORMAT,false);
  });
  sh.getRange(ref,1,1,14).copyTo(sh.getRange(tot,1,add,14),
    SpreadsheetApp.CopyPasteType.PASTE_FORMAT,false);
  sh.getRange(ref,12).copyTo(sh.getRange(tot,12,add,1),
    SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION,false);
  var newTotal=tot+add;
  var sums={2:'=COUNTIF(C5:C'+(newTotal-1)+';"ART-*")&" registrazioni"',
    6:'=SUM(F5:F'+(newTotal-1)+')',
    8:'=SUM(H5:H'+(newTotal-1)+')',
    9:'=SUM(I5:I'+(newTotal-1)+')',
    10:'=SUM(J5:J'+(newTotal-1)+')',
    11:'=SUM(K5:K'+(newTotal-1)+')'};
  Object.keys(sums).forEach(function(c){sh.getRange(newTotal,Number(c)).setFormula(sums[c]);});
  inventiaRvAllungaRiepiloghi_(ss,newTotal-1);
  ui.alert('Pronte le righe fino a '+(newTotal-1)+'. Le vendite future restano compilabili e '+
    'il POS trova le formule I/K. Verifica gli incassi di controllo sul riepilogo.');
}

/** Estende SOLO le formule che già leggono il Registro: non riscrive
 * dati manuali né altre formule estranee, inclusi prezzi di vendita. */
function inventiaRvAllungaRiepiloghi_(ss,endRow) {
  ['Catalogo','Mercatini & Spese','Dashboard','Costi & Parametri'].forEach(function(name){
    var sh=ss.getSheetByName(name);
    if (!sh) return;
    var n=sh.getLastRow(),m=Math.min(sh.getLastColumn(),26);
    if (n<1) return;
    var fm=sh.getRange(1,1,n,m).getFormulas();
    fm.forEach(function(line,r){
      line.forEach(function(f,c){
        if (!f || f.indexOf("'Registro Vendite'!")===-1) return;
        var fix=f.replace(/('Registro Vendite'!\$[A-Z]{1,2}\$)(\d+)(:\$[A-Z]{1,2}\$)(\d+)/g,
          function(full,left,first,middle,last) {
            var a=Number(first),b=Number(last);
            if ((a===11||a===5) && b<endRow && b>=300)
              return left+'5'+middle+String(endRow);
            return full;
          });
        if (fix!==f) sh.getRange(r+1,c+1).setFormula(fix);
      });
    });
  });
}

/** Congela tutte le vendite verificate in un prefisso continuo.
 * Blochiamo solo ciò che è già registrato; nessuna riga futura viene sigillata. */
function inventiaRegistroCongela() {
  var ss=SpreadsheetApp.getActiveSpreadsheet(),sh=inventiaRvCheck_(ss),ui=SpreadsheetApp.getUi();
  var frozen=inventiaRvFrozen_(ss),total=inventiaRvTotal_(sh);
  if (PropertiesService.getDocumentProperties().getProperty(INVENTIA_RV.propEnabled)!==ss.getId())
    throw new Error('Installa prima l’automazione: senza il trigger non si può proteggere lo storico.');
  var response=ui.prompt('Congela vendite revisionate',
    'Inserisci l’ULTIMA riga verificata (tra '+Math.max(frozen+1,5)+' e '+
    (total-1)+'). Le righe successive rimarranno modificabili.',
    ui.ButtonSet.OK_CANCEL);
  if (response.getSelectedButton()!==ui.Button.OK) return;
  var through=Number(String(response.getResponseText()||'').trim());
  if (!Number.isInteger(through)||through<Math.max(frozen+1,5)||through>=total)
    throw new Error('Ultima riga non valida.');
  var start=Math.max(frozen+1,5);
  var data=sh.getRange(start,1,through-start+1,14).getValues();
  var problems=inventiaRvControllaChiusura_(data,start,inventiaRvCatalog_(ss));
  if (problems.length) {
    ui.alert('NON congelato: correggi prima queste righe ('+problems.length+
      ' problemi):\n'+problems.slice(0,15).join('\n'));
    return;
  }
  if (ui.alert('Confermi il congelamento fino alla riga '+through+'?',
    'Hai verificato TUTTE queste vendite col quaderno? Verrà creata una COPIA '+
    'del file, salvata una fotografia con prezzi e incassi, e bloccate le righe. '+
    'Le future rimangono libere.',
    ui.ButtonSet.YES_NO)!==ui.Button.YES) return;
  var lock=LockService.getDocumentLock();
  if(!lock || !lock.tryLock(20000)) throw new Error('Registro occupato; riprova.');
  try {
    if (inventiaRvFrozen_(ss)!==frozen || inventiaRvTotal_(sh)!==total)
      throw new Error('Il Registro è cambiato durante la conferma; riprova.');
    SpreadsheetApp.flush();
    data=sh.getRange(start,1,through-start+1,14).getValues();
    problems=inventiaRvControllaChiusura_(data,start,inventiaRvCatalog_(ss));
    if (problems.length) throw new Error('I dati sono cambiati. Correggi: '+problems[0]);
    // Backup esterno prima di cambiare formule o protezioni. Fallisce chiuso.
    var backup=DriveApp.getFileById(ss.getId())
      .makeCopy('BACKUP REGISTRO prima sigillatura righe '+start+'-'+through+
        ' - '+Utilities.formatDate(new Date(),ss.getSpreadsheetTimeZone(),'yyyy-MM-dd HHmm'));
    var archive=ss.getSheetByName(INVENTIA_RV.archive);
    if (!archive) {
      archive=ss.insertSheet(INVENTIA_RV.archive);
      archive.getRange(1,1,1,16).setValues([[
        'Riga originale','Data congelamento','Data vendita','Mercatino','Codice',
        'Nome','Categoria','Quantità','Prezzo storico','Sconto','Incasso',
        'Costo merce','Margine','Pagamento','Note','ID POS'
      ]]);
    }
    var now=new Date();
    var next=archive.getLastRow()+1;
    var needed=next+data.length-1;
    if (archive.getMaxRows()<needed)
      archive.insertRowsAfter(archive.getMaxRows(),needed-archive.getMaxRows());
    archive.getRange(next,1,data.length,16)
      .setValues(data.map(function(v,i){return [start+i,now].concat(v);}));
    if (!archive.isSheetHidden()) archive.hideSheet();
    // I/K non dipendono più da formule: è un vero snapshot completo.
    sh.getRange(start,9,data.length,1).setValues(data.map(function(v){return [v[8]];}));
    sh.getRange(start,11,data.length,1).setValues(data.map(function(v){return [v[10]];}));
    var protection=sh.getRange(start,1,data.length,14).protect()
      .setDescription(INVENTIA_RV.protectionPrefix+start+'-'+through);
    var me=Session.getEffectiveUser();
    protection.addEditor(me);
    var others=protection.getEditors().filter(function(u){
      return u.getEmail()!==me.getEmail();
    });
    if (others.length) protection.removeEditors(others);
    try {if (protection.canDomainEdit()) protection.setDomainEdit(false);}catch(ignore){}
    // Questo è l'ultimo passo: senza snapshot/backup non aggiorna il confine.
    PropertiesService.getDocumentProperties().setProperty(INVENTIA_RV.propFrozen,String(through));
    ui.alert('Congelate righe '+start+'-'+through+
      '. Prezzi, incassi e margini conservati come VALORI fissi.\n'+
      'Backup Drive: '+backup.getUrl()+
      '\nLe righe '+(through+1)+' in poi restano aperte.');
  } finally {lock.releaseLock();}
}

function inventiaRvControllaChiusura_(rows,first,catalog) {
  var errors=[];
  rows.forEach(function(v,i){
    var r=first+i, code=String(v[2]||'').trim();
    if (!/^ART-[0-9]{3,}$/.test(code)) {errors.push('Riga '+r+': codice mancante/invalido');return;}
    if (catalog) {
      var expectedItem=catalog[code];
      if (!expectedItem || String(v[3]||'').trim()!==expectedItem.name ||
          String(v[4]||'').trim()!==expectedItem.category) {
        errors.push('Riga '+r+': codice/nome/categoria non corrispondono al Catalogo; verifica col quaderno');
        return;
      }
    }
    if (!v[0] || !String(v[1]||'').trim() || !String(v[3]||'').trim() ||
        !String(v[4]||'').trim() || !String(v[11]||'').trim()) {
      errors.push('Riga '+r+': data/mercatino/nome/categoria/pagamento mancanti');return;
    }
    var qty=v[5],price=v[6],dis=v[7]===''?0:v[7],income=v[8],
        cost=v[9],margin=v[10];
    if (!Number.isInteger(qty)||qty<1||typeof price!=='number'||price<0||
        typeof dis!=='number'||dis<0||typeof income!=='number'||
        typeof cost!=='number'||cost<0||typeof margin!=='number') {
      errors.push('Riga '+r+': quantità o importi mancanti/non numerici');return;
    }
    var expected=Math.round((qty*price-dis)*100)/100;
    if (expected < 0 || Math.abs(expected-income)>0.011 ||
        Math.abs((income-cost)-margin)>0.011)
      errors.push('Riga '+r+': incasso o margine non quadrano');
  });
  return errors;
}

/** Ripristina la fotografia se anche il proprietario cambia per errore
 * una riga congelata. La protezione UI riduce le modifiche accidentali. */
function inventiaRvRipristinaSigillate_(ss,sh,start,end) {
  var archive=ss.getSheetByName(INVENTIA_RV.archive);
  if (!archive) throw new Error('Archivio sigillato non trovato: NON modificare altre celle.');
  var raw=archive.getRange(2,1,archive.getLastRow()-1,16).getValues(),lookup={};
  raw.forEach(function(line){lookup[line[0]]=line.slice(2,16);});
  for(var r=start;r<=end;r++) {
    if(!lookup[r]) throw new Error('Snapshot mancante per la riga '+r);
    sh.getRange(r,1,1,14).setValues([lookup[r]]);
  }
}

/** Per correggere eccezionalmente un periodo già congelato.
 * Il backup e la traccia del vecchio snapshot NON vengono cancellati. */
function inventiaRegistroRiapri() {
  var ss=SpreadsheetApp.getActiveSpreadsheet(),sh=inventiaRvCheck_(ss),
      frozen=inventiaRvFrozen_(ss),ui=SpreadsheetApp.getUi();
  if (frozen<5) {ui.alert('Nessuna riga congelata.');return;}
  if (ui.alert('Riaprire le righe congelate 5:'+frozen+'?',
      'Usa questa funzione soltanto per rettifiche documentate. '+
      'Le copie e gli snapshot precedenti rimarranno salvati.',
      ui.ButtonSet.YES_NO)!==ui.Button.YES) return;
  sh.getProtections(SpreadsheetApp.ProtectionType.RANGE).forEach(function(p){
    if (String(p.getDescription()||'').indexOf(INVENTIA_RV.protectionPrefix)===0)
      p.remove();
  });
  // Altrimenti il vecchio snapshot numerico I/K impedirebbe al backend POS
  // di annullare una sua vendita persino DOPO la riapertura.
  var posIds=sh.getRange(5,14,frozen-4,1).getValues();
  posIds.forEach(function(v,i){
    if (String(v[0]||'').trim()) inventiaRvFormule_(sh,5+i);
  });
  PropertiesService.getDocumentProperties().deleteProperty(INVENTIA_RV.propFrozen);
  ui.alert('Righe 5:'+frozen+' riaperte. Prezzi e incassi restano valori fissi '+
    'finché non inserisci un codice o li modifichi. Snapshot precedenti conservati.');
}

function inventiaRvFrozen_(ss) {
  return Number(PropertiesService.getDocumentProperties()
    .getProperty(INVENTIA_RV.propFrozen) || 4);
}

function inventiaRvTotal_(sh) {
  var last=sh.getLastRow();
  if(last<5) throw new Error('Registro Vendite senza riga TOTALI.');
  var cells=sh.getRange(5,1,last-4,1).getValues();
  for(var i=0;i<cells.length;i++)
    if(String(cells[i][0]).trim().toUpperCase()==='TOTALI') return i+5;
  throw new Error('TOTALI non trovato in Registro Vendite: nessuna modifica.');
}

function inventiaRvCheck_(ss) {
  var sh=ss.getSheetByName(INVENTIA_RV.sheet);
  if (!sh || !ss.getSheetByName(INVENTIA_RV.catalog)) throw new Error('Fogli mancanti.');
  var h=sh.getRange(4,1,1,14).getValues()[0];
  var expected={3:'Codice Articolo',4:'Nome Articolo',5:'Categoria',
    6:'Qtà Venduta',7:'Prezzo per pezzo (€)',8:'Sconto aggiuntivo (€)',
    9:'Incasso (€)',10:'Costo Merce (€)',11:'Margine (€)',
    14:'ID transazione [AUTO]'};
  Object.keys(expected).forEach(function(k){
    if (h[Number(k)-1]!==expected[k])
      throw new Error('Intestazione Registro inattesa in colonna '+k+'.');
  });
  inventiaRvTotal_(sh);
  return sh;
}

function inventiaRvCatalog_(ss) {
  var sh=ss.getSheetByName(INVENTIA_RV.catalog);
  var n=sh.getLastRow(),items=Object.create(null);
  if(n<6) throw new Error('Catalogo vuoto.');
  sh.getRange(6,1,n-5,10).getValues().forEach(function(row){
    var code=String(row[0]||'').trim().toUpperCase();
    if(!/^ART-[0-9]{3,}$/.test(code)) return;
    if(items[code]) throw new Error('Codice duplicato in Catalogo: '+code);
    var price=row[9],cost=row[8];
    if (!String(row[1]||'').trim() || !String(row[2]||'').trim()) {
      items[code]=null;
    } else {
      // Prezzo mancante: non si inventa. G viene svuotata e segnata da
      // compilare manualmente; il codice con prezzo mancante può cambiare.
      items[code]={name:String(row[1]).trim(),category:String(row[2]).trim(),
        price:typeof price==='number' && Number.isFinite(price) && price>=0 ? price:null,
        unitCost:typeof cost==='number' && Number.isFinite(cost) && cost>=0 ? cost:null};
    }
  });
  return items;
}
