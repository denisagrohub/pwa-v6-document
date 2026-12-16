/*
 * Carico ENTERPRISE da menu per V6 Sign: N aziende che NON usano le chiavi
 * API (solo dashboard aziendale, piano enterprise a pagamento) e percorrono
 * il ciclo completo con PIU' FIRME e REVISIONE PROFESSIONALE:
 *
 *   1. registrazione self-service + piano enterprise (attivato dall'operatore)
 *   2. login azienda con codice email
 *   3. attivazione del servizio di revisione (partner V6, a pagamento)
 *   4. upload del modello in libreria
 *   5. revisione CERTIFICATA spinta al partner AVVOCATO (portale a token):
 *      legge, corregge i campi, il server ricompone il PDF con la pagina
 *      di certificazione
 *   6. invio alla firma DAL MENU con piu' parti: l'azienda stessa compila la
 *      sua parte (parte 1) e i controfirmatari firmano dopo (gate d'ordine)
 *   7. archivio: documento finale con TUTTE le firme + certificato,
 *      timeline parti corretta, email di completamento a tutti
 *
 * Avvio: node tests/carico-enterprise-menu.js [N]   (N default 50)
 */
const NUM = Math.max(1, Number(process.argv[2]) || 50);
const PORT = 4140;
const SMTP_PORT = 3688;
process.env.PORT = String(PORT);
process.env.APP_ACCESS_CODE = 'codice-test';
process.env.APP_TOKEN_SECRET = 'segreto-carico-enterprise';
process.env.APP_LOGIN_EMAIL = 'denis@e2e.it';
process.env.APP_EMAIL_CODE_ECHO = '1';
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
const zlib = require('zlib');
const { spawn } = require('child_process');
const PdfLib = require('../server/node_modules/pdf-lib');

for (const f of ['v6-saas-partner.json', 'v6-saas-envelope.json', 'v6-saas-mappa-parti.json',
  'v6-sign-modelli.json', 'v6-sign-professionisti.json', 'v6-sign-richieste-revisione.json',
  'v6-sign-servizio-revisione.json', 'v6-sign-impostazioni.json', 'v6-sign-impostazioni-sistema.json',
  'v6-sign-doc-firmati.json', 'v6-sign-partner-registrati.json', 'v6-sign-session-epoch.json',
  'v6-sign-totp.json', 'v6-sign-audit.json']) {
  fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}
for (const f of fs.readdirSync(os.tmpdir())) {
  if (f.startsWith('v6-sign-doc-') || f.startsWith('v6-sign-modello-')) fs.rmSync(path.join(os.tmpdir(), f), { force: true });
}

/* Sink SMTP minimo: le email di revisione e di completamento devono uscire. */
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

/* TSA finta: ogni certificato finale deve riportare il timestamp RFC 3161. */
const corpoTsr = Buffer.from([0x30, 0x05, 0x30, 0x03, 0x02, 0x01, 0x00]);
const tsaFinta = http.createServer((rq, rs) => {
  rs.writeHead(200, { 'Content-Type': 'application/timestamp-reply' });
  rs.end(corpoTsr);
});
tsaFinta.listen(3689, '127.0.0.1');
process.env.V6_TSA_URL = 'http://127.0.0.1:3689/tsr';

const srv = spawn(process.execPath, ['server/server.js'], { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });

const latenze = { registrazione: [], piano: [], login: [], upload: [], revisione: [], invia: [], firma: [], archivio: [] };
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

/* Modello dell'azienda: campi AcroForm reali (li corregge l'avvocato e poi
 * li compilano le parti in firma). Metadata unici per azienda. */
async function pdfAzienda(tag) {
  const doc = await PdfLib.PDFDocument.create();
  const pag = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(PdfLib.StandardFonts.Helvetica);
  pag.drawText('Contratto Enterprise ' + tag, { x: 48, y: 780, size: 14, font });
  const form = doc.getForm();
  form.createTextField('Ragione sociale').addToPage(pag, { x: 48, y: 700, width: 300, height: 24 });
  form.createTextField('Importo canone').addToPage(pag, { x: 48, y: 660, width: 300, height: 24 });
  form.createTextField('Firma').addToPage(pag, { x: 48, y: 620, width: 200, height: 24 });
  doc.setTitle('Enterprise ' + tag + ' \u2014 modello azienda ' + tag);
  doc.setKeywords(['carico-enterprise', tag]);
  return Buffer.from(await doc.save());
}

async function firmaParte(urlInvito, email, pdfBase, risposte, tag) {
  const token = decodeURIComponent((/#invito=([^&]+)/.exec(urlInvito) || [])[1] || '');
  if (!token) throw new Error('link invito mancante ' + tag);
  const apri = await req('GET', '/api/app/invite/document?token=' + token);
  if (apri.status !== 200 || apri.buf.slice(0, 5).toString() !== '%PDF-') throw new Error('apertura invito ' + tag + ' -> ' + apri.status);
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

(async () => {
  const tInizio = Date.now();
  for (let i = 0; i < 60; i++) { try { await req('GET', '/api/health'); break; } catch (e) { await wait(250); } }

  /* Operatore V6: attiva i piani enterprise e registra il partner avvocato. */
  const loginOp = await req('POST', '/api/app/login', { method: 'code', code: 'codice-test' });
  if (loginOp.status !== 200 || !loginOp.json().token) throw new Error('login operatore fallito: ' + loginOp.status);
  const tokOp = loginOp.json().token;

  const avv = await req('POST', '/api/app/gestione/professionisti', {
    nome: 'Studio Legale Partner', ruolo: 'avvocato', email: 'avvocato@partner-v6.it', categorie: ['contratti']
  }, tokOp);
  if (avv.status !== 200 || !avv.json().professionista || avv.json().professionista.ruolo !== 'avvocato') {
    throw new Error('creazione partner avvocato fallita: ' + avv.status + ' ' + JSON.stringify(avv.json()).slice(0, 140));
  }

  console.log('Carico ENTERPRISE da menu V6 Sign: ' + NUM + ' aziende (senza API, multi-firma, revisione avvocato)\n');
  const falliti = [];
  const aziende = [];

  for (let i = 1; i <= NUM; i++) {
    const tag = 'ent' + String(i).padStart(3, '0');
    const email = tag + '@carico-menu.it';
    const hdr = { 'x-forwarded-for': '10.30.' + Math.floor(i / 200) + '.' + (i % 200 + 1) };

    try {
      /* 1-2. Registrazione + piano enterprise attivato dall'operatore. */
      const reg = await misurata('registrazione', () => req('POST', '/api/saas/v1/registrazione', {
        azienda: 'Enterprise Menu ' + i + ' S.p.A.', email
      }, null, hdr));
      if (reg.status !== 200) throw new Error('registrazione -> ' + reg.status + ' ' + JSON.stringify(reg.json()).slice(0, 140));
      const piano = await misurata('piano', () => req('POST', '/api/app/gestione/partners/' + reg.json().partnerId + '/piano', { piano: 'enterprise' }, tokOp));
      if (piano.status !== 200 || piano.json().partner.piano !== 'enterprise') throw new Error('piano enterprise -> ' + piano.status);

      /* 3. Login azienda con codice email. */
      const cod = await req('POST', '/api/app/login/email', { email }, null, hdr);
      if (cod.status !== 200 || !cod.json().code) throw new Error('codice email -> ' + cod.status);
      const login = await misurata('login', () => req('POST', '/api/app/login', { method: 'email', email, code: cod.json().code }));
      if (login.status !== 200 || login.json().ruolo !== 'azienda') throw new Error('login azienda -> ' + login.status);
      const tok = login.json().token;

      /* 4. Servizio di revisione attivato dall'azienda (a pagamento). */
      const serv = await req('POST', '/api/app/gestione/servizio-revisione', { attivo: true }, tok);
      if (serv.status !== 200 || serv.json().attivo !== true) throw new Error('attivazione servizio revisione -> ' + serv.status);

      /* 5. Upload del modello in libreria. */
      const pdfBase = await pdfAzienda(tag);
      const up = await misurata('upload', () => req('POST', '/api/app/gestione/modelli', { name: 'Contratto-' + tag + '.pdf', pdfBase64: pdfBase.toString('base64') }, tok));
      if (up.status !== 200 || up.json().modello.owner !== email) throw new Error('upload -> ' + up.status);
      const modelloId = up.json().modello.id;

      /* 6. Revisione certificata: spinta al partner avvocato, che legge e
       * corregge; il server ricompone il PDF con la pagina di certificazione. */
      const spinta = await misurata('revisione', async () => {
        const s = await req('POST', '/api/app/gestione/modelli/' + modelloId + '/revisione-richiesta', { tipo: 'avvocato', pacchetto: 'certificata' }, tok);
        if (s.status !== 200 || !s.json().link) throw new Error('spinta revisione -> ' + s.status + ' ' + JSON.stringify(s.json()).slice(0, 140));
        const token = decodeURIComponent((/[?&]token=([^&]+)/.exec(s.json().link) || [])[1] || '');
        if (!token) throw new Error('token revisione mancante');
        const leggi = await req('POST', '/api/revisione-esterna/leggi', { token });
        if (leggi.status !== 200 || !leggi.json().pdfBase64) throw new Error('portale leggi -> ' + leggi.status);
        const cert = await req('POST', '/api/revisione-esterna/revisione-certificata', {
          token,
          note: 'Clausole verificate e allineate al modello V6',
          campi: { 'Ragione sociale': 'Enterprise Menu ' + i + ' S.p.A.', 'Importo canone': String(2500 + i) }
        });
        if (cert.status !== 200 || cert.json().stato !== 'approvato') throw new Error('revisione certificata -> ' + cert.status + ' ' + JSON.stringify(cert.json()).slice(0, 140));
        return cert;
      });

      /* Il modello ora contiene le correzioni dell'avvocato + certificazione. */
      const listaMod = await req('GET', '/api/app/gestione/modelli', null, tok);
      const mio = (listaMod.json().modelli || []).find((m) => m.id === modelloId);
      if (!mio || !mio.revisione || mio.revisione.esito !== 'approvato' || mio.revisione.ruolo !== 'avvocato') {
        throw new Error('revisione non registrata sul modello: ' + JSON.stringify(mio && mio.revisione).slice(0, 140));
      }
      const rivBytes = Buffer.from(await (async () => {
        const g = await req('GET', '/api/app/gestione/modelli/' + modelloId, null, tok);
        if (g.status !== 200 || g.buf.slice(0, 5).toString() !== '%PDF-') throw new Error('lettura modello revisionato -> ' + g.status);
        return g.buf;
      })());
      if (rivBytes.length <= pdfBase.length) throw new Error('modello revisionato senza pagina di certificazione (bytes ' + rivBytes.length + ' <= ' + pdfBase.length + ')');

      /* 7. Invio alla firma DAL MENU con piu' parti: l'azienda compila la
       * sua parte (parte 1) e i controfirmatari firmano dopo. */
      const firm2 = 'controfirma' + i + '@esempio.it';
      const parti = [
        { email, campi: ['Ragione sociale', 'Firma'] },
        { email: firm2, campi: ['Importo canone', 'Firma'] }
      ];
      const invia = await misurata('invia', () => req('POST', '/api/app/gestione/documenti/invia', {
        pdfBase64: rivBytes.toString('base64'), nome: 'Contratto-' + tag + '-firmato.pdf', giorni: 15, parti,
        modelloId
      }, tok));
      if (invia.status !== 200 || !Array.isArray(invia.json().link) || invia.json().link.length !== 2) {
        throw new Error('invio menu -> ' + invia.status + ' ' + JSON.stringify(invia.json()).slice(0, 160));
      }
      const sha = invia.json().sha;
      const link1 = invia.json().link.find((l) => l.email === email);
      const link2 = invia.json().link.find((l) => l.email === firm2);
      if (!link1 || !link2 || link1.seq !== 1 || link2.seq !== 2) throw new Error('link/seq parti mancanti o fuori ordine');

      /* Gate d'ordine (verificato sulla prima azienda): la parte 2 non puo'
       * firmare prima della parte 1. */
      if (i === 1) {
        const tok2presto = decodeURIComponent((/#invito=([^&]+)/.exec(link2.link) || [])[1] || '');
        const presto = await req('POST', '/api/app/invite/signed', {
          token: tok2presto, pdfBase64: rivBytes.toString('base64'), signedSha256: 'a'.repeat(64), answers: {}, signs: []
        });
        if (presto.status !== 409) throw new Error('gate d ordine: parte 2 firmata prima della parte 1 (' + presto.status + ')');
      }

      /* Firme in ordine: parte 1 (l'azienda) apre, parte 2 chiude. */
      await firmaParte(link1.link, email, rivBytes, { 'Ragione sociale': 'Enterprise Menu ' + i + ' S.p.A.' }, tag + '-p1');
      const chiusa = await firmaParte(link2.link, firm2, rivBytes, { 'Importo canone': String(2500 + i) }, tag + '-p2');
      if (!chiusa.finalReady) {
        /* L'assemblaggio finale e' asincrono: si attende che il documento
         * compaia finale in archivio (poll, max 10s). */
        let assemblato = false;
        for (let attesa = 0; attesa < 200 && !assemblato; attesa++) {
          await wait(50);
          const listaPre = await req('GET', '/api/app/gestione/documenti', null, tok);
          const docPre = (listaPre.json().documenti || []).find((d) => d.doc === sha);
          assemblato = !!(docPre && docPre.finale === true);
        }
        if (!assemblato) throw new Error('parte 2 firmata ma documento finale mai assemblato');
      }

      /* 8. Archivio azienda: documento finale con tutte le firme + certificato. */
      const arch = await misurata('archivio', async () => {
        await wait(20);
        const lista = await req('GET', '/api/app/gestione/documenti', null, tok);
        const doc = (lista.json().documenti || []).find((d) => d.doc === sha);
        if (!doc || doc.finale !== true) throw new Error('documento non in archivio o non finale');
        if (!Array.isArray(doc.parti) || doc.parti.length !== 2
          || doc.parti[0].stato !== 'firmata' || doc.parti[1].stato !== 'firmata') {
          throw new Error('timeline parti errata: ' + JSON.stringify(doc.parti).slice(0, 140));
        }
        const fin = await req('GET', '/api/app/gestione/documenti/' + sha + '/final', null, tok);
        if (fin.status !== 200 || fin.buf.slice(0, 5).toString() !== '%PDF-') throw new Error('download finale -> ' + fin.status);
        if (fin.buf.length <= rivBytes.length) throw new Error('finale senza pagina di certificato (bytes ' + fin.buf.length + ' <= ' + rivBytes.length + ')');
        /* Il CERTIFICATO deve riportare la revisione professionale: gonfia
         * i content stream del PDF e cerca il testo (pdf-lib scrive le
         * stringhe in esadecimale dentro i stream compressi). */
        const testoStream = (buf) => {
          const s = [];
          const grezzo = buf.toString('latin1');
          const rx = /stream\r?\n([\s\S]*?)endstream/g;
          let m;
          while ((m = rx.exec(grezzo))) {
            try { s.push(zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1')); } catch (_) { s.push(m[1]); }
          }
          return s.join('\n');
        };
        const esadecimale = (t) => Buffer.from(t, 'latin1').toString('hex').toUpperCase();
        const contenuto = testoStream(fin.buf);
        if (!contenuto.includes(esadecimale('Revisione professionale'))) throw new Error('il certificato NON riporta la revisione professionale');
        if (!contenuto.includes(esadecimale('Studio Legale Partner'))) throw new Error('il certificato non riporta il nome del partner avvocato');
        if (!contenuto.includes(esadecimale('pacchetto certificata'))) throw new Error('il certificato non riporta il pacchetto della revisione');
        return true;
      });

      aziende.push({ i, tag, email, firm2, modelloId });
      if (i % 10 === 0 || i === 1) console.log('  ' + i + '/' + NUM + ' aziende completate (' + (Date.now() - tInizio) + 'ms)' + (falliti.length ? ' FALLITI=' + falliti.length : ''));
    } catch (e) {
      falliti.push(tag + ': ' + e.message);
    }
  }
  await wait(400);

  /* Email: l'avvocato ha ricevuto le richieste di revisione, le aziende e i
   * controfirmatari hanno ricevuto il documento completato. */
  const emailOk = aziende.filter((a) => ricevute.includes('avvocato@partner-v6.it') && ricevute.includes(a.email) && ricevute.includes(a.firm2)).length;
  if (emailOk !== aziende.length) falliti.push('email: completate ' + emailOk + '/' + aziende.length + ' (avvocato + parti)');

  /* Piani: tutte le aziende devono risultare enterprise nel registro. */
  const listaPartner = await req('GET', '/api/app/gestione/partners', null, tokOp);
  const partners = listaPartner.json().partners || [];
  const enterpriseViste = partners.filter((p) => p.piano === 'enterprise' && /^ent\d{3}@carico-menu\.it$/.test(p.email)).length;

  if (!log.includes('TSA: timestamp RFC 3161 ottenuto')) falliti.push('tsa: nessun timestamp RFC 3161 nei certificati');
  const certificazioni = (log.match(/revisione certificata di /g) || []).length;
  if (certificazioni < aziende.length) falliti.push('revisioni certificate registrate: ' + certificazioni + '/' + aziende.length);

  const durata = Date.now() - tInizio;
  console.log('\n--- Riepilogo (' + NUM + ' aziende enterprise da menu, ' + durata + 'ms totali) ---');
  console.log('Aziende OK: ' + aziende.length + '/' + NUM
    + ' · enterprise a registro: ' + enterpriseViste + '/' + NUM
    + ' · email (avvocato + parti): ' + emailOk + '/' + aziende.length);
  console.log('Firme multi-parte: ' + latenze.firma.length + ' (2 per azienda) · revisioni certificate: ' + certificazioni);
  for (const fase of Object.keys(latenze)) console.log('  ' + fase.padEnd(14) + 'n=' + latenze[fase].length + '  ' + stat(latenze[fase]));

  if (falliti.length) {
    console.error('\nCARICO ENTERPRISE FALLITO (' + falliti.length + ' problemi):');
    for (const f of falliti.slice(0, 20)) console.error('  - ' + f);
    srv.kill(); sink.close(); tsaFinta.close();
    process.exit(1);
  }
  console.log('\nCARICO ENTERPRISE OK: ' + NUM + ' aziende, revisione certificata avvocato + firma in 2 parti ciascuna');
  srv.kill(); sink.close(); tsaFinta.close();
  process.exit(0);
})().catch((e) => {
  console.error('ERRORE: ' + e.message + '\nlog:\n' + log.slice(-2500));
  srv.kill(); sink.close(); tsaFinta.close();
  process.exit(1);
});
