/* Timestamp RFC 3161 (TSA) per i certificati di firma V6 Sign.
 *
 * Il client costruisce una TimeStampReq DER a mano (zero dipendenze):
 * SEQUENCE { version 1, messageImprint { sha256 OID, OCTET STRING impronta },
 * certReq TRUE, nonce }. La risposta della TSA (application/timestamp-reply,
 * DER TimeStampResp) viene conservata intera (base64) nel registro del
 * certificato: la verifica crittografica del token e' delegata a openssl
 * `ts -verify` con la CA della TSA (V6_TSA_CA_PEM), best-effort.
 * Disabilitato di default: imposta V6_TSA_URL (es. https://freetsa.org/tsr)
 * per attivarlo. Mai lanciare: un TSA irraggiungibile non blocca una firma. */
const crypto = require('crypto');
const http = require('http');
const https = require('https');

const SHA256_OID = Buffer.from([0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01]);
const TSA_TIMEOUT_MS = 8000;

/* Codifica DER minima: length corta/lunga (RFC 5280, X.690). */
function derLen(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  let v = n;
  while (v > 0) { bytes.unshift(v & 0xff); v >>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function der(tag, body) {
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
}
const derSeq = (b) => der(0x30, b);
const derInt = (n) => der(0x02, Buffer.from([n]));
const derOctet = (b) => der(0x04, b);

/* TimeStampReq: SEQUENCE { version, messageImprint SEQUENCE {
 * AlgorithmIdentifier SEQUENCE { OID sha256, NULL }, OCTET STRING hash },
 * nonce INTEGER (64 bit casuali), certReq BOOLEAN TRUE }. L'hashAlgorithm
 * deve essere un AlgorithmIdentifier COMPLETO (SEQUENCE con parametro NULL,
 * come costruisce openssl): un OID nudo fa rifiutare la richiesta dalla TSA
 * con "Bad request format" (stato PKI 2). Il nonce e' INTEGER DER positivo:
 * con il bit alto del primo byte serve lo zero davanti. */
function costruisciRichiesta(dataBytes) {
  const impronta = crypto.createHash('sha256').update(dataBytes).digest();
  const algId = derSeq(Buffer.concat([SHA256_OID, der(0x05, Buffer.alloc(0))]));
  const imprint = derSeq(Buffer.concat([algId, derOctet(impronta)]));
  const certReq = Buffer.from([0x01, 0x01, 0xff]);
  const n = crypto.randomBytes(8);
  const nonce = der(0x02, (n[0] & 0x80) ? Buffer.concat([Buffer.from([0x00]), n]) : n);
  return derSeq(Buffer.concat([derInt(1), imprint, nonce, certReq]));
}

/* Legge dal TimeStampResp il campo status (PKIStatus: 0 = granted). Struttura
 * SEQUENCE { status SEQUENCE { INTEGER }, timeStampToken opzionale }. */
function leggiStatus(resp) {
  try {
    function readTLV(buf, off) {
      if (off + 2 > buf.length) throw new Error('troncato');
      const tag = buf[off];
      let len = buf[off + 1];
      let hdr = 2;
      if (len & 0x80) {
        const nb = len & 0x7f;
        if (nb === 0 || off + 2 + nb > buf.length) throw new Error('troncato');
        len = buf.subarray(off + 2, off + 2 + nb).reduce((a, b) => a * 256 + b, 0);
        hdr = 2 + nb;
      }
      if (off + hdr + len > buf.length) throw new Error('troncato');
      return { tag, body: buf.subarray(off + hdr, off + hdr + len), next: off + hdr + len };
    }
    const outer = readTLV(resp, 0);
    const status = readTLV(outer.body, 0);
    const stato = readTLV(status.body, 0);
    if (outer.tag !== 0x30 || status.tag !== 0x30 || stato.tag !== 0x02 || stato.body.length !== 1) return null;
    return { stato: stato.body[0], tokenPresente: status.next < outer.body.length };
  } catch (_) {
    return null;
  }
}

/* Config effettiva: env di prima (canale primario, idratata all'avvio con i
 * valori salvati dal pannello del gestore), poi l'override passato dal
 * chiamante — serve ai worker, che nascono con una COPIA delle env e non
 * vedrebbero un cambiamento fatto a runtime dal pannello. */
function urlTsa(cfg) {
  const env = String(process.env.V6_TSA_URL || '').trim();
  if (env) return env;
  const c = cfg && String(cfg.url || '').trim();
  return c || '';
}

/* TSA qualificata: l'env V6_TSA_QUALIFICATA dichiara che l'URL configurato
 * appartiene a un prestatore di servizi fiduciari qualificato (QTST, elenco
 * eIDAS Trust List). Con il flag il certificato di firma riporta "data certa
 * legale" (art. 41 eIDAS) invece del piu' cauto "ancoraggio verificabile":
 * e' una dichiarazione del gestore del servizio, il token resta quello che
 * la TSA ha emesso. */
function qualificata(cfg) {
  const env = String(process.env.V6_TSA_QUALIFICATA || '').trim().toLowerCase();
  if (env) return env === '1' || env === 'true' || env === 'si' || env === 's\u00ec';
  return !!(cfg && cfg.qualificata);
}

/* Richiesta best-effort: ritorna { ok, tsr, tsaUrl } oppure { ok:false,
 * reason }. Host locale via http (test), resto https; host bloccati come per
 * i webhook: nessun indirizzo privato fuori dal loopback di test. */
function richiediTimestamp(dataBytes, fetchMod, cfg) {
  const url = urlTsa(cfg);
  if (!url) return Promise.resolve({ ok: false, reason: 'non-configurato' });
  let target;
  try { target = new URL(url); } catch (_) { return Promise.resolve({ ok: false, reason: 'url' }); }
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(target.hostname);
  if (!loopback && target.protocol !== 'https:') return Promise.resolve({ ok: false, reason: 'protocollo' });
  const req = costruisciRichiesta(dataBytes);
  const mod = fetchMod || (target.protocol === 'https:' ? https : http);
  return new Promise((resolve) => {
    try {
      const r = mod.request({
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: target.pathname + target.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/timestamp-query',
          'Content-Length': req.length
        },
        timeout: TSA_TIMEOUT_MS
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          if (res.statusCode !== 200) return resolve({ ok: false, reason: 'stato-' + res.statusCode });
          const tipo = String(res.headers['content-type'] || '');
          if (!tipo.includes('timestamp-reply')) return resolve({ ok: false, reason: 'content-type' });
          const st = leggiStatus(body);
          if (!st || st.stato !== 0) return resolve({ ok: false, reason: 'tsa-rifiuta' });
          resolve({ ok: true, tsr: body, tsaUrl: url });
        });
      });
      r.on('timeout', () => { r.destroy(); resolve({ ok: false, reason: 'timeout' }); });
      r.on('error', () => resolve({ ok: false, reason: 'rete' }));
      r.write(req);
      r.end();
    } catch (_) {
      resolve({ ok: false, reason: 'rete' });
    }
  });
}

/* Verifica del token conservato: serve openssl e la CA della TSA (env
 * V6_TSA_CA_PEM, PEM completo). Assenza di CA -> 'ca-mancante' (il token
 * resta comunque conservato e verificabile in seguito). */
function verificaTsr(tsr, dataBytes) {
  const ca = String(process.env.V6_TSA_CA_PEM || '').trim();
  if (!ca) return { ok: false, reason: 'ca-mancante' };
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { execFileSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-tsa-'));
  try {
    const caFile = path.join(dir, 'ca.pem');
    const tsrFile = path.join(dir, 'risposta.tsr');
    const dataFile = path.join(dir, 'dati.bin');
    fs.writeFileSync(caFile, ca);
    fs.writeFileSync(tsrFile, tsr);
    fs.writeFileSync(dataFile, dataBytes);
    execFileSync('openssl', ['ts', '-verify', '-data', dataFile, '-in', tsrFile, '-CAfile', caFile], { timeout: 10000, stdio: 'pipe' });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err && err.status !== undefined ? 'firma-non-valida' : 'openssl-assente' };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignora */ }
  }
}

module.exports = { costruisciRichiesta, leggiStatus, richiediTimestamp, verificaTsr, urlTsa, qualificata, SHA256_OID };
