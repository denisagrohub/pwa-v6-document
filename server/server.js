/* PDF Compilatore — backend di invio email via SMTP.
 * Serve i file statici della PWA e l'endpoint POST /api/send. */
'use strict';

const http = require('http');
const crypto = require('crypto');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const nodemailer = require('nodemailer');
const auth = require('./app-auth.js');
const invite = require('./app-invite.js');
const controlliPdf = require('./app-dati-pdf.js');
const cassettoPdf = require('./app-cassetto-pdf.js');
const cassettoCsvMod = require('./app-cassetto-csv.js');
const pratiche = require('./app-pratiche.js');
const login = require('./app-login.js');
const sendMod = require('./app-send.js');
const chatMod = require('./app-chat.js');
const debriefMod = require('./app-debrief.js');
const pushMod = require('./app-push.js');
const saas = require('./app-saas.js');
const depositi = require('./app-depositi.js');
/* V6 Attend (stesso servizio Render): le pagine canoniche stanno su
 * www.v6impresa.it/attend*, ma i dati (/api/v1/attend/*) e le pagine di
 * riserva passano da qui. Il modulo monta anche lo scanner periodico. */
const attendSrv = require('./server-attend.js');
const ATTEND_PAGINE = new Set([
  '/attend', '/attend.html', '/attend-landing', '/attend-landing.html',
  '/attend-registrazione', '/attend-registrazione.html',
  '/admin-attend', '/admin-attend.html',
  '/dashboard-attend', '/dashboard-attend.html'
]);
const tsa = require('./app-tsa.js');
const certificatoPagina = require('./certificato-pagina.js');
const pdfpool = require('./app-pdfpool.js');
const VERSIONE_SERVIZIO = require('./package.json').version;
const devlog = require('./app-devlog.js').install();
const persist = require('./store-persist.js');
const persistenzaAvvio = require('./app-persistence.js');
function persistiCritico(nome, operazione) {
  if (!operazione()) throw new Error('Salvataggio non riuscito: ' + nome);
}
const mirror = require('./store-mirror.js');
const backupMod = require('./store-backup.js');
const driveBackup = require('./app-drive-backup.js');

const PORT = process.env.PORT || 8787;
const STATIC_DIR = path.join(__dirname, '..');
const MAX_BODY = 25 * 1024 * 1024;

/* CORS: la PWA e' servita anche da www.v6impresa.it/app (Vercel) mentre
 * l'API di invio resta qui (Render): da quella origine le chiamate sono
 * cross-origin e senza questi header il browser le blocca. Configurabile
 * con CORS_ORIGINS (lista separata da virgole); default: dominio del sito. */
const CORS_ORIGINS = (process.env.CORS_ORIGINS || 'https://www.v6impresa.it,https://v6impresa.it')
  .split(',').map((s) => s.trim()).filter(Boolean);

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin || !CORS_ORIGINS.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400'
  };
}

const SMTP_HOST = process.env.SMTP_HOST;
const SMTP_PORT = Number(process.env.SMTP_PORT || 587);
const SMTP_SECURE = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : SMTP_PORT === 465;
const SMTP_USER = process.env.SMTP_USER;
const SMTP_PASS = process.env.SMTP_PASS;
const SMTP_FROM = process.env.SMTP_FROM || SMTP_USER;
/* Brevo API HTTPS (porta 443): i servizi free di Render bloccano le porte SMTP
 * 25/465/587 in uscita dal 26/9/2025, quindi l'invio via SMTP non puo' partire. */
const BREVO_API_KEY = process.env.BREVO_API_KEY;
const BREVO_API_URL = process.env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email';

if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) {
  console.error('Configurazione SMTP mancante: imposta SMTP_HOST, SMTP_USER, SMTP_PASS (vedi .env.example).');
}

/* Fase 3 — verifica server-side del lucchetto:
 * APP_ACCESS_CODE (o APP_ACCESS_CODE_HASH, preferito) + APP_TOKEN_SECRET.
 * Se mancano, /api/app/login risponde 503 e il client ricade sul controllo locale. */
const APP_TOKEN_SECRET = process.env.APP_TOKEN_SECRET;
const APP_TOKEN_DAYS = Number(process.env.APP_TOKEN_DAYS || auth.TOKEN_DAYS_DEFAULT);
/* Epoch di sessione: incrementandolo si invalidano TUTTI i token emessi prima
 * ("esci da tutti i dispositivi"). Persistito: sopravvive al riavvio. */
const SESSION_EPOCH_FILE = 'v6-sign-session-epoch.json';
let sessionEpoch = Number(persist.leggiJson(SESSION_EPOCH_FILE) && persist.leggiJson(SESSION_EPOCH_FILE).ep) || 0;
function sessioneValida(access) {
  if (!access || !access.ok) return false;
  /* I token senza ep (emessi prima della funzione) valgono 0: dopo la prima
   * revoca anche quelli smettono di valere, nessuna eccezione. */
  return (access.ep || 0) === sessionEpoch;
}
function revocaTutteLeSessioni() {
  sessionEpoch += 1;
  persist.salvaJsonAtomico(SESSION_EPOCH_FILE, { ep: sessionEpoch, quando: Date.now() });
  return sessionEpoch;
}

/* Audit amministrativo (P2): append-only con hash-chain, ogni voce incatena
 * l'hash della precedente. Voci: accessi, revoca sessioni, chiavi API, piani,
 * registrazione aziende, impostazioni di sistema, revisioni spinte. */
const AUDIT_FILE = 'v6-sign-audit.json';
const audit = require('./app-audit.js').createAudit({
  load: persist.leggiJson(AUDIT_FILE),
  save: (voci) => persist.salvaJsonAtomico(AUDIT_FILE, voci)
});

/* 2FA self-service per utente/azienda: ogni account attiva il suo authenticator
 * (QR code) dal proprio pannello. Il segreto e' per-account (non il
 * TOTP_SECRET globale dell'operatore) e resta cifrato a riposo. 'in_attesa'
 * finche' l'utente non conferma un codice valido: un QR fotografato da altri
 * non basta ad attivare la 2FA. */
const TOTP_UTENTI_FILE = 'v6-sign-totp.json';
let totpUtenti = persist.leggiJsonCifrato(TOTP_UTENTI_FILE, null);
if (!totpUtenti || typeof totpUtenti !== 'object') totpUtenti = {};
function salvaTotpUtenti() {
  persist.salvaJsonCifrato(TOTP_UTENTI_FILE, totpUtenti);
}
function totpUtente(email) {
  const k = String(email || '').trim().toLowerCase();
  const rec = k ? totpUtenti[k] : null;
  if (!rec || !rec.segreto) return null;
  return { email: k, segreto: String(rec.segreto), stato: rec.stato === 'attivo' ? 'attivo' : 'in_attesa', attivatoIl: rec.attivatoIl || null };
}

/* Fase 2 — verifica dell'identita' (SPID/CIE) via proxy OIDC.
 * Con il connettore configurato l'health mostra "identity": true e l'admin puo'
 * richiedere la verifica sui singoli inviti (requireIdentity).
 * Connettore e TSA sono configurabili ANCHE dal pannello del gestore: i valori
 * salvati lì (cifrati nella directory dati) idratano le env PRIMA che queste
 * costanti le leggano, e il POST del pannello aggiorna le env a runtime (senza
 * redeploy). Le env di Render vincono quando presenti: sono il canale primario,
 * il pannello e' l'override comodo per i campi scomodi (CA PEM) e rapidi. */
const CONNETTORE_FILE = 'v6-sign-connettore.json';
const CONNETTORE_ENV_KEYS = [
  'SPID_OIDC_CLIENT_ID', 'SPID_OIDC_CLIENT_SECRET', 'SPID_OIDC_REDIRECT_URI',
  'SPID_OIDC_ISSUER', 'SPID_OIDC_JWKS_URI', 'SPID_ACR_VALUES', 'SPID_SCHEMA',
  'V6_TSA_URL', 'V6_TSA_CA_PEM', 'V6_TSA_QUALIFICATA'
];
const CONNETTORE_ENV_BOOT = new Set(CONNETTORE_ENV_KEYS.filter((k) => String(process.env[k] || '').trim()));
function idrataConnettoreDaImpostazioni() {
  let salvato;
  try { salvato = persist.leggiJsonCifrato(CONNETTORE_FILE, null); } catch (_) { return; }
  if (!salvato || typeof salvato !== 'object' || Array.isArray(salvato)) return;
  for (const k of CONNETTORE_ENV_KEYS) {
    if (process.env[k] === undefined && typeof salvato[k] === 'string') process.env[k] = salvato[k];
  }
}
idrataConnettoreDaImpostazioni();

let SPID_OIDC_CLIENT_ID = process.env.SPID_OIDC_CLIENT_ID;
let SPID_OIDC_CLIENT_SECRET = process.env.SPID_OIDC_CLIENT_SECRET;
let SPID_OIDC_REDIRECT_URI = process.env.SPID_OIDC_REDIRECT_URI;
let SPID_OIDC_ISSUER = (process.env.SPID_OIDC_ISSUER || '').replace(/\/+$/, '');
let SPID_OIDC_JWKS_URI = process.env.SPID_OIDC_JWKS_URI || (SPID_OIDC_ISSUER ? SPID_OIDC_ISSUER + '/jwks' : '');
let IDENTITY_CONFIGURED = !!(SPID_OIDC_CLIENT_ID && SPID_OIDC_CLIENT_SECRET && SPID_OIDC_REDIRECT_URI);
/* acr_values e schema dell'attestazione: CIE Id (Ministero dell'Interno) non
 * usa gli acr SPID — SPID_ACR_VALUES='' li toglie, SPID_SCHEMA='CIE' incisa
 * "identita: CIE livello 2" nel certificato. */
let SPID_ACR_VALUES = process.env.SPID_ACR_VALUES !== undefined ? process.env.SPID_ACR_VALUES : 'https://www.spid.gov.it/acr/spid-l2';
let SPID_SCHEMA = invite.IDENTITY_SCHEMAS.includes(String(process.env.SPID_SCHEMA || '').trim()) ? String(process.env.SPID_SCHEMA).trim() : 'SPID';
function ricaricaConnettore() {
  SPID_OIDC_CLIENT_ID = process.env.SPID_OIDC_CLIENT_ID;
  SPID_OIDC_CLIENT_SECRET = process.env.SPID_OIDC_CLIENT_SECRET;
  SPID_OIDC_REDIRECT_URI = process.env.SPID_OIDC_REDIRECT_URI;
  SPID_OIDC_ISSUER = (process.env.SPID_OIDC_ISSUER || '').replace(/\/+$/, '');
  SPID_OIDC_JWKS_URI = process.env.SPID_OIDC_JWKS_URI || (SPID_OIDC_ISSUER ? SPID_OIDC_ISSUER + '/jwks' : '');
  IDENTITY_CONFIGURED = !!(SPID_OIDC_CLIENT_ID && SPID_OIDC_CLIENT_SECRET && SPID_OIDC_REDIRECT_URI);
  SPID_ACR_VALUES = process.env.SPID_ACR_VALUES !== undefined ? process.env.SPID_ACR_VALUES : 'https://www.spid.gov.it/acr/spid-l2';
  SPID_SCHEMA = invite.IDENTITY_SCHEMAS.includes(String(process.env.SPID_SCHEMA || '').trim()) ? String(process.env.SPID_SCHEMA).trim() : 'SPID';
}

/* Fase 4 — metodi di accesso alternativi al codice statico:
 *  - TOTP: TOTP_SECRET (base32 o URI otpauth://, generato con
 *    node scripts/generate-totp.js). Se manca, il metodo authenticator
 *    risponde 503 e il client nasconde il pulsante;
 *  - codice email: APP_LOGIN_EMAIL e' l'indirizzo admin autorizzato; il
 *    codice a 6 cifre vale APP_LOGIN_CODE_TTL_MIN minuti (default 10) ed e'
 *    monouso: la persistenza dell'accesso nel mese sta nel token firmato
 *    (APP_TOKEN_DAYS), NON nel codice. */
const TOTP_SECRET = process.env.TOTP_SECRET;
const APP_LOGIN_EMAIL = process.env.APP_LOGIN_EMAIL;
const APP_LOGIN_CODE_TTL_MIN = Number(process.env.APP_LOGIN_CODE_TTL_MIN || 10);
const totpVerifier = login.createTotpVerifier(TOTP_SECRET);
const emailCodeStore = login.createEmailCodeStore({
  ttlMs: (APP_LOGIN_CODE_TTL_MIN > 0 && APP_LOGIN_CODE_TTL_MIN <= 60 ? APP_LOGIN_CODE_TTL_MIN : 10) * 60000
});
const SMTP_READY = !!(SMTP_HOST && SMTP_USER && SMTP_PASS);
const EMAIL_READY = SMTP_READY || !!BREVO_API_KEY;

/* Anti abuso dell'invio dei codici email: finestra scorrevole per IP,
 * come il login (Render free a singola istanza: in memoria basta). */
const CODE_SEND_WINDOW_MS = 30 * 60 * 1000;
const CODE_SEND_MAX = 5;
const codeSendFailures = new Map();

function codeSendBlocked(ip) {
  const rec = codeSendFailures.get(ip);
  if (!rec) return false;
  if (Date.now() > rec.resetAt) { codeSendFailures.delete(ip); return false; }
  return rec.count >= CODE_SEND_MAX;
}

function recordCodeSend(ip) {
  const rec = codeSendFailures.get(ip);
  if (!rec || Date.now() > rec.resetAt) {
    codeSendFailures.set(ip, { count: 1, resetAt: Date.now() + CODE_SEND_WINDOW_MS });
  } else {
    rec.count += 1;
  }
}

/* Anti brute-force: finestra scorrevole in memoria per IP (sufficiente su Render free
 * a singola istanza; in Fase 3+ si puo' spostare su Redis se si scala). */
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const loginFailures = new Map();

function loginBlocked(ip) {
  const rec = loginFailures.get(ip);
  if (!rec) return false;
  if (Date.now() > rec.resetAt) { loginFailures.delete(ip); return false; }
  return rec.count >= LOGIN_MAX_FAILURES;
}

function recordLoginFailure(ip) {
  const rec = loginFailures.get(ip);
  if (!rec || Date.now() > rec.resetAt) {
    loginFailures.set(ip, { count: 1, resetAt: Date.now() + LOGIN_WINDOW_MS });
  } else {
    rec.count += 1;
  }
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  return (fwd ? String(fwd).split(',')[0].trim() : '') || req.socket.remoteAddress || '?';
}

async function handleAppLogin(req, res) {
  if (!auth.appConfigured(process.env)) {
    return sendJson(res, 503, { ok: false, error: 'Verifica del codice non configurata sul server' });
  }
  const ip = clientIp(req);
  if (loginBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi tentativi, riprova piu\u2019 tardi' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const method = payload && typeof payload.method === 'string' ? payload.method : 'code';
  /* Fase 4: il fattore dipende dal metodo scelto. 'code' resta il metodo
   * storico (e il fallback quando TOTP/email non sono configurati); 'totp'
   * verifica il codice dell'app authenticator; 'email' il codice monouso
   * inviato all'email dichiarata: se e' quella dell'admin V6 entra
   * l'operatore, se e' quella di un'azienda registrata entra l'azienda
   * tenant (token con sub). Un fallimento conta uguale per tutti
   * (anti brute-force per IP condiviso). */
  let emailTarget = null;
  if (method === 'totp') {
    if (!totpVerifier) {
      return sendJson(res, 503, { ok: false, error: 'Metodo authenticator non configurato sul server' });
    }
    const v = totpVerifier.verify(payload && payload.code);
    if (!v.ok) {
      recordLoginFailure(ip);
      return sendJson(res, 401, { ok: false, error: 'Codice authenticator non valido' });
    }
  } else if (method === 'email') {
    if (!APP_LOGIN_EMAIL) {
      return sendJson(res, 503, { ok: false, error: 'Metodo email non configurato sul server' });
    }
    const dichiarata = login.normalizeEmail(payload && payload.email);
    if (login.emailMatches(APP_LOGIN_EMAIL, dichiarata)) {
      emailTarget = APP_LOGIN_EMAIL;
    } else if (emailRegistrata(dichiarata)) {
      emailTarget = dichiarata;
    }
    if (!emailTarget) {
      recordLoginFailure(ip);
      return sendJson(res, 403, { ok: false, error: 'Email non autorizzata' });
    }
    /* Il secondo fattore va verificato PRIMA di consumare il codice email
     * (monouso): se manca il codice authenticator, il codice email resta
     * valido per il tentativo successivo con entrambi i fattori. */
    const previsto = !login.emailMatches(APP_LOGIN_EMAIL, emailTarget) ? emailTarget : null;
    if (previsto) {
      const recTotp = totpUtente(previsto);
      if (recTotp && recTotp.stato === 'attivo') {
        const vTotp = login.createTotpVerifier(recTotp.segreto).verify(payload && payload.totp);
        if (!vTotp.ok) {
          recordLoginFailure(ip);
          return sendJson(res, 401, { ok: false, error: "Inserisci anche il codice dell'app authenticator", totpRichiesto: true });
        }
      }
    }
    if (!emailCodeStore.verify(emailTarget, payload && payload.code)) {
      recordLoginFailure(ip);
      return sendJson(res, 401, { ok: false, error: 'Codice email non valido o scaduto' });
    }
  } else {
    if (!auth.verifyAccessCode(payload && payload.code, process.env)) {
      recordLoginFailure(ip);
      return sendJson(res, 401, { ok: false, error: 'Codice non valido' });
    }
  }
  loginFailures.delete(ip);
  const soggetto = emailTarget && !login.emailMatches(APP_LOGIN_EMAIL, emailTarget) ? emailTarget : null;
  const token = auth.signToken(APP_TOKEN_SECRET, APP_TOKEN_DAYS, undefined, soggetto, sessionEpoch);
  console.log(`Accesso app concessa da ${ip} (metodo ${method}${soggetto ? ', azienda ' + soggetto : ''})`);
  audit.append(soggetto || 'operatore', 'accesso', { metodo: method, ip });
  return sendJson(res, 200, {
    ok: true,
    token,
    expiresInDays: APP_TOKEN_DAYS,
    ruolo: soggetto ? 'azienda' : 'operatore',
    email: soggetto || (APP_LOGIN_EMAIL ? String(APP_LOGIN_EMAIL).trim().toLowerCase() : null)
  });
}

/* Fase 4: richiesta del codice di accesso via email. Va all'indirizzo admin
 * (operatore V6) o all'email di un'azienda registrata (accesso tenant);
 * il codice non compare mai nella risposta, parte solo via SMTP; l'invio e'
 * rate-limitato per IP e il precedente codice attivo viene sostituito.
 * Solo per i test e2e (APP_EMAIL_CODE_ECHO=1, senza SMTP) il codice torna
 * nella risposta: e' un hook esplicito del server di test. */
async function handleLoginEmailRequest(req, res) {
  if (!APP_LOGIN_EMAIL) {
    return sendJson(res, 503, { ok: false, error: 'Codice email non configurato sul server' });
  }
  const ecoTest = process.env.APP_EMAIL_CODE_ECHO === '1';
  if (!EMAIL_READY && !ecoTest) {
    return sendJson(res, 503, { ok: false, error: 'Codice email non configurato sul server' });
  }
  const ip = clientIp(req);
  if (codeSendBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppe richieste, riprova piu\u2019 tardi' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const email = login.normalizeEmail(payload && payload.email);
  if (!login.validEmail(email)) {
    return sendJson(res, 400, { ok: false, error: 'Email non valida' });
  }
  const emailTarget = login.emailMatches(APP_LOGIN_EMAIL, email) ? APP_LOGIN_EMAIL
    : (emailRegistrata(email) ? email : null);
  if (!emailTarget) {
    recordCodeSend(ip);
    return sendJson(res, 403, { ok: false, error: 'Email non autorizzata' });
  }
  const code = emailCodeStore.issue(emailTarget);
  if (!code) {
    return sendJson(res, 500, { ok: false, error: 'Generazione del codice fallita' });
  }
  const ttlMin = Math.round(emailCodeStore.ttlMs / 60000);
  if (!ecoTest) {
    try {
      await sendEmail({
        from: SMTP_FROM,
        to: emailTarget,
        subject: 'Codice di accesso V6',
        text: 'Il tuo codice di accesso e\u2019: ' + code + '\n\n' +
          'Vale ' + ttlMin + ' minuti e puo\u2019 essere usato una sola volta.\n' +
          'Se non hai richiesto questo codice, ignora questa email.\n'
      });
    } catch (err) {
      console.error('Invio codice accesso fallito:', err.message);
      return sendJson(res, 502, { ok: false, error: 'Invio SMTP fallito: ' + err.message });
    }
  }
  recordCodeSend(ip);
  console.log(`Codice di accesso inviato a ${emailTarget} (richiesta da ${ip})`);
  return sendJson(res, 200, Object.assign({ ok: true, expiresInMinutes: ttlMin }, ecoTest ? { code } : {}));
}

function bearerToken(req) {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  return m ? m[1].trim() : '';
}

function inviteFileName(jti) {
  return 'v6-invite-' + String(jti).replace(/[^a-zA-Z0-9_-]/g, '') + '.pdf';
}

/* Byte del PDF di un invito: prima la RAM (Map jti -> bytes), poi la copia
 * su disco (store-persist, con fallback sul vecchio /tmp) scritta alla
 * creazione: sale se la RAM e' stata azzerata dal riavvio. */
function inviteDocumentBytes(jti) {
  const rec = inviteStore.get(jti);
  if (rec) return rec.bytes;
  return persist.leggiBufferCifratoSync(inviteFileName(jti), path.join(os.tmpdir(), 'v6-invite-' + String(jti).replace(/[^a-zA-Z0-9_-]/g, '') + '.pdf'), invite.PDF_MAX_BYTES);
}

async function handleAppInvite(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  const access = auth.verifyToken(bearerToken(req), APP_TOKEN_SECRET);
  if (!access.ok) {
    return sendJson(res, 401, { ok: false, error: 'Autorizzazione richiesta (token di accesso)' });
  }
  if (!EMAIL_READY) {
    return sendJson(res, 503, { ok: false, error: 'Invio email non configurato sul server' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const v = invite.validateInviteInput(payload);
  if (!v.ok) return sendJson(res, 400, { ok: false, error: v.error });
  if (v.requireIdentity && !IDENTITY_CONFIGURED) {
    return sendJson(res, 400, { ok: false, error: 'Verifica dell\u2019identit\u00e0 (SPID/CIE) non attiva sul server' });
  }
  const pdfName = payload.pdfName.trim();
  const mailMittente = soggettoEmail(req) || '';
  const conCampioni = payload.campioni === true && mailMittente && Object.keys(campioniDi(mailMittente)).length > 0;
  const minted = invite.mintInviteToken({
    secret: APP_TOKEN_SECRET,
    doc: payload.pdfSha256.toLowerCase(),
    name: pdfName,
    to: payload.email,
    fields: payload.fields,
    days: v.days,
    camp: conCampioni ? true : undefined,
    from: conCampioni ? mailMittente : undefined,
    requireIdentity: v.requireIdentity,
    neg: !v.negoziazione ? false : undefined,
    seq: v.seq,
    signers: v.signers
  });
  inviteStore.save(minted.jti, v.bytes, minted.exp);
  /* Base per l'assemblaggio del documento finale (Fase B): il PDF inviato e'
   * lo stesso per tutti gli inviti dello stesso documento (stesso sha256). */
  signedStore.putBase(payload.pdfSha256.toLowerCase(), v.bytes, minted.exp, { name: pdfName, totale: v.signers, codice: String((payload && payload.codice) || '').trim().slice(0, 80) });
  salvaDocFirmato(payload.pdfSha256.toLowerCase());
  persist.salvaBufferAtomicoCifrato(inviteFileName(minted.jti), v.bytes);
  const mailOptions = {
    from: SMTP_FROM,
    to: payload.email,
    subject: 'Invito alla firma — ' + pdfName,
    text: invite.inviteEmailText({ name: pdfName, token: minted.token, exp: minted.exp, note: payload.note, company: payload.company, dash: !!emailRegistrata(payload.email) }),
    html: invite.inviteEmailHtml({ name: pdfName, token: minted.token, exp: minted.exp, note: payload.note, company: payload.company, dash: !!emailRegistrata(payload.email) })
  };
  const destinatariaRegistrata = !!emailRegistrata(payload.email);
  if (destinatariaRegistrata) {
    invitiArrivo.save(payload.email, { jti: minted.jti, token: minted.token, nome: pdfName, mittente: mailMittente, exp: minted.exp, seq: v.seq, totale: v.signers });
  }
  try {
    const info = await sendEmail(mailOptions);
    console.log(`Invito alla firma inviato a ${payload.email}${destinatariaRegistrata ? ' (azienda registrata: via dashboard)' : ''}: ${info.messageId} (${pdfName})`);
  } catch (err) {
    console.error('Invito: invio email fallito:', err.message);
    if (destinatariaRegistrata) invitiArrivo.rimuovi(minted.jti);
    return sendJson(res, 502, { ok: false, error: 'Invio email fallito: ' + err.message });
  }
  return sendJson(res, 200, { ok: true, expiresAt: minted.exp });
}

/* Documenti del tavolo: l'agente compila e invia alla firma un PDF della
 * libreria direttamente dalla chat. Due modalita':
 *  - 'tutto_io': l'agente compila tutti i campi, la controparte firma per
 *    prima (seq 1) e la firma finale torna all'agente (seq 2, gate d'ordine);
 *  - 'per_parti': ogni parte compila i propri campi e firma la propria
 *    parte: i campi sono assegnati campo per campo dal client.
 * Autenticazione col token Matrix (non serve il lucchetto della gestione):
 * la verifica dell'utente e' quella di tutte le API chat. Il documento e'
 * lo stesso per i due inviti (stesso sha256): il certificato multi-firmatario
 * li collega e il gate d'ordine usa lo stesso archivio dei firmati. */
const documentiLimiter = sendMod.createSendLimiter();
async function handleChatDocumentiInvia(req, res) {
  const ip = clientIp(req);
  if (documentiLimiter.blocked(ip)) {
    return sendJson(res, 429, { ok: false, error: "Troppe richieste: riprova piu' tardi." });
  }
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  if (!EMAIL_READY) {
    return sendJson(res, 503, { ok: false, error: 'Invio email non configurato sul server' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  documentiLimiter.record(ip);
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const registro = (await chatMod.leggiRegistro(process.env)) || new Map();
  const miaEmail = (registro.get(chk.utente) && registro.get(chk.utente).email) || '';
  if (!miaEmail) {
    return sendJson(res, 400, { ok: false, error: 'Non hai un indirizzo email nel registro: serve per ricevere il tuo invito alla firma finale (Organizzazione > la tua scheda).' });
  }
  const modalita = payload && payload.modalita === 'per_parti' ? 'per_parti' : 'tutto_io';
  const nomi = (v) => (Array.isArray(v) ? v
    .filter((x) => typeof x === 'string' && x.trim())
    .map((x) => x.trim().slice(0, 120))
    .slice(0, 60) : []);
  /* Parti: elenco ORDINATO dei firmatari (parti[0] firma per primo, l'ultima
   * chiude). Forma generale 'parti'; per compatibilita' col client a due
   * parti resta il vecchio campiMiei/campiLoro (agente ultimo firmatario). */
  let parti = [];
  if (Array.isArray(payload && payload.parti) && payload.parti.length) {
    if (payload.parti.length > invite.SEQ_MAX) {
      return sendJson(res, 400, { ok: false, error: 'Troppe parti: massimo ' + invite.SEQ_MAX + ' firmatari' });
    }
    for (const p of payload.parti) {
      const io = !!(p && (p.io === true || String((p && p.email) || '').trim().toLowerCase() === 'io'));
      if (io && !miaEmail) {
        return sendJson(res, 400, { ok: false, error: 'Non hai un indirizzo email nel registro: serve per ricevere il tuo invito alla firma (Organizzazione > la tua scheda).' });
      }
      parti.push({
        email: io ? String(miaEmail).trim().toLowerCase() : String((p && p.email) || '').trim().toLowerCase(),
        campi: nomi(p && p.campi),
        firme: invite.normalizzaFirme(p && p.firme)
      });
    }
  } else {
    if (!miaEmail) {
      return sendJson(res, 400, { ok: false, error: 'Non hai un indirizzo email nel registro: serve per ricevere il tuo invito alla firma finale (Organizzazione > la tua scheda).' });
    }
    parti = [
      { email: String((payload && payload.emailControparte) || '').trim().toLowerCase(), campi: nomi(payload && payload.campiLoro), firme: [] },
      { email: String(miaEmail).trim().toLowerCase(), campi: nomi(payload && payload.campiMiei), firme: [] }
    ];
  }
  if (parti.length < 2) {
    return sendJson(res, 400, { ok: false, error: 'Servono almeno due parti alla firma' });
  }
  for (const p of parti) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) {
      return sendJson(res, 400, { ok: false, error: 'Email non valida tra le parti: ' + (p.email || '(vuota)') });
    }
    if (!p.campi.length && !p.firme.length) {
      return sendJson(res, 400, { ok: false, error: 'La parte ' + p.email + ' non ha campi assegnati (compilazione, firma o aree firma)' });
    }
  }
  const viste = new Set(parti.map((p) => p.email));
  if (viste.size !== parti.length) {
    return sendJson(res, 400, { ok: false, error: 'Email doppie tra le parti: ogni parte deve avere la sua email' });
  }
  let bytes;
  try {
    bytes = invite.decodePdfBase64(String((payload && payload.pdfBase64) || ''));
  } catch (_) {
    bytes = Buffer.alloc(0);
  }
  if (!bytes || !bytes.length) {
    return sendJson(res, 400, { ok: false, error: 'PDF mancante o non valido' });
  }
  const esito = await inviaDocumentoPerParti({ bytes, nome: payload && payload.nome, giorni: payload && payload.giorni, nota: payload && payload.nota, codice: payload && payload.codice, parti });
  if (!esito.ok) return sendJson(res, esito.stato, { ok: false, error: esito.error });
  /* S3: l'invio alla firma resta tracciato. */
  chatMod.scriviAudit(process.env, 'documenti', chk.utente, 'Documento inviato alla firma: ' + esito.nome + ' per ' + esito.totale + ' parti (' + parti.map((p) => p.email).join(', ') + ') (' + modalita + ')').catch(() => null);
  return sendJson(res, 200, esito);
}

/* Cuore condiviso dell'invio a piu' parti (chat del tavolo e dashboard
 * aziendale): un invito per parte in ordine di firma, email con avviso di
 * sequenza, archivio firmati collegato per il gate d'ordine. Parti[0] apre,
 * l'ultima chiude; con una sola parte e' il classico invito singolo.
 * Con campioni+mittente il token porta l'opt-in dei campioni firma
 * dell'azienda: chi riceve l'invito puo' applicarli con un clic. */
async function inviaDocumentoPerParti({ bytes, nome: nomeRichiesto, giorni: giorniRichiesti, nota, codice, parti, revisione, campioni, mittente }) {
  const nome = invite.safePdfFilename(String(nomeRichiesto || 'documento.pdf'));
  const giorni = Math.min(Math.max(Number(giorniRichiesti) || invite.INVITE_DAYS_DEFAULT, invite.INVITE_DAYS_MIN), invite.INVITE_DAYS_MAX);
  const notaSicura = String(nota || '').slice(0, invite.NOTE_MAX);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const mailMittente = String(mittente || '').trim().toLowerCase();
  /* Verifica d'identita' (SPID/CIE) richiesta per singola parte: il token
   * porta idauth e il firmatario deve autenticarsi prima di vedere il
   * documento. Il requisito esiste solo col connettore OIDC configurato:
   * senza, l'invio rifiuta con un messaggio chiaro invece di emettere
   * inviti che poi si bloccano alla porta d'identita'. */
  const identitaRichieste = parti.filter((p) => p && p.identita === true).length;
  if (identitaRichieste > 0 && !IDENTITY_CONFIGURED) {
    return { ok: false, stato: 400, error: 'Verifica dell\u2019identit\u00e0 (SPID/CIE) non attiva sul server: invia senza il requisito o configura il connettore' };
  }
  const base = { secret: APP_TOKEN_SECRET, doc: sha, name: nome, days: giorni, camp: campioni ? true : undefined, from: mailMittente || undefined };
  const totale = parti.length;
  const inviti = parti.map((p, i) => {
    const seq = i + 1;
    const minted = invite.mintInviteToken(Object.assign({}, base, {
      to: p.email,
      fields: p.campi,
      firme: p.firme,
      requireIdentity: p.identita === true,
      seq: seq > 1 ? seq : undefined,
      signers: totale
    }));
    let avviso = '';
    if (totale > 1) {
      avviso = seq === 1
        ? 'Sei il firmatario 1 di ' + totale + ': firmi per prima, le altre parti firmano dopo di te.'
        : 'Sei il firmatario ' + seq + ' di ' + totale + ': puoi firmare solo DOPO che le parti precedenti hanno firmato.';
    }
    return {
      email: p.email,
      seq,
      jti: minted.jti,
      exp: minted.exp,
      token: minted.token,
      note: (avviso ? avviso + ' ' : '') + notaSicura,
      subject: (seq === 1 ? 'Invito alla firma' : 'La tua firma (firmatario ' + seq + ' di ' + totale + ')') + ' \u2014 ' + nome
    };
  });
  for (const inv of inviti) {
    inviteStore.save(inv.jti, bytes, inv.exp);
    try {
      persist.salvaBufferAtomicoCifrato(inviteFileName(inv.jti), bytes);
    } catch (_) { /* best-effort: resta la RAM */ }
  }
  signedStore.putBase(sha, bytes, Math.max.apply(null, inviti.map((inv) => inv.exp)), { name: nome, totale, revisione, codice: String(codice || '').trim().slice(0, 80) });
  for (const inv of inviti) {
    /* Il destinatario e' un'azienda registrata V6: l'email la porta alla
     * DASHBOARD (accesso con codice email), dove il documento compare in
     * "Documenti da firmare" e puo' firmare con i suoi campioni salvati.
     * Gli ospiti restano sul link diretto alla pagina firma. */
    const destinatariaRegistrata = !!emailRegistrata(inv.email);
    if (destinatariaRegistrata) {
      invitiArrivo.save(inv.email, { jti: inv.jti, token: inv.token, nome, mittente: mailMittente, exp: inv.exp, seq: inv.seq, totale });
    }
    try {
      const info = await sendEmail({
        from: SMTP_FROM,
        to: inv.email,
        subject: inv.subject,
        text: invite.inviteEmailText({ name: nome, token: inv.token, exp: inv.exp, note: inv.note, company: '', dash: destinatariaRegistrata }),
        html: invite.inviteEmailHtml({ name: nome, token: inv.token, exp: inv.exp, note: inv.note, company: '', dash: destinatariaRegistrata })
      });
      console.log('Documento a parti: invito inviato a ' + inv.email + (destinatariaRegistrata ? ' (azienda registrata: via dashboard)' : '') + ': ' + info.messageId + ' (' + nome + ', seq ' + inv.seq + '/' + totale + ')');
    } catch (err) {
      console.error('Documento a parti: invio email fallito:', err.message);
      if (destinatariaRegistrata) invitiArrivo.rimuovi(inv.jti);
      return { ok: false, stato: 502, error: 'Invio email fallito: ' + err.message };
    }
  }
  return {
    ok: true,
    nome,
    totale,
    sha,
    giorni,
    scadenza: Math.max.apply(null, inviti.map((inv) => inv.exp)),
    link: inviti.map((inv) => ({ email: inv.email, seq: inv.seq, link: emailRegistrata(inv.email) ? invite.dashLink(inv.token) : invite.inviteLink(inv.token) }))
  };
}

/* Esito condiviso dei controlli del token invito per verify/document/consume. */
/* ---------- Gestione V6 Sign (accesso azienda col lucchetto) ----------
 * Libreria dei modelli PDF dell'azienda e archivio dei documenti firmati.
 * Tutto dietro lo stesso token di accesso della PWA (Bearer dal lucchetto). */

function accessOk(req, res) {
  if (!APP_TOKEN_SECRET) {
    sendJson(res, 503, { ok: false, error: 'Gestione V6 Sign non configurata sul server (manca APP_TOKEN_SECRET)' });
    return false;
  }
  const access = auth.verifyToken(bearerToken(req), APP_TOKEN_SECRET);
  if (!sessioneValida(access)) {
    sendJson(res, 401, { ok: false, error: 'Sessione revocata: effettua di nuovo l\u2019accesso' });
    return false;
  }
  return true;
}

/* Revoca di TUTTE le sessioni: incrementa l'epoch, ogni token emesso prima
 * (operatore e aziende) smette di valere subito. Azione di emergenza
 * dell'operatore V6 (es. sospetto furono di un dispositivo). */
async function handleRevocaSessioni(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const ep = revocaTutteLeSessioni();
  console.log('Sicurezza: tutte le sessioni revocate (epoch ' + ep + ')');
  audit.append('operatore', 'revoca-sessioni', { epoch: ep });
  return sendJson(res, 200, { ok: true, epoch: ep });
}

/* Audit log: sola lettura (append-only per design). L'integrita' della catena
 * e' verificabile in ogni momento; una voce manomessa rompe la catena da li'. */
async function handleAuditLista(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const n = Number(new URL(req.url, 'http://x').searchParams.get('n')) || 50;
  return sendJson(res, 200, { ok: true, totale: audit.totale(), voci: audit.voci(n) });
}

async function handleAuditVerifica(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  return sendJson(res, 200, { ok: true, integrita: audit.verifica() });
}

/* Pagina Sviluppatore: il terminale del server (log circolare + stato del
 * processo), sola lettura e solo per l'amministrazione V6. */
async function handleSviluppatore(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const q = new URL(req.url, 'http://x').searchParams;
  const n = Number(q.get('n')) || 200;
  const soloErrori = q.get('errori') === '1';
  return sendJson(res, 200, { ok: true, stato: devlog.stato(), log: devlog.ultime(n, soloErrori) });
}

/* 2FA self-service: attivazione con QR (segreto mostrato una volta), conferma
 * con un codice reale, disattivazione che esige il codice corrente (chi ha
 * il telefono puo' togliere la 2FA, chi ha rubato solo la sessione no). */
function totpStatoJson(rec) {
  return { attivo: !!(rec && rec.stato === 'attivo'), inAttesa: !!(rec && rec.stato !== 'attivo'), attivatoIl: rec ? rec.attivatoIl || null : null };
}

async function handleTotpStato(req, res) {
  if (!accessOk(req, res)) return;
  const mail = emailAzienda(req);
  if (!mail) return sendJson(res, 503, { ok: false, error: 'Email utente non disponibile' });
  return sendJson(res, 200, Object.assign({ ok: true }, totpStatoJson(totpUtente(mail))));
}

async function handleTotpAttiva(req, res) {
  if (!accessOk(req, res)) return;
  const mail = emailAzienda(req);
  if (!mail) return sendJson(res, 503, { ok: false, error: 'Email utente non disponibile' });
  const attuale = totpUtente(mail);
  if (attuale && attuale.stato === 'attivo') {
    return sendJson(res, 409, { ok: false, error: 'Authenticator gi\u00e0 attivo: disattivalo (serve il codice) prima di riconfigurarlo' });
  }
  const base32 = login.generateTotpSecret();
  const uri = login.otpauthUri(base32, 'V6 Sign', mail);
  totpUtenti[mail] = { segreto: base32, stato: 'in_attesa', creatoIl: Date.now() };
  salvaTotpUtenti();
  audit.append(mail, 'totp-in-attesa', null);
  return sendJson(res, 200, { ok: true, base32, otpauth: uri });
}

async function handleTotpConferma(req, res) {
  if (!accessOk(req, res)) return;
  const mail = emailAzienda(req);
  if (!mail) return sendJson(res, 503, { ok: false, error: 'Email utente non disponibile' });
  const rec = totpUtente(mail);
  if (!rec) return sendJson(res, 400, { ok: false, error: 'Prima genera il QR code con \u201cAttiva\u201d' });
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const v = login.createTotpVerifier(rec.segreto).verify(payload && payload.code);
  if (!v.ok) {
    return sendJson(res, 401, { ok: false, error: 'Codice authenticator non valido: controlla che l\u2019ora del telefono sia corretta e usa il codice attuale' });
  }
  totpUtenti[mail].stato = 'attivo';
  totpUtenti[mail].attivatoIl = Date.now();
  salvaTotpUtenti();
  audit.append(mail, 'totp-attivato', null);
  console.log('2FA: authenticator attivato per ' + mail);
  return sendJson(res, 200, { ok: true, attivo: true });
}

async function handleTotpDisattiva(req, res) {
  if (!accessOk(req, res)) return;
  const mail = emailAzienda(req);
  if (!mail) return sendJson(res, 503, { ok: false, error: 'Email utente non disponibile' });
  const rec = totpUtente(mail);
  if (!rec || rec.stato !== 'attivo') return sendJson(res, 400, { ok: false, error: 'Authenticator non attivo' });
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const v = login.createTotpVerifier(rec.segreto).verify(payload && payload.code);
  if (!v.ok) {
    return sendJson(res, 401, { ok: false, error: 'Codice authenticator non valido' });
  }
  delete totpUtenti[mail];
  salvaTotpUtenti();
  audit.append(mail, 'totp-disattivato', null);
  console.log('2FA: authenticator disattivato per ' + mail);
  return sendJson(res, 200, { ok: true, attivo: false });
}

/* ─── Multi-tenant: chi ha effettuato l'accesso ───
 * Il token puo' portare il soggetto (sub) = email dell'azienda registrata che
 * e' entrata con il suo codice email; senza sub il token resta quello
 * dell'operatore V6 (retrocompatibile con tutti i token gia' emessi). */
function soggettoEmail(req) {
  const access = auth.verifyToken(bearerToken(req), APP_TOKEN_SECRET);
  return access.ok && access.sub ? String(access.sub).trim().toLowerCase() : null;
}

/* Email dell'azienda che sta chiamando: il soggetto del token se tenant,
 * altrimenti l'email aziendale configurata (operatore V6). */
function emailAzienda(req) {
  return soggettoEmail(req) || (APP_LOGIN_EMAIL ? String(APP_LOGIN_EMAIL).trim().toLowerCase() : '');
}

function isTenant(req) {
  return !!soggettoEmail(req);
}

/* Sezioni della console riservate all'amministrazione V6: un'azienda tenant
 * vede solo i suoi dati (le sue envelope, la sua quota, i suoi documenti). */
function soloOperatore(req, res) {
  if (!isTenant(req)) return true;
  sendJson(res, 403, { ok: false, error: 'Sezione riservata all\u2019amministrazione V6: la tua azienda vede solo i suoi dati' });
  return false;
}

/* Registrazione SaaS attiva con questa email (per il login tenant). */
function emailRegistrata(email) {
  const mail = String(email || '').trim().toLowerCase();
  if (!mail) return null;
  /* Se l'azienda ha piu' chiavi API (una registrazione per chiave), quella di
   * riferimento e' la prima: le successive sono chiavi aggiuntive, non una
   * nuova azienda. */
  let prima = null;
  for (const r of saasRegistrazioni.list()) {
    if (String(r.email || '').trim().toLowerCase() === mail && r.stato === 'attiva'
      && (!prima || r.createdAt < prima.createdAt)) prima = r;
  }
  return prima;
}

/* Owner dei modelli per chi chiama: l'azienda tenant vede solo la sua
 * libreria; l'operatore V6 la sua (i modelli pre-multi-tenant gli restano). */
function ownerModelli(req) {
  if (isTenant(req)) return emailAzienda(req) || null;
  return APP_LOGIN_EMAIL ? String(APP_LOGIN_EMAIL).trim().toLowerCase() : null;
}

function modelloAltro(req, rec) {
  const owner = ownerModelli(req);
  return !!owner && !!rec.owner && rec.owner !== owner;
}

async function handleGestioneModelli(req, res) {
  if (!accessOk(req, res)) return;
  if (req.method === 'GET') {
    const owner = ownerModelli(req);
    return sendJson(res, 200, { ok: true, modelli: modelStore.list(owner || undefined) });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const name = String((payload && payload.name) || '').trim();
  if (!name || name.length > modelStore.NAME_MAX) {
    return sendJson(res, 400, { ok: false, error: 'Nome del modello mancante o troppo lungo (max ' + modelStore.NAME_MAX + ' caratteri)' });
  }
  const bytes = invite.decodePdfBase64(payload && payload.pdfBase64);
  if (!bytes) {
    return sendJson(res, 400, { ok: false, error: 'PDF non decodificabile o oltre il limite di 15 MB' });
  }
  const saved = modelStore.save(name, bytes, null, emailAzienda(req) || null);
  if (!saved.ok) return sendJson(res, 409, { ok: false, error: saved.error });
  persist.salvaBufferAtomicoCifrato(modelloFileName(saved.modello.id), bytes);
  salvaIndiceModelli();
  console.log('Gestione V6 Sign: modello aggiunto "' + saved.modello.name + '" (' + saved.modello.sha.slice(0, 12) + ')');
  return sendJson(res, 200, { ok: true, modello: saved.modello });
}

async function handleGestioneModello(req, res, id) {
  if (!accessOk(req, res)) return;
  const rec = modelStore.get(id);
  if (!rec || modelloAltro(req, rec)) return sendJson(res, 404, { ok: false, error: 'Modello non trovato' });
  if (req.method === 'DELETE') {
    modelStore.remove(rec.id);
    persist.rimuovi(modelloFileName(rec.id));
    salvaIndiceModelli();
    console.log('Gestione V6 Sign: modello rimosso "' + rec.name + '"');
    return sendJson(res, 200, { ok: true });
  }
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': rec.bytes.length,
    'Content-Disposition': 'inline; filename="' + invite.safePdfFilename(rec.name) + '"',
    'Cache-Control': 'no-store'
  });
  return res.end(rec.bytes);
}

/* Revisione professionale di un modello: esito 'approvato' o 'modifiche',
 * con ruolo (avvocato/commercialista), nome del professionista e note. */
async function handleGestioneModelloRevisione(req, res, id) {
  if (!accessOk(req, res)) return;
  const recProprio = modelStore.get(id);
  if (!recProprio || modelloAltro(req, recProprio)) {
    return sendJson(res, 400, { ok: false, error: 'Modello non trovato o parere non valido: serve ruolo (avvocato/commercialista) e nome del professionista (min 2 caratteri)' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const aggiornato = modelStore.setRevisione(id, payload);
  if (!aggiornato) {
    return sendJson(res, 400, { ok: false, error: 'Modello non trovato o parere non valido: serve ruolo (avvocato/commercialista) e nome del professionista (min 2 caratteri)' });
  }
  salvaIndiceModelli();
  console.log('Gestione V6 Sign: revisione ' + aggiornato.stato + ' di "' + aggiornato.name + '" (' + aggiornato.revisione.ruolo + ' ' + aggiornato.revisione.nome + ')');
  return sendJson(res, 200, { ok: true, modello: aggiornato });
}

/* Console di amministrazione: fotografia del sistema (aziende SaaS, consegne
 * webhook, inviti vivi, storage, errori email) per gestire l'infrastruttura
 * senza aprire i log di Render. */
async function handleGestioneOsservabilita(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const ora = Date.now();
  const aziende = saasRegistrazioni.list().map((r) => {
    const envs = saasEnvelopes.list(r.partnerId);
    return {
      partnerId: r.partnerId,
      azienda: r.azienda,
      email: r.email,
      piano: r.piano,
      stato: r.stato,
      creatoIl: r.createdAt || null,
      webhook: !!r.callbackUrl,
      envelopeTotali: envs.length,
      envelope7gg: envs.filter((e) => e.createdAt >= ora - 7 * 86400000).length,
      envelopeComplete: envs.filter((e) => e.status === 'completa').length,
      ultimaAttivita: envs.length ? Math.max.apply(null, envs.map((e) => e.createdAt)) : null
    };
  });
  const giaViste = new Set(aziende.map((a) => a.partnerId));
  /* L'azienda titolare dell'istanza (APP_LOGIN_EMAIL) non e' un partner SaaS
   * e non ha una registrazione self-service, ma le envelope inviate dal menu
   * della dashboard contano nel suo partnerId sintetico 'azienda:<email>':
   * senza questa riga la pagina non mostrava mai la propria azienda. */
  const emailTitolare = APP_LOGIN_EMAIL ? String(APP_LOGIN_EMAIL).trim().toLowerCase() : '';
  if (emailTitolare) {
    const pidTitolare = partnerIdAzienda(emailTitolare);
    const impTitolare = impostazioniDi(emailTitolare);
    const regTitolare = emailRegistrata(emailTitolare);
    const envsTitolare = saasEnvelopes.list(pidTitolare);
    aziende.push({
      partnerId: pidTitolare,
      azienda: (impTitolare && impTitolare.nome) || (regTitolare && regTitolare.azienda) || emailTitolare,
      email: emailTitolare,
      piano: 'titolare',
      stato: 'attiva',
      creatoIl: null,
      webhook: false,
      envelopeTotali: envsTitolare.length,
      envelope7gg: envsTitolare.filter((e) => e.createdAt >= ora - 7 * 86400000).length,
      envelopeComplete: envsTitolare.filter((e) => e.status === 'completa').length,
      ultimaAttivita: envsTitolare.length ? Math.max.apply(null, envsTitolare.map((e) => e.createdAt)) : null
    });
    giaViste.add(pidTitolare);
  }
  /* I partner configurati solo da variabile d'ambiente (V6_SAS_PARTNERS)
   * autenticano e firmano senza avere una registrazione self-service: senza
   * questa riga la pagina "Aziende registrate" risultava vuota pur con
   * aziende attive. Compaiono col loro partnerId come nome. */
  for (const p of saasPartners.lista()) {
    if (!p.fromEnv || giaViste.has(p.id)) continue;
    const envs = saasEnvelopes.list(p.id);
    aziende.push({
      partnerId: p.id,
      azienda: p.id,
      email: '',
      piano: 'variabile d\u2019ambiente',
      stato: 'attiva',
      creatoIl: null,
      webhook: p.webhook,
      envelopeTotali: envs.length,
      envelope7gg: envs.filter((e) => e.createdAt >= ora - 7 * 86400000).length,
      envelopeComplete: envs.filter((e) => e.status === 'completa').length,
      ultimaAttivita: envs.length ? Math.max.apply(null, envs.map((e) => e.createdAt)) : null
    });
    giaViste.add(p.id);
  }
  /* Le aziende iscritte ad Attend as a service vivono in un registro separato
   * (server-attend.js): senza questa fonte la pagina mostrava solo le
   * registrazioni Sign e le aziende iscritte dalla landing Attend (con la
   * loro email) restavano invisibili. Le sessioni Attend non sono envelope:
   * i contatori restano a zero qui. */
  for (const p of attendSrv.partnerLista()) {
    if (giaViste.has(p.partnerId)) continue;
    giaViste.add(p.partnerId);
    aziende.push({
      partnerId: p.partnerId,
      azienda: p.azienda,
      email: p.email,
      piano: p.piano,
      stato: p.stato,
      creatoIl: p.createdAt,
      webhook: p.webhook,
      origine: 'attend',
      envelopeTotali: 0,
      envelope7gg: 0,
      envelopeComplete: 0,
      ultimaAttivita: null
    });
  }
  return sendJson(res, 200, {
    ok: true,
    aziende,
    webhook: Object.assign({ inCoda: saasWebhookQueue.size() }, webhookStats),
    inviti: inviteStore.sizes(),
    storage: Object.assign(signedStore.sizes(), { modelli: modelStore.list().length, envelope: saasEnvelopes.sizes().envelopes }),
    email: emailStats
  });
}

/* PartnerId dell'azienda tenant: la sua chiave sintetica dal menu + tutte le
 * sue chiavi API registrate con quell'email. */
function partnerIdsTenant(email) {
  const mail = String(email || '').trim().toLowerCase();
  const ids = new Set(partnerIdAzienda(mail) ? [partnerIdAzienda(mail)] : []);
  for (const r of saasRegistrazioni.list()) {
    if (String(r.email || '').trim().toLowerCase() === mail) ids.add(r.partnerId);
  }
  return ids;
}

/* Il mittente digita l'email del firmatario nella wizard: questo endpoint
 * (autenticato) dice se quella email e' un'azienda V6 registrata e, se il
 * dominio combacia ma l'indirizzo no, suggerisce gli indirizzi registrati
 * su quel dominio (max 5). Informazioni volute: il mittente sta gia'
 * scrivendo quell'email e le alternative suggerite sono dello stesso dominio. */
async function handleGestioneVerificaDestinatario(req, res) {
  if (!accessOk(req, res)) return;
  const q = new URL(req.url, 'http://x').searchParams;
  const email = String(q.get('email') || '').trim().toLowerCase();
  const dominio = email.split('@')[1] || '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !dominio) {
    return sendJson(res, 200, { ok: true, registrata: false, nome: '', suggerimenti: [] });
  }
  const suggerimenti = [];
  if (!emailRegistrata(email)) {
    for (const r of saasRegistrazioni.list()) {
      if (r.stato !== 'attiva') continue;
      const mail = String(r.email || '').trim().toLowerCase();
      if (!mail || mail === email) continue;
      if (String(mail.split('@')[1] || '') === dominio && !suggerimenti.includes(mail)) {
        suggerimenti.push(mail);
        if (suggerimenti.length >= 5) break;
      }
    }
  }
  return sendJson(res, 200, { ok: true, registrata: !!emailRegistrata(email), nome: nomeAziendaDi(email), suggerimenti });
}

/* "Documenti da firmare in arrivo": gli inviti mandati a QUESTA azienda da
 * altri mittenti (l'azienda e' registrata, quindi li firma dalla dashboard
 * con i suoi campioni). Voci consumate o scadute spariscono; il token serve
 * per aprire la pagina firma gia' autenticata come documento. */
async function handleGestioneInvitiArrivo(req, res) {
  if (!accessOk(req, res)) return;
  const email = soggettoEmail(req);
  if (!email) {
    return sendJson(res, 403, { ok: false, error: 'Pagina riservata alle aziende registrate' });
  }
  const voci = invitiArrivo.lista(email, { consumato: (jti) => inviteStore.isConsumed(jti) });
  /* Controllo dei dati azienda scritti nel PDF (P.IVA, C.F., ragione sociale):
   * calcolato al primo elenco e poi cache sulla voce. Il confronto e' con i
   * dati registrati dal MITTENTE nella sua scheda (se mittente e' un'azienda
   * V6 e li ha compilati); i PDF senza layer di testo escono "non
   * controllabile". Fail-open: mai un errore per il firmatario. */
  const lista = [];
  for (const r of voci) {
    if (!r.controlli) {
      const doc = inviteStore.get(r.jti);
      if (doc && doc.bytes) {
        try {
          r.controlli = await controlliPdf.controllaDocumento(doc.bytes, r.mittente ? timbroDatiDi(r.mittente) : null, { controllo: controlloDi(email) });
        } catch (_) { /* mai bloccare l'elenco */ }
      }
    }
    lista.push({
      nome: r.nome,
      mittente: r.mittente,
      scadenza: r.exp,
      seq: r.seq,
      totale: r.totale,
      token: r.token,
      link: invite.inviteLink(r.token),
      controlli: r.controlli || null
    });
  }
  return sendJson(res, 200, { ok: true, inviti: lista });
}

/* Controllo dati azienda su richiesta (wizard: appena caricato il PDF, prima
 * dell'invio): estrazione testo + P.IVA/C.F./ragione sociale + confronto con
 * la scheda dati di CHI CARICA (il mittente). Fail-open. */
async function handleGestioneControllaPdf(req, res) {
  if (!accessOk(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const base64 = String((payload && payload.pdfBase64) || '');
  if (!base64) {
    return sendJson(res, 400, { ok: false, error: 'Serve pdfBase64' });
  }
  let bytes;
  try {
    bytes = Buffer.from(base64, 'base64');
  } catch (_) {
    return sendJson(res, 400, { ok: false, error: 'pdfBase64 non valido' });
  }
  if (!bytes.subarray(0, 5).toString('latin1').startsWith('%PDF-')) {
    return sendJson(res, 400, { ok: false, error: 'Il file non \u00e8 un PDF' });
  }
  if (bytes.length > 15 * 1024 * 1024) {
    return sendJson(res, 400, { ok: false, error: 'PDF troppo grande per il controllo (limite 15 MB)' });
  }
  try {
    const controlli = await controlliPdf.controllaDocumento(bytes, timbroDatiDi(emailAzienda(req)), { controllo: controlloDi(emailAzienda(req)) });
    return sendJson(res, 200, { ok: true, controlli });
  } catch (err) {
    return sendJson(res, 200, { ok: true, controlli: { esito: 'non-controllabile', messaggi: [{ livello: 'warn', testo: 'Lettura del PDF non riuscita: controllo automatico saltato. Verifica a mano.' }] } });
  }
}

async function handleGestioneDocumenti(req, res) {
  if (!accessOk(req, res)) return;
  /* L'azienda tenant vede solo i suoi documenti (le envelope aperte dal menu
   * con la sua email e dalle sue chiavi API); l'operatore vede tutto. */
  let lista = signedStore.list();
  if (isTenant(req)) {
    const miei = partnerIdsTenant(emailAzienda(req));
    lista = lista.filter((d) => {
      const env = saasEnvelopes.byDoc(d.doc);
      return env && miei.has(env.partnerId);
    });
  }
  /* Timeline per firmatario: l'ordine e lo stato arrivano dall'invio (le
   * "parti" dell'envelope), cosi' la dashboard mostra chi deve ancora firmare
   * senza indovinare dal conteggio. */
  const documenti = lista.map((d) => {
    const env = saasEnvelopes.byDoc(d.doc);
    const firme = d.firme || [];
    let parti;
    if (env) {
      parti = env.signers.map((s) => ({ email: s.email, stato: s.status === 'firmato' ? 'firmata' : 'in_attesa', firmatoIl: s.signedAt || null }));
    } else {
      parti = firme.map((f) => ({ email: f.email, stato: 'firmata', firmatoIl: f.il || null }))
        .concat(Array.from({ length: Math.max(0, (d.totale || 0) - firme.length) }, () => ({ email: '', stato: 'in_attesa', firmatoIl: null })));
    }
    return Object.assign({}, d, { parti });
  });
  return sendJson(res, 200, { ok: true, documenti });
}

/* ─── Spinta al professionista (flusso v1) ───
 * Registro professionisti, richieste di revisione e portale a token. */
function baseAppUrl(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost');
  const proto = String(req.headers['x-forwarded-proto'] || (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https'));
  return proto + '://' + host;
}

async function handleGestioneProfessionisti(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (req.method === 'GET') {
    return sendJson(res, 200, { ok: true, professionisti: professionistiStore.lista() });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const salvato = professionistiStore.salva(payload, payload && payload.id);
  if (!salvato.ok) return sendJson(res, 400, { ok: false, error: salvato.error });
  salvaProfessionisti();
  console.log('Gestione V6 Sign: professionista salvato ' + salvato.professionista.nome + ' (' + salvato.professionista.ruolo + ')');
  return sendJson(res, 200, { ok: true, professionista: salvato.professionista });
}

async function handleGestioneProfessionistaRimozione(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (!professionistiStore.rimuovi(id)) return sendJson(res, 404, { ok: false, error: 'Professionista non trovato' });
  salvaProfessionisti();
  return sendJson(res, 200, { ok: true });
}

/* Chiavi API del professionista (v6pr_): le emette l'amministrazione V6 e
 * aprono le API REST di revisione. La chiave in chiaro esiste solo in questa
 * risposta: sul server resta l'hash (l'eventuale rinnovo invalida la vecchia). */
async function handleGestioneProfessionistaChiave(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const chiavi = invite.generaChiaviProfessionista();
  const prof = professionistiStore.chiavi(id, invite.sha256hex(chiavi.apiKey), chiavi.webhookSecret);
  if (!prof) return sendJson(res, 404, { ok: false, error: 'Professionista non trovato' });
  salvaProfessionisti();
  console.log('Gestione V6 Sign: chiave API professionista emessa per ' + prof.nome + ' (' + prof.ruolo + ')');
  audit.append('operatore', 'chiave-professionista', { professionista: prof.nome, ruolo: prof.ruolo });
  return sendJson(res, 200, { ok: true, professionista: prof, apiKey: chiavi.apiKey, webhookSecret: chiavi.webhookSecret });
}

async function handleGestioneRevisioni(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  return sendJson(res, 200, { ok: true, richieste: richiesteRevisione.lista(), servizi: sistemaPrezzi() });
}

/* Attivazione del servizio di revisione per l'azienda che ha effettuato
 * l'accesso: senza attivazione la spinta ai partner e bloccata (403) e
 * resta il parere interno. I prezzi li gira gia /gestione/revisioni. */
async function handleGestioneServizioRevisione(req, res) {
  if (!accessOk(req, res)) return;
  const mailAzienda = emailAzienda(req);
  if (!mailAzienda) {
    return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server (manca APP_LOGIN_EMAIL)' });
  }
  if (req.method === 'GET') {
    return sendJson(res, 200, { ok: true, attivo: servizioAttivo(mailAzienda), prezzi: sistemaPrezzi() });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const attivo = !!(payload && payload.attivo);
  servizioRevisione[mailAzienda] = { attivo, aggiornatoIl: Date.now() };
  salvaServizioRevisione();
  console.log('Gestione V6 Sign: servizio revisione professionale ' + (attivo ? 'ATTIVATO' : 'disattivato') + ' per ' + mailAzienda);
  return sendJson(res, 200, { ok: true, attivo });
}

/* Impostazioni della dashboard azienda: pagina del tenant (l'operatore usa la
 * console classica). Dati azienda, piano attivo con upgrade, notifiche. */
async function handleGestioneImpostazioni(req, res) {
  if (!accessOk(req, res)) return;
  const mailAzienda = emailAzienda(req);
  if (!isTenant(req) || !mailAzienda) {
    return sendJson(res, 403, { ok: false, error: 'Pagina riservata alle aziende registrate: l\u2019amministrazione V6 usa la console classica' });
  }
  if (req.method === 'GET') {
    const imp = impostazioniDi(mailAzienda);
    const reg = emailRegistrata(mailAzienda);
    return sendJson(res, 200, {
      ok: true,
      email: mailAzienda,
      nome: imp.nome || (reg ? reg.azienda : ''),
      registratoIl: reg ? reg.createdAt : null,
      piano: usoQuotaAzienda(mailAzienda),
      piani: saas.PIANI,
      notifiche: imp.notifiche,
      consegna: imp.consegna,
      firmaSemplice: imp.firmaSemplice
    });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const imp = impostazioniDi(mailAzienda);
  const not = (payload && payload.notifiche) || {};
  const nome = String(payload && payload.nome != null ? payload.nome : imp.nome).trim();
  if (nome.length > 120) {
    return sendJson(res, 400, { ok: false, error: 'Nome azienda troppo lungo (max 120 caratteri)' });
  }
  const pdfCompletato = typeof not.pdfCompletato === 'boolean' ? not.pdfCompletato : imp.notifiche.pdfCompletato;
  const grezze = Array.isArray(not.copie) ? not.copie : imp.notifiche.copie;
  const copie = [...new Set(grezze.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))];
  if (copie.length > 5) {
    return sendJson(res, 400, { ok: false, error: 'Massimo 5 indirizzi in copia' });
  }
  for (const c of copie) {
    if (!login.validEmail(c)) {
      return sendJson(res, 400, { ok: false, error: 'Email in copia non valida: ' + c });
    }
    if (c === mailAzienda) {
      return sendJson(res, 400, { ok: false, error: 'La tua email riceve gia\u2019 il documento: aggiungi solo indirizzi diversi' });
    }
  }
  const cons = (payload && payload.consegna) || {};
  const pdfNelWebhook = typeof cons.pdfNelWebhook === 'boolean' ? cons.pdfNelWebhook : imp.consegna.pdfNelWebhook;
  /* Il POST riscrive il record: i campioni firma (se salvati) restano al loro
   * posto, si cambiano solo dall'endpoint dedicato /impostazioni/campioni. */
  const precedenti = impostazioniAziende[mailAzienda] || {};
  /* Opt-in FES: solo booleano esplicito cambia lo stato; assente = invariato. */
  const firmaSemplice = typeof (payload && payload.firmaSemplice) === 'boolean'
    ? payload.firmaSemplice
    : precedenti.firmaSemplice === true;
  const daTenere = {};
  if (precedenti.campioni) daTenere.campioni = precedenti.campioni;
  if (precedenti.timbroDati) daTenere.timbroDati = precedenti.timbroDati;
  if (precedenti.controllo) daTenere.controllo = precedenti.controllo;
  impostazioniAziende[mailAzienda] = Object.assign(
    daTenere,
    { nome, notifiche: { pdfCompletato, copie }, consegna: { pdfNelWebhook }, firmaSemplice, aggiornatoIl: Date.now() }
  );
  salvaImpostazioni();
  console.log('Impostazioni azienda aggiornate per ' + mailAzienda);
  return sendJson(res, 200, { ok: true, nome, notifiche: { pdfCompletato, copie }, consegna: { pdfNelWebhook } });
}

/* Campioni firma dell'azienda (firma con un clic): firma disegnata, iniziali
 * e timbro come PNG in base64 nelle impostazioni del tenant. GET per la
 * dashboard (anteprime), POST per salvare o rimuovere (valore null/vuoto). */
async function handleGestioneCampioni(req, res) {
  if (!accessOk(req, res)) return;
  const mailAzienda = emailAzienda(req);
  if (!isTenant(req) || !mailAzienda) {
    return sendJson(res, 403, { ok: false, error: 'Pagina riservata alle aziende registrate: l\u2019amministrazione V6 usa la console classica' });
  }
  if (req.method === 'GET') {
    return sendJson(res, 200, { ok: true, campioni: campioniDi(mailAzienda), timbroDati: timbroDatiDi(mailAzienda), controllo: controlloDi(mailAzienda), limite: CAMPIONI_MAX_BYTES });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const nuovi = campioniDi(mailAzienda);
  for (const t of CAMPIONI_TIPI) {
    if (!payload || !(t in payload)) continue;
    const v = payload[t];
    if (v === null || v === '') {
      delete nuovi[t];
      continue;
    }
    const png = pngBase64Valido(v);
    if (!png) {
      return sendJson(res, 400, { ok: false, error: 'Immagine "' + t + '" non valida: serve un PNG fino a ' + Math.round(CAMPIONI_MAX_BYTES / 1024) + ' KB' });
    }
    nuovi[t] = png;
  }
  const rec = impostazioniAziende[mailAzienda] || {};
  const aggiorna = { campioni: nuovi, aggiornatoIl: Date.now() };
  if (payload && 'timbroDati' in payload) {
    const td = payload.timbroDati;
    if (td === null) {
      aggiorna.timbroDati = null;
    } else if (td && typeof td === 'object' && !Array.isArray(td)) {
      const puliti = {};
      for (const k of TIMBRO_DATI_CAMPI) {
        const v = typeof td[k] === 'string' ? td[k].trim().slice(0, 120) : '';
        if (v) puliti[k] = v;
      }
      aggiorna.timbroDati = Object.keys(puliti).length ? puliti : null;
    } else {
      return sendJson(res, 400, { ok: false, error: 'timbroDati non valido: serve un oggetto di testo o null' });
    }
  }
  if (payload && 'controllo' in payload) {
    const c = payload.controllo;
    if (c === null) {
      aggiorna.controllo = null;
    } else if (c && typeof c === 'object' && !Array.isArray(c)) {
      const puliti = {};
      if (typeof c.piva === 'boolean') puliti.piva = c.piva;
      if (typeof c.vies === 'boolean') puliti.vies = c.vies;
      aggiorna.controllo = puliti;
    } else {
      return sendJson(res, 400, { ok: false, error: 'controllo non valido: serve un oggetto con piva/vies booleani o null' });
    }
  }
  impostazioniAziende[mailAzienda] = Object.assign({}, rec, aggiorna);
  salvaImpostazioni();
  console.log('Campioni firma azienda aggiornati per ' + mailAzienda + ': ' + (Object.keys(nuovi).join(', ') || 'nessuno'));
  return sendJson(res, 200, { ok: true, campioni: campioniDi(mailAzienda), timbroDati: timbroDatiDi(mailAzienda), controllo: controlloDi(mailAzienda) });
}

/* Upgrade di piano dalla dashboard azienda: l'azienda sceglie il piano, il
 * checkout Stripe parte sulla sua registrazione (senza Stripe resta 503). */
async function handleGestioneImpostazioniCheckout(req, res) {
  if (!accessOk(req, res)) return;
  const mailAzienda = emailAzienda(req);
  if (!isTenant(req) || !mailAzienda) {
    return sendJson(res, 403, { ok: false, error: 'Pagina riservata alle aziende registrate' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const piano = String((payload && payload.piano) || '').trim().toLowerCase();
  if (!saas.PIANI[piano] || piano === 'gratuita') {
    return sendJson(res, 400, { ok: false, error: 'Scegli un piano a pagamento (starter, business o enterprise)' });
  }
  const reg = emailRegistrata(mailAzienda);
  if (!reg) {
    return sendJson(res, 404, { ok: false, error: 'Registrazione azienda non trovata' });
  }
  const origine = baseAppUrl(req) + '/dashboard';
  const esito = await stripeBilling.creaCheckout({ piano, partnerId: reg.partnerId, email: mailAzienda, successoUrl: origine, cancelUrl: origine });
  if (!esito.ok) return sendJson(res, esito.stato || 502, { ok: false, error: esito.error });
  console.log('Impostazioni: checkout ' + piano + ' aperto per ' + mailAzienda);
  return sendJson(res, 200, { ok: true, url: esito.url });
}

/* Impostazioni di sistema (solo operatore): fotografia della configurazione
 * software del server + preferenze runtime (email di amministrazione, copia
 * V6, listini revisione). */
/* Connettore identità (SPID/CIE) e TSA: lettura e scrittura dal pannello del
 * gestore. Il client secret e la CA PEM sono write-only (mai ridetti indietro);
 * le env di Render vincono sui valori salvati; ogni modifica richiede il codice
 * TOTP del gestore (quando il TOTP è configurato) e finisce nell'audit. */
function connettoreSalvato() {
  let salvato;
  try { salvato = persist.leggiJsonCifrato(CONNETTORE_FILE, null); } catch (_) { return null; }
  return salvato && typeof salvato === 'object' && !Array.isArray(salvato) ? salvato : {};
}
function salvaConnettore(salvato) {
  persist.salvaBufferAtomicoCifrato(CONNETTORE_FILE, Buffer.from(JSON.stringify(salvato), 'utf8'));
}
function fonteConnettore(chiave) {
  if (CONNETTORE_ENV_BOOT.has(chiave)) return 'env';
  const salvato = connettoreSalvato();
  return typeof salvato[chiave] === 'string' && salvato[chiave] !== '' ? 'pannello' : null;
}
async function handleGestioneConnettore(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      attiva: IDENTITY_CONFIGURED,
      tsaAttiva: !!tsa.urlTsa(configurazioneTsa()),
      tsaQualificata: tsa.qualificata(configurazioneTsa()),
      totp: !!totpVerifier,
      connettore: {
        issuer: { valore: SPID_OIDC_ISSUER, fonte: fonteConnettore('SPID_OIDC_ISSUER') },
        clientId: { valore: SPID_OIDC_CLIENT_ID || '', fonte: fonteConnettore('SPID_OIDC_CLIENT_ID') },
        clientSecret: { configurato: !!SPID_OIDC_CLIENT_SECRET, fonte: fonteConnettore('SPID_OIDC_CLIENT_SECRET') },
        redirectUri: { valore: SPID_OIDC_REDIRECT_URI || '', fonte: fonteConnettore('SPID_OIDC_REDIRECT_URI') },
        jwksUri: { valore: SPID_OIDC_JWKS_URI || '', fonte: fonteConnettore('SPID_OIDC_JWKS_URI') },
        acrValues: { valore: SPID_ACR_VALUES || '', fonte: fonteConnettore('SPID_ACR_VALUES') },
        schema: { valore: SPID_SCHEMA, fonte: fonteConnettore('SPID_SCHEMA') }
      },
      tsa: {
        url: { valore: String(process.env.V6_TSA_URL || '').trim(), fonte: fonteConnettore('V6_TSA_URL') },
        caPem: { configurato: !!String(process.env.V6_TSA_CA_PEM || '').trim(), fonte: fonteConnettore('V6_TSA_CA_PEM') },
        qualificata: { valore: tsa.qualificata(configurazioneTsa()), fonte: fonteConnettore('V6_TSA_QUALIFICATA') }
      }
    });
  }
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Metodo non consentito' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  if (totpVerifier) {
    const v = totpVerifier.verify(payload && payload.totp);
    if (!v.ok) {
      return sendJson(res, 401, { ok: false, error: 'Codice TOTP del gestore non valido o scaduto' });
    }
  }
  const testo = (v, max) => {
    if (v === undefined || v === null) return undefined;
    return String(v).trim().slice(0, max);
  };
  const urlOk = (u) => {
    if (!u) return true;
    try { const p = new URL(u); return p.protocol === 'https:' || (p.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(p.hostname)); } catch (_) { return false; }
  };
  const issuer = testo(payload.issuer, 300);
  const clientId = testo(payload.clientId, 200);
  const clientSecret = testo(payload.clientSecret, 500);
  const redirectUri = testo(payload.redirectUri, 400);
  const jwksUri = testo(payload.jwksUri, 400);
  const acrValues = testo(payload.acrValues, 300);
  const schema = testo(payload.schema, 10);
  const tsaUrl = testo(payload.tsaUrl, 400);
  const tsaCaPem = testo(payload.tsaCaPem, 20000);
  if (issuer !== undefined && issuer !== '' && !urlOk(issuer)) return sendJson(res, 400, { ok: false, error: 'Issuer non valido (URL https)' });
  if (redirectUri !== undefined && redirectUri !== '' && !urlOk(redirectUri)) return sendJson(res, 400, { ok: false, error: 'Redirect URI non valido (URL https)' });
  if (jwksUri !== undefined && jwksUri !== '' && !urlOk(jwksUri)) return sendJson(res, 400, { ok: false, error: 'JWKS URI non valido (URL https)' });
  if (tsaUrl !== undefined && tsaUrl !== '' && !urlOk(tsaUrl)) return sendJson(res, 400, { ok: false, error: 'URL TSA non valido (URL https)' });
  if (tsaCaPem !== undefined && tsaCaPem !== '' && !tsaCaPem.includes('-----BEGIN CERTIFICATE-----')) return sendJson(res, 400, { ok: false, error: 'CA PEM non valido: serve un certificato PEM (-----BEGIN CERTIFICATE-----)' });
  if (schema !== undefined && schema !== '' && !invite.IDENTITY_SCHEMAS.includes(schema)) return sendJson(res, 400, { ok: false, error: 'Schema non valido: SPID o CIE' });
  const salvato = connettoreSalvato() || {};
  const campi = [];
  const applica = (chiave, valore) => {
    if (valore === undefined) return;
    process.env[chiave] = valore;
    salvato[chiave] = valore;
    campi.push(chiave);
  };
  applica('SPID_OIDC_ISSUER', issuer);
  applica('SPID_OIDC_CLIENT_ID', clientId);
  /* Write-only: campo vuoto = il secret esistente resta; si sovrascrive solo
   * mandandone uno nuovo. */
  applica('SPID_OIDC_CLIENT_SECRET', clientSecret === '' ? undefined : clientSecret);
  applica('SPID_OIDC_REDIRECT_URI', redirectUri);
  applica('SPID_OIDC_JWKS_URI', jwksUri);
  applica('SPID_ACR_VALUES', acrValues);
  applica('SPID_SCHEMA', schema);
  applica('V6_TSA_URL', tsaUrl);
  applica('V6_TSA_CA_PEM', tsaCaPem === '' ? undefined : tsaCaPem);
  if (payload.tsaQualificata !== undefined) {
    const q = payload.tsaQualificata === true || payload.tsaQualificata === 'true' || payload.tsaQualificata === 1 ? '1' : '';
    applica('V6_TSA_QUALIFICATA', q);
  }
  ricaricaConnettore();
  salvaConnettore(salvato);
  audit.append('operatore', 'connettore-aggiornato', { campi, identitaAttiva: IDENTITY_CONFIGURED, tsaQualificata: tsa.qualificata(configurazioneTsa()) });
  return sendJson(res, 200, { ok: true, attiva: IDENTITY_CONFIGURED, tsaAttiva: !!tsa.urlTsa(configurazioneTsa()), campi });
}

async function handleGestioneSistema(req, res) {  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      configurazione: {
        emailNotifiche: sistemaNotificaEmail(),
        copiaV6: sistemaCopiaV6(),
        prezziRevisione: sistemaPrezzi(),
        smtp: { pronto: EMAIL_READY, from: SMTP_FROM || '', host: SMTP_HOST || '' },
        login: { email: APP_LOGIN_EMAIL || '', tokenGiorni: APP_TOKEN_DAYS, ttlCodiceMin: Math.round(emailCodeStore.ttlMs / 60000), totp: !!totpVerifier },
        stripe: { configurato: stripeBilling.configurato(), piani: stripeBilling.prezziDisponibili() },
        partnerEnv: saasPartners.configured(),
        piani: saas.PIANI,
        chiaviMaxGratuita: saas.CHIAVI_MAX_GRATUITA,
        limiti: { modelli: modelStore.MAX, firmatariPerEnvelope: invite.SEQ_MAX }
      },
      storage: Object.assign(signedStore.sizes(), { modelli: modelStore.list().length, envelope: saasEnvelopes.sizes().envelopes }),
      webhook: Object.assign({ inCoda: saasWebhookQueue.size() }, webhookStats),
      email: emailStats
    });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  if (payload && payload.emailNotifiche !== undefined) {
    const e = String(payload.emailNotifiche || '').trim().toLowerCase();
    if (e && !login.validEmail(e)) {
      return sendJson(res, 400, { ok: false, error: 'Email di amministrazione non valida: ' + e });
    }
    impostazioniSistema.emailNotifiche = e;
  }
  if (payload && payload.copiaV6 !== undefined) {
    impostazioniSistema.copiaV6 = !!payload.copiaV6;
  }
  if (payload && payload.prezziRevisione !== undefined) {
    const o = payload.prezziRevisione;
    if (typeof o !== 'object' || !o || Array.isArray(o)) {
      return sendJson(res, 400, { ok: false, error: 'prezziRevisione non valido' });
    }
    const base = invite.REVISIONE_PREZZI;
    const nuovo = {};
    for (const pk of Object.keys(base)) {
      nuovo[pk] = {};
      for (const r of Object.keys(base[pk])) {
        const v = Number(o[pk] && o[pk][r]);
        if (!Number.isFinite(v) || v < 0) {
          return sendJson(res, 400, { ok: false, error: 'Prezzo non valido per ' + pk + '/' + r });
        }
        nuovo[pk][r] = v;
      }
    }
    impostazioniSistema.prezziRevisione = nuovo;
  }
  salvaImpostazioniSistema();
  console.log('Impostazioni di sistema aggiornate (operatore V6)');
  audit.append('operatore', 'sistema-aggiornato', null);
  return sendJson(res, 200, {
    ok: true,
    configurazione: {
      emailNotifiche: sistemaNotificaEmail(),
      copiaV6: sistemaCopiaV6(),
      prezziRevisione: sistemaPrezzi()
    }
  });
}

async function handleGestioneModelloSpintaRevisione(req, res, id) {
  if (!accessOk(req, res)) return;
  /* Gate del servizio: la revisione dei partner V6 e a pagamento, va
   * attivata prima dall'azienda che chiama (operatore o tenant);
   * altrimenti resta il parere interno gratuito. */
  const mailSpinta = emailAzienda(req);
  if (!mailSpinta || !servizioAttivo(mailSpinta)) {
    return sendJson(res, 403, { ok: false, error: 'Servizio di revisione non attivo: attivalo nella sezione "Servizio revisione" della dashboard, oppure usa il parere interno' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const rec = modelStore.get(id);
  if (!rec || modelloAltro(req, rec)) return sendJson(res, 404, { ok: false, error: 'Modello non trovato' });
  /* L'azienda sceglie solo il tipo di professionista e il pacchetto: il
   * sistema smista al primo professionista attivo di quel ruolo. */
  const tipo = String((payload && payload.tipo) || '').trim().toLowerCase();
  const pacchetto = invite.REVISIONE_PACCHETTI.includes(payload && payload.pacchetto) ? payload.pacchetto : 'giudizio';
  if (!invite.REVISIONE_RUOLI.includes(tipo) && !(payload && payload.professionistaId)) {
    return sendJson(res, 400, { ok: false, error: 'Scegli a chi inviarla: commercialista o avvocato' });
  }
  const prof = (payload && payload.professionistaId)
    ? professionistiStore.getAttivo(payload.professionistaId)
    : professionistiStore.primoAttivo(tipo);
  if (!prof) {
    return sendJson(res, (payload && payload.professionistaId) ? 400 : 503,
      { ok: false, error: (payload && payload.professionistaId)
        ? 'Professionista non trovato o disattivato'
        : 'Nessun ' + tipo + ' partner attivo: aggiungilo nella sezione Professionisti' });
  }
  const prezziSistema = sistemaPrezzi();
  const creata = richiesteRevisione.crea(rec.id, prof, null, {
    pacchetto,
    prezzo: (prezziSistema[pacchetto] && prezziSistema[pacchetto][prof.ruolo]),
    owner: mailSpinta
  });
  if (!creata.ok) return sendJson(res, 409, { ok: false, error: creata.error });
  salvaRichiesteRevisione();
  /* Se il professionista usa le API (ha callbackUrl e chiave), l'incarico
     parte anche come webhook firmato; l'email resta la copia di cortesia. */
  profWebhookDispatch(creata.richiesta, prof, 'incarico.creata', {
    nome: rec.name,
    azienda: mailSpinta,
    prezzo: creata.richiesta.prezzo,
    scadeIl: creata.richiesta.scadeIl,
    professionista: { nome: prof.nome, ruolo: prof.ruolo }
  });
  const link = baseAppUrl(req) + '/revisione.html?token=' + creata.token;
  const compito = pacchetto === 'certificata'
    ? 'legga il documento, lo corregga e restituisca la revisione certificata'
    : 'legga il documento e lasci il suo parere';
  let emailInviata = false;
  let emailErrore = null;
  try {
    await sendEmail({
      from: SMTP_FROM,
      to: prof.email,
      subject: 'V6 Sign: documento da revisionare — ' + rec.name,
      text: 'Buongiorno ' + prof.nome + ',\n\n' +
        'e' + String.fromCharCode(232) + ' stato caricato un documento per la sua revisione su V6 Sign:\n' +
        rec.name + '\n\n' +
        'Apra qui per ' + compito + ' (valido 14 giorni):\n' + link + '\n\n' +
        'Grazie.\nV6 Sign',
      html: '<p>Buongiorno ' + prof.nome + ',</p><p>&#232; stato caricato un documento per la sua revisione su V6 Sign: <strong>' + rec.name + '</strong>.</p><p><a href="' + link + '">Apri il portale di revisione</a> (valido 14 giorni).</p><p>V6 Sign</p>'
    });
    emailInviata = true;
  } catch (e) {
    emailErrore = e.message;
  }
  console.log('Gestione V6 Sign: modello "' + rec.name + '" spinto a ' + prof.nome + ' (' + prof.ruolo + ', pacchetto ' + pacchetto + ')' + (emailInviata ? ' con notifica email' : ' SENZA email (' + (emailErrore || 'trasporto assente') + ')'));
  audit.append(mailSpinta, 'revisione-spinta', { modello: rec.name, professionista: prof.nome, ruolo: prof.ruolo, pacchetto });
  return sendJson(res, 200, { ok: true, richiesta: creata.richiesta, link, emailInviata });
}

/* Portale professionista: token monouso e a scadenza (hashato nel registro). */
async function handleRevisioneEsternaLeggi(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const v = richiesteRevisione.valida(payload && payload.token);
  if (!v.ok) return sendJson(res, 410, { ok: false, error: 'Richiesta di revisione ' + v.motivo });
  const rec = modelStore.get(v.richiesta.modelloId);
  if (!rec) return sendJson(res, 404, { ok: false, error: 'Modello non più presente nella libreria' });
  return sendJson(res, 200, {
    ok: true,
    modello: { id: rec.id, name: rec.name, size: rec.size },
    pdfBase64: rec.bytes.toString('base64'),
    professionista: v.richiesta.professionista,
    pacchetto: v.richiesta.pacchetto || 'giudizio',
    prezzo: v.richiesta.prezzo || 0,
    scadeIl: v.richiesta.scadeIl
  });
}

async function handleRevisioneEsternaParere(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const v = richiesteRevisione.valida(payload && payload.token);
  if (!v.ok) return sendJson(res, 410, { ok: false, error: 'Richiesta di revisione ' + v.motivo });
  const rec = modelStore.get(v.richiesta.modelloId);
  if (!rec) return sendJson(res, 404, { ok: false, error: 'Modello non più presente nella libreria' });
  const aggiornato = modelStore.setRevisione(rec.id, {
    esito: payload.esito,
    ruolo: v.richiesta.professionista.ruolo,
    nome: v.richiesta.professionista.nome,
    note: payload.note
  });
  if (!aggiornato) return sendJson(res, 400, { ok: false, error: 'Parere non valido: serve esito (approvato/modifiche)' });
  salvaIndiceModelli();
  richiesteRevisione.setEsito(v.richiesta.id, aggiornato.revisione.esito);
  richiesteRevisione.segnaEseguita(v.richiesta.id);
  salvaRichiesteRevisione();
  revisioneWebhookAzienda(richiesteRevisione.get(v.richiesta.id), aggiornato);
  console.log('Portale professionista: parere ' + aggiornato.stato + ' di "' + aggiornato.name + '" (' + aggiornato.revisione.ruolo + ' ' + aggiornato.revisione.nome + ')');
  return sendJson(res, 200, { ok: true, stato: aggiornato.stato });
}

/* Ricompone il documento revisionato: riempie i campi corretti dal
 * professionista e aggiunge la pagina di certificazione in calce.
 * Serve pdf-lib (dipendenza del server). */
async function ricomponiDocumentoRevisionato({ bytes, nome, professionista, note, campi }) {
  let pdfLib;
  try {
    pdfLib = require('pdf-lib');
  } catch (_) {
    return { ok: false, error: 'pdf-lib non installata sul server: ricomposizione non disponibile' };
  }
  const { PDFDocument, StandardFonts, rgb, PDFTextField, PDFCheckBox } = pdfLib;
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const corrette = [];
  if (campi && typeof campi === 'object' && !Array.isArray(campi)) {
    const form = doc.getForm();
    for (const [nomeCampo, valore] of Object.entries(campi)) {
      try {
        const campo = form.getField(String(nomeCampo).slice(0, 120));
        const testo = String(valore == null ? '' : valore).slice(0, 500);
        /* Il form NON va appiattito: il modello resta compilabile in firma. */
        if (campo instanceof PDFTextField) campo.setText(testo);
        else if (campo instanceof PDFCheckBox) (testo && testo !== 'false') ? campo.check() : campo.uncheck();
        else continue;
        corrette.push(nomeCampo);
      } catch (_) { /* campo sconosciuto o non compilabile: si prosegue */ }
    }
  }
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pagina = doc.addPage([595.28, 841.89]);
  const margine = 56;
  let y = 780;
  pagina.drawText('Certificazione di revisione', { x: margine, y, size: 16, font, color: rgb(0.1, 0.1, 0.29) });
  y -= 28;
  const righe = [
    'Il documento "' + String(nome || '').slice(0, 80) + '" e" stato revisionato e ricomposto da:',
    professionista.nome + ' (' + (professionista.ruolo === 'avvocato' ? 'Avvocato' : 'Commercialista') + ')',
    'Esito: revisione certificata',
    'Data: ' + new Date().toISOString().slice(0, 10)
  ];
  for (const riga of righe) {
    pagina.drawText(riga.slice(0, 95), { x: margine, y, size: 11, font, color: rgb(0.15, 0.15, 0.15) });
    y -= 18;
  }
  if (corrette.length) {
    pagina.drawText('Campi corretti: ' + corrette.join(', ').slice(0, 95), { x: margine, y, size: 10, font, color: rgb(0.3, 0.3, 0.3) });
    y -= 18;
  }
  if (note) {
    y -= 6;
    pagina.drawText('Nota di revisione:', { x: margine, y, size: 11, font, color: rgb(0.15, 0.15, 0.15) });
    y -= 16;
    let parola = '';
    const righeNota = [];
    for (const p of String(note).split(/\s+/)) {
      if ((parola + ' ' + p).trim().length > 88) { righeNota.push(parola.trim()); parola = p; }
      else parola = (parola + ' ' + p).trim();
    }
    if (parola) righeNota.push(parola);
    for (const riga of righeNota.slice(0, 24)) {
      pagina.drawText(riga, { x: margine, y, size: 10, font, color: rgb(0.15, 0.15, 0.15) });
      y -= 14;
    }
  }
  pagina.drawText('Documento verificato con V6 Sign - sign-as-a-service', { x: margine, y: 56, size: 8, font, color: rgb(0.45, 0.45, 0.45) });
  return { ok: true, bytes: Buffer.from(await doc.save()) };
}

/* Revisione certificata: il professionista (pacchetto 'certificata') invia le
 * correzioni dei campi e la nota; il server ricompone il PDF con la pagina di
 * certificazione e sostituisce il byte del modello in libreria. */
async function handleRevisioneEsternaCertificata(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const v = richiesteRevisione.valida(payload && payload.token);
  if (!v.ok) return sendJson(res, 410, { ok: false, error: 'Richiesta di revisione ' + v.motivo });
  if (v.richiesta.pacchetto !== 'certificata') {
    return sendJson(res, 403, { ok: false, error: 'Questa revisione e" a pacchetto "giudizio": ammette solo il parere' });
  }
  const rec = modelStore.get(v.richiesta.modelloId);
  if (!rec) return sendJson(res, 404, { ok: false, error: 'Modello non piu" presente nella libreria' });
  const note = String((payload && payload.note) || '').trim().slice(0, 800);
  const campi = payload && payload.campi && typeof payload.campi === 'object' && !Array.isArray(payload.campi)
    ? payload.campi : null;
  if (!note && !campi) {
    return sendJson(res, 400, { ok: false, error: 'Servono le correzioni dei campi o la nota di revisione' });
  }
  const esito = await ricomponiDocumentoRevisionato({
    bytes: rec.bytes,
    nome: rec.name,
    professionista: v.richiesta.professionista,
    note,
    campi
  });
  if (!esito.ok) return sendJson(res, 503, { ok: false, error: esito.error });
  const aggiornato = modelStore.aggiornaBytes(rec.id, esito.bytes);
  if (!aggiornato) return sendJson(res, 400, { ok: false, error: 'Documento ricomposto non valido' });
  modelStore.setRevisione(rec.id, {
    esito: 'approvato',
    ruolo: v.richiesta.professionista.ruolo,
    nome: v.richiesta.professionista.nome,
    note: 'Revisione certificata' + (note ? ': ' + note : ''),
    pacchetto: 'certificata'
  });
  salvaIndiceModelli();
  richiesteRevisione.setEsito(v.richiesta.id, 'approvato');
  richiesteRevisione.segnaEseguita(v.richiesta.id);
  salvaRichiesteRevisione();
  revisioneWebhookAzienda(richiesteRevisione.get(v.richiesta.id), aggiornato, { pdfBase64: esito.bytes.toString('base64') });
  chatMod.scriviAudit(process.env, 'documenti', 'revisione-certificata', 'Revisione certificata di "' + aggiornato.name + '" da ' + v.richiesta.professionista.nome + ' (' + v.richiesta.professionista.ruolo + ')').catch(() => null);
  console.log('Portale professionista: revisione certificata di "' + aggiornato.name + '" (' + v.richiesta.professionista.nome + ')');
  return sendJson(res, 200, {
    ok: true,
    stato: 'approvato',
    certificata: true,
    modello: aggiornato,
    pdfBase64: esito.bytes.toString('base64')
  });
}

/* ─── API professionista (Bearer v6pr_…) ───
 * Il canale stabile del partner accanto al portale a token: elenco incarichi,
 * download del documento, parere e revisione certificata via REST. Ogni
 * azione segue le stesse regole del portale (scadenze, pacchetti, esiti) e
 * arriva come fonte 'api' nell'audit; l'azienda riceve lo stesso webhook. */
function proAuthOk(req, res) {
  const prof = professionistiStore.autentica(bearerToken(req));
  if (!prof) {
    sendJson(res, 401, { ok: false, error: 'Chiave API professionista mancante o non valida (Authorization: Bearer v6pr_…)' });
    return null;
  }
  return prof;
}

function vistaPro(richiesta) {
  return {
    id: richiesta.id,
    modelloId: richiesta.modelloId,
    pacchetto: richiesta.pacchetto || 'giudizio',
    prezzo: richiesta.prezzo || 0,
    stato: richiesta.stato,
    esito: richiesta.esito || null,
    creataIl: richiesta.creataIl,
    scadeIl: richiesta.scadeIl,
    eseguitaIl: richiesta.eseguitaIl || null,
    scaduta: richiesta.stato === 'in_attesa' && richiesta.scadeIl < Date.now(),
    azienda: richiesta.owner || null
  };
}

async function handleProRevisioni(req, res) {
  const prof = proAuthOk(req, res);
  if (!prof) return;
  const tutte = new URL(req.url, 'http://x').searchParams.get('tutte') === '1';
  const revisioni = richiesteRevisione.perProfessionista(prof.id)
    .filter((r) => tutte || (r.stato === 'in_attesa' && r.scadeIl >= Date.now()))
    .map(vistaPro);
  return sendJson(res, 200, { ok: true, professionista: { nome: prof.nome, ruolo: prof.ruolo }, revisioni });
}

/* L'incarico del professionista deve esistere, essere suo, in attesa e
 * dentro la scadenza: le stesse regole del token monouso del portale. */
function proRichiestaOk(req, res, prof, id) {
  const r = richiesteRevisione.get(id);
  if (!r || r.professionistaId !== prof.id) {
    sendJson(res, 404, { ok: false, error: 'Revisione non trovata tra i tuoi incarichi' });
    return null;
  }
  if (r.stato !== 'in_attesa') {
    sendJson(res, 410, { ok: false, error: 'Richiesta di revisione ' + (r.stato === 'eseguita' ? 'eseguita' : 'non valida') });
    return null;
  }
  if (r.scadeIl < Date.now()) {
    sendJson(res, 410, { ok: false, error: 'Richiesta di revisione scaduta' });
    return null;
  }
  return r;
}

async function handleProRevisionePdf(req, res, id) {
  const prof = proAuthOk(req, res);
  if (!prof) return;
  const r = proRichiestaOk(req, res, prof, id);
  if (!r) return;
  const rec = modelStore.get(r.modelloId);
  if (!rec || !rec.bytes) return sendJson(res, 404, { ok: false, error: 'Documento non più presente nella libreria' });
  const nome = invite.safePdfFilename(String(rec.name || 'documento').replace(/\.pdf$/i, '') + '.pdf');
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': rec.bytes.length,
    'Content-Disposition': 'attachment; filename="' + nome + '"',
    'Cache-Control': 'no-store'
  });
  return res.end(rec.bytes);
}

async function handleProRevisioneParere(req, res, id) {
  const prof = proAuthOk(req, res);
  if (!prof) return;
  const r = proRichiestaOk(req, res, prof, id);
  if (!r) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const aggiornato = modelStore.setRevisione(r.modelloId, {
    esito: payload && payload.esito,
    ruolo: r.professionista.ruolo,
    nome: r.professionista.nome,
    note: payload && payload.note
  });
  if (!aggiornato) return sendJson(res, 400, { ok: false, error: 'Parere non valido: serve esito (approvato/modifiche)' });
  salvaIndiceModelli();
  richiesteRevisione.setEsito(r.id, aggiornato.revisione.esito);
  richiesteRevisione.segnaEseguita(r.id);
  salvaRichiesteRevisione();
  revisioneWebhookAzienda(richiesteRevisione.get(r.id), aggiornato);
  audit.append(r.owner || prof.email, 'revisione-parere', { fonte: 'api', professionista: prof.nome, modello: aggiornato.name, esito: aggiornato.revisione.esito });
  console.log('API professionista: parere ' + aggiornato.stato + ' di "' + aggiornato.name + '" (' + prof.nome + ', via API)');
  return sendJson(res, 200, { ok: true, stato: aggiornato.stato });
}

async function handleProRevisioneCertificata(req, res, id) {
  const prof = proAuthOk(req, res);
  if (!prof) return;
  const r = proRichiestaOk(req, res, prof, id);
  if (!r) return;
  if (r.pacchetto !== 'certificata') {
    return sendJson(res, 403, { ok: false, error: 'Questa revisione e" a pacchetto "giudizio": ammette solo il parere' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const note = String((payload && payload.note) || '').trim().slice(0, 800);
  const campi = payload && payload.campi && typeof payload.campi === 'object' && !Array.isArray(payload.campi)
    ? payload.campi : null;
  if (!note && !campi) {
    return sendJson(res, 400, { ok: false, error: 'Servono le correzioni dei campi o la nota di revisione' });
  }
  const rec = modelStore.get(r.modelloId);
  if (!rec || !rec.bytes) return sendJson(res, 404, { ok: false, error: 'Documento non più presente nella libreria' });
  const esito = await ricomponiDocumentoRevisionato({ bytes: rec.bytes, nome: rec.name, professionista: r.professionista, note, campi });
  if (!esito.ok) return sendJson(res, 503, { ok: false, error: esito.error });
  const aggiornato = modelStore.aggiornaBytes(rec.id, esito.bytes);
  if (!aggiornato) return sendJson(res, 400, { ok: false, error: 'Documento ricomposto non valido' });
  modelStore.setRevisione(rec.id, {
    esito: 'approvato',
    ruolo: r.professionista.ruolo,
    nome: r.professionista.nome,
    note: 'Revisione certificata' + (note ? ': ' + note : ''),
    pacchetto: 'certificata'
  });
  salvaIndiceModelli();
  richiesteRevisione.setEsito(r.id, 'approvato');
  richiesteRevisione.segnaEseguita(r.id);
  salvaRichiesteRevisione();
  revisioneWebhookAzienda(richiesteRevisione.get(r.id), aggiornato, { pdfBase64: esito.bytes.toString('base64') });
  audit.append(r.owner || prof.email, 'revisione-certificata', { fonte: 'api', professionista: prof.nome, modello: aggiornato.name });
  console.log('API professionista: revisione certificata di "' + aggiornato.name + '" (' + prof.nome + ', via API)');
  return sendJson(res, 200, {
    ok: true,
    stato: 'approvato',
    certificata: true,
    modello: aggiornato,
    pdfBase64: esito.bytes.toString('base64')
  });
}

/* ─── Revisione professionale via API SaaS (aziende con piano adeguato) ───
 * Come Formanext: manda il suo modello a revisione senza passare dalla
 * dashboard. Gate sul piano (business/enterprise), smistamento al primo
 * professionista attivo del tipo scelto, modello creato in libreria a nome
 * dell'azienda, webhook firmati in entrata e in uscita. */
const REVISIONE_PIANI_OK = ['business', 'enterprise'];

function validateRevisioneApiInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Corpo della richiesta non valido' };
  }
  const tipo = String(raw.tipo || '').trim().toLowerCase();
  if (!invite.REVISIONE_RUOLI.includes(tipo)) {
    return { ok: false, error: 'Scegli a chi inviarla: tipo "avvocato" o "commercialista"' };
  }
  const pacchetto = invite.REVISIONE_PACCHETTI.includes(raw.pacchetto) ? raw.pacchetto : 'giudizio';
  const bytes = invite.decodePdfBase64(raw.pdfBase64);
  if (!bytes) {
    return { ok: false, error: 'pdfBase64 mancante o non è un PDF valido (max ' + Math.round(invite.PDF_MAX_BYTES / 1048576) + ' MB)' };
  }
  const name = String(raw.name || '').trim().slice(0, 120) || 'documento.pdf';
  let callbackUrl = null;
  const cb = String(raw.callbackUrl || '').trim();
  if (cb) {
    if (!/^https?:\/\/.+/.test(cb) || cb.length > saas.CALLBACK_MAX) {
      return { ok: false, error: 'callbackUrl non valido (http/https, max ' + saas.CALLBACK_MAX + ' caratteri)' };
    }
    callbackUrl = cb;
  }
  const idempotencyKey = String(raw.idempotencyKey || '').trim().slice(0, 128) || null;
  return { ok: true, tipo, pacchetto, bytes, name, callbackUrl, idempotencyKey };
}

function ownerPartner(auth) {
  const reg = saasRegistrazioni.get(auth.partnerId);
  return reg && reg.email ? String(reg.email).trim().toLowerCase() : ('partner:' + auth.partnerId);
}

function vistaAzienda(r, modello) {
  const out = {
    id: r.id,
    modelloId: r.modelloId,
    nome: modello ? modello.name : null,
    pacchetto: r.pacchetto || 'giudizio',
    prezzo: r.prezzo || 0,
    stato: r.stato,
    esito: r.esito || null,
    professionista: r.professionista ? { nome: r.professionista.nome, ruolo: r.professionista.ruolo } : null,
    creataIl: r.creataIl,
    scadeIl: r.scadeIl,
    eseguitaIl: r.eseguitaIl || null
  };
  return out;
}

async function handleSaasRevisioni(req, res) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  if (req.method === 'GET') {
    const owner = ownerPartner(auth);
    const revisioni = richiesteRevisione.perOwner(owner).map((r) => vistaAzienda(r, modelStore.get(r.modelloId)));
    return sendJson(res, 200, { ok: true, revisioni });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const v = validateRevisioneApiInput(payload);
  if (!v.ok) return sendJson(res, 400, { ok: false, error: v.error });
  const owner = ownerPartner(auth);
  /* Idempotenza prima di ogni regola: un retry con la stessa chiave deve
   * restituire la richiesta originale, non duplicare un incarico pagato. */
  if (v.idempotencyKey) {
    const gia = richiesteRevisione.perOwnerKey(owner, v.idempotencyKey);
    if (gia) return sendJson(res, 200, { ok: true, idempotente: true, richiesta: vistaAzienda(gia, modelStore.get(gia.modelloId)) });
  }
  const pianoNome = saasRegistrazioni.piano(auth.partnerId) || 'gratuita';
  if (!REVISIONE_PIANI_OK.includes(pianoNome)) {
    return sendJson(res, 403, { ok: false, error: 'Servizio a pagamento: la revisione professionale richiede il piano business o enterprise (piano attuale: ' + pianoNome + ')' });
  }
  const prof = professionistiStore.primoAttivo(v.tipo);
  if (!prof) {
    return sendJson(res, 503, { ok: false, error: 'Nessun ' + v.tipo + ' partner attivo: riprova più tardi' });
  }
  const salvato = modelStore.save(v.name, v.bytes, null, owner);
  if (!salvato.ok) return sendJson(res, 409, { ok: false, error: salvato.error });
  salvaIndiceModelli();
  const prezzi = sistemaPrezzi();
  const creata = richiesteRevisione.crea(salvato.modello.id, prof, null, {
    pacchetto: v.pacchetto,
    prezzo: (prezzi[v.pacchetto] && prezzi[v.pacchetto][prof.ruolo]) || 0,
    owner,
    callbackUrl: v.callbackUrl,
    idempotencyKey: v.idempotencyKey,
    fonte: 'api'
  });
  if (!creata.ok) return sendJson(res, 409, { ok: false, error: creata.error });
  salvaRichiesteRevisione();
  profWebhookDispatch(creata.richiesta, prof, 'incarico.creata', {
    nome: salvato.modello.name,
    azienda: owner,
    prezzo: creata.richiesta.prezzo,
    scadeIl: creata.richiesta.scadeIl,
    professionista: { nome: prof.nome, ruolo: prof.ruolo }
  });
  audit.append(owner, 'revisione-richiesta-api', { modello: salvato.modello.name, tipo: v.tipo, pacchetto: v.pacchetto, professionista: prof.nome });
  console.log('SaaS: revisione ' + v.pacchetto + ' richiesta via API da ' + owner + ' (' + salvato.modello.name + ' -> ' + prof.nome + ' ' + prof.ruolo + ')');
  return sendJson(res, 200, {
    ok: true,
    richiesta: vistaAzienda(creata.richiesta, salvato.modello),
    professionista: { ruolo: prof.ruolo }
  });
}

async function handleSaasRevisioneDettaglio(req, res, id) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  const owner = ownerPartner(auth);
  const r = richiesteRevisione.get(id);
  if (!r || r.owner !== owner) return sendJson(res, 404, { ok: false, error: 'Revisione non trovata' });
  const rec = modelStore.get(r.modelloId);
  const out = vistaAzienda(r, rec);
  if (r.stato === 'eseguita' && rec) {
    if (rec.revisione) {
      out.revisione = { esito: rec.revisione.esito, ruolo: rec.revisione.ruolo, nome: rec.revisione.nome, note: rec.revisione.note || null };
    }
    if ((r.pacchetto || 'giudizio') === 'certificata' && rec.bytes) {
      out.pdfBase64 = rec.bytes.toString('base64');
    }
  }
  return sendJson(res, 200, { ok: true, richiesta: out });
}

/* Webhook Stripe: firma sul corpo RAW (t in secondi), poi aggiorna il piano. */
async function handleStripeWebhook(req, res) {
  const segreto = process.env.STRIPE_WEBHOOK_SECRET;
  if (!segreto) return sendJson(res, 503, { ok: false, error: 'Stripe non configurato (manca STRIPE_WEBHOOK_SECRET)' });
  const corpoRaw = await readRawBody(req);
  const check = saas.verificaFirmaStripe(segreto, corpoRaw, req.headers['stripe-signature']);
  if (!check.ok) return sendJson(res, 400, { ok: false, error: 'Firma webhook non valida (' + check.reason + ')' });
  let evt;
  try {
    evt = JSON.parse(corpoRaw);
  } catch (_) {
    return sendJson(res, 400, { ok: false, error: 'Evento non leggibile' });
  }
  const obj = (evt && evt.data && evt.data.object) || {};
  if (evt.type === 'checkout.session.completed') {
    const partnerId = String(obj.client_reference_id || (obj.metadata && obj.metadata.partnerId) || '');
    const piano = obj.metadata && obj.metadata.piano;
    const aggiornato = partnerId && piano ? saasRegistrazioni.setPiano(partnerId, piano) : null;
    if (aggiornato) {
      salvaPartnerRegistrati();
      console.log('SaaS: piano di ' + partnerId + ' -> ' + aggiornato.piano + ' (Stripe)');
    } else {
      console.log('SaaS: checkout completato senza partner/piano riconosciuto');
    }
    return sendJson(res, 200, { ok: true, ricevuto: true });
  }
  if (evt.type === 'customer.subscription.deleted') {
    const partnerId = String((obj.metadata && obj.metadata.partnerId) || '');
    if (partnerId && saasRegistrazioni.setPiano(partnerId, 'gratuita')) {
      salvaPartnerRegistrati();
      console.log('SaaS: abbonamento annullato su Stripe, piano di ' + partnerId + ' -> gratuita');
    }
    return sendJson(res, 200, { ok: true, ricevuto: true });
  }
  return sendJson(res, 200, { ok: true, ricevuto: true });
}

async function handleGestionePartnerCheckout(req, res, partnerId) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const rec = saasRegistrazioni.list().find((p) => p.partnerId === partnerId);
  if (!rec) return sendJson(res, 404, { ok: false, error: 'Partner non trovato' });
  const origine = baseAppUrl(req) + '/dashboard';
  const esito = await stripeBilling.creaCheckout({
    piano: payload && payload.piano,
    partnerId,
    email: rec.email,
    successoUrl: origine,
    cancelUrl: origine
  });
  if (!esito.ok) return sendJson(res, esito.stato || 502, { ok: false, error: esito.error });
  console.log('SaaS: checkout ' + (payload && payload.piano) + ' aperto per ' + partnerId);
  return sendJson(res, 200, { ok: true, url: esito.url });
}

async function handleGestioneDocumentoFinale(req, res, sha) {
  if (!accessOk(req, res)) return;
  const doc = String(sha || '').toLowerCase();
  if (!/^[0-9a-f]{64}(\|v6env[a-f0-9]{4,32})?$/.test(doc)) {
    return sendJson(res, 400, { ok: false, error: 'Impronta documento non valida' });
  }
  if (isTenant(req)) {
    const envDoc = saasEnvelopes.byDoc(doc);
    if (!envDoc || !partnerIdsTenant(emailAzienda(req)).has(envDoc.partnerId)) {
      return sendJson(res, 404, { ok: false, error: 'Documento non trovato' });
    }
  }
  const fin = signedStore.getFinal(doc);
  if (!fin) {
    if (!signedStore.base(doc)) return sendJson(res, 404, { ok: false, error: 'Documento non trovato' });
    return sendJson(res, 409, { ok: false, error: 'Il documento finale non e\u2019 ancora assemblato: serve l\u2019ultima firma' });
  }
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': fin.bytes.length,
    'Content-Disposition': 'attachment; filename="documento-firmato.pdf"',
    'Cache-Control': 'no-store'
  });
  return res.end(fin.bytes);
}

/* ---------- Sign-as-a-Service (API partner) ----------
 * Le piattaforme terze aprono envelope di firma: un PDF + i firmatari. Il
 * server minta un invito interno per firmatario (stesso motore dell'azienda)
 * e restituisce i link di firma; la piattaforma li consegna ai suoi utenti.
 * Gli esiti arrivano via webhook firmato HMAC o si rileggono con GET. */

/* Nomi dei campi del PDF (pdf-lib): compilabili (testo/casella/scelta) e
 * campi firma. Le piattaforme via API li elencano con POST
 * /api/saas/v1/pdf/campi prima della create, cosi' le parti assegnate a ogni
 * firmatario usano nomi esatti e la create li valida. Ritorna null se il PDF
 * non e' leggibile (validazione fail-open, il PDF resta firmabile). */
async function campiPdf(bytes) {
  let pdfLib;
  try { pdfLib = require('pdf-lib'); } catch (_) { return { campi: [], firme: [], errore: 'lib' }; }
  try {
    const doc = await pdfLib.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const campi = [];
    const firme = [];
    for (const f of doc.getForm().getFields()) {
      const nome = f.getName();
      if (!nome) continue;
      const ctor = f.constructor.name;
      if (ctor === 'PDFTextField') campi.push({ nome, tipo: 'testo' });
      else if (ctor === 'PDFCheckBox') campi.push({ nome, tipo: 'casella' });
      else if (ctor === 'PDFDropdown' || ctor === 'PDFRadioGroup' || ctor === 'PDFOptionList') campi.push({ nome, tipo: 'scelta' });
      else firme.push(nome);
    }
    return { campi, firme };
  } catch (_) {
    return null;
  }
}

/* Ispezione dei campi del PDF per le piattaforme: nomi esatti dei campi
 * compilabili e dei campi firma, da usare come parti dei firmatari. */
async function handleSaasPdfCampi(req, res) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  let bytes = null;
  try {
    const buf = Buffer.from(String((payload && payload.pdfBase64) || ''), 'base64');
    if (buf.length > 0 && buf.length <= 15 * 1024 * 1024 && buf.slice(0, 5).toString('latin1') === '%PDF-') bytes = buf;
  } catch (_) { /* non decodificabile */ }
  if (!bytes) return sendJson(res, 400, { ok: false, error: 'PDF mancante, non decodificabile o oltre il limite di 15 MB' });
  const analisi = await campiPdf(bytes);
  if (!analisi) return sendJson(res, 400, { ok: false, error: 'PDF non leggibile: non e\u2019 un PDF valido o non ha una struttura leggibile' });
  if (analisi.errore === 'lib') return sendJson(res, 503, { ok: false, error: 'Lettura PDF non disponibile sul server (pdf-lib assente)' });
  return sendJson(res, 200, { ok: true, campi: analisi.campi, firme: analisi.firme });
}

/* Mappatura salvata delle parti (una sola volta per modello): la mappa resta
 * legata all'impronta del PDF dell'azienda; alla create bastano i firmatari
 * in ordine e i campi si applicano da soli. */
async function handleSaasPdfParti(req, res) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  if (req.method === 'GET') {
    const docSha = String(new URL(req.url, 'http://x').searchParams.get('docSha256') || '').toLowerCase();
    const mappa = /^[a-f0-9]{8,64}$/.test(docSha) ? saasMappaParti.get(auth.partnerId, docSha) : null;
    if (!mappa) return sendJson(res, 404, { ok: false, error: 'Nessuna mappatura salvata per questo PDF' });
    return sendJson(res, 200, { ok: true, docSha256: mappa.docSha256, numeroParti: mappa.parti.length, parti: mappa.parti });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  let bytes = null;
  try {
    const buf = Buffer.from(String((payload && payload.pdfBase64) || ''), 'base64');
    if (buf.length > 0 && buf.length <= 15 * 1024 * 1024 && buf.slice(0, 5).toString('latin1') === '%PDF-') bytes = buf;
  } catch (_) { /* non decodificabile */ }
  if (!bytes) return sendJson(res, 400, { ok: false, error: 'PDF mancante, non decodificabile o oltre il limite di 15 MB' });
  const analisi = await campiPdf(bytes);
  if (!analisi || analisi.errore) return sendJson(res, 400, { ok: false, error: 'PDF non leggibile: la mappatura va fatta su un PDF con struttura leggibile' });
  const partiIn = payload && payload.parti;
  if (!Array.isArray(partiIn) || !partiIn.length || partiIn.length > saas.SIGNERS_MAX) {
    return sendJson(res, 400, { ok: false, error: 'Da 1 a ' + saas.SIGNERS_MAX + ' parti richieste (una per posizione di firma)' });
  }
  const validi = new Set(analisi.campi.map((c) => c.nome).concat(analisi.firme));
  for (const p of partiIn) {
    const campi = Array.isArray(p && p.campi) ? p.campi : [];
    const firme = Array.isArray(p && p.firme) ? p.firme : [];
    if (!campi.length && !firme.length) return sendJson(res, 400, { ok: false, error: 'Ogni parte deve avere almeno un campo (compilazione, firma o aree firma)' });
    for (const c of campi) {
      if (String(c).toLowerCase() === 'firma' || validi.has(String(c).trim())) continue;
      return sendJson(res, 400, { ok: false, error: 'Campo non presente nel PDF: "' + String(c).slice(0, 60) + '". Elenca i campi esatti con POST /api/saas/v1/pdf/campi' });
    }
  }
  const mappa = saasMappaParti.salva(auth.partnerId, saas.sha256hex(bytes), partiIn);
  if (!mappa) return sendJson(res, 400, { ok: false, error: 'Mappatura non valida' });
  salvaMappaParti();
  console.log('SaaS: mappatura parti salvata per ' + auth.partnerId + ' (' + mappa.docSha256.slice(0, 8) + ', ' + mappa.parti.length + ' parti)');
  return sendJson(res, 200, { ok: true, docSha256: mappa.docSha256, numeroParti: mappa.parti.length, parti: mappa.parti });
}

async function handleSaasCreate(req, res) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Motore di firma non configurato sul server (manca APP_TOKEN_SECRET)' });
  }
  const v = saas.validateEnvelopeInput(payload);
  if (!v.ok) return sendJson(res, 400, { ok: false, error: v.error });
  /* Ereditarieta' del callbackUrl: la piattaforma lo registra una volta sola
   * alla registrazione e ogni envelope riceve i webhook senza ripeterlo;
   * un callbackUrl esplicito nella create resta un override. */
  if (!v.callbackUrl) {
    const reg = saasRegistrazioni.get(auth.partnerId);
    if (reg && reg.callbackUrl) v.callbackUrl = reg.callbackUrl;
  }
  /* L'idempotenza viene prima di ogni altra regola: un retry con la stessa
   * chiave deve restituire l'envelope originale, non un errore di validazione
   * calcolato sul body ripetuto. */
  const giaEsiste = saasEnvelopes.findByKey(auth.partnerId, v.idempotencyKey);
  if (giaEsiste) return sendJson(res, 200, { ok: true, idempotente: true, envelope: giaEsiste });
  /* Mappatura salvata: lo stesso modello con le parti gia' legate al PDF non
   * richiede i campi alla create — bastano i firmatari in ordine di firma. */
  if (!v.parti) {
    const mappa = saasMappaParti.get(auth.partnerId, v.docSha256);
    if (mappa) {
      if (v.signers.length !== mappa.parti.length) {
        return sendJson(res, 400, { ok: false, error: 'Il modello ha ' + mappa.parti.length + ' parti salvate: indica ' + mappa.parti.length + ' firmatari in ordine di firma' });
      }
      v.parti = mappa.parti.map((p, i) => ({ email: v.signers[i], campi: p.campi, firme: p.firme }));
    }
  }
  /* Parti con nomi esatti: ogni campo assegnato deve esistere nel PDF, altrimenti
   * la parte resterebbe silenziosamente senza lavoro. Il nome della libreria e'
   * la verita'; 'firma' resta il valore generico per la sola firma. */
  if (v.parti) {
    const analisi = await campiPdf(v.bytes);
    if (analisi && !analisi.errore) {
      const validi = new Set(analisi.campi.map((c) => c.nome).concat(analisi.firme));
      for (const p of v.parti) {
        for (const c of p.campi) {
          if (c.toLowerCase() === 'firma' || validi.has(c)) continue;
          return sendJson(res, 400, { ok: false, error: 'Campo non presente nel PDF: "' + c + '". Elenca i campi esatti con POST /api/saas/v1/pdf/campi' });
        }
      }
    }
  }
  /* Quota del piano (finestra mobile): gratuita = 2 envelope/settimana. */
  const pianoNome = saasRegistrazioni.piano(auth.partnerId) || 'enterprise';
  const piano = saas.PIANI[pianoNome] || saas.PIANI.enterprise;
  if (v.signers.length > piano.firmatariMax) {
    return sendJson(res, 403, { ok: false, error: 'Piano ' + piano.nome + ': massimo ' + piano.firmatariMax + ' firmatari per envelope (richiesti ' + v.signers.length + ')' });
  }
  if (piano.envelopeSettimana > 0 || piano.envelopeMese > 0) {
    const daTs = Date.now() - (piano.envelopeSettimana > 0 ? 7 : 30) * 86400000;
    const limite = piano.envelopeSettimana > 0 ? piano.envelopeSettimana : piano.envelopeMese;
    /* Quota per azienda, non per singola chiave: due chiavi gratuite non
     * raddoppiano la quota, e contano anche le firme inviate dal menu. */
    const recPartner = saasRegistrazioni.get(auth.partnerId);
    const emailPartner = recPartner ? String(recPartner.email || '').trim().toLowerCase() : '';
    const usate = emailPartner
      ? saas.conteggioFirmeAzienda(saasRegistrazioni.list(), saasEnvelopes, emailPartner, daTs, partnerIdAzienda(emailPartner))
      : saasEnvelopes.conteggioPeriodo(auth.partnerId, daTs);
    if (usate >= limite) {
      const periodo = piano.envelopeSettimana > 0 ? 'settimana' : 'mese';
      return sendJson(res, 429, { ok: false, error: 'Piano ' + piano.nome + ': ' + limite + ' envelope a ' + periodo + ' esaurite. Passa a un piano superiore.' });
    }
  }
  const tokens = {};
  const jtis = {};
  const urls = {};
  const parti = v.parti || null;
  const totale = v.signers.length;
  const campiByEmail = {};
  if (parti) for (const p of parti) campiByEmail[p.email] = p.campi;
  const avvisoSeq = (i) => (parti && totale > 1
    ? (i === 0
      ? 'Sei il firmatario 1 di ' + totale + ': firmi per prima, le altre parti firmano dopo di te.'
      : 'Sei il firmatario ' + (i + 1) + ' di ' + totale + ': puoi firmare solo DOPO che le parti precedenti hanno firmato.')
    : '');
  /* Lo stesso modello (stesso docSha) puo' avere tante envelope in parallelo:
   * il ciclo firma di OGNI envelope gira sotto la sua chiave di storage, non
   * sotto l'impronta condivisa (firme, gate d'ordine, finale e webhook
   * restano separati). Il menu usa invece l'impronta pura. */
  const envIdPre = crypto.randomBytes(8).toString('hex');
  const docChiave = v.docSha256 + '|v6env' + envIdPre;
  signedStore.putBase(docChiave, v.bytes, Date.now() + v.days * 86400000, { name: v.name, totale, codice: v.codice });
  salvaDocFirmato(docChiave);
  /* I bytes dell'invito devono stare in RAM e su disco sotto il jti vero di
   * OGNI firmatario: il vecchio fallback scriveva solo il primo token, sotto
   * il segmento base64 del payload (nome file oltre i 255 caratteri, quindi
   * mai scritto) e ogni apertura firmatario finiva in 404. */
  for (let i = 0; i < totale; i++) {
    const email = v.signers[i];
    const minted = invite.mintInviteToken({
      secret: APP_TOKEN_SECRET,
      doc: docChiave,
      name: v.name,
      to: email,
      fields: parti ? parti[i].campi : ['firma'],
      firme: parti ? parti[i].firme : undefined,
      days: v.days,
      seq: parti && i > 0 ? i + 1 : undefined,
      signers: totale
    });
    inviteStore.save(minted.jti, v.bytes, minted.exp);
    persist.salvaBufferAtomicoCifrato(inviteFileName(minted.jti), v.bytes);
    tokens[email] = minted.token;
    jtis[email] = minted.jti;
    urls[email] = invite.inviteLink(minted.token);
  }
  /* sendInvites: la piattaforma sceglie se sono V6 a recapitare gli inviti
   * ai firmatari via email o se li consegna lei stessa coi link della
   * risposta. Il codice email e' il canale autentico: il link resta valido
   * comunque venga recapitato. */
  if (v.sendInvites) {
    if (!EMAIL_READY) {
      return sendJson(res, 503, { ok: false, error: 'sendInvites richiede l\'invio email configurato sul server (SMTP): consegna tu i link oppure configura l\'email' });
    }
    const expInviti = Date.now() + v.days * 86400000;
    for (let i = 0; i < totale; i++) {
      const email = v.signers[i];
      const nota = avvisoSeq(i);
      const destinatariaRegistrata = !!emailRegistrata(email);
      if (destinatariaRegistrata) {
        invitiArrivo.save(email, { jti: jtis[email], token: tokens[email], nome: v.name, mittente: '', exp: expInviti, seq: parti && i > 0 ? i + 1 : 1, totale });
      }
      try {
        await sendEmail({
          from: SMTP_FROM,
          to: email,
          subject: 'Invito alla firma \u2014 ' + v.name,
          text: invite.inviteEmailText({ name: v.name, token: tokens[email], exp: expInviti, note: nota, company: '', dash: destinatariaRegistrata }),
          html: invite.inviteEmailHtml({ name: v.name, token: tokens[email], exp: expInviti, note: nota, company: '', dash: destinatariaRegistrata })
        });
      } catch (err) {
        if (destinatariaRegistrata) invitiArrivo.rimuovi(jtis[email]);
        return sendJson(res, 502, { ok: false, error: 'Invio email di invito fallito a ' + email + ': ' + err.message });
      }
    }
    console.log('SaaS: inviti email inviati a ' + v.signers.length + ' firmatari per ' + v.name);
  }
  const created = saasEnvelopes.create(v, { partnerId: auth.partnerId, tokens, urls, campiByEmail, id: envIdPre, docKey: docChiave });
  if (!created.ok) return sendJson(res, 409, { ok: false, error: created.error });
  salvaEnvelopes();
  saasWebhookDispatch(created.envelope, 'envelope.creata');
  console.log('SaaS: envelope ' + created.envelope.id + ' creata da ' + auth.partnerId + ' (' + v.signers.length + ' firmatari, ' + v.name + ')');
  return sendJson(res, 200, {
    ok: true,
    envelope: created.envelope,
    signers: v.signers.map((email, i) => Object.assign(
      { email, url: urls[email] },
      parti ? { campi: parti[i].campi } : {}
    ))
  });
}

async function handleSaasStatus(req, res, id) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  const env = saasEnvelopes.get(id);
  if (!env || env.partnerId !== auth.partnerId) return sendJson(res, 404, { ok: false, error: 'Envelope non trovata' });
  return sendJson(res, 200, { ok: true, envelope: env });
}

/* Il PDF finale firmato (col certificato) per la piattaforma: scaricabile
 * via API quando l'envelope e' completa, quante volte serve. */
async function handleSaasDocumento(req, res, id) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  const env = saasEnvelopes.get(id);
  if (!env || env.partnerId !== auth.partnerId) return sendJson(res, 404, { ok: false, error: 'Envelope non trovata' });
  if (env.status !== 'completa') {
    return sendJson(res, 409, { ok: false, error: 'Documento non ancora completo: scaricabile quando tutti i firmatari hanno firmato' });
  }
  const fin = signedStore.getFinal(env.docKey || env.docSha256);
  if (!fin || !fin.bytes) {
    return sendJson(res, 409, { ok: false, error: 'Il documento finale non e\u2019 ancora assemblato: riprova tra poco' });
  }
  const nome = invite.safePdfFilename(String(env.name || 'documento').replace(/\.pdf$/i, '') + '-firmato.pdf');
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': fin.bytes.length,
    'Content-Disposition': 'attachment; filename="' + nome + '"',
    'Cache-Control': 'no-store'
  });
  return res.end(fin.bytes);
}

/* Registrazione self-service: la chiave API e il webhook secret tornano in
 * chiaro SOLO in questa risposta (poi resta solo l'hash sul server). */
async function handleSaasRegistrazione(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const v = saas.validateRegistrazioneInput(payload);
  if (!v.ok) return sendJson(res, 400, { ok: false, error: v.error });
  if (chiaviGratuitaAttive(v.email) >= saas.CHIAVI_MAX_GRATUITA) {
    return sendJson(res, 403, { ok: false, error: 'Piano gratuita: massimo ' + saas.CHIAVI_MAX_GRATUITA + ' chiavi API. Passa a un piano superiore per crearne altre.' });
  }
  /* La registrazione crea l'account azienda SENZA chiavi: le chiavi API le
   * attiva il titolare dalla sua dashboard (sezione Le mie API) quando gli
   * servono davvero, e le vede una sola volta lì. */
  const reg = saasRegistrazioni.richiedi(v, clientIp(req), null);
  if (!reg.ok) return sendJson(res, 429, { ok: false, error: reg.error });
  salvaPartnerRegistrati();
  console.log('SaaS: nuovo partner registrato "' + reg.partner.azienda + '" (' + reg.partner.partnerId + ', chiavi da attivare)');
  audit.append(reg.partner.email, 'registrazione-azienda', { partnerId: reg.partner.partnerId, azienda: reg.partner.azienda, piano: reg.partner.piano || 'gratuita' });
  /* Conferma di registrazione (best-effort): nessuna chiave via email, solo
   * le istruzioni per entrare nella propria dashboard aziendale. */
  if (EMAIL_READY) {
    try {
      await sendEmail({
        from: SMTP_FROM,
        to: reg.partner.email,
        subject: 'V6 Sign \u2014 piano gratuito attivo per ' + reg.partner.azienda,
        text: 'Benvenuto in V6 Sign, ' + reg.partner.azienda + '.\n\n'
          + 'Il piano gratuito e attivo: 2 envelope a settimana, 1 firmatario per envelope, fino a 2 chiavi API.\n'
          + 'Quando vuoi usare le API: entra nella tua dashboard aziendale e, nella sezione Le mie API,\n'
          + 'premi Attiva le API. Le chiavi ti vengono mostrate una sola volta: conservale in un posto sicuro.\n\n'
          + 'Per entrare nella tua dashboard aziendale (documenti, quota, chiavi): apri /myv6sign,\n'
          + 'scegli "Accedi con email", inserisci ' + reg.partner.email + ' e usa il codice che riceverai.\n\n'
          + 'Documentazione API: /docs/SIGN-AS-A-SERVICE.md\n'
      });
    } catch (err) {
      console.error('Email conferma registrazione fallita:', err.message);
    }
  }
  return sendJson(res, 200, {
    ok: true,
    partnerId: reg.partner.partnerId,
    azienda: reg.partner.azienda,
    chiavi: 'da_attivare',
    attivazione: 'Accedi alla dashboard aziendale e premi "Attiva le API" nella sezione Le mie API',
    piano: reg.partner.piano || 'gratuita',
    endpoint: '/api/saas/v1/envelopes',
    docs: '/docs/SIGN-AS-A-SERVICE.md'
  });
}

/* Le API dell'azienda che ha effettuato l'accesso (non il registro di tutte
 * le piattaforme, quello resta nella console classica): chiavi emesse con
 * l'email aziendale, piano, quota envelope usata nella finestra corrente. */

/* Identificativo sintetico per le envelope inviate dal menu della dashboard:
 * non passano da una chiave API ma consumano la stessa quota dell'azienda. */
function partnerIdAzienda(email) {
  return 'azienda:' + String(email || '').trim().toLowerCase();
}

/* Chiavi attive = registrazioni CON chiavi: la registrazione pubblica nasce
 * senza chiavi e non occupa il tetto del piano gratuito finché il titolare
 * non le attiva dalla sua dashboard. */
function chiaviGratuitaAttive(email) {
  const mail = String(email || '').trim().toLowerCase();
  return saasRegistrazioni.list().filter((r) => String(r.email || '').trim().toLowerCase() === mail
    && r.piano === 'gratuita' && r.stato === 'attiva' && r.keyHash).length;
}

/* Quota dell'azienda: firme delle sue chiavi API + firme inviate dal menu. */
function usoQuotaAzienda(email) {
  const registrazioni = saasRegistrazioni.list();
  const pianoNome = saas.pianoMigliore(registrazioni, email);
  const p = saas.PIANI[pianoNome] || saas.PIANI.gratuita;
  const ora = Date.now();
  const menuPartnerId = partnerIdAzienda(email);
  return {
    piano: pianoNome,
    settimana: { usate: saas.conteggioFirmeAzienda(registrazioni, saasEnvelopes, email, ora - 7 * 86400000, menuPartnerId), limite: p.envelopeSettimana },
    mese: { usate: saas.conteggioFirmeAzienda(registrazioni, saasEnvelopes, email, ora - 30 * 86400000, menuPartnerId), limite: p.envelopeMese },
    firmatariMax: p.firmatariMax
  };
}

async function handleGestioneLeMieApi(req, res) {
  if (!accessOk(req, res)) return;
  /* Le chiavi sono quelle dell'azienda che ha effettuato l'accesso: per il
   * tenant l'email del suo token, per l'operatore quella configurata. */
  const mailAzienda = emailAzienda(req);
  if (!mailAzienda) {
    return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server (manca APP_LOGIN_EMAIL)' });
  }
  if (req.method === 'GET') {
    const quota = usoQuotaAzienda(mailAzienda);
    const mie = saasRegistrazioni.list()
      .filter((r) => String(r.email || '').trim().toLowerCase() === mailAzienda)
      .map((r) => {
        const copia = Object.assign({}, r);
        delete copia.keyHash;
        copia.chiaviAttive = !!r.keyHash;
        copia.chiave = r.keyHash ? 'v6sk_' + r.keyHash.slice(0, 8) + '\u2026' : '';
        copia.uso = quota;
        return copia;
      });
    return sendJson(res, 200, {
      ok: true,
      email: mailAzienda,
      piani: saas.PIANI,
      chiaviMax: { gratuita: saas.CHIAVI_MAX_GRATUITA },
      quota,
      mie
    });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const v = saas.validateRegistrazioneInput({
    azienda: String((payload && payload.azienda) || 'V6 Impresa').trim(),
    email: mailAzienda
  });
  if (!v.ok) return sendJson(res, 400, { ok: false, error: v.error });
  if (chiaviGratuitaAttive(mailAzienda) >= saas.CHIAVI_MAX_GRATUITA) {
    return sendJson(res, 403, { ok: false, error: 'Piano gratuita: massimo ' + saas.CHIAVI_MAX_GRATUITA + ' chiavi API. Passa a un piano superiore per crearne altre.' });
  }
  const chiavi = saas.generaChiavi();
  /* Se l'email ha una registrazione ancora senza chiavi (la registrazione
   * pubblica crea l'account disattivato), la attiviamo: stesso partnerId,
   * nessun doppione nel registro e nella quota. */
  const daAttivare = saasRegistrazioni.list().find((r) => String(r.email || '').trim().toLowerCase() === mailAzienda
    && r.stato === 'attiva' && !r.keyHash);
  let partner;
  if (daAttivare) {
    partner = saasRegistrazioni.attivaChiavi(daAttivare.partnerId, chiavi);
    if (!partner) return sendJson(res, 500, { ok: false, error: 'Attivazione non riuscita' });
    console.log('Gestione: chiave API attivata per ' + mailAzienda + ' "' + partner.azienda + '" (' + partner.partnerId + ')');
    audit.append(mailAzienda, 'chiave-creata', { partnerId: partner.partnerId, azienda: partner.azienda, attivazione: true });
  } else {
    const reg = saasRegistrazioni.richiedi(v, clientIp(req), chiavi);
    if (!reg.ok) return sendJson(res, 429, { ok: false, error: reg.error });
    partner = reg.partner;
    console.log('Gestione: nuova chiave API per ' + mailAzienda + ' "' + partner.azienda + '" (' + partner.partnerId + ')');
    audit.append(mailAzienda, 'chiave-creata', { partnerId: partner.partnerId, azienda: partner.azienda });
  }
  const aggiunto = saasPartners.add({ id: partner.partnerId, keyHash: partner.keyHash, webhookSecret: partner.webhookSecret });
  if (!aggiunto.ok) return sendJson(res, 409, { ok: false, error: aggiunto.error });
  salvaPartnerRegistrati();
  return sendJson(res, 200, {
    ok: true,
    partnerId: partner.partnerId,
    azienda: partner.azienda,
    apiKey: chiavi.apiKey,
    webhookSecret: chiavi.webhookSecret,
    piano: partner.piano || 'gratuita',
    endpoint: '/api/saas/v1/envelopes',
    docs: '/docs/SIGN-AS-A-SERVICE.md'
  });
}

/* Invio documento in firma dalla dashboard aziendale: stesso motore a parti
 * della chat (parti ordinate, campi per parte, gate d'ordine), autenticato
 * col lucchetto della gestione. La parte "io" e' l'email aziendale. */
async function handleGestioneDocumentiInvia(req, res) {
  if (!accessOk(req, res)) return;
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  if (!EMAIL_READY) {
    return sendJson(res, 503, { ok: false, error: 'Invio email non configurato sul server' });
  }
  const miaEmail = emailAzienda(req);
  if (!miaEmail) {
    return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server (manca APP_LOGIN_EMAIL): serve per la tua parte di firma' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const nomi = (v) => (Array.isArray(v) ? v
    .filter((x) => typeof x === 'string' && x.trim())
    .map((x) => x.trim().slice(0, 120))
    .slice(0, 60) : []);
  const parti = (Array.isArray(payload && payload.parti) ? payload.parti : []).map((p) => {
    const io = !!(p && (p.io === true || String((p && p.email) || '').trim().toLowerCase() === 'io'));
    return {
      email: io ? miaEmail : String((p && p.email) || '').trim().toLowerCase(),
      campi: nomi(p && p.campi),
      firme: invite.normalizzaFirme(p && p.firme),
      identita: !!(p && p.identita === true)
    };
  });
  if (!parti.length || parti.length > invite.SEQ_MAX) {
    return sendJson(res, 400, { ok: false, error: 'Da 1 a ' + invite.SEQ_MAX + ' parti alla firma' });
  }
  for (const p of parti) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) {
      return sendJson(res, 400, { ok: false, error: 'Email non valida tra le parti: ' + (p.email || '(vuota)') });
    }
    if (!p.campi.length && !p.firme.length) {
      return sendJson(res, 400, { ok: false, error: 'La parte ' + p.email + ' non ha campi assegnati (compilazione, firma o aree firma)' });
    }
  }
  const viste = new Set(parti.map((p) => p.email));
  if (viste.size !== parti.length) {
    return sendJson(res, 400, { ok: false, error: 'Email doppie tra le parti: ogni parte deve avere la sua email' });
  }
  let bytes;
  try {
    bytes = invite.decodePdfBase64(String((payload && payload.pdfBase64) || ''));
  } catch (_) {
    bytes = Buffer.alloc(0);
  }
  if (!bytes || !bytes.length) {
    return sendJson(res, 400, { ok: false, error: 'PDF mancante o non valido' });
  }
  /* La quota del piano vale anche per le firme inviate dal menu: si conteggiano
   * insieme a quelle delle chiavi API dell'azienda (stessa finestra mobile). */
  const pianoNome = saas.pianoMigliore(saasRegistrazioni.list(), miaEmail);
  const piano = saas.PIANI[pianoNome] || saas.PIANI.gratuita;
  if (parti.length > piano.firmatariMax) {
    return sendJson(res, 403, { ok: false, error: 'Piano ' + piano.nome + ': massimo ' + piano.firmatariMax + ' firmatari per envelope (richiesti ' + parti.length + ')' });
  }
  if (piano.envelopeSettimana > 0 || piano.envelopeMese > 0) {
    const daTs = Date.now() - (piano.envelopeSettimana > 0 ? 7 : 30) * 86400000;
    const limite = piano.envelopeSettimana > 0 ? piano.envelopeSettimana : piano.envelopeMese;
    const usate = saas.conteggioFirmeAzienda(saasRegistrazioni.list(), saasEnvelopes, miaEmail, daTs, partnerIdAzienda(miaEmail));
    if (usate >= limite) {
      const periodo = piano.envelopeSettimana > 0 ? 'settimana' : 'mese';
      return sendJson(res, 429, { ok: false, error: 'Piano ' + piano.nome + ': ' + limite + ' envelope a ' + periodo + ' esaurite (conteggiate con le firme delle tue chiavi API). Passa a un piano superiore.' });
    }
  }
  /* Revisione professionale: se il documento nasce da un modello della
   * libreria revisionato dal partner (avvocato/commercialista), la pagina
   * di certificato del documento firmato lo riporta. */
  let revisione = null;
  const modelloId = String((payload && payload.modelloId) || '').trim();
  if (modelloId) {
    const mod = modelStore.get(modelloId);
    if (mod && !modelloAltro(req, mod) && mod.revisione && mod.revisione.esito === 'approvato') {
      revisione = mod.revisione;
    }
  }
  const conCampioni = payload && payload.campioni === true && Object.keys(campioniDi(miaEmail)).length > 0;
  const esito = await inviaDocumentoPerParti({ bytes, nome: payload && payload.nome, giorni: payload && payload.giorni, nota: payload && payload.nota, codice: payload && payload.codice, parti, revisione, campioni: conCampioni, mittente: miaEmail });
  if (!esito.ok) return sendJson(res, esito.stato, { ok: false, error: esito.error });
  /* Le firme dal menu entrano nel registro SaaS con partnerId sintetico
   * dell'azienda: cosi' consumano la stessa quota delle chiavi API. */
  const registro = saasEnvelopes.create({
    name: esito.nome,
    docSha256: esito.sha,
    callbackUrl: '',
    idempotencyKey: '',
    days: esito.giorni,
    signers: parti.map((p) => p.email)
  }, { partnerId: partnerIdAzienda(miaEmail) });
  if (registro.ok) salvaEnvelopes();
  chatMod.scriviAudit(process.env, 'documenti', 'gestione', 'Documento inviato alla firma dalla dashboard: ' + esito.nome + ' per ' + esito.totale + ' parti (' + parti.map((p) => p.email).join(', ') + ')').catch(() => null);
  return sendJson(res, 200, esito);
}

/* Firma diretta dall'azienda, senza invito né email agli altri: dal wizard
 * della dashboard il PDF arriva qui con le aree firma posizionate e la firma
 * (disegnata ora o campione salvato dell'azienda) e il server appone le
 * firme, la pagina di certificato (stesso modulo degli inviti), chiede la
 * marca temporale e registra il certificato nel registro pubblico. Il
 * documento finale torna alla dashboard come base64. */
async function handleAutoFirmaDocumenti(req, res) {
  if (!accessOk(req, res)) return;
  const miaEmail = emailAzienda(req);
  if (!miaEmail) {
    return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server (manca APP_LOGIN_EMAIL)' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  let bytes;
  try {
    bytes = invite.decodePdfBase64(String((payload && payload.pdfBase64) || ''));
  } catch (_) {
    bytes = null;
  }
  if (!bytes || !bytes.length) {
    return sendJson(res, 400, { ok: false, error: 'PDF mancante o non valido' });
  }
  const firme = invite.normalizzaFirme(payload && payload.firme);
  if (!firme.length) {
    return sendJson(res, 400, { ok: false, error: 'Nessuna area firma: clicca sul documento dove deve finire la firma dell\u2019azienda' });
  }
  let png;
  const pngBase64 = String((payload && payload.firmaPngBase64) || '').trim();
  if (pngBase64) {
    try {
      png = Buffer.from(pngBase64, 'base64');
    } catch (_) {
      png = null;
    }
    if (!png || !png.length || png.length > invite.PNG_MAX_BYTES || png[0] !== 0x89) {
      return sendJson(res, 400, { ok: false, error: 'Firma disegnata non valida (PNG richiesto)' });
    }
  } else {
    const tipoCampione = ['firma', 'iniziali', 'timbro'].includes(String(payload && payload.campione)) ? String(payload.campione) : 'firma';
    const campione = campioniDi(miaEmail)[tipoCampione];
    if (!campione) {
      return sendJson(res, 400, { ok: false, error: 'Nessuna firma disponibile: disegna la firma nel wizard o salva un campione firma nelle Impostazioni' });
    }
    png = Buffer.from(campione, 'base64');
  }
  const nome = invite.safePdfFilename(String((payload && payload.nome) || 'documento.pdf'));
  const codice = String((payload && payload.codice) || '').trim().slice(0, 80);
  let pdfLib;
  try {
    pdfLib = require('pdf-lib');
  } catch (_) {
    return sendJson(res, 503, { ok: false, error: 'pdf-lib non installata sul server' });
  }
  const { StandardFonts, rgb } = pdfLib;
  let doc;
  try {
    doc = await pdfLib.PDFDocument.load(bytes, { ignoreEncryption: true });
  } catch (_) {
    return sendJson(res, 400, { ok: false, error: 'PDF non leggibile dal server' });
  }
  const font = await doc.embedFont(StandardFonts.Helvetica);
  let img;
  try {
    img = await doc.embedPng(png);
  } catch (_) {
    return sendJson(res, 400, { ok: false, error: 'Firma non valida: serve un PNG' });
  }
  const adesso = Date.now();
  const stampData = new Date(adesso).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  for (const f of firme) {
    const pagina = doc.getPages()[f.p];
    if (!pagina) continue;
    const pad = Math.max(Math.min(f.w, f.h) * 0.06, 1);
    pagina.drawImage(img, { x: f.x + pad, y: f.y + pad, width: Math.max(f.w - pad * 2, 1), height: Math.max(f.h - pad * 2, 1) });
    pagina.drawText('Firmato elettronicamente con V6 Sign - ' + miaEmail + ' - ' + stampData, {
      x: 40, y: 24, size: 7.5, font, color: rgb(0.45, 0.45, 0.55)
    });
  }
  const finalBytes = Buffer.from(await doc.save());
  const signedSha = crypto.createHash('sha256').update(finalBytes).digest('hex');
  let tsaInfo = null;
  let tsaNota = { tipo: 'non-richiesto' };
  if (tsa.urlTsa(configurazioneTsa())) {
    try {
      const t = await tsa.richiediTimestamp(finalBytes, null, configurazioneTsa());
      if (t.ok) {
        tsaInfo = { tsaUrl: t.tsaUrl, at: adesso, tsr: t.tsr.toString('base64') };
        tsaNota = { tipo: 'ottenuto', tsaUrl: t.tsaUrl, qualificata: tsa.qualificata(configurazioneTsa()) };
      } else {
        tsaNota = { tipo: 'rifiutato', motivo: t.reason };
      }
    } catch (e) {
      tsaNota = { tipo: 'fallito', motivo: e.message };
    }
  }
  const reg = partnerDiEmailDepositi(miaEmail)[0] || null;
  const nomeAzienda = (impostazioniDi(miaEmail).nome) || (reg && reg.azienda) || miaEmail;
  const certificato = await certificatoPagina.aggiungiPaginaCertificato({
    doc,
    pdfLib,
    docName: nome,
    codice,
    signedSha,
    eventi: [{
      n: 1,
      name: nomeAzienda,
      email: miaEmail,
      signed_at: new Date(adesso).toISOString(),
      method: 'firma-elettronica',
      ip: clientIp(req)
    }],
    tsaInfo,
    tsaNota,
    baseUrl: basePubblico()
  });
  const outBytes = Buffer.from(await doc.save());
  salvaCertificatoRilasciato({
    tipo: 'firma', cid: certificato.cid, root: certificato.root, issued: certificato.issued,
    docSha: signedSha, nome, tsa: tsaInfo, tsaNota
  });
  audit.append(miaEmail, 'auto-firma-dashboard', { cid: certificato.cid, sha256: signedSha, aree: firme.length });
  chatMod.scriviAudit(process.env, 'documenti', 'auto-firma', 'Documento firmato direttamente dalla dashboard: ' + nome + ' (' + firme.length + ' aree firma, certificato ' + certificato.cid + ')').catch(() => null);
  if (EMAIL_READY) {
    sendEmail({
      from: SMTP_FROM,
      to: miaEmail,
      subject: 'V6 Sign \u2014 documento firmato: ' + nome + ' (certificato ' + certificato.cid + ')',
      text: 'Il documento "' + nome + '" e\u2019 stato firmato dalla dashboard con ' + firme.length + ' aree firma.\n'
        + 'Numero certificato: ' + certificato.cid + '\n'
        + 'Impronta SHA-256: ' + signedSha + '\n'
        + 'In allegato il PDF firmato con la pagina di certificato.',
      attachments: [{ filename: invite.safePdfFilename(nome.replace(/\.pdf$/i, '')) + '-firmato.pdf', content: outBytes }]
    }).catch((err) => console.warn('Auto-firma: email di ricevuta non inviata (' + err.message + ')'));
  }
  return sendJson(res, 200, {
    ok: true,
    cid: certificato.cid,
    sha256: signedSha,
    areeFirmate: firme.length,
    pdfBase64: outBytes.toString('base64')
  });
}

/* Agenti con potere di firma (firma da V6 Chat): la pagina "Agenti" della
 * dashboard aziendale. L'elenco NON e' configurabile a mano: sono le voci del
 * registro chat con l'azienda dell'azienda che chiede (chi non ha installato
 * V6 Chat non compare). Il grant richiede l'email del firmatario verificata
 * con codice monouso: e' l'identificatore legale che motore inviti e
 * certificato usano. */
async function agentiAzienda(mailAzienda) {
  const registrazioni = saasRegistrazioni.list()
    .filter((r) => r.stato === 'attiva' && String(r.email || '').trim().toLowerCase() === mailAzienda);
  const aziende = registrazioni.map((r) => chatMod.normalizzaAzienda(r.azienda)).filter(Boolean);
  const registro = await chatMod.leggiRegistro(process.env);
  const agenti = [];
  for (const [mxid, voce] of registro || []) {
    if (voce.ruolo === 'esterno') continue;
    const az = chatMod.normalizzaAzienda(voce.azienda);
    if (!az || !aziende.includes(az)) continue;
    const reg = registrazioni.find((r) => chatMod.normalizzaAzienda(r.azienda) === az);
    const grant = agentiFirmaStore.get(reg.partnerId, mxid);
    agenti.push({
      mxid,
      nome: chatMod.nomePersonaDaMxid(mxid),
      ruolo: voce.ruolo,
      reparto: voce.reparto || '',
      azienda: voce.azienda || '',
      email: (grant && grant.email) || voce.email || '',
      emailVerificata: !!(grant && grant.emailVerificata),
      abilitato: !!(grant && grant.abilitato),
      partnerId: reg.partnerId
    });
  }
  agenti.sort((a, b) => a.nome.localeCompare(b.nome));
  return { registrazioni, agenti };
}

async function handleGestioneAgenti(req, res) {
  if (!accessOk(req, res)) return;
  const mailAzienda = emailAzienda(req);
  if (!mailAzienda) {
    return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server (manca APP_LOGIN_EMAIL)' });
  }
  const { registrazioni, agenti } = await agentiAzienda(mailAzienda);
  if (req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      email: mailAzienda,
      agenti,
      senzaRegistrazione: registrazioni.length === 0,
      verificaTtlMin: Math.round(agentiEmailCodeStore.ttlMs / 60000)
    });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const mxid = chatMod.normalizzaUtente(payload && payload.mxid);
  const abilitato = payload && payload.abilitato === true;
  const agente = agenti.find((a) => a.mxid === mxid);
  if (!agente) {
    return sendJson(res, 403, { ok: false, error: 'Agente non trovato nella tua azienda: solo i tuoi agenti su V6 Chat possono ricevere il potere di firma' });
  }
  if (!abilitato && !(payload && payload.abilitato === false)) {
    return sendJson(res, 400, { ok: false, error: 'Valore di abilitazione non valido' });
  }
  if (abilitato) {
    if (!agente.email) {
      return sendJson(res, 400, { ok: false, error: 'Prima verifica l\u2019email dell\u2019agente: e\u2019 l\u2019identit\u00e0 legale del firmatario' });
    }
    if (!agente.emailVerificata) {
      return sendJson(res, 400, { ok: false, error: 'Email dell\u2019agente ancora non verificata: invia il codice e fai confermare il codice' });
    }
  }
  const grant = agentiFirmaStore.imposta({
    partnerId: agente.partnerId,
    mxid,
    email: agente.email,
    abilitato,
    da: mailAzienda
  });
  if (!grant) return sendJson(res, 400, { ok: false, error: 'Dati del grant non validi' });
  salvaAgentiFirma();
  audit.append(mailAzienda, abilitato ? 'agente-firma-abilitato' : 'agente-firma-revocato', { mxid, partnerId: agente.partnerId });
  console.log(`Gestione agenti: ${mxid} ${abilitato ? 'abilitato' : 'disabilitato'} alla firma per "${agente.azienda}" (${agente.partnerId}) da ${mailAzienda}`);
  /* Doppia notifica SOLO quando lo stato cambia davvero (fail-open: la
   * notifica non e' la firma, un problema di invio non blocca il grant). */
  if (grant.abilitato !== agente.abilitato) {
    const aziendaNome = (registrazioni.find((r) => r.partnerId === agente.partnerId) || {}).azienda || agente.azienda;
    const testo = abilitato
      ? '\u270d\ufe0f ' + aziendaNome + ' ti ha dato il potere di firma su V6 Chat: da oggi puoi firmare i documenti dell\u2019azienda direttamente dalle chat.'
      : '\u270d\ufe0f ' + aziendaNome + ' ha revocato il tuo potere di firma su V6 Chat.';
    chatMod.avvisaAgente(process.env, mxid, testo).catch(() => null);
    if (EMAIL_READY && grant.email) {
      sendEmail({
        from: SMTP_FROM,
        to: grant.email,
        subject: (abilitato ? 'Potere di firma attivato' : 'Potere di firma revocato') + ' \u2014 V6 Chat',
        text: (abilitato
          ? aziendaNome + ' ti ha dato il potere di firma su V6 Chat: da oggi puoi firmare i documenti dell\u2019azienda direttamente dalle chat.'
          : aziendaNome + ' ha revocato il tuo potere di firma su V6 Chat.') +
          '\n\nApri V6 Chat: ' + (process.env.V6CHAT_APP_URL || 'https://www.v6impresa.it/chat') + '\n\nV6 Sign'
      }).catch(() => null);
    }
  }
  return sendJson(res, 200, { ok: true, agente: Object.assign({}, agente, { abilitato: grant.abilitato, emailVerificata: grant.emailVerificata }) });
}

/* Verifica email del firmatario: codice monouso dedicato (stesso schema del
 * login email, store separato). L'email resta nel grant NON verificata finche
 * il codice non e' confermato. */
async function handleGestioneAgenteVerifica(req, res) {
  if (!accessOk(req, res)) return;
  if (!EMAIL_READY) {
    return sendJson(res, 503, { ok: false, error: 'Invio email non configurato sul server' });
  }
  const mailAzienda = emailAzienda(req);
  if (!mailAzienda) {
    return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server (manca APP_LOGIN_EMAIL)' });
  }
  const ip = clientIp(req);
  if (codeSendBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppe richieste, riprova pi\u00f9 tardi' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const mxid = chatMod.normalizzaUtente(payload && payload.mxid);
  const email = login.normalizeEmail(payload && payload.email);
  if (!login.validEmail(email)) {
    return sendJson(res, 400, { ok: false, error: 'Email non valida' });
  }
  const { agenti } = await agentiAzienda(mailAzienda);
  const agente = agenti.find((a) => a.mxid === mxid);
  if (!agente) {
    return sendJson(res, 403, { ok: false, error: 'Agente non trovato nella tua azienda' });
  }
  const grant = agentiFirmaStore.imposta({
    partnerId: agente.partnerId,
    mxid,
    email,
    abilitato: false,
    da: mailAzienda
  });
  if (!grant) return sendJson(res, 400, { ok: false, error: 'Dati del grant non validi' });
  salvaAgentiFirma();
  const code = agentiEmailCodeStore.issue(email);
  if (!code) {
    return sendJson(res, 500, { ok: false, error: 'Generazione del codice fallita' });
  }
  const ttlMin = Math.round(agentiEmailCodeStore.ttlMs / 60000);
  const ecoTest = process.env.APP_EMAIL_CODE_ECHO === '1';
  if (!ecoTest) {
    try {
      await sendEmail({
        from: SMTP_FROM,
        to: email,
        subject: 'Verifica email per la firma (V6 Sign)',
        text: 'Il tuo codice di verifica \u00e8: ' + code + '\n\n' +
          'Vale ' + ttlMin + ' minuti e pu\u00f2 essere usato una sola volta.\n' +
          'Se non hai richiesto questo codice, ignora questa email.\n'
      });
    } catch (err) {
      console.error('Invio codice verifica agente fallito:', err.message);
      return sendJson(res, 502, { ok: false, error: 'Invio SMTP fallito: ' + err.message });
    }
  }
  recordCodeSend(ip);
  console.log(`Verifica email agente ${mxid} (${agente.azienda}): codice inviato a ${email}`);
  return sendJson(res, 200, Object.assign({ ok: true, expiresInMinutes: ttlMin }, ecoTest ? { code } : {}));
}

async function handleGestioneAgenteVerificaConferma(req, res) {
  if (!accessOk(req, res)) return;
  const mailAzienda = emailAzienda(req);
  if (!mailAzienda) {
    return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server (manca APP_LOGIN_EMAIL)' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const mxid = chatMod.normalizzaUtente(payload && payload.mxid);
  const { agenti } = await agentiAzienda(mailAzienda);
  const agente = agenti.find((a) => a.mxid === mxid);
  if (!agente || !agente.email) {
    return sendJson(res, 404, { ok: false, error: 'Nessuna verifica in corso per questo agente' });
  }
  if (!agentiEmailCodeStore.verify(agente.email, payload && payload.codice)) {
    return sendJson(res, 403, { ok: false, error: 'Codice non valido o scaduto' });
  }
  const grant = agentiFirmaStore.verificaEmail(agente.partnerId, mxid);
  if (!grant) return sendJson(res, 404, { ok: false, error: 'Grant non trovato' });
  salvaAgentiFirma();
  audit.append(mailAzienda, 'agente-firma-email-verificata', { mxid, partnerId: agente.partnerId });
  console.log(`Verifica email agente ${mxid} (${agente.azienda}): confermata`);
  return sendJson(res, 200, { ok: true, agente: Object.assign({}, agente, { email: grant.email, emailVerificata: grant.emailVerificata, abilitato: grant.abilitato }) });
}

async function handleGestionePartners(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  return sendJson(res, 200, { ok: true, partners: saasRegistrazioni.list().map((r) => ({
    partnerId: r.partnerId,
    azienda: r.azienda,
    email: r.email,
    callbackUrl: r.callbackUrl,
    piano: r.piano,
    stato: r.stato,
    createdAt: r.createdAt,
    chiave: 'v6sk_' + r.keyHash.slice(0, 8) + '\u2026'
  })) });
}

async function handleGestionePartnerRevoca(req, res, partnerId) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const revocato = saasRegistrazioni.revoca(partnerId);
  if (!revocato) return sendJson(res, 404, { ok: false, error: 'Partner non trovato o gia\u2019 revocato' });
  saasPartners.remove(revocato.partnerId);
  salvaPartnerRegistrati();
  console.log('SaaS: partner revocato ' + revocato.partnerId + ' dall\u2019azienda');
  audit.append('operatore', 'chiave-revocata', { partnerId: revocato.partnerId });
  return sendJson(res, 200, { ok: true, partner: { partnerId: revocato.partnerId, stato: revocato.stato } });
}

async function handleGestionePartnerPiano(req, res, partnerId) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const aggiornato = saasRegistrazioni.setPiano(partnerId, payload && payload.piano);
  if (!aggiornato) return sendJson(res, 400, { ok: false, error: 'Partner non trovato o piano non valido' });
  salvaPartnerRegistrati();
  console.log('SaaS: piano di ' + partnerId + ' -> ' + aggiornato.piano);
  audit.append('operatore', 'piano-cambiato', { partnerId, piano: aggiornato.piano });
  return sendJson(res, 200, { ok: true, partner: { partnerId: aggiornato.partnerId, piano: aggiornato.piano } });
}

async function handleGestionePartnerEmail(req, res, partnerId) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const aggiornato = saasRegistrazioni.setEmail(partnerId, payload && payload.email);
  if (!aggiornato) return sendJson(res, 400, { ok: false, error: 'Partner non trovato o email non valida' });
  salvaPartnerRegistrati();
  console.log('SaaS: email di ' + partnerId + ' -> ' + aggiornato.email);
  audit.append('operatore', 'email-partner-cambiata', { partnerId, email: aggiornato.email });
  return sendJson(res, 200, { ok: true, partner: { partnerId: aggiornato.partnerId, email: aggiornato.email } });
}

function checkInviteToken(payload) {
  const check = invite.verifyInviteToken(payload && payload.token, APP_TOKEN_SECRET);
  if (!check.ok) return { status: 401, body: { ok: false, error: 'Invito non valido (' + check.reason + ')' } };
  if (inviteStore.isConsumed(check.payload.jti)) {
    return { status: 410, body: { ok: false, error: 'Invito gia\u2019 utilizzato' } };
  }
  return { status: 200, payload: check.payload };
}

async function handleInviteVerify(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  const ip = clientIp(req);
  if (loginBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi tentativi, riprova piu\u2019 tardi' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const check = checkInviteToken(payload);
  if (check.status !== 200) {
    if (check.status === 401) recordLoginFailure(ip);
    return sendJson(res, check.status, check.body);
  }
  const p = check.payload;
  return sendJson(res, 200, {
    ok: true,
    email: p.to,
    doc: { name: p.name, sha256: p.doc },
    fields: p.fields,
    firme: Array.isArray(p.firme) ? p.firme : [],
    exp: p.exp,
    requireIdentity: !!p.idauth,
    identityActive: IDENTITY_CONFIGURED,
    identityVerified: !!(p.idauth && identityStore.get(p.jti)),
    notifyTo: INVITE_NOTIFY_EMAIL || undefined,
    /* Fase B: stato autorevole della pratica (gate firma), negoziazione
     * consentita e posizione nel routing multi-firmatario. */
    stato: (praticaStore.resolve(p.doc) || {}).stato || '',
    negoziazione: !!p.neg,
    seq: Number(p.seq) || 1,
    signers: Number(p.signers) || 1,
    /* Campioni firma allegati dal mittente (opt-in firmato nel token). */
    campioni: !!(p.camp && p.from),
    /* Il destinatario e' un'azienda registrata: la pagina firma potra'
     * offrire i SUOI campioni e i SUOI dati dopo la verifica d'identita'. */
    registrata: !!emailRegistrata(p.to),
    /* Firma elettronica semplice: la scelta resta al firmatario, ma solo se
     * la SUA azienda l'ha attivata nelle impostazioni. */
    firmaSemplice: !!emailRegistrata(p.to) && firmaSempliceDi(p.to)
  });
}

/* Campioni firma dell'azienda mittente, per il firmatario: il token d'invito
 * vale da autorizzazione SOLO se il mittente ha allegato i campioni a questo
 * invito (camp+from nel token). Senza opt-in la risposta non rivela nulla.
 * Se il destinatario e' un'azienda registrata NON riceve i campioni del
 * mittente: il timbro da applicare e' quello di chi firma, quindi dopo la
 * verifica d'identita' (campioni-propri) usera' i SUOI campioni e dati. */
async function handleSignCampioni(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  const ip = clientIp(req);
  if (loginBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi tentativi, riprova pi\u00f9 tardi' });
  }
  const token = new URL(req.url, 'http://x').searchParams.get('token');
  const check = checkInviteToken({ token });
  if (check.status !== 200) {
    if (check.status === 401) recordLoginFailure(ip);
    return sendJson(res, check.status, check.body);
  }
  const p = check.payload;
  const destinatariaRegistrata = !!emailRegistrata(p.to);
  const stessaAzienda = String(p.to || '').trim().toLowerCase() === String(p.from || '').trim().toLowerCase();
  /* Se a firmare e' l'azienda stessa (invito "io"), oltre ai campioni porta
   * anche i suoi dati: il firmatario precompila i campi del documento
   * (ragione sociale, P.IVA, sede...) senza ridigitarli. Alle parti esterne
   * i dati non arrivano: precompilare i documenti e' un servizio verso chi
   * i dati li possiede, non una fuga verso chi li riceve. */
  if (destinatariaRegistrata) {
    if (stessaAzienda) {
      return sendJson(res, 200, {
        ok: true,
        azienda: nomeAziendaDi(p.from),
        campioni: campioniDi(p.from),
        datiAzienda: timbroDatiDi(p.from) || {}
      });
    }
    /* Azienda registrata invitata da un'altra azienda: il link (bearer, può
     * essere inoltrato) NON porta ne' i campioni del mittente ne' i propri.
     * I propri arrivano dopo la verifica d'identita' (campioni-propri). */
    return sendJson(res, 200, {
      ok: true,
      azienda: nomeAziendaDi(p.to),
      registrata: true,
      campioni: {}
    });
  }
  if (!p.camp || !p.from) {
    return sendJson(res, 200, { ok: true, azienda: '', campioni: {} });
  }
  return sendJson(res, 200, {
    ok: true,
    azienda: impostazioniDi(p.from).nome || '',
    campioni: campioniDi(p.from)
  });
}

/* Identita' del firmatario azienda registrata: il link d'invito resta un
 * bearer token, quindi i campioni e i dati della firma NON partono col link.
 * L'azienda li ottiene dopo aver dimostrato la sua identita' col codice email
 * (lo stesso meccanismo dell'accesso); chi ha gia' una sessione valida della
 * dashboard/PWA nello stesso browser puo' saltare la verifica (campioni-propri
 * accetta anche quel token). */
async function handleSignIdentita(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  const ecoTest = process.env.APP_EMAIL_CODE_ECHO === '1';
  if (!EMAIL_READY && !ecoTest) {
    return sendJson(res, 503, { ok: false, error: 'Codice email non configurato sul server' });
  }
  const ip = clientIp(req);
  if (codeSendBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppe richieste, riprova pi\u00f9 tardi' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const check = checkInviteToken(payload);
  if (check.status !== 200) {
    if (check.status === 401) recordLoginFailure(ip);
    return sendJson(res, check.status, check.body);
  }
  const p = check.payload;
  if (!emailRegistrata(p.to)) {
    return sendJson(res, 400, { ok: false, error: 'La verifica d\u2019identit\u00e0 vale solo per le aziende registrate V6' });
  }
  const code = emailCodeStore.issue(p.to);
  if (!code) {
    return sendJson(res, 500, { ok: false, error: 'Generazione del codice fallita' });
  }
  const ttlMin = Math.round(emailCodeStore.ttlMs / 60000);
  if (!ecoTest) {
    try {
      await sendEmail({
        from: SMTP_FROM,
        to: p.to,
        subject: 'Codice di verifica V6 Sign',
        text: 'Per firmare come ' + nomeAziendaDi(p.to) + ' inserisci questo codice: ' + code + '\n\n' +
          'Vale ' + ttlMin + ' minuti e puo\u2019 essere usato una sola volta.\n' +
          'Se non hai richiesto questo codice, ignora questa email.\n'
      });
    } catch (err) {
      console.error('Invio codice verifica Sign fallito:', err.message);
      return sendJson(res, 502, { ok: false, error: 'Invio SMTP fallito: ' + err.message });
    }
  }
  recordCodeSend(ip);
  console.log('Codice di verifica Sign inviato a ' + p.to + ' (richiesta da ' + ip + ')');
  return sendJson(res, 200, Object.assign({ ok: true, expiresInMinutes: ttlMin }, ecoTest ? { code } : {}));
}

async function handleSignIdentitaVerifica(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  const ip = clientIp(req);
  if (loginBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi tentativi, riprova pi\u00f9 tardi' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const check = checkInviteToken(payload);
  if (check.status !== 200) {
    if (check.status === 401) recordLoginFailure(ip);
    return sendJson(res, check.status, check.body);
  }
  const p = check.payload;
  if (!emailRegistrata(p.to)) {
    return sendJson(res, 400, { ok: false, error: 'La verifica d\u2019identit\u00e0 vale solo per le aziende registrate V6' });
  }
  if (!emailCodeStore.verify(p.to, payload && payload.code)) {
    recordLoginFailure(ip);
    return sendJson(res, 401, { ok: false, error: 'Codice non valido' });
  }
  loginFailures.delete(ip);
  const token = auth.signToken(APP_TOKEN_SECRET, APP_TOKEN_DAYS, undefined, p.to, sessionEpoch);
  console.log('Identita\u2019 Sign verificata da ' + ip + ' (azienda ' + p.to + ')');
  audit.append(p.to, 'identita-sign', { ip });
  return sendJson(res, 200, { ok: true, token, expiresInDays: APP_TOKEN_DAYS, email: p.to });
}

async function handleSignCampioniPropri(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  const ip = clientIp(req);
  if (loginBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi tentativi, riprova pi\u00f9 tardi' });
  }
  const token = new URL(req.url, 'http://x').searchParams.get('token');
  const check = checkInviteToken({ token });
  if (check.status !== 200) {
    if (check.status === 401) recordLoginFailure(ip);
    return sendJson(res, check.status, check.body);
  }
  const p = check.payload;
  if (!emailRegistrata(p.to)) {
    return sendJson(res, 403, { ok: false, error: 'I campioni aziendali val solo per le aziende registrate V6' });
  }
  const access = auth.verifyToken(bearerToken(req), APP_TOKEN_SECRET);
  const soggetto = access.ok && access.sub ? String(access.sub).trim().toLowerCase() : '';
  if (!sessioneValida(access) || soggetto !== String(p.to).trim().toLowerCase()) {
    return sendJson(res, 401, { ok: false, error: 'Identit\u00e0 non verificata: serve il codice email (o una sessione attiva della stessa azienda)' });
  }
  return sendJson(res, 200, {
    ok: true,
    azienda: nomeAziendaDi(p.to),
    campioni: campioniDi(p.to),
    datiAzienda: timbroDatiDi(p.to) || {}
  });
}

async function handleInviteDocument(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  const ip = clientIp(req);
  if (loginBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi tentativi, riprova piu\u2019 tardi' });
  }
  const token = new URL(req.url, 'http://x').searchParams.get('token');
  const check = checkInviteToken({ token });
  if (check.status !== 200) {
    if (check.status === 401) recordLoginFailure(ip);
    return sendJson(res, check.status, check.body);
  }
  /* Invito con verifica d'identità obbligatoria: il documento si vede solo
   * dopo l'autenticazione SPID/CIE (attestazione legata al jti). Senza il
   * gate chi ha il link leggerebbe il PDF via API saltando la pagina di
   * identità del firmatario. */
  if (check.payload.idauth && !identityStore.get(check.payload.jti)) {
    return sendJson(res, 403, { ok: false, error: 'Verifica dell\u2019identit\u00e0 (SPID/CIE) richiesta prima di vedere il documento' });
  }
  let bytes = inviteDocumentBytes(check.payload.jti);
  if (!bytes) bytes = signedStore.base(check.payload.doc);
  if (!bytes) {
    return sendJson(res, 404, { ok: false, error: 'Documento non piu\u2019 disponibile: chiedi un nuovo invito' });
  }
  const safeName = invite.safePdfFilename(check.payload.name);
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': bytes.length,
    'Content-Disposition': 'inline; filename="' + safeName + '"',
    'Cache-Control': 'no-store'
  });
  return res.end(bytes);
}

async function handleInviteConsume(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  const ip = clientIp(req);
  if (loginBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi tentativi, riprova piu\u2019 tardi' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const check = checkInviteToken(payload);
  if (check.status !== 200) {
    if (check.status === 401) recordLoginFailure(ip);
    return sendJson(res, check.status, check.body);
  }
  /* Routing ordinato multi-firmatario: un invito con seq > 1 si consuma
   * solo quando i firmatari precedenti hanno gia' caricato il loro firmato
   * (stesso documento, stesso sha256). E' il "mi ritorna per la mia firma
   * finale" del flusso a due aziende. */
  const ordine = Number(check.payload.seq || 1);
  if (ordine > 1 && signedStore.count(check.payload.doc) < ordine - 1) {
    return sendJson(res, 409, { ok: false, error: 'Non \u00e8 il tuo turno: prima devono firmare i firmatari precedenti (firmati ' + signedStore.count(check.payload.doc) + ' su ' + (ordine - 1) + ').' });
  }
  inviteStore.consume(check.payload.jti, check.payload.exp);
  inviteStore.release(check.payload.jti);
  invitiArrivo.rimuovi(check.payload.jti);
  return sendJson(res, 200, { ok: true });
}

/* Eventi di firma per il certificato multi-firmatario: email presa dal token,
 * IP dalla connessione, method/signed_at con default lato server se assenti. */
async function handleInviteEvent(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  const ip = clientIp(req);
  if (loginBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi tentativi, riprova piu\u2019 tardi' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const check = checkInviteToken(payload);
  if (check.status !== 200) {
    if (check.status === 401) recordLoginFailure(ip);
    return sendJson(res, check.status, check.body);
  }
  const p = check.payload;
  const san = invite.sanitizeEventInput(payload && payload.event);
  if (!san) return sendJson(res, 400, { ok: false, error: 'Evento non valido' });
  let attestation = null;
  if (p.idauth) {
    attestation = identityStore.get(p.jti);
    if (!attestation) {
      return sendJson(res, 403, { ok: false, error: 'Verifica dell\u2019identit\u00e0 richiesta ma non completata' });
    }
  }
  const prevEvents = eventStore.list(p.doc);
  /* Idempotenza: ritenti dell'invio non duplicano l'evento dello stesso
   * firmatario (l'evento e' unico per email per documento). */
  if (prevEvents.some((e) => e.email === p.to)) {
    return sendJson(res, 200, { ok: true, n: prevEvents.length, events: prevEvents });
  }
  /* Routing ordinato (Fase B): chi ha seq N firma solo dopo N-1 eventi
   * apposti da chi lo precede. */
  const seq = Number(p.seq) || 1;
  if (seq > 1 && prevEvents.length < seq - 1) {
    return sendJson(res, 409, { ok: false, error: 'Ordine di firma: mancano ' + (seq - 1 - prevEvents.length) + ' firma/e prima della tua.' });
  }
  const ev = {
    email: p.to,
    ip,
    method: san.method || 'firma elettronica',
    signed_at: san.signed_at || invite.utcTimestamp(Date.now()),
    signed_sha256: san.signed_sha256
  };
  /* Firma aperta da V6 Chat: il certificato riporta il canale, l'identita'
   * chat e l'azienda per cui si firma. I campi entrano nell'hash di catena
   * (JSON dell'evento) e restano retrocompatibili. */
  if (p.chat) {
    ev.via = 'v6chat';
    if (p.chat.mxid) ev.mxid = p.chat.mxid;
    if (p.chat.azienda) ev.azienda = p.chat.azienda;
  }
  if (attestation) ev.auth = attestation;
  const n = eventStore.append(p.doc, ev, p.exp);
  if (n === null) {
    return sendJson(res, 429, { ok: false, error: 'Troppi eventi per questo documento (max ' + invite.EVENTS_MAX_PER_DOC + ')' });
  }
  console.log(`Evento di firma #${n} registrato su ${p.name} (${ip})`);
  /* Stato firma in chat: il bot annuncia nella room di origine e l'azienda
   * riceve l'email. Fail-open: la notifica non tocca la firma. */
  if (p.chat && p.chat.room) {
    const nomeFirmatario = p.chat.mxid ? chatMod.nomePersonaDaMxid(p.chat.mxid) : p.to;
    debriefMod.inviaMessaggioBot(process.env, CHAT_HOMESERVER, p.chat.room, {
      msgtype: 'm.text',
      body: '\u2705 ' + (p.name || 'Documento') + ' firmato da ' + nomeFirmatario + ' (' + (p.chat.azienda ? 'per ' + p.chat.azienda : 'via V6 Chat') + ').'
    }).catch(() => null);
    if (EMAIL_READY && p.chat.azienda) {
      const regAzienda = saasRegistrazioni.list().find((r) => r.stato === 'attiva'
        && String(r.azienda || '').trim().toLowerCase() === String(p.chat.azienda).trim().toLowerCase());
      if (regAzienda && regAzienda.email) {
        sendEmail({
          from: SMTP_FROM,
          to: regAzienda.email,
          subject: 'Documento firmato: ' + (p.name || 'documento') + ' \u2014 V6 Sign',
          text: nomeFirmatario + ' ha firmato "' + (p.name || 'documento') + '"' + (p.chat.azienda ? ' per ' + p.chat.azienda : '') + '.\n\nV6 Sign'
        }).catch(() => null);
      }
    }
  }
  return sendJson(res, 200, { ok: true, n, events: eventStore.list(p.doc) });
}

async function handleInviteEvents(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  const ip = clientIp(req);
  if (loginBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi tentativi, riprova piu\u2019 tardi' });
  }
  const token = new URL(req.url, 'http://x').searchParams.get('token');
  const check = checkInviteToken({ token });
  if (check.status !== 200) {
    if (check.status === 401) recordLoginFailure(ip);
    return sendJson(res, check.status, check.body);
  }
  return sendJson(res, 200, { ok: true, events: eventStore.list(check.payload.doc) });
}

/* ---------- Fase B: stato autorevole, firmati salvati, documento finale ---------- */

/* Cambio di stato della pratica (solo token admin): il gate firma di V6 Sign
 * legge lo stato dalla verify, quindi l'approvazione della negoziazione qui
 * riapre la firma in modo autorevole. */
async function handlePraticaStato(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Pratiche non configurate sul server' });
  }
  const access = auth.verifyToken(bearerToken(req), APP_TOKEN_SECRET);
  if (!access.ok) {
    return sendJson(res, 401, { ok: false, error: 'Autorizzazione richiesta (token di accesso)' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const sha256 = typeof payload.sha256 === 'string' && /^[0-9a-fA-F]{64}$/.test(payload.sha256)
    ? payload.sha256.toLowerCase() : '';
  if (!sha256) return sendJson(res, 400, { ok: false, error: 'sha256 mancante o non valido' });
  if (!pratiche.STATI.includes(payload.stato)) {
    return sendJson(res, 400, { ok: false, error: 'stato non valido' });
  }
  const out = praticaStore.setStato(sha256, payload.stato, Date.now() + pratiche.praticaTtlDays(process.env) * 86400000);
  if (!out) {
    return sendJson(res, 404, { ok: false, error: 'Versione non legata a una pratica nota' });
  }
  console.log('Stato pratica ' + sha256.slice(0, 8) + ' -> ' + out.stato);
  return sendJson(res, 200, { ok: true, stato: out.stato });
}

/* Salvataggio del firmato pre-certificato di UN firmatario (col token del suo
 * invito): firma bloccata se la pratica e' in negoziazione; quando hanno
 * caricato tutti (payload.signers) si tenta l'assemblaggio del documento
 * finale unico. La copia via email resta la via principale: questo e' l'archivio
 * che permette il documento completo e il download dal done. */
async function handleInviteSigned(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  const ip = clientIp(req);
  if (loginBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi tentativi, riprova piu’ tardi' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const check = checkInviteToken(payload);
  if (check.status !== 200) {
    if (check.status === 401) recordLoginFailure(ip);
    return sendJson(res, check.status, check.body);
  }
  const p = check.payload;
  /* Stesso gate d'identità del documento: nemmeno il firmato si carica senza
   * l'autenticazione SPID/CIE quando l'invito la richiede. */
  if (p.idauth && !identityStore.get(p.jti)) {
    return sendJson(res, 403, { ok: false, error: 'Verifica dell\u2019identit\u00e0 (SPID/CIE) richiesta prima di firmare' });
  }
  /* Stesso gate d'ordine del consume: niente firmato in archivio finche'
   * i firmatari precedenti non hanno firmato. */
  const ordine = Number(p.seq || 1);
  if (ordine > 1 && signedStore.count(p.doc) < ordine - 1) {
    return sendJson(res, 409, { ok: false, error: 'Non \u00e8 il tuo turno: prima devono firmare i firmatari precedenti (firmati ' + signedStore.count(p.doc) + ' su ' + (ordine - 1) + ').' });
  }
  const san = invite.sanitizeSignedInput(payload);
  if (!san) return sendJson(res, 400, { ok: false, error: 'Firmato non valido (PDF, impronta o firme)' });
  /* Firma elettronica semplice (FES): solo se la firma NON chiede il
   * certificato e appartiene a un'azienda registrata che l'ha attivata nelle
   * impostazioni. Il modo viene riverificato qui sul server, senza fidarsi
   * del client. */
  const modoFes = String((payload && payload.modo) || '').trim().toUpperCase() === 'FES';
  if (modoFes && !(emailRegistrata(p.to) && firmaSempliceDi(p.to))) {
    return sendJson(res, 403, { ok: false, error: 'Firma elettronica semplice non disponibile: attivala nelle impostazioni della tua azienda' });
  }
  const rec = praticaStore.resolve(p.doc);
  if (rec && rec.stato === 'in_negoziazione') {
    return sendJson(res, 409, { ok: false, error: 'Firma bloccata: il documento è in negoziazione. Attendi la versione approvata.' });
  }
  const uploaded = signedStore.put(p.doc, p.to, {
    bytes: san.bytes,
    signedSha256: san.signedSha256,
    answers: san.answers,
    signs: san.signs,
    modo: modoFes ? 'FES' : undefined
  }, Number(p.exp) || 0);
  salvaDocFirmato(p.doc);
  const saasEnv = saasEnvelopes.recordSignature(p.doc, p.to);
  if (saasEnv) {
    salvaEnvelopes();
    saasWebhookDispatch(saasEnv, 'envelope.aggiornata');
  }
  const total = Math.max(Number(p.signers) || 1, 1);
  let finalReady = false;
  let finaleInCorso = false;
  if (uploaded >= total) {
    /* Assemblaggio (pdf-lib + TSA esterna + email a tutti i firmatari) fuori
     * dal percorso critico: la TSA pubblica puo' mettere anche decine di
     * secondi e il firmatario non deve subire un 502 per un lavoro che non e'
     * suo. Fail-open gia' previsto: se l'assemblaggio salta restano le copie
     * individuali inviate via email. */
    finaleInCorso = true;
    assembleFinal(p.doc, p.name).then((pronto) => {
      console.log('Assemblaggio in background (' + p.name + '): ' + (pronto ? 'documento finale pronto' : 'saltato/fallito'));
    }).catch((err) => console.error('Assemblaggio in background fallito:', err.message));
  }
  console.log('Firmato salvato per ' + p.name + ' (' + p.to + '): ' + uploaded + '/' + total + (finalReady ? ' — documento finale assemblato' : (finaleInCorso ? ' — assemblaggio in corso' : '')));
  return sendJson(res, 200, { ok: true, uploaded, total, finalReady, finaleInCorso });
}

const pdfPool = pdfpool.createPdfPool({});

/* Config TSA effettiva: env di prima (già idratata all'avvio coi valori del
 * pannello), il chiamante la passa al worker che nasce con una copia di env. */
function configurazioneTsa() {
  return {
    url: String(process.env.V6_TSA_URL || '').trim(),
    qualificata: tsa.qualificata()
  };
}

/* Assemblaggio del documento finale unico: PDF base + risposte e firme di
 * tutti i firmatari (riga di audit inclusa) + pagina di certificato con la
 * catena degli eventi del server. Il lavoro CPU-bound (pdf-lib) gira in un
 * worker del pool (app-pdfpool + pdf-assemblaggio-worker): l'event loop resta
 * reattivo sotto carico. Poi notifica email a tutti i firmatari e
 * all'amministrazione. Richiede pdf-lib e il base in RAM: se mancano (dip.
 * non installata o riavvio che ha svuotato la RAM) l'assemblaggio salta —
 * fail-open, le copie firmate individuali restano inviate via email. */
async function assembleFinalInPool(docSha, docName) {
  const base = signedStore.base(docSha);
  if (!base) {
    console.warn('Assemblaggio: PDF base non disponibile (riavvio?) per ' + docSha.slice(0, 8));
    return false;
  }
  let esito;
  const firmatariPool = signedStore.signers(docSha);
  const tuttiFesPool = firmatariPool.length > 0 && firmatariPool.every((s) => s.modo === 'FES');
  try {
    esito = await pdfPool.esegui({
      base,
      docName: docName || 'documento',
      firmatari: firmatariPool,
      tuttiFes: tuttiFesPool,
      eventi: eventStore.list(docSha),
      revisione: (signedStore.meta(docSha) || {}).revisione || null,
      codice: (signedStore.meta(docSha) || {}).codice || '',
      baseUrl: basePubblico(),
      tsaCfg: configurazioneTsa()
    });
  } catch (err) {
    if (/Cannot find module/i.test(err.message) && /pdf-lib/.test(err.message)) {
      console.warn('Assemblaggio: pdf-lib non installata sul server, salto il documento finale');
    } else {
      console.error('Assemblaggio fallito per ' + docSha.slice(0, 8) + ':', err.message);
    }
    return false;
  }
  try {
    const outBytes = esito.outBytes;
    const cid = esito.cid;
    const tsaInfo = esito.tsaInfo;
    const nota = esito.tsaNota || {};
    if (nota.tipo === 'ottenuto') console.log('TSA: timestamp RFC 3161 ottenuto da ' + nota.tsaUrl + ' per ' + docSha.slice(0, 8));
    else if (nota.tipo === 'rifiutato') console.warn('TSA: timestamp non ottenuto (' + nota.motivo + '), certificato emesso senza timestamp esterno');
    else if (nota.tipo === 'fallito') console.warn('TSA: richiesta fallita (' + nota.motivo + '), certificato emesso senza timestamp esterno');
    signedStore.setFinal(docSha, outBytes, undefined, tsaInfo);
    salvaDocFirmato(docSha);
    if (!esito.fes) {
      salvaCertificatoRilasciato({
        tipo: 'firma', cid: esito.cid, root: esito.root, issued: esito.issued,
        docSha, nome: docName || 'documento', tsa: tsaInfo, tsaNota: nota
      });
    }
    const saasEnvFinale = saasEnvelopes.byDoc(docSha);
    if (saasEnvFinale) {
      const aggiornato = saasEnvelopes.setFinal(saasEnvFinale.id);
      if (aggiornato) {
        salvaEnvelopes();
        saasWebhookDispatch(aggiornato, 'envelope.completa');
      }
    }
    /* Notifica finale: a tutti i firmatari e all'azienda tenant del documento
     * (email dal suo partnerId: chiave dal menu 'azienda:<email>' o chiave API
     * registrata). L'indirizzo di amministrazione riceve copia solo per i
     * documenti V6: i PDF degli altri tenant restano tra loro e i firmatari. */
    if (EMAIL_READY) {
      let emailTenant = null;
      let nomeTenant = null;
      let copieTenant = [];
      if (saasEnvFinale) {
        const pid = saasEnvFinale.partnerId || '';
        if (pid.startsWith('azienda:')) {
          emailTenant = pid.slice('azienda:'.length).trim().toLowerCase();
          const regMenu = emailRegistrata(emailTenant);
          if (regMenu) nomeTenant = regMenu.azienda;
        } else {
          const reg = saasRegistrazioni.get(pid);
          if (reg) {
            emailTenant = String(reg.email || '').trim().toLowerCase();
            nomeTenant = reg.azienda;
          }
        }
        if (emailTenant) {
          const impTenant = impostazioniDi(emailTenant);
          if (impTenant.nome) nomeTenant = impTenant.nome;
          /* La copia all'azienda e' sua: se la spegne, resta solo ai firmatari. */
          copieTenant = impTenant.notifiche.pdfCompletato
            ? impTenant.notifiche.copie
            : [];
        }
      }
      const dest = [...new Set(signedStore.signers(docSha).map((s) => s.email)
        .concat(emailTenant && saasEnvFinale ? (impostazioniDi(emailTenant).notifiche.pdfCompletato ? [emailTenant] : []) : [])
        .concat(copieTenant)
        .concat(!emailTenant && sistemaCopiaV6() && sistemaNotificaEmail() ? [sistemaNotificaEmail()] : []))];
      const perChi = nomeTenant ? ' per ' + nomeTenant : '';
      const safe = invite.safePdfFilename((docName || 'documento').replace(/\.pdf$/i, '')) + '-completo-firmato.pdf';
      /* Notifica best-effort fuori dal percorso critico: la firma non deve
       * aspettare l'invio SMTP (sotto carico il sink puo' rispondere in
       * centinaia di ms e ogni ms e' latenza del firmatario). */
      sendEmail({
        from: SMTP_FROM,
        to: dest,
        subject: 'Documento completato' + perChi + ' — tutte le firme apposte — ' + docName,
        text: 'Tutti i firmatari hanno apposto la firma su “' + docName + '”'
          + (nomeTenant ? ' (azienda: ' + nomeTenant + ')' : '') + '.\nIn allegato il documento completo con tutte le firme e il certificato di firma V6 (' + cid + ').',
        attachments: [{ filename: safe, content: outBytes }]
      }).then(() => {
        console.log('Email documento completo inviata a ' + dest.join(', '));
      }).catch((err) => {
        console.error('Email documento completo fallita:', err.message);
      });
    }
    return true;
  } catch (err) {
    console.error('Assemblaggio fallito per ' + docSha.slice(0, 8) + ':', err.message);
    return false;
  }
}

async function assembleFinal(docSha, docName) {
  /* Percorso worker opt-in: su istanze con piu' vCPU dedicati il pool riduce
   * la latenza di coda, ma sul mero throughput misurato (sandbox 4 CPU di
   * quota) l'assemblaggio inline e' risultato 2x superiore: resta il default. */
  if (process.env.V6_PDF_POOL === '1') return assembleFinalInPool(docSha, docName);
  let pdfLib;
  try { pdfLib = require('pdf-lib'); } catch (_) {
    console.warn('Assemblaggio: pdf-lib non installata sul server, salto il documento finale');
    return false;
  }
  const base = signedStore.base(docSha);
  if (!base) {
    console.warn('Assemblaggio: PDF base non disponibile (riavvio?) per ' + docSha.slice(0, 8));
    return false;
  }
  try {
    const { PDFDocument, StandardFonts, rgb } = pdfLib;
    const doc = await PDFDocument.load(base, { ignoreEncryption: true });
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const s of signedStore.signers(docSha)) {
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
     * disegnato dal modulo condiviso con le formule di hash di sempre.
     * Firma elettronica semplice (FES): se TUTTI i firmatari hanno firmato
     * in FES, niente certificato e niente TSA — al loro posto la nota FES
     * con l'impronta e la data, cosi' il documento dichiara da solo il suo
     * peso probatorio. Basta UN firmatario in modalita' normale per tornare
     * al percorso completo (fail-safe verso la prova piu' forte). */
    const finalBytes = Buffer.from(await doc.save());
    const signedSha = crypto.createHash('sha256').update(finalBytes).digest('hex');
    const metaFirma = signedStore.meta(docSha) || {};
    const tuttiFes = (() => {
      const firmatari = signedStore.signers(docSha);
      return firmatari.length > 0 && firmatari.every((s) => s.modo === 'FES');
    })();
    let tsaInfo = null;
    let tsaNota = { tipo: 'non-richiesto' };
    let certificato = null;
    if (!tuttiFes) {
    if (tsa.urlTsa(configurazioneTsa())) {
      try {
        const t = await tsa.richiediTimestamp(finalBytes, null, configurazioneTsa());
        if (t.ok) {
          tsaInfo = { tsaUrl: t.tsaUrl, at: Date.now(), tsr: t.tsr.toString('base64') };
          tsaNota = { tipo: 'ottenuto', tsaUrl: t.tsaUrl, qualificata: tsa.qualificata(configurazioneTsa()) };
          console.log('TSA: timestamp RFC 3161 ottenuto da ' + t.tsaUrl + ' per ' + docSha.slice(0, 8));
        } else {
          tsaNota = { tipo: 'rifiutato', motivo: t.reason };
          console.warn('TSA: timestamp non ottenuto (' + t.reason + '), certificato emesso senza timestamp esterno');
        }
      } catch (e) {
        tsaNota = { tipo: 'fallito', motivo: e.message };
        console.warn('TSA: richiesta fallita (' + e.message + '), certificato emesso senza timestamp esterno');
      }
    }
    const certificatoAggiunto = await certificatoPagina.aggiungiPaginaCertificato({
      doc,
      pdfLib,
      docName,
      codice: metaFirma.codice || '',
      /* La revisione professionale del modello di origine resta nel
       * certificato: attesta chi ha revisionato il documento e quando. */
      revisione: metaFirma.revisione || null,
      signedSha,
      eventi: eventStore.list(docSha),
      tsaInfo,
      tsaNota,
      baseUrl: basePubblico()
    });
    certificato = certificatoAggiunto;
    } else {
      /* Nota FES al posto della pagina di certificato: chi legge il PDF
       * vede subito che si tratta di una firma semplice, con l'impronta
       * che aggancia il documento alla registrazione del server. */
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
      console.log('Assemblaggio FES (' + docName + '): certificato e TSA saltati, nota FES apposta per ' + docSha.slice(0, 8));
    }
    const outBytes = Buffer.from(await doc.save());
    signedStore.setFinal(docSha, outBytes, undefined, tsaInfo);
    salvaDocFirmato(docSha);
    if (!tuttiFes) {
      salvaCertificatoRilasciato({
        tipo: 'firma', cid: certificato.cid, root: certificato.root, issued: certificato.issued,
        docSha, nome: docName || 'documento', tsa: tsaInfo, tsaNota
      });
    }
    const saasEnvFinale = saasEnvelopes.byDoc(docSha);
    if (saasEnvFinale) {
      const aggiornato = saasEnvelopes.setFinal(saasEnvFinale.id);
      if (aggiornato) {
        salvaEnvelopes();
        saasWebhookDispatch(aggiornato, 'envelope.completa');
      }
    }
    /* Notifica finale: a tutti i firmatari e all'azienda tenant del documento
     * (email dal suo partnerId: chiave dal menu 'azienda:<email>' o chiave API
     * registrata). L'indirizzo di amministrazione riceve copia solo per i
     * documenti V6: i PDF degli altri tenant restano tra loro e i firmatari. */
    if (EMAIL_READY) {
      let emailTenant = null;
      let nomeTenant = null;
      let copieTenant = [];
      if (saasEnvFinale) {
        const pid = saasEnvFinale.partnerId || '';
        if (pid.startsWith('azienda:')) {
          emailTenant = pid.slice('azienda:'.length).trim().toLowerCase();
          const regMenu = emailRegistrata(emailTenant);
          if (regMenu) nomeTenant = regMenu.azienda;
        } else {
          const reg = saasRegistrazioni.get(pid);
          if (reg) {
            emailTenant = String(reg.email || '').trim().toLowerCase();
            nomeTenant = reg.azienda;
          }
        }
        if (emailTenant) {
          const impTenant = impostazioniDi(emailTenant);
          if (impTenant.nome) nomeTenant = impTenant.nome;
          /* La copia all'azienda e' sua: se la spegne, resta solo ai firmatari. */
          copieTenant = impTenant.notifiche.pdfCompletato
            ? impTenant.notifiche.copie
            : [];
        }
      }
      const dest = [...new Set(signedStore.signers(docSha).map((s) => s.email)
        .concat(emailTenant && saasEnvFinale ? (impostazioniDi(emailTenant).notifiche.pdfCompletato ? [emailTenant] : []) : [])
        .concat(copieTenant)
        .concat(!emailTenant && sistemaCopiaV6() && sistemaNotificaEmail() ? [sistemaNotificaEmail()] : []))];
      const perChi = nomeTenant ? ' per ' + nomeTenant : '';
      const safe = invite.safePdfFilename((docName || 'documento').replace(/\.pdf$/i, '')) + '-completo-firmato.pdf';
      try {
        await sendEmail({
          from: SMTP_FROM,
          to: dest,
          subject: 'Documento completato' + perChi + ' — tutte le firme apposte — ' + docName,
          text: 'Tutti i firmatari hanno apposto la firma su “' + docName + '”'
            + (nomeTenant ? ' (azienda: ' + nomeTenant + ')' : '') + '.\nIn allegato il documento completo con tutte le firme e il certificato di firma V6 (' + certificato.cid + ').',
          attachments: [{ filename: safe, content: outBytes }]
        });
        console.log('Email documento completo inviata a ' + dest.join(', '));
      } catch (err) {
        console.error('Email documento completo fallita:', err.message);
      }
    }
    return true;
  } catch (err) {
    console.error('Assemblaggio fallito per ' + docSha.slice(0, 8) + ':', err.message);
    return false;
  }
}

/* Documento finale unico (tutte le firme + certificato server): il token resta
 * valido anche gia' consumato — chi ha firmato ha diritto alla sua copia. */
async function handleInviteFinal(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Inviti di firma non configurati sul server' });
  }
  const ip = clientIp(req);
  if (loginBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi tentativi, riprova piu’ tardi' });
  }
  const token = new URL(req.url, 'http://x').searchParams.get('token');
  const check = invite.verifyInviteToken(token, APP_TOKEN_SECRET);
  if (!check.ok) {
    return sendJson(res, 401, { ok: false, error: 'Invito non valido (' + check.reason + ')' });
  }
  const fin = signedStore.getFinal(check.payload.doc);
  if (!fin || !fin.bytes) {
    return sendJson(res, 404, { ok: false, error: 'Documento finale non ancora disponibile' });
  }
  const safe = invite.safePdfFilename((check.payload.name || 'documento').replace(/\.pdf$/i, '')) + '-completo-firmato.pdf';
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': fin.bytes.length,
    'Content-Disposition': 'inline; filename="' + safe + '"',
    'Cache-Control': 'no-store'
  });
  return res.end(fin.bytes);
}

/* ---------- Fase 2 — autenticazione SPID/CIE via proxy OIDC ---------- */

function requestUrl(method, url, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search,
      method,
      headers
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('Timeout della richiesta')));
    if (body) req.write(body);
    req.end();
  });
}

async function exchangeOidcCode(code) {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: SPID_OIDC_CLIENT_ID,
    client_secret: SPID_OIDC_CLIENT_SECRET,
    redirect_uri: SPID_OIDC_REDIRECT_URI
  });
  const body = form.toString();
  const r = await requestUrl('POST', SPID_OIDC_ISSUER + '/token', {
    'Content-Type': 'application/x-www-form-urlencoded',
    'Content-Length': Buffer.byteLength(body)
  }, body);
  if (r.status !== 200) throw new Error('token endpoint: HTTP ' + r.status);
  const data = JSON.parse(r.body);
  if (!data || !data.id_token) throw new Error('token endpoint: id_token mancante');
  return data;
}

async function fetchOidcJwks() {
  const r = await requestUrl('GET', SPID_OIDC_JWKS_URI, { Accept: 'application/json' });
  if (r.status !== 200) throw new Error('JWKS: HTTP ' + r.status);
  const data = JSON.parse(r.body);
  if (!data || !Array.isArray(data.keys)) throw new Error('JWKS: formato non valido');
  return data.keys;
}

async function handleInviteAuthStart(req, res) {
  if (!APP_TOKEN_SECRET || !IDENTITY_CONFIGURED || !SPID_OIDC_ISSUER) {
    return sendJson(res, 503, { ok: false, error: 'Verifica dell\u2019identit\u00e0 (SPID/CIE) non configurata sul server' });
  }
  const ip = clientIp(req);
  if (loginBlocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi tentativi, riprova piu\u2019 tardi' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const check = checkInviteToken(payload);
  if (check.status !== 200) {
    if (check.status === 401) recordLoginFailure(ip);
    return sendJson(res, check.status, check.body);
  }
  const p = check.payload;
  if (!p.idauth) {
    return sendJson(res, 400, { ok: false, error: 'Questo invito non richiede la verifica dell\u2019identit\u00e0' });
  }
  const flow = authFlowStore.start(p.jti, payload.token, p.exp);
  if (!flow) return sendJson(res, 400, { ok: false, error: 'Invito non valido' });
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: SPID_OIDC_CLIENT_ID,
    redirect_uri: SPID_OIDC_REDIRECT_URI,
    scope: 'openid',
    state: flow.state,
    nonce: flow.nonce
  });
  if (SPID_ACR_VALUES.trim()) params.set('acr_values', SPID_ACR_VALUES.trim());
  console.log(`Avvio verifica identita (SPID/CIE) per un invito (${ip})`);
  return sendJson(res, 200, { ok: true, authorization_url: SPID_OIDC_ISSUER + '/authorize?' + params.toString(), expiresAt: flow.exp });
}

async function handleInviteAuthCallback(req, res) {
  const bounce = (token) => {
    res.writeHead(302, { Location: token ? invite.inviteLink(token) : 'https://www.v6impresa.it/sign/' });
    res.end();
  };
  if (!APP_TOKEN_SECRET || !IDENTITY_CONFIGURED || !SPID_OIDC_ISSUER) {
    console.error('Callback SPID/CIE: connettore non configurato');
    return bounce();
  }
  const query = new URL(req.url, 'http://x').searchParams;
  const flow = query.get('state') ? authFlowStore.take(query.get('state')) : null;
  if (!flow) {
    console.error('Callback SPID/CIE: state sconosciuto, scaduto o gia\u2019 usato');
    return bounce();
  }
  try {
    const tokenData = await exchangeOidcCode(query.get('code'));
    const jwks = await fetchOidcJwks();
    const check = invite.verifyIdToken({
      idToken: tokenData.id_token,
      jwks,
      issuer: SPID_OIDC_ISSUER,
      audience: SPID_OIDC_CLIENT_ID,
      nonce: flow.nonce
    });
    if (!check.ok) {
      console.error('Callback SPID/CIE: id_token non valido (' + check.reason + ')');
      return bounce(flow.token);
    }
    const claims = check.claims;
    if (typeof claims.sub !== 'string' || !claims.sub) {
      console.error('Callback SPID/CIE: claim sub mancante');
      return bounce(flow.token);
    }
    const att = invite.sanitizeIdentityAttestation({
      schema: SPID_SCHEMA,
      level: 2,
      idp: typeof claims.idp === 'string' ? claims.idp : '',
      sub: claims.sub,
      auth_at: Number.isFinite(claims.auth_time) ? claims.auth_time * 1000 : Date.now()
    });
    if (!att) {
      console.error('Callback SPID/CIE: attestazione non valida');
      return bounce(flow.token);
    }
    identityStore.grant(flow.jti, att, flow.inviteExp);
    console.log('Verifica identita (SPID/CIE) completata per un invito');
  } catch (err) {
    console.error('Callback SPID/CIE errore:', err.message);
  }
  return bounce(flow.token);
}

/* ---------- Pratiche (fase 3): binding versioni <-> pratiche ----------
 * Bind: solo V6 (token di accesso). Resolve/commenti: token di accesso OPPURE
 * token invito (il firmatario vede e commenta solo la versione del suo
 * token). Fail-open lato client: senza binding tutto continua come prima. */

function praticaAuth(req, sha256) {
  const access = auth.verifyToken(bearerToken(req), APP_TOKEN_SECRET);
  if (access.ok) return { ok: true, via: 'admin', email: '' };
  const raw = new URL(req.url, 'http://x').searchParams.get('token');
  if (!raw) return { ok: false };
  const chk = invite.verifyInviteToken(raw, APP_TOKEN_SECRET);
  if (!chk.ok) return { ok: false };
  if (sha256 && chk.payload.doc !== sha256) return { ok: false };
  return { ok: true, via: 'invito', email: chk.payload.to, doc: chk.payload.doc };
}

async function handlePraticaBind(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Pratiche non configurate sul server' });
  }
  const access = auth.verifyToken(bearerToken(req), APP_TOKEN_SECRET);
  if (!access.ok) {
    return sendJson(res, 401, { ok: false, error: 'Autorizzazione richiesta (token di accesso)' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const v = pratiche.validateBindInput(payload);
  if (!v.ok) return sendJson(res, 400, { ok: false, error: v.error });
  const exp = Date.now() + pratiche.praticaTtlDays(process.env) * 86400000;
  praticaStore.bind(v, exp);
  return sendJson(res, 200, { ok: true, exp });
}

async function handlePraticaResolve(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Pratiche non configurate sul server' });
  }
  const sha256 = new URL(req.url, 'http://x').searchParams.get('sha256') || '';
  if (!/^[0-9a-fA-F]{64}$/.test(sha256)) {
    return sendJson(res, 400, { ok: false, error: 'sha256 mancante o non valido' });
  }
  const who = praticaAuth(req, sha256.toLowerCase());
  if (!who.ok) {
    return sendJson(res, 401, { ok: false, error: 'Autorizzazione richiesta (token di accesso o invito)' });
  }
  const rec = praticaStore.resolve(sha256.toLowerCase());
  if (!rec) {
    return sendJson(res, 404, { ok: false, error: 'Versione non legata a una pratica nota' });
  }
  return sendJson(res, 200, { ok: true, via: who.via, pratica: { praticaId: rec.praticaId, docId: rec.docId, versioneN: rec.versioneN, nome: rec.nome, stato: rec.stato || '' } });
}

async function handlePraticaComment(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Pratiche non configurate sul server' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const cm = pratiche.sanitizeCommentInput(payload);
  if (!cm) return sendJson(res, 400, { ok: false, error: 'testo mancante o non valido' });
  let sha256;
  let autore = 'controparte';
  let email = '';
  const access = auth.verifyToken(bearerToken(req), APP_TOKEN_SECRET);
  if (access.ok) {
    autore = 'v6';
    sha256 = typeof payload.sha256 === 'string' && /^[0-9a-fA-F]{64}$/.test(payload.sha256)
      ? payload.sha256.toLowerCase() : '';
    if (!sha256) return sendJson(res, 400, { ok: false, error: 'sha256 mancante o non valido' });
  } else if (typeof payload.token === 'string' && payload.token) {
    const chk = invite.verifyInviteToken(payload.token, APP_TOKEN_SECRET);
    if (!chk.ok) return sendJson(res, 401, { ok: false, error: 'Invito non valido (' + chk.reason + ')' });
    sha256 = chk.payload.doc;
    email = chk.payload.to;
  } else {
    return sendJson(res, 401, { ok: false, error: 'Autorizzazione richiesta (token di accesso o invito)' });
  }
  const saved = praticaStore.addComment(sha256, { autore, testo: cm.testo, richiesta: cm.richiesta, email });
  if (!saved) {
    return sendJson(res, 404, { ok: false, error: 'Versione non legata a una pratica nota' });
  }
  /* Mirror autorevole del ciclo di vita (Fase B): la richiesta della controparte
   * su una versione in firma riporta la pratica in negoziazione ANCHE sul
   * server, cosi' il gate firma di V6 Sign si chiude da solo. */
  if (autore === 'controparte') {
    const rec = praticaStore.resolve(sha256);
    if (rec && rec.stato === 'in_firma') {
      praticaStore.setStato(sha256, 'in_negoziazione', Date.now() + pratiche.praticaTtlDays(process.env) * 86400000);
    }
  }
  return sendJson(res, 200, { ok: true, comment: saved });
}

async function handlePraticaComments(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Pratiche non configurate sul server' });
  }
  const sha256 = new URL(req.url, 'http://x').searchParams.get('sha256') || '';
  if (!/^[0-9a-fA-F]{64}$/.test(sha256)) {
    return sendJson(res, 400, { ok: false, error: 'sha256 mancante o non valido' });
  }
  const who = praticaAuth(req, sha256.toLowerCase());
  if (!who.ok) {
    return sendJson(res, 401, { ok: false, error: 'Autorizzazione richiesta (token di accesso o invito)' });
  }
  const rec = praticaStore.resolve(sha256.toLowerCase());
  return sendJson(res, 200, { ok: true, via: who.via, bound: !!rec, stato: (rec || {}).stato || '', comments: praticaStore.listComments(sha256.toLowerCase()) });
}

async function handleAppVerify(req, res) {
  if (!auth.appConfigured(process.env)) {
    return sendJson(res, 503, { ok: false, error: 'Verifica del token non configurata sul server' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const check = auth.verifyToken(payload && payload.token, APP_TOKEN_SECRET);
  if (!check.ok) return sendJson(res, 401, { ok: false, error: 'Token non valido (' + check.reason + ')' });
  return sendJson(res, 200, { ok: true, exp: check.exp });
}

const inviteStore = invite.createInviteStore();
const invitiArrivo = invite.createInvitiArrivoStore();
const eventStore = invite.createEventStore();
const identityStore = invite.createIdentityStore();
const authFlowStore = invite.createAuthFlowStore();
const praticaStore = pratiche.createPraticaStore();
const signedStore = invite.createSignedStore();
const modelStore = invite.createModelStore();

/* Archivio dei documenti firmati: persistenza durabile (un file JSON per
 * documento, base64 dentro). La firma e' un atto giuridico: un riavvio non
 * puo' cancellarla. L'id file e' l'impronta del documento. */
function docFileName(doc) {
  return 'v6-sign-doc-' + String(doc).toLowerCase() + '.json';
}
/* URL pubblico del servizio (per i QR dei certificati): Render lo espone in
 * RENDER_EXTERNAL_URL, in alternativa V6_PUBLIC_URL; senza uno dei due il QR
 * resta col payload testuale. */
function basePubblico() {
  return String(process.env.V6_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
}

/* Registro dei certificati rilasciati: un file per cid con i dati che la
 * pagina pubblica di verifica mostra a chi scansa il QR (numero certificato
 * e' la capability: chi lo conosce vede i dati, nessuna autenticazione). */
function certificatoFileName(cid) {
  return 'v6-sign-cert-' + String(cid).toLowerCase() + '.json';
}
function salvaCertificatoRilasciato(rec) {
  if (!rec || !/^[A-Z0-9-]{8,40}$/.test(String(rec.cid || ''))) return;
  try { persist.salvaJsonCifrato(certificatoFileName(rec.cid), rec); } catch (err) {
    console.error('Salvataggio registro certificato fallito:', err && err.message ? err.message : err);
  }
}

function salvaDocFirmato(doc) {
  const rec = signedStore.serialize().find((r) => r.doc === String(doc).toLowerCase());
  if (rec) persist.salvaJsonCifrato(docFileName(doc), rec);
}
function caricaArchivioFirmati() {
  const rows = [];
  for (const nome of fs.readdirSync(persist.dataDir())) {
    if (!nome.startsWith('v6-sign-doc-') || !nome.endsWith('.json')) continue;
    const rec = persist.leggiJsonCifrato(nome, null);
    if (rec) rows.push(rec);
  }
  if (rows.length) signedStore.hydrate(rows);
}

/* Sign-as-a-Service: chiavi partner da env (V6_SAS_PARTNERS =
 * "partnerId:apiKey:webhookSecret[,altro...]"), envelope in RAM. */
const saasPartners = saas.createPartnerAuth(saas.parsePartnersEnv(process.env.V6_SAS_PARTNERS || ''));
const saasEnvelopes = saas.createEnvelopeStore();
const saasMappaParti = saas.createMappaPartiStore();
const saasRegistrazioni = saas.createRegistrazioniStore();

/* Envelope SaaS: persistenza durabile (tokens e link inclusi: i link di
 * firma restano validi dopo il riavvio). */
function salvaEnvelopes() {
  persistiCritico('v6-saas-envelope', () => persist.salvaJsonCifrato('v6-saas-envelope.json', saasEnvelopes.serialize()));
}
function caricaEnvelopes() {
  const rows = persist.leggiJsonCifrato('v6-saas-envelope.json', null);
  if (Array.isArray(rows) && rows.length) saasEnvelopes.hydrate(rows);
}
function salvaMappaParti() {
  persistiCritico('v6-saas-mappa-parti', () => persist.salvaJsonCifrato('v6-saas-mappa-parti.json', saasMappaParti.serialize()));
}
function caricaMappaParti() {
  const rows = persist.leggiJsonCifrato('v6-saas-mappa-parti.json', null);
  if (Array.isArray(rows) && rows.length) saasMappaParti.hydrate(rows);
}

/* Partner registrati dalla pagina pubblica: persistenza durabile via
 * store-persist (le chiavi sono conservate solo come hash; il webhook secret
 * serve per firmare le notifiche). I partner dell'env hanno la precedenza. */
const SAAS_PARTNER_FILE = 'v6-saas-partner.json';
const SAAS_PARTNER_LEGACY = path.join(os.tmpdir(), SAAS_PARTNER_FILE);
function caricaPartnerRegistrati() {
  const rows = persist.leggiJsonCifrato(SAAS_PARTNER_FILE, SAAS_PARTNER_LEGACY);
  if (!Array.isArray(rows)) return;
  saasRegistrazioni.hydrate(rows);
  for (const r of saasRegistrazioni.list()) {
    /* Le registrazioni con chiavi da attivare (keyHash vuoto) non autenticano
     * nulla: solo le chiavi attivate entrano nel registro di autenticazione. */
    if (r.stato === 'attiva' && r.keyHash) saasPartners.add({ id: r.partnerId, keyHash: r.keyHash, webhookSecret: r.webhookSecret });
  }
}
function salvaPartnerRegistrati() {
  persistiCritico(SAAS_PARTNER_FILE, () => persist.salvaJsonCifrato(SAAS_PARTNER_FILE, saasRegistrazioni.serialize()));
}
caricaPartnerRegistrati();

/* Agenti con potere di firma (firma da V6 Chat): grant (partnerId, mxid).
 * L'azienda li abilita dalla sua dashboard; l'email del firmatario si
 * verifica con codice monouso dedicato (stesso schema del login email). */
const SAAS_AGENTI_FILE = 'v6-saas-agenti.json';
const agentiFirmaStore = saas.createAgentiStore({});
function salvaAgentiFirma() {
  persistiCritico(SAAS_AGENTI_FILE, () => persist.salvaJsonCifrato(SAAS_AGENTI_FILE, agentiFirmaStore.serialize()));
}
agentiFirmaStore.hydrate(persist.leggiJsonCifrato(SAAS_AGENTI_FILE, null) || []);
const agentiEmailCodeStore = login.createEmailCodeStore({
  ttlMs: (APP_LOGIN_CODE_TTL_MIN > 0 && APP_LOGIN_CODE_TTL_MIN <= 60 ? APP_LOGIN_CODE_TTL_MIN : 10) * 60000
});

/* Gate di firma da chat (fatturazione): dipendenze reali del server. */
const gateFirmaChat = saas.createGateFirmaChat({
  leggiRegistro: () => chatMod.leggiRegistro(process.env),
  registrazioni: () => saasRegistrazioni.list(),
  agenti: agentiFirmaStore,
  envelopes: saasEnvelopes,
  partnerIdDi: partnerIdAzienda
});

/* Verifica della grafia di un'azienda (per chi scrive il registro chat):
 * stessa normalizzazione del gate, risposta solo vero/falso col nome
 * canonico della registrazione — mai un elenco di aziende. */
const aziendaVerifica = saas.createAziendaVerifica({
  registrazioni: () => saasRegistrazioni.list()
});

const MOTIVI_GATE_FIRMA = {
  senza_azienda: 'Azienda di appartenenza non impostata: l\u2019amministrazione la assegna dal pannello Organizzazione di V6 Chat.',
  azienda_non_abilitata: 'La tua azienda non ha V6 Sign attivo per la firma da chat.',
  non_abilitato: 'Il tuo account non ha il potere di firma: l\u2019azienda lo abilita dalla sua dashboard V6 Sign (sezione Agenti).',
  quota: 'Quota del piano V6 Sign esaurita per questa azienda.'
};

function rispostaGateFirma(res, gate) {
  const quota = gate.motivo === 'quota' && gate.quota ? ' (' + gate.quota.usate + '/' + gate.quota.limite + ' a ' + gate.quota.periodo + ')' : '';
  return sendJson(res, gate.motivo === 'quota' ? 429 : 403, {
    ok: false,
    motivo: gate.motivo,
    error: (MOTIVI_GATE_FIRMA[gate.motivo] || 'Firma non autorizzata') + quota
  });
}
caricaEnvelopes();
caricaMappaParti();
try { caricaArchivioFirmati(); } catch (_) { /* directory non leggibile: si parte da RAM vuota */ }

/* Depositi certificati (data certa): registro persistente dei documenti
 * caricati per attestazione di esistenza/integrita' (vedi app-depositi.js). */
const depositiStore = depositi.createDepositiStore({});
function salvaDepositi() {
  persistiCritico('v6-sign-depositi', () => persist.salvaJsonAtomico('v6-sign-depositi.json', depositiStore.serialize()));
}
depositiStore.hydrate(persist.leggiJson('v6-sign-depositi.json') || []);

/* Spedizioni certificate (add-on, fuori listino): pratiche complete di
 * documenti pesanti (centinaia di MB) caricate a chunk e certificate come
 * arrivo con un solo atto (vedi app-spedizioni.js). */
const spedizioni = require('./app-spedizioni.js');
const spedizioniStore = spedizioni.createSpedizioniStore({
  dirBase: path.join(persist.percorso(''), 'spedizioni')
});
function salvaSpedizioni() {
  persistiCritico('v6-sign-spedizioni', () => persist.salvaJsonAtomico('v6-sign-spedizioni.json', spedizioniStore.serialize()));
}
spedizioniStore.hydrate(persist.leggiJson('v6-sign-spedizioni.json') || []);

/* V6crediti (add-on): pratiche di credito cedibile con checklist documentale
 * certificata — le voci puntano ai file delle spedizioni certificate (stesso
 * store, stesso tenant): data certa e verifica pubblica per ogni documento.
 * La tipologia e' un template (app-crediti.js); la scheda cedente (KYC) e'
 * condivisa tra le pratiche dell'azienda. */
const crediti = require('./app-crediti.js');
const verificaDoc = require('./app-verifica-doc.js');
const creditiStore = crediti.createCreditiStore({
  spedizioni: spedizioniStore,
  /* Marca temporale RFC 3161 del report di due diligence (P1.2): la stessa
   * TSA di V6 Sign; senza marca il report non esce. */
  tsa: async (bytes) => {
    const r = await tsa.richiediTimestamp(bytes, null, configurazioneTsa());
    return r && r.ok ? Object.assign({}, r, { qualificata: tsa.qualificata(configurazioneTsa()) }) : r;
  }
});
function salvaCrediti() {
  persistiCritico('v6-sign-crediti', () => persist.salvaJsonAtomico('v6-sign-crediti.json', creditiStore.serialize()));
}
creditiStore.hydrate(persist.leggiJson('v6-sign-crediti.json') || {});

const driveMod = require('./app-drive.js');
const rarStream = require('./app-rar-stream.js');
const driveBackupSettingsMod = require('./app-drive-backup-settings.js');
const disamineMod = require('./app-disamine.js');
const driveCredenziali = driveMod.createDriveCredentialsStore({ persist, env: process.env });
const driveBackupImpostazioni = driveBackupSettingsMod.createDriveBackupSettings({ persist, env: process.env });
let disamineManager = null;
let driveClientCache = null;
let driveClientFingerprint = '';

function driveClient() {
  if (String(process.env.V6_CREDITI_DRIVE_OFF || '').trim() === '1') return null;
  if (!driveCredenziali.stato().configurato) return null;
  const values = driveCredenziali.valori();
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify([values.clientId, values.clientSecret, values.refreshToken, values.rootFolderId])).digest('hex');
  if (!driveClientCache || fingerprint !== driveClientFingerprint) {
    driveClientCache = driveMod.createDriveClient({ credenziali: values });
    driveClientFingerprint = fingerprint;
  }
  return driveClientCache;
}

function driveStato() {
  return Object.assign(driveCredenziali.stato(), driveBackupImpostazioni.stato(driveCredenziali.valori().rootFolderId));
}

driveBackup.configura({
  getClient: driveClient,
  attivo: () => driveStato().backupAttivo,
  cartellaId: () => String(driveStato().backupFolderId || '').trim()
});

async function verificaDrive() {
  const client = driveClient();
  if (!client) return { ok: false, error: 'Credenziali Drive incomplete', stato: driveStato() };
  const esito = await client.verificaConnessione();
  const salvato = driveCredenziali.registraVerifica(esito);
  return Object.assign({}, esito, { stato: driveStato(), salvataggio: salvato.ok !== false });
}

/* Professionisti partner e richieste di revisione: persistenza durabile
 * (il registro dell'azienda non si svuota a ogni riavvio). */
const professionistiStore = invite.createProfessionistiStore();
const richiesteRevisione = invite.createRichiesteRevisioneStore();
function salvaProfessionisti() {
  persistiCritico('v6-sign-professionisti', () => persist.salvaJsonAtomico('v6-sign-professionisti.json', professionistiStore.serialize()));
}
function salvaRichiesteRevisione() {
  persistiCritico('v6-sign-richieste-revisione', () => persist.salvaJsonAtomico('v6-sign-richieste-revisione.json', richiesteRevisione.serialize()));
}
professionistiStore.hydrate(persist.leggiJson('v6-sign-professionisti.json') || []);
richiesteRevisione.hydrate(persist.leggiJson('v6-sign-richieste-revisione.json') || []);

/* Servizio di revisione professionale: attivazione per azienda. I
 * professionisti partner sono gestiti da V6 Impresa nella console di
 * amministrazione (vista classica): la dashboard azienda puo solo attivare
 * il servizio e, con il servizio attivo, inviare ai partner. Senza servizio
 * attivo resta disponibile il parere interno gratuito. */
const SERVIZIO_REVISIONE_FILE = 'v6-sign-servizio-revisione.json';
let servizioRevisione = persist.leggiJson(SERVIZIO_REVISIONE_FILE) || {};
if (typeof servizioRevisione !== 'object' || Array.isArray(servizioRevisione) || !servizioRevisione) servizioRevisione = {};
function salvaServizioRevisione() { persistiCritico(SERVIZIO_REVISIONE_FILE, () => persist.salvaJsonAtomico(SERVIZIO_REVISIONE_FILE, servizioRevisione)); }
function servizioAttivo(email) {
  const rec = servizioRevisione[String(email || '').trim().toLowerCase()];
  return !!(rec && rec.attivo);
}

/* Impostazioni della dashboard azienda (per tenant, per email): nome di
 * esercizio e preferenze di notifica del documento completato. */
const IMPOSTAZIONI_FILE = 'v6-sign-impostazioni.json';
let impostazioniAziende = persist.leggiJson(IMPOSTAZIONI_FILE) || {};
if (typeof impostazioniAziende !== 'object' || Array.isArray(impostazioniAziende) || !impostazioniAziende) impostazioniAziende = {};
function salvaImpostazioni() { persistiCritico(IMPOSTAZIONI_FILE, () => persist.salvaJsonAtomico(IMPOSTAZIONI_FILE, impostazioniAziende)); }
function impostazioniDi(email) {
  const rec = impostazioniAziende[String(email || '').trim().toLowerCase()] || {};
  const copie = (rec.notifiche && Array.isArray(rec.notifiche.copie)) ? rec.notifiche.copie : [];
  return {
    nome: typeof rec.nome === 'string' ? rec.nome : '',
    notifiche: { pdfCompletato: !(rec.notifiche && rec.notifiche.pdfCompletato === false), copie },
    consegna: { pdfNelWebhook: !!(rec.consegna && rec.consegna.pdfNelWebhook) },
    firmaSemplice: rec.firmaSemplice === true
  };
}

/* Campioni firma dell'azienda (firma con un clic): PNG in base64 salvati
 * nelle impostazioni (firma, iniziali, timbro). Chi invia sceglie invito per
 * invito se allegarli (opt-in nel token): il link d'invito resta un bearer
 * token e la firma ufficiale dell'azienda non deve viaggiare con qualsiasi
 * link inoltrato. Limiti: PNG valido, 100 KB l'uno. */
const CAMPIONI_MAX_BYTES = 100 * 1024;
const CAMPIONI_TIPI = ['firma', 'iniziali', 'timbro'];
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function pngBase64Valido(valore) {
  const s = String(valore || '').trim();
  if (!s) return null;
  const dati = /^data:image\/png;base64,(.+)$/s.exec(s);
  const b64 = dati ? dati[1] : s;
  if (!b64 || b64.length > Math.ceil(CAMPIONI_MAX_BYTES / 3) * 4 + 8 || !/^[A-Za-z0-9+/=\r\n]+$/.test(b64)) return null;
  let buf;
  try { buf = Buffer.from(b64, 'base64'); } catch (_) { return null; }
  if (!buf.length || buf.length > CAMPIONI_MAX_BYTES || !buf.subarray(0, 8).equals(PNG_MAGIC)) return null;
  /* Un PNG valido comincia sempre col chunk IHDR (lunghezza a 8..12, tipo a
   * 12..16): senza, e' un file troncato che romperebbe l'assemblaggio PDF. */
  if (buf.length < 24 || buf.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
  return buf.toString('base64');
}
function campioniDi(email) {
  const rec = impostazioniAziende[String(email || '').trim().toLowerCase()] || {};
  const src = (rec.campioni && typeof rec.campioni === 'object' && !Array.isArray(rec.campioni)) ? rec.campioni : {};
  const out = {};
  for (const t of CAMPIONI_TIPI) {
    const v = typeof src[t] === 'string' ? src[t].trim() : '';
    if (v) out[t] = v;
  }
  return out;
}

/* Switch dei controlli automatici sui documenti (per azienda, default ON):
 * controllo.piva = controllo checksum/confronto della P.IVA nei PDF,
 * controllo.vies = query al registro IVA europeo VIES. */
function controlloDi(email) {
  const rec = impostazioniAziende[String(email || '').trim().toLowerCase()] || {};
  const src = (rec.controllo && typeof rec.controllo === 'object' && !Array.isArray(rec.controllo)) ? rec.controllo : {};
  return { piva: src.piva !== false, vies: src.vies !== false };
}

/* Firma elettronica semplice (FES): opt-in per azienda, default OFF. Attiva,
 * la pagina firma offre alla parte aziendale di firmare il documento SENZA
 * pagina di certificato e senza timestamp TSA: la firma resta valida
 * (art. 24 CAD, art. 25 eIDAS) ma con peso probatorio minore, e il documento
 * lo dichiara con la nota FES al posto del certificato. Il registro eventi
 * del server resta in ogni caso: la traccia minima non si disattiva. */
function firmaSempliceDi(email) {
  const rec = impostazioniAziende[String(email || '').trim().toLowerCase()] || {};
  return rec.firmaSemplice === true;
}

/* Dati azienda del generatore di timbro (ragione sociale, P.IVA, sede...):
 * testo semplice salvato accanto ai campioni per non ridigitare tutto a ogni
 * generazione. Bianca la lista: chiavi note, valori stringa brevi. */
const TIMBRO_DATI_CAMPI = ['ragione_sociale', 'forma_giuridica', 'titolare', 'indirizzo', 'cap', 'citta', 'provincia', 'piva', 'cf', 'cf_titolare', 'rea', 'sdi', 'pec', 'email', 'telefono', 'colore', 'forma'];
/* Nome da mostrare all'azienda: il nome dalle impostazioni se c'e', altrimenti
 * quello della registrazione (le aziende registrate via API SaaS non hanno
 * impostazioni compilate, ma il nome dalla registrazione c'e' sempre). */
function nomeAziendaDi(email) {
  const mail = String(email || '').trim().toLowerCase();
  const reg = emailRegistrata(mail);
  return impostazioniDi(mail).nome || (reg && reg.azienda) || '';
}
function timbroDatiDi(email) {
  const rec = impostazioniAziende[String(email || '').trim().toLowerCase()] || {};
  const src = rec.timbroDati;
  if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
  const out = {};
  for (const k of TIMBRO_DATI_CAMPI) {
    const v = typeof src[k] === 'string' ? src[k].trim().slice(0, 120) : '';
    if (v) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/* Billing Stripe (Checkout + webhook): senza env resta spento e l'API
 * risponde 503 con istruzioni. I prezzi live sono i price ID Stripe. */
const stripeBilling = saas.createStripeBilling({
  chiave: process.env.STRIPE_SECRET_KEY,
  prezzi: {
    starter: process.env.STRIPE_PRICE_STARTER,
    business: process.env.STRIPE_PRICE_BUSINESS,
    enterprise: process.env.STRIPE_PRICE_ENTERPRISE
  }
});

/* ---------- Depositi certificati (data certa) ----------
 * L'azienda carica un documento (anche gia' firmato a penna) e riceve
 * l'attestazione di esistenza/integrita': hash sha256, catena di hash dei
 * depositi, marca temporale RFC 3161 (best-effort) e certificato PDF.
 * Attesta esistenza e data certa, NON l'autenticita' delle firme a penna. */
function registraDeposito({ tenant, azienda, nome, bytes }) {
  const esito = depositiStore.crea({ tenant, azienda, nome, bytes });
  if (!esito.ok) return esito;
  return depositiStore.ancoraTsa(esito.deposito.id).then((tsa) => {
    salvaDepositi();
    return Object.assign(esito, { tsa: tsa.tsa || null });
  });
}

function registraDepositoLotto({ tenant, azienda, nome, dichiarati, note, files }) {
  const esito = depositiStore.creaLotto({ tenant, azienda, nome, dichiarati, note, files });
  if (!esito.ok) return esito;
  return depositiStore.ancoraTsa(esito.deposito.id).then((tsa) => {
    salvaDepositi();
    return Object.assign(esito, { tsa: tsa.tsa || null });
  });
}

function depositoWebhook(reg, rec) {
  if (!reg || !reg.callbackUrl || !rec) return;
  saasWebhookQueue.accoda({
    url: reg.callbackUrl,
    body: JSON.stringify({
      event: 'deposito.creato',
      deposito: {
        id: rec.id,
        cid: rec.cid,
        nome: rec.nome,
        sha256: rec.sha256,
        depositatoAt: rec.depositatoAt,
        tsa: rec.tsa ? { ok: rec.tsa.ok === true, at: rec.tsa.at || null, tsaUrl: rec.tsa.tsaUrl || null } : null
      },
      timestamp: new Date().toISOString()
    }),
    secret: reg.webhookSecret,
    evento: 'deposito.creato',
    envelopeId: rec.id
  });
}

function sendPdf(res, bytes, nomeFile) {
  const corpo = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': corpo.length,
    'Content-Disposition': 'inline; filename="' + String(nomeFile || 'documento.pdf').replace(/[^ -~]/g, '_').replace(/"/g, '') + '"',
    'Cache-Control': 'no-store'
  });
  res.end(corpo);
}

async function handleSaasDepositoCrea(req, res) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  let bytes;
  try {
    bytes = Buffer.from(String((payload && payload.pdfBase64) || ''), 'base64');
  } catch (_) {
    return sendJson(res, 400, { ok: false, error: 'pdfBase64 non valido' });
  }
  const esito = await registraDeposito({
    tenant: auth.partnerId,
    azienda: auth.azienda || auth.partnerId,
    nome: payload && payload.nome,
    bytes
  });
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  const reg = saasRegistrazioni.get(auth.partnerId);
  depositoWebhook(reg, esito.deposito);
  audit.append(auth.partnerId, 'deposito-creato', { cid: esito.deposito.cid, sha256: esito.deposito.sha256 });
  const certificato = await depositiStore.certificato(esito.deposito.id);
  return sendJson(res, 200, {
    ok: true,
    deposito: depositiStore.lista(auth.partnerId)[0] || null,
    certificato: certificato ? certificato.toString('base64') : null
  });
}

async function handleSaasDepositiLista(req, res) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  return sendJson(res, 200, { ok: true, depositi: depositiStore.lista(auth.partnerId) });
}

async function handleSaasDepositoDettaglio(req, res, id) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  const rec = depositiStore.get(id);
  if (!rec || rec.tenant !== auth.partnerId) return sendJson(res, 404, { ok: false, error: 'Deposito non trovato' });
  return sendJson(res, 200, { ok: true, deposito: depositiStore.lista(auth.partnerId).find((d) => d.id === id) || null });
}

async function handleSaasDepositoDocumento(req, res, id) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  const rec = depositiStore.get(id);
  if (!rec || rec.tenant !== auth.partnerId) return sendJson(res, 404, { ok: false, error: 'Deposito non trovato' });
  const bytes = await depositiStore.documentoConCertificato(id);
  if (!bytes) return sendJson(res, 404, { ok: false, error: 'Documento non piu conservato' });
  return sendPdf(res, bytes, rec.nome);
}

async function handleSaasDepositoCertificato(req, res, id) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  const rec = depositiStore.get(id);
  if (!rec || rec.tenant !== auth.partnerId) return sendJson(res, 404, { ok: false, error: 'Deposito non trovato' });
  const pdf = await depositiStore.certificato(id);
  if (!pdf) return sendJson(res, 404, { ok: false, error: 'Certificato non disponibile' });
  return sendPdf(res, pdf, 'certificato-' + rec.cid + '.pdf');
}

/* ---------- Spedizioni certificate via API (add-on) ----------
 * Le stesse spedizioni della dashboard aziendale (stesso store, stessi
 * limiti, stesso tenant = partnerId) aperte ai prodotti esterni con la
 * chiave API SaaS: la pratica pesante (es. crediti Superbonus) viene
 * caricata a chunk e certificata all'arrivo PRIMA dell'analisi. */
function spedizioneWebhook(reg, rec) {
  if (!reg || !reg.callbackUrl || !rec) return;
  saasWebhookQueue.accoda({
    url: reg.callbackUrl,
    body: JSON.stringify({
      event: 'spedizione.chiusa',
      spedizione: {
        id: rec.id,
        cid: rec.cid,
        nome: rec.nome,
        fileCount: Array.isArray(rec.files) ? rec.files.length : 0,
        manifestHash: rec.manifestHash,
        chiusaAt: rec.chiusaAt,
        tsa: rec.tsa ? { ok: rec.tsa.ok === true, at: rec.tsa.at || null, tsaUrl: rec.tsa.tsaUrl || null } : null
      },
      timestamp: new Date().toISOString()
    }),
    secret: reg.webhookSecret,
    evento: 'spedizione.chiusa',
    envelopeId: rec.id
  });
}

async function handleSaasSpedizioniLista(req, res) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  return sendJson(res, 200, {
    ok: true,
    addon: true,
    limiti: { fileMax: spedizioni.FILE_MAX, fileByteMax: spedizioni.FILE_BYTE_MAX, totByteMax: spedizioni.TOT_BYTE_MAX, chunk: spedizioni.CHUNK, importByteMax: spedizioni.IMPORT_BYTE_MAX },
    spedizioni: spedizioniStore.lista(auth.partnerId)
  });
}

async function handleSaasSpedizioneCrea(req, res) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const esito = spedizioniStore.crea({
    tenant: auth.partnerId,
    azienda: auth.azienda || auth.partnerId,
    nome: payload && payload.nome,
    dichiarati: payload && payload.dichiarati,
    note: payload && payload.note,
    conservazione: !!(payload && payload.conservazione)
  });
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaSpedizioni();
  audit.append(auth.partnerId, 'spedizione-creata', { id: esito.spedizione.id, nome: esito.spedizione.nome, via: 'api' });
  return sendJson(res, 200, { ok: true, spedizione: spedizioniStore.lista(auth.partnerId)[0] || null });
}

async function handleSaasSpedizioneDettaglio(req, res, id) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  const vista = spedizioniStore.lista(auth.partnerId).find((s) => s.id === id);
  if (!vista) return sendJson(res, 404, { ok: false, error: 'Spedizione non trovata' });
  return sendJson(res, 200, { ok: true, spedizione: vista });
}

async function handleSaasSpedizioneFile(req, res, id) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const esito = spedizioniStore.registraFile(id, auth.partnerId, {
    nome: payload && payload.nome,
    dimensione: payload && payload.dimensione,
    chunkTotal: payload && payload.chunkTotal
  });
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaSpedizioni();
  return sendJson(res, 200, { ok: true, file: { id: esito.file.id, nome: esito.file.nome, chunkTotal: esito.file.chunkTotal, chunkSize: esito.file.chunkSize } });
}

async function handleSaasSpedizioneChunk(req, res, id, fileId, seq) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  let buf;
  try {
    buf = await readBufferBody(req, spedizioni.CHUNK + 65536);
  } catch (err) {
    return sendJson(res, 413, { ok: false, error: err.message });
  }
  const esito = spedizioniStore.chunk(id, fileId, auth.partnerId, Number(seq), buf);
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaSpedizioni();
  return sendJson(res, 200, { ok: true, ricevuti: esito.ricevuti, chunkTotal: esito.chunkTotal });
}

async function handleSaasSpedizioneChiudi(req, res, id) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  const esito = await spedizioniStore.chiudi(id, auth.partnerId);
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  const tsa = await spedizioniStore.ancoraTsa(id, auth.partnerId);
  salvaSpedizioni();
  audit.append(auth.partnerId, 'spedizione-chiusa', { cid: esito.spedizione.cid, fileCount: esito.spedizione.files.length, manifestHash: esito.spedizione.manifestHash, via: 'api' });
  const reg = saasRegistrazioni.get(auth.partnerId);
  spedizioneWebhook(reg, esito.spedizione);
  const pdf = await spedizioniStore.certificato(id, auth.partnerId);
  return sendJson(res, 200, {
    ok: true,
    spedizione: spedizioniStore.lista(auth.partnerId).find((s) => s.id === id) || null,
    tsa: tsa && tsa.tsa ? tsa.tsa : null,
    certificato: pdf ? pdf.toString('base64') : null
  });
}

async function handleSaasSpedizioneCertificato(req, res, id) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  const rec = spedizioniStore.mio(id, auth.partnerId);
  if (!rec || rec.stato !== 'chiusa') return sendJson(res, 404, { ok: false, error: 'Spedizione non trovata o non ancora chiusa' });
  const pdf = await spedizioniStore.certificato(id, auth.partnerId);
  if (!pdf) return sendJson(res, 404, { ok: false, error: 'Certificato non disponibile' });
  return sendPdf(res, pdf, 'certificato-' + rec.cid + '.pdf');
}

async function handleSaasSpedizioneFileDl(req, res, id, fileId) {
  const auth = saasAuthOk(req, res);
  if (!auth) return;
  const rec = spedizioniStore.mio(id, auth.partnerId);
  const f = rec && (rec.files || []).find((x) => x.id === fileId);
  if (!rec || !f || !f.sha256) return sendJson(res, 404, { ok: false, error: 'File non trovato' });
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': f.dimensione,
    'Content-Disposition': 'attachment; filename="' + String(f.nome).replace(/[^ -~]/g, '_').replace(/"/g, '') + '"',
    'Cache-Control': 'no-store'
  });
  const esito = await spedizioniStore.scaricaFile(id, fileId, auth.partnerId, (buf) => res.write(buf));
  if (!esito.ok) {
    try { res.end(); } catch (_) { /* ignora */ }
    return;
  }
  res.end();
}

/* Verifica pubblica del certificato (il numero di certificato e' la
 * capability): per i depositi cerca nel registro depositi, per le firme nel
 * registro dei certificati rilasciati. Risponde senza segreti (niente token
 * TSA, niente hash di chiavi): la pagina /verifica/<cid> confronta poi l'
 * impronta del file sul dispositivo di chi verifica. */
function handleVerificaCertificato(req, res, cid) {
  const id = String(cid || '').trim();
  if (!/^[A-Za-z0-9-]{6,40}$/.test(id)) return sendJson(res, 400, { ok: false, error: 'Numero certificato non valido' });
  const dep = depositiStore.lista().find((d) => d.cid === id);
  if (dep) {
    return sendJson(res, 200, {
      ok: true, tipo: dep.tipo === 'lotto' ? 'lotto' : 'deposito', cid: id,
      nome: dep.nome, azienda: dep.azienda || dep.tenant || '',
      data: dep.depositatoAt, hash: dep.sha256,
      tsa: dep.tsa || null, catena: dep.catena || null
    });
  }
  const sped = spedizioniStore.lista().find((s) => s.cid === id);
  if (sped) {
    return sendJson(res, 200, {
      ok: true, tipo: 'spedizione', cid: id,
      nome: sped.nome, azienda: sped.azienda || sped.tenant || '',
      data: sped.depositatoAt, hash: sped.sha256,
      fileCount: sped.fileCount || 0,
      tsa: sped.tsa || null, catena: sped.catena || null
    });
  }
  const rec = persist.leggiJsonCifrato(certificatoFileName(id), null);
  if (!rec || rec.tipo !== 'firma') return sendJson(res, 404, { ok: false, error: 'Certificato non trovato: controlla il numero nel QR' });
  return sendJson(res, 200, {
    ok: true, tipo: 'firma', cid: id,
    nome: rec.nome || 'documento',
    data: rec.issued || null, hash: rec.docSha || '',
    root: rec.root || '',
    tsa: rec.tsa && rec.tsa.tsr ? { ok: true, tsaUrl: rec.tsa.tsaUrl, at: rec.tsa.at } : null
  });
}

function partnerDiEmailDepositi(mail) {
  const m = String(mail || '').trim().toLowerCase();
  return saasRegistrazioni.list().filter((r) => String(r.email || '').trim().toLowerCase() === m && r.stato === 'attiva');
}

async function handleGestioneDepositiLista(req, res) {
  if (!accessOk(req, res)) return;
  const mail = emailAzienda(req);
  const idsMiei = new Set(partnerDiEmailDepositi(mail).map((r) => r.partnerId));
  idsMiei.add('email:' + mail);
  const tutti = depositiStore.lista();
  return sendJson(res, 200, {
    ok: true,
    miei: tutti.filter((d) => idsMiei.has(d.tenant)),
    registro: tutti
  });
}

async function handleGestioneDepositoCrea(req, res) {
  if (!accessOk(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const mail = emailAzienda(req);
  if (!mail) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  let bytes;
  try {
    bytes = Buffer.from(String((payload && payload.pdfBase64) || ''), 'base64');
  } catch (_) {
    return sendJson(res, 400, { ok: false, error: 'pdfBase64 non valido' });
  }
  const reg = partnerDiEmailDepositi(mail)[0] || null;
  const tenant = reg ? reg.partnerId : 'email:' + mail;
  const esito = await registraDeposito({
    tenant,
    azienda: reg ? reg.azienda : 'V6 Impresa',
    nome: payload && payload.nome,
    bytes
  });
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  audit.append(mail, 'deposito-creato', { cid: esito.deposito.cid, sha256: esito.deposito.sha256 });
  return sendJson(res, 200, { ok: true, deposito: depositiStore.lista(tenant)[0] || null });
}

/* Lotto di depositi: un insieme di file (pdf, word, excel, ...) certificato
 * in un solo atto come attestazione di ricevimento. Il server calcola l'hash
 * di ogni file e conserva solo il manifesto: i contenuti non restano sul
 * server e il certificato lo dichiara. */
async function handleGestioneDepositoLottoCrea(req, res) {
  if (!accessOk(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const mail = emailAzienda(req);
  if (!mail) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const rawFiles = Array.isArray(payload && payload.files) ? payload.files : [];
  if (!rawFiles.length) return sendJson(res, 400, { ok: false, error: 'Nessun file nel lotto' });
  const files = [];
  for (const f of rawFiles) {
    let bytes;
    try {
      bytes = Buffer.from(String((f && f.pdfBase64) || ''), 'base64');
    } catch (_) {
      return sendJson(res, 400, { ok: false, error: 'File non valido nel lotto' });
    }
    files.push({ nome: f && f.nome, bytes });
  }
  const reg = partnerDiEmailDepositi(mail)[0] || null;
  const tenant = reg ? reg.partnerId : 'email:' + mail;
  const esito = await registraDepositoLotto({
    tenant,
    azienda: reg ? reg.azienda : 'V6 Impresa',
    nome: payload && payload.nome,
    dichiarati: payload && payload.dichiarati,
    note: payload && payload.note,
    files
  });
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  audit.append(mail, 'deposito-lotto-creato', { cid: esito.deposito.cid, fileCount: esito.deposito.files.length, manifestHash: esito.deposito.manifestHash });
  return sendJson(res, 200, { ok: true, lotto: depositiStore.lista(tenant)[0] || null });
}

async function handleGestioneDepositoLottoCertificato(req, res, id) {
  if (!accessOk(req, res)) return;
  const rec = depositiStore.get(id);
  if (!rec || rec.tipo !== 'lotto') return sendJson(res, 404, { ok: false, error: 'Lotto non trovato' });
  const pdf = await depositiStore.certificato(id);
  if (!pdf) return sendJson(res, 404, { ok: false, error: 'Certificato non disponibile' });
  return sendPdf(res, pdf, 'certificato-' + rec.cid + '.pdf');
}

/* ── Spedizioni certificate (add-on, fuori listino) ──────────────────────
 * Pratiche complete di documenti pesanti (centinaia di MB) caricate a chunk
 * da 8 MB o importate da link (Drive, URL diretto), certificate come ARRIVO
 * con un solo atto: sha256 per file, manifesto in catena, marca temporale,
 * certificato di ricevimento. Due modalita': conservazione (i file restano
 * scaricabili, cifrati a chunk) o manifesto (solo certificato). */
function tenantSpedizioni(req) {
  const mail = emailAzienda(req);
  if (!mail) return null;
  const reg = partnerDiEmailDepositi(mail)[0] || null;
  return { tenant: reg ? reg.partnerId : 'email:' + mail, azienda: reg ? reg.azienda : 'V6 Impresa', mail };
}

/* Nome dell'azienda per un tenant: registro cedenti (aziende inserite a mano
 * dall'operatore), poi registrazione SaaS, poi il tenant stesso. */
function nomeAziendaTenant(tenant) {
  const t = String(tenant || '');
  const ced = creditiStore.nomeCedente(t);
  if (ced && ced !== t) return ced;
  const reg = saasRegistrazioni.list().find((r) => r.partnerId === t);
  if (reg && reg.azienda) return reg.azienda;
  return t;
}

/* L'operatore puo' lavorare "per conto di" un cedente (finche' non c'e' il
 * dataroom carica lui la documentazione dell'azienda): per la creazione il
 * tenant arriva nel payload, per i passi successivi si ricava dalla
 * spedizione stessa. Un'azienda tenant vede invece solo le sue spedizioni. */
function tenantSpedizionePer(req, id, payload) {
  const t = tenantSpedizioni(req);
  if (!t) return null;
  if (isTenant(req)) return t;
  const richiesto = String((payload && payload.tenant) || '').trim();
  if (richiesto && richiesto !== t.tenant) {
    return { tenant: richiesto, azienda: nomeAziendaTenant(richiesto), mail: t.mail };
  }
  if (id) {
    const rec = spedizioniStore.lista().find((x) => x.id === String(id));
    if (rec && rec.tenant !== t.tenant) {
      return { tenant: rec.tenant, azienda: rec.azienda || nomeAziendaTenant(rec.tenant), mail: t.mail };
    }
  }
  return t;
}

async function handleGestioneSpedizioniLista(req, res) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizioni(req);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const tutte = spedizioniStore.lista();
  const registro = isTenant(req) ? [] : tutte;
  return sendJson(res, 200, {
    ok: true,
    addon: true,
    limiti: { fileMax: spedizioni.FILE_MAX, fileByteMax: spedizioni.FILE_BYTE_MAX, totByteMax: spedizioni.TOT_BYTE_MAX, chunk: spedizioni.CHUNK, importByteMax: spedizioni.IMPORT_BYTE_MAX },
    miei: tutte.filter((s) => s.tenant === t.tenant),
    registro
  });
}

async function handleGestioneSpedizioneCrea(req, res) {
  if (!accessOk(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const t = tenantSpedizionePer(req, null, payload);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const esito = spedizioniStore.crea({
    tenant: t.tenant,
    azienda: t.azienda,
    nome: payload && payload.nome,
    dichiarati: payload && payload.dichiarati,
    note: payload && payload.note,
    conservazione: !!(payload && payload.conservazione)
  });
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaSpedizioni();
  audit.append(t.mail, 'spedizione-creata', { id: esito.spedizione.id, nome: esito.spedizione.nome });
  return sendJson(res, 200, { ok: true, spedizione: spedizioniStore.lista(t.tenant)[0] || null });
}

async function handleGestioneSpedizioneFile(req, res, id) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizionePer(req, id);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const esito = spedizioniStore.registraFile(id, t.tenant, {
    nome: payload && payload.nome,
    dimensione: payload && payload.dimensione,
    chunkTotal: payload && payload.chunkTotal
  });
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaSpedizioni();
  return sendJson(res, 200, { ok: true, file: { id: esito.file.id, nome: esito.file.nome, chunkTotal: esito.file.chunkTotal, chunkSize: esito.file.chunkSize } });
}

async function handleGestioneSpedizioneChunk(req, res, id, fileId, seq) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizionePer(req, id);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  let buf;
  try {
    buf = await readBufferBody(req, spedizioni.CHUNK + 65536);
  } catch (err) {
    return sendJson(res, 413, { ok: false, error: err.message });
  }
  const esito = spedizioniStore.chunk(id, fileId, t.tenant, Number(seq), buf);
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaSpedizioni();
  return sendJson(res, 200, { ok: true, ricevuti: esito.ricevuti, chunkTotal: esito.chunkTotal });
}

async function handleGestioneSpedizioneChiudi(req, res, id) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizionePer(req, id);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const esito = await spedizioniStore.chiudi(id, t.tenant);
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  const tsa = await spedizioniStore.ancoraTsa(id, t.tenant);
  salvaSpedizioni();
  if (!esito.giaChiusa) {
    audit.append(t.mail, 'spedizione-chiusa', { cid: esito.spedizione.cid, fileCount: esito.spedizione.files.length, manifestHash: esito.spedizione.manifestHash });
    chatMod.scriviAudit(process.env, 'documenti', 'spedizioni', 'Spedizione certificata: ' + esito.spedizione.nome + ' (' + esito.spedizione.files.length + ' file, ' + esito.spedizione.cid + ')').catch(() => null);
  }
  if (new URL(req.url, 'http://x').searchParams.get('asincrono') === '1') {
    if (!disamineManager) return sendJson(res, 503, { ok: false, error: 'Coda disamine non disponibile' });
    const avvio = disamineManager.avvia({ tenant: t.tenant, spedizioneId: id, origine: 'dataroom' });
    if (!avvio.ok) return sendJson(res, 400, { ok: false, error: avvio.error });
    return sendJson(res, 202, { ok: true, spedizione: spedizioniStore.lista(t.tenant)[0] || null, tsa: tsa && tsa.tsa ? tsa.tsa : null, job: avvio.job });
  }
  /* Documenti arrivati e certificati: il sistema li analizza e propone le
   * associazioni (KYC e checklist) con le bozze di report delle pratiche. */
  let analisi = null;
  try {
    const esitoAnalisi = await analizzaCedente(t.tenant);
    if (esitoAnalisi.ok) analisi = esitoAnalisi.analisi;
  } catch (_) { /* l'analisi non blocca mai la certificazione */ }
  return sendJson(res, 200, { ok: true, spedizione: spedizioniStore.lista(t.tenant)[0] || null, tsa: tsa && tsa.tsa ? tsa.tsa : null, analisi });
}

async function handleGestioneSpedizioneImporta(req, res, id) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizionePer(req, id);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const cartellaId = spedizioni.idCartellaDriveDaLink(payload && payload.url);
  if (cartellaId) {
    const client = driveClient();
    if (!client) return sendJson(res, 400, { ok: false, error: 'Configura prima le credenziali Drive complete nelle Impostazioni' });
    const esito = await spedizioniStore.importaDriveCartella(id, t.tenant, cartellaId, client);
    salvaSpedizioni();
    if (!esito.ok) return sendJson(res, 502, { ok: false, error: esito.error });
    audit.append(t.mail, 'spedizione-import-cartella', { id, cartellaId, importati: esito.importati.length, saltati: esito.saltati.length + esito.errori.length });
    return sendJson(res, 200, Object.assign({ ok: true, cartellaImportata: true }, esito));
  }
  const esito = await spedizioniStore.importaLink(id, t.tenant, payload && payload.url, payload && payload.nome);
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaSpedizioni();
  audit.append(t.mail, 'spedizione-import-link', { id, nome: esito.nome, dimensione: esito.dimensione });
  return sendJson(res, 200, { ok: true, fileId: esito.fileId, nome: esito.nome, dimensione: esito.dimensione });
}

async function handleGestioneSpedizioneCertificato(req, res, id) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizionePer(req, id);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const rec = spedizioniStore.mio(id, t.tenant);
  if (!rec || rec.stato !== 'chiusa') return sendJson(res, 404, { ok: false, error: 'Spedizione non trovata o non ancora chiusa' });
  const pdf = await spedizioniStore.certificato(id, t.tenant);
  if (!pdf) return sendJson(res, 404, { ok: false, error: 'Certificato non disponibile' });
  return sendPdf(res, pdf, 'certificato-' + rec.cid + '.pdf');
}

async function handleGestioneSpedizioneFileDl(req, res, id, fileId) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizionePer(req, id);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const rec = spedizioniStore.mio(id, t.tenant);
  const f = rec && (rec.files || []).find((x) => x.id === fileId);
  if (!rec || !f || !f.sha256) return sendJson(res, 404, { ok: false, error: 'File non trovato' });
  /* Un documento estratto da un archivio (.zip) si scarica con ?entry=...:
   * il nome interno individua il file dentro l'archivio del padre. */
  const entry = new URL(req.url, 'http://x').searchParams.get('entry');
  if (entry) {
    const driveFileId = creditiStore.driveFilePerEntry(t.tenant, id, fileId, entry);
    if (driveFileId) {
      const dati = await leggiDriveBuffer(String(driveFileId), ARCHIVIO_FILE_MAX_BYTE);
      if (!dati) return sendJson(res, 404, { ok: false, error: 'File estratto non disponibile su Drive' });
      const nomeInterno = entry.split('/').pop() || 'documento';
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': dati.length,
        'Content-Disposition': 'attachment; filename="' + String(nomeInterno).replace(/[^ -~]/g, '_').replace(/"/g, '') + '"',
        'Cache-Control': 'no-store'
      });
      res.end(dati);
      return;
    }
    const buf = await leggiFileDecifrato(id, fileId, t.tenant, ARCHIVIO_FILE_MAX_BYTE);
    const dati = buf ? await datiEntryInArchivio(buf, f.nome.split('/')[0], entry) : null;
    if (!dati) return sendJson(res, 404, { ok: false, error: 'File interno all\u2019archivio non trovato' });
    const nomeInterno = entry.split('/').pop() || 'documento';
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': dati.length,
      'Content-Disposition': 'attachment; filename="' + String(nomeInterno).replace(/[^ -~]/g, '_').replace(/"/g, '') + '"',
      'Cache-Control': 'no-store'
    });
    res.end(dati);
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': f.dimensione,
    'Content-Disposition': 'attachment; filename="' + String(f.nome).replace(/[^ -~]/g, '_').replace(/"/g, '') + '"',
    'Cache-Control': 'no-store'
  });
  const esito = await spedizioniStore.scaricaFile(id, fileId, t.tenant, (buf) => res.write(buf));
  if (!esito.ok) {
    try { res.end(); } catch (_) { /* ignora */ }
    return;
  }
  res.end();
}

async function handleGestioneSpedizioneElimina(req, res, id) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizionePer(req, id);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const rec = spedizioniStore.mio(id, t.tenant);
  const ok = spedizioniStore.elimina(id, t.tenant);
  if (!ok) return sendJson(res, 404, { ok: false, error: 'Spedizione non trovata' });
  salvaSpedizioni();
  audit.append(t.mail, 'spedizione-eliminata', { id, nome: rec && rec.nome, fileCount: rec && (rec.files || []).length, chiusa: rec && rec.stato === 'chiusa' });
  return sendJson(res, 200, { ok: true });
}

/* ---------- V6crediti: operativa di due diligence (add-on) ----------
 * NON e' un self-service: le pratiche si aprono e si verificano dalla
 * console dell'operatore V6 (che sceglie l'azienda cedente); le aziende
 * vedono le LORO pratiche in sola lettura e caricano i documenti nelle
 * spedizioni certificate (il dataroom sara' il punto di raccolta). La
 * scheda cedente (KYC) si compila sul tenant del cedente. */
async function handleGestioneCreditiLista(req, res) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizioni(req);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const tutte = creditiStore.listaPratiche();
  const registro = isTenant(req) ? [] : tutte;
  return sendJson(res, 200, {
    ok: true,
    addon: true,
    tipologie: creditiStore.tipologie(),
    miei: tutte.filter((p) => p.tenant === t.tenant),
    registro,
    archiviate: isTenant(req) ? [] : creditiStore.listaPraticheArchiviate()
  });
}

/* Impostazioni OCR della console V6crediti: la chiave si salva qui (mai
 * restituita: lo stato dice solo se c'e' e da dove viene) e ha la precedenza
 * sulla variabile d'ambiente; con essa il contatore delle pagine processate,
 * base per le soglie di consumo del piano. */
/* Vista portafoglio per cedente: crediti aggregati per esito (5 livelli)
 * con importi nominale/cedibile e lotti pronti per la proposta
 * all'acquirente. L'operatore puo' leggere il portafoglio di qualunque
 * cedente (?tenant=...); l'azienda vede solo il suo. */
async function handleGestioneCreditiPortafoglio(req, res) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizioni(req);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const u = new URL(req.url, 'http://x');
  const tenantRichiesto = String(u.searchParams.get('tenant') || '').trim();
  const tenant = !isTenant(req) && tenantRichiesto ? tenantRichiesto : t.tenant;
  const esito = creditiStore.portafoglio(tenant);
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  return sendJson(res, 200, esito);
}

async function handleGestioneCreditiImpostazioni(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (req.method === 'POST') {
    let payload;
    try {
      payload = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
    if (payload && payload.chiave !== undefined) {
      const k = String(payload.chiave || '').trim();
      if (k && k.length < 16) return sendJson(res, 400, { ok: false, error: 'La chiave non sembra una chiave Mistral (troppo corta)' });
      if (k) impostazioniSistema.ocrChiave = k;
      else delete impostazioniSistema.ocrChiave;
      salvaImpostazioniSistema();
      audit.append('operatore', 'crediti-ocr-chiave', { azione: k ? 'salvata' : 'rimossa' });
    }
    return sendJson(res, 200, { ok: true, ocr: sistemaOcrStato() });
  }
  return sendJson(res, 200, { ok: true, ocr: sistemaOcrStato() });
}

async function handleGestioneCreditiAnalizza(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const tenant = String((payload && payload.tenant) || '').trim();
  if (!tenant) return sendJson(res, 400, { ok: false, error: 'Scegli il cedente da analizzare' });
  if (payload && payload.asincrono === true) {
    if (!disamineManager) return sendJson(res, 503, { ok: false, error: 'Coda disamine non disponibile' });
    const avvio = disamineManager.avvia({
      tenant,
      tutto: !!(payload && payload.tutto),
      spedizioneId: (payload && payload.spedizioneId) || null,
      praticaId: (payload && payload.praticaId) || null,
      origine: 'console'
    });
    if (!avvio.ok) return sendJson(res, 400, { ok: false, error: avvio.error });
    return sendJson(res, 202, { ok: true, job: avvio.job });
  }
  const esito = await analizzaCedente(tenant, {
    tutto: !!(payload && payload.tutto),
    spedizioneId: (payload && payload.spedizioneId) || null,
    praticaId: (payload && payload.praticaId) || null
  });
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  return sendJson(res, 200, esito);
}

async function handleGestioneDrive(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (req.method === 'GET') return sendJson(res, 200, { ok: true, drive: driveStato() });
  if (req.method === 'DELETE') {
    driveBackupImpostazioni.rimuovi();
    driveCredenziali.rimuovi();
    driveClientCache = null;
    driveClientFingerprint = '';
    audit.append('operatore', 'crediti-drive-rimosso', {});
    return sendJson(res, 200, { ok: true, drive: driveStato() });
  }
  let payload;
  try { payload = await readJsonBody(req); } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  const sorgente = payload && payload.credenziali && typeof payload.credenziali === 'object' ? payload.credenziali : payload;
  const patch = {};
  for (const campo of driveMod.CAMPI) if (sorgente && sorgente[campo] !== undefined) patch[campo] = sorgente[campo];
  const salvato = driveCredenziali.aggiorna(patch);
  if (!salvato.ok) return sendJson(res, salvato.stato || 400, { ok: false, error: salvato.error });
  audit.append('operatore', 'crediti-drive-salvato', { campi: salvato.campi || [] });
  const connessione = await verificaDrive();
  return sendJson(res, 200, { ok: true, drive: driveStato(), connessione });
}

async function handleGestioneDriveBackup(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try { payload = await readJsonBody(req); } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  const attivo = payload && (payload.attivo !== undefined ? payload.attivo : payload.backupAttivo);
  if (typeof attivo !== 'boolean') return sendJson(res, 400, { ok: false, error: 'Il flag backupAttivo deve essere booleano' });
  const salvato = driveBackupImpostazioni.aggiorna({ attivo });
  if (!salvato.ok) return sendJson(res, salvato.stato || 400, { ok: false, error: salvato.error });
  audit.append('operatore', 'crediti-drive-backup-salvato', { attivo });
  return sendJson(res, 200, { ok: true, drive: driveStato() });
}

async function handleGestioneDriveVerifica(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const connessione = await verificaDrive();
  return sendJson(res, 200, { ok: true, connessione });
}

async function handleGestioneDriveCartelle(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const client = driveClient();
  if (!client) return sendJson(res, 400, { ok: false, error: 'Salva prima le credenziali Drive complete' });
  try {
    if (req.method === 'GET') {
      const folders = await client.elencaCartelle();
      return sendJson(res, 200, { ok: true, cartelle: folders.map((f) => ({ id: f.id, nome: f.name, parents: f.parents || [] })) });
    }
    const payload = await readJsonBody(req);
    const nome = String((payload && payload.nome) || '').trim();
    if (!nome) return sendJson(res, 400, { ok: false, error: 'Nome cartella mancante' });
    const perBackup = !!(payload && payload.backup === true);
    const folder = await client.creaCartella(nome, payload && payload.parentId);
    if (perBackup) {
      const salvato = driveBackupImpostazioni.impostaCartella(folder.id, folder.name || nome);
      if (!salvato.ok) return sendJson(res, 400, { ok: false, error: salvato.error });
      return sendJson(res, 200, { ok: true, drive: driveStato(), cartella: { id: folder.id, nome: folder.name } });
    }
    return sendJson(res, 200, { ok: true, cartella: { id: folder.id, nome: folder.name } });
  } catch (err) {
    return sendJson(res, 502, { ok: false, error: driveMod.erroreGoogle(err) });
  }
}

async function handleGestioneDriveCartella(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const client = driveClient();
  if (!client) return sendJson(res, 400, { ok: false, error: 'Salva prima le credenziali Drive complete' });
  let payload;
  try { payload = await readJsonBody(req); } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  const id = String((payload && payload.id) || '').trim();
  if (!id) return sendJson(res, 400, { ok: false, error: 'Cartella mancante' });
  try {
    const folder = await client.ottieniCartella(id);
    const perBackup = !!(payload && payload.backup === true);
    const salvato = perBackup
      ? driveBackupImpostazioni.impostaCartella(id, folder.name || (payload && payload.nome) || 'Backup V6')
      : driveCredenziali.impostaCartella(id, folder.name || (payload && payload.nome) || 'V6crediti');
    if (!salvato.ok) return sendJson(res, 400, { ok: false, error: salvato.error });
    return sendJson(res, 200, { ok: true, drive: driveStato(), cartella: { id: folder.id, nome: folder.name } });
  } catch (err) {
    return sendJson(res, 502, { ok: false, error: driveMod.erroreGoogle(err) });
  }
}

async function handleGestioneDisamine(req, res) {
  if (!accessOk(req, res)) return;
  if (!disamineManager) return sendJson(res, 503, { ok: false, error: 'Coda disamine non disponibile' });
  const t = tenantSpedizioni(req);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  if (req.method === 'GET') {
    const u = new URL(req.url, 'http://x');
    const richiesto = String(u.searchParams.get('tenant') || '').trim();
    const tenant = isTenant(req) ? t.tenant : (richiesto || null);
    return sendJson(res, 200, { ok: true, jobs: disamineManager.lista(tenant, { senzaLog: true }), fasi: disamineMod.FASI });
  }
  if (!soloOperatore(req, res)) return;
  let payload;
  try { payload = await readJsonBody(req); } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  const tenant = String((payload && payload.tenant) || '').trim();
  if (!tenant) return sendJson(res, 400, { ok: false, error: 'Tenant mancante' });
  const avvio = disamineManager.avvia({
    tenant,
    tutto: !!(payload && payload.tutto),
    spedizioneId: (payload && payload.spedizioneId) || null,
    praticaId: (payload && payload.praticaId) || null,
    origine: (payload && payload.origine) || 'dashboard'
  });
  if (!avvio.ok) return sendJson(res, 400, { ok: false, error: avvio.error });
  return sendJson(res, 202, { ok: true, job: avvio.job });
}

async function handleGestioneDisaminaDettaglio(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!disamineManager) return sendJson(res, 503, { ok: false, error: 'Coda disamine non disponibile' });
  const t = tenantSpedizioni(req);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const job = disamineManager.ottieni(id, isTenant(req) ? t.tenant : null, { senzaLog: true });
  if (!job) return sendJson(res, 404, { ok: false, error: 'Disamina non trovata' });
  return sendJson(res, 200, { ok: true, job });
}

async function handleCreditiSviluppo(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (!disamineManager) return sendJson(res, 503, { ok: false, error: 'Coda disamine non disponibile' });
  const t = tenantSpedizioni(req);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const jobRichiesto = String(new URL(req.url, 'http://x').searchParams.get('job') || '').trim();
  const jobs = disamineManager.lista(null, { senzaLog: true }).slice(0, 100).map((job) => {
    const out = Object.assign({}, job);
    delete out.risultato;
    return out;
  });
  const id = jobRichiesto || (jobs[0] && jobs[0].id);
  let job = null;
  if (id) {
    job = disamineManager.ottieni(id, null);
    if (!job) return sendJson(res, 404, { ok: false, error: 'Disamina non trovata' });
    delete job.risultato;
  }
  return sendJson(res, 200, { ok: true, jobs, job, fasi: disamineMod.FASI });
}

async function handleGestioneValidazioneLista(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const u = new URL(req.url, 'http://x');
  const tenant = String(u.searchParams.get('tenant') || '').trim() || null;
  const stato = String(u.searchParams.get('stato') || '').trim() || null;
  const elenco = creditiStore.listaPratiche(tenant).filter((p) => !stato || p.flussoStato === stato).map((p) => {
    const pending = creditiStore.pendingValidazione(p.id, null);
    const template = creditiStore.template(p.tipologia);
    const voci = (p.voci || []).map((v) => {
      const item = template && template.checklist.find((i) => i.codice === v.codice);
      return Object.assign({ titolo: item ? item.titolo : v.codice }, v);
    });
    return Object.assign({}, p, { voci, pending: pending.ok ? pending.codici : [], refusi: pending.ok ? pending.refusi : [] });
  });
  return sendJson(res, 200, { ok: true, pratiche: elenco });
}

async function handleGestioneValidazioneFile(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try { payload = await readJsonBody(req); } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  const esito = creditiStore.validaDocumento(id, null, payload && payload.codice, payload || {});
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error, codici: esito.codici || [] });
  salvaCrediti();
  audit.append('operatore', 'credito-documento-validato', { id, codice: payload && payload.codice, fileId: payload && payload.fileId, esito: payload && payload.esito });
  return sendJson(res, 200, { ok: true, pratica: esito.pratica, pending: creditiStore.pendingValidazione(id, null) });
}

async function handleGestioneValidazioneFinalizza(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try { payload = await readJsonBody(req); } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  const esito = creditiStore.finalizzaValidazione(id, null, payload || {});
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error, codici: esito.codici || [] });
  salvaCrediti();
  audit.append('operatore', 'credito-validazione-finalizzata', { id, stato: esito.stato, mancanti: (esito.mancanti || []).length });
  let report;
  try { report = await generaReportCredito(id, { flusso: true }); } catch (err) { report = { ok: false, error: String(err && err.message || 'Report non generato').slice(0, 300) }; }
  if (!report) report = { ok: false, error: 'Report non generato' };
  return sendJson(res, 200, {
    ok: true,
    stato: esito.stato,
    mancanti: esito.mancanti || [],
    refusi: esito.refusi || [],
    bloccati: esito.bloccati || [],
    pratica: report.pratica || esito.pratica,
    reportVersione: report.reportVersione || null,
    reportError: report.ok ? null : report.error
  });
}

async function handleGestioneReportVersioneRiprova(req, res, id, versioneId) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const recOp = creditiStore.mio(id, null);
  if (!recOp) return sendJson(res, 404, { ok: false, error: 'Pratica non trovata' });
  const elenco = creditiStore.reportVersioniDi(id, null);
  const versione = elenco.ok && elenco.versioni.find((v) => v.id === versioneId);
  if (!versione) return sendJson(res, 404, { ok: false, error: 'Versione report non trovata' });
  const pdf = leggiReportArchiviato(versione);
  if (!pdf) return sendJson(res, 400, { ok: false, error: 'Archivio locale della versione non disponibile' });
  const client = driveClient();
  if (!client) return sendJson(res, 400, { ok: false, error: 'Configura le credenziali Drive prima di riprovare' });
  try {
    const result = await client.salvaReport({
      azienda: recOp.azienda,
      tenant: recOp.tenant,
      codice: recOp.codice,
      stato: versione.stato,
      pdf,
      nomeFile: versione.nome || ('report-' + recOp.codice + '-v' + versione.numero + '.pdf'),
      versione: versione.numero
    });
    const drive = {
      ok: true,
      fileId: result.file.id,
      nome: result.file.name || versione.nome,
      url: result.file.webViewLink || null,
      cartellaId: result.cartella.id,
      cartellaNome: result.cartella.name || null
    };
    if (result.radiceDaSalvare) driveCredenziali.impostaCartella(result.radiceDaSalvare.id, result.radiceDaSalvare.nome);
    const aggiornato = creditiStore.aggiornaReportVersione(id, null, versione.id, { drive });
    salvaCrediti();
    return sendJson(res, 200, { ok: true, versione: aggiornato.versione });
  } catch (err) {
    return sendJson(res, 502, { ok: false, error: driveMod.erroreGoogle(err) });
  }
}

async function handleGestioneReportGenerici(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const u = new URL(req.url, 'http://x');
  return sendJson(res, 200, { ok: true, report: creditiStore.listaReportGenerici({ tipo: u.searchParams.get('tipo') || null, tenant: u.searchParams.get('tenant') || null }) });
}

async function handleGestioneReportGenericoRiprova(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const esito = creditiStore.reportGenericoDi(id);
  if (!esito.ok) return sendJson(res, 404, { ok: false, error: esito.error });
  const versione = esito.versione;
  const pdf = leggiReportArchiviato(versione);
  if (!pdf) return sendJson(res, 400, { ok: false, error: 'Archivio locale della versione non disponibile' });
  const drive = await inviaPdfSuDrive({
    azienda: versione.azienda || versione.tenant,
    tenant: versione.tenant,
    codice: versione.codice || versione.tipo,
    stato: versione.stato,
    pdf,
    nomeFile: versione.nome || (versione.tipo + '-' + versione.id + '.pdf'),
    versione: versione.id
  });
  const aggiornato = creditiStore.aggiornaReportGenerico(id, { drive });
  salvaCrediti();
  return sendJson(res, drive.ok ? 200 : 502, { ok: drive.ok, versione: aggiornato.versione });
}

async function handleGestioneCreditiCrea(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const tenant = String((payload && payload.tenant) || '').trim();
  const azienda = String((payload && payload.azienda) || '').trim();
  if (!tenant && !azienda) return sendJson(res, 400, { ok: false, error: 'Scegli un cedente esistente oppure inserisci il nome dell\u2019azienda: non serve registrarla' });
  const nomeRegistrato = tenant ? nomeAziendaTenant(tenant) : '';
  const nomeFinale = tenant
    ? (nomeRegistrato !== tenant ? nomeRegistrato : (azienda || tenant))
    : azienda;
  const esito = creditiStore.creaPratica(Object.assign({}, payload || {}, {
    tenant: tenant || undefined,
    azienda: nomeFinale
  }));
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'credito-creato', { id: esito.pratica.id, codice: esito.pratica.codice, tipologia: esito.pratica.tipologia, tenant: esito.pratica.tenant });
  return sendJson(res, 200, { ok: true, pratica: esito.pratica });
}

async function handleGestioneCreditoDettaglio(req, res, id) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizioni(req);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const operatore = !isTenant(req);
  const vista = creditiStore.listaPratiche(operatore ? null : t.tenant).find((p) => p.id === id);
  if (!vista) return sendJson(res, 404, { ok: false, error: 'Pratica non trovata' });
  return sendJson(res, 200, { ok: true, pratica: vista });
}

function serviceCoerenzaOk(req, res) {
  const atteso = String(process.env.V6_COERENZA_TOKEN || '');
  if (!atteso) {
    sendJson(res, 503, { ok: false, error: 'Worker coerenza non configurato: manca V6_COERENZA_TOKEN' });
    return false;
  }
  const fornito = Buffer.from(bearerToken(req));
  const chiave = Buffer.from(atteso);
  if (fornito.length !== chiave.length || !crypto.timingSafeEqual(fornito, chiave)) {
    sendJson(res, 401, { ok: false, error: 'Token worker coerenza non valido' });
    return false;
  }
  return true;
}

function serviceOcrOk(req, res) {
  const atteso = String(process.env.V6_DOCUMENTI_TOKEN || '');
  if (!atteso) {
    sendJson(res, 503, { ok: false, error: 'OCR servizio non configurato: manca V6_DOCUMENTI_TOKEN' });
    return false;
  }
  const fornito = Buffer.from(bearerToken(req));
  const chiave = Buffer.from(atteso);
  if (fornito.length !== chiave.length || !crypto.timingSafeEqual(fornito, chiave)) {
    sendJson(res, 401, { ok: false, error: 'Token OCR servizio non valido' });
    return false;
  }
  return true;
}

async function handleOcrStudio(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Metodo non consentito' });
  if (!serviceOcrOk(req, res)) return;
  const url = new URL(req.url, 'http://x');
  const nome = String(url.searchParams.get('nome') || '').trim();
  if (!nome || nome.length > 1000 || !verificaDoc.mimeDocumento(nome)) {
    return sendJson(res, 400, { ok: false, error: 'Nome file PDF o immagine non valido' });
  }
  let buffer;
  try {
    buffer = await readBufferBody(req, 20 * 1024 * 1024);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  if (!buffer.length) return sendJson(res, 400, { ok: false, error: 'File vuoto' });
  const locale = url.searchParams.get('modalita') === 'locale';
  const client = locale ? clientOcrLocale() : clientOcrConfigurato();
  if (!client || !client.attiva()) {
    if (client) await Promise.resolve(client.chiudi()).catch(() => {});
    return sendJson(res, 503, { ok: false, error: 'OCR V6 non attivo' });
  }
  try {
    const result = await client.ocrDocumento(nome, buffer);
    if (!result.ok) return sendJson(res, 422, { ok: false, error: result.error || 'OCR non riuscito' });
    return sendJson(res, 200, {
      ok: true,
      testo: result.testo,
      pagine: result.pagine,
      pagineTesto: result.pagineTesto || [result.testo],
      provider: result.provider || null,
      fallback: result.fallback === true,
      modalita: locale ? 'locale' : 'standard',
      metodo: result.metodo || null,
      pagineOcr: result.pagineOcr || [],
      pagineSenzaTesto: (result.pagineTesto || []).map((testo, index) => String(testo || '').trim() ? null : index + 1).filter(Boolean)
    });
  } catch (err) {
    return sendJson(res, 502, { ok: false, error: err.message });
  } finally {
    await Promise.resolve(client.chiudi()).catch(() => {});
  }
}

async function chiamiStudio(path, body) {
  const chiave = String(process.env.MISTRAL_API_KEY || '');
  if (!chiave) throw new Error('MISTRAL_API_KEY non configurata');
  const base = String(process.env.MISTRAL_API_URL || 'https://api.eu.mistral.ai').replace(/\/+$/, '');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120000);
  try {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + chiave, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!response.ok) throw new Error('Mistral Studio HTTP ' + response.status);
    const testo = await response.text();
    return testo ? JSON.parse(testo) : {};
  } finally {
    clearTimeout(timeout);
  }
}

async function handleCoerenzaStudioRisultato(req, res, id) {
  if (req.method === 'POST') {
    if (!serviceCoerenzaOk(req, res)) return;
    let payload;
    try {
      payload = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
    const risultato = payload && payload.risultato ? payload.risultato : payload;
    const esito = creditiStore.salvaCoerenzaStudio(id, null, risultato);
    if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
    salvaCrediti();
    audit.append('worker-coerenza', 'coerenza-studio-salvata', { id, schema: risultato && risultato.schema });
    return sendJson(res, 200, { ok: true });
  }
  if (!accessOk(req, res)) return;
  const t = tenantSpedizioni(req);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  const esito = creditiStore.coerenzaStudio(id, !isTenant(req) ? null : t.tenant);
  if (!esito.ok) return sendJson(res, 404, { ok: false, error: esito.error });
  return sendJson(res, 200, { ok: true, ...esito });
}

async function handleCoerenzaStudioAvvia(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (!creditiStore.mio(id, null)) return sendJson(res, 404, { ok: false, error: 'Pratica non trovata' });
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const test = !!(payload && payload.modalita_test);
  const modalitaLocale = !!(payload && payload.modalita_locale) || process.env.V6_EXTRACTION_MODE === 'locale';
  const autorizzato = !!(payload && payload.autorizzazione_dati_reali) || process.env.V6_ALLOW_REAL_DATA === '1';
  if (!test && !autorizzato) return sendJson(res, 403, { ok: false, error: 'Autorizzazione esplicita obbligatoria per i dati reali oppure modalita_test' });
  try {
    const execution = await chiamiStudio('/v1/workflows/v6-coerenza-documentale/execute', {
      input: { pratica_id: id, modalita_test: test, autorizzazione_dati_reali: autorizzato, modalita_locale: modalitaLocale },
      wait_for_result: false
    });
    const executionId = execution.execution_id || execution.id || execution.executionId;
    if (!executionId) throw new Error('Execution ID mancante');
    creditiStore.registraCoerenzaStudioExecution(id, null, executionId);
    salvaCrediti();
    audit.append('operatore', 'coerenza-studio-avviata', { id, executionId });
    return sendJson(res, 200, { ok: true, executionId, stato: 'avviata' });
  } catch (err) {
    return sendJson(res, 502, { ok: false, error: err.message });
  }
}

async function handleCoerenzaStudioApprovazione(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const executionId = String(payload && payload.executionId || '').trim();
  const esitoId = String(payload && payload.esitoId || '').trim();
  const decisione = String(payload && payload.decisione || '').trim();
  if (!executionId || !esitoId || !['approvata', 'respinta'].includes(decisione)) {
    return sendJson(res, 400, { ok: false, error: 'executionId, esitoId e decisione validi sono obbligatori' });
  }
  try {
    await chiamiStudio('/v1/workflows/executions/' + encodeURIComponent(executionId) + '/signals', {
      name: 'valuta_esito',
      input: { esito_id: esitoId, decisione, nota: String(payload.nota || '').slice(0, 2000) }
    });
    audit.append('operatore', 'coerenza-studio-approvata', { id, executionId, esitoId, decisione });
    return sendJson(res, 200, { ok: true });
  } catch (err) {
    return sendJson(res, 502, { ok: false, error: err.message });
  }
}

async function handleCoerenzaStudioCampo(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (!creditiStore.mio(id, null)) return sendJson(res, 404, { ok: false, error: 'Pratica non trovata' });
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const executionId = String(payload && payload.executionId || '').trim();
  const campoId = String(payload && payload.campoId || '').trim();
  const decisione = String(payload && payload.decisione || '').trim();
  if (!executionId || executionId.length > 120 || !/^[a-f0-9]{20}$/.test(campoId) || !['confermato', 'respinto'].includes(decisione)) {
    return sendJson(res, 400, { ok: false, error: 'executionId, campoId e decisione valido sono obbligatori' });
  }
  const registrato = creditiStore.coerenzaStudio(id, null);
  if (!registrato.ok || registrato.executionId !== executionId) {
    return sendJson(res, 409, { ok: false, error: 'Execution non associata a questa pratica' });
  }
  const campi = registrato.risultato && Array.isArray(registrato.risultato.campi_estratti) ? registrato.risultato.campi_estratti : [];
  if (!campi.some((campo) => campo && campo.campo_id === campoId)) {
    return sendJson(res, 409, { ok: false, error: 'Campo non associato a questo risultato' });
  }
  try {
    await chiamiStudio('/v1/workflows/executions/' + encodeURIComponent(executionId) + '/signals', {
      name: 'conferma_campo',
      input: {
        campo_id: campoId,
        decisione,
        nota: String(payload.nota || '').slice(0, 2000),
        operatore: emailAzienda(req) || 'operatore',
        data: new Date().toISOString()
      }
    });
    audit.append('operatore', 'coerenza-studio-campo-confermato', { id, executionId, campoId, decisione });
    return sendJson(res, 200, { ok: true });
  } catch (err) {
    return sendJson(res, 502, { ok: false, error: err.message });
  }
}

async function handleGestioneCreditoAggiorna(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  if (payload && payload.stato !== undefined) {
    const esitoStato = creditiStore.impostaStato(id, null, payload.stato);
    if (!esitoStato.ok) return sendJson(res, 400, { ok: false, error: esitoStato.error });
    salvaCrediti();
    audit.append('operatore', 'credito-stato', { id, stato: payload.stato });
    return sendJson(res, 200, { ok: true, pratica: esitoStato.pratica });
  }
  const esito = creditiStore.aggiornaPratica(id, null, payload || {});
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  if (payload && payload.esitoOverride !== undefined) {
    audit.append('operatore', 'credito-esito-override', {
      id,
      esito: esito.pratica.esitoCredito.esito,
      derivato: esito.pratica.esitoCredito.derivato,
      motivo: esito.pratica.motivoOverride || null
    });
  }
  salvaCrediti();
  return sendJson(res, 200, { ok: true, pratica: esito.pratica });
}

async function handleGestioneCreditoVoce(req, res, id, codice, azione) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  let esito;
  if (azione === 'associa') {
    esito = creditiStore.associaFile(id, null, codice, { spedizioneId: payload && payload.spedizioneId, fileId: payload && payload.fileId });
  } else if (azione === 'rimuovi') {
    esito = creditiStore.rimuoviFile(id, null, codice, { spedizioneId: payload && payload.spedizioneId, fileId: payload && payload.fileId });
  } else {
    esito = creditiStore.impostaVoce(id, null, codice, { stato: payload && payload.stato, esito: payload && payload.esito, note: payload && payload.note });
  }
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', azione === 'associa' ? 'credito-file-associato' : 'credito-voce', { id, codice });
  return sendJson(res, 200, { ok: true, pratica: esito.pratica });
}

function statoReportFlusso(p) {
  if (p.flussoStato === 'validata') return 'validato';
  if (p.flussoStato === 'da_integrare') return 'da_integrare';
  if (p.flussoStato === 'disamina_manuale') return 'disamina_manuale';
  return 'in_attesa_validazione';
}

async function inviaPdfSuDrive({ azienda, tenant, codice, stato, pdf, nomeFile, versione }) {
  const client = driveClient();
  if (!client) return { ok: false, motivo: 'non_configurato' };
  try {
    const result = await client.salvaReport({ azienda, tenant, codice, stato, pdf, nomeFile, versione });
    if (result.radiceDaSalvare) driveCredenziali.impostaCartella(result.radiceDaSalvare.id, result.radiceDaSalvare.nome);
    return {
      ok: true,
      fileId: result.file.id,
      nome: result.file.name || nomeFile,
      url: result.file.webViewLink || null,
      cartellaId: result.cartella.id,
      cartellaNome: result.cartella.name || null
    };
  } catch (err) {
    return { ok: false, error: driveMod.erroreGoogle(err) };
  }
}

async function archiviaReportPratica(recOp, pdf, nome, cid, hash, listaRichiesta) {
  const stato = statoReportFlusso(recOp);
  const registrato = creditiStore.registraReportVersione(recOp.id, null, {
    stato, cid, hash, nome, listaRichiesta
  });
  if (!registrato.ok) return registrato;
  const versione = registrato.versione;
  const nomeArchivio = 'v6-report-' + recOp.id + '-' + versione.id + '.pdf';
  let archivio = null;
  let archivioErrore = null;
  if (persist.salvaBufferAtomicoCifrato(nomeArchivio, pdf)) {
    archivio = { nome: nomeArchivio, bytes: pdf.length, sha256: crypto.createHash('sha256').update(pdf).digest('hex') };
  } else {
    archivioErrore = 'Archiviazione cifrata locale non disponibile';
  }
  const drive = await inviaPdfSuDrive({
    azienda: recOp.azienda,
    tenant: recOp.tenant,
    codice: recOp.codice,
    stato,
    pdf,
    nomeFile: nome || ('report-' + recOp.codice + '-v' + versione.numero + '.pdf'),
    versione: versione.numero
  });
  const aggiornato = creditiStore.aggiornaReportVersione(recOp.id, null, versione.id, {
    archivio,
    drive: Object.assign({ archivioErrore }, drive)
  });
  salvaCrediti();
  audit.append('operatore', 'credito-report-archiviato', {
    id: recOp.id,
    versione: versione.id,
    stato,
    drive: drive.ok === true,
    archivio: !!archivio
  });
  return Object.assign({}, aggiornato.ok ? aggiornato : registrato, { versione: aggiornato.ok ? aggiornato.versione : Object.assign({}, versione, { archivio, archivioErrore, drive }) });
}

function leggiReportArchiviato(versione) {
  if (!versione || !versione.archivio || !versione.archivio.nome) return null;
  return persist.leggiBufferCifratoSync(versione.archivio.nome, null, 100 * 1024 * 1024);
}

async function archiviaReportGenerico(dati, pdf) {
  const registrato = creditiStore.registraReportGenerico(dati);
  const versione = registrato.versione;
  const nomeArchivio = 'v6-report-generico-' + versione.id + '.pdf';
  let archivio = null;
  let archivioErrore = null;
  if (persist.salvaBufferAtomicoCifrato(nomeArchivio, pdf)) archivio = { nome: nomeArchivio, bytes: pdf.length, sha256: crypto.createHash('sha256').update(pdf).digest('hex') };
  else archivioErrore = 'Archiviazione cifrata locale non disponibile';
  const drive = await inviaPdfSuDrive({
    azienda: versione.azienda || versione.tenant,
    tenant: versione.tenant,
    codice: versione.codice || versione.tipo,
    stato: versione.stato,
    pdf,
    nomeFile: versione.nome || (versione.tipo + '-' + versione.id + '.pdf'),
    versione: versione.id
  });
  const aggiornato = creditiStore.aggiornaReportGenerico(versione.id, { archivio, drive: Object.assign({ archivioErrore }, drive) });
  salvaCrediti();
  audit.append('operatore', 'report-generico-archiviato', { versione: versione.id, tipo: versione.tipo, drive: drive.ok === true, archivio: !!archivio });
  return aggiornato.ok ? aggiornato.versione : Object.assign({}, versione, { archivio, archivioErrore, drive });
}

/* Genera il report della pratica e lo certifica come lotto (bozza che
 * l'operatore valida: ogni generazione produce un nuovo cid). */
async function generaReportCredito(id, opzioni) {
  const opts = opzioni || {};
  const recOp = creditiStore.mio(id, null);
  if (!recOp) return { ok: false, error: 'Pratica non trovata' };
  const esito = await creditiStore.reportPdf(id, null);
  if (!esito) return { ok: false, error: 'Report non disponibile' };
  /* Spec v4 P1.2: senza marca temporale il report non esce. Gli importi
   * mancanti non bloccano piu' l'emissione: il report esce come bozza
   * non valutabile (l'A3 documentale evidenzia comunque le mancanze). */
  if (esito.errore) return { ok: false, error: esito.errore };
  const archivia = opts.archivia !== false;
  if (esito.listaRichiesta) {
    const archivio = archivia ? await archiviaReportPratica(recOp, esito.pdf, 'lista-richieste-' + recOp.codice + '.pdf', null, esito.manifestHash || null, true) : { ok: true, versione: null };
    return { ok: true, listaRichiesta: true, pratica: creditiStore.listaPratiche(null).find((p) => p.id === id) || null, reportPdf: esito.pdf.toString('base64'), reportVersione: archivio.versione || null };
  }
  const lotto = await registraDepositoLotto({
    tenant: recOp.tenant,
    azienda: recOp.azienda,
    nome: 'Report DD ' + recOp.codice,
    dichiarati: 1,
    note: 'Report di due diligence V6crediti della pratica ' + recOp.codice
      + (esito.bozza ? ' (BOZZA NON VALUTABILE: importi non compilati)' : ''),
    files: [{ nome: 'report-' + recOp.codice + '.pdf', bytes: esito.pdf }]
  });
  if (lotto.ok) {
    creditiStore.registraReport(id, null, lotto.deposito.cid, esito.manifestHash);
    salvaCrediti();
    audit.append('operatore', 'credito-report-certificato', { id, codice: recOp.codice, cid: lotto.deposito.cid });
    const pdf = await creditiStore.reportPdf(id, null);
    const finale = pdf && !pdf.errore ? pdf : esito;
    const archivio = archivia ? await archiviaReportPratica(recOp, finale.pdf, 'report-' + recOp.codice + '.pdf', lotto.deposito.cid, finale.manifestHash || esito.manifestHash, false) : { ok: true, versione: null };
    return { ok: true, cid: lotto.deposito.cid, pratica: creditiStore.listaPratiche(null).find((p) => p.id === id) || null, reportPdf: pdf ? pdf.pdf.toString('base64') : null, reportVersione: archivio.versione || null };
  }
  const archivio = archivia ? await archiviaReportPratica(recOp, esito.pdf, 'report-' + recOp.codice + '.pdf', null, esito.manifestHash || null, false) : { ok: true, versione: null };
  return { ok: true, pratica: creditiStore.listaPratiche(null).find((p) => p.id === id) || null, reportPdf: esito.pdf.toString('base64'), reportVersione: archivio.versione || null };
}

/* Legge in chiaro un file conservato (per l'OCR), con un tetto di size:
 * 25 MB per i documenti, tetto a parte (e piu' alto) per gli archivi. */
async function leggiFileDecifratoDettaglio(spedId, fileId, tenant, byteMax) {
  const limite = byteMax || 25 * 1024 * 1024;
  const rec = spedizioniStore.lista().find((x) => x.id === String(spedId));
  const f = rec && (rec.files || []).find((x) => x.id === String(fileId));
  if (!rec || !f) return { ok: false, error: 'File non presente nella spedizione' };
  if (rec.stato !== 'chiusa') return { ok: false, error: 'Dataroom non chiuso: certificato non disponibile' };
  if (!rec.conservazione) return { ok: false, error: 'Conservazione mancante: il dataroom è in modalità manifesto. Creane uno nuovo con «Conserva i file» attivo' };
  const blocchi = [];
  let tot = 0;
  const esito = await spedizioniStore.scaricaFile(spedId, fileId, tenant, (buf) => {
    tot += buf.length;
    if (tot <= limite) blocchi.push(buf);
  });
  if (!esito.ok) return { ok: false, error: esito.error };
  if (!blocchi.length) return { ok: false, error: 'File vuoto o non conservato' };
  if (tot > limite) return { ok: false, error: 'File oltre il limite di ' + Math.round(limite / 1024 / 1024) + ' MB per la lettura' };
  return { ok: true, buffer: Buffer.concat(blocchi) };
}

async function leggiFileDecifrato(spedId, fileId, tenant, byteMax) {
  const esito = await leggiFileDecifratoDettaglio(spedId, fileId, tenant, byteMax);
  return esito.ok ? esito.buffer : null;
}

function erroreDisco(err) {
  const codice = String(err && (err.codice || err.code) || '').toUpperCase();
  if (['ENOSPC', 'EACCES', 'EPERM', 'ENOMEM', 'EMFILE', 'ENFILE', 'EDQUOT'].includes(codice)) return true;
  const testo = String(err && (err.error || err.message) || '');
  return /ENOSPC|spazio su disco|memoria insufficiente|not enough memory|out of memory|ERAR_NO_MEMORY|directory .*non disponibile|scrittura su disco fallita/i.test(testo);
}

async function leggiDriveBuffer(driveFileId, limite) {
  const client = driveClient();
  if (!client || !driveFileId) return null;
  const massimo = Number(limite) || ARCHIVIO_FILE_MAX_BYTE;
  try {
    const response = await client.scaricaFile(String(driveFileId));
    if (!response || response.ok === false) return null;
    if (Buffer.isBuffer(response)) return response.length <= massimo ? response : null;
    const body = response.body;
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader();
      const parti = [];
      let totale = 0;
      try {
        for (;;) {
          const passo = await reader.read();
          if (passo.done) break;
          if (!passo.value || !passo.value.length) continue;
          totale += passo.value.length;
          if (totale > massimo) {
            try { await reader.cancel(); } catch (_) { void 0; }
            return null;
          }
          parti.push(Buffer.from(passo.value));
        }
      } catch (_) {
        try { await reader.cancel(); } catch (_) { void 0; }
        return null;
      }
      return Buffer.concat(parti, totale);
    }
    if (typeof response.arrayBuffer === 'function') {
      const buffer = Buffer.from(await response.arrayBuffer());
      return buffer.length <= massimo ? buffer : null;
    }
    if (Buffer.isBuffer(body) && body.length <= massimo) return body;
  } catch (_) { return null; }
  return null;
}

async function estraiRarSuDriveFallback(f, tenant, onVoce) {
  const client = driveClient();
  const rootId = String(driveCredenziali.valori().rootFolderId || '').trim();
  if (!client || !rootId) return { ok: false, error: 'Fallback Drive non configurato: salva credenziali e cartella radice', codice: 'DRIVE_NON_CONFIGURATO' };
  let apertura = null;
  try {
    const v6 = await client.trovaOCreaCartella('V6crediti', rootId);
    const estrazioni = await client.trovaOCreaCartella('estrazioni', v6.id);
    const nomeDataroom = 'dataroom-' + String(f.spedizioneId).replace(/[^a-zA-Z0-9_-]/g, '_');
    const cartella = await client.trovaOCreaCartella(nomeDataroom, estrazioni.id);
    const elenco = await client.elencaFileCartella(cartella.id);
    const esistenti = new Map();
    for (const file of (elenco && Array.isArray(elenco.files) ? elenco.files : [])) {
      if (!file || !file.id || !file.md5Checksum) continue;
      const nome = String(file.nome || file.name || '').replace(/[\\/]+/g, '__').slice(0, 240);
      const chiave = nome + '|' + Number(file.size || 0) + '|' + String(file.md5Checksum).toLowerCase();
      esistenti.set(chiave, file);
    }
    apertura = spedizioniStore.apriLetturaFile(f.spedizioneId, f.fileId, tenant);
    if (!apertura.ok) return apertura;
    const risultato = await rarStream.estraiRarInStream({
      lettura: apertura.lettura,
      maxByte: crediti.ARCHIVIO_MAX_BYTE,
      maxVoci: crediti.ARCHIVIO_MAX_VOCI,
      onVoce,
      caricaFile: async ({ nome, bytes, sha256 }) => {
        const nomeDrive = String(nome || '').replace(/[\\/]+/g, '__').slice(0, 240) || 'file.bin';
        const md5 = crypto.createHash('md5').update(bytes).digest('hex');
        const chiave = nomeDrive + '|' + bytes.length + '|' + md5;
        const existente = esistenti.get(chiave);
        if (existente) return { id: existente.id, riuso: true };
        const uploaded = await client.caricaFile({
          nome: nomeDrive,
          bytes,
          cartellaId: cartella.id,
          mimeType: 'application/octet-stream',
          consentiVuoto: true,
          descrizione: 'V6crediti · estrazione RAR · ' + sha256
        });
        if (!uploaded || !uploaded.id) throw new Error('Upload Drive non riuscito');
        esistenti.set(chiave, { id: uploaded.id });
        return { id: uploaded.id, riuso: false };
      },
      eliminaFile: (id) => client.eliminaFile(id)
    });
    if (!risultato.ok) return risultato;
    return Object.assign({ ok: true, cartella: { id: cartella.id, nome: cartella.name || null } }, risultato);
  } catch (err) {
    if (apertura && apertura.lettura && typeof apertura.lettura.chiudi === 'function') {
      try { apertura.lettura.chiudi(); } catch (_) { void 0; }
    }
    return { ok: false, error: 'Fallback Drive non riuscito: ' + (err && err.message ? err.message : String(err)), codice: err && (err.codice || err.code) || null };
  }
}

async function scriviFileDecifratoSuDisco(spedId, fileId, tenant, byteMax) {
  const rec = spedizioniStore.lista().find((x) => x.id === String(spedId));
  const f = rec && (rec.files || []).find((x) => x.id === String(fileId));
  if (!rec || !f) return { ok: false, error: 'File non presente nella spedizione' };
  if (rec.stato !== 'chiusa') return { ok: false, error: 'Dataroom non chiuso: certificato non disponibile' };
  if (!rec.conservazione) return { ok: false, error: 'Conservazione mancante: il dataroom è in modalità manifesto. Creane uno nuovo con «Conserva i file» attivo' };
  if (!f.sha256) return { ok: false, error: 'File non completato: hash o manifesto mancante' };
  const limite = byteMax || ARCHIVIO_FILE_MAX_BYTE;
  let directory;
  try { directory = fs.mkdtempSync(path.join(String(process.env.V6_RAR_TMP_DIR || os.tmpdir()), 'v6-rar-input-')); } catch (err) {
    return { ok: false, error: 'Directory temporanea RAR non disponibile: ' + err.message, codice: err && err.code || null };
  }
  const percorso = path.join(directory, 'archivio.rar');
  let fd = null;
  let totale = 0;
  try {
    fd = fs.openSync(percorso, 'w');
    const esito = await spedizioniStore.scaricaFile(spedId, fileId, tenant, (buf) => {
      if (totale + buf.length > limite) throw new Error('File oltre il limite di ' + Math.round(limite / 1024 / 1024) + ' MB per la lettura');
      let scritto = 0;
      while (scritto < buf.length) scritto += fs.writeSync(fd, buf, scritto, buf.length - scritto);
      totale += buf.length;
    });
    if (!esito.ok) throw new Error(esito.error);
    if (Number(f.dimensione) && totale !== Number(f.dimensione)) throw new Error('File incompleto: arrivati ' + totale + ' byte su ' + f.dimensione);
    fs.closeSync(fd);
    fd = null;
    return { ok: true, percorso, directory, byte: totale };
  } catch (err) {
    if (fd !== null) { try { fs.closeSync(fd); } catch (_) { void 0; } }
    try { fs.rmSync(directory, { recursive: true, force: true }); } catch (_) { void 0; }
    return { ok: false, error: err && err.message ? err.message : String(err), codice: err && (err.codice || err.code) || null };
  }
}

function motivoLetturaFile(spedId, fileId, tenant, limite) {
  const rec = spedizioniStore.lista().find((x) => x.id === String(spedId));
  const f = rec && (rec.files || []).find((x) => x.id === String(fileId));
  if (!rec || !f) return 'File non presente nella spedizione';
  if (rec.stato !== 'chiusa') return 'Dataroom non chiuso: certificato non disponibile';
  if (!rec.conservazione) return 'Conservazione mancante: il dataroom è in modalità manifesto. Creane uno nuovo con «Conserva i file» attivo';
  if (!f.sha256) return 'File non completato: hash o manifesto mancante';
  const dimensione = Number(f.dimensione) || 0;
  const massimo = limite || 25 * 1024 * 1024;
  if (dimensione > massimo) return 'File oltre il limite di ' + Math.round(massimo / 1024 / 1024) + ' MB per la lettura';
  return 'File non leggibile: chunk mancanti o chiave dati non disponibile';
}

/* Analisi automatica dei documenti del cedente: propone le associazioni
 * (KYC + checklist), prepara le bozze di report delle sue pratiche e, se
 * l'OCR e' configurato (Tesseract.js locale o Mistral), verifica il contenuto dei documenti
 * appena collegati: ragione sociale, date reali per le scadenze. */
const OCR_DOC_MAX = 6;
/* Limite di documenti ambigui classificati col contenuto (OCR) per analisi:
 * il resto resta tra gli ambigui e si riprende all'analisi successiva. */
const OCR_AMB_MAX = Number(process.env.V6_OCR_AMB_MAX) || 25;
/* Archivi dei cedenti (.zip, .rar): tetti e cache. Un archivio di pratica
 * completa arriva da centinaia di MB (il RAR Deste: 713 MB compressi,
 * ~600 documenti dentro), quindi la lettura per gli archivi ha un tetto
 * proprio, separato da quello dell'OCR, e l'estrazione ricorsiva apre anche
 * gli archivi annidati fino a ARCHIVI_PROF_MAX livelli. Sopra
 * ARCHIVIO_CACHE_MIN_BYTE i contenuti estratti vanno una volta sola su disco
 * (cache in /tmp/v6-archivi, ripulita dopo 24 ore): l'OCR rilegge i
 * documenti da li' senza riaprire il RAR per ogni documento. */
const ARCHIVI_RE = /\.(zip|rar)$/i;
const ARCHIVI_PROF_MAX = 3;
const ARCHIVIO_FILE_MAX_BYTE = (Number(process.env.V6_ARCHIVIO_FILE_MAX_MB) || 2048) * 1024 * 1024;
const ARCHIVIO_CACHE_MIN_BYTE = (Number(process.env.V6_ARCHIVIO_CACHE_MIN_MB) || 32) * 1024 * 1024;
function pulisciCacheArchivi() {
  const radice = path.join(String(process.env.V6_RAR_TMP_DIR || os.tmpdir()), 'v6-archivi');
  try {
    for (const d of fs.readdirSync(radice)) {
      const p = path.join(radice, d);
      try { if (Date.now() - fs.statSync(p).mtimeMs > 24 * 60 * 60 * 1000) fs.rmSync(p, { recursive: true, force: true }); } catch (_) { /* ignora */ }
    }
  } catch (_) { /* la cache e' un'ottimizzazione: se manca si riapre l'archivio */ }
}
/* Cerca un file interno per percorso («interno.zip/cartella/doc.pdf»),
 * scendendo negli archivi annidati: a ogni livello trova la voce col
 * prefisso di percorso piu' lungo; se quella voce e' a sua volta un
 * archivio, la discesa continua al suo interno coi segmenti rimasti. */
async function cercaInArchivio(z, parti) {
  for (let i = parti.length; i > 0; i--) {
    const e = z.entries.find((x) => x.nome === parti.slice(0, i).join('/'));
    if (!e) continue;
    if (i === parti.length) return e.dati;
    const zz = await creditiStore.leggiArchivio(e.nome, e.dati);
    if (!zz || !zz.ok) return null;
    return cercaInArchivio(zz, parti.slice(i));
  }
  return null;
}
async function datiEntryInArchivio(buf, nomeArchivio, percorso) {
  const parti = String(percorso || '').split('/').filter(Boolean);
  const z = await creditiStore.leggiArchivio(nomeArchivio, buf);
  if (!z || !z.ok) return null;
  return cercaInArchivio(z, parti);
}
async function analizzaCedente(tenant, opzioni) {
  /* Modalita' incrementale di default: si riprocessano solo i documenti mai
   * valutati (le integrazioni) e gli archivi mai estratti. Con `tutto: true`
   * l'analisi ritutta tutto il corpus — serve quando cambiano le regole di
   * matching, ed e' una scelta esplicita e tracciata in audit. Con
   * `spedizioneId` si limita l'analisi a una spedizione sola. */
  const opts = opzioni || {};
  const completa = !!opts.tutto;
  const soloSpedizione = opts.spedizioneId ? String(opts.spedizioneId) : null;
  const praticaId = opts.praticaId ? String(opts.praticaId) : null;
  const progresso = (fase, avanzamento, dettaglio) => {
    if (typeof opts.onProgresso === 'function') opts.onProgresso({ fase, avanzamento, dettaglio });
  };
  progresso('estrazione', 5, 'Lettura delle spedizioni e degli archivi');
  const viste = completa ? new Set() : creditiStore.shaAssociatePratiche(tenant);
  const giaEstratti = completa ? new Set() : new Set(creditiStore.archiviEstratti(tenant));
  /* Gli ARCHIVI (.zip, .rar) non si analizzano da chiusi: si estraggono in
   * profondita' e ogni file interno entra nell'analisi come documento a se'
   * (nome = percorso dentro l'archivio, SHA-256 proprio per la dedup).
   * L'archivio esce dalla lista: le voci non sono piu' certificate da un
   * file che non si apre. Un archivio illeggibile blocca il job con un errore
   * esplicito invece di segnarlo come estratto. */
  pulisciCacheArchivi();
  const statZip = { archivi: 0, fileInterni: 0, falliti: 0, annidati: 0, errori: [] };
  const spedizioniBase = spedizioniStore.lista()
    .filter((sp) => sp.tenant === tenant && (!soloSpedizione || sp.id === soloSpedizione));
  if (opts.spedizioneId && spedizioniBase.some((sp) => sp.id === String(opts.spedizioneId) && sp.stato !== 'chiusa')) {
    return { ok: false, error: 'Dataroom non chiuso: chiudi e certifica il dataroom prima di avviarne la disamina' };
  }
  const filesBaseTutti = spedizioniBase
    .filter((sp) => sp.stato === 'chiusa')
    .flatMap((sp) => (sp.files || []).map((f) => ({
      spedizioneId: sp.id, spedizioneNome: sp.nome, fileId: f.id, nome: f.nome, sha256: f.sha256
    })));
  const filesBase = filesBaseTutti.filter((f) => {
    if (completa) return true;
    if (ARCHIVI_RE.test(f.nome)) return !giaEstratti.has(f.sha256);
    return !f.sha256 || !viste.has(f.sha256);
  });
  const files = [];
  let archiviNuovi = 0;
  const archiviEstrattiOk = new Map();
  const estraiArchivio = async (f, prof, dati, percorsoInterno) => {
    progresso('estrazione', 5, 'Lettura archivio: ' + f.nome);
    let vociLettura = 0;
    const onVoce = (info) => {
      vociLettura = Number(info && info.voci) || vociLettura;
      if (vociLettura % 25 !== 0) return;
      progresso('estrazione', 5 + Math.min(10, Math.floor(vociLettura / 25)), 'Lettura archivio: ' + vociLettura + ' voci · ' + Math.round((Number(info && info.byte) || 0) / 1048576) + ' MB');
    };
    const suDisco = !f.driveFileId && /\.rar$/i.test(f.nome) && (!dati || !!percorsoInterno);
    let inputTemp = null;
    let lettura;
    let buf = null;
    let cacheDir = null;
    if (suDisco) {
      if (percorsoInterno) lettura = { ok: true, percorso: percorsoInterno };
      else {
        inputTemp = await scriviFileDecifratoSuDisco(f.spedizioneId, f.fileId, tenant, ARCHIVIO_FILE_MAX_BYTE);
        lettura = inputTemp;
      }
    } else {
      try {
        const buffer = dati || (percorsoInterno ? fs.readFileSync(percorsoInterno) : null);
        lettura = buffer ? { ok: true, buffer } : await leggiFileDecifratoDettaglio(f.spedizioneId, f.fileId, tenant, ARCHIVIO_FILE_MAX_BYTE);
        buf = lettura.ok ? lettura.buffer : null;
      } catch (err) {
        lettura = { ok: false, error: err && err.message ? err.message : String(err) };
      }
    }
    if (suDisco && lettura.ok) {
      const radiceCache = path.join(String(process.env.V6_RAR_TMP_DIR || os.tmpdir()), 'v6-archivi');
      const prefisso = String(tenant).replace(/[^a-zA-Z0-9_-]/g, '_') + '-' + f.spedizioneId + '-' + f.fileId + '-' + prof + '-' + require('crypto').createHash('sha256').update(String(f.entry || f.nome)).digest('hex').slice(0, 12);
      try {
        fs.mkdirSync(radiceCache, { recursive: true });
        cacheDir = fs.mkdtempSync(path.join(radiceCache, prefisso + '-'));
      } catch (err) {
        lettura = { ok: false, error: 'Directory cache RAR non disponibile: ' + err.message, codice: err && err.code || null };
      }
    }
    let z = null;
    try {
      if (lettura.ok && suDisco) z = await creditiStore.leggiRarDaFile(lettura.percorso, { targetPath: cacheDir, onVoce });
      else if (lettura.ok && buf) z = await creditiStore.leggiArchivio(f.nome, buf, { onVoce });
    } finally {
      if (inputTemp) { try { fs.rmSync(inputTemp.directory, { recursive: true, force: true }); } catch (_) { void 0; } }
    }
    if (suDisco && (!z || !z.ok) && (!lettura.ok ? erroreDisco(lettura) : erroreDisco(z))) {
      if (cacheDir) {
        try { fs.rmSync(cacheDir, { recursive: true, force: true }); } catch (_) { void 0; }
        cacheDir = null;
      }
      const fallback = await estraiRarSuDriveFallback(f, tenant, onVoce);
      if (fallback.ok) {
        z = fallback;
        progresso('estrazione', 10, 'Estrazione RAR su Drive: ' + z.entries.length + ' file · cartella ' + (z.cartella && z.cartella.id || 'configurata'));
      } else {
        z = null;
        lettura = { ok: false, error: fallback.error, codice: fallback.codice };
      }
    }
    if (!z || !z.ok) {
      files.push(f);
      statZip.falliti++;
      statZip.errori.push({ nome: f.nome, error: z && z.error ? z.error : (lettura.error || motivoLetturaFile(f.spedizioneId, f.fileId, tenant, ARCHIVIO_FILE_MAX_BYTE)) });
      return false;
    }
    if (!Array.isArray(z.entries) || !z.entries.length) {
      files.push(f);
      statZip.falliti++;
      statZip.errori.push({ nome: f.nome, error: 'Archivio vuoto o senza file leggibili' });
      return false;
    }
    statZip.archivi++;
    if (prof > 1) statZip.annidati++;
    progresso('estrazione', 15, 'Archivio letto: ' + f.nome + ' · ' + z.entries.length + ' voci');
    if ((z.fallite || []).length) {
      for (const errore of z.fallite) {
        statZip.falliti++;
        statZip.errori.push({ nome: f.nome + '/' + errore.nome, error: errore.motivo || 'File non estratto' });
      }
      return false;
    }
    if (!suDisco && !dati && buf && buf.length >= ARCHIVIO_CACHE_MIN_BYTE) {
      cacheDir = path.join(os.tmpdir(), 'v6-archivi', String(tenant).replace(/[^a-zA-Z0-9_-]/g, '_') + '-' + f.spedizioneId + '-' + f.fileId);
      try { fs.mkdirSync(cacheDir, { recursive: true }); } catch (_) { cacheDir = null; }
    }
    for (const e of z.entries) {
      if (!completa && e.sha256 && viste.has(e.sha256)) continue;
      const prefisso = prof === 1 ? '' : f.entry + '/';
      const interno = {
        spedizioneId: f.spedizioneId, spedizioneNome: f.spedizioneNome, fileId: f.fileId,
        nome: f.nome + '/' + e.nome, sha256: e.sha256, entry: prefisso + e.nome
      };
      if (e.driveFileId) interno.driveFileId = String(e.driveFileId);
      if (e.percorso) interno.cache = e.percorso;
      else if (cacheDir && e.dati) {
        try {
          const percorso = path.join(cacheDir, String(interno.entry).replace(/[/\\]+/g, '__'));
          fs.writeFileSync(percorso, e.dati);
          interno.cache = percorso;
        } catch (_) { /* la cache e' un'ottimizzazione: senza si riapre l'archivio */ }
      }
      if (ARCHIVI_RE.test(e.nome) && prof < ARCHIVI_PROF_MAX) {
        let datiAnnidati = e.dati;
        if (!datiAnnidati && !e.percorso && e.driveFileId) datiAnnidati = await leggiDriveBuffer(e.driveFileId, ARCHIVIO_FILE_MAX_BYTE);
        if (!datiAnnidati && !e.percorso) {
          statZip.falliti++;
          statZip.errori.push({ nome: interno.nome, error: 'File Drive non leggibile o oltre il limite di lettura' });
          return false;
        }
        const annidataOk = await estraiArchivio(interno, prof + 1, datiAnnidati, e.percorso);
        if (!annidataOk) return false;
        continue;
      }
      files.push(interno);
    }
    statZip.fileInterni += z.entries.length;
    if (f.sha256) archiviEstrattiOk.set(f.sha256, { spedizioneId: f.spedizioneId, fileId: f.fileId });
    return true;
  };
  for (const f of filesBase) {
    if (!ARCHIVI_RE.test(f.nome)) { files.push(f); continue; }
    const estratto = await estraiArchivio(f, 1, null);
    if (!estratto) {
      const primo = statZip.errori[0] || {};
      return { ok: false, error: 'Estrazione archivio non riuscita' + (primo.nome ? ': ' + primo.nome + ' — ' + primo.error : ''), analisi: { zip: statZip } };
    }
  }
  progresso('associazioni', 20, 'Classificazione dei documenti');
  const esito = creditiStore.proponiAnalisi(tenant, files);
  if (!esito.ok) return esito;
  const analisi = esito.analisi;
  analisi.modalita = completa ? 'completa' : 'incrementale';
  analisi.filesConsiderati = files.length;
  analisi.filesTotali = filesBaseTutti.length;
  analisi.archiviSegnati = archiviNuovi;
  if (analisi.associazioni.length || analisi.kyc.length || completa) {
    salvaCrediti();
    audit.append('operatore', 'crediti-analisi', {
      tenant,
      modalita: analisi.modalita,
      considerati: files.length,
      totali: filesBaseTutti.length,
      associazioni: analisi.associazioni.length,
      kyc: analisi.kyc.length,
      ambigui: analisi.ambigui.length
    });
  }
  if (statZip.archivi) analisi.zip = statZip;
  progresso('associazioni', 35, 'Associazioni proposte e KYC');

  /* Contenuto del file (o del file interno all'archivio, via `entry`) per
   * l'OCR: gli estratti in cache si leggono da disco, gli altri si ricavano
   * riaprendo l'archivio (con discesa negli archivi annidati). */
  const leggiContenuto = async (f) => {
    if (f.cache) {
      try { return fs.readFileSync(f.cache); } catch (_) { return null; }
    }
    if (f.driveFileId) return leggiDriveBuffer(f.driveFileId, ARCHIVIO_FILE_MAX_BYTE);
    const buf = await leggiFileDecifrato(f.spedizioneId, f.fileId, tenant, ARCHIVIO_FILE_MAX_BYTE);
    if (!buf) return null;
    if (!f.entry) return buf;
    return datiEntryInArchivio(buf, String(f.nome || f.file || '').split('/')[0], f.entry);
  };

  /* Fase 1b: i file che il nome non dice nulla li classifica il CONTENUTO
   * (OCR). Ogni ambiguo viene letto, trascritto e rianalizzato col testo:
   * quel che si riconosce entra in KYC e checklist con le stesse regole
   * (instradamento per cantiere e dedup compresi), il resto resta in
   * attesa dell'analisi successiva (limite OCR_AMB_MAX per passata). */
  const clientOcr = clientOcrConfigurato();
  analisi.ocr = { attiva: clientOcr.attiva(), esaminate: 0, riconosciuti: 0, saltati: 0, esiti: [] };
  if (analisi.ocr.attiva && (analisi.ambigui || []).length) {
    const daLeggere = analisi.ambigui.filter((a) => a.spedizioneId && a.fileId && !/\.p7m$/i.test(a.nome)).slice(0, OCR_AMB_MAX);
    const colTesto = [];
    for (const a of daLeggere) {
      analisi.ocr.esaminate++;
      const buffer = await leggiContenuto(a);
      if (!buffer) { analisi.ocr.saltati++; analisi.ocr.esiti.push({ file: a.nome, esito: 'saltato', dettaglio: 'File non leggibile (serve la modalita\u2019 conservazione)' }); continue; }
      const ocr = await clientOcr.ocrDocumento(a.nome, buffer);
      if (!ocr.ok || !ocr.testo) { analisi.ocr.saltati++; analisi.ocr.esiti.push({ file: a.nome, esito: 'saltato', dettaglio: ocr.error || 'Testo non estratto', ocrProvider: ocr.provider || null, ocrFallback: ocr.fallback === true }); continue; }
      analisi.ocr.pagine = (analisi.ocr.pagine || 0) + (Number(ocr.pagine) || 0);
      colTesto.push({ spedizioneId: a.spedizioneId, spedizioneNome: a.spedizioneNome, fileId: a.fileId, nome: a.nome, sha256: a.sha256, entry: a.entry || undefined, driveFileId: a.driveFileId || undefined, testo: ocr.testo, ocrProvider: ocr.provider, ocrFallback: ocr.fallback === true });
    }
    if (colTesto.length) {
      const seconda = creditiStore.proponiAnalisi(tenant, colTesto);
      if (seconda.ok) {
        analisi.associazioni.push(...(seconda.analisi.associazioni || []).map((x) => Object.assign({ daOcr: true }, x)));
        analisi.kyc.push(...(seconda.analisi.kyc || []).map((x) => Object.assign({ daOcr: true }, x)));
        analisi.ambigui = analisi.ambigui.filter((a) => !colTesto.some((c) => c.fileId === a.fileId && c.spedizioneId === a.spedizioneId)
          || seconda.analisi.ambigui.some((b) => b.fileId === a.fileId && b.spedizioneId === a.spedizioneId));
        analisi.ocr.riconosciuti = (seconda.analisi.associazioni || []).length + (seconda.analisi.kyc || []).length;
      }
    }
  }

  progresso('ocr', 55, 'Lettura dei contenuti con OCR');

  /* Fase 2: verifica del contenuto con la catena OCR. Senza provider la due
   * diligence continua col riconoscimento dal nome; se tutti i provider
   * falliscono il documento resta in revisione umana. */
  analisi.verifiche = { attiva: clientOcr.attiva(), esaminate: 0, ok: 0, avvisi: 0, esiti: [], pagine: 0, pagineTotali: 0 };
  if (analisi.verifiche.attiva) {
    const nomeAzienda = creditiStore.nomeCedente(tenant);
    const bersagli = [];
    for (const k of analisi.kyc || []) bersagli.push(k);
    for (const a of analisi.associazioni || []) bersagli.push(a);
    const visti = new Set();
    for (const b of bersagli) {
      const chiave = b.spedizioneId + '|' + b.fileId;
      if (!b.spedizioneId || !b.fileId || visti.has(chiave)) continue;
      visti.add(chiave);
      if (analisi.verifiche.esaminate >= OCR_DOC_MAX) {
        analisi.verifiche.esiti.push({ file: b.file, voce: b.voce, esito: 'saltato', dettaglio: 'Limite di ' + OCR_DOC_MAX + ' documenti per analisi' });
        continue;
      }
      analisi.verifiche.esaminate++;
      const buffer = await leggiContenuto(b);
      if (!buffer) {
        analisi.verifiche.esiti.push({ file: b.file, voce: b.voce, esito: 'saltato', dettaglio: 'File non leggibile (serve la modalita\u2019 conservazione)' });
        continue;
      }
      const ocr = await clientOcr.ocrDocumento(b.file, buffer);
      if (!ocr.ok) {
        const dettaglio = ocr.error || 'Testo non estratto';
        const esitoErrore = {
          esito: 'avviso',
          aziendaTrovata: false,
          date: [],
          controlli: [{ id: 'ocr', esito: 'avviso', dettaglio: 'OCR non riuscito: ' + dettaglio }],
          verificatoAt: new Date().toISOString(),
          ocrProvider: ocr.provider || null,
          ocrFallback: ocr.fallback === true,
          ocrErrore: dettaglio,
          ocrDaRevisionare: true
        };
        const regErrore = creditiStore.registraVerifica(tenant, b.spedizioneId, b.fileId, esitoErrore, { entry: b.entry, driveFileId: b.driveFileId });
        if (regErrore.ok) salvaCrediti();
        analisi.verifiche.avvisi++;
        analisi.verifiche.esiti.push({
          file: b.file, voce: b.voce, esito: 'saltato', dettaglio,
          ocrProvider: ocr.provider || null, ocrFallback: ocr.fallback === true, ocrDaRevisionare: true
        });
        continue;
      }
      const esitoV = Object.assign(verificaDoc.verificaTesto(b.file, ocr.testo, { azienda: nomeAzienda }), {
        ocrProvider: ocr.provider || null,
        ocrFallback: ocr.fallback === true,
        ocrDaRevisionare: false
      });
      const reg = creditiStore.registraVerifica(tenant, b.spedizioneId, b.fileId, esitoV, { entry: b.entry, driveFileId: b.driveFileId });
      if (reg.ok) salvaCrediti();
      if (esitoV.esito === 'ok') analisi.verifiche.ok++;
      else analisi.verifiche.avvisi++;
      analisi.verifiche.esiti.push({
        file: b.file, voce: b.voce, esito: esitoV.esito,
        aziendaTrovata: esitoV.aziendaTrovata, date: esitoV.date, pagine: ocr.pagine,
        ocrProvider: esitoV.ocrProvider, ocrFallback: esitoV.ocrFallback
      });
      analisi.verifiche.pagine += Number(ocr.pagine) || 0;
    }
    if (analisi.verifiche.esaminate) {
      if (analisi.verifiche.pagine) {
        impostazioniSistema.ocrPagine = (Number(impostazioniSistema.ocrPagine) || 0) + analisi.verifiche.pagine;
        analisi.verifiche.pagineTotali = impostazioniSistema.ocrPagine;
        salvaImpostazioniSistema();
      }
      audit.append('operatore', 'crediti-verifica-contenuto', {
        tenant, esaminate: analisi.verifiche.esaminate, ok: analisi.verifiche.ok, avvisi: analisi.verifiche.avvisi,
        pagine: analisi.verifiche.pagine
      });
    }
  }

  progresso('validazione', 75, 'Preparazione degli esiti automatici');

  /* Fase 3: il sistema COMPILA gli esiti di tutto cio' che ha riconosciuto
   * (documento arrivato e contenuto verificato se l'OCR era attivo),
   * marcandoli come automatici. L'operatore non conferma piu' una a una:
   * riconferma o corregge in un colpo solo da console. Le voci con verifica
   * non superata restano a lui, con il quadro di cosa manca o non ha
   * passato il controllo. */
  const auto = creditiStore.autoConferma(tenant);
  if (auto.ok) {
    analisi.auto = { certificati: auto.auto, ritenuti: auto.ritenuti };
    if (auto.auto) {
      salvaCrediti();
      audit.append('operatore', 'crediti-auto-conferma', { tenant, certificati: auto.auto, ritenuti: auto.ritenuti });
    }
  }

  const flussoEsito = creditiStore.preparaFlussoDopoAnalisi(tenant, { praticaId });
  if (!flussoEsito.ok) return flussoEsito;
  salvaCrediti();
  /* I report si generano per ultimi, cosi' fotografano anche gli esiti
   * appena compilati in automatico. */
  analisi.report = [];
  const praticheReport = creditiStore.listaPratiche(null).filter((x) => x.tenant === tenant && (!praticaId || x.id === praticaId));
  progresso('report', 85, 'Generazione e archiviazione dei report');
  for (let i = 0; i < praticheReport.length; i++) {
    const p = praticheReport[i];
    if (!opts.flusso && !creditiStore.valuta(p).presenzaDettaglio.con) continue;
    const g = await generaReportCredito(p.id, { flusso: opts.flusso === true });
    if (g.ok && (g.cid || opts.flusso)) analisi.report.push({ id: p.id, codice: p.codice, reportCid: g.cid || null, reportVersione: g.reportVersione || null, listaRichiesta: g.listaRichiesta === true });
    progresso('report', 85 + Math.round(((i + 1) / Math.max(1, praticheReport.length)) * 10), 'Report ' + (i + 1) + ' su ' + praticheReport.length);
  }
  progresso('consegna', 100, 'Pratiche e report aggiornati');
  const ambiguiArchivi = new Set((analisi.ambigui || []).map((a) => String(a.spedizioneId || '') + '|' + String(a.fileId || '')));
  let archiviConAmbigui = 0;
  for (const [sha, archivio] of archiviEstrattiOk) {
    const chiave = String(archivio.spedizioneId || '') + '|' + String(archivio.fileId || '');
    if (ambiguiArchivi.has(chiave)) { archiviConAmbigui++; continue; }
    if (creditiStore.segnaArchivioEstratto(tenant, sha)) archiviNuovi++;
  }
  analisi.archiviConAmbigui = archiviConAmbigui;
  analisi.archiviSegnati = archiviNuovi;
  if (archiviNuovi) salvaCrediti();
  return { ok: true, analisi };
}

disamineManager = disamineMod.createDisamineManager({
  persist,
  esegui: async (job, onProgresso) => analizzaCedente(job.tenant, {
    tutto: job.tutto === true,
    spedizioneId: job.spedizioneId || null,
    praticaId: job.praticaId || null,
    flusso: true,
    onProgresso
  })
});
async function handleGestioneCreditoReport(req, res, id) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizioni(req);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  if (req.method === 'POST') {
    if (!soloOperatore(req, res)) return;
    const g = await generaReportCredito(id);
    if (!g.ok) return sendJson(res, g.error === 'Pratica non trovata' ? 404 : 400, { ok: false, error: g.error });
    return sendJson(res, 200, { ok: true, pratica: g.pratica, reportCid: g.cid || null, listaRichiesta: g.listaRichiesta === true, reportPdf: g.reportPdf || null, reportVersione: g.reportVersione || null });
  }
  const operatore = !isTenant(req);
  const rec = creditiStore.mio(id, operatore ? null : t.tenant);
  if (!rec) return sendJson(res, 404, { ok: false, error: 'Pratica non trovata' });
  const pdf = await creditiStore.reportPdf(id, operatore ? null : t.tenant);
  if (!pdf) return sendJson(res, 404, { ok: false, error: 'Report non disponibile' });
  if (pdf.errore) return sendJson(res, 400, { ok: false, error: pdf.errore });
  return sendPdf(res, pdf.pdf, (pdf.listaRichiesta ? 'lista-richiedi-documenti-' : 'report-') + rec.codice + '.pdf');
}

async function handleGestioneCreditoArchivia(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const esito = creditiStore.archiviaPratica(id, null);
  if (!esito.ok) return sendJson(res, 404, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'credito-archiviato', { id, codice: esito.pratica.codice });
  return sendJson(res, 200, { ok: true, pratica: esito.pratica });
}

async function handleGestioneCreditoRipristina(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const esito = creditiStore.ripristinaPratica(id, null);
  if (!esito.ok) return sendJson(res, 404, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'credito-ripristinato', { id, codice: esito.pratica.codice });
  return sendJson(res, 200, { ok: true, pratica: esito.pratica });
}

async function handleGestioneCreditoElimina(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const ok = creditiStore.eliminaPratica(id, null);
  if (!ok) return sendJson(res, 404, { ok: false, error: 'Pratica non trovata' });
  salvaCrediti();
  audit.append('operatore', 'credito-eliminato', { id });
  return sendJson(res, 200, { ok: true });
}

async function handleGestioneCreditiCassetti(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const cassetti = creditiStore.listaCassettiAzienda().map((c) => {
    const cedente = creditiStore.cedenteDa(c.tenant);
    return {
      tenant: c.tenant,
      azienda: cedente ? cedente.azienda : c.tenant,
      email: cedente ? cedente.email : null,
      caricatoCsvAt: c.caricatoCsvAt,
      caricatoPdfAt: c.caricatoPdfAt,
      fonteCsv: c.fonteCsv,
      fontePdf: c.fontePdf,
      totaleCsv: c.aggregatoCsv ? c.aggregatoCsv.totale : null
    };
  });
  return sendJson(res, 200, { ok: true, cassetti });
}

/* Registro dei cedenti: aziende inserite manualmente dall'operatore (finche'
 * non c'e' il dataroom) + aziende registrate + quelle dedotte dalle pratiche.
 * L'operatore crea a mano un'azienda con nome ed email: il tenant manuale e'
 * 'email:<indirizzo>', cosi' quando l'azienda si iscrivera' con quella email
 * i suoi dati si ricongiungono al profilo registrato. */
async function handleGestioneCreditiCedenti(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (req.method === 'GET') {
    const registrate = saasRegistrazioni.list().map((r) => ({ tenant: r.partnerId, azienda: r.azienda, email: r.email || null, manuale: false, registrata: true, createdAt: r.createdAt || 0 }));
    const viste = new Map();
    for (const r of registrate) viste.set(r.tenant, r);
    for (const c of creditiStore.listaCedenti()) {
      if (!viste.has(c.tenant)) viste.set(c.tenant, c);
      else { const v = viste.get(c.tenant); if (c.manuale && !v.azienda) v.azienda = c.azienda; }
    }
    return sendJson(res, 200, { ok: true, cedenti: Array.from(viste.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)) });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const esito = creditiStore.creaCedente(payload || {});
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'cedente-creato', { tenant: esito.cedente.tenant, azienda: esito.cedente.azienda });
  return sendJson(res, 200, { ok: true, cedente: esito.cedente, creato: esito.creato });
}

async function handleGestioneCedenteScheda(req, res) {
  if (!accessOk(req, res)) return;
  const t = tenantSpedizioni(req);
  if (!t) return sendJson(res, 503, { ok: false, error: 'Email azienda non configurata sul server' });
  /* L'operatore puo' leggere la scheda di qualunque cedente (?tenant=...):
   * serve per compilare il KYC dell'azienda mentre lavora alla pratica. */
  const u = new URL(req.url, 'http://x');
  const tenantRichiesto = String(u.searchParams.get('tenant') || '').trim();
  const tenant = !isTenant(req) && tenantRichiesto ? tenantRichiesto : t.tenant;
  const esito = creditiStore.schedaCedente(tenant);
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  return sendJson(res, 200, { ok: true, scheda: esito.scheda });
}

/* Conferma in batch delle proposte: tutte le voci con documento certificato
 * e nessun esito passano a "ok" in un colpo solo (KYC del cedente o checklist
 * di una pratica). */
async function handleGestioneValidazioneKyc(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const tenant = String(new URL(req.url, 'http://x').searchParams.get('tenant') || '').trim();
  if (!tenant) return sendJson(res, 400, { ok: false, error: 'Tenant mancante' });
  const scheda = creditiStore.schedaCedente(tenant);
  if (!scheda.ok) return sendJson(res, 404, { ok: false, error: scheda.error });
  const pending = creditiStore.pendingValidazioneKyc(tenant);
  return sendJson(res, 200, { ok: true, scheda: scheda.scheda, pending: pending.ok ? pending.codici : [], refusi: pending.ok ? pending.refusi : [] });
}

async function handleGestioneValidazioneKycFile(req, res, codice) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try { payload = await readJsonBody(req); } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  const tenant = String((payload && payload.tenant) || '').trim();
  if (!tenant) return sendJson(res, 400, { ok: false, error: 'Tenant mancante' });
  const esito = creditiStore.validaDocumentoKyc(tenant, codice, payload || {});
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'kyc-documento-validato', { tenant, codice, fileId: payload && payload.fileId, esito: payload && payload.esito });
  return sendJson(res, 200, { ok: true, scheda: esito.scheda, pending: creditiStore.pendingValidazioneKyc(tenant) });
}

async function handleGestioneValidazioneKycFinalizza(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try { payload = await readJsonBody(req); } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  const tenant = String((payload && payload.tenant) || '').trim();
  if (!tenant) return sendJson(res, 400, { ok: false, error: 'Tenant mancante' });
  const esito = creditiStore.finalizzaValidazioneKyc(tenant, payload || {});
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error, codici: esito.codici || [] });
  salvaCrediti();
  audit.append('operatore', 'kyc-validazione-finalizzata', { tenant, stato: esito.stato, mancanti: (esito.mancanti || []).length });
  let reportError = null;
  for (const p of creditiStore.listaPratiche(tenant)) {
    try {
      const report = await generaReportCredito(p.id, { flusso: true });
      if (!report.ok) reportError = report.error || 'Report non generato';
    } catch (err) { reportError = String(err && err.message || 'Report non generato').slice(0, 300); }
  }
  return sendJson(res, 200, { ok: true, stato: esito.stato, scheda: esito.scheda, mancanti: esito.mancanti || [], refusi: esito.refusi || [], reportError });
}

async function handleGestioneCedenteConferma(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const tenant = String((payload && payload.tenant) || '').trim();
  if (!tenant) return sendJson(res, 400, { ok: false, error: 'Tenant del cedente mancante' });
  const esito = creditiStore.confermaTuttoCedente(tenant);
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'credito-cedente-conferma', { tenant, confermate: esito.confermate });
  return sendJson(res, 200, { ok: true, confermate: esito.confermate, scheda: esito.scheda });
}

async function handleGestioneRiconferma(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const tenant = String((payload && payload.tenant) || '').trim();
  if (!tenant) return sendJson(res, 400, { ok: false, error: 'Tenant del cedente mancante' });
  const esito = creditiStore.riconfermaTutto(tenant);
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'crediti-riconferma', { tenant, riconfermate: esito.riconfermate });
  return sendJson(res, 200, { ok: true, riconfermate: esito.riconfermate, scheda: esito.scheda });
}

async function handleGestionePraticaConferma(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const esito = creditiStore.confermaTuttoPratica(id, null);
  if (!esito.ok) return sendJson(res, 404, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'credito-pratica-conferma', { id, confermate: esito.confermate });
  return sendJson(res, 200, { ok: true, confermate: esito.confermate, pratica: esito.pratica });
}

/* Cassetto fiscale (V6crediti): azione 'proponi' legge l'estratto conservato,
 * lo passa all'OCR se configurato e propone la riconciliazione con le quote
 * della pratica; azione 'conferma' applica le quote corrette dall'operatore. */
async function handleGestioneCassetto(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const azione = String((payload && payload.azione) || 'proponi');
  const recOp = creditiStore.mio(id, null);
  if (!recOp) return sendJson(res, 404, { ok: false, error: 'Pratica non trovata' });
  if (azione === 'conferma') {
    const esito = creditiStore.confermaCassetto(id, null, {
      quote: payload.quote,
      estratto: payload.estratto,
      discrepanze: payload.discrepanze,
      fonte: payload.fonte
    });
    if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
    salvaCrediti();
    audit.append('operatore', 'credito-cassetto-confermato', {
      id, codice: recOp.codice, quote: esito.pratica.quote.length,
      discrepanze: Array.isArray(payload.discrepanze) ? payload.discrepanze.length : 0
    });
    return sendJson(res, 200, esito);
  }
  const spedizioneId = String((payload && payload.spedizioneId) || '').trim();
  const fileId = String((payload && payload.fileId) || '').trim();
  if (!spedizioneId || !fileId) return sendJson(res, 400, { ok: false, error: 'Scegli il file dell\u2019estratto del cassetto fiscale' });
  const rec = spedizioniStore.lista().find((x) => x.id === spedizioneId);
  const f = rec && (rec.files || []).find((x) => x.id === fileId);
  if (!f) return sendJson(res, 404, { ok: false, error: 'File non trovato nella spedizione' });
  const buffer = await leggiFileDecifrato(spedizioneId, fileId, recOp.tenant);
  if (!buffer) return sendJson(res, 400, { ok: false, error: 'File non leggibile (serve la modalita\u2019 conservazione)' });
  /* Il cassetto della Piattaforma cessione crediti (AE) arriva come PDF con
   * layer di testo: il parser posizionale legge le 13 colonne delle tabelle
   * «Monitoraggio crediti tracciabili» per codice tributo e anno, con
   * validazione sui totali. Se non lo riconosce, si torna al flusso
   * precedente (OCR/euristica su testo) per gli estratti liberi. */
  let piattaforma = null;
  let parse = null;
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-' || /\.pdf$/i.test(f.nome || '')) {
    try {
      const posizioni = await cassettoPdf.estraiPosizioniPdf(buffer, { pagine: 20 });
      const p = cassettoPdf.parsaCassettoPiattaforma(posizioni);
      if (p.ok && p.righe.length) {
        piattaforma = p;
        parse = { ok: true, righe: cassettoPdf.aggregaPerAnno(p.righe) };
      }
    } catch (_) { piattaforma = null; }
  }
  let testo = buffer.toString('utf8');
  let ocr = false;
  let ocrEsito = null;
  if (!parse) {
    const client = clientOcrConfigurato();
    if (client.attiva()) {
      ocrEsito = await client.ocrDocumento(f.nome, buffer);
      if (ocrEsito.ok) { testo = ocrEsito.testo; ocr = true; }
    }
    parse = creditiStore.parsaCassetto(testo);
  }
  const ric = creditiStore.riconciliaCassetto(id, null, parse.righe);
  if (!ric.ok) return sendJson(res, 400, { ok: false, error: ric.error });
  audit.append('operatore', 'credito-cassetto-proposta', {
    id, codice: recOp.codice, righe: parse.righe.length, discrepanze: ric.discrepanze.length, ocr,
    ocrProvider: ocrEsito ? ocrEsito.provider : null, ocrFallback: ocrEsito ? ocrEsito.fallback === true : false,
    piattaforma: piattaforma ? { codici: piattaforma.sezioni.map((s) => s.codiceTributo), righe: piattaforma.righe.length, controlli: piattaforma.controlli.length } : null
  });
  return sendJson(res, 200, {
    ok: true, righe: parse.righe, discrepanze: ric.discrepanze,
    fonte: {
      spedizioneId, fileId, nome: f.nome, ocr,
      ocrProvider: ocrEsito ? ocrEsito.provider : null,
      ocrFallback: ocrEsito ? ocrEsito.fallback === true : false,
      ocrErrore: ocrEsito && !ocrEsito.ok ? ocrEsito.error : null
    },
    piattaforma: piattaforma ? {
      intestazione: piattaforma.intestazione,
      sezioni: piattaforma.sezioni.map((s) => ({ codiceTributo: s.codiceTributo, descrizione: s.descrizione, righe: s.righe, totale: s.totale })),
      totali: piattaforma.totali,
      controlli: piattaforma.controlli
    } : null
  });
}

/* Cassetto fiscale a livello AZIENDA (cedente): si carica una volta e
 * vale per tutte le pratiche-cantiere del cedente. Fonti accettate: il
 * CSV «Lista Movimenti» della Piattaforma AE (storia delle cessioni) e il
 * PDF «Monitoraggio crediti tracciabili» (stato per codice tributo e
 * anno). Azioni: 'proponi' legge il file e propone, 'conferma' applica
 * (la conferma resta all'operatore), 'riconcilia' confronta quote delle
 * pratiche e cassetto. */
async function handleGestioneCassettoAzienda(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const tenant = String((payload && payload.tenant) || '').trim();
  if (!tenant) return sendJson(res, 400, { ok: false, error: 'Tenant del cedente mancante' });
  const azione = String((payload && payload.azione) || 'proponi');
  if (azione === 'riconcilia') {
    const ric = creditiStore.riconciliaAzienda(tenant);
    if (!ric.ok) return sendJson(res, 400, { ok: false, error: ric.error });
    audit.append('operatore', 'crediti-cassetto-azienda-riconcilia', { tenant, anomalie: ric.anomalie.length });
    return sendJson(res, 200, ric);
  }
  if (azione === 'ripartizione') {
    const prop = creditiStore.proponiRipartizione(tenant);
    if (!prop.ok) return sendJson(res, 400, { ok: false, error: prop.error });
    audit.append('operatore', 'crediti-ripartizione-proposta', {
      tenant, proposti: prop.ripartizione.filter((a) => a.stato === 'proposto').length,
      confermati: prop.ripartizione.filter((a) => a.stato === 'confermato').length,
      ambigui: prop.ambigui.length, nonTrovati: prop.nonTrovati.length
    });
    return sendJson(res, 200, prop);
  }
  if (azione === 'conferma-ripartizione') {
    const esito = creditiStore.confermaRipartizione(tenant, payload.assegnazioni);
    if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
    salvaCrediti();
    audit.append('operatore', 'crediti-ripartizione-confermata', { tenant, assegnati: esito.assegnati });
    return sendJson(res, 200, esito);
  }
  if (azione === 'conferma') {
    const esito = creditiStore.caricaCassettoAzienda(tenant, {
      tipo: payload.tipo,
      parse: payload.parse,
      fonte: payload.fonte
    });
    if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
    salvaCrediti();
    audit.append('operatore', 'crediti-cassetto-azienda-confermato', {
      tenant, tipo: payload.tipo,
      movimenti: payload.tipo === 'csv' && payload.parse && Array.isArray(payload.parse.movimenti) ? payload.parse.movimenti.length : 0
    });
    return sendJson(res, 200, esito);
  }
  const spedizioneId = String((payload && payload.spedizioneId) || '').trim();
  const fileId = String((payload && payload.fileId) || '').trim();
  if (!spedizioneId || !fileId) return sendJson(res, 400, { ok: false, error: 'Scegli il file della Lista Movimenti (CSV) o del Monitoraggio crediti (PDF)' });
  const rec = spedizioniStore.lista().find((x) => x.id === spedizioneId);
  const f = rec && (rec.files || []).find((x) => x.id === fileId);
  if (!f) return sendJson(res, 404, { ok: false, error: 'File non trovato nella spedizione' });
  const buffer = await leggiFileDecifrato(spedizioneId, fileId, tenant);
  if (!buffer) return sendJson(res, 400, { ok: false, error: 'File non leggibile (serve la modalita\u2019 conservazione)' });
  const fonte = { spedizioneId, fileId, nome: f.nome, sha256: f.sha256 || null, cid: rec.cid || null };
  const isPdf = buffer.subarray(0, 5).toString('latin1') === '%PDF-' || /\.pdf$/i.test(f.nome || '');
  if (isPdf) {
    let piattaforma;
    try {
      const posizioni = await cassettoPdf.estraiPosizioniPdf(buffer, { pagine: 20 });
      piattaforma = cassettoPdf.parsaCassettoPiattaforma(posizioni);
    } catch (_) { piattaforma = null; }
    if (!piattaforma || !piattaforma.ok || !piattaforma.righe.length) {
      return sendJson(res, 400, { ok: false, error: 'PDF non riconosciuto come Monitoraggio crediti tracciabili della Piattaforma AE' });
    }
    const sezioni = piattaforma.sezioni.map((s) => ({ codiceTributo: s.codiceTributo, descrizione: s.descrizione, righe: s.righe, totale: s.totale }));
    audit.append('operatore', 'crediti-cassetto-azienda-proposta', { tenant, tipo: 'pdf', codici: sezioni.map((s) => s.codiceTributo) });
    return sendJson(res, 200, {
      ok: true, tipo: 'pdf', fonte,
      parse: { ok: true, sezioni, controlli: piattaforma.controlli, intestazione: piattaforma.intestazione, totali: piattaforma.totali }
    });
  }
  const parse = cassettoCsvMod.parsaListaMovimentiCsv(buffer);
  if (!parse.ok) return sendJson(res, 400, { ok: false, error: parse.error || 'CSV non riconosciuto come Lista Movimenti della Piattaforma AE' });
  audit.append('operatore', 'crediti-cassetto-azienda-proposta', {
    tenant, tipo: 'csv', movimenti: parse.movimenti.length, totale: parse.aggregato.totale, controlli: parse.controlli.length
  });
  return sendJson(res, 200, {
    ok: true, tipo: 'csv', fonte,
    parse: { ok: true, filtri: parse.filtri, movimenti: parse.movimenti, controlli: parse.controlli, aggregato: parse.aggregato, righeScartate: parse.righeScartate }
  });
}

/* Report del portafoglio azienda: cassetto per codice tributo e anno,
 * riconciliazione con gli scostamenti, quote non assegnate e lotti
 * pronti. Certificato nel deposito come i report di pratica e di lotto. */
async function handleGestioneReportAzienda(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const tenant = String((payload && payload.tenant) || '').trim();
  if (!tenant) return sendJson(res, 400, { ok: false, error: 'Tenant del cedente mancante' });
  const cassetto = creditiStore.cassettoAziendaDi(tenant);
  if (!cassetto) return sendJson(res, 400, { ok: false, error: 'Cassetto azienda non caricato: prima carica il CSV della Lista Movimenti' });
  const esito = await creditiStore.reportAziendaPdf(tenant);
  if (!esito || !esito.pdf) return sendJson(res, 500, { ok: false, error: 'Report non disponibile' });
  const deposito = await registraDepositoLotto({
    tenant,
    azienda: creditiStore.nomeCedente(tenant),
    nome: 'Report portafoglio azienda',
    dichiarati: (payload && payload.dichiarati) || null,
    note: 'Report portafoglio azienda: cassetto fiscale, riconciliazione quote-cantieri e lotti pronti',
    files: [{ nome: 'report-azienda-portafoglio.pdf', bytes: esito.pdf }]
  });
  let cid = null;
  if (deposito.ok) cid = deposito.deposito.cid;
  const reportVersione = await archiviaReportGenerico({
    tipo: 'azienda', refId: tenant, tenant, azienda: creditiStore.nomeCedente(tenant), codice: 'portafoglio',
    stato: 'emesso', cid, hash: esito.manifestHash || null, nome: 'report-azienda-portafoglio.pdf'
  }, esito.pdf);
  audit.append('operatore', 'crediti-report-azienda', { tenant, cid, anomalie: esito.riconciliazione ? esito.riconciliazione.anomalie.length : null });
  return sendJson(res, 200, {
    ok: true, cid, reportPdf: esito.pdf.toString('base64'), reportVersione,
    riconciliazione: esito.riconciliazione
  });
}

/* Lotti di crediti: selezioni di quote pronte per la proposta all'acquirente. */
async function handleGestioneCreditiLotti(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (req.method === 'GET') return sendJson(res, 200, { ok: true, lotti: creditiStore.listaLotti() });
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const esito = creditiStore.creaLotto(String((payload && payload.tenant) || '') || null, payload || {});
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'credito-lotto-creato', {
    id: esito.lotto.id, codice: esito.lotto.codice, nome: esito.lotto.nome, quote: esito.lotto.quote.length
  });
  return sendJson(res, 200, esito);
}

/* Report del lotto: PDF con sintesi, crediti e tracciabilita', certificato
 * nel deposito come i report di pratica (ogni generazione e' un nuovo cid). */
async function handleGestioneLottoReport(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const lotto = creditiStore.lottoMio(id, null);
  if (!lotto) return sendJson(res, 404, { ok: false, error: 'Lotto non trovato' });
  const esito = await creditiStore.lottoReportPdf(id, null);
  if (!esito || !esito.pdf) return sendJson(res, 500, { ok: false, error: 'Report non disponibile' });
  const deposito = await registraDepositoLotto({
    tenant: lotto.tenant,
    azienda: lotto.azienda,
    nome: 'Offerta lotto ' + lotto.codice,
    dichiarati: (lotto.quote || []).length,
    note: 'Report del lotto ' + lotto.codice + ' \u2014 ' + lotto.nome,
    files: [{ nome: 'lotto-' + lotto.codice + '.pdf', bytes: esito.pdf }]
  });
  let cid = null;
  if (deposito.ok) {
    cid = deposito.deposito.cid;
    creditiStore.registraReportLotto(id, null, cid);
    salvaCrediti();
  }
  const reportVersione = await archiviaReportGenerico({
    tipo: 'lotto', refId: id, tenant: lotto.tenant, azienda: lotto.azienda, codice: lotto.codice,
    stato: 'emesso', cid, hash: esito.manifestHash || null, nome: 'lotto-' + lotto.codice + '.pdf'
  }, esito.pdf);
  audit.append('operatore', 'credito-lotto-report', { id, codice: lotto.codice, cid });
  return sendJson(res, 200, {
    ok: true, cid, reportPdf: esito.pdf.toString('base64'), reportVersione,
    lotto: creditiStore.lottoMio(id, null)
  });
}

/* Avvisi di scadenza del piano di rimedio: solo all'operatore che segue le
 * pratiche (APP_LOGIN_EMAIL), mai al cedente. */
function emailOperatore() {
  return APP_LOGIN_EMAIL ? String(APP_LOGIN_EMAIL).trim().toLowerCase() : null;
}

async function inviaAvvisiRimedio(righe) {
  const destinatario = emailOperatore();
  if (!destinatario) return { inviate: 0, error: 'Email operatore non configurata sul server (manca APP_LOGIN_EMAIL)' };
  const data = (t) => new Date(t).toISOString().slice(0, 10);
  const elenco = righe.map((r) => '- ' + r.praticaCodice + ' (' + (r.praticaEtichetta || 'pratica') + '): '
    + (r.anomalia || 'anomalia') + ' \u2014 scadenza ' + data(r.scadenza)
    + (r.scaduta ? ' [SCADUTA]' : '')).join('\n');
  try {
    await sendEmail({
      from: SMTP_FROM,
      to: destinatario,
      subject: '\u23f0 V6crediti: ' + righe.length + ' scadenz' + (righe.length === 1 ? 'a rimedio' : 'e rimedio') + ' da gestire',
      text: 'Scadenze del piano di rimedio (' + righe.length + '):\n\n' + elenco
        + '\n\nApri la console V6crediti per aggiornare il piano: alla scadenza la pratica degrada a \u00abda depurare\u00bb.'
    });
  } catch (err) {
    return { inviate: 0, error: err.message };
  }
  for (const r of righe) creditiStore.segnaAvvisoRimedio(r.praticaId, r.scadenza, Date.now());
  salvaCrediti();
  audit.append('sistema', 'crediti-rimedio-alert', { destinatario, numero: righe.length });
  return { inviate: righe.length, destinatario };
}

/* Elimina un lotto (bozza): le pratiche e le quote restano come sono. */
async function handleGestioneLottoElimina(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const lotto = creditiStore.lottoMio(id, null);
  if (!lotto) return sendJson(res, 404, { ok: false, error: 'Lotto non trovato' });
  creditiStore.eliminaLotto(id, null);
  salvaCrediti();
  audit.append('operatore', 'credito-lotto-eliminato', { id, codice: lotto.codice });
  return sendJson(res, 200, { ok: true });
}

/* Tabella delle norme: lettura e aggiornamento con fonte obbligatoria. */
async function handleGestioneNorme(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (req.method === 'GET') return sendJson(res, 200, { ok: true, norme: creditiStore.listaNorme() });
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const esito = creditiStore.aggiornaNorma(payload && payload.id, payload || {});
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'credito-norma-aggiornata', { id: payload.id, valore: esito.norma.valore, fonte: esito.norma.fonte });
  return sendJson(res, 200, esito);
}

/* Porta V6norme&circolari: ingest del motore osservatore. Autenticazione
 * propria (token condiviso via V6_NORME_INGEST_TOKEN, header x-v6-norme-token):
 * senza token configurato la porta e' chiusa (fail-closed). La proposta
 * NON tocca le norme: entra in coda e attende la firma dell'operatore. */
async function handleGestioneNormeIngest(req, res) {
  const tokenMotore = process.env.V6_NORME_INGEST_TOKEN;
  if (!tokenMotore || !String(tokenMotore).trim()) {
    return sendJson(res, 503, { ok: false, error: 'Motore norme non configurato: imposta V6_NORME_INGEST_TOKEN' });
  }
  if (String(req.headers['x-v6-norme-token'] || '').trim() !== String(tokenMotore).trim()) {
    return sendJson(res, 401, { ok: false, error: 'Token del motore norme non valido' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const esito = creditiStore.propostaNorma(payload || {});
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('motore-norme', 'crediti-norma-proposta', {
    id: esito.proposta.id, titolo: esito.proposta.titolo, tema: esito.proposta.tema,
    idNorma: esito.proposta.idNorma, priorita: esito.proposta.priorita
  });
  return sendJson(res, 201, esito);
}

async function handleGestioneNormeProposte(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const url = new URL(req.url, 'http://x');
  const stato = url.searchParams.get('stato');
  return sendJson(res, 200, { ok: true, proposte: creditiStore.listaProposteNorme(stato) });
}

async function handleGestioneNormaProposta(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const azione = payload && payload.azione;
  if (azione === 'accetta') {
    const esito = creditiStore.accettaPropostaNorma(id, 'operatore');
    if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
    salvaCrediti();
    audit.append('operatore', 'crediti-norma-proposta-accettata', {
      id, tema: esito.proposta.tema, idNorma: esito.proposta.idNorma,
      valore: esito.norma && esito.norma.valore, fonte: esito.norma && esito.norma.fonte
    });
    return sendJson(res, 200, esito);
  }
  if (azione === 'scarta') {
    const esito = creditiStore.scartaPropostaNorma(id, payload.motivo);
    if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
    salvaCrediti();
    audit.append('operatore', 'crediti-norma-proposta-scartata', { id, motivo: esito.proposta.motivoScarto });
    return sendJson(res, 200, esito);
  }
  return sendJson(res, 400, { ok: false, error: 'Azione non valida: usa "accetta" o "scarta"' });
}

/* Comparabili di mercato: prezzi osservati con fonte; da qui la forbice. */
async function handleGestioneComparabili(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (req.method === 'GET') {
    const url = new URL(req.url, 'http://x');
    return sendJson(res, 200, {
      ok: true,
      comparabili: creditiStore.listaComparabili({
        anno: url.searchParams.get('anno'),
        esito: url.searchParams.get('esito')
      })
    });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const esito = creditiStore.aggiungiComparabile(payload || {});
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'credito-comparabile-aggiunto', {
    anno: esito.comparabile.anno, esito: esito.comparabile.esito, sconto: esito.comparabile.sconto, fonte: esito.comparabile.fonte
  });
  return sendJson(res, 200, esito);
}

async function handleGestioneComparabileElimina(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (!creditiStore.eliminaComparabile(id)) return sendJson(res, 404, { ok: false, error: 'Comparabile non trovato (i comparabili pubblici non si toccano)' });
  salvaCrediti();
  audit.append('operatore', 'credito-comparabile-eliminato', { id });
  return sendJson(res, 200, { ok: true });
}

async function handleGestioneQuotazioni(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (req.method === 'GET') {
    const url = new URL(req.url, 'http://x');
    const tipoBene = url.searchParams.get('tipoBene');
    return sendJson(res, 200, {
      ok: true,
      quotazioni: creditiStore.listaQuotazioni(tipoBene ? { tipoBene } : {}),
      forbiceGo: creditiStore.forbiceUnitaria('go')
    });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const esito = creditiStore.aggiungiQuotazione(payload || {});
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'credito-quotazione-aggiunta', {
    tipoBene: esito.quotazione.tipoBene, anno: esito.quotazione.anno,
    importoUnitario: esito.quotazione.importoUnitario, asta: esito.quotazione.asta, fonte: esito.quotazione.fonte
  });
  return sendJson(res, 200, esito);
}

async function handleGestioneQuotazioneElimina(req, res, id) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  if (!creditiStore.eliminaQuotazione(id)) return sendJson(res, 404, { ok: false, error: 'Quotazione non trovata (i dati di default non si toccano)' });
  salvaCrediti();
  audit.append('operatore', 'credito-quotazione-eliminata', { id });
  return sendJson(res, 200, { ok: true });
}

async function handleGestioneScadenzeRimedio(req, res) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  const righe = creditiStore.scadenzeRimedio();
  if (req.method === 'GET') {
    return sendJson(res, 200, { ok: true, scadenze: righe, operatoreEmail: emailOperatore() });
  }
  if (!righe.length) return sendJson(res, 200, { ok: true, inviate: 0, dettaglio: 'Nessuna scadenza imminente o scaduta' });
  const esito = await inviaAvvisiRimedio(righe);
  if (esito.error) return sendJson(res, 503, { ok: false, error: esito.error });
  return sendJson(res, 200, esito);
}

async function handleGestioneCedenteVoce(req, res, codice) {
  if (!accessOk(req, res)) return;
  if (!soloOperatore(req, res)) return;
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const tenant = String((payload && payload.tenant) || '').trim();
  if (!tenant) return sendJson(res, 400, { ok: false, error: 'Tenant del cedente mancante' });
  const esito = creditiStore.voceCedente(tenant, codice, payload || {});
  if (!esito.ok) return sendJson(res, 400, { ok: false, error: esito.error });
  salvaCrediti();
  audit.append('operatore', 'credito-cedente-voce', { codice, tenant });
  return sendJson(res, 200, { ok: true, scheda: esito.scheda });
}


async function handleGestioneDepositoPdf(req, res, id, tipo) {
  if (!accessOk(req, res)) return;
  const rec = depositiStore.get(id);
  if (!rec) return sendJson(res, 404, { ok: false, error: 'Deposito non trovato' });
  if (tipo === 'documento') {
    if (rec.tipo === 'lotto') return sendJson(res, 400, { ok: false, error: 'I lotti non hanno un documento scaricabile: il server conserva solo il manifesto, scarica il certificato' });
    const bytes = await depositiStore.documentoConCertificato(id);
    if (!bytes) return sendJson(res, 404, { ok: false, error: 'Documento non piu conservato' });
    return sendPdf(res, bytes, rec.nome);
  }
  const pdf = await depositiStore.certificato(id);
  if (!pdf) return sendJson(res, 404, { ok: false, error: 'Certificato non disponibile' });
  return sendPdf(res, pdf, 'certificato-' + rec.cid + '.pdf');
}

function saasAuthOk(req, res) {
  if (!saasPartners.configured()) {
    sendJson(res, 503, { ok: false, error: 'Sign-as-a-Service non configurato sul server (manca V6_SAS_PARTNERS)' });
    return null;
  }
  const auth = saasPartners.authenticate(bearerToken(req));
  if (!auth.ok) {
    sendJson(res, 401, { ok: false, error: 'Chiave API partner mancante o non valida' });
    return null;
  }
  return auth;
}

/* Coda webhook con retry: un callback perso non perde la notifica, ritenta
 * con backoff (1 min, 5 min, 30 min) finche' la piattaforma risponde 2xx. */
/* Osservabilita delle consegne webhook: il coda segnala ogni tentativo e qui
 * teniamo i contatori e l'ultimo esito per la console di amministrazione. */
const webhookStats = { consegnati: 0, falliti: 0, scartati: 0, ultimo: null };
const saasWebhookQueue = saas.createWebhookQueue({
  onEsito(info) {
    if (info.ok) webhookStats.consegnati += 1;
    else if (info.motivo === 'url' || info.motivo === 'protocollo') webhookStats.scartati += 1;
    else webhookStats.falliti += 1;
    webhookStats.ultimo = { evento: info.evento, envelopeId: info.envelopeId, ok: info.ok, motivo: info.motivo, status: info.status, tentativi: info.tentativi, esitoIl: info.esitoIl };
  }
});
function saasWebhookDispatch(envelope, event, extra) {
  const partner = saasPartners.get(envelope.partnerId);
  if (!envelope.callbackUrl || !partner || !partner.webhookSecret) return;
  /* Consegna del documento completato scelta dall'azienda nelle sue
   * impostazioni: solo notifica (scarico via API, default) oppure il PDF
   * firmato completo dentro il webhook envelope.completa. */
  let extraFinale = extra || null;
  if (event === 'envelope.completa' && !extraFinale) {
    const reg = saasRegistrazioni.get(envelope.partnerId);
    const mailPartner = reg ? String(reg.email || '').trim().toLowerCase() : '';
    if (mailPartner && impostazioniDi(mailPartner).consegna.pdfNelWebhook) {
      const fin = signedStore.getFinal(envelope.docKey || envelope.docSha256);
      if (fin && fin.bytes) extraFinale = { pdfBase64: fin.bytes.toString('base64') };
    }
  }
  saasWebhookQueue.accoda({
    url: envelope.callbackUrl,
    body: saas.webhookPayload(envelope, event, extraFinale),
    secret: partner.webhookSecret,
    evento: event,
    envelopeId: envelope.id
  });
}

/* Webhook delle revisioni professionali (stesso schema HMAC della coda
 * SaaS): 'incarico.creata' al professionista quando gli arriva un documento,
 * 'revisione.eseguita' all'azienda quando il parere o la revisione
 * certificata sono pronti. La coda di consegna e i retry sono gli stessi. */
function revisioneWebhookBody(richiesta, event, extra) {
  return JSON.stringify(Object.assign({
    event: String(event || ''),
    revisioneId: richiesta.id,
    modelloId: richiesta.modelloId,
    pacchetto: richiesta.pacchetto || 'giudizio',
    timestamp: new Date().toISOString()
  }, extra && typeof extra === 'object' ? extra : {}));
}

function profWebhookDispatch(richiesta, prof, event, extra) {
  if (!richiesta || !prof || !prof.callbackUrl || !prof.webhookSecret) return;
  saasWebhookQueue.accoda({
    url: prof.callbackUrl,
    body: revisioneWebhookBody(richiesta, event, extra),
    secret: prof.webhookSecret,
    evento: event,
    envelopeId: richiesta.id
  });
}

/* Il callback dell'azienda: quello della richiesta (override API) oppure
 * quello della sua registrazione SaaS; il secret e' quello del partner. */
function revisioneWebhookAzienda(richiesta, modello, extra) {
  if (!richiesta || !richiesta.owner) return;
  const mail = String(richiesta.owner).trim().toLowerCase();
  let reg = null;
  for (const r of saasRegistrazioni.list()) {
    if (String(r.email || '').trim().toLowerCase() === mail && r.stato === 'attiva') { reg = r; break; }
  }
  const partner = reg ? saasPartners.get(reg.partnerId) : null;
  const url = richiesta.callbackUrl || (reg && reg.callbackUrl) || null;
  if (!url || !partner || !partner.webhookSecret) return;
  saasWebhookQueue.accoda({
    url,
    body: revisioneWebhookBody(richiesta, 'revisione.eseguita', Object.assign({
      nome: modello ? modello.name : (richiesta.modelloId || ''),
      esito: richiesta.esito || 'approvato',
      professionista: richiesta.professionista ? { nome: richiesta.professionista.nome, ruolo: richiesta.professionista.ruolo } : null,
      certificata: (richiesta.pacchetto || 'giudizio') === 'certificata'
    }, extra && typeof extra === 'object' ? extra : {})),
    secret: partner.webhookSecret,
    evento: 'revisione.eseguita',
    envelopeId: richiesta.id
  });
}

/* Libreria modelli: persistenza durabile via store-persist (indice JSON + un
 * file PDF per modello, con fallback di lettura sul vecchio /tmp). */
const MODELLI_INDEX_FILE = 'v6-sign-modelli.json';
const MODELLI_INDEX_LEGACY = path.join(os.tmpdir(), MODELLI_INDEX_FILE);
function modelloFileName(id) {
  return 'v6-sign-modello-' + String(id).replace(/[^a-f0-9]/gi, '') + '.pdf';
}
function caricaModelli() {
  const idx = persist.leggiJsonConFallback(MODELLI_INDEX_FILE, MODELLI_INDEX_LEGACY);
  for (const m of Array.isArray(idx) ? idx : []) {
    if (!m || !/^[a-f0-9]{6,32}$/.test(String(m.id))) continue;
    const bytes = persist.leggiBufferCifratoSync(modelloFileName(m.id), path.join(os.tmpdir(), modelloFileName(m.id)), invite.PDF_MAX_BYTES);
    /* I modelli nati prima del multi-tenant restano all'operatore V6. */
    if (bytes) modelStore.save(m.name, bytes, m.id, (m.owner || APP_LOGIN_EMAIL || '').trim().toLowerCase() || null);
  }
}
function salvaIndiceModelli() {
  persistiCritico(MODELLI_INDEX_FILE, () => persist.salvaJsonAtomico(MODELLI_INDEX_FILE, modelStore.list()));
}
caricaModelli();
const INVITE_NOTIFY_EMAIL = process.env.INVITE_NOTIFY_EMAIL || SMTP_FROM;

/* Impostazioni di sistema del gestore (operatore V6): notifiche e listini
 * revisione modificabili a runtime; la configurazione strutturale (SMTP,
 * segreti, partner da env, piani) resta via variabili d'ambiente su Render. */
const SISTEMA_FILE = 'v6-sign-impostazioni-sistema.json';
let impostazioniSistema = persist.leggiJson(SISTEMA_FILE) || {};
if (typeof impostazioniSistema !== 'object' || Array.isArray(impostazioniSistema) || !impostazioniSistema) impostazioniSistema = {};
function salvaImpostazioniSistema() { persistiCritico(SISTEMA_FILE, () => persist.salvaJsonAtomico(SISTEMA_FILE, impostazioniSistema)); }

/* OCR V6crediti: Tesseract.js locale e' attivo di default senza chiave;
 * Mistral resta un fallback facoltativo, con chiave salvata in console o
 * MISTRAL_API_KEY. V6_CREDITI_OCR=off disattiva tutto, V6_OCR_LOCAL=off
 * disattiva solo il provider locale. */
function chiaveOcr() {
  const base = verificaDoc.sceglieFonte(impostazioniSistema.ocrChiave, process.env.MISTRAL_API_KEY, process.env.V6_CREDITI_OCR === 'off');
  const off = base.off;
  return Object.assign(base, {
    localeAttiva: !off && process.env.V6_OCR_LOCAL !== 'off',
    lingua: String(process.env.V6_OCR_LANG || verificaDoc.LINGUA_DEFAULT).trim() || verificaDoc.LINGUA_DEFAULT,
    paginePdfMax: Number(process.env.V6_OCR_PDF_PAGES_MAX) || verificaDoc.PDF_PAGINE_MAX_DEFAULT
  });
}
function clientOcrConfigurato() {
  const c = chiaveOcr();
  return verificaDoc.creaClientOcrChain({
    apiKey: c.chiave,
    endpoint: process.env.V6_OCR_ENDPOINT,
    modello: process.env.V6_OCR_MODEL,
    locale: c.localeAttiva ? { lingua: c.lingua, pagineMax: c.paginePdfMax } : false
  });
}
function clientOcrLocale() {
  const c = chiaveOcr();
  if (c.off || !c.localeAttiva) return null;
  return verificaDoc.creaClientTesseractOcr({ lingua: c.lingua, pagineMax: c.paginePdfMax });
}
function sistemaOcrStato() {
  const c = chiaveOcr();
  const locale = c.localeAttiva;
  return {
    attiva: locale || !!c.chiave,
    fonte: c.fonte,
    mistralFonte: c.fonte,
    off: c.off,
    provider: locale ? 'tesseract' : c.chiave ? 'mistral' : null,
    fallback: locale && c.chiave ? 'mistral' : null,
    locale: {attiva: locale, lingua: locale ? c.lingua : null},
    pagine: Number(impostazioniSistema.ocrPagine) || 0,
    modello: process.env.V6_OCR_MODEL || verificaDoc.MODELLO_DEFAULT
  };
}

function sistemaNotificaEmail() {
  const e = String(impostazioniSistema.emailNotifiche || '').trim().toLowerCase();
  return e || INVITE_NOTIFY_EMAIL || '';
}
function sistemaCopiaV6() { return impostazioniSistema.copiaV6 !== false; }
function sistemaPrezzi() {
  const base = JSON.parse(JSON.stringify(invite.REVISIONE_PREZZI));
  const o = impostazioniSistema.prezziRevisione || {};
  for (const pk of Object.keys(base)) {
    if (o[pk] && typeof o[pk] === 'object') {
      for (const r of Object.keys(base[pk])) {
        const v = Number(o[pk][r]);
        if (Number.isFinite(v) && v >= 0) base[pk][r] = v;
      }
    }
  }
  return base;
}

/* V6 Chat (chat agenti): homeserver, bot per il registro dei ruoli e shared
 * secret per creare gli account esterni delle controparti. */
const CHAT_HOMESERVER = process.env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com';
const V6CHAT_REGISTRATION_SECRET = process.env.V6CHAT_REGISTRATION_SECRET;
const chatCreaLimiter = sendMod.createSendLimiter();
const chatResetLimiter = sendMod.createSendLimiter();
const debriefLimiter = sendMod.createSendLimiter();
let ultimaSweepCall = 0;

async function handleChatUtente(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const dettaglio = await chatMod.dettaglioUtente(process.env, chk.utente);
  const ruolo = dettaglio.ruolo;
  const out = {
    ok: true,
    utente: chk.utente,
    ruolo,
    reparto: dettaglio.reparto || '',
    azienda: dettaglio.azienda || '',
    puoCreareTavolo: chatMod.puoCreareTavolo(ruolo),
    puoCreareEsterni: chatMod.puoCreareEsterni(ruolo),
    puoGestireRuoli: chatMod.puoGestireRuoli(ruolo)
  };
  /* L'identita' del bot serve all'app per invitarlo in ogni nuova chat: e'
   * lui che legge i transcript e scrive i debrief. */
  const bot = await chatMod.utenteBot(process.env);
  if (bot) out.bot = bot;
  /* La rubrica aziendale (chi esiste e con che ruolo) serve a tutti gli
   * utenti dell'app, non solo a chi compone i tavoli: e' l'elenco dei
   * colleghi con cui si puo' aprire una chat diretta. */
  {
    const registro = await chatMod.leggiRegistro(process.env);
    /* Fondazione (env, localpart) e registro (mxid completo) sono le due fonti
     * della rubrica: fusioneContatti unisce i pezzi riconoscendo la stessa
     * persona dal localpart, cosi' niente doppioni tipo due Denis. */
    out.contatti = chatMod
      .fusioneContatti(chatMod.listaFondazione(process.env), registro)
      /* L'amministratore di reparto vede la rubrica del proprio reparto; gli
       * altri utenti e il superadmin vedono tutta l'azienda. */
      .filter((c) => {
      if (ruolo === 'admin') return !c.reparto || c.reparto === out.reparto || c.ruolo === 'superadmin';
      return true;
    });
  }
  /* Statistiche organizzazione: superadmin vede tutti i reparti, l'amministratore
   * il proprio (i suoi chief e i loro tavoli con quante chat contengono). */
  if (out.puoGestireRuoli) {
    out.organizzazione = await chatMod.statisticheOrganizzazione(
      process.env,
      ruolo === 'superadmin' ? null : out.reparto
    );
  }
  /* Al primo accesso il bot prepara il tavolo-guida "Benvenuto in V6 Chat"
   * con la chat che spiega come funziona: idempotente, non blocca mai il login. */
  try {
    await chatMod.benvenutoNuovoUtente(process.env, chk.utente);
  } catch (_) {
    /* il benvenuto e' un extra: non deve rompere l'accesso */
  }
  /* Bacheca "Comunicazioni": stanza dove scrivono solo amministrazione e
   * chief; tutti gli altri la leggono. L'app la mostra fissa nel menu. */
  try {
    const comunicazioni = await chatMod.preparaComunicazioni(process.env, chk.utente, ruolo);
    if (comunicazioni) out.comunicazioni = comunicazioni;
  } catch (_) {
    /* la bacheca e' un extra: non deve rompere l'accesso */
  }
  /* Sicurezza: login da dispositivo nuovo -> voce nell'audit e, se conosciamo
   * l'email dell'utente, avviso di posta. Mai bloccante. */
  try {
    const dispositivo = await chatMod.auditNuovoDispositivo(process.env, chk.utente, chk.dispositivo);
    if (dispositivo && dispositivo.nuovo) {
      console.log('Sicurezza: nuovo dispositivo ' + chk.dispositivo + ' per ' + chk.utente);
      if (dispositivo.email && SMTP_READY) {
        sendEmail({
          from: SMTP_FROM,
          to: dispositivo.email,
          subject: 'Nuovo accesso a V6 Chat',
          text: 'Ciao ' + chatMod.nomePersonaDaMxid(chk.utente) + ',\n\nabbiamo notato un accesso a V6 Chat da un dispositivo nuovo (' + chk.dispositivo + ').\nSe eri tu, non serve fare nulla. Altrimenti cambia subito la password e scrivi all\'amministrazione.\n\nV6 Chat'
        }).catch(() => null);
      }
    }
  } catch (_) {
    /* la sicurezza non deve bloccare il login */
  }
  /* Configurazione AI per reparto (solo superadmin): senza mai restituire le
   * chiavi — per cambiarle si riscrivono. */
  if (ruolo === 'superadmin') {
    out.aiBase = (debriefMod.configAi(process.env) || {}).nome || null;
    const configurazioni = await debriefMod.leggiConfigAi(process.env);
    if (configurazioni) {
      out.ai = [...configurazioni.entries()].map(([reparto, c]) => ({
        reparto: reparto === 'default' ? '' : reparto,
        provider: c.provider,
        model: c.model || '',
        conChiave: !!c.key
      }));
    }
  }
  return sendJson(res, 200, out);
}

/* Assegnazione ruolo dall'app (niente piu' env per i ruoli): superadmin tutto,
 * amministratore di reparto solo chief/agente/esterno del proprio reparto. */
async function handleChatRuolo(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const target = chatMod.normalizzaUtente(payload && payload.utente);
  const nuovoRuolo = String((payload && payload.ruolo) || '').trim();
  const nuovoReparto = String((payload && payload.reparto) || '').trim();
  if (!target || !chatMod.ruoloValido(nuovoRuolo)) {
    return sendJson(res, 400, { ok: false, error: 'Utente o ruolo non validi' });
  }
  const richiedente = await chatMod.dettaglioUtente(process.env, chk.utente);
  if (!chatMod.puoGestireRuoli(richiedente.ruolo)) {
    return sendJson(res, 403, { ok: false, error: 'Solo amministrazione e super amministratore assegnano i ruoli' });
  }
  const targetDettaglio = await chatMod.dettaglioUtente(process.env, target);
  /* Azienda di appartenenza: se non arriva nella richiesta resta quella che
   * il target ha gia' (cambiare ruolo non deve cancellarla); '' la rimuove. */
  const aziendaPrecedente = targetDettaglio.azienda || '';
  const nuovaAzienda = payload && payload.azienda !== undefined
    ? chatMod.normalizzaAzienda(payload.azienda)
    : aziendaPrecedente;
  if (target === chk.utente && nuovoRuolo !== richiedente.ruolo) {
    return sendJson(res, 400, { ok: false, error: 'Non puoi modificare il tuo stesso ruolo' });
  }
  if (!chatMod.puoAssegnare(richiedente.ruolo, richiedente.reparto, nuovoRuolo, nuovoReparto, targetDettaglio.fondazione)) {
    return sendJson(res, 403, { ok: false, error: 'Non puoi assegnare questo ruolo in questo reparto' });
  }
  const scritto = await chatMod.scriviRuoloRegistro(process.env, target, nuovoRuolo, nuovoReparto, chk.utente, undefined, nuovaAzienda);
  if (!scritto.ok) {
    return sendJson(res, 502, { ok: false, error: 'Scrittura del registro non riuscita: ' + scritto.motivo });
  }
  console.log(`Ruolo assegnato: ${target} -> ${nuovoRuolo} (${nuovoReparto || 'nessun reparto'}, azienda: ${nuovaAzienda || '-'}) da ${chk.utente}`);
  /* Muovere l'azienda e' muovere il potere di firma: resta nella traccia
   * audit dell'azienda, non solo nel log del server. */
  if (chatMod.normalizzaAzienda(aziendaPrecedente) !== nuovaAzienda) {
    chatMod.scriviAudit(process.env, 'aziendafirma', target, 'Azienda del potere di firma: "' + (aziendaPrecedente || '-') + '" -> "' + (nuovaAzienda || '-') + '" (da ' + chk.utente + ')').catch(() => null);
  }
  return sendJson(res, 200, { ok: true, utente: target, ruolo: nuovoRuolo, reparto: nuovoReparto, azienda: nuovaAzienda });
}

/* Debrief di chat: il bot legge il transcript e prepara il riassunto (o la
 * versione aggiornata). Costoso (chiamata AI) e potenzialmente abusabile:
 * rate limit per IP come l'invio email. */
async function handleChatDebrief(req, res) {
  const ip = clientIp(req);
  if (debriefLimiter.blocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppi debrief: riprova piu\' tardi.' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  debriefLimiter.record(ip);
  /* L'AI del debrief e' quella del reparto di chi la chiede (config del
   * superadmin nel registro; fallback: default e poi env). */
  const dettaglioDebrief = await chatMod.dettaglioUtente(process.env, chk.utente);
  const esito = await debriefMod.creaDebrief(process.env, CHAT_HOMESERVER, payload.token, payload && payload.roomId, dettaglioDebrief.reparto, chk.utente);
  if (!esito.ok) {
    const status = esito.motivo === 'ai_non_configurata' ? 503 : esito.motivo === 'fuori_dalla_chat' ? 403 : 502;
    return sendJson(res, status, { ok: false, motivo: esito.motivo, error: 'Debrief non riuscito: ' + esito.motivo });
  }
  console.log('Debrief: ' + (payload.roomId || '?') + ' v' + esito.versione + ' da ' + chk.utente);
  return sendJson(res, 200, esito);
}

/* Riassunto AI "cosa mi sono perso": il bot rilegge la chat e posta in chat
 * il punto della situazione (usa l'AI di default configurata nel registro). */
async function handleChatRiassunto(req, res) {
  const ip = clientIp(req);
  if (debriefLimiter.blocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppe richieste: riprova piu\' tardi.' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  debriefLimiter.record(ip);
  const esito = await debriefMod.riassuntoChat(process.env, CHAT_HOMESERVER, payload.token, payload && payload.roomId, chk.utente);
  if (!esito.ok) {
    const motivi = { fuori_dalla_chat: 403, pochi_messaggi: 400, ai_offline: 503 };
    return sendJson(res, motivi[esito.motivo] || 502, { ok: false, motivo: esito.motivo, error: 'Riassunto non riuscito: ' + esito.motivo });
  }
  return sendJson(res, 200, esito);
}

/* Menu guida: al tocco su un pulsante della chat di benvenuto il bot
 * risponde all'istante con la spiegazione dell'argomento. */
async function handleChatAiuto(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const esito = await chatMod.rispondiAiuto(process.env, payload && payload.roomId, payload && payload.argomento, chk.utente);
  if (!esito.ok) {
    const motivi = { argomento: 400, troppo_forte: 429, fuori_dalla_chat: 403, bot: 503, invio: 502 };
    return sendJson(res, motivi[esito.motivo] || 502, { ok: false, motivo: esito.motivo, error: 'Il bot non ha risposto: ' + esito.motivo });
  }
  return sendJson(res, 200, esito);
}

/* Pagina minima mostrata nel popup OAuth di Google: l'utente la vede solo
 * per capire che puo' chiudere la finestra. */
function sendGooglePagina(res, ok, messaggio) {
  const body = '<!doctype html><html lang="it"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>V6 Chat \u2014 Calendario Google</title></head>'
    + '<body style="font-family:sans-serif;text-align:center;padding-top:60px;background:#1e1b2e;color:#fff">'
    + '<div style="font-size:44px">' + (ok ? '\u2705' : '\u26D4') + '</div>'
    + '<p style="font-size:18px">' + messaggio + '</p>'
    + '<p style="color:#9b8fc0">Puoi chiudere questa finestra e tornare in V6 Chat.</p>'
    + '</body></html>';
  res.writeHead(ok ? 200 : 400, Object.assign({
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  }, securityHeaders('text/html')));
  res.end(body);
}

/* Calendario Google (G1): il collegamento parte da Impostazioni, la
 * conferma arriva qui come callback OAuth. */
async function handleGoogleStart(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const url = await chatMod.collegaGoogle(process.env, payload.token, chk.utente);
  if (!url) {
    return sendJson(res, 503, { ok: false, error: 'Collegamento Google non configurato sul server (servono GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET)' });
  }
  return sendJson(res, 200, { ok: true, url });
}

/* Callback OAuth: Google chiama questa GET con ?code=&state=. Risponde
 * con una pagina HTML semplice (nessun token tocca il browser). */
async function handleGoogleCallback(req, res) {
  try {
    const query = new URL(req.url, 'http://x').searchParams;
    const esito = await chatMod.googleCompletaCollegamento(process.env, query.get('state'), query.get('code'));
    if (!esito.ok) {
      const motivi = { stato: 'Collegamento scaduto o non valido: ricomincia da Impostazioni.', token: 'Google non ha accettato il collegamento: riprova.' };
      return sendGooglePagina(res, false, motivi[esito.motivo] || 'Collegamento non riuscito, riprova.');
    }
    return sendGooglePagina(res, true, 'Calendario collegato' + (esito.email ? ': ' + esito.email : '') + '.');
  } catch (err) {
    return sendGooglePagina(res, false, 'Errore inatteso: ' + (err && err.message ? err.message : 'riprova'));
  }
}

async function handleGoogleStato(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  return sendJson(res, 200, { ok: true, ...(await chatMod.statoGoogle(process.env, chk.utente)) });
}

async function handleGoogleScollega(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  await chatMod.scollegaGoogle(process.env, chk.utente);
  return sendJson(res, 200, { ok: true });
}

/* Il bot annuncia in chat l'avvio e la fine di una call: la fine e' uno dei
 * gate del debrief. */
async function handleChatCall(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const azione = payload.azione === 'terminata' ? 'terminata' : payload.azione === 'programmata' ? 'programmata' : 'avviata';
  if (azione === 'programmata') {
    const esito = await debriefMod.salvaCall(process.env, CHAT_HOMESERVER, payload.token, payload.roomId, {
      titolo: payload.titolo,
      inizio: payload.inizio,
      fine: payload.fine,
      partecipanti: payload.partecipanti,
      note: payload.note
    }, chk.utente);
    if (!esito.ok) {
      const status = esito.motivo === 'fuori_dalla_chat' ? 403 : esito.motivo === 'orario' || esito.motivo === 'titolo' ? 400 : 502;
      return sendJson(res, status, { ok: false, motivo: esito.motivo, error: 'Programmazione non riuscita: ' + esito.motivo });
    }
    return sendJson(res, 200, esito);
  }
  const link = String(payload.link || '').slice(0, 300);
  const esito = await debriefMod.registraCall(process.env, CHAT_HOMESERVER, payload.token, payload.roomId, azione, link, chk.utente);
  if (!esito.ok) {
    const status = esito.motivo === 'fuori_dalla_chat' ? 403 : 502;
    return sendJson(res, status, { ok: false, motivo: esito.motivo, error: 'Segnalazione call non riuscita: ' + esito.motivo });
  }
  return sendJson(res, 200, esito);
}

/* Configurazione AI per reparto (solo superadmin, dall'app): provider groq
 * o mistral, chiave (vuota = usa quella di env del provider), modello. */
async function handleChatAi(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const dettaglio = await chatMod.dettaglioUtente(process.env, chk.utente);
  if (dettaglio.ruolo !== 'superadmin') {
    return sendJson(res, 403, { ok: false, error: 'Solo il super amministratore configura l\'AI dei reparti' });
  }
  const provider = String(payload.provider || '').trim();
  if (provider && provider !== 'groq' && provider !== 'mistral') {
    return sendJson(res, 400, { ok: false, error: 'Provider non valido: groq o mistral' });
  }
  const esito = await debriefMod.salvaAiReparto(
    process.env,
    CHAT_HOMESERVER,
    payload.reparto,
    provider,
    provider ? payload.key : '',
    payload.model,
    chk.utente
  );
  if (!esito.ok) {
    return sendJson(res, 502, { ok: false, motivo: esito.motivo, error: 'Salvataggio AI non riuscito: ' + esito.motivo });
  }
  console.log('AI reparto: ' + (payload.reparto || 'default') + ' -> ' + (provider || 'rimossa') + ' da ' + chk.utente);
  return sendJson(res, 200, { ok: true });
}

/* Calendario V6: le call programmate del registro che riguardano l'utente,
 * con il loro ID. Il superadmin vede tutte. */
async function handleChatCalendario(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const dettaglio = await chatMod.dettaglioUtente(process.env, chk.utente);
  const esito = await debriefMod.calendario(process.env, CHAT_HOMESERVER, chk.utente, dettaglio.ruolo === 'superadmin');
  if (!esito.ok) {
    return sendJson(res, 502, { ok: false, motivo: esito.motivo, error: 'Calendario non disponibile: ' + esito.motivo });
  }
  return sendJson(res, 200, esito);
}

/* Debrief compilabile in PDF (senza AI): intestazione precompilata con chat,
 * call e partecipanti; campi AcroForm vuoti da compilare. */
async function handleDebriefPdf(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const esito = await debriefMod.pdfDebrief(process.env, CHAT_HOMESERVER, payload.token, payload && payload.roomId, chk.utente);
  if (!esito.ok) {
    const status = esito.motivo === 'fuori_dalla_chat' ? 403 : esito.motivo === 'pdf_lib' ? 503 : 502;
    return sendJson(res, status, { ok: false, motivo: esito.motivo, error: 'PDF non riuscito: ' + esito.motivo });
  }
  chatMod.scriviAudit(process.env, 'export', chk.utente, 'PDF debrief della chat ' + (payload && payload.roomId)).catch(() => null);
  const nome = 'debrief-' + new Date().toISOString().slice(0, 10) + '.pdf';
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': esito.bytes.length,
    'Content-Disposition': 'attachment; filename="' + nome + '"',
    'Cache-Control': 'no-store'
  });
  return res.end(esito.bytes);
}

/* Password dimenticata: reset self-service gated dal TOTP dell'amministrazione
 * (lo stesso codice dell'area protetta, fornito fuori canale, es. a voce).
 * Le sessioni attive dell'account vengono disconnesse. */
async function handleChatPasswordDimenticata(req, res) {
  if (!totpVerifier) {
    return sendJson(res, 503, { ok: false, error: 'Reset non disponibile: TOTP non configurato sul server' });
  }
  const ip = clientIp(req);
  if (chatResetLimiter.blocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppe richieste, riprova piu\u2019 tardi' });
  }
  chatResetLimiter.record(ip);
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const v = totpVerifier.verify(payload && payload.totp);
  if (!v.ok) {
    return sendJson(res, 401, { ok: false, error: 'Codice amministrazione non valido o scaduto' });
  }
  const esito = await chatMod.resetPasswordMatrix(process.env, CHAT_HOMESERVER, payload && payload.utente, payload && payload.password);
  if (!esito.ok) {
    const status = esito.motivo === 'nome-non-valido' || esito.motivo === 'password-corta' ? 400 : esito.motivo === 'bot_non_configurato' ? 503 : 502;
    return sendJson(res, status, { ok: false, motivo: esito.motivo, error: 'Reset non riuscito: ' + esito.motivo });
  }
  console.log('Password dimenticata: reset eseguito per ' + esito.utente + ' (IP ' + ip + ')');
  return sendJson(res, 200, { ok: true });
}

async function handleChatUtenteCrea(req, res) {
  const ip = clientIp(req);
  if (chatCreaLimiter.blocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppe richieste, riprova piu\u2019 tardi' });
  }
  chatCreaLimiter.record(ip);
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  if (!V6CHAT_REGISTRATION_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Creazione account esterni non configurata sul server' });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const dettaglio = await chatMod.dettaglioUtente(process.env, chk.utente);
  const ruolo = dettaglio.ruolo;
  if (!chatMod.puoCreareEsterni(ruolo)) {
    return sendJson(res, 403, { ok: false, error: 'Solo amministrazione e chief agent possono creare account esterni' });
  }
  const nome = String((payload && payload.nome) || '').trim();
  const password = String((payload && payload.password) || '');
  if (!chatMod.nomeUtenteValido(nome)) {
    return sendJson(res, 400, { ok: false, error: 'Nome utente non valido (2-40 caratteri: a-z, 0-9, punto, trattino, underscore)' });
  }
  if (password.length < 8) {
    return sendJson(res, 400, { ok: false, error: 'Password troppo corta: almeno 8 caratteri' });
  }
  const creato = await chatMod.creaUtenteMatrix(CHAT_HOMESERVER, V6CHAT_REGISTRATION_SECRET, nome, password, false);
  if (!creato.ok) {
    console.error(`Creazione account esterno fallita (${nome}): ${creato.motivo}`);
    return sendJson(res, 502, { ok: false, error: 'Creazione account non riuscita sul server chat: ' + creato.motivo });
  }
  console.log(`Account esterno creato ${creato.utente} da ${chk.utente} (${ruolo})`);
  /* La controparte entra nel registro come 'esterno' nel reparto di chi la
   * crea: l'app le mostrera' solo il tavolo bianco e la sua chat. L'azienda
   * e' quella di chi la crea: un esterno appartiene alla trattativa. */
  await chatMod.scriviRuoloRegistro(process.env, creato.utente, 'esterno', dettaglio.reparto || '', chk.utente, undefined, dettaglio.azienda || '').catch(() => null);
  return sendJson(res, 200, { ok: true, utente: creato.utente });
}

/* Creazione di un utente interno (agente, chief, amministrazione) dal pannello
 * Organizzazione: account su Synapse, ruolo scritto nel registro e, se c'e'
 * l'email, credenziali inviate subito al nuovo utente. La password se non
 * indicata la genera il server: torna nel corpo della risposta (e nell'email).
 * Gli 'esterno' hanno il loro flusso dedicato (tavolo bianco + QR). */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function handleChatAgenteCrea(req, res) {
  const ip = clientIp(req);
  if (chatCreaLimiter.blocked(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Troppe richieste, riprova piu\u2019 tardi' });
  }
  chatCreaLimiter.record(ip);
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  if (!V6CHAT_REGISTRATION_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'Creazione utenti non configurata sul server' });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const dettaglio = await chatMod.dettaglioUtente(process.env, chk.utente);
  if (!chatMod.puoGestireRuoli(dettaglio.ruolo)) {
    return sendJson(res, 403, { ok: false, error: 'Solo amministrazione e super amministratore possono creare utenti' });
  }
  const nome = String((payload && payload.nome) || '').trim();
  const email = String((payload && payload.email) || '').trim();
  const ruolo = chatMod.ruoloValido(payload && payload.ruolo) ? String(payload.ruolo) : 'agente';
  const reparto = String((payload && payload.reparto) || '').trim();
  /* Azienda di appartenenza: default quella di chi crea, altrimenti quella
   * indicata (normalizzata, come la scrive il registro). */
  const azienda = payload && payload.azienda !== undefined
    ? chatMod.normalizzaAzienda(payload.azienda)
    : (dettaglio.azienda || '');
  const password = String((payload && payload.password) || '') || crypto.randomBytes(12).toString('base64url').slice(0, 14);
  if (!chatMod.nomeUtenteValido(nome)) {
    return sendJson(res, 400, { ok: false, error: 'Nome utente non valido (2-40 caratteri: a-z, 0-9, punto, trattino, underscore)' });
  }
  if (ruolo === 'esterno' || ruolo === 'superadmin') {
    return sendJson(res, 400, { ok: false, error: 'Da qui si creano solo agente, chief agent o amministrazione' });
  }
  if (email && !EMAIL_RE.test(email)) {
    return sendJson(res, 400, { ok: false, error: 'Indirizzo email non valido' });
  }
  if (password.length < 8) {
    return sendJson(res, 400, { ok: false, error: 'Password troppo corta: almeno 8 caratteri' });
  }
  if (!chatMod.puoAssegnare(dettaglio.ruolo, dettaglio.reparto, ruolo, reparto, false)) {
    return sendJson(res, 403, { ok: false, error: 'Non puoi creare un utente con questo ruolo o in questo reparto' });
  }
  const creato = await chatMod.creaUtenteMatrix(CHAT_HOMESERVER, V6CHAT_REGISTRATION_SECRET, nome, password, false);
  if (!creato.ok) {
    console.error(`Creazione utente interno fallita (${nome}): ${creato.motivo}`);
    return sendJson(res, 502, { ok: false, error: 'Creazione account non riuscita sul server chat: ' + creato.motivo });
  }
  const registro = await chatMod.scriviRuoloRegistro(process.env, creato.utente, ruolo, reparto, chk.utente, email, azienda).catch(() => null);
  let emailInviata = false;
  if (email && EMAIL_READY) {
    const appUrl = process.env.V6CHAT_APP_URL || 'https://www.v6impresa.it/chat';
    try {
      await sendEmail({
        from: SMTP_FROM,
        to: email,
        subject: 'Il tuo accesso a V6 Chat',
        text: [
          'Ciao!',
          `Ti hanno creato un account V6 Chat (${ruolo === 'chief' ? 'Chief agent' : ruolo === 'admin' ? 'Amministrazione' : 'Agente'}).`,
          '',
          `Indirizzo: ${appUrl}`,
          `Utente: ${creato.utente.replace(/^@/, '').split(':')[0]}`,
          `Password: ${password}`,
          '',
          'Ti consigliamo di cambiare la password al primo accesso (Menu > Account).',
        ].join('\n'),
        html: [
          '<p>Ciao!</p>',
          `<p>Ti hanno creato un account <strong>V6 Chat</strong> (${ruolo === 'chief' ? 'Chief agent' : ruolo === 'admin' ? 'Amministrazione' : 'Agente'}).</p>`,
          `<p><a href="${appUrl}">Apri V6 Chat</a></p>`,
          `<p style="font-family:monospace">Utente: ${creato.utente.replace(/^@/, '').split(':')[0]}<br>Password: ${password}</p>`,
          '<p>Ti consigliamo di cambiare la password al primo accesso.</p>',
        ].join(''),
      });
      emailInviata = true;
    } catch (err) {
      console.error(`Email credenziali a ${email} non inviata: ${err.message}`);
    }
  }
  console.log(`Utente interno creato ${creato.utente} (${ruolo}, reparto: ${reparto || '-'}, azienda: ${azienda || '-'}) da ${chk.utente}`);
  return sendJson(res, 200, { ok: true, utente: creato.utente, password, emailInviata, registro: registro ? registro.ok : false });
}

/* Messaggio programmato in chat: il bot lo invia quando arriva l'ora
 * (sweeper su /api/health, precisione a minuti). */
async function handleChatMessaggioProgrammato(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const esito = await debriefMod.salvaMessaggioProgrammato(
    process.env,
    CHAT_HOMESERVER,
    payload.token,
    payload && payload.roomId,
    payload && payload.testo,
    payload && payload.inviaAlle,
    chk.utente
  );
  if (!esito.ok) {
    const status = esito.motivo === 'fuori_dalla_chat' ? 403 : esito.motivo === 'orario' || esito.motivo === 'testo' || esito.motivo === 'stanza' ? 400 : 502;
    return sendJson(res, status, { ok: false, motivo: esito.motivo, error: 'Programmazione non riuscita: ' + esito.motivo });
  }
  return sendJson(res, 200, esito);
}

/* Registro modifiche (audit log): superadmin vede ruoli + config AI, gli
 * amministratori i cambi di ruolo. */
async function handleChatAudit(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const dettaglio = await chatMod.dettaglioUtente(process.env, chk.utente);
  if (!chatMod.puoGestireRuoli(dettaglio.ruolo)) {
    return sendJson(res, 403, { ok: false, error: 'Solo amministrazione e super amministratore vedono il registro modifiche' });
  }
  const esito = await debriefMod.auditLog(process.env, CHAT_HOMESERVER, dettaglio.ruolo === 'superadmin');
  if (!esito.ok) {
    return sendJson(res, 502, { ok: false, motivo: esito.motivo, error: 'Registro non disponibile: ' + esito.motivo });
  }
  return sendJson(res, 200, esito);
}

/* KPI aziendali della chat: classifiche per persona (debrief chiusi,
 * messaggi, tavoli creati). Superadmin tutta l'azienda, amministratore
 * di reparto solo il proprio. */
async function handleChatKpi(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const dettaglio = await chatMod.dettaglioUtente(process.env, chk.utente);
  if (!chatMod.puoGestireRuoli(dettaglio.ruolo)) {
    return sendJson(res, 403, { ok: false, error: 'Solo amministrazione e super amministratore vedono i KPI' });
  }
  const kpi = await chatMod.kpiAziendali(process.env, dettaglio.ruolo === 'admin' ? dettaglio.reparto : null);
  if (!kpi) {
    return sendJson(res, 503, { ok: false, error: 'Bot V6 Chat non configurato sul servizio API' });
  }
  return sendJson(res, 200, { ok: true, kpi });
}

/* ── Notifiche a app chiusa (Web Push) ──────────────────────────────
 * La PWA chiede la chiave VAPID, si iscrive e registra qui l'abbonamento;
 * la gateway /_matrix/push/v1/notify riceve i tocchi di Synapse. */

async function handlePushChiave(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const stato = pushMod.statoPush(process.env);
  return sendJson(res, 200, { ok: true, ...stato });
}

async function handlePushRegistra(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  if (!payload || !payload.token) return sendJson(res, 400, { ok: false, error: 'Token mancante' });
  if (!payload.sottoscrizione) return sendJson(res, 400, { ok: false, error: 'Abbonamento push mancante' });
  const esito = await pushMod.registraPush(process.env, payload.token, payload.sottoscrizione, payload.dispositivo);
  if (!esito.ok) {
    const codici = { token: 401, dipendenza: 503, vapid: 503, sottoscrizione: 400, salvataggio: 502, pusher: 502 };
    const motivi = { vapid: 'Chiavi VAPID non configurate sul servizio API', dipendenza: 'Modulo web-push non disponibile', sottoscrizione: 'Abbonamento push non valido', salvataggio: 'Salvataggio abbonamento non riuscito', pusher: 'Registrazione pusher non riuscita' };
    const codice = codici[esito.motivo] || 502;
    return sendJson(res, codice, { ok: false, error: motivi[esito.motivo] || 'Registrazione push non riuscita', motivo: esito.motivo });
  }
  return sendJson(res, 200, esito);
}

async function handlePushDisattiva(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  if (!payload || !payload.token) return sendJson(res, 400, { ok: false, error: 'Token mancante' });
  const esito = await pushMod.disattivaPush(process.env, payload.token);
  if (!esito.ok) return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida' });
  return sendJson(res, 200, esito);
}

/* Gateway Matrix: Synapse ci chiama qui a ogni messaggio notificabile.
 * Risposta sempre 200 {rejected: []}, come vuole la spec. */
async function handlePushNotify(req, res) {
  let corpo;
  try {
    corpo = await readJsonBody(req);
  } catch (_) {
    return sendJson(res, 200, { rejected: [] });
  }
  const esito = await pushMod.gestisciNotify(process.env, corpo);
  return sendJson(res, 200, esito);
}

/* Dal debrief a V6 Sign: genera il PDF dell'ultimo debrief e apre un invito
 * di firma (stesso meccanismo degli inviti email, senza email): ritorna il
 * link pronto da condividere in chat. */
async function handleDebriefFirma(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'V6 Sign non e\u2019 configurato sul server' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  /* Gate di fatturazione: l'agente firma per un'azienda con V6 Sign attivo,
   * grant abilitato e quota residua. Fail-closed (e' fatturazione). */
  const gate = await gateFirmaChat.autorizza(chk.utente);
  if (!gate.ok) {
    return rispostaGateFirma(res, gate);
  }
  const pdf = await debriefMod.pdfDebriefCertificato(process.env, CHAT_HOMESERVER, payload.token, payload && payload.roomId, chk.utente);
  if (!pdf.ok) {
    const status = pdf.motivo === 'fuori_dalla_chat' ? 403 : pdf.motivo === 'senza_debrief' ? 400 : pdf.motivo === 'pdf_lib' || pdf.motivo === 'modello' ? 503 : 502;
    return sendJson(res, status, { ok: false, motivo: pdf.motivo, error: 'PDF del debrief non riuscito: ' + pdf.motivo });
  }
  const sha = crypto.createHash('sha256').update(pdf.bytes).digest('hex');
  /* Firma ordinata: agente (redatto) -> chief (approvato) -> controparte
   * esterna (accettato, solo tavolo bianco). Un invito per firmatario, tutti
   * sullo stesso documento; l'assemblaggio finale parte quando hanno firmato
   * tutti (l'infrastruttura invito lo supporta gia' con seq/signers). */
  const firmatari = Array.isArray(pdf.firmatari) && pdf.firmatari.length ? pdf.firmatari : [{ utente: chk.utente, etichetta: 'redatto' }];
  const mintati = firmatari.map((f, i) =>
    invite.mintInviteToken({
      secret: APP_TOKEN_SECRET,
      doc: sha,
      name: pdf.nome || 'debrief.pdf',
      to: f.utente,
      fields: ['firma'],
      days: 5,
      seq: i + 1,
      signers: firmatari.length,
      chat: { room: payload.roomId, mxid: f.utente, azienda: gate.azienda }
    })
  );
  for (const m of mintati) {
    inviteStore.save(m.jti, pdf.bytes, m.exp);
    persist.salvaBufferAtomicoCifrato(inviteFileName(m.jti), pdf.bytes);
  }
  signedStore.putBase(sha, pdf.bytes, mintati[0].exp, { name: pdf.nome || 'debrief.pdf', totale: firmatari.length });
  salvaDocFirmato(sha);
  /* La firma aperta da chat consuma la quota azienda (stessa finestra
   * mobile di dashboard e chiavi API): una envelope sintetica per documento. */
  try {
    gateFirmaChat.registraUso({
      mailAzienda: gate.mailAzienda,
      nome: pdf.nome || 'debrief.pdf',
      docSha256: sha,
      giorni: 5,
      signers: firmatari.map((f) => f.utente)
    });
  } catch (_) { /* il conteggio non blocca mai la firma in corso */ }
  /* Il bot annuncia in chat la catena dei link, in ordine: chi deve firmare
   * dopo lo sa e il chief vede il documento senza dipendere dall'app. */
  try {
    const elenco = mintati.map((m, i) => (i + 1) + ') ' + debriefMod.nomeDaUtente(firmatari[i].utente) + ': ' + invite.inviteLink(m.token));
    await debriefMod.inviaMessaggioBot(process.env, CHAT_HOMESERVER, payload && payload.roomId, {
      msgtype: 'm.text',
      body: '\ud83d\udcc4 Debrief pronto per la firma su V6 Sign (in ordine):\n' + elenco.join('\n')
    });
  } catch (_) { /* fail-open: i link restano nella risposta */ }
  const mia = firmatari.findIndex((f) => f.utente === chk.utente);
  const pos = mia >= 0 ? mia : 0;
  console.log('Debrief -> V6 Sign: ' + (pdf.nome || '?') + ' da ' + chk.utente + ' (' + firmatari.length + ' firme, tavolo bianco: ' + (pdf.tavoloBianco ? 'si' : 'no') + ')');
  return sendJson(res, 200, {
    ok: true,
    link: invite.inviteLink(mintati[pos].token),
    scadenza: mintati[0].exp,
    firme: firmatari.map((f, i) => ({ nome: debriefMod.nomeDaUtente(f.utente), ruolo: f.etichetta, link: invite.inviteLink(mintati[i].token) }))
  });
}

/* Stato firma da chat per l'utente: la PWA legge da qui se mostrare i
 * pulsanti di firma (mai decisi lato client). 200 anche quando non
 * abilitato: e' uno stato, non un errore. */
async function handleChatFirmaStato(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'V6 Sign non e\u2019 configurato sul server' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const gate = await gateFirmaChat.autorizza(chk.utente);
  if (!gate.ok) {
    return sendJson(res, 200, { ok: true, abilitato: false, motivo: gate.motivo });
  }
  const quota = gate.quota
    ? { usate: gate.quota.usate, limite: gate.quota.limite, periodo: gate.quota.periodo }
    : null;
  return sendJson(res, 200, {
    ok: true,
    abilitato: true,
    azienda: gate.azienda,
    piano: gate.piano,
    quota
  });
}

/* L'azienda scritta nel registro chat corrisponde a una registrazione V6
 * Sign attiva? Token sessione chat richiesto; risposta solo vero/falso
 * col nome canonico: nessun elenco di aziende a chi non deve vederlo. */
async function handleChatFirmaAziendaVerifica(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'V6 Sign non e\u2019 configurato sul server' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const esito = aziendaVerifica.verifica(payload && payload.azienda);
  return sendJson(res, 200, Object.assign({ ok: true }, esito));
}

/* Firma di un allegato del tavolo con V6 Sign: stesso circuito del debrief
 * (gate, invito senza email, quota azienda), il PDF viene scaricato da
 * Synapse col token di chi chiede (nella room, quindi autorizzato). */
async function handleChatDocumentoFirma(req, res) {
  if (!APP_TOKEN_SECRET) {
    return sendJson(res, 503, { ok: false, error: 'V6 Sign non e\u2019 configurato sul server' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const roomId = payload && typeof payload.roomId === 'string' ? payload.roomId : '';
  if (!roomId || roomId[0] !== '!') {
    return sendJson(res, 400, { ok: false, error: 'Chat non valida' });
  }
  const gate = await gateFirmaChat.autorizza(chk.utente);
  if (!gate.ok) {
    return rispostaGateFirma(res, gate);
  }
  if (!(await debriefMod.verificaPartecipante(process.env, CHAT_HOMESERVER, payload.token, roomId))) {
    return sendJson(res, 403, { ok: false, motivo: 'fuori_dalla_chat', error: 'Non fai parte di questa chat' });
  }
  const media = await chatMod.scaricaMedia(process.env, payload.token, payload && payload.url, invite.PDF_MAX_BYTES);
  if (!media.ok) {
    const motivi = { url: 400, troppo_grande: 413 };
    return sendJson(res, motivi[media.motivo] || 502, { ok: false, motivo: media.motivo, error: 'Allegato non scaricabile: ' + media.motivo });
  }
  if (media.bytes.slice(0, 5).toString('latin1') !== '%PDF-') {
    return sendJson(res, 400, { ok: false, motivo: 'non_pdf', error: 'Solo i PDF vanno in firma' });
  }
  const sha = crypto.createHash('sha256').update(media.bytes).digest('hex');
  const nome = String((payload && payload.nome) || 'documento.pdf').slice(0, 120) || 'documento.pdf';
  const minted = invite.mintInviteToken({
    secret: APP_TOKEN_SECRET,
    doc: sha,
    name: nome,
    to: chk.utente,
    fields: ['firma'],
    days: 15,
    chat: { room: roomId, mxid: chk.utente, azienda: gate.azienda }
  });
  inviteStore.save(minted.jti, media.bytes, minted.exp);
  persist.salvaBufferAtomicoCifrato(inviteFileName(minted.jti), media.bytes);
  signedStore.putBase(sha, media.bytes, minted.exp, { name: nome, totale: 1 });
  salvaDocFirmato(sha);
  try {
    gateFirmaChat.registraUso({ mailAzienda: gate.mailAzienda, nome, docSha256: sha, giorni: 15, signers: [chk.utente] });
  } catch (_) { /* il conteggio non blocca mai la firma in corso */ }
  chatMod.scriviAudit(process.env, 'firmachatallegato', chk.utente, nome + ' (' + roomId + ') per ' + gate.azienda).catch(() => null);
  try {
    await debriefMod.inviaMessaggioBot(process.env, CHAT_HOMESERVER, roomId, {
      msgtype: 'm.text',
      body: '\ud83d\udcc4 ' + nome + ' pronto per la firma su V6 Sign: ' + invite.inviteLink(minted.token)
    });
  } catch (_) { /* fail-open: il link resta nella risposta */ }
  console.log('Allegato -> V6 Sign: ' + nome + ' da ' + chk.utente + ' (' + gate.azienda + ')');
  return sendJson(res, 200, { ok: true, link: invite.inviteLink(minted.token), scadenza: minted.exp });
}

/* Export della conversazione in PDF (transcript con debrief evidenziati). */
async function handleChatExport(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const esito = await debriefMod.pdfExport(process.env, CHAT_HOMESERVER, payload.token, payload && payload.roomId, chk.utente);
  if (!esito.ok) {
    const status = esito.motivo === 'fuori_dalla_chat' ? 403 : esito.motivo === 'pdf_lib' ? 503 : 502;
    return sendJson(res, status, { ok: false, motivo: esito.motivo, error: 'Export non riuscito: ' + esito.motivo });
  }
  /* S3: ogni export resta tracciato (chi, cosa, quando). */
  chatMod.scriviAudit(process.env, 'export', chk.utente, 'Export PDF della chat ' + (payload && payload.roomId)).catch(() => null);
  const nome = 'v6-chat-' + new Date().toISOString().slice(0, 10) + '.pdf';
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': esito.bytes.length,
    'Content-Disposition': 'attachment; filename="' + nome + '"',
    'Cache-Control': 'no-store'
  });
  return res.end(esito.bytes);
}

/* ─── Debrief guidato: il bot intervista per riunioni avvenute fuori da V6 Chat
 * (azioni: avvia, risposta, annulla, leggi, modifica). Il client guida il
 * flusso e posta ogni risposta in chat; alla fine il bot pubblica il debrief. */
async function handleDebriefGuidato(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const azione = String((payload && payload.azione) || 'avvia');
  const roomId = payload && payload.roomId;
  /* Auto-guarigione: il bot entra nella stanza se non c'e' (invito + admin
   * join). Serve per i tavoli e le chat create prima dell'auto-invito: senza
   * il bot dentro ne' le domande ne' le risposte viaggiano. */
  if (roomId && typeof roomId === 'string') {
    await chatMod.entraBotSeAssente(process.env, roomId).catch(() => null);
  }
  let esito;
  if (azione === 'avvia') {
    esito = await debriefMod.avviaGuidato(process.env, CHAT_HOMESERVER, payload.token, roomId, chk.utente);
  } else if (azione === 'risposta') {
    esito = await debriefMod.rispostaGuidato(process.env, CHAT_HOMESERVER, payload.token, roomId, chk.utente, payload.risposta);
  } else if (azione === 'annulla') {
    esito = await debriefMod.annullaGuidato(process.env, CHAT_HOMESERVER, payload.token, roomId, chk.utente);
  } else if (azione === 'leggi') {
    esito = await debriefMod.leggiModificabile(process.env, CHAT_HOMESERVER, payload.token, roomId, chk.utente);
  } else if (azione === 'modifica') {
    esito = await debriefMod.modificaDebrief(process.env, CHAT_HOMESERVER, payload.token, roomId, chk.utente, payload.risposte);
  } else {
    return sendJson(res, 400, { ok: false, error: 'Azione non valida' });
  }
  if (!esito.ok) {
    const motivi = { stanza: 400, fuori_dalla_chat: 403, nessuna: 404, completa: 409, risposta: 400, risposte: 400, nessun_debrief: 404, invio: 502, stato: 502 };
    return sendJson(res, motivi[esito.motivo] || 502, { ok: false, motivo: esito.motivo, error: 'Debrief guidato: ' + esito.motivo });
  }
  if (azione === 'modifica') {
    /* S3: la correzione del debrief resta tracciata. */
    chatMod.scriviAudit(process.env, 'debrief', chk.utente, 'Debrief corretto (versione ' + (esito.versione || '?') + ') in ' + roomId).catch(() => null);
  }
  return sendJson(res, 200, esito);
}

/* Email di riepilogo del debrief: anteprima (testo + agenti contattabili) e
 * invio con CC agenti/esterni e PDF allegato opzionale (chiesto PRIMA di
 * inviare). Rate limit per IP come l'invio email. */
const debriefEmailLimiter = sendMod.createSendLimiter();
async function handleDebriefEmail(req, res) {
  const ip = clientIp(req);
  if (debriefEmailLimiter.blocked(ip)) {
    return sendJson(res, 429, { ok: false, error: "Troppe richieste: riprova piu' tardi." });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  debriefEmailLimiter.record(ip);
  const azione = String((payload && payload.azione) || 'anteprima');
  if (azione === 'anteprima') {
    const esito = await debriefMod.anteprimaEmailDebrief(process.env, CHAT_HOMESERVER, payload.token, payload && payload.roomId, chk.utente);
    if (!esito.ok) {
      const motivi = { stanza: 400, fuori_dalla_chat: 403, nessun_debrief: 404 };
      return sendJson(res, motivi[esito.motivo] || 502, { ok: false, motivo: esito.motivo, error: 'Anteprima email: ' + esito.motivo });
    }
    return sendJson(res, 200, esito);
  }
  if (azione === 'invia') {
    const esito = await debriefMod.inviaEmailDebrief(
      process.env,
      CHAT_HOMESERVER,
      payload.token,
      payload && payload.roomId,
      chk.utente,
      { ccAgenti: payload.ccAgenti, ccEsterni: payload.ccEsterni, allega: !!payload.allega },
      sendEmail,
      SMTP_FROM
    );
    if (!esito.ok) {
      const motivi = { stanza: 400, fuori_dalla_chat: 403, nessun_debrief: 404, email_non_valida: 400, destinatari: 400, pdf: 503, invio_non_configurato: 503, invio: 502 };
      return sendJson(res, motivi[esito.motivo] || 502, { ok: false, motivo: esito.motivo, error: 'Invio email: ' + esito.motivo, cattivi: esito.cattivi, dettaglio: esito.dettaglio });
    }
    /* S3: ogni invio resta tracciato (a chi, con o senza allegato). */
    chatMod.scriviAudit(
      process.env,
      'email',
      chk.utente,
      'Debrief inviato per email a ' + esito.destinatari.length + ' destinatari' + (esito.allegato ? ' (con PDF)' : '')
    ).catch(() => null);
    return sendJson(res, 200, esito);
  }
  return sendJson(res, 400, { ok: false, error: 'Azione non valida' });
}

/* Elimina chat PER TUTTI (purge admin della stanza): solo il superadmin.
 * Diversa dallo swipe "Elimina" del client, che vale solo per chi la usa. */
async function handleChatElimina(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  const chk = await chatMod.verificaTokenMatrix(CHAT_HOMESERVER, payload && payload.token);
  if (!chk.ok) {
    return sendJson(res, 401, { ok: false, error: 'Sessione chat non valida (' + chk.motivo + ')' });
  }
  const dettaglio = await chatMod.dettaglioUtente(process.env, chk.utente);
  if (!dettaglio || dettaglio.ruolo !== 'superadmin') {
    return sendJson(res, 403, { ok: false, error: "Solo il super amministratore elimina una chat per tutti" });
  }
  const esito = await chatMod.eliminaStanzaPerTutti(process.env, CHAT_HOMESERVER, payload && payload.roomId);
  if (!esito.ok) {
    const motivi = { stanza: 400, purge: 502 };
    return sendJson(res, motivi[esito.motivo] || 502, { ok: false, motivo: esito.motivo, error: 'Eliminazione non riuscita: ' + esito.motivo });
  }
  /* S3: la cancellazione per tutti resta tracciata (chi, cosa, quando). */
  chatMod.scriviAudit(process.env, 'elimina', chk.utente, 'Chat eliminata per tutti (' + (payload && payload.roomId) + ')').catch(() => null);
  return sendJson(res, 200, { ok: true, kicked: esito.kicked });
}

/* Coda di invio con concorrenza limitata: il trasporto apre una connessione
 * SMTP per ogni email, e a raffica (documento completato a tutti i firmatari)
 * centinaia di handshake concorrenti affollano l'event loop e i rate limit
 * del provider. massimo 4 invii in volo, il resto aspetta in coda. */
const EMAIL_CONCORRENTI = 4;
const codaEmail = [];
let emailAttivi = 0;
function inviaConLimite(mail) {
  return new Promise((risolvi, rifiuta) => {
    codaEmail.push({ mail, risolvi, rifiuta });
    svuotaCodaEmail();
  });
}
function svuotaCodaEmail() {
  while (emailAttivi < EMAIL_CONCORRENTI && codaEmail.length) {
    const invio = codaEmail.shift();
    emailAttivi++;
    sendEmailInvio(invio.mail).then((out) => {
      emailAttivi--;
      invio.risolvi(out);
      svuotaCodaEmail();
    }, (err) => {
      emailAttivi--;
      invio.rifiuta(err);
      svuotaCodaEmail();
    });
  }
}

/* Wrapper con contatori per la console: ogni invio incrementa le statistiche
 * (successo o errore) senza toccare i punti di chiamata. */
async function sendEmail(mail) {
  try {
    const out = await inviaConLimite(mail);
    emailStats.inviate += 1;
    return out;
  } catch (err) {
    emailStats.errori += 1;
    emailStats.ultimoErrore = String(err.message || err).slice(0, 200);
    emailStats.ultimoErroreIl = Date.now();
    throw err;
  }
}

/* Il servizio Attend (montato piu' sopra) invia i propri codici di accesso
 * con lo stesso trasporto Brevo/SMTP di tutto il resto. */
attendSrv.setEmailSender(sendEmail);

const transporter = nodemailer.createTransport({
  host: SMTP_HOST,
  port: SMTP_PORT,
  secure: SMTP_SECURE,
  auth: SMTP_USER && SMTP_PASS ? { user: SMTP_USER, pass: SMTP_PASS } : undefined
});

/* Invio email unico: con BREVO_API_KEY passa dall'API HTTPS di Brevo, altrimenti
 * dal trasporto SMTP classico. Accetta i messaggi nel formato nodemailer
 * { from, to, subject, text, html?, attachments? } e ritorna { messageId }. */
/* Contatori email per la console di amministrazione: il trasporto puo' fallire
 * (Brevo giu', SMTP irraggiungibile) e senza contatori l'errore resta solo nei log. */
const emailStats = { inviate: 0, errori: 0, ultimoErrore: null, ultimoErroreIl: null };
/* Formati che l'API Brevo accetta come allegato: il filtro vive in app-send.js
 * (allegatiPerBrevo) ed e' testato nella suite. Via SMTP classico i file
 * restano tutti. */
async function sendEmailInvio(mail) {
  if (!BREVO_API_KEY) return transporter.sendMail(mail);
  const brevoMail = Object.assign({}, mail);
  const { ok: allegatiOk, scartati } = sendMod.allegatiPerBrevo(brevoMail.attachments);
  if (scartati.length) {
    console.warn('Email via Brevo: allegati in formato non supportato scartati (' + scartati.map((a) => a.filename).join(', ') + ') — il resto del messaggio parte uguale');
    brevoMail.attachments = allegatiOk;
  }
  const bareEmail = (s) => {
    const m = /<([^>]+)>/.exec(String(s || ''));
    return (m ? m[1] : String(s || '')).trim();
  };
  const body = {
    sender: { email: bareEmail(mail.from) },
    to: [].concat(mail.to || []).map((e) => ({ email: bareEmail(e) })),
    subject: String(mail.subject || ''),
    textContent: String(mail.text || '')
  };
  if (mail.html) body.htmlContent = String(mail.html);
  const attachment = (brevoMail.attachments || []).map((a) => ({
    name: String(a.filename || 'allegato'),
    content: Buffer.isBuffer(a.content) ? a.content.toString('base64') : String(a.content)
  }));
  if (attachment.length) body.attachment = attachment;
  const res = await fetch(BREVO_API_URL, {
    method: 'POST',
    headers: { 'api-key': BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error('Brevo ' + res.status + (detail ? ': ' + detail.slice(0, 300) : ''));
  }
  const out = await res.json().catch(() => ({}));
  return { messageId: out.messageId || 'brevo' };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

/* Header di sicurezza su tutte le risposte: la CSP vale per le pagine HTML
 * (gli script inline restano permessi: le pagine della PWA li usano; i CDN
 * esterni sono solo unpkg e cdnjs, dove vivono pdf-lib e pdf.js). */
const CSP_HTML = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://unpkg.com https://cdnjs.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "worker-src 'self' blob: https://cdnjs.cloudflare.com",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

function securityHeaders(contentType) {
  const h = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin'
  };
  if (String(contentType || '').startsWith('text/html')) {
    h['Content-Security-Policy'] = CSP_HTML;
    h['X-Frame-Options'] = 'DENY';
  }
  return h;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  }, securityHeaders('application/json')));
  res.end(body);
}

function serveStatic(req, res) {
  let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (urlPath === '/') urlPath = '/index.html';
  if (urlPath === '/myv6sign') urlPath = '/myv6sign.html';
  if (urlPath === '/dashboard') urlPath = '/dashboard.html';
  if (urlPath === '/crediti') urlPath = '/crediti.html';
  if (urlPath === '/dashboardcrediti') urlPath = '/dashboardcrediti.html';
  if (urlPath === '/dashboardcrediti/pratiche') urlPath = '/dashboardcrediti-pratiche.html';
  if (urlPath === '/dashboardcrediti/coerenza') urlPath = '/dashboardcrediti-coerenza.html';
  if (urlPath === '/dashboardcrediti/disamine') urlPath = '/dashboardcrediti-disamine.html';
  if (urlPath === '/dashboardcrediti/sviluppo') urlPath = '/dashboardcrediti-sviluppo.html';
  if (urlPath === '/dashboardcrediti/validazione') urlPath = '/dashboardcrediti-validazione.html';
  if (urlPath === '/dashboardcrediti/impostazioni') urlPath = '/dashboardcrediti-impostazioni.html';
  if (urlPath === '/verifica' || urlPath.startsWith('/verifica/')) urlPath = '/verifica.html';
  const filePath = path.normalize(path.join(STATIC_DIR, urlPath));
  if (!filePath.startsWith(STATIC_DIR)) {
    return sendJson(res, 403, { error: 'Percorso non consentito' });
  }
  fs.readFile(filePath, (err, data) => {
    if (err) return sendJson(res, 404, { error: 'Non trovato' });
    const tipo = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, Object.assign({
      'Content-Type': tipo,
      'Cache-Control': urlPath.startsWith('/icons/') ? 'public, max-age=604800' : 'no-cache'
    }, securityHeaders(tipo)));
    res.end(data);
  });
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > (maxBytes || MAX_BODY)) {
        reject(new Error('Payload troppo grande'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/* Come readRawBody ma senza la conversione utf8: per i chunk binari delle
 * spedizioni (pezzi di file qualsiasi) serve il buffer esatto, byte per byte. */
function readBufferBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > (maxBytes || MAX_BODY)) {
        reject(new Error('Payload troppo grande'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readJsonBody(req) {
  return readRawBody(req).then((raw) => {
    try {
      return JSON.parse(raw);
    } catch (err) {
      throw new Error('JSON non valido', { cause: err });
    }
  });
}

function validEmail(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

/* Anti abuso dell'invio allegati (finestra scorrevole per IP) + credenziale
 * obbligatoria: token admin (invio aziendale, destinatari liberi) oppure token
 * invito (solo i destinatari dell'invito). Logica in server/app-send.js. */
const sendLimiter = sendMod.createSendLimiter();

async function handleSend(req, res) {
  const ip = clientIp(req);
  if (sendLimiter.blocked(ip)) {
    return sendJson(res, 429, { error: 'Troppi invii da questo indirizzo, riprova piu\u2019 tardi' });
  }
  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }
  const authz = sendMod.verifySendAuth(payload, APP_TOKEN_SECRET, INVITE_NOTIFY_EMAIL);
  if (!authz.ok) {
    sendLimiter.record(ip);
    return sendJson(res, 403, { error: authz.error });
  }

  /* Destinatario singolo o lista (es. firmatario + amministrazione in copia):
   * si normalizza, si validano tutti e si limita a 5 indirizzi. */
  const rawTo = Array.isArray(payload.to) ? payload.to : [payload.to];
  const to = [...new Set(rawTo.map((s) => String(s || '').trim()).filter(Boolean))];
  const subject = typeof payload.subject === 'string' && payload.subject.trim()
    ? payload.subject.trim()
    : 'Moduli PDF compilati';
  const body = typeof payload.body === 'string' ? payload.body : '';
  const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];

  if (!to.length || to.length > 5 || to.some((e) => !validEmail(e))) {
    return sendJson(res, 400, { error: 'Destinatario non valido' });
  }
  if (authz.scope === 'invite' && !sendMod.destinatariAmmessi(to, authz.ammessi)) {
    return sendJson(res, 403, { error: 'Destinatario non previsto da questo invito' });
  }
  if (!attachments.length) return sendJson(res, 400, { error: 'Nessun allegato' });
  for (const a of attachments) {
    if (!a || !/\.(pdf|ots)$/i.test(String(a.filename || '')) || !/^[A-Za-z0-9+/=\r\n]+$/.test(String(a.content || ''))) {
      return sendJson(res, 400, { error: 'Allegato non valido: ' + (a && a.filename) });
    }
  }

  const mail = {
    from: SMTP_FROM,
    to,
    subject,
    text: body,
    attachments: attachments.map((a) => ({
      filename: String(a.filename),
      content: Buffer.from(String(a.content), 'base64'),
      contentType: /\.ots$/i.test(String(a.filename)) ? 'application/octet-stream' : 'application/pdf'
    }))
  };

  sendLimiter.record(ip);
  try {
    const info = await sendEmail(mail);
    console.log(`Email inviata a ${to}: ${info.messageId} (${attachments.length} allegati, scope ${authz.scope})`);
    sendJson(res, 200, { ok: true, messageId: info.messageId });
  } catch (err) {
    /* Il motivo reale (es. rifiuto Brevo con limite dimensioni) resta nei log
     * insieme al peso degli allegati: e' la stessa causa che il client ora
     * mostra nell'errore d'invio. */
    const pesi = attachments.map((a) => (a.filename || 'allegato') + ': ' + Math.round(String(a.content || '').length * 3 / 4 / 1024) + ' KB').join(', ');
    console.error('Invio fallito:', err.message, '(allegati: ' + pesi + ')');
    sendJson(res, 502, { error: 'Invio SMTP fallito: ' + err.message });
  }
}

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://x').pathname;
  const cors = corsHeaders(req);
  if (cors) {
    for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }
  }
  if (pathname.startsWith('/api/v1/attend/') || ATTEND_PAGINE.has(pathname)) {
    return attendSrv.route(req, res).catch((e) => {
      console.error('Attend route: ' + ((e && e.message) || e));
      try { sendJson(res, 500, { ok: false, error: 'Errore interno' }); } catch (_) { /* chiusa */ }
    });
  }
  if (req.method === 'GET' && pathname === '/api/health') {
    /* Sweeper dei promemoria call (debrief): girato al piu' ogni 60s a ogni
     * health. Chi tiene caldo il server (monitor, keep-alive) fa girare anche
     * i promemoria del bot: la precisione e' di qualche minuto, non al secondo. */
    if (Date.now() - ultimaSweepCall > 60000) {
      ultimaSweepCall = Date.now();
      void debriefMod.promemoriaCall(process.env, CHAT_HOMESERVER).catch(() => null);
      /* S3: gli account esterni scadono da soli (audit + disattivazione). */
      void chatMod.scorporaEsterniScaduti(process.env).catch(() => null);
      void debriefMod.inviaMessaggiProgrammati(process.env, CHAT_HOMESERVER).catch(() => null);
      /* G1: il bot annuncia gli impegni del calendario Google in chat privata. */
      void chatMod.avvisiCalendarioGoogle(process.env).catch(() => null);
    }
    const mem = process.memoryUsage();
    return sendJson(res, 200, {
      ok: true,
      servizio: 'v6-sign',
      versione: VERSIONE_SERVIZIO,
      uptimeSec: Math.round(process.uptime()),
      memoriaMb: Math.round(mem.rss / (1024 * 1024)),
      smtp: !!(SMTP_HOST && SMTP_USER && SMTP_PASS),
      brevo: !!BREVO_API_KEY,
      app: auth.appConfigured(process.env),
      invites: !!APP_TOKEN_SECRET,
      pratiche: !!APP_TOKEN_SECRET,
      identity: IDENTITY_CONFIGURED,
      totp: !!totpVerifier,
      emaillogin: !!(APP_LOGIN_EMAIL && EMAIL_READY),
      chat: !!process.env.V6CHAT_BOT_TOKEN,
      google: chatMod.googleConfigurato(process.env),
      ai: !!(process.env.GROQ_API_KEY || process.env.MISTRAL_API_KEY),
      mirror: mirror.riepilogo()
    });
  }
  if (req.method === 'POST' && pathname === '/api/send') {
    return handleSend(req, res).catch((err) => sendJson(res, 500, { error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/login') {
    return handleAppLogin(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/login/email') {
    return handleLoginEmailRequest(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/verify') {
    return handleAppVerify(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/invite') {
    return handleAppInvite(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/invite/campioni') {
    return handleSignCampioni(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/invite/identita') {
    return handleSignIdentita(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/invite/identita/verifica') {
    return handleSignIdentitaVerifica(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/invite/campioni-propri') {
    return handleSignCampioniPropri(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/invite/document') {
    return handleInviteDocument(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/invite/verify') {
    return handleInviteVerify(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/invite/consume') {
    return handleInviteConsume(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/invite/event') {
    return handleInviteEvent(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/invite/signed') {
    return handleInviteSigned(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/invite/final') {
    return handleInviteFinal(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/pratica/stato') {
    return handlePraticaStato(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/invite/events') {
    return handleInviteEvents(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/invite/auth/start') {
    return handleInviteAuthStart(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/pratica/bind') {
    return handlePraticaBind(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/pratica/resolve') {
    return handlePraticaResolve(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/pratica/comment') {
    return handlePraticaComment(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/pratica/comments') {
    return handlePraticaComments(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/utente') {
    return handleChatUtente(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/ruolo') {
    return handleChatRuolo(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/debrief') {
    return handleChatDebrief(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/aiuto') {
    return handleChatAiuto(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/riassunto') {
    return handleChatRiassunto(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/google/start') {
    return handleGoogleStart(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/google/stato') {
    return handleGoogleStato(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/google/scollega') {
    return handleGoogleScollega(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === chatMod.GOOGLE_CALLBACK_PATH) {
    return handleGoogleCallback(req, res);
  }
  if (req.method === 'POST' && pathname === '/api/chat/call') {
    return handleChatCall(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/ai') {
    return handleChatAi(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/calendario') {
    return handleChatCalendario(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/debrief/pdf') {
    return handleDebriefPdf(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/utente/crea') {
    return handleChatUtenteCrea(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/agente/crea') {
    return handleChatAgenteCrea(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/password/dimenticata') {
    return handleChatPasswordDimenticata(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/messaggio/programmato') {
    return handleChatMessaggioProgrammato(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/audit') {
    return handleChatAudit(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/kpi') {
    return handleChatKpi(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/debrief/firma') {
    return handleDebriefFirma(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/firma/stato') {
    return handleChatFirmaStato(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/documenti/firma') {
    return handleChatDocumentoFirma(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/firma/azienda-verifica') {
    return handleChatFirmaAziendaVerifica(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/debrief/guidato') {
    return handleDebriefGuidato(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  /* Documenti del tavolo: compila e invia alla firma dalla chat (due inviti
   * sullo stesso documento, controparte prima e firma finale all'agente). */
  if (req.method === 'POST' && pathname === '/api/chat/documenti/invia') {
    return handleChatDocumentiInvia(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/debrief/email') {
    return handleDebriefEmail(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/elimina') {
    return handleChatElimina(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/export') {
    return handleChatExport(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  /* Notifiche a app chiusa (Web Push): attivazione dalla PWA + gateway
   * Matrix che Synapse chiama a ogni nuovo messaggio. */
  if (req.method === 'POST' && pathname === '/api/chat/push/registra') {
    return handlePushRegistra(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/push/disattiva') {
    return handlePushDisattiva(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/chat/push/chiave') {
    return handlePushChiave(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  /* Push Gateway (spec Matrix): niente token, e' Synapse che chiama noi. */
  if (req.method === 'POST' && pathname === '/_matrix/push/v1/notify') {
    return handlePushNotify(req, res).catch(() => sendJson(res, 200, { rejected: [] }));
  }
  if (req.method === 'GET' && pathname === '/api/app/invite/auth/callback') {
    return handleInviteAuthCallback(req, res).catch(() => {
      res.writeHead(302, { Location: 'https://www.v6impresa.it/sign/' });
      res.end();
    });
  }
  /* Gestione V6 Sign: libreria modelli e archivio documenti firmati. */
  if (pathname === '/api/app/gestione/modelli' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneModelli(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const gestModello = /^\/api\/app\/gestione\/modelli\/([a-f0-9]{6,32})$/.exec(pathname);
  if (gestModello && (req.method === 'GET' || req.method === 'DELETE')) {
    return handleGestioneModello(req, res, gestModello[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const gestRevisione = /^\/api\/app\/gestione\/modelli\/([a-f0-9]{6,32})\/revisione$/.exec(pathname);
  if (gestRevisione && req.method === 'POST') {
    return handleGestioneModelloRevisione(req, res, gestRevisione[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const gestSpinta = /^\/api\/app\/gestione\/modelli\/([a-f0-9]{6,32})\/revisione-richiesta$/.exec(pathname);
  if (gestSpinta && req.method === 'POST') {
    return handleGestioneModelloSpintaRevisione(req, res, gestSpinta[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/professionisti') {
    return handleGestioneProfessionisti(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/gestione/professionisti') {
    return handleGestioneProfessionisti(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const gestProf = /^\/api\/app\/gestione\/professionisti\/([a-f0-9]{6,32})$/.exec(pathname);
  if (gestProf && req.method === 'DELETE') {
    return handleGestioneProfessionistaRimozione(req, res, gestProf[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const gestProfChiave = /^\/api\/app\/gestione\/professionisti\/([a-f0-9]{6,32})\/chiave$/.exec(pathname);
  if (gestProfChiave && req.method === 'POST') {
    return handleGestioneProfessionistaChiave(req, res, gestProfChiave[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/revisioni') {
    return handleGestioneRevisioni(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/osservabilita') {
    return handleGestioneOsservabilita(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/servizio-revisione' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneServizioRevisione(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/impostazioni' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneImpostazioni(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/impostazioni/campioni' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneCampioni(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/impostazioni/checkout' && req.method === 'POST') {
    return handleGestioneImpostazioniCheckout(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/sistema' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneSistema(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/depositi') {
    return handleGestioneDepositiLista(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/gestione/depositi') {
    return handleGestioneDepositoCrea(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const gestDepPdf = /^\/api\/app\/gestione\/depositi\/([a-f0-9]{6,40})\/(documento|certificato)$/.exec(pathname);
  if (gestDepPdf && req.method === 'GET') {
    return handleGestioneDepositoPdf(req, res, gestDepPdf[1], gestDepPdf[2]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/gestione/depositi-lotto') {
    return handleGestioneDepositoLottoCrea(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const gestLottoPdf = /^\/api\/app\/gestione\/depositi-lotto\/([a-f0-9]{6,40})\/certificato$/.exec(pathname);
  if (gestLottoPdf && req.method === 'GET') {
    return handleGestioneDepositoLottoCertificato(req, res, gestLottoPdf[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/spedizioni' && (req.method === 'GET' || req.method === 'POST')) {
    return (req.method === 'GET' ? handleGestioneSpedizioniLista(req, res) : handleGestioneSpedizioneCrea(req, res)).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const spedFile = /^\/api\/app\/gestione\/spedizioni\/([a-f0-9]{6,40})\/files\/([a-f0-9]{6,40})\/(\d{1,5})$/.exec(pathname);
  if (spedFile && req.method === 'POST') {
    return handleGestioneSpedizioneChunk(req, res, spedFile[1], spedFile[2], spedFile[3]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const spedFileDl = /^\/api\/app\/gestione\/spedizioni\/([a-f0-9]{6,40})\/files\/([a-f0-9]{6,40})$/.exec(pathname);
  if (spedFileDl && req.method === 'GET') {
    return handleGestioneSpedizioneFileDl(req, res, spedFileDl[1], spedFileDl[2]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const spedAzioni = /^\/api\/app\/gestione\/spedizioni\/([a-f0-9]{6,40})\/(chiudi|importa-link)$/.exec(pathname);
  if (spedAzioni && req.method === 'POST') {
    const h = spedAzioni[2] === 'chiudi' ? handleGestioneSpedizioneChiudi : handleGestioneSpedizioneImporta;
    return h(req, res, spedAzioni[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const spedSingola = /^\/api\/app\/gestione\/spedizioni\/([a-f0-9]{6,40})(?:\/(certificato))?$/.exec(pathname);
  if (spedSingola && (req.method === 'GET' || req.method === 'DELETE')) {
    const h = req.method === 'DELETE' ? handleGestioneSpedizioneElimina
      : spedSingola[2] === 'certificato' ? handleGestioneSpedizioneCertificato
        : null;
    if (h) return h(req, res, spedSingola[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const spedNuovoFile = /^\/api\/app\/gestione\/spedizioni\/([a-f0-9]{6,40})\/files$/.exec(pathname);
  if (spedNuovoFile && req.method === 'POST') {
    return handleGestioneSpedizioneFile(req, res, spedNuovoFile[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti/analizza' && req.method === 'POST') {
    return handleGestioneCreditiAnalizza(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-drive' && ['GET', 'POST', 'DELETE'].includes(req.method)) {
    return handleGestioneDrive(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-drive/backup' && req.method === 'POST') {
    return handleGestioneDriveBackup(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-drive/verifica' && req.method === 'POST') {
    return handleGestioneDriveVerifica(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-drive/cartelle' && ['GET', 'POST'].includes(req.method)) {
    return handleGestioneDriveCartelle(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-drive/cartella' && req.method === 'POST') {
    return handleGestioneDriveCartella(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-sviluppo' && req.method === 'GET') {
    return handleCreditiSviluppo(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-disamine' && ['GET', 'POST'].includes(req.method)) {
    return handleGestioneDisamine(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const disaminaDettaglio = /^\/api\/app\/gestione\/crediti-disamine\/([a-f0-9]{6,40})$/.exec(pathname);
  if (disaminaDettaglio && req.method === 'GET') {
    return handleGestioneDisaminaDettaglio(req, res, disaminaDettaglio[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-validazione' && req.method === 'GET') {
    return handleGestioneValidazioneLista(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const validazioneFile = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})\/validazione\/file$/.exec(pathname);
  if (validazioneFile && req.method === 'POST') {
    return handleGestioneValidazioneFile(req, res, validazioneFile[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const validazioneFinalizza = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})\/validazione\/finalizza$/.exec(pathname);
  if (validazioneFinalizza && req.method === 'POST') {
    return handleGestioneValidazioneFinalizza(req, res, validazioneFinalizza[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const reportVersioneRiprova = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})\/report-versioni\/([a-f0-9]{6,40})\/riprova$/.exec(pathname);
  if (reportVersioneRiprova && req.method === 'POST') {
    return handleGestioneReportVersioneRiprova(req, res, reportVersioneRiprova[1], reportVersioneRiprova[2]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-report-generici' && req.method === 'GET') {
    return handleGestioneReportGenerici(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const reportGenericoRiprova = /^\/api\/app\/gestione\/crediti-report-generici\/([a-f0-9]{6,40})\/riprova$/.exec(pathname);
  if (reportGenericoRiprova && req.method === 'POST') {
    return handleGestioneReportGenericoRiprova(req, res, reportGenericoRiprova[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-impostazioni' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneCreditiImpostazioni(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti' && (req.method === 'GET' || req.method === 'POST')) {
    return (req.method === 'GET' ? handleGestioneCreditiLista(req, res) : handleGestioneCreditiCrea(req, res)).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-cassetti' && req.method === 'GET') {
    return handleGestioneCreditiCassetti(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-cedenti' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneCreditiCedenti(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-cedente' && req.method === 'GET') {
    return handleGestioneCedenteScheda(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-validazione-kyc' && req.method === 'GET') {
    return handleGestioneValidazioneKyc(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-cedente/validazione/finalizza' && req.method === 'POST') {
    return handleGestioneValidazioneKycFinalizza(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const validazioneKycFile = /^\/api\/app\/gestione\/crediti-cedente\/([a-z0-9-]{3,60})\/validazione$/.exec(pathname);
  if (validazioneKycFile && req.method === 'POST') {
    return handleGestioneValidazioneKycFile(req, res, validazioneKycFile[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credCedVoce = /^\/api\/app\/gestione\/crediti-cedente\/([a-z0-9-]{3,60})$/.exec(pathname);
  if (credCedVoce && req.method === 'POST') {
    return handleGestioneCedenteVoce(req, res, credCedVoce[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-portafoglio' && req.method === 'GET') {
    return handleGestioneCreditiPortafoglio(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credReport = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})\/report$/.exec(pathname);
  if (credReport && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneCreditoReport(req, res, credReport[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credConferma = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})\/conferma$/.exec(pathname);
  if (credConferma && req.method === 'POST') {
    return handleGestionePraticaConferma(req, res, credConferma[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credCassetto = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})\/cassetto$/.exec(pathname);
  if (credCassetto && req.method === 'POST') {
    return handleGestioneCassetto(req, res, credCassetto[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-cassetto-azienda' && req.method === 'POST') {
    return handleGestioneCassettoAzienda(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-report-azienda' && req.method === 'POST') {
    return handleGestioneReportAzienda(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-lotti' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneCreditiLotti(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credLottoReport = /^\/api\/app\/gestione\/crediti-lotti\/([a-f0-9]{6,40})\/report$/.exec(pathname);
  if (credLottoReport && req.method === 'POST') {
    return handleGestioneLottoReport(req, res, credLottoReport[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-scadenze' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneScadenzeRimedio(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credLottoSingolo = /^\/api\/app\/gestione\/crediti-lotti\/([a-f0-9]{6,40})$/.exec(pathname);
  if (credLottoSingolo && req.method === 'DELETE') {
    return handleGestioneLottoElimina(req, res, credLottoSingolo[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-norme' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneNorme(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  /* Porta V6norme&circolari: il motore osservatore deposita proposte di
   * aggiornamento normativo; l'operatore le accetta o le scarta. */
  if (pathname === '/api/app/gestione/crediti-norme/ingest' && req.method === 'POST') {
    return handleGestioneNormeIngest(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-norme/proposte' && req.method === 'GET') {
    return handleGestioneNormeProposte(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credNormaProposta = /^\/api\/app\/gestione\/crediti-norme\/proposte\/([a-z0-9-]{4,60})$/.exec(pathname);
  if (credNormaProposta && req.method === 'POST') {
    return handleGestioneNormaProposta(req, res, credNormaProposta[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-comparabili' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneComparabili(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credComparabile = /^\/api\/app\/gestione\/crediti-comparabili\/([a-z0-9-]{6,60})$/.exec(pathname);
  if (credComparabile && req.method === 'DELETE') {
    return handleGestioneComparabileElimina(req, res, credComparabile[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  /* Quotazioni unitarie di mercato: GO (\u20ac/MWh) e TEE (\u20ac/TEE, aste GME). */
  if (pathname === '/api/app/gestione/crediti-quotazioni' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneQuotazioni(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credQuotazione = /^\/api\/app\/gestione\/crediti-quotazioni\/([a-z0-9-]{6,60})$/.exec(pathname);
  if (credQuotazione && req.method === 'DELETE') {
    return handleGestioneQuotazioneElimina(req, res, credQuotazione[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-cedenti/conferma' && req.method === 'POST') {
    return handleGestioneCedenteConferma(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/crediti-riconferma' && req.method === 'POST') {
    return handleGestioneRiconferma(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/ocr' && req.method === 'POST') {
    return handleOcrStudio(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credStudioAvvia = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})\/coerenza-studio\/avvia$/.exec(pathname);
  if (credStudioAvvia && req.method === 'POST') {
    return handleCoerenzaStudioAvvia(req, res, credStudioAvvia[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credStudioCampo = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})\/coerenza-studio\/campi$/.exec(pathname);
  if (credStudioCampo && req.method === 'POST') {
    return handleCoerenzaStudioCampo(req, res, credStudioCampo[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credStudioApprovazione = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})\/coerenza-studio\/approva$/.exec(pathname);
  if (credStudioApprovazione && req.method === 'POST') {
    return handleCoerenzaStudioApprovazione(req, res, credStudioApprovazione[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credStudioRisultato = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})\/coerenza-studio$/.exec(pathname);
  if (credStudioRisultato && (req.method === 'GET' || req.method === 'POST')) {
    return handleCoerenzaStudioRisultato(req, res, credStudioRisultato[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credVoce = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})\/voci\/([a-z0-9-]{3,60})(?:\/(associa|rimuovi))?$/.exec(pathname);
  if (credVoce && req.method === 'POST') {
    return handleGestioneCreditoVoce(req, res, credVoce[1], credVoce[2], credVoce[3] || 'voce').catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credArchivia = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})\/(archivia|ripristina)$/.exec(pathname);
  if (credArchivia && req.method === 'POST') {
    const h = credArchivia[2] === 'archivia' ? handleGestioneCreditoArchivia : handleGestioneCreditoRipristina;
    return h(req, res, credArchivia[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const credSingola = /^\/api\/app\/gestione\/crediti\/([a-f0-9]{6,40})$/.exec(pathname);
  if (credSingola && (req.method === 'GET' || req.method === 'POST' || req.method === 'DELETE')) {
    return (req.method === 'GET' ? handleGestioneCreditoDettaglio(req, res, credSingola[1])
      : req.method === 'DELETE' ? handleGestioneCreditoElimina(req, res, credSingola[1])
        : handleGestioneCreditoAggiorna(req, res, credSingola[1])).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/le-mie-api' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneLeMieApi(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/app/gestione/agenti' && (req.method === 'GET' || req.method === 'POST')) {
    return handleGestioneAgenti(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/gestione/agenti/verifica') {
    return handleGestioneAgenteVerifica(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/gestione/agenti/verifica/conferma') {
    return handleGestioneAgenteVerificaConferma(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/gestione/documenti/invia') {
    return handleGestioneDocumentiInvia(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/gestione/documenti/auto-firma') {
    return handleAutoFirmaDocumenti(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/revisione-esterna/leggi') {
    return handleRevisioneEsternaLeggi(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/revisione-esterna/parere') {
    return handleRevisioneEsternaParere(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/revisione-esterna/revisione-certificata') {
    return handleRevisioneEsternaCertificata(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/saas/v1/stripe/webhook') {
    return handleStripeWebhook(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  /* Revisione professionale via API: le aziende con piano adeguato mandano
   * i modelli al partner (avvocato/commercialista) senza passare dalla UI. */
  if (pathname === '/api/saas/v1/revisioni' && (req.method === 'POST' || req.method === 'GET')) {
    return handleSaasRevisioni(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const saasRev = /^\/api\/saas\/v1\/revisioni\/([a-f0-9]{6,32})$/.exec(pathname);
  if (saasRev && req.method === 'GET') {
    return handleSaasRevisioneDettaglio(req, res, saasRev[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  /* API professionista: il partner accede ai suoi incarichi con la chiave
   * v6pr_ (elenco, PDF, parere, revisione certificata). */
  if (req.method === 'GET' && pathname === '/api/pro/v1/revisioni') {
    return handleProRevisioni(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const proRev = /^\/api\/pro\/v1\/revisioni\/([a-f0-9]{6,32})$/.exec(pathname);
  if (proRev && (req.method === 'GET' || req.method === 'POST')) {
    return sendJson(res, 405, { ok: false, error: 'Usa /pdf (GET), /parere (POST) o /certificata (POST)' });
  }
  const proRevPdf = /^\/api\/pro\/v1\/revisioni\/([a-f0-9]{6,32})\/pdf$/.exec(pathname);
  if (proRevPdf && req.method === 'GET') {
    return handleProRevisionePdf(req, res, proRevPdf[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const proRevParere = /^\/api\/pro\/v1\/revisioni\/([a-f0-9]{6,32})\/parere$/.exec(pathname);
  if (proRevParere && req.method === 'POST') {
    return handleProRevisioneParere(req, res, proRevParere[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const proRevCert = /^\/api\/pro\/v1\/revisioni\/([a-f0-9]{6,32})\/certificata$/.exec(pathname);
  if (proRevCert && req.method === 'POST') {
    return handleProRevisioneCertificata(req, res, proRevCert[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/inviti-in-arrivo') {
    return handleGestioneInvitiArrivo(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/verifica-destinatario') {
    return handleGestioneVerificaDestinatario(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/identita') {
    if (!accessOk(req, res)) return;
    return sendJson(res, 200, { ok: true, attiva: IDENTITY_CONFIGURED });
  }
  if (pathname === '/api/app/gestione/connettore') {
    return handleGestioneConnettore(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/gestione/controlla-pdf') {
    return handleGestioneControllaPdf(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/documenti') {
    return handleGestioneDocumenti(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  /* Il documento finale e' raggiungibile anche con la chiave per-envelope
   * delle envelope API (impronta|v6env<id>), non solo con l'impronta pura. */
  const gestFinale = /^\/api\/app\/gestione\/documenti\/([0-9a-fA-F]{64}(?:\|v6env[a-f0-9]{4,32})?)\/final$/.exec(pathname);
  if (gestFinale && req.method === 'GET') {
    return handleGestioneDocumentoFinale(req, res, gestFinale[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/saas/v1/envelopes') {
    return handleSaasCreate(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const saasEnv = /^\/api\/saas\/v1\/envelopes\/([a-f0-9]{6,40})$/.exec(pathname);
  if (saasEnv && req.method === 'GET') {
    return handleSaasStatus(req, res, saasEnv[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const saasEnvDoc = /^\/api\/saas\/v1\/envelopes\/([a-f0-9]{6,40})\/document$/.exec(pathname);
  if (saasEnvDoc && req.method === 'GET') {
    return handleSaasDocumento(req, res, saasEnvDoc[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/saas/v1/pdf/campi') {
    return handleSaasPdfCampi(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (pathname === '/api/saas/v1/pdf/parti' && (req.method === 'POST' || req.method === 'GET')) {
    return handleSaasPdfParti(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const verificaCert = /^\/api\/verifica\/([A-Za-z0-9-]{6,40})$/.exec(pathname);
  if (verificaCert && req.method === 'GET') return handleVerificaCertificato(req, res, verificaCert[1]);
  if (req.method === 'POST' && pathname === '/api/saas/v1/depositi') {
    return handleSaasDepositoCrea(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/saas/v1/depositi') {
    return handleSaasDepositiLista(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const saasDep = /^\/api\/saas\/v1\/depositi\/([a-f0-9]{6,40})$/.exec(pathname);
  if (saasDep && req.method === 'GET') {
    return handleSaasDepositoDettaglio(req, res, saasDep[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const saasDepDoc = /^\/api\/saas\/v1\/depositi\/([a-f0-9]{6,40})\/documento$/.exec(pathname);
  if (saasDepDoc && req.method === 'GET') {
    return handleSaasDepositoDocumento(req, res, saasDepDoc[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const saasDepCert = /^\/api\/saas\/v1\/depositi\/([a-f0-9]{6,40})\/certificato$/.exec(pathname);
  if (saasDepCert && req.method === 'GET') {
    return handleSaasDepositoCertificato(req, res, saasDepCert[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/saas/v1/spedizioni') {
    return handleSaasSpedizioniLista(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/saas/v1/spedizioni') {
    return handleSaasSpedizioneCrea(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const saasSped = /^\/api\/saas\/v1\/spedizioni\/([a-f0-9]{6,40})$/.exec(pathname);
  if (saasSped && req.method === 'GET') {
    return handleSaasSpedizioneDettaglio(req, res, saasSped[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const saasSpedFile = /^\/api\/saas\/v1\/spedizioni\/([a-f0-9]{6,40})\/files$/.exec(pathname);
  if (saasSpedFile && req.method === 'POST') {
    return handleSaasSpedizioneFile(req, res, saasSpedFile[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const saasSpedChunk = /^\/api\/saas\/v1\/spedizioni\/([a-f0-9]{6,40})\/files\/([a-f0-9]{6,40})\/(\d{1,5})$/.exec(pathname);
  if (saasSpedChunk && req.method === 'POST') {
    return handleSaasSpedizioneChunk(req, res, saasSpedChunk[1], saasSpedChunk[2], saasSpedChunk[3]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const saasSpedFdl = /^\/api\/saas\/v1\/spedizioni\/([a-f0-9]{6,40})\/files\/([a-f0-9]{6,40})$/.exec(pathname);
  if (saasSpedFdl && req.method === 'GET') {
    return handleSaasSpedizioneFileDl(req, res, saasSpedFdl[1], saasSpedFdl[2]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const saasSpedAzioni = /^\/api\/saas\/v1\/spedizioni\/([a-f0-9]{6,40})\/(chiudi|certificato)$/.exec(pathname);
  if (saasSpedAzioni && req.method === 'POST') {
    return handleSaasSpedizioneChiudi(req, res, saasSpedAzioni[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (saasSpedAzioni && req.method === 'GET') {
    return handleSaasSpedizioneCertificato(req, res, saasSpedAzioni[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/gestione/revoca-sessioni') {
    return handleRevocaSessioni(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/audit') {
    return handleAuditLista(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/audit/verifica') {
    return handleAuditVerifica(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/sviluppatore') {
    return handleSviluppatore(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/totp') {
    return handleTotpStato(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/gestione/totp/attiva') {
    return handleTotpAttiva(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/gestione/totp/conferma') {
    return handleTotpConferma(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/app/gestione/totp/disattiva') {
    return handleTotpDisattiva(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'POST' && pathname === '/api/saas/v1/registrazione') {
    return handleSaasRegistrazione(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET' && pathname === '/api/app/gestione/partners') {
    return handleGestionePartners(req, res).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const gestPartner = /^\/api\/app\/gestione\/partners\/([a-z0-9-]{2,64})$/.exec(pathname);
  if (gestPartner && req.method === 'DELETE') {
    return handleGestionePartnerRevoca(req, res, gestPartner[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const gestPiano = /^\/api\/app\/gestione\/partners\/([a-z0-9-]{2,64})\/piano$/.exec(pathname);
  if (gestPiano && req.method === 'POST') {
    return handleGestionePartnerPiano(req, res, gestPiano[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const gestPartnerEmail = /^\/api\/app\/gestione\/partners\/([a-z0-9-]{2,64})\/email$/.exec(pathname);
  if (gestPartnerEmail && req.method === 'POST') {
    return handleGestionePartnerEmail(req, res, gestPartnerEmail[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  const gestCheckout = /^\/api\/app\/gestione\/partners\/([a-z0-9-]{2,64})\/checkout$/.exec(pathname);
  if (gestCheckout && req.method === 'POST') {
    return handleGestionePartnerCheckout(req, res, gestCheckout[1]).catch((err) => sendJson(res, 500, { ok: false, error: err.message }));
  }
  if (req.method === 'GET') return serveStatic(req, res);
  sendJson(res, 405, { error: 'Metodo non consentito' });
});

/* Ricarica dei dati dopo l'idratazione del mirror Supabase: i negozi si
 * popolano al load del modulo, ma su Render (senza disco) il mirror scarica
 * i file DOPO, e senza questo passo i dati resterebbero nei file senza mai
 * entrare nei negozi (registrazioni Sign, envelope, archivio firmati,
 * modelli, depositi, sessioni Attend, impostazioni). Tutti gli hydrate sono
 * idempotenti o ricaricano dal file, che a questo punto dell'avvio e' la
 * fonte di verita'. */
function ricaricaDatiDopoMirror() {
  caricaPartnerRegistrati();
  caricaEnvelopes();
  caricaMappaParti();
  try { caricaArchivioFirmati(); } catch (err) { console.error('Ricarica archivio firmati fallita:', err && err.message ? err.message : err); }
  depositiStore.hydrate(persist.leggiJson('v6-sign-depositi.json') || []);
  spedizioniStore.hydrate(persist.leggiJson('v6-sign-spedizioni.json') || []);
  try { spedizioniStore.ripristinaChunkMirror(persist.dataDir()); } catch (err) { console.error('Ripristino chunk spedizioni fallito:', err && err.message ? err.message : err); }
  creditiStore.hydrate(persist.leggiJson('v6-sign-crediti.json') || {});
  agentiFirmaStore.hydrate(persist.leggiJsonCifrato(SAAS_AGENTI_FILE, null) || []);
  driveCredenziali.idrata();
  driveClientCache = null;
  driveClientFingerprint = '';
  professionistiStore.hydrate(persist.leggiJson('v6-sign-professionisti.json') || []);
  richiesteRevisione.hydrate(persist.leggiJson('v6-sign-richieste-revisione.json') || []);
  caricaModelli();
  servizioRevisione = persist.leggiJson(SERVIZIO_REVISIONE_FILE) || servizioRevisione;
  impostazioniAziende = persist.leggiJson(IMPOSTAZIONI_FILE) || impostazioniAziende;
  impostazioniSistema = persist.leggiJson(SISTEMA_FILE) || impostazioniSistema;
  const ep = Number(persist.leggiJson(SESSION_EPOCH_FILE) && persist.leggiJson(SESSION_EPOCH_FILE).ep) || 0;
  if (ep > sessionEpoch) sessionEpoch = ep;
  let totp = persist.leggiJsonCifrato(TOTP_UTENTI_FILE, null);
  if (totp && typeof totp === 'object') totpUtenti = totp;
  try { attendSrv.ricaricaDati(); } catch (err) { console.error('Ricarica dati Attend fallita:', err && err.message ? err.message : err); }
  disamineManager.idrata(persist.leggiJson(disamineMod.FILE) || []);
  console.log('Dati ricaricati dopo mirror: ' + saasRegistrazioni.list().length + ' registrazioni Sign, ' + attendSrv.partnerLista().length + ' partner Attend, ' + signedStore.sizes().docs + ' documenti firmati, ' + modelStore.list().length + ' modelli');
}

/* Durabilita': prima di accettare richieste attendiamo il mirror Supabase
 * completo. Se l'idratazione fallisce o scarta file, l'avvio si interrompe
 * invece di esporre il server con dati parziali. */
(async () => {
  let esitoAvvio;
  try {
    esitoAvvio = await persistenzaAvvio.preparaPersistenza({
      mirror,
      persist,
      dopoIdratazione: ricaricaDatiDopoMirror
    });
  } catch (err) {
    console.error('Avvio persistenza fallito:', err && err.message ? err.message : err);
    process.exitCode = 1;
    return;
  }
  if (esitoAvvio.esito) console.log('Mirror Supabase: ' + esitoAvvio.esito.scaricati + ' file idratati, ' + esitoAvvio.esito.presenti + " gia' in locale, " + esitoAvvio.esito.errori + ' errori' + ' (bucket "' + (esitoAvvio.esito.bucket || '?') + '" su ' + (esitoAvvio.esito.host || '?') + ')' + (Array.isArray(esitoAvvio.esito.motivi) && esitoAvvio.esito.motivi.length ? ' — motivi: ' + esitoAvvio.esito.motivi.join('; ') : ''));
  if (!esitoAvvio.ok) {
    console.error('Avvio interrotto: idratazione del mirror incompleta; il server non viene avviato per evitare di lavorare su dati parziali.');
    process.exitCode = 1;
    return;
  }
  /* Snapshot giornaliero di backup (se il mirror e' configurato): uno al
   * boot se l'ultimo e' vecchio, poi un controllo ogni ora. Fire-and-forget:
   * uno snapshot lento non ritarda l'avvio. */
  if (mirror.attivo()) {
    void backupMod.snapshotSeNecessario().then((e) => {
      if (e && e.ok) console.log('Snapshot di backup: ' + e.nome + ' (' + e.file + ' file, ' + Math.round(e.byte / 1024) + ' KB gzip)');
    }).catch((err) => console.error('Snapshot di backup fallito:', err && err.message ? err.message : err));
    setInterval(() => { void backupMod.snapshotSeNecessario().catch(() => {}); }, 60 * 60 * 1000).unref();
  }
  /* Avvisi di scadenza del piano di rimedio (V6crediti): al boot e poi una
   * volta al giorno, via email all'operatore (APP_LOGIN_EMAIL). Fire-and-forget. */
  const controllaScadenzeRimedio = async () => {
    try {
      const righe = creditiStore.scadenzeRimedio();
      if (righe.length) await inviaAvvisiRimedio(righe);
    } catch (err) {
      console.error('Avviso scadenze rimedio fallito:', err && err.message ? err.message : err);
    }
  };
  void controllaScadenzeRimedio();
  setInterval(controllaScadenzeRimedio, 24 * 60 * 60 * 1000).unref();
  let spegnimentoAvviato = false;
  async function spegni() {
    if (spegnimentoAvviato) return;
    spegnimentoAvviato = true;
    try {
      const codice = await persistenzaAvvio.arrestaServer({ server, mirror });
      process.exit(codice);
    } catch (err) {
      console.error('Arresto server fallito:', err && err.message ? err.message : err);
      process.exit(1);
    }
  }
  server.listen(PORT, () => {
    console.log(`PDF Compilatore server attivo su http://localhost:${PORT}`);
    process.on('SIGTERM', () => { void spegni(); });
    process.on('SIGINT', () => { void spegni(); });
  });
})();
