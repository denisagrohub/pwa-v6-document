/* Audit log amministrativo di V6 Sign con hash-chain.
 *
 * Ogni voce incatena l'hash della precedente: hash = sha256(prevHash + n +
 * ts + attore + azione + JSON(dettaglio)). La genesi usa una stringa fissa
 * versione. Modificare o rimuovere una voce rompe la catena: `verifica()`
 * individua la prima voce manomessa. Il file (JSON) e' riscritto in modo
 * atomico a ogni append; il file di audit NON e' cifrato perche' deve restare
 * ispezionabile (contiene solo attore, azione e metadati, mai segreti).
 * Append-only per disciplina: il server non espone alcuna via di cancellazione. */
const crypto = require('crypto');

const GENESI = 'v6-sign-audit-v1';
const MAX_VOCI = 5000;

function hashVoce(prevHash, n, ts, attore, azione, dettaglio) {
  return crypto.createHash('sha256')
    .update(String(prevHash) + '|' + String(n) + '|' + String(ts) + '|' + String(attore) + '|' + String(azione) + '|' + JSON.stringify(dettaglio || null))
    .digest('hex');
}

function createAudit(opts) {
  const o = opts || {};
  const clock = typeof o.clock === 'function' ? o.clock : Date.now;
  const max = Number(o.max) > 0 ? Number(o.max) : MAX_VOCI;
  let voci = Array.isArray(o.load) ? o.load.filter((v) => v && typeof v.hash === 'string') : [];
  let saveFn = typeof o.save === 'function' ? o.save : null;

  function salva() {
    if (!saveFn) return;
    try { saveFn(voci); } catch (_) { /* best-effort, mai bloccare l'operazione utente */ }
  }

  function append(attore, azione, dettaglio) {
    const a = String(attore || '?').slice(0, 120);
    const az = String(azione || '?').slice(0, 60);
    const prev = voci.length ? voci[voci.length - 1].hash : GENESI;
    const n = voci.length + 1;
    const ts = clock();
    const voce = {
      n,
      ts,
      attore: a,
      azione: az,
      dettaglio: dettaglio && typeof dettaglio === 'object' ? JSON.parse(JSON.stringify(dettaglio)) : (dettaglio != null ? String(dettaglio).slice(0, 200) : null),
      prevHash: prev,
      hash: hashVoce(prev, n, ts, a, az, dettaglio)
    };
    voci.push(voce);
    if (voci.length > max) voci = voci.slice(voci.length - max);
    salva();
    return voce;
  }

  function verifica() {
    /* La prima voce conservata è l'ancora (le precedenti possono essere state
     * tagliate dal tetto): se ne verifica l'hash interno, non l'aggancio.
     * Da lì in poi ogni voce deve incatenare esattamente la precedente. */
    let prev = null;
    for (let i = 0; i < voci.length; i++) {
      const v = voci[i];
      const atteso = hashVoce(v.prevHash, v.n, v.ts, v.attore, v.azione, v.dettaglio);
      if (v.hash !== atteso) {
        return { ok: false, rottaA: v.n, totale: voci.length };
      }
      if (i === 0) {
        if (v.n === 1 && v.prevHash !== GENESI) {
          return { ok: false, rottaA: v.n, totale: voci.length };
        }
      } else if (v.prevHash !== prev) {
        return { ok: false, rottaA: v.n, totale: voci.length };
      }
      prev = v.hash;
    }
    return { ok: true, rottaA: null, totale: voci.length };
  }

  return {
    append,
    verifica,
    voci(n) {
      const k = Number(n) > 0 ? Number(n) : 50;
      return voci.slice(-k);
    },
    totale() {
      return voci.length;
    }
  };
}

module.exports = { createAudit, hashVoce, GENESI, MAX_VOCI };
