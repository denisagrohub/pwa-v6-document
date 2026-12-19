import json
import re
import sys


def _normalizza(valore):
    if isinstance(valore, (int, float)) and not isinstance(valore, bool):
        return f"{float(valore):.2f}"
    testo = str(valore or "").strip().lower().replace("€", "").replace(" ", "")
    if re.fullmatch(r"[\d.,]+", testo):
        if "," in testo and "." in testo:
            if testo.rfind(",") > testo.rfind("."):
                testo = testo.replace(".", "").replace(",", ".")
            else:
                testo = testo.replace(",", "")
        elif "," in testo:
            testo = testo.replace(".", "").replace(",", ".")
        elif re.fullmatch(r"\d{1,3}(?:\.\d{3})+", testo):
            testo = testo.replace(".", "")
        try:
            return f"{float(testo):.2f}"
        except ValueError:
            pass
    return re.sub(r"[^a-z0-9]+", "", testo)


def _documento(campo):
    return campo.get("documento_id") or campo.get("documento") or ""


def _corrisponde(attesa, candidato):
    if _documento(attesa) != _documento(candidato):
        return False
    if attesa.get("campo") != candidato.get("campo"):
        return False
    if attesa.get("tipo_documento") and candidato.get("tipo_documento") and attesa.get("tipo_documento") != candidato.get("tipo_documento"):
        return False
    if _normalizza(attesa.get("valore")) != _normalizza(candidato.get("valore")):
        return False
    if attesa.get("pagina") is not None and attesa.get("pagina") != candidato.get("pagina"):
        return False
    return True


def misura_accuratezza(risultato, atteso):
    if not atteso.get("compilato_da") or not atteso.get("data"):
        raise ValueError("L’elenco atteso deve indicare compilato_da e data")
    attese = atteso.get("attese") or []
    if not isinstance(attese, list):
        raise ValueError("attese deve essere una lista")
    if not attese:
        raise ValueError("L’elenco atteso non può essere vuoto")
    candidati = [
        campo for campo in (risultato.get("campi_estratti") or [])
        if campo.get("origine") in {"estratto", "nota"}
    ]
    utilizzati = set()
    trovati = []
    mancanti = []
    for attesa in attese:
        correspondence = next((
            (indice, candidato) for indice, candidato in enumerate(candidati)
            if indice not in utilizzati and _corrisponde(attesa, candidato)
        ), None)
        if correspondence:
            indice, candidato = correspondence
            utilizzati.add(indice)
            trovati.append({"attesa": attesa, "candidato": candidato})
        else:
            mancanti.append(attesa)
    extra = [candidato for indice, candidato in enumerate(candidati) if indice not in utilizzati]
    tipi = sorted({attesa.get("tipo_documento") or "sconosciuto" for attesa in attese} | {candidato.get("tipo_documento") or "sconosciuto" for candidato in candidati})
    per_tipo = {}
    for tipo in tipi:
        attese_tipo = [attesa for attesa in attese if (attesa.get("tipo_documento") or "sconosciuto") == tipo]
        trovati_tipo = [item for item in trovati if (item["attesa"].get("tipo_documento") or "sconosciuto") == tipo]
        extra_type = [candidato for candidato in extra if (candidato.get("tipo_documento") or "sconosciuto") == tipo]
        denominatore = len(trovati_tipo) + len(extra_type)
        per_tipo[tipo] = {
            "attese": len(attese_tipo),
            "trovate": len(trovati_tipo),
            "extra": len(extra_type),
            "recall": len(trovati_tipo) / len(attese_tipo) if attese_tipo else None,
            "accuratezza": len(trovati_tipo) / denominatore if denominatore else None,
            "mancanti": [attesa for attesa in mancanti if (attesa.get("tipo_documento") or "sconosciuto") == tipo],
            "extra_da_valutare": extra_type,
        }
    denominatore = len(trovati) + len(extra)
    return {
        "pratica": atteso.get("pratica"),
        "compilato_da": atteso["compilato_da"],
        "data": atteso["data"],
        "attese": len(attese),
        "trovate": len(trovati),
        "extra": len(extra),
        "recall": len(trovati) / len(attese) if attese else None,
        "accuratezza": len(trovati) / denominatore if denominatore else None,
        "per_tipo": per_tipo,
    }


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if len(argv) != 2:
        print("Uso: python -m coerenza.accuracy RISULTATO.json ATTESO_OPERATORE.json", file=sys.stderr)
        return 2
    try:
        with open(argv[0], encoding="utf-8") as handle:
            risultato = json.load(handle)
        with open(argv[1], encoding="utf-8") as handle:
            atteso = json.load(handle)
        print(json.dumps(misura_accuratezza(risultato, atteso), ensure_ascii=False, indent=2))
        return 0
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
