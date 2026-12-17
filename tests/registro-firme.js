/*
 * Verifica del REGISTRO DEI CORSI di V6 Attend (firme in catena):
 * il docente firma i 5 momenti del registro cartaceo in ordine, i corsisti
 * firmano la propria riga (entrata e uscita) quando l'azienda attiva
 * l'impostazione del corso.
 *
 *   - ICS Meet/Zoom: l'ORGANIZER diventa il docente (con token proprio,
 *     v6atd_), non conta piu' tra i corsisti
 *   - ordine delle firme del docente non si salta: uscita prima di entrata
 *     -> 409, salto di un momento -> 409, duplicato -> 409
 *   - corsista: entrata solo dopo la firma del docente (aula_non_aperta),
 *     uscita solo dopo la propria entrata, una sola firma per momento
 *   - impostazione del corso firmeCorsisti: false -> firma corsista 403
 *   - ogni firma e' una voce della catena (firma_registro): verifica integra
 *   - chiusura: esiti solo dei corsisti, PDF registro con firme + catenaHead
 *
 * Avvio: node tests/registro-firme.js
 */
const PORT = 4192;
const HOOK_PORT = 4193;
const B = '/api/v1/attend';
process.env.PORT = String(PORT);
process.env.V6_ATTEND_WEBHOOK_LOOPBACK = '1';
process.env.V6_ATTEND_ORIGIN = 'http://127.0.0.1:' + PORT;
process.env.V6_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v6attend-registro-'));
process.env.V6_ATTEND_ADMIN_KEY = 'admin-registro';
process.env.APP_TOKEN_SECRET = 'segreto-registro';

const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

let passed = 0, failures = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  \u2713 ' + msg); }
  else { failures++; console.error('  \u2717 ' + msg); }
}

const ricevitore = http.createServer((req, res) => {
  req.resume();
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end('{"ok":true}');
});

function richiesta(method, percorso, corpo, chiave, intestazioniExtra) {
  return new Promise((risolvi, rifiuta) => {
    const dati = corpo === undefined ? null : Buffer.from(typeof corpo === 'string' ? corpo : JSON.stringify(corpo));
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
        risolvi({ status: res.statusCode, json, testo, buf, tipo: res.headers['content-type'] || '', disp: res.headers['content-disposition'] || '' });
      });
    });
    req.on('error', rifiuta);
    if (dati) req.end(dati); else req.end();
  });
}

function attendiServer() {
  return new Promise((risolvi, rifiuta) => {
    let n = 60;
    const tenta = () => {
      richiesta('GET', '/healthz').then((r) => (r.status === 200 ? risolvi(true) : (n-- > 0 ? setTimeout(tenta, 250) : rifiuta(new Error('server non pronto'))))).catch(() => { if (n-- > 0) setTimeout(tenta, 250); else rifiuta(new Error('server non pronto')); });
    };
    tenta();
  });
}

const CORSISTI = ['Antonio Esposito', 'Franca Lupo', 'Mario Rossi', 'Luisa Bianchi'];

function icsInCorso() {
  const inizio = new Date(Date.now() - 30 * 60000);
  const fine = new Date(Date.now() + 3 * 3600000);
  const z = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const righe = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:aula-in-corso@umana', 'SUMMARY:Sicurezza sul lavoro (Meet)', 'DTSTART:' + z(inizio), 'DTEND:' + z(fine)];
  for (const n of CORSISTI) righe.push('ATTENDEE;CN=' + n + ':mailto:' + n.toLowerCase().replace(' ', '.') + '@umana-corsi.it');
  righe.push('ORGANIZER;CN=Umana Formazione:mailto:corsi@umana.it', 'END:VEVENT', 'END:VCALENDAR');
  return righe.join('\r\n');
}

function pdfValido(buf) {
  return buf.subarray(0, 4).toString() === '%PDF' && buf.toString('latin1').includes('%%EOF') && buf.length > 800;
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
  await new Promise((r) => ricevitore.listen(HOOK_PORT, r));
  ok(await attendiServer(), 'server Attend avviato su porta ' + PORT);

  console.log('\n[1] setup: azienda, ICS in corso, organizer = docente');
  const reg = await richiesta('POST', B + '/registrazione', { azienda: 'Umana Formazione', email: 'formazione@umana.it' });
  ok(reg.status === 201 && reg.json.apiKey, 'registrazione self-service (201, chiave v6at_)');
  const CHIAVE = reg.json.apiKey;
  await richiesta('POST', B + '/admin/partner/' + reg.json.partnerId + '/piano', { piano: 'business' }, 'admin-registro');

  const importa = await richiesta('POST', B + '/import/ics', { ics: icsInCorso(), tolleranzaMin: 5, webhookUrl: 'http://127.0.0.1:' + HOOK_PORT + '/h' }, CHIAVE);
  ok(importa.status === 201 && importa.json.create.length === 1, 'ICS (evento in corso) \u2192 1 sessione');
  const crea = importa.json.create[0];
  const sess = crea.sessione;
  ok(sess.corsisti.length === 4 && !sess.corsisti.some((c) => c.email === 'corsi@umana.it'), '4 corsisti, organizer fuori');
  ok(sess.docente && sess.docente.email === 'corsi@umana.it' && sess.docente.nome === 'Umana Formazione', 'docente = ORGANIZER (CN \u2192 nome)');
  ok(typeof crea.docenteToken === 'string' && crea.docenteToken.startsWith('v6atd_'), 'token docente (v6atd_) consegnato una volta sola');
  const TOKEN_DOCENTE = crea.docenteToken;
  const TOKEN_C0 = crea.tokens[0].token, TOKEN_C1 = crea.tokens[1].token;
  const sessDettaglio = await richiesta('GET', B + '/sessioni/' + sess.id, undefined, CHIAVE);
  ok(!sessDettaglio.testo.includes('v6atd_') && !sessDettaglio.testo.includes('tokenHash'), 'nessun token docente n\u00e9 hash nella vista sessione');

  console.log('\n[2] firme del docente: ordine del registro non si salta');
  const cInventato = await richiesta('POST', B + '/docente/' + TOKEN_DOCENTE + '/firma', { momento: 'colazione' });
  ok(cInventato.status === 400 && cInventato.json.codice === 'momento_non_valido', 'momento inesistente \u2192 400 momento_non_valido');
  const cSaltato = await richiesta('POST', B + '/docente/' + TOKEN_DOCENTE + '/firma', { momento: 'uscita' });
  ok(cSaltato.status === 409 && cSaltato.json.codice === 'ordine_non_valido', 'uscita prima di entrata \u2192 409 ordine_non_valido');
  const cTokenFalso = await richiesta('POST', B + '/docente/v6atd_' + 'x'.repeat(48) + '/firma', { momento: 'entrata' });
  ok(cTokenFalso.status === 401, 'token docente inventato \u2192 401');
  const seq = ['entrata', 'inizio', 'pausa_entrata', 'pausa_uscita', 'uscita'];
  let cateneDoc = [];
  let sequenzaOk = true;
  for (const m of seq) {
    const r = await richiesta('POST', B + '/docente/' + TOKEN_DOCENTE + '/firma', { momento: m });
    if (!(r.status === 200 && r.json.firma && Number.isInteger(r.json.firma.catenaN))) sequenzaOk = false;
    else cateneDoc.push(r.json.firma.catenaN);
  }
  ok(sequenzaOk, 'i 5 momenti in ordine \u2192 200 con voce di catena');
  const cDup = await richiesta('POST', B + '/docente/' + TOKEN_DOCENTE + '/firma', { momento: 'entrata' });
  ok(cDup.status === 409 && cDup.json.codice === 'momento_gia_firmato', 'entrata firmata due volte \u2192 409 momento_gia_firmato');

  console.log('\n[3] firme dei corsisti (impostazione del corso: attiva)');
  const cAulaChiusa = await richiesta('POST', B + '/corsista/' + TOKEN_C0 + '/firma', { momento: 'colazione' });
  ok(cAulaChiusa.status === 400 && cAulaChiusa.json.codice === 'momento_non_valido', 'momento corsista inesistente \u2192 400');
  const cCorsista = await richiesta('POST', B + '/corsista/' + TOKEN_C0 + '/firma', { momento: 'entrata' });
  ok(cCorsista.status === 200 && cCorsista.json.firma.corsistaId === crea.tokens[0].id, 'corsista firma entrata dopo il docente \u2192 200');
  const cCorsistaDup = await richiesta('POST', B + '/corsista/' + TOKEN_C0 + '/firma', { momento: 'entrata' });
  ok(cCorsistaDup.status === 409 && cCorsistaDup.json.codice === 'firma_gia_presente', 'entrata corsista duplicata \u2192 409 firma_gia_presente');
  const cSalta = await richiesta('POST', B + '/corsista/' + TOKEN_C1 + '/firma', { momento: 'uscita' });
  ok(cSalta.status === 409 && cSalta.json.codice === 'entrata_mancante', 'uscita senza entrata \u2192 409 entrata_mancante');
  const cUscita = await richiesta('POST', B + '/corsista/' + TOKEN_C0 + '/firma', { momento: 'uscita' });
  ok(cUscita.status === 200, 'corsista firma uscita \u2192 200');
  const stato = await richiesta('GET', B + '/corsista/' + TOKEN_C0);
  ok(stato.json.registro && stato.json.registro.docente === 'Umana Formazione' && stato.json.registro.mieFirme.length === 2, 'stato corsista: registro con docente e 2 firme mie');
  ok(stato.json.registro.docenteFirme.length === 5, 'stato corsista: 5 firme docente visibili');

  console.log('\n[4] impostazione del corso: firmeCorsisti false');
  const creaA = await richiesta('POST', B + '/sessioni', {
    corso: 'Webinar informativo',
    inizioAt: Date.now() - 60000,
    fineAt: Date.now() + 2 * 3600000,
    tolleranzaMin: 5,
    docente: { nome: 'Docente Interno', email: 'docente@umana.it' },
    firmeCorsisti: false,
    corsisti: [{ nome: 'Uno', email: 'uno@umana.it' }]
  }, CHIAVE);
  ok(creaA.status === 201 && creaA.json.sessione.firmeCorsisti === false && creaA.json.docenteToken, 'sessione con firmeCorsisti: false (docente con token)');
  const cDisatt = await richiesta('POST', B + '/corsista/' + creaA.json.tokens[0].token + '/firma', { momento: 'entrata' });
  ok(cDisatt.status === 403 && cDisatt.json.codice === 'firme_corsisti_disattivate', 'firma corsista su corso disattivato \u2192 403 firme_corsisti_disattivate');
  const cDocA = await richiesta('POST', B + '/docente/' + creaA.json.docenteToken + '/firma', { momento: 'entrata' });
  ok(cDocA.status === 200, 'il docente firma comunque \u2192 200');
  const cSkip = await richiesta('POST', B + '/docente/' + creaA.json.docenteToken + '/firma', { momento: 'uscita' });
  ok(cSkip.status === 409 && cSkip.json.codice === 'ordine_non_valido', 'salto di inizio/pausa \u2192 409 ordine_non_valido');

  console.log('\n[5] chiusura, registro PDF, catena');
  const chiusa = await richiesta('POST', B + '/sessioni/' + sess.id + '/chiudi', {}, CHIAVE);
  ok(chiusa.status === 200 && chiusa.json.catenaIntegra === true && chiusa.json.esiti.length === 4, 'chiusura: 4 esiti (solo corsisti), catena integra');
  const reso = await richiesta('GET', B + '/sessioni/' + sess.id + '/resoconto', undefined, CHIAVE);
  const firmeR = reso.json.resoconto.registro.firme;
  ok(reso.status === 200 && firmeR.filter((f) => f.ruolo === 'docente').length === 5 && firmeR.filter((f) => f.ruolo === 'corsista').length === 2, 'resoconto.registro: 5 firme docente + 2 corsiste');
  const cTardi = await richiesta('POST', B + '/docente/' + TOKEN_DOCENTE + '/firma', { momento: 'entrata' });
  ok(cTardi.status === 409 && cTardi.json.codice === 'sessione_chiusa', 'firma dopo la chiusura \u2192 409 sessione_chiusa');
  const registro = await richiesta('GET', B + '/sessioni/' + sess.id + '/registro', undefined, CHIAVE);
  ok(registro.status === 200 && registro.tipo.includes('pdf') && pdfValido(registro.buf), 'PDF registro scaricato e valido (' + registro.buf.length + ' byte)');
  ok(registro.disp.includes('registro-' + sess.id + '.pdf'), 'nome file registro-' + sess.id + '.pdf');
  await richiesta('POST', B + '/sessioni/' + creaA.json.sessione.id + '/chiudi', {}, CHIAVE);
  const registroA = await richiesta('GET', B + '/sessioni/' + creaA.json.sessione.id + '/registro', undefined, CHIAVE);
  ok(registroA.status === 200 && pdfValido(registroA.buf), 'registro del corso senza firme corsiste (solo docente) \u2192 PDF valido');
  const ver = await richiesta('GET', B + '/sessioni/' + sess.id + '/verifica', undefined, CHIAVE);
  ok(ver.json.verifica && ver.json.verifica.integra, 'catena integra dopo le firme (firma_registro in catena)');
  const att = await richiesta('GET', B + '/sessioni/' + sess.id + '/attestato/' + crea.tokens[0].id, undefined, CHIAVE);
  ok(att.status === 200 && pdfValido(att.buf), 'attestato del corsista invariato');
  const altra = await richiesta('GET', B + '/sessioni/' + sess.id + '/registro', undefined, 'v6at_' + 'x'.repeat(48));
  ok(altra.status === 401, 'registro con chiave inventata \u2192 401');

  figlio.kill();
  ricevitore.close();
  console.log('\nRisultato: ' + passed + ' ok, ' + failures + ' falliti');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('Registro errore: ' + (e && e.stack || e));
  if (errServer) console.error('Server stderr: ' + errServer.slice(-800));
  try { figlio.kill(); } catch (_) { /* già terminato */ }
  process.exit(1);
});
