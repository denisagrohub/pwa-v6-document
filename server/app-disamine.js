'use strict';

const crypto = require('crypto');

const FILE = 'v6-crediti-disamine.json';
const FASI = [
  { id: 'estrazione', etichetta: 'Estrazione e classificazione dei documenti' },
  { id: 'associazioni', etichetta: 'Associazione a checklist e KYC' },
  { id: 'ocr', etichetta: 'Lettura dei contenuti con OCR' },
  { id: 'validazione', etichetta: 'Preparazione degli esiti automatici' },
  { id: 'report', etichetta: 'Generazione dei report' },
  { id: 'consegna', etichetta: 'Aggiornamento delle pratiche' }
];
const STATI = ['in_coda', 'in_lavorazione', 'completata', 'errore'];
const LOG_MAX = 200;

function copia(job) {
  return JSON.parse(JSON.stringify(job));
}

function createDisamineManager({ persist, clock, esegui, planifica } = {}) {
  if (!persist) throw new Error('Persistenza mancante');
  if (typeof esegui !== 'function') throw new Error('Esecutore disamina mancante');
  const now = typeof clock === 'function' ? clock : Date.now;
  const pianifica = typeof planifica === 'function' ? planifica : (fn) => setImmediate(fn);
  let jobs = [];
  let attivo = null;
  const attese = new Map();
  let ultimoSalvataggio = 0;

  function salva(force) {
    const ts = now();
    if (!force && ts - ultimoSalvataggio < 200) return;
    ultimoSalvataggio = ts;
    persist.salvaJsonAtomico(FILE, jobs);
  }

  function pubblica(job) {
    salva(false);
    const attesa = attese.get(job.id);
    if (attesa && (job.stato === 'completata' || job.stato === 'errore')) {
      attese.delete(job.id);
      attesa.resolve(copia(job));
    }
  }

  function jobDi(id) {
    return jobs.find((j) => j.id === String(id || '')) || null;
  }

  function aggiorna(id, patch, force) {
    const job = jobDi(id);
    if (!job) return null;
    Object.assign(job, patch || {}, { aggiornatoAt: now() });
    salva(force !== false);
    return job;
  }

  function inizializzaPassed() {
    return FASI.map((f) => Object.assign({}, f, { stato: 'in_attesa' }));
  }

  function aggiungiLog(job, tipo, fase, dettaglio) {
    if (!Array.isArray(job.log)) job.log = [];
    const avanzamento = Number(job.avanzamento);
    job.log.push({
      ts: new Date(now()).toISOString(),
      tipo: String(tipo || 'progresso').slice(0, 40),
      fase: fase ? String(fase).slice(0, 60) : null,
      avanzamento: Number.isFinite(avanzamento) ? Math.max(0, Math.min(100, Math.round(avanzamento))) : 0,
      dettaglio: String(dettaglio || '').slice(0, 500)
    });
    if (job.log.length > LOG_MAX) job.log.splice(0, job.log.length - LOG_MAX);
  }

  function copiaSenzaLog(job, opzioni) {
    const out = copia(job);
    if (opzioni && opzioni.senzaLog) delete out.log;
    return out;
  }

  function avvia(dati) {
    const tenant = String((dati && dati.tenant) || '').trim();
    if (!tenant) return { ok: false, error: 'Tenant mancante' };
    const at = now();
    const job = {
      id: crypto.randomBytes(12).toString('hex'),
      tenant,
      praticaId: dati.praticaId ? String(dati.praticaId) : null,
      tutto: dati.tutto === true,
      spedizioneId: dati.spedizioneId ? String(dati.spedizioneId) : null,
      origine: String(dati.origine || 'console').slice(0, 60),
      stato: 'in_coda',
      avanzamento: 0,
      faseCorrente: 'in_coda',
      passi: inizializzaPassed(),
      createdAt: new Date(at).toISOString(),
      aggiornataAt: new Date(at).toISOString(),
      startedAt: null,
      completedAt: null,
      risultato: null,
      error: null,
      log: []
    };
    jobs.push(job);
    aggiungiLog(job, 'avvio', 'in_coda', 'Disamina accodata');
    salva(true);
    pianifica(() => { void processa(); });
    return { ok: true, job: copia(job) };
  }

  function progresso(id, dati) {
    const job = jobDi(id);
    if (!job || job.stato === 'completata' || job.stato === 'errore') return;
    const d = dati || {};
    const fase = FASI.find((f) => f.id === d.fase);
    if (fase) {
      job.passi.forEach((p) => {
        if (p.id === fase.id && p.stato === 'in_attesa') p.stato = 'in_corso';
        if (FASI.findIndex((f) => f.id === p.id) < FASI.findIndex((f) => f.id === fase.id) && p.stato === 'in_corso') p.stato = 'completato';
      });
      job.faseCorrente = fase.id;
    }
    if (Number.isFinite(Number(d.avanzamento))) job.avanzamento = Math.max(0, Math.min(100, Math.round(Number(d.avanzamento))));
    if (d.dettaglio) job.dettaglio = String(d.dettaglio).slice(0, 300);
    if (job.stato === 'in_coda') job.stato = 'in_lavorazione';
    if (!job.startedAt) job.startedAt = new Date(now()).toISOString();
    aggiungiLog(job, 'progresso', fase ? fase.id : job.faseCorrente, d.dettaglio || (fase && fase.etichetta) || '');
    pubblica(job);
  }

  async function eseguiJob(job) {
    attivo = job.id;
    job.stato = 'in_lavorazione';
    job.startedAt = new Date(now()).toISOString();
    aggiungiLog(job, 'avvio', 'in_lavorazione', 'Esecuzione avviata');
    salva(true);
    try {
      const risultato = await esegui(job, (dati) => progresso(job.id, dati));
      job.risultato = risultato && typeof risultato === 'object' ? risultato : null;
      const fallito = risultato && risultato.ok === false;
      job.stato = fallito ? 'errore' : 'completata';
      job.error = fallito ? String(risultato && risultato.error || 'Disamina non completata').slice(0, 500) : null;
      job.avanzamento = 100;
      job.faseCorrente = fallito ? 'errore' : 'conclusa';
      job.passi.forEach((p) => {
        if (fallito && p.stato === 'in_corso') p.stato = 'errore';
        else if (!fallito) p.stato = 'completato';
      });
      if (fallito && !job.passi.some((p) => p.stato === 'errore')) {
        const corrente = job.passi.find((p) => p.stato === 'in_attesa');
        if (corrente) corrente.stato = 'errore';
      }
      job.completedAt = new Date(now()).toISOString();
      aggiungiLog(job, fallito ? 'errore' : 'completata', fallito ? 'errore' : 'conclusa', fallito ? job.error : 'Disamina completata');
      salva(true);
      const attesa = attese.get(job.id);
      if (attesa) {
        attese.delete(job.id);
        attesa.resolve(copia(job));
      }
    } catch (err) {
      job.stato = 'errore';
      job.error = String(err && err.message || 'Errore inatteso').slice(0, 500);
      job.completedAt = new Date(now()).toISOString();
      aggiungiLog(job, 'errore', 'errore', job.error);
      job.passi.forEach((p) => { if (p.stato === 'in_corso') p.stato = 'errore'; });
      salva(true);
      const attesa = attese.get(job.id);
      if (attesa) {
        attese.delete(job.id);
        attesa.reject(err);
      }
    } finally {
      if (attivo === job.id) attivo = null;
      void processa();
    }
  }

  async function processa() {
    if (attivo) return;
    const prossimo = jobs.find((j) => j.stato === 'in_coda');
    if (!prossimo) return;
    await eseguiJob(prossimo);
  }

  function attendi(id) {
    const job = jobDi(id);
    if (!job) return Promise.resolve(null);
    if (job.stato === 'completata' || job.stato === 'errore') return Promise.resolve(copia(job));
    return new Promise((resolve, reject) => attese.set(job.id, { resolve, reject }));
  }

  function lista(tenant, opzioni) {
    return jobs.filter((j) => !tenant || j.tenant === tenant).map((j) => copiaSenzaLog(j, opzioni)).reverse();
  }

  function ottieni(id, tenant, opzioni) {
    const job = jobDi(id);
    if (!job || (tenant && job.tenant !== tenant)) return null;
    return copiaSenzaLog(job, opzioni);
  }

  function idrata(dati) {
    jobs = Array.isArray(dati) ? dati.filter((j) => j && STATI.includes(j.stato)).map((j) => Object.assign(j, {
      passi: Array.isArray(j.passi) && j.passi.length ? j.passi : inizializzaPassed(),
      log: Array.isArray(j.log) ? j.log : []
    })) : [];
    jobs.forEach((j) => {
      if (j.stato === 'in_lavorazione') {
        j.stato = 'in_coda';
        j.faseCorrente = 'in_coda';
        j.avanzamento = 0;
        j.startedAt = null;
        j.passi.forEach((p) => { if (p.stato === 'in_corso') p.stato = 'in_attesa'; });
        j.error = 'Ripresa dopo il riavvio del server';
        aggiungiLog(j, 'ripresa', 'in_coda', j.error);
      }
    });
    salva(true);
    if (jobs.some((j) => j.stato === 'in_coda')) pianifica(() => { void processa(); });
  }

  return { avvia, attendi, lista, ottieni, idrata, progresso, aggiorna, FILE, FASI };
}

module.exports = { FILE, FASI, STATI, LOG_MAX, createDisamineManager };
