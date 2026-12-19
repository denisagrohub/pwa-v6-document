/* ── Verifica del contenuto dei documenti (fase 2 dell'analisi V6crediti) ──
 * Il riconoscimento dal nome file (fase 1) propone l'associazione; qui il
 * contenuto viene letto con Tesseract.js in locale e, come fallback, Mistral OCR, poi
 * controllato in modo deterministico: la ragione sociale del cedente compare
 * davvero nel documento? ci sono date utili per le scadenze reali?
 * Senza provider la due diligence continua con il nome file; se tutti i
 * provider falliscono il documento resta in revisione umana. */

const https = require('https');
const OCR_URL_DEFAULT = 'https://api.mistral.ai/v1/ocr';
const MODELLO_DEFAULT = 'mistral-ocr-latest';
const LINGUA_DEFAULT = 'ita';
const PDF_PAGINE_MAX_DEFAULT = 20;
/* Oltre questa dimensione il file non va in OCR: il costo per pagina non
 * giustifica documenti enormi, l'operatore li classifica a mano. */
const BYTE_MAX_DEFAULT = 20 * 1024 * 1024;

const MIME_DA_ESTENSIONE = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
};

function mimeDocumento(nome) {
  const ext = String(nome || '').toLowerCase().replace(/^.*(\.[a-z0-9]+)$/, '$1');
  return MIME_DA_ESTENSIONE[ext] || null;
}

function normalizza(t) {
  return String(t || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/* Date nel testo: gg/mm/aaaa, gg-mm-aaaa, aaaa-mm-gg. */
function trovaDate(testo) {
  const t = String(testo || '');
  const viste = new Set();
  const date = [];
  const aggiungi = (y, m, g) => {
    const yN = Number(y), mN = Number(m), gN = Number(g);
    if (!(yN >= 1900 && yN <= 2200 && mN >= 1 && mN <= 12 && gN >= 1 && gN <= 31)) return;
    const iso = yN + '-' + String(mN).padStart(2, '0') + '-' + String(gN).padStart(2, '0');
    if (viste.has(iso)) return;
    viste.add(iso);
    date.push(iso);
  };
  for (const m of t.matchAll(/\b(\d{2})[/.](\d{2})[/.](\d{4})\b/g)) aggiungi(m[3], m[2], m[1]);
  for (const m of t.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) aggiungi(m[1], m[2], m[3]);
  return date;
}

/* La ragione sociale del cedente compare nel documento? Confronto a token:
 * tutte le parole significative (>= 3 caratteri, senza forme societarie
 * ambigue) devono esserci, nell'ordine qualsiasi. */
function nomeTrovato(testo, azienda) {
  const testoN = ' ' + normalizza(testo) + ' ';
  const stop = new Set(['srl', 'spa', 'snc', 'sas', 'srls', 'sapa', 'soc', 'societa', 'cooperativa', 'a', 'r', 'l']);
  const parole = normalizza(azienda)
    .split(' ')
    .filter((p) => p.length >= 3 && !stop.has(p));
  if (!parole.length) return null;
  const manca = parole.filter((p) => !testoN.includes(p));
  return { trovato: manca.length === 0, mancanti: manca };
}

/* Controlli deterministici sul testo estratto. `contesto`: { azienda }. */
function verificaTesto(nome, testo, contesto) {
  const t = String(testo || '');
  const azienda = (contesto && contesto.azienda) || '';
  const nomeRis = nomeTrovato(t, azienda);
  const date = trovaDate(t);
  const controlli = [];
  if (nomeRis) {
    controlli.push({
      id: 'azienda',
      esito: nomeRis.trovato ? 'ok' : 'avviso',
      dettaglio: nomeRis.trovato
        ? 'La ragione sociale «' + azienda + '» compare nel documento'
        : 'Ragione sociale non trovata nel documento (manca: ' + nomeRis.mancanti.join(', ') + ')'
    });
  }
  const piva = /\b(?:p\.?\s?iva|partita\s+iva)\s*:?\s*([0-9]{11})\b/i.test(t);
  const cf = /\b(?:c\.?\s?f\.|codice\s+fiscale)\s*:?\s*([A-Z]{6}[0-9]{2}[A-Z][0-9]{2}[A-Z][0-9]{3}[A-Z])\b/i.test(t);
  if (piva || cf) controlli.push({ id: 'fiscali', esito: 'ok', dettaglio: (piva ? 'Partita IVA' : 'Codice fiscale') + ' presente nel documento' });
  /* Polizza: il file arrivato non basta, conta la COPERTURA. Si cerca
   * «scadenza / valido fino al / periodo» con una data o un range di anni
   * (2021/2022): se la copertura non si legge, avviso esplicito. */
  let coperturaAl = null;
  if (/polizz/i.test(nome)) {
    const scad = /(?:scadenza|fino al|validit\u00e0|valida al)[^0-9]{0,30}(\d{2}[/.]\d{2}[/.]\d{4}|\d{4}-\d{2}-\d{2})/i.exec(t);
    const range = /\b(20[2-3]\d)\s*(?:[-/\u2013]|al|a)\s*(20[2-3]\d)\b/.exec(t);
    if (scad) {
      const parti = /^(\d{2})[/.](\d{2})[/.](\d{4})$/.exec(scad[1]);
      coperturaAl = parti ? parti[3] + '-' + parti[2] + '-' + parti[1] : scad[1];
    } else if (range) {
      coperturaAl = range[2] + '-12-31';
    }
    controlli.push({
      id: 'copertura',
      esito: coperturaAl ? 'ok' : 'avviso',
      dettaglio: coperturaAl
        ? 'Copertura della polizza rilevata fino al ' + coperturaAl
        : 'Scadenza o periodo di copertura della polizza non riconosciuto nel documento'
    });
  }
  controlli.push({
    id: 'date',
    esito: date.length ? 'ok' : 'avviso',
    dettaglio: date.length ? 'Date estratte: ' + date.join(', ') : 'Nessuna data riconosciuta nel documento'
  });
  const avvisi = controlli.filter((c) => c.esito !== 'ok').length;
  return {
    esito: avvisi === 0 ? 'ok' : 'avviso',
    aziendaTrovata: nomeRis ? nomeRis.trovato : null,
    date,
    coperturaAl,
    controlli,
    verificatoAt: new Date().toISOString()
  };
}

/* Da dove viene la chiave OCR: quella salvata dalle impostazioni della
 * console V6crediti (dashboard) ha la precedenza su quella d'ambiente, cosi'
 * si attiva o si ruota senza toccare il deploy. V6_CREDITI_OCR=off resta
 * l'interruttore master e disattiva entrambe. */
function sceglieFonte(salvata, ambiente, off) {
  if (off) return { chiave: null, fonte: null, off: true };
  const s = String(salvata || '').trim();
  if (s) return { chiave: s, fonte: 'dashboard', off: false };
  const a = String(ambiente || '').trim();
  if (a) return { chiave: a, fonte: 'ambiente', off: false };
  return { chiave: null, fonte: null, off: false };
}

/* Client OCR (Mistral OCR). Iniettabile `httpsMod` e `endpoint` per i test.
 * Proxy: in deploy dietro proxy corporate (o su piattaforme che espongono la
 * chiave solo tramite il loro proxy) la richiesta parte con un tunnel
 * CONNECT: V6_OCR_PROXY ha la precedenza, poi MISTRAL_API_HTTP_PROXY,
 * poi HTTPS_PROXY/https_proxy. */
function urlProxy(opzioni) {
  const v = String((opzioni && opzioni.proxy) || process.env.V6_OCR_PROXY || process.env.MISTRAL_API_HTTP_PROXY || process.env.HTTPS_PROXY || process.env.https_proxy || '').trim();
  if (!v) return null;
  try { return new URL(v); } catch (_) { return null; }
}

function creaClientOcr(opzioni) {
  const apiKey = String((opzioni && opzioni.apiKey) || '');
  const endpoint = String((opzioni && opzioni.endpoint) || OCR_URL_DEFAULT);
  const modello = String((opzioni && opzioni.modello) || MODELLO_DEFAULT);
  const byteMax = Number((opzioni && opzioni.byteMax) || BYTE_MAX_DEFAULT);
  /* Endpoint di test su http: il modulo si sceglie dal protocollo, a meno
   * che i test non iniettino un httpsMod finto. */
  const httpsMod = (opzioni && opzioni.httpsMod)
    || (String(endpoint).startsWith('http://') ? require('http') : https);
  /* Nei test con httpsMod iniettato la richiesta resta diretta, salvo
   * proxy esplicito: il proxy d'ambiente non deve sorprendere i test.
   * Endpoint locale (no_proxy): mai tunnel verso loopback. */
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/.test(new URL(endpoint).hostname);
  const proxy = (opzioni && opzioni.proxy !== undefined)
    ? (opzioni.proxy ? urlProxy(opzioni) : null)
    : ((opzioni && opzioni.httpsMod) || loopback ? null : urlProxy());

  /* Tunnel CONNECT verso il proxy, poi la richiesta https dentro il tunnel.
   * Senza proxy e' la richiesta diretta di sempre. */
  function posta(corpo) {
    return new Promise((resolve, reject) => {
      const dati = Buffer.from(JSON.stringify(corpo));
      const url = new URL(endpoint);
      const opzioniRichiesta = {
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': dati.length,
          Authorization: 'Bearer ' + apiKey
        },
        timeout: 120000
      };
      const esegui = (socket) => {
        const req = httpsMod.request(socket ? Object.assign({}, opzioniRichiesta, { socket, agent: false }) : opzioniRichiesta, (res) => {
          let raw = '';
          res.on('data', (c) => { raw += c; });
          res.on('end', () => {
            let out = {};
            try { out = JSON.parse(raw); } catch (_) { /* risposta non JSON */ }
            if (res.statusCode !== 200) return reject(new Error((out && out.message) || 'OCR ' + res.statusCode));
            resolve(out);
          });
        });
        req.on('timeout', () => { req.destroy(new Error('OCR timeout')); });
        req.on('error', reject);
        req.write(dati);
        req.end();
      };
      if (!proxy) return esegui(null);
      const httpMod = (opzioni && opzioni.httpMod) || require('http');
      /* Credenziali del proxy (user:pass nell'URL): il tunnel CONNECT le
       * esige nell'intestazione Proxy-Authorization, altrimenti 403. */
      const intestazioni = { Host: url.hostname + ':' + (url.port || 443) };
      if (proxy.username) {
        intestazioni['Proxy-Authorization'] = 'Basic ' + Buffer.from(decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password)).toString('base64');
      }
      const conn = httpMod.request({
        host: proxy.hostname,
        port: Number(proxy.port) || 80,
        method: 'CONNECT',
        path: url.hostname + ':' + (url.port || 443),
        headers: intestazioni,
        timeout: 30000
      });
      conn.on('connect', (res, sock) => {
        if (res.statusCode !== 200) { sock.destroy(); return reject(new Error('OCR proxy ' + res.statusCode)); }
        sock.on('error', reject);
        esegui(sock);
      });
      conn.on('timeout', () => { conn.destroy(new Error('OCR proxy timeout')); });
      conn.on('error', reject);
      conn.end();
    });
  }

  /* Legge il file e restituisce il testo estratto (concat dei markdown). */
  async function ocrDocumento(nome, buffer) {
    const mime = mimeDocumento(nome);
    if (!mime) return { ok: false, error: 'Formato non supportato dall\u2019OCR (solo PDF e immagini)' };
    if (!buffer || !buffer.length) return { ok: false, error: 'File vuoto' };
    if (buffer.length > byteMax) return { ok: false, error: 'File oltre il limite OCR di ' + Math.round(byteMax / 1024 / 1024) + ' MB' };
    let out;
    try {
      out = await posta({
        model: modello,
        document: { type: 'document_url', document_url: 'data:' + mime + ';base64,' + buffer.toString('base64') },
        include_image_base64: false
      });
    } catch (err) {
      return { ok: false, error: err.message || 'OCR non raggiungibile' };
    }
    const pagine = Array.isArray(out.pages) ? out.pages : [];
    const testo = pagine.map((p) => p && p.markdown).filter(Boolean).join('\n');
    if (!testo.trim()) return { ok: false, error: 'OCR senza testo riconosciuto' };
    return { ok: true, testo, pagine: pagine.length, pagineTesto: pagine.map((p) => String((p && p.markdown) || '')) };
  }

  return { ocrDocumento, attiva: () => !!apiKey };
}

function moduloCanvasPdf() {
  const canvas = require('@napi-rs/canvas');
  if (!global.DOMMatrix) global.DOMMatrix = canvas.DOMMatrix;
  if (!global.Path2D) global.Path2D = canvas.Path2D;
  return canvas;
}

function factoryCanvasPdf() {
  const { createCanvas } = moduloCanvasPdf();
  return {
    create(width, height) {
      const canvas = createCanvas(Math.max(1, Math.ceil(width)), Math.max(1, Math.ceil(height)));
      return { canvas, context: canvas.getContext('2d') };
    },
    reset(pair, width, height) {
      pair.canvas.width = Math.max(1, Math.ceil(width));
      pair.canvas.height = Math.max(1, Math.ceil(height));
    },
    destroy(pair) {
      pair.canvas.width = 0;
      pair.canvas.height = 0;
    }
  };
}

async function chiudiPdf(pdf, task) {
  try {
    if (pdf && typeof pdf.destroy === 'function') await pdf.destroy();
    else if (task && typeof task.destroy === 'function') await task.destroy();
  } catch (_) { void 0; }
}

async function testoPdfDiretto(buffer, maxPagine) {
  const factory = factoryCanvasPdf();
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    canvasFactory: factory,
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true
  });
  let pdf = null;
  try {
    pdf = await task.promise;
    if (pdf.numPages > maxPagine) throw new Error('PDF oltre il limite di ' + maxPagine + ' pagine');
    const parti = [];
    const pagineTesto = [];
    let conTesto = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      const pagina = await pdf.getPage(i);
      const contenuto = await pagina.getTextContent();
      const testo = contenuto.items.map((it) => String(it.str || '') + (it.hasEOL ? '\n' : ' ')).join('').trim();
      pagineTesto.push(testo);
      if (testo) {
        conTesto++;
        parti.push(testo);
      }
    }
    return { testo: parti.join('\n'), pagine: pdf.numPages, pagineTesto, tutteConTesto: conTesto === pdf.numPages };
  } finally {
    await chiudiPdf(pdf, task);
  }
}

async function ocrPdfScansionato(buffer, maxPagine, worker, pagineOcr = null, pagineBase = null) {
  const factory = factoryCanvasPdf();
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    canvasFactory: factory,
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true
  });
  let pdf = null;
  try {
    pdf = await task.promise;
    if (pdf.numPages > maxPagine) throw new Error('PDF oltre il limite di ' + maxPagine + ' pagine');
    const pagineTesto = Array.from({ length: pdf.numPages }, (_, index) => String((pagineBase && pagineBase[index]) || ''));
    const pagineDaLeggere = Array.isArray(pagineOcr)
      ? pagineOcr
      : Array.from({ length: pdf.numPages }, (_, index) => index + 1);
    for (const i of pagineDaLeggere) {
      if (i < 1 || i > pdf.numPages) continue;
      const pagina = await pdf.getPage(i);
      const viewport = pagina.getViewport({ scale: 2 });
      const pair = factory.create(viewport.width, viewport.height);
      try {
        await pagina.render({ canvasContext: pair.context, viewport }).promise;
        const result = await worker.recognize(pair.canvas.toBuffer('image/png'));
        const testo = result && result.data ? String(result.data.text || '') : '';
        pagineTesto[i - 1] = testo.trim();
      } finally {
        factory.destroy(pair);
        if (typeof pagina.cleanup === 'function') {
          try { pagina.cleanup(); } catch (_) { void 0; }
        }
      }
    }
    return { testo: pagineTesto.filter(Boolean).join('\n'), pagine: pdf.numPages, pagineTesto, pagineOcr: pagineDaLeggere };
  } finally {
    await chiudiPdf(pdf, task);
  }
}

function creaClientTesseractOcr(opzioni) {
  const o = opzioni || {};
  const lingua = String(o.lingua || process.env.V6_OCR_LANG || LINGUA_DEFAULT).trim() || LINGUA_DEFAULT;
  const byteMax = Number(o.byteMax || BYTE_MAX_DEFAULT);
  const pagineMax = Math.max(1, Math.floor(Number(o.pagineMax || process.env.V6_OCR_PDF_PAGES_MAX) || PDF_PAGINE_MAX_DEFAULT));
  const idleMs = Math.max(1000, Number(o.idleMs) || 60000);
  let workerPromise = null;
  let coda = Promise.resolve();
  let timerIdle = null;
  let attivo = 0;

  function opzioniWorker() {
    let langPath = o.langPath;
    let gzip = o.gzip;
    if (!langPath) {
      const dati = require('@tesseract.js-data/' + lingua);
      langPath = dati.langPath;
      gzip = dati.gzip;
    }
    return Object.assign({
      langPath,
      gzip: gzip !== false,
      cacheMethod: 'none'
    }, o.workerOptions || {});
  }

  async function ottieniWorker() {
    if (!workerPromise) {
      const factory = o.createWorker || require('tesseract.js').createWorker;
      workerPromise = factory(lingua, 1, opzioniWorker(), Object.assign({ user_words_suffix: '' }, o.config || {}));
      workerPromise.catch(() => { workerPromise = null; });
    }
    return workerPromise;
  }

  function programmaIdle() {
    if (timerIdle) clearTimeout(timerIdle);
    if (attivo || o.attiva === false) return;
    timerIdle = setTimeout(() => { chiudi().catch(() => {}); }, idleMs);
    if (timerIdle.unref) timerIdle.unref();
  }

  async function chiudi() {
    if (timerIdle) clearTimeout(timerIdle);
    timerIdle = null;
    if (o.client && typeof o.client.chiudi === 'function') await o.client.chiudi();
    await coda.catch(() => {});
    const pending = workerPromise;
    workerPromise = null;
    if (pending) {
      const worker = await pending.catch(() => null);
      if (worker && typeof worker.terminate === 'function') await worker.terminate();
    }
  }

  function conWorker(fn) {
    const risultato = coda.then(async () => {
      attivo++;
      try {
        const worker = await ottieniWorker();
        return await fn(worker);
      } finally {
        attivo--;
        programmaIdle();
      }
    });
    coda = risultato.catch(() => {});
    return risultato;
  }

  async function ocrDocumento(nome, buffer) {
    if (o.client) return o.client.ocrDocumento(nome, buffer);
    const mime = mimeDocumento(nome);
    if (!mime) return { ok: false, error: 'Formato non supportato dall\u2019OCR (solo PDF e immagini)', provider: 'tesseract' };
    if (!buffer || !buffer.length) return { ok: false, error: 'File vuoto', provider: 'tesseract' };
    if (buffer.length > byteMax) return { ok: false, error: 'File oltre il limite OCR di ' + Math.round(byteMax / 1024 / 1024) + ' MB', provider: 'tesseract' };
    try {
      if (mime === 'application/pdf') {
        let diretto = null;
        try { diretto = await testoPdfDiretto(buffer, pagineMax); } catch (_) { void 0; }
        if (diretto && diretto.tutteConTesto && diretto.testo.trim()) {
          return { ok: true, testo: diretto.testo, pagine: diretto.pagine, pagineTesto: diretto.pagineTesto, provider: 'tesseract', metodo: 'testo-pdf', pagineOcr: [] };
        }
        const mancanti = diretto ? diretto.pagineTesto.map((testo, index) => String(testo || '').trim() ? null : index + 1).filter(Boolean) : [];
        const parziale = !!(diretto && diretto.testo.trim());
        let risultato;
        try {
          risultato = await conWorker((worker) => ocrPdfScansionato(buffer, pagineMax, worker, parziale ? mancanti : null, parziale ? diretto.pagineTesto : null));
        } catch (err) {
          if (parziale) {
            return { ok: true, testo: diretto.testo, pagine: diretto.pagine, pagineTesto: diretto.pagineTesto, provider: 'tesseract', metodo: 'testo-digitale', pagineOcr: [], erroreOcr: err.message };
          }
          throw err;
        }
        if (!risultato.testo.trim()) return { ok: false, error: 'Tesseract senza testo riconosciuto', provider: 'tesseract' };
        return { ok: true, testo: risultato.testo, pagine: risultato.pagine, pagineTesto: risultato.pagineTesto, pagineOcr: risultato.pagineOcr, provider: 'tesseract', metodo: parziale ? 'testo-digitale-ocr-pagine' : 'ocr-pdf' };
      }
      const testo = await conWorker(async (worker) => {
        const result = await worker.recognize(buffer);
        return result && result.data ? String(result.data.text || '') : '';
      });
      if (!testo.trim()) return { ok: false, error: 'Tesseract senza testo riconosciuto', provider: 'tesseract' };
      return { ok: true, testo, pagine: 1, pagineTesto: [testo], provider: 'tesseract', metodo: 'immagine' };
    } catch (err) {
      return { ok: false, error: 'Tesseract: ' + (err.message || 'non disponibile'), provider: 'tesseract' };
    }
  }

  return { ocrDocumento, attiva: () => o.attiva !== false, chiudi };
}

function creaClientOcrChain(opzioni) {
  const o = opzioni || {};
  const localeConf = o.locale === false ? null : o.locale || (o.apiKey ? null : {});
  const locale = localeConf ? creaClientTesseractOcr(localeConf) : null;
  const mistral = o.apiKey ? creaClientOcr({
    apiKey: o.apiKey,
    endpoint: o.endpoint,
    modello: o.modello,
    byteMax: o.byteMax,
    httpsMod: o.httpsMod,
    httpMod: o.httpMod,
    proxy: o.proxy
  }) : null;
  const catena = [];
  if (locale && locale.attiva()) catena.push({ provider: 'tesseract', client: locale });
  if (mistral && mistral.attiva()) catena.push({ provider: 'mistral', client: mistral });

  return {
    attiva: () => catena.length > 0,
    async ocrDocumento(nome, buffer) {
      const errori = [];
      let localeTentato = false;
      for (const item of catena) {
        if (item.provider === 'tesseract') localeTentato = true;
        let result;
        try { result = await item.client.ocrDocumento(nome, buffer); } catch (err) {
          result = { ok: false, error: err.message || 'provider non disponibile' };
        }
        if (result && result.ok && String(result.testo || '').trim()) {
          return Object.assign({}, result, {
            provider: item.provider,
            fallback: item.provider === 'mistral' && localeTentato
          });
        }
        errori.push({ provider: item.provider, error: (result && result.error) || 'OCR senza testo riconosciuto' });
      }
      return {
        ok: false,
        error: errori.map((e) => e.provider + ': ' + e.error).join('; ') || 'OCR non configurato',
        errori,
        provider: null,
        fallback: false
      };
    },
    async chiudi() {
      for (const item of catena) {
        if (typeof item.client.chiudi === 'function') await Promise.resolve(item.client.chiudi()).catch(() => {});
      }
    }
  };
}

module.exports = {
  creaClientOcr,
  creaClientTesseractOcr,
  creaClientOcrChain,
  verificaTesto,
  trovaDate,
  nomeTrovato,
  normalizza,
  mimeDocumento,
  sceglieFonte,
  OCR_URL_DEFAULT,
  MODELLO_DEFAULT,
  LINGUA_DEFAULT,
  PDF_PAGINE_MAX_DEFAULT,
  BYTE_MAX_DEFAULT
};
