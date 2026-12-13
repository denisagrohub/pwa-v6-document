/*
 * Carico multi-azienda per V6 Sign.
 *
 * Simula N aziende (default 50) che fanno il percorso completo di un cliente
 * reale: registrazione self-service (piano gratuito), login con codice email,
 * upload di un modello in libreria, envelope via chiave API e verifiche di
 * isolamento tra aziende. Misura latenze per fase e riepiloga i fallimenti.
 *
 * Avvio: node tests/carico-aziende.js [N]   (N default 50)
 * Nota: usa APP_EMAIL_CODE_ECHO (hook test-only) e indirizzi IP simulati via
 * x-forwarded-for, come farebbe il reverse proxy di produzione.
 */
const NUM = Math.max(1, Number(process.argv[2]) || 50);
const PORT = 4110;
process.env.PORT = String(PORT);
process.env.APP_ACCESS_CODE = 'codice-test';
process.env.APP_TOKEN_SECRET = 'segreto-carico';
process.env.APP_LOGIN_EMAIL = 'denis@e2e.it';
process.env.APP_EMAIL_CODE_ECHO = '1';
process.env.V6_SAS_PARTNERS = 'formanext:v6sk_test123:v6wh_segreto1';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

for (const f of ['v6-saas-partner.json', 'v6-sign-modelli.json', 'v6-saas-envelope.json',
  'v6-sign-professionisti.json', 'v6-sign-richieste-revisione.json', 'v6-sign-impostazioni.json',
  'v6-sign-impostazioni-sistema.json', 'v6-sign-doc-firmati.json', 'v6-sign-partner-registrati.json']) {
  fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}
for (const f of fs.readdirSync(os.tmpdir())) {
  if (f.startsWith('v6-sign-doc-')) fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}

const srv = spawn(process.execPath, ['server/server.js'], { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });

const latenze = { registrazione: [], codice: [], login: [], upload: [], envelope: [], lettura: [] };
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

  console.log('Carico V6 Sign: ' + NUM + ' aziende\n');
  const falliti = [];
  const aziende = [];
  for (let i = 1; i <= NUM; i++) {
    const tag = String(i).padStart(3, '0');
    const email = 'carico' + tag + '@carico-e2e.it';
    const nome = 'Carico ' + tag + ' S.r.l.';
    const hdr = { 'x-forwarded-for': '10.10.' + Math.floor(i / 200) + '.' + (i % 200 + 1) };

    const reg = await misurata('registrazione', () => req('POST', '/api/saas/v1/registrazione', { azienda: nome, email }, null, hdr));
    if (reg.status !== 200) { falliti.push('registrazione ' + tag + ' -> ' + reg.status + ' ' + JSON.stringify(reg.json())); continue; }

    const cod = await misurata('codice', () => req('POST', '/api/app/login/email', { email }, null, hdr));
    if (cod.status !== 200 || !cod.json().code) { falliti.push('codice ' + tag + ' -> ' + cod.status); continue; }

    const login = await misurata('login', () => req('POST', '/api/app/login', { method: 'email', email, code: cod.json().code }));
    if (login.status !== 200 || login.json().ruolo !== 'azienda') { falliti.push('login ' + tag + ' -> ' + login.status); continue; }
    const tok = login.json().token;

    const pdfUnico = Buffer.from('%PDF-1.4 carico-' + tag).toString('base64');
    const up = await misurata('upload', () => req('POST', '/api/app/gestione/modelli', { name: 'Modello-' + tag + '.pdf', pdfBase64: pdfUnico }, tok));
    if (up.status !== 200 || up.json().modello.owner !== email) { falliti.push('upload ' + tag + ' -> ' + up.status); continue; }

    const env = await misurata('envelope', () => req('POST', '/api/saas/v1/envelopes',
      { name: 'Env-' + tag + '.pdf', pdfBase64: pdfUnico, signers: [{ email: 'cliente' + tag + '@esempio.it' }], idempotencyKey: 'carico-' + tag }, reg.json().apiKey));
    if (env.status !== 200) { falliti.push('envelope ' + tag + ' -> ' + env.status + ' ' + JSON.stringify(env.json()).slice(0, 120)); continue; }

    const lista = await misurata('lettura', () => req('GET', '/api/app/gestione/modelli', null, tok));
    if (lista.status !== 200 || lista.json().modelli.length !== 1) { falliti.push('libreria ' + tag + ' -> ' + lista.status); continue; }

    aziende.push({ i, tag, email, tok, modelloId: up.json().modello.id, docSha: env.json().envelope.docSha256 });
    if (i % 10 === 0) console.log('  ' + i + '/' + NUM + ' aziende completate (' + (Date.now() - tInizio) + 'ms)');
  }

  /* Isolamento a campione: ogni azienda non vede il modello dell'azienda successiva. */
  let isolamentoOk = 0;
  for (const a of aziende) {
    const altra = aziende.find((b) => b.i === (a.i % NUM) + 1);
    if (!altra || altra === a) continue;
    const resp = await req('GET', '/api/app/gestione/modelli/' + altra.modelloId, null, a.tok);
    if (resp.status === 404) isolamentoOk += 1; else falliti.push('isolamento: azienda ' + a.tag + ' vede modello di ' + altra.tag + ' (' + resp.status + ')');
  }

  const durata = Date.now() - tInizio;
  console.log('\n--- Riepilogo (' + NUM + ' aziende, ' + durata + 'ms totali) ---');
  console.log('Completate: ' + aziende.length + '/' + NUM + ' · isolamento verificato: ' + isolamentoOk + '/' + aziende.length);
  for (const fase of Object.keys(latenze)) console.log('  ' + fase.padEnd(14) + 'n=' + latenze[fase].length + '  ' + stat(latenze[fase]));
  if (falliti.length) {
    console.log('\nFALLIMENTI (' + falliti.length + '):');
    falliti.slice(0, 20).forEach((f) => console.log('  ' + f));
  } else {
    console.log('\nCARICO OK: nessun fallimento');
  }
  srv.kill();
  process.exit(falliti.length ? 1 : 0);
})().catch((e) => { console.error('ERRORE: ' + e.message + '\nlog:\n' + log.slice(-2000)); srv.kill(); process.exit(1); });
