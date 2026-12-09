# Inventía — Magazzino semplice (versione di prova)

## Aggiornamento del 9 dicembre 2026 — Magazzino compattato e sincronizzazione pronta

Il Google Sheets **originale** è stato corretto dopo una copia di sicurezza aggiornata il 9 dicembre 2026. **64 codici Catalogo su 64** sono ora presenti **senza buchi**, ordinati per codice in `Magazzino!A6:A69`; il primo spazio per il prossimo articolo è `Magazzino!A70`. Le vecchie 16 righe 58–73, che separavano ART-053 e ART-054 e conservavano 11 soglie di scorta senza codice, sono state **eliminate fisicamente**; non sono righe soltanto nascoste. Le giacenze e le soglie associate agli articoli sono state confrontate per codice con il backup prima di procedere e sono rimaste invariate.

Anche dopo la compattazione sono state ripristinate le formule delle colonne B/E/F/H del Magazzino fino alla **riga 115** e le convalide per C/D/G sui posti liberi. Il riepilogo della Dashboard è stato aggiornato per includere `Magazzino!C6:C115` e `F6:F115`. Catalogo e Registro Vendite non sono stati modificati da questa compattazione.

**La sincronizzazione automatica non è attiva finché i file Apps Script non vengono installati nel progetto associato al foglio e il Magazzino non viene attivato.** Il branch GitHub non modifica la webapp pubblicata. Quando sarà installato, il primo articolo nuovo del Catalogo verrà copiato nella prima riga libera del Magazzino senza spostare i 64 articoli esistenti.

### Installazione della sincronizzazione (provare prima su una copia AGGIORNATA)

1. Crea una **nuova copia del foglio originale già corretto**: il backup del 9 dicembre è volutamente precedente alla riparazione e non è il foglio corretto su cui fare la prova.
2. Nella nuova copia apri **Estensioni → Apps Script** e controlla che non esistano altre funzioni globali `onEdit(e)` o `onOpen(e)`. Se ci sono, integra i trigger invece di duplicarli.
3. Incolla **entrambi** i file di questo branch nello stesso progetto: `Magazzino.gs` e `SincronizzaCatalogo.gs`. `SincronizzaCatalogo.gs` non deve essere installato da solo.
4. Esegui `inventiaTestLogicaMagazzino`, poi `inventiaConfiguraMagazzino`, poi `inventiaSincronizzaCatalogo`. Verifica che il conteggio sia 64 e non ci siano duplicati.
5. Sempre **solo sulla copia di prova**, aggiungi un prodotto fittizio `ART-066` nella prima riga libera del Catalogo e compilane il nome. Controlla che il Magazzino lo aggiunga **una sola volta**, senza modificare le altre quantità. Ripeti il comando di sincronizzazione: deve aggiungere 0 articoli. Puoi poi eliminare la copia di prova, non cancellare prodotti dal foglio reale.
6. Se tutto funziona, installa gli stessi due file nel progetto Apps Script collegato al **foglio originale corretto** e avvia `inventiaConfiguraMagazzino` e `inventiaSincronizzaCatalogo` lì. Non installare il vecchio backend POS non compatibile.

**Come funziona:** compilando manualmente codice e nome in Catalogo A/B, lo script associa il nuovo codice a una riga davvero libera del Magazzino. Non sposta righe, non tocca C/D/G/I/J e non usa la posizione della riga del Catalogo per associare le giacenze. La colonna `Mercatino` decide se mostrare il prodotto nella Cassa, non se tenerlo a Magazzino. Le modifiche via API non attivano `onEdit`: usa il comando del menu in quel caso.

**Righe libere:** dopo la compattazione, gli articoli occupano A6:A69 e i prossimi articoli possono essere aggiunti dalla riga 70. Il blocco 58–73 non esiste più come intervallo vuoto; tutte le soglie residue prive di articolo erano nel backup e sono state rimosse insieme alle righe.

**Limiti:** il Magazzino gestito dallo script arriva alla riga 115, mentre il Catalogo ha un totale alla riga 100. Prima di superare questi limiti occorre estendere la struttura in modo coordinato. Il backend POS del repository resta da adeguare/testare separatamente: non usarlo per vendite reali finché non è compatibile.

---

**Obiettivo:** aggiungere pezzi appena stampati digitando soltanto la quantità nuova, senza sommare manualmente e senza duplicare le vendite.

> **Stato:** questa funzione è pronta da esaminare, ma NON è stata installata sul tuo Google Sheet. Il codice POS esistente in `Code.gs` NON è ancora compatibile con le schede separate `Catalogo` e `Magazzino`. Non pubblicare né usare quel vecchio backend per registrare vendite reali.

## Cosa fa

| Campo nel Magazzino | Chi lo compila | Funzione |
|---|---|---|
| A Codice, B Articolo | Automatico dal Catalogo | Identificazione prodotto |
| C Pezzi iniziali | Tu, una volta per articolo | Conteggio **reale** iniziale, anche 0 |
| D Aggiungi pezzi (+) | Tu, ad ogni nuova stampa | Scrivi soltanto 4, premi Invio: il sistema somma e svuota D |
| E Venduti nuovi | Automatico | Conta le vendite dalla riga 75 del Registro Vendite |
| F Disponibili | Automatico | Iniziali + stampe aggiunte + rettifiche − vendite nuove |
| G Scorta min. | Tu, se utile | Soglia per l'avviso |
| H Stato | Automatico | Da contare / Disponibile / Ristampare / Esaurito / Verificare |
| I e J (nascoste) | Solo script | I = stampe registrate; J = correzioni di inventario |

Esempio: conti **3** pezzi in C; produci **2** e scrivi 2 in D → disponibili 5; produci altri **4** e scrivi 4 in D → disponibili **9**. Non devi mai cambiare il valore 2 in 6 e non devi ricopiare 5 in C.

## Installazione SICURA (prima su una COPIA del foglio)

1. Dal foglio originale apri **File → Crea una copia**. Usa la copia per i test.
2. Sulla **copia** apri **Estensioni → Apps Script**. Verifica di essere nello script **associato a quel foglio**, non in un progetto separato.
3. Dall'editor seleziona **+ → Script** e crea due file: `Magazzino` e `SincronizzaCatalogo`. Incolla **integralmente** i rispettivi contenuti [Magazzino.gs](./Magazzino.gs) e [SincronizzaCatalogo.gs](./SincronizzaCatalogo.gs), poi salva.
4. Assicurati che nel progetto non ci siano già altre funzioni globali `onEdit(e)` o `onOpen(e)`. Nel `Code.gs` presente nel repository non ci sono, ma il codice effettivo installato su Google potrebbe essere diverso. Se già presenti, **non installare senza integrarli**.
5. Seleziona la funzione `inventiaTestLogicaMagazzino` e premi **Esegui**. Concedi le autorizzazioni richieste. Questo test non scrive celle.
6. Seleziona la funzione `inventiaConfiguraMagazzino` e premi **Esegui**. Fa i controlli preliminari, aggiorna solo intestazioni e formule del Magazzino, prepara le colonne tecniche nascoste I:J e il campo di input D. In caso di colonne tecniche già occupate o modifiche pendenti in D, si interrompe senza sovrascriverle.
7. Riapri la copia del foglio: sarà visibile il menu **Inventía · Magazzino**. Se manca, ricarica la pagina.
8. Su una riga di prova con un articolo reale presente nel Catalogo, imposta C = 3. Scrivi D = 2 e premi Invio: D torna vuota e F mostra 5. Scrivi D = 4: F deve mostrare 9. **Non modificare manualmente I:J.**
9. Dal menu usa **Verifica il magazzino**. Prova anche **Annulla l'ultima operazione**: F deve tornare 5. Se hai annullato una prova, ripetila o conserva la copia come test.
10. Solo dopo aver verificato tutto, installa lo **stesso singolo file** nel progetto Apps Script collegato al foglio originale e lancia `inventiaConfiguraMagazzino` lì. Fai una copia di sicurezza aggiornata **prima**.

**Non serve un deployment Web App per il solo Magazzino**, perché `onEdit(e)` funziona per modifiche manuali. Dopo l'installazione in Google Apps Script, il file GitHub **da solo non attiva nulla**.

## Funzioni disponibili

- **Attiva / aggiorna** — inizializza e rifiuta strutture non riconosciute.
- **Verifica il magazzino** — conta gli articoli da verificare, controlla somme, codici e operazioni incomplete, senza cambiare dati.
- **Correggi la disponibilità reale** — quando un conteggio fisico non coincide, inserisci codice e quantità reale. Registra la differenza in J senza alterare le vendite.
- **Annulla l'ultima operazione** — annulla l'ultima stampa o correzione, purché i valori non siano stati modificati nel frattempo.
- **Recupera operazione interrotta** — recupero conservativo per evitare di aggiungere due volte pezzi dopo un'interruzione.
- **Test logica** — cinque controlli matematici senza scrivere celle.

## Limiti intenzionali e protezioni

- Niente cancellazione, inserimento, spostamento o ordinamento delle righe di Catalogo/Magazzino: i codici storici e le quantità devono rimanere associati.
- La colonna C non è un registro di nuove stampe: si compila **una sola volta all'inizio**; per un errore di conteggio usa il menu di correzione.
- La colonna D accetta solo quantità **positive, intere**. Se è rimasta compilata e il totale non cambia, **non ripetere** la quantità: verifica se lo script è attivo e usa la funzione di recupero.
- **onEdit non parte quando la vendita è scritta da Apps Script o API**; ciò è corretto: le vendite sono conteggiate dalla formula della colonna E.
- Se una nuova vendita viene registrata quando la connessione o il POS sono offline, la disponibilità si aggiornerà solo **dopo la sincronizzazione effettiva** del Registro.
- Per il POS vero e proprio servirà un aggiornamento distinto e coordinato di frontend e backend: riconoscimento del foglio `Catalogo`, scorte di `Magazzino`, prezzi personalizzati, sconti, congelamento dei valori storici, riga minima delle nuove vendite, deduplicazione offline e ripristino sicuro.
- **Non eseguire** il vecchio comando POS «Allinea Foglio ai 31 Articoli Mercatino»: può sovrascrivere dati del Catalogo e si riferisce alla struttura precedente.
- Se Google avverte di permessi, autorizza soltanto lo script aperto dal tuo foglio e verifica che il codice corrisponda al file del repository.

## Collegamenti

- Foglio originale: https://docs.google.com/spreadsheets/d/16W-092Q5ebVMQNzQ5-6Kt1iif_12FD13ABtI913hg8E/edit
- Codice di prova: `apps-script/Magazzino.gs`, ramo `feature/magazzino-semplice-2026-12-09`
- **Importante:** il branch non è `Main`, quindi non modifica la webapp pubblicata.
