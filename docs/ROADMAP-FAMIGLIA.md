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

## Idea 2 — V6 Bandi: gestione bandi per aziende agricole

### Origine e problema
Le aziende agricole vivono di bandi (PSR regionale, DM nazionali, AGEA, GAL)
ma li perdono: non li vedono in tempo, non capiscono se sono ammissibili, non
hanno i documenti pronti. Il consulente (canale naturale di vendita: studi e
associazioni) impasta ore a monitorare e preparare pratiche.

### Proposta di valore
**Mai più un bando perso**: catalogo bandi curato e matching con l'azienda,
scadenzario con alert, pratica guidata con documenti **firmati in V6 Sign** e
**corsi formativi richiesti dal bando erogati in V6 Attend**. Per la famiglia è
il prodotto che porta l'azienda dentro ogni giorno (scadenzario), non solo
quando serve firmare.

### Funzioni MVP (fase 1)
- **Catalogo bandi** curato a mano (regione Toscana, AGEA, GAL, DM nazionali):
  titolo, ente, importo, scadenza, destinatari, link ufficiale
- **Matching azienda**: colture/Ateco/comune/dimensione → badge "rilevante per te"
- **Scadenzario + alert**: email e push (motore push già previsto per Attend)
- **Checklist documenti per bando** con stato (presente/mancante/da verificare)
- **Pratica**: raccolta documenti + firma con V6 Sign, storia e scadenze

### Fasi successive
- **F2 — raccolta automatica**: scraping/newsletter dei siti istituzionali con
  revisione umana prima della pubblicazione (mai pubblicare non verificato)
- **F3 — precompilazione**: dati dal Data Core aziendale (anagrafica, ATECO,
  colture) e, dove esiste, collegamento alla piattaforma Odoo (`erpv6_*`)
- **F4 — moduli dinamici**: le domande di banco compilabili nel sistema ed
  esportate nel formato richiesto dall'ente

### Integrazioni nella famiglia
- **V6 Sign**: firme delle domande e delle dichiarazioni (già FEA con TSA)
- **V6 Attend**: i bandi spesso chiedono formazione: corso → attestato
- **Hub/Data Core**: anagrafica azienda unica già esistente
- **Contabilità hub**: spese ammissibili e giustificativi per il rendiconto

### Sfide aperte
- **Affidabilità**: un bando sbagliato o con scadenza errata distrugge la
  fiducia → doppio controllo umano, sempre link fonte ufficiale, disclaimer
- **Manutenzione**: chi aggiorna il catalogo (procedura interna curata)
- **Monetizzazione**: piano "bando seguito" per azienda o per studio/consulente
  (moltiplicatore: un consulente copre decine di aziende)

### Primo passo (MVP, ~1 iterazione)
Catalogo manuale (20–30 bandi Toscana attivi) + scadenzario con alert email +
matching semplice su AteCO/comune, come pagina della famiglia su impresa con
dashboard sull'API Render.

---

## Priorità proposta (da decidere insieme)

1. Consolidamento in produzione di Sign + Attend (test firma Formanext,
   registrazione durevole, env rimaste: `V6_ATTEND_PARTNERS`, VAPID)
2. **V6 Corsi MVP** — sblocca la formazione asincrona e valorizza le API
   piattaforme esistenti (più veloce del bandi: zero dati esterni da curare)
3. **V6 Bandi F1** — più valore per il bacino agricolo ma richiede procedura
   editoriale costante: partire quando il catalogo si può curare con ritmo

Ogni idea riprende il documento quando si apre la relativa iterazione.
