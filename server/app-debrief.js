/* Debrief di chat V6 (chat agenti): il bot prepara il riassunto della
 * discussione. Tre gate decidono quando serve un debrief:
 *   1. discussione ricca (tanti messaggi senza debrief) — la soglia la applica
 *      il client mostrando il banner, il server genera il debrief;
 *   2. aggiornamento — se esiste gia' un debrief, il nuovo e' una versione
 *      aggiornata che evidenzia cosa e' cambiato (l'AI riceve il precedente);
 *   3. call — l'agente avvia una call e quando la termina il bot lo annuncia:
 *      e' il momento del debrief con le decisioni prese.
 * La bozza la scrive un'AI (API Mistral, env MISTRAL_API_KEY): senza chiave
 * l'endpoint risponde ai_non_configurata e l'agente scrive il debrief a mano
 * (il client lo pubblica come debrief manuale). Tutto fail-open, mai reject.
 */

const chatMod = require('./app-chat.js');

const MSGTYPE_DEBRIEF = 'it.v6.debrief';
const MSGTYPE_CALL = 'it.v6.call';
const MISTRALE_URL = 'https://api.mistral.ai/v1/chat/completions';
const MODELLO = 'mistral-small-latest';
const TRANSCRIPT_LIMITE = 300;

function nomeDaUtente(u) {
  const locale = String(u || '').split(':')[0].replace(/^@/, '');
  return locale.replace(/[._-]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) || u;
}

/* Legge i messaggi della stanza col token del bot (il bot deve esserci stato
 * invitato: l'app lo fa in automatico per le chat che crea). Restituisce la
 * conversazione dal piu' vecchio al piu' recente. */
async function leggiTranscript(env, homeserver, roomId) {
  if (!env.V6CHAT_BOT_TOKEN) return { ok: false, motivo: 'bot_non_configurato' };
  const url =
    homeserver.replace(/\/$/, '') +
    '/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) +
    '/messages?dir=b&limit=' + TRANSCRIPT_LIMITE +
    '&filter=' + encodeURIComponent(JSON.stringify({ types: ['m.room.message'] }));
  const res = await chatMod.richiestaJson(url, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + env.V6CHAT_BOT_TOKEN }
  });
  if (!res.ok) {
    if (res.status === 403) return { ok: false, motivo: 'bot_assente' };
    return { ok: false, motivo: 'lettura' };
  }
  const chunk = Array.isArray(res.json && res.json.chunk) ? res.json.chunk : [];
  const messaggi = [];
  for (const ev of chunk) {
    const msgtype = ev && ev.content && ev.content.msgtype;
    if (msgtype !== 'm.text' && msgtype !== MSGTYPE_DEBRIEF && msgtype !== MSGTYPE_CALL) continue;
    messaggi.push({
      da: ev.sender || '',
      tipo: msgtype === 'm.text' ? 'normale' : msgtype === MSGTYPE_DEBRIEF ? 'debrief' : 'call',
      versione: (ev.content && ev.content.versione) || null,
      testo: String((ev.content && ev.content.body) || ''),
      ts: ev.origin_server_ts || 0
    });
  }
  messaggi.reverse();
  return { ok: true, messaggi };
}

/* L'ultimo debrief pubblicato in chat: e' la base della versione aggiornata. */
function ultimoDebrief(messaggi) {
  for (let i = messaggi.length - 1; i >= 0; i--) {
    if (messaggi[i].tipo === 'debrief') return { indice: i, versione: messaggi[i].versione || 1, testo: messaggi[i].testo };
  }
  return null;
}

function contaDebrief(messaggi) {
  return messaggi.filter((m) => m.tipo === 'debrief').length;
}

/* Righe "Nome: testo" della conversazione utile: per l'aggiornamento solo i
 * messaggi arrivati dopo l'ultimo debrief (i debrief stessi li escludiamo
 * per non far riassumere all'AI i propri riassunti). */
function righeConversazione(messaggi, daIndice) {
  const righe = [];
  for (let i = Math.max(0, daIndice || 0); i < messaggi.length; i++) {
    const m = messaggi[i];
    if (m.tipo === 'debrief') continue;
    if (m.tipo === 'call') {
      righe.push('[' + m.testo + ']');
      continue;
    }
    righe.push(nomeDaUtente(m.da) + ': ' + m.testo);
  }
  return righe.join('\n');
}

function promptDebrief(righe, precedente, versione) {
  const sistema =
    "Sei l'assistente V6 di V6 Impresa: prepari debrief concisi e professionali delle " +
    'discussioni di lavoro in chat per una rete di agenti. Scrivi in italiano, tono aziendale, ' +
    'senza formule di cortesia. Struttura obbligatoria, una sezione per riga: ' +
    "'Contesto:', 'Decisioni:', 'Azioni:' (una per riga, con il nome di chi se ne occupa se " +
    "deducibile), 'Aperti:' solo se ci sono punti sospesi. Massimo 200 parole. " +
    'Non inventare fatti che non sono nella conversazione.';
  if (precedente) {
    const utente =
      'Il debrief precedente di questa chat (versione ' + (versione - 1) + ") e':\n\n" +
      precedente +
      '\n\nSono arrivati questi nuovi messaggi da allora:\n\n' +
      righe +
      '\n\nPrepara il debrief AGGIORNATO (versione ' + versione +
      "): parti dalla struttura del precedente e mostra chiaramente cosa e' cambiato " +
      '(nuove decisioni, azioni completate, nuovi punti aperti). Inizia con "Aggiornamento del debrief:".';
    return [{ role: 'system', content: sistema }, { role: 'user', content: utente }];
  }
  const utente =
    'Questi sono i messaggi della chat:\n\n' +
    righe +
    '\n\nPrepara il debrief (versione ' + versione + ') della discussione.';
  return [{ role: 'system', content: sistema }, { role: 'user', content: utente }];
}

async function chiamataMistrale(env, messaggi) {
  if (!env.MISTRAL_API_KEY) return null;
  const res = await chatMod.richiestaJson(
    MISTRALE_URL,
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.MISTRAL_API_KEY,
        'Content-Type': 'application/json'
      },
      timeoutMs: 30000
    },
    JSON.stringify({ model: MODELLO, messages: messaggi, temperature: 0.3, max_tokens: 600 })
  );
  if (!res.ok || !res.json || !Array.isArray(res.json.choices) || !res.json.choices[0]) return null;
  const testo = res.json.choices[0].message && res.json.choices[0].message.content;
  return typeof testo === 'string' && testo.trim() ? testo.trim() : null;
}

async function inviaMessaggioBot(env, homeserver, roomId, content) {
  const txn = 'v6debrief-' + Date.now() + '-' + Math.floor(Math.random() * 100000);
  const url =
    homeserver.replace(/\/$/, '') +
    '/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) +
    '/send/m.room.message/' + encodeURIComponent(txn);
  return chatMod.richiestaJson(url, {
    method: 'PUT',
    headers: { Authorization: 'Bearer ' + env.V6CHAT_BOT_TOKEN, 'Content-Type': 'application/json' }
  }, JSON.stringify(content));
}

/* Il richiedente deve essere dentro la chat: lo verifichiamo col SUO token
 * (joined_rooms), non fidandoci del roomId dichiarato. */
async function verificaPartecipante(env, homeserver, token, roomId) {
  const url = homeserver.replace(/\/$/, '') + '/_matrix/client/v3/joined_rooms';
  const res = await chatMod.richiestaJson(url, { method: 'GET', headers: { Authorization: 'Bearer ' + token } });
  const stanze = res.ok && res.json && Array.isArray(res.json.joined_rooms) ? res.json.joined_rooms : null;
  return !!stanze && stanze.indexOf(roomId) !== -1;
}

/* Crea (o aggiorna) il debrief della chat: transcript → AI → messaggio del
 * bot in chat. Ritorna sempre {ok} senza mai lanciare. */
async function creaDebrief(env, homeserver, tokenRichiedente, roomId) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const lettura = await leggiTranscript(env, homeserver, roomId);
  if (!lettura.ok) return lettura;
  if (!lettura.messaggi.length) return { ok: false, motivo: 'vuota' };

  const versione = contaDebrief(lettura.messaggi) + 1;
  const ultimo = ultimoDebrief(lettura.messaggi);
  const aggiornamento = !!(ultimo && lettura.messaggi.slice(ultimo.indice + 1).some((m) => m.tipo === 'normale'));
  if (ultimo && !aggiornamento) return { ok: false, motivo: 'giornata', versione: ultimo.versione };

  const righe = righeConversazione(lettura.messaggi, aggiornamento && ultimo ? ultimo.indice + 1 : 0);
  if (!righe.trim()) return { ok: false, motivo: 'vuota' };

  const testo = await chiamataMistrale(env, promptDebrief(righe, aggiornamento ? ultimo.testo : null, versione));
  if (!testo) return { ok: false, motivo: 'ai_non_configurata', versione };

  const inviato = await inviaMessaggioBot(env, homeserver, roomId, {
    msgtype: MSGTYPE_DEBRIEF,
    body: testo,
    versione,
    aggiornamento
  });
  if (!inviato.ok) return { ok: false, motivo: 'invio' };
  return { ok: true, versione, aggiornamento, testo };
}

/* Il bot annuncia la call in chat (avviata con link Meet, o terminata: e' il
 * momento del debrief). */
async function registraCall(env, homeserver, tokenRichiedente, roomId, azione, link) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const chi = nomeDaUtente(tokenRichiedente);
  const body =
    azione === 'avviata'
      ? '📞 Call avviata da ' + chi + (link ? ' \u2014 ' + link : '') + '. Buon lavoro: alla fine la chat vi chiede il debrief.'
      : '📞 Call terminata (' + chi + '): buon momento per il debrief con le decisioni prese.';
  const inviato = await inviaMessaggioBot(env, homeserver, roomId, {
    msgtype: MSGTYPE_CALL,
    body,
    azione: azione === 'avviata' ? 'avviata' : 'terminata'
  });
  if (!inviato.ok) return { ok: false, motivo: inviato.status === 403 ? 'bot_assente' : 'invio' };
  return { ok: true };
}

module.exports = {
  MSGTYPE_DEBRIEF,
  MSGTYPE_CALL,
  TRANSCRIPT_LIMITE,
  nomeDaUtente,
  leggiTranscript,
  ultimoDebrief,
  contaDebrief,
  righeConversazione,
  promptDebrief,
  chiamataMistrale,
  inviaMessaggioBot,
  verificaPartecipante,
  creaDebrief,
  registraCall
};
