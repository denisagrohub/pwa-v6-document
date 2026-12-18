/* Depositi certificati (data certa) — V6 Sign.
 *
 * L'azienda carica un documento (tipicamente gia' firmato a penna, una
 * scansione o un file) e V6 Sign ne attesta in quell'istante:
 *   - esistenza: il documento con quel contenuto esisteva a quella data;
 *   - integrita': l'hash sha256 sigilla il contenuto, ogni modifica
 *     successiva e' rilevabile ricalcolando l'hash;
 *   - data certa: marca temporale RFC 3161 (TSA, best-effort con V6_TSA_URL)
 *     e catena di hash dei depositi (ogni ingresso richiama il precedente).
 *
 * ATTESTA esistenza, integrita' e data certa. NON attesta l'autenticita'
 * delle firme a penna eventualmente presenti sul documento: il certificato
 * lo dichiara esplicitamente, il certificato non puo' promettere piu' di
 * cio' che il sistema ha osservato.
 *
 * Zero dipendenze nuove: pdf-lib (gia' dipendenza del server) per il
 * certificato PDF, il modulo TSA esistente per la marca temporale. */

const crypto = require('crypto');

const DEPOSITI_MAX = 200;
const DEPOSITI_MAX_TOT = 2000;
const NOME_MAX = 200;
const PDF_MAX_BYTES = 10 * 1024 * 1024;

/* Lotti: un insieme di file certificato in un solo atto (attestazione di
 * ricevimento). Il server conserva SOLO il manifesto (nome + sha256 +
 * dimensione di ogni file), non i contenuti: il certificato lo dichiara. */
const LOTTO_FILE_MAX = 50;
const LOTTO_FILE_BYTE_MAX = 10 * 1024 * 1024;
const LOTTO_TOT_BYTE_MAX = 15 * 1024 * 1024;

function sha256hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function generaId() {
  return crypto.randomBytes(12).toString('hex');
}

function generaCid(now) {
  const giorno = new Date(now).toISOString().slice(0, 10).replace(/-/g, '');
  return 'V6D-' + giorno + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
}

function generaCidLotto(now) {
  const giorno = new Date(now).toISOString().slice(0, 10).replace(/-/g, '');
  return 'V6L-' + giorno + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
}

function pulisciNome(nome) {
  return String(nome || 'documento.pdf').trim().slice(0, NOME_MAX) || 'documento.pdf';
}

function createDepositiStore({ clock, tsaFn } = {}) {
  const now = typeof clock === 'function' ? clock : Date.now;
  let depositi = [];
  let ultimoHash = '';

  function view(r, conTenant) {
    const base = {
      id: r.id,
      cid: r.cid,
      tipo: r.tipo === 'lotto' ? 'lotto' : 'deposito',
      nome: r.nome,
      sha256: r.manifestHash || r.sha256,
      depositatoAt: r.depositatoAt,
      dimensione: r.bytes ? r.bytes.length : Number(r.dimensione) || 0,
      tsa: r.tsa ? { ok: r.tsa.ok === true, at: r.tsa.at, tsaUrl: r.tsa.tsaUrl || null, qualificata: r.tsa.ok === true && r.tsa.qualificata === true, reason: r.tsa.ok ? null : r.tsa.reason || null } : { ok: false, reason: 'in-attesa' },
      catena: r.catena || null
    };
    if (r.tipo === 'lotto') {
      base.fileCount = Array.isArray(r.files) ? r.files.length : 0;
      base.dichiarati = Number(r.dichiarati) || 0;
      base.dimensioneTotale = (Array.isArray(r.files) ? r.files : []).reduce((s, f) => s + (Number(f.dimensione) || 0), 0);
      base.note = r.note || null;
    }
    if (conTenant) {
      base.tenant = r.tenant;
      base.azienda = r.azienda;
    }
    return base;
  }

  function sweep() {
    if (depositi.length <= DEPOSITI_MAX_TOT) return;
    depositi = depositi.slice(depositi.length - DEPOSITI_MAX_TOT);
  }

  /* Creazione sincrona (hash + catena + record); la marca temporale e'
   * best-effort con ancoraTsa(id): se il gestore TSA non risponde il
   * deposito resta valido con catena e data del server. */
  function crea({ tenant, azienda, nome, bytes }) {
    if (!Buffer.isBuffer(bytes) || !bytes.length) return { ok: false, error: 'Documento mancante o vuoto' };
    if (bytes.length > PDF_MAX_BYTES) return { ok: false, error: 'Documento oltre il limite di 10 MB' };
    if (!tenant || typeof tenant !== 'string') return { ok: false, error: 'Tenant mancante' };
    const mie = depositi.filter((r) => r.tenant === tenant);
    if (mie.length >= DEPOSITI_MAX) return { ok: false, error: 'Limite di ' + DEPOSITI_MAX + ' depositi raggiunto: elimina o archivia offline' };
    const at = now();
    const sha = sha256hex(bytes);
    const cid = generaCid(at);
    const entry = sha256hex(ultimoHash + '|' + cid + '|' + sha);
    const rec = {
      id: generaId(),
      cid,
      tenant: String(tenant).slice(0, 120),
      azienda: String(azienda || '').slice(0, 160),
      nome: pulisciNome(nome),
      sha256: sha,
      bytes,
      depositatoAt: new Date(at).toISOString().replace('T', ' ').slice(0, 19) + 'Z',
      at: at,
      tsa: null,
      catena: { prev: ultimoHash || null, entry }
    };
    ultimoHash = entry;
    depositi.push(rec);
    sweep();
    return { ok: true, deposito: rec };
  }

  /* Lotto di deposito: certifica l'ARRIVO di piu' file in un solo atto.
   * Per ogni file il server calcola sha256 e dimensione e conserva solo il
   * manifesto (nome+hash+dimensione, JSON canonico): i contenuti non restano
   * sul server e il certificato lo dichiara. Il manifesto entra nella stessa
   * catena di hash dei depositi singoli (ultimoHash) e nell'ancoraggio TSA
   * (best-effort, come i depositi). */
  function creaLotto({ tenant, azienda, nome, dichiarati, note, files }) {
    if (!tenant || typeof tenant !== 'string') return { ok: false, error: 'Tenant mancante' };
    if (!Array.isArray(files) || !files.length) return { ok: false, error: 'Nessun file nel lotto' };
    if (files.length > LOTTO_FILE_MAX) return { ok: false, error: 'Massimo ' + LOTTO_FILE_MAX + ' file per lotto' };
    const mie = depositi.filter((r) => r.tenant === tenant);
    if (mie.length + files.length >= DEPOSITI_MAX) return { ok: false, error: 'Limite di ' + DEPOSITI_MAX + ' depositi raggiunto: elimina o archivia offline' };
    const voci = [];
    let totale = 0;
    for (const f of files) {
      const bytes = f && Buffer.isBuffer(f.bytes) ? f.bytes : null;
      if (!bytes || !bytes.length) return { ok: false, error: 'File mancante o vuoto nel lotto' };
      if (bytes.length > LOTTO_FILE_BYTE_MAX) return { ok: false, error: 'File oltre il limite di 10 MB: ' + pulisciNome(f.nome) };
      totale += bytes.length;
      if (totale > LOTTO_TOT_BYTE_MAX) return { ok: false, error: 'Lotto oltre il limite totale di 15 MB' };
      voci.push({ nome: pulisciNome(f.nome), sha256: sha256hex(bytes), dimensione: bytes.length });
    }
    const at = now();
    const cid = generaCidLotto(at);
    const manifestoJson = JSON.stringify(voci);
    const manifestHash = sha256hex(manifestoJson);
    const entry = sha256hex(ultimoHash + '|' + cid + '|' + manifestHash);
    const rec = {
      id: generaId(),
      cid,
      tipo: 'lotto',
      tenant: String(tenant).slice(0, 120),
      azienda: String(azienda || '').slice(0, 160),
      nome: pulisciNome(nome || 'lotto'),
      dichiarati: Math.max(0, Math.min(999, Number(dichiarati) || voci.length)),
      note: String(note || '').slice(0, 300),
      files: voci,
      manifestHash,
      bytes: Buffer.from(manifestoJson, 'utf8'),
      depositatoAt: new Date(at).toISOString().replace('T', ' ').slice(0, 19) + 'Z',
      at: at,
      tsa: null,
      catena: { prev: ultimoHash || null, entry }
    };
    ultimoHash = entry;
    depositi.push(rec);
    sweep();
    return { ok: true, deposito: rec };
  }

  function tsaPredefinito() {
    return async (dataBytes) => {
      const tsa = require('./app-tsa.js');
      if (!tsa.urlTsa()) return { ok: false, reason: 'non-configurato' };
      const r = await tsa.richiediTimestamp(dataBytes);
      return r && r.ok ? Object.assign({}, r, { qualificata: tsa.qualificata() }) : r;
    };
  }

  /* Ancoraggio temporale best-effort: mai lanciare per un errore TSA. */
  async function ancoraTsa(id) {
    const rec = depositi.find((r) => r.id === id);
    if (!rec) return { ok: false, error: 'Deposito non trovato' };
    if (rec.tsa && rec.tsa.ok) return { ok: true, tsa: rec.tsa };
    const fn = typeof tsaFn === 'function' ? tsaFn : tsaPredefinito();
    try {
      const esito = await fn(rec.bytes);
      rec.tsa = esito && esito.ok
        ? { ok: true, at: new Date(now()).toISOString().replace('T', ' ').slice(0, 19) + 'Z', tsaUrl: esito.tsaUrl || null, tsr: Buffer.from(esito.tsr).toString('base64'), qualificata: esito.qualificata === true }
        : { ok: false, at: new Date(now()).toISOString().replace('T', ' ').slice(0, 19) + 'Z', reason: (esito && esito.reason) || 'tsa' };
      return { ok: true, tsa: rec.tsa };
    } catch (err) {
      rec.tsa = { ok: false, at: new Date(now()).toISOString().replace('T', ' ').slice(0, 19) + 'Z', reason: 'tsa' };
      return { ok: true, tsa: rec.tsa };
    }
  }

  function lista(tenant) {
    return depositi
      .filter((r) => !tenant || r.tenant === tenant)
      .map((r) => view(r, !tenant))
      .reverse();
  }

  function get(id) {
    const rec = depositi.find((r) => r.id === id);
    return rec || null;
  }

  function documento(id) {
    const rec = get(id);
    return rec && rec.bytes ? rec.bytes : null;
  }

  function elimina(id, tenant) {
    const i = depositi.findIndex((r) => r.id === id && (!tenant || r.tenant === tenant));
    if (i < 0) return false;
    depositi.splice(i, 1);
    return true;
  }

  /* Dati del sigillo passati al disegno condiviso del certificato. */
  function datiCertificato(rec) {
    return {
      cid: rec.cid,
      tipo: rec.tipo === 'lotto' ? 'lotto' : 'deposito',
      nome: rec.nome,
      azienda: rec.azienda,
      tenant: rec.tenant,
      depositatoAt: rec.depositatoAt,
      sha256: rec.sha256,
      dimensione: rec.bytes ? rec.bytes.length : (Number(rec.dimensione) || 0),
      dichiarati: rec.dichiarati,
      note: rec.note,
      files: Array.isArray(rec.files) ? rec.files : null,
      manifestHash: rec.manifestHash || null,
      tsa: rec.tsa || null,
      catena: rec.catena || null
    };
  }

  /* Certificato PDF del deposito: la stessa grafica del certificato di firma
   * (modulo condiviso certificato-pagina.js: logo, intestazione navy,
   * sezioni numerate, impronta in riquadro, QR di verifica, nota oro). */
  async function certificato(id) {
    const rec = get(id);
    if (!rec) return null;
    const pdfLib = require('pdf-lib');
    const pagina = require('./certificato-pagina.js');
    const doc = await pdfLib.PDFDocument.create();
    if (rec.tipo === 'lotto') {
      await pagina.aggiungiPaginaCertificatoLotto({ doc, pdfLib, lotto: datiCertificato(rec) });
    } else {
      await pagina.aggiungiPaginaCertificatoDeposito({ doc, pdfLib, deposito: datiCertificato(rec) });
    }
    return Buffer.from(await doc.save());
  }

  /* Documento depositato con il certificato unito in coda (come i documenti
   * firmati, che portano la pagina di certificato nel PDF finale): si appende
   * al momento del download, cosi' il certificato riporta la marca temporale
   * piu' recente. Se il file non si puo' ricomporre (criptato o formato non
   * apribile da pdf-lib) si serve intatto: il deposito non lo altera mai.
   * I lotti non hanno un documento originale (il server conserva solo il
   * manifesto): solo il certificato e' scaricabile. */
  async function documentoConCertificato(id) {
    const rec = get(id);
    const bytes = documento(id);
    if (!rec || !bytes || rec.tipo === 'lotto') return null;
    try {
      const pdfLib = require('pdf-lib');
      const pagina = require('./certificato-pagina.js');
      const doc = await pdfLib.PDFDocument.load(bytes);
      const pagine = doc.getPageCount();
      await pagina.aggiungiPaginaCertificatoDeposito({ doc, pdfLib, deposito: datiCertificato(rec), pagine });
      return Buffer.from(await doc.save());
    } catch (_) {
      return bytes;
    }
  }

  function serialize() {
    return depositi.map((r) => ({
      id: r.id,
      cid: r.cid,
      tipo: r.tipo === 'lotto' ? 'lotto' : 'deposito',
      tenant: r.tenant,
      azienda: r.azienda,
      nome: r.nome,
      sha256: r.sha256,
      dimensione: r.bytes ? r.bytes.length : 0,
      bytes: r.bytes ? r.bytes.toString('base64') : null,
      dichiarati: r.dichiarati,
      note: r.note,
      files: Array.isArray(r.files) ? r.files : null,
      manifestHash: r.manifestHash || null,
      depositatoAt: r.depositatoAt,
      at: r.at,
      tsa: r.tsa || null,
      catena: r.catena || null
    })).concat([{ ultimoHash: ultimoHash }]);
  }

  function hydrate(list) {
    if (!Array.isArray(list)) return;
    depositi = [];
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      if (raw.ultimoHash) { ultimoHash = String(raw.ultimoHash); continue; }
      depositi.push({
        id: String(raw.id || generaId()),
        cid: String(raw.cid || generaCid(raw.at || now())),
        tipo: raw.tipo === 'lotto' ? 'lotto' : 'deposito',
        tenant: String(raw.tenant || ''),
        azienda: String(raw.azienda || ''),
        nome: pulisciNome(raw.nome),
        sha256: String(raw.sha256 || ''),
        bytes: raw.bytes ? Buffer.from(String(raw.bytes), 'base64') : null,
        dimensione: Number(raw.dimensione) || 0,
        dichiarati: Number(raw.dichiarati) || 0,
        note: String(raw.note || ''),
        files: Array.isArray(raw.files) ? raw.files : null,
        manifestHash: String(raw.manifestHash || ''),
        depositatoAt: String(raw.depositatoAt || ''),
        at: Number(raw.at) || now(),
        tsa: raw.tsa && typeof raw.tsa === 'object' ? raw.tsa : null,
        catena: raw.catena && typeof raw.catena === 'object' ? raw.catena : null
      });
    }
  }

  return {
    crea,
    creaLotto,
    ancoraTsa,
    lista,
    get,
    documento,
    documentoConCertificato,
    elimina,
    certificato,
    serialize,
    hydrate,
    stats() { return { totale: depositi.length, ultimoHash }; },
    DEPOSITI_MAX
  };
}

module.exports = {
  createDepositiStore,
  generaCid,
  generaCidLotto,
  sha256hex,
  NOME_MAX,
  PDF_MAX_BYTES,
  DEPOSITI_MAX,
  DEPOSITI_MAX_TOT
};
