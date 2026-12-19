import copy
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
    return {
        "campo": campo,
        "valore": valore,
        "pagina": pagina,
        "contesto": str(elemento.get("contesto", fonte.get("contesto", documento.get("contesto", ""))) or ""),
        "documento_id": documento.get("id") or documento.get("nome"),
        "documento": documento.get("nome"),
        "sha256": documento.get("sha256"),
        "tipo_documento": documento.get("tipo_documento"),
        "voce": documento.get("voce"),
    }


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
        base = {
            "documento_id": documento.get("id") or documento.get("nome"),
            "documento": documento.get("nome"),
            "sha256": documento.get("sha256"),
            "tipo_documento": documento.get("tipo_documento"),
            "pagina": pagina,
            "testo": testo,
        }
        pubblico.append(base)
        if PAROLE_NOTA_CREDITO.search(testo):
            oss.append({
                "campo": "nota_credito",
                "valore": testo,
                "pagina": pagina,
                "contesto": nota.get("contesto", ""),
                "documento_id": base["documento_id"],
                "documento": base["documento"],
                "sha256": base["sha256"],
                "tipo_documento": base["tipo_documento"],
                "voce": documento.get("voce"),
            })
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
        dict(base, campo="voce_documento", valore=documento.get("voce") or "non_associata"),
        dict(base, campo="nome_file", valore=documento.get("nome", "")),
        dict(base, campo="formato_file", valore=documento.get("formato") or str(documento.get("nome", "")).rsplit(".", 1)[-1]),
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
    return observations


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
    non_eseguibili = []
    for documento in documenti:
        if documento.get("errore_estrazione"):
            non_eseguibili.extend(_errori(documento, documento["errore_estrazione"]))
        oss.extend(_metadati_file(documento))
    batch = crea_batch(documenti, max_documenti=max_documenti, max_pagine=max_pagine)
    for gruppo in batch:
        for documento in gruppo:
            if not documento.get("pagine"):
                if not documento.get("errore_estrazione"):
                    non_eseguibili.extend(_errori(documento, "nessun testo OCR disponibile"))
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
                non_eseguibili.extend(_errori(documento, f"estrazione non riuscita: {exc}"))
    oss.extend(_osservazioni_pratica(pratica))
    valutato = valuta_regole(oss, pratica)
    non_eseguibili.extend(valutato["controlli_non_eseguibili"])
    esiti = valutato["esiti"]
    return {
        "schema": "v6-coerenza-1.0",
        "pratica_id": pratica.get("pratica_id") or pratica.get("id"),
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
        "bozza_report": {"stato": "in_attesa_validazione", "esiti": []},
    }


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
    risultato["bozza_report"] = {
        "stato": "completa" if all(esito["decisione"] for esito in risultato["esiti"]) else "in_attesa_validazione",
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
