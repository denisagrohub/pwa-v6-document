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
      nome: r.nome,
      sha256: r.sha256,
      depositatoAt: r.depositatoAt,
      dimensione: r.bytes ? r.bytes.length : Number(r.dimensione) || 0,
      tsa: r.tsa ? { ok: r.tsa.ok === true, at: r.tsa.at, tsaUrl: r.tsa.tsaUrl || null, reason: r.tsa.ok ? null : r.tsa.reason || null } : { ok: false, reason: 'in-attesa' },
      catena: r.catena || null
    };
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

  function tsaPredefinito() {
    return async (dataBytes) => {
      const tsa = require('./app-tsa.js');
      if (!tsa.urlTsa()) return { ok: false, reason: 'non-configurato' };
      return await tsa.richiediTimestamp(dataBytes);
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
        ? { ok: true, at: new Date(now()).toISOString().replace('T', ' ').slice(0, 19) + 'Z', tsaUrl: esito.tsaUrl || null, tsr: Buffer.from(esito.tsr).toString('base64') }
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

  /* Certificato PDF del deposito: una pagina A4 con i dati del sigillo. */
  async function certificato(id) {
    const rec = get(id);
    if (!rec) return null;
    const pdfLib = require('pdf-lib');
    const doc = await pdfLib.PDFDocument.create();
    const helv = await doc.embedFont(pdfLib.StandardFonts.Helvetica);
    const bold = await doc.embedFont(pdfLib.StandardFonts.HelveticaBold);
    const W = 595.28, H = 841.89, M = 48;
    const NAVY = pdfLib.rgb(0.051, 0.137, 0.278);
    const GOLD = pdfLib.rgb(0.788, 0.541, 0.235);
    const INK = pdfLib.rgb(0.106, 0.122, 0.114);
    const MUTED = pdfLib.rgb(0.42, 0.478, 0.451);
    const page = doc.addPage([W, H]);
    const tw = (t, s, f) => (f || helv).widthOfTextAtSize(String(t), s);
    const pulito = (t) => String(t || '').replace(/[^\x20-\x7E]/g, '?');
    let y = H - M;

    page.drawText('V6 SIGN', { x: M, y: y - 14, size: 12, font: bold, color: NAVY });
    page.drawText('CERTIFICATO DI DEPOSITO N. ' + rec.cid, { x: W - M - tw('CERTIFICATO DI DEPOSITO N. ' + rec.cid, 9, bold), y: y - 12, size: 9, font: bold, color: NAVY });
    y -= 34;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.2, color: NAVY });
    y -= 24;
    page.drawText('Attestazione di esistenza, integrita\' e data certa', { x: M, y, size: 14, font: bold, color: NAVY });
    y -= 14;
    page.drawText('Emesso il ' + rec.depositatoAt + ' (UTC) dal sistema V6 Sign', { x: M, y, size: 8.5, color: MUTED });
    y -= 26;

    const kv = (k, v, small) => {
      page.drawText(pulito(k), { x: M, y, size: 8, font: bold, color: INK });
      page.drawText(pulito(v).slice(0, 110), { x: M + 130, y, size: small ? 7.4 : 8.5, color: INK });
      y -= small ? 12 : 16;
    };
    kv('Documento', rec.nome);
    kv('Depositato da', rec.azienda || rec.tenant);
    kv('Dimensione', rec.bytes ? rec.bytes.length + ' byte' : (Number(rec.dimensione) || 0) + ' byte');
    kv('Impronta SHA-256', rec.sha256, true);
    y -= 6;

    page.drawText('DATA CERTA', { x: M, y, size: 8, font: bold, color: NAVY });
    y -= 14;
    kv('Registrato il', rec.depositatoAt);
    if (rec.tsa && rec.tsa.ok) {
      kv('Marca temporale', 'RFC 3161 confermata da ' + (rec.tsa.tsaUrl || 'gestore TSA') + ' il ' + rec.tsa.at, true);
    } else {
      kv('Marca temporale', 'Non disponibile' + (rec.tsa && rec.tsa.reason ? ' (' + rec.tsa.reason + ')' : '') + ': la data resta quella del registro V6', true);
    }
    y -= 6;

    page.drawText('CATENA DI HASH DEI DEPOSITI', { x: M, y, size: 8, font: bold, color: NAVY });
    y -= 14;
    kv('Ingresso precedente', rec.catena && rec.catena.prev ? rec.catena.prev : '(primo deposito della catena)', true);
    kv('Ingresso del deposito', rec.catena ? rec.catena.entry : '-', true);
    y -= 6;

    page.drawText('COME VERIFICARE', { x: M, y, size: 8, font: bold, color: NAVY });
    y -= 14;
    const verifica = [
      '1. Calcolare l\u2019hash SHA-256 del documento ricevuto.',
      '2. Confrontarlo con l\u2019impronta riportata sopra: coincidente = il documento',
      '   \u00e8 esattamente quello depositato, non modificato da allora.',
      '3. Il token TSA conservato in registro e\' verificabile con',
      '   "openssl ts -verify -data documento -in risposta.tsr -CAfile ca.pem".'
    ];
    for (const ln of verifica) {
      page.drawText(pulito(ln), { x: M, y, size: 7.6, color: INK });
      y -= 11;
    }
    y -= 10;

    const note = [
      'Il presente certificato attesta che il documento con l\u2019impronta indicata esisteva',
      'in data certa presso V6 Sign e che ogni modifica successiva al contenuto e\'',
      'rilevabile ricalcolando l\u2019hash. NON attesta l\u2019autenticita\' delle firme eventualmente',
      'apposte a penna sul documento, ne\' la veridicita\' del contenuto.',
      'Copie verificabili e il registro a catena di hash sono conservati da V6 Sign.'
    ];
    const boxH = note.length * 11 + 14;
    page.drawRectangle({ x: M, y: y - boxH + 8, width: W - M * 2, height: boxH, borderColor: GOLD, borderWidth: 1, color: pdfLib.rgb(0.996, 0.973, 0.929) });
    let ly = y - 4;
    for (const ln of note) {
      page.drawText(pulito(ln), { x: M + 8, y: ly, size: 7.4, color: INK });
      ly -= 11;
    }
    return Buffer.from(await doc.save());
  }

  function serialize() {
    return depositi.map((r) => ({
      id: r.id,
      cid: r.cid,
      tenant: r.tenant,
      azienda: r.azienda,
      nome: r.nome,
      sha256: r.sha256,
      dimensione: r.bytes ? r.bytes.length : 0,
      bytes: r.bytes ? r.bytes.toString('base64') : null,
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
        tenant: String(raw.tenant || ''),
        azienda: String(raw.azienda || ''),
        nome: pulisciNome(raw.nome),
        sha256: String(raw.sha256 || ''),
        bytes: raw.bytes ? Buffer.from(String(raw.bytes), 'base64') : null,
        dimensione: Number(raw.dimensione) || 0,
        depositatoAt: String(raw.depositatoAt || ''),
        at: Number(raw.at) || now(),
        tsa: raw.tsa && typeof raw.tsa === 'object' ? raw.tsa : null,
        catena: raw.catena && typeof raw.catena === 'object' ? raw.catena : null
      });
    }
  }

  return {
    crea,
    ancoraTsa,
    lista,
    get,
    documento,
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
  sha256hex,
  NOME_MAX,
  PDF_MAX_BYTES,
  DEPOSITI_MAX,
  DEPOSITI_MAX_TOT
};
