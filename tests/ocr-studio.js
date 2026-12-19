'use strict';

const assert = require('assert');
const { PDFDocument, StandardFonts, rgb } = require('../server/node_modules/pdf-lib');
const { creaClientTesseractOcr } = require('../server/app-verifica-doc.js');

(async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of ['Pagina uno', 'Pagina due']) {
    const page = doc.addPage([300, 144]);
    page.drawText(text, { x: 20, y: 100, size: 14, font, color: rgb(0, 0, 0) });
  }
  const bytes = await doc.save();
  const client = creaClientTesseractOcr({ lingua: 'ita', pagineMax: 5, idleMs: 1000 });
  try {
    const result = await client.ocrDocumento('due-pagine.pdf', bytes);
    assert.strictEqual(result.ok, true, result.error);
    assert.strictEqual(result.pagine, 2);
    assert.strictEqual(result.pagineTesto.length, 2);
    assert.match(result.pagineTesto[0], /Pagina uno/);
    assert.match(result.pagineTesto[1], /Pagina due/);
    console.log('ocr-studio: test pagine OK');
  } finally {
    await client.chiudi();
  }
  const misto = await PDFDocument.create();
  const fontMisto = await misto.embedFont(StandardFonts.Helvetica);
  const paginaDigitale = misto.addPage([300, 144]);
  paginaDigitale.drawText('Pagina digitale', { x: 20, y: 100, size: 14, font: fontMisto, color: rgb(0, 0, 0) });
  misto.addPage([300, 144]);
  const byteMisto = await misto.save();
  let ocrChiamate = 0;
  const clientLocale = creaClientTesseractOcr({
    lingua: 'ita',
    pagineMax: 5,
    createWorker: async () => ({
      recognize: async () => {
        ocrChiamate++;
        return { data: { text: 'Pagina due OCR' } };
      },
      terminate: async () => {}
    })
  });
  try {
    const result = await clientLocale.ocrDocumento('misto.pdf', byteMisto);
    assert.strictEqual(result.ok, true, result.error);
    assert.strictEqual(result.metodo, 'testo-digitale-ocr-pagine');
    assert.deepStrictEqual(result.pagineOcr, [2]);
    assert.strictEqual(ocrChiamate, 1);
    assert.match(result.pagineTesto[0], /Pagina digitale/);
    assert.match(result.pagineTesto[1], /Pagina due OCR/);
  } finally {
    await clientLocale.chiudi();
  }
})().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
