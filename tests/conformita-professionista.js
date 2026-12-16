/* Test di conformita' della REVISIONE PROFESSIONALE VIA API (V6 Sign):
 *
 *   A) API professionista (chiave v6pr_): il partner avvocato riceve
 *      l'incarico via webhook HMAC (incarico.creata), scarica il documento
 *      via REST e restituisce la revisione certificata via API (campi
 *      corretti + nota: il server ricompone il PDF con la pagina di
 *      certificazione).
 *   B) Azienda con piano adeguato (es. Formanext, business/enterprise):
 *      richiede la revisione certificata via POST /api/saas/v1/revisioni
 *      senza passare dalla dashboard, riceve revisione.eseguita via webhook
 *      e scarica il PDF revisionato via API. Il piano gratuita e' bloccato.
 *
 * Webhook su http://127.0.0.1 (V6_SAS_WEBHOOK_LOOPBACK=1, solo test).
 * Avvio: node tests/conformita-professionista.js */
process.env.PORT = '4150';
process.env.APP_ACCESS_CODE = 'codice-test';
process.env.APP_TOKEN_SECRET = 'segreto-conformita-pro';
process.env.V6_SAS_WEBHOOK_LOOPBACK = '1';
process.env.APP_EMAIL_CODE_ECHO = '1';
process.env.APP_LOGIN_EMAIL = 'denis@conformita-pro.it';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const zlib = require('zlib');
const { spawn } = require('child_process');

for (const f of ['v6-saas-partner.json', 'v6-saas-envelope.json', 'v6-saas-mappa-parti.json',
  'v6-sign-impostazioni.json', 'v6-sign-impostazioni-sistema.json', 'v6-sign-modelli.json',
  'v6-sign-professionisti.json', 'v6-sign-richieste-revisione.json', 'v6-sign-servizio-revisione.json',
  'v6-sign-session-epoch.json', 'v6-sign-totp.json', 'v6-sign-audit.json']) {
  fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}
for (const f of fs.readdirSync(os.tmpdir())) {
  if (f.startsWith('v6-sign-doc-') || f.startsWith('v6-sign-modello-')) fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}

/* Ricevitore webhook: registra tutto, il test verifica firma e payload. */
const ricevuti = [];
const ricevitore = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    ricevuti.push({ path: req.url, corpo: Buffer.concat(chunks).toString('utf8'), header: req.headers['x-v6-signature'] || '' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
});

const srv = spawn(process.execPath, ['server/server.js'], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });

function req(method, percorso, body, token) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({
      host: '127.0.0.1', port: 4150, path: percorso, method,
      headers: Object.assign(
        data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
        token ? { Authorization: 'Bearer ' + token } : {}
      )
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        hdr: res.headers,
        buf: Buffer.concat(chunks),
        json: () => { try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { return {}; } }
      }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

let passati = 0;
function assert(cond, msg) {
  if (!cond) {
    console.error('FAIL: ' + msg + '\nlog:\n' + log.slice(-3000));
    srv.kill();
    ricevitore.close();
    process.exit(1);
  }
  passati++;
  console.log('ok ' + msg);
}

function aspetta(timeoutMs) {
  return new Promise((r) => setTimeout(r, timeoutMs));
}
async function aspettaWebhook(path, evento, tentativi) {
  for (let i = 0; i < (tentativi || 40); i++) {
    const trovato = ricevuti.find((w) => {
      if (path && w.path !== path) return false;
      try { return JSON.parse(w.corpo).event === evento; } catch (_) { return false; }
    });
    if (trovato) return trovato;
    await aspetta(250);
  }
  return null;
}

function verificaFirmaWebhook(secret, corpo, header) {
  const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(String(header || ''));
  if (!m) return false;
  if (Math.abs(Date.now() - Number(m[1])) > 5 * 60 * 1000) return false;
  const atteso = crypto.createHmac('sha256', secret).update(m[1] + '.' + corpo).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(atteso), Buffer.from(m[2]));
}

/* Verifica del testo dentro il PDF: gonfia i content stream e cerca il
 * testo esadecimale (pdf-lib scrive le stringhe come hex nei stream). */
function testoPdf(buf) {
  const s = [];
  const grezzo = buf.toString('latin1');
  const rx = /stream\r?\n([\s\S]*?)endstream/g;
  let m;
  while ((m = rx.exec(grezzo))) {
    try { s.push(zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1')); } catch (_) { s.push(m[1]); }
  }
  return s.join('\n');
}
const esadecimale = (t) => Buffer.from(t, 'latin1').toString('hex').toUpperCase();

(async () => {
  await new Promise((r) => ricevitore.listen(4151, '127.0.0.1', r));
  await aspetta(1200);

  /* Il modello dell'azienda: PDF reale con campi AcroForm (pdf-lib). */
  const { PDFDocument, StandardFonts } = require('../server/node_modules/pdf-lib');
  const modello = await PDFDocument.create();
  const pagina = modello.addPage([595.28, 841.89]);
  const font = await modello.embedFont(StandardFonts.Helvetica);
  pagina.drawText('Contratto di formazione Formanext', { x: 48, y: 780, size: 14, font });
  const form = modello.getForm();
  form.createTextField('Ragione sociale').addToPage(pagina, { x: 48, y: 700, width: 300, height: 24 });
  form.createTextField('Importo canone').addToPage(pagina, { x: 48, y: 660, width: 300, height: 24 });
  const modelloBytes = Buffer.from(await modello.save());
  const modelloB64 = modelloBytes.toString('base64');

  /* [A1] Login operatore e creazione del professionista partner con chiave API. */
  const loginOp = await req('POST', '/api/app/login', { method: 'code', code: 'codice-test' });
  assert(loginOp.status === 200 && loginOp.json().token, '[A1] login operatore');
  const tokOp = loginOp.json().token;

  const prof = await req('POST', '/api/app/gestione/professionisti', {
    nome: 'Studio Legale Rossi',
    ruolo: 'avvocato',
    email: 'avv@studio-rossi.it',
    categorie: ['contratti'],
    callbackUrl: 'http://127.0.0.1:4151/hook/pro'
  }, tokOp);
  assert(prof.status === 200 && prof.json().professionista && prof.json().professionista.id, '[A1] professionista avvocato creato con callbackUrl');
  assert(prof.json().professionista.keyHash === undefined && prof.json().professionista.webhookSecret === undefined,
    '[A1] la vista del professionista non espone keyHash o webhookSecret');
  const profId = prof.json().professionista.id;

  const chiave = await req('POST', '/api/app/gestione/professionisti/' + profId + '/chiave', {}, tokOp);
  assert(chiave.status === 200 && chiave.json().apiKey.startsWith('v6pr_') && chiave.json().webhookSecret.startsWith('v6wh_'),
    '[A1] chiave API professionista emessa (v6pr_ + webhook secret v6wh_)');
  const proKey = chiave.json().apiKey;
  const proSecret = chiave.json().webhookSecret;
  const listaProf = await req('GET', '/api/app/gestione/professionisti', null, tokOp);
  const profVista = listaProf.json().professionisti.find((p) => p.id === profId);
  assert(profVista && profVista.keyHash === undefined && profVista.webhookSecret === undefined && profVista.callbackUrl === 'http://127.0.0.1:4151/hook/pro',
    '[A1] il registro non mostra le chiavi, il callbackUrl resta visibile');

  /* [B1] Formanext si registra e l'operatore imposta il piano business. */
  const reg = await req('POST', '/api/saas/v1/registrazione', {
    azienda: 'Formanext Revisioni S.r.l.',
    email: 'api@formanext-rev.it',
    callbackUrl: 'http://127.0.0.1:4151/hook/azi'
  });
  assert(reg.status === 200 && reg.json().partnerId && reg.json().chiavi === 'da_attivare', '[B1] azienda registrata (chiavi da attivare)');
  const codAzRev = await req('POST', '/api/app/login/email', { email: 'api@formanext-rev.it' });
  const loginAzRev = await req('POST', '/api/app/login', { method: 'email', email: 'api@formanext-rev.it', code: codAzRev.json().code });
  assert(loginAzRev.status === 200 && loginAzRev.json().token, '[B1] login azienda registrata');
  const attivaAz = await req('POST', '/api/app/gestione/le-mie-api', { azienda: 'Formanext Revisioni S.r.l.' }, loginAzRev.json().token);
  assert(attivaAz.status === 200 && attivaAz.json().apiKey.startsWith('v6sk_') && attivaAz.json().webhookSecret.startsWith('v6wh_')
    && attivaAz.json().partnerId === reg.json().partnerId, '[B1] attivazione chiavi dalla dashboard aziendale');
  const azKey = attivaAz.json().apiKey;
  const azSecret = attivaAz.json().webhookSecret;
  const piano = await req('POST', '/api/app/gestione/partners/' + reg.json().partnerId + '/piano', { piano: 'business' }, tokOp);
  assert(piano.status === 200, '[B1] operatore imposta il piano business');

  /* [B2] Richiesta di revisione certificata via API, senza passare dalla UI. */
  const rev = await req('POST', '/api/saas/v1/revisioni', {
    name: 'Contratto formazione 2025.pdf',
    pdfBase64: modelloB64,
    tipo: 'avvocato',
    pacchetto: 'certificata',
    idempotencyKey: 'rev-001'
  }, azKey);
  assert(rev.status === 200 && rev.json().richiesta && /^[a-f0-9]{6,32}$/.test(rev.json().richiesta.id),
    '[B2] POST /api/saas/v1/revisioni -> richiesta creata via API');
  assert(rev.json().richiesta.pacchetto === 'certificata' && rev.json().richiesta.prezzo === 120 && rev.json().richiesta.stato === 'in_attesa',
    '[B2] pacchetto certificata col prezzo del listino avvocato (120) e stato in_attesa');
  assert(rev.json().professionista && rev.json().professionista.ruolo === 'avvocato', '[B2] smistamento al primo avvocato attivo');
  const revId = rev.json().richiesta.id;

  /* [B3] Idempotenza della richiesta: stessa chiave -> stessa richiesta. */
  const revDuplicata = await req('POST', '/api/saas/v1/revisioni', {
    name: 'Contratto formazione 2025.pdf', pdfBase64: modelloB64,
    tipo: 'avvocato', pacchetto: 'certificata', idempotencyKey: 'rev-001'
  }, azKey);
  assert(revDuplicata.status === 200 && revDuplicata.json().idempotente === true && revDuplicata.json().richiesta.id === revId,
    '[B3] stessa idempotencyKey -> stessa richiesta (nessun doppio incarico pagato)');

  /* [A2] L'avvocato riceve l'incarico via webhook firmato HMAC. */
  const hookIncarico = await aspettaWebhook('/hook/pro', 'incarico.creata');
  assert(!!hookIncarico, '[A2] webhook incarico.creata ricevuto dal professionista');
  assert(verificaFirmaWebhook(proSecret, hookIncarico.corpo, hookIncarico.header),
    '[A2] firma X-V6-Signatura valida col webhook secret del professionista');
  const payloadIncarico = JSON.parse(hookIncarico.corpo);
  assert(payloadIncarico.revisioneId === revId && payloadIncarico.nome === 'Contratto formazione 2025.pdf'
    && payloadIncarico.pacchetto === 'certificata' && payloadIncarico.azienda === 'api@formanext-rev.it',
    '[A2] payload incarico: revisioneId, modello, pacchetto e azienda');

  /* [A3] Il professionista lavora via API: elenco, PDF, revisione certificata. */
  const proLista = await req('GET', '/api/pro/v1/revisioni', null, proKey);
  assert(proLista.status === 200 && proLista.json().revisioni.length === 1
    && proLista.json().revisioni[0].id === revId && proLista.json().revisioni[0].stato === 'in_attesa',
    '[A3] GET /api/pro/v1/revisioni -> il suo incarico in attesa');
  const proPdf = await req('GET', '/api/pro/v1/revisioni/' + revId + '/pdf', null, proKey);
  assert(proPdf.status === 200 && Buffer.compare(proPdf.buf, modelloBytes) === 0,
    '[A3] GET /pdf -> i byte esatti del documento da revisionare');
  const proCert = await req('POST', '/api/pro/v1/revisioni/' + revId + '/certificata', {
    note: 'Clausola 4 sostituita secondo il modello AGLI.',
    campi: { 'Ragione sociale': 'Formanext S.p.A.', 'Importo canone': '1.200,00 EUR' }
  }, proKey);
  assert(proCert.status === 200 && proCert.json().certificata === true && proCert.json().stato === 'approvato',
    '[A3] POST /certificata -> revisione certificata eseguita via API');
  const ricomposto = Buffer.from(proCert.json().pdfBase64, 'base64');
  assert(ricomposto.slice(0, 5).toString() === '%PDF-' && ricomposto.length > modelloBytes.length,
    '[A3] il PDF ricomposto contiene la pagina di certificazione');
  const testoRicomposto = testoPdf(ricomposto);
  assert(testoRicomposto.includes(esadecimale('Certificazione di revisione'))
    && testoRicomposto.includes(esadecimale('Studio Legale Rossi')) && testoRicomposto.includes(esadecimale('revisione certificata')),
    '[A3] pagina di certificazione con nome del professionista ed esito');

  /* [B4] L'azienda riceve revisione.eseguita via webhook con il PDF in base64. */
  const hookEseguita = await aspettaWebhook('/hook/azi', 'revisione.eseguita');
  assert(!!hookEseguita, '[B4] webhook revisione.eseguita ricevuto dall\'azienda');
  assert(verificaFirmaWebhook(azSecret, hookEseguita.corpo, hookEseguita.header),
    '[B4] firma webhook valida col secret dell\'azienda');
  const payloadEseguita = JSON.parse(hookEseguita.corpo);
  assert(payloadEseguita.revisioneId === revId && payloadEseguita.esito === 'approvato' && payloadEseguita.certificata === true
    && payloadEseguita.professionista && payloadEseguita.professionista.ruolo === 'avvocato',
    '[B4] payload: revisioneId, esito approvato, certificata true, professionista');
  assert(typeof payloadEseguita.pdfBase64 === 'string' && Buffer.from(payloadEseguita.pdfBase64, 'base64').slice(0, 5).toString() === '%PDF-',
    '[B4] il PDF revisionato arriva nel webhook in base64');

  /* [B5] L'azienda scarica lo stato e il PDF revisionato via API. */
  const dettaglio = await req('GET', '/api/saas/v1/revisioni/' + revId, null, azKey);
  assert(dettaglio.status === 200 && dettaglio.json().richiesta.stato === 'eseguita' && dettaglio.json().richiesta.esito === 'approvato',
    '[B5] GET /revisioni/:id -> stato eseguita con esito');
  assert(dettaglio.json().richiesta.revisione && dettaglio.json().richiesta.revisione.esito === 'approvato',
    '[B5] il parere del professionista scorre nel dettaglio');
  const pdfAzienda = Buffer.from(dettaglio.json().richiesta.pdfBase64, 'base64');
  assert(Buffer.compare(pdfAzienda, ricomposto) === 0, '[B5] il PDF scaricato via API e\' quello ricomposto');
  const listaAz = await req('GET', '/api/saas/v1/revisioni', null, azKey);
  assert(listaAz.status === 200 && listaAz.json().revisioni.length === 1 && listaAz.json().revisioni[0].stato === 'eseguita',
    '[B5] GET /revisioni -> la lista della azienda');

  /* [A4] Dopo l'esecuzione l'incarico non e' piu' raggiungibile via API. */
  const proListaDopo = await req('GET', '/api/pro/v1/revisioni', null, proKey);
  assert(proListaDopo.status === 200 && proListaDopo.json().revisioni.length === 0,
    '[A4] l\'incarico eseguito esce dall\'elenco in attesa (resta con ?tutte=1)');
  const proListaTutte = await req('GET', '/api/pro/v1/revisioni?tutte=1', null, proKey);
  assert(proListaTutte.json().revisioni.length === 1 && proListaTutte.json().revisioni[0].stato === 'eseguita',
    '[A4] ?tutte=1 mostra lo storico con stato eseguita');
  const pdfDopo = await req('GET', '/api/pro/v1/revisioni/' + revId + '/pdf', null, proKey);
  assert(pdfDopo.status === 410, '[A4] PDF di un incarico eseguito -> 410');
  const certDoppio = await req('POST', '/api/pro/v1/revisioni/' + revId + '/certificata', { note: 'x' }, proKey);
  assert(certDoppio.status === 410, '[A4] seconda certificata sullo stesso incarico -> 410');

  /* [C1] Gate del piano: la gratuita non puo' richiedere la revisione. */
  const regGratis = await req('POST', '/api/saas/v1/registrazione', {
    azienda: 'Piccola Imposta S.n.c.', email: 'gratis@piccola.it'
  });
  assert(regGratis.status === 200, '[C1] seconda azienda registrata (piano gratuita di default)');
  const codGratis = await req('POST', '/api/app/login/email', { email: 'gratis@piccola.it' });
  const loginGratis = await req('POST', '/api/app/login', { method: 'email', email: 'gratis@piccola.it', code: codGratis.json().code });
  assert(loginGratis.status === 200, '[C1] login seconda azienda');
  const attivaGratis = await req('POST', '/api/app/gestione/le-mie-api', { azienda: 'Piccola Imposta S.n.c.' }, loginGratis.json().token);
  assert(attivaGratis.status === 200 && attivaGratis.json().apiKey, '[C1] attivazione chiavi seconda azienda');
  const revGratis = await req('POST', '/api/saas/v1/revisioni', {
    pdfBase64: modelloB64, tipo: 'commercialista', pacchetto: 'giudizio'
  }, attivaGratis.json().apiKey);
  assert(revGratis.status === 403 && /business o enterprise/.test(revGratis.json().error || ''),
    '[C1] piano gratuita -> 403 con messaggio che indica i piani adeguati');

  /* [C2] Auth: chiave mancante, sbagliata, di un'altra azienda. */
  const noKey = await req('GET', '/api/pro/v1/revisioni');
  assert(noKey.status === 401, '[C2] API professionista senza chiave -> 401');
  const keySbagliata = await req('GET', '/api/pro/v1/revisioni', null, 'v6pr_sbagliata');
  assert(keySbagliata.status === 401, '[C2] chiave professionista sbagliata -> 401');
  const chiaveSaaS = await req('GET', '/api/pro/v1/revisioni', null, azKey);
  assert(chiaveSaaS.status === 401, '[C2] una chiave azienda (v6sk_) non apre le API professionista');
  const revAltrui = await req('GET', '/api/saas/v1/revisioni/' + revId, null, regGratis.json().apiKey);
  assert(revAltrui.status === 404, '[C2] la revisione di un\'altra azienda -> 404');

  /* [C3] Pacchetto giudizio: la certificata e' rifiutata, il parere passa. */
  const revGiud = await req('POST', '/api/saas/v1/revisioni', {
    name: 'Bilancio 2025.pdf', pdfBase64: modelloB64, tipo: 'avvocato', pacchetto: 'giudizio', idempotencyKey: 'rev-002'
  }, azKey);
  assert(revGiud.status === 200 && revGiud.json().richiesta.prezzo === 35, '[C3] richiesta giudizio col prezzo avvocato (35)');
  const giudId = revGiud.json().richiesta.id;
  const certSuGiudizio = await req('POST', '/api/pro/v1/revisioni/' + giudId + '/certificata', { note: 'tentativo' }, proKey);
  assert(certSuGiudizio.status === 403, '[C3] revisione certificata su pacchetto giudizio -> 403');
  const parere = await req('POST', '/api/pro/v1/revisioni/' + giudId + '/parere', { esito: 'approvato', note: 'Conforme' }, proKey);
  assert(parere.status === 200 && parere.json().stato === 'approvato', '[C3] parere su pacchetto giudizio via API');
  const parereVuoto = await req('POST', '/api/pro/v1/revisioni/' + giudId + '/parere', {}, proKey);
  assert(parereVuoto.status === 410, '[C3] secondo parere sullo stesso incarico -> 410');

  /* [C4] Richiesta sconosciuta e validazioni del body. */
  const revInesistente = await req('GET', '/api/pro/v1/revisioni/ffffffff/pdf', null, proKey);
  assert(revInesistente.status === 404, '[C4] incarico sconosciuto -> 404');
  const revSenzaTipo = await req('POST', '/api/saas/v1/revisioni', { pdfBase64: modelloB64 }, azKey);
  assert(revSenzaTipo.status === 400, '[C4] tipo professionista mancante -> 400');
  const revPdfSbagliato = await req('POST', '/api/saas/v1/revisioni', { pdfBase64: '###', tipo: 'avvocato' }, azKey);
  assert(revPdfSbagliato.status === 400, '[C4] pdfBase64 non valido -> 400');
  const revTarga = await req('POST', '/api/saas/v1/revisioni', { pdfBase64: modelloB64, tipo: 'notaio' }, azKey);
  assert(revTarga.status === 400, '[C4] ruolo professionista inesistente -> 400');

  console.log('\nCONFORMITA PROFESSIONISTA OK: ' + passati + ' verifiche superate');
  srv.kill();
  ricevitore.close();
  process.exit(0);
})().catch((e) => {
  console.error('ERRORE: ' + e.message + '\nlog:\n' + log.slice(-3000));
  srv.kill();
  ricevitore.close();
  process.exit(1);
});
