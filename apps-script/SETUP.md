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
