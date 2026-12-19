import unittest

from coerenza.clients import ClientError, MistralClient
from coerenza.local import LocalExtractor
from coerenza.pipeline import applica_conferme, elaborare


def documento(tipo, testo, nome="documento.pdf"):
    return {
        "id": nome,
        "nome": nome,
        "tipo_documento": tipo,
        "voce": "sb-test",
        "pagine": [{"numero": 1, "testo": testo}],
    }


class LocalExtractorTests(unittest.TestCase):
    def setUp(self):
        self.extractor = LocalExtractor()

    def test_interfaccia_comune_e_candidati_con_frammento(self):
        self.assertTrue(hasattr(MistralClient(), "estrai"))
        risultato = self.extractor.estrai(documento("visura_catastale", "Foglio 4 Particella 1640 Sub 16 Proprietà 1/1 Mario Rossi"))
        self.assertEqual(set(risultato), {"campi", "note"})
        self.assertTrue(risultato["campi"])
        for campo in risultato["campi"]:
            self.assertIn("valore", campo)
            self.assertEqual(campo["pagina"], 1)
            self.assertTrue(campo["frammento"])
            self.assertTrue(campo["richiede_conferma"])

    def test_visure_cir_enea_ape_e_polizza(self):
        casi = {
            "visura_catastale": "Foglio 4 Particella 1640 Sub 16",
            "cir": "CIR 2500040 Sub 13 spesa 2.862,97 €",
            "enea": "Data asseverazione 13/03/2026 importo lavori 500.000 € ALLEGATO polizza",
            "ape": "APE ante classe G APE post classe A2 data emissione 13/03/2026",
            "polizza": "Massimale 370.000 € scadenza 03/12/2026",
        }
        for tipo, testo in casi.items():
            with self.subTest(tipo=tipo):
                risultato = self.extractor.estrai(documento(tipo, testo))
                self.assertTrue(risultato["campi"], tipo)
                self.assertTrue(all(campo["richiede_conferma"] for campo in risultato["campi"]))

    def test_contratti_delibere_e_note_di_credito_sono_solo_segnalazioni(self):
        for tipo in ("contratto", "delibera", "nota_credito"):
            with self.subTest(tipo=tipo):
                risultato = self.extractor.estrai(documento(tipo, "Nota di credito 195 con storno parziale"))
                self.assertEqual(risultato["campi"], [])
                self.assertEqual(len(risultato["note"]), 1)
                self.assertTrue(risultato["note"][0]["richiede_conferma"])
                self.assertEqual(risultato["note"][0]["segnalazione"], tipo)
                pratica = {"pratica_id": "segnali-test", "modalita_locale": True, "documenti": [documento(tipo, "Nota di credito 195 con storno")]}
                primitivo = elaborare(pratica, self.extractor)
                self.assertEqual(len(primitivo["segnalazioni_operatore"]), 1)
                self.assertEqual(primitivo["segnalazioni_operatore"][0]["campo"], "nota_credito" if tipo == "nota_credito" else "segnalazione_operatore")

    def test_importi_e_proprieta_sono_normalizzati_senza_falsi_campi(self):
        cir = self.extractor.estrai(documento("cir", "Sub 13 spesa 110.861 €"))
        importo = next(c for c in cir["campi"] if c["campo"] == "importo_sub")
        self.assertEqual(importo["valore"], 110861.0)
        cir_euro = self.extractor.estrai(documento("cir", "Sub 13 spesa 110861 Euro"))
        self.assertEqual(next(c for c in cir_euro["campi"] if c["campo"] == "importo_sub")["valore"], 110861.0)
        enea = self.extractor.estrai(documento("enea", "importo lavori 500.000 €"))
        self.assertFalse(any(c["campo"] == "importo_sub" for c in enea["campi"]))
        visura = self.extractor.estrai(documento("visura_catastale", "Sub 16 Proprietà 1/1 Mario Rossi"))
        self.assertEqual(next(c for c in visura["campi"] if c["campo"] == "quota_sub")["valore"], "1/1")
        self.assertEqual(next(c for c in visura["campi"] if c["campo"] == "proprietario_sub")["valore"], "Mario Rossi")

    def test_altri_tipi_non_vengono_inventati(self):
        with self.assertRaises(ClientError):
            self.extractor.estrai(documento("fattura", "Fattura 108 del 17/12/2025"))


class ConfermaCampiTests(unittest.TestCase):
    def test_regole_usano_campi_solo_dopo_conferma(self):
        pratica = {
            "pratica_id": "mason-test",
            "modalita_locale": True,
            "documenti": [
                documento("visura_catastale", "Particella 1640", "visura-a.pdf"),
                documento("visura_catastale", "Particella 413", "visura-b.pdf"),
            ],
        }
        primitivo = elaborare(pratica, LocalExtractor())
        self.assertFalse(any(esito["regola"] == "R02" and esito["esito"] == "anomalia" for esito in primitivo["esiti"]))
        candidati = [c for c in primitivo["campi_estratti"] if c["campo"] == "particella"]
        self.assertEqual(len(candidati), 2)
        conferme = {
            campo["campo_id"]: {"decisione": "confermato", "operatore": "Denis", "data": "2026-12-19T00:00:00Z"}
            for campo in candidati
        }
        finale = applica_conferme(primitivo, conferme, pratica)
        self.assertTrue(any(esito["regola"] == "R02" and esito["esito"] == "anomalia" for esito in finale["esiti"]))
        self.assertTrue(all(c["stato_conferma"] == "confermato" for c in finale["campi_estratti"] if c["campo"] == "particella"))

    def test_nota_credito_resta_in_attesa_finche_non_viene_confermata(self):
        pratica = {
            "pratica_id": "nota-test",
            "modalita_locale": True,
            "documenti": [documento("nota_credito", "Nota di credito 195 con storno")],
        }
        primitivo = elaborare(pratica, LocalExtractor())
        self.assertFalse(any(esito["regola"] == "R09" for esito in primitivo["esiti"]))
        nota = next(c for c in primitivo["campi_estratti"] if c["campo"] == "nota_credito")
        finale = applica_conferme(primitivo, {nota["campo_id"]: {"decisione": "confermato"}}, pratica)
        self.assertTrue(any(esito["regola"] == "R09" and esito["esito"] == "segnalazione" for esito in finale["esiti"]))
        self.assertEqual(len(finale["segnalazioni_operatore"]), 1)
        self.assertEqual(finale["segnalazioni_operatore"][0]["stato_conferma"], "confermato")


if __name__ == "__main__":
    unittest.main()
