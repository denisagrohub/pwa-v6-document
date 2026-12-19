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
})().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
