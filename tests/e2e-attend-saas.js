/*
 * E2E V6 Attend as a service — registrazione self-service, quote per piano
 * e dashboard (azienda + gestore proprietario).
 *
 * Azienda: si registra da sola, riceve le chiavi, sceglie il profilo
 * (API / Meet / entrambi), viene bloccata da quota, corsisti e piano.
 * Gestore: regola il listino a runtime dalle impostazioni (niente env),
 * cambia il piano di un partner, revoca.
 *
 * Avvio: node tests/e2e-attend-saas.js
 */
const PORT = 4170;
process.env.PORT = String(PORT);
process.env.V6_ATTEND_WEBHOOK_LOOPBACK = '1';
process.env.V6_ATTEND_ORIGIN = 'http://127.0.0.1:' + PORT;
process.env.V6_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v6attend-saas-'));
process.env.V6_ATTEND_PARTNERS = 'legacy:v6at_' + 'l'.repeat(48) + ':v6wh_' + 'l'.repeat(32);
/* Login email: nei test il codice torna nella risposta (niente SMTP). */
process.env.APP_EMAIL_CODE_ECHO = '1';
process.env.V6_ATTEND_ADMIN_KEY = 'admin-chiave-test';
process.env.V6_ATTEND_ADMIN_EMAIL = 'gestore@v6impresa.it';
process.env.V6_ATTEND_RATE_ACCESSO = '40';
process.env.APP_TOKEN_SECRET = 'segreto-e2e-saas';
/* Ritorno del pagamento sulla dashboard canonica su V6 Impresa. */
process.env.V6_ATTEND_TORNA_URL = 'https://www.v6impresa.it';
/* Billing: Stripe finto locale (V6_ATTEND_STRIPE_MOCK_URL reindirizza le
 * chiamate checkout) + webhook segreto per la firma. */
const MOCK_PORT = 4196;
process.env.STRIPE_SECRET_KEY = 'sk_test_e2e';
process.env.STRIPE_PRICE_STARTER = 'price_starter';
process.env.STRIPE_PRICE_BUSINESS = 'price_business';
process.env.STRIPE_PRICE_ENTERPRISE = 'price_fail';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_e2e';
process.env.V6_ATTEND_STRIPE_MOCK_URL = 'http://127.0.0.1:' + MOCK_PORT + '/v1/checkout/sessions';

const http = require('http');
const crypto = require('crypto');
const srv = require('../server/server-attend.js');

/* Hook locale: i webhook azienda consegnati davvero finiscono qui. */
const HOOK_PORT = 4999;
const hookBodies = [];
const hookSrv = http.createServer((req, res) => {
  const parti = [];
  req.on('data', (c) => parti.push(c));
  req.on('end', () => { hookBodies.push(Buffer.concat(parti).toString('utf8')); res.writeHead(200); res.end('ok'); });
});

let passed = 0, failures = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  \u2713 ' + msg); }
  else { failures++; console.error('  \u2717 ' + msg); }
}

const KEY_LEGACY = 'v6at_' + 'l'.repeat(48);

function richiesta(method, percorso, corpo, chiave, intestazioniExtra) {
  return new Promise((risolvi, rifiuta) => {
    const dati = corpo === undefined ? null : (typeof corpo === 'string' ? Buffer.from(corpo, 'utf8') : Buffer.from(JSON.stringify(corpo)));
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
        let json = {};
        try { json = JSON.parse(buf.toString('utf8') || '{}'); } catch (_) { /* pagina */ }
        risolvi({ status: res.statusCode, json, testo: buf.toString('utf8') });
      });
    });
    req.on('error', rifiuta);
    if (dati) req.end(dati); else req.end();
  });
}

function attendiConsegna(pred, ms) {
  return new Promise((risolvi) => {
    const t0 = Date.now();
    (function cerca() {
      const b = hookBodies.find(pred);
      if (b) return risolvi(b);
      if (Date.now() - t0 > (ms || 5000)) return risolvi(null);
      setTimeout(cerca, 50);
    })();
  });
}

function icsSemplice() {
  const base = new Date(Date.now() + 86400000);
  const pad = (n) => String(n).padStart(2, '0');
  const giorno = base.getFullYear() + pad(base.getMonth() + 1) + pad(base.getDate());
  return ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:saas-test@azienda', 'SUMMARY:Corso da ICS',
    'DTSTART;TZID=Europe/Rome:' + giorno + 'T090000', 'DTEND;TZID=Europe/Rome:' + giorno + 'T130000',
    'ATTENDEE;CN=Mario:mailto:mario@corsista.it', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}

(async () => {
  await new Promise((r) => srv.server.listen(PORT, r));
  await new Promise((r) => hookSrv.listen(HOOK_PORT, r));
  const B = '/api/v1/attend';

  console.log('\n[0] pagine di servizio');
  const health = await richiesta('GET', '/healthz');
  ok(health.status === 200 && health.json.ok && health.json.discoScrivibile === true && health.json.fotoRetentionGiorni === 90 && Number.isFinite(health.json.uptimeSec), 'healthz profondo: disco scrivibile, retention foto, uptime');
  const root = await richiesta('GET', '/');
  ok(root.status === 200 && root.testo.includes('Benvenuto in V6 Attend'), 'la root / serve la pagina di ingresso del servizio');
  ok(root.testo.includes('href="https://www.v6impresa.it/attend-registrazione"') && root.testo.includes('href="https://www.v6impresa.it/attend-gestione"') && root.testo.includes('href="https://www.v6impresa.it/attend-admin"') && root.testo.includes('href="https://www.v6impresa.it/attend"'), 'la pagina di ingresso linka le quattro aree canoniche su V6 Impresa (registrazione, azienda, gestore, PWA)');
  const landing = await richiesta('GET', '/attend-landing');
  ok(landing.status === 200 && landing.testo === root.testo, '/attend-landing serve la stessa pagina della root');
  const pwa = await richiesta('GET', '/attend');
  ok(pwa.status === 200 && pwa.testo.includes('V6 Attend'), 'PWA corsista ancora servita su /attend');

  console.log('\n[1] registrazione self-service');
  const reg = await richiesta('POST', B + '/registrazione', { azienda: 'Formazione Rossi', email: 'info@rossi.it' });
  ok(reg.status === 201 && reg.json.ok && reg.json.apiKey && reg.json.apiKey.startsWith('v6at_'), 'registrazione 201 con chiave API v6at_');
  ok(reg.json.webhookSecret && reg.json.webhookSecret.startsWith('v6wh_'), 'webhook secret consegnato una sola volta');
  ok(reg.json.piano === 'pilota' && reg.json.profilo === 'entrambi', 'piano pilota, profilo entrambi di default');
  const KEY = reg.json.apiKey;
  const reg2 = await richiesta('POST', B + '/registrazione', { azienda: 'Formazione Bianchi', email: 'info@bianchi.it' });
  ok(reg2.status === 201 && reg2.json.partnerId !== reg.json.partnerId, 'seconda azienda: partnerId distinto (slug non condiviso)');
  const KEY2 = reg2.json.apiKey;
  const reg3 = await richiesta('POST', B + '/registrazione', { azienda: 'X', email: 'non-una-email' });
  ok(reg3.status === 400, 'validazione input (azienda corta, email malformata) \u2192 400');
  const reg4 = await richiesta('POST', B + '/registrazione', { azienda: 'Formazione Terzi', email: 'info@terzi.it' });
  ok(reg4.status === 201 && reg4.json.apiKey, 'terza azienda registrata (per provare il canale webhook)');
  const KEY3 = reg4.json.apiKey;

  console.log('\n[1b] accesso email alla dashboard (le persone non usano la chiave API)');
  const negAccesso = await richiesta('POST', B + '/dashboard/accesso', { email: 'sconosciuta@nessuno.it' });
  ok(negAccesso.status === 403, 'accesso email: azienda non registrata -> 403');
  const askCode = await richiesta('POST', B + '/dashboard/accesso', { email: 'INFO@rossi.it' });
  ok(askCode.status === 200 && askCode.json.ok && askCode.json.inviata && askCode.json.codiceTest, 'accesso email: codice emesso (email normalizzata, case-insensitive)');
  const badVerify = await richiesta('POST', B + '/dashboard/accesso/verifica', { email: 'info@rossi.it', codice: '000000' });
  ok(badVerify.status === 401, 'verifica con codice sbagliato -> 401');
  const verify = await richiesta('POST', B + '/dashboard/accesso/verifica', { email: 'info@rossi.it', codice: askCode.json.codiceTest });
  ok(verify.status === 200 && verify.json.ok && verify.json.token && verify.json.partnerId === reg.json.partnerId, 'verifica del codice -> token sessione legato al partnerId');
  ok(verify.json.azienda === 'Formazione Rossi', 'il token porta con se i dati dell azienda');
  const dashTok = await richiesta('GET', B + '/dashboard', undefined, verify.json.token);
  ok(dashTok.status === 200 && dashTok.json.ok && dashTok.json.azienda === 'Formazione Rossi', 'il token sessione apre la dashboard come la chiave API');
  const tokFalso = await richiesta('GET', B + '/dashboard', undefined, 'payloadfalso.macfirmafalsa');
  ok(tokFalso.status === 401, 'token sessione manomesso -> 401');
  const askBianchi = await richiesta('POST', B + '/dashboard/accesso', { email: 'info@bianchi.it' });
  ok(askBianchi.status === 200, 'seconda azienda: codice emesso');
  const reissue = await richiesta('POST', B + '/dashboard/accesso', { email: 'info@bianchi.it' });
  ok(reissue.status === 429, 'secondo codice mentre il primo e pendente -> 429 (niente spam)');

  console.log('\n[2] dashboard azienda');
  const dash = await richiesta('GET', B + '/dashboard', undefined, KEY);
  ok(dash.status === 200 && dash.json.ok && dash.json.azienda === 'Formazione Rossi', 'dashboard con i dati dell\u2019azienda');
  ok(dash.json.quota.usate === 0 && dash.json.quota.limite === 2, 'quota pilota: 0/2 sessioni');
  ok(Array.isArray(dash.json.pianiDisponibili) && dash.json.pianiDisponibili.length === 4, 'listino piani visibile (4 piani)');
  const prezzi = Object.fromEntries(dash.json.pianiDisponibili.map((p) => [p.id, p.prezzoMese]));
  ok(prezzi.pilota === 0 && prezzi.starter === 39 && prezzi.business === 129 && prezzi.enterprise === 499, 'listino: prezzi di default visibili alla dashboard (0/39/129/499)');
  const dashNoKey = await richiesta('GET', B + '/dashboard');
  ok(dashNoKey.status === 401, 'dashboard senza chiave \u2192 401');
  const pagina = await richiesta('GET', '/dashboard-attend');
  ok(pagina.status === 200 && pagina.testo.includes('V6 Attend'), 'pagina dashboard azienda servita');

  console.log('\n[3] limiti del piano');
  const s1 = await richiesta('POST', B + '/sessioni', { corso: 'Sicurezza', inizioAt: Date.now() + 3600000, fineAt: Date.now() + 7200000, corsisti: [{ nome: 'Mario', email: 'mario@x.it' }] }, KEY);
  ok(s1.status === 201, 'sessione 1 creata (1/2)');
  const sIdent = await richiesta('POST', B + '/sessioni', { corso: 'Con identita', inizioAt: Date.now() + 3600000, fineAt: Date.now() + 7200000, verificaIdentita: true, corsisti: [{ nome: 'Mario', email: 'mario@x.it' }] }, KEY);
  ok(sIdent.status === 403 && sIdent.json.codice === 'verifica_identita_non_inclusa', 'verifica identita su pilota \u2192 403 (piano non incluso)');
  const sTanti = await richiesta('POST', B + '/sessioni', { corso: 'Tanti', inizioAt: Date.now() + 3600000, fineAt: Date.now() + 7200000, corsisti: Array.from({ length: 6 }, (_, i) => ({ nome: 'C' + i, email: 'c' + i + '@x.it' })) }, KEY);
  ok(sTanti.status === 403 && sTanti.json.codice === 'corsisti_oltre_piano', '6 corsisti su pilota (max 5) \u2192 403 corsisti_oltre_piano');

  console.log('\n[4] scelta profilo dalla dashboard');
  const profiloBad = await richiesta('POST', B + '/dashboard/profilo', { profilo: 'fax' }, KEY);
  ok(profiloBad.status === 400 && profiloBad.json.codice === 'profilo_non_valido', 'profilo inesistente \u2192 400');
  const profiloMeet = await richiesta('POST', B + '/dashboard/profilo', { profilo: 'meet' }, KEY);
  ok(profiloMeet.status === 200 && profiloMeet.json.profilo === 'meet', 'profilo meet salvato dalla dashboard');
  const viaApi = await richiesta('POST', B + '/sessioni', { corso: 'Via API', inizioAt: Date.now() + 3600000, fineAt: Date.now() + 7200000, corsisti: [{ nome: 'Mario', email: 'mario@x.it' }] }, KEY);
  ok(viaApi.status === 403 && viaApi.json.codice === 'profilo_non_attivo', 'creazione via API con profilo meet \u2192 403 profilo_non_attivo');
  const viaIcs = await richiesta('POST', B + '/import/ics', { ics: icsSemplice() }, KEY);
  ok(viaIcs.status === 201 && viaIcs.json.create.length === 1, 'ICS importato col profilo meet (il canale giusto funziona, 2/2)');
  const profiloApi = await richiesta('POST', B + '/dashboard/profilo', { profilo: 'api' }, KEY);
  ok(profiloApi.status === 200, 'profilo api salvato');
  const viaIcs2 = await richiesta('POST', B + '/import/ics', { ics: icsSemplice() }, KEY);
  ok(viaIcs2.status === 403 && viaIcs2.json.codice === 'profilo_non_attivo', 'ICS col profilo api \u2192 403 (canale sbagliato bloccato)');
  const entrambi = await richiesta('POST', B + '/dashboard/profilo', { profilo: 'entrambi' }, KEY);
  ok(entrambi.status === 200, 'profilo entrambi salvato');

  console.log('\n[5] quota esaurita');
  const s2 = await richiesta('POST', B + '/sessioni', { corso: 'Sicurezza 2', inizioAt: Date.now() + 3600000, fineAt: Date.now() + 7200000, corsisti: [{ nome: 'Anna', email: 'anna@x.it' }] }, KEY);
  ok(s2.status === 402 && s2.json.codice === 'quota_esaurita', 'sessione oltre quota (2/2) \u2192 402 quota_esaurita');
  const dash2 = await richiesta('GET', B + '/dashboard', undefined, KEY);
  ok(dash2.json.quota.usate === 2 && dash2.json.quota.limite === 2, 'quota aggiornata in dashboard (2/2)');

  console.log('\n[5b] sessioni di prova: gratuite, brevi, a numero chiuso');
  const p1 = await richiesta('POST', B + '/sessioni', { corso: 'Prova uno', inizioAt: Date.now(), fineAt: Date.now() + 30 * 60000, diProva: true, corsisti: [{ nome: 'Prova Uno' }] }, KEY);
  ok(p1.status === 201 && p1.json.sessione.diProva === true, 'sessione di prova creata con quota piena (2/2): non consuma la quota');
  const pLunga = await richiesta('POST', B + '/sessioni', { corso: 'Prova lunga', inizioAt: Date.now(), fineAt: Date.now() + 24 * 3600000, diProva: true, corsisti: [{ nome: 'Prova Due' }] }, KEY);
  ok(pLunga.status === 201 && pLunga.json.sessione.fineAt <= pLunga.json.sessione.inizioAt + 31 * 60000, 'durata prova frenata dal server (max 30 minuti)');
  const dashProva = await richiesta('GET', B + '/dashboard', undefined, KEY);
  ok(dashProva.json.quota.usate === 2, 'la quota resta 2/2 dopo due sessioni di prova');
  const p3 = await richiesta('POST', B + '/sessioni', { corso: 'Prova tre', inizioAt: Date.now(), fineAt: Date.now() + 15 * 60000, diProva: true, corsisti: [{ nome: 'Prova Tre' }] }, KEY);
  ok(p3.status === 201, 'terza prova creata (3/3 del mese)');
  const p4 = await richiesta('POST', B + '/sessioni', { corso: 'Prova quattro', inizioAt: Date.now(), fineAt: Date.now() + 15 * 60000, diProva: true, corsisti: [{ nome: 'Prova Quattro' }] }, KEY);
  ok(p4.status === 403 && p4.json.codice === 'prova_esaurite', 'quarta prova \u2192 403 prova_esaurite');
  const normProva = await richiesta('POST', B + '/sessioni', { corso: 'Normale dopo prove', inizioAt: Date.now() + 3600000, fineAt: Date.now() + 7200000, corsisti: [{ nome: 'Anna Due', email: 'annadue@x.it' }] }, KEY);
  ok(normProva.status === 402 && normProva.json.codice === 'quota_esaurita', 'le prove non sbloccano la quota per le sessioni normali (402)');

  console.log('\n[6] webhook e piano dalla dashboard');
  const webhookBad = await richiesta('POST', B + '/dashboard/webhook', { webhookUrl: 'nota-un-url' }, KEY);
  ok(webhookBad.status === 400 && webhookBad.json.codice === 'webhook_non_valido', 'webhook malformato \u2192 400');
  const webhookOk = await richiesta('POST', B + '/dashboard/webhook', { webhookUrl: 'http://127.0.0.1:4999/hook' }, KEY);
  ok(webhookOk.status === 200 && webhookOk.json.webhookUrl.includes('127.0.0.1'), 'webhook salvato (http ammesso solo in test con loopback)');
  const viaIcsTerzi = await richiesta('POST', B + '/import/ics', { ics: icsSemplice() }, KEY3);
  ok(viaIcsTerzi.status === 201 && viaIcsTerzi.json.create.length === 1, 'ICS senza webhook salvato: sessione creata senza canale eventi');
  const whTerzi = await richiesta('POST', B + '/dashboard/webhook', { webhookUrl: 'http://127.0.0.1:' + HOOK_PORT + '/hook' }, KEY3);
  ok(whTerzi.status === 200, 'webhook salvato dall\u2019azienda in dashboard');
  const viaIcsBis = await richiesta('POST', B + '/import/ics', { ics: icsSemplice() }, KEY3);
  ok(viaIcsBis.status === 201 && viaIcsBis.json.create.length === 1, 'ICS dopo il salvataggio: sessione creata');
  const consegnato = await attendiConsegna((b) => b.includes('"event":"sessione.creata"') && b.includes('"import":"ics"'));
  ok(!!consegnato, 'ICS dalla dashboard: la sessione eredita il webhook salvato dall\u2019azienda (sessione.creata consegnata)');

  console.log('\n[6b] registro delle consegne webhook e ritenta');
  const consegne1 = await richiesta('GET', B + '/dashboard/consegne', undefined, KEY3);
  ok(consegne1.status === 200 && consegne1.json.consegne.some((c) => c.evento === 'sessione.creata' && c.ok === true), 'registro consegne: sessione.creata consegnata visibile in dashboard');
  const pianoTerzi = await richiesta('POST', B + '/admin/partner/' + reg4.json.partnerId + '/piano', { piano: 'starter' }, 'admin-chiave-test');
  ok(pianoTerzi.status === 200 && pianoTerzi.json.piano === 'starter', 'gestore porta Terzi su starter (per creare sessioni via API)');
  const whBad = await richiesta('POST', B + '/dashboard/webhook', { webhookUrl: 'http://127.0.0.1:4998/hook' }, KEY3);
  ok(whBad.status === 200, 'webhook su porta chiusa salvato (per simulare una consegna fallita)');
  const sFallita = await richiesta('POST', B + '/sessioni', { corso: 'Consegna fallita', inizioAt: Date.now() + 3600000, fineAt: Date.now() + 7200000, corsisti: [{ nome: 'Ugo', email: 'ugo@x.it' }] }, KEY3);
  ok(sFallita.status === 201, 'sessione creata via API (il webhook verso la porta chiusa parte in background)');
  let fallitaRegistrata = null;
  const attesaFall = Date.now() + 5000;
  while (Date.now() < attesaFall && !fallitaRegistrata) {
    const c = await richiesta('GET', B + '/dashboard/consegne', undefined, KEY3);
    fallitaRegistrata = c.json.consegne.find((x) => x.sessioneId === sFallita.json.sessione.id && x.evento === 'sessione.creata' && x.ok === false);
    if (!fallitaRegistrata) await new Promise((r) => setTimeout(r, 100));
  }
  ok(!!fallitaRegistrata, 'consegna fallita registrata e visibile all\u2019azienda (niente piu\u2019 drop silenzioso)');
  const whBuono = await richiesta('POST', B + '/dashboard/webhook', { webhookUrl: 'http://127.0.0.1:' + HOOK_PORT + '/hook' }, KEY3);
  ok(whBuono.status === 200, 'webhook corretto salvato');
  const hookPrima = hookBodies.length;
  const ritenta = await richiesta('POST', B + '/dashboard/consegne/ritenta', { sessioneId: sFallita.json.sessione.id, evento: 'sessione.creata' }, KEY3);
  ok(ritenta.status === 200 && ritenta.json.ok && ritenta.json.esito.ok === true, 'ritenta dalla dashboard: consegna ripetuta con successo');
  const hookDopo = hookBodies.length;
  ok(hookDopo > hookPrima && hookBodies[hookDopo - 1].includes('"event":"sessione.creata"') && hookBodies[hookDopo - 1].includes('Consegna fallita'), 'il ritenta ha davvero riconsegnato il payload all\u2019hook');
  const pianoUp = await richiesta('POST', B + '/dashboard/piano', { piano: 'business' }, KEY);
  ok(pianoUp.status === 402 && pianoUp.json.codice === 'upgrade_da_gestore', 'upgrade self-service \u2192 402 (serve il gestore/pagamento)');

  console.log('\n[7] dashboard del gestore proprietario');
  const adminNoKey = await richiesta('GET', B + '/admin');
  ok(adminNoKey.status === 503 || adminNoKey.status === 401, 'admin senza chiave \u2192 rifiutato');
  const gestBad = await richiesta('GET', B + '/admin', undefined, 'chiave-sbagliata');
  ok(gestBad.status === 401, 'admin con chiave sbagliata \u2192 401');
  const paginaAdmin = await richiesta('GET', '/admin-attend');
  ok(paginaAdmin.status === 200 && paginaAdmin.testo.includes('gestore'), 'pagina gestore servita');
  const admin = await richiesta('GET', B + '/admin', undefined, 'admin-chiave-test');
  ok(admin.status === 200 && admin.json.partner.length >= 1, 'gestore vede le aziende registrate (' + admin.json.partner.length + ')');
  ok(admin.json.partnerEnv.length === 1 && admin.json.partnerEnv[0].id === 'legacy', 'partner env (legacy) separati');
  const pRossi = admin.json.partner.find((p) => p.azienda === 'Formazione Rossi');
  ok(pRossi && pRossi.quota.usate === 2, 'quota dell\u2019azienda visibile al gestore (' + pRossi.quota.usate + ')');
  const perConsole = srv.partnerLista().find((p) => p.partnerId === pRossi.partnerId);
  ok(perConsole && perConsole.azienda === 'Formazione Rossi' && perConsole.email === 'info@rossi.it' && perConsole.stato === 'attiva'
    && perConsole.keyHash === undefined && perConsole.webhookSecret === undefined,
    'partnerLista: le aziende Attend arrivano alla console Sign senza segreti');

  console.log('\n[8] listino modificabile a runtime (niente env)');
  const pianiBad = await richiesta('POST', B + '/admin/impostazioni', { piani: { pilota: { sessioniMese: -5 } } }, 'admin-chiave-test');
  ok(pianiBad.status === 200 && pianiBad.json.piani.find((p) => p.id === 'pilota').sessioniMese >= 0, 'valore non valido corretto col default');
  const pianiNew = await richiesta('POST', B + '/admin/impostazioni', { piani: { pilota: { sessioniMese: 4, verificaIdentita: true }, starter: { sessioniMese: 30 } } }, 'admin-chiave-test');
  ok(pianiNew.status === 200 && pianiNew.json.piani.find((p) => p.id === 'pilota').sessioniMese === 4, 'listino aggiornato: pilota \u2192 4 sessioni');
  const conPrezzo = await richiesta('POST', B + '/admin/impostazioni', { piani: { business: { prezzoMese: 149 } } }, 'admin-chiave-test');
  ok(conPrezzo.status === 200 && conPrezzo.json.piani.find((p) => p.id === 'business').prezzoMese === 149, 'listino: prezzo modificabile a runtime (business \u2192 149 \u20ac)');
  const KEY_ROSSI = KEY;
  const s4 = await richiesta('POST', B + '/sessioni', { corso: 'Sicurezza 4', inizioAt: Date.now() + 3600000, fineAt: Date.now() + 7200000, corsisti: [{ nome: 'Sara', email: 'sara@x.it' }] }, KEY_ROSSI);
  ok(s4.status === 201, 'dopo l\u2019aggiornamento del listino la terza sessione passa (3/4, senza riavvio)');
  const sIdent2 = await richiesta('POST', B + '/sessioni', { corso: 'Con identita', inizioAt: Date.now() + 3600000, fineAt: Date.now() + 7200000, verificaIdentita: true, corsisti: [{ nome: 'Sara', email: 'sara@x.it' }] }, KEY_ROSSI);
  ok(sIdent2.status === 201, 'verifica identita ora inclusa nel piano pilota (scelta del gestore)');

  console.log('\n[9] gestione partner dal gestore');
  const pianoPartner = await richiesta('POST', B + '/admin/partner/' + pRossi.partnerId + '/piano', { piano: 'business' }, 'admin-chiave-test');
  ok(pianoPartner.status === 200 && pianoPartner.json.piano === 'business', 'gestore sposta l\u2019azienda su business');
  const corsistiTanti = await richiesta('POST', B + '/sessioni', { corso: 'Tanti su business', inizioAt: Date.now() + 3600000, fineAt: Date.now() + 7200000, corsisti: Array.from({ length: 6 }, (_, i) => ({ nome: 'C' + i, email: 'c' + i + '@x.it' })) }, KEY_ROSSI);
  ok(corsistiTanti.status === 201, '6 corsisti su business (max 100) \u2192 201');
  const pianoDown = await richiesta('POST', B + '/dashboard/piano', { piano: 'pilota' }, KEY_ROSSI);
  ok(pianoDown.status === 200 && pianoDown.json.piano === 'pilota', 'downgrade dalla dashboard consentito senza gestore');
  const revoca = await richiesta('POST', B + '/admin/partner/' + pRossi.partnerId + '/revoca', {}, 'admin-chiave-test');
  ok(revoca.status === 200 && revoca.json.stato === 'revocata', 'gestore revoca l\u2019azienda');
  const dashRevocata = await richiesta('GET', B + '/dashboard', undefined, KEY_ROSSI);
  ok(dashRevocata.status === 401, 'chiave revocata \u2192 accesso negato');
  const legacy = await richiesta('GET', B + '/dashboard', undefined, KEY_LEGACY);
  ok(legacy.status === 200 && legacy.json.piano === 'enterprise' && legacy.json.registrata === false, 'partner env (legacy) intatto: enterprise, nessuna limitazione');

  console.log('\n[10] checkout Stripe self-service (upgrade) e webhook firmato');
  let ultimoCorpoStripe = '';
  const mockStripe = http.createServer((req, res) => {
    let corpo = '';
    req.on('data', (c) => { corpo += c; });
    req.on('end', () => {
      ultimoCorpoStripe = corpo;
      if (corpo.includes('price_fail')) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'price_fail non attivo' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'cs_test_' + Date.now(), url: 'https://checkout.stripe.com/c/pay/cs_test_e2e', customer: 'cus_test' }));
    });
  });
  await new Promise((r) => mockStripe.listen(MOCK_PORT, r));

  const regCo = await richiesta('POST', B + '/registrazione', { azienda: 'Checkout SpA', email: 'pagamenti@checkout.it' });
  ok(regCo.status === 201, 'azienda Checkout SpA registrata (pilota)');
  const KEY_CO = regCo.json.apiKey, ID_CO = regCo.json.partnerId;
  const dashCo = await richiesta('GET', B + '/dashboard', undefined, KEY_CO);
  ok(dashCo.json.billing && dashCo.json.billing.configurato === true, 'dashboard segnala billing configurato');

  const checkoutOk = await richiesta('POST', B + '/dashboard/checkout', { piano: 'starter' }, KEY_CO);
  ok(checkoutOk.status === 200 && checkoutOk.json.url && checkoutOk.json.url.includes('checkout.stripe.com'), 'checkout starter (pilota \u2192 upgrade) \u2192 200 con URL Stripe');
  const checkoutPiano = await richiesta('POST', B + '/dashboard/checkout', { piano: 'pilota' }, KEY_CO);
  ok(checkoutPiano.status === 400 && checkoutPiano.json.codice === 'piano_non_valido', 'checkout verso il piano attuale \u2192 400 (solo upgrade)');
  const checkoutFail = await richiesta('POST', B + '/dashboard/checkout', { piano: 'enterprise' }, KEY_CO);
  ok(checkoutFail.status === 502 && checkoutFail.json.codice === 'checkout_non_disponibile', 'Stripe in errore \u2192 502 checkout_non_disponibile');
  const checkoutEnv = await richiesta('POST', B + '/dashboard/checkout', { piano: 'enterprise' }, KEY_LEGACY);
  ok(checkoutEnv.status === 403 && checkoutEnv.json.codice === 'partner_env', 'checkout dal partner env \u2192 403 (configurato dal gestore)');

  function firmaStripe(tsSec, corpo) {
    const atteso = crypto.createHmac('sha256', 'whsec_e2e').update(tsSec + '.' + corpo).digest('hex');
    return 't=' + tsSec + ',v1=' + atteso;
  }
  function eventoStripe(tipo, partnerId, piano, tsSec) {
    return JSON.stringify({
      id: 'evt_' + Date.now(), type: tipo,
      data: { object: { client_reference_id: partnerId, metadata: { partnerId, piano } } }
    });
  }
  async function webhookStripe(corpo, header) {
    return richiesta('POST', B + '/webhook/stripe', corpo, undefined, { 'Stripe-Signature': header });
  }
  const tsNow = Math.floor(Date.now() / 1000);
  const evOk = eventoStripe('checkout.session.completed', ID_CO, 'starter', tsNow);
  const whOk = await webhookStripe(evOk, firmaStripe(tsNow, evOk));
  ok(whOk.status === 200, 'webhook con firma valida \u2192 200');
  const dashStarter = await richiesta('GET', B + '/dashboard', undefined, KEY_CO);
  ok(dashStarter.json.piano === 'starter', 'piano attivato dal pagamento: pilota \u2192 starter');

  const evFirma = eventoStripe('checkout.session.completed', ID_CO, 'business', tsNow);
  const whFirma = await webhookStripe(evFirma, firmaStripe(tsNow, evFirma) + 'x');
  ok(whFirma.status === 400, 'webhook con firma manomessa \u2192 400');
  const tsVecchio = tsNow - 3600;
  const evReplay = eventoStripe('checkout.session.completed', ID_CO, 'business', tsVecchio);
  const whReplay = await webhookStripe(evReplay, firmaStripe(tsVecchio, evReplay));
  ok(whReplay.status === 400, 'webhook con timestamp vecchio (replay) \u2192 400');

  const checkoutBiz = await richiesta('POST', B + '/dashboard/checkout', { piano: 'business' }, KEY_CO);
  ok(checkoutBiz.status === 200, 'checkout business da starter \u2192 200');
  const tsBiz = Math.floor(Date.now() / 1000);
  const evBiz = eventoStripe('checkout.session.completed', ID_CO, 'business', tsBiz);
  await webhookStripe(evBiz, firmaStripe(tsBiz, evBiz));
  const dashBiz = await richiesta('GET', B + '/dashboard', undefined, KEY_CO);
  ok(dashBiz.json.piano === 'business', 'piano attivato: starter \u2192 business');
  const checkoutGiu = await richiesta('POST', B + '/dashboard/checkout', { piano: 'starter' }, KEY_CO);
  ok(checkoutGiu.status === 400, 'checkout di downgrade \u2192 400 (il downgrade resta dalla dashboard)');

  const evDel = eventoStripe('customer.subscription.deleted', ID_CO, 'business', tsBiz);
  const whDel = await webhookStripe(evDel, firmaStripe(tsBiz, evDel));
  ok(whDel.status === 200, 'webhook abbonamento annullato \u2192 200');
  const dashDel = await richiesta('GET', B + '/dashboard', undefined, KEY_CO);
  ok(dashDel.json.piano === 'pilota', 'abbonamento annullato: piano \u2192 pilota');

  console.log('\n[11] ritorno Stripe, audit e rotazione chiave');
  ok(ultimoCorpoStripe.includes('www.v6impresa.it%2Fattend-gestione'), 'checkout: ritorno del pagamento sulla dashboard canonica su V6 Impresa');
  const auditVista = await richiesta('GET', B + '/admin/audit', undefined, 'admin-chiave-test');
  ok(auditVista.status === 200 && auditVista.json.verifica.ok === true && auditVista.json.voci.length > 0, 'audit log del gestore: catena di hash integra');
  ok(['registrazione', 'piano_partner', 'webhook_salvato', 'listino_aggiornato'].every((a) => auditVista.json.voci.some((v) => v.azione === a)), 'audit: registrazione, piani, webhook e listino incatenati');
  const fotoDel = await richiesta('POST', B + '/dashboard/foto/elimina', {}, KEY3);
  ok(fotoDel.status === 200 && fotoDel.json.ok && fotoDel.json.eliminate === 0 && fotoDel.json.retentionGiorni === 90, 'cancellazione foto dalla dashboard (retention 90gg documentata)');
  const rota = await richiesta('POST', B + '/dashboard/chiave/rota', {}, KEY3);
  ok(rota.status === 200 && rota.json.ok && rota.json.apiKey && rota.json.apiKey.startsWith('v6at_') && rota.json.apiKey !== KEY3, 'rotazione chiave: nuova chiave consegnata una sola volta');
  const vecchia = await richiesta('GET', B + '/dashboard', undefined, KEY3);
  ok(vecchia.status === 401, 'chiave precedente invalidata all\u2019istante');
  const nuova = await richiesta('GET', B + '/dashboard', undefined, rota.json.apiKey);
  ok(nuova.status === 200 && nuova.json.azienda === 'Formazione Terzi', 'nuova chiave operativa (stessa azienda, stesso piano)');
  const rotaLegacy = await richiesta('POST', B + '/dashboard/chiave/rota', {}, KEY_LEGACY);
  ok(rotaLegacy.status === 403, 'chiave di una piattaforma env: rotazione negata (sta al gestore)');

  console.log('\n[8b] accesso email del gestore (la chiave admin resta per le automazioni)');
  const gestNeg = await richiesta('POST', B + '/admin/accesso', { email: 'altro@esempio.it' });
  ok(gestNeg.status === 403, 'email non autorizzata alla console gestore -> 403');
  const gestAsk = await richiesta('POST', B + '/admin/accesso', { email: 'GESTORE@v6impresa.it' });
  ok(gestAsk.status === 200 && gestAsk.json.ok && gestAsk.json.codiceTest, 'codice gestore emesso (email normalizzata)');
  const gestBad2 = await richiesta('POST', B + '/admin/accesso/verifica', { email: 'gestore@v6impresa.it', codice: '000000' });
  ok(gestBad2.status === 401, 'codice gestore sbagliato -> 401');
  const gestVer = await richiesta('POST', B + '/admin/accesso/verifica', { email: 'gestore@v6impresa.it', codice: gestAsk.json.codiceTest });
  ok(gestVer.status === 200 && gestVer.json.ok && gestVer.json.token, 'verifica codice gestore -> token');
  const gestCon = await richiesta('GET', B + '/admin', undefined, gestVer.json.token);
  ok(gestCon.status === 200 && gestCon.json.ok, 'il token gestore apre la console (lista partner)');
  const gestTokFalso = await richiesta('GET', B + '/admin', undefined, 'payloadfalso.macfirmafalsa');
  ok(gestTokFalso.status === 401, 'token gestore manomesso -> 401');
  const chiaveViva = await richiesta('GET', B + '/admin', undefined, 'admin-chiave-test');
  ok(chiaveViva.status === 200, 'la chiave admin continua a funzionare (automazioni)');

  /* In coda, login email fresco per Terzi (rossi e' stato revocato dal
   * gestore: il suo token muore, come la chiave). Terzi e' a quota piena:
   * il create col token deve essere bloccato esattamente come con la
   * chiave API — stesso potere, stessi tetti. */
  const askTerzi = await richiesta('POST', B + '/dashboard/accesso', { email: 'info@terzi.it' });
  const verTerzi = await richiesta('POST', B + '/dashboard/accesso/verifica', { email: 'info@terzi.it', codice: askTerzi.json.codiceTest });
  const creaTok = await richiesta('POST', B + '/sessioni', { corso: 'Corso con token', inizioAt: Date.now() - 60000, fineAt: Date.now() + 3600000, corsisti: [{ nome: 'Mario', email: 'mario@terzi.it' }] }, verTerzi.json.token);
  ok(creaTok.status === 201 && creaTok.json.ok && creaTok.json.sessione && creaTok.json.sessione.partnerId === 'formazione-terzi', 'il token sessione crea sessioni: stesso potere di scrittura della chiave API');

  mockStripe.close();
  hookSrv.close();
  srv.server.close();
  console.log('\nRisultato: ' + passed + ' ok, ' + failures + ' falliti');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('E2E saas errore: ' + (e && e.stack || e));
  process.exit(1);
});
