import unittest

from coerenza.clients import MistralClient, V6Client, _tipo_da_voce


class ClientTests(unittest.TestCase):
    def test_extraction_model_receives_ocr_text_not_raw_document(self):
        client = MistralClient(api_key="test", base_url="https://api.eu.mistral.ai")
        captured = {}

        def post(path, payload):
            captured["path"] = path
            captured["payload"] = payload
            return {"choices": [{"message": {"content": '{"campi": [], "note": []}'}}]}

        client._post = post
        client.estrai({
            "nome": "visura.pdf",
            "tipo_documento": "visura_catastale",
            "contenuto": b"RAW-SECRET-NOT-FOR-CHAT",
            "pagine": [{"numero": 1, "testo": "Particella 1640 sub 16"}],
        })
        testo_modello = captured["payload"]["messages"][1]["content"]
        self.assertEqual(captured["path"], "/v1/chat/completions")
        self.assertIn("Particella 1640", testo_modello)
        self.assertNotIn("RAW-SECRET-NOT-FOR-CHAT", testo_modello)
        self.assertNotIn("base64", testo_modello)

    def test_ocr_uses_eu_endpoint_and_returns_pages(self):
        client = MistralClient(api_key="test", base_url="https://api.eu.mistral.ai")
        captured = {}

        def post(path, payload):
            captured["path"] = path
            captured["payload"] = payload
            return {"pages": [{"markdown": "testo pagina"}]}

        client._post = post
        pagine = client.ocr("doc.pdf", b"%PDF-test")
        self.assertEqual(captured["path"], "/v1/ocr")
        self.assertEqual(captured["payload"]["document"]["type"], "document_url")
        self.assertTrue(captured["payload"]["document"]["document_url"].startswith("data:application/pdf;base64,"))
        self.assertEqual(pagine[0]["testo"], "testo pagina")

    def test_v6_references_do_not_download_files(self):
        class FakeV6(V6Client):
            def __init__(self):
                super().__init__("https://v6.invalid", "token")

            def pratica(self, pratica_id):
                return {"id": pratica_id, "tenant": "t1", "voci": [{"codice": "sb-fatture", "files": [{"spedizioneId": "sp1", "fileId": "f1", "nome": "fat.pdf", "sha256": "a" * 64}]}]}

            def kyc(self, tenant):
                return {"voci": []}

            def file(self, spedizione_id, file_id, entry=None):
                raise AssertionError("download non atteso")

        client = FakeV6()
        pratica = client.materiale_pratica("p1", scarica=False)
        self.assertEqual(len(pratica["documenti"]), 1)
        self.assertNotIn("contenuto", pratica["documenti"][0])
        self.assertEqual(pratica["documenti"][0]["tipo_documento"], "fattura")

    def test_filename_identifies_specific_documents_on_generic_voice(self):
        casi = {
            "CIR-sismabonus-2500006.pdf": "cir",
            "nota-credito-195.pdf": "nota_credito",
            "delibera-assemblea.pdf": "delibera",
            "tabelle-millesimali.pdf": "tabella_millesimi",
            "attestazione-bancaria-iban.pdf": "attestazione_bancaria",
            "visura-catastale.pdf": "visura_catastale",
        }
        for nome, tipo in casi.items():
            with self.subTest(nome=nome):
                self.assertEqual(_tipo_da_voce("sb-extra", nome), tipo)


if __name__ == "__main__":
    unittest.main()
