# Inventía — Mercatini 3D POS v2

Cassa PWA per mercatini e scambio dati con Google Sheets tramite Google Apps Script, con modalità offline, scansione QR, scontrino unico e storico.

**Stato:** POS v2 con Catalogo, Magazzino, Cassa e stampa etichette già integrati. La protezione ID permanenti è in preparazione nella PR #5: deve essere attivata anche nel progetto Google Apps Script prima di poter essere usata sul foglio reale.

## Architettura

| Dove | Responsabilità |
| --- | --- |
| `Catalogo` (Google Sheets) | Codice ART-xxx, nome, categoria, materiale, variante, prezzo di listino, Mercatino = Sì/No |
| `Magazzino` (Google Sheets) | Conteggio iniziale manuale, aggiunte nuove stampe, disponibilità e stato |
| `Registro Vendite` (Google Sheets) | Vendite storiche righe 5:74 (protette), nuove dalla riga 75; N: ID vendite [AUTO], nascosto dopo setup |
| `Transazioni POS [AUTO]` (Google Sheets) | Journal append-only degli ID utilizzati e annullati, necessario per la protezione dai duplicati |
| `apps-script/Code.gs` | Backend REST, letture, registrazioni, validazione, prezzi fotografati e sconti |
| `apps-script/Magazzino.gs` | Automatismo onEdit per aggiungere stampe senza somme manuali |
| `docs/` | Webapp installabile da smartphone, scansione QR, storico, sincronizzazione offline |
| `tests/` | Test backend, magazzino, sicurezza e cassa |

**Quando non sono ancora stati inseriti prezzi o quantità, l'app non li inventa.** I prodotti appaiono solo se hanno un nome e la voce `Mercatino = Sì`. I prezzi sono modificabili per ogni vendita; prima di vendere, la scorta dell'articolo deve essere stata contata.

## Installazione e sicurezza transazioni

Leggi la procedura aggiornata [apps-script/SETUP.md](apps-script/SETUP.md) **prima di distribuire la PR #5**. Il codice del repository, il progetto Apps Script collegato a Google Sheets e la versione del deployment devono essere allineati.

Per gli ID permanenti:
1. Fai un backup e prova prima su una copia del foglio.
2. Aggiorna solo `Code.gs` dal ramo PR #5, mantenendo `Magazzino.gs`.
3. Esegui `inventiaPreparaTransazioniPOS` per configurare il journal nascosto; verifica con `inventiaVerificaTransazioniPOS`.
4. Pubblica una nuova versione del deployment Apps Script, mantenendo URL e PIN.
5. Poi aggiorna la PWA integrando la PR e ricarica l'app sul telefono.

L'API continua a usare lo schema `inventia-pos-v2`; per annullamenti sicuri il client richiede `txLedgerVersion:1`. Le vendite precedenti senza ID in colonna N non sono annullabili automaticamente. Questo evita di cancellare una vendita sbagliata.

## GitHub Pages

- Sito live: https://titangra16.github.io/mercatini-3d-pos/
- Demo indipendente (dati illustrativi): https://titangra16.github.io/mercatini-3d-pos/?demo=1

## Verifiche

```bash
node --test tests/*.test.mjs
```

Per le stampe, vedi [guida Magazzino](apps-script/GUIDA-MAGAZZINO.md).

## Etichette QR — come usarle

Apri **Cassa → Etichette**, oppure `docs/labels.html` nella webapp. La sezione è indipendente dalle vendite e **non cambia inventario, prezzi o storico**.

1. Premi **Aggiorna catalogo** per recuperare gli articoli dal gestionale. Se sei offline, puoi stampare i dati dell'ultimo aggiornamento, ma controlla che i prezzi non siano cambiati.
2. Cerca per codice `ART-xxx`, nome, categoria o variante. Premi **Seleziona risultati** per includere gli articoli visibili, oppure spunta soltanto quelli desiderati. La ricerca non rimuove le selezioni già fatte.
3. Per ciascun articolo selezionato scegli da **1 a 20 copie**; un solo ordine di stampa può contenere al massimo **200 etichette**.
4. Scegli **A4 Standard (4 per riga)** o **Compatto (5 per riga)**. Decidi se mostrare il prezzo di listino e il colore/variante.
5. Controlla l'anteprima, quindi **Stampa / PDF**. Da browser puoi scegliere una stampante oppure **Salva come PDF**.

I QR contengono **esattamente il codice ART** usato dal lettore della Cassa. Un prezzo vuoto nel Catalogo resta vuoto sull'etichetta (non viene inventato). Sono esclusi i prodotti `Mercatino = No`, i codici demo e le righe senza nome. La stampa non richiede un conteggio del Magazzino.

Se la Cassa è in **modalità Demo**, esci dalla Demo prima di stampare etichette reali. Se non compaiono i prodotti, collega la Cassa al Google Sheets da **Impostazioni** e torna a **Etichette → Aggiorna catalogo**.

## Uso rapido della Cassa — Carrello semplice

1. **Scegli il mercatino** in alto.
2. **Tocca un prodotto** nel Catalogo oppure scansiona il QR: viene aggiunto **direttamente 1 pezzo allo scontrino**. Ripeti per più pezzi, senza aprire una scheda articolo separata.
3. **Apri lo scontrino** dalla barra in basso o dalla scheda Scontrino. Qui trovi tutti gli articoli, con `+`/`−` per quantità, prezzo unitario modificabile e totale.
4. **Opzioni facoltative:** tocca *Sconto, note e resto* solo se serve; la schermata principale rimane pulita.
5. Premi **Continua al pagamento**, controlla mercatino e totale, poi scegli **Contanti**, **POS / Carta** o un altro metodo. Il tap sul metodo registra la vendita oppure la conserva nella coda offline.
6. **Anche con un solo prodotto** usa lo stesso scontrino e lo stesso pulsante **Continua al pagamento**. Non c'è più una modalità di vendita singola.

**Sicurezza operativa:** prima del pagamento devi inserire le quantità reali nel Magazzino. Prezzi mancanti, sconti eccessivi e scorte non contate bloccano il pagamento. Svuotare uno scontrino richiede conferma. Le transazioni sincronizzate sono registrate nel Registro Vendite dalla riga 75. Dopo la migrazione ID, ogni vendita ha anche un txId persistente in N e nel journal tecnico. Se la rete manca, la coda locale conserva i movimenti fino alla sincronizzazione, senza perderli o duplicarli tramite ID transazione.

Il scontrino unico usa lo stesso backend e **non richiede un nuovo deployment**. Solo per accelerare l'**annullamento** serve aggiornare `Code.gs` e pubblicare una nuova versione del deployment esistente; **non modificare `Magazzino.gs`**.

## Vendite offline e coda protetta (v16 · in attivazione)

Durante un mercatino gli incassi vengono prima salvati sul **telefono utilizzato** con un ID univoco. La Cassa mostra un banner con il **totale in euro non ancora sincronizzato**, i pezzi e le righe in attesa. Quando torna la connessione, invia gli stessi ID: dopo conferma le righe vengono rimosse dalla coda, non prima.

**Niente cancellazione con un solo tap:** non esiste più il vecchio pulsante "Rimuovi" accanto alle vendite già incassate. Errori di sincronizzazione restano associati all'ID; ripetere l'invio non deve produrre doppio incasso sul foglio.

**Scorte fisiche:** se il cliente ha già pagato e ricevuto il pezzo, il nuovo backend registra la vendita anche quando le giacenze online non sono aggiornate. Appone `[SCORTE DA VERIFICARE]` nella nota del Registro e lascia un eventuale valore negativo in Magazzino!F, da correggere con il normale conteggio fisico; non nasconde le differenze.

**Backup della coda:** il browser salva la coda in localStorage e crea una seconda copia locale in IndexedDB quando disponibile. In **Storico → Esporta copia di sicurezza** puoi generare un JSON contenente le vendite non sincronizzate (senza URL e PIN). Il ripristino è sempre manuale: puoi recuperare una copia da IndexedDB o **importare un JSON esportato anche su un altro telefono**, dopo aver configurato lo stesso gestionale. In entrambi i casi sono conservati gli ID originali per il controllo dei duplicati. Nessun sistema locale può recuperare dati cancellati insieme alla memoria del browser o da un telefono smarrito: sincronizza prima di fine giornata e salva una copia se resti offline a lungo.

Le code appartengono a **ciascun telefono**: per chiudere il mercatino controlla l'importo in attesa su ogni dispositivo, poi sincronizza e verifica il Registro. Non presumere che "Online" significhi che ogni vendita è già registrata.

### Nuovo deployment obbligatorio per la v16

La modifica richiede il backend `Code.gs` con `paidSaleReconciliationVersion:1`. Prima di rendere pubblica la nuova PWA, copia il [Code.gs aggiornato](apps-script/Code.gs) nel progetto Apps Script collegato al foglio e rilascia **una nuova versione del deployment esistente**, senza modificare `Magazzino.gs`, URL e PIN. Il `ping` deve mostrare `paidSaleReconciliationVersion:1`; poi puoi unire la PR #6 in `Main`. Fino ad allora i dispositivi usano la versione precedente.


## Cassa unificata — aggiunta rapida e annullamento (v18)

- **Tocca un articolo** nel Catalogo o **leggi il suo QR**: aggiunge subito **1 pezzo allo scontrino**, anche se compri un solo articolo. Ripeti il tocco o la scansione per aggiungerne un altro. Non ci sono più modalità separate di selezione e vendita singola.
- Apri **Scontrino in corso** per correggere quantità e prezzo unitario, scegliere eventuali sconti e note, e premere **Continua al pagamento**. I prezzi mancanti vanno inseriti nello scontrino: non vengono inventati.
- Da **Storico → Annulla**, la Cassa chiede conferma e verifica **ID + codice + riga** prima di liberare la vendita. Il pulsante è disabilitato durante l'operazione per evitare tocchi doppi.
- Il backend v18 espone l'azione protetta `undoSaleChecked`: un **solo POST** che risponde con l'ID confermato, senza attendere la rilettura di catalogo e storico. La Cassa aggiorna poi le scorte in modo asincrono.
- Per sfruttare la velocità nuova occorre aggiornare **solo `Code.gs`** nel progetto Apps Script reale e rilasciare una **nuova versione del deployment esistente**, lasciando URL, PIN, `Magazzino.gs`, dati e formule invariati. Il ping deve contenere `fastUndoVersion:1`.
- Se il backend non è ancora aggiornato, la Cassa continua a usare l'annullamento v16 con ping di sicurezza, senza cancellazioni meno controllate. L'app può quindi essere aggiornata anche prima del backend.


## Audit Lighthouse 9 dicembre 2026 — avvio stabile e filtri accessibili (v19)

Lighthouse precedente: **Prestazioni 92, Accessibilità 94, Best practice 100, SEO 100**. Il dato più importante da migliorare era il **CLS 0,186**, oltre a un `role="tablist"` scorretto per pulsanti che filtrano il catalogo.

- La sezione Cassa resta non visibile solo durante l'inizializzazione sincrona: il banner Demo/configurazione viene deciso **prima** che il contenuto venga mostrato. Un indicatore *Apertura cassa…* rimane visibile nel frattempo.
- I filtri categoria sono un gruppo di normali pulsanti con stato `aria-pressed`: non sono schede/tab e non devono richiedere il pattern `tabpanel`.
- `html5-qrcode.min.js` viene caricato quando si preme Avvia fotocamera e `qrcode.js` quando si chiede di mostrare il QR per il collega. **Entrambi rimangono nel precache del Service Worker**, per continuare a funzionare anche offline.
- La cache PWA cambia in v19. Il browser test misura i layout shift prima del rendering, verifica gli attributi ARIA e che le librerie QR non blocchino l'avvio.

**Limiti della piattaforma:** GitHub Pages gestisce i propri header `Cache-Control` (~10 minuti) e non permette di impostare liberamente header di sicurezza HTTP (COOP, `frame-ancestors`, HSTS, Trusted Types come header). Nessuna di queste segnalazioni è risolta con un meta tag o una falsa configurazione; per avere controllo completo servirebbe un host/CDN differente. La PWA usa già CSP meta restrittiva, HTTPS e cache offline propria. L'audit sperimentale «Navigazione agentica» non è una necessità di una Cassa privata.

La percentuale Lighthouse resta indicativa: non dichiarare un punteggio aggiornato finché non viene eseguito un nuovo audit pubblico.


## Resoconto mercatino (v21)

Da Cassa o Storico, aprire **Resoconto mercatino**. È una lettura del Registro Vendite completo fino alla riga TOTALI, non delle ultime 20 vendite. Seleziona un evento o tutti. I costi storici sono distinti dai costi tecnici proposti in Costi Mercatino; i costi mancanti non vengono trasformati in costi tecnici zero. Le vendite in coda locale non sono aggiunte ai totali; sincronizzare tutti i dispositivi prima della chiusura. La pagina non legge dati reali in Demo, non conserva copie del resoconto offline e non modifica il foglio.

### Rilascio controllato
1. Eseguire `node --test tests/*.test.mjs` e la suite browser della PR; nessun merge con test falliti o non completati.
2. Salvare una copia del foglio e del progetto Apps Script; provare il nuovo Code.gs su una copia collegata, con un deployment e un PIN di test. Non eseguire funzioni di riparazione o migrazione: il resoconto è in sola lettura.
3. Verificare che il ping restituisca `marketReportVersion:1`. Controllare i totali contro Resoconto Mercatino nel foglio, per un evento con vendite, uno senza vendite, uno con pesca, e TUTTI. Verificare anche la cassa, lo storico e un annullamento su dati di prova.
4. Solo dopo esito positivo, aggiornare Code.gs nel progetto Apps Script reale mantenendo URL, PIN, Magazzino.gs, dati e formule; pubblicare una nuova versione del deployment esistente.
5. Verificare il ping reale, poi unire la PR in Main e verificare GitHub Pages da smartphone. Se necessario ripristinare il deployment Apps Script e il precedente commit della PWA. Un backend precedente viene riconosciuto dalla pagina senza mostrare totali parziali.
