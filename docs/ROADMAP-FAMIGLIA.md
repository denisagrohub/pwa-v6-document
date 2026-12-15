# Roadmap Famiglia V6 — Sign · Attend · Chat · Corsi · Bandi

Documento di pianificazione per i prossimi prodotti della famiglia V6 Impresa.
Serve a riprendere in mano le idee senza ripartire da zero: qui c'è il contesto,
le scelte tecniche già discusse e il primo passo concreto per ognuna.

Stato famiglia (2026-12):

| Prodotto | Stato | Dove vive |
|---|---|---|
| V6 Sign — firma elettronica avanzata | ✅ attivo | PWA `public/sign/` su impresa + API Render (`/api/saas/v1/*`), FEA con catena hash, TSA RFC 3161, passkey, mirror Supabase |
| V6 Attend — verifica presenza certificata | ✅ attivo | PWA `public/attend/` su impresa + API Render, passkey multi-origine, API piattaforme LMS |
| V6 Chat — chat aziendale | ✅ attivo | Matrix/Synapse su Render (disco Supabase), PWA in hub |
| V6 Corsi — video corsi da PDF/slide | ⬜ da pianificare (questo documento) | — |
| V6 Bandi — gestione bandi agricoli | ⬜ da pianificare (questo documento) | — |

Convenzione assetto (vale per tutti i prossimi prodotti): PWA utente statica in
`apps/impresa/public/<prodotto>/` su **www.v6impresa.it**, backend e dashboard
aziendali sull'**API Render** (`v6-document-api.onrender.com`) con porte pulite
e durabilità su Supabase (stesso schema di Sign e Attend).

---

## Idea 1 — V6 Corsi: motore che trasforma PDF/slide in video corsi

### Origine e problema
Molte aziende hanno la formazione ferma in **PDF e slide** (corsi di sicurezza,
procedurali, vendita). Il contenuto esiste ma non è erogabile: nessuno segue un
PDF da 80 pagine. Oggi erogare un video corso costa (produzione professionale,
piattaforme LMS a canone).

### Proposta di valore
L'azienda carica i suoi PDF/slide → il sistema li trasforma in un **video corso
enterprise** → il corso diventa un **corso V6 Attend** con verifica presenza,
tracciamento e attestato. Chiude il cerchio della formazione asincrona dentro la
famiglia, e dà alle piattaforme partner (es. Formanext) un motivo in più per
usare le API Attend.

### Pipeline proposta
1. **Upload** PDF (o PPTX in fase 2) con eventuali note del relatore per slide
2. **Estrazione slide** lato browser con `pdfjs-dist` (già in uso in Sign, SRI)
3. **Struttura corso**: capitoli automatici per sezione PDF, editabili (titoli,
   ordine, note, quiz facoltativi)
4. **Voce narrante** TTS per slide (opzionale; vedi sfide)
5. **Rendering video in ibrido**:
   - Fase 1 consigliata: **nel browser** (Canvas + `MediaRecorder`, WebM/MP4):
     zero costi server, regge il free tier Render, il PDF non lascia il
     dispositivo se non a scelta
   - Fase 2: **server-side** con ffmpeg su piano Render superiore per qualità/
     formati garantiti (solo per i piani a pagamento)
6. **Pubblicazione come corso Attend**: il video + i quiz diventano un corso con
   verifica presenza (tempo di visualizzazione, quiz, eventuale photo/biometria
   già nel motore Attend), registro e **attestato firmato con V6 Sign**
7. **Storage**: i video su bucket Supabase (stesso progetto del mirror Sign),
   con quota per piano

### Integrazioni nella famiglia
- **V6 Attend**: erogazione e certificazione (già ha passkey, API piattaforme,
  registro a firme confezionabile anche a metà corso per audit)
- **V6 Sign**: attestati e registri firmati; marca temporale sul contenuto
- **V6 Chat**: canale per corso (domande, avvisi)
- **API piattaforme**: `POST /corsi` con PDF → corso erogabile via LMS partner

### Sfide aperte
- **TTS italiano**: sceglierne uno con licenza chiara (valutare voci on-device
  del browser come fallback gratuito vs TTS cloud a pagamento)
- **Qualità**: le slide PDF "parlanti" devono sembrare enterprise (transizioni,
  ken-burns leggero, sottotitoli automatici dal testo)
- **Dispositivi lenti**: rendering browser va testato su telefoni di fascia
  bassa; prevedere anche una coda server come opzione
- **Peso/storage**: quota video per piano; compressione WebM efficiente

### Primo passo (MVP, ~1 iterazione)
PDF → corso slide-by-slide con TTS per slide → video generato nel browser →
caricato come corso Attend con attestato firmato. Da fare DOPO il consolidato
di Sign/Attend in produzione.

---

## Idea 2 — V6 Bandi: finanza agevolata cucita sull'azienda e sul progetto

### Il benchmark da superare
Il report standard di finanza agevolata che le aziende ricevono oggi dai servizi
commerciali (es. il "26SF" di 348 pagine ricevuto per la Fattoria I Tosi Matti
S.S., usato come riferimento) ha una struttura fissa:

- ~30 pagine di teoria generica (cos'è la finanza agevolata, PNRR, transizione
  5.0, de minimis, bandi camerali) identiche per tutti
- una sezione aziendale minimale: dati anagrafici, dimensione d'impresa
  calcolata, collegati, de minimis consumato (dal Registro nazionale aiuti)
- ~300 **schede statiche di bandi non filtrate**: testi normativi riportati
  per intero, da sfogliare a mano, senza alcun collegamento con il progetto
  che l'azienda vuole fare; ammissibilità, scadenze e importi restano da
  verificare in proprio

È un **catalogo**, non un'analisi. V6 Bandi supera questo modello su tre punti
misurabili: **cucitura** (tutto calcolato sulla singola azienda e sul suo
progetto), **copertura** (tutta la finanza agevolata, non solo i bandi),
**azionabilità** (ogni risultato è un'azione con scadenza e pratica, non una
scheda da leggere).

### Profilo azienda cucito (automatico, non da compilare a mano)
- dati da visura e bilancio: P.IVA, ATECO (6 cifre, requisito d'accesso di quasi
  tutte le misure), sede, fatturato, totale attivo, ULA → **dimensione
  d'impresa calcolata** (micro/piccola/media, come il report ma aggiornata da
  sola a ogni bilancio)
- **imprese collegate e associate** (controllo soci, partecipazioni): servono
  per i requisiti di dimensione e per la capienza degli aiuti
- **de minimis consumato nel triennio** letto automaticamente dal Registro
  nazionale degli aiuti (RNA) → **capienza residua calcolata** (300.000 €
  triennali, Reg. 2023/2831): il sistema dice sempre "quanto puoi ancora
  incassare senza autorizzazione"
- territorio (regione, provincia, aree montane/svantaggiate) e vocazione
  agricola (OFA, colture, forme societarie)
- dati censiti nel Data Core aziendale dell'hub: profilo unico condiviso con
  gli altri prodotti V6

### Il progetto dell'azienda al centro (wizard guidato)
L'analisi parte da ciò che l'azienda vuole, in tre modalità (combinabili):

1. **Ho un progetto** (o lo definisco col wizard): investimento, macchinari,
   impianti, digitalizzazione, transizione ecologica, restrutturazione/
   riqualificazione di edifici e terreni, insediamento giovani, diversificazione
   (agriturismo, vendita diretta), energia → il sistema individua TUTTE le
   misure che finanziano QUEL progetto, in ordine di convenienza
2. **Cerco capitale agevolato**: fondo perduto, credito agevolato, conto
   interessi, conto canoni/leasing, garanzie pubbliche (Fondo di garanzia SME,
   ISMEA), capitale di rischio → il sistema indica le fonti accessibili con la
   capienza de minimis/GBER residua verificata
3. **Miglioro solo la parte fiscale**: crediti d'imposta e sgravi
   autoapplicabili senza bando (crediti formazione, 4.0/5.0, ZES, crediti di
   bilancio, agevolazioni sul lavoro agricolo...) → lista di ciò che l'azienda
   può incassare subito senza aspettare una graduatoria

### Motore di regole e ranking (il vero valore)
Ogni misura — bando regionale (PSR Toscana), nazionale (MIMIT, Invitalia,
Ismea, CDP), europeo (FEASR/FEAMP, Horizon, LIFE), camerale, credito
d'imposta, sgravio, garanzia — è codificata come **regola calcolabile**:

- requisiti soggettivi: ATECO, dimensione, forma giuridica, territorio
- requisiti di progetto: spese ammissibili, % contributo, ESL massimi (GBER)
- vincoli d'aiuto: de minimis (300k/3 anni), cumulabilità tra misure, aiuti di
  stato, certificazioni richieste (volontarie, di filiera, tracciabilità)
- stato: valuta residua, sportello aperto/chiuso, graduatoria, scadenza

Il motore produce un **ranking per valore atteso** su QUESTA azienda e QUESTO
progetto: potenziale economico × probabilità di ammissibilità × capienza
residua × urgenza. Esce una **lista breve azionabile** (le 5-10 misure che
valgono davvero), non 300 schede. Ogni voce ha una motivazione esplicita:
"✓ ammissibile perché...", "⚠ da verificare perché...", "✗ non accessibile
perché (de minimis esaurito / ATECO escluso / termine passato)".

### Azione, non lettura
- **scheda azionabile** per misura: cosa fare, documenti richiesti, scadenza,
  link ufficiale alla fonte (sempre citata), valutazione di ammissibilità con
  motivazione
- **calendario e alert** (email + push, motore push già previsto per Attend)
- **pratica guidata**: checklist documenti con stato, generazione allegati,
  **firme con V6 Sign**, deposito e storia della pratica
- **portafoglio agevolazioni vivo** nella dashboard aziendale (non un PDF
  statico): si aggiorna a ogni nuova misura, nuovo bilancio, nuovo consumo
  de minimis
- **report PDF** del portafoglio/progetto (enterprise, certificabile con V6
  Sign con marca temporale) per commercialista e consulente — la versione
  "da stampare" di un dato che resta vivo nel sistema

### Fasi
- **F1 — analisi cucita MVP**: profilo azienda (visura/bilancio inseriti a
  mano o dal Data Core) + de minimis da RNA + catalogo curato (bandi agro
  Toscana, nazionali agro, crediti d'imposta principali) + ranking sulle tre
  modalità
- **F2 — assistenza continua**: import assistito dei bandi (newsletter/
  scraping con revisione umana), alert di aderenza, collegamenti automatici
- **F3 — pratica end-to-end**: domande precompilate dal profilo, documenti
  generati, firme V6 Sign, invio e monitoraggio
- **F4 — consulenza scalabile**: piano per studi/consulenti che seguono
  decine di aziende (il moltiplicatore commerciale del prodotto)

### Sfide aperte
- **correttezza del motore regole**: è il cuore — ogni regola va validata su
  casi reali (il primo banco di prova: la Fattoria stessa) e mantenuta
  aggiornata alle scadenze normative (de minimis e GBER cambiano nel 2027)
- **aggiornamento bandi**: curato in F1, assistito in F2 — mai pubblicare una
  misura non verificata, sempre link alla fonte ufficiale
- **responsabilità**: V6 Bandi calcola e propone, non garantisce l'ammissibilità
  (disclaimer chiaro in ogni analisi e report)
- **differenziazione**: il vantaggio non è l'elenco (chiunque lo ha) ma il
  calcolo cucito (capienza, ranking, progetto) — è lì che va concentrato lo
  sforzo di sviluppo

### Primo passo (MVP, ~1-2 iterazioni)
Profilo azienda automatico (dimensione + collegati + de minimis headroom da
RNA) + catalogo curato (20-30 misure agro rilevanti + crediti autoapplicabili)
+ wizard progetto + ranking motivato. Criterio di successo: su un'azienda reale
(Fattoria I Tosi Matti), V6 Bandi individua misure concretamente azionabili che
il report standard sepolto tra le 300 schede non evidenzia — e lo dimostra in
una pagina, non in 348.

## Priorità proposta (da decidere insieme)

1. Consolidamento in produzione di Sign + Attend (test firma Formanext,
   registrazione durevole, env rimaste: `V6_ATTEND_PARTNERS`, VAPID)
2. **V6 Corsi MVP** — sblocca la formazione asincrona e valorizza le API
   piattaforme esistenti (più veloce del bandi: zero dati esterni da curare)
3. **V6 Bandi F1** — analisi cucita (profilo + de minimis da RNA + wizard
   progetto + ranking): più valore del catalogo standard perché è calcolata
   sull'azienda, ma il motore regole richiede cura costante; benchmark da
   superare: il report "26SF" (cucitura, copertura, azionabilità)

Ogni idea riprende il documento quando si apre la relativa iterazione.
