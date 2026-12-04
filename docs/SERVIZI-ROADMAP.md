# Roadmap Servizi — PDF Compilatore / Hub V6

Registro dei servizi previsti per la PWA (hub stile iOS in home, attivazione da Impostazioni → Servizi attivi).

Stato: ⬜ in arrivo · 🚧 in costruzione · ✅ attivo

| Servizio | Stato | Note |
|---|---|---|
| Profilo Azienda (Data Core) | ✅ attivo | Anagrafica azienda unica (ragione sociale, P.IVA, sede, ATECO, destinatario report), rubrica clienti/fornitori con autocompletamento in DDT/riserve/articoli, contesto di lavoro "cliente corrente"; hub a tre piani (Gestione / Studio & consulenza / Strumenti); pronto per la sincronizzazione Odoo res.company/res.partner in Fase 3 |
| PDF Compilatore | ✅ attivo | Compilazione AcroForm, firma, OpenTimestamps, invio SMTP |
| Contabilità & Previsionale | ✅ attivo | Prima nota in mobilità + previsionale 12 mesi (cash flow, scenari, IVA), report PDF, OpenTimestamps, serie Timestral-ready — vedi sotto |
| Valutazione Cassetto Fiscale | ⬜ in arrivo | Specifica sotto, in attesa di checklist e priorità |
| Business Plan / Project Finance | ✅ attivo | Wizard 5 passi (CAPEX, finanziamento, ricavi, parametri), VAN/TIR/Payback/DSCR, giudizio di sostenibilità, consigli automatici, report PDF enterprise, OpenTimestamps, email — vedi sotto |
| Analisi aziendale | ✅ attivo | Intervista guidata una domanda alla volta, Matrice di Kairos (Impatto × Prontezza), report PDF enterprise, OpenTimestamps, email — vedi sotto |
| Magazzino & DDT | ✅ attivo | Articoli, giacenze con scorta minima, movimenti carico/scarico/inventario con allegati, DDT in PDF ai sensi del D.P.R. 472/96, OpenTimestamps, email, collegamento prima nota; multi-magazzino, ubicazioni, carico automatico da fattura fornitore e scarico automatico da fattura in uscita (FatturaPA), EAN-13 e etichette PDF, riserve materiale da preventivo (disponibilità = giacenza − riservato), riordino automatico per fornitore con ordine PDF e email, scan da fotocamera (scarico rapido e posizionamento scaffale LOC:), analisi prezzi e confronto fornitori con benchmark mercato, analisi margini per articolo/categoria con report PDF, previsionale fabbisogno e budget acquisti 3/6/12 mesi con export Timestral-ready — autonomo, allineato a stock.quant/stock.move Odoo |
| Telefonia IP (Linphone) | ✅ attivo | Deep-link `linphone://` dall'hub verso l'app open source Linphone, suggerimento di installazione se assente; nessun dato attraversa la nostra infrastruttura |

Sito di riferimento: https://www.v6impresa.it (business-plan, analisi-aziendale, ricambio-generazionale, acquisto-tee, esg, team-building, formazione-aziendale, kaizen-lean, project-finance, partnership).

---

## Servizio: Valutazione Cassetto Fiscale

### Obiettivo
Caricare una serie di documenti fiscali/aziendali, farli leggere e catalogare dal sistema, e ottenere un **report** che dica:
- quali documenti della checklist **ci sono**
- quali **mancano**
- se i presenti sono **regolari** (scadenze, firme, campi obbligatori, coerenze)

Due modalità (come da richiesta):
1. **Prima valutazione**: batch di documenti → analisi veloce → report sintetico
2. **Documenti completi**: archivi anche di gigabyte → elaborazione a coda con checklist completa

### Ricerca effettuata (2026-11)
- **Nessun equivalente open source pronto** per questo caso d'uso
- Commerciali di riferimento (categoria Deloitte Smart Document Agent; data room AI tipo Datasite/Ansarada/Harvey/Kira; italiane Febot, Cassetto Fiscale Click, Lexdebita) — SaaS a pagamento, non personalizzabili
- Mattoni open source validi da riusare:
  - FatturaPA `.xml`/`.p7m`: `fatturapa-client` (TypeScript, parsing + buste firmate), `fatturaHub` (self-hosted, riferimento architetturale)
  - Estrazione testo PDF: `pdf.js` / `pdf-parse` (browser e Node)
  - OCR gratuito: `tesseract.js` (anche lato browser)
  - hashes/notarizzazioni: già presenti nell'app (OpenTimestamps) — riutilizzabili per certificare il report

### Architettura proposta
**Fase 1 — Prima valutazione** (client-side dove possibile):
1. Upload batch (PDF, XML, immagini)
2. Lettura: testo PDF diretto · XML FatturaPA nativo · OCR fallback (tesseract.js nel browser, così i documenti non lasciano il telefono quando hanno testo)
3. Catalogazione per tipo con regole+parole chiave configurabili (fatture, contratti, bilanci, F24, visure, pagamenti, dipendenti, …)
4. Confronto con checklist (template per tipo pratica, es. due diligence: dichiarazioni 5 anni, bilanci approvati, DURC, certificazioni, …)
5. Report: ✅ presenti · ❌ mancanti · ⚠️ da verificare + giudizio sintetico di regolarità
6. Report inviabile via email (riusa `/api/send`) + salvato in archivio + hash OpenTimestamps

**Fase 2 — Documenti completi (GB)**:
- Upload a blocchi con progresso, coda di elaborazione un file alla volta, catalogo per progetto
- ⚠️ Vincolo: il free tier di Render (512 MB RAM, disco effimero) non regge gigabyte persistenti → serve piano superiore o storage esterno (S3/B2) prima di abilitare la Fase 2 in produzione

### Integrazione con la piattaforma V6 Impresa (repo `denisagrohub/v6-impresa-ai-new`)

Il repo del sito (analizzato 2026-11) è una piattaforma completa: frontend **Next.js multi-brand** (Turborepo, deploy Vercel al push — mai push diretti su main) + backend **Odoo** con ~50 moduli `erpv6_*` e gateway REST `/api/v1/*` (`erpv6_api_gateway`).

Sinergie dirette con questa PWA:
- **erpv6_blockchain**: già usa **OpenTimestamps su Bitcoin** con gli stessi calendari della nostra PWA → certificazione coerente tra app e piattaforma; pagina pubblica di verifica `/api/v1/public/verify/<token>` già esistente
- **Checklist**: `admin_deal_checklists_api` + `consultant_deal_checklists_api` — motore checklist già presente → la checklist del cassetto fiscale può appoggiarvisi
- **Documenti**: `erpv6_relation_documents` + `admin_documents_api` — gestione/Archiviazione documenti lato piattaforma
- **Firma**: `erpv6_sign` + `/api/v1/sign/request` e `/status` — richieste firma remota già implementate lato piattaforma (la nostra firma touchscreen resta per i campi AcroForm)
- **Autenticazione**: magic link → JWT già usata dalle pagine `/c/<token>` — la PWA può autenticarsi con lo stesso flusso
- **Fiscalità**: `erpv6_accounting`, `erpv6_crediti` — dati contabili potenzialmente incrociabili nell'analisi

Opzioni di collegamento della PWA:
1. **Standalone** (attuale): server Render proprio, report via email
2. **Collegata**: la PWA chiama il gateway Odoo `/api/v1/*` con JWT magic-link → documenti e report finiscono nei progetti della piattaforma (serve conferma CORS e regole di accesso)
3. **Ibrida**: Fase 1 del cassetto fiscale lato PWA (privacy: analisi nel browser), risultati e report caricati in piattaforma via API

### Aperto (serve dal committente)
- [ ] Tipi di documento / checklist target (elenco concreto dei documenti da verificare)
- [ ] Conferma: partire dalla Fase 1
- [ ] Secondo servizio: da elencare
- [ ] Repo del sito v6impresa.it per eventuale integrazione/collegamento

---

## Servizio: Analisi Aziendale — ✅ attivo

Implementato in autonomia (2026-11), metodologia Kairos di v6impresa.it:

- **Intervista**: criticità inserite una alla volta; per ognuna l'app chiede impatto (alto/basso) e prontezza (alta/bassa); navigazione indietro per correzione
- **Matrice di Kairos 2×2**: Impatto × Prontezza → quadranti Kairos / Quick win / Prepara / Non prioritario
- **Piano di intervento** ordinato per priorità dei quadranti
- **Report PDF enterprise** generato lato browser (pdf-lib): intestazione indaco+oro, matrice, piano, disclaimer
- **Certificazione OpenTimestamps** dell'hash del report, **invio email automatico** (PDF + `.ots`), **archivio** in `Analisi {Azienda}`
- Completamente client-side: le criticità aziendali non lasciano il dispositivo se non nell'email scelta dall'utente

---

## Servizio: Business Plan / Project Finance — ✅ attivo

Implementato in autonomia (2026-11), ispirato al servizio project-finance di v6impresa.it:

- **Wizard 5 passi**: investimenti (CAPEX) → orizzonte e finanziamento (equity %, tasso, durata) → ricavi (anno 1, crescita, margine EBITDA) → parametri (WACC, aliquota fiscale) → riepilogo
- **Motore finanziario lato browser**: ammortamento alla francese a rata costante, flussi liberi annuali, **VAN** (sconto al WACC), **TIR** (bisezione), **Payback** interpolato, **DSCR** anno per anno con minimo
- **Giudizio di sostenibilità**: robusto / sostenibile / sotto osservazione / critico in funzione di VAN, TIR vs WACC e DSCR
- **Consigli automatici**: soglie prudenziali DSCR (1 / 1,2 / 1,3), TIR vs WACC, quota equity < 25%, payback oltre il 70% dell'orizzonte
- **Report PDF enterprise**: intestazione indaco+oro, indicatori, tabella flussi annuali, consigli, nota di metodo
- **Certificazione OpenTimestamps** dell'hash del report, **invio email automatico** (PDF + `.ots`), **archivio** in `Business Plan {Progetto}`
- Accetta importi in formato italiano (1.200.000 / 1,2 / € 800.000)

---

## Servizio: Contabilità & Previsionale — ✅ attivo

Implementato in autonomia (2026-11). Fase 1 del piano concordato (contabile leggera + previsionale 12 mesi, Timestral-ready):

- **Prima nota**: movimenti entrate/uscite (data, categoria, importo lordo, IVA %, descrizione) in IndexedDB store `movements`, offline-first, eliminabili, totali automatici
- **Scontrini fotografati**: fotocamera (`capture=environment`), compressione lato browser (max 1600px, JPEG 80%), **OCR tesseract.js** con estrazione totale/data e **suggerimento categoria** (keyword: carburante, ristorazione, utenze, manutenzione…)
- **Allegati fatture**: qualsiasi file fino a 15 MB (PDF, XML, immagini) allegato al movimento; thumbnail in lista, download con un tocco, conteggio giustificativi nel report PDF
- **Previsionale 12 mesi**: ricavi base + crescita mensile, costi fissi + variabili (% ricavi), IVA a saldo, ritardi incasso/pagamento 0–2 mesi
- **Cash flow mensile**: saldo cumulato con cassa minima e mese critico; scenari ottimista/base/prudente (±deviazione % ricavi)
- **Consigli automatici**: copertura necessaria, riserva sottile, EBITDA negativo/contenuto, incassi posticipati, IVA rilevante
- **Report PDF enterprise** indaco/oro + OpenTimestamps + email + archivio `Contabilità {Azienda}`
- **Timestral-ready**: export serie mensile CSV/JSON (`{ds, y}`, orizzonte 12, quantili 0,2/0,5/0,8); endpoint previsionale opzionale → banda 80% (mediana/Q10/Q90)
- **Import FatturaPA XML**: lettura cedente/numero/data/ImportoTotaleDocumento/aliquota da `DatiRiepilogo`, registrazione automatica come uscita con XML allegato e categoria suggerita; `.p7m` non sbustato (documentato)
- **Import estratto conto CSV**: rilevamento delimitatore (`;` `,` tab) e colonne (data `gg/mm/aaaa` o ISO, importo con segno, descrizione colonna più lunga); **riconciliazione** con movimenti esistenti (importo ±0,01 e data ±3 giorni) e registrazione selettiva delle righe nuove
- **Export ZIP commercialista**: `Contabilita-{azienda}/{AAAA-MM}/` con tutti gli allegati mensili + `_prospetto.csv` (data;tipo;categoria;importo;iva;descrizione;giustificativo)
- **Relazione giustificativa spese**: PDF enterprise con dettaglio spese, giustificativo sì/no, classe di deducibilità e riepilogo per classe
- **Scadenze & calendario**: versamenti IVA dal previsionale (16 del mese successivo), acconti IRES/IRAP (30/6, 30/11), appuntamenti manuali (`contab-events`), link Google Calendar per evento ed export `.ics` singolo
- **Consulente fiscale**: regole di deducibilità allineate a `erpv6_accounting/data/deduction_rules.xml` della piattaforma (office_supplies 100% max 5.000, training 100% max 10.000, meals 75% max 4.000, vehicles 20% max 20.000, branding 100% max 3.000, technology 100% max 15.000, travel 100% max 8.000, IRES 24%); badge per movimento, spese senza giustificativo evidenziate, suggerimenti di registrazione per massimizzare il vantaggio fiscale

- **Backup & ripristino dati**: export/import JSON completo (PDF, archivio, movimenti con allegati in base64, impostazioni) da Impostazioni
- **Test e CI**: suite permanente `tests/run-tests.js` (57 test senza dipendenze) + GitHub Actions su push/PR

### Fase 3 — collegamento Odoo (futura)
- Il modulo `erpv6_accounting` della piattaforma espone già `/api/v6/accounting/*` (`prediction`, `suggestions`, `assets`, `dashboard`) e il modello `erpv6.fiscal.prediction` (IVA/IRES/IRAP previste, Kairos score 5–15)
- Il servizio PWA non duplica l'ERP: prima nota rapida + previsione; contabilità ufficiale e liquidazioni restano su Odoo
- Sync prevista: export CSV compatibile `account.move`, poi POST verso gateway `/api/v1/*` con JWT magic-link; il previsionale PWA può ricevere la banda probabilistica da Timestral self-hosted (pesi open, CPU)

### Aperto
- [ ] Mapping piano dei conti PWA ↔ Odoo (account code, journal)
- [ ] Accessi/CORS del gateway Odoo per la sync
- [ ] Servizio Python Timestral (modello 5M/28M, CPU) o uso del backend V6
