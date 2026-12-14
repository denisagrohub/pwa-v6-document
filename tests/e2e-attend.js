/*
 * E2E V6 Attend: ciclo completo del servizio standalone su porte di test.
 *
 *   healthz → auth piattaforma → creazione sessione (webhook "sessione.creata"
 *   firmato ricevuto su hook locale) → isolamento tra piattaforme → attivazione
 *   con checkpoint casuali (scanner manuale) → evidenze corsista (esito
 *   coerente con la finestra reale) → errori strutturati (409/410/401) →
 *   chiusura API con esiti firmati → resoconto + verifica catena → attestato
 *   PDF → auto-chiusura scanner di una sessione finita → PWA servita →
 *   manomissione della catena rilevata.
 *
 * Avvio: node tests/e2e-attend.js
 */
const PORT = 4160;
const HOOK_PORT = 4161;
process.env.PORT = String(PORT);
process.env.V6_ATTEND_WEBHOOK_LOOPBACK = '1';
process.env.V6_ATTEND_ORIGIN = 'http://127.0.0.1:' + PORT + ',https://www.v6impresa.it';
process.env.V6_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v6attend-'));
process.env.V6_ATTEND_PARTNERS = [
  'lmsuno:v6at_' + 'a'.repeat(48) + ':v6wh_' + 's'.repeat(32),
  'lmsdue:v6at_' + 'b'.repeat(48) + ':v6wh_' + 't'.repeat(32)
].join(',');
process.env.APP_TOKEN_SECRET = 'segreto-e2e-attend';
/* Chiavi VAPID generate al volo: la PWA corsista puo' registrarsi per le
 * notifiche Web Push e lo scanner puo' spedire. */
try {
  const wp = require('../server/node_modules/web-push');
  const chiavi = wp.generateVAPIDKeys();
  process.env.V6_ATTEND_VAPID_PUBLIC_KEY = chiavi.publicKey;
  process.env.V6_ATTEND_VAPID_PRIVATE_KEY = chiavi.privateKey;
} catch (_) { /* web-push assente: i test push si adattano */ }

const http = require('http');
const crypto = require('crypto');
const attend = require('../server/app-attend.js');
const srv = require('../server/server-attend.js');

/* ---------- Helper WebAuthn (simula passkey del telefono) ---------- */
const RP_ID = '127.0.0.1';
const ORIGINE = 'http://127.0.0.1:' + PORT;

function cborCodifica(valore) {
  if (Buffer.isBuffer(valore)) {
    const testa = valore.length < 24 ? Buffer.from([0x40 + valore.length])
      : valore.length < 256 ? Buffer.from([0x58, valore.length])
      : Buffer.from([0x59, valore.length >> 8, valore.length & 255]);
    return Buffer.concat([testa, valore]);
  }
  if (typeof valore === 'string') {
    const corpo = Buffer.from(valore, 'utf8');
    const testa = corpo.length < 24 ? Buffer.from([0x60 + corpo.length]) : Buffer.from([0x78, corpo.length]);
    return Buffer.concat([testa, corpo]);
  }
  if (typeof valore === 'number') {
    if (valore >= 0) return valore < 24 ? Buffer.from([valore]) : Buffer.from([0x18, valore]);
    const n = -1 - valore;
    return n < 24 ? Buffer.from([0x20 + n]) : Buffer.from([0x38, n]);
  }
  if (Array.isArray(valore)) {
    const parti = valore.length < 24 ? [Buffer.from([0x80 + valore.length])] : [Buffer.from([0x98, valore.length])];
    for (const v of valore) parti.push(cborCodifica(v));
    return Buffer.concat(parti);
  }
  if (valore && typeof valore === 'object') {
    const chiavi = Object.keys(valore);
    const parti = chiavi.length < 24 ? [Buffer.from([0xa0 + chiavi.length])] : [Buffer.from([0xb8, chiavi.length])];
    for (const k of chiavi) { parti.push(cborCodifica(k)); parti.push(cborCodifica(valore[k])); }
    return Buffer.concat(parti);
  }
  throw new Error('cborCodifica: tipo non supportato');
}

function chiaveWebauthn() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  return { publicKey, privateKey, jwk };
}

function coseKeyDa(jwk) {
  return cborCodifica({ 1: 2, 3: -7, '-1': 1, '-2': Buffer.from(jwk.x, 'base64url'), '-3': Buffer.from(jwk.y, 'base64url') });
}

function clientData(tipo, challenge, origine) {
  return Buffer.from(JSON.stringify({ type: tipo, challenge, origin: origine || ORIGINE })).toString('base64url');
}

function attestazione(jwk, credId) {
  const rpIdHash = crypto.createHash('sha256').update(RP_ID).digest();
  const aaguid = Buffer.alloc(16);
  const authData = Buffer.concat([
    rpIdHash,
    Buffer.from([0x45]),
    Buffer.from([0, 0, 0, 0]),
    aaguid,
    (() => { const l = Buffer.alloc(2); l.writeUInt16BE(credId.length); return l; })(),
    credId,
    coseKeyDa(jwk)
  ]);
  return cborCodifica({ fmt: 'none', attStmt: {}, authData }).toString('base64url');
}

function asserzione(privateKey, credIdB64u, challenge, flags, signCount, manomessa) {
  const rpIdHash = crypto.createHash('sha256').update(RP_ID).digest();
  const authData = Buffer.concat([rpIdHash, Buffer.from([flags]), (() => { const c = Buffer.alloc(4); c.writeUInt32BE(signCount); return c; })()]);
  const cd = clientData('webauthn.get', challenge);
  const daFirmare = Buffer.concat([authData, crypto.createHash('sha256').update(Buffer.from(cd, 'base64url')).digest()]);
  let sig = crypto.sign('sha256', daFirmare, privateKey);
  if (manomessa) sig[sig.length - 1] ^= 0xff;
  return {
    id: credIdB64u,
    clientDataJSON: cd,
    authenticatorData: authData.toString('base64url'),
    signature: sig.toString('base64url')
  };
}

function frameDataUrl(sem) {
  return 'data:image/jpeg;base64,' + Buffer.from('frame-liveness-' + sem).toString('base64');
}

let passed = 0, failures = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  \u2713 ' + msg); }
  else { failures++; console.error('  \u2717 ' + msg); }
}

const KEY_UNO = 'v6at_' + 'a'.repeat(48);
const KEY_DUE = 'v6at_' + 'b'.repeat(48);
const hookRicevuti = [];

const hook = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    hookRicevuti.push({ headers: req.headers, body });
    res.writeHead(200); res.end('ok');
  });
});

function richiesta(method, percorso, corpo, chiave) {
  return new Promise((risolvi, rifiuta) => {
    const dati = corpo === undefined ? null : Buffer.from(JSON.stringify(corpo));
    const req = http.request({
      host: '127.0.0.1', port: PORT, method, path: percorso,
      headers: Object.assign(
        dati ? { 'Content-Type': 'application/json', 'Content-Length': dati.length } : {},
        chiave ? { Authorization: 'Bearer ' + chiave } : {}
      )
    }, (res) => {
      const parti = [];
      res.on('data', (c) => parti.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(parti);
        const ct = String(res.headers['content-type'] || '');
        risolvi({ status: res.statusCode, ct, json: ct.includes('json') ? JSON.parse(buf.toString('utf8')) : null, buf });
      });
    });
    req.on('error', rifiuta);
    if (dati) req.end(dati); else req.end();
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function aspetta(cond, timeoutMs, passoMs) {
  const inizio = Date.now();
  return new Promise((risolvi) => {
    (function giro() {
      const v = cond();
      if (v) return risolvi(v);
      if (Date.now() - inizio > timeoutMs) return risolvi(null);
      setTimeout(giro, passoMs || 200);
    })();
  });
}

(async () => {
  await new Promise((r) => hook.listen(HOOK_PORT, r));
  await new Promise((r) => srv.server.listen(PORT, r));
  const B = 'http://127.0.0.1:' + PORT;
  const HOOK_URL = 'http://127.0.0.1:' + HOOK_PORT + '/hook';

  console.log('\n[1] health e autenticazione');
  const health = await richiesta('GET', '/healthz');
  ok(health.status === 200 && health.json.servizio === 'v6-attend', 'healthz ok');
  const noKey = await richiesta('GET', '/api/v1/attend/sessioni');
  ok(noKey.status === 401, 'API senza chiave → 401');
  const badKey = await richiesta('GET', '/api/v1/attend/sessioni', undefined, 'v6at_' + 'z'.repeat(48));
  ok(badKey.status === 401, 'chiave sconosciuta → 401');

  console.log('\n[2] creazione sessione + webhook firmato');
  const ora = Date.now();
  const crea = await richiesta('POST', '/api/v1/attend/sessioni', {
    corso: 'Sicurezza sul lavoro — modulo base',
    inizioAt: ora + 1000,
    fineAt: ora + 180000,
    tolleranzaMin: 1,
    sogliaPercentuale: 70,
    checkpointCount: 3,
    webhookUrl: HOOK_URL,
    corsisti: [
      { nome: 'Mario Rossi', email: 'mario@esempio.it' },
      { nome: 'Luigi Bianchi', email: 'luigi@esempio.it' }
    ]
  }, KEY_UNO);
  ok(crea.status === 201 && crea.json.ok, 'sessione creata (201)');
  ok(crea.json.tokens.length === 2 && crea.json.tokens[0].token.startsWith(attend.TOKEN_CORSISTA_PREFIX), '2 token corsista v6atc_');
  ok(crea.json.sessione.catenaLunghezza === 1 && crea.json.sessione.catenaIntegra, 'catena: solo genesi, integra');
  ok(!JSON.stringify(crea.json).includes('tokenHash'), 'nessun tokenHash in risposta');
  const id = crea.json.sessione.id;
  const tokMario = crea.json.tokens[0].token;
  const tokLuigi = crea.json.tokens[1].token;

  await sleep(300);
  const creataHook = hookRicevuti.find((h) => h.body.includes('sessione.creata'));
  ok(!!creataHook, 'webhook "sessione.creata" ricevuto su hook');
  if (creataHook) {
    const sig = String(creataHook.headers['x-v6-signature'] || '');
    const atteso = attend.verificaFirmaEsito
      ? saasVerifica(sig, creataHook.body)
      : false;
    ok(atteso, 'firma webhook X-V6-Signature valida');
  }

  console.log('\n[2b] notifiche push corsista (Web Push)');
  const chiave = await richiesta('GET', '/api/v1/attend/push/chiave');
  ok(chiave.status === 200 && chiave.json.ok && chiave.json.publicKey, 'chiave VAPID pubblica servita');
  const pushBad = await richiesta('POST', '/api/v1/attend/corsista/' + tokMario + '/push', { abbonamento: { endpoint: 'http://insicuro.example/push', keys: { p256dh: 'x', auth: 'y' } } });
  ok(pushBad.status === 400 && pushBad.json.codice === 'abbonamento_non_valido', 'abbonamento http (non https) rifiutato');
  const abbonamentoOk = { endpoint: 'https://push.example/abc', keys: { p256dh: 'chiave-p256dh-di-prova', auth: 'auth-di-prova' } };
  const pushOk = await richiesta('POST', '/api/v1/attend/corsista/' + tokMario + '/push', { abbonamento: abbonamentoOk });
  ok(pushOk.status === 200 && pushOk.json.ok && pushOk.json.dispositivi === 1, 'abbonamento push registrato (1 dispositivo)');
  const pushDoppio = await richiesta('POST', '/api/v1/attend/corsista/' + tokMario + '/push', { abbonamento: abbonamentoOk });
  ok(pushDoppio.status === 200 && pushDoppio.json.dispositivi === 1, 'stesso endpoint registrato due volte non duplica');
  const pushLuigi = await richiesta('POST', '/api/v1/attend/corsista/' + tokLuigi + '/push', { abbonamento: { endpoint: 'https://push.example/luigi', keys: { p256dh: 'k2', auth: 'a2' } } });
  ok(pushLuigi.status === 200 && pushLuigi.json.dispositivi === 1, 'secondo corsista registra il suo device');

  console.log('\n[3] isolamento tra piattaforme');
  const creaDue = await richiesta('POST', '/api/v1/attend/sessioni', {
    corso: 'Corso altra piattaforma',
    inizioAt: ora + 1000, fineAt: ora + 180000,
    tolleranzaMin: 1, corsisti: [{ nome: 'Anna Verdi' }]
  }, KEY_DUE);
  ok(creaDue.status === 201, 'seconda piattaforma crea la sua sessione');
  const incursor = await richiesta('GET', '/api/v1/attend/sessioni/' + id, undefined, KEY_DUE);
  ok(incursor.status === 404, 'sessione di lmsuno invisibile a lmsdue (404)');

  console.log('\n[4] validazione input');
  const breve = await richiesta('POST', '/api/v1/attend/sessioni', {
    corso: 'X', inizioAt: ora, fineAt: ora + 1000, corsisti: [{ nome: 'Bo' }]
  }, KEY_UNO);
  ok(breve.status === 400 && breve.json.codice === 'corso_non_valido', 'corso troppo corto → 400 corso_non_valido');
  const dup = await richiesta('POST', '/api/v1/attend/sessioni', {
    corso: 'Corso ok', inizioAt: ora, fineAt: ora + 1000,
    corsisti: [{ nome: 'Bo' }, { nome: 'bo' }]
  }, KEY_UNO);
  ok(dup.status === 400 && dup.json.codice === 'corsista_duplicato', 'corsista duplicato → 400');

  console.log('\n[5] evidenza prima dell\u2019attivazione');
  const presto = await richiesta('POST', '/api/v1/attend/corsista/' + tokMario + '/evidenza', { checkpoint: 1, foto: '' });
  ok(presto.status === 409 && presto.json.codice === 'sessione_non_attiva', 'evidenza su sessione non attiva → 409');

  console.log('\n[6] attivazione (scanner) e checkpoint casuali');
  await aspetta(() => Date.now() >= ora + 1000, 5000, 100);
  srv.scrutaEInvia();
  const sess = await richiesta('GET', '/api/v1/attend/sessioni/' + id, undefined, KEY_UNO);
  ok(sess.json.sessione.status === 'attiva', 'sessione attiva dopo lo scanner');
  const cps = sess.json.sessione.checkpoints;
  ok(cps.length === 3 && cps.every((c) => c.ts > ora && c.ts < ora + 180000), '3 checkpoint casuali nella finestra');
  ok(cps.every((c, i) => i === 0 || c.ts >= cps[i - 1].ts), 'checkpoint ordinati');
  ok(cps.every((c) => Number.isInteger(c.catenaN) && c.catenaN >= 1), 'checkpoint legati alla catena (catenaN)');
  const stato = await richiesta('GET', '/api/v1/attend/corsista/' + tokMario);
  ok(stato.json.ok && stato.json.io && stato.json.io.nome === 'Mario Rossi', 'stato corsista ok');

  console.log('\n[7] evidenze con esito coerente alla finestra reale');
  const tollMs = 60000;
  const cp1 = cps[0];
  const oraRisposta = Date.now();
  const atteso = oraRisposta < cp1.ts - tollMs ? 'presto'
    : oraRisposta <= cp1.ts + tollMs ? 'presente'
    : oraRisposta <= cp1.ts + tollMs * 2 ? 'in_ritardo' : 'tardi';
  const foto = 'data:image/jpeg;base64,' + Buffer.from('foto-e2e-mario').toString('base64');
  const ev1 = await richiesta('POST', '/api/v1/attend/corsista/' + tokMario + '/evidenza', { checkpoint: cp1.n, foto });
  if (atteso === 'presto') {
    ok(ev1.status === 409 && ev1.json.codice === 'checkpoint_non_aperto', 'evidenza troppo presto → 409 checkpoint_non_aperto');
  } else if (atteso === 'tardi') {
    ok(ev1.status === 410 && ev1.json.codice === 'finestra_chiusa', 'evidenza cp1 troppo tarda → 410 finestra_chiusa');
  } else {
    ok(ev1.status === 200 && ev1.json.esito.esito === atteso, 'evidenza cp1 → ' + atteso);
    ok(ev1.json.esito.fotoSha256 && ev1.json.esito.fotoSha256.length === 64, 'hash foto registrato');
    const doppio = await richiesta('POST', '/api/v1/attend/corsista/' + tokMario + '/evidenza', { checkpoint: cp1.n, foto: '' });
    ok(doppio.status === 409 && doppio.json.codice === 'gia_risposto', 'seconda evidenza stesso checkpoint → 409 gia_risposto');
  }
  const fotoGrossa = 'data:image/jpeg;base64,' + Buffer.from('x'.repeat(attend.FOTO_MAX_BYTES + 10)).toString('base64');
  const evGrossa = await richiesta('POST', '/api/v1/attend/corsista/' + tokLuigi + '/evidenza', { checkpoint: cps[1].n, foto: fotoGrossa });
  ok([409, 413, 410].includes(evGrossa.status), 'foto oltre limite → 413 (o 409/410 se finestra non aperta/gia\u2019 chiusa)');
  const cpSbagliato = await richiesta('POST', '/api/v1/attend/corsista/' + tokLuigi + '/evidenza', { checkpoint: 99, foto: '' });
  ok(cpSbagliato.status === 404 && cpSbagliato.json.codice === 'checkpoint_sconosciuto', 'checkpoint inesistente → 404');
  const tokenBad = await richiesta('GET', '/api/v1/attend/corsista/v6atc_' + 'f'.repeat(48));
  ok(tokenBad.status === 401, 'token corsista invalido → 401');

  console.log('\n[8] chiusura, resoconto, verifica catena, attestato');
  const chiudi = await richiesta('POST', '/api/v1/attend/sessioni/' + id + '/chiudi', {}, KEY_UNO);
  ok(chiudi.status === 200 && chiudi.json.ok && chiudi.json.catenaIntegra, 'chiusura ok, catena integra');
  ok(chiudi.json.esiti.length === 2 && chiudi.json.firme.length === 2, 'esiti + firme per 2 corsisti');
  const reso = await richiesta('GET', '/api/v1/attend/sessioni/' + id + '/resoconto', undefined, KEY_UNO);
  ok(reso.json.ok && reso.json.resoconto.riepilogo.corsisti === 2, 'resoconto con riepilogo');
  ok(reso.json.resoconto.corsisti.every((c) => c.continuita >= 0 && c.continuita <= 100), 'continuita\u2019 in percentuale');
  const verifica = await richiesta('GET', '/api/v1/attend/sessioni/' + id + '/verifica', undefined, KEY_UNO);
  ok(verifica.json.ok && verifica.json.verifica.integra, 'verifica catena: integra');
  const attestato = await richiesta('GET', '/api/v1/attend/sessioni/' + id + '/attestato/' + crea.json.tokens[0].id, undefined, KEY_UNO);
  ok(attestato.status === 200 && attestato.ct === 'application/pdf' && attestato.buf.slice(0, 4).toString() === '%PDF', 'attestato PDF valido');
  const chiudiBis = await richiesta('POST', '/api/v1/attend/sessioni/' + id + '/chiudi', {}, KEY_UNO);
  ok(chiudiBis.status === 409 && chiudiBis.json.codice === 'gia_chiusa', 'doppia chiusura → 409 gia_chiusa');

  console.log('\n[9] auto-chiusura scanner di una sessione finita');
  const passata = await richiesta('POST', '/api/v1/attend/sessioni', {
    corso: 'Corso gia\u2019 finito',
    inizioAt: Date.now() - 600000,
    fineAt: Date.now() - 300000,
    tolleranzaMin: 1,
    webhookUrl: HOOK_URL,
    corsisti: [{ nome: 'Franco Blu' }]
  }, KEY_UNO);
  ok(passata.status === 201, 'sessione passata creata (programmata)');
  const prima = hookRicevuti.length;
  srv.scrutaEInvia();
  const chiusa = await richiesta('GET', '/api/v1/attend/sessioni/' + passata.json.sessione.id, undefined, KEY_UNO);
  ok(chiusa.json.sessione.status === 'chiusa', 'scanner ha chiuso la sessione finita');
  await sleep(200);
  const hookChiusa = hookRicevuti.slice(prima).find((h) => h.body.includes('sessione.chiusa'));
  ok(!!hookChiusa, 'webhook "sessione.chiusa" ricevuto');

  console.log('\n[10] PWA e dispatcher webhook');
  const pwa = await richiesta('GET', '/attend');
  ok(pwa.status === 200 && pwa.ct.includes('text/html') && pwa.buf.toString('utf8').includes('V6 Attend'), 'PWA attend.html servita');
  const hookBis = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
  await new Promise((r) => hookBis.listen(4162, r));
  const esitoWebhook = await srv.dispatchAttendWebhook('http://127.0.0.1:4162/prova', '{"event":"test"}', 'v6wh_test');
  ok(esitoWebhook.ok === true, 'dispatcher webhook http loopback (test) ok');
  const esitoPrivato = await srv.dispatchAttendWebhook('http://169.254.169.254/x', '{}', 'v6wh_test');
  ok(esitoPrivato.ok === false, 'anti-SSRF: metadata endpoint bloccato');
  hookBis.close();

  console.log('\n[11] manomissione della catena rilevata');
  const s = srv.store.get(id);
  const vo = s.catena.find((v) => v.tipo === 'evidenza') || s.catena[1];
  const copia = vo.dettaglio;
  vo.dettaglio = copia + 'X';
  const dopoManomissione = await richiesta('GET', '/api/v1/attend/sessioni/' + id + '/verifica', undefined, KEY_UNO);
  ok(dopoManomissione.json.verifica.integra === false, 'catena manomessa → non integra');
  vo.dettaglio = copia;
  const ripristinata = await richiesta('GET', '/api/v1/attend/sessioni/' + id + '/verifica', undefined, KEY_UNO);
  ok(ripristinata.json.verifica.integra === true, 'catena ripristinata → integra');

  console.log('\n[12] verifica identita: WebAuthn + liveness');
  const oraId = Date.now();
  const creaId = await richiesta('POST', '/api/v1/attend/sessioni', {
    corso: 'Corso con verifica di identita\u2019',
    inizioAt: oraId + 1000, fineAt: oraId + 120000,
    tolleranzaMin: 1, checkpointCount: 2, verificaIdentita: true,
    corsisti: [{ nome: 'Antonio Esposito', email: 'antonio@esempio.it' }]
  }, KEY_UNO);
  ok(creaId.status === 201 && creaId.json.sessione.verificaIdentita === true, 'sessione con verificaIdentita creata');
  const idId = creaId.json.sessione.id;
  const tokAntonio = creaId.json.tokens[0].token;
  const { privateKey, jwk } = chiaveWebauthn();
  const credIdAntonio = crypto.randomBytes(32);
  const credIdB64u = credIdAntonio.toString('base64url');

  const stId = await richiesta('GET', '/api/v1/attend/corsista/' + tokAntonio);
  ok(stId.json.ok && stId.json.identita && stId.json.identita.richiesta === true && stId.json.identita.registrata === false, 'stato: identita richiesta, non registrata');
  ok(!!stId.json.sfida && stId.json.sfida.valore, 'sfida di registrazione emessa');
  const sfReg = stId.json.sfida.valore;

  const regSfidaSbagliata = await richiesta('POST', '/api/v1/attend/corsista/' + tokAntonio + '/credenziale', {
    clientDataJSON: clientData('webauthn.create', sfReg + 'x'),
    attestationObject: attestazione(jwk, credIdAntonio)
  });
  ok(regSfidaSbagliata.status === 400 && regSfidaSbagliata.json.codice === 'sfida_non_valida', 'registrazione con sfida sbagliata → 400');

  const ORIGINE_PWA = 'https://www.v6impresa.it';
  const regEsterna = await richiesta('POST', '/api/v1/attend/corsista/' + tokAntonio + '/credenziale', {
    clientDataJSON: clientData('webauthn.create', sfReg, 'https://esempio-estraneo.example'),
    attestationObject: attestazione(jwk, credIdAntonio)
  });
  ok(regEsterna.status === 403 && regEsterna.json.codice === 'origine_non_valida', 'registrazione da origine esterna \u2192 403 origine_non_valida');
  const statoDopoEsterna = await richiesta('GET', '/api/v1/attend/corsista/' + tokAntonio);
  ok(statoDopoEsterna.json.ok && statoDopoEsterna.json.identita.registrata === false, 'origine esterna rifiutata: corsista ancora senza credenziale');

  const reg = await richiesta('POST', '/api/v1/attend/corsista/' + tokAntonio + '/credenziale', {
    clientDataJSON: clientData('webauthn.create', sfReg, ORIGINE_PWA),
    attestationObject: attestazione(jwk, credIdAntonio)
  });
  ok(reg.status === 200 && reg.json.ok && reg.json.credId === credIdB64u, 'passkey registrata dall\u2019origine della PWA su V6 Impresa');
  const regBis = await richiesta('POST', '/api/v1/attend/corsista/' + tokAntonio + '/credenziale', {
    clientDataJSON: clientData('webauthn.create', sfReg),
    attestationObject: attestazione(jwk, credIdAntonio)
  });
  ok(regBis.status === 409 && regBis.json.codice === 'gia_registrato', 'seconda registrazione → 409 gia_registrato');
  const credSenza = await richiesta('POST', '/api/v1/attend/corsista/' + tokLuigi + '/credenziale', { clientDataJSON: 'e30', attestationObject: 'oQ' });
  ok(credSenza.status === 400 && credSenza.json.codice === 'verifica_non_richiesta', 'credenziale su sessione senza verificaIdentita → 400');

  await aspetta(() => Date.now() >= oraId + 1000, 5000, 100);
  srv.scrutaEInvia();
  let aperto = null;
  const attesaMax = Date.now() + 60000;
  while (Date.now() < attesaMax && !aperto) {
    const r = await richiesta('GET', '/api/v1/attend/corsista/' + tokAntonio);
    if (r.json.ok && r.json.prossimo && r.json.prossimo.apertoDa <= Date.now()) aperto = r.json;
    else await sleep(300);
  }
  ok(!!aperto && !!aperto.sfida, 'checkpoint aperto con sfida di asserzione');
  const sfidaCp = aperto.sfida.valore;
  const cpAperto = aperto.prossimo.n;

  const evSenzaWa = await richiesta('POST', '/api/v1/attend/corsista/' + tokAntonio + '/evidenza', { checkpoint: cpAperto, frames: [frameDataUrl(1), frameDataUrl(2)] });
  ok(evSenzaWa.status === 403 && evSenzaWa.json.codice === 'credenziale_non_corrispondente', 'evidenza senza WebAuthn rifiutata (' + evSenzaWa.status + ' ' + evSenzaWa.json.codice + ')');

  const waUvOff = asserzione(privateKey, credIdB64u, sfidaCp, 0x01, 1, false);
  const evUvOff = await richiesta('POST', '/api/v1/attend/corsista/' + tokAntonio + '/evidenza', { checkpoint: cpAperto, frames: [frameDataUrl(1), frameDataUrl(2)], webauthn: waUvOff });
  ok(evUvOff.status === 403 && evUvOff.json.codice === 'utente_non_verificato', 'asserzione senza UV (no biometria) → 403');

  const waFalsa = asserzione(privateKey, credIdB64u, sfidaCp, 0x05, 1, true);
  const evFalsa = await richiesta('POST', '/api/v1/attend/corsista/' + tokAntonio + '/evidenza', { checkpoint: cpAperto, frames: [frameDataUrl(1), frameDataUrl(2)], webauthn: waFalsa });
  ok(evFalsa.status === 403 && evFalsa.json.codice === 'firma_non_valida', 'firma WebAuthn manomessa → 403');

  const waOk = asserzione(privateKey, credIdB64u, sfidaCp, 0x05, 1, false);
  const evDuplicata = await richiesta('POST', '/api/v1/attend/corsista/' + tokAntonio + '/evidenza', { checkpoint: cpAperto, frames: [frameDataUrl(1), frameDataUrl(1)], webauthn: waOk });
  ok(evDuplicata.status === 400 && evDuplicata.json.codice === 'frame_duplicato', 'frame identici (liveness falsa) → 400 frame_duplicato');

  const evUnFrame = await richiesta('POST', '/api/v1/attend/corsista/' + tokAntonio + '/evidenza', { checkpoint: cpAperto, frames: [frameDataUrl(1)], webauthn: waOk });
  ok(evUnFrame.status === 400 && evUnFrame.json.codice === 'liveness_mancante', 'un solo frame → 400 liveness_mancante');

  const waRiuso = asserzione(privateKey, credIdB64u, sfidaCp, 0x05, 2, false);
  const evOk = await richiesta('POST', '/api/v1/attend/corsista/' + tokAntonio + '/evidenza', { checkpoint: cpAperto, frames: [frameDataUrl(1), frameDataUrl(2), frameDataUrl(3)], webauthn: waRiuso });
  ok(evOk.status === 200 && evOk.json.ok, 'evidenza con passkey + 3 frame distinta accettata');
  ok(evOk.json.ok && evOk.json.esito && evOk.json.esito.esito, 'esito restituito: ' + (evOk.json.esito && evOk.json.esito.esito));

  const waReplay = asserzione(privateKey, credIdB64u, sfidaCp, 0x05, 3, false);
  const evReplay = await richiesta('POST', '/api/v1/attend/corsista/' + tokAntonio + '/evidenza', { checkpoint: cpAperto, frames: [frameDataUrl(4), frameDataUrl(5)], webauthn: waReplay });
  ok([409, 400].includes(evReplay.status), 'replay della stessa sfida rifiutato (' + evReplay.status + ' ' + evReplay.json.codice + ')');

  const verificaId = await richiesta('GET', '/api/v1/attend/sessioni/' + idId + '/verifica', undefined, KEY_UNO);
  ok(verificaId.json.ok && verificaId.json.verifica.integra, 'catena integra anche con credenziale + evidenze firmate');

  console.log('\n[13] retention delle foto (DPIA: 90 giorni, poi via)');
  const fsFoto = require('fs');
  const pathFoto = require('path');
  const dirFoto = process.env.V6_DATA_DIR;
  const nomeRecente = 'v6-attend-foto-' + passata.json.sessione.id + '-prova-1.bin';
  const nomeScaduta = 'v6-attend-foto-' + id + '-prova-1.bin';
  fsFoto.writeFileSync(pathFoto.join(dirFoto, nomeRecente), Buffer.from('foto-recente'));
  fsFoto.writeFileSync(pathFoto.join(dirFoto, nomeScaduta), Buffer.from('foto-scaduta'));
  const sFoto = srv.store.get(id);
  ok(!!sFoto && sFoto.status === 'chiusa', 'sessione principale chiusa: la retention le si applica');
  sFoto.chiusaAt = Date.now() - 91 * 86400000;
  srv.sweepFotoRetention();
  ok(!fsFoto.existsSync(pathFoto.join(dirFoto, nomeScaduta)), 'foto oltre la retention (90gg) eliminate dal disco dallo scanner');
  ok(fsFoto.existsSync(pathFoto.join(dirFoto, nomeRecente)), 'foto di una sessione chiusa da poco resta (retention rispettata)');
  const fotoDash = await richiesta('POST', '/api/v1/attend/dashboard/foto/elimina', { sessioneId: id }, KEY_UNO);
  ok(fotoDash.status === 200 && fotoDash.json.ok && fotoDash.json.retentionGiorni === 90, 'l\u2019azienda puo\u2019 anticipare l\u2019eliminazione delle foto dalla dashboard');
  fsFoto.unlinkSync(pathFoto.join(dirFoto, nomeRecente));

  console.log('\n[14] sfida numero anti-proxy (policy verifica, round manuale, registro verificabile)');
  const oraB = Date.now();
  const creaB = await richiesta('POST', '/api/v1/attend/sessioni', {
    corso: 'Corso con sfida numero',
    inizioAt: oraB + 1000,
    fineAt: oraB + 180000,
    tolleranzaMin: 30,
    checkpointCount: 3,
    webhookUrl: HOOK_URL,
    verifica: { sfidaNumero: 'automatico', ttlSec: 600 },
    sogliaPercentuale: 30,
    docente: { nome: 'Anna Docente', email: 'anna@esempio.it' },
    corsisti: [{ nome: 'Mario Rossi' }, { nome: 'Luigi Bianchi' }]
  }, KEY_UNO);
  ok(creaB.status === 201 && creaB.json.sessione.verifica.sfidaNumero === 'automatico', 'sessione con policy verifica sfidaNumero automatico (201)');
  const policyCattiva = await richiesta('POST', '/api/v1/attend/sessioni', {
    corso: 'Policy errata', inizioAt: oraB, fineAt: oraB + 60000, tolleranzaMin: 30,
    verifica: { sfidaNumero: 'on' }, corsisti: [{ nome: 'Bo Poli' }]
  }, KEY_UNO);
  ok(policyCattiva.status === 400 && policyCattiva.json.codice === 'verifica_non_valida', 'policy sfidaNumero non valida \u2192 400 verifica_non_valida');
  const idB = creaB.json.sessione.id;
  const tokBMario = creaB.json.tokens[0].token;
  const tokBLuigi = creaB.json.tokens[1].token;
  const tokDocenteB = creaB.json.docenteToken;
  ok(typeof tokDocenteB === 'string' && tokDocenteB.startsWith(attend.TOKEN_DOCENTE_PREFIX), 'token docente emesso');

  await aspetta(() => Date.now() >= oraB + 1000, 5000, 100);
  srv.scrutaEInvia();
  let sfidaMario = null;
  for (let i = 0; i < 20 && !sfidaMario; i++) {
    const r = await richiesta('GET', '/api/v1/attend/corsista/' + tokBMario);
    if (r.json.ok && r.json.numeroSfida) sfidaMario = r.json.numeroSfida;
    else await sleep(200);
  }
  ok(!!sfidaMario && sfidaMario.opzioni.length === 3, 'stato corsista: 3 opzioni della sfida numero mentre la finestra e\u2019 aperta');
  const sfidaMario2 = await richiesta('GET', '/api/v1/attend/corsista/' + tokBMario);
  ok(sfidaMario2.json.ok && JSON.stringify(sfidaMario2.json.numeroSfida.opzioni) === JSON.stringify(sfidaMario.opzioni), 'opzioni deterministiche per corsista (nessuna fuga ad ogni poll)');
  const schermo = await richiesta('GET', '/api/v1/attend/docente/' + tokDocenteB + '/sfida');
  ok(schermo.status === 200 && schermo.json.ok && schermo.json.sfida && schermo.json.sfida.attiva === true, 'schermo docente: round attivo con il target');
  const target = schermo.json.sfida.target;
  ok(sfidaMario.opzioni.includes(target), 'il target del docente e\u2019 una delle tre opzioni del corsista');
  ok(sfidaMario.opzioni.filter((o) => o === target).length === 1, 'il target compare una volta sola tra le opzioni');

  const sbagli = sfidaMario.opzioni.find((o) => o !== target);
  const evSbaglio = await richiesta('POST', '/api/v1/attend/corsista/' + tokBMario + '/evidenza', { checkpoint: sfidaMario.n, numero: sbagli, sorgente: 'pc' });
  ok(evSbaglio.status === 200 && evSbaglio.json.esito.esito === 'sfida_fallita' && evSbaglio.json.esito.motivo === 'numero_errato', 'numero sbagliato \u2192 evidenza sfida_fallita (checkpoint mancato)');
  const sorgenteCattiva = await richiesta('POST', '/api/v1/attend/corsista/' + tokBLuigi + '/evidenza', { checkpoint: sfidaMario.n, numero: target, sorgente: 'tablet' });
  ok(sorgenteCattiva.status === 400 && sorgenteCattiva.json.codice === 'sorgente_non_valida', 'sorgente biometrica non valida \u2192 400');
  const evGiusto = await richiesta('POST', '/api/v1/attend/corsista/' + tokBLuigi + '/evidenza', { checkpoint: sfidaMario.n, numero: target, sorgente: 'telefono' });
  ok(evGiusto.status === 200 && evGiusto.json.ok && evGiusto.json.verifica && evGiusto.json.verifica.numeroOk === true && evGiusto.json.esito.esito !== 'sfida_fallita', 'numero giusto dal telefono \u2192 evidenza valida con numeroOk');
  await sleep(400);
  ok(hookRicevuti.some((h) => h.body.includes('verifica.esito')), 'webhook verifica.esito consegnato alla piattaforma');

  const chiudiB = await richiesta('POST', '/api/v1/attend/sessioni/' + idB + '/chiudi', {}, KEY_UNO);
  ok(chiudiB.status === 200 && chiudiB.json.ok, 'sessione sfida chiusa');
  const luigiEsito = chiudiB.json.esiti.find((e) => e.nome === 'Luigi Bianchi');
  const marioEsito = chiudiB.json.esiti.find((e) => e.nome === 'Mario Rossi');
  ok(luigiEsito && luigiEsito.esito === 'presente' && luigiEsito.continuita >= 33, 'Luigi (numero giusto) presente, continuita\u2019 ' + (luigiEsito && luigiEsito.continuita));
  ok(marioEsito && marioEsito.esito === 'assente', 'Mario (numero sbagliato) assente');

  const regEstratto = await richiesta('GET', '/api/v1/attend/dashboard/sessioni/' + idB + '/registro', undefined, KEY_UNO);
  ok(regEstratto.status === 200 && String(regEstratto.ct || '').includes('pdf') && regEstratto.buf.subarray(0, 5).toString() === '%PDF-', 'registro verificabile scaricabile dalla dashboard azienda (estratto di audit, PDF)');

  const oraM = Date.now();
  const creaM = await richiesta('POST', '/api/v1/attend/sessioni', {
    corso: 'Corso sfida manuale',
    inizioAt: oraM + 1000, fineAt: oraM + 180000, tolleranzaMin: 30, checkpointCount: 2,
    verifica: { sfidaNumero: 'manuale', ttlSec: 300 },
    corsisti: [{ nome: 'Sole Nera' }]
  }, KEY_UNO);
  ok(creaM.status === 201, 'sessione con sfidaNumero manuale creata');
  const idM = creaM.json.sessione.id;
  await aspetta(() => Date.now() >= oraM + 1000, 5000, 100);
  srv.scrutaEInvia();
  const sfidaManuale = await richiesta('POST', '/api/v1/attend/sessioni/' + idM + '/sfida', {}, KEY_UNO);
  ok(sfidaManuale.status === 200 && sfidaManuale.json.ok && sfidaManuale.json.sfida.target >= 10, 'round manuale aperto via API piattaforma con target a schermo');
  const nessuno = await richiesta('POST', '/api/v1/attend/sessioni/' + idM + '/sfida', {}, KEY_UNO);
  ok(nessuno.status === 200 && nessuno.json.sfida.n !== sfidaManuale.json.sfida.n, 'secondo round manuale sul checkpoint successivo');

  const oraO = Date.now();
  const creaO = await richiesta('POST', '/api/v1/attend/sessioni', {
    corso: 'Corso senza sfida', inizioAt: oraO + 1000, fineAt: oraO + 180000, tolleranzaMin: 30,
    corsisti: [{ nome: 'Bo Off' }]
  }, KEY_UNO);
  const idO = creaO.json.sessione.id;
  await aspetta(() => Date.now() >= oraO + 1000, 5000, 100);
  srv.scrutaEInvia();
  const sfidaOff = await richiesta('POST', '/api/v1/attend/sessioni/' + idO + '/sfida', {}, KEY_UNO);
  ok(sfidaOff.status === 409 && sfidaOff.json.codice === 'sfida_disattivata', 'sfida su sessione con policy off \u2192 409 sfida_disattivata');

  hook.close();
  srv.server.close();
  console.log('\nRisultato: ' + passed + ' ok, ' + failures + ' falliti');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('E2E attend errore: ' + (e && e.stack || e));
  process.exit(1);
});

function saasVerifica(header, corpo) {
  const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(String(header || ''));
  if (!m) return false;
  const crypto = require('crypto');
  const atteso = crypto.createHmac('sha256', 'v6wh_' + 's'.repeat(32)).update(m[1] + '.' + corpo).digest('hex');
  return atteso === m[2];
}
