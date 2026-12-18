/* Parser del CSV «Lista Movimenti» della Piattaforma cessione crediti
 * (Agenzia delle Entrrate). E\u2019 la storia completa delle cessioni del
 * cassetto: una riga per movimento, con cedente, cessionario, codice
 * tributo, anno di riferimento, importo, stato ed esito della
 * accettazione. Il file esportato dal portale ha 5-6 righe di filtro prima
 * dell\u2019intestazione, separatore «;», campi tra virgolette con spazi di
 * riempimento, importi in formato italiano e fine riga CRLF: qui si
 * ripulisce tutto e si estraggono i movimenti con le aggregazioni per
 * codice tributo, anno, stato e cedente. Il parser PROPONE: la conferma
 * resta all\u2019operatore. */
'use strict';

const ANNO_MIN = 2020;
const ANNO_MAX = 2035;

/* Codice fiscale persona fisica: 6 lettere, 2 cifre, lettera, 2 cifre,
 * lettera, 3 lettere. Il cedente del CSV e\u2019 un cond\u00f2mino: e\u2019 la
 * chiave con cui il sistema abbina i crediti ai cantieri (le comunicazioni
 * di opzione nelle pratiche portano lo stesso CF). */
const CF_RE = /^[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]$/;

function cfValido(s) {
  return CF_RE.test(String(s || '').trim().toUpperCase());
}

function pulisciCampo(s) {
  return String(s == null ? '' : s).replace(/^"|"$/g, '').replace(/""/g, '"').trim();
}

function normalizzaHeader(s) {
  return pulisciCampo(s).toLowerCase().replace(/[\u2019']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function importoDa(s) {
  const t = pulisciCampo(s);
  if (!t) return null;
  if (!/^-?\d{1,3}(?:\.\d{3})*,\d{2}$/.test(t) && !/^-?\d+,\d{2}$/.test(t)) return null;
  return Number(t.replace(/\./g, '').replace(',', '.'));
}

function annoDa(s) {
  const t = pulisciCampo(s);
  if (!/^\d{4}$/.test(t)) return null;
  const y = Number(t);
  return y >= ANNO_MIN && y <= ANNO_MAX ? y : null;
}

/* Una riga CSV con separatore «;» e campi tra virgolette: si spegne su
 * fine riga solo fuori dalle virgolette. */
function spezzaRiga(linea) {
  const campi = [];
  let cur = '';
  let traVirgolette = false;
  for (let i = 0; i < linea.length; i++) {
    const c = linea[i];
    if (traVirgolette) {
      if (c === '"' && linea[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') traVirgolette = false;
      else cur += c;
    } else if (c === '"') traVirgolette = true;
    else if (c === ';') { campi.push(cur); cur = ''; }
    else cur += c;
  }
  campi.push(cur);
  return campi;
}

/* Le righe di filtro prima dell\u2019intestazione («Stato: accettati»,
 * «Tributo: 7719»): vanno nel report, perche\u2019 dicono cosa il portale
 * ha GIU\u0300 escluso dal file. */
function filtriDa(righePreambolo) {
  const filtri = [];
  for (const r of righePreambolo) {
    const m = /^\s*"?([A-Za-z][^:"]*):\s*(.+?)\s*"?;?\s*$/.exec(r);
    if (m) filtri.push({ chiave: pulisciCampo(m[1]), valore: pulisciCampo(m[2]) });
    else if (pulisciCampo(r)) filtri.push({ chiave: null, valore: pulisciCampo(r) });
  }
  return filtri;
}

/* La direzione del movimento decide il disponibile: entra solo cio\u00e8
 * che l'azienda ha acquisito e non ha ancora consumato. Cessione in
 * uscita (cedente = azienda), utilizzo in compensazione, credito
 * sospeso o rifiutato NON sono vendibili. */
const UTILIZZO_RE = /UTILIZZ|COMPENSAZ/i;

function classificaMovimento(m, aziendaCf) {
  const stato = String(m.stato || '').toUpperCase();
  if (stato.includes('RIFIUT')) return 'rifiutato';
  if (UTILIZZO_RE.test(String(m.tipoAgevolazione || '')) || stato.includes('UTILIZZ')) return 'utilizzo';
  if (aziendaCf && m.cedente && m.cedente === aziendaCf) return 'cessione-uscita';
  if (stato.includes('SOSPES') || stato.includes('BLOCCAT')) return 'sospeso';
  if (stato.includes('ATTESA')) return 'in-attesa';
  if (!stato || stato === 'ACCETTATO') return 'entrata';
  return 'altro';
}

/* L'azienda e\u00e8 il cessionario delle prime cessioni: il cassetto e\u00e8
 * suo. Lo si deduce dal CSV (il cessionario piu\u00f9 frequente tra le
 * righe «Prima cessione: SI»), cosi\u00ec le cessioni in uscita che
 * arriveranno in un export piu\u00f9 completo vengono riconosciute. */
function inferAziendaCf(movimenti) {
  const conteggio = new Map();
  for (const m of movimenti) {
    if (String(m.primaCessione || '').toUpperCase() !== 'SI') continue;
    const cz = String(m.cessionario || '').trim();
    if (!cz) continue;
    conteggio.set(cz, (conteggio.get(cz) || 0) + 1);
  }
  let migliore = null;
  let n = 0;
  for (const [cz, k] of conteggio) if (k > n) { migliore = cz; n = k; }
  return migliore;
}

const COLONNE_OBBLIGATORIE = [
  'id registrazione', 'cedente', 'cessionario', 'codice tributo',
  'anno riferimento', 'importo', 'stato', 'codice identificativo univoco'
];

function parsaListaMovimentiCsv(bytes) {
  const testo = Buffer.isBuffer(bytes) ? bytes.toString('utf8').replace(/^\uFEFF/, '') : String(bytes || '');
  const righe = testo.split(/\r\n|\r|\n/);
  const idxHeader = righe.findIndex((r) => normalizzaHeader(r).startsWith('id registrazione'));
  if (idxHeader < 0) {
    return { ok: false, error: 'Intestazione «ID registrazione» non trovata: il file non e\u2019 una Lista Movimenti della Piattaforma cessione crediti' };
  }
  const filtri = filtriDa(righe.slice(0, idxHeader));
  const header = spezzaRiga(righe[idxHeader]).map(normalizzaHeader);
  const mancanti = COLONNE_OBBLIGATORIE.filter((c) => !header.includes(c));
  if (mancanti.length) {
    return { ok: false, error: 'Colonne mancanti nel CSV: ' + mancanti.join(', ') };
  }
  const col = (nome) => header.indexOf(nome);

  const iId = col('id registrazione');
  const iCed = col('cedente');
  const iCes = col('cessionario');
  const iTipo = col('tipo agevolazione');
  const iTrib = col('codice tributo');
  const iAnno = col('anno riferimento');
  const iImp = col('importo');
  const iDataCes = col('data cessione');
  const iStato = col('stato');
  const iPrima = col('prima cessione');
  const iCedib = col('cedibilita');
  const iCid = col('codice identificativo univoco');

  const movimenti = [];
  const controlli = [];
  const stati = new Set(['ACCETTATO', 'RIFIUTATO', 'IN ATTESA']);
  const visti = new Set();
  let righeScartate = 0;

  for (let i = idxHeader + 1; i < righe.length; i++) {
    const linea = righe[i];
    if (!linea || !linea.trim()) continue;
    const c = spezzaRiga(linea);
    if (!pulisciCampo(c[iId])) { righeScartate++; continue; }
    const tributo = pulisciCampo(c[iTrib]).replace(/\D/g, '');
    const anno = annoDa(c[iAnno]);
    const importo = importoDa(c[iImp]);
    const stato = pulisciCampo(c[iStato]).toUpperCase();
    const cid = pulisciCampo(c[iCid]);
    const chiave = pulisciCampo(c[iId]) + '|' + cid;
    if (visti.has(chiave)) {
      controlli.push('Riga ' + (i - idxHeader) + ': movimento duplicato (ID ' + pulisciCampo(c[iId]) + '), scartato.');
      continue;
    }
    visti.add(chiave);
    const mov = {
      idRegistrazione: pulisciCampo(c[iId]),
      cedente: pulisciCampo(c[iCed]),
      cessionario: pulisciCampo(c[iCes]),
      tipoAgevolazione: pulisciCampo(c[iTipo]),
      codiceTributo: tributo || null,
      anno,
      importo,
      dataCessione: pulisciCampo(c[iDataCes]) || null,
      stato: stato || null,
      primaCessione: pulisciCampo(c[iPrima]) || null,
      cedibilita: pulisciCampo(c[iCedib]) || null,
      cid: cid || null
    };
    if (importo === null) controlli.push('Riga ' + (i - idxHeader) + ': importo non leggibile («' + pulisciCampo(c[iImp]) + '»), movimento tenuto con importo null.');
    if (anno === null) controlli.push('Riga ' + (i - idxHeader) + ': anno di riferimento non valido («' + pulisciCampo(c[iAnno]) + '»), da controllare.');
    if (stato && !stati.has(stato)) controlli.push('Riga ' + (i - idxHeader) + ': stato inatteso «' + stato + '», da controllare.');
    if (!cid) controlli.push('Riga ' + (i - idxHeader) + ': codice identificativo univoco mancante, riconciliazione col cassetto non garantita.');
    if (mov.cedente && !cfValido(mov.cedente)) controlli.push('Riga ' + (i - idxHeader) + ': cedente «' + mov.cedente + '» non e\u2019 un codice fiscale valido, abbinamento ai cantieri impossibile.');
    movimenti.push(mov);
  }

  const aziendaCf = inferAziendaCf(movimenti);
  for (const m of movimenti) m.tipo = classificaMovimento(m, aziendaCf);
  const agg = aggregaMovimenti(movimenti, aziendaCf);
  return {
    ok: movimenti.length > 0,
    filtri,
    movimenti,
    controlli,
    righeScartate,
    aggregato: agg,
    error: movimenti.length === 0 ? 'Nessun movimento nel CSV' : null
  };
}

/* Aggregazioni: la chiave operativa e\u2019 (codice tributo, anno) per la
 * riconciliazione col cassetto e con le quote delle pratiche; per stato e
 * cedente servono al quadro d\u2019insieme e al controllo dei filtri. Con la
 * classificazione dei movimenti ogni riga porta anche il DISPONIBILE
 * ALLA VENDITA: l'entrata non ancora consumata (cessione in uscita,
 * utilizzo) e non bloccata (sospeso, in attesa, rifiutato). */
function aggregaMovimenti(movimenti, aziendaCf) {
  const az = aziendaCf || inferAziendaCf(movimenti);
  const perCodiceAnno = new Map();
  const perStato = new Map();
  const perCedente = new Map();
  const perCedenteAnno = new Map();
  const cessionari = new Map();
  const perCodice = new Map();
  const consumato = { ceduto: 0, utilizzato: 0, sospeso: 0, inAttesa: 0, rifiutato: 0, altro: 0 };
  const consumoPerCodiceAnno = new Map();
  let totale = 0;
  let disponibile = 0;
  const BUCKET = { 'cessione-uscita': 'ceduto', utilizzo: 'utilizzato', sospeso: 'sospeso', 'in-attesa': 'inAttesa', rifiutato: 'rifiutato', altro: 'altro' };
  for (const m of movimenti) {
    const imp = m.importo || 0;
    const tipo = m.tipo || classificaMovimento(m, az);
    totale += imp;
    if (tipo === 'entrata') disponibile = Number((disponibile + imp).toFixed(2));
    else if (BUCKET[tipo]) consumato[BUCKET[tipo]] = Number((consumato[BUCKET[tipo]] + imp).toFixed(2));
    if ((tipo === 'cessione-uscita' || tipo === 'utilizzo') && m.codiceTributo && m.anno != null) {
      const kb = m.codiceTributo + '|' + m.anno;
      if (!consumoPerCodiceAnno.has(kb)) consumoPerCodiceAnno.set(kb, { ceduto: 0, utilizzato: 0 });
      const rb = consumoPerCodiceAnno.get(kb);
      if (tipo === 'cessione-uscita') rb.ceduto = Number((rb.ceduto + imp).toFixed(2));
      else rb.utilizzato = Number((rb.utilizzato + imp).toFixed(2));
    }
    if (m.anno != null) {
      const ka = m.codiceTributo + '|' + m.anno;
      if (!perCodiceAnno.has(ka)) perCodiceAnno.set(ka, { codiceTributo: m.codiceTributo, anno: m.anno, importo: 0, movimenti: 0, disponibile: 0 });
      const ra = perCodiceAnno.get(ka);
      ra.importo = Number((ra.importo + imp).toFixed(2));
      ra.movimenti += 1;
      if (tipo === 'entrata') ra.disponibile = Number((ra.disponibile + imp).toFixed(2));
    }
    const ks = m.stato || 'non indicato';
    if (!perStato.has(ks)) perStato.set(ks, { stato: ks, importo: 0, movimenti: 0 });
    const rs = perStato.get(ks);
    rs.importo = Number((rs.importo + imp).toFixed(2));
    rs.movimenti += 1;
    if (m.cedente) {
      if (!perCedente.has(m.cedente)) perCedente.set(m.cedente, { cedente: m.cedente, importo: 0, movimenti: 0, disponibile: 0, ceduto: 0, utilizzato: 0, sospeso: 0 });
      const rc = perCedente.get(m.cedente);
      rc.importo = Number((rc.importo + imp).toFixed(2));
      rc.movimenti += 1;
      if (tipo === 'entrata') rc.disponibile = Number((rc.disponibile + imp).toFixed(2));
      else if (tipo === 'cessione-uscita') rc.ceduto = Number((rc.ceduto + imp).toFixed(2));
      else if (tipo === 'utilizzo') rc.utilizzato = Number((rc.utilizzato + imp).toFixed(2));
      else if (tipo === 'sospeso') rc.sospeso = Number((rc.sospeso + imp).toFixed(2));
      if (m.anno != null) {
        const kc = m.cedente + '|' + (m.codiceTributo || '') + '|' + m.anno;
        if (!perCedenteAnno.has(kc)) perCedenteAnno.set(kc, { cedente: m.cedente, codiceTributo: m.codiceTributo, anno: m.anno, importo: 0, movimenti: 0, disponibile: 0, ceduto: 0, utilizzato: 0, sospeso: 0 });
        const rq = perCedenteAnno.get(kc);
        rq.importo = Number((rq.importo + imp).toFixed(2));
        rq.movimenti += 1;
        if (tipo === 'entrata') rq.disponibile = Number((rq.disponibile + imp).toFixed(2));
        else if (tipo === 'cessione-uscita') rq.ceduto = Number((rq.ceduto + imp).toFixed(2));
        else if (tipo === 'utilizzo') rq.utilizzato = Number((rq.utilizzato + imp).toFixed(2));
        else if (tipo === 'sospeso') rq.sospeso = Number((rq.sospeso + imp).toFixed(2));
      }
    }
    if (m.cessionario) {
      if (!cessionari.has(m.cessionario)) cessionari.set(m.cessionario, { cessionario: m.cessionario, importo: 0, movimenti: 0 });
      const rz = cessionari.get(m.cessionario);
      rz.importo = Number((rz.importo + imp).toFixed(2));
      rz.movimenti += 1;
    }
    if (m.codiceTributo) {
      if (!perCodice.has(m.codiceTributo)) perCodice.set(m.codiceTributo, { codiceTributo: m.codiceTributo, importo: 0, movimenti: 0 });
      const rt = perCodice.get(m.codiceTributo);
      rt.importo = Number((rt.importo + imp).toFixed(2));
      rt.movimenti += 1;
    }
  }
  /* Il consumo (cessione verso terzi, utilizzo) non porta il codice del
   * cond\u00f2mino d'origine: lo si ripartisce pro-rata tra i cedenti del
   * codice tributo e anno, in proporzione alle loro entrate. Cosi\u00ec la
   * somma dei disponibili per cedente torna col disponibile globale e
   * nessun cantiere risulta sopravvalutato. */
  for (const r of perCodiceAnno.values()) {
    const kb = r.codiceTributo + '|' + r.anno;
    const cb = consumoPerCodiceAnno.get(kb) || { ceduto: 0, utilizzato: 0 };
    r.disponibile = Math.max(0, Number((r.disponibile - cb.ceduto - cb.utilizzato).toFixed(2)));
  }
  for (const r of perCedenteAnno.values()) {
    if (!(r.disponibile > 0) || r.anno == null) continue;
    const kb = (r.codiceTributo || '') + '|' + r.anno;
    const cb = consumoPerCodiceAnno.get(kb);
    if (!cb || (!cb.ceduto && !cb.utilizzato)) continue;
    const entrateBucket = (perCodiceAnno.get(kb) || {}).disponibile;
    if (entrateBucket == null) continue;
    const entrateLord = entrateBucket + cb.ceduto + cb.utilizzato;
    if (entrateLord <= 0) continue;
    const dispBucket = Math.max(0, entrateLord - cb.ceduto - cb.utilizzato);
    r.disponibile = Math.max(0, Number((r.disponibile * dispBucket / entrateLord).toFixed(2)));
  }
  const dispPerCedente = new Map();
  for (const r of perCedenteAnno.values()) {
    dispPerCedente.set(r.cedente, Number((((dispPerCedente.get(r.cedente) || 0) + (r.disponibile || 0))).toFixed(2)));
  }
  for (const r of perCedente.values()) {
    if (dispPerCedente.has(r.cedente)) r.disponibile = dispPerCedente.get(r.cedente);
  }
  disponibile = Math.max(0, Number((disponibile - consumato.ceduto - consumato.utilizzato).toFixed(2)));
  const ordina = (a, b) => (a.codiceTributo || '').localeCompare(b.codiceTributo || '') || (a.anno || 0) - (b.anno || 0);
  return {
    totale: Number(totale.toFixed(2)),
    disponibile: disponibile,
    consumato,
    aziendaCf: az || null,
    movimenti: movimenti.length,
    perCodiceAnno: Array.from(perCodiceAnno.values()).sort(ordina),
    perCodice: Array.from(perCodice.values()).sort((a, b) => a.codiceTributo.localeCompare(b.codiceTributo)),
    perStato: Array.from(perStato.values()).sort((a, b) => b.importo - a.importo),
    perCedente: Array.from(perCedente.values()).sort((a, b) => b.importo - a.importo),
    perCedenteAnno: Array.from(perCedenteAnno.values()).sort((a, b) => a.cedente.localeCompare(b.cedente) || a.anno - b.anno),
    cessionari: Array.from(cessionari.values()).sort((a, b) => b.importo - a.importo)
  };
}

/* Riconciliazione CSV (acquisti accettati: com\u2019e\u2019 entrato il credito
 * nel cassetto) contro il PDF del cassetto (ricevuti accettati per codice
 * e anno). Ogni scostamento e\u2019 un\u2019anomalia da spiegare: o il CSV
 * ha filtri che escludono movimenti, o il PDF non e\u2019 aggiornato, o
 * manca un codice tributo. */
function riconciliaConCassettoPdf(aggregatoCsv, sezioniPdf) {
  const scostamenti = [];
  const pdfPerCodice = new Map();
  for (const sez of sezioniPdf || []) {
    for (const r of sez.righe || []) {
      const ka = sez.codiceTributo + '|' + r.anno;
      const prev = pdfPerCodice.get(ka) || { codiceTributo: sez.codiceTributo, anno: r.anno, accettati: 0 };
      prev.accettati = Number((prev.accettati + (r.creditiRicevuti.accettati || 0)).toFixed(2));
      pdfPerCodice.set(ka, prev);
    }
  }
  const chiavi = new Set(Array.from(pdfPerCodice.keys()).concat((aggregatoCsv.perCodiceAnno || []).map((r) => r.codiceTributo + '|' + r.anno)));
  for (const ka of Array.from(chiavi).sort()) {
    const csv = (aggregatoCsv.perCodiceAnno || []).find((r) => r.codiceTributo + '|' + r.anno === ka) || null;
    const pdf = pdfPerCodice.get(ka) || null;
    const csvImp = csv ? csv.importo : 0;
    const pdfImp = pdf ? pdf.accettati : 0;
    if (Math.abs(csvImp - pdfImp) > 0.02) {
      scostamenti.push({
        codiceTributo: csv ? csv.codiceTributo : pdf.codiceTributo,
        anno: csv ? csv.anno : pdf.anno,
        csv: csvImp,
        pdf: pdfImp,
        scostamento: Number((csvImp - pdfImp).toFixed(2)),
        spiegazione: !csv ? 'Movimenti non presenti nel CSV (verifica i filtri dell\u2019export)' : !pdf ? 'Anno assente nel PDF del cassetto (PDF non aggiornato o sezione mancante)' : 'Somma movimenti CSV diversa dai ricevuti accettati del PDF'
      });
    }
  }
  return { ok: true, scostamenti, riconciliato: scostamenti.length === 0 };
}

module.exports = { parsaListaMovimentiCsv, aggregaMovimenti, riconciliaConCassettoPdf, classificaMovimento, inferAziendaCf, importoDa, annoDa, spezzaRiga, cfValido };
