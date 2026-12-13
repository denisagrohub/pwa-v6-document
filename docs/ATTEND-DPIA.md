# V6 Attend — DPIA (valutazione d'impatto, MVP)

Trattamento: **verifica della presenza a corsi formativi** tramite checkpoint
casuali con evidenza fotografica opzionale.

## Dati trattati

| Dato | Finalità | Conservazione |
|---|---|---|
| Nome ed email corsista | identificare il partecipante | vita della sessione + archivio esiti |
| Token corsista (solo hash) | autenticare le risposte | vita della sessione |
| Evidenze (esito + orario) | calcolare il punteggio di continuità | vita della sessione + esiti firmati |
| Foto / frame dalla camera (opzionali) | prova di presenza a un checkpoint | **file cifrati su disco** con **retention automatica di 90 giorni** dalla chiusura della sessione (configurabile con `V6_ATTEND_FOTO_RETENTION_GIORNI`); l'azienda può anticipare l'eliminazione dalla sua dashboard; nel record restano solo gli SHA-256 |
| Chiave pubblica passkey + credId (WebAuthn) | legare il token al dispositivo del corsista | vita della sessione |
| Segreto di sessione | firmare gli esiti HMAC | vita della sessione |

Non si trattano dati biometrici: la foto non è confrontata con template
faciali, non c'è riconoscimento — è una **prova documentale** con hash.
Non si trattano posizioni GPS né dati sanitari.

## Necessità e minimizzazione

- Il checkpoint è **una sola risposta per checkpoint**: nessun monitoraggio
  continuo di camera o schermo.
- La foto è **opzionale** a livello di API (`foto` può essere vuota): la
  piattaforma decide se richiederla; la PWA la cattura solo su azione
  esplicita del corsista ("Apri camera" → "Scatta e invia").
- Il flusso video della camera resta **interamente locale** (canvas → JPEG →
  upload): nessuno streaming verso il server.
- Dimensione limitata (800 KB) e compressione lato client.

## Sicurezza

- Chiavi piattaforma `v6at_` conservate solo come hash; i token corsista
  `v6atc_` solo come hash (il valore in chiaro è mostrato una volta).
- **Fase 2 — verifica identità** (`verificaIdentita: true`): il token viene
  **legato al dispositivo** con una passkey WebAuthn; ogni checkpoint richiede
  l'asserzione firmata con `userVerification: required` (Face ID, impronta o
  PIN). **Nessun dato biometrico lascia mai il telefono**: il sensore sblocca
  una chiave privata hardware e il server verifica solo una firma ES256 —
  nessuna immagine del volto o template biometrico viene trattato dal
  servizio. Contatore firma monotono contro cloni; sfide single-use contro il
  replay; `origin` vincolata al dominio della PWA.
- **Liveness multi-frame**: nei checkpoint con verifica identità servono da 2
  a 5 scatti distinti (hash diversi) inviati insieme all'asserzione firmata —
  una singola foto pre-scatto non è sufficiente.
- Sessioni, esiti, foto e credenziali cifrati a riposo (AES-256-GCM del
  modulo dati V6).
- Catena di hash a prova di manomissione: ogni evidenza (e la registrazione
  della credenziale) è legata alla precedente; l'integrità è verificabile con
  `GET …/verifica`.
- Esiti firmati HMAC-SHA256 con segreto per sessione.
- Webhook verso la piattaforma firmati (`X-V6-Signature`) con anti-SSRF
  (solo https verso host pubblici; loopback http solo in test).
- Trasporto HTTPS; nessun cookie di sessione (token bearer nel solo
  corpo/URL dell'API corsista).

## Diritti dell'interessato

- Il corsista vede in ogni momento lo stato delle proprie evidenze e l'esito
  nella PWA (trasparenza by design).
- Eliminazione foto: rimozione del file cifrato `v6-attend-foto-*.bin`
  (l'hash resta nel record di catena per l'integrità, senza alcun dato
  biometrico ricostruibile).
- Base giuridica indicata: esecuzione del contratto formativo / obbligo di
  verifica della partecipazione; la foto resta proporzionata perché singola,
  non biometrica e limitata ai checkpoint.

## Rischio residuo

- **Sessioni senza `verificaIdentita`**: il token è trasferibile e la foto è
  una prova documentale senza riconoscimento — vale la continuità di
  partecipazione, non l'identità (comportamento MVP, dichiarato alla
  piattaforma in fase di creazione della sessione).
- **Con `verificaIdentita`**: chi risponde è in possesso del telefono del
  corsista ed è stato sbloccato con la sua biometria/PIN. Un'impostore dovrebbe
  avere il telefono sbloccato e superare la liveness multi-frame ad ogni
  checkpoint casuale. Resta teoricamente possibile un presente fisicamente
  accanto al corsista che usa il suo telefono sbloccato: mitigato dal
  checkpoint casuale e dalla liveness, non eliminabile senza riconoscimento
  facciale server-side.
- Eventuale evoluzione (riconoscimento facciale) richiederebbe una DPIA
  completa, una base giuridica dedicata e il consenso esplicito (art. 9
  GDPR): **non prevista** in questo modulo.
