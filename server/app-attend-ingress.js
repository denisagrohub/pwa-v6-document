/* V6 Attend — ingresso dati dalle piattaforme (Fase 3).
 * Due profili di piattaforma, un solo contratto di ingresso:
 *
 *  1. API-first (es. Formanext): crea sessioni via REST con v6at_, dialogo
 *     bidirezionale con webhook. L'idempotenza e' gestita dal servizio.
 *  2. Ente formativo senza API (es. enti che tengono i corsi su Meet/Zoom):
 *     i dati arrivano da FILE che l'ente gia' ha — l'invito di calendario
 *     (.ics, che Meet/Zoom producono comunque), il roster in CSV e l'export
 *     presenze della videoconferenza (Zoom/Workspace). Questo modulo li
 *     valida e li normalizza; la riconciliazione confronta le presenze
 *     video con i checkpoint V6 (il video da solo non prova l'identita').
 *
 * Modulo puro: solo parsing e validazione, zero I/O, zero dipendenze. */
'use strict';

const crypto = require('crypto');

const CORSISTI_MAX = 100;
const ICS_EVENTI_MAX = 20;
const SHA256_REGEX = /^[a-f0-9]{64}$/;

function sha256hex(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function emailValida(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/* ---------- Roster CSV (ente formativo) ----------
 * Formato tollerante: separatore , o ;, intestazione opzionale con
 * "nome"/"email"/"cognome", colonne in qualunque ordine, o due sole colonne
 * (nome,email). Ritorna corsisti validi + errori riga per riga. */
function parseRosterCsv(testo) {
  const righe = String(testo || '').split(/\r?\n/);
  const corsisti = [];
  const errori = [];
  let colNome = 0;
  let colEmail = 1;
  let separatore = null;
  let haIntestazione = false;

  for (let i = 0; i < righe.length; i++) {
    const riga = righe[i].trim();
    if (!riga) continue;
    if (separatore === null) separatore = (riga.split(';').length > riga.split(',').length) ? ';' : ',';
    const celle = riga.split(separatore).map((c) => c.trim().replace(/^"|"$/g, ''));
    if (haIntestazione === false && i === 0) {
      const minuscole = celle.map((c) => c.toLowerCase());
      const iNome = minuscole.findIndex((c) => c === 'nome' || c === 'cognome e nome' || c === 'nome e cognome' || c === 'partecipante');
      const iEmail = minuscole.findIndex((c) => c === 'email' || c === 'e-mail' || c === 'mail');
      if (iNome !== -1) {
        haIntestazione = true;
        colNome = iNome;
        colEmail = iEmail !== -1 ? iEmail : -1;
        continue;
      }
    }
    const nome = (celle[colNome] || '').trim();
    const email = colEmail >= 0 ? (celle[colEmail] || '').trim().toLowerCase() : '';
    if (nome.length < 2) { errori.push({ riga: i + 1, motivo: 'nome mancante o troppo corto' }); continue; }
    if (email && !emailValida(email)) { errori.push({ riga: i + 1, motivo: 'email non valida: ' + email.slice(0, 60) }); continue; }
    corsisti.push({ nome, email });
    if (corsisti.length > CORSISTI_MAX) { errori.push({ riga: i + 1, motivo: 'oltre ' + CORSISTI_MAX + ' corsisti' }); corsisti.pop(); break; }
  }
  return { ok: corsisti.length > 0, corsisti, errori, totaleRighe: corsisti.length + errori.length };
}

/* ---------- ICS (inviti Meet/Zoom) ----------
 * Parser minimale RFC 5545: unfolding, VEVENT con SUMMARY, DTSTART/DTEND
 * (UTC con Z, floating locale, TZID risolto con Intl), ATTENDEE/ORGANIZER
 * mailto. Eventi senza date valide o senza partecipanti vengono scartati
 * con motivo. */
function unfoldIcs(testo) {
  const righe = [];
  for (const rigaGrezza of String(testo || '').split(/\r?\n/)) {
    if ((rigaGrezza.startsWith(' ') || rigaGrezza.startsWith('\t')) && righe.length) {
      righe[righe.length - 1] += rigaGrezza.slice(1);
    } else {
      righe.push(rigaGrezza);
    }
  }
  return righe;
}

function propIcs(riga) {
  const duePunti = riga.indexOf(':');
  if (duePunti === -1) return null;
  const sinistra = riga.slice(0, duePunti);
  const puntoVirgola = sinistra.indexOf(';');
  const nome = (puntoVirgola === -1 ? sinistra : sinistra.slice(0, puntoVirgola)).toUpperCase();
  const parametri = {};
  if (puntoVirgola !== -1) {
    for (const p of sinistra.slice(puntoVirgola + 1).split(';')) {
      const [k, v] = p.split('=');
      if (k && v) parametri[k.toUpperCase()] = v;
    }
  }
  return { nome, parametri, valore: riga.slice(duePunti + 1).trim() };
}

/* Converte un tempo locale in un fuso IANA in epoch ms (via Intl, nessuna
 * dipendenza): approccio standard round-trip. */
function tsDaLocaleConFuso(y, mo, d, h, mi, s, fuso) {
  const utcIndicativo = Date.UTC(y, mo - 1, d, h, mi, s);
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    });
    const estrai = (ms) => {
      const parti = {};
      for (const p of fmt.formatToParts(new Date(ms))) parti[p.type] = p.value;
      return Date.UTC(
        Number(parti.year), Number(parti.month) - 1, Number(parti.day),
        Number(parti.hour === '24' ? '00' : parti.hour), Number(parti.minute), Number(parti.second)
      );
    };
    /* Iterazione del round-trip: ts tale che estrai(ts) == i campi locali
     * richiesti (due passate coprono anche il confine DST). */
    let ts = utcIndicativo;
    for (let i = 0; i < 2; i++) {
      ts = ts + (utcIndicativo - estrai(ts));
    }
    return ts;
  } catch (_) {
    return null;
  }
}

function dtIcs(prop) {
  if (!prop) return { ok: false, motivo: 'data assente' };
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(prop.valore);
  if (m) {
    const [, y, mo, d, h, mi, s, z] = m;
    if (z === 'Z') return { ok: true, ts: Date.UTC(+y, +mo - 1, +d, +h, +mi, +s) };
    const fuso = prop.parametri.TZID;
    if (fuso) {
      const ts = tsDaLocaleConFuso(+y, +mo, +d, +h, +mi, +s, fuso);
      if (ts === null) return { ok: false, motivo: 'fuso non riconosciuto: ' + fuso };
      return { ok: true, ts };
    }
    return { ok: true, ts: new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime() };
  }
  const mDate = /^(\d{4})(\d{2})(\d{2})$/.exec(prop.valore);
  if (mDate) return { ok: false, motivo: 'evento senza orario (tutto il giorno): da gestire a mano' };
  return { ok: false, motivo: 'formato data non riconosciuto' };
}

function parseIcs(testo) {
  const righe = unfoldIcs(testo);
  const eventi = [];
  const errori = [];
  let corrente = null;
  for (const riga of righe) {
    if (riga.toUpperCase() === 'BEGIN:VEVENT') { corrente = { partecipanti: [] }; continue; }
    if (riga.toUpperCase() === 'END:VEVENT') {
      if (corrente) {
        if (!corrente.inizioTs) errori.push({ uid: corrente.uid || '(senza uid)', motivo: corrente.motivoInizio || 'DTSTART assente o non valida' });
        else if (!corrente.partecipanti.length) errori.push({ uid: corrente.uid || '(senza uid)', motivo: 'nessun partecipante (ATTENDEE/ORGANIZER)' });
        else if (eventi.length >= ICS_EVENTI_MAX) errori.push({ uid: corrente.uid, motivo: 'oltre ' + ICS_EVENTI_MAX + ' eventi' });
        else eventi.push({
          uid: corrente.uid || sha256hex(corrente.titolo + corrente.inizioTs).slice(0, 16),
          titolo: corrente.titolo || 'Corso senza titolo',
          inizioAt: corrente.inizioTs,
          fineAt: corrente.fineTs || corrente.inizioTs + 3600000,
          partecipanti: corrente.partecipanti
        });
      }
      corrente = null;
      continue;
    }
    if (!corrente) continue;
    const prop = propIcs(riga);
    if (!prop) continue;
    if (prop.nome === 'UID') corrente.uid = prop.valore;
    else if (prop.nome === 'SUMMARY') corrente.titolo = prop.valore;
    else if (prop.nome === 'DTSTART') {
      const dt = dtIcs(prop);
      if (dt.ok) corrente.inizioTs = dt.ts; else corrente.motivoInizio = dt.motivo;
    } else if (prop.nome === 'DTEND') {
      const dt = dtIcs(prop);
      if (dt.ok) corrente.fineTs = dt.ts;
    } else if (prop.nome === 'ATTENDEE' || prop.nome === 'ORGANIZER') {
      const m = /mailto:([^;]+)/i.exec(prop.valore);
      if (m && emailValida(m[1].toLowerCase())) {
        const email = m[1].toLowerCase();
        const cn = prop.parametri.CN || email.split('@')[0].replace(/[._-]+/g, ' ');
        const gia = corrente.partecipanti.find((p) => p.email === email);
        if (gia) {
          /* L'organizzatore è il docente: marcato anche se l'ATTENDEE
           * (stesso indirizzo) è arrivato prima. */
          if (prop.nome === 'ORGANIZER') gia.organizzatore = true;
        } else {
          corrente.partecipanti.push({ email, nome: cn.slice(0, 120), organizzatore: prop.nome === 'ORGANIZER' });
        }
      }
    }
  }
  return { ok: eventi.length > 0, eventi, errori };
}

/* ---------- Presenze video (export Zoom/Workspace) ----------
 * CSV tollerante: cerca le colonne email e durata (o entrata/uscita).
 * Righe senza email finiscono in "non abbinate" (identificabili per nome). */
function parsePresenzeVideoCsv(testo) {
  const righe = String(testo || '').split(/\r?\n/);
  const presenze = new Map();
  const nonAbbinate = [];
  const errori = [];
  let separatore = null;
  let colonne = null;

  for (let i = 0; i < righe.length; i++) {
    const riga = righe[i].trim();
    if (!riga) continue;
    if (separatore === null) separatore = (riga.split(';').length > riga.split(',').length) ? ';' : ',';
    const celle = riga.split(separatore).map((c) => c.trim().replace(/^"|"$/g, ''));
    if (!colonne) {
      const minuscole = celle.map((c) => c.toLowerCase());
      const iEmail = minuscole.findIndex((c) => c.includes('email') || c.includes('e-mail') || c.includes('mail'));
      const iDurata = minuscole.findIndex((c) => c.includes('durata') || c.includes('duration') || c.includes('minuti'));
      if (iEmail !== -1) {
        colonne = { iEmail, iDurata, iNome: minuscole.findIndex((c) => c.includes('nome') || c.includes('name') || c.includes('utente')), iInizio: minuscole.findIndex((c) => c.includes('entrata') || c.includes('join')), iFine: minuscole.findIndex((c) => c.includes('uscita') || c.includes('leave')) };
        continue;
      }
      colonne = { iEmail: celle.findIndex((c) => c.includes('@')), iDurata: -1, iNome: 0, iInizio: -1, iFine: -1 };
      if (colonne.iEmail === -1) { errori.push({ riga: i + 1, motivo: 'nessuna colonna email riconosciuta' }); continue; }
    }
    const email = (celle[colonne.iEmail] || '').toLowerCase();
    const nome = colonne.iNome >= 0 ? (celle[colonne.iNome] || '') : '';
    let minuti = 0;
    if (colonne.iDurata >= 0) {
      minuti = Number(String(celle[colonne.iDurata]).replace(',', '.')) || 0;
    } else if (colonne.iInizio >= 0 && colonne.iFine >= 0) {
      const entra = Date.parse(celle[colonne.iInizio]);
      const esce = Date.parse(celle[colonne.iFine]);
      if (Number.isFinite(entra) && Number.isFinite(esce) && esce > entra) minuti = (esce - entra) / 60000;
    }
    if (!email || !emailValida(email)) {
      if (nome) nonAbbinate.push({ nome, minuti });
      else errori.push({ riga: i + 1, motivo: 'riga senza email né nome' });
      continue;
    }
    const prec = presenze.get(email) || { email, minuti: 0, sessioni: 0 };
    prec.minuti += minuti;
    prec.sessioni += 1;
    presenze.set(email, prec);
  }
  return { ok: presenze.size > 0 || nonAbbinate.length > 0, presenze: Array.from(presenze.values()), nonAbbinate, errori };
}

/* ---------- Riconciliazione video ↔ checkpoint V6 ----------
 * Il video da solo non prova l'identita' (uno schermo condiviso in aula
 * vale come presenza); i checkpoint V6 sì. Il report mostra dove le due
 * fonti concordano e dove divergono: e' la parte "super enterprise" che
 * l'ente mostra all'organo di vigilanza. */
function riconcilia(sessione, presenzeParse, sogliaVideoPercentuale) {
  const soglia = Number.isFinite(sogliaVideoPercentuale) ? sogliaVideoPercentuale : 70;
  const durataMin = Math.max(1, (sessione.fineAt - sessione.inizioAt) / 60000);
  const perEmail = new Map((presenzeParse.presenze || []).map((p) => [p.email, p]));
  const righe = [];
  for (const c of sessione.corsisti) {
    const video = c.email ? perEmail.get(c.email) : null;
    const videoMinuti = video ? Math.round(video.minuti) : 0;
    const videoOk = videoMinuti / durataMin * 100 >= soglia;
    const esito = (sessione.esiti || []).find((e) => e.corsistaId === c.id) || null;
    const esitoV6 = esito ? esito.esito : (sessione.status === 'chiusa' ? 'assente' : null);
    let coerenza;
    if (!esitoV6) coerenza = 'corso_in_corso';
    else if (esitoV6 === 'presente' && videoOk) coerenza = 'confermata';
    else if (esitoV6 === 'presente' && !videoOk) coerenza = 'solo_checkpoint';
    else if (esitoV6 !== 'presente' && videoOk) coerenza = 'solo_video';
    else coerenza = 'nessuna';
    righe.push({
      corsistaId: c.id, nome: c.nome, email: c.email || null,
      esitoV6, continuita: esito ? esito.continuita : null,
      videoMinuti, videoPercentuale: Math.round(videoMinuti / durataMin * 100),
      videoOk, coerenza
    });
  }
  const videoSenzaCorsista = (presenzeParse.presenze || [])
    .filter((p) => !sessione.corsisti.some((c) => c.email && c.email === p.email))
    .map((p) => ({ email: p.email, minuti: Math.round(p.minuti) }));
  return {
    ok: true,
    sogliaVideoPercentuale: soglia,
    durataMinuti: Math.round(durataMin),
    righe,
    riepilogo: {
      confermata: righe.filter((r) => r.coerenza === 'confermata').length,
      soloCheckpoint: righe.filter((r) => r.coerenza === 'solo_checkpoint').length,
      soloVideo: righe.filter((r) => r.coerenza === 'solo_video').length,
      nessuna: righe.filter((r) => r.coerenza === 'nessuna').length,
      videoSenzaCorsista: videoSenzaCorsista.length
    },
    videoSenzaCorsista,
    nonAbbinate: presenzeParse.nonAbbinate || []
  };
}

function hashFile(testo) {
  return sha256hex(Buffer.from(String(testo || ''), 'utf8'));
}

module.exports = {
  CORSISTI_MAX,
  ICS_EVENTI_MAX,
  SHA256_REGEX,
  parseRosterCsv,
  parseIcs,
  parsePresenzeVideoCsv,
  riconcilia,
  hashFile
};
