/* V6 Attend — motore di verifica presenza per corsi online.
 * Le piattaforme terze (LMS, HR, gestionali) aprono una sessione di corso
 * via API REST con chiave v6at_; il motore programma checkpoint casuali a
 * runtime, ogni corsista risponde con un'evidenza (foto dalla PWA), le
 * evidenze vivono in una catena di hash a prova di manipolazione, gli esiti
 * sono firmati HMAC e la chiusura produce resoconto con punteggio di
 * continuita' + attestato di presenza PDF.
 * Modulo puro (nessuna I/O obbligatoria): validazione, store sessioni,
 * catena, firma esiti e attestato sono testabili senza rete. */

const crypto = require('crypto');
const pushMod = require('./app-attend-push.js');

const API_KEY_PREFIX = 'v6at_';
const TOKEN_CORSISTA_PREFIX = 'v6atc_';
const TOKEN_DOCENTE_PREFIX = 'v6atd_';
const WEBHOOK_SECRET_PREFIX = 'v6wh_';
const SESSIONI_MAX_PER_PIATTAFORMA = 100;
const CORSISTI_MAX = 100;
const CHECKPOINT_MAX = 10;
const CHECKPOINT_DEFAULT = 3;
const TOLLERANZA_MIN_DEFAULT = 5;
const TOLLERANZA_MIN_MAX = 60;
const SOGLIA_PERCENTUALE_DEFAULT = 70;
const CORSISTA_NOME_MAX = 120;
const CORSO_MAX = 160;
const SESSIONE_ID_MAX = 40;
const FOTO_MAX_BYTES = 800 * 1024;
const STATI = ['programmata', 'attiva', 'chiusa'];
/* Finestra di risposta di un checkpoint: entro la tolleranza l'evidenza vale
 * "presente"; oltre, fino al doppio della tolleranza, vale "in_ritardo";
 * dopo il checkpoint e' mancato e parte l'allarme verso la piattaforma. */
const RITARDO_MOLTIPLICATORE = 2;
const WEBHOOK_EVENTI = ['sessione.creata', 'checkpoint.mancato', 'verifica.esito', 'sessione.chiusa'];
/* Verifica identita' (fase 2): credenziale WebAuthn (passkey con Face ID /
 * impronta / PIN, userVerification required) legata al dispositivo + liveness
 * multi-frame (piu' scatti distinti nello stesso checkpoint). La biometria non
 * lascia mai il telefono: il server verifica solo la firma della passkey. */
const SFIDA_TTL_MS = 5 * 60000;
const FRAMES_MIN = 2;
const FRAMES_MAX = 5;
/* Sfida numero (anti-proxy): a ogni round il server emette un numero a due
 * cifre che il docente mostra a schermo; la PWA del corsista propone tre
 * opzioni (target + 2 distrattori confondibili) in posizioni diverse per
 * corsista. La sfida vale dalla apertura della finestra del checkpoint fino
 * a ttlSec (default 60s, NON misurato dal client): numero errato, mancante
 * o fuori tempo = checkpoint fallito (sfida_fallita). */
const SFIDA_NUMERO_MODE = ['off', 'manuale', 'automatico', 'casuale'];
const SFIDA_NUMERO_TTL_DEFAULT = 60;
const SFIDA_NUMERO_TTL_MIN = 15;
const SFIDA_NUMERO_TTL_MAX = 3600;
const SFIDA_NUMERO_ROUND_DEFAULT = 1;
/* Sorgente della cattura biometrica: con Zoom/Meet il corsista e' sul PC,
 * la foto parte dalla camera del dispositivo corrente (pc | telefono). */
const SORGENTI = ['pc', 'telefono'];
/* Registro dei corsi: il docente firma i 5 momenti del registro cartaceo
 * (in ordine, non si salta nessuno), ogni corsista firma la propria riga
 * (entrata e uscita). Ogni firma e' una voce della catena di hash: il
 * registro e' a prova di manipolazione e verificabile come le evidenze. */
const MOMENTI_DOCENTE = ['entrata', 'inizio', 'pausa_entrata', 'pausa_uscita', 'uscita'];
const MOMENTI_CORSISTA = ['entrata', 'uscita'];
const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

function b64uDecode(s) { return Buffer.from(String(s || ''), 'base64url'); }
function b64uEncode(buf) { return Buffer.from(buf).toString('base64url'); }

/* Decodificatore CBOR minimale (RFC 8949): basta per COSE key e
 * attestationObject dei passkey. Lunghezze definite; tag e float gestiti. */
function cborDecodifica(buf) {
  const stato = { p: 0 };
  const valore = cborValore(buf, stato);
  return valore;
}

function cborValore(buf, stato) {
  if (stato.p >= buf.length) throw new Error('cbor: fine buffer');
  const primo = buf[stato.p++];
  const tipo = primo >> 5;
  const info = primo & 0x1f;
  let lunghezza = info;
  if (info >= 24) {
    const nBytes = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : -1;
    if (nBytes < 0 || stato.p + nBytes > buf.length) throw new Error('cbor: lunghezza non valida');
    lunghezza = 0;
    for (let i = 0; i < nBytes; i++) lunghezza = lunghezza * 256 + buf[stato.p++];
  }
  if (tipo === 0) return lunghezza;
  if (tipo === 1) return -1 - lunghezza;
  if (tipo === 2) {
    if (stato.p + lunghezza > buf.length) throw new Error('cbor: byte string troncata');
    const out = buf.subarray(stato.p, stato.p + lunghezza);
    stato.p += lunghezza;
    return Buffer.from(out);
  }
  if (tipo === 3) {
    if (stato.p + lunghezza > buf.length) throw new Error('cbor: text string troncata');
    const out = buf.subarray(stato.p, stato.p + lunghezza).toString('utf8');
    stato.p += lunghezza;
    return out;
  }
  if (tipo === 4) {
    const arr = [];
    for (let i = 0; i < lunghezza; i++) arr.push(cborValore(buf, stato));
    return arr;
  }
  if (tipo === 5) {
    const mappa = {};
    for (let i = 0; i < lunghezza; i++) {
      const chiave = cborValore(buf, stato);
      mappa[typeof chiave === 'object' ? Buffer.from(chiave).toString('hex') : String(chiave)] = cborValore(buf, stato);
    }
    return mappa;
  }
  if (tipo === 6) return cborValore(buf, stato);
  if (tipo === 7) {
    if (info === 20) return false;
    if (info === 21) return true;
    if (info === 22 || info === 23) return null;
    if (info === 25) return mezzaPrecisione(lunghezza);
    if (info === 26) {
      const parti = new Uint8Array(4);
      parti[0] = (lunghezza >>> 24) & 255; parti[1] = (lunghezza >>> 16) & 255;
      parti[2] = (lunghezza >>> 8) & 255; parti[3] = lunghezza & 255;
      return new DataView(parti.buffer).getFloat32(0);
    }
    if (info === 27) {
      const parti = new Uint8Array(8);
      for (let i = 0; i < 8; i++) parti[i] = Number((BigInt(lunghezza) >> BigInt((7 - i) * 8)) & BigInt(255));
      return new DataView(parti.buffer).getFloat64(0);
    }
    throw new Error('cbor: tipo semplice non supportato');
  }
  throw new Error('cbor: tipo non supportato');
}

function mezzaPrecisione(h) {
  const esp = (h >> 10) & 0x1f;
  const mant = h & 0x3ff;
  const segno = h & 0x8000 ? -1 : 1;
  if (esp === 0) return segno * Math.pow(2, -14) * (mant / 1024);
  if (esp === 31) return mant ? NaN : (segno * Infinity);
  return segno * Math.pow(2, esp - 15) * (1 + mant / 1024);
}

/* COSE key ES256 (P-256) → JWK per crypto.createPublicKey. */
function cosePerJwk(cose) {
  if (!cose || cose[1] !== 2 || cose['3'] !== -7) return null;
  const x = cose['-2'];
  const y = cose['-3'];
  if (!Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) return null;
  return { kty: 'EC', crv: 'P-256', x: b64uEncode(x), y: b64uEncode(y) };
}

function chiaveDaJwk(jwk) {
  try { return crypto.createPublicKey({ key: jwk, format: 'jwk' }); } catch (_) { return null; }
}

/* authData: rpIdHash(32) + flags(1) + signCount(4) [+ attestedCredentialData]. */
function leggiAuthData(authData) {
  if (!Buffer.isBuffer(authData) || authData.length < 37) return null;
  const flags = authData[32];
  const signCount = authData.readUInt32BE(33);
  return { flags, signCount };
}

function leggiAttestedCredentialData(authData) {
  if (!(authData[32] & FLAG_AT)) return null;
  const lunghezza = authData.readUInt16BE(37 + 16);
  const credId = authData.subarray(55, 55 + lunghezza);
  if (credId.length !== lunghezza) return null;
  let cose;
  try { cose = cborDecodifica(authData.subarray(55 + lunghezza)); } catch (_) { return null; }
  const jwk = cosePerJwk(cose);
  if (!jwk) return null;
  return { credId: b64uEncode(credId), jwk };
}

function leggiClientData(clientDataB64u) {
  try {
    const dati = JSON.parse(b64uDecode(clientDataB64u).toString('utf8'));
    if (!dati || typeof dati !== 'object') return null;
    return dati;
  } catch (_) { return null; }
}

function now() { return Date.now(); }
function sha256hex(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function randomHex(bytes) { return crypto.randomBytes(bytes).toString('hex'); }

function idSessione() { return 'at' + randomHex(10); }
function tokenCorsista() { return TOKEN_CORSISTA_PREFIX + randomHex(24); }
function tokenDocente() { return TOKEN_DOCENTE_PREFIX + randomHex(24); }

/* ---------- Convenzione unica della catena di hash ----------
 * L'hash di una voce e' SEMPRE calcolato con (prev, n, ts, tipo, dettaglio)
 * dove n e' l'indice della voce nella catena (la genesi ha n=0 e prev =
 * l'id della sessione, che lega la catena alla sessione stessa). Le voci
 * di contesto (checkpoint programmati, evidenze) sono collegate alla loro
 * voce di catena con catenaN/catenaTs: nessun ricalcolo divergente. */
function hashVoce(prev, n, ts, tipo, dettaglio) {
  return sha256hex([prev, n, ts, tipo, dettaglio].join('|'));
}

function firmaEsito(segreto, esito) {
  return crypto.createHmac('sha256', String(segreto || '')).update(JSON.stringify(esito)).digest('hex');
}

function verificaFirmaEsito(segreto, esito, firma) {
  const attesa = firmaEsito(segreto, esito);
  const a = Buffer.from(attesa);
  const b = Buffer.from(String(firma || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------- Policy di verifica della sessione ----------
 * sfidaNumero: off (mai) | manuale (solo su richiesta docente/piattaforma)
 * | automatico (a ogni checkpoint) | casuale (roundMax checkpoint scelti a
 * sorte all'attivazione). Esecuzione SOLO server-side: il target non viene
 * mai esposto alla PWA, che vede solo le tre opzioni in ordine pseudo-
 * casuale deterministico per corsista. */
function normalizzaVerifica(input) {
  const v = input && typeof input === 'object' ? input : {};
  const modalita = v.sfidaNumero === undefined ? 'off' : String(v.sfidaNumero);
  if (SFIDA_NUMERO_MODE.indexOf(modalita) === -1) {
    return { ok: false, stato: 400, codice: 'verifica_non_valida', error: 'verifica.sfidaNumero deve essere uno di: ' + SFIDA_NUMERO_MODE.join(', ') };
  }
  const roundMax = v.roundMax === undefined ? SFIDA_NUMERO_ROUND_DEFAULT : Number(v.roundMax);
  if (!Number.isInteger(roundMax) || roundMax < 1 || roundMax > CHECKPOINT_MAX) {
    return { ok: false, stato: 400, codice: 'verifica_non_valida', error: 'verifica.roundMax deve essere un intero da 1 a ' + CHECKPOINT_MAX };
  }
  const ttlSec = v.ttlSec === undefined ? SFIDA_NUMERO_TTL_DEFAULT : Number(v.ttlSec);
  if (!Number.isInteger(ttlSec) || ttlSec < SFIDA_NUMERO_TTL_MIN || ttlSec > SFIDA_NUMERO_TTL_MAX) {
    return { ok: false, stato: 400, codice: 'verifica_non_valida', error: 'verifica.ttlSec deve essere un intero da ' + SFIDA_NUMERO_TTL_MIN + ' a ' + SFIDA_NUMERO_TTL_MAX + ' secondi' };
  }
  return { ok: true, valore: { sfidaNumero: modalita, roundMax, ttlSec } };
}

const VERIFICA_DEFAULT = Object.freeze(normalizzaVerifica(undefined).valore);

/* Distrattori confondibili del target: cifre invertite (47 -> 74) e cifre
 * adiacenti (47 -> 41/48). Deterministici: lo stesso target genera sempre
 * gli stessi distrattori, cambia solo l'ordine di presentazione. */
function distrattoriDi(target) {
  const a = Math.floor(target / 10);
  const b = target % 10;
  const c = [];
  const invertito = b * 10 + a;
  if (invertito >= 10 && invertito !== target) c.push(invertito);
  for (const delta of [1, 9, 2]) {
    const d = a * 10 + ((b + delta) % 10);
    if (d >= 10 && d !== target && !c.includes(d)) c.push(d);
    if (c.length >= 2) break;
  }
  let k = 0;
  while (c.length < 2) {
    const cand = 10 + ((target - 10 + 7 * (k + 1)) % 90);
    if (cand !== target && !c.includes(cand)) c.push(cand);
    k++;
  }
  return c.slice(0, 2);
}

/* ---------- Validazione input di creazione sessione ----------
 * Ritorna il valore normalizzato (corso, corsisti, finestra, checkpoint,
 * tolleranzaMin, sogliaPercentuale) o un errore con codice strutturato. */
function validateSessioneInput(input) {
  const v = input && typeof input === 'object' ? input : {};
  const corso = String(v.corso || '').trim();
  if (corso.length < 2 || corso.length > CORSO_MAX) {
    return { ok: false, stato: 400, codice: 'corso_non_valido', error: 'Il nome del corso deve avere da 2 a ' + CORSO_MAX + ' caratteri' };
  }
  const inizioAt = Number(v.inizioAt);
  const fineAt = Number(v.fineAt);
  if (!Number.isFinite(inizioAt) || !Number.isFinite(fineAt) || fineAt <= inizioAt) {
    return { ok: false, stato: 400, codice: 'finestra_non_valida', error: 'Serve una finestra valida: inizioAt < fineAt (millisecondi)' };
  }
  if (!Array.isArray(v.corsisti) || v.corsisti.length < 1 || v.corsisti.length > CORSISTI_MAX) {
    return { ok: false, stato: 400, codice: 'corsisti_non_validi', error: 'Serve una lista di 1 a ' + CORSISTI_MAX + ' corsisti' };
  }
  const corsisti = [];
  const visti = new Set();
  for (const c of v.corsisti) {
    const nome = String((c && c.nome) || '').trim();
    const email = String((c && c.email) || '').trim().toLowerCase();
    if (nome.length < 2 || nome.length > CORSISTA_NOME_MAX) {
      return { ok: false, stato: 400, codice: 'corsista_non_valido', error: 'Nome corsista non valido (2-' + CORSISTA_NOME_MAX + ' caratteri): ' + nome.slice(0, 40) };
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, stato: 400, codice: 'corsista_non_valido', error: 'Email corsista non valida: ' + email.slice(0, 60) };
    }
    const chiave = email || nome.toLowerCase();
    if (visti.has(chiave)) {
      return { ok: false, stato: 400, codice: 'corsista_duplicato', error: 'Corsista duplicato: ' + nome.slice(0, 60) };
    }
    visti.add(chiave);
    corsisti.push({ id: randomHex(8), nome, email });
  }
  const checkpointCount = v.checkpointCount === undefined ? CHECKPOINT_DEFAULT : Number(v.checkpointCount);
  if (!Number.isInteger(checkpointCount) || checkpointCount < 1 || checkpointCount > CHECKPOINT_MAX) {
    return { ok: false, stato: 400, codice: 'checkpoint_non_validi', error: 'checkpointCount deve essere un intero da 1 a ' + CHECKPOINT_MAX };
  }
  const tolleranzaMin = v.tolleranzaMin === undefined ? TOLLERANZA_MIN_DEFAULT : Number(v.tolleranzaMin);
  if (!Number.isInteger(tolleranzaMin) || tolleranzaMin < 1 || tolleranzaMin > TOLLERANZA_MIN_MAX) {
    return { ok: false, stato: 400, codice: 'tolleranza_non_valida', error: 'tolleranzaMin deve essere un intero da 1 a ' + TOLLERANZA_MIN_MAX + ' minuti' };
  }
  const sogliaPercentuale = v.sogliaPercentuale === undefined ? SOGLIA_PERCENTUALE_DEFAULT : Number(v.sogliaPercentuale);
  if (!Number.isFinite(sogliaPercentuale) || sogliaPercentuale < 1 || sogliaPercentuale > 100) {
    return { ok: false, stato: 400, codice: 'soglia_non_valida', error: 'sogliaPercentuale deve essere un numero da 1 a 100' };
  }
  /* Docente opzionale (firmatario del registro): per gli enti Meet/Zoom e'
   * l'ORGANIZER dell'ICS, per le piattaforme API arriva nel corpo. */
  let docente = null;
  if (v.docente !== undefined && v.docente !== null) {
    const nomeD = String((v.docente && v.docente.nome) || '').trim();
    const emailD = String((v.docente && v.docente.email) || '').trim().toLowerCase();
    if (nomeD.length < 2 || nomeD.length > CORSISTA_NOME_MAX) {
      return { ok: false, stato: 400, codice: 'docente_non_valido', error: 'Nome docente non valido (2-' + CORSISTA_NOME_MAX + ' caratteri)' };
    }
    if (emailD && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailD)) {
      return { ok: false, stato: 400, codice: 'docente_non_valido', error: 'Email docente non valida: ' + emailD.slice(0, 60) };
    }
    docente = { nome: nomeD, email: emailD };
  }
  /* Impostazione del corso: le firme dei corsisti sul registro si possono
   * disattivare (webinar, meeting interni): la presenza resta provata
   * dalle evidenze, il docente firma comunque i 5 momenti. */
  const firmeCorsisti = v.firmeCorsisti === undefined ? true : v.firmeCorsisti === true;
  const webhookUrl = String(v.webhookUrl || '').trim();
  if (webhookUrl && webhookUrl.length > 500) {
    return { ok: false, stato: 400, codice: 'webhook_non_valido', error: 'webhookUrl troppo lungo (max 500)' };
  }
  const verifica = normalizzaVerifica(v.verifica);
  if (!verifica.ok) return verifica;
  return {
    ok: true,
    valore: { corso, inizioAt, fineAt, corsisti, docente, firmeCorsisti, checkpointCount, tolleranzaMin, sogliaPercentuale, webhookUrl, verificaIdentita: v.verificaIdentita === true, verifica: verifica.valore, diProva: v.diProva === true }
  };
}

/* ---------- Store delle sessioni (RAM + persistenza durabile) ---------- */

function createSessioniStore(opts) {
  const load = (opts && opts.load) || (() => null);
  const save = (opts && opts.save) || (() => {});
  const nowFn = (opts && typeof opts.clock === 'function' && opts.clock) || now;
  const sessioni = new Map();

  function rigaPersistente(s) {
    return {
      id: s.id, partnerId: s.partnerId, corso: s.corso, inizioAt: s.inizioAt, fineAt: s.fineAt,
      corsisti: s.corsisti, checkpointCount: s.checkpointCount, tolleranzaMin: s.tolleranzaMin,
      sogliaPercentuale: s.sogliaPercentuale, webhookUrl: s.webhookUrl, status: s.status,
      createdAt: s.createdAt, segreto: s.segreto, checkpoints: s.checkpoints,
      catena: s.catena, evidenze: s.evidenze, esiti: s.esiti, chiusaAt: s.chiusaAt || null,
      tokensHash: s.tokensHash || [], firmeUltimo: s.firmeUltimo || [], allarmiN: s.allarmiN || [],
      credenziali: s.credenziali || [], sfide: s.sfide || [],
      docente: s.docente || null, docenteTokenHash: s.docenteTokenHash || null, firme: s.firme || [],
      firmeCorsisti: s.firmeCorsisti !== false,
      verifica: s.verifica || null, sfidaNumeri: s.sfidaNumeri || []
    };
  }

  function aggiungi(s) {
    sessioni.set(String(s.id), s);
    persist();
    return s;
  }

  function persist() {
    try { save(Array.from(sessioni.values()).map(rigaPersistente)); } catch (_) { /* best-effort */ }
  }

  function hydrate(rows) {
    if (!Array.isArray(rows)) return 0;
    let n = 0;
    for (const r of rows) {
      if (!r || !/^[a-z0-9]{6,40}$/.test(String(r.id))) continue;
      sessioni.set(String(r.id), {
        id: String(r.id),
        partnerId: String(r.partnerId || ''),
        corso: String(r.corso || ''),
        inizioAt: Number(r.inizioAt) || 0,
        fineAt: Number(r.fineAt) || 0,
        corsisti: Array.isArray(r.corsisti) ? r.corsisti : [],
        checkpointCount: Number(r.checkpointCount) || CHECKPOINT_DEFAULT,
        tolleranzaMin: Number(r.tolleranzaMin) || TOLLERANZA_MIN_DEFAULT,
        sogliaPercentuale: Number(r.sogliaPercentuale) || SOGLIA_PERCENTUALE_DEFAULT,
        webhookUrl: String(r.webhookUrl || ''),
        status: STATI.includes(r.status) ? r.status : 'programmata',
        createdAt: Number(r.createdAt) || nowFn(),
        segreto: String(r.segreto || ''),
        checkpoints: Array.isArray(r.checkpoints) ? r.checkpoints : [],
        catena: Array.isArray(r.catena) ? r.catena : [],
        evidenze: Array.isArray(r.evidenze) ? r.evidenze : [],
        esiti: Array.isArray(r.esiti) ? r.esiti : [],
        chiusaAt: Number(r.chiusaAt) || null,
        tokensHash: Array.isArray(r.tokensHash) ? r.tokensHash : [],
        firmeUltimo: Array.isArray(r.firmeUltimo) ? r.firmeUltimo : [],
        allarmiN: Array.isArray(r.allarmiN) ? r.allarmiN : [],
        credenziali: Array.isArray(r.credenziali) ? r.credenziali : [],
        sfide: Array.isArray(r.sfide) ? r.sfide : [],
        docente: (r.docente && typeof r.docente === 'object') ? r.docente : null,
        docenteTokenHash: String(r.docenteTokenHash || '') || null,
        firme: Array.isArray(r.firme) ? r.firme : [],
        firmeCorsisti: r.firmeCorsisti !== false,
        verifica: (r.verifica && typeof r.verifica === 'object') ? {
          sfidaNumero: SFIDA_NUMERO_MODE.indexOf(r.verifica.sfidaNumero) !== -1 ? r.verifica.sfidaNumero : 'off',
          roundMax: Number.isInteger(r.verifica.roundMax) ? r.verifica.roundMax : SFIDA_NUMERO_ROUND_DEFAULT,
          ttlSec: Number.isInteger(r.verifica.ttlSec) ? r.verifica.ttlSec : SFIDA_NUMERO_TTL_DEFAULT
        } : null,
        sfidaNumeri: Array.isArray(r.sfidaNumeri) ? r.sfidaNumeri : []
      });
      n++;
    }
    return n;
  }

  hydrate(load());

  return {
    get(id) { return sessioni.get(String(id || '')) || null; },
    delPartner(partnerId, id) {
      const s = sessioni.get(String(id || ''));
      if (!s || s.partnerId !== String(partnerId || '')) return null;
      sessioni.delete(String(id));
      persist();
      return s;
    },
    delPartnerTutte(partnerId) {
      let n = 0;
      for (const [id, s] of [...sessioni.entries()]) {
        if (s.partnerId === String(partnerId || '')) { sessioni.delete(id); n++; }
      }
      if (n) persist();
      return n;
    },
    aggiungi,
    lista(partnerId) {
      return Array.from(sessioni.values()).filter((s) => s.partnerId === String(partnerId || ''));
    },
    tutte() { return Array.from(sessioni.values()); },
    contaPartner(partnerId) { return this.lista(partnerId).length; },
    MAX_PER_PIATTAFORMA: SESSIONI_MAX_PER_PIATTAFORMA,
    persist,
    hydrate
  };
}

/* ---------- Motore ---------- */

function createAttendEngine(opts) {
  const store = opts && opts.store;
  const nowFn = (opts && typeof opts.clock === 'function' && opts.clock) || now;
  const salvaFoto = (opts && typeof opts.salvaFoto === 'function' && opts.salvaFoto) || null;
  /* Marca temporale RFC 3161 (best effort) per il registro verificabile:
   * passata dal server (che ha la rete e la config TSA), il motore resta puro. */
  const tsaFn = (opts && typeof opts.tsaFn === 'function' && opts.tsaFn) || null;
  /* Origini WebAuthn ammesse: la PWA corsista puo' vivere su piu' domini
   * (servizio diretto sull'API + pagina canonica sul frontend V6 Impresa):
   * il clientDataJSON e' valido se la sua origin e' una di quelle configurate. */
  const originiAmmesse = (() => {
    const singola = (opts && String(opts.origine || '').trim()) || '';
    const lista = (opts && Array.isArray(opts.origini) ? opts.origini : [])
      .map((o) => String(o || '').trim().replace(/\/$/, ''))
      .filter(Boolean);
    if (singola) lista.push(singola.replace(/\/$/, ''));
    return new Set(lista);
  })();

  /* Sfida single-use legata a (corsista, tipo, checkpoint): la PWA la firma
   * con la passkey; la verifica consuma la sfida (niente replay). */
  function sfidaCorrente(s, corsistaId, tipo, n) {
    const t = nowFn();
    s.sfide = (s.sfide || []).filter((f) => !f.usata && f.scadenza > t);
    let f = s.sfide.find((x) => x.corsistaId === corsistaId && x.tipo === tipo && x.n === n);
    if (!f) {
      f = { corsistaId, tipo, n, valore: randomHex(32), scadenza: t + SFIDA_TTL_MS };
      s.sfide.push(f);
      store.persist();
    }
    return { valore: f.valore, scadenza: f.scadenza };
  }

  function consumaSfida(s, corsistaId, tipo, n, valore) {
    const t = nowFn();
    s.sfide = (s.sfide || []).filter((f) => !f.usata && f.scadenza > t);
    const f = s.sfide.find((x) => x.corsistaId === corsistaId && x.tipo === tipo && x.n === n);
    if (!f || f.valore !== String(valore || '')) return false;
    f.usata = true;
    return true;
  }

  function verificaClientData(s, clientDataB64u, tipoAtteso, sfidaValore) {
    const dati = leggiClientData(clientDataB64u);
    if (!dati) return { ok: false, stato: 400, codice: 'client_data_non_valido', error: 'clientDataJSON non decodificabile' };
    if (dati.type !== tipoAtteso) return { ok: false, stato: 400, codice: 'tipo_webauthn_errato', error: 'Tipo WebAuthn non atteso (' + tipoAtteso + ')' };
    if (dati.challenge !== sfidaValore) return { ok: false, stato: 400, codice: 'sfida_non_valida', error: 'Sfida non valida o gia\u2019 usata' };
    const origin = String(dati.origin || '').replace(/\/$/, '');
    if (!originiAmmesse.size || !originiAmmesse.has(origin)) return { ok: false, stato: 403, codice: 'origine_non_valida', error: 'Origine non corrispondente a quelle configurate' };
    return { ok: true };
  }

  function pushVoce(s, tipo, dettaglio, ts) {
    const t = Number.isFinite(ts) ? ts : nowFn();
    const prev = s.catena.length ? s.catena[s.catena.length - 1].hash : s.id;
    const n = s.catena.length;
    const voce = { n, ts: t, tipo, dettaglio, hash: hashVoce(prev, n, t, tipo, dettaglio) };
    s.catena.push(voce);
    return voce;
  }

  /* ---------- Sfida numero (anti-proxy) ---------- */

  function sfidaNumeroPer(s, n) {
    return (s.sfidaNumeri || []).find((f) => f.n === n) || null;
  }

  /* Emissione di un round: target server-side, scadenza = apertura finestra
   * + ttlSec (mai oltre la fine della finestra di risposta). Nella catena
   * entra solo l'impronta del target: il numero resta segreto fino alla
   * consegna, l'impronta permette di provarlo dopo. */
  function emettiSfida(s, n, origine, richiestoDa, ts) {
    const t = Number.isFinite(ts) ? ts : nowFn();
    const cp = s.checkpoints.find((c) => c.n === n);
    if (!cp) return null;
    const pol = s.verifica || VERIFICA_DEFAULT;
    const tollMs = s.tolleranzaMin * 60000;
    const apertoDa = cp.ts - tollMs;
    const fineFinestra = cp.ts + tollMs * RITARDO_MOLTIPLICATORE;
    const scadenza = Math.min(Math.max(apertoDa, t) + pol.ttlSec * 1000, fineFinestra);
    const target = 10 + Math.floor(Math.random() * 90);
    const f = {
      n, target, scadenzaTs: scadenza, origine: origine || 'automatico',
      richiestoDa: richiestoDa || null, createdAt: t,
      targetHash: sha256hex('sfida-numero|' + n + '|' + target)
    };
    s.sfidaNumeri = (s.sfidaNumeri || []).filter((x) => x.n !== n);
    s.sfidaNumeri.push(f);
    pushVoce(s, 'sfida_numero', JSON.stringify({ n, scadenzaTs: scadenza, origine: f.origine, targetHash: f.targetHash }), t);
    return f;
  }

  /* Programma i round automatici/casuali all'attivazione della sessione. */
  function programmaSfideNumero(s, ts) {
    const pol = s.verifica || VERIFICA_DEFAULT;
    if (pol.sfidaNumero !== 'automatico' && pol.sfidaNumero !== 'casuale') return;
    let bersagli = s.checkpoints.map((c) => c.n);
    if (pol.sfidaNumero === 'casuale') {
      const pool = bersagli.slice();
      bersagli = [];
      const k = Math.min(pol.roundMax, pool.length);
      for (let i = 0; i < k; i++) bersagli.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    }
    for (const n of bersagli) emettiSfida(s, n, pol.sfidaNumero, null, ts);
  }

  /* Le tre opzioni della PWA: target + 2 distrattori, ordine pseudo-casuale
   * DETERMINISTICO per (corsista, round) via HMAC: posizioni diverse per
   * corsista, identiche ad ogni riapertura (nessuna fuga di informazioni). */
  function opzioniSfida(s, corsistaId, f) {
    const arr = [f.target].concat(distrattoriDi(f.target)).slice(0, 3);
    const mac = crypto.createHmac('sha256', String(s.segreto || '')).update('opzioni-sfida|' + corsistaId + '|' + f.n).digest();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = mac[i % mac.length] % (i + 1);
      const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }

  /* Round manuale su richiesta (docente dalla PWA o piattaforma via API):
   * si aggancia al primo checkpoint ancora aperto o futuro senza sfida. */
  function apriSfidaSuSessione(s, richiestoDa, ts) {
    if (s.status !== 'attiva') {
      return { ok: false, stato: 409, codice: 'sessione_non_attiva', error: 'La sessione non e\u2019 attiva (' + s.status + ')' };
    }
    const pol = s.verifica || VERIFICA_DEFAULT;
    if (pol.sfidaNumero === 'off') {
      return { ok: false, stato: 409, codice: 'sfida_disattivata', error: 'La sfida numero e\u2019 disattivata per questa sessione' };
    }
    const t = Number.isFinite(ts) ? ts : nowFn();
    const tollMs = s.tolleranzaMin * 60000;
    const cp = s.checkpoints.find((c) => !sfidaNumeroPer(s, c.n) && c.ts + tollMs >= t && !s.evidenze.some((e) => e.n === c.n));
    if (!cp) {
      return { ok: false, stato: 409, codice: 'nessun_checkpoint_disponibile', error: 'Nessun checkpoint disponibile per una nuova sfida' };
    }
    const f = emettiSfida(s, cp.n, 'manuale', richiestoDa, t);
    store.persist();
    return { ok: true, sfida: { n: f.n, target: f.target, scadenzaTs: f.scadenzaTs, apertoDa: cp.ts - tollMs, origine: f.origine } };
  }

  function apriSfidaNumero(partnerId, id, richiestoDa) {
    const s = store.get(id);
    if (!s || s.partnerId !== String(partnerId || '')) {
      return { ok: false, stato: 404, codice: 'sessione_non_trovata', error: 'Sessione non trovata' };
    }
    return apriSfidaSuSessione(s, richiestoDa);
  }

  /* Schermo del docente: il round attivo (o il prossimo programmato) col
   * target in chiaro, da mostrare al proiettore. */
  function statoSfidaDocente(tokenRaw) {
    const a = autenticaDocente(tokenRaw);
    if (!a.ok) return a;
    const s = a.sessione;
    const t = nowFn();
    const tollMs = s.tolleranzaMin * 60000;
    /* A schermo: prima il round attivo adesso, altrimenti il prossimo che
     * si aprira' (il docente sa quando mostrare il numero). */
    const vivi = [];
    for (const f of (s.sfidaNumeri || [])) {
      const cp = s.checkpoints.find((c) => c.n === f.n);
      if (!cp) continue;
      const apertoDa = cp.ts - tollMs;
      if (t > f.scadenzaTs) continue;
      vivi.push({ n: f.n, target: f.target, scadenzaTs: f.scadenzaTs, apertoDa, attiva: t >= apertoDa && t <= f.scadenzaTs, origine: f.origine });
    }
    vivi.sort((a, b) => (b.attiva - a.attiva) || (a.apertoDa - b.apertoDa));
    const sfida = vivi[0] || null;
    return { ok: true, modalita: (s.verifica || VERIFICA_DEFAULT).sfidaNumero, sfida, serverTs: t };
  }

  function apriSfidaDocente(tokenRaw, richiestoDa) {
    const a = autenticaDocente(tokenRaw);
    if (!a.ok) return a;
    return apriSfidaSuSessione(a.sessione, richiestoDa || 'docente');
  }

  function programmaCheckpoints(s, ts) {
    if (s.checkpoints.length) return;
    const durata = s.fineAt - s.inizioAt;
    const margine = Math.min(s.tolleranzaMin * 60000 * RITARDO_MOLTIPLICATORE, Math.floor(durata / 10));
    const utile = durata - margine * 2;
    if (utile <= 0) return;
    const scelti = [];
    for (let i = 0; i < s.checkpointCount; i++) {
      scelti.push(s.inizioAt + margine + Math.floor(Math.random() * utile));
    }
    scelti.sort((a, b) => a - b);
    for (const tsCheckpoint of scelti) {
      const voce = pushVoce(s, 'checkpoint_programmato', JSON.stringify({ ts: tsCheckpoint }), ts);
      s.checkpoints.push({ n: s.checkpoints.length + 1, ts: tsCheckpoint, catenaN: voce.n, catenaTs: voce.ts });
    }
    programmaSfideNumero(s, ts);
    store.persist();
  }

  function vistaCorsista(s, c) {
    const evidenzeC = s.evidenze.filter((e) => e.corsistaId === c.id);
    const esito = s.esiti.find((e) => e.corsistaId === c.id) || null;
    return {
      id: c.id,
      nome: c.nome,
      email: c.email || null,
      evidenze: evidenzeC.map((e) => ({ n: e.n, ts: e.ts, esito: e.esito, fotoSha256: e.fotoSha256, sorgente: e.sorgente || null, numeroOk: e.numeroOk === undefined ? null : e.numeroOk })),
      esito: esito ? { esito: esito.esito, continuita: esito.continuita, presenti: esito.presenti, totali: esito.totali } : null
    };
  }

  /* Vista pubblica della sessione: mai tokenHash, mai segreto, mai i token
   * raw dei corsista (vanno solo in risposta alla creazione). */
  function vista(s) {
    return {
      id: s.id,
      partnerId: s.partnerId,
      corso: s.corso,
      inizioAt: s.inizioAt,
      fineAt: s.fineAt,
      status: s.status,
      createdAt: s.createdAt,
      chiusaAt: s.chiusaAt,
      checkpointCount: s.checkpointCount,
      tolleranzaMin: s.tolleranzaMin,
      sogliaPercentuale: s.sogliaPercentuale,
      verificaIdentita: s.verificaIdentita === true,
      verifica: s.verifica ? { sfidaNumero: s.verifica.sfidaNumero, roundMax: s.verifica.roundMax, ttlSec: s.verifica.ttlSec } : { sfidaNumero: 'off', roundMax: SFIDA_NUMERO_ROUND_DEFAULT, ttlSec: SFIDA_NUMERO_TTL_DEFAULT },
      sfideNumero: (s.sfidaNumeri || []).map((f) => ({ n: f.n, scadenzaTs: f.scadenzaTs, origine: f.origine })),
      diProva: s.diProva === true,
      docente: s.docente || null,
      firmeCorsisti: s.firmeCorsisti !== false,
      firme: (s.firme || []).map((f) => ({ ruolo: f.ruolo, momento: f.momento, corsistaId: f.corsistaId || null, nome: f.nome, ts: f.ts, catenaN: f.catenaN })),
      checkpoints: s.checkpoints.map((c) => ({ n: c.n, ts: c.ts, catenaN: c.catenaN, catenaTs: c.catenaTs })),
      corsisti: s.corsisti.map((c) => vistaCorsista(s, c)),
      catenaLunghezza: s.catena.length,
      catenaIntegra: verificaCatena(s).integra
    };
  }

  function verificaCatena(s) {
    let prev = s.id;
    for (let i = 0; i < s.catena.length; i++) {
      const voce = s.catena[i];
      const atteso = hashVoce(prev, voce.n, voce.ts, voce.tipo, voce.dettaglio);
      if (voce.n !== i) return { integra: false, lunghezza: s.catena.length, rottura: 'indice' };
      if (voce.hash !== atteso) return { integra: false, lunghezza: s.catena.length, rottura: voce.n };
      prev = voce.hash;
    }
    return { integra: true, lunghezza: s.catena.length };
  }

  function creaSessione(partnerId, input) {
    const v = validateSessioneInput(input);
    if (!v.ok) return v;
    if (store.contaPartner(partnerId) >= SESSIONI_MAX_PER_PIATTAFORMA) {
      return { ok: false, stato: 429, codice: 'quota_sessioni', error: 'Raggiunto il massimo di ' + SESSIONI_MAX_PER_PIATTAFORMA + ' sessioni per piattaforma' };
    }
    const s = {
      id: idSessione(),
      partnerId: String(partnerId || ''),
      corso: v.valore.corso,
      inizioAt: v.valore.inizioAt,
      fineAt: v.valore.fineAt,
      diProva: v.valore.diProva === true,
      corsisti: v.valore.corsisti,
      checkpointCount: v.valore.checkpointCount,
      tolleranzaMin: v.valore.tolleranzaMin,
      sogliaPercentuale: v.valore.sogliaPercentuale,
      webhookUrl: v.valore.webhookUrl,
      verificaIdentita: v.valore.verificaIdentita,
      verifica: v.valore.verifica,
      sfidaNumeri: [],
      status: 'programmata',
      createdAt: nowFn(),
      segreto: randomHex(32),
      checkpoints: [],
      catena: [],
      evidenze: [],
      esiti: [],
      chiusaAt: null,
      docente: v.valore.docente,
      docenteTokenHash: null,
      firme: [],
      firmeCorsisti: v.valore.firmeCorsisti
    };
    pushVoce(s, 'genesi', JSON.stringify({ corso: s.corso, inizioAt: s.inizioAt, fineAt: s.fineAt, corsisti: s.corsisti.length }));
    /* I token raw dei corsista tornano UNA volta sola: al server serve per
     * costruire i link PWA, al motore resta solo l'hash. */
    const tokens = s.corsisti.map((c) => ({ id: c.id, nome: c.nome, token: tokenCorsista() }));
    s.tokensHash = tokens.map((t) => ({ corsistaId: t.id, tokenHash: sha256hex(t.token) }));
    /* Il token del docente vale come la penna del registro: raw una volta
     * sola in risposta alla creazione, al motore resta solo l'hash. */
    let docenteToken = null;
    if (s.docente) {
      docenteToken = tokenDocente();
      s.docenteTokenHash = sha256hex(docenteToken);
    }
    store.aggiungi(s);
    return { ok: true, sessione: vista(s), tokens, docenteToken, webhook: WEBHOOK_EVENTI[0] };
  }

  function autenticaToken(tokenRaw) {
    const token = String(tokenRaw || '').trim();
    if (!token.startsWith(TOKEN_CORSISTA_PREFIX)) return { ok: false, stato: 401, codice: 'token_non_valido', error: 'Token corsista non valido' };
    const tokenHash = sha256hex(token);
    for (const s of store.tutte()) {
      const t = (s.tokensHash || []).find((x) => x.tokenHash === tokenHash);
      if (t) return { ok: true, sessione: s, corsistaId: t.corsistaId };
    }
    return { ok: false, stato: 401, codice: 'token_non_valido', error: 'Token corsista non valido' };
  }

  function autenticaDocente(tokenRaw) {
    const token = String(tokenRaw || '').trim();
    if (!token.startsWith(TOKEN_DOCENTE_PREFIX)) return { ok: false, stato: 401, codice: 'token_docente_non_valido', error: 'Token docente non valido' };
    const tokenHash = sha256hex(token);
    const s = store.tutte().find((x) => x.docenteTokenHash === tokenHash);
    if (!s) return { ok: false, stato: 401, codice: 'token_docente_non_valido', error: 'Token docente non valido' };
    return { ok: true, sessione: s };
  }

  /* ---------- Registro dei corsi (firme in catena) ---------- */

  function dentroFinestra(s, t) {
    const margine = s.tolleranzaMin * 60000;
    return t >= s.inizioAt - margine && t <= s.fineAt + margine * RITARDO_MOLTIPLICATORE;
  }

  function firmaVoce(s, ruolo, momento, attoreId, nome, ts) {
    const voce = pushVoce(s, 'firma_registro', JSON.stringify({ ruolo, momento, attore: attoreId }), ts);
    const firma = { ruolo, momento, nome, ts, catenaN: voce.n, catenaTs: voce.ts };
    if (attoreId) firma.corsistaId = attoreId;
    s.firme.push(firma);
    store.persist();
    return firma;
  }

  function firmaRegistroDocente(tokenRaw, momento) {
    const a = autenticaDocente(tokenRaw);
    if (!a.ok) return a;
    const s = a.sessione;
    const m = String(momento || '').trim();
    if (!MOMENTI_DOCENTE.includes(m)) {
      return { ok: false, stato: 400, codice: 'momento_non_valido', error: 'Momento non valido: usa ' + MOMENTI_DOCENTE.join(', ') };
    }
    const t = nowFn();
    if (s.status === 'chiusa') {
      return { ok: false, stato: 409, codice: 'sessione_chiusa', error: 'Sessione gia\u2019 chiusa: il registro non accetta firme' };
    }
    if (!dentroFinestra(s, t)) {
      return { ok: false, stato: 409, codice: 'fuori_finestra', error: 'Firma fuori dalla finestra della sessione' };
    }
    const precedenti = s.firme.filter((f) => f.ruolo === 'docente').map((f) => f.momento);
    if (precedenti.includes(m)) {
      return { ok: false, stato: 409, codice: 'momento_gia_firmato', error: 'Momento gia\u2019 firmato' };
    }
    /* L'ordine del registro cartaceo non si salta: per firmare un momento
     * devono esistere tutti i precedenti. */
    for (let i = 0; i < MOMENTI_DOCENTE.indexOf(m); i++) {
      if (!precedenti.includes(MOMENTI_DOCENTE[i])) {
        return { ok: false, stato: 409, codice: 'ordine_non_valido', error: 'Prima firma: ' + MOMENTI_DOCENTE[i] };
      }
    }
    const firma = firmaVoce(s, 'docente', m, null, s.docente.nome, t);
    return { ok: true, firma, catenaLunghezza: s.catena.length };
  }

  function firmaRegistroCorsista(tokenRaw, momento) {
    const a = autenticaToken(tokenRaw);
    if (!a.ok) return a;
    const s = a.sessione;
    const m = String(momento || '').trim();
    if (!MOMENTI_CORSISTA.includes(m)) {
      return { ok: false, stato: 400, codice: 'momento_non_valido', error: 'Momento non valido: usa ' + MOMENTI_CORSISTA.join(', ') };
    }
    const t = nowFn();
    if (s.status === 'chiusa') {
      return { ok: false, stato: 409, codice: 'sessione_chiusa', error: 'Sessione gia\u2019 chiusa: il registro non accetta firme' };
    }
    if (!dentroFinestra(s, t)) {
      return { ok: false, stato: 409, codice: 'fuori_finestra', error: 'Firma fuori dalla finestra della sessione' };
    }
    if (s.firmeCorsisti === false) {
      return { ok: false, stato: 403, codice: 'firme_corsisti_disattivate', error: 'Per questo corso le firme dei corsisti non sono attive' };
    }
    const mie = s.firme.filter((f) => f.ruolo === 'corsista' && f.corsistaId === a.corsistaId);
    if (mie.some((f) => f.momento === m)) {
      return { ok: false, stato: 409, codice: 'firma_gia_presente', error: 'Hai gia\u2019 firmato questo momento' };
    }
    if (m === 'entrata' && !s.firme.some((f) => f.ruolo === 'docente' && f.momento === 'entrata')) {
      return { ok: false, stato: 409, codice: 'aula_non_aperta', error: 'Il docente non ha ancora firmato l\u2019entrata' };
    }
    if (m === 'uscita' && !mie.some((f) => f.momento === 'entrata')) {
      return { ok: false, stato: 409, codice: 'entrata_mancante', error: 'Prima firma l\u2019entrata' };
    }
    const c = s.corsisti.find((x) => x.id === a.corsistaId);
    const firma = firmaVoce(s, 'corsista', m, a.corsistaId, c ? c.nome : '', t);
    return { ok: true, firma, catenaLunghezza: s.catena.length };
  }

  function statoCorsista(tokenRaw) {
    const a = autenticaToken(tokenRaw);
    if (!a.ok) return a;
    const s = a.sessione;
    const c = s.corsisti.find((x) => x.id === a.corsistaId);
    const v = vista(s);
    const ora = nowFn();
    const prossimo = s.status === 'attiva'
      ? (s.checkpoints.find((cp) => !s.evidenze.some((e) => e.corsistaId === a.corsistaId && e.n === cp.n)) || null)
      : null;
    const registrata = !!(s.credenziali || []).some((cr) => cr.corsistaId === a.corsistaId);
    let identita = null;
    let sfida = null;
    if (s.verificaIdentita) {
      identita = { richiesta: true, registrata, FRAMES_MIN };
      if (!registrata && s.status !== 'chiusa') sfida = sfidaCorrente(s, a.corsistaId, 'registrazione', 0);
      else if (registrata && prossimo) sfida = sfidaCorrente(s, a.corsistaId, 'checkpoint', prossimo.n);
    }
    /* Sfida numero: tre opzioni (solo una e' il target) mentre la finestra
     * del checkpoint e' aperta e la sfida non e' scaduta. Il target NON
     * viaggia verso il corsista: solo le opzioni mescolate per lui. */
    let numeroSfida = null;
    if (prossimo && s.status === 'attiva') {
      const fn = sfidaNumeroPer(s, prossimo.n);
      if (fn) {
        const apertoDa = prossimo.ts - s.tolleranzaMin * 60000;
        if (ora >= apertoDa && ora <= fn.scadenzaTs) {
          numeroSfida = { n: prossimo.n, opzioni: opzioniSfida(s, a.corsistaId, fn), scadenzaTs: fn.scadenzaTs };
        }
      }
    }
    return {
      ok: true,
      sessione: {
        id: v.id, corso: v.corso, status: v.status, inizioAt: v.inizioAt, fineAt: v.fineAt,
        tolleranzaMin: v.tolleranzaMin, sogliaPercentuale: v.sogliaPercentuale,
        verificaIdentita: v.verificaIdentita,
        checkpoints: v.checkpoints
      },
      io: vistaCorsista(s, c),
      identita,
      sfida,
      numeroSfida,
      registro: s.docente ? {
        docente: s.docente.nome,
        attivo: s.firmeCorsisti !== false,
        momenti: MOMENTI_CORSISTA,
        mieFirme: s.firme.filter((f) => f.ruolo === 'corsista' && f.corsistaId === a.corsistaId).map((f) => ({ momento: f.momento, ts: f.ts })),
        docenteFirme: s.firme.filter((f) => f.ruolo === 'docente').map((f) => ({ momento: f.momento, ts: f.ts }))
      } : null,
      prossimo: prossimo ? { n: prossimo.n, ts: prossimo.ts, scadenzaTs: prossimo.ts + s.tolleranzaMin * 60000 * RITARDO_MOLTIPLICATORE, apertoDa: prossimo.ts - s.tolleranzaMin * 60000 } : null,
      serverTs: ora
    };
  }

  /* Registrazione passkey: prima risposta del corsista crea la credenziale e
   * LEGA il token al dispositivo. La biometria (Face ID / impronta / PIN) non
   * lascia mai il telefono: qui arrivano solo chiave pubblica e firma. */
  function registraCredenziale(tokenRaw, credenziale, tsArrivo) {
    const a = autenticaToken(tokenRaw);
    if (!a.ok) return a;
    const s = a.sessione;
    if (!s.verificaIdentita) return { ok: false, stato: 400, codice: 'verifica_non_richiesta', error: 'Questa sessione non richiede la verifica di identita\u2019' };
    if (s.status === 'chiusa') return { ok: false, stato: 409, codice: 'sessione_non_attiva', error: 'La sessione e\u2019 chiusa' };
    if ((s.credenziali || []).some((cr) => cr.corsistaId === a.corsistaId)) {
      return { ok: false, stato: 409, codice: 'gia_registrato', error: 'Dispositivo gia\u2019 associato a questo corsista' };
    }
    const c = credenziale && typeof credenziale === 'object' ? credenziale : {};
    const datiClient = leggiClientData(c.clientDataJSON);
    if (!datiClient) return { ok: false, stato: 400, codice: 'client_data_non_valido', error: 'clientDataJSON non decodificabile' };
    const sf = sfidaCorrente(s, a.corsistaId, 'registrazione', 0);
    const vd = verificaClientData(s, c.clientDataJSON, 'webauthn.create', sf.valore);
    if (!vd.ok) return vd;
    let attestation;
    try { attestation = cborDecodifica(b64uDecode(c.attestationObject)); } catch (_) {
      return { ok: false, stato: 400, codice: 'attestazione_non_valida', error: 'attestationObject non decodificabile' };
    }
    const authData = attestation && Buffer.isBuffer(attestation.authData) ? attestation.authData : null;
    const ad = leggiAuthData(authData);
    if (!ad) return { ok: false, stato: 400, codice: 'attestazione_non_valida', error: 'authData assente o troppo corto' };
    if (!(ad.flags & FLAG_UP)) return { ok: false, stato: 403, codice: 'utente_non_presente', error: 'Credenziale senza presenza utente (UP)' };
    if (!(ad.flags & FLAG_UV)) return { ok: false, stato: 403, codice: 'utente_non_verificato', error: 'Serve la verifica biometrica o PIN (UV): riprova sbloccando il telefono' };
    const acd = leggiAttestedCredentialData(authData);
    if (!acd) return { ok: false, stato: 400, codice: 'credenziale_non_valida', error: 'Credenziale pubblica ES256 non trovata nell\u2019attestazione' };
    const chiave = chiaveDaJwk(acd.jwk);
    if (!chiave) return { ok: false, stato: 400, codice: 'chiave_non_valida', error: 'Chiave pubblica non valida (serve ES256/P-256)' };
    s.credenziali = s.credenziali || [];
    s.credenziali.push({ corsistaId: a.corsistaId, credId: acd.credId, jwk: acd.jwk, signCount: ad.signCount, createdAt: nowFn() });
    consumaSfida(s, a.corsistaId, 'registrazione', 0, datiClient.challenge);
    const voce = pushVoce(s, 'credenziale', JSON.stringify({ corsistaId: a.corsistaId, credId: acd.credId }), Number.isFinite(tsArrivo) ? tsArrivo : nowFn());
    store.persist();
    return { ok: true, credId: acd.credId, catenaN: voce.n };
  }

  function esitoEvidenza(s, cp, tsArrivo) {
    const tolleranza = s.tolleranzaMin * 60000;
    if (tsArrivo < cp.ts - tolleranza) return 'presto';
    if (tsArrivo <= cp.ts + tolleranza) return 'presente';
    if (tsArrivo <= cp.ts + tolleranza * RITARDO_MOLTIPLICATORE) return 'in_ritardo';
    return null;
  }

  /* Verifica asserzione WebAuthn del corsista: credenziale sua, sfida del
   * checkpoint non ancora usata, UV attivo (biometria/PIN), contatore
   * monotono (anti-clone), firma su authData || sha256(clientDataJSON). */
  function verificaAsserzione(s, corsistaId, webauthn, sfidaValore) {
    const cr = (s.credenziali || []).find((x) => x.corsistaId === corsistaId);
    if (!cr) return { ok: false, stato: 403, codice: 'credenziale_mancante', error: 'Dispositivo non ancora associato: registra la passkey' };
    const wa = webauthn && typeof webauthn === 'object' ? webauthn : {};
    if (String(wa.id || '') !== cr.credId) return { ok: false, stato: 403, codice: 'credenziale_non_corrispondente', error: 'Credenziale diversa da quella associata' };
    const vd = verificaClientData(s, wa.clientDataJSON, 'webauthn.get', sfidaValore);
    if (!vd.ok) return vd;
    const authData = b64uDecode(wa.authenticatorData);
    const ad = leggiAuthData(authData);
    if (!ad) return { ok: false, stato: 400, codice: 'asserzione_non_valida', error: 'authenticatorData non valido' };
    if (!(ad.flags & FLAG_UP)) return { ok: false, stato: 403, codice: 'utente_non_presente', error: 'Asserzione senza presenza utente (UP)' };
    if (!(ad.flags & FLAG_UV)) return { ok: false, stato: 403, codice: 'utente_non_verificato', error: 'Serve la verifica biometrica o PIN (UV)' };
    if (ad.signCount < cr.signCount && (ad.signCount > 0 || cr.signCount > 0)) {
      return { ok: false, stato: 403, codice: 'contatore_credenziale', error: 'Contatore della credenziale regresso: possibile clone' };
    }
    const chiave = chiaveDaJwk(cr.jwk);
    if (!chiave) return { ok: false, stato: 403, codice: 'chiave_non_valida', error: 'Credenziale non piu\u2019 verificabile' };
    const firma = b64uDecode(wa.signature);
    const clientHash = crypto.createHash('sha256').update(b64uDecode(wa.clientDataJSON)).digest();
    const valida = crypto.verify('sha256', Buffer.concat([authData, clientHash]), chiave, firma);
    if (!valida) return { ok: false, stato: 403, codice: 'firma_non_valida', error: 'Firma WebAuthn non valida' };
    cr.signCount = ad.signCount;
    return { ok: true, credId: cr.credId };
  }

  function registraEvidenza(tokenRaw, input, tsArrivo) {
    const a = autenticaToken(tokenRaw);
    if (!a.ok) return a;
    const s = a.sessione;
    const rich = input && typeof input === 'object' ? input : {};
    const checkpointN = rich.checkpoint;
    const fotoBase64 = rich.foto;
    const frames = Array.isArray(rich.frames) ? rich.frames : null;
    const webauthn = rich.webauthn || null;
    const t = Number.isFinite(tsArrivo) ? tsArrivo : nowFn();
    const sorgente = rich.sorgente === undefined || rich.sorgente === null || rich.sorgente === ''
      ? null
      : String(rich.sorgente);
    if (sorgente !== null && SORGENTI.indexOf(sorgente) === -1) {
      return { ok: false, stato: 400, codice: 'sorgente_non_valida', error: 'sorgente deve essere pc o telefono' };
    }
    const numero = rich.numero === undefined || rich.numero === null || rich.numero === ''
      ? null
      : Number(rich.numero);
    if (rich.numero !== undefined && rich.numero !== null && rich.numero !== '' && !Number.isInteger(numero)) {
      return { ok: false, stato: 400, codice: 'numero_non_valido', error: 'Il numero della sfida deve essere un intero' };
    }
    if (s.status !== 'attiva') {
      return { ok: false, stato: 409, codice: 'sessione_non_attiva', error: 'La sessione non e\u2019 attiva (' + s.status + ')' };
    }
    const cp = s.checkpoints.find((c) => c.n === Number(checkpointN));
    if (!cp) {
      return { ok: false, stato: 404, codice: 'checkpoint_sconosciuto', error: 'Checkpoint inesistente per questa sessione' };
    }
    if (s.evidenze.some((e) => e.corsistaId === a.corsistaId && e.n === cp.n)) {
      return { ok: false, stato: 409, codice: 'gia_risposto', error: 'Evidenza gia\u2019 registrata per questo checkpoint' };
    }
    const esito = esitoEvidenza(s, cp, t);
    if (esito === 'presto') {
      return { ok: false, stato: 409, codice: 'checkpoint_non_aperto', error: 'Il checkpoint non e\u2019 ancora aperto: torna quando si apre la finestra' };
    }
    if (!esito) {
      return { ok: false, stato: 410, codice: 'finestra_chiusa', error: 'Finestra del checkpoint scaduta' };
    }
    /* Sfida numero: se il checkpoint la prevede, il numero giusto entro la
     * scadenza e' condizione di presenza. Errato, mancante o fuori tempo =
     * evidenza definitiva sfida_fallita (il checkpoint e' mancato, si
     * recupera coi round successivi). */
    const fn = sfidaNumeroPer(s, cp.n);
    let sfidaEsito = null;
    if (fn) {
      const apertoDa = cp.ts - s.tolleranzaMin * 60000;
      const attiva = t <= fn.scadenzaTs;
      const numeroOk = attiva && numero !== null && numero === fn.target;
      const latenzaMs = Math.max(0, t - apertoDa);
      if (!numeroOk) {
        const motivo = attiva ? 'numero_errato' : 'sfida_scaduta';
        const dettaglio = JSON.stringify({ corsistaId: a.corsistaId, n: cp.n, esito: 'sfida_fallita', numeroOk: false, motivo, sorgente, latenzaMs });
        const voce = pushVoce(s, 'evidenza', dettaglio, t);
        s.evidenze.push({ corsistaId: a.corsistaId, n: cp.n, ts: t, esito: 'sfida_fallita', numeroOk: false, motivo, sorgente, latenzaMs, catenaN: voce.n, catenaTs: voce.ts });
        store.persist();
        return {
          ok: true,
          esito: { sessioneId: s.id, corsistaId: a.corsistaId, n: cp.n, ts: t, esito: 'sfida_fallita', numeroOk: false, motivo },
          verifica: { sfidaNumero: true, numeroOk: false, motivo, latenzaMs },
          prossimo: null,
          catenaLunghezza: s.catena.length
        };
      }
      sfidaEsito = { numeroOk: true, latenzaMs };
    }
    let credId = null;
    let frameSha256 = null;
    if (s.verificaIdentita) {
      const sf = sfidaCorrente(s, a.corsistaId, 'checkpoint', cp.n);
      const va = verificaAsserzione(s, a.corsistaId, webauthn, sf.valore);
      if (!va.ok) return va;
      credId = va.credId;
      if (!frames || frames.length < FRAMES_MIN || frames.length > FRAMES_MAX) {
        return { ok: false, stato: 400, codice: 'liveness_mancante', error: 'Servono da ' + FRAMES_MIN + ' a ' + FRAMES_MAX + ' scatti distinti (liveness)' };
      }
      frameSha256 = [];
      for (let i = 0; i < frames.length; i++) {
        const pulitoF = String(frames[i]).replace(/^data:image\/[a-z]+;base64,/, '');
        let bytesF;
        try { bytesF = Buffer.from(pulitoF, 'base64'); } catch (_) {
          return { ok: false, stato: 400, codice: 'foto_non_valida', error: 'Frame ' + (i + 1) + ' non decodificabile' };
        }
        if (!bytesF.length || bytesF.length > FOTO_MAX_BYTES) {
          return { ok: false, stato: 413, codice: 'foto_troppo_grande', error: 'Frame ' + (i + 1) + ' oltre il limite di ' + Math.round(FOTO_MAX_BYTES / 1024) + ' KB' };
        }
        const h = sha256hex(bytesF);
        if (frameSha256.includes(h)) {
          return { ok: false, stato: 400, codice: 'frame_duplicato', error: 'Due scatti identici: liveness non valida' };
        }
        frameSha256.push(h);
        if (salvaFoto) salvaFoto(s.id, a.corsistaId, cp.n, bytesF, i);
      }
      consumaSfida(s, a.corsistaId, 'checkpoint', cp.n, (webauthn && leggiClientData(webauthn.clientDataJSON) || {}).challenge);
    }
    let fotoSha256 = null;
    if (fotoBase64 !== undefined && fotoBase64 !== null && fotoBase64 !== '') {
      const pulito = String(fotoBase64).replace(/^data:image\/[a-z]+;base64,/, '');
      let bytes;
      try { bytes = Buffer.from(pulito, 'base64'); } catch (_) {
        return { ok: false, stato: 400, codice: 'foto_non_valida', error: 'Foto non decodificabile' };
      }
      if (!bytes.length || bytes.length > FOTO_MAX_BYTES) {
        return { ok: false, stato: 413, codice: 'foto_troppo_grande', error: 'Foto oltre il limite di ' + Math.round(FOTO_MAX_BYTES / 1024) + ' KB' };
      }
      fotoSha256 = sha256hex(bytes);
      if (salvaFoto) salvaFoto(s.id, a.corsistaId, cp.n, bytes);
    }
    const dettaglio = JSON.stringify({
      corsistaId: a.corsistaId, n: cp.n, esito, fotoSha256, frameSha256, credId,
      sorgente, sfidaNumero: !!fn, numeroOk: fn ? true : undefined, latenzaMs: sfidaEsito ? sfidaEsito.latenzaMs : undefined
    });
    const voce = pushVoce(s, 'evidenza', dettaglio, t);
    s.evidenze.push({ corsistaId: a.corsistaId, n: cp.n, ts: t, esito, fotoSha256, frameSha256, credId, sorgente, numeroOk: fn ? true : null, latenzaMs: sfidaEsito ? sfidaEsito.latenzaMs : null, catenaN: voce.n, catenaTs: voce.ts });
    store.persist();
    const prossimo = s.checkpoints.find((c) => c.n > cp.n && !s.evidenze.some((e) => e.corsistaId === a.corsistaId && e.n === c.n)) || null;
    return {
      ok: true,
      esito: { sessioneId: s.id, corsistaId: a.corsistaId, n: cp.n, ts: t, esito, fotoSha256 },
      verifica: sfidaEsito ? Object.assign({ sfidaNumero: true }, sfidaEsito) : null,
      prossimo: prossimo ? { n: prossimo.n, ts: prossimo.ts } : null,
      catenaLunghezza: s.catena.length
    };
  }

  /* Scansione periodica: attiva le sessioni entrate nella finestra
   * (programmando i checkpoint a runtime), raccoglie gli allarmi dei
   * checkpoint scaduti senza evidenza e ritorna le sessioni da chiudere. */
  function scruta() {
    const t = nowFn();
    const attivazioni = [];
    const allarmi = [];
    const aperti = [];
    const scadute = [];
    const daChiudere = [];
    for (const s of store.tutte()) {
      if (s.status === 'programmata' && t >= s.inizioAt && t < s.fineAt) {
        s.status = 'attiva';
        programmaCheckpoints(s, t);
        attivazioni.push({ id: s.id, partnerId: s.partnerId, checkpoints: s.checkpoints.length });
      }
      if (s.status === 'attiva') {
        s.allarmiN = s.allarmiN || [];
        /* Finestra del checkpoint appena aperta: una sola notifica push per
         * checkpoint (s.pushApertiN), il corsista la riceve anche a app
         * chiusa e sa che ha poco tempo. */
        s.pushApertiN = s.pushApertiN || [];
        for (const cp of s.checkpoints) {
          const apertoDa = cp.ts - s.tolleranzaMin * 60000;
          if (t < apertoDa || t > cp.ts + s.tolleranzaMin * 60000 * RITARDO_MOLTIPLICATORE) continue;
          if (s.pushApertiN.includes(cp.n)) continue;
          s.pushApertiN.push(cp.n);
          aperti.push({
            sessioneId: s.id,
            partnerId: s.partnerId,
            checkpoint: cp.n,
            apertoDa,
            scadenzaTs: cp.ts + s.tolleranzaMin * 60000 * RITARDO_MOLTIPLICATORE,
            tolleranzaMin: s.tolleranzaMin
          });
        }
        for (const cp of s.checkpoints) {
          if (t <= cp.ts + s.tolleranzaMin * 60000 * RITARDO_MOLTIPLICATORE) continue;
          if (s.allarmiN.includes(cp.n)) continue;
          const mancanti = s.corsisti
            .filter((c) => !s.evidenze.some((e) => e.corsistaId === c.id && e.n === cp.n))
            .map((c) => ({ id: c.id, nome: c.nome }));
          if (!mancanti.length) continue;
          s.allarmiN.push(cp.n);
          pushVoce(s, 'allarme', JSON.stringify({ n: cp.n, mancanti: mancanti.length }), t);
          allarmi.push({ sessioneId: s.id, partnerId: s.partnerId, webhookUrl: s.webhookUrl, checkpoint: cp.n, corsisti: mancanti });
        }
        for (const fn of (s.sfidaNumeri || [])) {
          if (t <= fn.scadenzaTs || fn.chiusaIl) continue;
          fn.chiusaIl = t;
          const senzaRisposta = s.corsisti.filter((c) => !s.evidenze.some((e) => e.corsistaId === c.id && e.n === fn.n)).length;
          pushVoce(s, 'sfida_scaduta', JSON.stringify({ n: fn.n, senzaRisposta }), t);
          scadute.push({ sessioneId: s.id, partnerId: s.partnerId, webhookUrl: s.webhookUrl, checkpoint: fn.n, senzaRisposta });
        }
      }
      if ((s.status === 'attiva' || s.status === 'programmata') && t >= s.fineAt + s.tolleranzaMin * 60000 * RITARDO_MOLTIPLICATORE) {
        daChiudere.push({ id: s.id, partnerId: s.partnerId, webhookUrl: s.webhookUrl });
      }
    }
    if (attivazioni.length || allarmi.length || aperti.length || scadute.length) store.persist();
    return { attivazioni, allarmi, aperti, scadute, daChiudere };
  }

  /* La PWA corsista registra il device per le notifiche Web Push (checkpoint
   * aperto, sessione attiva): abbonamento validato, tetto 3 dispositivi. */
  function registraPushCorsista(tokenRaw, abbonamento) {
    const a = autenticaToken(tokenRaw);
    if (!a.ok) return a;
    const s = a.sessione;
    if (s.status === 'chiusa') return { ok: false, stato: 409, codice: 'sessione_non_attiva', error: 'La sessione e’ chiusa' };
    s.pushAbbonamenti = s.pushAbbonamenti || [];
    const r = pushMod.aggiornaAbbonamenti(s.pushAbbonamenti, a.corsistaId, abbonamento);
    if (!r.ok) {
      const errori = { abbonamento_non_valido: 'Abbonamento push non valido: serve endpoint https e le chiavi di cifratura', troppi_dispositivi: 'Troppi dispositivi registrati per questo corsista (max ' + pushMod.MAX_ABBONAMENTI + ')' };
      return { ok: false, stato: 400, codice: r.codice, error: errori[r.codice] || 'Abbonamento non valido' };
    }
    store.persist();
    return { ok: true, dispositivi: s.pushAbbonamenti.filter((x) => x.corsistaId === a.corsistaId).length };
  }

  function calcolaEsiti(s, ts) {
    const totali = s.checkpoints.length;
    const esiti = [];
    for (const c of s.corsisti) {
      let punti = 0;
      let presenti = 0;
      let inRitardo = 0;
      for (const cp of s.checkpoints) {
        const e = s.evidenze.find((x) => x.corsistaId === c.id && x.n === cp.n);
        if (!e) continue;
        if (e.esito === 'presente') { presenti++; punti += 1; }
        else if (e.esito === 'in_ritardo') { inRitardo++; punti += 0.5; }
        /* sfida_fallita: risposto ma numero errato/scaduto = zero punti. */
      }
      const continuita = totali ? Math.round((punti / totali) * 100) : 0;
      esiti.push({
        sessioneId: s.id,
        corsistaId: c.id,
        nome: c.nome,
        presenti, inRitardo, totali,
        continuita,
        esito: continuita >= s.sogliaPercentuale ? 'presente' : 'assente',
        firmatoIl: ts
      });
    }
    return esiti;
  }

  function resoconto(partnerId, id) {
    const s = store.get(id);
    if (!s || s.partnerId !== String(partnerId || '')) {
      return { ok: false, stato: 404, codice: 'sessione_non_trovata', error: 'Sessione non trovata' };
    }
    const catena = verificaCatena(s);
    const esiti = s.status === 'chiusa' ? s.esiti : calcolaEsiti(s, nowFn());
    return {
      ok: true,
      resoconto: {
        id: s.id,
        corso: s.corso,
        status: s.status,
        inizioAt: s.inizioAt,
        fineAt: s.fineAt,
        checkpointTotali: s.checkpoints.length,
        sogliaPercentuale: s.sogliaPercentuale,
        catena,
        registro: {
          docente: s.docente || null,
          firmeCorsisti: s.firmeCorsisti !== false,
          firme: (s.firme || []).map((f) => ({ ruolo: f.ruolo, momento: f.momento, corsistaId: f.corsistaId || null, nome: f.nome, ts: f.ts }))
        },
        corsisti: esiti.map((e) => ({
          id: e.corsistaId, nome: e.nome, presenti: e.presenti, inRitardo: e.inRitardo,
          totali: e.totali, continuita: e.continuita, esito: e.esito
        })),
        riepilogo: {
          presenti: esiti.filter((e) => e.esito === 'presente').length,
          assenti: esiti.filter((e) => e.esito === 'assente').length,
          corsisti: esiti.length
        }
      }
    };
  }

  function chiudi(partnerId, id) {
    const s = store.get(id);
    if (!s || s.partnerId !== String(partnerId || '')) {
      return { ok: false, stato: 404, codice: 'sessione_non_trovata', error: 'Sessione non trovata' };
    }
    if (s.status === 'chiusa') {
      return { ok: false, stato: 409, codice: 'gia_chiusa', error: 'Sessione gia\u2019 chiusa' };
    }
    const t = nowFn();
    s.status = 'chiusa';
    s.chiusaAt = t;
    s.esiti = calcolaEsiti(s, t);
    const firme = s.esiti.map((e) => ({
      corsistaId: e.corsistaId,
      firma: firmaEsito(s.segreto, {
        sessioneId: e.sessioneId, corsistaId: e.corsistaId, esito: e.esito,
        continuita: e.continuita, presenti: e.presenti, totali: e.totali, firmatoIl: e.firmatoIl
      })
    }));
    pushVoce(s, 'chiusura', JSON.stringify({ presenti: s.esiti.filter((e) => e.esito === 'presente').length, corsisti: s.esiti.length }), t);
    s.firmeUltimo = firme;
    store.persist();
    return {
      ok: true,
      esiti: s.esiti,
      firme,
      catenaIntegra: verificaCatena(s).integra,
      webhook: { sessioneId: s.id, partnerId: s.partnerId, webhookUrl: s.webhookUrl, evento: 'sessione.chiusa' }
    };
  }

  function esitoFirmato(partnerId, id, corsistaId) {
    const s = store.get(id);
    if (!s || s.partnerId !== String(partnerId || '')) return null;
    const e = (s.esiti || []).find((x) => x.corsistaId === String(corsistaId || ''));
    if (!e) return null;
    const f = (s.firmeUltimo || []).find((x) => x.corsistaId === e.corsistaId);
    return { esito: e, firma: f ? f.firma : null, segreto: s.segreto, catenaHead: s.catena.length ? s.catena[s.catena.length - 1].hash : null };
  }

  function verificaEsito(partnerId, id, corsistaId) {
    const x = esitoFirmato(partnerId, id, corsistaId);
    if (!x || !x.firma) return { ok: false };
    const valida = verificaFirmaEsito(x.segreto, {
      sessioneId: x.esito.sessioneId, corsistaId: x.esito.corsistaId, esito: x.esito.esito,
      continuita: x.esito.continuita, presenti: x.esito.presenti, totali: x.esito.totali, firmatoIl: x.esito.firmatoIl
    }, x.firma);
    return { ok: valida, esito: x.esito, firma: x.firma, catenaHead: x.catenaHead };
  }

  /* Voce di catena per un importo (file ICS/CSV dalla piattaforma o dall'ente):
   * l'hash del file importato entra nella catena, cosi' il dossier di verifica
   * dimostra quali dati sono entrati e quando. */
  function registraImporto(partnerId, id, dettaglio) {
    const s = store.get(id);
    if (!s || s.partnerId !== String(partnerId || '')) {
      return { ok: false, stato: 404, codice: 'sessione_non_trovata', error: 'Sessione non trovata' };
    }
    const d = dettaglio && typeof dettaglio === 'object' ? dettaglio : {};
    const voce = pushVoce(s, 'importazione', JSON.stringify(d), nowFn());
    store.persist();
    return { ok: true, catenaN: voce.n, catenaTs: voce.ts, catenaLunghezza: s.catena.length };
  }

  function salvaFirmeUltimo(partnerId, id, firme) {
    const s = store.get(id);
    if (s && s.partnerId === String(partnerId || '')) {
      s.firmeUltimo = Array.isArray(firme) ? firme : [];
      store.persist();
    }
  }

  /* ---------- Registro dei corsi PDF (pdf-lib opzionale) ----------
   * Il foglio firma: le 5 firme del docente, la griglia dei corsisti
   * (entrata/uscita firmate o sola esito se le firme corsisti sono
   * disattivate), catenaHead stampata per la verifica. */
  async function generaRegistroPdf(partnerId, id) {
    const s = store.get(id);
    if (!s || s.partnerId !== String(partnerId || '')) {
      return { ok: false, stato: 404, codice: 'sessione_non_trovata', error: 'Sessione non trovata' };
    }
    /* Il registro si confeziona anche A META' CORSO (estratto di audit):
     * snapshot firmato dello stato alla data dell'estrazione, con marca
     * temporale; l'estrazione stessa entra nella catena (registro_audit),
     * cosi' il registro finale dimostra che a quell'ora e' stato prodotto. */
    const estrattoAudit = s.status !== 'chiusa';
    const esitiPdf = estrattoAudit ? calcolaEsiti(s, nowFn()) : (s.esiti || []);
    let pdfLib;
    try { pdfLib = require('pdf-lib'); } catch (_) {
      return { ok: false, stato: 503, codice: 'pdf_lib_assente', error: 'pdf-lib non installata sul server' };
    }
    const { PDFDocument, StandardFonts, rgb } = pdfLib;
    const doc = await PDFDocument.create();
    const epoca = new Date(0);
    doc.setCreationDate(epoca);
    doc.setModificationDate(epoca);
    const fontTitolo = await doc.embedFont(StandardFonts.HelveticaBold);
    const fontTesto = await doc.embedFont(StandardFonts.Helvetica);
    const nero = rgb(0.1, 0.15, 0.27);
    const grigio = rgb(0.4, 0.42, 0.5);
    const fmtTs = (ts) => ts ? new Date(ts).toISOString().replace('T', ' ').slice(0, 19) : '-';
    const firmeDocente = (s.firme || []).filter((f) => f.ruolo === 'docente');
    const firmeMappa = {};
    for (const f of (s.firme || [])) {
      if (f.ruolo === 'corsista') firmeMappa[f.corsistaId + '|' + f.momento] = f.ts;
    }
    const catenaHead = s.catena.length ? s.catena[s.catena.length - 1].hash : null;
    const sfide = (s.sfidaNumeri || []).map((fn) => {
      const round = {
        n: fn.n,
        origine: fn.origine || 'automatico',
        target: fn.target,
        corretti: 0
      };
      let latenze = [];
      for (const e of s.evidenze) {
        if (e.n !== fn.n) continue;
        if (e.numeroOk === true) { round.corretti++; if (Number.isFinite(e.latenzaMs)) latenze.push(e.latenzaMs); }
      }
      round.risposte = s.evidenze.filter((e) => e.n === fn.n).length;
      round.latenzaMediaMs = latenze.length ? Math.round(latenze.reduce((a, b) => a + b, 0) / latenze.length) : null;
      return round;
    });
    /* Impronta del registro: SHA-256 del contenuto canonico alla data di
     * generazione; e' cio' che la marca temporale certifica. */
    const datiImpronta = {
      tipo: 'v6-attend-registro',
      sessione: s.id,
      corso: s.corso,
      status: s.status,
      estrattoAudit,
      chiusaAt: s.chiusaAt || null,
      esiti: esitiPdf,
      sfide,
      catenaHead
    };
    const impronta = sha256hex(JSON.stringify(datiImpronta));
    let pagina = doc.addPage([595.28, 841.89]);
    let y = 770;
    const intestazione = () => {
      pagina.drawText('V6 Attend', { x: 60, y, size: 24, font: fontTitolo, color: nero });
      pagina.drawText(estrattoAudit ? 'Estratto di audit - sessione in corso' : 'Registro dei corsi', { x: 60, y: y - 32, size: 16, font: fontTitolo, color: nero });
      y -= 64;
      const dati = [
        ['Corso', s.corso],
        ['Docente', s.docente ? s.docente.nome + (s.docente.email ? ' <' + s.docente.email + '>' : '') : '(non indicato)'],
        ['Sessione', s.id],
        estrattoAudit
          ? ['Estratto il', new Date(nowFn()).toISOString().replace('T', ' ').slice(0, 19)]
          : ['Chiusa il', new Date(s.chiusaAt).toISOString().replace('T', ' ').slice(0, 19)]
      ];
      for (const [etichetta, valore] of dati) {
        pagina.drawText(etichetta + ':', { x: 60, y, size: 11, font: fontTesto, color: grigio });
        pagina.drawText(String(valore).slice(0, 70), { x: 200, y, size: 11, font: fontTesto, color: nero });
        y -= 20;
      }
      y -= 8;
    };
    intestazione();
    pagina.drawText('Firme del docente', { x: 60, y, size: 12, font: fontTitolo, color: nero });
    y -= 18;
    for (const momento of MOMENTI_DOCENTE) {
      const f = firmeDocente.find((x) => x.momento === momento);
      pagina.drawText((f ? '[x] ' : '[ ] ') + momento.replace('_', ' '), { x: 70, y, size: 10, font: fontTesto, color: f ? nero : grigio });
      pagina.drawText(fmtTs(f && f.ts), { x: 300, y, size: 10, font: fontTesto, color: grigio });
      y -= 16;
    }
    y -= 14;
    pagina.drawText('Corsisti', { x: 60, y, size: 12, font: fontTitolo, color: nero });
    y -= 18;
    pagina.drawText('Nome', { x: 70, y, size: 10, font: fontTitolo, color: nero });
    pagina.drawText('Esito', { x: 300, y, size: 10, font: fontTitolo, color: nero });
    pagina.drawText('Presenza', { x: 360, y, size: 10, font: fontTitolo, color: nero });
    pagina.drawText('Entrata', { x: 430, y, size: 10, font: fontTitolo, color: nero });
    pagina.drawText('Uscita', { x: 510, y, size: 10, font: fontTitolo, color: nero });
    y -= 16;
    for (const es of esitiPdf) {
      if (y < 80) { pagina = doc.addPage([595.28, 841.89]); y = 780; }
      pagina.drawText(String(es.nome).slice(0, 30), { x: 70, y, size: 10, font: fontTesto, color: nero });
      pagina.drawText(es.esito.toUpperCase(), { x: 300, y, size: 10, font: fontTesto, color: grigio });
      pagina.drawText(es.presenti + '/' + es.totali + ' (' + es.continuita + '%)', { x: 360, y, size: 9, font: fontTesto, color: grigio });
      pagina.drawText(fmtTs(firmeMappa[es.corsistaId + '|entrata']), { x: 430, y, size: 9, font: fontTesto, color: grigio });
      pagina.drawText(fmtTs(firmeMappa[es.corsistaId + '|uscita']), { x: 510, y, size: 9, font: fontTesto, color: grigio });
      y -= 16;
    }
    y -= 18;
    /* Verifiche di presenza: sorgente biometrica e round di sfida numero. */
    pagina.drawText('Verifiche di presenza', { x: 60, y, size: 11, font: fontTitolo, color: nero });
    y -= 16;
    const sorgenti = { pc: 0, telefono: 0 };
    for (const e of s.evidenze) {
      if (e.sorgente === 'pc') sorgenti.pc++;
      else if (e.sorgente === 'telefono') sorgenti.telefono++;
    }
    pagina.drawText('Evidenze biometriche: ' + sorgenti.pc + ' dal PC, ' + sorgenti.telefono + ' dal telefono', { x: 70, y, size: 9, font: fontTesto, color: grigio });
    y -= 14;
    if (sfide.length) {
      pagina.drawText('Sfide numero (anti-proxy):', { x: 70, y, size: 9, font: fontTitolo, color: nero });
      y -= 13;
      for (const rd of sfide) {
        if (y < 80) { pagina = doc.addPage([595.28, 841.89]); y = 780; }
        pagina.drawText('Round ' + rd.n + ' (' + rd.origine + '): target ' + rd.target + ' - risposte ' + rd.risposte + ', corrette ' + rd.corretti + (rd.latenzaMediaMs === null ? '' : ', latenza media ' + Math.round(rd.latenzaMediaMs / 1000) + 's'), { x: 84, y, size: 9, font: fontTesto, color: grigio });
        y -= 13;
      }
    } else {
      pagina.drawText('Sfide numero: non previste in questa sessione', { x: 70, y, size: 9, font: fontTesto, color: grigio });
      y -= 14;
    }
    y -= 6;
    pagina.drawText('Verifica di integrita\u2019', { x: 60, y, size: 11, font: fontTitolo, color: nero });
    pagina.drawText('Impronta del registro (SHA-256):', { x: 60, y: y - 16, size: 8, font: fontTesto, color: grigio });
    pagina.drawText(String(impronta), { x: 60, y: y - 28, size: 8, font: fontTesto, color: nero });
    pagina.drawText('Catena (head): ' + String(catenaHead || '').slice(0, 64), { x: 60, y: y - 42, size: 8, font: fontTesto, color: grigio });
    pagina.drawText('Le firme del registro sono voci della catena di hash (HMAC-SHA256),', { x: 60, y: y - 56, size: 8, font: fontTesto, color: grigio });
    pagina.drawText('verificabili con l\u2019endpoint di verifica della piattaforma.', { x: 60, y: y - 68, size: 8, font: fontTesto, color: grigio });
    y -= 82;
    let marca = null;
    if (tsaFn) {
      try { marca = await tsaFn(Buffer.from(impronta, 'hex')); } catch (_) { marca = null; }
    }
    if (marca && marca.ok && marca.tsr) {
      pagina.drawText('Marca temporale RFC 3161: emessa da ' + String(marca.tsaUrl || 'TSA'), { x: 60, y, size: 8, font: fontTesto, color: nero });
      pagina.drawText('Token timestamp: ' + Buffer.from(marca.tsr).toString('base64').slice(0, 96), { x: 60, y: y - 12, size: 7, font: fontTesto, color: grigio });
      pagina.drawText('Il token conserva la prova che l\u2019impronta esisteva a questa data.', { x: 60, y: y - 24, size: 7, font: fontTesto, color: grigio });
    } else {
      pagina.drawText('Marca temporale: non disponibile in questa emissione (best effort).', { x: 60, y, size: 8, font: fontTesto, color: grigio });
      pagina.drawText('L\u2019impronta resta verificabile contro la catena di hash.', { x: 60, y: y - 12, size: 7, font: fontTesto, color: grigio });
    }
    const bytes = Buffer.from(await doc.save());
    if (estrattoAudit) pushVoce(s, 'registro_audit', JSON.stringify({ impronta, evidenze: s.evidenze.length }), nowFn());
    store.persist();
    return { ok: true, bytes, impronta, nomeFile: (estrattoAudit ? 'registro-audit-' : 'registro-') + s.id + '.pdf' };
  }

  /* ---------- Attestato di presenza PDF (pdf-lib opzionale) ---------- */
  async function generaAttestatoPdf(partnerId, id, corsistaId) {
    const s = store.get(id);
    if (!s || s.partnerId !== String(partnerId || '')) {
      return { ok: false, stato: 404, codice: 'sessione_non_trovata', error: 'Sessione non trovata' };
    }
    if (s.status !== 'chiusa') {
      return { ok: false, stato: 409, codice: 'sessione_non_chiusa', error: 'L\u2019attestato esiste solo per sessioni chiuse' };
    }
    const x = esitoFirmato(partnerId, id, corsistaId);
    if (!x) {
      return { ok: false, stato: 404, codice: 'corsista_non_trovato', error: 'Corsista non trovato in questa sessione' };
    }
    let pdfLib;
    try { pdfLib = require('pdf-lib'); } catch (_) {
      return { ok: false, stato: 503, codice: 'pdf_lib_assente', error: 'pdf-lib non installata sul server' };
    }
    const { PDFDocument, StandardFonts, rgb } = pdfLib;
    const doc = await PDFDocument.create();
    /* Data di creazione fissa: lo stesso attestato rigenerato deve essere
     * byte-identico (il determinismo fa parte della verifica). */
    const epoca = new Date(0);
    doc.setCreationDate(epoca);
    doc.setModificationDate(epoca);
    const pagina = doc.addPage([595.28, 841.89]);
    const fontTitolo = await doc.embedFont(StandardFonts.HelveticaBold);
    const fontTesto = await doc.embedFont(StandardFonts.Helvetica);
    const nero = rgb(0.1, 0.15, 0.27);
    const grigio = rgb(0.4, 0.42, 0.5);
    pagina.drawText('V6 Attend', { x: 60, y: 770, size: 24, font: fontTitolo, color: nero });
    pagina.drawText('Attestato di presenza', { x: 60, y: 738, size: 16, font: fontTitolo, color: nero });
    const esito = x.esito;
    const righe = [
      ['Corso', s.corso],
      ['Corsista', esito.nome],
      ['Esito', esito.esito.toUpperCase()],
      ['Continuita\u2019', esito.continuita + '%'],
      ['Checkpoint presenti', esito.presenti + ' / ' + esito.totali],
      ['In ritardo', String(esito.inRitardo)],
      ['Sessione', s.id],
      ['Chiusa il', new Date(s.chiusaAt).toISOString()]
    ];
    let y = 690;
    for (const [etichetta, valore] of righe) {
      pagina.drawText(etichetta + ':', { x: 60, y, size: 11, font: fontTesto, color: grigio });
      pagina.drawText(String(valore).slice(0, 70), { x: 200, y, size: 11, font: fontTesto, color: nero });
      y -= 22;
    }
    pagina.drawText('Verifica di integrita\u2019', { x: 60, y: y - 16, size: 11, font: fontTitolo, color: nero });
    pagina.drawText('Catena (head): ' + String(x.catenaHead || '').slice(0, 64), { x: 60, y: y - 32, size: 8, font: fontTesto, color: grigio });
    pagina.drawText('Firma esito: ' + String(x.firma || '').slice(0, 64), { x: 60, y: y - 44, size: 8, font: fontTesto, color: grigio });
    pagina.drawText('L\u2019esito e\u2019 firmato HMAC-SHA256 e la catena delle evidenze e\u2019 verificabile', { x: 60, y: 90, size: 8, font: fontTesto, color: grigio });
    pagina.drawText('con l\u2019endpoint di verifica della piattaforma.', { x: 60, y: 78, size: 8, font: fontTesto, color: grigio });
    const bytes = await doc.save();
    return { ok: true, bytes, nomeFile: 'attestato-' + s.id + '-' + esito.corsistaId + '.pdf' };
  }

  return {
    creaSessione,
    vista,
    lista(partnerId) { return store.lista(partnerId).map(vista); },
    get(partnerId, id) {
      const s = store.get(id);
      if (!s || s.partnerId !== String(partnerId || '')) return null;
      return vista(s);
    },
    statoCorsista,
    registraEvidenza,
    scruta,
    resoconto,
    registraImporto,
    chiudi,
    salvaFirmeUltimo,
    firmaRegistroDocente,
    firmaRegistroCorsista,
    verificaEsito,
    verificaCatena(partnerId, id) {
      const s = store.get(id);
      if (!s || s.partnerId !== String(partnerId || '')) return { ok: false, stato: 404, codice: 'sessione_non_trovata', error: 'Sessione non trovata' };
      return { ok: true, verifica: verificaCatena(s) };
    },
    generaAttestatoPdf,
    generaRegistroPdf,
    apriSfidaNumero,
    statoSfidaDocente,
    apriSfidaDocente,
    WEBHOOK_EVENTI,
    COSTANTI: {
      API_KEY_PREFIX, TOKEN_CORSISTA_PREFIX, TOKEN_DOCENTE_PREFIX, WEBHOOK_SECRET_PREFIX,
      SESSIONI_MAX_PER_PIATTAFORMA, CORSISTI_MAX, CHECKPOINT_MAX, FOTO_MAX_BYTES,
      FRAMES_MIN, FRAMES_MAX, SFIDA_TTL_MS, MOMENTI_DOCENTE, MOMENTI_CORSISTA,
      SFIDA_NUMERO_MODE, SFIDA_NUMERO_TTL_DEFAULT, SORGENTI
    },
    registraCredenziale,
    registraPushCorsista,
  };
}

module.exports = {
  API_KEY_PREFIX,
  TOKEN_CORSISTA_PREFIX,
  TOKEN_DOCENTE_PREFIX,
  MOMENTI_DOCENTE,
  MOMENTI_CORSISTA,
  WEBHOOK_SECRET_PREFIX,
  WEBHOOK_EVENTI,
  FOTO_MAX_BYTES,
  FRAMES_MIN,
  FRAMES_MAX,
  cborDecodifica,
  cosePerJwk,
  hashVoce,
  firmaEsito,
  verificaFirmaEsito,
  validateSessioneInput,
  normalizzaVerifica,
  distrattoriDi,
  createSessioniStore,
  createAttendEngine
};
