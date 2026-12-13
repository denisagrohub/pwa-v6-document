/* Registro circolare dell'output del server per la pagina Sviluppatore.
 *
 * Intercetta console.log/warn/error conservando le ultime N righe in memoria
 * (con livello e timestamp) e delegando sempre all'output originale: nulla
 * cambia nel log di Render. Zero dipendenze, costo trascurabile. Serve alla
 * console di amministrazione per vedere errori e comportamento del server
 * "come un terminale" senza accesso alla shell del servizio.
 * Solo memoria: al riavvio il registro riparte vuoto (il log persistente
 * resta quello della piattaforma). */
const LIVELLI = ['log', 'warn', 'error'];
const MAX_PREDEFINITO = 600;

function install(opts) {
  const o = opts || {};
  const max = Number(o.max) > 0 ? Number(o.max) : MAX_PREDEFINITO;
  const voci = [];
  const inizio = Date.now();
  const originali = {};

  function testoDi(args) {
    return args.map(function (a) {
      if (a instanceof Error) return a.stack || a.message;
      if (typeof a === 'object' && a !== null) {
        try { return JSON.stringify(a); } catch (_) { return String(a); }
      }
      return String(a);
    }).join(' ');
  }

  function scrivi(livello, args) {
    voci.push({ ts: Date.now(), livello, testo: testoDi(args) });
    if (voci.length > max) voci.splice(0, voci.length - max);
  }

  for (const livello of LIVELLI) {
    originali[livello] = console[livello];
    console[livello] = function () {
      try { scrivi(livello, Array.prototype.slice.call(arguments)); } catch (_) { /* mai bloccare l'output */ }
      originali[livello].apply(console, arguments);
    };
  }

  function disinstalla() {
    for (const livello of LIVELLI) console[livello] = originali[livello];
  }

  function ultime(n, soloProblemi) {
    const k = Number(n) > 0 ? Math.min(Number(n), max) : 200;
    const lista = soloProblemi ? voci.filter(function (v) { return v.livello !== 'log'; }) : voci;
    return lista.slice(-k);
  }

  function stato() {
    const m = process.memoryUsage();
    return {
      avviatoIl: inizio,
      uptimeSec: Math.floor((Date.now() - inizio) / 1000),
      memoriaMb: Math.round(m.rss / 1048576 * 10) / 10,
      heapMb: Math.round(m.heapUsed / 1048576 * 10) / 10,
      nodo: process.version,
      pid: process.pid,
      voci: voci.length,
      tetto: max
    };
  }

  return { ultime, stato, totale: function () { return voci.length; }, disinstalla };
}

module.exports = { install, LIVELLI, MAX_PREDEFINITO };
