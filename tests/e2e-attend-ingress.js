/*
 * E2E V6 Attend — ingresso dati dalle piattaforme (Fase 3).
 *
 * Profilo API (Formanext): creazione con Idempotency-Key (replay identico,
 * corpo diverso → 409, chiave di altra piattaforma → 409).
 * Profilo ente (Umana, Meet/Zoom): import ICS con fusi (CEST/CET) e scarti,
 * riconciliazione presenze video CSV con report coerenza + voce 'importazione'
 * nella catena verificabile.
 *
 * Avvio: node tests/e2e-attend-ingress.js
 */
const PORT = 4165;
const HOOK_PORT = 4166;
process.env.PORT = String(PORT);
process.env.V6_ATTEND_WEBHOOK_LOOPBACK = '1';
process.env.V6_ATTEND_ORIGIN = 'http://127.0.0.1:' + PORT;
process.env.V6_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v6attend-ing-'));
process.env.V6_ATTEND_PARTNERS = [
  'formanext:v6at_' + 'f'.repeat(48) + ':v6wh_' + 'f'.repeat(32),
  'umana:v6at_' + 'u'.repeat(48) + ':v6wh_' + 'u'.repeat(32)
].join(',');
process.env.APP_TOKEN_SECRET = 'segreto-e2e-ingress';

const http = require('http');
const crypto = require('crypto');
const srv = require('../server/server-attend.js');

let passed = 0, failures = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  \u2713 ' + msg); }
  else { failures++; console.error('  \u2717 ' + msg); }
}

const KEY_FORMANEXT = 'v6at_' + 'f'.repeat(48);
const KEY_UMANA = 'v6at_' + 'u'.repeat(48);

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
        risolvi({ status: res.statusCode, json: JSON.parse(buf.toString('utf8') || '{}') });
      });
    });
    req.on('error', rifiuta);
    if (dati) req.end(dati); else req.end();
  });
}

function icsCon(offsetGiorni) {
  const base = new Date(Date.now() + offsetGiorni * 86400000);
  const pad = (n) => String(n).padStart(2, '0');
  const locale = base.getFullYear() + pad(base.getMonth() + 1) + pad(base.getDate()) + 'T' + pad(base.getHours()) + pad(base.getMinutes()) + '00';
  const fine = new Date(base.getTime() + 4 * 3600000);
  const localeFine = fine.getFullYear() + pad(fine.getMonth() + 1) + pad(fine.getDate()) + 'T' + pad(fine.getHours()) + pad(fine.getMinutes()) + '00';
  return [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:corso-sicurezza-' + offsetGiorni + '@umana',
    'SUMMARY:Sicurezza sul lavoro — modulo base',
    'DTSTART;TZID=Europe/Rome:' + locale,
    'DTEND;TZID=Europe/Rome:' + localeFine,
    'ATTENDEE;CN=Antonio Esposito:mailto:antonio@corsista.it',
    'ATTENDEE;CN=Franca Lupo:mailto:franca@corsista.it',
    'ORGANIZER;CN=Umana Formazione:mailto:corsi@umana.it',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:passato@umana',
    'SUMMARY:Corso gia\u2019 tenuto',
    'DTSTART:20200101T080000Z',
    'DTEND:20200101T120000Z',
    'ATTENDEE:mailto:vecchio@corsista.it',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:giornata@umana',
    'SUMMARY:Giornata intera senza orario',
    'DTSTART;VALUE=DATE:20270101',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');
}

const CSV_PRESENZE = [
  'Nome (nome originale),Email utente,Durata (minuti)',
  'Antonio Esposito,antonio@corsista.it,225',
  'Franca (telefono),,40',
  'Sconosciuto,estraneo@fuori.it,240'
].join('\n');

(async () => {
  await new Promise((r) => srv.server.listen(PORT, r));
  const B = '/api/v1/attend';

  console.log('\n[1] profilo API: idempotenza della creazione');
  const corpo = { corso: 'Corso Formanext', inizioAt: Date.now() + 60000, fineAt: Date.now() + 300000, tolleranzaMin: 1, corsisti: [{ nome: 'Mario Rossi', email: 'mario@formanext.it' }] };
  const crea1 = await richiesta('POST', B + '/sessioni', corpo, KEY_FORMANEXT, false, { 'Idempotency-Key': 'ordine-42' });
  ok(crea1.status === 201 && crea1.json.tokens.length === 1, 'sessione creata (201) con token');
  const crea2 = await richiesta('POST', B + '/sessioni', corpo, KEY_FORMANEXT, false, { 'Idempotency-Key': 'ordine-42' });
  ok(crea2.status === 200 && crea2.json.sessione.id === crea1.json.sessione.id, 'replay stessa chiave → stessa sessione (200), token identici');
  ok(crea2.json.tokens[0].token === crea1.json.tokens[0].token, 'token corsista identico al replay (mai rigenerato)');
  const crea3 = await richiesta('POST', B + '/sessioni', Object.assign({}, corpo, { corso: 'Corso diverso' }), KEY_FORMANEXT, false, { 'Idempotency-Key': 'ordine-42' });
  ok(crea3.status === 409 && crea3.json.codice === 'chiave_idempotenza_riusata', 'stessa chiave, corpo diverso → 409');
  const crea4 = await richiesta('POST', B + '/sessioni', corpo, KEY_UMANA, false, { 'Idempotency-Key': 'ordine-42' });
  ok(crea4.status === 409, 'stessa chiave da altra piattaforma → 409');
  const crea5 = await richiesta('POST', B + '/sessioni', corpo, KEY_FORMANEXT);
  ok(crea5.status === 201 && crea5.json.sessione.id !== crea1.json.sessione.id, 'senza chiave → nuova sessione (comportamento legacy invariato)');

  console.log('\n[2] profilo ente: import ICS (Meet/Zoom)');
  const ics = icsCon(2);
  const importa = await richiesta('POST', B + '/import/ics', { ics, verificaIdentita: true, tolleranzaMin: 5 }, KEY_UMANA);
  ok(importa.status === 201 && importa.json.create.length === 1, 'ICS → 1 sessione creata (eventi passati/senza orario scartati)');
  ok(importa.json.scarti.length === 2, '2 scarti con motivo (' + importa.json.scarti.map((s) => s.motivo.slice(0, 30)).join(' | ') + ')');
  const sess = importa.json.create[0].sessione;
  const inizioIso = new Date(sess.inizioAt).toISOString();
  const dt = new Date(sess.inizioAt);
  const offsetOk = Math.abs(dt.getTime() - Date.now() - 2 * 86400000) < 86400000;
  ok(offsetOk, 'orario futuro a ~2 giorni interpretato col fuso locale (' + inizioIso + ')');
  ok(sess.corsisti.length === 2 && !sess.corsisti.some((c) => c.email === 'corsi@umana.it'), 'organizer = docente (fuori dai corsisti), corsisti = 2 ATTENDEE (CN → nome)');
  ok(sess.docente && sess.docente.email === 'corsi@umana.it' && sess.docente.nome === 'Umana Formazione', 'docente riconosciuto dall’ORGANIZER (CN → nome)');
  ok(sess.verificaIdentita === true, 'verificaIdentita propagata dall\u2019import');
  ok(!JSON.stringify(importa.json).includes('tokenHash'), 'nessun tokenHash in risposta');
  const tokensUmana = importa.json.create[0].tokens;

  const importaBis = await richiesta('POST', B + '/import/ics', { ics: icsCon(2) }, KEY_FORMANEXT);
  ok(importaBis.status === 201, 'stesso ICS da altra piattaforma → sue sessioni (isolamento)');

  console.log('\n[3] riconciliazione presenze video');
  const statoCorsista = await richiesta('GET', B + '/corsista/' + tokensUmana[0].token);
  ok(statoCorsista.json.ok && statoCorsista.json.identita.richiesta === true, 'corsista importato da ICS vede la verifica identita richiesta');
  const rec1 = await richiesta('POST', B + '/sessioni/' + sess.id + '/presenze-video?sogliaVideoPercentuale=70', CSV_PRESENZE, KEY_FORMANEXT, true);
  ok(rec1.status === 404, 'presenze video su sessione di altra piattaforma → 404');
  const rec = await richiesta('POST', B + '/sessioni/' + sess.id + '/presenze-video?sogliaVideoPercentuale=70', CSV_PRESENZE, KEY_UMANA, true);
  ok(rec.status === 200 && rec.json.ok, 'report riconciliazione prodotto');
  const antonio = rec.json.righe.find((r) => r.email === 'antonio@corsista.it');
  ok(antonio && antonio.videoMinuti === 225 && antonio.videoPercentuale >= 70, 'video Antonio: 225 minuti (' + antonio.videoPercentuale + '%)');
  ok(rec.json.righe.some((r) => r.coerenza === 'corso_in_corso'), 'coerenza corso_in_corso per sessione aperta');
  ok(rec.json.riepilogo.videoSenzaCorsista === 1, 'presenza video fuori roster segnalata (estraneo@fuori.it)');
  ok(rec.json.nonAbbinate.length === 1, 'riga senza email (telefono) in nonAbbinate');

  console.log('\n[4] tracciamento in catena');
  const verifica = await richiesta('GET', B + '/sessioni/' + sess.id + '/verifica', undefined, KEY_UMANA);
  ok(verifica.json.ok && verifica.json.verifica.integra, 'catena integra dopo l\u2019import');
  const dettaglio = await richiesta('GET', B + '/sessioni/' + sess.id, undefined, KEY_UMANA);
  ok(dettaglio.json.ok && dettaglio.json.sessione.catenaLunghezza >= 2, 'voce importazione in catena (lunghezza ' + dettaglio.json.sessione.catenaLunghezza + ')');

  srv.server.close();
  console.log('\nRisultato: ' + passed + ' ok, ' + failures + ' falliti');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('E2E ingress errore: ' + (e && e.stack || e));
  process.exit(1);
});
