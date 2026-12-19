/* ── Verifica del contenuto dei documenti (fase 2 dell'analisi V6crediti) ──
 * Il riconoscimento dal nome file (fase 1) propone l'associazione; qui il
 * contenuto viene letto con PaddleOCR e, come fallback, Mistral OCR, poi
 * controllato in modo deterministico: la ragione sociale del cedente compare
 * davvero nel documento? ci sono date utili per le scadenze reali?
 * Senza provider la due diligence continua con il nome file; se tutti i
 * provider falliscono il documento resta in revisione umana. */

const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const OCR_URL_DEFAULT = 'https://api.mistral.ai/v1/ocr';
const MODELLO_DEFAULT = 'mistral-ocr-latest';
const PADDLE_MODEL_DEFAULT = 'PaddleOCR-VL-1.6';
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
    return { ok: true, testo, pagine: pagine.length };
  }

  return { ocrDocumento, attiva: () => !!apiKey };
}

function creaClientPaddleOcr(opzioni) {
  const o = opzioni || {};
  const token = String(o.token || o.apiKey || process.env.PADDLEOCR_ACCESS_TOKEN || '').trim();
  const baseUrl = String(o.baseUrl || process.env.PADDLEOCR_BASE_URL || '').trim();
  const modello = String(o.modello || o.model || process.env.PADDLEOCR_MODEL || PADDLE_MODEL_DEFAULT);
  const byteMax = Number(o.byteMax || BYTE_MAX_DEFAULT);
  let client = o.client || null;
  let erroreClient = null;
  if (!client && token) {
    try {
      const { PaddleOCRClient } = require('@paddleocr/api-sdk');
      client = new PaddleOCRClient({
        token,
        ...(baseUrl ? { baseUrl } : {}),
        requestTimeout: Number(o.requestTimeout || process.env.PADDLEOCR_REQUEST_TIMEOUT_MS) || 300000,
        pollTimeout: Number(o.pollTimeout || process.env.PADDLEOCR_POLL_TIMEOUT_MS) || 600000,
        ...(o.fetch ? { fetch: o.fetch } : {})
      });
    } catch (err) {
      erroreClient = err;
    }
  }
  if (client && typeof client.parseDocument !== 'function') {
    client = null;
    erroreClient = new Error('Client PaddleOCR senza parseDocument');
  }

  async function ocrDocumento(nome, buffer) {
    const mime = mimeDocumento(nome);
    if (!mime) return { ok: false, error: 'Formato non supportato dall\u2019OCR (solo PDF e immagini)', provider: 'paddle' };
    if (!buffer || !buffer.length) return { ok: false, error: 'File vuoto', provider: 'paddle' };
    if (buffer.length > byteMax) return { ok: false, error: 'File oltre il limite OCR di ' + Math.round(byteMax / 1024 / 1024) + ' MB', provider: 'paddle' };
    if (!client) {
      return {
        ok: false,
        error: erroreClient ? 'PaddleOCR: ' + (erroreClient.message || 'client non disponibile') : 'PaddleOCR non configurato',
        provider: 'paddle'
      };
    }
    const parte = /\.(pdf|png|jpe?g|webp)$/i.exec(String(nome || ''));
    const est = parte ? '.' + parte[1].toLowerCase() : '.bin';
    let dir = null;
    try {
      dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'v6-paddle-'));
      const filePath = path.join(dir, 'documento' + est);
      await fs.promises.writeFile(filePath, buffer, { mode: 0o600 });
      const result = await client.parseDocument({
        filePath,
        model: modello,
        options: o.options || { prettifyMarkdown: true }
      });
      const pages = result && Array.isArray(result.pages) ? result.pages : [];
      const testo = pages.map((p) => {
        if (!p) return '';
        if (typeof p.markdownText === 'string') return p.markdownText;
        return p.markdown && typeof p.markdown.text === 'string' ? p.markdown.text : '';
      }).filter(Boolean).join('\n') || String((result && (result.markdownText || result.text)) || '');
      if (!testo.trim()) return { ok: false, error: 'PaddleOCR senza testo riconosciuto', provider: 'paddle' };
      return { ok: true, testo, pagine: pages.length || 1, provider: 'paddle' };
    } catch (err) {
      return { ok: false, error: 'PaddleOCR: ' + (err.message || 'non raggiungibile'), provider: 'paddle' };
    } finally {
      if (dir) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => null);
    }
  }

  return { ocrDocumento, attiva: () => !!token || !!client };
}

function creaClientOcrChain(opzioni) {
  const o = opzioni || {};
  const paddleConf = o.paddle === false ? null : o.paddle || (o.paddleToken ? {
    token: o.paddleToken,
    baseUrl: o.paddleBaseUrl,
    modello: o.paddleModello
  } : null);
  const paddle = paddleConf ? creaClientPaddleOcr(paddleConf) : null;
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
  if (paddle && paddle.attiva()) catena.push({ provider: 'paddle', client: paddle });
  if (mistral && mistral.attiva()) catena.push({ provider: 'mistral', client: mistral });

  return {
    attiva: () => catena.length > 0,
    async ocrDocumento(nome, buffer) {
      const errori = [];
      let paddleTentato = false;
      for (const item of catena) {
        if (item.provider === 'paddle') paddleTentato = true;
        const result = await item.client.ocrDocumento(nome, buffer);
        if (result && result.ok && String(result.testo || '').trim()) {
          return Object.assign({}, result, {
            provider: item.provider,
            fallback: item.provider === 'mistral' && paddleTentato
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
    }
  };
}

module.exports = {
  creaClientOcr,
  creaClientPaddleOcr,
  creaClientOcrChain,
  verificaTesto,
  trovaDate,
  nomeTrovato,
  normalizza,
  mimeDocumento,
  sceglieFonte,
  OCR_URL_DEFAULT,
  MODELLO_DEFAULT,
  PADDLE_MODEL_DEFAULT,
  BYTE_MAX_DEFAULT
};
