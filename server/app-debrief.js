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
const TIPO_STATO_CALL = 'it.v6.call.programmata';
const MISTRALE_URL = 'https://api.mistral.ai/v1/chat/completions';
const MODELLO = 'mistral-small-latest';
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
async function salvaCall(env, homeserver, tokenRichiedente, roomId, call) {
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
  const chi = nomeDaUtente(tokenRichiedente);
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
  const inviato = await putStato(env, homeserver, roomId, TIPO_STATO_CALL, stateKey, contenuto);
  if (!inviato.ok) return { ok: false, motivo: inviato.status === 403 ? 'bot_assente' : 'invio' };
  /* Copia nel registro per lo sweeper: fail-open se il registro non c'e'. */
  const registro = await chatMod.trovaStanzaRegistro(env);
  if (registro) {
    await putStato(env, homeserver, registro, TIPO_STATO_CALL, stateKey, contenuto);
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
  const conAI = !!env.MISTRAL_API_KEY;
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
function pdfDebriefSync(chatNome, call, compilatoIl) {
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
      campo.setText('');
      campo.addToPage(pagina, { x: 50, y: yc - 78, width: 495, height: 78 });
      campo.enableMultiline();
      yc -= 96;
    }
    pagina.drawText('Debrief V6 Chat \u2014 la versione compilata resta nel documento della trattativa', { x: 50, y: 40, size: 8, font, color: grigio });
    const bytes = await documento.save();
    return { ok: true, bytes: Buffer.from(bytes) };
  });
}

async function pdfDebrief(env, homeserver, tokenRichiedente, roomId) {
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
  return pdfDebriefSync(chatNome, call, compilatoIl);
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
  creaDebrief,
  registraCall,
  salvaCall,
  promemoriaCall,
  infoUltimaCall,
  statoStanza,
  pdfDebrief,
  pdfDebriefSync
};
