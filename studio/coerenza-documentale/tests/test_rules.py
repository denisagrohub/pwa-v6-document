import unittest

from coerenza.catalog import CATALOGO_REGOLE
from coerenza.rules import valuta_regole


def oss(campo, valore, documento, tipo, pagina=1, contesto="", sha=None):
    return {
        "campo": campo,
        "valore": valore,
        "documento_id": documento,
        "documento": documento + ".pdf",
        "tipo_documento": tipo,
        "pagina": pagina,
        "contesto": contesto,
        "sha256": sha or documento,
    }


def esiti_per(regola, osservazioni, pratica=None):
    risultato = valuta_regole(osservazioni, pratica or {})
    return [esito for esito in risultato["esiti"] if esito["regola"] == regola]


class RuleTests(unittest.TestCase):
    def test_catalog_has_17_rules(self):
        self.assertEqual(len(CATALOGO_REGOLE), 17)
        self.assertEqual([r["id"] for r in CATALOGO_REGOLE], [f"R{n:02d}" for n in range(1, 18)])

    def test_r01_owner_conflict(self):
        esito = esiti_per("R01", [
            oss("proprietario_sub", "Salamone/Manduca", "fat127", "fattura", contesto="sub 2"),
            oss("proprietario_sub", "1/1 Salamone", "visura", "visura_catastale", contesto="sub 2"),
        ])
        self.assertEqual([e["esito"] for e in esito], ["anomalia"])
        self.assertEqual(len(esito[0]["fonti"]), 2)

    def test_r02_cadastral_conflict(self):
        esito = esiti_per("R02", [
            oss("particella", "413", "contratto", "contratto"),
            oss("particella", "1640", "visura", "visura_catastale"),
        ])
        self.assertEqual(esito[0]["esito"], "anomalia")

    def test_r03_sub_amount_conflict(self):
        esito = esiti_per("R03", [
            oss("importo_sub", "2.862,97", "cir", "cir", contesto="sub 11"),
            oss("importo_sub", "3.000,00", "enea", "enea", contesto="sub 11"),
        ])
        self.assertEqual(esito[0]["esito"], "anomalia")

    def test_r04_missing_distribution_base_is_signal(self):
        esito = esiti_per("R04", [oss("spesa_beneficiario", "110.861", "cir", "cir", contesto="Gino Mason")])
        self.assertEqual(esito[0]["esito"], "segnalazione")

    def test_r05_date_conflict(self):
        esito = esiti_per("R05", [
            oss("data_delibera", "23/06/2021", "verbale", "verbale"),
            oss("data_delibera", "20/06/2021", "enea", "enea"),
        ])
        self.assertEqual(esito[0]["esito"], "anomalia")

    def test_r06_declared_attachment_missing(self):
        esito = esiti_per("R06", [oss("allegato_dichiarato", ["polizza", "APE"], "enea", "enea")])
        self.assertEqual(esito[0]["esito"], "anomalia")
        self.assertIn("polizza", esito[0]["descrizione"])

    def test_r07_policy_limit_conflict(self):
        esito = esiti_per("R07", [
            oss("massimale_polizza", "370.000", "polizza", "polizza", contesto="lavori"),
            oss("importo_lavori", "500.000", "enea", "enea", contesto="lavori"),
        ])
        self.assertEqual(esito[0]["esito"], "anomalia")

    def test_r08_ape_conflict(self):
        esito = esiti_per("R08", [
            oss("sal_riferimento", "SAL 2", "ape-ante", "ape", contesto="finale"),
            oss("sal_riferimento", "SAL 3", "enea-finale", "enea", contesto="finale"),
        ])
        self.assertEqual(esito[0]["esito"], "anomalia")

    def test_r09_credit_note_is_signal(self):
        esito = esiti_per("R09", [oss("nota_credito", "Nota di credito 195 con storno", "nc195", "nota_credito")])
        self.assertEqual(esito[0]["esito"], "segnalazione")

    def test_r10_missing_payment_is_anomaly(self):
        esito = esiti_per("R10", [oss("importo_fattura", "100", "fat137", "fattura", contesto="137")])
        self.assertEqual(esito[0]["esito"], "anomalia")

    def test_r10_matching_pair_does_not_create_anomaly(self):
        esito = esiti_per("R10", [
            oss("importo_fattura", "100", "fat137", "fattura", contesto="137"),
            oss("importo_bonifico", "100", "bon137", "bonifico", contesto="137"),
        ])
        self.assertEqual(esito, [])

    def test_r11_option_date_is_signal_not_fiscal_verdict(self):
        esito = esiti_per("R11", [
            oss("data_opzione", "2025-01-10", "opzione", "opzione"),
            oss("data_fattura", "2025-12-17", "fat128", "fattura"),
        ])
        self.assertEqual(esito[0]["esito"], "segnalazione")
        self.assertIn("professionista fiscale", esito[0]["descrizione"])

    def test_r12_year_amount_conflict(self):
        esito = esiti_per("R12", [
            oss("importo_anno", "1000", "cassetto", "cassetto", contesto="2026"),
            oss("importo_anno", "1100", "pratica", "pratica", contesto="2026"),
        ])
        self.assertEqual(esito[0]["esito"], "anomalia")

    def test_r13_expired_document(self):
        esito = esiti_per("R13", [oss("data_scadenza", "2026-12-03", "durc", "durc")], {"data_consegna": "2026-12-19"})
        self.assertEqual(esito[0]["esito"], "anomalia")

    def test_r14_bonus_type_conflict(self):
        esito = esiti_per("R14", [
            oss("sottotipologia", "ecobonus", "pratica", "pratica"),
            oss("tipo_bonus", "supersismabonus", "cir", "cir"),
        ])
        self.assertEqual(esito[0]["esito"], "anomalia")

    def test_r15_private_contract_cadastral_conflict(self):
        esito = esiti_per("R15", [
            oss("particella_contratto", "413", "contratto", "contratto"),
            oss("particella", "1640", "visura", "visura_catastale"),
            oss("firma_contratto", "firmato", "contratto", "contratto"),
        ])
        self.assertTrue(any(e["esito"] == "anomalia" for e in esito))

    def test_r16_iban_holder_conflict(self):
        esito = esiti_per("R16", [
            oss("intestatario_iban", "Altra Srl", "iban", "iban"),
            oss("ragione_sociale", "BHR S.r.l.", "visura", "visura_camerale"),
            oss("attestazione_bancaria", "presentata", "attestazione", "attestazione_bancaria"),
        ])
        self.assertEqual(esito[0]["esito"], "anomalia")

    def test_r17_same_file_multiple_voices(self):
        esito = esiti_per("R17", [
            oss("voce_documento", "sb-evidenza-credito", "stesso", "documento_presente", sha="same"),
            oss("voce_documento", "sb-titolo-titolarita", "stesso", "documento_presente", sha="same"),
            oss("nome_file", "notifica-asid.pdf", "stesso", "documento_presente", sha="same"),
            oss("formato_file", "pdf", "stesso", "documento_presente", sha="same"),
        ])
        self.assertTrue(any(e["esito"] == "anomalia" for e in esito))

    def test_unreadable_field_is_da_verificare_with_reason(self):
        risultato = valuta_regole([oss("particella", None, "visura", "visura_catastale", pagina=None)])
        self.assertTrue(any(e["esito"] == "da_verificare" for e in risultato["esiti"]))
        self.assertTrue(risultato["controlli_non_eseguibili"])
        self.assertTrue(all("motivo" in controllo for controllo in risultato["controlli_non_eseguibili"]))


if __name__ == "__main__":
    unittest.main()
