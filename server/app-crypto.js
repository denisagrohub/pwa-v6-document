/* Cifratura a riposo per i dati di V6 Sign (PDF firmati, inviti, modelli,
 * envelope, chiavi partner). AES-256-GCM con chiave derivata:
 *  - V6_DATA_ENC_KEY (consigliata in produzione: base64/hex da 32 byte o
 *    passphrase, via scrypt con salt fisso 'v6-sign-data-v1');
 *  - in mancanza, derivata da APP_TOKEN_SECRET: la cifratura e' attiva di
 *    default senza configurazione aggiuntiva. Durante una rotazione si puo'
 *    impostare V6_DATA_ENC_KEY_PREVIOUS per leggere i file con la chiave
 *    precedente; la nuova chiave resta quella usata per le scritture.
 * Formato su disco: 'V6ENC1' + iv(12) + tag(16) + ciphertext. I file senza
 * magic si assumono plaintext (dati scritti prima del modulo): il fallback
 * e' esplicito in lettura, mai una scrittura in chiaro. */
const crypto = require('crypto');

const MAGIC = Buffer.from('V6ENC1', 'ascii');
const AAD = Buffer.from('v6-sign-data-v1', 'ascii');
let chiaveCache = null;
let chiaveSorgente = '';

function chiaveDaValore(valore) {
  const v = String(valore || '').trim();
  if (!v) return null;
  if (/^[A-Za-z0-9+/=_-]{43,44}$/.test(v.replace(/-/g, '+').replace(/_/g, '/'))) {
    const raw = Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (raw.length === 32) return raw;
  }
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, 'hex');
  return crypto.scryptSync(v, 'v6-sign-data-v1', 32);
}

function chiaviDati() {
  const env = String(process.env.V6_DATA_ENC_KEY || '').trim();
  const precedente = String(process.env.V6_DATA_ENC_KEY_PREVIOUS || '').trim();
  const token = String(process.env.APP_TOKEN_SECRET || '');
  const sorgente = JSON.stringify([env, precedente, token]);
  if (chiaveCache && chiaveSorgente === sorgente) return chiaveCache;
  const attuali = chiaveDaValore(env) || chiaveDaValore(token);
  const precedenteChiave = chiaveDaValore(precedente);
  const uniche = [];
  for (const k of [attuali, precedenteChiave]) if (k && !uniche.some((x) => x.equals(k))) uniche.push(k);
  chiaveCache = uniche;
  chiaveSorgente = sorgente;
  return chiaveCache;
}

function chiaveDati() {
  const chiavi = chiaviDati();
  return chiavi.length ? chiavi[0] : null;
}

function cifraBuffer(plaintext) {
  const k = chiaveDati();
  if (!k || !Buffer.isBuffer(plaintext)) return null;
  const iv = crypto.randomBytes(12);
  const ciph = crypto.createCipheriv('aes-256-gcm', k, iv, { authTagLength: 16 });
  ciph.setAAD(AAD);
  const body = Buffer.concat([ciph.update(plaintext), ciph.final()]);
  return Buffer.concat([MAGIC, iv, ciph.getAuthTag(), body]);
}

function decifraBuffer(blob) {
  const chiavi = chiaviDati();
  if (!chiavi.length || !Buffer.isBuffer(blob) || blob.length < MAGIC.length + 12 + 16 + 1) return null;
  if (!blob.subarray(0, MAGIC.length).equals(MAGIC)) return null;
  const iv = blob.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = blob.subarray(MAGIC.length + 12, MAGIC.length + 28);
  const body = blob.subarray(MAGIC.length + 28);
  for (const k of chiavi) {
    try {
      const dec = crypto.createDecipheriv('aes-256-gcm', k, iv, { authTagLength: 16 });
      dec.setAAD(AAD);
      dec.setAuthTag(tag);
      return Buffer.concat([dec.update(body), dec.final()]);
    } catch (_) { continue; }
  }
  return null;
}

function eCifrato(blob) {
  return Buffer.isBuffer(blob) && blob.length > MAGIC.length && blob.subarray(0, MAGIC.length).equals(MAGIC);
}

module.exports = { chiaveDati, cifraBuffer, decifraBuffer, eCifrato };
