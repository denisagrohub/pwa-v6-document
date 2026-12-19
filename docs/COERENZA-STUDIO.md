# Coerenza documentale V6crediti — workflow Studio

## Scopo e limiti

Il progetto `studio/coerenza-documentale/` implementa un workflow Mistral Studio a passaggi fissi. Il modello estrae campi e legge note libere; i confronti delle 17 regole sono codice deterministico sull’insieme dei campi di tutti i batch. Il sistema segnala, non giudica la conformità fiscale.

Non sono presenti agent autonomi, schedule, trigger o invii al cedente/acquirente. Ogni esito resta `in_attesa_validazione` fino all'approvazione o al respingimento dell'operatore.

## Data flow e cosa passa dal modello oltre l'OCR

| Passaggio | Dato trattato | Destinazione |
| --- | --- | --- |
| Lettura V6 | Pratica, KYC, riferimenti file, SHA-256, voce, entry archivio | API V6 autenticata, dentro l'attività del worker |
| Download documento | PDF/immagine o payload estratto da `.p7m` | Solo attività worker; non nel payload della workflow execution |
| OCR | File grezzo | Modello: Mistral `POST /v1/ocr` su `api.eu.mistral.ai`, con fallback V6. Locale: prima testo digitale PDF pagina per pagina, poi Tesseract V6 solo sulle pagine senza testo tramite `/api/app/gestione/ocr?modalita=locale` |
| Estrazione campi, oltre OCR | Markdown delle pagine OCR, note libere, nome/tipo/voce documento e contesto richiesto | Modello: `POST /v1/chat/completions` EU. Locale: `LocalExtractor` a regole, senza modello esterno |
| Confronti | Campi normalizzati di tutti i batch | Codice nel worker, nessuna decisione del modello |
| Risultato | JSON degli esiti, fonti, controlli non eseguibili e bozza report | API V6 autenticata; approvato poi dall'operatore con signal |

Il modello di estrazione **non riceve** PDF/immagini grezzi, base64 dei documenti, token V6 o l'intero archivio della pratica. Riceve solo il testo OCR e i metadati minimi necessari all'estrazione. I test `test_clients.py` verificano questo vincolo.

## `.p7m`, ZIP e RAR

- Il parser DER estrae il payload PDF dai `.p7m` CAdES e lo invia all'OCR. L'estrazione non equivale a validazione crittografica della firma: `verifica_firma` resta `non_eseguita` e il motivo è riportato tra i controlli non eseguibili.
- Se il `.p7m` non contiene un PDF leggibile, il risultato indica il motivo e non inventa campi.
- ZIP/RAR vengono riutilizzati dalla estrazione V6 esistente, fino a 3 livelli e con i limiti V6 di voci/byte decompressi. Gli entry arrivano come riferimenti con `entry`; non vengono inviati come archivio al modello.

## Fallback OCR V6

Il worker prova Mistral OCR e, in caso di chiave mancante o errore, chiama `/api/app/gestione/ocr` sul server V6 con token `V6_DOCUMENTI_TOKEN`. L’endpoint accetta solo PDF/immagini raw fino a 20 MB e restituisce `testo` e `pagineTesto`; il token `V6_COERENZA_TOKEN` resta esclusiva per la scrittura dei risultati. Il server V6 deve avere Tesseract locale attivo (`V6_CREDITI_OCR` non `off`, `V6_OCR_LOCAL` non `off`). Il fallback non cambia l’estrazione dei campi: anche quella richiede un modello Mistral valido o una revisione manuale. Quando il fallback V6 riesce, il costo OCR Mistral non viene generato.

## Modalità locale e conferma operatoria

Con `V6_EXTRACTION_MODE=locale` o `modalita_locale: true` il worker non chiama Mistral. `LocalExtractor` espone la stessa interfaccia di `MistralClient.estrai`: restituisce `campi` e `note` con valore, pagina e frammento; il pipeline assegna il `campo_id`. Visure, CIR, ENEA/asseverazioni/SAL, APE e polizze sono elaborate a regole; contratti, delibere e note di credito producono solo segnali per l’operatore. Gli altri tipi sono marcati non supportati, senza inventare campi.

Il workflow salva subito i candidati. L’operatore conferma o respinge valore, pagina e frammento dalla pagina Coerenza; solo i campi confermati entrano nei confronti. Dopo le conferme il workflow ricalcola le regole e salva i nuovi esiti, quindi richiede l’approvazione separata di ciascun esito. Le decisioni riferite a esiti superati dal ricalcolo sono segnate come non applicate.

Mason è nel set di sviluppo, non è un holdout indipendente. Per misurare l’accuratezza per tipo documento sul futuro holdout serve un ground truth con autore e data compilato manualmente dall’operatore; vedere [mason_accuracy.md](../studio/coerenza-documentale/mason_accuracy.md). Il comando è `PYTHONPATH=src python3 -m coerenza.accuracy RISULTATO.json ATTESO_OPERATORE.json`.

## Catalogo delle 17 regole

| ID | Regola | Esito previsto |
| --- | --- | --- |
| R01 | Titolarità immobile | anomalia |
| R02 | Dati catastali | anomalia |
| R03 | Sub e spesa | anomalia |
| R04 | Ripartizione tra beneficiari | segnalazione |
| R05 | Coerenza delle date | anomalia |
| R06 | Allegati dichiarati | anomalia |
| R07 | Massimale della polizza | anomalia |
| R08 | Coerenza APE | anomalia |
| R09 | Note di credito e storni | segnalazione |
| R10 | Fattura e bonifico | anomalia |
| R11 | Requisito di data dell’opzione | segnalazione |
| R12 | Catena degli importi | anomalia |
| R13 | Validità dei documenti | anomalia |
| R14 | Tipo di bonus | anomalia |
| R15 | Contratti parti private | anomalia |
| R16 | IBAN del cedente | anomalia |
| R17 | Un file, una voce | anomalia |

Ogni esito cita documento, pagina, campo e valore delle fonti. `da_verificare` copre campo illeggibile o pagina mancante. `controlli_non_eseguibili` elenca sempre i controlli non eseguibili e il motivo; assenza di anomalie non significa controllo superato.

I confronti vengono eseguiti dopo tutti i batch, non separatamente per batch. Il test `test_rules_run_on_all_batches_not_single_batch` verifica il confine tra due batch. La classificazione usa la voce V6 e, per le voci generiche, il nome file; i campi della scheda pratica (tipologia, multiutenza e quote annuali) entrano nei confronti R12/R14 con la fonte esplicita «Scheda pratica».

## Set di prova e metriche

- **Set di sviluppo**: Manduca-Salamone, Montegrappa, Marsilio, Sartor e Mason Gino-Silvia, con casi sintetici/anonimizzati derivati dalle richieste dell'acquirente. Mason non è più un holdout indipendente; il test sintetico è `test_mason_development.py`.
- **Holdout finale proposto**: BHR S.r.l. — cassetto 7719 (rate 2027–2029), da validare come pratica distinta solo tramite metadati e senza aprirne i documenti. Se non esiste come pratica separata, si userà una nuova pratica anonimizzata non presente nel development set. L'elenco atteso è compilato separatamente dall'operatore prima dell'esecuzione.
- **Metriche**: recall = attese trovate / attese; falsi allarmi = esiti non presenti nel ground truth; accuratezza citazioni = fonti con documento, pagina, campo e valore completi / fonti totali.
- Gli esiti in più sono elencati in `extra_da_valutare`: un operatore li classifica come anomalie vere o falsi allarmi, senza scartarli automaticamente.

I test inclusi usano dati anonimizzati. I documenti reali non vengono usati senza autorizzazione esplicita del cedente o dati anonimizzati.

## Privacy, regione e conservazione

| Elemento | Dove viene trattato | Conservazione |
| --- | --- | --- |
| Documenti originali V6/Drive | Storage corrente V6; regione non documentata nel repository | Retention storage V6 da verificare e documentare prima dei dati reali |
| Worker managed Studio | Mistral Cloud `nl-north-1`, Paesi Bassi | Input/activity/result della execution secondo i limiti Studio |
| OCR e estrazione campi | Mistral endpoint EU nel modo modello; Tesseract nel server V6 ed estrattore locale nel worker Studio | ZDR per endpoint stateless Mistral se richiesto e attivo; Files API non usato. Nel modo locale il file raw resta nel perimetro V6; il testo OCR transita nel worker Studio ed è incluso nel risultato JSON, senza chiamata al modello |
| Execution Studio | Studio | Retention dichiarata di 30 giorni; cifratura payload configurabile |
| Trace/observability | Studio, separatamente dalle execution | Possono essere conservati anche con ZDR; redaction o disattivazione المطلوبة |
| Risultato JSON e audit V6 | Persistenza V6 | Retention da definire; il risultato può contenere valori e note con dati personali |

ZDR non copre Files API, agent, chat o traces. La cifratura payload non copre automaticamente log e stdout: il worker imposta `OTEL_REDACTION=strict`; se serve eliminare i trace, va disattivata l'observability dell'organizzazione.

### Accordo di trattamento dati

Questo build **non offre un DPA legale** e non dichiara conformità GDPR. Prima dei dati reali serve un accordo controller–processore con Mistral AI e una verifica dei subprocessori, delle regioni, della retention/cancellazione, degli trasferimenti internazionali, degli incident e dei diritti di audit. Va completato con la revisione legale dell'azienda; ZDR da solo non è un DPA. Riferimenti ufficiali: [Data handling OCR](https://docs.mistral.ai/studio/document-processing), [ZDR](https://docs.mistral.ai/admin/monitor-comply/zero-data-retention), [Trust Center](https://trust.mistral.ai/).

## Costo e tempo per pratica

Prezzi pubblici consultati il 19/12/2026: [OCR 4.1](https://docs.mistral.ai/inference/pricing) $4/1.000 pagine; modello di estrazione configurabile `mistral-small-4-0-26-03`, input $0,15/M token e output $0,60/M token. Regional inference può avere una maggiorazione del 10%: va verificata per endpoint e modello.

Formula:

```text
costo = pagine / 1000 × 4 USD
      + token_input / 1.000.000 × 0,15 USD
      + token_output / 1.000.000 × 0,60 USD
```

Esempi illustrativi, non preventivi: assumendo 500 token input e 100 token output per pagina.

| Corpus | OCR | Estrazione stimata | Totale indicativo |
| --- | ---: | ---: | ---: |
| 100 pagine | $0,40 | $0,0135 | circa $0,41 |
| 600 pagine | $2,40 | $0,081 | circa $2,48 |

In modalità locale non vengono generati costi OCR o estrazione Mistral; restano da misurare il calcolo V6/Tesseract e il tempo operatore.

Esclusi nuovi tentativi, maggiorazione regionale, worker/V6 e tempo operatore. Tempo operativo da misurare nella baseline: indicativamente 2–10 minuti per 100 pagine e 10–30 minuti per 600 pagine, più 5–15 minuti di validazione umana. Non è un SLA: la latenza OCR/modello e i nuovi tentativi dipendono dal servizio. Il workflow viene avviato asincrono perché i batch possono superare l’attesa sincrona di Studio.

## Configurazione e test

Copiare `.env.example` e impostare i secret solo in Studio o nell'ambiente del worker. Non committare valori reali.

```bash
cd studio/coerenza-documentale
PYTHONPATH=src python3 -m unittest discover -s tests -v
cd ../../..
node tests/coerenza-studio.js
```

Per il deploy futuro servono pay-as-you-go o Enterprise, Mistral GitHub App sul repository, endpoint V6 HTTPS, token con permessi minimi, ZDR e DPA. **Nessun deploy è stato eseguito in questo build.**
