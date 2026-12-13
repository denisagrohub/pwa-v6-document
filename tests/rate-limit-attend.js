/*
 * E2E rate limit di V6 Attend — protezione degli endpoint pubblici.
 *
 * Finestra scorrevole per IP su endpoint corsista (probing dei token) e
 * sull'area del gestore (tentativi sulla chiave admin). I limiti sono
 * richieste al minuto per IP e si configurano con env dedicate; qui sono
 * stretti apposta per verificare il 429 con Retry-After.
 *
 * Avvio: node tests/rate-limit-attend.js
 */
const PORT = 4181;
process.env.PORT = String(PORT);
process.env.V6_ATTEND_WEBHOOK_LOOPBACK = '1';
process.env.V6_ATTEND_ORIGIN = 'http://127.0.0.1:' + PORT;
process.env.V6_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v6rate-'));
process.env.APP_TOKEN_SECRET = 'segreto-rate';
process.env.V6_ATTEND_RATE_CORSISTA = '5';
process.env.V6_ATTEND_RATE_ADMIN = '3';
process.env.V6_ATTEND_PARTNERS = 'piattaforma:v6at_' + 'p'.repeat(48) + ':v6wh_' + 'p'.repeat(32);

const http = require('http');
const srv = require('../server/server-attend.js');

let passed = 0, failures = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  \u2713 ' + msg); }
  else { failures++; console.error('  \u2717 ' + msg); }
}

const KEY = 'v6at_' + 'p'.repeat(48);

function richiesta(method, percorso, corpo, chiave) {
  return new Promise((risolvi, rifiuta) => {
    const dati = corpo === undefined ? null : Buffer.from(JSON.stringify(corpo));
    const headers = Object.assign(
      dati ? { 'Content-Type': 'application/json', 'Content-Length': dati.length } : {},
      chiave ? { Authorization: 'Bearer ' + chiave } : {}
    );
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: percorso, headers }, (res) => {
      const parti = [];
      res.on('data', (c) => parti.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(parti);
        let json = {};
        try { json = JSON.parse(buf.toString('utf8') || '{}'); } catch (_) { /* pagina */ }
        risolvi({ status: res.statusCode, json, intestazioni: res.headers });
      });
    });
    req.on('error', rifiuta);
    if (dati) req.end(dati); else req.end();
  });
}

(async () => {
  await new Promise((r) => srv.server.listen(PORT, r));
  const B = '/api/v1/attend';

  console.log('\n[1] endpoint corsista: probing bloccato');
  let ultima = null;
  for (let i = 0; i < 8; i++) ultima = await richiesta('GET', B + '/corsista/v6atc_' + 'x'.repeat(48));
  ok(ultima.status === 429 && ultima.json.codice === 'troppe_richieste', 'oltre 5 richieste al minuto sui token corsista \u2192 429 troppe_richieste');
  ok(Number(ultima.intestazioni['retry-after']) >= 1, 'header Retry-After presente (secondi)');
  ok(ultima.json.ok === false, 'corpo 429 JSON coerente con il resto dell\u2019API');

  console.log('\n[2] gli altri endpoint restano serviti');
  const dash = await richiesta('GET', B + '/dashboard', undefined, KEY);
  ok(dash.status === 200 && dash.json.ok, 'il limite corsista non tocca la dashboard della piattaforma');
  const reg = await richiesta('POST', B + '/registrazione', { azienda: 'Rate Test Srl', email: 'rate@test.it' });
  ok(reg.status === 201, 'la registrazione non \u00e8 toccata dal limite corsista (ha i suoi tetti dedicati)');

  console.log('\n[3] area gestore: tentativi sulla chiave admin bloccati');
  let adminUltima = null;
  for (let i = 0; i < 5; i++) adminUltima = await richiesta('GET', B + '/admin', undefined, 'chiave-sbagliata-' + i);
  ok(adminUltima.status === 429, 'admin oltre 3 tentativi al minuto \u2192 429 (brute force sulla chiave non paga)');

  console.log('\nRisultato: ' + passed + ' ok, ' + failures + ' falliti');
  srv.server.close();
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('E2E rate errore: ' + (e && e.stack || e));
  process.exit(1);
});
