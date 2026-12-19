import copy
import hashlib
import json
import re

from .documents import crea_batch, documento_publico, normalizza_pagine, prepara_documento
from .rules import valuta_regole


PAROLE_NOTA_CREDITO = re.compile(r"nota\s+di\s+credito|storno|rimbors", re.IGNORECASE)


def autorizza_dati(input_dati, ambiente=None):
    input_dati = input_dati or {}
    ambiente = ambiente or {}
    if input_dati.get("modalita_test") is True:
        return True
    if input_dati.get("autorizzazione_dati_reali") is True:
        return True
    return ambiente.get("V6_ALLOW_REAL_DATA") == "1"


def _chiama_extractor(extractor, documento):
    if hasattr(extractor, "estrai"):
        return extractor.estrai(documento)
    return extractor(documento)


def _pagina_valore(valore, default=None):
    if isinstance(valore, dict):
        return valore.get("numero", valore.get("index", default))
    return valore if valore is not None else default


def _con_conferma(osservazione, richiede_conferma=False, origine="estratto"):
    risultato = dict(osservazione)
    risultato["origine"] = origine
    risultato["frammento"] = str(risultato.get("frammento") or risultato.get("contesto") or "")
    risultato["richiede_conferma"] = True if richiede_conferma else False
    risultato["stato_conferma"] = "in_attesa" if richiede_conferma else "non_richiesta"
    chiave = json.dumps([
        risultato.get("documento_id"),
        risultato.get("documento"),
        risultato.get("sha256"),
        risultato.get("voce"),
        risultato.get("campo"),
        risultato.get("pagina"),
        risultato.get("valore"),
        risultato.get("contesto"),
        risultato.get("frammento"),
    ], ensure_ascii=False, sort_keys=True, default=str)
    risultato["campo_id"] = hashlib.sha256(chiave.encode("utf-8")).hexdigest()[:20]
    return risultato


def _oss_per_regole(osservazioni, modalita_locale):
    if not modalita_locale:
        return list(osservazioni)
    return [
        oss for oss in osservazioni
        if not oss.get("richiede_conferma") or oss.get("stato_conferma") == "confermato"
    ]


def _campi_in_attesa(osservazioni):
    return [
        oss for oss in osservazioni
        if oss.get("richiede_conferma") and oss.get("stato_conferma") == "in_attesa"
    ]


def _segnalazioni_operatore(osservazioni):
    return [
        oss for oss in osservazioni
        if oss.get("origine") == "nota" and oss.get("campo") in {"segnalazione_operatore", "nota_credito"}
    ]


def _osservazione_base(documento, elemento):
    if not isinstance(elemento, dict):
        return None
    fonte = elemento.get("fonte") if isinstance(elemento.get("fonte"), dict) else {}
    campo = elemento.get("campo")
    if not campo or ("valore" not in elemento and "valore" not in fonte):
        return None
    valore = elemento["valore"] if "valore" in elemento else fonte["valore"]
    pagina = _pagina_valore(
        elemento.get("pagina", elemento.get("pagina_numero", fonte.get("pagina"))),
        documento["pagine"][0]["numero"] if documento.get("pagine") else None,
    )
    return _con_conferma({
        "campo": campo,
        "valore": valore,
        "pagina": pagina,
        "contesto": str(elemento.get("contesto", fonte.get("contesto", documento.get("contesto", ""))) or ""),
        "frammento": str(elemento.get("frammento", fonte.get("frammento", "")) or ""),
        "documento_id": documento.get("id") or documento.get("nome"),
        "documento": documento.get("nome"),
        "sha256": documento.get("sha256"),
        "tipo_documento": documento.get("tipo_documento"),
        "voce": documento.get("voce"),
    }, elemento.get("richiede_conferma") is True, "estratto")


def _note_lette(documento, note):
    pubblico = []
    oss = []
    for nota in note or []:
        if isinstance(nota, str):
            nota = {"testo": nota}
        if not isinstance(nota, dict):
            continue
        testo = str(nota.get("testo", nota.get("nota", "")) or "")
        pagina = _pagina_valore(
            nota.get("pagina", nota.get("pagina_numero")),
            documento["pagine"][0]["numero"] if documento.get("pagine") else None,
        )
        richiede = nota.get("richiede_conferma") is True
        base = {
            "documento_id": documento.get("id") or documento.get("nome"),
            "documento": documento.get("nome"),
            "sha256": documento.get("sha256"),
            "tipo_documento": documento.get("tipo_documento"),
            "pagina": pagina,
            "testo": testo,
            "frammento": str(nota.get("frammento") or testo),
            "richiede_conferma": richiede,
            "stato_conferma": "in_attesa" if richiede else "non_richiesta",
            "segnalazione": nota.get("segnalazione"),
        }
        pubblico.append(base)
        segnalazione = nota.get("segnalazione")
        if segnalazione == "nota_credito" or (not segnalazione and PAROLE_NOTA_CREDITO.search(testo)):
            campo = "nota_credito"
        else:
            campo = "segnalazione_operatore"
        oss.append(_con_conferma({
            "campo": campo,
            "valore": testo,
            "pagina": pagina,
            "contesto": nota.get("contesto", ""),
            "frammento": base["frammento"],
            "documento_id": base["documento_id"],
            "documento": base["documento"],
            "sha256": base["sha256"],
            "tipo_documento": base["tipo_documento"],
            "voce": documento.get("voce"),
            "segnalazione": nota.get("segnalazione"),
        }, richiede, "nota"))
    return pubblico, oss


def _metadati_file(documento):
    pagina = documento["pagine"][0]["numero"] if documento.get("pagine") else None
    base = {
        "pagina": pagina,
        "contesto": "file",
        "documento_id": documento.get("id") or documento.get("nome"),
        "documento": documento.get("nome"),
        "sha256": documento.get("sha256"),
        "tipo_documento": documento.get("tipo_documento"),
        "voce": documento.get("voce"),
    }
    return [
        _con_conferma(dict(base, campo="voce_documento", valore=documento.get("voce") or "non_associata"), False, "metadati"),
        _con_conferma(dict(base, campo="nome_file", valore=documento.get("nome", "")), False, "metadati"),
        _con_conferma(dict(base, campo="formato_file", valore=documento.get("formato") or str(documento.get("nome", "")).rsplit(".", 1)[-1]), False, "metadati"),
    ]


def _osservazioni_pratica(pratica):
    base = {
        "pagina": "scheda",
        "contesto": "",
        "documento_id": "pratica:" + str(pratica.get("pratica_id") or pratica.get("id") or "sconosciuta"),
        "documento": "Scheda pratica",
        "sha256": None,
        "tipo_documento": "pratica",
        "voce": None,
    }
    observations = []
    sottotipologia = pratica.get("sottotipologia")
    tipo_bonus = pratica.get("tipo_bonus")
    if not tipo_bonus and not sottotipologia:
        tipo_bonus = pratica.get("tipologia")
    for campo, valore in (
        ("sottotipologia", sottotipologia),
        ("tipo_bonus", tipo_bonus),
        ("multiutenza", pratica.get("multiutenza")),
    ):
        if valore is not None:
            observations.append(dict(base, campo=campo, valore=valore))
    for quota in pratica.get("quote", []) or []:
        if not isinstance(quota, dict) or quota.get("anno") is None:
            continue
        importo = quota.get("importoNominale")
        if importo is None:
            importo = quota.get("importoCedibile")
        if importo is not None:
            observations.append(dict(base, campo="importo_anno", valore=importo, contesto=str(quota["anno"])))
    return [_con_conferma(osservazione, False, "pratica") for osservazione in observations]


def _errori(documento, motivo):
    return [{
        "regola": None,
        "nome": "Estrazione documento",
        "motivo": motivo,
        "documento": documento.get("nome"),
        "fonti": [documento_publico(documento)],
    }]


def elaborare(pratica, extractor, ocr_callback=None, max_documenti=10, max_pagine=200):
    documenti = [prepara_documento(documento, ocr_callback) for documento in pratica.get("documenti", [])]
    for documento in documenti:
        if not documento.get("pagine") and documento.get("contenuto") and ocr_callback:
            try:
                documento["pagine"] = normalizza_pagine(ocr_callback(documento["contenuto"], documento.get("nome", "documento")))
            except Exception as exc:
                documento["errore_estrazione"] = f"OCR non riuscito: {exc}"
    oss = []
    note_lette = []
    errori_estrazione = []
    for documento in documenti:
        if documento.get("errore_estrazione"):
            errori_estrazione.extend(_errori(documento, documento["errore_estrazione"]))
        oss.extend(_metadati_file(documento))
    batch = crea_batch(documenti, max_documenti=max_documenti, max_pagine=max_pagine)
    for gruppo in batch:
        for documento in gruppo:
            if not documento.get("pagine"):
                if not documento.get("errore_estrazione"):
                    errori_estrazione.extend(_errori(documento, "nessun testo OCR disponibile"))
                continue
            try:
                risultato = _chiama_extractor(extractor, documento) or {}
                if isinstance(risultato, list):
                    risultato = {"campi": risultato}
                elementi = risultato.get("campi", risultato.get("campi_estratti", []))
                if not isinstance(elementi, list):
                    raise ValueError("i campi estratti non sono una lista")
                for elemento in elementi:
                    oss_append = _osservazione_base(documento, elemento)
                    if oss_append:
                        oss.append(oss_append)
                note = risultato.get("note", risultato.get("note_libere", []))
                pubblico, oss_note = _note_lette(documento, note)
                note_lette.extend(pubblico)
                oss.extend(oss_note)
            except Exception as exc:
                errori_estrazione.extend(_errori(documento, f"estrazione non riuscita: {exc}"))
    non_eseguibili = list(errori_estrazione)
    oss.extend(_osservazioni_pratica(pratica))
    modalita_locale = pratica.get("modalita_locale") is True
    valutato = valuta_regole(_oss_per_regole(oss, modalita_locale), pratica)
    non_eseguibili.extend(valutato["controlli_non_eseguibili"])
    esiti = valutato["esiti"]
    return {
        "schema": "v6-coerenza-1.0",
        "pratica_id": pratica.get("pratica_id") or pratica.get("id"),
        "modalita_locale": modalita_locale,
        "campi_estratti": oss,
        "campi_in_attesa": _campi_in_attesa(oss),
        "errori_estrazione": errori_estrazione,
        "documenti": [documento_publico(documento) for documento in documenti],
        "batch": [
            {"indice": indice, "documenti": [documento.get("id") or documento.get("nome") for documento in gruppo]}
            for indice, gruppo in enumerate(batch, start=1)
        ],
        "esiti": esiti,
        "anomalie": [esito for esito in esiti if esito["esito"] == "anomalia"],
        "segnalazioni": [esito for esito in esiti if esito["esito"] == "segnalazione"],
        "da_verificare": [esito for esito in esiti if esito["esito"] == "da_verificare"],
        "controlli": valutato["controlli"],
        "controlli_non_eseguibili": non_eseguibili,
        "note_lette": note_lette,
        "segnalazioni_operatore": _segnalazioni_operatore(oss),
        "bozza_report": {"stato": "in_attesa_validazione", "esiti": []},
    }


def applica_conferme(resultato, conferme, pratica=None):
    risultato = copy.deepcopy(resultato)
    conferme = conferme or {}
    campi = risultato.get("campi_estratti", []) or []
    per_id = {campo.get("campo_id"): campo for campo in campi if campo.get("campo_id")}
    sconosciuti = set(conferme) - set(per_id)
    if sconosciuti:
        raise ValueError("ID campo sconosciuti: " + ", ".join(sorted(sconosciuti)))
    for campo_id, decisione in conferme.items():
        campo = per_id[campo_id]
        stato = decisione.get("decisione")
        if stato not in {"confermato", "respinto", "approvata", "respinta"}:
            raise ValueError("Decisione campo non valida: " + str(stato))
        campo["stato_conferma"] = "confermato" if stato in {"confermato", "approvata"} else "respinto"
        campo["confermato_da"] = decisione.get("operatore") or "operatore"
        campo["confermato_il"] = decisione.get("data")
        campo["nota_operatore"] = decisione.get("nota") or ""
    modalita_locale = risultato.get("modalita_locale") is True or bool(pratica and pratica.get("modalita_locale") is True)
    valutato = valuta_regole(_oss_per_regole(campi, modalita_locale), pratica or {})
    errori = risultato.get("errori_estrazione")
    if errori is None:
        errori = [controllo for controllo in risultato.get("controlli_non_eseguibili", []) if controllo.get("nome") == "Estrazione documento"]
    risultato["esiti"] = valutato["esiti"]
    risultato["anomalie"] = [esito for esito in valutato["esiti"] if esito["esito"] == "anomalia"]
    risultato["segnalazioni"] = [esito for esito in valutato["esiti"] if esito["esito"] == "segnalazione"]
    risultato["da_verificare"] = [esito for esito in valutato["esiti"] if esito["esito"] == "da_verificare"]
    risultato["controlli"] = valutato["controlli"]
    risultato["controlli_non_eseguibili"] = list(errori) + valutato["controlli_non_eseguibili"]
    risultato["campi_in_attesa"] = _campi_in_attesa(campi)
    risultato["segnalazioni_operatore"] = _segnalazioni_operatore(campi)
    risultato["bozza_report"] = {"stato": "in_attesa_validazione", "esiti": []}
    return risultato


def applica_decisioni(resultato, decisioni):
    risultato = copy.deepcopy(resultato)
    decisioni = decisioni or {}
    ids = {esito["id"] for esito in risultato["esiti"]}
    sconosciuti = set(decisioni) - ids
    if sconosciuti:
        raise ValueError("ID esito sconosciuti: " + ", ".join(sorted(sconosciuti)))
    for esito in risultato["esiti"]:
        decisione = decisioni.get(esito["id"])
        if not decisione:
            continue
        stato = decisione.get("decisione")
        if stato not in {"approvata", "respinta"}:
            raise ValueError("Decisione non valida: " + str(stato))
        esito["decisione"] = stato
        esito["nota_operatore"] = decisione.get("nota")
        esito["stato"] = "validata" if stato == "approvata" else "respinta"
    approvati = [esito for esito in risultato["esiti"] if esito["decisione"] == "approvata"]
    pendenti = risultato.get("campi_in_attesa") or _campi_in_attesa(risultato.get("campi_estratti", []) or [])
    risultato["bozza_report"] = {
        "stato": "completa" if all(esito["decisione"] for esito in risultato["esiti"]) and not pendenti else "in_attesa_validazione",
        "esiti": approvati,
        "controlli_non_eseguibili": risultato["controlli_non_eseguibili"],
    }
    return risultato


def metriche(risultato, attese):
    attese = attese or []
    trovate = []
    for attesa in attese:
        regola = attesa.get("regola") if isinstance(attesa, dict) else attesa
        tipo = attesa.get("esito", "anomalia") if isinstance(attesa, dict) else "anomalia"
        corrispondenti = [
            esito for esito in risultato["esiti"]
            if esito["regola"] == regola and esito["esito"] == tipo
        ]
        if corrispondenti:
            trovate.append(attesa)
    attese_chiave = {
        (attesa.get("regola"), attesa.get("esito", "anomalia"))
        for attesa in attese if isinstance(attesa, dict)
    }
    extra = [
        esito for esito in risultato["esiti"]
        if (esito["regola"], esito["esito"]) not in attese_chiave
    ]
    fonti = [fonte for esito in risultato["esiti"] for fonte in esito["fonti"]]
    complete = [
        fonte for fonte in fonti
        if fonte.get("documento") and fonte.get("pagina") is not None
        and fonte.get("campo") and fonte.get("valore") is not None
    ]
    return {
        "attese": len(attese),
        "trovate": len(trovate),
        "recall": len(trovate) / len(attese) if attese else None,
        "falsi_allarmi": len(extra),
        "extra_da_valutare": [esito["id"] for esito in extra],
        "citazioni_complete": len(complete),
        "fonti_totali": len(fonti),
        "accuratezza_citazioni": len(complete) / len(fonti) if fonti else None,
    }
