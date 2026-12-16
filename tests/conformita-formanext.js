/* Test di conformita' Sign-as-a-Service: la piattaforma esterna (es. Formanext)
 * fa tutto quello che farebbe davvero, senza conoscere l'interno di V6 Sign:
 *   registrazione -> ispezione campi PDF -> mappatura una sola volta ->
 *   create (solo firmatari) -> webhook firmati HMAC -> firma in ordine ->
 *   envelope.completa (PDF nel webhook se attivo) -> download documento ->
 *   quota del piano -> idempotenza.
 * Il webhook riceve su http://127.0.0.1 (V6_SAS_WEBHOOK_LOOPBACK=1, solo test:
 * in produzione il callback e' https verso host pubblici).
 * Avvio: node tests/conformita-formanext.js */
process.env.PORT = '4120';
process.env.APP_ACCESS_CODE = 'codice-test';
process.env.APP_TOKEN_SECRET = 'segreto-conformita';
process.env.V6_SAS_WEBHOOK_LOOPBACK = '1';
process.env.APP_EMAIL_CODE_ECHO = '1';
process.env.APP_LOGIN_EMAIL = 'denis@conformita.it';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { spawn } = require('child_process');

for (const f of ['v6-saas-partner.json', 'v6-saas-envelope.json', 'v6-saas-mappa-parti.json',
  'v6-sign-impostazioni.json', 'v6-sign-session-epoch.json', 'v6-sign-totp.json', 'v6-sign-audit.json']) {
  fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}
for (const f of fs.readdirSync(os.tmpdir())) {
  if (f.startsWith('v6-sign-doc-')) fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}

/* Ricevitore webhook: un endpoint http che registra tutto quello che V6 manda. */
const ricevuti = [];
const ricevitore = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    ricevuti.push({ corpo: Buffer.concat(chunks).toString('utf8'), header: req.headers['x-v6-signature'] || '' });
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
      host: '127.0.0.1', port: 4120, path: percorso, method,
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
    console.error('FAIL: ' + msg + '\nlog:\n' + log.slice(-2500));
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
async function aspettaWebhook(evento, tentativi) {
  for (let i = 0; i < (tentativi || 40); i++) {
    const trovato = ricevuti.find((w) => { try { return JSON.parse(w.corpo).event === evento; } catch (_) { return false; } });
    if (trovato) return trovato;
    await aspetta(250);
  }
  return null;
}

/* Verifica della firma webhook: esattamente quello che fa il partner. */
function verificaFirmaWebhook(secret, corpo, header, tolleranzaMs) {
  const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(String(header || ''));
  if (!m) return false;
  if (Math.abs(Date.now() - Number(m[1])) > (tolleranzaMs || 5 * 60 * 1000)) return false;
  const atteso = crypto.createHmac('sha256', secret).update(m[1] + '.' + corpo).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(atteso), Buffer.from(m[2]));
}

(async () => {
  await new Promise((r) => ricevitore.listen(4121, '127.0.0.1', r));
  await aspetta(1200);

  /* Il modello della piattaforma: PDF reale con campi AcroForm (pdf-lib). */
  const { PDFDocument, StandardFonts } = require('../server/node_modules/pdf-lib');
  const modello = await PDFDocument.create();
  const pagina = modello.addPage([595.28, 841.89]);
  const font = await modello.embedFont(StandardFonts.Helvetica);
  pagina.drawText('Contratto di formazione', { x: 48, y: 780, size: 14, font });
  const form = modello.getForm();
  form.createTextField('Ragione sociale').addToPage(pagina, { x: 48, y: 700, width: 300, height: 24 });
  form.createTextField('Importo canone').addToPage(pagina, { x: 48, y: 660, width: 300, height: 24 });
  form.createTextField('Firma').addToPage(pagina, { x: 48, y: 620, width: 200, height: 24 });
  const modelloBytes = Buffer.from(await modello.save());
  const modelloB64 = modelloBytes.toString('base64');

  /* [1] Registrazione self-service: la registrazione crea l'account ma le
   * chiavi si attivano dalla dashboard aziendale (login via codice email). */
  const reg = await req('POST', '/api/saas/v1/registrazione', {
    azienda: 'Formanext Conformita S.r.l.',
    email: 'api@conformita-formanext.it',
    callbackUrl: 'http://127.0.0.1:4121/hook'
  });
  assert(reg.status === 200 && reg.json().partnerId && reg.json().chiavi === 'da_attivare',
    '[1] registrazione -> account attivo sul piano gratuito, chiavi da attivare');
  const codForma = await req('POST', '/api/app/login/email', { email: 'api@conformita-formanext.it' });
  const loginForma = await req('POST', '/api/app/login', { method: 'email', email: 'api@conformita-formanext.it', code: codForma.json().code });
  assert(loginForma.status === 200 && loginForma.json().token, '[1b] login azienda appena registrata');
  const attiva = await req('POST', '/api/app/gestione/le-mie-api', { azienda: 'Formanext Conformita S.r.l.' }, loginForma.json().token);
  assert(attiva.status === 200 && attiva.json().apiKey.startsWith('v6sk_') && attiva.json().webhookSecret.startsWith('v6wh_')
    && attiva.json().partnerId === reg.json().partnerId,
    '[1c] attivazione dalla dashboard -> apiKey + webhookSecret, stesso partnerId');
  const chiave = attiva.json().apiKey;
  const segreto = attiva.json().webhookSecret;

  /* [2] Ispezione dei campi del PDF: nomi esatti prima di assegnare le parti. */
  const ispezione = await req('POST', '/api/saas/v1/pdf/campi', { pdfBase64: modelloB64 }, chiave);
  assert(ispezione.status === 200 && ispezione.json().campi.some((c) => c.nome === 'Ragione sociale')
    && ispezione.json().campi.some((c) => c.nome === 'Importo canone'),
    '[2] POST /pdf/campi -> i nomi esatti dei campi del modello');

  /* [3] Mappatura UNA volta: le parti restano legate al PDF dell'azienda.
   * Sul piano gratuito la envelope ha 1 firmatario: una parte unica che
   * compila tutti i campi del modello. */
  const mappa = await req('POST', '/api/saas/v1/pdf/parti', {
    pdfBase64: modelloB64,
    parti: [{ campi: ['Ragione sociale', 'Importo canone', 'Firma'] }]
  }, chiave);
  assert(mappa.status === 200 && mappa.json().numeroParti === 1 && /^[a-f0-9]{64}$/.test(mappa.json().docSha256),
    '[3] POST /pdf/parti -> mappatura salvata e legata al docSha256 del modello');

  /* [4] Login azienda (codice email) per attivare la consegna PDF nel webhook. */
  const cod = await req('POST', '/api/app/login/email', { email: 'api@conformita-formanext.it' });
  assert(cod.status === 200 && /^\d{6}$/.test(cod.json().code || ''), '[4] login azienda: codice email emesso');
  const login = await req('POST', '/api/app/login', { method: 'email', email: 'api@conformita-formanext.it', code: cod.json().code });
  assert(login.status === 200 && login.json().token, '[4] login azienda: token');
  const imp = await req('POST', '/api/app/gestione/impostazioni', { nome: 'Formanext Conformita S.r.l.', notifiche: { pdfCompletato: true, copie: [] }, consegna: { pdfNelWebhook: true } }, login.json().token);
  assert(imp.status === 200 && imp.json().consegna.pdfNelWebhook === true, '[4] impostazioni azienda: PDF allegato al webhook envelope.completa');

  /* [5] Create con SOLO i firmatari: i campi arrivano dalla mappatura. */
  const env = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Contratto formazione 2025.pdf',
    pdfBase64: modelloB64,
    days: 15,
    signers: [{ email: 'cliente@example.com' }],
    idempotencyKey: 'conformita-001'
  }, chiave);
  assert(env.status === 200, '[5] create -> envelope creata con soli firmatari');
  assert(env.json().signers[0].campi[0] === 'Ragione sociale' && env.json().signers[0].campi[1] === 'Importo canone',
    '[5] campi applicati dalla mappatura: il firmatario compila la sua parte senza ripassarli');
  assert(env.json().signers[0].url.includes('#invito='), '[5] link di invito per ogni firmatario');
  const envId = env.json().envelope.id;

  /* [6] Webhook envelope.creata con firma HMAC verificata dal partner. */
  const hookCreata = await aspettaWebhook('envelope.creata');
  assert(hookCreata && verificaFirmaWebhook(segreto, hookCreata.corpo, hookCreata.header), '[6] webhook envelope.creata ricevuto e firma X-V6-Signature valida (t.body, 5 min)');
  const payloadCreata = JSON.parse(hookCreata.corpo);
  assert(payloadCreata.envelopeId === envId && payloadCreata.status === 'in_firma', '[6] payload: envelopeId e stato giusti');

  /* [7] Firma del firmatario (con il link dell'invito) -> documento finale. */
  const token1 = decodeURIComponent((/#invito=([^&]+)/.exec(env.json().signers[0].url) || [])[1] || '');
  const f1 = await req('POST', '/api/app/invite/signed', {
    token: token1, pdfBase64: modelloB64, answers: {}, signs: [],
    signedSha256: crypto.createHash('sha256').update(crypto.randomBytes(32)).digest('hex')
  });
  assert(f1.status === 200 && f1.json().finalReady === true, '[7] firma del firmatario -> documento finale assemblato');
  const agg = await aspettaWebhook('envelope.aggiornata');
  assert(agg && verificaFirmaWebhook(segreto, agg.corpo, agg.header), '[7] webhook envelope.aggiornata firmato correttamente');

  /* [8] envelope.completa con il PDF in base64 (opzione azienda attiva). */
  const hookCompleta = await aspettaWebhook('envelope.completa');
  assert(hookCompleta && verificaFirmaWebhook(segreto, hookCompleta.corpo, hookCompleta.header), '[8] webhook envelope.completa con firma valida');
  const payloadCompleta = JSON.parse(hookCompleta.corpo);
  assert(payloadCompleta.status === 'completa', '[8] payload: stato completa');
  assert(typeof payloadCompleta.pdfBase64 === 'string' && Buffer.from(payloadCompleta.pdfBase64, 'base64').slice(0, 5).toString() === '%PDF-',
    '[8] il PDF firmato arriva nel webhook in base64 (consegna attivata dall azienda)');

  /* [9] Download del documento firmato via API. */
  const st = await req('GET', '/api/saas/v1/envelopes/' + envId, null, chiave);
  assert(st.status === 200 && st.json().envelope.status === 'completa'
    && st.json().envelope.signers[0].status === 'firmato',
    '[9] status -> completa con il firmatario in stato firmato');
  const doc = await req('GET', '/api/saas/v1/envelopes/' + envId + '/document', null, chiave);
  assert(doc.status === 200 && doc.buf.slice(0, 5).toString() === '%PDF-' && /attachment/.test(doc.hdr['content-disposition'] || ''),
    '[9] GET /document -> PDF firmato scaricabile con Content-Disposition');

  /* [10] Idempotenza e quota del piano gratuito. */
  const diNuovo = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Contratto formazione 2025.pdf', pdfBase64: modelloB64,
    signers: [{ email: 'cliente@example.com' }, { email: 'direttore@example.com' }], idempotencyKey: 'conformita-001'
  }, chiave);
  assert(diNuovo.status === 200 && diNuovo.json().idempotente === true && diNuovo.json().envelope.id === envId,
    '[10] stessa idempotencyKey -> stessa envelope (nessun doppione)');
  const si = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Inviti.pdf', pdfBase64: modelloB64, sendInvites: true,
    signers: [{ email: 'cliente@example.com' }], idempotencyKey: 'conformita-004'
  }, chiave);
  assert(si.status === 503 && /SMTP/.test(si.json().error || ''), '[10] sendInvites senza email configurata -> 503 con messaggio chiaro');
  const env2 = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Secondo.pdf', pdfBase64: modelloB64, signers: [{ email: 'unico@example.com' }], idempotencyKey: 'conformita-002'
  }, chiave);
  assert(env2.status === 200, '[10] seconda envelope della settimana -> 200');
  const env3 = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Terza.pdf', pdfBase64: modelloB64, signers: [{ email: 'unico@example.com' }], idempotencyKey: 'conformita-003'
  }, chiave);
  assert(env3.status === 429, '[10] terza envelope -> 429 quota gratuita esaurita (2 a settimana)');

  /* [12] Chiavi altrui rifiutate: isolamento per azienda. */
  const estranea = await req('GET', '/api/saas/v1/envelopes/' + envId, null, 'v6sk_di_un_altro');
  assert(estranea.status === 401, '[12] chiave di un altra azienda -> 401');

  console.log('\nCONFORMITA FORMANEXT OK: ' + passati + ' verifiche superate');
  srv.kill();
  ricevitore.close();
  process.exit(0);
})().catch((e) => {
  console.error('ERRORE: ' + e.message + '\nlog:\n' + log.slice(-2500));
  srv.kill();
  ricevitore.close();
  process.exit(1);
});
