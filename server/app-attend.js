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

const API_KEY_PREFIX = 'v6at_';
const TOKEN_CORSISTA_PREFIX = 'v6atc_';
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
const WEBHOOK_EVENTI = ['sessione.creata', 'checkpoint.mancato', 'sessione.chiusa'];

function now() { return Date.now(); }
function sha256hex(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function randomHex(bytes) { return crypto.randomBytes(bytes).toString('hex'); }

function idSessione() { return 'at' + randomHex(10); }
function tokenCorsista() { return TOKEN_CORSISTA_PREFIX + randomHex(24); }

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
  const webhookUrl = String(v.webhookUrl || '').trim();
  if (webhookUrl && webhookUrl.length > 500) {
    return { ok: false, stato: 400, codice: 'webhook_non_valido', error: 'webhookUrl troppo lungo (max 500)' };
  }
  return {
    ok: true,
    valore: { corso, inizioAt, fineAt, corsisti, checkpointCount, tolleranzaMin, sogliaPercentuale, webhookUrl }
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
      tokensHash: s.tokensHash || [], firmeUltimo: s.firmeUltimo || [], allarmiN: s.allarmiN || []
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
        allarmiN: Array.isArray(r.allarmiN) ? r.allarmiN : []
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

  function pushVoce(s, tipo, dettaglio, ts) {
    const t = Number.isFinite(ts) ? ts : nowFn();
    const prev = s.catena.length ? s.catena[s.catena.length - 1].hash : s.id;
    const n = s.catena.length;
    const voce = { n, ts: t, tipo, dettaglio, hash: hashVoce(prev, n, t, tipo, dettaglio) };
    s.catena.push(voce);
    return voce;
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
    store.persist();
  }

  function vistaCorsista(s, c) {
    const evidenzeC = s.evidenze.filter((e) => e.corsistaId === c.id);
    const esito = s.esiti.find((e) => e.corsistaId === c.id) || null;
    return {
      id: c.id,
      nome: c.nome,
      email: c.email || null,
      evidenze: evidenzeC.map((e) => ({ n: e.n, ts: e.ts, esito: e.esito, fotoSha256: e.fotoSha256 })),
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
      corsisti: v.valore.corsisti,
      checkpointCount: v.valore.checkpointCount,
      tolleranzaMin: v.valore.tolleranzaMin,
      sogliaPercentuale: v.valore.sogliaPercentuale,
      webhookUrl: v.valore.webhookUrl,
      status: 'programmata',
      createdAt: nowFn(),
      segreto: randomHex(32),
      checkpoints: [],
      catena: [],
      evidenze: [],
      esiti: [],
      chiusaAt: null
    };
    pushVoce(s, 'genesi', JSON.stringify({ corso: s.corso, inizioAt: s.inizioAt, fineAt: s.fineAt, corsisti: s.corsisti.length }));
    /* I token raw dei corsista tornano UNA volta sola: al server serve per
     * costruire i link PWA, al motore resta solo l'hash. */
    const tokens = s.corsisti.map((c) => ({ id: c.id, nome: c.nome, token: tokenCorsista() }));
    s.tokensHash = tokens.map((t) => ({ corsistaId: t.id, tokenHash: sha256hex(t.token) }));
    store.aggiungi(s);
    return { ok: true, sessione: vista(s), tokens, webhook: WEBHOOK_EVENTI[0] };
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
    return {
      ok: true,
      sessione: {
        id: v.id, corso: v.corso, status: v.status, inizioAt: v.inizioAt, fineAt: v.fineAt,
        tolleranzaMin: v.tolleranzaMin, sogliaPercentuale: v.sogliaPercentuale,
        checkpoints: v.checkpoints
      },
      io: vistaCorsista(s, c),
      prossimo: prossimo ? { n: prossimo.n, ts: prossimo.ts, scadenzaTs: prossimo.ts + s.tolleranzaMin * 60000 * RITARDO_MOLTIPLICATORE, apertoDa: prossimo.ts - s.tolleranzaMin * 60000 } : null,
      serverTs: ora
    };
  }

  function esitoEvidenza(s, cp, tsArrivo) {
    const tolleranza = s.tolleranzaMin * 60000;
    if (tsArrivo <= cp.ts + tolleranza) return 'presente';
    if (tsArrivo <= cp.ts + tolleranza * RITARDO_MOLTIPLICATORE) return 'in_ritardo';
    return null;
  }

  function registraEvidenza(tokenRaw, checkpointN, fotoBase64, tsArrivo) {
    const a = autenticaToken(tokenRaw);
    if (!a.ok) return a;
    const s = a.sessione;
    const t = Number.isFinite(tsArrivo) ? tsArrivo : nowFn();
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
    if (!esito) {
      return { ok: false, stato: 410, codice: 'finestra_chiusa', error: 'Finestra del checkpoint scaduta' };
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
    const dettaglio = JSON.stringify({ corsistaId: a.corsistaId, n: cp.n, esito, fotoSha256 });
    const voce = pushVoce(s, 'evidenza', dettaglio, t);
    s.evidenze.push({ corsistaId: a.corsistaId, n: cp.n, ts: t, esito, fotoSha256, catenaN: voce.n, catenaTs: voce.ts });
    store.persist();
    const prossimo = s.checkpoints.find((c) => c.n > cp.n && !s.evidenze.some((e) => e.corsistaId === a.corsistaId && e.n === c.n)) || null;
    return {
      ok: true,
      esito: { n: cp.n, ts: t, esito, fotoSha256 },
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
    const daChiudere = [];
    for (const s of store.tutte()) {
      if (s.status === 'programmata' && t >= s.inizioAt && t < s.fineAt) {
        s.status = 'attiva';
        programmaCheckpoints(s, t);
        attivazioni.push({ id: s.id, partnerId: s.partnerId, checkpoints: s.checkpoints.length });
      }
      if (s.status === 'attiva') {
        s.allarmiN = s.allarmiN || [];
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
      }
      if ((s.status === 'attiva' || s.status === 'programmata') && t >= s.fineAt + s.tolleranzaMin * 60000 * RITARDO_MOLTIPLICATORE) {
        daChiudere.push({ id: s.id, partnerId: s.partnerId, webhookUrl: s.webhookUrl });
      }
    }
    if (attivazioni.length || allarmi.length) store.persist();
    return { attivazioni, allarmi, daChiudere };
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

  function salvaFirmeUltimo(partnerId, id, firme) {
    const s = store.get(id);
    if (s && s.partnerId === String(partnerId || '')) {
      s.firmeUltimo = Array.isArray(firme) ? firme : [];
      store.persist();
    }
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
    chiudi,
    salvaFirmeUltimo,
    verificaEsito,
    verificaCatena(partnerId, id) {
      const s = store.get(id);
      if (!s || s.partnerId !== String(partnerId || '')) return { ok: false, stato: 404, codice: 'sessione_non_trovata', error: 'Sessione non trovata' };
      return { ok: true, verifica: verificaCatena(s) };
    },
    generaAttestatoPdf,
    WEBHOOK_EVENTI,
    COSTANTI: {
      API_KEY_PREFIX, TOKEN_CORSISTA_PREFIX, WEBHOOK_SECRET_PREFIX,
      SESSIONI_MAX_PER_PIATTAFORMA, CORSISTI_MAX, CHECKPOINT_MAX, FOTO_MAX_BYTES
    }
  };
}

module.exports = {
  API_KEY_PREFIX,
  TOKEN_CORSISTA_PREFIX,
  WEBHOOK_SECRET_PREFIX,
  WEBHOOK_EVENTI,
  FOTO_MAX_BYTES,
  hashVoce,
  firmaEsito,
  verificaFirmaEsito,
  validateSessioneInput,
  createSessioniStore,
  createAttendEngine
};
