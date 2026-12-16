/*
 * Test di carico del REGISTRO DEI CORSI di V6 Attend:
 * i corsisti NON firmano tutti nello stesso istante ordinato — alcune firme
 * arrivano simultanee, con doppii invii concorrenti e tentativi fuori ordine.
 *
 *   - 6 aule da 50 corsisti + 1 aula di stress da 5: ogni firma e' una
 *     richiesta HTTP vera al server reale
 *   - onda 1: i 5 momenti del docente sparati TUTTI insieme -> i vincitori
 *     formano sempre un PREFISSO della sequenza (mai buchi), perdenti 409
 *   - onda 2: i 50 corsisti firmano 'entrata' nello stesso istante -> 50 x 200
 *   - onda 3: 50 doppii invii + 50 uscite insieme -> 50 x 409 firma_gia_presente
 *     + 50 x 200 (una sola firma per momento per corsista anche sotto carico)
 *   - doppio click: lo stesso corsista spara 'entrata' due volte insieme ->
 *     esattamente 1 x 200 + 1 x 409
 *   - catena integra, conteggi ESATTI, 7 PDF registro validi, latenze
 *
 * Avvio: node tests/carico-registro.js
 */
const PORT = 4194;
const HOOK_PORT = 4195;
const B = '/api/v1/attend';
const AULE = 6;
const PER_AULA = 50;
process.env.PORT = String(PORT);
process.env.V6_ATTEND_WEBHOOK_LOOPBACK = '1';
process.env.V6_ATTEND_ORIGIN = 'http://127.0.0.1:' + PORT;
/* Il test misura la concorrenza reale (onde di 50 + doppii), non il rate
 * limit: senza lo spegnimento i 429 si mescolano alle 409 attese e rovinano
 * i conteggi esatti. Come in carico-massimo. */
process.env.V6_ATTEND_RATE_CORSISTA = '0';
process.env.V6_ATTEND_RATE_ADMIN = '0';
process.env.V6_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v6attend-carico-registro-'));
process.env.V6_ATTEND_ADMIN_KEY = 'admin-carico-registro';
process.env.APP_TOKEN_SECRET = 'segreto-carico-registro';

const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

let passed = 0, failures = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  \u2713 ' + msg); }
  else { failures++; console.error('  \u2717 ' + msg); }
}

const ricevitore = http.createServer((req, res) => {
  req.resume();
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end('{"ok":true}');
});

function richiesta(method, percorso, corpo, chiave) {
  const t0 = Date.now();
  return new Promise((risolvi, rifiuta) => {
    const dati = corpo === undefined ? null : Buffer.from(JSON.stringify(corpo));
    const headers = Object.assign(
      dati ? { 'Content-Type': 'application/json', 'Content-Length': dati.length } : {},
      chiave ? { Authorization: 'Bearer ' + chiave } : {}
    );
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: percorso, headers }, (res) => {
      const parti = [];
      res.on('data', (c) => parti.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(parti);
        let json = {};
        try { json = JSON.parse(buf.toString('utf8')); } catch (_) {}
        risolvi({ status: res.statusCode, json, buf, tipo: res.headers['content-type'] || '', disp: res.headers['content-disposition'] || '', ms: Date.now() - t0 });
      });
    });
    req.on('error', rifiuta);
    if (dati) req.end(dati); else req.end();
  });
}

function attendiServer() {
  return new Promise((risolvi, rifiuta) => {
    let n = 60;
    const tenta = () => {
      richiesta('GET', '/healthz').then((r) => (r.status === 200 ? risolvi(true) : (n-- > 0 ? setTimeout(tenta, 250) : rifiuta(new Error('server non pronto'))))).catch(() => { if (n-- > 0) setTimeout(tenta, 250); else rifiuta(new Error('server non pronto')); });
    };
    tenta();
  });
}

function pdfValido(buf) {
  return buf.subarray(0, 4).toString() === '%PDF' && buf.toString('latin1').includes('%%EOF') && buf.length > 800;
}

function percentili(ms) {
  const a = [...ms].sort((x, y) => x - y);
  const p = (q) => a[Math.min(a.length - 1, Math.floor(q * a.length))];
  return { p50: p(0.5), p95: p(0.95), max: a[a.length - 1], n: a.length };
}

const figlio = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server-attend.js')], {
  cwd: path.join(__dirname, '..'),
  env: process.env,
  stdio: ['ignore', 'pipe', 'pipe']
});
figlio.stdout.on('data', () => {});
let errServer = '';
figlio.stderr.on('data', (d) => { errServer += d; });

(async () => {
  const t0 = Date.now();
  await new Promise((r) => ricevitore.listen(HOOK_PORT, r));
  ok(await attendiServer(), 'server Attend avviato su porta ' + PORT);

  console.log('\n[1] setup: azienda business, ' + AULE + ' aule da ' + PER_AULA + ' corsisti + aula di stress');
  const reg = await richiesta('POST', B + '/registrazione', { azienda: 'Umana Load', email: 'load@umana.it' });
  const CHIAVE = reg.json.apiKey;
  await richiesta('POST', B + '/admin/partner/' + reg.json.partnerId + '/piano', { piano: 'business' }, 'admin-carico-registro');

  const aule = [];
  for (let a = 0; a < AULE; a++) {
    const r = await richiesta('POST', B + '/sessioni', {
      corso: 'Aula ' + (a + 1) + ' \u2014 registro sotto carico',
      inizioAt: Date.now() - 60000,
      fineAt: Date.now() + 2 * 3600000,
      tolleranzaMin: 5,
      webhookUrl: 'http://127.0.0.1:' + HOOK_PORT + '/h',
      docente: { nome: 'Docente Aula ' + (a + 1), email: 'docente' + (a + 1) + '@umana.it' },
      corsisti: Array.from({ length: PER_AULA }, (_, k) => ({ nome: 'Corsista ' + a + '-' + k, email: 'c' + a + '-' + k + '@umana.it' }))
    }, CHIAVE);
    if (r.status === 201) aule.push(r.json);
  }
  ok(aule.length === AULE, AULE + ' aule da ' + PER_AULA + ' corsisti create');

  const stress = await richiesta('POST', B + '/sessioni', {
    corso: 'Aula stress \u2014 doppio click',
    inizioAt: Date.now() - 60000,
    fineAt: Date.now() + 2 * 3600000,
    tolleranzaMin: 5,
    docente: { nome: 'Docente Stress' },
    corsisti: Array.from({ length: 5 }, (_, k) => ({ nome: 'Stress ' + k, email: 'stress' + k + '@umana.it' }))
  }, CHIAVE);
  ok(stress.status === 201, 'aula di stress creata (5 corsisti)');

  console.log('\n[2] onde simultanee per aula: docente e corsisti insieme');
  let docOndaOk = true, entOndaOk = true, dupOndaOk = true, docSeqOk = true;
  const latFirme = [];
  const SEQ = ['entrata', 'inizio', 'pausa_entrata', 'pausa_uscita', 'uscita'];
  for (const aula of aule) {
    const tD = aula.docenteToken;
    /* Il server serializza le richieste: i vincitori di un'onda simultanea
     * devono formare un PREFISSO della sequenza del registro, mai buchi. */
    const onda1 = await Promise.all(SEQ.map((m) => richiesta('POST', B + '/docente/' + tD + '/firma', { momento: m })));
    const vincitori = onda1.filter((r) => r.status === 200).map((r) => r.json.firma.momento);
    const perdenti = onda1.filter((r) => r.status === 409);
    const ordineVincitori = [...vincitori].sort((a, b) => SEQ.indexOf(a) - SEQ.indexOf(b)).join(',');
    if (vincitori.length < 1 || vincitori[0] !== 'entrata'
      || ordineVincitori !== SEQ.slice(0, vincitori.length).join(',')
      || !perdenti.every((r) => r.json.codice === 'ordine_non_valido')) docOndaOk = false;
    for (const r of onda1) latFirme.push(r.ms);

    const onda2 = await Promise.all(aula.tokens.map((t) => richiesta('POST', B + '/corsista/' + t.token + '/firma', { momento: 'entrata' })));
    if (onda2.filter((r) => r.status === 200).length !== PER_AULA) entOndaOk = false;
    for (const r of onda2) latFirme.push(r.ms);

    const doppii = aula.tokens.map((t) => richiesta('POST', B + '/corsista/' + t.token + '/firma', { momento: 'entrata' }));
    const uscite = aula.tokens.map((t) => richiesta('POST', B + '/corsista/' + t.token + '/firma', { momento: 'uscita' }));
    const onda3 = await Promise.all([...doppii, ...uscite]);
    const dup = onda3.filter((r) => r.status === 409 && r.json.codice === 'firma_gia_presente').length;
    const usc = onda3.filter((r) => r.status === 200).length;
    if (dup !== PER_AULA || usc !== PER_AULA) dupOndaOk = false;
    for (const r of onda3) latFirme.push(r.ms);

    for (const m of SEQ) {
      const r = await richiesta('POST', B + '/docente/' + tD + '/firma', { momento: m });
      if (!(r.status === 200 || (r.status === 409 && r.json.codice === 'momento_gia_firmato'))) docSeqOk = false;
    }
    const resoDoc = await richiesta('GET', B + '/sessioni/' + aula.sessione.id + '/resoconto', undefined, CHIAVE);
    const momentiDoc = resoDoc.json.resoconto.registro.firme.filter((f) => f.ruolo === 'docente').map((f) => f.momento).join(',');
    if (momentiDoc !== SEQ.join(',')) docSeqOk = false;
  }
  ok(docOndaOk, 'docente: 5 momenti insieme \u2192 vincitori = prefisso della sequenza (entrata primo), perdenti 409');
  ok(entOndaOk, 'corsisti: ' + PER_AULA + ' entrate simultanee \u2192 ' + PER_AULA + ' x 200 per aula');
  ok(dupOndaOk, 'doppii + uscite insieme \u2192 esattamente ' + PER_AULA + ' x 409 firma_gia_presente + ' + PER_AULA + ' x 200 uscite');
  ok(docSeqOk, 'docente: resto della sequenza completato senza buchi');

  console.log('\n[3] aula di stress: doppio click e onda rovesciata');
  const apertura = await richiesta('POST', B + '/docente/' + stress.json.docenteToken + '/firma', { momento: 'entrata' });
  ok(apertura.status === 200, 'il docente apre l\u2019aula di stress');
  const t0s = stress.json.tokens[0].token;
  const doppio = await Promise.all([1, 2].map(() => richiesta('POST', B + '/corsista/' + t0s + '/firma', { momento: 'entrata' })));
  const due200 = doppio.filter((r) => r.status === 200).length;
  const due409 = doppio.filter((r) => r.status === 409 && r.json.codice === 'firma_gia_presente').length;
  ok(due200 === 1 && due409 === 1, 'doppio click stesso istante \u2192 esattamente 1 x 200 + 1 x 409');
  const rovesciata = await Promise.all(stress.json.tokens.map((t) => richiesta('POST', B + '/corsista/' + t.token + '/firma', { momento: 'uscita' })));
  ok(rovesciata.filter((r) => r.status === 409 && r.json.codice === 'entrata_mancante').length === 4
    && rovesciata.filter((r) => r.status === 200).length === 1, 'uscite senza entrata (tranne chi l\u2019aveva) \u2192 4 x 409 entrata_mancante + 1 x 200');
  for (const m of SEQ) {
    const r = await richiesta('POST', B + '/docente/' + stress.json.docenteToken + '/firma', { momento: m });
    if (!(r.status === 200 || (r.status === 409 && r.json.codice === 'momento_gia_firmato'))) docSeqOk = false;
  }

  console.log('\n[4] conteggi esatti, catena, chiusura, PDF');
  const latPdf = [];
  let conteggiOk = true, catenaOk = true, pdfOk = true;
  const tutte = [...aule.map((a) => ({ aula: a, corsistiAttesi: PER_AULA })), { aula: stress.json, corsistiAttesi: 5 }];
  for (const { aula } of tutte) {
    const reso = await richiesta('GET', B + '/sessioni/' + aula.sessione.id + '/resoconto', undefined, CHIAVE);
    const fir = reso.json.resoconto.registro.firme;
    const doc = fir.filter((f) => f.ruolo === 'docente').length;
    const cor = fir.filter((f) => f.ruolo === 'corsista').length;
    if (doc !== 5) conteggiOk = false;
    const momentiDoc = fir.filter((f) => f.ruolo === 'docente').map((f) => f.momento).join(',');
    if (momentiDoc !== 'entrata,inizio,pausa_entrata,pausa_uscita,uscita') conteggiOk = false;
    const ver = await richiesta('GET', B + '/sessioni/' + aula.sessione.id + '/verifica', undefined, CHIAVE);
    if (!(ver.json.verifica && ver.json.verifica.integra)) catenaOk = false;
    const chiusa = await richiesta('POST', B + '/sessioni/' + aula.sessione.id + '/chiudi', {}, CHIAVE);
    if (!(chiusa.status === 200 && chiusa.json.catenaIntegra === true)) catenaOk = false;
    const pdf = await richiesta('GET', B + '/sessioni/' + aula.sessione.id + '/registro', undefined, CHIAVE);
    latPdf.push(pdf.ms);
    if (!(pdf.status === 200 && pdfValido(pdf.buf) && pdf.disp.includes('registro-' + aula.sessione.id + '.pdf'))) pdfOk = false;
  }
  ok(conteggiOk, 'resoconti: 5 firme docente in sequenza esatta per ogni aula');
  ok(catenaOk, 'catena integra prima e dopo la chiusura per ogni aula (firme in catena)');
  ok(pdfOk, '7 PDF registro validi con nome file corretto');
  const stressReso = await richiesta('GET', B + '/sessioni/' + stress.json.sessione.id + '/resoconto', undefined, CHIAVE);
  const corStress = stressReso.json.resoconto.registro.firme.filter((f) => f.ruolo === 'corsista').length;
  ok(corStress === 2, 'aula stress: esattamente 2 firme corsista (doppio click scartato, 1 uscita)');

  const h = await richiesta('GET', '/healthz');
  ok(h.status === 200, 'server ancora sano dopo ' + tutte.length * (10 + 2 * PER_AULA) + ' firme');

  const pDoc = percentili(latFirme);
  const pPdf = percentili(latPdf);
  console.log('  firme: ' + pDoc.n + ' richieste \u2014 p50 ' + pDoc.p50 + ' ms, p95 ' + pDoc.p95 + ' ms, max ' + pDoc.max + ' ms');
  console.log('  PDF registro: ' + pPdf.n + ' generazioni \u2014 p50 ' + pPdf.p50 + ' ms, max ' + pPdf.max + ' ms');
  ok(pDoc.max < 5000, 'nessuna firma bloccata (max ' + pDoc.max + ' ms)');
  console.log('  durata totale: ' + Math.round((Date.now() - t0) / 100) / 10 + ' s' + (errServer ? ' \u2014 stderr server: ' + errServer.slice(0, 200) : ''));

  figlio.kill();
  ricevitore.close();
  console.log('\nRisultato: ' + passed + ' ok, ' + failures + ' falliti');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('Carico registro errore: ' + (e && e.stack || e));
  if (errServer) console.error('Server stderr: ' + errServer.slice(-800));
  try { figlio.kill(); } catch (_) {}
  process.exit(1);
});
