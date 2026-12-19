import unittest

from test_documents import p7m_con_pdf

from coerenza.pipeline import applica_decisioni, autorizza_dati, elaborare, metriche


class PipelineTests(unittest.TestCase):
    def test_rules_run_on_all_batches_not_single_batch(self):
        pratica = {
            "pratica_id": "globale",
            "documenti": [
                {"id": "contratto", "nome": "contratto.pdf", "tipo_documento": "contratto", "pagine": [{"numero": 1, "testo": "particella 413"}]},
                {"id": "visura", "nome": "visura.pdf", "tipo_documento": "visura_catastale", "pagine": [{"numero": 1, "testo": "particella 1640"}]},
            ],
        }

        def extractor(documento):
            valore = "413" if documento["id"] == "contratto" else "1640"
            return {"campi": [{"campo": "particella", "valore": valore, "pagina": 1}], "note": []}

        risultato = elaborare(pratica, extractor, max_documenti=1)
        self.assertEqual(len(risultato["batch"]), 2)
        self.assertTrue(any(esito["regola"] == "R02" and esito["esito"] == "anomalia" for esito in risultato["esiti"]))

    def test_every_result_reports_non_executable_controls(self):
        risultato = elaborare(
            {"pratica_id": "vuota", "documenti": [{"id": "illeggibile", "nome": "scansione.pdf"}]},
            lambda documento: {"campi": [], "note": []},
        )
        self.assertIn("controlli_non_eseguibili", risultato)
        self.assertTrue(risultato["controlli_non_eseguibili"])
        self.assertTrue(all(controllo.get("motivo") for controllo in risultato["controlli_non_eseguibili"]))

    def test_p7m_is_ocr_processed_and_envelope_not_returned(self):
        pdf = b"%PDF-1.4\np7m test\n%%EOF"
        pratica = {
            "pratica_id": "firma",
            "documenti": [{
                "id": "ape-firmata",
                "nome": "ape-ante.p7m",
                "tipo_documento": "ape",
                "voce": "sb-ape-ante",
                "contenuto": p7m_con_pdf(pdf),
            }],
        }

        def ocr(contenuto, nome):
            self.assertEqual(contenuto, pdf)
            self.assertTrue(nome.endswith(".pdf"))
            return [{"numero": 1, "testo": "APE ANTE classe G"}]

        def extractor(documento):
            return {"campi": [{"campo": "classe_ape_ante", "valore": "G", "pagina": 1}], "note": []}

        risultato = elaborare(pratica, extractor, ocr_callback=ocr)
        self.assertTrue(risultato["documenti"][0]["p7m"]["estratto"])
        self.assertNotIn("contenuto", risultato["documenti"][0])
        self.assertEqual(risultato["documenti"][0]["p7m"]["verifica_firma"], "non_eseguita")

    def test_free_text_credit_note_is_signal(self):
        pratica = {
            "pratica_id": "note",
            "documenti": [{"id": "nc", "nome": "note-credito.pdf", "tipo_documento": "nota_credito", "pagine": [{"numero": 1, "testo": "nota"}]}],
        }
        risultato = elaborare(pratica, lambda documento: {"campi": [], "note": [{"testo": "Nota di credito 195 con storno", "pagina": 1}]})
        self.assertTrue(any(esito["regola"] == "R09" and esito["esito"] == "segnalazione" for esito in risultato["esiti"]))

    def test_operator_decisions_populate_report_only_after_approval(self):
        pratica = {
            "pratica_id": "approvazione",
            "documenti": [
                {"id": "fat", "nome": "fat.pdf", "tipo_documento": "fattura", "pagine": [{"numero": 1, "testo": "x"}]},
                {"id": "vis", "nome": "vis.pdf", "tipo_documento": "visura_catastale", "pagine": [{"numero": 1, "testo": "x"}]},
            ],
        }

        def extractor(documento):
            valore = "cointestati" if documento["id"] == "fat" else "1/1 separati"
            return {"campi": [{"campo": "proprietario_sub", "valore": valore, "pagina": 1, "contesto": "sub 2"}], "note": []}

        risultato = elaborare(pratica, extractor)
        self.assertEqual(risultato["bozza_report"]["esiti"], [])
        anomalia = next(esito for esito in risultato["esiti"] if esito["regola"] == "R01")
        decisioni = {anomalia["id"]: {"decisione": "approvata", "nota": "verificata"}}
        finale = applica_decisioni(risultato, decisioni)
        self.assertEqual(finale["bozza_report"]["stato"], "completa")
        self.assertEqual(len(finale["bozza_report"]["esiti"]), 1)
        self.assertEqual(finale["bozza_report"]["esiti"][0]["decisione"], "approvata")

    def test_metrics_count_extra_findings_for_operator_review(self):
        risultato = {
            "esiti": [
                {"id": "a", "regola": "R01", "esito": "anomalia", "fonti": [{"documento": "a.pdf", "pagina": 1, "campo": "x", "valore": "1"}]},
                {"id": "b", "regola": "R02", "esito": "anomalia", "fonti": [{"documento": "b.pdf", "pagina": 2, "campo": "y", "valore": "2"}]},
            ]
        }
        metriche_calculated = metriche(risultato, [{"regola": "R01", "esito": "anomalia"}])
        self.assertEqual(metriche_calculated["recall"], 1)
        self.assertEqual(metriche_calculated["falsi_allarmi"], 1)
        self.assertEqual(metriche_calculated["accuratezza_citazioni"], 1)

    def test_practice_sheet_feeds_year_and_bonus_comparisons(self):
        pratica = {
            "pratica_id": "scheda",
            "tipologia": "superbonus110",
            "sottotipologia": "ecobonus",
            "multiutenza": False,
            "quote": [{"anno": 2026, "importoNominale": 1100}],
            "documenti": [
                {"id": "cassetto", "nome": "cassetto.pdf", "tipo_documento": "cassetto", "pagine": [{"numero": 1, "testo": "2026"}]},
                {"id": "cir", "nome": "CIR.pdf", "tipo_documento": "cir", "pagine": [{"numero": 1, "testo": "CIR"}]},
            ],
        }

        def extractor(documento):
            if documento["id"] == "cassetto":
                return {"campi": [{"campo": "importo_anno", "valore": 1000, "pagina": 1, "contesto": "2026"}], "note": []}
            return {"campi": [{"campo": "tipo_bonus", "valore": "supersismabonus", "pagina": 1}], "note": []}

        risultato = elaborare(pratica, extractor)
        self.assertTrue(any(esito["regola"] == "R12" and esito["esito"] == "anomalia" for esito in risultato["esiti"]))
        self.assertTrue(any(esito["regola"] == "R14" and esito["esito"] == "anomalia" for esito in risultato["esiti"]))
        self.assertTrue(any(fonte["documento"] == "Scheda pratica" for esito in risultato["esiti"] for fonte in esito["fonti"]))

    def test_real_data_gate_requires_test_mode_or_explicit_authorization(self):
        self.assertFalse(autorizza_dati({}, {}))
        self.assertTrue(autorizza_dati({"modalita_test": True}, {}))
        self.assertTrue(autorizza_dati({"autorizzazione_dati_reali": True}, {}))
        self.assertTrue(autorizza_dati({}, {"V6_ALLOW_REAL_DATA": "1"}))


if __name__ == "__main__":
    unittest.main()
