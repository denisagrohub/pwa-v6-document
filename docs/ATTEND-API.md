# V6 Attend — API (MVP)

Servizio standalone di verifica presenza ai corsi: le piattaforme terze (LMS,
HR, gestionali) aprono sessioni via API REST con chiave `v6at_`, i corsisti
rispondono ai checkpoint casuali dalla PWA `attend.html`, gli esiti sono
firmati HMAC e le evidenze vivono in una catena di hash verificabile.

Base URL del servizio: `https://v6-document-api.onrender.com/` — il servizio
Attend è montato dentro `server.js` (stesso web service Render di V6 Sign e
V6Chat; lo `/healthz` dedicato resta su `:PORTA` solo se avviato standalone).
Le pagine canoniche (registrazione, dashboard azienda, gestore, PWA corsista)
stanno su V6 Impresa (`www.v6impresa.it/attend*`): qui vivono i dati
(`/api/v1/attend/*`) e le pagine di riserva.

Autenticazione piattaforma: `Authorization: Bearer v6at_...` (env
`V6_ATTEND_PARTNERS = "id:chiave:webhookSecret[,...]"`; la chiave vive solo
come hash). **Le persone non usano la chiave API**: in dashboard si accede con
l'email dell'azienda + codice a 6 cifre (`POST /api/v1/attend/dashboard/accesso`
poi `/accesso/verifica`); il token sessione risultante vale come Bearer su
tutte le rotte dashboard, rispetta le stesse quote e muore se l'azienda
viene revocata. La chiave API resta per le integrazioni (LMS, webhook, ICS). Autenticazione corsista: token monouso `v6atc_...` restituito una
sola volta alla creazione della sessione (il server conserva solo l'hash).

## Pagine di servizio

La root `GET /` (alias `/attend-landing`) serve la pagina di ingresso del
servizio con le quattro aree: registrazione azienda (`/attend-registrazione`),
dashboard azienda (`/dashboard-attend`), dashboard gestore (`/admin-attend`) e
PWA corsista (`/attend`). Le pagine sono HTML statici inline (zero dipendenze)
e nessuna richiede autenticazione: i dati sensibili restano sempre dietro le
API con chiave. Le quattro porte canoniche pero' vivono sul frontend V6
Impresa (repo impresa `apps/impresa/public/attend/`): PWA corsista
(`www.v6impresa.it/attend`), registrazione (`/attend-registrazione`), dashboard
azienda (`/attend-gestione`) e dashboard gestore (`/attend-admin`) — con URL
puliti e fuori dal login Odoo. Le copie sull'API restano come fallback diretto
del servizio; la landing linka le pagine canoniche su Impresa. Le chiamate API
dalle pagine Impresa sono cross-origin: `CORS_ORIGINS` include di default le
origini `v6impresa.it` (come server.js) e la verifica WebAuthn ammette piu'
origini tramite `V6_ATTEND_ORIGIN`.

## Convenzioni

- Orari in **millisecondi epoch** (UTC).
- Errori strutturati: `{ ok: false, codice, error }` con `codice` stabile
  (`sessione_non_trovata`, `gia_risposto`, `finestra_chiusa`, …).
- Webhook firmati `X-V6-Signature: t=<ms>,v1=<hmac_hex>` su `"<t>.<corpo>"`
  (schema Stripe-like, tolleranza replay 5 min), invio best-effort con retry
  (1 min, 5 min).

## API piattaforme

### POST /api/v1/attend/sessioni

Crea una sessione. La catena parte con la voce `genesi`; i checkpoint vengono
programmati **a runtime** quando la sessione entra in finestra (scanner ogni
60 s), con orari casuali uniformi all'interno della finestra utile.

```json
{
  "corso": "Sicurezza sul lavoro — modulo base",
  "inizioAt": 1735689600000,
  "fineAt": 1735693200000,
  "corsisti": [{ "nome": "Mario Rossi", "email": "mario@esempio.it" }],
  "docente": { "nome": "Umana Formazione", "email": "corsi@umana.it" },
  "firmeCorsisti": true,
  "checkpointCount": 3,
  "tolleranzaMin": 5,
  "sogliaPercentuale": 70,
  "webhookUrl": "https://lms.esempio.it/hooks/attend"
}
```

`201` → `{ ok, sessione, tokens, docenteToken }` dove `tokens[i].token` è il
codice corsista `v6atc_...` (mai più leggibile: conservarlo lato piattaforma)
e `docenteToken` (se presente il docente) è la penna del registro `v6atd_...`.

#### Sessioni di prova (`diProva: true`)

Aggiungendo `"diProva": true` al corpo la sessione **non consuma la quota
mensile** del piano. Vincoli lato server (anti-abuso):

- dura al massimo **30 minuti** (`fineAt` oltre soglia viene frenato;
  env `V6_ATTEND_PROVA_MINUTI`, default 30);
- massimo **3 al mese** per azienda (env `V6_ATTEND_PROVA_MAX`), oltre →
  `403 prova_esaurite`;
- non richiede il profilo attivo (prova il canale che vuoi), ma resta
  soggetta ai limiti del piano su corsisti e verifica identità.

Le prove non salgono nel contatore quota (né in dashboard né in console
gestore) e compaiono con `"diProva": true` nell'oggetto sessione.

### Registro dei corsi (firme in catena)

Il docente firma i 5 momenti del registro cartaceo **in ordine** (entrata,
inizio, entrata pausa, uscita pausa, uscita); ogni firma è una voce
`firma_registro` della catena di hash, quindi il registro è verificabile
come le evidenze. I corsisti firmano la propria riga (entrata e uscita) solo
se l'impostazione del corso `firmeCorsisti` è attiva (default `true`,
disattivabile per webinar/meeting): il docente firma comunque. Il PDF del
registro (`GET /sessioni/:id/registro`) contiene le firme, la griglia dei
corsisti con la continuita' %, la `catenaHead` e l'impronta SHA-256 del
contenuto con marca temporale RFC 3161 (best effort); si genera anche a
meta' corso come estratto di audit (vedi oltre).

- `POST /api/v1/attend/docente/:token/firma` — corpo `{ momento }`, token `v6atd_`
- `POST /api/v1/attend/corsista/:token/firma` — corpo `{ momento }` (entrata/uscita)
- `GET /api/v1/attend/sessioni/:id/registro` — PDF del registro (piattaforma)

### GET /api/v1/attend/sessioni

Lista sessioni della piattaforma (vista pubblica, senza token/segreti).

### GET /api/v1/attend/sessioni/:id

Stato completo: checkpoint programmati (con `catenaN`/`catenaTs` che li legano
alla voce di catena), evidenze per corsista, esito se chiusa.

### GET /api/v1/attend/sessioni/:id/resoconto

Punteggio di continuità per corsista: `presente` = 1 punto, `in_ritardo` =
0,5, assente = 0 → continuità % = punti/checkpoint. Esito `presente` se
continuità ≥ `sogliaPercentuale`.

### GET /api/v1/attend/sessioni/:id/verifica

Integrità della catena: ricalcola ogni hash `(prev, n, ts, tipo, dettaglio)`
dalla genesi (prev = id sessione) e segnala la prima rottura.

### POST /api/v1/attend/sessioni/:id/chiudi

Chiusura: esiti per corsista firmati HMAC-SHA256 con il segreto di sessione,
voce `chiusura` in catena, webhook `sessione.chiusa`.

### GET /api/v1/attend/sessioni/:id/attestato/:corsistaId

Attestato di presenza PDF (richiede pdf-lib): esito, continuità, head della
catena, firma dell'esito.

## Verifica presenza avanzata (sfida numero anti-proxy)

Policy scelta dalla piattaforma alla creazione della sessione (campo
`verifica`, esecuzione SOLO server-side):

```json
{
  "verifica": {
    "sfidaNumero": "off | manuale | automatico | casuale",
    "roundMax": 1,
    "ttlSec": 60
  }
}
```

- `off` (default): nessuna sfida.
- `automatico`: ogni checkpoint porta una sfida numero.
- `casuale`: `roundMax` checkpoint (1..10) scelti a sorte all'attivazione.
- `manuale`: i round si aprono solo su richiesta (docente o piattaforma).

Come funziona: all'apertura della finestra di un checkpoint con sfida, il
server emette un numero a due cifre che il docente mostra a schermo (o la
piattaforma renderizza); la PWA del corsista propone **tre opzioni** (target
+ 2 distrattori confondibili tipo 47/74/41) in un ordine deterministico per
corsista. Il corsista sblocca il telefono e preme il numero giusto: la
scadenza è `apertura finestra + ttlSec` misurata DAL SERVER (default 60s).
Numero errato, mancante o fuori tempo → evidenza definitiva `sfida_fallita`
(checkpoint mancato, si recupera coi round successivi). Nella catena entra
solo l'impronta SHA-256 del target: il numero resta segreto fino alla
consegna e dopo è provabile. Ogni evidenza registra `numeroOk`, `latenzaMs`
(dall'apertura della finestra) e `sorgente` della biometria (`pc` o
`telefono`).

### POST /api/v1/attend/sessioni/:id/sfida

Apre un round manuale (policy `manuale`, o extra su `casuale`/`automatico`
su un checkpoint ancora libero). Risposta: `{ sfida: { n, target,
scadenzaTs, apertoDa, origine } }` — il target è per lo schermo in aula.
Con policy `off` → `409 sfida_disattivata`.

### Schermo docente (token PWA `v6atd_`)

- `GET /api/v1/attend/docente/:token/sfida` — il round attivo (o il prossimo
  che si aprirà) con il target, da proiettare in aula.
- `POST /api/v1/attend/docente/:token/sfida` — apre un round manuale.

### Registro presenze audit-ready (PDF)

`GET /api/v1/attend/sessioni/:id/registro` (piattaforma) e
`GET /api/v1/attend/dashboard/sessioni/:id/registro` (dashboard azienda).
Si genera **anche a metà corso**: il PDF è un "Estratto di audit" con lo
stato certificato a quella data (checkpoint risposti, firme apposte,
continuità %, sorgenti biometriche, round di sfida numero con latenza
media), l'impronta SHA-256 del contenuto e la marca temporale RFC 3161
(best effort, TSA configurata in `V6_TSA_URL`). Ogni estrazione lascia una
voce `registro_audit` in catena: il registro finale dimostra che a quell'ora
è stato prodotto un estratto. A chiusura il PDF completo si genera come
sempre. L'endpoint `POST /api/v1/attend/dashboard/sessioni/:id/sfida` apre
il round manuale dalla dashboard azienda (che fa anche da schermo in aula).

## Endpoint corsista (PWA)

### GET /api/v1/attend/corsista/:token

Stato della sessione dal punto di vista del corsista + `prossimo` checkpoint
aperto (con finestra di risposta). Se la sessione ha `verificaIdentita`, la
risposta include anche `identita` (richiesta/registrata) e `sfida` (sfida
WebAuthn single-use: di registrazione se la passkey manca, di checkpoint altrimenti).

### POST /api/v1/attend/corsista/:token/credenziale

Solo con `verificaIdentita: true`. Registra la **passkey** del dispositivo
(WebAuthn, ES256): il token corsista da quel momento è legato al dispositivo.

```json
{
  "clientDataJSON": "…",
  "attestationObject": "…"
}
```

Verifiche server: sfida di registrazione valida e non usata, `type`
`webauthn.create`, `origin` tra quelle ammesse in `V6_ATTEND_ORIGIN`, flag UP+UV
(biometria o PIN richiesti), chiave pubblica COSE ES256. La registrazione
entra nella catena di hash (voce `credenziale`). Il token non trasferibile:
rispondere da un altro dispositivo richiede un'altra passkey → vietato
(una credenziale per corsista).

### POST /api/v1/attend/corsista/:token/evidenza

Senza `verificaIdentita`:

```json
{ "checkpoint": 2, "foto": "data:image/jpeg;base64,..." }
```

Se il checkpoint porta una sfida numero (policy `verifica`), il corpo deve
includere `numero` (l'opzione premuta) e può includere `sorgente`
(`pc` | `telefono`, da dove parte la cattura biometrica). Numero errato o
fuori tempo → evidenza `sfida_fallita` (200, definitiva): il checkpoint è
mancato. La risposta include `verifica: { sfidaNumero, numeroOk, latenzaMs }`.

Con `verificaIdentita`: asserzione WebAuthn + **liveness multi-frame**:

```json
{
  "checkpoint": 2,
  "frames": ["data:image/jpeg;base64,...", "data:image/jpeg;base64,...", "data:image/jpeg;base64,..."],
  "webauthn": { "id": "…", "clientDataJSON": "…", "authenticatorData": "…", "signature": "…" }
}
```

Verifiche server: sfida del checkpoint valida e non usata, credenziale del
corsista, flag UP+UV, contatore firma monotono (anti-clone), firma su
`authenticatorData || SHA256(clientDataJSON)`, da 2 a 5 frame **distinti**
(hash diversi). Esito immediato:

- prima di `ts − tolleranzaMin` → `409 checkpoint_non_aperto`
- entro `tolleranzaMin` dal checkpoint → `presente`
- oltre la tolleranza, entro `2 × tolleranzaMin` → `in_ritardo`
- oltre → `410 finestra_chiusa` (checkpoint mancato, allarme alla piattaforma)

La sfida viene consumata alla prima evidenza accettata: niente replay.

### POST /api/v1/attend/corsista/:token/push

Registra l'abbonamento Web Push del dispositivo per ricevere gli avvisi
("il corso è iniziato", "checkpoint N aperto"). Corpo:

```json
{
  "abbonamento": {
    "endpoint": "https://fcm.googleapis.com/fcm/send/…",
    "keys": { "p256dh": "…", "auth": "…" }
  }
  // oppure l'abbonamento direttamente come oggetto di primo livello
}
```

Il token deve appartenere a una sessione ancora aperta; tetto di **3
dispositivi** per corsista, dedupe per `endpoint` (riregistrarsi aggiorna le
chiavi senza consumare posti). Errori: `400 abbonamento_non_valido`,
`400 troppi_dispositivi`.

### GET /api/v1/attend/push/chiave

Pubblica: ritorna `{ "ok": true, "publicKey": "…" }` (chiave VAPID da
passare a `pushManager.subscribe`) oppure `503 {"error":"push_non_configurato"}`
se le chiavi non sono impostate.

## Notifiche push (Web Push)

Lo scanner che gira ogni minuto, quando apre un checkpoint o avvia la
sessione, spinta una notifica a tutti i dispositivi registrati dei corsisti
della sessione (fire-and-forget: un errore di push non blocca lo scanner).
Gli abbonamenti morti (404/410 dal push service) vengono rimossi
automaticamente al primo tentativo fallito.

Chiavi VAPID: `V6_ATTEND_VAPID_PUBLIC_KEY` e `V6_ATTEND_VAPID_PRIVATE_KEY`
(generate con `web-push generate-vapid-keys`); se assenti, fallback sulle
chiavi della chat `V6CHAT_VAPID_PUBLIC_KEY`/`V6CHAT_VAPID_PRIVATE_KEY`.
Facoltativo `V6_ATTEND_VAPID_SUBJECT` (es. `mailto:info@v6impresa.it`).
Senza chiavi la rotta `/push/chiave` risponde 503 e le spinte vengono
saltate: il servizio resta pienamente funzionante.

## Webhook verso la piattaforma

| Evento | Quando | Payload extra |
|---|---|---|
| `sessione.creata` | creazione | `checkpointCount`, `corsisti` |
| `checkpoint.mancato` | checkpoint scaduto senza evidenza | `checkpoint`, `corsisti[]` |
| `verifica.esito` | evidenza con sfida numero o sfida scaduta senza risposta | `tipo` (`evidenza`/`sfida_scaduta`), `checkpoint`, `numeroOk`, `motivo`, `latenzaMs` (o `senzaRisposta`) |
| `sessione.chiusa` | chiusura (API o scanner) | `esiti[]` |

## Test

## Verifica identità (Fase 2): cosa garantisce

| Meccanismo | Garanzia |
|---|---|
| Passkey WebAuthn con `userVerification: required` | chi risponde possiede il telefono del corsista ed è stato sbloccato con biometria o PIN; token intransferibile |
| Sfide single-use + contatore firma | niente replay; rilevamento cloni della credenziale |
| Liveness multi-frame | niente singola foto pre-scatto: servono più scatti distinti nel breve volto di finestra, firmati insieme all'asserzione |
| `origin` configurata | le sfide valgono solo per il dominio della PWA |

La biometria (Face ID / impronta) **non lascia mai il telefono**: il server
verifica solo la firma della chiave privata della passkey (Nessun dato
biometrico trattato, vedi DPIA).

## Dati in arrivo dalla piattaforma (Fase 3)

Due profili di integrazione coprono tutti i clienti:

### Profilo A — piattaforme con API (es. Formanext)

Creazione sessioni via `POST /sessioni` come sopra, con **idempotenza** per
il retry sicuro: header `Idempotency-Key` (max 128 caratteri, consigliato
l'identificativo d'ordine/iscrizione del LMS).

- stessa chiave + stesso corpo → replay della **stessa risposta** (200),
  token corsista identici, mai rigenerati;
- stessa chiave + corpo diverso → `409 chiave_idempotenza_riusata`;
- stessa chiave da un'altra piattaforma → `409` (le chiavi non si condividono);
- senza header → creazione normale (201), comportamento legacy invariato.

Le chiavi sono persistite cifrate (30 giorni di TTL, max 1000 voci): il retry
dopo un deploy non duplica la sessione.

### Profilo B — enti senza API (es. corso su Meet/Zoom)

#### POST /api/v1/attend/import/ics

Corpo `{ ics, corsoOverride?, tolleranzaMin?, checkpointCount?,
sogliaPercentuale?, verificaIdentita?, firmeCorsisti?, webhookUrl? }`: il file `.ics`
dell'invito calendario (Meet/Zoom/Outlook/Google) diventa una sessione per
evento con orario. Parser interno: unfold RFC 5545, `DTSTART`/`DTEND` UTC
(`Z`), locali (`TZID`, DST gestito via `Intl`) e floating; partecipanti
da `ATTENDEE` (nome dal `CN`, altrimenti localpart email) mentre l'`ORGANIZER`
è il **docente** (firmatario del registro, fuori dai corsisti).

`201` → `{ ok, create: [{ uid, sessione, tokens, docenteToken }], scarti: [{ uid, motivo }]}`:
gli eventi passati o senza orario (giornate intere) sono scartati con motivo,
mai falliti in blocco. Ogni import lascia in catena una voce `importazione`
con l'hash SHA-256 del file: l'ente mostra all'organo di vigilanza che le
sessioni nascono esattamente dall'invito originale.

#### POST /api/v1/attend/sessioni/:id/presenze-video?sogliaVideoPercentuale=70

Corpo: CSV esportato da Meet/Zoom/Teams (colonne email + durata, oppure
entrata/uscita; separatore `,` o `;`). Il server produce il **report di
riconciliazione** tra video e checkpoint V6:

```json
{
  "ok": true,
  "righe": [{
    "corsistaId": "...", "nome": "Antonio Esposito",
    "email": "antonio@corsista.it",
    "esitoV6": "presente", "continuita": 100,
    "videoMinuti": 225, "videoPercentuale": 94, "videoOk": true,
    "coerenza": "confermata"
  }],
  "riepilogo": { "confermata": 1, "soloCheckpoint": 0, "soloVideo": 0, "nessuna": 0, "videoSenzaCorsista": 1 },
  "videoSenzaCorsista": [{ "email": "estraneo@fuori.it", "minuti": 240 }],
  "nonAbbinate": [{ "nome": "Franca (telefono)", "minuti": 40 }]
}
```

Coerenza per corsista: `confermata` (presente per entrambe le fonti),
`solo_checkpoint`, `solo_video`, `nessuna`, `corso_in_corso` (sessione non
ancora chiusa). Il video da solo non prova l'identità (uno schermo condiviso
vale come presenza): i checkpoint V6 fanno da prova attiva, il report mostra
dove le due fonti concordano e dove divergono. Righe senza email (accessi via
telefono) finiscono in `nonAbbinate`, presenze fuori roster in
`videoSenzaCorsista`. Anche qui la catena registra una voce `importazione`
con hash del CSV.

## Attend as a service: registrazione self-service

Le aziende si registrano da sole, senza attivazione manuale, dalla landing
`/attend-registrazione` (presentazione del servizio + form); il form chiama:

```
POST /api/v1/attend/registrazione   { azienda, email }
```

`201` → chiave API (`v6at_...`) e webhook secret (`v6wh_...`) **mostrate
una sola volta** (sul server resta solo l'hash). Piano iniziale `pilota`,
profilo `entrambi`. Dalla dashboard `/dashboard-attend` (accesso con la
chiave API) l'azienda gestisce tutto:

- **profilo di lavoro**: `api` (LMS con idempotenza), `meet` (ICS + CSV
  presenze video) o `entrambi`; i canali non attivi rispondono
  `403 profilo_non_attivo`;
- **webhook**: URL https di callback per gli eventi firmati; la sezione
  **consegne** mostra ogni tentativo (evento, esito, motivo) e permette di
  **ritentare** una consegna fallita (`POST /dashboard/consegne/ritenta`
  con `{ sessioneId, evento }`): nessun evento va più perso in silenzio;
- **rotazione chiave**: `POST /dashboard/chiave/rota` consegna una nuova
  chiave `v6at_` mostrata una sola volta e invalida subito la precedente;
- **foto**: `POST /dashboard/foto/elimina` (con `{ sessioneId }` opzionale)
  cancella subito le prove fotografiche cifrate; senza richiesta lo scanner
  applica la retention automatica (90 giorni dalla chiusura, vedi DPIA);
- **quota**: sessioni del mese con barra di consumo e data di reset;
- **piano**: downgrade immediato; l'upgrade risponde `402
  upgrade_da_gestore` (checkout/pagamento lato gestore).

I piani limitano quote, corsisti per sessione e verifica identità:
`402 quota_esaurita`, `403 corsisti_oltre_piano`,
`403 verifica_identita_non_inclusa`.

#### Listino (default, modificabile a runtime dal gestore)

| Piano | Prezzo | Sessioni/mese | Corsisti max | Verifica identità | Sfida numero | Registro audit-ready |
|---|---|---|---|---|---|---|
| **Pilota** | **0 €** | 2 | 5 | — | policy libera | sì (marca TSA best-effort) |
| **Starter** | **39 €/mese** | 20 | 30 | — | policy libera | sì |
| **Business** | **129 €/mese** | 100 | 100 | ✅ (passkey + liveness) | policy libera | sì |
| **Enterprise** | **da 499 €/mese** | illimitate | illimitati | ✅ | policy libera | sì + DPIA per-tenant, SLA, whitelabel |

Il prezzo è un **default**: il gestore lo cambia dalle impostazioni della
dashboard amministrativa (`POST /admin/impostazioni`, campo `prezzoMese`) e
la modifica vale subito per tutti, senza riavvio. Il checkout Stripe usa i
price ID `STRIPE_PRICE_STARTER|BUSINESS|ENTERPRISE`; senza `STRIPE_SECRET_KEY`
il cambio piano resta manuale dall'admin.

Il canale NON si sceglie alla registrazione: si sceglie (e si cambia) dopo,
dalla dashboard azienda. La registrazione e' generica e vale per entrambi
i profili.

### Dashboard del gestore proprietario (/admin-attend)

Il gestore (chi opera V6 Attend) regola il listino a runtime dalle
impostazioni: piani, quote mensili, corsisti massimi, inclusione verifica
identità — **nessuna env per piani e quote, nessun riavvio**. Vede le
aziende registrate con quota e profilo, ne cambia il piano e può revocare
(la chiave revocata smette subito di autenticare). Le modifiche valgono
subito per tutti i partner.

I partner legacy dell'env `V6_ATTEND_PARTNERS` restano validi: piano
`enterprise` implicito, nessuna limitazione di profilo.

Ogni azione sensibile finisce nell'**audit log a catena di hash**
(`GET /api/v1/attend/admin/audit`: registrazioni, cambi piano, revoche,
rotazioni di chiave, webhook salvati, listino aggiornato) con verifica
di integrità inclusa.

## Hardening e osservabilità

- **Rate limit** a finestra scorrevole per IP: endpoint corsista
  (default 300 richieste/min, `V6_ATTEND_RATE_CORSISTA`) e area gestore
  (default 30/min, `V6_ATTEND_RATE_ADMIN`); oltre il tetto → `429
  troppe_richieste` con header `Retry-After`. La registrazione ha tetti
  dedicati propri (3/h per email, 5/h per IP).
- **Log strutturati**: gli eventi del servizio (registrazione, checkout,
  esiti webhook, retention) escono come righe JSON con `ts`, `evento` e
  dettagli; ogni risposta API porta `X-Request-Id` per il supporto.
- **Healthz profondo**: `GET /healthz` riporta disco scrivibile, partner
  registrati, sessioni attive, retention foto, billing configurato,
  uptime e versione (`V6_ATTEND_VERSIONE`).

## Configurazione del servizio

| Env | Significato |
|---|---|
| `PORT` | porta HTTP (default 8790) |
| `V6_ATTEND_PARTNERS` | `"id:v6at_...:v6wh_...[,altro...]"` |
| `V6_ATTEND_ORIGIN` | una o piu' origini separate da virgola da cui la PWA puo' firmare (es. `https://v6-document-api.onrender.com,https://www.v6impresa.it`): la prima e' quella canonica |
| `V6_ATTEND_TORNA_URL` | base delle pagine a cui l'azienda torna dopo il pagamento (es. `https://www.v6impresa.it` → ritorno su `/attend-gestione`); senza, fallback sull'origine canonica |
| `V6_ATTEND_RATE_CORSISTA` | richieste al minuto per IP sugli endpoint corsista (default 300, 0 = disattivato) |
| `V6_ATTEND_RATE_ADMIN` | richieste al minuto per IP sull'area del gestore (default 30, 0 = disattivato) |
| `V6_ATTEND_FOTO_RETENTION_GIORNI` | giorni di conservazione delle foto dopo la chiusura della sessione (default 90, 0 = retention disattivata) |
| `V6_ATTEND_VERSIONE` | versione riportata da `/healthz` (facoltativa) |
| `V6_ATTEND_WEBHOOK_LOOPBACK` | `1` solo nei test: webhook http su 127.0.0.1 |
| `V6_ATTEND_VAPID_PUBLIC_KEY` / `V6_ATTEND_VAPID_PRIVATE_KEY` | chiavi VAPID per le notifiche Web Push ai corsisti (fallback: `V6CHAT_VAPID_*`) |
| `V6_ATTEND_VAPID_SUBJECT` | contatto `mailto:` dichiarato al push service (facoltativo) |
| `V6_ATTEND_ADMIN_KEY` | chiave del gestore proprietario (dashboard admin, listino e partner) |
| `V6_DATA_DIR` | directory dati persistente (disco Render) |
| `APP_TOKEN_SECRET` | sorgente della chiave di cifratura dati |
| `CORS_ORIGINS` | origini ammesse per la PWA corsista |
| `STRIPE_SECRET_KEY` | chiave del checkout: senza, il billing resta spento (503) |
| `STRIPE_PRICE_STARTER` / `STRIPE_PRICE_BUSINESS` / `STRIPE_PRICE_ENTERPRISE` | price ID Stripe dei piani vendibili online |
| `STRIPE_WEBHOOK_SECRET` | segreto della firma del webhook Stripe |

## Billing: upgrade self-service (Stripe)

L'azienda passa a un piano superiore dalla sua dashboard senza toccare il
gestore:

- `POST /api/v1/attend/dashboard/checkout` — corpo `{ piano }` (solo upgrade):
  apre una sessione Stripe Checkout in abbonamento e ritorna `{ url }`; senza
  Stripe configurato risponde 503, se Stripe fallisce 502;
- `POST /api/v1/attend/webhook/stripe` — webhook firmato
  (`Stripe-Signature: t=...,v1=...`, replay respinto): `checkout.session.completed`
  attiva il piano, `customer.subscription.deleted` riporta l'azienda sul pilota.

Il downgrade resta gratuito dalla dashboard (`/dashboard/piano`). Il modulo
billing è sottile apposta: quando i pagamenti passeranno tramite Odoo si
sostituisce il connettore, le rotte restano le stesse.

## Test

```bash
node tests/e2e-attend.js
```

Avvia il servizio su porta di test con webhook loopback, esegue un ciclo
completo (creazione → attivazione → evidenze presenti/in ritardo/mancanti →
allarmi webhook → chiusura → resoconto → verifica catena → attestato) e
verifica anche l'isolamento tra piattaforme.

```bash
node tests/e2e-attend-ingress.js
```

E2E dedicato alla Fase 3: idempotenza API (replay, 409), import ICS con fusi
CEST/CET e scarti motivati, riconciliazione presenze video (404 cross-
piattaforma, percentuali, fuori roster, righe non abbinate), voci
`importazione` in catena verificabile.

```bash
node tests/e2e-attend-saas.js
```

E2E dedicato ad Attend as a service: registrazione self-service (chiavi
una sola volta), dashboard azienda (profilo API/Meet/entrambi, webhook,
piano con upgrade bloccato), quote per piano (402), limiti corsisti e
verifica identità (403), dashboard del gestore (listino a runtime senza
env, cambio piano, revoca), integrità dei partner legacy dell'env.

```bash
node tests/conformita-formanext-attend.js
```

Conformità dal punto di vista di una piattaforma esterna con LMS proprio
(es. Formanext): usa SOLO le API documentate — landing, self-registrazione,
scelta profilo, idempotenza, webhook ricevuti con firma HMAC verificata,
presenze video, chiusura con esiti firmati, attestato PDF, quota pilota.

```bash
node tests/carico-attend.js [N]
```

Carico con N aziende (default 30) enterprise in parallelo + 4 pilota:
cicli completi (sessioni API, ICS, presenze, chiusure, resoconti) e verifica
che ogni webhook arrivi ESATTAMENTE una volta, senza duplicati né perdite,
con firme valide; riporta latenze per tipo di chiamata.

```bash
node tests/scenario-umana-formanext.js
```

Scenario realistico con due aziende reali in parallelo: Umana (ente
Meet/Zoom) importa un ICS con 1 corso su Meet + 2 su Zoom da 15 partecipanti,
carica i report presenze video e chiude il corso Meet; Formanext (LMS)
crea 10 corsi via API con media 12 alunni e chiavi di idempotenza, chiude
i 5 finiti. Il gestore assegna il piano business a entrambe; verifica di
webhook esatti (13 creata, 6 chiusa), firme per azienda, isolamento, quote.

```bash
node tests/registro-firme.js
```

Registro dei corsi: l'ORGANIZER dell'ICS diventa il docente (token `v6atd_`,
fuori dai corsisti); il docente firma i 5 momenti in ordine (salti, duplicati
e momenti inventati rifiutati), i corsisti firmano entrata/uscita (con
`firmeCorsisti: false` la firma è rifiutata 403 e il docente firma comunque);
ogni firma è voce `firma_registro` in catena, il PDF del registro ha le
firme e la `catenaHead` (32 verifiche).

```bash
node tests/carico-registro.js
```

Carico del registro con firme simultanee: 6 aule da 50 corsisti + aula di
stress, 930 firme HTTP reali in ~2 s. Onde simultanee: i 5 momenti del
docente sparati insieme (i vincitori formano sempre un prefisso della
sequenza, mai buchi), 50 entrate corsista nello stesso istante, doppii
invii + uscite insieme (una sola firma per momento per corsista), doppio
click esatto (1 x 200 + 1 x 409), uscite senza entrata respinte; conteggi
esatti, catena integra, 7 PDF registro validi, latenze riportate
(p95 firma ~100 ms).

```bash
node tests/attestati-pdf.js
```

Filiera completa degli attestati PDF: due aziende (Umana via ICS con 3
corsi da 16 corsisti, Formanext via API con 10 corsi da chiudere), tutte
le 13 sessioni chiuse e OGNI attestato scaricato e validato (168/168:
200, application/pdf, intestazione %PDF, trailer %%EOF, nome file con
sessione e corsista); determinismo del doppio scarico (byte identici) e
PDF distinti tra loro; negativi: chiave valida di un'altra azienda → 404
sessione_non_trovata, chiave inventata → 401, corsista inesistente → 404,
sessione ancora aperta → 409.
