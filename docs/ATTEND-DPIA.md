# V6 Attend — DPIA (valutazione d'impatto, MVP)

Trattamento: **verifica della presenza a corsi formativi** tramite checkpoint
casuali con evidenza fotografica opzionale.

## Dati trattati

| Dato | Finalità | Conservazione |
|---|---|---|
| Nome ed email corsista | identificare il partecipante | vita della sessione + archivio esiti |
| Token corsista (solo hash) | autenticare le risposte | vita della sessione |
| Evidenze (esito + orario) | calcolare il punteggio di continuità | vita della sessione + esiti firmati |
| Foto dal camera (opzionale) | prova di presenza a un checkpoint | **file cifrato su disco**, eliminabile; nel record resta solo lo SHA-256 |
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
- Sessioni, esiti e foto cifrati a riposo (AES-256-GCM del modulo dati V6).
- Catena di hash a prova di manomissione: ogni evidenza è legata alla
  precedente; l'integrità è verificabile con `GET …/verifica`.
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

Un corsista può far scattare la foto mostrando un'altra persona (assenza di
riconoscimento): è una scelta deliberata dell'MVP — la garanzia è il
checkpoint casuale + catena + firma, non l'identificazione biometrica.
Eventuale evoluzione (riconoscimento facciale) richiederebbe una DPIA completa
e una base giuridica dedicata: **non prevista** in questo modulo.
