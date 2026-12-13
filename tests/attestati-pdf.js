/*
 * Verifica della filiera completa degli ATTESTATI PDF di V6 Attend:
 * ogni corsista di OGNI sessione chiusa deve ricevere il proprio attestato,
 * un PDF valido e personale.
 *
 * Setup realistico (come lo scenario Umana + Formanext): due aziende
 * registrate da sole, piano business dal gestore, 3 sessioni Umana da ICS
 * (15 corsisti ciascuno, organizer = docente) e 10 sessioni Formanext via API
 * (10-14 corsisti). TUTTE le 13 sessioni vengono chiuse, poi:
 *
 *   - ogni attestato di ogni corsista viene scaricato: 200, application/pdf,
 *     intestazione %PDF, trailer %%EOF, nome file con sessione e corsista
 *   - il numero totale deve essere ESATTAMENTE 165 (3*15 + 120)
 *   - il doppio scarico dello stesso attestato produce byte identici
 *   - i PDF non sono tutti uguali (dimensioni diverse per esiti diversi)
 *   - negativi: attestato con la chiave valida dell'altra azienda -> 404
 *     sessione_non_trovata (isolamento senza rivelare l'esistenza),
 *     chiave inventata -> 401, corsista inesistente -> 404,
 *     sessione ancora aperta -> 409
 *
 * Avvio: node tests/attestati-pdf.js
 */
const PORT = 4189;
const HOOK_PORT = 4190;
const B = '/api/v1/attend';
process.env.PORT = String(PORT);
process.env.V6_ATTEND_WEBHOOK_LOOPBACK = '1';
process.env.V6_ATTEND_ORIGIN = 'http://127.0.0.1:' + PORT;
process.env.V6_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v6attend-attestati-'));
process.env.V6_ATTEND_ADMIN_KEY = 'admin-attestati';
process.env.APP_TOKEN_SECRET = 'segreto-attestati';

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
        try { json = JSON.parse(testo); } catch (_) {}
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
      richiesta('GET', '/attend-registrazione').then((r) => (r.status === 200 ? risolvi(true) : (n-- > 0 ? setTimeout(tenta, 250) : rifiuta(new Error('server non pronto'))))).catch(() => { if (n-- > 0) setTimeout(tenta, 250); else rifiuta(new Error('server non pronto')); });
    };
    tenta();
  });
}

const NOMI = ['Antonio Esposito', 'Franca Lupo', 'Mario Rossi', 'Luisa Bianchi', 'Carlo Verdi', 'Sara Neri', 'Paolo Gialli', 'Serena Bruni', 'Marco Fabbri', 'Elena Moretti', 'Luca Gallo', 'Chiara Masi', 'Davide Fontana', 'Giulia Riva', 'Alberto Sanna'];
const emailsUmana = NOMI.map((n) => n.toLowerCase().replace(' ', '.') + '@umana-corsi.it');

function icsUmana() {
  const eventiUmana = [
    { uid: 'meet-sicurezza-base@umana', titolo: 'Sicurezza sul lavoro (Meet)', giorno: 1 },
    { uid: 'zoom-soccorso@umana', titolo: 'Primo soccorso (Zoom)', giorno: 2 },
    { uid: 'zoom-elettrico@umana', titolo: 'Rischio elettrico (Zoom)', giorno: 3 }
  ];
  const righe = ['BEGIN:VCALENDAR'];
  for (const ev of eventiUmana) {
    const inizio = new Date(Date.now() + ev.giorno * 86400000);
    const fine = new Date(inizio.getTime() + 4 * 3600000);
    const z = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    righe.push('BEGIN:VEVENT', 'UID:' + ev.uid, 'SUMMARY:' + ev.titolo, 'DTSTART:' + z(inizio), 'DTEND:' + z(fine));
    for (const n of NOMI) righe.push('ATTENDEE;CN=' + n + ':mailto:' + n.toLowerCase().replace(' ', '.') + '@umana-corsi.it');
    righe.push('ORGANIZER;CN=Umana Formazione:mailto:corsi@umana.it', 'END:VEVENT');
  }
  righe.push('END:VCALENDAR');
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
  const t0 = Date.now();
  await new Promise((r) => ricevitore.listen(HOOK_PORT, r));
  ok(await attendiServer(), 'server Attend avviato su porta ' + PORT);

  console.log('\n[1] setup: due aziende, piano business, 13 sessioni');
  const umana = await richiesta('POST', B + '/registrazione', { azienda: 'Umana Formazione', email: 'formazione@umana.it' });
  const formanext = await richiesta('POST', B + '/registrazione', { azienda: 'Formanext SpA', email: 'api@formanext.it' });
  const CHIAVE_U = umana.json.apiKey, CHIAVE_F = formanext.json.apiKey;
  await richiesta('POST', B + '/admin/partner/' + umana.json.partnerId + '/piano', { piano: 'business' }, 'admin-attestati');
  await richiesta('POST', B + '/admin/partner/' + formanext.json.partnerId + '/piano', { piano: 'business' }, 'admin-attestati');

  const importa = await richiesta('POST', B + '/import/ics', { ics: icsUmana(), tolleranzaMin: 5, webhookUrl: 'http://127.0.0.1:' + HOOK_PORT + '/h' }, CHIAVE_U);
  ok(importa.status === 201 && importa.json.create.length === 3, 'Umana: 3 sessioni da ICS');
  const sessioniUmana = importa.json.create.map((c) => c.sessione);

  const sessioniF = [];
  let apertaF = null;
  for (let i = 0; i < 11; i++) {
    const r = await richiesta('POST', B + '/sessioni', {
      corso: 'Onboarding \u2014 modulo ' + (i + 1),
      inizioAt: Date.now() + 86400000 + i * 3600000,
      fineAt: Date.now() + 86400000 + i * 3600000 + 3 * 3600000,
      tolleranzaMin: 5,
      webhookUrl: 'http://127.0.0.1:' + HOOK_PORT + '/h',
      corsisti: Array.from({ length: 10 + (i % 5) }, (_, k) => ({ nome: 'Alunno ' + k, email: 'alunno' + k + '.c' + i + '@formanext.it' }))
    }, CHIAVE_F);
    if (r.status === 201) sessioniF.push(r.json.sessione);
    if (i === 10) apertaF = r.json.sessione;
  }
  ok(sessioniF.length === 11, 'Formanext: 11 sessioni via API (10 da chiudere + 1 lasciata aperta)');

  console.log('\n[2] chiusura di tutte le sessioni da certificare');
  const attesiTotale = 3 * 15 + sessioniF.slice(0, 10).reduce((s, x) => s + x.corsisti.length, 0);
  const attesti = [];
  let erroriChiusura = 0;
  for (const s of sessioniUmana) {
    const c = await richiesta('POST', B + '/sessioni/' + s.id + '/chiudi', {}, CHIAVE_U);
    if (c.status !== 200) { erroriChiusura++; continue; }
    for (const e of c.json.esiti) attesti.push({ chiave: CHIAVE_U, sessione: s, corsistaId: e.corsistaId, esito: e.esito, azienda: 'umana' });
  }
  for (const s of sessioniF.slice(0, 10)) {
    const c = await richiesta('POST', B + '/sessioni/' + s.id + '/chiudi', {}, CHIAVE_F);
    if (c.status !== 200) { erroriChiusura++; continue; }
    for (const e of c.json.esiti) attesti.push({ chiave: CHIAVE_F, sessione: s, corsistaId: e.corsistaId, esito: e.esito, azienda: 'formanext' });
  }
  ok(erroriChiusura === 0, '13 sessioni chiuse senza errori');
  ok(attesti.length === attesiTotale, 'attestati attesi: ' + attesti.length + ' (3\u00d715 Umana + 120 Formanext)');

  console.log('\n[3] scarico di TUTTI gli attestati');
  let scaricatiOk = 0;
  let erroriScarico = 0;
  const dimensioni = [];
  let esempioByte = null, esempioChiave = null;
  const tScarico = Date.now();
  for (const a of attesti) {
    const r = await richiesta('GET', B + '/sessioni/' + a.sessione.id + '/attestato/' + a.corsistaId, undefined, a.chiave);
    const buono = r.status === 200 && /pdf/.test(r.tipo) && pdfValido(r.buf) &&
      r.disp.includes('attestato-' + a.sessione.id + '-' + a.corsistaId + '.pdf');
    if (buono) {
      scaricatiOk++;
      dimensioni.push(r.buf.length);
      if (a.azienda === 'umana' && !esempioByte) { esempioByte = r.buf; esempioChiave = a; }
    } else {
      erroriScarico++;
      if (erroriScarico <= 3) console.error('    scarico fallito: sess=' + a.sessione.id + ' corsista=' + a.corsistaId + ' status=' + r.status);
    }
  }
  ok(erroriScarico === 0, 'scarichi falliti: ' + erroriScarico);
  ok(scaricatiOk === attesti.length, 'attestati PDF scaricati e validi: ' + scaricatiOk + '/' + attesti.length + ' in ' + ((Date.now() - tScarico) / 1000).toFixed(1) + 's');
  const diverse = new Set(dimensioni).size;
  ok(diverse > 10, 'i PDF non sono identici tra loro (' + diverse + ' dimensioni distinte su ' + attesti.length + ')');

  console.log('\n[4] determinismo: lo stesso attestato ritorna byte identici');
  const diNuovo = await richiesta('GET', B + '/sessioni/' + esempioChiave.sessione.id + '/attestato/' + esempioChiave.corsistaId, undefined, esempioChiave.chiave);
  ok(diNuovo.status === 200 && diNuovo.buf.equals(esempioByte), 'doppio scarico \u2192 byte identici (' + esempioByte.length + ' byte)');

  console.log('\n[5] negativi: chiavi sbagliate, corsista inesistente, sessione aperta');
  const altraAzienda = await richiesta('GET', B + '/sessioni/' + esempioChiave.sessione.id + '/attestato/' + esempioChiave.corsistaId, undefined, CHIAVE_F);
  ok(altraAzienda.status === 404 && altraAzienda.json.codice === 'sessione_non_trovata', 'attestato di Umana richiesto da Formanext (chiave valida, altro proprietario) \u2192 404 sessione_non_trovata');
  const chiaveFalsa = await richiesta('GET', B + '/sessioni/' + esempioChiave.sessione.id + '/attestato/' + esempioChiave.corsistaId, undefined, 'v6at_' + 'x'.repeat(48));
  ok(chiaveFalsa.status === 401, 'attestato richiesto con chiave inventata \u2192 401');
  const inesistente = await richiesta('GET', B + '/sessioni/' + esempioChiave.sessione.id + '/attestato/inesistente123', undefined, esempioChiave.chiave);
  ok(inesistente.status === 404, 'corsista inesistente \u2192 404');
  const aperta = await richiesta('GET', B + '/sessioni/' + apertaF.id + '/attestato/qualsiasi', undefined, CHIAVE_F);
  ok(aperta.status === 409 && aperta.json.codice === 'sessione_non_chiusa', 'attestato di sessione ancora aperta \u2192 409 sessione_non_chiusa');

  figlio.kill();
  ricevitore.close();
  console.log('\nRisultato: ' + passed + ' ok, ' + failures + ' falliti');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('Attestati errore: ' + (e && e.stack || e));
  try { figlio.kill(); } catch (_) {}
  process.exit(1);
});
