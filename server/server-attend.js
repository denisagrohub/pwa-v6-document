/* V6 Attend — servizio standalone di verifica presenza (MVP).
 * Portabile su un web service dedicato (es. Render): API piattaforme con
 * chiave v6at_, endpoint corsista per la PWA attend.html, webhook firmati
 * HMAC verso la piattaforma, persistenza durabile cifrata, scanner
 * periodico che attiva le sessioni, segnala i checkpoint mancanti e chiude
 * le sessioni finite.
 *
 * Env:
 *   PORT                          porta HTTP (default 8790)
 *   V6_ATTEND_PARTNERS            "id:v6at_...:v6wh_...[,altro...]"
 *   V6_ATTEND_WEBHOOK_LOOPBACK    "1" solo nei test: abilita webhook http su 127.0.0.1
 *   V6_DATA_DIR                   directory dati persistente
 *   CORS_ORIGINS                  origini ammesse per la PWA corsista
 *   APP_TOKEN_SECRET              segreto della chiave di cifratura dati
 * Uso: node server-attend.js */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const saas = require('./app-saas.js');
const attend = require('./app-attend.js');
const ingress = require('./app-attend-ingress.js');
const persist = require('./store-persist.js');

const PORT = Number(process.env.PORT || 8790);
const MAX_BODY = 2 * 1024 * 1024;
const STATIC_DIR = path.join(__dirname, '..');

const CORS_ORIGINS = (process.env.CORS_ORIGINS || '')
  .split(',').map((s) => s.trim()).filter(Boolean);

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin || !CORS_ORIGINS.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400'
  };
}

function securityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer'
  };
}

function sendJson(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  }, securityHeaders(), extraHeaders || {}));
  res.end(body);
}

function sendPdf(res, bytes, nomeFile) {
  res.writeHead(200, Object.assign({
    'Content-Type': 'application/pdf',
    'Content-Length': bytes.length,
    'Content-Disposition': 'attachment; filename="' + nomeFile + '"'
  }, securityHeaders()));
  res.end(bytes);
}

function leggiCorpo(req, maxBytes) {
  return new Promise((risolvi, rifiuta) => {
    const parti = [];
    let tot = 0;
    req.on('data', (c) => {
      tot += c.length;
      if (tot > maxBytes) { rifiuta(new Error('corpo troppo grande')); req.destroy(); return; }
      parti.push(c);
    });
    req.on('end', () => risolvi(Buffer.concat(parti)));
    req.on('error', rifiuta);
  });
}

/* ---------- Piattaforme (chiavi v6at_) ----------
 * Env: V6_ATTEND_PARTNERS = "id:apiKey:webhookSecret[,altro...]". L'API key
 * vive solo come hash (come per le v6sk_ di V6 Sign); il webhook secret resta
 * in chiaro: serve per firmare HMAC. */
const WEBHOOK_SECRET_PREFIX = attend.WEBHOOK_SECRET_PREFIX;

function parsePiattaformeEnv(raw) {
  const piattaforme = new Map();
  for (const parte of String(raw || '').split(',')) {
    const parteTrim = parte.trim();
    if (!parteTrim) continue;
    const parti = parteTrim.split(':');
    if (parti.length < 2 || parti.length > 3) continue;
    const id = parti[0].trim().slice(0, 64);
    const apiKey = parti[1].trim();
    const webhookSecret = (parti[2] || '').trim();
    if (!id || !apiKey.startsWith(attend.API_KEY_PREFIX)) continue;
    piattaforme.set(id, { id, keyHash: saas.sha256hex(apiKey), webhookSecret: webhookSecret || null });
  }
  return piattaforme;
}

const piattaforme = parsePiattaformeEnv(process.env.V6_ATTEND_PARTNERS);

function autenticaPiattaforma(req) {
  const h = String(req.headers.authorization || '');
  const key = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!key.startsWith(attend.API_KEY_PREFIX)) return { ok: false, stato: 401, error: 'Chiave piattaforma mancante o malformata (Bearer v6at_...)' };
  for (const p of piattaforme.values()) {
    if (saas.sha256hex(key) === p.keyHash) return { ok: true, piattaforma: p };
  }
  return { ok: false, stato: 401, error: 'Chiave piattaforma non riconosciuta' };
}

/* ---------- Motore + persistenza cifrata ---------- */

const SESSIONI_FILE = 'v6-attend-sessioni.json';

const store = attend.createSessioniStore({
  load: () => persist.leggiJsonCifrato(SESSIONI_FILE),
  save: (righe) => persist.salvaJsonCifrato(SESSIONI_FILE, righe)
});

const engine = attend.createAttendEngine({
  store,
  origine: (process.env.V6_ATTEND_ORIGIN || '').trim(),
  salvaFoto(sessioneId, corsistaId, n, bytes, frame) {
    const suffisso = Number.isInteger(frame) ? '-' + frame : '';
    persist.salvaBufferAtomicoCifrato('v6-attend-foto-' + sessioneId + '-' + corsistaId + '-' + n + suffisso + '.bin', bytes);
  }
});

if (!piattaforme.size) {
  console.error('V6 Attend: nessuna piattaforma configurata (V6_ATTEND_PARTNERS). Le API piattaforme risponderanno 503.');
}

if (!process.env.V6_ATTEND_ORIGIN) {
  console.error('V6 Attend: V6_ATTEND_ORIGIN non impostata: la verifica identita (passkey) rifiutera ogni asserzione.');
}

/* ---------- Idempotenza delle creazioni (profilo API, es. Formanext) ----------
 * Header Idempotency-Key: stesso header = stessa risposta (token inclusi);
 * stessa chiave con corpo diverso = 409. Persistita cifrata: il retry dopo
 * un deploy non duplica la sessione e non rigenera token. */
const IDEMPOTENZA_FILE = 'v6-attend-idempotenza.json';
const IDEMPOTENZA_MAX = 1000;
let idempotenza = persist.leggiJsonCifrato(IDEMPOTENZA_FILE) || {};

function salvaIdempotenza() {
  persist.salvaJsonCifrato(IDEMPOTENZA_FILE, idempotenza);
}

function scartaIdempotenzaVecchia() {
  const taglio = Date.now() - 30 * 86400000;
  let n = 0;
  for (const [k, v] of Object.entries(idempotenza)) {
    if ((v.createdAt || 0) < taglio) { delete idempotenza[k]; n++; }
  }
  if (n) salvaIdempotenza();
}

/* ---------- Webhook firmati verso la piattaforma ----------
 * Stesso schema di V6 Sign (X-V6-Signature: t=<ms>,v1=<hmac>). Dispatcher
 * locale: https verso host pubblici; http SOLO su loopback e SOLO con
 * V6_ATTEND_WEBHOOK_LOOPBACK=1 (test e2e). Riusa l'anti-SSRF di app-saas. */
const WEBHOOK_RETRY_RITARDI = [60000, 300000];

async function dispatchAttendWebhook(url, body, secret) {
  let target;
  try { target = new URL(String(url || '')); } catch (_) { return { ok: false, reason: 'url' }; }
  const loopbackOk = process.env.V6_ATTEND_WEBHOOK_LOOPBACK === '1';
  const httpOk = loopbackOk && target.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(target.hostname);
  if (target.protocol !== 'https:' && !httpOk) return { ok: false, reason: 'protocollo' };
  const indirizzi = await saas.ipPubblici(target.hostname);
  if (!indirizzi.length || indirizzi.some((ip) => {
    if (loopbackOk && (ip === '127.0.0.1' || ip === '::1')) return false;
    return saas.ipPrivato(ip);
  })) return { ok: false, reason: 'host' };
  const mod = httpOk ? http : require('https');
  const payload = Buffer.from(String(body || ''), 'utf8');
  return await new Promise((resolve) => {
    const req = mod.request({
      host: indirizzi[0],
      servername: target.hostname,
      port: target.port || (httpOk ? 80 : 443),
      path: target.pathname + target.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': payload.length,
        'Host': target.host,
        'X-V6-Signature': saas.webhookSignature(secret, payload.toString('utf8'))
      },
      timeout: 10000
    }, (res) => {
      res.resume();
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, reason: 'timeout' }); });
    req.on('error', () => resolve({ ok: false, reason: 'rete' }));
    req.end(payload);
  });
}

function payloadWebhook(evento, sessione, extra) {
  return JSON.stringify(Object.assign({
    event: evento,
    sessioneId: sessione.id,
    corso: sessione.corso,
    status: sessione.status,
    timestamp: new Date().toISOString()
  }, extra && typeof extra === 'object' ? extra : {}));
}

const codaWebhook = saas.createWebhookQueue({
  invia: dispatchAttendWebhook,
  ritardi: WEBHOOK_RETRY_RITARDI,
  log: (livello, msg) => console[livello]('Attend ' + msg)
});

function inviaWebhook(sessione, evento, extra) {
  if (!sessione.webhookUrl) return;
  const p = piattaforme.get(sessione.partnerId);
  if (!p || !p.webhookSecret) return;
  codaWebhook.accoda({
    url: sessione.webhookUrl,
    body: payloadWebhook(evento, sessione, extra),
    secret: p.webhookSecret,
    evento,
    envelopeId: sessione.id
  });
}

/* ---------- Scanner periodico ----------
 * Ogni minuto: attiva le sessioni entrate in finestra, segnala i checkpoint
 * scaduti senza evidenza (checkpoint.mancato), chiude le sessioni finite
 * (sessione.chiusa). */
function scrutaEInvia() {
  try {
    const esito = engine.scruta();
    for (const allarme of esito.allarmi) {
      const s = store.get(allarme.sessioneId);
      if (s) inviaWebhook(s, 'checkpoint.mancato', { checkpoint: allarme.checkpoint, corsisti: allarme.corsisti });
    }
    for (const d of esito.daChiudere) {
      const chiusa = engine.chiudi(d.partnerId, d.id);
      if (chiusa.ok) {
        engine.salvaFirmeUltimo(d.partnerId, d.id, chiusa.firme);
        const s = store.get(d.id);
        if (s) inviaWebhook(s, 'sessione.chiusa', { esiti: chiusa.esiti.map((e) => ({ corsistaId: e.corsistaId, nome: e.nome, esito: e.esito, continuita: e.continuita })) });
      }
    }
  } catch (e) {
    console.error('Attend scanner: ' + ((e && e.message) || e));
  }
}
const scanner = setInterval(scrutaEInvia, 60000);
if (scanner.unref) scanner.unref();
scartaIdempotenzaVecchia();

/* ---------- Routing ---------- */

async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const percorso = url.pathname;

  if (req.method === 'OPTIONS') {
    const cors = corsHeaders(req);
    if (!cors) return sendJson(res, 204, {});
    return sendJson(res, 204, {}, cors);
  }
  const cors = corsHeaders(req);

  if (req.method === 'GET' && percorso === '/healthz') {
    return sendJson(res, 200, { ok: true, servizio: 'v6-attend', piattaforme: piattaforme.size });
  }

  /* PWA corsista: la pagina vive nel repo e viene servita anche dal
   * servizio standalone (utile in preview e per deploy dedicato). */
  if (req.method === 'GET' && (percorso === '/attend' || percorso === '/attend/' || percorso === '/attend.html')) {
    try {
      const bytes = fs.readFileSync(path.join(STATIC_DIR, 'attend.html'));
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': bytes.length }, securityHeaders()));
      return res.end(bytes);
    } catch (_) {
      return sendJson(res, 404, { ok: false, error: 'attend.html non trovata' }, cors);
    }
  }

  /* ---------- API piattaforme ---------- */
  if (percorso.startsWith('/api/v1/attend/sessioni')) {
    const auth = autenticaPiattaforma(req);
    if (!auth.ok) return sendJson(res, auth.stato, { ok: false, error: auth.error }, cors);
    if (!piattaforme.size) return sendJson(res, 503, { ok: false, error: 'Nessuna piattaforma configurata (V6_ATTEND_PARTNERS)' }, cors);

    if (req.method === 'POST' && percorso === '/api/v1/attend/sessioni') {
      const chiaveIdem = String(req.headers['idempotency-key'] || '').trim().slice(0, 128);
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, 1024 * 1024)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido' }, cors); }
      if (chiaveIdem) {
        const corpoHash = ingress.hashFile(JSON.stringify(corpo));
        const prec = idempotenza[chiaveIdem];
        if (prec) {
          if (prec.partnerId !== auth.piattaforma.id) return sendJson(res, 409, { ok: false, codice: 'chiave_idempotenza_riusata', error: 'Chiave di idempotenza gia\u2019 usata da un\u2019altra piattaforma' }, cors);
          if (prec.corpoHash !== corpoHash) return sendJson(res, 409, { ok: false, codice: 'chiave_idempotenza_riusata', error: 'Stessa chiave di idempotenza con corpo diverso' }, cors);
          return sendJson(res, 200, prec.risposta, cors);
        }
      }
      const r = engine.creaSessione(auth.piattaforma.id, corpo);
      if (!r.ok) return sendJson(res, r.stato, { ok: false, codice: r.codice, error: r.error }, cors);
      const s = store.get(r.sessione.id);
      inviaWebhook(s, 'sessione.creata', { checkpointCount: r.sessione.checkpointCount, corsisti: r.sessione.corsisti.length });
      const risposta = { ok: true, sessione: r.sessione, tokens: r.tokens };
      if (chiaveIdem) {
        idempotenza[chiaveIdem] = { partnerId: auth.piattaforma.id, corpoHash: ingress.hashFile(JSON.stringify(corpo)), risposta, createdAt: Date.now() };
        const chiavi = Object.keys(idempotenza);
        if (chiavi.length > 1000) delete idempotenza[chiavi[0]];
        salvaIdempotenza();
      }
      return sendJson(res, 201, risposta, cors);
    }

    if (req.method === 'GET' && percorso === '/api/v1/attend/sessioni') {
      return sendJson(res, 200, { ok: true, sessioni: engine.lista(auth.piattaforma.id) }, cors);
    }

    const parti = percorso.split('/').filter(Boolean);
    /* /api/v1/attend/sessioni/:id[/resoconto|/verifica|/chiudi|/attestato/:corsistaId] */
    if (parti[4] && parti.length >= 5) {
      const id = parti[4];
      const azione = parti[5];

      if (req.method === 'GET' && !azione) {
        const v = engine.get(auth.piattaforma.id, id);
        if (!v) return sendJson(res, 404, { ok: false, codice: 'sessione_non_trovata', error: 'Sessione non trovata' }, cors);
        return sendJson(res, 200, { ok: true, sessione: v }, cors);
      }
      if (req.method === 'GET' && azione === 'resoconto') {
        const r = engine.resoconto(auth.piattaforma.id, id);
        return sendJson(res, r.ok ? 200 : r.stato, r.ok ? { ok: true, resoconto: r.resoconto } : r, cors);
      }
      if (req.method === 'GET' && azione === 'verifica') {
        const r = engine.verificaCatena(auth.piattaforma.id, id);
        return sendJson(res, r.ok ? 200 : r.stato, r, cors);
      }
      if (req.method === 'POST' && azione === 'chiudi') {
        const r = engine.chiudi(auth.piattaforma.id, id);
        if (!r.ok) return sendJson(res, r.stato, { ok: false, codice: r.codice, error: r.error }, cors);
        engine.salvaFirmeUltimo(auth.piattaforma.id, id, r.firme);
        const s = store.get(id);
        inviaWebhook(s, 'sessione.chiusa', { esiti: r.esiti.map((e) => ({ corsistaId: e.corsistaId, nome: e.nome, esito: e.esito, continuita: e.continuita })) });
        return sendJson(res, 200, { ok: true, esiti: r.esiti, firme: r.firme, catenaIntegra: r.catenaIntegra }, cors);
      }
      if (req.method === 'GET' && azione === 'attestato' && parti[6]) {
        const r = await engine.generaAttestatoPdf(auth.piattaforma.id, id, parti[6]);
        if (!r.ok) return sendJson(res, r.stato, { ok: false, codice: r.codice, error: r.error }, cors);
        return sendPdf(res, r.bytes, r.nomeFile);
      }
      if (req.method === 'POST' && azione === 'presenze-video') {
        const s = store.get(id);
        if (!s || s.partnerId !== auth.piattaforma.id) return sendJson(res, 404, { ok: false, codice: 'sessione_non_trovata', error: 'Sessione non trovata' }, cors);
        const corpo = await leggiCorpo(req, 2 * 1024 * 1024);
        const soglia = Number(new URL(req.url, 'http://x').searchParams.get('sogliaVideoPercentuale'));
        const pars = ingress.parsePresenzeVideoCsv(corpo.toString('utf8'));
        if (!pars.ok) return sendJson(res, 400, { ok: false, codice: 'csv_non_valido', error: 'Nessuna presenza riconosciuta nel CSV', errori: pars.errori }, cors);
        const report = ingress.riconcilia(s, pars, Number.isFinite(soglia) ? soglia : undefined);
        engine.registraImporto(auth.piattaforma.id, id, { tipo: 'presenze_video', fileSha256: ingress.hashFile(corpo.toString('utf8')), righe: pars.presenze.length, nonAbbinate: pars.nonAbbinate.length });
        return sendJson(res, 200, report, cors);
      }
    }
    return sendJson(res, 404, { ok: false, error: 'Endpoint non trovato' }, cors);
  }

  /* ---------- Import da ente senza API (es. corso su Meet/Zoom) ----------
   * ICS dell'invito Meet/Zoom: una sessione per evento con partecipanti. */
  if (req.method === 'POST' && percorso === '/api/v1/attend/import/ics') {
    const auth = autenticaPiattaforma(req);
    if (!auth.ok) return sendJson(res, auth.stato, { ok: false, error: auth.error }, cors);
    if (!piattaforme.size) return sendJson(res, 503, { ok: false, error: 'Nessuna piattaforma configurata (V6_ATTEND_PARTNERS)' }, cors);
    let corpo;
    try { corpo = JSON.parse((await leggiCorpo(req, 5 * 1024 * 1024)).toString('utf8') || '{}'); }
    catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido' }, cors); }
    const pars = ingress.parseIcs(corpo.ics || '');
    if (!pars.ok) return sendJson(res, 400, { ok: false, codice: 'ics_non_valido', error: 'Nessun evento utilizzabile nell\u2019ICS', errori: pars.errori }, cors);
    const create = [];
    const scarti = [...pars.errori];
    for (const ev of pars.eventi) {
      if (ev.fineAt <= Date.now()) { scarti.push({ uid: ev.uid, motivo: 'evento gia\u2019 passato' }); continue; }
      const r = engine.creaSessione(auth.piattaforma.id, {
        corso: corpo.corsoOverride || ev.titolo,
        inizioAt: ev.inizioAt,
        fineAt: ev.fineAt,
        tolleranzaMin: corpo.tolleranzaMin,
        checkpointCount: corpo.checkpointCount,
        sogliaPercentuale: corpo.sogliaPercentuale,
        verificaIdentita: corpo.verificaIdentita === true,
        webhookUrl: corpo.webhookUrl || '',
        corsisti: ev.partecipanti.map((p) => ({ nome: p.nome || p.email.split('@')[0], email: p.email }))
      });
      if (r.ok) {
        engine.registraImporto(auth.piattaforma.id, r.sessione.id, { tipo: 'ics', uid: ev.uid, fileSha256: ingress.hashFile(corpo.ics || '') });
        create.push({ uid: ev.uid, sessione: r.sessione, tokens: r.tokens });
        const s = store.get(r.sessione.id);
        inviaWebhook(s, 'sessione.creata', { checkpointCount: r.sessione.checkpointCount, corsisti: r.sessione.corsisti.length, import: 'ics' });
      } else {
        scarti.push({ uid: ev.uid, motivo: r.error, codice: r.codice });
      }
    }
    if (!create.length) return sendJson(res, 400, { ok: false, codice: 'nessuna_sessione_creata', error: 'Nessun evento ha prodotto una sessione', errori: scarti }, cors);
    return sendJson(res, 201, { ok: true, create, scarti }, cors);
  }

  /* ---------- Endpoint corsista (token PWA) ---------- */
  const mCorsista = /^\/api\/v1\/attend\/corsista\/([A-Za-z0-9_-]+)(\/evidenza|\/credenziale)?$/.exec(percorso);
  if (mCorsista) {
    const token = mCorsista[1];
    if (req.method === 'GET' && !mCorsista[2]) {
      const r = engine.statoCorsista(token);
      return sendJson(res, r.ok ? 200 : r.stato, r.ok ? r : { ok: false, codice: r.codice, error: r.error }, cors);
    }
    if (req.method === 'POST' && mCorsista[2] === '/evidenza') {
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, MAX_BODY)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido o corpo troppo grande' }, cors); }
      const r = engine.registraEvidenza(token, { checkpoint: corpo.checkpoint, foto: corpo.foto, frames: corpo.frames, webauthn: corpo.webauthn });
      return sendJson(res, r.ok ? 200 : r.stato, r.ok ? r : { ok: false, codice: r.codice, error: r.error }, cors);
    }
    if (req.method === 'POST' && mCorsista[2] === '/credenziale') {
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, MAX_BODY)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido o corpo troppo grande' }, cors); }
      const r = engine.registraCredenziale(token, corpo);
      return sendJson(res, r.ok ? 200 : r.stato, r.ok ? r : { ok: false, codice: r.codice, error: r.error }, cors);
    }
  }

  return sendJson(res, 404, { ok: false, error: 'Endpoint non trovato' });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((e) => {
    console.error('Attend route: ' + ((e && e.message) || e));
    try { sendJson(res, 500, { ok: false, error: 'Errore interno' }); } catch (_) { /* chiusa */ }
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log('V6 Attend in ascolto sulla porta ' + PORT + ' (piattaforme: ' + piattaforme.size + ')');
  });
}

module.exports = { server, engine, store, parsePiattaformeEnv, dispatchAttendWebhook, scrutaEInvia };
