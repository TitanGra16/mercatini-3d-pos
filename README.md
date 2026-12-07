# Mercatini 3D — POS & Scanner QR (PWA + Google Apps Script)

Mini Web App installabile su smartphone (**PWA**) collegata al tuo foglio **Google Sheets** (`Gestione Mercatini 3D`) tramite **Google Apps Script**, pensata per registrare vendite in 2 secondi tramite scansione QR — anche **100% offline**.

## Struttura del repository

```text
.
├── apps-script/
│   ├── Code.gs               # Backend Google Apps Script calibrato sul foglio
│   └── SETUP.md              # Guida deploy Web App + PIN
├── docs/                     # Frontend PWA (pubblicabile su GitHub Pages da /docs)
│   ├── index.html            # Interfaccia cassa mobile-first (CSP restrittiva)
│   ├── labels.html           # Generatore e stampa A4 etichette QR 100% offline
│   ├── manifest.json         # Manifest PWA ("Aggiungi a schermata Home")
│   ├── sw.js                 # Service Worker offline-first
│   ├── js/                   # Moduli ES (app, store, api, scanner, labels)
│   ├── icons/                # Icone SVG e PNG (192x192, 512x512)
│   └── vendor/               # Librerie vendored con checksum SHA-256 (INTEGRITY.json)
├── tests/                    # Suite DevSecOps (funzionali, AppSec, SAST, offline)
└── .github/workflows/
    └── devsecops.yml         # CI automatica su push e PR
```

## Avvio rapido (3 passaggi)

### 1. Collega Google Sheets (Backend)
Segui la guida passo passo in [`apps-script/SETUP.md`](apps-script/SETUP.md):
- Incolla `apps-script/Code.gs` in **Estensioni → Apps Script**.
- Esegui `setupPin()` per generare il tuo `API_PIN` segreto e `testLetturaCatalogo()` per verificare la lettura dei 65 articoli.
- Pubblica come **App web** (*Esegui come: Io*, *Chi ha accesso: Chiunque*) e copia l'URL `/exec`.

### 2. GitHub Pages & Demo Live (Frontend HTTPS)
La PWA è pubblicata su GitHub Pages dal branch **`Main`**, cartella **`/docs`**:
- **App di produzione**: `https://titangra16.github.io/mercatini-3d-pos/`
- **Demo interattiva (senza foglio Google)**: `https://titangra16.github.io/mercatini-3d-pos/?demo=1`  
  Include un catalogo di esempio (10 articoli), simulazione scansione QR, cassa one-tap, storico con annullamento e anteprima stampa etichette QR A4.

### 3. Configura sullo smartphone
1. Apri l'URL GitHub Pages dal telefono e aggiungilo alla **Schermata Home**.
2. Vai su **Impostazioni**, inserisci **URL `/exec`** e **PIN**, poi premi **Salva e aggiorna catalogo**.
3. Prima del mercatino puoi stampare i cartellini QR direttamente dalla scheda **Etichette QR** (100% offline).

## Sicurezza & Test (DevSecOps)

Zero dipendenze npm runtime: tutti i test girano nativamente con Node.js 22:

```bash
node --test tests/*.test.mjs
```

Controlli inclusi nella pipeline CI (`.github/workflows/devsecops.yml`):
- **Integrità foglio**: verifica che le formule (`D, E, G, I, J, K`), la convalida pagamenti (`L`) e la riga `TOTALI` (riga 305 + auto-espansione) non vengano mai danneggiate.
- **Autenticazione**: blocco totale se `API_PIN` non è configurato, confronto constant-time del PIN, validazione strict dell'host `https://script.google.com/macros/s/.../exec` lato client.
- **Protezione CWE-1236 (Formula Injection)**: rifiuto codici malevoli e sanitizzazione automatica di `=`, `+`, `-`, `@` nei testi scritti sul foglio.
- **Protezione XSS & CSP**: zero `innerHTML`/`eval`/`new Function`, Content-Security-Policy restrittiva su ogni pagina HTML.
- **Integrità Supply Chain**: librerie vendorizzate offline (`html5-qrcode`, `qrcode-generator`) verificate con hash SHA-256 in `docs/vendor/INTEGRITY.json`.
- **Coerenza Offline**: verifica automatica che ogni file dichiarato in `manifest.json` e `sw.js` esista davvero in `docs/`.
