import hashlib
import re
import unicodedata
from datetime import datetime, timedelta

from .catalog import CATALOGO_REGOLE


DATE_LIMITE_OPZIONE = "2024-03-30"
VALIDITA_GIORNI = {"visura_camerale": 90, "durc": 60, "visura_protesti": 90}
CAMPI_DATE = {
    "data_delibera", "data_sal", "data_asseverazione", "data_opzione", "data_visto",
    "data_ape", "data_fattura", "data_bonifico", "data_lavoro", "data_rilascio", "data_scadenza",
}
CAMPI_NUMERO = {
    "importo_sub", "spesa_beneficiario", "massimale_polizza", "importo_lavori",
    "importo_fattura", "importo_bonifico", "importo_anno", "quota_sub",
}


def _testo(valore):
    if valore is None:
        return ""
    if isinstance(valore, bool):
        return "true" if valore else "false"
    if isinstance(valore, (int, float)):
        return str(valore).replace(",", ".")
    testo = unicodedata.normalize("NFD", str(valore))
    testo = "".join(char for char in testo if unicodedata.category(char) != "Mn")
    return re.sub(r"\s+", " ", testo).strip().lower()


def _numero(valore):
    if isinstance(valore, (int, float)) and not isinstance(valore, bool):
        return round(float(valore), 2)
    testo = str(valore or "").strip().replace("€", "").replace(" ", "")
    if not testo:
        return None
    if "," in testo and "." in testo:
        if testo.rfind(",") > testo.rfind("."):
            testo = testo.replace(".", "").replace(",", ".")
        else:
            testo = testo.replace(",", "")
    elif "," in testo:
        testo = testo.replace(".", "").replace(",", ".")
    try:
        return round(float(testo), 2)
    except ValueError:
        return None


def _data(valore):
    if isinstance(valore, datetime):
        return valore.date().isoformat()
    if hasattr(valore, "isoformat") and not isinstance(valore, str):
        try:
            return valore.isoformat()
        except Exception:
            pass
    testo = str(valore or "").strip()
    for formato in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y"):
        try:
            return datetime.strptime(testo, formato).date().isoformat()
        except ValueError:
            pass
    return None


def _valore_normalizzato(campo, valore):
    if campo in CAMPI_DATE:
        return _data(valore) or _testo(valore)
    if campo in CAMPI_NUMERO:
        numero = _numero(valore)
        return f"{numero:.2f}" if numero is not None else _testo(valore)
    if isinstance(valore, (list, tuple, set)):
        return tuple(sorted(_testo(item) for item in valore))
    return _testo(valore)


def _fonte(osservazione):
    return {
        "documento": osservazione.get("documento") or osservazione.get("documento_id") or "documento sconosciuto",
        "pagina": osservazione.get("pagina"),
        "campo": osservazione.get("campo"),
        "valore": osservazione.get("valore"),
        "tipo_documento": osservazione.get("tipo_documento"),
        "contesto": osservazione.get("contesto", ""),
    }



def _id_esito(regola, esito, fonti):
    chiave = regola + "|" + esito + "|" + "|".join(
        f"{fonte.get('documento')}|{fonte.get('pagina')}|{fonte.get('campo')}|{fonte.get('valore')}"
        for fonte in fonti
    )
    return hashlib.sha256(chiave.encode("utf-8")).hexdigest()[:20]


def _esito(regola, tipo, descrizione, fonti):
    pulite = []
    viste = set()
    for fonte in fonti:
        chiave = (fonte.get("documento"), fonte.get("pagina"), fonte.get("campo"), str(fonte.get("valore")))
        if chiave not in viste:
            viste.add(chiave)
            pulite.append(fonte)
    return {
        "id": _id_esito(regola["id"], tipo, pulite),
        "regola": regola["id"],
        "nome": regola["nome"],
        "esito": tipo,
        "descrizione": descrizione,
        "fonti": pulite,
        "stato": "in_attesa_validazione",
        "decisione": None,
        "nota_operatore": None,
    }


def _non_eseguito(regola, motivo, osservazioni=None):
    return {
        "regola": regola["id"],
        "nome": regola["nome"],
        "motivo": motivo,
        "fonti": [_fonte(oss) for oss in (osservazioni or [])[:3]],
    }


def _eseguito(regola, motivo):
    return {"regola": regola["id"], "esito": "confronto_eseguito", "motivo": motivo}


def _oss_regola(osservazioni, regola):
    campi = set(regola["campi"])
    tipi = set(regola["documenti"])
    risultato = []
    for oss in osservazioni:
        if oss.get("campo") not in campi:
            continue
        tipo = oss.get("tipo_documento")
        if tipi != {"tutti"} and tipo and tipo not in tipi:
            continue
        risultato.append(oss)
    return risultato


def _conflitti_generici(regola, osservazioni):
    risultati = []
    controlli = []
    gruppi = {}
    for oss in osservazioni:
        chiave = (oss.get("contesto", ""), oss.get("campo"))
        gruppi.setdefault(chiave, []).append(oss)
    for (contesto, campo), gruppo in gruppi.items():
        documenti = {oss.get("documento_id") or oss.get("documento") for oss in gruppo}
        if len(documenti) < 2:
            controlli.append(_non_eseguito(regola, f"Una sola fonte per {campo}" + (f" nel contesto {contesto}" if contesto else ""), gruppo))
            continue
        valori = {_valore_normalizzato(campo, oss.get("valore")) for oss in gruppo}
        if len(valori) > 1:
            risultati.append(_esito(
                regola,
                "anomalia",
                f"Valori in conflitto per {campo}" + (f" nel contesto {contesto}" if contesto else "") + ".",
                [_fonte(oss) for oss in gruppo],
            ))
        else:
            controlli.append(_eseguito(regola, f"Valori coerenti per {campo}" + (f" nel contesto {contesto}" if contesto else "")))
    if not gruppi:
        controlli.append(_non_eseguito(regola, "campi estratti insufficienti per il confronto"))
    return risultati, controlli


def _confronto_coppia(regola, osservazioni, campo_a, campo_b, descrizione):
    gruppi = {}
    for oss in osservazioni:
        gruppi.setdefault(oss.get("contesto", ""), {})[oss.get("campo")] = oss
    risultati = []
    controlli = []
    for contesto, campi in gruppi.items():
        if campo_a not in campi or campo_b not in campi:
            continue
        a, b = campi[campo_a], campi[campo_b]
        if _valore_normalizzato(campo_a, a.get("valore")) != _valore_normalizzato(campo_b, b.get("valore")):
            risultati.append(_esito(regola, "anomalia", descrizione + (f" Nel contesto {contesto}." if contesto else ""), [_fonte(a), _fonte(b)]))
        else:
            controlli.append(_eseguito(regola, "Valori coerenti"))
    if not controlli and not risultati:
        controlli.append(_non_eseguito(regola, f"Mancano {campo_a} o {campo_b} nella stessa contesto"))
    return risultati, controlli


def _nomi(valore):
    if isinstance(valore, (list, tuple, set)):
        return {_testo(item) for item in valore if _testo(item)}
    return {_testo(valore)} if _testo(valore) else set()


def _r04(regola, oss):
    spese = [o for o in oss if o.get("campo") == "spesa_beneficiario"]
    basi = [o for o in oss if o.get("campo") == "base_ripartizione"]
    if not spese:
        return [], [_non_eseguito(regola, "nessuna spesa attribuita a beneficiari estratta")]
    if not basi:
        return [_esito(regola, "segnalazione", "Spesa attribuita a beneficiari senza base di ripartizione allegata.", [_fonte(o) for o in spese])], []
    return _conflitti_generici(regola, oss)


def _r06(regola, oss):
    dichiarti = [o for o in oss if o.get("campo") == "allegato_dichiarato"]
    presenti = [o for o in oss if o.get("campo") == "allegato_presente"]
    if not dichiarti:
        return [], [_non_eseguito(regola, "elenco allegati dichiati non estratto")]
    nomi_dichiarati = set().union(*(_nomi(o.get("valore")) for o in dichiarti))
    nomi_presenti = set().union(*(_nomi(o.get("valore")) for o in presenti)) if presenti else set()
    mancanti = sorted(nomi_dichiarati - nomi_presenti)
    if mancanti:
        return [_esito(regola, "anomalia", "Allegati dichiati ma non presenti: " + ", ".join(mancanti) + ".", [_fonte(o) for o in dichiarti + presenti])], []
    return [], [_eseguito(regola, "Tutti gli allegati dichiati risultano presenti")]


def _r09(regola, oss):
    note = [o for o in oss if o.get("campo") == "nota_credito"]
    if note:
        return [_esito(regola, "segnalazione", "Testo libero con note di credito, storno o rimborso da valutare dall’operatore.", [_fonte(o) for o in note])], []
    if len({o.get("tipo_documento") for o in oss if o.get("tipo_documento")}) >= 2:
        return [], [_eseguito(regola, "Nessuna note di credito rilevata nel testo letto")]
    return [], [_non_eseguito(regola, "Documenti sufficienti per leggere note di credito non disponibili")]


def _r10(regola, osservazioni):
    gruppi = {}
    for oss in osservazioni:
        gruppi.setdefault(oss.get("contesto", ""), []).append(oss)
    risultati = []
    controlli = []
    for contesto, gruppo in gruppi.items():
        fatture = [o for o in gruppo if o.get("campo") in {"importo_fattura", "data_fattura", "causale", "codice_fiscale"}]
        bonifici = [o for o in gruppo if o.get("campo") in {"importo_bonifico", "data_bonifico", "causale_bonifico"}]
        if not fatture or not bonifici:
            risultati.append(_esito(regola, "anomalia", "Fattura o bonifico manca per il contesto " + (contesto or "non indicato") + ".", [_fonte(o) for o in gruppo]))
            continue
        for campo_f, campo_b in (("importo_fattura", "importo_bonifico"), ("data_fattura", "data_bonifico"), ("causale", "causale_bonifico")):
            f = next((o for o in fatture if o.get("campo") == campo_f), None)
            b = next((o for o in bonifici if o.get("campo") == campo_b), None)
            if f and b and _valore_normalizzato(campo_f, f.get("valore")) != _valore_normalizzato(campo_b, b.get("valore")):
                risultati.append(_esito(regola, "anomalia", f"Valori discordanti per {campo_f} e {campo_b}.", [_fonte(f), _fonte(b)]))
        controlli.append(_eseguito(regola, "Coppia fattura/bonifico letta"))
    if not gruppi:
        controlli.append(_non_eseguito(regola, "Nessuna coppia fattura/bonifico estratta"))
    return risultati, controlli


def _r11(regola, oss):
    opzioni = [o for o in oss if o.get("campo") == "data_opzione" and _data(o.get("valore"))]
    spese = [o for o in oss if o.get("campo") in {"data_lavoro", "data_fattura", "data_sal"} and _data(o.get("valore"))]
    if not opzioni or not spese:
        return [], [_non_eseguito(regola, "Data opzione o date di spesa non estratte")]
    data_opzione = max(_data(o.get("valore")) for o in opzioni)
    successive = [o for o in spese if _data(o.get("valore")) > DATE_LIMITE_OPZIONE]
    if data_opzione > DATE_LIMITE_OPZIONE and successive:
        return [_esito(regola, "segnalazione", "Opzione successiva al 30/03/2024 con spese o lavori successivi: verificare i requisiti con il professionista fiscale.", [_fonte(o) for o in opzioni + successive])], []
    return [], [_eseguito(regola, "Date lette; nessuna segnalazione automatica")]


def _r13(regola, osservazioni, pratica):
    consegna = _data(pratica.get("data_consegna"))
    risultati = []
    controlli = []
    for oss in osservazioni:
        tipo = oss.get("tipo_documento")
        scadenza = _data(oss.get("valore")) if oss.get("campo") == "data_scadenza" else None
        if not scadenza and oss.get("campo") == "data_rilascio" and tipo in VALIDITA_GIORNI:
            rilascio = _data(oss.get("valore"))
            if rilascio:
                scadenza = (datetime.strptime(rilascio, "%Y-%m-%d").date() + timedelta(days=VALIDITA_GIORNI[tipo])).isoformat()
        if not consegna or not scadenza:
            controlli.append(_non_eseguito(regola, "Data di rilascio, scadenza o consegna non disponibile", [oss]))
        elif scadenza < consegna:
            risultati.append(_esito(regola, "anomalia", f"Documento scaduto il {scadenza} alla data di consegna {consegna}.", [_fonte(oss)]))
        else:
            controlli.append(_eseguito(regola, "Validità letta"))
    if not risultati and not controlli:
        controlli.append(_non_eseguito(regola, "Date di rilascio o scadenza non estratte"))
    return risultati, controlli


def _r14(regola, oss):
    tipi = [o for o in oss if o.get("campo") in {"tipo_bonus", "sottotipologia"}]
    multi = [o for o in oss if o.get("campo") == "multiutenza"]
    risultati = []
    if tipi:
        valori = {_valore_normalizzato(o.get("campo"), o.get("valore")) for o in tipi}
        if len(valori) > 1:
            risultati.append(_esito(regola, "anomalia", "Sottotipologia e tipo bonus nei documenti non coincidono.", [_fonte(o) for o in tipi]))
    if multi and any(_testo(o.get("valore")) in {"false", "no", "0"} for o in multi):
        condominiali = [o for o in oss if o.get("tipo_documento") in {"tabella_millesimi", "cir", "delibera"}]
        if condominiali:
            risultati.append(_esito(regola, "anomalia", "Multiutenza no ma sono presenti documenti condominiali.", [_fonte(o) for o in multi + condominiali]))
    if not risultati and tipi:
        return [], [_eseguito(regola, "Tipologia bonus letta")]
    if not risultati and multi:
        return [], [_eseguito(regola, "Condizione multiutenza letta")]
    if not risultati:
        return [], [_non_eseguito(regola, "Tipologia o condizione multiutenza non estratte")]
    return risultati, []


def _r15(regola, oss):
    contratti = [o for o in oss if o.get("campo") == "particella_contratto"]
    visure = [o for o in oss if o.get("campo") == "particella"]
    firme = [o for o in oss if o.get("campo") == "firma_contratto"]
    risultati = []
    if contratti and visure:
        valori_contratti = {_valore_normalizzato("particella_contratto", o.get("valore")) for o in contratti}
        valori_visure = {_valore_normalizzato("particella", o.get("valore")) for o in visure}
        if valori_contratti != valori_visure:
            risultati.append(_esito(regola, "anomalia", "Particella dei contratti parti private diversa dalle visure.", [_fonte(o) for o in contratti + visure]))
    if contratti and not firme:
        risultati.append(_esito(regola, "anomalia", "Contratti parti private senza firma dei beneficiari.", [_fonte(o) for o in contratti]))
    if not contratti and not visure:
        return risultati, [_non_eseguito(regola, "Dati catastali dei contratti non estratti")]
    if not risultati:
        return risultati, [_eseguito(regola, "Contratti e visure lette")]
    return risultati, []


def _r16(regola, oss):
    iban = [o for o in oss if o.get("campo") == "intestatario_iban"]
    societa = [o for o in oss if o.get("campo") == "ragione_sociale"]
    attestazioni = [o for o in oss if o.get("campo") == "attestazione_bancaria"]
    if not iban or not societa:
        return [], [_non_eseguito(regola, "Intestatario IBAN o ragione sociale non estratti")]
    if _testo(iban[0].get("valore")) != _testo(societa[0].get("valore")):
        return [_esito(regola, "anomalia", "Intestatario IBAN diverso dal cedente.", [_fonte(o) for o in iban + societa])], []
    if not attestazioni:
        return [_esito(regola, "anomalia", "Attestazione bancaria di titolarità non presente.", [_fonte(o) for o in iban + societa])], []
    return [], [_eseguito(regola, "IBAN e attestazione letti")]


def _r17(regola, osservazioni):
    risultati = []
    controlli = []
    per_file = {}
    for oss in osservazioni:
        chiave = oss.get("sha256") or oss.get("documento_id") or oss.get("documento")
        per_file.setdefault(chiave, []).append(oss)
    for file_oss in per_file.values():
        voci = {_testo(o.get("valore")) for o in file_oss if o.get("campo") == "voce_documento"}
        nomi = [o for o in file_oss if o.get("campo") == "nome_file"]
        formati = [o for o in file_oss if o.get("campo") == "formato_file"]
        if len(voci) > 1:
            risultati.append(_esito(regola, "anomalia", "Lo stesso file è associato a più voci.", [_fonte(o) for o in file_oss]))
        for oss in nomi:
            nome = _testo(oss.get("valore"))
            voce = next((_testo(x.get("valore")) for x in file_oss if x.get("campo") == "voce_documento"), "")
            if ("ante" in nome and "post" in voce) or ("p7m" in nome and "post" in voce):
                risultati.append(_esito(regola, "anomalia", "Busta o nome ANTE usato come voce POST.", [_fonte(oss)]))
        if not voci or not nomi or not formati:
            controlli.append(_non_eseguito(regola, "Metadati file incompleti per R17", file_oss))
        else:
            controlli.append(_eseguito(regola, "Associazione file/voce letta"))
    if not per_file:
        controlli.append(_non_eseguito(regola, "Nessun metadato file disponibile"))
    return risultati, controlli


def valuta_regole(osservazioni, pratica=None):
    pratica = pratica or {}
    esiti = []
    controlli = []
    for regola in CATALOGO_REGOLE:
        oss = _oss_regola(osservazioni, regola)
        valide = []
        for osserv in oss:
            if osserv.get("pagina") is None or osserv.get("valore") in (None, ""):
                esiti.append(_esito(regola, "da_verificare", "Campo non leggibile o pagina mancante; nessun conflitto dedotto.", [_fonte(osserv)]))
                controlli.append(_non_eseguito(regola, "Campo o pagina non leggibile", [osserv]))
            else:
                valide.append(osserv)
        if regola["id"] == "R04":
            nuovi, controlli_ru = _r04(regola, valide)
        elif regola["id"] == "R06":
            nuovi, controlli_ru = _r06(regola, valide)
        elif regola["id"] == "R09":
            nuovi, controlli_ru = _r09(regola, valide)
        elif regola["id"] == "R10":
            nuovi, controlli_ru = _r10(regola, valide)
        elif regola["id"] == "R11":
            nuovi, controlli_ru = _r11(regola, valide)
        elif regola["id"] == "R13":
            nuovi, controlli_ru = _r13(regola, valide, pratica)
        elif regola["id"] == "R14":
            nuovi, controlli_ru = _r14(regola, valide)
        elif regola["id"] == "R15":
            nuovi, controlli_ru = _r15(regola, valide)
        elif regola["id"] == "R16":
            nuovi, controlli_ru = _r16(regola, valide)
        elif regola["id"] == "R17":
            nuovi, controlli_ru = _r17(regola, valide)
        elif regola["id"] == "R07":
            nuovi, controlli_ru = _confronto_coppia(regola, valide, "massimale_polizza", "importo_lavori", "Massimale e importo lavori dichiati sono diversi.")
        else:
            nuovi, controlli_ru = _conflitti_generici(regola, valide)
        esiti.extend(nuovi)
        controlli.extend(controlli_ru)
    non_eseguibili = [controllo for controllo in controlli if controllo.get("esito") != "confronto_eseguito"]
    return {
        "esiti": esiti,
        "controlli": controlli,
        "controlli_non_eseguibili": non_eseguibili,
        "catalogo": [regola["id"] for regola in CATALOGO_REGOLE],
    }
