/* Pool di worker per il lavoro CPU-bound (assemblaggio PDF e certificato
 * di firma): ogni assemblaggio gira in un worker_threads nativo (zero
 * dipendenze) cosi' l'event loop resta reattivo sotto carico, invece di
 * bloccare tutto il server per la durata di pdf-lib.
 *
 * - cap reale: al massimo `dimensione` worker vivi; gli extra aspettano in
 *   coda invece di sprecare CPU in isolati concorrenti (sotto quota cgroup
 *   piu' thread non aggiungono capacita', solo overhead);
 * - la dimensione segue la CPU EFFETTIVA (quota cgroup quando presente,
 *   altrimenti os.cpus()), meno un core lasciato all'event loop: su un
 *   servizio da 1 vCPU il pool e' 1, su macchine piu' grandi scala fino al
 *   massimo configurabile;
 * - i worker nascono al primo uso (chi non assembla non paga nulla) e
 *   restano caldi; uno morto viene sostituito al prossimo compito;
 * - timeout per compito: un worker bloccato viene terminato e il compito
 *   rifiutato (l'assemblaggio e' fail-open: senza PDF finale le copie
 *   firmate individuali restano inviate via email);
 * - unref: i worker non tengono vivo il processo.
 */
'use strict';
const { Worker } = require('worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');

/* CPU effettivamente disponibili per questo processo: la quota cgroup quando
 * c'e' (Render/containers), altrimenti i core della macchina. */
function cpuEffettive() {
  try {
    const riga = fs.readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/);
    if (riga[0] !== 'max' && Number(riga[0]) > 0 && Number(riga[1]) > 0) {
      return Math.floor(Number(riga[0]) / Number(riga[1]));
    }
  } catch (_) { /* cgroup v2 assente */ }
  try {
    const q = Number(fs.readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_quota_us', 'utf8'));
    const p = Number(fs.readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_period_us', 'utf8'));
    if (q > 0 && p > 0) return Math.floor(q / p);
  } catch (_) { /* cgroup v1 assente */ }
  return os.cpus().length;
}

function createPdfPool(opts) {
  const o = opts || {};
  const dimensione = Math.max(1, Math.min(Number(o.max) || 4, (cpuEffettive() || 1) - 1 || 1));
  const timeoutMs = Number(o.timeoutMs) || 30000;
  const liberi = [];
  const inAttesa = [];
  const conteggi = { creati: 0, compiti: 0, ritornati: 0, scartati: 0 };
  let vivi = 0;
  let seq = 0;

  function creaWorker() {
    const w = new Worker(path.join(__dirname, 'pdf-assemblaggio-worker.js'));
    conteggi.creati++;
    vivi++;
    w._v6compiti = new Map();
    w.unref();
    w.on('message', (msg) => {
      const compito = w._v6compiti.get(msg.id);
      if (!compito) return;
      w._v6compiti.delete(msg.id);
      clearTimeout(compito.timer);
      conteggi.ritornati++;
      liberi.push(w);
      if (msg.ok) compito.risolvi(msg.esito);
      else compito.rifiuta(new Error(msg.error || 'assemblaggio fallito nel worker'));
      svuotaCoda();
    });
    w.on('error', (err) => {
      rigettaCompiti(w, err);
    });
    w.on('exit', (code) => {
      if (w._v6morto) return;
      w._v6morto = true;
      vivi--;
      rigettaCompiti(w, new Error('worker assemblaggio terminato (' + code + ')'));
      svuotaCoda();
    });
    return w;
  }

  function rigettaCompiti(w, err) {
    for (const compito of w._v6compiti.values()) {
      clearTimeout(compito.timer);
      compito.rifiuta(err);
    }
    w._v6compiti.clear();
    const i = liberi.indexOf(w);
    if (i >= 0) liberi.splice(i, 1);
    svuotaCoda();
  }

  function scattaTimeout(compito) {
    if (compito.w) {
      compito.w._v6morto = true;
      const i = liberi.indexOf(compito.w);
      if (i >= 0) liberi.splice(i, 1);
      compito.w.terminate().catch(() => {});
      compito.w._v6compiti.delete(compito.id);
      vivi--;
    } else {
      const i = inAttesa.indexOf(compito);
      if (i >= 0) inAttesa.splice(i, 1);
    }
    conteggi.scartati++;
    compito.rifiuta(new Error('timeout assemblaggio PDF (' + timeoutMs + 'ms)'));
    svuotaCoda();
  }

  function assegna(w, compito) {
    compito.w = w;
    w._v6compiti.set(compito.id, compito);
    w.postMessage(Object.assign({ id: compito.id }, compito.job));
  }

  function svuotaCoda() {
    while (inAttesa.length) {
      let w = null;
      while (liberi.length) {
        const cand = liberi.pop();
        if (!cand._v6morto) { w = cand; break; }
      }
      if (!w) {
        if (vivi < dimensione) w = creaWorker();
        else break;
      }
      assegna(w, inAttesa.shift());
    }
  }

  function esegui(job) {
    conteggi.compiti++;
    return new Promise((risolvi, rifiuta) => {
      const compito = { id: ++seq, job, risolvi, rifiuta, w: null, timer: null };
      compito.timer = setTimeout(() => scattaTimeout(compito), timeoutMs);
      inAttesa.push(compito);
      svuotaCoda();
    });
  }

  function stat() {
    return { creati: conteggi.creati, vivi, compiti: conteggi.compiti, ritornati: conteggi.ritornati, scartati: conteggi.scartati, inCoda: inAttesa.length, dimensione };
  }

  return { esegui, dimensione, stat };
}

module.exports = { createPdfPool, cpuEffettive };
