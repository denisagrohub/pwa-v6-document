/* V6crediti — pratiche di credito cedibile con checklist documentale
 * certificata (add-on). La TIPOLOGIA e' un TEMPLATE: definisce la checklist
 * (voci con obbligatorieta', criticita', validita', cardinalita', condizioni)
 * e i campi specifici; aggiungere una tipologia = aggiungere un template.
 * Ogni voce si collega a un file di una SPEDIZIONE CERTIFICATA (vedi
 * app-spedizioni.js): nome, SHA-256 e CID V6X- restano nella voce, cosi'
 * ogni documento della pratica ha impronta SHA-256 e CID di integrità.
 * La SCHEDA CEDENTE (KYC aziendale: visure, bilanci, DURC...) e' separata e
 * condivisa tra tutte le pratiche del tenant: si verifica una volta. */

/* Voci della scheda cedente (KYC di controparte, comune a tutte le tipologie
 * di credito): documenti societari, economico-finanziari, bancari e legali.
 * validitaGiorni: le visure e il DURC scadono e tornano da richiedere. */
const KYC_CEDENTE = [
  { codice: 'kyc-visura', titolo: 'Visura camerale storica (non piu\u2019 vecchia di 3 mesi)', sezione: 'Societaria', obbligatoria: true, critica: true, validitaGiorni: 90 },
  { codice: 'kyc-statuto', titolo: 'Atto costitutivo e statuto', sezione: 'Societaria', obbligatoria: true, critica: true },
  { codice: 'kyc-identita', titolo: 'Documento di identita\u2019 e tessera sanitaria del legale rappresentante e dei soci (1 PDF per ciascun soggetto)', sezione: 'Societaria', obbligatoria: true, critica: true, multipla: true },
  { codice: 'kyc-presentazione', titolo: 'Presentazione aziendale (sito web o brochure)', sezione: 'Societaria', obbligatoria: false },
  { codice: 'kyc-bilanci', titolo: 'Bilanci depositati (ultimi due esercizi) ed eventuale provvisorio', sezione: 'Economico-finanziaria', obbligatoria: true, critica: true, multipla: true },
  { codice: 'kyc-centrale-rischi', titolo: 'Centrale dei Rischi di Banca d\u2019Italia', sezione: 'Economico-finanziaria', obbligatoria: true, critica: false, validitaGiorni: 90 },
  { codice: 'kyc-estratto-ruolo', titolo: 'Estratto di ruolo Agenzia delle Entrate', sezione: 'Economico-finanziaria', obbligatoria: true, critica: false, validitaGiorni: 90 },
  { codice: 'kyc-protesti', titolo: 'Visura protesti', sezione: 'Economico-finanziaria', obbligatoria: true, critica: false, validitaGiorni: 90 },
  { codice: 'kyc-insolvenze', titolo: 'Procedure concorsuali e fallimenti del cedente (registro imprese, Gazzetta Ufficiale)', sezione: 'Legale e certificazioni', obbligatoria: true, critica: true, validitaGiorni: 90 },
  { codice: 'kyc-sequestri', titolo: 'Sequestri e pignoramenti registrati a carico del cedente', sezione: 'Legale e certificazioni', obbligatoria: true, critica: true, validitaGiorni: 90 },
  { codice: 'kyc-dipendenti', titolo: 'Dichiarazione su carta intestata del numero dei dipendenti', sezione: 'Economico-finanziaria', obbligatoria: false },
  { codice: 'kyc-banche-iban', titolo: 'Elenco degli istituti di credito con IBAN per eventuali accrediti (firmato su carta intestata)', sezione: 'Bancaria', obbligatoria: true, critica: true },
  { codice: 'kyc-cassetto-fiscale', titolo: 'Cassetto fiscale in PDF (Monitoraggio crediti tracciabili, residuo cedibile)', sezione: 'Bancaria', obbligatoria: true, critica: true, validitaGiorni: 90 },
  { codice: 'kyc-cassetto-csv', titolo: 'Cassetto fiscale estratto in CSV (Lista Movimenti Agenzia delle Entrate, storia completa delle cessioni)', sezione: 'Bancaria', obbligatoria: true, critica: true },
  { codice: 'kyc-durc', titolo: 'DURC in corso di validita\u2019', sezione: 'Legale e certificazioni', obbligatoria: true, critica: false, validitaGiorni: 60 },
  { codice: 'kyc-enea', titolo: 'Asseverazioni ENEA', sezione: 'Legale e certificazioni', obbligatoria: false, multipla: true },
  { codice: 'kyc-asseverazione-fiscale', titolo: 'Asseverazione fiscale', sezione: 'Legale e certificazioni', obbligatoria: false },
  { codice: 'kyc-polizze-as', titolo: 'Polizze dei professionisti asseveratori (geometra, commercialista)', sezione: 'Legale e certificazioni', obbligatoria: false, multipla: true },
  { codice: 'kyc-extra', titolo: 'Documentazione aggiuntiva del cedente', sezione: 'Legale e certificazioni', obbligatoria: false, multipla: true }
];

/* Template superbonus110: documentazione edilizia, fiscale, tracciabilita'
 * e titolarita' (ai sensi del comma 6-bis DL 34/2020 come modificato dal
 * DL 11/2023). condizione: la voce e' attiva solo se la pratica ha quel
 * campo con quel valore (multiutenza, sottotipologia). */
/* ── Analisi automatica dei documenti ────────────────────────────────
 * Riconosce la tipologia dal nome del file e PROPONE l'associazione alla
 * voce giusta della checklist o del KYC. L'esito resta sempre in mano
 * all'operatore: il sistema collega, l'operatore conferma. */
const PATTERN_FILE = [
  /* Crediti IVA e Industria 5.0: pattern specifici prima dei generici,
   * cosi' «visura catastale» non finisce sulla visura camerala e viceversa. */
  /* Garanzie d\u2019Origine: prima dei generici, cosi' i file del registro
   * GSE non finiscono sulle voci fiscali o sulle visure. */
  { parole: ['registro go', 'registro-gse', 'garanzia origine', 'garanzie origine'], voci: ['go-registro-gse'], kyc: [] },
  { parole: ['movimenti go', 'estratto movimenti', 'go annullate', 'go cedute'], voci: ['go-titolarita'], kyc: [] },
  { parole: ['dati impianto', 'impianto rinnovabile', 'attestato immissione', 'pod impianto'], voci: ['go-impianto'], kyc: [] },
  { parole: ['cessione go', 'contratto go', 'contratto cessione go'], voci: ['go-contratto'], kyc: [] },
  { parole: ['opzione iva', 'iva opzione', 'opzione cessione iva'], voci: ['iva-opzione-ae'], kyc: [] },
  { parole: ['riscontro iva', 'crediti iva', 'credito iva'], voci: ['iva-evidenza-credito'], kyc: [] },
  { parole: ['visto iva', 'conformita iva'], voci: ['iva-visto-conformita'], kyc: [] },
  { parole: ['visura catastale', 'catastale'], voci: ['iva-visura-catastale'], kyc: [] },
  { parole: ['atto di provenienza', 'rogito', 'titolarita immobile'], voci: ['iva-titolarita'], kyc: [] },
  { parole: ['accesso al beneficio', 'impresa in un giorno', 'accesso beneficio'], voci: ['i5-accesso-beneficio'], kyc: [] },
  { parole: ['consumi energetici', 'relazione consumi'], voci: ['i5-relazione-consumi'], kyc: [] },
  { parole: ['ordine di acquisto', 'ordini di acquisto', 'ordine acquisto'], voci: ['i5-ordini-acquisto'], kyc: [] },
  { parole: ['collaudo', 'marcatura ce', 'cespiti'], voci: ['i5-dotazione-beni'], kyc: [] },
  { parole: ['integrita aziendale', 'integrita'], voci: ['i5-integrita-aziendale'], kyc: [] },
  { parole: ['camerala'], voci: ['i5-visura-camerala'], kyc: [] },
  { parole: ['visura', 'catasto'], voci: ['sb-visura-pre', 'sb-visura-post'], kyc: ['kyc-visura'] },
  { parole: ['statuto', 'atto costitutivo', 'costitutivo'], voci: [], kyc: ['kyc-statuto'] },
  { parole: ['identita', 'tessera', 'carta d identita'], voci: ['sb-identita-parti'], kyc: ['kyc-identita'] },
  { parole: ['bilancio'], voci: [], kyc: ['kyc-bilanci'] },
  { parole: ['centrale rischi', 'rischi'], voci: [], kyc: ['kyc-centrale-rischi'] },
  { parole: ['estratto ruolo', 'ruolo'], voci: [], kyc: ['kyc-estratto-ruolo'] },
  { parole: ['protesti'], voci: [], kyc: ['kyc-protesti'] },
  { parole: ['durc'], voci: [], kyc: ['kyc-durc'] },
  { parole: ['enea'], voci: ['sb-as-tecnica'], kyc: ['kyc-enea'] },
  { parole: ['asseverazione fiscale', 'asseveraz fiscale'], voci: ['sb-as-fiscale'], kyc: ['kyc-asseverazione-fiscale'] },
  { parole: ['asseverazione', 'asseverazioni', 'asseveraz'], voci: ['sb-as-tecnica'], kyc: ['kyc-enea'] },
  { parole: ['ape'], voci: ['sb-ape-ante', 'sb-ape-post'], kyc: [] },
  { parole: ['comunicazione opzione', 'opzione sconto'], voci: ['sb-opzione-ae'], kyc: [] },
  { parole: ['bonifici', 'bonifico', 'bonifico istantaneo'], voci: ['sb-bonifici'], kyc: [] },
  { parole: ['bon'], voci: ['sb-bonifici'], kyc: [] },
  { parole: ['estratti conto pagamenti', 'estratto conto pagamenti'], voci: ['sb-bonifici'], kyc: [] },
  { parole: ['fatture', 'fattura'], voci: ['sb-fatture'], kyc: [] },
  { parole: ['ft'], voci: ['sb-fatture'], kyc: [] },
  { parole: ['contratto', 'appalto'], voci: ['sb-contratti'], kyc: ['kyc-banche-iban'] },
  { parole: ['ctr'], voci: ['sb-contratti'], kyc: ['kyc-banche-iban'] },
  { parole: ['conformita', 'visto'], voci: ['sb-visto-conformita'], kyc: [] },
  { parole: ['delibera', 'delibere'], voci: ['sb-delibera'], kyc: [] },
  { parole: ['millesimali'], voci: ['sb-millesimali'], kyc: [] },
  { parole: ['riparto'], voci: ['sb-piano-riparto'], kyc: [] },
  { parole: ['computo', 'computi metrici', 'estimativo'], voci: ['sb-computo-metrico'], kyc: [] },
  { parole: ['sal', 'stato avanzamento'], voci: ['sb-sal'], kyc: [] },
  { parole: ['opzione'], voci: ['sb-opzione-ae'], kyc: [] },
  { parole: ['cessione'], voci: ['sb-contratto-cessione'], kyc: [] },
  { parole: ['cila', 'scia', 'permesso di costruire', 'pdc', 'titolo edilizio'], voci: ['sb-titolo-edilizio'], kyc: [] },
  { parole: ['notoria', 'notorieta'], voci: ['sb-dich-notoria'], kyc: [] },
  { parole: ['notifica preliminare', 'notifica prel', 'inizio lavori', 'autocertificaz'], voci: ['sb-dich-notoria'], kyc: [] },
  { parole: ['agibilita', 'suap'], voci: ['sb-titolo-edilizio'], kyc: [] },
  { parole: ['docfa', 'variazione catastale', 'planimetria', 'elaborato planimetrico'], voci: ['iva-visura-catastale'], kyc: [] },
  { parole: ['millesimi', 'millesimale'], voci: ['sb-millesimali'], kyc: [] },
  { parole: ['direttore dei lavori', 'direttore lavori'], voci: ['sb-as-tecnica'], kyc: [] },
  { parole: ['proroga'], voci: ['sb-evidenza-credito'], kyc: [] },
  { parole: ['pec'], voci: ['sb-evidenza-credito'], kyc: [] },
  { parole: ['fine lavori', 'everienza', 'deposito finale'], voci: ['sb-fine-lavori'], kyc: [] },
  { parole: ['asl', 'spisal', 'notifica preventiva', 'ispettorato', 'dlgs 81'], voci: ['sb-notifica-asl'], kyc: [] },
  { parole: ['superbonus comunicazione', 'ricevuta di invio', 'ricevuta di accoglimento', 'ricevuta accoglimento'], voci: ['sb-opzione-ae'], kyc: [] },
  { parole: ['antiriciclaggio'], voci: ['sb-antiriciclaggio'], kyc: [] },
  { parole: ['liquidazione', 'protocollo', 'provvedimento'], voci: ['sb-evidenza-credito', 'sb-titolo-titolarita'], kyc: [] },
  { parole: ['cassetto fiscale', 'cassetto'], voci: ['sb-cassetto-fiscale'], kyc: ['kyc-cassetto-fiscale', 'kyc-cassetto-csv'] },
  { parole: ['lista movimenti'], voci: [], kyc: ['kyc-cassetto-csv'] },
  { parole: ['dipendenti', 'organico'], voci: [], kyc: ['kyc-dipendenti'] },
  { parole: ['polizze', 'polizza'], voci: [], kyc: ['kyc-polizze-as'] },
  { parole: ['fideiussione'], voci: ['sb-fideiussione'], kyc: [] },
  { parole: ['relazione tecnica'], voci: ['sb-relazione-tecnica'], kyc: [] },
  { parole: ['iban', 'banche'], voci: [], kyc: ['kyc-banche-iban'] },
  { parole: ['presentazione', 'brochure', 'company profile'], voci: [], kyc: ['kyc-presentazione'] }
];

function normaNome(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ');
}

/* Le parole dei documenti non sono nomi di cantiere: «bonifici» in un'etichetta
 * non deve rubare i file bonifico alle pratiche vere, e il nome del cedente
 * (comune a tutte le pratiche) non instrada nulla. */
const PAROLE_DOCUMENTO = new Set(PATTERN_FILE.flatMap((p) => p.parole));
const PAROLE_GENERICHE = new Set(['superbonus', 'ecobonus', 'sismabonus', 'supersismabonus', 'barriere', 'fotovoltaico', 'industria', 'bonus', 'credito', 'crediti', 'pratica', 'pratiche', 'cantiere', 'cantieri', 'edilizia', 'impresa', 'azienda', 'cedente', 'documento', 'documenti', 'condominio', 'prova']);

function tokensCantiere(pratica) {
  const out = new Set();
  for (const t of normaNome(pratica && pratica.etichetta).split(' ')) {
    if (t.length < 4 || /^\d+$/.test(t) || PAROLE_DOCUMENTO.has(t) || PAROLE_GENERICHE.has(t)) continue;
    out.add(t);
  }
  return out;
}

/* Il termine compare come parola intera (o come prefisso condiviso di almeno
 * 6 lettere, per gli steli: "asseveraz" copre "asseverazione", "bilancio"
 * copre "bilanci"). I termini corti esigono la parola intera: "sal" non deve
 * piu' matchare dentro "SALAMONE" e propinare ogni file del cantiere come SAL. */
function termineIn(testoNorm, termine) {
  const pad = ' ' + testoNorm + ' ';
  if (termine.includes(' ')) return pad.includes(' ' + termine + ' ');
  if (pad.includes(' ' + termine + ' ')) return true;
  if (termine.length < 6) return false;
  return testoNorm.split(' ').some((t) => t.startsWith(termine) || (t.length >= 4 && termine.startsWith(t)));
}

function analizzaNome(nome) {
  const n = normaNome(nome);
  for (const pat of PATTERN_FILE) {
    if (!pat.parole.some((par) => termineIn(n, par))) continue;
    /* Stessa tipologia in versione ante e post (visura, APE): il nome del
     * file decide quale delle due voci viene proposta per prima. */
    let voci = pat.voci;
    /* Guardia ante/post: un file che dichiara «ante» (o «pre», o «iniz»
     * come «APE INIZ») nel nome non puo' coprire la voce «post»: «APE
     * ANTE.pdf.p7m» e' l'ante firmata, non la post, e la seconda scansione
     * della stessa APE iniziale non e' l'APE post. Il filtro resta solo se
     * lascia almeno una voce. */
    const postSolo = / post /.test(' ' + n + ' ');
    const anteSolo = / (pre|ante|iniz|iniziale) /.test(' ' + n + ' ');
    if (postSolo && pat.voci.some((c) => c.endsWith('-post'))) voci = pat.voci.filter((c) => c.endsWith('-post'));
    else if (anteSolo && pat.voci.some((c) => !c.endsWith('-post'))) voci = pat.voci.filter((c) => !c.endsWith('-post'));
    if (/( post | postimpegno )/.test(' ' + n + ' ')) {
      voci = voci.slice().sort((a, b) => (b.endsWith('-post') ? 1 : 0) - (a.endsWith('-post') ? 1 : 0));
    } else if (/( pre | ante | iniz | iniziale )/.test(' ' + n + ' ')) {
      voci = voci.slice().sort((a, b) => (a.endsWith('-post') ? 1 : 0) - (b.endsWith('-post') ? 1 : 0));
    }
    return voci === pat.voci ? pat : Object.assign({}, pat, { voci });
  }
  return null;
}

/* Firma digitale CAdES: «contratto.pdf.p7m» e' il gemello firmato di
 * «contratto.pdf» — l'analisi guarda il nome dentro la busta. */
function nomeSenzaFirma(nome) {
  return String(nome || '').replace(/\.p7m(\.pdf)?$/i, '');
}

/* Un documento «aperto» e' uno che l'analisi puo' davvero leggere: un PDF,
 * un'immagine, un testo. Un archivio (.zip/.rar) o una firma (.p7m) non
 * certifica una voce da sola: dentro l'archivio puo' esserci tutto o
 * niente, e il p7m va aperto col viewer. La voce resta «caricata» (documento
 * arrivato, esito da confermare) finche' non arriva un file aperto o
 * l'estrazione non tira fuori i documenti interni. */
const CHIUSO_RE = /\.(zip|rar|7z|tgz|gz|p7m|p7m\.pdf)$/i;
function fileAperto(nome) {
  return !CHIUSO_RE.test(String(nome || ''));
}

/* Stato della VOCE a sei livelli (specifica report v4): Verificato (esito ok
 * confermato da un operatore), Arrivato (file presente, esito da confermare),
 * Parziale (il file copre solo una parte della voce: es. il computo del solo
 * SAL 3), Difettoso (esito bloccante o da approfondire), Mancante (nessun
 * documento), Facoltativa (facoltativa non ricevuta). «Valido» per la
 * presenza: almeno un file APERTO (un .zip/.rar/.p7m da solo non certifica). */
const PARZIALE_RE = /\b(sal ?[0-9]|parziale|parte ?[0-9]|parz)\b/;
const DOCUMENTI_SEMPLICI = new Set(['sb-cassetto-fiscale', 'sb-identita-parti', 'sb-visura-pre', 'sb-visura-post', 'sb-ape-ante', 'sb-ape-post', 'iva-visura-catastale', 'i5-visura-camerala']);
/* Voci dove un file che cita «SAL n» o «parte n» copre solo una parte del
 * documento dovuto (il computo del solo SAL 3 non e' il computo estimativo). */
const VOCI_PARZIALI = new Set(['sb-computo-metrico', 'sb-contratti', 'sb-fatture', 'sb-visto-conformita', 'sb-as-tecnica', 'sb-as-fiscale', 'sb-relazione-tecnica']);
function statoVoceDi(item, v) {
  const files = (v && v.files) || [];
  if (!files.length) return { stato: item.obbligatoria ? 'mancante' : 'facoltativa', valido: false, parziale: false };
  const aperti = files.filter((f) => f.entry || fileAperto(f.nome));
  const parziale = VOCI_PARZIALI.has(item.codice) && files.some((f) => PARZIALE_RE.test(normaNome(f.nome)));
  const verificato = v.stato === 'certificata' && v.esito === 'ok' && !v.esitoAuto;
  const stato = (v.esito === 'bloccante' || v.esito === 'da-approfondire') ? 'difettoso'
    : verificato ? 'verificato'
    : parziale ? 'parziale'
    : 'arrivato';
  return { stato, valido: aperti.length > 0, parziale: parziale && !verificato };
}

/* Tetti difensivi comuni ai lettori di archivi (.zip, .rar): un archivio non
 * puo' esplodersi in memoria senza limite (zip bomb). Regolabili da ambiente
 * per i pacchetti grandi dei cedenti (il RAR Deste e' da 713 MB compressi,
 * ~600 documenti dentro). */
const ARCHIVIO_MAX_VOCI = Number(process.env.V6_ARCHIVIO_MAX_VOCI) || 2000;
const ARCHIVIO_MAX_BYTE = (Number(process.env.V6_ARCHIVIO_MAX_MB) || 2048) * 1024 * 1024;

/* Lettore ZIP minimo (solo librerie Node: zlib per deflate, nessuna
 * dipendenza). Legge la central directory, estrae i file con metodo
 * «stored» (0) e «deflate» (8), calcola lo SHA-256 per la dedup. Limiti
 * difensivi: niente cifrati, oltre ARCHIVIO_MAX_VOCI/MAX_BYTE si rifiuta. */
function leggiZip(buffer) {
  try {
    const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
    const EOCD = 0x06054b50;
    let eocd = -1;
    const da = Math.max(0, b.length - 22 - 65535);
    for (let i = b.length - 22; i >= da; i--) {
      if (b.readUInt32LE(i) === EOCD) { eocd = i; break; }
    }
    if (eocd < 0) return { ok: false, error: 'Struttura zip non riconosciuta' };
    const nVoci = b.readUInt16LE(eocd + 10);
    let off = b.readUInt32LE(eocd + 16);
    const crypto = require('crypto');
    const entries = [];
    const fallite = [];
    let totale = 0;
    for (let i = 0; i < nVoci; i++) {
      if (off + 46 > b.length || b.readUInt32LE(off) !== 0x02014b50) break;
      const flag = b.readUInt16LE(off + 8);
      const metodo = b.readUInt16LE(off + 10);
      const dimCompressa = b.readUInt32LE(off + 20);
      const dimNome = b.readUInt16LE(off + 28);
      const dimExtra = b.readUInt16LE(off + 30);
      const dimCommento = b.readUInt16LE(off + 32);
      const offsetLocale = b.readUInt32LE(off + 42);
      const nome = b.slice(off + 46, off + 46 + dimNome).toString('utf8');
      off += 46 + dimNome + dimExtra + dimCommento;
      if (nome.endsWith('/')) continue;
      if (flag & 0x1) { fallite.push({ nome, motivo: 'Archivio cifrato: serve la password' }); continue; }
      if (metodo !== 0 && metodo !== 8) { fallite.push({ nome, motivo: 'Compressione non supportata' }); continue; }
      if (!Buffer.isBuffer(b) || offsetLocale + 30 > b.length || b.readUInt32LE(offsetLocale) !== 0x04034b50) { fallite.push({ nome, motivo: 'Intestazione locale non valida' }); continue; }
      const dimNomeL = b.readUInt16LE(offsetLocale + 26);
      const dimExtraL = b.readUInt16LE(offsetLocale + 28);
      const inizio = offsetLocale + 30 + dimNomeL + dimExtraL;
      const grezzo = b.slice(inizio, inizio + dimCompressa);
      let dati;
      if (metodo === 0) dati = Buffer.from(grezzo);
      else dati = require('zlib').inflateRawSync(grezzo);
      totale += dati.length;
      if (totale > ARCHIVIO_MAX_BYTE) return { ok: false, error: 'Archivio troppo grande (oltre ' + Math.round(ARCHIVIO_MAX_BYTE / 1024 / 1024) + ' MB decompressi)' };
      entries.push({ nome, dati, sha256: crypto.createHash('sha256').update(dati).digest('hex') });
      if (entries.length > ARCHIVIO_MAX_VOCI) return { ok: false, error: 'Archivio con troppe voci (oltre ' + ARCHIVIO_MAX_VOCI + ')' };
    }
    if (!entries.length && !fallite.length) return { ok: false, error: 'Archivio vuoto' };
    return { ok: true, entries, fallite };
  } catch (err) {
    return { ok: false, error: 'Archivio non leggibile: ' + err.message };
  }
}

/* Lettore RAR (incluso RAR5) via node-unrar-js: implementazione WASM di
 * unrar, nessun binario da installare sul server. Estrae tutti i file,
 * calcola lo SHA-256 per la dedup e rispetta gli stessi tetti difensivi
 * dello ZIP. I RAR multi-parte (.part1.rar con parti successive mancanti)
 * escono in fallite/error: il job segnala l'archivio come non aperto.
 * Ogni estrazione usa un'istanza WASM propria: lo stato C++ di unrar non e'
 * rientrante (globali di libreria) e sull'istanza condivisa un'apertura
 * fallita o un archivio lasciato aperto avvelenerebbe le estrazioni
 * successive (ERAR_EREAD su archivi validi). */
let fabbricaUnrar = null;
function chiudiExtractorRar(extractor) {
  if (!extractor || !extractor._archive || typeof extractor.closeArc !== 'function') return;
  try { extractor.closeArc(); } catch (_) { return; }
}
function leggiRar(buffer, opzioni) {
  return (async () => {
    const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
    const notify = (evento) => {
      if (!opzioni || typeof opzioni.onVoce !== 'function') return;
      try { opzioni.onVoce(evento); } catch (_) { return; }
    };
    let extractor = null;
    try {
      if (fabbricaUnrar === null) {
        try { fabbricaUnrar = require('node-unrar-js/dist/js/unrar'); } catch (_) { fabbricaUnrar = false; }
      }
      if (!fabbricaUnrar) return { ok: false, error: 'Lettore RAR non installato sul server (manca node-unrar-js)' };
      const crypto = require('crypto');
      const mod = await fabbricaUnrar();
      let estratti;
      try {
        const { ExtractorData } = require('node-unrar-js/dist/js/ExtractorData');
        extractor = new ExtractorData(mod, b, '');
        mod.extractor = extractor;
        estratti = extractor.extract();
      } catch (_) {
        chiudiExtractorRar(extractor);
        extractor = null;
        const api = require('node-unrar-js');
        extractor = await api.createExtractorFromData({ data: b });
        estratti = extractor.extract();
      }
      const entries = [];
      const fallite = [];
      let totale = 0;
      for (const item of estratti.files) {
        const h = item.fileHeader || {};
        const nome = String(h.name || '').replace(/\\/g, '/');
        if (!nome || nome.endsWith('/') || (h.flags && h.flags.directory)) continue;
        if (!item.extraction) {
          fallite.push({ nome, motivo: 'File non estratto' });
          notify({ voci: entries.length + fallite.length, byte: totale, errore: true });
          continue;
        }
        const dati = Buffer.from(item.extraction);
        totale += dati.length;
        if (totale > ARCHIVIO_MAX_BYTE) return { ok: false, error: 'Archivio troppo grande (oltre ' + Math.round(ARCHIVIO_MAX_BYTE / 1024 / 1024) + ' MB decompressi)' };
        entries.push({ nome, dati, sha256: crypto.createHash('sha256').update(dati).digest('hex') });
        if (entries.length > ARCHIVIO_MAX_VOCI) return { ok: false, error: 'Archivio con troppe voci (oltre ' + ARCHIVIO_MAX_VOCI + ')' };
        notify({ voci: entries.length + fallite.length, byte: totale, errore: false });
      }
      if (!entries.length && !fallite.length) return { ok: false, error: 'Archivio vuoto' };
      return { ok: true, entries, fallite };
    } catch (err) {
      return { ok: false, error: 'Archivio RAR non leggibile: ' + err.message, codice: err && (err.codice || err.code || err.reason) || null };
    } finally {
      chiudiExtractorRar(extractor);
    }
  })();
}

function sha256File(percorso) {
  const fs = require('fs');
  const hash = require('crypto').createHash('sha256');
  const fd = fs.openSync(percorso, 'r');
  const buffer = Buffer.alloc(1024 * 1024);
  try {
    for (;;) {
      const letti = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (!letti) break;
      hash.update(buffer.subarray(0, letti));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function leggiRarDaFile(percorso, opzioni) {
  return (async () => {
    const fs = require('fs');
    const path = require('path');
    const targetPath = opzioni && opzioni.targetPath;
    if (!targetPath) return { ok: false, error: 'Directory di estrazione RAR mancante' };
    const notify = (evento) => {
      if (!opzioni || typeof opzioni.onVoce !== 'function') return;
      try { opzioni.onVoce(evento); } catch (_) { return; }
    };
    let extractor = null;
    const trasformati = new Map();
    let contatore = 0;
    try {
      if (fabbricaUnrar === null) {
        try { fabbricaUnrar = require('node-unrar-js/dist/js/unrar'); } catch (_) { fabbricaUnrar = false; }
      }
      if (!fabbricaUnrar) return { ok: false, error: 'Lettore RAR non installato sul server (manca node-unrar-js)' };
      const mod = await fabbricaUnrar();
      const { ExtractorFile } = require('node-unrar-js/dist/js/ExtractorFile');
      extractor = new ExtractorFile(mod, String(percorso), String(targetPath), '', (nome) => {
        const chiave = String(nome || '').replace(/\\/g, '/');
        const safe = 'voce-' + (contatore++) + '-' + require('crypto').createHash('sha256').update(chiave).digest('hex').slice(0, 16);
        if (!trasformati.has(chiave)) trasformati.set(chiave, []);
        trasformati.get(chiave).push(safe);
        return safe;
      });
      mod.extractor = extractor;
      const estratti = extractor.extract();
      const entries = [];
      const fallite = [];
      let totale = 0;
      for (const item of estratti.files) {
        const h = item.fileHeader || {};
        const nome = String(h.name || '').replace(/\\/g, '/');
        if (!nome || nome.endsWith('/') || (h.flags && h.flags.directory)) continue;
        const nomi = trasformati.get(nome) || [];
        const safe = nomi.shift();
        const fileEstratto = safe ? path.join(String(targetPath), safe) : null;
        if (!fileEstratto || !fs.existsSync(fileEstratto)) {
          fallite.push({ nome, motivo: 'File non estratto' });
          notify({ voci: entries.length + fallite.length, byte: totale, errore: true });
          continue;
        }
        const stat = fs.statSync(fileEstratto);
        const sha256 = sha256File(fileEstratto);
        totale += stat.size;
        if (totale > ARCHIVIO_MAX_BYTE) return { ok: false, error: 'Archivio troppo grande (oltre ' + Math.round(ARCHIVIO_MAX_BYTE / 1024 / 1024) + ' MB decompressi)' };
        entries.push({ nome, percorso: fileEstratto, byte: stat.size, sha256 });
        if (entries.length > ARCHIVIO_MAX_VOCI) return { ok: false, error: 'Archivio con troppe voci (oltre ' + ARCHIVIO_MAX_VOCI + ')' };
        notify({ voci: entries.length + fallite.length, byte: totale, errore: false });
      }
      if (!entries.length && !fallite.length) return { ok: false, error: 'Archivio vuoto' };
      return { ok: true, entries, fallite };
    } catch (err) {
      return { ok: false, error: 'Archivio RAR non leggibile: ' + err.message, codice: err && (err.codice || err.code || err.reason) || null };
    } finally {
      if (extractor && extractor.fileMap) {
        for (const fd of Object.keys(extractor.fileMap)) {
          try { fs.closeSync(Number(fd)); } catch (_) { void 0; }
        }
      }
      chiudiExtractorRar(extractor);
    }
  })();
}

function leggiArchivioDaFile(nome, percorso, opzioni) {
  if (/\.rar$/i.test(String(nome || ''))) return leggiRarDaFile(percorso, opzioni);
  try { return Promise.resolve(leggiZip(require('fs').readFileSync(percorso))); } catch (err) {
    return Promise.resolve({ ok: false, error: 'Archivio non leggibile: ' + err.message });
  }
}

/* Smistamento per estensione: il resto del server non deve sapere se il
 * cedente ha caricato uno .zip o un .rar (o entrambi annidati). */
function leggiArchivio(nome, buffer, opzioni) {
  return /\.rar$/i.test(String(nome || '')) ? leggiRar(buffer, opzioni) : Promise.resolve(leggiZip(buffer));
}

/* Riconoscimento dal TESTO del documento (OCR): il nome puo' non dire nulla
 * («NCV131.PDF»), il contenuto si. Vince il pattern con piu' termini presenti
 * nel testo (una fattura cita «fattura» molte volte, un bonifico «bonifico»);
 * i termini composti valgono di piu' perche' sono titoli, non citi casuali. */
function analizzaTesto(testo) {
  const n = normaNome(testo);
  const parole = n.split(' ').filter(Boolean);
  if (!parole.length) return null;
  let migliore = null;
  let punteggioMigliore = 0;
  for (const pat of PATTERN_FILE) {
    let punti = 0;
    for (const par of pat.parole) {
      if (par.includes(' ')) {
        if ((' ' + n + ' ').includes(' ' + par + ' ')) punti += 2;
        continue;
      }
      for (const w of parole) {
        if (w === par || (par.length >= 6 && w.startsWith(par)) || (w.length >= 6 && par.startsWith(w))) punti++;
      }
    }
    if (!punti || punti <= punteggioMigliore) continue;
    punteggioMigliore = punti;
    migliore = pat;
  }
  return migliore;
}

const TEMPLATES = {
  superbonus110: {
    id: 'superbonus110',
    nome: 'Superbonus 110%',
    famiglia: 'edilizia',
    perimetro: 'crediti gia\u2019 riconosciuti (protocollati/liquidati)',
    sottotipologie: ['ecobonus', 'sismabonus', 'barriere', 'fotovoltaico'],
    campi: ['sottotipologia', 'annoCredito', 'multiutenza'],
    fiscale: {
      imposta: 'edilizia',
      cedibilita: 'condizionata',
      condizione: 'Cessione ammessa solo dopo il visto di conformita\u2019 e le comunicazioni previste',
      uso: 'Compensazione con imposte diverse da IVA, a quote annuali',
      imposteCompensabili: ['ires', 'irap', 'irpef'],
      codiciTributo: ['4125'],
      fonte: 'Art. 119 DL 34/2020; art. 121 ss. L. 114/2020',
      nota: 'Cedibilita\u2019 condizionata: il lotto richiede la checklist completa e il visto di conformita\u2019'
    },
    checklist: [
      { codice: 'sb-titolo-edilizio', titolo: 'Titolo abilitativo edilizio (CILA-Superbonus, SCIA, PdC o altra pratica edilizia)', sezione: 'Edilizia e tecnica', obbligatoria: true, critica: true },
      { codice: 'sb-fine-lavori', titolo: 'Comunicazione di fine lavori al comune (CER o deposito finale)', sezione: 'Edilizia e tecnica', obbligatoria: true, critica: false },
      { codice: 'sb-notifica-asl', titolo: 'Notifica preventiva ASL/SPISAL (e denuncia INAIL dove dovuta)', sezione: 'Edilizia e tecnica', obbligatoria: true, critica: false },
      { codice: 'sb-dich-notoria', titolo: 'Dichiarazione sostitutiva dell\u2019atto di notoriet\u00e0 (data inizio lavori e descrizione intervento)', sezione: 'Edilizia e tecnica', obbligatoria: false },
      { codice: 'sb-delibera', titolo: 'Delibera assembleare di approvazione lavori', sezione: 'Edilizia e tecnica', obbligatoria: true, critica: true, condizione: { campo: 'multiutenza', valori: [true] } },
      { codice: 'sb-millesimali', titolo: 'Tabelle millesimali con ripartizione delle spese', sezione: 'Edilizia e tecnica', obbligatoria: true, critica: true, condizione: { campo: 'multiutenza', valori: [true] } },
      { codice: 'sb-as-tecnica', titolo: 'Asseverazione tecnica: requisiti tecnici e congruita\u2019 spese (Sismabonus: riduzione rischio sismico)', sezione: 'Edilizia e tecnica', obbligatoria: true, critica: true },
      { codice: 'sb-ape-ante', titolo: 'APE ante intervento', sezione: 'Edilizia e tecnica', obbligatoria: true, critica: true, condizione: { campo: 'sottotipologia', valori: ['ecobonus', 'sismabonus'] } },
      { codice: 'sb-ape-post', titolo: 'APE post intervento', sezione: 'Edilizia e tecnica', obbligatoria: true, critica: true, condizione: { campo: 'sottotipologia', valori: ['ecobonus', 'sismabonus'] } },
      { codice: 'sb-relazione-tecnica', titolo: 'Relazione tecnica asseverata', sezione: 'Edilizia e tecnica', obbligatoria: false },
      { codice: 'sb-fatture', titolo: 'Fatture relative a lavori, forniture e servizi', sezione: 'Documentazione fiscale', obbligatoria: true, critica: true, multipla: true },
      { codice: 'sb-bonifici', titolo: 'Bonifici parlanti (causale agevolazione, CF beneficiario, P.IVA/CF fornitore)', sezione: 'Documentazione fiscale', obbligatoria: true, critica: true, multipla: true },
      { codice: 'sb-contratti', titolo: 'Contratti di appalto/fornitura firmati dalle parti', sezione: 'Documentazione fiscale', obbligatoria: true, critica: true, multipla: true },
      { codice: 'sb-computo-metrico', titolo: 'Computo metrico estimativo dei lavori', sezione: 'Documentazione fiscale', obbligatoria: true, critica: false },
      { codice: 'sb-visto-conformita', titolo: 'Visto di conformita\u2019 rilasciato da professionista abilitato', sezione: 'Documentazione fiscale', obbligatoria: true, critica: true },
      { codice: 'sb-fideiussione', titolo: 'Polizza fideiussoria / cauzione', sezione: 'Documentazione fiscale', obbligatoria: false },
      { codice: 'sb-identita-parti', titolo: 'Documenti di identita\u2019 delle parti coinvolte', sezione: 'Controlli e tracciabilita\u2019', obbligatoria: true, critica: false, multipla: true },
      { codice: 'sb-antiriciclaggio', titolo: 'Documentazione antiriciclaggio (verifica clientela, titolarita\u2019 effettiva, tracciabilita\u2019 pagamenti)', sezione: 'Controlli e tracciabilita\u2019', obbligatoria: true, critica: true },
      { codice: 'sb-sal', titolo: 'SAL (stati avanzamento lavori) con fatture e bonifici collegati', sezione: 'Controlli e tracciabilita\u2019', obbligatoria: false, multipla: true },
      { codice: 'sb-opzione-ae', titolo: 'Comunicazione opzione all\u2019Agenzia delle Entrate (cessione o sconto)', sezione: 'Controlli e tracciabilita\u2019', obbligatoria: true, critica: true },
      { codice: 'sb-cassetto-fiscale', titolo: 'Estratto del cassetto fiscale del cedente (crediti per anno e stati)', sezione: 'Controlli e tracciabilita\u2019', obbligatoria: true, critica: true },
      { codice: 'sb-contratto-cessione', titolo: 'Contratto di cessione del credito (se presente)', sezione: 'Controlli e tracciabilita\u2019', obbligatoria: false },
      { codice: 'sb-visura-pre', titolo: 'Visura catastale pre-intervento (titolarita\u2019)', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: true, critica: true },
      { codice: 'sb-visura-post', titolo: 'Visura catastale post-intervento (aggiornamento/voltura)', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: true, critica: true },
      { codice: 'sb-as-fiscale', titolo: 'Asseverazione fiscale di congruita\u2019', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: true, critica: true },
      { codice: 'sb-piano-riparto', titolo: 'Piano di riparto firmato', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: true, critica: true, condizione: { campo: 'multiutenza', valori: [true] } },
      { codice: 'sb-evidenza-credito', titolo: 'Evidenza del credito riconosciuto: protocollo/liquidazione AE o piano di riparto riconosciuto', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: true, critica: true },
      { codice: 'sb-titolo-titolarita', titolo: 'Titolo di titolarita\u2019 del cedente (credito originario o atto di acquisto)', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: true, critica: true },
      { codice: 'sb-extra', titolo: 'Ulteriore documentazione della pratica', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: false, multipla: true }
    ],
    /* Matrice di controllo (due diligence): per ogni voce della checklist la
     * FAMIGLIA documentale (A-F), il CRITERIO di conformita' che l'acquirente
     * si attende e la CONSEQUENZA (esito del credito) se la voce non regge.
     * E' configurazione del template: aggiungere una tipologia = aggiungere
     * la sua matrice. Le voci senza riga usano il difetto di default
     * (incompleto: documento da recuperare). */
    matrice: {
      'sb-opzione-ae': { famiglia: 'A', criterio: 'Presente con ricevuta e protocollo leggibile; importo e SAL uguali al cassetto', difetto: 'incompleto' },
      'sb-cassetto-fiscale': { famiglia: 'A', criterio: 'Crediti visibili nel cassetto, non sospesi ne\u2019 bloccati, non gia\u2019 ceduti ne\u2019 utilizzati, importi uguali alle quote dichiarate', difetto: 'da-depurare' },
      'sb-evidenza-credito': { famiglia: 'A', criterio: 'Protocollo/liquidazione AE riconosciuta; credito non ceduto ne\u2019 gia\u2019 utilizzato', difetto: 'da-depurare' },
      'sb-visto-conformita': { famiglia: 'B', criterio: 'Firmato da professionista abilitato, data coerente con la comunicazione di opzione', difetto: 'da-rigenerare' },
      'sb-as-tecnica': { famiglia: 'B', criterio: 'Asseverazione tecnica e ricevuta ENEA trasmesse, requisiti tecnici coerenti con i lavori', difetto: 'da-rigenerare' },
      'sb-as-fiscale': { famiglia: 'B', criterio: 'Asseverazione di congruita\u2019 coerente con computo metrico e fatture', difetto: 'da-rigenerare' },
      'sb-fideiussione': { famiglia: 'B', criterio: 'Polizza attiva alla data dell\u2019asseverazione, massimale adeguato', difetto: 'da-depurare' },
      'sb-titolo-edilizio': { famiglia: 'C', criterio: 'Protocollato al comune, data compatibile con l\u2019aliquota applicata', difetto: 'da-depurare' },
      'sb-fine-lavori': { famiglia: 'C', criterio: 'Comunicazione di fine lavori (o CER) protocollata al comune entro i termini', difetto: 'incompleto' },
      'sb-notifica-asl': { famiglia: 'C', criterio: 'Notifica preventiva ASL/SPISAL consegnata prima dell\u2019inizio lavori', difetto: 'incompleto' },
      'sb-delibera': { famiglia: 'C', criterio: 'Delibera approvata con maggioranze e millesimali coerenti con i lavori', difetto: 'incompleto' },
      'sb-millesimali': { famiglia: 'C', criterio: 'Tabelle millesimali coerenti con il riparto delle spese', difetto: 'incompleto' },
      'sb-piano-riparto': { famiglia: 'C', criterio: 'Firmato e coerente con millesimali, fatture e quote di ciascun beneficiario', difetto: 'da-rigenerare' },
      'sb-fatture': { famiglia: 'D', criterio: 'Fatture conformi ai lavori e ai pagamenti tracciati, importi pari al credito', difetto: 'incompleto' },
      'sb-bonifici': { famiglia: 'D', criterio: 'Ogni fattura ha il suo bonifico parlante con causale corretta', difetto: 'da-depurare' },
      'sb-contratti': { famiglia: 'D', criterio: 'Contratti firmati dalle parti, coerenti con le fatture e il computo', difetto: 'incompleto' },
      'sb-computo-metrico': { famiglia: 'D', criterio: 'Computo metrico coerente con fatture e asseverazione di congruita\u2019, dentro i massimali', difetto: 'da-rigenerare' },
      'sb-sal': { famiglia: 'D', criterio: 'SAL coerenti con l\u2019avanzamento lavori e i pagamenti corrisposti', difetto: 'incompleto' },
      'sb-visura-pre': { famiglia: 'E', criterio: 'Titolarita\u2019 del beneficiario alla data di inizio lavori', difetto: 'da-depurare' },
      'sb-visura-post': { famiglia: 'E', criterio: 'Aggiornamento/voltura catastale post intervento', difetto: 'incompleto' },
      'sb-ape-ante': { famiglia: 'E', criterio: 'APE ante presente con la classe energetica di partenza', difetto: 'incompleto' },
      'sb-ape-post': { famiglia: 'E', criterio: 'APE post con il salto di due classi energetiche ove richiesto', difetto: 'da-rigenerare' },
      'sb-dich-notoria': { famiglia: 'E', criterio: 'Dichiarazione sostitutiva con data inizio lavori e descrizione intervento', difetto: 'incompleto' },
      'sb-relazione-tecnica': { famiglia: 'E', criterio: 'Relazione tecnica asseverata coerente con il progetto eseguito', difetto: 'da-rigenerare' },
      'sb-identita-parti': { famiglia: 'F', criterio: 'Documenti di identita\u2019 di tutte le parti coinvolte nella pratica', difetto: 'incompleto' },
      'sb-antiriciclaggio': { famiglia: 'F', criterio: 'Verifica clientela, titolarita\u2019 effettiva e tracciabilita\u2019 dei pagamenti', difetto: 'non-depurabile' },
      'sb-contratto-cessione': { famiglia: 'F', criterio: 'Catena di titolarita\u2019 senza buchi (obbligatorio se il credito e\u2019 gia\u2019 stato ceduto)', difetto: 'non-depurabile' },
      'sb-titolo-titolarita': { famiglia: 'F', criterio: 'Titolo di titolarita\u2019 del cedente senza interruzioni e procedure in corso', difetto: 'non-depurabile' },
      'sb-extra': { famiglia: 'F', criterio: 'Documentazione aggiuntiva della pratica utile alla due diligence', difetto: 'incompleto' }
    }
  },
  'crediti-iva': {
    id: 'crediti-iva',
    nome: 'Crediti d\u2019imposta IVA da ristrutturazioni',
    famiglia: 'edilizia',
    perimetro: 'crediti cedibili ex art. 58 L. 111/2023: recupero patrimonio edilizio, barriere architettoniche, riqualificazione energetica',
    sottotipologie: ['recupero-patrimonio', 'barriere', 'riqualificazione-energetica'],
    campi: ['sottotipologia', 'annoCredito'],
    fiscale: {
      imposta: 'iva',
      cedibilita: 'piena',
      condizione: null,
      uso: 'Compensazione IVA (sezione 155 DPR 542/1999) o cessione ex art. 58 L. 111/2023',
      imposteCompensabili: ['iva'],
      codiciTributo: ['6099', '6199'],
      fonte: 'Art. 58 L. 111/2023',
      nota: 'Credito cedibile: la catena di cessioni va documentata (voce contratto-cessione)'
    },
    checklist: [
      { codice: 'iva-opzione-ae', titolo: 'Comunicazione di opzione cessione con ricevuta e protocollo Agenzia delle Entrate', sezione: 'Fiscale', obbligatoria: true, critica: true },
      { codice: 'iva-evidenza-credito', titolo: 'Evidenza del credito: denuncia o liquidazione crediti d\u2019imposta, estratto cassetto fiscale', sezione: 'Fiscale', obbligatoria: true, critica: true },
      { codice: 'iva-visto-conformita', titolo: 'Visto di conformita\u2019 del sostituto d\u2019imposta abilitato', sezione: 'Fiscale', obbligatoria: true, critica: true },
      { codice: 'iva-as-tecnica', titolo: 'Asseverazione tecnica (per gli interventi che la prevedono)', sezione: 'Fiscale', obbligatoria: false },
      { codice: 'iva-titolo-edilizio', titolo: 'Titolo abilitativo edilizio (CILA/SCIA) con data di presentazione', sezione: 'Edilizia e tecnica', obbligatoria: true, critica: true },
      { codice: 'iva-fatture', titolo: 'Fatture dei lavori e delle forniture', sezione: 'Documentazione fiscale', obbligatoria: true, critica: true, multipla: true },
      { codice: 'iva-bonifici', titolo: 'Pagamenti tracciati (bonifici o estratti conto coerenti con le fatture)', sezione: 'Documentazione fiscale', obbligatoria: true, critica: true, multipla: true },
      { codice: 'iva-sal', titolo: 'Stati di avanzamento lavori (SAL)', sezione: 'Documentazione fiscale', obbligatoria: false },
      { codice: 'iva-visura-catastale', titolo: 'Visura catastale dell\u2019immobile', sezione: 'Immobile e beneficiario', obbligatoria: true },
      { codice: 'iva-titolarita', titolo: 'Titolo di proprieta\u2019 o detenzione dell\u2019immobile', sezione: 'Immobile e beneficiario', obbligatoria: true, critica: true },
      { codice: 'iva-identita-parti', titolo: 'Documenti di identita\u2019 del beneficiario e delle parti coinvolte', sezione: 'Soggetto cedente', obbligatoria: true },
      { codice: 'iva-antiriciclaggio', titolo: 'Verifica antiriciclaggio e titolarita\u2019 effettiva', sezione: 'Soggetto cedente', obbligatoria: true, critica: true },
      { codice: 'iva-contratto-cessione', titolo: 'Catena di cessioni precedenti (obbligatoria se il credito e\u2019 gia\u2019 stato ceduto)', sezione: 'Soggetto cedente', obbligatoria: false }
    ],
    matrice: {
      'iva-opzione-ae': { famiglia: 'A', criterio: 'Presente con ricevuta e protocollo leggibile; importo e anno uguali al cassetto', difetto: 'incompleto' },
      'iva-evidenza-credito': { famiglia: 'A', criterio: 'Credito visibile nel cassetto, non sospeso, non ceduto ne\u2019 gia\u2019 utilizzato', difetto: 'da-depurare' },
      'iva-visto-conformita': { famiglia: 'B', criterio: 'Firmato da sostituto d\u2019imposta abilitato, data coerente con la comunicazione', difetto: 'da-rigenerare' },
      'iva-as-tecnica': { famiglia: 'B', criterio: 'Asseverazione tecnica presente o non dovuta per l\u2019intervento', difetto: 'incompleto' },
      'iva-titolo-edilizio': { famiglia: 'C', criterio: 'Protocollato al comune, data compatibile con l\u2019aliquota applicata', difetto: 'da-depurare' },
      'iva-fatture': { famiglia: 'D', criterio: 'Fatture conformi agli interventi, importi coerenti col credito', difetto: 'incompleto' },
      'iva-bonifici': { famiglia: 'D', criterio: 'Pagamenti tracciati e causali corrette, importi pari alle fatture', difetto: 'da-depurare' },
      'iva-sal': { famiglia: 'D', criterio: 'SAL coerenti con l\u2019avanzamento e i pagamenti', difetto: 'incompleto' },
      'iva-visura-catastale': { famiglia: 'E', criterio: 'Visura catastale coerente con l\u2019immobile agevolato', difetto: 'incompleto' },
      'iva-titolarita': { famiglia: 'E', criterio: 'Titolarita\u2019 del beneficiario alla data dei lavori', difetto: 'da-depurare' },
      'iva-identita-parti': { famiglia: 'F', criterio: 'Documenti di identita\u2019 di tutte le parti coinvolte', difetto: 'incompleto' },
      'iva-antiriciclaggio': { famiglia: 'F', criterio: 'Verifica clientela, titolarita\u2019 effettiva e tracciabilita\u2019 dei pagamenti', difetto: 'non-depurabile' },
      'iva-contratto-cessione': { famiglia: 'F', criterio: 'Catena di titolarita\u2019 senza buchi (obbligatoria se il credito e\u2019 gia\u2019 stato ceduto)', difetto: 'non-depurabile' }
    }
  },
  'industria-50': {
    id: 'industria-50',
    nome: 'Industria 5.0 (Trasmissione 5.0)',
    famiglia: 'impresa',
    perimetro: 'crediti d\u2019imposta per investimenti in beni strumentali 4.0 condizionati alla riduzione dei consumi energetici',
    sottotipologie: ['beni-materiali', 'software-sistemi-digitali'],
    campi: ['sottotipologia', 'annoCredito'],
    fiscale: {
      imposta: 'ires-irap',
      cedibilita: 'nessuna',
      condizione: null,
      uso: 'Compensazione IRES e IRAP a quote annuali (3 quote) dall\u2019anno di interconnessione',
      imposteCompensabili: ['ires', 'irap'],
      codiciTributo: [],
      fonte: 'Art. 1, commi 2-9, L. 213/2023 (Bilancio 2024); FAQ MIMIT Transizione 5.0',
      nota: 'Credito NON cedibile: si usa in compensazione dal beneficiario; codice tributo da verificare alla proposta'
    },
    checklist: [
      { codice: 'i5-accesso-beneficio', titolo: 'Comunicazione di accesso al beneficio (Portale Impresa in un Giorno) con ricevuta', sezione: 'Fiscale', obbligatoria: true, critica: true },
      { codice: 'i5-evidenza-credito', titolo: 'Evidenza del credito: denuncia o liquidazione crediti d\u2019imposta, estratto cassetto', sezione: 'Fiscale', obbligatoria: true, critica: true },
      { codice: 'i5-visto-conformita', titolo: 'Visto di conformita\u2019 del sostituto d\u2019imposta abilitato', sezione: 'Fiscale', obbligatoria: true, critica: true },
      { codice: 'i5-relazione-consumi', titolo: 'Relazione tecnica sulla riduzione dei consumi energetici (almeno 3%, 5% per la vendita al dettaglio)', sezione: 'Tecnica', obbligatoria: true, critica: true },
      { codice: 'i5-ordini-acquisto', titolo: 'Ordini d\u2019acquisto e progetto coerenti con i beni ammessi (tabelle A e A-bis)', sezione: 'Tecnica', obbligatoria: true },
      { codice: 'i5-fatture', titolo: 'Fatture elettroniche dei beni strumentali e dei software', sezione: 'Documentazione fiscale', obbligatoria: true, critica: true, multipla: true },
      { codice: 'i5-bonifici', titolo: 'Bonifici con IBAN dedicato e causale corretta (coerenti con le fatture)', sezione: 'Documentazione fiscale', obbligatoria: true, critica: true, multipla: true },
      { codice: 'i5-dotazione-beni', titolo: 'Dotazione dei beni: marcatura CE, verbali di collaudo, piano dei cespiti', sezione: 'Tecnica', obbligatoria: true },
      { codice: 'i5-integrita-aziendale', titolo: 'Dichiarazione di integrita\u2019 aziendale e DURC regolare', sezione: 'Soggetto cedente', obbligatoria: true, critica: true },
      { codice: 'i5-visura-camerala', titolo: 'Visura camerale con attivita\u2019 ammesse (manifatturiera o servizi ammessi)', sezione: 'Soggetto cedente', obbligatoria: true, critica: true },
      { codice: 'i5-antiriciclaggio', titolo: 'Verifica antiriciclaggio e titolarita\u2019 effettiva del cedente', sezione: 'Soggetto cedente', obbligatoria: true, critica: true },
      { codice: 'i5-contratto-cessione', titolo: 'Catena di cessioni precedenti (obbligatoria se il credito e\u2019 gia\u2019 stato ceduto)', sezione: 'Soggetto cedente', obbligatoria: false }
    ],
    matrice: {
      'i5-accesso-beneficio': { famiglia: 'A', criterio: 'Comunicazione presentata nei termini, ricevuta e protocollo leggibili', difetto: 'incompleto' },
      'i5-evidenza-credito': { famiglia: 'A', criterio: 'Credito visibile nel cassetto, non sospeso, non ceduto ne\u2019 gia\u2019 utilizzato', difetto: 'da-depurare' },
      'i5-visto-conformita': { famiglia: 'B', criterio: 'Firmato da sostituto d\u2019imposta abilitato, data coerente con la denuncia del credito', difetto: 'da-rigenerare' },
      'i5-relazione-consumi': { famiglia: 'B', criterio: 'Firmata da ingegnere o esperto iscritto, riduzione dei consumi dentro la soglia, energia rinnovabile autoconsumata ove prevista', difetto: 'da-rigenerare' },
      'i5-ordini-acquisto': { famiglia: 'C', criterio: 'Ordini e progetto coerenti con i beni ammessi e la data di accesso al beneficio', difetto: 'incompleto' },
      'i5-fatture': { famiglia: 'D', criterio: 'Fatture elettroniche conformi, importi coerenti col credito', difetto: 'incompleto' },
      'i5-bonifici': { famiglia: 'D', criterio: 'Bonifici con IBAN dedicato e causale corretta, importi pari alle fatture', difetto: 'da-depurare' },
      'i5-dotazione-beni': { famiglia: 'E', criterio: 'Beni dotati e in uso: marcatura CE, collaudi, iscrizione a piano dei cespiti', difetto: 'da-rigenerare' },
      'i5-integrita-aziendale': { famiglia: 'F', criterio: 'Dichiarazione di integrita\u2019 valida e DURC regolare alla data', difetto: 'da-depurare' },
      'i5-visura-camerala': { famiglia: 'F', criterio: 'Attivita\u2019 ATECO ammessa tra quelle del beneficio', difetto: 'da-depurare' },
      'i5-antiriciclaggio': { famiglia: 'F', criterio: 'Verifica clientela, titolarita\u2019 effettiva e tracciabilita\u2019 dei pagamenti', difetto: 'non-depurabile' },
      'i5-contratto-cessione': { famiglia: 'F', criterio: 'Catena di titolarita\u2019 senza buchi (obbligatoria se il credito e\u2019 gia\u2019 stato ceduto)', difetto: 'non-depurabile' }
    }
  },
  'garanzie-origine': {
    id: 'garanzie-origine',
    nome: 'Garanzie d\u2019Origine (GO)',
    famiglia: 'energia',
    perimetro: 'certificati energetici (1 GO = 1 MWh di elettricita\u2019 rinnovabile), cedibili sul registro GSE o annullabili per il claim green',
    sottotipologie: ['solare', 'eolico', 'idroelettrico', 'altro-rinnovabile'],
    campi: ['sottotipologia', 'annoCredito'],
    fiscale: {
      imposta: 'energia',
      cedibilita: 'piena',
      condizione: null,
      uso: 'Cessione sul registro GSE o annullamento per il claim green: certificato energetico, NON credito d\u2019imposta (IVA applicabile sulla cessione, niente compensazione F24)',
      imposteCompensabili: [],
      codiciTributo: [],
      fonte: 'Direttiva (UE) 2018/2001 art. 19; regole GSE sul registro delle Garanzie d\u2019Origine',
      nota: 'Validita\u2019 limitata (norma go-validita-mesi): verifica il quadro GSE vigente prima della cessione'
    },
    checklist: [
      { codice: 'go-registro-gse', titolo: 'Estratto del registro delle Garanzie d\u2019Origine (GSE): quantita\u2019 in MWh, impianto, periodo di produzione', sezione: 'Registro e titolarita\u2019', obbligatoria: true, critica: true },
      { codice: 'go-titolarita', titolo: 'Titolarita\u2019: estratto movimenti che esclude GO gia\u2019 cedute o annullate', sezione: 'Registro e titolarita\u2019', obbligatoria: true, critica: true },
      { codice: 'go-validita', titolo: 'Verifica di validita\u2019: GO entro i termini dalla produzione (vedi norma go-validita-mesi)', sezione: 'Registro e titolarita\u2019', obbligatoria: true, critica: true },
      { codice: 'go-impianto', titolo: 'Dati dell\u2019impianto: POD, fonte rinnovabile, ubicazione, potenza, attestato di immissione', sezione: 'Impianto', obbligatoria: true, critica: true },
      { codice: 'go-contratto', titolo: 'Contratto di cessione: quantita\u2019 in MWh, prezzo, modalita\u2019 di trasferimento sul registro', sezione: 'Cessione', obbligatoria: true, critica: true },
      { codice: 'go-fattura', titolo: 'Fattura con IVA applicabile (cessione di bene, non cessione di credito)', sezione: 'Cessione', obbligatoria: true },
      { codice: 'go-consegna', titolo: 'Conferma del trasferimento sul registro GSE al conto dell\u2019acquirente', sezione: 'Cessione', obbligatoria: true, critica: true },
      { codice: 'go-visura', titolo: 'Visura camerale del possessore con attivita\u2019 coerente con la produzione di energia', sezione: 'Soggetto', obbligatoria: true, critica: true },
      { codice: 'go-identita', titolo: 'Documento di identita\u2019 del legale rappresentante e verifiche antiriciclaggio', sezione: 'Soggetto', obbligatoria: true, critica: true },
      { codice: 'go-integrita', titolo: 'Dichiarazione di integrita\u2019 aziendale e assenza di procedure concorsuali', sezione: 'Soggetto', obbligatoria: true, critica: true }
    ],
    matrice: {
      'go-registro-gse': { famiglia: 'A', criterio: 'Estratto del registro leggibile: MWh, impianto e periodo coerenti con la pratica', difetto: 'incompleto' },
      'go-titolarita': { famiglia: 'A', criterio: 'GO non gia\u2019 cedute ne\u2019 annullate: catena di titolarita\u2019 senza buchi', difetto: 'non-depurabile' },
      'go-validita': { famiglia: 'A', criterio: 'GO entro la validita\u2019 dalla produzione secondo il quadro GSE vigente', difetto: 'da-depurare' },
      'go-impianto': { famiglia: 'E', criterio: 'POD, fonte rinnovabile e dati d\u2019impianto coerenti con l\u2019estratto del registro', difetto: 'incompleto' },
      'go-contratto': { famiglia: 'C', criterio: 'Quantita\u2019, prezzo e modalita\u2019 di trasferimento pattuiti e coerenti col registro', difetto: 'incompleto' },
      'go-fattura': { famiglia: 'D', criterio: 'Fattura con IVA applicabile, importo coerente col contratto', difetto: 'incompleto' },
      'go-consegna': { famiglia: 'D', criterio: 'Trasferimento eseguito sul registro al conto dell\u2019acquirente', difetto: 'da-depurare' },
      'go-visura': { famiglia: 'F', criterio: 'Attivita\u2019 ATECO coerente con la produzione o il commercio di energia', difetto: 'da-depurare' },
      'go-identita': { famiglia: 'F', criterio: 'Poteri di firma verificati, antiriciclaggio e titolarita\u2019 effettiva', difetto: 'non-depurabile' },
      'go-integrita': { famiglia: 'F', criterio: 'Dichiarazione di integrita\u2019 valida, nessuna procedura in corso', difetto: 'non-depurabile' }
    }
  }
};

const STATI_VOCE = ['mancante', 'da-richiedere', 'caricata', 'certificata'];
const ESITI = ['', 'ok', 'da-approfondire', 'bloccante'];
const STATI_PRATICA = ['raccolta', 'in-verifica', 'pronta', 'scartata'];
/* ── Esiti della due diligence a livello di CREDITO ──────────────────
 * L'unita' vendibile e' il credito con le sue quote annuali: qui l'esito
 * non dice «la voce e' verificata», dice cosa puo' fare l'operatore con
 * il credito davanti a un acquirente. Regola: vale l'esito piu' grave
 * tra checklist documentale, cassetto fiscale delle quote e rimedio
 * scaduto. L'operatore puo' sempre correggerlo (override, tracciato). */
const ESITI_CREDITO = ['completo', 'incompleto', 'da-rigenerare', 'da-depurare', 'non-depurabile'];
/* ── Cedibilita' del credito: dato NORMATIVO, non commerciale ──────────
 * Il profilo fiscale della tipologia (fiscale.cedibilita') decide se il
 * credito puo' finire in un lotto: piena (IVA ex art. 58), condizionata
 * (edilizi col visto), nessuna (Transizione 5.0). «da-verificare» e' il
 * default fail-closed per le tipologie non censite: prima il profilo,
 * poi il lotto. Le proposte del motore V6norme&circolari arrivano qui. */
const CEDIBILITA = ['piena', 'condizionata', 'nessuna', 'da-verificare'];
const GRAVITA_CREDITO = { completo: 0, incompleto: 1, 'da-rigenerare': 2, 'da-depurare': 3, 'non-depurabile': 4 };

/* ── Tabella delle norme (aliquote, massimali, quote annue) ──
 * Valori DEFAULT con fonte citata: l'operatore li aggiorna dalla console
 * quando la legge cambia, ogni modifica porta fonte e data. I controlli
 * della pratica (aliquota vs anno, massimali) usano questa tabella: il
 * report attesta la versione in vigore al momento della generazione. */
const NORME_DEFAULT = [
  { id: 'aliquota-2023', tema: 'aliquota', anno: 2023, valore: 110, fonte: 'Art. 119 DL 34/2020 come vigente per spese sostenute nel 2023', nota: 'Superbonus 110% per le spese sostenute nel 2023 (palazzi e unifamiliari entro i termini)' },
  { id: 'aliquota-2024', tema: 'aliquota', anno: 2024, valore: 70, fonte: 'L. 213/2023 (Bilancio 2024); foglio informativo BPER agg. 04/11/2026', nota: 'Superbonus 70% per le spese sostenute nel 2024 (palazzi)' },
  { id: 'aliquota-2025', tema: 'aliquota', anno: 2025, valore: 65, fonte: 'L. 213/2023; foglio informativo BPER agg. 04/11/2026', nota: 'Superbonus 65% per le spese sostenute nel 2025' },
  { id: 'quote-2023', tema: 'quote', anno: 2023, valore: 4, fonte: 'Art. 119 comma 5 DL 34/2020', nota: '4 quote annuali di pari importo per le spese sostenute dal 2022' },
  { id: 'quote-2024', tema: 'quote', anno: 2024, valore: 4, fonte: 'Art. 119 comma 5 DL 34/2020', nota: '4 quote annuali di pari importo' },
  { id: 'quote-2025', tema: 'quote', anno: 2025, valore: 4, fonte: 'Art. 119 comma 5 DL 34/2020', nota: '4 quote annuali di pari importo' },
  { id: 'massimale-superbonus', tema: 'massimale', anno: null, valore: 96000, fonte: 'Art. 119 comma 2 DL 34/2020 e DM 327/2022', nota: 'Spese agevolabili massime 96.000 \u20ac (48.000 x 2); il credito dipende dall\u2019aliquota applicata' },
  { id: 'cedibilita-iva', tema: 'cedibilita', anno: null, valore: 1, fonte: 'Art. 58 L. 111/2023', nota: 'Credito IVA ristrutturazioni: cedibile (1 = cedibile, 0 = non cedibile)' },
  { id: 'cedibilita-5-0', tema: 'cedibilita', anno: null, valore: 0, fonte: 'Art. 1, commi 2-9, L. 213/2023 (Bilancio 2024); FAQ MIMIT Transizione 5.0', nota: 'Transizione 5.0: NON cedibile, compensazione IRES/IRAP a 3 quote dal beneficiario' },
  { id: 'tetto-compensazione', tema: 'compensazione', anno: null, valore: 350000, fonte: 'Art. 17 DL 95/2012', nota: 'Compensazione orizzontale con crediti diversi da IVA: tetto 350.000 \u20ac per anno' },
  { id: 'go-unita', tema: 'garanzie-origine', anno: null, valore: 1, fonte: 'Direttiva (UE) 2018/2001 art. 19; regole GSE', nota: '1 GO = 1 MWh di elettricita\u2019 rinnovabile prodotta e immessa' },
  { id: 'go-validita-mesi', tema: 'garanzie-origine', anno: null, valore: 12, fonte: 'Direttiva (UE) 2018/2001 art. 19; quadro GSE da verificare alla riconferma', nota: 'Validita\u2019 della GO in mesi dalla produzione: oltre, non e\u2019 piu\u2019 cedibile' },
  { id: 'tee-mercato', tema: 'mercato', anno: null, valore: 1, fonte: 'GME \u2014 Mercato dei TEE (aste regolari)', nota: 'I TEE si scambiano in aste sul Mercato TEE di GME; le GO prevalentemente OTC o sul registro GSE: gli esiti d\u2019asta si registrano nella tabella quotazioni' }
];

/* ── Comparabili di mercato (prezzi osservati di cessione) ──
 * DEFAULT da fonti pubbliche citate; l'operatore aggiunge i deal reali che
 * vede. Da qui nasce la forbice di prezzo di riferimento per i lotti: il
 * sistema NON inventa prezzi, fotografa quelli documentati. */
const COMPARABILI_DEFAULT = [
  { id: 'cmp-pubblico-1', anno: 2021, esito: 'completo', sconto: 8, fonte: 'LavoriPubblici (2023): fino a inizio 2022 cessioni superbonus oltre il 90% del nominale (102-103 ogni 110)', nota: 'Mercato bancario pre-Decreto Sostegni-ter' },
  { id: 'cmp-pubblico-2', anno: 2024, esito: 'completo', sconto: 15, fonte: 'GrifoFinance (2025): crediti di buona qualita\u2019 scambiati con sconti nel range 12-20%', nota: 'Centro del range per crediti documentati' },
  { id: 'cmp-pubblico-3', anno: 2024, esito: 'completo', sconto: 20, fonte: 'GrifoFinance (2025): range 12-20% per crediti di buona qualita\u2019', nota: 'Estremo alto del range' },
  { id: 'cmp-pubblico-4', anno: 2024, esito: 'incompleto', sconto: 40, fonte: 'LavoriPubblici (2023): sconti fino al 50% su crediti con rischio documentale e responsabilita\u2019 solidale', nota: 'Crediti con carte da completare' },
  { id: 'cmp-pubblico-5', anno: 2024, esito: 'non-depurabile', sconto: 50, fonte: 'LavoriPubblici (2023): estremi fino al 50% di sconto su crediti a rischio', nota: 'Trattamento tipo NPL, lotto separato' },
  { id: 'cmp-pubblico-6', anno: 2025, esito: 'completo', sconto: 16, fonte: 'GrifoFinance (2025): range 12-20% in stabilizzazione post-Superbonus', nota: 'Centro del range per crediti documentati' }
];
/* ── Quotazioni di mercato per beni unitari (GO, TEE) ──
 * A differenza dei crediti (sconto sul nominale), GO e TEE si prezzano a
 * unita\u2019 (\u20ac/MWh, \u20ac/TEE). Default ESEMPLICATIVI da sostituire con
 * rilevazioni reali: aste GME (Mercato TEE) o deal OTC documentati:
 * il sistema non inventa prezzi, fotografa quelli citati con fonte. */
const MERCATI_DEFAULT = [
  { id: 'mkt-go-esempio', tipoBene: 'go', anno: 2025, importoUnitario: 2, unita: '\u20ac/MWh', asta: false, fonte: 'Esempio da sostituire: rilevazione OTC indicativa \u2014 NON usare come dato reale', nota: 'GO italiana solare/eolico, consegna immediata' },
  { id: 'mkt-tee-esempio', tipoBene: 'tee', anno: 2025, importoUnitario: 250, unita: '\u20ac/TEE', asta: true, fonte: 'Esempio da sostituire: esito indicativo d\u2019asta GME Mercato TEE \u2014 NON usare come dato reale', nota: 'TEE \u2014 registrare gli esiti d\u2019asta reali dalla console' }
];
const ESITO_CREDITO_LABEL = {
  completo: 'Completo: tutte le voci conformi, cedibile subito al prezzo pieno',
  incompleto: 'Incompleto: un documento esiste ma non e\u2019 arrivato, o manca un elemento formale recuperabile: cedibile dopo il recupero',
  'da-rigenerare': 'Da rigenerare: un documento e\u2019 difettoso, incoerente o scaduto e si puo\u2019 rifare o integrare',
  'da-depurare': 'Da depurare: il difetto non si sana subito con le carte, il credito va escluso dal lotto finche\u2019 non si sana',
  'non-depurabile': 'Non depurabile: difetto insanabile (gia\u2019 ceduto, catena interrotta, sequestro): da valutare a parte come NPL'
};
/* Stato del credito nel cassetto fiscale (per quota annuale). */
const STATI_CASSETTO = ['', 'attivo', 'sospeso', 'bloccato', 'ceduto', 'utilizzato'];
/* Sei famiglie documentali della due diligence: se manca una famiglia
 * intera, il credito non passa la due diligence dell'acquirente. */
const FAMIGLIE_DOC = {
  A: 'Opzione e cassetto fiscale',
  B: 'Visto di conformita\u2019 e asseverazioni',
  C: 'Titolo abilitativo e riparto',
  D: 'Spese e pagamenti',
  E: 'Immobile e beneficiario',
  F: 'Soggetto cedente e titolarita\u2019'
};
/* Stesse misure di pagina del certificato (certificato-pagina.js): il report
 * usa la STESSA grafica, quindi stessi margini. */
const W = 595.28, M = 48;
const FESTIVITA_FISSE = new Set(['01-01', '06-01', '25-04', '01-05', '02-06', '15-08', '01-11', '08-12', '25-12', '26-12']);

function pasquaMonday(anno) {
  const a = anno % 19, b = Math.floor(anno / 100), c = anno % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  const pasqua = new Date(Date.UTC(anno, month - 1, day));
  pasqua.setUTCDate(pasqua.getUTCDate() + 1);
  return pasqua.toISOString().slice(0, 10);
}

function giornoFestivo(d) {
  const iso = d.toISOString().slice(0, 10);
  const giorno = d.getUTCDay();
  return giorno === 0 || giorno === 6 || FESTIVITA_FISSE.has(iso.slice(8, 10) + '-' + iso.slice(5, 7)) || iso === pasquaMonday(d.getUTCFullYear());
}

const cassettoCsv = require('./app-cassetto-csv.js');
const flusso = require('./app-flusso.js');

function generaId() {
  return require('crypto').randomBytes(8).toString('hex');
}

function sha256hex(buf) {
  return require('crypto').createHash('sha256').update(buf).digest('hex');
}

function pulisci(t, max) {
  return String(t === undefined || t === null ? '' : t).trim().slice(0, max || 200);
}

function tenantDaAzienda(nome) {
  const chiave = pulisci(nome, 120).toLowerCase().replace(/\s+/g, ' ');
  return 'pratica:' + sha256hex(Buffer.from(chiave, 'utf8')).slice(0, 16);
}

function createCreditiStore({ clock, spedizioni, tsa: tsaFn } = {}) {
  const now = typeof clock === 'function' ? clock : Date.now;
  const trovaFile = typeof spedizioni === 'object' && spedizioni
    ? (spedizioneId, fileId, tenant) => {
        const rec = spedizioni.mio(String(spedizioneId || ''), tenant);
        if (!rec) return null;
        const f = (rec.files || []).find((x) => x.id === String(fileId || ''));
        if (!f || !f.sha256) return null;
        return { nome: f.nome, sha256: f.sha256, dimensione: f.dimensione || 0, cid: rec.cid || null, spedizioneId: rec.id, spedizioneNome: rec.nome };
      }
    : null;
  let pratiche = [];
  let praticheArchiviate = [];
  let schede = [];
  let cedenti = [];
  let reportGenerici = [];
  let contatore = 0;

  function template(tipologia) {
    return TEMPLATES[String(tipologia || '')] || null;
  }

  /* ── Profilo fiscale della tipologia: cosa la NORMA permette ──────
   * imposta di riferimento, cedibilita', come si usa il credito, con
   * quali imposte si compensa, codici tributo, fonte. Default
   * fail-closed: senza profilo censito il credito non va in lotto. */
  function profiloFiscale(tipologia) {
    const t = template(tipologia);
    const f = t && t.fiscale;
    if (!f) {
      return { cedibilita: 'da-verificare', imposta: null, condizione: null, uso: null, imposteCompensabili: [], codiciTributo: [], fonte: null, nota: 'Profilo fiscale non censito: verifica la normativa prima di proporre il credito' };
    }
    return { imposta: f.imposta || null, cedibilita: CEDIBILITA.includes(f.cedibilita) ? f.cedibilita : 'da-verificare', condizione: f.condizione || null, uso: f.uso || null, imposteCompensabili: (f.imposteCompensabili || []).slice(), codiciTributo: (f.codiciTributo || []).slice(), fonte: f.fonte || null, nota: f.nota || null };
  }

  /* ── Piano di consumo assistito (fase 3) ─────────────────────────
   * Per i crediti NON cedibili la due diligence non chiede «a chi vendo»
   * ma «dove e quando lo consumo per farlo valere di piu'». Il piano
   * propone: imposte ammesse, quote di consumo nel tempo (prima le piu'
   * vicine a scadere), il tetto di legge sulla compensazione, l'effetto
   * cassa anno per anno e gli avvisi su cio' che manca. Propone, non
   * decide: il piano si firma come il resto. */
  function pianoConsumo(p) {
    const fis = profiloFiscale(p.tipologia);
    const avvisi = [];
    if (fis.cedibilita !== 'nessuna') return { applicabile: false, motivo: 'Il piano di consumo serve ai crediti non cedibili (cedibilita\u2019: ' + fis.cedibilita + ')' };
    const quote = (p.quote || []).slice().sort((a, b) => a.anno - b.anno);
    const nQuoteUso = 3;
    const tettoNorma = normaDi('compensazione', null);
    const tetto = tettoNorma ? { valore: tettoNorma.valore, fonte: tettoNorma.fonte } : null;
    if (!quote.length) avvisi.push('Nessuna quota annuale definita: indica le quote nella pratica per pianificare il consumo');
    if (!fis.codiciTributo.length) avvisi.push('Codice tributo da verificare col professionista prima del primo F24');
    if (!fis.imposteCompensabili.length) avvisi.push('Imposte compensabili non censite nel profilo fiscale');
    for (const q of quote) {
      if (q.statoCassetto === 'sospeso' || q.statoCassetto === 'bloccato') avvisi.push('Quota ' + q.anno + ' con cassetto ' + q.statoCassetto + ': non compensare finche\u2019 non si sblocca');
      if (q.statoCassetto === 'ceduto' || q.statoCassetto === 'utilizzato') avvisi.push('Quota ' + q.anno + ' gia\u2019 ' + q.statoCassetto + ': esclusa dal piano');
    }
    const quoteUtili = quote.filter((q) => q.statoCassetto !== 'ceduto' && q.statoCassetto !== 'utilizzato');
    /* Ordine di consumo: prima le quote piu' vecchie (piu' vicine a
     * scadere), ciascuna spalmata in quote di pari importo sugli anni
     * successivi all'anno del credito. */
    const righe = [];
    for (const q of quoteUtili) {
      const importoQuota = q.importoNominale != null ? q.importoNominale / nQuoteUso : null;
      for (let i = 1; i <= nQuoteUso; i++) {
        const annoUso = q.anno + i;
        const riga = {
          ordine: righe.length + 1,
          quotaAnno: q.anno,
          annoUso,
          importo: importoQuota != null ? Math.round(importoQuota * 100) / 100 : null,
          impostaSuggerita: fis.imposteCompensabili[0] || null,
          avviso: null
        };
        if (importoQuota != null && tetto && riga.importo > tetto.valore) {
          riga.avviso = 'La quota di consumo supera il tetto di compensazione: suddividila su piu\u2019 anni';
        }
        righe.push(riga);
      }
    }
    const effettoCassa = {};
    for (const r of righe) {
      if (r.importo == null) continue;
      effettoCassa[r.annoUso] = Math.round(((effettoCassa[r.annoUso] || 0) + r.importo) * 100) / 100;
    }
    return {
      applicabile: true,
      imposta: fis.imposta,
      uso: fis.uso,
      imposteCompensabili: fis.imposteCompensabili,
      codiciTributo: fis.codiciTributo,
      quotePerUso: nQuoteUso,
      tetto,
      righe,
      effettoCassa,
      totalePianificato: Math.round(Object.values(effettoCassa).reduce((a, b) => a + b, 0) * 100) / 100,
      avvisi,
      fonte: fis.fonte,
      generatoAt: now()
    };
  }

  function tipologie() {
    return Object.values(TEMPLATES).map((t) => ({ id: t.id, nome: t.nome, famiglia: t.famiglia, sottotipologie: t.sottotipologie, perimetro: t.perimetro, voci: t.checklist.length, checklist: t.checklist }));
  }

  function voceAttiva(item, pratica) {
    if (!item.condizione) return true;
    const val = pratica ? pratica[item.condizione.campo] : undefined;
    return item.condizione.valori.includes(val);
  }

  function voceDaItem(item) {
    return { codice: item.codice, stato: 'mancante', esito: '', note: '', files: [], aggiornataAt: null };
  }

  /* Riga della matrice di controllo per una voce: famiglia (A-F), criterio
   * di conformita' e difetto che scatta se la voce non regge. */
  function matriceDi(t, codice) {
    const m = (t.matrice && t.matrice[codice]) || {};
    return { famiglia: m.famiglia || null, criterio: m.criterio || null, difetto: ESITI_CREDITO.includes(m.difetto) && m.difetto !== 'completo' ? m.difetto : 'incompleto' };
  }

  /* Quote annuali: l'unita' vendibile e' (credito, annualita', importo),
   * perche' il cedente puo' vendere tutto il portafoglio, solo certe
   * annualita' o anche solo una parte di una quota. */
  function normalizzaQuote(list) {
    const quote = [];
    for (const q of list) {
      if (!q || typeof q !== 'object') return { ok: false, error: 'Quota annuale non valida' };
      const anno = Number(q.anno);
      if (!Number.isInteger(anno) || anno < 2020 || anno > 2035) return { ok: false, error: 'Anno della quota non valido (2020-2035)' };
      if (quote.some((x) => x.anno === anno)) return { ok: false, error: 'Anno della quota duplicato: ' + anno };
      const num = (v) => {
        if (v === undefined || v === null || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n : NaN;
      };
      const nominale = num(q.importoNominale);
      const cedibile = num(q.importoCedibile);
      if (Number.isNaN(nominale) || Number.isNaN(cedibile)) return { ok: false, error: 'Importo della quota non valido' };
      const stato = pulisci(q.statoCassetto, 20);
      if (stato && !STATI_CASSETTO.includes(stato)) return { ok: false, error: 'Stato cassetto non valido (ammessi: ' + STATI_CASSETTO.filter(Boolean).join(', ') + ')' };
      quote.push({ anno, importoNominale: nominale, importoCedibile: cedibile, protocolloOpzione: pulisci(q.protocolloOpzione, 60) || null, statoCassetto: stato || null });
    }
    return { ok: true, quote: quote.sort((a, b) => a.anno - b.anno) };
  }

  /* Piano di rimedio: per ogni anomalia azione, responsabile, scadenza e
   * costo. La scadenza non e' decorazione: se passa, la regola «prima si
   * recupera, poi si rigenera, poi si depura» degrada il credito a
   * da-depurare (vedi esitoDiCredito). */
  function normalizzaRimedio(list) {
    const rimedio = [];
    for (const r of list) {
      if (!r || typeof r !== 'object') return { ok: false, error: 'Voce del piano di rimedio non valida' };
      const anomalia = pulisci(r.anomalia, 200);
      const azione = pulisci(r.azione, 200);
      if (!anomalia && !azione) return { ok: false, error: 'Voce di rimedio senza anomalia ne\u2019 azione' };
      let scadenza = null;
      if (r.scadenza !== undefined && r.scadenza !== null && r.scadenza !== '') {
        const sn = Number(r.scadenza);
        const d = Number.isFinite(sn) && String(r.scadenza).trim() !== '' ? sn : new Date(r.scadenza).getTime();
        if (!Number.isFinite(d)) return { ok: false, error: 'Scadenza del rimedio non valida' };
        scadenza = d;
      }
      let costo = null;
      if (r.costo !== undefined && r.costo !== null && r.costo !== '') {
        const c = Number(r.costo);
        if (!Number.isFinite(c) || c < 0) return { ok: false, error: 'Costo del rimedio non valido' };
        costo = c;
      }
      rimedio.push({ anomalia, azione, responsabile: pulisci(r.responsabile, 120) || null, scadenza, costo });
    }
    return { ok: true, rimedio };
  }

  function nuovoCodice() {
    const d = new Date(now());
    const anno = d.getUTCFullYear();
    contatore += 1;
    return 'VC-' + anno + '-' + String(contatore).padStart(4, '0');
  }

  /* ── Pratiche ─────────────────────────────────────────── */

  function creaPratica(dati) {
    const t = template(dati && dati.tipologia);
    if (!t) return { ok: false, error: 'Tipologia di credito non valida (disponibili: ' + Object.keys(TEMPLATES).join(', ') + ')' };
    const azienda = pulisci(dati.azienda, 120);
    const tenantRichiesto = typeof dati.tenant === 'string' ? dati.tenant.trim() : dati.tenant;
    if (tenantRichiesto !== undefined && tenantRichiesto !== null && typeof tenantRichiesto !== 'string') return { ok: false, error: 'Tenant non valido' };
    if (!tenantRichiesto && !azienda) return { ok: false, error: 'Tenant mancante' };
    const tenant = tenantRichiesto || tenantDaAzienda(azienda);
    const etichetta = pulisci(dati.etichetta, 120);
    if (!etichetta) return { ok: false, error: 'Dai un nome alla pratica (es. "Superbonus Rossi")' };
    const sottotipologia = pulisci(dati.sottotipologia, 40);
    if (sottotipologia && !t.sottotipologie.includes(sottotipologia)) return { ok: false, error: 'Sottotipologia non valida (ammesse: ' + t.sottotipologie.join(', ') + ')' };
    const anno = Number(dati.annoCredito);
    if (dati.annoCredito && (!Number.isInteger(anno) || anno < 2020 || anno > 2035)) return { ok: false, error: 'Anno del credito non valido (2020-2035)' };
    const importi = dati.importi || {};
    for (const k of Object.keys(importi)) {
      const v = Number(importi[k]);
      if (importi[k] !== undefined && importi[k] !== null && importi[k] !== '' && (!Number.isFinite(v) || v < 0)) return { ok: false, error: 'Importo "' + k + '" non valido' };
    }
    let quoteIniziali = [];
    if (Array.isArray(dati.quote) && dati.quote.length) {
      const qe = normalizzaQuote(dati.quote);
      if (!qe.ok) return qe;
      quoteIniziali = qe.quote;
    } else if (anno && importi.snRiconosciuto != null && importi.snRiconosciuto !== '') {
      /* Per le GO la quantita' cedibile e' tutta la quota in MWh: il
       * prezzoRichiesto e' in euro e non entra nella quantita'. */
      quoteIniziali = [{ anno, importoNominale: Number(importi.snRiconosciuto), importoCedibile: t.id !== 'garanzie-origine' && importi.prezzoRichiesto != null && importi.prezzoRichiesto !== '' ? Number(importi.prezzoRichiesto) : null, protocolloOpzione: null, statoCassetto: null }];
    }
    const at = now();
    const rec = {
      id: generaId(),
      codice: nuovoCodice(),
      tenant,
      azienda: azienda || tenant,
      tipologia: t.id,
      etichetta,
      sottotipologia: sottotipologia || null,
      annoCredito: anno || null,
      immobile: {
        indirizzo: pulisci(dati.immobile && dati.immobile.indirizzo, 160) || null,
        comune: pulisci(dati.immobile && dati.immobile.comune, 80) || null,
        prov: pulisci(dati.immobile && dati.immobile.prov, 4) || null,
        catastale: pulisci(dati.immobile && dati.immobile.catastale, 120) || null
      },
      committente: pulisci(dati.committente, 120) || null,
      generatore: pulisci(dati.generatore, 120) || null,
      multiutenza: dati.multiutenza === true,
      importi: {
        snRiconosciuto: importi.snRiconosciuto !== undefined && importi.snRiconosciuto !== '' ? Number(importi.snRiconosciuto) : null,
        protocollato: importi.protocollato !== undefined && importi.protocollato !== '' ? Number(importi.protocollato) : null,
        liquidato: importi.liquidato !== undefined && importi.liquidato !== '' ? Number(importi.liquidato) : null,
        residuo: importi.residuo !== undefined && importi.residuo !== '' ? Number(importi.residuo) : null,
        prezzoRichiesto: importi.prezzoRichiesto !== undefined && importi.prezzoRichiesto !== '' ? Number(importi.prezzoRichiesto) : null
      },
      credito: {
        codiceTributo: pulisci(dati.credito && dati.credito.codiceTributo, 40) || null,
        tipoIntervento: pulisci(dati.credito && dati.credito.tipoIntervento, 80) || null,
        aliquota: null
      },
      quote: quoteIniziali,
      rimedio: [],
      cassetto: { estratto: null, riconciliatoAt: null, fonte: null, discrepanze: [] },
      esitoOverride: null,
      motivoOverride: null,
      raccomandazione: null,
      note: pulisci(dati.note, 500) || null,
      spedizioneId: pulisci(dati.spedizioneId, 40) || null,
      stato: 'raccolta',
      flussoStato: 'raccolta',
      ambitoValidazione: 'iniziale',
      validazione: null,
      reportVersioni: [],
      voci: t.checklist.map(voceDaItem),
      createdAt: at,
      aggiornataAt: at,
      reportCid: null,
      reportHash: null,
      reportAt: null
    };
    if (dati.credito && dati.credito.aliquota !== undefined && dati.credito.aliquota !== null && dati.credito.aliquota !== '') {
      const al = Number(dati.credito.aliquota);
      if (!Number.isFinite(al) || al < 0 || al > 110) return { ok: false, error: 'Aliquota non valida (0-110%)' };
      rec.credito.aliquota = al;
    }
    pratiche.push(rec);
    return { ok: true, pratica: view(rec) };
  }

  function mio(id, tenant) {
    const r = pratiche.find((p) => p.id === String(id || ''));
    if (!r) return null;
    if (tenant && r.tenant !== tenant) return null;
    return r;
  }

  function view(p) {
    const val = valuta(p);
    return {
      id: p.id,
      codice: p.codice,
      tenant: p.tenant,
      azienda: p.azienda,
      tipologia: p.tipologia,
      etichetta: p.etichetta,
      sottotipologia: p.sottotipologia,
      annoCredito: p.annoCredito,
      immobile: p.immobile,
      committente: p.committente,
      generatore: p.generatore,
      multiutenza: p.multiutenza,
      importi: p.importi,
      credito: p.credito,
      quote: p.quote,
      rimedio: p.rimedio,
      esitoOverride: p.esitoOverride,
      motivoOverride: p.motivoOverride,
      cassetto: p.cassetto,
      raccomandazione: p.raccomandazione,
      note: p.note,
      spedizioneId: p.spedizioneId,
      stato: p.stato,
      archiviata: p.archiviata === true,
      archiviataAt: p.archiviataAt || null,
      flussoStato: p.flussoStato,
      ambitoValidazione: p.ambitoValidazione,
      validazione: p.validazione,
      reportVersioni: p.reportVersioni || [],
      voci: p.voci,
      fiscale: profiloFiscale(p.tipologia),
      pianoConsumo: pianoConsumo(p),
      completezza: val.completezza,
      esitoCredito: val.esitoCredito,
      copertura: val.copertura,
      mancanti: val.mancanti,
      senzaDocumento: val.senzaDocumento,
      inAttesa: val.inAttesa,
      bloccanti: val.bloccanti,
      pronta: val.pronta,
      reportCid: p.reportCid,
      reportHash: p.reportHash,
      reportAt: p.reportAt,
      coerenzaStudioExecutionId: p.coerenzaStudioExecutionId || null,
      coerenzaStudioAt: p.coerenzaStudioAt || null,
      createdAt: p.createdAt,
      aggiornataAt: p.aggiornataAt
    };
  }

  function listaPratiche(tenant) {
    return pratiche
      .filter((p) => !tenant || p.tenant === tenant)
      .map(view)
      .reverse();
  }

  function listaPraticheArchiviate(tenant) {
    return praticheArchiviate
      .filter((p) => !tenant || p.tenant === tenant)
      .map(view)
      .reverse();
  }

  function aggiornaPratica(id, tenant, patch) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    const t = template(p.tipologia);
    if (patch.sottotipologia !== undefined) {
      const s = pulisci(patch.sottotipologia, 40);
      if (s && !t.sottotipologie.includes(s)) return { ok: false, error: 'Sottotipologia non valida (ammesse: ' + t.sottotipologie.join(', ') + ')' };
      p.sottotipologia = s || null;
    }
    if (patch.annoCredito !== undefined) {
      if (patch.annoCredito === null || patch.annoCredito === '') p.annoCredito = null;
      else {
        const a = Number(patch.annoCredito);
        if (!Number.isInteger(a) || a < 2020 || a > 2035) return { ok: false, error: 'Anno del credito non valido (2020-2035)' };
        p.annoCredito = a;
      }
    }
    for (const k of ['etichetta', 'committente', 'generatore', 'note']) {
      if (patch[k] !== undefined) {
        const v = pulisci(patch[k], k === 'note' ? 500 : 120);
        if (k === 'etichetta' && !v) return { ok: false, error: 'Il nome della pratica non puo\u2019 essere vuoto' };
        p[k] = v || null;
      }
    }
    if (patch.immobile && typeof patch.immobile === 'object') {
      for (const k of ['indirizzo', 'comune', 'prov', 'catastale']) {
        if (patch.immobile[k] !== undefined) p.immobile[k] = pulisci(patch.immobile[k], 160) || null;
      }
    }
    if (patch.multiutenza !== undefined) p.multiutenza = patch.multiutenza === true;
    if (patch.credito && typeof patch.credito === 'object') {
      for (const k of ['codiceTributo', 'tipoIntervento']) {
        if (patch.credito[k] !== undefined) p.credito[k] = pulisci(patch.credito[k], k === 'tipoIntervento' ? 80 : 40) || null;
      }
      if (patch.credito.aliquota !== undefined) {
        if (patch.credito.aliquota === null || patch.credito.aliquota === '') p.credito.aliquota = null;
        else {
          const al = Number(patch.credito.aliquota);
          if (!Number.isFinite(al) || al < 0 || al > 110) return { ok: false, error: 'Aliquota non valida (0-110%)' };
          p.credito.aliquota = al;
        }
      }
    }
    if (patch.quote !== undefined) {
      if (!Array.isArray(patch.quote)) return { ok: false, error: 'Le quote annuali devono essere una lista' };
      const qe = normalizzaQuote(patch.quote);
      if (!qe.ok) return qe;
      p.quote = qe.quote;
    }
    if (patch.rimedio !== undefined) {
      if (!Array.isArray(patch.rimedio)) return { ok: false, error: 'Il piano di rimedio deve essere una lista' };
      const re = normalizzaRimedio(patch.rimedio);
      if (!re.ok) return re;
      p.rimedio = re.rimedio;
    }
    if (patch.esitoOverride !== undefined) {
      if (patch.esitoOverride === null || patch.esitoOverride === '') { p.esitoOverride = null; p.motivoOverride = null; }
      else {
        if (!ESITI_CREDITO.includes(patch.esitoOverride)) return { ok: false, error: 'Esito del credito non valido (ammessi: ' + ESITI_CREDITO.join(', ') + ')' };
        p.esitoOverride = patch.esitoOverride;
        p.motivoOverride = pulisci(patch.motivoOverride, 300) || null;
      }
    }
    if (patch.raccomandazione !== undefined) p.raccomandazione = pulisci(patch.raccomandazione, 300) || null;
    if (patch.spedizioneId !== undefined) p.spedizioneId = pulisci(patch.spedizioneId, 40) || null;
    if (patch.importi && typeof patch.importi === 'object') {
      for (const k of ['snRiconosciuto', 'protocollato', 'liquidato', 'residuo', 'prezzoRichiesto']) {
        if (patch.importi[k] !== undefined) {
          if (patch.importi[k] === null || patch.importi[k] === '') { p.importi[k] = null; continue; }
          const v = Number(patch.importi[k]);
          if (!Number.isFinite(v) || v < 0) return { ok: false, error: 'Importo "' + k + '" non valido' };
          p.importi[k] = v;
        }
      }
    }
    p.aggiornataAt = now();
    return { ok: true, pratica: view(p) };
  }

  /* Esito del CREDITO (5 livelli, regola del piu' grave) derivato da:
   * - voci obbligatorie attive senza esito o senza documento -> incompleto;
   * - «da approfondire» -> il difetto della matrice (di solito da-rigenerare);
   * - «bloccante» -> il difetto della matrice (fino a non-depurabile);
   * - cassetto fiscale della quota: sospeso/bloccato -> da-depurare,
   *   ceduto/utilizzato -> non-depurabile;
   * - rimedio con scadenza passata -> degrada a da-depurare.
   * L'override dell'operatore prevale sempre ed e' riportato come tale. */
  function esitoDiCredito(p, stati) {
    const t = template(p.tipologia);
    const motivo = [];
    /* Motivi di PROCESSO (esito non ancora dato, verifica da completare):
     * fatti di flusso, non difetti documentali. Nel report vanno in una riga
     * a parte, non mescolati alle motivazioni documentali. */
    const motivoProcesso = [];
    const senzaEsito = [];
    let esito = 'completo';
    const bump = (e, why, processo) => {
      if (GRAVITA_CREDITO[e] > GRAVITA_CREDITO[esito]) esito = e;
      if (why) (processo ? motivoProcesso : motivo).push(why);
    };
    const titoloDi = (codice) => {
      const it = t.checklist.find((c) => c.codice === codice);
      return it ? it.titolo : codice;
    };
    for (const item of t.checklist) {
      if (!item.obbligatoria || !voceAttiva(item, p)) continue;
      const v = p.voci.find((x) => x.codice === item.codice);
      if (v && v.esito === 'ok') continue;
      const mat = matriceDi(t, item.codice);
      if (!v || !v.esito) { bump('incompleto', null, true); senzaEsito.push(titoloDi(item.codice)); }
      else if (v.esito === 'da-approfondire') bump(GRAVITA_CREDITO[mat.difetto] > GRAVITA_CREDITO['incompleto'] ? mat.difetto : 'da-rigenerare', titoloDi(item.codice) + ': da approfondire');
      else if (v.esito === 'bloccante') bump(mat.difetto, titoloDi(item.codice) + ': bloccante');
    }
    if (senzaEsito.length) {
      motivoProcesso.push(senzaEsito.length + ' voci obbligatorie senza esito operatore: ' + senzaEsito.slice(0, 3).join('; ') + (senzaEsito.length > 3 ? '…' : ''));
    }
    for (const q of p.quote || []) {
      if (q.statoCassetto === 'sospeso' || q.statoCassetto === 'bloccato') bump('da-depurare', 'Quota ' + q.anno + ': nel cassetto il credito risulta ' + q.statoCassetto);
      else if (q.statoCassetto === 'ceduto' || q.statoCassetto === 'utilizzato') bump('non-depurabile', 'Quota ' + q.anno + ': nel cassetto il credito risulta gia\u2019 ' + q.statoCassetto);
    }
    /* Norme: se l'operatore ha dichiarato l'aliquota, la confronto con la
     * tabella in vigore per l'anno (titolo che non regge l'aliquota ->
     * da-depurare, come in matrice); l'importo oltre il massimale ->
     * da-rigenerare. Solo su dati dichiarati: il sistema non li inventa. */
    const annoBase = Number(p.annoCredito) || (p.quote || [])[0] && (p.quote || [])[0].anno || null;
    if (p.tipologia === 'superbonus110' && p.credito && p.credito.aliquota != null && annoBase) {
      const na = normaDi('aliquota', annoBase);
      if (na && Math.abs(p.credito.aliquota - na.valore) > 0.01) {
        bump('da-depurare', 'Aliquota ' + p.credito.aliquota + '% diversa dalla norma in vigore per ' + annoBase + ' (' + na.valore + '%): il titolo non regge l\u2019aliquota');
      }
      const nm = p.multiutenza ? null : normaDi('massimale', annoBase);
      if (nm) {
        const spese = (importiCredito(p).nominale || 0) / (p.credito.aliquota / 100);
        if (spese > nm.valore) {
          bump('da-rigenerare', 'Importo oltre il massimale normativo (' + nm.valore + ' \u20ac di spese agevolabili): serve il computo entro massimale');
        }
      }
    }
    /* Famiglia F (soggetto cedente): un esito negativo esplicito sul KYC
     * (insolvenze, sequestri, protesti...) degrada il credito. Il KYC
     * semplicemente non caricato non degrada: non e' un accertamento. */
    const scheda = schede.find((x) => x.tenant === p.tenant);
    if (scheda) {
      for (const v of scheda.voci || []) {
        const it = KYC_CEDENTE.find((k) => k.codice === v.codice);
        if (!it || !it.obbligatoria) continue;
        if (v.esito === 'bloccante') bump('non-depurabile', 'KYC cedente: ' + it.titolo + ' con esito bloccante');
        else if (v.esito === 'da-approfondire') bump('da-depurare', 'KYC cedente: ' + it.titolo + ' da approfondire');
      }
    }
    const ora = now();
    for (const r of p.rimedio || []) {
      if (r.scadenza && r.scadenza < ora && esito !== 'completo' && GRAVITA_CREDITO[esito] <= GRAVITA_CREDITO['da-rigenerare']) {
        esito = 'da-depurare';
        motivo.push('Rimedio «' + (r.anomalia || 'anomalia') + '»: scadenza del recupero passata, il credito degrada a da-depurare');
      }
    }
    /* Regola P1.4: con zero voci confermate dall'operatore il credito non
     * puo' uscire «completo» (cedibile): scende a incompleto con motivo di
     * processo esplicito, la raccomandazione diventa «verifica da completare». */
    if (esito === 'completo' && stati && stati.verificato === 0) {
      esito = 'incompleto';
      motivoProcesso.push('nessuna voce confermata da un operatore: verifica da completare');
    }
    const override = ESITI_CREDITO.includes(p.esitoOverride) ? p.esitoOverride : null;
    return { esito: override || esito, derivato: esito, override: override, motivo, motivoProcesso };
  }

  /* Importi del credito: dalle quote annuali (l'unita' vendibile) quando ci
   * sono, altrimenti dagli importi storici della pratica. */
  function importiCredito(p) {
    const quote = p.quote || [];
    if (quote.length) {
      return {
        nominale: quote.reduce((s, q) => s + (q.importoNominale || 0), 0),
        cedibile: quote.reduce((s, q) => s + (q.importoCedibile || 0), 0)
      };
    }
    return { nominale: p.importi.snRiconosciuto || p.importi.protocollato || 0, cedibile: p.importi.prezzoRichiesto || 0 };
  }

  function valuta(p) {
    const t = template(p.tipologia);
    const attive = t.checklist.filter((i) => i.obbligatoria && voceAttiva(i, p));
    const certificata = (codice) => {
      const v = p.voci.find((x) => x.codice === codice);
      return v && v.stato === 'certificata';
    };
    const conDocumento = (codice) => {
      const v = p.voci.find((x) => x.codice === codice);
      return v && (v.files || []).length > 0;
    };
    const mancanti = attive.filter((i) => !certificata(i.codice)).map((i) => i.codice);
    /* Nei mancanti distinguo il vero buco (nessun documento arrivato) dalle
     * proposte in attesa di conferma (documento arrivato, esito non ancora
     * dato dall'operatore): nel report la differenza e' tutta la differenza. */
    const senzaDocumento = attive.filter((i) => !conDocumento(i.codice)).map((i) => i.codice);
    const inAttesa = mancanti.filter((codice) => conDocumento(codice));
    const bloccanti = attive.filter((i) => i.critica && !certificata(i.codice)).map((i) => i.codice);
    const completezza = attive.length ? Math.round(((attive.length - mancanti.length) / attive.length) * 100) : 100;
    const conArrivo = attive.filter((i) => conDocumento(i.codice)).length;
    const copertura = attive.length ? Math.round((conArrivo / attive.length) * 100) : 100;

    /* ── Lettura v4: sei stati, due indicatori, copertura dichiarata ── */
    const titoloDi = (codice) => {
      const it = t.checklist.find((c) => c.codice === codice);
      return it ? it.titolo : codice;
    };
    const righe = t.checklist.map((item) => {
      const v = p.voci.find((x) => x.codice === item.codice);
      return { item, v: v || { codice: item.codice, stato: 'mancante', esito: '', files: [] }, sv: statoVoceDi(item, v) };
    });
    /* Un file, una voce (spec v4): lo stesso documento (spedizione+file+entry)
     * copre la prima voce della checklist che lo porta; le altre restano ma
     * la loro copertura NON conta (ASID su evidenza credito + titolo cedente).
     * Gemello ante/post: un file «ANTE» su una voce «-post» non copre. */
    const perFile = new Map();
    for (const { item, v } of righe) {
      for (const f of v.files || []) {
        const chiave = [f.spedizioneId, f.fileId, f.entry || ''].join('|');
        if (!perFile.has(chiave)) perFile.set(chiave, []);
        perFile.get(chiave).push(item.codice);
      }
    }
    const ordineVoce = new Map(t.checklist.map((c, i) => [c.codice, i]));
    const chiaveFile = (f) => [f.spedizioneId, f.fileId, f.entry || ''].join('|');
    const coperturaVoce = new Map();
    for (const { item, v } of righe) {
      const files = v.files || [];
      let nota = null;
      let autonoma = false;
      const noteCondiviso = [];
      const ordine = ordineVoce.get(item.codice);
      for (const f of files) {
        const gruppo = perFile.get(chiaveFile(f)) || [];
        const primo = gruppo.slice().sort((a, b) => ordineVoce.get(a) - ordineVoce.get(b))[0];
        if (primo === item.codice) { autonoma = true; continue; }
        if (ordineVoce.get(primo) < ordine) noteCondiviso.push('stesso documento gia\u2019 usato per ' + titoloDi(primo));
      }
      /* La voce e' coperta se almeno un suo file e' una copertura autonoma:
       * i file condivisi con un'altra voce non bastano da soli. */
      if (!autonoma && noteCondiviso.length) nota = noteCondiviso[0] + ': non e\u2019 una copertura autonoma';
      if (!nota) {
        const gemelloPost = files.find((f) => item.codice.endsWith('-post') && /\b(ante|pre)\b/.test(normaNome(nomeSenzaFirma(f.nome))));
        if (gemelloPost) nota = 'il file ricevuto e\u2019 la versione ante firmata, non la post';
      }
      coperturaVoce.set(item.codice, { valida: !nota, nota });
    }
    const conteggi = { verificato: 0, arrivato: 0, parziale: 0, difettoso: 0, mancante: 0 };
    let conFileValido = 0;
    for (const { item, sv } of righe.filter((r) => attive.some((a) => a.codice === r.item.codice))) {
      conteggi[sv.stato === 'facoltativa' ? 'mancante' : sv.stato]++;
      if (sv.valido && coperturaVoce.get(item.codice).valida) conFileValido++;
    }
    const presenza = attive.length ? Math.round((conFileValido / attive.length) * 100) : 100;
    const presenzaDettaglio = { con: conFileValido, su: attive.length };
    const verificata = attive.length ? Math.round((conteggi.verificato / attive.length) * 100) : 100;
    const imp = importiCredito(p);
    const bloccantiPresentazione = attive
      .filter((i) => i.critica && (['mancante', 'difettoso', 'parziale'].includes((righe.find((r) => r.item.codice === i.codice) || {}).sv ? righe.find((r) => r.item.codice === i.codice).sv.stato : 'mancante') || !coperturaVoce.get(i.codice).valida))
      .map((i) => titoloDi(i.codice));
    const presentabile = (imp.nominale > 0 && imp.cedibile > 0 && bloccantiPresentazione.length === 0);
    /* Piano di rimedio proposto: una riga per voce Mancante, Parziale o
     * Difettosa, con azione, responsabile e scadenza preimpostati (5 giorni
     * lavorativi, 2 per i documenti semplici). L'operatore conferma. */
    const scadenzaLav = (giorni) => {
      const d = new Date(now());
      let aggiunti = 0;
      while (aggiunti < giorni) {
        d.setUTCDate(d.getUTCDate() + 1);
        if (!giornoFestivo(d)) aggiunti++;
      }
      return d.toISOString().slice(0, 10);
    };
    const AZIONE_PER_STATO = {
      mancante: (i) => 'richiedere al cedente: ' + titoloDi(i.codice),
      parziale: () => 'richiedere il documento completo (copre solo una parte)',
      difettoso: () => 'rigenerare o integrare il documento difettoso'
    };
    const rimedioProposto = [];
    for (const { item, sv } of righe) {
      if (!attive.some((a) => a.codice === item.codice)) continue;
      if (!AZIONE_PER_STATO[sv.stato]) continue;
      if (!coperturaVoce.get(item.codice).valida) continue;
      rimedioProposto.push({
        codice: item.codice,
        anomalia: titoloDi(item.codice) + ' (' + sv.stato + ')',
        azione: AZIONE_PER_STATO[sv.stato](item),
        responsabile: 'cedente',
        scadenza: scadenzaLav(DOCUMENTI_SEMPLICI.has(item.codice) ? 2 : 5),
        auto: true
      });
    }
    for (const codice of attive.filter((i) => !coperturaVoce.get(i.codice).valida).map((i) => i.codice)) {
      rimedioProposto.push({
        codice: codice,
        anomalia: titoloDi(codice) + ' (copertura non valida)',
        azione: 'dichiarare la condivisione del documento o associare un documento autonomo',
        responsabile: 'operatore',
        scadenza: scadenzaLav(2),
        auto: true
      });
    }
    const rimedioRiepilogo = [];
    const gruppiCedente = new Map();
    for (const r of rimedioProposto.filter((x) => x.responsabile === 'cedente' && x.azione.startsWith('richiedere al cedente:'))) {
      const famiglia = matriceDi(t, r.codice).famiglia || '—';
      if (!gruppiCedente.has(famiglia)) gruppiCedente.set(famiglia, []);
      gruppiCedente.get(famiglia).push(r);
    }
    const scadenzaRichiesta = scadenzaLav(5);
    for (const [famiglia, items] of gruppiCedente) {
      rimedioRiepilogo.push({
        codice: items[0].codice,
        codici: items.map((x) => x.codice),
        anomalia: 'Documenti da richiedere — Famiglia ' + famiglia,
        azione: 'richiedere al cedente: ' + items.map((x) => titoloDi(x.codice)).join('; '),
        responsabile: 'cedente',
        scadenza: scadenzaRichiesta,
        auto: true
      });
    }
    rimedioRiepilogo.push(...rimedioProposto.filter((x) => x.responsabile !== 'cedente' || !x.azione.startsWith('richiedere al cedente:')));
    return {
      completezza, copertura, mancanti, senzaDocumento, inAttesa, bloccanti,
      pronta: mancanti.length === 0, esitoCredito: esitoDiCredito(p, { verificato: conteggi.verificato }), importi: imp,
      righe, conteggi, coperturaVoce, presenza, presenzaDettaglio, verificata, bloccantiPresentazione, presentabile, rimedioProposto, rimedioRiepilogo
    };
  }

  function impostaStato(id, tenant, stato) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    if (!STATI_PRATICA.includes(stato)) return { ok: false, error: 'Stato non valido' };
    if (stato === 'pronta' && !valuta(p).pronta) return { ok: false, error: 'La pratica non e\u2019 completa: ci sono voci obbligatorie non certificate' };
    p.stato = stato;
    p.aggiornataAt = now();
    return { ok: true, pratica: view(p) };
  }

  /* Associa a una voce il file di una spedizione certificata dello stesso
   * tenant: copia nome, SHA-256 e CID (data certa + verifica pubblica). */
  function associaFile(id, tenant, codice, ref) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    const item = template(p.tipologia).checklist.find((i) => i.codice === String(codice || ''));
    if (!item) return { ok: false, error: 'Voce di checklist non trovata' };
    const v = p.voci.find((x) => x.codice === item.codice);
    const file = trovaFile ? trovaFile(ref && ref.spedizioneId, ref && ref.fileId, p.tenant) : null;
    if (!file) return { ok: false, error: 'File non trovato nelle spedizioni certificate (serve un file gia\u2019 caricato in una spedizione)' };
    const entry = ref && ref.entry ? String(ref.entry) : null;
    const allegato = {
      spedizioneId: file.spedizioneId, fileId: String(ref.fileId),
      nome: entry ? file.nome + '/' + entry : file.nome,
      sha256: (ref && ref.sha256) || file.sha256,
      dimensione: (ref && ref.dimensione) || file.dimensione,
      cid: file.cid, associatoAt: now()
    };
    if (entry) allegato.entry = entry;
    if (ref && ref.driveFileId) allegato.driveFileId = String(ref.driveFileId);
    const precedente = (v.files || []).find((x) => x.fileId === allegato.fileId && x.spedizioneId === allegato.spedizioneId && (x.entry || null) === (allegato.entry || null) && x.sha256 === allegato.sha256);
    if (precedente && precedente.validazioneOperatore) allegato.validazioneOperatore = precedente.validazioneOperatore;
    if (!precedente) {
      const avevaEsito = !!v.esito || v.esitoAuto === true || !!v.riconfermatoAt || (v.files || []).some((f) => f.validazioneOperatore);
      if (avevaEsito) {
        v.esito = '';
        v.esitoAuto = true;
        v.riconfermatoAt = null;
        if (v.stato === 'certificata') v.stato = 'caricata';
      }
    }
    const giaVista = (v.files || []).find((x) => x.fileId === allegato.fileId && x.spedizioneId === allegato.spedizioneId && x.verifica);
    if (giaVista) allegato.verifica = giaVista.verifica;
    if (item.multipla) {
      v.files = (v.files || []).filter((f) => f.fileId !== allegato.fileId || f.spedizioneId !== allegato.spedizioneId || (f.entry || null) !== (allegato.entry || null));
      v.files.push(allegato);
    } else {
      v.files = [allegato];
    }
    v.stato = v.stato === 'certificata' ? 'certificata' : 'caricata';
    v.aggiornataAt = now();
    p.aggiornataAt = now();
    return { ok: true, pratica: view(p), voce: v };
  }

  function rimuoviFile(id, tenant, codice, ref) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    const v = p.voci.find((x) => x.codice === String(codice || ''));
    if (!v) return { ok: false, error: 'Voce di checklist non trovata' };
    const prima = (v.files || []).length;
    v.files = (v.files || []).filter((f) => !(f.fileId === (ref && ref.fileId) && (!ref || !ref.spedizioneId || f.spedizioneId === ref.spedizioneId)));
    if (!v.files.length) v.stato = v.stato === 'certificata' ? 'certificata' : 'mancante';
    v.aggiornataAt = now();
    p.aggiornataAt = now();
    return { ok: true, pratica: view(p), rimosso: prima - v.files.length };
  }

  function impostaVoce(id, tenant, codice, patch) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    const v = p.voci.find((x) => x.codice === String(codice || ''));
    if (!v) return { ok: false, error: 'Voce di checklist non trovata' };
    if (patch.stato !== undefined) {
      if (!STATI_VOCE.includes(patch.stato)) return { ok: false, error: 'Stato voce non valido' };
      if (patch.stato === 'caricata' && !(v.files || []).length) return { ok: false, error: 'Voce senza file: associa prima un documento certificato' };
      v.stato = patch.stato;
    }
    if (patch.esito !== undefined) {
      if (!ESITI.includes(patch.esito)) return { ok: false, error: 'Esito non valido' };
      if (patch.esito === 'ok' && !(v.files || []).length) return { ok: false, error: 'Esito "ok" senza documento certificato: associa prima il file' };
      v.esito = patch.esito;
      if (patch.esito === 'ok') v.stato = 'certificata';
      else if (patch.esito && v.stato === 'certificata') v.stato = 'caricata';
      /* Un esito impostato a mano e' una riconferma (o una correzione):
       * sostituisce il segno automatico lasciato dall'analisi. */
      v.esitoAuto = false;
      v.riconfermatoAt = now();
    }
    if (patch.note !== undefined) v.note = pulisci(patch.note, 300) || null;
    v.aggiornataAt = now();
    p.aggiornataAt = now();
    return { ok: true, pratica: view(p) };
  }

  function vociFlusso(p) {
    return flusso.activeVoci(p, template, voceAttiva);
  }

  function preparaFlussoDopoAnalisi(tenant, opts) {
    if (!tenant) return { ok: false, error: 'Tenant mancante' };
    const options = opts || {};
    const elenco = pratiche.filter((p) => p.tenant === tenant && (!options.praticaId || p.id === String(options.praticaId)));
    for (const p of elenco) {
      const val = valuta(p);
      flusso.preparaDopoAnalisi(p, vociFlusso(p), val, now);
    }
    const refusiScheda = refusiKyc(tenant);
    if (refusiScheda.length) {
      for (const p of pratiche.filter((x) => x.tenant === tenant)) {
        p.flussoStato = 'disamina_manuale';
        p.ambitoValidazione = 'manuale';
        p.validazione = Object.assign({}, p.validazione || {}, { refusiKyc: refusiScheda });
        p.aggiornataAt = now();
      }
    }
    return { ok: true, pratiche: elenco.map(view) };
  }

  function validaDocumento(id, tenant, codice, ref) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    const result = flusso.validaDocumento(p, codice, ref, now);
    if (result.ok) result.pratica = view(p);
    return result;
  }

  function pendingValidazione(id, tenant) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    return { ok: true, codici: flusso.pendingValidazione(p, vociFlusso(p)), refusi: flusso.refusiDi(p) };
  }

  function finalizzaValidazione(id, tenant, dati) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    const result = flusso.finalizzaValidazione(p, vociFlusso(p), valuta(p), now, dati && dati.operatore);
    if (result.ok) result.pratica = view(p);
    return result;
  }

  function registraReportVersione(id, tenant, dati) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    const d = dati || {};
    const rec = {
      id: generaId(),
      numero: (p.reportVersioni || []).length + 1,
      stato: pulisci(d.stato, 40) || 'in_attesa_validazione',
      cid: pulisci(d.cid, 100) || null,
      hash: pulisci(d.hash, 128) || null,
      nome: pulisci(d.nome, 240) || null,
      listaRichiesta: d.listaRichiesta === true,
      creatoAt: now(),
      aggiornataAt: now(),
      archivio: null,
      drive: null
    };
    if (!Array.isArray(p.reportVersioni)) p.reportVersioni = [];
    p.reportVersioni.push(rec);
    p.ultimoReportVersioneId = rec.id;
    p.aggiornataAt = now();
    return { ok: true, versione: rec, pratica: view(p) };
  }

  function aggiornaReportVersione(id, tenant, versioneId, patch) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    const rec = (p.reportVersioni || []).find((v) => v.id === String(versioneId || ''));
    if (!rec) return { ok: false, error: 'Versione report non trovata' };
    const d = patch || {};
    if (d.archivio !== undefined) rec.archivio = d.archivio;
    if (d.drive !== undefined) rec.drive = d.drive;
    if (d.stato !== undefined) rec.stato = pulisci(d.stato, 40) || rec.stato;
    rec.aggiornataAt = now();
    p.aggiornataAt = now();
    return { ok: true, versione: rec, pratica: view(p) };
  }

  function reportVersioniDi(id, tenant) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    return { ok: true, versioni: JSON.parse(JSON.stringify(p.reportVersioni || [])) };
  }

  function registraReportGenerico(dati) {
    const d = dati || {};
    const rec = {
      id: generaId(),
      tipo: pulisci(d.tipo, 40) || 'report',
      refId: pulisci(d.refId, 100) || null,
      tenant: pulisci(d.tenant, 160) || null,
      azienda: pulisci(d.azienda, 160) || null,
      codice: pulisci(d.codice, 100) || null,
      stato: pulisci(d.stato, 40) || 'emesso',
      cid: pulisci(d.cid, 100) || null,
      hash: pulisci(d.hash, 128) || null,
      nome: pulisci(d.nome, 240) || null,
      creatoAt: now(),
      aggiornataAt: now(),
      archivio: null,
      drive: null
    };
    reportGenerici.push(rec);
    return { ok: true, versione: rec };
  }

  function aggiornaReportGenerico(id, patch) {
    const rec = reportGenerici.find((v) => v.id === String(id || ''));
    if (!rec) return { ok: false, error: 'Report non trovato' };
    const d = patch || {};
    if (d.archivio !== undefined) rec.archivio = d.archivio;
    if (d.drive !== undefined) rec.drive = d.drive;
    if (d.cid !== undefined) rec.cid = pulisci(d.cid, 100) || null;
    rec.aggiornataAt = now();
    return { ok: true, versione: rec };
  }

  function reportGenericoDi(id) {
    const rec = reportGenerici.find((v) => v.id === String(id || ''));
    return rec ? { ok: true, versione: JSON.parse(JSON.stringify(rec)) } : { ok: false, error: 'Report non trovato' };
  }

  function listaReportGenerici(filtro) {
    const f = filtro || {};
    return reportGenerici.filter((v) => (!f.tipo || v.tipo === f.tipo) && (!f.tenant || v.tenant === f.tenant)).map((v) => JSON.parse(JSON.stringify(v)));
  }

  /* ── Registro cedenti: aziende inserite manualmente dall'operatore
   * (finche' non c'e' il dataroom) o ricavate dalle pratiche. Il tenant
   * manuale e' 'email:<indirizzo>' cosi', quando l'azienda si iscrivera'
   * con quella email, i dati si ricongiungono al profilo registrato. */
  function creaCedente(dati) {
    const nome = pulisci(dati && dati.nome, 120);
    const mail = pulisci(dati && dati.email, 120).toLowerCase();
    if (!nome) return { ok: false, error: 'Nome dell\u2019azienda mancante' };
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return { ok: false, error: 'Email dell\u2019azienda non valida (serve per il tenant e per le notifiche)' };
    const tenant = 'email:' + mail;
    const esistente = cedenti.find((c) => c.tenant === tenant);
    if (esistente) {
      if (esistente.azienda !== nome) { esistente.azienda = nome; }
      return { ok: true, cedente: Object.assign({}, esistente), creato: false };
    }
    const rec = { tenant, azienda: nome, email: mail, createdAt: now() };
    cedenti.push(rec);
    scheda(tenant);
    return { ok: true, cedente: Object.assign({}, rec), creato: true };
  }

  function listaCedenti() {
    /* Registro manuale + quelli dedotti dalle pratiche esistenti. */
    const viste = new Map();
    for (const c of cedenti) viste.set(c.tenant, { tenant: c.tenant, azienda: c.azienda, email: c.email || null, manuale: true, createdAt: c.createdAt });
    for (const p of pratiche) {
      if (!viste.has(p.tenant)) viste.set(p.tenant, { tenant: p.tenant, azienda: p.azienda, email: p.tenant.startsWith('email:') ? p.tenant.slice(6) : null, manuale: false, daPratica: true, createdAt: p.createdAt });
    }
    return Array.from(viste.values()).sort((a, b) => b.createdAt - a.createdAt);
  }

  function cedenteDa(tenant) {
    return listaCedenti().find((c) => c.tenant === tenant) || null;
  }

  function nomeCedente(tenant) {
    const c = cedenteDa(tenant);
    return c ? c.azienda : tenant;
  }

  /* Vista portafoglio per cedente: crediti aggregati per esito con importi
   * (nominale e cedibile) e lotti pronti per la proposta all'acquirente:
   * il vendibile (completo), il rimedio (incompleto/da rigenerare), il
   * da depurare e il NPL (non depurabile), ciascuno con i suoi codici. */
  function portafoglio(tenant) {
    if (!tenant || typeof tenant !== 'string') return { ok: false, error: 'Tenant mancante' };
    const lista = pratiche.filter((p) => p.tenant === tenant);
    const perEsito = {};
    for (const e of ESITI_CREDITO) perEsito[e] = { crediti: 0, nominale: 0, cedibile: 0, codici: [] };
    for (const p of lista) {
      const val = valuta(p);
      const es = val.esitoCredito.esito;
      const imp = val.importi;
      perEsito[es].crediti += 1;
      perEsito[es].nominale += imp.nominale;
      perEsito[es].cedibile += imp.cedibile;
      perEsito[es].codici.push(p.codice);
    }
    /* Strategia per pratica: la norma (profilo fiscale) separa i crediti
     * che si cedono da quelli che si consumano in compensazione. Il
     * vendibile esclude i non cedibili anche se la checklist e' completa. */
    const strategia = { cessione: [], consumo: [] };
    for (const p of lista) { strategia[profiloFiscale(p.tipologia).cedibilita === 'nessuna' ? 'consumo' : 'cessione'].push(p.codice); }
    const lotti = {
      vendibile: perEsito.completo.codici.filter((c) => strategia.cessione.includes(c)),
      rimedio: perEsito.incompleto.codici.concat(perEsito['da-rigenerare'].codici),
      depurare: perEsito['da-depurare'].codici,
      npl: perEsito['non-depurabile'].codici
    };
    /* Cosa manca solo alla firma: esiti compilati dal sistema e non ancora
     * riconfermati dall'operatore. Finche' il numero non e' zero, il quadro
     * e' preparato ma non firmato. */
    const autoKyc = (scheda(tenant).voci || []).filter((v) => v.esitoAuto).length;
    const autoPratiche = lista
      .map((p) => ({ codice: p.codice, etichetta: p.etichetta, voci: (p.voci || []).filter((v) => v.esitoAuto).length }))
      .filter((x) => x.voci > 0);
    return {
      ok: true,
      portafoglio: {
        tenant,
        cedente: nomeCedente(tenant),
        crediti: lista.length,
        perEsito,
        lotti,
        strategia,
        autoInAttesa: {
          totale: autoKyc + autoPratiche.reduce((acc, x) => acc + x.voci, 0),
          kyc: autoKyc,
          pratiche: autoPratiche
        },
        generatoAt: now()
      }
    };
  }

  /* ── Scheda cedente (KYC, condivisa tra pratiche) ─────── */

  function scheda(tenant) {
    let s = schede.find((x) => x.tenant === tenant);
    if (!s) {
      s = { tenant, voci: KYC_CEDENTE.map(voceDaItem), validazioneKyc: null, aggiornataAt: now() };
      schede.push(s);
    }
    return s;
  }

  function viewScheda(s) {
    const ora = now();
    const voci = s.voci.map((v) => {
      const item = KYC_CEDENTE.find((i) => i.codice === v.codice);
      const giorni = item && item.validitaGiorni;
      const baseScadenza = v.dataDocumento || v.aggiornataAt;
      const scadeIl = giorni && (v.files || []).length ? baseScadenza + giorni * 86400000 : null;
      const scaduta = !!(scadeIl && scadeIl < ora);
      const sc = Object.assign({}, item ? { titolo: item.titolo, sezione: item.sezione, obbligatoria: item.obbligatoria, critica: item.critica, validitaGiorni: item.validitaGiorni || null, multipla: !!item.multipla } : {}, v, { scadeIl: scadeIl || null, scaduta });
      if (scaduta && sc.stato === 'certificata') sc.stato = 'caricata';
      return sc;
    });
    const attive = KYC_CEDENTE.filter((i) => i.obbligatoria);
    const mancanti = attive.filter((i) => {
      const v = voci.find((x) => x.codice === i.codice);
      return v.stato !== 'certificata';
    }).map((i) => i.codice);
    return { tenant: s.tenant, voci, completezza: Math.round(((attive.length - mancanti.length) / attive.length) * 100), mancanti, verificata: mancanti.length === 0, validazioneKyc: s.validazioneKyc || null, aggiornataAt: s.aggiornataAt };
  }

  function schedaCedente(tenant) {
    if (!tenant || typeof tenant !== 'string') return { ok: false, error: 'Tenant mancante' };
    return { ok: true, scheda: viewScheda(scheda(tenant)) };
  }

  function kycWrapper(s) {
    return { voci: s.voci, flussoStato: 'da_validare', ambitoValidazione: 'iniziale', validazione: s.validazioneKyc || null };
  }

  function kycVociObbligatorie(s) {
    return KYC_CEDENTE.filter((item) => item.obbligatoria).map((item) => ({
      item,
      voce: (s.voci || []).find((v) => v.codice === item.codice)
    })).filter((x) => x.voce);
  }

  function pendingValidazioneKyc(tenant) {
    const s = schede.find((x) => x.tenant === tenant);
    if (!s) return { ok: false, error: 'Scheda cedente non trovata' };
    const wrapper = kycWrapper(s);
    return { ok: true, codici: flusso.pendingValidazione(wrapper, kycVociObbligatorie(s)), refusi: flusso.refusiDi(wrapper) };
  }

  function validaDocumentoKyc(tenant, codice, ref) {
    const s = schede.find((x) => x.tenant === tenant);
    if (!s) return { ok: false, error: 'Scheda cedente non trovata' };
    const wrapper = kycWrapper(s);
    const result = flusso.validaDocumento(wrapper, codice, ref, now);
    if (result.ok) {
      s.validazioneKyc = wrapper.validazione;
      s.aggiornataAt = now();
      result.scheda = viewScheda(s);
    }
    return result;
  }

  function finalizzaValidazioneKyc(tenant, dati) {
    const s = schede.find((x) => x.tenant === tenant);
    if (!s) return { ok: false, error: 'Scheda cedente non trovata' };
    const wrapper = kycWrapper(s);
    const mancanti = kycVociObbligatorie(s).filter(({ voce: v }) => !(v.files || []).length).map(({ item }) => item.codice);
    const result = flusso.finalizzaValidazione(wrapper, kycVociObbligatorie(s), { senzaDocumento: mancanti }, now, dati && dati.operatore);
    if (result.ok) {
      s.validazioneKyc = wrapper.validazione;
      s.aggiornataAt = now();
      result.scheda = viewScheda(s);
    }
    return result;
  }

  function refusiKyc(tenant) {
    const s = schede.find((x) => x.tenant === tenant);
    return s ? flusso.refusiDi(kycWrapper(s)) : [];
  }

  /* SHA-256 gia' associati alle voci di checklist delle pratiche del tenant:
   * l'analisi incrementale riprocessa solo i documenti mai valutati (le
   * integrazioni), non ritutta l'archivio a ogni passata. */
  function shaAssociatePratiche(tenant) {
    const out = new Set();
    for (const p of pratiche.filter((x) => x.tenant === tenant)) {
      for (const v of p.voci || []) for (const f of v.files || []) if (f.sha256) out.add(f.sha256);
    }
    return out;
  }

  /* Archivi (.zip/.rar) gia' estratti in una passata di analisi: la modalita'
   * incrementale non li riapre; l'analisi completa (tutto:true) si. */
  function archiviEstratti(tenant) {
    const s = schede.find((x) => x.tenant === tenant);
    return s && Array.isArray(s.archiviEstratti) ? s.archiviEstratti.slice() : [];
  }

  function segnaArchivioEstratto(tenant, sha) {
    if (!tenant || typeof tenant !== 'string' || !sha) return false;
    const s = scheda(tenant);
    if (!Array.isArray(s.archiviEstratti)) s.archiviEstratti = [];
    if (s.archiviEstratti.includes(sha)) return false;
    s.archiviEstratti.push(sha);
    return true;
  }

  function voceCedente(tenant, codice, patch) {
    if (!tenant) return { ok: false, error: 'Tenant mancante' };
    const item = KYC_CEDENTE.find((i) => i.codice === String(codice || ''));
    if (!item) return { ok: false, error: 'Voce della scheda cedente non trovata' };
    const s = scheda(tenant);
    const v = s.voci.find((x) => x.codice === item.codice);
    if (patch && patch.file !== undefined) {
      if (patch.file === null) {
        v.files = [];
        v.stato = 'mancante';
      } else {
        const f = trovaFile ? trovaFile(patch.file.spedizioneId, patch.file.fileId, tenant) : null;
        if (!f) return { ok: false, error: 'File non trovato nelle spedizioni certificate' };
        const entry = patch.file.entry ? String(patch.file.entry) : null;
        const allegato = {
          spedizioneId: f.spedizioneId, fileId: String(patch.file.fileId),
          nome: entry ? f.nome + '/' + entry : f.nome,
          sha256: patch.file.sha256 || f.sha256,
          dimensione: patch.file.dimensione || f.dimensione,
          cid: f.cid, associatoAt: now()
        };
        if (entry) allegato.entry = entry;
        if (patch.file && patch.file.driveFileId) allegato.driveFileId = String(patch.file.driveFileId);
        const giaVista = (v.files || []).find((x) => x.fileId === allegato.fileId && x.spedizioneId === allegato.spedizioneId && x.verifica);
        if (giaVista) allegato.verifica = giaVista.verifica;
        if (item.multipla) {
          v.files = (v.files || []).filter((x) => x.fileId !== allegato.fileId || x.spedizioneId !== allegato.spedizioneId || (x.entry || null) !== (allegato.entry || null));
          v.files.push(allegato);
        } else {
          v.files = [allegato];
        }
        v.stato = v.stato === 'certificata' ? 'certificata' : 'caricata';
      }
    }
    if (patch && patch.stato !== undefined) {
      if (!STATI_VOCE.includes(patch.stato)) return { ok: false, error: 'Stato voce non valido' };
      if (patch.stato === 'caricata' && !(v.files || []).length) return { ok: false, error: 'Voce senza file: associa prima un documento certificato' };
      v.stato = patch.stato;
    }
    if (patch && patch.esito !== undefined) {
      if (!ESITI.includes(patch.esito)) return { ok: false, error: 'Esito non valido' };
      if (patch.esito === 'ok' && !(v.files || []).length) return { ok: false, error: 'Esito "ok" senza documento certificato' };
      v.esito = patch.esito;
      if (patch.esito === 'ok') v.stato = 'certificata';
      else if (patch.esito && v.stato === 'certificata') v.stato = 'caricata';
      v.esitoAuto = false;
      v.riconfermatoAt = now();
    }
    if (patch && patch.note !== undefined) v.note = pulisci(patch.note, 300) || null;
    v.aggiornataAt = now();
    s.aggiornataAt = now();
    return { ok: true, scheda: viewScheda(s) };
  }

  /* Verifica del contenuto (fase 2): l'esito dell'OCR arriva dal server e
   * viene attaccato a tutti gli allegati corrispondenti (KYC e checklist).
   * Se dal documento emerge una data, le scadenze reali la usano al posto
   * della data di caricamento. */
  /* Conferma in batch: con centinaia di proposte (archivi reali da centinaia
   * di documenti) l'operatore non puo' confermare una voce alla volta. Qui
   * tutte le voci con almeno un documento certificato e nessun esito passano
   * a "ok"; le voci senza file o gia' giudicate restano come sono. */
  function confermaTuttoCedente(tenant) {
    if (!tenant) return { ok: false, error: 'Tenant mancante' };
    const s = scheda(tenant);
    let confermate = 0;
    for (const v of s.voci) {
      if (!(v.files || []).length || v.esito) continue;
      if (!(v.files || []).some((f) => fileAperto(f.nome))) continue;
      if (voceCedente(tenant, v.codice, { esito: 'ok' }).ok) confermate++;
    }
    return { ok: true, confermate, scheda: viewScheda(scheda(tenant)) };
  }

  function confermaTuttoPratica(id, tenant) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    const checklist = template(p.tipologia) ? template(p.tipologia).checklist : [];
    let confermate = 0;
    for (const v of p.voci) {
      if (!(v.files || []).length || v.esito) continue;
      const item = checklist.find((c) => c.codice === v.codice);
      if (item && !voceAttiva(item, p)) continue;
      if (!(v.files || []).some((f) => fileAperto(f.nome))) continue;
      if (impostaVoce(id, tenant, v.codice, { esito: 'ok' }).ok) confermate++;
    }
    const dopo = mio(id, tenant);
    return { ok: true, confermate, pratica: view(dopo) };
  }

  /* ── Auto-conferma e riconferma ───────────────────────────
   * Il flusso e' invertito: al posto di proporre e attendere, il sistema
   * COMPILA da solo gli esiti di tutto cio' che riconosce (documento
   * arrivato e, quando l'OCR e' attivo, contenuto verificato), marcando
   * le voci come "auto". L'operatore non conferma piu' una a una: da
   * console riconferma (o corregge) in un colpo solo cio' che la macchina
   * ha pre-compilato. La proposta la fa la macchina, la responsabilita'
   * resta a una persona: nel report e in audit si vede sempre chi ha
   * firmato l'esito. Le voci il cui contenuto non passa la verifica OCR
   * restano all'operatore, che deve guardarle. */
  function voceVerificataOk(v) {
    const verifiche = (v.files || []).map((f) => f.verifica).filter(Boolean);
    return !verifiche.length || verifiche.every((x) => x.esito === 'ok' && !x.ocrDaRevisionare);
  }

  function autoConferma(tenant) {
    if (!tenant) return { ok: false, error: 'Tenant mancante' };
    let auto = 0, ritenuti = 0;
    const quadro = { kyc: { auto: [], attesa: [] }, pratiche: [] };
    const esamina = (v, dove) => {
      if (!(v.files || []).length || v.esito) return;
      if (!voceVerificataOk(v)) { ritenuti++; dove.attesa.push(v.codice); return; }
      /* Solo archivi o firme digitali (zip/p7m): il documento e' arrivato ma
       * non e' aperto, non certifica da solo. Resta all'operatore. */
      if (!(v.files || []).some((f) => fileAperto(f.nome))) { ritenuti++; dove.attesa.push(v.codice); return; }
      v.esito = 'ok';
      v.stato = 'certificata';
      v.esitoAuto = true;
      v.esitoAutoAt = now();
      auto++;
      dove.auto.push(v.codice);
    };
    const s = scheda(tenant);
    for (const v of s.voci) esamina(v, quadro.kyc);
    for (const p of pratiche.filter((x) => x.tenant === tenant)) {
      const checklist = template(p.tipologia) ? template(p.tipologia).checklist : [];
      const dove = { pratica: p.codice, etichetta: p.etichetta, auto: [], attesa: [] };
      for (const v of p.voci) {
        const item = checklist.find((c) => c.codice === v.codice);
        if (item && !voceAttiva(item, p)) continue;
        esamina(v, dove);
      }
      p.aggiornataAt = now();
      if (dove.auto.length || dove.attesa.length) quadro.pratiche.push(dove);
    }
    if (auto) s.aggiornataAt = now();
    return { ok: true, auto, ritenuti, quadro };
  }

  function riconfermaTutto(tenant) {
    if (!tenant) return { ok: false, error: 'Tenant mancante' };
    const s = scheda(tenant);
    let riconfermate = 0;
    const marchia = (v) => {
      if (!v.esitoAuto) return;
      v.esitoAuto = false;
      v.riconfermatoAt = now();
      v.aggiornataAt = now();
      riconfermate++;
    };
    for (const v of s.voci) marchia(v);
    for (const p of pratiche.filter((x) => x.tenant === tenant)) {
      let toccata = false;
      for (const v of p.voci) { if (v.esitoAuto) toccata = true; marchia(v); }
      if (toccata) p.aggiornataAt = now();
    }
    s.aggiornataAt = now();
    return { ok: true, riconfermate, scheda: viewScheda(s) };
  }

  function driveFilePerEntry(tenant, spedizioneId, fileId, entry) {
    const cerca = (voci) => {
      for (const v of voci || []) {
        for (const f of v.files || []) {
          if (f.spedizioneId === String(spedizioneId) && f.fileId === String(fileId)
            && String(f.entry || '') === String(entry || '') && f.driveFileId) return String(f.driveFileId);
        }
      }
      return null;
    };
    for (const p of pratiche.filter((x) => x.tenant === tenant)) {
      const trovato = cerca(p.voci);
      if (trovato) return trovato;
    }
    const registro = schede.find((x) => x.tenant === tenant);
    return registro ? cerca(registro.voci) : null;
  }

  function registraVerifica(tenant, spedizioneId, fileId, verifica, riferimento) {
    if (!tenant || !spedizioneId || !fileId) return { ok: false, error: 'Tenant, spedizione o file mancanti' };
    if (!verifica || typeof verifica !== 'object') return { ok: false, error: 'Verifica mancante' };
    const dataDoc = Array.isArray(verifica.date) && verifica.date.length
      ? new Date(verifica.date[verifica.date.length - 1] + 'T00:00:00Z').getTime()
      : null;
    let toccate = 0;
    const vociToccate = [];
    const attacca = (v, giorni) => {
      const al = (v.files || []).find((x) => x.spedizioneId === String(spedizioneId) && x.fileId === String(fileId)
        && (!riferimento || !riferimento.entry || x.entry === riferimento.entry)
        && (!riferimento || !riferimento.driveFileId || x.driveFileId === String(riferimento.driveFileId)));
      if (!al) return;
      al.verifica = {
        esito: verifica.esito === 'ok' ? 'ok' : 'avviso',
        aziendaTrovata: verifica.aziendaTrovata === true,
        controlli: Array.isArray(verifica.controlli) ? verifica.controlli : [],
        date: Array.isArray(verifica.date) ? verifica.date : [],
        coperturaAl: verifica.coperturaAl || null,
        verificatoAt: verifica.verificatoAt || null,
        ocrProvider: verifica.ocrProvider || null,
        ocrFallback: verifica.ocrFallback === true,
        ocrErrore: verifica.ocrErrore || null,
        ocrDaRevisionare: verifica.ocrDaRevisionare === true
      };
      if (dataDoc) v.dataDocumento = dataDoc;
      toccate++;
      vociToccate.push({ voce: v.codice, scadeIl: giorni && dataDoc ? dataDoc + giorni * 86400000 : null });
    };
    for (const v of (scheda(tenant).voci || [])) {
      const item = KYC_CEDENTE.find((i) => i.codice === v.codice);
      attacca(v, item && item.validitaGiorni ? item.validitaGiorni : null);
    }
    for (const p of pratiche.filter((x) => x.tenant === tenant)) {
      for (const v of p.voci || []) {
        const item = template(p.tipologia).checklist.find((i) => i.codice === v.codice);
        attacca(v, item && item.validitaGiorni ? item.validitaGiorni : null);
      }
      p.aggiornataAt = now();
    }
    return { ok: toccate > 0, toccate, voci: vociToccate };
  }

  /* ── Report di due diligence (stessa grafica V6 Sign) ─── */

let logoCreditiCache;
function logoV6creditiBuf() {
  if (logoCreditiCache !== undefined) return logoCreditiCache;
  try {
    logoCreditiCache = require('fs').readFileSync(require('path').join(__dirname, 'assets', 'logo_v6crediti.png'));
  } catch (_) {
    logoCreditiCache = false;
  }
  return logoCreditiCache;
}

  /* ── Report di due diligence v3 (schema in 4 parti) ───────
   * 1. Copertina e sintesi: esito del credito (5 livelli), importi per
   *    esito, raccomandazione in una riga.
   * 2. Tabella per credito: quote annuali (l'unita' vendibile) e matrice
   *    di controllo per famiglie A-F con esito e azione.
   * 3. Piano di rimedio: anomalia, azione, responsabile, scadenza, costo.
   * 4. Allegati e tracciabilita': indice dei documenti ricevuti con
   *    SHA-256, cid e KYC del cedente. */
  function datiReport(p, kyc) {
    return {
      pratica: p,
      kyc,
      manifestHash: sha256hex(Buffer.from(JSON.stringify({ voci: p.voci, kyc: kyc.voci.map((v) => ({ codice: v.codice, stato: v.stato, esito: v.esito, files: (v.files || []).map((f) => f.sha256) })) })))
    };
  }

  function rigaVoceReport(item, p, val) {
    const STATO_LABEL = {
      verificato: 'verificato: esito confermato dall\u2019operatore',
      arrivato: 'arrivato, esito da confermare',
      parziale: 'arrivato parziale: copre solo una parte della voce',
      difettoso: 'difettoso',
      mancante: 'mancante: nessun documento',
      facoltativa: 'facoltativa, non ricevuta'
    };
    const v = p.voci.find((x) => x.codice === item.codice);
    const files = ((v && v.files) || []).map((f) => f.nome + ' (SHA-256 ' + String(f.sha256).slice(0, 16) + '\u2026' + (f.cid ? ', cert. ' + f.cid : '') + ')').join('; ');
    const sv = statoVoceDi(item, v);
    const cop = val && val.coperturaVoce ? (val.coperturaVoce.get(item.codice) || { valida: true, nota: null }) : { valida: true, nota: null };
    let stato = STATO_LABEL[sv.stato] || sv.stato;
    if (sv.stato === 'difettoso' && v && v.esito) stato = 'difettoso (esito: ' + v.esito + ')';
    const note = [v && v.note, cop.nota].filter(Boolean).join('\u2014') || '';
    return {
      item,
      v: v || { stato: 'mancante', esito: '', files: [] },
      stato,
      files,
      esito: v && v.esito ? v.esito : '',
      esitoAuto: !!(v && v.esitoAuto),
      note,
      statoVoce: sv.stato,
      coperturaValida: cop.valida
    };
  }

  /* ── Allegato A3 v4: una pagina, cinque indicatori, il quadro a colpo
   * d'occhio ──
   * In testa cinque schede: esito, presenza % (con «x su n»), verificato %,
   * importo cedibile, semaforo «presentabile all'acquirente». Sotto, due
   * colonne: a sinistra la matrice di controllo per famiglie A-F (Voce,
   * Stato, File ricevuto/nota, Azione); a destra i bloccanti, le anomalie
   * incrociate e il piano di rimedio. Le facoltative non ricevute stanno in
   * una nota sola. Struttura e colori seguono la proposta A3 v4 (blu =
   * arrivato, verde = verificato, ambra = parziale, rosso = mancante). */
  async function paginaA3Documenti(L, t, p, val, anomalie, fonte) {
    const AL = 1190.55, AH = 841.89, MX = 26;
    const C = {
      navy: L.rgb(0.086, 0.149, 0.247), ink: L.rgb(0.122, 0.161, 0.2),
      grey: L.rgb(0.42, 0.467, 0.522), line: L.rgb(0.835, 0.855, 0.882),
      bg: L.rgb(0.957, 0.965, 0.976), fam: L.rgb(0.91, 0.925, 0.949),
      red: L.rgb(0.776, 0.184, 0.184), amb: L.rgb(0.851, 0.541, 0.043),
      blu: L.rgb(0.184, 0.427, 0.71), grn: L.rgb(0.18, 0.545, 0.341),
      org: L.rgb(0.878, 0.4, 0.102), mut: L.rgb(0.596, 0.635, 0.682),
      white: L.rgb(1, 1, 1), sub: L.rgb(0.788, 0.827, 0.89), sub2: L.rgb(0.624, 0.69, 0.788)
    };
    const page = L.doc.addPage([AL, AH]);
    const P = L.pulito;
    const tw = (s, sz) => L.tw(s, sz);
    const wr = (s, sz, w) => L.wrapTesto(P(String(s)), (t2) => tw(t2, sz), w);
    const txt = (x, y, s, o) => {
      o = o || {};
      const opts = { x, y, size: o.size || 8, color: o.color || C.ink };
      if (o.bold) opts.font = L.bold;
      page.drawText(P(String(s)), opts);
    };
    const centrato = (x, y, s, o) => {
      o = o || {};
      const w = tw(P(String(s)), o.size || 6.6);
      const opts = { x: x - w / 2, y, size: o.size || 6.6, color: o.color || C.white };
      if (o.bold) opts.font = L.bold;
      page.drawText(P(String(s)), opts);
    };
    const pill = (x, y, label, color, width) => {
      const wd = width || 64;
      page.drawRectangle({ x, y, width: wd, height: 11, color, borderWidth: 0.4, borderColor: C.line });
      centrato(x + wd / 2, y + 3, label, { bold: true, size: 6.4 });
    };

    /* ── Intestazione ── */
    page.drawRectangle({ x: 0, y: AH - 70, width: AL, height: 70, color: C.navy });
    /* I loghi V6 Sign e V6crediti in alto a destra: la marca del metodo
     * (spedizione certificata e marca temporale) e la marca del prodotto. */
    try {
      const logoBuf = logoV6creditiBuf();
      if (logoBuf) {
        const img = await L.doc.embedPng(logoBuf);
        const hL = 40, wL = hL * img.width / img.height;
        page.drawImage(img, { x: AL - MX - wL, y: AH - 18 - hL, width: wL, height: hL });
      }
    } catch (_) { /* senza logo l'intestazione resta pulita */ }
    txt(MX, AH - 30, 'Report di due diligence \u00b7 ' + t.nome + ' \u00b7 Allegato A3 \u2014 Tabella documenti', { bold: true, size: 19, color: C.white });
    txt(MX, AH - 50, p.codice + ' \u00b7 ' + (p.etichetta || '') + ' \u00b7 Cedente ' + p.azienda + ' \u00b7 emesso il ' + (fonte && fonte.issued ? fonte.issued : ''), { size: 9.5, color: C.sub });

    /* ── Cinque indicatori ── */
    const ky = AH - 70 - 20 - 62;
    const kw = (AL - 2 * MX - 4 * 10) / 5;
    const ec = val.esitoCredito;
    const imp = val.importi;
    const fmtEuro = (n) => (n || 0).toLocaleString('it-IT') + ' \u20ac';
    const attiveRighe = val.righe.filter((r) => r.item.obbligatoria && voceAttiva(r.item, p));
    const su = attiveRighe.length;
    const nDaLavorare = val.conteggi.mancante + val.conteggi.parziale + val.conteggi.difettoso;
    const esitoColore = ec.esito === 'completo' ? C.grn : (ec.esito === 'da-depurare' || ec.esito === 'non-depurabile') ? C.red : C.amb;
    const blocco = val.bloccantiPresentazione;
    const kpis = [
      { a: 'ESITO', b: (ec.esito || 'incompleto').toUpperCase(), d: val.presentabile ? 'pronto per la proposta' : ('Bloccato: ' + nDaLavorare + ' voci mancanti, parziali o da integrare'), col: esitoColore },
      { a: 'PRESENZA', b: val.presenza + '%', d: val.presenzaDettaglio.con + ' di ' + su + ' voci obbligatorie con file valido', col: val.presenza >= 100 ? C.grn : C.amb },
      { a: 'VERIFICATO', b: val.verificata + '%', d: val.conteggi.verificato + ' di ' + su + ' confermate dall\u2019operatore', col: val.conteggi.verificato > 0 ? C.grn : C.red },
      { a: 'IMPORTO CEDIBILE', b: imp.cedibile > 0 ? fmtEuro(imp.cedibile) : 'n.d.', d: imp.cedibile > 0 ? (val.presentabile ? 'importo cedibile dichiarato' : 'importo dichiarato, credito non presentabile') : '0 \u20ac nel registro: importo da inserire', col: imp.cedibile > 0 ? (val.presentabile ? C.grn : C.amb) : C.red },
      { a: 'PRESENTABILE ALL\u2019ACQUIRENTE', b: val.presentabile ? 'SI\u2019' : 'NO', d: val.presentabile ? 'nessun bloccante aperto' : (blocco.length + ' bloccanti aperti in famiglie A\u2013F'), col: val.presentabile ? C.grn : C.red }
    ];
    kpis.forEach((k, i) => {
      const x = MX + i * (kw + 10);
      page.drawRectangle({ x, y: ky, width: kw, height: 62, color: C.bg });
      page.drawRectangle({ x, y: ky, width: 5, height: 62, color: k.col });
      txt(x + 14, ky + 48, k.a, { bold: true, size: 7.5, color: C.grey });
      txt(x + 14, ky + 24, k.b, { bold: true, size: 22, color: k.col });
      const dd = wr(k.d, 6.6, kw - 22).slice(0, 2);
      dd.forEach((ln, j2) => txt(x + 14, ky + 12 - j2 * 8, ln, { size: 6.6, color: C.grey }));
    });

    /* ── Cedibile come da cassetto, anno per anno ── */
    const cpaA3 = credibilePerAnnoDi(p);
    let top = ky - 16;
    if (cpaA3.righe.length) {
      const righeStrip = wr('CEDIBILE COME DA CASSETTO, PER ANNO \u2014 totale ' + fmtEuro(cpaA3.totale) + ' ancora cedibili al momento del report'
        + (cpaA3.daCassetto
          ? (fonte && fonte.cassettoUfficiale ? ' (cassetto azienda verificato AE)' : ' (da CSV aziendale, non verificato AE)')
          : ' (da quote di pratica: cassetto non riconciliato con estratto AE)') + ': '
        + cpaA3.righe.map((r) => r.anno + ': ' + fmtEuro(r.cedibile) + (r.cassetto != null && r.cassetto !== r.cedibile ? ' su ' + fmtEuro(r.cassetto) : '')).join('  \u00b7  '), 8.4, AL - 2 * MX);
      for (let i = 0; i < Math.min(righeStrip.length, 2); i++) {
        txt(MX, top - i * 10, righeStrip[i], { bold: true, size: 8.4, color: C.navy });
      }
      top -= Math.min(righeStrip.length, 2) * 10 + 6;
    }

    /* ── Due colonne ── */
    const LX = MX, LW = 690, RX = MX + LW + 16, RW = AL - MX - RX;
    txt(LX, top, 'MATRICE DI CONTROLLO PER FAMIGLIA DOCUMENTALE (A\u2013F)', { bold: true, size: 9.5, color: C.navy });
    const STATI = {
      verificato: ['VERIFICATO', C.grn], arrivato: ['ARRIVATO', C.blu],
      parziale: ['PARZIALE', C.org], difettoso: ['DIFETTOSO', C.org],
      mancante: ['MANCANTE', C.red], facoltativa: ['FACOLTATIVA', C.mut]
    };
    let lx = LX + 330;
    for (const k of ['arrivato', 'parziale', 'mancante', 'verificato']) {
      const [nome, col] = STATI[k];
      page.drawRectangle({ x: lx, y: top - 2, width: 8, height: 8, color: col });
      txt(lx + 11, top, nome.charAt(0) + nome.slice(1).toLowerCase(), { size: 7, color: C.grey });
      lx += 66 + tw(nome, 7) - 40;
    }
    const cols = [['Voce', 178], ['Stato', 74], ['File ricevuto / nota', 248], ['Azione', 190]];
    let y = top - 8;
    page.drawRectangle({ x: LX, y: y - 14, width: LW, height: 14, color: C.navy });
    let cx = LX;
    for (const [nome, wd] of cols) { txt(cx + 5, y - 10, nome, { bold: true, size: 7.5, color: C.white }); cx += wd; }
    y -= 14;

    const rowInclusa = (r) => (r.item.obbligatoria && voceAttiva(r.item, p)) || (r.v.files || []).length > 0;
    const nuovaVoce = (r) => voceAttiva(r.item, p) && r.item.codice === 'sb-cassetto-fiscale';
    const notaDi = (r) => {
      const note = [];
      const cop = val.coperturaVoce.get(r.item.codice);
      if (cop && cop.nota) note.push(cop.nota);
      for (const f of r.v.files || []) if (!f.entry && !fileAperto(f.nome)) { note.push('archivio non aperto'); break; }
      if (r.sv.parziale) note.push('copre solo una parte della voce');
      if (!voceAttiva(r.item, p)) note.push('voce non applicabile alla condizione della pratica');
      return note;
    };
    const azioneDi = (r) => {
      if (!voceAttiva(r.item, p)) return 'verificare la coerenza con la condizione della pratica';
      const prop = (val.rimedioProposto || []).find((x) => x.codice === r.item.codice);
      if (prop) {
        if (prop.azione.startsWith('richiedere al cedente:')) return 'richiedere al cedente';
        if (prop.azione.startsWith('richiedere il documento completo')) return 'richiedere documento completo';
        if (prop.azione.startsWith('rigenerare o integrare')) return 'rigenerare o integrare';
        return prop.azione;
      }
      if (r.sv.stato === 'verificato') return 'confermato';
      if (r.sv.stato === 'arrivato') return 'conferma esito';
      return '-';
    };
    const FS = 7.4, LD = 8.8;
    let matriceTroncata = false;
    for (const fam of Object.keys(FAMIGLIE_DOC)) {
      const righeFam = val.righe.filter((r) => matriceDi(t, r.item.codice).famiglia === fam && rowInclusa(r));
      if (!righeFam.length) continue;
      /* Impaginazione: se non c'e' spazio nemmeno per l'intestazione di
       * famiglia e la prima riga, la matrice si ferma QUI — niente
       * intestazioni di famiglia vuote — e il lettore viene mandato al
       * corpo del report, dove la matrice e' completa. */
      if (y - 14 - 34 < 120) { matriceTroncata = true; break; }
      const famBloccata = righeFam.some((r) => r.item.critica && (r.sv.stato === 'mancante' || r.sv.stato === 'difettoso' || r.sv.stato === 'parziale' || !(val.coperturaVoce.get(r.item.codice) || {}).valida));
      page.drawRectangle({ x: LX, y: y - 14, width: LW, height: 14, color: C.fam });
      page.drawCircle({ x: LX + 9, y: y - 7, size: 4, color: famBloccata ? C.red : C.grn });
      txt(LX + 19, y - 10, 'Famiglia ' + fam + ' \u2014 ' + FAMIGLIE_DOC[fam], { bold: true, size: 8.3, color: C.navy });
      y -= 14;
      for (const r of righeFam) {
        const active = voceAttiva(r.item, p);
        const [nomeStato, colStato] = active ? (STATI[r.sv.stato] || STATI.arrivato) : ['N/A', C.mut];
        const voce = r.item.titolo + (nuovaVoce(r) ? '  [nuova]' : '');
        const l1 = wr(voce, FS, cols[0][1] - 10).slice(0, 2);
        const nota = notaDi(r);
        const fileTxt = (r.v.files || []).map((f) => String(f.nome).split('/').pop() + (f.entry ? ' [' + f.entry + ']' : '')).join(' + ') || 'Nessun documento';
        const l2 = wr(fileTxt + (nota.length ? ' (' + nota.join('; ') + ')' : ''), FS, cols[2][1] - 10).slice(0, 2);
        const l3 = wr(azioneDi(r), FS, cols[3][1] - 10).slice(0, 2);
        const n = Math.max(l1.length, l2.length, l3.length, 1);
        const h = n * LD + 7;
        if (y - h < 120) { matriceTroncata = true; break; }
        /* Sfondo in trasparenza col colore di stato: a colpo d'occhio
         * verde = verificato, blu = arrivato, ambra = da lavorare, rosso = manca. */
        const wash = { verificato: [C.grn, 0.1], arrivato: [C.blu, 0.08], parziale: [C.amb, 0.14], difettoso: [C.org, 0.14], mancante: [C.red, 0.13] }[r.sv.stato];
        if (wash && active) page.drawRectangle({ x: LX, y: y - h, width: LW, height: h, color: wash[0], opacity: wash[1] });
        let x2 = LX;
        l1.forEach((ln, i2) => txt(x2 + 5, y - 10.5 - i2 * LD, ln, { bold: true, size: FS }));
        x2 += cols[0][1];
        pill(x2 + 3, y - h / 2 - 5, nomeStato, colStato, active ? 64 : 70);
        x2 += cols[1][1];
        l2.forEach((ln, i2) => txt(x2 + 5, y - 10.5 - i2 * LD, ln, { size: FS, color: active && r.sv.stato === 'mancante' ? C.red : C.ink }));
        x2 += cols[2][1];
        l3.forEach((ln, i2) => txt(x2 + 5, y - 10.5 - i2 * LD, ln, { size: FS }));
        y -= h;
        page.drawLine({ start: { x: LX, y }, end: { x: LX + LW, y }, thickness: 0.5, color: C.line });
      }
    }
    /* Impaginazione: la matrice che non sta nella pagina A3 riprende nel
     * corpo del report (sezione 3), dove le famiglie sono complete. */
    if (matriceTroncata) {
      y -= 4;
      txt(LX, y, '\u2192 La matrice prosegue nel corpo del report (sezione 3, matrice di controllo): voci restanti per tutte le famiglie.', { bold: true, size: 7.6, color: C.navy });
      y -= 10;
    }
    /* Facoltative non ricevute: una nota sola. */
    y -= 6;
    const facoltative = val.righe.filter((r) => !r.item.obbligatoria && !(r.v.files || []).length && voceAttiva(r.item, p)).map((r) => r.item.titolo);
    if (facoltative.length) {
      for (const ln of wr('Facoltative non ricevute (' + facoltative.length + ' voci): ' + facoltative.join('; ') + '. Voci [nuova]: integrazioni della check list v4 (cassetto fiscale del cedente).', 7.2, LW)) {
        if (y < 60) break;
        txt(LX, y, ln, { size: 7.2, color: C.grey });
        y -= 8.8;
      }
    }
    const nonApplicabili = val.righe.filter((r) => !voceAttiva(r.item, p) && r.item.obbligatoria).map((r) => r.item.titolo);
    if (nonApplicabili.length) {
      y -= 4;
      const noteNA = wr('Voci non applicabili alla condizione della pratica (' + nonApplicabili.length + '): ' + nonApplicabili.join('; ') + '.', 7.2, LW);
      noteNA.slice(0, 2).forEach((ln, i) => txt(LX, y - i * 8.8, ln, { size: 7.2, color: C.grey }));
      if (noteNA.length > 2) txt(LX, y - 17.6, 'Dettaglio nel corpo del report.', { size: 7.2, color: C.grey });
    }

    /* ── Colonna destra: blocchi leggibili, senza colonne strette ── */
    let ry = top;
    const bottom = 76;
    const boxTitolo = (titolo, col) => {
      page.drawRectangle({ x: RX, y: ry - 15, width: RW, height: 15, color: col });
      txt(RX + 7, ry - 11, titolo, { bold: true, size: 8, color: C.white });
      ry -= 15;
    };
    const numList = (items, col) => {
      const shown = items.slice(0, 3);
      for (let i = 0; i < shown.length; i++) {
        const all = wr((i + 1) + '. ' + shown[i], 7.5, RW - 20);
        const ls = all.slice(0, 2);
        if (all.length > 2) ls[1] = ls[1].replace(/\s*\S*$/, '') + ' \u2026';
        const h = ls.length * 9 + 4;
        if (ry - h < bottom) break;
        ls.forEach((ln, j2) => txt(RX + 7, ry - 8 - j2 * 9, ln, { size: 7.5, color: j2 === 0 ? col : C.ink }));
        ry -= h;
      }
      if (items.length > shown.length && ry - 9 >= bottom) {
        txt(RX + 7, ry, '+ ' + (items.length - shown.length) + ' voci nel corpo del report', { size: 7, color: C.grey });
        ry -= 10;
      }
    };
    boxTitolo('BLOCCANTI: DA RISOLVERE PRIMA DI PRESENTARE IL CREDITO', C.red);
    ry -= 4;
    const bloccantiA3 = val.righe.filter((r) => r.item.critica && voceAttiva(r.item, p)
      && (['mancante', 'difettoso', 'parziale'].includes(r.sv.stato) || !(val.coperturaVoce.get(r.item.codice) || {}).valida))
      .map((r) => r.item.titolo + (nuovaVoce(r) ? ' [nuova]' : '') + ' [' + r.sv.stato.toUpperCase() + ']: ' + (notaDi(r).join('; ') || 'voce da regolarizzare'));
    if (bloccantiA3.length) numList(bloccantiA3, C.red);
    else { txt(RX + 7, ry - 8, 'Nessun bloccante aperto', { size: 8, color: C.grn }); ry -= 14; }
    ry -= 6;
    boxTitolo('ANOMALIE INCROCIATE (DA VERIFICARE DALL\u2019OPERATORE)', C.amb);
    ry -= 4;
    if (anomalie && anomalie.length) numList(anomalie, C.amb);
    else { txt(RX + 7, ry - 8, 'Nessuna anomalia rilevata dai controlli automatici', { size: 8, color: C.grey }); ry -= 14; }
    ry -= 6;
    boxTitolo('PIANO DI RIMEDIO (richieste raggruppate per famiglia)', C.navy);
    ry -= 3;
    txt(RX + 7, ry, 'Voce  \u00b7  Azione  \u00b7  Resp.  \u00b7  Scad.', { bold: true, size: 7.2, color: C.grey });
    ry -= 12;
    const rimedioFonte = (p.rimedio || []).length ? p.rimedio : (val.rimedioRiepilogo || val.rimedioProposto || []);
    let rimediDisegnati = 0;
    for (const r of rimedioFonte) {
      const dataBreve = (ts) => (ts ? new Date(ts).toISOString().slice(0, 10) : '-');
      const grouped = Array.isArray(r.codici) && r.codici.length > 1;
      const azione = grouped
        ? 'richiedere al cedente i documenti della famiglia ' + String(r.anomalia || '').replace(/^.*Famiglia\s+/, '') + ' (' + r.codici.length + ' voci); elenco completo nel report'
        : (r.azione || '-');
      const titolo = wr(r.anomalia || '-', 7.4, RW - 14).slice(0, 2);
      const azioneRighe = wr('Azione: ' + azione, 7.2, RW - 14).slice(0, 3);
      const meta = 'Resp. ' + (r.responsabile || '-') + '  \u00b7  Scad. ' + dataBreve(r.scadenza);
      const h = titolo.length * 9 + azioneRighe.length * 9 + 20;
      if (ry - h < bottom) break;
      titolo.forEach((ln, j2) => txt(RX + 7, ry - 8 - j2 * 9, ln, { bold: true, size: 7.4, color: C.navy }));
      let ay = ry - titolo.length * 9 - 5;
      azioneRighe.forEach((ln) => { txt(RX + 7, ay, ln, { size: 7.2 }); ay -= 9; });
      txt(RX + 7, ay - 1, meta, { size: 7, color: C.grey });
      ry -= h;
      page.drawLine({ start: { x: RX, y: ry }, end: { x: RX + RW, y: ry }, thickness: 0.5, color: C.line });
      rimediDisegnati++;
    }
    if (!rimedioFonte.length) txt(RX + 7, ry - 8, 'Nessuna azione proposta.', { size: 7.2, color: C.grey });
    else if (rimediDisegnati < rimedioFonte.length && ry - 9 >= bottom) txt(RX + 7, ry - 2, '... altre azioni complete nel corpo del report', { size: 7, color: C.grey });

    /* ── Footer: metodo e fonte ── */
    page.drawLine({ start: { x: MX, y: 46 }, end: { x: AL - MX, y: 46 }, thickness: 0.5, color: C.line });
    const metodo = 'Metodo: \u00abVerificato\u00bb significa confermato da un operatore. \u00abPresenza\u00bb conta le voci obbligatorie con almeno un file valido (gli archivi chiusi non contano finche\u2019 non sono aperti). Il report accerta presenza, coerenza e tracciabilita\u2019 dei documenti, non la loro validita\u2019 fiscale: la verifica spetta ai professionisti abilitati. I documenti del cedente sono riservati e si consegnano solo ai soggetti previsti dal contratto.';
    let fy = 36;
    for (const ln of wr(metodo, 7, AL - 2 * MX)) { txt(MX, fy, ln, { size: 7, color: C.grey }); fy -= 8.6; }
    txt(MX, 13, 'Fonte dati: pratica ' + p.codice + (p.reportCid ? ', report certificato ' + p.reportCid : '') + (fonte && fonte.manifesto ? ', impronta ' + String(fonte.manifesto).slice(0, 16) + '\u2026' : '') + (fonte && fonte.tsaUrl ? ', marca temporale RFC 3161' + (fonte.qualificata ? ' qualificata' : ' non qualificata') : ''), { size: 7, color: C.grey });
    return page;
  }

  /* Polizze degli asseveratori (KYC): il file arrivato non basta, conta la
   * COPERTURA. Con l'OCR il documento polizza dice fino a quando copre
   * (coperturaAl) e le asseverazioni ENEA portano le loro date: se un'
   * asseverazione e' successiva alla fine della copertura, il rinnovo
   * manca e la due diligence lo vede (esito: da rigenerare). */
  function avvisiPolizza(kycVoci) {
    const voci = Array.isArray(kycVoci) ? kycVoci : [];
    const polizze = (voci.find((v) => v.codice === 'kyc-polizze-as') || { files: [] }).files || [];
    const assev = (voci.find((v) => v.codice === 'kyc-enea') || { files: [] }).files || [];
    const coperture = polizze.map((f) => f.verifica && f.verifica.coperturaAl).filter(Boolean).sort();
    const alMax = coperture.length ? coperture[coperture.length - 1] : null;
    const dateAssev = assev.flatMap((f) => (f.verifica && Array.isArray(f.verifica.date)) ? f.verifica.date : []).sort();
    const ultimaAssev = dateAssev.length ? dateAssev[dateAssev.length - 1] : null;
    const avvisi = [];
    if (polizze.length && !alMax) avvisi.push('polizza presente ma periodo di copertura non riconosciuto: verificare che comprenda la data delle asseverazioni');
    if (alMax && ultimaAssev && ultimaAssev > alMax) {
      avvisi.push('copertura fino al ' + alMax + ' ma asseverazione del ' + ultimaAssev + ': rinnovo della polizza mancante, da rigenerare prima della proposta');
    }
    return avvisi;
  }

  /* Marca temporale RFC 3161 del report (spec v4 P1.2): senza TSA il
   * report NON esce. tsaFn e' iniettabile per i test; in produzione
   * usa la TSA di V6 Sign (V6_TSA_URL). */
  async function marcaTemporaleReport(bytes) {
    if (typeof tsaFn === 'function') {
      try {
        const r = await tsaFn(bytes);
        if (r && r.ok) return Object.assign({}, r, { qualificata: r.qualificata === true });
      } catch (_) { /* TSA non disponibile */ }
      return null;
    }
    const t = require('./app-tsa.js');
    if (!t.urlTsa()) return null;
    try {
      const r = await t.richiediTimestamp(bytes);
      return r && r.ok ? Object.assign({}, r, { qualificata: t.qualificata() }) : null;
    } catch (_) { return null; }
  }

  /* Controlli incrociati automatici (spec v4): multiutenza contro i
   * documenti condominiali, sottotipologia contro il tipo di bonus nei
   * file, aliquota contro le date delle spese, fatture contro bonifici,
   * archivi non aperti, coperture condivise. SEGNALANO, non decidono: la
   * sezione esiste anche quando e' vuota. */
  function anomalieIncrociate(t, p, val) {
    const anomalie = [];
    const fileDi = (codice) => {
      const r = val.righe.find((x) => x.item.codice === codice);
      return r ? (r.v.files || []) : [];
    };
    const testoDi = (codici) => codici.flatMap((c) => fileDi(c).map((f) => normaNome(nomeSenzaFirma(f.nome)))).join(' ');
    const imp = val.importi;
    if (!(imp.nominale > 0) || !(imp.cedibile > 0)) anomalie.push('Importi: nominale e/o cedibile a 0 euro o vuoti: il report non e\u2019 valutabile.');
    if (!p.multiutenza) {
      const condominiali = [];
      for (const cod of ['sb-delibera', 'sb-millesimali', 'sb-piano-riparto']) for (const f of fileDi(cod)) condominiali.push(f.nome);
      const nelNome = ['sb-fatture', 'sb-bonifici', 'sb-sal', 'sb-opzione-ae', 'sb-evidenza-credito']
        .flatMap((c) => fileDi(c).map((f) => f.nome))
        .filter((n) => /millesim|condomin|parti comuni|riparto/i.test(normaNome(nomeSenzaFirma(n))));
      if (condominiali.length || nelNome.length) {
        anomalie.push('Multiutenza dichiarata \u00abno\u00bb, ma sono arrivati documenti condominiali (' + condominiali.concat(nelNome).slice(0, 4).join('; ') + '): correggi l\u2019anagrafica della pratica o sposta i documenti sulla pratica giusta.');
      }
    }
    if (p.sottotipologia === 'ecobonus' && new RegExp('\\bsismabonus\\b').test(testoDi(t.checklist.map((i) => i.codice)))) {
      anomalie.push('Sottotipologia ecobonus, ma nei file compare \u00absismabonus\u00bb: verifica il tipo di intervento e l\u2019asseverazione.');
    }
    const anni = (testoDi(['sb-titolo-edilizio', 'sb-fatture']).match(/\b20[0-9]{2}\b/g) || []).map(Number);
    if (p.credito && p.credito.aliquota === 110 && anni.length && Math.max(...anni) > 2024) {
      anomalie.push('Titolo al 110%, ma tra titolo abilitativo e fatture compaiono anni fino al ' + Math.max(...anni) + ': verificare l\u2019aliquota alla data della spesa.');
    }
    const tokenDi = (n) => new Set((normaNome(nomeSenzaFirma(n)).match(/[0-9]{3,}/g) || []));
    const fatture = fileDi('sb-fatture'), bonifici = fileDi('sb-bonifici');
    if (fatture.length && bonifici.length) {
      const tokenBon = bonifici.map((f) => tokenDi(f.nome));
      const tokenFat = fatture.map((f) => tokenDi(f.nome));
      const abbinato = (tk, tokenLista) => (!tk.size ? true : tokenLista.some((tb) => [...tk].some((x) => tb.has(x))));
      const fatSenza = fatture.filter((f) => !abbinato(tokenDi(f.nome), tokenBon));
      const bonSenza = bonifici.filter((f) => !abbinato(tokenDi(f.nome), tokenFat));
      if (fatSenza.length) anomalie.push('Fatture senza bonifico abbinabile: ' + fatSenza.map((f) => f.nome).slice(0, 5).join('; ') + '.');
      if (bonSenza.length) anomalie.push('Bonifici senza fattura abbinabile: ' + bonSenza.map((f) => f.nome).slice(0, 5).join('; ') + '.');
    }
    const chiusi = [];
    for (const { item, v } of val.righe) for (const f of v.files || []) if (!f.entry && !fileAperto(f.nome)) chiusi.push(item.titolo + ': ' + f.nome);
    if (chiusi.length) anomalie.push('Archivi non ancora aperti (contenuto e date non verificati): ' + chiusi.slice(0, 4).join('; ') + '.');
    for (const { item } of val.righe) {
      const cop = val.coperturaVoce.get(item.codice);
      if (cop && !cop.valida && cop.nota) anomalie.push(item.titolo + ': ' + cop.nota + '.');
    }
    return anomalie;
  }

  /* \u2500\u2500 Coerenza temporale dei documenti della stessa attivita' \u2500\u2500\u2500\u2500
   * Le date estratte dall'OCR (o presenti nel nome del file) vengono
   * messe in sequenza: se due documenti della stessa pratica raccontano
   * la stessa attivita' in un ordine impossibile (visura post prima
   * della pre, APE post prima dell'ante, fine lavori prima del titolo
   * abilitativo, visto di conformita' dopo la comunicazione di opzione,
   * bonifico prima della fattura, documento datato nel futuro), la due
   * diligence lo segnala. Le voci KYC con validita' (DURC, visure,
   * cassetto) scadute alla data del report entrano nella stessa lista.
   * SEGNALE, non verdetto: senza date estratte il controllo tace. */
  function anomalieTemporali(t, p, val, kyc) {
    const anomalie = [];
    const GIORNO = 86400000;
    const dataNome = (nome) => {
      const n = nomeSenzaFirma(String(nome || ''));
      const out = [];
      for (const m of n.matchAll(/\b(\d{2})[/.-](\d{2})[/.-](\d{4})\b/g)) out.push(m[3] + '-' + m[2] + '-' + m[1]);
      for (const m of n.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) out.push(m[1] + '-' + m[2] + '-' + m[3]);
      return out;
    };
    const dateDi = (files) => (files || [])
      .flatMap((f) => ((f.verifica && Array.isArray(f.verifica.date)) ? f.verifica.date : []).concat(dataNome(f.nome)))
      .sort();
    const fileDi = (codice) => {
      const r = val.righe.find((x) => x.item.codice === codice);
      return r ? (r.v.files || []) : [];
    };
    const dataMassima = (files) => {
      const d = dateDi(files);
      return d.length ? d[d.length - 1] : null;
    };
    const confronta = (sotto, filesPrima, filesDopo, messaggio) => {
      const d1 = dataMassima(filesPrima), d0 = dataMassima(filesDopo);
      if (d1 && d0 && d1 > d0) anomalie.push(sotto + ': ' + messaggio(d1, d0) + '.');
    };
    /* Coppie con un ordine obbligatorio: se la data massima del documento
     * che deve venire PRIMA risulta successiva a quella del documento che
     * deve venire DOPO, le date della stessa attivita' discordano. */
    confronta('Visura catastale', fileDi('sb-visura-pre'), fileDi('sb-visura-post'),
      (d1, d0) => 'la pre-intervento e\u2019 datata ' + d1 + ' ma la post-intervento risulta ' + d0 + ': date discordanti per lo stesso immobile');
    confronta('APE', fileDi('sb-ape-ante'), fileDi('sb-ape-post'),
      (d1, d0) => 'la APE ante e\u2019 datata ' + d1 + ' ma la APE post risulta ' + d0 + ': date discordanti per lo stesso immobile');
    confronta('Titolo abilitativo', fileDi('sb-titolo-edilizio'), fileDi('sb-fine-lavori'),
      (d1, d0) => 'il titolo abilitativo e\u2019 datato ' + d1 + ' ma il fine lavori risulta ' + d0 + ': il titolo deve precedere i lavori');
    confronta('Visto di conformita\u2019', fileDi('sb-visto-conformita'), fileDi('sb-opzione-ae'),
      (d1, d0) => 'il visto di conformita\u2019 e\u2019 datato ' + d1 + ' ma la comunicazione di opzione risulta ' + d0 + ': il visto deve precedere la comunicazione');
    confronta('Pagamenti', fileDi('sb-fatture'), fileDi('sb-bonifici'),
      (d1, d0) => 'la fattura piu\u2019 recente e\u2019 datata ' + d1 + ' ma il bonifico piu\u2019 recente risulta ' + d0 + ': bonifico precedente alla fattura, da verificare');
    /* Nessuna data nel futuro: un documento dell'attivita' datato oltre
     * oggi e' una data sbagliata, non un'attivita' non ancora nata. */
    const domani = new Date(now() + GIORNO).toISOString().slice(0, 10);
    for (const { item, v } of val.righe) {
      const fuori = dateDi(v.files).filter((d) => d > domani);
      if (fuori.length) anomalie.push(item.titolo + ': data nel futuro (' + fuori[0] + '): correggere la data del documento.');
    }
    /* Voci KYC con validita' (DURC 60 giorni, visura camerale 90,
     * cassetto 90): scadute alla data del report tornano da richiedere. */
    for (const v of (kyc && kyc.voci) || []) {
      if (v.scaduta && (v.files || []).length) anomalie.push((v.titolo || v.codice) + ': documento scaduto (validita\u2019 ' + v.validitaGiorni + ' giorni dalla data documento): richiederne uno aggiornato.');
    }
    return anomalie;
  }

  async function listaRichiestaDocumentiPdf(p, val) {
    const pdfLib = require('pdf-lib');
    const doc = await pdfLib.PDFDocument.create();
    const helv = await doc.embedFont(pdfLib.StandardFonts.Helvetica);
    const bold = await doc.embedFont(pdfLib.StandardFonts.HelveticaBold);
    const navy = pdfLib.rgb(0.051, 0.137, 0.278);
    const grey = pdfLib.rgb(0.42, 0.478, 0.451);
    const clean = (s) => String(s === undefined || s === null ? '' : s).replace(/[^\x20-\x7E\u00A1-\u00FF\u2018\u2019\u201C\u201D\u2013\u2014\u2022\u2026\u20AC]/g, '?');
    let page;
    let y;
    const newPage = () => {
      page = doc.addPage([W, 841.89]);
      y = 841.89 - 48;
    };
    const ensure = (height) => {
      if (y - height < 48) newPage();
    };
    const wrapped = (text, width, size, font) => {
      const lines = [];
      let current = '';
      for (const word of clean(text).split(/\s+/).filter(Boolean)) {
        const candidate = current ? current + ' ' + word : word;
        if (current && font.widthOfTextAtSize(candidate, size) > width) {
          lines.push(current);
          current = word;
        } else current = candidate;
      }
      if (current || !lines.length) lines.push(current);
      return lines;
    };
    const drawLines = (text, x, width, size, font, color, lineHeight) => {
      const lines = wrapped(text, width, size, font);
      ensure(lines.length * lineHeight + 8);
      for (const line of lines) {
        page.drawText(line, { x, y, size, font, color });
        y -= lineHeight;
      }
      return lines.length;
    };
    newPage();
    page.drawText(clean('LISTA DI RICHIESTA DOCUMENTI'), { x: 48, y, size: 17, font: bold, color: navy });
    y -= 24;
    drawLines(p.codice + ' · ' + (p.etichetta || '') + ' · Cedente ' + p.azienda, 48, W - 96, 9, helv, grey, 12);
    y -= 8;
    page.drawLine({ start: { x: 48, y }, end: { x: W - 48, y }, thickness: 1, color: navy });
    y -= 22;
    drawLines('Nessun documento valido è associato alla pratica. Richiedi al cedente i documenti obbligatori elencati, raggruppati per famiglia.', 48, W - 96, 9, helv, grey, 12);
    y -= 14;
    const t = template(p.tipologia);
    const rows = val.righe.filter((r) => r.item.obbligatoria && voceAttiva(r.item, p)
      && (r.sv.stato !== 'verificato' || !(val.coperturaVoce.get(r.item.codice) || {}).valida));
    const groups = new Map();
    for (const r of rows) {
      const family = matriceDi(t, r.item.codice).famiglia || '—';
      if (!groups.has(family)) groups.set(family, []);
      groups.get(family).push(r);
    }
    for (const [family, items] of groups) {
      ensure(34);
      page.drawText(clean('Famiglia ' + family + ' — ' + (FAMIGLIE_DOC[family] || 'Documenti richiesti')), { x: 48, y, size: 10, font: bold, color: navy });
      y -= 17;
      for (const r of items) {
        const lines = wrapped(r.item.titolo + ' — ' + r.sv.stato.toUpperCase(), W - 130, 8.5, helv);
        ensure(lines.length * 11 + 18);
        page.drawText('•', { x: 50, y, size: 9, font: bold, color: navy });
        for (const line of lines) {
          page.drawText(line, { x: 64, y, size: 8.5, font: helv, color: navy });
          y -= 11;
        }
        page.drawText(clean('Azione: richiedi al cedente il documento completo.'), { x: 64, y, size: 7.5, font: helv, color: grey });
        y -= 18;
      }
      y -= 8;
    }
    if (!groups.size) drawLines('Nessuna voce obbligatoria da richiedere: verifica la copertura dei file associati.', 48, W - 96, 9, helv, grey, 12);
    y -= 10;
    ensure(45);
    drawLines('Documento operativo non certificato: nessun CID, deposito o marca temporale è stato emesso per questa lista.', 48, W - 96, 8, helv, grey, 11);
    return Buffer.from(await doc.save());
  }

  async function reportPdf(id, tenant) {
    const p = mio(id, tenant);
    if (!p) return null;
    const pdfLib = require('pdf-lib');
    const pagina = require('./certificato-pagina.js');
    const kyc = viewScheda(scheda(p.tenant));
    const dati = datiReport(p, kyc);
    const t = template(p.tipologia);
    const val = valuta(p);
    const ec = val.esitoCredito;
    const imp = val.importi;
    if (!val.presenzaDettaglio.con) {
      return { pdf: await listaRichiestaDocumentiPdf(p, val), listaRichiesta: true, manifestHash: dati.manifestHash };
    }
    /* Spec v4 P1.1: importi obbligatori per VALUTARE il credito. Ma il
     * report esce comunque come BOZZA NON VALUTABILE: la sua parte A3
     * documentale (cosa e' arrivato, cosa manca, cosa attende conferma)
     * e' utile proprio quando gli importi non ci sono ancora. Senza
     * importi validi il documento non esprime valori e non propone
     * lotti: marca esplicita in copertina e nella raccomandazione. */
    const bozzaImporti = !(imp.nominale > 0) || !(imp.cedibile > 0);
    /* Spec v4 P1.2: nessun report senza marca temporale RFC 3161. */
    const marca = await marcaTemporaleReport(Buffer.from(dati.manifestHash, 'utf8'));
    if (!marca) {
      return { errore: 'Report non emesso: marca temporale non disponibile (TSA non configurata o non raggiungibile). Configura V6_TSA_URL e riprova.' };
    }
    const fmtEuro = (n) => (n || 0).toLocaleString('it-IT') + ' \u20ac';
    const dataBreve = (ts) => (ts ? new Date(ts).toISOString().slice(0, 10) : '');
    const issuedIso = new Date(marca.at || now()).toISOString().replace('T', ' ').slice(0, 19) + 'Z';
    const L = await pagina.creaLayoutCertificato(await pdfLib.PDFDocument.create(), pdfLib, {
      intestazione: 'REPORT DI DUE DILIGENCE N. ' + p.codice,
      titolo: 'Report di due diligence \u2014 ' + t.nome,
      sottotitolo: 'Esito del credito, matrice di controllo per famiglie documentali, piano di rimedio e tracciabilita\u2019: che cosa regge davanti a un acquirente',
      issued: issuedIso,
      tsaOk: true,
      qualificata: marca.qualificata === true
    });

    /* Raccomandazione P1.3/P1.4: prima i bloccanti, poi la verifica da
     * completare, solo dopo le raccomandazioni per esito. */
    const blocco = val.bloccantiPresentazione;
    let raccomandazione;
    if (!val.presentabile) {
      raccomandazione = 'NON PRESENTABILE all\u2019acquirente: voci critiche aperte (' + blocco.slice(0, 5).join('; ') + (blocco.length > 5 ? '; \u2026' : '') + '). Recupera o rigenera i documenti prima di proporre il lotto.';
    } else if (val.conteggi.verificato === 0) {
      raccomandazione = 'Verifica da completare: nessuna voce confermata da un operatore. Completa la riconferma degli esiti prima di proporre il credito.';
    } else {
      raccomandazione = p.raccomandazione || ({
        completo: 'Credito pronto per il lotto vendibile: proponibile all\u2019acquirente al prezzo pieno.',
        incompleto: 'Credito in rimedio: recupera i documenti mancanti e riproponilo nel prossimo lotto.',
        'da-rigenerare': 'Credito in rimedio: fai rigenerare o integrare i documenti difettosi prima della proposta.',
        'da-depurare': 'Credito da escludere dal lotto proposto: tiene il difetto aperto finche\u2019 non si sana.',
        'non-depurabile': 'Credito fuori dal lotto: da valutare a parte come NPL, con informativa piena all\u2019acquirente.'
      }[ec.esito] || '');
    }
    if (bozzaImporti) raccomandazione = 'BOZZA NON VALUTABILE (importi non compilati). ' + raccomandazione;

    /* ── 1. Copertina e sintesi ─────────────────────────── */
    L.section('1. SINTESI E RACCOMANDAZIONE');
    L.kv('Stato del report', bozzaImporti
      ? 'BOZZA NON VALUTABILE: importi nominale/cedibile non compilati. Il report certifica i documenti arrivati, mancanti e in attesa (A3), non il valore del credito: compila gli importi o le quote per la valutazione.'
      : 'valutabile', true);
    L.kv('Codice pratica', p.codice);
    L.kv('Tipologia', t.nome + (t.perimetro ? ' \u2014 ' + t.perimetro : ''));
    L.kv('Etichetta', p.etichetta);
    if (p.sottotipologia) L.kv('Sottotipologia', p.sottotipologia);
    L.kv('Cedente', p.azienda);
    if (p.credito.codiceTributo) L.kv('Codice tributo', p.credito.codiceTributo);
    if (p.credito.tipoIntervento) L.kv('Tipo di intervento', p.credito.tipoIntervento);
    if (p.credito.aliquota != null) L.kv('Aliquota applicata', p.credito.aliquota + '%');
    L.kv('Immobile', [p.immobile.indirizzo, p.immobile.comune, p.immobile.prov, p.immobile.catastale].filter(Boolean).join(' \u2014 ') || '-');
    L.kv('Multiutenza', p.multiutenza ? 'si\u2019' : 'no');
    L.kv('Importo nominale', bozzaImporti ? 'NON COMPILATO (bozza non valutabile)' : fmtEuro(imp.nominale), true);
    L.kv('Importo cedibile (richiesto)', bozzaImporti ? 'NON COMPILATO (bozza non valutabile)' : fmtEuro(imp.cedibile), true);
    const cpa = credibilePerAnnoDi(p);
    if (cpa.righe.length) {
      L.kv('Ancora cedibile come da cassetto', fmtEuro(cpa.totale) + ' al momento del report, anno per anno in sezione 2c'
        + (cpa.daCassetto ? ' (cassetto azienda riconciliato)' : ' (da quote di pratica: cassetto per-anno non riconciliato)'), true);
    }
    /* La NORMA prima dell'esito: natura del credito (cedibile? come si
     * usa?) con la fonte, cosi' l'acquirente sa in che regime si trova. */
    const fis = profiloFiscale(p.tipologia);
    const natura = fis.cedibilita === 'piena'
      ? 'CEDIBILE' + (fis.uso ? ' \u2014 ' + fis.uso : '')
      : fis.cedibilita === 'condizionata'
        ? 'CEDIBILE CON CONDIZIONE' + (fis.condizione ? ' \u2014 ' + fis.condizione : '')
        : fis.cedibilita === 'nessuna'
          ? 'NON CEDIBILE \u2014 ' + (fis.uso || 'si usa in compensazione dal beneficiario')
          : 'PROFILO FISCALE DA VERIFICARE';
    L.kv('Natura del credito', natura, true);
    if (fis.imposteCompensabili && fis.imposteCompensabili.length) {
      L.kv('Compensabile con', fis.imposteCompensabili.join(', ').toUpperCase()
        + (fis.codiciTributo && fis.codiciTributo.length ? ' (codici tributo: ' + fis.codiciTributo.join(', ') + ')' : ''), true);
    }
    if (fis.fonte) L.kv('Fonte del profilo fiscale', fis.fonte);
    L.kv('ESITO DEL CREDITO', (ec.esito || 'incompleto').toUpperCase() + (ec.override ? ' (override dell\u2019operatore: derivato era ' + ec.derivato + ')' : ''));
    L.kv('Significato', ESITO_CREDITO_LABEL[ec.esito] || ESITO_CREDITO_LABEL.incompleto, true);
    L.kv('Presentabile all\u2019acquirente', val.presentabile ? 'SI\u2019' : 'NO: voci critiche aperte (' + blocco.slice(0, 5).join('; ') + (blocco.length > 5 ? '; \u2026' : '') + ')', true);
    L.kv('Raccomandazione', raccomandazione, true);
    /* La raccomandazione dell'operatore resta sempre leggibile: la sistema
     * affianca alla propria, non la sostituisce. */
    if (p.raccomandazione && p.raccomandazione !== raccomandazione) {
      L.kv('Raccomandazione operatore', p.raccomandazione, true);
    }
    if (ec.motivo.length) L.kv('Motivazioni documentali', ec.motivo.slice(0, 8).join(' \u2022 '), true);
    if (ec.motivoProcesso.length) L.kv('Motivi di processo', ec.motivoProcesso.join(' \u2022 '), true);
    /* I due indicatori con il CALCOLO esposto (spec v4 P2.2). */
    L.kv('Presenza documentale', val.presenza + '% (' + val.presenzaDettaglio.con + ' di ' + val.presenzaDettaglio.su + ' voci obbligatorie con almeno un file valido; calcolo: file validi / voci obbligatorie attive)', true);
    L.kv('Verificato', val.verificata + '% (' + val.conteggi.verificato + ' di ' + val.presenzaDettaglio.su + ' voci confermate dall\u2019operatore)', true);
    /* Il cassetto in prima pagina: senza l'estratto la contabilita' del
     * credito (quante quote, quali anni, sospesi/ceduti) non e' verificata
     * e il lotto non parte. Bloccante esplicito, non una nota a fondo pagina. */
    const cassettoUfficiale = (kyc.voci || []).some((v) => (v.codice === 'kyc-cassetto-csv' || v.codice === 'kyc-cassetto-fiscale') && v.stato === 'certificata' && (v.files || []).length);
    L.kv('Cassetto fiscale', cassettoUfficiale ? 'estratto ufficiale ricevuto e verificato' : (p.cassetto && p.cassetto.estratto) ? 'CSV aziendale caricato; estratto ufficiale AE non ricevuto: dati non verificati' : 'estratto NON ricevuto: crediti per anno e stati cassetto non verificabili (bloccante per la due diligence)', true);
    L.kv('Stato della pratica', p.stato + (p.spedizioneId ? ' \u2014 spedizione ' + p.spedizioneId : ''));

    /* ── 2. Tabella per credito ─────────────────────────── */
    L.section('2. QUOTE ANNUALI (UNITA\u2019 VENDIBILE)');
    if ((p.quote || []).length) {
      L.kv('Quote', p.quote.length + ' annualita\u2019', true);
      for (const q of p.quote) {
        const riga = 'Anno ' + q.anno + ': nominale ' + fmtEuro(q.importoNominale)
          + (q.importoCedibile != null ? ', cedibile ' + fmtEuro(q.importoCedibile) : '')
          + (q.protocolloOpzione ? ', protocollo opzione ' + q.protocolloOpzione : '')
          + (q.statoCassetto ? ', cassetto: ' + q.statoCassetto : ', cassetto: non rilevato');
        if (L.y < M + 60) L.newPage();
        L.page.drawText('\u2022', { x: M + 2, y: L.y, size: 8, color: L.MUTED });
        const righe = L.wrapTesto(L.pulito(riga), (t2) => L.tw(t2, 7.8), W - M * 2 - 14);
        for (const ln of righe) {
          L.page.drawText(ln, { x: M + 14, y: L.y, size: 7.8, color: q.statoCassetto === 'attivo' || !q.statoCassetto ? L.INK : L.MUTED });
          L.y -= 10.5;
        }
        L.y -= 2;
      }
    } else {
      L.kv('Quote', 'nessuna quota annuale registrata: il credito vale come unica annualita\u2019', true);
    }

    /* Il valore di cantiere dal cassetto azienda: gli importi dei
     * cedenti (cond\u00f2mini) abbinati a questa pratica, anno per anno,
     * contro le quote assegnate. La ripartizione e\u2019 confermata
     * dall\u2019operatore; qui il report la fotografa con gli scostamenti. */
    const vc = valoreCassettoDiPratica(p);
    if (vc && (vc.cedenti || vc.importo)) {
      L.section(cassettoUfficiale ? '2b. VALORE DEL CANTIERE NEL CASSETTO AZIENDA' : '2b. VALORE DEL CANTIERE NEL CSV AZIENDA (NON VERIFICATO AE)');
      L.kv('Cedenti abbinati', vc.cedenti + ' di ' + (vc.cedentiAssegnati || vc.cedenti) + ' cedenti del cassetto (ripartizione confermata dall\u2019operatore)', true);
      L.kv('Importo cassetto del cantiere', fmtEuro(vc.importo), true);
      const dispPratica = vc.disponibile != null ? vc.disponibile : vc.importo;
      const consumoPratica = vc.consumo || {};
      const noteConsumo = [];
      if (consumoPratica.ceduto) noteConsumo.push('ceduto oltre ' + fmtEuro(consumoPratica.ceduto));
      if (consumoPratica.utilizzato) noteConsumo.push('utilizzato ' + fmtEuro(consumoPratica.utilizzato));
      if (consumoPratica.sospeso) noteConsumo.push('sospeso ' + fmtEuro(consumoPratica.sospeso));
      L.kv('Disponibile alla vendita', fmtEuro(dispPratica)
        + (noteConsumo.length ? ' (su un totale cassetto di ' + fmtEuro(vc.importo) + ': ' + noteConsumo.join(', ') + ')' : ' (intero: nessun movimento che consuma il credito nel CSV caricato)'), true);
      const anniVc = Object.keys(vc.perAnno).map(Number).sort((a, b) => a - b);
      for (const anno of anniVc) {
        const q = (p.quote || []).find((x) => x.anno === anno);
        const quota = q && q.importoNominale != null ? q.importoNominale : null;
        const coerente = quota != null && Math.abs(quota - vc.perAnno[anno]) <= 0.01;
        const dispAnno = (vc.perAnnoDisponibile || {})[anno] != null ? vc.perAnnoDisponibile[anno] : vc.perAnno[anno];
        const soldOut = dispAnno !== vc.perAnno[anno];
        L.kv('Anno ' + anno, 'cassetto ' + fmtEuro(vc.perAnno[anno])
          + (soldOut ? ', disponibile ' + fmtEuro(dispAnno) : '')
          + (quota != null ? ' | quota pratica ' + fmtEuro(quota) + (coerente ? (cassettoUfficiale ? ' - coerente' : ' - coerente con la quota dichiarata (confronto interno, non verificato AE)') : (cassettoUfficiale ? ' - SCOSTAMENTO' : ' - SCOSTAMENTO rispetto alla quota dichiarata (non verificato AE)')) : ' | quota pratica non registrata'), true);
      }
      for (const q of p.quote || []) {
        if (q.anno && vc.perAnno[q.anno] == null) L.kv('Anno ' + q.anno, 'quota pratica ' + fmtEuro(q.importoNominale) + ' ma nessun credito nel cassetto per i cedenti abbinati (da verificare)', true);
      }
    }

    /* Quanto cassetto e' ANCORA CEDIBILE adesso, anno per anno: la foto
     * che il report non dava. Con il cassetto azienda vale il disponibile
     * riconciliato (cassetto meno ceduto/utilizzato/sospeso); senza, lo
     * stato delle quote di pratica. */
    if (cpa.righe.length) {
      L.section('2c. CREDITI ANCORA CEDIBILI PER ANNO (COME DA CASSETTO)');
      L.kv('Al momento del report', fmtEuro(cpa.totale) + ' ancora cedibili'
        + (cpa.daCassetto ? (cassettoUfficiale ? ' (disponibile del cassetto azienda verificato AE: cassetto meno ceduto, utilizzato e sospeso)' : ' (da CSV aziendale, non verificato AE: cassetto meno ceduto, utilizzato e sospeso)') : ' (dalle quote della pratica: cassetto per-anno non riconciliato)'), true);
      for (const r of cpa.righe) {
        if (L.y < M + 60) L.newPage();
        L.page.drawText('\u2022', { x: M + 2, y: L.y, size: 8, color: L.MUTED });
        const riga = 'Anno ' + r.anno + ': ANCORA CEDIBILE ' + fmtEuro(r.cedibile)
          + (r.cassetto != null ? ' su ' + fmtEuro(r.cassetto) + ' di cassetto' : '')
          + ' (' + r.stato + (r.quota != null && r.quota !== r.cassetto ? '; quota pratica ' + fmtEuro(r.quota) : '') + ')';
        const righeCpa = L.wrapTesto(L.pulito(riga), (t2) => L.tw(t2, 7.8), W - M * 2 - 14);
        for (const ln of righeCpa) {
          L.page.drawText(ln, { x: M + 14, y: L.y, size: 7.8, color: r.cedibile > 0 ? L.INK : L.MUTED });
          L.y -= 10.5;
        }
        L.y -= 2;
      }
      L.kv('TOTALE ANCORA CEDIBILE', fmtEuro(cpa.totale), true);
    }

    /* Piano di consumo assistito: per i crediti non cedibili il report
     * risponde a «dove e quando lo consumo», con effetto cassa e tetto
     * di legge. Proposta operativa, sempre firmata dall'operatore. */
    const piano = pianoConsumo(p);
    if (piano.applicabile) {
      L.section('3. PIANO DI CONSUMO (CREDITO NON CEDIBILE)');
      L.kv('Modalita\u2019 d\u2019uso', piano.uso || 'compensazione', true);
      L.kv('Imposte compensabili', piano.imposteCompensabili.join(', ').toUpperCase(), true);
      if (piano.tetto) L.kv('Tetto di compensazione', fmtEuro(piano.tetto.valore) + ' per anno (' + piano.tetto.fonte + ')', true);
      for (const r of piano.righe) {
        const riga = 'Uso ' + r.annoUso + ' (quota ' + r.quotaAnno + '): ' + (r.importo != null ? fmtEuro(r.importo) : 'quota da definire')
          + ' in ' + (r.impostaSuggerita || 'imposta da definire').toUpperCase()
          + (r.avviso ? ' \u2014 AVVISO: ' + r.avviso : '');
        if (L.y < M + 40) L.newPage();
        L.page.drawText('\u2022', { x: M + 2, y: L.y, size: 8, color: L.MUTED });
        const righe = L.wrapTesto(L.pulito(riga), (t2) => L.tw(t2, 7.8), W - M * 2 - 14);
        for (const ln of righe) {
          L.page.drawText(ln, { x: M + 14, y: L.y, size: 7.8, color: r.avviso ? L.MUTED : L.INK });
          L.y -= 10.5;
        }
      }
      L.kv('Effetto cassa totale pianificato', fmtEuro(piano.totalePianificato), true);
      for (const a of piano.avvisi) L.kv('Avviso', a);
      L.kv('Fonte del piano', piano.fonte || 'tabella delle norme');
    }

    const nMatrice = piano.applicabile ? 4 : 3;
    const nAnomalie = nMatrice + 1;
    const nRimedio = nMatrice + 2;
    const nAllegati = nMatrice + 3;
    L.section(nMatrice + '. MATRICE DI CONTROLLO (FAMIGLIE DOCUMENTALI A\u2013F)');
    for (const fam of Object.keys(FAMIGLIE_DOC)) {
      const items = t.checklist.filter((i) => voceAttiva(i, p) && matriceDi(t, i.codice).famiglia === fam);
      if (!items.length) continue;
      if (L.y < M + 60) L.newPage();
      L.y -= 4;
      L.page.drawText(L.pulito('Famiglia ' + fam + ' \u2014 ' + FAMIGLIE_DOC[fam]), { x: M, y: L.y, size: 8.2, font: L.bold, color: L.NAVY });
      L.y -= 12;
      for (const item of items) {
        const r = rigaVoceReport(item, p, val);
        const mat = matriceDi(t, item.codice);
        const riga = item.titolo + ' \u2014 ' + r.stato
          + (item.obbligatoria ? ', obbligatoria' : ', facoltativa')
          + (item.critica ? ', CRITICA' : '')
          + (r.esito && r.esito !== 'ok' ? ', esito: ' + r.esito : '')
          + (r.note ? ' (' + r.note + ')' : '')
          + (mat.criterio ? '. Criterio: ' + mat.criterio : '')
          + (r.esito !== 'ok' ? '. Se non conforme: ' + mat.difetto : '')
          + (r.files ? '. Documento: ' + r.files : '. Nessun documento.');
        if (L.y < M + 60) L.newPage();
        L.page.drawText('\u2022', { x: M + 2, y: L.y, size: 8, color: L.MUTED });
        const righe = L.wrapTesto(L.pulito(riga), (t2) => L.tw(t2, 7.8), W - M * 2 - 14);
        for (const ln of righe) {
          L.page.drawText(ln, { x: M + 14, y: L.y, size: 7.8, color: r.statoVoce === 'verificato' ? L.INK : L.MUTED });
          L.y -= 10.5;
        }
        L.y -= 2;
      }
    }
    const nonApplicabiliReport = t.checklist.filter((i) => i.obbligatoria && !voceAttiva(i, p));
    if (nonApplicabiliReport.length) L.kv('Voci non applicabili alla condizione della pratica', nonApplicabiliReport.map((i) => i.titolo).join('; '), true);

    /* Sezione ANOMALIE INCROCIATE: sempre presente, anche vuota. */
    const anomalie = anomalieIncrociate(t, p, val).concat(anomalieTemporali(t, p, val, kyc));
    L.section(nAnomalie + '. ANOMALIE INCROCIATE (DA VERIFICARE DALL\u2019OPERATORE)');
    if (anomalie.length) {
      for (const a of anomalie) L.kv('Anomalia', a);
    } else {
      L.kv('Anomalie', 'nessuna anomalia rilevata dai controlli automatici');
    }

    /* Piano di rimedio: registrato dall'operatore, altrimenti proposto
     * dal sistema con azione, responsabile e scadenza preimpostati. */
    const rimedioUsato = (p.rimedio || []).length ? p.rimedio : (val.rimedioRiepilogo || val.rimedioProposto);
    L.section(nRimedio + '. PIANO DI RIMEDIO');
    L.kv('Regola', 'prima si recupera il documento, poi si rigenera, poi si depura il credito dal lotto', true);
    L.kv('Origine del piano', (p.rimedio || []).length
      ? 'registrato dall\u2019operatore'
      : 'proposto dal sistema (scadenze: 5 giorni lavorativi, 2 per i documenti semplici); azione, responsabile e scadenza da confermare dalla console', true);
    if (rimedioUsato.length) {
      const ora = now();
      for (const r of rimedioUsato) {
        const riga = (r.anomalia || 'anomalia') + ': azione: ' + (r.azione || 'da definire')
          + (r.responsabile ? ', responsabile: ' + r.responsabile : '')
          + (r.scadenza ? ', scadenza: ' + dataBreve(r.scadenza) + (r.scadenza < ora ? ' (PASSATA: il credito degrada a da-depurare)' : '') : '')
          + (r.costo != null ? ', costo stimato: ' + fmtEuro(r.costo) : '');
        if (L.y < M + 60) L.newPage();
        L.page.drawText('\u2022', { x: M + 2, y: L.y, size: 8, color: L.MUTED });
        const righe = L.wrapTesto(L.pulito(riga), (t2) => L.tw(t2, 7.8), W - M * 2 - 14);
        for (const ln of righe) {
          L.page.drawText(ln, { x: M + 14, y: L.y, size: 7.8, color: L.INK });
          L.y -= 10.5;
        }
        L.y -= 2;
      }
    } else {
      L.kv('Rimedio', ec.esito === 'completo' ? 'nessuno: il credito e\u2019 completo' : 'nessuna azione da compiere');
    }
    L.kv('Lotti pronti', 'completo: lotto vendibile; incompleto/da-rigenerare: rimedio; da-depurare: escluso dal lotto; non-depurabile: NPL a parte', true);

    /* ── Allegati: appendice compatta, nome breve + SHA troncato. ── */
    L.section(nAllegati + '. ALLEGATI E TRACCIABILITA\u2019');
    L.kv('Scheda cedente (KYC)', (kyc.verificata ? 'verificata' : 'non verificata') + ', completezza ' + kyc.completezza + '%');
    for (const avv of avvisiPolizza(kyc.voci)) L.kv('Polizza asseveratore', avv, true);
    const kycVoci = kyc.voci || [];
    const kycInAttesa = kycVoci.filter((v) => (v.files || []).length && v.stato !== 'certificata');
    const kycSenzaDoc = kyc.mancanti.filter((codice) => {
      const v = kycVoci.find((x) => x.codice === codice);
      return !v || !(v.files || []).length;
    });
    const titoloKyc = (codice) => {
      const it = KYC_CEDENTE.find((c) => c.codice === codice);
      return it ? it.titolo : codice;
    };
    L.kv('KYC in attesa di conferma', kycInAttesa.length ? kycInAttesa.map((v) => v.titolo || titoloKyc(v.codice)).join(' \u2022 ') : 'nessuna', true);
    L.kv('KYC senza documento', kycSenzaDoc.length ? kycSenzaDoc.map(titoloKyc).join(' \u2022 ') : 'nessuna', true);
    const allegati = [];
    for (const { v } of val.righe) {
      for (const f of v.files || []) {
        const nomeBreve = String(f.nome).split('/').pop();
        allegati.push(nomeBreve + ' \u2014 SHA ' + String(f.sha256).slice(0, 16) + '\u2026' + (f.cid ? ' \u2014 cert. ' + f.cid : ''));
      }
    }
    L.kv('Appendice dei documenti ricevuti', allegati.length ? allegati.length + ' file' : 'nessuno', true);
    for (const al of allegati) {
      if (L.y < M + 30) L.newPage();
      L.page.drawText(L.pulito(al), { x: M + 110, y: L.y, size: 6.8, color: L.MUTED });
      L.y -= 8.5;
    }
    L.kv('Impronta del manifesto', dati.manifestHash);
    L.kv('Marca temporale', 'RFC 3161 da ' + (marca.tsaUrl || 'TSA') + ' al ' + issuedIso + (marca.qualificata === true ? ' (prestatore qualificato: data certa eIDAS)' : ' (TSA non qualificata: data indicativa, non data certa eIDAS)'), true);
    if (p.reportCid) L.kv('Report certificato precedente', p.reportCid + ' del ' + dataBreve(p.reportAt));
    L.y -= 6;
    const nota = [
      'Il report accerta presenza, coerenza e tracciabilita\u2019 dei documenti, non la loro validita\u2019 fiscale:',
      'la verifica spetta ai professionisti abilitati (visto di conformita\u2019, asseverazione, parere fiscale).',
      'Ogni documento e\u2019 arrivato tramite spedizione certificata V6 Sign (nome, dimensione e SHA-256',
      'con CID di integrit\u00e0; la data certa legale richiede una TSA qualificata). Le norme sul Superbonus e sui termini di',
      'annullamento delle comunicazioni cambiano spesso: prima di ogni operazione si controlla la',
      'versione in vigore. I documenti del cedente sono riservati: il report ne cita esistenza ed',
      'esito e si consegna solo ai soggetti previsti dal contratto. Versione da aggiornare a ogni',
      'consegna o rigenerazione, con data di aggiornamento.'
    ];
    for (const ln of L.wrapTesto(L.pulito(nota.join(' ')), (t2) => L.tw(t2, 7.4), W - M * 2)) {
      if (L.y < M + 30) L.newPage();
      L.page.drawText(ln, { x: M, y: L.y, size: 7.4, color: L.MUTED });
      L.y -= 10;
    }
    await paginaA3Documenti(L, t, p, val, anomalie, { issued: issuedIso, tsaUrl: marca.tsaUrl || null, manifesto: dati.manifestHash, qualificata: marca.qualificata === true, cassettoUfficiale });
    return { pdf: Buffer.from(await L.doc.save()), manifestHash: dati.manifestHash, marca: { at: issuedIso, tsaUrl: marca.tsaUrl || null, qualificata: marca.qualificata === true }, bozza: bozzaImporti };
  }

  function registraReport(id, tenant, cid, hash) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    if (!valuta(p).presenzaDettaglio.con) return { ok: false, error: 'Report non certificabile senza documenti validi: genera la lista di richiesta documenti' };
    p.reportCid = pulisci(cid, 40) || null;
    p.reportHash = /^[0-9a-fA-F]{64}$/.test(String(hash || '')) ? String(hash).toLowerCase() : p.reportHash;
    p.reportAt = now();
    return { ok: true, pratica: view(p) };
  }

  function archiviaPratica(id, tenant) {
    const i = pratiche.findIndex((p) => p.id === String(id || '') && (!tenant || p.tenant === tenant));
    if (i < 0) return { ok: false, error: 'Pratica non trovata' };
    const p = pratiche[i];
    pratiche.splice(i, 1);
    p.archiviata = true;
    p.archiviataAt = now();
    p.aggiornataAt = p.archiviataAt;
    praticheArchiviate.push(p);
    return { ok: true, pratica: view(p) };
  }

  function ripristinaPratica(id, tenant) {
    const i = praticheArchiviate.findIndex((p) => p.id === String(id || '') && (!tenant || p.tenant === tenant));
    if (i < 0) return { ok: false, error: 'Pratica archiviata non trovata' };
    const p = praticheArchiviate[i];
    praticheArchiviate.splice(i, 1);
    delete p.archiviata;
    delete p.archiviataAt;
    p.aggiornataAt = now();
    pratiche.push(p);
    return { ok: true, pratica: view(p) };
  }

  function eliminaPratica(id, tenant) {
    const i = pratiche.findIndex((p) => p.id === String(id || '') && (!tenant || p.tenant === tenant));
    if (i < 0) return false;
    pratiche.splice(i, 1);
    return true;
  }

  function salvaCoerenzaStudio(id, tenant, risultato) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    if (!risultato || typeof risultato !== 'object' || Array.isArray(risultato)) return { ok: false, error: 'Risultato coerenza non valido' };
    p.coerenzaStudio = risultato;
    p.coerenzaStudioAt = now();
    p.aggiornataAt = now();
    return { ok: true, pratica: view(p) };
  }

  function coerenzaStudio(id, tenant) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    return { ok: true, risultato: p.coerenzaStudio || null, executionId: p.coerenzaStudioExecutionId || null, aggiornataAt: p.coerenzaStudioAt || null };
  }

  function registraCoerenzaStudioExecution(id, tenant, executionId) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    p.coerenzaStudioExecutionId = pulisci(executionId, 120) || null;
    p.aggiornataAt = now();
    return { ok: true, executionId: p.coerenzaStudioExecutionId };
  }

  /* Analisi automatica: prende l'elenco dei file delle spedizioni del
   * cedente e collega ciascuno alla voce giusta (KYC prima, poi checklist).
   * Il nome e l'INTERO percorso del file parlano: le cartelle di un archivio
   * annidato dicono il cantiere e la famiglia («.../Mason Gino/Catasto/Ante»).
   * File gia' associati (stesso fileId o stesso SHA-256: le cartelle
   * duplicate non devono associare due volte lo stesso documento) vengono
   * saltati; i non riconosciuti finiscono in 'ambigui' per la classifica
   * manuale. L'esito non tocca: resta 'caricata' finche' l'operatore non lo
   * conferma. */
  function proponiAnalisi(tenant, files) {
    if (!tenant || typeof tenant !== 'string') return { ok: false, error: 'Tenant mancante' };
    const elenco = Array.isArray(files) ? files : [];
    const risultato = { associazioni: [], kyc: [], ambigui: [] };
    /* I pattern parlano la lingua del Superbonus (sb-*), ma un file «fatture»
     * arriva anche su una pratica IVA o Industria 5.0: le voci candidate si
     * espandono a tutti i template che hanno la stessa voce (per suffisso),
     * e decide la pratica che la possiede davvero. */
    const perSuffisso = new Map();
    for (const t of Object.values(TEMPLATES)) {
      for (const i of t.checklist) {
        const s = i.codice.slice(i.codice.indexOf('-') + 1);
        if (!perSuffisso.has(s)) perSuffisso.set(s, []);
        perSuffisso.get(s).push(i.codice);
      }
    }
    /* Instradamento per cantiere: nello stesso cedente ogni pratica e' un
     * cantiere (Mason, Montegrappa, ...); un file che cita il nome del
     * cantiere nel percorso o nel nome deve finire li', non sulla prima
     * pratica del tenant. Contano solo i token che appartengono a UNA pratica
     * sola: a parita' (o senza match) resta il comportamento precedente. */
    const tokenPratica = new Map();
    const conteggioToken = new Map();
    for (const p of pratiche.filter((x) => x.tenant === tenant)) {
      for (const t of tokensCantiere(p)) {
        if (!conteggioToken.has(t)) conteggioToken.set(t, new Set());
        conteggioToken.get(t).add(p.id);
      }
    }
    for (const [t, ids] of conteggioToken) if (ids.size === 1) tokenPratica.set(t, [...ids][0]);

    function praticaCantiere(f) {
      const paroleFile = (normaNome(f.nome) + ' ' + normaNome(f.spedizioneNome)).split(' ').filter(Boolean);
      const punteggi = new Map();
      for (const [t, id] of tokenPratica) {
        for (const w of paroleFile) {
          if (w === t || (t.length >= 5 && w.startsWith(t)) || (w.length >= 6 && t.startsWith(w))) {
            punteggi.set(id, (punteggi.get(id) || 0) + 1);
            break;
          }
        }
      }
      let migliore = null;
      let max = 0;
      let pari = false;
      for (const [id, c] of punteggi) {
        if (c > max) { migliore = id; max = c; pari = false; }
        else if (c === max) pari = true;
      }
      return pari ? null : migliore;
    }

    /* Dedup per SHA-256, per voce: lo stesso documento arrivato in cartelle
     * duplicate (o in spedizioni diverse) non entra due volte. */
    const shaPerVoce = new Map();
    const shaGiaVista = (codice, sha) => !!sha && (shaPerVoce.get(codice) || new Set()).has(sha);
    const segnaSha = (codice, sha) => {
      if (!sha) return;
      if (!shaPerVoce.has(codice)) shaPerVoce.set(codice, new Set());
      shaPerVoce.get(codice).add(sha);
    };
    /* Il file gia' presente su una voce non viene riproposto: lo stesso
     * documento puo' pero' servire sia il KYC che la checklist. Il GEMELLO
     * firmato di un documento gia' associato non riproposto su altre voci:
     * «APE ANTE.pdf.p7m» e' la firma di «APE ANTE.pdf», non l'APE post. */
    const baseGiaUsato = new Set();
    for (const f of elenco) {
      if (!f.fileId) continue;
      let associato = false;
      let giaRappresentato = false;
      const ambigua = (motivo) => risultato.ambigui.push({
        nome: f.nome, spedizioneId: f.spedizioneId, fileId: f.fileId,
        entry: f.entry || undefined, driveFileId: f.driveFileId || undefined, sha256: f.sha256 || undefined, motivo
      });
      /* Gemello firmato: «contratto.pdf.p7m» si analizza come «contratto.pdf».
       * Con il testo (OCR) il CONTENUTO decide prima del nome: le cartelle
       * dell'archivio («Cessione cedente/...») possono far matchare parole
       * che non c'entrano col documento. */
      const nomeBase = nomeSenzaFirma(f.nome);
      /* Il nome del DOCUMENTO decide prima delle cartelle: «Asseverazioni
       * precedenti/Modello comunicazione opzione.pdf» e' un'opzione, non
       * un'asseverazione, perche' la cartella descrive dove sta, non cosa e'.
       * Se il nome non basta si scende alle cartelle, saltando la radice
       * della dataroom («Cessione Deste Denis») che e' il nome della
       * condivisione, non del documento. */
      const segmenti = nomeBase.split('/');
      const senzaRadice = segmenti.slice(1).join('/');
      const pat = (f.testo ? analizzaTesto(f.testo) : null)
        || analizzaNome(segmenti[segmenti.length - 1])
        || analizzaNome(senzaRadice)
        || analizzaNome(f.nome);
      if (!pat) { ambigua('Nome non riconosciuto'); continue; }
      const gemelloDi = nomeBase !== f.nome ? nomeBase : null;
      if (gemelloDi && baseGiaUsato.has(normaNome(gemelloDi))) continue;
      for (const codice of pat.kyc) {
        const item = KYC_CEDENTE.find((i) => i.codice === codice);
        const voce = (scheda(tenant).voci || []).find((x) => x.codice === codice);
        if (!item || !voce) continue;
        if ((voce.files || []).some((x) => x.sha256 && x.sha256 === f.sha256) || shaGiaVista(codice, f.sha256)) continue;
        if (gemelloDi && (voce.files || []).some((x) => nomeSenzaFirma(x.nome) === gemelloDi)) continue;
        const prima = (voce.files || []).some((x) => x.fileId === String(f.fileId) && x.spedizioneId === String(f.spedizioneId));
        if (prima) giaRappresentato = true;
        if ((voce.files || []).length && !item.multipla) continue;
        const esito = voceCedente(tenant, codice, { file: { spedizioneId: f.spedizioneId, fileId: f.fileId, entry: f.entry, sha256: f.sha256, driveFileId: f.driveFileId } });
        if (esito.ok && !prima) {
          associato = true;
          risultato.kyc.push({ voce: codice, file: f.nome, spedizioneId: f.spedizioneId, fileId: f.fileId, entry: f.entry || undefined, driveFileId: f.driveFileId || undefined });
          segnaSha(codice, f.sha256);
          baseGiaUsato.add(normaNome(nomeBase));
          break;
        }
      }
      const candidati = pat.voci.flatMap((c) => perSuffisso.get(c.slice(c.indexOf('-') + 1)) || [c]);
      const cantiere = praticaCantiere(f);
      for (const codice of candidati) {
        const conVoce = pratiche.filter((x) => x.tenant === tenant && (x.voci || []).some((v) => v.codice === codice));
        let p = cantiere ? conVoce.find((x) => x.id === cantiere) || null : null;
        if (!p) p = conVoce[0] || null;
        if (!p) continue;
        const item = template(p.tipologia).checklist.find((i) => i.codice === codice);
        const voce = p.voci.find((v) => v.codice === codice);
        if (!item || !voce) continue;
        if ((voce.files || []).some((x) => x.sha256 && x.sha256 === f.sha256) || shaGiaVista(codice, f.sha256)) continue;
        if (gemelloDi && (voce.files || []).some((x) => nomeSenzaFirma(x.nome) === gemelloDi)) continue;
        const prima = (voce.files || []).some((x) => x.fileId === String(f.fileId) && x.spedizioneId === String(f.spedizioneId));
        if (prima) giaRappresentato = true;
        if ((voce.files || []).length && !item.multipla) continue;
        const esito = associaFile(p.id, tenant, codice, { spedizioneId: f.spedizioneId, fileId: f.fileId, entry: f.entry, sha256: f.sha256, driveFileId: f.driveFileId });
        if (esito.ok && !prima) {
          associato = true;
          risultato.associazioni.push({ pratica: p.codice, voce: codice, file: f.nome, spedizioneId: f.spedizioneId, fileId: f.fileId, entry: f.entry || undefined, driveFileId: f.driveFileId || undefined });
          segnaSha(codice, f.sha256);
          baseGiaUsato.add(normaNome(nomeBase));
          break;
        }
      }
      if (!associato && !giaRappresentato) ambigua('Nessuna pratica o voce disponibile');
    }
    return { ok: true, analisi: risultato };
  }

  /* ── Cassetto fiscale assistito ─────────────────────────
   * Il PARSE dell'estratto e' euristico (OCR): propone, non decide.
   * L'operatore conferma le quote; solo allora i dati entrano nella
   * pratica e l'esito del credito li rispecchia (sospeso -> da-depurare,
   * ceduto/utilizzato -> non-depurabile). */
  function parsaCassetto(testo) {
    const righe = String(testo || '').split(/\r?\n/).map((r) => r.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const ANNO = /\b(?:anno\s+|esercizio\s+)?(20[2-3][0-9])\b/i;
    const IMPORTO = /(?:\u20ac\s*)?(\d{1,3}(?:[. ]\d{3})*,\d{1,2}|\d{1,3}(?:[. ]\d{3})+|\d{4,})(?:\s*\u20ac)?/;
    const STATI = [
      [/\bsospes[oa]\b/i, 'sospeso'],
      [/\bbloccat[oa]\b/i, 'bloccato'],
      [/\bcedut[oa]\b/i, 'ceduto'],
      [/\butilizzat[oa]\b/i, 'utilizzato']
    ];
    const trovati = new Map();
    for (const riga of righe) {
      const anno = ANNO.exec(riga);
      if (!anno) continue;
      const y = Number(anno[1]);
      if (y < 2020 || y > 2035) continue;
      const rigaSenzaAnno = riga.replace(ANNO, ' ');
      const importo = IMPORTO.exec(rigaSenzaAnno);
      let stato = null;
      for (const [re, nome] of STATI) if (re.test(riga)) { stato = nome; break; }
      const rec = { anno: y, importoNominale: importo ? Number(importo[1].replace(/[. ]/g, '').replace(',', '.')) : null, statoCassetto: stato, riga: riga.slice(0, 120) };
      const prev = trovati.get(y);
      if (!prev || (stato && !prev.statoCassetto) || (importo && prev.importoNominale == null)) trovati.set(y, rec);
    }
    return { ok: true, righe: Array.from(trovati.values()).sort((a, b) => a.anno - b.anno) };
  }

  /* Confronto estratto <-> quote della pratica: ogni differenza e' una
   * discrepanza da confermare o correggere a mano. */
  function riconciliaCassetto(id, tenant, righe) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    const quoteRilevate = Array.isArray(righe) ? righe : [];
    const discrepanze = [];
    const anni = new Set((p.quote || []).map((q) => q.anno).concat(quoteRilevate.map((q) => q.anno)));
    for (const anno of Array.from(anni).sort()) {
      const attuale = (p.quote || []).find((q) => q.anno === anno) || null;
      const rilevato = quoteRilevate.find((q) => q.anno === anno) || null;
      if (!attuale && rilevato) { discrepanze.push({ anno, campo: 'quota', attuale: 'assente', rilevato: rilevato.statoCassetto || 'presente', proposta: rilevato }); continue; }
      if (attuale && !rilevato) { discrepanze.push({ anno, campo: 'quota', attuale: 'presente', rilevato: 'non trovata nell\u2019estratto', proposta: null }); continue; }
      if (attuale.importoNominale != null && rilevato.importoNominale != null && Math.abs(attuale.importoNominale - rilevato.importoNominale) > 0.01) {
        discrepanze.push({ anno, campo: 'importo', attuale: attuale.importoNominale, rilevato: rilevato.importoNominale, proposta: Object.assign({}, attuale, { importoNominale: rilevato.importoNominale }) });
      }
      if ((attuale.statoCassetto || null) !== (rilevato.statoCassetto || null)) {
        discrepanze.push({ anno, campo: 'statoCassetto', attuale: attuale.statoCassetto || 'non rilevato', rilevato: rilevato.statoCassetto || 'non rilevato', proposta: Object.assign({}, attuale, { statoCassetto: rilevato.statoCassetto || attuale.statoCassetto }) });
      }
    }
    return { ok: true, discrepanze, righeRilevate: quoteRilevate, riconciliato: discrepanze.length === 0 };
  }

  function confermaCassetto(id, tenant, payload) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    if (payload && payload.quote !== undefined) {
      if (!Array.isArray(payload.quote)) return { ok: false, error: 'Le quote del cassetto devono essere una lista' };
      const qe = normalizzaQuote(payload.quote);
      if (!qe.ok) return qe;
      p.quote = qe.quote;
    }
    if (payload && payload.estratto && typeof payload.estratto === 'object') {
      p.cassetto.estratto = {
        spedizioneId: pulisci(payload.estratto.spedizioneId, 40) || null,
        fileId: pulisci(payload.estratto.fileId, 40) || null,
        nome: pulisci(payload.estratto.nome, 200) || null,
        sha256: /^[0-9a-fA-F]{64}$/.test(String(payload.estratto.sha256 || '')) ? payload.estratto.sha256 : null,
        cid: pulisci(payload.estratto.cid, 40) || null
      };
    }
    if (payload && payload.discrepanze !== undefined) {
      if (!Array.isArray(payload.discrepanze)) return { ok: false, error: 'Le discrepanze devono essere una lista' };
      p.cassetto.discrepanze = payload.discrepanze.slice(0, 50).map((d) => ({
        anno: Number(d && d.anno) || null,
        campo: pulisci(d && d.campo, 30) || null,
        attuale: pulisci(d && d.attuale, 60) || null,
        rilevato: pulisci(d && d.rilevato, 60) || null
      }));
    }
    p.cassetto.riconciliatoAt = now();
    const fonte = payload && payload.fonte && typeof payload.fonte === 'object' ? payload.fonte : null;
    p.cassetto.fonte = fonte ? {
      spedizioneId: pulisci(fonte.spedizioneId, 40) || null,
      fileId: pulisci(fonte.fileId, 40) || null,
      nome: pulisci(fonte.nome, 200) || null,
      ocr: fonte.ocr === true
    } : (pulisci(payload && payload.fonte, 40) || 'ocr-estratto');
    p.aggiornataAt = now();
    return { ok: true, pratica: view(p) };
  }

  /* ── Cassetto fiscale a livello AZIENDA (cedente) ──────
   * Il cassetto e\u2019 uno per azienda, non per cantiere: qui arriva
   * l\u2019export «Lista Movimenti» (CSV della Piattaforma AE, storia
   * completa delle cessioni) e/o il PDF «Monitoraggio crediti
   * tracciabili» (stato per codice tributo e anno, con residuo cedibile).
   * Le pratiche-cantiere del cedente condividono questo cassetto: la
   * riconciliazione somma le quote delle pratiche e le confronta col
   * cassetto, evidenzia le quote non assegnate e gli scostamenti. */
  let cassettiAzienda = [];

  function cassettoAziendaDi(tenant) {
    return cassettiAzienda.find((c) => c.tenant === String(tenant || '')) || null;
  }

  function caricaCassettoAzienda(tenant, payload) {
    if (!tenant || typeof tenant !== 'string') return { ok: false, error: 'Tenant del cedente mancante' };
    const tipo = String((payload && payload.tipo) || '').toLowerCase();
    if (tipo !== 'csv' && tipo !== 'pdf') return { ok: false, error: 'Tipo di fonte non valido: csv o pdf' };
    const parse = payload && payload.parse;
    if (!parse || typeof parse !== 'object' || !parse.ok) return { ok: false, error: 'Parse della fonte non valido o senza righe' };
    const f = (payload && payload.fonte) || {};
    let rec = cassettoAziendaDi(tenant);
    if (!rec) { rec = { tenant, caricatoCsvAt: null, caricatoPdfAt: null, fonteCsv: null, fontePdf: null, filtri: [], aggregatoCsv: null, sezioniPdf: [], controlli: [] }; cassettiAzienda.push(rec); }
    const fonte = {
      nome: pulisci(f.nome, 200) || null,
      sha256: /^[0-9a-fA-F]{64}$/.test(String(f.sha256 || '')) ? f.sha256 : null,
      spedizioneId: pulisci(f.spedizioneId, 40) || null,
      fileId: pulisci(f.fileId, 40) || null,
      cid: pulisci(f.cid, 40) || null
    };
    if (tipo === 'csv') {
      const movimenti = Array.isArray(parse.movimenti) ? parse.movimenti : [];
      if (!movimenti.length) return { ok: false, error: 'Il CSV non contiene movimenti' };
      rec.fonteCsv = fonte;
      rec.caricatoCsvAt = now();
      rec.filtri = Array.isArray(parse.filtri) ? parse.filtri.slice(0, 20) : [];
      rec.aggregatoCsv = parse.aggregato || cassettoCsv.aggregaMovimenti(movimenti);
      rec.controlli = Array.isArray(parse.controlli) ? parse.controlli.slice(0, 100) : [];
    } else {
      const sezioni = Array.isArray(parse.sezioni) ? parse.sezioni : [];
      if (!sezioni.length) return { ok: false, error: 'Il PDF del cassetto non contiene sezioni di codice tributo' };
      rec.fontePdf = fonte;
      rec.caricatoPdfAt = now();
      rec.sezioniPdf = sezioni.slice(0, 30).map((s) => ({
        codiceTributo: pulisci(s.codiceTributo, 8) || null,
        descrizione: pulisci(s.descrizione, 120) || null,
        righe: (Array.isArray(s.righe) ? s.righe : []).slice(0, 40).map((r) => ({
          anno: Number(r.anno) || null,
          creditiRicevuti: r.creditiRicevuti || null,
          creditiCeduti: r.creditiCeduti || null,
          fruibiliF24: r.fruibiliF24 != null ? r.fruibiliF24 : null,
          cedibilita: r.cedibilita || null,
          residuo: r.residuo != null ? r.residuo : null,
          residuoCedibile: r.residuoCedibile != null ? r.residuoCedibile : null
        })),
        totale: s.totale || null
      }));
      if (Array.isArray(parse.controlli) && parse.controlli.length) {
        rec.controlli = rec.controlli.concat(parse.controlli.slice(0, 100)).slice(0, 200);
      }
    }
    return { ok: true, cassetto: viewCassettoAzienda(rec) };
  }

  function viewCassettoAzienda(rec) {
    if (!rec) return null;
    return {
      tenant: rec.tenant,
      caricatoCsvAt: rec.caricatoCsvAt,
      caricatoPdfAt: rec.caricatoPdfAt,
      fonteCsv: rec.fonteCsv,
      fontePdf: rec.fontePdf,
      filtri: rec.filtri,
      aggregatoCsv: rec.aggregatoCsv,
      sezioniPdf: rec.sezioniPdf,
      controlli: rec.controlli,
      ripartizione: rec.ripartizione || [],
      ripartizioneAt: rec.ripartizioneAt || null
    };
  }

  /* Riconciliazione a tre livelli, ognuno con le sue anomalie:
   * 1) CSV «Lista Movimenti» contro PDF del cassetto (per codice e anno):
   *    se non tornano, o l\u2019export ha filtri che escludono movimenti o
   *    il PDF non e\u2019 aggiornato.
   * 2) Quote delle pratiche contro cassetto (per anno): la somma delle
   *    quote assegnate ai cantieri deve tornare col cassetto; la parte
   *    non assegnata va dichiarata, non nascosta.
   * 3) Stati: se una quota risulta sospeso/bloccato/ceduto/utilizzato nel
   *    PDF ma la pratica la tiene attiva, e\u2019 un\u2019anomalia da
   *    correggere prima della proposta all\u2019acquirente. */
  function listaCassettiAzienda() {
    return cassettiAzienda.map(viewCassettoAzienda);
  }

  function riconciliaAzienda(tenant) {
    const rec = cassettoAziendaDi(tenant);
    if (!rec) return { ok: false, error: 'Cassetto azienda non caricato per questo cedente' };
    const lista = pratiche.filter((p) => p.tenant === tenant);
    const anomalie = [];

    let scostamentiAE = [];
    if (rec.aggregatoCsv && rec.sezioniPdf.length) {
      scostamentiAE = cassettoCsv.riconciliaConCassettoPdf(rec.aggregatoCsv, rec.sezioniPdf).scostamenti;
      for (const s of scostamentiAE) anomalie.push('Cassetto ' + s.codiceTributo + ' anno ' + s.anno + ': CSV ' + s.csv.toLocaleString('it-IT') + ' \u20ac contro PDF ' + s.pdf.toLocaleString('it-IT') + ' \u20ac (' + s.spiegazione + ')');
    }

    const quoteVsCassetto = [];
    const tributiPratiche = new Set(lista.map((p) => (p.credito && p.credito.codiceTributo) || null).filter(Boolean));
    const perAnnoCassetto = new Map();
    if (rec.aggregatoCsv) {
      for (const r of rec.aggregatoCsv.perCodiceAnno || []) {
        if (tributiPratiche.size && r.codiceTributo && !tributiPratiche.has(r.codiceTributo)) continue;
        perAnnoCassetto.set(r.anno, Number(((perAnnoCassetto.get(r.anno) || 0) + r.importo).toFixed(2)));
      }
    }
    if (!perAnnoCassetto.size && rec.sezioniPdf.length) {
      for (const sez of rec.sezioniPdf) {
        for (const r of sez.righe || []) {
          perAnnoCassetto.set(r.anno, Number(((perAnnoCassetto.get(r.anno) || 0) + ((r.creditiRicevuti || {}).accettati || 0)).toFixed(2)));
        }
      }
    }
    const anni = new Set(perAnnoCassetto.keys());
    for (const p of lista) for (const q of p.quote || []) if (q.anno) anni.add(q.anno);
    for (const anno of Array.from(anni).sort((a, b) => a - b)) {
      const praticheSum = Number(lista.reduce((s, p) => {
        const q = (p.quote || []).find((x) => x.anno === anno);
        return s + (q && q.importoNominale != null ? q.importoNominale : 0);
      }, 0).toFixed(2));
      const cassetto = perAnnoCassetto.get(anno) || null;
      const differenza = cassetto != null ? Number((cassetto - praticheSum).toFixed(2)) : null;
      const nonAssegnata = differenza != null && differenza > 0.01 ? differenza : 0;
      quoteVsCassetto.push({ anno, pratiche: praticheSum, cassetto, differenza, nonAssegnata });
      if (cassetto != null && Math.abs(differenza) > 0.01) {
        anomalie.push('Anno ' + anno + ': quote pratiche ' + praticheSum.toLocaleString('it-IT') + ' \u20ac contro cassetto ' + cassetto.toLocaleString('it-IT') + ' \u20ac (differenza ' + differenza.toLocaleString('it-IT') + ' \u20ac)');
      }
    }

    const statiFuori = [];
    if (rec.sezioniPdf.length) {
      for (const p of lista) {
        for (const q of p.quote || []) {
          for (const sez of rec.sezioniPdf) {
            const r = (sez.righe || []).find((x) => x.anno === q.anno);
            if (!r) continue;
            const residuo = r.residuoCedibile != null ? r.residuoCedibile : r.residuo;
            if (residuo != null && residuo <= 0.01 && (!q.statoCassetto || q.statoCassetto === 'attivo')) {
              statiFuori.push({ praticaCodice: p.codice, anno: q.anno, statoQuota: q.statoCassetto || 'attivo', cassetto: 'ceduto o esaurito (residuo ' + residuo + ')' });
              anomalie.push('Pratica ' + p.codice + ' anno ' + q.anno + ': quota ancora attiva ma nel cassetto il residuo e\u2019 esaurito');
            }
          }
        }
      }
    }

    /* Valore di cantiere dal cassetto: con la ripartizione confermata,
     * ogni pratica vale quanto i crediti dei suoi cond\u00f2mini nel
     * cassetto; la differenza con le quote assegnate e\u2019 un\u2019anomalia. */
    const ripMap = new Map((rec.ripartizione || []).map((r) => [r.cf, r.praticaCodice]));
    const valoriCantieri = [];
    if (ripMap.size) {
      const perPratica = new Map();
      for (const r of ((rec.aggregatoCsv || {}).perCedenteAnno) || []) {
        const cod = ripMap.get(r.cedente);
        if (!cod) continue;
        if (!perPratica.has(cod)) perPratica.set(cod, { praticaCodice: cod, importo: 0, perAnno: {}, disponibile: 0, perAnnoDisponibile: {}, cedenti: new Set() });
        const vp = perPratica.get(cod);
        vp.importo = Number((vp.importo + r.importo).toFixed(2));
        vp.perAnno[r.anno] = Number(((vp.perAnno[r.anno] || 0) + r.importo).toFixed(2));
        const disp = r.disponibile != null ? r.disponibile : r.importo;
        vp.disponibile = Number(((vp.disponibile || 0) + disp).toFixed(2));
        vp.perAnnoDisponibile[r.anno] = Number(((vp.perAnnoDisponibile[r.anno] || 0) + disp).toFixed(2));
        vp.cedenti.add(r.cedente);
      }
      for (const cod of Array.from(perPratica.keys()).sort()) {
        const v = perPratica.get(cod);
        const pr = lista.find((x) => x.codice === cod);
        const quotePerAnno = {};
        if (pr) for (const q of pr.quote || []) if (q.anno) quotePerAnno[q.anno] = q.importoNominale != null ? q.importoNominale : null;
        const scostamenti = [];
        const anni2 = new Set(Object.keys(v.perAnno).map(Number).concat(Object.keys(quotePerAnno).map(Number)));
        for (const anno of Array.from(anni2).sort((a, b) => a - b)) {
          const cassetto = v.perAnno[anno] || 0;
          const quote = quotePerAnno[anno] != null ? quotePerAnno[anno] : 0;
          if (pr && quotePerAnno[anno] != null && Math.abs(cassetto - quote) > 0.01) {
            scostamenti.push({ anno, cassetto, quote });
            anomalie.push('Cantiere ' + cod + ' anno ' + anno + ': cassetto ' + cassetto.toLocaleString('it-IT') + ' \u20ac contro quote ' + quote.toLocaleString('it-IT') + ' \u20ac');
          }
        }
        valoriCantieri.push({
          praticaCodice: cod,
          etichetta: pr ? pr.etichetta : null,
          importo: v.importo,
          disponibile: v.disponibile,
          perAnno: v.perAnno,
          perAnnoDisponibile: v.perAnnoDisponibile,
          cedenti: v.cedenti.size,
          quoteAssegnate: quotePerAnno,
          scostamenti
        });
      }
    }

    return { ok: true, riconciliato: anomalie.length === 0, scostamentiAE, quoteVsCassetto, statiFuori, valoriCantieri, anomalie, generataAt: now() };
  }

  /* Abbinamento cedenti del CSV ai cantieri: il CSV dell\u2019Agenzia non ha
   * la dimensione cantiere, ma i cedenti sono i cond\u00f2mini e ogni pratica
   * porta i loro CF nei nomi dei documenti (comunicazioni di opzione,
   * delibere, tabelle millesimali). Il sistema PROPONE l\u2019abbinamento
   * (un CF presente in una sola pratica), segnala gli ambigui e i CF
   * senza cantiere, e ricorda che la conferma resta all\u2019operatore. */
  function cfsDiPratica(p, schedaRec) {
    const testi = [];
    for (const v of p.voci || []) for (const f of v.files || []) testi.push(String((f && f.nome) || ''));
    if (schedaRec) for (const v of schedaRec.voci || []) for (const f of v.files || []) testi.push(String((f && f.nome) || ''));
    const trovati = new Set();
    const re = /[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]/g;
    for (const t of testi) {
      const s = t.toUpperCase();
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(s))) trovati.add(m[0]);
    }
    return trovati;
  }

  function perCedenteDaCsv(rec) {
    const perCf = new Map();
    for (const r of ((rec.aggregatoCsv || {}).perCedenteAnno) || []) {
      if (!perCf.has(r.cedente)) perCf.set(r.cedente, { cf: r.cedente, importo: 0, perAnno: {} });
      const a = perCf.get(r.cedente);
      a.importo = Number((a.importo + r.importo).toFixed(2));
      a.perAnno[r.anno] = Number(((a.perAnno[r.anno] || 0) + r.importo).toFixed(2));
    }
    return perCf;
  }

  function proponiRipartizione(tenant) {
    const rec = cassettoAziendaDi(tenant);
    if (!rec || !rec.aggregatoCsv) return { ok: false, error: 'Cassetto azienda non caricato: prima carica il CSV della Lista Movimenti' };
    const lista = pratiche.filter((p) => p.tenant === tenant);
    const schedaRec = scheda(tenant);
    const perCf = perCedenteDaCsv(rec);
    const confermati = new Map((rec.ripartizione || []).map((r) => [r.cf, r.praticaCodice]));
    const assegnazioni = [];
    const ambigui = [];
    const nonTrovati = [];
    for (const [cf, dati] of perCf) {
      const confermato = confermati.get(cf);
      if (confermato) {
        assegnazioni.push({ cf, praticaCodice: confermato, importo: dati.importo, perAnno: dati.perAnno, stato: 'confermato' });
        continue;
      }
      const praticheCon = lista.filter((p) => cfsDiPratica(p, schedaRec).has(cf)).map((p) => p.codice);
      if (praticheCon.length === 1) assegnazioni.push({ cf, praticaCodice: praticheCon[0], importo: dati.importo, perAnno: dati.perAnno, stato: 'proposto' });
      else if (praticheCon.length > 1) ambigui.push({ cf, importo: dati.importo, pratiche: praticheCon });
      else nonTrovati.push({ cf, importo: dati.importo });
    }
    assegnazioni.sort((a, b) => a.praticaCodice.localeCompare(b.praticaCodice) || b.importo - a.importo);
    const usati = new Set(assegnazioni.map((a) => a.praticaCodice).concat(ambigui.flatMap((a) => a.pratiche)));
    const senzaCedenti = lista.filter((p) => !usati.has(p.codice)).map((p) => p.codice);
    return {
      ok: true,
      ripartizione: assegnazioni,
      ambigui,
      nonTrovati,
      senzaCedenti,
      confermataAt: rec.ripartizioneAt || null
    };
  }

  function confermaRipartizione(tenant, assegnazioni) {
    const rec = cassettoAziendaDi(tenant);
    if (!rec || !rec.aggregatoCsv) return { ok: false, error: 'Cassetto azienda non caricato: prima carica il CSV della Lista Movimenti' };
    if (!Array.isArray(assegnazioni)) return { ok: false, error: 'Le assegnazioni devono essere una lista' };
    const lista = pratiche.filter((p) => p.tenant === tenant);
    const codici = new Set(lista.map((p) => p.codice));
    const rip = [];
    for (const a of assegnazioni.slice(0, 5000)) {
      const cf = pulisci(a && a.cf, 20).toUpperCase();
      const pc = pulisci(a && a.praticaCodice, 20);
      if (!cf || !pc) return { ok: false, error: 'Assegnazione senza codice fiscale o pratica' };
      if (!codici.has(pc)) return { ok: false, error: 'Pratica \u00ab' + pc + '\u00bb non esiste per questo cedente' };
      rip.push({ cf, praticaCodice: pc });
    }
    rec.ripartizione = rip;
    rec.ripartizioneAt = now();
    return { ok: true, assegnati: rip.length, cassetto: viewCassettoAzienda(rec) };
  }

  /* Valore di cantiere dal cassetto: per la pratica, gli importi dei
   * cedenti abbinati (ripartizione confermata), anno per anno, contro le
   * quote assegnate. E\u2019 il numero che l\u2019A3 del cantiere mostra:
   * quanto vale la pratica secondo l\u2019Agenzia, non secondo la stima. */
  function valoreCassettoDiPratica(p) {
    const rec = cassettoAziendaDi(p.tenant);
    if (!rec || !rec.aggregatoCsv || !Array.isArray(rec.ripartizione) || !rec.ripartizione.length) return null;
    const cfs = new Set(rec.ripartizione.filter((r) => r.praticaCodice === p.codice).map((r) => r.cf));
    if (!cfs.size) return { praticaCodice: p.codice, importo: 0, perAnno: {}, cedenti: 0, cedentiAssegnati: 0 };
    const perAnno = {};
    const perAnnoDisponibile = {};
    let importo = 0;
    let disponibile = 0;
    const consumo = { ceduto: 0, utilizzato: 0, sospeso: 0 };
    for (const r of ((rec.aggregatoCsv || {}).perCedenteAnno) || []) {
      if (!cfs.has(r.cedente)) continue;
      perAnno[r.anno] = Number(((perAnno[r.anno] || 0) + r.importo).toFixed(2));
      importo = Number((importo + r.importo).toFixed(2));
      const disp = r.disponibile != null ? r.disponibile : r.importo;
      perAnnoDisponibile[r.anno] = Number(((perAnnoDisponibile[r.anno] || 0) + disp).toFixed(2));
      disponibile = Number((disponibile + disp).toFixed(2));
      for (const k of ['ceduto', 'utilizzato', 'sospeso']) {
        if (r[k]) consumo[k] = Number((consumo[k] + r[k]).toFixed(2));
      }
    }
    const totaleCedenti = perCedenteDaCsv(rec).size;
    return { praticaCodice: p.codice, importo, disponibile, perAnno, perAnnoDisponibile, consumo, cedenti: cfs.size, cedentiAssegnati: totaleCedenti };
  }

  /* I crediti ANCORA CEDIBILI al momento del report, anno per anno, come
   * da cassetto: con il cassetto azienda riconciliato vale il disponibile
   * del CSV (cassetto meno ceduto/utilizzato/sospeso); senza, le quote di
   * pratica col loro stato cassetto. E' la fotografia che l'acquirente
   * legge: quanto cassetto e' davvero vendibile oggi. */
  function credibilePerAnnoDi(p) {
    const vc = valoreCassettoDiPratica(p);
    const anni = new Set([
      ...Object.keys((vc && vc.perAnno) || {}).map(Number),
      ...((p.quote || []).map((q) => q.anno).filter(Boolean))
    ]);
    const righe = [...anni].sort((a, b) => a - b).map((anno) => {
      const q = (p.quote || []).find((x) => x.anno === anno);
      if (vc && vc.perAnno[anno] != null) {
        const cassetto = vc.perAnno[anno];
        const cedibile = vc.perAnnoDisponibile && vc.perAnnoDisponibile[anno] != null ? vc.perAnnoDisponibile[anno] : cassetto;
        return { anno, cassetto, cedibile, stato: cedibile < cassetto - 0.01 ? 'parzialmente consumato o vincolato' : 'disponibile', quota: q && q.importoNominale != null ? q.importoNominale : null };
      }
      const stato = (q && q.statoCassetto) || 'non rilevato';
      const base = q && q.importoCedibile != null ? q.importoCedibile : (q && q.importoNominale) || 0;
      return { anno, cassetto: q && q.importoNominale != null ? q.importoNominale : null, cedibile: stato === '' || stato === 'attivo' ? base : 0, stato, quota: q && q.importoNominale != null ? q.importoNominale : null };
    });
    return { righe, totale: Number(righe.reduce((s, r) => s + (r.cedibile || 0), 0).toFixed(2)), daCassetto: !!(vc && vc.perAnno && Object.keys(vc.perAnno).length) };
  }

  /* Il report del portafoglio azienda: il cassetto e\u2019 uno, le pratiche
   * sono tanti. Il PDF mostra il cassetto per codice tributo e anno, la
   * riconciliazione con gli scostamenti evidenziati, le quote non
   * assegnate e i lotti pronti: la fotografia che l\u2019acquirente
   * dell\u2019intero portafoglio legge prima della proposta. */
  async function reportAziendaPdf(tenant) {
    const rec = cassettoAziendaDi(tenant);
    if (!rec) return null;
    const lista = pratiche.filter((p) => p.tenant === tenant);
    const ric = riconciliaAzienda(tenant);
    const pf = portafoglio(tenant).portafoglio;
    const pdfLib = require('pdf-lib');
    const pagina = require('./certificato-pagina.js');
    const fmtEuro = (n) => (n == null ? 'non rilevato' : n.toLocaleString('it-IT') + ' \u20ac');
    const L = await pagina.creaLayoutCertificato(await pdfLib.PDFDocument.create(), pdfLib, {
      intestazione: 'REPORT PORTAFOGLIO AZIENDA',
      titolo: 'Cassetto fiscale e portafoglio \u2014 ' + nomeCedente(tenant),
      sottotitolo: 'Il cassetto e\u2019 uno per azienda: qui la storia delle cessioni (Lista Movimenti AE), lo stato per codice tributo e anno (Monitoraggio crediti), la riconciliazione con le quote dei cantieri e i lotti pronti',
      issued: new Date(now()).toISOString().replace('T', ' ').slice(0, 19) + 'Z',
      tsaOk: false
    });
    const manifestHash = sha256hex(Buffer.from(JSON.stringify({ tenant, aggregatoCsv: rec.aggregatoCsv, generatoAt: now() })));

    L.section('1. SINTESI DEL CASSETTO AZIENDA');
    L.kv('Cedente', nomeCedente(tenant));
    L.kv('Pratiche-cantiere collegate', String(lista.length) + ' (' + lista.map((p) => p.codice).join(', ') + ')', true);
    if (rec.aggregatoCsv) {
      L.kv('Lista Movimenti (CSV AE)', rec.aggregatoCsv.movimenti + ' movimenti per ' + fmtEuro(rec.aggregatoCsv.totale), true);
      const dispAz = rec.aggregatoCsv.disponibile != null ? rec.aggregatoCsv.disponibile : rec.aggregatoCsv.totale;
      const consAz = rec.aggregatoCsv.consumato || {};
      const noteAz = [];
      if (consAz.ceduto) noteAz.push('ceduto oltre ' + fmtEuro(consAz.ceduto));
      if (consAz.utilizzato) noteAz.push('utilizzato ' + fmtEuro(consAz.utilizzato));
      if (consAz.sospeso) noteAz.push('sospeso ' + fmtEuro(consAz.sospeso));
      if (consAz.inAttesa) noteAz.push('in attesa ' + fmtEuro(consAz.inAttesa));
      if (consAz.rifiutato) noteAz.push('rifiutato ' + fmtEuro(consAz.rifiutato));
      L.kv('Disponibile alla vendita', fmtEuro(dispAz)
        + (noteAz.length ? ' (su ' + fmtEuro(rec.aggregatoCsv.totale) + ': ' + noteAz.join(', ') + ')' : ' (intero: nessun movimento che consuma il credito nel CSV caricato)'), true);
      for (const st of rec.aggregatoCsv.perStato || []) L.kv('Stato ' + st.stato, st.movimenti + ' movimenti per ' + fmtEuro(st.importo));
      for (const cz of rec.aggregatoCsv.cessionari || []) L.kv('Cessionario ' + cz.cessionario, cz.movimenti + ' movimenti per ' + fmtEuro(cz.importo));
      if (rec.filtri && rec.filtri.length) {
        L.kv('Filtri dell\u2019export AE', rec.filtri.map((f) => (f.chiave ? f.chiave + ': ' + f.valore : f.valore)).join(' | '), true);
        L.kv('Attenzione', 'Il CSV copre solo i movimenti ammessi dai filtri sopra: un codice tributo o uno stato escluso dal portale NON compare in questo report', true);
      }
    } else {
      L.kv('Lista Movimenti (CSV AE)', 'non caricata: la storia delle cessioni non e\u2019 verificabile', true);
    }
    if (rec.fontePdf && rec.sezioniPdf.length) {
      L.kv('Monitoraggio crediti (PDF AE)', rec.sezioniPdf.map((s) => 'codice ' + s.codiceTributo).join(', '), true);
    } else {
      L.kv('Monitoraggio crediti (PDF AE)', 'non caricato: residuo cedibile per codice tributo non verificabile', true);
    }

    L.section('2. CASSETTO PER CODICE TRIBUTO E ANNO');
    const anniPdf = new Map();
    for (const sez of rec.sezioniPdf || []) {
      for (const r of sez.righe || []) {
        anniPdf.set(sez.codiceTributo + '|' + r.anno, { sez, r });
      }
    }
    const codiciCsv = rec.aggregatoCsv ? rec.aggregatoCsv.perCodiceAnno || [] : [];
    const chiavi = new Set(codiciCsv.map((r) => r.codiceTributo + '|' + r.anno));
    for (const k of anniPdf.keys()) chiavi.add(k);
    if (!chiavi.size) L.kv('Nessun dato', 'Caricare il CSV della Lista Movimenti e/o il PDF del Monitoraggio crediti', true);
    const chiaviOrd = Array.from(chiavi).sort((a, b) => a.split('|')[0].localeCompare(b.split('|')[0]) || Number(a.split('|')[1]) - Number(b.split('|')[1]));
    for (const k of chiaviOrd) {
      const [codice, anno] = k.split('|');
      const csv = codiciCsv.find((r) => r.codiceTributo + '|' + r.anno === k) || null;
      const pdf = anniPdf.get(k) || null;
      if (L.y < M + 70) L.newPage();
      const accPdf = pdf ? ((pdf.r.creditiRicevuti || {}).accettati || 0) : null;
      const cedPdf = pdf ? ((pdf.r.creditiCeduti || {}).accettati || 0) : null;
      const resPdf = pdf ? (pdf.r.residuoCedibile != null ? pdf.r.residuoCedibile : pdf.r.residuo) : null;
      L.kv('Codice ' + codice + ' \u2014 anno ' + anno,
        'CSV: ' + (csv ? fmtEuro(csv.importo) + ' (' + csv.movimenti + ' movimenti)' : 'non presente nel CSV')
        + (accPdf != null ? ' | PDF: ricevuti ' + fmtEuro(accPdf) + ', ceduti ' + fmtEuro(cedPdf) + ', residuo cedibile ' + fmtEuro(resPdf) : ''), true);
    }

    L.section('3. RICONCILIAZIONE QUOTE PRATICHE CONTRO CASSETTO');
    if (!ric.ok) {
      L.kv('Non disponibile', ric.error, true);
    } else {
      for (const q of ric.quoteVsCassetto) {
        const segno = q.differenza == null ? '' : q.differenza === 0 ? '' : q.differenza > 0 ? ' (+)' : ' (\u2212)';
        L.kv('Anno ' + q.anno, 'pratiche ' + fmtEuro(q.pratiche) + ' | cassetto ' + fmtEuro(q.cassetto) + segno, true);
        if (q.nonAssegnata) L.kv('Quota non assegnata ' + q.anno, fmtEuro(q.nonAssegnata) + ': nel cassetto ma non ripartita su alcun cantiere (ripartizione manuale)', true);
      }
      if (ric.scostamentiAE.length) {
        L.kv('Scostamenti CSV contro PDF', String(ric.scostamentiAE.length), true);
        for (const s of ric.scostamentiAE) L.kv('Codice ' + s.codiceTributo + ' anno ' + s.anno, 'CSV ' + fmtEuro(s.csv) + ' contro PDF ' + fmtEuro(s.pdf) + ': ' + s.spiegazione, true);
      }
      if (ric.statiFuori.length) {
        L.kv('Stati da correggere', String(ric.statiFuori.length), true);
        for (const s of ric.statiFuori) L.kv('Pratica ' + s.praticaCodice + ' anno ' + s.anno, 'quota \u00ab' + s.statoQuota + '\u00bb ma cassetto: ' + s.cassetto, true);
      }
      if ((ric.valoriCantieri || []).length) {
        L.kv('Valore dei cantieri dal cassetto', ric.valoriCantieri.length + ' pratiche con cedenti abbinati (ripartizione confermata)', true);
        for (const v of ric.valoriCantieri) {
          const perAnno = Object.keys(v.perAnno).map(Number).sort((a, b) => a - b)
            .map((a) => {
              const dispA = (v.perAnnoDisponibile || {})[a] != null ? v.perAnnoDisponibile[a] : v.perAnno[a];
              return a + ': ' + v.perAnno[a].toLocaleString('it-IT') + (dispA !== v.perAnno[a] ? ' (disp. ' + dispA.toLocaleString('it-IT') + ')' : '');
            }).join(', ');
          const dispC = v.disponibile != null ? v.disponibile : v.importo;
          L.kv('Cantiere ' + v.praticaCodice + (v.etichetta ? ' \u2014 ' + v.etichetta : ''),
            v.cedenti + ' cedenti, cassetto ' + v.importo.toLocaleString('it-IT') + ' \u20ac, disponibile ' + dispC.toLocaleString('it-IT') + ' \u20ac (' + perAnno + ')'
            + (v.scostamenti.length ? ' \u2014 ' + v.scostamenti.length + ' scostamenti con le quote' : ' \u2014 quote coerenti'), true);
        }
      }
      L.kv('Esito riconciliazione', ric.riconciliato ? 'OK: nessuna anomalia' : ric.anomalie.length + ' anomalie da spiegare prima della proposta', true);
    }

    L.section('4. PORTAFOGLIO E LOTTI PROPOSTIBILI');
    for (const e of ESITI_CREDITO) {
      const v = (pf.perEsito || {})[e];
      if (v && v.crediti) L.kv(ESITO_CREDITO_LABEL[e] || e, v.crediti + ' crediti, nominale ' + fmtEuro(v.nominale) + ', cedibile ' + fmtEuro(v.cedibile), true);
    }
    L.kv('Lotto vendibile', (pf.lotti && pf.lotti.vendibile.length ? pf.lotti.vendibile.join(', ') : 'nessuna pratica completa: la proposta all\u2019acquirente parte solo dai completi'), true);
    L.kv('In rimedio', (pf.lotti && pf.lotti.rimedio.length ? pf.lotti.rimedio.join(', ') : 'nessuna'), true);
    L.kv('Da depurare', (pf.lotti && pf.lotti.depurare.length ? pf.lotti.depurare.join(', ') : 'nessuna'), true);
    L.kv('NPL', (pf.lotti && pf.lotti.npl.length ? pf.lotti.npl.join(', ') : 'nessuna'), true);
    const auto = pf.autoInAttesa || {};
    if (auto.totale) L.kv('Esiti in attesa di riconferma', auto.totale + ' (KYC ' + auto.kyc + ', pratiche ' + auto.pratiche.reduce((s, x) => s + x.voci, 0) + '): il quadro e\u2019 preparato dal sistema ma non firmato', true);

    L.section('5. TRACCIABILITA\u2019');
    if (rec.fonteCsv) L.kv('Fonte CSV', (rec.fonteCsv.nome || 'Lista Movimenti') + (rec.fonteCsv.sha256 ? ' \u2014 SHA-256 ' + rec.fonteCsv.sha256.slice(0, 16) + '\u2026' : '') + (rec.caricatoCsvAt ? ' \u2014 caricato il ' + new Date(rec.caricatoCsvAt).toISOString().slice(0, 10) : ''), true);
    if (rec.fontePdf) L.kv('Fonte PDF', (rec.fontePdf.nome || 'Monitoraggio crediti') + (rec.fontePdf.sha256 ? ' \u2014 SHA-256 ' + rec.fontePdf.sha256.slice(0, 16) + '\u2026' : '') + (rec.caricatoPdfAt ? ' \u2014 caricato il ' + new Date(rec.caricatoPdfAt).toISOString().slice(0, 10) : ''), true);
    L.kv('Impronta del report', manifestHash);
    if (rec.controlli && rec.controlli.length) {
      L.kv('Controlli del parser', rec.controlli.length + ' segnalazioni: vedi console (prime 10 sotto)', true);
      for (const c of rec.controlli.slice(0, 10)) L.kv('', c, true);
    }
    L.y -= 6;
    const nota = [
      'Il report attesta la coerenza tra cassetto fiscale, Lista Movimenti e quote assegnate ai cantieri:',
      'accerta presenza e coerenza dei dati, NON la validita\u2019 fiscale dei crediti, che spetta ai',
      'professionisti abilitati. La ripartizione dei crediti per cantiere e\u2019 manuale: le quote non',
      'assegnate sono dichiarate in sezione 3. Documenti riservati: si consegna solo ai soggetti',
      'previsti dal contratto.'
    ];
    for (const ln of L.wrapTesto(L.pulito(nota.join(' ')), (t2) => L.tw(t2, 7.4), W - M * 2)) {
      if (L.y < M + 30) L.newPage();
      L.page.drawText(ln, { x: M, y: L.y, size: 7.4, color: L.MUTED });
      L.y -= 10;
    }
    return { pdf: Buffer.from(await L.doc.save()), manifestHash, riconciliazione: ric };
  }

  /* ── Lotto: l'oggetto che si propone all'acquirente ─────
   * Selezione di quote annuali (di pratiche COMPLETE) con importi
   * fotografati al momento della creazione, prezzo proposto e report
   * certificato proprio. Se una pratica degrada dopo, il lotto resta
   * com'era: la foto e' questa, il prossimo lotto parte dalle quote
   * aggiornate. */
  let lotti = [];
  let norme = [];
  let comparabili = [];
  let quotazioni = [];
  let proposteNorme = [];

  /* ── Porta V6norme&circolari ─────────────────────────────
   * Il motore osservatore (norme, circolari, prospette leggi finanziarie;
   * domani bandi e gare) chiama l'ingest e DEPOSITA una proposta: il
   * sistema non la applica da solo. L'operatore la accetta (la norma
   * entra in tabella con fonte e data) o la scarta (con motivo). La
   * macchina osserva, la persona firma. */
  function propostaNorma(dati) {
    const motore = pulisci(dati && dati.motore, 60) || 'v6-norme-circolari';
    const titolo = pulisci(dati && dati.titolo, 200);
    if (!titolo) return { ok: false, error: 'Titolo della proposta mancante (norma o circolare trovata dal motore)' };
    const tema = pulisci(dati && dati.tema, 40);
    if (!tema) return { ok: false, error: 'Tema della proposta mancante (es. aliquota, cedibilita\u2019)' };
    const idNorma = pulisci(dati && dati.idNorma, 60);
    if (idNorma && !NORME_DEFAULT.some((n) => n.id === idNorma)) return { ok: false, error: 'Voce di norma sconosciuta: ' + idNorma };
    let valore = null;
    if (dati && dati.valore !== undefined && dati.valore !== null && dati.valore !== '') {
      const v = Number(dati.valore);
      if (!Number.isFinite(v) || v < 0) return { ok: false, error: 'Valore della proposta non valido' };
      valore = v;
    }
    const rec = {
      id: 'npr-' + now().toString(36) + Math.floor(Math.random() * 100000),
      motore,
      titolo,
      tema,
      idNorma: idNorma || null,
      valore,
      estratto: pulisci(dati && dati.estratto, 2000) || null,
      fonte: pulisci(dati && dati.fonte, 200) || null,
      priorita: dati && dati.priorita === 'informativa' ? 'informativa' : 'aggiornamento',
      stato: 'in-attesa',
      ricevutaAt: now()
    };
    proposteNorme.push(rec);
    return { ok: true, proposta: rec };
  }
  function listaProposteNorme(stato) {
    const filtro = stato && ['in-attesa', 'accettata', 'scartata'].includes(stato) ? stato : null;
    return proposteNorme.filter((p) => !filtro || p.stato === filtro).slice().reverse();
  }
  function accettaPropostaNorma(id, operatore) {
    const rec = proposteNorme.find((p) => p.id === String(id || '') && p.stato === 'in-attesa');
    if (!rec) return { ok: false, error: 'Proposta non trovata o gia\u2019 lavorata' };
    if (rec.valore === null) return { ok: false, error: 'La proposta non porta un valore: va scartata con motivo o tenuta come informativa' };
    let esito;
    if (rec.idNorma) {
      esito = aggiornaNorma(rec.idNorma, { valore: rec.valore, fonte: rec.fonte || rec.titolo, nota: rec.estratto });
    } else {
      const nuova = { id: 'nrm-' + now().toString(36) + Math.floor(Math.random() * 100000), tema: rec.tema, anno: null, valore: rec.valore, fonte: rec.fonte || rec.titolo, nota: rec.estratto || rec.titolo, aggiornataAt: now(), fonteMotore: rec.motore };
      norme.push(nuova);
      esito = { ok: true, norma: nuova };
    }
    if (!esito.ok) return esito;
    rec.stato = 'accettata';
    rec.accettataDa = operatore || 'operatore';
    rec.accettataAt = now();
    return { ok: true, proposta: rec, norma: esito.norma };
  }
  function scartaPropostaNorma(id, motivo) {
    const rec = proposteNorme.find((p) => p.id === String(id || '') && p.stato === 'in-attesa');
    if (!rec) return { ok: false, error: 'Proposta non trovata o gia\u2019 lavorata' };
    rec.stato = 'scartata';
    rec.motivoScarto = pulisci(motivo, 300) || null;
    rec.scartataAt = now();
    return { ok: true, proposta: rec };
  }
  function nuovoCodiceLotto() {
    const d = new Date(now());
    contatore += 1;
    return 'VL-' + d.getUTCFullYear() + '-' + String(contatore).padStart(4, '0');
  }

  function viewLotto(l) {
    const tipo = l.tipo || 'vendibile';
    const go = l.tipoBene === 'go';
    return {
      id: l.id, codice: l.codice, tenant: l.tenant, nome: l.nome, tipo, tipoBene: l.tipoBene || null, stato: l.stato,
      quote: l.quote, crediti: new Set(l.quote.map((q) => q.praticaCodice)).size,
      difetti: l.difetti || [],
      nominale: l.nominale, cedibile: l.cedibile,
      prezzoProposto: l.prezzoProposto,
      sconto: go || !l.cedibile ? null : Math.round(((l.cedibile - (l.prezzoProposto || l.cedibile)) / l.cedibile) * 100),
      mercato: go ? forbiceUnitaria('go') : null,
      forbice: (() => {
        if (go || !l.cedibile) return null;
        const f = forbicePrezzo(l.quote.map((q) => q.anno), tipo === 'npl' ? 'non-depurabile' : 'completo');
        if (!f) return null;
        return Object.assign({}, f, {
          prezzoMin: Math.round(l.cedibile * (1 - f.scontoMax / 100)),
          prezzoMax: Math.round(l.cedibile * (1 - f.scontoMin / 100))
        });
      })(),
      note: l.note, reportCid: l.reportCid, reportHash: l.reportHash, reportAt: l.reportAt,
      createdAt: l.createdAt
    };
  }

  function creaLotto(tenant, dati) {
    if (!tenant || typeof tenant !== 'string') return { ok: false, error: 'Tenant mancante' };
    const nome = pulisci(dati && dati.nome, 120);
    if (!nome) return { ok: false, error: 'Dai un nome al lotto (es. «Lotto Deste gennaio»)' };
    const tipo = dati && dati.tipo === 'npl' ? 'npl' : 'vendibile';
    const richieste = Array.isArray(dati && dati.quote) ? dati.quote : [];
    if (!richieste.length) return { ok: false, error: 'Seleziona almeno una quota annuale (pratica:anno)' };
    const prezzo = dati && dati.prezzoProposto !== undefined && dati.prezzoProposto !== null && dati.prezzoProposto !== '' ? Number(dati.prezzoProposto) : null;
    if (prezzo !== null && (!Number.isFinite(prezzo) || prezzo < 0)) return { ok: false, error: 'Prezzo proposto non valido' };
    const quote = [];
    const difetti = [];
    for (const r of richieste) {
      const pr = pratiche.find((x) => (x.id === r.praticaId || x.codice === r.praticaCodice) && x.tenant === tenant);
      if (!pr) return { ok: false, error: 'Pratica non trovata nel tenant del cedente: ' + (r.praticaCodice || r.praticaId) };
      /* La NORMA decide, prima dell'esito documentale: un credito non
       * cedibile (es. Transizione 5.0) non entra in nessun lotto, neanche
       * NPL: si consuma in compensazione dal beneficiario. Fail-closed
       * anche sui profili non censiti (da-verificare). */
      const fis = profiloFiscale(pr.tipologia);
      if (fis.cedibilita === 'nessuna') {
        return { ok: false, error: 'La pratica ' + pr.codice + ' e\u2019 di tipologia non cedibile (' + (template(pr.tipologia) || {}).nome + '): il credito si usa in compensazione dal beneficiario, non si cede' };
      }
      if (fis.cedibilita === 'da-verificare') {
        return { ok: false, error: 'La pratica ' + pr.codice + ' ha il profilo fiscale da verificare: aggiorna il profilo nella tabella delle norme prima di proporre un lotto' };
      }
      const val = valuta(pr);
      const esito = val.esitoCredito.esito;
      if (tipo === 'npl') {
        /* Il lotto NPL e' solo per i crediti con difetto insanabile: l'acquirente
         * li riceve a prezzo pieno di informazione, col motivo del difetto
         * dichiarato per iscritto (niente omissioni). */
        if (esito !== 'non-depurabile') {
          return { ok: false, error: 'La pratica ' + pr.codice + ' non e\u2019 non depurabile (esito: ' + esito + '): nel lotto NPL entrano solo i crediti con difetto insanabile' };
        }
        if (!difetti.some((d) => d.praticaCodice === pr.codice)) {
          difetti.push({ praticaCodice: pr.codice, etichetta: pr.etichetta, esito, motivo: val.esitoCredito.motivo || [] });
        }
      } else if (esito !== 'completo') {
        return { ok: false, error: 'La pratica ' + pr.codice + ' non e\u2019 completa (esito: ' + esito + '): solo crediti completi entrano nel lotto vendibile' };
      }
      const anno = Number(r.anno);
      const q = (pr.quote || []).find((x) => x.anno === anno);
      if (!q) return { ok: false, error: 'La pratica ' + pr.codice + ' non ha la quota ' + anno + ': le quote annuali si vedono nella pratica' };
      quote.push({ praticaId: pr.id, praticaCodice: pr.codice, etichetta: pr.etichetta, anno: q.anno, importoNominale: q.importoNominale, importoCedibile: q.importoCedibile != null ? q.importoCedibile : (pr.tipologia === 'garanzie-origine' ? q.importoNominale : null), statoCassetto: q.statoCassetto, tipoBene: pr.tipologia === 'garanzie-origine' ? 'go' : null });
    }
    const at = now();
    const rec = {
      id: generaId(),
      codice: nuovoCodiceLotto(),
      tenant,
      nome,
      tipo,
      /* Le GO non si prezzano in sconto sul nominale ma a unita' (\u20ac/MWh):
       * se tutte le quote del lotto sono GO, il lotto usa la forbice
       * unitaria di mercato invece della forbice-sconto dei crediti. */
      tipoBene: quote.length && quote.every((q) => q.tipoBene === 'go') ? 'go' : null,
      stato: 'proposto',
      quote,
      difetti: tipo === 'npl' ? difetti : [],
      nominale: quote.reduce((acc, q) => acc + (q.importoNominale || 0), 0),
      cedibile: quote.reduce((acc, q) => acc + (q.importoCedibile || 0), 0),
      prezzoProposto: prezzo,
      note: pulisci(dati && dati.note, 500) || null,
      reportCid: null, reportHash: null, reportAt: null,
      createdAt: at
    };
    lotti.push(rec);
    return { ok: true, lotto: viewLotto(rec) };
  }

  function listaLotti(tenant) {
    return lotti.filter((l) => !tenant || l.tenant === tenant).map(viewLotto).reverse();
  }

  function lottoMio(id, tenant) {
    const l = lotti.find((x) => x.id === String(id || ''));
    if (!l) return null;
    if (tenant && l.tenant !== tenant) return null;
    return l;
  }

  async function lottoReportPdf(id, tenant) {
    const l = lottoMio(id, tenant);
    if (!l) return null;
    /* Le GO si misurano in MWh, non in euro: nominale e cedibile del lotto
     * sono quantita', il prezzo e' unitario di mercato. */
    const go = l.tipoBene === 'go';
    const fmtQ = (n) => (n || 0).toLocaleString('it-IT') + ' MWh';
    const pdfLib = require('pdf-lib');
    const pagina = require('./certificato-pagina.js');
    const kyc = viewScheda(scheda(l.tenant));
    const tipo = l.tipo || 'vendibile';
    const L = await pagina.creaLayoutCertificato(await pdfLib.PDFDocument.create(), pdfLib, {
      intestazione: (tipo === 'npl' ? 'REPORT DI LOTTO NPL N. ' : 'REPORT DI LOTTO N. ') + l.codice,
      titolo: 'Report di lotto \u2014 ' + l.nome,
      sottotitolo: tipo === 'npl'
        ? 'Crediti non depurabili: motivo del difetto dichiarato per iscritto per ogni credito, senza omissioni: la proposta all\u2019acquirente a prezzo pieno di informazione'
        : go
          ? 'Garanzie d\u2019Origine (1 GO = 1 MWh): quantita\u2019 fotografate alla creazione, prezzo unitario di mercato osservato e fonti citate. Certificati energetici, NON crediti d\u2019imposta'
          : 'Crediti inclusi con quote annuali, importi fotografati alla creazione e prezzo proposto: la proposta all\u2019acquirente',
      issued: new Date(now()).toISOString().replace('T', ' ').slice(0, 19) + 'Z',
      tsaOk: false
    });
    const fmtEuro = (n) => (n || 0).toLocaleString('it-IT') + ' \u20ac';
    const manifestHash = sha256hex(Buffer.from(JSON.stringify({ quote: l.quote, prezzoProposto: l.prezzoProposto })));
    L.section('1. SINTESI DEL LOTTO');
    L.kv('Codice lotto', l.codice);
    L.kv('Tipo di lotto', tipo === 'npl' ? 'NPL \u2014 crediti non depurabili, valutati a parte' : go ? 'vendibile \u2014 garanzie d\u2019Origine: certificati energetici (1 GO = 1 MWh), NON crediti d\u2019imposta: IVA sulla cessione, niente compensazione F24' : 'vendibile \u2014 crediti completi', true);
    L.kv('Nome', l.nome);
    L.kv('Cedente', nomeCedente(l.tenant));
    L.kv('Crediti inclusi', String(new Set(l.quote.map((q) => q.praticaCodice)).size) + ' (quote annuali: ' + l.quote.length + ')');
    L.kv(go ? 'Quantita\u2019 totale' : 'Importo nominale', fmtQ(l.nominale), true);
    L.kv(go ? 'Quantita\u2019 cedibile' : 'Importo cedibile', fmtQ(l.cedibile), true);
    L.kv('Prezzo proposto', l.prezzoProposto != null ? fmtEuro(l.prezzoProposto) : 'da definire', true);
    if (!go && l.prezzoProposto != null && l.cedibile) L.kv('Sconto implicito', Math.round(((l.cedibile - l.prezzoProposto) / l.cedibile) * 100) + '%', true);
    if (go) {
      /* Prezzo unitario di mercato osservato: aste e deal OTC documentati
       * con fonte, come per i TEE sul Mercato GME. Nessun prezzo inventato. */
      const mu = forbiceUnitaria('go');
      if (mu) {
        L.kv('Prezzo unitario di mercato', mu.min.toLocaleString('it-IT') + ' - ' + mu.max.toLocaleString('it-IT') + ' ' + mu.unita + ' (mediana ' + mu.mediana.toLocaleString('it-IT') + ' su ' + mu.n + ' quotazioni' + (mu.aste ? ', di cui ' + mu.aste + ' da asta GME' : '') + ')', true);
        L.kv('Prezzo di riferimento', fmtEuro(Math.round(l.cedibile * mu.mediana)) + ' (quantita\u2019 cedibile al prezzo unitario mediano)', true);
        L.kv('Fonti delle quotazioni', mu.fonti.join(' | '), true);
      }
    } else {
      const fb = forbicePrezzo(l.quote.map((q) => q.anno), tipo === 'npl' ? 'non-depurabile' : 'completo');
      if (fb) {
        L.kv('Forbice di mercato', 'sconto osservato ' + fb.scontoMin + '-' + fb.scontoMax + '% (mediana ' + fb.mediana + '% su ' + fb.n + ' comparabili)', true);
        L.kv('Prezzo di riferimento', fmtEuro(Math.round(l.cedibile * (1 - fb.scontoMax / 100))) + ' - ' + fmtEuro(Math.round(l.cedibile * (1 - fb.scontoMin / 100))), true);
        L.kv('Fonti dei comparabili', fb.fonti.join(' | '), true);
      }
    }
    L.kv('Scheda cedente (KYC)', (kyc.verificata ? 'verificata' : 'non verificata') + ', completezza ' + kyc.completezza + '%');
    if (l.note) L.kv('Note', l.note, true);
    /* Informativa NPL: il motivo del difetto, per iscritto, credito per
     * credito. L'acquirente decide con tutte le carte, non con un prezzo
     * da cui solo il difetto traspare. */
    if (tipo === 'npl') {
      L.section('2. INFORMATIVA SUI DIFETTI (NPL)');
      for (const d of l.difetti || []) {
        L.kv('Credito ' + d.praticaCodice, d.etichetta + ' \u2014 esito: ' + (d.esito || 'non-depurabile').toUpperCase(), true);
        for (const m of (d.motivo || []).length ? d.motivo : ['Motivo non registrato: completare la informativa prima della proposta']) {
          const righe = L.wrapTesto(L.pulito('\u2022 ' + m), (t2) => L.tw(t2, 7.8), W - M * 2 - 14);
          for (const ln of righe) {
            if (L.y < M + 40) L.newPage();
            L.page.drawText(ln, { x: M + 14, y: L.y, size: 7.8, color: L.INK });
            L.y -= 10.5;
          }
        }
      }
      L.kv('Trattamento', 'Lotto separato dal portafoglio vendibile; fee e prezzo fissati a parte nella scheda operazione', true);
    }
    L.section(tipo === 'npl' ? '3. CREDITI INCLUSI' : '2. CREDITI INCLUSI');
    for (const q of l.quote) {
      const riga = q.praticaCodice + ' \u2014 ' + q.etichetta + ' \u2014 anno ' + q.anno + ': ' + (go ? 'quantita\u2019 ' + fmtQ(q.importoNominale) : 'nominale ' + fmtEuro(q.importoNominale))
        + (q.importoCedibile != null ? ', ' + (go ? 'cedibile ' + fmtQ(q.importoCedibile) : 'cedibile ' + fmtEuro(q.importoCedibile)) : '')
        + (go ? '' : q.statoCassetto ? ', cassetto: ' + q.statoCassetto : '');
      if (L.y < M + 60) L.newPage();
      L.page.drawText('\u2022', { x: M + 2, y: L.y, size: 8, color: L.MUTED });
      const righe = L.wrapTesto(L.pulito(riga), (t2) => L.tw(t2, 7.8), W - M * 2 - 14);
      for (const ln of righe) {
        L.page.drawText(ln, { x: M + 14, y: L.y, size: 7.8, color: L.INK });
        L.y -= 10.5;
      }
      L.y -= 2;
    }
    L.section(tipo === 'npl' ? '4. TRACCIABILITA\u2019' : '3. TRACCIABILITA\u2019');
    for (const codice of new Set(l.quote.map((q) => q.praticaCodice))) {
      const pr = pratiche.find((x) => x.codice === codice && x.tenant === l.tenant);
      L.kv('Pratica ' + codice, pr ? (pr.etichetta + ' \u2014 report DD: ' + (pr.reportCid || 'non ancora certificato') + ' \u2014 esito: ' + valuta(pr).esitoCredito.esito) : 'pratica non piu\u2019 presente', true);
    }
    L.kv('Impronta del lotto', manifestHash);
    if (l.reportCid) L.kv('Report certificato precedente', l.reportCid + ' del ' + new Date(l.reportAt).toISOString().slice(0, 10));
    L.y -= 6;
    const nota = [
      'Il report attesta la composizione del lotto al momento della proposta: importi fotografati',
      'alla creazione, esiti delle pratiche e tracciabilita\u2019 dei documenti (spedizioni certificate',
      'V6 Sign con SHA-256 e verifica pubblica del CID). Il report NON esprime la validita\u2019 fiscale',
      'dei crediti: la verifica spetta ai professionisti abilitati. Documenti riservati: si consegna',
      'solo ai soggetti previsti dal contratto.'
    ];
    for (const ln of L.wrapTesto(L.pulito(nota.join(' ')), (t2) => L.tw(t2, 7.4), W - M * 2)) {
      if (L.y < M + 30) L.newPage();
      L.page.drawText(ln, { x: M, y: L.y, size: 7.4, color: L.MUTED });
      L.y -= 10;
    }
    return { pdf: Buffer.from(await L.doc.save()), manifestHash };
  }

  function registraReportLotto(id, tenant, cid, hash) {
    const l = lottoMio(id, tenant);
    if (!l) return { ok: false, error: 'Lotto non trovato' };
    l.reportCid = pulisci(cid, 40) || null;
    l.reportHash = /^[0-9a-fA-F]{64}$/.test(String(hash || '')) ? String(hash).toLowerCase() : l.reportHash;
    l.reportAt = now();
    return { ok: true, lotto: viewLotto(l) };
  }

  function eliminaLotto(id, tenant) {
    const i = lotti.findIndex((l) => l.id === String(id || '') && (!tenant || l.tenant === tenant));
    if (i < 0) return false;
    lotti.splice(i, 1);
    return true;
  }

  /* ── Scadenze del piano di rimedio (per l'alert email) ──
   * Finestra: scadenze passate o entro i prossimi 7 giorni, senza avviso
   * gia\u2019 inviato. L'operatore riceve l'email; il cedente la ricevera\u2019
   * quando avra\u2019 il suo accesso diretto. */
  function scadenzeRimedio(oraArg) {
    const ora = Number(oraArg) || now();
    const finestra = 7 * 86400000;
    const avvisi = [];
    for (const p of pratiche) {
      for (const r of p.rimedio || []) {
        if (!r.scadenza || r.avvisoInviatoAt) continue;
        const scaduta = r.scadenza < ora;
        if (!scaduta && r.scadenza > ora + finestra) continue;
        avvisi.push({
          praticaId: p.id, praticaCodice: p.codice, praticaEtichetta: p.etichetta,
          tenant: p.tenant, azienda: p.azienda,
          anomalia: r.anomalia, azione: r.azione, responsabile: r.responsabile,
          scadenza: r.scadenza, scaduta,
          esitoCredito: valuta(p).esitoCredito.esito
        });
      }
    }
    return avvisi.sort((a, b) => a.scadenza - b.scadenza);
  }

  function segnaAvvisoRimedio(praticaId, scadenza, oraArg) {
    const p = pratiche.find((x) => x.id === String(praticaId || ''));
    if (!p) return false;
    const r = (p.rimedio || []).find((x) => x.scadenza === scadenza);
    if (!r) return false;
    r.avvisoInviatoAt = Number(oraArg) || now();
    p.aggiornataAt = now();
    return true;
  }

  /* ── Tabella delle norme: default con fonte + aggiornamenti dell'operatore ──
   * L'aggiornamento porta SEMPRE fonte e data: il report attesta quale
   * versione era in vigore quando la verifica e' stata fatta. */
  function listaNorme() {
    const personalizzate = new Map(norme.map((n) => [n.id, n]));
    const base = NORME_DEFAULT.map((d) => {
      const p = personalizzate.get(d.id);
      return p ? Object.assign({}, d, p, { default: d.valore }) : Object.assign({}, d, { default: d.valore, aggiornataAt: null });
    });
    /* Voci nuove (es. proposte accettate dal motore V6norme&circolari):
     * compaiono in tabella come default di fatto, senza voce di default. */
    const extra = norme.filter((n) => !NORME_DEFAULT.some((d) => d.id === n.id)).map((n) => Object.assign({ default: null, anno: null }, n));
    return base.concat(extra).sort((a, b) => a.tema.localeCompare(b.tema) || (a.anno || 0) - (b.anno || 0));
  }
  function normaDi(tema, anno) {
    const applicabili = listaNorme().filter((n) => n.tema === tema && (n.anno === null || n.anno === anno));
    const specifica = applicabili.find((n) => n.anno === anno);
    return specifica || applicabili.find((n) => n.anno === null) || null;
  }
  function aggiornaNorma(id, dati) {
    const base = NORME_DEFAULT.find((n) => n.id === String(id || ''));
    const custom = base ? null : norme.find((n) => n.id === String(id || ''));
    if (!base && !custom) return { ok: false, error: 'Voce di norma non trovata' };
    const valore = Number(dati && dati.valore);
    if (!Number.isFinite(valore) || valore < 0) return { ok: false, error: 'Valore non valido' };
    const fonte = pulisci(dati && dati.fonte, 200);
    if (!fonte) return { ok: false, error: 'Indica la fonte dell\u2019aggiornamento (norma, comma, data)' };
    const idNorma = base ? base.id : custom.id;
    let rec = norme.find((n) => n.id === idNorma);
    if (!rec) { rec = { id: idNorma }; norme.push(rec); }
    rec.valore = valore;
    rec.fonte = fonte;
    rec.nota = pulisci(dati && dati.nota, 300) || (base ? base.nota : rec.nota);
    rec.aggiornataAt = now();
    return { ok: true, norma: listaNorme().find((n) => n.id === idNorma) };
  }

  /* ── Comparabili di mercato: prezzi osservati e citati ──
   * Il default porta le fonti pubbliche; l'operatore aggiunge i deal reali
   * (nominale e prezzo, cosi' lo sconto si calcola e si verifica). */
  function aggiungiComparabile(dati) {
    const anno = Number(dati && dati.anno);
    if (!Number.isInteger(anno) || anno < 2020 || anno > 2035) return { ok: false, error: 'Anno non valido (2020-2035)' };
    const esito = String((dati && dati.esito) || 'completo');
    if (!ESITI_CREDITO.includes(esito)) return { ok: false, error: 'Esito non valido: usa uno dei cinque esiti del credito' };
    const nominale = Number(dati && dati.nominale);
    const prezzo = Number(dati && dati.prezzo);
    if (!Number.isFinite(nominale) || nominale <= 0) return { ok: false, error: 'Importo nominale non valido' };
    if (!Number.isFinite(prezzo) || prezzo < 0) return { ok: false, error: 'Prezzo non valido' };
    const fonte = pulisci(dati && dati.fonte, 200);
    if (!fonte) return { ok: false, error: 'Indica la fonte del prezzo osservato' };
    const rec = {
      id: 'cmp-' + now().toString(36) + Math.floor(Math.random() * 1000),
      anno, esito, nominale, prezzo,
      sconto: Math.round(((nominale - prezzo) / nominale) * 100),
      fonte, nota: pulisci(dati && dati.nota, 300) || null, createdAt: now()
    };
    comparabili.push(rec);
    return { ok: true, comparabile: rec };
  }
  function listaComparabili(filtro) {
    const anno = filtro && filtro.anno ? Number(filtro.anno) : null;
    const esito = filtro && filtro.esito ? String(filtro.esito) : null;
    const miei = comparabili
      .filter((c) => (anno === null || c.anno === anno) && (esito === null || c.esito === esito))
      .map((c) => Object.assign({}, c));
    const pubblici = COMPARABILI_DEFAULT
      .filter((c) => (anno === null || c.anno === anno) && (esito === null || c.esito === esito))
      .map((c) => Object.assign({}, c, { default: true }));
    return miei.concat(pubblici).sort((a, b) => a.anno - b.anno || a.esito.localeCompare(b.esito) || a.sconto - b.sconto);
  }
  function eliminaComparabile(id) {
    const i = comparabili.findIndex((c) => c.id === String(id || ''));
    if (i < 0) return false;
    comparabili.splice(i, 1);
    return true;
  }
  /* Forbice di sconto osservata per anno ed esito: la usa il lotto come
   * riferimento di prezzo, citando le fonti. Solo esito 'completo' di default. */
  function forbicePrezzo(anni, esito) {
    const anniSet = new Set((Array.isArray(anni) ? anni : [anni]).filter(Boolean).map(Number));
    const righe = listaComparabili({ esito: esito || 'completo' }).filter((c) => anniSet.has(c.anno));
    if (!righe.length) return null;
    const sconti = righe.map((c) => c.sconto).sort((a, b) => a - b);
    const mediana = sconti.length % 2 ? sconti[(sconti.length - 1) / 2] : Math.round((sconti[sconti.length / 2 - 1] + sconti[sconti.length / 2]) / 2);
    return { scontoMin: sconti[0], scontoMax: sconti[sconti.length - 1], mediana, n: righe.length, fonti: Array.from(new Set(righe.map((c) => c.fonte))) };
  }

  /* \u2500\u2500 Quotazioni di mercato: prezzo UNITARIO osservato \u2500\u2500
   * GO e TEE non si prezzano in sconto sul nominale ma a unita' (\u20ac/MWh,
   * \u20ac/TEE): la forbice unitaria e' il riferimento di prezzo dei lotti GO,
   * citando le fonti e distinguendo le aste (GME Mercato TEE) dai deal OTC. */
  function aggiungiQuotazione(dati) {
    const tipoBene = String((dati && dati.tipoBene) || '');
    if (tipoBene !== 'go' && tipoBene !== 'tee') return { ok: false, error: 'Tipo bene non valido: go (garanzie d\u2019origine) o tee (titoli efficienza energetica)' };
    const importoUnitario = Number(dati && dati.importoUnitario);
    if (!Number.isFinite(importoUnitario) || importoUnitario <= 0) return { ok: false, error: 'Prezzo unitario non valido' };
    let anno = null;
    if (dati && dati.anno !== undefined && dati.anno !== null && dati.anno !== '') {
      anno = Number(dati.anno);
      if (!Number.isInteger(anno) || anno < 2020 || anno > 2035) return { ok: false, error: 'Anno non valido (2020-2035)' };
    }
    const fonte = pulisci(dati && dati.fonte, 200);
    if (!fonte) return { ok: false, error: 'Indica la fonte della quotazione (asta GME, broker, contratto)' };
    const rec = {
      id: 'mkt-' + now().toString(36) + Math.floor(Math.random() * 1000),
      tipoBene, anno, importoUnitario,
      unita: tipoBene === 'tee' ? '\u20ac/TEE' : '\u20ac/MWh',
      asta: Boolean(dati && dati.asta),
      fonte, nota: pulisci(dati && dati.nota, 300) || null, createdAt: now()
    };
    quotazioni.push(rec);
    return { ok: true, quotazione: rec };
  }
  function listaQuotazioni(filtro) {
    const tb = filtro && filtro.tipoBene ? String(filtro.tipoBene) : null;
    const miei = quotazioni
      .filter((q) => tb === null || q.tipoBene === tb)
      .map((q) => Object.assign({}, q));
    const predefinite = MERCATI_DEFAULT
      .filter((q) => tb === null || q.tipoBene === tb)
      .map((q) => Object.assign({}, q, { default: true }));
    return miei.concat(predefinite).sort((a, b) => a.tipoBene.localeCompare(b.tipoBene) || b.importoUnitario - a.importoUnitario);
  }
  function eliminaQuotazione(id) {
    const i = quotazioni.findIndex((q) => q.id === String(id || ''));
    if (i < 0) return false;
    quotazioni.splice(i, 1);
    return true;
  }
  function forbiceUnitaria(tipoBene) {
    /* Le quotazioni di default sono segnaposto da sostituire: la forbice
     * reale nasce solo dai prezzi documentati dall'operatore. */
    const righe = listaQuotazioni({ tipoBene }).filter((q) => !q.default);
    if (!righe.length) return null;
    const prezzi = righe.map((q) => q.importoUnitario).sort((a, b) => a - b);
    const mediana = prezzi.length % 2
      ? prezzi[(prezzi.length - 1) / 2]
      : Math.round(((prezzi[prezzi.length / 2 - 1] + prezzi[prezzi.length / 2]) / 2) * 100) / 100;
    return {
      min: prezzi[0], max: prezzi[prezzi.length - 1], mediana, n: righe.length,
      unita: righe[0].unita,
      aste: righe.filter((q) => q.asta).length,
      fonti: Array.from(new Set(righe.map((q) => q.fonte)))
    };
  }

  function serialize() {
    return { pratiche, praticheArchiviate, schede, cedenti, lotti, norme, comparabili, quotazioni, proposteNorme, cassettiAzienda, reportGenerici, contatore };
  }

  /* Migrazione di una pratica salvata da una versione precedente: campi
   * nuovi (credito, quote, rimedio) e voci di checklist aggiunte dopo
   * (es. computo metrico) compaiono senza perdere i dati gia' verificati. */
  function normalizzaPraticaSalvata(p) {
    if (!p || typeof p !== 'object') return;
    const t = template(p.tipologia);
    if (t && Array.isArray(p.voci)) {
      const viste = new Set(p.voci.map((v) => v.codice));
      for (const item of t.checklist) {
        if (!viste.has(item.codice)) p.voci.push(voceDaItem(item));
      }
    }
    if (!p.credito || typeof p.credito !== 'object') p.credito = { codiceTributo: null, tipoIntervento: null, aliquota: null };
    for (const k of ['codiceTributo', 'tipoIntervento', 'aliquota']) if (!(k in p.credito)) p.credito[k] = null;
    if (!Array.isArray(p.quote)) p.quote = [];
    if (!Array.isArray(p.rimedio)) p.rimedio = [];
    if (!p.cassetto || typeof p.cassetto !== 'object') p.cassetto = { estratto: null, riconciliatoAt: null, fonte: null };
    if (!Array.isArray(p.cassetto.discrepanze)) p.cassetto.discrepanze = [];
    flusso.normalizzaFlusso(p);
  }

  function hydrate(dati) {
    if (!dati || typeof dati !== 'object') return;
    const salvate = Array.isArray(dati.pratiche) ? dati.pratiche : [];
    pratiche = salvate.filter((p) => !p.archiviata);
    praticheArchiviate = (Array.isArray(dati.praticheArchiviate) ? dati.praticheArchiviate : []).concat(salvate.filter((p) => p.archiviata));
    praticheArchiviate.forEach((p) => { p.archiviata = true; });
    pratiche.forEach(normalizzaPraticaSalvata);
    praticheArchiviate.forEach(normalizzaPraticaSalvata);
    schede = Array.isArray(dati.schede) ? dati.schede : [];
    cedenti = Array.isArray(dati.cedenti) ? dati.cedenti : [];
    lotti = Array.isArray(dati.lotti) ? dati.lotti : [];
    norme = Array.isArray(dati.norme) ? dati.norme : [];
    comparabili = Array.isArray(dati.comparabili) ? dati.comparabili : [];
    quotazioni = Array.isArray(dati.quotazioni) ? dati.quotazioni : [];
    proposteNorme = Array.isArray(dati.proposteNorme) ? dati.proposteNorme : [];
    cassettiAzienda = Array.isArray(dati.cassettiAzienda) ? dati.cassettiAzienda : [];
    reportGenerici = Array.isArray(dati.reportGenerici) ? dati.reportGenerici : [];
    contatore = Number(dati.contatore) || 0;
  }

  function stats() {
    return { pratiche: pratiche.length, praticheArchiviate: praticheArchiviate.length, schede: schede.length, cedenti: cedenti.length, lotti: lotti.length, norme: norme.length, comparabili: comparabili.length, quotazioni: quotazioni.length, contatore };
  }

  return {
    template, tipologie, creaPratica, listaPratiche, listaPraticheArchiviate, mio, aggiornaPratica, impostaStato,
    associaFile, rimuoviFile, impostaVoce, valuta,
    preparaFlussoDopoAnalisi, validaDocumento, pendingValidazione, finalizzaValidazione,
    registraReportVersione, aggiornaReportVersione, reportVersioniDi,
    registraReportGenerico, aggiornaReportGenerico, reportGenericoDi, listaReportGenerici,
    schedaCedente, voceCedente, pendingValidazioneKyc, validaDocumentoKyc, finalizzaValidazioneKyc, refusiKyc,
    confermaTuttoCedente, autoConferma, riconfermaTutto, portafoglio,
    parsaCassetto, riconciliaCassetto, confermaCassetto,
    caricaCassettoAzienda, cassettoAziendaDi, listaCassettiAzienda, riconciliaAzienda, reportAziendaPdf,
    proponiRipartizione, confermaRipartizione, valoreCassettoDiPratica,
    creaLotto, listaLotti, lottoMio, lottoReportPdf, registraReportLotto, eliminaLotto,
    scadenzeRimedio, segnaAvvisoRimedio,
    listaNorme, aggiornaNorma, normaDi, profiloFiscale, pianoConsumo,
    propostaNorma, listaProposteNorme, accettaPropostaNorma, scartaPropostaNorma,
    aggiungiComparabile, listaComparabili, eliminaComparabile, forbicePrezzo,
    aggiungiQuotazione, listaQuotazioni, eliminaQuotazione, forbiceUnitaria,
    creaCedente, listaCedenti, cedenteDa, nomeCedente, proponiAnalisi, analizzaNome, registraVerifica, driveFilePerEntry,
    shaAssociatePratiche, archiviEstratti, segnaArchivioEstratto,
    reportPdf, listaRichiestaDocumentiPdf, registraReport, archiviaPratica, ripristinaPratica, eliminaPratica, confermaTuttoPratica, credibilePerAnnoDi,
    salvaCoerenzaStudio, coerenzaStudio, registraCoerenzaStudioExecution,
    serialize, hydrate, stats, leggiZip, leggiArchivio, leggiRarDaFile, leggiArchivioDaFile
  };
}

module.exports = { createCreditiStore, TEMPLATES, KYC_CEDENTE, STATI_PRATICA, FLUSSI_PRATICA: flusso.FLUSSI_PRATICA, STATI_VOCE, ESITI, ESITI_CREDITO, ESITO_CREDITO_LABEL, GRAVITA_CREDITO, STATI_CASSETTO, FAMIGLIE_DOC, ARCHIVIO_MAX_BYTE, ARCHIVIO_MAX_VOCI, analizzaNome, analizzaTesto, nomeSenzaFirma, fileAperto, leggiZip, leggiRar, leggiRarDaFile, leggiArchivio, leggiArchivioDaFile, statoVoceDi };
