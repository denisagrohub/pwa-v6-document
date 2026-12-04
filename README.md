# PDF Compilatore — PWA

App web installabile su Android che:
1. Carica i **PDF compilabili** (AcroForm) e li tiene in memoria (IndexedDB), anche offline.
2. Individua i **campi vuoti** e pone le domande **una alla volta**, aspettando la risposta (testo, sì/no o scelta tra opzioni).
3. Precompila le risposte note dai **dati predefiniti** (nome, email, telefono, …) modificabili.
4. Compila i PDF, prepara l'**email** (destinatario, oggetto, messaggio) e la **invia automaticamente** con i PDF allegati tramite un piccolo server SMTP.
5. Se i PDF contengono **campi firma**, chiede la firma touchscreen (signature_pad) e la inserisce nei campi.
6. **Certificazione blockchain** gratuita con OpenTimestamps: hash SHA-256 dei PDF ancorato su Bitcoin, prova `.ots` allegata all'email e salvata nell'archivio.

## Struttura

```
index.html / styles.css / app.js / sw.js   → la PWA (vanilla JS + pdf-lib)
manifest.webmanifest, icons/               → installabile sulla home screen
server/                                    → backend Node.js (nodemailer) per l'invio automatico
```

## Avvio in locale

```bash
cd server
cp .env.example .env        # compila i dati SMTP
npm install
npm start                   # http://localhost:8787
```

Il server serve anche i file statici della PWA: un solo processo, nessun CORS da configurare.

## Installazione su Android

1. Pubblica l'app in HTTPS (vedi sotto).
2. Apri l'URL con Chrome su Android → menu ⋮ → **Aggiungi alla schermata Home**.
3. L'app si apre a schermo intero e funziona anche offline (service worker); solo l'invio email richiede rete.

## Configurazione SMTP

Gestita interamente dal server con variabili d'ambiente (vedi `server/.env.example`). Le credenziali non toccano mai il client.

**Register.it**: host `authsmtp.securemail.pro`, porta `465` SSL, username = indirizzo della casella (o `smtp@tuodominio.it` con gli Invii aggiuntivi). Base: 50 invii/giorno per casella, estendibile con il servizio Invii aggiuntivi.

**Gmail**: attiva la verifica in due passaggi e crea una **password per app**.

## Server gratuito (Render)

Sul free tier di Render il server si "addormenta" dopo ~15 minuti di inattività. L'app è pronta: alla apertura mostra lo stato del server (🟢 pronto / 🟡 in standby) e, al primo invio, un caricatore animato mentre il server si risveglia (fino a ~90 secondi), poi completa l'invio da sola.

## Deployment

Qualsiasi host Node (Render, Railway, Fly.io, VPS) va bene:

- avvia `server/` con `npm start` e le variabili d'ambiente SMTP;
- il server espone `GET /api/health` (diagnostica) e `POST /api/send`.

Se preferisci servire la PWA da un host statico separato (GitHub Pages, Netlify), imposta in **Impostazioni → URL API** l'indirizzo del server (es. `https://mioserver.example/api`).

## Firma e certificazione blockchain

**Firma**: se un PDF contiene campi firma reali (`/Sig`), dopo le domande l'app mostra la schermata *Firma* dove si disegna la firma col dito (libreria open source [signature_pad](https://github.com/szimek/signature_pad)). Se il documento ha **più firmatari** (campi con nomi diversi, es. "FirmaCliente" e "FirmaDirettore"), l'app chiede una firma per ciascuno, una alla volta, mostrando il nome del campo; con "Usa questa firma anche per i campi successivi" si riapplica la stessa firma a tutti. Ogni firma viene ritagliata, salvata sul dispositivo e inserita nel rettangolo del suo campo. Disattivabile da **Impostazioni → Firma e certificazione**.

**Blockchain (OpenTimestamps)**: al momento dell'invio, per ogni PDF viene calcolato l'hash SHA-256 e inviato ai calendari pubblici gratuiti di [OpenTimestamps](https://opentimestamps.org), che lo ancorano su Bitcoin. L'email contiene gli hash e la prova `.ots` allegata; la prova si completa entro poche ore e si verifica gratuitamente su [opentimestamps.org/verify](https://opentimestamps.org/verify) caricando PDF + `.ots`.

⚠️ Nota onesta: OpenTimestamps certifica che il file **esisteva ed era identico** in quella data (integrità + data certa). **Non** è una firma digitale legale (PAdES/CADES): per quella serve un certificato qualificato (es. firma con CNS/firma remota Aruba, InfoCert, ecc.).

## Servizi (home stile iOS)

La home mostra una **griglia di icone** (stile iOS) con i servizi attivi. In **Impostazioni → Servizi attivi** scegli quali icone mostrare. Il primo servizio è **PDF Compilatore** (tocca l'icona per andare ai moduli); altri servizi (firma remota, scansione, rubrica) sono già predisposti come "in arrivo" e verranno attivati uno alla volta.

## Contabilità & Previsionale (12 mesi)

Quarto servizio attivo nell'hub, pensato per il collegamento futuro alla piattaforma V6 (Odoo, `erpv6_accounting`):

1. **Prima nota in mobilità**: entrate/uscite con data, categoria, importo lordo, IVA % e descrizione; salvate in IndexedDB (offline), eliminabili, con totali automatici.
2. **📷 Scontrini fotografati**: scatta la foto dello scontrino; l'app la comprime, esegue **OCR (tesseract.js)** e legge **totale e data** in automatico, suggerendo anche la **categoria** (carburante, ristorazione, utenze…). Il resto si corregge a mano.
3. **📎 Fatture e allegati**: qualsiasi file (PDF, XML FatturaPA, immagini fino a 15 MB) può essere allegato al movimento; thumbnail nella lista, download con un tocco, conteggio giustificativi nel report PDF.
4. **Previsionale a 12 mesi**: ricavi base mensili + crescita, costi fissi e variabili (% ricavi), IVA a saldo, **ritardi di incasso e pagamento** (0–2 mesi).
5. **Cash flow mese per mese**: ricavi, incassi, costi, pagamenti, IVA versata e saldo di cassa cumulato, con **cassa minima** e mese critico evidenziati.
6. **Scenari** ottimista / base / prudente (± deviazione % sui ricavi): cassa minima e finale per ciascuno.
7. **Giudizio e consigli automatici**: copertura necessaria se la cassa va sotto zero, allerte su EBITDA, riserva sottile, incassi posticipati, IVA rilevante.
8. **Report PDF enterprise** (indaco/oro) con conteggio giustificativi + OpenTimestamps + invio email con `.ots` + archivio in `Contabilità {Azienda}`.
9. **Serie Timestral-ready**: export CSV/JSON della serie mensile (schema `{ds, y}`, orizzonte 12) per modelli di previsione probabilistici; campo **endpoint previsionale opzionale** che invia la serie e mostra la banda dell'80% (mediana/Q10/Q90) quando collegato a un motore Timestral (Fase 3).
10. **📥 Import FatturaPA ed estratto conto**: le fatture elettroniche XML vengono lette (cedente, numero, data, totale, aliquota IVA) e registrate automaticamente come uscita con XML allegato; gli estratti conto CSV (delimitatore rilevato, formati data italiani e inglesi) vengono **riconciliati** con i movimenti esistenti (stesso importo ±0,01 e data ±3 giorni) e le righe nuove si registrano con checkbox. Le fatture firmate `.p7m` vanno sbustate prima.
11. **🗜️ Export ZIP commercialista**: uno ZIP con una cartella per mese (`AAAA-MM`) contenente tutti i giustificativi allegati e il prospetto riepilogativo CSV (data, tipo, categoria, importo, IVA, descrizione, giustificativo).
12. **📄 Relazione giustificativa spese**: PDF enterprise con dettaglio di ogni spesa, presenza del giustificativo e **classe di deducibilità**, riepilogo per classe (interamente / parzialmente / non deducibile) e suggerimenti del consulente fiscale.
13. **🔔 Scadenze & calendario**: versamenti IVA generati dal previsionale (16 del mese successivo), acconti IRES/IRAP (30 giugno e 30 novembre) e appuntamenti manuali; ogni scadenza ha un link **Google Calendar** e tutto l'elenco si esporta in **`.ics`**.
14. **🧠 Consulente fiscale**: classifica ogni spesa secondo regole allineate alle regole di deduzione della piattaforma V6 (ufficio 100% max 5.000, formazione 100% max 10.000, pasti 75% max 4.000, carburante 20%, interessi 50%, imposte 0%…), evidenzia le spese senza giustificativo e suggerisce come registrare per massimizzare il vantaggio fiscale.

Attivabile/disattivabile da **Impostazioni → Servizi attivi**.

## Profilo Azienda (Data Core)

Il **secondo piano dell'hub** ("Gestione azienda") si apre con il Profilo Azienda: l'anagrafica unica che tutti i servizi leggono invece di far ridigitare gli stessi dati. Strutturato per la futura sincronizzazione con Odoo (`res.company`/`res.partner`):

1. **Dati azienda**: ragione sociale, P.IVA, sede, settore/ATECO, email, telefono e destinatario predefinito dei report. Magazzino e contabilità precompilano i loro campi dal profilo (che resta la fonte primaria).
2. **Clienti & fornitori**: rubrica unica con P.IVA, email, termini di pagamento e note; i **clienti** si propongono con l'autocompletamento nel destinatario DDT, nelle riserve materiale e nell'Analisi Aziendale; i **fornitori** nell'anagrafica articoli.
3. **Contesto di lavoro**: il "cliente corrente" precompila l'Analisi Aziendale — così i servizi di **Studio & consulenza** (Analisi, Business Plan, Cassetto Fiscale) lavorano sui clienti, distinti dalla gestione della propria azienda.
4. Incluso nel backup/ripristino insieme a tutti gli altri dati.

L'hub è organizzato in **tre piani**: Gestione azienda (Profilo, Contabilità, Magazzino), Studio & consulenza (Analisi, Business Plan, Cassetto Fiscale in arrivo), Strumenti (PDF Compilatore, Telefonia IP). Ogni piano si attiva/disattiva da Impostazioni → Servizi attivi.

## Magazzino & DDT

Quinto servizio attivo nell'hub, autonomo e allineato ai concetti di `stock.quant`/`stock.move` di Odoo per il futuro collegamento:

1. **Articoli**: codice, descrizione, categoria, unità di misura, costo, prezzo di vendita, IVA e scorta minima.
2. **Giacenze**: calcolate sui movimenti (carico +, scarico −, rettifiche d'inventario) con badge di stato 🟢 disponibile / 🟡 sotto scorta minima / 🔴 esaurito.
3. **Movimenti**: carico, scarico e inventario (basta la quantità conteggiata: la rettifica viene calcolata), con motivo, documento di riferimento e allegati (foto/file fino a 15 MB, immagini ridimensionate). Il carico può registrarsi in automatico anche in **prima nota** (uscita, materia prima).
4. **DDT (D.P.R. 472/96)**: numero progressivo automatico, mittente/destinatario con P.IVA e indirizzo, causale del trasporto, aspetto dei beni, numero colli, righe articolo con quantità e IVA, note.
5. **PDF enterprise**: il DDT viene generato in PDF con tutti i campi obbligatori del D.P.R. 472/96 (progressivo, data, parti, descrizione e quantità dei beni, causale, aspetto, colli), tabella zebra indaco/oro e firme mittente/vettore/destinatario.
6. **Certificazione e invio**: OpenTimestamps (`.ots`), invio email via SMTP e archivio in `Magazzino DDT {Azienda}`.
7. **Integrazione contabile opzionale**: il totale del DDT può registrarsi in prima nota (entrata, vendite) con un tocco.
8. **Più magazzini**: deposito, punto vendita, cantiere… ogni giacenza e movimento è per magazzino (magazzino attivo selezionabile, totale complessivo sempre visibile).
9. **Ubicazioni**: ogni articolo ha ubicazione (scaffale/cella), mostrata in anagrafica, giacenze ed etichette.
10. **📥 Carico automatico da fattura fornitore**: importa una FatturaPA XML e le righe di dettaglio diventano articoli (se nuovi, con costo, IVA e codice a barre automatici) e movimenti di carico con le quantità della fattura; registrazione opzionale in prima nota del totale.
11. **🏷 Etichette & codici a barre**: EAN-13 automatico per articolo (intervallo interno 2xx con cifra di controllo ISO), etichette PDF A4 (3 × 8 per foglio) con nome, ubicazione, prezzo e barcode stampabile ([JsBarcode](https://github.com/lindell/JsBarcode), MIT).
12. **📩 Riserva materiale da preventivo**: le righe di un preventivo/acquisizione riservano la quantità necessaria per un cliente (con riferimento e data); le giacenze mostrano *riservati → disponibili* e il badge di stato tiene conto della disponibilità reale (giacenza − riservato). Ogni riserva si evada con un tocco (scarico automatico) o si rilascia.
13. **📤 Scarico automatico da fattura in uscita**: importando una FatturaPA di vendita, le righe registrano i movimenti di scarico degli articoli già presenti (quelli inesistenti vengono segnalati) e il totale può registrarsi in prima nota (entrata, vendite).
14. **📉 Riordino automatico**: gli articoli sotto scorta *disponibile* (giacenza − riservato) vengono raggruppati per fornitore; per ogni fornitore il sistema genera un ordine in PDF enterprise (con formula di calcolo esplicita `min×2 − disponibile`, minimo `min`) e lo invia via email all'indirizzo del fornitore, con OpenTimestamps e archivio in `Magazzino Ordini {Azienda}`.
15. **📷 Scan da fotocamera**: movimentazione rapida inquadrando il codice a barre — scarico con evasione automatica della riserva attiva e **posizionamento** inquadra l'articolo poi l'etichetta dello scaffale (`LOC:` Code 128, etichette generabili dal selettore tipo). Motore: `BarcodeDetector` nativa (Chrome/Android) con fallback open source [@zxing/library](https://github.com/zxing-js/library) (Apache-2.0) su iOS/Safari. Funziona offline.
16. **💹 Analisi prezzi & fornitori**: dallo storico dei carichi — costo ultimo/medio, min–max, trend; confronto tra fornitori con il migliore evidenziato e delta %; prezzo di mercato di riferimento per articolo con badge "sopra/in linea/sotto mercato". Il fornitore viene registrato su ogni carico (anagrafica o fattura FatturaPA).
17. **📊 Analisi margini**: margine € e % per articolo e per categoria, badge 🔴 in perdita / 🟡 margine sottile (< 10%) / 🟢 sano; report PDF enterprise con "Nota di metodo", OpenTimestamps, invio email e archivio `Magazzino Analisi {Azienda}`.
18. **🔮 Previsionale fabbisogno & costi**: consumo medio mensile dagli scarichi degli ultimi 6 mesi, fabbisogno e budget acquisti a 3/6/12 mesi al costo più recente, totale complessivo; export serie mensile **Timestral-ready** (CSV `mese;budget` e JSON `frequency/series/detail`) nello stesso formato del previsionale contabile.

Attivabile/disattivabile da **Impostazioni → Servizi attivi** (magazzino).

## Telefonia IP (Linphone)

Sesto servizio attivo nell'hub: un'icona ☎️ **Telefonia IP** che apre l'app open source [Linphone](https://www.linphone.org/) tramite deep-link `linphone://` (chiamate VoIP verso numeri di rete fissa/mobile e altri account SIP). Se l'app non è installata, dopo un attimo l'hub mostra un suggerimento per installarla. Nessun dato passa dalla nostra infrastruttura: la telefonata resta nell'app dedicata.

## Architettura

App 100% client-side, nessun framework e nessun build step: JavaScript vanilla organizzato in **moduli ES** in `js/`:

| Modulo | Contenuto |
|---|---|
| `js/core.js` | Stato, helper, impostazioni, tema/logo, loader, server di invio |
| `js/db.js` | IndexedDB (PDF, archivio, movimenti) |
| `js/services.js` | Hub servizi, home, schermata impostazioni |
| `js/compilatore.js` | PDF Compilatore: domande, firma, invio email, archivio |
| `js/analisi.js` | Analisi Aziendale (Matrice di Kairos) |
| `js/bp.js` | Business Plan / Project Finance |
| `js/contab.js` | Contabilità & Previsionale 12 mesi |
| `js/contab-extra.js` | Import FatturaPA/CSV, ZIP commercialista, relazione spese, scadenze, consulente fiscale |
| `js/magazzino.js` | Magazzino & DDT: articoli, giacenze, movimenti, documento di trasporto |
| `js/backup.js` | Backup e ripristino dati |
| `js/main.js` | Punto di ingresso: binding UI e avvio |

Il service worker precarica tutti i moduli, così l'app resta completamente offline. Le librerie PDF/firma/OCR (pdf-lib, signature_pad, tesseract.js, jszip) vengono caricate da CDN solo quando servite.

## Qualità e manutenzione

- **Test**: `node tests/run-tests.js` esegue 134 test (sintassi di tutti i moduli ES + funzionalità reali estratte da `js/`: parser scontrini, motore previsionale, motore finanziario, FatturaPA, CSV banca con riconciliazione, consulente fiscale, scadenze/ICS, roundtrip backup, magazzino/DDT, EAN-13, righe fattura, riserve e riordino, prezzi/fornitori, margini, previsionale fabbisogno, profilo azienda). Nessuna dipendenza, gira con Node ≥ 18.
- **CI**: GitHub Actions (`.github/workflows/ci.yml`) esegue la suite a ogni push su `main` e a ogni pull request.
- **Backup dati**: da **Impostazioni → Backup & ripristino dati** si esporta tutto (PDF compilati, archivio progetti, movimenti contabili, articoli e movimenti di magazzino, DDT — con allegati, impostazioni) in un file JSON con allegati in base64; il ripristino sostituisce i dati attuali dopo conferma. Utile per cambio dispositivo e copia di sicurezza periodica.

## Business Plan / Project Finance

Terzo servizio attivo nell'hub, ispirato a [v6impresa.it/project-finance](https://www.v6impresa.it/project-finance). Wizard guidato in 5 passi:

1. **Investimenti (CAPEX)**: righe descrizione + importo, totale automatico
2. **Orizzonte e finanziamento**: anni del piano, quota capitale proprio, tasso e durata del finanziamento
3. **Ricavi**: ricavi anno 1, crescita annua, margine EBITDA
4. **Parametri**: WACC e aliquota fiscale
5. **Riepilogo** e calcolo

Risultato: giudizio di sostenibilità (✅ robusto / 🟢 sostenibile / 🟡 sotto osservazione / 🔴 critico), **KPI** (VAN, TIR, Payback, DSCR minimo, struttura finanziaria), **tabella dei flussi annuali** e **consigli automatici** (es. DSCR < 1,2 → allungare le rate o aumentare l'equity). Report PDF enterprise (indaco/oro) generato nel browser, certificazione OpenTimestamps, invio email con prova `.ots` e archivio in `Business Plan {Progetto}`.

Attivabile/disattivabile da **Impostazioni → Servizi attivi**.

## Analisi Aziendale (Matrice di Kairos)

Secondo servizio attivo nell'hub. Percorso completamente autonomo, ispirato alla metodologia di [v6impresa.it/analisi-aziendale](https://www.v6impresa.it/analisi-aziendale):

1. **Intervista guidata**: si inserisce il nome dell'azienda e l'app pone le criticità **una domanda alla volta** (testo libero), poi per ciascuna chiede **impatto** (alto/basso) e **prontezza** (alta/bassa), con possibilità di tornare indietro.
2. **Matrice di Kairos**: le criticità vengono classificate in una matrice 2×2 Impatto × Prontezza:
   - 🟣 **Kairos** (alto impatto + alta prontezza) → agire subito
   - 🟡 **Quick win** (basso impatto + alta prontezza) → facile, immediato
   - 🔵 **Prepara** (alto impatto + bassa prontezza) → pianificare
   - ⚪ **Non prioritario** (basso impatto + bassa prontezza) → monitorare
3. **Piano di intervento**: elenco numerato ordinato per priorità (Kairos → Quick win → Prepara → Non prioritario).
4. **Report PDF enterprise**: intestazione indaco + riga oro, matrice 2×2, piano d'azione, disclaimer; generato nel browser con pdf-lib.
5. **Certificazione OpenTimestamps** dell'hash del report + **invio email automatico** con PDF e prova `.ots` allegati.
6. **Archivio** nella cartella di progetto `Analisi {Azienda}`.

Attivabile/disattivabile da **Impostazioni → Servizi attivi**.

## Archivio per progetto

Ogni invio viene salvato in IndexedDB nella **cartella del progetto** scelto in home (es. "Cliente Rossi — 2025"). Dall'archivio puoi rivedere data/ora, stato di invio, scaricare o ricondividere i PDF e le prove `.ots`, oppure eliminare la sessione.

## Fallback senza server

Se il server non è raggiungibile, l'app propone la **condivisione Android** (Web Share API) del PDF compilato o, in alternativa, scarica i PDF e apre l'app email con destinatario/oggetto/testo pronti.

## Limiti noti

- I PDF devono avere **campi modulo** (AcroForm): i PDF scannerizzati o pieni di testo libero non sono compilabili automaticamente.
- La firma viene inserita solo nei **campi firma widget reali** (`/Sig`): campi con lo stesso nome condividono la stessa firma; non c'è trascinamento libero del timbro, e l'immagine della firma non è una firma crittografica PAdES.
- La prova OpenTimestamps si completa entro qualche ora: subito dopo l'invio il file `.ots` è "pending" e la verifica diventa valida dopo l'ancoraggio Bitcoin.
