import unittest

from coerenza.accuracy import misura_accuratezza


class AccuracyTests(unittest.TestCase):
    def test_accuratezza_per_tipo_con_elenco_operatorio(self):
        risultato = {
            "campi_estratti": [
                {"origine": "estratto", "documento_id": "cir-1", "documento": "cir-1", "tipo_documento": "cir", "campo": "importo_sub", "valore": "2.862,97", "pagina": 1},
                {"origine": "estratto", "documento_id": "ape-1", "documento": "ape-1", "tipo_documento": "ape", "campo": "classe_ape_ante", "valore": "G", "pagina": 2},
                {"origine": "estratto", "documento_id": "ape-1", "documento": "ape-1", "tipo_documento": "ape", "campo": "data_ape", "valore": "13/03/2026", "pagina": 2},
            ]
        }
        atteso = {
            "pratica": "Pratica di test",
            "compilato_da": "Operatore di test",
            "data": "2026-12-19",
            "attese": [
                {"documento_id": "cir-1", "tipo_documento": "cir", "campo": "importo_sub", "valore": "2862.97", "pagina": 1},
                {"documento_id": "ape-1", "tipo_documento": "ape", "campo": "classe_ape_ante", "valore": "G", "pagina": 2},
            ],
        }
        misura = misura_accuratezza(risultato, atteso)
        self.assertEqual(misura["trovate"], 2)
        self.assertEqual(misura["extra"], 1)
        self.assertEqual(misura["per_tipo"]["cir"]["accuratezza"], 1)
        self.assertEqual(misura["per_tipo"]["ape"]["recall"], 1)
        self.assertEqual(misura["per_tipo"]["ape"]["accuratezza"], 0.5)

    def test_senza_autore_e_data_non_esiste_ground_truth(self):
        with self.assertRaises(ValueError):
            misura_accuratezza({"campi_estratti": []}, {"attese": []})


if __name__ == "__main__":
    unittest.main()
