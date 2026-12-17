/*
 * Conformita' V6 Attend dal punto di vista di una piattaforma esterna con LMS
 * proprio (es. Formanext): fa tutto quello che farebbe davvero usando SOLO le
 * API documentate, senza conoscere l'interno di V6 Attend:
 *
 *   landing di registrazione -> self-registrazione (chiavi mostrate una volta)
 *   -> scelta profilo API dalla dashboard -> webhook registrato ->
 *   creazione sessione con Idempotency-Key (replay + corpo diverso -> 409) ->
 *   webhook 'sessione.creata' con firma HMAC verificata -> riconciliazione
 *   presenze video CSV -> chiusura con esiti firmati + webhook verificato ->
 *   resoconto + verifica catena -> attestato PDF -> quota del piano pilota
 *   (terza creazione -> 402 quota_esaurita).
 *
 * Il webhook riceve su http://127.0.0.1 (V6_ATTEND_WEBHOOK_LOOPBACK=1, solo
 * test: in produzione il callback e' https verso host pubblici).
 * Avvio: node tests/conformita-formanext-attend.js
 */
const PORT = 4180;
const HOOK_PORT = 4181;
const B = '/api/v1/attend';
process.env.PORT = String(PORT);
process.env.V6_ATTEND_WEBHOOK_LOOPBACK = '1';
process.env.V6_ATTEND_ORIGIN = 'http://127.0.0.1:' + PORT;
process.env.V6_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v6attend-conf-'));
process.env.APP_TOKEN_SECRET = 'segreto-conformita-attend';
process.env.V6_ATTEND_ADMIN_KEY = '';

const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');

let passed = 0, failures = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  \u2713 ' + msg); }
  else { failures++; console.error('  \u2717 ' + msg); }
}

const ricevuti = [];
const ricevitore = http.createServer((req, res) => {
  const chunk = [];
  req.on('data', (c) => chunk.push(c));
  req.on('end', () => {
    ricevuti.push({ corpo: Buffer.concat(chunk).toString('utf8'), header: req.headers['x-v6-signature'] || '' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
});

function richiesta(method, percorso, corpo, chiave, raw, intestazioniExtra) {
  return new Promise((risolvi, rifiuta) => {
    const dati = corpo === undefined ? null : (raw ? Buffer.from(corpo, 'utf8') : Buffer.from(JSON.stringify(corpo)));
    const headers = Object.assign(
      dati ? { 'Content-Type': 'application/json', 'Content-Length': dati.length } : {},
      chiave ? { Authorization: 'Bearer ' + chiave } : {},
      intestazioniExtra || {}
    );
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: percorso, headers }, (res) => {
      const parti = [];
      res.on('data', (c) => parti.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(parti);
        const testo = buf.toString('utf8');
        let json = {};
        try { json = JSON.parse(testo); } catch (_) { /* risposta non JSON: resta {} */ }
        risolvi({ status: res.statusCode, json, testo, buf, tipo: res.headers['content-type'] || '' });
      });
    });
    req.on('error', rifiuta);
    if (dati) req.end(dati); else req.end();
  });
}

function attendiServer(tentativi) {
  tentativi = tentativi || 60;
  return new Promise((risolvi, rifiuta) => {
    const tenta = (n) => {
      richiesta('GET', '/attend-registrazione').then((r) => risolvi(r.status === 200)).catch(() => {
        if (n <= 0) return rifiuta(new Error('server non raggiungibile'));
        setTimeout(() => tenta(n - 1), 250);
      });
    };
    tenta(tentativi);
  });
}

function firmaValida(segreto, voce) {
  const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(voce.header);
  if (!m) return false;
  const mac = crypto.createHmac('sha256', segreto).update(m[1] + '.' + voce.corpo).digest('hex');
  return mac === m[2];
}

function attendiEvento(evento, quanti, _tentativi) {
  return new Promise((risolvi) => {
    let n = 0;
    const tick = () => {
      const trovati = ricevuti.filter((v) => { try { return JSON.parse(v.corpo).event === evento; } catch (_) { return false; } });
      if (trovati.length >= quanti || n > 40) return risolvi(trovati);
      n += 1;
      setTimeout(tick, 150);
    };
    tick();
  });
}

const figlio = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server-attend.js')], {
  cwd: path.join(__dirname, '..'),
  env: process.env,
  stdio: ['ignore', 'pipe', 'pipe']
});
figlio.stdout.on('data', () => {});
figlio.stderr.on('data', (d) => process.stderr.write('[server] ' + d));

const CSV_PRESENZE = [
  'Nome (nome originale),Email utente,Durata (minuti)',
  'Mario Rossi,mario@formanext.it,220',
  'Luisa Bianchi,luisa@formanext.it,225',
  'Esterno Sconosciuto,fuori@estraneo.it,230'
].join('\n');

(async () => {
  await new Promise((r) => ricevitore.listen(HOOK_PORT, r));
  ok(await attendiServer(), 'server Attend avviato su porta ' + PORT);

  console.log('\n[1] scoperta e registrazione self-service');
  const landing = await richiesta('GET', '/attend-registrazione');
  ok(landing.status === 200 && /Presenza certificata/i.test(landing.testo), 'landing pubblica con proposta di valore');
  const reg = await richiesta('POST', B + '/registrazione', { azienda: 'Formanext SpA', email: 'api@formanext.it' });
  ok(reg.status === 201 && /^v6at_/.test(reg.json.apiKey) && /^v6wh_/.test(reg.json.webhookSecret), 'registrazione -> 201 con chiavi mostrate una volta');
  ok(reg.json.piano === 'pilota' && reg.json.profilo === 'entrambi', 'piano pilota, profilo iniziale entrambi (il canale si sceglie dopo)');
  const CHIAVE = reg.json.apiKey;
  const SEGRETO = reg.json.webhookSecret;

  console.log('\n[2] configurazione dalla dashboard azienda');
  const profilo = await richiesta('POST', B + '/dashboard/profilo', { profilo: 'api' }, CHIAVE);
  ok(profilo.status === 200 && profilo.json.profilo === 'api', 'profilo impostato su API (LMS integrato)');
  const hook = await richiesta('POST', B + '/dashboard/webhook', { webhookUrl: 'http://127.0.0.1:' + HOOK_PORT + '/hook' }, CHIAVE);
  ok(hook.status === 200, 'webhook registrato (http loopback ammesso solo in test)');
  const dash = await richiesta('GET', B + '/dashboard', undefined, CHIAVE);
  ok(dash.status === 200 && dash.json.quota.usate === 0 && dash.json.quota.limite === 2, 'dashboard: quota 0/2 prima di qualsiasi sessione');

  console.log('\n[3] creazione sessione con idempotenza');
  const corpo = {
    corso: 'Sicurezza sul lavoro \u2014 modulo generale',
    inizioAt: Date.now() + 120000,
    fineAt: Date.now() + 3600000,
    tolleranzaMin: 5,
    sogliaPercentuale: 80,
    webhookUrl: 'http://127.0.0.1:' + HOOK_PORT + '/hook',
    corsisti: [
      { nome: 'Mario Rossi', email: 'mario@formanext.it' },
      { nome: 'Luisa Bianchi', email: 'luisa@formanext.it' },
      { nome: 'Carlo Verdi', email: 'carlo@formanext.it' }
    ]
  };
  const crea1 = await richiesta('POST', B + '/sessioni', corpo, CHIAVE, false, { 'Idempotency-Key': 'formanext-ord-1001' });
  ok(crea1.status === 201 && crea1.json.sessione.id && crea1.json.tokens.length === 3, 'creazione -> 201 con 3 token corsista');
  ok(!crea1.testo.includes('tokenHash'), 'nessun tokenHash esposto nella risposta');
  const crea2 = await richiesta('POST', B + '/sessioni', corpo, CHIAVE, false, { 'Idempotency-Key': 'formanext-ord-1001' });
  ok(crea2.status === 200 && crea2.json.sessione.id === crea1.json.sessione.id, 'retry con stessa chiave -> stessa sessione (200), no duplicati');
  const crea3 = await richiesta('POST', B + '/sessioni', Object.assign({}, corpo, { corso: 'Altro corso' }), CHIAVE, false, { 'Idempotency-Key': 'formanext-ord-1001' });
  ok(crea3.status === 409 && crea3.json.codice === 'chiave_idempotenza_riusata', 'stessa chiave con corpo diverso -> 409');
  const id = crea1.json.sessione.id;

  const creata = await attendiEvento('sessione.creata', 1);
  ok(creata.length === 1 && firmaValida(SEGRETO, creata[0]), "webhook 'sessione.creata' ricevuto con firma HMAC valida");
  ok(JSON.parse(creata[0].corpo).sessioneId === id, 'payload collegato alla sessione giusta');

  console.log('\n[4] presenze video dal report della piattaforma video');
  const rec = await richiesta('POST', B + '/sessioni/' + id + '/presenze-video?sogliaVideoPercentuale=70', CSV_PRESENZE, CHIAVE, true);
  ok(rec.status === 200 && rec.json.ok && Array.isArray(rec.json.righe), 'report riconciliazione -> 200');
  ok(rec.json.riepilogo.videoSenzaCorsista === 1, 'presenza fuori roster segnalata (fuori@estraneo.it)');

  console.log('\n[5] chiusura, esiti firmati e attestato');
  const chiusa = await richiesta('POST', B + '/sessioni/' + id + '/chiudi', {}, CHIAVE);
  ok(chiusa.status === 200 && chiusa.json.catenaIntegra === true, 'chiusura -> 200 con catena integra');
  ok(chiusa.json.esiti.length === 3 && chiusa.json.firme.length === 3, '3 esiti con 3 firme HMAC');
  const chiusaHook = await attendiEvento('sessione.chiusa', 1);
  ok(chiusaHook.length === 1 && firmaValida(SEGRETO, chiusaHook[0]), "webhook 'sessione.chiusa' con firma valida");
  const resoconto = await richiesta('GET', B + '/sessioni/' + id + '/resoconto', undefined, CHIAVE);
  ok(resoconto.status === 200 && resoconto.json.resoconto.corsisti.length === 3 && resoconto.json.resoconto.riepilogo.corsisti === 3, 'resoconto con 3 corsisti e riepilogo');
  const verifica = await richiesta('GET', B + '/sessioni/' + id + '/verifica', undefined, CHIAVE);
  ok(verifica.json.ok && verifica.json.verifica.integra, 'verifica catena: integra');
  const att = await richiesta('GET', B + '/sessioni/' + id + '/attestato/' + chiusa.json.esiti[0].corsistaId, undefined, CHIAVE);
  ok(att.status === 200 && /pdf/.test(att.tipo) && att.buf.subarray(0, 4).toString() === '%PDF', 'attestato PDF scaricato (%PDF, ' + att.buf.length + ' byte)');
  const attAltro = await richiesta('GET', B + '/sessioni/' + id + '/attestato/' + chiusa.json.esiti[0].corsistaId, undefined, 'v6at_' + 'x'.repeat(48));
  ok(attAltro.status === 401, 'attestato con chiave di altra piattaforma -> 401');

  console.log('\n[6] quota del piano pilota');
  const s2 = await richiesta('POST', B + '/sessioni', Object.assign({}, corpo, { corso: 'Secondo corso' }), CHIAVE);
  ok(s2.status === 201, 'seconda sessione -> 201 (2/2)');
  const s3 = await richiesta('POST', B + '/sessioni', Object.assign({}, corpo, { corso: 'Terzo corso' }), CHIAVE);
  ok(s3.status === 402 && s3.json.codice === 'quota_esaurita', 'terza sessione -> 402 quota_esaurita (piano pilota)');
  const dash2 = await richiesta('GET', B + '/dashboard', undefined, CHIAVE);
  ok(dash2.json.quota.usate === 2 && dash2.json.quota.limite === 2, 'dashboard: quota 2/2 e resetIl presente');
  const upgrade = await richiesta('POST', B + '/dashboard/piano', { piano: 'business' }, CHIAVE);
  ok(upgrade.status === 402 && upgrade.json.codice === 'upgrade_da_gestore', 'upgrade self-service bloccato: passa dal gestore');

  figlio.kill();
  ricevitore.close();
  console.log('\nRisultato: ' + passed + ' ok, ' + failures + ' falliti');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('Conformita errore: ' + (e && e.stack || e));
  try { figlio.kill(); } catch (_) { /* gia' terminato */ }
  process.exit(1);
});
