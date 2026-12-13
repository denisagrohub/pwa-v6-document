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
aperto (con finestra di risposta).

### POST /api/v1/attend/corsista/:token/evidenza

```json
{ "checkpoint": 2, "foto": "data:image/jpeg;base64,..." }
```

Foto opzionale (max 800 KB, cifrata su disco, conservata solo l'hash nel
record). Esito immediato:

- entro `tolleranzaMin` → `presente`
- oltre la tolleranza, entro `2 × tolleranzaMin` → `in_ritardo`
- oltre → `410 finestra_chiusa` (checkpoint mancato, allarme alla piattaforma)

## Webhook verso la piattaforma

| Evento | Quando | Payload extra |
|---|---|---|
| `sessione.creata` | creazione | `checkpointCount`, `corsisti` |
| `checkpoint.mancato` | checkpoint scaduto senza evidenza | `checkpoint`, `corsisti[]` |
| `sessione.chiusa` | chiusura (API o scanner) | `esiti[]` |

## Test

```bash
node tests/e2e-attend.js
```

Avvia il servizio su porta di test con webhook loopback, esegue un ciclo
completo (creazione → attivazione → evidenze presenti/in ritardo/mancanti →
allarmi webhook → chiusura → resoconto → verifica catena → attestato) e
verifica anche l'isolamento tra piattaforme.
