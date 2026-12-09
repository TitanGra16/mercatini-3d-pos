# Inventía — Revisione assistita delle vendite storiche

Questa funzione è pensata per ricostruire **manualmente dal quaderno** le vendite del passato senza dover compilare a mano ogni colonna del Google Sheets.

> **Stato:** codice preparato su un ramo GitHub di prova. **Non è installato automaticamente** nel progetto Apps Script del foglio originale. **Non fare un nuovo deployment del POS** per questa funzione.

## Cosa succede dopo che correggi il codice articolo

Solo in **Registro Vendite, righe 5–74**, quando modifichi una cella della **colonna C**, con un codice come `ART-005`:

| Colonna | Campo | Comportamento |
|---|---|---|
| A | Data vendita | La inserisci dal quaderno: non si può dedurre dal codice. |
| B | Mercatino | Lo inserisci dal quaderno. |
| C | Codice articolo | Lo inserisci o correggi tu. |
| D | Nome articolo | **Si completa automaticamente** dal Catalogo, in base al codice. |
| E | Categoria | **Si completa automaticamente** dal Catalogo, in base al codice. |
| F | Quantità | La inserisci tu dal quaderno; **non si presume mai 1**. |
| G | Prezzo unitario | Se **vuoto**, viene **proposto il prezzo di listino attuale** del Catalogo con una nota `STIMA`. Se già compilato, **non viene sovrascritto**. |
| H | Sconto | Lo correggi dal quaderno, se c'era. |
| I | Incasso | Se la formula manca ed è vuota, si inserisce `quantità × prezzo − sconto`. Le formule/valori presenti sono preservati. |
| J | Costo merce | Se **vuoto** e la quantità è nota, viene proposta una **stima basata sul costo attuale del Catalogo** con una nota `STIMA`. Un valore storico già presente resta intatto. |
| K | Margine | Se la formula manca ed è vuota, si inserisce una formula che calcola `incasso − costo` solo se i due sono disponibili. |
| L | Pagamento | Lo inserisci/correggi dal quaderno. |
| M | Note | Rimangono quelle che hai scritto. |
| N | ID POS | **Mai toccato** dalla revisione assistita. |

**Importante:** una vendita passata potrebbe essere stata effettuata a un prezzo diverso da quello attuale. Le proposte automatiche in G e J **non costituiscono incassi storici verificati**. Prima di considerare una vendita revisionata, controlla il quaderno e **riscrivi il prezzo/costo verificato anche quando coincide**: la nota `STIMA` sparirà. Per questo motivo non esiste una sigillatura automatica in questo modulo.

Se correggi **solo F (quantità)**, la stima di J viene aggiornata **soltanto se era stata generata da questa funzione** e non l'hai ancora confermata. Se modifichi manualmente G o J, la funzione li rispetta e non li aggiorna più da sola. Se una colonna I/K contiene già un importo fisso invece di una formula, non lo sostituisce senza consenso.

Se modifichi il codice in una riga dove ci sono già importi o note, il sistema modifica **solo D ed E**, proponendo G/J esclusivamente quando vuoti o segnati come stime automatiche. Quindi **verifica sempre prezzo, quantità, sconto e costo sul quaderno dopo il cambio del codice**.

## Installazione (prima su una COPIA del foglio)

1. Crea una copia **aggiornata** del foglio Google originale (che ora ha Magazzino compattato). Non utilizzare il vecchio backup come se fosse la versione corretta.
2. Sulla copia apri **Estensioni → Apps Script** e, nello **stesso progetto Apps Script legato al foglio**, aggiungi **+ → Script** e chiamalo `RevisioneVenditeStoriche`.
3. Incolla **integralmente** `RevisioneVenditeStoriche.gs` dal ramo GitHub e premi Salva. Non cancellare `Code.gs`, `Magazzino.gs`, `SincronizzaCatalogo.gs` e non creare altri `onEdit` o `onOpen`: questo modulo usa **trigger installabili separati**.
4. Dal selettore funzioni di Apps Script esegui `inventiaTestRevisioneVenditeStoriche`. Questa verifica non scrive celle.
5. Poi esegui `inventiaAttivaRevisioneVenditeStoriche` **solo sulla copia**. Accetta le autorizzazioni Google dopo aver esaminato lo script. Si creano trigger installabili di modifica/apertura dedicati; non modificano i trigger di altri moduli.
6. Riapri la copia e troverai il menu **Inventía · Revisione vendite**. In una riga di prova storica, cambia **solo la cella C** in un codice corretto. Controlla che D/E seguano il codice e G/J già compilati non vengano toccati.
7. Prova anche una riga vuota nell'intervallo 5–74 sulla **copia** con una quantità nota: G/J, se suggeriti, saranno marcati con nota da verificare. Testa la modifica manuale del prezzo e dell'eventuale sconto, poi verifica I/K.
8. Una volta verificato il comportamento, crea un backup dell'originale e installa lo **stesso solo file** nel progetto Apps Script dell'originale. Ripeti test e attivazione lì.

Quando vuoi correggere una riga che aveva già un codice prima dell'attivazione, **riscrivi il codice in C** oppure seleziona la riga e scegli **Inventía · Revisione vendite → Completa vendita selezionata dal codice**. Questo secondo comando è volontario e non esegue correzioni di massa.

Quando hai terminato la ricostruzione delle vendite, usa `inventiaDisattivaRevisioneVenditeStoriche` dal menu: **ferma l'autocompletamento**, senza alterare le vendite. **Questo NON è sigillare**: una futura funzione separata di sigillatura può creare snapshot, traccia delle revisioni e protezione delle righe solo dopo la tua approvazione.

## Protezioni

- Scrive **solo** nel foglio Registro Vendite, esclusivamente nelle righe 5:74.
- Le vendite automatiche del POS nelle righe **75+** non sono toccate.
- Le modifiche via API e via script non attivano i trigger di modifica manuale.
- Nessuna correzione di massa o di importi viene avviata durante l'installazione.
- Nessuna vendita storica viene inventata, cancellata o riscritta sulla base delle note.
- Per un codice inesistente o sbagliato non viene modificato nessun dato della riga.
- Il costo di produzione attuale potrebbe essere diverso dal costo storico; le stime sono segnate.
- La correzione dello storico deve essere completata **prima di una futura sigillatura**; lo script non sigilla automaticamente.

## Collegamenti

- Foglio originale: https://docs.google.com/spreadsheets/d/16W-092Q5ebVMQNzQ5-6Kt1iif_12FD13ABtI913hg8E/edit
- Codice: [RevisioneVenditeStoriche.gs](./RevisioneVenditeStoriche.gs)
- Backend POS attuale `Code.gs`: le vendite storiche sono protette, e gli ID POS non vanno modificati.
