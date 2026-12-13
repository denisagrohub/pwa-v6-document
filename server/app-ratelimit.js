/* Rate limit a finestra scorrevole, per chiave (tipicamente l'IP del cliente).
 *
 * Enterprise minimo: niente dipendenze, contatori in RAM con pruning pigro.
 * Serve a proteggere gli endpoint pubblici dal probing (token corsista,
 * tentativi sulla chiave del gestore). La registrazione ha gia' i suoi
 * tetti dedicati (per email e per IP) dentro il partner store.
 */
'use strict';

function createRateLimit(opts) {
  const o = opts || {};
  const max = Number(o.max) || 0;
  const finestraMs = Number(o.finestraMs) || 60000;
  const now = typeof o.clock === 'function' ? o.clock : Date.now;
  const tacche = new Map();

  function verifica(chiave) {
    if (max <= 0) return { ok: true, riprovaTraMs: 0 };
    const k = String(chiave || '?');
    const t = now();
    const rec = tacche.get(k);
    if (!rec || t >= rec.resetAt) {
      tacche.set(k, { count: 1, resetAt: t + finestraMs });
      return { ok: true, riprovaTraMs: 0 };
    }
    rec.count += 1;
    if (rec.count <= max) return { ok: true, riprovaTraMs: 0 };
    return { ok: false, riprovaTraMs: rec.resetAt - t };
  }

  /* Pruning pigro: periodicamente buttiamo le finestre scadute. */
  function prune() {
    const t = now();
    for (const [k, rec] of tacche.entries()) {
      if (t >= rec.resetAt) tacche.delete(k);
    }
  }

  function reset() {
    tacche.clear();
  }

  return { verifica, prune, reset };
}

module.exports = { createRateLimit };
