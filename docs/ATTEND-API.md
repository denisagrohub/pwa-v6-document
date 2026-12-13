# V6 Attend — API (MVP)

Servizio standalone di verifica presenza ai corsi: le piattaforme terze (LMS,
HR, gestionali) aprono sessioni via API REST con chiave `v6at_`, i corsisti
rispondono ai checkpoint casuali dalla PWA `attend.html`, gli esiti sono
firmati HMAC e le evidenze vivono in una catena di hash verificabile.

Base URL del servizio dedicato (Render): `https://<servizio-attend>/`.

Autenticazione piattaforma: `Authorization: Bearer v6at_...` (env
`V6_ATTEND_PARTNERS = "id:chiave:webhookSecret[,...]"`; la chiave vive solo
come hash). Autenticazione corsista: token monouso `v6atc_...` restituito una
sola volta alla creazione della sessione (il server conserva solo l'hash).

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
  "checkpointCount": 3,
  "tolleranzaMin": 5,
  "sogliaPercentuale": 70,
  "webhookUrl": "https://lms.esempio.it/hooks/attend"
}
```

`201` → `{ ok, sessione, tokens }` dove `tokens[i].token` è il codice
corsista `v6atc_...` (mai più leggibile: conservarlo lato piattaforma).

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
`webauthn.create`, `origin` uguale a `V6_ATTEND_ORIGIN`, flag UP+UV
(biometria o PIN richiesti), chiave pubblica COSE ES256. La registrazione
entra nella catena di hash (voce `credenziale`). Il token non trasferibile:
rispondere da un altro dispositivo richiede un'altra passkey → vietato
(una credenziale per corsista).

### POST /api/v1/attend/corsista/:token/evidenza

Senza `verificaIdentita`:

```json
{ "checkpoint": 2, "foto": "data:image/jpeg;base64,..." }
```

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

## Webhook verso la piattaforma

| Evento | Quando | Payload extra |
|---|---|---|
| `sessione.creata` | creazione | `checkpointCount`, `corsisti` |
| `checkpoint.mancato` | checkpoint scaduto senza evidenza | `checkpoint`, `corsisti[]` |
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

## Configurazione del servizio

| Env | Significato |
|---|---|
| `PORT` | porta HTTP (default 8790) |
| `V6_ATTEND_PARTNERS` | `"id:v6at_...:v6wh_...[,altro...]"` |
| `V6_ATTEND_ORIGIN` | origine esatta della PWA (es. `https://attend.v6impresa.it`): le sfide WebAuthn valgono solo per questa |
| `V6_ATTEND_WEBHOOK_LOOPBACK` | `1` solo nei test: webhook http su 127.0.0.1 |
| `V6_DATA_DIR` | directory dati persistente (disco Render) |
| `APP_TOKEN_SECRET` | sorgente della chiave di cifratura dati |
| `CORS_ORIGINS` | origini ammesse per la PWA corsista |

## Test

```bash
node tests/e2e-attend.js
```

Avvia il servizio su porta di test con webhook loopback, esegue un ciclo
completo (creazione → attivazione → evidenze presenti/in ritardo/mancanti →
allarmi webhook → chiusura → resoconto → verifica catena → attestato) e
verifica anche l'isolamento tra piattaforme.
