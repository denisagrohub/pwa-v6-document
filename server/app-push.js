/* Notifiche a app chiusa (Web Push) — Lotto G push.
 *
 * Architettura (tutta interna, nessun costo extra):
 *  1. La PWA si iscrive a Web Push (PushManager + chiave VAPID della nostra API)
 *     e manda l'abbonamento a POST /api/chat/push/registra.
 *  2. L'API salva l'abbonamento nell'account_data Matrix dell'utente
 *     (via admin API: sopravvive ai riavvii, vive nel DB, zero infrastruttura).
 *  3. L'API registra sul Synapse un "pusher" col token dell'utente: da quel
 *     momento il homeserver, a ogni nuovo messaggio, chiama la nostra
 *     Push Gateway: POST /_matrix/push/v1/notify (stesso servizio API).
 *  4. La gateway ritrova gli abbonamenti dell'utente e spinge la notifica
 *     con Web Push: il telefono la mostra anche a app chiusa, col suono
 *     di sistema. Le notifiche in-page (Lotto F) restano come erano.
 */
'use strict';

const https = require('https');

/* web-push fa tutto il lavoro criptografico di Web Push (VAPID + cifratura).
 * Richiesto pigramente: se manca la dipendenza l'app continua a girare,
 * solo le notifiche push restano disattive. */
let webpush = null;
try {
  webpush = require('web-push');
} catch (_) {
  webpush = null;
}

const TIPO_ACCOUNT_DATA = 'it.v6.push';
const APP_ID = 'it.v6.chat';
const MAX_SOTTOSCRIZIONI = 5;

/* ------------------------------------------------------------------ */
/* HTTP helper (stesso stile di app-chat.js)                          */
/* ------------------------------------------------------------------ */

function richiestaJson(url, options, body) {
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

/* ------------------------------------------------------------------ */
/* Pure: validazione e fusione abbonamenti (testabili offline)        */
/* ------------------------------------------------------------------ */

/* Un abbonamento Web Push valido ha un endpoint https e le due chiavi di
 * cifratura: se manca qualcosa lo scartiamo (null) invece di mandare in
 * errore l'intera registrazione. */
function pulisciSottoscrizione(sub) {
  if (!sub || typeof sub !== 'object') return null;
  const endpoint = String(sub.endpoint || '');
  const chiavi = sub.keys || {};
  if (!endpoint.startsWith('https://')) return null;
  if (typeof chiavi.p256dh !== 'string' || !chiavi.p256dh) return null;
  if (typeof chiavi.auth !== 'string' || !chiavi.auth) return null;
  return { endpoint, keys: { p256dh: chiavi.p256dh, auth: chiavi.auth } };
}

/* Unisce le vecchie sottoscrizioni con una nuova: niente doppioni per
 * endpoint (una risottoscrizione aggiorna, non duplica), massimo
 * MAX_SOTTOSCRIZIONI dispositivi (i piu' recenti vincono). */
function fondeSottoscrizioni(viste, nuova) {
  const lista = Array.isArray(viste) ? viste.filter(Boolean) : [];
  const senzaLaNuova = lista.filter((s) => s && s.endpoint !== nuova.endpoint);
  return [...senzaLaNuova, nuova].slice(-MAX_SOTTOSCRIZIONI);
}

/* Il payload JSON che viaggia dentro la notifica Web Push: piccolo,
 * con tutto cio' che serve al service worker per mostrarla e per aprire
 * la chat giusta al tocco. */
function payloadNotifica(evento, nomeStanza) {
  const mittente = String((evento && evento.sender) || '').replace(/^@/, '').split(':')[0] || 'Messaggio';
  const testo = String((evento && evento.content && evento.content.body) || 'Nuovo messaggio');
  /* Un solo rigo: il resto lo taglia il sistema operativo. */
  const corto = testo.length > 140 ? testo.slice(0, 137) + '...' : testo;
  return {
    titolo: nomeStanza || mittente,
    testo: nomeStanza ? `${mittente}: ${corto}` : corto,
    roomId: String((evento && evento.room_id) || ''),
    eventId: String((evento && evento.event_id) || ''),
    mittente,
    ts: Date.now(),
  };
}

/* ------------------------------------------------------------------ */
/* VAPID                                                              */
/* ------------------------------------------------------------------ */

function chiaviVapid(env) {
  const pub = String(env.V6CHAT_VAPID_PUBLIC_KEY || '').trim();
  const priv = String(env.V6CHAT_VAPID_PRIVATE_KEY || '').trim();
  if (!pub || !priv) return null;
  return { publicKey: pub, privateKey: priv };
}

/* ------------------------------------------------------------------ */
/* Sottoscrizioni nell'account_data Matrix                            */
/* ------------------------------------------------------------------ */

function botHeaders(env) {
  return { Authorization: 'Bearer ' + String(env.V6CHAT_BOT_TOKEN || '') };
}

function homeserverDi(env) {
  return String(env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com').replace(/\/$/, '');
}

async function leggiSottoscrizioni(env, mxid) {
  const url = `${homeserverDi(env)}/_synapse/admin/v1/users/${encodeURIComponent(mxid)}/account_data/${TIPO_ACCOUNT_DATA}`;
  const r = await richiestaJson(url, { method: 'GET', headers: botHeaders(env) });
  if (!r.ok) return [];
  const disp = r.json && r.json.dispositivi;
  return Array.isArray(disp) ? disp.filter(Boolean) : [];
}

async function salvaSottoscrizioni(env, mxid, dispositivi) {
  const url = `${homeserverDi(env)}/_synapse/admin/v1/users/${encodeURIComponent(mxid)}/account_data/${TIPO_ACCOUNT_DATA}`;
  const corpo = JSON.stringify({ dispositivi, ts: Date.now() });
  const r = await richiestaJson(url, { method: 'PUT', headers: { ...botHeaders(env), 'Content-Type': 'application/json' } }, corpo);
  return r.ok;
}

/* ------------------------------------------------------------------ */
/* Pusher sul Synapse                                                 */
/* ------------------------------------------------------------------ */

/* L'URL della nostra gateway che Synapse dovra' chiamare. */
function urlGateway(env) {
  return String(env.V6CHAT_PUSH_GATEWAY_URL || 'https://v6-document-api.onrender.com/_matrix/push/v1/notify').trim();
}

/* Registra il pusher col token dell'utente: e' Synapse che decide quando
 * chiamare la gateway (a ogni messaggio per lui). pushkey = mxid cosi' la
 * gateway sa subito chi avvisare senza lookup. */
async function registraPusher(env, accessToken, mxid, nomeDispositivo) {
  const corpo = JSON.stringify({
    pushkey: mxid,
    kind: 'http',
    app_id: APP_ID,
    app_display_name: 'V6 Chat',
    device_display_name: String(nomeDispositivo || 'V6 Chat').slice(0, 60),
    profile_tag: 'v6',
    lang: 'it',
    data: { url: urlGateway(env), format: 'event_id_only' },
  });
  const r = await richiestaJson(`${homeserverDi(env)}/_matrix/client/v3/pushers/set`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
  }, corpo);
  return r.ok ? { ok: true } : { ok: false, motivo: r.json && r.json.errcode ? r.json.errcode : 'pusher' };
}

/* Rimuove il pusher (kind: null = cancellazione, spec Matrix). */
async function rimuoviPusher(env, accessToken, mxid) {
  const corpo = JSON.stringify({
    pushkey: mxid,
    kind: null,
    app_id: APP_ID,
    app_display_name: 'V6 Chat',
    device_display_name: 'V6 Chat',
    profile_tag: 'v6',
    lang: 'it',
    data: { url: urlGateway(env), format: 'event_id_only' },
  });
  const r = await richiestaJson(`${homeserverDi(env)}/_matrix/client/v3/pushers/set`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
  }, corpo);
  return r.ok;
}

/* ------------------------------------------------------------------ */
/* Registrazione / disattivazione (chiamate dalle rotte API)          */
/* ------------------------------------------------------------------ */

async function registraPush(env, token, sottoscrizione, nomeDispositivo) {
  const chat = require('./app-chat.js');
  const hs = homeserverDi(env);
  const chk = await chat.verificaTokenMatrix(hs, token);
  if (!chk || !chk.ok) return { ok: false, motivo: 'token' };
  if (!webpush) return { ok: false, motivo: 'dipendenza' };
  if (!chiaviVapid(env)) return { ok: false, motivo: 'vapid' };
  const sub = pulisciSottoscrizione(sottoscrizione);
  if (!sub) return { ok: false, motivo: 'sottoscrizione' };

  /* 1. abbonamento nell'account_data (merge per endpoint, max 5) */
  const viste = await leggiSottoscrizioni(env, chk.utente);
  const dispositivi = fondeSottoscrizioni(viste, sub);
  const salvato = await salvaSottoscrizioni(env, chk.utente, dispositivi);
  if (!salvato) return { ok: false, motivo: 'salvataggio' };

  /* 2. pusher sul Synapse: da qui in poi il server ci chiama a ogni messaggio */
  const pusher = await registraPusher(env, token, chk.utente, nomeDispositivo);
  if (!pusher.ok) return pusher;

  return { ok: true, utente: chk.utente, dispositivi: dispositivi.length };
}

async function disattivaPush(env, token) {
  const chat = require('./app-chat.js');
  const hs = homeserverDi(env);
  const chk = await chat.verificaTokenMatrix(hs, token);
  if (!chk || !chk.ok) return { ok: false, motivo: 'token' };
  await salvaSottoscrizioni(env, chk.utente, []);
  const via = await rimuoviPusher(env, token, chk.utente);
  return { ok: true, pusher: via };
}

/* ------------------------------------------------------------------ */
/* Push Gateway Matrix: POST /_matrix/push/v1/notify                  */
/* ------------------------------------------------------------------ */

/* Preleva l'evento citato dalla notifica (formato event_id_only: Synapse
 * ci manda solo gli id) per costruire un testo leggibile. */
async function leggiEvento(env, eventId) {
  const url = `${homeserverDi(env)}/_synapse/admin/v1/events/${encodeURIComponent(eventId)}`;
  const r = await richiestaJson(url, { method: 'GET', headers: botHeaders(env) });
  return r.ok ? r.json : null;
}

/* Nome della stanza via client API col bot; se il bot non c'e' (es. DM fra
 * due agenti) usiamo il mittente come titolo. */
async function leggiNomeStanza(env, roomId) {
  if (!roomId) return '';
  const url = `${homeserverDi(env)}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.name`;
  const r = await richiestaJson(url, { method: 'GET', headers: botHeaders(env) });
  return r.ok && r.json && r.json.name ? String(r.json.name) : '';
}

/* Un invito pieno (message sent) e' una notifica; gli eventi rumorosi
 * (membership, typing) non generano suoni. */
function notificaRilevante(notifica) {
  if (!notifica || typeof notifica !== 'object') return false;
  if (notifica.prio === 'low') return false;
  const ev = notifica.event || {};
  return Boolean(ev.event_id) && ev.type === 'm.room.message';
}

/* Entry point della gateway: risponde sempre 200 con {rejected: []} come
 * vuole la spec, anche in caso di errore interno (Synapse riprovera' lui). */
async function gestisciNotify(env, corpo) {
  const notifica = corpo && corpo.notification;
  if (!notificaRilevante(notifica)) return { rejected: [] };
  if (!webpush || !chiaviVapid(env)) return { rejected: [] };

  const devices = Array.isArray(notifica.devices) ? notifica.devices : [];
  const eventId = String((notifica.event && notifica.event.event_id) || '');
  const roomId = String((notifica.event && notifica.event.room_id) || '');

  const evento = eventId ? await leggiEvento(env, eventId) : null;
  if (!evento) return { rejected: [] };
  const nomeStanza = await leggiNomeStanza(env, roomId);
  const payload = JSON.stringify(payloadNotifica(evento, nomeStanza));

  /* Un pushkey = un utente: rammentiamo che pushkey l'abbiamo messo noi
   * uguale all'mxid in registraPusher. */
  const viste = new Set();
  for (const d of devices) {
    const mxid = String((d && d.pushkey) || '');
    if (!mxid || viste.has(mxid)) continue;
    viste.add(mxid);
    const sottoscrizioni = await leggiSottoscrizioni(env, mxid);
    const vive = [];
    for (const sub of sottoscrizioni) {
      const esito = await inviaWebPush(env, sub, payload);
      /* 404/410 = abbonamento morto (app disinstallata, browser pulito):
       * lo buttiamo via, gli altri restano. */
      if (esito === 'vivo') vive.push(sub);
    }
    if (vive.length !== sottoscrizioni.length) {
      await salvaSottoscrizioni(env, mxid, vive);
    }
  }
  return { rejected: [] };
}

/* Manda un Web Push e riassume l'esito: 'vivo' (consegnato o temporaneo),
 * 'morto' (abbonamento da buttare). Mai throw. */
async function inviaWebPush(env, sub, payload) {
  const pulita = pulisciSottoscrizione(sub);
  if (!pulita || !webpush) return 'vivo';
  try {
    await webpush.sendNotification(
      { endpoint: pulita.endpoint, keys: pulita.keys },
      payload,
      { vapidDetails: { ...chiaviVapid(env), subject: 'mailto:info@v6impresa.it' } }
    );
    return 'vivo';
  } catch (e) {
    const stato = e && e.statusCode;
    if (stato === 404 || stato === 410) return 'morto';
    return 'vivo';
  }
}

/* ------------------------------------------------------------------ */
/* Diagnostica                                                        */
/* ------------------------------------------------------------------ */

/* Stato del sistema push per la rotta /api/chat/push/chiave (e per i test). */
function statoPush(env) {
  return {
    attivo: Boolean(webpush && chiaviVapid(env)),
    chiavePubblica: chiaviVapid(env) ? chiaviVapid(env).publicKey : '',
    gateway: urlGateway(env),
  };
}

/* Genera una coppia di chiavi VAPID (una tantum: da mettere nelle env). */
function generaChiaviVapid() {
  if (!webpush) return null;
  return webpush.generateVAPIDKeys();
}

module.exports = {
  TIPO_ACCOUNT_DATA,
  APP_ID,
  MAX_SOTTOSCRIZIONI,
  pulisciSottoscrizione,
  fondeSottoscrizioni,
  payloadNotifica,
  notificaRilevante,
  chiaviVapid,
  leggiSottoscrizioni,
  registraPush,
  disattivaPush,
  gestisciNotify,
  inviaWebPush,
  statoPush,
  generaChiaviVapid,
  urlGateway,
};
