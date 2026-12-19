import unittest

from coerenza.pipeline import elaborare, metriche


ATTESE_MASON = [
    {"regola": "R04", "esito": "segnalazione"},
]


class MasonDevelopmentTests(unittest.TestCase):
    def test_mason_development_recall_false_alarms_and_citations(self):
        pratica = {
            "pratica_id": "VC-2026-0007-anonimizzato",
            "documenti": [
                {
                    "id": "cir-mason",
                    "nome": "CIR-sismabonus-2500006-anonimizzato.pdf",
                    "tipo_documento": "cir",
                    "voce": "sb-cir",
                    "pagine": [{"numero": 1, "testo": "Spesa 110.861 euro attribuita a Gino Mason"}],
                },
                {
                    "id": "delibera-mason",
                    "nome": "delibera-anonimizzata.pdf",
                    "tipo_documento": "delibera",
                    "voce": "sb-delibera",
                    "pagine": [{"numero": 1, "testo": "Riparto non allegato"}],
                },
            ],
        }

        def extractor(documento):
            if documento["id"] == "cir-mason":
                return {
                    "campi": [{"campo": "spesa_beneficiario", "valore": "110.861", "pagina": 1, "contesto": "Gino Mason / sub 1-10"}],
                    "note": [],
                }
            return {"campi": [], "note": []}

        risultato = elaborare(pratica, extractor, max_documenti=1)
        metriche_calculated = metriche(risultato, ATTESE_MASON)
        self.assertEqual(metriche_calculated["recall"], 1)
        self.assertEqual(metriche_calculated["falsi_allarmi"], 0)
        self.assertEqual(metriche_calculated["accuratezza_citazioni"], 1)
        self.assertTrue(any(esito["regola"] == "R04" for esito in risultato["esiti"]))
        self.assertIn("controlli_non_eseguibili", risultato)


if __name__ == "__main__":
    unittest.main()
