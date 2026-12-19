# Mason: set di sviluppo e misura di accuratezza

## Stato della prova

- Mason Gino-Silvia è nel **set di sviluppo**, non è più una prova indipendente o un holdout finale.
- Non è stata completata una misura di accuratezza/recall su documento reale.
- L’elenco atteso deve essere compilato **manualmente dall’operatore**, con autore e data. Non va copiato dai candidati generati dal sistema e non va committato se contiene dati reali.

## Stop sulle esecuzioni su documenti reali

Dopo la richiesta di stop non sono state avviate nuove esecuzioni su documenti reali nel sandbox. I test automatici successivi usano dati sintetici o anonimizzati.

La prova locale precedente usava Python locale e il server V6 di test su `127.0.0.1`; il modello Mistral non è stato chiamato per l’estrazione locale. Il file raw restava nel perimetro del test V6, mentre il testo OCR transitava nel worker Python locale ed entrava nel risultato JSON.

### File Mason eliminati

Sono stati eliminati:

- `/tmp/v6-full-practice-test` (workspace con file estratti, OCR, risultati, store di test e credenziali temporanee);
- `/tmp/v6-cessione-deste.rar`;
- `/tmp/v6-rar-analysis.json`;
- `/tmp/v6-coerenza-authorization.json`;
- `/tmp/v6-mason-final.log`;
- i file `mason-*` in `/tmp/v6-coherence-smoke` e le relative due voci nel manifest.

Non risultano più file temporanei con nome Mason. Non ho effettuato upload o cancellazioni Drive durante questa verifica.

### Cosa è ancora conservato

- `/tmp/v6-coherence-smoke` contiene ancora file delle altre pratiche (Manduca-Salamone, Marsilio e Montegrappa), non toccati perché la richiesta di cancellazione era limitata a Mason. Non saranno usati per nuove esecuzioni finché resta lo stop sui dati reali.
- `/tmp/v6-coerenza-venv` e `/tmp/v6-coerenza-wip-backup` contengono ambiente Python e backup di codice, non il workspace documenti Mason.
- Eventuali esecuzioni o risultati già presenti in Mistral Studio non sono stati cancellati da remoto: serve un inventario separato dell’account e una richiesta di cancellazione esplicita. La conservazione di Studio resta disciplinata dalle impostazioni dell’organizzazione.

## Risultato aggregato Mason (nessun dato personale)

- Documenti associati: **35**.
- OCR: **29 tentativi, 29 riusciti, 0 errori**.
- Candidati finali: **35**, tutti in attesa di conferma operatoria; **0 confermati**.
- Esiti: **0 anomalie**, **0 segnalazioni**, **18 `da_verificare`** (R17).
- Controlli non eseguibili registrati: **62**.

### Controlli letti

- **29** associazioni file/voce lette (R17).
- **1** tipologia bonus letta (R14).

I confronti tra valori estratti non sono stati considerati superati: i 35 candidati erano ancora in attesa di conferma.

### Controlli non eseguibili e motivo

I 62 elementi si suddividono così:

1. **29 errori di estrazione documento**:
   - 10 fatture, 8 bonifici, 4 `documento_presente` e 1 tabella millesimi: tipo non supportato dall’estrattore locale;
   - 3 file `.zip` e 2 file `.rar`: formato non supportato dall’OCR;
   - 1 file oltre il limite OCR di 20 MB.
2. **18 controlli R17**: campo o pagina non leggibile.
3. **15 controlli di regola con dati insufficienti**:
   - R01, R02, R03, R05, R08, R12: campi estratti insufficienti per il confronto;
   - R04: nessuna spesa attribuita a beneficiari estratta;
   - R06: elenco degli allegati dichiarati non estratto;
   - R07: manca `massimale_polizza` o `importo_lavori` nel contesto;
   - R09: documenti sufficienti per leggere le note di credito non disponibili;
   - R10: nessuna coppia fattura/bonifico estratta;
   - R11: data di opzione o date di spesa non estratte;
   - R13: date di rilascio o scadenza non estratte;
   - R15: dati catastali dei contratti non estratti;
   - R16: intestatario IBAN o ragione sociale non estratti.

### Perché i candidati sono passati da 77 a 35

Il primo estrattore locale produceva **42 candidati `importo_sub` con valore vuoto** a causa di un’alternativa regex non raggruppata (`spesa|importo`). La correzione raggruppa l’etichetta e limita `importo_sub` alle righe con sub o beneficiari, evitando anche di etichettare i totali come spese per sub.

Il conteggio è quindi **77 − 42 = 35**. I 35 candidati rimanenti provengono da **5 documenti** e restano subordinati alla conferma dell’operatore.

### Come leggere “29 OCR riusciti su 35 documenti”

Non significa che 29 documenti siano completamente analizzati:

- 6 documenti non sono stati inviati all’OCR per formato o dimensione (3 ZIP, 2 RAR, 1 oltre 20 MB);
- gli altri 29 hanno restituito testo, ma 23 errori di estrazione successivi derivano da tipi non supportati dal `LocalExtractor`;
- i 35 candidati derivano da 5 documenti con campi riconoscibili.

## Proposta di holdout finale

Tra le cinque pratiche note (Manduca-Salamone, Mason, Montegrappa, Marsilio e Sartor) non esiste una mai aperta: tutte compaiono nei test precedenti. Mason entra quindi nel development set.

**Proposta:** BHR S.r.l. — cassetto 7719 (rate 2027–2029), da validare come pratica distinta solo tramite metadati, senza aprirne i documenti. Se non esiste come pratica separata, si userà una nuova pratica anonimizzata non presente nel development set.

Il holdout non verrà eseguito finché non ci saranno l’accordo di trattamento dati, l’autorizzazione registrata e l’elenco atteso compilato manualmente dall’operatore.

## Ground truth operatoriale

Crea un file JSON fuori dal repository o in una cartella di test riservata:

```json
{
  "pratica": "Nome della pratica holdout",
  "compilato_da": "Nome e cognome dell’operatore",
  "data": "AAAA-MM-GG",
  "attese": [
    {
      "documento_id": "id-del-documento-nella-pratica",
      "tipo_documento": "cir",
      "campo": "importo_sub",
      "valore": "110861.00",
      "pagina": 1
    }
  ]
}
```

`compilato_da` e `data` sono obbligatori. `pagina` è facoltativa; se presente deve coincidere con la pagina del candidato.

## Esecuzione della misura

```bash
cd studio/coerenza-documentale
PYTHONPATH=src python3 -m coerenza.accuracy RISULTATO.json ATTESO_OPERATORE.json
```

Il report contiene, per ogni `tipo_documento` e in totale:

- `recall`: attese trovate / attese;
- `accuratezza`: attese trovate / (attese trovate + candidati extra);
- `mancanti` ed `extra_da_valutare`, da rivedere con l’operatore.

I candidati extra non vengono scartati automaticamente: vanno classificati come errori veri o falsi allarmi dall’operatore.
