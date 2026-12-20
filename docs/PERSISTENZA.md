# V6 Sign — persistenza, backup e ripristino

Come sono fatti i tre strati di durabilità dei dati e come si opera quando
qualcosa va storto. Aggiornato a dicembre 2026.

## I tre strati

| Strato | Cosa fa | Configurazione |
|---|---|---|
| **Disco dati** (fonte di verità) | Scritture atomiche (tmp + rename): un crash a metà scrittura non corrompe mai il file precedente | `V6_DATA_DIR` (su Render: il disco persistente, es. `/var/data`) |
| **Mirror Supabase Storage** | A ogni scrittura il file viene caricato anche sul bucket (fire-and-forget); all'avvio i file mancanti vengono idratati dal bucket | `V6_MIRROR_URL`, `V6_MIRROR_KEY`, `V6_MIRROR_BUCKET` (default `v6-sign-data`) |
| **Snapshot giornaliero** | Un'unica immagine gzip di tutta la directory dati con manifest di hash SHA-256, caricata sul bucket una volta al giorno, retention 30 giorni | attivo con il mirror; `V6_SNAPSHOT_MAX` (default 30), `V6_SNAPSHOT_OFF=1` per spegnerlo |

I file sensibili (documenti firmati, inviti, envelope, impostazioni, chiavi
partner) arrivano sul bucket **già cifrati** AES-256-GCM (`V6_DATA_ENC_KEY`):
sul bucket non finisce mai nulla in chiaro.

## Avvio e deploy

All'avvio, se il mirror è configurato, il server attende l'idratazione completa del bucket prima di aprire la porta. Se l'idratazione restituisce errori o scarta file, l'avvio si interrompe invece di esporre il server con dati parziali. L'elenco degli oggetti è paginato, quindi anche bucket con oltre 1000 file vengono letti completamente.

Durante SIGTERM/SIGINT il server smette di accettare connessioni nuove, attende il completamento delle richieste attive e degli upload del mirror, quindi termina. Le variabili `V6_MIRROR_URL` e `V6_MIRROR_KEY` devono essere configurate nell'ambiente di produzione; senza mirror attivo la durabilità dipende dal disco `V6_DATA_DIR`.

## Versioni anti-corruzione (il buco che il mirror da solo non copre)

Il mirror protegge dalla *perdita* del disco ma non dalla *corruzione logica*:
se un bug riscrive male uno store, la versione cattiva sovrascrive anche la
copia buona sul bucket. Per questo ogni scrittura carica anche una **versione
datata** (`v6ver-<store>.<epoch>`) e la retention tiene le ultime **10 versioni
per store** (`V6_MIRROR_VERSIONI_MAX`). Se uno store si corrompe, il ripristino
torna a una versione precedente scaricandola dal bucket con nome
`v6ver-<store>.<epoch>` e rimettendola come `<store>`.

## Integrità all'idratazione

All'avvio, ogni file scaricato dal bucket viene verificato **prima** di entrare
nel server: un blob cifrato deve decifrarsi (GCM autentica il contenuto), un
`.json` deve parsare. Un file corrotto nel bucket viene **scartato con motivo
nel log** (`scartati` nel riepilogo di idratazione) invece di inquinare i dati
vivi — l'idratazione non sovrascrive mai un file locale esistente.

## Osservabilità

`GET /api/health` espone `mirror`: stato, bucket, upload ok/err,
`erroriUltimaOra`, `ultimoUploadOk`, operazioni in volo. Un monitor che
sonda l'health vede un mirror muto in minuti.

## Prova di ripristino

Un backup non provato non è un backup. Con le env di produzione a portata:

```bash
node tests/ripristino.js
```

Lo script idrata **tutti** i dati del bucket in una directory temporanea
(non tocca i dati vivi), verifica ogni file (decifratura + JSON) e stampa il
ripilogo. Exit 0 = ripristino verificato; exit 1 = correggere prima di fidarsi.

## Ripristino manuale completo (disastro)

1. Ferma il server (Render → Suspend).
2. Configura `V6_DATA_DIR` vuoto e le env mirror.
3. Avvia il server: l'idratazione ricostruisce tutti gli store dal bucket.
4. Verifica con `node tests/ripristino.js` e controlla `/api/health`.
5. Se uno store è corrotto: prendi l'ultima versione buona
   (`v6ver-<store>.<epoch>`) dal bucket, caricala come `<store>`, riavvia.

Ripristino da snapshot (tutto il servizio a una data):

1. Scarica `v6snap-v6-sign-<data>.json.gz` dal bucket.
2. Decomprimi: il JSON contiene `file[]` con `nome`, `sha256`, `dati` (base64).
3. Verifica gli hash, rimetti i file nella `V6_DATA_DIR`, riavvia il server.
