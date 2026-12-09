# Inventía — Mercatini 3D POS v2

Cassa PWA per mercatini e scambio dati con Google Sheets tramite Google Apps Script, con modalità offline, scansione QR, carrello, vendita singola e storico.

**Stato:** questa versione è preparata nel ramo `feature/magazzino-semplice-2026-12-09` (proposta GitHub). Non è ancora attiva sul sito di produzione fino all'integrazione in `Main` e all'aggiornamento del deployment Apps Script.

## Architettura

| Dove | Responsabilità |
| --- | --- |
| `Catalogo` (Google Sheets) | Codice ART-xxx, nome, categoria, materiale, variante, prezzo di listino, Mercatino = Sì/No |
| `Magazzino` (Google Sheets) | Conteggio iniziale manuale, aggiunte nuove stampe, disponibilità e stato |
| `Registro Vendite` (Google Sheets) | Vendite storiche righe 5:74 (protette), nuove dalla riga 75 |
| `apps-script/Code.gs` | Backend REST, letture, registrazioni, validazione, prezzi fotografati e sconti |
| `apps-script/Magazzino.gs` | Automatismo onEdit per aggiungere stampe senza somme manuali |
| `docs/` | Webapp installabile da smartphone, scansione QR, storico, sincronizzazione offline |
| `tests/` | Test backend, magazzino, sicurezza e cassa |

**Quando non sono ancora stati inseriti prezzi o quantità, l'app non li inventa.** I prodotti appaiono solo se hanno un nome e la voce `Mercatino = Sì`. I prezzi sono modificabili per ogni vendita; prima di vendere, la scorta dell'articolo deve essere stata contata.

## Guida all'installazione e alla migrazione

**Leggi prima di attivare:** [apps-script/SETUP.md](apps-script/SETUP.md).

1. Prova il codice su una copia del foglio, lasciando intatte le vendite storiche.
2. Aggiorna `Code.gs` su Google Apps Script; mantieni `Magazzino.gs` già funzionante.
3. Congela manualmente i valori storici dopo averli confrontati con un backup.
4. Pubblica una nuova versione del deployment Google Apps Script.
5. Soltanto dopo aggiorna GitHub Pages integrando la proposta nel ramo `Main`.

Il backend e la webapp utilizzano lo stesso identificativo di schema `inventia-pos-v2` e rifiutano reciprocamente versioni incompatibili.

## GitHub Pages

- Sito live (non viene modificato automaticamente dal branch di prova): https://titangra16.github.io/mercatini-3d-pos/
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
2. **Tocca un prodotto** nel Catalogo o scansiona il QR, verifica quantità e prezzo, poi premi **Aggiungi allo scontrino**. Per aggiungere rapidamente un pezzo a ogni scansione, usa **Scansione rapida +1**.
3. **Apri lo scontrino** dalla barra in basso o dalla scheda Scontrino. Qui trovi tutti gli articoli, con `+`/`−` per quantità, prezzo unitario modificabile e totale.
4. **Opzioni facoltative:** tocca *Sconto, note e resto* solo se serve; la schermata principale rimane pulita.
5. Premi **Continua al pagamento**, controlla mercatino e totale, poi scegli **Contanti**, **POS / Carta** o un altro metodo. Il tap sul metodo registra la vendita oppure la conserva nella coda offline.
6. La vendita singola senza carrello è ancora possibile: apri *Vuoi vendere soltanto questo articolo?* nella scheda prodotto.

**Sicurezza operativa:** prima del pagamento devi inserire le quantità reali nel Magazzino. Prezzi mancanti, sconti eccessivi e scorte non contate bloccano il pagamento. Svuotare uno scontrino richiede conferma. Le transazioni sincronizzate sono registrate nel Registro Vendite dalla riga 75. Se la rete manca, la coda locale conserva i movimenti fino alla sincronizzazione, senza perderli o duplicarli tramite ID transazione.

La nuova schermata usa lo stesso backend Apps Script v2 e non richiede un altro deployment; non modificare `Code.gs` o `Magazzino.gs` per il redesign della Cassa.
