CATALOGO_REGOLE = [
    {
        "id": "R01",
        "nome": "Titolarità immobile",
        "campi": ["proprietario_sub", "quota_sub"],
        "documenti": ["visura_catastale", "fattura", "contratto", "atto_provenienza"],
        "esito": "anomalia",
    },
    {
        "id": "R02",
        "nome": "Dati catastali",
        "campi": ["foglio", "particella", "sub"],
        "documenti": ["visura_catastale", "contratto", "cir", "enea"],
        "esito": "anomalia",
    },
    {
        "id": "R03",
        "nome": "Sub e spesa",
        "campi": ["importo_sub"],
        "documenti": ["cir", "enea", "fattura"],
        "esito": "anomalia",
    },
    {
        "id": "R04",
        "nome": "Ripartizione tra beneficiari",
        "campi": ["spesa_beneficiario", "base_ripartizione"],
        "documenti": ["cir", "delibera", "accordo"],
        "esito": "segnalazione",
    },
    {
        "id": "R05",
        "nome": "Coerenza delle date",
        "campi": ["data_delibera", "data_sal", "data_asseverazione", "data_opzione", "data_visto"],
        "documenti": ["verbale", "enea", "cir", "visto", "opzione"],
        "esito": "anomalia",
    },
    {
        "id": "R06",
        "nome": "Allegati dichiarati",
        "campi": ["allegato_dichiarato", "allegato_presente"],
        "documenti": ["asseverazione", "enea", "polizza", "ape", "documento_presente"],
        "esito": "anomalia",
    },
    {
        "id": "R07",
        "nome": "Massimale della polizza",
        "campi": ["massimale_polizza", "importo_lavori"],
        "documenti": ["polizza", "asseverazione", "enea"],
        "esito": "anomalia",
    },
    {
        "id": "R08",
        "nome": "Coerenza APE",
        "campi": ["classe_ape_ante", "classe_ape_post", "data_ape", "sal_riferimento"],
        "documenti": ["ape", "asseverazione", "enea", "sal"],
        "esito": "anomalia",
    },
    {
        "id": "R09",
        "nome": "Note di credito e storni",
        "campi": ["fattura_originaria", "pagamento", "rimborso", "effetto_spese", "nota_credito"],
        "documenti": ["fattura", "nota_credito", "bonifico", "contabile"],
        "esito": "segnalazione",
    },
    {
        "id": "R10",
        "nome": "Fattura e bonifico",
        "campi": ["importo_fattura", "data_fattura", "causale", "codice_fiscale", "importo_bonifico", "data_bonifico", "causale_bonifico"],
        "documenti": ["fattura", "bonifico"],
        "esito": "anomalia",
    },
    {
        "id": "R11",
        "nome": "Requisito di data dell’opzione",
        "campi": ["data_lavoro", "data_fattura", "data_sal", "data_opzione"],
        "documenti": ["fattura", "sal", "enea", "opzione"],
        "esito": "segnalazione",
    },
    {
        "id": "R12",
        "nome": "Catena degli importi",
        "campi": ["importo_anno"],
        "documenti": ["fattura", "sal", "opzione", "cassetto", "pratica"],
        "esito": "anomalia",
    },
    {
        "id": "R13",
        "nome": "Validità dei documenti",
        "campi": ["data_rilascio", "data_scadenza"],
        "documenti": ["visura_camerale", "durc", "visura_protesti", "polizza"],
        "esito": "anomalia",
    },
    {
        "id": "R14",
        "nome": "Tipo di bonus",
        "campi": ["sottotipologia", "multiutenza", "tipo_bonus"],
        "documenti": ["pratica", "cir", "asseverazione", "tabella_millesimi"],
        "esito": "anomalia",
    },
    {
        "id": "R15",
        "nome": "Contratti parti private",
        "campi": ["beneficiario_contratto", "firma_contratto", "particella_contratto", "particella", "foglio", "sub"],
        "documenti": ["contratto", "visura_catastale"],
        "esito": "anomalia",
    },
    {
        "id": "R16",
        "nome": "IBAN del cedente",
        "campi": ["intestatario_iban", "attestazione_bancaria", "ragione_sociale"],
        "documenti": ["iban", "attestazione_bancaria", "visura_camerale"],
        "esito": "anomalia",
    },
    {
        "id": "R17",
        "nome": "Un file, una voce",
        "campi": ["voce_documento", "nome_file", "formato_file"],
        "documenti": ["tutti"],
        "esito": "anomalia",
    },
]

REGOLE_PER_ID = {regola["id"]: regola for regola in CATALOGO_REGOLE}

CAMPI_ESTRAZIONE = sorted({campo for regola in CATALOGO_REGOLE for campo in regola["campi"]})


def catalogo_json():
    return CATALOGO_REGOLE
