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
/* Azienda di appartenenza: campo del registro (stessa voce di ruolo/reparto).
 * La stessa regola di taglio di AZIENDA_MAX in app-saas.js: le due sponde
 * devono poter confrontare la stessa stringa. */
const AZIENDA_MAX = 120;

function normalizzaUtente(u) {
  return String(u || '').trim().toLowerCase();
}

/* Azienda normalizzata per il match con le registrazioni V6 Sign (trim +
 * lowercase, come pianoMigliore per l'email). */
function normalizzaAzienda(a) {
  return String(a || '').trim().toLowerCase().slice(0, AZIENDA_MAX);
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

/* Localpart di un identificatore utente: '@denis.deste:server' e
 * 'denis.deste' diventano lo stesso 'denis.deste'. Serve a fondere le due
 * fonti della rubrica (env = localpart, registro = mxid completo) senza
 * far comparire la stessa persona due volte. */
function localpartDi(u) {
  return normalizzaUtente(u).replace(/^@/, '').replace(/:.+$/, '');
}

/* Rubrica unita: fondazione (env, localpart) + registro (mxid completo).
 * Il confronto e' sul localpart, non sulla stringa intera: cosi'
 * 'denis.deste' e '@denis.deste:server' sono riconosciuti come la stessa
 * persona e il registro aggiunge solo chi manca davvero. */
function fusioneContatti(fondazione, registro) {
  const contatti = new Map();
  for (const voce of fondazione || []) contatti.set(voce.utente, voce);
  for (const [u, v] of registro || []) {
    const locale = localpartDi(u);
    let presente = false;
    for (const k of contatti.keys()) {
      if (localpartDi(k) === locale) {
        presente = true;
        break;
      }
    }
    if (!presente) contatti.set(u, { utente: u, ruolo: v.ruolo, reparto: v.reparto, azienda: v.azienda || '' });
  }
  return [...contatti.values()];
}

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
    da: normalizzaUtente(c.da),
    /* Email e azienda viaggiano nella stessa voce (scritte da
     * scriviRuoloRegistro): servono a sicurezza e gate di firma. */
    email: c.email ? String(c.email).trim() : undefined,
    azienda: c.azienda !== undefined ? normalizzaAzienda(c.azienda) : ''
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

async function scriviRuoloRegistro(env, utente, ruolo, reparto, da, email, azienda) {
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
  const voce = { ruolo, reparto: String(reparto || '').trim(), da: normalizzaUtente(da), ts: Date.now() };
  /* L'email serve alla sicurezza (avviso nuovo dispositivo); per gli utenti
   * storici resta assente e l'avviso e' solo nell'audit. */
  if (email) voce.email = String(email).trim();
  /* L'azienda di appartenenza serve al gate di firma da chat: match con le
   * registrazioni V6 Sign (normalizzata, come l'email). */
  if (azienda !== undefined) voce.azienda = normalizzaAzienda(azienda);
  utenti[normalizzaUtente(utente)] = voce;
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

/* ── Menu guida cliccabile ────────────────────────────────────────────────
 * Nella chat di benvenuto il bot manda un menu: l'agente tocca un argomento
 * e il bot risponde all'istante con la spiegazione (endpoint /chat/aiuto).
 * Tutto offline-testabile: i testi vivono qui, la consegna e' un messaggio
 * normale in chat. */
const MENU_AIUTO = [
  {
    id: 'tavoli',
    emoji: '🧱',
    titolo: 'Tavoli e chat di lavoro',
    testo: "🧱 Tavoli e chat di lavoro\n\nI TAVOLI sono le aree di lavoro: una trattativa, un cantiere, un progetto. Da \"I tuoi tavoli\" il chief (o chi ha il permesso) crea il tavolo e invita le persone; dentro ogni tavolo si aprono le CHAT DI LAVORO, una per attivita'. Le chat dirette con i colleghi si aprono dalla Rubrica.\n\nOgni tavolo ha la sua fase (nuova, in corso, offerta, chiusa) e quando si chiude si registra l'esito: vinta o persa. Lo vedi dai badge e nella classifica di Risultati."
  },
  {
    id: 'ruoli',
    emoji: '👥',
    titolo: 'Ruoli e permessi',
    testo: "👥 Ruoli e permessi\n\nDall'Organizzazione nel menu vedi chi fa cosa: il superadmin vede tutto e assegna i responsabili; i chief del reparto creano i tavoli e invitano; gli agenti partecipano e aprono le chat di lavoro; gli esterni entrano solo nel tavolo bianco in cui sono invitati.\n\nOgni assegnazione resta tracciata: ruoli, dispositivi e accessi finiscono nell'audit dell'Organizzazione."
  },
  {
    id: 'debrief',
    emoji: '📝',
    titolo: 'Debrief e firme V6 Sign',
    testo: "📝 Debrief e firme V6 Sign\n\nQuando un'attivita' finisce, in chat si preme Debrief: il bot rilegge la conversazione e prepara il riepilogo con contesto, decisioni e azioni (chi fa cosa).\n\nIl documento finisce su V6 Sign per la firma ordinata: prima l'agente che ha aperto il tavolo (redatto), poi il chief (approvato) e, nei tavoli con la controparte esterna (tavolo bianco), anche lei (accettato). Il certificato firmato resta in archivio."
  },
  {
    id: 'riservato',
    emoji: '🔒',
    titolo: 'Documenti riservati',
    testo: "🔒 Documenti riservati\n\nL'allegato con il lucchetto e' un documento RISERVATO: parte cifrato e si apre solo con la passphrase, che si condivide in un altro canale (mai nella stessa chat del file).\n\nChi esporta la chat riceve un PDF con la filigrana del gruppo V6, e ogni export viene registrato nell'audit della sicurezza."
  },
  {
    id: 'strumenti',
    emoji: '📌',
    titolo: 'Sondaggi, pin e inoltra',
    testo: "📌 Sondaggi, pin e inoltra\n\nApri le azioni di un messaggio per: fissarlo in cima alla chat (pin), inoltrarlo in un'altra chat o trasformarlo in sondaggio. Nei sondaggi si vota toccando l'opzione, e i risultati si vedono al volo.\n\nCon la @ richiami l'attenzione di un collega: la menzione fa saltare su la notifica. E con ✨ puoi chiedere al bot il riassunto di cio' che ti sei perso."
  },
  {
    id: 'notifiche',
    emoji: '🔔',
    titolo: 'Notifiche e impostazioni',
    testo: "🔔 Notifiche e impostazioni\n\nIn ⚙️ Impostazioni (nel menu, o toccando il tuo avatar in basso) scegli il tono della notifica, il volume, la vibrazione, l'anteprima del messaggio e il silenzio notturno.\n\nLi' attivi anche le notifiche a app chiusa e personalizzi foto e nome visualizzato: tutto personale, solo sul tuo dispositivo."
  },
  {
    id: 'calendario',
    emoji: '📅',
    titolo: 'Calendario Google',
    testo: "📅 Calendario Google\n\nIn ⚙️ Impostazioni colleghi il tuo calendario Google (sola lettura): il bot apre la chat privata \"Il tuo calendario\" e ti avvisa degli impegni in arrivo, entro le prossime 36 ore.\n\nNessuno oltre a te vede i tuoi eventi, il token resta cifrato sul server e scollegarsi e' un tap."
  }
];

/* PURO: la spiegazione per un id del menu ('' se l'id non esiste). */
function rispostaAiutoTesto(id) {
  const voce = MENU_AIUTO.find((t) => t.id === String(id || ''));
  return voce ? voce.testo : '';
}

/* PURO: il corpo del messaggio-menu (leggibile anche da client senza la
 * card speciale, es. Element). */
function corpoMenuAiuto() {
  const righe = MENU_AIUTO.map((v) => v.emoji + ' ' + v.titolo).join('\n');
  return '🧭 Come funziona V6 Chat — tocca un argomento e il bot te lo spiega:\n\n' + righe;
}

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

async function inviaMessaggio(env, roomId, testo, extra) {
  const txn = 'benvenuto-' + Date.now() + '-' + Math.floor(Math.random() * 100000);
  const r = await richiestaJson(
    new URL('/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) + '/send/m.room.message/' + txn, homeserverDi(env)).toString(),
    { method: 'PUT', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
    JSON.stringify({ msgtype: 'm.text', body: testo, ...(extra && typeof extra === 'object' ? extra : {}) })
  );
  return r.ok;
}

/* Il messaggio-menu: msgtype dedicato + l'elenco dei pulsanti in v6menu
 * (il frontend lo rende come card con i bottoni, Element mostra il testo). */
async function inviaMessaggioMenu(env, roomId) {
  return inviaMessaggio(env, roomId, corpoMenuAiuto(), {
    msgtype: 'it.v6.menu',
    v6menu: MENU_AIUTO.map(({ id, emoji, titolo }) => ({ id, emoji, titolo }))
  });
}

/* Il menu e' gia' in chat? Guarda gli ultimi messaggi visti dal bot: se la
 * lettura fallisce risponde true per non rischiare menu duplicati. */
async function menuAiutoPresente(env, roomId) {
  try {
    const r = await richiestaJson(
      new URL('/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) + '/messages?dir=b&limit=40', homeserverDi(env)).toString(),
      { method: 'GET', headers: botHeaders(env), timeoutMs: 15000 }
    );
    if (!r.ok || !r.json || !Array.isArray(r.json.chunk)) return true;
    return r.json.chunk.some((e) => e && e.type === 'm.room.message' && e.content && e.content.msgtype === 'it.v6.menu');
  } catch (_) {
    return true;
  }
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

/* Il bot entra nella stanza se non c'e'. Auto-guarigione: l'app invita il
 * bot in ogni nuova chat, ma l'invito resta pendente perche' nessuno lo
 * accetta per lui: basta un /join col token del bot. Se non c'e' nemmeno
 * l'invito si passa alle admin API (invite + join forzato). Copre le chat
 * vecchie e i tavoli: senza questo transcript, debrief e annunci falliscono
 * con 403. Ritorna true se alla fine il bot e' dentro. */
async function entraBotSeAssente(env, roomId) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return false;
  const bot = await utenteBot(env);
  if (!bot) return false;
  if (await utenteMembro(env, roomId, bot)) return true;
  /* 1) join semplice: accetta l'invito pendente (il caso comune). */
  await richiestaJson(
    new URL('/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) + '/join', homeserverDi(env)).toString(),
    { method: 'POST', headers: botHeaders(env), timeoutMs: 15000 },
    JSON.stringify({})
  );
  if (await utenteMembro(env, roomId, bot)) return true;
  /* 2) ripiego: invito + join forzato admin. */
  try {
    await invitaEEntra(env, roomId, bot);
  } catch (_) {
    return false;
  }
  return utenteMembro(env, roomId, bot);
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

  /* Menu guida cliccabile: arriva con il benvenuto e, per le chat nate
   * prima della funzione, al primo accesso successivo (idempotente). */
  if (!(await menuAiutoPresente(env, chat.id))) {
    await inviaMessaggioMenu(env, chat.id);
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

/* Il bot risponde al tocco su un pulsante del menu guida: verifica che il
 * richiedente sia davvero in chat, anti-doppio-tocco di 2 secondi e via.
 * La risposta e' un messaggio normale: arriva con il long-poll dell'app. */
const ultimoAiuto = new Map(); /* mxid -> ts dell'ultima richiesta */
async function rispondiAiuto(env, roomId, argomento, utente) {
  if (!env.V6CHAT_BOT_TOKEN) return { ok: false, motivo: 'bot' };
  const voce = MENU_AIUTO.find((t) => t.id === String(argomento || ''));
  if (!voce) return { ok: false, motivo: 'argomento' };
  const mxid = normalizzaUtente(utente);
  if (!mxid.startsWith('@') || !mxid.includes(':')) return { ok: false, motivo: 'utente' };
  const ultimo = ultimoAiuto.get(mxid) || 0;
  if (Date.now() - ultimo < 2000) return { ok: false, motivo: 'troppo_forte' };
  ultimoAiuto.set(mxid, Date.now());
  if (!(await utenteMembro(env, roomId, mxid))) return { ok: false, motivo: 'fuori_dalla_chat' };
  const inviato = await inviaMessaggio(env, roomId, voce.testo);
  return inviato ? { ok: true } : { ok: false, motivo: 'invio' };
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
    return { ruolo: RUOLI.SUPERADMIN, reparto: voce ? voce.reparto : '', azienda: voce ? (voce.azienda || '') : '', fondazione: true };
  }
  if (voce) return { ruolo: voce.ruolo, reparto: voce.reparto, azienda: voce.azienda || '', fondazione: false };
  if (fondazione) return { ruolo: fondazione.ruolo, reparto: '', azienda: '', fondazione: false };
  return { ruolo: RUOLI.AGENTE, reparto: '', azienda: '', fondazione: false };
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
            return resolve({ ok: true, utente: normalizzaUtente(data.user_id), dispositivo: String(data.device_id || '') });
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
      r = { utente: mxid, ruolo: voce.ruolo || 'agente', reparto: voce.reparto || '', messaggi: 0, chatAttive: 0, debriefChiusi: 0, tavoliCreati: 0, vinte: 0, perse: 0, ultimo: 0 };
      righe.set(mxid, r);
    }
    return r;
  };
  for (const u of utenti.keys()) riga(u);

  const totali = { chat: 0, debrief: 0, messaggi: 0, tavoli: 0, vinte: 0, perse: 0 };
  for (const s of Array.isArray(stanze) ? stanze : []) {
    if (s.tipo === 'tavolo') {
      totali.tavoli += 1;
      /* L'esito della trattativa (evento it.v6.fase scritto dall'app) viene
       * accreditato a chi ha creato il tavolo: e' la metrica "chiude di piu'". */
      if (s.esito === 'vinta') totali.vinte += 1;
      if (s.esito === 'persa') totali.perse += 1;
      if ((s.esito === 'vinta' || s.esito === 'persa') && s.creatore && utenti.has(s.creatore)) {
        const rigaCreatore = riga(s.creatore);
        if (s.esito === 'vinta') rigaCreatore.vinte += 1;
        else rigaCreatore.perse += 1;
      }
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

  /* Prima le trattative VINTE (la metrica che conta), poi debrief, attivita'. */
  const classifica = [...righe.values()].sort((a, b) =>
    b.vinte - a.vinte || b.debriefChiusi - a.debriefChiusi || b.messaggi - a.messaggi || b.ultimo - a.ultimo || a.utente.localeCompare(b.utente)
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
      if (alias.includes('v6chat-registro') || alias.includes('v6chat-benvenuto') || alias.includes(ALIAS_COMUNICAZIONI)) continue;
      if (det.room_type === 'm.space') {
        const fase = await leggiFaseTavolo(env, r.room_id);
        stanze.push({ id: r.room_id, tipo: 'tavolo', creatore: det.creator || '', fase: fase.fase, esito: fase.esito });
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

/* Fase/esito della trattativa (evento di stato it.v6.fase scritto dall'app
 * quando il chief chiude o avanza il tavolo). Null se non impostato. */
async function leggiFaseTavolo(env, tavoloId) {
  const stato = await adminGet(env, '/_synapse/admin/v1/rooms/' + encodeURIComponent(tavoloId) + '/state');
  if (!Array.isArray(stato)) return { fase: '', esito: '' };
  for (const ev of stato) {
    if (ev && ev.type === 'it.v6.fase' && ev.content) {
      return { fase: String(ev.content.fase || ''), esito: String(ev.content.esito || '') };
    }
  }
  return { fase: '', esito: '' };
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

/* ------------------------------------------------------------------ */
/* Comunicazioni: bacheca azienda (annunci di amministrazione e chief) */
/* ------------------------------------------------------------------ */

const ALIAS_COMUNICAZIONI = 'v6chat-comunicazioni';

/* Alza il power level di un utente nella stanza Comunicazioni (il bot e'
 * creatore, quindi a 100): GET dei power levels correnti, merge, PUT. */
async function alzaLivelloComunicazioni(env, roomId, mxid, livello) {
  const base = '/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) + '/state/m.room.power_levels/';
  const url = new URL(base, homeserverDi(env)).toString();
  const att = await richiestaJson(url, { method: 'GET', headers: botHeaders(env) });
  const pl = (att.ok && att.json) ? att.json : { users_default: 0, events_default: 50, state_default: 100, invite: 50 };
  const users = pl.users && typeof pl.users === 'object' ? pl.users : {};
  if ((users[mxid] || 0) >= livello) return true;
  users[mxid] = livello;
  const r = await richiestaJson(
    url,
    { method: 'PUT', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
    JSON.stringify({ ...pl, users })
  );
  return !!r.ok;
}

/* Crea (o trova) la stanza "Comunicazioni" e ci fa entrare l'utente.
 * events_default 50: pubblicano solo amministrazione e chief (livello 50,
 * assegnato qui dal registro, self-healing al login); gli agenti leggono.
 * Idempotente e mai bloccante (la chiama handleChatUtente in try/catch). */
async function preparaComunicazioni(env, utente, ruolo) {
  if (!env.V6CHAT_BOT_TOKEN) return null;
  const stanza = await trovaOraCreaStanza(env, ALIAS_COMUNICAZIONI, {
    name: 'Comunicazioni',
    topic: 'Bacheca azienda: annunci di amministrazione e chief agent',
    preset: 'private_chat',
    visibility: 'private',
    power_level_content_override: { users_default: 0, events_default: 50, state_default: 100, invite: 50, kick: 50, ban: 50 }
  });
  if (!stanza || !stanza.id) return null;
  if (ruolo === 'admin' || ruolo === 'superadmin' || ruolo === 'chief') {
    await alzaLivelloComunicazioni(env, stanza.id, utente, 50).catch(() => null);
  }
  if (!(await utenteMembro(env, stanza.id, utente))) {
    await invitaEEntra(env, stanza.id, utente).catch(() => null);
  }
  return stanza.id;
}

/* Puro: da un URI media Matrix a {server, mediaId}. null su tutto il resto
 * (https://, data:, percorsi con ..). */
function parseMxc(uri) {
  const m = /^mxc:\/\/([^/]+)\/([^/?#]+)$/.exec(String(uri || '').trim());
  if (!m || !m[1] || !m[2] || m[1].includes('..') || m[2].includes('..')) return null;
  return { server: m[1], mediaId: m[2] };
}

/* Download di un allegato da Synapse col token della sessione dell'utente
 * (che e' nella room e ha accesso al media). Endpoint autenticato nuovo con
 * fallback su quello storico. Cap su byte: i PDF da firmare stanno dentro. */
const MEDIA_MAX_BYTES = 15 * 1024 * 1024;
async function scaricaMedia(env, token, uri, maxBytes) {
  const parti = parseMxc(uri);
  if (!parti) return { ok: false, motivo: 'url' };
  const limite = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : MEDIA_MAX_BYTES;
  const base = homeserverDi(env).replace(/\/$/, '');
  const percorsi = [
    base + '/_matrix/client/v1/media/download/' + encodeURIComponent(parti.server) + '/' + encodeURIComponent(parti.mediaId),
    base + '/_matrix/media/v3/download/' + encodeURIComponent(parti.server) + '/' + encodeURIComponent(parti.mediaId)
  ];
  for (const percorso of percorsi) {
    const esito = await new Promise((resolve) => {
      let parsed;
      try { parsed = new URL(percorso); } catch (_) { return resolve({ ok: false, motivo: 'url' }); }
      const req = https.request(parsed, { method: 'GET', headers: { Authorization: 'Bearer ' + String(token || '') }, timeout: 20000 }, (res) => {
        const chunks = [];
        let totale = 0;
        res.on('data', (c) => {
          totale += c.length;
          if (totale > limite) { req.destroy(); resolve({ ok: false, motivo: 'troppo_grande' }); return; }
          chunks.push(c);
        });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ ok: true, bytes: Buffer.concat(chunks), contentType: res.headers['content-type'] || '' });
          } else {
            resolve({ ok: false, motivo: 'http', status: res.statusCode });
          }
        });
      });
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, motivo: 'timeout' }); });
      req.on('error', () => resolve({ ok: false, motivo: 'rete' }));
      req.end();
    });
    if (esito.ok) return esito;
  }
  return { ok: false, motivo: 'media' };
}

/* Room-avvisi personale: messaggi del bot a UN solo utente (potere di firma
 * e altri avvisi riservati). Alias per localpart: una room per persona,
 * creata al primo avviso, invito idempotente. Mai bloccante: chi chiama
 * decide il fail-open. */
const PREFISSO_AVVISI = 'v6chat-avvisi-';
async function avvisaAgente(env, utente, testo) {
  if (!env.V6CHAT_BOT_TOKEN) return { ok: false, motivo: 'bot' };
  const mxid = normalizzaUtente(utente);
  if (!mxid.startsWith('@') || !mxid.includes(':')) return { ok: false, motivo: 'utente' };
  const stanza = await trovaOraCreaStanza(env, PREFISSO_AVVISI + localpartDi(mxid), {
    name: 'Avvisi da V6 Chat',
    topic: 'Messaggi riservati del bot per te',
    preset: 'private_chat',
    visibility: 'private',
    power_level_content_override: { users_default: 0, events_default: 0, state_default: 50, invite: 50 }
  });
  if (!stanza || !stanza.id) return { ok: false, motivo: 'stanza' };
  if (!(await utenteMembro(env, stanza.id, mxid))) {
    await invitaEEntra(env, stanza.id, mxid).catch(() => null);
  }
  const inviato = await inviaMessaggio(env, stanza.id, testo);
  return { ok: !!inviato, stanza: stanza.id };
}

/* ------------------------------------------------------------------ */
/* Sicurezza: audit di sicurezza e nuovi dispositivi                   */
/* ------------------------------------------------------------------ */

const TIPO_EVENTO_AUDIT = 'it.v6.audit';

/* Voce di audit di sicurezza. Il registro e' posseduto dal bot con UN solo
 * evento di stato (stesso schema del registro ruoli): state_key = mxid bot,
 * content {voci: [...]}. Cap a 300 voci: resta un diario, non un archivio. */
async function scriviAudit(env, tipo, utente, dettagli) {
  if (!env.V6CHAT_BOT_TOKEN) return false;
  const registro = await trovaStanzaRegistro(env);
  if (!registro) return false;
  const bot = await utenteBot(env);
  if (!bot) return false;
  const url = new URL(
    '/_matrix/client/v3/rooms/' + encodeURIComponent(registro) + '/state/' +
    encodeURIComponent(TIPO_EVENTO_AUDIT) + '/' + encodeURIComponent(bot),
    homeserverDi(env)
  ).toString();
  const att = await richiestaJson(url, { method: 'GET', headers: botHeaders(env) });
  const voci = (att.ok && att.json && Array.isArray(att.json.voci)) ? att.json.voci : [];
  voci.push({ tipo, utente: utente || '', dettagli: String(dettagli || '').slice(0, 300), ts: Date.now() });
  while (voci.length > 300) voci.shift();
  const r = await richiestaJson(
    url,
    { method: 'PUT', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
    JSON.stringify({ voci, ts: Date.now() })
  );
  return !!r.ok;
}

/* Controlla se il login arriva da un dispositivo nuovo (device_id del token
 * vs elenco salvato nel registro). Se e' nuovo: voce nell'audit e, se
 * conosciamo l'email dell'utente (utenti creati dall'app), l'app invia
 * l'avviso di posta. Ritorna {nuovo, email} — mai lancia. */
async function auditNuovoDispositivo(env, utente, dispositivo) {
  const fuori = { nuovo: false, email: null };
  if (!env.V6CHAT_BOT_TOKEN || !dispositivo) return fuori;
  const registro = await trovaStanzaRegistro(env);
  if (!registro) return fuori;
  const bot = await utenteBot(env);
  if (!bot) return fuori;
  const url = new URL(
    '/_matrix/client/v3/rooms/' + encodeURIComponent(registro) + '/state/' +
    encodeURIComponent('it.v6.dispositivi') + '/' + encodeURIComponent(bot),
    homeserverDi(env)
  ).toString();
  const att = await richiestaJson(url, { method: 'GET', headers: botHeaders(env) });
  const map = (att.ok && att.json && att.json.utenti && typeof att.json.utenti === 'object') ? att.json.utenti : {};
  const noti = Array.isArray(map[utente]) ? map[utente] : [];
  if (noti.indexOf(dispositivo) !== -1) return fuori;
  map[utente] = noti.concat([dispositivo]).slice(-20);
  await richiestaJson(
    url,
    { method: 'PUT', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
    JSON.stringify({ utenti: map, ts: Date.now() })
  );
  /* Email dell'utente (se presente nel registro, vedi scriviRuoloRegistro). */
  let email = null;
  const reg = await leggiRegistro(env);
  if (reg && reg.get(utente) && reg.get(utente).email) email = reg.get(utente).email;
  await scriviAudit(env, 'dispositivo', utente, 'Nuovo dispositivo connesso (' + dispositivo + ')').catch(() => null);
  return { nuovo: true, email };
}

/* ------------------------------------------------------------------ */
/* Scadenza automatica degli account esterni                           */
/* ------------------------------------------------------------------ */

/* Puro: le controparti esterne con ruolo scritto piu' di "giorni" fa. */
function esterniScaduti(voci, ora, giorni) {
  if (!giorni || giorni <= 0) return [];
  return (Array.isArray(voci) ? voci : []).filter(
    (v) => v && v.ruolo === 'esterno' && v.utente && (v.ts || 0) > 0 && ora - (v.ts || 0) > giorni * 86400000
  );
}

async function adminPost(env, percorso, corpo) {
  const hs = env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com';
  return richiestaJson(
    new URL(percorso, hs).toString(),
    { method: 'POST', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
    JSON.stringify(corpo || {})
  );
}

/* Disattiva gli account esterni scaduti (default 60 giorni dalla creazione,
 * V6CHAT_SCADENZA_ESTERNI_GIORNI per cambiare, 0 per disattivare il meccanismo).
 * Chiamato dallo sweeper su /api/health: in-memory throttle 6 ore. */
let scadenzaTs = 0;
async function scorporaEsterniScaduti(env) {
  if (!env.V6CHAT_BOT_TOKEN) return [];
  if (Date.now() - scadenzaTs < 6 * 60 * 60 * 1000) return [];
  scadenzaTs = Date.now();
  const giorni = Number(env.V6CHAT_SCADENZA_ESTERNI_GIORNI === undefined ? 60 : env.V6CHAT_SCADENZA_ESTERNI_GIORNI);
  if (!giorni) return [];
  const registro = await leggiRegistro(env);
  if (!registro) return [];
  const scaduti = esterniScaduti([...registro.values()], Date.now(), giorni);
  const attivati = [];
  for (const v of scaduti) {
    const r = await adminPost(env, '/_synapse/admin/v1/deactivate/' + encodeURIComponent(v.utente), { erase: false });
    if (r && r.ok) {
      attivati.push(v.utente);
      await scriviAudit(env, 'scadenza', v.utente, 'Account esterno disattivato (scaduti ' + giorni + ' giorni)').catch(() => null);
    }
  }
  return attivati;
}

/* ------------------------------------------------------------------ */
/* Calendario Google (lotti G): ogni agente collega il PROPRIO account  */
/* Google dall'app (OAuth, permessi di sola lettura). Il bot legge gli  */
/* eventi del calendario e avvisa in una chat privata bot-utente gli    */
/* impegni che arrivano, come un assistente. Il superadmin NON puo'     */
/* leggere le email/calendari altrui: il refresh token e' cifrato e     */
/* vive nell'account_data dell'utente (lo legge solo il server).        */
/* ------------------------------------------------------------------ */

const SCOPE_GOOGLE = 'https://www.googleapis.com/auth/calendar.events.readonly';
const TIPO_ACCOUNT_GOOGLE = 'it.v6.google'; /* account_data: {email, refresh, annunci} */
const TIPO_ELENCO_GOOGLE = 'it.v6.google.elenco'; /* stato nel registro (bot): {utenti: {mxid: email}} */
const CALLBACK_GOOGLE = '/api/chat/google/callback';
const ORIZZONTE_ANNUNCIO_MS = 36 * 60 * 60 * 1000; /* annuncio entro 36 ore */

/* OAuth "state": nonce a breve vita -> {token, utente}. Il server e' una
 * singola istanza su Render: la mappa in memoria basta. */
const nonceGoogle = new Map();

function googleConfigurato(env) {
  return !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

function googleRedirectUri(env) {
  return (env.V6CHAT_API_BASE || 'https://v6-document-api.onrender.com') + CALLBACK_GOOGLE;
}

/* URL di consenso Google: l'utente lo apre dal pannello Impostazioni. */
function collegaGoogle(env, token, utente) {
  if (!googleConfigurato(env)) return null;
  /* pulizia dei nonce scaduti (15 minuti) */
  for (const [k, v] of nonceGoogle) {
    if (Date.now() - v.ts > 15 * 60 * 1000) nonceGoogle.delete(k);
  }
  const stato = crypto.randomBytes(16).toString('hex');
  nonceGoogle.set(stato, { token, utente, ts: Date.now() });
  const q = new URLSearchParams({
    client_id: String(env.GOOGLE_CLIENT_ID),
    redirect_uri: googleRedirectUri(env),
    response_type: 'code',
    scope: SCOPE_GOOGLE,
    access_type: 'offline',
    prompt: 'consent',
    state: stato
  });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + q.toString();
}

/* Scambia il codice del callback con i token (refresh_token incluso perche'
 * prompt=consent + access_type=offline). */
async function googleScambiaCodice(env, codice) {
  return richiestaJson('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeoutMs: 15000
  }, new URLSearchParams({
    code: String(codice),
    client_id: String(env.GOOGLE_CLIENT_ID || ''),
    client_secret: String(env.GOOGLE_CLIENT_SECRET || ''),
    redirect_uri: googleRedirectUri(env),
    grant_type: 'authorization_code'
  }).toString());
}

/* Cifratura del refresh token: AES-256-GCM con chiave derivata da
 * GOOGLE_TOKEN_SECRET (env). Senza quella env il collegamento resta spento:
 * niente segreti in chiaro sul disco. */
function chiaveGoogle(env) {
  return crypto.scryptSync(String(env.GOOGLE_TOKEN_SECRET || 'v6chat-google'), 'v6chat.google', 32);
}

function cifraTesto(chiave, testo) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', chiave, iv);
  const cifrato = Buffer.concat([c.update(String(testo), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), cifrato]).toString('base64');
}

function decifraTesto(chiave, blob) {
  const buf = Buffer.from(String(blob), 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const testo = buf.subarray(28);
  const d = crypto.createDecipheriv('aes-256-gcm', chiave, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(testo), d.final()]).toString('utf8');
}

/* account_data dell'utente via admin API Synapse: il bot (server admin)
 * puo' leggerla e scriverla; nessun altro utente puo'. */
async function leggiAccountGoogle(env, mxid) {
  const dati = await adminGet(env, '/_synapse/admin/v1/users/' + encodeURIComponent(mxid) + '/account_data/' + TIPO_ACCOUNT_GOOGLE);
  return dati && typeof dati === 'object' ? dati : null;
}

async function salvaAccountGoogle(env, mxid, dati) {
  const hs = env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com';
  await richiestaJson(
    new URL('/_synapse/admin/v1/users/' + encodeURIComponent(mxid) + '/account_data/' + TIPO_ACCOUNT_GOOGLE, hs).toString(),
    { method: 'PUT', headers: { ...botHeaders(env), 'Content-Type': 'application/json' }, timeoutMs: 15000 },
    JSON.stringify(dati)
  );
}

/* Elenco di chi ha collegato il calendario: evento di stato posseduto dal
 * bot nella stanza registro (stesso pattern di ruoli e audit). */
async function leggiElencoGoogle(env) {
  const [registroId, bot] = await Promise.all([trovaStanzaRegistro(env), utenteBot(env)]);
  if (!registroId || !bot) return null;
  const r = await richiestaJson(
    new URL('/_matrix/client/v3/rooms/' + encodeURIComponent(registroId) + '/state/' + TIPO_ELENCO_GOOGLE + '/' + encodeURIComponent(bot), homeserverDi(env)).toString(),
    { method: 'GET', headers: botHeaders(env) }
  );
  return r.ok && r.json && r.json.utenti ? r.json.utenti : {};
}

async function salvaElencoGoogle(env, utenti) {
  const [registroId, bot] = await Promise.all([trovaStanzaRegistro(env), utenteBot(env)]);
  if (!registroId || !bot) return;
  await richiestaJson(
    new URL('/_matrix/client/v3/rooms/' + encodeURIComponent(registroId) + '/state/' + TIPO_ELENCO_GOOGLE + '/' + encodeURIComponent(bot), homeserverDi(env)).toString(),
    { method: 'PUT', headers: { ...botHeaders(env), 'Content-Type': 'application/json' } },
    JSON.stringify({ utenti, ts: Date.now() })
  );
}

/* Il callback di Google arriva col codice e il nostro nonce: scambia il
 * codice, cifro il refresh token, salvo e aggiungo l'utente all'elenco. */
async function googleCompletaCollegamento(env, stato, codice) {
  const inSospeso = nonceGoogle.get(String(stato || ''));
  if (!inSospeso) return { ok: false, motivo: 'stato' };
  nonceGoogle.delete(String(stato || ''));
  const scambio = await googleScambiaCodice(env, codice);
  if (!scambio.ok || !scambio.json || !scambio.json.refresh_token) {
    return { ok: false, motivo: 'token' };
  }
  /* Email dell'account: serve solo da etichetta in Impostazioni. */
  const chiSono = await richiestaJson('https://www.googleapis.com/oauth2/v3/userinfo', {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + scambio.json.access_token },
    timeoutMs: 15000
  });
  const email = chiSono.ok && chiSono.json && chiSono.json.email ? chiSono.json.email : '';
  const account = {
    email,
    refresh: cifraTesto(chiaveGoogle(env), String(scambio.json.refresh_token)),
    annunci: [],
    ts: Date.now()
  };
  await salvaAccountGoogle(env, inSospeso.utente, account);
  const elenco = (await leggiElencoGoogle(env)) || {};
  elenco[inSospeso.utente] = email;
  await salvaElencoGoogle(env, elenco);
  await scriviAudit(env, 'google', inSospeso.utente, 'Calendario Google collegato' + (email ? ' (' + email + ')' : '')).catch(() => null);
  return { ok: true, email };
}

/* Stato del collegamento per il pannello Impostazioni. */
async function statoGoogle(env, utente) {
  const elenco = await leggiElencoGoogle(env);
  const email = elenco ? elenco[utente] : undefined;
  return { connesso: !!email, email: email || '' };
}

async function scollegaGoogle(env, utente) {
  await salvaAccountGoogle(env, utente, {});
  const elenco = (await leggiElencoGoogle(env)) || {};
  delete elenco[utente];
  await salvaElencoGoogle(env, elenco);
  await scriviAudit(env, 'google', utente, 'Calendario Google scollegato').catch(() => null);
  return { ok: true };
}

/* PURO: quali eventi vanno annunciati (entro l'orizzonte, mai annunciati,
 * non gia' passati). Testato offline. */
function eventiDaAnnunciare(eventi, ora, giaAnnunciati) {
  const annunciati = giaAnnunciati instanceof Set ? giaAnnunciati : new Set(giaAnnunciati || []);
  const daAnnunciare = [];
  for (const ev of Array.isArray(eventi) ? eventi : []) {
    if (!ev || !ev.id || !ev.start) continue;
    const inizio = Date.parse(ev.start.dateTime || ev.start.date || '');
    if (!Number.isFinite(inizio)) continue;
    /* Gli all-day iniziano a mezzanotte: senza questa soglia un impegno di
     * OGgi "tutto il giorno" sembrerebbe gia' passato e non verrebbe mai detto. */
    const soglia = ev.start.dateTime ? ora : new Date(ora).setHours(0, 0, 0, 0);
    if (inizio < soglia || inizio > ora + ORIZZONTE_ANNUNCIO_MS) continue;
    if (annunciati.has(ev.id)) continue;
    daAnnunciare.push(ev);
  }
  return daAnnunciare;
}

/* Riga leggibile per il messaggio del bot: "Domani ore 10:00 — Titolo". */
function rigaEvento(ev, ora) {
  const inizio = Date.parse(ev.start.dateTime || ev.start.date || '');
  const d = new Date(inizio);
  const domani = new Date(ora + 24 * 60 * 60 * 1000);
  const giorno =
    d.toDateString() === new Date(ora).toDateString()
      ? 'Oggi'
      : d.toDateString() === domani.toDateString()
        ? 'Domani'
        : d.toLocaleDateString('it-IT', { weekday: 'short', day: '2-digit', month: 'short' });
  const oraTxt = ev.start.dateTime
    ? ' ore ' + d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
    : ' (tutto il giorno)';
  return '\u{1F4C5} ' + giorno + oraTxt + ' \u2014 ' + String(ev.summary || 'Impegno');
}

/* Refresh del token di accesso (il refresh token e' cifrato in
 * account_data: lo decifra solo il server, mai il client). */
async function googleAccess(env, refreshCifrato) {
  const chiave = chiaveGoogle(env);
  const refresh = decifraTesto(chiave, refreshCifrato);
  const r = await richiestaJson('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeoutMs: 15000
  }, new URLSearchParams({
    client_id: String(env.GOOGLE_CLIENT_ID || ''),
    client_secret: String(env.GOOGLE_CLIENT_SECRET || ''),
    refresh_token: refresh,
    grant_type: 'refresh_token'
  }).toString());
  return r.ok && r.json && r.json.access_token ? r.json.access_token : null;
}

/* Avvisa ogni utente collegato degli impegni in arrivo. Chiamato dallo
 * sweeper su /api/health (throttle interno 15 minuti): precisione di
 * minuti, come i promemoria call. */
let googleTs = 0;
async function avvisiCalendarioGoogle(env) {
  if (!googleConfigurato(env) || !env.V6CHAT_BOT_TOKEN) return [];
  if (Date.now() - googleTs < 15 * 60 * 1000) return [];
  googleTs = Date.now();
  const elenco = await leggiElencoGoogle(env);
  const avvisi = [];
  for (const mxid of Object.keys(elenco || {})) {
    try {
      const account = await leggiAccountGoogle(env, mxid);
      if (!account || !account.refresh) continue;
      const access = await googleAccess(env, account.refresh);
      if (!access) continue;
      const ora = Date.now();
      const q = new URLSearchParams({
        timeMin: new Date(ora).toISOString(),
        timeMax: new Date(ora + ORIZZONTE_ANNUNCIO_MS).toISOString(),
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: '15'
      });
      const calendario = await richiestaJson(
        'https://www.googleapis.com/calendar/v3/calendars/primary/events?' + q.toString(),
        { method: 'GET', headers: { Authorization: 'Bearer ' + access }, timeoutMs: 15000 }
      );
      const eventi = calendario.ok && calendario.json ? calendario.json.items || [] : [];
      const gia = new Set(account.annunci || []);
      const daAnnunciare = eventiDaAnnunciare(eventi, ora, gia);
      if (daAnnunciare.length === 0) continue;
      /* Chat privata bot-utente (alias noto, stessa tecnica del benvenuto). */
      const local = localpartDi(mxid);
      const stanza = await trovaOraCreaStanza(env, 'v6chat-google-' + local, {
        name: 'Il tuo calendario',
        topic: 'Promemoria del calendario Google collegato (solo tu e il bot)',
        preset: 'private_chat',
        power_level_content_override: { users_default: 0, events_default: 0, state_default: 50, invite: 50 }
      });
      if (!stanza) continue;
      const giaDentro = await utenteMembro(env, stanza.id, mxid);
      if (!giaDentro) await invitaEEntra(env, stanza.id, mxid);
      const righe = daAnnunciare.map((ev) => rigaEvento(ev, ora)).join('\n');
      await inviaMessaggio(
        env,
        stanza.id,
        'Sono passati dal tuo calendario Google' + (elenco[mxid] ? ' (' + elenco[mxid] + ')' : '') + ':\n' + righe
      );
      /* Ricorda gli annunci negli ultimi 100 eventi per non ripetersi. */
      const annunci = [...daAnnunciare.map((ev) => ev.id), ...(account.annunci || [])].slice(0, 100);
      await salvaAccountGoogle(env, mxid, { ...account, annunci });
      avvisi.push(mxid);
    } catch (e) {
      /* Un utente in errore non blocca gli altri. */
    }
  }
  return avvisi;
}

/* ─── Elimina chat per TUTTI (superadmin) ─────────────────────────────────
 * Lo swipe "Elimina" del client fa leave+forget: la chat sparisce solo per
 * chi la elimina. Il superadmin puo' invece CANCELLARE la stanza per tutti:
 * il bot (admin del server) fa il purge admin, che rimuove stanza e messaggi
 * dal database. La verifica del ruolo la fa il chiamante (server.js); qui
 * solo il purge. */
async function eliminaStanzaPerTutti(env, homeserver, roomId) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  const res = await richiestaJson(
    new URL('/_synapse/admin/v1/rooms/' + encodeURIComponent(roomId) + '?purge=true', homeserver).toString(),
    { method: 'DELETE', headers: botHeaders(env), timeoutMs: 30000 },
    '{}'
  );
  if (!res.ok) return { ok: false, motivo: 'purge', status: res.status };
  return { ok: true, kicked: (res.json && res.json.kicked_users) || [] };
}

module.exports = {
  RUOLI,
  TIPO_EVENTO_RUOLO,
  NOME_UTENTE_RE,
  NOME_UTENTE_MAX,
  AZIENDA_MAX,
  normalizzaUtente,
  normalizzaAzienda,
  localpartDi,
  fusioneContatti,
  listaFondazione,
  aliasRegistro,
  registroDaEventi,
  MESSAGGI_BENVENUTO,
  nomePersonaDaMxid,
  benvenutoNuovoUtente,
  entraBotSeAssente,
  MENU_AIUTO,
  corpoMenuAiuto,
  rispostaAiutoTesto,
  rispondiAiuto,
  preparaComunicazioni,
  avvisaAgente,
  parseMxc,
  scaricaMedia,
  ALIAS_COMUNICAZIONI,
  TIPO_EVENTO_AUDIT,
  scriviAudit,
  auditNuovoDispositivo,
  esterniScaduti,
  scorporaEsterniScaduti,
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
  eliminaStanzaPerTutti,
  kpiAziendali,
  leggiFaseTavolo,
  kpiDaStanze,
  googleConfigurato,
  collegaGoogle,
  googleCompletaCollegamento,
  statoGoogle,
  scollegaGoogle,
  eventiDaAnnunciare,
  rigaEvento,
  avvisiCalendarioGoogle,
  chiaveGoogle,
  cifraTesto,
  decifraTesto,
  GOOGLE_CALLBACK_PATH: CALLBACK_GOOGLE,
  resetCacheTest: () => { registroCache = null; statCache = null; botCache = null; kpiCache = null; }
};
