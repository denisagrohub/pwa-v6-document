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
const cryptoData = require('./app-crypto.js');

function senzaVirgolette(s) {
  return String(s || '').trim().replace(/^["']+/, '').replace(/["']+$/, '');
}

/* Versioni (storico anti-corruzione) e snapshot: nomi piatti sul bucket,
 * niente cartelle, per restare compatibili con la lista e con i test. Le
 * versioni di uno store si chiamano v6ver-<nome>.<epoch>, gli snapshot
 * v6snap-...: l'idratazione li salta sempre (solo gli store sono dati). */
const PREFISSO_VERSIONI = 'v6ver-';
const PREFISSO_SNAPSHOT = 'v6snap-';

function versioniAttive() { return process.env.V6_MIRROR_VERSIONI !== '0'; }
function maxVersioni() {
  const n = parseInt(process.env.V6_MIRROR_VERSIONI_MAX, 10);
  return n > 0 ? n : 10;
}
function maxVersioniMs() {
  const n = parseInt(process.env.V6_MIRROR_SWEEP_MS, 10);
  return n > 0 ? n : 60000;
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

/* Statistiche per /api/health: un mirror muto deve vedersi in minuti. */
const statistiche = new Map();
const fallimenti = new Map();
function nota(nome, ok, ora) {
  let s = statistiche.get(nome);
  if (!s) { s = { ok: 0, err: 0, ultimoOk: 0, ultimoErr: 0 }; statistiche.set(nome, s); }
  if (ok) { s.ok++; s.ultimoOk = ora; } else { s.err++; s.ultimoErr = ora; }
}

function riepilogo() {
  const cfg = config();
  const ora = Date.now();
  const tutti = [...statistiche.values()];
  return {
    attivo: !!cfg,
    bucket: cfg ? cfg.bucket : null,
    host: cfg ? cfg.host : null,
    fileTracciati: statistiche.size,
    uploadOk: tutti.reduce((s, x) => s + x.ok, 0),
    uploadErr: tutti.reduce((s, x) => s + x.err, 0),
    erroriUltimaOra: tutti.reduce((s, x) => s + (x.ultimoErr > ora - 3600000 ? 1 : 0), 0),
    ultimoUploadOk: tutti.reduce((m, x) => Math.max(m, x.ultimoOk), 0),
    inVolo: attivi.size + inCoda.size,
    fallimenti: fallimenti.size,
    versioni: versioniAttive()
  };
}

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
      nota(nome, true, Date.now());
      fallimenti.delete(nome);
      if (!primoUploadLoggato) {
        primoUploadLoggato = true;
        console.log('Mirror Supabase: primo upload riuscito (' + nome + ') sul bucket "' + cfg.bucket + '" di ' + hostDaUrl(cfg.url));
      }
    } catch (err) {
      fallimenti.set(nome, { buf: inCoda.get(nome) || buf, errore: err && err.message ? err.message : String(err) });
      /* Mirror best-effort: il disco resta la fonte di verita', ma un
       * fallimento silenzioso non e' accettabile in produzione: si avvisa
       * in log (throttled a una riga per file ogni 60s). */
      const ora = Date.now();
      nota(nome, false, ora);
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
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const n = sanifica(nome);
  inCoda.set(n, b);
  if (!attivi.has(n)) attivi.set(n, carica(cfg, n));
  /* Versione anti-corruzione: oltre al file corrente, una copia datata.
   * Se un bug riscrive male uno store, la versione buona resta sul bucket
   * e il ripristino torna indietro invece di propagare il danno. */
  if (versioniAttive()) {
    const vn = PREFISSO_VERSIONI + n + '.' + Date.now() + '-' + (++contatoreVersioni);
    inCoda.set(vn, b);
    if (!attivi.has(vn)) attivi.set(vn, carica(cfg, vn));
    sweepThrottled();
  }
}

/* Contatore per nomi versione unici: due scritture nello stesso millisecondo
 * non devono sovrascriversi (l'upsert vincerebbe e si perderebbe una versione). */
let contatoreVersioni = 0;

/* Retention delle versioni: per ogni store tiene le ultime N (default 10,
 * V6_MIRROR_VERSIONI_MAX). Lista per prefisso, raggruppa, cancella le più
 * vecchie. Chiamata throttled dopo ogni versione caricata e a richiesta. */
let ultimoSweep = 0;
async function sweepVersioni() {
  const cfg = config();
  if (!cfg || !versioniAttive()) return { saltato: true };
  try {
    const risp = await fetch(cfg.url + '/storage/v1/object/list/' + cfg.bucket, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + cfg.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix: PREFISSO_VERSIONI, limit: 1000, offset: 0 }),
      signal: segnale()
    });
    if (!risp.ok) return { saltato: true, motivo: 'HTTP ' + risp.status };
    const oggetti = await risp.json();
    const perStore = new Map();
    for (const o of (Array.isArray(oggetti) ? oggetti : [])) {
      const nome = o && typeof o.name === 'string' ? o.name : '';
      if (!nome.startsWith(PREFISSO_VERSIONI)) continue;
      const m = /^(.+)\.(\d{13,})-(\d+)$/.exec(nome.slice(PREFISSO_VERSIONI.length));
      if (!m) continue;
      const store = PREFISSO_VERSIONI + m[1];
      if (!perStore.has(store)) perStore.set(store, []);
      perStore.get(store).push({ nome, epoch: parseInt(m[2], 10) * 1000000 + parseInt(m[3], 10) });
    }
    const cancellati = [];
    for (const versioni of perStore.values()) {
      versioni.sort((a, b) => b.epoch - a.epoch);
      for (const v of versioni.slice(maxVersioni())) {
        rimuovi(v.nome);
        cancellati.push(v.nome);
      }
    }
    if (cancellati.length) await attesa();
    return { cancellati: cancellati.length, dettaglio: cancellati };
  } catch (err) {
    return { saltato: true, motivo: err && err.message ? err.message : err };
  }
}

function sweepThrottled() {
  const ora = Date.now();
  if (ora - ultimoSweep < maxVersioniMs()) return;
  ultimoSweep = ora;
  void sweepVersioni().catch(() => {});
}

/* Caricamento diretto e aspettato (snapshot, ripristini): niente code,
 * la promessa dice com'è andata. */
async function caricaAspetta(nome, buf) {
  const cfg = config();
  if (!cfg) return { ok: false, motivo: 'mirror inattivo' };
  try {
    const r = await fetch(cfg.base + sanifica(nome), {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + cfg.key, 'x-upsert': 'true', 'Content-Type': 'application/octet-stream' },
      body: Buffer.isBuffer(buf) ? buf : Buffer.from(buf),
      signal: segnale(30000)
    });
    if (!r.ok) return { ok: false, motivo: 'HTTP ' + r.status };
    return { ok: true };
  } catch (err) {
    return { ok: false, motivo: err && err.message ? err.message : err };
  }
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

/* Verifica d'integrità di un file idratato PRIMA che entri nel server:
 * un blob cifrato deve decifrarsi (chiave giusta, GCM autenticato), un
 * .json in chiaro deve parsare. Un file corrotto nel bucket viene scartato
 * con il motivo nel log invece di inquinare i dati del server vivo. */
function datoIntegro(nome, buf, motivi) {
  const cifrato = cryptoData.eCifrato(buf);
  let payload = buf;
  if (cifrato) {
    const chiaro = cryptoData.decifraBuffer(buf);
    if (!chiaro) {
      motivi.push(nome + ': blob cifrato illeggibile (chiave diversa o file corrotto)');
      return false;
    }
    payload = chiaro;
  }
  if (/\.json$/.test(nome)) {
    try { JSON.parse(payload.toString('utf8')); } catch (_) {
      motivi.push(nome + ': JSON non leggibile (file corrotto)');
      return false;
    }
  }
  return true;
}

/* All'avvio: elenca il bucket e scarica in locale i file mancanti. I file
 * gia' presenti non vengono toccati (il disco ha sempre l'ultima scrittura).
 * Versioni e snapshot sono interne al backup e non diventano dati. */
async function idrata(dir) {
  const cfg = config();
  const esito = { attivo: !!cfg, elencati: 0, scaricati: 0, presenti: 0, scartati: 0, errori: 0, motivi: [] };
  if (!cfg) return esito;
  esito.bucket = cfg.bucket;
  esito.host = hostDaUrl(cfg.url);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const oggetti = [];
    let offset = 0;
    for (;;) {
      const risp = await fetch(cfg.url + '/storage/v1/object/list/' + cfg.bucket, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + cfg.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefix: '', limit: 1000, offset }),
        signal: segnale()
      });
      if (!risp.ok) { esito.errori++; esito.motivi.push('lista HTTP ' + risp.status); return esito; }
      const pagina = await risp.json();
      if (!Array.isArray(pagina)) { esito.errori++; esito.motivi.push('lista: risposta non valida'); return esito; }
      oggetti.push(...pagina);
      if (pagina.length < 1000) break;
      offset += pagina.length;
    }
    for (const o of (Array.isArray(oggetti) ? oggetti : [])) {
      const nome = o && typeof o.name === 'string' ? o.name : '';
      if (!nome || nome.startsWith(PREFISSO_VERSIONI) || nome.startsWith(PREFISSO_SNAPSHOT)) continue;
      if (!/^[a-zA-Z0-9._-]+$/.test(nome)) continue;
      esito.elencati++;
      const dest = path.join(dir, nome);
      if (fs.existsSync(dest)) { esito.presenti++; continue; }
      try {
        const f = await fetch(cfg.base + nome, { headers: { 'Authorization': 'Bearer ' + cfg.key }, signal: segnale(30000) });
        if (!f.ok) { esito.errori++; esito.motivi.push(nome + ': HTTP ' + f.status); continue; }
        const buf = Buffer.from(await f.arrayBuffer());
        if (!datoIntegro(nome, buf, esito.motivi)) { esito.scartati++; esito.errori++; continue; }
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
    if (!attivi.size && !inCoda.size) break;
    await Promise.allSettled([...attivi.values()]);
    await new Promise((r) => setTimeout(r, 10));
  }
  if (!config()) {
    fallimenti.clear();
    return { ok: true, errori: [] };
  }
  for (const [nome, item] of [...fallimenti.entries()]) {
    const risultato = await caricaAspetta(nome, item.buf);
    if (risultato.ok) {
      fallimenti.delete(nome);
      nota(nome, true, Date.now());
    } else {
      item.errore = risultato.motivo || 'upload fallito';
      nota(nome, false, Date.now());
    }
  }
  return {
    ok: fallimenti.size === 0,
    errori: [...fallimenti.entries()].map(([nome, item]) => ({ nome, errore: item.errore }))
  };
}

module.exports = {
  attivo: () => config() !== null,
  specchia,
  rimuovi,
  idrata,
  attesa,
  riepilogo,
  sweepVersioni,
  caricaAspetta,
  PREFISSO_VERSIONI,
  PREFISSO_SNAPSHOT
};
