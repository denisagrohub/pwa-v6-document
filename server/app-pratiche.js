/* V6 pratiche (fase 3): legame tra le versioni dei documenti e le pratiche
 * della PWA Gestione, piu' le richieste di modifica della controparte.
 * Il client V6 (Gestione, con il token di accesso) registra il binding
 * pdfSha256 -> { praticaId, docId, versioneN } quando crea l'invito; il
 * firmatario (con il token del suo invito) puo' leggere la pratica della sua
 * versione e scrivere le richieste di modifica, che V6 vede nella schermata
 * di negoziazione. Memoria volatile con TTL come gli altri store (inviti,
 * eventi, identita'): su Render free un riavvio la svuota e il client ricade
 * fail-open (certificato senza riga di pratica, negoziazione solo locale). */
'use strict';

const crypto = require('crypto');

const PRATICA_TTL_DAYS_DEFAULT = 60;
const COMMENTS_MAX_PER_DOC = 200;
const TEXT_MAX = 1000;
const ID_MAX = 120;
const NOME_MAX = 200;
const SHA_RE = /^[0-9a-fA-F]{64}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RICHIESTE = ['modifica', 'aggiunta', 'sistemazione', 'annotazione'];
/* Ciclo di vita autorevole della versione sul server (specchio di STATI_DOC
 * della PWA Gestione): il firmatario firma solo con 'in_firma' o 'firmato'. */
const STATI = ['bozza', 'in_negoziazione', 'approvato', 'in_firma', 'firmato'];

function praticaTtlDays(env) {
  const n = parseInt(env && env.PRATICHE_TTL_DAYS, 10);
  return Number.isFinite(n) && n >= 1 && n <= 365 ? n : PRATICA_TTL_DAYS_DEFAULT;
}

/* Validazione del binding mandato dal client V6: solo campi noti e
 * dimensionati; l'email del firmatario e' informativa (la fonte resta il
 * token invito). Ritorna { ok, ...campi } oppure { ok: false, error }. */
function validateBindInput(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Payload non valido' };
  const docSha256 = typeof raw.pdfSha256 === 'string' && SHA_RE.test(raw.pdfSha256)
    ? raw.pdfSha256.toLowerCase() : '';
  if (!docSha256) return { ok: false, error: 'pdfSha256 mancante o non valido' };
  const praticaId = typeof raw.praticaId === 'string' && raw.praticaId.trim()
    ? raw.praticaId.trim().slice(0, ID_MAX) : '';
  if (!praticaId) return { ok: false, error: 'praticaId mancante' };
  const docId = typeof raw.docId === 'string' && raw.docId.trim()
    ? raw.docId.trim().slice(0, ID_MAX) : '';
  if (!docId) return { ok: false, error: 'docId mancante' };
  const versioneN = Number.isInteger(raw.versioneN) && raw.versioneN >= 1 && raw.versioneN <= 999
    ? raw.versioneN : 0;
  if (!versioneN) return { ok: false, error: 'versioneN mancante o non valida' };
  const nome = typeof raw.nome === 'string' && raw.nome.trim()
    ? raw.nome.trim().slice(0, NOME_MAX) : '';
  let email = '';
  if (typeof raw.email === 'string' && raw.email.trim()) {
    if (!EMAIL_RE.test(raw.email.trim())) return { ok: false, error: 'email non valida' };
    email = raw.email.trim().toLowerCase();
  }
  /* Stato opzionale del ciclo di vita: il client V6 lo conosce al momento
   * del bind (negoziazione attiva -> in_negoziazione, altrimenti in_firma). */
  let stato = 'in_firma';
  if (raw.stato !== undefined && raw.stato !== null && raw.stato !== '') {
    if (!STATI.includes(raw.stato)) return { ok: false, error: 'stato non valido' };
    stato = raw.stato;
  }
  return { ok: true, docSha256, praticaId, docId, versioneN, nome, email, stato };
}

/* Validazione della richiesta di modifica della controparte (o di V6): testo
 * dimensionato, richiesta tra i tipi noti; autore ed email NON arrivano mai
 * dal client (autore dal tipo di token, email dal token invito). */
function sanitizeCommentInput(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const testo = typeof raw.testo === 'string' && raw.testo.trim()
    ? raw.testo.trim().slice(0, TEXT_MAX) : '';
  if (!testo) return null;
  const richiesta = RICHIESTE.includes(raw.richiesta) ? raw.richiesta : 'annotazione';
  return { testo, richiesta };
}

/* Store delle pratiche: docSha256 -> { praticaId, docId, versioneN, nome,
 * email, boundAt, exp, comments[] }. Un nuovo binding sulla stessa versione
 * aggiorna i campi e conserva i commenti gia' scritti. */
function createPraticaStore(clock) {
  const byDoc = new Map();
  const now = typeof clock === 'function' ? clock : Date.now;
  function sweep() {
    const t = now();
    for (const [sha, rec] of byDoc) if (t > rec.exp) byDoc.delete(sha);
  }
  function commentId(t) {
    return 'pc-' + t.toString(36) + crypto.randomBytes(6).toString('hex');
  }
  return {
    bind(v, exp) {
      sweep();
      const rec = byDoc.get(v.docSha256) || { comments: [] };
      rec.praticaId = v.praticaId;
      rec.docId = v.docId;
      rec.versioneN = v.versioneN;
      rec.nome = v.nome;
      rec.email = v.email;
      if (!rec.stato || v.stato) rec.stato = v.stato || rec.stato || 'in_firma';
      rec.boundAt = now();
      rec.exp = Number(exp) || 0;
      rec.comments = Array.isArray(rec.comments) ? rec.comments : [];
      byDoc.set(v.docSha256, rec);
      return { praticaId: rec.praticaId, docId: rec.docId, versioneN: rec.versioneN, nome: rec.nome, email: rec.email, stato: rec.stato, boundAt: rec.boundAt, exp: rec.exp };
    },
    resolve(docSha256) {
      sweep();
      const rec = byDoc.get(docSha256);
      if (!rec) return null;
      return { praticaId: rec.praticaId, docId: rec.docId, versioneN: rec.versioneN, nome: rec.nome, email: rec.email, stato: rec.stato, boundAt: rec.boundAt, exp: rec.exp };
    },
    /* Cambio di stato autorevole (solo token admin via POST /app/pratica/stato,
     * piu' il mirror automatico quando la controparte chiede una modifica). */
    setStato(docSha256, stato, exp) {
      sweep();
      const rec = byDoc.get(docSha256);
      if (!rec) return null;
      if (!STATI.includes(stato)) return null;
      rec.stato = stato;
      rec.statoAt = now();
      if (Number(exp) > rec.exp) rec.exp = Number(exp);
      byDoc.set(docSha256, rec);
      return { stato: rec.stato, statoAt: rec.statoAt };
    },
    addComment(docSha256, { autore, testo, richiesta, email }, exp) {
      sweep();
      const rec = byDoc.get(docSha256);
      if (!rec) return null;
      if (rec.comments.length >= COMMENTS_MAX_PER_DOC) return null;
      const cm = {
        id: commentId(now()),
        n: rec.comments.length + 1,
        autore: autore === 'v6' ? 'v6' : 'controparte',
        testo,
        richiesta,
        email: email || '',
        versione: rec.versioneN,
        at: new Date(now()).toISOString()
      };
      rec.comments.push(cm);
      if (Number(exp) > rec.exp) rec.exp = Number(exp);
      byDoc.set(docSha256, rec);
      return Object.assign({}, cm);
    },
    listComments(docSha256) {
      sweep();
      const rec = byDoc.get(docSha256);
      return rec ? rec.comments.map((c) => Object.assign({}, c)) : [];
    },
    sizes() {
      sweep();
      let comments = 0;
      for (const rec of byDoc.values()) comments += rec.comments.length;
      return { docs: byDoc.size, comments };
    }
  };
}

module.exports = {
  COMMENTS_MAX_PER_DOC,
  PRATICA_TTL_DAYS_DEFAULT,
  RICHIESTE,
  STATI,
  createPraticaStore,
  praticaTtlDays,
  sanitizeCommentInput,
  validateBindInput
};
