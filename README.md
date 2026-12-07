# Mercatini 3D — POS & Scanner QR (PWA + Google Apps Script)

Mini Web App installabile su smartphone (**PWA**) collegata a **Google Sheets** tramite **Google Apps Script**, pensata per registrare rapidamente le vendite ai mercatini tramite scansione QR, anche in assenza di connessione.

## Struttura del repository

```text
.
├── apps-script/        # Backend Google Apps Script (Code.gs) da copiare in Fogli Google
└── docs/               # Frontend PWA (pubblicabile su GitHub Pages da /docs)
```

## Roadmap passo passo (un commit per step)

1. **Setup repository** — struttura cartelle e piano di lavoro.
2. **Backend (`apps-script/Code.gs`)** — `doGet` (catalogo e giacenze) + `doPost` (registrazione vendite con `LockService`, anti-duplicati `txId`, PIN di sicurezza e gestione riga `TOTALI`).
3. **PWA base + configurazione** — interfaccia cassa mobile-first, impostazioni (URL script, PIN, nome mercatino del giorno) e ricerca manuale prodotti.
4. **Scanner QR live** — integrazione `html5-qrcode` in locale, bip/vibrazione, controllo rimanenze in tempo reale e registrazione one-tap (Contanti / POS / Satispay).
5. **Modalità offline & sync** — Service Worker (`sw.js`), `manifest.json`, coda locale in `localStorage`, aggiornamento ottimistico delle giacenze e sincronizzazione in blocco.
6. **Stampa etichette QR** — pagina dedicata per generare e stampare fogli di etichette QR pronte al taglio.
