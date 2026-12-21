/* Test end-to-end HTTP di V6 Sign: server reale (spawn) + richieste reali.
 * Copre i percorsi completi che i test unit mockano: login Gestione, libreria
 * modelli con revisione professionale, API SaaS (envelope, idempotenza, quota
 * del piano), registrazione self-service, cambio piano e revoca partner.
 * Avvio: node tests/e2e.js (dopo i test unit, anche in CI). */
process.env.PORT = '4100';
process.env.APP_ACCESS_CODE = 'codice-test';
process.env.APP_TOKEN_SECRET = 'segreto-e2e';
process.env.V6_SAS_PARTNERS = 'formanext:v6sk_test123:v6wh_segreto1';
process.env.APP_LOGIN_EMAIL = 'denis@e2e.it';
/* Hook test-only: senza SMTP, il codice di accesso torna nella risposta
 * (nella produzione vera il codice esce solo via email). */
process.env.APP_EMAIL_CODE_ECHO = '1';
/* Hook test-only: niente chiamate reali a VIES (il registro IVA UE) nei test. */
process.env.V6_VIES_OFF = '1';
process.env.V6_CREDITI_DRIVE_OFF = '1';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

/* Registro partner, libreria modelli, envelope SaaS e archivio firmati
 * persistono in tmpdir: si riparte puliti per run deterministici. */
fs.rmSync(path.join(os.tmpdir(), 'v6-saas-partner.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-sign-modelli.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-saas-envelope.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-sign-professionisti.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-sign-richieste-revisione.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-sign-impostazioni.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-sign-impostazioni-sistema.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-sign-depositi.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-sign-spedizioni.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-sign-crediti.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-crediti-drive.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-crediti-disamine.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-sign-spedizioni.json.tmp-x'), { force: true });
for (const f of fs.readdirSync(os.tmpdir())) {
  if (f.startsWith('v6-spedizioni-')) fs.rmSync(path.join(os.tmpdir(), f), { recursive: true, force: true });
}
/* Epoch di sessione: senza pulizia un epoch residuo invaliderebbe i token dei test. */
fs.rmSync(path.join(os.tmpdir(), 'v6-sign-session-epoch.json'), { force: true });
/* P2: segreti 2FA e audit log si ripartono puliti per run deterministici. */
fs.rmSync(path.join(os.tmpdir(), 'v6-sign-totp.json'), { force: true });
fs.rmSync(path.join(os.tmpdir(), 'v6-sign-audit.json'), { force: true });
for (const f of fs.readdirSync(os.tmpdir())) {
  if (f.startsWith('v6-sign-doc-') || f.startsWith('v6-report-')) fs.rmSync(path.join(os.tmpdir(), f), { recursive: true, force: true });
}

/* OCR finto (fase 2): al posto di Mistral OCR risponde un mini-server locale
 * con un testo fisso (visura della cedente di test). MISTRAL_API_KEY attiva
 * la verifica del contenuto; V6_OCR_ENDPOINT la punta qui. */
const RESP_TSA = Buffer.from([0x30, 0x05, 0x30, 0x03, 0x02, 0x01, 0x00]);
const ocrSrv = require('http').createServer((rq, rs) => {
  rq.resume();
  rq.on('end', () => {
    if (rq.url && rq.url.startsWith('/tsa')) {
      rs.setHeader('Content-Type', 'application/timestamp-reply');
      rs.end(RESP_TSA);
      return;
    }
    rs.setHeader('Content-Type', 'application/json');
    rs.end(JSON.stringify({ pages: [{ markdown: 'VISURA CAMERALE — ROSSI COSTRUZIONI SRL — depositata il 12/03/2099 — P.IVA 01234567890' }] }));
  });
});
ocrSrv.listen(4199);

/* TSA finta (spec report v4 P1.2: il report esce SOLO con marca temporale):
 * risponde un TimeStampResp minimale valido (status granted, 6 byte DER).
 * Il server la usa per la marca temporale del report di due diligence. */
process.env.V6_TSA_URL = 'http://127.0.0.1:4199/tsa';
process.env.MISTRAL_API_KEY = 'chiave-ocr-test';
process.env.V6_OCR_ENDPOINT = 'http://127.0.0.1:4199/ocr';
process.env.V6_OCR_LOCAL = 'off';
process.env.V6_NORME_INGEST_TOKEN = 'norme-e2e-token';

const srv = spawn(process.execPath, ['server/server.js'], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });

function req(method, path, body, token, extraHeaders) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = require('http').request({
      host: '127.0.0.1', port: 4100, path, method,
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
    console.error('FAIL: ' + msg + '\nlog:\n' + log.slice(-2500));
    srv.kill();
    process.exit(1);
  }
  passati++;
  console.log('ok ' + msg);
}

(async () => {
  await new Promise((r) => setTimeout(r, 1200));

  /* [A] Server su */
  const health = await req('GET', '/api/health');
  assert(health.status === 200 && health.json().ok, 'server su e health ok');
  assert(health.json().mirror && typeof health.json().mirror.attivo === 'boolean' && 'erroriUltimaOra' in health.json().mirror,
    'health espone il riepilogo del mirror (durabilita osservabile)');

  /* [A2] Sicurezza P1: header su tutte le risposte. */
  const home = await req('GET', '/');
  assert(home.status === 200 && /default-src 'self'/.test(home.hdr['content-security-policy'] || '')
    && home.hdr['x-frame-options'] === 'DENY' && home.hdr['x-content-type-options'] === 'nosniff',
    'header di sicurezza su GET /: CSP, X-Frame-Options DENY, nosniff');
  assert(/frame-ancestors 'none'/.test(home.hdr['content-security-policy'] || '')
    && /object-src 'none'/.test(home.hdr['content-security-policy'] || ''), 'CSP completa (anti-clickjacking, oggetti vietati)');
  assert(!health.hdr['content-security-policy'] && health.hdr['x-content-type-options'] === 'nosniff'
    && health.hdr['referrer-policy'] === 'strict-origin-when-cross-origin', 'API JSON: nosniff e Referrer-Policy, senza CSP html');

  /* [B] Gestione: login, libreria modelli e revisione professionale */
  const noTok = await req('GET', '/api/app/gestione/documenti');
  assert(noTok.status === 401, 'gestione senza token -> 401');

  const badLogin = await req('POST', '/api/app/login', { method: 'code', code: 'sbagliato' });
  assert(badLogin.status === 401, 'login con codice sbagliato -> 401');
  const login = await req('POST', '/api/app/login', { method: 'code', code: 'codice-test' });
  assert(login.status === 200 && login.json().token && login.json().ruolo === 'operatore', 'login con codice -> token operatore');
  const tok = login.json().token;

  const pdf = Buffer.from('%PDF-1.4 e2e-modello').toString('base64');
  const up = await req('POST', '/api/app/gestione/modelli', { name: 'Preventivo-e2e.pdf', pdfBase64: pdf }, tok);
  assert(up.status === 200 && up.json().modello && up.json().modello.stato === 'bozza' && up.json().modello.revisione === null,
    'upload modello -> meta con stato bozza e nessun parere');
  const modelloId = up.json().modello.id;

  /* [B-P2] Cifratura a riposo: i PDF della libreria non stanno in chiaro su disco. */
  const persistE2e = require('../server/store-persist.js');
  const modelloSuDisco = persistE2e.percorso('v6-sign-modello-' + modelloId + '.pdf');
  assert(fs.existsSync(modelloSuDisco) && fs.readFileSync(modelloSuDisco).subarray(0, 6).toString('ascii') === 'V6ENC1',
    'libreria: il PDF del modello e cifrato su disco (V6ENC1, AES-256-GCM)');
  const qrLib = await req('GET', '/qrcode-generator.js');
  assert(qrLib.status === 200 && qrLib.buf.toString('utf8').includes('qrcode'), 'vendor QR code servito localmente (nessuna CDN, coerente con la CSP)');

  const list1 = await req('GET', '/api/app/gestione/modelli', null, tok);
  assert(list1.status === 200 && list1.json().modelli.length === 1 && list1.json().modelli[0].id === modelloId,
    'lista modelli contiene il modello');

  const get = await req('GET', '/api/app/gestione/modelli/' + modelloId, null, tok);
  assert(get.status === 200 && get.buf.slice(0, 5).toString() === '%PDF-', 'download modello restituisce il PDF');

  const revNoNome = await req('POST', '/api/app/gestione/modelli/' + modelloId + '/revisione', { esito: 'approvato', ruolo: 'avvocato' }, tok);
  assert(revNoNome.status === 400, 'revisione senza nome del professionista -> 400');

  const revNo = await req('POST', '/api/app/gestione/modelli/' + modelloId + '/revisione',
    { esito: 'modifiche', ruolo: 'commercialista', nome: 'Marco Gialli', note: 'Cambiare la clausola 4' }, tok);
  assert(revNo.status === 200 && revNo.json().modello.stato === 'bozza' && revNo.json().modello.revisione.esito === 'modifiche',
    'revisione con esito modifiche -> resta bozza con parere tracciato');

  const revOk = await req('POST', '/api/app/gestione/modelli/' + modelloId + '/revisione',
    { esito: 'approvato', ruolo: 'avvocato', nome: 'Carla Neri', note: 'Conforme' }, tok);
  assert(revOk.status === 200 && revOk.json().modello.stato === 'approvato' && revOk.json().modello.revisione.ruolo === 'avvocato'
    && revOk.json().modello.revisione.nome === 'Carla Neri' && typeof revOk.json().modello.revisione.il === 'number',
    'revisione approvata -> modello approvato con chi, ruolo e data');

  const list2 = await req('GET', '/api/app/gestione/modelli', null, tok);
  const inLista = list2.json().modelli.find((m) => m.id === modelloId);
  assert(inLista && inLista.stato === 'approvato' && inLista.revisione && inLista.revisione.note === 'Conforme',
    'lista modelli espone stato e parere (dato per i KPI)');

  const revMissing = await req('POST', '/api/app/gestione/modelli/ffffffff/revisione', { ruolo: 'avvocato', nome: 'Chiunque' }, tok);
  assert(revMissing.status === 400, 'revisione di modello inesistente -> 400');

  const reUp = await req('POST', '/api/app/gestione/modelli', { name: 'Preventivo-e2e-v2.pdf', pdfBase64: pdf }, tok);
  assert(reUp.status === 200 && reUp.json().modello.id !== modelloId && reUp.json().modello.stato === 'bozza' && reUp.json().modello.revisione === null,
    'nuovo upload dello stesso PDF -> nuovo modello, nasce bozza senza parere');
  const list3 = await req('GET', '/api/app/gestione/modelli', null, tok);
  const vecchio = list3.json().modelli.find((m) => m.id === modelloId);
  const nuovo = list3.json().modelli.find((m) => m.id === reUp.json().modello.id);
  assert(vecchio && vecchio.stato === 'approvato' && nuovo && nuovo.stato === 'bozza',
    'il parere resta sul modello revisionato: il nuovo byte deve ripartire da bozza');

  const docs = await req('GET', '/api/app/gestione/documenti', null, tok);
  assert(docs.status === 200 && Array.isArray(docs.json().documenti) && docs.json().documenti.every((d) => typeof d.tsaOk === 'boolean'),
    'lista documenti -> array con lo stato della marca temporale (tsaOk)');
  const fin404 = await req('GET', '/api/app/gestione/documenti/' + 'f'.repeat(64) + '/final', null, tok);
  assert(fin404.status === 404, 'finale di sha sconosciuto -> 404');

  /* [B2] Spinta al professionista: registro, push, portale a token e parere */
  const profBad = await req('POST', '/api/app/gestione/professionisti', { nome: 'X', ruolo: 'avvocato', email: 'c@studio.it' }, tok);
  assert(profBad.status === 400, 'professionista non valido -> 400');
  const profAdd = await req('POST', '/api/app/gestione/professionisti',
    { nome: 'Carla Neri', ruolo: 'avvocato', email: 'carla@studio.it', categorie: ['contratti'] }, tok);
  assert(profAdd.status === 200 && profAdd.json().professionista && profAdd.json().professionista.id, 'professionista aggiunto al registro');
  const profId = profAdd.json().professionista.id;
  const profList = await req('GET', '/api/app/gestione/professionisti', null, tok);
  assert(profList.status === 200 && profList.json().professionisti.length === 1, 'lista professionisti');

  /* Servizio di revisione: parte non attivo, la spinta e bloccata (403). */
  const servLeggi = await req('GET', '/api/app/gestione/servizio-revisione', null, tok);
  assert(servLeggi.status === 200 && servLeggi.json().attivo === false && servLeggi.json().prezzi
    && servLeggi.json().prezzi.certificata.commercialista === 90,
    'servizio revisione: parte non attivo con prezzi dei pacchetti');
  const spintaChiusa = await req('POST', '/api/app/gestione/modelli/' + modelloId + '/revisione-richiesta', { professionistaId: profId }, tok);
  assert(spintaChiusa.status === 403, 'spinta col servizio revisione non attivo -> 403');
  const servAttiva = await req('POST', '/api/app/gestione/servizio-revisione', { attivo: true }, tok);
  assert(servAttiva.status === 200 && servAttiva.json().attivo === true, 'attivazione servizio revisione');

  const spintaNoProf = await req('POST', '/api/app/gestione/modelli/' + modelloId + '/revisione-richiesta', { professionistaId: 'inventato' }, tok);
  assert(spintaNoProf.status === 400, 'spinta con professionista inesistente -> 400');
  const spinta = await req('POST', '/api/app/gestione/modelli/' + reUp.json().modello.id + '/revisione-richiesta', { professionistaId: profId }, tok);
  assert(spinta.status === 200 && spinta.json().richiesta && spinta.json().link.includes('/revisione.html?token='),
    'spinta del modello -> richiesta con link del portale (email best-effort nel sandbox)');
  const tokenPortale = /token=([a-f0-9]+)/.exec(spinta.json().link)[1];

  const leggiBad = await req('POST', '/api/revisione-esterna/leggi', { token: 'f'.repeat(48) });
  assert(leggiBad.status === 410, 'portale con token falso -> 410');
  const leggi = await req('POST', '/api/revisione-esterna/leggi', { token: tokenPortale });
  assert(leggi.status === 200 && leggi.json().modello.name === 'Preventivo-e2e-v2.pdf' && leggi.json().professionista.nome === 'Carla Neri'
    && leggi.json().pdfBase64.startsWith('JVBERi'), 'portale: token valido porta modello, professionista e PDF');
  const parereBad = await req('POST', '/api/revisione-esterna/parere', { token: 'f'.repeat(48), esito: 'approvato' });
  assert(parereBad.status === 410, 'parere con token falso -> 410');
  const parere = await req('POST', '/api/revisione-esterna/parere', { token: tokenPortale, esito: 'approvato', note: 'Conforme al modello di riferimento' });
  assert(parere.status === 200 && parere.json().stato === 'approvato', 'portale: parere approvato registrato');
  const listRev = await req('GET', '/api/app/gestione/modelli', null, tok);
  const rivisto = listRev.json().modelli.find((m) => m.id === reUp.json().modello.id);
  assert(rivisto && rivisto.stato === 'approvato' && rivisto.revisione.nome === 'Carla Neri' && rivisto.revisione.note === 'Conforme al modello di riferimento',
    'il parere del portale arriva sulla libreria con nome e note');
  const richieste = await req('GET', '/api/app/gestione/revisioni', null, tok);
  const eseguita = richieste.json().richieste.find((r) => r.stato === 'eseguita');
  assert(eseguita && eseguita.professionista.ruolo === 'avvocato', 'registro richieste: la spinta risulta eseguita col parere');
  const riuso = await req('POST', '/api/revisione-esterna/leggi', { token: tokenPortale });
  assert(riuso.status === 410, 'portale: dopo il parere il token non vale piu (monouso)');

  /* [B3] Revisione a pagamento: smistamento per tipo, pacchetto certificata
   * con correzioni dei campi e ricomposizione lato server */
  const profCom = await req('POST', '/api/app/gestione/professionisti',
    { nome: 'Marco Gialli', ruolo: 'commercialista', email: 'marco@studio.it' }, tok);
  assert(profCom.status === 200, 'secondo professionista (commercialista) nel registro');
  const { PDFDocument: PdfLibE2E } = require('../server/node_modules/pdf-lib');
  const docE2E = await PdfLibE2E.create();
  const paginaE2E = docE2E.addPage([595.28, 841.89]);
  docE2E.getForm().createTextField('clausola4').addToPage(paginaE2E);
  const pdfReale = Buffer.from(await docE2E.save()).toString('base64');
  const modCert = await req('POST', '/api/app/gestione/modelli', { name: 'Contratto-e2e.pdf', pdfBase64: pdfReale }, tok);
  assert(modCert.status === 200, 'modello reale con campi compilabili caricato');
  const spintaCom = await req('POST', '/api/app/gestione/modelli/' + modCert.json().modello.id + '/revisione-richiesta',
    { tipo: 'commercialista', pacchetto: 'certificata' }, tok);
  assert(spintaCom.status === 200 && spintaCom.json().richiesta.professionista.nome === 'Marco Gialli'
    && spintaCom.json().richiesta.pacchetto === 'certificata' && spintaCom.json().richiesta.prezzo === 90,
    'spinta: l\u2019azienda sceglie solo il tipo, il sistema smista al commercialista col pacchetto certificata (€90)');
  const spintaNoTipo = await req('POST', '/api/app/gestione/modelli/' + modCert.json().modello.id + '/revisione-richiesta', { pacchetto: 'giudizio' }, tok);
  assert(spintaNoTipo.status === 400, 'spinta senza tipo -> 400');
  const tokenCert = /token=([a-f0-9]+)/.exec(spintaCom.json().link)[1];
  const leggiCert = await req('POST', '/api/revisione-esterna/leggi', { token: tokenCert });
  assert(leggiCert.status === 200 && leggiCert.json().pacchetto === 'certificata' && leggiCert.json().prezzo === 90,
    'portale: la richiesta certificata espose pacchetto e prezzo');
  const certNoBody = await req('POST', '/api/revisione-esterna/revisione-certificata', { token: tokenCert });
  assert(certNoBody.status === 400, 'revisione certificata senza correzioni ne nota -> 400');
  const cert = await req('POST', '/api/revisione-esterna/revisione-certificata',
    { token: tokenCert, note: 'Corretta la clausola 4 secondo art. 1341 c.c.', campi: { clausola4: 'Il terminale di pagamento e ogni 30 giorni' } });
  assert(cert.status === 200 && cert.json().certificata === true && cert.json().stato === 'approvato'
    && cert.json().pdfBase64.startsWith('JVBERi') && cert.json().pdfBase64.length > pdfReale.length,
    'revisione certificata: documento ricomposto con pagina di certificazione e approvato');
  const listCert = await req('GET', '/api/app/gestione/modelli', null, tok);
  const certInLista = listCert.json().modelli.find((m) => m.id === modCert.json().modello.id);
  assert(certInLista && certInLista.stato === 'approvato' && certInLista.revisione.pacchetto === 'certificata'
    && certInLista.revisione.nome === 'Marco Gialli', 'la revisione certificata arriva in libreria con pacchetto e professionista');
  const docAgg = await req('GET', '/api/app/gestione/modelli/' + modCert.json().modello.id, null, tok);
  assert(docAgg.status === 200 && docAgg.buf.length > Buffer.from(pdfReale, 'base64').length, 'il modello ricomposto si scarica con la pagina di certificazione in piu');
  const riusoCert = await req('POST', '/api/revisione-esterna/leggi', { token: tokenCert });
  assert(riusoCert.status === 410, 'portale: dopo la revisione certificata il token non vale piu (monouso)');

  /* Servizio di revisione: disattivazione, la spinta torna bloccata. */
  const servSpegni = await req('POST', '/api/app/gestione/servizio-revisione', { attivo: false }, tok);
  assert(servSpegni.status === 200 && servSpegni.json().attivo === false, 'disattivazione servizio revisione');
  const servRileggi = await req('GET', '/api/app/gestione/servizio-revisione', null, tok);
  assert(servRileggi.status === 200 && servRileggi.json().attivo === false, 'stato del servizio persiste dopo la disattivazione');
  const spintaSpenta = await req('POST', '/api/app/gestione/modelli/' + modCert.json().modello.id + '/revisione-richiesta',
    { tipo: 'commercialista', pacchetto: 'giudizio' }, tok);
  assert(spintaSpenta.status === 403, 'spinta dopo disattivazione del servizio -> 403');

  /* [C] SaaS: envelope con partner da ambiente */
  const noKey = await req('POST', '/api/saas/v1/envelopes', {});
  assert(noKey.status === 401, 'create senza chiave -> 401');
  const badKey = await req('POST', '/api/saas/v1/envelopes', { name: 'x' }, 'v6sk_sbagliata');
  assert(badKey.status === 401, 'create con chiave sbagliata -> 401');

  const envPdf = Buffer.from('%PDF-1.4 e2e-contratto').toString('base64');
  const envBody = { name: 'Contratto Corso.pdf', pdfBase64: envPdf, signers: [{ email: 'antonio@esempio.it' }, { email: 'maria@esempio.it' }], days: 7, idempotencyKey: 'e2e-42' };
  const created = await req('POST', '/api/saas/v1/envelopes', envBody, 'v6sk_test123');
  assert(created.status === 200 && created.json().envelope && created.json().signers.length === 2,
    'create -> envelope con 2 link di firma');
  assert(created.json().signers[0].url.includes('#invito='), 'link di firma nel formato atteso');
  const envId = created.json().envelope.id;
  const envelopeSuDisco = persistE2e.percorso('v6-saas-envelope.json');
  assert(fs.readFileSync(envelopeSuDisco).subarray(0, 6).toString('ascii') === 'V6ENC1', 'saas: le envelope (token di firma) sono cifrate su disco (V6ENC1)');

  const again = await req('POST', '/api/saas/v1/envelopes', envBody, 'v6sk_test123');
  assert(again.status === 200 && again.json().idempotente === true && again.json().envelope.id === envId,
    'stessa idempotencyKey -> stessa envelope');

  const invalid = await req('POST', '/api/saas/v1/envelopes', Object.assign({}, envBody, { signers: [] }), 'v6sk_test123');
  assert(invalid.status === 400, 'create senza firmatari -> 400');

  const st = await req('GET', '/api/saas/v1/envelopes/' + envId, null, 'v6sk_test123');
  assert(st.status === 200 && st.json().envelope.status === 'in_firma', 'status -> in_firma');
  const stOther = await req('GET', '/api/saas/v1/envelopes/' + envId, null, 'v6sk_sbagliata');
  assert(stOther.status === 401, 'status con chiave non autorizzata -> 401');
  const st404 = await req('GET', '/api/saas/v1/envelopes/deadbeefdeadbeef', null, 'v6sk_test123');
  assert(st404.status === 404, 'status di envelope sconosciuta -> 404');

  /* Regressione: i bytes dell'invito devono essere disponibili per OGNI
   * firmatario (RAM + disco sotto il jti vero), non solo il primo. */
  for (const s of created.json().signers) {
    const tokInv = decodeURIComponent((/#invito=([^&]+)/.exec(s.url) || [])[1] || '');
    const aperto = await req('GET', '/api/app/invite/document?token=' + tokInv);
    assert(aperto.status === 200 && aperto.buf.slice(0, 5).toString() === '%PDF-',
      'apertura invito di ' + s.email + ' restituisce il PDF (bytes salvati per ogni firmatario)');
  }

  /* [C2] API Formanext: parti di firma via API (campi per firmatario),
   * sendInvites senza SMTP, endpoint del PDF firmato e consegna dal webhook. */
  const envSi = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Con Parti.pdf', pdfBase64: envPdf, days: 5,
    signers: [
      { email: 'antonio@esempio.it', campi: ['Ragione sociale', 'Firma'] },
      { email: 'maria@esempio.it', campi: ['Importo canone', 'Firma'] }
    ],
    idempotencyKey: 'e2e-parti-1'
  }, 'v6sk_test123');
  assert(envSi.status === 200 && envSi.json().signers[0].campi[0] === 'Ragione sociale' && envSi.json().signers[1].campi[0] === 'Importo canone',
    'create con parti: i campi tornano per ogni firmatario (parte 1 apre, parte 2 chiude)');
  const envSiId = envSi.json().envelope.id;
  const stSi = await req('GET', '/api/saas/v1/envelopes/' + envSiId, null, 'v6sk_test123');
  assert(stSi.status === 200 && stSi.json().envelope.signers[0].campi.length === 2 && stSi.json().envelope.signers[1].campi.length === 2,
    'status dell envelope a parti: i campi restano visibili per ogni firma');
  const invitoParte2 = decodeURIComponent((/#invito=([^&]+)/.exec(envSi.json().signers[1].url) || [])[1] || '');
  const presto = await req('POST', '/api/app/invite/signed', { token: invitoParte2, pdfBase64: envPdf, signedSha256: 'a'.repeat(64) });
  assert(presto.status === 409, 'gate d ordine: la parte 2 non puo firmare prima della parte 1');

  const envMista = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Mista.pdf', pdfBase64: envPdf,
    signers: [{ email: 'antonio@esempio.it', campi: ['Firma'] }, { email: 'maria@esempio.it' }],
    idempotencyKey: 'e2e-parti-2'
  }, 'v6sk_test123');
  assert(envMista.status === 400, 'parti parziali (campi su alcune parti solo) -> 400');

  const siSenzaSmtp = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Inviti.pdf', pdfBase64: envPdf, sendInvites: true,
    signers: [{ email: 'antonio@esempio.it' }], idempotencyKey: 'e2e-si-1'
  }, 'v6sk_test123');
  assert(siSenzaSmtp.status === 503, 'sendInvites senza SMTP sul server -> 503');

  const docNoKey = await req('GET', '/api/saas/v1/envelopes/' + envId + '/document');
  assert(docNoKey.status === 401, 'document senza chiave -> 401');
  const doc404 = await req('GET', '/api/saas/v1/envelopes/deadbeefdeadbeef/document', null, 'v6sk_test123');
  assert(doc404.status === 404, 'document di envelope sconosciuta -> 404');
  const doc409 = await req('GET', '/api/saas/v1/envelopes/' + envId + '/document', null, 'v6sk_test123');
  assert(doc409.status === 409, 'document prima del completamento -> 409');

  /* Ciclo firma reale su envelope a firmatario unico: invito -> firmato -> finale. */
  const { PDFDocument: PDFl0, StandardFonts: SF0 } = require('../server/node_modules/pdf-lib');
  const docSolo = await PDFl0.create();
  const pgSolo = docSolo.addPage([595.28, 841.89]);
  pgSolo.drawText('Solo', { x: 48, y: 780, size: 14, font: await docSolo.embedFont(SF0.Helvetica) });
  const pdfFirma = Buffer.from(await docSolo.save()).toString('base64');
  const envSolo = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Solo.pdf', pdfBase64: pdfFirma, days: 5,
    signers: [{ email: 'unico@esempio.it' }], idempotencyKey: 'e2e-solo-1'
  }, 'v6sk_test123');
  assert(envSolo.status === 200 && !envSolo.json().signers[0].campi, 'envelope semplice senza parti: nessun campo nella risposta (formato invariato)');
  const urlSolo = (/#invito=([^&]+)/.exec(envSolo.json().signers[0].url) || [])[1];
  const shaFirmato = require('crypto').createHash('sha256').update(Buffer.from('%PDF-1.4 e2e-firmato-a')).digest('hex');
  const signed = await req('POST', '/api/app/invite/signed', { token: urlSolo, pdfBase64: pdfFirma, signedSha256: shaFirmato, answers: {}, signs: [] });
  assert(signed.status === 200 && signed.json().finaleInCorso === true && signed.json().finalReady === false, 'firma del firmatario unico -> 200 immediato con assemblaggio in corso (niente attesa bloccante)');
  let completaBg = false;
  for (let i = 0; i < 40 && !completaBg; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const stBg = await req('GET', '/api/saas/v1/envelopes/' + envSolo.json().envelope.id, null, 'v6sk_test123');
    completaBg = stBg.status === 200 && stBg.json().envelope.status === 'completa';
  }
  assert(completaBg, 'assemblaggio in background -> envelope completa poco dopo la risposta');
  const stE2 = await req('GET', '/api/saas/v1/envelopes/' + envSolo.json().envelope.id, null, 'v6sk_test123');
  assert(stE2.status === 200 && stE2.json().envelope.status === 'completa', 'status dopo la firma -> completa');
  /* Identificazione delle parti: ispezione dei campi del PDF e validazione
   * alla create. PDF reale con campi AcroForm generati qui con pdf-lib. */
  const { PDFDocument: PDFl, StandardFonts: SF } = require('../server/node_modules/pdf-lib');
  const docCampi = await PDFl.create();
  const pgCampi = docCampi.addPage([595.28, 841.89]);
  const fCampi = await docCampi.embedFont(SF.Helvetica);
  pgCampi.drawText('Contratto', { x: 48, y: 780, size: 14, font: fCampi });
  const formCampi = docCampi.getForm();
  formCampi.createTextField('Ragione sociale').addToPage(pgCampi, { x: 48, y: 700, width: 300, height: 24 });
  formCampi.createTextField('Importo canone').addToPage(pgCampi, { x: 48, y: 660, width: 300, height: 24 });
  formCampi.createTextField('Firma').addToPage(pgCampi, { x: 48, y: 620, width: 200, height: 24 });
  const pdfCampi = Buffer.from(await docCampi.save()).toString('base64');

  const ispezione = await req('POST', '/api/saas/v1/pdf/campi', { pdfBase64: pdfCampi }, 'v6sk_test123');
  assert(ispezione.status === 200 && ispezione.json().ok
    && ispezione.json().campi.some((c) => c.nome === 'Ragione sociale' && c.tipo === 'testo')
    && ispezione.json().campi.some((c) => c.nome === 'Importo canone' && c.tipo === 'testo'),
    'ispezione campi: la piattaforma vede i nomi esatti dei campi del PDF');
  const ispezioneNoKey = await req('POST', '/api/saas/v1/pdf/campi', { pdfBase64: pdfCampi });
  assert(ispezioneNoKey.status === 401, 'ispezione campi senza chiave -> 401');
  const ispezioneSpazzatura = await req('POST', '/api/saas/v1/pdf/campi', { pdfBase64: Buffer.from('%PDF-junk').toString('base64') }, 'v6sk_test123');
  assert(ispezioneSpazzatura.status === 400, 'ispezione campi con PDF illeggibile -> 400');

  const partiBrutte = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Parti Sbagliate.pdf', pdfBase64: pdfCampi,
    signers: [{ email: 'antonio@esempio.it', campi: ['Campo Inesistente'] }, { email: 'maria@esempio.it', campi: ['Firma'] }],
    idempotencyKey: 'e2e-parti-3'
  }, 'v6sk_test123');
  assert(partiBrutte.status === 400 && /Campo non presente nel PDF/.test(partiBrutte.json().error || ''),
    'create con campo inesistente nel PDF -> 400 con il nome del campo');

  const partiBuone = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Parti Vere.pdf', pdfBase64: pdfCampi, days: 5,
    signers: [
      { email: 'antonio@esempio.it', campi: ['Ragione sociale', 'Firma'] },
      { email: 'maria@esempio.it', campi: ['Importo canone', 'Firma'] }
    ],
    idempotencyKey: 'e2e-parti-4'
  }, 'v6sk_test123');
  assert(partiBuone.status === 200 && partiBuone.json().signers[0].campi[0] === 'Ragione sociale',
    'create con parti su campi reali del PDF -> 200');

  /* Mappatura salvata: le parti si definiscono UNA volta e restano legate al
   * PDF; dopo, alla create bastano i firmatari in ordine. */
  const mappa = await req('POST', '/api/saas/v1/pdf/parti', {
    pdfBase64: pdfCampi,
    parti: [
      { campi: ['Ragione sociale', 'Firma'] },
      { campi: ['Importo canone', 'Firma'] }
    ]
  }, 'v6sk_test123');
  assert(mappa.status === 200 && mappa.json().ok && mappa.json().numeroParti === 2 && /^[a-f0-9]{64}$/.test(mappa.json().docSha256),
    'mappatura parti salvata e legata all impronta del PDF');
  const mappaBrutta = await req('POST', '/api/saas/v1/pdf/parti', {
    pdfBase64: pdfCampi,
    parti: [{ campi: ['Campo Inesistente'] }, { campi: ['Firma'] }]
  }, 'v6sk_test123');
  assert(mappaBrutta.status === 400, 'mappatura con campo inesistente -> 400');
  const mappaGet = await req('GET', '/api/saas/v1/pdf/parti?docSha256=' + mappa.json().docSha256, null, 'v6sk_test123');
  assert(mappaGet.status === 200 && mappaGet.json().numeroParti === 2, 'rilettura della mappatura salvata');
  const mappa404 = await req('GET', '/api/saas/v1/pdf/parti?docSha256=' + 'b'.repeat(64), null, 'v6sk_test123');
  assert(mappa404.status === 404, 'mappatura di un PDF mai mappato -> 404');

  const envDaMappa = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Da Mappa.pdf', pdfBase64: pdfCampi, days: 5,
    signers: [{ email: 'luca@esempio.it' }, { email: 'anna@esempio.it' }],
    idempotencyKey: 'e2e-mappa-1'
  }, 'v6sk_test123');
  assert(envDaMappa.status === 200
    && envDaMappa.json().signers[0].campi[0] === 'Ragione sociale'
    && envDaMappa.json().signers[1].campi[0] === 'Importo canone',
    'create con il modello mappato: solo firmatari, i campi si applicano da soli in ordine');
  const envDaMappa1 = await req('POST', '/api/saas/v1/envelopes', {
    name: 'Da Mappa 1.pdf', pdfBase64: pdfCampi,
    signers: [{ email: 'soloio@esempio.it' }],
    idempotencyKey: 'e2e-mappa-2'
  }, 'v6sk_test123');
  assert(envDaMappa1.status === 400 && /2 parti salvate/.test(envDaMappa1.json().error || ''),
    'modello mappato a 2 parti con 1 firmatario -> 400 con il numero giusto');

  const docOk = await req('GET', '/api/saas/v1/envelopes/' + envSolo.json().envelope.id + '/document', null, 'v6sk_test123');
  assert(docOk.status === 200 && docOk.buf.slice(0, 5).toString() === '%PDF-'
    && /application\/pdf/.test(docOk.hdr['content-type'] || '')
    && /attachment/.test(docOk.hdr['content-disposition'] || ''),
    'document dopo il completamento -> PDF firmato con Content-Disposition');

  /* [D] Registrazione self-service, piano gratuito, cambio piano, revoca */
  const page = await req('GET', '/partner.html');
  assert(page.status === 200 && page.buf.toString('utf8').includes('Sign as a Service'), 'pagina /partner.html servita');

  const mypage = await req('GET', '/myv6sign');
  assert(mypage.status === 200 && mypage.buf.toString('utf8').includes('My V6 Sign') && mypage.buf.toString('utf8').includes('Attiva il piano gratuito'), 'accesso aziende /myv6sign servito (login + registrazione)');

  /* V6 Attend montato in server.js (le pagine canoniche stanno su Impresa,
 * qui ci sono i dati API e le pagine di riserva). */
  const attPagina = await req('GET', '/dashboard-attend');
  assert(attPagina.status === 200 && attPagina.buf.toString('utf8').toLowerCase().includes('attend'), 'V6 Attend: pagina di riserva /dashboard-attend servita dal server unificato');
  const attApi = await req('GET', '/api/v1/attend/dashboard');
  assert(attApi.status === 401 && attApi.json() && /chiave|api/i.test(JSON.stringify(attApi.json())), 'V6 Attend: API /api/v1/attend/dashboard raggiungibile (401 senza chiave, non 404)');
  const tema = await req('GET', '/v6sign-enterprise.css');
  assert(tema.status === 200 && tema.buf.toString('utf8').includes('#screen-gestione'), 'tema enterprise della Gestione servito');

  const dash = await req('GET', '/dashboard');
  assert(dash.status === 200 && dash.buf.toString('utf8').includes('Dashboard aziendale') && dash.buf.toString('utf8').includes('v6-sign-access-token'), 'dashboard dedicata /dashboard servita (solo V6 Sign, con token guard)');

  /* UI enterprise: onboarding cliccabile, stati vuoti con azione, errori umani. */
  const dashHtml = dash.buf.toString('utf8');
  assert(dashHtml.includes('data-onboard-vai') && dashHtml.includes('onboard-invia'), 'onboarding in dashboard: passi cliccabili verso libreria/servizio e invio diretto');
  assert(dashHtml.includes('vuoto-card') && dashHtml.includes('data-nuovo-doc') && dashHtml.includes('data-scegli-modello') && dashHtml.includes('data-crea-api'), 'stati vuoti con azione (libreria, documenti, chiavi API)');
  assert(dashHtml.includes('function msgUmano') && dashHtml.includes('msgUmano(err.message)'), 'errori tradotti in azioni (msgUmano) in dashboard');
  assert(dashHtml.includes('body.menu-aperto') && dashHtml.includes('max-width: 720px'), 'mobile: blocco scroll col menu aperto e regole touch');
  const myHtml = mypage.buf.toString('utf8');
  assert(myHtml.includes('function msgUmano') && myHtml.includes('Codice errato o scaduto'), 'errori di accesso tradotti in My V6 Sign');
  assert(myHtml.includes('m-totp') && myHtml.includes('entra-totp') && myHtml.includes('codice-totp')
    && myHtml.includes("method: 'totp'"), 'accesso con app authenticator (TOTP) in My V6 Sign');
  assert(myHtml.includes('totp-email'), 'login email My V6 Sign: campo opzionale per il codice authenticator (2FA)');
  const dashRev = dash.buf.toString('utf8');
  assert(dashRev.includes('sys-revoca') && dashRev.includes('revoca-sessioni'), 'bottone esci da tutti i dispositivi in dashboard (console sistema)');
  assert(dashRev.includes('caricaTotp') && dashRev.includes('totp-widget') && dashRev.includes('Audit di sistema'),
    'dashboard: widget 2FA con QR code e blocco audit di sistema');
  const partnerTema = await req('GET', '/partner.html');
  assert(partnerTema.status === 200 && partnerTema.buf.toString('utf8').includes('#0c0a23'), 'tema enterprise indigo/oro anche su /partner.html');
  const rev = await req('GET', '/revisione.html');
  assert(rev.status === 200 && rev.buf.toString('utf8').includes('oro-vivo'), 'brand V6 Sign allineato sul portale professionista');

  const mie1 = await req('GET', '/api/app/gestione/le-mie-api', null, tok);
  assert(mie1.status === 200 && Array.isArray(mie1.json().mie) && mie1.json().email === 'denis@e2e.it', 'le-mie-api: le API dell\u2019azienda che ha effettuato l\u2019accesso (non il registro generale)');
  const creaApi = await req('POST', '/api/app/gestione/le-mie-api', { azienda: 'V6 Impresa E2E' }, tok);
  assert(creaApi.status === 200 && creaApi.json().apiKey.startsWith('v6sk_') && creaApi.json().webhookSecret.startsWith('v6wh_'), 'l\u2019azienda crea la propria chiave API dalla dashboard (chiavi in chiaro una sola volta)');
  const mie2 = await req('GET', '/api/app/gestione/le-mie-api', null, tok);
  const miaChiave = (mie2.json().mie || []).find((p) => p.partnerId === creaApi.json().partnerId);
  assert(!!miaChiave && miaChiave.uso && miaChiave.uso.settimana.limite === 2 && miaChiave.uso.firmatariMax === 1, 'la chiave propria compare con piano gratuito (2 envelope/settimana, 1 firmatario)');
  const creaApi2 = await req('POST', '/api/app/gestione/le-mie-api', { azienda: 'V6 Impresa E2E 2' }, tok);
  assert(creaApi2.status === 200, 'seconda chiave API gratuita -> ok (massimo 2)');
  const mie2b = await req('GET', '/api/app/gestione/le-mie-api', null, tok);
  assert(mie2b.json().mie.length === 2 && mie2b.json().quota && mie2b.json().quota.piano === 'gratuita' && mie2b.json().quota.settimana.limite === 2,
    'la quota aziendale compare e vale per tutte le chiavi (chiavi API + menu insieme)');
  const creaApi3 = await req('POST', '/api/app/gestione/le-mie-api', { azienda: 'V6 Impresa E2E 3' }, tok);
  assert(creaApi3.status === 403, 'terza chiave gratuita -> 403 tetto di 2 chiavi');
  const inviaBad = await req('POST', '/api/app/gestione/documenti/invia', { nome: 'x.pdf', pdfBase64: 'junk', parti: [{ email: 'non-valida', campi: ['firma'] }] }, tok);
  assert(inviaBad.status === 400 || inviaBad.status === 503, 'invia documento dalla dashboard: input non valido o email non configurata rifiutato (' + inviaBad.status + ')');

  /* Depositi certificati (data certa): dashboard gestore/azienda. Il
   * documento scaricato porta il certificato unito in coda: serve un PDF
   * reale (pdf-lib), un file finto viene servito intatto senza certificato. */
  const { PDFDocument: PDFlDep, StandardFonts: SFD } = require('../server/node_modules/pdf-lib');
  const docDep = await PDFlDep.create();
  const pgDep = docDep.addPage([595.28, 841.89]);
  pgDep.drawText('Deposito e2e', { x: 48, y: 780, size: 14, font: await docDep.embedFont(SFD.Helvetica) });
  const depPdf = Buffer.from(await docDep.save()).toString('base64');
  const dep1 = await req('POST', '/api/app/gestione/depositi', { nome: 'contratto-firmato.pdf', pdfBase64: depPdf }, tok);
  assert(dep1.status === 200 && dep1.json().deposito.cid.startsWith('V6D-') && dep1.json().deposito.sha256.length === 64,
    'deposito: la dashboard crea il deposito con cid V6D- e impronta sha256');
  const depDoc = await req('GET', '/api/app/gestione/depositi/' + dep1.json().deposito.id + '/documento', null, tok);
  const depOrig = Buffer.from(depPdf, 'base64');
  const depOrigPagine = PDFlDep ? (await PDFlDep.load(depOrig)).getPageCount() : 0;
  const depCombPagine = PDFlDep && depDoc.status === 200 ? (await PDFlDep.load(depDoc.buf)).getPageCount() : -1;
  assert(depDoc.status === 200 && depDoc.buf.subarray(0, 5).toString() === '%PDF-' && depCombPagine === depOrigPagine + 1,
    'deposito: il documento scaricato porta il certificato unito in coda (originale + pagina certificato)');
  const depCert = await req('GET', '/api/app/gestione/depositi/' + dep1.json().deposito.id + '/certificato', null, tok);
  assert(depCert.status === 200 && depCert.hdr['content-type'] === 'application/pdf' && depCert.buf.subarray(0, 5).toString() === '%PDF-',
    'deposito: certificato PDF scaricabile dalla dashboard');
  const depNope = await req('GET', '/api/app/gestione/depositi/inventato/certificato', null, tok);
  assert(depNope.status === 404, 'deposito: certificato di deposito inesistente -> 404');

  /* Verifica pubblica del certificato (pagina di arrivo del QR). */
  const verDep = await req('GET', '/api/verifica/' + dep1.json().deposito.cid);
  assert(verDep.status === 200 && verDep.json().ok && verDep.json().tipo === 'deposito'
    && verDep.json().hash === dep1.json().deposito.sha256 && typeof verDep.json().tsa === 'object'
    && !JSON.stringify(verDep.json()).includes('tsr'),
    'verifica pubblica: il certificato di deposito mostra tipo, impronta e stato marca (senza il token TSA)');
  const verPag = await req('GET', '/verifica/' + dep1.json().deposito.cid);
  assert(verPag.status === 200 && verPag.hdr['content-type'].includes('text/html') && verPag.buf.toString('utf8').includes('Verifica del certificato'),
    'verifica pubblica: la pagina /verifica/<cid> e servita con la grafica V6 Sign');
  const verNope = await req('GET', '/api/verifica/V6D-20990101-FFFF');
  assert(verNope.status === 404, 'verifica pubblica: certificato sconosciuto -> 404');
  const verBad = await req('GET', '/api/verifica/' + '%20');
  assert(verBad.status === 400 || verBad.status === 404, 'verifica pubblica: numero certificato malformato rifiutato');

  const bad = await req('POST', '/api/saas/v1/registrazione', { azienda: 'X', email: 'nope' });
  assert(bad.status === 400, 'registrazione non valida -> 400');
  const reg = await req('POST', '/api/saas/v1/registrazione',
    { azienda: 'Formanext E2E S.r.l.', email: 'api@formanext-e2e.it', callbackUrl: 'https://lms.formanext-e2e.it/hook' });
  assert(reg.status === 200 && reg.json().ok && reg.json().chiavi === 'da_attivare' && !reg.json().apiKey && !reg.json().webhookSecret,
    'registrazione -> account creato SENZA chiavi (si attivano dalla dashboard aziendale)');
  assert(reg.json().piano === 'gratuita', 'registrazione -> piano gratuito di default');
  const partnerId = reg.json().partnerId;

  /* Attivazione: il titolare entra dalla sua dashboard (login via email) e
   * chiede le chiavi nella sezione Le mie API: stesso partnerId, nessun
   * doppione, chiavi mostrate una sola volta. */
  const codForma = await req('POST', '/api/app/login/email', { email: 'api@formanext-e2e.it' }, null, { 'x-forwarded-for': '10.9.9.3' });
  assert(codForma.status === 200 && /^\d{6}$/.test(codForma.json().code || ''), 'richiesta codice per azienda appena registrata (senza chiavi) -> codice emesso');
  const loginForma = await req('POST', '/api/app/login', { method: 'email', email: 'api@formanext-e2e.it', code: codForma.json().code });
  assert(loginForma.status === 200 && loginForma.json().token, 'login azienda appena registrata -> token');
  const attiva = await req('POST', '/api/app/gestione/le-mie-api', { azienda: 'Formanext E2E S.r.l.' }, loginForma.json().token);
  assert(attiva.status === 200 && attiva.json().apiKey.startsWith('v6sk_') && attiva.json().webhookSecret.startsWith('v6wh_')
    && attiva.json().partnerId === partnerId,
    'attivazione dalla dashboard -> chiavi v6sk_/v6wh_ una sola volta e STESSO partnerId (nessun doppione)');
  const apiKey = attiva.json().apiKey;
  const mieForma = await req('GET', '/api/app/gestione/le-mie-api', null, loginForma.json().token);
  assert(mieForma.status === 200 && (mieForma.json().mie || []).some((p) => p.partnerId === partnerId && p.chiaviAttive === true && (p.chiave || '').startsWith('v6sk_')),
    'le-mie-api dopo attivazione: record con chiaviAttive e chiave mascherata');

  /* Depositi certificati via API SaaS: deposito del partner + isolamento tenant. */
  const depSaaS = await req('POST', '/api/saas/v1/depositi', { nome: 'da-piattaforma.pdf', pdfBase64: envPdf }, apiKey);
  assert(depSaaS.status === 200 && depSaaS.json().deposito.cid.startsWith('V6D-')
    && Buffer.from(depSaaS.json().certificato, 'base64').subarray(0, 5).toString() === '%PDF-',
    'deposito: API SaaS crea il deposito del partner e ritorna il certificato base64');
  const depSAList = await req('GET', '/api/saas/v1/depositi', null, apiKey);
  assert(depSAList.status === 200 && depSAList.json().depositi.length === 1, 'deposito: la lista SaaS contiene solo i depositi del partner');
  const depSAFurto = await req('GET', '/api/saas/v1/depositi/' + dep1.json().deposito.id, null, apiKey);
  assert(depSAFurto.status === 404, 'deposito: il deposito di un altro tenant non esiste per il partner (404)');
  const depDopo = await req('GET', '/api/app/gestione/depositi', null, tok);
  assert(depDopo.status === 200 && depDopo.json().miei.length === 1 && depDopo.json().registro.length === 2,
    'deposito: la dashboard distingue miei/registro (il deposito SaaS sta solo nel registro)');

  /* Lotto di depositi: attesta l'ARRIVO di piu' file insieme con un solo
   * certificato (elenco nome/dimensione/SHA-256 per file, manifesto in
   * catena). Il server conserva solo il manifesto: niente download
   * "documento" per un lotto. */
  const pdfjs = require('../server/node_modules/pdfjs-dist/legacy/build/pdf.js');
  async function testoPdf(buf) {
    const d = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
    let out = '';
    for (let i = 1; i <= d.numPages; i++) {
      const tc = await (await d.getPage(i)).getTextContent();
      out += tc.items.map((x) => x.str).join(' ') + '\n';
    }
    return out;
  }
  const lottoRes = await req('POST', '/api/app/gestione/depositi-lotto', {
    nome: 'Lotto e2e', dichiarati: 4, note: 'invio del commercialista',
    files: [
      { nome: 'contratto.pdf', pdfBase64: depPdf },
      { nome: 'allegato.docx', pdfBase64: Buffer.from('contenuto word').toString('base64') },
      { nome: 'foglio.xlsx', pdfBase64: Buffer.from('contenuto excel').toString('base64') }
    ]
  }, tok);
  assert(lottoRes.status === 200 && lottoRes.json().lotto && lottoRes.json().lotto.tipo === 'lotto'
    && lottoRes.json().lotto.cid.startsWith('V6L-') && lottoRes.json().lotto.fileCount === 3,
    'lotto: la dashboard certifica 3 file in un solo atto con cid V6L-');
  const lottoZero = await req('POST', '/api/app/gestione/depositi-lotto', { nome: 'vuoto', files: [] }, tok);
  assert(lottoZero.status === 400, 'lotto senza file -> 400');
  const lottoNoTok = await req('POST', '/api/app/gestione/depositi-lotto', { files: [{ nome: 'x.pdf', pdfBase64: depPdf }] });
  assert(lottoNoTok.status === 401, 'lotto senza token -> 401');
  const listaConLotto = await req('GET', '/api/app/gestione/depositi', null, tok);
  const voceLotto = (listaConLotto.json().miei || []).find((d) => d.tipo === 'lotto');
  assert(voceLotto && voceLotto.fileCount === 3 && voceLotto.dichiarati === 4,
    'lotto: la lista depositi mostra il lotto con file ricevuti e dichiarati');
  const lottoDoc = await req('GET', '/api/app/gestione/depositi/' + lottoRes.json().lotto.id + '/documento', null, tok);
  assert(lottoDoc.status === 400, 'lotto: download "documento" -> 400 (il server conserva solo il manifesto)');
  const lottoCert = await req('GET', '/api/app/gestione/depositi-lotto/' + lottoRes.json().lotto.id + '/certificato', null, tok);
  const lottoCertTesto = lottoCert.status === 200 ? await testoPdf(lottoCert.buf) : '';
  assert(lottoCert.status === 200 && lottoCert.buf.subarray(0, 5).toString() === '%PDF-'
    && lottoCertTesto.includes('Certificato di ricevimento') && lottoCertTesto.includes('contratto.pdf')
    && lottoCertTesto.includes('allegato.docx') && lottoCertTesto.includes('foglio.xlsx'),
    'lotto: il certificato elenca ogni file con nome e hash (stessa grafica dei certificati V6 Sign)');
  assert(lottoCertTesto.includes('ATTENZIONE') && lottoCertTesto.includes('dichiarato non corrisponde'),
    'lotto: dichiarati (4) diverso da ricevuti (3) -> il certificato lo evidenzia');
  const lottoCertNope = await req('GET', '/api/app/gestione/depositi-lotto/inventato/certificato', null, tok);
  assert(lottoCertNope.status === 404, 'lotto: certificato di lotto inesistente -> 404');
  const verLotto = await req('GET', '/api/verifica/' + lottoRes.json().lotto.cid);
  assert(verLotto.status === 200 && verLotto.json().ok && verLotto.json().hash === lottoRes.json().lotto.sha256,
    'lotto: la verifica pubblica mostra l\'impronta del manifesto');

  /* Auto-firma dalla dashboard: l'azienda firma subito il documento del
   * wizard (senza inviti): il server appone le firme, la pagina di
   * certificato e registra il certificato nel registro pubblico. */
  const autoNoTok = await req('POST', '/api/app/gestione/documenti/auto-firma', { pdfBase64: depPdf, firme: [{ p: 0, x: 100, y: 100, w: 150, h: 50 }] });
  assert(autoNoTok.status === 401, 'auto-firma senza token -> 401');
  const docAuto = await PDFlDep.create();
  const pgAuto = docAuto.addPage([595.28, 841.89]);
  pgAuto.drawText('Contratto auto-firma e2e', { x: 48, y: 780, size: 14, font: await docAuto.embedFont(SFD.Helvetica) });
  const autoPdf = Buffer.from(await docAuto.save()).toString('base64');
  const autoNoAree = await req('POST', '/api/app/gestione/documenti/auto-firma', { pdfBase64: autoPdf, firme: [] }, tok);
  assert(autoNoAree.status === 400, 'auto-firma senza aree firma -> 400');
  const autoNoFirma = await req('POST', '/api/app/gestione/documenti/auto-firma', { pdfBase64: autoPdf, firme: [{ p: 0, x: 100, y: 680, w: 150, h: 50 }] }, tok);
  assert(autoNoFirma.status === 400, 'auto-firma senza firma disegnata e senza campione -> 400');
  const autoBadPng = await req('POST', '/api/app/gestione/documenti/auto-firma',
    { pdfBase64: autoPdf, firme: [{ p: 0, x: 100, y: 680, w: 150, h: 50 }], firmaPngBase64: Buffer.from('non-un-png').toString('base64') }, tok);
  assert(autoBadPng.status === 400, 'auto-firma con PNG non valido -> 400');
  const autoBadPdf = await req('POST', '/api/app/gestione/documenti/auto-firma',
    { pdfBase64: Buffer.from('%PDF- corrotto non apribile').toString('base64'), firme: [{ p: 0, x: 100, y: 680, w: 150, h: 50 }], campione: 'firma' }, tok);
  assert(autoBadPdf.status === 400, 'auto-firma con PDF non apribile -> 400');
  const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const autoOk = await req('POST', '/api/app/gestione/documenti/auto-firma', {
    nome: 'contratto-auto.pdf', codice: 'V6-E2E-AUTO',
    pdfBase64: autoPdf,
    firme: [{ p: 0, x: 100, y: 680, w: 150, h: 50 }, { p: 0, x: 100, y: 600, w: 150, h: 50 }],
    firmaPngBase64: PNG_1PX
  }, tok);
  const autoOkPdf = autoOk.status === 200 ? Buffer.from(autoOk.json().pdfBase64, 'base64') : null;
  const autoOkTesto = autoOkPdf ? await testoPdf(autoOkPdf) : '';
  assert(autoOk.status === 200 && autoOk.json().cid && String(autoOk.json().cid).startsWith('V6S-')
    && autoOk.json().areeFirmate === 2 && autoOkPdf && autoOkPdf.subarray(0, 5).toString() === '%PDF-',
    'auto-firma: 2 aree firmate in un colpo, PDF firmato con cid di certificato');
  assert(autoOkPdf && (await PDFlDep.load(autoOkPdf)).getPageCount() === 2,
    'auto-firma: il PDF finale porta la pagina di certificato in coda');
  assert(autoOkTesto.includes('Certificato delle evidenze di firma') && autoOkTesto.includes('denis@e2e.it')
    && autoOkTesto.includes('V6-E2E-AUTO') && autoOkTesto.includes('MARCA TEMPORALE'),
    'auto-firma: il certificato riporta firmatario, codice documento e stato marca temporale');
  const verAuto = await req('GET', '/api/verifica/' + autoOk.json().cid);
  assert(verAuto.status === 200 && verAuto.json().ok && verAuto.json().tipo === 'firma'
    && verAuto.json().nome === 'contratto-auto.pdf',
    'auto-firma: il certificato e registrato e verificabile pubblicamente');
  const autoNoEmail = await req('POST', '/api/app/gestione/documenti/auto-firma', {
    pdfBase64: autoPdf, firme: [{ p: 0, x: 100, y: 680, w: 150, h: 50 }]
  }, loginForma.json().token);
  assert([400, 503].includes(autoNoEmail.status), 'auto-firma azienda senza email configurata -> rifiutato con messaggio');

  /* Spedizioni certificate (add-on, fuori listino): pratiche pesanti caricate
   * a chunk da 8 MB, chiusura con hash in streaming, certificato di
   * ricevimento e import da link con guardia anti-SSRF. */
  const spedNoTok = await req('GET', '/api/app/gestione/spedizioni');
  assert(spedNoTok.status === 401, 'spedizioni senza token -> 401');
  const spedLista0 = await req('GET', '/api/app/gestione/spedizioni', null, tok);
  assert(spedLista0.status === 200 && spedLista0.json().ok && spedLista0.json().addon === true
    && spedLista0.json().limiti && spedLista0.json().limiti.chunk === 8 * 1024 * 1024,
    'spedizioni: la lista dichiara l\'add-on e i limiti (chunk 8 MB)');
  const spedCrea = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'Pratica Superbonus e2e', dichiarati: 3, note: 'dal tecnico', conservazione: true }, tok);
  assert(spedCrea.status === 200 && spedCrea.json().spedizione && spedCrea.json().spedizione.stato === 'aperta'
    && spedCrea.json().spedizione.tipo === 'spedizione',
    'spedizioni: apertura spedizione aperta e conservazione');
  const spedId = spedCrea.json().spedizione.id;
  const corpoA = Buffer.from('pratica superbonus parte A');
  const regA = await req('POST', '/api/app/gestione/spedizioni/' + spedId + '/files',
    { nome: 'parte-a.pdf', dimensione: corpoA.length }, tok);
  assert(regA.status === 200 && regA.json().file && regA.json().file.id && regA.json().file.chunkTotal === 1,
    'spedizioni: registrazione file con un chunk previsto');
  function spedRaw(percorso, corpo, token) {
    return new Promise((resolve, reject) => {
      const r = require('http').request({
        host: '127.0.0.1', port: 4100, path: percorso, method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': corpo.length, Authorization: 'Bearer ' + token }
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, json: () => { try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { return {}; } } }));
      });
      r.on('error', reject);
      r.write(corpo);
      r.end();
    });
  }
  const chunkA = await spedRaw('/api/app/gestione/spedizioni/' + spedId + '/files/' + regA.json().file.id + '/0', corpoA, tok);
  assert(chunkA.status === 200 && chunkA.json().ok && chunkA.json().ricevuti === 1,
    'spedizioni: chunk inviato e contato');
  const chunkRisalita = await spedRaw('/api/app/gestione/spedizioni/' + spedId + '/files/' + regA.json().file.id + '/0', corpoA, tok);
  assert(chunkRisalita.status === 200 && chunkRisalita.json().ricevuti === 1,
    'spedizioni: riinvio dello stesso chunk idempotente (upload riprendibile)');
  // file multiplo chunk: 8 MB + 2 byte (2 chunk)
  const grosso = Buffer.alloc(8 * 1024 * 1024 + 2, 9);
  const regG = await req('POST', '/api/app/gestione/spedizioni/' + spedId + '/files',
    { nome: 'allegato-grande.bin', dimensione: grosso.length }, tok);
  assert(regG.status === 200 && regG.json().file.chunkTotal === 2, 'spedizioni: file da 8 MB + 2 -> 2 chunk previsti');
  const g0 = await spedRaw('/api/app/gestione/spedizioni/' + spedId + '/files/' + regG.json().file.id + '/0', grosso.subarray(0, 8 * 1024 * 1024), tok);
  assert(g0.status === 200 && g0.json().ok, 'spedizioni: primo chunk da 8 MB accettato');
  const g1 = await spedRaw('/api/app/gestione/spedizioni/' + spedId + '/files/' + regG.json().file.id + '/1', grosso.subarray(8 * 1024 * 1024), tok);
  assert(g1.status === 200 && g1.json().ok, 'spedizioni: ultimo chunk parziale accettato');
  // import da link verso indirizzo privato -> rifiutato (anti-SSRF, senza uscire di casa)
  const spedImp = await req('POST', '/api/app/gestione/spedizioni/' + spedId + '/importa-link',
    { url: 'https://127.0.0.1/pratica.zip' }, tok);
  assert(spedImp.status === 400 && /privato/.test(spedImp.json().error || ''),
    'spedizioni: import da indirizzo privato rifiutato (anti-SSRF)');
  const spedImpHttp = await req('POST', '/api/app/gestione/spedizioni/' + spedId + '/importa-link',
    { url: 'http://esempio-esterno.it/pratica.zip' }, tok);
  assert(spedImpHttp.status === 400 && /https/.test(spedImpHttp.json().error || ''),
    'spedizioni: import http rifiutato (solo https)');
  const spedCartellaSenzaDrive = await req('POST', '/api/app/gestione/spedizioni/' + spedId + '/importa-link',
    { url: 'https://drive.google.com/drive/folders/abc_123' }, tok);
  assert(spedCartellaSenzaDrive.status === 400 && /credenziali Drive/.test(spedCartellaSenzaDrive.json().error || ''),
    'spedizioni: cartella Drive richiede le credenziali configurate');
  // chiusura: hash, certificato, tsa
  const spedChiudi = await req('POST', '/api/app/gestione/spedizioni/' + spedId + '/chiudi', {}, tok);
  const spedChiusa = spedChiudi.json().spedizione || {};
  assert(spedChiudi.status === 200 && spedChiusa.stato === 'chiusa' && String(spedChiusa.cid || '').startsWith('V6X-')
    && spedChiusa.fileCount === 2,
    'spedizioni: chiusura con cid V6X- e 2 file certificati come arrivati');
  assert(spedChiusa.files && spedChiusa.files[0].sha256 === require('crypto').createHash('sha256').update(corpoA).digest('hex'),
    'spedizioni: l\'impronta del file coincide con lo sha256 del contenuto');
  const spedCert = await req('GET', '/api/app/gestione/spedizioni/' + spedId + '/certificato', null, tok);
  const spedCertTesto = spedCert.status === 200 ? await testoPdf(spedCert.buf) : '';
  assert(spedCert.status === 200 && spedCert.buf.subarray(0, 5).toString() === '%PDF-'
    && spedCertTesto.includes('spedizione di documenti') && spedCertTesto.includes('parte-a.pdf')
    && spedCertTesto.includes('allegato-grande.bin'),
    'spedizioni: il certificato elenca i file arrivati (stessa grafica V6 Sign)');
  const spedFdl = await req('GET', '/api/app/gestione/spedizioni/' + spedId + '/files/' + regG.json().file.id, null, tok);
  assert(spedFdl.status === 200 && Buffer.compare(spedFdl.buf, grosso) === 0,
    'spedizioni: il file conservato si scarica identico (chunk decifrati in ordine)');
  const verSped = await req('GET', '/api/verifica/' + spedChiusa.cid);
  assert(verSped.status === 200 && verSped.json().ok && verSped.json().tipo === 'spedizione'
    && verSped.json().hash === spedChiusa.sha256 && !JSON.stringify(verSped.json()).includes('tsr'),
    'spedizioni: verifica pubblica del certificato di spedizione (senza token TSA)');
  const spedChiudi2 = await req('POST', '/api/app/gestione/spedizioni/' + spedId + '/chiudi', {}, tok);
  assert(spedChiudi2.status === 200 && spedChiudi2.json().ok && spedChiudi2.json().spedizione
    && spedChiudi2.json().spedizione.cid === spedChiusa.cid,
    'spedizioni: doppia chiusura idempotente -> 200 con lo stesso certificato (cid invariato)');
  // isolamento tenant: l'altra azienda non vede la spedizione dell'operatore
  const spedForma = await req('GET', '/api/app/gestione/spedizioni', null, loginForma.json().token);
  assert(spedForma.status === 200 && !(spedForma.json().miei || []).some((s) => s.id === spedId),
    'spedizioni: la spedizione di un altro tenant non compare (isolamento)');
  assert(spedForma.status === 200 && (spedForma.json().registro || []).length === 0,
    'spedizioni: registro generale vuoto per il tenant');
  const spedElim = await req('DELETE', '/api/app/gestione/spedizioni/' + spedId, null, tok);
  assert(spedElim.status === 200 && spedElim.json().ok, 'spedizioni: eliminazione dalla dashboard');
  const spedFdlDopo = await req('GET', '/api/app/gestione/spedizioni/' + spedId + '/files/' + regG.json().file.id, null, tok);
  assert(spedFdlDopo.status === 404, 'spedizioni: dopo l\'eliminazione i file non sono piu\' scaricabili');

  /* Spedizioni certificate via API SaaS: lo stesso store aperto ai prodotti
   * esterni (V6crediti) con la chiave API del partner. */
  const spedApiNoTok = await req('GET', '/api/saas/v1/spedizioni');
  assert(spedApiNoTok.status === 401, 'spedizioni API: senza chiave -> 401');
  const spedApiLista = await req('GET', '/api/saas/v1/spedizioni', null, apiKey);
  assert(spedApiLista.status === 200 && spedApiLista.json().ok && spedApiLista.json().addon === true
    && spedApiLista.json().limiti.chunk === 8 * 1024 * 1024 && Array.isArray(spedApiLista.json().spedizioni),
    'spedizioni API: la lista dichiara add-on e limiti (chunk 8 MB)');
  const spedApiCrea = await req('POST', '/api/saas/v1/spedizioni',
    { nome: 'pratica-superbonus-api', dichiarati: 1, note: 'da V6crediti', conservazione: true }, apiKey);
  assert(spedApiCrea.status === 200 && spedApiCrea.json().ok && /^[a-f0-9]{6,40}$/.test(spedApiCrea.json().spedizione.id),
    'spedizioni API: apertura spedizione con la chiave del partner');
  const spedApiId = spedApiCrea.json().spedizione.id;
  const spedApiReg = await req('POST', '/api/saas/v1/spedizioni/' + spedApiId + '/files',
    { nome: 'documento-credito.pdf', dimensione: corpoA.length }, apiKey);
  assert(spedApiReg.status === 200 && spedApiReg.json().file.chunkTotal === 1, 'spedizioni API: registrazione file e chunk previsto');
  const spedApiChunk = await spedRaw('/api/saas/v1/spedizioni/' + spedApiId + '/files/' + spedApiReg.json().file.id + '/0', corpoA, apiKey);
  assert(spedApiChunk.status === 200 && spedApiChunk.json().ok && spedApiChunk.json().ricevuti === 1,
    'spedizioni API: chunk binario accettato (octet-stream con chiave API)');
  const spedApiChiudi = await req('POST', '/api/saas/v1/spedizioni/' + spedApiId + '/chiudi', {}, apiKey);
  const spedApiCert = spedApiChiudi.json().certificato ? Buffer.from(spedApiChiudi.json().certificato, 'base64') : null;
  assert(spedApiChiudi.status === 200 && spedApiChiudi.json().ok && String(spedApiChiudi.json().spedizione.cid || '').startsWith('V6X-')
    && spedApiCert && spedApiCert.subarray(0, 5).toString() === '%PDF-',
    'spedizioni API: chiusura con cid V6X- e certificato PDF in risposta');
  const spedApiGet = await req('GET', '/api/saas/v1/spedizioni/' + spedApiId, null, apiKey);
  assert(spedApiGet.status === 200 && spedApiGet.json().spedizione.stato === 'chiusa'
    && spedApiGet.json().spedizione.files.length === 1,
    'spedizioni API: dettaglio con elenco file');
  const spedApiCertGet = await req('GET', '/api/saas/v1/spedizioni/' + spedApiId + '/certificato', null, apiKey);
  assert(spedApiCertGet.status === 200 && spedApiCertGet.buf.subarray(0, 5).toString() === '%PDF-',
    'spedizioni API: certificato scaricabile in PDF');
  const spedApiFdl = await req('GET', '/api/saas/v1/spedizioni/' + spedApiId + '/files/' + spedApiReg.json().file.id, null, apiKey);
  assert(spedApiFdl.status === 200 && Buffer.compare(spedApiFdl.buf, corpoA) === 0,
    'spedizioni API: file conservato scaricabile identico');
  const spedApiDash = await req('GET', '/api/app/gestione/spedizioni', null, loginForma.json().token);
  assert(spedApiDash.status === 200 && (spedApiDash.json().miei || []).some((s) => s.id === spedApiId),
    'spedizioni API: la spedizione creata via API compare nella dashboard aziendale (stesso store)');
  const spedApiIsol = await req('GET', '/api/app/gestione/spedizioni', null, tok);
  assert(spedApiIsol.status === 200 && !(spedApiIsol.json().miei || []).some((s) => s.id === spedApiId),
    'spedizioni API: la spedizione di un altro partner non esce fuori (isolamento)');

  /* V6crediti: operativa di due diligence — l'operatore apre e verifica le
   * pratiche scegliendo l'azienda cedente; l'azienda vede solo la sua e non
   * puo' mutare nulla; i documenti arrivano dalle spedizioni certificate. */
  const credNoTok = await req('GET', '/api/app/gestione/crediti');
  assert(credNoTok.status === 401, 'crediti: lista senza token -> 401');
  const credLista = await req('GET', '/api/app/gestione/crediti', null, tok);
  assert(credLista.status === 200 && credLista.json().addon === true
    && credLista.json().tipologie.some((t) => t.id === 'superbonus110' && t.checklist.length >= 24),
    'crediti: la lista dichiara l\u2019add-on e il template superbonus110 con la checklist');
  const credCreaAzienda = await req('POST', '/api/app/gestione/crediti',
    { tenant: partnerId, tipologia: 'superbonus110', etichetta: 'pratica azienda' }, loginForma.json().token);
  assert(credCreaAzienda.status === 403, 'crediti: l\u2019azienda NON puo\u2019 aprire pratiche (operativa dell\u2019operatore)');
  const credCreaNoTenant = await req('POST', '/api/app/gestione/crediti',
    { tipologia: 'superbonus110', etichetta: 'senza cedente' }, tok);
  assert(credCreaNoTenant.status === 400, 'crediti: apertura senza cedente rifiutata');
  const credCrea = await req('POST', '/api/app/gestione/crediti',
    { tenant: partnerId, tipologia: 'superbonus110', etichetta: 'Superbonus Formanext', sottotipologia: 'ecobonus', multiutenza: true, annoCredito: 2023, importi: { snRiconosciuto: 250000 } }, tok);
  assert(credCrea.status === 200 && credCrea.json().ok && /^VC-\d{4}-\d{4}$/.test(credCrea.json().pratica.codice)
    && credCrea.json().pratica.azienda === 'Formanext E2E S.r.l.',
    'crediti: l\u2019operatore apre la pratica sul tenant del cedente (nome azienda risolto)');
  const credId = credCrea.json().pratica.id;
  const credAziendaVede = await req('GET', '/api/app/gestione/crediti', null, loginForma.json().token);
  assert(credAziendaVede.status === 200 && (credAziendaVede.json().miei || []).some((p) => p.id === credId),
    'crediti: la pratica compare nella dashboard dell\u2019azienda cedente');
  assert(credAziendaVede.status === 200 && (credAziendaVede.json().registro || []).length === 0,
    'crediti: registro generale vuoto per il tenant');
  const credDelibera = credCrea.json().pratica.voci.some((v) => v.codice === 'sb-delibera')
    && credCrea.json().pratica.voci.some((v) => v.codice === 'sb-ape-ante');
  assert(credDelibera, 'crediti: condizioni del template applicate (multiutenza + ecobonus)');
  const credAssocAzienda = await req('POST', '/api/app/gestione/crediti/' + credId + '/voci/sb-visura-pre/associa',
    { spedizioneId: spedApiId, fileId: spedApiReg.json().file.id }, loginForma.json().token);
  assert(credAssocAzienda.status === 403, 'crediti: l\u2019azienda non puo\u2019 associare documenti alla checklist');
  const credEsitoNoFile = await req('POST', '/api/app/gestione/crediti/' + credId + '/voci/sb-ape-ante',
    { esito: 'ok' }, tok);
  assert(credEsitoNoFile.status === 400, 'crediti: esito ok senza documento certificato rifiutato');
  const credAssoc = await req('POST', '/api/app/gestione/crediti/' + credId + '/voci/sb-visura-pre/associa',
    { spedizioneId: spedApiId, fileId: spedApiReg.json().file.id }, tok);
  const voceAssoc = credAssoc.status === 200 ? credAssoc.json().pratica.voci.find((v) => v.codice === 'sb-visura-pre') : null;
  assert(credAssoc.status === 200 && voceAssoc && voceAssoc.stato === 'caricata'
    && voceAssoc.files[0].sha256 === require('crypto').createHash('sha256').update(corpoA).digest('hex'),
    'crediti: file della spedizione certificata associato con sha256 e cid');
  const credEsitoOk = await req('POST', '/api/app/gestione/crediti/' + credId + '/voci/sb-visura-pre',
    { esito: 'ok' }, tok);
  const voceOk = credEsitoOk.status === 200 ? credEsitoOk.json().pratica.voci.find((v) => v.codice === 'sb-visura-pre') : null;
  assert(credEsitoOk.status === 200 && voceOk.stato === 'certificata' && credEsitoOk.json().pratica.completezza > 0,
    'crediti: esito ok certifica la voce e alza la completezza');
  const credProntaNegata = await req('POST', '/api/app/gestione/crediti/' + credId,
    { stato: 'pronta' }, tok);
  assert(credProntaNegata.status === 400, 'crediti: pratica incompleta non puo\u2019 essere marcata pronta');
  const kycAzienda = await req('GET', '/api/app/gestione/crediti-cedente', null, loginForma.json().token);
  assert(kycAzienda.status === 200 && kycAzienda.json().scheda.voci.length >= 15
    && kycAzienda.json().scheda.voci.every((v) => v.titolo),
    'crediti: l\u2019azienda vede la sua scheda KYC con le voci del template');
  const kycOp = await req('GET', '/api/app/gestione/crediti-cedente?tenant=' + encodeURIComponent(partnerId), null, tok);
  assert(kycOp.status === 200 && kycOp.json().scheda.tenant === partnerId,
    'crediti: l\u2019operatore legge il KYC del cedente (?tenant=)');
  const kycVoceAzienda = await req('POST', '/api/app/gestione/crediti-cedente/kyc-visura',
    { tenant: partnerId, file: { spedizioneId: spedApiId, fileId: spedApiReg.json().file.id } }, loginForma.json().token);
  assert(kycVoceAzienda.status === 403, 'crediti: l\u2019azienda non puo\u2019 modificare il KYC');
  const kycVoceOp = await req('POST', '/api/app/gestione/crediti-cedente/kyc-visura',
    { tenant: partnerId, file: { spedizioneId: spedApiId, fileId: spedApiReg.json().file.id } }, tok);
  const kycVisura = kycVoceOp.status === 200 ? kycVoceOp.json().scheda.voci.find((v) => v.codice === 'kyc-visura') : null;
  assert(kycVoceOp.status === 200 && kycVisura && kycVisura.stato === 'caricata' && kycVisura.scadeIl,
    'crediti: voce KYC con documento certificato e scadenza a 90 giorni');
  const credReportZero = await req('POST', '/api/app/gestione/crediti/' + credId + '/report', {}, tok);
  const credReportZeroBuf = credReportZero.status === 200 && credReportZero.json().reportPdf ? Buffer.from(credReportZero.json().reportPdf, 'base64') : null;
  assert(credReportZero.status === 200 && credReportZeroBuf && credReportZeroBuf.subarray(0, 5).toString() === '%PDF-',
    'crediti v4 P1.1: senza importi il report esce comunque come bozza (l\u2019A3 evidenzia le mancanze)');
  const credImporti = await req('POST', '/api/app/gestione/crediti/' + credId,
    { quote: [{ anno: 2023, importoNominale: 250000, importoCedibile: 200000, statoCassetto: 'attivo' }] }, tok);
  assert(credImporti.status === 200 && credImporti.json().pratica.quote[0].importoCedibile === 200000,
    'crediti v4 P1.1: importo cedibile della quota valorizzato prima del report');
  const credReport = await req('POST', '/api/app/gestione/crediti/' + credId + '/report', {}, tok);
  const credReportBuf = credReport.status === 200 && credReport.json().reportPdf ? Buffer.from(credReport.json().reportPdf, 'base64') : null;

  assert(credReport.status === 200 && credReportBuf && credReportBuf.subarray(0, 5).toString() === '%PDF-'
    && credReport.json().reportCid && credReport.json().pratica.reportCid === credReport.json().reportCid,
    'crediti: report di due diligence generato e certificato come lotto (cid)');
  const credReportAzienda = await req('GET', '/api/app/gestione/crediti/' + credId + '/report', null, loginForma.json().token);
  assert(credReportAzienda.status === 200 && credReportAzienda.buf.subarray(0, 5).toString() === '%PDF-',
    'crediti: l\u2019azienda scarica il report della sua pratica');
  const credVerifica = await req('GET', '/api/verifica/' + credReport.json().reportCid);
  assert(credVerifica.status === 200 && credVerifica.json().ok,
    'crediti: il report certificato si verifica pubblicamente col cid');
  /* Fase 1-3: quote annuali, piano di rimedio, esito a 5 livelli e portafoglio */
  const credQuoteErr = await req('POST', '/api/app/gestione/crediti/' + credId,
    { quote: [{ anno: 2023, statoCassetto: 'inventato' }] }, tok);
  assert(credQuoteErr.status === 400, 'crediti: quota con stato cassetto non valido rifiutata');
  const credQuote = await req('POST', '/api/app/gestione/crediti/' + credId, {
    quote: [
      { anno: 2023, importoNominale: 150000, importoCedibile: 120000, statoCassetto: 'attivo', protocolloOpzione: 'Op-2023-42' },
      { anno: 2024, importoNominale: 100000, importoCedibile: 80000, statoCassetto: 'attivo' }
    ],
    credito: { codiceTributo: '1100', tipoIntervento: 'Ecobonus', aliquota: 110 },
    rimedio: [{ anomalia: 'Asseverazione fiscale da integrare', azione: 'richiesta al professionista', responsabile: 'Operatore', scadenza: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10), costo: 300 }]
  }, tok);
  const credQuoteP = credQuote.status === 200 ? credQuote.json().pratica : null;
  assert(credQuote.status === 200 && credQuoteP && credQuoteP.quote.length === 2 && credQuoteP.rimedio.length === 1
    && credQuoteP.credito.aliquota === 110 && credQuoteP.esitoCredito.esito === 'incompleto',
    'crediti: quote annuali, campi credito e piano di rimedio salvati con esito a 5 livelli');
  const credOverErr = await req('POST', '/api/app/gestione/crediti/' + credId, { esitoOverride: 'vendi-subito' }, tok);
  assert(credOverErr.status === 400, 'crediti: override con esito fuori dai cinque livelli rifiutato');
  const credOver = await req('POST', '/api/app/gestione/crediti/' + credId,
    { esitoOverride: 'da-rigenerare', motivoOverride: 'asseverazione da integrare prima della proposta' }, tok);
  assert(credOver.status === 200 && credOver.json().pratica.esitoCredito.esito === 'da-rigenerare'
    && credOver.json().pratica.esitoCredito.override === 'da-rigenerare',
    'crediti: override dell\u2019esito del credito accettato e tracciato');
  /* L'azienda non sceglie il tenant: il parametro ?tenant= le viene ignorato */
  const credPortAzienda = await req('GET', '/api/app/gestione/crediti-portafoglio?tenant=' + encodeURIComponent('email:altri@example.it'), null, loginForma.json().token);
  assert(credPortAzienda.status === 200 && credPortAzienda.json().ok
    && credPortAzienda.json().portafoglio.tenant === partnerId && credPortAzienda.json().portafoglio.crediti >= 1,
    'crediti: l\u2019azienda vede il suo portafoglio per esito (tenant imposto)');
  const credPort = await req('GET', '/api/app/gestione/crediti-portafoglio?tenant=' + encodeURIComponent(partnerId), null, tok);
  const pf = credPort.status === 200 ? credPort.json().portafoglio : null;
  assert(credPort.status === 200 && pf && pf.crediti >= 1 && pf.lotti
    && Object.values(pf.perEsito).reduce((acc, x) => acc + x.crediti, 0) === pf.crediti
    && pf.perEsito['da-rigenerare'].nominale > 0,
    'crediti: l\u2019operatore legge il portafoglio del cedente con importi per esito e lotti');

  const credElimAzienda = await req('DELETE', '/api/app/gestione/crediti/' + credId, null, loginForma.json().token);
  assert(credElimAzienda.status === 403, 'crediti: l\u2019azienda non puo\u2019 eliminare la pratica');
  const credElim = await req('DELETE', '/api/app/gestione/crediti/' + credId, null, tok);
  assert(credElim.status === 200 && credElim.json().ok, 'crediti: l\u2019operatore elimina la pratica');
  const credDopo = await req('GET', '/api/app/gestione/crediti', null, loginForma.json().token);
  assert(credDopo.status === 200 && !(credDopo.json().miei || []).some((p) => p.id === credId),
    'crediti: dopo l\u2019eliminazione la pratica non compare piu\u2019');

  /* V6crediti: console dedicata (/crediti) con accesso separato ma stessa
   * identita: registro cedenti inseriti a mano (tenant 'email:...'), upload
   * dei documenti per conto del cedente finche' non c'e' il dataroom. */
  const pagCrediti = await req('GET', '/crediti');
  assert(pagCrediti.status === 200 && pagCrediti.buf.toString().includes('V6crediti'),
    'crediti console: la pagina /crediti serve la console dedicata');
  assert(pagCrediti.buf.toString().includes('id="credito-nuova-nome"') && pagCrediti.buf.toString().includes('__nuova__'),
    'crediti console: il form nuova pratica accetta anche un’azienda solo con il nome');
  const pagDashboardCrediti = await req('GET', '/dashboardcrediti');
  assert(pagDashboardCrediti.status === 200 && pagDashboardCrediti.buf.toString().includes('Dashboard V6crediti'),
    'crediti console: la pagina /dashboardcrediti serve la dashboard dedicata');
  const pagDashboardPratiche = await req('GET', '/dashboardcrediti/pratiche');
  assert(pagDashboardPratiche.status === 200 && pagDashboardPratiche.buf.toString().includes('Pratiche e documenti per la disamina'),
    'crediti console: la pagina /dashboardcrediti/pratiche serve pratiche e dataroom');
  assert(pagDashboardPratiche.buf.toString().includes('id="pratica-nuova-nome"') && pagDashboardPratiche.buf.toString().includes('__nuova__'),
    'crediti console: anche la dashboard accetta una nuova azienda solo con il nome');
  const pagDashboardImpostazioni = await req('GET', '/dashboardcrediti/impostazioni');
  assert(pagDashboardImpostazioni.status === 200 && pagDashboardImpostazioni.buf.toString().includes('Impostazioni V6crediti'),
    'crediti console: la pagina /dashboardcrediti/impostazioni serve impostazioni e cassetti');
  const cedNoTok = await req('GET', '/api/app/gestione/crediti-cedenti');
  assert(cedNoTok.status === 401, 'crediti console: registro cedenti senza token -> 401');
  const cedAzienda = await req('GET', '/api/app/gestione/crediti-cedenti', null, loginForma.json().token);
  assert(cedAzienda.status === 403, 'crediti console: l\u2019azienda non vede il registro cedenti (operativa dell\u2019operatore)');
  const cedBad = await req('POST', '/api/app/gestione/crediti-cedenti', { nome: 'Rossi Costruzioni Srl', email: 'no-mail' }, tok);
  assert(cedBad.status === 400, 'crediti console: cedente con email non valida rifiutato');
  const cedOk = await req('POST', '/api/app/gestione/crediti-cedenti', { nome: 'Rossi Costruzioni Srl', email: 'Cedente@e2e.it' }, tok);
  assert(cedOk.status === 200 && cedOk.json().ok && cedOk.json().creato === true
    && cedOk.json().cedente.tenant === 'email:cedente@e2e.it',
    'crediti console: cedente manuale creato con tenant email normalizzato');
  const cedDup = await req('POST', '/api/app/gestione/crediti-cedenti', { nome: 'Rossi Costruzioni Srl', email: 'cedente@e2e.it' }, tok);
  assert(cedDup.status === 200 && cedDup.json().creato === false, 'crediti console: cedente duplicato idempotente');
  const cedLista = await req('GET', '/api/app/gestione/crediti-cedenti', null, tok);
  const cedMan = (cedLista.json().cedenti || []).find((c) => c.tenant === 'email:cedente@e2e.it');
  assert(cedLista.status === 200 && cedMan && cedMan.azienda === 'Rossi Costruzioni Srl'
    && cedLista.json().cedenti.some((c) => c.tenant === partnerId),
    'crediti console: il registro unisce cedenti manuali e aziende registrate');
  const spedCedNoTok = await req('POST', '/api/app/gestione/spedizioni', { nome: 'per conto' }, loginForma.json().token);
  assert(spedCedNoTok.status !== 500, 'crediti console: creazione spedizione azienda non manda in errore il server');
  const spedCed = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'documenti-rossi', dichiarati: 1, conservazione: true, tenant: 'email:cedente@e2e.it' }, tok);
  assert(spedCed.status === 200 && spedCed.json().ok, 'crediti console: l\u2019operatore apre la spedizione per conto del cedente');
  const spedCedId = spedCed.json().spedizione.id;
  const spedCedLista = await req('GET', '/api/app/gestione/spedizioni', null, tok);
  const spedCedRec = (spedCedLista.json().registro || []).find((x) => x.id === spedCedId);
  assert(spedCedRec && spedCedRec.tenant === 'email:cedente@e2e.it' && spedCedRec.azienda === 'Rossi Costruzioni Srl',
    'crediti console: la spedizione vive sul tenant del cedente con il suo nome');
  const spedCedReg = await req('POST', '/api/app/gestione/spedizioni/' + spedCedId + '/files',
    { nome: 'visura-rossi.pdf', dimensione: corpoA.length }, tok);
  assert(spedCedReg.status === 200 && spedCedReg.json().ok, 'crediti console: registrazione file per conto (tenant dalla spedizione)');
  const spedCedChunk = await spedRaw('/api/app/gestione/spedizioni/' + spedCedId + '/files/' + spedCedReg.json().file.id + '/0', corpoA, tok);
  assert(spedCedChunk.status === 200 && spedCedChunk.json().ok, 'crediti console: chunk per conto accettato');
  const spedCedChiudi = await req('POST', '/api/app/gestione/spedizioni/' + spedCedId + '/chiudi', {}, tok);
  assert(spedCedChiudi.status === 200 && spedCedChiudi.json().ok && String(spedCedChiudi.json().spedizione.cid || '').startsWith('V6X-'),
    'crediti console: chiusura e certificato della spedizione del cedente');
  const analisiChiudi = spedCedChiudi.json().analisi;
  assert(analisiChiudi && Array.isArray(analisiChiudi.kyc) && analisiChiudi.kyc.some((k) => k.voce === 'kyc-visura'),
    'crediti console: alla chiusura l\u2019analisi propone la visura per il KYC del cedente');
  const spedCedFdl = await req('GET', '/api/app/gestione/spedizioni/' + spedCedId + '/files/' + spedCedReg.json().file.id, null, tok);
  assert(spedCedFdl.status === 200 && Buffer.compare(spedCedFdl.buf, corpoA) === 0,
    'crediti console: file del cedente scaricabile identico dall\u2019operatore');
  const kycCed = await req('GET', '/api/app/gestione/crediti-cedente?tenant=' + encodeURIComponent('email:cedente@e2e.it'), null, tok);
  assert(kycCed.status === 200 && kycCed.json().scheda.voci.length === 19,
    'crediti console: scheda KYC del cedente manuale con le 19 voci (cassetto PDF e cassetto CSV distinti)');
  const kycCedVoce = await req('POST', '/api/app/gestione/crediti-cedente/kyc-visura',
    { tenant: 'email:cedente@e2e.it', file: { spedizioneId: spedCedId, fileId: spedCedReg.json().file.id }, esito: 'ok' }, tok);
  assert(kycCedVoce.status === 200 && kycCedVoce.json().scheda.voci.find((v) => v.codice === 'kyc-visura').stato === 'certificata',
    'crediti console: voce KYC del cedente con documento certificato');
  const kycValidazioneGet = await req('GET', '/api/app/gestione/crediti-validazione-kyc?tenant=' + encodeURIComponent('email:cedente@e2e.it'), null, tok);
  assert(kycValidazioneGet.status === 200 && kycValidazioneGet.json().scheda && Array.isArray(kycValidazioneGet.json().pending),
    'crediti validazione KYC: lo stato e i documenti in attesa sono leggibili');
  const kycValidazioneFile = await req('POST', '/api/app/gestione/crediti-cedente/kyc-visura/validazione', {
    tenant: 'email:cedente@e2e.it', fileId: spedCedReg.json().file.id, spedizioneId: spedCedId, esito: 'ok', note: 'KYC e2e'
  }, tok);
  assert(kycValidazioneFile.status === 200 && kycValidazioneFile.json().scheda.voci.find((v) => v.codice === 'kyc-visura').files[0].validazioneOperatore,
    'crediti validazione KYC: l’esito operatore è salvato sul documento');
  const pratCed = await req('POST', '/api/app/gestione/crediti',
    { tenant: 'email:cedente@e2e.it', tipologia: 'superbonus110', etichetta: 'Superbonus Rossi', multiutenza: false, annoCredito: 2023, importi: { snRiconosciuto: 120000, prezzoRichiesto: 95000 } }, tok);
  assert(pratCed.status === 200 && pratCed.json().pratica.azienda === 'Rossi Costruzioni Srl',
    'crediti console: pratica sul cedente manuale con nome azienda risolto dal registro');
  const pratArch = await req('POST', '/api/app/gestione/crediti',
    { tenant: 'email:archivio@e2e.it', tipologia: 'superbonus110', etichetta: 'Pratica archivio E2E' }, tok);
  assert(pratArch.status === 200 && pratArch.json().ok, 'crediti archivio: creazione pratica per il test');
  const archVieta = await req('POST', '/api/app/gestione/crediti/' + pratArch.json().pratica.id + '/archivia', {}, loginForma.json().token);
  assert(archVieta.status === 403, 'crediti archivio: l’azienda non può archiviare una pratica');
  const archPrat = await req('POST', '/api/app/gestione/crediti/' + pratArch.json().pratica.id + '/archivia', {}, tok);
  assert(archPrat.status === 200 && archPrat.json().pratica.archiviata === true, 'crediti archivio: archiviazione pratica operator-only');
  const listaArch = await req('GET', '/api/app/gestione/crediti', null, tok);
  assert(!listaArch.json().registro.some((p) => p.id === pratArch.json().pratica.id) && listaArch.json().archiviate.some((p) => p.id === pratArch.json().pratica.id),
    'crediti archivio: la pratica archiviata non è tra le attive ma è persistente');
  const restorePrat = await req('POST', '/api/app/gestione/crediti/' + pratArch.json().pratica.id + '/ripristina', {}, tok);
  assert(restorePrat.status === 200 && restorePrat.json().pratica.archiviata === false, 'crediti archivio: ripristino pratica');
  const cleanupPrat = await req('DELETE', '/api/app/gestione/crediti/' + pratArch.json().pratica.id, null, tok);
  assert(cleanupPrat.status === 200, 'crediti archivio: pulizia pratica di test');
  const analizzaAzienda = await req('POST', '/api/app/gestione/crediti/analizza', { tenant: 'email:cedente@e2e.it' }, loginForma.json().token);
  assert(analizzaAzienda.status === 403, 'crediti console: l\u2019azienda non puo\u2019 lanciare l\u2019analisi (operativa dell\u2019operatore)');
  const analisiOp = await req('POST', '/api/app/gestione/crediti/analizza', { tenant: 'email:cedente@e2e.it' }, tok);
  const associazioniOp = analisiOp.json().analisi ? analisiOp.json().analisi.associazioni : [];
  assert(analisiOp.status === 200 && associazioniOp.some((a) => a.voce === 'sb-visura-pre' && a.pratica === pratCed.json().pratica.codice),
    'crediti console: l\u2019analisi collega la visura alla checklist della pratica del cedente');
  assert(analisiOp.json().analisi.report.length === 1 && /^[a-zA-Z0-9-]+$/.test(analisiOp.json().analisi.report[0].reportCid || ''),
    'crediti console: l\u2019analisi genera la bozza del report certificato della pratica');
  const verifiche = analisiOp.json().analisi.verifiche;
  assert(verifiche && verifiche.attiva === true && verifiche.esaminate >= 1,
    'crediti OCR: la verifica del contenuto e\u2019 attiva ed esamina i documenti collegati');
  const esitoVis = (verifiche.esiti || []).find((e) => e.file === 'visura-rossi.pdf');
  assert(esitoVis && esitoVis.esito === 'ok' && esitoVis.aziendaTrovata === true && (esitoVis.date || []).indexOf('2099-03-12') >= 0,
    'crediti OCR: la visura supera la verifica del contenuto (ragione sociale e data estratta)');
  const kycDopoOcr = await req('GET', '/api/app/gestione/crediti-cedente?tenant=' + encodeURIComponent('email:cedente@e2e.it'), null, tok);
  const kycVisOcr = kycDopoOcr.json().scheda.voci.find((v) => v.codice === 'kyc-visura');
  assert(kycVisOcr.files[0].verifica && kycVisOcr.files[0].verifica.esito === 'ok' && kycVisOcr.scadeIl && !kycVisOcr.scaduta,
    'crediti OCR: l\u2019allegato KYC porta la verifica e la scadenza reale dal documento (12/03/2099 + 90 giorni)');

  /* Analisi incrementale: la seconda passata senza documenti nuovi non
   * ritutta il corpus e non produce associazioni; quella completa e'
   * esplicita (tutto: true) e non duplica nulla. */
  const analisiIncr = await req('POST', '/api/app/gestione/crediti/analizza', { tenant: 'email:cedente@e2e.it' }, tok);
  assert(analisiIncr.status === 200 && analisiIncr.json().analisi.modalita === 'incrementale'
    && analisiIncr.json().analisi.associazioni.length === 0
    && analisiIncr.json().analisi.filesConsiderati < analisiIncr.json().analisi.filesTotali,
    'crediti incrementale: la seconda passata senza integrazioni non ritutta il corpus e non sposta associazioni');
  const analisiCompleta = await req('POST', '/api/app/gestione/crediti/analizza', { tenant: 'email:cedente@e2e.it', tutto: true }, tok);
  const analisiCompleta2 = await req('POST', '/api/app/gestione/crediti/analizza', { tenant: 'email:cedente@e2e.it', tutto: true }, tok);
  assert(analisiCompleta.status === 200 && analisiCompleta.json().analisi.modalita === 'completa'
    && analisiCompleta.json().analisi.filesConsiderati === analisiCompleta.json().analisi.filesTotali
    && analisiCompleta2.status === 200 && analisiCompleta2.json().analisi.associazioni.length === 0,
    'crediti rianalisi completa: esplicita, riprocessa tutto il corpus e al giro dopo non aggiunge piu’ nulla');

  const praticaDopoAnalisi = (await req('GET', '/api/app/gestione/crediti', null, tok)).json().registro.find((p) => p.id === pratCed.json().pratica.id);
  const reportUltimo = analisiCompleta2.json().analisi.report.find((r) => r.id === pratCed.json().pratica.id);
  assert(praticaDopoAnalisi && praticaDopoAnalisi.reportCid && reportUltimo && praticaDopoAnalisi.reportCid === reportUltimo.reportCid,
    'crediti console: la bozza di report e\u2019 registrata sulla pratica');
  /* Auto-conferma: il sistema compila gli esiti riconosciuti e li marca
   * come automatici; l'operatore riconferma in un colpo solo. */
  const voceAutoAnalisi = praticaDopoAnalisi.voci.find((v) => v.codice === 'sb-visura-pre');
  assert(voceAutoAnalisi && voceAutoAnalisi.esito === 'ok' && voceAutoAnalisi.esitoAuto === true,
    'crediti auto: dopo l\u2019analisi la voce riconosciuta e\u2019 compilata a "ok" col segno automatico');
  const autoRiepilogo = analisiOp.json().analisi.auto;
  assert(autoRiepilogo && autoRiepilogo.certificati >= 1,
    'crediti auto: l\u2019analisi riporta il quadro degli esiti compilati in automatico');
  const riconfAzienda = await req('POST', '/api/app/gestione/crediti-riconferma', { tenant: 'email:cedente@e2e.it' }, loginForma.json().token);
  assert(riconfAzienda.status === 403, 'crediti auto: l\u2019azienda non riconferma (operativa dell\u2019operatore)');
  const riconfOp = await req('POST', '/api/app/gestione/crediti-riconferma', { tenant: 'email:cedente@e2e.it' }, tok);
  assert(riconfOp.status === 200 && riconfOp.json().ok && riconfOp.json().riconfermate >= 1,
    'crediti auto: l\u2019operatore riconferma gli esiti compilati dal sistema in un colpo solo');
  const voceRiconf = (await req('GET', '/api/app/gestione/crediti/' + pratCed.json().pratica.id, null, tok)).json().pratica.voci.find((v) => v.codice === 'sb-visura-pre');
  assert(voceRiconf && voceRiconf.esito === 'ok' && !voceRiconf.esitoAuto && voceRiconf.riconfermatoAt,
    'crediti auto: la riconferma umana sostituisce il segno automatico (tracciata)');
  const pratCedAssoc = await req('POST', '/api/app/gestione/crediti/' + pratCed.json().pratica.id + '/voci/sb-visura-pre/associa',
    { spedizioneId: spedCedId, fileId: spedCedReg.json().file.id }, tok);
  const voceCedAssoc = pratCedAssoc.json().pratica && pratCedAssoc.json().pratica.voci.find((v) => v.codice === 'sb-visura-pre');
  assert(pratCedAssoc.status === 200 && voceCedAssoc && voceCedAssoc.files[0].sha256 && voceCedAssoc.files[0].cid,
    'crediti console: documento della spedizione del cedente associato con sha256 e cid');
  const disaminaAsync = await req('POST', '/api/app/gestione/crediti/analizza', { tenant: 'email:cedente@e2e.it', praticaId: pratCed.json().pratica.id, asincrono: true }, tok);
  assert(disaminaAsync.status === 202 && disaminaAsync.json().job && disaminaAsync.json().job.id,
    'crediti disamine: l’analisi asincrona restituisce un job in coda');
  let jobDisamina = null;
  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const dettaglio = await req('GET', '/api/app/gestione/crediti-disamine/' + disaminaAsync.json().job.id, null, tok);
    if (dettaglio.status === 200 && ['completata', 'errore'].includes(dettaglio.json().job.stato)) { jobDisamina = dettaglio.json().job; break; }
  }
  assert(jobDisamina && jobDisamina.stato === 'completata' && jobDisamina.avanzamento === 100,
    'crediti disamine: il job continua in background e completa la disamina');
  const sviluppoSenzaToken = await req('GET', '/api/app/gestione/crediti-sviluppo');
  assert(sviluppoSenzaToken.status === 401, 'crediti sviluppo: API log senza token -> 401');
  const sviluppoAzienda = await req('GET', '/api/app/gestione/crediti-sviluppo', null, loginForma.json().token);
  assert(sviluppoAzienda.status === 403, 'crediti sviluppo: API log riservata all’amministrazione V6');
  const devJobLog = await req('GET', '/api/app/gestione/crediti-sviluppo?job=' + encodeURIComponent(jobDisamina.id), null, tok);
  assert(devJobLog.status === 200 && devJobLog.json().job && Array.isArray(devJobLog.json().job.log)
    && devJobLog.json().job.log.some((e) => e.tipo === 'completata'),
  'crediti sviluppo: il dettaglio del job espone la timeline persistente');
  const jobsOperative = await req('GET', '/api/app/gestione/crediti-disamine', null, tok);
  assert(jobsOperative.status === 200 && jobsOperative.json().jobs.every((j) => !Object.prototype.hasOwnProperty.call(j, 'log')),
    'crediti disamine: l’API operativa non espone i log pesanti');
  const validazioneLista = await req('GET', '/api/app/gestione/crediti-validazione?tenant=' + encodeURIComponent('email:cedente@e2e.it'), null, tok);
  const praticaValidazione = validazioneLista.status === 200 && validazioneLista.json().pratiche.find((p) => p.id === pratCed.json().pratica.id);
  assert(praticaValidazione && ['da_validare', 'da_integrare'].includes(praticaValidazione.flussoStato) && Array.isArray(praticaValidazione.pending),
    'crediti validazione: la pagina API espone flusso e documenti in attesa');
  const fileDaValidare = praticaValidazione && (praticaValidazione.voci.find((v) => v.codice === 'sb-visura-pre') || {}).files;
  const validazioneFile = fileDaValidare && fileDaValidare[0] ? await req('POST', '/api/app/gestione/crediti/' + pratCed.json().pratica.id + '/validazione/file', {
    codice: 'sb-visura-pre', fileId: fileDaValidare[0].fileId, spedizioneId: fileDaValidare[0].spedizioneId, esito: 'ok', note: 'verificato e2e'
  }, tok) : null;
  assert(validazioneFile && validazioneFile.status === 200 && validazioneFile.json().pratica.voci.find((v) => v.codice === 'sb-visura-pre').files[0].validazioneOperatore,
    'crediti validazione: l’esito operatore viene salvato sul documento');
  const versioniPrima = validazioneFile.json().pratica.reportVersioni.length;
  const validazioneFinalizza = await req('POST', '/api/app/gestione/crediti/' + pratCed.json().pratica.id + '/validazione/finalizza', {}, tok);
  const praticaFinalizzata = validazioneFinalizza.status === 200 ? (await req('GET', '/api/app/gestione/crediti/' + pratCed.json().pratica.id, null, tok)).json().pratica : null;
  assert(validazioneFinalizza.status === 200 && praticaFinalizzata && ['da_integrare', 'validata', 'disamina_manuale'].includes(praticaFinalizzata.flussoStato)
    && praticaFinalizzata.reportVersioni.length > versioniPrima,
    'crediti validazione: la chiusura crea una nuova versione report senza cancellare lo storico');
  const driveStato = await req('GET', '/api/app/gestione/crediti-drive', null, tok);
  assert(driveStato.status === 200 && driveStato.json().drive && !('clientSecret' in driveStato.json().drive) && !('refreshToken' in driveStato.json().drive),
    'crediti drive: lo stato non espone le credenziali');
  const pagDisamine = await req('GET', '/dashboardcrediti/disamine');
  const pagValidazione = await req('GET', '/dashboardcrediti/validazione');
  const pagSviluppo = await req('GET', '/dashboardcrediti/sviluppo');
  assert(pagDisamine.status === 200 && pagDisamine.buf.toString().includes('Disamine in coda') && pagValidazione.status === 200 && pagValidazione.buf.toString().includes('Pratiche da validare'),
    'crediti console: le pagine Disamine e Validazione sono servite');
  assert(pagSviluppo.status === 200 && pagSviluppo.buf.toString().includes('sviluppo-job') && pagSviluppo.buf.toString().includes('sviluppo-log'),
    'crediti console: la pagina Sviluppatore V6crediti espone selettore e log delle disamine');

  const pratCedElim = await req('DELETE', '/api/app/gestione/crediti/' + pratCed.json().pratica.id, null, tok);
  assert(pratCedElim.status === 200, 'crediti console: pulizia pratica di prova');

  const pratSoloNomeHttp = await req('POST', '/api/app/gestione/crediti',
    { azienda: 'Azienda Solo Nome E2E Srl', tipologia: 'superbonus110', etichetta: 'Pratica senza registrazione' }, tok);
  assert(pratSoloNomeHttp.status === 200 && pratSoloNomeHttp.json().pratica
    && String(pratSoloNomeHttp.json().pratica.tenant).startsWith('pratica:')
    && pratSoloNomeHttp.json().pratica.azienda === 'Azienda Solo Nome E2E Srl',
    'crediti console: nuova pratica con solo nome azienda, senza registrazione');
  const cedentiSoloNomeHttp = await req('GET', '/api/app/gestione/crediti-cedenti', null, tok);
  const vistaSoloNomeHttp = (cedentiSoloNomeHttp.json().cedenti || []).find((c) => c.tenant === pratSoloNomeHttp.json().pratica.tenant);
  assert(vistaSoloNomeHttp && vistaSoloNomeHttp.daPratica === true && vistaSoloNomeHttp.manuale === false && !vistaSoloNomeHttp.email,
    'crediti console: l’azienda della pratica non diventa un’anagrafica registrata');
  const pratSoloNomeHttpDel = await req('DELETE', '/api/app/gestione/crediti/' + pratSoloNomeHttp.json().pratica.id, null, tok);
  assert(pratSoloNomeHttpDel.status === 200, 'crediti console: pulizia pratica solo nome');

  /* Archivi del cedente: un .rar che contiene uno .zip che contiene il
   * documento. Il server apre il RAR, scende nello ZIP annidato e propone
   * il documento interno sulla voce; il download interno segue lo stesso
   * percorso (entry «interno.zip/documento.pdf»). */
  function crc32E2e(buf) {
    let c = ~0;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
    }
    return ~c >>> 0;
  }
  function creaZipE2e(files) {
    const blocchi = [], centrali = [];
    let offset = 0;
    for (const f of files) {
      const nBuf = Buffer.from(f.nome, 'utf8');
      const locale = Buffer.alloc(30);
      locale.writeUInt32LE(0x04034b50, 0); locale.writeUInt16LE(20, 4); locale.writeUInt16LE(0, 8);
      locale.writeUInt32LE(f.dati.length, 18); locale.writeUInt32LE(f.dati.length, 22); locale.writeUInt16LE(nBuf.length, 26);
      blocchi.push(locale, nBuf, f.dati);
      const cen = Buffer.alloc(46);
      cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(0, 10);
      cen.writeUInt32LE(f.dati.length, 20); cen.writeUInt32LE(f.dati.length, 24);
      cen.writeUInt16LE(nBuf.length, 28); cen.writeUInt32LE(offset, 42);
      centrali.push(Buffer.concat([cen, nBuf]));
      offset += 30 + nBuf.length + f.dati.length;
    }
    const cd = Buffer.concat(centrali);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 10); eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...blocchi, cd, eocd]);
  }
  function bloccoRarE2e(tipo, flags, corpo) {
    const h = Buffer.alloc(7);
    h.writeUInt8(tipo, 2); h.writeUInt16LE(flags, 3); h.writeUInt16LE(7 + corpo.length, 5);
    h.writeUInt16LE(crc32E2e(Buffer.concat([Buffer.from([tipo]), h.subarray(3), corpo])) & 0xFFFF, 0);
    return Buffer.concat([h, corpo]);
  }
  function creaRarE2e(files) {
    const parti = [Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]), bloccoRarE2e(0x73, 0x0000, Buffer.alloc(6))];
    for (const f of files) {
      const nome = Buffer.from(f.nome, 'utf8');
      const corpo = Buffer.alloc(25 + nome.length);
      corpo.writeUInt32LE(f.dati.length, 0); corpo.writeUInt32LE(f.dati.length, 4); corpo.writeUInt8(3, 8);
      corpo.writeUInt32LE(crc32E2e(f.dati), 9); corpo.writeUInt32LE(0x4D000000, 13);
      corpo.writeUInt8(20, 17); corpo.writeUInt8(0x30, 18); corpo.writeUInt16LE(nome.length, 19); corpo.writeUInt32LE(0x20, 21);
      nome.copy(corpo, 25);
      parti.push(bloccoRarE2e(0x74, 0x8000, corpo), f.dati);
    }
    parti.push(bloccoRarE2e(0x7b, 0x4000, Buffer.alloc(0)));
    return Buffer.concat(parti);
  }
  const corpoVisuraRar = Buffer.from('%PDF visura dentro rar annidato');
  const rarVisure = creaRarE2e([
    { nome: 'interno.zip', dati: creaZipE2e([{ nome: 'Visura pre intervento.pdf', dati: corpoVisuraRar }]) }
  ]);
  const spedRar = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'visure-in-rar', dichiarati: 1, conservazione: true, tenant: 'email:cedente@e2e.it' }, tok);
  assert(spedRar.status === 200 && spedRar.json().ok, 'crediti archivi: spedizione con conservazione per il RAR del cedente');
  const spedRarId = spedRar.json().spedizione.id;
  const rarFile = await req('POST', '/api/app/gestione/spedizioni/' + spedRarId + '/files',
    { nome: 'archivio-visure.rar', dimensione: rarVisure.length }, tok);
  assert(rarFile.status === 200 && rarFile.json().ok, 'crediti archivi: il .rar da ' + rarVisure.length + ' byte e\u2019 accettato in spedizione');
  const rarChunk = await spedRaw('/api/app/gestione/spedizioni/' + spedRarId + '/files/' + rarFile.json().file.id + '/0', rarVisure, tok);
  assert(rarChunk.status === 200 && rarChunk.json().ok, 'crediti archivi: chunk del .rar accettato');
  const rarChiudi = await req('POST', '/api/app/gestione/spedizioni/' + spedRarId + '/chiudi', {}, tok);
  assert(rarChiudi.status === 200 && rarChiudi.json().ok, 'crediti archivi: chiusura spedizione col RAR');
  const pratRar = await req('POST', '/api/app/gestione/crediti',
    { tenant: 'email:cedente@e2e.it', tipologia: 'superbonus110', etichetta: 'Superbonus Rossi RAR', multiutenza: false, annoCredito: 2023, importi: { snRiconosciuto: 60000, prezzoRichiesto: 48000 } }, tok);
  assert(pratRar.status === 200 && pratRar.json().ok, 'crediti archivi: pratica per la prova del RAR');
  /* La chiusura ha gia' estratto il RAR (passata incrementale all'arrivo);
   * la pratica nasce dopo: serve la rianalisi completa esplicita per
   * collegare gli archivi gia' estratti alle voci della pratica nuova. */
  const analisiRar = await req('POST', '/api/app/gestione/crediti/analizza', { tenant: 'email:cedente@e2e.it', tutto: true }, tok);
  const statRar = analisiRar.json().analisi ? analisiRar.json().analisi.zip : null;
  assert(analisiRar.status === 200 && statRar && statRar.archivi >= 1 && statRar.annidati >= 1,
    'crediti archivi: la rianalisi completa apre il .rar e scende nello .zip annidato (archivi e annidati contati)');
  const entryRar = 'interno.zip/Visura pre intervento.pdf';
  assert((analisiRar.json().analisi.associazioni || []).some((a) => a.voce === 'sb-visura-pre' && a.entry === entryRar && a.pratica === pratRar.json().pratica.codice),
    'crediti archivi: il documento dentro rar>zip e\u2019 proposto sulla voce giusta con la entry composta');
  const analisiRarInc = await req('POST', '/api/app/gestione/crediti/analizza', { tenant: 'email:cedente@e2e.it' }, tok);
  assert(analisiRarInc.status === 200 && analisiRarInc.json().analisi.zip && analisiRarInc.json().analisi.zip.archivi >= 1,
    'crediti archivi: anche la passata incrementale riapre il RAR già estratto');
  const dlRar = await req('GET', '/api/app/gestione/spedizioni/' + spedRarId + '/files/' + rarFile.json().file.id + '?entry=' + encodeURIComponent(entryRar), null, tok);
  assert(dlRar.status === 200 && Buffer.compare(dlRar.buf, corpoVisuraRar) === 0,
    'crediti archivi: il file dentro rar>zip si scarica identico via ?entry= (status ' + dlRar.status + ', body ' + dlRar.buf.toString('utf8').slice(0, 120) + ')');
  const pratRarElim = await req('DELETE', '/api/app/gestione/crediti/' + pratRar.json().pratica.id, null, tok);
  assert(pratRarElim.status === 200, 'crediti archivi: pulizia pratica di prova del RAR');

  const spedRarErr = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'rar-corrotto-sintetico', conservazione: true, tenant: 'email:cedente@e2e.it' }, tok);
  assert(spedRarErr.status === 200 && spedRarErr.json().ok, 'crediti archivi: Dataroom per il RAR corrotto sintetico');
  const spedRarErrId = spedRarErr.json().spedizione.id;
  const corpoRarErr = Buffer.from('non e un archivio RAR valido');
  const rarErrFile = await req('POST', '/api/app/gestione/spedizioni/' + spedRarErrId + '/files',
    { nome: 'rar-corrotto.rar', dimensione: corpoRarErr.length }, tok);
  const rarErrChunk = await spedRaw('/api/app/gestione/spedizioni/' + spedRarErrId + '/files/' + rarErrFile.json().file.id + '/0', corpoRarErr, tok);
  assert(rarErrChunk.status === 200 && rarErrChunk.json().ok, 'crediti archivi: chunk del RAR corrotto accettato');
  const rarErrChiudi = await req('POST', '/api/app/gestione/spedizioni/' + spedRarErrId + '/chiudi?asincrono=1', {}, tok);
  assert(rarErrChiudi.status === 202 && rarErrChiudi.json().job, 'crediti archivi: il RAR corrotto avvia un job asincrono');
  let jobRarErr = null;
  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const dettaglio = await req('GET', '/api/app/gestione/crediti-disamine/' + rarErrChiudi.json().job.id, null, tok);
    if (dettaglio.status === 200 && ['completata', 'errore'].includes(dettaglio.json().job.stato)) { jobRarErr = dettaglio.json().job; break; }
  }
  assert(jobRarErr && jobRarErr.stato === 'errore' && /Estrazione archivio non riuscita/.test(jobRarErr.error || ''),
    'crediti archivi: il RAR illeggibile produce un errore esplicito nel job');
  const analisiRarErr = await req('POST', '/api/app/gestione/crediti/analizza', { tenant: 'email:cedente@e2e.it' }, tok);
  assert(analisiRarErr.status === 400 && /Estrazione archivio non riuscita/.test(analisiRarErr.json().error || ''),
    'crediti archivi: il RAR fallito non viene marcato come estratto e può essere riproviato');
  const spedRarErrElim = await req('DELETE', '/api/app/gestione/spedizioni/' + spedRarErrId, null, tok);
  assert(spedRarErrElim.status === 200, 'crediti archivi: pulizia Dataroom RAR corrotto');

  const tenantAmb = 'email:senza-pratica@e2e.it';
  const spedAmb = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'archivio-con-ambigui-sintetico', conservazione: true, tenant: tenantAmb }, tok);
  assert(spedAmb.status === 200 && spedAmb.json().ok, 'crediti archivi: dataroom per il test degli ambigui');
  const spedAmbId = spedAmb.json().spedizione.id;
  const rarAmb = creaRarE2e([{ nome: 'foto-cantiere.jpg.p7m', dati: Buffer.from('synthetic ambiguous file') }]);
  const fileAmb = await req('POST', '/api/app/gestione/spedizioni/' + spedAmbId + '/files',
    { nome: 'ambigui.rar', dimensione: rarAmb.length }, tok);
  assert(fileAmb.status === 200, 'crediti archivi: registrazione RAR con ambigui');
  const chunkAmb = await spedRaw('/api/app/gestione/spedizioni/' + spedAmbId + '/files/' + fileAmb.json().file.id + '/0', rarAmb, tok);
  assert(chunkAmb.status === 200, 'crediti archivi: chunk RAR con ambigui');
  const chiudiAmb = await req('POST', '/api/app/gestione/spedizioni/' + spedAmbId + '/chiudi?asincrono=1', {}, tok);
  assert(chiudiAmb.status === 202 && chiudiAmb.json().job, 'crediti archivi: job per archivio con ambigui');
  let jobAmb = null;
  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const dettaglio = await req('GET', '/api/app/gestione/crediti-disamine/' + chiudiAmb.json().job.id, null, tok);
    if (dettaglio.status === 200 && ['completata', 'errore'].includes(dettaglio.json().job.stato)) { jobAmb = dettaglio.json().job; break; }
  }
  assert(jobAmb && jobAmb.stato === 'completata', 'crediti archivi: il job con ambigui termina: ' + JSON.stringify(jobAmb));
  assert(jobAmb.risultato.analisi.archiviConAmbigui >= 1 && jobAmb.risultato.analisi.archiviSegnati === 0,
    'crediti archivi: un archivio con ambigui non viene marcato come già lavorato');
  const secondoAmb = await req('POST', '/api/app/gestione/crediti/analizza', { tenant: tenantAmb, asincrono: true }, tok);
  assert(secondoAmb.status === 202 && secondoAmb.json().job, 'crediti archivi: seconda passata per archivio con ambigui');
  let jobAmb2 = null;
  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const dettaglio = await req('GET', '/api/app/gestione/crediti-disamine/' + secondoAmb.json().job.id, null, tok);
    if (dettaglio.status === 200 && ['completata', 'errore'].includes(dettaglio.json().job.stato)) { jobAmb2 = dettaglio.json().job; break; }
  }
  assert(jobAmb2 && jobAmb2.stato === 'completata' && jobAmb2.risultato.analisi.zip && jobAmb2.risultato.analisi.zip.archivi >= 1,
    'crediti archivi: la passata successiva rilegge davvero l’archivio con ambigui');
  await req('DELETE', '/api/app/gestione/spedizioni/' + spedAmbId, null, tok);

  const spedManifesto = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'dataroom-senza-conservazione-sintetico', conservazione: false, tenant: 'email:cedente@e2e.it' }, tok);
  assert(spedManifesto.status === 200 && spedManifesto.json().ok, 'crediti archivi: Dataroom manifesto sintetico');
  const spedManifestoId = spedManifesto.json().spedizione.id;
  const manifestoFile = await req('POST', '/api/app/gestione/spedizioni/' + spedManifestoId + '/files',
    { nome: 'manifesto-sintetico.rar', dimensione: corpoRarErr.length }, tok);
  const manifestoChunk = await spedRaw('/api/app/gestione/spedizioni/' + spedManifestoId + '/files/' + manifestoFile.json().file.id + '/0', corpoRarErr, tok);
  assert(manifestoChunk.status === 200 && manifestoChunk.json().ok, 'crediti archivi: file manifesto synthetic accettato');
  const manifestoChiudi = await req('POST', '/api/app/gestione/spedizioni/' + spedManifestoId + '/chiudi?asincrono=1', {}, tok);
  assert(manifestoChiudi.status === 202 && manifestoChiudi.json().job, 'crediti archivi: dataroom manifesto avvia il job');
  let jobManifesto = null;
  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const dettaglio = await req('GET', '/api/app/gestione/crediti-disamine/' + manifestoChiudi.json().job.id, null, tok);
    if (dettaglio.status === 200 && ['completata', 'errore'].includes(dettaglio.json().job.stato)) { jobManifesto = dettaglio.json().job; break; }
  }
  assert(jobManifesto && jobManifesto.stato === 'errore' && /Conservazione mancante/.test(jobManifesto.error || ''),
    'crediti archivi: la mancanza di conservazione è distinta dagli altri errori');
  const devManifesto = await req('GET', '/api/app/gestione/crediti-sviluppo?job=' + encodeURIComponent(manifestoChiudi.json().job.id), null, tok);
  assert(devManifesto.status === 200 && devManifesto.json().job && devManifesto.json().job.log.some((e) => /Conservazione mancante/.test(e.dettaglio || '')),
    'crediti sviluppo: il log V6crediti mostra la causa della mancanza di conservazione');
  const spedManifestoElim = await req('DELETE', '/api/app/gestione/spedizioni/' + spedManifestoId, null, tok);
  assert(spedManifestoElim.status === 200, 'crediti archivi: pulizia Dataroom manifesto');

  /* Impostazioni OCR dalla console V6crediti: chiave salvata e mai restituita,
   * precedenza sulla variabile d'ambiente, contatore di pagine processate. */
  const ocrImp = await req('GET', '/api/app/gestione/crediti-impostazioni', null, tok);
  assert(ocrImp.status === 200 && ocrImp.json().ocr.attiva === true && ocrImp.json().ocr.fonte === 'ambiente' && ocrImp.json().ocr.pagine >= 1,
    'crediti impostazioni: stato OCR fotografato (fonte ambiente, pagine contate) senza mai restituire la chiave');
  const ocrImpAzienda = await req('GET', '/api/app/gestione/crediti-impostazioni', null, loginForma.json().token);
  assert(ocrImpAzienda.status === 403, 'crediti impostazioni: l\u2019azienda non tocca le impostazioni OCR');
  const ocrCorta = await req('POST', '/api/app/gestione/crediti-impostazioni', { chiave: 'corta' }, tok);
  assert(ocrCorta.status === 400, 'crediti impostazioni: chiave troppo corta rifiutata');
  const ocrSalva = await req('POST', '/api/app/gestione/crediti-impostazioni', { chiave: 'chiave-dash-e2e-12345678' }, tok);
  assert(ocrSalva.status === 200 && ocrSalva.json().ocr.fonte === 'dashboard' && !JSON.stringify(ocrSalva.json()).includes('chiave-dash-e2e'),
    'crediti impostazioni: chiave salvata dalla console con precedenza sull\u2019ambiente, mai restituita nella risposta');
  const paginePrima = ocrSalva.json().ocr.pagine;
  const spedDurc = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'durc-rossi', dichiarati: 1, conservazione: true, tenant: 'email:cedente@e2e.it' }, tok);
  assert(spedDurc.status === 200 && spedDurc.json().ok, 'crediti impostazioni: nuova spedizione per il cedente');
  const spedDurcId = spedDurc.json().spedizione.id;
  const spedDurcFile = await req('POST', '/api/app/gestione/spedizioni/' + spedDurcId + '/files',
    { nome: 'durc-rossi.pdf', dimensione: corpoA.length }, tok);
  const spedDurcChunk = await spedRaw('/api/app/gestione/spedizioni/' + spedDurcId + '/files/' + spedDurcFile.json().file.id + '/0', corpoA, tok);
  assert(spedDurcFile.status === 200 && spedDurcChunk.status === 200, 'crediti impostazioni: file DURC caricato per il cedente');
  const spedDurcChiudi = await req('POST', '/api/app/gestione/spedizioni/' + spedDurcId + '/chiudi', {}, tok);
  const verDurc = spedDurcChiudi.json().analisi && spedDurcChiudi.json().analisi.verifiche;
  assert(spedDurcChiudi.status === 200 && verDurc && verDurc.attiva === true && verDurc.pagine >= 1,
    'crediti impostazioni: l\u2019analisi alla chiusura usa la chiave salvata e conta le pagine OCR');
  assert(verDurc.esiti.some((x) => x.ocrProvider === 'mistral' && x.ocrFallback === false),
    'crediti OCR e2e: con il locale disattivato Mistral legge il documento e registra il provider');
  const ocrDopo = await req('GET', '/api/app/gestione/crediti-impostazioni', null, tok);
  assert(ocrDopo.status === 200 && ocrDopo.json().ocr.pagine > paginePrima,
    'crediti impostazioni: il contatore di pagine OCR cresce con le analisi');
  const ocrRim = await req('POST', '/api/app/gestione/crediti-impostazioni', { chiave: '' }, tok);
  assert(ocrRim.status === 200 && ocrRim.json().ocr.fonte === 'ambiente',
    'crediti impostazioni: chiave rimossa -> il sistema ripiega sulla variabile d\u2019ambiente');

  /* Conferma in batch + lettura completa del report: le proposte (documento
   * arrivato, esito da confermare) si distinguono dai veri mancanti. */
  const confAzienda = await req('POST', '/api/app/gestione/crediti-cedenti/conferma', { tenant: 'email:cedente@e2e.it' }, loginForma.json().token);
  assert(confAzienda.status === 403, 'crediti batch: l\u2019azienda non puo\u2019 confermare in blocco');
  const confKyc = await req('POST', '/api/app/gestione/crediti-cedenti/conferma', { tenant: 'email:cedente@e2e.it' }, tok);
  const kycDopoBatch = await req('GET', '/api/app/gestione/crediti-cedente?tenant=' + encodeURIComponent('email:cedente@e2e.it'), null, tok);
  const voceDurc = kycDopoBatch.json().scheda.voci.find((v) => v.codice === 'kyc-durc');
  assert(confKyc.status === 200 && confKyc.json().ok && confKyc.json().confermate === 0
    && voceDurc && voceDurc.esito === 'ok' && voceDurc.stato === 'certificata' && voceDurc.esitoAuto === true,
    'crediti auto: il DURC arriva gia\u2019 compilato dall\u2019analisi di chiusura (auto) e il batch non ha piu\u2019 nulla da confermare');
  const pratBatch = await req('POST', '/api/app/gestione/crediti',
    { tenant: 'email:cedente@e2e.it', tipologia: 'superbonus110', etichetta: 'Superbonus Rossi batch', multiutenza: false }, tok);
  assert(pratBatch.status === 200, 'crediti batch: pratica di prova creata');
  const pratBatchId = pratBatch.json().pratica.id;
  const spedFat = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'fatture-rossi', dichiarati: 1, conservazione: true, tenant: 'email:cedente@e2e.it' }, tok);
  const spedFatId = spedFat.json().spedizione.id;
  const spedFatFile = await req('POST', '/api/app/gestione/spedizioni/' + spedFatId + '/files',
    { nome: 'fatture-lavori.pdf', dimensione: corpoA.length }, tok);
  await spedRaw('/api/app/gestione/spedizioni/' + spedFatId + '/files/' + spedFatFile.json().file.id + '/0', corpoA, tok);
  const spedFatChiudi = await req('POST', '/api/app/gestione/spedizioni/' + spedFatId + '/chiudi', {}, tok);
  assert(spedFatChiudi.status === 200 && (spedFatChiudi.json().analisi.associazioni || []).some((a) => a.voce === 'sb-fatture'),
    'crediti batch: le fatture vengono proposte sulla checklist della pratica');
  const dettaglioPrima = await req('GET', '/api/app/gestione/crediti/' + pratBatchId, null, tok);
  const voceFatBatch = dettaglioPrima.json().pratica.voci.find((v) => v.codice === 'sb-fatture');
  assert(dettaglioPrima.status === 200 && voceFatBatch && voceFatBatch.esito === 'ok' && voceFatBatch.esitoAuto === true
    && !(dettaglioPrima.json().pratica.inAttesa || []).includes('sb-fatture') && dettaglioPrima.json().pratica.copertura >= 0,
    'crediti auto: le fatture arrivano gia\u2019 compilate in automatico, senza passare da "in attesa di conferma"');
  const confPratica = await req('POST', '/api/app/gestione/crediti/' + pratBatchId + '/conferma', {}, tok);
  assert(confPratica.status === 200 && confPratica.json().ok && confPratica.json().confermate === 0
    && confPratica.json().pratica.voci.find((v) => v.codice === 'sb-fatture').esito === 'ok',
    'crediti auto: il batch non ha nulla da confermare perche\u2019 il sistema ha gia\u2019 compilato tutto');
  const pratBatchElim = await req('DELETE', '/api/app/gestione/crediti/' + pratBatchId, null, tok);
  assert(pratBatchElim.status === 200, 'crediti batch: pulizia pratica di prova');

  /* Fase operativa: cassetto fiscale (riconciliazione assistita), lotti e
   * scadenze del piano di rimedio. Solo l'operatore li tocca. */
  const scadAzienda = await req('GET', '/api/app/gestione/crediti-scadenze', null, loginForma.json().token);
  assert(scadAzienda.status === 403, 'crediti scadenze: l\u2019azienda non tocca gli avvisi del rimedio');
  const scadLista = await req('GET', '/api/app/gestione/crediti-scadenze', null, tok);
  assert(scadLista.status === 200 && Array.isArray(scadLista.json().scadenze),
    'crediti scadenze: la lista delle scadenze del piano di rimedio per l\u2019operatore');
  const scadInvio = await req('POST', '/api/app/gestione/crediti-scadenze', {}, tok);
  assert(scadInvio.status === 200 && scadInvio.json().ok,
    'crediti scadenze: invio senza scadenze aperte risponde ok');

  const pCas = await req('POST', '/api/app/gestione/crediti',
    { tenant: 'email:cedente@e2e.it', tipologia: 'superbonus110', etichetta: 'Cassetto e2e', multiutenza: false }, tok);
  const pCasId = pCas.json().pratica.id;
  const casAzienda = await req('POST', '/api/app/gestione/crediti/' + pCasId + '/cassetto',
    { azione: 'proponi' }, loginForma.json().token);
  assert(casAzienda.status === 403, 'crediti cassetto: l\u2019azienda non riconcilia il cassetto');
  const spedCas = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'cassetto-rossi', dichiarati: 1, conservazione: true, tenant: 'email:cedente@e2e.it' }, tok);
  const spedCasId = spedCas.json().spedizione.id;
  const corpoCas = Buffer.from('CREDITI CESSIONE\n2023 100.000,00 sospesa\n2024 50.000,00 attiva');
  const casFile = await req('POST', '/api/app/gestione/spedizioni/' + spedCasId + '/files',
    { nome: 'estratto-cassetto.txt', dimensione: corpoCas.length }, tok);
  await spedRaw('/api/app/gestione/spedizioni/' + spedCasId + '/files/' + casFile.json().file.id + '/0', corpoCas, tok);
  await req('POST', '/api/app/gestione/spedizioni/' + spedCasId + '/chiudi', {}, tok);
  const casProponi = await req('POST', '/api/app/gestione/crediti/' + pCasId + '/cassetto',
    { azione: 'proponi', spedizioneId: spedCasId, fileId: casFile.json().file.id }, tok);
  assert(casProponi.status === 200 && casProponi.json().righe.length === 2
    && casProponi.json().righe[0].statoCassetto === 'sospeso' && casProponi.json().righe[1].statoCassetto === null,
    'crediti cassetto: l\u2019estratto caricato viene letto (2 annualita\u2019, stato sospeso su 2023)');
  assert((casProponi.json().discrepanze || []).length >= 2,
    'crediti cassetto: le discrepanze (quote assenti nella pratica) vengono proposte all\u2019operatore');
  const casConf = await req('POST', '/api/app/gestione/crediti/' + pCasId + '/cassetto', {
    azione: 'conferma',
    quote: casProponi.json().righe,
    discrepanze: casProponi.json().discrepanze,
    estratto: { spedizioneId: spedCasId, fileId: casFile.json().file.id, nome: 'estratto-cassetto.txt' },
    fonte: casProponi.json().fonte
  }, tok);
  assert(casConf.status === 200 && casConf.json().ok && casConf.json().pratica.quote.length === 2
    && casConf.json().pratica.cassetto.riconciliatoAt,
    'crediti cassetto: conferma applica le quote e registra la riconciliazione');
  assert(casConf.json().pratica.esitoCredito.esito === 'da-depurare',
    'crediti cassetto: la quota 2023 sospesa degrada il credito a da-depurare');

  /* Cassetto della piattaforma AE in PDF: il parser posizionale legge le
   * tabelle «Monitoraggio crediti tracciabili» e propone le quote per anno. */
  const PDFDocumentE2e = require('../server/node_modules/pdf-lib').PDFDocument;
  const StandardFontsE2e = require('../server/node_modules/pdf-lib').StandardFonts;
  const docCas = await PDFDocumentE2e.create();
  const fontCas = await docCas.embedFont(StandardFontsE2e.Helvetica);
  const pgCas = docCas.addPage([595.28, 841.89]);
  const aDxCas = (y, dx, s) => pgCas.drawText(s, { x: dx - fontCas.widthOfTextAtSize(s, 7), y, size: 7, font: fontCas });
  const colDxCas = [128.6, 165, 189.7, 229.1, 265.5, 297.2, 329.9, 370, 405.1, 440.5, 475.9, 522.3, 547.9];
  pgCas.drawText('Utenza di lavoro : 09941860968', { x: 355, y: 767, size: 7, font: fontCas });
  pgCas.drawText('CEDENTE TEST SRL', { x: 355, y: 756, size: 7, font: fontCas });
  pgCas.drawText('Codice tributo 7711 - SCONTO TEST', { x: 200, y: 640, size: 7, font: fontCas });
  const valsCas = ['0,00', '12.000,00', '0,00', '0,00', '12.000,00', '0,00', '0,00', '0,00', '0,00', '0,00', '0,00', '0,00', '0,00'];
  pgCas.drawText('2023', { x: 43, y: 572, size: 7, font: fontCas });
  valsCas.forEach((v, i) => aDxCas(572, colDxCas[i], v));
  pgCas.drawText('Totale', { x: 58, y: 524, size: 7, font: fontCas });
  valsCas.forEach((v, i) => aDxCas(524, colDxCas[i], v));
  const pdfCas = Buffer.from(await docCas.save());
  const spedCasPdf = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'cassetto-piattaforma', dichiarati: 1, conservazione: true, tenant: 'email:cedente@e2e.it' }, tok);
  const spedCasPdfId = spedCasPdf.json().spedizione.id;
  const casPdfFile = await req('POST', '/api/app/gestione/spedizioni/' + spedCasPdfId + '/files',
    { nome: 'cassetto-ae.pdf', dimensione: pdfCas.length }, tok);
  await spedRaw('/api/app/gestione/spedizioni/' + spedCasPdfId + '/files/' + casPdfFile.json().file.id + '/0', pdfCas, tok);
  await req('POST', '/api/app/gestione/spedizioni/' + spedCasPdfId + '/chiudi', {}, tok);
  const pCasPdf = await req('POST', '/api/app/gestione/crediti',
    { tenant: 'email:cedente@e2e.it', tipologia: 'superbonus110', etichetta: 'Cassetto PDF e2e', multiutenza: false }, tok);
  const casPdfProponi = await req('POST', '/api/app/gestione/crediti/' + pCasPdf.json().pratica.id + '/cassetto',
    { azione: 'proponi', spedizioneId: spedCasPdfId, fileId: casPdfFile.json().file.id }, tok);
  const casPdfJson = casPdfProponi.status === 200 ? casPdfProponi.json() : null;
  assert(casPdfProponi.status === 200 && casPdfJson.piattaforma && casPdfJson.piattaforma.sezioni.length === 1
    && casPdfJson.piattaforma.controlli.length === 0 && casPdfJson.piattaforma.intestazione.ragioneSociale === 'CEDENTE TEST SRL',
    'crediti cassetto PDF: il parser posizionale riconosce la piattaforma AE (sezioni, controlli, intestazione)');
  assert(casPdfJson.righe.length === 1 && casPdfJson.righe[0].anno === 2023
    && casPdfJson.righe[0].importoNominale === 12000 && casPdfJson.righe[0].statoCassetto === 'ceduto',
    'crediti cassetto PDF: la quota proposta per anno ha l\u2019importo accettato e lo stato ceduto (residuo zero)');

  /* Cassetto a livello AZIENDA: il CSV «Lista Movimenti» della Piattaforma
   * AE si carica una volta per cedente e vale per tutte le pratiche
   * cantiere; la riconciliazione somma le quote dei cantieri contro il
   * cassetto e il report azienda certifica il quadro. */
  const cassAzNoTok = await req('POST', '/api/app/gestione/crediti-cassetto-azienda', { azione: 'riconcilia', tenant: 'email:cedente@e2e.it' });
  assert(cassAzNoTok.status === 401, 'crediti cassetto azienda: senza token -> 401');
  const cassAzAzienda = await req('POST', '/api/app/gestione/crediti-cassetto-azienda',
    { azione: 'riconcilia', tenant: 'email:cedente@e2e.it' }, loginForma.json().token);
  assert(cassAzAzienda.status === 403, 'crediti cassetto azienda: l\u2019azienda non tocca il cassetto azienda');
  const csvAzienda = [
    '"Lista Movimenti, filtri indicati:  "',
    '" Stato : accettati; "',
    '" Tributo :7719;"',
    'ID registrazione;Cedente;Cessionario;Tipo agevolazione;Codice Tributo;Anno riferimento;Importo;Data cessione;Ora cessione;Data accettazione/rifiuto;Ora accettazione/rifiuto;Prima cessione;Stato;Cedibilita\';Codice identificativo univoco',
    '2023-05-10-01;"RSSMRA80A01H501K";"09941860968";"SCONTO SUPERBONUS 110";7719;2024;50.000,00;10/05/2023;"";10/05/2023;14:37:23;SI;ACCETTATO;cedibile a chiunque;230430161-000001',
    '2023-05-10-02;"RSSMRA80A01H501K";"09941860968";"SCONTO SUPERBONUS 110";7719;2025;10.000,00;10/05/2023;"";10/05/2023;14:37:23;SI;ACCETTATO;cedibile a chiunque;230430161-000002'
  ].join('\r\n');
  const spedCsvAz = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'lista-movimenti-azienda', dichiarati: 1, conservazione: true, tenant: 'email:cedente@e2e.it' }, tok);
  const spedCsvAzId = spedCsvAz.json().spedizione.id;
  const csvAzFile = await req('POST', '/api/app/gestione/spedizioni/' + spedCsvAzId + '/files',
    { nome: 'ListaMovimentiCrediti.csv', dimensione: Buffer.byteLength(csvAzienda) }, tok);
  await spedRaw('/api/app/gestione/spedizioni/' + spedCsvAzId + '/files/' + csvAzFile.json().file.id + '/0', Buffer.from(csvAzienda, 'utf8'), tok);
  await req('POST', '/api/app/gestione/spedizioni/' + spedCsvAzId + '/chiudi', {}, tok);
  const cassAzProponi = await req('POST', '/api/app/gestione/crediti-cassetto-azienda',
    { azione: 'proponi', tenant: 'email:cedente@e2e.it', spedizioneId: spedCsvAzId, fileId: csvAzFile.json().file.id }, tok);
  assert(cassAzProponi.status === 200 && cassAzProponi.json().tipo === 'csv'
    && cassAzProponi.json().parse.movimenti.length === 2 && cassAzProponi.json().parse.aggregato.totale === 60000
    && cassAzProponi.json().parse.filtri.length === 3,
    'crediti cassetto azienda: il CSV Lista Movimenti viene letto (2 movimenti, 60.000, filtri AE)');
  const cassAzConf = await req('POST', '/api/app/gestione/crediti-cassetto-azienda', {
    azione: 'conferma', tenant: 'email:cedente@e2e.it', tipo: cassAzProponi.json().tipo,
    parse: cassAzProponi.json().parse, fonte: cassAzProponi.json().fonte
  }, tok);
  assert(cassAzConf.status === 200 && cassAzConf.json().ok && cassAzConf.json().cassetto.aggregatoCsv.totale === 60000,
    'crediti cassetto azienda: la conferma carica il cassetto a livello cedente');
  const cassettiOp = await req('GET', '/api/app/gestione/crediti-cassetti', null, tok);
  assert(cassettiOp.status === 200 && (cassettiOp.json().cassetti || []).some((c) => c.tenant === 'email:cedente@e2e.it'
    && c.fonteCsv && c.fonteCsv.nome === 'ListaMovimentiCrediti.csv' && c.totaleCsv === 60000),
    'crediti cassetti: l’operatore vede azienda, fonte CSV e totale del cassetto');
  const cassettiAzienda = await req('GET', '/api/app/gestione/crediti-cassetti', null, loginForma.json().token);
  assert(cassettiAzienda.status === 403, 'crediti cassetti: l’azienda non legge il registro operatorio');
  const cassAzRic = await req('POST', '/api/app/gestione/crediti-cassetto-azienda',
    { azione: 'riconcilia', tenant: 'email:cedente@e2e.it' }, tok);
  const cassAzRicJ = cassAzRic.status === 200 ? cassAzRic.json() : null;
  assert(cassAzRic.status === 200 && cassAzRicJ.ok && cassAzRicJ.quoteVsCassetto.length >= 2,
    'crediti cassetto azienda: la riconciliazione confronta le quote dei cantieri col cassetto');
  const repAzAzienda = await req('POST', '/api/app/gestione/crediti-report-azienda',
    { tenant: 'email:cedente@e2e.it' }, loginForma.json().token);
  assert(repAzAzienda.status === 403, 'crediti report azienda: l\u2019azienda non genera il report del portafoglio');
  const repAz = await req('POST', '/api/app/gestione/crediti-report-azienda',
    { tenant: 'email:cedente@e2e.it' }, tok);
  assert(repAz.status === 200 && repAz.json().ok && repAz.json().reportPdf.length > 1000 && repAz.json().reportVersione,
    'crediti report azienda: il PDF del portafoglio azienda si genera, si certifica e registra la versione Drive');

  /* Lotto: solo quote di crediti completi, sconto implicito, report PDF. */
  const pLotto = await req('POST', '/api/app/gestione/crediti',
    { tenant: 'email:cedente@e2e.it', tipologia: 'superbonus110', etichetta: 'Lotto e2e', multiutenza: false }, tok);
  const pLottoId = pLotto.json().pratica.id;
  const detLotto = await req('GET', '/api/app/gestione/crediti/' + pLottoId, null, tok);
  for (const v of detLotto.json().pratica.voci) {
    await req('POST', '/api/app/gestione/crediti/' + pLottoId + '/voci/' + v.codice + '/associa',
      { spedizioneId: spedFatId, fileId: spedFatFile.json().file.id }, tok);
    await req('POST', '/api/app/gestione/crediti/' + pLottoId + '/voci/' + v.codice, { esito: 'ok' }, tok);
  }
  await req('POST', '/api/app/gestione/crediti/' + pLottoId,
    { quote: [{ anno: 2023, importoNominale: 50000, importoCedibile: 45000, statoCassetto: 'attivo' }] }, tok);

  const lottoRif = await req('POST', '/api/app/gestione/crediti-lotti',
    { tenant: 'email:cedente@e2e.it', nome: 'Lotto e2e', quote: [{ praticaCodice: pCas.json().pratica.codice, anno: 2023 }] }, tok);
  assert(lottoRif.status === 400 && /completa/.test(lottoRif.json().error),
    'crediti lotti: quota di un credito da-depurare rifiutata col motivo');
  const lottoOk = await req('POST', '/api/app/gestione/crediti-lotti',
    { tenant: 'email:cedente@e2e.it', nome: 'Lotto e2e', quote: [{ praticaCodice: pLotto.json().pratica.codice, anno: 2023 }], prezzoProposto: 40000 }, tok);
  assert(lottoOk.status === 200 && lottoOk.json().ok && lottoOk.json().lotto.cedibile === 45000
    && lottoOk.json().lotto.sconto === 11,
    'crediti lotti: lotto creato dal credito completo con sconto implicito 11%');
  const lottiLista = await req('GET', '/api/app/gestione/crediti-lotti', null, tok);
  assert(lottiLista.status === 200 && lottiLista.json().lotti.some((l) => l.id === lottoOk.json().lotto.id),
    'crediti lotti: la lista include il lotto creato');
  const lottoRep = await req('POST', '/api/app/gestione/crediti-lotti/' + lottoOk.json().lotto.id + '/report', {}, tok);
  assert(lottoRep.status === 200 && lottoRep.json().ok && lottoRep.json().reportPdf && lottoRep.json().reportVersione
    && Buffer.from(lottoRep.json().reportPdf, 'base64').subarray(0, 5).toString() === '%PDF-',
    'crediti lotti: il report del lotto e\u2019 un PDF' + (lottoRep.json().cid ? ' certificato (' + lottoRep.json().cid + ')' : ''));
  const lottoElim = await req('DELETE', '/api/app/gestione/crediti-lotti/' + lottoOk.json().lotto.id, null, tok);
  assert(lottoElim.status === 200 && lottoElim.json().ok, 'crediti lotti: eliminazione del lotto di prova');

  /* Norme e prezzi di mercato: solo operatore, fonte sempre obbligatoria. */
  const normeAz = await req('GET', '/api/app/gestione/crediti-norme', null, loginForma.json().token);
  assert(normeAz.status === 403, 'crediti norme: l\u2019azienda non tocca la tabella delle norme');
  const normeGet = await req('GET', '/api/app/gestione/crediti-norme', null, tok);
  assert(normeGet.status === 200 && normeGet.json().norme.length >= 7
    && normeGet.json().norme.every((n) => n.fonte),
    'crediti norme: tabella di default con aliquote, quote e massimali, ognuna con la fonte');
  const normaErr = await req('POST', '/api/app/gestione/crediti-norme', { id: 'aliquota-2025', valore: 60 }, tok);
  assert(normaErr.status === 400 && /fonte/.test(normaErr.json().error),
    'crediti norme: aggiornamento senza fonte rifiutato');
  const normaOk = await req('POST', '/api/app/gestione/crediti-norme',
    { id: 'aliquota-2025', valore: 60, fonte: 'DL prova e2e art. 1' }, tok);
  assert(normaOk.status === 200 && normaOk.json().norma.valore === 60 && normaOk.json().norma.default === 65,
    'crediti norme: aggiornamento con fonte salva il valore e conserva il default');

  const cmpGet = await req('GET', '/api/app/gestione/crediti-comparabili', null, tok);
  assert(cmpGet.status === 200 && cmpGet.json().comparabili.some((c) => c.default && c.fonte),
    'crediti prezzi: i comparabili pubblici con fonte sono in lista di default');
  const cmpErr = await req('POST', '/api/app/gestione/crediti-comparabili',
    { anno: 2024, esito: 'completo', nominale: 100000, prezzo: 78000 }, tok);
  assert(cmpErr.status === 400 && /fonte/.test(cmpErr.json().error),
    'crediti prezzi: comparabile senza fonte rifiutato');
  const cmpOk = await req('POST', '/api/app/gestione/crediti-comparabili',
    { anno: 2024, esito: 'completo', nominale: 100000, prezzo: 78000, fonte: 'Deal e2e con Banca X' }, tok);
  assert(cmpOk.status === 200 && cmpOk.json().comparabile.sconto === 22,
    'crediti prezzi: comparabile aggiunto con sconto calcolato (22%)');
  const cmpPubblicoElim = await req('DELETE', '/api/app/gestione/crediti-comparabili/cmp-pubblico-1', null, tok);
  assert(cmpPubblicoElim.status === 404,
    'crediti prezzi: i comparabili pubblici non si eliminano');
  const cmpElim = await req('DELETE', '/api/app/gestione/crediti-comparabili/' + cmpOk.json().comparabile.id, null, tok);
  assert(cmpElim.status === 200 && cmpElim.json().ok,
    'crediti prezzi: il comparabile dell\u2019operatore si elimina');

  await req('DELETE', '/api/app/gestione/crediti/' + pCasId, null, tok);
  await req('DELETE', '/api/app/gestione/crediti/' + pLottoId, null, tok);

  /* Acquisto di crediti IVA e Industria 5.0: due acquisti completi
   * (analisi -> auto-compilazione -> riconferma -> lotto -> report) e il
   * lotto NPL separato quando emerge un difetto insanabile. */
  /* Il registro cedenti da il nome azienda: la verifica del contenuto OCR
   * cerca la ragione sociale nel documento, senza registro la due diligence
   * trattiene le voci per l'operatore (giusto, ma qui vogliamo l'auto). */
  const cedIva = await req('POST', '/api/app/gestione/crediti-cedenti', { nome: 'Rossi Costruzioni Srl', email: 'iva@e2e.it' }, tok);
  const cedI5 = await req('POST', '/api/app/gestione/crediti-cedenti', { nome: 'Rossi Costruzioni Srl', email: 'i5@e2e.it' }, tok);
  assert(cedIva.status === 200 && cedI5.status === 200,
    'crediti acquisti: cedenti IVA e 5.0 registrati nel registro con la loro ragione sociale');
  const pratIva = await req('POST', '/api/app/gestione/crediti',
    { tenant: 'email:iva@e2e.it', tipologia: 'crediti-iva', etichetta: 'Cessione IVA Rossi', sottotipologia: 'recupero-patrimonio', annoCredito: 2024, importi: { snRiconosciuto: 60000, prezzoRichiesto: 60000 } }, tok);
  assert(pratIva.status === 200 && pratIva.json().pratica.voci.some((v) => v.codice === 'iva-opzione-ae'),
    'crediti iva: pratica aperta sul template crediti IVA (sottotipologia recupero-patrimonio)');
  const pratIvaId = pratIva.json().pratica.id;
  const spedIva = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'pacchetto-iva', dichiarati: 2, conservazione: true, tenant: 'email:iva@e2e.it' }, tok);
  const spedIvaId = spedIva.json().spedizione.id;
  const fileOpz = await req('POST', '/api/app/gestione/spedizioni/' + spedIvaId + '/files',
    { nome: 'opzione-iva-rossi.pdf', dimensione: corpoA.length }, tok);
  const chunkOpz = await spedRaw('/api/app/gestione/spedizioni/' + spedIvaId + '/files/' + fileOpz.json().file.id + '/0', corpoA, tok);
  const fileFatIva = await req('POST', '/api/app/gestione/spedizioni/' + spedIvaId + '/files',
    { nome: 'fatture-lavori-rossi.pdf', dimensione: corpoA.length }, tok);
  const chunkFatIva = await spedRaw('/api/app/gestione/spedizioni/' + spedIvaId + '/files/' + fileFatIva.json().file.id + '/0', corpoA, tok);
  assert(chunkOpz.status === 200 && chunkFatIva.status === 200, 'crediti iva: documenti del pacchetto caricati');
  const chiudiIva = await req('POST', '/api/app/gestione/spedizioni/' + spedIvaId + '/chiudi', {}, tok);
  const assIva = (chiudiIva.json().analisi || {}).associazioni || [];
  assert(chiudiIva.status === 200 && assIva.some((a) => a.voce === 'iva-opzione-ae') && assIva.some((a) => a.voce === 'iva-fatture'),
    'crediti iva: opzione e fatture riconosciute e proposte sulle voci IVA (matching per suffisso)');
  const detIva = (await req('GET', '/api/app/gestione/crediti/' + pratIvaId, null, tok)).json().pratica;
  const voceOpz = detIva.voci.find((v) => v.codice === 'iva-opzione-ae');
  assert(voceOpz.esito === 'ok' && voceOpz.esitoAuto === true,
    'crediti iva: la comunicazione di opzione compilata in automatico dall’analisi di chiusura');
  const pfIva = (await req('GET', '/api/app/gestione/crediti-portafoglio?tenant=' + encodeURIComponent('email:iva@e2e.it'), null, tok)).json().portafoglio;
  assert(pfIva.autoInAttesa && pfIva.autoInAttesa.totale >= 1,
    'crediti portafoglio: il quadro «in attesa di riconferma» visibile sul portafoglio IVA');
  for (const v of detIva.voci) {
    if (v.esito === 'ok') continue;
    await req('POST', '/api/app/gestione/crediti/' + pratIvaId + '/voci/' + v.codice + '/associa',
      { spedizioneId: spedIvaId, fileId: fileOpz.json().file.id }, tok);
    await req('POST', '/api/app/gestione/crediti/' + pratIvaId + '/voci/' + v.codice, { esito: 'ok' }, tok);
  }
  const riconfIva = await req('POST', '/api/app/gestione/crediti-riconferma', { tenant: 'email:iva@e2e.it' }, tok);
  assert(riconfIva.status === 200 && riconfIva.json().riconfermate >= 1,
    'crediti iva: riconferma del quadro compilato dal sistema');
  const detIva2 = (await req('GET', '/api/app/gestione/crediti/' + pratIvaId, null, tok)).json().pratica;
  assert(detIva2.esitoCredito.esito === 'completo',
    'crediti iva: checklist completa -> credito completo, pronto all’acquisto');
  const lottoIva = await req('POST', '/api/app/gestione/crediti-lotti',
    { tenant: 'email:iva@e2e.it', nome: 'Lotto IVA Rossi', quote: [{ praticaCodice: pratIva.json().pratica.codice, anno: 2024 }], prezzoProposto: 51000 }, tok);
  assert(lottoIva.status === 200 && lottoIva.json().lotto.tipo === 'vendibile' && lottoIva.json().lotto.cedibile === 60000,
    'crediti iva: acquisto — il lotto vendibile si apre sul credito IVA completo (cedibile 60.000)');
  const repIva = await req('POST', '/api/app/gestione/crediti-lotti/' + lottoIva.json().lotto.id + '/report', {}, tok);
  assert(repIva.status === 200 && repIva.json().cid, 'crediti iva: report dell’offerta certificato col CID');

  const pratI5 = await req('POST', '/api/app/gestione/crediti',
    { tenant: 'email:i5@e2e.it', tipologia: 'industria-50', etichetta: 'Industria 5.0 Rossi', sottotipologia: 'beni-materiali', annoCredito: 2025, importi: { snRiconosciuto: 250000, prezzoRichiesto: 250000 } }, tok);
  assert(pratI5.status === 200 && pratI5.json().pratica.voci.some((v) => v.codice === 'i5-relazione-consumi'),
    'crediti 5.0: pratica aperta sul template Industria 5.0');
  const pratI5Id = pratI5.json().pratica.id;
  const spedI5 = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'pacchetto-i5', dichiarati: 2, conservazione: true, tenant: 'email:i5@e2e.it' }, tok);
  const spedI5Id = spedI5.json().spedizione.id;
  const fileRel = await req('POST', '/api/app/gestione/spedizioni/' + spedI5Id + '/files',
    { nome: 'relazione-consumi-rossi.pdf', dimensione: corpoA.length }, tok);
  await spedRaw('/api/app/gestione/spedizioni/' + spedI5Id + '/files/' + fileRel.json().file.id + '/0', corpoA, tok);
  const fileCam = await req('POST', '/api/app/gestione/spedizioni/' + spedI5Id + '/files',
    { nome: 'visura-camerala-rossi.pdf', dimensione: corpoA.length }, tok);
  await spedRaw('/api/app/gestione/spedizioni/' + spedI5Id + '/files/' + fileCam.json().file.id + '/0', corpoA, tok);
  const chiudiI5 = await req('POST', '/api/app/gestione/spedizioni/' + spedI5Id + '/chiudi', {}, tok);
  const assI5 = (chiudiI5.json().analisi || {}).associazioni || [];
  assert(chiudiI5.status === 200 && assI5.some((a) => a.voce === 'i5-relazione-consumi') && assI5.some((a) => a.voce === 'i5-visura-camerala'),
    'crediti 5.0: relazione consumi e visura camerala riconosciute e proposte');
  const detI5 = (await req('GET', '/api/app/gestione/crediti/' + pratI5Id, null, tok)).json().pratica;
  for (const v of detI5.voci) {
    if (v.esito === 'ok') continue;
    await req('POST', '/api/app/gestione/crediti/' + pratI5Id + '/voci/' + v.codice + '/associa',
      { spedizioneId: spedI5Id, fileId: fileRel.json().file.id }, tok);
    await req('POST', '/api/app/gestione/crediti/' + pratI5Id + '/voci/' + v.codice, { esito: 'ok' }, tok);
  }
  await req('POST', '/api/app/gestione/crediti-riconferma', { tenant: 'email:i5@e2e.it' }, tok);
  const detI5b = (await req('GET', '/api/app/gestione/crediti/' + pratI5Id, null, tok)).json().pratica;
  assert(detI5b.esitoCredito.esito === 'completo',
    'crediti 5.0: checklist completa -> credito completo');
  /* La NORMA decide: il credito 5.0 e' completo ma NON cedibile — il lotto
   * vendibile viene bloccato dal profilo fiscale, con il piano di consumo
   * che propone dove e quando consumare (effetto cassa anno per anno). */
  const lottoI5 = await req('POST', '/api/app/gestione/crediti-lotti',
    { tenant: 'email:i5@e2e.it', nome: 'Lotto Industria 5.0', quote: [{ praticaCodice: pratI5.json().pratica.codice, anno: 2025 }], prezzoProposto: 205000 }, tok);
  assert(lottoI5.status === 400 && /non cedibile/.test(lottoI5.json().error),
    'crediti 5.0: acquisto BLOCCATO — il sistema sa che il credito 5.0 non e’ cedibile e dice come si usa');
  const detI5c = (await req('GET', '/api/app/gestione/crediti/' + pratI5Id, null, tok)).json().pratica;
  assert(detI5c.fiscale && detI5c.fiscale.cedibilita === 'nessuna' && /213\/2023/.test(detI5c.fiscale.fonte || ''),
    'crediti 5.0: il profilo fiscale arriva nella pratica con la fonte della norma');
  const pfI5 = (await req('GET', '/api/app/gestione/crediti-portafoglio?tenant=' + encodeURIComponent('email:i5@e2e.it'), null, tok)).json().portafoglio;
  assert(pfI5.strategia && pfI5.strategia.consumo.length === 1 && pfI5.strategia.cessione.length === 0
    && pfI5.lotti.vendibile.length === 0,
    'crediti 5.0: il portafoglio lo mette nella strategia «consumo», il vendibile resta vuoto');
  const pianoI5 = detI5c.pianoConsumo;
  assert(pianoI5 && pianoI5.applicabile === true && pianoI5.righe.length === 3
    && pianoI5.righe[0].annoUso === 2026 && pianoI5.imposteCompensabili.join(',') === 'ires,irap'
    && Math.round(pianoI5.totalePianificato) === 250000,
    'crediti 5.0: piano di consumo — 3 quote IRES/IRAP 2026-2028 con effetto cassa 250.000');

  /* Il difetto insanabile emerge dopo l'acquisto del vendibile: il credito
   * esce dal lotto sano e va nel lotto NPL, con informativa piena. */
  const kycIns = await req('POST', '/api/app/gestione/crediti-cedente/kyc-insolvenze',
    { tenant: 'email:iva@e2e.it', esito: 'bloccante', note: 'fallimento in corso' }, tok);
  assert(kycIns.status === 200, 'crediti NPL: KYC negativo registrato sul cedente IVA');
  const detNpl = (await req('GET', '/api/app/gestione/crediti/' + pratIvaId, null, tok)).json().pratica;
  assert(detNpl.esitoCredito.esito === 'non-depurabile',
    'crediti NPL: il credito IVA degrada a non-depurabile con la procedura concorsuale');
  const lottoNeg = await req('POST', '/api/app/gestione/crediti-lotti',
    { tenant: 'email:iva@e2e.it', nome: 'Lotto rifiutato', quote: [{ praticaCodice: pratIva.json().pratica.codice, anno: 2024 }] }, tok);
  assert(lottoNeg.status === 400 && /depurabile/.test(lottoNeg.json().error),
    'crediti NPL: il lotto vendibile rifiuta il credito non depurabile');
  const lottoNpl = await req('POST', '/api/app/gestione/crediti-lotti',
    { tenant: 'email:iva@e2e.it', nome: 'NPL Rossi', tipo: 'npl', quote: [{ praticaCodice: pratIva.json().pratica.codice, anno: 2024 }], prezzoProposto: 24000 }, tok);
  assert(lottoNpl.status === 200 && lottoNpl.json().lotto.tipo === 'npl' && lottoNpl.json().lotto.difetti.length === 1
    && lottoNpl.json().lotto.difetti[0].motivo.some((m) => /fallimenti/i.test(m)),
    'crediti NPL: lotto separato col motivo del difetto dichiarato per iscritto');
  const repNpl = await req('POST', '/api/app/gestione/crediti-lotti/' + lottoNpl.json().lotto.id + '/report', {}, tok);
  assert(repNpl.status === 200 && repNpl.json().cid && repNpl.json().reportPdf,
    'crediti NPL: report del lotto NPL generato e certificato');
  const pdfNpl = Buffer.from(repNpl.json().reportPdf, 'base64');
  const testoNpl = await testoPdf(pdfNpl);
  assert(testoNpl.includes('INFORMATIVA SUI DIFETTI') && testoNpl.includes('falliment')
    && testoNpl.includes('Trattamento'),
    'crediti NPL: la informativa dei difetti e nel report, col motivo per iscritto');

  /* ---------- Acquisto di Garanzie d\u2019Origine: registro GSE, quotazioni
   * unitarie in \u20ac/MWh (aste come per i TEE) e report che dice la natura. ---------- */
  const cedGo = await req('POST', '/api/app/gestione/crediti-cedenti', { nome: 'Rossi Costruzioni Srl', email: 'go@e2e.it' }, tok);
  assert(cedGo.status === 200, 'crediti GO: cedente energetico registrato nel registro');
  const pratGo = await req('POST', '/api/app/gestione/crediti',
    { tenant: 'email:go@e2e.it', tipologia: 'garanzie-origine', etichetta: 'GO parco eolico Rossi', sottotipologia: 'eolico', annoCredito: 2025, importi: { snRiconosciuto: 5000, prezzoRichiesto: 12000 } }, tok);
  assert(pratGo.status === 200 && pratGo.json().pratica.voci.some((v) => v.codice === 'go-registro-gse'),
    'crediti GO: pratica aperta sul template Garanzie d\u2019Origine con la quota da 5.000 MWh');
  const pratGoId = pratGo.json().pratica.id;
  const detGo0 = (await req('GET', '/api/app/gestione/crediti/' + pratGoId, null, tok)).json().pratica;
  assert(detGo0.fiscale && detGo0.fiscale.cedibilita === 'piena' && /NON credito/.test(detGo0.fiscale.uso || ''),
    'crediti GO: il profilo dice cedibile piena ma con natura dichiarata: certificato energetico, NON credito d\u2019imposta');
  const spedGo = await req('POST', '/api/app/gestione/spedizioni',
    { nome: 'registro-gse-go', dichiarati: 2, conservazione: true, tenant: 'email:go@e2e.it' }, tok);
  const spedGoId = spedGo.json().spedizione.id;
  const fileReg = await req('POST', '/api/app/gestione/spedizioni/' + spedGoId + '/files',
    { nome: 'registro-go-gse-rossi.pdf', dimensione: corpoA.length }, tok);
  await spedRaw('/api/app/gestione/spedizioni/' + spedGoId + '/files/' + fileReg.json().file.id + '/0', corpoA, tok);
  const fileMov = await req('POST', '/api/app/gestione/spedizioni/' + spedGoId + '/files',
    { nome: 'estratto-movimenti-gse-rossi.pdf', dimensione: corpoA.length }, tok);
  await spedRaw('/api/app/gestione/spedizioni/' + spedGoId + '/files/' + fileMov.json().file.id + '/0', corpoA, tok);
  const chiudiGo = await req('POST', '/api/app/gestione/spedizioni/' + spedGoId + '/chiudi', {}, tok);
  const assGo = (chiudiGo.json().analisi || {}).associazioni || [];
  assert(chiudiGo.status === 200 && assGo.some((a) => a.voce === 'go-registro-gse') && assGo.some((a) => a.voce === 'go-titolarita'),
    'crediti GO: registro GSE ed estratto movimenti riconosciuti e proposti sulle voci giuste');

  /* Quotazioni di mercato: solo operatore, GO in \u20ac/MWh, esiti d'asta citati con fonte. */
  const quotAzienda = await req('GET', '/api/app/gestione/crediti-quotazioni', null, loginForma.json().token);
  assert(quotAzienda.status === 403, 'crediti quotazioni: l\u2019azienda non tocca la tabella dei prezzi');
  const quotNoFonte = await req('POST', '/api/app/gestione/crediti-quotazioni',
    { tipoBene: 'go', anno: 2025, importoUnitario: 2.4 }, tok);
  assert(quotNoFonte.status === 400 && /fonte/.test(quotNoFonte.json().error),
    'crediti quotazioni: senza fonte rifiutata — il sistema non inventa prezzi');
  const quotOk = await req('POST', '/api/app/gestione/crediti-quotazioni',
    { tipoBene: 'go', anno: 2025, importoUnitario: 2.4, fonte: 'Asta GME prova e2e 10/01/2026', asta: true }, tok);
  assert(quotOk.status === 200 && quotOk.json().quotazione.unita === '\u20ac/MWh' && quotOk.json().quotazione.asta === true,
    'crediti quotazioni: quotazione GO registrata in \u20ac/MWh con flag asta (come gli esiti GME dei TEE)');
  const quotOk2 = await req('POST', '/api/app/gestione/crediti-quotazioni',
    { tipoBene: 'go', anno: 2025, importoUnitario: 2.2, fonte: 'Deal OTC prova e2e 02/2026' }, tok);
  assert(quotOk2.status === 200 && quotOk2.json().quotazione.asta === false,
    'crediti quotazioni: anche i deal OTC documentati entrano nella forbice');
  const quotGet = await req('GET', '/api/app/gestione/crediti-quotazioni?tipoBene=go', null, tok);
  assert(quotGet.status === 200 && quotGet.json().forbiceGo && quotGet.json().forbiceGo.n >= 2,
    'crediti quotazioni: la forbice GO unisce le quotazioni dell\u2019operatore ai riferimenti pubblici');

  const detGo1 = (await req('GET', '/api/app/gestione/crediti/' + pratGoId, null, tok)).json().pratica;
  for (const v of detGo1.voci) {
    if (v.esito === 'ok') continue;
    await req('POST', '/api/app/gestione/crediti/' + pratGoId + '/voci/' + v.codice + '/associa',
      { spedizioneId: spedGoId, fileId: fileReg.json().file.id }, tok);
    await req('POST', '/api/app/gestione/crediti/' + pratGoId + '/voci/' + v.codice, { esito: 'ok' }, tok);
  }
  const riconfGo = await req('POST', '/api/app/gestione/crediti-riconferma', { tenant: 'email:go@e2e.it' }, tok);
  assert(riconfGo.status === 200 && riconfGo.json().riconfermate >= 1,
    'crediti GO: riconferma del quadro compilato dal sistema');
  const detGo2 = (await req('GET', '/api/app/gestione/crediti/' + pratGoId, null, tok)).json().pratica;
  assert(detGo2.esitoCredito.esito === 'completo',
    'crediti GO: checklist completa -> credito (certificato) completo, pronto alla vendita');

  const lottoGo = await req('POST', '/api/app/gestione/crediti-lotti',
    { tenant: 'email:go@e2e.it', nome: 'Lotto GO eolico', quote: [{ praticaCodice: pratGo.json().pratica.codice, anno: 2025 }], prezzoProposto: 12000 }, tok);
  assert(lottoGo.status === 200 && lottoGo.json().lotto.tipoBene === 'go' && lottoGo.json().lotto.cedibile === 5000
    && lottoGo.json().lotto.sconto === null && lottoGo.json().lotto.mercato && lottoGo.json().lotto.mercato.n >= 2,
    'crediti GO: acquisto — lotto in quantita\u2019 (5.000 MWh) con prezzo unitario di mercato osservato, non sconto sul nominale');
  const repGo = await req('POST', '/api/app/gestione/crediti-lotti/' + lottoGo.json().lotto.id + '/report', {}, tok);
  assert(repGo.status === 200 && repGo.json().reportPdf, 'crediti GO: report dell\u2019offerta generato');
  const testoGoE2e = await testoPdf(Buffer.from(repGo.json().reportPdf, 'base64'));
  assert(/MWh/.test(testoGoE2e) && /Prezzo unitario di mercato/.test(testoGoE2e) && /NON credit/.test(testoGoE2e),
    'crediti GO: il report parla di MWh, prezzo unitario di mercato e dichiara che NON e\u2019 un credito d\u2019imposta');
  await req('DELETE', '/api/app/gestione/crediti-lotti/' + lottoGo.json().lotto.id, null, tok);
  await req('DELETE', '/api/app/gestione/crediti/' + pratGoId, null, tok);

  /* Il motore osservatore V6norme&circolari: deposita proposte, l'operatore
   * firma. Nessuna norma cambia senza riconferma. */
  const ingestNoTok = await req('POST', '/api/app/gestione/crediti-norme/ingest',
    { titolo: 'Circolare test', tema: 'aliquota', valore: 65 }, null);
  assert(ingestNoTok.status === 401, 'V6norme: ingest senza token del motore -> 401');
  const ingestBadTok = await req('POST', '/api/app/gestione/crediti-norme/ingest',
    { titolo: 'Circolare test', tema: 'aliquota', valore: 65 }, null, { 'x-v6-norme-token': 'token-sbagliato' });
  assert(ingestBadTok.status === 401, 'V6norme: ingest con token sbagliato -> 401');
  const ingest = await req('POST', '/api/app/gestione/crediti-norme/ingest',
    { titolo: 'Legge di Bilancio: confermata aliquota 65%', tema: 'aliquota', idNorma: 'aliquota-2025', valore: 65, fonte: 'L. test/2026 art. 1', estratto: 'aliquota confermata per il 2026' }, null, { 'x-v6-norme-token': 'norme-e2e-token' });
  assert(ingest.status === 201 && ingest.json().proposta.stato === 'in-attesa',
    'V6norme: il motore deposita la proposta e entra in coda in attesa di firma');
  const propAzienda = await req('GET', '/api/app/gestione/crediti-norme/proposte', null, loginForma.json().token);
  assert(propAzienda.status === 403, 'V6norme: le proposte si leggono solo da operatore');
  const propLista = await req('GET', '/api/app/gestione/crediti-norme/proposte?stato=in-attesa', null, tok);
  assert(propLista.status === 200 && (propLista.json().proposte || []).length === 1,
    'V6norme: l\u2019operatore vede la proposta in attesa');
  const accProp = await req('POST', '/api/app/gestione/crediti-norme/proposte/' + ingest.json().proposta.id,
    { azione: 'accetta' }, tok);
  assert(accProp.status === 200 && accProp.json().norma.valore === 65 && accProp.json().proposta.accettataDa === 'operatore',
    'V6norme: accettata — la norma si aggiorna col valore, fonte e firma');
  const normaDopo = (await req('GET', '/api/app/gestione/crediti-norme', null, tok)).json().norme.find((n) => n.id === 'aliquota-2025');
  assert(normaDopo.valore === 65 && normaDopo.fonte === 'L. test/2026 art. 1',
    'V6norme: la tabella delle norme fotografa il nuovo valore con la fonte del motore');
  const ingestInfo = await req('POST', '/api/app/gestione/crediti-norme/ingest',
    { titolo: 'Prospetta modifica quote cedibili', tema: 'cedibilita', priorita: 'informativa', fonte: 'Prospetta LdB 2027' }, null, { 'x-v6-norme-token': 'norme-e2e-token' });
  const accInfo = await req('POST', '/api/app/gestione/crediti-norme/proposte/' + ingestInfo.json().proposta.id,
    { azione: 'accetta' }, tok);
  assert(ingestInfo.status === 201 && accInfo.status === 400 && /valore/.test(accInfo.json().error),
    'V6norme: la proposta informativa senza valore non si accetta come aggiornamento');
  const scartaInfo = await req('POST', '/api/app/gestione/crediti-norme/proposte/' + ingestInfo.json().proposta.id,
    { azione: 'scarta', motivo: 'solo informativa, archiviata' }, tok);
  assert(scartaInfo.status === 200 && scartaInfo.json().proposta.stato === 'scartata',
    'V6norme: la informativa si archivia scartata con motivo per audit');

  const env1 = await req('POST', '/api/saas/v1/envelopes', { name: 'E1.pdf', pdfBase64: envPdf, signers: [{ email: 'a@esempio.it' }], idempotencyKey: 'e2e-g1' }, apiKey);
  assert(env1.status === 200 && env1.json().envelope.partnerId === partnerId, 'la chiave appena emessa apre una envelope');
  const env2 = await req('POST', '/api/saas/v1/envelopes', { name: 'E2.pdf', pdfBase64: envPdf, signers: [{ email: 'a@esempio.it' }], idempotencyKey: 'e2e-g2' }, apiKey);
  assert(env2.status === 200, 'seconda envelope gratuita -> ok (2 a settimana)');
  const env3 = await req('POST', '/api/saas/v1/envelopes', { name: 'E3.pdf', pdfBase64: envPdf, signers: [{ email: 'a@esempio.it' }], idempotencyKey: 'e2e-g3' }, apiKey);
  assert(env3.status === 429, 'terza envelope gratuita -> 429 quota esaurita');

  /* Timeline nella dashboard: le parti dell'invio in ordine con lo stato. */
  const docList = await req('GET', '/api/app/gestione/documenti', null, tok);
  const docTimeline = (docList.json().documenti || []).find((d) => (d.parti || []).some((p) => p.email === 'antonio@esempio.it'));
  assert(docTimeline && Array.isArray(docTimeline.parti) && docTimeline.parti.length === 2
    && docTimeline.parti[0].email === 'antonio@esempio.it' && docTimeline.parti[0].stato === 'in_attesa'
    && docTimeline.parti[1].email === 'maria@esempio.it' && docTimeline.parti[1].stato === 'in_attesa',
    'timeline: le parti dell\u2019invio compaiono in ordine con lo stato (in attesa)');

  /* Osservabilita: fotografia del sistema per la console di amministrazione. */
  const oss = await req('GET', '/api/app/gestione/osservabilita', null, tok);
  assert(oss.status === 200 && oss.json().ok && Array.isArray(oss.json().aziende)
    && oss.json().aziende.some((a) => a.partnerId === partnerId && a.envelopeTotali >= 2 && a.webhook === true),
    'osservabilita: aziende SaaS con envelope e webhook configurato');
  assert(oss.json().aziende.some((a) => a.partnerId === 'formanext' && a.piano === 'variabile d\u2019ambiente'),
    'osservabilita: il partner solo-env (V6_SAS_PARTNERS) compare tra le aziende registrate');
  assert(oss.json().aziende.some((a) => a.partnerId === 'azienda:denis@e2e.it' && a.piano === 'titolare'),
    'osservabilita: l\u2019azienda titolare (APP_LOGIN_EMAIL) compare anche se non \u00e8 un partner');
  assert(oss.json().webhook && typeof oss.json().webhook.inCoda === 'number' && typeof oss.json().webhook.consegnati === 'number'
    && oss.json().inviti && typeof oss.json().inviti.docs === 'number'
    && oss.json().storage && typeof oss.json().storage.modelli === 'number' && typeof oss.json().storage.envelope === 'number'
    && oss.json().email && typeof oss.json().email.inviate === 'number',
    'osservabilita: webhook, inviti, storage ed email fotografati');

  const piano = await req('POST', '/api/app/gestione/partners/' + partnerId + '/piano', { piano: 'starter' }, tok);
  assert(piano.status === 200 && piano.json().partner.piano === 'starter', 'cambio piano gratuito -> starter');
  const env4 = await req('POST', '/api/saas/v1/envelopes', { name: 'E4.pdf', pdfBase64: envPdf, signers: [{ email: 'a@esempio.it' }], idempotencyKey: 'e2e-g4' }, apiKey);
  assert(env4.status === 200, 'dopo il passaggio a starter la quota si sblocca');

  const partners = await req('GET', '/api/app/gestione/partners', null, tok);
  const visto = partners.json().partners.find((p) => p.partnerId === partnerId);
  assert(partners.status === 200 && visto && visto.chiave.includes('\u2026'), 'admin vede il partner (chiave solo impronta)');
  assert(!JSON.stringify(partners.json()).includes(apiKey), 'la chiave in chiaro NON compare nel registro admin');

  const revoca = await req('DELETE', '/api/app/gestione/partners/' + partnerId, null, tok);
  assert(revoca.status === 200 && revoca.json().partner.stato === 'revocata', 'admin revoca il partner');
  const dopo = await req('POST', '/api/saas/v1/envelopes', { name: 'E5.pdf', pdfBase64: envPdf, signers: [{ email: 'a@esempio.it' }], idempotencyKey: 'e2e-g5' }, apiKey);
  assert(dopo.status === 401 || dopo.status === 503, 'dopo la revoca la chiave e rifiutata (' + dopo.status + ')');

  /* [E] Multi-tenant: l'azienda registrata entra con il codice email e vede
   * solo i suoi dati (le sue API, i suoi documenti, la sua quota). */
  const codScon = await req('POST', '/api/app/login/email', { email: 'sconosciuta@e2e.it' });
  assert(codScon.status === 403, 'richiesta codice per email non registrata -> 403 (anti-enumerazione)');
  const codAntonio = await req('POST', '/api/app/login/email', { email: 'antonio@azienda-e2e.it' });
  assert(codAntonio.status === 403, 'richiesta codice prima della registrazione azienda -> 403');

  const regAz = await req('POST', '/api/saas/v1/registrazione', { azienda: 'Antonio E2E S.r.l.', email: 'antonio@azienda-e2e.it' });
  assert(regAz.status === 200 && regAz.json().piano === 'gratuita', 'registrazione azienda tenant Antonio E2E (piano gratuito)');
  const partnerAz = regAz.json().partnerId;

  const codAz = await req('POST', '/api/app/login/email', { email: 'antonio@azienda-e2e.it' });
  assert(codAz.status === 200 && /^\d{6}$/.test(codAz.json().code || ''), 'richiesta codice per azienda registrata -> codice emesso (hook e2e)');
  const codOp = await req('POST', '/api/app/login/email', { email: 'denis@e2e.it' });
  assert(codOp.status === 200 && /^\d{6}$/.test(codOp.json().code || ''), 'richiesta codice operatore invariata');

  const loginAzBad = await req('POST', '/api/app/login', { method: 'email', email: 'antonio@azienda-e2e.it', code: '000000' });
  assert(loginAzBad.status === 401, 'login azienda con codice sbagliato -> 401');
  const loginAz = await req('POST', '/api/app/login', { method: 'email', email: 'antonio@azienda-e2e.it', code: codAz.json().code });
  assert(loginAz.status === 200 && loginAz.json().token && loginAz.json().ruolo === 'azienda' && loginAz.json().email === 'antonio@azienda-e2e.it',
    'login azienda -> token con ruolo azienda e sua email');
  const tokAz = loginAz.json().token;

  const loginOp = await req('POST', '/api/app/login', { method: 'email', email: 'denis@e2e.it', code: codOp.json().code });
  assert(loginOp.status === 200 && loginOp.json().ruolo === 'operatore', 'login operatore via email -> ruolo operatore (senza sub)');

  const mieAz = await req('GET', '/api/app/gestione/le-mie-api', null, tokAz);
  assert(mieAz.status === 200 && mieAz.json().email === 'antonio@azienda-e2e.it'
    && (mieAz.json().mie || []).some((p) => p.partnerId === partnerAz)
    && mieAz.json().quota.piano === 'gratuita',
    'le-mie-api del tenant: le chiavi dell’azienda con la sua email e quota gratuita');

  const ossAz = await req('GET', '/api/app/gestione/osservabilita', null, tokAz);
  assert(ossAz.status === 403, 'osservabilita del tenant -> 403 (solo amministrazione V6)');
  const profAz = await req('GET', '/api/app/gestione/professionisti', null, tokAz);
  assert(profAz.status === 403, 'professionisti del tenant -> 403');
  const partAz = await req('GET', '/api/app/gestione/partners', null, tokAz);
  assert(partAz.status === 403, 'registro partners del tenant -> 403');
  const revAz = await req('GET', '/api/app/gestione/revisioni', null, tokAz);
  assert(revAz.status === 403, 'registro revisioni del tenant -> 403');

  const docAz = await req('GET', '/api/app/gestione/documenti', null, tokAz);
  assert(docAz.status === 200 && Array.isArray(docAz.json().documenti), 'documenti del tenant -> 200 (solo i suoi)');

  const modAz = await req('POST', '/api/app/gestione/modelli', { name: 'Antonio-contratto.pdf', pdfBase64: pdf }, tokAz);
  assert(modAz.status === 200 && modAz.json().modello.owner === 'antonio@azienda-e2e.it', 'il tenant carica un modello: owner = la sua email');
  const modAzId = modAz.json().modello.id;
  const listaOp = await req('GET', '/api/app/gestione/modelli', null, tok);
  assert(listaOp.status === 200 && !listaOp.json().modelli.some((m) => m.id === modAzId), 'la libreria dell’operatore NON vede il modello del tenant');
  const listaAz = await req('GET', '/api/app/gestione/modelli', null, tokAz);
  assert(listaAz.status === 200 && listaAz.json().modelli.length === 1 && listaAz.json().modelli[0].id === modAzId, 'la libreria del tenant vede solo il suo modello');
  const modOpGet = await req('GET', '/api/app/gestione/modelli/' + modAzId, null, tok);
  assert(modOpGet.status === 404, 'l’operatore NON apre il modello del tenant -> 404');

  const spintaAzChiusa = await req('POST', '/api/app/gestione/modelli/' + modAzId + '/revisione-richiesta', { tipo: 'avvocato' }, tokAz);
  assert(spintaAzChiusa.status === 403, 'spinta del tenant col servizio non attivo -> 403');
  const servAz = await req('POST', '/api/app/gestione/servizio-revisione', { attivo: true }, tokAz);
  assert(servAz.status === 200 && servAz.json().attivo === true, 'il tenant attiva il SUO servizio revisione');
  const spintaAzAltro = await req('POST', '/api/app/gestione/modelli/' + modelloId + '/revisione-richiesta', { tipo: 'avvocato' }, tokAz);
  assert(spintaAzAltro.status === 404, 'spinta del tenant su un modello altrui -> 404');
  const servAzOff = await req('POST', '/api/app/gestione/servizio-revisione', { attivo: false }, tokAz);
  assert(servAzOff.status === 200 && servAzOff.json().attivo === false, 'il tenant disattiva il suo servizio (stato separato per azienda)');

  const chiaveAz = await req('POST', '/api/app/gestione/le-mie-api', { azienda: 'Antonio E2E S.r.l.' }, tokAz);
  assert(chiaveAz.status === 200 && chiaveAz.json().apiKey.startsWith('v6sk_') && chiaveAz.json().partnerId === partnerAz,
    'il tenant attiva la prima chiave API dalla registrazione senza chiavi (stesso partnerId)');
  const chiaveAz2 = await req('POST', '/api/app/gestione/le-mie-api', { azienda: 'Antonio E2E S.r.l. 2' }, tokAz);
  assert(chiaveAz2.status === 200 && chiaveAz2.json().apiKey.startsWith('v6sk_'), 'il tenant crea la sua seconda chiave API (tetto 2 del gratuito)');
  const chiaveAz3 = await req('POST', '/api/app/gestione/le-mie-api', { azienda: 'Antonio E2E S.r.l. 3' }, tokAz);
  assert(chiaveAz3.status === 403, 'terza chiave del tenant -> 403 (tetto gratuito vale anche per lui)');

  /* Impostazioni azienda (pagina del tenant) e Sistema (pagina dell'operatore). */
  const impGet = await req('GET', '/api/app/gestione/impostazioni', null, tokAz);
  assert(impGet.status === 200 && impGet.json().nome === 'Antonio E2E S.r.l.' && impGet.json().email === 'antonio@azienda-e2e.it'
    && impGet.json().notifiche.pdfCompletato === true,
    'impostazioni del tenant: nome dalla registrazione, email e notifica pdf attiva di default');
  const impPost = await req('POST', '/api/app/gestione/impostazioni', { nome: 'Antonio srl', notifiche: { pdfCompletato: true, copie: ['amministrazione@antonio-e2e.it'] }, consegna: { pdfNelWebhook: true } }, tokAz);
  assert(impPost.status === 200 && impPost.json().nome === 'Antonio srl' && impPost.json().notifiche.copie[0] === 'amministrazione@antonio-e2e.it'
    && impPost.json().consegna && impPost.json().consegna.pdfNelWebhook === true,
    'il tenant salva nome, copia email e consegna PDF nel webhook nelle sue impostazioni');
  const impGet2 = await req('GET', '/api/app/gestione/impostazioni', null, tokAz);
  assert(impGet2.status === 200 && impGet2.json().consegna && impGet2.json().consegna.pdfNelWebhook === true,
    'le impostazioni di consegna rilette dal server: pdfNelWebhook attivo');
  const impPostBad = await req('POST', '/api/app/gestione/impostazioni', { nome: 'Antonio srl', notifiche: { pdfCompletato: true, copie: ['antonio@azienda-e2e.it'] } }, tokAz);
  assert(impPostBad.status === 400, 'copia email uguale alla propria -> 400');
  const checkoutAz = await req('POST', '/api/app/gestione/impostazioni/checkout', { piano: 'starter' }, tokAz);
  assert(checkoutAz.status === 503, 'upgrade del tenant con Stripe spento -> 503');
  const impOp = await req('GET', '/api/app/gestione/impostazioni', null, tok);
  assert(impOp.status === 403, 'pagina impostazioni per l\u2019operatore -> 403 (usa la console classica)');

  /* Campioni firma (firma con un clic): salvati dall'azienda, preservati dal
   * POST generale delle impostazioni, serviti al firmatario SOLO con l'opt-in
   * firmato nel token dell'invito. */
  const pngCampione = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const campNoAuth = await req('GET', '/api/app/gestione/impostazioni/campioni');
  assert(campNoAuth.status === 401, 'campioni senza token -> 401');
  const campVuoti = await req('GET', '/api/app/gestione/impostazioni/campioni', null, tokAz);
  assert(campVuoti.status === 200 && campVuoti.json().ok && Object.keys(campVuoti.json().campioni || {}).length === 0,
    'campioni di un\u2019azienda nuova: risposta vuota ma ok');
  const campBad = await req('POST', '/api/app/gestione/impostazioni/campioni', { firma: Buffer.from('non-un-png').toString('base64') }, tokAz);
  assert(campBad.status === 400, 'campione non PNG -> 400');
  const campOk = await req('POST', '/api/app/gestione/impostazioni/campioni',
    { firma: pngCampione.toString('base64'), iniziali: pngCampione.toString('base64'), timbro: pngCampione.toString('base64') }, tokAz);
  assert(campOk.status === 200 && campOk.json().campioni.firma && campOk.json().campioni.iniziali && campOk.json().campioni.timbro,
    'l\u2019azienda salva firma, iniziali e timbro come PNG');
  const impRiscrivi = await req('POST', '/api/app/gestione/impostazioni', { nome: 'Antonio srl', notifiche: { pdfCompletato: true, copie: [] } }, tokAz);
  assert(impRiscrivi.status === 200, 'POST generale delle impostazioni ok');
  const campDopoRiscrivi = await req('GET', '/api/app/gestione/impostazioni/campioni', null, tokAz);
  assert(campDopoRiscrivi.json().campioni && campDopoRiscrivi.json().campioni.firma === campOk.json().campioni.firma
    && campDopoRiscrivi.json().campioni.timbro === campOk.json().campioni.timbro,
    'il POST generale delle impostazioni non cancella i campioni salvati');
  const campDel = await req('POST', '/api/app/gestione/impostazioni/campioni', { iniziali: null }, tokAz);
  assert(campDel.status === 200 && campDel.json().campioni.firma && !campDel.json().campioni.iniziali,
    'la rimozione tocca solo il campione indicato');
  const datiAz = await req('POST', '/api/app/gestione/impostazioni/campioni', {
    timbroDati: { ragione_sociale: 'Antonio E2E S.r.l.', piva: '01234567890', citta: 'Campolongo Maggiore', intruso: 'no', lunghezza: 'x'.repeat(300) }
  }, tokAz);
  assert(datiAz.status === 200 && datiAz.json().timbroDati && datiAz.json().timbroDati.piva === '01234567890'
    && !datiAz.json().timbroDati.intruso && datiAz.json().timbroDati.ragione_sociale.length === 18,
    'i dati azienda del timbro si salvano (chiavi ignote scartate, valori limitati)');
  const campDopoDati = await req('GET', '/api/app/gestione/impostazioni/campioni', null, tokAz);
  assert(campDopoDati.json().campioni.firma && campDopoDati.json().timbroDati && campDopoDati.json().timbroDati.citta === 'Campolongo Maggiore',
    'i dati azienda coesistono con i campioni salvati');
  const invito = require('../server/app-invite.js');
  const tokCampioni = invito.mintInviteToken({
    secret: 'segreto-e2e', doc: 'a'.repeat(64), name: 'contratto-campioni.pdf', to: 'firma@e2e.it',
    fields: ['firma'], days: 1, camp: true, from: 'antonio@azienda-e2e.it'
  }).token;
  const campSign = await req('GET', '/api/app/invite/campioni?token=' + encodeURIComponent(tokCampioni));
  assert(campSign.status === 200 && campSign.json().ok && campSign.json().azienda === 'Antonio srl'
    && campSign.json().campioni.firma === campOk.json().campioni.firma,
    'firmatario con opt-in: riceve i campioni dell\u2019azienda mittente (con il suo nome)');
  const tokSenza = invito.mintInviteToken({
    secret: 'segreto-e2e', doc: 'b'.repeat(64), name: 'contratto-senza.pdf', to: 'firma@e2e.it', fields: ['firma'], days: 1
  }).token;
  const campSenza = await req('GET', '/api/app/invite/campioni?token=' + encodeURIComponent(tokSenza));
  assert(campSenza.status === 200 && campSenza.json().ok && Object.keys(campSenza.json().campioni || {}).length === 0 && !campSenza.json().azienda,
    'firmatario senza opt-in: nessun campione e nessun nome (il link inoltrato non porta la firma dell\u2019azienda)');
  const tokAziendaStessa = invito.mintInviteToken({
    secret: 'segreto-e2e', doc: 'c'.repeat(64), name: 'autodichiarazione.pdf', to: 'antonio@azienda-e2e.it',
    fields: ['ragione_sociale', 'piva'], days: 1, camp: true, from: 'antonio@azienda-e2e.it'
  }).token;
  const campAzienda = await req('GET', '/api/app/invite/campioni?token=' + encodeURIComponent(tokAziendaStessa));
  assert(campAzienda.status === 200 && campAzienda.json().datiAzienda && campAzienda.json().datiAzienda.piva === '01234567890',
    'firmatario = azienda mittente: la risposta porta anche i dati azienda per precompilare i campi');
  const campEsterno = await req('GET', '/api/app/invite/campioni?token=' + encodeURIComponent(tokCampioni));
  assert(campEsterno.status === 200 && campEsterno.json().ok && !campEsterno.json().datiAzienda,
    'firmatario esterno: i dati azienda NON arrivano (solo i campioni allegati)');
  /* Azienda GIA' REGISTRATA invitata a firmare il documento di un'altra
   * azienda: con l'opt-in riceve i campioni del MITTENTE (solo i suoi, non
   * una mistura) e mai i propri dati azienda; senza opt-in non riceve nulla. */
  const campForma = await req('POST', '/api/app/gestione/impostazioni/campioni', { timbro: pngCampione.toString('base64') }, loginForma.json().token);
  assert(campForma.status === 200 && campForma.json().campioni.timbro,
    'la seconda azienda registrata salva il suo campione timbro');
  const tokFraAziende = invito.mintInviteToken({
    secret: 'segreto-e2e', doc: 'd'.repeat(64), name: 'contratto-fra-aziende.pdf', to: 'antonio@azienda-e2e.it',
    fields: ['firma'], days: 1, camp: true, from: 'api@formanext-e2e.it'
  }).token;
  const campFraAziende = await req('GET', '/api/app/invite/campioni?token=' + encodeURIComponent(tokFraAziende));
  assert(campFraAziende.status === 200 && campFraAziende.json().ok && campFraAziende.json().registrata === true
    && Object.keys(campFraAziende.json().campioni || {}).length === 0 && !campFraAziende.json().datiAzienda,
    'azienda registrata invitata da un\u2019altra azienda: il link NON porta campioni (n\u00e9 del mittente n\u00e9 propri): serve la verifica d\u2019identit\u00e0');
  const tokFraSenza = invito.mintInviteToken({
    secret: 'segreto-e2e', doc: 'e'.repeat(64), name: 'contratto-fra-senza.pdf', to: 'antonio@azienda-e2e.it',
    fields: ['firma'], days: 1, from: 'api@formanext-e2e.it'
  }).token;
  const campFraSenza = await req('GET', '/api/app/invite/campioni?token=' + encodeURIComponent(tokFraSenza));
  assert(campFraSenza.status === 200 && campFraSenza.json().ok && Object.keys(campFraSenza.json().campioni || {}).length === 0
    && !campFraSenza.json().datiAzienda,
    'azienda registrata invitata senza opt-in: nessun campione, nemmeno i propri');
  /* Firma come azienda registrata: il link da solo NON porta i propri
   * campioni (chi inoltra il link non puo' firmare con l'azienda); arrivano
   * dopo la verifica d'identita' col codice email (hook e2e: codice in
   * risposta), o con una sessione gia' attiva della stessa azienda. */
  const arrivoNoAuth = await req('GET', '/api/app/gestione/inviti-in-arrivo');
  assert(arrivoNoAuth.status === 401, 'inviti in arrivo senza token -> 401');
  const arrivoVuoto = await req('GET', '/api/app/gestione/inviti-in-arrivo', null, loginForma.json().token);
  assert(arrivoVuoto.status === 200 && arrivoVuoto.json().ok && Array.isArray(arrivoVuoto.json().inviti),
    'inviti in arrivo per un\u2019azienda senza inviti: lista vuota ma ok');
  const campReg = await req('GET', '/api/app/invite/campioni?token=' + encodeURIComponent(tokFraAziende));
  assert(campReg.status === 200 && campReg.json().ok && campReg.json().registrata === true
    && Object.keys(campReg.json().campioni || {}).length === 0,
    'firmatario azienda registrata: il link NON porta i campioni (nemmeno i propri): serve la verifica d\u2019identit\u00e0');
  const identOspite = await req('POST', '/api/app/invite/identita', { token: tokCampioni }, null, { 'x-forwarded-for': '10.9.0.11' });
  assert(identOspite.status === 400, 'verifica d\u2019identit\u00e0 per un ospite non registrato -> 400');
  const identRich = await req('POST', '/api/app/invite/identita', { token: tokFraAziende }, null, { 'x-forwarded-for': '10.9.0.11' });
  assert(identRich.status === 200 && /^\d{6}$/.test(identRich.json().code || ''),
    'azienda registrata: richiesta codice di verifica -> codice emesso (hook e2e)');
  const identSbaglio = await req('POST', '/api/app/invite/identita/verifica', { token: tokFraAziende, code: '000000' }, null, { 'x-forwarded-for': '10.9.0.11' });
  assert(identSbaglio.status === 401, 'codice di verifica sbagliato -> 401');
  const identOk = await req('POST', '/api/app/invite/identita/verifica', { token: tokFraAziende, code: identRich.json().code }, null, { 'x-forwarded-for': '10.9.0.11' });
  assert(identOk.status === 200 && identOk.json().token && identOk.json().email === 'antonio@azienda-e2e.it',
    'codice di verifica giusto -> token d\u2019identit\u00e0 per l\u2019azienda');
  const propriNope = await req('GET', '/api/app/invite/campioni-propri?token=' + encodeURIComponent(tokFraAziende), null, loginForma.json().token);
  assert(propriNope.status === 401, 'campioni-propri con la sessione di UN\u2019ALTRA azienda -> 401');
  const propriOk = await req('GET', '/api/app/invite/campioni-propri?token=' + encodeURIComponent(tokFraAziende), null, identOk.json().token);
  assert(propriOk.status === 200 && propriOk.json().ok && propriOk.json().campioni.firma === campOk.json().campioni.firma
    && propriOk.json().datiAzienda && propriOk.json().datiAzienda.piva === '01234567890',
    'identit\u00e0 verificata: l\u2019azienda riceve i SUOI campioni e i SUOI dati (firma e timbro salvati)');
  const verReg = await req('POST', '/api/app/invite/verify', { token: tokFraAziende });
  const verOspite = await req('POST', '/api/app/invite/verify', { token: tokCampioni });
  assert(verReg.json().registrata === true && !verOspite.json().registrata,
    'verify distingue il destinatario azienda registrata dall\u2019ospite');

  /* ---------- Firma elettronica semplice (FES) ---------- */
  /* Opt-in per azienda: attivata nelle impostazioni, esposta dalla verify solo
   * per il firmatario azienda che l'ha attiva, il firmato col modo FES e'
   * accettato solo se l'azienda del firmatario l'ha attiva, e l'assemblaggio
   * finale salta certificato e TSA apponendo la nota FES. */
  function testoPdfFes(bytes) {
    const zlib = require('zlib');
    const raw = bytes.toString('latin1');
    let testo = raw;
    for (const m of raw.matchAll(/stream\r?\n/g)) {
      const start = m.index + m[0].length;
      const end = raw.indexOf('endstream', start);
      if (end < 0) continue;
      try {
        const stream = zlib.inflateSync(Buffer.from(raw.slice(start, end), 'latin1')).toString('latin1');
        testo += stream;
        /* pdf-lib incita le stringhe testo in esadecimale (<4D41...> Tj). */
        for (const h of stream.matchAll(/<([0-9A-Fa-f]+)>/g)) {
          testo += Buffer.from(h[1], 'hex').toString('latin1');
        }
      } catch (_) { /* binario */ }
    }
    return testo;
  }
  const fesOff = await req('GET', '/api/app/gestione/impostazioni', null, tokAz);
  assert(fesOff.status === 200 && fesOff.json().firmaSemplice === false,
    'FES: default spento nelle impostazioni azienda');
  const fesOn = await req('POST', '/api/app/gestione/impostazioni', {
    nome: 'Antonio srl', notifiche: { pdfCompletato: true, copie: [] }, consegna: { pdfNelWebhook: true }, firmaSemplice: true
  }, tokAz);
  assert(fesOn.status === 200, 'FES: l\u2019azienda attiva la firma semplice');
  const fesDopo = await req('GET', '/api/app/gestione/impostazioni', null, tokAz);
  assert(fesDopo.json().firmaSemplice === true, 'FES: rilettura con la firma semplice attiva');
  const fesRiscrivi = await req('POST', '/api/app/gestione/impostazioni', { nome: 'Antonio srl', notifiche: { pdfCompletato: true, copie: [] } }, tokAz);
  assert(fesRiscrivi.status === 200 && (await req('GET', '/api/app/gestione/impostazioni', null, tokAz)).json().firmaSemplice === true,
    'FES: il POST senza il campo conserva lo stato (come i campioni)');
  const verFesAz = await req('POST', '/api/app/invite/verify', { token: tokFraAziende });
  const verFesOspite = await req('POST', '/api/app/invite/verify', { token: tokCampioni });
  assert(verFesAz.json().firmaSemplice === true && verFesOspite.json().firmaSemplice === false,
    'FES: la verify la espone solo per l\u2019azienda che l\u2019ha attiva, mai per gli ospiti');
  const fesOspite = await req('POST', '/api/app/invite/signed', {
    token: tokSenza, modo: 'FES', pdfBase64: pdfFirma, signedSha256: shaFirmato, answers: {}, signs: []
  });
  assert(fesOspite.status === 403, 'FES: un ospite non puo\u2019 firmare in modalita\u2019 semplice -> 403');
  /* Firma FES completa su envelope SaaS: firmatario unico = azienda con FES
   * attiva. Il documento finale esce SENZA pagina di certificato e con la
   * nota FES (impronta + data) al suo posto. */
  const { PDFDocument: PDFlFes, StandardFonts: SFFes } = require('../server/node_modules/pdf-lib');
  const docFes = await PDFlFes.create();
  const pgFes = docFes.addPage([595.28, 841.89]);
  pgFes.drawText('Contratto FES', { x: 48, y: 780, size: 14, font: await docFes.embedFont(SFFes.Helvetica) });
  const pdfFes = Buffer.from(await docFes.save());
  const envFes = await req('POST', '/api/saas/v1/envelopes', {
    name: 'fes.pdf', pdfBase64: pdfFes.toString('base64'), days: 5,
    signers: [{ email: 'antonio@azienda-e2e.it' }], idempotencyKey: 'e2e-fes-1'
  }, 'v6sk_test123');
  assert(envFes.status === 200, 'FES: envelope col firmatario azienda FES creata');
  const urlFes = (/#invito=([^&]+)/.exec(envFes.json().signers[0].url) || [])[1];
  const shaFes = require('crypto').createHash('sha256').update(pdfFes).digest('hex');
  const fesSigned = await req('POST', '/api/app/invite/signed', {
    token: urlFes, modo: 'FES', pdfBase64: pdfFes.toString('base64'), signedSha256: shaFes, answers: {}, signs: []
  });
  assert(fesSigned.status === 200 && fesSigned.json().finaleInCorso === true,
    'FES: firma semplice dell\u2019azienda accettata con assemblaggio in corso (' + fesSigned.status + ')');
  let fesFinale = null;
  for (let i = 0; i < 40 && !fesFinale; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const f = await req('GET', '/api/app/invite/final?token=' + encodeURIComponent(urlFes)).catch(() => null);
    if (f && f.status === 200) fesFinale = f.buf;
  }
  assert(fesFinale, 'FES: documento finale assemblato');
  const testoFes = testoPdfFes(fesFinale);
  assert(testoFes.includes('FIRMA ELETTRONICA SEMPLICE') && !testoFes.includes('CERTIFICATO N.'),
    'FES: il documento finale porta la nota FES e NON la pagina di certificato');
  /* Fallback fail-safe: con UN solo firmatario in modalita' normale il
   * documento finale torna al percorso completo (certificato, niente nota
   * FES), anche se gli altri hanno firmato in FES. */
  const docMisto = await PDFlFes.create();
  const pgMisto = docMisto.addPage([595.28, 841.89]);
  pgMisto.drawText('Contratto misto', { x: 48, y: 780, size: 14, font: await docMisto.embedFont(SFFes.Helvetica) });
  const pdfMisto = Buffer.from(await docMisto.save());
  const envMisto = await req('POST', '/api/saas/v1/envelopes', {
    name: 'misto.pdf', pdfBase64: pdfMisto.toString('base64'), days: 5,
    signers: [{ email: 'antonio@azienda-e2e.it' }, { email: 'misto@esempio.it' }], idempotencyKey: 'e2e-fes-2'
  }, 'v6sk_test123');
  assert(envMisto.status === 200 && envMisto.json().signers.length === 2, 'FES: envelope mista a 2 firmatari creata');
  const urlMistoAz = (/#invito=([^&]+)/.exec(envMisto.json().signers[0].url) || [])[1];
  const urlMistoOspite = (/#invito=([^&]+)/.exec(envMisto.json().signers[1].url) || [])[1];
  const shaMisto = require('crypto').createHash('sha256').update(pdfMisto).digest('hex');
  const mistoAz = await req('POST', '/api/app/invite/signed', {
    token: urlMistoAz, modo: 'FES', pdfBase64: pdfMisto.toString('base64'), signedSha256: shaMisto, answers: {}, signs: []
  });
  assert(mistoAz.status === 200, 'FES: firma FES del primo firmatario accettata');
  const mistoOspite = await req('POST', '/api/app/invite/signed', {
    token: urlMistoOspite, pdfBase64: pdfMisto.toString('base64'), signedSha256: shaMisto, answers: {}, signs: []
  });
  assert(mistoOspite.status === 200, 'FES: firma normale dell\u2019ospite accettata');
  let mistoFinale = null;
  for (let i = 0; i < 40 && !mistoFinale; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const f = await req('GET', '/api/app/invite/final?token=' + encodeURIComponent(urlMistoOspite)).catch(() => null);
    if (f && f.status === 200) mistoFinale = f.buf;
  }
  assert(mistoFinale, 'FES: documento finale misto assemblato');
  const testoMisto = testoPdfFes(mistoFinale);
  assert(testoMisto.includes('CERTIFICATO N.') && !testoMisto.includes('FIRMA ELETTRONICA SEMPLICE'),
    'FES: basta un firmatario normale per tornare al certificato completo (fail-safe)');

  /* Wizard: il mittente vede subito se l'email del firmatario e' un'azienda
   * V6 registrata (variante dashboard) e, se sbaglia indirizzo sul dominio
   * giusto, riceve i suggerimenti. */
  const destNoAuth = await req('GET', '/api/app/gestione/verifica-destinatario?email=antonio%40azienda-e2e.it');
  assert(destNoAuth.status === 401, 'verifica destinatario senza token -> 401');
  const destSi = await req('GET', '/api/app/gestione/verifica-destinatario?email=' + encodeURIComponent('antonio@azienda-e2e.it'), null, tokAz);
  assert(destSi.status === 200 && destSi.json().registrata === true && destSi.json().nome === 'Antonio srl' && destSi.json().suggerimenti.length === 0,
    'verifica destinatario: azienda registrata riconosciuta col suo nome');
  const destDominio = await req('GET', '/api/app/gestione/verifica-destinatario?email=' + encodeURIComponent('pippo@azienda-e2e.it'), null, tokAz);
  assert(destDominio.status === 200 && destDominio.json().registrata === false
    && destDominio.json().suggerimenti.includes('antonio@azienda-e2e.it'),
    'indirizzo sbagliato sul dominio giusto: suggerito l\u2019indirizzo registrato');
  const destFuori = await req('GET', '/api/app/gestione/verifica-destinatario?email=' + encodeURIComponent('x@nessuno-altrove.test'), null, tokAz);
  assert(destFuori.status === 200 && destFuori.json().registrata === false && destFuori.json().suggerimenti.length === 0,
    'dominio senza registrazioni: nessun suggerimento');
  /* Controllo dei dati azienda scritti nel PDF: P.IVA (checksum), coerenza
   * con la scheda dati dell'azienda, PDF senza layer di testo. */
  const { PDFDocument: PDFlCtrl, StandardFonts: SFCtrl } = require('../server/node_modules/pdf-lib');
  async function pdfCtrl(piva, ragione) {
    const doc = await PDFlCtrl.create();
    const pagina = doc.addPage([595.28, 841.89]);
    pagina.drawText('Ragione sociale: ' + (ragione || '') + '\nPartita IVA: ' + piva, { x: 50, y: 700, size: 12, font: await doc.embedFont(SFCtrl.Helvetica) });
    return Buffer.from(await doc.save()).toString('base64');
  }
  const ctrlNoAuth = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: 'JVBERi0' });
  assert(ctrlNoAuth.status === 401, 'controlla-pdf senza token -> 401');
  await req('POST', '/api/app/gestione/impostazioni/campioni', { timbroDati: { ragione_sociale: 'Antonio E2E S.r.l.', piva: '00743110157', citta: 'Campolongo Maggiore' } }, tokAz);
  const ctrlOk = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: await pdfCtrl('00743110157', 'Antonio E2E S.r.l.') }, tokAz);
  assert(ctrlOk.status === 200 && ctrlOk.json().controlli && ctrlOk.json().controlli.esito === 'ok',
    'controlla-pdf: P.IVA valida e coerente con la scheda dati -> ok');
  const ctrlErr = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: await pdfCtrl('12345678901', 'Antonio E2E S.r.l.') }, tokAz);
  assert(ctrlErr.status === 200 && ctrlErr.json().controlli.esito === 'err' && ctrlErr.json().controlli.messaggi.some((m) => /NON VALIDA/.test(m.testo)),
    'controlla-pdf: P.IVA con checksum sbagliato -> err');
  const ctrlDivergente = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: await pdfCtrl('00743110157', 'Societa Fantasma S.p.A.') }, tokAz);
  assert(ctrlDivergente.status === 200 && ctrlDivergente.json().controlli.esito === 'warn',
    'controlla-pdf: ragione sociale nel documento diversa dalla scheda -> warn');
  const ctrlScansione = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: Buffer.from('%PDF-1.4 documento scansionato senza testo').toString('base64') }, tokAz);
  assert(ctrlScansione.status === 200 && ctrlScansione.json().controlli.esito === 'non-controllabile',
    'controlla-pdf: PDF senza layer di testo -> non-controllabile (fail-open)');
  const ctrlNonPdf = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: Buffer.from('non e un pdf').toString('base64') }, tokAz);
  assert(ctrlNonPdf.status === 400, 'controlla-pdf con un file che non e un PDF -> 400');
  /* Switch per azienda: controllo P.IVA e VIES on/off dall'impostazioni. */
  const ctrlBad = await req('POST', '/api/app/gestione/impostazioni/campioni', { controllo: 'si' }, tokAz);
  assert(ctrlBad.status === 400, 'controllo non valido (stringa) -> 400');
  const ctrlOff = await req('POST', '/api/app/gestione/impostazioni/campioni', { controllo: { piva: false } }, tokAz);
  assert(ctrlOff.status === 200 && ctrlOff.json().controllo && ctrlOff.json().controllo.piva === false && ctrlOff.json().controllo.vies === true,
    'controllo: P.IVA off salvata, VIES resta on (default)');
  const ctrlImp = await req('POST', '/api/app/gestione/impostazioni', { nome: 'Antonio E2E' }, tokAz);
  assert(ctrlImp.status === 200, 'POST impostazioni generali ok');
  const ctrlDopoImp = await req('GET', '/api/app/gestione/impostazioni/campioni', null, tokAz);
  assert(ctrlDopoImp.json().controllo && ctrlDopoImp.json().controllo.piva === false,
    'il POST generale delle impostazioni non resetta gli switch dei controlli');
  const ctrlSpento = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: await pdfCtrl('12345678901', 'Antonio E2E S.r.l.') }, tokAz);
  assert(ctrlSpento.status === 200 && ctrlSpento.json().controlli.esito !== 'err' && !ctrlSpento.json().controlli.messaggi.some((m) => /P\.IVA/.test(m.testo)),
    'controlla-pdf con controllo P.IVA off: nessun giudizio sulla partita IVA');
  const ctrlRiacc = await req('POST', '/api/app/gestione/impostazioni/campioni', { controllo: { piva: true, vies: false } }, tokAz);
  assert(ctrlRiacc.status === 200 && ctrlRiacc.json().controllo.piva === true && ctrlRiacc.json().controllo.vies === false,
    'controllo: riattivato P.IVA, VIES spento');
  const ctrlRiattivo = await req('POST', '/api/app/gestione/controlla-pdf', { pdfBase64: await pdfCtrl('12345678901', 'Antonio E2E S.r.l.') }, tokAz);
  assert(ctrlRiattivo.status === 200 && ctrlRiattivo.json().controlli.esito === 'err',
    'controlla-pdf con controllo P.IVA riattivato: di nuovo err sulla P.IVA sbagliata');
  await req('POST', '/api/app/gestione/impostazioni/campioni', { controllo: { piva: true, vies: true } }, tokAz);
  const campFalso = await req('GET', '/api/app/invite/campioni?token=modifica.mac');
  assert(campFalso.status === 401, 'campioni con token falsificato -> 401');
  const sysGet = await req('GET', '/api/app/gestione/sistema', null, tok);
  assert(sysGet.status === 200 && sysGet.json().configurazione.smtp.pronto === false
    && sysGet.json().configurazione.prezziRevisione.certificata.commercialista === 90,
    'sistema per l\u2019operatore: SMTP spento in e2e e prezzi di default');
  const sysPost = await req('POST', '/api/app/gestione/sistema', { emailNotifiche: 'ops@v6e2e.it', copiaV6: true, prezziRevisione: { giudizio: { commercialista: 25, avvocato: 35 }, certificata: { commercialista: 100, avvocato: 120 } } }, tok);
  assert(sysPost.status === 200 && sysPost.json().configurazione.emailNotifiche === 'ops@v6e2e.it',
    'l\u2019operatore salva email di amministrazione e listino revisione');
  const revOp = await req('GET', '/api/app/gestione/revisioni', null, tok);
  assert(revOp.status === 200 && revOp.json().servizi.certificata.commercialista === 100,
    'il listino runtime si riflette nel registro revisioni (prezzo sovrascritto)');
  const sysAz = await req('GET', '/api/app/gestione/sistema', null, tokAz);
  assert(sysAz.status === 403, 'pagina sistema per il tenant -> 403');

  /* [F2] Sicurezza P2: audit di sistema con hash-chain, ispezionabile solo dall'operatore. */
  const auditNoTok = await req('GET', '/api/app/gestione/audit');
  assert(auditNoTok.status === 401, 'audit senza token -> 401');
  const auditAz = await req('GET', '/api/app/gestione/audit', null, tokAz);
  assert(auditAz.status === 403, 'audit del tenant -> 403 (solo amministrazione V6)');
  const auditAzVer = await req('GET', '/api/app/gestione/audit/verifica', null, tokAz);
  assert(auditAzVer.status === 403, 'verifica audit del tenant -> 403');
  const auditLista = await req('GET', '/api/app/gestione/audit', null, tok);
  assert(auditLista.status === 200 && auditLista.json().totale >= 10
    && auditLista.json().voci.some((v) => v.azione === 'registrazione-azienda')
    && auditLista.json().voci.some((v) => v.azione === 'accesso'),
    'audit: accessi, registrazioni e gestione registrati con attore, azione e catena');
  const auditVer = await req('GET', '/api/app/gestione/audit/verifica', null, tok);
  assert(auditVer.status === 200 && auditVer.json().integrita.ok === true, 'audit: verifica della catena hash -> integra');

  /* [F3] Pagina Sviluppatore: terminale del server, solo amministrazione V6. */
  const devNoTok = await req('GET', '/api/app/gestione/sviluppatore');
  assert(devNoTok.status === 401, 'sviluppatore senza token -> 401');
  const devAz = await req('GET', '/api/app/gestione/sviluppatore', null, tokAz);
  assert(devAz.status === 403, 'sviluppatore del tenant -> 403 (solo amministrazione V6)');
  const devOk = await req('GET', '/api/app/gestione/sviluppatore?n=50', null, tok);
  assert(devOk.status === 200 && devOk.json().ok && Array.isArray(devOk.json().log) && devOk.json().log.length > 0
    && Number.isFinite(devOk.json().stato.uptimeSec) && String(devOk.json().stato.nodo).startsWith('v'),
    'sviluppatore: terminale con log del server e stato del processo (uptime, memoria, nodo)');
  const devErr = await req('GET', '/api/app/gestione/sviluppatore?n=50&errori=1', null, tok);
  assert(devErr.status === 200 && Array.isArray(devErr.json().log)
    && devErr.json().log.every((v) => v.livello === 'warn' || v.livello === 'error'),
    'sviluppatore: filtro errori restituisce solo avvisi ed errori');
  const devHtml = await req('GET', '/dashboard');
  assert(devHtml.buf.toString('utf8').includes('sec-sviluppatore') && devHtml.buf.toString('utf8').includes('dev-log'),
    'dashboard: pagina Sviluppatore con terminale presente');
  const impHtml = devHtml.buf.toString('utf8');
  assert(impHtml.includes('imp-consegna-pdf') && impHtml.includes('pdfNelWebhook') && impHtml.includes('envelope.completa'),
    'dashboard: impostazioni azienda con opzione consegna PDF nel webhook');

  /* [F] Piu' aziende insieme: ognuna con i suoi dati, nessuna vede quelli
   * delle altre; l'operatore supervisiona tutto. */
  const NUM_AZ = 5;
  const aziende = [];
  for (let i = 1; i <= NUM_AZ; i++) {
    const email = 'azienda' + i + '@multi-e2e.it';
    const nome = 'Multi E2E ' + i + ' S.r.l.';
    const hdr = { 'x-forwarded-for': '10.9.0.7' };
    const reg = await req('POST', '/api/saas/v1/registrazione', { azienda: nome, email }, null, hdr);
    assert(reg.status === 200 && reg.json().piano === 'gratuita', 'registrazione azienda ' + i + ' (piano gratuito)');
    const cod = await req('POST', '/api/app/login/email', { email }, null, hdr);
    assert(cod.status === 200 && /^\d{6}$/.test(cod.json().code || ''), 'codice email per azienda ' + i);
    const login = await req('POST', '/api/app/login', { method: 'email', email, code: cod.json().code });
    assert(login.status === 200 && login.json().ruolo === 'azienda', 'login azienda ' + i + ' (ruolo azienda)');
    const up = await req('POST', '/api/app/gestione/modelli', { name: 'Modello-' + i + '.pdf', pdfBase64: pdf }, login.json().token);
    assert(up.status === 200 && up.json().modello.owner === email, 'modello di azienda ' + i + ' con owner corretto');
    const attiva = await req('POST', '/api/app/gestione/le-mie-api', { azienda: nome }, login.json().token, hdr);
    assert(attiva.status === 200 && attiva.json().apiKey.startsWith('v6sk_') && attiva.json().partnerId === reg.json().partnerId,
      'attivazione chiave di azienda ' + i + ' dalla dashboard (stesso partnerId della registrazione)');
    const env = await req('POST', '/api/saas/v1/envelopes', { name: 'Env-' + i + '.pdf', pdfBase64: Buffer.from('%PDF-1.4 multi-' + i).toString('base64'), signers: [{ email: 'cliente' + i + '@esempio.it' }], idempotencyKey: 'multi-' + i }, attiva.json().apiKey);
    assert(env.status === 200, 'envelope di azienda ' + i + ' dalla sua chiave');
    aziende.push({ i, email, token: login.json().token, modelloId: up.json().modello.id, docSha: env.json().envelope.docSha256, apiKey: attiva.json().apiKey });
  }

  /* Isolamento incrociato: ogni azienda vede solo la sua libreria e i suoi documenti. */
  for (const a of aziende) {
    const altra = aziende.find((b) => b.i !== a.i);
    const modAltro = await req('GET', '/api/app/gestione/modelli/' + altra.modelloId, null, a.token);
    assert(modAltro.status === 404, 'azienda ' + a.i + ' NON apre il modello di azienda ' + altra.i + ' (404)');
    const docAltro = await req('GET', '/api/app/gestione/documenti', null, a.token);
    assert(!(docAltro.json().documenti || []).some((d) => d.doc === altra.docSha), 'azienda ' + a.i + ' NON vede il documento di azienda ' + altra.i);
    const mia = await req('GET', '/api/app/gestione/le-mie-api', null, a.token);
    assert(mia.json().quota.settimana.usate === 1, 'quota di azienda ' + a.i + ': 1 envelope usata');
  }
  const modListaMulti = await req('GET', '/api/app/gestione/modelli', null, aziende[0].token);
  assert(modListaMulti.json().modelli.length === 1 && modListaMulti.json().modelli[0].owner === aziende[0].email,
    'la libreria di azienda 1 contiene solo il suo modello (non quelli delle altre ' + (NUM_AZ - 1) + ')');
  const ossMulti = await req('GET', '/api/app/gestione/osservabilita', null, tok);
  for (const a of aziende) {
    assert(JSON.stringify(ossMulti.json().aziende).includes(a.email), 'osservabilita: azienda ' + a.i + ' visibile all\u2019operatore');
  }

  /* Il tetto anti-abuso della registrazione resta in piedi: 6a richiesta dallo stesso IP -> 429. */
  const regIp = await req('POST', '/api/saas/v1/registrazione', { azienda: 'Multi Troppo S.r.l.', email: 'troppo@multi-e2e.it' }, null, { 'x-forwarded-for': '10.9.0.7' });
  assert(regIp.status === 429, '6a registrazione dallo stesso IP -> 429 (limite anti-abuso)');

  /* [G2] Sicurezza P2: 2FA self-service con QR code. Account dedicato per
   * non toccare gli altri flussi di login: attivando la 2FA il secondo
   * fattore diventa obbligatorio per quell'account. */
  const hdr2fa = { 'x-forwarded-for': '10.9.0.9' };
  const reg2fa = await req('POST', '/api/saas/v1/registrazione', { azienda: 'DueFA E2E S.r.l.', email: 'duefa@2fa-e2e.it' }, null, hdr2fa);
  assert(reg2fa.status === 200, 'registrazione azienda per il flusso 2FA');
  const cod2fa = await req('POST', '/api/app/login/email', { email: 'duefa@2fa-e2e.it' }, null, hdr2fa);
  assert(cod2fa.status === 200 && cod2fa.json().code, 'codice email per l account 2FA');
  const login2fa = await req('POST', '/api/app/login', { method: 'email', email: 'duefa@2fa-e2e.it', code: cod2fa.json().code });
  assert(login2fa.status === 200 && login2fa.json().token, 'login senza 2FA -> token (l account parte senza secondo fattore)');
  const tok2fa = login2fa.json().token;

  const stato2fa0 = await req('GET', '/api/app/gestione/totp', null, tok2fa);
  assert(stato2fa0.status === 200 && stato2fa0.json().attivo === false, 'stato 2FA iniziale: non attivo');

  const attiva2fa = await req('POST', '/api/app/gestione/totp/attiva', {}, tok2fa);
  assert(attiva2fa.status === 200 && /^[A-Z2-7]+=*$/.test(attiva2fa.json().base32) && attiva2fa.json().otpauth.startsWith('otpauth://totp/'),
    'attivazione 2FA -> segreto base32 + URI otpauth (il QR lo genera il browser dal segreto locale)');

  const confBad2fa = await req('POST', '/api/app/gestione/totp/conferma', { code: '000000' }, tok2fa);
  assert(confBad2fa.status === 401, 'conferma con codice falso -> 401 (serve un codice reale)');

  const { parseTotpSecret: parse2fa, totpAt: totpAt2fa } = require('../server/app-login.js');
  const codiceReale2fa = () => totpAt2fa(parse2fa(attiva2fa.json().base32), Math.floor(Date.now() / 30000) * 30);
  const conf2fa = await req('POST', '/api/app/gestione/totp/conferma', { code: codiceReale2fa() }, tok2fa);
  assert(conf2fa.status === 200 && conf2fa.json().attivo === true, 'conferma con codice reale -> 2FA attiva');
  assert(fs.readFileSync(persistE2e.percorso('v6-sign-totp.json')).subarray(0, 6).toString('ascii') === 'V6ENC1',
    '2FA: i segreti authenticator sono cifrati a riposo (V6ENC1)');
  const stato2fa1 = await req('GET', '/api/app/gestione/totp', null, tok2fa);
  assert(stato2fa1.status === 200 && stato2fa1.json().attivo === true, 'stato 2FA: attivo');
  const attivaDiNuovo = await req('POST', '/api/app/gestione/totp/attiva', {}, tok2fa);
  assert(attivaDiNuovo.status === 409, 'riattivazione con 2FA gia attiva -> 409');

  const cod2fa2 = await req('POST', '/api/app/login/email', { email: 'duefa@2fa-e2e.it' }, null, hdr2fa);
  const loginSenza2fa = await req('POST', '/api/app/login', { method: 'email', email: 'duefa@2fa-e2e.it', code: cod2fa2.json().code });
  assert(loginSenza2fa.status === 401 && loginSenza2fa.json().totpRichiesto === true, 'login senza codice authenticator -> 401 con totpRichiesto');

  const loginCon2fa = await req('POST', '/api/app/login', { method: 'email', email: 'duefa@2fa-e2e.it', code: cod2fa2.json().code, totp: codiceReale2fa() });
  assert(loginCon2fa.status === 200 && loginCon2fa.json().token, 'login con codice authenticator -> token');
  const tok2fa2 = loginCon2fa.json().token;

  const disBad2fa = await req('POST', '/api/app/gestione/totp/disattiva', { code: '000000' }, tok2fa2);
  assert(disBad2fa.status === 401, 'disattivazione con codice sbagliato -> 401');
  const dis2fa = await req('POST', '/api/app/gestione/totp/disattiva', { code: codiceReale2fa() }, tok2fa2);
  assert(dis2fa.status === 200 && dis2fa.json().attivo === false, 'disattivazione con codice valido -> 2FA spenta');
  const cod2fa3 = await req('POST', '/api/app/login/email', { email: 'duefa@2fa-e2e.it' }, null, hdr2fa);
  const loginDopo2fa = await req('POST', '/api/app/login', { method: 'email', email: 'duefa@2fa-e2e.it', code: cod2fa3.json().code });
  assert(loginDopo2fa.status === 200 && loginDopo2fa.json().token, 'dopo la disattivazione il login torna a un solo fattore');

  /* [G] Sicurezza P1: revoca di tutte le sessioni. Sta in fondo perche'
   * il bump dell'epoch invalida TUTTI i token emessi finora. */
  const revNoOp = await req('POST', '/api/app/gestione/revoca-sessioni', {}, tokAz);
  assert(revNoOp.status === 403, 'revoca sessioni da azienda -> 403 (solo operatore)');
  const revocaTutto = await req('POST', '/api/app/gestione/revoca-sessioni', {}, tok);
  assert(revocaTutto.status === 200 && Number.isFinite(revocaTutto.json().epoch), 'operatore: revoca di tutte le sessioni');
  const dopoRevoca = await req('GET', '/api/app/gestione/documenti', null, tok);
  assert(dopoRevoca.status === 401 && /revocata/i.test(dopoRevoca.json().error || ''), 'token operatore pre-revoca -> 401 (sessione revocata)');
  const dopoAz = await req('GET', '/api/app/gestione/documenti', null, tokAz);
  assert(dopoAz.status === 401, 'anche i token azienda pre-revoca -> 401');
  const codOp2 = await req('POST', '/api/app/login/email', { email: 'denis@e2e.it' });
  assert(codOp2.status === 200 && codOp2.json().code, 'codice email ancora disponibile dopo la revoca');
  const loginOp2 = await req('POST', '/api/app/login', { method: 'email', email: 'denis@e2e.it', code: codOp2.json().code });
  assert(loginOp2.status === 200 && loginOp2.json().token, 'login fresco dopo la revoca');
  const okDopo = await req('GET', '/api/app/gestione/documenti', null, loginOp2.json().token);
  assert(okDopo.status === 200, 'token fresco funziona dopo la revoca');

  console.log('\nE2E OK: ' + passati + ' verifiche superate');
  srv.kill();
  process.exit(0);
})().catch((e) => {
  console.error('ERRORE: ' + e.message + '\nlog:\n' + log.slice(-2500));
  srv.kill();
  process.exit(1);
});
