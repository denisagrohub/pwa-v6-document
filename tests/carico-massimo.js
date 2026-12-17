/*
 * MASSIMO carico contemporaneo: V6 Sign e V6 Attend saturi per 60 secondi.
 *
 *   - V6 Sign: 20 aziende (piano enterprise) che ciclano senza sosta il ciclo
 *     di firma completo (create -> invito -> firma -> poll -> PDF certificato)
 *   - V6 Attend: 10 aziende sul canale Meet/Zoom (import ICS con UID unici ->
 *     presenze video export Zoom -> chiusura -> resoconto -> verifica catena)
 *     e 10 aziende sul canale API (crea sessione -> presenze -> chiusura ->
 *     resoconto -> verifica)
 *
 * Nessuna pausa artificiale nei worker: ogni worker rilancia il ciclo appena
 * finito, finche' i 60 secondi non scadono. Si misura dove incomincia il
 * degrado (latenze, CPU, RAM) e che il server resti coerente.
 *
 * Avvio: node /tmp/carico-massimo.js
 */
const SIGN_PORT = 4151, ATTEND_PORT = 4152, SIGN_HOOK_PORT = 4153, ATTEND_HOOK_PORT = 4154, SMTP_PORT = 4155, TSA_PORT = 4156;
const N_SIGN = 20, N_ZOOM = 10, N_API = 10, DURATA_MS = 60000;
const fs = require('fs');
const os = require('os');
const path = require('path');
const REPO = path.join(__dirname, '..');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const PdfLib = require(path.join(REPO, 'server', 'node_modules', 'pdf-lib'));

const dirSign = fs.mkdtempSync(path.join(os.tmpdir(), 'v6sign-max-'));
const dirAttend = fs.mkdtempSync(path.join(os.tmpdir(), 'v6attend-max-'));

/* --- Sink SMTP minimo --- */
const sink = net.createServer((sock) => {
  let inData = false, authStep = 0, buf = '';
  sock.write('220 sink ESMTP\r\n');
  sock.setEncoding('utf8');
  sock.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, idx); buf = buf.slice(idx + 2);
      if (inData) { if (line === '.') { inData = false; sock.write('250 OK queued\r\n'); } continue; }
      const cmd = line.toUpperCase();
      if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) sock.write('250-sink\r\n250-AUTH LOGIN PLAIN\r\n250 SIZE 10485760\r\n');
      else if (authStep === 1 && /^[A-Za-z0-9+/=]+$/.test(line)) { authStep = 2; sock.write('334 UGFzc3dvcmQ6\r\n'); }
      else if (authStep === 2 && /^[A-Za-z0-9+/=]+$/.test(line)) { authStep = 0; sock.write('235 OK\r\n'); }
      else if (cmd.startsWith('AUTH')) { authStep = 1; sock.write('334 VXNlcm5hbWU6\r\n'); }
      else if (cmd.startsWith('DATA')) { inData = true; sock.write('354 go\r\n'); }
      else sock.write('250 OK\r\n');
    }
  });
});
sink.on('error', () => {});

/* --- TSA finta --- */
const tsaFinta = http.createServer((rq, rs) => {
  rs.writeHead(200, { 'Content-Type': 'application/timestamp-reply' });
  rs.end(Buffer.from([0x30, 0x05, 0x30, 0x03, 0x02, 0x01, 0x00]));
});

/* --- Sink webhook Sign --- */
const segretiSign = new Map();
const eventiSign = [], firmeCattiveSign = [];
const hookSign = http.createServer((rq, rs) => {
  const b = [];
  rq.on('data', (c) => b.push(c));
  rq.on('end', () => {
    const corpo = Buffer.concat(b).toString('utf8');
    const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(String(rq.headers['x-v6-signature'] || ''));
    const segreto = segretiSign.get(rq.url);
    const valida = !!(segreto && m && crypto.createHmac('sha256', segreto).update(m[1] + '.' + corpo).digest('hex') === m[2]
      && Math.abs(Date.now() - Number(m[1])) < 5 * 60000);
    try {
      const p = JSON.parse(corpo);
      if (!valida) firmeCattiveSign.push({ event: p.event, id: p.envelopeId });
      eventiSign.push({ event: p.event, id: p.envelopeId, ok: valida });
    } catch (_) { firmeCattiveSign.push({ event: 'non_json' }); }
    rs.writeHead(200); rs.end('ok');
  });
});

/* --- Sink webhook Attend --- */
const segretiSessione = new Map();
const eventiAttend = [], firmeCattiveAttend = [];
const hookAttend = http.createServer((rq, rs) => {
  const b = [];
  rq.on('data', (c) => b.push(c));
  rq.on('end', () => {
    const corpo = Buffer.concat(b).toString('utf8');
    const header = String(rq.headers['x-v6-signature'] || '');
    let valida = false, ev = 'non_json', sid = '?';
    try {
      const p = JSON.parse(corpo);
      ev = p.event; sid = p.sessioneId || '?';
      const segreto = segretiSessione.get(sid);
      const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(header);
      valida = !!(segreto && m && crypto.createHmac('sha256', segreto).update(m[1] + '.' + corpo).digest('hex') === m[2]);
    } catch (_) { /* header non firmato o malformato */ }
    if (!valida) firmeCattiveAttend.push({ event: ev, sessioneId: sid });
    eventiAttend.push({ event: ev, sessioneId: sid, ok: valida });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end('{"ok":true}');
  });
});

/* --- Server come processi separati --- */
const envSign = Object.assign({}, process.env, {
  PORT: String(SIGN_PORT), V6_DATA_DIR: dirSign,
  APP_ACCESS_CODE: 'codice-test', APP_TOKEN_SECRET: 'segreto-carico-max',
  APP_LOGIN_EMAIL: 'denis@e2e.it', APP_EMAIL_CODE_ECHO: '1',
  V6_SAS_WEBHOOK_LOOPBACK: '1',
  V6_TSA_URL: 'http://127.0.0.1:' + TSA_PORT + '/tsr',
  SMTP_HOST: '127.0.0.1', SMTP_PORT: String(SMTP_PORT), SMTP_SECURE: 'false',
  SMTP_USER: 'carico', SMTP_PASS: 'carico', SMTP_FROM: 'info@e2e.it'
});
const Aziende = [];
for (let i = 0; i < N_ZOOM + N_API; i++) {
  Aziende.push({
    id: 'azi' + i,
    chiave: 'v6at_' + crypto.randomBytes(24).toString('hex'),
    segreto: 'v6wh_' + crypto.randomBytes(16).toString('hex')
  });
}
const envAttend = Object.assign({}, process.env, {
  PORT: String(ATTEND_PORT), V6_DATA_DIR: dirAttend,
  V6_ATTEND_WEBHOOK_LOOPBACK: '1',
  V6_ATTEND_ORIGIN: 'http://127.0.0.1:' + ATTEND_PORT,
  V6_ATTEND_RATE_CORSISTA: '0', V6_ATTEND_RATE_ADMIN: '0',
  APP_TOKEN_SECRET: 'segreto-carico-max-attend',
  V6_ATTEND_PARTNERS: Aziende.map((a) => a.id + ':' + a.chiave + ':' + a.segreto).join(',')
});
const srvSign = spawn(process.execPath, ['server/server.js'], { cwd: REPO, env: envSign, stdio: ['ignore', 'ignore', 'pipe'] });
const srvAttend = spawn(process.execPath, ['server/server-attend.js'], { cwd: REPO, env: envAttend, stdio: ['ignore', 'ignore', 'pipe'] });
let errSign = '', errAttend = '';
srvSign.stderr.on('data', (d) => { errSign += d; });
srvAttend.stderr.on('data', (d) => { errAttend += d; });

function leggiProc(pid) {
  try {
    const status = fs.readFileSync('/proc/' + pid + '/status', 'utf8');
    const rss = Number(/VmRSS:\s+(\d+)/.exec(status)[1]);
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const campi = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { rssKb: rss, cpuTick: Number(campi[11]) + Number(campi[12]) };
  } catch (_) { return null; }
}
const CLK = 100;

/* --- Client HTTP --- */
const lat = { sign: {}, attend: {} };
function annota(srv, tipo, ms) { (lat[srv][tipo] = lat[srv][tipo] || []).push(ms); }
let richiesteSign = 0, richiesteAttend = 0;
function req(srv, port, method, p, body, token, raw, tipo, extraHeaders) {
  return new Promise((risolvi, rifiuta) => {
    const t0 = Date.now();
    const dati = body === undefined || body === null ? null : (raw ? Buffer.from(body, 'utf8') : Buffer.from(JSON.stringify(body)));
    const headers = Object.assign(
      dati ? { 'Content-Type': 'application/json', 'Content-Length': dati.length } : {},
      token ? { Authorization: 'Bearer ' + token } : {},
      extraHeaders || {}
    );
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      const parti = [];
      res.on('data', (c) => parti.push(c));
      res.on('end', () => {
        if (tipo) annota(srv, tipo, Date.now() - t0);
        if (srv === 'sign') richiesteSign++; else richiesteAttend++;
        const buf = Buffer.concat(parti);
        let json = {};
        try { json = JSON.parse(buf.toString('utf8')); } catch (_) { /* risposta non JSON: resta {} */ }
        risolvi({ status: res.statusCode, json, buf, hdr: res.headers });
      });
    });
    r.on('error', rifiuta);
    if (dati) r.end(dati); else r.end();
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function percentili(arr) {
  if (!arr || !arr.length) return 'n/d';
  const s = [...arr].sort((a, b) => a - b);
  const p = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  const media = Math.round(s.reduce((a, b) => a + b, 0) / s.length);
  return 'media ' + media + 'ms, p50 ' + p(0.5) + 'ms, p95 ' + p(0.95) + 'ms, max ' + s[s.length - 1] + 'ms (n=' + s.length + ')';
}
function aspetta(srv, port, percorso, atteso) {
  return new Promise((risolvi, rifiuta) => {
    let n = 80;
    const tenta = () => req(srv, port, 'GET', percorso).then((r) => {
      if (r.status === atteso) risolvi();
      else if (n-- > 0) setTimeout(tenta, 250);
      else rifiuta(new Error(srv + ' non pronto (' + r.status + ')'));
    }).catch(() => { if (n-- > 0) setTimeout(tenta, 250); else rifiuta(new Error(srv + ' non raggiungibile')); });
    tenta();
  });
}

async function pdfAzienda(tag) {
  const doc = await PdfLib.PDFDocument.create();
  const pag = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(PdfLib.StandardFonts.Helvetica);
  pag.drawText('Documento massimo ' + tag, { x: 48, y: 780, size: 14, font });
  const form = doc.getForm();
  form.createTextField('Importo').addToPage(pag, { x: 48, y: 700, width: 300, height: 24 });
  form.createTextField('Firma').addToPage(pag, { x: 48, y: 660, width: 200, height: 24 });
  doc.setTitle('Carico massimo ' + tag);
  return Buffer.from(await doc.save());
}

/* --- Ciclo Sign --- */
let contatoreSign = 0;
async function cicloSign(a) {
  const k = ++contatoreSign;
  const tag = a.tag + '-n' + k;
  const pdf = a.pdf;
  const cli = 'firmatario' + k + '@esempio.it';
  const env = await req('sign', SIGN_PORT, 'POST', '/api/saas/v1/envelopes', {
    name: 'Env-' + tag + '.pdf', pdfBase64: pdf.toString('base64'),
    idempotencyKey: 'carico-max-' + tag,
    signers: [{ email: cli, campi: ['Importo', 'Firma'] }],
    callbackUrl: 'http://127.0.0.1:' + SIGN_HOOK_PORT + '/hook/' + a.tag
  }, a.apiKey, false, 'envelope');
  if (env.status !== 200) throw new Error('sign create ' + tag + ' -> ' + env.status + ' ' + JSON.stringify(env.json).slice(0, 120));
  const envId = env.json.envelope.id;
  const token = decodeURIComponent((/#invito=([^&]+)/.exec(env.json.signers[0].url) || [])[1] || '');
  if (!token) throw new Error('sign ' + tag + ': link invito mancante');
  const apri = await req('sign', SIGN_PORT, 'GET', '/api/app/invite/document?token=' + token);
  if (apri.status !== 200 || apri.buf.slice(0, 5).toString() !== '%PDF-') throw new Error('sign ' + tag + ': apertura -> ' + apri.status);
  const ver = await req('sign', SIGN_PORT, 'POST', '/api/app/invite/verify', { token });
  if (ver.status !== 200 || ver.json.email !== cli) throw new Error('sign ' + tag + ': verify -> ' + ver.status);
  const firmato = Buffer.concat([pdf, Buffer.from('\n%firmato-' + tag + '-' + cli)]);
  const sig = await req('sign', SIGN_PORT, 'POST', '/api/app/invite/signed', {
    token, pdfBase64: firmato.toString('base64'),
    signedSha256: crypto.createHash('sha256').update(firmato).digest('hex'),
    answers: { Importo: String(500 + k) }, signs: []
  }, null, false, 'firma');
  /* L'assemblaggio finale e' asincrono: la firma risponde subito con
   * finaleInCorso, l'envelope diventa "completa" nel poll qui sotto. */
  if (sig.status !== 200) throw new Error('sign ' + tag + ': firma -> ' + sig.status);
  let completa = null;
  const tPoll = Date.now();
  for (let i = 0; i < 200; i++) {
    const st = await req('sign', SIGN_PORT, 'GET', '/api/saas/v1/envelopes/' + envId, null, a.apiKey);
    if (st.status === 200 && st.json.envelope && st.json.envelope.status === 'completa') { completa = st.json.envelope; break; }
    await wait(50);
  }
  annota('sign', 'attesa_completa', Date.now() - tPoll);
  if (!completa) throw new Error('sign ' + tag + ': mai completa');
  /* L'assemblaggio e' asincrono: l'envelope diventa "completa" quando le
   * firme ci sono tutte, il PDF finale (pdf-lib + TSA) puo' arrivare un attimo
   * dopo. Si ritenta: un 404/momentaneo non e' un errore, un ritardo oltre
   * il tetto si'. */
  let doc = null;
  for (let i = 0; i < 200; i++) {
    doc = await req('sign', SIGN_PORT, 'GET', '/api/saas/v1/envelopes/' + envId + '/document', null, a.apiKey, false, 'documento');
    if (doc.status === 200 && doc.buf.slice(0, 5).toString() === '%PDF-' && /attachment/.test(doc.hdr['content-disposition'] || '')) break;
    await wait(50);
  }
  if (!doc || doc.status !== 200 || doc.buf.slice(0, 5).toString() !== '%PDF-' || !/attachment/.test(doc.hdr['content-disposition'] || '')) throw new Error('sign ' + tag + ': documento invalido');
}

/* --- Cicli Attend --- */
const B = '/api/v1/attend';
function csvPer(emails, minuti) {
  return ['Nome (nome originale),Email utente,Durata (minuti)']
    .concat(emails.map((e, i) => 'Corsista ' + i + ',' + e + ',' + (minuti + i)))
    .concat(['Estraneo,estraneo@fuori.it,' + minuti])
    .join('\n');
}
const ATTENDEE_ZOOM = ['paolo.rossi@corsisti.it', 'serena.bianchi@corsisti.it', 'marco.verdi@corsisti.it', 'giulia.neri@corsisti.it', 'luca.marroni@corsisti.it'];
function icsZoom(uid, conEvento) {
  const z = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const inizio = new Date(Date.now() + 3600000);
  return ['BEGIN:VCALENDAR', 'PRODID:-//Zoom//Carico//IT', 'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:' + uid,
    'SUMMARY:Corso Zoom ' + conEvento,
    'DTSTART:' + z(inizio),
    'DTEND:' + z(new Date(inizio.getTime() + 2 * 3600000)),
    ...ATTENDEE_ZOOM.map((c) => 'ATTENDEE:mailto:' + c),
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}
let contatoreZoom = 0, contatoreApi = 0;
async function cicloZoom(a) {
  const n = ++contatoreZoom;
  const uid = a.id + '-zoom-' + n + '-@carico-max';
  const ics = await req('attend', ATTEND_PORT, 'POST', B + '/import/ics', {
    ics: icsZoom(uid, n),
    webhookUrl: 'http://127.0.0.1:' + ATTEND_HOOK_PORT + '/hook/' + a.id
  }, a.chiave, false, 'ics_zoom');
  if (ics.status !== 201 || !(ics.json.create || []).length) throw new Error('zoom ' + a.id + ' n' + n + ': ics -> ' + ics.status + ' ' + JSON.stringify(ics.json).slice(0, 120));
  const s = ics.json.create[0].sessione;
  segretiSessione.set(s.id, a.segreto);
  const rec = await req('attend', ATTEND_PORT, 'POST', B + '/sessioni/' + s.id + '/presenze-video?sogliaVideoPercentuale=70', csvPer(ATTENDEE_ZOOM, 180), a.chiave, true, 'presenze_zoom');
  if (rec.status !== 200) throw new Error('zoom ' + a.id + ' n' + n + ': presenze -> ' + rec.status);
  const chiusa = await req('attend', ATTEND_PORT, 'POST', B + '/sessioni/' + s.id + '/chiudi', {}, a.chiave, false, 'chiusura_zoom');
  if (chiusa.status !== 200 || chiusa.json.catenaIntegra !== true) throw new Error('zoom ' + a.id + ' n' + n + ': chiusura -> ' + chiusa.status);
  const reso = await req('attend', ATTEND_PORT, 'GET', B + '/sessioni/' + s.id + '/resoconto', undefined, a.chiave, false, 'resoconto_zoom');
  if (reso.status !== 200) throw new Error('zoom ' + a.id + ' n' + n + ': resoconto -> ' + reso.status);
  const ver = await req('attend', ATTEND_PORT, 'GET', B + '/sessioni/' + s.id + '/verifica', undefined, a.chiave, false, 'verifica_zoom');
  if (!ver.json.verifica || ver.json.verifica.integra !== true) throw new Error('zoom ' + a.id + ' n' + n + ': catena rotta');
}
async function cicloApi(a) {
  const n = ++contatoreApi;
  const emails = [0, 1, 2, 3, 4].map((i) => 'c' + i + '.' + a.id + '@test.it');
  const r = await req('attend', ATTEND_PORT, 'POST', B + '/sessioni', {
    corso: 'Corso API ' + a.id + ' n.' + n,
    inizioAt: Date.now() + 60000, fineAt: Date.now() + 1800000, tolleranzaMin: 5,
    webhookUrl: 'http://127.0.0.1:' + ATTEND_HOOK_PORT + '/hook/' + a.id,
    corsisti: emails.map((e, i) => ({ nome: 'Corsista ' + i, email: e }))
  }, a.chiave, false, 'creazione_api');
  if (r.status !== 201) throw new Error('api ' + a.id + ' n' + n + ' -> ' + r.status);
  segretiSessione.set(r.json.sessione.id, a.segreto);
  const id = r.json.sessione.id;
  const rec = await req('attend', ATTEND_PORT, 'POST', B + '/sessioni/' + id + '/presenze-video?sogliaVideoPercentuale=70', csvPer(emails, 200), a.chiave, true, 'presenze_api');
  if (rec.status !== 200) throw new Error('api ' + a.id + ' n' + n + ': presenze -> ' + rec.status);
  const chiusa = await req('attend', ATTEND_PORT, 'POST', B + '/sessioni/' + id + '/chiudi', {}, a.chiave, false, 'chiusura_api');
  if (chiusa.status !== 200 || chiusa.json.catenaIntegra !== true) throw new Error('api ' + a.id + ' n' + n + ': chiusura -> ' + chiusa.status);
  const reso = await req('attend', ATTEND_PORT, 'GET', B + '/sessioni/' + id + '/resoconto', undefined, a.chiave, false, 'resoconto_api');
  if (reso.status !== 200 || reso.json.resoconto.riepilogo.corsisti !== 5) throw new Error('api ' + a.id + ' n' + n + ': resoconto -> ' + reso.status);
  const ver = await req('attend', ATTEND_PORT, 'GET', B + '/sessioni/' + id + '/verifica', undefined, a.chiave, false, 'verifica_api');
  if (!ver.json.verifica || ver.json.verifica.integra !== true) throw new Error('api ' + a.id + ' n' + n + ': catena rotta');
}

(async () => {
  const tInizio = Date.now();
  await new Promise((r) => sink.listen(SMTP_PORT, r));
  await new Promise((r) => tsaFinta.listen(TSA_PORT, '127.0.0.1', r));
  await new Promise((r) => hookSign.listen(SIGN_HOOK_PORT, '127.0.0.1', r));
  await new Promise((r) => hookAttend.listen(ATTEND_HOOK_PORT, '127.0.0.1', r));
  await aspetta('sign', SIGN_PORT, '/api/health', 200);
  await aspetta('attend', ATTEND_PORT, '/healthz', 200);
  console.log('Server su (Sign :' + SIGN_PORT + ', Attend :' + ATTEND_PORT + ') \u2014 ' + os.cpus().length + ' core\n');

  const loginOp = await req('sign', SIGN_PORT, 'POST', '/api/app/login', { method: 'code', code: 'codice-test' });
  if (loginOp.status !== 200 || !loginOp.json.token) throw new Error('login operatore fallito: ' + loginOp.status);
  const tokOp = loginOp.json.token;

  const aziendeSign = [];
  for (let i = 1; i <= N_SIGN; i++) {
    const tag = 'max' + String(i).padStart(2, '0');
    const reg = await req('sign', SIGN_PORT, 'POST', '/api/saas/v1/registrazione', {
      azienda: 'Max ' + i + ' S.p.A.', email: tag + '@carico-max.it',
      callbackUrl: 'http://127.0.0.1:' + SIGN_HOOK_PORT + '/hook/' + tag
    }, null, false, 'registrazione', { 'x-forwarded-for': '10.40.0.' + (i + 1) });
    if (reg.status !== 200) throw new Error('registrazione sign ' + tag + ' -> ' + reg.status);
    const p = await req('sign', SIGN_PORT, 'POST', '/api/app/gestione/partners/' + reg.json.partnerId + '/piano', { piano: 'enterprise' }, tokOp);
    if (p.status !== 200) throw new Error('piano sign ' + tag + ' -> ' + p.status);
    /* La registrazione non emette piu' le chiavi: si attivano dalla
     * dashboard aziendale (login via codice + le-mie-api), come in
     * produzione. Ogni azienda usa il suo IP finto: il limite di 5 codici
     * per IP in 30 minuti e' una protezione reale che il setup non deve
     * niettare, aggirare o aspettare. */
    const ipAz = { 'x-forwarded-for': '10.41.0.' + (i + 1) };
    const codAz = await req('sign', SIGN_PORT, 'POST', '/api/app/login/email', { email: tag + '@carico-max.it' }, null, false, 'codice', ipAz);
    const loginAz = await req('sign', SIGN_PORT, 'POST', '/api/app/login', { method: 'email', email: tag + '@carico-max.it', code: codAz.json.code }, null, false, 'login', ipAz);
    if (loginAz.status !== 200) throw new Error('login azienda ' + tag + ' -> ' + loginAz.status);
    const attiva = await req('sign', SIGN_PORT, 'POST', '/api/app/gestione/le-mie-api', { azienda: 'Max ' + i + ' S.p.A.' }, loginAz.json.token, false, 'attiva', ipAz);
    if (attiva.status !== 200 || !attiva.json.apiKey) throw new Error('attivazione chiavi ' + tag + ' -> ' + attiva.status);
    segretiSign.set('/hook/' + tag, attiva.json.webhookSecret);
    aziendeSign.push({ i, tag, apiKey: attiva.json.apiKey, pdf: await pdfAzienda(tag) });
  }
  const zoomAziende = Aziende.slice(0, N_ZOOM);
  const apiAziende = Aziende.slice(N_ZOOM);
  console.log('Setup: ' + N_SIGN + ' aziende Sign (enterprise) + ' + N_ZOOM + ' aziende canale Meet/Zoom + ' + N_API + ' aziende API\n');

  console.log('MASSIMO CARICO (' + (DURATA_MS / 1000) + 's, nessuna pausa): ' + N_SIGN + ' worker Sign + ' + N_ZOOM + ' worker Zoom + ' + N_API + ' worker API\n');
  const falliti = [];
  let cicliSign, cicliZoom, cicliApi;
  const procSign = () => leggiProc(srvSign.pid);
  const procAttend = () => leggiProc(srvAttend.pid);
  const cpu0S = procSign(), cpu0A = procAttend();
  const rssMax = { sign: cpu0S.rssKb, attend: cpu0A.rssKb };
  const campiona = setInterval(() => {
    const s = procSign(), a = procAttend();
    if (s) rssMax.sign = Math.max(rssMax.sign, s.rssKb);
    if (a) rssMax.attend = Math.max(rssMax.attend, a.rssKb);
    req('sign', SIGN_PORT, 'GET', '/api/health', null, null, false, 'health_sign').catch(() => {});
    req('attend', ATTEND_PORT, 'GET', '/healthz', null, null, false, 'health_attend').catch(() => {});
  }, 1000);

  const tCarico = Date.now();
  const lavoratore = (fn, conta) => async (a) => {
    while (Date.now() - tCarico < DURATA_MS) {
      try { await fn(a); conta.n++; }
      catch (e) { falliti.push(e.message); await wait(100); }
    }
  };
  const cS = { n: 0 }, cZ = { n: 0 }, cA = { n: 0 };
  await Promise.all([
    ...aziendeSign.map((a) => lavoratore(cicloSign, cS)(a)),
    ...zoomAziende.map((a) => lavoratore(cicloZoom, cZ)(a)),
    ...apiAziende.map((a) => lavoratore(cicloApi, cA)(a))
  ]);
  cicliSign = cS.n; cicliZoom = cZ.n; cicliApi = cA.n;
  clearInterval(campiona);
  const durataCarico = Date.now() - tCarico;

  /* Svuotamento coda webhook: sotto CPU satura le consegne restano indietro;
   * attendiamo (max 30s) che raggiungano i cicli completati o si stabilizzino. */
  console.log('\nSvuotamento coda webhook...');
  let stabile = 0, ultimoTotale = -1;
  for (let i = 0; i < 120; i++) {
    const totale = eventiSign.length + eventiAttend.length;
    const suff = eventiSign.filter((e) => e.event === 'envelope.creata').length >= cicliSign
      && eventiAttend.filter((e) => e.event === 'sessione.creata').length >= cicliZoom + cicliApi
      && eventiAttend.filter((e) => e.event === 'sessione.chiusa').length >= cicliZoom + cicliApi;
    if (suff) break;
    if (totale === ultimoTotale) { stabile++; if (stabile >= 12) break; } else stabile = 0;
    ultimoTotale = totale;
    await wait(250);
  }
  console.log('  coda svuotata dopo ' + ((Date.now() - tCarico - durataCarico) / 1000).toFixed(1) + 's');

  let problemi = falliti.length;
  for (const f of falliti.slice(0, 10)) console.error('  ERRORE: ' + f);

  console.log('\n--- Webhook ---');
  console.log('  Sign: ' + eventiSign.length + ' eventi (creata=' + eventiSign.filter((e) => e.event === 'envelope.creata').length
    + ', completa=' + eventiSign.filter((e) => e.event === 'envelope.completa').length + '), firme cattive: ' + firmeCattiveSign.length);
  console.log('  Attend: ' + eventiAttend.length + ' eventi (creata=' + eventiAttend.filter((e) => e.event === 'sessione.creata').length
    + ', chiusa=' + eventiAttend.filter((e) => e.event === 'sessione.chiusa').length + '), firme cattive: ' + firmeCattiveAttend.length);
  if (firmeCattiveSign.length || firmeCattiveAttend.length) problemi++;
  if (eventiSign.filter((e) => e.event === 'envelope.creata').length < cicliSign) problemi++;
  if (eventiAttend.filter((e) => e.event === 'sessione.creata').length < cicliZoom + cicliApi) problemi++;

  console.log('\n--- Salute finale ---');
  const hSign = await req('sign', SIGN_PORT, 'GET', '/api/health');
  const hAttend = await req('attend', ATTEND_PORT, 'GET', '/healthz');
  console.log('  Sign /api/health -> ' + hSign.status);
  console.log('  Attend /healthz -> ' + hAttend.status + ' sessioniAttive=' + hAttend.json.sessioniAttive
    + ' discoScrivibile=' + hAttend.json.discoScrivibile + ' uptimeSec=' + hAttend.json.uptimeSec);
  if (hSign.status !== 200 || hAttend.status !== 200) problemi++;
  if (/Unhandled|FATAL/m.test(errAttend)) { problemi++; console.error('  Attend stderr: ' + errAttend.slice(-600)); }
  if (/Unhandled|FATAL/m.test(errSign)) { problemi++; console.error('  Sign stderr: ' + errSign.slice(-600)); }

  console.log('\n--- Latenze V6 Sign (massimo carico) ---');
  for (const tipo of ['envelope', 'firma', 'documento', 'attesa_completa', 'health_sign']) console.log('  ' + tipo.padEnd(16) + percentili(lat.sign[tipo]));
  console.log('\n--- Latenze V6 Attend canale Meet/Zoom ---');
  for (const tipo of ['ics_zoom', 'presenze_zoom', 'chiusura_zoom', 'resoconto_zoom', 'verifica_zoom']) console.log('  ' + tipo.padEnd(16) + percentili(lat.attend[tipo]));
  console.log('\n--- Latenze V6 Attend canale API ---');
  for (const tipo of ['creazione_api', 'presenze_api', 'chiusura_api', 'resoconto_api', 'verifica_api']) console.log('  ' + tipo.padEnd(16) + percentili(lat.attend[tipo]));

  const cpu1S = procSign(), cpu1A = procAttend();
  const cpuSecS = (cpu1S.cpuTick - cpu0S.cpuTick) / CLK;
  const cpuSecA = (cpu1A.cpuTick - cpu0A.cpuTick) / CLK;
  console.log('\n--- Risorse durante il carico (' + (durataCarico / 1000).toFixed(1) + 's) ---');
  console.log('  Sign:   CPU ' + cpuSecS.toFixed(1) + 's (' + Math.round(cpuSecS / (durataCarico / 1000) * 100) + '% di un core), RSS max ' + Math.round(rssMax.sign / 1024) + ' MB');
  console.log('  Attend: CPU ' + cpuSecA.toFixed(1) + 's (' + Math.round(cpuSecA / (durataCarico / 1000) * 100) + '% di un core), RSS max ' + Math.round(rssMax.attend / 1024) + ' MB');

  console.log('\n--- Throughput ---');
  console.log('  Sign:   ' + richiesteSign + ' richieste (' + (richiesteSign / (durataCarico / 1000)).toFixed(1) + ' req/s), ' + cicliSign + ' cicli firma');
  console.log('  Attend Zoom: ' + cicliZoom + ' corsi completi | Attend API: ' + cicliApi + ' corsi completi | ' + richiesteAttend + ' richieste (' + (richiesteAttend / (durataCarico / 1000)).toFixed(1) + ' req/s)');

  const esitoFinale = problemi === 0;
  console.log('\nRisultato: ' + (esitoFinale ? 'MASSIMO CARICO OK' : 'MASSIMO CARICO CON PROBLEMI (' + problemi + ')')
    + ' \u2014 ' + ((Date.now() - tInizio) / 1000).toFixed(1) + 's totali');
  srvSign.kill(); srvAttend.kill();
  sink.close(); tsaFinta.close(); hookSign.close(); hookAttend.close();
  process.exit(esitoFinale ? 0 : 1);
})().catch((e) => {
  console.error('ERRORE: ' + (e && e.stack || e));
  console.error('stderr Sign:\n' + errSign.slice(-1500));
  console.error('stderr Attend:\n' + errAttend.slice(-1500));
  srvSign.kill(); srvAttend.kill();
  sink.close(); tsaFinta.close(); hookSign.close(); hookAttend.close();
  process.exit(1);
});
