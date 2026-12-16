/*
 * Carico multi-azienda per V6 Sign, ciclo completo.
 *
 * Simula N aziende (default 50) che fanno l'intero percorso di un cliente
 * reale: registrazione self-service (piano gratuito), login con codice email,
 * upload di un modello in libreria, envelope via chiave API, FIRMA del
 * firmatario e ricezione del DOCUMENTO FINALE con certificato di firma
 * (assemblato dal server, con pagina di certificato).
 *
 * Avvio: node tests/carico-aziende.js [N]   (N default 50)
 * Nota: usa APP_EMAIL_CODE_ECHO (hook test-only), PDF reali con campi
 * compilabili (pdf-lib) e un sink SMTP locale per gli invii; gli indirizzi IP
 * arrivano da x-forwarded-for, come farebbe il reverse proxy di produzione.
 */
const NUM = Math.max(1, Number(process.argv[2]) || 50);
const PORT = 4110;
const SMTP_PORT = 3588;
process.env.PORT = String(PORT);
process.env.APP_ACCESS_CODE = 'codice-test';
process.env.APP_TOKEN_SECRET = 'segreto-carico';
process.env.APP_LOGIN_EMAIL = 'denis@e2e.it';
process.env.APP_EMAIL_CODE_ECHO = '1';
process.env.V6_SAS_PARTNERS = 'formanext:v6sk_test123:v6wh_segreto1';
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

for (const f of ['v6-saas-partner.json', 'v6-sign-modelli.json', 'v6-saas-envelope.json',
  'v6-sign-professionisti.json', 'v6-sign-richieste-revisione.json', 'v6-sign-impostazioni.json',
  'v6-sign-impostazioni-sistema.json', 'v6-sign-doc-firmati.json', 'v6-sign-partner-registrati.json',
  'v6-sign-session-epoch.json', 'v6-sign-totp.json', 'v6-sign-audit.json']) {
  fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}
for (const f of fs.readdirSync(os.tmpdir())) {
  if (f.startsWith('v6-sign-doc-')) fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}

/* Sink SMTP minimo: registra i destinatari e accetta tutto. */
const ricevute = [];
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

/* TSA finta su loopback (porta fissa, come il sink SMTP): il server figlio la
 * eredita via V6_TSA_URL e ogni certificato finale deve riportare il timestamp
 * RFC 3161 ottenuto. Risponde granted (status 0, token vuoto). */
const TSA_PORT = 3589;
const corpoTsr = Buffer.from([0x30, 0x05, 0x30, 0x03, 0x02, 0x01, 0x00]);
const tsaFinta = http.createServer((rq, rs) => {
  rs.writeHead(200, { 'Content-Type': 'application/timestamp-reply' });
  rs.end(corpoTsr);
});
tsaFinta.listen(TSA_PORT, '127.0.0.1');
process.env.V6_TSA_URL = 'http://127.0.0.1:' + TSA_PORT + '/tsr';

const srv = spawn(process.execPath, ['server/server.js'], { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });

const latenze = { registrazione: [], codice: [], login: [], upload: [], envelope: [], firma: [], certificato: [] };
function req(method, p, body, token, extraHeaders) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = require('http').request({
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

(async () => {
  const tInizio = Date.now();
  for (let i = 0; i < 60; i++) { try { await req('GET', '/api/health'); break; } catch (e) { await wait(250); } }

  console.log('Carico V6 Sign (ciclo completo con firma): ' + NUM + ' aziende\n');
  const falliti = [];
  const aziende = [];
  for (let i = 1; i <= NUM; i++) {
    const tag = String(i).padStart(3, '0');
    const email = 'carico' + tag + '@carico-e2e.it';
    const nome = 'Carico ' + tag + ' S.r.l.';
    const cliente = 'cliente' + tag + '@esempio.it';
    const hdr = { 'x-forwarded-for': '10.10.' + Math.floor(i / 200) + '.' + (i % 200 + 1) };

    const reg = await misurata('registrazione', () => req('POST', '/api/saas/v1/registrazione', { azienda: nome, email }, null, hdr));
    if (reg.status !== 200) { falliti.push('registrazione ' + tag + ' -> ' + reg.status + ' ' + JSON.stringify(reg.json())); continue; }

    const cod = await misurata('codice', () => req('POST', '/api/app/login/email', { email }, null, hdr));
    if (cod.status !== 200 || !cod.json().code) { falliti.push('codice ' + tag + ' -> ' + cod.status); continue; }

    const login = await misurata('login', () => req('POST', '/api/app/login', { method: 'email', email, code: cod.json().code }));
    if (login.status !== 200 || login.json().ruolo !== 'azienda') { falliti.push('login ' + tag + ' -> ' + login.status); continue; }
    const tok = login.json().token;

    /* La registrazione non emette piu' le chiavi: attivazione dalla dashboard
     * aziendale (stesso partnerId, nessun doppione). */
    const attivaChiavi = await req('POST', '/api/app/gestione/le-mie-api', { azienda: nome }, tok);
    if (attivaChiavi.status !== 200 || !attivaChiavi.json().apiKey) { falliti.push('attivazione chiavi ' + tag + ' -> ' + attivaChiavi.status); continue; }
    const apiKey = attivaChiavi.json().apiKey;

    const doc = await PdfLib.PDFDocument.create();
    const pag = doc.addPage([595.28, 841.89]);
    doc.getForm().createTextField('prezzo').addToPage(pag);
    /* Metadati unici: senza titolo diverso due PDF generati nello stesso
     * secondo hanno bytes identici (stesso sha256) e il secondo firmerebbe
     * "il documento dell'azienda precedente". */
    doc.setTitle('Carico ' + tag + ' \u2014 documento azienda ' + tag);
    doc.setKeywords(['carico', tag]);
    const pdfBase = Buffer.from(await doc.save());
    const up = await misurata('upload', () => req('POST', '/api/app/gestione/modelli', { name: 'Modello-' + tag + '.pdf', pdfBase64: pdfBase.toString('base64') }, tok));
    if (up.status !== 200 || up.json().modello.owner !== email) { falliti.push('upload ' + tag + ' -> ' + up.status); continue; }

    const env = await misurata('envelope', () => req('POST', '/api/saas/v1/envelopes',
      { name: 'Env-' + tag + '.pdf', pdfBase64: pdfBase.toString('base64'), signers: [{ email: cliente }], idempotencyKey: 'carico-' + tag }, apiKey));
    if (env.status !== 200) { falliti.push('envelope ' + tag + ' -> ' + env.status + ' ' + JSON.stringify(env.json()).slice(0, 120)); continue; }
    const urlFirma = (env.json().signers || [])[0] && env.json().signers[0].url;
    const tokenInvito = urlFirma && decodeURIComponent((/#invito=([^&]+)/.exec(urlFirma) || [])[1] || '');
    if (!tokenInvito) { falliti.push('link firma ' + tag + ' mancante'); continue; }

    /* Firma: il firmatario apre, verifica e firma; il server assembla il finale. */
    const firmato = await misurata('firma', async () => {
      const apri = await req('GET', '/api/app/invite/document?token=' + tokenInvito);
      if (apri.status !== 200 || apri.buf.slice(0, 5).toString() !== '%PDF-') return { status: apri.status, passo: 'apertura', json: () => ({}) };
      const ver = await req('POST', '/api/app/invite/verify', { token: tokenInvito });
      if (ver.status !== 200 || ver.json().email !== cliente) return { status: ver.status, passo: 'verifica', json: () => ({}) };
      const firmatoBytes = Buffer.concat([pdfBase, Buffer.from('\n%firmato-' + tag)]);
      const sig = await req('POST', '/api/app/invite/signed', { token: tokenInvito,
        pdfBase64: firmatoBytes.toString('base64'), signedSha256: crypto.createHash('sha256').update(firmatoBytes).digest('hex'),
        answers: { prezzo: tag }, signs: [] });
      return Object.assign(sig, { passo: 'firma' });
    });
    /* L'assemblaggio finale e' asincrono: la firma risponde subito con
     * finaleInCorso, il documento finale compare in archivio dopo. */
    if (!firmato || firmato.status !== 200) {
      falliti.push('firma ' + tag + ' (' + (firmato && firmato.passo) + ') -> ' + (firmato ? firmato.status : 'errore') + (firmato ? ' ' + JSON.stringify(firmato.json()).slice(0, 160) : ''));
      continue;
    }

    /* Certificato: il documento finale firmato con pagina di certificato
     * (poll: l'assemblaggio in background puo' metterci qualche secondo
     * sotto carico). */
    const lista = await misurata('certificato', async () => {
      let mio = null;
      const envRif = env.json().envelope;
      for (let attesa = 0; attesa < 200 && !mio; attesa++) {
        const docList = await req('GET', '/api/app/gestione/documenti', null, tok);
        mio = (docList.json().documenti || []).find((d) => (d.doc === envRif.docKey || d.doc === envRif.docSha256) && d.finale === true);
        if (!mio) await wait(50);
      }
      if (!mio) return { status: 0, ok: false, msg: 'documento finale mai in archivio (10s)' };
      const fin = await req('GET', '/api/app/gestione/documenti/' + mio.doc + '/final', null, tok);
      return Object.assign(fin, { ok: fin.status === 200 && fin.buf.slice(0, 5).toString() === '%PDF-' && fin.buf.length > pdfBase.length });
    });
    if (!lista || !lista.ok) {
      falliti.push('certificato ' + tag + ' -> ' + (lista ? lista.status + ' ' + (lista.msg || '') : 'errore'));
      continue;
    }
    aziende.push({ i, tag, email, tok, cliente, modelloId: up.json().modello.id });
    if (i % 10 === 0) console.log('  ' + i + '/' + NUM + ' aziende completate (' + (Date.now() - tInizio) + 'ms)');
  }
  await wait(300);

  /* Isolamento a campione: ogni azienda non vede il modello dell'azienda successiva. */
  let isolamentoOk = 0;
  for (const a of aziende) {
    const altra = aziende.find((b) => b.i === (a.i % NUM) + 1);
    if (!altra || altra === a) continue;
    const resp = await req('GET', '/api/app/gestione/modelli/' + altra.modelloId, null, a.tok);
    if (resp.status === 404) isolamentoOk += 1; else falliti.push('isolamento: azienda ' + a.tag + ' vede modello di ' + altra.tag + ' (' + resp.status + ')');
  }
  /* Consegna email: ogni azienda riceve il documento completato e il suo firmatario pure. */
  let emailOk = 0;
  for (const a of aziende) {
    if (ricevute.includes(a.email) && ricevute.includes(a.cliente)) emailOk += 1;
    else falliti.push('email: azienda ' + a.tag + ' o firmatario non ha ricevuto il completato');
  }

  /* P2: il timestamp TSA deve risultare ottenuto e l'archivio cifrato su disco. */
  if (!log.includes('TSA: timestamp RFC 3161 ottenuto')) falliti.push('tsa: nessun timestamp RFC 3161 ottenuto dal server');
  try {
    const persistCarico = require('../server/store-persist.js');
    const docSuDisco = fs.readdirSync(persistCarico.dataDir()).filter((f) => f.startsWith('v6-sign-doc-'));
    const cifrato = docSuDisco.length > 0 && docSuDisco.every((f) =>
      fs.readFileSync(path.join(persistCarico.dataDir(), f)).subarray(0, 6).toString('ascii') === 'V6ENC1');
    if (!cifrato) falliti.push('cifratura: archivio documenti non cifrato su disco (V6ENC1 atteso)');
  } catch (e) {
    falliti.push('cifratura: verifica su disco fallita (' + e.message + ')');
  }

  const durata = Date.now() - tInizio;
  console.log('\n--- Riepilogo (' + NUM + ' aziende, ' + durata + 'ms totali) ---');
  console.log('Completate (firma + certificato): ' + aziende.length + '/' + NUM + ' · isolamento: ' + isolamentoOk + '/' + aziende.length + ' · email completato: ' + emailOk + '/' + aziende.length);
  for (const fase of Object.keys(latenze)) console.log('  ' + fase.padEnd(14) + 'n=' + latenze[fase].length + '  ' + stat(latenze[fase]));
  if (falliti.length) {
    console.log('\nFALLIMENTI (' + falliti.length + '):');
    falliti.slice(0, 20).forEach((f) => console.log('  ' + f));
  } else {
    console.log('\nCARICO OK: nessun fallimento');
  }
  srv.kill(); sink.close(); tsaFinta.close();
  process.exit(falliti.length ? 1 : 0);
})().catch((e) => { console.error('ERRORE: ' + e.message + '\nlog:\n' + log.slice(-2000)); srv.kill(); sink.close(); tsaFinta.close(); process.exit(1); });
