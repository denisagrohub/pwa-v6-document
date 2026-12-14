/* V6 Attend as a service — registrazioni self-service, piani e quote.
 *
 * Le aziende si registrano da sole: ricevono subito la chiave API (v6at_),
 * il webhook secret (v6wh_) e entrano nella dashboard dove scelgono il
 * profilo di lavoro (API / Meet-Zoom / entrambi). Nessuna attivazione manuale.
 *
 * Piani e quote: il listino di default vive qui ma NON e' configurazione da
 * env: il gestore proprietario lo modifica a runtime dalle impostazioni della
 * sua dashboard amministrativa (store cifrato, vedi createImpostazioniStore).
 * Le quote contano le sessioni del mese corrente; 0 = illimitato. Il valore
 * per il cliente e' la presenza certificata con catena di prova: i piani
 * limitano sessioni e verifica identita', non le funzioni di sicurezza che
 * sono sempre attive.
 *
 * Modello identico a app-saas.js (V6 Sign): chiave API conservata solo come
 * hash SHA-256, webhook secret necessario per firmare gli eventi, chiavi
 * mostrate in chiaro SOLO nella risposta di registrazione.
 */
'use strict';

const crypto = require('crypto');

const API_KEY_PREFIX = 'v6at_';
const WEBHOOK_SECRET_PREFIX = 'v6wh_';

function sha256hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/* ---------- Piani ---------- */

const PIANI_DEFAULT = {
  pilota:     { nome: 'Pilota',     sessioniMese: 2,   verificaIdentita: false, corsistiMax: 5,   prezzoMese: 0 },
  starter:    { nome: 'Starter',    sessioniMese: 20,  verificaIdentita: false, corsistiMax: 30,  prezzoMese: 39 },
  business:   { nome: 'Business',   sessioniMese: 100, verificaIdentita: true,  corsistiMax: 100, prezzoMese: 129 },
  enterprise: { nome: 'Enterprise', sessioniMese: 0,   verificaIdentita: true,  corsistiMax: 0,   prezzoMese: 499 }
};

const ORDINE_PIANI = ['pilota', 'starter', 'business', 'enterprise'];

/* ---------- Impostazioni del gestore proprietario ----------
 * Il listino NON e' da env: il gestore lo cambia dalle impostazioni della
 * dashboard amministrativa e la scelta resta persistita (store cifrato a
 * cura del server). I default valgono solo finche' il gestore non salva. */
function createImpostazioniStore({ load, save, clock } = {}) {
  const now = typeof clock === 'function' ? clock : Date.now;
  let piani = normalizza(PIANI_DEFAULT);
  let aggiornatoAt = now();

  function normalizza(input) {
    const base = Array.isArray(input) ? {} : (input && typeof input === 'object' ? input : {});
    const pianiOk = {};
    for (const id of ORDINE_PIANI) {
      const p = Object.assign({}, PIANI_DEFAULT[id], base[id] || {});
      p.nome = String(p.nome || PIANI_DEFAULT[id].nome).slice(0, 40);
      p.sessioniMese = Number.isInteger(p.sessioniMese) && p.sessioniMese >= 0 ? p.sessioniMese : PIANI_DEFAULT[id].sessioniMese;
      p.prezzoMese = Number.isInteger(p.prezzoMese) && p.prezzoMese >= 0 ? p.prezzoMese : PIANI_DEFAULT[id].prezzoMese;
      p.verificaIdentita = p.verificaIdentita === true;
      p.corsistiMax = Number.isInteger(p.corsistiMax) && p.corsistiMax >= 0 ? p.corsistiMax : PIANI_DEFAULT[id].corsistiMax;
      pianiOk[id] = p;
    }
    return pianiOk;
  }

  return {
    piani() { return normalizza(piani); },
    piano(id) { return normalizza(piani)[String(id || '')] || null; },
    /* Aggiornamento parziale: solo i campi presenti nel corpo cambiano. */
    aggiornaPiani(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Corpo impostazioni non valido' };
      const attuali = normalizza(piani);
      for (const id of ORDINE_PIANI) {
        if (!input[id] || typeof input[id] !== 'object' || Array.isArray(input[id])) continue;
        attuali[id] = Object.assign({}, attuali[id], input[id]);
      }
      piani = normalizza(attuali);
      aggiornatoAt = now();
      if (typeof save === 'function') save({ piani, aggiornatoAt });
      return { ok: true, piani: normalizza(piani), aggiornatoAt };
    },
    aggiornatoIl() { return aggiornatoAt; },
    hydrate(dati) {
      if (!dati || typeof dati !== 'object') return;
      piani = normalizza(dati.piani || dati);
      aggiornatoAt = Number(dati.aggiornatoAt) || now();
    }
  };
}

function pianiListino(piani) {
  const catalogo = piani || PIANI_DEFAULT;
  return ORDINE_PIANI.map((id) => Object.assign({ id }, catalogo[id] || PIANI_DEFAULT[id]));
}

/* ---------- Registrazione ---------- */

const AZIENDA_MAX = 120;
const RICHIERE_MAX_PER_EMAIL = 3;
const RICHIERE_MAX_PER_IP = 5;
const RICHIERE_WINDOW_MS = 3600000;

const PROFILI = ['api', 'meet', 'entrambi'];

function slugifyPartnerId(azienda) {
  const slug = String(azienda || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'partner';
}

function generaChiavi() {
  return {
    apiKey: API_KEY_PREFIX + crypto.randomBytes(24).toString('hex'),
    webhookSecret: WEBHOOK_SECRET_PREFIX + crypto.randomBytes(16).toString('hex')
  };
}

function validateRegistrazioneInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Corpo della richiesta non valido' };
  }
  const azienda = String(raw.azienda || '').trim();
  if (azienda.length < 2 || azienda.length > AZIENDA_MAX) {
    return { ok: false, error: 'Nome azienda richiesto (2-' + AZIENDA_MAX + ' caratteri)' };
  }
  const email = String(raw.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'Email di riferimento non valida' };
  }
  return { ok: true, azienda, email };
}

/* ---------- Registro partner registrati ----------
 * In RAM con persistenza best-effort a cura del server. I partner dell'env
 * (V6_ATTEND_PARTNERS) restano fuori da questo store: hanno il listino
 * enterprise implicito e nessuna limitazione di profilo. */
function createPartnerStore(clock) {
  const partner = new Map();
  const perEmail = new Map();
  const perIp = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;

  function contatore(map, chiave) {
    const rec = map.get(chiave);
    if (!rec || now() > rec.resetAt) return { count: 0, resetAt: now() + RICHIERE_WINDOW_MS };
    return rec;
  }

  function row(rec) {
    return {
      partnerId: rec.partnerId,
      azienda: rec.azienda,
      email: rec.email,
      keyHash: rec.keyHash,
      webhookSecret: rec.webhookSecret,
      piano: rec.piano,
      profilo: rec.profilo,
      webhookUrl: rec.webhookUrl,
      stato: rec.stato,
      createdAt: rec.createdAt
    };
  }

  return {
    registra(input, ip, chiavi) {
      const email = input.email;
      const recE = contatore(perEmail, email);
      if (recE.count >= RICHIERE_MAX_PER_EMAIL) {
        return { ok: false, error: 'Troppe richieste per questa email, riprova piu\u2019 tardi' };
      }
      const recI = contatore(perIp, String(ip || '?'));
      if (recI.count >= RICHIERE_MAX_PER_IP) {
        return { ok: false, error: 'Troppe richieste, riprova piu\u2019 tardi' };
      }
      let partnerId = slugifyPartnerId(input.azienda);
      if (partner.has(partnerId)) partnerId = partnerId.slice(0, 32) + '-' + crypto.randomBytes(2).toString('hex');
      perEmail.set(email, { count: recE.count + 1, resetAt: recE.resetAt });
      perIp.set(String(ip || '?'), { count: recI.count + 1, resetAt: recI.resetAt });
      const rec = {
        partnerId,
        azienda: input.azienda,
        email,
        keyHash: sha256hex(chiavi.apiKey),
        webhookSecret: chiavi.webhookSecret,
        piano: 'pilota',
        profilo: 'entrambi',
        webhookUrl: '',
        stato: 'attiva',
        createdAt: now()
      };
      partner.set(partnerId, rec);
      return { ok: true, partner: row(rec) };
    },
    /* Ricerca per hash chiave: e' il lookup dell'autenticazione. */
    perKeyHash(keyHash) {
      for (const rec of partner.values()) {
        if (rec.stato === 'attiva' && rec.keyHash === keyHash) return row(rec);
      }
      return null;
    },
    /* Ricerca per email: e' il lookup dell'accesso via codice email
     * (il login delle persone; la chiave API resta per le integrazioni). */
    perEmail(email) {
      const chiave = String(email || '').trim().toLowerCase();
      for (const rec of partner.values()) {
        if (rec.stato === 'attiva' && String(rec.email).toLowerCase() === chiave) return row(rec);
      }
      return null;
    },
    get(partnerId) {
      const rec = partner.get(String(partnerId || ''));
      return rec ? row(rec) : null;
    },
    list() {
      return [...partner.values()].sort((a, b) => b.createdAt - a.createdAt).map(row);
    },
    setProfilo(partnerId, profilo) {
      const rec = partner.get(String(partnerId || ''));
      if (!rec || PROFILI.indexOf(profilo) === -1) return null;
      rec.profilo = profilo;
      return row(rec);
    },
    setWebhookUrl(partnerId, url) {
      const rec = partner.get(String(partnerId || ''));
      if (!rec) return null;
      rec.webhookUrl = String(url || '').trim();
      return row(rec);
    },
    setPiano(partnerId, piano) {
      const rec = partner.get(String(partnerId || ''));
      if (!rec || ORDINE_PIANI.indexOf(piano) === -1) return null;
      rec.piano = piano;
      return row(rec);
    },
    /* Rotazione della chiave API: il nuovo hash sostituisce il vecchio, la
     * chiave precedente smette di funzionare all'istante. */
    setKeyHash(partnerId, keyHash) {
      const rec = partner.get(String(partnerId || ''));
      if (!rec || !keyHash) return null;
      rec.keyHash = String(keyHash);
      return row(rec);
    },
    revoca(partnerId) {
      const rec = partner.get(String(partnerId || ''));
      if (!rec || rec.stato !== 'attiva') return null;
      rec.stato = 'revocata';
      return row(rec);
    },
    serialize() {
      return [...partner.values()].map(row);
    },
    hydrate(righe) {
      if (!Array.isArray(righe)) return;
      for (const r of righe) {
        if (!r || typeof r !== 'object' || !r.partnerId || !r.keyHash) continue;
        partner.set(String(r.partnerId), {
          partnerId: String(r.partnerId),
          azienda: String(r.azienda || '').slice(0, AZIENDA_MAX),
          email: String(r.email || ''),
          keyHash: String(r.keyHash),
          webhookSecret: r.webhookSecret ? String(r.webhookSecret) : null,
          piano: ORDINE_PIANI.indexOf(r.piano) !== -1 ? r.piano : 'pilota',
          profilo: PROFILI.indexOf(r.profilo) !== -1 ? r.profilo : 'entrambi',
          webhookUrl: String(r.webhookUrl || ''),
          stato: r.stato === 'revocata' ? 'revocata' : 'attiva',
          createdAt: Number(r.createdAt) || Date.now()
        });
      }
    },
    /* Il piano del partner e' sempre valido rispetto al listino corrente:
     * se il gestore ha rimosso/ridisegnato un piano, il partner torna pilota. */
    pianoValido(piano) {
      return ORDINE_PIANI.indexOf(piano) !== -1 ? piano : 'pilota';
    }
  };
}

/* ---------- Quote ----------
 * Il listino arriva dalle impostazioni del gestore (impostazioniStore). */

/* Sessioni del partner nel mese corrente (calendario, ora locale del servizio). */
function sessioniNelMese(sessioni, partnerId, adesso) {
  const t = Number(adesso) || Date.now();
  const inizioMese = new Date(t);
  inizioMese.setDate(1);
  inizioMese.setHours(0, 0, 0, 0);
  let n = 0;
  for (const s of sessioni) {
    if (s.partnerId !== partnerId) continue;
    /* Le sessioni di prova sono gratuite: non consumano la quota mensile. */
    if (s.diProva) continue;
    if ((s.createdAt || 0) >= inizioMese.getTime()) n++;
  }
  return n;
}

/* Esito del controllo quota: { ok, piano, usate, limite, resetIl }.
 * resetIl = primo giorno del mese successivo (il contatore si azzera da solo). */
function controlloQuota(sessioni, partner, adesso, piani) {
  const t = Number(adesso) || Date.now();
  const catalogo = piani || PIANI_DEFAULT;
  const piano = catalogo[partner.piano] || catalogo.pilota || PIANI_DEFAULT.pilota;
  const limite = piano.sessioniMese;
  const usate = sessioniNelMese(sessioni, partner.partnerId || partner.id, t);
  const prossimoMese = new Date(t);
  prossimoMese.setMonth(prossimoMese.getMonth() + 1, 1);
  prossimoMese.setHours(0, 0, 0, 0);
  return {
    ok: limite === 0 || usate < limite,
    piano: partner.piano,
    usate,
    limite,
    resetIl: prossimoMese.getTime()
  };
}

module.exports = {
  API_KEY_PREFIX,
  WEBHOOK_SECRET_PREFIX,
  AZIENDA_MAX,
  PROFILI,
  ORDINE_PIANI,
  PIANI_DEFAULT,
  generaChiavi,
  pianiListino,
  sha256hex,
  slugifyPartnerId,
  validateRegistrazioneInput,
  createImpostazioniStore,
  createPartnerStore,
  sessioniNelMese,
  controlloQuota
};
