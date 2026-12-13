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
process.env.V6_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v6attend-'));
process.env.V6_ATTEND_PARTNERS = [
  'lmsuno:v6at_' + 'a'.repeat(48) + ':v6wh_' + 's'.repeat(32),
  'lmsdue:v6at_' + 'b'.repeat(48) + ':v6wh_' + 't'.repeat(32)
].join(',');
process.env.APP_TOKEN_SECRET = 'segreto-e2e-attend';

const http = require('http');
const assert = require('assert');
const attend = require('../server/app-attend.js');
const srv = require('../server/server-attend.js');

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
  const attesoEsito = oraRisposta <= cp1.ts + tollMs ? 'presente'
    : (oraRisposta <= cp1.ts + tollMs * 2 ? 'in_ritardo' : null);
  const foto = 'data:image/jpeg;base64,' + Buffer.from('foto-e2e-mario').toString('base64');
  const ev1 = await richiesta('POST', '/api/v1/attend/corsista/' + tokMario + '/evidenza', { checkpoint: cp1.n, foto });
  if (attesoEsito) {
    ok(ev1.status === 200 && ev1.json.esito.esito === attesoEsito, 'evidenza cp1 → ' + attesoEsito);
    ok(ev1.json.esito.fotoSha256 && ev1.json.esito.fotoSha256.length === 64, 'hash foto registrato');
    const doppio = await richiesta('POST', '/api/v1/attend/corsista/' + tokMario + '/evidenza', { checkpoint: cp1.n, foto: '' });
    ok(doppio.status === 409 && doppio.json.codice === 'gia_risposto', 'seconda evidenza stesso checkpoint → 409 gia_risposto');
  } else {
    ok(ev1.status === 410 && ev1.json.codice === 'finestra_chiusa', 'evidenza cp1 troppo tarda → 410 finestra_chiusa');
  }
  const fotoGrossa = 'data:image/jpeg;base64,' + Buffer.from('x'.repeat(attend.FOTO_MAX_BYTES + 10)).toString('base64');
  const evGrossa = await richiesta('POST', '/api/v1/attend/corsista/' + tokLuigi + '/evidenza', { checkpoint: cps[1].n, foto: fotoGrossa });
  ok([413, 410].includes(evGrossa.status), 'foto oltre limite → 413 (o 410 se finestra gia\u2019 chiusa)');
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
