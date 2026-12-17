/* Sign-as-a-Service: strato partner sopra il flusso di firma di V6 Sign.
 * Le piattaforme terze (LMS, HR, gestionali) aprono envelope di firma via API
 * REST con chiave partner; il motore riusa gli inviti interni (token firmati)
 * e avvisa la piattaforma con webhook firmati HMAC-SHA256.
 * Modulo puro (nessuna I/O obbligatoria): autenticazione, validazione,
 * store envelope e firma/verifica webhook sono testabili senza rete. */

const crypto = require('crypto');
const { normalizzaFirme } = require('./app-invite.js');

const PARTNER_ID_MAX = 64;
const API_KEY_PREFIX = 'v6sk_';
const WEBHOOK_SECRET_PREFIX = 'v6wh_';
const ENVELOPES_MAX_PER_PARTNER = 200;
const SIGNERS_MAX = 10;
const IDEMPOTENCY_MAX = 128;
const CALLBACK_MAX = 500;
const WEBHOOK_TOLERANCE_MS = 5 * 60 * 1000;

function sha256hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/* ---------- Chiavi partner ----------
 * Env: V6_SAS_PARTNERS = "partnerId:apiKey:webhookSecret[,altro...]".
 * L'API key va conservata solo come hash (leak dell'env non basta a firmare,
 * ma il confronto richiede l'hash: la chiave in chiaro non e' mai in RAM se
 * non al parse). Il webhook secret resta in chiaro: serve per firmare HMAC. */

function parsePartnersEnv(raw) {
  const partners = new Map();
  for (const parte of String(raw || '').split(',')) {
    const parteTrim = parte.trim();
    if (!parteTrim) continue;
    const parti = parteTrim.split(':');
    if (parti.length < 2 || parti.length > 3) continue;
    const id = parti[0].trim().slice(0, PARTNER_ID_MAX);
    const apiKey = parti[1].trim();
    const webhookSecret = (parti[2] || '').trim();
    if (!id || !apiKey.startsWith(API_KEY_PREFIX)) continue;
    partners.set(id, {
      id,
      keyHash: sha256hex(apiKey),
      webhookSecret: webhookSecret || null,
      fromEnv: true
    });
  }
  return partners;
}

function createPartnerAuth(partners) {
  return {
    authenticate(rawKey) {
      const key = String(rawKey || '').trim();
      if (!key.startsWith(API_KEY_PREFIX)) return { ok: false, reason: 'formato' };
      for (const p of partners.values()) {
        if (crypto.timingSafeEqual(Buffer.from(p.keyHash), Buffer.from(sha256hex(key)))) {
          return { ok: true, partnerId: p.id, partner: p };
        }
      }
      return { ok: false, reason: 'chiave' };
    },
    configured() {
      return partners.size > 0;
    },
    /* Elenco per la console di amministrazione (senza hash di chiavi): serve
     * a far vedere anche i partner configurati solo da variabile d'ambiente,
     * che non hanno una registrazione nel registro self-service. */
    lista() {
      return [...partners.values()].map((p) => ({ id: p.id, fromEnv: !!p.fromEnv, webhook: !!p.webhookSecret }));
    },
    get(partnerId) {
      return partners.get(String(partnerId || '')) || null;
    },
    /* Registrazione self-service: aggiunge un partner in RAM (l'id dell'env
     * non e' mai sovrascrivibile: collisione rifiutata). */
    add(partner) {
      const id = String(partner && partner.id || '');
      if (!id || partners.has(id)) return { ok: false, error: partners.has(id) ? 'ID partner gia\u2019 in uso' : 'ID partner mancante' };
      if (!/^[a-f0-9]{64}$/.test(String(partner.keyHash || ''))) return { ok: false, error: 'keyHash mancante o non valido' };
      partners.set(id, {
        id,
        keyHash: String(partner.keyHash),
        webhookSecret: partner.webhookSecret || null,
        fromEnv: false
      });
      return { ok: true };
    },
    remove(partnerId) {
      const p = partners.get(String(partnerId || ''));
      if (!p || p.fromEnv) return false;
      return partners.delete(String(partnerId || ''));
    }
  };
}

/* ---------- Registrazione self-service ---------- */

/* Piani commerciali: quota envelope per periodo (finestra mobile) e massimo
 * firmatari per envelope. 'gratuita' e' il piano di default dell'attivazione
 * self-service; 'enterprise' non ha quota envelope (0 = illimitato). */
const PIANI = {
  gratuita: { nome: 'Gratuita', envelopeSettimana: 2, envelopeMese: 0, firmatariMax: 1 },
  starter: { nome: 'Starter', envelopeSettimana: 0, envelopeMese: 20, firmatariMax: 1 },
  business: { nome: 'Business', envelopeSettimana: 0, envelopeMese: 100, firmatariMax: 10 },
  enterprise: { nome: 'Enterprise', envelopeSettimana: 0, envelopeMese: 0, firmatariMax: 10 }
};

/* Massimo di chiavi API attive per azienda sul piano gratuito. */
const CHIAVI_MAX_GRATUITA = 2;
const ORDINE_PIANI = ['gratuita', 'starter', 'business', 'enterprise'];

/* Piano migliore attivo tra le registrazioni di un'azienda (ricerca per email). */
function pianoMigliore(registrazioni, email) {
  const mail = String(email || '').trim().toLowerCase();
  let best = 'gratuita';
  for (const r of Array.isArray(registrazioni) ? registrazioni : []) {
    if (String(r.email || '').trim().toLowerCase() !== mail) continue;
    if (r.stato !== 'attiva') continue;
    if (ORDINE_PIANI.indexOf(r.piano) > ORDINE_PIANI.indexOf(best)) best = r.piano;
  }
  return best;
}

/* Firme dell'azienda: somma delle envelope aperte dalle sue chiavi API + di
 * quelle inviate dal menu della dashboard, che il server registra con un
 * partnerId sintetico per azienda e che consumano la stessa quota. */
function conteggioFirmeAzienda(registrazioni, envelopes, email, daTs, menuPartnerId) {
  const mail = String(email || '').trim().toLowerCase();
  let n = envelopes.conteggioPeriodo(menuPartnerId, daTs);
  for (const r of Array.isArray(registrazioni) ? registrazioni : []) {
    if (String(r.email || '').trim().toLowerCase() !== mail) continue;
    n += envelopes.conteggioPeriodo(r.partnerId, daTs);
  }
  return n;
}

/* Il partner di riferimento di un'azienda con piu' registrazioni attive:
 * il piano migliore (piu' quota per l'azienda), a pari piano la piu' recente,
 * a pari createdAt il partnerId piu' piccolo — sempre lo stesso a parita'
 * di dati, mai la prima che capita nell'elenco. */
function partnerRiferimento(registrazioni) {
  return [...registrazioni].sort((a, b) => {
    const dp = ORDINE_PIANI.indexOf(b.piano) - ORDINE_PIANI.indexOf(a.piano);
    if (dp) return dp;
    const dt = (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    if (dt) return dt;
    return String(a.partnerId || '').localeCompare(String(b.partnerId || ''));
  })[0];
}

const AZIENDA_MAX = 120;
const RICHIERE_MAX_PER_EMAIL = 3;
const RICHIERE_MAX_PER_IP = 5;
const RICHIERE_WINDOW_MS = 3600000;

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
  const callbackUrl = String(raw.callbackUrl || '').trim();
  /* http su loopback solo in test (V6_SAS_WEBHOOK_LOOPBACK=1): in produzione
   * la registrazione, come le envelope, vuole https. */
  const schemaOk = process.env.V6_SAS_WEBHOOK_LOOPBACK === '1'
    ? /^https?:\/\//i.test(callbackUrl)
    : /^https:\/\//i.test(callbackUrl);
  if (callbackUrl && (!schemaOk || callbackUrl.length > CALLBACK_MAX)) {
    return { ok: false, error: 'callbackUrl deve essere un URL https (max ' + CALLBACK_MAX + ' caratteri)' };
  }
  return { ok: true, azienda, email, callbackUrl };
}

/* Registro dei partner registrati via pagina pubblica: in RAM con
 * persistenza best-effort a cura del server (stesso approccio dei modelli).
 * Rate limit: max 3 richieste per email e 5 per IP nella finestra. */
function createRegistrazioniStore(clock) {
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
      callbackUrl: rec.callbackUrl,
      keyHash: rec.keyHash,
      webhookSecret: rec.webhookSecret,
      piano: rec.piano,
      stato: rec.stato,
      createdAt: rec.createdAt
    };
  }

  return {
    richiedi(input, ip, chiavi) {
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
      /* Chiavi opzionali: la registrazione pubblica crea l'account azienda
       * SENZA chiavi (le attiva il titolare dalla sua dashboard, sezione Le
       * mie API); la creazione dalla dashboard passa le chiavi subito. */
      const rec = {
        partnerId,
        azienda: input.azienda,
        email,
        callbackUrl: input.callbackUrl || '',
        keyHash: chiavi ? sha256hex(chiavi.apiKey) : '',
        webhookSecret: chiavi ? chiavi.webhookSecret : '',
        piano: 'gratuita',
        stato: 'attiva',
        createdAt: now()
      };
      partner.set(partnerId, rec);
      return { ok: true, partner: row(rec) };
    },
    /* Attivazione: il titolare chiede le chiavi dalla sua dashboard sulla
     * registrazione ancora senza chiavi (stesso partnerId, nessun doppione). */
    attivaChiavi(id, chiavi) {
      const rec = partner.get(String(id || ''));
      if (!rec || !chiavi || !chiavi.apiKey) return null;
      rec.keyHash = sha256hex(chiavi.apiKey);
      rec.webhookSecret = chiavi.webhookSecret;
      return row(rec);
    },
    list() {
      return [...partner.values()].sort((a, b) => b.createdAt - a.createdAt).map(row);
    },
    get(partnerId) {
      const rec = partner.get(String(partnerId || ''));
      return rec ? row(rec) : null;
    },
    setPiano(partnerId, piano) {
      const rec = partner.get(String(partnerId || ''));
      if (!rec || !PIANI[piano]) return null;
      rec.piano = piano;
      return row(rec);
    },
    /* Cambio dell'email di registrazione: da qui arrivano login tenant,
     * notifica di documento completato e conteggio quota azienda. */
    setEmail(partnerId, email) {
      const rec = partner.get(String(partnerId || ''));
      const nuova = String(email || '').trim().toLowerCase();
      if (!rec || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nuova)) return null;
      rec.email = nuova;
      return row(rec);
    },
    piano(partnerId) {
      const rec = partner.get(String(partnerId || ''));
      return rec ? rec.piano : null;
    },
    revoca(partnerId) {
      const rec = partner.get(String(partnerId || ''));
      if (!rec || rec.stato !== 'attiva') return null;
      rec.stato = 'revocata';
      return row(rec);
    },
    /* Per la persistenza best-effort del server (scrittura/lettura JSON). */
    serialize() {
      return this.list();
    },
    hydrate(rows) {
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r || !r.partnerId || !/^[a-f0-9]{64}$/.test(String(r.keyHash)) || partner.has(r.partnerId)) continue;
        partner.set(r.partnerId, {
          partnerId: String(r.partnerId),
          azienda: String(r.azienda || ''),
          email: String(r.email || ''),
          callbackUrl: String(r.callbackUrl || ''),
          keyHash: String(r.keyHash),
          webhookSecret: r.webhookSecret || null,
          piano: PIANI[r.piano] ? r.piano : 'gratuita',
          stato: r.stato === 'revocata' ? 'revocata' : 'attiva',
          createdAt: Number(r.createdAt) || now()
        });
      }
    },
    sizes() {
      return { partner: partner.size };
    }
  };
}

/* ---------- Mappa delle parti per modello (Sign-as-a-Service) ----------
 * La piattaforma che usa sempre lo stesso PDF definisce le parti UNA sola
 * volta (campi per posizione, senza email): la mappa resta legata
 * all'impronta del PDF e alla create basta passare i firmatari in ordine. */
function createMappaPartiStore(clock) {
  const mappe = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;
  const chiave = (partnerId, docSha256) => String(partnerId || '') + '|' + String(docSha256 || '').toLowerCase();
  function normalizza(partiIn) {
    if (!Array.isArray(partiIn) || !partiIn.length || partiIn.length > SIGNERS_MAX) return null;
    const out = [];
    for (const p of partiIn) {
      const campi = (Array.isArray(p && p.campi) ? p.campi : [])
        .filter((x) => typeof x === 'string' && x.trim())
        .map((x) => x.trim().slice(0, 120))
        .slice(0, 60);
      const firme = normalizzaFirme(p && p.firme);
      if (!campi.length && !firme.length) return null;
      out.push({ campi, firme });
    }
    return out;
  }
  return {
    salva(partnerId, docSha256, partiIn) {
      const parti = normalizza(partiIn);
      if (!parti) return null;
      const rec = { partnerId: String(partnerId || ''), docSha256: String(docSha256 || '').toLowerCase(), parti, createdAt: now() };
      mappe.set(chiave(partnerId, docSha256), rec);
      return rec;
    },
    get(partnerId, docSha256) {
      return mappe.get(chiave(partnerId, docSha256)) || null;
    },
    serialize() {
      return [...mappe.values()];
    },
    hydrate(rows) {
      if (!Array.isArray(rows)) return 0;
      let n = 0;
      for (const r of rows) {
        if (!r || !/^[a-f0-9]{8,64}$/i.test(String(r.docSha256 || '')) || !r.partnerId) continue;
        const parti = normalizza(r.parti);
        if (!parti) continue;
        mappe.set(chiave(r.partnerId, r.docSha256), {
          partnerId: String(r.partnerId),
          docSha256: String(r.docSha256).toLowerCase(),
          parti,
          createdAt: Number(r.createdAt) || now()
        });
        n++;
      }
      return n;
    },
    sizes() {
      return { mappe: mappe.size };
    }
  };
}

/* ---------- Validazione envelope ---------- */

function validateEnvelopeInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Corpo della richiesta non valido' };
  }
  const name = String(raw.name || '').trim();
  if (!name || name.length > 120) {
    return { ok: false, error: 'Nome documento mancante o oltre 120 caratteri' };
  }
  const signersIn = Array.isArray(raw.signers) ? raw.signers : [];
  if (!signersIn.length || signersIn.length > SIGNERS_MAX) {
    return { ok: false, error: 'Da 1 a ' + SIGNERS_MAX + ' firmatari richiesti' };
  }
  const emails = [];
  const parti = [];
  const nomiCampi = (v) => (Array.isArray(v) ? v
    .filter((x) => typeof x === 'string' && x.trim())
    .map((x) => x.trim().slice(0, 120))
    .slice(0, 60) : []);
  for (const s of signersIn) {
    const email = String((s && s.email) || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, error: 'Email firmatario non valida: "' + email.slice(0, 60) + '"' };
    }
    if (emails.includes(email)) {
      return { ok: false, error: 'Firmatario duplicato: ' + email };
    }
    emails.push(email);
    parti.push({ email, campi: nomiCampi(s && s.campi), firme: normalizzaFirme(s && s.firme) });
  }
  const conLavoro = parti.filter((p) => p.campi.length || p.firme.length);
  if (conLavoro.length && conLavoro.length !== parti.length) {
    return { ok: false, error: 'Con le parti di firma (campi o aree firma) ogni firmatario deve avere il suo lavoro' };
  }
  let bytes = null;
  try {
    const buf = Buffer.from(String(raw.pdfBase64 || ''), 'base64');
    if (buf.length > 0 && buf.length <= 15 * 1024 * 1024 && buf.slice(0, 5).toString('latin1') === '%PDF-') {
      bytes = buf;
    }
  } catch (_) { /* non decodificabile */ }
  if (!bytes) {
    return { ok: false, error: 'PDF mancante, non decodificabile o oltre il limite di 15 MB' };
  }
  let days = Number.isInteger(raw.days) ? raw.days : 30;
  if (days < 1 || days > 30) {
    return { ok: false, error: 'days deve essere tra 1 e 30' };
  }
  let callbackUrl = String(raw.callbackUrl || '').trim();
  if (callbackUrl) {
    /* http su loopback solo in test (V6_SAS_WEBHOOK_LOOPBACK=1): in
     * produzione il callback deve essere https. */
    const schemaOk = process.env.V6_SAS_WEBHOOK_LOOPBACK === '1'
      ? /^https?:\/\//i.test(callbackUrl)
      : /^https:\/\//i.test(callbackUrl);
    if (!schemaOk || callbackUrl.length > CALLBACK_MAX) {
      return { ok: false, error: 'callbackUrl deve essere un URL https (max ' + CALLBACK_MAX + ' caratteri)' };
    }
  } else {
    callbackUrl = '';
  }
  const idempotencyKey = String(raw.idempotencyKey || '').trim().slice(0, IDEMPOTENCY_MAX);
  return {
    ok: true,
    name,
    signers: emails,
    bytes,
    docSha256: sha256hex(bytes),
    days,
    callbackUrl,
    idempotencyKey,
    sendInvites: raw.sendInvites === true,
    codice: String(raw.codice || '').trim().slice(0, 80),
    parti: conLavoro.length ? parti : null
  };
}

/* ---------- Store degli envelope ---------- */

function createEnvelopeStore(clock) {
  const envelopes = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;

  function summary(rec) {
    return {
      id: rec.id,
      partnerId: rec.partnerId,
      name: rec.name,
      docSha256: rec.docSha256,
      docKey: rec.docKey || rec.docSha256,
      status: rec.status,
      createdAt: rec.createdAt,
      expiresAt: rec.expiresAt,
      callbackUrl: rec.callbackUrl,
      signers: rec.signers.map((s) => {
        const out = {
          email: s.email,
          status: s.status,
          signedAt: s.signedAt || null,
          url: s.url || ''
        };
        if (s.campi && s.campi.length) out.campi = s.campi;
        return out;
      })
    };
  }

  return {
    create(input, opts) {
      const partnerId = String((opts && opts.partnerId) || '');
      if ([...envelopes.values()].filter((e) => e.partnerId === partnerId).length >= ENVELOPES_MAX_PER_PARTNER) {
        return { ok: false, error: 'Limite di ' + ENVELOPES_MAX_PER_PARTNER + ' envelope attivi per partner raggiunto' };
      }
      const id = (opts && opts.id) || crypto.randomBytes(8).toString('hex');
      const rec = {
        id,
        partnerId,
        name: input.name,
        docSha256: input.docSha256,
        /* Chiave di storage del ciclo firma: le envelope API usano una chiave
         * propria (docSha|id) perche' lo stesso modello puo' avere tante
         * envelope in parallelo; il menu resta sull'impronta pura. */
        docKey: String((opts && opts.docKey) || input.docSha256).toLowerCase(),
        callbackUrl: input.callbackUrl,
        idempotencyKey: input.idempotencyKey || '',
        status: 'in_firma',
        createdAt: now(),
        expiresAt: now() + input.days * 86400000,
        signers: input.signers.map((email) => ({
          email,
          token: (opts && opts.tokens && opts.tokens[email]) || '',
          url: (opts && opts.urls && opts.urls[email]) || '',
          campi: (opts && opts.campiByEmail && opts.campiByEmail[email]) || [],
          status: 'inviato',
          signedAt: null
        }))
      };
      envelopes.set(id, rec);
      return { ok: true, envelope: summary(rec) };
    },
    findByKey(partnerId, idempotencyKey) {
      if (!idempotencyKey) return null;
      for (const rec of envelopes.values()) {
        if (rec.partnerId === partnerId && rec.idempotencyKey === idempotencyKey) return summary(rec);
      }
      return null;
    },
    get(id) {
      const rec = envelopes.get(String(id || ''));
      return rec ? summary(rec) : null;
    },
    conteggioPeriodo(partnerId, daTs) {
      let n = 0;
      for (const rec of envelopes.values()) {
        if (rec.partnerId === partnerId && rec.createdAt >= daTs) n++;
      }
      return n;
    },
    byDoc(docSha256) {
      const sha = String(docSha256 || '').toLowerCase();
      let pura = null;
      for (const rec of envelopes.values()) {
        /* Il documento in archivio puo' avere la chiave per-envelope (API)
         * o l'impronta pura (menu e vecchi dati): la chiave esatta vince. */
        if ((rec.docKey || rec.docSha256) === sha) return summary(rec);
        if (!pura && rec.docSha256 === sha) pura = rec;
      }
      if (pura) return summary(pura);
      return null;
    },
    recordSignature(docKey, email) {
      const chiave = String(docKey || '').toLowerCase();
      for (const rec of envelopes.values()) {
        if ((rec.docKey || rec.docSha256) !== chiave) continue;
        const signer = rec.signers.find((s) => s.email === String(email || '').toLowerCase());
        if (signer && signer.status !== 'firmato') {
          signer.status = 'firmato';
          signer.signedAt = now();
        }
        if (rec.signers.every((s) => s.status === 'firmato')) rec.status = 'completa';
        return summary(rec);
      }
      return null;
    },
    setFinal(id) {
      const rec = envelopes.get(String(id || ''));
      if (!rec) return null;
      rec.status = 'completa';
      return summary(rec);
    },
    sweep() {
      const t = now();
      for (const [id, rec] of envelopes) if (t > rec.expiresAt) envelopes.delete(id);
    },
    list(partnerId) {
      return [...envelopes.values()]
        .filter((e) => !partnerId || e.partnerId === partnerId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(summary);
    },
    sizes() {
      return { envelopes: envelopes.size };
    },
    serialize() {
      return [...envelopes.values()].map((rec) => ({
        id: rec.id,
        partnerId: rec.partnerId,
        name: rec.name,
        docSha256: rec.docSha256,
        docKey: rec.docKey || rec.docSha256,
        callbackUrl: rec.callbackUrl,
        idempotencyKey: rec.idempotencyKey,
        status: rec.status,
        createdAt: rec.createdAt,
        expiresAt: rec.expiresAt,
        signers: rec.signers.map((s) => ({
          email: s.email,
          token: s.token,
          url: s.url,
          campi: s.campi || [],
          status: s.status,
          signedAt: s.signedAt || null
        }))
      }));
    },
    hydrate(rows) {
      if (!Array.isArray(rows)) return 0;
      let n = 0;
      for (const r of rows) {
        if (!r || !/^[a-f0-9]{8,32}$/.test(String(r.id)) || !Array.isArray(r.signers)) continue;
        envelopes.set(String(r.id), {
          id: String(r.id),
          partnerId: String(r.partnerId || ''),
          name: String(r.name || ''),
          docSha256: String(r.docSha256 || '').toLowerCase(),
          docKey: String(r.docKey || r.docSha256 || '').toLowerCase(),
          callbackUrl: String(r.callbackUrl || ''),
          idempotencyKey: String(r.idempotencyKey || ''),
          status: r.status === 'completa' ? 'completa' : 'in_firma',
          createdAt: Number(r.createdAt) || now(),
          expiresAt: Number(r.expiresAt) || now() + 30 * 86400000,
          signers: r.signers.map((s) => ({
            email: String(s.email || '').toLowerCase(),
            token: String(s.token || ''),
            url: String(s.url || ''),
            campi: Array.isArray(s.campi) ? s.campi.map((c) => String(c || '').slice(0, 120)) : [],
            status: s.status === 'firmato' ? 'firmato' : 'inviato',
            signedAt: Number(s.signedAt) || null
          }))
        });
        n++;
      }
      return n;
    },
    MAX_PER_PARTNER: ENVELOPES_MAX_PER_PARTNER,
    SIGNERS_MAX
  };
}

/* ---------- Webhook firmati HMAC-SHA256 ----------
 * Header: X-V6-Signature: t=<ms>,v1=<hmac_hex>
 * Firma su "<t>.<body>" (schema Stripe-like): previa replay entro la tolleranza. */

function webhookSignature(secret, body, ts) {
  const t = Number.isFinite(ts) ? ts : Date.now();
  const mac = crypto.createHmac('sha256', String(secret || '')).update(t + '.' + String(body || '')).digest('hex');
  return 't=' + t + ',v1=' + mac;
}

function verifyWebhook(secret, body, header, nowMs) {
  const headerStr = String(header || '');
  const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(headerStr);
  if (!m) return { ok: false, reason: 'header' };
  const t = Number(m[1]);
  const ora = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (Math.abs(ora - t) > WEBHOOK_TOLERANCE_MS) return { ok: false, reason: 'replay' };
  const atteso = webhookSignature(secret, body, t).split('v1=')[1];
  const a = Buffer.from(atteso);
  const b = Buffer.from(m[2]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'firma' };
  return { ok: true };
}

function webhookPayload(envelope, event, extra) {
  return JSON.stringify(Object.assign({
    event: String(event || ''),
    envelopeId: envelope.id,
    docSha256: envelope.docSha256,
    name: envelope.name,
    status: envelope.status,
    signers: envelope.signers.map((s) => {
      const out = { email: s.email, status: s.status, signedAt: s.signedAt };
      if (s.campi && s.campi.length) out.campi = s.campi;
      return out;
    }),
    timestamp: new Date().toISOString()
  }, extra && typeof extra === 'object' ? extra : {}));
}

/* Anti-SSRF: il callbackUrl e' scelto dal partner, quindi il server non deve
 * mai contattare indirizzi interni (metadata cloud, servizi privati). Si
 * risolve il DNS e si bloccano i range riservati; la connessione parte verso
 * l'IP verificato (servername resta il dominio, per il SNI/TLS). */
function ipPrivato(ip) {
  if (ip.includes(':')) {
    const pulito = ip.toLowerCase().split('%')[0];
    return pulito === '::1' || pulito === '::' || pulito.startsWith('fc') || pulito.startsWith('fd') || pulito.startsWith('fe80');
  }
  const parti = ip.split('.').map(Number);
  if (parti.length !== 4 || parti.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parti;
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && parti[2] === 2)
    || (a === 198 && (b === 18 || b === 19))
    || a >= 224;
}

function ipPubblici(hostname, dnsMod) {
  const dns = dnsMod || require('dns');
  return new Promise((risolvi) => {
    dns.lookup(hostname, { all: true, verbatim: true }, (err, indirizzi) => {
      if (err || !indirizzi || !indirizzi.length) return risolvi([]);
      risolvi(indirizzi.map((i) => i.address));
    });
  });
}

/* Invio webhook best-effort: ritorna una promessa che non lancia mai
 * (l'esito va nei log del chiamante); timeout fisso, nessun retry automatico
 * in v0 (la piattaforma puo' rileggere lo stato via GET). */
async function dispatchWebhook(url, body, secret, httpsMod, dnsMod) {
  return (async () => {
    let target;
    try {
      target = new URL(url);
    } catch (_) {
      return { ok: false, reason: 'url' };
    }
    /* In test (V6_SAS_WEBHOOK_LOOPBACK=1) il partner puo' ricevere su
     * http://127.0.0.1: in produzione solo https verso host pubblici. */
    const loopbackOk = process.env.V6_SAS_WEBHOOK_LOOPBACK === '1';
    const httpOk = loopbackOk && target.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(target.hostname);
    if (target.protocol !== 'https:' && !httpOk) return { ok: false, reason: 'protocollo' };
    const indirizzi = await ipPubblici(target.hostname, dnsMod);
    if (!indirizzi.length || indirizzi.some((ip) => {
      if (loopbackOk && (ip === '127.0.0.1' || ip === '::1')) return false;
      return ipPrivato(ip);
    })) {
      return { ok: false, reason: 'host' };
    }
    const mod = httpOk ? require('http') : (httpsMod || require('https'));
    const payload = Buffer.from(String(body || ''), 'utf8');
    return await new Promise((resolve) => {
      const req = mod.request({
        host: indirizzi[0],
        servername: target.hostname,
        port: target.port || (httpOk ? 80 : 443),
        path: target.pathname + target.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': payload.length,
          'Host': target.host,
          'X-V6-Signature': webhookSignature(secret, payload.toString('utf8'))
        },
        timeout: 10000
      }, (res) => {
        res.resume();
        res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode }));
      });
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, reason: 'timeout' }); });
      req.on('error', () => resolve({ ok: false, reason: 'rete' }));
      req.end(payload);
    });
  })();
}

/* ---------- Coda di retry per i webhook ----------
 * L'invio a una piattaforma terza non deve andare perso per un istante di
 * rete: la coda ritenta con backoff (1 min, 5 min, 30 min) e scarta subito i
 * motivi non ritentabili (URL malformato, protocollo non https). Per ogni
 * coppia envelope+evento vale l'ultimo stato: un aggiornamento piu' recente
 * sostituisce quello ancora in coda. */

const WEBHOOK_RETRY_RITARDI = [60000, 300000, 1800000];
const WEBHOOK_NON_RITENTABILI = ['url', 'protocollo', 'host'];

/* ---------- Billing (Stripe Checkout, v0) ----------
 * I prezzi live vivono in Stripe: l'env STRIPE_PRICE_<PIANO> contiene il price
 * ID di ogni piano vendibile online. Senza chiave o senza prezzi il billing
 * e' spento e l'API risponde 503 con istruzioni (nessun crash, nessun
 * fallimento silenzioso). Il webhook firma con lo schema Stripe ufficiale
 * (t in secondi, HMAC su "t.corpo"). */
const STRIPE_TOLLERANZA_MS = 300000;

function verificaFirmaStripe(segreto, corpo, header, nowMs) {
  const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(String(header || ''));
  if (!m) return { ok: false, reason: 'header' };
  const ora = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (Math.abs(ora - Number(m[1]) * 1000) > STRIPE_TOLLERANZA_MS) return { ok: false, reason: 'replay' };
  const atteso = crypto.createHmac('sha256', String(segreto || '')).update(m[1] + '.' + String(corpo || '')).digest('hex');
  const a = Buffer.from(atteso);
  const b = Buffer.from(m[2]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'firma' };
  return { ok: true };
}

function createStripeBilling(opts) {
  const chiave = String((opts && opts.chiave) || '').trim();
  const prezzoPerPiano = {};
  const prezziRaw = (opts && opts.prezzi) || {};
  for (const piano of Object.keys(prezziRaw)) {
    const id = String(prezziRaw[piano] || '').trim();
    if (id) prezzoPerPiano[piano] = id;
  }
  const fai = (opts && typeof opts.fetchImpl === 'function' && opts.fetchImpl) || fetch;
  return {
    configurato() {
      return !!chiave && Object.keys(prezzoPerPiano).length > 0;
    },
    prezziDisponibili() {
      return Object.keys(prezzoPerPiano);
    },
    async creaCheckout({ piano, partnerId, email, successoUrl, cancelUrl }) {
      if (!chiave) return { ok: false, stato: 503, error: 'Stripe non configurato: imposta STRIPE_SECRET_KEY' };
      const price = prezzoPerPiano[String(piano || '')];
      if (!price) return { ok: false, stato: 400, error: 'Piano non vendibile online (serve STRIPE_PRICE_' + String(piano || '').toUpperCase() + '): ' + String(piano || '') };
      if (!successoUrl || !cancelUrl) return { ok: false, stato: 400, error: 'URL di ritorno mancanti' };
      const params = new URLSearchParams();
      params.set('mode', 'subscription');
      params.set('client_reference_id', String(partnerId || ''));
      params.set('metadata[piano]', String(piano));
      params.set('metadata[partnerId]', String(partnerId || ''));
      params.set('success_url', String(successoUrl));
      params.set('cancel_url', String(cancelUrl));
      if (email) params.set('customer_email', String(email));
      params.set('line_items[0][price]', price);
      params.set('line_items[0][quantity]', '1');
      let out;
      try {
        const res = await fai('https://api.stripe.com/v1/checkout/sessions', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + chiave, 'content-type': 'application/x-www-form-urlencoded' },
          body: params.toString()
        });
        out = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { ok: false, stato: 502, error: (out && out.error && out.error.message) || 'Stripe ' + res.status };
        }
      } catch (e) {
        return { ok: false, stato: 502, error: 'Stripe non raggiungibile: ' + ((e && e.message) || 'rete') };
      }
      return { ok: true, id: out.id || null, url: out.url || null, customerId: out.customer || null };
    }
  };
}

function createWebhookQueue(opts) {
  const invia = (opts && opts.invia) || dispatchWebhook;
  const now = (opts && typeof opts.clock === 'function' && opts.clock) || Date.now;
  const ritardi = (opts && opts.ritardi) || WEBHOOK_RETRY_RITARDI;
  const log = (opts && typeof opts.log === 'function' && opts.log) || ((livello, msg) => console[livello](msg));
  /* Hook opzionale per l'osservabilita: chiamato a ogni tentativo con l'esito. */
  const onEsito = (opts && typeof opts.onEsito === 'function' && opts.onEsito) || null;
  const coda = new Map();
  let timer = null;
  /* Pool a concorrenza limitata: prima la coda lanciava un nuovo ciclo a ogni
   * accoda durante l'await degli invii, e i cicli concorrenti ritravano gli
   * stessi item (webhook duplicati) o li perdevano (item cancellato da un
   * altro ciclo). Qui ogni item viene rimosso dalla coda SINCRONAMENTE prima
   * dell'invio: un solo ciclo puo' prenderlo, quindi mai duplicati; il limite
   * di lavoratori evita che un endpoint lento blocchi tutti gli altri. */
  const LAVORATORI = (opts && Number.isFinite(opts.lavoratori) && opts.lavoratori > 0) ? opts.lavoratori : 5;
  let attivi = 0;

  function pianifica() {
    let prossimo = null;
    for (const item of coda.values()) {
      if (prossimo === null || item.nextAt < prossimo) prossimo = item.nextAt;
    }
    if (prossimo === null) return;
    if (timer) {
      if (timer._prossimoAt !== undefined && timer._prossimoAt <= prossimo) return;
      clearTimeout(timer);
      timer = null;
    }
    timer = setTimeout(() => {
      timer = null;
      lavora();
    }, Math.max(0, prossimo - now()));
    timer._prossimoAt = prossimo;
    if (timer.unref) timer.unref();
  }

  function prossimoItem() {
    const ora = now();
    for (const [chiave, item] of coda.entries()) {
      if (item.nextAt <= ora) {
        coda.delete(chiave);
        return [chiave, item];
      }
    }
    return null;
  }

  async function lavora() {
    while (attivi < LAVORATORI) {
      const preso = prossimoItem();
      if (!preso) break;
      attivi += 1;
      eseguiItem(preso[0], preso[1]).finally(() => {
        attivi -= 1;
        pianifica();
      });
    }
  }

  async function eseguiItem(chiave, item) {
    let esito;
    try {
      esito = await invia(item.url, item.body, item.secret);
    } catch (_) {
      esito = { ok: false, reason: 'rete' };
    }
    if (onEsito) {
      try { onEsito({ evento: item.evento, envelopeId: item.envelopeId, ok: !!esito.ok, motivo: esito.reason || null, status: esito.status || null, tentativi: item.tentativi + 1, esitoIl: now() }); } catch (_) { /* mai bloccare la coda */ }
    }
    if (esito.ok) {
      log('log', 'SaaS webhook ' + item.evento + ' per ' + item.envelopeId + ' inviato (tentativo ' + (item.tentativi + 1) + ')');
      return;
    }
    if (WEBHOOK_NON_RITENTABILI.includes(esito.reason)) {
      log('error', 'SaaS webhook ' + item.evento + ' per ' + item.envelopeId + ' scartato: ' + esito.reason);
      return;
    }
    if (item.tentativi >= ritardi.length) {
      log('error', 'SaaS webhook ' + item.evento + ' per ' + item.envelopeId + ' abbandonato dopo ' + (item.tentativi + 1) + ' tentativi (' + (esito.reason || esito.status) + ')');
      return;
    }
    item.tentativi += 1;
    item.nextAt = now() + ritardi[item.tentativi - 1];
    coda.set(chiave, item);
    log('log', 'SaaS webhook ' + item.evento + ' per ' + item.envelopeId + ' fallito (' + (esito.reason || esito.status) + '), ritento tra ' + Math.round(ritardi[item.tentativi - 1] / 1000) + 's');
  }

  return {
    accoda(item) {
      if (!item || !item.url || !item.envelopeId) return;
      coda.set(item.envelopeId + ':' + item.evento, {
        url: String(item.url),
        body: String(item.body || ''),
        secret: String(item.secret || ''),
        evento: String(item.evento || ''),
        envelopeId: String(item.envelopeId),
        tentativi: 0,
        nextAt: now()
      });
      pianifica();
    },
    size() {
      return coda.size;
    },
    /* Per i test: ritenta subito tutto cio' che e' in coda e attendi il termine. */
    async _lavora() {
      if (timer) { clearTimeout(timer); timer = null; }
      for (const item of coda.values()) item.nextAt = now();
      await lavora();
      while (coda.size || attivi > 0) {
        for (const item of coda.values()) item.nextAt = now();
        await new Promise((r) => setTimeout(r, 5));
        await lavora();
      }
    },
    ferma() {
      if (timer) { clearTimeout(timer); timer = null; }
    }
  };
}

/* ---------- Agenti con potere di firma (firma da V6 Chat) ----------
 * Grant (partnerId, mxid): l'azienda abilita i SUOI agenti (voci del registro
 * chat con la sua azienda, mai gli esterni) a firmare da V6 Chat. L'email del
 * firmatario e' quella verificata con codice monouso: cambiare email resetta
 * la verifica. Persistenza come le registrazioni (serialize/hydrate). */
function createAgentiStore(clock) {
  const now = typeof clock === 'function' ? clock : Date.now;
  const perPartner = new Map();

  function mappa(partnerId) {
    const id = String(partnerId || '');
    if (!perPartner.has(id)) perPartner.set(id, new Map());
    return perPartner.get(id);
  }

  function row(rec) {
    return {
      partnerId: rec.partnerId,
      mxid: rec.mxid,
      email: rec.email,
      emailVerificata: rec.emailVerificata,
      abilitato: rec.abilitato,
      da: rec.da,
      ts: rec.ts
    };
  }

  function validaMxid(mxid) {
    return typeof mxid === 'string' && mxid.startsWith('@') && mxid.includes(':') && mxid.length <= 255;
  }

  function validaEmail(email) {
    return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  }

  return {
    get(partnerId, mxid) {
      const rec = mappa(partnerId).get(String(mxid || '').trim().toLowerCase());
      return rec ? row(rec) : null;
    },
    lista(partnerId) {
      return [...mappa(partnerId).values()].sort((a, b) => a.ts - b.ts).map(row);
    },
    /* Abilita/disabilita (o registra l'email in attesa di verifica): l'email
     * nuova torna NON verificata, quella invariata conserva lo stato. */
    imposta(input) {
      const partnerId = String((input && input.partnerId) || '');
      const mxid = String((input && input.mxid) || '').trim().toLowerCase();
      const email = String((input && input.email) || '').trim().toLowerCase();
      if (!partnerId || !validaMxid(mxid) || !validaEmail(email)) return null;
      const map = mappa(partnerId);
      const attuale = map.get(mxid);
      const rec = {
        partnerId,
        mxid,
        email,
        emailVerificata: attuale ? (attuale.email === email ? attuale.emailVerificata : false) : false,
        abilitato: input && typeof input.abilitato === 'boolean'
          ? (input.abilitato && (!attuale || attuale.email === email) && (!attuale || attuale.emailVerificata))
          : (attuale ? attuale.abilitato : false),
        /* Chi ha concesso resta finche' non ridichiarato: una chiamata senza
         * 'da' (es. solo verifica email) non deve cancellare la traccia. */
        da: input && input.da !== undefined ? String(input.da || '').trim().slice(0, 255) : (attuale ? attuale.da : ''),
        ts: now()
      };
      map.set(mxid, rec);
      return row(rec);
    },
    /* Codice monouso confermato: l'email del grant diventa verificata. */
    verificaEmail(partnerId, mxid) {
      const rec = mappa(partnerId).get(String(mxid || '').trim().toLowerCase());
      if (!rec) return null;
      rec.emailVerificata = true;
      rec.ts = now();
      return row(rec);
    },
    serialize() {
      const tutte = [];
      for (const mappa_ of perPartner.values()) for (const rec of mappa_.values()) tutte.push(row(rec));
      return tutte;
    },
    hydrate(rows) {
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r || !r.partnerId || !validaMxid(r.mxid) || !validaEmail(r.email)) continue;
        if (mappa(r.partnerId).has(String(r.mxid).toLowerCase())) continue;
        mappa(r.partnerId).set(String(r.mxid).toLowerCase(), {
          partnerId: String(r.partnerId),
          mxid: String(r.mxid).toLowerCase(),
          email: String(r.email).trim().toLowerCase(),
          emailVerificata: r.emailVerificata === true,
          abilitato: r.abilitato === true,
          da: String(r.da || ''),
          ts: Number(r.ts) || now()
        });
      }
    },
    sizes() {
      return { agenti: [...perPartner.values()].reduce((n, m) => n + m.size, 0) };
    }
  };
}

/* ---------- Gate di firma da V6 Chat (fatturazione) ----------
 * L'agente firma per l'azienda se: (1) la sua voce del registro chat ha
 * l'azienda; (2) esiste una registrazione partner ATTIVA con quell'azienda;
 * (3) il grant (partnerId, mxid) e' abilitato; (4) il piano ha quota residua
 * nella finestra mobile (stesso conteggio dei canali dashboard e API).
 * ECCEZIONE al fail-open: questo gate e' fatturazione, resta CHIUSO senza
 * sottoscrizione (il fail-open protegge l'integrita' della firma in corso,
 * non l'accesso al servizio). Factory con dipendenze iniettate: testabile
 * senza rete. */
/* Verifica della grafia di un'azienda scritta nel registro chat contro le
 * registrazioni V6 Sign attive: la normalizzazione e' la stessa del gate
 * (trim + minuscolo, cap 120) cosi' "match" qui significa "autorizzera'".
 * Risponde solo vero/falso col nome canonico: nessun elenco di aziende. */
function createAziendaVerifica(opts) {
  const registrazioni = opts.registrazioni;
  return {
    verifica(raw) {
      const az = String(raw || '').trim().toLowerCase().slice(0, AZIENDA_MAX);
      if (az.length < 2) return { match: false };
      const trovate = registrazioni().filter(
        (r) => r.stato === 'attiva' && String(r.azienda || '').trim().toLowerCase().slice(0, AZIENDA_MAX) === az,
      );
      if (!trovate.length) return { match: false };
      return { match: true, azienda: partnerRiferimento(trovate).azienda };
    },
  };
}

function createGateFirmaChat(opts) {
  const leggiRegistro = opts.leggiRegistro;
  const registrazioni = opts.registrazioni;
  const agenti = opts.agenti;
  const envelopes = opts.envelopes;
  const partnerIdDi = opts.partnerIdDi;
  const now = opts && typeof opts.now === 'function' ? opts.now : Date.now;

  function pianoDi(mailAzienda, registrazioniAzienda) {
    const pianoNome = pianoMigliore(registrazioniAzienda, mailAzienda);
    return { pianoNome, piano: PIANI[pianoNome] || PIANI.gratuita };
  }

  function quotaDi(mailAzienda, registrazioniTutte, registrazioniAzienda, piano) {
    if (!(piano.envelopeSettimana > 0 || piano.envelopeMese > 0)) return null;
    const finestra = piano.envelopeSettimana > 0 ? 7 : 30;
    const limite = piano.envelopeSettimana > 0 ? piano.envelopeSettimana : piano.envelopeMese;
    return {
      limite,
      usate: conteggioFirmeAzienda(registrazioniTutte, envelopes, mailAzienda, now() - finestra * 86400000, partnerIdDi(mailAzienda)),
      periodo: piano.envelopeSettimana > 0 ? 'settimana' : 'mese'
    };
  }

  return {
    async autorizza(mxid) {
      const utente = String(mxid || '').trim().toLowerCase();
      const registro = await leggiRegistro();
      const voce = registro ? (registro.get(utente) || null) : null;
      if (!voce || !voce.azienda) return { ok: false, motivo: 'senza_azienda' };
      const az = String(voce.azienda || "").trim().toLowerCase().slice(0, AZIENDA_MAX);
      const tutte = registrazioni();
      const registrazioniAzienda = tutte.filter((r) => r.stato === 'attiva' && String(r.azienda || '').trim().toLowerCase().slice(0, AZIENDA_MAX) === az);
      if (!registrazioniAzienda.length) return { ok: false, motivo: 'azienda_non_abilitata' };
      const partner = partnerRiferimento(registrazioniAzienda);
      const grant = agenti.get(partner.partnerId, utente);
      if (!grant || !grant.abilitato) return { ok: false, motivo: 'non_abilitato' };
      const mailAzienda = String(partner.email || '').trim().toLowerCase();
      const { pianoNome, piano } = pianoDi(mailAzienda, registrazioniAzienda);
      const quota = quotaDi(mailAzienda, tutte, registrazioniAzienda, piano);
      if (quota && quota.usate >= quota.limite) {
        return { ok: false, motivo: 'quota', piano: pianoNome, azienda: partner.azienda, mailAzienda, quota };
      }
      return { ok: true, partner, grant, mailAzienda, azienda: partner.azienda, piano: pianoNome, quota };
    },
    /* Firma aperta da chat -> una envelope sintetica col partnerId sintetico
     * dell'azienda: consuma la stessa quota di dashboard e chiavi API. */
    registraUso(esito) {
      const mailAzienda = String((esito && esito.mailAzienda) || '').trim().toLowerCase();
      if (!mailAzienda) return null;
      const registro = envelopes.create({
        name: (esito && esito.nome) || 'firma-da-chat',
        docSha256: (esito && esito.docSha256) || '',
        callbackUrl: '',
        idempotencyKey: '',
        days: esito && Number.isFinite(esito.giorni) ? esito.giorni : 5,
        signers: Array.isArray(esito && esito.signers) ? esito.signers : []
      }, { partnerId: partnerIdDi(mailAzienda) });
      return registro.ok ? registro : null;
    }
  };
}

module.exports = {
  API_KEY_PREFIX,
  WEBHOOK_RETRY_RITARDI,
  WEBHOOK_NON_RITENTABILI,
  CALLBACK_MAX,
  ENVELOPES_MAX_PER_PARTNER,
  IDEMPOTENCY_MAX,
  SIGNERS_MAX,
  WEBHOOK_SECRET_PREFIX,
  WEBHOOK_TOLERANCE_MS,
  createEnvelopeStore,
  createAziendaVerifica,
  createMappaPartiStore,
  createPartnerAuth,
  createWebhookQueue,
  dispatchWebhook,
  parsePartnersEnv,
  sha256hex,
  AZIENDA_MAX,
  RICHIERE_MAX_PER_EMAIL,
  RICHIERE_MAX_PER_IP,
  RICHIERE_WINDOW_MS,
  createRegistrazioniStore,
  createAgentiStore,
  createGateFirmaChat,
  generaChiavi,
  slugifyPartnerId,
  ipPrivato,
  ipPubblici,
  validateEnvelopeInput,
  PIANI,
  validateRegistrazioneInput,
  CHIAVI_MAX_GRATUITA,
  ORDINE_PIANI,
  pianoMigliore,
  conteggioFirmeAzienda,
  verifyWebhook,
  verificaFirmaStripe,
  STRIPE_TOLLERANZA_MS,
  createStripeBilling,
  webhookPayload,
  webhookSignature
};
