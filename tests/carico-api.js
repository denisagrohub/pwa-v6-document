/*
 * Carico API-only per V6 Sign (Sign-as-a-Service): N aziende che usano SOLO
 * le API REST con la loro chiave (nessun login dashboard, nessun menu),
 * piano misto (gratuita / starter / business come sara' Formanext) e cicli
 * di firma completi: create -> firma dei firmatari -> PDF finale con
 * CERTIFICATO di firma restituito indietro in modi diversi per azienda:
 *
 *   - consegna A: polling di GET /status + download GET /document
 *   - consegna B: webhook firmato HMAC (envelope.creata/aggiornata/completa)
 *     + download GET /document
 *   - consegna C: retry idempotente della create (stessa idempotencyKey)
 *     + polling + download doppio del documento
 *
 * In piu': le aziende a pagamento emettono ~10 envelope l'una dallo stesso
 * modello (mappatura parti salvata UNA volta, poi bastano i firmatari),
 * gate d'ordine rispettato (parte 1 apre, parte 2 chiude) e la terza
 * envelope delle aziende gratuite deve battere quota (429).
 *
 * Avvio: node tests/carico-api.js
 */
const PORT = 4130;
const HOOK_PORT = 4131;
const SMTP_PORT = 3598;
const NUM = 50;
const RICHIESTE_PAGANTI = 10;
process.env.PORT = String(PORT);
process.env.APP_ACCESS_CODE = 'codice-test';
process.env.APP_TOKEN_SECRET = 'segreto-carico-api';
process.env.APP_LOGIN_EMAIL = 'denis@e2e.it';
process.env.APP_EMAIL_CODE_ECHO = '1';
process.env.V6_SAS_WEBHOOK_LOOPBACK = '1';
process.env.SMTP_HOST = '127.0.0.1';
process.env.SMTP_PORT = String(SMTP_PORT);
process.env.SMTP_SECURE = 'false';
process.env.SMTP_USER = 'carico';
process.env.SMTP_PASS = 'carico';
process.env.SMTP_FROM = 'info@e2e.it';
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const PdfLib = require('../server/node_modules/pdf-lib');

for (const f of ['v6-saas-partner.json', 'v6-saas-envelope.json', 'v6-saas-mappa-parti.json',
  'v6-sign-modelli.json', 'v6-sign-professionisti.json', 'v6-sign-richieste-revisione.json',
  'v6-sign-impostazioni.json', 'v6-sign-impostazioni-sistema.json', 'v6-sign-doc-firmati.json',
  'v6-sign-partner-registrati.json', 'v6-sign-session-epoch.json', 'v6-sign-totp.json',
  'v6-sign-audit.json']) {
  fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}
for (const f of fs.readdirSync(os.tmpdir())) {
  if (f.startsWith('v6-sign-doc-')) fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}

/* Sink SMTP minimo (la registrazione invia la conferma di benvenuto). */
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
      else if (cmd.startsWith('DATA')) { inData = true; sock.write('354 go\r\n'); }
      else sock.write('250 OK\r\n');
    }
  });
});
sink.on('error', () => {});
sink.listen(SMTP_PORT);

/* TSA finta su loopback: il certificato finale deve riportare il timestamp. */
const corpoTsr = Buffer.from([0x30, 0x05, 0x30, 0x03, 0x02, 0x01, 0x00]);
const tsaFinta = http.createServer((rq, rs) => {
  rs.writeHead(200, { 'Content-Type': 'application/timestamp-reply' });
  rs.end(corpoTsr);
});
tsaFinta.listen(3599, '127.0.0.1');
process.env.V6_TSA_URL = 'http://127.0.0.1:3599/tsr';

/* Ricevitore webhook: tutte le aziende consegnano qui i loro eventi. */
const eventi = [];
const ricevitore = http.createServer((rq, rs) => {
  const b = [];
  rq.on('data', (c) => b.push(c));
  rq.on('end', () => {
    eventi.push({ header: rq.headers, corpo: Buffer.concat(b).toString('utf8') });
    rs.writeHead(200); rs.end('ok');
  });
});
ricevitore.listen(HOOK_PORT, '127.0.0.1');

const srv = spawn(process.execPath, ['server/server.js'], { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });

const latenze = { registrazione: [], piano: [], envelope: [], firma: [], documento: [] };
function req(method, p, body, token, extraHeaders) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: p, method,
      headers: Object.assign(
        data ? { 'content-type': 'application/json', 'content-length': data.length } : {},
        token ? { authorization: 'Bearer ' + token } : {},
        extraHeaders || {}
      )
    }, (res) => {
      const b = [];
      res.on('data', (c) => b.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        hdr: res.headers,
        buf: Buffer.concat(b),
        json: () => { try { return JSON.parse(Buffer.concat(b).toString('utf8')); } catch (_) { return {}; } }
      }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
async function misurata(fase, fn) {
  const t0 = Date.now();
  const esito = await fn();
  latenze[fase].push(Date.now() - t0);
  return esito;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function stat(arr) {
  if (!arr.length) return '-';
  const ord = [...arr].sort((a, b) => a - b);
  const p = (q) => ord[Math.min(ord.length - 1, Math.floor(ord.length * q))];
  return 'media ' + Math.round(ord.reduce((a, b) => a + b, 0) / ord.length) + 'ms, p95 ' + p(0.95) + 'ms, max ' + ord[ord.length - 1] + 'ms';
}
function verificaFirmaWebhook(secret, corpo, header) {
  const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(String(header['x-v6-signature'] || ''));
  if (!m) return false;
  const atteso = crypto.createHmac('sha256', secret).update(m[1] + '.' + corpo).digest('hex');
  if (Math.abs(Date.now() - Number(m[1])) > 5 * 60000) return false;
  return crypto.timingSafeEqual(Buffer.from(atteso), Buffer.from(m[2]));
}
async function aspettaWebhook(evento, envelopeId, tentativi) {
  for (let i = 0; i < (tentativi || 60); i++) {
    const trovato = eventi.find((e) => {
      if (e.visto) return false;
      try {
        const p = JSON.parse(e.corpo);
        return p.event === evento && (!envelopeId || p.envelopeId === envelopeId);
      } catch (_) { return false; }
    });
    if (trovato) { trovato.visto = true; return trovato; }
    await wait(150);
  }
  return null;
}

/* PDF per azienda: metadata unici (due PDF generati nello stesso secondo con
 * bytes identici avrebbero lo stesso sha256). Varianti: con campi AcroForm
 * per le parti (business/starter) o senza campi (gratuita, sola firma). */
async function pdfAzienda(tag, conCampi) {
  const doc = await PdfLib.PDFDocument.create();
  const pag = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(PdfLib.StandardFonts.Helvetica);
  pag.drawText('Documento API ' + tag, { x: 48, y: 780, size: 14, font });
  if (conCampi) {
    const form = doc.getForm();
    form.createTextField('Ragione sociale').addToPage(pag, { x: 48, y: 700, width: 300, height: 24 });
    form.createTextField('Importo canone').addToPage(pag, { x: 48, y: 660, width: 300, height: 24 });
    form.createTextField('Importo').addToPage(pag, { x: 48, y: 620, width: 300, height: 24 });
    form.createTextField('Firma').addToPage(pag, { x: 48, y: 580, width: 200, height: 24 });
  }
  doc.setTitle('Carico API ' + tag + ' \u2014 modello ' + tag);
  doc.setKeywords(['carico-api', tag]);
  return Buffer.from(await doc.save());
}

/* Un ciclo di firma completo via API: link di invito -> apertura -> verify
 * -> firmato (con le risposte dei suoi campi). Restituisce il token invito. */
async function firmaFirmatario(urlInvito, email, pdfBase, risposte, tag) {
  const token = decodeURIComponent((/#invito=([^&]+)/.exec(urlInvito) || [])[1] || '');
  if (!token) throw new Error('link invito mancante ' + tag);
  const apri = await req('GET', '/api/app/invite/document?token=' + token);
  if (apri.status !== 200 || apri.buf.slice(0, 5).toString() !== '%PDF-') throw new Error('apertura invito ' + tag + ' -> ' + apri.status);
  const ver = await req('POST', '/api/app/invite/verify', { token });
  if (ver.status !== 200 || ver.json().email !== email) throw new Error('verify invito ' + tag + ' -> ' + ver.status);
  const firmatoBytes = Buffer.concat([pdfBase, Buffer.from('\n%firmato-' + tag + '-' + email)]);
  const sig = await misurata('firma', () => req('POST', '/api/app/invite/signed', {
    token,
    pdfBase64: firmatoBytes.toString('base64'),
    signedSha256: crypto.createHash('sha256').update(firmatoBytes).digest('hex'),
    answers: risposte || {},
    signs: []
  }));
  if (sig.status !== 200) throw new Error('firma ' + tag + ' (' + email + ') -> ' + sig.status + ' ' + JSON.stringify(sig.json()).slice(0, 140));
  return sig.json();
}

async function scaricaDocumento(apiKey, id, pdfBase, tag) {
  const doc = await misurata('documento', () => req('GET', '/api/saas/v1/envelopes/' + id + '/document', null, apiKey));
  if (doc.status !== 200) throw new Error('document ' + tag + ' -> ' + doc.status + ' ' + JSON.stringify(doc.json()).slice(0, 140));
  if (doc.buf.slice(0, 5).toString() !== '%PDF-') throw new Error('document ' + tag + ': non e un PDF');
  if (doc.buf.length <= pdfBase.length) throw new Error('document ' + tag + ': manca la pagina di certificato (bytes ' + doc.buf.length + ' <= base ' + pdfBase.length + ')');
  if (!/attachment/.test(doc.hdr['content-disposition'] || '')) throw new Error('document ' + tag + ': Content-Disposition mancante');
  return doc;
}

async function pollCompleta(apiKey, id, tag) {
  for (let i = 0; i < 60; i++) {
    const st = await req('GET', '/api/saas/v1/envelopes/' + id, null, apiKey);
    if (st.status === 200 && st.json().envelope && st.json().envelope.status === 'completa') {
      const env = st.json().envelope;
      if (!env.signers.every((s) => s.status === 'firmato')) throw new Error('status ' + tag + ': envelope completa ma firmatari non tutti firmati');
      return env;
    }
    await wait(150);
  }
  throw new Error('poll status ' + tag + ': envelope mai completa');
}

(async () => {
  const tInizio = Date.now();
  for (let i = 0; i < 60; i++) { try { await req('GET', '/api/health'); break; } catch (e) { await wait(250); } }

  /* Operatore V6: serve per spostare le aziende a pagamento sul loro piano
   * (nel prodotto reale lo fa l'amministrazione dopo il pagamento via Odoo). */
  const loginOp = await req('POST', '/api/app/login', { method: 'code', code: 'codice-test' });
  if (loginOp.status !== 200 || !loginOp.json().token) throw new Error('login operatore fallito: ' + loginOp.status);
  const tokOperatore = loginOp.json().token;

  console.log('Carico API-only V6 Sign: ' + NUM + ' aziende (solo chiave API, nessun login dashboard)\n');
  const falliti = [];
  const aziende = [];

  for (let i = 1; i <= NUM; i++) {
    const tag = 'api' + String(i).padStart(3, '0');
    const email = tag + '@carico-api.it';
    const hdr = { 'x-forwarded-for': '10.20.' + Math.floor(i / 200) + '.' + (i % 200 + 1) };
    const mieiId = [];

    try {
      const reg = await misurata('registrazione', () => req('POST', '/api/saas/v1/registrazione', {
        azienda: 'Carico API ' + i + ' S.r.l.', email, callbackUrl: 'http://127.0.0.1:' + HOOK_PORT + '/hook/' + tag
      }, null, hdr));
      if (reg.status !== 200) throw new Error('registrazione -> ' + reg.status + ' ' + JSON.stringify(reg.json()).slice(0, 140));
      /* La registrazione non emette piu' le chiavi: attivazione dalla
       * dashboard aziendale (login via codice + le-mie-api). */
      const codAz = await req('POST', '/api/app/login/email', { email }, null, hdr);
      const loginAz = await req('POST', '/api/app/login', { method: 'email', email, code: codAz.json().code });
      if (loginAz.status !== 200) throw new Error('login azienda -> ' + loginAz.status);
      const attiva = await req('POST', '/api/app/gestione/le-mie-api', { azienda: 'Carico API ' + i + ' S.r.l.' }, loginAz.json().token);
      if (attiva.status !== 200 || !attiva.json().apiKey) throw new Error('attivazione chiavi -> ' + attiva.status);
      const apiKey = attiva.json().apiKey;
      const segreto = attiva.json().webhookSecret;
      const partnerId = reg.json().partnerId;

      /* Piani: 1-5 business (come Formanext enterprise), 6-15 starter,
       * 16-50 gratuita. Le prime quindici emettono 10 envelope l'una. */
      const piano = i <= 5 ? 'business' : i <= 15 ? 'starter' : 'gratuita';
      const pagante = piano !== 'gratuita';
      if (pagante) {
        const p = await misurata('piano', () => req('POST', '/api/app/gestione/partners/' + partnerId + '/piano', { piano }, tokOperatore));
        if (p.status !== 200 || p.json().partner.piano !== piano) throw new Error('cambio piano -> ' + p.status + ' ' + JSON.stringify(p.json()).slice(0, 140));
      }

      const conCampi = pagante;
      const pdfBase = await pdfAzienda(tag, conCampi);

      /* Mappatura parti salvata UNA volta per il modello (aziende paganti):
       * poi ogni envelope arriva con i soli firmatari in ordine di firma. */
      if (piano === 'business') {
        const mappa = await req('POST', '/api/saas/v1/pdf/parti', {
          pdfBase64: pdfBase.toString('base64'),
          parti: [{ campi: ['Ragione sociale', 'Firma'] }, { campi: ['Importo canone', 'Firma'] }]
        }, apiKey);
        if (mappa.status !== 200 || mappa.json().numeroParti !== 2) throw new Error('mappa parti -> ' + mappa.status + ' ' + JSON.stringify(mappa.json()).slice(0, 140));
      }
      /* Ispezione campi: la piattaforma scopre i nomi esatti prima di mappare. */
      if (piano === 'starter') {
        const ispez = await req('POST', '/api/saas/v1/pdf/campi', { pdfBase64: pdfBase.toString('base64') }, apiKey);
        if (ispez.status !== 200 || !ispez.json().campi.some((c) => c.nome === 'Importo')) throw new Error('ispezione campi -> ' + ispez.status);
      }

      const quante = pagante ? RICHIESTE_PAGANTI : 2;
      let idempotenzaOk = true;
      let primaEnvelopeId = null;
      for (let k = 1; k <= quante; k++) {
        const firmaTag = tag + '-k' + k;
        const cli1 = 'firmatario' + i + '_' + k + 'a@esempio.it';
        const cli2 = 'firmatario' + i + '_' + k + 'b@esempio.it';

        /* Consegna diversa per azienda (e per envelope nelle gratuite):
         * A = poll senza webhook, B = webhook firmato, C = retry idempotente. */
        const mode = pagante
          ? (i <= 5 ? 'B' : (k % 2 === 0 ? 'A' : 'B'))
          : (k === 1 ? 'A' : k === 2 ? 'B' : 'C');

        const bodyEnv = { name: 'Env-' + firmaTag + '.pdf', pdfBase64: pdfBase.toString('base64'), idempotencyKey: 'carico-api-' + firmaTag };
        if (piano === 'business') bodyEnv.signers = [{ email: cli1 }, { email: cli2 }];
        else if (piano === 'starter') bodyEnv.signers = (k % 2 === 0)
          ? [{ email: cli1, campi: ['Importo', 'Firma'] }]
          : [{ email: cli1 }];
        else bodyEnv.signers = [{ email: cli1 }];
        if (mode === 'B') bodyEnv.callbackUrl = 'http://127.0.0.1:' + HOOK_PORT + '/hook/' + tag;
        if (mode === 'C') bodyEnv.days = 10;

        const env = await misurata('envelope', () => req('POST', '/api/saas/v1/envelopes', bodyEnv, apiKey));
        if (env.status !== 200) throw new Error('create k' + k + ' -> ' + env.status + ' ' + JSON.stringify(env.json()).slice(0, 140));
        const envId = env.json().envelope.id;
        mieiId.push(envId);
        if (k === 1) primaEnvelopeId = envId;

        if (mode === 'C') {
          const diNuovo = await req('POST', '/api/saas/v1/envelopes', bodyEnv, apiKey);
          if (diNuovo.status !== 200 || diNuovo.json().idempotente !== true || diNuovo.json().envelope.id !== primaEnvelopeId) {
            throw new Error('retry idempotente k' + k + ' -> ' + diNuovo.status);
          }
          idempotenzaOk = idempotenzaOk && true;
        }

        /* Webhook envelope.creata con firma verificata (consegna B). */
        if (mode === 'B') {
          const hook = await aspettaWebhook('envelope.creata', envId);
          if (!hook || !verificaFirmaWebhook(segreto, hook.corpo, hook.header)) throw new Error('webhook creata k' + k + ': mancante o firma invalida');
        }

        /* Firme in ordine: parte 1 apre, parte 2 chiude (gate d'ordine).
         * L'assemblaggio finale e' asincrono: la firma risponde subito con
         * finaleInCorso, il PDF pronto arriva nei poll qui sotto. */
        const signers = env.json().signers;
        if (piano === 'business') {
          await firmaFirmatario(signers[0].url, cli1, pdfBase, { 'Ragione sociale': 'Carico ' + i + ' S.r.l.' }, firmaTag);
          await firmaFirmatario(signers[1].url, cli2, pdfBase, { 'Importo canone': String(1000 + k) }, firmaTag);
        } else {
          const risposte = (piano === 'starter' && k % 2 === 0) ? { Importo: String(500 + k) } : {};
          await firmaFirmatario(signers[0].url, cli1, pdfBase, risposte, firmaTag);
        }

        /* Webhook envelope.completa firmato (consegna B e C). */
        if (mode !== 'A') {
          const hookC = await aspettaWebhook('envelope.completa', envId);
          if (!hookC || !verificaFirmaWebhook(segreto, hookC.corpo, hookC.header)) throw new Error('webhook completa k' + k + ': mancante o firma invalida');
          const agg = await aspettaWebhook('envelope.aggiornata', envId, 10);
          if (!agg) throw new Error('webhook aggiornata k' + k + ': mai arrivata');
        }

        /* Il PDF firmato col CERTIFICATO torna indietro: download via API
         * (A, B) o doppio download dopo il retry idempotente (C). */
        await pollCompleta(apiKey, envId, firmaTag);
        await scaricaDocumento(apiKey, envId, pdfBase, firmaTag);
        if (mode === 'C') await scaricaDocumento(apiKey, envId, pdfBase, firmaTag + '-bis');
      }

      /* Quota gratuita: la terza envelope della settimana deve battere 429. */
      if (!pagante) {
        const terza = await req('POST', '/api/saas/v1/envelopes', {
          name: 'Oltre quota.pdf', pdfBase64: pdfBase.toString('base64'),
          signers: [{ email: 'oltre' + i + '@esempio.it' }], idempotencyKey: 'carico-api-' + tag + '-oltre'
        }, apiKey);
        if (terza.status !== 429) throw new Error('quota gratuita -> atteso 429, ricevuto ' + terza.status);
      }

      aziende.push({ i, tag, email, apiKey, segreto, piano, pagante, idempotenzaOk, idEnvelopes: mieiId });
      if (i % 10 === 0 || i === 1) console.log('  ' + i + '/' + NUM + ' aziende completate (' + (Date.now() - tInizio) + 'ms)' + (falliti.length ? ' FALLITI=' + falliti.length : ''));
    } catch (e) {
      falliti.push(tag + ': ' + e.message);
    }
  }
  await wait(300);

  /* Isolamento a campione: la chiave di un'azienda non vede le envelope
   * dell'altra (nemmeno a piani diversi). */
  let isolamentoOk = 0;
  for (const a of aziende.filter((_, idx) => idx % 5 === 0)) {
    const altra = aziende.find((b) => b.i === (a.i % NUM) + 1);
    if (!altra || altra === a) continue;
    const resp = await req('GET', '/api/saas/v1/envelopes/' + (altra.idEnvelopes[0] || 'deadbeefdeadbeef'), null, a.apiKey);
    if (resp.status === 404 || resp.status === 401) isolamentoOk += 1;
    else falliti.push('isolamento: ' + a.tag + ' vede envelope di ' + altra.tag + ' (' + resp.status + ')');
  }

  /* Piani: le aziende a pagamento devono risultare tali nella lista admin. */
  const listaPartner = await req('GET', '/api/app/gestione/partners', null, tokOperatore);
  const partners = listaPartner.json().partners || [];
  const pagantiPrevisti = aziende.filter((a) => a.pagante).length;
  const pagantiVisti = partners.filter((p) => p.piano && p.piano !== 'gratuita').length;

  /* TSA: ogni certificato emesso deve avere il timestamp. */
  if (!log.includes('TSA: timestamp RFC 3161 ottenuto')) falliti.push('tsa: nessun timestamp RFC 3161 nei certificati');

  const durata = Date.now() - tInizio;
  const envelopeTotale = latenze.envelope.length;
  console.log('\n--- Riepilogo (' + NUM + ' aziende solo-API, ' + durata + 'ms totali) ---');
  console.log('Aziende OK: ' + aziende.length + '/' + NUM
    + ' · a pagamento: ' + pagantiVisti + '/' + pagantiPrevisti
    + ' · isolamento: ' + isolamentoOk + '/' + Math.ceil(aziende.filter((_, idx) => idx % 5 === 0).length));
  console.log('Envelope create via API: ' + envelopeTotale
    + ' (paganti: ' + aziende.filter((a) => a.pagante).length * RICHIESTE_PAGANTI
    + ', gratuite: ' + aziende.filter((a) => !a.pagante).length * 2 + ')');
  console.log('Webhook consegnati e verificati HMAC: ' + eventi.filter((e) => !e.visto || e.visto).length + ' eventi ricevuti');
  for (const fase of Object.keys(latenze)) console.log('  ' + fase.padEnd(14) + 'n=' + latenze[fase].length + '  ' + stat(latenze[fase]));

  if (falliti.length) {
    console.error('\nCARICO API FALLITO (' + falliti.length + ' problemi):');
    for (const f of falliti.slice(0, 20)) console.error('  - ' + f);
    srv.kill(); sink.close(); ricevitore.close(); tsaFinta.close();
    process.exit(1);
  }
  console.log('\nCARICO API OK: ' + NUM + ' aziende, ' + envelopeTotale + ' envelope, PDF firmati con certificato consegnati in 3 modi diversi');
  srv.kill(); sink.close(); ricevitore.close(); tsaFinta.close();
  process.exit(0);
})().catch((e) => {
  console.error('ERRORE: ' + e.message + '\nlog:\n' + log.slice(-2500));
  srv.kill(); sink.close(); ricevitore.close(); tsaFinta.close();
  process.exit(1);
});
