#!/usr/bin/env python3
"""Modelli grafici 'Debrief di attività' V6 Impresa (A4, 1 pagina, solo grafica fissa).
Uso: python3 genera_modelli_debrief.py   ->  modello-debrief-2firme.pdf, modello-debrief-3firme.pdf
Loghi (PNG, nella stessa cartella): logo_v6impresa.png (principale), logo_v6sign.png,
logo_v6chat.png (se manca, resta lo slot tratteggiato 40x40 da sostituire)."""
from pathlib import Path
from reportlab.pdfgen import canvas
from reportlab.lib.colors import HexColor
from reportlab.lib.utils import ImageReader

HERE = Path(__file__).resolve().parent
W, H = 595.28, 841.89
# Palette: modificabile qui (brand V6 = blu notte + oro, coerente con i loghi)
P = dict(primary="#0D2347", title="#0D2347", gold="#C98A3C", text="#1E1B3A",
         grey="#8B88A0", soft="#F4F6FA", line="#D9DEE9", border="#C5CCDC")
C = {k: HexColor(v) for k, v in P.items()}


def spaced(c, x, y, s, font, size, track, color, align="l"):
    """Testo con tracking (spaziatura lettere)."""
    c.setFont(font, size); c.setFillColor(color)
    w = sum(c.stringWidth(ch, font, size) for ch in s) + track * (len(s) - 1)
    if align == "c": x -= w / 2
    t = c.beginText(x, y); t.setFont(font, size); t.setCharSpace(track); t.textOut(s); t.setCharSpace(0)
    c.drawText(t)


def logo(c, name, x, y, h):
    p = HERE / name
    if not p.exists(): return False
    im = ImageReader(str(p)); iw, ih = im.getSize(); w = h * iw / ih
    c.drawImage(im, x, y, w, h, mask="auto"); return w


def slot(c, x, y, s=40):
    c.setStrokeColor(C["grey"]); c.setLineWidth(0.7); c.setDash(2.5, 2.5)
    c.rect(x, y, s, s); c.setDash()


def card(c, x0, x1, label):
    y0, y1 = 90, 235
    c.setFillColor(HexColor("#FFFFFF")); c.setStrokeColor(C["border"]); c.setLineWidth(0.9)
    c.roundRect(x0, y0, x1 - x0, y1 - y0, 8, stroke=1, fill=1)
    c.setFillColor(C["gold"]); c.rect(x0 + 14, y1 - 6, 22, 2.2, stroke=0, fill=1)   # accento oro
    main, _, sub = label.partition(" (")
    spaced(c, x0 + 14, y1 - 22, main, "Helvetica-Bold", 7, 0.9, C["primary"])
    if sub: spaced(c, x0 + 14, y1 - 32, "(" + sub, "Helvetica-Bold", 7, 0.9, C["primary"])
    c.setStrokeColor(C["grey"]); c.setLineWidth(0.6)
    c.line(x0 + 14, y0 + 62, x1 - 14, y0 + 62)                                      # linea nome
    c.setFillColor(C["grey"]); c.setFont("Helvetica", 6)
    c.drawString(x0 + 14, y0 + 52, "Nome e cognome")
    c.line(x0 + 14, y0 + 22, x1 - 14, y0 + 22)                                      # spazio firma
    c.drawString(x0 + 14, y0 + 12, "Data · Firma elettronica V6 Sign")


def build(path, firme):
    c = canvas.Canvas(str(path), pagesize=(W, H), pageCompression=1)
    c.setTitle("Modello Debrief di attività – V6 Impresa"); c.setAuthor("V6 Impresa")
    # 1 intestazione: logo principale a sinistra, V6 Chat e V6 Sign a destra
    if not logo(c, "logo_v6impresa.png", 50, 772, 56):
        spaced(c, 50, 800, "V6 IMPRESA", "Helvetica-Bold", 20, 3, C["title"])
    sw = logo(c, "logo_v6sign.png", 545 - 104, 786, 28)
    if not logo(c, "logo_v6chat.png", 545 - 104 - 14 - 40, 780, 40):
        slot(c, 545 - 104 - 14 - 40, 780)
    # 2 separatore
    c.setStrokeColor(C["primary"]); c.setLineWidth(2); c.line(50, 755, 545, 755)
    c.setStrokeColor(C["gold"]); c.setLineWidth(2); c.line(50, 755, 110, 755)
    # 3 titolo
    c.setFillColor(C["title"]); c.setFont("Helvetica-Bold", 26)
    c.drawString(50, 718, "DEBRIEF DI ATTIVITÀ")
    c.setFillColor(C["grey"]); c.setFont("Helvetica", 9)
    c.drawString(50, 702, "Documento redatto dal bot V6 Chat · firmabile con V6 Sign")
    # 4 metadati
    c.setFillColor(C["soft"]); c.setStrokeColor(C["border"]); c.setLineWidth(0.8)
    c.roundRect(50, 620, 495, 70, 8, stroke=1, fill=1)
    labels = [["N. DOCUMENTO", "TAVOLO", "CHAT DI LAVORO"], ["DATA", "PARTECIPANTI", "STATO"]]
    cols = [66, 66 + 160, 66 + 320]
    for r, row in enumerate(labels):
        y = 676 - r * 35
        for x, l in zip(cols, row):
            spaced(c, x, y, l, "Helvetica-Bold", 7, 0.8, C["grey"])
            c.setStrokeColor(C["line"]); c.setLineWidth(0.5); c.line(x, y - 14, x + 145, y - 14)
    # 6 firme
    if firme == 2:
        card(c, 50, 270, "REDATTO DA (AGENTE)"); card(c, 325, 545, "APPROVATO DA (CHIEF)")
    else:
        card(c, 50, 205, "REDATTO DA (AGENTE)"); card(c, 220, 375, "APPROVATO DA (CHIEF)")
        card(c, 390, 545, "ACCETTATO DA (CONTROPARTE ESTERNA)")
    # 7 footer
    c.setStrokeColor(C["gold"]); c.setLineWidth(1); c.line(W / 2 - 30, 57, W / 2 + 30, 57)
    c.setFillColor(C["grey"]); c.setFont("Helvetica", 7.5)
    c.drawCentredString(W / 2, 44, "V6 Impresa · V6 Chat · V6 Sign — documento generato e firmato elettronicamente")
    c.showPage(); c.save()


if __name__ == "__main__":
    build("modello-debrief-2firme.pdf", 2)
    build("modello-debrief-3firme.pdf", 3)
