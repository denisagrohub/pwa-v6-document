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
 *   STRIPE_SECRET_KEY             chiave del checkout (billing spento senza)
 *   STRIPE_PRICE_STARTER|BUSINESS|ENTERPRISE   price ID dei piani vendibili
 *   STRIPE_WEBHOOK_SECRET         segreto della firma del webhook Stripe
 *   V6_ATTEND_STRIPE_MOCK_URL     solo nei test: Stripe finto locale
 * Il modulo billing e' sottile apposta: quando i pagamenti passeranno
 * tramite Odoo si sostituisce creaCheckout e il webhook, le rotte restano.
 * Uso: node server-attend.js */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const saas = require('./app-saas.js');
const attend = require('./app-attend.js');
const ingress = require('./app-attend-ingress.js');
const attendSaas = require('./app-attend-saas.js');
const persist = require('./store-persist.js');
const ratelimit = require('./app-ratelimit.js');
const auth = require('./app-auth.js');
const login = require('./app-login.js');

const PORT = Number(process.env.PORT || 8790);
const MAX_BODY = 2 * 1024 * 1024;
const STATIC_DIR = path.join(__dirname, '..');

/* Come server.js: le PWA e le dashboard attend servite da www.v6impresa.it
 * chiamano questa API cross-origin, senza questi header il browser blocca.
 * Configurabile con CORS_ORIGINS (lista separata da virgole). */
const CORS_ORIGINS = (process.env.CORS_ORIGINS || 'https://www.v6impresa.it,https://v6impresa.it')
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

/* ---------- Attend as a service ----------
 * Registrazione self-service: l'azienda si iscrive da sola, riceve le chiavi
 * e gestisce profilo (API / Meet-Zoom / entrambi), webhook e piano dalla sua
 * dashboard. Il gestore proprietario regola il listino dalle impostazioni
 * della sua dashboard amministrativa: niente env per piani e quote. */
const PARTNER_FILE = 'v6-attend-partner.json';
const partnerStore = attendSaas.createPartnerStore();
function salvaPartner() {
  persist.salvaJsonCifrato(PARTNER_FILE, partnerStore.serialize());
}
partnerStore.hydrate(persist.leggiJsonCifrato(PARTNER_FILE) || []);

const pushAttend = require('./app-attend-push.js');

const IMPOSTAZIONI_FILE = 'v6-attend-impostazioni.json';
const impostazioni = attendSaas.createImpostazioniStore();
impostazioni.hydrate(persist.leggiJsonCifrato(IMPOSTAZIONI_FILE) || null);
function salvaImpostazioni(dati) {
  persist.salvaJsonCifrato(IMPOSTAZIONI_FILE, dati);
}

/* ---------- Billing (Stripe Checkout, sostituibile con Odoo) ----------
 * I prezzi live sono i price ID Stripe in env; senza chiave o prezzi il
 * billing e' spento e il checkout risponde 503 con istruzioni. Il mock URL
 * e' solo un gancio di test: reindirizza le chiamate a un server locale. */
const stripeBilling = saas.createStripeBilling({
  chiave: process.env.STRIPE_SECRET_KEY,
  prezzi: {
    starter: process.env.STRIPE_PRICE_STARTER,
    business: process.env.STRIPE_PRICE_BUSINESS,
    enterprise: process.env.STRIPE_PRICE_ENTERPRISE
  },
  fetchImpl: process.env.V6_ATTEND_STRIPE_MOCK_URL
    ? (url, opts) => fetch(process.env.V6_ATTEND_STRIPE_MOCK_URL, opts)
    : undefined
});

/* Chiave del gestore proprietario (unica env amministrativa): apre le
 * impostazioni del listino e la vista dei partner. */
const ADMIN_KEY = (process.env.V6_ATTEND_ADMIN_KEY || '').trim();
function autenticaAdmin(req) {
  if (!ADMIN_KEY && !process.env.V6_ATTEND_ADMIN_EMAIL) return { ok: false, stato: 503, error: 'Amministrazione non configurata (V6_ATTEND_ADMIN_KEY o V6_ATTEND_ADMIN_EMAIL)' };
  const h = String(req.headers.authorization || '');
  const key = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!key) return { ok: false, stato: 401, error: 'Chiave amministratore non valida' };
  /* Chiave admin (per script e automazioni). */
  if (ADMIN_KEY && key.length === ADMIN_KEY.length && crypto.timingSafeEqual(Buffer.from(key), Buffer.from(ADMIN_KEY))) return { ok: true };
  /* Token sessione del login email del gestore: soggetto dedicato. */
  const v = auth.verifyToken(key, process.env.APP_TOKEN_SECRET || '');
  if (v.ok && v.sub === 'attend-gestore') return { ok: true };
  return { ok: false, stato: 401, error: 'Chiave amministratore non valida' };
}

/* ---------- Osservabilita' e hardening ----------
 * Log strutturati JSON (una riga per evento, greppabili dai log di Render)
 * e rate limit a finestra scorrevole sugli endpoint pubblici. La
 * registrazione ha gia' i suoi tetti dedicati (3/h per email, 5/h per IP)
 * dentro il partner store: qui si coprono endpoint corsista e tentativi
 * verso l'area del gestore. Il valore e' richieste al minuto per IP,
 * 0 disattiva il limite. */
function logEvento(evento, dati) {
  console.log(JSON.stringify(Object.assign(
    { ts: new Date().toISOString(), servizio: 'v6-attend', evento },
    dati && typeof dati === 'object' ? dati : { dettaglio: dati }
  )));
}

function leggiRateEnv(nome, def) {
  const n = Number(process.env[nome]);
  return Number.isFinite(n) && n >= 0 ? n : def;
}
const rateCorsista = ratelimit.createRateLimit({ max: leggiRateEnv('V6_ATTEND_RATE_CORSISTA', 300), finestraMs: 60000 });
const rateAdmin = ratelimit.createRateLimit({ max: leggiRateEnv('V6_ATTEND_RATE_ADMIN', 30), finestraMs: 60000 });
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || (req.socket && req.socket.remoteAddress) || '?';
}
function limita(req, res, limiter) {
  const esito = limiter.verifica(clientIp(req));
  if (esito.ok) return null;
  const attesa = Math.max(1, Math.ceil(esito.riprovaTraMs / 1000));
  sendJson(res, 429, { ok: false, codice: 'troppe_richieste', error: 'Troppe richieste: riprova tra ' + attesa + ' secondi' }, Object.assign({}, corsHeaders(req), { 'Retry-After': String(attesa) }));
  return true;
}

/* Accesso delle persone alla dashboard: email + codice a 6 cifre (come
 * My V6 Sign). La chiave API resta lo strumento delle integrazioni
 * (LMS, Zoom/ICS), non il login dell'azienda. Il token sessione che
 * nasce dal codice vale come Bearer su tutte le rotte dashboard. */
const rateAccesso = ratelimit.createRateLimit({ max: leggiRateEnv('V6_ATTEND_RATE_ACCESSO', 10), finestraMs: 600000 });
const emailCodeStore = login.createEmailCodeStore({
  ttlMs: Math.max(1, Number(process.env.APP_LOGIN_CODE_TTL_MIN) || 10) * 60000
});
let emailSender = null;
function setEmailSender(fn) { emailSender = typeof fn === 'function' ? fn : null; }

/* Unifica i partner dell'env (enterprise implicito, nessuna limitazione di
 * profilo) con quelli registrati (piano/profilo/quote dallo store). */
function piattaformaDaAuth(piattaformaAuth) {
  const rec = partnerStore.get(piattaformaAuth.id);
  if (rec) return Object.assign({}, piattaformaAuth, rec, { registrata: true, piano: partnerStore.pianoValido(rec.piano) });
  return Object.assign({}, piattaformaAuth, { registrata: false, piano: 'enterprise', profilo: 'entrambi', webhookUrl: '' });
}

function autenticaPiattaforma(req) {
  const h = String(req.headers.authorization || '');
  const key = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!key.startsWith(attend.API_KEY_PREFIX)) {
    /* Non e' una chiave API: puo' essere il token sessione del login email. */
    const v = auth.verifyToken(key, process.env.APP_TOKEN_SECRET || '');
    if (v.ok && v.sub) {
      const rec = partnerStore.get(v.sub);
      if (rec && rec.stato === 'attiva') {
        return { ok: true, piattaforma: Object.assign({}, { id: rec.partnerId, keyHash: rec.keyHash, webhookSecret: rec.webhookSecret }, rec, { registrata: true, piano: partnerStore.pianoValido(rec.piano) }) };
      }
      return { ok: false, stato: 401, error: 'Sessione non riconosciuta: accedi di nuovo' };
    }
    return { ok: false, stato: 401, error: 'Chiave o sessione mancante o malformata (email + codice in dashboard, oppure Bearer v6at_... per le integrazioni)' };
  }
  const keyHash = saas.sha256hex(key);
  for (const p of piattaforme.values()) {
    if (keyHash === p.keyHash) return { ok: true, piattaforma: piattaformaDaAuth(p) };
  }
  const rec = partnerStore.perKeyHash(keyHash);
  if (rec) return { ok: true, piattaforma: Object.assign({}, { id: rec.partnerId, keyHash: rec.keyHash, webhookSecret: rec.webhookSecret }, rec, { registrata: true, piano: partnerStore.pianoValido(rec.piano) }) };
  return { ok: false, stato: 401, error: 'Chiave piattaforma non riconosciuta' };
}

/* Sessioni di prova: gratuite (non consumano la quota), brevi (max 30 minuti,
 * partono subito) e a numero chiuso (max 3 al mese per azienda, env
 * V6_ATTEND_PROVA_MAX). Servono per provare il servizio senza aprire il piano. */
const PROVA_MAX = Math.max(1, Number(process.env.V6_ATTEND_PROVA_MAX) || 3);
const PROVA_MINUTI_MAX = Math.max(5, Number(process.env.V6_ATTEND_PROVA_MINUTI) || 30);

function proveNelMese(partnerId, adesso) {
  const inizioMese = new Date(Number(adesso) || Date.now());
  inizioMese.setDate(1);
  inizioMese.setHours(0, 0, 0, 0);
  return engine.lista(partnerId).filter((s) => s.diProva && (s.createdAt || 0) >= inizioMese.getTime()).length;
}

/* Controlli di piano sulle creazioni: quota mensile, verifica identita',
 * profilo attivo. Ritorna null se tutto ok, altrimenti la risposta d'errore. */
function controlloCreazione(auth, opzioni) {
  const p = auth.piattaforma;
  if (!opzioni.diProva && p.registrata && opzioni.profiloRichiesto && p.profilo !== 'entrambi' && p.profilo !== opzioni.profiloRichiesto) {
    return { stato: 403, corpo: { ok: false, codice: 'profilo_non_attivo', error: 'Profilo attivo: ' + p.profilo + '. Cambialo dalla tua dashboard per usare questo canale.' } };
  }
  if (opzioni.verificaIdentita) {
    const piano = impostazioni.piani()[p.piano] || attendSaas.PIANI_DEFAULT.pilota;
    if (!piano.verificaIdentita) {
      return { stato: 403, corpo: { ok: false, codice: 'verifica_identita_non_inclusa', error: 'Il piano ' + p.piano + ' non include la verifica identita (passkey). Passa a un piano superiore.' } };
    }
  }
  if (opzioni.corsistiCount !== undefined) {
    const piano = impostazioni.piani()[p.piano] || attendSaas.PIANI_DEFAULT.pilota;
    if (piano.corsistiMax > 0 && opzioni.corsistiCount > piano.corsistiMax) {
      return { stato: 403, corpo: { ok: false, codice: 'corsisti_oltre_piano', error: 'Il piano ' + p.piano + ' copre fino a ' + piano.corsistiMax + ' corsisti per sessione.' } };
    }
  }
  if (!opzioni.diProva) {
    const quota = attendSaas.controlloQuota(engine.lista(p.id), p, Date.now(), impostazioni.piani());
    if (!quota.ok) {
      return { stato: 402, corpo: { ok: false, codice: 'quota_esaurita', error: 'Quota del piano ' + p.piano + ' esaurita (' + quota.usate + '/' + quota.limite + ' sessioni questo mese). Nuova disponibilita\u2019 il ' + new Date(quota.resetIl).toISOString().slice(0, 10) + '.' } };
    }
  }
  return null;
}

/* ---------- Motore + persistenza cifrata ---------- */

const SESSIONI_FILE = 'v6-attend-sessioni.json';

const store = attend.createSessioniStore({
  load: () => persist.leggiJsonCifrato(SESSIONI_FILE),
  save: (righe) => persist.salvaJsonCifrato(SESSIONI_FILE, righe)
});

/* V6_ATTEND_ORIGIN: una o piu' origini separate da virgola. La prima e' quella
 * canonica (usata anche per gli URL di ritorno di Stripe); le altre coprono le
 * PWA ospitate su domini diversi (es. PWA corsista su www.v6impresa.it). */
const ATTEND_ORIGINI = String(process.env.V6_ATTEND_ORIGIN || '')
  .split(',')
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);
/* Base delle pagine a cui l'azienda torna dopo il pagamento (es.
 * https://www.v6impresa.it): senza, si resta sull'origine canonica. */
const TORNA_URL = String(process.env.V6_ATTEND_TORNA_URL || '').trim().replace(/\/+$/, '');

const tsa = require('./app-tsa.js');

const engine = attend.createAttendEngine({
  store,
  origini: ATTEND_ORIGINI,
  salvaFoto(sessioneId, corsistaId, n, bytes, frame) {
    const suffisso = Number.isInteger(frame) ? '-' + frame : '';
    persist.salvaBufferAtomicoCifrato('v6-attend-foto-' + sessioneId + '-' + corsistaId + '-' + n + suffisso + '.bin', bytes);
  },
  /* Marca temporale del registro verificabile: best effort, la TSA pubblica
   * puo' non rispondere (il PDF resta valido con la sola impronta). */
  async tsaFn(dataBytes) {
    try { return await tsa.richiediTimestamp(dataBytes); } catch (_) { return { ok: false, reason: 'rete' }; }
  }
});

if (!piattaforme.size) {
  console.error('V6 Attend: nessuna piattaforma configurata (V6_ATTEND_PARTNERS). Le API piattaforme risponderanno 503.');
}

if (!process.env.V6_ATTEND_ORIGIN) {
  console.error('V6 Attend: V6_ATTEND_ORIGIN non impostata: la verifica identita (passkey) rifiutera ogni asserzione.');
}

/* ---------- Retention delle foto (DPIA) ----------
 * Le foto e i frame liveness sono cifrati su disco e NON restano per sempre:
 * default 90 giorni dalla chiusura della sessione (V6_ATTEND_FOTO_RETENTION_GIORNI,
 * 0 = retention disattivata). Lo scanner elimina i file scaduti; l'azienda
 * puo' anticipare l'eliminazione dalla sua dashboard. Nel record restano
 * solo gli SHA-256, che bastano alla prova di integrita'. */
const FOTO_RETENTION_GIORNI = (() => {
  const n = Number(process.env.V6_ATTEND_FOTO_RETENTION_GIORNI);
  return Number.isFinite(n) && n >= 0 ? n : 90;
})();
const fotoSweepFatte = new Set();
function eliminaFotoSessione(sessioneId) {
  const file = persist.elencoFile('v6-attend-foto-' + String(sessioneId || '') + '-');
  let n = 0;
  for (const f of file) if (persist.rimuovi(f)) n++;
  return n;
}
function sweepFotoRetention() {
  if (FOTO_RETENTION_GIORNI <= 0) return;
  const taglio = Date.now() - FOTO_RETENTION_GIORNI * 86400000;
  for (const s of store.tutte()) {
    if (s.status !== 'chiusa' || !s.chiusaAt || s.chiusaAt > taglio) continue;
    if (fotoSweepFatte.has(s.id)) continue;
    const eliminate = eliminaFotoSessione(s.id);
    fotoSweepFatte.add(s.id);
    if (eliminate) logEvento('foto_scadute_eliminate', { sessioneId: s.id, eliminate });
  }
}

/* ---------- Registro delle consegne webhook ----------
 * Ogni tentativo (della coda o manuale) finisce qui, persistito cifrato:
 * l'azienda vede in dashboard cosa e' stato consegnato e cosa no, e puo'
 * ritentare una consegna fallita senza aspettare il prossimo evento. */
const CONSEGNE_FILE = 'v6-attend-consegne.json';
const CONSEGNE_MAX = 300;
let consegne = persist.leggiJsonCifrato(CONSEGNE_FILE) || [];
function salvaConsegne() {
  persist.salvaJsonCifrato(CONSEGNE_FILE, consegne);
}
const inviiInCorso = new Map();
function registraConsegna(rec) {
  consegne.push(rec);
  if (consegne.length > CONSEGNE_MAX) consegne = consegne.slice(consegne.length - CONSEGNE_MAX);
  salvaConsegne();
  logEvento('webhook_esito', { sessioneId: rec.sessioneId, evento: rec.evento, ok: rec.ok, motivo: rec.motivo || null, status: rec.status || null, tentativi: rec.tentativi, ritenta: rec.ritenta === true });
}

/* ---------- Audit log amministrativo (hash-chain, riuso di app-audit) ----------
 * Registrazioni, cambi piano, revoche, rotazioni di chiave, webhook salvati,
 * listino aggiornato: ogni azione sensibile e' incatenata e verificabile. */
const AUDIT_FILE = 'v6-attend-audit.json';
const audit = require('./app-audit.js').createAudit({
  load: persist.leggiJson(AUDIT_FILE) || [],
  save: (voci) => persist.salvaJsonAtomico(AUDIT_FILE, voci)
});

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
  log: (livello, msg) => console[livello]('Attend ' + msg),
  onEsito: (e) => {
    const pend = inviiInCorso.get(e.envelopeId + ':' + e.evento);
    inviiInCorso.delete(e.envelopeId + ':' + e.evento);
    registraConsegna({
      sessioneId: e.envelopeId,
      evento: e.evento,
      url: pend ? pend.url : null,
      payload: pend ? pend.payload : null,
      ok: e.ok,
      motivo: e.motivo,
      status: e.status,
      tentativi: e.tentativi,
      esitoIl: e.esitoIl
    });
  }
});

function inviaWebhook(sessione, evento, extra) {
  if (!sessione.webhookUrl) return;
  const p = piattaforme.get(sessione.partnerId) || (partnerStore.get(sessione.partnerId) ? { webhookSecret: partnerStore.get(sessione.partnerId).webhookSecret } : null);
  if (!p || !p.webhookSecret) return;
  const payload = payloadWebhook(evento, sessione, extra);
  /* Conservato finché la coda non riferisce l'esito: serve alla consegna
   * della voce nel registro e al ritenta manuale dalla dashboard. */
  inviiInCorso.set(sessione.id + ':' + evento, { url: sessione.webhookUrl, payload });
  codaWebhook.accoda({
    url: sessione.webhookUrl,
    body: payload,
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
    /* Notifiche Web Push ai corsisti: sessione attiva e checkpoint aperto.
     * Fire-and-forget: la consegna non deve bloccare lo scanner. */
    for (const a of esito.attivazioni) {
      const s = store.get(a.id);
      if (s) void pushAttend.inviaASessione(process.env, s, 'Il corso è iniziato', 'Sei in aula? Rispondi ai checkpoint nell\'app V6 Attend.', '/attend');
    }
    for (const a of esito.aperti) {
      const s = store.get(a.sessioneId);
      if (s) void pushAttend.inviaASessione(process.env, s, 'Checkpoint ' + a.checkpoint + ' aperto', 'Hai tempo fino alle ' + new Date(a.scadenzaTs).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) + ': apri l\'app e rispondi.', '/attend');
    }
    for (const allarme of esito.allarmi) {
      const s = store.get(allarme.sessioneId);
      if (s) inviaWebhook(s, 'checkpoint.mancato', { checkpoint: allarme.checkpoint, corsisti: allarme.corsisti });
    }
    for (const scaduta of (esito.scadute || [])) {
      const s = store.get(scaduta.sessioneId);
      if (s) inviaWebhook(s, 'verifica.esito', { tipo: 'sfida_scaduta', checkpoint: scaduta.checkpoint, senzaRisposta: scaduta.senzaRisposta });
    }
    for (const d of esito.daChiudere) {
      const chiusa = engine.chiudi(d.partnerId, d.id);
      if (chiusa.ok) {
        engine.salvaFirmeUltimo(d.partnerId, d.id, chiusa.firme);
        const s = store.get(d.id);
        if (s) inviaWebhook(s, 'sessione.chiusa', { esiti: chiusa.esiti.map((e) => ({ corsistaId: e.corsistaId, nome: e.nome, esito: e.esito, continuita: e.continuita })) });
      }
    }
    sweepFotoRetention();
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
  res.setHeader('X-Request-Id', crypto.randomBytes(6).toString('hex'));

  if (req.method === 'OPTIONS') {
    const cors = corsHeaders(req);
    if (!cors) return sendJson(res, 204, {});
    return sendJson(res, 204, {}, cors);
  }
  const cors = corsHeaders(req);

  /* Health check che copre anche le dipendenze del servizio: disco dati
   * scrivibile, carico corrente, configurazione. */
  if (req.method === 'GET' && percorso === '/healthz') {
    const probe = persist.salvaJsonAtomico('v6-attend-healthz-probe.json', { ts: Date.now() });
    const tutte = store.tutte();
    return sendJson(res, 200, {
      ok: true,
      servizio: 'v6-attend',
      piattaforme: piattaforme.size,
      partnerRegistrati: partnerStore.list().length,
      sessioniAttive: tutte.filter((s) => s.status === 'attiva').length,
      discoScrivibile: probe === true,
      fotoRetentionGiorni: FOTO_RETENTION_GIORNI,
      billingConfigurato: stripeBilling.configurato(),
      uptimeSec: Math.round(process.uptime()),
      versione: process.env.V6_ATTEND_VERSIONE || null
    });
  }

  /* Pagina di ingresso del servizio: la root presenta le quattro porte
   * (registrazione, dashboard azienda, dashboard gestore, PWA corsista)
   * invece di cadere nel 404 JSON. */
  if (req.method === 'GET' && (percorso === '/' || percorso === '/attend-landing' || percorso === '/attend-landing.html')) {
    try {
      const bytes = fs.readFileSync(path.join(STATIC_DIR, 'attend-landing.html'));
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': bytes.length }, securityHeaders()));
      return res.end(bytes);
    } catch (_) {
      return sendJson(res, 404, { ok: false, error: 'attend-landing.html non trovata' }, cors);
    }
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

  /* ---------- Registrazione self-service ----------
   * L'azienda si iscrive da sola: chiavi mostrate in chiaro SOLO qui. */
  if (req.method === 'POST' && percorso === '/api/v1/attend/registrazione') {
    let corpo;
    try { corpo = JSON.parse((await leggiCorpo(req, 64 * 1024)).toString('utf8') || '{}'); }
    catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido' }, cors); }
    const v = attendSaas.validateRegistrazioneInput(corpo);
    if (!v.ok) return sendJson(res, 400, { ok: false, error: v.error }, cors);
    const chiavi = attendSaas.generaChiavi();
    const reg = partnerStore.registra(v, req.socket && req.socket.remoteAddress, chiavi);
    if (!reg.ok) return sendJson(res, 429, { ok: false, error: reg.error }, cors);
    salvaPartner();
    logEvento('registrazione', { partnerId: reg.partner.partnerId, azienda: reg.partner.azienda });
    audit.append(reg.partner.partnerId, 'registrazione', { azienda: reg.partner.azienda });
    return sendJson(res, 201, {
      ok: true,
      partnerId: reg.partner.partnerId,
      azienda: reg.partner.azienda,
      apiKey: chiavi.apiKey,
      webhookSecret: chiavi.webhookSecret,
      piano: reg.partner.piano,
      profilo: reg.partner.profilo,
      dashboard: '/dashboard-attend'
    }, cors);
  }

  /* ---------- Dashboard azienda (autenticata con la chiave API) ---------- */
  /* Accesso email: fase 1, richiesta del codice a 6 cifre. */
  if (req.method === 'POST' && percorso === '/api/v1/attend/dashboard/accesso') {
    if (limita(req, res, rateAccesso)) return;
    let corpo;
    try { corpo = JSON.parse((await leggiCorpo(req, 16 * 1024)).toString('utf8') || '{}'); }
    catch (_) { return sendJson(res, 400, { ok: false, error: 'Corpo non valido' }, cors); }
    const email = String((corpo && corpo.email) || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return sendJson(res, 400, { ok: false, error: 'Email non valida' }, cors);
    }
    const partner = partnerStore.perEmail(email);
    if (!partner) {
      return sendJson(res, 403, { ok: false, error: 'Nessuna azienda registrata con questa email: passa da Registrazione' }, cors);
    }
    if (emailCodeStore.pending(email)) {
      return sendJson(res, 429, { ok: false, error: 'Un codice e gia in viaggio: controlla la posta (e lo spam)' }, cors);
    }
    const codice = emailCodeStore.issue(email);
    if (!codice) return sendJson(res, 500, { ok: false, error: 'Generazione del codice fallita' }, cors);
    const ttlMin = Math.round(emailCodeStore.ttlMs / 60000);
    if (process.env.APP_EMAIL_CODE_ECHO === '1') {
      /* Solo nei test: il codice torna nella risposta invece che via email. */
      return sendJson(res, 200, { ok: true, inviata: true, ttlMin, codiceTest: codice }, cors);
    }
    if (!emailSender) {
      return sendJson(res, 503, { ok: false, error: 'Invio email non configurato sul server' }, cors);
    }
    try {
      await emailSender({
        from: process.env.SMTP_FROM,
        to: email,
        subject: 'Codice di accesso V6 Attend',
        text: 'Il tuo codice di accesso a V6 Attend e: ' + codice + '\n\nVale ' + ttlMin + ' minuti e puo essere usato una sola volta.\nSe non eri tu a richiederlo, ignora questa email.\n\nV6 Impresa'
      });
    } catch (_) {
      return sendJson(res, 503, { ok: false, error: 'Invio del codice non riuscito: riprova tra poco' }, cors);
    }
    return sendJson(res, 200, { ok: true, inviata: true, ttlMin }, cors);
  }

  /* Accesso email: fase 2, verifica del codice e token sessione. */
  if (req.method === 'POST' && percorso === '/api/v1/attend/dashboard/accesso/verifica') {
    if (limita(req, res, rateAccesso)) return;
    let corpo;
    try { corpo = JSON.parse((await leggiCorpo(req, 16 * 1024)).toString('utf8') || '{}'); }
    catch (_) { return sendJson(res, 400, { ok: false, error: 'Corpo non valido' }, cors); }
    const email = String((corpo && corpo.email) || '').trim().toLowerCase();
    const codice = String((corpo && corpo.codice) || '');
    const partner = partnerStore.perEmail(email);
    if (!partner || !emailCodeStore.verify(email, codice)) {
      return sendJson(res, 401, { ok: false, error: 'Codice non valido o scaduto' }, cors);
    }
    const giorni = Math.max(1, Number(process.env.APP_TOKEN_DAYS) || 7);
    const token = auth.signToken(process.env.APP_TOKEN_SECRET || '', giorni, Date.now(), partner.partnerId);
    audit.append(partner.partnerId, 'accesso_dashboard', { via: 'email', email });
    return sendJson(res, 200, {
      ok: true,
      token,
      partnerId: partner.partnerId,
      azienda: partner.azienda,
      piano: partner.piano
    }, cors);
  }

  if (percorso === '/api/v1/attend/dashboard' || percorso.startsWith('/api/v1/attend/dashboard/')) {
    const auth = autenticaPiattaforma(req);
    if (!auth.ok) return sendJson(res, auth.stato, { ok: false, error: auth.error }, cors);
    const p = auth.piattaforma;
    if (req.method === 'GET' && percorso === '/api/v1/attend/dashboard') {
      const piani = impostazioni.piani();
      const piano = piani[p.piano] || attendSaas.PIANI_DEFAULT.pilota;
      const quota = attendSaas.controlloQuota(engine.lista(p.id), p, Date.now(), piani);
      return sendJson(res, 200, {
        ok: true,
        azienda: p.azienda || p.id,
        email: p.email || null,
        registrata: !!p.registrata,
        piano: p.piano,
        pianiDisponibili: attendSaas.pianiListino(piani),
        profilo: p.profilo,
        webhookUrl: p.webhookUrl || '',
        quota: { usate: quota.usate, limite: quota.limite, resetIl: quota.resetIl },
        billing: { configurato: stripeBilling.configurato() },
        sessioni: engine.lista(p.id).map((s) => ({ id: s.id, corso: s.corso, inizioAt: s.inizioAt, fineAt: s.fineAt, status: s.status, corsisti: s.corsisti.length }))
      }, cors);
    }
    /* Registro verificabile (anche estratto di audit a meta' corso) e sfida
     * presenza manuale: la dashboard azienda fa da schermo in aula. */
    const mDash = /^\/api\/v1\/attend\/dashboard\/sessioni\/([A-Za-z0-9_-]+)(\/registro|\/sfida)$/.exec(percorso);
    if (mDash) {
      const id = mDash[1];
      if (!engine.lista(p.id).some((s) => s.id === id)) return sendJson(res, 404, { ok: false, codice: 'sessione_non_trovata', error: 'Sessione non trovata' }, cors);
      if (req.method === 'GET' && mDash[2] === '/registro') {
        const r = await engine.generaRegistroPdf(p.id, id);
        if (!r.ok) return sendJson(res, r.stato, { ok: false, codice: r.codice, error: r.error }, cors);
        audit.append(p.id, 'registro_emesso', { sessioneId: id, impronta: String(r.impronta || '').slice(0, 16) });
        return sendPdf(res, r.bytes, r.nomeFile);
      }
      if (req.method === 'POST' && mDash[2] === '/sfida') {
        const r = engine.apriSfidaNumero(p.id, id, 'dashboard:' + p.id);
        if (!r.ok) return sendJson(res, r.stato, { ok: false, codice: r.codice, error: r.error }, cors);
        audit.append(p.id, 'sfida_numero_aperta', { sessioneId: id, checkpoint: r.sfida.n });
        return sendJson(res, 200, r, cors);
      }
    }
    if (req.method === 'POST' && percorso === '/api/v1/attend/dashboard/profilo') {
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, 64 * 1024)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido' }, cors); }
      if (!p.registrata) return sendJson(res, 403, { ok: false, codice: 'partner_env', error: 'Questa piattaforma e\u2019 configurata dal gestore: il profilo non si cambia dalla dashboard.' }, cors);
      const aggiornato = partnerStore.setProfilo(p.id, String(corpo.profilo || ''));
      if (!aggiornato) return sendJson(res, 400, { ok: false, codice: 'profilo_non_valido', error: 'Profilo non valido: usa api, meet o entrambi.' }, cors);
      salvaPartner();
      return sendJson(res, 200, { ok: true, profilo: aggiornato.profilo }, cors);
    }
    if (req.method === 'POST' && percorso === '/api/v1/attend/dashboard/webhook') {
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, 64 * 1024)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido' }, cors); }
      const url = String(corpo.webhookUrl || '').trim();
      const schemaOk = process.env.V6_ATTEND_WEBHOOK_LOOPBACK === '1' ? /^https?:\/\//i.test(url) : /^https:\/\//i.test(url);
      if (url && (!schemaOk || url.length > 500)) return sendJson(res, 400, { ok: false, codice: 'webhook_non_valido', error: 'webhookUrl deve essere un URL https (max 500 caratteri)' }, cors);
      if (p.registrata) {
        partnerStore.setWebhookUrl(p.id, url);
        salvaPartner();
      } else {
        const s = piattaforme.get(p.id);
        if (s) s.webhookUrl = url;
      }
      audit.append(p.id, 'webhook_salvato', { url: url ? (new URL(url)).host + (new URL(url)).pathname : '' });
      return sendJson(res, 200, { ok: true, webhookUrl: url }, cors);
    }
    if (req.method === 'GET' && percorso === '/api/v1/attend/dashboard/consegne') {
      const ids = new Set(engine.lista(p.id).map((s) => s.id));
      const righe = consegne
        .filter((c) => ids.has(c.sessioneId))
        .slice(-50)
        .reverse()
        .map((c) => ({ sessioneId: c.sessioneId, evento: c.evento, ok: c.ok, motivo: c.motivo || null, status: c.status || null, tentativi: c.tentativi, esitoIl: c.esitoIl, ritenta: c.ritenta === true }));
      return sendJson(res, 200, { ok: true, consegne: righe }, cors);
    }
    if (req.method === 'POST' && percorso === '/api/v1/attend/dashboard/consegne/ritenta') {
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, 64 * 1024)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido' }, cors); }
      const sid = String(corpo.sessioneId || '');
      const ev = String(corpo.evento || '');
      if (!sid || !ev) return sendJson(res, 400, { ok: false, codice: 'dati_mancanti', error: 'Servono sessioneId ed evento della consegna da ritentare.' }, cors);
      if (!engine.lista(p.id).some((s) => s.id === sid)) return sendJson(res, 404, { ok: false, codice: 'sessione_non_trovata', error: 'Nessuna sessione tua con questo id.' }, cors);
      const rec = [...consegne].reverse().find((c) => c.sessioneId === sid && c.evento === ev);
      if (!rec) return sendJson(res, 404, { ok: false, codice: 'consegna_non_trovata', error: 'Nessuna consegna registrata per questa sessione ed evento.' }, cors);
      const url = p.webhookUrl || rec.url;
      if (!url) return sendJson(res, 400, { ok: false, codice: 'webhook_mancante', error: 'Salva prima un webhook in dashboard.' }, cors);
      if (!rec.payload) return sendJson(res, 409, { ok: false, codice: 'payload_non_disponibile', error: 'Il payload originale non e\u2019 piu\u2019 conservato: il prossimo evento reale rispedira\u2019 tutto.' }, cors);
      const esito = await dispatchAttendWebhook(url, rec.payload, p.webhookSecret || undefined);
      registraConsegna({ sessioneId: sid, evento: ev, url, payload: rec.payload, ok: esito.ok, motivo: esito.reason || null, status: esito.status || null, tentativi: 1, esitoIl: Date.now(), ritenta: true });
      audit.append(p.id, 'consegna_ritentata', { sessioneId: sid, evento: ev, ok: !!esito.ok });
      return sendJson(res, esito.ok ? 200 : 502, { ok: true, esito: { ok: esito.ok, status: esito.status || null, motivo: esito.reason || null } }, cors);
    }
    if (req.method === 'POST' && percorso === '/api/v1/attend/dashboard/chiave/rota') {
      if (!p.registrata) return sendJson(res, 403, { ok: false, codice: 'partner_env', error: 'La chiave di una piattaforma configurata dal gestore non si ruota dalla dashboard.' }, cors);
      const chiavi = attendSaas.generaChiavi();
      const aggiornato = partnerStore.setKeyHash(p.id, attendSaas.sha256hex(chiavi.apiKey));
      if (!aggiornato) return sendJson(res, 500, { ok: false, error: 'Rotazione non riuscita' }, cors);
      salvaPartner();
      audit.append(p.id, 'chiave_ruotata', null);
      logEvento('chiave_ruotata', { partnerId: p.id });
      return sendJson(res, 200, { ok: true, apiKey: chiavi.apiKey, avviso: 'Conserva la chiave ora: viene mostrata solo questa volta. La chiave precedente non funziona piu\u2019.' }, cors);
    }
    if (req.method === 'POST' && percorso === '/api/v1/attend/dashboard/foto/elimina') {
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, 64 * 1024)).toString('utf8') || '{}'); }
      catch (_) { corpo = {}; }
      const proprie = engine.lista(p.id);
      let bersaglio = proprie;
      if (corpo.sessioneId) {
        bersaglio = proprie.filter((s) => s.id === String(corpo.sessioneId));
        if (!bersaglio.length) return sendJson(res, 404, { ok: false, codice: 'sessione_non_trovata', error: 'Nessuna sessione tua con questo id.' }, cors);
      }
      let eliminate = 0;
      for (const s of bersaglio) eliminate += eliminaFotoSessione(s.id);
      if (eliminate) audit.append(p.id, 'foto_eliminate', { sessioni: bersaglio.length, eliminate });
      return sendJson(res, 200, { ok: true, eliminate, sessioni: bersaglio.length, retentionGiorni: FOTO_RETENTION_GIORNI }, cors);
    }
    if (req.method === 'POST' && percorso === '/api/v1/attend/dashboard/piano') {
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, 64 * 1024)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido' }, cors); }
      const richiesto = String(corpo.piano || '');
      if (!p.registrata) return sendJson(res, 403, { ok: false, codice: 'partner_env', error: 'Questa piattaforma e\u2019 configurata dal gestore.' }, cors);
      const ordine = attendSaas.ORDINE_PIANI;
      const attuale = ordine.indexOf(p.piano);
      const nuovo = ordine.indexOf(richiesto);
      if (nuovo === -1) return sendJson(res, 400, { ok: false, codice: 'piano_non_valido', error: 'Piano non valido.' }, cors);
      if (nuovo > attuale && process.env.V6_ATTEND_SELF_PIANO !== '1') {
        return sendJson(res, 402, { ok: false, codice: 'upgrade_da_gestore', error: 'Per passare a un piano superiore completa il pagamento (checkout Stripe) o contatta il gestore.' }, cors);
      }
      const aggiornato = partnerStore.setPiano(p.id, richiesto);
      if (!aggiornato) return sendJson(res, 400, { ok: false, codice: 'piano_non_valido', error: 'Piano non valido.' }, cors);
      salvaPartner();
      audit.append(p.id, 'piano_cambiato', { piano: aggiornato.piano });
      return sendJson(res, 200, { ok: true, piano: aggiornato.piano }, cors);
    }
    if (req.method === 'POST' && percorso === '/api/v1/attend/dashboard/checkout') {
      if (!p.registrata) return sendJson(res, 403, { ok: false, codice: 'partner_env', error: 'Questa piattaforma e\u2019 configurata dal gestore.' }, cors);
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, 64 * 1024)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido' }, cors); }
      const richiesto = String((corpo && corpo.piano) || '');
      const ordine = attendSaas.ORDINE_PIANI;
      if (!ordine.includes(richiesto) || ordine.indexOf(richiesto) <= ordine.indexOf(p.piano)) {
        return sendJson(res, 400, { ok: false, codice: 'piano_non_valido', error: 'Il checkout e\u2019 solo per un upgrade: serve un piano superiore a ' + p.piano + '.' }, cors);
      }
      /* Ritorno del pagamento: con V6_ATTEND_TORNA_URL l'azienda torna sulla
       * dashboard canonica su V6 Impresa; senza, resta il fallback storico
       * sulla pagina servita dall'API. */
      const base = TORNA_URL || ATTEND_ORIGINI[0] || ('http://127.0.0.1:' + PORT);
      const ritorno = (TORNA_URL ? TORNA_URL + '/attend-gestione' : base + '/dashboard-attend.html');
      const esito = await stripeBilling.creaCheckout({
        piano: richiesto,
        partnerId: p.id,
        email: p.email,
        successoUrl: ritorno,
        cancelUrl: ritorno
      });
      if (!esito.ok) return sendJson(res, esito.stato || 502, { ok: false, codice: 'checkout_non_disponibile', error: esito.error }, cors);
      logEvento('checkout_aperto', { partnerId: p.id, piano: richiesto });
      return sendJson(res, 200, { ok: true, url: esito.url, piano: richiesto }, cors);
    }
    return sendJson(res, 404, { ok: false, error: 'Endpoint non trovato' }, cors);
  }

  /* ---------- Dashboard del gestore proprietario ----------
   * Listino (piani, quote, prezzi), partner registrati, revoca. */
  /* Accesso email del gestore (stesso modello della dashboard azienda).
   * L'email autorizzata e' in V6_ATTEND_ADMIN_EMAIL; la chiave admin resta
   * per script e automazioni. */
  if (req.method === 'POST' && percorso === '/api/v1/attend/admin/accesso') {
    if (limita(req, res, rateAccesso)) return;
    const emailAdmin = String(process.env.V6_ATTEND_ADMIN_EMAIL || '').trim().toLowerCase();
    if (!emailAdmin) return sendJson(res, 503, { ok: false, error: 'Accesso gestore non configurato (V6_ATTEND_ADMIN_EMAIL)' }, cors);
    let corpo;
    try { corpo = JSON.parse((await leggiCorpo(req, 16 * 1024)).toString('utf8') || '{}'); }
    catch (_) { return sendJson(res, 400, { ok: false, error: 'Corpo non valido' }, cors); }
    const email = String((corpo && corpo.email) || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return sendJson(res, 400, { ok: false, error: 'Email non valida' }, cors);
    }
    if (email !== emailAdmin) {
      return sendJson(res, 403, { ok: false, error: 'Email non autorizzata per la console gestore' }, cors);
    }
    if (emailCodeStore.pending('admin:' + email)) {
      return sendJson(res, 429, { ok: false, error: 'Un codice e gia in viaggio: controlla la posta (e lo spam)' }, cors);
    }
    const codice = emailCodeStore.issue('admin:' + email);
    if (!codice) return sendJson(res, 500, { ok: false, error: 'Generazione del codice fallita' }, cors);
    const ttlMin = Math.round(emailCodeStore.ttlMs / 60000);
    if (process.env.APP_EMAIL_CODE_ECHO === '1') {
      return sendJson(res, 200, { ok: true, inviata: true, ttlMin, codiceTest: codice }, cors);
    }
    if (!emailSender) {
      return sendJson(res, 503, { ok: false, error: 'Invio email non configurato sul server' }, cors);
    }
    try {
      await emailSender({
        from: process.env.SMTP_FROM,
        to: email,
        subject: 'Codice di accesso console V6 Attend',
        text: 'Il tuo codice per la console gestore di V6 Attend e: ' + codice + '\n\nVale ' + ttlMin + ' minuti e puo essere usato una sola volta.\nSe non eri tu a richiederlo, ignora questa email.\n\nV6 Impresa'
      });
    } catch (_) {
      return sendJson(res, 503, { ok: false, error: 'Invio del codice non riuscito: riprova tra poco' }, cors);
    }
    return sendJson(res, 200, { ok: true, inviata: true, ttlMin }, cors);
  }
  if (req.method === 'POST' && percorso === '/api/v1/attend/admin/accesso/verifica') {
    if (limita(req, res, rateAccesso)) return;
    const emailAdmin = String(process.env.V6_ATTEND_ADMIN_EMAIL || '').trim().toLowerCase();
    if (!emailAdmin) return sendJson(res, 503, { ok: false, error: 'Accesso gestore non configurato (V6_ATTEND_ADMIN_EMAIL)' }, cors);
    let corpo;
    try { corpo = JSON.parse((await leggiCorpo(req, 16 * 1024)).toString('utf8') || '{}'); }
    catch (_) { return sendJson(res, 400, { ok: false, error: 'Corpo non valido' }, cors); }
    const email = String((corpo && corpo.email) || '').trim().toLowerCase();
    const codice = String((corpo && corpo.codice) || '');
    if (email !== emailAdmin || !emailCodeStore.verify('admin:' + email, codice)) {
      return sendJson(res, 401, { ok: false, error: 'Codice non valido o scaduto' }, cors);
    }
    const giorni = Math.max(1, Number(process.env.APP_TOKEN_DAYS) || 7);
    const token = auth.signToken(process.env.APP_TOKEN_SECRET || '', giorni, Date.now(), 'attend-gestore');
    audit.append('gestore', 'accesso_admin', { via: 'email' });
    return sendJson(res, 200, { ok: true, token }, cors);
  }

  if (percorso === '/api/v1/attend/admin' || percorso.startsWith('/api/v1/attend/admin/')) {
    const limitato = limita(req, res, rateAdmin);
    if (limitato) return limitato;
    const admin = autenticaAdmin(req);
    if (!admin.ok) return sendJson(res, admin.stato, { ok: false, error: admin.error }, cors);
    if (req.method === 'GET' && percorso === '/api/v1/attend/admin') {
      const piani = impostazioni.piani();
      const partner = partnerStore.list().map((r) => {
        const quota = attendSaas.controlloQuota(engine.lista(r.partnerId), r, Date.now(), piani);
        return { partnerId: r.partnerId, azienda: r.azienda, email: r.email, piano: r.piano, profilo: r.profilo, stato: r.stato, createdAt: r.createdAt, quota: { usate: quota.usate, limite: quota.limite } };
      });
      const sessioni = [];
      for (const pid of new Set(partner.map((x) => x.partnerId))) {
        for (const s of engine.lista(pid)) sessioni.push({ partnerId: pid, id: s.id, corso: s.corso, inizioAt: s.inizioAt, status: s.status });
      }
      return sendJson(res, 200, {
        ok: true,
        piani: attendSaas.pianiListino(piani),
        pianiAggiornatiIl: impostazioni.aggiornatoIl(),
        partner,
        partnerEnv: [...piattaforme.values()].map((x) => ({ id: x.id, registrata: false })),
        sessioni: sessioni.sort((a, b) => b.inizioAt - a.inizioAt)
      }, cors);
    }
    if (req.method === 'POST' && percorso === '/api/v1/attend/admin/impostazioni') {
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, 256 * 1024)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido' }, cors); }
      const r = impostazioni.aggiornaPiani(corpo.piani || corpo);
      if (!r.ok) return sendJson(res, 400, { ok: false, error: r.error }, cors);
      salvaImpostazioni({ piani: r.piani, aggiornatoAt: r.aggiornatoAt });
      audit.append('gestore', 'listino_aggiornato', null);
      return sendJson(res, 200, { ok: true, piani: attendSaas.pianiListino(r.piani), aggiornatoIl: r.aggiornatoAt }, cors);
    }
    if (req.method === 'GET' && percorso === '/api/v1/attend/admin/audit') {
      return sendJson(res, 200, { ok: true, verifica: audit.verifica(), totale: audit.totale(), voci: audit.voci(100) }, cors);
    }
    const mAdmin = /^\/api\/v1\/attend\/admin\/partner\/([A-Za-z0-9_-]+)\/(piano|revoca)$/.exec(percorso);
    if (req.method === 'POST' && mAdmin) {
      let corpo = {};
      try { corpo = JSON.parse((await leggiCorpo(req, 64 * 1024)).toString('utf8') || '{}'); }
      catch (_) { /* corpo vuoto ok per revoca */ }
      if (mAdmin[2] === 'piano') {
        const aggiornato = partnerStore.setPiano(mAdmin[1], String(corpo.piano || ''));
        if (!aggiornato) return sendJson(res, 400, { ok: false, codice: 'piano_non_valido', error: 'Piano non valido o partner sconosciuto.' }, cors);
        salvaPartner();
        audit.append('gestore', 'piano_partner', { partnerId: aggiornato.partnerId, piano: aggiornato.piano });
        return sendJson(res, 200, { ok: true, partnerId: aggiornato.partnerId, piano: aggiornato.piano }, cors);
      }
      const revocato = partnerStore.revoca(mAdmin[1]);
      if (!revocato) return sendJson(res, 404, { ok: false, codice: 'partner_non_trovato', error: 'Partner sconosciuto o gia\u2019 revocato.' }, cors);
      salvaPartner();
      audit.append('gestore', 'partner_revocato', { partnerId: revocato.partnerId });
      return sendJson(res, 200, { ok: true, partnerId: revocato.partnerId, stato: revocato.stato }, cors);
    }
    return sendJson(res, 404, { ok: false, error: 'Endpoint non trovato' }, cors);
  }

  /* Pagine dashboard (azienda e gestore) + landing di registrazione. */
  if (req.method === 'GET' && (percorso === '/dashboard-attend' || percorso === '/dashboard-attend.html')) {
    try {
      const bytes = fs.readFileSync(path.join(STATIC_DIR, 'dashboard-attend.html'));
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': bytes.length }, securityHeaders()));
      return res.end(bytes);
    } catch (_) {
      return sendJson(res, 404, { ok: false, error: 'dashboard-attend.html non trovata' }, cors);
    }
  }
  if (req.method === 'GET' && (percorso === '/attend-registrazione' || percorso === '/attend-registrazione.html')) {
    try {
      const bytes = fs.readFileSync(path.join(STATIC_DIR, 'attend-registrazione.html'));
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': bytes.length }, securityHeaders()));
      return res.end(bytes);
    } catch (_) {
      return sendJson(res, 404, { ok: false, error: 'attend-registrazione.html non trovata' }, cors);
    }
  }
  if (req.method === 'GET' && (percorso === '/admin-attend' || percorso === '/admin-attend.html')) {
    try {
      const bytes = fs.readFileSync(path.join(STATIC_DIR, 'admin-attend.html'));
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': bytes.length }, securityHeaders()));
      return res.end(bytes);
    } catch (_) {
      return sendJson(res, 404, { ok: false, error: 'admin-attend.html non trovata' }, cors);
    }
  }

  /* ---------- API piattaforme ---------- */
  if (percorso.startsWith('/api/v1/attend/sessioni')) {
    const auth = autenticaPiattaforma(req);
    if (!auth.ok) return sendJson(res, auth.stato, { ok: false, error: auth.error }, cors);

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
      const diProva = corpo.diProva === true;
      if (diProva) {
        if (proveNelMese(auth.piattaforma.id, Date.now()) >= PROVA_MAX) {
          return sendJson(res, 403, { ok: false, codice: 'prova_esaurite', error: 'Hai gia\u2019 creato ' + PROVA_MAX + ' sessioni di prova questo mese: la prossima con il reset mensile.' }, cors);
        }
        /* La prova parte subito e resta breve: il server frena le finestre troppo larghe. */
        corpo.fineAt = Math.min(Number(corpo.fineAt) || 0, Number(corpo.inizioAt) + PROVA_MINUTI_MAX * 60000);
      }
      const blocco = controlloCreazione(auth, { profiloRichiesto: 'api', diProva, verificaIdentita: corpo.verificaIdentita === true, corsistiCount: Array.isArray(corpo.corsisti) ? corpo.corsisti.length : undefined });
      if (blocco) return sendJson(res, blocco.stato, blocco.corpo, cors);
      /* Canale API: webhook esplicito nella richiesta; in mancanza vale
       * quello salvato dall'azienda in dashboard (come per l'import ICS). */
      const r = engine.creaSessione(auth.piattaforma.id, Object.assign({}, corpo, {
        diProva,
        webhookUrl: corpo.webhookUrl || auth.piattaforma.webhookUrl || ''
      }));
      if (!r.ok) return sendJson(res, r.stato, { ok: false, codice: r.codice, error: r.error }, cors);
      const s = store.get(r.sessione.id);
      inviaWebhook(s, 'sessione.creata', { checkpointCount: r.sessione.checkpointCount, corsisti: r.sessione.corsisti.length });
      const risposta = { ok: true, sessione: r.sessione, tokens: r.tokens, docenteToken: r.docenteToken || null };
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
      if (req.method === 'GET' && azione === 'registro') {
        const r = await engine.generaRegistroPdf(auth.piattaforma.id, id);
        if (!r.ok) return sendJson(res, r.stato, { ok: false, codice: r.codice, error: r.error }, cors);
        return sendPdf(res, r.bytes, r.nomeFile);
      }
      if (req.method === 'POST' && azione === 'sfida') {
        const r = engine.apriSfidaNumero(auth.piattaforma.id, id, 'piattaforma:' + auth.piattaforma.id);
        if (!r.ok) return sendJson(res, r.stato, { ok: false, codice: r.codice, error: r.error }, cors);
        audit.append(auth.piattaforma.id, 'sfida_numero_aperta', { sessioneId: id, checkpoint: r.sfida.n });
        return sendJson(res, 200, r, cors);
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
    let corpo;
    try { corpo = JSON.parse((await leggiCorpo(req, 5 * 1024 * 1024)).toString('utf8') || '{}'); }
    catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido' }, cors); }
    const pars = ingress.parseIcs(corpo.ics || '');
    if (!pars.ok) return sendJson(res, 400, { ok: false, codice: 'ics_non_valido', error: 'Nessun evento utilizzabile nell\u2019ICS', errori: pars.errori }, cors);
    const blocco = controlloCreazione(auth, { profiloRichiesto: 'meet', verificaIdentita: corpo.verificaIdentita === true });
    if (blocco) return sendJson(res, blocco.stato, blocco.corpo, cors);
    const pianoImport = impostazioni.piani()[auth.piattaforma.piano] || attendSaas.PIANI_DEFAULT.pilota;
    const create = [];
    const scarti = [...pars.errori];
    for (const ev of pars.eventi) {
      if (ev.fineAt <= Date.now()) { scarti.push({ uid: ev.uid, motivo: 'evento gia\u2019 passato' }); continue; }
      if (pianoImport.corsistiMax > 0 && ev.partecipanti.length > pianoImport.corsistiMax) {
        scarti.push({ uid: ev.uid, motivo: 'partecipanti (' + ev.partecipanti.length + ') oltre il piano ' + auth.piattaforma.piano + ' (' + pianoImport.corsistiMax + ' corsisti)' });
        continue;
      }
      /* L'ORGANIZER dell'invito e' il docente: firma il registro, non conta
       * tra i corsisti. */
      const orgEv = ev.partecipanti.find((p) => p.organizzatore);
      const corsistiEv = ev.partecipanti.filter((p) => !p.organizzatore).map((p) => ({ nome: p.nome || p.email.split('@')[0], email: p.email }));
      const r = engine.creaSessione(auth.piattaforma.id, {
        corso: corpo.corsoOverride || ev.titolo,
        inizioAt: ev.inizioAt,
        fineAt: ev.fineAt,
        tolleranzaMin: corpo.tolleranzaMin,
        checkpointCount: corpo.checkpointCount,
        sogliaPercentuale: corpo.sogliaPercentuale,
        verificaIdentita: corpo.verificaIdentita === true,
        firmeCorsisti: corpo.firmeCorsisti,
        /* Canale LMS: webhook esplicito nella richiesta; canale azienda
         * (ICS dalla dashboard): vale quello salvato dall'azienda. */
        webhookUrl: corpo.webhookUrl || auth.piattaforma.webhookUrl || '',
        docente: orgEv ? { nome: orgEv.nome || orgEv.email.split('@')[0], email: orgEv.email } : (corpo.docente || undefined),
        corsisti: corsistiEv
      });
      if (r.ok) {
        engine.registraImporto(auth.piattaforma.id, r.sessione.id, { tipo: 'ics', uid: ev.uid, fileSha256: ingress.hashFile(corpo.ics || '') });
        create.push({ uid: ev.uid, sessione: r.sessione, tokens: r.tokens, docenteToken: r.docenteToken });
        const s = store.get(r.sessione.id);
        inviaWebhook(s, 'sessione.creata', { checkpointCount: r.sessione.checkpointCount, corsisti: r.sessione.corsisti.length, import: 'ics' });
      } else {
        scarti.push({ uid: ev.uid, motivo: r.error, codice: r.codice });
      }
    }
    if (!create.length) return sendJson(res, 400, { ok: false, codice: 'nessuna_sessione_creata', error: 'Nessun evento ha prodotto una sessione', errori: scarti }, cors);
    return sendJson(res, 201, { ok: true, create, scarti }, cors);
  }

  /* ---------- Chiave VAPID pubblica per la PWA corsista ---------- */
  if (req.method === 'GET' && percorso === '/api/v1/attend/push/chiave') {
    const k = pushAttend.chiavePubblica(process.env);
    return sendJson(res, k ? 200 : 503, k ? { ok: true, publicKey: k } : { ok: false, codice: 'push_non_configurato', error: 'Notifiche push non configurate sul server' }, cors);
  }

  /* ---------- Endpoint docente (token PWA, firme del registro) ---------- */
  const mDocente = /^\/api\/v1\/attend\/docente\/([A-Za-z0-9_-]+)\/(firma|sfida)$/.exec(percorso);
  if (mDocente && req.method === 'POST') {
    let corpo;
    try { corpo = JSON.parse((await leggiCorpo(req, MAX_BODY)).toString('utf8') || '{}'); }
    catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido o corpo troppo grande' }, cors); }
    if (mDocente[2] === 'sfida') {
      const r = engine.apriSfidaDocente(mDocente[1], 'docente');
      return sendJson(res, r.ok ? 200 : r.stato, r.ok ? r : { ok: false, codice: r.codice, error: r.error }, cors);
    }
    const r = engine.firmaRegistroDocente(mDocente[1], corpo.momento);
    return sendJson(res, r.ok ? 200 : r.stato, r.ok ? r : { ok: false, codice: r.codice, error: r.error }, cors);
  }
  if (mDocente && req.method === 'GET' && mDocente[2] === 'sfida') {
    const r = engine.statoSfidaDocente(mDocente[1]);
    return sendJson(res, r.ok ? 200 : r.stato, r.ok ? r : { ok: false, codice: r.codice, error: r.error }, cors);
  }

  /* ---------- Endpoint corsista (token PWA) ---------- */
  const mCorsista = /^\/api\/v1\/attend\/corsista\/([A-Za-z0-9_-]+)(\/evidenza|\/credenziale|\/firma|\/push)?$/.exec(percorso);
  if (mCorsista) {
    const limitato = limita(req, res, rateCorsista);
    if (limitato) return limitato;
    const token = mCorsista[1];
    if (req.method === 'GET' && !mCorsista[2]) {
      const r = engine.statoCorsista(token);
      return sendJson(res, r.ok ? 200 : r.stato, r.ok ? r : { ok: false, codice: r.codice, error: r.error }, cors);
    }
    if (req.method === 'POST' && mCorsista[2] === '/evidenza') {
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, MAX_BODY)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido o corpo troppo grande' }, cors); }
      const r = engine.registraEvidenza(token, { checkpoint: corpo.checkpoint, foto: corpo.foto, frames: corpo.frames, webauthn: corpo.webauthn, numero: corpo.numero, sorgente: corpo.sorgente });
      if (r.ok && r.verifica) {
        const s = store.get(r.esito.sessioneId);
        if (s) inviaWebhook(s, 'verifica.esito', { tipo: 'evidenza', corsistaId: r.esito.corsistaId, checkpoint: r.esito.n, esito: r.esito.esito, numeroOk: r.verifica.numeroOk, motivo: r.verifica.motivo || null, latenzaMs: r.verifica.latenzaMs });
      }
      return sendJson(res, r.ok ? 200 : r.stato, r.ok ? r : { ok: false, codice: r.codice, error: r.error }, cors);
    }
    if (req.method === 'POST' && mCorsista[2] === '/credenziale') {
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, MAX_BODY)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido o corpo troppo grande' }, cors); }
      const r = engine.registraCredenziale(token, corpo);
      return sendJson(res, r.ok ? 200 : r.stato, r.ok ? r : { ok: false, codice: r.codice, error: r.error }, cors);
    }
    if (req.method === 'POST' && mCorsista[2] === '/firma') {
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, MAX_BODY)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido o corpo troppo grande' }, cors); }
      const r = engine.firmaRegistroCorsista(token, corpo.momento);
      return sendJson(res, r.ok ? 200 : r.stato, r.ok ? r : { ok: false, codice: r.codice, error: r.error }, cors);
    }
    if (req.method === 'POST' && mCorsista[2] === '/push') {
      let corpo;
      try { corpo = JSON.parse((await leggiCorpo(req, 16 * 1024)).toString('utf8') || '{}'); }
      catch (_) { return sendJson(res, 400, { ok: false, error: 'JSON non valido o corpo troppo grande' }, cors); }
      const r = engine.registraPushCorsista(token, corpo.abbonamento || corpo);
      return sendJson(res, r.ok ? 200 : r.stato, r.ok ? r : { ok: false, codice: r.codice, error: r.error }, cors);
    }
  }

  /* ---------- Webhook Stripe (firma sul corpo RAW) ----------
   * checkout.session.completed attiva il piano pagato; l'annullamento
   * dell'abbonamento riporta l'azienda sul piano pilota. */
  if (req.method === 'POST' && percorso === '/api/v1/attend/webhook/stripe') {
    const segreto = process.env.STRIPE_WEBHOOK_SECRET;
    if (!segreto) return sendJson(res, 503, { ok: false, error: 'Stripe non configurato (manca STRIPE_WEBHOOK_SECRET)' });
    const corpoRaw = (await leggiCorpo(req, MAX_BODY)).toString('utf8');
    const check = saas.verificaFirmaStripe(segreto, corpoRaw, req.headers['stripe-signature']);
    if (!check.ok) return sendJson(res, 400, { ok: false, error: 'Firma webhook non valida (' + check.reason + ')' });
    let evt;
    try { evt = JSON.parse(corpoRaw); }
    catch (_) { return sendJson(res, 400, { ok: false, error: 'Evento non leggibile' }); }
    const obj = (evt && evt.data && evt.data.object) || {};
    if (evt.type === 'checkout.session.completed') {
      const partnerId = String(obj.client_reference_id || (obj.metadata && obj.metadata.partnerId) || '');
      const piano = obj.metadata && obj.metadata.piano;
      const aggiornato = partnerId && piano ? partnerStore.setPiano(partnerId, piano) : null;
      if (aggiornato) {
        salvaPartner();
        audit.append(partnerId, 'piano_stripe', { piano: aggiornato.piano });
        logEvento('piano_aggiornato', { partnerId, piano: aggiornato.piano, via: 'stripe' });
      } else {
        logEvento('checkout_sconosciuto', null);
      }
      return sendJson(res, 200, { ok: true, ricevuto: true });
    }
    if (evt.type === 'customer.subscription.deleted') {
      const partnerId = String((obj.metadata && obj.metadata.partnerId) || '');
      if (partnerId && partnerStore.setPiano(partnerId, 'pilota')) {
        salvaPartner();
        audit.append(partnerId, 'abbonamento_annullato', { piano: 'pilota' });
        logEvento('piano_aggiornato', { partnerId, piano: 'pilota', via: 'stripe-annullamento' });
      }
      return sendJson(res, 200, { ok: true, ricevuto: true });
    }
    return sendJson(res, 200, { ok: true, ricevuto: true });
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

/* Ricarica dei dati dopo l'idratazione del mirror Supabase: i negozi Attend
 * si caricano al load del modulo, ma su Render (senza disco) il mirror
 * scarica i file DOPO e senza questa passata resterebbero nei file senza
 * mai entrare nei negozi. Tutti gli hydrate sono idempotenti. */
function ricaricaDati() {
  partnerStore.hydrate(persist.leggiJsonCifrato(PARTNER_FILE) || []);
  impostazioni.hydrate(persist.leggiJsonCifrato(IMPOSTAZIONI_FILE) || null);
  store.hydrate(persist.leggiJsonCifrato(SESSIONI_FILE) || []);
  consegne = persist.leggiJsonCifrato(CONSEGNE_FILE) || consegne;
}

/* Registro partner Attend per la console di amministrazione (senza segreti):
 * le aziende iscritte ad Attend as a service vivono in un registro separato
 * da quello di Sign; la console "Aziende registrate" unisce le due fonti. */
function partnerLista() {
  return partnerStore.list().map((p) => ({
    partnerId: p.partnerId,
    azienda: p.azienda,
    email: p.email,
    piano: p.piano,
    stato: p.stato,
    webhook: !!p.webhookUrl,
    createdAt: p.createdAt || null
  }));
}

module.exports = { server, route, engine, store, parsePiattaformeEnv, dispatchAttendWebhook, scrutaEInvia, stripeBilling, eliminaFotoSessione, sweepFotoRetention, audit, setEmailSender, emailCodeStore, partnerLista, ricaricaDati };
