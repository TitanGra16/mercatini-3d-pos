# Inventía POS — attivazione sicura delle vendite con ID permanenti

**Il backend POS usa le schede `Catalogo`, `Magazzino`, `Registro Vendite` e la nuova scheda tecnica `Transazioni POS [AUTO]`.** Questo intervento serve a prevenire transazioni duplicate nelle code offline e annullamenti della vendita sbagliata. Nessuna quantità o prezzo viene compilato automaticamente.

## Cosa cambia e cosa rimane intatto

- `Registro Vendite!N4`: intestazione **ID transazione [AUTO]**. Ogni nuova vendita effettuata dalla Cassa salva il proprio ID nella **colonna N**, nascosta per evitare modifiche accidentali.
- `Transazioni POS [AUTO]`: scheda nascosta, con registro append-only di `VENDITA`, `ANNULLATA` e `PRECEDENTE`. Gli ID restano memorizzati anche dopo annullamento e oltre le ultime 400 vendite.
- L'annullamento richiede che `ID + riga + codice ART-xxx` coincidano con il Registro. Se una vecchia vendita non ha ID, il pulsante **Annulla** non viene mostrato: verifica manualmente con il gestore.
- `Registro Vendite!A:M`, formule `I`/`K`, vendite storiche `5:74`, magazzino e prezzi **non vengono convertiti né ricalcolati**.
- I nuovi movimenti continuano dalla riga **75**. Le vendite precedenti alla migrazione, prive di ID in N, non ricevono ID fittizi.
- Il modello API resta `inventia-pos-v2`; il ping espone `txLedgerVersion:1` **solo dopo l'attivazione completa**. La Cassa lo controlla prima di permettere l'annullamento.

## 1. Preparazione — solo su COPIA

1. Crea una copia di [Gestione_Mercatini_3D](https://docs.google.com/spreadsheets/d/16W-092Q5ebVMQNzQ5-6Kt1iif_12FD13ABtI913hg8E/edit). **Non provare sul foglio originale.**
2. Apri **Estensioni → Apps Script** dalla copia. Lascia completamente invariato `Magazzino.gs`, con il suo `onEdit`.
3. Apri [Code.gs della proposta GitHub #5](https://github.com/TitanGra16/mercatini-3d-pos/blob/feature/tx-ids-persistenti-20261209/apps-script/Code.gs); incollane l'intero contenuto nel file `Code.gs` della COPIA e salva.
4. Dall'elenco funzioni esegui **`inventiaPreparaTransazioniPOS`**. La funzione è idempotente: prepara la colonna N e il registro tecnico, importa nel registro permanente gli ultimi ID ricordati dalla versione precedente; non modifica le vendite esistenti.
5. Esegui `inventiaVerificaTransazioniPOS` (sola lettura) e `testLetturaCatalogo` (sola lettura), poi verifica `Registro Vendite!N4` e la scheda tecnica (nascosta).
6. In una COPIA prova una vendita con scorte di prova solo se necessario, poi verifica che la nuova riga contenga l'ID e che la stessa vendita ripetuta non venga duplicata. Prova un annullamento con l'ID giusto. Scarta la COPIA di prova dopo le verifiche.
7. Confronta i totali della Dashboard con quelli prima della prova; **non eseguire** `inventiaCongelaStoricoVendite`, `riparaFormuleRegistroVendite` o funzioni legacy di allineamento per questa migrazione.

## 2. Attivazione definitiva

1. Crea un **backup fresco del file originale** e verifica che non ci siano altre persone a registrare vendite durante l'aggiornamento.
2. Nell'editor Apps Script del **foglio originale**, aggiorna **solo `Code.gs`** con il contenuto della proposta #5. Non eliminare, rinominare o sostituire `Magazzino.gs`.
3. Esegui una volta **`inventiaPreparaTransazioniPOS`**. La funzione controllerà le intestazioni, nasconderà la colonna N e la scheda tecnica e importerà gli ID precedenti ricordati dal backend. Poi esegui **`inventiaVerificaTransazioniPOS`** e `testLetturaCatalogo`.
4. Apri **Esegui il deployment → Gestisci deployment → Modifica (matita) → Versione: Nuova versione → Esegui il deployment**. Conserva l'URL `/exec` esistente e il PIN già configurato.
5. Verifica la Cassa: **Impostazioni → Testa connessione**, poi **Aggiorna catalogo**. Il ping deve contenere `txLedgerVersion:1` (la Cassa utilizza questo controllo automaticamente per Annulla).
6. Dopo l'attivazione e i test finali, integra la PR #5 in `Main` per pubblicare la webapp aggiornata su GitHub Pages; chiudi e riapri la PWA sul telefono.

**Attenzione:** senza la nuova funzione `inventiaPreparaTransazioniPOS`, il backend aggiornato rifiuta le nuove vendite per sicurezza. Completa il setup prima di aggiornare il deployment.

## Se compare un errore

| Messaggio | Cosa fare |
| --- | --- |
| `Registro ID POS non configurato` | Esegui `inventiaPreparaTransazioniPOS` nello stesso Apps Script del foglio corretto. |
| `ID transazione mancante o non valido` | Aggiorna la Cassa; conserva la vendita nella coda e non inserirla manualmente senza verifica. |
| `ID della vendita diverso o assente` | Non cancellare la riga: qualcuno potrebbe averla modificata oppure è antecedente alla migrazione. |
| `ID già usato per un altro articolo` | Non inviare nuovamente; segnala l'anomalia al gestore. |
| `Backend non aggiornato per annullamenti sicuri` | Controlla che il deployment Apps Script punti alla nuova versione e che il setup sia completo. |
| Interruzione internet dopo il pagamento | Non creare una seconda vendita: il client ritenterà con lo stesso ID e il backend rileverà l'eventuale registrazione già avvenuta. |

## Regole permanenti

- Non scrivere, cancellare o ordinare manualmente la colonna **N** e la scheda **Transazioni POS [AUTO]**: non sono un registro vendite compilabile.
- Non cancellare le righe storiche o modificare codici ART per correggere uno scontrino.
- Una vendita **annullata** non può tornare in vita via replay offline usando lo stesso ID. Per registrare un nuovo acquisto devi usare la Cassa, che genera un nuovo ID.
- Se una vendita precedente alla migrazione non ha l'ID, l'annullamento richiede una verifica manuale; **non inventare un ID retroattivo**.
- Il registro aggiuntivo non è un sostituto del backup e non impedisce a chi ha accesso completo al foglio di modificarlo: segui anche le regole della `GUIDA OPERATIVA`.

## Test automatici

```bash
node --test tests/*.test.mjs
```

I test includono ID duplicati nel medesimo batch, retry dopo perdita della risposta, conversione di vecchi ID, annullamento vincolato, riutilizzo sicuro della riga e assenza di scritture sulle vendite storiche.

## Estensione v16 — incassi offline senza blocchi di magazzino

Questa estensione si attiva solo quando il `ping` del deployment Apps Script espone `paidSaleReconciliationVersion:1`. È compatibile con lo schema `inventia-pos-v2` e con il journal degli ID persistenti già configurato.

1. Prima di tutto fai un backup recente e prova su una COPIA del foglio, senza registrare transazioni fittizie sull'originale.
2. Aggiorna **solo** `Code.gs` con il sorgente della PR #6. Conserva `Magazzino.gs` e la scheda nascosta `Transazioni POS [AUTO]`.
3. Controlla la funzione `inventiaVerificaTransazioniPOS` (sola lettura) e `testLetturaCatalogo` (sola lettura).
4. **Gestisci deployment → Modifica → Nuova versione → Esegui il deployment**. Stesso URL `/exec` e stesso PIN.
5. Verifica `?action=ping` con il PIN esistente: deve esserci `paidSaleReconciliationVersion:1`.
6. Poi integra PR #6 in `Main` e ricarica la PWA; verifica la Coda offline prima di vendere.

Quando un articolo esiste nel Catalogo e una vendita `paidLocally:true` è già stata incassata, il backend registra nome/categoria/prezzo/costo e ID anche se la quantità disponibile non basta o il conteggio risulta mancante. In quel caso inserisce in `Registro Vendite!M` la nota **SCORTE DA VERIFICARE** e restituisce un array `reconciliationWarnings`. Le giacenze possono diventare negative; il loro stato sarà `Verificare` quando contate. È una differenza da sistemare con il conteggio fisico, NON un movimento da occultare.

Se il codice articolo non esiste più nel Catalogo, la vendita resta in coda con `PRODUCT_NOT_FOUND`, per evitare di inventare il costo di merce e dati non verificabili. Non cancellarla: recupera il codice e sincronizza di nuovo. Gli ID persistenti prevengono doppia registrazione anche quando la connessione cade dopo la scrittura.

Il pulsante Rimuovi è disabilitato/assente per gli incassi sospesi: eventuali rettifiche e rimborsi richiedono un controllo esplicito, non una cancellazione locale.


## v18 — attivazione annullamento rapido e Cassa a scontrino unico

**Nessuna migrazione di tabelle o formule.** La nuova Cassa usa sempre Catalogo/QR → scontrino (anche con un articolo) → pagamento. La modifica dell'annullamento richiede il nuovo backend solo per ottenere la velocità massima:

1. Assicurati che nessuno stia registrando vendite, poi crea un backup del gestionale.
2. Nel foglio originale apri **Estensioni → Apps Script** e sostituisci **solo `Code.gs`** col codice di `Main/apps-script/Code.gs` dopo il merge della PR v18. Non modificare `Magazzino.gs`, `Transazioni POS [AUTO]` né la colonna N del Registro.
3. Pubblica una **nuova versione** nel deployment esistente e conserva l'URL `/exec` e il PIN.
4. Il `ping` deve mostrare `txLedgerVersion:1`, `paidSaleReconciliationVersion:1`, `fastUndoVersion:1`.
5. Chiudi e riapri la PWA: la cache v18 aggiorna automaticamente l'interfaccia. Da Storico, gli annullamenti inviano una sola richiesta `undoSaleChecked`; la convalida del journal è identica al metodo precedente.

La risposta rapida contiene solo `{ok:true,action:'undoSaleChecked',undone:{row,code,txId}}` e non le copie complete di `products`/`recentSales`: lo storico locale si aggiorna subito **dopo conferma**, le scorte vengono poi rilette dal foglio in secondo piano. Le vendite vecchie senza ID restano protette. Se si verifica un errore, la vendita non viene cancellata dall'app senza conferma del server.
