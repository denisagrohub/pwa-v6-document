# V6 Sign — firma elettronica avanzata (FEA): mappa di conformità

Questo documento mappa i **meccanismi reali del codice** sui requisiti della
norma. Riferimenti: Reg. eIDAS (UE) 910/2014, art. 3 n. 4 (definizione FEA),
art. 25 (efficacia giuridica e ammissione come prova), art. 26 (requisiti
della FEA). Aggiornato a dicembre 2026.

## 1. Requisiti dell'art. 26 eIDAS → meccanismi V6 Sign

| Requisito eIDAS | Come lo soddisfa V6 Sign | Dove |
|---|---|---|
| **26(a)** — è connessa al firmatario in modo univoco | Invito con **token HMAC-SHA256** (`payload.mac`, formato `v6-invite`) inviato **solo all'email del firmatario**; `jti` a 16 byte per uso singolo; sequenza firmatari (`seq`): chi ha seq N firma solo dopo N−1 eventi | `app-invite.js` (`mintInviteToken`, `verifyInviteToken`), routing ordinato in `server.js` |
| **26(b)** — il firmatario ha il controllo esclusivo | Il token vive nella casella email del firmatario (canale fuori dal server); con verifica identità attiva serve un'**asserzione OIDC/WebAuthn** verificata con `crypto.verify('RSA-SHA256')` prima di accettare l'evento | `app-invite.js` (`verifyIdToken`), gate `attestation` in `server.js` |
| **26(c)** — alterazioni rilevabili dopo la firma | Ogni evento registra `email`, `ip`, `method`, `signed_at`, `signed_sha256` (impronta del documento firmato); gli eventi sono **append-only**; l'audit amministrativo è una **catena di hash** (ogni voce incatena la precedente, una manomissione rompe la catena da lì); il certificato PDF riporta impronte e catena; **marca temporale RFC 3161** (TSA esterna) sull'impronta | `eventStore` (`events.push`), audit P2, `app-tsa.js`, `registro-firme.js`, depositi `app-depositi.js` |
| **26(d)** — alterazioni del documento rilevabili | Il documento è identificato dalla sua **SHA-256** (l'id del file firmato è l'impronta): qualunque modifica del PDF cambia l'impronta e non corrisponde più agli eventi né alla catena; il certificato lega documento → eventi → catena → marca temporale | `docFileName(doc) = impronta`, `salvaDocFirmato`, verifica catena |

## 2. Cosa c'è in più (non richiesto dall'art. 26)

- **Ordine delle firme** e firma multi-parte con certificato che indica la
  sequenza (firma congiunta o separata).
- **Negoziazione pre-firma**: un documento in negoziazione blocca la firma
  (`Firma bloccata: il documento è in negoziazione`); solo la versione
  approvata si firma — ogni versione ha la sua impronta.
- **Depositi certificati (data certa)**: esistenza/integrità di un documento
  con impronta, catena e marca temporale, con certificato PDF separato che
  lascia intatto l'originale.
- **Persistenza durevole cifrata** degli atti firmati (`salvaJsonCifrato`):
  un riavvio non cancella una firma.

## 3. Collocazione giuridica

- V6 Sign produce **firma elettronica avanzata (FEA)**: valida come prova in
  giudizio ai sensi dell'art. 25 eIDAS e ammissibile, con il valore che le
  riconosce il giudice.
- **Non è** firma elettronica **qualificata (FEQ)**: non usa certificati
  qualificati di un prestatore Trust List né un dispositivo di creazione
  firma qualificato. Per atti che richiedono FEQ per legge (es. alcune
  scritture pubbliche) serve un prestatore qualificato.
- Per i contratti B2B/B2C ordinari (godimento di beni, servizi, NDAs, ordini,
  revisioni) la FEA è la forma tipicamente richiesta o sufficiente; il
  **certificato di firma** prodotto (impronte, catena, IP, orari, marca
  temporale) è il pacco probatorio da esibire.

## 4. Conservazione e revoca

- Gli eventi di firma e i documenti firmati sono persistiti su disco dati
  cifrato; il backup/ripristino è incluso (`scripts/backup.js`, con verifica
  SHA-256 di ogni file al ripristino).
- I token di invito scadono (`exp`) e i `jti` sono a uso singolo: un link
  intercettato dopo l'uso non vale.

## 5. Limiti dichiarati (onestà di prodotto)

1. Il controllo esclusivo 26(b) si basa sulla casella email, salvo attivazione
   della verifica di identità (OIDC/WebAuthn): **consigliata** per gli atti
   sensibili. Con `idauth` nel token il server impone l'attestazione anche a
   chi chiama le API direttamente: documento, firmato ed evento sono tutti
   403 senza autenticazione SPID/CIE completata.
2. La TSA è esterna (`V6_TSA_URL`): la marca è valida quanto la TSA che la
   emette; la configurazione predefinita usa una TSA pubblica gratuita
   (best-effort) — per SLA contrattuali configurare una TSA certificata.
   Con `V6_TSA_QUALIFICATA=1` il gestore dichiara che la TSA configurata è
   un prestatore qualificato QTST: il certificato riporta allora
   "MARCA TEMPORALE QUALIFICATA · DATA CERTA (ART. 41 EIDAS)" — la data si
   **presume** esatta ai sensi dell'art. 41, non solo "verificabile". Il flag
   è una dichiarazione del gestore del servizio, non cambia il token.
3. Il certificato PDF è **prova**, non firma PAdES/CAdES qualificata:
   l'integrità si dimostra ricalcolando impronte e catena, non con un
   lettore PDF-CMS.

## 6. Firma elettronica semplice (FES)

La scala completa del prodotto è a tre livelli, la scelta del livello resta
sempre a chi firma (o a chi invia, quando richiede l'identità):

| Livello | Verifica identità | Pagina certificato | TSA | Peso probatorio |
| --- | --- | --- | --- | --- |
| FES (firma semplice) | no | no | no | minimo (art. 24 CAD, art. 25 eIDAS) |
| FEA (predefinita) | opt-in | sì | sì (se configurata) | avanzato |
| FEQ | SPID/CIE | sì | TSA qualificata (QTST) | avanzato con data certa (art. 41) |

Regole della FES:

- **Opt-in per azienda**: si attiva in Impostazioni → "Firma elettronica
  semplice"; spenta di default. Solo le aziende registrate possono usarla:
  un ospite che invia `modo: 'FES'` riceve 403.
- **Scelta per documento**: la pagina firma mostra la casella solo se
  l'azienda del firmatario l'ha attivata (`verify.firmaSemplice`); il server
  riverifica l'eleggibilità al salvataggio del firmato, senza fidarsi del client.
- **Nel documento**: niente pagina di certificato e niente timestamp; l'ultima
  pagina porta la nota `FIRMA ELETTRONICA SEMPLICE (FES)` con l'impronta
  SHA-256 e la data UTC, così il PDF dichiara da solo il suo livello.
- **Fail-safe**: basta UN firmatario in modalità normale (o un requisito di
  identità) perché il documento torni al percorso completo con certificato.
- **Traccia sempre**: il registro eventi del server (chi, quando, impronte)
  non si disattiva mai, nemmeno in FES: è l'unica prova che dopo non si può
  ricostruire.
