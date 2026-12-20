/* Snapshot giornaliero di tutti i dati di V6 Sign sul mirror Supabase.
 *
 * Il mirror copia ogni file a ogni scrittura (durabilita'), ma non protegge
 * da una corruzione logica propagata: lo snapshot e' un'unica immagine
 * compressa (gzip) di tutta la directory dati con un manifest di hash
 * SHA-256, caricata una volta al giorno con retention (default 30 giorni).
 * A differenza del mirror, lo snapshot non viene idratato all'avvio: serve
 * SOLO al ripristino manuale (vedi tests/ripristino.js e docs/PERSISTENZA.md).
 * Attivo solo con il mirror configurato; V6_SNAPSHOT_OFF='1' lo spegne,
 * V6_SNAPSHOT_MAX cambia la retention. */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const persist = require('./store-persist.js');
const mirror = require('./store-mirror.js');
const driveBackup = require('./app-drive-backup.js');

const PREFISSO = mirror.PREFISSO_SNAPSHOT;
const MARCATORE = 'v6-snap-ultimo.json';
const GIORNO_MS = 24 * 60 * 60 * 1000;

function maxSnapshot() {
  const n = parseInt(process.env.V6_SNAPSHOT_MAX, 10);
  return n > 0 ? n : 30;
}

function spento() {
  return process.env.V6_SNAPSHOT_OFF === '1';
}

function marca() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + '-' + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds());
}

/* Immagine completa della directory dati: ogni file con hash e contenuto in
 * base64 dentro un solo gzip. I file temporanei (.tmp-*) restano fuori. */
async function creaSnapshot() {
  if (spento()) return { ok: false, motivo: 'snapshot spento (V6_SNAPSHOT_OFF)' };
  if (!mirror.attivo()) return { ok: false, motivo: 'mirror non configurato' };
  let nomi = [];
  try {
    nomi = fs.readdirSync(persist.dataDir()).filter((f) => !f.startsWith('.') && !f.includes('.tmp-'));
  } catch (err) {
    return { ok: false, motivo: 'lettura directory dati: ' + (err && err.message ? err.message : err) };
  }
  const file = [];
  for (const nome of nomi) {
    let buf = null;
    try { buf = fs.readFileSync(path.join(persist.dataDir(), nome)); } catch (_) { continue; }
    if (!buf || !buf.length) continue;
    file.push({
      nome,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      byte: buf.length,
      dati: buf.toString('base64')
    });
  }
  const manifest = { creatoIl: Date.now(), servizio: 'v6-sign', file };
  const buf = zlib.gzipSync(Buffer.from(JSON.stringify(manifest)), { level: 6 });
  const nome = PREFISSO + 'v6-sign-' + marca() + '.json.gz';
  const up = await mirror.caricaAspetta(nome, buf);
  if (!up.ok) return { ok: false, motivo: 'upload: ' + (up.motivo || '?') };
  if (driveBackup.attivo()) {
    const driveUp = await driveBackup.salvaSnapshot({ nome, bytes: buf });
    if (!driveUp.ok) return { ok: false, motivo: 'backup Drive: ' + (driveUp.motivo || '?'), nome, byte: buf.length, file: file.length };
  }
  const sweep = await sweepSnapshot();
  return { ok: true, nome, byte: buf.length, file: file.length, rimossi: sweep.cancellati || 0 };
}

/* Retention: sul bucket restano gli ultimi V6_SNAPSHOT_MAX snapshot. */
async function sweepSnapshot() {
  const cfgUrl = String(process.env.V6_MIRROR_URL || '').trim();
  const cfgKey = String(process.env.V6_MIRROR_KEY || '').trim();
  if (!cfgUrl || !cfgKey) return { saltato: true };
  try {
    const base = cfgUrl.replace(/\/+$/, '') + '/storage/v1/object/';
    const bucket = String(process.env.V6_MIRROR_BUCKET || '').trim() || 'v6-sign-data';
    const senzaVirgolette = (s) => s.replace(/^["']+/, '').replace(/["']+$/, '');
    const auth = { 'Authorization': 'Bearer ' + senzaVirgolette(cfgKey), 'Content-Type': 'application/json' };
    const risp = await fetch(base + 'list/' + bucket, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ prefix: PREFISSO, limit: 1000, offset: 0 }),
      signal: AbortSignal.timeout(20000)
    });
    if (!risp.ok) return { saltato: true, motivo: 'HTTP ' + risp.status };
    const oggetti = await risp.json();
    const nomi = (Array.isArray(oggetti) ? oggetti : [])
      .map((o) => (o && typeof o.name === 'string' ? o.name : ''))
      .filter((n) => n.startsWith(PREFISSO))
      .sort()
      .reverse();
    let cancellati = 0;
    for (const n of nomi.slice(maxSnapshot())) {
      await fetch(base + bucket + '/' + n, {
        method: 'DELETE',
        headers: { 'Authorization': auth.Authorization },
        signal: AbortSignal.timeout(20000)
      }).catch(() => {});
      cancellati++;
    }
    return { cancellati };
  } catch (err) {
    return { saltato: true, motivo: err && err.message ? err.message : err };
  }
}

/* Un snapshot al giorno: a boot e a ogni ora controlla il marcatore locale
 * (persistito, quindi sopravvive ai redeploy grazie al mirror stesso). */
async function snapshotSeNecessario() {
  if (spento()) return { ok: false, motivo: 'spento' };
  if (!mirror.attivo()) return { ok: false, motivo: 'mirror non configurato' };
  const ultimo = persist.leggiJson(MARCATORE);
  if (ultimo && ultimo.quando && Date.now() - ultimo.quando < GIORNO_MS) {
    return { ok: false, motivo: 'ultimo snapshot meno di 24h fa', quando: ultimo.quando };
  }
  const esito = await creaSnapshot();
  if (esito.ok) {
    persist.salvaJsonAtomico(MARCATORE, { quando: Date.now(), nome: esito.nome });
  }
  return esito;
}

module.exports = { creaSnapshot, sweepSnapshot, snapshotSeNecessario, MARCATORE };
