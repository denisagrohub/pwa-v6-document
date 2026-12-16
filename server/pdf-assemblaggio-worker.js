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
const certificatoPagina = require('./certificato-pagina.js');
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
    /* Certificato del documento finale: stesso layout del certificato del
     * firmatario (logo, intestazione navy, sezioni, catena di hash, QR),
     * disegnato dal modulo condiviso con le formule di hash di sempre. La TSA
     * si chiama PRIMA di disegnare la pagina: la sezione ancoraggio del
     * certificato ne riporta l'esito. Firma elettronica semplice (FES): se
     * il job lo dichiara (TUTTI i firmatari in FES), niente TSA e niente
     * certificato — al loro posto la nota FES con impronta e data. */
    const finalBytes = Buffer.from(await doc.save());
    const signedSha = crypto.createHash('sha256').update(finalBytes).digest('hex');
    let tsaInfo = null;
    let tsaNota = { tipo: 'non-richiesto' };
    if (job.tuttiFes) {
      const pagine = doc.getPages();
      const ultima = pagine[pagine.length - 1];
      if (ultima) {
        ultima.drawText('FIRMA ELETTRONICA SEMPLICE (FES): documento firmato senza verifica di identita e senza certificato.', {
          x: 40, y: 14, size: 7, font, color: rgb(0.45, 0.45, 0.55)
        });
        ultima.drawText('Registro V6 Sign: ' + signedSha.slice(0, 24) + ' - ' +
          new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC', {
          x: 40, y: 5, size: 6.5, font, color: rgb(0.45, 0.45, 0.55)
        });
      }
      const outBytesFes = Buffer.from(await doc.save());
      parentPort.postMessage({ id: job.id, ok: true, esito: { outBytes: outBytesFes, fes: true } });
      return;
    }
    if (tsa.urlTsa(job.tsaCfg)) {
      try {
        const t = await tsa.richiediTimestamp(finalBytes, null, job.tsaCfg);
        if (t.ok) {
          tsaInfo = { tsaUrl: t.tsaUrl, at: Date.now(), tsr: t.tsr.toString('base64') };
          tsaNota = { tipo: 'ottenuto', tsaUrl: t.tsaUrl, qualificata: tsa.qualificata(job.tsaCfg) };
        } else {
          tsaNota = { tipo: 'rifiutato', motivo: t.reason };
        }
      } catch (e) {
        tsaNota = { tipo: 'fallito', motivo: e.message };
      }
    }
    const certificato = await certificatoPagina.aggiungiPaginaCertificato({
      doc,
      pdfLib,
      docName: job.docName || 'documento',
      codice: job.codice || '',
      revisione: job.revisione || null,
      signedSha,
      eventi: job.eventi || [],
      tsaInfo,
      tsaNota,
      baseUrl: job.baseUrl || ''
    });
    const outBytes = Buffer.from(await doc.save());
    parentPort.postMessage({ id: job.id, ok: true, esito: { outBytes, cid: certificato.cid, root: certificato.root, issued: certificato.issued, tsaInfo, tsaNota } });
  } catch (err) {
    parentPort.postMessage({ id: job.id, ok: false, error: (err && err.message) || 'errore assemblaggio' });
  }
});
