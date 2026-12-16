# Firma da V6 Chat — agenti aziendali con potere di firma

Specifica di implementazione: il terzo canale di V6 Sign. La dashboard aziendale
e le API per piattaforme terze restano canali 1 e 2 (vedi `SIGN-AS-A-SERVICE.md`);
qui l'azienda **abilita i suoi agenti su V6 Chat** a firmare i documenti
dell'azienda direttamente dalle chat, e ogni firma consuma la quota del piano
dell'azienda. V6 Chat non rende V6 Sign gratuito: ne è il canale di distribuzione.

Vantaggio commerciale: l'azienda firma da dove già parla coi suoi agenti; V6 Sign
resta a pagamento e la chat diventa il motivo in più per sottoscriverlo.

---

## 0. Cosa c'è già (niente da reinventare)

| Meccanismo | Dove | Note |
|---|---|---|
| Registro chat (ruoli, reparti, email) | `server/app-chat.js` → `leggiRegistro`, `scriviRuoloRegistro` | evento di stato `it.v6.chat.ruolo` nella stanza registro, mappa `{utenti: {mxid: {ruolo, reparto, da, ts, email?}}}` |
| Verifica sessione chat | `chatMod.verificaTokenMatrix` (whoami sull'homeserver) | l'identità operativa dell'agente è il **mxid**, verificata server-side a ogni chiamata |
| Bot che scrive in chat | `inviaMessaggio(env, roomId, testo)` | già usato da `handleDebriefFirma` per annunciare i link |
| Email | transporter SMTP in `server.js` (nodemailer) + `POST /api/send` | credenziali solo lato server |
| Piani e quota azienda | `server/app-saas.js` → `PIANI`, `conteggioFirmeAzienda` | gratuitа / starter / business / enterprise; quota per finestra mobile |
| Registrazioni azienda | `createRegistrazioniStore` | `{partnerId, azienda, email, piano, stato, keyHash…}` |
| Inviti di firma senza email | `handleDebriefFirma` in `server.js` (riga 5305) | conina `mintInviteToken` server-side e consegna il link al client chat già autenticato |
| Dashboard aziendale | `index.html` (sezione gestione) + endpoint `/api/app/gestione/*` | token gestione tip `v6-app`, come le altre sezioni |

Le due app girano **nello stesso processo**: l'API chat è `v6-document-api.onrender.com`,
lo stesso server di V6 Sign. Il gate può quindi leggere registro chat e registro
partner senza alcuna nuova infrastruttura.

## 1. Modello: azienda, agente, grant

Tre anelli, ognuno verificato dal server:

1. **Sessione chat → mxid**: `verificaTokenMatrix` (già esiste).
2. **mxid → azienda**: campo `azienda` nel registro chat (nuovo, §2).
3. **(partnerId, mxid) → grant di firma**: elenco agenti abilitati dell'azienda,
   gestito dalla dashboard aziendale (nuovo, §3–§4).

Un agente firma **sempre nel nome di un'azienda specifica**: il grant è la coppia
`(partnerId, mxid)`. Nel registro chat l'`azienda` resta una sola (appartenenza
primaria): la versione 1 non consente a un'azienda di abilitare l'agente di un'altra.
Gli **esterni** non sono mai abilitabili (il registro li etichetta `esterno`).

Determinismo del gate: se un'azienda ha più registrazioni V6 Sign attive, il
partner di riferimento è scelto con una regola fissa (`partnerRiferimento`) —
piano migliore, a pari piano la registrazione più recente, a pari data il
`partnerId` minore — così gate e verifica della grafia danno sempre lo stesso
risultato a parità di dati. Il cambio di `azienda` di un agente (che sposta il
potere di firma) è scritto nella traccia audit (`scriviAudit`, tipo `aziendafirma`).

Il potere di firma si assegna **solo dalla dashboard aziendale**: il pannello
Organizzazione di V6 Chat assegna l'*appartenenza* (campo `azienda`), mai il potere.

## 2. Campo `azienda` nel registro chat (PR 1)

- `scriviRuoloRegistro(env, utente, ruolo, reparto, da, email, azienda)`: la voce
  del registro guadagna `azienda: String(azienda || '').trim()` (stesso schema,
  nuovo campo facoltativo — le voci storiche restano valide).
- `POST /api/chat/ruolo` (e `utente/crea`, `agente/crea`) accettano `azienda`
  (facoltativa, max 120, stessa validazione di `AZIENDA_MAX` in `app-saas.js`).
- Il pannello Organizzazione della PWA chat mostra il campo per la *lettura* e
  per l'assegnazione di appartenenza (admin/superadmin, come `reparto` oggi).
- La normalizzazione per il match con le registrazioni: `trim + lowercase`
  (stessa regola di `pianoMigliore` per l'email).

## 3. Grant di firma: store e endpoint (PR 2)

Nuovo store `createAgentiStore(clock)` in `server/app-saas.js` (stessa struttura
e stessa persistenza best-effort delle registrazioni: `serialize()` / `hydrate()`):

```js
{ mxid, partnerId, email, emailVerificata: bool, nome?, abilitato: bool,
  da: mxidChiHaAbilitato, ts }
```

Endpoint (token gestione, come le altre sezioni `/api/app/gestione/*`):

| Endpoint | Cosa fa |
|---|---|
| `GET /api/app/gestione/agenti` | elenco agenti dell'azienda: letti dal registro chat (`azienda` == azienda della registrazione attiva), arricchiti col grant se esiste |
| `POST /api/app/gestione/agenti` | `{mxid, abilitato}`: crea/aggiorna il grant; risposta 400 se il registro non conferma l'azienda o il ruolo è `esterno`; 400 se `emailVerificata` è falsa |
| `POST /api/app/gestione/agenti/verifica` | `{mxid, email}` → codice monouso via email (riuso del meccanismo `APP_LOGIN_EMAIL`); `POST …/verifica/conferma` `{mxid, codice}` → `emailVerificata: true` |

**La pagina Agenti non inventa gli agenti**: mostra solo chi ha installato V6
Chat e risulta di quell'azienda nel registro. Stato vuoto esplicito:
«Qui appaiono i tuoi agenti quando installano V6 Chat e risultano della tua
azienda. Fai installare V6 Chat ai tuoi agenti: l'elenco si aggiorna da solo.»
Box informativo nella dashboard (sezione gestione): «Vuoi che i tuoi agenti
firmino da V6 Chat? Fai installare V6 Chat e dai loro il potere di firma» —
anche un accenno nella landing (`sign-landing` / `partner.html`).

L'elenco rilegge il registro dal server a ogni apertura: un agente che si
installa domani compare ricaricando, senza configurazione manuale.

## 4. Doppia notifica: email + chat (PR 3)

Un solo linguaggio di notifica per tutto il circuito firma. All'**abilitazione**
e alla **revoca** del grant:

- **Chat** — il bot posta un messaggio personale all'agente in una **room-avvisi
  per utente**: non esiste oggi una DM bot→agente (le room sono per alias
  condivisi), quindi `trovaOraCreaStanza(env, 'v6chat-avvisi-' + localpart,
  { preset: 'private_chat', visibility: 'private', … })` sul pattern di
  `preparaComunicazioni`, con invito all'agente (`invitaEEntra`). Fallback:
  niente chat, resta l'email (fail-open, non blocca mai il grant).
  - abilitazione: «✍️ <Azienda> ti ha dato il potere di firma su V6 Chat: da oggi
    puoi firmare i documenti dell'azienda direttamente dalle chat.»
  - revoca: «✍️ <Azienda> ha revocato il tuo potere di firma su V6 Chat.»
- **Email** — all'indirizzo verificato del grant (helper server-side sul
  transporter esistente, fail-open): stessa sostanza in tono formale, link a
  V6 Chat e alla dashboard aziendale. Se qualcuno abilita un potere a nome tuo,
  tu lo sai: l'email è la prova che resta.

La notifica email parte solo con `emailVerificata: true` — che è comunque la
condizione del grant, quindi i due controlli coincidono. La pagina Agenti spinge
a verificare l'email («richiedi verifica») prima del toggle.

## 5. Gate server-side (PR 4)

Funzione unica nel server, usata da ogni punto firma chat:

```js
// app-saas.js
async function firmaDaChatAutorizzata(env, mxid) →
  { ok: true, partner, grant } |
  { ok: false, motivo: 'senza_azienda' | 'azienda_non_abilitata' |
    'non_abilitato' | 'piano_inattivo' }
```

Controlli in ordine: (1) registro chat: voce con `azienda` presente;
(2) registrazione partner attiva con quella azienda; (3) grant `(partnerId, mxid)`
abilitato; (4) piano attivo e **quota residua** (`conteggioFirmeAzienda`, stessa
finestra mobile dei canali 1 e 2 — i tre canali condividono la quota).

Applicazione:

- `handleDebriefFirma` (e i nuovi punti firma, PR 5): senza autorizzazione
  `403 {motivo}`, quota esaurita `429 {motivo: 'quota'}`.
- `GET /api/chat/firma/stato` (nuovo, token sessione chat): `{abilitato, azienda,
  piano, quotaResidua}` — la PWA chat mostra/nasconde i pulsanti **leggendo dal
  server, mai decidendoli da sola**.
- `POST /api/chat/firma/azienda-verifica` (nuovo, token sessione chat): data
  l'azienda scritta nel registro risponde `{match: true/false, azienda?}` col
  nome canonico della registrazione attiva — **solo vero/falso, mai un elenco
  di aziende**; la PWA chat lo usa come aiuto sulla grafia mentre si scrive.

**Eccezione al fail-open**: il fail-open protegge l'integrità della firma in
corso (certificato, loghi, QR, OTS, eventi, identità) — non l'accesso al
servizio. Il gate di fatturazione resta **chiuso** senza sottoscrizione.

## 6. Eventi e certificato (PR 5)

`certCanonical` serializza qualunque campo l'evento abbia (JSON con chiavi
ordinate): gli eventi nuovi guadagnano campi **senza rompere i certificati
vecchi** — la catena continua a verificare.

- **Evento di firma da chat** — nuovi campi: `via: 'v6chat'`, `mxid`, `azienda`.
  Entrano nell'`evHash`: la catena di hash lega matematicamente la firma
  all'identità chat e all'azienda.
- **Sezione firmatari del certificato** — per i firmatari da chat, righe:
  «Firmato da <Nome> (<email>) · via V6 Chat · @mxid · per <Azienda>».
  Le firme dei canali 1 e 2 restano identiche a oggi.
- **Verifica** — `/verify` e QR (`V6SIGN|<cid>|<radice>`) **non cambiano**:
  stessa radice, stessa formula; la pagina mostra i campi extra quando presenti.
- **Identità SPID/CIE** — resta com'è: l'attestazione entra nel campo `auth`
  dell'evento (fase 2); l'agente la fa al momento della firma come qualunque
  invitato.
- **Stato firma in chat** (già approvato): gli eventi invito (`/app/invite/events`)
  alimentano il pannello Documenti del tavolo e il messaggio del bot
  «✅ <Documento> firmato da <Nome>» nella chat di origine + email alle parti.

## 7. Firma allegati generici (PR 6)

Il pulsante «✍️ Firma con V6 Sign» (oggi solo sui debrief) si estende agli
allegati del tavolo: il PDF è già pronto (messaggio `m.file` su Synapse), il
server lo scarica, verifica il gate (§5) e apre l'invito con lo stesso meccanismo
di `handleDebriefFirma`. Consuma la stessa quota azienda.

## 8. Sequenza dei PR

Un PR = una modifica focale, commit e PR in italiano, mai push diretto su `main`,
bump della cache SW a ogni cambio di PWA:

1. **PR 1** — `azienda` nel registro chat + assegnazione dal pannello (letta/assegnata, mai il potere di firma);
2. **PR 2** — store agenti + endpoint `gestione/agenti` + pagina Agenti in dashboard + verifica email;
3. **PR 3** — doppia notifica (bot chat + email) su abilitazione/revoca;
4. **PR 4** — gate `firmaDaChatAutorizzata` + `/api/chat/firma/stato` + applicazione a `handleDebriefFirma`;
5. **PR 5** — eventi/certificato (`via`, `mxid`, `azienda`) + stato firma in chat (pannello + messaggio bot + email);
6. **PR 6** — firma allegati generici.

Test attesi per PR (suite `tests/run-tests.js`): store agenti e gate (grants,
azienda mancante/errata, esterni, piano inattivo, quota), endpoint gestione
(token gestione, 400 sui controlli), notifiche (fail-open, solo email verificata),
certificato (catena con i nuovi campi + retrocompatibilità con eventi vecchi).

## 9. Decisions prese (da non rimettere in discussione)

- Il potere di firma si dà **solo dalla dashboard aziendale**, mai dal pannello Organizzazione.
- L'elenco agenti **si legge dal registro chat**: si vedono solo chi ha installato V6 Chat; nessun inserimento manuale.
- L'**email verificata** (codice monouso) è condizione del grant: è ciò che il motore inviti e il certificato usano come identificatore legale.
- Un agente firma **per un'azienda specifica** (`(partnerId, mxid)`); v1 senza multi-azienda.
- Notifica **sempre doppia** (bot in chat + email) su abilitazione, revoca e firma completata.
- Il gate è **fail-closed** (è fatturazione); il resto della firma resta fail-open.
- Certificato e QR **invariati nella formula**: solo campi nuovi negli eventi.
