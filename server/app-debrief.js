/* Debrief di chat V6 (chat agenti): il bot prepara il riassunto della
 * discussione. Tre gate decidono quando serve un debrief:
 *   1. discussione ricca (tanti messaggi senza debrief) — la soglia la applica
 *      il client mostrando il banner, il server genera il debrief;
 *   2. aggiornamento — se esiste gia' un debrief, il nuovo e' una versione
 *      aggiornata che evidenzia cosa e' cambiato (l'AI riceve il precedente);
 *   3. call — l'agente avvia una call e quando la termina il bot lo annuncia:
 *      e' il momento del debrief con le decisioni prese.
 * La bozza la scrive un'AI (provider plugabile: Groq con GROQ_API_KEY,
 * altrimenti Mistral con MISTRAL_API_KEY): senza chiave l'endpoint risponde
 * ai_non_configurata e l'agente scrive il debrief a mano (il client lo
 * pubblica come debrief manuale). Tutto fail-open, mai reject.
 */

const chatMod = require('./app-chat.js');

const MSGTYPE_DEBRIEF = 'it.v6.debrief';
const MSGTYPE_CALL = 'it.v6.call';
const TIPO_STATO_CALL = 'it.v6.call.programmata';
/* Configurazione AI per reparto (superadmin, dall'app): evento di stato nel
 * registro, state_key = nome reparto (o 'default'). Persistente su Synapse. */
const TIPO_EVENTO_AI = 'it.v6.chat.ai';
const TIPO_EVENTO_RUOLO = 'it.v6.chat.ruolo';
const TIPO_STATO_MSG = 'it.v6.msg.programmato';
const MISTRALE_URL = 'https://api.mistral.ai/v1/chat/completions';
const MODELLO = 'mistral-small-latest';
/* Groq (endpoint OpenAI-compatibile, free tier): il primo provider
 * controllato, Mistral resta la via di riserva. GROQ_MODEL cambia modello.
 * Default aggiornato: llama-3.3-70b-versatile e' stato ritirato da Groq
 * (verificato dal vivo: ora l'elenco offre gpt-oss e qwen). */
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODELLO = 'openai/gpt-oss-120b';
const TRANSCRIPT_LIMITE = 300;
/* Il bot ricorda il debrief mezz'ora dopo la fine della call programmata. */
const PROMEMORIA_DOPO_MS = 30 * 60 * 1000;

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
  let res = await chatMod.richiestaJson(url, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + env.V6CHAT_BOT_TOKEN }
  });
  /* Auto-guarigione: se il bot non e' nella stanza lo fa entrare (invito +
   * admin join) e riprova: copre le chat vecchie e i tavoli. */
  if (!res.ok && res.status === 403 && (await chatMod.entraBotSeAssente(env, roomId))) {
    res = await chatMod.richiestaJson(url, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + env.V6CHAT_BOT_TOKEN }
    });
  }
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
      ts: ev.origin_server_ts || 0,
      richiestaDa: (ev.content && ev.content.da) || ''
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

/* Configurazione AI attiva (o null): chiave, url e modello del provider.
 * E' il fallback ambientale: la scelta per reparto (registro) vince sopra. */
function configAi(env) {
  if (env.GROQ_API_KEY) {
    return { nome: 'groq', url: GROQ_URL, chiave: env.GROQ_API_KEY, model: env.GROQ_MODEL || GROQ_MODELLO };
  }
  if (env.MISTRAL_API_KEY) {
    return { nome: 'mistral', url: MISTRALE_URL, chiave: env.MISTRAL_API_KEY, model: MODELLO };
  }
  return null;
}

/* Legge le configurazioni AI per reparto dal registro: reparto ->
 * {provider, key, model}. Fail-open: senza registro restituisce null. */
async function leggiConfigAi(env) {
  if (!env.V6CHAT_BOT_TOKEN) return null;
  const registro = await chatMod.trovaStanzaRegistro(env);
  if (!registro) return null;
  const stato = await statoStanza(env, env.V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com', registro);
  if (!stato) return null;
  const mappa = new Map();
  for (const ev of stato) {
    if (!ev || ev.type !== TIPO_EVENTO_AI || !ev.state_key || !ev.content) continue;
    const provider = ev.content.provider === 'mistral' ? 'mistral' : 'groq';
    mappa.set(ev.state_key, {
      provider,
      key: String(ev.content.key || ''),
      model: String(ev.content.model || '')
    });
  }
  return mappa;
}

/* Risolve l'AI per una chat: config del reparto, poi 'default', poi le env.
 * La chiave vuota nella config significa "usa la chiave di env di quel
 * provider" (il superadmin sceglie il motore senza incollare la chiave). */
async function aiAttiva(env, homeserver, reparto) {
  const r = String(reparto || '').trim();
  const configurazioni = await leggiConfigAi(env);
  if (configurazioni) {
    const specifica = r && configurazioni.get(r);
    const base = configurazioni.get('default');
    for (const c of [specifica, base]) {
      if (!c) continue;
      const envKey = c.provider === 'mistral' ? env.MISTRAL_API_KEY : env.GROQ_API_KEY;
      const chiave = c.key || envKey;
      if (!chiave) continue;
      const url = c.provider === 'mistral' ? MISTRALE_URL : GROQ_URL;
      const model = c.model || (c.provider === 'mistral' ? MODELLO : GROQ_MODELLO);
      return { nome: c.provider, url, chiave, model };
    }
  }
  return configAi(env);
}

async function chiamataMistrale(env, messaggi, aiPreparata) {
  const ai = aiPreparata || (await aiAttiva(env, null, ''));
  if (!ai) return null;
  const res = await chatMod.richiestaJson(
    ai.url,
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + ai.chiave,
        'Content-Type': 'application/json'
      },
      timeoutMs: 30000
    },
    JSON.stringify({ model: ai.model, messages: messaggi, temperature: 0.3, max_tokens: 600 })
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

/* Riassunto AI "cosa mi sono perso": il bot rilegge la conversazione e posta
 * in chat un riassunto breve (decisioni, impegni, questioni aperte). Usa la
 * stessa AI del debrief (config per reparto/default nel registro). */
async function riassuntoChat(env, homeserver, tokenRichiedente, roomId, utente) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const lettura = await leggiTranscript(env, homeserver, roomId);
  if (!lettura.ok) return { ok: false, motivo: lettura.motivo };
  const normali = lettura.messaggi.filter((m) => m.tipo === 'normale');
  if (normali.length < 3) return { ok: false, motivo: 'pochi_messaggi' };
  const conversazione = normali.slice(-150).map((m) => nomeDaUtente(m.da) + ': ' + m.testo).join('\n');
  const prompt =
    "Sei l'assistente di V6 Chat, app di messaggistica di lavoro. Riassumi la conversazione seguente in italiano per " +
    nomeDaUtente(utente) +
    " che deve riprendere il filo. Massimo 8 punti che iniziano con \"•\": decisioni prese, impegni con nomi e scadenze, questioni aperte. Niente introduzioni. " +
    "Se non c'è nulla di rilevante scrivi solo \"Nessuna novità rilevante\".\n\nConversazione:\n" +
    conversazione;
  const testo = await chiamataMistrale(env, [{ role: 'user', content: prompt }], null);
  if (!testo) return { ok: false, motivo: 'ai_offline' };
  const corpo = '📋 Riassunto della chat (bot V6):\n\n' + testo;
  const inviato = await inviaMessaggioBot(env, homeserver, roomId, { msgtype: 'm.text', body: corpo });
  if (!inviato.ok) return { ok: false, motivo: 'invio' };
  return { ok: true, testo: corpo };
}

/* Crea (o aggiorna) il debrief della chat: transcript → AI → messaggio del
 * bot in chat. Ritorna sempre {ok} senza mai lanciare. */
async function creaDebrief(env, homeserver, tokenRichiedente, roomId, reparto, richiedente) {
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

  /* L'AI la decide il reparto (config del superadmin nel registro): la chat
   * eredita il reparto di chi la chiede. */
  const ai = await aiAttiva(env, homeserver, reparto);
  const testo = await chiamataMistrale(env, promptDebrief(righe, aggiornamento ? ultimo.testo : null, versione), ai);
  if (!testo) return { ok: false, motivo: 'ai_non_configurata', versione };

  const inviato = await inviaMessaggioBot(env, homeserver, roomId, {
    msgtype: MSGTYPE_DEBRIEF,
    body: testo,
    versione,
    aggiornamento,
    /* Chi ha chiuso l'attivita': serve al certificato per la prima firma. */
    da: richiedente || ''
  });
  if (!inviato.ok) return { ok: false, motivo: 'invio' };
  return { ok: true, versione, aggiornamento, testo };
}

/* Il bot annuncia la call in chat (avviata con link Meet, o terminata: e' il
 * momento del debrief). */
async function registraCall(env, homeserver, tokenRichiedente, roomId, azione, link, utente) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const chi = nomeDaUtente(utente || tokenRichiedente);
  const body =
    azione === 'avviata'
      ? '📞 Call avviata da ' + chi + (link ? ' \u2014 ' + link : '') + '. Buon lavoro: alla fine la chat vi chiede il debrief.'
      : '📞 Call terminata (' + chi + '): buon momento per il debrief con le decisioni prese.';
  /* Il bot entra nella stanza se non c'e': l'annuncio e' un messaggio, e
   * dopo il join forzato puo' scriverlo anche nelle stanze piu' vecchie. */
  await chatMod.entraBotSeAssente(env, roomId);
  let inviato = await inviaMessaggioBot(env, homeserver, roomId, {
    msgtype: MSGTYPE_CALL,
    body,
    azione: azione === 'avviata' ? 'avviata' : 'terminata'
  });
  if (!inviato.ok && inviato.status === 403 && (await chatMod.entraBotSeAssente(env, roomId))) {
    inviato = await inviaMessaggioBot(env, homeserver, roomId, {
      msgtype: MSGTYPE_CALL,
      body,
      azione: azione === 'avviata' ? 'avviata' : 'terminata'
    });
  }
  if (!inviato.ok) return { ok: false, motivo: inviato.status === 403 ? 'bot_assente' : 'invio' };
  return { ok: true };
}

/* Legge lo stato completo di una stanza col token del bot. */
async function statoStanza(env, homeserver, roomId) {
  if (!env.V6CHAT_BOT_TOKEN) return null;
  const url =
    homeserver.replace(/\/$/, '') +
    '/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) + '/state';
  const res = await chatMod.richiestaJson(url, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + env.V6CHAT_BOT_TOKEN }
  });
  return res.ok && Array.isArray(res.json) ? res.json : null;
}

/* Call programmata: il bot la annuncia in chat e la registra come evento di
 * stato DUE volte: nella chat (il documento della call) e nella stanza-registro
 * (e' da li' che lo sweeper la trova per il promemoria, anche dopo un riavvio
 * del servizio: Synapse ha il disco persistente). */
async function salvaCall(env, homeserver, tokenRichiedente, roomId, call, utente) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  const titolo = String((call && call.titolo) || '').trim().slice(0, 120);
  const inizio = Number(call && call.inizio);
  const fine = Number(call && call.fine);
  const partecipanti = Array.isArray(call && call.partecipanti)
    ? call.partecipanti.map((p) => String(p || '').trim()).filter(Boolean).slice(0, 12)
    : [];
  if (!titolo) return { ok: false, motivo: 'titolo' };
  if (!Number.isFinite(inizio) || !Number.isFinite(fine) || fine <= inizio) return { ok: false, motivo: 'orario' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const chi = nomeDaUtente(utente || tokenRichiedente);
  const contenuto = {
    roomId,
    titolo,
    inizio,
    fine,
    partecipanti,
    note: String((call && call.note) || '').slice(0, 400),
    da: chi,
    stato: 'programmata',
    promemoria: false
  };
  const stateKey = 'call-' + inizio + '-' + Math.floor(Math.random() * 1000000);
  /* Il bot entra nella stanza se non c'e': senza join stato e annuncio
   * falliscono. */
  await chatMod.entraBotSeAssente(env, roomId);
  const inviato = await putStato(env, homeserver, roomId, TIPO_STATO_CALL, stateKey, contenuto);
  /* Copia nel registro per lo sweeper: fail-open se il registro non c'e'.
   * Se la scrittura in stanza fallisce (es. power level insufficiente per lo
   * stato) la copia nel registro basta: e' da li' che lo sweeper la legge. */
  const registro = await chatMod.trovaStanzaRegistro(env);
  if (registro) {
    await putStato(env, homeserver, registro, TIPO_STATO_CALL, stateKey, contenuto);
  }
  if (!inviato.ok && !registro) {
    return { ok: false, motivo: inviato.status === 403 ? 'bot_assente' : 'invio' };
  }
  const quando = new Date(inizio).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  await inviaMessaggioBot(env, homeserver, roomId, {
    msgtype: MSGTYPE_CALL,
    body:
      '\uD83D\uDCC5 Call programmata da ' + chi + ': "' + titolo + '" \u2014 ' + quando +
      (partecipanti.length ? ' \u2014 con ' + partecipanti.join(', ') : '') +
      '. Il bot ricorder\u00e0 il debrief mezz\u2019ora dopo la fine.',
    azione: 'programmata',
    callId: stateKey
  });
  return { ok: true, callId: stateKey };
}

async function putStato(env, homeserver, roomId, tipo, stateKey, content) {
  const url =
    homeserver.replace(/\/$/, '') +
    '/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) +
    '/state/' + encodeURIComponent(tipo) + '/' + encodeURIComponent(stateKey);
  return chatMod.richiestaJson(url, {
    method: 'PUT',
    headers: { Authorization: 'Bearer ' + env.V6CHAT_BOT_TOKEN, 'Content-Type': 'application/json' }
  }, JSON.stringify(content));
}

/* Sweeper dei promemoria: cerca nel registro le call scadute da almeno
 * PROMEMORIA_DOPO_MS senza promemoria, manda il promemoria in chat e marca
 * l'evento come evaso. Lo chiama il server a ogni health (throttato):
 * la precisione dipende dai ping, non e' al secondo. */
async function promemoriaCall(env, homeserver, ora) {
  const adesso = Number.isFinite(ora) ? ora : Date.now();
  if (!env.V6CHAT_BOT_TOKEN) return { ok: false, motivo: 'bot_non_configurato' };
  const registro = await chatMod.trovaStanzaRegistro(env);
  if (!registro) return { ok: true, inviate: 0 };
  const stato = await statoStanza(env, homeserver, registro);
  if (!stato) return { ok: true, inviate: 0 };
  const conAI = !!configAi(env);
  let inviate = 0;
  for (const ev of stato) {
    if (!ev || ev.type !== TIPO_STATO_CALL || !ev.content) continue;
    const c = ev.content;
    if (c.promemoria || !c.roomId || !Number.isFinite(c.fine)) continue;
    if (adesso < c.fine + PROMEMORIA_DOPO_MS) continue;
    const body = conAI
      ? '\u23F0 La call "' + c.titolo + '" \u00e8 finita: la chat vi propone di preparare il debrief.'
      : '\u23F0 La call "' + c.titolo + '" \u00e8 finita: ricordatevi di compilare il debrief (PDF compilabile dall app).';
    await inviaMessaggioBot(env, homeserver, c.roomId, {
      msgtype: MSGTYPE_CALL,
      body,
      azione: 'promemoria-debrief',
      callId: ev.state_key
    });
    await putStato(env, homeserver, registro, TIPO_STATO_CALL, ev.state_key, Object.assign({}, c, {
      promemoria: true,
      promemoriaTs: adesso
    }));
    inviate += 1;
  }
  return { ok: true, inviate };
}

/* Info sull'ultima call programmata di una chat (per l'intestazione del PDF). */
async function infoUltimaCall(env, homeserver, roomId) {
  const stato = await statoStanza(env, homeserver, roomId);
  if (!stato) return null;
  let ultima = null;
  for (const ev of stato) {
    if (ev && ev.type === TIPO_STATO_CALL && ev.content) {
      if (!ultima || (ev.content.inizio || 0) > (ultima.inizio || 0)) ultima = ev.content;
    }
  }
  return ultima;
}

/* Debrief compilabile (AcroForm) con pdf-lib: intestazione precompilata con
 * chat, call, data, partecipanti; campi vuoti Contesto/Decisioni/Azioni/
 * Aperti. Lo compila l'agente da telefono o PC, senza l'AI. */
function pdfDebriefSync(chatNome, call, compilatoIl, esportatoDa, valori) {
  let lib;
  try {
    lib = require('pdf-lib');
  } catch (_) {
    return { ok: false, motivo: 'pdf_lib' };
  }
  const { PDFDocument, StandardFonts, rgb } = lib;
  return PDFDocument.create().then(async (documento) => {
    const pagina = documento.addPage([595, 842]);
    const font = await documento.embedFont(StandardFonts.Helvetica);
    const fontBold = await documento.embedFont(StandardFonts.HelveticaBold);
    const scuro = rgb(0.12, 0.15, 0.25);
    const grigio = rgb(0.45, 0.47, 0.52);
    const y = 800;
    pagina.drawText('V6 Chat \u2014 Debrief della discussione', { x: 50, y, size: 16, font: fontBold, color: scuro });
    pagina.drawText('Chat: ' + (chatNome || 'Chat di lavoro'), { x: 50, y: y - 24, size: 10, font, color: scuro });
    pagina.drawText('Compilato il: ' + compilatoIl, { x: 50, y: y - 38, size: 10, font, color: grigio });
    let yc = y - 56;
    if (call) {
      const quando = new Date(call.inizio).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) +
        ' - ' + new Date(call.fine).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
      pagina.drawText('Call: ' + call.titolo + ' \u2014 ' + quando, { x: 50, y: yc, size: 10, font: fontBold, color: scuro });
      yc -= 14;
      pagina.drawText('Partecipanti: ' + ((call.partecipanti || []).join(', ') || '-'), { x: 50, y: yc, size: 10, font, color: scuro });
      yc -= 20;
    } else {
      yc -= 6;
    }
    const campi = [
      ['compilatoDa', 'Compilato da (nome e ruolo)'],
      ['contesto', 'Contesto: di cosa si parlava'],
      ['decisioni', 'Decisioni prese'],
      ['azioni', 'Azioni (una per riga, con chi le fa)'],
      ['aperti', 'Punti ancora aperti']
    ];
    const form = documento.getForm();
    for (const [nome, etichetta] of campi) {
      pagina.drawText(etichetta, { x: 50, y: yc, size: 10, font: fontBold, color: scuro });
      yc -= 14;
      const campo = form.createTextField(nome);
      /* Con i valori (debrief guidato) il documento esce gia' compilato. */
      campo.setText(String((valori && valori[nome]) || ''));
      campo.addToPage(pagina, { x: 50, y: yc - 78, width: 495, height: 78 });
      campo.enableMultiline();
      yc -= 96;
    }
    pagina.drawText('Debrief V6 Chat \u2014 la versione compilata resta nel documento della trattativa', { x: 50, y: 40, size: 8, font, color: grigio });
    filigranaPdf(documento, 'Riservato \u2014 generato per ' + (esportatoDa ? nomeDaUtente(esportatoDa) : 'utente V6') + ' il ' + compilatoIl, font);
    const bytes = await documento.save();
    return { ok: true, bytes: Buffer.from(bytes) };
  });
}

async function pdfDebrief(env, homeserver, tokenRichiedente, roomId, esportatoDa) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const stato = await statoStanza(env, homeserver, roomId);
  let chatNome = '';
  if (stato) {
    for (const ev of stato) {
      if (ev && ev.type === 'm.room.name' && ev.content && ev.content.name) chatNome = ev.content.name;
    }
  }
  const call = await infoUltimaCall(env, homeserver, roomId);
  const compilatoIl = new Date().toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return pdfDebriefSync(chatNome, call, compilatoIl, esportatoDa);
}

/* Calendario V6: le call programmate del registro che riguardano l'utente
 * (creatore o partecipante), ognuna con il suo ID di registro (state_key).
 * Il superadmin vede tutte. E' il calendario in-app che affianca quello
 * personale (il link Google resta una comodita', la fonte verita' e' qui). */
async function calendario(env, homeserver, utente, vedeTutto) {
  if (!env.V6CHAT_BOT_TOKEN) return { ok: false, motivo: 'bot_non_configurato' };
  if (!utente) return { ok: false, motivo: 'utente' };
  const registro = await chatMod.trovaStanzaRegistro(env);
  if (!registro) return { ok: true, call: [] };
  const stato = await statoStanza(env, homeserver, registro);
  if (!stato) return { ok: true, call: [] };
  const call = [];
  for (const ev of stato) {
    if (!ev || ev.type !== TIPO_STATO_CALL || !ev.content) continue;
    const c = ev.content;
    const mia = c.da === utente || (Array.isArray(c.partecipanti) && c.partecipanti.indexOf(utente) !== -1);
    if (!mia && !vedeTutto) continue;
    call.push({
      callId: ev.state_key,
      roomId: c.roomId,
      titolo: c.titolo,
      inizio: c.inizio,
      fine: c.fine,
      partecipanti: Array.isArray(c.partecipanti) ? c.partecipanti : [],
      note: c.note || '',
      da: c.da || '',
      stato: c.stato || 'programmata',
      promemoria: !!c.promemoria
    });
  }
  call.sort((a, b) => (a.inizio || 0) - (b.inizio || 0));
  return { ok: true, call };
}

/* Salva la configurazione AI di un reparto nel registro (superadmin, dall'app).
 * provider vuoto = rimuovi la config del reparto (torna il default/env). */
async function salvaAiReparto(env, homeserver, reparto, provider, chiave, model, da) {
  const r = String(reparto || '').trim().slice(0, 60);
  const stateKey = r || 'default';
  if (!env.V6CHAT_BOT_TOKEN) return { ok: false, motivo: 'bot_non_configurato' };
  const registro = await chatMod.trovaStanzaRegistro(env);
  if (!registro) return { ok: false, motivo: 'registro' };
  const contenuto = provider
    ? { provider: provider === 'mistral' ? 'mistral' : 'groq', key: String(chiave || '').slice(0, 200), model: String(model || '').slice(0, 80), da: da || '', ts: Date.now() }
    : { provider: '', key: '', model: '', da: da || '', ts: Date.now() };
  const inviato = await putStato(env, homeserver, registro, TIPO_EVENTO_AI, stateKey, contenuto);
  if (!inviato.ok) return { ok: false, motivo: 'invio' };
  return { ok: true };
}

/* Messaggio programmato: conservato come evento di stato (chat + registro)
 * con l'ora di invio; lo sweeper lo invia in chat quando l'ora e' passata e
 * lo marca come evaso. Sender visibile: il bot (limite onesto dichiarato). */
async function salvaMessaggioProgrammato(env, homeserver, tokenRichiedente, roomId, testo, inviaAlle, utente) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  const body = String(testo || '').trim().slice(0, 3000);
  const quando = Number(inviaAlle);
  if (!body) return { ok: false, motivo: 'testo' };
  if (!Number.isFinite(quando) || quando < Date.now() - 60000) return { ok: false, motivo: 'orario' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const stateKey = 'msg-' + quando + '-' + Math.floor(Math.random() * 1000000);
  const contenuto = { roomId, testo: body, inviaAlle: quando, da: nomeDaUtente(utente || tokenRichiedente), inviato: false };
  const scritto = await putStato(env, homeserver, roomId, TIPO_STATO_MSG, stateKey, contenuto);
  if (!scritto.ok) return { ok: false, motivo: 'invio' };
  /* Copia nel registro: e' da li' che lo sweeper lo ritrova anche dopo un
   * riavvio (RAM volatile, disco Synapse persistente). */
  const registro = await chatMod.trovaStanzaRegistro(env);
  if (registro) {
    await putStato(env, homeserver, registro, TIPO_STATO_MSG, stateKey, contenuto);
  }
  return { ok: true, id: stateKey };
}

/* Sweeper dei messaggi programmati: come promemoriaCall, gira a ogni health
 * (throttato) e invia i messaggi arrivati a scadenza, poi li marca. */
async function inviaMessaggiProgrammati(env, homeserver, ora) {
  const adesso = Number.isFinite(ora) ? ora : Date.now();
  if (!env.V6CHAT_BOT_TOKEN) return { ok: false, motivo: 'bot_non_configurato' };
  const registro = await chatMod.trovaStanzaRegistro(env);
  if (!registro) return { ok: true, inviati: 0 };
  const stato = await statoStanza(env, homeserver, registro);
  if (!stato) return { ok: true, inviati: 0 };
  let inviati = 0;
  for (const ev of stato) {
    if (!ev || ev.type !== TIPO_STATO_MSG || !ev.content) continue;
    const c = ev.content;
    if (c.inviato || !c.roomId || !Number.isFinite(c.inviaAlle)) continue;
    if (adesso < c.inviaAlle) continue;
    const esito = await inviaMessaggioBot(env, homeserver, c.roomId, {
      msgtype: 'm.text',
      body: '\u23F0 Messaggio programmato' + (c.da ? ' da ' + c.da : '') + ': ' + c.testo
    });
    if (esito.ok) {
      await putStato(env, homeserver, registro, TIPO_STATO_MSG, ev.state_key, Object.assign({}, c, {
        inviato: true,
        inviatoTs: adesso
      }));
      inviati += 1;
    }
  }
  return { ok: true, inviati };
}

/* Voci di audit da uno stato gia' letto (funzione pura): cambi di ruolo
 * (it.v6.chat.ruolo) e, per il superadmin, anche le config AI per reparto. */
function estraiAudit(stato, superadmin) {
  const voci = [];
  for (const ev of stato || []) {
    if (!ev || !ev.content) continue;
    if (ev.type === TIPO_EVENTO_RUOLO && ev.state_key) {
      voci.push({
        tipo: 'ruolo',
        utente: ev.state_key,
        dettaglio: 'ruolo ' + (ev.content.ruolo || '?') + (ev.content.reparto ? ' (reparto ' + ev.content.reparto + ')' : ''),
        da: String(ev.content.da || ''),
        ts: ev.content.ts || 0
      });
    } else if (ev.type === chatMod.TIPO_EVENTO_AUDIT && ev.state_key && Array.isArray(ev.content.voci)) {
      /* Diario di sicurezza (export, dispositivi nuovi, scadenze esterni):
       * il bot le tiene in un solo evento di stato posseduto. */
      for (const v of ev.content.voci) {
        if (!v) continue;
        voci.push({
          tipo: String(v.tipo || 'evento'),
          utente: String(v.utente || ''),
          dettaglio: String(v.dettagli || ''),
          da: String(v.utente || ''),
          ts: v.ts || 0
        });
      }
    } else if (superadmin && ev.type === TIPO_EVENTO_AI && ev.state_key) {
      voci.push({
        tipo: 'ai',
        utente: ev.state_key === 'default' ? '' : ev.state_key,
        reparto: ev.state_key === 'default' ? '' : ev.state_key,
        dettaglio: ev.content.provider
          ? 'AI ' + ev.content.provider + (ev.content.model ? ' (' + ev.content.model + ')' : '')
          : 'config AI rimossa',
        da: String(ev.content.da || ''),
        ts: ev.content.ts || 0
      });
    }
  }
  voci.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return voci;
}

/* Registro modifiche (audit log) letto dal registro su Synapse. */
async function auditLog(env, homeserver, superadmin) {
  if (!env.V6CHAT_BOT_TOKEN) return { ok: false, motivo: 'bot_non_configurato' };
  const registro = await chatMod.trovaStanzaRegistro(env);
  if (!registro) return { ok: true, voci: [] };
  const stato = await statoStanza(env, homeserver, registro);
  if (!stato) return { ok: true, voci: [] };
  return { ok: true, voci: estraiAudit(stato, superadmin) };
}

/* Scrive una riga di testo con a-capo automatico (word wrap): ritorna la y
 * della riga successiva. pdf-lib non ha layout: lo facciamo a mano. */
function rigaPdf(pagina, testo, x, y, larghezza, size, font, interlinea) {
  const parole = String(testo || '').split(/\s+/).filter(Boolean);
  let riga = '';
  let yy = y;
  for (const parola of parole) {
    const prova = riga ? riga + ' ' + parola : parola;
    if (font.widthOfTextAtSize(prova, size) > larghezza && riga) {
      pagina.drawText(riga, { x, y: yy, size, font });
      yy -= interlinea;
      riga = parola;
    } else {
      riga = prova;
    }
  }
  if (riga) {
    pagina.drawText(riga, { x, y: yy, size, font });
    yy -= interlinea;
  }
  return yy;
}

/* Transcript della chat in PDF (export della pratica): intestazione, righe
 * "Nome: testo" con wrap, debrief evidenziati in grassetto, impaginazione. */
/* Filigrana di riservatezza in fondo a ogni pagina: dice chi ha esportato e
 * quando. Non impedisce la fuga di notizie, la rende rintracciabile. */
function filigranaPdf(documento, testo, font) {
  let colore;
  try {
    colore = require('pdf-lib').rgb(0.62, 0.62, 0.66);
  } catch (_) {
    return; /* senza pdf-lib non c'e' nemmeno il documento */
  }
  for (const p of documento.getPages()) {
    p.drawText(String(testo).slice(0, 140), { x: 50, y: 16, size: 7, font, color: colore });
  }
}

function pdfTranscriptSync(chatNome, messaggi, generatoIl, esportatoDa) {
  let lib;
  try {
    lib = require('pdf-lib');
  } catch (_) {
    return { ok: false, motivo: 'pdf_lib' };
  }
  const { PDFDocument, StandardFonts, rgb } = lib;
  return PDFDocument.create().then(async (documento) => {
    const font = await documento.embedFont(StandardFonts.Helvetica);
    const fontBold = await documento.embedFont(StandardFonts.HelveticaBold);
    const scuro = rgb(0.12, 0.15, 0.25);
    const grigio = rgb(0.45, 0.47, 0.52);
    let pagina = documento.addPage([595, 842]);
    let y = 800;
    pagina.drawText('V6 Chat \u2014 Export della conversazione', { x: 50, y, size: 16, font: fontBold, color: scuro });
    pagina.drawText('Chat: ' + (chatNome || 'Chat di lavoro') + ' \u2014 generato il ' + generatoIl, { x: 50, y: y - 20, size: 9, font, color: grigio });
    y -= 44;
    const LARGHEZZA = 495;
    let totali = 0;
    for (const m of messaggi || []) {
      const riga = m.tipo === 'call' ? '[' + m.testo + ']' : nomeDaUtente(m.da) + ': ' + m.testo;
      const grassetto = m.tipo === 'debrief';
      const size = grassetto ? 10 : 9.5;
      const fnt = grassetto ? fontBold : font;
      const colore = grassetto ? rgb(0.85, 0.42, 0.12) : scuro;
      const intestazione = grassetto ? 'DEBRIEF' + (m.versione ? ' v' + m.versione : '') : '';
      const blocco = (intestazione ? intestazione + '\n' : '') + riga;
      for (const pezzo of blocco.split('\n')) {
        let yy = y;
        const parole = pezzo.split(/\s+/).filter(Boolean);
        let rigaTesto = '';
        for (const parola of parole) {
          const prova = rigaTesto ? rigaTesto + ' ' + parola : parola;
          if (fnt.widthOfTextAtSize(prova, size) > LARGHEZZA && rigaTesto) {
            pagina.drawText(rigaTesto, { x: 50, y: yy, size, font: fnt, color: colore });
            yy -= 13;
            rigaTesto = parola;
          } else {
            rigaTesto = prova;
          }
        }
        if (rigaTesto) {
          pagina.drawText(rigaTesto, { x: 50, y: yy, size, font: fnt, color: colore });
          yy -= 13;
        }
        y = yy;
      }
      y -= 3;
      totali += 1;
      if (y < 60) {
        pagina = documento.addPage([595, 842]);
        y = 790;
      }
    }
    if (!totali) {
      pagina.drawText('Nessun messaggio nella conversazione.', { x: 50, y, size: 10, font, color: grigio });
    }
    pagina.drawText('Export V6 Chat \u2014 documento interno della trattativa', { x: 50, y: 40, size: 8, font, color: grigio });
    filigranaPdf(
      documento,
      'Riservato \u2014 esportato da ' + (esportatoDa ? nomeDaUtente(esportatoDa) : 'utente V6') + ' il ' + generatoIl,
      font
    );
    const bytes = await documento.save();
    return { ok: true, bytes: Buffer.from(bytes) };
  });
}

async function pdfExport(env, homeserver, tokenRichiedente, roomId, esportatoDa) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const lettura = await leggiTranscript(env, homeserver, roomId);
  if (!lettura.ok) return lettura;
  const stato = await statoStanza(env, homeserver, roomId);
  let chatNome = '';
  if (stato) {
    for (const ev of stato) {
      if (ev && ev.type === 'm.room.name' && ev.content && ev.content.name) chatNome = ev.content.name;
    }
  }
  const generatoIl = new Date().toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const pdf = await pdfTranscriptSync(chatNome, lettura.messaggi, generatoIl, esportatoDa);
  if (pdf.ok) pdf.chatNome = chatNome;
  return pdf;
}

/* PDF del debrief pronto per V6 Sign: pagina con il testo del debrief
 * (ultima versione) in forma firmabile. Ritorna i byte + metadati. */
function pdfDaTestoSync(titolo, testo, sottotitolo) {
  let lib;
  try {
    lib = require('pdf-lib');
  } catch (_) {
    return { ok: false, motivo: 'pdf_lib' };
  }
  const { PDFDocument, StandardFonts, rgb } = lib;
  return PDFDocument.create().then(async (documento) => {
    const font = await documento.embedFont(StandardFonts.Helvetica);
    const fontBold = await documento.embedFont(StandardFonts.HelveticaBold);
    const scuro = rgb(0.12, 0.15, 0.25);
    const grigio = rgb(0.45, 0.47, 0.52);
    let pagina = documento.addPage([595, 842]);
    let y = 800;
    pagina.drawText('V6 Chat \u2014 ' + (titolo || 'Debrief'), { x: 50, y, size: 16, font: fontBold, color: scuro });
    if (sottotitolo) {
      pagina.drawText(String(sottotitolo).slice(0, 110), { x: 50, y: y - 20, size: 9, font, color: grigio });
      y -= 40;
    } else {
      y -= 36;
    }
    for (const riga of String(testo || '').split('\n')) {
      y = rigaPdf(pagina, riga, 50, y, 495, 10, font, 14);
      if (y < 60) {
        pagina = documento.addPage([595, 842]);
        y = 790;
      }
    }
    pagina.drawText('Debrief generato da V6 Chat \u2014 firmato elettronicamente con V6 Sign', { x: 50, y: 40, size: 8, font, color: grigio });
    const bytes = await documento.save();
    return { ok: true, bytes: Buffer.from(bytes) };
  });
}

/* Base del debrief per V6 Sign: verifica chi chiede, legge l'ultimo debrief e
 * ne fa il PDF. La coniazione dell'invito resta a server.js (ha il segreto). */
async function pdfDebriefFirmabile(env, homeserver, tokenRichiedente, roomId) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const lettura = await leggiTranscript(env, homeserver, roomId);
  if (!lettura.ok) return lettura;
  const ultimo = ultimoDebrief(lettura.messaggi);
  if (!ultimo) return { ok: false, motivo: 'senza_debrief' };
  const stato = await statoStanza(env, homeserver, roomId);
  let chatNome = '';
  if (stato) {
    for (const ev of stato) {
      if (ev && ev.type === 'm.room.name' && ev.content && ev.content.name) chatNome = ev.content.name;
    }
  }
  const generatoIl = new Date().toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const pdf = await pdfDaTestoSync('Debrief della trattativa v' + (ultimo.versione || 1), ultimo.testo, 'Chat: ' + (chatNome || 'Chat di lavoro') + ' \u2014 ' + generatoIl);
  if (pdf.ok) pdf.nome = 'debrief-' + (chatNome || 'chat').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) + '-v' + (ultimo.versione || 1) + '.pdf';
  return pdf;
}

/* ------------------------------------------------------------------ */
/* Certificato di debrief: modello grafico (server/assets) compilato   */
/* dal bot e firmato in ordine su V6 Sign.                             */
/* ------------------------------------------------------------------ */

/* Puro: data la mappa dei ruoli (registro + fondazione), i membri della chat
 * e il creatore del tavolo, decide la catena delle firme:
 *   1. redatto -> chi ha chiuso l'attivita' (il richiedente del debrief);
 *   2. approvato -> il chief: il creatore del tavolo se e' chief, altrimenti
 *      un chief dello stesso reparto nel registro, altrimenti un chief tra i
 *      membri; se non esiste, il certificato resta con la card vuota;
 *   3. accettato -> la controparte esterna tra i membri (tavolo bianco). */
function catenaFirme({ richiedente, membri, creatoreTavolo, registro }) {
  const ruoloDi = (u) => {
    const v = registro instanceof Map ? registro.get(u) : null;
    return v ? v.ruolo : '';
  };
  const repartoDi = (u) => {
    const v = registro instanceof Map ? registro.get(u) : null;
    return v && v.reparto ? v.reparto : '';
  };
  const firmatari = [];
  if (richiedente) firmatari.push({ utente: richiedente, etichetta: 'redatto' });

  let chief = null;
  if (creatoreTavolo && creatoreTavolo !== richiedente && ruoloDi(creatoreTavolo) === 'chief') {
    chief = creatoreTavolo;
  }
  if (!chief) {
    const repartoAgente = repartoDi(richiedente);
    if (registro instanceof Map) {
      for (const [u, v] of registro) {
        if (u !== richiedente && v.ruolo === 'chief' && v.reparto && repartoAgente && v.reparto === repartoAgente) {
          chief = u;
          break;
        }
      }
    }
  }
  if (!chief) {
    for (const m of membri || []) {
      if (m !== richiedente && ruoloDi(m) === 'chief') {
        chief = m;
        break;
      }
    }
  }
  if (chief) firmatari.push({ utente: chief, etichetta: 'approvato' });

  let esterno = null;
  for (const m of membri || []) {
    if (m !== richiedente && m !== chief && ruoloDi(m) === 'esterno') {
      esterno = m;
      break;
    }
  }
  if (esterno) firmatari.push({ utente: esterno, etichetta: 'accettato' });

  return { firmatari, tavoloBianco: !!esterno };
}

/* Membri della chat col token del bot (il bot e' sempre invitato). */
async function membriChat(env, homeserver, roomId) {
  const r = await chatMod.richiestaJson(
    homeserver.replace(/\/$/, '') + '/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) + '/joined_members',
    { method: 'GET', headers: { Authorization: 'Bearer ' + env.V6CHAT_BOT_TOKEN } }
  );
  return r.ok && r.json && r.json.joined ? Object.keys(r.json.joined) : [];
}

/* Il tavolo (space) che contiene la chat: cerca tra gli spazi del server
 * quello con m.space.child -> chat. Serve il nome e il creatore. */
async function trovaTavoloDi(env, homeserver, chatId) {
  if (!env.V6CHAT_BOT_TOKEN) return null;
  const adminHeaders = { Authorization: 'Bearer ' + env.V6CHAT_BOT_TOKEN };
  let da = 0;
  for (let pagina = 0; pagina < 5; pagina++) {
    const elenco = await chatMod.richiestaJson(
      new URL('/_synapse/admin/v1/rooms?limit=500&from=' + da, env.V6CHAT_HOMESERVER || homeserver).toString(),
      { method: 'GET', headers: adminHeaders }
    );
    const tutte = elenco.ok && elenco.json && Array.isArray(elenco.json.rooms) ? elenco.json.rooms : [];
    for (const room of tutte) {
      if (!room || !room.room_id) continue;
      const det = await chatMod.richiestaJson(
        new URL('/_synapse/admin/v1/rooms/' + encodeURIComponent(room.room_id), env.V6CHAT_HOMESERVER || homeserver).toString(),
        { method: 'GET', headers: adminHeaders }
      );
      if (!det.ok || !det.json || det.json.room_type !== 'm.space') continue;
      const stato = await statoStanza(env, homeserver, room.room_id);
      if (!Array.isArray(stato)) continue;
      for (const ev of stato) {
        if (ev && ev.type === 'm.space.child' && ev.state_key === chatId && ev.content && Array.isArray(ev.content.via) && ev.content.via.length) {
          return { id: room.room_id, nome: det.json.name || '', creatore: det.json.creator || '' };
        }
      }
    }
    if (!elenco.ok || !elenco.json || !elenco.json.next_batch || !tutte.length) break;
    da = elenco.json.next_batch;
  }
  return null;
}

/* Mappa utente -> {ruolo, reparto} dal registro + fondazione. */
async function mappaRuoli(env) {
  const mappa = new Map();
  for (const v of chatMod.listaFondazione(env)) mappa.set(v.utente, { ruolo: v.ruolo, reparto: v.reparto });
  const registro = await chatMod.leggiRegistro(env);
  if (registro) for (const [u, v] of registro) mappa.set(u, { ruolo: v.ruolo, reparto: v.reparto });
  return mappa;
}

/* Impaginazione sul modello grafico: carica il PDF base (2 o 3 firme),
 * scrive metadati nelle celle del blocco, il debrief nel corpo e i nomi
 * nelle card firma. Le coordinate sono quelle di genera_modelli_debrief.py. */
function pdfCertificatoSync(dati) {
  let lib;
  try {
    lib = require('pdf-lib');
  } catch (_) {
    return { ok: false, motivo: 'pdf_lib' };
  }
  const fs = require('fs');
  const path = require('path');
  const file = dati.tavoloBianco ? path.join(__dirname, 'assets', 'modello-debrief-3firme.pdf') : path.join(__dirname, 'assets', 'modello-debrief-2firme.pdf');
  let base;
  try {
    base = fs.readFileSync(file);
  } catch (_) {
    return { ok: false, motivo: 'modello' };
  }
  const { PDFDocument, StandardFonts, rgb } = lib;
  return PDFDocument.load(base, { ignoreEncryption: true }).then(async (documento) => {
    const font = await documento.embedFont(StandardFonts.Helvetica);
    const fontBold = await documento.embedFont(StandardFonts.HelveticaBold);
    const pagina = documento.getPage(0);
    const scuro = rgb(0.07, 0.14, 0.28);
    const grigio = rgb(0.35, 0.38, 0.45);

    /* Taglia il testo alla larghezza disponibile. */
    const taglia = (testo, larghezza, fnt, size) => {
      let t = String(testo || '');
      while (t && fnt.widthOfTextAtSize(t, size) > larghezza) t = t.slice(0, -1);
      return t;
    };

    /* Blocco metadati: etichette a y=676/641, righe a y-14 -> valori a y-11. */
    const meta = [
      ['N. DOCUMENTO', dati.nDoc, 66, 676], ['TAVOLO', dati.tavolo, 226, 676], ['CHAT DI LAVORO', dati.chat, 386, 676],
      ['DATA', dati.data, 66, 641], ['PARTECIPANTI', dati.partecipanti, 226, 641], ['STATO', dati.stato, 386, 641]
    ];
    for (const [, valore, x, y] of meta) {
      pagina.drawText(taglia(valore, 145, font, 8.5), { x, y: y - 11, size: 8.5, font, color: scuro });
    }

    /* Corpo: sezioni del debrief, titoli in grassetto. Se il testo sforza
     * si prosegue su una pagina bianca di continuo. */
    const SEZIONI = /^(contesto|decisioni|azioni|aperti)\s*:/i;
    let y = 590;
    let pag = pagina;
    const nuovaPagina = () => {
      pag = documento.addPage([595.28, 841.89]);
      pag.drawText('Debrief di attivita\' \u2014 segue', { x: 50, y: 800, size: 10, font: fontBold, color: scuro });
      y = 780;
    };
    const scriviRiga = (testo, titolo) => {
      const fnt = titolo ? fontBold : font;
      const size = titolo ? 11 : 9.5;
      pag.drawText(testo, { x: 50, y, size, font: fnt, color: titolo ? rgb(0.3, 0.16, 0.55) : scuro });
      y -= titolo ? 16 : 13;
      if (y < 258) nuovaPagina();
    };
    for (const riga of String(dati.testo || '').split('\n')) {
      const titolo = SEZIONI.test(riga);
      const fnt = titolo ? fontBold : font;
      const size = titolo ? 11 : 9.5;
      const parole = riga.split(/\s+/).filter(Boolean);
      if (!parole.length) {
        y -= 13;
        continue;
      }
      let pezzo = '';
      for (const parola of parole) {
        const prova = pezzo ? pezzo + ' ' + parola : parola;
        if (fnt.widthOfTextAtSize(prova, size) > 490 && pezzo) {
          scriviRiga(pezzo, titolo);
          pezzo = parola;
        } else {
          pezzo = prova;
        }
      }
      if (pezzo) scriviRiga(pezzo, titolo);
      y -= 3;
    }

    /* Nomi nelle card firma (coordinate dalle card del modello). */
    const colonne = dati.tavoloBianco ? [64, 234, 404] : [64, 339];
    const nomi = (dati.firmatari || []).slice(0, colonne.length);
    nomi.forEach((f, i) => {
      const nome = taglia(f.nome, dati.tavoloBianco ? 125 : 175, fontBold, 8.5);
      pagina.drawText(nome, { x: colonne[i], y: 155, size: 8.5, font: fontBold, color: scuro });
    });

    const bytes = await documento.save();
    return { ok: true, bytes: Buffer.from(bytes) };
  });
}

/* Base del certificato per V6 Sign: chi chiede deve essere in chat, legge
 * l'ultimo debrief, risolve la catena delle firme e impagina il modello. */
async function pdfDebriefCertificato(env, homeserver, tokenRichiedente, roomId, richiedente) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const lettura = await leggiTranscript(env, homeserver, roomId);
  if (!lettura.ok) return lettura;
  const ultimo = ultimoDebrief(lettura.messaggi);
  if (!ultimo) return { ok: false, motivo: 'senza_debrief' };

  const stato = await statoStanza(env, homeserver, roomId);
  let chatNome = '';
  if (stato) {
    for (const ev of stato) {
      if (ev && ev.type === 'm.room.name' && ev.content && ev.content.name) chatNome = ev.content.name;
    }
  }
  const bot = await chatMod.utenteBot(env);
  const membri = (await membriChat(env, homeserver, roomId)).filter((m) => m !== bot);
  const tavolo = await trovaTavoloDi(env, homeserver, roomId);
  const registro = await mappaRuoli(env);
  const catena = catenaFirme({
    richiedente: richiedente || ultimo.richiestaDa || '',
    membri,
    creatoreTavolo: tavolo ? tavolo.creatore : '',
    registro
  });

  const nDoc = 'DB-' + String(Date.now()).slice(-8) + '-v' + (ultimo.versione || 1);
  const dati = {
    nDoc,
    tavolo: tavolo ? tavolo.nome || tavolo.id : 'Direct / esterno',
    chat: chatNome || 'Chat di lavoro',
    data: new Date().toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    partecipanti: membri.map(nomeDaUtente).join(', ') || '-',
    stato: 'Firmato con V6 Sign',
    testo: ultimo.testo,
    tavoloBianco: catena.tavoloBianco,
    firmatari: catena.firmatari.map((f) => ({ nome: nomeDaUtente(f.utente), etichetta: f.etichetta }))
  };
  const pdf = await pdfCertificatoSync(dati);
  if (!pdf.ok) return pdf;
  pdf.nome = 'debrief-' + (chatNome || 'chat').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) + '-v' + (ultimo.versione || 1) + '.pdf';
  pdf.firmatari = catena.firmatari;
  pdf.tavoloBianco = catena.tavoloBianco;
  return pdf;
}

/* ─── Debrief guidato: il bot intervista per riunioni avvenute fuori da V6 Chat
 * (in presenza, al telefono). Il client guida il flusso: ogni risposta arriva
 * qui, l'API la posta in chat col token DELL'UTENTE (cosi' resta nel
 * transcript) e il bot fa la domanda successiva. Alla fine pubblica il debrief
 * nello stesso formato di quello AI: PDF, email e certificato V6 Sign
 * funzionano senza cambiamenti. Il debrief redatto si puo' sempre RIPRENDERE
 * e correggere: la nuova versione e' un aggiornamento (versione+1). ─── */

const TIPO_STATO_GUIDATO = 'it.v6.debrief.guidato'; /* stato per-utente nel registro (chiave stanza|utente) */
const RISPOSTA_MAX = 1200;
const DESTINATARI_MAX = 12;

const DOMANDE_GUIDATO = [
  { id: 'obiettivo', emoji: '\uD83C\uDFAF', domanda: "Qual era l'obiettivo della riunione?" },
  { id: 'presenti', emoji: '\uD83D\uDC65', domanda: 'Chi era presente?' },
  { id: 'decisioni', emoji: '\u2705', domanda: 'Quali decisioni sono state prese?' },
  { id: 'azioni', emoji: '\uD83D\uDCCC', domanda: 'Quali azioni? Per ognuna: chi la fa e per quando.' },
  { id: 'aperti', emoji: '\u26A0\uFE0F', domanda: 'Punti ancora aperti o prossimi passi?' }
];

/* PURO: risposta per id ('' se manca). */
function rispostaDi(risposte, id) {
  if (!Array.isArray(risposte)) return '';
  const r = risposte.find((x) => x && x.id === id);
  return r && typeof r.testo === 'string' ? r.testo : '';
}

/* PURO: il testo del debrief nello stesso stile di quello AI (etichette
 * 'Contesto:', 'Decisioni:', 'Azioni:', 'Aperti:' su riga propria). */
function testoDebriefGuidato(risposte, autore) {
  const obiettivo = rispostaDi(risposte, 'obiettivo').trim();
  const presenti = rispostaDi(risposte, 'presenti').trim();
  const decisioni = rispostaDi(risposte, 'decisioni').trim();
  const azioni = rispostaDi(risposte, 'azioni').trim();
  const aperti = rispostaDi(risposte, 'aperti').trim();
  const righe = ['\uD83D\uDCCB Debrief guidato della riunione (bot V6):', ''];
  righe.push('Contesto:');
  if (obiettivo) righe.push('- Obiettivo: ' + obiettivo);
  if (presenti) righe.push('- Presenti: ' + presenti);
  if (!obiettivo && !presenti) righe.push('- (non indicato)');
  if (decisioni) {
    righe.push('', 'Decisioni:', '- ' + decisioni.split('\n').join('\n- '));
  }
  if (azioni) {
    righe.push('', 'Azioni:', '- ' + azioni.split('\n').join('\n- '));
  }
  if (aperti && !/^nessun[oa]$/.test(aperti.toLowerCase())) {
    righe.push('', 'Aperti:', '- ' + aperti.split('\n').join('\n- '));
  }
  righe.push('', '\u2014 raccolto dal bot V6 per ' + nomeDaUtente(autore));
  return righe.join('\n');
}

/* PURO: risposte → campi del PDF del debrief (stesso modulo del form). */
function campiPdfGuidato(risposte, autore) {
  const obiettivo = rispostaDi(risposte, 'obiettivo');
  const presenti = rispostaDi(risposte, 'presenti');
  const contesto = [obiettivo ? 'Obiettivo: ' + obiettivo : '', presenti ? 'Presenti: ' + presenti : '']
    .filter(Boolean)
    .join('\n');
  return {
    compilatoDa: nomeDaUtente(autore),
    contesto: contesto || '(non indicato)',
    decisioni: rispostaDi(risposte, 'decisioni'),
    azioni: rispostaDi(risposte, 'azioni'),
    aperti: rispostaDi(risposte, 'aperti')
  };
}

/* PURO: estrae le sezioni da un testo di debrief (AI o guidato): le righe
 * dopo l'etichetta fino alla prossima. Serve per correggere anche un debrief
 * generato dall'AI con lo stesso modulo di modifica. */
function sezioniDaTesto(testo) {
  const sezioni = { contesto: '', decisioni: '', azioni: '', aperti: '' };
  const righe = String(testo || '').split('\n');
  let corrente = null;
  for (const riga of righe) {
    const m = /^(Contesto|Decisioni|Azioni|Aperti):\s*(.*)$/.exec(riga);
    if (m) {
      corrente = m[1].toLowerCase();
      sezioni[corrente] = m[2] ? m[2] + '\n' : '';
      continue;
    }
    /* La coda del messaggio (firma del bot, titoli) chiude la sezione. */
    if (/^[—\u2014]|^\uD83D\uDCCB|^Debrief guidato|^Aggiornamento del debrief/.test(riga.trim())) {
      corrente = null;
      continue;
    }
    if (corrente) sezioni[corrente] += riga + '\n';
  }
  for (const k of Object.keys(sezioni)) sezioni[k] = sezioni[k].replace(/\n+$/, '');
  return sezioni;
}

/* PURO: corpo del messaggio-domanda del bot (con l'attuale, se in correzione). */
function corpoDomandaGuidato(indice, attuale) {
  const d = DOMANDE_GUIDATO[indice];
  if (!d) return '';
  const base =
    d.emoji + ' Debrief guidato (domanda ' + (indice + 1) + ' di ' + DOMANDE_GUIDATO.length + ')\n\n' + d.domanda +
    '\n\nRispondi qui in chat: la tua risposta finisce nel debrief. Scrivi "annulla" per fermarti.';
  if (!attuale) return base;
  const corto = String(attuale).length > 140 ? String(attuale).slice(0, 137) + '...' : String(attuale);
  return base + '\n\nAttualmente: ' + corto + '\nScrivi la correzione, oppure "ok" per tenere quella attuale.';
}

/* PURO: normalizza e valida gli indirizzi esterni da mettere in CC.
 * Ritorna { buoni: [...], cattivi: [...] } (dedup, minuscole). */
function normalizzaEsterni(lista) {
  const buoni = [];
  const cattivi = [];
  for (const elemento of Array.isArray(lista) ? lista : []) {
    const email = String(elemento || '').trim().toLowerCase();
    if (!email) continue;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      if (cattivi.indexOf(email) === -1) cattivi.push(email);
      continue;
    }
    if (buoni.indexOf(email) === -1 && cattivi.indexOf(email) === -1) buoni.push(email);
  }
  return { buoni, cattivi };
}

/* Stato dell'intervista per utente (null se assente).
 * Vive nel REGISTRO (dove il bot e' a PL 100) e NON nella stanza: con
 * state_key = mxid dell'utente il bot non puo' scriverci dalla stanza
 * (regola Matrix: chi scrive lo stato di un altro utente serve un PL
 * superiore, e nelle stanze il bot e i membri sono a PL 0). Chiave
 * composita stanza|utente, un evento di stato per intervista. */
function chiaveGuidato(roomId, utente) {
  return roomId + '|' + utente;
}

async function leggiGuidato(env, homeserver, roomId, utente) {
  const registro = await chatMod.trovaStanzaRegistro(env);
  if (!registro) return null;
  const url =
    homeserver.replace(/\/$/, '') +
    '/_matrix/client/v3/rooms/' + encodeURIComponent(registro) +
    '/state/' + encodeURIComponent(TIPO_STATO_GUIDATO) + '/' + encodeURIComponent(chiaveGuidato(roomId, utente));
  const res = await chatMod.richiestaJson(url, { method: 'GET', headers: { Authorization: 'Bearer ' + env.V6CHAT_BOT_TOKEN } });
  return res.ok && res.json && typeof res.json === 'object' && !Array.isArray(res.json) ? res.json : null;
}

/* Scrive lo stato dell'intervista nel registro. */
async function putStatoGuidato(env, homeserver, roomId, utente, contenuto) {
  const registro = await chatMod.trovaStanzaRegistro(env);
  if (!registro) return { ok: false };
  return putStato(env, homeserver, registro, TIPO_STATO_GUIDATO, chiaveGuidato(roomId, utente), contenuto);
}

/* Nome della chat (per oggetto email e PDF). */
async function nomeChat(env, homeserver, roomId) {
  const stato = await statoStanza(env, homeserver, roomId);
  if (!Array.isArray(stato)) return '';
  for (const ev of stato) {
    if (ev && ev.type === 'm.room.name' && ev.content && ev.content.name) return ev.content.name;
  }
  return '';
}

/* Avvia (o riprende): se non c'e' stato riparte da zero, se era completo
 * riapre la correzione con le risposte attuali come suggerimento. */
async function avviaGuidato(env, homeserver, tokenRichiedente, roomId, utente) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  /* Il bot deve essere in stanza per fare le domande: se non c'e' entra
   * (invito + admin join): copre i tavoli e le chat piu' vecchie. */
  await chatMod.entraBotSeAssente(env, roomId);
  const attuale = await leggiGuidato(env, homeserver, roomId, utente);
  const inCorso = attuale && !attuale.completa && typeof attuale.step === 'number' && Array.isArray(attuale.risposte);
  const inCorrezione = attuale && !!attuale.completa && Array.isArray(attuale.risposte) && attuale.risposte.length > 0;
  const step = inCorso ? Math.min(attuale.step, DOMANDE_GUIDATO.length - 1) : 0;
  const ripreso = inCorso || inCorrezione;
  if (!ripreso) {
    const scritto = await putStatoGuidato(env, homeserver, roomId, utente, {
      avviataDa: utente,
      step: 0,
      risposte: [],
      avviataIl: Date.now()
    });
    if (!scritto.ok) return { ok: false, motivo: 'stato' };
  } else {
    await putStatoGuidato(env, homeserver, roomId, utente, {
      avviataDa: attuale.avviataDa || utente,
      step,
      risposte: attuale.risposte,
      avviataIl: attuale.avviataIl || Date.now()
    });
  }
  const prefisso = inCorso ? 'Riprendiamo il debrief guidato \u2014 ' : inCorrezione ? 'Correggiamo il debrief \u2014 ' : '\uD83D\uDCCB Debrief guidato della riunione \u2014 ';
  const inviato = await inviaMessaggioBot(env, homeserver, roomId, {
    msgtype: 'm.text',
    body: prefisso + corpoDomandaGuidato(step, inCorrezione ? rispostaDi(attuale.risposte, DOMANDE_GUIDATO[step].id) : ''),
    guidato: { step, totale: DOMANDE_GUIDATO.length, domanda: DOMANDE_GUIDATO[step].id }
  });
  if (!inviato.ok) return { ok: false, motivo: 'invio' };
  return { ok: true, step, totale: DOMANDE_GUIDATO.length, ripreso, correzione: inCorrezione };
}

/* Risposta alla domanda corrente: la posta l'utente in chat, il bot prosegue
 * (o pubblica il debrief finito). */
async function rispostaGuidato(env, homeserver, tokenRichiedente, roomId, utente, risposta) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const testo = String(risposta || '').trim().slice(0, RISPOSTA_MAX);
  if (!testo) return { ok: false, motivo: 'risposta' };
  const stato = await leggiGuidato(env, homeserver, roomId, utente);
  if (!stato || typeof stato.step !== 'number' || !Array.isArray(stato.risposte)) return { ok: false, motivo: 'nessuna' };
  if (stato.completa) return { ok: false, motivo: 'completa' };
  const step = Math.min(stato.step, DOMANDE_GUIDATO.length - 1);
  const idDomanda = DOMANDE_GUIDATO[step].id;
  /* In correzione "ok" tiene la risposta attuale. */
  const attuale = rispostaDi(stato.risposte, idDomanda);
  const definitiva = /^ok$/i.test(testo) && attuale ? attuale : testo;
  const risposte = stato.risposte.filter((x) => x && x.id !== idDomanda);
  risposte.push({ id: idDomanda, testo: definitiva });
  /* La risposta resta nel transcript: la posta col token dell'utente. */
  await chatMod.richiestaJson(
    homeserver.replace(/\/$/, '') +
      '/_matrix/client/v3/rooms/' + encodeURIComponent(roomId) +
      '/send/m.room.message/' + encodeURIComponent('v6guidato-' + Date.now() + '-' + Math.floor(Math.random() * 100000)),
    { method: 'PUT', headers: { Authorization: 'Bearer ' + tokenRichiedente, 'Content-Type': 'application/json' } },
    JSON.stringify({ msgtype: 'm.text', body: definitiva })
  );
  const prossimo = step + 1;
  if (prossimo < DOMANDE_GUIDATO.length) {
    await putStatoGuidato(env, homeserver, roomId, utente, {
      avviataDa: stato.avviataDa || utente,
      step: prossimo,
      risposte,
      avviataIl: stato.avviataIl || Date.now()
    });
    const inviato = await inviaMessaggioBot(env, homeserver, roomId, {
      msgtype: 'm.text',
      body: corpoDomandaGuidato(prossimo),
      guidato: { step: prossimo, totale: DOMANDE_GUIDATO.length, domanda: DOMANDE_GUIDATO[prossimo].id }
    });
    if (!inviato.ok) return { ok: false, motivo: 'invio' };
    return { ok: true, completa: false, step: prossimo, totale: DOMANDE_GUIDATO.length };
  }
  return pubblicaGuidato(env, homeserver, roomId, utente, risposte, stato.avviataIl || Date.now());
}

/* Pubblica il debrief (prima stesura o correzione) e chiude lo stato. */
async function pubblicaGuidato(env, homeserver, roomId, utente, risposte, avviataIl) {
  const lettura = await leggiTranscript(env, homeserver, roomId);
  const versione = lettura.ok ? contaDebrief(lettura.messaggi) + 1 : 1;
  const aggiornamento = versione > 1;
  const testoDebrief = testoDebriefGuidato(risposte, utente);
  await putStatoGuidato(env, homeserver, roomId, utente, {
    avviataDa: utente,
    step: DOMANDE_GUIDATO.length,
    risposte,
    completa: true,
    avviataIl: avviataIl || Date.now(),
    completataIl: Date.now()
  });
  const inviato = await inviaMessaggioBot(env, homeserver, roomId, {
    msgtype: MSGTYPE_DEBRIEF,
    body: (aggiornamento ? 'Aggiornamento del debrief (versione ' + versione + '):\n\n' : '') + testoDebrief,
    versione,
    aggiornamento,
    da: utente
  });
  if (!inviato.ok) return { ok: false, motivo: 'invio' };
  return { ok: true, completa: true, versione, aggiornamento, testo: testoDebrief };
}

/* Annulla l'intervista in corso (svuota lo stato). */
async function annullaGuidato(env, homeserver, tokenRichiedente, roomId, utente) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const stato = await leggiGuidato(env, homeserver, roomId, utente);
  if (!stato) return { ok: false, motivo: 'nessuna' };
  await putStatoGuidato(env, homeserver, roomId, utente, {});
  const inviato = await inviaMessaggioBot(env, homeserver, roomId, {
    msgtype: 'm.text',
    body: '\u274C Debrief guidato annullato: quando vuoi riprendiamo con "/debrief guidato".'
  });
  if (!inviato.ok) return { ok: false, motivo: 'invio' };
  return { ok: true };
}

/* Modifica diretta dal modulo del client: riceve le risposte intere, le
 * valida e ripubblica il debrief come nuova versione. */
async function modificaDebrief(env, homeserver, tokenRichiedente, roomId, utente, risposteNuove) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  if (!Array.isArray(risposteNuove)) return { ok: false, motivo: 'risposte' };
  const pulite = [];
  for (const d of DOMANDE_GUIDATO) {
    const trovata = risposteNuove.find((x) => x && x.id === d.id);
    const testo = trovata ? String(trovata.testo || '').trim().slice(0, RISPOSTA_MAX) : '';
    pulite.push({ id: d.id, testo });
  }
  /* Obiettivo e decisioni restano obbligatori: senza, non e' un debrief. */
  if (!rispostaDi(pulite, 'obiettivo') || !rispostaDi(pulite, 'decisioni')) {
    return { ok: false, motivo: 'risposte' };
  }
  const stato = await leggiGuidato(env, homeserver, roomId, utente);
  return pubblicaGuidato(env, homeserver, roomId, utente, pulite, stato ? stato.avviataIl : Date.now());
}

/* Dati per il modulo di correzione: le risposte guidato se ci sono,
 * altrimenti le sezioni estratte dall'ultimo debrief (anche AI). */
async function leggiModificabile(env, homeserver, tokenRichiedente, roomId, utente) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const domande = DOMANDE_GUIDATO.map((d) => ({ id: d.id, emoji: d.emoji, domanda: d.domanda }));
  const stato = await leggiGuidato(env, homeserver, roomId, utente);
  if (stato && Array.isArray(stato.risposte) && stato.risposte.length) {
    return { ok: true, domande, risposte: stato.risposte, versione: stato.versione || null, fonte: 'guidato' };
  }
  const lettura = await leggiTranscript(env, homeserver, roomId);
  if (!lettura.ok) return { ok: false, motivo: lettura.motivo };
  const ultimo = ultimoDebrief(lettura.messaggi);
  if (!ultimo) return { ok: false, motivo: 'nessun_debrief' };
  const sezioni = sezioniDaTesto(ultimo.testo);
  return {
    ok: true,
    domande,
    fonte: 'ai',
    versione: ultimo.versione,
    risposte: [
      { id: 'obiettivo', testo: sezioni.contesto },
      { id: 'presenti', testo: '' },
      { id: 'decisioni', testo: sezioni.decisioni },
      { id: 'azioni', testo: sezioni.azioni },
      { id: 'aperti', testo: sezioni.aperti }
    ]
  };
}

/* ─── Email di riepilogo del debrief ───
 * Anteprima: testo + agenti contattabili (quelli con email nel registro).
 * Invio: a chi ha chiesto il debrief, CC agenti scelti + esterni liberi,
 * con il PDF del debrief compilato se richiesto. */

async function anteprimaEmailDebrief(env, homeserver, tokenRichiedente, roomId, utente) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  const lettura = await leggiTranscript(env, homeserver, roomId);
  if (!lettura.ok) return { ok: false, motivo: lettura.motivo };
  const ultimo = ultimoDebrief(lettura.messaggi);
  if (!ultimo) return { ok: false, motivo: 'nessun_debrief' };
  const chat = await nomeChat(env, homeserver, roomId);
  const registro = (await chatMod.leggiRegistro(env)) || new Map();
  const agenti = [];
  for (const [mxid, voce] of registro.entries()) {
    if (mxid === utente || mxid === (await chatMod.utenteBot(env))) continue;
    if (!voce || !voce.email) continue;
    agenti.push({ utente: mxid, nome: nomeDaUtente(mxid), email: voce.email, ruolo: voce.ruolo || '' });
  }
  agenti.sort((a, b) => a.nome.localeCompare(b.nome));
  return {
    ok: true,
    oggetto: 'Debrief \u2014 ' + (chat || 'Chat di lavoro'),
    testo: ultimo.testo,
    versione: ultimo.versione,
    chat: chat,
    agenti,
    miaEmail: (registro.get(utente) && registro.get(utente).email) || ''
  };
}

async function inviaEmailDebrief(env, homeserver, tokenRichiedente, roomId, utente, opzioni, sendEmail, mittente) {
  if (!roomId || typeof roomId !== 'string' || roomId[0] !== '!') return { ok: false, motivo: 'stanza' };
  if (!(await verificaPartecipante(env, homeserver, tokenRichiedente, roomId))) {
    return { ok: false, motivo: 'fuori_dalla_chat' };
  }
  if (typeof sendEmail !== 'function') return { ok: false, motivo: 'invio_non_configurato' };
  const op = opzioni || {};
  const lettura = await leggiTranscript(env, homeserver, roomId);
  if (!lettura.ok) return { ok: false, motivo: lettura.motivo };
  const ultimo = ultimoDebrief(lettura.messaggi);
  if (!ultimo) return { ok: false, motivo: 'nessun_debrief' };
  /* Destinatari: il richiedente in To, CC = agenti (con email nota) + esterni. */
  const registro = (await chatMod.leggiRegistro(env)) || new Map();
  const mia = registro.get(utente) && registro.get(utente).email ? String(registro.get(utente).email).trim() : '';
  const esterni = normalizzaEsterni(op.ccEsterni);
  if (esterni.cattivi.length) return { ok: false, motivo: 'email_non_valida', cattivi: esterni.cattivi };
  const cc = [];
  const senzaEmail = [];
  const visti = new Set();
  for (const mxid of Array.isArray(op.ccAgenti) ? op.ccAgenti : []) {
    const voce = registro.get(String(mxid));
    if (!voce || !voce.email) {
      senzaEmail.push(nomeDaUtente(String(mxid)));
      continue;
    }
    const email = String(voce.email).trim();
    if (email === mia || visti.has(email)) continue;
    visti.add(email);
    cc.push(email);
  }
  for (const email of esterni.buoni) {
    if (email === (mia || '').toLowerCase() || visti.has(email)) continue;
    visti.add(email);
    cc.push(email);
  }
  const a = mia || cc.shift() || '';
  if (!a || 1 + cc.length > DESTINATARI_MAX) return { ok: false, motivo: 'destinatari' };
  /* Allegato: il PDF del debrief compilato (guidato o sezioni dell'AI). */
  let allegati = [];
  if (op.allega) {
    const stato = await leggiGuidato(env, homeserver, roomId, utente);
    const valori = stato && Array.isArray(stato.risposte) && stato.risposte.length
      ? campiPdfGuidato(stato.risposte, utente)
      : (() => {
          const s = sezioniDaTesto(ultimo.testo);
          return {
            compilatoDa: nomeDaUtente(utente),
            contesto: s.contesto || '(non indicato)',
            decisioni: s.decisioni,
            azioni: s.azioni,
            aperti: s.aperti
          };
        })();
    const chat = await nomeChat(env, homeserver, roomId);
    const call = await infoUltimaCall(env, homeserver, roomId);
    const compilatoIl = new Date().toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const pdf = await pdfDebriefSync(chat, call, compilatoIl, utente, valori);
    if (!pdf.ok) return { ok: false, motivo: 'pdf' };
    allegati = [{ filename: 'debrief-v6chat.pdf', content: pdf.bytes }];
  }
  const chat2 = await nomeChat(env, homeserver, roomId);
  const oggetto = 'Debrief \u2014 ' + (chat2 || 'Chat di lavoro');
  const messaggio = {
    from: mittente || 'V6 Chat',
    to: a,
    cc,
    subject: oggetto,
    text: ultimo.testo + '\n\n\u2014\nInviato da V6 Chat (debrief della chat "' + (chat2 || 'Chat di lavoro') + '", versione ' + ultimo.versione + ').',
    html:
      '<pre style="font-family:inherit;white-space:pre-wrap">' +
      String(ultimo.testo).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') +
      '</pre><hr><p style="color:#666;font-size:12px">Inviato da V6 Chat \u2014 debrief versione ' + ultimo.versione + '.</p>',
    attachments: allegati
  };
  try {
    await sendEmail(messaggio);
  } catch (err) {
    return { ok: false, motivo: 'invio', dettaglio: String((err && err.message) || err).slice(0, 200) };
  }
  return { ok: true, destinatari: [a].concat(cc), senzaEmail, allegato: allegati.length > 0 };
}

module.exports = {
  MSGTYPE_DEBRIEF,
  MSGTYPE_CALL,
  TIPO_STATO_CALL,
  TRANSCRIPT_LIMITE,
  PROMEMORIA_DOPO_MS,
  nomeDaUtente,
  leggiTranscript,
  ultimoDebrief,
  contaDebrief,
  righeConversazione,
  promptDebrief,
  chiamataMistrale,
  inviaMessaggioBot,
  verificaPartecipante,
  riassuntoChat,
  creaDebrief,
  configAi,
  calendario,
  TIPO_EVENTO_AI,
  TIPO_EVENTO_RUOLO,
  TIPO_STATO_MSG,
  leggiConfigAi,
  aiAttiva,
  salvaAiReparto,
  salvaMessaggioProgrammato,
  inviaMessaggiProgrammati,
  estraiAudit,
  auditLog,
  rigaPdf,
  pdfTranscriptSync,
  pdfExport,
  pdfDaTestoSync,
  pdfDebriefFirmabile,
  catenaFirme,
  membriChat,
  trovaTavoloDi,
  mappaRuoli,
  pdfCertificatoSync,
  pdfDebriefCertificato,
  registraCall,
  salvaCall,
  promemoriaCall,
  infoUltimaCall,
  statoStanza,
  pdfDebrief,
  pdfDebriefSync,
  /* Debrief guidato (bot intervista per riunioni fuori da V6 Chat). */
  TIPO_STATO_GUIDATO,
  DOMANDE_GUIDATO,
  chiaveGuidato,
  DESTINATARI_MAX,
  rispostaDi,
  testoDebriefGuidato,
  campiPdfGuidato,
  sezioniDaTesto,
  corpoDomandaGuidato,
  normalizzaEsterni,
  avviaGuidato,
  rispostaGuidato,
  annullaGuidato,
  modificaDebrief,
  leggiModificabile,
  anteprimaEmailDebrief,
  inviaEmailDebrief
};
