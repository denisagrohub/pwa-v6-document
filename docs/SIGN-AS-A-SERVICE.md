# Sign-as-a-Service — firma documenti come servizio

Contratto implementato dal server (`server/app-saas.js` + routing in `server/server.js`).
L'azienda si registra una volta (canonica `https://www.v6impresa.it/sign-landing`,
fallback `/partner.html` sull'API) e poi **sceglie come lavorare**:
via **dashboard aziendale** (invio diretto dal menu "Invia documento", senza
integrare nulla) oppure via **API** — le piattaforme terze (LMS/HR/gestionali come
Formanext) aprono **envelope di firma**: un PDF + l'elenco dei firmatari. I due
canali condividono la quota del piano e si possono usare insieme. Il motore riusa
il flusso di inviti interno di V6 Sign (token firmati, verifica identità SPID/CIE
opzionale, assemblaggio finale con certificato a catena di hash) e avvisa la
piattaforma con **webhook firmati HMAC-SHA256**.

## Configurazione (Render → Environment)

| Variabile | Significato |
| --- | --- |
| `V6_SAS_PARTNERS` | `partnerId:apiKey:webhookSecret[,altro...]` — le chiavi API (`v6sk_…`) sono conservate solo come hash; il webhook secret (`v6wh_…`) serve per firmare le notifiche |
| `APP_TOKEN_SECRET` | già presente: motore degli inviti interni |
| `STRIPE_SECRET_KEY` | chiave segreta Stripe per il checkout degli abbonamenti partner (senza chiave il checkout risponde `503` e il cambio piano resta manuale dall'admin) |
| `STRIPE_PRICE_STARTER` / `STRIPE_PRICE_BUSINESS` / `STRIPE_PRICE_ENTERPRISE` | price ID Stripe (`price_…`) dei tre canoni; senza il price del piano richiesto il checkout risponde `400` |
| `STRIPE_WEBHOOK_SECRET` | secret per verificare la firma `t=…,v1=…` degli eventi Stripe sul corpo raw; senza secret l'endpoint webhook risponde `503` |
| `STRIPE_TOLLERANZA_MS` | opzionale (default 300000): tolleranza sul timestamp dell'evento Stripe anti-replay |

Se `V6_SAS_PARTNERS` manca, le API SaaS rispondono 503 (spente, il resto del server è invariato).

## Accesso aziende — My V6 Sign (`/myv6sign`)

L'azienda entra nella propria dashboard da una pagina dedicata, con l'aspetto
enterprise del prodotto e gli stessi metodi di accesso del lucchetto:

- **Codice aziendale** (metodo storico) oppure **codice monouso via email**
  (`APP_LOGIN_EMAIL`): dopo l'accesso il token è salvato nel dispositivo e il
  redirect porta direttamente alla dashboard KPI (`/?apri=gestione`).
- Se la sessione è già attiva sul dispositivo, la pagina offre il pulsante
  "Apri la dashboard aziendale" e l'uscita dal dispositivo.
- Dalla pagina si raggiungono anche l'app completa (`/`) e la registrazione
  Sign-as-a-Service per piattaforme terze (`/sign-landing` su
  `www.v6impresa.it`, fallback `/partner.html` sull'API).

## Autenticazione

```
Authorization: Bearer v6sk_xxx
```

Confronto a tempo costante sull'hash; la chiave in chiaro non è mai persistita.

### Registrazione self-service

La pagina pubblica di registrazione — canonica
**`https://www.v6impresa.it/sign-landing`** (file statico
`public/sign/partner/index.html` su V6 Impresa, come per tutte le landing V6),
fallback **`/partner.html`** sull'API — permette a un'azienda di registrarsi senza
intermediazione. La registrazione è **generica**: non si sceglie ora COME usare
V6 Sign, si sceglie dopo — e si può cambiare quando vuoi:

1. `POST /api/saas/v1/registrazione` con `{ azienda, email, callbackUrl? }` (endpoint pubblico).
2. Il server attiva subito il partner sul piano **gratuita** ma **senza chiavi**:
   la risposta contiene `chiavi: "da_attivare"`, nessuna credenziale. La
   registrazione vende l'account, non le chiavi.
3. Le chiavi le attiva il titolare quando vuole, dalla **dashboard aziendale**
   (`/myv6sign` → sezione *Le mie API* → pulsante "🔓 Attiva le API"): il
   server genera `apiKey` (`v6sk_…`) e `webhookSecret` (`v6wh_…`) sulla
   registrazione esistente (stesso `partnerId`, nessun doppione) e le mostra
   **in chiaro una sola volta**, lì. Sul server resta solo l'hash della chiave.
   Canali (modificabili sempre): **dashboard aziendale** (invio diretto dal
   menu "Invia documento", accesso con codice via email) oppure **API**
   (aprire envelope con una POST, documentazione a fronte). I due canali
   condividono la stessa quota del piano.
4. Anti-abuso: max 3 richieste per email e 5 per IP all'ora; `partnerId` slug
   derivato dalla ragione sociale (suffisso casuale in caso di collisione).
5. Persistenza best-effort su `/tmp/v6-saas-partner.json` (stesso approccio dei
   modelli: un riavvio può ripristinare dal file se `/tmp` sopravvive). I partner
   configurati via `V6_SAS_PARTNERS` hanno sempre la precedenza e non sono
   sovrascrivibili né revocabili dalla pagina.
6. L'azienda vede i partner registrati nella Gestione V6 Sign (Dashboard →
   "Partner API") con chiave mascherata (`v6sk_xxxxxxxx…`) e può **revocare**
   l'accesso: `DELETE /api/app/gestione/partners/:partnerId`.

Lo stesso flusso vale per **V6 Attend** (`/attend-registrazione` → dashboard
azienda → scelta profilo API LMS o Meet/Zoom): registrazione unica, canale
scelto dopo, in ogni momento cambiabile.


## API

### POST `/api/saas/v1/envelopes` — apre una envelope

```json
{
  "name": "Contratto Corso Sicurezza.pdf",
  "pdfBase64": "<PDF AcroForm in base64, max 15 MB>",
  "signers": [
    { "email": "antonio@esempio.it" },
    { "email": "maria@esempio.it" }
  ],
  "days": 15,
  "callbackUrl": "https://lms.formanext.it/hook/v6sign",
  "idempotencyKey": "corso-sicurezza-2026-42"
}
```

| Campo | Vincoli |
| --- | --- |
| `name` | obbligatorio, max 120 caratteri |
| `pdfBase64` | obbligatorio, `%PDF-`, max 15 MB |
| `signers` | 1–10 email valide, senza duplicati |
| `days` | 1–30 (default 30) |
| `callbackUrl` | opzionale, https, max 500 caratteri |
| `idempotencyKey` | opzionale, max 128: stessa chiave → stessa envelope (nessun duplicato) |

Risposta `200`:

```json
{
  "ok": true,
  "envelope": {
    "id": "993dabd14701bb5d",
    "partnerId": "formanext",
    "name": "Contratto Corso Sicurezza.pdf",
    "docSha256": "<sha256 del PDF>",
    "status": "in_firma",
    "createdAt": 1765430000000,
    "expiresAt": 1766639600000,
    "callbackUrl": "https://lms.formanext.it/hook/v6sign",
    "signers": [
      { "email": "antonio@esempio.it", "status": "inviato", "signedAt": null, "url": "" }
    ]
  },
  "signers": [
    { "email": "antonio@esempio.it", "url": "https://www.v6impresa.it/sign/#invito=<token>" }
  ]
}
```

La piattaforma consegna ogni `url` al suo utente (link, QR, iframe): il firmatario
apre la V6 Sign esistente — firma grafometrica, identità opzionale, nessun account.
Errori: `400` validazione, `401` chiave, `409` limite (200 envelope attive per partner), `503` non configurato.

### GET `/api/saas/v1/envelopes/:id` — rilegge lo stato

Risposta: `{ ok, envelope }` con `status` (`in_firma` | `completa`) e i firmatari
con `status` (`inviato` | `firmato`) e `signedAt`. `404` se l'id non esiste o
appartiene a un altro partner.

## Webhook (se `callbackUrl` e webhook secret sono configurati)

POST verso la piattaforma con header:

```
X-V6-Signature: t=<ms>,v1=<hmac_sha256(segreto, "<t>.<corpo>")>
```

Verifica lato piattaforma (schema Stripe): rigettare se |now − t| > 5 minuti
(replay) o se l'HMAC non corrisponde.

Eventi:
- `envelope.aggiornata` — a ogni firma apposta (snapshot envelope)
- `envelope.completa` — tutte le firme apposte e documento finale assemblato
- `deposito.creato` — nuovo deposito certificato (payload: `depositoId`, `cid`, `sha256`, `nome`, `depositatoAt`)

Payload:

```json
{
  "event": "envelope.completa",
  "envelopeId": "993dabd14701bb5d",
  "docSha256": "<sha256>",
  "name": "Contratto Corso Sicurezza.pdf",
  "status": "completa",
  "signers": [
    { "email": "antonio@esempio.it", "status": "firmato", "signedAt": 1765430500000 }
  ],
  "timestamp": "2026-12-11T22:45:00.000Z"
}
```

Gli invii hanno timeout 10 s e una coda di retry con backoff: in caso di mancato
ricevimento il server ritenta dopo 1 minuto, 5 minuti e 30 minuti; dopo il terzo
fallimento la notifica è abbandonata (con log) e la piattaforma può comunque
rileggere lo stato con GET. Gli scarti non ritentabili (URL malformato, protocollo
non https) non consumano i retry. Per ogni coppia envelope+evento vale l'ultimo
stato: un aggiornamento più recente sostituisce quello ancora in coda. Nessuna PII
oltre alle email firmatarie già note alla piattaforma.

## Depositi certificati (data certa)

L'azienda carica un documento (tipicamente già firmato a penna, una scansione o
un file) e V6 Sign ne attesta **esistenza, integrità e data certa**: il
documento con quel contenuto esisteva in quella data presso V6 Sign e ogni
modifica successiva è rilevabile ricalcolando l'hash. **NON attesta
l'autenticità delle firme a penna eventualmente presenti sul documento**: il
certificato lo dichiara esplicitamente — non c'è via per certificare a posteriori
firme apposte fuori dal sistema.

Il documento originale **non viene modificato in alcun modo**: è la condizione
perché l'impronta SHA-256 sia verificabile. La marca temporale vive nel
certificato di deposito (PDF separato scaricabile), non sul documento.

Ogni deposito ha:

- **impronta SHA-256** del contenuto esatto;
- **cid** `V6D-YYYYMMDD-XXXX` (data UTC di deposito);
- **catena di hash**: ogni ingresso richiama il precedente
  (`entry = sha256(prev | cid | sha256)`), quindi la sequenza dei depositi è
  a sua volta a prova di alterazione;
- **marca temporale RFC 3161** (TSA con `V6_TSA_URL`, best-effort: se il gestore
  TSA non risponde il deposito resta valido con catena e data del registro e il
  certificato lo indica).

Il certificato PDF riporta impronta, data certa, catena, istruzioni di verifica
(`openssl ts -verify`) e la nota giuridica sui limiti dell'attestazione.

Limiti: 10 MB per documento, 200 depositi per tenant, 2000 totali (tetto
circolare). Nessun consumo di quota envelope.

### API SaaS (chiave `v6sk_`)

- `POST /api/saas/v1/depositi` — corpo `{ nome, pdfBase64 }` → `{ ok, deposito, certificato }`
  (certificato in base64); webhook `deposito.creato` verso la piattaforma.
- `GET /api/saas/v1/depositi` — elenco dei depositi del partner.
- `GET /api/saas/v1/depositi/:id` — dettaglio di un deposito.
- `GET /api/saas/v1/depositi/:id/documento` — documento originale (inline).
- `GET /api/saas/v1/depositi/:id/certificato` — certificato PDF (inline).

Un deposito di un altro partner risponde `404`.

### Dashboard (token login, `/dashboard`)

- `GET /api/app/gestione/depositi` — `{ miei, registro }`: l'azienda vede i
  propri depositi, il gestore il registro completo (con azienda).
- `POST /api/app/gestione/depositi` — corpo `{ nome, pdfBase64 }` (anche qui
  risposta con certificato base64).
- `GET /api/app/gestione/depositi/:id/(documento|certificato)` — download.

Sezione **📜 Depositi certificati** nella dashboard, sia per l'azienda sia per
il gestore.

## Sicurezza e limiti

- Chiavi API conservate solo come hash SHA-256; confronto `timingSafeEqual`.
- Webhook firmati HMAC-SHA256 con anti-replay a 5 minuti.
- Gli inviti interni portano `signers: N`: l'assemblaggio finale e il certificato
  a catena di hash del server partono solo quando tutti hanno firmato.
- Persistenza durabile: registro partner, modelli, inviti, envelope e archivio dei
  documenti firmati sopravvivono al riavvio (scritture atomiche su disco, directory
  configurabile con `V6_DATA_DIR`; su Render impostarlo sul mount del disco
  persistente, es. `/var/data`). Alla migrazione i dati scritti prima nel vecchio
  `/tmp` vengono letti come fallback e poi risalvati nel percorso nuovo.
- Envelope in RAM volatile come gli inviti (su Render free un riavvio le svuota:
  la piattaforma rilegge con GET e riapre se serve — l'idempotenza evita duplicati).
- Identità SPID/CIE: in v0 l'invito SaaS non richiede la verifica d'identità;
  l'estensione `requireIdentity` per envelope è prevista (campo `requireIdentity: true`).

## Modello commerciale

| Piano | Prezzo indicativo | Included |
| --- | --- | --- |
| **Gratuito** | 0 € | 2 envelope/settimana (finestra mobile di 7 giorni), 1 firmatario per envelope, webhook incluso — attivazione self-service, è il piano di default |
| **Starter** | 29 €/mese | 20 envelope/mese, 1 firmatario per envelope, webhook standard |
| **Business** | 99 €/mese | 100 envelope/mese, fino a 10 firmatari, webhook, supporto prioritario |
| **Enterprise** | da 499 €/mese | envelope illimitate, brand whitelabel, verifica identità SPID/CIE, SLA, DPIA per-tenant, onboarding dedicato |
| **Pay-per-use** | 1,50 €/envelope | per piattaforme con volumi irregolari (senza canone) |

Extra vendibili: firma qualificata / timestamp eIDAS (premium per documento),
verifica d'identità biometrica dei firmatari (vedi `docs/FASE2-IDENTITA.md`),
revisione professionale dei modelli (sezione sotto), archiviazione a lungo
termine con evidenze firmate.

## Revisione professionale (add-on avvocato/commercialista)

Prima che un modello PDF sia mandato in firma, un professionista partner
(avvocato o commercialista, scelto in base alla tipologia di documento) lo
revisiona e lascia un parere. Il modello nasce **bozza** e diventa
**approvato** solo dopo il parere: fino ad allora non è considerato pronto
per l'uso. Ogni nuovo salvataggio del PDF resetta il modello a bozza: cambia
il byte, il parere precedente non vale più.

Il parere è tracciato nel meta del modello e persiste nell'indice:

| Campo | Contenuto |
| --- | --- |
| `ruolo` | `avvocato` o `commercialista` |
| `nome` | nome e cognome del professionista (max 80) |
| `note` | note del parere (max 300) |
| `esito` | `approvato` o `modifiche` |
| `il` | data del parere (dal server) |

Endpoint (autenticazione Gestione, Bearer `v6-app`):

```http
POST /api/app/gestione/modelli/:id/revisione
{ "esito": "approvato", "ruolo": "avvocato", "nome": "Carla Neri", "note": "Conforme" }
```

`esito: 'modifiche'` riporta il modello in bozza mantenendo il parere visibile.
Ruolo o nome mancanti/invalidi → `400`.

**Flusso v1 (implementato):** Sign spinge il modello al professionista partner
con notifica email e portale professionista a token.

1. L'azienda registra i professionisti in Gestione (⚙️ Professionisti partner:
   nome, ruolo, email, categorie documento — max 50).
2. Da Libreria modelli l'azienda invia il modello in revisione: nasce una
   richiesta con token monouso (48 hex, conservato solo come hash sha256,
   scadenza 14 giorni); un nuovo push sullo stesso modello sostituisce le
   richieste in attesa precedenti (stato `sostituita`). L'azienda riceve il
   link `/revisione.html?token=…` e il professionista riceve l'email con lo
   stesso link (best-effort via SMTP/Brevo: senza SMTP configurato la spinta
   va comunque a buon fine con `emailInviata: false`).
3. Il professionista apre il portale, vede il PDF e lascia il parere: il
   parere chiude la richiesta (monouso) e viene registrato nel meta del
   modello con ruolo, nome ed esito — la stessa tracciabilità della revisione
   manuale. Token falso, scaduto o già usato → `410`.

Endpoint:

| Endpoint | Accesso | Funzione |
| --- | --- | --- |
| `GET/POST /api/app/gestione/professionisti` | Bearer `v6-app` | lista e upsert professionista |
| `DELETE /api/app/gestione/professionisti/:id` | Bearer `v6-app` | rimozione (le richieste restano tracciate) |
| `GET /api/app/gestione/revisioni` | Bearer `v6-app` | registro richieste (ultime, senza token) |
| `POST /api/app/gestione/modelli/:id/revisione-richiesta` | Bearer `v6-app` | spinta: `{professionistaId}` → richiesta + link portale + email |
| `POST /api/revisione-esterna/leggi` | pubblico (token) | il portale legge modello + PDF da compilare |
| `POST /api/revisione-esterna/parere` | pubblico (token) | il professionista registra il parere (monouso) |

La revisione manuale dall'azienda (endpoint `…/revisione` qui sopra) resta
disponibile come fallback: scrive lo stesso meta, quindi i due percorsi sono
compatibili.

**Pricing:** incluso nel canone Enterprise aziendale (è l'add-on che
giustifica il salto di piano); per il SaaS a consumo, a prezzo per parere
(vedi tabella prezzi indicativa nella sezione sopra, tipicamente 25-75 € a
documento a seconda della complessità e del professionista) con ricavo
condiviso col professionista partner.

## Roadmap

1. **v0 (questa)** — envelope, link firma, stato, webhook firmati. ✔
2. **v1** — `requireIdentity` per envelope (SPID/CIE), retry webhook con backoff, lista envelope per partner (`GET /api/saas/v1/envelopes`). ✔ (retry e webhook firmati con backoff già attivi)
3. **v2** — brand whitelabel per partner (logo e dominio nella pagina di firma), rate limit per partner, dashboard partner in lettura, portale partner self-service con checkout Stripe (v0 già attiva: `POST /api/app/gestione/partners/:id/checkout` apre una Checkout Session `mode=subscription` e l'evento `checkout.session.completed` aggiorna il piano via webhook firmato; senza `STRIPE_*` configurate tutto si degrada a cambio piano manuale dall'admin).

### Quota piani (implementata server-side)

La quota è applicata in `POST /api/saas/v1/envelopes` **dopo** l'idempotenza
(i retry con la stessa `idempotencyKey` non consumano quota):

| Piano | Quota envelope | Firmatari max |
| --- | --- | --- |
| `gratuita` | 2 / settimana (finestra mobile 7 giorni) | 1 |
| `starter` | 20 / mese (finestra mobile 30 giorni) | 1 |
| `business` | 100 / mese | 10 |
| `enterprise` | illimitate | 10 |

Quota esaurita → `429` con messaggio esplicito; troppo firmatari per il piano → `403`.
Il partner `gratuita` è il default dell'attivazione self-service; il cambio piano
è manuale dall'admin (Gestione → Partner API → selettore piano) fino alla
fatturazione automatica. Le envelope contano dal momento di creazione (anche
scadute, finché restano in RAM).
