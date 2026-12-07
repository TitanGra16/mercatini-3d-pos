# Setup Backend — Google Apps Script (`Code.gs`)

Questa guida collega il tuo foglio **Gestione Mercatini 3D** alla PWA in 5 minuti.

## 1. Incolla lo script nel foglio Google

1. Apri il tuo foglio Google (`Gestione Mercatini 3D`).
2. Nel menu in alto vai su **Estensioni → Apps Script**.
3. Cancella il codice di esempio in `Codice.gs` e incolla tutto il contenuto di `apps-script/Code.gs`.
4. Premi **Salva** (`Ctrl+S` / `Cmd+S`) e dai un nome al progetto (es. `Mercatini 3D API`).

## 2. Imposta il PIN di sicurezza e fai il primo test

1. Nella barra in alto dell'editor Apps Script, dal menu a tendina delle funzioni scegli **`setupPin`** e premi **Esegui**.
   - Alla prima esecuzione Google chiederà di autorizzare lo script sul tuo account: clicca *Esamina autorizzazioni → scegli il tuo account → Avanzate → Vai a Mercatini 3D API (non sicuro) → Consenti*.
2. Nel **Log di esecuzione** in basso apparirà il PIN a 6 cifre salvato automaticamente in `API_PIN` (puoi sempre vederlo o cambiarlo da **Impostazioni progetto (icona ingranaggio) → Proprietà script**).
3. Scegli la funzione **`testLetturaCatalogo`** e premi **Esegui**: nel log dovresti vedere `Articoli trovati: 65` e i metodi di pagamento (`Contanti`, `POS / Carta`, `Satispay`, `Bonifico`, `Altro`).

## 3. Pubblica come App Web

1. Clicca il pulsante blu **Esegui il deployment → Nuovo deployment**.
2. Clicca l'icona ingranaggio accanto a *Seleziona tipo* e scegli **App web**.
3. Compila i campi così:
   - **Descrizione**: `v1`
   - **Esegui come**: **Io** (il tuo account Google)
   - **Chi ha accesso**: **Chiunque** *(necessario perché la PWA chiama l'URL senza login Google; la sicurezza è garantita dal tuo `API_PIN`)*
4. Clicca **Esegui il deployment** e copia l'**URL app web** (termina con `/exec`).

## 4. Test rapido dal browser

Apri nel browser:

```text
https://script.google.com/macros/s/TUO_ID/exec?pin=TUO_PIN&action=ping
```

Se risponde `{"ok":true,"action":"ping",...}`, il backend è pronto!

> **Nota importante per aggiornamenti futuri**: se in futuro modifichi `Code.gs`, per rendere attive le modifiche vai su **Esegui il deployment → Gestisci deployment → icona matita (Modifica) → Versione: Nuova versione → Esegui il deployment**. In questo modo l'URL `/exec` resta sempre lo stesso!
