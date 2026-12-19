import re
from datetime import datetime

from .clients import ClientError


TIPI_SUPPORTATI = {
    "visura_catastale",
    "visura_camerale",
    "visura_protesti",
    "cir",
    "enea",
    "asseverazione",
    "sal",
    "ape",
    "polizza",
}
TIPI_SEGNALAZIONE = {"contratto", "delibera", "nota_credito"}
DATE = r"\d{1,2}[/-]\d{1,2}[/-]\d{4}"
IMPORTO = r"(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?\s*(?:€|Euro\b)|€\s*(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?"


def _testo(valore):
    return re.sub(r"\s+", " ", str(valore or "")).strip()


def _fragmento(testo, inizio=0, fine=None, limite=240):
    testo = str(testo or "")
    fine = fine if fine is not None else min(len(testo), inizio + limite)
    inizio = max(0, inizio - 60)
    fine = min(len(testo), max(fine, inizio + limite))
    return testo[inizio:fine].strip()


def _data_iso(valore):
    testo = str(valore or "").strip()
    for formato in ("%d/%m/%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(testo, formato).date().isoformat()
        except ValueError:
            pass
    return testo


def _numero(valore):
    testo = re.sub(r"euro", "", str(valore or "").replace("€", ""), flags=re.IGNORECASE).replace(" ", "").strip()
    if "," in testo and "." in testo:
        if testo.rfind(",") > testo.rfind("."):
            testo = testo.replace(".", "").replace(",", ".")
        else:
            testo = testo.replace(",", "")
    elif re.fullmatch(r"\d{1,3}(?:\.\d{3})+", testo):
        testo = testo.replace(".", "")
    elif "," in testo:
        testo = testo.replace(".", "").replace(",", ".")
    try:
        return round(float(testo), 2)
    except ValueError:
        return testo


def _campo(campo, valore, pagina, contesto, frammento):
    return {
        "campo": campo,
        "valore": valore,
        "pagina": pagina,
        "contesto": contesto or "",
        "frammento": frammento,
        "richiede_conferma": True,
    }


def _note(tipo, documento):
    note = []
    for pagina in documento.get("pagine", []) or []:
        testo = str(pagina.get("testo", "") or "")
        if not testo.strip():
            continue
        note.append({
            "testo": _fragmento(testo),
            "pagina": pagina.get("numero"),
            "frammento": _fragmento(testo),
            "richiede_conferma": True,
            "segnalazione": tipo,
        })
    return note


def _contesto(testo, sub=None):
    parti = []
    for etichetta, pattern in (("foglio", r"Foglio\s+(\d+)"), ("particella", r"Particella\s+(\d+)")):
        trovato = re.search(pattern, testo, re.IGNORECASE)
        if trovato:
            parti.append(f"{etichetta}={trovato.group(1)}")
    if sub:
        parti.append("sub=" + str(sub))
    return "; ".join(parti)


def _date_etichettate(testo, pagina, etichette, campo):
    risultato = []
    for etichetta in etichette:
        pattern = re.compile(r"(?:" + etichetta + r")\s*(?:di|del|al|del)?\s*[:\-]?\s*(" + DATE + r")", re.IGNORECASE)
        for trovato in pattern.finditer(testo):
            risultato.append(_campo(campo, _data_iso(trovato.group(1)), pagina, "", _fragmento(testo, trovato.start(), trovato.end())))
    return risultato


def _importi_etichettati(testo, pagina, etichette, campo, contesto=""):
    risultato = []
    for etichetta in etichette:
        pattern = re.compile(r"(?:" + etichetta + r")[^\n;]{0,100}?(" + IMPORTO + r")", re.IGNORECASE)
        for trovato in pattern.finditer(testo):
            risultato.append(_campo(campo, _numero(trovato.group(1)), pagina, contesto, _fragmento(testo, trovato.start(), trovato.end())))
    return risultato


def _catastali(testo, pagina):
    risultato = []
    contesto = _contesto(testo)
    for campo, pattern in (
        ("foglio", r"Foglio\s+(\d+)"),
        ("particella", r"Particella\s+(\d+)"),
        ("sub", r"Sub(?:alterno)?\s+(\d+)"),
    ):
        contesto_campo = "; ".join(part for part in contesto.split("; ") if part and not part.startswith(campo + "="))
        for trovato in re.finditer(pattern, testo, re.IGNORECASE):
            risultato.append(_campo(campo, trovato.group(1), pagina, contesto_campo, _fragmento(testo, trovato.start(), trovato.end())))
    for trovato in re.finditer(r"Proprietà\s+([^\n;]+)", testo, re.IGNORECASE):
        valore = _testo(trovato.group(1))
        quota = re.search(r"(?:Quota\s+)?(\d+(?:[.,]\d+)?\s*/\s*\d+)", valore, re.IGNORECASE)
        if quota:
            risultato.append(_campo("quota_sub", re.sub(r"\s+", "", quota.group(1)), pagina, contesto, _fragmento(testo, trovato.start(), trovato.end())))
            proprietario = _testo((valore[:quota.start()] + " " + valore[quota.end():]).strip(" ,;-"))
            if proprietario:
                valore = proprietario
        risultato.append(_campo("proprietario_sub", valore, pagina, contesto, _fragmento(testo, trovato.start(), trovato.end())))
    return risultato


def _cir(testo, pagina):
    risultato = _catastali(testo, pagina)
    risultato.extend(_date_etichettate(testo, pagina, (r"comunicazione di opzione", r"data opzione"), "data_opzione"))
    for tipo in ("supersismabonus", "superbonus", "ecobonus", "sismabonus"):
        trovato = re.search(tipo, testo, re.IGNORECASE)
        if trovato:
            risultato.append(_campo("tipo_bonus", tipo, pagina, "", _fragmento(testo, trovato.start(), trovato.end())))
            break
    for riga_trovata in re.finditer(r"[^\n]+", testo):
        riga = riga_trovata.group(0)
        if not re.search(r"spesa|importo|beneficiari|intestat|attribuit", riga, re.IGNORECASE):
            continue
        sub = re.search(r"Sub(?:alterno)?\s+(\d+)", riga, re.IGNORECASE)
        contesto = _contesto(riga, sub.group(1) if sub else None)
        if re.search(r"beneficiari|intestat|attribuit", riga, re.IGNORECASE):
            risultato.extend(_importi_etichettati(riga, pagina, (r"spesa|importo",), "spesa_beneficiario", contesto))
        elif sub:
            risultato.extend(_importi_etichettati(riga, pagina, (r"spesa|importo",), "importo_sub", contesto))
    if re.search(r"delibera|accordo scritto|base di ripartizione", testo, re.IGNORECASE):
        trovato = re.search(r"delibera|accordo scritto|base di ripartizione", testo, re.IGNORECASE)
        risultato.append(_campo("base_ripartizione", _testo(trovato.group(0)), pagina, "", _fragmento(testo, trovato.start(), trovato.end())))
    return risultato


def _enea(testo, pagina):
    risultato = _catastali(testo, pagina)
    risultato.extend(_date_etichettate(testo, pagina, (r"data asseverazione",), "data_asseverazione"))
    risultato.extend(_date_etichettate(testo, pagina, (r"data fine lavori",), "data_lavoro"))
    risultato.extend(_date_etichettate(testo, pagina, (r"data SAL",), "data_sal"))
    risultato.extend(_importi_etichettati(testo, pagina, (r"importo lavori", r"spese ammesse", r"importo totale"), "importo_lavori"))
    for riga_trovata in re.finditer(r"[^\n]+", testo):
        riga = riga_trovata.group(0)
        if not re.search(r"spesa|importo|beneficiari|intestat|attribuit", riga, re.IGNORECASE):
            continue
        sub = re.search(r"Sub(?:alterno)?\s+(\d+)", riga, re.IGNORECASE)
        beneficiary = re.search(r"beneficiari|intestat|attribuit", riga, re.IGNORECASE)
        if not sub and not beneficiary:
            continue
        campo = "spesa_beneficiario" if beneficiary else "importo_sub"
        risultato.extend(_importi_etichettati(riga, pagina, (r"spesa|importo",), campo, _contesto(riga, sub.group(1) if sub else None)))
    for trovato in re.finditer(r"SAL\s*(\d+)", testo, re.IGNORECASE):
        risultato.append(_campo("sal_riferimento", trovato.group(1), pagina, "", _fragmento(testo, trovato.start(), trovato.end())))
    for trovato in re.finditer(r"allegat[oi]\s+([^\n.;]+)", testo, re.IGNORECASE):
        risultato.append(_campo("allegato_dichiarato", _testo(trovato.group(1)), pagina, "", _fragmento(testo, trovato.start(), trovato.end())))
    return risultato


def _ape(testo, pagina):
    risultato = []
    for trovato in re.finditer(r"(ante|post)(?:\s+operam)?\s*(?:classe)?\s*([A-G][123]?[+-]?)", testo, re.IGNORECASE):
        campo = "classe_ape_ante" if trovato.group(1).lower() == "ante" else "classe_ape_post"
        risultato.append(_campo(campo, trovato.group(2).upper(), pagina, "", _fragmento(testo, trovato.start(), trovato.end())))
    for trovato in re.finditer(r"classe\s+([A-G][123]?[+-]?)\s+(ante|post)", testo, re.IGNORECASE):
        campo = "classe_ape_ante" if trovato.group(2).lower() == "ante" else "classe_ape_post"
        risultato.append(_campo(campo, trovato.group(1).upper(), pagina, "", _fragmento(testo, trovato.start(), trovato.end())))
    risultato.extend(_date_etichettate(testo, pagina, (r"data emissione", r"data APE"), "data_ape"))
    for trovato in re.finditer(r"SAL\s*(\d+)", testo, re.IGNORECASE):
        risultato.append(_campo("sal_riferimento", trovato.group(1), pagina, "", _fragmento(testo, trovato.start(), trovato.end())))
    return risultato


def _polizza(testo, pagina):
    risultato = _importi_etichettati(testo, pagina, (r"massimale", r"massimo indennizzo"), "massimale_polizza")
    risultato.extend(_date_etichettate(testo, pagina, (r"scadenza", r"valida fino al", r"valido fino al"), "data_scadenza"))
    risultato.extend(_date_etichettate(testo, pagina, (r"data polizza", r"data emissione"), "data_rilascio"))
    return risultato


def _visura(tipo, testo, pagina):
    if tipo == "visura_catastale":
        risultato = _catastali(testo, pagina)
    else:
        risultato = []
        for trovato in re.finditer(r"(?:Denominazione|Ragione sociale)\s*[:\-]?\s*([^\n;]+)", testo, re.IGNORECASE):
            risultato.append(_campo("ragione_sociale", _testo(trovato.group(1)), pagina, "", _fragmento(testo, trovato.start(), trovato.end())))
    risultato.extend(_date_etichettate(testo, pagina, (r"data rilascio", r"data estrazione", r"data documento"), "data_rilascio"))
    risultato.extend(_date_etichettate(testo, pagina, (r"scadenza", r"valida fino al"), "data_scadenza"))
    return risultato


class LocalExtractor:
    modalita = "locale"
    richiede_conferma = True

    def estrai(self, documento):
        tipo = str(documento.get("tipo_documento") or "documento_presente")
        if tipo in TIPI_SEGNALAZIONE:
            return {"campi": [], "note": _note(tipo, documento)}
        if tipo not in TIPI_SUPPORTATI:
            raise ClientError(f"Estrazione locale non supportata per il tipo {tipo}")
        campi = []
        for pagina in documento.get("pagine", []) or []:
            numero = pagina.get("numero")
            testo = str(pagina.get("testo", "") or "")
            if not testo.strip():
                continue
            if tipo == "cir":
                campi.extend(_cir(testo, numero))
            elif tipo in {"enea", "asseverazione", "sal"}:
                campi.extend(_enea(testo, numero))
            elif tipo == "ape":
                campi.extend(_ape(testo, numero))
            elif tipo == "polizza":
                campi.extend(_polizza(testo, numero))
            else:
                campi.extend(_visura(tipo, testo, numero))
        return {"campi": campi, "note": []}
