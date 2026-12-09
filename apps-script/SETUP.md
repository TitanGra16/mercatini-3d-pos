# Inventía POS v2 — collegamento Webapp ↔ Google Sheets

**Versione in preparazione.** Questi file sono nel ramo `feature/magazzino-semplice-2026-12-09`. Finché non fai la procedura qui sotto, la cassa pubblicata sul ramo `Main` rimane quella precedente. NON usare il vecchio backend per scrivere vendite nel foglio con schede separate.

## Schema Google Sheets richiesto

- **Catalogo:** riga 5 intestazioni, righe 6:115 per articoli, riga 116 TOTALI. A codice, B nome, C categoria, D materiale, E variante, I costo (tecnico), J prezzo di listino, U Mercatino Sì/No. I dati tecnici e le vecchie quantità nascoste NON sono le scorte ufficiali.
- **Magazzino:** riga 5 intestazioni, righe 6:115. A codice, B nome, C pezzi iniziali (manuale), D aggiungi pezzi (gestito da `Magazzino.gs`), E vendite NUOVE, F disponibili, G soglia, H stato. I:J accumulatori nascosti.
- **Registro Vendite:** righe 5:74 = storico da conservare. Dalla riga **75** le nuove vendite vengono scritte in A:M. Riga TOTALI iniziale 308.
- **Mercatini & Spese / Costi & Parametri:** mantenute.

Il file reale è [Gestione_Mercatini_3D](https://docs.google.com/spreadsheets/d/16W-092Q5ebVMQNzQ5-6Kt1iif_12FD13ABtI913hg8E/edit). **Non inserire quantità, prezzi o costi fittizi:** li compilerai in seguito.

## Comportamento della cassa

1. Il catalogo è letto da `Catalogo`, mostrando solo articoli con **nome** e **Mercatino = Sì**. I codici sono quelli reali `ART-xxx`, non i vecchi `3D-xxx` della demo.
2. La disponibilità proviene da `Magazzino!F` associata per **codice articolo**, non dalla posizione della riga. Senza conteggio in C il prodotto resta visibile ma **non vendibile** (scorta sconosciuta).
3. Il prezzo di listino è `Catalogo!J`, se presente. Prima di vendere puoi cambiare il prezzo **del singolo articolo**, anche nel carrello; il listino non cambia. Se il listino è vuoto, inserisci manualmente il prezzo di vendita.
4. Vendite online/offline: la coda conserva gli ID transazione. Quando il server registra la vendita, salva una **fotografia** di nome, categoria, prezzo unitario e costo; le formule di totale/margine restano nelle colonne I/K.
5. Le nuove vendite partono **solo dalla riga 75**. Non sono cancellabili tramite webapp le righe storiche 5:74.
6. La funzione legacy **Allinea Foglio ai 31 Articoli Mercatino** è disabilitata e non deve essere più eseguita.

## Installazione sicura — prima su una COPIA del foglio

1. Fai una copia del foglio originale (File → Crea una copia). Non provare sul foglio reale.
2. Apri **Estensioni → Apps Script** dalla copia. Mantieni **`Magazzino.gs`** già funzionante. Verifica che ci sia un solo `onEdit(e)` e un solo `onOpen(e)` (sono in `Magazzino.gs`).
3. Apri [Code.gs del ramo di prova](https://github.com/TitanGra16/mercatini-3d-pos/blob/feature/magazzino-semplice-2026-12-09/apps-script/Code.gs); sostituisci tutto il contenuto del vecchio `Code.gs` nel progetto Apps Script della **copia**. Non sostituire `Magazzino.gs`.
4. Salva. Seleziona `testLetturaCatalogo` e premi **Esegui**; deve leggere il Catalogo e il Magazzino senza errori. NON eseguire `allineaCatalogoMercatini` o `riparaFormuleRegistroVendite` (sono disabilitate).
5. Verifica che i totali della Dashboard e i valori storici siano coerenti con il backup. Prima che in futuro modifichi i prezzi di listino, è necessario congelare **i prezzi storici**. Sulla copia, dopo aver verificato gli importi, puoi eseguire manualmente `inventiaCongelaStoricoVendite`: converte in valori fissi D/E/G/J solo nello storico 5:74. **Non viene eseguito automaticamente.** Controlla di nuovo i totali dopo l'esecuzione.
6. Se `Magazzino.gs` non fosse già attivo sulla copia, segui anche [GUIDA-MAGAZZINO.md](./GUIDA-MAGAZZINO.md) per configurarlo.
7. Testa la lettura del catalogo, un articolo con Mercatino = No, un articolo senza scorta e un articolo senza prezzo. Non provare una vendita reale: puoi fare prove su una copia con dati temporanei, poi scartare la copia.

## Installazione definitiva — solo dopo i test

1. Crea un **nuovo backup** del file originale.
2. Sul **progetto Apps Script del foglio originale**, aggiorna solo `Code.gs` al file del ramo di prova. Mantieni `Magazzino.gs` e i suoi dati. Esegui `testLetturaCatalogo`.
3. Dopo aver confrontato i valori finanziari col backup, esegui manualmente `inventiaCongelaStoricoVendite` una sola volta per fissare lo storico. Verifica incassi, costi e utili dopo la migrazione. Non aggiungere quantità fittizie.
4. Se non è presente `API_PIN` nelle **Proprietà script**, esegui `setupPin`. **Non comunicare il PIN in chat, nel repository o in screenshot.**
5. Vai su **Esegui il deployment → Gestisci deployment → Modifica (matita) → Versione: Nuova versione → Esegui il deployment**. Conserva l'URL `/exec` esistente. Se non esiste un deployment, crea **App web**, esegui come **Io** e imposta l'accesso necessario per la cassa; proteggi il PIN.
6. Apri il vecchio URL `/exec` tramite **Impostazioni → Testa ping** solo *dopo* la pubblicazione v2. Il ping deve essere compatibile con lo schema `inventia-pos-v2`.
7. Soltanto dopo il deployment v2, integra le modifiche GitHub in `Main` per aggiornare GitHub Pages. Ricarica la PWA sul telefono (eventualmente chiudila/riaprila) e premi **Aggiorna catalogo**.
8. Prima delle vendite reali, conta i pezzi iniziali nel Magazzino. I prodotti senza conteggio non possono essere venduti, per evitare stock falsi o doppie sottrazioni.

## Sicurezza e note operative

- La webapp v2 verifica il campo `schema` con un **ping sicuro** prima di inviare vendite o effettuare il bootstrap. Se trova il vecchio backend, non invia nessun POST.
- Il backend v2 rifiuta richieste senza `clientSchema: inventia-pos-v2`; quindi anche una vecchia cache PWA non può registrare vendite nella nuova struttura.
- Non cancellare o riordinare righe di Catalogo/Magazzino; lascia associati i dati al loro codice univoco.
- Lo storico precedente alla riga 75 è intoccabile dai percorsi di vendita e annullamento della webapp, ma le formule storiche dei prezzi **vanno congelate manualmente** prima di cambiare il listino (punto 3).
- In modalità offline le vendite restano sul dispositivo: la disponibilità del foglio cambia **solo dopo la sincronizzazione**.
- Se il backend rifiuta una vendita per scorta o prezzo, la coda conserva la riga rifiutata. Verifica e risolvi l'anomalia, non riscrivere manualmente sullo storico.
- Il PIN non è un sostituto della prudenza con dati e autorizzazioni. Non attivare la webapp v2 mentre il vecchio Code.gs è ancora pubblicato.

## Test del repository

```bash
node --test tests/*.test.mjs
```

La pipeline `.github/workflows/devsecops.yml` controlla sintassi e suite test su pull request. La prova in Apps Script nel tuo Google Sheet richiede comunque la procedura sopra.
