/*
 * Scenario realistico V6 Attend con due aziende reali in parallelo:
 *
 *   UMANA (ente formativo, Meet/Zoom, profilo 'meet'):
 *     registrazione self-service -> piano business assegnato dal gestore ->
 *     import ICS con 1 corso su Meet + 2 su Zoom, 15 partecipanti ciascuno ->
 *     report presenze video per ogni corso (con un estraneo fuori roster) ->
 *     chiusura del corso Meet con esiti firmati -> resoconto + catena +
 *     attestato PDF.
 *
 *   FORMANEXT (LMS integrato, profilo 'api'):
 *     registrazione self-service -> piano business dal gestore -> 10 corsi
 *     online creati via API (media 12 alunni, tra 10 e 14) con chiavi di
 *     idempotenza e un retry -> chiusura dei 5 corsi finiti -> attestato.
 *
 * Verifiche: webhook ESATTI (13 sessione.creata, 6 sessione.chiusa, zero
 * duplicati, zero perdite, firme HMAC valide), isolamento tra le due aziende,
 * quote coerenti col piano, catena integra, latenze per tipo di chiamata.
 * Avvio: node tests/scenario-umana-formanext.js
 */
const PORT = 4187;
const HOOK_PORT = 4188;
const B = '/api/v1/attend';
process.env.PORT = String(PORT);
process.env.V6_ATTEND_WEBHOOK_LOOPBACK = '1';
process.env.V6_ATTEND_ORIGIN = 'http://127.0.0.1:' + PORT;
process.env.V6_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v6attend-scenario-'));
process.env.V6_ATTEND_ADMIN_KEY = 'admin-scenario';
process.env.APP_TOKEN_SECRET = 'segreto-scenario';

const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');

let passed = 0, failures = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  \u2713 ' + msg); }
  else { failures++; console.error('  \u2717 ' + msg); }
}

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
      richiesta('GET', '/attend-registrazione').then((r) => (r.status === 200 ? risolvi(true) : (n-- > 0 ? setTimeout(tenta, 250) : rifiuta(new Error('server non pronto'))))).catch(() => { if (n-- > 0) setTimeout(tenta, 250); else rifiuta(new Error('server non pronto')); });
    };
    tenta();
  });
}

const NOMI = ['Antonio Esposito', 'Franca Lupo', 'Mario Rossi', 'Luisa Bianchi', 'Carlo Verdi', 'Sara Neri', 'Paolo Gialli', 'Serena Bruni', 'Marco Fabbri', 'Elena Moretti', 'Luca Gallo', 'Chiara Masi', 'Davide Fontana', 'Giulia Riva', 'Alberto Sanna'];

function icsUmana() {
  const eventiUmana = [
    { uid: 'meet-sicurezza-base@umana', titolo: 'Sicurezza sul lavoro \u2014 modulo base (Meet)', giorno: 1, piattaforma: 'Google Meet' },
    { uid: 'zoom-addetto-primo-soccorso@umana', titolo: 'Addetto primo soccorso (Zoom)', giorno: 2, piattaforma: 'Zoom' },
    { uid: 'zoom-sicurezza-avanzata@umana', titolo: 'Sicurezza avanzata \u2014 rischio elettrico (Zoom)', giorno: 3, piattaforma: 'Zoom' }
  ];
  const righe = ['BEGIN:VCALENDAR'];
  for (const ev of eventiUmana) {
    const inizio = new Date(Date.now() + ev.giorno * 86400000);
    const fine = new Date(inizio.getTime() + 4 * 3600000);
    const z = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    righe.push('BEGIN:VEVENT');
    righe.push('UID:' + ev.uid);
    righe.push('SUMMARY:' + ev.titolo + ' \u2014 ' + ev.piattaforma);
    righe.push('DTSTART:' + z(inizio));
    righe.push('DTEND:' + z(fine));
    for (let i = 0; i < 15; i++) {
      const nome = NOMI[i];
      righe.push('ATTENDEE;CN=' + nome + ':mailto:' + nome.toLowerCase().replace(' ', '.') + '@umana-corsi.it');
    }
    righe.push('ORGANIZER;CN=Umana Formazione:mailto:corsi@umana.it');
    righe.push('END:VEVENT');
  }
  righe.push('END:VCALENDAR');
  return righe.join('\r\n');
}

function csvPresenze(emails, outsider) {
  const righe = ['Nome (nome originale),Email utente,Durata (minuti)'];
  emails.forEach((e, i) => righe.push(NOMI[i] + ',' + e + ',' + (205 + (i % 20))));
  if (outsider) righe.push('Estraneo Sconosciuto,estraneo@fuori.it,230');
  return righe.join('\n');
}

const emailsUmana = NOMI.map((n) => n.toLowerCase().replace(' ', '.') + '@umana-corsi.it');

async function cicloUmana(chiave, webhookUrl, segreto) {
  let errori = 0;
  const ics = icsUmana();
  const importa = await richiesta('POST', B + '/import/ics', { ics, tolleranzaMin: 5, webhookUrl }, chiave, false, undefined, 'ics');
  if (!(importa.status === 201 && importa.json.create.length === 3 && importa.json.scarti.length === 0)) {
    errori++;
    return { errori, sessioni: [] };
  }
  const sessioni = importa.json.create.map((c) => c.sessione);
  for (const c of importa.json.create) segretiSessione.set(c.sessione.id, segreto);
  if (sessioni.some((s) => s.corsisti.length !== 15)) errori++;
  if (!sessioni.every((s) => s.docente && s.docente.email === 'corsi@umana.it')) errori++;

  for (const s of sessioni) {
    const rec = await richiesta('POST', B + '/sessioni/' + s.id + '/presenze-video?sogliaVideoPercentuale=70', csvPresenze(emailsUmana, true), chiave, true, undefined, 'presenze');
    if (rec.status !== 200 || rec.json.riepilogo.videoSenzaCorsista !== 1) errori++;
  }

  const meet = sessioni.find((s) => /Meet/.test(s.corso));
  const chiusa = await richiesta('POST', B + '/sessioni/' + meet.id + '/chiudi', {}, chiave, false, undefined, 'chiusura');
  if (!(chiusa.status === 200 && chiusa.json.catenaIntegra === true && chiusa.json.esiti.length === 15)) errori++;
  const reso = await richiesta('GET', B + '/sessioni/' + meet.id + '/resoconto', undefined, chiave, false, undefined, 'resoconto');
  if (!(reso.status === 200 && reso.json.resoconto.riepilogo.corsisti === 15)) errori++;
  const ver = await richiesta('GET', B + '/sessioni/' + meet.id + '/verifica', undefined, chiave, false, undefined, 'verifica');
  if (!(ver.json.verifica && ver.json.verifica.integra)) errori++;
  const att = await richiesta('GET', B + '/sessioni/' + meet.id + '/attestato/' + chiusa.json.esiti[0].corsistaId, undefined, chiave);
  if (!(att.status === 200 && att.buf.subarray(0, 4).toString() === '%PDF')) errori++;
  return { errori, sessioni };
}

async function cicloFormanext(chiave, webhookUrl, segreto) {
  let errori = 0;
  let corpoOrdine4 = null;
  const sessioni = [];
  for (let i = 0; i < 10; i++) {
    const alunni = 10 + (i % 5);
    const corpo = {
      corso: 'Onboarding vendita \u2014 modulo ' + (i + 1),
      inizioAt: Date.now() + 86400000 + i * 7200000,
      fineAt: Date.now() + 86400000 + i * 7200000 + 3 * 3600000,
      tolleranzaMin: 5,
      sogliaPercentuale: 75,
      verificaIdentita: i % 2 === 0,
      webhookUrl,
      corsisti: Array.from({ length: alunni }, (_, k) => ({ nome: 'Alunno ' + k, email: 'alunno' + k + '.c' + i + '@formanext-lms.it' }))
    };
    const r = await richiesta('POST', B + '/sessioni', corpo, chiave, false, { 'Idempotency-Key': 'fx-ord-' + (1000 + i) }, 'creazione');
    if (r.status !== 201) { errori++; continue; }
    segretiSessione.set(r.json.sessione.id, segreto);
    sessioni.push(r.json.sessione);
    if (i === 3) corpoOrdine4 = corpo;
  }
  if (sessioni.length !== 10) errori++;

  const replay = await richiesta('POST', B + '/sessioni', corpoOrdine4, chiave, false, { 'Idempotency-Key': 'fx-ord-1003' }, 'creazione');
  if (!(replay.status === 200 && replay.json.sessione.id === sessioni[3].id)) errori++;

  let attestato = null;
  for (let i = 0; i < 5; i++) {
    const chiusa = await richiesta('POST', B + '/sessioni/' + sessioni[i].id + '/chiudi', {}, chiave, false, undefined, 'chiusura');
    if (!(chiusa.status === 200 && chiusa.json.catenaIntegra === true)) { errori++; continue; }
    if (i === 0) attestato = chiusa.json;
  }
  if (attestato) {
    const att = await richiesta('GET', B + '/sessioni/' + sessioni[0].id + '/attestato/' + attestato.esiti[0].corsistaId, undefined, chiave);
    if (!(att.status === 200 && att.buf.subarray(0, 4).toString() === '%PDF')) errori++;
  }
  const lista = await richiesta('GET', B + '/sessioni', undefined, chiave, false, undefined, 'lista');
  if (!(lista.status === 200 && lista.json.sessioni.length === 10)) errori++;
  return { errori, sessioni };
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
  ok(await attendiServer(), 'server Attend avviato su porta ' + PORT);

  console.log('\n[1] le due aziende si registrano da sole');
  const umana = await richiesta('POST', B + '/registrazione', { azienda: 'Umana Formazione', email: 'formazione@umana.it' });
  const formanext = await richiesta('POST', B + '/registrazione', { azienda: 'Formanext SpA', email: 'api@formanext.it' });
  ok(umana.status === 201 && formanext.status === 201, 'Umana e Formanext registrate (piano pilota, chiavi una sola volta)');
  const CHIAVE_U = umana.json.apiKey, SEGRETO_U = umana.json.webhookSecret;
  const CHIAVE_F = formanext.json.apiKey, SEGRETO_F = formanext.json.webhookSecret;

  console.log('\n[2] ognuna sceglie il proprio canale dalla dashboard');
  const pu = await richiesta('POST', B + '/dashboard/profilo', { profilo: 'meet' }, CHIAVE_U);
  const pf = await richiesta('POST', B + '/dashboard/profilo', { profilo: 'api' }, CHIAVE_F);
  ok(pu.status === 200 && pu.json.profilo === 'meet' && pf.status === 200 && pf.json.profilo === 'api', 'Umana \u2192 Meet/Zoom, Formanext \u2192 API (dalla stessa registrazione)');
  const hookU = await richiesta('POST', B + '/dashboard/webhook', { webhookUrl: 'http://127.0.0.1:' + HOOK_PORT + '/hook/umana' }, CHIAVE_U);
  const hookF = await richiesta('POST', B + '/dashboard/webhook', { webhookUrl: 'http://127.0.0.1:' + HOOK_PORT + '/hook/formanext' }, CHIAVE_F);
  ok(hookU.status === 200 && hookF.status === 200, 'webhook registrati per entrambe');

  console.log('\n[3] il gestore assegna il piano business');
  const pU = await richiesta('POST', B + '/admin/partner/' + umana.json.partnerId + '/piano', { piano: 'business' }, 'admin-scenario');
  const pF = await richiesta('POST', B + '/admin/partner/' + formanext.json.partnerId + '/piano', { piano: 'business' }, 'admin-scenario');
  ok(pU.status === 200 && pF.status === 200, 'piano business attivo per entrambe (100 sessioni/mese, verifica identita inclusa)');

  console.log('\n[4] Umana e Formanext lavorano in parallelo');
  const [ru, rf] = await Promise.all([
    cicloUmana(CHIAVE_U, 'http://127.0.0.1:' + HOOK_PORT + '/hook/umana', SEGRETO_U),
    cicloFormanext(CHIAVE_F, 'http://127.0.0.1:' + HOOK_PORT + '/hook/formanext', SEGRETO_F)
  ]);
  ok(ru.errori === 0, 'Umana: 3 sessioni da ICS (1 Meet + 2 Zoom, 15 partecipanti), presenze, chiusura, attestato \u2014 0 errori');
  ok(rf.errori === 0, 'Formanext: 10 corsi via API (media 12 alunni), retry idempotente, 5 chiusure, attestato \u2014 0 errori');

  console.log('\n[5] webhook: consegna esatta, firme, isolamento');
  const atteseTotale = 13 + 6;
  const tAttesa = Date.now();
  while (eventi.length < atteseTotale && Date.now() - tAttesa < 20000) {
    await new Promise((r) => setTimeout(r, 250));
  }
  const crea = eventi.filter((e) => e.event === 'sessione.creata').length;
  const chiue = eventi.filter((e) => e.event === 'sessione.chiusa').length;
  ok(crea === 13, "webhook 'sessione.creata' esatti: " + crea + '/13 (3 Umana da ICS + 10 Formanext via API)');
  ok(chiue === 6, "webhook 'sessione.chiusa' esatti: " + chiue + '/6 (1 Umana + 5 Formanext)');
  const viste = new Set(eventi.map((e) => e.event + '|' + e.sessioneId));
  ok(viste.size === eventi.length, 'nessun webhook duplicato (' + viste.size + ' unici su ' + eventi.length + ')');
  ok(firmeCattive.length === 0, 'tutte le firme HMAC valide con il segreto giusto per azienda');
  const isolamento = await richiesta('GET', B + '/sessioni/' + ru.sessioni[0].id, undefined, CHIAVE_F);
  ok(isolamento.status === 404, 'Formanext non vede le sessioni di Umana (404)');

  console.log('\n[6] quote e stato finale');
  const dashU = await richiesta('GET', B + '/dashboard', undefined, CHIAVE_U);
  const dashF = await richiesta('GET', B + '/dashboard', undefined, CHIAVE_F);
  ok(dashU.json.quota.usate === 3 && dashU.json.quota.limite === 100, 'Umana: quota 3/100');
  ok(dashF.json.quota.usate === 10 && dashF.json.quota.limite === 100, 'Formanext: quota 10/100');
  ok(!errServer.includes('Unhandled'), 'nessun errore non gestito nel server');

  console.log('\n[7] latenze');
  for (const tipo of ['ics', 'creazione', 'presenze', 'chiusura', 'resoconto', 'verifica', 'lista']) {
    console.log('  ' + tipo + ': ' + percentili(latenze[tipo]));
  }
  console.log('  durata totale: ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');

  figlio.kill();
  ricevitore.close();
  console.log('\nRisultato: ' + passed + ' ok, ' + failures + ' falliti');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('Scenario errore: ' + (e && e.stack || e));
  try { figlio.kill(); } catch (_) { /* già terminato */ }
  process.exit(1);
});
