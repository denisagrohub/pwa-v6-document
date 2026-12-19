import asyncio
import os
from datetime import timedelta

import mistralai.workflows as workflows

from coerenza.clients import MistralClient, V6Client, ocr_con_fallback
from coerenza.pipeline import applica_decisioni, autorizza_dati, elaborare


def _v6(scrittura=False):
    variabile = "V6_COERENZA_TOKEN" if scrittura else "V6_DOCUMENTI_TOKEN"
    token = os.environ.get(variabile, "")
    if not token:
        raise RuntimeError(f"{variabile} mancante")
    base_url = os.environ.get("V6_API_URL", "")
    if not base_url:
        raise RuntimeError("V6_API_URL mancante")
    return V6Client(base_url, token)


def _mistral():
    return MistralClient()


@workflows.activity(name="v6_carica_riferimenti")
async def carica_riferimenti(input: dict) -> dict:
    pratica_id = input["pratica_id"]
    return _v6().materiale_pratica(pratica_id, scarica=False)


@workflows.activity(name="v6_elabora_documenti")
async def elabora_documenti(input: dict) -> dict:
    v6 = _v6()
    pratica = input.get("riferimenti")
    if not pratica:
        pratica = v6.materiale_pratica(input["pratica_id"], scarica=False)
    pratica = v6.completa_riferimenti(pratica)
    mistral = _mistral()
    return elaborare(
        pratica,
        mistral,
        ocr_callback=lambda contenuto, nome: ocr_con_fallback(mistral, v6, nome, contenuto),
        max_documenti=int(os.environ.get("V6_BATCH_DOCUMENTI", "10")),
        max_pagine=int(os.environ.get("V6_BATCH_PAGINE", "200")),
    )


@workflows.activity(name="v6_salva_coerenza")
async def salva_coerenza(input: dict) -> dict:
    return _v6(scrittura=True).salva_resultato(input["pratica_id"], input["risultato"])


@workflows.workflow.define(name="v6-coerenza-documentale")
class CoerenzaWorkflow:
    def __init__(self):
        self.decisioni = {}
        self.risultato = None

    @workflows.workflow.signal(name="valuta_esito")
    async def valuta_esito(self, esito_id: str, decisione: str, nota: str = "") -> None:
        if decisione not in {"approvata", "respinta"}:
            raise ValueError("decisione non valida")
        self.decisioni[esito_id] = {"decisione": decisione, "nota": nota}

    def _tutte_valutate(self):
        if not self.risultato:
            return False
        return all(esito["id"] in self.decisioni for esito in self.risultato["esiti"])

    @workflows.workflow.entrypoint
    async def run(self, input: dict) -> dict:
        test = input.get("modalita_test") is True
        autorizzato = autorizza_dati(input, os.environ)
        if not test and not autorizzato:
            self.risultato = {
                "schema": "v6-coerenza-1.0",
                "pratica_id": input.get("pratica_id"),
                "documenti": [],
                "batch": [],
                "esiti": [],
                "anomalie": [],
                "segnalazioni": [],
                "da_verificare": [],
                "controlli": [],
                "controlli_non_eseguibili": [{
                    "regola": None,
                    "nome": "Autorizzazione dati reali",
                    "motivo": "Dati reali non elaborati senza modalita_test o autorizzazione esplicita",
                }],
                "note_lette": [],
                "bozza_report": {"stato": "non_autorizzato", "esiti": []},
            }
            return self.risultato
        riferimenti = await carica_riferimenti(input)
        self.risultato = await elabora_documenti({"pratica_id": input["pratica_id"], "riferimenti": riferimenti})
        if self.risultato["esiti"]:
            try:
                await workflows.workflow.wait_condition(self._tutte_valutate, timeout=timedelta(hours=24))
            except asyncio.TimeoutError:
                pass
        self.risultato = applica_decisioni(self.risultato, self.decisioni)
        await salva_coerenza({"pratica_id": input["pratica_id"], "risultato": self.risultato})
        return self.risultato

    @workflows.workflow.query(name="stato_coerenza")
    def stato_coerenza(self) -> dict:
        return {
            "pratica_id": self.risultato.get("pratica_id") if self.risultato else None,
            "esiti": len(self.risultato["esiti"]) if self.risultato else 0,
            "valutate": len(self.decisioni),
            "completo": self._tutte_valutate(),
        }
