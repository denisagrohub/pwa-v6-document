/* Worker di assemblaggio (cpu-bound, un compito per messaggio): PDF base +
 * risposte e firme immagine di tutti i firmatari + pagina di certificato con
 * la catena degli eventi del server + timestamp RFC 3161 (TSA, best-effort).
 * Riceve i dati gia' letti dagli store (il worker non tocca stato condiviso):
 *
 *   { id, base, docName, firmatari: [{email, answers, signs}], eventi, revisione }
 *
 * e risponde { id, ok:true, esito:{ outBytes, tsaInfo, tsaNota } } oppure
 * { id, ok:false, error }. Gli hash (genesis/evHash/radice) sono calcolati
 * qui con gli stessi input del flusso main: stesso risultato, stessa catena.
 */
'use strict';
const { parentPort } = require('worker_threads');
const crypto = require('crypto');

parentPort.on('message', async (job) => {
  try {
    const pdfLib = require('pdf-lib');
    const tsa = require('./app-tsa.js');
    const { PDFDocument, StandardFonts, rgb } = pdfLib;
    const doc = await PDFDocument.load(job.base, { ignoreEncryption: true });
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const s of job.firmatari || []) {
      const form = doc.getForm();
      for (const [name, value] of Object.entries(s.answers || {})) {
        try {
          const field = form.getField(name);
          if (!field) continue;
          const ctor = field.constructor.name;
          if (ctor === 'PDFTextField') {
            try { field.setText(value); } catch (_) { field.setText(value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')); }
          } else if (ctor === 'PDFCheckBox') {
            if (value === 'Sì' || value === 'Si') field.check(); else field.uncheck();
          } else if (ctor === 'PDFDropdown' || ctor === 'PDFRadioGroup' || ctor === 'PDFOptionList') {
            field.select(value);
          }
        } catch (_) { /* campo estraneo al base: si prosegue */ }
      }
      for (const sign of s.signs || []) {
        try {
          const page = doc.getPages()[sign.pageIndex];
          if (!page) continue;
          const img = await doc.embedPng(sign.png);
          const x = sign.rect[0], y = sign.rect[1], w = sign.rect[2], h = sign.rect[3];
          const pad = Math.max(Math.min(w, h) * 0.06, 1);
          page.drawImage(img, { x: x + pad, y: y + pad, width: Math.max(w - pad * 2, 1), height: Math.max(h - pad * 2, 1) });
          const stamp = 'Firmato elettronicamente con V6 Sign - ' + s.email + ' - ' +
            new Date(s.at).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
          page.drawText(stamp, { x: 40, y: 24, size: 7.5, font, color: rgb(0.45, 0.45, 0.55) });
        } catch (_) { /* firma singola non blocca il resto */ }
      }
    }
    /* Certificato server: numero, documento, firmatari con IP e ordine, radice. */
    const finalBytes = Buffer.from(await doc.save());
    const signedSha = crypto.createHash('sha256').update(finalBytes).digest('hex');
    const rnd = crypto.randomBytes(4).toString('hex').toUpperCase();
    const cid = 'V6S-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + rnd;
    const issued = new Date().toISOString().replace('T', ' ').slice(0, 19) + 'Z';
    const genesis = crypto.createHash('sha256').update(cid + signedSha).digest('hex');
    const eventi = job.eventi || [];
    let evHash = genesis;
    for (const ev of eventi) {
      evHash = crypto.createHash('sha256').update(JSON.stringify(ev) + evHash).digest('hex');
    }
    const root = crypto.createHash('sha256').update(signedSha + evHash + issued + cid).digest('hex');
    const cert = doc.addPage([595.28, 841.89]);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    let y = 800;
    const line = (t, f, s, col) => { cert.drawText(String(t), { x: 48, y, size: s, font: f || font, color: col || rgb(0.1, 0.12, 0.11) }); y -= s + 6; };
    line('CERTIFICATO DI FIRMA V6 \u2014 ' + cid, bold, 13);
    line('Emesso il ' + issued + ' (UTC) dal server V6', font, 8, rgb(0.42, 0.48, 0.45));
    y -= 8;
    line('Documento: ' + job.docName, bold, 10);
    if (job.codice) line('Codice documento/contratto: ' + job.codice, bold, 10);
    line('SHA-256 firmato: ' + signedSha, font, 7.5);
    line('Firmatari (' + eventi.length + '):', bold, 10);
    for (const ev of eventi) {
      line('  ' + (ev.n || '') + '. ' + ev.email + ' — ' + ev.signed_at + ' — IP ' + ev.ip, font, 8.5);
      line('     metodo: ' + ev.method, font, 7, rgb(0.42, 0.48, 0.45));
    }
    y -= 6;
    /* La revisione professionale del modello di origine resta nel
     * certificato: attesta chi ha revisionato il documento e quando. */
    const rev = job.revisione;
    if (rev && rev.esito) {
      line('Revisione professionale: ' + rev.esito + ' — ' + (rev.ruolo || 'professionista') + ' ' + (rev.nome || '')
        + (rev.pacchetto ? ' (pacchetto ' + rev.pacchetto + ')' : ''), bold, 9, rgb(0.1, 0.12, 0.11));
      line('   del ' + new Date(Number(rev.il) || Date.now()).toISOString().slice(0, 16).replace('T', ' ') + ' UTC', font, 7.5, rgb(0.42, 0.48, 0.45));
      if (rev.note) line('   nota: ' + String(rev.note).slice(0, 200), font, 7.5, rgb(0.42, 0.48, 0.45));
    }
    line('Catena di hash (genesis): ' + genesis, font, 7);
    line('Ultimo hash evento: ' + evHash, font, 7);
    line('Radice del certificato: ' + root, bold, 7.5);
    /* Timestamp RFC 3161 del documento firmato (TSA esterna, best-effort):
     * il token DER conservato nel registro attesta l'esistenza del PDF con
     * queste impronte a una data certa, verificabile con openssl anche dopo. */
    let tsaInfo = null;
    let tsaNota = { tipo: 'non-richiesto' };
    if (tsa.urlTsa()) {
      try {
        const t = await tsa.richiediTimestamp(finalBytes);
        if (t.ok) {
          tsaInfo = { tsaUrl: t.tsaUrl, at: Date.now(), tsr: t.tsr.toString('base64') };
          tsaNota = { tipo: 'ottenuto', tsaUrl: t.tsaUrl };
        } else {
          tsaNota = { tipo: 'rifiutato', motivo: t.reason };
        }
      } catch (e) {
        tsaNota = { tipo: 'fallito', motivo: e.message };
      }
    }
    line('Timestamp RFC 3161: ' + (tsaInfo ? tsaInfo.tsaUrl + ' (token conservato nel registro)' : 'non richiesto (TSA non configurata)'), font, 7, rgb(0.42, 0.48, 0.45));
    line('Il certificato si verifica confrontando le impronte con il documento.', font, 7, rgb(0.42, 0.48, 0.45));
    const outBytes = Buffer.from(await doc.save());
    parentPort.postMessage({ id: job.id, ok: true, esito: { outBytes, cid, tsaInfo, tsaNota } });
  } catch (err) {
    parentPort.postMessage({ id: job.id, ok: false, error: (err && err.message) || 'errore assemblaggio' });
  }
});
