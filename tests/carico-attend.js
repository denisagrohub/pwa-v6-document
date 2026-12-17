/*
 * Carico multi-azienda per V6 Attend: N aziende enterprise (chiavi da env,
 * come le piattaforme onboardate dal gestore) che lavorano TUTTE in parallelo
 * con il ciclo completo, piu' M aziende pilota self-registrate che battono
 * la quota del piano:
 *
 *   - ogni azienda enterprise: 3 sessioni via API (5 corsisti, idempotenza),
 *     import ICS con 2 eventi (profilo Meet), presenze video CSV, chiusura
 *     con esiti firmati, resoconto e verifica catena
 *   - ogni azienda pilota: registrazione -> 2 sessioni -> terza -> 402
 *     quota_esaurita -> chiusura
 *   - tutti i webhook (sessione.creata / sessione.chiusa) ricevuti da un
 *     sink locale con verifica HMAC della firma
 *
 * Riporta latenze per tipo di chiamata e verifica che il server resti sano.
 * Avvio: node tests/carico-attend.js [N]   (N default 30)
 */
const N = Math.max(1, Number(process.argv[2]) || 30);
const PORT = 4185;
const HOOK_PORT = 4186;
const B = '/api/v1/attend';
process.env.PORT = String(PORT);
process.env.V6_ATTEND_WEBHOOK_LOOPBACK = '1';
process.env.V6_ATTEND_ORIGIN = 'http://127.0.0.1:' + PORT;
process.env.V6_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v6attend-carico-'));
process.env.APP_TOKEN_SECRET = 'segreto-carico-attend';

const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');

const Aziende = [];
for (let i = 0; i < N; i++) {
  const id = 'azi' + i;
  Aziende.push({
    id,
    chiave: 'v6at_' + crypto.randomBytes(24).toString('hex'),
    segreto: 'v6wh_' + crypto.randomBytes(16).toString('hex')
  });
}
process.env.V6_ATTEND_PARTNERS = Aziende.map((a) => a.id + ':' + a.chiave + ':' + a.segreto).join(',');

let passed = 0, failures = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  \u2713 ' + msg); }
  else { failures++; console.error('  \u2717 ' + msg); }
}

/* Sink webhook: conta gli eventi e verifica la firma con il segreto del mittente. */
const segretiSessione = new Map();
const eventi = [];
const firmeCattive = [];
const ricevitore = http.createServer((req, res) => {
  const chunk = [];
  req.on('data', (c) => chunk.push(c));
  req.on('end', () => {
    const corpo = Buffer.concat(chunk).toString('utf8');
    const header = req.headers['x-v6-signature'] || '';
    try {
      const p = JSON.parse(corpo);
      const segreto = segretiSessione.get(p.sessioneId);
      const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(header);
      const valida = segreto && m && crypto.createHmac('sha256', segreto).update(m[1] + '.' + corpo).digest('hex') === m[2];
      if (!valida) firmeCattive.push({ event: p.event, sessioneId: p.sessioneId });
      eventi.push({ event: p.event, sessioneId: p.sessioneId, ok: valida });
    } catch (_) { firmeCattive.push({ event: 'non_json' }); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
});

const latenze = {};
function annota(tipo, ms) {
  if (!latenze[tipo]) latenze[tipo] = [];
  latenze[tipo].push(ms);
}
function richiesta(method, percorso, corpo, chiave, raw, intestazioniExtra, tipo) {
  return new Promise((risolvi, rifiuta) => {
    const t0 = Date.now();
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
        if (tipo) annota(tipo, Date.now() - t0);
        const testo = Buffer.concat(parti).toString('utf8');
        let json = {};
        try { json = JSON.parse(testo); } catch (_) { /* risposta non JSON: resta {} */ }
        risolvi({ status: res.statusCode, json, buf: Buffer.concat(parti) });
      });
    });
    req.on('error', rifiuta);
    if (dati) req.end(dati); else req.end();
  });
}

function percentili(arr) {
  if (!arr || !arr.length) return 'n/d';
  const s = [...arr].sort((a, b) => a - b);
  const p = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return 'min ' + s[0] + 'ms, mediana ' + p(0.5) + 'ms, p95 ' + p(0.95) + 'ms, max ' + s[s.length - 1] + 'ms (n=' + s.length + ')';
}

function attendiServer() {
  return new Promise((risolvi, rifiuta) => {
    let n = 60;
    const tenta = () => {
      richiesta('GET', '/attend-registrazione', undefined, undefined, false, undefined, 'attesa')
        .then((r) => (r.status === 200 ? risolvi() : (n-- > 0 ? setTimeout(tenta, 250) : rifiuta(new Error('server non pronto')))))
        .catch(() => { if (n-- > 0) setTimeout(tenta, 250); else rifiuta(new Error('server non pronto')); });
    };
    tenta();
  });
}

function csvPer(emails, minuti) {
  return ['Nome (nome originale),Email utente,Durata (minuti)']
    .concat(emails.map((e, i) => 'Corsista ' + i + ',' + e + ',' + (minuti + i)))
    .concat(['Estraneo,estraneo@fuori.it,' + minuti])
    .join('\n');
}

function icsPer(idAzienda) {
  const righe = ['BEGIN:VCALENDAR'];
  for (let e = 0; e < 2; e++) {
    const inizio = new Date(Date.now() + (1 + e) * 86400000);
    const fine = new Date(inizio.getTime() + 3 * 3600000);
    const z = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    righe.push('BEGIN:VEVENT');
    righe.push('UID:' + idAzienda + '-ev' + e + '@carico');
    righe.push('SUMMARY:Corso carico ' + idAzienda + ' n.' + e);
    righe.push('DTSTART:' + z(inizio));
    righe.push('DTEND:' + z(fine));
    for (const c of ['paolo@corsisti.it', 'serena@corsisti.it', 'marco@corsisti.it']) righe.push('ATTENDEE:mailto:' + c);
    righe.push('END:VEVENT');
  }
  righe.push('END:VCALENDAR');
  return righe.join('\r\n');
}

async function cicloEnterprise(a) {
  let errori = 0;
  const hookUrl = 'http://127.0.0.1:' + HOOK_PORT + '/hook/' + a.id;
  for (let k = 0; k < 3; k++) {
    const chiaveIdem = 'carico-' + a.id + '-' + k;
    const r = await richiesta('POST', B + '/sessioni', {
      corso: 'Corso carico ' + a.id + ' n.' + k,
      inizioAt: Date.now() + (k === 0 ? 60000 : 3600000 * (1 + k)),
      fineAt: Date.now() + (k === 0 ? 1800000 : 3600000 * (2 + k)),
      tolleranzaMin: 5,
      webhookUrl: hookUrl,
      corsisti: [0, 1, 2, 3, 4].map((i) => ({ nome: 'Corsista ' + i, email: 'c' + i + '.' + a.id + '@test.it' }))
    }, a.chiave, false, { 'Idempotency-Key': chiaveIdem }, 'creazione');
    if (r.status !== 201) { errori++; continue; }
    for (const t of r.json.tokens) segretiSessione.set(t.corsistaId + '|' + r.json.sessione.id, a.segreto);
    segretiSessione.set(r.json.sessione.id, a.segreto);
    if (k === 0) {
      const rec = await richiesta('POST', B + '/sessioni/' + r.json.sessione.id + '/presenze-video?sogliaVideoPercentuale=70',
        csvPer([0, 1, 2, 3, 4].map((i) => 'c' + i + '.' + a.id + '@test.it'), 200), a.chiave, true, undefined, 'presenze');
      if (rec.status !== 200) errori++;
      const chiusa = await richiesta('POST', B + '/sessioni/' + r.json.sessione.id + '/chiudi', {}, a.chiave, false, undefined, 'chiusura');
      if (chiusa.status !== 200 || chiusa.json.catenaIntegra !== true) errori++;
      const reso = await richiesta('GET', B + '/sessioni/' + r.json.sessione.id + '/resoconto', undefined, a.chiave, false, undefined, 'resoconto');
      if (reso.status !== 200 || reso.json.resoconto.riepilogo.corsisti !== 5) errori++;
      const ver = await richiesta('GET', B + '/sessioni/' + r.json.sessione.id + '/verifica', undefined, a.chiave, false, undefined, 'verifica');
      if (!ver.json.verifica || ver.json.verifica.integra !== true) errori++;
    }
  }
  const ics = await richiesta('POST', B + '/import/ics', { ics: icsPer(a.id), webhookUrl: hookUrl }, a.chiave, false, undefined, 'ics');
  if (ics.status !== 201 || ics.json.create.length !== 2) errori++;
  for (const c of ics.json.create || []) segretiSessione.set(c.sessione.id, a.segreto);
  return errori;
}

async function cicloPilota(i) {
  let errori = 0;
  const hookUrl = 'http://127.0.0.1:' + HOOK_PORT + '/hook/pilota' + i;
  const reg = await richiesta('POST', B + '/registrazione', { azienda: 'Pilota Carico ' + i, email: 'pilota' + i + '@carico.it' }, undefined, false, undefined, 'registrazione');
  if (reg.status !== 201) return 1;
  segretiSessione.set('partner:pilota' + i, reg.json.webhookSecret);
  const chiave = reg.json.apiKey;
  const segreto = reg.json.webhookSecret;
  await richiesta('POST', B + '/dashboard/profilo', { profilo: 'api' }, chiave);
  const corpo = {
    corso: 'Pilota ' + i,
    inizioAt: Date.now() + 60000,
    fineAt: Date.now() + 1800000,
    tolleranzaMin: 5,
    webhookUrl: hookUrl,
    corsisti: [{ nome: 'Uno', email: 'uno' + i + '@test.it' }, { nome: 'Due', email: 'due' + i + '@test.it' }]
  };
  for (let k = 0; k < 2; k++) {
    const r = await richiesta('POST', B + '/sessioni', corpo, chiave, false, undefined, 'creazione');
    if (r.status !== 201) { errori++; continue; }
    segretiSessione.set(r.json.sessione.id, segreto);
  }
  const terza = await richiesta('POST', B + '/sessioni', corpo, chiave, false, undefined, 'creazione');
  if (!(terza.status === 402 && terza.json.codice === 'quota_esaurita')) errori++;
  const lista = await richiesta('GET', B + '/sessioni', undefined, chiave, false, undefined, 'lista');
  if (lista.status !== 200 || lista.json.sessioni.length !== 2) errori++;
  const id = lista.json.sessioni[0].id;
  const chiusa = await richiesta('POST', B + '/sessioni/' + id + '/chiudi', {}, chiave, false, undefined, 'chiusura');
  if (chiusa.status !== 200) errori++;
  return errori;
}

const figlio = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server-attend.js')], {
  cwd: path.join(__dirname, '..'),
  env: process.env,
  stdio: ['ignore', 'pipe', 'pipe']
});
figlio.stdout.on('data', () => {});
let errServer = '';
figlio.stderr.on('data', (d) => { errServer += d; });

(async () => {
  const t0 = Date.now();
  await new Promise((r) => ricevitore.listen(HOOK_PORT, r));
  await attendiServer();

  console.log('\n[1] ' + N + ' aziende enterprise in parallelo + 4 pilota');
  const esiti = await Promise.all([
    ...Aziende.map((a) => cicloEnterprise(a)),
    cicloPilota(0), cicloPilota(1), cicloPilota(2), cicloPilota(3)
  ]);
  const errori = esiti.reduce((s, e) => s + e, 0);
  ok(errori === 0, 'cicli completati senza errori su ' + (N + 4) + ' aziende (' + errori + ' errori)');

  console.log('\n[2] webhook ricevuti e firme');
  const atteseCreata = N * 5 + 4 * 2;
  const atteseTotale = atteseCreata + (N + 4);
  const tAttesa = Date.now();
  while (eventi.length < atteseTotale && Date.now() - tAttesa < 20000) {
    await new Promise((r) => setTimeout(r, 250));
  }
  const atteseChiusa = N * 1 + 4;
  const crea = eventi.filter((e) => e.event === 'sessione.creata').length;
  const chiue = eventi.filter((e) => e.event === 'sessione.chiusa').length;
  ok(crea === atteseCreata, "webhook 'sessione.creata' ricevuti: " + crea + ' (attesi esattamente ' + atteseCreata + ', no duplicati né perdite)');
  ok(chiue === atteseChiusa, "webhook 'sessione.chiusa' ricevuti: " + chiue + ' (attesi esattamente ' + atteseChiusa + ')');
  const viste = new Set(eventi.map((e) => e.event + '|' + e.sessioneId));
  ok(viste.size === eventi.length, 'nessun webhook duplicato per la stessa sessione (' + viste.size + ' eventi unici su ' + eventi.length + ')');
  ok(firmeCattive.length === 0, 'tutte le firme HMAC valide (0 firme cattive)');

  console.log('\n[3] server ancora sano e dati coerenti');
  const lista = await richiesta('GET', B + '/sessioni', undefined, Aziende[0].chiave, false, undefined, 'lista');
  ok(lista.status === 200 && lista.json.sessioni.length === 5, 'azienda 0: 5 sessioni (3 API + 2 ICS) dopo il carico');
  const ver = await richiesta('GET', B + '/sessioni/' + lista.json.sessioni[0].id + '/verifica', undefined, Aziende[0].chiave);
  ok(ver.json.verifica && ver.json.verifica.integra, 'catena integra dopo il carico');
  ok(!errServer.includes('Unhandled'), 'nessun errore non gestito nel server');

  console.log('\n[4] latenze');
  for (const tipo of ['registrazione', 'creazione', 'ics', 'presenze', 'chiusura', 'resoconto', 'verifica', 'lista']) {
    console.log('  ' + tipo + ': ' + percentili(latenze[tipo]));
  }
  console.log('  durata totale: ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');

  figlio.kill();
  ricevitore.close();
  console.log('\nRisultato: ' + passed + ' ok, ' + failures + ' falliti');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('Carico errore: ' + (e && e.stack || e));
  try { figlio.kill(); } catch (_) { /* gia' terminato */ }
  process.exit(1);
});
