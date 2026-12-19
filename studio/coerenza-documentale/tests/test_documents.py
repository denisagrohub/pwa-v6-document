import unittest

from coerenza.documents import P7MError, crea_batch, estrai_payload_p7m, prepara_documento


def tlv(tag, content):
    length = len(content)
    if length < 128:
        encoded = bytes([length])
    else:
        raw = length.to_bytes((length.bit_length() + 7) // 8, "big")
        encoded = bytes([0x80 | len(raw)]) + raw
    return bytes([tag]) + encoded + content


def sequence(*items):
    return tlv(0x30, b"".join(items))


def oid(hex_value):
    return tlv(0x06, bytes.fromhex(hex_value))


def context(value):
    return tlv(0xA0, value)


def p7m_con_pdf(pdf):
    encap = sequence(oid("2a864886f70d010701"), context(tlv(0x04, pdf)))
    signed = sequence(tlv(0x02, b"\x01"), tlv(0x31, b""), encap)
    return sequence(oid("2a864886f70d010702"), context(signed))


class DocumentTests(unittest.TestCase):
    def test_p7m_payload_is_extracted(self):
        pdf = b"%PDF-1.4\ncontenuto di prova\n%%EOF"
        self.assertEqual(estrai_payload_p7m(p7m_con_pdf(pdf)), pdf)

    def test_p7m_without_pdf_is_rejected(self):
        with self.assertRaises(P7MError):
            estrai_payload_p7m(sequence(oid("2a864886f70d010702"), context(sequence())))

    def test_p7m_is_prepared_for_ocr_without_keeping_envelope(self):
        pdf = b"%PDF-1.4\ntest\n%%EOF"
        documento = prepara_documento(
            {"nome": "ape-ante.p7m", "contenuto": p7m_con_pdf(pdf)},
            ocr_callback=lambda content, name: [{"numero": 1, "testo": "APE ANTE"}],
        )
        self.assertTrue(documento["p7m"]["estratto"])
        self.assertEqual(documento["p7m"]["verifica_firma"], "non_eseguita")
        self.assertEqual(documento["pagine"][0]["testo"], "APE ANTE")
        self.assertNotIn("contenuto", documento)

    def test_batch_splits_large_documents_and_respects_limits(self):
        documents = [
            {"id": "a", "pagine": [{"numero": n, "testo": str(n)} for n in range(1, 6)]},
            {"id": "b", "pagine": [{"numero": 1, "testo": "b"}]},
        ]
        batches = crea_batch(documents, max_documenti=1, max_pagine=3)
        self.assertEqual(len(batches), 3)
        self.assertTrue(all(len(group) <= 1 for group in batches))
        self.assertTrue(all(sum(len(doc.get("pagine", [])) for doc in group) <= 3 for group in batches))


if __name__ == "__main__":
    unittest.main()
