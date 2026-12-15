/* Mirror di durabilita' su Supabase Storage per i dati di V6 Sign.
 *
 * Il filesystem di Render e' effimero: senza disco persistente ogni deploy o
 * riavvio azzera V6_DATA_DIR (registrazioni, inviti, envelope, documenti
 * firmati, audit). Questo modulo mantiene una copia di ogni file dello store
 * su un bucket Supabase Storage:
 *  - all'avvio (idrata): i file mancanti in locale vengono scaricati dal
 *    bucket, cosi' il server riparte con tutti i dati;
 *  - a ogni scrittura (specchia): il file scritto su disco viene caricato
 *    anche sul bucket (fire-and-forget, non blocca mai l'operazione utente);
 *  - a ogni rimozione (rimuovi): il file viene cancellato dal bucket.
 * I file sensibili arrivano qui GIA' cifrati (AES-256-GCM in store-persist):
 * sul bucket non finisce mai nulla in chiaro. Attivo solo con le env
 * V6_MIRROR_URL (project URL Supabase) e V6_MIRROR_KEY (service key);
 * V6_MIRROR_BUCKET sceglie il bucket (default 'v6-sign-data'). Senza env il
 * server si comporta esattamente come prima. Nessuna dipendenza: le API REST
 * dello Storage si usano con la fetch globale di Node >= 18. */
'use strict';

const fs = require('fs');
const path = require('path');

function senzaVirgolette(s) {
  return String(s || '').trim().replace(/^["']+/, '').replace(/["']+$/, '');
}

/* Letta a ogni chiamata: in test si possono impostare/togliere le env.
 * Le virgolette incollate per errore nell'env (vedi V6_DATA_ENC_KEY su
 * Render) rendono la URL non parsiabile e la chiave non valida: qui le
 * togliamo ai bordi, il valore reale non e' mai racchiuso da virgolette. */
function config() {
  const url = senzaVirgolette(process.env.V6_MIRROR_URL).replace(/\/+$/, '');
  const key = senzaVirgolette(process.env.V6_MIRROR_KEY);
  const bucket = senzaVirgolette(process.env.V6_MIRROR_BUCKET) || 'v6-sign-data';
  if (!url || !key) return null;
  return { url, key, bucket, base: url + '/storage/v1/object/' + bucket + '/' };
}

function sanifica(nome) {
  return String(nome || '').replace(/[^a-zA-Z0-9._-]/g, '_');
}

function hostDaUrl(u) {
  try { return new URL(u).host; } catch (_) { return '(URL non valida)'; }
}

function segnale(ms) {
  try { return AbortSignal.timeout(ms || 20000); } catch (_) { return undefined; }
}

/* Un solo caricamento alla volta per file: se il file viene riscritto mentre
 * un upload e' in volo, l'ultima versione resta in coda e viene caricata
 * subito dopo (l'upload raggiunge sempre lo stato piu' recente). */
const attivi = new Map();
const inCoda = new Map();
const ultimoAvviso = new Map();

let primoUploadLoggato = false;

async function carica(cfg, nome) {
  for (;;) {
    const buf = inCoda.get(nome);
    if (!buf) { attivi.delete(nome); ultimoAvviso.delete(nome); return; }
    inCoda.delete(nome);
    try {
      const r = await fetch(cfg.base + nome, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + cfg.key, 'x-upsert': 'true', 'Content-Type': 'application/octet-stream' },
        body: buf,
        signal: segnale()
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (!primoUploadLoggato) {
        primoUploadLoggato = true;
        console.log('Mirror Supabase: primo upload riuscito (' + nome + ') sul bucket "' + cfg.bucket + '" di ' + hostDaUrl(cfg.url));
      }
    } catch (err) {
      /* Mirror best-effort: il disco resta la fonte di verita', ma un
       * fallimento silenzioso non e' accettabile in produzione: si avvisa
       * in log (throttled a una riga per file ogni 60s). */
      const ora = Date.now();
      if (ora - (ultimoAvviso.get(nome) || 0) > 60000) {
        ultimoAvviso.set(nome, ora);
        console.error('Mirror Supabase: upload fallito (' + nome + '):', err && err.message ? err.message : err);
      }
    }
  }
}

function specchia(nome, buf) {
  const cfg = config();
  if (!cfg || !buf) return;
  const n = sanifica(nome);
  inCoda.set(n, Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
  if (attivi.has(n)) return;
  const p = carica(cfg, n);
  attivi.set(n, p);
}

function rimuovi(nome) {
  const cfg = config();
  if (!cfg) return;
  const n = sanifica(nome);
  const p = fetch(cfg.base + n, { method: 'DELETE', headers: { 'Authorization': 'Bearer ' + cfg.key }, signal: segnale() })
    .catch(() => {});
  /* Dopo un upload in volo la cancellazione parte solo a upload finito, e
   * la voce lascia il registro appena finito: altrimenti resterebbe per
   * sempre in attivi e l'attesa dei test non terminerebbe mai. */
  const precedente = attivi.get(n) || Promise.resolve();
  const combinata = precedente
    .then(() => p)
    .then(() => { if (!inCoda.has(n)) attivi.delete(n); });
  attivi.set(n, combinata);
}

/* All'avvio: elenca il bucket e scarica in locale i file mancanti. I file
 * gia' presenti non vengono toccati (il disco ha sempre l'ultima scrittura). */
async function idrata(dir) {
  const cfg = config();
  const esito = { attivo: !!cfg, elencati: 0, scaricati: 0, presenti: 0, errori: 0, motivi: [] };
  if (!cfg) return esito;
  esito.bucket = cfg.bucket;
  esito.host = hostDaUrl(cfg.url);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const risp = await fetch(cfg.url + '/storage/v1/object/list/' + cfg.bucket, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + cfg.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix: '', limit: 1000, offset: 0 }),
      signal: segnale()
    });
    if (!risp.ok) { esito.errori++; esito.motivi.push('lista HTTP ' + risp.status); return esito; }
    const oggetti = await risp.json();
    for (const o of (Array.isArray(oggetti) ? oggetti : [])) {
      const nome = o && typeof o.name === 'string' ? o.name : '';
      if (!nome || !/^[a-zA-Z0-9._-]+$/.test(nome)) continue;
      esito.elencati++;
      const dest = path.join(dir, nome);
      if (fs.existsSync(dest)) { esito.presenti++; continue; }
      try {
        const f = await fetch(cfg.base + nome, { headers: { 'Authorization': 'Bearer ' + cfg.key }, signal: segnale(30000) });
        if (!f.ok) { esito.errori++; esito.motivi.push(nome + ': HTTP ' + f.status); continue; }
        const buf = Buffer.from(await f.arrayBuffer());
        const tmp = dest + '.tmp-mirror';
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, dest);
        esito.scaricati++;
      } catch (err) { esito.errori++; esito.motivi.push(nome + ': ' + (err && err.message ? err.message : err)); }
    }
  } catch (err) { esito.errori++; esito.motivi.push(err && err.message ? err.message : err); }
  return esito;
}

/* Solo per i test: attende che gli upload e le cancellazioni in volo finiscano. */
async function attesa() {
  for (;;) {
    if (!attivi.size && !inCoda.size) return;
    await Promise.allSettled([...attivi.values()]);
    await new Promise((r) => setTimeout(r, 10));
  }
}

module.exports = { attivo: () => config() !== null, specchia, rimuovi, idrata, attesa };
