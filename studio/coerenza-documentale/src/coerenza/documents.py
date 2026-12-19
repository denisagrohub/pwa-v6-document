import base64
import hashlib


class P7MError(ValueError):
    pass


OID_DATA = bytes.fromhex("2a864886f70d010701")
OID_SIGNED_DATA = bytes.fromhex("2a864886f70d010702")


def _tlv(data, offset):
    if offset + 2 > len(data):
        raise P7MError("DER troncato")
    tag = data[offset]
    first = data[offset + 1]
    offset += 2
    if first & 0x80:
        count = first & 0x7F
        if count == 0 or count > 4 or offset + count > len(data):
            raise P7MError("Lunghezza DER non supportata")
        length = int.from_bytes(data[offset:offset + count], "big")
        offset += count
    else:
        length = first
    end = offset + length
    if end > len(data):
        raise P7MError("VALORE DER troncato")
    return tag, offset, end, end


def _figli(data, start, end):
    offset = start
    while offset < end:
        tag, value_start, value_end, next_offset = _tlv(data, offset)
        yield tag, value_start, value_end
        offset = next_offset


def _sequence(data, start, end):
    tag, value_start, value_end, _ = _tlv(data, start)
    if tag != 0x30 or value_end != end:
        raise P7MError("Sequenza DER non valida")
    return value_start, value_end


def _payload_da_encap(data, start, end):
    children = list(_figli(data, start, end))
    for index, (tag, value_start, value_end) in enumerate(children):
        if tag != 0x06 or data[value_start:value_end] != OID_DATA:
            continue
        for child_tag, child_start, child_end in children[index + 1:]:
            if child_tag != 0xA0:
                continue
            for inner_tag, inner_start, inner_end in _figli(data, child_start, child_end):
                if inner_tag == 0x04:
                    return data[inner_start:inner_end]
    return None


def estrai_payload_p7m(data):
    if not isinstance(data, (bytes, bytearray)) or not data:
        raise P7MError("File .p7m vuoto")
    data = bytes(data)
    try:
        outer_start, outer_end = _sequence(data, 0, len(data))
        outer_children = list(_figli(data, outer_start, outer_end))
        signed = None
        for index, (tag, value_start, value_end) in enumerate(outer_children):
            if tag == 0x06 and data[value_start:value_end] == OID_SIGNED_DATA:
                for wrapper_tag, wrapper_start, wrapper_end in outer_children[index + 1:]:
                    if wrapper_tag == 0xA0:
                        signed = list(_figli(data, wrapper_start, wrapper_end))
                        if signed and signed[0][0] == 0x30:
                            signed_start, signed_end = _sequence(data, wrapper_start, wrapper_end)
                            signed = list(_figli(data, signed_start, signed_end))
                        break
        if signed is None:
            raise P7MError("SignedData non presente")
        for tag, value_start, value_end in signed:
            if tag != 0x30:
                continue
            payload = _payload_da_encap(data, value_start, value_end)
            if payload is not None:
                return payload
        raise P7MError("Payload PDF non presente nel .p7m")
    except P7MError:
        raise
    except Exception as exc:
        raise P7MError(f"DER .p7m non leggibile: {exc}") from exc


def is_p7m(documento):
    nome = str(documento.get("nome", "")).lower()
    formato = str(documento.get("formato", "")).lower()
    return formato in {"p7m", "cades"} or nome.endswith(".p7m") or nome.endswith(".p7m.pdf")


def _bytes_documento(documento):
    contenuto = documento.get("contenuto")
    if isinstance(contenuto, (bytes, bytearray)):
        return bytes(contenuto)
    codificato = documento.get("content_base64")
    if codificato:
        try:
            return base64.b64decode(codificato, validate=True)
        except Exception as exc:
            raise P7MError(f"Base64 .p7m non valido: {exc}") from exc
    return None


def normalizza_pagine(pagine):
    normalizzate = []
    for index, pagina in enumerate(pagine or []):
        if isinstance(pagina, str):
            pagina = {"testo": pagina}
        if not isinstance(pagina, dict):
            continue
        numero = pagina.get("numero", pagina.get("index", index + 1))
        if isinstance(numero, int) and numero == 0:
            numero = index + 1
        normalizzate.append({
            "numero": numero,
            "testo": str(pagina.get("testo", pagina.get("markdown", "")) or ""),
        })
    return normalizzate


def prepara_documento(documento, ocr_callback=None):
    preparato = dict(documento)
    preparato["pagine"] = normalizza_pagine(preparato.get("pagine"))
    if not is_p7m(preparato):
        return preparato
    contenuto = _bytes_documento(preparato)
    if contenuto is None:
        preparato["errore_estrazione"] = "file .p7m senza contenuto scaricabile"
        return preparato
    try:
        payload = estrai_payload_p7m(contenuto)
        if not payload.startswith(b"%PDF"):
            raise P7MError("il payload non è un PDF")
        preparato["p7m"] = {
            "estratto": True,
            "verifica_firma": "non_eseguita",
            "payload_sha256": hashlib.sha256(payload).hexdigest(),
        }
        preparato["_contenuto_ocr"] = payload
        nome_originale = str(preparato.get("nome", "documento.p7m"))
        preparato["nome_ocr"] = nome_originale[:-4] + ".pdf" if nome_originale.lower().endswith(".p7m") else nome_originale + ".pdf"
        if ocr_callback:
            preparato["pagine"] = normalizza_pagine(ocr_callback(payload, preparato["nome_ocr"]))
        else:
            preparato["errore_estrazione"] = "payload estratto, OCR non disponibile"
    except P7MError as exc:
        preparato["errore_estrazione"] = str(exc)
        preparato["p7m"] = {"estratto": False, "verifica_firma": "non_eseguita"}
    preparato.pop("contenuto", None)
    preparato.pop("content_base64", None)
    return preparato


def crea_batch(documenti, max_documenti=10, max_pagine=200):
    if max_documenti < 1 or max_pagine < 1:
        raise ValueError("i limiti batch devono essere positivi")
    elementi = []
    for documento in documenti:
        pagine = documento.get("pagine") or []
        if len(pagine) <= max_pagine:
            elementi.append(documento)
            continue
        for inizio in range(0, len(pagine), max_pagine):
            frammento = dict(documento)
            frammento["pagine"] = pagine[inizio:inizio + max_pagine]
            frammento["batch_pagina_inizio"] = inizio + 1
            frammento["batch_pagina_fine"] = min(inizio + max_pagine, len(pagine))
            elementi.append(frammento)
    batch = []
    corrente = []
    pagine_correnti = 0
    for documento in elementi:
        numero_pagine = max(1, len(documento.get("pagine") or []))
        if corrente and (len(corrente) >= max_documenti or pagine_correnti + numero_pagine > max_pagine):
            batch.append( corrente)
            corrente = []
            pagine_correnti = 0
        corrente.append(documento)
        pagine_correnti += numero_pagine
    if corrente:
        batch.append(corrente)
    return batch


def documento_publico(documento):
    campi = ["id", "nome", "sha256", "tipo_documento", "voce", "entry", "spedizioneId", "fileId", "p7m"]
    return {campo: documento[campo] for campo in campi if campo in documento}
