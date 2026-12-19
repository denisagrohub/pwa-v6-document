import base64
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request

from .catalog import CAMPI_ESTRAZIONE


class ClientError(RuntimeError):
    pass


def _mime(nome):
    nome = str(nome).lower()
    if nome.endswith(".pdf"):
        return "application/pdf"
    if nome.endswith((".png",)):
        return "image/png"
    if nome.endswith((".jpg", ".jpeg")):
        return "image/jpeg"
    if nome.endswith((".webp",)):
        return "image/webp"
    return None


def _tipo_da_voce(codice, nome=""):
    nome_testo = str(nome or "").lower()
    if re.search(r"(?:^|[^a-z0-9])cir(?:[^a-z0-9]|$)", nome_testo):
        return "cir"
    if re.search(r"note?\s+di\s+credito|nota[-_ ]di[-_ ]credito|nota[-_ ]credito", nome_testo):
        return "nota_credito"
    if "millesim" in nome_testo or "piano di riparto" in nome_testo:
        return "tabella_millesimi"
    if "accordo" in nome_testo:
        return "accordo"
    if "contabil" in nome_testo:
        return "contabile"
    if "delibera" in nome_testo:
        return "delibera"
    if "verbale" in nome_testo:
        return "verbale"
    if "attestazione" in nome_testo and ("bancaria" in nome_testo or "titolarita" in nome_testo):
        return "attestazione_bancaria"
    if "iban" in nome_testo:
        return "iban"

    codice_testo = str(codice or "").lower()
    testo = nome_testo if not codice_testo or codice_testo.endswith("-extra") else codice_testo
    if "visura-catastale" in testo or "visura-pre" in testo or "visura-post" in testo or "visura catastale" in testo:
        return "visura_catastale"
    if "fattur" in testo:
        return "fattura"
    if "bonific" in testo:
        return "bonifico"
    if "contratt" in testo:
        return "contratto"
    if "enea" in testo or "as-tecnica" in testo or "asseverazione" in testo:
        return "enea"
    if "ape" in testo:
        return "ape"
    if "polizz" in testo:
        return "polizza"
    if "durc" in testo:
        return "durc"
    if "protesti" in testo:
        return "visura_protesti"
    if "visura" in testo and "camerale" in testo:
        return "visura_camerale"
    if "delibera" in testo:
        return "delibera"
    if "opzione" in testo:
        return "opzione"
    if "sal" in testo:
        return "sal"
    if "cir" in testo:
        return "cir"
    if "cassetto" in testo:
        return "cassetto"
    if "iban" in testo or "banche" in testo:
        return "iban"
    return "documento_presente"


class V6Client:
    def __init__(self, base_url, token, timeout=120):
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.timeout = timeout

    def _request(self, method, path, raw=False):
        request = urllib.request.Request(
            self.base_url + path,
            method=method,
            headers={"Authorization": "Bearer " + self.token, "Accept": "application/json" if not raw else "application/octet-stream"},
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                data = response.read()
                if raw:
                    return data
                return json.loads(data.decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raise ClientError(f"V6 HTTP {exc.code} per {path}") from exc
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            raise ClientError(f"V6 non raggiungibile per {path}") from exc

    def pratica(self, pratica_id):
        risultato = self._request("GET", "/api/app/gestione/crediti/" + urllib.parse.quote(pratica_id))
        return risultato.get("pratica") or risultato

    def kyc(self, tenant):
        path = "/api/app/gestione/crediti-cedente?" + urllib.parse.urlencode({"tenant": tenant})
        risultato = self._request("GET", path)
        return risultato.get("scheda") or risultato

    def file(self, spedizione_id, file_id, entry=None):
        path = f"/api/app/gestione/spedizioni/{urllib.parse.quote(spedizione_id)}/files/{urllib.parse.quote(file_id)}"
        if entry:
            path += "?" + urllib.parse.urlencode({"entry": entry})
        return self._request("GET", path, raw=True)

    def ocr(self, nome, contenuto, modalita=None):
        mime = _mime(nome)
        if not mime:
            raise ClientError("OCR V6 supporta solo PDF e immagini")
        if not contenuto or len(contenuto) > 20 * 1024 * 1024:
            raise ClientError("File OCR V6 vuoto o oltre 20 MB")
        parametri = {"nome": nome}
        if modalita:
            parametri["modalita"] = modalita
        path = "/api/app/gestione/ocr?" + urllib.parse.urlencode(parametri)
        request = urllib.request.Request(
            self.base_url + path,
            data=contenuto,
            method="POST",
            headers={"Authorization": "Bearer " + self.token, "Content-Type": mime, "Accept": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                risultato = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raise ClientError(f"V6 OCR HTTP {exc.code}") from exc
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            raise ClientError("V6 OCR non raggiungibile") from exc
        if not risultato.get("ok"):
            raise ClientError(str(risultato.get("error") or "OCR V6 non riuscito"))
        pagine = risultato.get("pagineTesto")
        if not isinstance(pagine, list) or not pagine:
            pagine = [risultato.get("testo", "")]
        return [{"numero": index + 1, "testo": str(testo or "")} for index, testo in enumerate(pagine)]

    def materiale_pratica(self, pratica_id, scarica=True):
        pratica = self.pratica(pratica_id)
        scheda = self.kyc(pratica.get("tenant"))
        documenti = []
        for ambito, voci in (("pratica", pratica.get("voci", [])), ("kyc", scheda.get("voci", []))):
            for voce in voci:
                for file in voce.get("files", []) or []:
                    entry = file.get("entry")
                    nome = file.get("nome") or file.get("fileId")
                    if entry and not str(nome).endswith(str(entry)):
                        nome = str(nome).rstrip("/") + "/" + str(entry)
                    documento = {
                        "id": f"{ambito}:{voce.get('codice')}:{file.get('fileId')}:{entry or ''}",
                        "nome": nome,
                        "sha256": file.get("sha256"),
                        "spedizioneId": file.get("spedizioneId"),
                        "fileId": file.get("fileId"),
                        "entry": entry,
                        "voce": voce.get("codice"),
                        "tipo_documento": _tipo_da_voce(voce.get("codice"), nome),
                        "formato": str(nome).rsplit(".", 1)[-1] if "." in str(nome) else None,
                    }
                    if scarica:
                        try:
                            documento["contenuto"] = self.file(file["spedizioneId"], file["fileId"], entry)
                        except Exception as exc:
                            documento["errore_estrazione"] = str(exc)
                    documenti.append(documento)
        pratica["documenti"] = documenti
        return pratica

    def completa_riferimenti(self, pratica):
        for documento in pratica.get("documenti", []) or []:
            if documento.get("contenuto") or not documento.get("spedizioneId") or not documento.get("fileId"):
                continue
            try:
                documento["contenuto"] = self.file(documento["spedizioneId"], documento["fileId"], documento.get("entry"))
            except Exception as exc:
                documento["errore_estrazione"] = str(exc)
        return pratica

    def salva_resultato(self, pratica_id, risultato):
        path = "/api/app/gestione/crediti/" + urllib.parse.quote(pratica_id) + "/coerenza-studio"
        request = urllib.request.Request(
            self.base_url + path,
            data=json.dumps(risultato, ensure_ascii=False).encode("utf-8"),
            method="POST",
            headers={"Authorization": "Bearer " + self.token, "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raise ClientError(f"V6 HTTP {exc.code} per salvataggio coerenza") from exc
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            raise ClientError("V6 non raggiungibile per salvataggio coerenza") from exc


class MistralClient:
    def __init__(self, api_key=None, base_url=None, modello_ocr=None, modello_estrazione=None, timeout=180):
        self.api_key = api_key or os.environ.get("MISTRAL_API_KEY", "")
        self.base_url = (base_url or os.environ.get("MISTRAL_API_URL", "https://api.eu.mistral.ai")).rstrip("/")
        self.modello_ocr = modello_ocr or os.environ.get("MISTRAL_OCR_MODEL", "mistral-ocr-latest")
        self.modello_estrazione = modello_estrazione or os.environ.get("MISTRAL_EXTRACTION_MODEL", "mistral-small-4-0-26-03")
        self.timeout = timeout

    def _post(self, path, payload):
        if not self.api_key:
            raise ClientError("MISTRAL_API_KEY mancante")
        request = urllib.request.Request(
            self.base_url + path,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            method="POST",
            headers={"Authorization": "Bearer " + self.api_key, "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raise ClientError(f"Mistral HTTP {exc.code} per {path}") from exc
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            raise ClientError(f"Mistral non raggiungibile per {path}") from exc

    def ocr(self, nome, contenuto):
        mime = _mime(nome)
        if not mime:
            raise ClientError("OCR supporta solo PDF e immagini")
        if not contenuto or len(contenuto) > 50 * 1024 * 1024:
            raise ClientError("File OCR vuoto o oltre 50 MB")
        uri = "data:" + mime + ";base64," + base64.b64encode(contenuto).decode("ascii")
        risultato = self._post("/v1/ocr", {
            "model": self.modello_ocr,
            "document": {"type": "document_url", "document_url": uri},
            "include_image_base64": False,
        })
        pagine = risultato.get("pages") or []
        if not pagine:
            raise ClientError("OCR senza pagine")
        return [{"numero": index + 1, "testo": pagina.get("markdown", "")} for index, pagina in enumerate(pagine)]

    def estrai(self, documento):
        testi = "\n\n".join(f"[Pagina {pagina['numero']}]\n{pagina.get('testo', '')}" for pagina in documento.get("pagine", []))
        if not testi.strip():
            raise ClientError("nessun testo OCR da estrarre")
        campi = ", ".join(CAMPI_ESTRAZIONE)
        prompt = (
            "Estrai solo i campi richiesti dal documento OCR. Non decidere anomalie e non inventare valori. "
            "Restituisci JSON con campi [{\"campo\", \"valore\", \"pagina\", \"contesto\"}] e note "
            "[{\"testo\", \"pagina\"}]. Campi ammessi: " + campi + ". "
            "Usa null per pagina se non leggibile; contesto per sub, Beneficiario, anno o numero fattura. "
            "Documento: " + str(documento.get("nome", "")) + "\nTipo: " + str(documento.get("tipo_documento", "")) + "\n" + testi
        )
        risultato = self._post("/v1/chat/completions", {
            "model": self.modello_estrazione,
            "temperature": 0,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": "Sei un estrattore di campi documentali in italiano. Restituisci solo JSON valido."},
                {"role": "user", "content": prompt},
            ],
        })
        contenuto = (((risultato.get("choices") or [{}])[0].get("message") or {}).get("content"))
        if isinstance(contenuto, dict):
            return contenuto
        try:
            return json.loads(contenuto or "{}")
        except json.JSONDecodeError as exc:
            raise ClientError("Il modello non ha restituito JSON valido") from exc


def ocr_con_fallback(mistral, v6, nome, contenuto):
    try:
        return mistral.ocr(nome, contenuto)
    except Exception as errore_mistral:
        try:
            return v6.ocr(nome, contenuto)
        except Exception as errore_v6:
            raise ClientError(
                f"OCR Mistral non riuscito ({errore_mistral}); fallback V6 non riuscito ({errore_v6})"
            ) from errore_v6
