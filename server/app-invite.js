/* PWA V6 — Inviti di firma (Fase 3).
 * Token HMAC-SHA256 valido per UN documento, certi campi, con scadenza e uso unico.
 * Il PDF resta SUL SERVER (RAM, legato al jti, con fallback best-effort su /tmp) e si
 * scarica SOLO con il token valido: l'email contiene solo il link, nessun allegato.
 * Modulo puro (nessuna I/O): usato da server/server.js e testabile in tests/run-tests.js.
 * Nota onesta: su Render free un riavvio puo' comunque perdere il documento; in quel caso
 * il download risponde 404 e l'admin rinvia l'invito — limite documentato, non un bug.
 */
'use strict';

const crypto = require('crypto');

const TOKEN_TYPE = 'v6-invite';
const JTI_BYTES = 16;
const INVITE_DAYS_DEFAULT = 5;
const INVITE_DAYS_MIN = 1;
const INVITE_DAYS_MAX = 30;
const PDF_MAX_BYTES = 15 * 1024 * 1024;
const NOTE_MAX = 500;
const COMPANY_MAX = 80;
const PDFNAME_MAX = 200;
const EVENTS_MAX_PER_DOC = 20;
const EVENT_METHOD_MAX = 200;
const IDENTITY_SCHEMAS = ['SPID', 'CIE'];
const IDENTITY_IDP_MAX = 80;
const IDENTITY_SUB_MAX = 128;
const AUTH_STATE_BYTES = 32;
const AUTH_STATE_TTL_MS = 10 * 60 * 1000;
const SIGN_BASE = 'https://www.v6impresa.it/sign/#invito=';
const DASH_BASE = 'https://www.v6impresa.it/dashboard#invito=';

function constantTimeEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function hmacSign(secret, payloadB64url) {
  return crypto.createHmac('sha256', String(secret)).update(payloadB64url).digest('base64url');
}

function randomJti() {
  return crypto.randomBytes(JTI_BYTES).toString('hex');
}

const SEQ_MAX = 20;
const SIGNS_MAX = 10;
const PNG_MAX_BYTES = 3 * 1024 * 1024;
const ID_MAX_LOCAL = 120;
const FIRME_PAGE_MAX = 5000;
const FIRME_COORD_MAX = 5000;
const CODICE_MAX = 80;

/* Normalizza l'array di aree firma posizionate dal mittente su PDF senza campi form:
 * ogni area e' { p, x, y, w, h } con p = indice pagina 0-based e coordinate in punti
 * PDF (origine in basso-sinistra, come pdf-lib). Scarta le aree non valide e il resto
 * oltre SIGNS_MAX; arrotonda a 0.1 per payload compatti. Ritorna sempre un array. */
function normalizzaFirme(input) {
  const out = [];
  if (!Array.isArray(input)) return out;
  for (const f of input) {
    if (out.length >= SIGNS_MAX) break;
    if (!f || typeof f !== 'object' || Array.isArray(f)) continue;
    const p = f.p;
    if (!Number.isInteger(p) || p < 0 || p > FIRME_PAGE_MAX) continue;
    const vals = [f.x, f.y, f.w, f.h].map(Number);
    if (vals.some((v) => !Number.isFinite(v))) continue;
    const [x, y, w, h] = vals;
    if (Math.abs(x) > FIRME_COORD_MAX || Math.abs(y) > FIRME_COORD_MAX) continue;
    if (w <= 0 || w > FIRME_COORD_MAX || h <= 0 || h > FIRME_COORD_MAX) continue;
    const arrotonda = (v) => Math.round(v * 10) / 10;
    out.push({ p, x: arrotonda(x), y: arrotonda(y), w: arrotonda(w), h: arrotonda(h) });
  }
  return out;
}

/* Conia il token invito: payload { typ, jti, doc, name, to, fields, iat, exp } firmato
 * con APP_TOKEN_SECRET (lo stesso segreto dei token di accesso). Nessun database.
 * Con requireIdentity il payload porta idauth: true (obbligo verifica identita' SPID/CIE).
 * Firma multi-ordinata: seq = posizione del firmatario (1-based), signers = totale
 * firmatari attesi sul documento, neg = negoziazione consentita prima della firma. */
function mintInviteToken(opts) {
  const t = Number.isFinite(opts && opts.now) ? opts.now : Date.now();
  const days = Number(opts.days) > 0 ? Number(opts.days) : INVITE_DAYS_DEFAULT;
  const exp = t + days * 86400000;
  const jti = randomJti();
  const payload = {
    typ: TOKEN_TYPE,
    jti,
    doc: opts.doc,
    name: opts.name,
    to: opts.to,
    fields: opts.fields,
    iat: t,
    exp
  };
  const firme = normalizzaFirme(opts.firme);
  if (firme.length) payload.firme = firme;
  /* Campioni firma dell'azienda (opt-in del mittente, invio per invio): il
   * token porta da chi arrivano (from) e il consenso (camp): chi riceve
   * l'invito puo' applicare firma/iniziali/timbro salvati dall'azienda SOLO
   * se il mittente li ha allegati a questo invito. */
  const mittente = String(opts.from || '').trim().toLowerCase();
  if (opts.camp && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mittente)) {
    payload.camp = true;
    payload.from = mittente;
  }
  if (opts.requireIdentity) payload.idauth = true;
  if (opts.neg) payload.neg = true;
  /* Firma aperta da V6 Chat: contesto nel token. La room serve all'avviso
   * «firmato» nella chat di origine; mxid e azienda finiscono nell'evento di
   * firma e nel certificato (entrano nell'hash di catena). */
  if (opts.chat && opts.chat.room) {
    payload.chat = {
      room: String(opts.chat.room).slice(0, 255),
      mxid: String(opts.chat.mxid || '').slice(0, 255),
      azienda: String(opts.chat.azienda || '').slice(0, 120)
    };
  }
  if (Number.isInteger(opts.seq) && opts.seq > 1) payload.seq = Math.min(opts.seq, SEQ_MAX);
  if (Number.isInteger(opts.signers) && opts.signers > 1) payload.signers = Math.min(opts.signers, SEQ_MAX);
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return { token: body + '.' + hmacSign(opts.secret, body), jti, iat: t, exp };
}

function verifyInviteToken(token, secret, now) {
  const t = Number.isFinite(now) ? now : Date.now();
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'formato' };
  const mac = hmacSign(secret, parts[0]);
  if (!constantTimeEqual(mac, parts[1])) return { ok: false, reason: 'firma' };
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch (_) {
    return { ok: false, reason: 'payload' };
  }
  if (!payload || payload.typ !== TOKEN_TYPE) return { ok: false, reason: 'tipo' };
  if (!Number.isFinite(payload.exp) || t > payload.exp) return { ok: false, reason: 'scaduto' };
  return { ok: true, payload };
}

/* Memoria dei documenti: jti -> { bytes, exp }, piu' i jti consumati. Ogni accesso
 * rimuove i record scaduti; il consumo rilascia anche i byte del PDF.
 * clock e' opzionale (default Date.now) per rendere testabili le scadenze. */
/* Registro "Documenti da firmare" per le aziende registrate: quando il
 * mittente invia un invito a un'email che corrisponde a un'azienda
 * registrata, l'invito finisce anche qui, chiave email destinataria. La
 * dashboard lo elenca dopo l'accesso (il token d'invito resta monouso e
 * a scadenza; voci consumate o scadute spariscono da sole). */
function createInvitiArrivoStore(clock) {
  const perEmail = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;
  function sweep(email) {
    const lista = perEmail.get(email);
    if (!lista) return;
    const t = now();
    const vive = lista.filter((r) => t <= r.exp);
    if (vive.length) perEmail.set(email, vive);
    else perEmail.delete(email);
  }
  return {
    save(email, rec) {
      const mail = String(email || '').trim().toLowerCase();
      if (!mail || !rec || !rec.jti || !Number.isFinite(rec.exp)) return;
      sweep(mail);
      const lista = perEmail.get(mail) || [];
      const i = lista.findIndex((r) => r.jti === rec.jti);
      const voce = {
        jti: rec.jti, token: String(rec.token || ''), nome: String(rec.nome || ''),
        mittente: String(rec.mittente || ''), exp: Number(rec.exp),
        seq: Number(rec.seq) || 1, totale: Number(rec.totale) || 1
      };
      if (i >= 0) lista[i] = voce; else lista.push(voce);
      perEmail.set(mail, lista);
    },
    lista(email, opts) {
      const mail = String(email || '').trim().toLowerCase();
      if (!mail) return [];
      sweep(mail);
      const lista = (perEmail.get(mail) || []).slice();
      const consumato = opts && typeof opts.consumato === 'function' ? opts.consumato : null;
      return consumato ? lista.filter((r) => !consumato(r.jti)) : lista;
    },
    rimuovi(jti) {
      const id = String(jti || '');
      if (!id) return;
      for (const [mail, lista] of perEmail) {
        const vive = lista.filter((r) => r.jti !== id);
        if (vive.length) perEmail.set(mail, vive); else perEmail.delete(mail);
      }
    },
    /* Aggiornamento di una voce (es. esiti del controllo dati azienda nel
     * PDF, calcolati al primo elenco e poi cache). */
    annota(jti, extra) {
      const id = String(jti || '');
      if (!id || !extra || typeof extra !== 'object') return;
      for (const lista of perEmail.values()) {
        const voce = lista.find((r) => r.jti === id);
        if (voce) Object.assign(voce, extra);
      }
    }
  };
}

function createInviteStore(clock) {  const docs = new Map();
  const consumed = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;
  function sweep() {
    const t = now();
    for (const [jti, rec] of docs) if (t > rec.exp) docs.delete(jti);
    for (const [jti, exp] of consumed) if (t > exp) consumed.delete(jti);
  }
  return {
    save(jti, bytes, exp) {
      sweep();
      docs.set(jti, { bytes, exp });
    },
    get(jti) {
      sweep();
      return docs.get(jti) || null;
    },
    release(jti) {
      sweep();
      return docs.delete(jti);
    },
    consume(jti, exp) {
      sweep();
      if (consumed.has(jti)) return false;
      consumed.set(jti, Number(exp));
      docs.delete(jti);
      return true;
    },
    isConsumed(jti) {
      sweep();
      return consumed.has(jti);
    },
    sizes() {
      sweep();
      return { docs: docs.size, consumed: consumed.size };
    }
  };
}

function decodePdfBase64(b64) {
  if (typeof b64 !== 'string') return null;
  const clean = b64.replace(/^data:[^;,]*;base64,/i, '').replace(/\s+/g, '');
  if (!clean || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
  const bytes = Buffer.from(clean, 'base64');
  if (!bytes.length || bytes.length > PDF_MAX_BYTES) return null;
  return bytes;
}

/* Validazioni del body di POST /api/app/invite. Ritorna { ok, bytes, days } o { ok:false, error }. */
function validateInviteInput(input) {
  if (!input || typeof input !== 'object') return { ok: false, error: 'Body non valido' };
  if (typeof input.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) {
    return { ok: false, error: 'Email destinatario non valida' };
  }
  const rawDays = input.days === undefined || input.days === null || input.days === '' ? INVITE_DAYS_DEFAULT : input.days;
  const days = Number(rawDays);
  if (!Number.isInteger(days) || days < INVITE_DAYS_MIN || days > INVITE_DAYS_MAX) {
    return { ok: false, error: 'Scadenza non valida: giorni da ' + INVITE_DAYS_MIN + ' a ' + INVITE_DAYS_MAX };
  }
  if (!Array.isArray(input.fields) || !input.fields.length) {
    return { ok: false, error: 'Nessun campo riservato indicato' };
  }
  for (const f of input.fields) {
    const okField = (typeof f === 'string' && !!f.trim()) || !!(f && typeof f === 'object');
    if (!okField) return { ok: false, error: 'Campo riservato non valido' };
  }
  if (typeof input.pdfSha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(input.pdfSha256)) {
    return { ok: false, error: 'Impronta del PDF (sha256) non valida' };
  }
  if (typeof input.pdfName !== 'string' || !input.pdfName.trim() || input.pdfName.trim().length > PDFNAME_MAX) {
    return { ok: false, error: 'Nome del PDF non valido' };
  }
  const bytes = decodePdfBase64(input.pdfBase64);
  if (!bytes) return { ok: false, error: 'PDF non decodificabile o oltre il limite di 15 MB' };
  if (typeof input.note === 'string' && input.note.length > NOTE_MAX) {
    return { ok: false, error: 'Nota troppo lunga (max ' + NOTE_MAX + ' caratteri)' };
  }
  if (typeof input.company === 'string' && input.company.length > COMPANY_MAX) {
    return { ok: false, error: 'Nome azienda troppo lungo (max ' + COMPANY_MAX + ' caratteri)' };
  }
  const requireIdentity = input.requireIdentity === undefined ? false : input.requireIdentity;
  if (typeof requireIdentity !== 'boolean') {
    return { ok: false, error: 'requireIdentity non valido (booleano atteso)' };
  }
  /* Fase B: negoziazione pre-firma, routing ordinato multi-firmatario. */
  const negoziazione = input.negoziazione === undefined ? true : input.negoziazione;
  if (typeof negoziazione !== 'boolean') {
    return { ok: false, error: 'negoziazione non valido (booleano atteso)' };
  }
  const seq = input.seq === undefined || input.seq === null || input.seq === '' ? 1 : Number(input.seq);
  if (!Number.isInteger(seq) || seq < 1 || seq > SEQ_MAX) {
    return { ok: false, error: 'seq non valido: intero da 1 a ' + SEQ_MAX };
  }
  const signers = input.signers === undefined || input.signers === null || input.signers === '' ? Math.max(seq, 1) : Number(input.signers);
  if (!Number.isInteger(signers) || signers < 1 || signers > SEQ_MAX || signers < seq) {
    return { ok: false, error: 'signers non valido: intero da 1 a ' + SEQ_MAX + ', non inferiore a seq' };
  }
  return { ok: true, bytes, days, requireIdentity, negoziazione, seq, signers };
}

/* Input di POST /app/invite/signed: il firmato pre-certificato di QUESTO
 * firmatario + le firme (nome campo, pagina, rettangolo, PNG ritagliato) e le
 * risposte ai campi, per l'assemblaggio lato server del documento finale
 * unico. Limiti stretti: e' input di client non fidati. */
function sanitizeSignedInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const bytes = decodePdfBase64(raw.pdfBase64);
  if (!bytes) return null;
  const signedSha256 = typeof raw.signedSha256 === 'string' && /^[0-9a-fA-F]{64}$/.test(raw.signedSha256)
    ? raw.signedSha256.toLowerCase() : '';
  if (!signedSha256) return null;
  const answers = {};
  if (raw.answers && typeof raw.answers === 'object' && !Array.isArray(raw.answers)) {
    for (const [k, v] of Object.entries(raw.answers).slice(0, 50)) {
      const key = String(k).trim().slice(0, ID_MAX_LOCAL);
      const val = String(v == null ? '' : v).slice(0, 2000);
      if (key && val) answers[key] = val;
    }
  }
  const signs = [];
  if (Array.isArray(raw.signs)) {
    for (const s of raw.signs.slice(0, SIGNS_MAX)) {
      if (!s || typeof s !== 'object') continue;
      const name = typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, ID_MAX_LOCAL) : '';
      const png = decodePdfBase64(s.pngBase64);
      const pageIndex = Number.isInteger(s.pageIndex) && s.pageIndex >= 0 && s.pageIndex <= 999 ? s.pageIndex : -1;
      const rect = Array.isArray(s.rect) && s.rect.length === 4 && s.rect.every((n) => Number.isFinite(n) && n >= -1 && n <= 100000)
        ? s.rect.map((n) => Number(n)) : null;
      if (!name || !png || png.length > PNG_MAX_BYTES || pageIndex < 0 || !rect) continue;
      signs.push({ name, pageIndex, rect, png });
    }
  }
  return { bytes, signedSha256, answers, signs };
}

/* Store dei firmati per documento (Fase B): base PDF per l'assemblaggio,
 * firmato pre-certificato di ciascun firmatario e documento finale unico.
 * Memoria volatile con TTL come gli altri store: su Render free un riavvio la
 * svuota e l'assemblaggio salta (fail-open, le email restano inviate). */
function createSignedStore(clock) {
  const byDoc = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;
  function sweep() {
    const t = now();
    for (const [doc, rec] of byDoc) if (t > rec.exp) byDoc.delete(doc);
  }
  return {
    putBase(doc, bytes, exp, meta) {
      sweep();
      if (typeof doc !== 'string' || !doc || !Buffer.isBuffer(bytes)) return;
      const rec = byDoc.get(doc) || { byEmail: new Map(), exp: 0, addedAt: now() };
      rec.base = bytes;
      if (meta && typeof meta === 'object') {
        const prec = rec.meta || {};
        rec.meta = {
          name: String(meta.name || prec.name || '').slice(0, PDFNAME_MAX),
          totale: Number.isInteger(meta.totale) && meta.totale > 0 ? meta.totale : prec.totale || 0
        };
        /* Codice documento/contratto scelto dal mittente (o letto dal PDF):
         * resta nei meta del documento e finisce nella pagina di certificato;
         * un codice vuoto non cancella quello gia' presente. */
        const codiceNuovo = String(meta.codice == null ? '' : meta.codice).trim();
        const codice = codiceNuovo || String(prec.codice || '').trim();
        if (codice) rec.meta.codice = codice.slice(0, CODICE_MAX);
        /* Revisione professionale del modello di origine (avvocato/
         * commercialista partner): finisce nella pagina di certificato. */
        const rev = meta.revisione;
        if (rev && typeof rev === 'object' && !Array.isArray(rev) && rev.esito) {
          rec.meta.revisione = {
            esito: String(rev.esito).slice(0, 40),
            ruolo: String(rev.ruolo || '').slice(0, 40),
            nome: String(rev.nome || '').slice(0, PROFESSIONISTA_NOME_MAX),
            pacchetto: String(rev.pacchetto || '').slice(0, 40),
            note: String(rev.note || '').slice(0, 800),
            il: Number(rev.il) || now()
          };
        }
      }
      if (Number(exp) > rec.exp) rec.exp = Number(exp);
      byDoc.set(doc, rec);
    },
    put(doc, email, entry, exp) {
      sweep();
      if (typeof doc !== 'string' || !doc || !entry) return null;
      const rec = byDoc.get(doc) || { byEmail: new Map(), exp: 0 };
      rec.byEmail.set(email, Object.assign({ at: now() }, entry));
      if (Number(exp) > rec.exp) rec.exp = Number(exp);
      byDoc.set(doc, rec);
      return rec.byEmail.size;
    },
    count(doc) {
      sweep();
      const rec = byDoc.get(doc);
      return rec ? rec.byEmail.size : 0;
    },
    meta(doc) {
      const rec = byDoc.get(String(doc || '').toLowerCase());
      return rec && rec.meta ? rec.meta : null;
    },
    base(doc) {
      sweep();
      const rec = byDoc.get(doc);
      return rec && rec.base ? rec.base : null;
    },
    signers(doc) {
      sweep();
      const rec = byDoc.get(doc);
      return rec ? [...rec.byEmail.entries()].map(([email, e]) => Object.assign({ email }, e)) : [];
    },
    setFinal(doc, bytes, exp, extra) {
      sweep();
      const rec = byDoc.get(doc);
      if (!rec) return;
      rec.final = { bytes, at: now() };
      /* Timestamp RFC 3161 (TSA) del documento firmato: token conservato nel
       * registro, verifica crittografica possibile in ogni momento. */
      if (extra && typeof extra === 'object' && Object.keys(extra).length) rec.final.tsa = extra;
      if (Number(exp) > rec.exp) rec.exp = Number(exp);
    },
    getFinal(doc) {
      sweep();
      const rec = byDoc.get(doc);
      return rec && rec.final ? rec.final : null;
    },
    list() {
      sweep();
      const out = [];
      for (const [doc, rec] of byDoc) {
        out.push({
          doc,
          name: (rec.meta && rec.meta.name) || '',
          totale: (rec.meta && rec.meta.totale) || 0,
          codice: (rec.meta && rec.meta.codice) || '',
          aggiuntoIl: rec.addedAt || null,
          scadenza: rec.exp,
          firme: [...rec.byEmail.entries()].map(([email, e]) => ({ email, il: e.at || null })),
          finale: !!rec.final,
          tsaOk: !!(rec.final && rec.final.tsa)
        });
      }
      return out.sort((a, b) => (b.aggiuntoIl || 0) - (a.aggiuntoIl || 0));
    },
    sizes() {
      sweep();
      let entries = 0;
      let finals = 0;
      for (const rec of byDoc.values()) { entries += rec.byEmail.size; if (rec.final) finals++; }
      return { docs: byDoc.size, entries, finals };
    },
    /* Persistenza durabile: la firma e' un atto giuridico, l'archivio non
     * puo' vivere solo in RAM. I byte viaggiano in base64 nel JSON (il PDF
     * base e' condiviso per documento, le firme e il finale sono per-doc). */
    serialize() {
      sweep();
      const out = [];
      for (const [doc, rec] of byDoc) {
        out.push({
          doc,
          exp: rec.exp,
          addedAt: rec.addedAt || null,
          meta: rec.meta || null,
          base: rec.base ? rec.base.toString('base64') : null,
          final: rec.final ? { bytes: rec.final.bytes.toString('base64'), at: rec.final.at, tsa: rec.final.tsa || null } : null,
          firme: [...rec.byEmail.entries()].map(([email, e]) => ({
            email,
            at: e.at || null,
            signedSha256: e.signedSha256 || '',
            answers: e.answers || {},
            signs: Array.isArray(e.signs) ? e.signs : []
          }))
        });
      }
      return out;
    },
    hydrate(rows) {
      if (!Array.isArray(rows)) return 0;
      let n = 0;
      for (const r of rows) {
        if (!r || !/^[0-9a-f]{64}(\|v6env[a-f0-9]{4,32})?$/i.test(String(r.doc))) continue;
        const rec = { byEmail: new Map(), exp: Number(r.exp) || 0, addedAt: Number(r.addedAt) || now() };
        if (r.meta && typeof r.meta === 'object') {
          rec.meta = { name: String(r.meta.name || ''), totale: Number(r.meta.totale) || 0 };
          const rev = r.meta.revisione;
          if (rev && typeof rev === 'object' && rev.esito) {
            rec.meta.revisione = {
              esito: String(rev.esito).slice(0, 40),
              ruolo: String(rev.ruolo || '').slice(0, 40),
              nome: String(rev.nome || '').slice(0, PROFESSIONISTA_NOME_MAX),
              pacchetto: String(rev.pacchetto || '').slice(0, 40),
              note: String(rev.note || '').slice(0, 800),
              il: Number(rev.il) || now()
            };
          }
        }
        try {
          if (r.base) rec.base = Buffer.from(String(r.base), 'base64');
          if (r.final && r.final.bytes) rec.final = { bytes: Buffer.from(String(r.final.bytes), 'base64'), at: Number(r.final.at) || now(), tsa: r.final.tsa && typeof r.final.tsa === 'object' ? r.final.tsa : undefined };
        } catch (_) { continue; }
        for (const f of Array.isArray(r.firme) ? r.firme : []) {
          if (!f || !f.email) continue;
          rec.byEmail.set(String(f.email), {
            at: Number(f.at) || now(),
            signedSha256: String(f.signedSha256 || ''),
            answers: f.answers && typeof f.answers === 'object' ? f.answers : {},
            signs: Array.isArray(f.signs) ? f.signs : []
          });
        }
        byDoc.set(String(r.doc), rec);
        n++;
      }
      return n;
    }
  };
}

/* Libreria dei modelli dell'azienda (PDF AcroForm da compilare e mandare in
 * firma): RAM pura, la persistenza best-effort su /tmp la fa il server.
 * Nessuna scadenza: i modelli restano finche' non li toglie l'azienda o non
 * si svuota la RAM (limite documentato come per gli inviti). */
/* Tetto per-proprieta' (ogni azienda nella sua libreria) piu' un tetto
 * globale di sicurezza che protegge la RAM del server. */
const MODELLI_MAX_PER_OWNER = 50;
const MODELLI_MAX_GLOBAL = 5000;
const MODELLO_NAME_MAX = 120;

/* Revisione professionale dei modelli (avvocato/commercialista): il modello
 * nasce 'bozza' e diventa 'approvato' solo dopo il parere del professionista.
 * Il parere resta tracciato nel meta (chi, ruolo, note, quando) e scorre
 * nell'indice persistito. Ogni nuovo salvataggio del modello resetta la
 * revisione: il byte cambia, il parere precedente non vale piu'. */
const REVISIONE_RUOLI = ['avvocato', 'commercialista'];
/* Pacchetti del servizio di revisione (a pagamento, incasso gestito da Odoo):
 * 'giudizio' = solo parere sul documento; 'certificata' = il professionista
 * corregge anche il documento, che il server ricompone con la pagina di
 * certificazione. Il prezzo dipende dal ruolo del professionista. */
const REVISIONE_PACCHETTI = ['giudizio', 'certificata'];
const REVISIONE_PREZZI = {
  giudizio: { commercialista: 25, avvocato: 35 },
  certificata: { commercialista: 90, avvocato: 120 }
};
const REVISIONE_NOME_MAX = 80;
const REVISIONE_NOTE_MAX = 300;

function sanitizeRevisione(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const ruolo = String(raw.ruolo || '').trim().toLowerCase();
  if (!REVISIONE_RUOLI.includes(ruolo)) return null;
  const nome = String(raw.nome || '').trim().slice(0, REVISIONE_NOME_MAX);
  if (nome.length < 2) return null;
  return {
    ruolo,
    nome,
    note: String(raw.note || '').trim().slice(0, REVISIONE_NOTE_MAX),
    esito: raw.esito === 'modifiche' ? 'modifiche' : 'approvato',
    pacchetto: raw.pacchetto === 'certificata' ? 'certificata' : null
  };
}

/* ─── Registro professionisti partner (revisione documenti) ───
 * L'azienda (o V6) tiene l'elenco dei professionisti a cui spingere i modelli
 * da revisionare: ruolo (avvocato/commercialista), email per la notifica e
 * categorie di competenza (es. 'contratti', 'bilanci'). La spinta v1 crea una
 * richiesta con token monouso e a scadenza per il portale professionista. */
const PROFESSIONISTI_MAX = 50;
const PROFESSIONISTA_NOME_MAX = 80;
const PROFESSIONISTA_CATEGORIE_MAX = 5;
const PROFESSIONISTA_CATEGORIA_MAX = 40;
const PROFESSIONISTA_CALLBACK_MAX = 500;
const RICHIESTE_REVISIONE_MAX = 500;
const RICHIESTA_REVISIONE_GIORNI = 14;
const IDEMPOTENCY_KEY_MAX = 128;

/* Chiavi API del professionista: il portale a token resta il canale umano,
 * la chiave stabile (v6pr_) apre le API REST del professionista e il webhook
 * secret (v6wh_) firma le notifiche di nuovo incarico. La chiave esiste solo
 * come hash sul server, in chiaro solo nella risposta di emissione. */
const PRO_KEY_PREFIX = 'v6pr_';
const PRO_WEBHOOK_PREFIX = 'v6wh_';

function generaChiaviProfessionista() {
  return {
    apiKey: PRO_KEY_PREFIX + crypto.randomBytes(24).toString('hex'),
    webhookSecret: PRO_WEBHOOK_PREFIX + crypto.randomBytes(16).toString('hex')
  };
}

function sha256hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function emailValida(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || '').trim());
}

function createProfessionistiStore(clock) {
  const elenco = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;
  function sanitize(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const nome = String(raw.nome || '').trim().slice(0, PROFESSIONISTA_NOME_MAX);
    const ruolo = String(raw.ruolo || '').trim().toLowerCase();
    if (nome.length < 2 || !REVISIONE_RUOLI.includes(ruolo)) return null;
    const email = String(raw.email || '').trim().toLowerCase();
    if (!emailValida(email)) return null;
    const categorie = Array.isArray(raw.categorie)
      ? raw.categorie.map((c) => String(c || '').trim().slice(0, PROFESSIONISTA_CATEGORIA_MAX)).filter(Boolean).slice(0, PROFESSIONISTA_CATEGORIE_MAX)
      : [];
    /* Il callbackUrl dei webhook di incarico: se non arriva nel payload resta
     * quello gia' in archivio (undefined = "non toccare"). */
    let callbackUrl;
    if (raw.callbackUrl !== undefined && raw.callbackUrl !== null) {
      const cb = String(raw.callbackUrl || '').trim();
      if (cb) {
        if (!/^https?:\/\/.+/.test(cb) || cb.length > PROFESSIONISTA_CALLBACK_MAX) return null;
        callbackUrl = cb;
      } else {
        callbackUrl = null;
      }
    }
    return { nome, ruolo, email, categorie, callbackUrl };
  }
  function view(rec) {
    return { id: rec.id, nome: rec.nome, ruolo: rec.ruolo, email: rec.email, categorie: rec.categorie, callbackUrl: rec.callbackUrl || null, attivo: rec.attivo, creatoIl: rec.creatoIl };
  }
  return {
    salva(raw, id) {
      const dati = sanitize(raw);
      if (!dati) return { ok: false, error: 'Professionista non valido: servono nome (min 2), ruolo (avvocato/commercialista) ed email' };
      if (!id && elenco.size >= PROFESSIONISTI_MAX) return { ok: false, error: 'Registro pieno: massimo ' + PROFESSIONISTI_MAX + ' professionisti' };
      let rec = id ? elenco.get(String(id)) : null;
      if (!rec) {
        if (elenco.size >= PROFESSIONISTI_MAX) return { ok: false, error: 'Registro pieno: massimo ' + PROFESSIONISTI_MAX + ' professionisti' };
        rec = { id: crypto.randomBytes(6).toString('hex'), creatoIl: now(), attivo: true };
        elenco.set(rec.id, rec);
      }
      if (dati.callbackUrl !== undefined) rec.callbackUrl = dati.callbackUrl;
      delete dati.callbackUrl;
      Object.assign(rec, dati);
      return { ok: true, professionista: view(rec) };
    },
    lista() {
      return [...elenco.values()].sort((a, b) => b.creatoIl - a.creatoIl).map(view);
    },
    /* Emissione/rinnovo delle chiavi API del professionista: l'hash della
     * chiave e il webhook secret vivono solo qui, mai nelle viste. */
    chiavi(id, keyHash, webhookSecret) {
      const rec = elenco.get(String(id || ''));
      if (!rec) return null;
      if (!/^[a-f0-9]{64}$/.test(String(keyHash || ''))) return null;
      rec.keyHash = String(keyHash);
      rec.webhookSecret = String(webhookSecret || '');
      return view(rec);
    },
    autentica(key) {
      const k = String(key || '').trim();
      if (!k.startsWith(PRO_KEY_PREFIX)) return null;
      const h = sha256hex(k);
      for (const rec of elenco.values()) {
        if (!rec.keyHash) continue;
        if (rec.keyHash.length === h.length && crypto.timingSafeEqual(Buffer.from(rec.keyHash), Buffer.from(h))) {
          return rec.attivo ? rec : null;
        }
      }
      return null;
    },
    getAttivo(id) {
      const rec = elenco.get(String(id || ''));
      return rec && rec.attivo ? rec : null;
    },
    /* Smistamento automatico: l'azienda sceglie solo il tipo, il sistema
     * prende il primo professionista attivo di quel ruolo. */
    primoAttivo(ruolo) {
      const ruoloCercato = String(ruolo || '').trim().toLowerCase();
      if (!REVISIONE_RUOLI.includes(ruoloCercato)) return null;
      for (const rec of [...elenco.values()].sort((a, b) => b.creatoIl - a.creatoIl)) {
        if (rec.attivo && rec.ruolo === ruoloCercato) return rec;
      }
      return null;
    },
    rimuovi(id) {
      return elenco.delete(String(id || ''));
    },
    serialize() {
      return [...elenco.values()].map((r) => ({ id: r.id, nome: r.nome, ruolo: r.ruolo, email: r.email, categorie: r.categorie, callbackUrl: r.callbackUrl || null, keyHash: r.keyHash || null, webhookSecret: r.webhookSecret || null, attivo: r.attivo, creatoIl: r.creatoIl }));
    },
    hydrate(rows) {
      let n = 0;
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r || !/^[a-f0-9]{6,32}$/.test(String(r.id || '')) || !REVISIONE_RUOLI.includes(r.ruolo) || !emailValida(r.email)) continue;
        if (elenco.size >= PROFESSIONISTI_MAX) break;
        elenco.set(String(r.id), {
          id: String(r.id),
          nome: String(r.nome || '').trim().slice(0, PROFESSIONISTA_NOME_MAX) || 'Professionista',
          ruolo: r.ruolo,
          email: String(r.email).trim().toLowerCase(),
          categorie: Array.isArray(r.categorie) ? r.categorie.slice(0, PROFESSIONISTA_CATEGORIE_MAX).map((c) => String(c).slice(0, PROFESSIONISTA_CATEGORIA_MAX)) : [],
          callbackUrl: (typeof r.callbackUrl === 'string' && /^https?:\/\//.test(r.callbackUrl) && r.callbackUrl.length <= PROFESSIONISTA_CALLBACK_MAX) ? r.callbackUrl : null,
          keyHash: /^[a-f0-9]{64}$/.test(String(r.keyHash || '')) ? String(r.keyHash) : null,
          webhookSecret: typeof r.webhookSecret === 'string' ? r.webhookSecret.slice(0, 128) : null,
          attivo: r.attivo !== false,
          creatoIl: Number.isFinite(r.creatoIl) ? r.creatoIl : now()
        });
        n += 1;
      }
      return n;
    }
  };
}

/* Richieste di revisione spinte a un professionista: il token (hashato nel
 * registro) apre il portale professionista; a scadenza o dopo il parere non
 * vale piu'. Un nuovo push sullo stesso modello invalida le richieste aperte
 * precedenti: vale l'ultima versione del byte. */
function createRichiesteRevisioneStore(clock) {
  const richieste = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;
  const hash = (token) => crypto.createHash('sha256').update(String(token || '')).digest('hex');
  function view(rec) {
    return { id: rec.id, modelloId: rec.modelloId, professionistaId: rec.professionistaId, professionista: rec.professionista, pacchetto: rec.pacchetto || 'giudizio', prezzo: rec.prezzo || 0, stato: rec.stato, creataIl: rec.creataIl, scadeIl: rec.scadeIl, eseguitaIl: rec.eseguitaIl || null, esito: rec.esito || null, owner: rec.owner || null, callbackUrl: rec.callbackUrl || null, fonte: rec.fonte || 'menu', idempotencyKey: rec.idempotencyKey || null };
  }
  return {
    crea(modelloId, professionista, giorni, extra) {
      if (richieste.size >= RICHIESTE_REVISIONE_MAX) {
        for (const [k, r] of richieste) {
          if (r.scadeIl < now() || r.stato !== 'in_attesa') richieste.delete(k);
        }
        if (richieste.size >= RICHIESTE_REVISIONE_MAX) return { ok: false, error: 'Troppe richieste di revisione aperte' };
      }
      for (const r of richieste.values()) {
        if (r.modelloId === modelloId && r.stato === 'in_attesa') {
          r.stato = 'sostituita';
        }
      }
      const gg = Number(giorni) > 0 ? Number(giorni) : RICHIESTA_REVISIONE_GIORNI;
      const pacchetto = REVISIONE_PACCHETTI.includes(extra && extra.pacchetto) ? extra.pacchetto : 'giudizio';
      /* Il prezzo lo passa chi crea la richiesta: cosi' il gestore puo'
       * aggiornare i listini a runtime senza toccare l'env. */
      const prezzo = Number.isFinite(extra && extra.prezzo)
        ? extra.prezzo
        : ((REVISIONE_PREZZI[pacchetto] && REVISIONE_PREZZI[pacchetto][professionista.ruolo]) || 0);
      const token = crypto.randomBytes(24).toString('hex');
      const rec = {
        id: crypto.randomBytes(6).toString('hex'),
        modelloId: String(modelloId || ''),
        professionistaId: String(professionista.id || ''),
        professionista: { nome: professionista.nome, ruolo: professionista.ruolo, email: professionista.email },
        pacchetto,
        prezzo,
        tokenHash: hash(token),
        stato: 'in_attesa',
        creataIl: now(),
        scadeIl: now() + gg * 86400000,
        eseguitaIl: null,
        esito: null,
        owner: String((extra && extra.owner) || '').trim().toLowerCase() || null,
        callbackUrl: (extra && typeof extra.callbackUrl === 'string' && /^https?:\/\//.test(extra.callbackUrl) && extra.callbackUrl.length <= PROFESSIONISTA_CALLBACK_MAX) ? extra.callbackUrl : null,
        fonte: extra && extra.fonte === 'api' ? 'api' : 'menu',
        idempotencyKey: String((extra && extra.idempotencyKey) || '').trim().slice(0, IDEMPOTENCY_KEY_MAX) || null
      };
      richieste.set(rec.id, rec);
      return { ok: true, token, richiesta: view(rec) };
    },
    lista() {
      return [...richieste.values()].sort((a, b) => b.creataIl - a.creataIl).map(view);
    },
    get(id) {
      const r = richieste.get(String(id || ''));
      return r ? view(r) : null;
    },
    perProfessionista(professionistaId) {
      const pid = String(professionistaId || '');
      return [...richieste.values()].filter((r) => r.professionistaId === pid).sort((a, b) => b.creataIl - a.creataIl).map(view);
    },
    perOwner(owner) {
      const o = String(owner || '').trim().toLowerCase();
      return [...richieste.values()].filter((r) => (r.owner || '') === o).sort((a, b) => b.creataIl - a.creataIl).map(view);
    },
    perOwnerKey(owner, key) {
      const o = String(owner || '').trim().toLowerCase();
      const k = String(key || '').trim().slice(0, IDEMPOTENCY_KEY_MAX);
      if (!o || !k) return null;
      for (const r of richieste.values()) {
        if (r.owner === o && r.idempotencyKey === k) return view(r);
      }
      return null;
    },
    setEsito(id, esito) {
      const r = richieste.get(String(id || ''));
      if (!r) return null;
      r.esito = esito === 'modifiche' ? 'modifiche' : 'approvato';
      return view(r);
    },
    valida(token) {
      const h = hash(token);
      for (const r of richieste.values()) {
        if (r.tokenHash === h) {
          if (r.stato !== 'in_attesa') return { ok: false, motivo: r.stato === 'eseguita' ? 'eseguita' : 'non_valida' };
          if (r.scadeIl < now()) return { ok: false, motivo: 'scaduta' };
          return { ok: true, richiesta: r };
        }
      }
      return { ok: false, motivo: 'non_valida' };
    },
    segnaEseguita(id) {
      const r = richieste.get(String(id || ''));
      if (!r) return null;
      r.stato = 'eseguita';
      r.eseguitaIl = now();
      return view(r);
    },
    serialize() {
      return [...richieste.values()].map((r) => ({ id: r.id, modelloId: r.modelloId, professionistaId: r.professionistaId, professionista: r.professionista, pacchetto: r.pacchetto, prezzo: r.prezzo, tokenHash: r.tokenHash, stato: r.stato, creataIl: r.creataIl, scadeIl: r.scadeIl, eseguitaIl: r.eseguitaIl, esito: r.esito || null, owner: r.owner || null, callbackUrl: r.callbackUrl || null, fonte: r.fonte || 'menu', idempotencyKey: r.idempotencyKey || null }));
    },
    hydrate(rows) {
      let n = 0;
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r || !/^[a-f0-9]{6,32}$/.test(String(r.id || '')) || !/^[a-f0-9]{64}$/.test(String(r.tokenHash || ''))) continue;
        if (richieste.size >= RICHIESTE_REVISIONE_MAX) break;
        richieste.set(String(r.id), {
          id: String(r.id),
          modelloId: String(r.modelloId || ''),
          professionistaId: String(r.professionistaId || ''),
          professionista: r.professionista && typeof r.professionista === 'object' ? { nome: String(r.professionista.nome || ''), ruolo: String(r.professionista.ruolo || ''), email: String(r.professionista.email || '') } : null,
          pacchetto: REVISIONE_PACCHETTI.includes(r.pacchetto) ? r.pacchetto : 'giudizio',
          prezzo: Number.isFinite(r.prezzo) ? r.prezzo : 0,
          tokenHash: String(r.tokenHash),
          stato: ['in_attesa', 'sostituita', 'eseguita'].includes(r.stato) ? r.stato : 'sostituita',
          creataIl: Number.isFinite(r.creataIl) ? r.creataIl : now(),
          scadeIl: Number.isFinite(r.scadeIl) ? r.scadeIl : now(),
          eseguitaIl: Number.isFinite(r.eseguitaIl) ? r.eseguitaIl : null,
          esito: r.esito === 'modifiche' ? 'modifiche' : (r.esito === 'approvato' ? 'approvato' : null),
          owner: String(r.owner || '').trim().toLowerCase() || null,
          callbackUrl: (typeof r.callbackUrl === 'string' && /^https?:\/\//.test(r.callbackUrl) && r.callbackUrl.length <= PROFESSIONISTA_CALLBACK_MAX) ? r.callbackUrl : null,
          fonte: r.fonte === 'api' ? 'api' : 'menu',
          idempotencyKey: String(r.idempotencyKey || '').trim().slice(0, IDEMPOTENCY_KEY_MAX) || null
        });
        n += 1;
      }
      return n;
    }
  };
}

function createModelStore(clock) {
  const modelli = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;
  function meta(rec) {
    return {
      id: rec.id,
      name: rec.name,
      sha: rec.sha,
      size: rec.size,
      addedAt: rec.addedAt,
      stato: rec.stato || 'bozza',
      revisione: rec.revisione || null,
      owner: rec.owner || null
    };
  }
  function normalizzaOwner(owner) {
    const o = String(owner || '').trim().toLowerCase();
    return o || null;
  }
  return {
    save(name, bytes, id, owner) {
      const mio = normalizzaOwner(owner);
      const miei = [...modelli.values()].filter((m) => (m.owner || null) === mio).length;
      if (miei >= MODELLI_MAX_PER_OWNER) {
        return { ok: false, error: 'La tua libreria e\u2019 piena: massimo ' + MODELLI_MAX_PER_OWNER + ' modelli (togline uno prima)' };
      }
      if (modelli.size >= MODELLI_MAX_GLOBAL) {
        return { ok: false, error: 'Libreria del servizio piena: contatta l\u2019amministrazione V6' };
      }
      const rec = {
        id: /^[a-f0-9]{6,32}$/.test(String(id || '')) ? String(id) : crypto.randomBytes(6).toString('hex'),
        name: String(name || '').trim().slice(0, MODELLO_NAME_MAX),
        sha: crypto.createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
        addedAt: now(),
        stato: 'bozza',
        revisione: null,
        owner: normalizzaOwner(owner),
        bytes
      };
      modelli.set(rec.id, rec);
      return { ok: true, modello: meta(rec) };
    },
    setRevisione(id, raw) {
      const rec = modelli.get(String(id || ''));
      if (!rec) return null;
      const rev = sanitizeRevisione(raw);
      if (!rev) return null;
      rec.stato = rev.esito === 'approvato' ? 'approvato' : 'bozza';
      rec.revisione = { ruolo: rev.ruolo, nome: rev.nome, note: rev.note, esito: rev.esito, pacchetto: rev.pacchetto, il: now() };
      return meta(rec);
    },
    /* Sostituisce il byte del modello con la versione ricomposta dal
     * professionista (revisione certificata). */
    aggiornaBytes(id, bytes) {
      const rec = modelli.get(String(id || ''));
      if (!rec || !Buffer.isBuffer(bytes) || !bytes.length) return null;
      rec.bytes = bytes;
      rec.sha = crypto.createHash('sha256').update(bytes).digest('hex');
      rec.size = bytes.length;
      return meta(rec);
    },
    /* Senza argomento la lista resta completa (persistenza, console); con
     * l'owner ritorna solo i modelli di quell'azienda (multi-tenant). */
    list(owner) {
      const tutti = [...modelli.values()].map(meta).sort((a, b) => b.addedAt - a.addedAt);
      const o = normalizzaOwner(owner);
      return o ? tutti.filter((m) => m.owner === o) : tutti;
    },
    get(id) {
      return modelli.get(String(id || '')) || null;
    },
    remove(id) {
      return modelli.delete(String(id || ''));
    },
    sizes() {
      return { modelli: modelli.size };
    },
    MAX: MODELLI_MAX_PER_OWNER,
    MAX_GLOBAL: MODELLI_MAX_GLOBAL,
    NAME_MAX: MODELLO_NAME_MAX
  };
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function inviteLink(token) {
  return SIGN_BASE + encodeURIComponent(token);
}

/* Link per i destinatari aziende registrate: apre la DASHBOARD (dopo l'accesso
 * con codice email il documento compare in "Documenti da firmare"). */
function dashLink(token) {
  return DASH_BASE + encodeURIComponent(token);
}

function formatDeadline(exp) {
  try {
    return new Date(exp).toLocaleString('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'long', timeStyle: 'short' });
  } catch (_) {
    return new Date(exp).toISOString();
  }
}

function inviteEmailHtml(opts) {
  const dash = !!opts.dash;
  const link = dash ? dashLink(opts.token) : inviteLink(opts.token);
  const scade = formatDeadline(opts.exp);
  const note = typeof opts.note === 'string' && opts.note.trim()
    ? '<p style="margin:16px 0;padding:12px 16px;background:#eef2ff;border-left:4px solid #4338ca;">' + escapeHtml(opts.note.trim()) + '</p>'
    : '';
  const intro = dash
    ? '<p>' + escapeHtml(opts.company || 'Un\u2019azienda') + ' ti ha inviato un documento da firmare: <strong>' + escapeHtml(opts.name) + '</strong>. Come azienda registrata V6 lo trovi nella tua dashboard, dove puoi firmare con la firma e il timbro salvati della tua azienda.</p>'
    : '<p>Hai ricevuto un documento da firmare: <strong>' + escapeHtml(opts.name) + '</strong>.</p>';
  const passi = dash
    ? ['<li>Entra nella tua dashboard con il codice email (sei gi\u00e0 registrata).</li>',
       '<li>Apri il documento da \u201cDocumenti da firmare\u201d: i dati della tua azienda si precompilano da soli.</li>',
       '<li>Apponi firma, iniziali o timbro salvati e invia.</li>']
    : ['<li>Apri il link: l\u2019app carica il documento in modo protetto.</li>',
       '<li>Completa i campi riservati e apponi la tua firma.</li>',
       '<li>Il documento firmato arriva a V6 Impresa.</li>'];
  return [
    '<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;background:#ffffff;color:#1f2937;">',
    '<h2 style="color:#4338ca;">Invito alla firma — ' + escapeHtml(opts.name) + '</h2>',
    intro,
    '<p style="margin:24px 0;"><a href="' + link + '" style="background:#4338ca;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:8px;display:inline-block;">' + (dash ? 'Apri la tua dashboard V6' : 'Apri e firma il documento') + '</a></p>',
    '<p>Come funziona:</p>',
    '<ol>',
    ...passi,
    '</ol>',
    '<p><strong>Scadenza:</strong> ' + escapeHtml(scade) + '</p>',
    '<p><strong>Monouso:</strong> appena invii, l\u2019accesso si chiude.</p>',
    note,
    '<p style="color:#6b7280;">— ' + escapeHtml(opts.company || 'V6 Impresa') + '</p>',
    '</div>'
  ].join('');
}

function inviteEmailText(opts) {
  const dash = !!opts.dash;
  const link = dash ? dashLink(opts.token) : inviteLink(opts.token);
  const scade = formatDeadline(opts.exp);
  const lines = dash
    ? [
        'Invito alla firma — ' + opts.name,
        '',
        (opts.company || 'Un\u2019azienda') + ' ti ha inviato un documento da firmare: ' + opts.name + '.',
        'Come azienda registrata V6 lo firmi dalla tua dashboard, con la firma e il timbro salvati della tua azienda:',
        link,
        '',
        'Come funziona: entra con il codice email, apri il documento da \u201cDocumenti da firmare\u201d (i dati della tua azienda si precompilano da soli), applica firma o timbro salvati e invia.',
        'Scadenza: ' + scade,
        'Monouso: appena invii, l\u2019accesso si chiude.'
      ]
    : [
        'Invito alla firma — ' + opts.name,
        '',
        'Hai ricevuto un documento da firmare: ' + opts.name + '.',
        'Apri questo link per accedere al documento protetto e firmare:',
        link,
        '',
        'Come funziona: apri il link, completa i campi riservati e firma; il documento firmato arriva a V6 Impresa.',
        'Scadenza: ' + scade,
        'Monouso: appena invii, l\u2019accesso si chiude.'
      ];
  if (typeof opts.note === 'string' && opts.note.trim()) lines.push('', 'Nota: ' + opts.note.trim());
  lines.push('', '— ' + (opts.company || 'V6 Impresa'));
  return lines.join('\n');
}

function safePdfFilename(name) {
  const clean = String(name || 'documento.pdf').replace(/[\r\n"\\]/g, '_').trim();
  return clean || 'documento.pdf';
}

/* Data in UTC nel formato YYYY-MM-DD HH:MM:SSZ (usato per signed_at). */
function utcTimestamp(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + 'Z';
}

/* Input dell'evento firmato dal client: SOLO method, signed_at e signed_sha256.
 * Email, IP e qualunque campo estraneo NON sono mai accettati dal client: email e IP
 * vengono aggiunti dal server (dal token e dalla connessione). */
function sanitizeEventInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  let method = '';
  if (typeof raw.method === 'string') method = raw.method.trim().slice(0, EVENT_METHOD_MAX);
  let signedAt = '';
  if (raw.signed_at !== undefined && raw.signed_at !== null && raw.signed_at !== '') {
    const d = new Date(raw.signed_at);
    if (!isNaN(d.getTime())) signedAt = utcTimestamp(d.getTime());
  }
  let sha = '';
  if (typeof raw.signed_sha256 === 'string' && /^[0-9a-fA-F]{64}$/.test(raw.signed_sha256)) {
    sha = raw.signed_sha256.toLowerCase();
  }
  return { method, signed_at: signedAt, signed_sha256: sha };
}

/* Attestazione di verifica dell'identita' (SPID/CIE): schema ammesso, livello 2 o 3,
 * idp/sub con limiti di lunghezza, data di autenticazione obbligatoria in UTC.
 * null se manca lo schema, il livello o una data valida. */
function sanitizeIdentityAttestation(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const schema = IDENTITY_SCHEMAS.includes(raw.schema) ? raw.schema : null;
  const levelNum = Number(raw.level);
  const level = levelNum === 2 || levelNum === 3 ? levelNum : null;
  if (!schema || !level) return null;
  if (raw.auth_at === undefined || raw.auth_at === null || raw.auth_at === '') return null;
  const d = new Date(raw.auth_at);
  if (isNaN(d.getTime())) return null;
  const idp = typeof raw.idp === 'string' ? raw.idp.trim().slice(0, IDENTITY_IDP_MAX) : '';
  const sub = typeof raw.sub === 'string' ? raw.sub.trim().slice(0, IDENTITY_SUB_MAX) : '';
  return { schema, level, idp, sub, auth_at: utcTimestamp(d.getTime()) };
}

/* Attestazioni di identita' per invito (jti), in memoria: il connettore SPID/CIE
 * le concede dopo l'autenticazione; l'evento di firma le include come auth.
 * Memoria volatile, sweep a scadenza a ogni accesso. */
function createIdentityStore(clock) {
  const byJti = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;
  function sweep() {
    const t = now();
    for (const [jti, rec] of byJti) if (t > rec.exp) byJti.delete(jti);
  }
  return {
    grant(jti, attestation, exp) {
      sweep();
      if (typeof jti !== 'string' || !jti) return false;
      byJti.set(jti, { attestation, exp: Number(exp) });
      return true;
    },
    get(jti) {
      sweep();
      const rec = byJti.get(jti);
      return rec ? Object.assign({}, rec.attestation) : null;
    }
  };
}

/* Verifica di un id_token OIDC RS256 contro un JWKS (zero dipendenze, node:crypto).
 * Controlla algoritmo, firma, issuer, audience, scadenza (JWT exp in secondi) e nonce. */
function verifyIdToken(opts) {
  const t = Number.isFinite(opts.now) ? opts.now : Date.now();
  const nowSec = Math.floor(t / 1000);
  const parts = String(opts.idToken || '').split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1]) return { ok: false, reason: 'formato' };
  let header;
  let claims;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch (_) {
    return { ok: false, reason: 'payload' };
  }
  if (!header || header.alg !== 'RS256') return { ok: false, reason: 'algoritmo' };
  if (!parts[2]) return { ok: false, reason: 'firma' };
  const keys = Array.isArray(opts.jwks) ? opts.jwks : (opts.jwks && opts.jwks.keys) || [];
  let jwk = null;
  if (header.kid) {
    jwk = keys.find((k) => k && k.kid === header.kid) || null;
  } else if (keys.length === 1) {
    jwk = keys[0];
  }
  if (!jwk) return { ok: false, reason: 'chiave' };
  let key;
  try {
    key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  } catch (_) {
    return { ok: false, reason: 'chiave' };
  }
  let signature;
  try {
    signature = Buffer.from(parts[2], 'base64url');
  } catch (_) {
    return { ok: false, reason: 'firma' };
  }
  const signed = Buffer.from(parts[0] + '.' + parts[1], 'utf8');
  if (!crypto.verify('RSA-SHA256', signed, key, signature)) return { ok: false, reason: 'firma' };
  if (!claims || claims.iss !== opts.issuer) return { ok: false, reason: 'issuer' };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(opts.audience)) return { ok: false, reason: 'audience' };
  if (!Number.isFinite(claims.exp) || nowSec > claims.exp) return { ok: false, reason: 'exp' };
  if (opts.nonce !== undefined && claims.nonce !== opts.nonce) return { ok: false, reason: 'nonce' };
  return { ok: true, claims };
}

/* Flussi di autenticazione OIDC in corso: state (32 byte random, TTL 10 minuti,
 * uso unico) legato a jti + nonce e al token dell'invito per il redirect finale. */
function createAuthFlowStore(clock) {
  const byState = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;
  function sweep() {
    const t = now();
    for (const [state, rec] of byState) if (t > rec.exp) byState.delete(state);
  }
  return {
    start(jti, token, inviteExp) {
      sweep();
      if (typeof jti !== 'string' || !jti) return null;
      const state = crypto.randomBytes(AUTH_STATE_BYTES).toString('hex');
      const nonce = crypto.randomBytes(16).toString('hex');
      const exp = now() + AUTH_STATE_TTL_MS;
      byState.set(state, { jti, nonce, token: String(token || ''), inviteExp: Number(inviteExp) || 0, exp });
      return { state, nonce, exp };
    },
    take(state) {
      sweep();
      const key = String(state || '');
      const rec = byState.get(key);
      if (!rec) return null;
      byState.delete(key);
      return { jti: rec.jti, nonce: rec.nonce, token: rec.token, inviteExp: rec.inviteExp };
    },
    sizes() {
      sweep();
      return byState.size;
    }
  };
}

/* Eventi di firma per documento, raggruppati per hash del PDF originale (doc del token):
 * piu' inviti sullo stesso documento condividono la lista (certificato multi-firmatario).
 * Memoria volatile come i documenti: sweep a scadenza a ogni accesso. Gli eventi
 * sopravvivono al consume dell'invito. */
function createEventStore(clock) {
  const byDoc = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;
  function sweep() {
    const t = now();
    for (const [doc, rec] of byDoc) if (t > rec.exp) byDoc.delete(doc);
  }
  return {
    append(doc, ev, exp) {
      sweep();
      if (typeof doc !== 'string' || !doc) return null;
      let rec = byDoc.get(doc);
      if (!rec) {
        rec = { events: [], exp: 0 };
        byDoc.set(doc, rec);
      }
      if (rec.events.length >= EVENTS_MAX_PER_DOC) return null;
      if (Number(exp) > rec.exp) rec.exp = Number(exp);
      const entry = Object.assign({ n: rec.events.length + 1 }, ev);
      rec.events.push(entry);
      return entry.n;
    },
    list(doc) {
      sweep();
      const rec = byDoc.get(doc);
      return rec ? rec.events.map((e) => Object.assign({}, e)) : [];
    },
    sizes() {
      sweep();
      let events = 0;
      for (const rec of byDoc.values()) events += rec.events.length;
      return { docs: byDoc.size, events };
    }
  };
}

module.exports = {
  AUTH_STATE_BYTES,
  AUTH_STATE_TTL_MS,
  COMPANY_MAX,
  EVENT_METHOD_MAX,
  EVENTS_MAX_PER_DOC,
  IDENTITY_IDP_MAX,
  IDENTITY_SUB_MAX,
  IDENTITY_SCHEMAS,
  INVITE_DAYS_DEFAULT,
  INVITE_DAYS_MAX,
  INVITE_DAYS_MIN,
  NOTE_MAX,
  PDFNAME_MAX,
  PDF_MAX_BYTES,
  TOKEN_TYPE,
  SEQ_MAX,
  SIGNS_MAX,
  createAuthFlowStore,
  createEventStore,
  createIdentityStore,
  createInviteStore,
  createInvitiArrivoStore,
  createSignedStore,
  createModelStore,
  createProfessionistiStore,
  createRichiesteRevisioneStore,
  generaChiaviProfessionista,
  sha256hex,
  PROFESSIONISTA_CALLBACK_MAX,
  REVISIONE_RUOLI,
  REVISIONE_PACCHETTI,
  REVISIONE_PREZZI,
  sanitizeRevisione,
  emailValida,
  decodePdfBase64,
  formatDeadline,
  inviteEmailHtml,
  inviteEmailText,
  inviteLink,
  dashLink,
  mintInviteToken,
  normalizzaFirme,
  safePdfFilename,
  sanitizeEventInput,
  sanitizeIdentityAttestation,
  sanitizeSignedInput,
  utcTimestamp,
  validateInviteInput,
  verifyIdToken,
  verifyInviteToken
};
