# Fase 2 — Verifica dell'identità (SPID/CIE) per gli inviti di firma

Contratto implementato dal server (`server/server.js` + `server/app-invite.js`).
Zero dipendenze: OIDC via `node:http`/`node:https`, id_token verificato con `node:crypto` (RS256 + JWKS).

## Configurazione (Render → Environment)

| Variabile | Significato |
| --- | --- |
| `SPID_OIDC_CLIENT_ID` | client ID del connettore/proxy OIDC |
| `SPID_OIDC_CLIENT_SECRET` | client secret del connettore |
| `SPID_OIDC_REDIRECT_URI` | callback: `https://v6-document-api.onrender.com/api/app/invite/auth/callback` |
| `SPID_OIDC_ISSUER` | base URL del proxy OIDC (authorize/token/JWKS) |
| `SPID_OIDC_JWKS_URI` | opzionale, default `<issuer>/jwks` |
| `SPID_ACR_VALUES` | opzionale, default `https://www.spid.gov.it/acr/spid-l2`; stringa vuota per CIE Id (che non usa gli acr SPID) |
| `SPID_SCHEMA` | opzionale, `SPID` (default) o `CIE`: schema inciso nell'attestazione e nel certificato |

Con `CLIENT_ID` + `CLIENT_SECRET` + `REDIRECT_URI` presenti, `/api/health` espone `"identity": true`.

## Configurazione dal pannello del gestore (senza redeploy)

Oltre alle env di Render, il connettore e la TSA si configurano a runtime dalla
dashboard amministrazione → Sistema → "🪪 Connettore identità (SPID/CIE) e TSA":

- `GET/POST /api/app/gestione/connettore` (solo operatore; il POST richiede il
  codice TOTP del gestore quando `TOTP_SECRET` è configurato).
- Il POST accetta issuer, client ID, client secret, redirect URI, JWKS URI,
  acr_values, schema (`SPID`/`CIE`), URL TSA, CA PEM della TSA e il flag
  "TSA qualificata". Validazioni: URL https (localhost ammesso per i test),
  PEM con `-----BEGIN CERTIFICATE-----`, schema fra quelli noti.
- Il client secret e la CA PEM sono **write-only**: il GET li mostra solo come
  `{ configurato: true }`, mai col valore; campo vuoto = invariato.
- I valori salvati sono cifrati a riposo (`v6-sign-connettore.json`) e applicati
  SUBITO (`process.env` + ricarica delle costanti): nessun redeploy per cambiare.
- **Precedenza**: all'AVVIO le env di Render vincono sulla configurazione
  salvata (l'idratazione riempie solo le variabili NON definite in env). Un
  salvataggio dal pannello invece sovrascrive SUBITO la variabile e prende
  effetto immediato (ricarica delle costanti), ma al prossimo riavvio un'eventuale
  env di Render torna primaria: per una configurazione "definitiva" va messa in
  env, per le varianti provvisorie basta il pannello. Ogni salvataggio è
  registrato nell'audit (`connettore-aggiornato` con l'elenco dei campi toccati).
- TSA: i worker di assemblaggio nascono con una copia delle env, quindi l'URL e
  il flag qualificata viaggiano anche nel job (`tsaCfg`): la configurazione
  presa dal pannello vale subito anche per l'assemblaggio asincrono.

## Abilitazione per invito

- **Dashboard aziendale (wizard d'invio)**: per ogni parte c'è la casella
  "🪪 Verifica identità SPID/CIE". Le caselle compaiono solo se il server ha
  il connettore attivo (`GET /api/app/gestione/identita` → `{ attiva }`);
  senza connettore l'invio rifiuta con 400 e messaggio chiaro.
- **Invito singolo via API**: `requireIdentity: true` in `POST /api/app/invite`
  (400 se il connettore non è attivo). Il token invito porta `idauth: true`.
- Senza il requisito l'invito funziona come prima (nessuna verifica identità).

## Gate applicati quando il token porta `idauth: true`

Il requisito non è solo UI: il server blocca chi provasse a saltare la pagina
di identità chiamando le API direttamente.

| Endpoint | Senza attestazione |
| --- | --- |
| `GET /api/app/invite/document` | **403** — il PDF non si scarica |
| `POST /api/app/invite/signed` | **403** — il firmato non si carica |
| `POST /api/app/invite/event` | **403** — l'evento di firma non si registra |

## Flusso

1. **POST `/api/app/invite/auth/start`** `{ token }` → validazioni standard invito
   (503 senza connettore, 400 se l'invito non richiede l'identità, 401/410 token, 429 rate-limit).
   Genera `state` (32 byte random, **TTL 10 minuti, uso unico**, legato a jti + nonce) e risponde
   `{ ok, authorization_url }` verso il proxy OIDC (`/authorize`, `acr_values` SPID L2).
2. Il firmatario si autentica presso l'IdP SPID/CIE.
3. **GET `/api/app/invite/auth/callback?code&state`** →
   match `state` → jti (uso unico), scambio `code` al token endpoint del proxy,
   verifica `id_token` RS256 via JWKS (iss/aud/exp/nonce), costruzione attestazione con
   `sanitizeIdentityAttestation` (schema `SPID`, livello 2, idp/sub dai claim) e
   `identityStore.grant(jti, att, exp)`. Poi **302 a `https://www.v6impresa.it/sign/#invito=<token>`
   in ogni caso**: gli errori restano nei log senza PII.
4. **POST `/api/app/verify`** espone `requireIdentity`, `identityActive` e
   `identityVerified` (attestazione presente per il jti).
5. **POST `/api/app/invite/event`** con token `idauth` accetta l'evento SOLO se
   `identityStore.get(jti)` ha un'attestazione (403 altrimenti) e la include come `auth`
   nel record evento (`{ n, email, ip, method, signed_at, signed_sha256, auth }`).

## Sicurezza e limiti

- `state` e flussi sono in memoria volatile (come documenti ed eventi): su Render free
  un riavvio li svuota; l'utente riparte da `/auth/start`.
- Il client controlla SOLO `method`, `signed_at`, `signed_sha256`: email, IP e
  attestazione arrivano esclusivamente dal server (token e connessione).
- Nessuna PII nei log: gli errori OIDC sono registrati come motivo generico.
- L'attestazione è concessa solo dal callback; nessun endpoint la espone pubblicamente.
