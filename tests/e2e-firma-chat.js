/*
 * E2E firma da V6 Chat: server reale (spawn) + homeserver Matrix finto (TLS).
 * Copre l'intera catena che i test unit mockano: registrazione azienda V6
 * Sign, login, tab Agenti (verifica email + abilitazione), gate di firma
 * (stato + azienda-verifica), firma di un allegato PDF con quota del piano,
 * i rifiuti (senza azienda, non abilitato, fuori dalla chat, non PDF,
 * quota esaurita) e gli annunci del bot.
 *
 * Avvio: node tests/e2e-firma-chat.js (dopo i test unit, anche in CI).
 * Il homeserver finto e' HTTPS con certificato autosigned generato al volo:
 * il server child parte con NODE_TLS_REJECT_UNAUTHORIZED=0 SOLO per i test.
 */
process.env.PORT = '4120';
process.env.APP_TOKEN_SECRET = 'segreto-e2e-chat';
process.env.APP_ACCESS_CODE = 'codice-test';
process.env.APP_LOGIN_EMAIL = 'denis@e2e.it';
process.env.APP_EMAIL_CODE_ECHO = '1';
/* EMAIL_READY richiede la config SMTP: con l'echo test l'invio non parte
 * mai, ma il varo di presenza serve per aprire la verifica email agente. */
process.env.SMTP_HOST = 'smtp-e2e-finto';
process.env.SMTP_USER = 'e2e';
process.env.SMTP_PASS = 'e2e';
process.env.V6_VIES_OFF = '1';
/* Homeserver finto: vedi sotto. */
const HS_PORT = 4180;
process.env.V6CHAT_HOMESERVER = 'https://127.0.0.1:' + HS_PORT;
process.env.V6CHAT_BOT_TOKEN = 'bot-token-e2e';
/* Persistenza isolata in tmpdir: si riparte puliti per run deterministici. */
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.V6_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-firma-chat-'));

const { spawn, execFileSync } = require('child_process');
const https = require('https');
const tls = require('tls');

const HS = '127.0.0.1:' + HS_PORT;
const BOT = '@v6bot:faketest';
const PAOLO = '@paolo:faketest';
const ANNA = '@anna:faketest';
const CARLO = '@carlo:faketest';
const AZIENDA = 'Rossi E2E S.r.l.';
const PDF_FAKE = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
const NON_PDF = Buffer.from('questo non e un pdf');

/* Certificato autosigned generato al volo (openssl e' ovunque). */
const dirCert = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-firma-chat-cert-'));
const keyPem = path.join(dirCert, 'key.pem');
const certPem = path.join(dirCert, 'cert.pem');
execFileSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
  '-keyout', keyPem, '-out', certPem, '-subj', '/CN=127.0.0.1'
]);

/* Token Matrix -> utente (whoami), stanze di ciascun utente (joined_rooms). */
const utenti = {};
utenti[process.env.V6CHAT_BOT_TOKEN] = BOT;
utenti['paolo-token-e2e'] = PAOLO;
utenti['anna-token-e2e'] = ANNA;
utenti['carlo-token-e2e'] = CARLO;
const stanzeDi = {};
stanzeDi[PAOLO] = ['!room1:faketest', '!registro:faketest'];
stanzeDi[ANNA] = ['!room2:faketest', '!registro:faketest'];
stanzeDi[CARLO] = ['!room3:faketest', '!registro:faketest'];

/* Registro: un solo evento del bot con la mappa utenti (con azienda). */
const statoRegistro = [
  { type: 'm.room.member', state_key: BOT, content: { membership: 'join' } },
  {
    type: 'it.v6.chat.ruolo',
    state_key: BOT,
    content: {
      utenti: {
        [PAOLO]: { ruolo: 'agente', reparto: '', azienda: AZIENDA, da: BOT },
        [ANNA]: { ruolo: 'agente', reparto: '', azienda: AZIENDA, da: BOT },
        [CARLO]: { ruolo: 'agente', reparto: '', azienda: '', da: BOT }
      }
    }
  }
];

const messaggiBot = [];

/* Homeserver finto: solo i percorsi che il server usa davvero. */
const hs = https.createServer(
  { key: fs.readFileSync(keyPem), cert: fs.readFileSync(certPem) },
  (req, res) => {
    const parti = [];
    req.on('data', (c) => parti.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'https://127.0.0.1');
      const auth = String((req.headers.authorization || '').replace(/^Bearer /, ''));
      const json = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      /* whoami: il token dice chi si e'. */
      if (url.pathname === '/_matrix/client/v3/account/whoami') {
        const utente = utenti[auth];
        if (!utente) return json(401, { errcode: 'M_UNKNOWN_TOKEN', error: 'token' });
        return json(200, { user_id: utente, device_id: 'DEV' });
      }
      /* Directory: ogni alias risolve a una stanza stabile per alias. */
      if (url.pathname.startsWith('/_matrix/client/v3/directory/room/') && req.method === 'GET') {
        const alias = decodeURIComponent(url.pathname.split('/').pop());
        const id = alias === '#v6chat-registro:' + HS ? '!registro:faketest' : '!avvisi-' + Buffer.from(alias).toString('hex').slice(0, 12) + ':faketest';
        return json(200, { room_id: id });
      }
      /* Stato del registro. */
      if (url.pathname === '/_matrix/client/v3/rooms/!registro%3Afaketest/state' && req.method === 'GET') {
        return json(200, statoRegistro);
      }
      /* joined_rooms di chi chiede (verificaPartecipante). */
      if (url.pathname === '/_matrix/client/v3/joined_rooms' && req.method === 'GET') {
        const utente = utenti[auth];
        if (!utente) return json(401, { errcode: 'M_UNKNOWN_TOKEN' });
        return json(200, { joined_rooms: stanzeDi[utente] || [] });
      }
      /* Media (scaricaMedia): doc1 = PDF, bad = non-PDF. */
      const media = /^\/_matrix\/client\/(v1|v3)\/media\/download\/([^/]+)\/([^/?]+)/.exec(url.pathname);
      if (media && req.method === 'GET') {
        if (!auth || !utenti[auth]) return json(401, { errcode: 'M_UNKNOWN_TOKEN' });
        const corpo = media[3] === 'bad' ? NON_PDF : PDF_FAKE;
        res.writeHead(200, { 'Content-Type': media[3] === 'bad' ? 'text/plain' : 'application/pdf' });
        return res.end(corpo);
      }
      /* Invio messaggi del bot: li teniamo da parte per le asserzioni. */
      const send = /^\/_matrix\/client\/v3\/rooms\/([^/]+)\/send\/m\.room\.message\/[^/]+$/.exec(url.pathname);
      if (send && req.method === 'PUT') {
        try {
          messaggiBot.push({ roomId: decodeURIComponent(send[1]), body: JSON.parse(Buffer.concat(parti).toString('utf8') || '{}').body || '' });
        } catch (_) { messaggiBot.push({ roomId: send[1], body: '' }); }
        return json(200, { event_id: '$' + messaggiBot.length });
      }
      /* Gestione stanze del bot (avvisi): member, invite, join, create. */
      if (url.pathname.endsWith('/joined_members') && req.method === 'GET') return json(200, { joined: {} });
      if (url.pathname.endsWith('/invite') && req.method === 'POST') return json(200, {});
      if (url.pathname.startsWith('/_synapse/admin/v1/join/') && req.method === 'POST') return json(200, { room_id: 'x' });
      if (url.pathname === '/_matrix/client/v3/createRoom' && req.method === 'POST') return json(200, { room_id: '!creata-' + Date.now() + ':faketest' });
      return json(404, { errcode: 'M_UNRECOGNIZED', error: url.pathname });
    });
  }
);

/* Server vero: rifiuto TLS disattivato SOLO qui, per il homeserver finto. */
const ambiente = Object.assign({}, process.env, { NODE_TLS_REJECT_UNAUTHORIZED: '0' });
const srv = spawn(process.execPath, ['server/server.js'], { cwd: process.cwd(), env: ambiente, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });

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

function req(method, percorso, corpo, token) {
  return new Promise((resolve, reject) => {
    const dati = corpo === undefined ? null : Buffer.from(JSON.stringify(corpo));
    const r = require('http').request({
      host: '127.0.0.1', port: 4120, path: percorso, method,
      headers: Object.assign(
        dati ? { 'Content-Type': 'application/json' } : {},
        token ? { Authorization: 'Bearer ' + token } : {}
      )
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        json: () => { try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { return {}; } }
      }));
    });
    r.on('error', reject);
    if (dati) r.write(dati);
    r.end();
  });
}

hs.listen(HS_PORT, '127.0.0.1', () => console.log('homeserver finto su ' + HS_PORT));

(async () => {
  await new Promise((r) => setTimeout(r, 1500));

  /* [A] Server su */
  const health = await req('GET', '/api/health');
  assert(health.status === 200 && health.json().ok, 'server su e health ok');

  /* [B] Azienda: registrazione self-service e login */
  const reg = await req('POST', '/api/saas/v1/registrazione', { azienda: AZIENDA, email: 'titolo@rossi-e2e.it' });
  assert(reg.status === 200 && reg.json().ok && reg.json().partnerId && reg.json().piano === 'gratuita',
    'registrazione azienda -> partnerId, piano gratuita (quota 2/settimana)');
  const cod = await req('POST', '/api/app/login/email', { email: 'titolo@rossi-e2e.it' }, null);
  assert(cod.status === 200 && /^\d{6}$/.test(cod.json().code || ''), 'login azienda: codice emesso (echo test)');
  const login = await req('POST', '/api/app/login', { method: 'email', email: 'titolo@rossi-e2e.it', code: cod.json().code });
  assert(login.status === 200 && login.json().token, 'login azienda -> token');

  /* [C] Tab Agenti: gli agenti arrivano dal registro chat (homeserver finto) */
  const lista = await req('GET', '/api/app/gestione/agenti', undefined, login.json().token);
  if (process.env.V6_E2E_DEBUG === '1') console.log('LISTA:', JSON.stringify(lista.json()).slice(0, 800));
  assert(lista.status === 200 && lista.json().ok && !lista.json().senzaRegistrazione,
    'tab agenti: registrazione attiva trovata');
  const mxidPaolo = lista.json().agenti.find((a) => a.mxid === PAOLO);
  const mxidAnna = lista.json().agenti.find((a) => a.mxid === ANNA);
  assert(!!mxidPaolo && mxidPaolo.azienda.toLowerCase() === AZIENDA.toLowerCase(), 'tab agenti: Paolo della azienda registrata');
  assert(!!mxidAnna && !lista.json().agenti.some((a) => a.mxid === CARLO),
    'tab agenti: Anna c\u2019\u00e8, Carlo senza azienda no');

  /* [D] Verifica email + abilitazione di Paolo */
  const ver = await req('POST', '/api/app/gestione/agenti/verifica', { mxid: PAOLO, email: 'paolo@rossi-e2e.it' }, login.json().token);
  assert(ver.status === 200 && /^\d{6}$/.test(ver.json().code || ''), 'verifica email agente: codice emesso (echo)');
  const conf = await req('POST', '/api/app/gestione/agenti/verifica/conferma', { mxid: PAOLO, codice: ver.json().code }, login.json().token);
  assert(conf.status === 200 && conf.json().ok && conf.json().agente.emailVerificata === true, 'conferma codice -> email verificata');
  const abil = await req('POST', '/api/app/gestione/agenti', { mxid: PAOLO, abilitato: true }, login.json().token);
  assert(abil.status === 200 && abil.json().ok && abil.json().agente.abilitato === true, 'abilitazione agente -> potere di firma attivo');
  const abilAnna = await req('POST', '/api/app/gestione/agenti', { mxid: ANNA, abilitato: true }, login.json().token);
  assert(abilAnna.status === 400, 'abilitazione senza email verificata -> 400');

  /* [E] Stato firma: gate completo per i tre casi */
  const statoPaolo = await req('POST', '/api/chat/firma/stato', { token: 'paolo-token-e2e' });
  assert(statoPaolo.status === 200 && statoPaolo.json().ok && statoPaolo.json().abilitato === true
    && statoPaolo.json().azienda === AZIENDA && statoPaolo.json().piano === 'gratuita'
    && statoPaolo.json().quota && statoPaolo.json().quota.usate === 0 && statoPaolo.json().quota.limite === 2,
    'stato firma Paolo: abilitato, azienda giusta, quota gratuita 0/2');
  const statoCarlo = await req('POST', '/api/chat/firma/stato', { token: 'carlo-token-e2e' });
  assert(statoCarlo.status === 200 && statoCarlo.json().abilitato === false && statoCarlo.json().motivo === 'senza_azienda',
    'stato firma Carlo senza azienda -> senza_azienda (200, e\u2019 uno stato)');
  const statoAnna = await req('POST', '/api/chat/firma/stato', { token: 'anna-token-e2e' });
  assert(statoAnna.status === 200 && statoAnna.json().abilitato === false && statoAnna.json().motivo === 'non_abilitato',
    'stato firma Anna senza grant -> non_abilitato');
  const statoFalso = await req('POST', '/api/chat/firma/stato', { token: 'token-inesistente' });
  assert(statoFalso.status === 401, 'stato firma con token Matrix falso -> 401');

  /* [F] Verifica della grafia dell'azienda */
  const grafiaOk = await req('POST', '/api/chat/firma/azienda-verifica', { token: 'paolo-token-e2e', azienda: '  rossi e2e s.r.l. ' });
  assert(grafiaOk.status === 200 && grafiaOk.json().ok && grafiaOk.json().match === true && grafiaOk.json().azienda === AZIENDA,
    'azienda-verifica: grafia normalizzata -> match col nome canonico');
  const grafiaNo = await req('POST', '/api/chat/firma/azienda-verifica', { token: 'paolo-token-e2e', azienda: 'Altra Grafia Srl' });
  assert(grafiaNo.status === 200 && grafiaNo.json().match === false, 'azienda-verifica: grafia sconosciuta -> nessun match');

  /* [G] Firma di un allegato PDF: catena completa */
  const f1 = await req('POST', '/api/chat/documenti/firma', { token: 'paolo-token-e2e', roomId: '!room1:faketest', url: 'mxc://faketest/doc1', nome: 'contratto.pdf' });
  assert(f1.status === 200 && f1.json().ok && typeof f1.json().link === 'string' && f1.json().link.includes(encodeURIComponent('')),
    'firma allegato 1: invito aperto con link');
  const annuncio = messaggiBot.find((m) => m.roomId === '!room1:faketest' && String(m.body).includes('contratto.pdf'));
  assert(!!annuncio, 'firma allegato 1: il bot annuncia il link nella chat');

  /* [H] Rifiuti prima di esaurire la quota: fuori dalla chat, non
   * abilitato, senza azienda, non PDF, URL non mxc */
  const fuori = await req('POST', '/api/chat/documenti/firma', { token: 'paolo-token-e2e', roomId: '!stanza-di-altri:faketest', url: 'mxc://faketest/doc1', nome: 'x.pdf' });
  assert(fuori.status === 403 && fuori.json().motivo === 'fuori_dalla_chat', 'firma in una chat di cui non si fa parte -> 403');
  const nonAbilitato = await req('POST', '/api/chat/documenti/firma', { token: 'anna-token-e2e', roomId: '!room2:faketest', url: 'mxc://faketest/doc1', nome: 'x.pdf' });
  assert(nonAbilitato.status === 403 && nonAbilitato.json().motivo === 'non_abilitato', 'firma da agente non abilitato -> 403');
  const senzaAzienda = await req('POST', '/api/chat/documenti/firma', { token: 'carlo-token-e2e', roomId: '!room3:faketest', url: 'mxc://faketest/doc1', nome: 'x.pdf' });
  assert(senzaAzienda.status === 403 && senzaAzienda.json().motivo === 'senza_azienda', 'firma da utente senza azienda -> 403');
  const nonPdf = await req('POST', '/api/chat/documenti/firma', { token: 'paolo-token-e2e', roomId: '!room1:faketest', url: 'mxc://faketest/bad', nome: 'finto.pdf' });
  assert(nonPdf.status === 400 && nonPdf.json().motivo === 'non_pdf', 'media non-PDF -> 400 non_pdf');
  const mxcBrutto = await req('POST', '/api/chat/documenti/firma', { token: 'paolo-token-e2e', roomId: '!room1:faketest', url: 'https://male.example/x', nome: 'x.pdf' });
  assert(mxcBrutto.status === 400, 'url non mxc -> 400');

  /* [J] Quota gratuita 2/settimana: la seconda passa, la terza no */
  const f2 = await req('POST', '/api/chat/documenti/firma', { token: 'paolo-token-e2e', roomId: '!room1:faketest', url: 'mxc://faketest/doc1', nome: 'contratto-2.pdf' });
  assert(f2.status === 200 && f2.json().ok, 'firma allegato 2: dentro quota (2/2)');
  const statoDopo = await req('POST', '/api/chat/firma/stato', { token: 'paolo-token-e2e' });
  assert(statoDopo.status === 200 && statoDopo.json().abilitato === false && statoDopo.json().motivo === 'quota',
    'stato firma a quota esaurita -> abilitato false con motivo quota');
  const f3 = await req('POST', '/api/chat/documenti/firma', { token: 'paolo-token-e2e', roomId: '!room1:faketest', url: 'mxc://faketest/doc1', nome: 'contratto-3.pdf' });
  assert(f3.status === 429 && f3.json().motivo === 'quota', 'firma allegato 3: quota esaurita -> 429');

  console.log('\nE2E firma-da-chat OK: ' + passati + ' verifiche superate');
  srv.kill();
  process.exit(0);
})().catch((e) => {
  console.error('ERRORE: ' + e.message + '\nlog:\n' + log.slice(-2500));
  srv.kill();
  process.exit(1);
});
