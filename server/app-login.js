/* PWA V6 — Metodi di accesso alternativi al lucchetto (TOTP + codice email).
 * Fase 4: accanto al codice d'accesso statico, l'admin puo' entrare con
 *  - TOTP (app authenticator, RFC 6238: SHA-1, 6 cifre, passo 30s, finestra +/-1
 *    con protezione replay: lo stesso timestep non puo' essere riusato);
 *  - un codice monouso a 6 cifre inviato via email all'indirizzo admin
 *    (vita breve di default: 10 minuti; la "vita mensile" dell'accesso sta
 *    nel token firmato, APP_TOKEN_DAYS, NON nel codice).
 * Modulo puro (nessuna I/O di rete): usato da server/server.js e testabile
 * in tests/run-tests.js. Nessuna dipendenza esterna: solo crypto. */
'use strict';

const crypto = require('crypto');

const TOTP_STEP = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW = 1;
const EMAIL_CODE_TTL_MS_DEFAULT = 10 * 60 * 1000;
const EMAIL_CODE_DIGITS = 6;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function constantTimeEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/* Base32 RFC 4648 (A-Z, 2-7): tollera spazi, trattini e maiuscole/minuscole
 * perche' la chiave viene trascritta a mano dall'app authenticator. */
function base32Decode(input) {
  const clean = String(input || '').toUpperCase().replace(/[\s\-=]/g, '');
  if (!clean) return null;
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (!out.length) return null;
  return Buffer.from(out);
}

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/* Accetta la chiave base32 nuda oppure l'intero URI otpauth:// generato
 * dal setup (estrae il parametro secret); in entrambi i casi ritorna il
 * Buffer del segreto o null. */
function parseTotpSecret(raw) {
  let s = String(raw || '').trim();
  if (!s) return null;
  if (/^otpauth:\/\//i.test(s)) {
    try {
      const q = new URL(s).searchParams;
      s = q.get('secret') || '';
    } catch (_) {
      return null;
    }
  }
  const buf = base32Decode(s);
  /* sotto i 16 byte (128 bit) il segreto e' debole: si rifiuta. */
  return buf && buf.length >= 16 ? buf : null;
}

/* HOTP RFC 4226 (SHA-1, troncamento dinamico, 6 cifre). */
function hotpAt(secretBuf, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac('sha1', secretBuf).update(msg).digest();
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

function totpAt(secretBuf, unixSeconds) {
  return hotpAt(secretBuf, Math.floor(unixSeconds / TOTP_STEP));
}

/* Verificatore TOTP con protezione replay in memoria: nella finestra +/-1
 * ogni timestep puo' essere usato UNA sola volta (un codice intercettato
 * non e' riusabile entro i 90 secondi di validita'). */
function createTotpVerifier(secretRaw) {
  const secret = parseTotpSecret(secretRaw);
  if (!secret) return null;
  const used = new Map();
  return {
    configured: true,
    verify(code, now) {
      const t = Number.isFinite(now) ? now : Math.floor(Date.now() / 1000);
      const candidate = String(code || '').replace(/\s+/g, '');
      if (!/^\d{6}$/.test(candidate)) return { ok: false, reason: 'formato' };
      const base = Math.floor(t / TOTP_STEP);
      for (let i = -TOTP_WINDOW; i <= TOTP_WINDOW; i++) {
        const counter = base + i;
        if (used.get(counter)) continue;
        if (constantTimeEqual(hotpAt(secret, counter), candidate)) {
          used.set(counter, true);
          for (const k of used.keys()) if (k < base - TOTP_WINDOW - 1) used.delete(k);
          return { ok: true, counter };
        }
      }
      return { ok: false, reason: 'codice' };
    },
    currentCode(now) {
      const t = Number.isFinite(now) ? now : Math.floor(Date.now() / 1000);
      return totpAt(secret, t);
    }
  };
}

function generateTotpSecret(bytes) {
  return base32Encode(crypto.randomBytes(Number.isFinite(bytes) && bytes >= 16 ? bytes : 20));
}

function otpauthUri(secretBase32, issuer, account) {
  const label = encodeURIComponent(String(issuer || 'V6') + ':' + String(account || 'admin'));
  const params = new URLSearchParams({
    secret: String(secretBase32),
    issuer: String(issuer || 'V6'),
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP)
  });
  return 'otpauth://totp/' + label + '?' + params.toString();
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function validEmail(value) {
  return EMAIL_RE.test(String(value || '').trim());
}

/* Confronto dell'email dichiarata con quella admin configurata: stesso
 * normale case-insensitive; mai un fallback permissivo. */
function emailMatches(configured, declared) {
  const a = normalizeEmail(configured);
  const b = normalizeEmail(declared);
  return !!a && !!b && a === b;
}

/* Store dei codici email: un solo codice attivo per email (una nuova
 * richiesta sostituisce il precedente), hash SHA-256 (mai il codice in
 * chiaro in memoria), vita breve, monouso. Clock iniettabile per i test. */
function createEmailCodeStore(opts) {
  const ttlMs = opts && Number.isFinite(opts.ttlMs) ? opts.ttlMs : EMAIL_CODE_TTL_MS_DEFAULT;
  const clock = opts && typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const codes = new Map();
  function issue(email) {
    const key = normalizeEmail(email);
    if (!validEmail(key)) return null;
    let code = '';
    for (let i = 0; i < EMAIL_CODE_DIGITS; i++) code += crypto.randomInt(0, 10);
    codes.set(key, { hash: sha256Hex(key + '|' + code), exp: clock() + ttlMs });
    return code;
  }
  function verify(email, code) {
    const key = normalizeEmail(email);
    const rec = codes.get(key);
    if (!rec) return false;
    if (clock() > rec.exp) {
      codes.delete(key);
      return false;
    }
    const candidate = String(code || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(candidate) || !constantTimeEqual(rec.hash, sha256Hex(key + '|' + candidate))) {
      return false;
    }
    codes.delete(key);
    return true;
  }
  function pending(email) {
    const rec = codes.get(normalizeEmail(email));
    return !!rec && clock() <= rec.exp;
  }
  function sweep() {
    const now = clock();
    for (const [k, rec] of codes) if (now > rec.exp) codes.delete(k);
  }
  function sizes() {
    return { codes: codes.size };
  }
  return { issue, verify, pending, sweep, sizes, ttlMs };
}

module.exports = {
  TOTP_STEP,
  TOTP_DIGITS,
  TOTP_WINDOW,
  EMAIL_CODE_TTL_MS_DEFAULT,
  EMAIL_CODE_DIGITS,
  base32Decode,
  base32Encode,
  parseTotpSecret,
  hotpAt,
  totpAt,
  createTotpVerifier,
  generateTotpSecret,
  otpauthUri,
  normalizeEmail,
  validEmail,
  emailMatches,
  createEmailCodeStore,
  sha256Hex
};
