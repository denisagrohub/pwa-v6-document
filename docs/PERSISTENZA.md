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

### Chunk dei dataroom V6crediti

I chunk cifrati dei file caricati o importati da Drive sono specchiati con nomi
flat deterministici (`v6-sped-...enc`). All'avvio il mirror li scarica e li
rimette nella directory `spedizioni/<dataroom>/<file>/` senza sovrascrivere i
chunk locali già integri. In modalità **manifesto** i byte vengono eliminati
dopo il calcolo dell'hash: il certificato resta, ma la disamina non può più
aprire i file. Per analizzarli serve un dataroom con **Conserva i file** attivo.

Durante una rotazione della chiave, `V6_DATA_ENC_KEY` viene usata per le nuove
scritture e `V6_DATA_ENC_KEY_PREVIOUS` può contenere la chiave precedente solo
per leggere i chunk e i dati specchiati. Non commettare mai nessuno dei due
valori.

### Estrazione RAR e fallback su Drive

I RAR vengono prima letti a chunk e estratti in un workspace temporaneo locale;
il file temporaneo di input viene eliminato subito dopo. Se lo workspace non è
scrivibile o lo spazio o memoria non è sufficiente, il fallback usa le
credenziali Drive già salvate e la cartella radice configurata. Crea
`V6crediti/estrazioni/dataroom-<id>` e carica una voce alla volta, senza
tenere tutto l'archivio o tutte le voci in RAM. Il scope Google necessario è
`drive.file` (già richiesto per i report).

I file già presenti nella cartella vengono riusati solo se nome, dimensione e
MD5 coincidono. In caso di errore vengono eliminati solo i nuovi upload, non
quelli esistenti. Le associazioni e le verifiche OCR conservano `driveFileId`,
così la lettura successiva scarica il singolo file da Drive senza riaprire il
RAR gigante. Il dataroom chiuso non viene re-importato o ricertificato.
`V6_RAR_TMP_DIR` cambia solo il workspace locale facoltativo. I nested archive
Drive vengono letti uno alla volta nel limite di memoria previsto; se un nested
archive supera quel limite, il job mostra un errore esplicito invece di
consumare tutta la RAM.

## Backup opzionale su Google Drive

Lo snapshot giornaliero può essere copiato anche su Google Drive come secondo
backup cifrato. La copia è disattivata di default: per attivarla servono le
credenziali Drive già configurate in V6crediti. Il flag **Attiva backup cifrato
degli snapshot su Drive** e la cartella backup si salvano dalle **Impostazioni**,
in un file cifrato dedicato; quando il flag è attivo si può creare una
nuova cartella o selezionarne una esistente. Il flag salvato ha precedenza sulle
variabili d’ambiente, che restano il fallback per la configurazione deploy:

- `V6_DRIVE_BACKUP=1`: attiva la copia dopo ogni snapshot se il flag dashboard
  non è stato salvato;
- `V6_DRIVE_BACKUP_FOLDER_ID`: cartella Drive dedicata ai backup se non è stata
  selezionata una cartella dal dashboard; in assenza usa la cartella radice Drive;
- `V6_DRIVE_BACKUP_MAX`: numero di versioni conservate (default `5`);
- `V6_DRIVE_BACKUP_RETRY_MS`: pausa base dei retry (default `250` ms);
- `V6_DRIVE_BACKUP_MAX_MB`: limite del blob e dello snapshot ripristinato
  (default `500` MB).

Il gzip completo viene cifrato AES-256-GCM con `V6_DATA_ENC_KEY` oppure
`APP_TOKEN_SECRET` prima dell'upload. Il nome del file è versionato e non
contiene nomi di aziende o documenti. Se l'upload Drive fallisce, lo snapshot
non viene marcato come completato e il controllo successivo può ritentarlo.
Il mirror Supabase e i report Drive esistenti non vengono modificati.

Per elencare i backup o ripristinarli in una directory separata, il comando
usa le stesse impostazioni cifrate del dashboard o le variabili d’ambiente,
con la stessa chiave di cifratura:

```bash
node scripts/drive-backup.js lista
node scripts/drive-backup.js ripristina /percorso/di/ripristino [nome-backup]
```

Il ripristino verifica decifratura, manifest, hash SHA-256, dimensione e
nomi dei file prima di scrivere; non cancella i file esistenti nella
directory di destinazione.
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
