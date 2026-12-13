/* PWA V6 — Autenticazione del lucchetto (Fase 3).
 * Verifica del codice d'accesso e token stateless firmato HMAC-SHA256.
 * Modulo puro (nessuna I/O): usato da server/server.js e testabile in tests/run-tests.js.
 */
'use strict';

const crypto = require('crypto');

const TOKEN_TYPE = 'v6-app';
/* 7 giorni: un token di firma rubato non deve restare valido un mese. */
const TOKEN_DAYS_DEFAULT = 7;

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/* Il codice viene confrontato normalizzato (trim + maiuscolo), come fa il client. */
function normalizeCode(code) {
  return String(code || '').trim().toUpperCase();
}

function constantTimeEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/* Hash atteso del codice d'accesso:
 * - APP_ACCESS_CODE_HASH: hash SHA-256 (esadecimale) del codice normalizzato — preferito;
 * - APP_ACCESS_CODE: codice in chiaro (compatibile, hash calcolato al volo);
 * - nessuno dei due: verifica non configurata (verifyAccessCode risponde sempre false). */
function expectedCodeHash(env) {
  const hash = env && env.APP_ACCESS_CODE_HASH;
  if (hash) return String(hash).trim().toLowerCase();
  const plain = env && env.APP_ACCESS_CODE;
  if (plain) return sha256Hex(normalizeCode(plain));
  return null;
}

function verifyAccessCode(code, env) {
  const expected = expectedCodeHash(env);
  if (!expected) return false;
  return constantTimeEqual(sha256Hex(normalizeCode(code)), expected);
}

function appConfigured(env) {
  return !!(expectedCodeHash(env) && env && env.APP_TOKEN_SECRET);
}

/* Token stateless: base64url(payload JSON) + '.' + HMAC-SHA256(base64url(payload), segreto).
 * Il payload non contiene dati sensibili: tipo, emissione, scadenza e (per le
 * aziende tenant) il soggetto: l'email con cui l'azienda ha effettuato
 * l'accesso. Senza soggetto il token resta quello dell'operatore V6. */
function signToken(secret, days, now, soggetto, epoch) {
  const t = Number.isFinite(now) ? now : Date.now();
  const exp = t + (Number(days) > 0 ? Number(days) : TOKEN_DAYS_DEFAULT) * 86400000;
  const claims = { typ: TOKEN_TYPE, iat: t, exp };
  const sub = String(soggetto || '').trim().toLowerCase();
  if (sub) claims.sub = sub;
  /* Epoch di sessione: SEMPRE nel payload, anche a 0 (prima revoca), così
   * incrementarlo sul server invalida TUTTI i token emessi prima
   * ("esci da tutti i dispositivi"), senza eccezioni. */
  claims.ep = Number.isFinite(epoch) && epoch > 0 ? epoch : 0;
  claims.jti = crypto.randomBytes(8).toString('hex');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const mac = crypto.createHmac('sha256', String(secret)).update(payload).digest('base64url');
  return payload + '.' + mac;
}

function verifyToken(token, secret, now) {
  const t = Number.isFinite(now) ? now : Date.now();
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'formato' };
  const mac = crypto.createHmac('sha256', String(secret)).update(parts[0]).digest('base64url');
  if (!constantTimeEqual(mac, parts[1])) return { ok: false, reason: 'firma' };
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch (_) {
    return { ok: false, reason: 'payload' };
  }
  if (!payload || payload.typ !== TOKEN_TYPE) return { ok: false, reason: 'tipo' };
  if (!Number.isFinite(payload.exp) || t > payload.exp) return { ok: false, reason: 'scaduto' };
  return { ok: true, exp: payload.exp, ep: Number(payload.ep) || 0, sub: typeof payload.sub === 'string' && payload.sub ? payload.sub : null };
}

module.exports = {
  TOKEN_DAYS_DEFAULT,
  appConfigured,
  expectedCodeHash,
  normalizeCode,
  sha256Hex,
  signToken,
  verifyAccessCode,
  verifyToken
};
