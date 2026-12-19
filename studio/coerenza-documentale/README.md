# V6 coherence documentale

Workflow Mistral Studio per il secondo livello di due diligence V6crediti: estrazione dei campi, 17 regole deterministiche e validazione operatoria.

## Contenuto

- `src/coerenza/catalog.py`: catalogo R01–R17.
- `src/coerenza/documents.py`: normalizzazione, batch e estrazione PDF dai `.p7m`.
- `src/coerenza/rules.py`: confronti deterministici sull’insieme di tutti i batch.
- `src/coerenza/pipeline.py`: orchestrazione locale, JSON, approvazioni e metriche.
- `src/coerenza/clients.py`: adapter V6 e Mistral con endpoint EU.
- `apps/worker`: workflow, activities, signal `valuta_esito` e query di stato.
- `tests`: test delle regole, pipeline, `.p7m`, adapter e set di sviluppo Mason con dati sintetici.

La documentazione completa, incluse Privacy, DPA, retention e stime costo/tempo, è in `docs/COERENZA-STUDIO.md`.

## Test locali

Non serve installare il SDK per i test del nucleo:

```bash
cd studio/coerenza-documentale
PYTHONPATH=src python3 -m unittest discover -s tests -v
```

Test Node di persistenza V6 e OCR a pagine:

```bash
node tests/coerenza-studio.js
node tests/ocr-studio.js
```

## Configurazione

Copiare `.env.example` e impostare i valori nell'ambiente, mai nel repository:

- `MISTRAL_API_KEY`, `MISTRAL_API_URL=https://api.eu.mistral.ai`: facoltativi in modalità locale.
- `V6_EXTRACTION_MODE=locale` per l’estrattore locale; `modello` per conservare l’estrazione Mistral dopo l’accordo di trattamento dati.
- `DEPLOYMENT_NAME=v6-coerenza-documentale` (Workflows SDK v4).
- `V6_API_URL`, `V6_DOCUMENTI_TOKEN`, `V6_COERENZA_TOKEN`: l’URL deve esporre anche `/api/app/gestione/ocr`; il token di lettura serve per OCR e download, quello di scrittura solo per salvare i risultati.
- `V6_BATCH_DOCUMENTI=10`, `V6_BATCH_PAGINE=200`.
- `V6_ALLOW_REAL_DATA=0` per impostazione predefinita.
- `WORKFLOW_PAYLOAD_KEY` e `OTEL_REDACTION=strict` per la privacy.

L’OCR prova Mistral e, se fallisce o manca la chiave, usa Tesseract V6 tramite `/api/app/gestione/ocr`. Il file viaggia come body raw con limite di 20 MB; il server V6 deve avere l’OCR locale attivo. La risposta conserva `pagineTesto` per le citazioni pagina per pagina. Il token `V6_COERENZA_TOKEN` non è mai usato come fallback per la lettura.

Senza `modalita_test: true` o `autorizzazione_dati_reali: true`, il workflow si ferma prima di leggere la pratica. Per i test usare soltanto dati sintetici o anonimizzati.

## Modalità locale

In modalità locale il worker non chiama Mistral. Per i PDF usa prima il testo digitale pagina per pagina e attiva Tesseract solo sulle pagine senza testo; le immagini passano direttamente all’OCR V6. Il file raw resta sul server V6, mentre il testo OCR transita nel worker Studio ed è incluso nel risultato JSON. `LocalExtractor` espone la stessa interfaccia di `MistralClient.estrai` e produce candidati con `campo_id`, valore, pagina e frammento.

Sono supportate a regole visure, CIR, ENEA/asseverazioni/SAL, APE e polizze. Contratti, delibere e note di credito generano solo segnali da valutare dall’operatore; gli altri tipi sono segnalati come non supportati, senza valori inventati. L’operatore conferma o respinge ogni candidato dalla pagina Coerenza; solo i campi confermati entrano nei confronti delle regole. Il workflow salva i candidati, ricalcola gli esiti dopo le conferme e poi richiede l’approvazione degli esiti.

Mason è nel set di sviluppo, non è un holdout indipendente. Per misurare l’accuratezza sul futuro holdout serve un file JSON con `compilato_da`, `data` e l’elenco atteso compilato manualmente dall’operatore; consulta [mason_accuracy.md](mason_accuracy.md). Il comando è:

```bash
PYTHONPATH=src python3 -m coerenza.accuracy RISULTATO.json ATTESO_OPERATORE.json
```

## Deploy

Non viene eseguito alcun deploy. Per il deployment managed servono pay-as-you-go/Enterprise, Mistral GitHub App, endpoint V6 accessibile con credenziali minime, ZDR e DPA validato dalla revisione legale.
