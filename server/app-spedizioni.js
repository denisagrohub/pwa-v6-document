/* Spedizioni certificate (add-on, fuori listino) — V6 Sign.
 *
 * L'azienda carica PRATICHE COMPLETE di documenti (centinaia di MB: es.
 * documentazione Superbonus) e V6 Sign certifica l'ARRIVO di tutto, prima
 * dell'analisi: per ogni file sha256 e dimensione, manifesto in catena di
 * hash, marca temporale RFC 3161 (best-effort) e un solo certificato di
 * ricevimento che elenca i file (e quindi dimostra anche cosa NON e'
 * arrivato). Come i lotti (app-depositi.js) ma costruiti per il peso:
 *  - upload a CHUNK: il browser spezza ogni file in pezzi da 8 MB, il server
 *    li scrive su disco cifrandoli singolarmente (AES-256-GCM, la stessa
 *    chiave dei dati V6): mai il file intero in memoria;
 *  - l'hash si calcola alla chiusura, in streaming dai chunk decifrati;
 *  - due modalita': 'conservazione' (i file restano scaricabili/analizzabili,
 *    a chunk cifrati) e 'manifesto' (dopo l'hash i byte sono cancellati:
 *    solo il certificato resta).
 * Add-on: le spedizioni NON consumano le quote del listino (firme/depositi),
 * hanno un tetto proprio (V6_SPEDIZIONI_MAX per tenant). */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const CHUNK = 8 * 1024 * 1024;
const FILE_MAX = 1000;
const FILE_BYTE_MAX = Number(process.env.V6_SPEDIZIONE_FILE_MAX_MB || 2000) * 1024 * 1024;
const TOT_BYTE_MAX = Number(process.env.V6_SPEDIZIONE_TOT_MAX_GB || 5) * 1024 * 1024 * 1024;
const SPEDIZIONI_MAX = Number(process.env.V6_SPEDIZIONI_MAX || 100);
const NOME_MAX = 200;
const IMPORT_BYTE_MAX = Number(process.env.V6_SPEDIZIONE_IMPORT_MAX_MB || 200) * 1024 * 1024;

function sha256hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function generaId() {
  return crypto.randomBytes(12).toString('hex');
}

function generaCid(now) {
  const giorno = new Date(now).toISOString().slice(0, 10).replace(/-/g, '');
  return 'V6X-' + giorno + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
}

function pulisciNome(nome) {
  const testo = Array.from(String(nome || 'documento.bin')).map((c) => {
    const code = c.charCodeAt(0);
    return code <= 31 || code === 127 ? '_' : c;
  }).join('');
  return testo.trim().slice(0, NOME_MAX) || 'documento.bin';
}

function idMirror(valor) {
  return String(valor || '').toLowerCase().replace(/[^a-f0-9]/g, '').slice(0, 40);
}

function nomeChunkMirror(spedId, fileId, seq) {
  return 'v6-sped-' + idMirror(spedId) + '-' + idMirror(fileId) + '-chunk-' + String(seq).padStart(6, '0') + '.enc';
}

function infoChunkMirror(nome) {
  const m = /^v6-sped-([a-f0-9]{6,40})-([a-f0-9]{6,40})-chunk-(\d{6})\.enc$/.exec(String(nome || ''));
  return m ? { spedId: m[1], fileId: m[2], seq: Number(m[3]) } : null;
}

function specchiaChunk(spedId, fileId, seq, blob) {
  try { require('./store-mirror.js').specchia(nomeChunkMirror(spedId, fileId, seq), blob); } catch (_) { return; }
}

function rimuoviChunkMirror(spedId, fileId, seq) {
  try { require('./store-mirror.js').rimuovi(nomeChunkMirror(spedId, fileId, seq)); } catch (_) { return; }
}

function erroreTesto(err) {
  return String(err && err.message || err || 'errore')
    .replace(/((?:client_secret|refresh_token|access_token)=)[^\s&]+/gi, '$1[rimosso]')
    .slice(0, 300);
}

async function leggiBufferLimitato(response, limite) {
  const lettore = response && response.body && typeof response.body.getReader === 'function' ? response.body.getReader() : null;
  if (!lettore) throw new Error('Il file Drive non restituisce un contenuto scaricabile');
  const parti = [];
  let totale = 0;
  try {
    for (;;) {
      const passo = await lettore.read();
      if (passo.done) break;
      if (!passo.value || !passo.value.length) continue;
      totale += passo.value.length;
      if (totale > limite) throw new Error('Esportazione Drive oltre il limite di ' + Math.round(limite / 1024 / 1024) + ' MB');
      parti.push(Buffer.from(passo.value));
    }
  } catch (err) {
    try { await lettore.cancel(); } catch (_) { void 0; }
    throw err;
  }
  return Buffer.concat(parti, totale);
}

function nomeEsportatoDrive(nome, contentType) {
  const tipo = String(contentType || '').split(';')[0].trim().toLowerCase();
  const estensione = tipo === 'application/pdf' ? '.pdf' : tipo === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ? '.xlsx' : '';
  return estensione && !String(nome).toLowerCase().endsWith(estensione) ? String(nome) + estensione : String(nome);
}

/* ── Certifica da link (Drive, URL diretti) ────────────────────────────────
 * Il mittente incolla un link (es. condivisione Google Drive di un file o un
 * URL diretto) e il server lo scarica in streaming, cifrandolo a chunk come
 * l'upload. Anti SSRF: solo https, ogni hop dei redirect viene rivalidato e
 * gli indirizzi privati (loopback, LAN, link-local, metadata) sono vietati. */

function eIpPrivato(ip) {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a >= 224) return true;
    return false;
  }
  const v = ip.toLowerCase();
  if (v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')) return true;
  if (v.startsWith('::ffff:')) return eIpPrivato(v.slice(7));
  return false;
}

/* Trasforma i link di condivisione Google Drive in URL di download diretto. */
function urlDownloadDaLink(raw) {
  const url = String(raw || '').trim();
  const drive = /^https:\/\/(?:drive|docs)\.google\.com\/(?:file\/d\/|.*[?&]id=)([A-Za-z0-9_-]{10,})/.exec(url);
  if (drive) return 'https://drive.google.com/uc?export=download&id=' + drive[1];
  return url;
}

function idCartellaDriveDaLink(raw) {
  const url = String(raw || '').trim();
  const cartella = /^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]+)(?:[/?#]|$)/.exec(url);
  return cartella ? cartella[1] : null;
}

function validaUrlImport(raw, dnsLookup) {
  const diretto = urlDownloadDaLink(raw);
  let u;
  try {
    u = new URL(diretto);
  } catch (_) {
    return { ok: false, error: 'Link non valido' };
  }
  if (u.protocol !== 'https:') return { ok: false, error: 'Solo link https' };
  const lookup = typeof dnsLookup === 'function' ? dnsLookup : (host, cb) => require('dns').lookup(host, { all: true }, cb);
  return new Promise((resolve) => {
    lookup(u.hostname, (err, indirizzi) => {
      if (err || !indirizzi || !indirizzi.length) return resolve({ ok: false, error: 'Host non raggiungibile: ' + u.hostname });
      for (const i of indirizzi) {
        if (eIpPrivato(i.address)) return resolve({ ok: false, error: 'Link non ammesso: indirizzo privato' });
      }
      resolve({ ok: true, url: diretto });
    });
  });
}

function createSpedizioniStore({ clock, tsaFn, fetchFn, dnsLookup, dirBase } = {}) {
  const now = typeof clock === 'function' ? clock : Date.now;
  const faiFetch = typeof fetchFn === 'function' ? fetchFn : (u, o) => fetch(u, o);
  let spedizioni = [];
  let ultimoHash = '';
  const dir = (id) => path.join(dirBase || path.join(require('./store-persist.js').percorso(''), 'spedizioni'), String(id).replace(/[^a-f0-9]/g, ''));

  function view(r, conTenant) {
    const base = {
      id: r.id,
      cid: r.cid,
      tipo: 'spedizione',
      addon: true,
      nome: r.nome,
      stato: r.stato,
      conservazione: r.conservazione === true,
      dichiarati: r.dichiarati,
      note: r.note || null,
      sha256: r.manifestHash || null,
      depositatoAt: r.chiusaAt || null,
      fileCount: Array.isArray(r.files) ? r.files.length : 0,
      dimensioneTotale: (Array.isArray(r.files) ? r.files : []).reduce((s, f) => s + (Number(f.dimensione) || 0), 0),
      tsa: r.tsa ? { ok: r.tsa.ok === true, at: r.tsa.at, tsaUrl: r.tsa.tsaUrl || null, qualificata: r.tsa.ok === true && r.tsa.qualificata === true, reason: r.tsa.ok ? null : r.tsa.reason || null } : { ok: false, reason: 'in-attesa' },
      catena: r.catena || null
    };
    if (conTenant) {
      base.tenant = r.tenant;
      base.azienda = r.azienda;
      base.files = Array.isArray(r.files) ? r.files : [];
    }
    return base;
  }

  function get(id) {
    return spedizioni.find((r) => r.id === id) || null;
  }

  function mio(id, tenant) {
    const r = get(id);
    return r && r.tenant === tenant ? r : null;
  }

  function crea({ tenant, azienda, nome, dichiarati, note, conservazione }) {
    if (!tenant || typeof tenant !== 'string') return { ok: false, error: 'Tenant mancante' };
    const mie = spedizioni.filter((r) => r.tenant === tenant);
    if (mie.length >= SPEDIZIONI_MAX) return { ok: false, error: 'Limite di ' + SPEDIZIONI_MAX + ' spedizioni raggiunto: elimina quelle vecchie' };
    const at = now();
    const rec = {
      id: generaId(),
      cid: null,
      tipo: 'spedizione',
      addon: true,
      tenant: String(tenant).slice(0, 120),
      azienda: String(azienda || '').slice(0, 160),
      nome: pulisciNome(nome),
      stato: 'aperta',
      conservazione: conservazione === true,
      dichiarati: Math.max(0, Math.min(9999, Number(dichiarati) || 0)),
      note: String(note || '').slice(0, 300),
      files: [],
      manifestHash: null,
      chiusaAt: null,
      at: at,
      tsa: null,
      catena: null
    };
    spedizioni.push(rec);
    return { ok: true, spedizione: rec };
  }

  function registraFile(spedId, tenant, { nome, dimensione, chunkTotal, driveFileId }) {
    const rec = mio(spedId, tenant);
    if (!rec) return { ok: false, error: 'Spedizione non trovata' };
    if (rec.stato !== 'aperta') return { ok: false, error: 'La spedizione e\u2019 gia\u2019 chiusa e certificata' };
    const dim = Number(dimensione) || 0;
    if (dim < 0) return { ok: false, error: 'Dimensione del file non valida' };
    if (dim > FILE_BYTE_MAX) return { ok: false, error: 'File oltre il limite di ' + Math.round(FILE_BYTE_MAX / 1024 / 1024) + ' MB' };
    /* chunkTotal 0 = import da link: la dimensione si conosce solo a fine
     * download e i chunk vengono scritti direttamente dall'importatore. */
    const ct = Number(chunkTotal) === 0 ? 0 : (Number(chunkTotal) || (dim ? Math.ceil(dim / CHUNK) : 0));
    if (ct !== 0 && (!Number.isInteger(ct) || ct < 1 || ct > 100000)) return { ok: false, error: 'Numero di chunk non valido' };
    if (rec.files.length >= FILE_MAX) return { ok: false, error: 'Massimo ' + FILE_MAX + ' file per spedizione' };
    const giaCaricati = rec.files.reduce((s, f) => s + (Number(f.dimensione) || 0), 0);
    if (giaCaricati + dim > TOT_BYTE_MAX) return { ok: false, error: 'Spedizione oltre il limite totale di ' + Math.round(TOT_BYTE_MAX / 1024 / 1024 / 1024) + ' GB' };
    const f = {
      id: generaId(),
      nome: pulisciNome(nome),
      dimensione: dim,
      chunkTotal: ct,
      chunkSize: CHUNK,
      ricevuti: 0,
      sha256: null,
      driveFileId: driveFileId ? String(driveFileId).slice(0, 512) : null
    };
    rec.files.push(f);
    try { fs.mkdirSync(path.join(dir(spedId), f.id), { recursive: true }); } catch (_) { /* la scrittura del chunk fallira' */ }
    return { ok: true, file: f };
  }

  function trovaFile(rec, fileId) {
    return (rec.files || []).find((f) => f.id === fileId) || null;
  }

  function annullaFile(spedId, fileId, tenant) {
    const rec = mio(spedId, tenant);
    if (!rec) return;
    const f = trovaFile(rec, fileId);
    if (f) for (let s = 0; s < f.chunkTotal; s++) rimuoviChunkMirror(spedId, f.id, s);
    rec.files = rec.files.filter((x) => x.id !== fileId);
    try { fs.rmSync(path.join(dir(spedId), fileId), { recursive: true, force: true }); } catch (_) { void 0; }
  }

  function registraBuffer(spedId, tenant, { nome, bytes, driveFileId }) {
    if (!Buffer.isBuffer(bytes) || !bytes.length) return { ok: false, error: 'File vuoto' };
    const registrazione = registraFile(spedId, tenant, {
      nome,
      dimensione: bytes.length,
      chunkTotal: Math.ceil(bytes.length / CHUNK),
      driveFileId
    });
    if (!registrazione.ok) return registrazione;
    let seq = 0;
    for (let offset = 0; offset < bytes.length; offset += CHUNK) {
      const scritto = chunk(spedId, registrazione.file.id, tenant, seq++, bytes.subarray(offset, Math.min(offset + CHUNK, bytes.length)));
      if (!scritto.ok) {
        annullaFile(spedId, registrazione.file.id, tenant);
        return scritto;
      }
    }
    return { ok: true, file: registrazione.file };
  }

  function chunk(spedId, fileId, tenant, seq, buf) {
    const rec = mio(spedId, tenant);
    if (!rec) return { ok: false, error: 'Spedizione non trovata' };
    if (rec.stato !== 'aperta') return { ok: false, error: 'La spedizione e\u2019 gia\u2019 chiusa e certificata' };
    const f = trovaFile(rec, fileId);
    if (!f) return { ok: false, error: 'File non presente nella spedizione' };
    const s = Number(seq);
    if (!Number.isInteger(s) || s < 0 || s >= f.chunkTotal) return { ok: false, error: 'Chunk fuori range' };
    const ultimo = s === f.chunkTotal - 1;
    const atteso = ultimo ? (f.dimensione - (f.chunkTotal - 1) * CHUNK) : CHUNK;
    if (!Buffer.isBuffer(buf) || buf.length < 1 || buf.length > CHUNK) return { ok: false, error: 'Chunk vuoto o oltre ' + Math.round(CHUNK / 1024 / 1024) + ' MB' };
    if (!ultimo && buf.length !== atteso) return { ok: false, error: 'Chunk incompleto: invia ' + CHUNK + ' byte (l\u2019ultimo puo\u2019 essere parziale)' };
    const blob = require('./app-crypto.js').cifraBuffer(buf);
    if (!blob) return { ok: false, error: 'Cifratura non disponibile (chiave dati mancante)' };
    try {
      fs.writeFileSync(path.join(dir(spedId), f.id, 'chunk-' + String(s).padStart(6, '0') + '.enc'), blob);
      specchiaChunk(spedId, f.id, s, blob);
    } catch (err) {
      return { ok: false, error: 'Scrittura su disco fallita: ' + (err.message || 'errore') };
    }
    if (!(f.chunkPresi || []).includes(s)) {
      f.chunkPresi = (f.chunkPresi || []).concat([s]);
      f.ricevuti = f.chunkPresi.length;
    }
    return { ok: true, ricevuti: f.ricevuti, chunkTotal: f.chunkTotal };
  }

  /* Hash in streaming: decifra i chunk in ordine e aggiorna lo sha256. In
   * modalita' conservazione i chunk cifrati restano sul disco (il file e'
   * scaricabile con filesScaricabile); in modalita' manifesto la cartella
   * viene rimossa dopo l'hash. */
  async function hashFile(spedId, f) {
    const hash = crypto.createHash('sha256');
    let scritti = 0;
    for (let s = 0; s < f.chunkTotal; s++) {
      let blob;
      try {
        blob = fs.readFileSync(path.join(dir(spedId), f.id, 'chunk-' + String(s).padStart(6, '0') + '.enc'));
      } catch (_) {
        return { ok: false, error: 'Chunk ' + (s + 1) + '/' + f.chunkTotal + ' di "' + f.nome + '" mancante: ricarica il file' };
      }
      const chiaro = require('./app-crypto.js').decifraBuffer(blob);
      if (!chiaro) return { ok: false, error: 'Chunk ' + (s + 1) + ' di "' + f.nome + '" illeggibile (chiave dati cambiata?)' };
      scritti += chiaro.length;
      hash.update(chiaro);
    }
    if (scritti !== f.dimensione) return { ok: false, error: '"' + f.nome + '": arrivati ' + scritti + ' byte su ' + f.dimensione + ' dichiarati' };
    return { ok: true, sha256: hash.digest('hex'), scritti };
  }

  function rimuoviBytes(spedId) {
    const rec = get(spedId);
    if (rec) for (const f of rec.files || []) for (let s = 0; s < f.chunkTotal; s++) rimuoviChunkMirror(spedId, f.id, s);
    try { fs.rmSync(dir(spedId), { recursive: true, force: true }); } catch (_) { /* best-effort */ }
  }

  function ripristinaChunkMirror(cartellaMirror) {
    const radice = String(cartellaMirror || '');
    if (!radice) return { restaurati: 0, saltati: 0 };
    let nomi;
    try { nomi = fs.readdirSync(radice); } catch (_) { return { restaurati: 0, saltati: 0 }; }
    let restaurati = 0, saltati = 0;
    for (const nome of nomi) {
      const info = infoChunkMirror(nome);
      if (!info) continue;
      const origine = path.join(radice, nome);
      const destino = path.join(dir(info.spedId), info.fileId, 'chunk-' + String(info.seq).padStart(6, '0') + '.enc');
      try {
        if (!fs.statSync(origine).isFile()) continue;
        if (fs.existsSync(destino)) {
          fs.rmSync(origine, { force: true });
          saltati++;
          continue;
        }
        fs.mkdirSync(path.dirname(destino), { recursive: true });
        try { fs.renameSync(origine, destino); } catch (_) {
          fs.copyFileSync(origine, destino);
          fs.rmSync(origine, { force: true });
        }
        restaurati++;
      } catch (_) { saltati++; }
    }
    return { restaurati, saltati };
  }

  async function chiudi(spedId, tenant) {
    const rec = mio(spedId, tenant);
    if (!rec) return { ok: false, error: 'Spedizione non trovata' };
    /* Idempotente: richiudere una spedizione gia' chiusa non e' un errore —
     * la certificazione e' la stessa (stesso CID, stessa catena) e chi chiama
     * puo' semplicemente riprendere l'analisi dei documenti. */
    if (rec.stato === 'chiusa') return { ok: true, spedizione: rec, giaChiusa: true };
    if (rec.stato !== 'aperta') return { ok: false, error: 'La spedizione e\u2019 gia\u2019 chiusa e certificata' };
    if (!rec.files.length) return { ok: false, error: 'Nessun file nella spedizione' };
    /* Prima TUTTI gli hash (in streaming dai chunk decifrati), poi — solo se
     * tutti i file sono integri — la cancellazione in modalita' manifesto e
     * la chiusura: un file incompleto non tocca gli altri. */
    const voci = [];
    for (const f of rec.files) {
      const esito = await hashFile(rec.id, f);
      if (!esito.ok) return { ok: false, error: esito.error };
      f.sha256 = esito.sha256;
      voci.push({ nome: f.nome, sha256: f.sha256, dimensione: f.dimensione });
    }
    const at = now();
    const cid = generaCid(at);
    const manifestoJson = JSON.stringify(voci);
    const manifestHash = sha256hex(manifestoJson);
    const entry = sha256hex(ultimoHash + '|' + cid + '|' + manifestHash);
    rec.cid = cid;
    rec.manifestHash = manifestHash;
    rec.chiusaAt = new Date(at).toISOString().replace('T', ' ').slice(0, 19) + 'Z';
    rec.catena = { prev: ultimoHash || null, entry };
    rec.stato = 'chiusa';
    ultimoHash = entry;
    if (!rec.conservazione) rimuoviBytes(rec.id);
    return { ok: true, spedizione: rec };
  }

  function tsaPredefinito() {
    return async () => {
      const tsa = require('./app-tsa.js');
      if (!tsa.urlTsa()) return { ok: false, reason: 'non-configurato' };
      const r = await tsa.richiediTimestamp(Buffer.from('v6-spedizione', 'utf8'));
      return r && r.ok ? Object.assign({}, r, { qualificata: tsa.qualificata() }) : r;
    };
  }

  async function ancoraTsa(id, tenant) {
    const rec = mio(id, tenant);
    if (!rec || rec.stato !== 'chiusa') return { ok: false, error: 'Spedizione non trovata o non chiusa' };
    if (rec.tsa && rec.tsa.ok) return { ok: true, tsa: rec.tsa };
    const fn = typeof tsaFn === 'function' ? tsaFn : tsaPredefinito();
    try {
      const esito = await fn();
      rec.tsa = esito && esito.ok
        ? { ok: true, at: new Date(now()).toISOString().replace('T', ' ').slice(0, 19) + 'Z', tsaUrl: esito.tsaUrl || null, tsr: Buffer.from(esito.tsr).toString('base64'), qualificata: esito.qualificata === true }
        : { ok: false, at: new Date(now()).toISOString().replace('T', ' ').slice(0, 19) + 'Z', reason: (esito && esito.reason) || 'tsa' };
      return { ok: true, tsa: rec.tsa };
    } catch (_) {
      rec.tsa = { ok: false, at: new Date(now()).toISOString().replace('T', ' ').slice(0, 19) + 'Z', reason: 'tsa' };
      return { ok: true, tsa: rec.tsa };
    }
  }

  function lista(tenant) {
    /* La vista del proprietario include l'elenco file (serve alla dashboard
     * per il download in modalita' conservazione): il registro completo del
     * gestore mostra gli stessi dati, sono metadati non segreti. */
    return spedizioni
      .filter((r) => !tenant || r.tenant === tenant)
      .map((r) => view(r, true))
      .reverse();
  }

  function elimina(id, tenant) {
    const i = spedizioni.findIndex((r) => r.id === id && (!tenant || r.tenant === tenant));
    if (i < 0) return false;
    rimuoviBytes(id);
    spedizioni.splice(i, 1);
    return true;
  }

  /* Download di un file in modalita' conservazione: scrive su `dest` (una
   * funzione che accetta buffer) i chunk decifrati in ordine. */
  async function scaricaFile(spedId, fileId, tenant, dest) {
    const rec = mio(spedId, tenant);
    if (!rec || rec.stato !== 'chiusa' || !rec.conservazione) return { ok: false, error: 'File non scaricabile (servono spedizione chiusa e modalita\u2019 conservazione)' };
    const f = trovaFile(rec, fileId);
    if (!f || !f.sha256) return { ok: false, error: 'File non presente' };
    for (let s = 0; s < f.chunkTotal; s++) {
      let blob;
      try {
        blob = fs.readFileSync(path.join(dir(spedId), f.id, 'chunk-' + String(s).padStart(6, '0') + '.enc'));
      } catch (_) {
        return { ok: false, error: 'Chunk ' + (s + 1) + '/' + f.chunkTotal + ' mancante: i byte non sono sul disco persistente' };
      }
      const chiaro = require('./app-crypto.js').decifraBuffer(blob);
      if (!chiaro) return { ok: false, error: 'Chunk ' + (s + 1) + '/' + f.chunkTotal + ' illeggibile: chiave dati diversa o chunk corrotto' };
      dest(chiaro);
    }
    return { ok: true };
  }

  function apriLetturaFile(spedId, fileId, tenant) {
    const rec = mio(spedId, tenant);
    if (!rec || rec.stato !== 'chiusa' || !rec.conservazione) return { ok: false, error: 'File non scaricabile (servono spedizione chiusa e modalita\u2019 conservazione)' };
    const f = trovaFile(rec, fileId);
    if (!f || !f.sha256) return { ok: false, error: 'File non presente' };
    const cache = new Map();
    function chunk(seq) {
      if (cache.has(seq)) {
        const valore = cache.get(seq);
        cache.delete(seq);
        cache.set(seq, valore);
        return valore;
      }
      let blob;
      try { blob = fs.readFileSync(path.join(dir(spedId), f.id, 'chunk-' + String(seq).padStart(6, '0') + '.enc')); } catch (err) {
        throw new Error('Chunk ' + (seq + 1) + '/' + f.chunkTotal + ' mancante: i byte non sono sul disco persistente', { cause: err });
      }
      const chiaro = require('./app-crypto.js').decifraBuffer(blob);
      if (!chiaro) throw new Error('Chunk ' + (seq + 1) + '/' + f.chunkTotal + ' illeggibile: chiave dati diversa o chunk corrotto');
      if (cache.size >= 2) cache.delete(cache.keys().next().value);
      cache.set(seq, chiaro);
      return chiaro;
    }
    const dimensione = Number(f.dimensione) || 0;
    return {
      ok: true,
      lettura: {
        dimensione,
        leggi(pos, lunghezza) {
          if (!Number.isInteger(pos) || pos < 0 || pos >= dimensione || !Number.isFinite(lunghezza) || lunghezza <= 0) return Buffer.alloc(0);
          const quanti = Math.min(Math.floor(lunghezza), 1024 * 1024, dimensione - pos);
          const parti = [];
          const ultimo = pos + quanti;
          for (let seq = Math.floor(pos / CHUNK); seq <= Math.floor((ultimo - 1) / CHUNK); seq++) {
            const dati = chunk(seq);
            const inizio = Math.max(pos, seq * CHUNK);
            const fine = Math.min(ultimo, (seq + 1) * CHUNK);
            if (fine > inizio) parti.push(dati.subarray(inizio - seq * CHUNK, fine - seq * CHUNK));
          }
          return Buffer.concat(parti);
        },
        chiudi() { cache.clear(); }
      }
    };
  }

  function datiCertificato(rec) {
    return {
      cid: rec.cid,
      tipo: 'spedizione',
      intestazione: 'CERTIFICATO DI RICEVIMENTO N. ' + rec.cid,
      titolo: 'Certificato di ricevimento (spedizione di documenti)',
      sottotitolo: 'Attestazione di arrivo e integrit\u00e0 dell\u2019insieme di file elencato; la data segue la marca temporale indicata',
      nome: rec.nome,
      azienda: rec.azienda,
      tenant: rec.tenant,
      depositatoAt: rec.chiusaAt,
      dichiarati: rec.dichiarati,
      note: rec.note,
      files: (rec.files || []).map((f) => ({ nome: f.nome, sha256: f.sha256, dimensione: f.dimensione })),
      manifestHash: rec.manifestHash,
      tsa: rec.tsa || null,
      catena: rec.catena || null
    };
  }

  async function certificato(id, tenant) {
    const rec = mio(id, tenant);
    if (!rec || rec.stato !== 'chiusa') return null;
    const pdfLib = require('pdf-lib');
    const pagina = require('./certificato-pagina.js');
    const doc = await pdfLib.PDFDocument.create();
    await pagina.aggiungiPaginaCertificatoLotto({ doc, pdfLib, lotto: datiCertificato(rec) });
    return Buffer.from(await doc.save());
  }

  /* Import da link: scarica in streaming (con redirect rivalidati e gestione
   * della pagina di conferma "virus scan" di Drive) e registra il file nella
   * spedizione: i chunk cifrati vengono scritti direttamente su disco, mai
   * il file intero in memoria. */
  async function importaLink(spedId, tenant, rawUrl, nome) {
    const rec = mio(spedId, tenant);
    if (!rec) return { ok: false, error: 'Spedizione non trovata' };
    if (rec.stato !== 'aperta') return { ok: false, error: 'La spedizione e\u2019 gia\u2019 chiusa e certificata' };
    const valida = await validaUrlImport(rawUrl, dnsLookup);
    if (!valida.ok) return { ok: false, error: valida.error };
    let url = valida.url;
    for (let hop = 0; hop < 6; hop++) {
      let res;
      try {
        res = await faiFetch(url, { redirect: 'manual', headers: { 'user-agent': 'V6Sign-Spedizioni/1' } });
      } catch (err) {
        return { ok: false, error: 'Download non riuscito: ' + (err.message || 'errore di rete') };
      }
      const intest = (n) => (res.headers && typeof res.headers.get === 'function' ? res.headers.get(n) : null) || '';
      const loc = intest('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        try { url = new URL(loc, url).toString(); } catch (_) { return { ok: false, error: 'Redirect non valido' }; }
        const richeck = await validaUrlImport(url, dnsLookup);
        if (!richeck.ok) return { ok: false, error: richeck.error };
        continue;
      }
      if (!res.ok) return { ok: false, error: 'Il link risponde ' + res.status + ' (serve un link pubblicamente scaricabile)' };
      const tipo = intest('content-type');
      const lunghezza = Number(intest('content-length')) || 0;
      /* Pagina HTML di conferma (Drive, file > quota antivirus): contiene un
       * form con i parametri di download diretto: lo seguiamo una volta. */
      if (/text\/html/i.test(tipo)) {
        let html = '';
        try { html = (await res.text()).slice(0, 200000); } catch (_) { /* sotto */ }
        const action = /<form[^>]+action="([^"]+)"/i.exec(html);
        if (!action) return { ok: false, error: 'Il link non restituisce un file (e\u2019 una pagina: serve il link di download diretto del file)' };
        try {
          const target = new URL(action[1].replace(/&amp;/g, '&'), url);
          for (const input of html.matchAll(/<input[^>]+name="([^"]+)"[^>]+value="([^"]*)"/gi)) {
            if (!target.searchParams.has(input[1])) target.searchParams.set(input[1], input[2]);
          }
          if (!target.searchParams.has('confirm')) target.searchParams.set('confirm', 't');
          url = target.toString();
        } catch (_) {
          return { ok: false, error: 'Pagina di conferma del link non riconosciuta' };
        }
        const richeck = await validaUrlImport(url, dnsLookup);
        if (!richeck.ok) return { ok: false, error: richeck.error };
        continue;
      }
      if (lunghezza > IMPORT_BYTE_MAX) return { ok: false, error: 'Il file sul link supera il limite di import di ' + Math.round(IMPORT_BYTE_MAX / 1024 / 1024) + ' MB: carica i file con l\u2019upload diretto' };
      const reg = registraFile(spedId, tenant, { nome: nome || decidiNome(url, res), dimensione: lunghezza, chunkTotal: 0 });
      if (!reg.ok) return reg;
      const f = reg.file;
      const lettore = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
      if (!lettore) return { ok: false, error: 'Il link non restituisce un contenuto scaricabile' };
      const cifra = require('./app-crypto.js').cifraBuffer;
      let resto = Buffer.alloc(0);
      let seq = 0;
      let totale = 0;
      try {
        for (;;) {
          const { done, value } = await lettore.read();
          if (done) break;
          if (value && value.length) resto = Buffer.concat([resto, Buffer.from(value)]);
          while (resto.length >= CHUNK) {
            const pezzo = resto.subarray(0, CHUNK);
            resto = resto.subarray(CHUNK);
            const blob = cifra(pezzo);
            if (!blob) return { ok: false, error: 'Cifratura non disponibile' };
            fs.writeFileSync(path.join(dir(spedId), f.id, 'chunk-' + String(seq++).padStart(6, '0') + '.enc'), blob);
            specchiaChunk(spedId, f.id, seq - 1, blob);
            totale += pezzo.length;
          }
          if (totale + resto.length > IMPORT_BYTE_MAX) return { ok: false, error: 'Il file sul link supera il limite di import di ' + Math.round(IMPORT_BYTE_MAX / 1024 / 1024) + ' MB: carica i file con l\u2019upload diretto' };
        }
        if (resto.length) {
          const blob = cifra(resto);
          if (!blob) return { ok: false, error: 'Cifratura non disponibile' };
          fs.writeFileSync(path.join(dir(spedId), f.id, 'chunk-' + String(seq++).padStart(6, '0') + '.enc'), blob);
          specchiaChunk(spedId, f.id, seq - 1, blob);
          totale += resto.length;
        }
      } catch (err) {
        try { await lettore.cancel(); } catch (_) { /* ignora */ }
        try { fs.rmSync(path.join(dir(spedId), f.id), { recursive: true, force: true }); } catch (_) { /* ignora */ }
        annullaFile(spedId, f.id, tenant);
        return { ok: false, error: 'Download interrotto: ' + (err.message || 'errore di rete') };
      }
      if (!totale) {
        try { fs.rmSync(path.join(dir(spedId), f.id), { recursive: true, force: true }); } catch (_) { /* ignora */ }
        annullaFile(spedId, f.id, tenant);
        return { ok: false, error: 'Il link non ha restituito contenuto' };
      }
      f.dimensione = totale;
      f.chunkTotal = seq;
      f.ricevuti = seq;
      return { ok: true, fileId: f.id, nome: f.nome, dimensione: totale };
    }
    return { ok: false, error: 'Troppi redirect' };
  }

  async function importaDriveCartella(spedId, tenant, cartellaId, client) {
    const rec = mio(spedId, tenant);
    if (!rec) return { ok: false, error: 'Spedizione non trovata' };
    if (rec.stato !== 'aperta') return { ok: false, error: 'La spedizione e\u2019 gia\u2019 chiusa e certificata' };
    if (!client || typeof client.elencaFileCartella !== 'function' || typeof client.scaricaFile !== 'function') {
      return { ok: false, error: 'Integrazione Drive non disponibile' };
    }
    let elenco;
    try {
      elenco = await client.elencaFileCartella(cartellaId);
    } catch (err) {
      return { ok: false, error: 'Lettura cartella Drive non riuscita: ' + erroreTesto(err) };
    }
    const risultato = {
      ok: true,
      cartellaId: String(cartellaId || ''),
      nomeCartella: elenco && elenco.nome ? String(elenco.nome) : null,
      importati: [],
      saltati: [],
      errori: []
    };
    const elementi = elenco && Array.isArray(elenco.files) ? elenco.files : [];
    for (const item of elementi) {
      const nome = item && item.nome ? pulisciNome(item.nome) : 'file';
      if (!item || !item.id) {
        risultato.saltati.push({ nome, error: 'ID file mancante' });
        continue;
      }
      const id = String(item.id);
      if (rec.files.some((f) => f.driveFileId === id)) {
        risultato.saltati.push({ nome, error: 'Già importato in questa spedizione' });
        continue;
      }
      if (rec.files.length >= FILE_MAX) {
        risultato.saltati.push({ nome, error: 'Massimo ' + FILE_MAX + ' file per spedizione' });
        continue;
      }
      if (String(item.mimeType || '').indexOf('application/vnd.google-apps.') === 0) {
        let fileNativo = null;
        try {
          const response = await client.scaricaFile(id, item.mimeType);
          if (!response || !response.ok) throw new Error('Esportazione Drive non riuscita' + (response && response.status ? ' (' + response.status + ')' : ''));
          const lunghezza = Number(response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-length') : 0) || 0;
          if (lunghezza > IMPORT_BYTE_MAX) throw new Error('Esportazione Drive oltre il limite di ' + Math.round(IMPORT_BYTE_MAX / 1024 / 1024) + ' MB');
          const bytes = await leggiBufferLimitato(response, IMPORT_BYTE_MAX);
          if (!bytes.length) throw new Error('Esportazione Drive vuota');
          const contentType = response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-type') : '';
          const registrazione = registraBuffer(spedId, tenant, {
            nome: nomeEsportatoDrive(nome, contentType),
            bytes,
            driveFileId: id
          });
          if (!registrazione.ok) throw new Error(registrazione.error);
          fileNativo = registrazione.file;
          risultato.importati.push({ fileId: fileNativo.id, nome: fileNativo.nome, dimensione: fileNativo.dimensione, driveFileId: fileNativo.driveFileId });
        } catch (err) {
          if (fileNativo) annullaFile(spedId, fileNativo.id, tenant);
          risultato.errori.push({ nome, error: erroreTesto(err) });
        }
        continue;
      }
      const dimensione = Number(item.size);
      if (!Number.isSafeInteger(dimensione) || dimensione <= 0) {
        risultato.saltati.push({ nome, error: 'File vuoto o dimensione non disponibile' });
        continue;
      }
      if (dimensione > FILE_BYTE_MAX) {
        risultato.saltati.push({ nome, error: 'File oltre il limite di ' + Math.round(FILE_BYTE_MAX / 1024 / 1024) + ' MB' });
        continue;
      }
      const giaCaricati = rec.files.reduce((somma, f) => somma + (Number(f.dimensione) || 0), 0);
      if (giaCaricati + dimensione > TOT_BYTE_MAX) {
        risultato.saltati.push({ nome, error: 'Spedizione oltre il limite totale di ' + Math.round(TOT_BYTE_MAX / 1024 / 1024 / 1024) + ' GB' });
        continue;
      }
      const registrazione = registraFile(spedId, tenant, {
        nome,
        dimensione,
        chunkTotal: Math.ceil(dimensione / CHUNK),
        driveFileId: id
      });
      if (!registrazione.ok) {
        risultato.saltati.push({ nome, error: registrazione.error });
        continue;
      }
      const file = registrazione.file;
      let lettore = null;
      try {
        const response = await client.scaricaFile(id);
        if (!response || !response.ok) throw new Error('Download Drive non riuscito' + (response && response.status ? ' (' + response.status + ')' : ''));
        const lunghezza = Number(response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-length') : 0) || 0;
        if (lunghezza && lunghezza !== dimensione) throw new Error('Dimensione del download non corrispondente ai metadati Drive');
        lettore = response.body && typeof response.body.getReader === 'function' ? response.body.getReader() : null;
        if (!lettore) throw new Error('Il file Drive non restituisce un contenuto scaricabile');
        const buffer = Buffer.alloc(CHUNK);
        let riempito = 0;
        let seq = 0;
        let totale = 0;
        for (;;) {
          const passo = await lettore.read();
          if (passo.done) break;
          if (!passo.value || !passo.value.length) continue;
          const dato = Buffer.from(passo.value);
          let offset = 0;
          while (offset < dato.length) {
            const quanti = Math.min(CHUNK - riempito, dato.length - offset);
            dato.copy(buffer, riempito, offset, offset + quanti);
            riempito += quanti;
            offset += quanti;
            if (riempito === CHUNK) {
              const scritto = chunk(spedId, file.id, tenant, seq, buffer);
              if (!scritto.ok) throw new Error(scritto.error);
              seq += 1;
              totale += CHUNK;
              riempito = 0;
              if (totale > dimensione) throw new Error('Il download supera la dimensione dichiarata da Drive');
            }
          }
        }
        if (riempito) {
          const scritto = chunk(spedId, file.id, tenant, seq, buffer.subarray(0, riempito));
          if (!scritto.ok) throw new Error(scritto.error);
          seq += 1;
          totale += riempito;
        }
        if (totale !== dimensione || seq !== file.chunkTotal) throw new Error('Download incompleto: attesi ' + dimensione + ' byte, ricevuti ' + totale);
        risultato.importati.push({ fileId: file.id, nome: file.nome, dimensione: totale, driveFileId: file.driveFileId });
      } catch (err) {
        if (lettore) {
          try { await lettore.cancel(); } catch (_) { void 0; }
        }
        annullaFile(spedId, file.id, tenant);
        risultato.errori.push({ nome, error: erroreTesto(err) });
      }
    }
    return risultato;
  }

  function decidiNome(url, res) {
    try {
      const cd = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-disposition') || '' : '';
      const m = /filename="?([^";]+)"?/i.exec(cd);
      if (m) return m[1];
      const p = new URL(url).pathname.split('/').filter(Boolean).pop();
      return p ? decodeURIComponent(p) : 'da-link';
    } catch (_) {
      return 'da-link';
    }
  }

  function serialize() {
    return spedizioni.map((r) => ({
      id: r.id,
      cid: r.cid,
      tipo: 'spedizione',
      tenant: r.tenant,
      azienda: r.azienda,
      nome: r.nome,
      stato: r.stato,
      conservazione: r.conservazione === true,
      dichiarati: r.dichiarati,
      note: r.note,
      files: (r.files || []).map((f) => ({
        id: f.id, nome: f.nome, dimensione: f.dimensione, chunkTotal: f.chunkTotal,
        ricevuti: f.ricevuti, sha256: f.sha256 || null, driveFileId: f.driveFileId || null
      })),
      manifestHash: r.manifestHash,
      chiusaAt: r.chiusaAt,
      at: r.at,
      tsa: r.tsa || null,
      catena: r.catena || null
    })).concat([{ ultimoHash: ultimoHash }]);
  }

  function hydrate(list) {
    if (!Array.isArray(list)) return;
    spedizioni = [];
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      if (Object.prototype.hasOwnProperty.call(raw, 'ultimoHash')) {
        ultimoHash = String(raw.ultimoHash || '');
        continue;
      }
      spedizioni.push({
        id: String(raw.id || generaId()),
        cid: raw.cid ? String(raw.cid) : null,
        tipo: 'spedizione',
        tenant: String(raw.tenant || ''),
        azienda: String(raw.azienda || ''),
        nome: pulisciNome(raw.nome),
        stato: raw.stato === 'chiusa' ? 'chiusa' : 'aperta',
        conservazione: raw.conservazione === true,
        dichiarati: Number(raw.dichiarati) || 0,
        note: String(raw.note || ''),
        files: (Array.isArray(raw.files) ? raw.files : []).map((f) => ({
          id: String(f.id || generaId()),
          nome: pulisciNome(f.nome),
          dimensione: Number(f.dimensione) || 0,
          chunkTotal: Number(f.chunkTotal) || 1,
          chunkSize: CHUNK,
          ricevuti: Number(f.ricevuti) || 0,
          sha256: f.sha256 || null,
          driveFileId: f.driveFileId ? String(f.driveFileId) : null
        })),
        manifestHash: raw.manifestHash ? String(raw.manifestHash) : null,
        chiusaAt: raw.chiusaAt ? String(raw.chiusaAt) : null,
        at: Number(raw.at) || now(),
        tsa: raw.tsa && typeof raw.tsa === 'object' ? raw.tsa : null,
        catena: raw.catena && typeof raw.catena === 'object' ? raw.catena : null
      });
    }
  }

  return {
    crea,
    registraFile,
    chunk,
    chiudi,
    ancoraTsa,
    lista,
    get,
    mio,
    elimina,
    scaricaFile,
    apriLetturaFile,
    ripristinaChunkMirror,
    importaLink,
    importaDriveCartella,
    certificato,
    serialize,
    hydrate,
    stats() { return { totale: spedizioni.length, ultimoHash }; },
    CHUNK,
    FILE_MAX,
    FILE_BYTE_MAX,
    TOT_BYTE_MAX,
    SPEDIZIONI_MAX,
    IMPORT_BYTE_MAX
  };
}

module.exports = {
  createSpedizioniStore,
  generaCid,
  sha256hex,
  validaUrlImport,
  urlDownloadDaLink,
  idCartellaDriveDaLink,
  nomeChunkMirror,
  eIpPrivato,
  CHUNK,
  FILE_MAX,
  FILE_BYTE_MAX,
  TOT_BYTE_MAX,
  SPEDIZIONI_MAX,
  IMPORT_BYTE_MAX
};
