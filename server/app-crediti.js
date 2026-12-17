/* V6crediti — pratiche di credito cedibile con checklist documentale
 * certificata (add-on). La TIPOLOGIA e' un TEMPLATE: definisce la checklist
 * (voci con obbligatorieta', criticita', validita', cardinalita', condizioni)
 * e i campi specifici; aggiungere una tipologia = aggiungere un template.
 * Ogni voce si collega a un file di una SPEDIZIONE CERTIFICATA (vedi
 * app-spedizioni.js): nome, SHA-256 e CID V6X- restano nella voce, cosi'
 * ogni documento della pratica ha data certa e verifica pubblica.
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
  { codice: 'kyc-dipendenti', titolo: 'Dichiarazione su carta intestata del numero dei dipendenti', sezione: 'Economico-finanziaria', obbligatoria: false },
  { codice: 'kyc-banche-iban', titolo: 'Elenco degli istituti di credito con IBAN per eventuali accrediti (firmato su carta intestata)', sezione: 'Bancaria', obbligatoria: true, critica: true },
  { codice: 'kyc-cassetto-fiscale', titolo: 'Cassetto fiscale aggiornato', sezione: 'Bancaria', obbligatoria: true, critica: false, validitaGiorni: 90 },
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
  { parole: ['visura'], voci: ['sb-visura-pre', 'sb-visura-post'], kyc: ['kyc-visura'] },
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
  { parole: ['bonifici', 'bonifico'], voci: ['sb-bonifici'], kyc: [] },
  { parole: ['fatture', 'fattura'], voci: ['sb-fatture'], kyc: [] },
  { parole: ['contratto', 'appalto'], voci: ['sb-contratti'], kyc: ['kyc-banche-iban'] },
  { parole: ['conformita', 'visto'], voci: ['sb-visto-conformita'], kyc: [] },
  { parole: ['delibera', 'delibere'], voci: ['sb-delibera'], kyc: [] },
  { parole: ['millesimali'], voci: ['sb-millesimali'], kyc: [] },
  { parole: ['riparto'], voci: ['sb-piano-riparto'], kyc: [] },
  { parole: ['sal', 'stato avanzamento'], voci: ['sb-sal'], kyc: [] },
  { parole: ['opzione'], voci: ['sb-opzione-ae'], kyc: [] },
  { parole: ['cessione'], voci: ['sb-contratto-cessione'], kyc: [] },
  { parole: ['cila', 'scia', 'permesso di costruire', 'pdc', 'titolo edilizio'], voci: ['sb-titolo-edilizio'], kyc: [] },
  { parole: ['notoria', 'notorieta'], voci: ['sb-dich-notoria'], kyc: [] },
  { parole: ['antiriciclaggio'], voci: ['sb-antiriciclaggio'], kyc: [] },
  { parole: ['liquidazione', 'protocollo', 'provvedimento'], voci: ['sb-evidenza-credito', 'sb-titolo-titolarita'], kyc: [] },
  { parole: ['cassetto fiscale', 'cassetto'], voci: [], kyc: ['kyc-cassetto-fiscale'] },
  { parole: ['dipendenti', 'organico'], voci: [], kyc: ['kyc-dipendenti'] },
  { parole: ['polizze', 'polizza'], voci: [], kyc: ['kyc-polizze-as'] },
  { parole: ['fideiussione'], voci: ['sb-fideiussione'], kyc: [] },
  { parole: ['relazione tecnica'], voci: ['sb-relazione-tecnica'], kyc: [] },
  { parole: ['iban', 'banche'], voci: [], kyc: ['kyc-banche-iban'] },
  { parole: ['presentazione', 'brochure', 'company profile'], voci: [], kyc: ['kyc-presentazione'] }
];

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
  const n = String(nome || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ');
  for (const pat of PATTERN_FILE) {
    if (!pat.parole.some((par) => termineIn(n, par))) continue;
    /* Stessa tipologia in versione ante e post (visura, APE): il nome del
     * file decide quale delle due voci viene proposta per prima. */
    let voci = pat.voci;
    if (/( post | postimpegno )/.test(' ' + n + ' ')) {
      voci = pat.voci.slice().sort((a, b) => (b.endsWith('-post') ? 1 : 0) - (a.endsWith('-post') ? 1 : 0));
    } else if (/( pre | ante )/.test(' ' + n + ' ')) {
      voci = pat.voci.slice().sort((a, b) => (a.endsWith('-post') ? 1 : 0) - (b.endsWith('-post') ? 1 : 0));
    }
    return voci === pat.voci ? pat : Object.assign({}, pat, { voci });
  }
  return null;
}

const TEMPLATES = {
  superbonus110: {
    id: 'superbonus110',
    nome: 'Superbonus 110%',
    famiglia: 'edilizia',
    perimetro: 'crediti gia\u2019 riconosciuti (protocollati/liquidati)',
    sottotipologie: ['ecobonus', 'sismabonus', 'barriere', 'fotovoltaico'],
    campi: ['sottotipologia', 'annoCredito', 'multiutenza'],
    checklist: [
      { codice: 'sb-titolo-edilizio', titolo: 'Titolo abilitativo edilizio (CILA-Superbonus, SCIA, PdC o altra pratica edilizia)', sezione: 'Edilizia e tecnica', obbligatoria: true, critica: true },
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
      { codice: 'sb-visto-conformita', titolo: 'Visto di conformita\u2019 rilasciato da professionista abilitato', sezione: 'Documentazione fiscale', obbligatoria: true, critica: true },
      { codice: 'sb-fideiussione', titolo: 'Polizza fideiussoria / cauzione', sezione: 'Documentazione fiscale', obbligatoria: false },
      { codice: 'sb-identita-parti', titolo: 'Documenti di identita\u2019 delle parti coinvolte', sezione: 'Controlli e tracciabilita\u2019', obbligatoria: true, critica: false, multipla: true },
      { codice: 'sb-antiriciclaggio', titolo: 'Documentazione antiriciclaggio (verifica clientela, titolarita\u2019 effettiva, tracciabilita\u2019 pagamenti)', sezione: 'Controlli e tracciabilita\u2019', obbligatoria: true, critica: true },
      { codice: 'sb-sal', titolo: 'SAL (stati avanzamento lavori) con fatture e bonifici collegati', sezione: 'Controlli e tracciabilita\u2019', obbligatoria: false, multipla: true },
      { codice: 'sb-opzione-ae', titolo: 'Comunicazione opzione all\u2019Agenzia delle Entrate (cessione o sconto)', sezione: 'Controlli e tracciabilita\u2019', obbligatoria: true, critica: true },
      { codice: 'sb-contratto-cessione', titolo: 'Contratto di cessione del credito (se presente)', sezione: 'Controlli e tracciabilita\u2019', obbligatoria: false },
      { codice: 'sb-visura-pre', titolo: 'Visura catastale pre-intervento (titolarita\u2019)', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: true, critica: true },
      { codice: 'sb-visura-post', titolo: 'Visura catastale post-intervento (aggiornamento/voltura)', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: true, critica: true },
      { codice: 'sb-as-fiscale', titolo: 'Asseverazione fiscale di congruita\u2019', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: true, critica: true },
      { codice: 'sb-piano-riparto', titolo: 'Piano di riparto firmato', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: true, critica: true, condizione: { campo: 'multiutenza', valori: [true] } },
      { codice: 'sb-evidenza-credito', titolo: 'Evidenza del credito riconosciuto: protocollo/liquidazione AE o piano di riparto riconosciuto', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: true, critica: true },
      { codice: 'sb-titolo-titolarita', titolo: 'Titolo di titolarita\u2019 del cedente (credito originario o atto di acquisto)', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: true, critica: true },
      { codice: 'sb-extra', titolo: 'Ulteriore documentazione della pratica', sezione: 'Titolarita\u2019 ed evidenza del credito', obbligatoria: false, multipla: true }
    ]
  }
};

const STATI_VOCE = ['mancante', 'da-richiedere', 'caricata', 'certificata'];
const ESITI = ['', 'ok', 'da-approfondire', 'bloccante'];
const STATI_PRATICA = ['raccolta', 'in-verifica', 'pronta', 'scartata'];
/* Stesse misure di pagina del certificato (certificato-pagina.js): il report
 * usa la STESSA grafica, quindi stessi margini. */
const W = 595.28, M = 48;

function generaId() {
  return require('crypto').randomBytes(8).toString('hex');
}

function sha256hex(buf) {
  return require('crypto').createHash('sha256').update(buf).digest('hex');
}

function pulisci(t, max) {
  return String(t === undefined || t === null ? '' : t).trim().slice(0, max || 200);
}

function createCreditiStore({ clock, spedizioni } = {}) {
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
  let schede = [];
  let cedenti = [];
  let contatore = 0;

  function template(tipologia) {
    return TEMPLATES[String(tipologia || '')] || null;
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
    if (!dati.tenant || typeof dati.tenant !== 'string') return { ok: false, error: 'Tenant mancante' };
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
    const at = now();
    const rec = {
      id: generaId(),
      codice: nuovoCodice(),
      tenant: dati.tenant,
      azienda: pulisci(dati.azienda, 120) || dati.tenant,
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
      note: pulisci(dati.note, 500) || null,
      spedizioneId: pulisci(dati.spedizioneId, 40) || null,
      stato: 'raccolta',
      voci: t.checklist.map(voceDaItem),
      createdAt: at,
      aggiornataAt: at,
      reportCid: null,
      reportHash: null,
      reportAt: null
    };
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
      note: p.note,
      spedizioneId: p.spedizioneId,
      stato: p.stato,
      voci: p.voci,
      completezza: val.completezza,
      copertura: val.copertura,
      mancanti: val.mancanti,
      senzaDocumento: val.senzaDocumento,
      inAttesa: val.inAttesa,
      bloccanti: val.bloccanti,
      pronta: val.pronta,
      reportCid: p.reportCid,
      reportHash: p.reportHash,
      reportAt: p.reportAt,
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
    return { completezza, copertura, mancanti, senzaDocumento, inAttesa, bloccanti, pronta: mancanti.length === 0 };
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
    const allegato = { spedizioneId: file.spedizioneId, fileId: String(ref.fileId), nome: file.nome, sha256: file.sha256, dimensione: file.dimensione, cid: file.cid, associatoAt: now() };
    const giaVista = (v.files || []).find((x) => x.fileId === allegato.fileId && x.spedizioneId === allegato.spedizioneId && x.verifica);
    if (giaVista) allegato.verifica = giaVista.verifica;
    if (item.multipla) {
      v.files = (v.files || []).filter((f) => f.fileId !== allegato.fileId || f.spedizioneId !== allegato.spedizioneId);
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
    }
    if (patch.note !== undefined) v.note = pulisci(patch.note, 300) || null;
    v.aggiornataAt = now();
    p.aggiornataAt = now();
    return { ok: true, pratica: view(p) };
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
      if (!viste.has(p.tenant)) viste.set(p.tenant, { tenant: p.tenant, azienda: p.azienda, email: p.tenant.startsWith('email:') ? p.tenant.slice(6) : null, manuale: false, createdAt: p.createdAt });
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

  /* ── Scheda cedente (KYC, condivisa tra pratiche) ─────── */

  function scheda(tenant) {
    let s = schede.find((x) => x.tenant === tenant);
    if (!s) {
      s = { tenant, voci: KYC_CEDENTE.map(voceDaItem), aggiornataAt: now() };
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
    return { tenant: s.tenant, voci, completezza: Math.round(((attive.length - mancanti.length) / attive.length) * 100), mancanti, verificata: mancanti.length === 0, aggiornataAt: s.aggiornataAt };
  }

  function schedaCedente(tenant) {
    if (!tenant || typeof tenant !== 'string') return { ok: false, error: 'Tenant mancante' };
    return { ok: true, scheda: viewScheda(scheda(tenant)) };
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
        const allegato = { spedizioneId: f.spedizioneId, fileId: String(patch.file.fileId), nome: f.nome, sha256: f.sha256, dimensione: f.dimensione, cid: f.cid, associatoAt: now() };
        const giaVista = (v.files || []).find((x) => x.fileId === allegato.fileId && x.spedizioneId === allegato.spedizioneId && x.verifica);
        if (giaVista) allegato.verifica = giaVista.verifica;
        if (item.multipla) {
          v.files = (v.files || []).filter((x) => x.fileId !== allegato.fileId || x.spedizioneId !== allegato.spedizioneId);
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
      if (impostaVoce(id, tenant, v.codice, { esito: 'ok' }).ok) confermate++;
    }
    const dopo = mio(id, tenant);
    return { ok: true, confermate, pratica: view(dopo) };
  }

  function registraVerifica(tenant, spedizioneId, fileId, verifica) {
    if (!tenant || !spedizioneId || !fileId) return { ok: false, error: 'Tenant, spedizione o file mancanti' };
    if (!verifica || typeof verifica !== 'object') return { ok: false, error: 'Verifica mancante' };
    const dataDoc = Array.isArray(verifica.date) && verifica.date.length
      ? new Date(verifica.date[verifica.date.length - 1] + 'T00:00:00Z').getTime()
      : null;
    let toccate = 0;
    const vociToccate = [];
    const attacca = (v, giorni) => {
      const al = (v.files || []).find((x) => x.spedizioneId === String(spedizioneId) && x.fileId === String(fileId));
      if (!al) return;
      al.verifica = {
        esito: verifica.esito === 'ok' ? 'ok' : 'avviso',
        aziendaTrovata: verifica.aziendaTrovata === true,
        controlli: Array.isArray(verifica.controlli) ? verifica.controlli : [],
        date: Array.isArray(verifica.date) ? verifica.date : [],
        verificatoAt: verifica.verificatoAt || null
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

  function datiReport(p, kyc) {
    return {
      pratica: p,
      kyc,
      manifestHash: sha256hex(Buffer.from(JSON.stringify({ voci: p.voci, kyc: kyc.voci.map((v) => ({ codice: v.codice, stato: v.stato, esito: v.esito, files: (v.files || []).map((f) => f.sha256) })) })))
    };
  }

  async function reportPdf(id, tenant) {
    const p = mio(id, tenant);
    if (!p) return null;
    const pdfLib = require('pdf-lib');
    const pagina = require('./certificato-pagina.js');
    const kyc = viewScheda(scheda(p.tenant));
    const dati = datiReport(p, kyc);
    const t = template(p.tipologia);
    const L = await pagina.creaLayoutCertificato(await pdfLib.PDFDocument.create(), pdfLib, {
      intestazione: 'REPORT DI DUE DILIGENCE N. ' + p.codice,
      titolo: 'Report di due diligence \u2014 ' + t.nome,
      sottotitolo: 'Checklist documentale certificata del credito: cosa \u00e8 arrivato con data certa, cosa manca e gli esiti della verifica',
      issued: new Date(now()).toISOString().replace('T', ' ').slice(0, 19) + 'Z',
      tsaOk: false
    });
    const val = valuta(p);
    L.section('1. LA PRATICA');
    L.kv('Codice pratica', p.codice);
    L.kv('Tipologia', t.nome + (t.perimetro ? ' \u2014 ' + t.perimetro : ''));
    L.kv('Etichetta', p.etichetta);
    if (p.sottotipologia) L.kv('Sottotipologia', p.sottotipologia);
    if (p.annoCredito) L.kv('Anno del credito', String(p.annoCredito));
    L.kv('Cedente', p.azienda);
    if (p.committente) L.kv('Committente', p.committente);
    if (p.generatore) L.kv('Generatore', p.generatore);
    L.kv('Immobile', [p.immobile.indirizzo, p.immobile.comune, p.immobile.prov, p.immobile.catastale].filter(Boolean).join(' \u2014 ') || '-');
    L.kv('Multiutenza', p.multiutenza ? 'si\u2019' : 'no');
    for (const [k, lab] of [['snRiconosciuto', 'SN riconosciuto'], ['protocollato', 'Protocollato AE'], ['liquidato', 'Liquidato AE'], ['residuo', 'Residuo'], ['prezzoRichiesto', 'Prezzo richiesto']]) {
      if (p.importi[k] !== null && p.importi[k] !== undefined) L.kv('Importo ' + lab, p.importi[k].toLocaleString('it-IT') + ' \u20ac', true);
    }
    if (p.spedizioneId) L.kv('Spedizione certificata', p.spedizioneId);
    L.kv('Stato', p.stato);

    L.section('2. SCHEDA CEDENTE (KYC)');
    L.kv('Verificata', kyc.verificata ? 'si\u2019' : 'no');
    L.kv('Completezza KYC', kyc.completezza + '%');
    const titoloKyc = (codice) => {
      const it = KYC_CEDENTE.find((c) => c.codice === codice);
      return it ? it.titolo : codice;
    };
    const kycVoci = kyc.voci || [];
    const kycInAttesa = kycVoci.filter((v) => (v.files || []).length && v.stato !== 'certificata');
    const kycSenzaDoc = kyc.mancanti.filter((codice) => {
      const v = kycVoci.find((x) => x.codice === codice);
      return !v || !(v.files || []).length;
    });
    L.kv('In attesa di conferma (documento arrivato)', kycInAttesa.length ? kycInAttesa.map((v) => v.titolo || titoloKyc(v.codice)).join(' \u2022 ') : 'nessuna');
    L.kv('Mancanti (nessun documento arrivato)', kycSenzaDoc.length ? kycSenzaDoc.map(titoloKyc).join(' \u2022 ') : 'nessuna');

    L.section('3. CHECKLIST DOCUMENTALE (ARRIVO CERTIFICATO)');
    const STATO_LABEL = {
      certificata: 'certificata (esito: ok)',
      caricata: 'documento arrivato, esito da confermare',
      mancante: 'nessun documento',
      'da-richiedere': 'da richiedere al cedente'
    };
    for (const item of t.checklist) {
      if (!voceAttiva(item, p)) continue;
      const v = p.voci.find((x) => x.codice === item.codice);
      const files = (v.files || []).map((f) => f.nome + ' (SHA-256 ' + String(f.sha256).slice(0, 16) + '\u2026' + (f.cid ? ', cert. ' + f.cid : '') + ')').join('; ');
      const riga = item.titolo
        + ' \u2014 ' + (STATO_LABEL[v.stato] || ('stato: ' + v.stato))
        + (item.obbligatoria ? ', obbligatoria' : ', facoltativa')
        + (item.critica ? ', CRITICA' : '')
        + (v.esito && v.esito !== 'ok' ? ', esito: ' + v.esito : '')
        + (files ? '. Documento: ' + files : '. Nessun documento.');
      if (L.y < M + 60) L.newPage();
      L.page.drawText('\u2022', { x: M + 2, y: L.y, size: 8, color: L.MUTED });
      const righe = L.wrapTesto(L.pulito(riga), (t2) => L.tw(t2, 7.8), W - M * 2 - 14);
      for (const ln of righe) {
        L.page.drawText(ln, { x: M + 14, y: L.y, size: 7.8, color: v.stato === 'certificata' ? L.INK : L.MUTED });
        L.y -= 10.5;
      }
      L.y -= 2;
    }

    L.section('4. SINTESI');
    const titoloDi = (codice) => {
      const it = t.checklist.find((c) => c.codice === codice);
      return it ? it.titolo : codice;
    };
    const attive = t.checklist.filter((i) => i.obbligatoria && voceAttiva(i, p));
    L.kv('Voci obbligatorie certificate', (attive.length - val.mancanti.length) + ' su ' + attive.length + ' (' + val.completezza + '%)');
    L.kv('Copertura documentale (documento arrivato, esito eventualmente da confermare)', val.copertura + '%');
    L.kv('In attesa di conferma (documento arrivato)', val.inAttesa.length ? val.inAttesa.map(titoloDi).join(' \u2022 ') : 'nessuna');
    L.kv('Mancanti (nessun documento arrivato)', val.senzaDocumento.length ? val.senzaDocumento.map(titoloDi).join(' \u2022 ') : 'nessuna');
    L.kv('Critiche aperte', val.bloccanti.length ? val.bloccanti.map(titoloDi).join(' \u2022 ') : 'nessuna');
    L.kv('Pronta per la vendita', val.pronta ? 'si\u2019 (tutte le voci obbligatorie certificate)' : 'no');
    L.kv('Impronta del manifesto', dati.manifestHash);
    L.y -= 6;
    const nota = [
      'Il presente report attesta lo stato della checklist al momento dell\u2019emissione:',
      'ogni documento elencato e\u2019 arrivato tramite spedizione certificata V6 Sign',
      '(nome, dimensione e SHA-256 con data certa e verifica pubblica del CID).',
      'Il report NON esprime un giudizio di merito sul credito ne\u2019 la veridicita\u2019',
      'dei contenuti: attesta cosa e\u2019 arrivato, cosa manca e gli esiti della verifica.'
    ];
    for (const ln of L.wrapTesto(L.pulito(nota.join(' ')), (t2) => L.tw(t2, 7.4), W - M * 2)) {
      if (L.y < M + 30) L.newPage();
      L.page.drawText(ln, { x: M, y: L.y, size: 7.4, color: L.MUTED });
      L.y -= 10;
    }
    return { pdf: Buffer.from(await L.doc.save()), manifestHash: dati.manifestHash };
  }

  function registraReport(id, tenant, cid, hash) {
    const p = mio(id, tenant);
    if (!p) return { ok: false, error: 'Pratica non trovata' };
    p.reportCid = pulisci(cid, 40) || null;
    p.reportHash = /^[0-9a-fA-F]{64}$/.test(String(hash || '')) ? String(hash).toLowerCase() : p.reportHash;
    p.reportAt = now();
    return { ok: true, pratica: view(p) };
  }

  function eliminaPratica(id, tenant) {
    const i = pratiche.findIndex((p) => p.id === String(id || '') && (!tenant || p.tenant === tenant));
    if (i < 0) return false;
    pratiche.splice(i, 1);
    return true;
  }

  /* Analisi automatica: prende l'elenco dei file delle spedizioni del
   * cedente e collega ciascuno alla voce giusta (KYC prima, poi checklist).
   * File gia' associati vengono saltati; i non riconosciuti finiscono in
   * 'ambigui' per la classifica manuale. L'esito non tocca: resta
   * 'caricata' finche' l'operatore non lo conferma. */
  function proponiAnalisi(tenant, files) {
    if (!tenant || typeof tenant !== 'string') return { ok: false, error: 'Tenant mancante' };
    const elenco = Array.isArray(files) ? files : [];
    const risultato = { associazioni: [], kyc: [], ambigui: [] };
    /* Il file gia' presente su una voce non viene riproposto: lo stesso
     * documento puo' pero' servire sia il KYC che la checklist. */
    for (const f of elenco) {
      if (!f.fileId) continue;
      const pat = analizzaNome(f.nome);
      if (!pat) { risultato.ambigui.push({ nome: f.nome, spedizioneId: f.spedizioneId, fileId: f.fileId }); continue; }
      for (const codice of pat.kyc) {
        const item = KYC_CEDENTE.find((i) => i.codice === codice);
        const voce = (scheda(tenant).voci || []).find((x) => x.codice === codice);
        if (!item || !voce) continue;
        const prima = (voce.files || []).some((x) => x.fileId === String(f.fileId) && x.spedizioneId === String(f.spedizioneId));
        if ((voce.files || []).length && !item.multipla) continue;
        const esito = voceCedente(tenant, codice, { file: { spedizioneId: f.spedizioneId, fileId: f.fileId } });
        if (esito.ok && !prima) {
          risultato.kyc.push({ voce: codice, file: f.nome, spedizioneId: f.spedizioneId, fileId: f.fileId });
          break;
        }
      }
      for (const codice of pat.voci) {
        const p = pratiche.find((x) => x.tenant === tenant && (x.voci || []).some((v) => v.codice === codice));
        if (!p) continue;
        const item = template(p.tipologia).checklist.find((i) => i.codice === codice);
        const voce = p.voci.find((v) => v.codice === codice);
        if (!item || !voce) continue;
        const prima = (voce.files || []).some((x) => x.fileId === String(f.fileId) && x.spedizioneId === String(f.spedizioneId));
        if ((voce.files || []).length && !item.multipla) continue;
        const esito = associaFile(p.id, tenant, codice, { spedizioneId: f.spedizioneId, fileId: f.fileId });
        if (esito.ok && !prima) {
          risultato.associazioni.push({ pratica: p.codice, voce: codice, file: f.nome, spedizioneId: f.spedizioneId, fileId: f.fileId });
          break;
        }
      }
    }
    return { ok: true, analisi: risultato };
  }

  function serialize() {
    return { pratiche, schede, cedenti, contatore };
  }

  function hydrate(dati) {
    if (!dati || typeof dati !== 'object') return;
    pratiche = Array.isArray(dati.pratiche) ? dati.pratiche : [];
    schede = Array.isArray(dati.schede) ? dati.schede : [];
    cedenti = Array.isArray(dati.cedenti) ? dati.cedenti : [];
    contatore = Number(dati.contatore) || 0;
  }

  function stats() {
    return { pratiche: pratiche.length, schede: schede.length, cedenti: cedenti.length, contatore };
  }

  return {
    template, tipologie, creaPratica, listaPratiche, mio, aggiornaPratica, impostaStato,
    associaFile, rimuoviFile, impostaVoce, valuta,
    schedaCedente, voceCedente, confermaTuttoCedente,
    creaCedente, listaCedenti, cedenteDa, nomeCedente, proponiAnalisi, analizzaNome, registraVerifica,
    reportPdf, registraReport, eliminaPratica, confermaTuttoPratica,
    serialize, hydrate, stats
  };
}

module.exports = { createCreditiStore, TEMPLATES, KYC_CEDENTE, STATI_PRATICA, STATI_VOCE, ESITI, analizzaNome };
