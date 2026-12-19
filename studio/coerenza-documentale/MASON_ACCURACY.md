# Misura su Mason

La misura confronta i candidati dell’estrattore con un elenco atteso compilato manualmente dall’operatore. Non usa un elenco scritto dall’AI e non compila valori mancanti.

## Ground truth operatoriale

Crea un file JSON fuori dal repository o in una cartella di test riservata con questo schema:

```json
{
  "pratica": "Mason Gino-Silvia",
  "compilato_da": "Nome e cognome dell’operatore",
  "data": "2026-12-19",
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

`compilato_da` e `data` sono obbligatori: senza entrambi il comando si ferma. `pagina` è facoltativa; se presente deve coincidere con la pagina del candidato. L’elenco deve essere compilato prima di eseguire la misura, senza copiare i candidati generati dal sistema.

## Esecuzione

```bash
cd studio/coerenza-documentale
PYTHONPATH=src python3 -m coerenza.accuracy RISULTATO.json ATTESO_OPERATORE.json
```

Il report contiene, per ogni `tipo_documento` e in totale:

- `recall`: attese trovate / attese;
- `accuratezza`: attese trovate / (attese trovate + candidati extra);
- `mancanti` ed `extra_da_valutare`, da rivedere con l’operatore.

I candidati extra non vengono scartati automaticamente: vanno classificati come errori veri o falsi allarmi dall’operatore. Il file di ground truth e i risultati che contengono dati reali non vanno committati.
