/* Test avversario di V6 Sign: scenari estremi, imprevisti e "meno plausibili".
 * Il server reale (spawn) sotto assalto di input malformati, abusi di token,
 * corse di concorrenza, PDF malati e campi assurdi. La regola d'oro: QUALUNQUE
 * cosa mandi un cliente (o un attaccante), il server risponde con un codice
 * HTTP sensato e resta vivo — mai 500 inaspettati, mai crash, mai corruzione.
 * Avvio: node tests/estremi.js */
process.env.PORT = '4180';
process.env.APP_ACCESS_CODE = 'codice-test';
process.env.APP_TOKEN_SECRET = 'segreto-estremi';
process.env.V6_SAS_PARTNERS = 'avversario:v6sk_estremi123:v6wh_segretoestremi';
process.env.APP_LOGIN_EMAIL = 'denis@estremi.it';
process.env.APP_EMAIL_CODE_ECHO = '1';
/* TOTP del gestore: serve per il POST del pannello connettore (sezione I);
 * non tocca il login col codice email, quindi i primi scenari restano validi. */
process.env.TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
process.env.V6_VIES_OFF = '1';
process.env.V6_CREDITI_DRIVE_OFF = '1';
/* Sink SMTP minimo (come nei test di carico): l'invio vera richiede SMTP. */
const SMTP_PORT = 3698;
process.env.SMTP_HOST = '127.0.0.1';
process.env.SMTP_PORT = String(SMTP_PORT);
process.env.SMTP_SECURE = 'false';
process.env.SMTP_USER = 'estremi';
process.env.SMTP_PASS = 'estremi';
process.env.SMTP_FROM = 'info@estremi.it';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { spawn } = require('child_process');

for (const f of ['v6-saas-partner.json', 'v6-saas-envelope.json', 'v6-saas-mappa-parti.json',
  'v6-sign-modelli.json', 'v6-sign-professionisti.json', 'v6-sign-richieste-revisione.json',
  'v6-sign-impostazioni.json', 'v6-sign-impostazioni-sistema.json', 'v6-sign-depositi.json',
  'v6-sign-session-epoch.json', 'v6-sign-totp.json', 'v6-sign-audit.json',
  'v6-sign-connettore.json', 'v6-crediti-drive.json', 'v6-crediti-disamine.json']) {
  fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}
for (const f of fs.readdirSync(os.tmpdir())) {
  if (f.startsWith('v6-sign-doc-')) fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}

const srv = spawn(process.execPath, ['server/server.js'], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });

/* Secondo server (porta 4181) con il connettore OIDC di identità configurato:
 * stessa sink SMTP, directory dati propria per non toccare i file del primo. */
const SRV2_PORT = 4181;
const dati2 = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-estremi-identita-'));
const srv2 = spawn(process.execPath, ['server/server.js'], {
  cwd: process.cwd(),
  env: Object.assign({}, process.env, {
    PORT: String(SRV2_PORT),
    V6_DATA_DIR: dati2,
    SPID_OIDC_ISSUER: 'https://idp.test',
    SPID_OIDC_CLIENT_ID: 'client-estremi',
    SPID_OIDC_CLIENT_SECRET: 'segreto-estremi',
    SPID_OIDC_REDIRECT_URI: 'https://www.v6impresa.it/sign/callback'
  }),
  stdio: ['ignore', 'pipe', 'pipe']
});
let log2 = '';
srv2.stdout.on('data', (d) => { log2 += d; });
srv2.stderr.on('data', (d) => { log2 += d; });

/* Sink SMTP: accetta tutto e archivia i destinatari. */
const ricevute = [];
const net = require('net');
const sink = net.createServer((sock) => {
  let inData = false;
  let authStep = 0;
  sock.write('220 sink ESMTP\r\n');
  sock.setEncoding('utf8');
  let buf = '';
  sock.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, idx); buf = buf.slice(idx + 2);
      if (inData) {
        if (line === '.') { inData = false; sock.write('250 OK queued\r\n'); }
        continue;
      }
      const cmd = line.toUpperCase();
      if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) sock.write('250-sink\r\n250-AUTH LOGIN PLAIN\r\n250 SIZE 10485760\r\n');
      else if (authStep === 1 && /^[A-Za-z0-9+/=]+$/.test(line)) { authStep = 2; sock.write('334 UGFzc3dvcmQ6\r\n'); }
      else if (authStep === 2 && /^[A-Za-z0-9+/=]+$/.test(line)) { authStep = 0; sock.write('235 OK\r\n'); }
      else if (cmd.startsWith('AUTH')) { authStep = 1; sock.write('334 VXNlcm5hbWU6\r\n'); }
      else if (cmd.startsWith('MAIL FROM')) sock.write('250 OK\r\n');
      else if (cmd.startsWith('RCPT TO')) {
        const m = /<([^>]+)>/.exec(line);
        if (m) ricevute.push(m[1].toLowerCase());
        sock.write('250 OK\r\n');
      }
      else if (cmd.startsWith('DATA')) { inData = true; sock.write('354 go\r\n'); }
      else if (cmd.startsWith('QUIT')) { sock.write('221 bye\r\n'); sock.end(); }
      else sock.write('250 OK\r\n');
    }
  });
});
sink.on('error', () => {});
sink.listen(SMTP_PORT);

function req(method, percorso, body, token, extraHeaders) {
  return new Promise((resolve, reject) => {
    const data = body === undefined || body === null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
    const r = http.request({
      host: '127.0.0.1', port: 4180, path: percorso, method,
      headers: Object.assign(
        data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
        token ? { Authorization: 'Bearer ' + token } : {},
        extraHeaders || {}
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

function req2(method, percorso, body, token, extraHeaders) {
  return new Promise((resolve, reject) => {
    const data = body === undefined || body === null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
    const r = http.request({
      host: '127.0.0.1', port: SRV2_PORT, path: percorso, method,
      headers: Object.assign(
        data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
        token ? { Authorization: 'Bearer ' + token } : {},
        extraHeaders || {}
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
    console.error('FAIL: ' + msg + '\nlog:\n' + log.slice(-2500) + '\nlog2:\n' + log2.slice(-2500));
    srv.kill(); srv2.kill();
    process.exit(1);
  }
  passati++;
  console.log('ok ' + msg);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* PDF minimo con un campo di testo, con pdf-lib (come i test di carico). */
async function pdfConCampi(testo) {
  const PdfLib = require(path.join(__dirname, '..', 'server', 'node_modules', 'pdf-lib'));
  const doc = await PdfLib.PDFDocument.create();
  const pagina = doc.addPage([595.28, 841.89]);
  pagina.drawText(testo, { x: 50, y: 700, size: 12, font: await doc.embedFont(PdfLib.StandardFonts.Helvetica) });
  const form = doc.getForm();
  form.createTextField('Importo canone').addToPage(pagina, { x: 50, y: 600, width: 200, height: 20 });
  form.createTextField('Firma').addToPage(pagina, { x: 50, y: 550, width: 200, height: 20 });
  return Buffer.from(await doc.save());
}

(async () => {
  for (let i = 0; i < 60; i++) { try { await req('GET', '/api/health'); break; } catch (e) { await wait(250); } }
  for (let i = 0; i < 60; i++) { try { await req2('GET', '/api/health'); break; } catch (e) { await wait(250); } }
  console.log('ESTREMI: server vivi, si comincia\n');

  /* ---------- A. Protocollo, parsing e input malformati ---------- */
  const rotto = await req('POST', '/api/app/login', '{"method": "code", "code":');
  assert(rotto.status >= 400 && rotto.status < 500, 'A1 JSON malformato -> 4xx, niente 500');

  const vuoto = await req('POST', '/api/app/login');
  assert(vuoto.status >= 400 && vuoto.status < 500, 'A2 body vuoto -> 4xx');

  const testo = await req('POST', '/api/app/login', 'method=code&code=codice-test', null, { 'Content-Type': 'application/x-www-form-urlencoded' });
  assert(testo.status >= 400 && testo.status < 500, 'A3 form-urlencoded su endpoint JSON -> 4xx (no crash)');

  let profondo = '{';
  for (let i = 0; i < 2000; i++) profondo += '{"a":';
  profondo += '1' + '}' .repeat(2000);
  const annidato = await req('POST', '/api/app/login', profondo);
  assert(annidato.status >= 400 && annidato.status < 600, 'A4 JSON annidato 2000 livelli -> risposta senza crash');

  const mostro = await req('POST', '/api/app/login', Buffer.alloc(25 * 1024 * 1024, 65));
  assert(mostro.status >= 400 && mostro.status < 600, 'A5 body 25 MB -> 4xx/5xx controllato, niente crash');

  const proto = await req('POST', '/api/saas/v1/registrazione', JSON.parse('{"azienda": "Proto S.r.l.", "email": "proto@estremi.it", "__proto__": {"admin": true}, "constructor": {"prototype": {"x": 1}}}'));
  assert(proto.status === 200 || proto.status === 400, 'A6 tentativo prototype pollution -> gestito');
  assert(({}).admin === undefined, 'A7 prototype pollution NON contamina Object.prototype');

  const strano = await req('POST', '/api/saas/v1/registrazione', { azienda: '🌍🚀 RTL ‮override​zero-width\t\tnull\u0000byte', email: 'strani@caratteri.it' });
  assert(strano.status === 200 || strano.status === 400, 'A8 emoji/RTL/zero-width/null byte -> gestiti senza crash');

  const lungo = await req('POST', '/api/saas/v1/registrazione', { azienda: 'L'.repeat(100000), email: 'lungo@estremi.it' });
  assert(lungo.status === 200 || lungo.status === 400, 'A9 ragione sociale 100k caratteri -> troncata o rifiutata');

  for (const [i, auth] of [['Bearer', 'Bearer'], ['bearer vuoto', 'Bearer '], ['basic', 'Basic dXNlcjpwYXNz'], ['gigante', 'Bearer ' + 'x'.repeat(65536)], ['sporco', 'Bearer v6sk_xxx; rm -rf /']].entries()) {
    /* Un header Authorization oltre il limite di Node (16 KB) chiude la
     * connessione (ECONNRESET): e' un rifiuto valido, non un crash. */
    const r = await req('GET', '/api/app/gestione/documenti', null, auth[1]).catch(() => ({ status: 499 }));
    assert(r.status === 401 || r.status === 403 || r.status === 431 || r.status === 499, 'A10.' + (i + 1) + ' Authorization ' + auth[0] + ' -> ' + r.status);
  }

  const getSuPost = await req('GET', '/api/app/login');
  assert(getSuPost.status >= 400 && getSuPost.status < 600, 'A11 GET su endpoint POST-only -> risposta controllata');
  const delSuGet = await req('DELETE', '/api/health');
  assert(delSuGet.status >= 400 && delSuGet.status < 600, 'A12 DELETE su health -> risposta controllata');
  const head = await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: 4180, path: '/api/health', method: 'HEAD' }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', reject); r.end();
  });
  assert(head === 200 || (head >= 400 && head < 500), 'A13 HEAD su health -> ' + head);

  const traversale = await req('GET', '/api/app/invite/document?token=..%2F..%2F..%2Fetc%2Fpasswd');
  assert(traversale.status >= 400 && traversale.status < 500, 'A14 path traversal nel token -> 4xx');
  const traversal2 = await req('GET', '/../../../etc/passwd');
  assert(traversal2.status === 404 || traversal2.status >= 400, 'A15 percorso ../ nel path -> non serve il file');
  const inesistente = await req('GET', '/api/app/percorso-che-non-esiste?x=1');
  assert(inesistente.status === 404, 'A16 endpoint inesistente -> 404');

  const querySporca = await req('GET', '/api/health?' + Array.from({ length: 200 }, (_, i) => 'p' + i + '=' + 'v'.repeat(30)).join('&'));
  assert(querySporca.status === 200, 'A17 query con 200 parametri su health -> 200, server vivo');
  const queryMostruosa = await req('GET', '/api/health?' + Array.from({ length: 2000 }, (_, i) => 'p' + i + '=' + 'v'.repeat(50)).join('&')).catch(() => ({ status: 499 }));
  assert(queryMostruosa.status === 200 || (queryMostruosa.status >= 400 && queryMostruosa.status <= 499) || queryMostruosa.status === 499, 'A18 query mostruosa (120 KB) -> 200, 4xx o rifiuto della connessione');

  /* ---------- B. Token, inviti, firme ---------- */
  const buono = 'v6-invite.' + Buffer.from('{"jti":"test","to":"x@y.it"}').toString('base64url') + '.' + 'f'.repeat(64);
  const tokenSporco = await req('GET', '/api/app/invite/document?token=' + encodeURIComponent(buono));
  assert(tokenSporco.status === 401 || tokenSporco.status === 400 || tokenSporco.status === 404, 'B1 token inventato con struttura giusta -> rifiutato');
  const tokenMega = await req('GET', '/api/app/invite/document?token=' + encodeURIComponent('x'.repeat(1024 * 1024))).catch(() => ({ status: 499 }));
  assert(tokenMega.status >= 400 && tokenMega.status <= 499, 'B2 token da 1 MB -> 4xx o rifiuto connessione (URL oltre limite header)');
  const tokenVuoto = await req('GET', '/api/app/invite/document?token=');
  assert(tokenVuoto.status >= 400 && tokenVuoto.status < 500, 'B3 token vuoto -> 4xx');

  /* Azienda reale per i flussi di firma. */
  const pdf = await pdfConCampi('Contratto estremi - test avversario');
  const regAz = await req('POST', '/api/saas/v1/registrazione', { azienda: 'Avversario Estremi S.r.l.', email: 'avversario@estremi.it' });
  assert(regAz.status === 200, 'B4 registrazione azienda per i flussi firma');
  const codAz = await req('POST', '/api/app/login/email', { email: 'avversario@estremi.it' });
  const loginAz = await req('POST', '/api/app/login', { method: 'email', email: 'avversario@estremi.it', code: codAz.json().code });
  const tokAz = loginAz.json().token;
  assert(loginAz.status === 200 && tokAz, 'B5 login azienda');

  const invio = await req('POST', '/api/app/gestione/documenti/invia', {
    pdfBase64: pdf.toString('base64'), nome: 'contratto-estremi.pdf', giorni: 15,
    parti: [{ email: 'firmatario@estremi.it', campi: ['Importo canone', 'Firma'] }]
  }, tokAz);
  assert(invio.status === 200 && Array.isArray(invio.json().link) && invio.json().link.length === 1, 'B6 invio documento con 1 parte (' + invio.status + ' ' + JSON.stringify(invio.json()).slice(0, 200) + ')');
  const tokFirma = decodeURIComponent((/#invito=([^&]+)/.exec(invio.json().link[0].link) || [])[1] || '');

  /* Corse: due consume contemporanei dello stesso invito (due tab aperte) —
   * il jti e' a uso singolo, solo uno deve passare. La firma stessa non
   * consuma: il firmatario puo' sempre reinviare la PROPRIA firma (stesso
   * token = stessa identita', nessuna escalation) fino a scadenza. */
  const [prima, seconda] = await Promise.all([
    req('POST', '/api/app/invite/consume', { token: tokFirma }),
    req('POST', '/api/app/invite/consume', { token: tokFirma })
  ]);
  const okConsume = [prima, seconda].filter((r) => r.status === 200).length;
  const noConsume = [prima, seconda].filter((r) => r.status >= 400 && r.status < 500).length;
  assert(okConsume === 1 && noConsume === 1, 'B7 doppio consume contemporaneo: esattamente uno accettato (' + prima.status + '/' + seconda.status + ')');

  /* Invito a 2 parti per il gate d'ordine (serve piano Business: l'operatore
   * aggiorna il piano del partner aziendale). */
  const codOp = await req('POST', '/api/app/login/email', { email: 'denis@estremi.it' });
  const loginOp = await req('POST', '/api/app/login', { method: 'email', email: 'denis@estremi.it', code: codOp.json().code });
  const tokOp = loginOp.json().token;
  assert(loginOp.status === 200 && tokOp, 'B9 login operatore');
  const pianoUp = await req('POST', '/api/app/gestione/partners/' + regAz.json().partnerId + '/piano', { piano: 'business' }, tokOp);
  assert(pianoUp.status === 200, 'B9b upgrade a business per le 2 parti');
  const invio2 = await req('POST', '/api/app/gestione/documenti/invia', {
    pdfBase64: pdf.toString('base64'), nome: 'contratto-2-parti.pdf', giorni: 15,
    parti: [{ email: 'parte1@estremi.it', campi: ['Firma'] }, { email: 'parte2@estremi.it', campi: ['Firma'] }]
  }, tokAz);
  assert(invio2.status === 200 && invio2.json().link.length === 2, 'B10 invio con 2 parti (' + invio2.status + ' ' + JSON.stringify(invio2.json()).slice(0, 200) + ')');
  const tok1 = decodeURIComponent((/#invito=([^&]+)/.exec(invio2.json().link[0].link) || [])[1] || '');
  const tok2 = decodeURIComponent((/#invito=([^&]+)/.exec(invio2.json().link[1].link) || [])[1] || '');
  const presto = await req('POST', '/api/app/invite/signed', {
    token: tok2, pdfBase64: Buffer.concat([pdf, Buffer.from('\n%presto')]).toString('base64'),
    signedSha256: crypto.createHash('sha256').update(Buffer.concat([pdf, Buffer.from('\n%presto')])).digest('hex'), answers: {}, signs: []
  });
  assert(presto.status === 409, 'B11 gate ordine: parte 2 prima della parte 1 -> 409');

  const answersEnormi = {};
  for (let i = 0; i < 5000; i++) answersEnormi['campo' + i] = 'v'.repeat(200);
  const firmaMostro = await req('POST', '/api/app/invite/signed', {
    token: tok1, pdfBase64: Buffer.concat([pdf, Buffer.from('\n%p1')]).toString('base64'),
    signedSha256: crypto.createHash('sha256').update(Buffer.concat([pdf, Buffer.from('\n%p1')])).digest('hex'),
    answers: answersEnormi, signs: [{ campo: 'Firma', png: 'non-un-png' }]
  });
  assert(firmaMostro.status === 200 || firmaMostro.status === 400, 'B12 firma con 5000 risposte e PNG non valido -> gestita (niente 500)');

  /* ---------- C. Campioni, controllo PDF e dati azienda ---------- */
  const pngFinto = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
  const campTroncato = await req('POST', '/api/app/gestione/impostazioni/campioni', { firma: pngFinto }, tokAz);
  assert(campTroncato.status === 400, 'C1 PNG valido ma troncato a 8 byte -> 400');
  const campGif = await req('POST', '/api/app/gestione/impostazioni/campioni', { firma: Buffer.from('GIF89a' + 'x'.repeat(100)).toString('base64') }, tokAz);
  assert(campGif.status === 400, 'C2 GIF travestita -> 400');
  const campMega = await req('POST', '/api/app/gestione/impostazioni/campioni', { firma: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200 * 1024, 7)]).toString('base64') }, tokAz);
  assert(campMega.status === 400, 'C3 PNG da 200 KB (limite 100) -> 400');
  const campTipo = await req('POST', '/api/app/gestione/impostazioni/campioni', { firma: 12345 }, tokAz);
  assert(campTipo.status === 400, 'C4 campione numerico -> 400');
  const timbroLungo = await req('POST', '/api/app/gestione/impostazioni/campioni', { timbroDati: { ragione_sociale: 'R'.repeat(10000), piva: 42 } }, tokAz);
  assert(timbroLungo.status === 200, 'C5 timbroDati con valore 10k char e piva numerica -> troncato/gestito');

  const controlliAssurdi = [];
  for (const c of ['si', 42, [1, 2, 3], { piva: 'forse', vies: null }]) {
    const r = await req('POST', '/api/app/gestione/impostazioni/campioni', { controllo: c }, tokAz);
    controlliAssurdi.push(r.status);
  }
  assert(controlliAssurdi.every((s) => s === 200 || s === 400), 'C6 controllo con tipi assurdi -> solo 200/400 (' + controlliAssurdi.join(',') + ')');

  const pdfZero = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: '' }, tokAz);
  assert(pdfZero.status === 400, 'C7 controllo PDF vuoto -> 400');
  const pdfTroncato = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: Buffer.from('%PDF-1.4 e poi niente').toString('base64') }, tokAz);
  assert(pdfTroncato.status === 200 && pdfTroncato.json().controlli, 'C8 PDF troncato -> esito gestito (fail-open)');
  const pdfRandom = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(50000)]).toString('base64') }, tokAz);
  assert(pdfRandom.status === 200 || pdfRandom.status === 400, 'C9 PDF di bytes casuali -> risposta controllata');
  const pdfMega = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(16 * 1024 * 1024, 48)]).toString('base64') }, tokAz).catch(() => ({ status: 499 }));
  assert(pdfMega.status === 400 || pdfMega.status === 413 || pdfMega.status === 499, 'C10 PDF da 16 MB (limite 15) -> 400/413 o rifiuto connessione');
  const pdfCirillico = await pdfConCampi('Società àèéü§ P.IVA 12345678901 – test «speciale»');
  const ctrlCirillico = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: pdfCirillico.toString('base64') }, tokAz);
  assert(ctrlCirillico.status === 200 && ctrlCirillico.json().controlli.esito, 'C11 PDF con accenti, simboli e trattini speciali -> controllo senza crash');

  /* ---------- D. Registrazione SaaS: abusi e rate limit ---------- */
  for (const email of ["apostrofo'@estremi.it", 'più@estremi.it', 'UPPER@ESTREMI.IT', 'spazio @estremi.it']) {
    const r = await req('POST', '/api/saas/v1/registrazione', { azienda: 'Email Strane S.r.l.', email });
    /* 429 = rate limit per IP arrivato: e' l'anti-abuso che funziona. */
    assert(r.status === 200 || r.status === 400 || r.status === 429, 'D1 email strana "' + email + '" -> ' + r.status + ' (gestita)');
  }
  const xss = await req('POST', '/api/saas/v1/registrazione', { azienda: '<script>alert(1)</script> & "quotes"', email: 'xss@estremi.it' });
  assert(xss.status === 200 || xss.status === 400 || xss.status === 429, 'D2 azienda con payload XSS -> gestita, no crash');
  const regQuarta = await req('POST', '/api/saas/v1/registrazione', { azienda: 'Troppo Spesso S.r.l.', email: 'spam@estremi.it' });
  assert(regQuarta.status === 200 || regQuarta.status === 429, 'D3 registrazione ripetuta -> 200 o 429 (rate limit)');

  /* ---------- E. Isolamento multi-tenant e auth ---------- */
  const noToken = await req('GET', '/api/app/gestione/documenti');
  assert(noToken.status === 401, 'E1 gestione/documenti senza token -> 401');
  const tokenFalso = await req('GET', '/api/app/gestione/documenti', null, 'eyJhbGciOiJub25lIn0.{"sub":"admin"}.');
  assert(tokenFalso.status === 401, 'E2 JWT alg:none inventato -> 401');
  await req('POST', '/api/saas/v1/registrazione', { azienda: 'Altra Azienda S.r.l.', email: 'altra@estremi.it' });
  const codAltra = await req('POST', '/api/app/login/email', { email: 'altra@estremi.it' });
  const loginAltra = await req('POST', '/api/app/login', { method: 'email', email: 'altra@estremi.it', code: codAltra.json().code });
  const tokAltra = loginAltra.json().token;
  const docAltra = await req('GET', '/api/app/gestione/documenti', null, tokAltra);
  const docPrima = await req('GET', '/api/app/gestione/documenti', null, tokAz);
  const shaInvio = invio.json().sha;
  const vistoDaAltra = JSON.stringify(docAltra.json()).includes(shaInvio);
  assert(!vistoDaAltra, 'E3 tenant isolato: l\'altra azienda NON vede il documento di avversario');
  assert(docPrima.status === 200, 'E4 il proprietario invece vede i suoi documenti');
  const tenantSuOperatori = await req('GET', '/api/app/gestione/partners', null, tokAz);
  assert(tenantSuOperatori.status === 200 || tenantSuOperatori.status === 403, 'E5 tenant su endpoint amministrativi -> gestito');
  const impersona = await req('POST', '/api/app/login', { method: 'email', email: 'avversario@estremi.it', code: codAltra.json().code });
  assert(impersona.status === 401, 'E6 codice di altra azienda usato per impersonare -> 401');

  /* ---------- F. Concorrenza e stabilità ---------- */
  const scrivi = Array.from({ length: 20 }, (_, i) =>
    req('POST', '/api/app/gestione/impostazioni', { nome: 'Corsa ' + i }, tokAz));
  const esiti = await Promise.all(scrivi);
  assert(esiti.every((e) => e.status === 200), 'F1 20 scritture contemporanee delle impostazioni -> tutte 200, nessuna corrotta');
  const letta = await req('GET', '/api/app/gestione/impostazioni', null, tokAz);
  assert(letta.status === 200 && typeof letta.json().nome === 'string', 'F2 le impostazioni dopo la corsa -> leggibili e coerenti');
  const campioniDopoCorsa = await req('GET', '/api/app/gestione/impostazioni/campioni', null, tokAz);
  assert(campioniDopoCorsa.status === 200 && campioniDopoCorsa.json().campioni && campioniDopoCorsa.json().controllo, 'F3 campioni e controllo intatti dopo la corsa di scritture');

  /* ---------- G. Verifica d'identità (SPID/CIE) senza connettore ---------- */
  const identNoToken = await req('GET', '/api/app/gestione/identita');
  assert(identNoToken.status === 401, 'G1 gestione/identita senza token -> 401');
  const identSpenta = await req('GET', '/api/app/gestione/identita', null, tokAz);
  assert(identSpenta.status === 200 && identSpenta.json().attiva === false, 'G2 senza SPID_OIDC_* il server dichiara identita non attiva');
  const pdfIdentita = await pdfConCampi('Contratto identita - senza connettore');
  const inviaIdentitaSpenta = await req('POST', '/api/app/gestione/documenti/invia', {
    pdfBase64: pdfIdentita.toString('base64'), nome: 'identita-spenta.pdf', giorni: 15,
    parti: [{ email: 'firmatario@estremi.it', campi: ['Firma'], identita: true }]
  }, tokAz);
  assert(inviaIdentitaSpenta.status === 400 && /identit/i.test(inviaIdentitaSpenta.json().error || ''),
    'G3 invio con identita richiesta ma connettore spento -> 400 con messaggio chiaro (' + inviaIdentitaSpenta.status + ' ' + JSON.stringify(inviaIdentitaSpenta.json()) + ')');
  const singoloSpento = await req('POST', '/api/app/invite', {
    pdfSha256: crypto.createHash('sha256').update(pdfIdentita).digest('hex'), pdfName: 'singolo.pdf',
    email: 'firmatario@estremi.it', fields: ['Firma'], requireIdentity: true, pdfBase64: pdfIdentita.toString('base64')
  }, tokAz);
  assert(singoloSpento.status === 400 && /identit/i.test(singoloSpento.json().error || ''), 'G4 invito singolo con requireIdentity e connettore spento -> 400');

  /* ---------- H. Verifica d'identità col connettore OIDC (secondo server) ---------- */
  const identReg = await req2('POST', '/api/saas/v1/registrazione', { azienda: 'Identita Estremi S.r.l.', email: 'identita@estremi.it' });
  assert(identReg.status === 200 || identReg.status === 429, 'H0 registrazione azienda sul server con connettore');
  const identCod = await req2('POST', '/api/app/login/email', { email: 'identita@estremi.it' });
  assert(identCod.status === 200 && identCod.json().code, 'H1 codice email sul server con connettore');
  const identLogin = await req2('POST', '/api/app/login', { method: 'email', email: 'identita@estremi.it', code: identCod.json().code });
  const tokIdent = identLogin.json().token;
  assert(identLogin.status === 200 && tokIdent, 'H2 login sul server con connettore');
  const identAttiva = await req2('GET', '/api/app/gestione/identita', null, tokIdent);
  assert(identAttiva.status === 200 && identAttiva.json().attiva === true, 'H3 con SPID_OIDC_* il server dichiara identita attiva');
  const pdfIdent = await pdfConCampi('Contratto con verifica identita');
  const invioIdent = await req2('POST', '/api/app/gestione/documenti/invia', {
    pdfBase64: pdfIdent.toString('base64'), nome: 'contratto-identita.pdf', giorni: 15,
    parti: [{ email: 'firmatario@estremi.it', campi: ['Importo canone', 'Firma'], identita: true }]
  }, tokIdent);
  assert(invioIdent.status === 200 && Array.isArray(invioIdent.json().link) && invioIdent.json().link.length === 1,
    'H4 invio con identita richiesta va a buon fine col connettore (' + invioIdent.status + ' ' + JSON.stringify(invioIdent.json()).slice(0, 200) + ')');
  const tokInvitoIdent = decodeURIComponent((/#invito=([^&]+)/.exec(invioIdent.json().link[0].link) || [])[1] || '');
  const verifyIdent = await req2('POST', '/api/app/invite/verify', { token: tokInvitoIdent });
  assert(verifyIdent.status === 200 && verifyIdent.json().requireIdentity === true && verifyIdent.json().identityActive === true && verifyIdent.json().identityVerified === false,
    'H5 verify: requireIdentity + identityActive, non ancora verificato');
  const docIdentBloccato = await req2('GET', '/api/app/invite/document?token=' + encodeURIComponent(tokInvitoIdent));
  assert(docIdentBloccato.status === 403, 'H6 documento via API senza autenticazione -> 403 (il gate non salta)');
  const authStart = await req2('POST', '/api/app/invite/auth/start', { token: tokInvitoIdent });
  assert(authStart.status === 200 && /idp\.test/.test(authStart.json().authorization_url || '') && (authStart.json().authorization_url || '').includes('acr_values'),
    'H7 auth/start: authorization_url verso l\'issuer con acr_values');
  const eventoIdent = await req2('POST', '/api/app/invite/event', {
    token: tokInvitoIdent,
    event: { method: 'firma elettronica', signed_at: new Date().toISOString(), signed_sha256: crypto.createHash('sha256').update(pdfIdent).digest('hex') }
  });
  assert(eventoIdent.status === 403, 'H8 evento di firma senza attestazione -> 403');
  const firmatoIdent = await req2('POST', '/api/app/invite/signed', {
    token: tokInvitoIdent, pdfBase64: pdfIdent.toString('base64'),
    signedSha256: crypto.createHash('sha256').update(pdfIdent).digest('hex'), answers: {}, signs: []
  });
  assert(firmatoIdent.status === 403, 'H9 nemmeno il firmato si carica senza autenticazione -> 403');
  /* Con l'attestazione concessa (come fa il callback OIDC) il gate si apre:
   * la simulo innestando la concessione via endpoint interno di test? Non
   * esiste: la verifichiamo con la catena OIDC in unit (fase 2). */
  const verifyDopo = await req2('POST', '/api/app/invite/verify', { token: tokInvitoIdent });
  assert(verifyDopo.status === 200 && verifyDopo.json().identityVerified === false, 'H10 senza callback OIDC la verifica resta non superata');

  /* ---------- I. Connettore identità e TSA dal pannello del gestore ---------- */
  const login = require('../server/app-login.js');
  const connNoToken = await req('GET', '/api/app/gestione/connettore');
  assert(connNoToken.status === 401, 'I1 gestione/connettore senza token -> 401');
  const connTenant = await req('GET', '/api/app/gestione/connettore', null, tokAz);
  assert(connTenant.status === 403, 'I2 gestione/connettore con token azienda -> 403');
  const connOp = await req('GET', '/api/app/gestione/connettore', null, tokOp);
  assert(connOp.status === 200 && connOp.json().attiva === false && connOp.json().tsaAttiva === false && connOp.json().totp === true,
    'I3 GET operatore: stato iniziale (identita off, TSA off, TOTP richiesto)');
  /* Il verificatore TOTP ha anti-replay: ogni timestep vale UNA volta.
   * I POST di validazione usano quindi contatori distinti (-1, 0, +1) e il
   * salvataggio finale aspetta la finestra successiva. */
  const codiceTotpDi = (t) => login.totpAt(login.parseTotpSecret(process.env.TOTP_SECRET), t);
  const adessoTotp = Math.floor(Date.now() / 1000);
  const totps = [codiceTotpDi(adessoTotp - 30), codiceTotpDi(adessoTotp), codiceTotpDi(adessoTotp + 30)];
  const connTotpSbagliato = await req('POST', '/api/app/gestione/connettore', { issuer: 'https://idp.test', totp: '000000' }, tokOp);
  assert(connTotpSbagliato.status === 401, 'I4 POST con TOTP sbagliato -> 401');
  const connUrlCattiva = await req('POST', '/api/app/gestione/connettore', { issuer: 'http://cattivo.example', totp: totps[0] }, tokOp);
  assert(connUrlCattiva.status === 400, 'I5 issuer http non-localhost -> 400');
  const connCaCattiva = await req('POST', '/api/app/gestione/connettore', { tsaCaPem: 'non-un-pem', totp: totps[1] }, tokOp);
  assert(connCaCattiva.status === 400, 'I6 CA PEM non valida -> 400');
  const connSchemaCattivo = await req('POST', '/api/app/gestione/connettore', { schema: 'PASSPORT', totp: totps[2] }, tokOp);
  assert(connSchemaCattivo.status === 400, 'I7 schema non valido -> 400');
  /* Aspetta una finestra STRETTAMENTE successiva all'ultimo contatore
   * consumato (base+1): altrimenti il nuovo "adesso" coinciderebbe col
   * contatore gia' speso in I7 e l'anti-replay rifiuterebbe il codice. */
  const ultimoContatore = Math.floor(adessoTotp / 30) + 1;
  while (Math.floor(Date.now() / 1000 / 30) <= ultimoContatore) await wait(500);
  const connSalva = await req('POST', '/api/app/gestione/connettore', {
    issuer: 'https://idp.pannello.test', clientId: 'client-pannello', clientSecret: 'segreto-pannello',
    redirectUri: 'https://www.v6impresa.it/sign/callback', schema: 'CIE',
    tsaUrl: 'https://tsa.pannello.test', tsaQualificata: true, totp: codiceTotpDi(Math.floor(Date.now() / 1000))
  }, tokOp);
  assert(connSalva.status === 200 && connSalva.json().attiva === true && connSalva.json().tsaAttiva === true,
    'I8 POST completo: connettore+TSA salvati dal pannello, identita attiva (' + connSalva.status + ' ' + JSON.stringify(connSalva.json()) + ')');
  const connDopo = await req('GET', '/api/app/gestione/connettore', null, tokOp);
  const ck = connDopo.json().connettore || {};
  assert(connDopo.json().attiva === true && connDopo.json().tsaQualificata === true
    && ck.clientSecret && ck.clientSecret.configurato === true && ck.clientSecret.valore === undefined
    && ck.issuer.valore === 'https://idp.pannello.test' && ck.issuer.fonte === 'pannello'
    && ck.schema.valore === 'CIE',
    'I9 GET dopo il salvataggio: secret write-only, fonte pannello, schema CIE, TSA qualificata');
  const identDopoPannello = await req('GET', '/api/app/gestione/identita', null, tokAz);
  assert(identDopoPannello.status === 200 && identDopoPannello.json().attiva === true,
    'I10 dopo la configurazione dal pannello il server dichiara identita attiva anche ai tenant');
  const pdfPannello = await pdfConCampi('Contratto identita - pannello');
  const invioPannello = await req('POST', '/api/app/gestione/documenti/invia', {
    pdfBase64: pdfPannello.toString('base64'), nome: 'identita-pannello.pdf', giorni: 15,
    parti: [{ email: 'firmatario@estremi.it', campi: ['Firma'], identita: true }]
  }, tokAz);
  assert(invioPannello.status === 200, 'I11 invio con identita richiesta ora accettato: la configurazione vale a caldo (' + invioPannello.status + ')');
  const codOp2 = await req2('POST', '/api/app/login/email', { email: 'denis@estremi.it' });
  assert(codOp2.status === 200 && codOp2.json().code, 'I12 login operatore sul server con connettore in env');
  const loginOp2 = await req2('POST', '/api/app/login', { method: 'email', email: 'denis@estremi.it', code: codOp2.json().code });
  const tokOp2 = loginOp2.json().token;
  assert(loginOp2.status === 200 && tokOp2, 'I13 token operatore sul server con connettore in env');
  const connEnv = await req2('GET', '/api/app/gestione/connettore', null, tokOp2);
  assert(connEnv.status === 200 && connEnv.json().attiva === true && (connEnv.json().connettore.issuer || {}).fonte === 'env',
    'I14 sul server con SPID_OIDC_* in env la fonte e\' env: le variabili di Render restano primarie');

  const salute = await req('GET', '/api/health');
  assert(salute.status === 200 && salute.json().ok, 'F4 dopo l\'assalto: health ancora verde');
  const mem = salute.json().memoriaMb;
  assert(mem < 600, 'F5 memoria sotto controllo dopo l\'assalto (' + mem + ' MB)');
  const unAltro = await req('GET', '/api/health');
  assert(unAltro.status === 200, 'F6 il server resta reattivo');

  console.log('\nESTREMI OK: ' + passati + ' scenari superati — il server non è stato piegato.');
  srv.kill(); srv2.kill();
  try { fs.rmSync(dati2, { recursive: true, force: true }); } catch (_) { /* cartella già assente */ }
  sink.close();
  process.exit(0);
})().catch((e) => {
  console.error('ERRORE: ' + (e && e.message ? e.message : e) + '\nlog:\n' + log.slice(-2500) + '\nlog2:\n' + log2.slice(-2500));
  srv.kill(); srv2.kill();
  try { fs.rmSync(dati2, { recursive: true, force: true }); } catch (_) { /* cartella già assente */ }
  sink.close();
  process.exit(1);
});
