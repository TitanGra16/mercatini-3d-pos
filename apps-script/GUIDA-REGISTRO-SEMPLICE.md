# Inventía — Registro Vendite semplice, fino a riga 2000, con sigillatura

## A cosa serve

**Un solo automatismo, senza cambiare il POS:**
- Puoi modificare una qualsiasi riga **non congelata** del `Registro Vendite`, dalla **riga 5** alle successive, anche oltre la riga 2000 se il foglio viene ampliato.
- Quando **scrivi/cambi il codice articolo in C**, legge il `Catalogo` per codice esatto e aggiorna in un colpo **D nome**, **E categoria**, **G prezzo unitario corrente**, **J costo merce (costo unitario corrente × quantità F)**, **I incasso** e **K margine**. **Sostituisce anche le vecchie cifre G/J**: questo era il difetto del precedente script.
- **Data A, mercatino B, quantità F, sconto H, pagamento L, note M e ID POS N** sono dati della transazione e non si inventano: restano come li hai inseriti dal quaderno o dal POS.
- **G e J sono valori fissi**, non VLOOKUP: cambiare il listino in futuro **non cambia i prezzi delle vendite già registrate**. Prezzi e costi effettivi possono essere modificati manualmente finché la riga è aperta; I e K si ricalcolano.
- Se F cambia e J è ancora un costo automatico, il costo viene adeguato alla nuova quantità. Se J è stato corretto manualmente, non viene sovrascritto dal successivo cambio di quantità.
- **Codice inesistente**: non modifica gli altri campi; per modifiche singole ripristina il vecchio codice. **Articolo con prezzo assente**: lascia G vuota con un messaggio, non inventa un importo. Il Catalogo può cambiare e va sempre letto nella sua versione corrente.
- La Cassa POS registra vendite con valori statici, non con prezzi collegati a formule. L'evento `onEdit` non scatta per scritture via Apps Script/API; la nuova automazione opera sulle modifiche **manuali**, senza cambiare `Code.gs`. <https://developers.google.com/apps-script/guides/triggers/installable>
- **ECCEZIONE TECNICA INDISPENSABILE:** nelle vendite già registrate dal POS, quando la colonna **N contiene un ID transazione**, **non modificare direttamente il codice C**: il backend controlla un journal permanente e l'annullamento futuro smetterebbe di funzionare. Lo script ripristina automaticamente il codice del journal se viene modificato manualmente. Le rettifiche del codice di vendite POS vanno fatte con la procedura protetta di annullamento/riregistrazione, non con una correzione silenziosa della cella. Le vendite manuali senza ID e le altre colonne economiche delle vendite aperte rimangono modificabili.

## Prima di installare: elimina il precedente automatismo

La PR precedente **#11 è stata chiusa perché superata**. Se avevi installato `RevisioneVenditeStoriche.gs` nel progetto collegato all'originale, **non lasciare attivi entrambi i trigger**.

La nuova funzione `inventiaRegistroInstalla` elimina i trigger appartenenti a **quel vecchio modulo** creati dal tuo account e disattiva la relativa proprietà. Se un trigger è stato creato da un altro account non può essere visto/rimosso da questo script: controlla la schermata **Apps Script → Trigger (icona orologio)** e disattivalo dal relativo account.

La nuova funzione non elimina trigger di `Magazzino.gs`, `SincronizzaCatalogo.gs` o del POS.

## Attivazione (prima su COPIA)

Copia di prova già preparata fino alla riga 2000:
<https://docs.google.com/spreadsheets/d/1cybNKi8Y4Ri0y34dbI7aGpI6JWqBKgFUD0DQzihI_9E/edit>

1. Apri **questa copia** → **Estensioni → Apps Script**.
2. Crea un file `RegistroVenditeSemplice.gs` e incolla il codice **completo** da [RegistroVenditeSemplice.gs](./RegistroVenditeSemplice.gs).
3. Esegui `inventiaRegistroTest` (non modifica nulla). Deve riconoscere `Registro Vendite`, `Catalogo`, riga TOTALI e codici prodotto.
4. Esegui `inventiaRegistroInstalla` per creare i trigger installabili **di modifica e apertura**; autorizza lo script. Chiudi e riapri la copia.
5. Seleziona un articolo in una **riga di prova della copia**. Esempio: in **C5** scrivi `ART-014`. Devono comparire **D = Orecchini Grinch intero**, **E = Addobbi & Natale**, **G = 5,00 €** e **J = 0,05124 € × quantità** (se F5=1). **I** e **K** si ricalcolano.
6. Cambia **G5** con il prezzo effettivo del quaderno, es. `3`. I/K devono aggiornarsi; cambiare successivamente `Catalogo!J19` **non deve cambiare G5**.
7. Prova la modifica di **F5**; se il Catalogo della copia contiene un codice con prezzo mancante (nella copia iniziale era ART-041), verifica che G rimanga vuota e richieda il prezzo reale.
8. Esegui **`inventiaRegistroTest`** di nuovo: verifica le righe disponibili fino a **2000**.
9. Quando tutto funziona, **sull'originale** fai un backup recente. Copia **solo il nuovo file** in Apps Script, esegui `inventiaRegistroTest`, poi `inventiaRegistroInstalla`.
10. **Solo sull'originale, dopo aver installato lo script**, seleziona il menu **Inventía · Registro → Prepara fino a riga 2000**. Lo script allunga TOTALI, i calcoli e gli intervalli dei riepiloghi. È da fare **una sola volta**, e soltanto se il Registro non arriva già a 2000. ATTENZIONE: alcune `Catalogo!M` oggi sono quantità storiche **inserite a mano** e non diventano formule: la sincronizzazione completa di quei conteggi richiede una verifica separata.

Non è richiesto un nuovo deployment del POS per queste modifiche al foglio: salva e autorizza Apps Script. Il POS, per l'uso in produzione, continua comunque a richiedere un backend distribuito compatibile e testato.

## Come correggere le vendite vecchie

Usa il quaderno. In ogni riga controlla data, codice, quantità, prezzo effettivamente pagato, sconto, mercatino e pagamento. Se un prezzo **storico reale** è diverso dal listino attuale, **riscrivi G** dopo aver inserito C; non lasciare G sul prezzo del Catalogo solo perché è comparso automaticamente.

Se vuoi riaggiornare una riga dove il codice già presente non è stato cambiato, selezionala e scegli **Inventía · Registro → Aggiorna vendita selezionata dal codice**: chiede conferma perché **sostituisce** gli importi del prodotto con i correnti del Catalogo.

**Non scegliere automaticamente il prezzo corrente per vendite passate se il quaderno ne indica un altro.** La data, quantità e il metodo di pagamento non si possono dedurre dal codice.

## Congelamento dopo controllo

**Prima di congelare, esegui Inventía · Registro → Controlla codici storici prima di sigillare.** Il controllo non modifica nulla, ma segnala codici che oggi identificano un prodotto diverso da quello registrato. Nel gestionale originale il 9 dicembre sono state rilevate 16 righe di questo tipo, dopo una rinumerazione dei codici Catalogo. Verifica e correggi dal quaderno, senza sostituire automaticamente tutte le vendite.

**Inventía · Registro → Congela vendite revisionate**

- Chiede l'ultima riga verificata (es. 70): sigilla soltanto 5:70 (o la parte ancora aperta dopo un congelamento precedente). **Le righe successive rimangono modificabili**, così la Cassa può continuare a registrare vendite.
- Verifica che **ogni riga da congelare** abbia codice, data, mercato, nome, categoria, quantità, prezzo, incasso, costo, margine e pagamento; che **il codice corrisponda a nome e categoria nel Catalogo attuale**; che **incasso e margine siano coerenti**. Non certifica la corrispondenza col quaderno: quella è la tua conferma.
- Prima della sigillatura crea **una copia Google Drive indipendente** del file.
- Conserva una copia dei **valori A:N** in una scheda nascosta `_INVENTIA_REGISTRO_SIGILLATO` con data di chiusura.
- Sostituisce le formule I e K del periodo congelato con **importi numerici fissi**, proteggendo le righe A:N. Il trigger prova a ripristinare dai valori archiviati modifiche accidentali, anche se il proprietario ignora una protezione.
- Il nome/protezione è del solo periodo scelto; nuove vendite vengono aggiunte sotto l'ultima riga congelata e **prima della riga TOTALI**, senza spostare le vendite già registrate.

Per rettificare dopo la chiusura usa **Inventía · Registro → Riapri registro congelato**: chiede conferma, elimina solo le protezioni create da questo modulo e lascia intatte le copie e le fotografie precedenti. Per le vendite POS con ID la riapertura ripristina le formule I/K, così il backend può nuovamente annullarle in modo protetto.

**Non congelare fino alla riga 2000 quando le righe future sono ancora vuote.** Per esempio, se hai rivisto 70 vendite, congela fino alla 70.

## Avvertenze

- Prezzi di vendita, date e sconti REALI arrivano dal quaderno o dalla Cassa. Nessuno script può garantire che un prezzo storico sia corretto senza una verifica reale.
- `InventiaRegistroInstalla` non ripara automaticamente il passato: rispetta le modifiche volontarie e il comando di congelamento.
- Prima di usare i dati dell'originale in produzione, verifica che i trigger siano unici e controlla una vendita su copia, comprese le formule delle righe 2000 e la compatibilità della Cassa.
- L'archivio nello stesso file è utile per confronto, ma la copia Drive fatta al congelamento è il backup esterno più sicuro.
