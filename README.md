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
