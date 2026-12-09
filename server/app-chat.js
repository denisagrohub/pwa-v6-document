/*
 * Ruoli, reparti e organizzazione di V6 Chat (chat agenti).
 *
 * Gerarchia richiesta dall'amministrazione:
 *  - superadmin  (fondazione): vede tutto, assegna qualsiasi ruolo in
 *                qualsiasi reparto, compreso creare altri amministratori;
 *  - admin       (amministratore di reparto): vede i propri chief e agenti
 *                con i loro tavoli e quante chat contengono, assegna ruoli
 *                dentro il proprio reparto;
 *  - chief       (chief agent): crea tavoli, anche "tavoli bianchi" per le
 *                trattative, e crea/invita le controparti esterne;
 *  - agente      (default): partecipa ai tavoli dove e' stato invitato e
 *                crea chat di lavoro dentro i tavoli;
 *  - esterno     (controparte): vede solo il tavolo bianco della trattativa
 *                e la chat in cui e' stata messa.
 *
 * DOVE vivono i ruoli: non piu' nelle env (gestirli da file di configurazione
 * non scalava e non era assegnabile dall'applicazione) ma nello stato di una
 * "stanza registro" sull'homeserver Synapse, che ha disco persistente: un
 * solo evento di stato `it.v6.chat.ruolo` con state_key = mxid del bot e
 * contenuto {utenti: {<mxid>: {ruolo, reparto, da, ts}}}. Synapse (room
 * version 11+) non assegna il 100 al creatore e vieta di inserirlo nella
 * mappa users dei power levels, quindi il bot NON puo' scrivere lo stato di
 * altri utenti; puo' sempre pero' scrivere il PROPRIO stato, per questo la
 * mappa intera vive in un evento suo. Le env (V6CHAT_ADMIN_UTENTI ecc.)
 * restano la FONDAZIONE: chi e' li' e' superadmin a prescindere, cosi'
 * l'amministrazione non puo' mai chiudersi fuori, e il sistema funziona
 * anche prima della prima assegnazione dall'app.
 *
 * Chi scrive il registro: un utente bot dell'homeserver (env V6CHAT_BOT_TOKEN)
 * che l'app non usa mai direttamente — le richieste passano sempre da qui,
 * dove l'autorizzazione e' verificata (whoami + ruolo effettivo).
 *
 * Le statistiche dell'organizzazione (quanti tavoli ha un admin o un chief e
 * quante chat contengono) usano le admin API di Synapse: richiedono che il
 * bot sia un account amministratore del server. Se non lo e', le statistiche
 * restano non disponibili e tutto il resto funziona.
 */
'use strict';

const crypto = require('crypto');
const https = require('https');
const { URL } = require('url');

const RUOLI = {
  SUPERADMIN: 'superadmin',
  ADMIN: 'admin',
  CHIEF: 'chief',
  AGENTE: 'agente',
  ESTERNO: 'esterno'
};

const TIPO_EVENTO_RUOLO = 'it.v6.chat.ruolo';
const NOME_UTENTE_MAX = 40;
const NOME_UTENTE_RE = /^[a-z0-9._-]{2,40}$/;

function normalizzaUtente(u) {
  return String(u || '').trim().toLowerCase();
}

function nomeUtenteValido(nome) {
  return typeof nome === 'string' && NOME_UTENTE_RE.test(nome.trim());
}

function ruoloValido(r) {
  return Object.values(RUOLI).includes(r);
}

/* ------------------------------------------------------------------ */
/* Fondazione (env) + registro (stato Synapse)                        */
/* ------------------------------------------------------------------ */

function listaFondazione(env) {
  const visti = new Set();
  const out = [];
  const aggiungi = (raw, ruolo) => {
    for (const pezzo of String(raw || '').split(/[\s,;]+/)) {
      const u = normalizzaUtente(pezzo);
      if (!u || visti.has(u)) continue;
      visti.add(u);
      out.push({ utente: u, ruolo, reparto: '' });
    }
  };
  aggiungi(env.V6CHAT_ADMIN_UTENTI, RUOLI.SUPERADMIN);
  aggiungi(env.V6CHAT_CHIEF_UTENTI, RUOLI.CHIEF);
  return out;
}

/* Il registro e' una stanza con alias noto: il bot lo risolve, o lo crea al
 * primo utilizzo. Nessun override della mappa users: Synapse rifiuta la
 * creazione se il creatore compare in power_level_content_override.users,
 * e senza override il resto dei default (users_default 0, state_default 50)
 * va bene perche' il bot scrive solo il proprio evento di stato. */
function aliasRegistro(env) {
  const server = String(env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com')
    .replace(/^https?:\/\//, '').replace(/\/$/, '');
  return '#v6chat-registro:' + server;
}

async function richiestaJson(url, options, body) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (_) {
      return resolve({ ok: false, motivo: 'url' });
    }
    const req = https.request(parsed, { method: options.method || 'GET', headers: options.headers || {}, timeout: options.timeoutMs || 10000 }, (res) => {
      let data = '';
      res.on('data', (c) => {
        data += c;
        if (data.length > 512 * 1024) req.destroy();
      });
      res.on('end', () => {
        try { resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json: JSON.parse(data || '{}') }); }
        catch (_) { resolve({ ok: false, status: res.statusCode, motivo: 'risposta' }); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, motivo: 'timeout' }); });
    req.on('error', () => resolve({ ok: false, motivo: 'rete' }));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function botHeaders(env) {
  return { Authorization: 'Bearer ' + String(env.V6CHAT_BOT_TOKEN || '') };
}

let registroCache = null;

async function trovaStanzaRegistro(env) {
  if (registroCache && registroCache.env === env) return registroCache.id;
  const alias = aliasRegistro(env);
  const enc = encodeURIComponent(alias);
  const r = await richiestaJson(
    new URL('/_matrix/client/v3/directory/room/' + enc, env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com').toString(),
    { method: 'GET', headers: botHeaders(env) }
  );
  let id = r.ok && r.json && r.json.room_id ? r.json.room_id : null;
  if (!id) {
    const crea = await richiestaJson(
      new URL('/_matrix/client/v3/createRoom', env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com').toString(),
      { method: 'POST', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
      JSON.stringify({
        name: 'Registro V6 Chat',
        topic: 'Registro ruoli e reparti: gestito dal server, non scrivere qui.',
        visibility: 'private',
        preset: 'private_chat',
        room_alias_name: 'v6chat-registro',
        power_level_content_override: { users_default: 0, events_default: 0, state_default: 50, invite: 50 }
      })
    );
    id = crea.ok && crea.json && crea.json.room_id ? crea.json.room_id : null;
  }
  registroCache = { env, id };
  return id;
}

function voceRuolo(c) {
  return {
    ruolo: ruoloValido(c.ruolo) ? c.ruolo : RUOLI.AGENTE,
    reparto: String(c.reparto || '').trim(),
    da: normalizzaUtente(c.da)
  };
}

/* Da una lista di eventi di stato alla mappa utente -> {ruolo, reparto, da}.
 * Formato attuale: un evento con content.utenti (mappa intera del bot).
 * Formato storico: un evento per utente, state_key = mxid. La mappa vince
 * sempre sull'eventuale vecchio formato. */
function registroDaEventi(eventi) {
  const mappa = new Map();
  const mappe = [];
  for (const ev of eventi) {
    if (!ev || ev.type !== TIPO_EVENTO_RUOLO || !ev.content) continue;
    if (ev.content.utenti && typeof ev.content.utenti === 'object') {
      mappe.push(ev.content.utenti);
      continue;
    }
    if (ev.state_key) mappa.set(normalizzaUtente(ev.state_key), voceRuolo(ev.content));
  }
  for (const utenti of mappe) {
    for (const [u, voce] of Object.entries(utenti)) {
      if (voce && typeof voce === 'object') mappa.set(normalizzaUtente(u), voceRuolo(voce));
    }
  }
  return mappa;
}

/* Registro completo: utente -> {ruolo, reparto, da}. */
async function leggiRegistro(env) {
  const id = await trovaStanzaRegistro(env);
  if (!id) return null;
  const r = await richiestaJson(
    new URL('/_matrix/client/v3/rooms/' + encodeURIComponent(id) + '/state', env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com').toString(),
    { method: 'GET', headers: botHeaders(env) }
  );
  if (!r.ok || !Array.isArray(r.json)) return null;
  return registroDaEventi(r.json);
}

async function scriviRuoloRegistro(env, utente, ruolo, reparto, da) {
  const id = await trovaStanzaRegistro(env);
  if (!id) return { ok: false, motivo: 'registro' };
  /* La mappa vive nello stato PROPRIO del bot: e' l'unico stato che un
   * creatore a power level 0 puo' sempre scrivere. */
  const bot = await utenteBot(env);
  if (!bot) return { ok: false, motivo: 'bot' };
  const enc = encodeURIComponent(id) + '/state/' + encodeURIComponent(TIPO_EVENTO_RUOLO) + '/' + encodeURIComponent(normalizzaUtente(bot));
  const url = new URL('/_matrix/client/v3/rooms/' + enc, env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com').toString();
  const attuale = await richiestaJson(url, { method: 'GET', headers: botHeaders(env) });
  const utenti = (attuale.ok && attuale.json && attuale.json.utenti && typeof attuale.json.utenti === 'object') ? attuale.json.utenti : {};
  utenti[normalizzaUtente(utente)] = { ruolo, reparto: String(reparto || '').trim(), da: normalizzaUtente(da), ts: Date.now() };
  const r = await richiestaJson(
    url,
    { method: 'PUT', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
    JSON.stringify({ utenti, ts: Date.now() })
  );
  return { ok: r.ok, motivo: r.ok ? '' : 'scrittura' };
}

/* ------------------------------------------------------------------ */
/* Benvenuto: tavolo-guida che il bot prepara al primo accesso         */
/* ------------------------------------------------------------------ */

function homeserverDi(env) {
  return env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com';
}

function nomeServer(env) {
  return new URL(homeserverDi(env)).hostname;
}

const MESSAGGI_BENVENUTO = [
  'Benvenuto in V6 Chat, la messaggistica riservata del gruppo V6. Qui si lavora: ogni conversazione e\' privata ed esiste solo per chi e\' invitato.',
  'Come e\' organizzata: i TAVOLI sono le aree di lavoro (una trattativa, un cantiere, un progetto). Dentro ogni tavolo trovi le CHAT DI LAVORO: una per attivita\', col titolo del lavoro che state per fare. Le chat dirette con i colleghi si aprono dalla Rubrica nel menu.',
  'I ruoli: l\'amministrazione (superadmin) vede tutto e assegna i responsabili; gli amministratori di reparto gestiscono il proprio reparto; i chief agent creano i tavoli e invitano le persone; gli agenti partecipano e creano le chat di lavoro; gli esterni vedono solo il tavolo bianco della trattativa in cui sono coinvolti.',
  'Gli strumenti: in ogni chat puoi chiamare, allegare file e vocali e chiudere l\'attivita\' con il DEBRIEF, il riepilogo che il bot prepara e che finisce firmato su V6 Sign. Nel menu trovi anche Calendario e Cerca nei messaggi.',
  'La sicurezza: i tavoli esistono solo su invito, ogni assegnazione di ruolo e\' tracciata nell\'Organizzazione e i debrief restano in archivio. Se qualcosa non ti torna, scrivi all\'amministrazione dalla Rubrica.'
];

function aliasPer(env, locale) {
  return '#' + locale + ':' + nomeServer(env);
}

async function trovaOraCreaStanza(env, aliasLocale, corpo) {
  const r = await richiestaJson(
    new URL('/_matrix/client/v3/directory/room/' + encodeURIComponent(aliasPer(env, aliasLocale)), homeserverDi(env)).toString(),
    { method: 'GET', headers: botHeaders(env) }
  );
  if (r.ok && r.json && r.json.room_id) return { id: r.json.room_id, creata: false };
  const crea = await richiestaJson(
    new URL('/_matrix/client/v3/createRoom', homeserverDi(env)).toString(),
    { method: 'POST', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
    JSON.stringify({ room_alias_name: aliasLocale, ...corpo })
  );
  const id = crea.ok && crea.json && crea.json.room_id ? crea.json.room_id : null;
  return { id, creata: !!id };
}

async function inviaMessaggio(env, roomId, testo) {
  const txn = 'benvenuto-' + Date.now() + '-' + Math.floor(Math.random() * 100000);
  const r = await richiestaJson(
    new URL('/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) + '/send/m.room.message/' + txn, homeserverDi(env)).toString(),
    { method: 'PUT', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
    JSON.stringify({ msgtype: 'm.text', body: testo })
  );
  return r.ok;
}

async function utenteMembro(env, roomId, mxid) {
  const r = await richiestaJson(
    new URL('/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) + '/joined_members', homeserverDi(env)).toString(),
    { method: 'GET', headers: botHeaders(env) }
  );
  return !!(r.ok && r.json && r.json.joined && r.json.joined[mxid]);
}

/* Il nuovo agente entra anche se non puo' accettare l'invito in quel
 * momento: il bot e' amministratore del server e lo fa entrare con le
 * admin API (invite + join forzato). */
async function invitaEEntra(env, roomId, mxid) {
  await richiestaJson(
    new URL('/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) + '/invite', homeserverDi(env)).toString(),
    { method: 'POST', headers: { ...botHeaders(env), 'Content-Type': 'application/json' } },
    JSON.stringify({ user_id: mxid })
  );
  await richiestaJson(
    new URL('/_synapse/admin/v1/join/' + encodeURIComponent(roomId), homeserverDi(env)).toString(),
    { method: 'POST', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
    JSON.stringify({ user_id: mxid })
  );
}

function nomePersonaDaMxid(mxid) {
  const local = (mxid || '').split(':')[0].replace(/^@/, '');
  const bella = local.replace(/[._-]+/g, ' ').trim();
  return bella ? bella.charAt(0).toUpperCase() + bella.slice(1) : local;
}

/* Chi ha gia' ricevuto il benvenuto in questo processo non viene ritoccato:
 * zero chiamate extra al login. Se il processo riparte, si riparte dalle
 * verifiche sui membri (idempotenti). */
const benvenutoGiaFatti = new Set();

/* Idempotente: crea il tavolo-guida solo la prima volta, scrive i messaggi
 * del bot solo alla creazione e aggiunge l'utente solo se non e' dentro.
 * Il bot puo' collegare le chat al tavolo perche' il tavolo nasce con
 * m.space.child a livello 0 (il creatore a 0 puo' comunque gestire i figli). */
async function benvenutoNuovoUtente(env, utente) {
  if (!env.V6CHAT_BOT_TOKEN) return { ok: false, motivo: 'bot' };
  const mxid = normalizzaUtente(utente);
  if (!mxid.startsWith('@') || !mxid.includes(':')) return { ok: false, motivo: 'utente' };
  if (benvenutoGiaFatti.has(mxid)) return { ok: true, giaFatto: true };

  const tavolo = await trovaOraCreaStanza(env, 'v6chat-benvenuto', {
    name: 'Benvenuto in V6 Chat',
    topic: 'Guida all\'uso: come funziona la messaggistica del gruppo V6.',
    visibility: 'private',
    preset: 'private_chat',
    creation_content: { type: 'm.space' },
    power_level_content_override: {
      users_default: 0, events_default: 0, state_default: 50, invite: 50, kick: 50, ban: 50,
      events: { 'm.space.child': 0 }
    }
  });
  if (!tavolo.id) return { ok: false, motivo: 'tavolo' };

  const chat = await trovaOraCreaStanza(env, 'v6chat-benvenuto-chat', {
    name: 'Come funziona V6 Chat',
    topic: 'I messaggi del bot spiegano tavoli, ruoli e strumenti.',
    visibility: 'private',
    preset: 'private_chat',
    power_level_content_override: { users_default: 0, events_default: 0, state_default: 50, invite: 50 }
  });
  if (!chat.id) return { ok: false, motivo: 'chat' };

  if (chat.creata) {
    for (const testo of MESSAGGI_BENVENUTO) {
      if (!(await inviaMessaggio(env, chat.id, testo))) return { ok: false, motivo: 'messaggi' };
    }
  }
  if (chat.creata || tavolo.creata) {
    await richiestaJson(
      new URL('/_matrix/client/v3/rooms/' + encodeURIComponent(tavolo.id) + '/state/m.space.child/' + encodeURIComponent(chat.id), homeserverDi(env)).toString(),
      { method: 'PUT', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
      JSON.stringify({ via: [nomeServer(env)], suggested: true })
    );
  }

  if ((await utenteMembro(env, tavolo.id, mxid)) && (await utenteMembro(env, chat.id, mxid))) {
    benvenutoGiaFatti.add(mxid);
    return { ok: true, giaDentro: true };
  }

  await invitaEEntra(env, tavolo.id, mxid);
  await invitaEEntra(env, chat.id, mxid);
  await inviaMessaggio(
    env,
    chat.id,
    'Benvenuto a bordo, ' + nomePersonaDaMxid(mxid) + "! Questa chat resta sempre qui: la ritrovi nel tavolo 'Benvenuto in V6 Chat'."
  );
  benvenutoGiaFatti.add(mxid);
  return { ok: true };
}

/* Ruolo effettivo: il registro vince, ma la fondazione (env) e' un tetto che
 * non si puo' perdere — un superadmin di fondazione resta superadmin. */
/* Da '@nome:server' o 'nome:server' a 'nome': la env di fondazione di solito
 * contiene il localpart, mentre la sessione Matrix porta l'mxid completo. */
function localpartDi(u) {
  const s = normalizzaUtente(u);
  return (s.startsWith('@') ? s.slice(1) : s).split(':')[0];
}

async function dettaglioUtente(env, utente) {
  const u = normalizzaUtente(utente);
  const lp = localpartDi(u);
  const fondazione = listaFondazione(env).find((x) => x.utente === u || x.utente === lp);
  const registro = await leggiRegistro(env);
  const voce = registro ? (registro.get(u) || registro.get(lp)) : null;
  /* La fondazione admin (env) e' un tetto: superadmin a prescindere. */
  if (fondazione && fondazione.ruolo === RUOLI.SUPERADMIN) {
    return { ruolo: RUOLI.SUPERADMIN, reparto: voce ? voce.reparto : '', fondazione: true };
  }
  if (voce) return { ruolo: voce.ruolo, reparto: voce.reparto, fondazione: false };
  if (fondazione) return { ruolo: fondazione.ruolo, reparto: '', fondazione: false };
  return { ruolo: RUOLI.AGENTE, reparto: '', fondazione: false };
}

/* Compatibilita' con i controlli sincroni (creazione account esterni). */
function ruoloDi(env, utente) {
  const u = normalizzaUtente(utente);
  const lp = localpartDi(u);
  const fond = listaFondazione(env).find((x) => x.utente === u || x.utente === lp);
  return fond ? RUOLI.SUPERADMIN : RUOLI.AGENTE;
}

function puoCreareTavolo(ruolo) {
  return ruolo === RUOLI.SUPERADMIN || ruolo === RUOLI.ADMIN || ruolo === RUOLI.CHIEF;
}

function puoCreareEsterni(ruolo) {
  return ruolo === RUOLI.SUPERADMIN || ruolo === RUOLI.ADMIN || ruolo === RUOLI.CHIEF;
}

function puoGestireRuoli(ruolo) {
  return ruolo === RUOLI.SUPERADMIN || ruolo === RUOLI.ADMIN;
}

/* Chi ruoli puo' assegnare chi: il superadmin tutto (anche admin/superadmin),
 * l'amministratore di reparto solo chief/agente/esterno e solo nel proprio
 * reparto. Nessuno tocca un superadmin di fondazione. */
function puoAssegnare(ruoloRichiedente, repartoRichiedente, ruoloTarget, repartoTarget, targetFondazione) {
  if (targetFondazione && ruoloRichiedente !== RUOLI.SUPERADMIN) return false;
  if (ruoloRichiedente === RUOLI.SUPERADMIN) return ruoloValido(ruoloTarget);
  if (ruoloRichiedente !== RUOLI.ADMIN) return false;
  if ([RUOLI.SUPERADMIN, RUOLI.ADMIN].includes(ruoloTarget)) return false;
  if ((repartoTarget || '') !== (repartoRichiedente || '')) return false;
  return ruoloValido(ruoloTarget);
}

/* ------------------------------------------------------------------ */
/* Verifica della sessione e creazione account                        */
/* ------------------------------------------------------------------ */

function verificaTokenMatrix(homeserver, accessToken, timeoutMs) {
  return new Promise((resolve) => {
    let url;
    try {
      url = new URL('/_matrix/client/v3/account/whoami', homeserver);
    } catch (_) {
      return resolve({ ok: false, motivo: 'url' });
    }
    const req = https.request(url, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + String(accessToken || '') },
      timeout: timeoutMs || 8000
    }, (res) => {
      let body = '';
      res.on('data', (c) => {
        body += c;
        if (body.length > 64 * 1024) req.destroy();
      });
      res.on('end', () => {
        try {
          const data = JSON.parse(body || '{}');
          if (res.statusCode === 200 && data.user_id) {
            return resolve({ ok: true, utente: normalizzaUtente(data.user_id) });
          }
          resolve({ ok: false, motivo: 'token' });
        } catch (_) {
          resolve({ ok: false, motivo: 'risposta' });
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, motivo: 'timeout' }); });
    req.on('error', () => resolve({ ok: false, motivo: 'rete' }));
    req.end();
  });
}

function macRegistrazione(nonce, username, password, isAdmin, secret) {
  /* Synapse: HMAC-SHA1 su nonce\0username\0password\0('admin'|'notadmin'). */
  return crypto
    .createHmac('sha1', String(secret))
    .update(String(nonce) + '\x00' + String(username) + '\x00' + String(password) + '\x00' + (isAdmin ? 'admin' : 'notadmin'))
    .digest('hex');
}

async function creaUtenteMatrix(homeserver, sharedSecret, username, password, isAdmin) {
  if (!sharedSecret) return { ok: false, motivo: 'non-configurato' };
  const nome = normalizzaUtente(username);
  if (!nomeUtenteValido(nome)) return { ok: false, motivo: 'nome-non-valido' };
  if (typeof password !== 'string' || password.length < 8) return { ok: false, motivo: 'password-corta' };

  const nonceRes = await richiestaJson(new URL('/_synapse/admin/v1/register', homeserver).toString(), { method: 'GET' });
  if (!nonceRes.ok || !nonceRes.json || !nonceRes.json.nonce) return { ok: false, motivo: 'nonce' };

  const admin = isAdmin;
  const mac = macRegistrazione(nonceRes.json.nonce, nome, password, isAdmin, sharedSecret);
  const regRes = await richiestaJson(
    new URL('/_synapse/admin/v1/register', homeserver).toString(),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      timeoutMs: 15000
    },
    JSON.stringify({ nonce: nonceRes.json.nonce, username: nome, password, admin, mac })
  );
  const utente = regRes.json && regRes.json.user_id ? normalizzaUtente(regRes.json.user_id) : '@' + nome + ':' + String(homeserver).replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (!regRes.ok) {
    return { ok: false, motivo: (regRes.json && regRes.json.error) ? String(regRes.json.error) : 'registrazione', status: regRes.status };
  }
  return { ok: true, utente };
}

/* Reset della password di un utente ESISTENTE (self-service gated dal TOTP
 * dell'amministrazione, verificato a monte in server.js): Synapse admin API
 * reset_password — il bot deve essere admin del server, come per le
 * statistiche. Con logout_devices le sessioni attive perdono l'accesso. */
async function resetPasswordMatrix(env, homeserver, username, password) {
  if (!env.V6CHAT_BOT_TOKEN) return { ok: false, motivo: 'bot_non_configurato' };
  const nome = normalizzaUtente(username);
  if (!nomeUtenteValido(nome)) return { ok: false, motivo: 'nome-non-valido' };
  if (typeof password !== 'string' || password.length < 8) return { ok: false, motivo: 'password-corta' };
  const server = String(homeserver).replace(/^https?:\/\//, '').replace(/\/$/, '');
  const userId = '@' + nome + ':' + server;
  const r = await richiestaJson(
    new URL('/_synapse/admin/v1/reset_password/' + encodeURIComponent(userId), homeserver).toString(),
    { method: 'PUT', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
    JSON.stringify({ new_password: password, logout_devices: true })
  );
  if (!r.ok) {
    return { ok: false, motivo: r.status === 403 ? 'permessi' : 'reset' };
  }
  return { ok: true, utente: userId };
}

/* ------------------------------------------------------------------ */
/* Statistiche dell'organizzazione (admin API Synapse, cache breve)   */
/* ------------------------------------------------------------------ */

const STAT_CACHE_MS = 60 * 1000;
let statCache = null;

async function adminGet(env, percorso) {
  const hs = env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com';
  const r = await richiestaJson(new URL(percorso, hs).toString(), { method: 'GET', headers: botHeaders(env) });
  return r.ok ? r.json : null;
}

/* Per ogni utente con ruolo admin/chief: quanti tavoli gestisce e quante
 * chat contengono. I tavoli sono le stanze di tipo m.space; le chat le loro
 * figlie (m.space.child con via). Il bot deve essere admin del server. */
async function statisticheOrganizzazione(env, filtroReparto) {
  if (!env.V6CHAT_BOT_TOKEN) return null;
  if (statCache && Date.now() - statCache.ts < STAT_CACHE_MS) {
    return filtraStat(statCache.dati, filtroReparto);
  }
  const registro = await leggiRegistro(env);
  const utenti = new Map(listaFondazione(env).map((x) => [x.utente, { ...x }]));
  if (registro) for (const [u, v] of registro) utenti.set(u, { utente: u, ...v });

  const tipoStanze = new Map();
  const figliTavolo = new Map();
  const esiti = [];

  for (const [u, voce] of utenti) {
    if (![RUOLI.SUPERADMIN, RUOLI.ADMIN, RUOLI.CHIEF].includes(voce.ruolo)) continue;
    const rooms = await adminGet(env, '/_synapse/admin/v1/users/' + encodeURIComponent(u) + '/joined_rooms');
    if (!rooms || !Array.isArray(rooms.joined_rooms)) {
      esiti.push({ utente: u, ruolo: voce.ruolo, reparto: voce.reparto, tavoli: null, chat: null });
      continue;
    }
    let tavoli = 0;
    let chat = 0;
    for (const roomId of rooms.joined_rooms) {
      if (!tipoStanze.has(roomId)) {
        const det = await adminGet(env, '/_synapse/admin/v1/rooms/' + encodeURIComponent(roomId));
        tipoStanze.set(roomId, det && det.room_type === 'm.space' ? 'tavolo' : 'chat');
      }
      if (tipoStanze.get(roomId) !== 'tavolo') continue;
      tavoli += 1;
      if (!figliTavolo.has(roomId)) {
        const stato = await adminGet(env, '/_synapse/admin/v1/rooms/' + encodeURIComponent(roomId) + '/state');
        let n = 0;
        if (Array.isArray(stato)) {
          for (const ev of stato) {
            if (ev && ev.type === 'm.space.child' && ev.content && Array.isArray(ev.content.via) && ev.content.via.length) n += 1;
          }
        }
        figliTavolo.set(roomId, n);
      }
      chat += figliTavolo.get(roomId) || 0;
    }
    esiti.push({ utente: u, ruolo: voce.ruolo, reparto: voce.reparto, tavoli, chat });
  }

  const dati = { utenti: esiti };
  statCache = { ts: Date.now(), dati };
  return filtraStat(dati, filtroReparto);
}

function filtraStat(dati, filtroReparto) {
  if (!filtroReparto) return dati;
  return {
    utenti: dati.utenti.filter((x) =>
      x.reparto === filtroReparto || x.ruolo === RUOLI.SUPERADMIN || !x.reparto
    )
  };
}

/* ------------------------------------------------------------------ */
/* KPI aziendali: classifiche per persona (debrief chiusi, messaggi,  */
/* tavoli creati) lette da Synapse con le admin API del bot.          */
/* ------------------------------------------------------------------ */

/* Puro: da un elenco di stanze e dall'anagrafica (registro + fondazione)
 * ricava la classifica. "Chiude" chi partecipa a una chat in cui e' stato
 * pubblicato un debrief: e' il segnale di attivita' conclusa. Messaggi e
 * ultimo accesso arrivano dai mittenti reali degli eventi. */
function kpiDaStanze(stanze, utenti) {
  const righe = new Map();
  const riga = (mxid) => {
    let r = righe.get(mxid);
    if (!r) {
      const voce = utenti.get(mxid) || {};
      r = { utente: mxid, ruolo: voce.ruolo || 'agente', reparto: voce.reparto || '', messaggi: 0, chatAttive: 0, debriefChiusi: 0, tavoliCreati: 0, ultimo: 0 };
      righe.set(mxid, r);
    }
    return r;
  };
  for (const u of utenti.keys()) riga(u);

  const totali = { chat: 0, debrief: 0, messaggi: 0 };
  for (const s of Array.isArray(stanze) ? stanze : []) {
    if (s.tipo === 'tavolo') {
      if (s.creatore && utenti.has(s.creatore)) riga(s.creatore).tavoliCreati += 1;
      continue;
    }
    totali.chat += 1;
    totali.debrief += s.debrief > 0 ? s.debrief : 0;
    const mittenti = Object.entries(s.messaggi || {});
    totali.messaggi += mittenti.reduce((t, [, n]) => t + n, 0);
    if (!mittenti.length && !(s.debrief > 0)) continue;
    for (const m of s.membri || []) {
      if (!utenti.has(m)) continue;
      const r = riga(m);
      if (mittenti.length) {
        r.chatAttive += 1;
        if ((s.ultimo || 0) > r.ultimo) r.ultimo = s.ultimo;
      }
      if (s.debrief > 0) r.debriefChiusi += 1;
    }
    for (const [mxid, n] of mittenti) if (utenti.has(mxid)) riga(mxid).messaggi += n;
  }

  const classifica = [...righe.values()].sort((a, b) =>
    b.debriefChiusi - a.debriefChiusi || b.messaggi - a.messaggi || b.ultimo - a.ultimo || a.utente.localeCompare(b.utente)
  );
  return { utenti: classifica, totali };
}

/* Trascritto sintetico di una chat (ultimi 300 messaggi): mittenti dei
 * messaggi normali, numero di debrief, ultimo evento. Il bot deve essere
 * dentro la chat: l'app lo invita in automatico a ogni creazione. */
async function kpiTrascritto(env, roomId) {
  const esito = { messaggi: {}, debrief: 0, ultimo: 0 };
  const r = await richiestaJson(
    new URL(
      '/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) +
      '/messages?dir=b&limit=300&filter=' + encodeURIComponent(JSON.stringify({ types: ['m.room.message'] })),
      homeserverDi(env)
    ).toString(),
    { method: 'GET', headers: botHeaders(env), timeoutMs: 15000 }
  );
  const chunk = r.ok && r.json && Array.isArray(r.json.chunk) ? r.json.chunk : [];
  for (const ev of chunk) {
    const msgtype = ev && ev.content && ev.content.msgtype;
    const mittente = ev && ev.sender;
    if (!mittente) continue;
    if ((ev.origin_server_ts || 0) > esito.ultimo) esito.ultimo = ev.origin_server_ts || 0;
    if (msgtype === 'm.text') esito.messaggi[mittente] = (esito.messaggi[mittente] || 0) + 1;
    if (msgtype === 'it.v6.debrief') esito.debrief += 1;
  }
  return esito;
}

/* Raccoglie le stanze dal server (elenco admin + dettaglio per tipo e
 * creatore) e passa tutto all'aggregatore puro. Le stanze di servizio
 * (registro e benvenuto) non contano: sono casa del bot, non lavoro. */
async function kpiRaccolta(env) {
  const utenti = new Map(listaFondazione(env).map((x) => [x.utente, { ruolo: x.ruolo, reparto: x.reparto }]));
  const registro = await leggiRegistro(env);
  if (registro) for (const [u, v] of registro) utenti.set(u, { ruolo: v.ruolo, reparto: v.reparto });

  const stanze = [];
  let da = 0;
  for (let pagina = 0; pagina < 5; pagina++) {
    const elenco = await adminGet(env, '/_synapse/admin/v1/rooms?limit=500&from=' + da);
    const tutte = elenco && Array.isArray(elenco.rooms) ? elenco.rooms : [];
    for (const r of tutte) {
      if (!r || !r.room_id) continue;
      const det = await adminGet(env, '/_synapse/admin/v1/rooms/' + encodeURIComponent(r.room_id));
      if (!det) continue;
      const alias = det.canonical_alias || '';
      if (alias.includes('v6chat-registro') || alias.includes('v6chat-benvenuto')) continue;
      if (det.room_type === 'm.space') {
        stanze.push({ id: r.room_id, tipo: 'tavolo', creatore: det.creator || '' });
        continue;
      }
      const membri = await adminGet(env, '/_synapse/admin/v1/rooms/' + encodeURIComponent(r.room_id) + '/members');
      const trascritto = await kpiTrascritto(env, r.room_id);
      stanze.push({
        id: r.room_id,
        tipo: 'chat',
        membri: (membri && Array.isArray(membri.members) ? membri.members : []).map(String),
        messaggi: trascritto.messaggi,
        debrief: trascritto.debrief,
        ultimo: trascritto.ultimo
      });
    }
    if (!elenco || !elenco.next_batch || !tutte.length) break;
    da = elenco.next_batch;
  }
  return kpiDaStanze(stanze, utenti);
}

/* La classifica completa viene riletta al massimo ogni 5 minuti (le admin
 * API non sono gratuite): il filtro per reparto si applica sul cache. */
const KPI_CACHE_MS = 5 * 60 * 1000;
let kpiCache = null;

function filtraKpi(dati, filtroReparto) {
  if (!filtroReparto) return dati;
  return {
    utenti: dati.utenti.filter((x) => x.reparto === filtroReparto || x.ruolo === RUOLI.SUPERADMIN || !x.reparto),
    totali: dati.totali
  };
}

async function kpiAziendali(env, filtroReparto) {
  if (!env.V6CHAT_BOT_TOKEN) return null;
  if (kpiCache && Date.now() - kpiCache.ts < KPI_CACHE_MS) {
    return filtraKpi(kpiCache.dati, filtroReparto);
  }
  const dati = await kpiRaccolta(env);
  kpiCache = { ts: Date.now(), dati };
  return filtraKpi(dati, filtroReparto);
}

let botCache = null;

/* Identità del bot (whoami del token, in cache 1h): l'app la usa per invitare
 * il bot in ogni nuova chat, cosi' puo' leggere i transcript e scrivere i
 * debrief. Null se il bot non e' configurato. */
async function utenteBot(env) {
  if (!env.V6CHAT_BOT_TOKEN) return null;
  if (botCache && botCache.token === env.V6CHAT_BOT_TOKEN && Date.now() - botCache.ts < 3600000) {
    return botCache.utente;
  }
  const who = await verificaTokenMatrix(env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com', env.V6CHAT_BOT_TOKEN);
  const utente = who && who.ok ? who.utente : null;
  botCache = { ts: Date.now(), token: env.V6CHAT_BOT_TOKEN, utente };
  return utente;
}

module.exports = {
  RUOLI,
  TIPO_EVENTO_RUOLO,
  NOME_UTENTE_RE,
  NOME_UTENTE_MAX,
  normalizzaUtente,
  listaFondazione,
  aliasRegistro,
  registroDaEventi,
  MESSAGGI_BENVENUTO,
  nomePersonaDaMxid,
  benvenutoNuovoUtente,
  leggiRegistro,
  scriviRuoloRegistro,
  dettaglioUtente,
  ruoloDi,
  nomeUtenteValido,
  ruoloValido,
  puoCreareTavolo,
  puoCreareEsterni,
  puoGestireRuoli,
  puoAssegnare,
  verificaTokenMatrix,
  utenteBot,
  richiestaJson,
  trovaStanzaRegistro,
  macRegistrazione,
  creaUtenteMatrix,
  resetPasswordMatrix,
  statisticheOrganizzazione,
  kpiAziendali,
  kpiDaStanze,
  resetCacheTest: () => { registroCache = null; statCache = null; botCache = null; kpiCache = null; }
};
