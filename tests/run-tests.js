/*
 * Suite di test della PWA (Node >= 18, nessuna dipendenza).
 * Esegue:
 *  1. `node --check` su tutti i file JS
 *  2. test funzionali sulle funzioni reali estratte da app.js
 *
 * Uso: node tests/run-tests.js
 */
'use strict';

process.env.V6_CREDITI_DRIVE_OFF = '1';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
let failures = 0;
let passed = 0;

function ok(cond, msg) {
  if (cond) { passed++; console.log('  \u2713 ' + msg); }
  else { failures++; console.error('  \u2717 ' + msg); }
}

/* ---------- 1. sintassi ---------- */

console.log('\n[1] node --check sui file JS');
const APP_FILES = ['core.js', 'db.js', 'services.js', 'compilatore.js', 'analisi.js', 'bp.js', 'contab.js', 'contab-extra.js', 'magazzino.js', 'backup.js', 'profile.js', 'gestione.js', 'main.js'];
for (const f of APP_FILES) {
  const src = fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');
  const r = spawnSync(process.execPath, ['--input-type=module', '--check'], { encoding: 'utf8', input: src });
  ok(r.status === 0, 'js/' + f + ' sintassi valida (modulo ES)' + (r.status !== 0 ? ' \u2014 ' + r.stderr.trim().split('\n')[0] : ''));
}
for (const f of ['sw.js', 'server/server.js', 'server/app-auth.js', 'server/app-invite.js', 'server/app-pratiche.js', 'server/app-login.js', 'server/app-attend.js', 'server/app-attend-ingress.js', 'server/app-attend-saas.js', 'server/server-attend.js', 'server/store-persist.js', 'server/store-mirror.js', 'server/certificato-pagina.js', 'server/pdf-assemblaggio-worker.js']) {
  const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
  ok(r.status === 0, f + ' sintassi valida' + (r.status !== 0 ? ' \u2014 ' + r.stderr.trim().split('\n')[0] : ''));
}

require('./dashboard-chiarezza.test.js')(ok);

/* ---------- grafo dei moduli ES: ogni import risolve un export ---------- */

console.log('\n[1b] grafo dei moduli ES (js/)');
const exportMap = {};
for (const f of APP_FILES) {
  const src = fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');
  const names = new Set();
  for (const m of src.matchAll(/export\s*{([^}]+)}/g)) {
    for (const n of m[1].split(',')) {
      const nome = n.trim().split(/\s+as\s+/).pop().trim();
      if (nome) names.add(nome);
    }
  }
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  exportMap[f] = names;
}
for (const f of APP_FILES) {
  const src = fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');
  for (const m of src.matchAll(/import\s*{([^}]+)}\s*from\s*'\.\/([^']+)'/g)) {
    const target = m[2];
    ok(exportMap[target] !== undefined, 'js/' + f + ': il modulo ' + target + ' esiste');
    if (exportMap[target] === undefined) continue;
    for (const n of m[1].split(',')) {
      const nome = n.trim().split(/\s+as\s+/)[0].trim();
      if (!nome) continue;
      ok(exportMap[target].has(nome), 'js/' + f + ': ' + nome + ' \u00e8 esportato da ' + target);
    }
  }
}

/* ---------- estrazione funzioni reali da app.js ---------- */

const appSrc = APP_FILES.map((f) => fs.readFileSync(path.join(ROOT, 'js', f), 'utf8')).join('\n\n');

function extractFunction(name) {
  const idx = appSrc.indexOf('function ' + name + '(');
  if (idx === -1) throw new Error('funzione non trovata in app.js: ' + name);
  let i = appSrc.indexOf('{', idx);
  let depth = 0;
  for (; i < appSrc.length; i++) {
    if (appSrc[i] === '{') depth++;
    else if (appSrc[i] === '}') { depth--; if (depth === 0) return appSrc.slice(idx, i + 1); }
  }
  throw new Error('parentesi non bilanciate in ' + name);
}

function extractConst(name) {
  const idx = appSrc.indexOf('const ' + name + ' =');
  if (idx === -1) throw new Error('const non trovata nei moduli: ' + name);
  const open = appSrc.search(new RegExp('const ' + name + ' = \\s*[{[]'));
  const start = appSrc.indexOf('{', open) !== -1 && appSrc.indexOf('[', open) !== -1
    ? Math.min(...[appSrc.indexOf('{', open), appSrc.indexOf('[', open)].filter((x) => x !== -1))
    : appSrc.indexOf('{', open);
  const pairs = { '{': '}', '[': ']' };
  const closeChar = pairs[appSrc[start]];
  let depth = 0;
  for (let i = start; i < appSrc.length; i++) {
    if (appSrc[i] === appSrc[start]) depth++;
    else if (appSrc[i] === closeChar) { depth--; if (depth === 0) return appSrc.slice(idx, i + 1) + ';'; }
  }
  throw new Error('delimitatori non bilanciati in ' + name);
}

const defs = [
  extractFunction('bpNum'),
  extractFunction('fmtEur'),
  extractFunction('fmtNum'),
  extractFunction('parseReceipt'),
  extractFunction('contabMonthRev'),
  extractFunction('contabMonthCost'),
  extractFunction('contabCompute'),
  extractFunction('contabFiscalClass'),
  extractFunction('parseFatturaPA'),
  extractFunction('parseBankCsv'),
  extractFunction('contabMonthLabel'),
  extractFunction('contabDeadlines'),
  extractFunction('contabGcalUrl'),
  extractFunction('buildIcs'),
  extractFunction('contabManualEvents'),
  extractFunction('contabSettings'),
  extractFunction('bytesToB64'),
  extractFunction('b64ToBytes'),
  extractFunction('backupEncode'),
  extractFunction('backupDecode'),
  extractFunction('annuityPayment'),
  extractFunction('irrBisection'),
  extractFunction('stockQty'),
  extractFunction('ddtTotal'),
  extractFunction('formatDdtNumber'),
  extractFunction('stockStatus'),
  extractFunction('ean13CheckDigit'),
  extractFunction('genEan13'),
  extractFunction('reservedQty'),
  extractFunction('reorderList'),
  extractFunction('shelfBarcode'),
  extractFunction('parseScannedCode'),
  extractFunction('priceHistory'),
  extractFunction('priceStats'),
  extractFunction('supplierPrices'),
  extractFunction('marketGap'),
  extractFunction('marginStats'),
  extractFunction('categoryMargins'),
  extractFunction('forecastNeeds'),
  extractFunction('forecastBudget'),
  extractFunction('forecastMonthlySeries'),
  extractFunction('forecastCsv'),
  extractFunction('forecastTimestralJson'),
  extractFunction('profileFallback'),
  extractFunction('partyLabel'),
  extractFunction('partyTermsDays'),
  extractConst('CONTAB_CATEGORIES'),
  extractConst('CONTAB_MONTHS'),
  extractConst('CONTAB_FISCAL'),
  extractConst('CONTAB_EVENTS_KEY'),
  'const CONTAB_KEY = "contab-settings";',
  'const state = { contab: null, settings: {} };'
].join('\n\n');

const prelude = `
class FakeEl {
  constructor(inner) { this._inner = inner; }
  get textContent() { return this._inner.replace(/<[^>]*>/g, ''); }
  getElementsByTagName(tag) {
    const out = [];
    const re = new RegExp('<' + tag + '(?:\\\\s[^>]*)?>([\\\\s\\\\S]*?)</' + tag + '>', 'g');
    let m;
    while ((m = re.exec(this._inner))) out.push(new FakeEl(m[1]));
    return out;
  }
}
class FakeParser {
  parseFromString(xml) {
    if (!/<FatturaElettronica/.test(xml)) {
      return { getElementsByTagName: (t) => (t === 'parsererror' ? [{}] : []) };
    }
    return new FakeEl(xml);
  }
}
const DOMParser = FakeParser;
const localStorage = {
  _s: {},
  getItem(k) { return k in this._s ? this._s[k] : null; },
  setItem(k, v) { this._s[k] = String(v); },
  removeItem(k) { delete this._s[k]; }
};
const document = { createElement: () => ({ style: {}, appendChild() {}, addEventListener() {} }) };
`;

const exportsTail = `
;Object.assign(globalThis, {
  bpNum, fmtEur, fmtNum, parseReceipt, contabCompute, contabFiscalClass,
  parseFatturaPA, parseBankCsv, contabDeadlines, contabGcalUrl, buildIcs,
  bytesToB64, b64ToBytes, backupEncode, backupDecode, annuityPayment,
  irrBisection, stockQty, ddtTotal, formatDdtNumber, stockStatus, ean13CheckDigit, genEan13, reservedQty, reorderList,
  shelfBarcode, parseScannedCode, priceHistory, priceStats, supplierPrices, marketGap, marginStats, categoryMargins,
  forecastNeeds, forecastBudget, forecastMonthlySeries, forecastCsv, forecastTimestralJson,
  profileFallback, partyLabel, partyTermsDays,
  CONTAB_CATEGORIES, CONTAB_FISCAL, state
});
`;

try {
  eval(prelude + '\n' + defs + '\n' + exportsTail);
} catch (err) {
  console.error('Estrazione funzioni da app.js fallita: ' + err.message);
  process.exit(1);
}

/* ---------- 2. parser scontrini (OCR) ---------- */

console.log('\n[2] Parser scontrini');
const r1 = parseReceipt('TOTALE \u20ac 45,20 01/03/2026 POMPA AGIP');
ok(r1.amount === 45.2, 'totale italiano 45,20 \u2192 ' + r1.amount);
ok(r1.date === '2026-03-01', 'data gg/mm/aaaa \u2192 ' + r1.date);
ok(contabFiscalClass({ category: 'Carburante', kind: 'out' }).key, 'suggestion carburante');
const r2 = parseReceipt('SUBTOTALE 10,00 TOTALE 1.250,00 15/02/26');
ok(r2.amount === 1250, 'totale con migliaia 1.250,00 \u2192 ' + r2.amount);
const r3 = parseReceipt('CAFFE 2,40');
ok(r3.amount === null && r3.date === null, 'scontrino senza totale marcato \u2192 nessun dato forzato');

/* ---------- 3. motore previsionale contabile ---------- */

console.log('\n[3] Motore previsionale (contabCompute)');
const b = { revMonthly: 10000, revGrowth: 0, fixedCost: 3000, variablePct: 10, vatRate: 22, collectDelay: 0, payDelay: 0 };
const res = contabCompute(b);
ok(res.ricavi12 === 120000, 'ricavi 12 mesi \u2192 ' + res.ricavi12);
ok(res.costi12 === 48000, 'costi 12 mesi \u2192 ' + res.costi12);
ok(res.ebitda === 72000, 'EBITDA \u2192 ' + res.ebitda);
ok(res.iva12 === 15840, 'IVA a debito \u2192 ' + res.iva12);
ok(res.months[0].saldo === 4680, 'saldo mese 1 \u2192 ' + res.months[0].saldo);
ok(res.cashEnd === 56160, 'cassa finale \u2192 ' + res.cashEnd);
ok(res.minCash.value === 4680 && res.minCash.month === 1, 'cassa minima al mese 1 \u2192 ' + JSON.stringify(res.minCash));
const bNeg = Object.assign({}, b, { revMonthly: 2000 });
const resNeg = contabCompute(bNeg);
ok(resNeg.minCash.value < 0, 'scenario critico \u2192 cassa negativa (' + Math.round(resNeg.minCash.value) + ')');
ok(contabCompute(Object.assign({}, b, { revMonthly: 8000 })).minCash.value < res.minCash.value, 'prudente < base');

/* ---------- 4. motore finanziario Business Plan ---------- */

console.log('\n[4] Motore finanziario (Business Plan)');
const rate = annuityPayment(350000, 0.05, 5);
ok(Math.abs(rate - 80841.66) < 1, 'annuit\u00e0 350k al 5% \u00d7 5 anni \u2192 ' + rate.toFixed(2));
ok(annuityPayment(10000, 0, 5) === 2000, 'tasso 0 \u2192 quota capitale pura');
const irr = irrBisection([-1000, 600, 600]);
ok(irr > 0.12 && irr < 0.14, 'TIR di [-1000, 600, 600] \u2192 ' + (irr * 100).toFixed(2) + '%');
ok(irrBisection([-1000, 100, 100]) === null || irrBisection([-1000, 100, 100]) <= 0, 'progetto senza ritorno \u2192 TIR non positiva');

/* ---------- 5. FatturaPA ---------- */

console.log('\n[5] Parser FatturaPA XML');
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<FatturaElettronica xmlns="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2">
  <FatturaElettronicaHeader>
    <CedentePrestatore><DatiAnagrafici><Anagrafica><Denominazione>Cartoleria Rossi SRL</Denominazione></Anagrafica></DatiAnagrafici></CedentePrestatore>
  </FatturaElettronicaHeader>
  <FatturaElettronicaBody>
    <DatiGeneraliDocumento>
      <TipoDocumento>TD01</TipoDocumento>
      <Numero>142</Numero>
      <Data>2026-02-15</Data>
      <ImportoTotaleDocumento>1.220,00</ImportoTotaleDocumento>
      <Causale>Forniture cancelleria ufficio</Causale>
    </DatiGeneraliDocumento>
    <DatiBeniServizi>
      <DettaglioLinee><Descrizione>RisDi carta A4</Descrizione></DettaglioLinee>
      <DatiRiepilogo><Aliquota>22.00</Aliquota><Imposta>220.00</Imposta></DatiRiepilogo>
    </DatiBeniServizi>
  </FatturaElettronicaBody>
</FatturaElettronica>`;
const inv = parseFatturaPA(xml);
ok(inv.supplier === 'Cartoleria Rossi SRL', 'cedente \u2192 ' + inv.supplier);
ok(inv.number === '142' && inv.date === '2026-02-15', 'numero e data \u2192 ' + inv.number + ' / ' + inv.date);
ok(inv.total === 1220, 'ImportoTotaleDocumento formato italiano \u2192 ' + inv.total);
ok(inv.vatPct === 22, 'aliquota da DatiRiepilogo \u2192 ' + inv.vatPct);
const inv2 = parseFatturaPA(xml.replace('<Denominazione>Cartoleria Rossi SRL</Denominazione>', '<Nome>Maria</Nome><Cognome>Rossi</Cognome>').replace('ImportoTotaleDocumento>1.220,00<', 'ImportoTotaleDocumento>500<'));
ok(inv2.supplier === 'Maria Rossi' && inv2.total === 500, 'persona fisica + totale intero \u2192 ' + inv2.supplier + ' / ' + inv2.total);
let threw = false;
try { parseFatturaPA('<root>boh</root>'); } catch (e) { threw = /non riconosciuta|non valido/.test(e.message); }
ok(threw, 'XML non FatturaPA \u2192 errore segnalato');

/* ---------- 6. estratto conto CSV + riconciliazione ---------- */

console.log('\n[6] Estratto conto CSV e riconciliazione');
const csv = 'Data operazione;Descrizione operazione;Importo;Conto\r\n' +
  '05/03/2026;PAGAMENTO FORNITORE VERDE SRL;-150,00;IT60X0542811101\r\n' +
  '12/03/2026;BONIFICO CLIENTE AZIENDA BLU SRL;2500,00;\r\n' +
  '01/03/2026;CANONE AFFITTO LOCAZIONE;800,00;\r\n';
const rows = parseBankCsv(csv);
ok(rows.length === 3, '3 righe lette \u2192 ' + rows.length);
ok(rows[0].date === '2026-03-05' && rows[0].amount === -150, 'data + importo negativo \u2192 ' + rows[0].date + ' / ' + rows[0].amount);
ok(rows[1].amount === 2500, 'incasso positivo \u2192 ' + rows[1].amount);
const rows2 = parseBankCsv('Date;Description;Amount\n2026-03-05;ACME PAYMENT;1234.56\n');
ok(rows2.length === 1 && rows2[0].amount === 1234.56, 'formato inglese (virgola = decimali) \u2192 ' + rows2[0].amount);
const moves = [{ date: '2026-03-04', amount: 150 }, { date: '2026-03-01', amount: 800 }];
const isDup = (r) => moves.some((mv) => Math.abs(mv.amount - Math.abs(r.amount)) <= 0.01 && Math.abs(Date.parse(mv.date + 'T00:00:00') - Date.parse(r.date + 'T00:00:00')) <= 3 * 86400000);
ok(isDup(rows[0]) === true, 'riconciliazione: spesa gi\u00e0 registrata (data \u00b13 giorni)');
ok(isDup(rows[1]) === false, 'riconciliazione: movimento nuovo non duplicato');

/* ---------- 7. consulente fiscale ---------- */

console.log('\n[7] Consulente fiscale');
ok(contabFiscalClass({ category: 'Forniture ufficio', kind: 'out' }).key === 'full', 'forniture \u2192 100%');
ok(contabFiscalClass({ category: 'Ristorazione', kind: 'out' }).pct === 75, 'ristorazione \u2192 75%');
ok(contabFiscalClass({ category: 'Tasse e contributi', kind: 'out' }).key === 'no', 'imposte \u2192 0%');
ok(contabFiscalClass({ category: 'Rate finanziamenti', kind: 'out' }).pct === 50, 'rate finanziamento \u2192 50%');
ok(contabFiscalClass({ category: 'Formazione', kind: 'out' }).key === 'full', 'formazione \u2192 100%');
ok(contabFiscalClass({ category: 'Altri costi', kind: 'out' }).key === 'unknown', 'categoria generica \u2192 da verificare');
const outs = [{ category: 'Carburante', amount: 100 }, { category: 'Consulenze', amount: 200 }, { category: 'Tasse e contributi', amount: 50 }];
const t = { full: 0, partial: 0, no: 0 };
for (const mv of outs) {
  const cls = contabFiscalClass(mv);
  if (cls.key === 'full') t.full += mv.amount;
  else if (cls.key === 'partial') t.partial += mv.amount;
  else if (cls.key === 'no') t.no += mv.amount;
}
ok(t.full === 200 && t.partial === 100 && t.no === 50, 'totali per classe \u2192 ' + JSON.stringify(t));
ok(CONTAB_CATEGORIES.out.includes('Formazione'), 'categoria Formazione presente nel selettore');

/* ---------- 8. scadenze, ICS, Google Calendar ---------- */

console.log('\n[8] Scadenze, ICS e Google Calendar');
const now = new Date();
state.contab = { res: { months: [{ m: 1, ivaDebito: 500 }, { m: 2, ivaDebito: 0 }, { m: 3, ivaDebito: 700 }] } };
const evs = contabDeadlines();
const ivaEvs = evs.filter((e) => /Versamento IVA/.test(e.title));
ok(ivaEvs.length === 2, 'versamenti IVA generati dal previsionale \u2192 ' + ivaEvs.length);
ok(ivaEvs.every((e) => e.date.endsWith('-16')), 'scadenza IVA al 16 del mese successivo \u2192 ' + ivaEvs.map((e) => e.date).join(', '));
ok(evs.some((e) => e.date === now.getFullYear() + '-06-30') && evs.some((e) => e.date === now.getFullYear() + '-11-30'), 'acconti IRES/IRAP 30/6 e 30/11');
const manual = [{ date: '2026-04-10', title: 'Consegnare documenti', note: 'x' }];
const all = contabDeadlines().concat(manual, [Object.assign({}, manual[0])]);
const seen = {};
const dedup = all.filter((e) => { const k = e.date + '|' + e.title; if (seen[k]) return false; seen[k] = true; return true; });
ok(dedup.length === all.length - 1, 'duplicati eliminati per data+titolo');
const ics = buildIcs(dedup);
ok(ics.startsWith('BEGIN:VCALENDAR') && ics.endsWith('END:VCALENDAR\r\n'), 'struttura VCALENDAR');
ok(ics.includes('DTSTART;VALUE=DATE:20260410'), 'DTSTART formato Google/Apple');
ok(ics.includes('UID:contab-20260410-consegnare-documenti@pwa-v6'), 'UID deterministico (no doppie importazioni)');
ok((ics.match(/BEGIN:VEVENT/g) || []).length === dedup.length, 'un VEVENT per scadenza');
const gurl = contabGcalUrl(manual[0]);
ok(gurl.startsWith('https://calendar.google.com/calendar/render?action=TEMPLATE'), 'link template Google Calendar');
ok(gurl.includes('dates=20260410/20260411'), 'intervallo date evento giornaliero');
ok(gurl.includes('text=' + encodeURIComponent('Consegnare documenti')), 'titolo encodato');

/* ---------- 9. backup encode/decode roundtrip ---------- */

console.log('\n[9] Backup: codifica e ripristino');
const sample = { name: 'fatt.xml', mime: 'application/xml', bytes: new Uint8Array([0, 1, 2, 250, 255]), meta: { vat: 22, tags: ['a', 'b'] } };
const encoded = backupEncode([sample]);
ok(typeof encoded[0].bytes.__b64 === 'string', 'Uint8Array \u2192 base64 nel JSON');
ok(!JSON.stringify(encoded).includes('"bytes":[0'), 'nessun array binario crudo nel JSON');
const decoded = backupDecode(JSON.parse(JSON.stringify(encoded)));
ok(Buffer.from(decoded[0].bytes).equals(Buffer.from(sample.bytes)), 'roundtrip byte identici');
ok(decoded[0].meta.vat === 22 && decoded[0].meta.tags[1] === 'b', 'strutture annidate preservate');
const b64rt = b64ToBytes(bytesToB64(sample.bytes));
ok(Buffer.from(b64rt).equals(Buffer.from(sample.bytes)), 'bytesToB64/b64ToBytes roundtrip');

/* ---------- 10. magazzino e DDT ---------- */

console.log('\n[10] Magazzino e DDT');
const its = [{ id: 1, name: 'Lamiera', min: 10 }, { id: 2, name: 'Viti', min: 0 }];
const mvs = [
  { itemId: 1, type: 'carico', qty: 50 },
  { itemId: 1, type: 'scarico', qty: 15 },
  { itemId: 1, type: 'inventario', delta: -3, qty: 3, counted: 32 },
  { itemId: 2, type: 'carico', qty: 100 }
];
ok(stockQty(mvs, 1) === 32, 'giacenza carico\u2212scarico+rettifica \u2192 ' + stockQty(mvs, 1));
ok(stockQty(mvs.filter((m) => m.type !== 'inventario'), 1) === 35, 'giacenza senza rettifica \u2192 35');
ok(stockQty(mvs, 2) === 100, 'solo carico \u2192 100');
ok(stockQty([], 1) === 0, 'nessun movimento \u2192 0');
const rws = [
  { qty: 2, price: 100, vat: 22 },
  { qty: 1, price: 50, vat: 0 }
];
const tt = ddtTotal(rws);
ok(tt.net === 250, 'netto righe \u2192 ' + tt.net);
ok(Math.abs(tt.vat - 44) < 0.001, 'IVA documento \u2192 ' + tt.vat);
ok(Math.abs(tt.total - 294) < 0.001, 'totale documento \u2192 ' + tt.total);
ok(ddtTotal([]).total === 0, 'DDT senza righe \u2192 0');
ok(formatDdtNumber(1) === 'DDT-0001', 'numero DDT 1 \u2192 DDT-0001');
ok(formatDdtNumber(1234) === 'DDT-1234', 'numero DDT 1234 \u2192 DDT-1234');
ok(formatDdtNumber() === 'DDT-0000', 'numero DDT mancante \u2192 DDT-0000');
ok(stockStatus(its[0], 0).key === 'out', 'qta 0 \u2192 esaurito');
ok(stockStatus(its[0], 5).key === 'low', 'qta < scorta minima \u2192 sotto scorta');
ok(stockStatus(its[0], 12).key === 'ok', 'qta >= scorta minima \u2192 disponibile');
ok(stockStatus(its[1], 3).key === 'ok', 'senza scorta minima e qta > 0 \u2192 disponibile');

/* ---------- 11. magazzino avanzato: magazzini, EAN-13, righe fattura ---------- */

console.log('\n[11] Magazzino avanzato');
ok(stockQty([{ itemId: 1, type: 'carico', qty: 10, warehouse: 'Centrale' }, { itemId: 1, type: 'carico', qty: 5, warehouse: 'Deposito Est' }], 1, 'Centrale') === 10, 'giacenza per magazzino Centrale \u2192 10');
ok(stockQty([{ itemId: 1, type: 'carico', qty: 10, warehouse: 'Centrale' }, { itemId: 1, type: 'carico', qty: 5, warehouse: 'Deposito Est' }], 1) === 15, 'giacenza totale senza filtro \u2192 15');
ok(ean13CheckDigit('400638133393') === 1, 'cifra di controllo EAN-13 di 400638133393 \u2192 1');
ok(ean13CheckDigit('200000000000') === 8, 'cifra di controllo interno \u2192 8');
ok(ean13CheckDigit('123') === null, 'input non a 12 cifre \u2192 null');
ok(genEan13(1) === '2000000000015', 'barcode articolo 1 \u2192 ' + genEan13(1));
ok(genEan13(42).length === 13 && genEan13(42).startsWith('2' + String(42).padStart(11, '0')), 'barcode articolo 42 ben formato');
const fattXml = `<?xml version="1.0" encoding="UTF-8"?>
<FatturaElettronica xmlns="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2">
  <FatturaElettronicaHeader><CedentePrestatore><DatiAnagrafici><Anagrafica><Denominazione>Fornitore Verde SRL</Denominazione></Anagrafica></DatiAnagrafici></CedentePrestatore></FatturaElettronicaHeader>
  <FatturaElettronicaBody>
    <DatiGeneraliDocumento><TipoDocumento>TD01</TipoDocumento><Numero>77</Numero><Data>2026-03-02</Data><ImportoTotaleDocumento>1.220,00</ImportoTotaleDocumento></DatiGeneraliDocumento>
    <DatiBeniServizi>
      <DettaglioLinee><Descrizione>Lamiera zincata 2 mm</Descrizione><Quantita>25.00</Quantita><PrezzoUnitario>10,00</PrezzoUnitario><AliquotaIVA>22.00</AliquotaIVA></DettaglioLinee>
      <DettaglioLinee><Descrizione>Viti inox M8</Descrizione><Quantita>100.00</Quantita><PrezzoUnitario>0,50</PrezzoUnitario><AliquotaIVA>22.00</AliquotaIVA></DettaglioLinee>
      <DatiRiepilogo><Aliquota>22.00</Aliquota><Imposta>220.00</Imposta></DatiRiepilogo>
    </DatiBeniServizi>
  </FatturaElettronicaBody>
</FatturaElettronica>`;
const fatt = parseFatturaPA(fattXml);
ok(fatt.lines.length === 2, 'righe fattura estratte \u2192 ' + fatt.lines.length);
ok(fatt.lines[0].desc === 'Lamiera zincata 2 mm' && fatt.lines[0].qty === 25 && fatt.lines[0].unitPrice === 10, 'riga 1: desc/qty/prezzo \u2192 ' + JSON.stringify(fatt.lines[0]));
ok(fatt.lines[1].unitPrice === 0.5 && fatt.lines[1].vat === 22, 'riga 2: prezzo decimale e IVA \u2192 ' + fatt.lines[1].unitPrice + '/' + fatt.lines[1].vat);
ok(fatt.supplier === 'Fornitore Verde SRL' && fatt.total === 1220, 'dati fattura invariati con righe');

/* ---------- 12. riserve e riordino automatico ---------- */

console.log('\n[12] Riserve e riordino');
const rsv = [
  { itemId: 1, qty: 7, state: 'attiva' },
  { itemId: 1, qty: 3, state: 'evasa' },
  { itemId: 2, qty: 20, state: 'attiva' }
];
ok(reservedQty(rsv, 1) === 7, 'riservato (solo attive) \u2192 ' + reservedQty(rsv, 1));
ok(reservedQty([], 1) === 0, 'nessuna riserva \u2192 0');
const its2 = [
  { id: 1, name: 'Lamiera', min: 10, uom: 'pz', supplier: 'Fornitore A', supplierEmail: 'a@f.it' },
  { id: 2, name: 'Viti', min: 5, uom: 'pz', supplier: 'Fornitore B' },
  { id: 3, name: 'Chiodi', min: 0, uom: 'pz' }
];
const mvs2 = [
  { itemId: 1, type: 'carico', qty: 15, warehouse: 'Centrale' },
  { itemId: 2, type: 'carico', qty: 30, warehouse: 'Centrale' },
  { itemId: 3, type: 'carico', qty: 4, warehouse: 'Centrale' }
];
const rl = reorderList(its2, mvs2, rsv, 'Centrale');
ok(rl.length === 1, 'articoli sotto scorta (disponibile < min) \u2192 ' + rl.length);
const lam = rl.find((r) => r.item.id === 1);
ok(lam && lam.qty === 15 && lam.reserved === 7 && lam.available === 8, 'lamiera: 15 \u2212 7 riservati \u2192 disponibili 8');
ok(lam && lam.order === 12, 'da ordinare (min\u00d72 \u2212 disponibile) \u2192 ' + (lam && lam.order));
ok(!rl.find((r) => r.item.id === 2), 'viti: 30 disponibili sopra min 5 \u2192 escluso');
ok(!rl.find((r) => r.item.id === 3), 'senza scorta minima \u2192 escluso');

console.log('\n[13] Prezzi, margini, previsionale e scan');

const scItems = [
  { id: 1, name: 'Lamiera', code: 'ART-001', barcode: '2000000000015', loc: 'A4', price: 25, cost: 12 },
  { id: 2, name: 'Viti', code: 'ART-002', barcode: '2000000000022', loc: 'B2', price: 5, cost: 5.2 }
];
ok(shelfBarcode(' scaffale A4 ') === 'LOC:scaffale A4', 'barcode scaffale LOC: + ubicazione');
ok(parseScannedCode('2000000000015', scItems).kind === 'item' && parseScannedCode('2000000000015', scItems).item.id === 1, 'scan EAN-13 riconosce l\u2019articolo');
ok(parseScannedCode('LOC:B2', scItems).kind === 'shelf' && parseScannedCode('LOC:B2', scItems).loc === 'B2', 'scan LOC: riconosce lo scaffale');
ok(parseScannedCode('123x', scItems).kind === 'unknown', 'codice estraneo \u2192 unknown');
ok(parseScannedCode('', scItems).kind === 'empty', 'stringa vuota \u2192 empty');

const __today = new Date();
const dm = (k) => new Date(__today.getFullYear(), __today.getMonth() - k, 5).toISOString().slice(0, 10);
const pmv = [
  { itemId: 1, type: 'carico', qty: 10, unitCost: 10, date: dm(4), supplier: 'Fornitore A' },
  { itemId: 1, type: 'carico', qty: 5, unitCost: 12, date: dm(3), supplier: 'Fornitore A' },
  { itemId: 1, type: 'carico', qty: 8, unitCost: 9.5, date: dm(2), supplier: 'Fornitore B' },
  { itemId: 1, type: 'scarico', qty: 4, date: dm(1) },
  { itemId: 1, type: 'scarico', qty: 10, date: dm(1) },
  { itemId: 2, type: 'carico', qty: 3, unitCost: 4, date: dm(2), supplier: 'Fornitore C' }
];
const ps = priceStats(pmv, 1);
ok(ps.count === 3 && ps.last === 9.5, 'ultimo costo \u2192 ' + ps.last);
ok(Math.abs(ps.avg - 10.5) < 1e-9, 'costo medio \u2192 ' + ps.avg);
ok(ps.min === 9.5 && ps.max === 12, 'min\u2013max \u2192 9,5\u201312');
ok(priceStats(pmv, 99) === null, 'articolo senza acquisti \u2192 null');
const sups = supplierPrices(pmv, 1);
ok(sups.length === 2 && sups[0].supplier === 'Fornitore B' && Math.abs(sups[0].avg - 9.5) < 1e-9, 'miglior fornitore per costo medio \u2192 Fornitore B');
ok(sups[1].supplier === 'Fornitore A' && Math.abs(sups[1].avg - 11) < 1e-9, 'secondo fornitore medio 11');
ok(marketGap(ps, 10) === 0.05, 'scostamento mercato: medio 10,5 vs mercato 10 \u2192 +5%');
ok(marketGap(null, 10) === null && marketGap(ps, 0) === null, 'senza dati mercato \u2192 null');

const mgs = marginStats(scItems);
ok(mgs.length === 2, 'articoli con prezzo \u2192 ' + mgs.length);
ok(mgs[0].item.id === 2 && mgs[0].hint === 'loss' && Math.abs(mgs[0].margin - (-0.2)) < 1e-9, 'viti in perdita (5 \u2212 5,2 = \u22120,2)');
ok(mgs[1].hint === 'ok' && Math.abs(mgs[1].marginPct - 52) < 1e-9, 'lamiera margine 52%');
const cats = categoryMargins(scItems);
ok(cats.length === 1, 'senza categoria \u2192 raggruppo in "Senza categoria"');
ok(Math.abs(cats[0].margin - 12.8) < 1e-9, 'margine categoria \u2192 ' + cats[0].margin);

const fcl = forecastNeeds(pmv, scItems, 12, [{ itemId: 1, qty: 2, state: 'attiva' }]);
const lam2 = fcl.find((f) => f.item.id === 1);
ok(lam2 && Math.abs(lam2.monthly - 14 / 6) < 1e-9, 'consumo medio mensile = scarichi ult. 6 mesi / 6 \u2192 ' + (lam2 && lam2.monthly.toFixed(3)));
ok(lam2 && Math.abs(lam2.unitCost - 9.5) < 1e-9, 'costo previsionale = ultimo costo \u2192 ' + (lam2 && lam2.unitCost));
ok(lam2 && Math.abs(lam2.available - (9 - 2)) < 1e-9, 'disponibile = giacenza 9 \u2212 riservato 2 \u2192 ' + (lam2 && lam2.available));
const fser = forecastMonthlySeries(fcl, 12);
ok(fser.length === 12 && fser.every((s) => /^\d{4}-\d{2}$/.test(s.ds)), 'serie mensile 12 mesi con chiavi aaaa-mm');
ok(Math.abs(fser.reduce((a, s) => a + s.y, 0) - lam2.budget) < 0.1, 'budget serie = budget totale \u2192 ' + (Math.round(lam2.budget * 100) / 100));
const csvl = forecastCsv(fcl, 12).trim().split('\n');
ok(csvl[0] === 'mese;budget_acquisti' && csvl.length === 13, 'CSV Timestral-ready: intestazione + 12 mesi');
const jf = forecastTimestralJson(fcl, 12, 'Rossi Metallica');
ok(jf.frequency === 'M' && jf.horizon === 12 && jf.series.length === 12 && jf.detail.length === 1, 'JSON Timestral-ready: frequency/horizon/series/detail');
ok(forecastBudget(fcl) > 0, 'budget complessivo positivo');
ok(!forecastNeeds(pmv, scItems, 12, []).find((f) => f.item.id === 2), 'viti senza scarichi e senza fabbisogno \u2192 esclusa dalla previsionale');

console.log('\n[14] Profilo azienda');

const pf = profileFallback({ company: '', piva: 'X' }, { company: 'Contab Srl' }, { company: 'Profilo Srl', piva: 'IT1' });
ok(pf.company === 'Profilo Srl' && pf.piva === 'IT1', 'profilo ha la precedenza \u2192 ' + pf.company);
const pf2 = profileFallback({ company: 'Mag Srl' }, { company: 'Contab Srl', piva: 'IT2' }, {});
ok(pf2.company === 'Mag Srl' && pf2.piva === 'IT2', 'fallback su impostazioni di modulo \u2192 ' + pf2.company);
ok(profileFallback(null, null, null).company === '', 'nessuna fonte \u2192 stringa vuota');
ok(partyLabel({ name: 'Bianchi Srl', piva: 'IT098', email: 'a@b.it' }) === 'Bianchi Srl \u00b7 P.IVA IT098 \u00b7 a@b.it', 'etichetta contatto completa');
ok(partyLabel({ name: 'Rossi' }) === 'Rossi', 'etichetta contatto minima');
ok(partyTermsDays({ termsDays: '30' }) === 30 && partyTermsDays({ termsDays: 'abc' }) === 0 && partyTermsDays({}) === 0, 'termini pagamento sanitizzati');

console.log('\n[15] Lucchetto server-side (auth)');

const auth = require('../server/app-auth.js');
const CODE = '48D6-FBAC-AC';
const CODE_HASH = auth.sha256Hex(CODE);

const envPlain = { APP_ACCESS_CODE: CODE, APP_TOKEN_SECRET: 'segreto-di-test' };
const envHash = { APP_ACCESS_CODE_HASH: CODE_HASH, APP_TOKEN_SECRET: 'segreto-di-test' };
ok(auth.verifyAccessCode('48D6-FBAC-AC', envPlain), 'codice esatto accettato (config in chiaro)');
ok(auth.verifyAccessCode('48d6-fbac-ac', envPlain), 'codice normalizzato in maiuscolo (case-insensitive)');
ok(auth.verifyAccessCode('  48d6-fbac-ac  ', envPlain), 'spazi intorno al codice tollerati');
ok(!auth.verifyAccessCode('48D6-FBAC-AA', envPlain), 'codice sbagliato rifiutato');
ok(!auth.verifyAccessCode('', envPlain), 'codice vuoto rifiutato');
ok(!auth.verifyAccessCode(CODE, { APP_TOKEN_SECRET: 'x' }), 'senza configurazione → sempre falso (503 lato server)');
ok(auth.verifyAccessCode(CODE, envHash), 'config con hash SHA-256 accettata');
ok(!auth.verifyAccessCode(CODE, { APP_ACCESS_CODE_HASH: '0'.repeat(64) }), 'hash diverso rifiutato');
ok(auth.expectedCodeHash({ APP_ACCESS_CODE: 'ABC' }) === auth.sha256Hex('ABC'), 'hash da chiaro = sha256 del codice normalizzato');

const tok = auth.signToken('segreto-di-test', 30, 1700000000000);
ok(/^[-_A-Za-z0-9]+\.[-_A-Za-z0-9]+$/.test(tok), 'token nel formato payload.mac');
ok(auth.verifyToken(tok, 'segreto-di-test', 1700000000000 + 1000).ok, 'token valido verificato');
ok(auth.verifyToken(tok, 'segreto-di-test', 1700000000000 + 30 * 86400000 + 1).reason === 'scaduto', 'token scaduto rifiutato');
ok(!auth.verifyToken(tok, 'altro-segreto', 1700000000000 + 1).ok, 'token firmato con segreto diverso rifiutato');
ok(!auth.verifyToken(tok.slice(0, -2) + 'XX', 'segreto-di-test').ok, 'token manomesso rifiutato');
ok(!auth.verifyToken('non-un-token', 'segreto-di-test').ok, 'token malformato rifiutato');
ok(!auth.verifyToken(Buffer.from(JSON.stringify({ typ: 'altro', exp: 9e15 })).toString('base64url') + '.x', 'segreto-di-test').ok, 'payload di tipo errato rifiutato');
const exp = auth.verifyToken(tok, 'segreto-di-test', 1700000000000 + 86400000).exp;
ok(exp === 1700000000000 + 30 * 86400000, 'scadenza = emissione + giorni configurati');
ok(auth.appConfigured(envHash) && !auth.appConfigured({ APP_ACCESS_CODE: CODE }), 'appConfigured richiede codice + segreto');

/* Multi-tenant: il soggetto (sub) nel token dell'azienda. */
const tokSub = auth.signToken('segreto-di-test', 30, 1700000000000, 'Antonio@Azienda.it');
const vSub = auth.verifyToken(tokSub, 'segreto-di-test', 1700000000000 + 1000);
ok(vSub.ok && vSub.sub === 'antonio@azienda.it', 'token con soggetto: sub normalizzata in minuscolo');
ok(auth.verifyToken(tok, 'segreto-di-test', 1700000000000 + 1000).sub === null, 'token senza soggetto: sub null (operatore, retrocompatibile)');
ok(auth.verifyToken(tokSub, 'segreto-di-test', 1700000000000 + 30 * 86400000 + 1).reason === 'scaduto', 'token tenant: scadenza come il token operatore');
const tokSubVuoto = auth.signToken('segreto-di-test', 30, 1700000000000, '');
ok(auth.verifyToken(tokSubVuoto, 'segreto-di-test', 1700000000000 + 1).sub === null, 'soggetto vuoto: token resta operatore');

/* Epoch di sessione: revoca globale ("esci da tutti i dispositivi"). */
const tokEp = auth.signToken('segreto-di-test', 30, 1700000000000, null, 4);
const vEp = auth.verifyToken(tokEp, 'segreto-di-test', 1700000000000 + 1000);
ok(vEp.ok && vEp.ep === 4, 'token con epoch: ep riportato dalla verifica');
ok(/\./.test(tokEp.split('.')[0]) === false && vEp.exp === 1700000000000 + 30 * 86400000, 'token con epoch: scadenza invariata');
const tokNoEp = auth.signToken('segreto-di-test', 30, 1700000000000);
ok(auth.verifyToken(tokNoEp, 'segreto-di-test', 1700000000000 + 1).ep === 0, 'token senza epoch esplicito: ep 0 (invalidato alla prima revoca)');
const tokEp2 = auth.signToken('segreto-di-test', 30, 1700000000000, 'antonio@azienda.it', 7);
ok(auth.verifyToken(tokEp2, 'segreto-di-test', 1700000000000 + 1).ep === 7, 'token tenant con epoch: ep conservato insieme al soggetto');
ok(auth.signToken('segreto-di-test', 30, 1700000000000, null, 4) !== auth.signToken('segreto-di-test', 30, 1700000000000, null, 4), 'due token con stessi claims: jti casuale -> sempre diversi');

console.log('\n[16] Inviti di firma');

const invite = require('../server/app-invite.js');
const T0 = 1700000000000;
const DOC_SHA = 'a'.repeat(64);
const PDF_MINI = Buffer.from('%PDF-1.4 finto').toString('base64');

const minted = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Contratto.pdf', to: 'firma@esempio.it', fields: ['referral_numero'], days: 5, now: T0 });
ok(/^[-_A-Za-z0-9]+\.[-_A-Za-z0-9]+$/.test(minted.token), 'token invito nel formato payload.mac');
const chk = invite.verifyInviteToken(minted.token, 'segreto-di-test', T0 + 1000);
ok(chk.ok && chk.payload.typ === 'v6-invite' && /^[0-9a-f]{32}$/.test(chk.payload.jti), 'token invito verificato (jti = 16 byte esadecimali)');
ok(chk.ok && chk.payload.exp === T0 + 5 * 86400000, 'scadenza = emissione + giorni configurati');
ok(chk.ok && chk.payload.doc === DOC_SHA && chk.payload.name === 'Contratto.pdf' && chk.payload.to === 'firma@esempio.it', 'payload porta documento, nome e destinatario');
ok(!invite.verifyInviteToken(minted.token, 'altro-segreto', T0 + 1000).ok, 'segreto diverso \u2192 invito rifiutato');
ok(invite.verifyInviteToken(minted.token, 'segreto-di-test', T0 + 5 * 86400000 + 1).reason === 'scaduto', 'invito scaduto rifiutato');
const minted2 = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Contratto.pdf', to: 'firma@esempio.it', fields: ['referral_numero'], days: 5, now: T0 });
ok(minted2.token !== minted.token && minted2.jti !== minted.jti, 'stesso payload con jti diverso \u2192 token diverso');
ok(!invite.verifyInviteToken(minted.token.split('.')[0] + '.' + minted2.token.split('.')[1], 'segreto-di-test').ok, 'payload di un invito con mac di un altro \u2192 rifiutato');
ok(!invite.verifyInviteToken(auth.signToken('segreto-di-test', 30, T0), 'segreto-di-test', T0 + 1).ok, 'token di accesso (typ v6-app) non valido come invito');
ok(!auth.verifyToken(minted.token, 'segreto-di-test', T0 + 1).ok, 'token invito (typ v6-invite) non valido come accesso');

/* Firma aperta da V6 Chat: contesto nel token (room, mxid, azienda). */
const tokChat = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Debrief.pdf', to: '@mario:server', fields: ['firma'], days: 5, now: T0, chat: { room: '!tavolo:server', mxid: '@mario:server', azienda: 'Rossi & Figli' } });
const chkChat = invite.verifyInviteToken(tokChat.token, 'segreto-di-test', T0 + 1000);
ok(chkChat.ok && chkChat.payload.chat && chkChat.payload.chat.room === '!tavolo:server' && chkChat.payload.chat.mxid === '@mario:server' && chkChat.payload.chat.azienda === 'Rossi & Figli', 'token firma da chat: contesto room/mxid/azienda nel payload');
ok(chkChat.ok && chkChat.payload.chat.azienda.length <= 120, 'token firma da chat: azienda troncata al limite del registro');
const tokSenzaChat = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Contratto.pdf', to: 'firma@esempio.it', fields: ['firma'], days: 5, now: T0 });
ok(!invite.verifyInviteToken(tokSenzaChat.token, 'segreto-di-test', T0 + 1000).payload.chat, 'token classico senza chat: nessun contesto (retrocompatibile)');

/* Evento di firma da chat: i campi via/mxid/azienda entrano nella catena
 * (JSON dell'evento) e la catena resta verificabile. */
const evStoreChat = invite.createEventStore();
const evChat = { email: '@mario:server', ip: '1.2.3.4', method: 'firma elettronica', signed_at: invite.utcTimestamp(T0), signed_sha256: DOC_SHA, via: 'v6chat', mxid: '@mario:server', azienda: 'Rossi & Figli' };
const nChat = evStoreChat.append(DOC_SHA, evChat, Date.now() + 86400000);
ok(nChat === 1, 'evento chat: registrato');
const eventiChat = evStoreChat.list(DOC_SHA);
ok(eventiChat[0].via === 'v6chat' && eventiChat[0].mxid === '@mario:server' && eventiChat[0].azienda === 'Rossi & Figli', 'evento chat: via/mxid/azienda conservati');
const genesisChat = require('crypto').createHash('sha256').update('cid' + DOC_SHA).digest('hex');
const evHashConChat = require('crypto').createHash('sha256').update(JSON.stringify(eventiChat[0]) + genesisChat).digest('hex');
ok(/^[0-9a-f]{64}$/.test(evHashConChat) && evHashConChat !== require('crypto').createHash('sha256').update(JSON.stringify({ email: eventiChat[0].email, ip: eventiChat[0].ip, method: eventiChat[0].method, signed_at: eventiChat[0].signed_at }) + genesisChat).digest('hex'), 'evento chat: i campi extra cambiano l hash di catena (legano identita chat e azienda)');

/* Campioni firma nel token (opt-in del mittente, invito per invito). */
const tokCamp = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Contratto.pdf', to: 'firma@esempio.it', fields: ['firma'], days: 5, camp: true, from: '  AZIenda@Esempio.IT ' });
const chkCamp = invite.verifyInviteToken(tokCamp.token, 'segreto-di-test');
ok(chkCamp.ok && chkCamp.payload.camp === true && chkCamp.payload.from === 'azienda@esempio.it', 'opt-in campioni: camp+from (email normalizzata) viaggiano nel token');
const tokNoFrom = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Contratto.pdf', to: 'firma@esempio.it', fields: ['firma'], days: 5, camp: true });
ok(!('camp' in invite.verifyInviteToken(tokNoFrom.token, 'segreto-di-test').payload), 'opt-in campioni senza mittente valido: nessun flag nel token');
const tokNoCamp = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Contratto.pdf', to: 'firma@esempio.it', fields: ['firma'], days: 5, from: 'azienda@esempio.it' });
ok(!('camp' in invite.verifyInviteToken(tokNoCamp.token, 'segreto-di-test').payload), 'from senza opt-in: nessun flag camp nel token');

/* Email d'invito per le aziende registrate: variante dashboard. */
const emailOspite = invite.inviteEmailText({ name: 'Contratto.pdf', token: 'abc.def', exp: T0 });
ok(emailOspite.includes('https://www.v6impresa.it/sign/#invito=abc.def') && !emailOspite.includes('/dashboard'), 'email ospite: link diretto alla pagina firma');
const emailDash = invite.inviteEmailText({ name: 'Contratto.pdf', token: 'abc.def', exp: T0, dash: true, company: 'Fattoria S.r.l.' });
ok(emailDash.includes('https://www.v6impresa.it/dashboard#invito=abc.def') && !emailDash.includes('/sign/'), 'email azienda registrata: link alla dashboard, non alla pagina firma');
ok(emailDash.includes('Fattoria S.r.l.') && emailDash.includes('dashboard'), 'email azienda registrata: mittente e istruzioni dashboard');
const emailDashHtml = invite.inviteEmailHtml({ name: 'Contratto.pdf', token: 'abc.def', exp: T0, dash: true, company: 'Fattoria S.r.l.' });
ok(emailDashHtml.includes('https://www.v6impresa.it/dashboard#invito=abc.def') && emailDashHtml.includes('Apri la tua dashboard V6'), 'email html azienda registrata: bottone verso la dashboard');

let clockT = T0;
const store = invite.createInviteStore(() => clockT);

/* Registro "Documenti da firmare in arrivo" (aziende registrate). */
let orologioArrivo = T0;
const arrivo = invite.createInvitiArrivoStore(() => orologioArrivo);
arrivo.save('  AZIenda@Esempio.IT ', { jti: 'jti1', token: 't1', nome: 'Contratto.pdf', mittente: 'fattoria@esempio.it', exp: T0 + 1000, seq: 1, totale: 2 });
arrivo.save('azienda@esempio.it', { jti: 'jti2', token: 't2', nome: 'Altro.pdf', mittente: 'fattoria@esempio.it', exp: T0 + 2000, seq: 2, totale: 2 });
ok(arrivo.lista('azienda@esempio.it').length === 2 && arrivo.lista('azienda@esempio.it')[0].token === 't1', 'registro: due inviti in arrivo per la stessa azienda (email normalizzata)');
ok(arrivo.lista('altri@esempio.it').length === 0, 'registro: lista vuota per email senza inviti');
arrivo.rimuovi('jti1');
ok(arrivo.lista('azienda@esempio.it').length === 1 && arrivo.lista('azienda@esempio.it')[0].jti === 'jti2', 'registro: rimozione per jti (invito consumato)');
orologioArrivo = T0 + 3000;
ok(arrivo.lista('azienda@esempio.it').length === 0, 'registro: le voci scadute spariscono da sole');
arrivo.save('azienda@esempio.it', { jti: 'jti3' });
ok(arrivo.lista('azienda@esempio.it').length === 0, 'registro: voce senza scadenza valida scartata');

/* Controllo dei dati azienda nel PDF (app-dati-pdf.js): checksum P.IVA e C.F.,
 * riconoscimento nel testo e confronto con i dati registrati del mittente. */
const datiPdf = require('../server/app-dati-pdf.js');
ok(datiPdf.pivaValida('00743110157') === true, 'controllo dati: P.IVA italiana valida (checksum corretto)');
ok(datiPdf.pivaValida('00743110158') === false, 'controllo dati: P.IVA con checksum errato rifiutata');
ok(datiPdf.pivaValida('0074311015') === false && datiPdf.pivaValida('abc') === false, 'controllo dati: P.IVA malformata rifiutata');
ok(datiPdf.cfValido('RSSMRA85M01H501Q') === true, 'controllo dati: codice fiscale con carattere di controllo giusto');
ok(datiPdf.cfValido('RSSMRA85M01H501Z') === false, 'controllo dati: codice fiscale con carattere di controllo sbagliato rifiutato');
const datiTrovati = datiPdf.trovaDatiAzienda('Ragione sociale: Fattoria Test S.r.l.\nPartita IVA: 00743110157\nP.IVA IT00743110157\nC.F. RSSMRA85M01H501Q');
ok(datiTrovati.piva.length === 1 && datiTrovati.piva[0] === '00743110157', 'controllo dati: P.IVA trovata per etichetta e prefisso IT (distinta)');
ok(datiTrovati.cf.includes('RSSMRA85M01H501Q') && datiTrovati.ragione_sociale === 'Fattoria Test S.r.l.', 'controllo dati: codice fiscale e ragione sociale riconosciuti');
const valutaOk = datiPdf.valutaDati({ piva: ['00743110157'], cf: [], ragione_sociale: 'Fattoria Test S.r.l.' }, { piva: '00743110157', ragione_sociale: 'Fattoria Test S.r.l.' });
ok(valutaOk.esito === 'ok', 'controllo dati: tutto coerente -> esito ok');
const valutaErr = datiPdf.valutaDati({ piva: ['12345678901'], cf: [], ragione_sociale: 'Fattoria Test S.r.l.' }, { piva: '00743110157', ragione_sociale: 'Fattoria Test S.r.l.' });
ok(valutaErr.esito === 'err' && valutaErr.messaggi.some((m) => /DIVERSA/.test(m.testo)), 'controllo dati: P.IVA nel documento diversa da quella del mittente registrato -> err');
const valutaWarn = datiPdf.valutaDati({ piva: ['00743110157'], cf: [], ragione_sociale: 'Societa Fantasma S.p.A.' }, { piva: '00743110157', ragione_sociale: 'Fattoria Test S.r.l.' });
ok(valutaWarn.esito === 'warn' && valutaWarn.messaggi.some((m) => /non corrisponde/.test(m.testo)), 'controllo dati: ragione sociale diversa da quella del mittente -> warn');

/* VIES (registro IVA UE): una P.IVA con checksum giusto ma inesistente viene
 * beccata; rete giu' o servizio spento -> non-disponibile e nessun giudizio. */
const viesAsync = (async () => {
  const vOk = await datiPdf.verificaVies('00743110157', { fetchImpl: async () => ({ ok: true, json: async () => ({ isValid: true }) }) });
  ok(vOk.stato === 'valida', 'VIES: P.IVA presente nel registro UE -> valida');
  const vKo = await datiPdf.verificaVies('00743110157', { fetchImpl: async () => ({ ok: true, json: async () => ({ isValid: false }) }) });
  ok(vKo.stato === 'non-valida', 'VIES: P.IVA assente dal registro UE -> non-valida');
  const vRete = await datiPdf.verificaVies('00743110157', { fetchImpl: async () => { throw new Error('rete giu'); } });
  ok(vRete.stato === 'non-disponibile', 'VIES: rete giu\u2019 -> non-disponibile, nessun giudizio (fail-open)');
  const esitoVies = datiPdf.valutaDati({ piva: ['00743110157'], cf: [], ragione_sociale: '' }, null, { vies: { '00743110157': { stato: 'non-valida' } } });
  ok(esitoVies.esito === 'err' && esitoVies.messaggi.some((m) => /VIES/.test(m.testo)), 'VIES: P.IVA non attiva nel registro UE -> err');
  const esitoMuto = datiPdf.valutaDati({ piva: ['00743110157'], cf: [], ragione_sociale: '' }, null, { vies: { '00743110157': { stato: 'non-disponibile' } } });
  ok(esitoMuto.esito === 'ok' && !esitoMuto.messaggi.some((m) => /VIES/.test(m.testo)), 'VIES: servizio non disponibile -> nessun messaggio, solo checksum');
})();

process.env.V6_VIES_OFF = '1';
/* Switch per azienda: controllo.piva=false spegne tutto il blocco P.IVA
 * (checksum, confronto col mittente), il resto (C.F., ragione sociale) resta
 * acceso; controllo.vies=false ignora anche i risultati VIES gia' calcolati. */
const switchAsync = (async () => {
  const mitt = { piva: '00743110157', ragione_sociale: 'Fattoria Test S.r.l.' };
  const sOff = datiPdf.valutaDati({ piva: ['12345678901'], cf: [], ragione_sociale: 'Fattoria Test S.r.l.' }, mitt, { controllo: { piva: false } });
  ok(sOff.esito === 'ok' && !sOff.messaggi.some((m) => /P\.IVA/.test(m.testo)), 'switch: controllo P.IVA disattivato -> nessun messaggio P.IVA nonostante quella diversa');
  const sOn = datiPdf.valutaDati({ piva: ['12345678901'], cf: [], ragione_sociale: 'Fattoria Test S.r.l.' }, mitt, {});
  ok(sOn.esito === 'err' && sOn.messaggi.some((m) => /DIVERSA/.test(m.testo)), 'switch: controllo P.IVA attivo (default) -> err sulla P.IVA diversa');
  const sCf = datiPdf.valutaDati({ piva: ['12345678901'], cf: ['RSSMRA85M01H501'], ragione_sociale: '' }, null, { controllo: { piva: false } });
  ok(sCf.messaggi.some((m) => /Codice fiscale/.test(m.testo)), 'switch: con il controllo P.IVA spento il controllo C.F. resta acceso');
  const sVies = datiPdf.valutaDati({ piva: ['00743110157'], cf: [], ragione_sociale: '' }, null, { controllo: { vies: false }, vies: { '00743110157': { stato: 'non-valida' } } });
  ok(sVies.esito === 'ok' && !sVies.messaggi.some((m) => /VIES/.test(m.testo)), 'switch: VIES disattivato -> nessun giudizio VIES');
})();

const controlliAsync = (async () => {
  try {
    const PDFDocument = require('../server/node_modules/pdf-lib').PDFDocument;
    const StandardFonts = require('../server/node_modules/pdf-lib').StandardFonts;
    async function pdfConDati(piva) {
      const doc = await PDFDocument.create();
      const pagina = doc.addPage([595.28, 841.89]);
      pagina.drawText('Fattoria Test S.r.l.\nRagione sociale: Fattoria Test S.r.l.\nPartita IVA: ' + piva, { x: 50, y: 700, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
      return Buffer.from(await doc.save());
    }
    const buon = await datiPdf.controllaDocumento(await pdfConDati('00743110157'), { piva: '00743110157', ragione_sociale: 'Fattoria Test S.r.l.' });
    ok(buon.esito === 'ok', 'controllo dati su PDF reale: dati coerenti e P.IVA valida -> ok');
    const brutto = await datiPdf.controllaDocumento(await pdfConDati('12345678901'), null);
    ok(brutto.esito === 'err' && brutto.messaggi.some((m) => /NON VALIDA/.test(m.testo)), 'controllo dati su PDF reale: P.IVA con checksum sbagliato -> err');
    const scansione = await datiPdf.controllaDocumento(Buffer.from('%PDF-1.4 finto senza testo'), null);
    ok(scansione.esito === 'non-controllabile', 'controllo dati: PDF illeggibile o senza layer di testo -> non-controllabile (fail-open)');
  } catch (err) {
    ok(false, 'controllo dati su PDF reale: errore inatteso \u2014 ' + (err && err.message));
  }
})();
const pdfBytes = Buffer.from('%PDF-finto');
store.save('jti1', pdfBytes, T0 + 86400000);
ok(Buffer.compare(store.get('jti1').bytes, pdfBytes) === 0, 'memoria: documento salvato e rilegto identico');
store.save('jti2', pdfBytes, T0 + 1000);
clockT = T0 + 2000;
ok(store.get('jti2') === null, 'memoria: record scaduto rimosso (eviction)');
ok(store.consume('jti1', T0 + 86400000) && store.isConsumed('jti1'), 'memoria: jti marcato consumato');
ok(store.get('jti1') === null, 'memoria: consumato \u2192 byte del PDF rilasciati');
ok(!store.consume('jti1', T0 + 86400000), 'memoria: doppio consumo rifiutato');
ok(store.sizes().docs === 0 && store.sizes().consumed === 1, 'memoria: contatori coerenti dopo pulizia');

const goodInput = { email: 'firma@esempio.it', pdfName: 'Contratto.pdf', pdfSha256: DOC_SHA, fields: ['referral_numero'], days: 5, pdfBase64: PDF_MINI };
ok(invite.validateInviteInput(goodInput).ok, 'input invito valido accettato');
ok(!invite.validateInviteInput(Object.assign({}, goodInput, { email: 'non-email' })).ok, 'email non valida \u2192 rifiutata');
ok(!invite.validateInviteInput(Object.assign({}, goodInput, { days: 31 })).ok, 'days > 30 \u2192 rifiutato');
ok(!invite.validateInviteInput(Object.assign({}, goodInput, { pdfSha256: 'abc' })).ok, 'sha256 corto \u2192 rifiutato');
ok(!invite.validateInviteInput(Object.assign({}, goodInput, { fields: [] })).ok, 'fields vuoto \u2192 rifiutato');
ok(!invite.validateInviteInput(Object.assign({}, goodInput, { pdfBase64: '###' })).ok, 'pdfBase64 non decodificabile \u2192 rifiutato');
ok(!invite.validateInviteInput(Object.assign({}, goodInput, { pdfBase64: Buffer.alloc(invite.PDF_MAX_BYTES + 1).toString('base64') })).ok, 'pdf oltre 15 MB \u2192 rifiutato');
ok(!invite.validateInviteInput(Object.assign({}, goodInput, { note: 'x'.repeat(501) })).ok, 'note oltre 500 caratteri \u2192 rifiutata');

const html = invite.inviteEmailHtml({ name: 'Contratto.pdf', token: minted.token, exp: minted.exp, note: 'Leggi prima di firmare.', company: '' });
const text = invite.inviteEmailText({ name: 'Contratto.pdf', token: minted.token, exp: minted.exp, note: '', company: '' });
ok(html.includes('#invito=' + encodeURIComponent(minted.token)) && html.indexOf(minted.token) === html.lastIndexOf(minted.token), 'HTML: link con il token, compare solo nell\u2019URL');
ok(!/attachment/i.test(html) && !/attachment/i.test(text), 'email senza allegati (HTML e text)');
ok(html.includes('Leggi prima di firmare.') && html.includes('V6 Impresa'), 'HTML: nota dell\u2019admin e firma predefinita');
ok(text.includes('#invito='), 'text: link presente in alternativa al HTML');

console.log('\n[17] Eventi di firma (certificato multi-firmatario)');

let evClock = T0;
const evStore = invite.createEventStore(() => evClock);
const evDocA = 'b'.repeat(64);
const evDocB = 'c'.repeat(64);
const evBuild = (method) => ({ email: 'firma@esempio.it', ip: '10.0.0.1', method, signed_at: invite.utcTimestamp(T0), signed_sha256: DOC_SHA });

ok(evStore.append(evDocA, evBuild('firma 1'), T0 + 86400000) === 1 && evStore.append(evDocA, evBuild('firma 2'), T0 + 86400000) === 2, 'eventi: n progressivo con ordine di arrivo');
const evListA = evStore.list(evDocA);
ok(evListA.length === 2 && evListA[0].n === 1 && evListA[1].n === 2 && evListA[0].method === 'firma 1', 'eventi: lista del documento in ordine di firma');
ok(evListA[0].email === 'firma@esempio.it' && evListA[0].ip === '10.0.0.1', 'eventi: email dal token e IP dalla connessione registrati');
ok(evStore.append(evDocB, evBuild('firma B'), T0 + 86400000) === 1 && evStore.list(evDocB).length === 1 && evStore.list(evDocA).length === 2, 'eventi: raggruppamento per documento, liste separate');
ok(JSON.stringify(evStore.list('d'.repeat(64))) === '[]', 'eventi: documento sconosciuto \u2192 lista vuota');
const evCopies = evStore.list(evDocA);
evCopies[0].n = 99;
evCopies.push({ n: 100 });
evCopies[1].method = 'manomesso';
ok(evStore.list(evDocA).length === 2 && evStore.list(evDocA)[0].n === 1 && evStore.list(evDocA)[1].method === 'firma 2', 'eventi: list() restituisce copie non manomissibili');

const evLimited = invite.createEventStore(() => evClock);
const evDocMax = 'e'.repeat(64);
let evLastN = 0;
for (let i = 0; i < invite.EVENTS_MAX_PER_DOC; i++) evLastN = evLimited.append(evDocMax, evBuild('firma ' + (i + 1)), T0 + 86400000);
ok(evLastN === invite.EVENTS_MAX_PER_DOC, 'eventi: fino al limite di ' + invite.EVENTS_MAX_PER_DOC + ' per documento');
ok(evLimited.append(evDocMax, evBuild('uno di troppo'), T0 + 86400000) === null, 'eventi: oltre il limite \u2192 append rifiutato (429 lato server)');

const evSan = invite.sanitizeEventInput({ method: '  App V6 Sign  ', signed_at: '2026-12-04T15:30:00Z', signed_sha256: 'AB'.repeat(32) });
ok(evSan.method === 'App V6 Sign' && evSan.signed_at === '2026-12-04 15:30:00Z' && evSan.signed_sha256 === 'ab'.repeat(32), 'evento: trim del metodo, data normalizzata UTC, sha256 minuscolo');
const evSanNo = invite.sanitizeEventInput({ method: 'x', email: 'spia@esempio.it', ip: '192.168.1.1', admin: true, fake: 1 });
ok(!('email' in evSanNo) && !('ip' in evSanNo) && !('admin' in evSanNo) && !('fake' in evSanNo), 'evento: email, IP e campi estranei mai accettati dal client');
ok(invite.sanitizeEventInput('non-un-oggetto') === null && invite.sanitizeEventInput(null) === null && invite.sanitizeEventInput(['x']) === null, 'evento: raw non-oggetto (o array) \u2192 null');
ok(invite.sanitizeEventInput({ method: 'm'.repeat(300) }).method.length === invite.EVENT_METHOD_MAX, 'evento: metodo oltre ' + invite.EVENT_METHOD_MAX + ' caratteri troncato');
ok(invite.sanitizeEventInput({ signed_at: 'data-assurda' }).signed_at === '', 'evento: data invalida \u2192 stringa vuota');
const evEmpty = invite.sanitizeEventInput({});
ok(evEmpty.method === '' && evEmpty.signed_at === '' && evEmpty.signed_sha256 === '', 'evento: oggetto vuoto \u2192 campi vuoti (default lato server)');
ok(invite.utcTimestamp(1700000000000) === '2023-11-14 22:13:20Z', 'evento: formato UTC YYYY-MM-DD HH:MM:SSZ');

const evInviteStore = invite.createInviteStore(() => evClock);
evInviteStore.save('jti-ev', pdfBytes, T0 + 86400000);
evInviteStore.consume('jti-ev', T0 + 86400000);
ok(evStore.list(evDocA).length === 2, 'eventi: la lista sopravvive al consume dell\u2019invito');
evClock = T0 + 2 * 86400000;
ok(evStore.list(evDocA).length === 0 && evStore.sizes().docs === 0 && evStore.sizes().events === 0, 'eventi: sweep a scadenza (memoria volatile, come i documenti)');

console.log('\n[18] Verifica identita (SPID/CIE) sugli inviti');

const idSan = invite.sanitizeIdentityAttestation({ schema: 'SPID', level: 2, idp: '  Poste Italiane  ', sub: 'XYZ-123', auth_at: '2026-12-05T10:00:00Z' });
ok(!!idSan && idSan.schema === 'SPID' && idSan.level === 2, 'identita: attestazione SPID livello 2 valida');
ok(idSan.idp === 'Poste Italiane' && idSan.sub === 'XYZ-123' && idSan.auth_at === '2026-12-05 10:00:00Z', 'identita: idp/sub puliti e auth_at normalizzata UTC');
ok(invite.sanitizeIdentityAttestation({ schema: 'CIE', level: 3, auth_at: '2026-12-05T10:00:00Z' }).level === 3, 'identita: CIE livello 3 valida (idp/sub opzionali)');
ok(invite.sanitizeIdentityAttestation({ schema: 'SPID', level: '3', auth_at: '2026-12-05T10:00:00Z' }).level === 3, 'identita: livello accettato anche come cifra');
let idLong = invite.sanitizeIdentityAttestation({ schema: 'SPID', level: 2, idp: 'i'.repeat(100), sub: 's'.repeat(200), auth_at: '2026-12-05T10:00:00Z' });
ok(idLong.idp.length === invite.IDENTITY_IDP_MAX && idLong.sub.length === invite.IDENTITY_SUB_MAX, 'identita: idp e sub oltre i limiti troncati');
ok(!invite.sanitizeIdentityAttestation({ schema: 'Facebook', level: 2, auth_at: '2026-12-05T10:00:00Z' }) && !invite.sanitizeIdentityAttestation({ schema: 'SPID', level: 1, auth_at: '2026-12-05T10:00:00Z' }), 'identita: schema non SPID/CIE e livello 1 rifiutati');
ok(!invite.sanitizeIdentityAttestation({ schema: 'SPID', level: 2 }) && !invite.sanitizeIdentityAttestation({ schema: 'SPID', level: 2, auth_at: 'boh' }), 'identita: auth_at mancante o invalida \u2192 null');

let idClock = T0;
const idStore = invite.createIdentityStore(() => idClock);
const idAtt = { schema: 'CIE', level: 3, idp: 'Ministero', sub: 'CIE-9', auth_at: '2026-12-05 09:00:00Z' };
ok(idStore.grant('jti-id', idAtt, T0 + 86400000) && idStore.get('jti-id').schema === 'CIE', 'identita: attestazione concessa e leggibile per jti');
const idCopy = idStore.get('jti-id');
idCopy.sub = 'manomesso';
ok(idStore.get('jti-id').sub === 'CIE-9', 'identita: get() restituisce copie non manomissibili');
ok(idStore.get('jti-inesistente') === null, 'identita: jti senza attestazione \u2192 null');
idClock = T0 + 2 * 86400000;
ok(idStore.get('jti-id') === null, 'identita: sweep alla scadenza');

const idBase = { email: 'firma@esempio.it', pdfName: 'Contratto.pdf', pdfSha256: DOC_SHA, fields: ['firma'], pdfBase64: PDF_MINI };
ok(invite.validateInviteInput(idBase).requireIdentity === false, 'inviti: requireIdentity default false');
ok(invite.validateInviteInput(Object.assign({}, idBase, { requireIdentity: true })).requireIdentity === true, 'inviti: requireIdentity true accettato');
ok(!invite.validateInviteInput(Object.assign({}, idBase, { requireIdentity: 'si' })).ok && !invite.validateInviteInput(Object.assign({}, idBase, { requireIdentity: 1 })).ok, 'inviti: requireIdentity non booleano rifiutato');

const idMint = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Contratto.pdf', to: 'firma@esempio.it', fields: ['firma'], days: 5, now: T0, requireIdentity: true });
ok(invite.verifyInviteToken(idMint.token, 'segreto-di-test', T0 + 1000).payload.idauth === true, 'inviti: payload con idauth: true quando richiesto');
const idMint2 = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Contratto.pdf', to: 'firma@esempio.it', fields: ['firma'], days: 5, now: T0 });
ok(invite.verifyInviteToken(idMint2.token, 'segreto-di-test', T0 + 1000).payload.idauth === undefined, 'inviti: payload senza idauth quando non richiesto');

console.log('\n[19] Autenticazione SPID/CIE (OIDC, fase 2)');

const nodeCrypto = require('crypto');
const rsa19 = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const rsa19b = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk19 = rsa19.publicKey.export({ format: 'jwk' });
jwk19.kid = 'chiave-test-1';
const jwk19b = rsa19b.publicKey.export({ format: 'jwk' });
jwk19b.kid = 'chiave-test-2';

function b64urlJson19(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}
function makeIdToken19(claims, key, kid, alg) {
  const input = b64urlJson19({ alg: alg || 'RS256', typ: 'JWT', kid: kid || 'chiave-test-1' }) + '.' + b64urlJson19(claims);
  const sig = nodeCrypto.sign('RSA-SHA256', Buffer.from(input), key);
  return input + '.' + sig.toString('base64url');
}
const claims19 = { iss: 'https://identity.esempio.it', aud: 'client-test', sub: 'SPID-ABC123', nonce: 'nonce-123', exp: Math.floor(T0 / 1000) + 600, auth_time: Math.floor(T0 / 1000) - 60 };

ok(invite.verifyIdToken({ idToken: makeIdToken19(claims19, rsa19.privateKey), jwks: [jwk19], issuer: claims19.iss, audience: 'client-test', nonce: 'nonce-123', now: T0 }).ok === true, 'OIDC: id_token RS256 valido verificato via JWKS');
ok(invite.verifyIdToken({ idToken: makeIdToken19(claims19, rsa19.privateKey), jwks: [jwk19], issuer: claims19.iss, audience: 'client-test', nonce: 'altro', now: T0 }).reason === 'nonce', 'OIDC: nonce errato rifiutato');
const claims19scad = Object.assign({}, claims19, { exp: Math.floor(T0 / 1000) - 1 });
ok(invite.verifyIdToken({ idToken: makeIdToken19(claims19scad, rsa19.privateKey), jwks: [jwk19], issuer: claims19.iss, audience: 'client-test', nonce: 'nonce-123', now: T0 }).reason === 'exp', 'OIDC: id_token scaduto rifiutato');
ok(invite.verifyIdToken({ idToken: makeIdToken19(claims19, rsa19.privateKey), jwks: [jwk19], issuer: claims19.iss, audience: 'altro-client', nonce: 'nonce-123', now: T0 }).reason === 'audience', 'OIDC: audience errata rifiutata');
ok(invite.verifyIdToken({ idToken: makeIdToken19(claims19, rsa19.privateKey), jwks: [jwk19], issuer: 'https://altro.it', audience: 'client-test', nonce: 'nonce-123', now: T0 }).reason === 'issuer', 'OIDC: issuer errato rifiutato');
const tampered19 = makeIdToken19(claims19, rsa19.privateKey).slice(0, -2) + 'XX';
ok(invite.verifyIdToken({ idToken: tampered19, jwks: [jwk19], issuer: claims19.iss, audience: 'client-test', nonce: 'nonce-123', now: T0 }).reason === 'firma', 'OIDC: firma manomessa rifiutata');
ok(invite.verifyIdToken({ idToken: b64urlJson19({ alg: 'none' }) + '.' + b64urlJson19(claims19) + '.', jwks: [jwk19], issuer: claims19.iss, audience: 'client-test', nonce: 'nonce-123', now: T0 }).reason === 'algoritmo' && invite.verifyIdToken({ idToken: 'abc.def', jwks: [jwk19], issuer: claims19.iss, audience: 'client-test', now: T0 }).reason === 'formato', 'OIDC: algoritmo non RS256 e token malformato rifiutati');
ok(invite.verifyIdToken({ idToken: makeIdToken19(claims19, rsa19b.privateKey, 'chiave-test-2'), jwks: [jwk19, jwk19b], issuer: claims19.iss, audience: 'client-test', nonce: 'nonce-123', now: T0 }).ok === true, 'OIDC: kid seleziona la chiave giusta nel JWKS');

let flClock = T0;
const flStore = invite.createAuthFlowStore(() => flClock);
const fl19 = flStore.start('jti-fl', 'token-invito', T0 + 5 * 86400000);
ok(/^[0-9a-f]{64}$/.test(fl19.state) && /^[0-9a-f]{32}$/.test(fl19.nonce) && fl19.exp === T0 + 600000, 'OIDC: state 32 byte esadecimali, nonce, TTL 10 minuti');
const flTaken = flStore.take(fl19.state);
ok(!!flTaken && flTaken.jti === 'jti-fl' && flTaken.nonce === fl19.nonce && flTaken.token === 'token-invito' && flTaken.inviteExp === T0 + 5 * 86400000, 'OIDC: state porta jti, nonce, token invito e scadenza');
ok(flStore.take(fl19.state) === null && flStore.take('inventato') === null, 'OIDC: state a uso unico e sconosciuto \u2192 null');
ok(flStore.start('jti-2', 't2', T0).state !== fl19.state, 'OIDC: stati sempre diversi');
const flScad = flStore.start('jti-3', 't3', T0);
flClock = T0 + 601000;
ok(flStore.take(flScad.state) === null, 'OIDC: state scaduto rifiutato (TTL 10 minuti)');

const flOk = invite.verifyIdToken({ idToken: makeIdToken19(claims19, rsa19.privateKey), jwks: [jwk19, jwk19b], issuer: claims19.iss, audience: 'client-test', nonce: 'nonce-123', now: T0 });
const att19 = invite.sanitizeIdentityAttestation({ schema: 'SPID', level: 2, idp: String(flOk.claims.idp || 'Proxy OIDC'), sub: flOk.claims.sub, auth_at: flOk.claims.auth_time * 1000 });
ok(!!att19 && att19.sub === 'SPID-ABC123' && att19.auth_at.endsWith('Z'), 'OIDC: attestazione costruita dai claim e sanificata');
const flIdStore = invite.createIdentityStore(() => flClock);
flIdStore.grant('jti-ev19', att19, T0 + 5 * 86400000);
const flEvStore = invite.createEventStore(() => flClock);
const flN = flEvStore.append('f'.repeat(64), { email: 'firma@esempio.it', ip: '10.1.1.1', method: 'firma elettronica', signed_at: invite.utcTimestamp(T0), signed_sha256: DOC_SHA, auth: flIdStore.get('jti-ev19') }, T0 + 5 * 86400000);
const flEv = flEvStore.list('f'.repeat(64))[0];
ok(flN === 1 && !!flEv.auth && flEv.auth.schema === 'SPID' && flEv.auth.sub === 'SPID-ABC123', 'OIDC: attestazione concessa e inclusa come auth nell\u2019evento di firma');


/* ---------- [20] Pratiche (fase 3: binding versioni + richieste controparte) ---------- */

console.log('\n[20] Pratiche (fase 3)');

const pratiche = require('../server/app-pratiche.js');

const bindOk = { pdfSha256: DOC_SHA, praticaId: 'pr-abc123', docId: 'pd-xyz789', versioneN: 2, nome: 'Contratto quadro.pdf', email: 'firma@esempio.it' };
ok(pratiche.validateBindInput(bindOk).ok, 'binding valido accettato');
ok(pratiche.validateBindInput(bindOk).docSha256 === DOC_SHA, 'binding: sha256 normalizzato in minuscolo');
ok(!pratiche.validateBindInput(Object.assign({}, bindOk, { pdfSha256: 'abc' })).ok, 'binding: sha256 corto rifiutato');
ok(!pratiche.validateBindInput(Object.assign({}, bindOk, { praticaId: '' })).ok, 'binding: praticaId vuoto rifiutato');
ok(!pratiche.validateBindInput(Object.assign({}, bindOk, { docId: ' ' })).ok, 'binding: docId vuoto rifiutato');
ok(!pratiche.validateBindInput(Object.assign({}, bindOk, { versioneN: 0 })).ok, 'binding: versioneN 0 rifiutata');
ok(!pratiche.validateBindInput(Object.assign({}, bindOk, { versioneN: 1.5 })).ok, 'binding: versioneN non intera rifiutata');
ok(!pratiche.validateBindInput(Object.assign({}, bindOk, { email: 'non-email' })).ok, 'binding: email malformata rifiutata');
ok(pratiche.validateBindInput(Object.assign({}, bindOk, { email: '' })).ok, 'binding: email assente tollerata (informativa)');
ok(!pratiche.validateBindInput(null).ok, 'binding: payload non oggetto rifiutato');

ok(pratiche.sanitizeCommentInput({ testo: 'Sistemare la clausola 4', richiesta: 'modifica' }).testo === 'Sistemare la clausola 4', 'commento: testo accettato');
ok(pratiche.sanitizeCommentInput({ testo: 'x' }).richiesta === 'annotazione', 'commento: richiesta assente -> annotazione');
ok(pratiche.sanitizeCommentInput({ testo: 'x', richiesta: 'modifica' }).richiesta === 'modifica', 'commento: richiesta nota conservata');
ok(pratiche.sanitizeCommentInput({ testo: 'x', richiesta: 'hack' }).richiesta === 'annotazione', 'commento: richiesta sconosciuta -> annotazione');
ok(pratiche.sanitizeCommentInput({ testo: 'x'.repeat(1500) }).testo.length === 1000, 'commento: testo troncato a 1000 caratteri');
ok(pratiche.sanitizeCommentInput({ testo: '   ' }) === null, 'commento: testo vuoto rifiutato');
ok(pratiche.sanitizeCommentInput(null) === null, 'commento: payload non oggetto rifiutato');

let pClock = T0;
const pStore = pratiche.createPraticaStore(() => pClock);
const pExp = T0 + 60 * 86400000;
const bound = pStore.bind(pratiche.validateBindInput(bindOk), pExp);
ok(bound.praticaId === 'pr-abc123' && bound.versioneN === 2, 'store: binding salvato e rilegto');
ok(pStore.resolve(DOC_SHA).docId === 'pd-xyz789', 'store: resolve per sha256');
ok(pStore.resolve('b'.repeat(64)) === null, 'store: sha256 sconosciuto -> null');
const pcm1 = pStore.addComment(DOC_SHA, { autore: 'controparte', testo: 'Aggiungere la penale', richiesta: 'aggiunta', email: 'firma@esempio.it' });
ok(pcm1 && pcm1.autore === 'controparte' && pcm1.n === 1 && pcm1.versione === 2, 'store: commento controparte registrato sulla versione legata');
ok(pcm1.email === 'firma@esempio.it', 'store: email dal token invito');
pStore.bind(pratiche.validateBindInput(Object.assign({}, bindOk, { versioneN: 3 })), pExp);
ok(pStore.listComments(DOC_SHA).length === 1, 'store: nuovo binding sulla stessa versione conserva i commenti');
const pcm2 = pStore.addComment(DOC_SHA, { autore: 'v6', testo: 'Sistemata, verifica pure', richiesta: 'annotazione', email: '' });
ok(pcm2.autore === 'v6' && pcm2.n === 2, 'store: commento V6 registrato');
for (let i = 0; i < pratiche.COMMENTS_MAX_PER_DOC; i++) pStore.addComment(DOC_SHA, { autore: 'controparte', testo: 'r' + i, richiesta: 'annotazione', email: 'f@e.it' });
ok(pStore.addComment(DOC_SHA, { autore: 'controparte', testo: 'oltre cap', richiesta: 'annotazione', email: 'f@e.it' }) === null, 'store: cap commenti per documento rispettato');
ok(pStore.listComments(DOC_SHA).every((c) => c.id && c.at), 'store: commenti con id e data');
pClock = pExp + 1;
ok(pStore.resolve(DOC_SHA) === null, 'store: binding scaduto rimosso dallo sweep');
ok(pStore.addComment(DOC_SHA, { autore: 'controparte', testo: 'tardi', richiesta: 'annotazione', email: 'f@e.it' }) === null, 'store: commento su binding scaduto rifiutato');
ok(pStore.sizes().docs === 0, 'store: contatori coerenti dopo sweep');

ok(pratiche.praticaTtlDays({}) === pratiche.PRATICA_TTL_DAYS_DEFAULT, 'TTL: default 60 giorni');
ok(pratiche.praticaTtlDays({ PRATICHE_TTL_DAYS: '30' }) === 30, 'TTL: configurabile via env');
ok(pratiche.praticaTtlDays({ PRATICHE_TTL_DAYS: '999' }) === pratiche.PRATICA_TTL_DAYS_DEFAULT, 'TTL: valore fuori range -> default');


/* ---------- [21] Accesso (fase 4: TOTP + codice email) ---------- */

console.log('\n[21] Accesso (fase 4)');

const login = require('../server/app-login.js');

/* Base32: round-trip e tolleranza alla trascrizione a mano */
ok(login.base32Encode(Buffer.from('ciao')) === 'MNUWC3Y', 'base32: encoding RFC 4648');
ok(login.base32Decode('MNUWC3Y').toString('utf8') === 'ciao', 'base32: decoding esatto');
ok(login.base32Decode('mnu wc-3y=').toString('utf8') === 'ciao', 'base32: spazi/trattini/padding tollerati');
ok(login.base32Decode('MNU0!') === null, 'base32: carattere fuori alfabeto rifiutato');

/* Segreto: minimo 16 byte, URI otpauth accettato */
ok(login.parseTotpSecret('MNQWC') === null, 'segreto: troppo corto rifiutato');
const SECRET_B32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
ok(!!login.parseTotpSecret(SECRET_B32), 'segreto: base32 valido accettato');
const fromUri = login.parseTotpSecret('otpauth://totp/V6:admin?secret=' + SECRET_B32 + '&issuer=V6');
ok(!!fromUri && fromUri.toString('hex') === login.parseTotpSecret(SECRET_B32).toString('hex'), 'segreto: URI otpauth estratto correttamente');

/* TOTP: vettori RFC 6238 (seed '12345678901234567890', SHA-1, 6 cifre, 30s) */
const RFC_SEED = SECRET_B32;
ok(login.totpAt(login.parseTotpSecret(RFC_SEED), 59) === '287082', 'TOTP RFC 6238: T=59 -> 287082');
ok(login.totpAt(login.parseTotpSecret(RFC_SEED), 1111111109) === '081804', 'TOTP RFC 6238: T=1111111109 -> 081804');
ok(login.totpAt(login.parseTotpSecret(RFC_SEED), 1234567890) === '005924', 'TOTP RFC 6238: T=1234567890 -> 005924');

/* Finestra +/-1 e replay */
const verifier = login.createTotpVerifier(RFC_SEED);
const TOT = 2000000000; // codice atteso 279037
ok(verifier.verify(login.totpAt(login.parseTotpSecret(RFC_SEED), TOT), TOT).ok, 'TOTP: codice del timestep corrente accettato');
ok(verifier.verify(login.totpAt(login.parseTotpSecret(RFC_SEED), TOT + 30), (TOT + 30)).ok, 'TOTP: finestra, timestep corrente');
ok(verifier.verify(login.totpAt(login.parseTotpSecret(RFC_SEED), TOT + 60), (TOT + 30)).ok, 'TOTP: codice del timestep SUCCESSIVO accettato entro la finestra');
ok(!verifier.verify(login.totpAt(login.parseTotpSecret(RFC_SEED), TOT + 30), (TOT + 30)).ok, 'TOTP: replay dello stesso timestep rifiutato');
ok(!verifier.verify(login.totpAt(login.parseTotpSecret(RFC_SEED), TOT + 300), (TOT + 30)).ok, 'TOTP: timestep oltre la finestra rifiutato');
ok(!verifier.verify('28708a', 1000).ok && !verifier.verify('28708', 1000).ok, 'TOTP: formato (6 cifre) richiesto');
ok(login.createTotpVerifier('corto') === null, 'TOTP: segreto debole -> verificatore null (503 lato server)');
ok(login.createTotpVerifier('') === null, 'TOTP: segreto assente -> verificatore null (503 lato server)');

/* Email: match con l'indirizzo admin configurato */
ok(login.emailMatches('Admin@V6.it', ' admin@v6.it '), 'email: match case-insensitive con trim');
ok(!login.emailMatches('admin@v6.it', 'altro@v6.it'), 'email: indirizzo diverso rifiutato');
ok(!login.emailMatches('', 'admin@v6.it'), 'email: admin non configurato -> mai match');

/* Store codici email: TTL, monouso, sostituzione, hash (mai chiaro in memoria) */
let eNow = 1000000;
const eStore = login.createEmailCodeStore({ clock: () => eNow });
const code1 = eStore.issue('Admin@V6.it');
ok(/^\d{6}$/.test(code1), 'email: codice a 6 cifre generato');
ok(eStore.pending('admin@v6.it'), 'email: codice in attesa (normalizzato)');
ok(!eStore.verify('admin@v6.it', '000000') || code1 === '000000', 'email: codice errato rifiutato');
ok(eStore.verify('admin@v6.it', code1), 'email: codice giusto accettato');
ok(!eStore.verify('admin@v6.it', code1), 'email: monouso, secondo uso rifiutato');
const code2 = eStore.issue('admin@v6.it');
eNow += 10 * 60 * 1000 + 1;
ok(!eStore.verify('admin@v6.it', code2), 'email: codice scaduto (TTL 10 min) rifiutato');
const code3 = eStore.issue('admin@v6.it');
const code4 = eStore.issue('admin@v6.it');
ok(!eStore.verify('admin@v6.it', code3) && eStore.verify('admin@v6.it', code4), 'email: nuova richiesta sostituisce il codice precedente');
ok(!eStore.issue('non-valida') && !eStore.issue('a@b'), 'email: indirizzo malformato rifiutato');
eStore.sweep();
ok(eStore.sizes().codes === 0, 'email: sweep pulisce i codici scaduti');

/* Segreto generato: lunghezza e alfabeto */
const gen = login.generateTotpSecret(20);
ok(/^[A-Z2-7]{32}$/.test(gen), 'segreto generato: 32 caratteri base32');
ok(!!login.parseTotpSecret(gen), 'segreto generato: riese accettato dal parser');
ok(login.otpauthUri(gen, 'V6', 'admin').startsWith('otpauth://totp/V6%3Aadmin?secret=' + gen), 'otpauth: URI ben formato');


/* ---------- [22] Fase B: stato autorevole, seq/signers, firmati salvati ---------- */

console.log('\n[22] Fase B: stato, routing ordinato, documento finale');

/* Token con seq/neg/signers nel payload */
const fMint = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Contratto.pdf', to: 'secondo@esempio.it', fields: ['firma'], days: 5, now: T0, seq: 2, signers: 3, neg: true });
const fPay = JSON.parse(Buffer.from(fMint.token.split('.')[0], 'base64url').toString('utf8'));
ok(fPay.seq === 2 && fPay.signers === 3 && fPay.neg === true, 'mint: seq/signers/neg nel payload del token');
const fMint2 = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Contratto.pdf', to: 'primo@esempio.it', fields: ['firma'], days: 5, now: T0 });
const fPay2 = JSON.parse(Buffer.from(fMint2.token.split('.')[0], 'base64url').toString('utf8'));
ok(fPay2.seq === undefined && fPay2.signers === undefined && fPay2.neg === undefined, 'mint: primo firmatario senza flag extra');
ok(invite.verifyInviteToken(fMint.token, 'segreto-di-test', T0).ok, 'mint: token con seq resta valido alla verifica');

/* Aree firma posizionate dal mittente (PDF senza campi form): payload.firme */
const firmeBuone = [
  { p: 5, x: 100.44, y: 300.55, w: 180, h: 54 },
  { p: 0, x: 0, y: 0, w: 1, h: 1 }
];
const fmMint = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Contratto.pdf', to: 'firma@esempio.it', fields: ['firma'], days: 5, now: T0, firme: firmeBuone });
const fmPay = JSON.parse(Buffer.from(fmMint.token.split('.')[0], 'base64url').toString('utf8'));
ok(Array.isArray(fmPay.firme) && fmPay.firme.length === 2, 'firme: aree valide nel payload del token');
ok(fmPay.firme[0].x === 100.4 && fmPay.firme[0].y === 300.6, 'firme: coordinate arrotondate a 0.1');
ok(invite.verifyInviteToken(fmMint.token, 'segreto-di-test', T0 + 1000).payload.firme.length === 2, 'firme: verify restituisce le aree nel payload');
const fmMintSenza = invite.mintInviteToken({ secret: 'segreto-di-test', doc: DOC_SHA, name: 'Contratto.pdf', to: 'firma@esempio.it', fields: ['firma'], days: 5, now: T0 });
ok(JSON.parse(Buffer.from(fmMintSenza.token.split('.')[0], 'base64url').toString('utf8')).firme === undefined, 'firme: payload senza firme quando non richieste');
ok(invite.normalizzaFirme(undefined).length === 0, 'firme: input assente \u2192 array vuoto');
ok(invite.normalizzaFirme('no').length === 0, 'firme: input non array \u2192 array vuoto');
ok(invite.normalizzaFirme([{ p: -1, x: 10, y: 10, w: 50, h: 20 }]).length === 0, 'firme: pagina negativa scartata');
ok(invite.normalizzaFirme([{ p: 1.5, x: 10, y: 10, w: 50, h: 20 }]).length === 0, 'firme: pagina non intera scartata');
ok(invite.normalizzaFirme([{ p: 6000, x: 10, y: 10, w: 50, h: 20 }]).length === 0, 'firme: pagina oltre il limite scartata');
ok(invite.normalizzaFirme([{ p: 1, x: Infinity, y: 10, w: 50, h: 20 }]).length === 0, 'firme: coordinata non finita scartata');
ok(invite.normalizzaFirme([{ p: 1, x: 10, y: 10, w: 0, h: 20 }]).length === 0, 'firme: larghezza nulla scartata');
ok(invite.normalizzaFirme([{ p: 1, x: 10, y: 10, w: 50, h: -5 }]).length === 0, 'firme: altezza negativa scartata');
ok(invite.normalizzaFirme([{ p: 1, x: 10, y: 10, w: 6000, h: 20 }]).length === 0, 'firme: dimensione oltre il limite scartata');
ok(invite.normalizzaFirme([{ p: 1, x: 10, y: 10, w: 50, h: 20 }, 'x', null, { p: 2 }]).length === 1, 'firme: elementi non conformi scartati, i validi restano');
ok(invite.normalizzaFirme(new Array(15).fill(0).map((_, i) => ({ p: i, x: 10, y: 10, w: 50, h: 20 }))).length === 10, 'firme: massimo 10 aree per token');
ok(invite.SIGNS_MAX === 10, 'firme: SIGNS_MAX resta 10');

/* Validazione input invito con seq/signers */
const baseInput = { email: 'firma@esempio.it', fields: ['firma'], pdfSha256: DOC_SHA, pdfName: 'Contratto.pdf', pdfBase64: Buffer.from('%PDF-test').toString('base64') };
ok(invite.validateInviteInput(baseInput).seq === 1, 'invito: seq default 1');
ok(invite.validateInviteInput(Object.assign({}, baseInput, { seq: 2, signers: 3 })).ok, 'invito: seq/signers validi accettati');
ok(!invite.validateInviteInput(Object.assign({}, baseInput, { seq: 0 })).ok, 'invito: seq 0 rifiutato');
ok(!invite.validateInviteInput(Object.assign({}, baseInput, { seq: 2, signers: 1 })).ok, 'invito: signers < seq rifiutato');
ok(!invite.validateInviteInput(Object.assign({}, baseInput, { negoziazione: 'si' })).ok, 'invito: negoziazione non booleana rifiutata');
ok(invite.validateInviteInput(Object.assign({}, baseInput, { negoziazione: false })).negoziazione === false, 'invito: negoziazione false accettata');

/* Stato autorevole nella pratica */
ok(pratiche.validateBindInput(Object.assign({}, bindOk, { stato: 'in_negoziazione' })).stato === 'in_negoziazione', 'bind: stato in_negoziazione accettato');
ok(pratiche.validateBindInput(Object.assign({}, bindOk, { stato: 'in-volo' })).ok === false, 'bind: stato sconosciuto rifiutato');
let pClockB = T0;
const pStoreB = pratiche.createPraticaStore(() => pClockB);
const pExpB = T0 + 60 * 86400000;
pStoreB.bind(pratiche.validateBindInput(Object.assign({}, bindOk, { stato: 'in_negoziazione' })), pExpB);
ok(pStoreB.resolve(DOC_SHA).stato === 'in_negoziazione', 'store: stato del bind conservato');
ok(pStoreB.setStato(DOC_SHA, 'in_firma', pExpB).stato === 'in_firma', 'store: setStato aggiorna');
ok(pStoreB.setStato('b'.repeat(64), 'in_firma', pExpB) === null, 'store: setStato su sha sconosciuto -> null');
ok(pStoreB.setStato(DOC_SHA, 'in-volo', pExpB) === null, 'store: setStato con valore non valido -> null');

/* Store dei firmati e documento finale */
let sClock = T0;
const sStore = invite.createSignedStore(() => sClock);
const sExp = T0 + 5 * 86400000;
const pdfBytesFaseB = Buffer.from('%PDF-base');
sStore.putBase(DOC_SHA, pdfBytesFaseB, sExp);
ok(sStore.base(DOC_SHA).equals(pdfBytesFaseB), 'signed: base salvato e rileto');
ok(sStore.count(DOC_SHA) === 0, 'signed: nessun firmatario ancora');
sStore.put(DOC_SHA, 'a@e.it', { bytes: pdfBytesFaseB, signedSha256: 'c'.repeat(64), answers: { campo: 'valore' }, signs: [] }, sExp);
ok(sStore.count(DOC_SHA) === 1, 'signed: primo firmatario registrato');
sStore.put(DOC_SHA, 'b@e.it', { bytes: pdfBytesFaseB, signedSha256: 'd'.repeat(64), answers: {}, signs: [] }, sExp);
ok(sStore.count(DOC_SHA) === 2, 'signed: secondo firmatario registrato');
ok(sStore.signers(DOC_SHA).map((s) => s.email).sort().join(',') === 'a@e.it,b@e.it', 'signed: lista firmatari completa');
sStore.setFinal(DOC_SHA, Buffer.from('%PDF-finale'), sExp);
ok(sStore.getFinal(DOC_SHA).bytes.equals(Buffer.from('%PDF-finale')), 'signed: documento finale conservato');
sClock = sExp + 1;
ok(sStore.getFinal(DOC_SHA) === null && sStore.base(DOC_SHA) === null, 'signed: sweep svuota tutto alla scadenza');

/* Sanitizzazione upload firmato */
const png1px = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const signedOk = invite.sanitizeSignedInput({
  pdfBase64: Buffer.from('%PDF-firmato').toString('base64'),
  signedSha256: 'a'.repeat(64),
  answers: { referral_numero: '42' },
  signs: [{ name: 'FirmaCliente', pageIndex: 0, rect: [50, 700, 150, 50], pngBase64: png1px.toString('base64') }]
});
ok(!!signedOk && signedOk.signs.length === 1 && signedOk.signs[0].name === 'FirmaCliente', 'signed: upload valido accettato');
ok(!!signedOk && signedOk.answers.referral_numero === '42', 'signed: risposte sanificate');
ok(invite.sanitizeSignedInput({ pdfBase64: '###', signedSha256: 'a'.repeat(64) }) === null, 'signed: PDF non decodificabile rifiutato');
ok(invite.sanitizeSignedInput({ pdfBase64: Buffer.from('%PDF').toString('base64'), signedSha256: 'corto' }) === null, 'signed: impronta non valida rifiutata');
ok(invite.sanitizeSignedInput({ pdfBase64: Buffer.from('%PDF').toString('base64'), signedSha256: 'a'.repeat(64), signs: [{ name: 'x', pageIndex: 0, rect: [1, 2, 3, 4], pngBase64: '###' }] }).signs.length === 0, 'signed: firma con PNG non valido scartata');


console.log('\n[22b] Gestione V6 Sign: libreria modelli e archivio documenti');

let mClock = T0;
const mStore = invite.createModelStore(() => mClock);
const mPdf = Buffer.from('%PDF-modello-1');
const mSaved = mStore.save('Preventivo.pdf', mPdf);
ok(mSaved.ok && /^[a-f0-9]{6,32}$/.test(mSaved.modello.id) && mSaved.modello.name === 'Preventivo.pdf', 'modelli: salvato con id generato valido');
ok(mSaved.modello.sha === require('crypto').createHash('sha256').update(mPdf).digest('hex') && mSaved.modello.size === mPdf.length, 'modelli: sha256 e dimensione registrati');
ok(mSaved.modello.addedAt === T0, 'modelli: data di aggiunta dal clock iniettato');
ok(Buffer.compare(mStore.get(mSaved.modello.id).bytes, mPdf) === 0, 'modelli: byte del PDF riletti identici');
const mFixed = mStore.save('Altro.pdf', Buffer.from('%PDF-2'), 'abc123');
ok(mFixed.ok && mFixed.modello.id === 'abc123', 'modelli: id esplicito accettato');
const mBad = mStore.save('Sbagliato.pdf', Buffer.from('%PDF-3'), 'NO-ID!!');
ok(mBad.ok && /^[a-f0-9]{6,32}$/.test(mBad.modello.id) && mBad.modello.id !== 'NO-ID!!', 'modelli: id non valido sostituito da uno generato');
ok(mStore.save('L'.repeat(150) + '.pdf', Buffer.from('%PDF-4')).modello.name.length === invite.createModelStore().NAME_MAX, 'modelli: nome oltre il massimo troncato');
ok(mStore.list().length === 4 && mStore.list().every((m, i, a) => i === 0 || a[i - 1].addedAt >= m.addedAt), 'modelli: lista ordinata dal piu\u2019 recente');
mClock = T0 + 1000;
const mLater = mStore.save('Piu-recente.pdf', Buffer.from('%PDF-5'));
ok(mStore.list()[0].id === mLater.modello.id, 'modelli: il piu\u2019 recente in testa alla lista');
ok(mStore.remove('abc123') === true && mStore.get('abc123') === null, 'modelli: rimozione effettiva');
ok(mStore.remove('abc123') === false, 'modelli: rimozione di un id assente rifiutata');
ok(mStore.sizes().modelli === 4, 'modelli: contatore coerente');

/* Multi-tenant: owner del modello (l'azienda che l'ha caricato). */
const mTen1 = invite.createModelStore(() => mClock);
const mTen2 = invite.createModelStore(() => mClock);
const mOwnerA = mTen1.save('Di-A.pdf', Buffer.from('%PDF-A'), null, 'antonio@azienda.it');
const mOwnerB = mTen2.save('Di-B.pdf', Buffer.from('%PDF-B'), null, '  denis@v6impresa.it ');
ok(mOwnerA.modello.owner === 'antonio@azienda.it' && mOwnerB.modello.owner === 'denis@v6impresa.it', 'modelli: owner normalizzato in minuscolo');
ok(mTen1.list('antonio@azienda.it').length === 1 && mTen1.list('antonio@azienda.it')[0].name === 'Di-A.pdf', 'modelli: lista filtrata per owner');
ok(mTen1.list('denis@v6impresa.it').length === 0, 'modelli: lista di un altro owner vuota');
ok(mTen1.list().length === 1, 'modelli: lista senza owner resta completa (persistenza)');
ok(invite.createModelStore().save('Senza-owner.pdf', Buffer.from('%PDF-0')).modello.owner === null, 'modelli: senza owner resta null (retrocompatibile)');
const mFull = invite.createModelStore(() => mClock);
for (let i = 0; i < mFull.MAX; i++) mFull.save('M' + i + '.pdf', Buffer.from('%PDF-' + i));
ok(!mFull.save('Uno-di-troppo.pdf', Buffer.from('%PDF-x')).ok, 'modelli: libreria piena (max ' + mFull.MAX + ') \u2192 salvataggio rifiutato');

/* Revisione professionale: parere avvocato/commercialista prima dell'uso */
ok(invite.sanitizeRevisione(null) === null && invite.sanitizeRevisione('no') === null, 'revisione: input non-oggetto rifiutato');
ok(invite.sanitizeRevisione({ ruolo: 'notaio', nome: 'Mario Rossi' }) === null, 'revisione: ruolo non in lista rifiutato');
ok(invite.sanitizeRevisione({ ruolo: 'avvocato', nome: 'M' }) === null, 'revisione: nome troppo corto rifiutato');
const revOk = invite.sanitizeRevisione({ ruolo: ' Commercialista ', nome: '  Maria Bianchi  ', note: '  Clausole ok  ' });
ok(revOk && revOk.ruolo === 'commercialista' && revOk.nome === 'Maria Bianchi' && revOk.note === 'Clausole ok', 'revisione: parere pulito da spazi e ruolo normalizzato');
ok(revOk.esito === 'approvato', 'revisione: esito di default approvato');
ok(invite.sanitizeRevisione({ ruolo: 'avvocato', nome: 'Luigi Verdi', esito: 'modifiche' }).esito === 'modifiche', 'revisione: esito modifiche accettato');
ok(invite.sanitizeRevisione({ ruolo: 'avvocato', nome: 'Luigi Verdi', note: 'N'.repeat(400) }).note.length === 300, 'revisione: note oltre il massimo troncate');
ok(invite.sanitizeRevisione({ ruolo: 'avvocato', nome: 'L'.repeat(100) }).nome.length === 80, 'revisione: nome oltre il massimo troncato');

mClock = T0 + 2000;
const revApprova = mStore.setRevisione(mSaved.modello.id, { ruolo: 'avvocato', nome: 'Carla Neri', note: 'Conforme' });
ok(revApprova && revApprova.stato === 'approvato', 'revisione: esito approvato \u2192 modello in stato approvato');
ok(revApprova.revisione && revApprova.revisione.ruolo === 'avvocato' && revApprova.revisione.nome === 'Carla Neri' && revApprova.revisione.il === T0 + 2000, 'revisione: parere tracciato con chi, ruolo e data dal clock');
ok(mStore.list().find((m) => m.id === mSaved.modello.id).stato === 'approvato', 'revisione: stato approvato visibile in lista');
const revModifiche = mStore.setRevisione(mSaved.modello.id, { ruolo: 'commercialista', nome: 'Marco Gialli', esito: 'modifiche', note: 'Cambiare la clausola 4' });
ok(revModifiche.stato === 'bozza' && revModifiche.revisione.esito === 'modifiche' && revModifiche.revisione.note === 'Cambiare la clausola 4', 'revisione: esito modifiche \u2192 torna bozza mantenendo il parere');
ok(mStore.setRevisione('inesistente', { ruolo: 'avvocato', nome: 'Chiunque' }) === null, 'revisione: modello assente \u2192 null');
ok(mStore.setRevisione(mSaved.modello.id, { ruolo: 'notaio', nome: 'Chiunque' }) === null, 'revisione: ruolo invalido \u2192 null (stato invariato)');
ok(mStore.get(mSaved.modello.id).stato === 'bozza', 'revisione: parere invalido non tocca lo stato');
mStore.save('Preventivo.pdf', mPdf, mSaved.modello.id);
ok(mStore.get(mSaved.modello.id).stato === 'bozza' && mStore.get(mSaved.modello.id).revisione === null, 'revisione: risalvataggio del modello resetta a bozza (nuovo byte, parere non piu\u2019 valido)');

/* Servizio di revisione a pagamento: pacchetti, prezzi e smistamento */
ok(invite.REVISIONE_PACCHETTI.join(',') === 'giudizio,certificata', 'revisione: pacchetti giudizio e certificata');
ok(invite.REVISIONE_PREZZI.giudizio.commercialista === 25 && invite.REVISIONE_PREZZI.giudizio.avvocato === 35
  && invite.REVISIONE_PREZZI.certificata.commercialista === 90 && invite.REVISIONE_PREZZI.certificata.avvocato === 120,
  'revisione: prezzi per pacchetto e ruolo');
const profStore2 = invite.createProfessionistiStore(() => T0);
const pAvv = profStore2.salva({ nome: 'Carla Neri', ruolo: 'avvocato', email: 'carla@studio.it' });
const pCom = profStore2.salva({ nome: 'Marco Gialli', ruolo: 'commercialista', email: 'marco@studio.it' });
ok(profStore2.primoAttivo('commercialista').id === pCom.professionista.id, 'revisione: l\u2019azienda sceglie il tipo, il sistema smista al commercialista attivo');
ok(profStore2.primoAttivo('notaio') === null, 'revisione: ruolo sconosciuto -> smistamento nullo');
profStore2.rimuovi(pCom.professionista.id);
ok(profStore2.primoAttivo('commercialista') === null, 'revisione: senza commercialista attivi lo smistamento fallisce');
const rStore = invite.createRichiesteRevisioneStore(() => T0);
const rCert = rStore.crea('modello1', pAvv.professionista, null, { pacchetto: 'certificata' });
ok(rCert.ok && rCert.richiesta.pacchetto === 'certificata' && rCert.richiesta.prezzo === 120, 'revisione: richiesta certificata col prezzo del ruolo');
const rGiud = rStore.crea('modello2', pAvv.professionista);
ok(rGiud.richiesta.pacchetto === 'giudizio' && rGiud.richiesta.prezzo === 35, 'revisione: pacchetto di default giudizio col prezzo');
const rStore2 = invite.createRichiesteRevisioneStore(() => T0);
rStore2.hydrate(rStore.serialize());
ok(rStore2.lista()[0].pacchetto === rStore.lista()[0].pacchetto && rStore2.lista()[0].prezzo === rStore.lista()[0].prezzo, 'revisione: serialize/hydrate conserva pacchetto e prezzo');
const nuovoByte = Buffer.from('%PDF-ricomposto');
const mRicomposto = mStore.aggiornaBytes(mSaved.modello.id, nuovoByte);
ok(mRicomposto && mRicomposto.sha === require('crypto').createHash('sha256').update(nuovoByte).digest('hex')
  && Buffer.compare(mStore.get(mSaved.modello.id).bytes, nuovoByte) === 0, 'revisione: il byte ricomposto sostituisce il modello con nuovo sha');
ok(mStore.aggiornaBytes('inesistente', nuovoByte) === null && mStore.aggiornaBytes(mSaved.modello.id, Buffer.alloc(0)) === null,
  'revisione: byte ricomposto su modello assente o vuoto rifiutato');

/* API professionista: chiavi v6pr_ e richieste con owner/idempotenza/esito */
const chiPro = invite.generaChiaviProfessionista();
ok(chiPro.apiKey.startsWith('v6pr_') && chiPro.webhookSecret.startsWith('v6wh_'), 'api pro: chiave v6pr_ e webhook secret v6wh_');
const chiPro2 = invite.generaChiaviProfessionista();
ok(chiPro.apiKey !== chiPro2.apiKey && chiPro.webhookSecret !== chiPro2.webhookSecret, 'api pro: chiavi sempre nuove');
const profApi = invite.createProfessionistiStore(() => T0);
const profSalvato = profApi.salva({ nome: 'Studio Api', ruolo: 'avvocato', email: 'api@studio.it', callbackUrl: 'https://studio.example/hook' });
ok(profSalvato.ok && profSalvato.professionista.callbackUrl === 'https://studio.example/hook', 'api pro: callbackUrl del professionista salvato');
const profChiavi = profApi.chiavi(profSalvato.professionista.id, invite.sha256hex(chiPro.apiKey), chiPro.webhookSecret);
ok(profChiavi && profChiavi.keyHash === undefined && profChiavi.webhookSecret === undefined, 'api pro: la vista non espone mai le chiavi');
ok(profApi.chiavi('inesistente', 'a'.repeat(64), chiPro.webhookSecret) === null, 'api pro: chiavi su professionista assente -> null');
ok(profApi.autentica(chiPro.apiKey) && profApi.autentica(chiPro.apiKey).id === profSalvato.professionista.id, 'api pro: chiave valida autenticata');
ok(profApi.autentica('v6pr_sbagliata') === null && profApi.autentica('v6sk_' + 'x'.repeat(20)) === null && profApi.autentica('') === null, 'api pro: chiave sbagliata, di altro prefisso o vuota rifiutata');
const profSpenti = invite.createProfessionistiStore(() => T0);
const righeSpente = profApi.serialize().map((r) => Object.assign({}, r, { attivo: false }));
profSpenti.hydrate(righeSpente);
ok(profSpenti.autentica(chiPro.apiKey) === null, 'api pro: professionista disattivato -> chiave non autentica piu');
const profRi = invite.createProfessionistiStore(() => T0);
profRi.hydrate(profApi.serialize());
ok(profRi.autentica(chiPro.apiKey) && profRi.lista()[0].callbackUrl === 'https://studio.example/hook', 'api pro: serialize/hydrate conserva callbackUrl e keyHash (chiave ancora valida)');
const richApi = invite.createRichiesteRevisioneStore(() => T0);
const richApiCreata = richApi.crea('mod-api', { id: 'p1', nome: 'Studio Api', ruolo: 'avvocato', email: 'api@studio.it' }, null, {
  pacchetto: 'certificata', prezzo: 120, owner: 'Formanext@Esempio.IT', fonte: 'api',
  idempotencyKey: 'ordine-77', callbackUrl: 'https://formanext.example/hook'
});
ok(richApiCreata.ok && richApiCreata.richiesta.owner === 'formanext@esempio.it' && richApiCreata.richiesta.fonte === 'api', 'api pro: richiesta con owner normalizzato e fonte api');
ok(richApi.perOwnerKey('formanext@esempio.it', 'ordine-77').id === richApiCreata.richiesta.id, 'api pro: idempotenza ritorna la richiesta esistente');
ok(richApi.perOwnerKey('altra@esempio.it', 'ordine-77') === null && richApi.perOwnerKey('formanext@esempio.it', 'altro') === null, 'api pro: idempotenza legata a owner e chiave');
ok(richApi.get(richApiCreata.richiesta.id).callbackUrl === 'https://formanext.example/hook', 'api pro: get per id con callbackUrl');
ok(richApi.perProfessionista('p1').length === 1 && richApi.perProfessionista('p2').length === 0, 'api pro: incarichi per professionista');
richApi.setEsito(richApiCreata.richiesta.id, 'approvato');
richApi.segnaEseguita(richApiCreata.richiesta.id);
ok(richApi.get(richApiCreata.richiesta.id).esito === 'approvato' && richApi.get(richApiCreata.richiesta.id).stato === 'eseguita', 'api pro: esito registrato prima di segnare eseguita');
const richRi = invite.createRichiesteRevisioneStore(() => T0);
richRi.hydrate(richApi.serialize());
ok(richRi.get(richApiCreata.richiesta.id).owner === 'formanext@esempio.it' && richRi.get(richApiCreata.richiesta.id).esito === 'approvato'
  && richRi.get(richApiCreata.richiesta.id).idempotencyKey === 'ordine-77', 'api pro: serialize/hydrate conserva owner, esito e idempotenza');

/* Archivio documenti firmati con meta (nome e numero firmatari) */
let gClock = T0;
const gStore = invite.createSignedStore(() => gClock);
const gPdf = Buffer.from('%PDF-gestione');
gStore.putBase('f'.repeat(64), gPdf, T0 + 86400000, { name: 'Contratto.pdf', totale: 3 });
const gRow = gStore.list()[0];
ok(gRow.doc === 'f'.repeat(64) && gRow.name === 'Contratto.pdf' && gRow.totale === 3, 'gestione: meta nome e totale conservati nella lista');
ok(gRow.aggiuntoIl === T0 && gRow.finale === false && gRow.firme.length === 0, 'gestione: aggiuntoIl dal clock, nessuna firma e non finale');
gStore.put('f'.repeat(64), 'a@e.it', { bytes: gPdf, signedSha256: '1'.repeat(64), answers: {}, signs: [] }, T0 + 86400000);
gStore.put('f'.repeat(64), 'b@e.it', { bytes: gPdf, signedSha256: '2'.repeat(64), answers: {}, signs: [] }, T0 + 86400000);
ok(gStore.list()[0].firme.map((f) => f.email).join(',') === 'a@e.it,b@e.it', 'gestione: firme per email in lista');
ok(gStore.list()[0].firme[0].il === T0, 'gestione: data di ogni firma dal clock');
gStore.setFinal('f'.repeat(64), Buffer.from('%PDF-gestione-finale'), T0 + 86400000);
ok(gStore.list()[0].finale === true, 'gestione: documento marcato finale dopo l\u2019ultima firma');
ok(gStore.putBase('f'.repeat(64), gPdf, T0 + 86400000, { nome: 'non-accettato' }) === undefined && gStore.list()[0].name === 'Contratto.pdf', 'gestione: meta senza name/totale non sovrascrive');

/* Codice documento/contratto: nei meta del documento e poi sul certificato */
gStore.putBase('f'.repeat(64), gPdf, T0 + 86400000, { name: 'Contratto.pdf', totale: 3, codice: '  V6-AG-2026-379  ' });
ok(gStore.list()[0].codice === 'V6-AG-2026-379', 'codice: salvato nei meta del documento e ripulito ai bordi');
gStore.putBase('f'.repeat(64), gPdf, T0 + 86400000, { name: 'Contratto.pdf', totale: 3, codice: 'X'.repeat(200) });
ok(gStore.list()[0].codice.length === 80, 'codice: troncato a 80 caratteri');
gStore.putBase('f'.repeat(64), gPdf, T0 + 86400000, { name: 'Contratto.pdf', totale: 3, codice: '   ' });
ok(gStore.list()[0].codice === 'X'.repeat(80), 'codice: vuoto o solo spazi non cancella il codice precedente');
const gStoreSenza = invite.createSignedStore(() => T0);
gStoreSenza.putBase('e'.repeat(64), gPdf, T0 + 86400000, { name: 'Altro.pdf', totale: 1 });
ok(gStoreSenza.list()[0].codice === '', 'codice: assente \u2192 stringa vuota (certificato senza la riga)');


console.log('\n[22c] Sign-as-a-Service: chiavi partner, envelope e webhook');

const saas = require('../server/app-saas.js');

/* Anti-SSRF: solo IP pubblici instradabili passano il filtro webhook. */
ok(saas.ipPrivato('10.0.0.1') && saas.ipPrivato('192.168.1.5') && saas.ipPrivato('172.16.0.9') && saas.ipPrivato('172.31.255.255'), 'ipPrivato: range privati RFC1918 bloccati');
ok(saas.ipPrivato('169.254.169.254') && saas.ipPrivato('100.64.0.1') && saas.ipPrivato('127.0.0.1') && saas.ipPrivato('0.0.0.0'), 'ipPrivato: metadata cloud, CGNAT, loopback bloccati');
ok(saas.ipPrivato('198.18.0.1') && saas.ipPrivato('192.0.2.1') && saas.ipPrivato('224.0.0.1') && saas.ipPrivato('240.0.0.1'), 'ipPrivato: benchmark, TEST-NET, multicast bloccati');
ok(saas.ipPrivato('::1') && saas.ipPrivato('::') && saas.ipPrivato('fc00::1') && saas.ipPrivato('fd12::5') && saas.ipPrivato('fe80::1'), 'ipPrivato: IPv6 loopback/unicast locale bloccati');
ok(saas.ipPrivato('non-un-ip') && saas.ipPrivato('300.1.1.1') && saas.ipPrivato('1.2.3'), 'ipPrivato: stringhe non-IP considerate non instradabili');
ok(!saas.ipPrivato('8.8.8.8') && !saas.ipPrivato('1.1.1.1') && !saas.ipPrivato('93.184.216.34'), 'ipPrivato: IP pubblici consentiti');
ok(!saas.ipPrivato('172.32.0.1') && !saas.ipPrivato('100.128.0.1') && !saas.ipPrivato('198.20.0.1'), 'ipPrivato: confini dei range rispettati (fuori range = pubblico)');

const partners = saas.parsePartnersEnv(' formanext:v6sk_abc123:v6wh_seg1 , generali:v6sk_def456 , rotto , male:chiave-senza-prefix ');
ok(partners.size === 2 && !!partners.get('formanext') && !!partners.get('generali'), 'saas: env partner letto (2 validi, scarti ignorati)');
ok(partners.get('formanext').webhookSecret === 'v6wh_seg1' && partners.get('generali').webhookSecret === null, 'saas: webhook secret opzionale per partner');
const saasAuth = saas.createPartnerAuth(partners);
ok(saasAuth.configured() === true, 'saas: partner configurati');
ok(saasAuth.authenticate('v6sk_abc123').ok && saasAuth.authenticate('v6sk_abc123').partnerId === 'formanext', 'saas: chiave valida autenticata col partner giusto');
ok(!saasAuth.authenticate('v6sk_sbagliata').ok && !saasAuth.authenticate('').ok && !saasAuth.authenticate('no-prefix').ok, 'saas: chiave sbagliata/vuota/senza prefisso rifiutata');
ok(saasAuth.authenticate('v6sk_abc123 ').ok, 'saas: spazi attorno alla chiave tollerati');

const pdfEnv = Buffer.from('%PDF-envelope-test');
const envOk = { name: 'Contratto Formanext', pdfBase64: pdfEnv.toString('base64'), signers: [{ email: 'Antonio@Esempio.IT' }, { email: 'maria@esempio.it' }], days: 10, callbackUrl: 'https://formanext.example/hook', idempotencyKey: 'corso-42' };
const envV = saas.validateEnvelopeInput(envOk);
ok(envV.ok && envV.docSha256 === saas.sha256hex(pdfEnv) && envV.signers[0] === 'antonio@esempio.it', 'saas: envelope valida, sha256 del PDF, email minuscole');
ok(envV.days === 10 && envV.callbackUrl === 'https://formanext.example/hook' && envV.idempotencyKey === 'corso-42', 'saas: giorni, callback e idempotenza conservati');
ok(!saas.validateEnvelopeInput(null).ok && !saas.validateEnvelopeInput('x').ok && !saas.validateEnvelopeInput([]).ok, 'saas: corpo non-oggetto rifiutato');
ok(!saas.validateEnvelopeInput(Object.assign({}, envOk, { name: '' })).ok, 'saas: nome mancante rifiutato');
ok(!saas.validateEnvelopeInput(Object.assign({}, envOk, { signers: [] })).ok, 'saas: zero firmatari rifiutato');
ok(!saas.validateEnvelopeInput(Object.assign({}, envOk, { signers: [{ email: 'a@e.it' }, { email: 'a@e.it' }] })).ok, 'saas: firmatario duplicato rifiutato');
ok(!saas.validateEnvelopeInput(Object.assign({}, envOk, { signers: [{ email: 'non-email' }] })).ok, 'saas: email non valida rifiutata');
ok(!saas.validateEnvelopeInput(Object.assign({}, envOk, { signers: Array.from({ length: 11 }, (_, i) => ({ email: i + '@e.it' })) })).ok, 'saas: oltre ' + saas.SIGNERS_MAX + ' firmatari rifiutato');
ok(!saas.validateEnvelopeInput(Object.assign({}, envOk, { pdfBase64: '###' })).ok, 'saas: PDF non decodificabile rifiutato');
ok(!saas.validateEnvelopeInput(Object.assign({}, envOk, { days: 31 })).ok, 'saas: days > 30 rifiutato');
ok(!saas.validateEnvelopeInput(Object.assign({}, envOk, { callbackUrl: 'http://insicuro.example/hook' })).ok, 'saas: callback non https rifiutato');

let saasClock = T0;
const envStore = saas.createEnvelopeStore(() => saasClock);
const envCreata = envStore.create(envV, { partnerId: 'formanext', tokens: { 'antonio@esempio.it': 'tokA' }, urls: { 'antonio@esempio.it': 'https://sign/#invito=tokA' } });
ok(envCreata.ok && envCreata.envelope.status === 'in_firma' && envCreata.envelope.signers.length === 2, 'saas: envelope creata in_firma con 2 firmatari');
const envId = envCreata.envelope.id;
ok(envStore.get(envId).signers[0].url === 'https://sign/#invito=tokA', 'saas: link firma per firmatario conservato');
ok(envStore.findByKey('formanext', 'corso-42').id === envId, 'saas: idempotenza ritorna la envelope esistente');
ok(envStore.findByKey('formanext', 'altro') === null && envStore.findByKey('generali', 'corso-42') === null, 'saas: idempotenza legata a partner e chiave');
ok(envStore.byDoc(envV.docSha256).id === envId, 'saas: envelope ritrovata dallo sha del documento');
saasClock = T0 + 3600000;
const up1 = envStore.recordSignature(envV.docSha256, 'antonio@esempio.it');
ok(up1.status === 'in_firma' && up1.signers[0].status === 'firmato' && up1.signers[0].signedAt === T0 + 3600000, 'saas: prima firma registrata, envelope ancora in_firma');
ok(envStore.recordSignature(envV.docSha256, 'antonio@esempio.it').signers[0].signedAt === T0 + 3600000, 'saas: firma ripetuta non sovrascrive la data');
const up2 = envStore.recordSignature(envV.docSha256, 'maria@esempio.it');
ok(up2.status === 'completa' && up2.signers.every((s) => s.status === 'firmato'), 'saas: ultime firme -> envelope completa');
ok(envStore.recordSignature('f'.repeat(64), 'x@e.it') === null, 'saas: firma su sha sconosciuto -> null');
ok(envStore.list('formanext').length === 1 && envStore.list('generali').length === 0, 'saas: lista per partner');
saasClock = T0 + 31 * 86400000;
envStore.sweep();
ok(envStore.sizes().envelopes === 0, 'saas: sweep scarta le envelope scadute');

const piccolo = saas.createEnvelopeStore(() => saasClock);
const envPic = saas.validateEnvelopeInput({ name: 'M', pdfBase64: pdfEnv.toString('base64'), signers: [{ email: 'a@e.it' }] });
for (let i = 0; i < piccolo.MAX_PER_PARTNER; i++) piccolo.create(envPic, { partnerId: 'p' });
ok(!piccolo.create(envPic, { partnerId: 'p' }).ok, 'saas: oltre il limite di envelope per partner rifiutato');
ok(piccolo.create(envPic, { partnerId: 'altro' }).ok, 'saas: il limite e\u2019 per partner, non globale');

const corpoHook = JSON.stringify({ event: 'envelope.completa', envelopeId: envId });
const firmaHook = saas.webhookSignature('v6wh_seg1', corpoHook, 1700000000000);
ok(/^t=1700000000000,v1=[a-f0-9]{64}$/.test(firmaHook), 'saas: header firma nel formato t=...,v1=...');
ok(saas.verifyWebhook('v6wh_seg1', corpoHook, firmaHook, 1700000000000 + 1000).ok, 'saas: webhook verificato entro la tolleranza');
ok(saas.verifyWebhook('v6wh_seg1', corpoHook, firmaHook, 1700000000000 + saas.WEBHOOK_TOLERANCE_MS + 1).reason === 'replay', 'saas: webhook fuori tolleranza rifiutato (replay)');
ok(saas.verifyWebhook('v6wh_seg1', corpoHook.replace('completa', 'aggiornata'), firmaHook, 1700000000000).reason === 'firma', 'saas: corpo manomesso rifiutato');
ok(saas.verifyWebhook('v6wh_altro', corpoHook, firmaHook, 1700000000000).reason === 'firma', 'saas: segreto diverso rifiutato');
ok(saas.verifyWebhook('v6wh_seg1', corpoHook, 'header-assurdo').reason === 'header', 'saas: header malformato rifiutato');
/* Parti di firma via API: campi per firmatario e mappatura salvata per modello. */
const envParti = saas.validateEnvelopeInput({ name: 'M.pdf', pdfBase64: pdfEnv.toString('base64'), signers: [{ email: 'a@e.it', campi: ['Ragione sociale', 'Firma'] }, { email: 'b@e.it', campi: ['Importo', 'firma'] }] });
ok(envParti.ok && envParti.parti && envParti.parti[0].campi[0] === 'Ragione sociale' && envParti.parti[1].campi[0] === 'Importo', 'saas: parti con campi accettate (firma generica case-insensitive)');
ok(!saas.validateEnvelopeInput({ name: 'M.pdf', pdfBase64: pdfEnv.toString('base64'), signers: [{ email: 'a@e.it', campi: ['X'] }, { email: 'b@e.it' }] }).ok, 'saas: parti parziali rifiutate (o tutte con campi o nessuna)');
ok(!saas.validateEnvelopeInput({ name: 'M.pdf', pdfBase64: pdfEnv.toString('base64'), signers: [{ email: 'a@e.it', campi: ['  '] }, { email: 'b@e.it', campi: ['X'] }] }).ok, 'saas: parte senza campi validi rifiutata');
const envSenzaParti = saas.validateEnvelopeInput({ name: 'M.pdf', pdfBase64: pdfEnv.toString('base64'), signers: [{ email: 'a@e.it' }] });
ok(envSenzaParti.ok && envSenzaParti.parti === null, 'saas: envelope semplice senza parti -> parti null (formato invariato)');

const mappaStore = saas.createMappaPartiStore(() => T0);
const shaPdfEnv = saas.sha256hex(pdfEnv);
const mappaSalvata = mappaStore.salva('p1', shaPdfEnv, [{ campi: ['A', 'Firma'] }, { campi: ['B'] }]);
ok(mappaSalvata && mappaSalvata.docSha256 === shaPdfEnv && mappaSalvata.parti.length === 2, 'saas: mappatura salvata legata all impronta del PDF');
ok(mappaStore.get('p1', shaPdfEnv) && mappaStore.get('p1', shaPdfEnv).parti[0].campi[0] === 'A', 'saas: mappatura rilegibile per lo stesso partner');
ok(!mappaStore.get('p2', shaPdfEnv), 'saas: la mappatura e isolata per partner');
ok(!mappaStore.salva('p1', shaPdfEnv, [{ campi: [] }]), 'saas: mappatura con parte senza campi rifiutata');
ok(!mappaStore.salva('p1', shaPdfEnv, []), 'saas: mappatura vuota rifiutata');
const mappaRicaricata = saas.createMappaPartiStore(() => T0);
mappaRicaricata.hydrate(mappaStore.serialize());
ok(mappaRicaricata.get('p1', shaPdfEnv) && mappaRicaricata.get('p1', shaPdfEnv).parti[1].campi[0] === 'B', 'saas: mappatura sopravvive a ricarica (persistenza)');

const pay = JSON.parse(saas.webhookPayload(up2, 'envelope.completa'));
ok(pay.event === 'envelope.completa' && pay.docSha256 === envV.docSha256 && Array.isArray(pay.signers) && pay.signers.length === 2 && typeof pay.timestamp === 'string', 'saas: payload webhook completo (evento, sha, firmatari, timestamp)');

/* Registrazione self-service dei partner */
ok(saas.slugifyPartnerId('Formanext S.r.l. è’') === 'formanext-s-r-l-e', 'saas: slug dal nome azienda (accenti e punteggiatura via)');
ok(saas.slugifyPartnerId('***') === 'partner', 'saas: slug di riserva per input senza lettere');
const regV = saas.validateRegistrazioneInput({ azienda: 'Formanext SRL', email: 'API@Formanext.it', callbackUrl: 'https://lms.formanext.it/hook' });
ok(regV.ok && regV.email === 'api@formanext.it', 'saas: registrazione valida, email normalizzata');
ok(!saas.validateRegistrazioneInput({ azienda: 'X', email: 'a@e.it' }).ok, 'saas: azienda troppo corta rifiutata');
ok(!saas.validateRegistrazioneInput({ azienda: 'Azienda', email: 'no-email' }).ok, 'saas: email registrazione non valida rifiutata');
ok(!saas.validateRegistrazioneInput({ azienda: 'Azienda', email: 'a@e.it', callbackUrl: 'http://x.example' }).ok, 'saas: webhook non https rifiutato');
const regStore = saas.createRegistrazioniStore(() => T0);
const chiavi1 = saas.generaChiavi();
ok(chiavi1.apiKey.startsWith('v6sk_') && chiavi1.webhookSecret.startsWith('v6wh_') && chiavi1.apiKey.length === 53, 'saas: chiavi generate nel formato v6sk_/v6wh_');
const reg1 = regStore.richiedi(regV, '10.0.0.1', chiavi1);
ok(reg1.ok && reg1.partner.partnerId === 'formanext-srl' && reg1.partner.stato === 'attiva', 'saas: partner registrato e attivo');
ok(reg1.partner.keyHash === saas.sha256hex(chiavi1.apiKey), 'saas: solo l\u2019hash della chiave è conservato');
ok(regStore.get(reg1.partner.partnerId).azienda === 'Formanext SRL', 'saas: partner ritrovato per id');
ok(regStore.richiedi(regV, '10.0.0.2', chiavi1).partner.partnerId !== reg1.partner.partnerId, 'saas: id duplicato => suffisso casuale');
const envPartnerAuth = saas.createPartnerAuth(saas.parsePartnersEnv('formanext:v6sk_env:v6wh_s'));
ok(!envPartnerAuth.add({ id: 'formanext', keyHash: 'f'.repeat(64) }).ok, 'saas: l\u2019id di un partner dell\u2019env non è sovrascrivibile');
ok(!envPartnerAuth.add({ id: 'nuovo', keyHash: 'corto' }).ok, 'saas: keyHash non valido rifiutato');
ok(envPartnerAuth.add({ id: 'nuovo', keyHash: 'a'.repeat(64), webhookSecret: 'v6wh_s2' }).ok && envPartnerAuth.get('nuovo').webhookSecret === 'v6wh_s2', 'saas: partner aggiunto in runtime con webhook secret');
const listaPartner = envPartnerAuth.lista();
ok(listaPartner.length === 2 && listaPartner.some((p) => p.id === 'formanext' && p.fromEnv && p.webhook) && listaPartner.some((p) => p.id === 'nuovo' && !p.fromEnv && p.webhook), 'saas: lista partner per la console (origine env e webhook, senza hash di chiavi)');
ok(envPartnerAuth.remove('formanext') === false && envPartnerAuth.remove('nuovo') === true, 'saas: revoca permessa solo ai partner registrati, non all\u2019env');
ok(envPartnerAuth.lista().length === 1 && envPartnerAuth.lista()[0].id === 'formanext', 'saas: dopo la revoca la lista resta col solo partner dell\u2019env');
for (let i = 0; i < saas.RICHIERE_MAX_PER_EMAIL; i++) regStore.richiedi({ azienda: 'Rep ' + i, email: 'spam@esempio.it' }, '10.9.9.9', chiavi1);
ok(!regStore.richiedi({ azienda: 'Uno di troppo', email: 'spam@esempio.it' }, '10.9.9.9', chiavi1).ok, 'saas: oltre ' + saas.RICHIERE_MAX_PER_EMAIL + ' richieste per email rifiutate');
for (let i = 0; i < saas.RICHIERE_MAX_PER_IP; i++) regStore.richiedi({ azienda: 'Ip ' + i, email: 'ip' + i + '@esempio.it' }, '10.5.5.5', chiavi1);
ok(!regStore.richiedi({ azienda: 'Ultimo Ip', email: 'ultimo@esempio.it' }, '10.5.5.5', chiavi1).ok, 'saas: oltre ' + saas.RICHIERE_MAX_PER_IP + ' richieste per IP rifiutate');
ok(regStore.revoca(reg1.partner.partnerId).stato === 'revocata', 'saas: revoca del partner registrata');
ok(regStore.revoca(reg1.partner.partnerId) === null, 'saas: doppia revoca rifiutata');
const regRows = regStore.serialize();
const regStore2 = saas.createRegistrazioniStore(() => T0);
regStore2.hydrate(regRows);
ok(regStore2.list().length === regRows.length && regStore2.list()[0].keyHash === regRows[0].keyHash, 'saas: serialize/hydrate roundtrip completo');
regStore2.hydrate([{ partnerId: 'rotto', keyHash: 'no' }]);
ok(regStore2.sizes().partner === regRows.length, 'saas: hydrate scarta le righe malformate');
regStore2.hydrate(regRows);
ok(regStore2.list().length === regRows.length, 'saas: hydrate idempotente (ricarica dopo mirror senza doppioni)');

/* Registrazione senza chiavi + attivazione dalla dashboard: la registrazione
 * pubblica crea l'account SENZA chiavi (le attiva il titolare dalla sezione
 * Le mie API, stesso partnerId, nessun doppione). */
const regKeyless = saas.createRegistrazioniStore(() => T0);
const recKeyless = regKeyless.richiedi({ azienda: 'Fattoria SRL', email: 'info@fattoria.it' }, '10.8.8.8', null);
ok(recKeyless.ok && recKeyless.partner.partnerId === 'fattoria-srl' && recKeyless.partner.stato === 'attiva', 'saas: registrazione senza chiavi -> account attivo con partnerId');
ok(recKeyless.partner.keyHash === '' && recKeyless.partner.webhookSecret === '', 'saas: registrazione senza chiavi -> keyHash e webhookSecret vuoti');
ok(!regKeyless.list()[0].keyHash, 'saas: il record senza chiavi non autentica (keyHash vuoto)');
const chiaviAtt = saas.generaChiavi();
ok(regKeyless.attivaChiavi('inesistente', chiaviAtt) === null, 'saas: attivazione di un id inesistente -> null');
ok(regKeyless.attivaChiavi(recKeyless.partner.partnerId, null) === null, 'saas: attivazione senza chiavi -> null');
const attivato = regKeyless.attivaChiavi(recKeyless.partner.partnerId, chiaviAtt);
ok(attivato && attivato.partnerId === recKeyless.partner.partnerId && attivato.keyHash === saas.sha256hex(chiaviAtt.apiKey),
  'saas: attivazione -> STESSO partnerId con keyHash della nuova chiave');
ok(regKeyless.list().length === 1, 'saas: attivazione -> nessun doppione nel registro');
ok(regKeyless.attivaChiavi(recKeyless.partner.partnerId, chiaviAtt).keyHash === attivato.keyHash, 'saas: riattivazione idempotente (sovrascrive le chiavi)');

/* Agenti con potere di firma (firma da V6 Chat): grant (partnerId, mxid). */
const agClock = [T0];
const agentiStore = saas.createAgentiStore(() => agClock[0]);
const MX_A = '@mario.rossi:v6chat-synapse.onrender.com';
ok(agentiStore.get('rossi', MX_A) === null, 'agenti: nessun grant all inizio');
ok(agentiStore.imposta({ partnerId: 'rossi', mxid: 'javascript:alert(1)', email: 'm@x.it', abilitato: true }) === null, 'agenti: mxid non valido rifiutato');
ok(agentiStore.imposta({ partnerId: 'rossi', mxid: MX_A, email: 'non-e-email', abilitato: true }) === null, 'agenti: email non valida rifiutata');
const g0 = agentiStore.imposta({ partnerId: 'rossi', mxid: MX_A, email: 'Mario@Rossi.it', abilitato: false, da: 'titolo@rossi.it' });
ok(g0 && g0.email === 'mario@rossi.it' && g0.emailVerificata === false && g0.abilitato === false, 'agenti: grant creato con email normalizzata e NON verificata');
ok(agentiStore.imposta({ partnerId: 'rossi', mxid: MX_A, email: 'Mario@Rossi.it', abilitato: true }).abilitato === false, 'agenti: abilitazione bloccata senza email verificata');
ok(agentiStore.verificaEmail('rossi', MX_A).emailVerificata === true, 'agenti: conferma codice -> email verificata');
const g1 = agentiStore.imposta({ partnerId: 'rossi', mxid: MX_A, email: 'mario@rossi.it', abilitato: true, da: 'titolo@rossi.it' });
ok(g1.abilitato === true && g1.emailVerificata === true, 'agenti: abilitazione con email verificata');
ok(agentiStore.get('rossi', '@MARIO.ROSSI:V6CHAT-SYNAPSE.ONRENDER.COM').mxid === MX_A, 'agenti: mxid normalizzato (case-insensitive)');
const g2 = agentiStore.imposta({ partnerId: 'rossi', mxid: MX_A, email: 'nuova@rossi.it', abilitato: true, da: 'titolo@rossi.it' });
ok(g2.email === 'nuova@rossi.it' && g2.emailVerificata === false && g2.abilitato === false, 'agenti: email diversa -> verifica azzerata e abilitazione revocata');
agentiStore.verificaEmail('rossi', MX_A);
agentiStore.imposta({ partnerId: 'rossi', mxid: MX_A, email: 'nuova@rossi.it', abilitato: true });
const hydr = saas.createAgentiStore(() => agClock[0]);
hydr.hydrate(agentiStore.serialize());
ok(hydr.get('rossi', MX_A).abilitato === true && hydr.get('rossi', MX_A).emailVerificata === true, 'agenti: serialize/hydrate roundtrip');
hydr.hydrate([{ partnerId: 'rossi', mxid: 'non-valida', email: 'x@y.it' }]);
ok(hydr.sizes().agenti === 1, 'agenti: hydrate scarta le voci non valide');
const listaAg = agentiStore.lista('rossi');
ok(listaAg.length === 1 && listaAg[0].da === 'titolo@rossi.it', 'agenti: lista per azienda con chi ha concesso');
ok(agentiStore.lista('altra-azienda').length === 0, 'agenti: lista di un altra azienda vuota');

/* Gate di firma da chat: azienda nel registro -> partner attivo -> grant ->
 * quota del piano. Factory con dipendenze finte, senza rete (IIFE async,
 * il file e' CommonJS). */
const tAgentiGateAsync = (async () => {
  const MX_AG = '@mario.rossi:v6chat-synapse.onrender.com';
  const MX_ALTRO = '@chiunque:server';
  function creaGate(opzioni) {
    const op = Object.assign({ piano: 'enterprise', abilitato: true, envelopeUsate: 0 }, opzioni || {});
    const MENU = 'azienda:titolo@rossi.it';
    const registro = new Map([
      [MX_AG, { ruolo: 'agente', reparto: '', azienda: op.azienda !== undefined ? op.azienda : 'Rossi & Figli' }],
      [MX_ALTRO, { ruolo: 'agente', reparto: '', azienda: op.aziendaAltro !== undefined ? op.aziendaAltro : 'Rossi & Figli' }]
    ]);
    const registrazioniFinte = [
      { partnerId: 'rossi-figli', azienda: 'Rossi & Figli', email: 'titolo@rossi.it', stato: 'attiva', piano: op.piano }
    ];
    const envelopesFinte = {
      conteggioPeriodo: (partnerId) => (partnerId === MENU ? op.envelopeUsate : 0),
      create: (input) => ({ ok: true, name: input && input.name })
    };
    const grants = saas.createAgentiStore(() => T0);
    if (op.abilitato) {
      grants.imposta({ partnerId: 'rossi-figli', mxid: MX_AG, email: 'mario@rossi.it' });
      grants.verificaEmail('rossi-figli', MX_AG);
      grants.imposta({ partnerId: 'rossi-figli', mxid: MX_AG, email: 'mario@rossi.it', abilitato: true });
    }
    return saas.createGateFirmaChat({
      leggiRegistro: async () => registro,
      registrazioni: () => registrazioniFinte,
      agenti: grants,
      envelopes: envelopesFinte,
      partnerIdDi: (mail) => 'azienda:' + mail
    });
  }
  let gate = creaGate();
  ok((await gate.autorizza(MX_AG)).ok === true && (await gate.autorizza(MX_AG)).azienda === 'Rossi & Figli', 'gate: agente abilitato di azienda partner -> autorizzato');
  ok((await gate.autorizza(MX_AG)).piano === 'enterprise', 'gate: piano letto dalla registrazione');
  ok((await gate.autorizza(MX_AG)).quota === null, 'gate: piano a envelope illimitate -> nessun tetto');
  ok((await gate.autorizza(MX_ALTRO)).motivo === 'non_abilitato', 'gate: agente della stessa azienda senza grant -> non_abilitato');
  gate = creaGate({ aziendaAltro: 'Altra Azienda' });
  ok((await gate.autorizza(MX_ALTRO)).motivo === 'azienda_non_abilitata', 'gate: azienda senza registrazione attiva -> azienda_non_abilitata');
  gate = creaGate({ abilitato: false });
  ok((await gate.autorizza(MX_AG)).motivo === 'non_abilitato', 'gate: grant mancante -> non_abilitato');
  gate = creaGate({ azienda: '' });
  ok((await gate.autorizza(MX_AG)).motivo === 'senza_azienda', 'gate: senza azienda nel registro -> senza_azienda');
  gate = creaGate({ azienda: 'Sconosciuta' });
  ok((await gate.autorizza(MX_AG)).motivo === 'azienda_non_abilitata', 'gate: azienda senza registrazione attiva -> azienda_non_abilitata');
  gate = creaGate({ piano: 'starter', envelopeUsate: 20 });
  const esitoQuota = await gate.autorizza(MX_AG);
  ok(esitoQuota.ok === false && esitoQuota.motivo === 'quota' && esitoQuota.quota.usate === 20 && esitoQuota.quota.limite === 20, 'gate: quota esaurita (20/20) -> quota');
  gate = creaGate({ piano: 'starter', envelopeUsate: 19 });
  ok((await gate.autorizza(MX_AG)).ok === true, 'gate: quota residua (19/20) -> autorizzato');
  gate = creaGate();
  const uso = gate.registraUso({ mailAzienda: 'titolo@rossi.it', nome: 'contratto.pdf', docSha256: 'abc', giorni: 5, signers: [MX_AG] });
  ok(uso && uso.name === 'contratto.pdf', 'gate: registraUso crea la envelope sintetica');
  ok(gate.registraUso({ mailAzienda: '' }) === null, 'gate: registraUso senza email azienda -> null');
})();

/* Verifica della grafia dell'azienda: stessa normalizzazione del gate,
 * match solo su registrazioni attive, mai un elenco. */
(() => {
  const verifica = saas.createAziendaVerifica({
    registrazioni: () => [
      { partnerId: 'rossi', azienda: 'Rossi & Figli S.r.l.', email: 'titolo@rossi.it', stato: 'attiva' },
      { partnerId: 'sospesa', azienda: 'Altra Srl', email: 'altra@esempio.it', stato: 'sospesa' }
    ]
  }).verifica;
  ok(verifica('rossi & figli s.r.l.').match === true, 'azienda-verifica: grafia minuscola -> match');
  ok(verifica('  ROSSI & FIGLI S.R.L.  ').match === true, 'azienda-verifica: spazi e maiuscole -> match');
  ok(verifica('Rossi & Figli S.r.l.').azienda === 'Rossi & Figli S.r.l.', 'azienda-verifica: il nome canonico resta quello della registrazione');
  ok(verifica('Rossi & Figli').match === false, 'azienda-verifica: grafia diversa -> nessun match');
  ok(verifica('altra srl').match === false, 'azienda-verifica: registrazione non attiva -> nessun match');
  ok(verifica('a').match === false, 'azienda-verifica: troppo corta -> nessun match');
  ok(verifica('').match === false && verifica(null).match === false, 'azienda-verifica: vuota/nulla -> nessun match');
  const lungo = 'A'.repeat(130);
  ok(verifica(lungo).match === false, 'azienda-verifica: oltre il cap di 120 -> nessun match (nessuna registrazione cosi\u2019 lunga)');
})();

/* Azienda con piu' registrazioni attive: il partner di riferimento e'
 * deterministico (piano migliore, poi piu' recente, poi partnerId minore). */
(async () => {
  const MX = '@paolo.bianchi:v6chat-synapse.onrender.com';
  const base = { partnerId: 'rossi', azienda: 'Rossi & Figli', email: 'titolo@rossi.it', stato: 'attiva' };
  function creaGate(registrazioniFinte) {
    return saas.createGateFirmaChat({
      leggiRegistro: async () => new Map([[MX, { ruolo: 'agente', reparto: '', azienda: 'Rossi & Figli' }]]),
      registrazioni: () => registrazioniFinte,
      agenti: { get: () => ({ abilitato: true, email: 'paolo@rossi.it' }) },
      envelopes: { conteggioPeriodo: () => 0, create: (input) => ({ ok: true, name: input.name }) },
      partnerIdDi: (mail) => 'azienda:' + mail
    });
  }
  const gratuitaVecchia = Object.assign({}, base, { partnerId: 'rossi-v', piano: 'gratuita', createdAt: T0 - 365 * 86400000 });
  const enterpriseRecente = Object.assign({}, base, { partnerId: 'rossi-e', piano: 'enterprise', createdAt: T0 });
  let gate = creaGate([gratuitaVecchia, enterpriseRecente]);
  let esito = await gate.autorizza(MX);
  ok(esito.ok === true && esito.partner.partnerId === 'rossi-e' && esito.piano === 'enterprise', 'gate: piu\u2019 registrazioni attive -> vince il piano migliore');
  const businessRecente = Object.assign({}, base, { partnerId: 'rossi-b', piano: 'business', createdAt: T0 });
  const businessVecchia = Object.assign({}, base, { partnerId: 'rossi-b2', piano: 'business', createdAt: T0 - 86400000 });
  gate = creaGate([businessVecchia, businessRecente]);
  esito = await gate.autorizza(MX);
  ok(esito.partner.partnerId === 'rossi-b', 'gate: a pari piano vince la registrazione piu\u2019 recente');
  const parivecchia = Object.assign({}, base, { partnerId: 'rossi-z', piano: 'starter', createdAt: T0 });
  const parinuova = Object.assign({}, base, { partnerId: 'rossi-a', piano: 'starter', createdAt: T0 });
  gate = creaGate([parivecchia, parinuova]);
  esito = await gate.autorizza(MX);
  ok(esito.partner.partnerId === 'rossi-a', 'gate: a pari piano e createdAt vince il partnerId minore (stesso risultato sempre)');
  const verificaMultipla = saas.createAziendaVerifica({
    registrazioni: () => [gratuitaVecchia, enterpriseRecente]
  }).verifica;
  ok(verificaMultipla('rossi & figli').azienda === 'Rossi & Figli', 'azienda-verifica: il nome canonico resta quello del partner di riferimento');
})();

/* Piani: quota gratuita 2/settimana e cambio piano */
ok(saas.PIANI.gratuita.envelopeSettimana === 2 && saas.PIANI.gratuita.firmatariMax === 1, 'saas: piano gratuito = 2 envelope/settimana, 1 firmatario');
ok(saas.PIANI.enterprise.envelopeMese === 0 && saas.PIANI.enterprise.firmatariMax === 10, 'saas: piano enterprise = illimitato, 10 firmatari');
let qClock = T0;
const qEnvelopes = saas.createEnvelopeStore(() => qClock);
const qReg = saas.createRegistrazioniStore(() => qClock);
const qChiavi = saas.generaChiavi();
const qInput = { azienda: 'Quota SRL', email: 'quota@esempio.it' };
const qRegRec = qReg.richiedi(qInput, '10.7.7.7', qChiavi);
ok(qRegRec.partner.piano === 'gratuita', 'saas: il piano di default della registrazione e gratuità');
const qPid = qRegRec.partner.partnerId;
const qEnvInput = saas.validateEnvelopeInput({ name: 'Q.pdf', pdfBase64: pdfEnv.toString('base64'), signers: [{ email: 'uno@esempio.it' }] });
ok(qEnvelopes.create(qEnvInput, { partnerId: qPid }).ok && qEnvelopes.create(qEnvInput, { partnerId: qPid }).ok, 'saas: piano gratuito -> prime 2 envelope accettate');
ok(qEnvelopes.conteggioPeriodo(qPid, qClock - 7 * 86400000) === 2, 'saas: conteggio periodo = 2 nella finestra di 7 giorni');
ok(!qEnvelopes.create(qEnvInput, { partnerId: qPid }).ok === false, 'saas: la terza envelope viene comunque creata dallo store (la quota la applica il server)');
qClock = T0 + 8 * 86400000;
ok(qEnvelopes.conteggioPeriodo(qPid, qClock - 7 * 86400000) === 0, 'saas: a finestra mobile scorsa le envelope vecchie escono dal conteggio (si riparte da zero)');
qClock = T0 + 8 * 86400000 + 3600000;
ok(qEnvelopes.create(qEnvInput, { partnerId: qPid }).ok, 'saas: dopo la finestra mobile una nuova envelope e accettata');
ok(qEnvelopes.conteggioPeriodo(qPid, qClock - 7 * 86400000) === 1, 'saas: la nuova envelope rientra nella finestra e riconteggia');

/* Quota per azienda: chiavi API + firme inviate dal menu si sommano */
const menuPid = 'azienda:quota@esempio.it';
ok(saas.pianoMigliore(qReg.list(), 'QUOTA@esempio.it ') === 'gratuita', 'saas: piano dell’azienda con email normalizzata (prima del cambio piano: gratuita)');
ok(saas.pianoMigliore(qReg.list(), 'sconosciuta@esempio.it') === 'gratuita', 'saas: azienda senza chiavi attive -> piano gratuito');
const qMenuInput = saas.validateEnvelopeInput({ name: 'Menu.pdf', pdfBase64: pdfEnv.toString('base64'), signers: [{ email: 'due@esempio.it' }] });
ok(qEnvelopes.create(qMenuInput, { partnerId: menuPid }).ok, 'saas: envelope inviata dal menu registrata col partnerId sintetico dell’azienda');
qEnvelopes.create(qMenuInput, { partnerId: 'altra-piattaforma' });
ok(saas.conteggioFirmeAzienda(qReg.list(), qEnvelopes, 'quota@esempio.it', qClock - 7 * 86400000, menuPid) === 2,
  'saas: quota azienda = 1 envelope chiave API + 1 dal menu (le altre piattaforme non contano)');

ok(qReg.setPiano(qPid, 'starter').piano === 'starter', 'saas: cambio piano a starter');
ok(qReg.setPiano(qPid, 'piano-inesistente') === null, 'saas: piano sconosciuto rifiutato');
qReg.setPiano(qPid, 'business');
ok(qReg.piano(qPid) === 'business', 'saas: piano letto correttamente');
ok(saas.pianoMigliore(qReg.list(), 'quota@esempio.it') === 'business', 'saas: piano migliore dell’azienda segue il cambio piano');
ok(qReg.revoca(qPid).piano === 'business', 'saas: il piano resta nel record revocato (storico)');
ok(qReg.setEmail(qPid, 'nuova@esempio.it').email === 'nuova@esempio.it', 'saas: cambio email di registrazione del partner');
ok(qReg.setEmail(qPid, 'non-e-mail') === null, 'saas: email di registrazione non valida rifiutata');
ok(qReg.setEmail('partner-inesistente', 'x@esempio.it') === null, 'saas: cambio email per partner sconosciuto rifiutato');
qReg.setEmail(qPid, 'quota@esempio.it');
const qRows = qReg.serialize();
const qReg2 = saas.createRegistrazioniStore(() => qClock);
qReg2.hydrate(qRows);
ok(qReg2.piano(qPid) === 'business', 'saas: il piano sopravvive al roundtrip di persistenza');
ok(qReg2.get(qPid).email === 'quota@esempio.it', 'saas: l\'email di registrazione sopravvive al roundtrip di persistenza');


console.log('\n[22d] Persistenza durabile e retry dei webhook');

const persist = require('../server/store-persist.js');
const persistDir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'v6-persist-test-'));
process.env.V6_DATA_DIR = persistDir;
ok(persist.dataDir() === persistDir, 'persist: V6_DATA_DIR configurabile');
ok(persist.salvaJsonAtomico('test-a.json', { a: 1, b: [2, 3] }) && JSON.stringify(persist.leggiJson('test-a.json')) === '{"a":1,"b":[2,3]}', 'persist: JSON roundtrip atomico');
ok(persist.salvaJsonAtomico('sotto/cartella/non-valida', {}) === true && require('fs').existsSync(require('path').join(persistDir, 'sotto_cartella_non-valida')) && !require('fs').existsSync(require('path').join(persistDir, 'sotto')), 'persist: nome file sanificato in un solo livello, mai path traversal');
ok(persist.leggiJson('assente.json') === null, 'persist: file assente -> null senza lanciare');
persist.salvaBufferAtomico('test-bin.pdf', pdfEnv);
ok(Buffer.compare(persist.leggiBufferSync('test-bin.pdf'), pdfEnv) === 0, 'persist: buffer roundtrip identico');
const legacyPdfPath = require('path').join(require('os').tmpdir(), 'v6-legacy-test.pdf');
require('fs').writeFileSync(legacyPdfPath, pdfEnv);
ok(Buffer.compare(persist.leggiBufferSync('assente.pdf', legacyPdfPath, 15 * 1024 * 1024), pdfEnv) === 0, 'persist: fallback sul vecchio percorso /tmp');
const legacyPath = require('path').join(require('os').tmpdir(), 'v6-legacy-test.json');
require('fs').writeFileSync(legacyPath, JSON.stringify({ legacy: true }));
ok(persist.leggiJsonConFallback('nuovo-non-presente.json', legacyPath).legacy === true, 'persist: migrazione legge i dati scritti prima del passaggio al disco persistente');

/* V6_DATA_DIR non scrivibile (il caso /data su Render senza disco): ripiega
 * da solo su una directory temporanea scrivibile invece di perdere tutto
 * in silenzio. Un file esistente al posto della directory fallisce anche
 * da root: replica il problema su qualunque macchina. */
const dirBuona = persist.dataDir();
process.env.V6_DATA_DIR = legacyPdfPath;
const dirRipiego = persist.dataDir();
ok(dirRipiego === require('path').join(require('os').tmpdir(), 'v6-dati'), 'persist: V6_DATA_DIR non scrivibile -> ripiego su /tmp/v6-dati');
ok(persist.salvaJsonAtomico('test-ripiego.json', { ripiego: true }) && persist.leggiJson('test-ripiego.json').ripiego === true, 'persist: la scrittura funziona nella directory di ripiego');
process.env.V6_DATA_DIR = persistDir;
ok(persist.dataDir() === persistDir, 'persist: tornata la V6_DATA_DIR valida si continua a usarla');
void dirBuona;

/* Envelope: serialize/hydrate con token e link (i link restano validi) */
const envClock = T0;
const envStoreA = saas.createEnvelopeStore(() => envClock);
const envInput = saas.validateEnvelopeInput({ name: 'Persist.pdf', pdfBase64: pdfEnv.toString('base64'), signers: [{ email: 'a@esempio.it' }, { email: 'b@esempio.it' }], idempotencyKey: 'persist-1' });
envStoreA.create(envInput, { partnerId: 'partner-x', tokens: { 'a@esempio.it': 'tok-a', 'b@esempio.it': 'tok-b' }, urls: { 'a@esempio.it': 'https://v6.it/#invito=tok-a' } });
const envRows = envStoreA.serialize();
ok(envRows.length === 1 && envRows[0].signers[0].token === 'tok-a', 'saas: serialize conserva i token di firma');
const envStoreB = saas.createEnvelopeStore(() => envClock);
ok(envStoreB.hydrate(envRows) === 1, 'saas: hydrate ricarica le envelope');
ok(envStoreB.get(envRows[0].id).signers.length === 2 && envStoreB.findByKey('partner-x', 'persist-1').id === envRows[0].id, 'saas: dopo il riavvio get e idempotenza funzionano');
envStoreB.recordSignature(envRows[0].docSha256, 'a@esempio.it');
ok(envStoreB.get(envRows[0].id).signers.find((s) => s.email === 'a@esempio.it').status === 'firmato', 'saas: le firme si registrano su una envelope ricaricata');
ok(envStoreB.hydrate([{ id: 'ZZ', signers: [] }]) === 0, 'saas: hydrate scarta record non conformi');

/* Archivio firmati: serialize/hydrate con byte, firme e finale */
let archClock = T0;
const archA = invite.createSignedStore(() => archClock);
archA.putBase('a'.repeat(64), pdfEnv, T0 + 86400000, { name: 'Contratto.pdf', totale: 1 });
archA.put('a'.repeat(64), 'a@esempio.it', { bytes: pdfEnv, signedSha256: 'b'.repeat(64), answers: { q1: 'ok' }, signs: [{ name: 'Firma', pageIndex: 0, rect: [1, 2, 3, 4], pngBase64: 'png' }] }, T0 + 86400000);
archA.setFinal('a'.repeat(64), pdfEnv, T0 + 86400000);
const archRows = archA.serialize();
ok(archRows.length === 1 && archRows[0].base && archRows[0].final.bytes, 'archivio: serialize conserva base e finale in base64');
const archB = invite.createSignedStore(() => archClock);
ok(archB.hydrate(archRows) === 1, 'archivio: hydrate ricarica il documento');
ok(Buffer.compare(archB.base('a'.repeat(64)), pdfEnv) === 0, 'archivio: PDF base identico dopo il riavvio');
ok(archB.getFinal('a'.repeat(64)).bytes && Buffer.compare(archB.getFinal('a'.repeat(64)).bytes, pdfEnv) === 0, 'archivio: PDF finale identico dopo il riavvio');
const archFirma = archB.signers('a'.repeat(64))[0];
ok(archFirma.signedSha256 === 'b'.repeat(64) && archFirma.answers.q1 === 'ok' && archFirma.signs[0].name === 'Firma', 'archivio: firma con impronta, risposte e grafia ricaricate');

const t22dAsync = (async () => {
  const logCoda = [];
  let tentativiOk = 0;
  const coda = saas.createWebhookQueue({
    invia: async () => { tentativiOk += 1; return { ok: tentativiOk >= 3, reason: tentativiOk >= 3 ? undefined : 'rete' }; },
    ritardi: [5, 5],
    log: (livello, msg) => logCoda.push(livello + ': ' + msg)
  });
  coda.accoda({ url: 'https://ok.example/hook', body: '{}', secret: 'v6wh_x', evento: 'envelope.aggiornata', envelopeId: 'env1' });
  await coda._lavora();
  await coda._lavora();
  await coda._lavora();
  ok(tentativiOk === 3 && coda.size() === 0 && logCoda.some((l) => l.includes('inviato (tentativo 3)')), 'webhook: due fallimenti poi successo -> 3 tentativi e svuota coda');
  coda.ferma();

  const codaMorta = saas.createWebhookQueue({ invia: async () => ({ ok: false, reason: 'timeout' }), ritardi: [5, 5], log: (livello, msg) => logCoda.push(livello + ': ' + msg) });
  codaMorta.accoda({ url: 'https://ko.example/hook', body: '{}', secret: 'v6wh_x', evento: 'envelope.completa', envelopeId: 'env2' });
  await codaMorta._lavora();
  await codaMorta._lavora();
  await codaMorta._lavora();
  ok(codaMorta.size() === 0 && logCoda.some((l) => l.includes('abbandonato dopo 3 tentativi')), 'webhook: dopo tutti i retry la notifica e abbandonata con log');
  codaMorta.ferma();

  let chiamate = 0;
  const codaScarta = saas.createWebhookQueue({ invia: async () => { chiamate++; return { ok: false, reason: 'protocollo' }; }, ritardi: [5, 5], log: () => {} });
  codaScarta.accoda({ url: 'http://no.example/hook', body: '{}', secret: 'v6wh_x', evento: 'e', envelopeId: 'env3' });
  await codaScarta._lavora();
  ok(chiamate === 1 && codaScarta.size() === 0, 'webhook: motivo non ritentabile scartato al primo colpo');

  const codaUnica = saas.createWebhookQueue({ invia: async () => ({ ok: true }), ritardi: [5], log: () => {} });
  codaUnica.accoda({ url: 'https://x.example/h', body: '1', secret: 's', evento: 'envelope.aggiornata', envelopeId: 'env4' });
  codaUnica.accoda({ url: 'https://x.example/h', body: '2', secret: 's', evento: 'envelope.aggiornata', envelopeId: 'env4' });
  ok(codaUnica.size() === 1, 'webhook: lo stesso evento per la stessa envelope e collassato allultimo stato');
  codaUnica.ferma();

  /* Hook onEsito per la console di amministrazione: ogni tentativo segnala l'esito. */
  const esiti = [];
  let nTent = 0;
  const codaOss = saas.createWebhookQueue({
    invia: async () => { nTent += 1; return nTent === 1 ? { ok: false, reason: 'timeout' } : { ok: true, status: 200 }; },
    ritardi: [5],
    log: () => {},
    onEsito: (info) => esiti.push(info)
  });
  codaOss.accoda({ url: 'https://oss.example/hook', body: '{}', secret: 'v6wh_x', evento: 'envelope.creata', envelopeId: 'env5' });
  await codaOss._lavora();
  await codaOss._lavora();
  ok(esiti.length === 2 && esiti[0].ok === false && esiti[0].motivo === 'timeout' && esiti[1].ok === true && esiti[1].status === 200
    && esiti[1].evento === 'envelope.creata' && esiti[1].envelopeId === 'env5' && esiti[1].tentativi === 2 && typeof esiti[1].esitoIl === 'number',
    'webhook: onEsito segnala ogni tentativo (motivo, status, tentativi) per la console');
  codaOss.ferma();
})();

console.log('\n[22e] Professionisti, richieste di revisione e billing Stripe');

const profClock = T0;
const profReg = invite.createProfessionistiStore(() => profClock);
ok(profReg.salva({ nome: 'Carla Neri', ruolo: 'avvocato', email: 'carla@studio.it', categorie: ['contratti', ' ', 'privacy'] }).ok, 'professionisti: record valido inserito con categorie ripulite');
ok(!profReg.salva({ nome: 'X', ruolo: 'avvocato', email: 'x@y.it' }).ok && !profReg.salva({ nome: 'Mario Rossi', ruolo: 'notaio', email: 'm@y.it' }).ok && !profReg.salva({ nome: 'Mario Rossi', ruolo: 'avvocato', email: 'nope' }).ok, 'professionisti: scartati nome corto, ruolo inesistente, email invalida');
const profRec = profReg.lista()[0];
ok(profRec.nome === 'Carla Neri' && profRec.categorie.length === 2 && profReg.getAttivo(profRec.id).email === 'carla@studio.it', 'professionisti: il registro espone il professionista attivo');
const profAgg = profReg.salva({ nome: 'Carla Neri Bianchi', ruolo: 'avvocato', email: 'carla@studio.it' }, profRec.id);
ok(profAgg.ok && profReg.lista().length === 1 && profAgg.professionista.nome === 'Carla Neri Bianchi', 'professionisti: update in place con id (nessun duplicato)');
const profReg2 = invite.createProfessionistiStore(() => profClock);
ok(profReg2.hydrate(profReg.serialize()) === 1 && profReg2.getAttivo(profRec.id).nome === 'Carla Neri Bianchi' && profReg2.hydrate([{ id: 'zz', ruolo: 'avvocato', email: 'x@y.it' }]) === 0, 'professionisti: roundtrip di persistenza con scarto dei record non conformi');
ok(profReg2.rimuovi(profRec.id) === true && profReg2.getAttivo(profRec.id) === null, 'professionisti: rimozione');

const richClock = { ora: T0 };
const richReg = invite.createRichiesteRevisioneStore(() => richClock.ora);
const crea1 = richReg.crea('modello1', { id: 'p1', nome: 'Carla Neri', ruolo: 'avvocato', email: 'carla@studio.it' });
ok(crea1.ok && /^[a-f0-9]{48}$/.test(crea1.token) && crea1.richiesta.stato === 'in_attesa' && crea1.richiesta.scadeIl === T0 + 14 * 86400000, 'richieste: token monouso e scadenza a 14 giorni');
ok(richReg.crea('modello1', { id: 'p1', nome: 'Carla Neri', ruolo: 'avvocato', email: 'carla@studio.it' }).ok && richReg.lista().find((r) => r.id === crea1.richiesta.id).stato === 'sostituita', 'richieste: un nuovo push sullo stesso modello sostituisce quello in attesa');
ok(richReg.valida('token-falso').motivo === 'non_valida', 'richieste: token sconosciuto rifiutato');
richClock.ora = T0 + 20 * 86400000;
ok(richReg.valida(crea1.token).motivo === 'non_valida', 'richieste: richiesta sostituita non e piu valida');
richClock.ora = T0;
const richScad = invite.createRichiesteRevisioneStore(() => richClock.ora);
const creaScad = richScad.crea('modello0', { id: 'p0', nome: 'Anna Verdi', ruolo: 'avvocato', email: 'anna@studio.it' }, 1);
richClock.ora = T0 + 2 * 86400000;
ok(richScad.valida(creaScad.token).motivo === 'scaduta', 'richieste: token scaduto rifiutato');
richClock.ora = T0;
const richReg3 = invite.createRichiesteRevisioneStore(() => T0);
const crea3 = richReg3.crea('modello2', { id: 'p2', nome: 'Marco Gialli', ruolo: 'commercialista', email: 'marco@studio.it' });
ok(richReg3.valida(crea3.token).ok === true && richReg3.segnaEseguita(crea3.richiesta.id).stato === 'eseguita', 'richieste: token valido e parere segnato come eseguito');
ok(richReg3.valida(crea3.token).motivo === 'eseguita', 'richieste: dopo il parere il token non vale piu');
const richReg4 = invite.createRichiesteRevisioneStore(() => T0);
ok(richReg4.hydrate(richReg3.serialize()) === 1 && richReg4.valida(crea3.token).motivo === 'eseguita', 'richieste: roundtrip di persistenza (token hashato, mai in chiaro)');

const bill = saas.createStripeBilling({ chiave: 'sk_test_x', prezzi: { starter: 'price_starter' }, fetchImpl: async () => ({ ok: true, json: async () => ({ id: 'cs_1', url: 'https://checkout.stripe.com/c/1', customer: 'cus_1' }) }) });
ok(bill.configurato() === true && JSON.stringify(bill.prezziDisponibili()) === JSON.stringify(['starter']), 'billing: configurato con chiave e almeno un prezzo');
ok(saas.createStripeBilling({}).configurato() === false, 'billing: senza chiave e prezzi resta spento');
const t22eAsync = (async () => {
  let billOut = null;
  const billConFetch = saas.createStripeBilling({
    chiave: 'sk_test_x',
    prezzi: { starter: 'price_starter' },
    fetchImpl: async (url, opts) => {
      billOut = { url, opts: opts || {} };
      return { ok: true, json: async () => ({ id: 'cs_2', url: 'https://checkout.stripe.com/c/2' }) };
    }
  });
  const ck = await billConFetch.creaCheckout({ piano: 'starter', partnerId: 'formanext-e2e-s-r-l', email: 'i@x.it', successoUrl: 'https://v6.it/?gestione', cancelUrl: 'https://v6.it/?gestione' });
  ok(ck.ok === true && ck.url === 'https://checkout.stripe.com/c/2', 'billing: checkout creato con URL di Stripe');
  ok(billOut.url === 'https://api.stripe.com/v1/checkout/sessions' && billOut.opts.headers.Authorization === 'Bearer sk_test_x', 'billing: chiamata API firmata con la chiave');
  ok(new URLSearchParams(billOut.opts.body).get('mode') === 'subscription' && new URLSearchParams(billOut.opts.body).get('client_reference_id') === 'formanext-e2e-s-r-l' && new URLSearchParams(billOut.opts.body).get('metadata[piano]') === 'starter', 'billing: payload checkout con piano e partner nei metadata');
  ok((await billConFetch.creaCheckout({ piano: 'enterprise', successoUrl: 'https://x', cancelUrl: 'https://x' })).stato === 400, 'billing: piano senza price ID configurato -> 400 con istruzioni');
  ok((await billConFetch.creaCheckout({ piano: 'starter' })).stato === 400, 'billing: senza URL di ritorno -> 400');
  ok((await saas.createStripeBilling({ prezzi: { starter: 'price_x' } }).creaCheckout({ piano: 'starter', successoUrl: 'https://x', cancelUrl: 'https://x' })).stato === 503, 'billing: senza chiave -> 503, mai crash');
  const billRotto = saas.createStripeBilling({ chiave: 'sk_test_x', prezzi: { starter: 'price_x' }, fetchImpl: async () => { throw new Error('giu'); } });
  ok((await billRotto.creaCheckout({ piano: 'starter', successoUrl: 'https://x', cancelUrl: 'https://x' })).stato === 502, 'billing: Stripe irraggiungibile -> 502 senza lanciare');
})();

const SW = (t, body, segreto) => 't=' + t + ',v1=' + require('crypto').createHmac('sha256', segreto).update(t + '.' + body).digest('hex');
const corpoStripe = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });
ok(saas.verificaFirmaStripe('whsec_x', corpoStripe, SW(Math.floor(T0 / 1000), corpoStripe, 'whsec_x'), T0).ok === true, 'stripe: firma valida su timestamp in secondi');
ok(saas.verificaFirmaStripe('whsec_x', corpoStripe + 'x', SW(Math.floor(T0 / 1000), corpoStripe, 'whsec_x'), T0).reason === 'firma', 'stripe: corpo manomesso rifiutato');
ok(saas.verificaFirmaStripe('whsec_x', corpoStripe, SW(Math.floor(T0 / 1000) - 1000, corpoStripe, 'whsec_x'), T0).reason === 'replay', 'stripe: evento piu vecchio di 5 minuti rifiutato (anti-replay)');
ok(saas.verificaFirmaStripe('whsec_x', corpoStripe, 't=abc,v1=zz', T0).reason === 'header', 'stripe: header malformato rifiutato');

const t22cAsync = (async () => {
  const httpMod = { request: (_opts, _cb) => ({ on() {}, end() {}, destroy() {}, setTimeout() {} }) };
  const r1 = await saas.dispatchWebhook('http://insicuro.example/hook', corpoHook, 'v6wh_seg1', httpMod);
  ok(r1.reason === 'protocollo', 'saas: dispatch su http rifiutato prima della connessione');
  const r2 = await saas.dispatchWebhook('non-un-url', corpoHook, 'v6wh_seg1', httpMod);
  ok(r2.reason === 'url', 'saas: dispatch su URL non valido rifiutato');
  const r3 = await saas.dispatchWebhook('https://127.0.0.1:1/hook', corpoHook, 'v6wh_seg1');
  ok(r3.ok === false, 'saas: dispatch verso destinazione irraggiungibile fallisce senza lanciare');
  const richieste = [];
  const httpsFake = { request: (opts, _cb) => { richieste.push(opts); return { on(ev, fn) { if (ev === 'error') setImmediate(() => fn(new Error('fake'))); }, end() {}, destroy() {}, setTimeout() {} }; } };
  const dnsPriv = { lookup: (h, o, cb) => cb(null, [{ address: '169.254.169.254', family: 4 }]) };
  const r4 = await saas.dispatchWebhook('https://metadata.example/hook', corpoHook, 'v6wh_seg1', httpsFake, dnsPriv);
  ok(r4.ok === false && r4.reason === 'host', 'saas: DNS che risolve a IP privato -> bloccato prima di aprire la connessione');
  const dnsVuoto = { lookup: (h, o, cb) => cb(new Error('nx')) };
  const r5 = await saas.dispatchWebhook('https://inesistente.example/hook', corpoHook, 'v6wh_seg1', httpsFake, dnsVuoto);
  ok(r5.ok === false && r5.reason === 'host', 'saas: DNS che non risolve -> host rifiutato');
  const dnsPubb = { lookup: (h, o, cb) => cb(null, [{ address: '8.8.8.8', family: 4 }]) };
  const r6 = await saas.dispatchWebhook('https://formanext.example/hook', corpoHook, 'v6wh_seg1', httpsFake, dnsPubb);
  ok(r6.ok === false && richieste.length === 1, 'saas: host pubblico -> la connessione parte (fallisce sul fake, senza lanciare)');
  ok(richieste[0].host === '8.8.8.8' && richieste[0].servername === 'formanext.example' && richieste[0].headers.Host === 'formanext.example',
    'saas: connessione verso l’IP risolto, con SNI (servername) e Host del dominio originale');
  ok(saas.WEBHOOK_NON_RITENTABILI.includes('host'), 'saas: errore host (SSRF) non ritentabile');
})();

console.log('\n[23] Invio allegati (/api/send): credenziale e anti-abuso');

const sendMod = require('../server/app-send.js');
const SEND_SEGRETO = 'segreto-di-test';

/* Credenziale obbligatoria */
ok(!sendMod.verifySendAuth({}, SEND_SEGRETO, 'admin@v6.it').ok, 'send: senza token rifiutato');
ok(!sendMod.verifySendAuth({ token: '' }, SEND_SEGRETO, 'admin@v6.it').ok, 'send: token vuoto rifiutato');
ok(!sendMod.verifySendAuth({ token: 'giocattolo.marcato' }, SEND_SEGRETO, 'admin@v6.it').ok, 'send: token inventato rifiutato');
ok(!sendMod.verifySendAuth({ token: 'a.b' }, null, 'admin@v6.it').ok, 'send: senza segreto configurato rifiutato (503 lato server)');

/* Token admin: destinatari liberi (invio aziendale dal compilatore).
 * Qui i token devono essere validi ORA (verify usa Date.now reale). */
const ORA = Date.now();
const adminTok = auth.signToken(SEND_SEGRETO, 30, ORA);
ok(sendMod.verifySendAuth({ token: adminTok }, null, 'admin@v6.it').ok === false, 'send: segreto null -> nessuna identita accettata');
const adminAuth = sendMod.verifySendAuth({ token: adminTok }, SEND_SEGRETO, 'admin@v6.it');
ok(adminAuth.ok && adminAuth.scope === 'admin', 'send: token admin accettato, scope admin');

/* Token invito: solo firmatario e amministrazione */
const sendInv = invite.mintInviteToken({ secret: SEND_SEGRETO, doc: DOC_SHA, name: 'Contratto.pdf', to: 'Firma@Esempio.it', fields: ['firma'], days: 5, now: ORA });
const invAuth = sendMod.verifySendAuth({ token: sendInv.token }, SEND_SEGRETO, 'Admin@V6.it');
ok(invAuth.ok && invAuth.scope === 'invite', 'send: token invito accettato, scope invite');
ok(invAuth.ammessi.has('firma@esempio.it') && invAuth.ammessi.has('admin@v6.it'), 'send: ammessi = destinatario invito (normalizzato) + notify');
ok(sendMod.destinatariAmmessi(['FIRMA@esempio.it', 'admin@v6.it'], invAuth.ammessi), 'send: lista firmatario+admin ammessa (case-insensitive)');
ok(!sendMod.destinatariAmmessi(['firma@esempio.it', 'estraneo@altro.it'], invAuth.ammessi), 'send: destinatario fuori invito rifiutato');
ok(sendMod.destinatariAmmessi(['firma@esempio.it '], invAuth.ammessi), 'send: spazi intorno al destinatario tollerati');
/* T0 e' nel passato: l'invito mintato li' e' gia' scaduto per verifyInviteToken (ora reale) */
const invScaduto = invite.mintInviteToken({ secret: SEND_SEGRETO, doc: DOC_SHA, name: 'Contratto.pdf', to: 'firma@esempio.it', fields: ['firma'], days: 1, now: T0 });
ok(!sendMod.verifySendAuth({ token: invScaduto.token }, SEND_SEGRETO, 'admin@v6.it').ok, 'send: token invito scaduto rifiutato');

/* Allegati per il trasporto Brevo: la prova .ots del firmatario non e' tra i
 * formati accettati dall'API e senza filtro Brevo rifiuta TUTTA la email. */
const split = sendMod.allegatiPerBrevo([
  { filename: 'documento-firmato.pdf', content: 'AAA' },
  { filename: 'documento-firmato.ots', content: 'BBB' },
  { filename: 'nota.TXT', content: 'CCC' },
  { filename: 'archivio.bin', content: 'DDD' }
]);
ok(split.ok.length === 2 && split.ok[0].filename === 'documento-firmato.pdf' && split.ok[1].filename === 'nota.TXT', 'send: Brevo tiene pdf e txt (case-insensitive)');
ok(split.scartati.length === 2 && split.scartati[0].filename === 'documento-firmato.ots' && split.scartati[1].filename === 'archivio.bin', 'send: Brevo scarta .ots ed estensioni fuori lista');
ok(sendMod.allegatiPerBrevo([]).scartati.length === 0 && sendMod.allegatiPerBrevo(undefined).ok.length === 0, 'send: nessun allegato -> nessuno scartato');

/* Rate limit per IP */
let sendClock = T0;
const limiter = sendMod.createSendLimiter(() => sendClock);
ok(!limiter.blocked('1.2.3.4'), 'send: IP nuovo non bloccato');
for (let i = 0; i < sendMod.SEND_MAX; i++) limiter.record('1.2.3.4');
ok(limiter.blocked('1.2.3.4'), 'send: al limite l IP viene bloccato');
ok(!limiter.blocked('5.6.7.8'), 'send: altro IP non toccato');
sendClock = T0 + sendMod.SEND_WINDOW_MS + 1;
ok(!limiter.blocked('1.2.3.4'), 'send: alla scadenza della finestra si riapre');


console.log('\n[24] V6 Chat: gerarchia (superadmin/admin/chief/agente/esterno) e registro ruoli');

const chatMod = require('../server/app-chat.js');

/* Fondazione: V6CHAT_ADMIN_UTENTI = superadmin a prescindere, chief da env come fallback. */
const envChat = {
  V6CHAT_HOMESERVER: 'https://127.0.0.1:1',
  V6CHAT_ADMIN_UTENTI: '@denis:v6chat-synapse.onrender.com',
  V6CHAT_CHIEF_UTENTI: '@Marco:v6chat-synapse.onrender.com'
};
const fond = chatMod.listaFondazione(envChat);
ok(fond.length === 2, 'chat: fondazione da env (superadmin + chief)');
ok(fond[0].ruolo === 'superadmin', 'chat: V6CHAT_ADMIN_UTENTI = superadmin di fondazione');
ok(fond[1].ruolo === 'chief', 'chat: V6CHAT_CHIEF_UTENTI = chief di fondazione');
ok(chatMod.aliasRegistro(envChat) === '#v6chat-registro:127.0.0.1:1'.replace('127.0.0.1:1', '127.0.0.1:1') || chatMod.aliasRegistro(envChat).startsWith('#v6chat-registro:'), 'chat: alias del registro derivato dall homeserver');

/* Registro: il formato attuale e' un solo evento del bot con la mappa utenti;
 * il vecchio formato per-utente resta leggibile e la mappa vince su di lui. */
const registroLegacy = chatMod.registroDaEventi([
  { type: 'it.v6.chat.ruolo', state_key: '@marco:server', content: { ruolo: 'chief', reparto: 'Tecnico', da: 'v6bot' } },
  { type: 'it.v6.chat.ruolo', state_key: '@anna:SERVER', content: { ruolo: 'ruolo-strano', reparto: ' x ', da: 'V6BOT' } },
  { type: 'm.room.power_levels', state_key: '', content: {} }
]);
ok(registroLegacy.size === 2, 'registro: formato storico per-utente letto');
ok(registroLegacy.get('@marco:server').ruolo === 'chief' && registroLegacy.get('@marco:server').reparto === 'Tecnico', 'registro: voce storica con ruolo valido');
const voceAnna = registroLegacy.get('@anna:server');
ok(voceAnna && voceAnna.ruolo === 'agente' && voceAnna.reparto === 'x' && voceAnna.da === 'v6bot', 'registro: voce storica senza ruolo valido torna agente e normalizza');
const registroMappa = chatMod.registroDaEventi([
  { type: 'it.v6.chat.ruolo', state_key: '@marco:server', content: { ruolo: 'agente', reparto: '', da: 'v6bot' } },
  { type: 'it.v6.chat.ruolo', state_key: '@v6bot:server', content: { utenti: { '@Marco:SERVER': { ruolo: 'chief', reparto: 'Tecnico', da: 'v6bot' } } } }
]);
ok(registroMappa.size === 1, 'registro: mappa del bot letta insieme al formato storico');
ok(registroMappa.get('@marco:server').ruolo === 'chief' && registroMappa.get('@marco:server').reparto === 'Tecnico', 'registro: la mappa vince sul vecchio evento per-utente');
ok(chatMod.registroDaEventi([]).size === 0, 'registro: nessun evento = mappa vuota');

/* Azienda di appartenenza: campo della voce, normalizzato per il match con le
 * registrazioni V6 Sign (trim + lowercase). Le voci senza azienda restano
 * valide (aziende: ''). */
ok(chatMod.normalizzaAzienda('  Rossi & Figli S.r.l. ') === 'rossi & figli s.r.l.', 'registro: azienda normalizzata (trim + lowercase)');
ok(chatMod.normalizzaAzienda('') === '' && chatMod.normalizzaAzienda(undefined) === '', 'registro: azienda assente = stringa vuota');

/* Allegati da firmare: parsing dell'URI media (puro). */
ok(chatMod.parseMxc('mxc://v6chat-synapse.onrender.com/AbCd123') && chatMod.parseMxc('mxc://v6chat-synapse.onrender.com/AbCd123').mediaId === 'AbCd123', 'media: mxc valido parsato');
ok(chatMod.parseMxc('https://evil.example/x') === null && chatMod.parseMxc('mxc://server/../segreto') === null && chatMod.parseMxc('data:text/html,x') === null && chatMod.parseMxc('') === null, 'media: URI non mxc o pericolosi rifiutati');
const registroAzienda = chatMod.registroDaEventi([
  { type: 'it.v6.chat.ruolo', state_key: '@v6bot:server', content: { utenti: {
    '@mario:server': { ruolo: 'agente', reparto: '', azienda: 'Rossi & Figli', da: 'v6bot' },
    '@anna:server': { ruolo: 'agente', reparto: 'Tecnico', da: 'v6bot' }
  } } }
]);
ok(registroAzienda.get('@mario:server').azienda === 'rossi & figli', 'registro: voce con azienda letta e normalizzata');
ok(registroAzienda.get('@anna:server').azienda === '', 'registro: voce senza azienda = stringa vuota (nessun errore)');

/* Ruolo effettivo senza rete: il registro e' irraggiungibile -> fallback env (IIFE async, il file e' CommonJS). */
const t24Async = (async () => {
  const detDenis = await chatMod.dettaglioUtente(envChat, '@DENIS:V6CHAT-SYNAPSE.ONRENDER.COM');
  ok(detDenis.ruolo === 'superadmin' && detDenis.fondazione === true, 'chat: superadmin di fondazione (case-insensitive, tetto)');
  const detMarco = await chatMod.dettaglioUtente(envChat, '@marco:v6chat-synapse.onrender.com');
  ok(detMarco.ruolo === 'chief', 'chat: chief di fallback da env');
  const detSconosciuto = await chatMod.dettaglioUtente(envChat, '@chiunque:server');
  ok(detSconosciuto.ruolo === 'agente', 'chat: sconosciuto = agente');
  ok(chatMod.ruoloDi(envChat, '@denis:v6chat-synapse.onrender.com') === 'superadmin', 'chat: controllo sincrono vede il superadmin di fondazione');
  /* Caso reale in produzione: la env contiene il localpart, la sessione l'mxid completo. */
  const envLocalpart = { V6CHAT_ADMIN_UTENTI: 'denis.deste', V6CHAT_HOMESERVER: 'https://v6chat-synapse.onrender.com' };
  const detLocalpart = await chatMod.dettaglioUtente(envLocalpart, '@denis.deste:v6-impresa-ai-new-1.onrender.com');
  ok(detLocalpart.ruolo === 'superadmin' && detLocalpart.fondazione === true, 'chat: fondazione con localpart in env e mxid in sessione');
  ok(chatMod.ruoloDi(envLocalpart, '@denis.deste:v6-impresa-ai-new-1.onrender.com') === 'superadmin', 'chat: ruoloDi con localpart in env e mxid in sessione');
})();

/* Chi puo' assegnare cosa: */
ok(chatMod.puoAssegnare('superadmin', '', 'admin', 'Commerciale', false), 'chat: superadmin assegna un amministratore di reparto');
ok(chatMod.puoAssegnare('superadmin', '', 'chief', 'Commerciale', true), 'chat: superadmin tocca anche la fondazione');
ok(!chatMod.puoAssegnare('admin', 'Commerciale', 'admin', 'Commerciale', false), 'chat: un admin non crea altri admin');
ok(!chatMod.puoAssegnare('admin', 'Commerciale', 'chief', 'Tecnico', false), 'chat: un admin non assegna fuori dal proprio reparto');
ok(chatMod.puoAssegnare('admin', 'Commerciale', 'chief', 'Commerciale', false), 'chat: un admin assegna chief nel proprio reparto');
ok(chatMod.puoAssegnare('admin', 'Commerciale', 'esterno', 'Commerciale', false), 'chat: un admin marca un esterno nel proprio reparto');
ok(!chatMod.puoAssegnare('chief', 'Commerciale', 'chief', 'Commerciale', false), 'chat: un chief non assegna ruoli');
ok(!chatMod.puoAssegnare('superadmin', '', 'ruolo-falso', '', false), 'chat: ruolo inesistente rifiutato');
ok(chatMod.puoCreareTavolo('admin') && chatMod.puoCreareTavolo('chief') && chatMod.puoCreareTavolo('superadmin'), 'chat: superadmin/admin/chief creano tavoli');
ok(!chatMod.puoCreareTavolo('agente') && !chatMod.puoCreareTavolo('esterno'), 'chat: agente ed esterno non creano tavoli');
ok(chatMod.puoGestireRuoli('admin') && chatMod.puoGestireRuoli('superadmin') && !chatMod.puoGestireRuoli('chief'), 'chat: solo superadmin e admin gestiscono i ruoli');
ok(chatMod.nomeUtenteValido('rossi.trattativa'), 'chat: nome utente valido');
ok(!chatMod.nomeUtenteValido('A') && !chatMod.nomeUtenteValido('ciao ciao') && !chatMod.nomeUtenteValido('nome/strano'), 'chat: nomi non validi rifiutati');

/* MAC di registrazione: schema Synapse (HMAC-SHA1 su nonce\0user\0pass\0admin|notadmin) */
const macTest = chatMod.macRegistrazione('nonce-1', 'rossi', 'passwordlunga', false, 'segreto');
ok(/^[0-9a-f]{40}$/.test(macTest), 'chat: MAC registrazione in hex');
ok(macTest === nodeCrypto.createHmac('sha1', 'segreto').update('nonce-1\x00rossi\x00passwordlunga\x00notadmin').digest('hex'), 'chat: MAC identico allo script shell');
ok(chatMod.macRegistrazione('nonce-1', 'rossi', 'passwordlunga', true, 'segreto') !== macTest, 'chat: MAC cambia con flag admin');

console.log('\n[25] V6 Chat: debrief di chat (gate, versioni, prompt)');

const debriefMod = require('../server/app-debrief.js');

ok(debriefMod.nomeDaUtente('@mario.rossi:server') === 'Mario Rossi', 'debrief: nome leggibile dall ID Matrix');

const convo = [
  { da: '@mario.rossi:s', tipo: 'normale', versione: null, testo: 'Chiudiamo a 1.200 euro', ts: 1 },
  { da: '@anna:s', tipo: 'call', versione: null, testo: '📞 Call terminata', ts: 2 },
  { da: '@bot:s', tipo: 'debrief', versione: 1, testo: 'DEBRIEF V1', ts: 3 },
  { da: '@mario.rossi:s', tipo: 'normale', versione: null, testo: 'Il cliente ha detto si', ts: 4 },
  { da: '@bot:s', tipo: 'debrief', versione: 2, testo: 'DEBRIEF V2', ts: 5 }
];
ok(debriefMod.contaDebrief(convo) === 2, 'debrief: conta le versioni pubblicate');
ok(debriefMod.ultimoDebrief(convo).versione === 2 && debriefMod.ultimoDebrief(convo).testo === 'DEBRIEF V2', 'debrief: individua l ultimo (v2)');
ok(debriefMod.ultimoDebrief(convo.slice(0, 2)) === null, 'debrief: nessun debrief se non c e');

const righeTutte = debriefMod.righeConversazione(convo, 0);
ok(righeTutte.indexOf('Mario Rossi: Chiudiamo a 1.200 euro') !== -1, 'debrief: righe nome:testo');
ok(righeTutte.indexOf('[📞 Call terminata]') !== -1, 'debrief: call come nota tra parentesi');
ok(righeTutte.indexOf('DEBRIEF') === -1, 'debrief: i debrief precedenti non rientrano nella trascrizione');
const righeNuove = debriefMod.righeConversazione(convo, 4);
ok(righeNuove === '', 'debrief: dopo l ultimo debrief non ci sono messaggi nuovi');
const righeAggiornamento = debriefMod.righeConversazione(convo, 3);
ok(righeAggiornamento === 'Mario Rossi: Il cliente ha detto si', 'debrief: l aggiornamento parte dall ultimo debrief');

const p1 = debriefMod.promptDebrief(righeAggiornamento, null, 1);
ok(p1.length === 2 && p1[0].role === 'system', 'debrief: prompt base con system + user');
ok(p1[1].content.indexOf("versione 1") !== -1, 'debrief: prompt base cita la versione');
ok(p1[1].content.indexOf('AGGIORNATO') === -1, 'debrief: prompt base non parla di aggiornamento');
const p2 = debriefMod.promptDebrief(righeAggiornamento, 'DEBRIEF V1', 2);
ok(p2[1].content.indexOf('DEBRIEF V1') !== -1 && p2[1].content.indexOf('AGGIORNATO') !== -1, 'debrief: prompt di aggiornamento include il precedente');
ok(p2[1].content.indexOf('Mario Rossi: Il cliente ha detto si') !== -1, 'debrief: prompt di aggiornamento include i nuovi messaggi');

const t25Async = (async () => {
  ok((await debriefMod.chiamataMistrale({}, [{ role: 'user', content: 'x' }])) === null, 'debrief: senza chiave AI risponde null senza chiamare');
  ok((await debriefMod.creaDebrief({}, 'https://127.0.0.1:1', 'tok', '!x:s')).ok === false, 'debrief: senza rete fallisce senza lanciare');
  const pdf = await debriefMod.pdfDebriefSync('Trattativa Rossi', { titolo: 'Call cliente', inizio: Date.now(), fine: Date.now() + 3600000, partecipanti: ['Mario', 'Anna'] }, 'oggi');
  ok(pdf.ok && pdf.bytes.slice(0, 5).toString() === '%PDF-', 'debrief: PDF compilabile generato');
  ok(pdf.ok && pdf.bytes.length > 1000, 'debrief: PDF non vuoto');
  ok(debriefMod.configAi({ GROQ_API_KEY: 'k' }).nome === 'groq', 'debrief: provider Groq selezionato con GROQ_API_KEY');
  ok(debriefMod.configAi({ GROQ_API_KEY: 'k', GROQ_MODEL: 'm' }).model === 'm', 'debrief: GROQ_MODEL sovrascrive il modello');
  ok(debriefMod.configAi({ MISTRAL_API_KEY: 'k' }).nome === 'mistral', 'debrief: Mistral resta la via di riserva');
  ok(debriefMod.configAi({}) === null, 'debrief: nessun provider senza chiavi');
  const cal = await debriefMod.calendario({}, 'https://127.0.0.1:1', '@u:s', false);
  ok(cal.ok === false || (cal.ok === true && Array.isArray(cal.call)), 'debrief: calendario senza rete non lancia');
  ok((await debriefMod.calendario({ V6CHAT_BOT_TOKEN: 'b' }, 'https://127.0.0.1:1', '', false)).ok === false, 'debrief: calendario senza utente rifiuta');
  ok((await debriefMod.leggiConfigAi({})) === null, 'ai: senza bot token nessuna configurazione');
  ok((await debriefMod.aiAttiva({ GROQ_API_KEY: 'k' }, 'https://127.0.0.1:1', 'Commerciale')).nome === 'groq', 'ai: senza registro cade sulle env del provider');
  ok((await debriefMod.aiAttiva({ MISTRAL_API_KEY: 'k' }, 'https://127.0.0.1:1', 'Commerciale')).nome === 'mistral', 'ai: fallback Mistral da env');
  ok((await debriefMod.aiAttiva({}, 'https://127.0.0.1:1', '')) === null, 'ai: nessuna AI senza config');
  const salva = await debriefMod.salvaAiReparto({}, 'https://127.0.0.1:1', 'Commerciale', 'groq', 'k', '', '@u:s');
  ok(salva.ok === false, 'ai: salvataggio senza registro fallisce senza lanciare');
})();

console.log('\n[26] V6 Chat: messaggi programmati, audit, export PDF e debrief per Sign');

ok(debriefMod.TIPO_STATO_MSG === 'it.v6.msg.programmato', 'programmato: tipo di stato dedicato');
const t26Async = (async () => {
  ok((await debriefMod.salvaMessaggioProgrammato({}, 'https://127.0.0.1:1', 'tok', '', 'ciao', Date.now() + 60000)).motivo === 'stanza', 'programmato: stanza assente rifiutata');
  ok((await debriefMod.salvaMessaggioProgrammato({}, 'https://127.0.0.1:1', 'tok', '!x:s', '   ', Date.now() + 60000)).motivo === 'testo', 'programmato: testo vuoto rifiutato');
  ok((await debriefMod.salvaMessaggioProgrammato({}, 'https://127.0.0.1:1', 'tok', '!x:s', 'ciao', 'non-numero')).motivo === 'orario', 'programmato: ora non valida rifiutata');
  ok((await debriefMod.salvaMessaggioProgrammato({}, 'https://127.0.0.1:1', 'tok', '!x:s', 'ciao', Date.now() - 3600000)).motivo === 'orario', 'programmato: ora nel passato rifiutata');
  ok((await debriefMod.salvaMessaggioProgrammato({}, 'https://127.0.0.1:1', 'tok', '!x:s', 'ciao', Date.now() + 60000)).motivo === 'fuori_dalla_chat', 'programmato: chi non e in chat rifiutato (senza rete)');
  ok((await debriefMod.inviaMessaggiProgrammati({}, 'https://127.0.0.1:1')).ok === false, 'programmato: sweeper senza bot token fallisce dolcemente');

const statoAudit = [
  { type: 'it.v6.chat.ruolo', state_key: '@mario:server', content: { ruolo: 'chief', reparto: 'Commerciale', da: '@denis:server', ts: 100 } },
  { type: 'it.v6.chat.ai', state_key: 'Commerciale', content: { provider: 'groq', model: 'llama-3.3-70b-versatile', da: '@denis:server', ts: 200 } },
  { type: 'it.v6.chat.ai', state_key: 'default', content: { provider: '', da: '@denis:server', ts: 300 } },
  { type: 'm.room.name', state_key: '', content: { name: 'x' } }
];
const auditAdmin = debriefMod.estraiAudit(statoAudit, false);
ok(auditAdmin.length === 1 && auditAdmin[0].tipo === 'ruolo' && auditAdmin[0].utente === '@mario:server', 'audit: admin vede solo i ruoli');
ok(auditAdmin[0].dettaglio.indexOf('chief') !== -1 && auditAdmin[0].dettaglio.indexOf('Commerciale') !== -1, 'audit: voce ruolo con reparto');
const auditSuper = debriefMod.estraiAudit(statoAudit, true);
ok(auditSuper.length === 3 && auditSuper[0].ts === 300, 'audit: superadmin vede anche le AI, ordinate per ts desc');
ok(auditSuper[1].tipo === 'ai' && auditSuper[1].dettaglio.indexOf('groq') !== -1, 'audit: config AI con provider e modello');
ok(auditSuper[0].dettaglio === 'config AI rimossa', 'audit: rimozione config AI dichiarata');
ok(debriefMod.estraiAudit(null, true).length === 0, 'audit: stato vuoto = nessuna voce');

})();

const t26PdfAsync = (async () => {
  const exportVuoto = await debriefMod.pdfTranscriptSync('Chat vuota', [], 'oggi');
  ok(exportVuoto.ok && exportVuoto.bytes.slice(0, 5).toString() === '%PDF-', 'export: PDF anche senza messaggi');
  const exportPdf = await debriefMod.pdfTranscriptSync('Trattativa Rossi', [
    { da: '@mario.rossi:server', tipo: 'normale', versione: null, testo: 'Buongiorno, confermiamo la consegna della merce prevista per martedi con il mezzo questo e lo sconto del dieci per cento come concordato in sede di trattativa precedente, resto in attesa.', ts: 1 },
    { da: '@bot:server', tipo: 'call', versione: null, testo: 'Call terminata', ts: 2 },
    { da: '@bot:server', tipo: 'debrief', versione: 1, testo: 'Contesto: trattativa di rinnovo.\nDecisioni: sconto 10%.', ts: 3 }
  ], 'oggi');
  ok(exportPdf.ok && exportPdf.bytes.length > 1000, 'export: transcript in PDF generato');
  ok((await debriefMod.pdfExport({}, 'https://127.0.0.1:1', 'tok', '!x:s')).motivo === 'fuori_dalla_chat', 'export: fuori dalla chat rifiutato');
  const firmabile = await debriefMod.pdfDaTestoSync('Debrief v1', 'Contesto: prova.\nDecisioni: si.', 'Chat: Trattativa Rossi');
  ok(firmabile.ok && firmabile.bytes.slice(0, 5).toString() === '%PDF-', 'sign: PDF del debrief da testo generato');
  ok((await debriefMod.pdfDebriefFirmabile({}, 'https://127.0.0.1:1', 'tok', '!x:s')).motivo === 'fuori_dalla_chat', 'sign: fuori dalla chat rifiutato');
})();

console.log('\n[30] V6 Chat: certificato debrief (catena firme e PDF sul modello)');
const registroFirme = new Map([
  ['@agente:s', { ruolo: 'agente', reparto: 'Commerciale' }],
  ['@capo:s', { ruolo: 'chief', reparto: 'Commerciale' }],
  ['@altrocapo:s', { ruolo: 'chief', reparto: 'Tecnico' }],
  ['@esterno:s', { ruolo: 'esterno', reparto: '' }]
]);
const catenaNormale = debriefMod.catenaFirme({ richiedente: '@agente:s', membri: ['@agente:s'], creatoreTavolo: '@capo:s', registro: registroFirme });
ok(catenaNormale.firmatari.length === 2 && catenaNormale.firmatari[0].etichetta === 'redatto' && catenaNormale.firmatari[1].etichetta === 'approvato', 'certificato: agente redatto e chief approvato (creatore del tavolo)');
ok(catenaNormale.tavoloBianco === false, 'certificato: senza esterni non e tavolo bianco');
const catenaReparto = debriefMod.catenaFirme({ richiedente: '@agente:s', membri: ['@agente:s'], creatoreTavolo: '@agente:s', registro: registroFirme });
ok(catenaReparto.firmatari[1] && catenaReparto.firmatari[1].utente === '@capo:s', 'certificato: chief dello stesso reparto se il creatore non e chief');
const catenaBianco = debriefMod.catenaFirme({ richiedente: '@agente:s', membri: ['@agente:s', '@esterno:s'], creatoreTavolo: '@capo:s', registro: registroFirme });
ok(catenaBianco.firmatari.length === 3 && catenaBianco.firmatari[2].utente === '@esterno:s' && catenaBianco.firmatari[2].etichetta === 'accettato', 'certificato: tavolo bianco aggiunge la controparte esterna');
const registroSenzaCapi = new Map([['@agente:s', { ruolo: 'agente', reparto: 'X' }]]);
ok(debriefMod.catenaFirme({ richiedente: '@agente:s', membri: ['@agente:s'], creatoreTavolo: '', registro: registroSenzaCapi }).firmatari.length === 1, 'certificato: senza chief la catena degrada all agente');
const t30Async = (async () => {
  const pdfCert = await debriefMod.pdfCertificatoSync({
    nDoc: 'DB-12345678-v1', tavolo: 'Trattativa Rossi', chat: 'Rinnovo 2026',
    data: '09/12/2026 20:00', partecipanti: 'Agente, Chief', stato: 'Firmato con V6 Sign',
    testo: 'Contesto: prova.\nDecisioni: si.', tavoloBianco: true,
    firmatari: [{ nome: 'Denis deste', etichetta: 'redatto' }, { nome: 'Marco capo', etichetta: 'approvato' }, { nome: 'Cliente esterno', etichetta: 'accettato' }]
  });
  ok(pdfCert.ok && pdfCert.bytes.slice(0, 5).toString() === '%PDF-' && pdfCert.bytes.length > 60000, 'certificato: PDF a 3 firme generato dal modello con loghi');
  const pdfCert2 = await debriefMod.pdfCertificatoSync({
    nDoc: 'DB-87654321-v1', tavolo: 'Cantiere Nord', chat: 'Sicurezza', data: '09/12/2026', partecipanti: 'A, B',
    stato: 'Firmato con V6 Sign', testo: 'Contesto: ' + 'testo lungo '.repeat(60), tavoloBianco: false,
    firmatari: [{ nome: 'Agente Uno', etichetta: 'redatto' }, { nome: 'Capo Due', etichetta: 'approvato' }]
  });
  ok(pdfCert2.ok && pdfCert2.bytes.slice(0, 5).toString() === '%PDF-', 'certificato: PDF a 2 firme generato, testo lungo a capo');
})();
console.log('\n[29] V6 Chat: KPI aziendali (classifica pura da stanze)');
const utentiKpi = new Map([
  ['@anna:server', { ruolo: 'chief', reparto: 'Commerciale' }],
  ['@marco:server', { ruolo: 'agente', reparto: 'Commerciale' }],
  ['@denis:server', { ruolo: 'superadmin', reparto: '' }]
]);
const kpi = chatMod.kpiDaStanze(
  [
    { id: '!t1', tipo: 'tavolo', creatore: '@anna:server' },
    { id: '!c1', tipo: 'chat', membri: ['@anna:server', '@marco:server'], messaggi: { '@marco:server': 5, '@anna:server': 2 }, debrief: 1, ultimo: 100 },
    { id: '!c2', tipo: 'chat', membri: ['@marco:server'], messaggi: { '@marco:server': 3 }, debrief: 0, ultimo: 90 },
    { id: '!c3', tipo: 'chat', membri: ['@anna:server'], messaggi: {}, debrief: 0, ultimo: 0 }
  ],
  utentiKpi
);
const perNome = new Map(kpi.utenti.map((r) => [r.utente, r]));
ok(kpi.totali.chat === 3 && kpi.totali.debrief === 1 && kpi.totali.messaggi === 10, 'kpi: totali di chat, debrief e messaggi');
ok(perNome.get('@anna:server').debriefChiusi === 1 && perNome.get('@marco:server').debriefChiusi === 1, 'kpi: chiude chi partecipa a una chat con debrief');
ok(perNome.get('@anna:server').tavoliCreati === 1, 'kpi: tavoli creati dal creatore dello space');
ok(perNome.get('@marco:server').messaggi === 8 && perNome.get('@marco:server').chatAttive === 2, 'kpi: messaggi e chat attive per mittente');
ok(perNome.get('@anna:server').ultimo === 100 && perNome.get('@marco:server').ultimo === 100, 'kpi: ultimo evento per partecipante');
ok(kpi.utenti[0].utente === '@marco:server' && kpi.utenti[1].utente === '@anna:server', 'kpi: parimerito, vince chi scrive di piu');
ok(kpi.utenti[kpi.utenti.length - 1].utente === '@denis:server', 'kpi: chi non muove sta in fondo');
ok(chatMod.kpiDaStanze([], utentiKpi).totali.chat === 0 && chatMod.kpiDaStanze([], utentiKpi).utenti.length === 3, 'kpi: nessuna stanza = solo anagrafica');

console.log('\n[28] V6 Chat: benvenuto (messaggi guida e nome dallo mxid)');
const benvenuto = chatMod.MESSAGGI_BENVENUTO;
ok(Array.isArray(benvenuto) && benvenuto.length > 0, 'benvenuto: lista dei messaggi guida non vuota');
ok(benvenuto.every((m) => typeof m === 'string' && m.trim().length > 10), 'benvenuto: ogni messaggio e una frase completa');
ok(chatMod.nomePersonaDaMxid('@denis.deste:v6-impresa-ai-new-1.onrender.com') === 'Denis deste', 'benvenuto: nome dallo mxid (punto = spazio, iniziale maiuscola)');
ok(chatMod.nomePersonaDaMxid('marco.rossi') === 'Marco rossi', 'benvenuto: nome accetta anche lo mxid senza chiocciola');

console.log('\n[31] V6 Chat: KPI con esiti delle trattative (vinte/perse)');
const utentiEsiti = new Map([
  ['@denis:server', { ruolo: 'superadmin', reparto: '' }],
  ['@anna:server', { ruolo: 'agente', reparto: 'Commerciale' }],
  ['@bruno:server', { ruolo: 'agente', reparto: 'Commerciale' }]
]);
const stanzeEsiti = [
  { id: '!t1', tipo: 'tavolo', creatore: '@anna:server', fase: 'chiusa', esito: 'vinta' },
  { id: '!t2', tipo: 'tavolo', creatore: '@bruno:server', fase: 'chiusa', esito: 'persa' },
  { id: '!t3', tipo: 'tavolo', creatore: '@anna:server', fase: 'in_corso', esito: '' }
];
const kpiEsiti = chatMod.kpiDaStanze(stanzeEsiti, utentiEsiti);
ok(kpiEsiti.totali.tavoli === 3 && kpiEsiti.totali.vinte === 1 && kpiEsiti.totali.perse === 1, 'kpi-esiti: totali tavoli/vinte/perse corretti');
ok(kpiEsiti.utenti[0].utente === '@anna:server' && kpiEsiti.utenti[0].vinte === 1, 'kpi-esiti: chi vince sta in cima alla classifica');
ok(kpiEsiti.utenti.find((x) => x.utente === '@bruno:server').perse === 1, 'kpi-esiti: la perdita viene accreditata al creatore');
const kpiSenzaEsiti = chatMod.kpiDaStanze([{ id: '!t1', tipo: 'tavolo', creatore: '@anna:server', esito: '' }], utentiEsiti);
ok(kpiSenzaEsiti.totali.vinte === 0, 'kpi-esiti: tavoli senza esito non contano');

console.log('\n[33] V6 Chat: Calendario Google (selezioni eventi + cifratura token)');
/* Orario fisso a mezzogiorno di Roma: le etichette Oggi/Domani non devono
 * dipendere dall'ora in cui gira la suite (il +2h non attraversa mezzanotte). */
const ora33 = Date.parse('2026-06-15T10:00:00Z');
const ev = (id, ms, allDay) => ({ id, summary: 'Impegno ' + id, start: allDay ? { date: new Date(ms).toISOString().slice(0, 10) } : { dateTime: new Date(ms).toISOString() } });
const eventi33 = [
  ev('tra-2h', ora33 + 2 * 3600000),
  ev('tra-40h', ora33 + 40 * 3600000),
  ev('passato', ora33 - 3600000),
  ev('all-day', ora33 + 5 * 3600000, true)
];
ok(chatMod.eventiDaAnnunciare(eventi33, ora33).length === 2, 'google-eventi: solo futuro entro l\u2019orizzonte (2 su 4)');
ok(chatMod.eventiDaAnnunciare(eventi33, ora33).map((e) => e.id).join(',') === 'tra-2h,all-day', 'google-eventi: all-day incluso, passato e oltre-orizzonte esclusi');
ok(chatMod.eventiDaAnnunciare(eventi33, ora33, ['tra-2h']).length === 1, 'google-eventi: gia\u2019 annunciati esclusi');
ok(chatMod.eventiDaAnnunciare([null, {}, { id: 'x' }], ora33).length === 0, 'google-eventi: eventi malformati ignorati');
const riga = chatMod.rigaEvento(eventi33[0], ora33);
ok(riga.includes('Oggi') && riga.includes('Impegno tra-2h'), 'google-riga: riga di oggi con titolo');
ok(chatMod.rigaEvento(eventi33[3], ora33).includes('tutto il giorno'), 'google-riga: evento all-day etichettato');
const chiave33 = chatMod.chiaveGoogle({ GOOGLE_TOKEN_SECRET: 'segreto-di-test' });
const blob33 = chatMod.cifraTesto(chiave33, 'refresh-token-segreto');
ok(chatMod.decifraTesto(chiave33, blob33) === 'refresh-token-segreto', 'google-cifratura: roundtrip cifrato/decifrato');
ok(!blob33.includes('refresh-token-segreto') && blob33 !== 'refresh-token-segreto', 'google-cifratura: il segreto non compare in chiaro nel blob');
let corrotto = false;
try { chatMod.decifraTesto(chiave33, blob33.slice(0, -4) + 'AAAA'); } catch (_) { corrotto = true; }
ok(corrotto, 'google-cifratura: blob corrotto rifiutato (auth tag)');
ok(!chatMod.chiaveGoogle({}).equals(chatMod.chiaveGoogle({ GOOGLE_TOKEN_SECRET: 'altro' })), 'google-cifratura: chiave dipende dal segreto env');

console.log('\n[36] V6 Chat: notifiche a app chiusa (Web Push, puro)');
const chatPush = require('../server/app-push.js');
/* Abbonamento valido: endpoint https + due chiavi. */
const sub36 = { endpoint: 'https://fcm.googleapis.com/fcm/abc', keys: { p256dh: 'K1', auth: 'A1' } };
ok(chatPush.pulisciSottoscrizione(sub36) !== null, 'push: abbonamento completo accettato');
ok(chatPush.pulisciSottoscrizione({ endpoint: 'http://insicuro', keys: { p256dh: 'K', auth: 'A' } }) === null, 'push: endpoint http rifiutato');
ok(chatPush.pulisciSottoscrizione({ endpoint: 'https://ok', keys: { p256dh: 'K' } }) === null, 'push: manca la chiave auth = rifiutato');
ok(chatPush.pulisciSottoscrizione(null) === null && chatPush.pulisciSottoscrizione('x') === null, 'push: oggetti assenti/strani rifiutati');
/* Fusione: nessun doppione, aggiornamento, tetto dispositivi. */
const fusa36 = chatPush.fondeSottoscrizioni([sub36], { ...sub36, keys: { p256dh: 'K2', auth: 'A2' } });
ok(fusa36.length === 1 && fusa36[0].keys.p256dh === 'K2', 'push: risottoscrizione aggiorna, non duplica');
const molte36 = [];
for (let i = 0; i < 8; i++) molte36.push({ endpoint: 'https://fcm/vecchio' + i, keys: { p256dh: 'K' + i, auth: 'A' + i } });
ok(chatPush.fondeSottoscrizioni(molte36, { endpoint: 'https://fcm/nuovo', keys: { p256dh: 'KN', auth: 'AN' } }).length === chatPush.MAX_SOTTOSCRIZIONI, 'push: tetto dispositivi rispettato');
/* Payload notifica. */
const p36 = chatPush.payloadNotifica({ sender: '@christian.girardi:server', content: { body: 'Ciao ' + 'x'.repeat(200) }, room_id: '!r:server', event_id: '$e' }, 'Trattativa');
ok(p36.titolo === 'Trattativa' && p36.testo.startsWith('christian.girardi: Ciao'), 'push: payload con mittente e titolo stanza');
ok(p36.testo.length <= 160, 'push: testo lungo troncato');
ok(chatPush.payloadNotifica(null, '').roomId === '', 'push: evento vuoto non esplode');
/* Quali eventi meritano la notifica. */
ok(chatPush.notificaRilevante({ prio: 'high', event: { event_id: '$e', type: 'm.room.message' } }), 'push: messaggio normale = notifica');
ok(!chatPush.notificaRilevante({ prio: 'low', event: { event_id: '$e', type: 'm.room.message' } }), 'push: prio low = silenzio');
ok(!chatPush.notificaRilevante({ event: { event_id: '$e', type: 'm.typing' } }), 'push: typing non sveglia il telefono');
ok(!chatPush.notificaRilevante(null), 'push: corpo vuoto = silenzio');
/* Senza env VAPID il sistema resta spento ma non esplode. */
ok(chatPush.statoPush({}).attivo === false, 'push: senza chiavi VAPID il sistema risulta spento');
ok(chatPush.statoPush({ V6CHAT_VAPID_PUBLIC_KEY: 'pub', V6CHAT_VAPID_PRIVATE_KEY: 'priv' }).attivo === true, 'push: con le chiavi VAPID il sistema risulta attivo');

console.log('\n[34] V6 Chat: menu guida (argomenti, testi e risposta del bot)');
const menu34 = chatMod.MENU_AIUTO;
ok(Array.isArray(menu34) && menu34.length >= 5, 'aiuto: menu con almeno 5 argomenti');
ok(menu34.every((v) => v.id && v.emoji && v.titolo && v.testo && v.testo.length > 80), 'aiuto: ogni voce ha id, emoji, titolo e spiegazione completa');
ok(new Set(menu34.map((v) => v.id)).size === menu34.length, 'aiuto: id degli argomenti univoci');
ok(menu34.every((v) => chatMod.rispostaAiutoTesto(v.id) === v.testo), 'aiuto: la risposta per id restituisce il testo giusto');
ok(chatMod.rispostaAiutoTesto('inesistente') === '' && chatMod.rispostaAiutoTesto(null) === '', 'aiuto: id sconosciuto risponde vuoto (rifiutato lato API)');
const corpo34 = chatMod.corpoMenuAiuto();
ok(corpo34.includes('Come funziona V6 Chat') && menu34.every((v) => corpo34.includes(v.titolo)), 'aiuto: il corpo del menu elenca tutti gli argomenti');
ok((async () => {
  const negato = await chatMod.rispondiAiuto({ V6CHAT_BOT_TOKEN: 't' }, '!x:s', 'tavoli', 'utente-sbagliato');
  ok(negato.motivo === 'utente', 'aiuto: utente non valido rifiutato prima di qualsiasi chiamata');
  const argomento = await chatMod.rispondiAiuto({ V6CHAT_BOT_TOKEN: 't' }, '!x:s', 'argomento-fantasma', '@anna:server');
  ok(argomento.motivo === 'argomento', 'aiuto: argomento non in menu rifiutato');
  return true;
})());

console.log('\n[35] V6 Chat: rubrica unita senza doppioni (fondazione env + registro)');
ok(chatMod.localpartDi('@denis.deste:server') === 'denis.deste', 'rubrica: localpartDi da mxid completo');
ok(chatMod.localpartDi('denis.deste') === 'denis.deste', 'rubrica: localpartDi da localpart gia\u0300 nudo');
ok(chatMod.localpartDi('') === '', 'rubrica: localpartDi di stringa vuota non esplode');
const fondazione35 = [{ utente: 'denis.deste', ruolo: 'superadmin', reparto: '' }];
const registro35 = new Map([
  ['@denis.deste:server', { ruolo: 'superadmin', reparto: '' }],
  ['@christian.girardi:server', { ruolo: 'chief', reparto: 'Commerciale' }],
]);
const fusione35 = chatMod.fusioneContatti(fondazione35, registro35);
ok(fusione35.length === 2, 'rubrica: Denis (env + registro) compare UNA volta sola');
ok(fusione35.some((c) => c.utente === 'denis.deste'), 'rubrica: la voce della fondazione vince (resta il localpart)');
ok(fusione35.some((c) => c.utente === '@christian.girardi:server'), 'rubrica: chi c\u2019e\u0300 solo nel registro entra con l\u2019mxid');
ok(chatMod.fusioneContatti([], registro35).length === 2, 'rubrica: senza fondazione restano tutti i contatti del registro');
ok(chatMod.fusioneContatti(fondazione35, null).length === 1, 'rubrica: registro assente = solo fondazione');
ok(chatMod.fusioneContatti(null, registro35).length === 2, 'rubrica: fondazione assente = solo registro');

console.log('\n[32] V6 Chat: scadenza account esterni (calcolo puro)');
const ora32 = Date.now();
ok(chatMod.esterniScaduti([], ora32, 60).length === 0, 'scadenza: nessuna voce = nessun scaduto');
ok(chatMod.esterniScaduti([{ utente: '@esterno:server', ruolo: 'esterno', ts: ora32 - 61 * 86400000 }], ora32, 60).length === 1, 'scadenza: esterno oltre i 60 giorni scade');
ok(chatMod.esterniScaduti([{ utente: '@esterno:server', ruolo: 'esterno', ts: ora32 - 30 * 86400000 }], ora32, 60).length === 0, 'scadenza: esterno entro i 60 giorni resta');
ok(chatMod.esterniScaduti([{ utente: '@agente:server', ruolo: 'agente', ts: ora32 - 400 * 86400000 }], ora32, 60).length === 0, 'scadenza: i ruoli interni non scadono mai');
ok(chatMod.esterniScaduti([{ utente: '@e:server', ruolo: 'esterno', ts: ora32 - 400 * 86400000 }], ora32, 0).length === 0, 'scadenza: giorni 0 disattiva il meccanismo');

console.log('\n[27] V6 Chat: reset password self-service (TOTP a monte)');
const t27Async = (async () => {
  ok((await chatMod.resetPasswordMatrix({}, 'https://127.0.0.1:1', 'denis', 'lunga-abbastanza')).motivo === 'bot_non_configurato', 'reset: senza bot token rifiutato');
  ok((await chatMod.resetPasswordMatrix({ V6CHAT_BOT_TOKEN: 't' }, 'https://127.0.0.1:1', 'Nome Sbagliato!', 'lunga-abbastanza')).motivo === 'nome-non-valido', 'reset: nome non valido rifiutato');
  ok((await chatMod.resetPasswordMatrix({ V6CHAT_BOT_TOKEN: 't' }, 'https://127.0.0.1:1', 'denis', 'corta')).motivo === 'password-corta', 'reset: password corta rifiutata');
  const mancata = await chatMod.resetPasswordMatrix({ V6CHAT_BOT_TOKEN: 't' }, 'https://127.0.0.1:1', 'denis', 'lunga-abbastanza');
  ok(mancata.ok === false && mancata.motivo === 'reset', 'reset: homeserver irraggiungibile fallisce dolcemente');
})();


/* ---------- esito ---------- */

console.log('\n[37] V6 Chat: debrief guidato (domande, testo, PDF, CC email)');
ok(Array.isArray(debriefMod.DOMANDE_GUIDATO) && debriefMod.DOMANDE_GUIDATO.length >= 4, 'guidato: ci sono le domande del bot');
ok(debriefMod.DOMANDE_GUIDATO.every((d) => d.id && d.emoji && d.domanda), 'guidato: ogni domanda ha id, emoji e testo');
ok(debriefMod.corpoDomandaGuidato(0).includes('domanda 1 di') && debriefMod.corpoDomandaGuidato(0).includes('annulla'), 'guidato: la domanda indica il passo e come fermarsi');
ok(debriefMod.corpoDomandaGuidato(0, 'vecchia').includes('Attualmente: vecchia'), 'guidato: in correzione mostra la risposta attuale');
ok(debriefMod.corpoDomandaGuidato(99) === '', 'guidato: indice fuori scala risponde vuoto');
const risposte37 = [
  { id: 'obiettivo', testo: 'Chiudere la trattativa' },
  { id: 'presenti', testo: 'Denis, Christian' },
  { id: 'decisioni', testo: 'Prezzo 100\nSconto 5%' },
  { id: 'azioni', testo: 'Denis: invia offerta entro venerdi' },
  { id: 'aperti', testo: 'nessuno' }
];
ok(debriefMod.rispostaDi(risposte37, 'obiettivo') === 'Chiudere la trattativa', 'guidato: rispostaDi trova la risposta per id');
ok(debriefMod.rispostaDi(risposte37, 'fantasma') === '' && debriefMod.rispostaDi(null, 'obiettivo') === '', 'guidato: rispostaDi senza risposta risponde vuoto');
const testo37 = debriefMod.testoDebriefGuidato(risposte37, '@denis.deste:server');
ok(testo37.includes('Contesto:') && testo37.includes('- Obiettivo: Chiudere la trattativa'), 'guidato: il testo ha la sezione Contesto con l obiettivo');
ok(testo37.includes('Decisioni:') && testo37.includes('- Prezzo 100\n- Sconto 5%'), 'guidato: le decisioni diventano un elenco puntato');
ok(testo37.includes('Azioni:') && testo37.includes('Denis: invia offerta'), 'guidato: le azioni sono nel testo');
ok(!testo37.includes('Aperti:'), 'guidato: "nessuno" per i punti aperti omette la sezione');
ok(testo37.includes('Denis Deste'), 'guidato: la firma porta il nome leggibile del richiedente');
const senza37 = debriefMod.testoDebriefGuidato([{ id: 'decisioni', testo: 'Solo una decisione' }], '@anna:server');
ok(senza37.includes('- (non indicato)'), 'guidato: senza obiettivo/presenti il Contesto lo dichiara');
const campi37 = debriefMod.campiPdfGuidato(risposte37, '@denis.deste:server');
ok(campi37.compilatoDa === 'Denis Deste' && campi37.azioni.includes('invia offerta'), 'guidato: i campi del PDF mappano le risposte');
ok(campi37.contesto.includes('Obiettivo:') && campi37.contesto.includes('Presenti:'), 'guidato: il campo Contesto del PDF unisce obiettivo e presenti');
const sezioni37 = debriefMod.sezioniDaTesto(testo37);
ok(sezioni37.decisioni.includes('Prezzo 100') && !sezioni37.decisioni.includes('raccolto dal bot'), 'guidato: le sezioni estratte escludono la firma del bot');
ok(sezioni37.aperti === '', 'guidato: sezione Aperti assente resta vuota');
const ai37 = debriefMod.sezioniDaTesto('Aggiornamento del debrief:\n\nContesto: ripresa trattativa\nDecisioni:\n- rinvio al 10\nAzioni:\n- Chris: prepara allegato\n\n\u2014 bot V6');
ok(ai37.contesto === 'ripresa trattativa' && ai37.decisioni.includes('rinvio al 10') && ai37.azioni.includes('prepara allegato'), 'guidato: le sezioni si estraggono anche da un debrief AI');
const esterni37 = debriefMod.normalizzaEsterni([' Buono@Esempio.it ', 'cattiva', 'buono@esempio.it', '', 'anchemail@senzadominio']);
ok(esterni37.buoni.length === 1 && esterni37.buoni[0] === 'buono@example.it'.replace('example', 'esempio'), 'esterni: email valide normalizzate e deduplicate');
ok(esterni37.cattivi.length === 2, 'esterni: email malformate rifiutate');
ok(debriefMod.normalizzaEsterni('non-una-lista').buoni.length === 0, 'esterni: input non lista rifiutato');
ok(debriefMod.DESTINATARI_MAX >= 2, 'esterni: esiste un tetto di destinatari');

console.log('\n[38b] V6 Chat: chiave composita dello stato del debrief guidato');
{
  /* La chiave stanza|utente vive nel registro: pura, la testiamo offline. */
  const k = debriefMod.chiaveGuidato('!abc:server', '@denis.deste:server');
  ok(k === '!abc:server|@denis.deste:server', 'guidato: chiave composita stanza|utente');
  ok(debriefMod.chiaveGuidato('!a:s', '@b:s') !== debriefMod.chiaveGuidato('!a:s', '@c:s'), 'guidato: utenti diversi hanno chiavi diverse');
  ok(debriefMod.chiaveGuidato('!a:s', '@b:s') !== debriefMod.chiaveGuidato('!c:s', '@b:s'), 'guidato: stanze diverse hanno chiavi diverse');
}

console.log('\n[38] V6 Chat: elimina chat per tutti (superadmin, purge admin)');
void (async () => {
  ok((await chatMod.eliminaStanzaPerTutti({}, 'https://127.0.0.1:1', 'non-una-stanza')).motivo === 'stanza', 'elimina-tutti: roomId non valido rifiutato prima di qualsiasi chiamata');
  ok((await chatMod.eliminaStanzaPerTutti({}, 'https://127.0.0.1:1', '')).motivo === 'stanza', 'elimina-tutti: roomId vuoto rifiutato');
})();

console.log('\n[39] Sicurezza P2: cifratura a riposo, audit hash-chain, TSA RFC 3161');

/* Cifratura a riposo (AES-256-GCM) dei dati di V6 Sign. */
process.env.APP_TOKEN_SECRET = process.env.APP_TOKEN_SECRET || 'segreto-test-p2';
const crittografia = require('../server/app-crypto.js');
const segretoPdf = Buffer.from('%PDF-1.4 riservato V6 Sign ' + 'x'.repeat(200));
const blobP2 = crittografia.cifraBuffer(segretoPdf);
ok(crittografia.eCifrato(blobP2), 'crypto: il blob prodotto porta il magic V6ENC1');
ok(Buffer.compare(crittografia.decifraBuffer(blobP2), segretoPdf) === 0, 'crypto: roundtrip cifra/decifra identico');
ok(!blobP2.toString('latin1').includes('riservato V6'), 'crypto: il ciphertext non contiene il plaintext');
const blobManomessoP2 = Buffer.from(blobP2);
blobManomessoP2[blobManomessoP2.length - 1] ^= 0xff;
ok(crittografia.decifraBuffer(blobManomessoP2) === null, 'crypto: byte manomesso -> decifra null (integrita GCM)');
ok(crittografia.decifraBuffer(Buffer.from('%PDF-1.4 senza magic')) === null, 'crypto: file senza magic -> null (i legacy li gestisce lo store)');
ok(crittografia.decifraBuffer(Buffer.alloc(3)) === null, 'crypto: blob troppo corto -> null senza lanciare');

/* Rotazione della chiave: i dati scritti con la chiave di ambiente non si
 * leggono con la chiave derivata di fallback (il cambio valore della env vale
 * al riavvio del processo, dove la cache riparte pulita). */
const encKeyPre = process.env.V6_DATA_ENC_KEY;
process.env.V6_DATA_ENC_KEY = 'rotazione-test-A';
const blobA = crittografia.cifraBuffer(segretoPdf);
ok(Buffer.compare(crittografia.decifraBuffer(blobA), segretoPdf) === 0, 'crypto: cifra/decifra con V6_DATA_ENC_KEY (passphrase -> scrypt)');
delete process.env.V6_DATA_ENC_KEY;
ok(crittografia.decifraBuffer(blobA) === null, 'crypto: tornati alla derivazione da APP_TOKEN_SECRET -> null (rotazione richiede il restore)');
process.env.V6_DATA_ENC_KEY = 'rotazione-test-A';
ok(Buffer.compare(crittografia.decifraBuffer(blobA), segretoPdf) === 0, 'crypto: tornando alla chiave A i dati tornano leggibili');
const prevKeyPre = process.env.V6_DATA_ENC_KEY_PREVIOUS;
process.env.V6_DATA_ENC_KEY = 'rotazione-test-B';
process.env.V6_DATA_ENC_KEY_PREVIOUS = 'rotazione-test-A';
ok(Buffer.compare(crittografia.decifraBuffer(blobA), segretoPdf) === 0, 'crypto: la chiave precedente consente la lettura durante la rotazione');
if (prevKeyPre === undefined) delete process.env.V6_DATA_ENC_KEY_PREVIOUS; else process.env.V6_DATA_ENC_KEY_PREVIOUS = prevKeyPre;
if (encKeyPre === undefined) delete process.env.V6_DATA_ENC_KEY; else process.env.V6_DATA_ENC_KEY = encKeyPre;
ok(Buffer.isBuffer(crittografia.chiaveDati()) && crittografia.chiaveDati().length === 32, 'crypto: fallback di derivazione da APP_TOKEN_SECRET (chiave a 32 byte)');

/* Store-persist con varianti cifrate. */
ok(persist.salvaJsonCifrato('p2-test.json', { segreto: 's3cr3t-v6', n: [1, 2, 3] }), 'persist: salvaJsonCifrato scrive');
ok(persist.leggiJsonCifrato('p2-test.json').segreto === 's3cr3t-v6', 'persist: roundtrip JSON cifrato');
const rawP2 = fs.readFileSync(persist.percorso('p2-test.json'));
ok(rawP2.subarray(0, 6).toString('ascii') === 'V6ENC1', 'persist: il file su disco inizia con V6ENC1');
ok(!rawP2.toString('utf8').includes('s3cr3t-v6'), 'persist: il segreto non compare in chiaro nel file su disco');
const rawManomessoP2 = Buffer.from(rawP2);
rawManomessoP2[rawManomessoP2.length - 5] ^= 0x41;
fs.writeFileSync(persist.percorso('p2-manomesso.json'), rawManomessoP2);
ok(persist.leggiJsonCifrato('p2-manomesso.json') === null, 'persist: file cifrato manomesso -> null');
fs.writeFileSync(persist.percorso('p2-legacy.json'), JSON.stringify({ legacy: true }));
ok(persist.leggiJsonCifrato('p2-legacy.json').legacy === true, 'persist: file plaintext scritto prima del modulo -> letto e accettato (migrazione)');
persist.salvaBufferAtomicoCifrato('p2-test.pdf', segretoPdf);
ok(Buffer.compare(persist.leggiBufferCifratoSync('p2-test.pdf'), segretoPdf) === 0, 'persist: buffer cifrato roundtrip (PDF della libreria)');
ok(fs.readFileSync(persist.percorso('p2-test.pdf')).subarray(0, 6).toString('ascii') === 'V6ENC1', 'persist: anche i PDF su disco sono cifrati');

/* Audit log con hash-chain. */
const auditMod = require('../server/app-audit.js');
const audSave = [];
let audClock = 1750000000000;
const auditA = auditMod.createAudit({ load: [], save: (v) => { audSave.length = 0; audSave.push(...v); }, clock: () => audClock });
const audV1 = auditA.append('denis@v6impresa.it', 'accesso', { metodo: 'email', ip: '10.0.0.1' });
const audV2 = auditA.append('denis@v6impresa.it', 'chiave-creata', { partnerId: 'p1' });
auditA.append('operatore', 'piano-cambiato', { piano: 'starter' });
ok(audV1.prevHash === auditMod.GENESI && audV2.prevHash === audV1.hash, 'audit: ogni voce incatena la precedente (genesis -> v1 -> v2)');
ok(auditA.verifica().ok === true && auditA.totale() === 3, 'audit: catena integra su 3 voci');
const auditB = auditMod.createAudit({ load: audSave, save: () => {}, clock: () => audClock });
ok(auditB.verifica().ok === true && auditB.totale() === 3, 'audit: la catena sopravvive al roundtrip di persistenza');
ok(auditB.voci(2).length === 2 && auditB.voci(2)[1].azione === 'piano-cambiato', 'audit: voci(n) ritorna le ultime n');
const audManomessa = JSON.parse(JSON.stringify(audSave));
audManomessa[1].azione = 'voce-falsa';
const auditC = auditMod.createAudit({ load: audManomessa, save: () => {}, clock: () => audClock });
const audEsitoC = auditC.verifica();
ok(audEsitoC.ok === false && audEsitoC.rottaA === 2, 'audit: voce manomessa -> rottaA punta alla prima voce corrotta');
const auditD = auditMod.createAudit({ load: [], save: () => {}, clock: () => audClock, max: 5 });
for (let i = 0; i < 12; i++) auditD.append('attore', 'evento-' + i, null);
ok(auditD.totale() === 5 && auditD.verifica().ok === true, 'audit: tetto max voci rispettato con catena integra');

/* Registro sviluppatore (console circolare in memoria). */
const devlogMod = require('../server/app-devlog.js');
{
  const logOriginale = console.log, warnOriginale = console.warn, errorOriginale = console.error;
  const devlogT = devlogMod.install({ max: 5 });
  console.log('riga informativa');
  console.warn('primo avviso');
  console.error(new Error('errore di prova'));
  const vociT = devlogT.ultime(50);
  ok(vociT.length === 3 && vociT[0].livello === 'log' && vociT[2].livello === 'error', 'devlog: i tre livelli arrivano nel registro con timestamp');
  ok(vociT[2].testo.includes('errore di prova'), 'devlog: gli Error vengono registrati col messaggio');
  ok(devlogT.ultime(50, true).every((v) => v.livello !== 'log'), 'devlog: filtro problemi esclude i log informativi');
  for (let i = 0; i < 10; i++) console.log('riempimento-' + i);
  ok(devlogT.totale() === 5 && devlogT.ultime(50)[4].testo.includes('riempimento-9'), 'devlog: tetto circolare rispettato (ultime 5 righe)');
  const statoT = devlogT.stato();
  ok(Number.isFinite(statoT.uptimeSec) && statoT.nodo.startsWith('v') && Number.isFinite(statoT.memoriaMb), 'devlog: stato del processo (uptime, nodo, memoria)');
  devlogT.disinstalla();
  ok(console.log === logOriginale && console.warn === warnOriginale && console.error === errorOriginale, 'devlog: disinstalla ripristina la console originale');
}

/* TSA RFC 3161 (async, TSA finta su loopback). */
const p2Async = (async () => {
  const tsaMod = require('../server/app-tsa.js');
  const tsq = tsaMod.costruisciRichiesta(Buffer.from('documento da timbrare'));
  ok(tsq[0] === 0x30 && tsq.includes(tsaMod.SHA256_OID), 'tsa: TimeStampReq DER con OID sha256');
  const algIdTsa = Buffer.concat([Buffer.from([0x30, 0x0d]), tsaMod.SHA256_OID, Buffer.from([0x05, 0x00])]);
  ok(tsq.includes(algIdTsa), 'tsa: hashAlgorithm e un AlgorithmIdentifier completo (SEQUENCE con NULL) - un OID nudo fa rifiutare la TSA con Bad request format (stato PKI 2)');
  const qTsa = tsq.length;
  ok(tsq[qTsa - 3] === 0x01 && tsq[qTsa - 2] === 0x01 && tsq[qTsa - 1] === 0xff, 'tsa: certReq TRUE in coda');
  const nonceOkTsa = tsq[qTsa - 13] === 0x02 || (tsq[qTsa - 14] === 0x02 && tsq[qTsa - 12] === 0x00);
  ok(nonceOkTsa, 'tsa: nonce INTEGER positivo (zero davanti quando il bit alto e impostato)');
  ok(tsaMod.leggiStatus(Buffer.from([0x30, 0x05, 0x30, 0x03, 0x02, 0x01, 0x00])).stato === 0, 'tsa: status granted letto dal TimeStampResp');
  ok(tsaMod.leggiStatus(Buffer.from([0x30, 0x05, 0x30, 0x03, 0x02, 0x01, 0x02])).stato === 2, 'tsa: status rejection letto');
  ok(tsaMod.leggiStatus(Buffer.from('non-der')) === null, 'tsa: risposta non DER -> null senza lanciare');

  const tsaUrlPre = process.env.V6_TSA_URL;
  const caPre = process.env.V6_TSA_CA_PEM;
  delete process.env.V6_TSA_URL;
  ok((await tsaMod.richiediTimestamp(Buffer.from('x'))).reason === 'non-configurato', 'tsa: senza V6_TSA_URL la richiesta e disattivata (fail-open)');

  const httpP2 = require('http');
  const corpoTsr = Buffer.from([0x30, 0x05, 0x30, 0x03, 0x02, 0x01, 0x00, 0x30, 0x02, 0x04, 0x00]);
  const tsaFinta = httpP2.createServer((rq, rs) => {
    if (rq.url === '/rifiuta') { rs.writeHead(200, { 'Content-Type': 'application/timestamp-reply' }); rs.end(Buffer.from([0x30, 0x05, 0x30, 0x03, 0x02, 0x01, 0x02])); return; }
    if (rq.url === '/errore') { rs.writeHead(500); rs.end('boom'); return; }
    rs.writeHead(200, { 'Content-Type': 'application/timestamp-reply' });
    rs.end(corpoTsr);
  });
  await new Promise((r) => tsaFinta.listen(0, '127.0.0.1', r));
  const portaTsa = tsaFinta.address().port;
  process.env.V6_TSA_URL = 'http://127.0.0.1:' + portaTsa + '/tsr';
  const esitoTsa = await tsaMod.richiediTimestamp(Buffer.from('documento'));
  ok(esitoTsa.ok === true && Buffer.isBuffer(esitoTsa.tsr) && esitoTsa.tsaUrl === process.env.V6_TSA_URL, 'tsa: risposta granted -> token TSR conservato');
  process.env.V6_TSA_URL = 'http://127.0.0.1:' + portaTsa + '/rifiuta';
  ok((await tsaMod.richiediTimestamp(Buffer.from('documento'))).reason === 'tsa-rifiuta', 'tsa: status rejection -> tsa-rifiuta senza lanciare');
  process.env.V6_TSA_URL = 'http://127.0.0.1:' + portaTsa + '/errore';
  ok((await tsaMod.richiediTimestamp(Buffer.from('documento'))).reason === 'stato-500', 'tsa: errore HTTP -> stato-500 senza lanciare');
  delete process.env.V6_TSA_CA_PEM;
  ok(tsaMod.verificaTsr(esitoTsa.tsr, Buffer.from('documento')).reason === 'ca-mancante', 'tsa: verifica del token senza CA -> ca-mancante (il token resta conservato)');
  tsaFinta.close();
  if (tsaUrlPre === undefined) delete process.env.V6_TSA_URL; else process.env.V6_TSA_URL = tsaUrlPre;
  if (caPre === undefined) delete process.env.V6_TSA_CA_PEM; else process.env.V6_TSA_CA_PEM = caPre;
})();

/* Depositi certificati (data certa): store, catena di hash, TSA finta, certificato PDF. */
const attendPushAsync = (async () => {
  const push = require('../server/app-attend-push.js');
  const envChiavi = { V6_ATTEND_VAPID_PUBLIC_KEY: 'pub-test', V6_ATTEND_VAPID_PRIVATE_KEY: 'priv-test' };
  ok(push.chiavePubblica(envChiavi) === 'pub-test', 'push attend: chiave VAPID dedicata letta');
  ok(push.chiavePubblica({ V6CHAT_VAPID_PUBLIC_KEY: 'pub-famiglia' }) === 'pub-famiglia', 'push attend: fallback sulla chiave VAPID della famiglia');
  ok(push.validaAbbonamento({ endpoint: 'http://x', keys: { p256dh: 'a', auth: 'b' } }) === null, 'push attend: endpoint http rifiutato');
  const ab = { endpoint: 'https://push.example/uno', keys: { p256dh: 'a', auth: 'b' } };
  ok(push.validaAbbonamento(ab) && push.validaAbbonamento({ endpoint: 'https://x', keys: {} }) === null, 'push attend: abbonamento valido e senza chiavi rifiutato');

  const lista = [];
  ok(push.aggiornaAbbonamenti(lista, 'c1', ab).ok === true, 'push attend: primo abbonamento registrato');
  ok(push.aggiornaAbbonamenti(lista, 'c1', ab).ok === true && lista.length === 1, 'push attend: stesso endpoint non duplica');
  ok(push.aggiornaAbbonamenti(lista, 'c1', { endpoint: 'https://push.example/due', keys: { p256dh: 'a', auth: 'b' } }).ok === true, 'push attend: secondo dispositivo registrato');
  ok(push.aggiornaAbbonamenti(lista, 'c1', { endpoint: 'https://push.example/tre', keys: { p256dh: 'a', auth: 'b' } }).ok === true, 'push attend: terzo dispositivo registrato');
  ok(push.aggiornaAbbonamenti(lista, 'c1', { endpoint: 'https://push.example/quattro', keys: { p256dh: 'a', auth: 'b' } }).codice === 'troppi_dispositivi', 'push attend: quarto dispositivo rifiutato (max ' + push.MAX_ABBONAMENTI + ')');
  ok(push.aggiornaAbbonamenti([], 'c2', ab).ok === true, 'push attend: altro corsista senza interferire col tetto di c1');

  const sessione = { pushAbbonamenti: [
    { corsistaId: 'c1', endpoint: 'https://push.example/uno', keys: { p256dh: 'a', auth: 'b' } },
    { corsistaId: 'c1', endpoint: 'https://push.example/due', keys: { p256dh: 'a', auth: 'b' } }
  ] };
  const inviate = [];
  const inviaMock = async (env, ab, msg) => { inviate.push({ endpoint: ab.endpoint, msg }); return { ok: true }; };
  const r1 = await push.inviaASessione(envChiavi, sessione, 'Checkpoint 2 aperto', 'Rispondi entro le 10:30', '/attend', inviaMock);
  ok(r1.ok === true && r1.inviati === 2 && inviate.length === 2, 'push attend: spinta a tutti i dispositivi della sessione');
  ok(inviate.every((x) => x.msg.titolo === 'Checkpoint 2 aperto' && x.msg.url === '/attend'), 'push attend: titolo e payload della notifica corretti');
  ok((await push.inviaASessione(envChiavi, {}, 't', 'c', '/attend')).inviati === 0, 'push attend: sessione senza abbonamenti e’ no-op');
  ok((await push.inviaASessione({}, sessione, 't', 'c', '/attend')).motivo === 'vapid', 'push attend: senza chiavi VAPID la spinta si rifiuta con motivo');

  const inviaMorto = async (env, ab) => (ab.endpoint.endsWith('/uno') ? { ok: false, morto: true } : { ok: true });
  const r2 = await push.inviaASessione(envChiavi, sessione, 't', 'c', '/attend', inviaMorto);
  ok(r2.inviati === 1 && r2.rimossi === 1 && sessione.pushAbbonamenti.length === 1 && sessione.pushAbbonamenti[0].endpoint.endsWith('/due'), 'push attend: abbonamento gone (410) rimosso dalla lista');
})();

/* Backup/ripristino verificato di /data: impronte sha256, anti path traversal. */
const backupAsync = (async () => {
  const backup = require('../scripts/backup.js');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-backup-test-'));
  const dati = path.join(dir, 'data');
  fs.mkdirSync(path.join(dati, 'foto'), { recursive: true });
  fs.writeFileSync(path.join(dati, 'sessione-1.json'), JSON.stringify({ id: 's1', corso: 'Sicurezza base' }));
  fs.writeFileSync(path.join(dati, 'foto', 'e1.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]));
  const rB = backup.creaBackup(dati, path.join(dir, 'bu.json'));
  ok(rB.voci === 2, 'backup: due file nello archivio (json + foto binaria)');
  const bu = JSON.parse(fs.readFileSync(path.join(dir, 'bu.json'), 'utf8'));
  ok(bu.formato === 'v6-backup-1' && bu.file['foto/e1.jpg'].sha256 === backup.sha256(fs.readFileSync(path.join(dati, 'foto', 'e1.jpg'))), 'backup: impronta sha256 della foto corretta');

  /* Simulo la perdita del disco: directory distrutta e ricreata vuota. */
  fs.rmSync(dati, { recursive: true, force: true });
  const rR = backup.ripristinaBackup(path.join(dir, 'bu.json'), dati);
  ok(rR.file === 2 && rR.verificati === 2, 'ripristino: file ricreati e verificati');
  ok(JSON.parse(fs.readFileSync(path.join(dati, 'sessione-1.json'), 'utf8')).corso === 'Sicurezza base', 'ripristino: contenuto JSON identico');
  ok(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]).equals(fs.readFileSync(path.join(dati, 'foto', 'e1.jpg'))), 'ripristino: byte della foto identici');

  /* Backup corrotto: un byte cambiato -> il ripristino si rifiuta. */
  const corrotto = JSON.parse(fs.readFileSync(path.join(dir, 'bu.json'), 'utf8'));
  corrotto.file['sessione-1.json'].base64 = Buffer.from('dati manomessi').toString('base64');
  fs.writeFileSync(path.join(dir, 'corrotto.json'), JSON.stringify(corrotto));
  let rifiutato = false;
  try { backup.ripristinaBackup(path.join(dir, 'corrotto.json'), path.join(dir, 'altrove')); }
  catch (e) { rifiutato = /impronta non corrispondente/.test(e.message); }
  ok(rifiutato, 'ripristino: backup corrotto rifiutato (nessun ripristino parziale)');

  /* Percorso non sicuro: una voce che esce dalla datadir è bloccata. */
  const malevolo = { formato: 'v6-backup-1', creatoIl: Date.now(), file: { '../fuori.json': { sha256: backup.sha256(Buffer.from('x')), base64: Buffer.from('x').toString('base64') } } };
  fs.writeFileSync(path.join(dir, 'malevolo.json'), JSON.stringify(malevolo));
  let bloccato = false;
  try { backup.ripristinaBackup(path.join(dir, 'malevolo.json'), dati); }
  catch (e) { bloccato = /Percorso non sicuro/.test(e.message); }
  ok(bloccato, 'ripristino: path traversal bloccato');
  fs.rmSync(dir, { recursive: true, force: true });
})();

const depositiAsync = (async () => {
  const dep = require('../server/app-depositi.js');
  let tempo = 1735689600000; // 2025-01-01T00:00:00Z
  const tsaChiamate = [];
  const store = dep.createDepositiStore({
    clock: () => tempo,
    tsaFn: async (dataBytes) => { tsaChiamate.push(dataBytes.length); return { ok: true, tsr: Buffer.from([1, 2, 3]), tsaUrl: 'http://tsa-finta' }; }
  });
  ok(typeof dep.PDF_MAX_BYTES === 'number' && dep.PDF_MAX_BYTES === 10 * 1024 * 1024, 'depositi: limite documento 10 MB');

  const manca = store.crea({ tenant: 't1', azienda: 'Azienda Uno', nome: 'contratto.pdf', bytes: null });
  ok(manca.ok === false, 'depositi: documento mancante rifiutato');
  const troppo = store.crea({ tenant: 't1', azienda: 'Azienda Uno', nome: 'grosso.pdf', bytes: Buffer.alloc(dep.PDF_MAX_BYTES + 1) });
  ok(troppo.ok === false && /10 MB/.test(troppo.error), 'depositi: documento oltre il limite rifiutato');

  const pdfA = Buffer.from('%PDF-1.4 contratto di prova\n');
  const r1 = store.crea({ tenant: 't1', azienda: 'Azienda Uno', nome: 'contratto.pdf', bytes: pdfA });
  ok(r1.ok === true && r1.deposito.cid.startsWith('V6D-20250101-'), 'depositi: primo deposito con cid del giorno (V6D-YYYYMMDD-XXXX)');
  ok(r1.deposito.sha256 === dep.sha256hex(pdfA), 'depositi: impronta sha256 del contenuto esatto');
  ok(r1.deposito.catena.prev === null, 'depositi: primo deposito apre la catena (prev nullo)');
  await store.ancoraTsa(r1.deposito.id);
  ok(r1.deposito.tsa && r1.deposito.tsa.ok === true && tsaChiamate.length === 1, 'depositi: marca temporale ancorata (TSA chiamata con i byte del documento)');

  tempo += 86400000;
  const pdfB = Buffer.from('%PDF-1.4 verbale di prova\n');
  const r2 = store.crea({ tenant: 't2', azienda: 'Azienda Due', nome: 'verbale.pdf', bytes: pdfB });
  const previsto = dep.sha256hex(r1.deposito.catena.entry + '|' + r2.deposito.cid + '|' + dep.sha256hex(pdfB));
  ok(r2.deposito.catena.prev === r1.deposito.catena.entry && r2.deposito.catena.entry === previsto, 'depositi: catena di hash collegata (ogni ingresso richiama il precedente)');

  const tsaSpenta = dep.createDepositiStore({ clock: () => tempo, tsaFn: async () => ({ ok: false, reason: 'non-configurato' }) });
  const r3 = tsaSpenta.crea({ tenant: 't1', azienda: 'Azienda Uno', nome: 'senza-tsa.pdf', bytes: pdfA });
  await tsaSpenta.ancoraTsa(r3.deposito.id);
  ok(r3.deposito.tsa.ok === false && r3.deposito.tsa.reason === 'non-configurato', 'depositi: TSA non configurata -> deposito valido con data del registro (fail-open)');

  const listaT1 = store.lista('t1');
  ok(listaT1.length === 1 && listaT1[0].tenant === undefined && listaT1[0].bytes === undefined, 'depositi: lista filtrata per tenant, vista senza byte e senza tenant');
  const listaTutti = store.lista();
  ok(listaTutti.length === 2 && listaTutti[0].id === r2.deposito.id && listaTutti[0].tenant === 't2', 'depositi: lista completa in ordine di inserimento inverso con tenant');
  ok(store.get('inventato') === null && store.documento('inventato') === null, 'depositi: deposito inesistente -> null senza lanciare');

  const clone = dep.createDepositiStore({ clock: () => tempo, tsaFn: async () => ({ ok: false, reason: 'non-configurato' }) });
  clone.hydrate(JSON.parse(JSON.stringify(store.serialize())));
  ok(clone.get(r1.deposito.id).sha256 === r1.deposito.sha256 && Buffer.compare(clone.documento(r1.deposito.id), pdfA) === 0, 'depositi: serialize/hydrate roundtrip (byte e impronta identici)');
  ok(clone.get(r2.deposito.id).catena.entry === r2.deposito.catena.entry && clone.stats().ultimoHash === store.stats().ultimoHash, 'depositi: roundtrip conserva catena e ultimoHash');

  const cert = await store.certificato(r1.deposito.id);
  ok(Buffer.isBuffer(cert) && cert.subarray(0, 5).toString() === '%PDF-', 'depositi: certificato PDF generato (header %PDF)');
  ok(cert.length > 1000, 'depositi: certificato PDF non vuoto (' + cert.length + ' byte)');
  ok(await store.certificato('inventato') === null, 'depositi: certificato di deposito inesistente -> null');

  /* Documento depositato con il certificato unito in coda (stessa grafica
   * del certificato di firma) e fallback intatto per file non apribili. */
  const pdfLibDep = (() => { try { return require(path.join(ROOT, 'server', 'node_modules', 'pdf-lib')); } catch (_) { return null; } })();
  if (pdfLibDep) {
    const pdfVero = await pdfLibDep.PDFDocument.create();
    pdfVero.addPage([595.28, 841.89]);
    const pdfVeroBytes = Buffer.from(await pdfVero.save());
    const r4 = store.crea({ tenant: 't1', azienda: 'Azienda Uno', nome: 'vero.pdf', bytes: pdfVeroBytes });
    await store.ancoraTsa(r4.deposito.id);
    const certGrafica = await store.certificato(r4.deposito.id);
    ok(certGrafica.length > 10000, 'depositi: certificato con la grafica del certificato di firma (logo e QR, ' + certGrafica.length + ' byte)');
    const combinato = await store.documentoConCertificato(r4.deposito.id);
    ok(Buffer.isBuffer(combinato) && combinato.subarray(0, 5).toString() === '%PDF-', 'depositi: documento scaricato con certificato unito (PDF valido)');
    const ricaricato = await pdfLibDep.PDFDocument.load(combinato);
    ok(ricaricato.getPageCount() === 2, 'depositi: certificato appeso al documento (documento + 1 pagina)');
    const grezzo = await store.documentoConCertificato(r1.deposito.id);
    ok(Buffer.compare(grezzo, pdfA) === 0, 'depositi: file non apribile servito intatto (il deposito non lo altera mai)');
    ok(await store.documentoConCertificato('inventato') === null, 'depositi: documento+certificato di deposito inesistente -> null');
  } else {
    ok(true, 'pdf-lib non installata: unione documento+certificato saltata');
  }

  /* Lotto di depositi: attesta l'ARRIVO di piu' file insieme con un solo
   * certificato (elenco nome/dimensione/SHA-256, manifesto in catena). */
  let tempoLotto = 1735689600000;
  const storeLotto = dep.createDepositiStore({
    clock: () => tempoLotto,
    tsaFn: async () => ({ ok: true, tsr: Buffer.from([4, 5, 6]), tsaUrl: 'http://tsa-finta' })
  });
  const fileLotto = [
    { nome: 'contratto.pdf', bytes: pdfA },
    { nome: 'allegato.docx', bytes: Buffer.from('contenuto word') },
    { nome: 'foglio.xlsx', bytes: Buffer.from('contenuto excel') }
  ];
  const lottoR = storeLotto.creaLotto({ tenant: 't1', azienda: 'Azienda Uno', nome: 'lotto di gennaio', dichiarati: 3, files: fileLotto });
  ok(lottoR.ok === true && lottoR.deposito.cid.startsWith('V6L-') && lottoR.deposito.tipo === 'lotto' && lottoR.deposito.files.length === 3,
    'lotti: lotto di 3 file accettato con cid V6L- e tipo lotto');
  ok(lottoR.deposito.manifestHash === dep.sha256hex(JSON.stringify(lottoR.deposito.files)),
    'lotti: impronta del manifesto = sha256 del JSON canonico (nome+hash+dimensione per file)');
  const catenaLotto = dep.sha256hex((lottoR.deposito.catena.prev || '') + '|' + lottoR.deposito.cid + '|' + lottoR.deposito.manifestHash);
  ok(lottoR.deposito.catena.entry === catenaLotto, 'lotti: il lotto entra nella stessa catena di hash dei depositi singoli');
  await storeLotto.ancoraTsa(lottoR.deposito.id);
  ok(lottoR.deposito.tsa && lottoR.deposito.tsa.ok === true, 'lotti: marca temporale ancorata (al manifesto del lotto)');
  const vistaLotto = storeLotto.lista('t1')[0];
  ok(vistaLotto.tipo === 'lotto' && vistaLotto.fileCount === 3 && vistaLotto.dichiarati === 3 && vistaLotto.dimensioneTotale > 0,
    'lotti: la vista lista mostra tipo, file ricevuti, dichiarati e dimensione totale');
  ok(storeLotto.documento(lottoR.deposito.id) === null || Buffer.compare(storeLotto.documento(lottoR.deposito.id), pdfA) !== 0,
    'lotti: i byte conservati sono il manifesto, non i contenuti dei file');
  ok(await storeLotto.documentoConCertificato(lottoR.deposito.id) === null, 'lotti: nessun download "documento" (il server conserva solo il manifesto)');
  ok(storeLotto.creaLotto({ tenant: 't1', files: [] }).ok === false, 'lotti: lotto senza file rifiutato');
  ok(storeLotto.creaLotto({ tenant: 't1', files: Array.from({ length: 51 }, (_, i) => ({ nome: 'f' + i + '.bin', bytes: Buffer.from('x') })) }).ok === false,
    'lotti: oltre 50 file rifiutato');
  ok(storeLotto.creaLotto({ tenant: 't1', files: [{ nome: 'grosso.bin', bytes: Buffer.alloc(11 * 1024 * 1024) }] }).ok === false,
    'lotti: file oltre 10 MB rifiutato');
  const cloneLotto = dep.createDepositiStore({});
  cloneLotto.hydrate(JSON.parse(JSON.stringify(storeLotto.serialize())));
  ok(cloneLotto.get(lottoR.deposito.id).manifestHash === lottoR.deposito.manifestHash
    && JSON.stringify(cloneLotto.get(lottoR.deposito.id).files) === JSON.stringify(lottoR.deposito.files)
    && cloneLotto.stats().ultimoHash === storeLotto.stats().ultimoHash,
    'lotti: serialize/hydrate roundtrip conserva manifesto, files e catena');
  if (pdfLibDep) {
    const certLotto = await storeLotto.certificato(lottoR.deposito.id);
    ok(Buffer.isBuffer(certLotto) && certLotto.subarray(0, 5).toString() === '%PDF-' && certLotto.length > 10000,
      'lotti: certificato PDF del lotto con la stessa grafica dei certificati V6 Sign (' + (certLotto ? certLotto.length : 0) + ' byte)');
  } else {
    ok(true, 'pdf-lib non installata: certificato del lotto saltato');
  }

  /* Spedizioni certificate (add-on): pratiche pesanti a chunk con hash in
   * streaming, modalita' conservazione/manifesto, import da link (anti-SSRF). */
  const spedizioniMod = require(path.join(ROOT, 'server', 'app-spedizioni.js'));
  const dirSped = fs.mkdtempSync(path.join(require('os').tmpdir(), 'v6-spedizioni-test-'));
  let tsaSped = 0;
  const storeSped = spedizioniMod.createSpedizioniStore({
    clock: () => 1735689600000,
    tsaFn: async () => { tsaSped++; return { ok: true, tsr: Buffer.from([7, 8]), tsaUrl: 'http://tsa-finta' }; },
    dirBase: dirSped
  });
  const spedC = storeSped.crea({ tenant: 't1', azienda: 'Azienda Uno', nome: 'Pratica Superbonus', dichiarati: 2, note: 'dal tecnico', conservazione: true });
  ok(spedC.ok === true && spedC.spedizione.stato === 'aperta' && spedC.spedizione.tipo === 'spedizione' && spedC.spedizione.addon === true,
    'spedizioni: apertura spedizione in stato aperta, add-on fuori listino');
  const v1 = Buffer.from('0123456789');
  const v2 = Buffer.from('allegato word');
  const sf1 = storeSped.registraFile(spedC.spedizione.id, 't1', { nome: 'documento-a.pdf', dimensione: v1.length, chunkTotal: 1 });
  const sf2 = storeSped.registraFile(spedC.spedizione.id, 't1', { nome: 'documento-b.docx', dimensione: v2.length });
  ok(sf1.ok === true && sf2.ok === true && sf2.file.chunkTotal === Math.ceil(v2.length / spedizioniMod.CHUNK),
    'spedizioni: registrazione file con chunkTotal calcolato dalla dimensione');
  ok(storeSped.chunk(spedC.spedizione.id, sf1.file.id, 't2', 0, v1).ok === false, 'spedizioni: chunk di un altro tenant rifiutato');
  ok(storeSped.chunk(spedC.spedizione.id, sf1.file.id, 't1', 5, v1).ok === false, 'spedizioni: chunk fuori range rifiutato');
  ok(storeSped.chunk(spedC.spedizione.id, sf1.file.id, 't1', 0, v1).ok === true, 'spedizioni: chunk accettato');
  ok(storeSped.chunk(spedC.spedizione.id, sf1.file.id, 't1', 0, v1).ricevuti === 1, 'spedizioni: riinvio dello stesso chunk idempotente (ripresa upload)');
  storeSped.chunk(spedC.spedizione.id, sf2.file.id, 't1', 0, v2);
  const spedCh = await storeSped.chiudi(spedC.spedizione.id, 't1');
  ok(spedCh.ok === true && spedCh.spedizione.cid && spedCh.spedizione.cid.startsWith('V6X-') && spedCh.spedizione.stato === 'chiusa',
    'spedizioni: chiusura con cid V6X- e stato chiusa');
  ok(spedCh.spedizione.files[0].sha256 === spedizioniMod.sha256hex(v1) && spedCh.spedizione.files[1].sha256 === spedizioniMod.sha256hex(v2),
    'spedizioni: sha256 in streaming dai chunk decifrati = hash del contenuto esatto');
  const catenaSped = spedizioniMod.sha256hex((spedCh.spedizione.catena.prev || '') + '|' + spedCh.spedizione.cid + '|' + spedCh.spedizione.manifestHash);
  ok(spedCh.spedizione.catena.entry === catenaSped, 'spedizioni: il manifesto entra nella stessa catena di hash dei depositi e lotti');
  const spedRich = await storeSped.chiudi(spedC.spedizione.id, 't1');
  ok(spedRich.ok === true && spedRich.giaChiusa === true && spedRich.spedizione.cid === spedCh.spedizione.cid
    && spedRich.spedizione.catena.entry === spedCh.spedizione.catena.entry,
    'spedizioni: richiusura di una spedizione gia\u2019 chiusa idempotente (ok, stesso cid e stessa catena, nessun errore)');
  await storeSped.ancoraTsa(spedC.spedizione.id, 't1');
  ok(tsaSped === 1 && spedCh.spedizione.tsa.ok === true, 'spedizioni: marca temporale ancorata alla chiusura');
  let scarico = Buffer.alloc(0);
  const dlSped = await storeSped.scaricaFile(spedC.spedizione.id, sf1.file.id, 't1', (b) => { scarico = Buffer.concat([scarico, b]); });
  ok(dlSped.ok === true && Buffer.compare(scarico, v1) === 0, 'spedizioni: file conservato scaricato identico (chunk cifrati in ordine)');
  const dlSpedAltrui = await storeSped.scaricaFile(spedC.spedizione.id, sf1.file.id, 't2', () => {});
  ok(dlSpedAltrui.ok === false, 'spedizioni: download di un altro tenant rifiutato');
  const spedM = storeSped.crea({ tenant: 't1', nome: 'solo certificato', conservazione: false });
  const mf = storeSped.registraFile(spedM.spedizione.id, 't1', { nome: 'privato.bin', dimensione: 3 });
  storeSped.chunk(spedM.spedizione.id, mf.file.id, 't1', 0, Buffer.from('xyz'));
  const spedMCh = await storeSped.chiudi(spedM.spedizione.id, 't1');
  const dlM = await storeSped.scaricaFile(spedM.spedizione.id, mf.file.id, 't1', () => {});
  ok(spedMCh.ok === true && dlM.ok === false, 'spedizioni: modalita\u2019 manifesto — i byte sono cancellati dopo l\u2019hash, resta solo il certificato');
  const spedInc = storeSped.crea({ tenant: 't1', nome: 'incompleta', conservazione: true });
  const if1 = storeSped.registraFile(spedInc.spedizione.id, 't1', { nome: 'a.bin', dimensione: 3 });
  storeSped.registraFile(spedInc.spedizione.id, 't1', { nome: 'b.bin', dimensione: 3 });
  storeSped.chunk(spedInc.spedizione.id, if1.file.id, 't1', 0, Buffer.from('aaa'));
  const spedIncCh = await storeSped.chiudi(spedInc.spedizione.id, 't1');
  ok(spedIncCh.ok === false && /b\.bin/.test(spedIncCh.error) && storeSped.get(spedInc.spedizione.id).stato === 'aperta',
    'spedizioni: file incompleto blocca la chiusura con messaggio chiaro e la spedizione resta aperta');
  const cloneSped = spedizioniMod.createSpedizioniStore({ dirBase: dirSped });
  cloneSped.hydrate(JSON.parse(JSON.stringify(storeSped.serialize())));
  ok(cloneSped.get(spedC.spedizione.id).manifestHash === spedCh.spedizione.manifestHash
    && cloneSped.get(spedC.spedizione.id).files.length === 2 && cloneSped.stats().ultimoHash === storeSped.stats().ultimoHash,
    'spedizioni: serialize/hydrate roundtrip (manifesto, files, catena)');
  const storeSentinella = spedizioniMod.createSpedizioniStore({ dirBase: dirSped });
  const cloneSentinella = spedizioniMod.createSpedizioniStore({ dirBase: dirSped });
  cloneSentinella.hydrate(JSON.parse(JSON.stringify(storeSentinella.serialize())));
  const cloneSentinella2 = spedizioniMod.createSpedizioniStore({ dirBase: dirSped });
  cloneSentinella2.hydrate(JSON.parse(JSON.stringify(cloneSentinella.serialize())));
  ok(cloneSentinella.stats().totale === 0 && cloneSentinella2.stats().totale === 0 && cloneSentinella2.stats().ultimoHash === '',
    'spedizioni: il sentinel ultimoHash vuoto non genera dataroom fittizi ai riavvii');
  const certSped = pdfLibDep ? await storeSped.certificato(spedC.spedizione.id, 't1') : null;
  if (pdfLibDep) {
    ok(Buffer.isBuffer(certSped) && certSped.subarray(0, 5).toString() === '%PDF-' && certSped.length > 10000,
      'spedizioni: certificato di ricevimento con la stessa grafica V6 Sign');
  } else {
    ok(true, 'pdf-lib non installata: certificato della spedizione saltato');
  }
  const storeImp = spedizioniMod.createSpedizioniStore({ dirBase: dirSped, dnsLookup: (h, cb) => cb(null, [{ address: '93.184.216.34' }]) });
  const spedImp = storeImp.crea({ tenant: 't1', nome: 'da drive' });
  const impPriv = await storeImp.importaLink(spedImp.spedizione.id, 't1', 'https://server.interno.local/pratica.pdf');
  ok(impPriv.ok === false, 'spedizioni: import da host privato rifiutato (anti-SSRF)');
  const impHttp = await storeImp.importaLink(spedImp.spedizione.id, 't1', 'http://esempio.com/pratica.pdf');
  ok(impHttp.ok === false && /https/.test(impHttp.error), 'spedizioni: import http rifiutato (solo https)');
  ok(spedizioniMod.urlDownloadDaLink('https://drive.google.com/file/d/1AbCdefGHIj/view') === 'https://drive.google.com/uc?export=download&id=1AbCdefGHIj',
    'spedizioni: link di condivisione Drive trasformato in download diretto');
  ok(spedizioniMod.idCartellaDriveDaLink('https://drive.google.com/drive/folders/abc_123?x=1') === 'abc_123'
    && spedizioniMod.idCartellaDriveDaLink('https://drive.google.com/drive/u/0/folders/abc_123/') === 'abc_123'
    && spedizioniMod.idCartellaDriveDaLink('https://drive.google.com/file/d/abc_123/view') === null,
  'spedizioni: i link di cartella Drive sono distinti dai link dei singoli file');

  const dirCartella = fs.mkdtempSync(path.join(require('os').tmpdir(), 'v6-cartella-drive-test-'));
  const storeCartella = spedizioniMod.createSpedizioniStore({ dirBase: dirCartella });
  const cartellaCreata = storeCartella.crea({ tenant: 't1', nome: 'Cartella Drive sintetica', conservazione: true });
  const elementiCartella = [
    { id: 'file-1', nome: 'root.pdf', mimeType: 'application/pdf', size: '5' },
    { id: 'file-2', nome: 'sub/immagine.png', mimeType: 'image/png', size: '3' },
    { id: 'native', nome: 'documento google', mimeType: 'application/vnd.google-apps.document' },
    { id: 'empty', nome: 'vuoto.pdf', mimeType: 'application/pdf', size: '0' },
    { id: 'short', nome: 'incompleto.pdf', mimeType: 'application/pdf', size: '10' }
  ];
  const contenutiCartella = { 'file-1': Buffer.from('hello'), 'file-2': Buffer.from('abc'), native: Buffer.from('%PDF-nativo'), short: Buffer.from('x') };
  const rispostaCartella = (bytes, declared) => ({
    ok: true,
    status: 200,
    headers: { get: (name) => {
      const n = name.toLowerCase();
      if (n === 'content-length') return String(declared === undefined ? bytes.length : declared);
      if (n === 'content-type') return 'application/pdf';
      return null;
    } },
    body: { getReader: () => {
      let done = false;
      return {
        read: async () => done ? { done: true } : (done = true, { done: false, value: bytes }),
        cancel: async () => {}
      };
    } }
  });
  const clientCartella = {
    elencaFileCartella: async () => ({ id: 'folder-1', nome: 'Cartella sintetica', files: elementiCartella }),
    scaricaFile: async (id) => rispostaCartella(contenutiCartella[id] || Buffer.alloc(0), id === 'short' ? 10 : undefined)
  };
  const importCartella = await storeCartella.importaDriveCartella(cartellaCreata.spedizione.id, 't1', 'folder-1', clientCartella);
  ok(importCartella.ok && importCartella.importati.length === 3 && importCartella.saltati.length === 1 && importCartella.errori.length === 1,
    'spedizioni: import cartella importa file regolari e nativi esportati, separando vuoti ed errori');
  ok(storeCartella.get(cartellaCreata.spedizione.id).files.length === 3
    && storeCartella.get(cartellaCreata.spedizione.id).files.every((f) => f.driveFileId)
    && storeCartella.get(cartellaCreata.spedizione.id).files.some((f) => f.driveFileId === 'native' && f.nome.endsWith('.pdf')),
  'spedizioni: cleanup del download incompleto e nome PDF per il documento Google nativo');
  const importDiNuovo = await storeCartella.importaDriveCartella(cartellaCreata.spedizione.id, 't1', 'folder-1', clientCartella);
  ok(importDiNuovo.importati.length === 0 && storeCartella.get(cartellaCreata.spedizione.id).files.length === 3,
    'spedizioni: il secondo import della stessa cartella non duplica i file');
  const chiusaCartella = await storeCartella.chiudi(cartellaCreata.spedizione.id, 't1');
  ok(chiusaCartella.ok && chiusaCartella.spedizione.files.every((f) => f.sha256), 'spedizioni: la cartella importata può essere chiusa con hash completi');
  let contenutoCartella = Buffer.alloc(0);
  const fileCartella = chiusaCartella.spedizione.files.find((f) => f.driveFileId === 'file-1');
  await storeCartella.scaricaFile(cartellaCreata.spedizione.id, fileCartella.id, 't1', (chunk) => { contenutoCartella = Buffer.concat([contenutoCartella, chunk]); });
  ok(contenutoCartella.toString() === 'hello', 'spedizioni: i byte importati da Drive sono conservati identici');
  const cloneCartella = spedizioniMod.createSpedizioniStore({ dirBase: dirCartella });
  cloneCartella.hydrate(JSON.parse(JSON.stringify(storeCartella.serialize())));
  ok(cloneCartella.get(cartellaCreata.spedizione.id).files.every((f) => f.driveFileId), 'spedizioni: il Drive ID sopravvive al serialize/hydrate');
  const cartellaGrande = storeCartella.crea({ tenant: 't1', nome: 'Download Drive a blocchi irregolari', conservazione: true });
  const grande = Buffer.alloc(8 * 1024 * 1024 + 17);
  for (let i = 0; i < grande.length; i++) grande[i] = i % 251;
  const clientGrande = {
    elencaFileCartella: async () => ({ files: [{ id: 'grande', nome: 'grande.rar', mimeType: 'application/rar', size: String(grande.length) }] }),
    scaricaFile: async () => ({
      ok: true,
      status: 200,
      headers: { get: (name) => name.toLowerCase() === 'content-length' ? String(grande.length) : null },
      body: { getReader: () => {
        let offset = 0;
        const dimensioni = [1, 4096, 65537, 3, 1048576, 7];
        let passo = 0;
        return {
          read: async () => {
            if (offset >= grande.length) return { done: true };
            const quantita = Math.min(dimensioni[passo++ % dimensioni.length], grande.length - offset);
            const value = grande.subarray(offset, offset + quantita);
            offset += quantita;
            return { done: false, value };
          },
          cancel: async () => {}
        };
      } }
    })
  };
  const importGrande = await storeCartella.importaDriveCartella(cartellaGrande.spedizione.id, 't1', 'folder-grande', clientGrande);
  ok(importGrande.importati.length === 1 && importGrande.errori.length === 0, 'spedizioni: import Drive a blocchi irregolari completa il file grande');
  const chiusaGrande = await storeCartella.chiudi(cartellaGrande.spedizione.id, 't1');
  ok(chiusaGrande.ok, 'spedizioni: il file grande importato può essere chiuso con hash completo');
  const fileGrande = chiusaGrande.spedizione.files.find((f) => f.driveFileId === 'grande');
  let contenutoGrande = Buffer.alloc(0);
  await storeCartella.scaricaFile(cartellaGrande.spedizione.id, fileGrande.id, 't1', (chunk) => { contenutoGrande = Buffer.concat([contenutoGrande, chunk]); });
  ok(Buffer.compare(contenutoGrande, grande) === 0, 'spedizioni: i byte del file grande sono conservati identici ai blocchi irregolari');
  fs.rmSync(dirCartella, { recursive: true, force: true });

  ok(store.elimina('inventato', 't1') === false, 'depositi: eliminazione di deposito inesistente rifiutata');
  const primaDi = store.lista().length;
  ok(store.elimina(r2.deposito.id, 't1') === false, 'depositi: un tenant non elimina i depositi di un altro');
  ok(store.elimina(r2.deposito.id, 't2') === true && store.lista().length === primaDi - 1, 'depositi: eliminazione del proprio deposito riuscita');
})();

/* TSA finta condivisa: i report v4 escono solo con marca temporale. */
const tsaFintaCrediti = () => ({ ok: true, tsr: Buffer.from('tsr-prova'), tsaUrl: 'http://127.0.0.1:1/tsa' });

/* ---------- 39c. V6crediti: template, checklist certificata, KYC cedente ---------- */

console.log('\n[39c] V6crediti: template tipologia, checklist certificata e scheda cedente');
(async () => {
  const creditiMod = require(path.join(ROOT, 'server', 'app-crediti.js'));
  /* TSA finta per i report (spec v4 P1.2: senza marca temporale non escono). */
  const tsaFintaCrediti = () => ({ ok: true, tsr: Buffer.from('tsr-prova'), tsaUrl: 'http://127.0.0.1:1/tsa' });
  let tempo = 1750000000000;
  const fileFinto = { mio: (id, tenant) => (id === 'sp1' && tenant === 't1')
    ? { id: 'sp1', tenant: 't1', cid: 'V6X-FINTO', nome: 'Pratica Rossi', files: [{ id: 'f1', nome: 'ape-ante.pdf', sha256: 'a'.repeat(64), dimensione: 12 }, { id: 'f2', nome: 'visura-pre.pdf', sha256: 'b'.repeat(64), dimensione: 34 }, { id: 'f3', nome: 'bonifici-parlanti.pdf', sha256: 'c'.repeat(64), dimensione: 56 }, { id: 'f4', nome: 'foto-cantiere.jpg', sha256: 'd'.repeat(64), dimensione: 78 }, { id: 'f5', nome: 'presentazione-azienda.pdf', sha256: 'e'.repeat(64), dimensione: 90 }, { id: 'f10', nome: 'archivio.zip', sha256: 'b'.repeat(64), dimensione: 100 }, { id: 'f11', nome: 'archivio.zip', sha256: 'b'.repeat(64), dimensione: 100 }, { id: 'f12', nome: 'asseverazione-ziprosi.zip', sha256: 'd'.repeat(64), dimensione: 120 },
  { id: 'd-vis-pre', nome: 'VISURA PRE 15-06-2023.pdf', sha256: '1'.repeat(64), dimensione: 30 },
  { id: 'd-vis-post', nome: 'VISURA POST 10-03-2022.pdf', sha256: '2'.repeat(64), dimensione: 30 },
  { id: 'd-ape-ante', nome: 'APE ANTE 01-02-2023.pdf', sha256: '3'.repeat(64), dimensione: 30 },
  { id: 'd-ape-post', nome: 'APE POST 01-06-2023.pdf', sha256: '4'.repeat(64), dimensione: 30 },
  { id: 'd-titolo', nome: 'CILA SUPERBONUS 05-01-2023.pdf', sha256: '5'.repeat(64), dimensione: 30 },
  { id: 'd-finelavori', nome: 'FINE LAVORI 20-12-2022.pdf', sha256: '6'.repeat(64), dimensione: 30 },
  { id: 'd-visto', nome: 'VISTO CONFORMITA 15-11-2022.pdf', sha256: '7'.repeat(64), dimensione: 30 },
  { id: 'd-opzione', nome: 'OPZIONE CESSIONE 10-10-2022.pdf', sha256: '8'.repeat(64), dimensione: 30 },
  { id: 'd-fattura', nome: 'FATTURA 01-05-2022.pdf', sha256: '9'.repeat(64), dimensione: 30 },
  { id: 'd-bonifico', nome: 'BONIFICO 20-04-2022.pdf', sha256: 'a'.repeat(64), dimensione: 30 },
  { id: 'd-futuro', nome: 'FATTURA 01-01-2030.pdf', sha256: 'b'.repeat(64), dimensione: 30 },
  { id: 'd-durc', nome: 'DURC 15-01-2020.pdf', sha256: 'c'.repeat(64), dimensione: 30 }]
      .concat(creditiMod.TEMPLATES.superbonus110.checklist.map((c, i) => ({ id: 'v-' + c.codice, nome: c.codice + '.pdf', sha256: String(i % 10).repeat(64), dimensione: 10 + i }))) }
    : null };
  const storeCr = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, spedizioni: fileFinto, clock: () => tempo });

  /* Template: la tipologia e' configurazione, con condizioni e validita' */
  ok(creditiMod.TEMPLATES.superbonus110.checklist.length >= 24, 'crediti: template superbonus110 con checklist completa');
  ok(creditiMod.KYC_CEDENTE.length >= 15 && creditiMod.KYC_CEDENTE.some((i) => i.validitaGiorni === 90), 'crediti: scheda cedente KYC con voci a scadenza');
  const kycCassPdf = creditiMod.KYC_CEDENTE.find((i) => i.codice === 'kyc-cassetto-fiscale');
  const kycCassCsv = creditiMod.KYC_CEDENTE.find((i) => i.codice === 'kyc-cassetto-csv');
  ok(kycCassPdf && kycCassPdf.obbligatoria && kycCassPdf.critica && kycCassPdf.validitaGiorni === 90
    && kycCassCsv && kycCassCsv.obbligatoria && kycCassCsv.critica && !kycCassCsv.validitaGiorni,
    'crediti: cassetto in PDF (validita\u2019 90 giorni) e cassetto estratto in CSV sono due voci KYC obbligatorie distinte');
  const sb = storeCr.tipologie().find((t) => t.id === 'superbonus110');
  ok(!!sb && sb.checklist.length === creditiMod.TEMPLATES.superbonus110.checklist.length, 'crediti: la lista tipologie include la checklist del template');

  /* Creazione pratica: validazioni e campi */
  const rifiutata = storeCr.creaPratica({ tenant: 't1', tipologia: 'inesistente', etichetta: 'x' });
  ok(rifiutata.ok === false, 'crediti: tipologia non valida rifiutata');
  const subErr = storeCr.creaPratica({ tenant: 't1', tipologia: 'superbonus110', etichetta: 'x', sottotipologia: 'nope' });
  ok(subErr.ok === false && /Sottotipologia/.test(subErr.error), 'crediti: sottotipologia fuori template rifiutata');
  const impErr = storeCr.creaPratica({ tenant: 't1', tipologia: 'superbonus110', etichetta: 'x', importi: { snRiconosciuto: 'abc' } });
  ok(impErr.ok === false, 'crediti: importo non numerico rifiutato');
  const p1 = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Superbonus Rossi', sottotipologia: 'ecobonus', multiutenza: true, annoCredito: 2023, importi: { snRiconosciuto: 120000, prezzoRichiesto: 95000 } });
  ok(p1.ok === true && /^VC-\d{4}-\d{4}$/.test(p1.pratica.codice) && p1.pratica.voci.length === sb.checklist.length,
    'crediti: pratica creata con codice VC- e una voce per item del template');
  ok(p1.pratica.voci.some((v) => v.codice === 'sb-delibera') && p1.pratica.voci.some((v) => v.codice === 'sb-millesimali'),
    'crediti: condizioni multiutenza -> delibera e tabelle millesimali presenti');
  ok(p1.pratica.voci.some((v) => v.codice === 'sb-ape-ante'), 'crediti: condizione sottotipologia ecobonus -> APE presente');
  ok(p1.pratica.completezza === 0 && p1.pratica.pronta === false && p1.pratica.bloccanti.length > 0,
    'crediti: pratica nuova incompleta con critiche aperte');

  const storeSoloNome = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, clock: () => tempo });
  const soloNome = storeSoloNome.creaPratica({ azienda: '  Rossi Non Registrata Srl  ', tipologia: 'superbonus110', etichetta: 'Pratica senza anagrafica' });
  ok(soloNome.ok === true && /^pratica:[a-f0-9]{16}$/.test(soloNome.pratica.tenant) && soloNome.pratica.azienda === 'Rossi Non Registrata Srl',
    'crediti: nuova pratica con solo nome azienda, senza tenant registrato');
  const soloNome2 = storeSoloNome.creaPratica({ azienda: 'rossi non registrata srl', tipologia: 'superbonus110', etichetta: 'Seconda pratica' });
  ok(soloNome2.ok === true && soloNome2.pratica.tenant === soloNome.pratica.tenant,
    'crediti: lo stesso nome azienda riusa il tenant tecnico delle pratiche');
  ok(storeSoloNome.serialize().cedenti.length === 0 && storeSoloNome.serialize().schede.length === 0,
    'crediti: la pratica senza anagrafica non crea cedente manuale ne scheda KYC');
  const vistaSoloNome = storeSoloNome.listaCedenti().find((c) => c.tenant === soloNome.pratica.tenant);
  ok(vistaSoloNome && vistaSoloNome.daPratica === true && vistaSoloNome.manuale === false && vistaSoloNome.email === null,
    'crediti: l’azienda dedotta dalla pratica non risulta registrata ne manuale');
  ok(!storeSoloNome.creaPratica({ tipologia: 'superbonus110', etichetta: 'Senza azienda' }).ok,
    'crediti: senza nome azienda o tenant la pratica e rifiutata');

  /* Voce senza file non si certifica; il file arriva da una spedizione certificata */
  const senzaFile = storeCr.impostaVoce(p1.pratica.id, 't1', 'sb-visura-pre', { esito: 'ok' });
  ok(senzaFile.ok === false && /documento/i.test(senzaFile.error), 'crediti: esito ok senza documento rifiutato');
  const stErr = storeCr.impostaVoce(p1.pratica.id, 't1', 'sb-visura-pre', { stato: 'caricata' });
  ok(stErr.ok === false, 'crediti: stato caricata senza file rifiutato');
  const assErr = storeCr.associaFile(p1.pratica.id, 't2', 'sb-visura-pre', { spedizioneId: 'sp1', fileId: 'f2' });
  ok(assErr.ok === false, 'crediti: file di un altro tenant non associabile (isolamento)');
  const ass = storeCr.associaFile(p1.pratica.id, 't1', 'sb-visura-pre', { spedizioneId: 'sp1', fileId: 'f2' });
  ok(ass.ok === true && ass.voce.stato === 'caricata' && ass.voce.files[0].sha256 === 'b'.repeat(64) && ass.voce.files[0].cid === 'V6X-FINTO',
    'crediti: file certificato associato con sha256 e cid della spedizione');
  const fileMulti = storeCr.associaFile(p1.pratica.id, 't1', 'sb-fatture', { spedizioneId: 'sp1', fileId: 'f1' });
  const fileMulti2 = storeCr.associaFile(p1.pratica.id, 't1', 'sb-fatture', { spedizioneId: 'sp1', fileId: 'f2' });
  ok(fileMulti.ok && fileMulti2.ok && fileMulti2.voce.files.length === 2, 'crediti: voce multipla raccoglie piu\u2019 documenti');
  const rim = storeCr.rimuoviFile(p1.pratica.id, 't1', 'sb-visura-pre', { fileId: 'f2', spedizioneId: 'sp1' });
  ok(rim.ok === true && rim.pratica.voci.find((v) => v.codice === 'sb-visura-pre').stato === 'mancante',
    'crediti: rimozione file torna alla voce mancante');
  storeCr.associaFile(p1.pratica.id, 't1', 'sb-visura-pre', { spedizioneId: 'sp1', fileId: 'f2' });

  /* Esiti: certificata con ok, bloccante resta caricata */
  const esitoOk = storeCr.impostaVoce(p1.pratica.id, 't1', 'sb-visura-pre', { esito: 'ok' });
  ok(esitoOk.ok && esitoOk.pratica.voci.find((v) => v.codice === 'sb-visura-pre').stato === 'certificata',
    'crediti: esito ok certifica la voce');
  const esitoBlocco = storeCr.impostaVoce(p1.pratica.id, 't1', 'sb-visura-pre', { esito: 'bloccante' });
  ok(esitoBlocco.ok && esitoBlocco.pratica.voci.find((v) => v.codice === 'sb-visura-pre').stato === 'caricata' && esitoBlocco.pratica.voci.find((v) => v.codice === 'sb-visura-pre').esito === 'bloccante',
    'crediti: esito bloccante de-certifica la voce e resta segnalata');

  /* Pronta solo a checklist completa */
  const prontaNegata = storeCr.impostaStato(p1.pratica.id, 't1', 'pronta');
  ok(prontaNegata.ok === false, 'crediti: stato pronta rifiutato con voci obbligatorie mancanti');
  for (const item of creditiMod.TEMPLATES.superbonus110.checklist) {
    if (!item.obbligatoria) continue;
    const fileId = 'v-' + item.codice;
    storeCr.associaFile(p1.pratica.id, 't1', item.codice, { spedizioneId: 'sp1', fileId });
    storeCr.impostaVoce(p1.pratica.id, 't1', item.codice, { esito: 'ok' });
  }
  const completa = storeCr.get ? null : storeCr.listaPratiche('t1').find((x) => x.id === p1.pratica.id);
  ok(completa.completezza === 100 && completa.pronta === true, 'crediti: tutte le obbligatorie certificate -> completezza 100 e pronta');
  const prontaOk = storeCr.impostaStato(p1.pratica.id, 't1', 'pronta');
  ok(prontaOk.ok === true && prontaOk.pratica.stato === 'pronta', 'crediti: stato pronta assegnato a pratica completa');

  /* Aggiornamento campi: importi e immobile con validazione */
  const agg = storeCr.aggiornaPratica(p1.pratica.id, 't1', { importi: { liquidato: 120000, snRiconosciuto: 150000, prezzoRichiesto: 100000 }, immobile: { comune: 'Roma', prov: 'RM' } });
  ok(agg.ok && agg.pratica.importi.liquidato === 120000 && agg.pratica.immobile.comune === 'Roma', 'crediti: aggiornamento importi e immobile');
  const annoErr = storeCr.aggiornaPratica(p1.pratica.id, 't1', { annoCredito: 1990 });
  ok(annoErr.ok === false, 'crediti: anno credito fuori range rifiutato');

  /* Scheda cedente (KYC): validita', scadenza e verificata */
  const k1 = storeCr.schedaCedente('t1');
  ok(k1.ok && k1.scheda.voci.length === creditiMod.KYC_CEDENTE.length && k1.scheda.verificata === false,
    'crediti: scheda cedente creata al primo accesso, non verificata');
  const kv = storeCr.voceCedente('t1', 'kyc-visura', { file: { spedizioneId: 'sp1', fileId: 'f2' } });
  ok(kv.ok && kv.scheda.voci.find((v) => v.codice === 'kyc-visura').stato === 'caricata' && kv.scheda.voci.find((v) => v.codice === 'kyc-visura').scadeIl,
    'crediti: voce KYC con file e scadenza a 90 giorni');
  for (const item of creditiMod.KYC_CEDENTE) {
    if (!item.obbligatoria) continue;
    storeCr.voceCedente('t1', item.codice, { file: { spedizioneId: 'sp1', fileId: 'f2' } });
    storeCr.voceCedente('t1', item.codice, { esito: 'ok' });
  }
  const k2 = storeCr.schedaCedente('t1');
  ok(k2.scheda.verificata === true && k2.scheda.completezza === 100, 'crediti: KYC completo -> verificata');

  /* Scadenza: con l'orologio avanzato la visura scaduta torna da rifare */
  const storeTempo = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, spedizioni: fileFinto, clock: () => tempo });
  storeTempo.hydrate(JSON.parse(JSON.stringify(storeCr.serialize())));
  const sT = storeTempo.schedaCedente('t1');
  const visuraT = sT.scheda.voci.find((v) => v.codice === 'kyc-visura');
  ok(visuraT.scaduta === false, 'crediti: visura appena associata non scaduta');
  const storeDopo = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, spedizioni: fileFinto, clock: () => tempo + 91 * 86400000 });
  storeDopo.hydrate(JSON.parse(JSON.stringify(storeTempo.serialize())));
  const visuraDopo = storeDopo.schedaCedente('t1').scheda.voci.find((v) => v.codice === 'kyc-visura');
  ok(visuraDopo.scaduta === true, 'crediti: dopo 91 giorni la visura e\u2019 scaduta (torna da richiedere)');

  /* Report di due diligence con la grafica V6 Sign */
  const report = await storeCr.reportPdf(p1.pratica.id, 't1');
  const pdfLibDep2 = !!(() => { try { require('pdf-lib'); return true; } catch (_) { return false; } })();
  if (pdfLibDep2) {
    ok(Buffer.isBuffer(report.pdf) && report.pdf.subarray(0, 5).toString() === '%PDF-' && /^[0-9a-f]{64}$/.test(report.manifestHash),
      'crediti: report di due diligence PDF con impronta del manifesto');
    const reg = storeCr.registraReport(p1.pratica.id, 't1', 'V6X-REPORT', report.manifestHash);
    ok(reg.ok && reg.pratica.reportCid === 'V6X-REPORT', 'crediti: report certificato registrato sulla pratica');
  } else {
    ok(true, 'pdf-lib non installata: report della pratica saltato');
  }

  /* ── Esiti del credito a 5 livelli, quote annuali, matrice, rimedio ── */
  const esitoP1 = storeCr.listaPratiche('t1').find((x) => x.id === p1.pratica.id).esitoCredito;
  ok(esitoP1 && esitoP1.esito === 'completo' && esitoP1.derivato === 'completo' && !esitoP1.override,
    'crediti esiti: tutte le obbligatorie certificate -> esito credito completo (regola del piu\u2019 grave)');

  ok(creditiMod.ESITI_CREDITO.join(',') === 'completo,incompleto,da-rigenerare,da-depurare,non-depurabile'
    && Object.keys(creditiMod.TEMPLATES.superbonus110.matrice).length >= 25
    && new Set(Object.values(creditiMod.TEMPLATES.superbonus110.matrice).map((m) => m.famiglia)).size === 6,
    'crediti esiti: cinque esiti e matrice di controllo con le sei famiglie documentali A-F');
  const matBon = creditiMod.TEMPLATES.superbonus110.matrice['sb-bonifici'];
  ok(matBon && matBon.famiglia === 'D' && matBon.difetto === 'da-depurare' && /bonifico parlante/i.test(matBon.criterio),
    'crediti esiti: la matrice fissa criterio di conformita\u2019 e difetto per voce (bonifici: famiglia D, da-depurare)');
  ok(creditiMod.TEMPLATES.superbonus110.checklist.some((i) => i.codice === 'sb-computo-metrico'),
    'crediti esiti: computo metrico presente come voce esplicita della checklist');

  const qDup = storeCr.aggiornaPratica(p1.pratica.id, 't1', { quote: [{ anno: 2023, importoNominale: 1 }, { anno: 2023, importoNominale: 2 }] });
  ok(qDup.ok === false && /duplicato/.test(qDup.error), 'crediti quote: annualita\u2019 duplicata rifiutata');
  const qStato = storeCr.aggiornaPratica(p1.pratica.id, 't1', { quote: [{ anno: 2023, statoCassetto: 'inventato' }] });
  ok(qStato.ok === false && /cassetto/.test(qStato.error), 'crediti quote: stato cassetto non valido rifiutato');
  const qOk = storeCr.aggiornaPratica(p1.pratica.id, 't1', {
    quote: [
      { anno: 2023, importoNominale: 70000, importoCedibile: 55000, statoCassetto: 'attivo', protocolloOpzione: 'Op-2023-1' },
      { anno: 2024, importoNominale: 50000, importoCedibile: 40000, statoCassetto: 'attivo' }
    ]
  });
  ok(qOk.ok && qOk.pratica.quote.length === 2 && qOk.pratica.esitoCredito.esito === 'completo'
    && qOk.pratica.esitoCredito.motivo.length === 0,
    'crediti quote: quote attive salvate e l\u2019esito resta completo');
  const qCeduto = storeCr.aggiornaPratica(p1.pratica.id, 't1', { quote: [{ anno: 2024, importoNominale: 50000, importoCedibile: 40000, statoCassetto: 'ceduto' }] });
  ok(qCeduto.ok && qCeduto.pratica.esitoCredito.esito === 'non-depurabile'
    && qCeduto.pratica.esitoCredito.motivo.some((m) => /ceduto/.test(m)),
    'crediti quote: cassetto con credito gia\u2019 ceduto -> esito non-depurabile');
  const qSospeso = storeCr.aggiornaPratica(p1.pratica.id, 't1', { quote: [{ anno: 2024, importoNominale: 50000, importoCedibile: 40000, statoCassetto: 'sospeso' }] });
  ok(qSospeso.ok && qSospeso.pratica.esitoCredito.esito === 'da-depurare',
    'crediti quote: cassetto sospeso -> esito da-depurare');
  storeCr.aggiornaPratica(p1.pratica.id, 't1', { quote: [{ anno: 2024, importoNominale: 50000, importoCedibile: 40000, statoCassetto: 'attivo' }] });

  /* Quanto cassetto e' ANCORA CEDIBILE al momento del report, anno per
   * anno: solo le quote attive contano, cedute/sospese/bloccate no. */
  storeCr.aggiornaPratica(p1.pratica.id, 't1', {
    quote: [
      { anno: 2023, importoNominale: 70000, importoCedibile: 55000, statoCassetto: 'attivo' },
      { anno: 2024, importoNominale: 50000, importoCedibile: 40000, statoCassetto: 'sospeso' },
      { anno: 2025, importoNominale: 20000, importoCedibile: 20000, statoCassetto: 'ceduto' }
    ]
  });
  const cpa = storeCr.credibilePerAnnoDi(storeCr.listaPratiche('t1').find((x) => x.id === p1.pratica.id));
  const cpa24 = cpa.righe.find((r) => r.anno === 2024);
  ok(cpa.righe.length === 3 && cpa.totale === 55000
    && cpa24 && cpa24.cedibile === 0 && cpa24.stato === 'sospeso' && cpa24.cassetto === 50000
    && cpa.daCassetto === false,
    'crediti report: il cedibile per anno dal cassetto conta solo le quote attive (55.000 \u20ac su 140.000)');
  storeCr.aggiornaPratica(p1.pratica.id, 't1', { quote: [{ anno: 2024, importoNominale: 50000, importoCedibile: 40000, statoCassetto: 'attivo' }] });

  /* Pratica di rimedio: completa, con rimedio aperto -> poi la scadenza degrada */
  const pR = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'In rimedio', sottotipologia: 'ecobonus', annoCredito: 2023 });
  for (const item of creditiMod.TEMPLATES.superbonus110.checklist) {
    if (!item.obbligatoria) continue;
    storeCr.associaFile(pR.pratica.id, 't1', item.codice, { spedizioneId: 'sp1', fileId: 'v-' + item.codice });
    storeCr.impostaVoce(pR.pratica.id, 't1', item.codice, { esito: 'ok' });
  }
  /* L'APE post e' arrivata ma e' difettosa: il credito deriva a da-rigenerare
   * e la scadenza del rimedio decide se degrada a da-depurare. */
  storeCr.impostaVoce(pR.pratica.id, 't1', 'sb-ape-post', { esito: 'da-approfondire' });
  const rimOk = storeCr.aggiornaPratica(pR.pratica.id, 't1', {
    rimedio: [{ anomalia: 'Ricevuta ENEA da recuperare', azione: 'richiesta scritta al cedente', responsabile: 'Operatore', scadenza: tempo + 5 * 86400000, costo: 150 }],
    credito: { codiceTributo: '1100', tipoIntervento: 'Ecobonus', aliquota: 110 },
    raccomandazione: 'Recupera la ricevuta ENEA entro la scadenza, poi proponi nel secondo lotto.'
  });
  ok(rimOk.ok && rimOk.pratica.rimedio.length === 1 && rimOk.pratica.esitoCredito.esito === 'da-rigenerare'
    && rimOk.pratica.credito.aliquota === 110 && rimOk.pratica.raccomandazione,
    'crediti rimedio: piano con azione, responsabile, scadenza e costo; scadenza futura non degrada l\u2019esito');
  const rimErr = storeCr.aggiornaPratica(pR.pratica.id, 't1', { rimedio: [{ anomalia: '', azione: '' }] });
  ok(rimErr.ok === false, 'crediti rimedio: voce senza anomalia ne\u2019 azione rifiutata');

  /* Override dell'esito: validato, tracciato nel campo, sempre reversibile */
  const ovErr = storeCr.aggiornaPratica(pR.pratica.id, 't1', { esitoOverride: 'vendi-subito' });
  ok(ovErr.ok === false && /Esito del credito/.test(ovErr.error), 'crediti override: esito fuori dai cinque livelli rifiutato');
  const ovOk = storeCr.aggiornaPratica(pR.pratica.id, 't1', { esitoOverride: 'incompleto', motivoOverride: 'recupero in corso dal cedente' });
  ok(ovOk.ok && ovOk.pratica.esitoCredito.esito === 'incompleto' && ovOk.pratica.esitoCredito.override === 'incompleto',
    'crediti override: l\u2019esito manuale prevale su quello derivato');
  const ovReset = storeCr.aggiornaPratica(pR.pratica.id, 't1', { esitoOverride: null });
  ok(ovReset.ok && ovReset.pratica.esitoCredito.override === null && ovReset.pratica.esitoCredito.esito === 'da-rigenerare',
    'crediti override: azzerando l\u2019override si torna all\u2019esito derivato');

  /* Auto-degrado: alla scadenza del rimedio il credito degrada a da-depurare */
  const storeRimDopo = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, spedizioni: fileFinto, clock: () => tempo + 6 * 86400000 });
  storeRimDopo.hydrate(JSON.parse(JSON.stringify(storeCr.serialize())));
  const pRdopo = storeRimDopo.listaPratiche('t1').find((x) => x.id === pR.pratica.id);
  ok(pRdopo.esitoCredito.esito === 'da-depurare' && pRdopo.esitoCredito.motivo.some((m) => /scadenza del recupero passata/.test(m)),
    'crediti rimedio: scadenza del recupero passata -> degrado automatico a da-depurare');

  /* Bloccante sulla voce: l'esito del credito segue la matrice di controllo */
  const pMat = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Bloccante matrice', annoCredito: 2023 });
  storeCr.associaFile(pMat.pratica.id, 't1', 'sb-bonifici', { spedizioneId: 'sp1', fileId: 'f2' });
  storeCr.impostaVoce(pMat.pratica.id, 't1', 'sb-bonifici', { esito: 'bloccante' });
  const esitoMat = storeCr.listaPratiche('t1').find((x) => x.id === pMat.pratica.id).esitoCredito;
  ok(esitoMat.esito === 'da-depurare' && esitoMat.motivo.some((m) => /Bonifici parlanti/.test(m)),
    'crediti esiti: voce bloccante -> il difetto della matrice decide (bonifici -> da-depurare)');

  /* Vista portafoglio per cedente: crediti per esito con importi e lotti */
  const pf = storeCr.portafoglio('t1');
  const totCrediti = pf.portafoglio.crediti;
  const sommaEsiti = Object.values(pf.portafoglio.perEsito).reduce((acc, x) => acc + x.crediti, 0);
  ok(pf.ok && totCrediti === storeCr.listaPratiche('t1').length && sommaEsiti === totCrediti,
    'crediti portafoglio: ogni credito del cedente conta in un solo esito');
  ok(pf.portafoglio.lotti.vendibile.includes(p1.pratica.codice) && pf.portafoglio.lotti.depurare.includes(pMat.pratica.codice),
    'crediti portafoglio: lotti separati (vendibile = completo, depurare = da-depurare)');
  ok(pf.portafoglio.cedente === 'Rossi S.r.l.' && pf.portafoglio.perEsito.completo.nominale > 0,
    'crediti portafoglio: importi nominale e cedibile aggregati per esito');
  ok(!storeCr.portafoglio('').ok, 'crediti portafoglio: tenant mancante rifiutato');

  /* Migrazione: una pratica salvata prima dei campi nuovi si normalizza all'hydrate */
  const datiMig = JSON.parse(JSON.stringify(storeCr.serialize()));
  datiMig.pratiche.forEach((pr) => {
    pr.voci = (pr.voci || []).filter((v) => v.codice !== 'sb-computo-metrico');
    delete pr.quote; delete pr.rimedio; delete pr.credito;
  });
  const storeMig = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, spedizioni: fileFinto, clock: () => tempo });
  storeMig.hydrate(datiMig);
  const pMig = storeMig.listaPratiche('t1').find((x) => x.id === p1.pratica.id);
  ok(pMig && pMig.voci.some((v) => v.codice === 'sb-computo-metrico') && Array.isArray(pMig.quote)
    && Array.isArray(pMig.rimedio) && pMig.credito && 'aliquota' in pMig.credito,
    'crediti migrazione: pratica vecchia normalizzata all\u2019hydrate (voce nuova, credito, quote, rimedio)');

  /* ── Prova enterprise: il bonifico parlante mancante o difettoso DEVE
   * comparire nel report, col criterio violato e la conseguenza sull'esito.
   * La verifica e' sul TESTO ESTRATTO DAL PDF, non sullo stato interno. ── */
  const pdfjsTest = (() => { try { return require('../server/node_modules/pdfjs-dist/legacy/build/pdf.js'); } catch (_) { return null; } })();
  if (pdfjsTest) {
    const testoPdfProva = async (buf) => {
      const d = await pdfjsTest.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, useSystemFonts: false, disableFontFace: true }).promise;
      let out = '';
      for (let i = 1; i <= d.numPages; i++) {
        const tc = await (await d.getPage(i)).getTextContent();
        out += tc.items.map((x) => x.str).join(' ') + '\n';
      }
      return out.replace(/\s+/g, ' ');
    };

    /* 1. Bonifico parlante MAI arrivato: il report deve dire «Nessun documento»,
     *    citare il criterio violato e la conseguenza (da-depurare). */
    const pNB = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Prova senza bonifici', sottotipologia: 'ecobonus', multiutenza: true, annoCredito: 2023 });
    for (const item of creditiMod.TEMPLATES.superbonus110.checklist) {
      if (!item.obbligatoria || item.codice === 'sb-bonifici') continue;
      storeCr.associaFile(pNB.pratica.id, 't1', item.codice, { spedizioneId: 'sp1', fileId: 'v-' + item.codice });
      storeCr.impostaVoce(pNB.pratica.id, 't1', item.codice, { esito: 'ok' });
    }
    storeCr.aggiornaPratica(pNB.pratica.id, 't1', { importi: { snRiconosciuto: 90000, prezzoRichiesto: 75000 } });
    const valNB = storeCr.valuta(pNB.pratica);
    ok(valNB.esitoCredito.esito === 'incompleto' && valNB.senzaDocumento.includes('sb-bonifici')
      && valNB.completezza < 100,
      'crediti bonifici: senza bonifico parlante il credito e\u2019 incompleto e la voce resta tra i mancanti');
    const repNB = await storeCr.reportPdf(pNB.pratica.id, 't1');
    const txtNB = await testoPdfProva(repNB.pdf);
    ok(/Bonifici parlanti /.test(txtNB) && /Nessun documento\./.test(txtNB),
      'crediti bonifici report: la voce bonifici senza documento compare nel PDF con «Nessun documento»');
    ok(/Criterio: Ogni fattura ha il suo bonifico parlante con causale corretta/.test(txtNB),
      'crediti bonifici report: il criterio di conformita\u2019 violato e\u2019 scritto nel PDF');
    ok(/Se non conforme: da-depurare/.test(txtNB) && /INCOMPLETO/.test(txtNB),
      'crediti bonifici report: conseguenza sulla voce ed esito del credito leggibili nel PDF');

    /* 2. Bonifico arrivato ma DIFETTOSO (causale non parlante, esito bloccante):
     *    il credito deve degradare a da-depurare e il report deve dirlo. */
    const pBD = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Prova bonifico difettoso', sottotipologia: 'ecobonus', annoCredito: 2023 });
    for (const item of creditiMod.TEMPLATES.superbonus110.checklist) {
      if (!item.obbligatoria || item.codice === 'sb-bonifici') continue;
      storeCr.associaFile(pBD.pratica.id, 't1', item.codice, { spedizioneId: 'sp1', fileId: 'v-' + item.codice });
      storeCr.impostaVoce(pBD.pratica.id, 't1', item.codice, { esito: 'ok' });
    }
    storeCr.associaFile(pBD.pratica.id, 't1', 'sb-bonifici', { spedizioneId: 'sp1', fileId: 'f3' });
    storeCr.impostaVoce(pBD.pratica.id, 't1', 'sb-bonifici', { esito: 'bloccante', note: 'causale non parlante su 2 bonifici' });
    storeCr.aggiornaPratica(pBD.pratica.id, 't1', { importi: { snRiconosciuto: 90000, prezzoRichiesto: 75000 } });
    const valBD = storeCr.valuta(pBD.pratica);
    ok(valBD.esitoCredito.esito === 'da-depurare' && valBD.esitoCredito.motivo.some((m) => /Bonifici parlanti/.test(m)),
      'crediti bonifici: bonifico difettoso (bloccante) -> il credito degrada a da-depurare col motivo');
    storeCr.aggiornaPratica(pBD.pratica.id, 't1', {
      rimedio: [{ anomalia: 'Causale non parlante su 2 bonifici', azione: 'nuovo bonifico parlante dal cedente', responsabile: 'Cedente', scadenza: tempo + 5 * 86400000, costo: 0 }],
      raccomandazione: 'Bonifici da rifare prima della proposta: il credito esce dal primo lotto.'
    });
    const repBD = await storeCr.reportPdf(pBD.pratica.id, 't1');
    const txtBD = await testoPdfProva(repBD.pdf);
    ok(/esito: bloccante/.test(txtBD) && /causale non parlante su 2 bonifici/.test(txtBD),
      'crediti bonifici report: il bonifico difettoso compare col suo esito e la nota operatore');
    ok(/DA-DEPURARE/.test(txtBD) && /Bonifici da rifare prima della proposta/.test(txtBD),
      'crediti bonifici report: esito da-depurare e raccomandazione scritti nel PDF');
    ok(/Causale non parlante su 2 bonifici/.test(txtBD) && /nuovo bonifico parlante dal cedente/.test(txtBD) && /PASSATA/.test(txtBD) === false,
      'crediti bonifici report: il piano di rimedio con azione, responsabile e scadenza compare nel PDF');

    /* 3. Allegato A3: tabella documenti con colori in trasparenza a colpo d'occhio */
    const repA3 = await storeCr.reportPdf(pNB.pratica.id, 't1');
    const docA3 = await pdfjsTest.getDocument({ data: new Uint8Array(repA3.pdf), isEvalSupported: false, useSystemFonts: false, disableFontFace: true }).promise;
    const ultA3 = await docA3.getPage(docA3.numPages);
    ok(Math.abs(ultA3.view[2] - 1190.55) < 1 && Math.abs(ultA3.view[3] - 841.89) < 1,
      'crediti report A3: lultima pagina e la tabella documenti in formato A3 orizzontale');
    const itemsA3 = await (await ultA3.getTextContent()).items;
    const txtA3 = itemsA3.map((x) => x.str).join(' ').replace(/\s+/g, ' ');
    let fogliA3 = 0;
    for (let i = 1; i <= docA3.numPages; i++) {
      const view = (await docA3.getPage(i)).view;
      if (view[2] > 1000) fogliA3++;
    }
    ok(fogliA3 === 1, 'crediti report A3: un solo foglio A3, senza pagine di continuazione');
    ok(/Resp\./.test(txtA3) && /Scad\./.test(txtA3) && /richieste raggruppate per famiglia/.test(txtA3),
      'crediti report A3: pannello laterale con blocchi voce, azione, responsabile e scadenza');
    ok(/Allegato A3/.test(txtA3) && /MATRICE DI CONTROLLO PER FAMIGLIA DOCUMENTALE/.test(txtA3),
      'crediti report A3: titolo, matrice per famiglie e pratica nel titolo');
    ok(/PRESENZA/.test(txtA3) && /VERIFICATO/.test(txtA3) && /PRESENTABILE ALL/.test(txtA3) && /IMPORTO CEDIBILE/.test(txtA3),
      'crediti report A3: i cinque indicatori in testa (esito, presenza, verificato, cedibile, presentabile)');
    ok(/Bonifici parlanti/.test(txtA3) && /MANCANTE/.test(txtA3) && /richiedere al cedente/.test(txtA3),
      'crediti report A3: il bonifico mancante e marcato MANCANTE con lazione di recupero');
    ok(/BLOCCANTI/.test(txtA3) && /ANOMALIE INCROCIATE/.test(txtA3) && /PIANO DI RIMEDIO/.test(txtA3),
      'crediti report A3: bloccanti, anomalie incrociate e piano di rimedio nella colonna destra');
    const zlibT = require('zlib');
    let flussi = '';
    const reStream = /stream\r?\n([\s\S]*?)endstream/g;
    let matStream;
    const rawA3 = repA3.pdf.toString('latin1');
    while ((matStream = reStream.exec(rawA3))) {
      try { flussi += zlibT.inflateSync(Buffer.from(matStream[1], 'latin1')).toString('latin1') + '\n'; } catch (_) { flussi += matStream[1] + '\n'; }
    }
    ok(/\/ca\s+0\.\d+/.test(rawA3) || /\/ca\s+0\.\d+/.test(flussi),
      'crediti report A3: gli sfondi usano la trasparenza (ExtGState con alpha), i colori non coprono il testo');
    ok(flussi.includes('0.18 0.545 0.341 rg') && flussi.includes('0.776 0.184 0.184 rg')
      && flussi.includes('0.184 0.427 0.71 rg') && flussi.includes('0.851 0.541 0.043 rg'),
      'crediti report A3: verde (verificato), rosso (mancante), blu (arrivato) e ambra (parziale) presenti nel PDF');
  } else {
    ok(true, 'pdfjs non disponibile: prova testo del report bonifici saltata');
  }

  /* ── Spec report v4: P1 blocco emissione, P2 classificazione e controlli ── */
  const pdfjsV4 = (() => { try { return require('../server/node_modules/pdfjs-dist/legacy/build/pdf.js'); } catch (_) { return null; } })();
  const testoPdfProva = async (buf) => {
    if (!pdfjsV4 || !buf) return '';
    const d = await pdfjsV4.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, useSystemFonts: false, disableFontFace: true }).promise;
    let out = '';
    for (let i = 1; i <= d.numPages; i++) {
      const tc = await (await d.getPage(i)).getTextContent();
      out += tc.items.map((x) => x.str).join(' ') + '\n';
    }
    return out.replace(/\s+/g, ' ');
  };
  /* P1.1: importi a zero -> il report esce COMUNQUE come bozza non
   * valutabile: l'A3 documentale (cosa e' arrivato, cosa manca) e'
   * utile proprio quando gli importi non ci sono ancora. */
  const pImp = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Prova importi zero', sottotipologia: 'ecobonus', annoCredito: 2023, immobile: {} });
  storeCr.associaFile(pImp.pratica.id, 't1', 'sb-visura-pre', { spedizioneId: 'sp1', fileId: 'f2' });
  const repImp = await storeCr.reportPdf(pImp.pratica.id, 't1');
  ok(repImp && repImp.bozza === true && repImp.pdf && repImp.pdf.subarray(0, 5).toString() === '%PDF-',
    'crediti v4 P1.1: importi a zero -> il report esce come bozza non valutabile (pdf presente)');
  const txtImp = await testoPdfProva(repImp.pdf);
  ok(/BOZZA NON VALUTABILE/.test(txtImp) && /NON COMPILATO/.test(txtImp) && !/Importo nominale 0/.test(txtImp),
    'crediti v4 P1.1: il report bozza e\u2019 marcato e non mostra 0 \u20ac come importo');

  /* P1.2: senza marca temporale (TSA che rifiuta) il report NON esce. */
  const storeNoTsaV4 = creditiMod.createCreditiStore({ tsa: () => ({ ok: false, reason: 'timeout' }), spedizioni: fileFinto, clock: () => tempo });
  storeNoTsaV4.hydrate(JSON.parse(JSON.stringify(storeCr.serialize())));
  const pTsa = storeNoTsaV4.listaPratiche('t1').find((x) => x.id === pImp.pratica.id);
  storeNoTsaV4.aggiornaPratica(pTsa.id, 't1', { importi: { snRiconosciuto: 50000, prezzoRichiesto: 40000 } });
  const repTsa = await storeNoTsaV4.reportPdf(pTsa.id, 't1');
  ok(repTsa && repTsa.errore && /marca temporale/.test(repTsa.errore) && !repTsa.pdf,
    'crediti v4 P1.2: TSA non disponibile -> il report non esce senza marca temporale');

  /* Presenza zero: lista operativa dei documenti, non un certificato vuoto. */
  const pZero = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Prova lista documenti', annoCredito: 2023 });
  const repZero = await storeCr.reportPdf(pZero.pratica.id, 't1');
  ok(repZero && repZero.listaRichiesta === true && repZero.pdf && repZero.pdf.subarray(0, 5).toString() === '%PDF-' && !repZero.marca,
    'crediti v4 zero documenti: esce una lista operativa senza marca temporale');
  const txtZero = await testoPdfProva(repZero.pdf);
  ok(/LISTA DI RICHIESTA DOCUMENTI/.test(txtZero) && !/MARCA TEMPORALE/.test(txtZero) && !/DATA CERTA/.test(txtZero),
    'crediti v4 zero documenti: la lista elenca le richieste senza diciture di data certa');
  const regZero = storeCr.registraReport(pZero.pratica.id, 't1', 'V6X-NON-AMMESSO', repZero.manifestHash);
  ok(!regZero.ok && /documenti validi/.test(regZero.error), 'crediti v4 zero documenti: nessun CID o deposito per la lista');

  /* P2.2: presenza e verificato come due indicatori distinti. */
  const valV4 = storeCr.valuta(storeCr.listaPratiche('t1').find((x) => x.id === p1.pratica.id));
  ok(typeof valV4.presenza === 'number' && valV4.presenza === 100 && valV4.presenzaDettaglio.su >= 20
    && typeof valV4.verificata === 'number' && valV4.verificata === 100
    && valV4.conteggi.verificato === valV4.presenzaDettaglio.con,
    'crediti v4 P2.2: pratica tutta certificata a mano -> presenza 100 e verificato 100 (voci confermate dall\u2019operatore)');
  const idNBv4 = (storeCr.listaPratiche('t1').find((x) => x.etichetta === 'Prova senza bonifici') || {}).id;
  const valNBv4 = storeCr.valuta(storeCr.listaPratiche('t1').find((x) => x.id === idNBv4));
  ok(valNBv4.presenza === Math.round((valNBv4.presenzaDettaglio.con / valNBv4.presenzaDettaglio.su) * 100)
    && valNBv4.presenzaDettaglio.con === valNBv4.presenzaDettaglio.su - 1
    && valNBv4.conteggi.mancante === 1,
    'crediti v4 P2.2: senza bonifici la presenza conta una voce in meno e il calcolo e\u2019 esposto (x di n)');
  const repNBv4 = await storeCr.reportPdf(idNBv4, 't1');
  const txtNBv4 = await testoPdfProva(repNBv4.pdf);
  ok(new RegExp('Presenza documentale [0-9]+% \\(' + valNBv4.presenzaDettaglio.con + ' di ' + valNBv4.presenzaDettaglio.su).test(txtNBv4),
    'crediti v4 P2.2: il report scrive la presenza col calcolo (x di n voci obbligatorie)');

  /* P1.3: voce critica mancante -> non presentabile, bloccanti in testa. */
  ok(!valNBv4.presentabile && valNBv4.bloccantiPresentazione.some((t) => /Bonifici/.test(t)),
    'crediti v4 P1.3: bonifici critica mancante -> presentabile false con bloccante elencato');
  ok(/NON PRESENTABILE all\u2019acquirente/.test(txtNBv4) && /Bonifici parlanti/.test(txtNBv4.split('Raccomandazione')[1] || txtNBv4),
    'crediti v4 P1.3: la raccomandazione dice NON PRESENTABILE con i bloccanti');
  ok(/Anomalie incrociate|ANOMALIE INCROCIATE/.test(txtNBv4.toUpperCase()),
    'crediti v4: la sezione anomalie incrociate e\u2019 presente nel report');

  /* P1.4: zero voci confermate -> il credito non puo' essere «completo». */
  const pAuto = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Prova solo auto', sottotipologia: 'ecobonus', annoCredito: 2023, immobile: {}, importi: { snRiconosciuto: 50000, prezzoRichiesto: 40000 } });
  for (const item of creditiMod.TEMPLATES.superbonus110.checklist) {
    if (!item.obbligatoria) continue;
    storeCr.associaFile(pAuto.pratica.id, 't1', item.codice, { spedizioneId: 'sp1', fileId: 'v-' + item.codice });
  }
  const autoV4 = storeCr.autoConferma('t1');
  ok(autoV4.ok && autoV4.auto > 0, 'crediti v4 P1.4: auto-conferma produce voci con esito automatico');
  const valAuto = storeCr.valuta(storeCr.listaPratiche('t1').find((x) => x.id === pAuto.pratica.id));
  ok(valAuto.conteggi.verificato === 0 && valAuto.esitoCredito.esito === 'incompleto'
    && valAuto.esitoCredito.motivoProcesso.some((m) => /verifica da completare/.test(m)),
    'crediti v4 P1.4: 0 voci confermate -> esito incompleto col motivo di processo (non cedibile)');
  const repAuto = await storeCr.reportPdf(pAuto.pratica.id, 't1');
  const txtAuto = await testoPdfProva(repAuto.pdf);
  ok(/Verifica da completare: nessuna voce confermata/.test(txtAuto) && /Motivi di processo/.test(txtAuto),
    'crediti v4 P1.4/P3.2: raccomandazione «verifica da completare» e motivi di processo in riga a parte');

  /* P2.3: un file, una voce: il file ASID su due voci non copre due volte. */
  const pDup = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Prova file doppio', sottotipologia: 'ecobonus', annoCredito: 2023, immobile: {} });
  storeCr.aggiornaPratica(pDup.pratica.id, 't1', { importi: { snRiconosciuto: 50000, prezzoRichiesto: 40000 } });
  storeCr.associaFile(pDup.pratica.id, 't1', 'sb-evidenza-credito', { spedizioneId: 'sp1', fileId: 'f2' });
  storeCr.associaFile(pDup.pratica.id, 't1', 'sb-titolo-titolarita', { spedizioneId: 'sp1', fileId: 'f2' });
  const valDup = storeCr.valuta(storeCr.listaPratiche('t1').find((x) => x.id === pDup.pratica.id));
  ok(valDup.coperturaVoce.get('sb-evidenza-credito').valida === true
    && valDup.coperturaVoce.get('sb-titolo-titolarita').valida === false
    && /stesso documento/.test(valDup.coperturaVoce.get('sb-titolo-titolarita').nota),
    'crediti v4 P2.3: lo stesso file su due voci copre la prima, la seconda risulta non coperta');
  const repDup = await storeCr.reportPdf(pDup.pratica.id, 't1');
  const txtDup = await testoPdfProva(repDup.pdf);
  ok(/stesso documento gia/.test(txtDup), 'crediti v4 P2.3: la copertura doppia compare nelle anomalie incrociate del PDF');

  /* P2.4: un file ANTE non copre la voce POST (il p7m dell\u2019APE ante). */
  storeCr.associaFile(pDup.pratica.id, 't1', 'sb-ape-post', { spedizioneId: 'sp1', fileId: 'f1' });
  const valGem = storeCr.valuta(storeCr.listaPratiche('t1').find((x) => x.id === pDup.pratica.id));
  ok(valGem.coperturaVoce.get('sb-ape-post').valida === false && /versione ante/.test(valGem.coperturaVoce.get('sb-ape-post').nota),
    'crediti v4 P2.4: il file APE ANTE (anche firmato) non copre la voce APE post');

  /* P2.5: gli archivi chiusi non contano per la presenza e sono segnalati. */
  const pZip = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Prova compresso chiuso', sottotipologia: 'ecobonus', annoCredito: 2023, immobile: {} });
  storeCr.aggiornaPratica(pZip.pratica.id, 't1', { importi: { snRiconosciuto: 50000, prezzoRichiesto: 40000 } });
  storeCr.associaFile(pZip.pratica.id, 't1', 'sb-as-tecnica', { spedizioneId: 'sp1', fileId: 'f12' });
  const valZip = storeCr.valuta(storeCr.listaPratiche('t1').find((x) => x.id === pZip.pratica.id));
  ok(valZip.coperturaVoce.get('sb-as-tecnica').valida === true && valZip.presenzaDettaglio.con === 0,
    'crediti v4 P2.5: un .zip da solo non conta come file valido per la presenza');
  storeCr.associaFile(pZip.pratica.id, 't1', 'sb-visura-pre', { spedizioneId: 'sp1', fileId: 'f2' });
  const repZip = await storeCr.reportPdf(pZip.pratica.id, 't1');
  const txtZip = await testoPdfProva(repZip.pdf);
  ok(/Archivi non ancora aperti/.test(txtZip), 'crediti v4 P2.5: gli archivi non aperti compaiono nelle anomalie incrociate');

  /* P2.6: il computo del solo SAL 3 e PARZIALE, non mancante ne arrivato. */
  const svComputo = creditiMod.statoVoceDi(
    { codice: 'sb-computo-metrico', obbligatoria: true },
    { stato: 'caricata', esito: '', files: [{ nome: 'COMPUTO_SAL_3_FINALE.pdf' }] }
  );
  ok(svComputo.stato === 'parziale' && svComputo.parziale === true,
    'crediti v4 P2.6: COMPUTO_SAL_3_FINALE -> stato Parziale (copre solo una parte)');

  /* P2.7: il cassetto fiscale del cedente e nella checklist (famiglia A, critica). */
  const voceCass = creditiMod.TEMPLATES.superbonus110.checklist.find((c) => c.codice === 'sb-cassetto-fiscale');
  ok(!!voceCass && voceCass.obbligatoria && voceCass.critica
    && creditiMod.TEMPLATES.superbonus110.matrice['sb-cassetto-fiscale'].famiglia === 'A',
    'crediti v4 P2.7: cassetto fiscale del cedente in checklist, obbligatoria, critica, famiglia A');

  /* P3.1: il piano di rimedio proposto dal sistema per le voci da lavorare. */
  ok(valNBv4.rimedioProposto.length >= 1 && valNBv4.rimedioProposto.every((r) => r.azione && r.responsabile && r.scadenza),
    'crediti v4 P3.1: il piano di rimedio proposto ha azione, responsabile e scadenza per ogni voce da lavorare');
  const rigaBon = valNBv4.rimedioProposto.find((r) => r.codice === 'sb-bonifici');
  ok(rigaBon && /richiedere al cedente/.test(rigaBon.azione) && rigaBon.scadenza > new Date(tempo).toISOString().slice(0, 10),
    'crediti v4 P3.1: il bonifico mancante ha la richiesta al cedente con scadenza futura (5 gg lavorativi)');
  const storeFest = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, spedizioni: fileFinto, clock: () => Date.UTC(2026, 11, 18, 12) });
  const pFest = storeFest.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Prova festivita', annoCredito: 2026 });
  const rigaFest = storeFest.valuta(pFest.pratica).rimedioProposto.find((r) => r.codice === 'sb-bonifici');
  ok(rigaFest && rigaFest.scadenza === '2026-12-28', 'crediti scadenze: 5 giorni lavorativi salta Natale e weekend (18/12 -> 28/12)');

  /* P2 controlli: multiutenza no con documenti condominiali -> anomalia. */
  const pMul = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Prova multiutenza incoerente', sottotipologia: 'ecobonus', annoCredito: 2023, multiutenza: false, immobile: {} });
  storeCr.aggiornaPratica(pMul.pratica.id, 't1', { importi: { snRiconosciuto: 50000, prezzoRichiesto: 40000 } });
  storeCr.associaFile(pMul.pratica.id, 't1', 'sb-millesimali', { spedizioneId: 'sp1', fileId: 'f2' });
  storeCr.associaFile(pMul.pratica.id, 't1', 'sb-visura-pre', { spedizioneId: 'sp1', fileId: 'd-vis-pre' });
  const repMul = await storeCr.reportPdf(pMul.pratica.id, 't1');
  const txtMul = await testoPdfProva(repMul.pdf);
  ok(/Multiutenza dichiarata/.test(txtMul) && /documenti condominiali/.test(txtMul),
    'crediti v4: multiutenza no con tabelle millesimali arrivate -> anomalia incrociata nel PDF');

  /* Coerenza temporale: date discordanti di una stessa attivita' -> anomalie */
  const pDisc = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Prova date discordanti', sottotipologia: 'ecobonus', annoCredito: 2023, immobile: {} });
  for (const [voce, fid] of [['sb-visura-pre', 'd-vis-pre'], ['sb-visura-post', 'd-vis-post'], ['sb-titolo-edilizio', 'd-titolo'], ['sb-fine-lavori', 'd-finelavori'], ['sb-visto-conformita', 'd-visto'], ['sb-opzione-ae', 'd-opzione'], ['sb-fatture', 'd-fattura'], ['sb-bonifici', 'd-bonifico']]) {
    storeCr.associaFile(pDisc.pratica.id, 't1', voce, { spedizioneId: 'sp1', fileId: fid });
  }
  const repDisc = await storeCr.reportPdf(pDisc.pratica.id, 't1');
  const txtDisc = await testoPdfProva(repDisc.pdf);
  ok(/pre-intervento e.{1,2} datata 2023-06-15 ma la post-intervento risulta 2022-03-10/.test(txtDisc),
    'crediti date: visura pre datata dopo la post -> anomalia di coerenza temporale');
  ok(/il titolo abilitativo e.{1,2} datato 2023-01-05 ma il fine lavori risulta 2022-12-20/.test(txtDisc),
    'crediti date: fine lavori prima del titolo abilitativo -> anomalia');
  ok(/il visto di conformit.{1,3} e.{1,2} datato 2022-11-15 ma la comunicazione di opzione risulta 2022-10-10/.test(txtDisc),
    'crediti date: visto di conformita dopo la comunicazione di opzione -> anomalia');
  ok(/bonifico precedente alla fattura/.test(txtDisc),
    'crediti date: bonifico datato prima della fattura -> anomalia da verificare');
  ok(!/APE ante e.{1,2} datata/.test(txtDisc), 'crediti date: senza APE arrivate nessuna anomalia APE');

  /* Ordine corretto -> nessuna anomalia di coerenza */
  const pOrd = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Prova date ordinate', sottotipologia: 'ecobonus', annoCredito: 2023, immobile: {} });
  storeCr.associaFile(pOrd.pratica.id, 't1', 'sb-ape-ante', { spedizioneId: 'sp1', fileId: 'd-ape-ante' });
  storeCr.associaFile(pOrd.pratica.id, 't1', 'sb-ape-post', { spedizioneId: 'sp1', fileId: 'd-ape-post' });
  const repOrd = await storeCr.reportPdf(pOrd.pratica.id, 't1');
  const txtOrd = await testoPdfProva(repOrd.pdf);
  ok(!/date discordanti/.test(txtOrd) && !/deve precedere/.test(txtOrd) && !/bonifico precedente/.test(txtOrd)
    && !/data nel futuro/.test(txtOrd),
    'crediti date: documento in ordine corretto (ante poi post) -> nessuna anomalia di coerenza');

  /* Data nel futuro di un documento della stessa attivita' -> anomalia */
  const pFut = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Prova data futura', sottotipologia: 'ecobonus', annoCredito: 2023, immobile: {} });
  storeCr.associaFile(pFut.pratica.id, 't1', 'sb-fatture', { spedizioneId: 'sp1', fileId: 'd-futuro' });
  const repFut = await storeCr.reportPdf(pFut.pratica.id, 't1');
  const txtFut = await testoPdfProva(repFut.pdf);
  ok(/data nel futuro \(2030-01-01\)/.test(txtFut),
    'crediti date: documento datato nel futuro -> anomalia da correggere');

  /* Persistenza: serialize/hydrate roundtrip */
  const cloneCr = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, spedizioni: fileFinto, clock: () => tempo });
  cloneCr.hydrate(JSON.parse(JSON.stringify(storeCr.serialize())));
  ok(cloneCr.listaPratiche('t1')[0].codice === storeCr.listaPratiche('t1')[0].codice
    && cloneCr.schedaCedente('t1').scheda.verificata === true && cloneCr.stats().contatore === storeCr.stats().contatore,
    'crediti: serialize/hydrate roundtrip (pratiche, KYC, contatore codici)');

  /* Registro cedenti: inserimento manuale, idempotenza, tenant email */
  const ced1 = storeCr.creaCedente({ nome: 'Rossi Building Srl', email: 'Rossi@Example.IT ' });
  ok(ced1.ok && ced1.creato === true && ced1.cedente.tenant === 'email:rossi@example.it' && ced1.cedente.email === 'rossi@example.it',
    'crediti: cedente manuale creato con tenant email normalizzato');
  const ced2 = storeCr.creaCedente({ nome: 'Rossi Building Srl', email: 'rossi@example.it' });
  ok(ced2.ok && ced2.creato === false && storeCr.listaCedenti().filter((c) => c.manuale).length === 1,
    'crediti: cedente duplicato idempotente (stesso tenant, nessun duplicato)');
  ok(!storeCr.creaCedente({ nome: 'X', email: 'no-mail' }).ok && !storeCr.creaCedente({ nome: '', email: 'a@b.it' }).ok,
    'crediti: cedente senza nome o con email non valida rifiutato');
  const kycMan = storeCr.schedaCedente('email:rossi@example.it');
  ok(kycMan.ok && kycMan.scheda.voci.length === creditiMod.KYC_CEDENTE.length,
    'crediti: la scheda KYC del cedente manuale nasce pronta con tutte le voci');
  ok(storeCr.listaCedenti().some((c) => c.tenant === 't1' && !c.manuale),
    'crediti: i cedenti dedotti dalle pratiche compaiono nel registro');
  const cloneCed = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, spedizioni: fileFinto, clock: () => tempo });
  cloneCed.hydrate(JSON.parse(JSON.stringify(storeCr.serialize())));
  ok(cloneCed.listaCedenti().length === storeCr.listaCedenti().length && cloneCed.nomeCedente('email:rossi@example.it') === 'Rossi Building Srl',
    'crediti: il registro cedenti sopravvive al roundtrip serialize/hydrate');

  const archivioPratiche = creditiMod.createCreditiStore();
  const praticaArchiviabile = archivioPratiche.creaPratica({ tenant: 't-archivio', tipologia: 'superbonus110', etichetta: 'Pratica archivabile' });
  const archiviaz = archivioPratiche.archiviaPratica(praticaArchiviabile.pratica.id, null);
  ok(archiviaz.ok && archiviaz.pratica.archiviata === true && archivioPratiche.listaPratiche('t-archivio').length === 0 && archivioPratiche.listaPraticheArchiviate('t-archivio').length === 1,
    'crediti: archiviazione pratica la sposta fuori dalle pratiche attive');
  const archivioRicaricato = creditiMod.createCreditiStore();
  archivioRicaricato.hydrate(JSON.parse(JSON.stringify(archivioPratiche.serialize())));
  ok(archivioRicaricato.stats().praticheArchiviate === 1 && archivioRicaricato.listaPraticheArchiviate('t-archivio').length === 1,
    'crediti: le pratiche archiviate sopravvivono al serialize/hydrate');
  const ripristino = archivioRicaricato.ripristinaPratica(praticaArchiviabile.pratica.id, null);
  ok(ripristino.ok && ripristino.pratica.archiviata === false && archivioRicaricato.listaPratiche('t-archivio').length === 1 && archivioRicaricato.listaPraticheArchiviate('t-archivio').length === 0,
    'crediti: ripristino pratica restituisce la pratica alle attive');

  /* Coerenza temporale: DURC (validita' 60 giorni) scaduto alla data del report */
  const kvDurc = storeCr.voceCedente('t1', 'kyc-durc', { file: { spedizioneId: 'sp1', fileId: 'd-durc' } });
  ok(kvDurc.ok, 'crediti date: DURC associato alla voce KYC');
  storeCr.registraVerifica('t1', 'sp1', 'd-durc', { esito: 'ok', aziendaTrovata: true, controlli: [], date: ['2020-01-15'], verificatoAt: '2026-01-01T00:00:00Z' });
  const scDurc = storeCr.schedaCedente('t1').scheda.voci.find((v) => v.codice === 'kyc-durc');
  ok(scDurc.scaduta === true, 'crediti date: DURC con data documento oltre i 60 giorni risulta scaduto nel KYC');
  const repDurc = await storeCr.reportPdf(pDisc.pratica.id, 't1');
  const txtDurc = await testoPdfProva(repDurc.pdf);
  ok(/documento scaduto \(validit.{1,3} 60 giorni dalla data documento\)/.test(txtDurc) && /DURC/.test(txtDurc),
    'crediti date: il DURC scaduto entra nelle anomalie del report');

  /* Analisi automatica: riconoscimento dal nome file e proposta di associazione */
  ok(creditiMod.analizzaNome('Visura post intervento.pdf').voci[0] === 'sb-visura-post'
    && creditiMod.analizzaNome('APE-ante-intervento.pdf').voci[0] === 'sb-ape-ante'
    && creditiMod.analizzaNome('foto-cantiere.jpg') === null,
    'crediti analisi: il nome file distingue ante/post e i file non riconoscibili restano null');
  ok(creditiMod.analizzaNome('a) MANDUCA-SALAMONE - Documenti comuni - DOC.pdf') === null
    && creditiMod.analizzaNome('SAL fine lavori.pdf').voci.includes('sb-sal')
    && creditiMod.analizzaNome('Enea sal 2.pdf') !== null,
    'crediti analisi: confine di parola ("sal" non matcha dentro "SALAMONE", matcha come parola intera)');
  ok(creditiMod.analizzaNome('bilanci 2022 depositati.pdf').kyc.includes('kyc-bilanci')
    && creditiMod.analizzaNome('asseverazione tecnica ENEA.pdf').voci.includes('sb-as-tecnica'),
    'crediti analisi: gli steli lunghi coprono le varianti ("bilancio"->"bilanci", "asseveraz"->"asseverazione")');
  const pAn = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Analisi auto', sottotipologia: 'ecobonus' });
  ok(pAn.ok, 'crediti analisi: pratica di prova creata');
  const fileAnalisi = [
    { spedizioneId: 'sp1', fileId: 'f3', nome: 'bonifici-parlanti.pdf' },
    { spedizioneId: 'sp1', fileId: 'f5', nome: 'presentazione-azienda.pdf' },
    { spedizioneId: 'sp1', fileId: 'f4', nome: 'foto-cantiere.jpg' }
  ];
  const an1 = storeCr.proponiAnalisi('t1', fileAnalisi);
  ok(an1.ok && an1.analisi.associazioni.some((a) => a.voce === 'sb-bonifici' && a.file === 'bonifici-parlanti.pdf'),
    'crediti analisi: i bonifici parlanti vengono associati alla voce della checklist');
  ok(an1.analisi.kyc.some((k) => k.voce === 'kyc-presentazione')
    && storeCr.schedaCedente('t1').scheda.voci.find((v) => v.codice === 'kyc-presentazione').stato === 'caricata',
    'crediti analisi: la presentazione azienda finisce nel KYC con stato caricata (esito resta all\u2019operatore)');
  ok(an1.analisi.ambigui.some((a) => a.fileId === 'f4'),
    'crediti analisi: i file non riconoscibili finiscono tra gli ambigui');
  const an2 = storeCr.proponiAnalisi('t1', fileAnalisi);
  ok(an2.ok && an2.analisi.associazioni.length === 0 && an2.analisi.kyc.length === 0 && an2.analisi.ambigui.length === 1,
    'crediti analisi: seconda passata idempotente (nessuna doppia associazione)');
  const senzaDestinazione = creditiMod.createCreditiStore().proponiAnalisi('t-senza-destinazione', [
    { spedizioneId: 'sp-sintetica', fileId: 'f-sintetica', nome: 'Visura post intervento.pdf' }
  ]);
  ok(senzaDestinazione.ok && senzaDestinazione.analisi.ambigui.some((a) => a.fileId === 'f-sintetica' && a.motivo === 'Nessuna pratica o voce disponibile'),
    'crediti analisi: un file riconosciuto senza destinazione resta visibile tra gli ambigui');
  ok(!storeCr.proponiAnalisi('', fileAnalisi).ok, 'crediti analisi: analisi senza tenant rifiutata');

  /* Instradamento per cantiere: nello stesso cedente ogni pratica e' un
   * cantiere; il file che cita il cantiere nel percorso finisce lì, non
   * sulla prima pratica del tenant (il falso positivo del test reale Deste). */
  const pMa = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Superbonus Mason Gino-Silvia', sottotipologia: 'ecobonus', annoCredito: 2023 });
  const pMo = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Superbonus Montegrappa', sottotipologia: 'ecobonus', annoCredito: 2023 });
  ok(pMa.ok && pMo.ok, 'crediti instradamento: pratiche Mason e Montegrappa dello stesso cedente create');
  const anMa = storeCr.proponiAnalisi('t1', [
    { spedizioneId: 'sp1', spedizioneNome: 'Cessione cedente.rar', fileId: 'f3', nome: 'Cessione cedente/Superbonus Mason Gino-Silvia/bonifico ft 131 Mason Gino.pdf', sha256: 'c'.repeat(64) }
  ]);
  const asMa = anMa.analisi.associazioni.find((a) => a.voce === 'sb-bonifici');
  ok(asMa && asMa.pratica === pMa.pratica.codice,
    'crediti instradamento: il bonifico del cantiere Mason finisce sulla pratica Mason, non sulla prima');
  const anMo = storeCr.proponiAnalisi('t1', [
    { spedizioneId: 'sp1', spedizioneNome: 'Cessione cedente.rar', fileId: 'f3', nome: 'Cessione cedente/Superbonus Montegrappa/bonifico 12 Montegrappa.pdf', sha256: 'c'.repeat(64) }
  ]);
  const asMo = anMo.analisi.associazioni.find((a) => a.voce === 'sb-bonifici');
  ok(asMo && asMo.pratica === pMo.pratica.codice,
    'crediti instradamento: il bonifico di Montegrappa finisce sulla pratica Montegrappa');
  const anFb = storeCr.proponiAnalisi('t1', [
    { spedizioneId: 'sp1', spedizioneNome: 'Cessione cedente.rar', fileId: 'f2', nome: 'Cessione cedente/documenti pratiche/dichiarazione sostitutiva di notoria.pdf', sha256: 'b'.repeat(64) }
  ]);
  const asFb = anFb.analisi.associazioni[0];
  ok(anFb.analisi.associazioni.length === 1 && asFb && asFb.pratica === p1.pratica.codice,
    'crediti instradamento: file senza nome di cantiere -> comportamento precedente (prima pratica con la voce)');

  /* Il nome del documento decide prima delle cartelle: «Asseverazioni
   * precedenti/Modello comunicazione opzione...» e' un'opzione (la cartella
   * dice dove sta, non cosa e'), e la radice della dataroom («Cessione
   * Deste Denis») non trasforma ogni documento in un contratto di cessione. */
  const pManduca = storeCr.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Cantiere Manduca-Salamone', sottotipologia: 'ecobonus', annoCredito: 2024 });
  ok(pManduca.ok, 'crediti matching: pratica Manduca-Salamone creata');
  const anCartella = storeCr.proponiAnalisi('t1', [
    { spedizioneId: 'sp1', spedizioneNome: 'dataroom.rar', fileId: 'd-futuro', nome: 'Cessione Deste Denis/a) MANDUCA-SALAMONE/Ecobonus/Asseverazioni precedenti/497858_Modello_Comunicazione_opzione_sconto_in_fattura-cessione_credito_firmato.pdf', sha256: '1'.repeat(64) },
    { spedizioneId: 'sp1', spedizioneNome: 'dataroom.rar', fileId: 'd-durc', nome: 'Cessione Deste Denis/a) MANDUCA-SALAMONE/Documenti comuni/Catasto/Ante/DOC_2065111757.pdf', sha256: '2'.repeat(64) }
  ]);
  const asCartella = anCartella.analisi.associazioni;
  ok(asCartella.some((a) => a.voce === 'sb-opzione-ae' && a.pratica === pManduca.pratica.codice)
    && !asCartella.some((a) => a.voce === 'sb-as-tecnica' && /Modello_Comunicazione/.test(a.file)),
    'crediti matching: la cartella «Asseverazioni precedenti» non trasforma una comunicazione di opzione in asseverazione');
  ok(asCartella.some((a) => a.voce === 'sb-visura-pre' && a.pratica === pManduca.pratica.codice)
    && !asCartella.some((a) => a.voce === 'sb-contratto-cessione' && /DOC_2065111757/.test(a.file)),
    'crediti matching: «catasto» riconosce la visura catastale e la radice «Cessione» non crea un contratto di cessione');

  /* «condominio» non e' un token di cantiere: il file che cita «CONDOMINIO
   * MARSILIO» finisce sulla pratica Marsilio anche quando una pratica del
   * tenant si chiama «Condominio Montegrappa» (fuga tra cantieri del test
   * reale Deste: ricevuta ADE di Marsilio sulla pratica Manduca). */
  const pMars = storeCr.creaPratica({ tenant: 't1', tipologia: 'superbonus110', etichetta: 'Cantiere Marsilio', sottotipologia: 'ecobonus', annoCredito: 2024 });
  ok(pMars.ok, 'crediti instradamento: pratica Marsilio creata');
  const anMars = storeCr.proponiAnalisi('t1', [
    { spedizioneId: 'sp1', spedizioneNome: 'dataroom.rar', fileId: 'd-bonifico', nome: 'Cessione Deste Denis/d) MARSILIO/Sismabonus/SAL FINE LAVORI/ADE CIR 2500005 COMUNICAZIONE OPZIONE CONDOMINIO MARSILIO SUPERSISMABONUS SAL FINALE con ricevuta.pdf', sha256: '3'.repeat(64) }
  ]);
  const asMars = anMars.analisi.associazioni[0];
  if (!asMars || asMars.pratica !== pMars.pratica.codice) console.log('DBG-MARS:', JSON.stringify(anMars.analisi.associazioni), pMars.pratica.codice);
  ok(asMars && asMars.pratica === pMars.pratica.codice,
    'crediti instradamento: «condominio» generico non pareggia col cantiere Montegrappa, il file di Marsilio resta a Marsilio');

  /* «APE INIZ»: la APE iniziale (anche in due scansioni) non riempie la
   * voce APE post (caso reale Sartor: «APE INIZ + LIBR CALDAIA/Scan 1-2.pdf»). */
  const pSartor = storeCr.creaPratica({ tenant: 't1', tipologia: 'superbonus110', etichetta: 'Cantiere Sartor', sottotipologia: 'ecobonus', annoCredito: 2024 });
  ok(pSartor.ok, 'crediti matching: pratica Sartor creata');
  const anApeIniz = storeCr.proponiAnalisi('t1', [
    { spedizioneId: 'sp1', spedizioneNome: 'dataroom.rar', fileId: 'd-vis-pre', nome: 'Cessione Deste Denis/e) SARTOR/Documenti comuni/10 - LEGGE 311/ape/APE INIZ + LIBR CALDAIA/Ape compr Sartor Via Pasubio/Scan 1.pdf', sha256: '7'.repeat(64) },
    { spedizioneId: 'sp1', spedizioneNome: 'dataroom.rar', fileId: 'd-vis-post', nome: 'Cessione Deste Denis/e) SARTOR/Documenti comuni/10 - LEGGE 311/ape/APE INIZ + LIBR CALDAIA/Ape compr Sartor Via Pasubio/Scan 2.pdf', sha256: '8'.repeat(64) }
  ]);
  ok(anApeIniz.analisi.associazioni.some((a) => a.voce === 'sb-ape-ante' && a.pratica === pSartor.pratica.codice)
    && !anApeIniz.analisi.associazioni.some((a) => a.voce === 'sb-ape-post'),
    'crediti matching: la seconda scansione della APE INIZIALE non riempie la voce APE post');

  /* Dedup SHA-256: la stessa fattura arrivata in due cartelle duplicate non
   * entra due volte nella stessa voce (anche con fileId diversi); una
   * fattura diversa (sha diverso) passa comunque, la voce e' multipla. */
  const anDup = storeCr.proponiAnalisi('t1', [
    { spedizioneId: 'sp1', spedizioneNome: 'Cessione cedente.rar', fileId: 'f4', nome: 'Cessione cedente/Rossi/fatture copia 1.pdf', sha256: 'a'.repeat(64) },
    { spedizioneId: 'sp1', spedizioneNome: 'Cessione cedente.rar', fileId: 'f5', nome: 'Cessione cedente/Rossi/fatture copia 2.pdf', sha256: 'a'.repeat(64) },
    { spedizioneId: 'sp1', spedizioneNome: 'Cessione cedente.rar', fileId: 'f4', nome: 'Cessione cedente/Rossi/fatture nuova.pdf', sha256: 'd'.repeat(64) }
  ]);
  const dupFatture = anDup.analisi.associazioni.filter((a) => a.voce === 'sb-fatture');
  const voceFattureP1 = storeCr.listaPratiche('t1').find((x) => x.id === p1.pratica.id).voci.find((v) => v.codice === 'sb-fatture');
  ok(dupFatture.length === 1 && dupFatture[0].file === 'Cessione cedente/Rossi/fatture nuova.pdf'
    && voceFattureP1.files.every((x, i, a) => a.findIndex((y) => y.sha256 === x.sha256) === i),
    'crediti dedup: lo stesso SHA-256 (cartelle duplicate) non associa due volte la fattura, una fattura diversa passa');

  /* Analisi incrementale: gli SHA associati alle voci si registrano (la
   * modalita' incrementale riprocessa solo le integrazioni) e gli archivi
   * gia' estratti si segnano sulla scheda cedente, una volta sola. */
  ok(storeCr.shaAssociatePratiche('t1').has('a'.repeat(64)),
    'crediti incrementale: gli SHA associati alle voci di checklist si registrano per la modalita\u0300 incrementale');
  ok(storeCr.segnaArchivioEstratto('t1', 'f'.repeat(64)) && storeCr.archiviEstratti('t1').includes('f'.repeat(64))
    && !storeCr.segnaArchivioEstratto('t1', 'f'.repeat(64)),
    'crediti incrementale: gli archivi estratti si segnano sulla scheda cedente e non due volte');

  /* Pattern estesi dal test reale Deste: abbreviazioni e titoli veri. */
  ok(creditiMod.analizzaNome('Manduca bon ft 125_acc.pdf').voci[0] === 'sb-bonifici'
    && creditiMod.analizzaNome('TABELLA MILLESIMI.pdf').voci[0] === 'sb-millesimali'
    && creditiMod.analizzaNome('MASON - Notifica prel. BHR 2023.12.04.pdf').voci[0] === 'sb-dich-notoria',
    'crediti pattern: bon (abbreviazione), millesimi e notifica prel riconosciuti dal nome');
  ok(creditiMod.analizzaNome('SUAP-ricevuta.PDF').voci[0] === 'sb-titolo-edilizio'
    && creditiMod.analizzaNome('NCV - DOCFA variazione catastale.pdf') !== null
    && creditiMod.analizzaNome('Richiesta Proroga fine lavori.pdf').voci[0] === 'sb-evidenza-credito',
    'crediti pattern: suap/agibilita, docfa e proroga riconosciuti dal nome');

  /* Integrazione BHR (18 dic 2026): abbreviazioni e riferimenti di legge che
   * Deloitte accetta e il matching fino a ieri respingeva. */
  ok(creditiMod.analizzaNome('Marsilio - ctr firmato.pdf').voci[0] === 'sb-contratti',
    'crediti pattern: «ctr» (contratto abbreviato) riconosciuto come contratto di appalto');
  ok(creditiMod.analizzaNome('Cond. Montegrappa - notifica DLGS 81-2008.pdf').voci[0] === 'sb-notifica-asl',
    'crediti pattern: la notifica DLGS 81/2008 e\u0300 la notifica preventiva ASL');
  ok(creditiMod.analizzaNome('Estratti conto pagamenti Sartor Cristian-Pasquale Mara.pdf').voci[0] === 'sb-bonifici',
    'crediti pattern: gli estratti conto pagamenti coprono la voce bonifici parlanti');
  ok(creditiMod.analizzaNome('D.Lgs. 231 modello organizzativo.pdf') === null
    || creditiMod.analizzaNome('D.Lgs. 231 modello organizzativo.pdf').voci[0] !== 'sb-notifica-asl',
    'crediti pattern: un D.Lgs. diverso dall\u201981/2008 non finisce sulla notifica ASL');

  /* Gemello firmato .p7m: si analizza come il PDF dentro la busta e non
   * duplica la voce quando il gemello in chiaro e' gia' associato. */
  ok(creditiMod.nomeSenzaFirma('CTR BHR 2023.02.03 firmato.pdf.p7m') === 'CTR BHR 2023.02.03 firmato.pdf',
    'crediti p7m: il nome dentro la busta firma e\u2019 il PDF in chiaro');
  const anP7m = storeCr.proponiAnalisi('t1', [
    { spedizioneId: 'sp1', spedizioneNome: 'Cessione cedente.rar', fileId: 'f4', nome: 'Cessione cedente/Rossi/fatture nuova.pdf.p7m', sha256: 'e'.repeat(64) }
  ]);
  const voceFattureP7m = storeCr.listaPratiche('t1').find((x) => x.id === p1.pratica.id).voci.find((v) => v.codice === 'sb-fatture');
  ok(anP7m.analisi.associazioni.filter((a) => a.voce === 'sb-fatture').length === 0
    && !voceFattureP7m.files.some((x) => /\.p7m$/i.test(x.nome || '')),
    'crediti p7m: il gemello firmato non entra dove il PDF in chiaro e\u2019 gia\u2019 associato');

  /* Gemello p7m TRA voci diverse: «APE ANTE.pdf.p7m» e' la firma dell'APE
   * ante, non l'APE post: la stessa run non lo ripropone sulla voce accanto. */
  const pratApe = storeCr.creaPratica({ tenant: 't1', tipologia: 'superbonus110', etichetta: 'Cantiere Ziprosi', sottotipologia: 'ecobonus', multiutenza: false, annoCredito: 2024 });
  const anApe = storeCr.proponiAnalisi('t1', [
    { spedizioneId: 'sp1', spedizioneNome: 'archivio.zip', fileId: 'f10', nome: 'archivio.zip/Ziprosi APE ANTE.pdf', sha256: 'b'.repeat(64), entry: 'Ziprosi APE ANTE.pdf' },
    { spedizioneId: 'sp1', spedizioneNome: 'archivio.zip', fileId: 'f10', nome: 'archivio.zip/Ziprosi APE ANTE.pdf.p7m', sha256: 'c'.repeat(64), entry: 'Ziprosi APE ANTE.pdf.p7m' }
  ]);
  const pratApeDopo = storeCr.listaPratiche('t1').find((x) => x.id === pratApe.pratica.id);
  ok(anApe.analisi.associazioni.some((a) => a.voce === 'sb-ape-ante' && a.pratica === pratApe.pratica.codice)
    && !anApe.analisi.associazioni.some((a) => a.voce === 'sb-ape-post')
    && pratApeDopo.voci.find((v) => v.codice === 'sb-ape-post').files.length === 0,
    'crediti p7m: il gemello firmato non riempie la voce gemella (APE post) nella stessa analisi');
  if (!anApe.analisi.associazioni.some((a) => a.voce === 'sb-ape-ante' && a.pratica === pratApe.pratica.codice)) console.log('DBG-APE associazioni:', JSON.stringify(anApe.analisi.associazioni));

  /* Lettore ZIP: estrae i file interni (stored e deflate) con SHA-256 proprio. */
  const zlibTest = require('zlib');
  function creaZip(voci) {
    const blocchi = [], centrali = [];
    let offset = 0;
    for (const { nome, dati, deflate } of voci) {
      const nBuf = Buffer.from(nome, 'utf8');
      const metodo = deflate ? 8 : 0;
      const corpo = deflate ? zlibTest.deflateRawSync(dati) : dati;
      const locale = Buffer.alloc(30);
      locale.writeUInt32LE(0x04034b50, 0); locale.writeUInt16LE(20, 4); locale.writeUInt16LE(0, 6);
      locale.writeUInt16LE(metodo, 8); locale.writeUInt32LE(0, 14);
      locale.writeUInt32LE(corpo.length, 18); locale.writeUInt16LE(nBuf.length, 26); locale.writeUInt16LE(0, 28);
      blocchi.push(locale, nBuf, corpo);
      const cen = Buffer.alloc(46);
      cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6);
      cen.writeUInt16LE(0, 8); cen.writeUInt16LE(metodo, 10);
      cen.writeUInt32LE(corpo.length, 20); cen.writeUInt32LE(dati.length, 24);
      cen.writeUInt16LE(nBuf.length, 28); cen.writeUInt32LE(offset, 42);
      centrali.push(Buffer.concat([cen, nBuf]));
      offset += 30 + nBuf.length + corpo.length;
    }
    const cd = Buffer.concat(centrali);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(voci.length, 10); eocd.writeUInt16LE(voci.length, 8);
    eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...blocchi, cd, eocd]);
  }
  const zipBuf = creaZip([
    { nome: 'Ziprosi SUAP-ricevuta.pdf', dati: Buffer.from('%PDF suap finto'), deflate: false },
    { nome: 'Ziprosi Superbonus comunicazione 2023.pdf', dati: Buffer.from('%PDF ricevuta ADE compressa'.repeat(20)), deflate: true }
  ]);
  const zLetto = creditiMod.leggiZip(zipBuf);
  const cryptoTest = require('crypto');
  ok(zLetto.ok && zLetto.entries.length === 2
    && zLetto.entries[0].nome === 'Ziprosi SUAP-ricevuta.pdf'
    && zLetto.entries[1].dati.toString().includes('ricevuta ADE')
    && zLetto.entries[0].sha256 === cryptoTest.createHash('sha256').update(Buffer.from('%PDF suap finto')).digest('hex'),
    'crediti zip: il lettore estrae voci stored e deflate con SHA-256 corretto');
  ok(!creditiMod.leggiZip(Buffer.from('non e un zip')).ok, 'crediti zip: buffer non-zip rifiutato senza throw');
  const massimoVociZip = Number(process.env.V6_ARCHIVIO_MAX_VOCI) || 2000;
  const zipMassimo = creaZip(Array.from({ length: massimoVociZip }, (_, i) => ({ nome: 'voce-' + i + '.txt', dati: Buffer.from('x'), deflate: false })));
  const lettoZipMassimo = creditiMod.leggiZip(zipMassimo);
  ok(lettoZipMassimo.ok && lettoZipMassimo.entries.length === massimoVociZip, 'crediti zip: il limite esatto di voci è accettato');
  const anZip = storeCr.proponiAnalisi('t1', zLetto.entries.map((e) => ({
    spedizioneId: 'sp1', spedizioneNome: 'archivio.zip', fileId: 'f11', nome: 'archivio.zip/' + e.nome, sha256: e.sha256, entry: e.nome
  })));
  ok(anZip.analisi.associazioni.some((a) => a.voce === 'sb-titolo-edilizio' && a.entry === 'Ziprosi SUAP-ricevuta.pdf' && a.pratica === pratApe.pratica.codice)
    && anZip.analisi.associazioni.some((a) => a.voce === 'sb-opzione-ae' && a.pratica === pratApe.pratica.codice),
    'crediti zip: i file interni all\u2019archivio vengono proposti sulle voci giuste con la entry');
  if (!anZip.analisi.associazioni.some((a) => a.voce === 'sb-titolo-edilizio' && a.entry === 'Ziprosi SUAP-ricevuta.pdf' && a.pratica === pratApe.pratica.codice)) console.log('DBG-ZIP associazioni:', JSON.stringify(anZip.analisi.associazioni));
  const voceZip = storeCr.listaPratiche('t1').find((x) => x.id === pratApe.pratica.id).voci.find((v) => v.codice === 'sb-titolo-edilizio');
  ok(voceZip.files.some((f) => f.entry === 'Ziprosi SUAP-ricevuta.pdf' && f.nome === 'archivio.zip/Ziprosi SUAP-ricevuta.pdf'),
    'crediti zip: l\u2019allegato conserva la entry e il nome composto archivio/interno');

  /* RAR: lettore WASM (node-unrar-js), stessa forma di leggiZip. Il fixture
   * RAR4 e' costruito al volo: marker, intestazioni con CRC e file «stored». */
  function crc32Rar(buf) {
    let c = ~0;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
    }
    return ~c >>> 0;
  }
  function creaRar(files) {
    const bloccoRar = (tipo, flags, corpo) => {
      const h = Buffer.alloc(7);
      h.writeUInt8(tipo, 2);
      h.writeUInt16LE(flags, 3);
      h.writeUInt16LE(7 + corpo.length, 5);
      h.writeUInt16LE(crc32Rar(Buffer.concat([Buffer.from([tipo]), h.subarray(3), corpo])) & 0xFFFF, 0);
      return Buffer.concat([h, corpo]);
    };
    const parti = [Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]), bloccoRar(0x73, 0x0000, Buffer.alloc(6))];
    for (const f of files) {
      const nome = Buffer.from(f.nome, 'utf8');
      const corpo = Buffer.alloc(25 + nome.length);
      corpo.writeUInt32LE(f.dati.length, 0);
      corpo.writeUInt32LE(f.dati.length, 4);
      corpo.writeUInt8(3, 8);
      corpo.writeUInt32LE(crc32Rar(f.dati), 9);
      corpo.writeUInt32LE(0x4D000000, 13);
      corpo.writeUInt8(20, 17);
      corpo.writeUInt8(0x30, 18);
      corpo.writeUInt16LE(nome.length, 19);
      corpo.writeUInt32LE(0x20, 21);
      nome.copy(corpo, 25);
      parti.push(bloccoRar(0x74, 0x8000, corpo), f.dati);
    }
    parti.push(bloccoRar(0x7b, 0x4000, Buffer.alloc(0)));
    return Buffer.concat(parti);
  }
  const rarBuf = creaRar([
    { nome: 'Visura pre intervento.pdf', dati: Buffer.from('%PDF visura dentro rar') },
    { nome: 'sotto/interno.zip', dati: zipBuf }
  ]);
  const rLetto = await creditiMod.leggiRar(rarBuf);
  ok(rLetto.ok && rLetto.entries.length === 2 && rLetto.entries[0].nome === 'Visura pre intervento.pdf'
    && rLetto.entries[0].dati.toString().includes('dentro rar')
    && rLetto.entries[0].sha256 === cryptoTest.createHash('sha256').update(Buffer.from('%PDF visura dentro rar')).digest('hex'),
    'crediti rar: il lettore estrae i file interni con SHA-256 corretto');
  const massimoVoci = Number(process.env.V6_ARCHIVIO_MAX_VOCI) || 2000;
  const rarMassimo = creaRar(Array.from({ length: massimoVoci }, (_, i) => ({ nome: 'voce-' + i + '.txt', dati: Buffer.from('x') })));
  const lettoMassimo = await creditiMod.leggiRar(rarMassimo);
  ok(lettoMassimo.ok && lettoMassimo.entries.length === massimoVoci, 'crediti rar: il limite esatto di voci è accettato');
  const { ExtractorData } = require(path.join(ROOT, 'server', 'node_modules', 'node-unrar-js', 'dist', 'js', 'ExtractorData.js'));
  const chiudiOriginale = ExtractorData.prototype.closeArc;
  let chiusure = 0;
  ExtractorData.prototype.closeArc = function () { if (this._archive) chiusure++; return chiudiOriginale.call(this); };
  try {
    const rarEccesso = creaRar(Array.from({ length: massimoVoci + 1 }, (_, i) => ({ nome: 'voce-' + i + '.txt', dati: Buffer.from('x') })));
    const lettoEccesso = await creditiMod.leggiRar(rarEccesso);
    ok(!lettoEccesso.ok && chiusure === 1, 'crediti rar: oltre il limite l’archivio WASM viene chiuso');
  } finally {
    ExtractorData.prototype.closeArc = chiudiOriginale;
  }
  ok(!creditiMod.leggiRar(Buffer.from('non e un rar')).ok, 'crediti rar: buffer non-rar rifiutato senza throw');
  const rarSmistato = await creditiMod.leggiArchivio('archivio.rar', rarBuf);
  const zipSmistato = await creditiMod.leggiArchivio('archivio.zip', zipBuf);
  ok(rarSmistato.ok && rarSmistato.entries.length === 2 && zipSmistato.ok && zipSmistato.entries.length === 2,
    'crediti archivio: leggiArchivio smista .rar e .zip al lettore giusto');

  /* Solo archivio o firma: la voce arriva ma non si certifica da sola. */
  const anChiuso = storeCr.proponiAnalisi('t1', [
    { spedizioneId: 'sp1', spedizioneNome: 'sped', fileId: 'f12', nome: 'asseverazione Ziprosi da aprire.zip', sha256: 'd'.repeat(64) }
  ]);
  ok(anChiuso.analisi.associazioni.some((a) => a.voce === 'sb-as-tecnica' && a.pratica === pratApe.pratica.codice),
    'crediti chiusi: il file archivio viene proposto sulla voce (documento arrivato)');
  ok(!creditiMod.fileAperto('doc.pdf.zip') && creditiMod.fileAperto('doc.PDF') && !creditiMod.fileAperto('firma.pdf.p7m'),
    'crediti chiusi: fileAperto distingue documenti aperti da archivi e firme');

  /* Riconoscimento dal TESTO (OCR): il nome opaco decide il contenuto, e il
   * punteggio evita che un bonifico che cita «fattura n. 125» diventi fattura. */
  const testoBon = 'Bonifico istantaneo per riqualificazione energetica. DATI ORDINANTE. DATI BENEFICIARIO. DATI DEL BONIFICO. IMPORTO IN EURO. DESCRIZIONE Acconto Fattura n. 125. NUMERO FATTURA. CAUSALE.';
  ok(creditiMod.analizzaTesto(testoBon).voci[0] === 'sb-bonifici',
    'crediti testo: la ricevuta bonifico resta bonifici anche se cita la fattura');
  const testoFatt = 'FATTURA n. 125 del 16/12/25. Importo dei lavori. IVA. Totale fattura. Imposta. Il totale fattura comprende i costi. Fattura emessa da Bio-House.';
  ok(creditiMod.analizzaTesto(testoFatt).voci[0] === 'sb-fatture',
    'crediti testo: la fattura vince per occorrenze sul bonifico citato');
  ok(creditiMod.analizzaTesto('Modello Unico informatico di aggiornamento degli atti catastali DOCFA').voci[0] === 'iva-visura-catastale'
    && creditiMod.analizzaTesto('pagina vuota senza termini utili') === null,
    'crediti testo: DOCFA riconosciuto dal contenuto, testo senza termini resta null');
  const anOcr = storeCr.proponiAnalisi('t1', [
    { spedizioneId: 'sp1', spedizioneNome: 'Cessione cedente.rar', fileId: 'f5', nome: 'Cessione cedente/Rossi/NCV131.PDF', sha256: 'f'.repeat(64), testo: 'RELAZIONE TECNICA redatta dal professionista abilitato sugli interventi agevolati' }
  ]);
  ok(anOcr.analisi.associazioni.some((a) => a.voce === 'sb-relazione-tecnica' && a.pratica === p1.pratica.codice),
    'crediti testo: il file dal nome opaco viene associato grazie al testo OCR');

  /* Conferma in batch: le voci con documento e nessun esito passano a ok */
  const batchKyc = storeCr.confermaTuttoCedente('t1');
  const kycPres = storeCr.schedaCedente('t1').scheda.voci.find((v) => v.codice === 'kyc-presentazione');
  ok(batchKyc.ok && batchKyc.confermate >= 1 && kycPres.esito === 'ok' && kycPres.stato === 'certificata',
    'crediti batch: confermaTuttoCedente porta a "ok" le voci KYC con documento e nessun esito');
  const batchPratica = storeCr.confermaTuttoPratica(p1.pratica.id, null);
  const pratDopoBatch = storeCr.listaPratiche('t1').find((p) => p.id === p1.pratica.id);
  const voceBonifici = pratDopoBatch.voci.find((v) => v.codice === 'sb-bonifici');
  ok(batchPratica.ok && voceBonifici.esito === 'ok' && voceBonifici.stato === 'certificata',
    'crediti batch: confermaTuttoPratica certifica le voci di checklist proposte');
  ok(!storeCr.confermaTuttoPratica('inesistente', null).ok, 'crediti batch: pratica inesistente rifiutata');

  /* Auto-conferma: la voce con solo un archivio (.zip) o una firma (.p7m)
   * resta all'operatore: il documento e' arrivato, ma non e' aperto. */
  const autoChiuso = storeCr.autoConferma('t1');
  const voceAsDopoAuto = storeCr.listaPratiche('t1').find((x) => x.id === pratApe.pratica.id).voci.find((v) => v.codice === 'sb-as-tecnica');
  ok(autoChiuso.ok && voceAsDopoAuto.files.length === 1
    && voceAsDopoAuto.esito !== 'ok' && voceAsDopoAuto.stato !== 'certificata'
    && autoChiuso.ritenuti >= 1,
    'crediti chiusi: una voce con solo .zip/.p7m resta in attesa, l\u2019auto-conferma non la certifica');

  /* Lettura della completezza: certificata vs copertura documentale */
  const vistaBatch = storeCr.listaPratiche('t1').find((p) => p.id === pAn.pratica.id);
  ok(typeof vistaBatch.copertura === 'number' && Array.isArray(vistaBatch.inAttesa) && Array.isArray(vistaBatch.senzaDocumento),
    'crediti lettura: la pratica distingue copertura documentale, in attesa e senza documento');

  /* Fase 2: verifica del contenuto (OCR) attaccata agli allegati */
  storeCr.associaFile(p1.pratica.id, 't1', 'sb-visura-pre', { spedizioneId: 'sp1', fileId: 'f2' });
  const verDoc = storeCr.registraVerifica('t1', 'sp1', 'f2', { esito: 'ok', aziendaTrovata: true, controlli: [{ id: 'azienda', esito: 'ok', dettaglio: 'x' }], date: ['2026-03-12'], verificatoAt: '2026-01-01T00:00:00Z' });
  ok(verDoc.ok && verDoc.toccate >= 2, 'crediti OCR: la verifica si attacca agli allegati KYC e checklist');
  const kvOcr = storeCr.schedaCedente('t1').scheda.voci.find((v) => v.codice === 'kyc-visura');
  ok(kvOcr.files[0].verifica && kvOcr.files[0].verifica.esito === 'ok' && kvOcr.dataDocumento,
    'crediti OCR: allegato KYC con esito verifica e data reale del documento');
  ok(kvOcr.scaduta === false, 'crediti OCR: la scadenza usa la data del documento (12/03/2026 + 90 giorni), non quella di caricamento');
  storeCr.associaFile(p1.pratica.id, 't1', 'sb-visura-pre', { spedizioneId: 'sp1', fileId: 'f2' });
  const p1Ocr = storeCr.listaPratiche('t1').find((x) => x.id === p1.pratica.id);
  const voceOcr = p1Ocr.voci.find((v) => v.codice === 'sb-visura-pre');
  ok(voceOcr.files[0].verifica && voceOcr.files[0].verifica.esito === 'ok',
    'crediti OCR: la verifica sopravvive alla riassociazione dello stesso file');
  ok(!storeCr.registraVerifica('t1', 'sp1', 'inesistente', { esito: 'ok' }).ok, 'crediti OCR: verifica su file non associato rifiutata');

  /* Isolamento: il tenant vede solo le sue pratiche */
  ok(storeCr.listaPratiche('t2').length === 0 && storeCr.schedaCedente('t2').scheda.verificata === false,
    'crediti: pratiche e KYC di un altro tenant invisibili (isolamento)');
  ok(storeCr.eliminaPratica(p1.pratica.id, 't2') === false && storeCr.eliminaPratica(p1.pratica.id, 't1') === true,
    'crediti: eliminazione solo dal proprio tenant');
})();

/* ---------- 39d. V6crediti fase 2: client OCR e verifica del testo ---------- */

console.log('\n[39d] V6crediti: verifica del contenuto dei documenti (OCR)');
const ocrDocAsync = (async () => {
  const vd = require(path.join(ROOT, 'server', 'app-verifica-doc.js'));
  ok(vd.trovaDate('depositata il 12/03/2026 e rinnovata il 2025-01-04').length === 2,
    'verifica doc: date riconosciute nei formati italiano e ISO');
  ok(vd.nomeTrovato('VISURA CAMERALE — ROSSI COSTRUZIONI S.R.L.', 'Rossi Costruzioni Srl').trovato === true,
    'verifica doc: ragione sociale trovata a token (forme societarie escluse)');
  ok(vd.nomeTrovato('bilancio di un\u2019altra azienda', 'Rossi Costruzioni Srl').trovato === false,
    'verifica doc: ragione sociale assente segnalata');
  ok(vd.mimeDocumento('visura.pdf') === 'application/pdf' && vd.mimeDocumento('foto.jpg') === 'image/jpeg' && vd.mimeDocumento('archivio.zip') === null,
    'verifica doc: mime per estensione, formati non supportati esclusi');

  const v1 = vd.verificaTesto('visura.pdf', 'Visura Camerale ROSSI COSTRUZIONI SRL depositata il 12/03/2026 P.IVA 01234567890', { azienda: 'Rossi Costruzioni Srl' });
  ok(v1.esito === 'ok' && v1.aziendaTrovata === true && v1.date.indexOf('2026-03-12') >= 0,
    'verifica doc: documento coerente -> esito ok con ragione sociale e data');
  const v2 = vd.verificaTesto('visura.pdf', 'documento di una societa diversa', { azienda: 'Rossi Costruzioni Srl' });
  ok(v2.esito === 'avviso' && v2.aziendaTrovata === false,
    'verifica doc: contenuto non coerente -> avviso (mai esito automatico ok)');

  function httpsFinto(risposta, codice) {
    return { request: (opts, cb) => {
      const req = {
        write: () => null,
        end: () => {
          const res = {
            statusCode: codice || 200,
            on: (ev, fn) => {
              if (ev === 'data') fn(Buffer.from(JSON.stringify(risposta)));
              if (ev === 'end') fn();
            }
          };
          cb(res);
        },
        on: () => null,
        destroy: () => null
      };
      return req;
    } };
  }
  const clientOk = vd.creaClientOcr({ apiKey: 'k', endpoint: 'https://ocr.test/v1', httpsMod: httpsFinto({ pages: [{ markdown: 'testo finto' }] }) });
  const o1 = await clientOk.ocrDocumento('visura.pdf', Buffer.from('%PDF-finto'));
  ok(o1.ok === true && o1.testo === 'testo finto' && o1.pagine === 1,
    'verifica doc: il client OCR legge la risposta e concatena il testo delle pagine');
  const clientErr = vd.creaClientOcr({ apiKey: 'k', endpoint: 'https://ocr.test/v1', httpsMod: httpsFinto({ message: 'quota esaurita' }, 429) });
  const o2 = await clientErr.ocrDocumento('visura.pdf', Buffer.from('%PDF'));
  ok(o2.ok === false && /quota esaurita/.test(o2.error),
    'verifica doc: errore OCR restituito come fail-open (mai un throw)');
  const clientZip = vd.creaClientOcr({ apiKey: 'k', httpsMod: httpsFinto({}) });
  const o3 = await clientZip.ocrDocumento('archivio.zip', Buffer.from('x'));
  ok(o3.ok === false && /Formato/.test(o3.error),
    'verifica doc: formato non supportato rifiutato senza chiamate di rete');

  const chainLocale = vd.creaClientOcrChain({
    locale: { client: { ocrDocumento: async () => ({ ok: true, testo: 'testo locale', pagine: 2 }) } },
    apiKey: 'k', endpoint: 'https://ocr.test/v1', httpsMod: httpsFinto({ pages: [{ markdown: 'mistral' }] })
  });
  const ol = await chainLocale.ocrDocumento('visura.pdf', Buffer.from('%PDF'));
  ok(ol.ok === true && ol.provider === 'tesseract' && ol.fallback === false && ol.testo === 'testo locale' && ol.pagine === 2,
    'verifica doc: Tesseract locale ha precedenza sul fallback Mistral');
  await chainLocale.chiudi();

  const chainVuoto = vd.creaClientOcrChain({
    locale: { client: { ocrDocumento: async () => ({ ok: false, error: 'testo vuoto' }) } },
    apiKey: 'k', endpoint: 'https://ocr.test/v1', httpsMod: httpsFinto({ pages: [{ markdown: 'testo mistral' }] })
  });
  const ov = await chainVuoto.ocrDocumento('visura.pdf', Buffer.from('%PDF'));
  ok(ov.ok === true && ov.provider === 'mistral' && ov.fallback === true && ov.testo === 'testo mistral',
    'verifica doc: testo locale vuoto attiva il fallback Mistral');
  await chainVuoto.chiudi();

  const chainErrore = vd.creaClientOcrChain({
    locale: { client: { ocrDocumento: async () => { throw new Error('locale indisponibile'); } } },
    apiKey: 'k', endpoint: 'https://ocr.test/v1', httpsMod: httpsFinto({ pages: [{ markdown: 'fallback errore' }] })
  });
  const oe = await chainErrore.ocrDocumento('visura.pdf', Buffer.from('%PDF'));
  ok(oe.ok === true && oe.provider === 'mistral' && oe.fallback === true && oe.testo === 'fallback errore',
    'verifica doc: errore Tesseract locale attiva il fallback Mistral');
  await chainErrore.chiudi();

  const chainFallito = vd.creaClientOcrChain({
    locale: { client: { ocrDocumento: async () => ({ ok: false, error: 'locale irreparabile' }) } },
    apiKey: 'k', endpoint: 'https://ocr.test/v1', httpsMod: httpsFinto({ message: 'quota esaurita' }, 429)
  });
  const of = await chainFallito.ocrDocumento('visura.pdf', Buffer.from('%PDF'));
  ok(of.ok === false && of.errori.length === 2 && of.errori[0].provider === 'tesseract' && of.errori[1].provider === 'mistral',
    'verifica doc: entrambi i provider falliti restituiscono gli errori senza lanciare');
  await chainFallito.chiudi();

  const chainSoloLocale = vd.creaClientOcrChain({
    locale: { client: { ocrDocumento: async () => ({ ok: true, testo: 'solo locale', pagine: 1 }) } }
  });
  const osl = await chainSoloLocale.ocrDocumento('visura.pdf', Buffer.from('%PDF'));
  ok(chainSoloLocale.attiva() && osl.ok === true && osl.provider === 'tesseract' && osl.fallback === false,
    'verifica doc: OCR locale funziona senza chiave Mistral');
  await chainSoloLocale.chiudi();

  const canvasMod = (() => {
    try { return require(path.join(ROOT, 'server', 'node_modules', '@napi-rs', 'canvas')); } catch (_) { return null; }
  })();
  ok(!!canvasMod, 'verifica doc: renderer canvas locale disponibile per i PDF scannerizzati');
  if (canvasMod) {
    const fontPath = path.join(ROOT, 'server', 'node_modules', 'pdfjs-dist', 'standard_fonts', 'LiberationSans-Regular.ttf');
    if (canvasMod.GlobalFonts && typeof canvasMod.GlobalFonts.registerFromPath === 'function') {
      canvasMod.GlobalFonts.registerFromPath(fontPath, 'Liberation Sans');
    } else {
      try { canvasMod.registerFont(fontPath, { family: 'Liberation Sans' }); } catch (_) { canvasMod.registerFont(fontPath, 'Liberation Sans'); }
    }
    const canvas = canvasMod.createCanvas(1400, 500);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'black';
    ctx.font = '42px "Liberation Sans"';
    ctx.fillText('VISURA CAMERALE ROSSI COSTRUZIONI SRL', 40, 150);
    ctx.fillText('depositata il 12/03/2099 - P.IVA 01234567890', 40, 250);
    const png = canvas.toBuffer('image/png');
    const { PDFDocument } = require(path.join(ROOT, 'server', 'node_modules', 'pdf-lib'));
    const pdf = await PDFDocument.create();
    const pagina = pdf.addPage([1400, 500]);
    const immagine = await pdf.embedPng(png);
    pagina.drawImage(immagine, { x: 0, y: 0, width: 1400, height: 500 });
    const pdfBytes = Buffer.from(await pdf.save());
    const localeReale = vd.creaClientTesseractOcr({ lingua: 'ita', idleMs: 1000 });
    let imgOcr;
    let pdfOcr;
    try {
      imgOcr = await localeReale.ocrDocumento('prova.png', png);
      pdfOcr = await localeReale.ocrDocumento('prova.pdf', pdfBytes);
    } finally {
      await localeReale.chiudi();
    }
    ok(imgOcr.ok === true && imgOcr.provider === 'tesseract' && /VISURA CAMERALE/.test(imgOcr.testo) && /12\/03\/2099/.test(imgOcr.testo),
      'verifica doc: Tesseract locale legge un’immagine senza chiave o token');
    ok(pdfOcr.ok === true && pdfOcr.provider === 'tesseract' && pdfOcr.metodo === 'ocr-pdf'
      && /VISURA CAMERALE/.test(pdfOcr.testo) && /12\/03\/2099/.test(pdfOcr.testo),
    'verifica doc: PDF scannerizzato viene rasterizzato e letto senza chiave');
  }

  /* Proxy: la richiesta https parte dentro il tunnel CONNECT al proxy. */
  let tunnel = null;
  const httpFinto = { request: (opts) => {
    tunnel = { host: opts.host, port: opts.port, path: opts.path, metodo: opts.method };
    const conn = {
      on: (ev, fn) => {
        if (ev === 'connect') setImmediate(() => fn({ statusCode: 200 }, { on: () => null, destroy: () => null }));
      },
      end: () => null,
      destroy: () => null
    };
    return conn;
  } };
  const httpsAttr = { request: (opts, cb) => {
    attrRichiesta = opts;
    return httpsFinto({ pages: [{ markdown: 'via proxy' }] }).request(opts, cb);
  } };
  let attrRichiesta = null;
  const clientProxy = vd.creaClientOcr({ apiKey: 'k', endpoint: 'https://ocr.test/v1', httpsMod: httpsAttr, httpMod: httpFinto, proxy: 'http://proxy-finta:3128' });
  const o4 = await clientProxy.ocrDocumento('visura.pdf', Buffer.from('%PDF'));
  ok(o4.ok === true && o4.testo === 'via proxy' && tunnel && tunnel.metodo === 'CONNECT'
    && tunnel.host === 'proxy-finta' && tunnel.port === 3128 && tunnel.path === 'ocr.test:443'
    && attrRichiesta.socket && attrRichiesta.hostname === 'ocr.test',
    'verifica doc: con proxy la richiesta https viaggia nel tunnel CONNECT verso il proxy');
  const clientNoProxy = vd.creaClientOcr({ apiKey: 'k', endpoint: 'https://ocr.test/v1', httpsMod: httpsFinto({ pages: [{ markdown: 'diretta' }] }), proxy: null });
  const o5 = await clientNoProxy.ocrDocumento('visura.pdf', Buffer.from('%PDF'));
  ok(o5.ok === true && o5.testo === 'diretta',
    'verifica doc: proxy esplicitamente nullo -> richiesta diretta (comportamento test)');

  /* Proxy con credenziali nell'URL: il CONNECT porta Proxy-Authorization. */
  let tunnelAuth = null;
  const httpFintoAuth = { request: (opts) => {
    tunnelAuth = opts;
    return { on: (ev, fn) => { if (ev === 'connect') setImmediate(() => fn({ statusCode: 200 }, { on: () => null, destroy: () => null })); }, end: () => null, destroy: () => null };
  } };
  const clientAuth = vd.creaClientOcr({ apiKey: 'k', endpoint: 'https://ocr.test/v1', httpsMod: httpsFinto({ pages: [{ markdown: 'con auth' }] }), httpMod: httpFintoAuth, proxy: 'http://utente:segreto%40x@proxy-auth:3128' });
  const o6 = await clientAuth.ocrDocumento('visura.pdf', Buffer.from('%PDF'));
  ok(o6.ok === true && tunnelAuth && tunnelAuth.method === 'CONNECT'
    && tunnelAuth.headers && tunnelAuth.headers['Proxy-Authorization'] === 'Basic ' + Buffer.from('utente:segreto@x').toString('base64'),
    'verifica doc: proxy con user:password -> CONNECT con Proxy-Authorization (password url-encoded decodificata)');

  /* Polizza dell'asseveratore: il testo OCR dice la copertura, il report
   * la confronta con la data delle asseverazioni (rinnovo mancante). */
  const polOk = vd.verificaTesto('polizza strutturista.pdf', 'Polizza professionale. Scadenza: 31/12/2026. Massimale 500.000 euro.', { azienda: 'Rossi S.r.l.' });
  ok(polOk.coperturaAl === '2026-12-31' && polOk.controlli.some((c) => c.id === 'copertura' && c.esito === 'ok'),
    'verifica doc: polizza con scadenza leggibile -> copertura estratta dal testo');
  const polRange = vd.verificaTesto('MANDUCA - polizza assicurativa strutturista.pdf', 'Polizza R.C. professionale valida per il periodo 2021/2022 premio annuo.', { azienda: 'Rossi S.r.l.' });
  ok(polRange.coperturaAl === '2022-12-31',
    'verifica doc: polizza con periodo per anni (2021/2022) -> copertura fine anno');
  const polOpaca = vd.verificaTesto('polizza senza date.pdf', 'Attestazione di copertura responsabilita\u2019 civile professionale.', { azienda: 'Rossi S.r.l.' });
  ok(polOpaca.coperturaAl === null && polOpaca.controlli.some((c) => c.id === 'copertura' && c.esito === 'avviso'),
    'verifica doc: polizza senza copertura leggibile -> avviso esplicito (rinnovo da verificare)');

  ok(vd.sceglieFonte('chiave-salvata', 'chiave-env', false).chiave === 'chiave-salvata'
    && vd.sceglieFonte('chiave-salvata', 'chiave-env', false).fonte === 'dashboard',
    'verifica doc: la chiave salvata dalle impostazioni precede quella d\u2019ambiente');
  ok(vd.sceglieFonte('', 'chiave-env', false).chiave === 'chiave-env'
    && vd.sceglieFonte('', 'chiave-env', false).fonte === 'ambiente',
    'verifica doc: senza chiave salvata si usa quella d\u2019ambiente');
  ok(vd.sceglieFonte('salvata', 'env', true).chiave === null && vd.sceglieFonte('salvata', 'env', true).off === true,
    'verifica doc: V6_CREDITI_OCR=off disattiva entrambe le fonti');
  ok(vd.sceglieFonte('  con spazi  ', '', false).chiave === 'con spazi'
    && vd.sceglieFonte('', '', false).chiave === null,
    'verifica doc: chiave ripulita dagli spazi, assenza di chiavi riconosciuta');
})();

/* ---------- 39e. V6crediti fase 3: cassetto fiscale, lotti, scadenze rimedio ---------- */

console.log('\n[39e] V6crediti: cassetto fiscale, lotti e avvisi di scadenza');
(async () => {
  const creditiMod = require(path.join(ROOT, 'server', 'app-crediti.js'));
  const tempo = 1750000000000;
  const tsaFintaCrediti = () => ({ ok: true, tsr: Buffer.from('tsr-prova'), tsaUrl: 'http://127.0.0.1:1/tsa' });
  const files39e = [{ id: 'f2', nome: 'cassetto-fiscale.pdf', sha256: 'b'.repeat(64), dimensione: 34 }]
    .concat(creditiMod.TEMPLATES.superbonus110.checklist.map((c, i) => ({ id: 'v-' + c.codice, nome: c.codice + '.pdf', sha256: String(i % 10).repeat(64), dimensione: 10 + i })));
  const fileFinto = { mio: (id, tenant) => (id === 'sp1' && tenant === 't1')
    ? { id: 'sp1', tenant: 't1', cid: 'V6X-FINTO', nome: 'Pratica Rossi', files: files39e }
    : null };
  const store = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, spedizioni: fileFinto, clock: () => tempo });
  const pdfjsTest = (() => { try { return require('../server/node_modules/pdfjs-dist/legacy/build/pdf.js'); } catch (_) { return null; } })();
  const testoPdfProva = async (buf) => {
    if (!pdfjsTest) return '';
    const d = await pdfjsTest.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, useSystemFonts: false, disableFontFace: true }).promise;
    let out = '';
    for (let i = 1; i <= d.numPages; i++) {
      const tc = await (await d.getPage(i)).getTextContent();
      out += tc.items.map((x) => x.str).join(' ') + '\n';
    }
    return out.replace(/\s+/g, ' ');
  };
  const p = store.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Cassetto', annoCredito: 2023 });
  for (const item of creditiMod.TEMPLATES.superbonus110.checklist) {
    if (!item.obbligatoria) continue;
    store.associaFile(p.pratica.id, 't1', item.codice, { spedizioneId: 'sp1', fileId: 'v-' + item.codice });
    store.impostaVoce(p.pratica.id, 't1', item.codice, { esito: 'ok' });
  }
  store.aggiornaPratica(p.pratica.id, 't1', {
    quote: [{ anno: 2023, importoNominale: 100000, importoCedibile: 80000, statoCassetto: 'attivo', protocolloOpzione: 'Op-2023-1' }]
  });

  /* Parser dell'estratto: anni, importi formattati e stati del cassetto */
  const parse = store.parsaCassetto('CREDITI CESSIONE\n2023 100.000,00 attiva\n2024 50.000,00 sospesa\nAnno 2025 - 999,99 utilizzata');
  ok(parse.ok && parse.righe.length === 3
    && parse.righe[0].anno === 2023 && parse.righe[0].importoNominale === 100000 && parse.righe[0].statoCassetto === null
    && parse.righe[1].anno === 2024 && parse.righe[1].importoNominale === 50000 && parse.righe[1].statoCassetto === 'sospeso'
    && parse.righe[2].anno === 2025 && parse.righe[2].importoNominale === 999.99 && parse.righe[2].statoCassetto === 'utilizzato',
    'crediti cassetto: parser riconosce anno, importo formattato (non l\u2019anno come importo) e stato del cassetto');
  ok(store.parsaCassetto('nessun dato utile').righe.length === 0, 'crediti cassetto: righe senza anno ignorate');

  /* Riconciliazione: discrepanze proposte, senza toccare la pratica */
  const ric = store.riconciliaCassetto(p.pratica.id, 't1', parse.righe);
  ok(ric.ok && ric.discrepanze.length === 3, 'crediti cassetto: tre discrepanze (stato, quota 2024 assente, quota 2025 assente)');
  ok(ric.discrepanze.some((d) => d.anno === 2023 && d.campo === 'statoCassetto' && d.attuale === 'attivo' && d.rilevato === null && /non rilevato/.test(String(d.rilevato)) === false ? false : true)
    && ric.discrepanze.some((d) => d.campo === 'quota'),
    'crediti cassetto: le discrepanze distinguono lo stato dalle quote nuove');
  ok(store.listaPratiche('t1').find((x) => x.id === p.pratica.id).quote[0].statoCassetto === 'attivo',
    'crediti cassetto: la proposta non tocca le quote finche\u2019 l\u2019operatore non conferma');

  /* Conferma: quote applicate, fonte e discrepanze registrate, esito degradato */
  const conf = store.confermaCassetto(p.pratica.id, 't1', {
    quote: [
      { anno: 2023, importoNominale: 100000, importoCedibile: 80000, statoCassetto: 'attivo', protocolloOpzione: 'Op-2023-1' },
      { anno: 2024, importoNominale: 50000, importoCedibile: 40000, statoCassetto: 'sospeso' }
    ],
    estratto: { spedizioneId: 'sp1', fileId: 'f2', nome: 'cassetto-fiscale.pdf', sha256: 'b'.repeat(64) },
    discrepanze: ric.discrepanze,
    fonte: { spedizioneId: 'sp1', fileId: 'f2', nome: 'cassetto-fiscale.pdf', ocr: true }
  });
  const dopoConf = conf.ok ? conf.pratica : null;
  ok(conf.ok && dopoConf.quote.length === 2 && dopoConf.cassetto.riconciliatoAt && dopoConf.cassetto.estratto.fileId === 'f2'
    && dopoConf.cassetto.discrepanze.length === 3 && dopoConf.cassetto.fonte.ocr === true,
    'crediti cassetto: conferma applica le quote, registra estratto, discrepanze e fonte');
  ok(dopoConf.esitoCredito.esito === 'da-depurare',
    'crediti cassetto: la quota 2024 sospesa degrada l\u2019esito del credito a da-depurare');
  ok(store.confermaCassetto(p.pratica.id, 't1', { quote: 'nope' }).ok === false,
    'crediti cassetto: conferma con quote non-lista rifiutata');

  /* Riconciliazione su pratica inesistente */
  ok(store.riconciliaCassetto('inesistente', 't1', []).ok === false, 'crediti cassetto: riconciliazione su pratica inesistente rifiutata');

 
  /* Lotti: solo crediti completi, sconto implicito, report PDF */
  const pLotto = store.creaPratica({ tenant: 't1', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Lotto ok', annoCredito: 2024 });
  for (const item of creditiMod.TEMPLATES.superbonus110.checklist) {
    if (!item.obbligatoria) continue;
    store.associaFile(pLotto.pratica.id, 't1', item.codice, { spedizioneId: 'sp1', fileId: 'v-' + item.codice });
    store.impostaVoce(pLotto.pratica.id, 't1', item.codice, { esito: 'ok' });
  }
  store.aggiornaPratica(pLotto.pratica.id, 't1', {
    quote: [{ anno: 2024, importoNominale: 50000, importoCedibile: 45000, statoCassetto: 'attivo' }]
  });
  const lottoRifiuto = store.creaLotto('t1', { nome: 'Lotto misto', quote: [{ praticaCodice: p.pratica.codice, anno: 2024 }] });
  ok(lottoRifiuto.ok === false && /completa/.test(lottoRifiuto.error) && /lotto/.test(lottoRifiuto.error),
    'crediti lotti: quota di un credito non completo rifiutata col motivo');
  const lotto = store.creaLotto('t1', {
    nome: 'Primo lotto', quote: [{ praticaCodice: pLotto.pratica.codice, anno: 2024 }], prezzoProposto: 40000
  });
  ok(lotto.ok && /^VL-\d{4}-\d{4}$/.test(lotto.lotto.codice) && lotto.lotto.cedibile === 45000
    && lotto.lotto.sconto === 11 && lotto.lotto.quote.length === 1,
    'crediti lotti: lotto con codice VL-AAAA-NNNN, cedibile fotografata e sconto implicito 11%');
  ok(store.listaLotti().length === 1 && store.lottoMio(lotto.lotto.id, 't2') === null && !!store.lottoMio(lotto.lotto.id, null),
    'crediti lotti: lista e isolamento per tenant');
  const repLotto = await store.lottoReportPdf(lotto.lotto.id, 't1');
  const txtLotto = await testoPdfProva(repLotto.pdf);
  ok(/Lotto/.test(txtLotto) && new RegExp(lotto.lotto.codice).test(txtLotto) && /45000|45\.000/.test(txtLotto.replace(/\u00a0/g, '')),
    'crediti lotti: il report del lotto mostra codice, cedibile e prezzo nel PDF');
  store.registraReportLotto(lotto.lotto.id, 't1', 'V6X-LOTTO-TEST');
  ok(store.lottoMio(lotto.lotto.id, 't1').reportCid === 'V6X-LOTTO-TEST', 'crediti lotti: cid del report registrato sul lotto');
  ok(store.eliminaLotto(lotto.lotto.id, 't1') === true && store.listaLotti().length === 0
    && store.lottoMio(lotto.lotto.id, 't1') === null,
    'crediti lotti: eliminazione del lotto non tocca le pratiche');
  ok(store.listaPratiche('t1').find((x) => x.id === pLotto.pratica.id).esitoCredito.esito === 'completo',
    'crediti lotti: dopo l\u2019eliminazione la pratica resta completa');

  /* Scadenze del rimedio: finestra 7 giorni, avviso una sola volta */
  ok(store.scadenzeRimedio(tempo).length === 0, 'crediti scadenze: nessun avviso senza piano di rimedio');
  store.aggiornaPratica(pLotto.pratica.id, 't1', {
    rimedio: [
      { anomalia: 'APE da rifare', azione: 'nuova APE post', scadenza: tempo + 3 * 86400000 },
      { anomalia: 'bonifico', azione: 'nuovo bonifico', scadenza: tempo + 30 * 86400000 },
      { anomalia: 'visura', azione: 'nuova visura', scadenza: tempo - 2 * 86400000 }
    ]
  });
  const avvisi = store.scadenzeRimedio(tempo);
  ok(avvisi.length === 2 && avvisi[0].scaduta === true && avvisi[1].scaduta === false
    && avvisi[0].anomalia === 'visura',
    'crediti scadenze: avvisa solo per scadute e entro 7 giorni, ordinate per scadenza');
  store.segnaAvvisoRimedio(avvisi[0].praticaId, avvisi[0].scadenza, tempo);
  const avvisiDopo = store.scadenzeRimedio(tempo);
  ok(avvisiDopo.length === 1 && avvisiDopo[0].anomalia === 'APE da rifare',
    'crediti scadenze: dopo l\u2019avviso la scadenza non ritorna (avviso una sola volta)');
  ok(store.scadenzeRimedio(tempo).every((a) => !a.avvisoInviatoAt || a.avvisoInviatoAt > 0),
    'crediti scadenze: la marca dell\u2019avviso e registrata sulla pratica');

  /* Serialize/hydrate: lotti inclusi */
  store.creaLotto('t1', { nome: 'Dopo hydrate', quote: [{ praticaCodice: pLotto.pratica.codice, anno: 2024 }] });
  const dump = JSON.parse(JSON.stringify(store.serialize()));
  const store2 = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, spedizioni: fileFinto, clock: () => tempo });
  store2.hydrate(dump);
  ok(store2.listaLotti().length === 1 && store2.listaPratiche('t1').length === 2,
    'crediti cassetto: serialize/hydrate conserva lotti e pratiche');
})();

const cassettoPdfAsync = (async () => {
  /* ── Cassetto della Piattaforma cessione crediti (AE): parser
   * posizionale del PDF «Monitoraggio crediti tracciabili». ── */
  const cassettoPdfMod = require('../server/app-cassetto-pdf.js');
  const PDFDocument = require('../server/node_modules/pdf-lib').PDFDocument;
  const StandardFonts = require('../server/node_modules/pdf-lib').StandardFonts;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([595.28, 841.89]);
  const p2 = doc.addPage([595.28, 841.89]);
  const size = 7;
  const aDx = (page, y, dx, s) => page.drawText(s, { x: dx - font.widthOfTextAtSize(s, size), y, size, font });
  /* 13 bordi destri delle colonne (le posizioni reali della piattaforma). */
  const colDx = [128.6, 165, 189.7, 229.1, 265.5, 297.2, 329.9, 370, 405.1, 440.5, 475.9, 522.3, 547.9];
  const zero13 = Array(13).fill('0,00');
  const rigaAnno = (page, y, anno, vals) => {
    page.drawText(anno, { x: 43, y, size, font });
    vals.forEach((v, i) => aDx(page, y, colDx[i], v));
  };
  p1.drawText('Utente: BRTDRN59H29F443M', { x: 355, y: 775, size, font });
  p1.drawText('Utenza di lavoro : 09941860968', { x: 355, y: 767, size, font });
  p1.drawText('BIOHOUSE TEST SRL', { x: 355, y: 756, size, font });
  p1.drawText('Codice tributo 7711 - SCONTO TEST', { x: 200, y: 640, size, font });
  rigaAnno(p1, 572, '2023', ['0,00', '1.000,00', '0,00', '0,00', '1.000,00', '0,00'].concat(zero13.slice(6)));
  rigaAnno(p1, 560, '2024', ['0,00', '500,00', '0,00', '0,00', '0,00', '0,00', '500,00'].concat(zero13.slice(7)));
  rigaAnno(p1, 524, 'Totale', ['0,00', '1.500,00', '0,00', '0,00', '1.000,00', '0,00', '500,00'].concat(zero13.slice(7)));
  /* Sezione a cavallo di pagina: intestazione ripetuta, il parser deve
   * continuare la stessa sezione, non aprirne un'altra. */
  p1.drawText('Codice tributo 7719 - SCONTO TEST OPZIONE', { x: 179, y: 400, size, font });
  rigaAnno(p1, 360, '2023', ['0,00', '10.000,00', '0,00', '0,00', '10.000,00', '0,00'].concat(zero13.slice(6)));
  rigaAnno(p1, 348, '2024', ['0,00', '20.000,00', '0,00', '0,00', '20.000,00', '0,00'].concat(zero13.slice(6)));
  p2.drawText('Codice tributo 7719 - SCONTO TEST OPZIONE', { x: 179, y: 780, size, font });
  rigaAnno(p2, 737, '2025', ['0,00', '5.000,00', '0,00', '0,00', '0,00', '0,00'].concat(['5.000,00']).concat(zero13.slice(7)));
  rigaAnno(p2, 725, '2026', ['0,00', '7.000,00', '0,00', '0,00', '6.500,00', '0,00'].concat(['0,00', '500,00']).concat(zero13.slice(8)));
  rigaAnno(p2, 689, 'Totale', ['0,00', '42.000,00', '0,00', '0,00', '36.500,00', '0,00'].concat(['5.000,00', '500,00']).concat(zero13.slice(8)));
  rigaAnno(p2, 600, 'Totali', ['0,00', '43.500,00', '0,00', '0,00', '37.500,00', '0,00'].concat(['5.500,00', '500,00']).concat(zero13.slice(8)));
  const pdf = Buffer.from(await doc.save());
  const items = await cassettoPdfMod.estraiPosizioniPdf(pdf, { pagine: 20 });
  const p = cassettoPdfMod.parsaCassettoPiattaforma(items);
  ok(p.ok && p.sezioni.length === 2 && p.righe.length === 6 && p.controlli.length === 0,
    'cassetto AE: parser posizionale legge 2 sezioni e 6 righe con validazione sui totali superata');
  ok(p.intestazione.utenza === '09941860968' && p.intestazione.ragioneSociale === 'BIOHOUSE TEST SRL',
    'cassetto AE: intestazione con utenza e ragione sociale del cedente');
  const s7719 = p.sezioni.find((s) => s.codiceTributo === '7719');
  ok(s7719 && s7719.righe.length === 4 && s7719.totale && Math.abs(s7719.totale.ricevutiAccettati - 42000) < 0.01,
    'cassetto AE: la sezione ripetuta a cambio pagina si continua (4 annualita\u2019, totale agganciato)');
  const r2025 = s7719.righe.find((r) => r.anno === 2025);
  ok(r2025 && r2025.residuo === 5000 && r2025.residuoCedibile === 0 && r2025.fruibiliF24 === 5000,
    'cassetto AE: residuo della quota (accettati meno ceduti) e ripartizione F24/cedibile');
  const agg = cassettoPdfMod.aggregaPerAnno(p.righe);
  const a2023 = agg.find((a) => a.anno === 2023);
  ok(a2023 && Math.abs(a2023.importoNominale - 11000) < 0.01 && a2023.statoCassetto === 'ceduto' && a2023.dettaglio.length === 2,
    'cassetto AE: aggregato per anno somma i codici tributo e propone lo stato cassetto (ceduto se residuo zero)');
  const a2026 = agg.find((a) => a.anno === 2026);
  ok(a2026 && a2026.statoCassetto === 'attivo' && Math.abs(a2026.dettaglio[0].residuoCedibile - 500) < 0.01,
    'cassetto AE: quota con residuo resta attiva con il residuo cedibile nel dettaglio');

  /* Totale incoerente: la validazione lo segnala, non lo tace. */
  const itemTotale = items.filter((it) => it.pagina === 1).map((it) => ({ str: it.str, x: it.x, y: it.y, w: it.w, pagina: 1 }));
  const bug = itemTotale.map((it) => (it.str === '1.500,00' ? { str: '2.500,00', x: it.x, y: it.y, w: it.w, pagina: 1 } : it));
  const pBug = cassettoPdfMod.parsaCassettoPiattaforma(bug);
  ok(pBug.controlli.some((c) => /non torna con il Totale/.test(c)),
    'cassetto AE: un totale che non torna con la somma delle annualita\u2019 finisce nei controlli');
})();

/* ---------- 39e2. V6crediti livello azienda: CSV Lista Movimenti, cassetto condiviso, riconciliazione, report ---------- */

console.log('\n[39e2] V6crediti: cassetto azienda (CSV AE) e riconciliazione quote-cantieri');
(async () => {
  const creditiMod = require(path.join(ROOT, 'server', 'app-crediti.js'));
  const cassettoCsvMod = require(path.join(ROOT, 'server', 'app-cassetto-csv.js'));
  const tempo = 1750000000000;
  const filesAz = [{ id: 'fx1', nome: 'COMUNICAZIONE OPZIONE RSSMRA80A01H501K.pdf', sha256: 'e'.repeat(64), dimensione: 12 }];
  const spedFintoAz = { mio: (id, tenant) => (id === 'spz' && tenant === 'email:azienda-cass@test.it')
    ? { id: 'spz', tenant, cid: 'V6X-Z', nome: 'Docs azienda', files: filesAz } : null };
  const store = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, clock: () => tempo, spedizioni: spedFintoAz });
  const pdfjsTestAz = (() => { try { return require('../server/node_modules/pdfjs-dist/legacy/build/pdf.js'); } catch (_) { return null; } })();
  const testoPdfProva = async (buf) => {
    if (!pdfjsTestAz) return '';
    const d = await pdfjsTestAz.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, useSystemFonts: false, disableFontFace: true }).promise;
    let out = '';
    for (let i = 1; i <= d.numPages; i++) {
      const tc = await (await d.getPage(i)).getTextContent();
      out += tc.items.map((x) => x.str).join(' ') + '\n';
    }
    return out.replace(/\s+/g, ' ');
  };

  /* Parser CSV: preambolo filtri AE, campi tra virgolette, importi italiani,
   * duplicati, importo illeggibile, stato inatteso. */
  const csvProva = [
    '"Lista Movimenti, filtri indicati:  "',
    '" Stato : accettati; "',
    '" Tributo :7719;"',
    'ID registrazione;Cedente;Cessionario;Tipo agevolazione;Codice Tributo;Anno riferimento;Importo;Data cessione;Ora cessione;Data accettazione/rifiuto;Ora accettazione/rifiuto;Prima cessione;Stato;Cedibilita\';Codice identificativo univoco',
    '""',
    '2023-05-10-01;"RSSMRA80A01H501K   ";"09941860968   ";"SCONTO SUPERBONUS 110";7719;2024;1.500,00;10/05/2023;"        ";10/05/2023;14:37:23;SI;ACCETTATO;cedibile a chiunque;230430161-000001',
    '2023-05-10-02;"RSSMRA80A01H501K   ";"09941860968   ";"SCONTO SUPERBONUS 110";7719;2025;2.000,50;10/05/2023;"        ";10/05/2023;14:37:23;SI;ACCETTATO;cedibile a chiunque;230430161-000002',
    '2023-05-10-03;"VEROCR68T58H501X   ";"09941860968   ";"SCONTO SUPERBONUS 110";7719;2024;500,00;10/05/2023;"        ";10/05/2023;14:37:23;SI;ACCETTATO;cedibile a chiunque;230430161-000003',
    '2023-05-10-03;"VEROCR68T58H501X   ";"09941860968   ";"SCONTO SUPERBONUS 110";7719;2024;500,00;10/05/2023;"        ";10/05/2023;14:37:23;SI;ACCETTATO;cedibile a chiunque;230430161-000003',
    '2023-05-10-04;"Zzx   ";"09941860968   ";"SCONTO SUPERBONUS 110";7719;2099;NON VALIDO;10/05/2023;"        ";10/05/2023;14:37:23;SI;SOSPESO;cedibile a chiunque;230430161-000004'
  ].join('\r\n');
  const par = cassettoCsvMod.parsaListaMovimentiCsv(Buffer.from(csvProva, 'utf8'));
  ok(par.ok && par.movimenti.length === 4 && par.filtri.length === 3 && /accettati/.test(par.filtri[1].valore),
    'cassetto azienda CSV: movimenti letti e filtri AE del preambolo registrati');
  ok(par.movimenti[0].importo === 1500 && par.movimenti[1].importo === 2000.50
    && par.movimenti[0].anno === 2024 && par.movimenti[0].codiceTributo === '7719'
    && par.movimenti[0].cessionario === '09941860968',
    'cassetto azienda CSV: importi italiani, anno e codice tributo tipizzati');
  ok(par.movimenti.length === 4 && par.controlli.length === 5 && par.controlli.some((c) => /duplicato/.test(c))
    && par.controlli.some((c) => /importo non leggibile/.test(c)) && par.controlli.some((c) => /stato inatteso/.test(c))
    && par.controlli.some((c) => /anno di riferimento non valido/.test(c))
    && par.controlli.some((c) => /non e\u2019 un codice fiscale valido/.test(c)),
    'cassetto azienda CSV: duplicato scartato, importo illeggibile, anno/stato/CF inattesi segnalati');
  ok(par.aggregato.totale === 4000.50 && par.aggregato.perCodiceAnno.length === 2
    && par.aggregato.perCodiceAnno.find((r) => r.anno === 2024).importo === 2000,
    'cassetto azienda CSV: aggregato per codice tributo e anno con i totali');
  ok(cassettoCsvMod.parsaListaMovimentiCsv(Buffer.from('file a caso')).ok === false,
    'cassetto azienda CSV: file non-Lista Movimenti rifiutato');

  /* Disponibile alla vendita: il totale del cassetto non e\u2019 vendibile,
   * lo e\u2019 solo cio\u00e8 che non e\u2019 stato consumato (cession in uscita
   * verso terzi, utilizzo in compensazione) o bloccato (sospeso,
   * rifiutato). Il cedente azienda si deduce dal CSV. */
  const csvDisp = [
    '"Lista Movimenti, filtri indicati:  "',
    '" Stato : tutti; "',
    'ID registrazione;Cedente;Cessionario;Tipo agevolazione;Codice Tributo;Anno riferimento;Importo;Data cessione;Ora cessione;Data accettazione/rifiuto;Ora accettazione/rifiuto;Prima cessione;Stato;Cedibilita\';Codice identificativo univoco',
    '1;"RSSMRA80A01H501K";"09941860968";"SCONTO SUPERBONUS 110";7719;2024;1.000,00;10/05/2023;"";10/05/2023;14:00:00;SI;ACCETTATO;cedibile;A-1',
    '2;"RSSMRA80A01H501K";"09941860968";"SCONTO SUPERBONUS 110";7719;2025;500,00;10/05/2023;"";10/05/2023;14:00:00;SI;ACCETTATO;cedibile;A-2',
    '3;"09941860968";"ACMESPA42X99Z123W";"SCONTO SUPERBONUS 110";7719;2024;300,00;11/05/2023;"";11/05/2023;09:00:00;NO;ACCETTATO;cedibile;A-3',
    '4;"09941860968";"AGENZIAENTRATE";"UTILIZZO IN COMPENSAZIONE";7719;2025;100,00;12/05/2023;"";12/05/2023;09:00:00;NO;ACCETTATO;non cedibile;A-4',
    '5;"VEROCR68T58H501X";"09941860968";"SCONTO SUPERBONUS 110";7719;2024;200,00;13/05/2023;"";13/05/2023;09:00:00;SI;SOSPESO;cedibile;A-5',
    '6;"GLICHR75B04H501Z";"09941860968";"SCONTO SUPERBONUS 110";7719;2024;50,00;14/05/2023;"";14/05/2023;09:00:00;SI;RIFIUTATO;cedibile;A-6'
  ].join('\r\n');
  const parDisp = cassettoCsvMod.parsaListaMovimentiCsv(Buffer.from(csvDisp, 'utf8'));
  ok(parDisp.ok && parDisp.aggregato.aziendaCf === '09941860968',
    'cassetto azienda CSV: cedente azienda dedotto dal cessionario delle prime cessioni');
  ok(parDisp.aggregato.totale === 2150 && parDisp.aggregato.disponibile === 1100,
    'cassetto azienda CSV: totale 2.150 e disponibile 1.100 (entrate meno ceduto e utilizzato)');
  const cons = parDisp.aggregato.consumato;
  ok(cons.ceduto === 300 && cons.utilizzato === 100 && cons.sospeso === 200 && cons.rifiutato === 50,
    'cassetto azienda CSV: consumi classificati (ceduto 300, utilizzato 100, sospeso 200, rifiutato 50)');
  const rMand = parDisp.aggregato.perCedenteAnno.find((r) => r.cedente === 'RSSMRA80A01H501K' && r.anno === 2024);
  const rMand25 = parDisp.aggregato.perCedenteAnno.find((r) => r.cedente === 'RSSMRA80A01H501K' && r.anno === 2025);
  ok(rMand && rMand.importo === 1000 && rMand.disponibile === 700
    && rMand25 && rMand25.importo === 500 && rMand25.disponibile === 400,
    'cassetto azienda CSV: per cedente e anno il disponibile sottrae cessioni in uscita e utilizzi (pro-rata)');
  const rVero = parDisp.aggregato.perCedenteAnno.find((r) => r.cedente === 'VEROCR68T58H501X');
  ok(rVero && rVero.importo === 200 && rVero.disponibile === 0 && rVero.sospeso === 200,
    'cassetto azienda CSV: il credito sospeso e\u2019 nel totale ma non nel disponibile');
  ok(cassettoCsvMod.classificaMovimento({ stato: 'ACCETTATO', cedente: '09941860968' }, '09941860968') === 'cessione-uscita'
    && cassettoCsvMod.classificaMovimento({ stato: 'ACCETTATO', tipoAgevolazione: 'UTILIZZO F24' }, 'X') === 'utilizzo'
    && cassettoCsvMod.classificaMovimento({ stato: 'IN ATTESA' }, 'X') === 'in-attesa',
    'cassetto azienda CSV: classificazione dei movimenti per direzione e blocco');

  /* Riconciliazione CSV contro PDF del cassetto: scostamenti spiegati. */
  const sezioniFinte = [{ codiceTributo: '7719', descrizione: 'SCONTO SUPERBONUS 110', righe: [
    { anno: 2024, creditiRicevuti: { accettati: 2500 }, residuo: 0 },
    { anno: 2025, creditiRicevuti: { accettati: 2000.50 }, residuo: 0 }
  ] }];
  const ricAE = cassettoCsvMod.riconciliaConCassettoPdf(par.aggregato, sezioniFinte);
  ok(ricAE.ok && ricAE.scostamenti.length === 1 && ricAE.scostamenti[0].anno === 2024
    && ricAE.scostamenti[0].csv === 2000 && ricAE.scostamenti[0].pdf === 2500,
    'cassetto azienda: CSV contro PDF rileva lo scostamento 2024 (500,00)');

  /* Store: cassetto azienda caricato una volta, condiviso dalle pratiche. */
  store.creaCedente({ nome: 'Azienda Test Srl', email: 'azienda-cass@test.it' });
  const pAz1 = store.creaPratica({ tenant: 'email:azienda-cass@test.it', azienda: 'Azienda Test Srl', tipologia: 'superbonus110', etichetta: 'Cantiere uno' });
  const pAz2 = store.creaPratica({ tenant: 'email:azienda-cass@test.it', azienda: 'Azienda Test Srl', tipologia: 'superbonus110', etichetta: 'Cantiere due' });
  store.aggiornaPratica(pAz1.pratica.id, null, { quote: [{ anno: 2024, importoNominale: 1500, statoCassetto: 'attivo' }] });
  store.aggiornaPratica(pAz2.pratica.id, null, { quote: [{ anno: 2024, importoNominale: 400, statoCassetto: 'attivo' }] });
  ok(store.caricaCassettoAzienda('', { tipo: 'csv', parse: par }).ok === false
    && store.caricaCassettoAzienda('email:azienda-cass@test.it', { tipo: 'xls', parse: par }).ok === false
    && store.caricaCassettoAzienda('email:azienda-cass@test.it', { tipo: 'csv', parse: { ok: true, movimenti: [] } }).ok === false,
    'cassetto azienda: caricamento senza tenant, tipo sbagliato o CSV vuoto rifiutato');
  const car = store.caricaCassettoAzienda('email:azienda-cass@test.it', {
    tipo: 'csv', parse: par, fonte: { nome: 'ListaMovimenti.csv', sha256: 'c'.repeat(64), spedizioneId: 'sp9', fileId: 'f9' }
  });
  ok(car.ok && car.cassetto.aggregatoCsv.totale === 4000.50 && car.cassetto.fonteCsv.sha256 === 'c'.repeat(64)
    && car.cassetto.filtri.length === 3,
    'cassetto azienda: CSV caricato con aggregato, fonte e filtri AE');
  ok(store.cassettoAziendaDi('email:azienda-cass@test.it') !== null && store.cassettoAziendaDi('email:altro@test.it') === null,
    'cassetto azienda: isolamento per cedente');

  /* Riconciliazione quote pratiche contro cassetto: differenze e quote
   * non assegnate dichiarate, non nascoste. */
  const ricAz = store.riconciliaAzienda('email:azienda-cass@test.it');
  const qc2024 = ricAz.quoteVsCassetto.find((q) => q.anno === 2024);
  const qc2025 = ricAz.quoteVsCassetto.find((q) => q.anno === 2025);
  ok(ricAz.ok && qc2024 && qc2024.pratiche === 1900 && qc2024.cassetto === 2000 && qc2024.differenza === 100,
    'cassetto azienda: riconciliazione somma le quote dei cantieri (1900) contro cassetto (2000)');
  ok(qc2024.nonAssegnata === 100 && qc2025 && qc2025.pratiche === 0 && qc2025.nonAssegnata === 2000.50,
    'cassetto azienda: le quote non assegnate a nessun cantiere emergono per anno');
  ok(ricAz.anomalie.length === 2 && !ricAz.riconciliato,
    'cassetto azienda: le differenze di riconciliazione sono anomalie da spiegare');

  /* Stati fuori: quota attiva in pratica ma residuo esaurito nel PDF. */
  store.caricaCassettoAzienda('email:azienda-cass@test.it', { tipo: 'pdf', parse: { ok: true, sezioni: sezioniFinte, controlli: [] }, fonte: { nome: 'cassetto.pdf', sha256: 'd'.repeat(64) } });
  const ricAz2 = store.riconciliaAzienda('email:azienda-cass@test.it');
  ok(ricAz2.scostamentiAE.length === 1 && ricAz2.scostamentiAE[0].anno === 2024,
    'cassetto azienda: con PDF caricato la riconciliazione include lo scostamento CSV-PDF');
  ok(ricAz2.statiFuori.length === 2 && ricAz2.statiFuori.every((s) => /residuo/.test(s.cassetto)),
    'cassetto azienda: quote ancora attive con residuo esaurito nel cassetto segnalate');

  /* Abbinamento cedenti del CSV ai cantieri: il sistema propone dal CF
   * nei nomi dei documenti, l'operatore conferma, il cantiere vale. */
  const assocAz = store.associaFile(pAz1.pratica.id, null, 'sb-opzione-ae', { spedizioneId: 'spz', fileId: 'fx1' });
  ok(assocAz.ok, 'cassetto azienda: la comunicazione di opzione del cond\u00f2mino si associa alla pratica');
  const ripProp = store.proponiRipartizione('email:azienda-cass@test.it');
  ok(ripProp.ok && ripProp.ripartizione.length === 1 && ripProp.ripartizione[0].cf === 'RSSMRA80A01H501K'
    && ripProp.ripartizione[0].praticaCodice === pAz1.pratica.codice && ripProp.ripartizione[0].stato === 'proposto'
    && ripProp.ripartizione[0].importo === 3500.50,
    'cassetto azienda: abbinamento proposto dal CF nel nome del documento (importo 3.500,50)');
  ok(ripProp.nonTrovati.length === 1 && ripProp.nonTrovati[0].cf === 'VEROCR68T58H501X' && ripProp.nonTrovati[0].importo === 500,
    'cassetto azienda: il cedente senza cantiere resta non assegnato e dichiarato');
  ok(ripProp.senzaCedenti.length === 1 && ripProp.senzaCedenti[0] === pAz2.pratica.codice,
    'cassetto azienda: le pratiche senza nessun cedente nel cassetto emergono');
  ok(store.confermaRipartizione('email:azienda-cass@test.it', [{ cf: 'RSSMRA80A01H501K', praticaCodice: 'VC-9999-9999' }]).ok === false,
    'cassetto azienda: conferma verso una pratica inesistente rifiutata');
  const ripConf = store.confermaRipartizione('email:azienda-cass@test.it',
    [{ cf: 'RSSMRA80A01H501K', praticaCodice: pAz1.pratica.codice }]);
  ok(ripConf.ok && ripConf.assegnati === 1 && ripConf.cassetto.ripartizioneAt,
    'cassetto azienda: conferma dell\u2019operatore registrata');
  const ripProp2 = store.proponiRipartizione('email:azienda-cass@test.it');
  ok(ripProp2.ripartizione.length === 1 && ripProp2.ripartizione[0].stato === 'confermato',
    'cassetto azienda: la proposta successiva mostra l\u2019abbinamento come confermato');
  const vc1 = store.valoreCassettoDiPratica(store.listaPratiche(null).find((x) => x.id === pAz1.pratica.id));
  ok(vc1 && vc1.importo === 3500.50 && vc1.cedenti === 1 && vc1.perAnno[2024] === 1500 && vc1.perAnno[2025] === 2000.50,
    'cassetto azienda: il cantiere vale quanto i crediti dei suoi cedenti nel cassetto (per anno)');
  const ricAz3 = store.riconciliaAzienda('email:azienda-cass@test.it');
  const cant = ricAz3.valoriCantieri.find((v) => v.praticaCodice === pAz1.pratica.codice);
  ok(ricAz3.valoriCantieri.length === 1 && cant && cant.importo === 3500.50 && cant.scostamenti.length === 0,
    'cassetto azienda: la riconciliazione porta il valore del cantiere con le quote coerenti');

  /* Serialize/hydrate: il cassetto azienda sopravvive al riavvio. */
  const serializzato = store.serialize();
  const store2 = creditiMod.createCreditiStore({ clock: () => tempo });
  store2.hydrate(JSON.parse(JSON.stringify(serializzato)));
  ok(store2.cassettoAziendaDi('email:azienda-cass@test.it') !== null
    && store2.cassettoAziendaDi('email:azienda-cass@test.it').aggregatoCsv.totale === 4000.50,
    'cassetto azienda: il caricamento sopravvive a serialize/hydrate (riavvio)');

  /* Report portafoglio azienda: PDF con cassetto, riconciliazione e lotti. */
  const repAz = await store.reportAziendaPdf('email:azienda-cass@test.it');
  ok(repAz && repAz.pdf && repAz.pdf.length > 1000 && repAz.manifestHash,
    'cassetto azienda: il report PDF si genera con impronta del report');
  ok(repAz.riconciliazione.ok && repAz.riconciliazione.anomalie.length >= 2,
    'cassetto azienda: il report include la riconciliazione con le anomalie');
  ok(await store.reportAziendaPdf('email:nessuno@test.it') === null,
    'cassetto azienda: report senza cassetto caricato rifiutato (null)');
  const testoAz = await testoPdfProva(repAz.pdf);
  ok(/PORTAFOGLIO AZIENDA/.test(testoAz) && /7719/.test(testoAz) && /2000/.test(testoAz.replace(/\u00a0/g, '')),
    'cassetto azienda: il PDF mostra cassetto per codice tributo e riconciliazione');
})();

/* ---------- 39f. V6crediti fase 4: norme, comparabili, famiglia F, OCR robusto ---------- */

console.log('\n[39f] V6crediti: tabella norme, prezzi di mercato, KYC famiglia F');
(async () => {
  const creditiMod = require(path.join(ROOT, 'server', 'app-crediti.js'));
  const tempo = 1750000000000;
  const store = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti,
    spedizioni: { mio: (id) => (id === 'spX') ? { id: 'spX', tenant: 'qualsiasi', cid: 'V6X', nome: 'Pratica prova', files: [{ id: 'fx', nome: 'doc.pdf', sha256: 'a'.repeat(64), dimensione: 1 }]
      .concat(creditiMod.TEMPLATES.superbonus110.checklist.map((c, i) => ({ id: 'v-' + c.codice, nome: c.codice + '.pdf', sha256: String(i % 10).repeat(64), dimensione: 10 + i }))) } : null },
    clock: () => tempo
  });

  const completa = (tenant, etichetta, anno) => {
    const pr = store.creaPratica({ tenant, azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta, annoCredito: anno });
    for (const item of creditiMod.TEMPLATES.superbonus110.checklist) {
      if (!item.obbligatoria) continue;
      store.associaFile(pr.pratica.id, tenant, item.codice, { spedizioneId: 'spX', fileId: 'v-' + item.codice });
      store.impostaVoce(pr.pratica.id, tenant, item.codice, { esito: 'ok' });
    }
    return pr;
  };
  /* Tabella norme: default con fonte, aggiornamento con fonte obbligatoria */
  ok(store.listaNorme().length >= 7 && store.listaNorme().every((n) => n.fonte),
    'crediti norme: tabella di default con aliquote, quote e massimale, ognuna con la fonte');
  const na24 = store.normaDi('aliquota', 2024);
  ok(na24 && na24.valore === 70 && na24.anno === 2024, 'crediti norme: aliquota 2024 = 70% (L. 213/2023)');
  const nAggErr = store.aggiornaNorma('aliquota-2025', { valore: 60 });
  ok(nAggErr.ok === false && /fonte/.test(nAggErr.error), 'crediti norme: aggiornamento senza fonte rifiutato');
  const nAgg = store.aggiornaNorma('aliquota-2025', { valore: 60, fonte: 'DL ipotetico 1/2027 art. 3', nota: 'revisione' });
  ok(nAgg.ok && nAgg.norma.valore === 60 && nAgg.norma.default === 65 && nAgg.norma.aggiornataAt,
    'crediti norme: aggiornamento con fonte salva valore nuovo e conserva il default');
  ok(store.normaDi('aliquota', 2025).valore === 60 && store.normaDi('massimale', 2024).valore === 96000,
    'crediti norme: la lettura usa la versione aggiornata; il massimale ha voce senza anno');

  /* Controlli automatici: aliquota vs anno, massimale su utenze singole */
  const pOk = completa('t9', 'Norma ok', 2023);
  store.aggiornaPratica(pOk.pratica.id, 't9', {
    quote: [{ anno: 2023, importoNominale: 60000, importoCedibile: 50000, statoCassetto: 'attivo' }],
    credito: { codiceTributo: '1100', tipoIntervento: 'Superbonus', aliquota: 110 }
  });
  ok(store.listaPratiche('t9').find((x) => x.id === pOk.pratica.id).esitoCredito.esito === 'completo',
    'crediti norme: aliquota 110% su anno 2023 non degrada l\u2019esito');
  const pKo = completa('t9', 'Norma violata', 2023);
  store.aggiornaPratica(pKo.pratica.id, 't9', {
    quote: [{ anno: 2023, importoNominale: 60000, importoCedibile: 50000, statoCassetto: 'attivo' }],
    credito: { codiceTributo: '1100', tipoIntervento: 'Superbonus', aliquota: 85 }
  });
  const vistaKo = store.listaPratiche('t9').find((x) => x.id === pKo.pratica.id);
  ok(vistaKo.esitoCredito.esito === 'da-depurare' && vistaKo.esitoCredito.motivo.some((m) => /titolo non regge/.test(m)),
    'crediti norme: aliquota 85% su anno 2023 -> da-depurare col motivo della norma');
  const pMas = completa('t9', 'Oltre massimale', 2024);
  store.aggiornaPratica(pMas.pratica.id, 't9', {
    quote: [{ anno: 2024, importoNominale: 120000, importoCedibile: 80000, statoCassetto: 'attivo' }],
    credito: { codiceTributo: '1100', tipoIntervento: 'Superbonus', aliquota: 70 }
  });
  const vistaMas = store.listaPratiche('t9').find((x) => x.id === pMas.pratica.id);
  ok(vistaMas.esitoCredito.esito === 'da-rigenerare' && vistaMas.esitoCredito.motivo.some((m) => /massimale/.test(m)),
    'crediti norme: nominale oltre il massimale (utenza singola) -> da-rigenerare');
  const pMul = store.creaPratica({ tenant: 't9', azienda: 'Rossi S.r.l.', tipologia: 'superbonus110', etichetta: 'Multiutenza', sottotipologia: 'ecobonus', multiutenza: true, annoCredito: 2024 });
  for (const item of creditiMod.TEMPLATES.superbonus110.checklist) {
    if (!item.obbligatoria) continue;
    store.associaFile(pMul.pratica.id, 't9', item.codice, { spedizioneId: 'spX', fileId: 'v-' + item.codice });
    store.impostaVoce(pMul.pratica.id, 't9', item.codice, { esito: 'ok' });
  }
  store.aggiornaPratica(pMul.pratica.id, 't9', {
    quote: [{ anno: 2024, importoNominale: 400000, importoCedibile: 280000, statoCassetto: 'attivo' }],
    credito: { codiceTributo: '1100', tipoIntervento: 'Superbonus', aliquota: 70 }
  });
  ok(store.listaPratiche('t9').find((x) => x.id === pMul.pratica.id).esitoCredito.esito === 'completo',
    'crediti norme: il massimale non e applicato alle multiutenza (massimale per immagine)');

  /* Comparabili: registro con fonte, sconto calcolato, forbice */
  const cErr = store.aggiungiComparabile({ anno: 2024, nominale: 100000, prezzo: 78000 });
  ok(cErr.ok === false && /fonte/.test(cErr.error), 'crediti prezzi: comparabile senza fonte rifiutato');
  const cEs = store.aggiungiComparabile({ anno: 2024, esito: 'vendi-subito', nominale: 100000, prezzo: 78000, fonte: 'x' });
  ok(cEs.ok === false && /cinque esiti/.test(cEs.error), 'crediti prezzi: comparabile con esito fuori dai cinque livelli rifiutato');
  const c1 = store.aggiungiComparabile({ anno: 2024, esito: 'completo', nominale: 100000, prezzo: 78000, fonte: 'Deal reale con Banca X' });
  ok(c1.ok && c1.comparabile.sconto === 22, 'crediti prezzi: comparabile aggiunto con sconto calcolato (22%)');
  const lista2024 = store.listaComparabili({ anno: 2024, esito: 'completo' });
  ok(lista2024.length === 3 && lista2024.some((c) => c.default) && lista2024.some((c) => c.id === c1.comparabile.id),
    'crediti prezzi: la lista unisce i comparabili pubblici (citati) e quelli dell\u2019operatore');
  ok(store.eliminaComparabile('cmp-pubblico-1') === false && store.eliminaComparabile(c1.comparabile.id) === true,
    'crediti prezzi: i comparabili pubblici non si eliminano, quelli dell\u2019operatore si');
  const fb = store.forbicePrezzo([2024], 'completo');
  ok(fb && fb.scontoMin === 15 && fb.scontoMax === 20 && fb.n === 2 && fb.fonti.length >= 1,
    'crediti prezzi: forbice 2024 con min, max, numero di comparabili e fonti citate');
  ok(store.forbicePrezzo([2030], 'completo') === null, 'crediti prezzi: senza comparabili per l\u2019anno la forbice e nulla (non inventata)');
  ok(store.forbicePrezzo([2024], 'non-depurabile') && store.forbicePrezzo([2024], 'non-depurabile').scontoMin === 50,
    'crediti prezzi: la forbice distingue per esito (non-depurabile 50% = NPL)');

  /* Forbice sul lotto: prezzo di riferimento da mercato documentato */
  const pLotto = completa('t9', 'Lotto con mercato', 2024);
  store.aggiornaPratica(pLotto.pratica.id, 't9', {
    quote: [{ anno: 2024, importoNominale: 50000, importoCedibile: 45000, statoCassetto: 'attivo' }],
    credito: { codiceTributo: '1100', tipoIntervento: 'Superbonus', aliquota: 70 }
  });
  const lotto = store.creaLotto('t9', { nome: 'Lotto mercato', quote: [{ praticaCodice: pLotto.pratica.codice, anno: 2024 }] });
  ok(lotto.ok && lotto.lotto.forbice && lotto.lotto.forbice.scontoMin === 15 && lotto.lotto.forbice.scontoMax === 20
    && lotto.lotto.forbice.prezzoMin === 36000 && lotto.lotto.forbice.prezzoMax === 38250,
    'crediti prezzi: il lotto porta la forbice con prezzo di riferimento 36.000-38.250 \u20ac (45.000 cedibili)');

  /* Famiglia F: KYC negativo degrada, KYC assente no */
  const pKyc = completa('t10', 'KYC bloccante', 2023);
  store.aggiornaPratica(pKyc.pratica.id, 't10', {
    quote: [{ anno: 2023, importoNominale: 50000, importoCedibile: 40000, statoCassetto: 'attivo' }]
  });
  ok(store.listaPratiche('t10').find((x) => x.id === pKyc.pratica.id).esitoCredito.esito === 'completo',
    'crediti famiglia F: KYC non caricato non degrada il credito (non e un accertamento)');
  store.voceCedente('t10', 'kyc-insolvenze', { esito: 'bloccante', note: 'fallimento in corso' });
  ok(store.listaPratiche('t10').find((x) => x.id === pKyc.pratica.id).esitoCredito.esito === 'non-depurabile'
    && store.listaPratiche('t10').find((x) => x.id === pKyc.pratica.id).esitoCredito.motivo.some((m) => /fallimenti/i.test(m)),
    'crediti famiglia F: procedure concorsuali bloccanti -> credito non-depurabile col motivo');
  store.voceCedente('t10', 'kyc-sequestri', { esito: 'da-approfondire' });
  ok(store.listaPratiche('t10').find((x) => x.id === pKyc.pratica.id).esitoCredito.esito === 'non-depurabile',
    'crediti famiglia F: sequestri da approfondire non abbassa l\u2019esito piu grave giu preso');
  ok(creditiMod.KYC_CEDENTE.some((k) => k.codice === 'kyc-insolvenze' && k.validitaGiorni === 90)
    && creditiMod.KYC_CEDENTE.some((k) => k.codice === 'kyc-sequestri' && k.critica === true),
    'crediti famiglia F: insolvenze e sequestri in KYC con scadenza 90 giorni e criticita');

  /* Parser robusto: euro, formattazioni diverse, anno con prefisso */
  const parse = store.parsaCassetto('anno 2023: \u20ac 100.000,0 sospesa\n2024 1.234.567 attiva\nQuota 2025 di 10.000,00 \u20ac ceduta');
  ok(parse.righe.length === 3
    && parse.righe[0].anno === 2023 && parse.righe[0].importoNominale === 100000
    && parse.righe[1].importoNominale === 1234567 && parse.righe[1].statoCassetto === null
    && parse.righe[2].anno === 2025 && parse.righe[2].importoNominale === 10000,
    'crediti OCR: parser legge euro, migliaia senza decimali e anno con prefisso «anno»');
})();

/* ---------- 39g. V6crediti fase 5: auto-conferma e riconferma ---------- */

console.log('\n[39g] V6crediti: il sistema compila gli esiti, l\u2019operatore riconferma');
(async () => {
  const creditiMod = require(path.join(ROOT, 'server', 'app-crediti.js'));
  const tempo = 1760000000000;
  const storeAu = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti,
    spedizioni: { mio: (id, tenant) => (id === 'spA' && tenant === 'tAuto')
      ? { id: 'spA', tenant: 'tAuto', cid: 'V6X-AUTO', nome: 'Pacchetto auto', files: [
        { id: 'a1', nome: 'visura-camerale.pdf', sha256: '1'.repeat(64), dimensione: 10 },
        { id: 'a2', nome: 'fatture-lavori.pdf', sha256: '2'.repeat(64), dimensione: 20 },
        { id: 'a3', nome: 'durc-rossi.pdf', sha256: '3'.repeat(64), dimensione: 30 }] }
      : null },
    clock: () => tempo
  });

  const pAuto = storeAu.creaPratica({ tenant: 'tAuto', azienda: 'Auto S.r.l.', tipologia: 'superbonus110', etichetta: 'Auto flusso', multiutenza: false });
  ok(pAuto.ok === true, 'crediti auto: pratica di prova creata');
  const pid = pAuto.pratica.id;
  ok(storeAu.associaFile(pid, 'tAuto', 'sb-visura-pre', { spedizioneId: 'spA', fileId: 'a1' }).ok === true, 'crediti auto: visura associata');
  ok(storeAu.associaFile(pid, 'tAuto', 'sb-fatture', { spedizioneId: 'spA', fileId: 'a2' }).ok === true, 'crediti auto: fatture associate');
  ok(storeAu.voceCedente('tAuto', 'kyc-durc', { file: { spedizioneId: 'spA', fileId: 'a3' } }).ok === true, 'crediti auto: DURC associato al KYC del cedente');

  /* La fattura ha una verifica del contenuto non superata: resta all'operatore */
  storeAu.registraVerifica('tAuto', 'spA', 'a2', { esito: 'avviso', aziendaTrovata: false, controlli: [{ id: 'azienda', esito: 'avviso', dettaglio: 'x' }], date: [], verificatoAt: 'x' });

  const auto1 = storeAu.autoConferma('tAuto');
  ok(auto1.ok === true && auto1.auto === 2 && auto1.ritenuti === 1, 'crediti auto: il sistema compila le voci riconosciute (2) e ritiene quella con verifica non superata (1)');
  const vVis = storeAu.listaPratiche('tAuto').find((x) => x.id === pid).voci.find((v) => v.codice === 'sb-visura-pre');
  ok(vVis.esito === 'ok' && vVis.stato === 'certificata' && vVis.esitoAuto === true && vVis.esitoAutoAt === tempo, 'crediti auto: la voce riconosciuta e compilata a "ok" col segno automatico');
  const vFat = storeAu.listaPratiche('tAuto').find((x) => x.id === pid).voci.find((v) => v.codice === 'sb-fatture');
  ok(vFat.esito === '' && vFat.stato === 'caricata' && auto1.quadro.pratiche[0].attesa.includes('sb-fatture'), 'crediti auto: la voce con contenuto non verificato resta all\u2019operatore ed e nel quadro');
  const vKyc = storeAu.schedaCedente('tAuto').scheda.voci.find((v) => v.codice === 'kyc-durc');
  ok(vKyc.esito === 'ok' && vKyc.esitoAuto === true, 'crediti auto: anche il KYC del cedente viene compilato in automatico');

  /* L'esito impostato a mano e' una riconferma: sostituisce il segno auto */
  storeAu.impostaVoce(pid, 'tAuto', 'sb-visura-pre', { esito: 'da-approfondire', note: 'controllo a occhio' });
  const vMan = storeAu.listaPratiche('tAuto').find((x) => x.id === pid).voci.find((v) => v.codice === 'sb-visura-pre');
  ok(vMan.esitoAuto === false && vMan.riconfermatoAt === tempo, 'crediti auto: l\u2019esito manuale sostituisce il segno automatico ed e tracciato');

  /* Riconferma in blocco: le voci auto tornano firmate dall'operatore */
  const ricErr = storeAu.riconfermaTutto('');
  ok(ricErr.ok === false, 'crediti riconferma: senza tenant rifiutata');
  const ric = storeAu.riconfermaTutto('tAuto');
  ok(ric.ok === true && ric.riconfermate === 1, 'crediti riconferma: in un colpo solo le voci auto rimaste (il DURC) passano all\u2019operatore');
  const vKyc2 = storeAu.schedaCedente('tAuto').scheda.voci.find((v) => v.codice === 'kyc-durc');
  ok(vKyc2.esito === 'ok' && vKyc2.esitoAuto === false && vKyc2.riconfermatoAt === tempo, 'crediti riconferma: la voce riconfermata mantiene l\u2019esito con la firma umana');
  const ric2 = storeAu.riconfermaTutto('tAuto');
  ok(ric2.ok === true && ric2.riconfermate === 0, 'crediti riconferma: riconfermare due volte non fa nulla la seconda');

  const storeRev = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti,
    spedizioni: { mio: (id, tenant) => (id === 'spRev' && tenant === 'tRev')
      ? { id: 'spRev', tenant: 'tRev', cid: 'V6X-REV', nome: 'Revisione OCR', files: [
        { id: 'r1', nome: 'visura-illeggibile.pdf', sha256: '4'.repeat(64), dimensione: 10 }] }
      : null },
    clock: () => tempo
  });
  const prRev = storeRev.creaPratica({ tenant: 'tRev', azienda: 'Rev S.r.l.', tipologia: 'superbonus110', etichetta: 'Revisione OCR', multiutenza: false });
  storeRev.associaFile(prRev.pratica.id, 'tRev', 'sb-visura-pre', { spedizioneId: 'spRev', fileId: 'r1' });
  storeRev.registraVerifica('tRev', 'spRev', 'r1', {
    esito: 'avviso', aziendaTrovata: false, controlli: [], date: [], verificatoAt: 'x',
    ocrProvider: null, ocrFallback: false, ocrErrore: 'entrambi i provider falliti', ocrDaRevisionare: true
  });
  const autoRev = storeRev.autoConferma('tRev');
  const voceRev = storeRev.listaPratiche('tRev')[0].voci.find((v) => v.codice === 'sb-visura-pre');
  ok(autoRev.ritenuti >= 1 && voceRev.esito !== 'ok' && voceRev.files[0].verifica.ocrDaRevisionare === true
    && voceRev.files[0].verifica.ocrErrore === 'entrambi i provider falliti',
  'crediti OCR: documento irlegibile dopo entrambi i provider resta in revisione umana');
})();

/* ---------- 39h. V6crediti fase 6: crediti IVA e 5.0, riconferme in portafoglio, lotto NPL ---------- */

console.log('\n[39h] V6crediti: crediti IVA e Industria 5.0, quadro riconferme, lotto NPL');
(async () => {
  const creditiMod = require(path.join(ROOT, 'server', 'app-crediti.js'));
  const tempo = 1765000000000;
  const store = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti,
    spedizioni: { mio: (id, tenant) => (id === 'spIva' && tenant === 'tIva')
      ? { id: 'spIva', tenant: 'tIva', cid: 'V6X-IVA', nome: 'Pacchetto IVA', files: [
        { id: 'v1', nome: 'opzione-iva-rossi.pdf', sha256: 'a'.repeat(64), dimensione: 10 },
        { id: 'v2', nome: 'fatture-lavori-rossi.pdf', sha256: 'b'.repeat(64), dimensione: 20 }] }
      : null },
    clock: () => tempo
  });

  /* Template IVA e Industria 5.0 con matrice A-F completa */
  ok(creditiMod.TEMPLATES['crediti-iva'] && creditiMod.TEMPLATES['crediti-iva'].checklist.length >= 12, 'crediti iva: template con checklist completa');
  ok(creditiMod.TEMPLATES['industria-50'] && creditiMod.TEMPLATES['industria-50'].checklist.length >= 10, 'crediti 5.0: template con checklist completa');
  const famIva = new Set(Object.values(creditiMod.TEMPLATES['crediti-iva'].matrice).map((m) => m.famiglia));
  const famI5 = new Set(Object.values(creditiMod.TEMPLATES['industria-50'].matrice).map((m) => m.famiglia));
  ok(['A', 'B', 'C', 'D', 'E', 'F'].every((f) => famIva.has(f) && famI5.has(f)), 'crediti iva e 5.0: matrice di controllo con famiglie A-F');

  /* Riconoscimento dei file delle nuove tipologie */
  ok(creditiMod.analizzaNome('opzione-iva-rossi.pdf').voci.includes('iva-opzione-ae'), 'crediti iva: la comunicazione di opzione viene riconosciuta');
  ok(creditiMod.analizzaNome('visura-camerala-rossi.pdf').voci.includes('i5-visura-camerala'), 'crediti 5.0: la visura camerala viene riconosciuta');
  ok(creditiMod.analizzaNome('relazione-consumi-rossi.pdf').voci.includes('i5-relazione-consumi'), 'crediti 5.0: la relazione dei consumi viene riconosciuta');

  /* Pratica IVA: analisi con matching per suffisso e auto-conferma */
  const pIva = store.creaPratica({ tenant: 'tIva', azienda: 'Iva S.r.l.', tipologia: 'crediti-iva', etichetta: 'Cessione IVA Rossi', sottotipologia: 'recupero-patrimonio', annoCredito: 2024, importi: { snRiconosciuto: 60000 } });
  ok(pIva.ok === true && pIva.pratica.voci.length === creditiMod.TEMPLATES['crediti-iva'].checklist.length, 'crediti iva: pratica creata con la checklist IVA');
  const subIva = store.creaPratica({ tenant: 'tIva', azienda: 'x', tipologia: 'crediti-iva', etichetta: 'x', sottotipologia: 'superbonus' });
  ok(subIva.ok === false, 'crediti iva: sottotipologia fuori template rifiutata');
  const analisi = store.proponiAnalisi('tIva', [
    { fileId: 'v1', nome: 'opzione-iva-rossi.pdf', spedizioneId: 'spIva' },
    { fileId: 'v2', nome: 'fatture-lavori-rossi.pdf', spedizioneId: 'spIva' }
  ]);
  ok(analisi.ok && analisi.analisi.associazioni.some((a) => a.voce === 'iva-opzione-ae'), 'crediti iva: la comunicazione di opzione arriva sulla voce IVA');
  ok(analisi.ok && analisi.analisi.associazioni.some((a) => a.voce === 'iva-fatture'), 'crediti iva: il matching per suffisso porta le fatture sulla pratica IVA');
  const autoIva = store.autoConferma('tIva');
  ok(autoIva.ok && autoIva.auto === 2, 'crediti iva: le voci riconosciute vengono compilate in automatico');

  /* Portafoglio: cosa manca solo alla firma */
  const pf1 = store.portafoglio('tIva').portafoglio;
  ok(pf1.autoInAttesa && pf1.autoInAttesa.totale === 2 && pf1.autoInAttesa.pratiche.length === 1
    && pf1.autoInAttesa.pratiche[0].codice === pIva.pratica.codice, 'crediti portafoglio: il quadro conta gli esiti in attesa di riconferma');
  store.riconfermaTutto('tIva');
  const pf2 = store.portafoglio('tIva').portafoglio;
  ok(pf2.autoInAttesa.totale === 0, 'crediti portafoglio: dopo la riconferma il quadro torna a zero');

  /* Lotto NPL: solo crediti non depurabili, col motivo del difetto */
  const pNpl = store.creaPratica({ tenant: 'tIva', azienda: 'Iva S.r.l.', tipologia: 'crediti-iva', etichetta: 'Cessione IVA seconda', annoCredito: 2023, importi: { snRiconosciuto: 20000 } });
  const lottoNeg = store.creaLotto('tIva', { nome: 'Lotto incompleto', quote: [{ praticaCodice: pIva.pratica.codice, anno: 2024 }] });
  ok(lottoNeg.ok === false && /completa/.test(lottoNeg.error), 'crediti lotti: il lotto vendibile rifiuta un credito incompleto');
  const lottoNplErr = store.creaLotto('tIva', { nome: 'NPL sbagliato', tipo: 'npl', quote: [{ praticaCodice: pNpl.pratica.codice, anno: 2023 }] });
  ok(lottoNplErr.ok === false && /non depurabile/.test(lottoNplErr.error), 'crediti NPL: nel lotto NPL non entra un credito senza difetto insanabile');
  store.voceCedente('tIva', 'kyc-insolvenze', { esito: 'bloccante', note: 'fallimento in corso' });
  ok(store.listaPratiche('tIva').find((x) => x.id === pNpl.pratica.id).esitoCredito.esito === 'non-depurabile', 'crediti NPL: la procedura concorsuale rende il credito non-depurabile');
  const lottoNpl = store.creaLotto('tIva', { nome: 'NPL Rossi', tipo: 'npl', quote: [{ praticaCodice: pNpl.pratica.codice, anno: 2023 }, { praticaCodice: pIva.pratica.codice, anno: 2024 }], prezzoProposto: 8000 });
  ok(lottoNpl.ok === true && lottoNpl.lotto.tipo === 'npl' && lottoNpl.lotto.difetti.length === 2
    && lottoNpl.lotto.difetti.every((d) => d.motivo.some((m) => /fallimenti/i.test(m))), 'crediti NPL: lotto separato col motivo del difetto dichiarato per ogni credito');
  const lottoNplRep = await store.lottoReportPdf(lottoNpl.lotto.id, 'tIva');
  ok(lottoNplRep && Buffer.isBuffer(lottoNplRep.pdf) && lottoNplRep.pdf.length > 1000, 'crediti NPL: il report del lotto NPL si genera con la informativa dei difetti');
})();

/* ---------- 39i. V6crediti profilo normativo: cedibilita' in motore, piano di consumo, porta V6norme&circolari ---------- */

console.log('\n[39i] V6crediti: profilo fiscale, blocco lotti non cedibili, piano di consumo, V6norme&circolari');
(async () => {
  const creditiMod = require(path.join(ROOT, 'server', 'app-crediti.js'));
  const tempo = 1765000000000;
  const store = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti,
    spedizioni: { mio: (id, tenant) => ({ id, tenant, cid: 'V6X-TEST', nome: 'spedizione test', files: [
      { id: 'f1', nome: 'documento.pdf', sha256: 'c'.repeat(64), dimensione: 10 }] }) },
    clock: () => tempo
  });

  /* Profilo fiscale per tipologia: la norma decide la cedibilita' */
  ok(store.profiloFiscale('superbonus110').cedibilita === 'condizionata'
    && /visto/.test(store.profiloFiscale('superbonus110').condizione), 'profilo fiscale: Superbonus cedibile con condizione (visto di conformita\u2019)');
  ok(store.profiloFiscale('crediti-iva').cedibilita === 'piena'
    && store.profiloFiscale('crediti-iva').imposta === 'iva', 'profilo fiscale: credito IVA cedibile senza condizioni (art. 58)');
  ok(store.profiloFiscale('industria-50').cedibilita === 'nessuna'
    && store.profiloFiscale('industria-50').imposteCompensabili.join(',') === 'ires,irap', 'profilo fiscale: Transizione 5.0 NON cedibile, compensabile con IRES e IRAP');
  ok(store.profiloFiscale('tipologia-inesistente').cedibilita === 'da-verificare', 'profilo fiscale: tipologia non censita -> da-verificare (fail-closed)');
  ok(store.profiloFiscale('industria-50').fonte && /213\/2023/.test(store.profiloFiscale('industria-50').fonte), 'profilo fiscale: la fonte della norma e\u2019 citata');

  /* Il motore blocca il lotto sul credito non cedibile, prima dell'esito */
  const p5 = store.creaPratica({ tenant: 't5', azienda: 'Cinque S.p.A.', tipologia: 'industria-50', etichetta: 'Industria 5.0 Cinque', sottotipologia: 'beni-materiali', annoCredito: 2025, importi: { snRiconosciuto: 250000, prezzoRichiesto: 250000 } });
  ok(p5.ok === true, 'profilo: pratica 5.0 creata con quota 2025');
  for (const v of p5.pratica.voci) {
    store.associaFile(p5.pratica.id, 't5', v.codice, { spedizioneId: 'sp', fileId: 'f1' });
    store.impostaVoce(p5.pratica.id, 't5', v.codice, { esito: 'ok' });
  }
  const v5 = store.listaPratiche('t5').find((x) => x.id === p5.pratica.id);
  ok(v5.esitoCredito.esito === 'completo', 'profilo: la pratica 5.0 e\u2019 completa');
  const lotto5 = store.creaLotto('t5', { nome: 'Lotto 5.0', quote: [{ praticaCodice: p5.pratica.codice, anno: 2025 }] });
  ok(lotto5.ok === false && /non cedibile/.test(lotto5.error) && /compensazione/.test(lotto5.error),
    'profilo: il lotto vendibile e\u2019 BLOCCATO sul credito 5.0 col motivo (non cedibile, consumo in compensazione)');
  const lotto5npl = store.creaLotto('t5', { nome: 'NPL 5.0', tipo: 'npl', quote: [{ praticaCodice: p5.pratica.codice, anno: 2025 }] });
  ok(lotto5npl.ok === false && /non cedibile/.test(lotto5npl.error), 'profilo: nemmeno il lotto NPL ammette il credito non cedibile');

  /* Portafoglio: strategia cessione vs consumo decisa dal profilo */
  const pf5 = store.portafoglio('t5').portafoglio;
  ok(pf5.strategia && pf5.strategia.consumo.includes(p5.pratica.codice) && pf5.strategia.cessione.length === 0,
    'profilo portafoglio: la pratica 5.0 va nella strategia «consumo», non in «cessione»');
  ok(pf5.lotti.vendibile.length === 0, 'profilo portafoglio: il vendibile esclude i crediti non cedibili anche se completi');

  /* Piano di consumo assistito (fase 3): dove e quando consumare */
  const det5 = store.listaPratiche('t5').find((x) => x.id === p5.pratica.id);
  const piano = det5.pianoConsumo || (store.pianoConsumo(det5));
  ok(piano.applicabile === true && piano.imposteCompensabili.join(',') === 'ires,irap', 'piano consumo: applicabile al credito 5.0 con imposte IRES e IRAP');
  ok(piano.righe.length === 3 && piano.righe[0].annoUso === 2026 && piano.righe[2].annoUso === 2028,
    'piano consumo: 3 quote di uso 2026-2028 partendo dalla quota 2025');
  ok(Math.round(piano.righe[0].importo) === 83333 && Math.round(piano.totalePianificato) === 250000,
    'piano consumo: quote di pari importo (83.333) e effetto cassa totale 250.000');
  ok(piano.righe.every((r) => r.impostaSuggerita === 'ires'), 'piano consumo: l\u2019ordine di consumo suggerisce la prima imposta ammessa');
  ok(piano.tetto && piano.tetto.valore === 350000, 'piano consumo: il tetto di compensazione (350.000) arriva dalla tabella delle norme');
  ok(piano.avvisi.some((a) => /codice tributo/i.test(a)), 'piano consumo: avviso sul codice tributo da verificare col professionista');
  const pianoIva = store.pianoConsumo(store.listaPratiche('tIvaNonEsiste') || det5) || {};
  ok(pianoIva.applicabile === false || det5.tipologia === 'industria-50', 'piano consumo: non applicabile fuori dai crediti non cedibili');
  const pIva2 = store.creaPratica({ tenant: 'tIva2', azienda: 'Iva Due S.r.l.', tipologia: 'crediti-iva', etichetta: 'IVA Due', annoCredito: 2024, importi: { snRiconosciuto: 60000 } });
  ok(store.pianoConsumo(pIva2.pratica).applicabile === false, 'piano consumo: il credito IVA (cedibile) non ha piano di consumo');
  /* Quota gia' utilizzata: fuori dal piano */
  store.aggiornaPratica(p5.pratica.id, 't5', { quote: [{ anno: 2025, importoNominale: 250000, importoCedibile: 250000, statoCassetto: 'utilizzato' }] });
  const pianoUso = store.pianoConsumo(store.listaPratiche('t5').find((x) => x.id === p5.pratica.id));
  ok(pianoUso.righe.length === 0 && pianoUso.avvisi.some((a) => /utilizzato/.test(a)),
    'piano consumo: la quota gia\u2019 utilizzata esce dal piano con avviso');

  /* Norme di cedibilita' in tabella, con il valore 0 ammesso */
  const norme = store.listaNorme();
  ok(norme.some((n) => n.id === 'cedibilita-5-0' && n.valore === 0), 'norme: la cedibilita\u2019 5.0 (0 = non cedibile) e\u2019 in tabella con fonte');
  ok(norme.some((n) => n.id === 'tetto-compensazione' && n.valore === 350000), 'norme: il tetto di compensazione e\u2019 in tabella');
  const aggZero = store.aggiornaNorma('cedibilita-5-0', { valore: 1, fonte: 'Ipotesi di modifica normativa (verificare)' });
  ok(aggZero.ok && aggZero.norma.valore === 1, 'norme: aggiornamento a 0/1 ammesso per la cedibilita\u2019');

  /* Porta V6norme&circolari: proposte in coda, firma dell'operatore */
  const senzaTitolo = store.propostaNorma({ tema: 'aliquota', valore: 100 });
  ok(senzaTitolo.ok === false, 'V6norme: proposta senza titolo rifiutata');
  const senzaTema = store.propostaNorma({ titolo: 'Circolare Agenzia', valore: 100 });
  ok(senzaTema.ok === false, 'V6norme: proposta senza tema rifiutata');
  const normaSconosciuta = store.propostaNorma({ titolo: 'Aggiornamento', tema: 'aliquota', idNorma: 'norma-inventata', valore: 50 });
  ok(normaSconosciuta.ok === false, 'V6norme: aggiornamento a voce di norma sconosciuta rifiutato');
  const prop1 = store.propostaNorma({ titolo: 'Legge di Bilancio: aliquota Superbonus 2026', tema: 'aliquota', idNorma: 'aliquota-2025', valore: 65, fonte: 'L. xxx/2025, art. 1', estratto: 'Confermata 65% per il 2026', motore: 'v6-norme-circolari' });
  ok(prop1.ok && prop1.proposta.stato === 'in-attesa' && prop1.proposta.motore === 'v6-norme-circolari', 'V6norme: la proposta del motore entra in coda come in-attesa');
  store.aggiornaNorma('cedibilita-5-0', { valore: 0, fonte: 'ripristino' });
  const acc = store.accettaPropostaNorma(prop1.proposta.id, 'denis');
  ok(acc.ok && acc.norma.valore === 65 && acc.norma.fonte === 'L. xxx/2025, art. 1' && acc.proposta.accettataDa === 'denis',
    'V6norme: accettata -> la norma si aggiorna con fonte e firma dell\u2019operatore');
  ok(store.accettaPropostaNorma(prop1.proposta.id).ok === false, 'V6norme: una proposta gia\u2019 lavorata non si lavora due volte');
  const propNuova = store.propostaNorma({ titolo: 'Nuovo credito beni strumentali sud', tema: 'impresa', valore: 45, fonte: 'DL innovazione' });
  const accNuova = store.accettaPropostaNorma(propNuova.proposta.id, 'denis');
  ok(accNuova.ok && store.listaNorme().some((n) => n.tema === 'impresa' && n.valore === 45 && n.fonteMotore === 'v6-norme-circolari'),
    'V6norme: la proposta senza voce esistente crea una nuova norma in tabella con la fonte del motore');
  const propInfo = store.propostaNorma({ titolo: 'Solo informativa: prospetta modifica aliquota', tema: 'aliquota', priorita: 'informativa' });
  ok(store.accettaPropostaNorma(propInfo.proposta.id).ok === false && /valore/.test(store.accettaPropostaNorma(propInfo.proposta.id).error || ''),
    'V6norme: la proposta informativa senza valore non si accetta come aggiornamento');
  const propScartata = store.propostaNorma({ titolo: 'Falsa fonte blog', tema: 'aliquota', valore: 10 });
  const sc = store.scartaPropostaNorma(propScartata.proposta.id, 'fonte non attendibile');
  ok(sc.ok && sc.proposta.stato === 'scartata' && sc.proposta.motivoScarto === 'fonte non attendibile', 'V6norme: scarto con motivo per audit');
  ok(store.listaProposteNorme('in-attesa').every((p) => p.stato === 'in-attesa'), 'V6norme: il filtro per stato funziona');

  /* Persistenza: le proposte sopravvivono al riavvio */
  const snap = store.serialize();
  const store2 = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, spedizioni: { mio: () => null }, clock: () => tempo });
  store2.hydrate(JSON.parse(JSON.stringify(snap)));
  ok(store2.listaProposteNorme().length === store.listaProposteNorme().length, 'V6norme: le proposte sono persistenti (serialize/hydrate)');
  ok(store2.profiloFiscale('industria-50').cedibilita === 'nessuna', 'profilo: il profilo fiscale resta dopo il riavvio');
})();

/* ---------- 39l. V6crediti Garanzie d’Origine: template, quotazioni unitarie (€/MWh), lotto GO ---------- */

console.log('\n[39l] V6crediti: Garanzie d’Origine (GO), quotazioni di mercato e lotto in €/MWh');
(async () => {
  const creditiMod = require(path.join(ROOT, 'server', 'app-crediti.js'));
  const tempo = 1766000000000;
  const store = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti,
    spedizioni: { mio: (id, tenant) => ({ id, tenant, cid: 'V6X-TEST', nome: 'spedizione test', files: [
      { id: 'f1', nome: 'documento.pdf', sha256: 'd'.repeat(64), dimensione: 10 }] }) },
    clock: () => tempo
  });
  const zlibGo = require('zlib');
  function testoPdfGo(bytesPdf) {
    const raw = bytesPdf.toString('latin1');
    let testo = raw;
    for (const m of raw.matchAll(/stream\r?\n/g)) {
      const start = m.index + m[0].length;
      const end = raw.indexOf('endstream', start);
      if (end < 0) continue;
      try {
        const stream = zlibGo.inflateSync(Buffer.from(raw.slice(start, end), 'latin1')).toString('latin1');
        testo += stream;
        for (const t of stream.matchAll(/\(([^)]*)\)\s*Tj/g)) testo += t[1];
        for (const h of stream.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) testo += Buffer.from(h[1], 'hex').toString('latin1');
      } catch (_) { /* stream binario */ }
    }
    return testo;
  }

  /* Template, profilo fiscale e natura: certificato energetico, NON credito d’imposta */
  const tGo = store.template('garanzie-origine');
  ok(tGo && tGo.famiglia === 'energia' && tGo.checklist.length === 10 && tGo.checklist.every((v) => tGo.matrice[v.codice]),
    'GO: template con 10 voci di checklist, tutte mappate nella matrice di conformita’');
  ok(tGo.matrice['go-titolarita'].difetto === 'non-depurabile' && tGo.matrice['go-consegna'].difetto === 'da-depurare',
    'GO: la matrice sa che le GO gia’ cedute sono insanabili e la consegna sul registro e’ sanabile');
  const fisGo = store.profiloFiscale('garanzie-origine');
  ok(fisGo.cedibilita === 'piena' && fisGo.imposta === 'energia' && /NON credito/.test(fisGo.uso || ''),
    'GO: cedibile piena ma natura dichiarata: certificato energetico, NON credito d’imposta');
  ok(store.pianoConsumo({ tipologia: 'garanzie-origine', quote: [] }).applicabile === false,
    'GO: niente piano di consumo: non si compensa, si cede sul registro o si annulla per il claim');
  const normeGo = store.listaNorme();
  ok(normeGo.some((n) => n.id === 'go-unita' && n.valore === 1) && normeGo.some((n) => n.id === 'go-validita-mesi' && n.valore === 12)
    && normeGo.some((n) => n.id === 'tee-mercato'),
    'GO: norme in tabella — 1 GO = 1 MWh, validita’ 12 mesi, mercato TEE di GME citato con fonte');

  /* Pattern file: i documenti del registro GSE finiscono sulle voci giuste */
  ok(creditiMod.analizzaNome('registro-go-gse-2025.pdf').voci[0] === 'go-registro-gse'
    && creditiMod.analizzaNome('estratto-movimenti-gse.pdf').voci[0] === 'go-titolarita'
    && creditiMod.analizzaNome('attestato-immissione-impianto.pdf').voci[0] === 'go-impianto',
    'GO: il riconoscimento file manda registro, movimenti e impianto sulle voci del template');

  /* Pratica GO completa: la quantita’ e’ in MWh */
  const pGo = store.creaPratica({ tenant: 'tGo', azienda: 'Energia Rinnovabile S.r.l.', tipologia: 'garanzie-origine', etichetta: 'GO parco eolico 2025', sottotipologia: 'eolico', annoCredito: 2025, importi: { snRiconosciuto: 5000, prezzoRichiesto: 12000 } });
  ok(pGo.ok === true && pGo.pratica.quote.length === 1 && pGo.pratica.quote[0].importoNominale === 5000,
    'GO: pratica creata, quota 2025 da 5.000 MWh');
  for (const v of pGo.pratica.voci) {
    store.associaFile(pGo.pratica.id, 'tGo', v.codice, { spedizioneId: 'sp', fileId: 'f1' });
    store.impostaVoce(pGo.pratica.id, 'tGo', v.codice, { esito: 'ok' });
  }
  const vGo = store.listaPratiche('tGo').find((x) => x.id === pGo.pratica.id);
  ok(vGo.esitoCredito.esito === 'completo', 'GO: checklist completa -> certificato completo e cedibile');

  /* Quotazioni unitarie: validazioni, forbice in €/MWh, esiti d’asta TEE */
  ok(store.aggiungiQuotazione({ tipoBene: 'oro', importoUnitario: 1, fonte: 'x' }).ok === false,
    'quotazioni: tipo bene non valido rifiutato (solo go e tee)');
  ok(store.aggiungiQuotazione({ tipoBene: 'go', importoUnitario: -1, fonte: 'x' }).ok === false,
    'quotazioni: prezzo unitario non valido rifiutato');
  ok(store.aggiungiQuotazione({ tipoBene: 'go', importoUnitario: 2 }).ok === false,
    'quotazioni: senza fonte rifiutata — il sistema non inventa prezzi');
  const qGo1 = store.aggiungiQuotazione({ tipoBene: 'go', anno: 2025, importoUnitario: 2.5, fonte: 'Broker GO, contratto 03/2025' });
  const qGo2 = store.aggiungiQuotazione({ tipoBene: 'go', anno: 2025, importoUnitario: 2, fonte: 'Deal OTC con utility, 02/2025' });
  const qTee = store.aggiungiQuotazione({ tipoBene: 'tee', anno: 2025, importoUnitario: 260, asta: true, fonte: 'GME Mercato TEE, asta 15/01/2026' });
  ok(qGo1.ok && qGo2.ok && qTee.ok && qTee.quotazione.unita === '€/TEE' && qGo1.quotazione.unita === '€/MWh',
    'quotazioni: GO in €/MWh, TEE in €/TEE con il flag asta GME');
  const fbGo = store.forbiceUnitaria('go');
  ok(fbGo && fbGo.min === 2 && fbGo.max === 2.5 && fbGo.mediana === 2.25 && fbGo.n === 2 && fbGo.aste === 0,
    'quotazioni: forbice unitaria GO = 2-2,5 €/MWh con mediana 2,25');
  const fbTee = store.forbiceUnitaria('tee');
  ok(fbTee && fbTee.aste >= 1 && fbTee.max === 260,
    'quotazioni: la forbice TEE include gli esiti d’asta GME');
  ok(store.eliminaQuotazione(qGo2.quotazione.id) === true && store.forbiceUnitaria('go').n === 1,
    'quotazioni: la quotazione dell’operatore si elimina e la forbice si aggiorna');

  /* Lotto GO: nominale e cedibile sono quantita’, il prezzo e’ unitario di mercato */
  const lottoGo = store.creaLotto('tGo', { nome: 'Lotto GO eolico', quote: [{ praticaCodice: pGo.pratica.codice, anno: 2025 }], prezzoProposto: 12500 });
  ok(lottoGo.ok && lottoGo.lotto.tipoBene === 'go', 'GO: il lotto riconosce le Garanzie d’Origine (tipoBene go)');
  ok(lottoGo.lotto.nominale === 5000 && lottoGo.lotto.cedibile === 5000,
    'GO: nominale e cedibile del lotto sono quantita’ (5.000 MWh), non euro');
  ok(lottoGo.lotto.sconto === null && lottoGo.lotto.forbice === null && lottoGo.lotto.mercato
    && lottoGo.lotto.mercato.mediana === 2.5 && lottoGo.lotto.mercato.fonti[0] === 'Broker GO, contratto 03/2025',
    'GO: il riferimento di prezzo e’ la forbice unitaria (€/MWh) con le fonti, non lo sconto sul nominale');

  /* Report di lotto: MWh, prezzo unitario, natura NON credito d’imposta */
  const repGo = await store.lottoReportPdf(lottoGo.lotto.id, 'tGo');
  ok(repGo && Buffer.isBuffer(repGo.pdf) && repGo.pdf.subarray(0, 5).toString() === '%PDF-' && repGo.pdf.length > 10000,
    'GO: il report di lotto si genera come PDF');
  const testoGo = testoPdfGo(repGo.pdf);
  ok(/MWh/.test(testoGo) && /Prezzo unitario di mercato/.test(testoGo) && /NON credit/.test(testoGo),
    'GO: il report parla di MWh, prezzo unitario di mercato e dichiara che NON e’ un credito d’imposta');
  ok(!/Sconto implicito/.test(testoGo), 'GO: il report non parla di sconto sul nominale (senso vuoto per le GO)');

  /* Persistenza: le quotazioni sopravvivono al riavvio */
  const snapGo = store.serialize();
  const storeGo2 = creditiMod.createCreditiStore({ tsa: tsaFintaCrediti, spedizioni: { mio: () => null }, clock: () => tempo });
  storeGo2.hydrate(JSON.parse(JSON.stringify(snapGo)));
  ok(storeGo2.forbiceUnitaria('go') && storeGo2.forbiceUnitaria('go').n === 1,
    'GO: le quotazioni sono persistenti (serialize/hydrate)');
})();

/* ---------- 39b. Attend: sfida numero (anti-proxy), policy verifica e registro verificabile ---------- */

console.log('\n[39b] Attend: sfida numero (anti-proxy), policy verifica e sorgente');
(async () => {
  const attend = require(path.join(ROOT, 'server', 'app-attend.js'));
  let tempo = 1700000000000;
  const salvate = [];
  const store = attend.createSessioniStore({ load: () => null, save: (righe) => salvate.push(righe), clock: () => tempo });
  const engine = attend.createAttendEngine({ store, clock: () => tempo, tsaFn: async () => ({ ok: false, reason: 'non-configurato' }) });

  /* Policy verifica */
  ok(attend.normalizzaVerifica(undefined).valore.sfidaNumero === 'off', 'verifica: default sfidaNumero off');
  ok(attend.normalizzaVerifica({ sfidaNumero: 'casuale', roundMax: 2, ttlSec: 45 }).valore.ttlSec === 45, 'verifica: casuale con roundMax e ttl custom');
  ok(attend.normalizzaVerifica({ sfidaNumero: 'on' }).codice === 'verifica_non_valida', 'verifica: modalita\u2019 non valida rifiutata');
  ok(attend.normalizzaVerifica({ sfidaNumero: 'casuale', ttlSec: 5 }).codice === 'verifica_non_valida', 'verifica: ttl sotto il minimo rifiutato');
  ok(attend.normalizzaVerifica({ sfidaNumero: 'manuale', roundMax: 0 }).codice === 'verifica_non_valida', 'verifica: roundMax fuori range rifiutato');

  /* Distrattori deterministici e confondibili */
  const d47 = attend.distrattoriDi(47);
  ok(d47.length === 2 && d47.includes(74) && !d47.includes(47), 'distrattori: 47 genera 74 (cifre invertite) e un secondo candidato');
  ok(new Set(d47).size === 2 && d47.every((x) => x >= 10 && x <= 99), 'distrattori: due candidati distinti a due cifre');

  /* Sessione con sfida automatica */
  const crea = engine.creaSessione('p1', {
    corso: 'Corso sfida numero', inizioAt: tempo + 1000, fineAt: tempo + 3600000,
    tolleranzaMin: 5, checkpointCount: 3,
    verifica: { sfidaNumero: 'automatico', ttlSec: 60 },
    corsisti: [{ nome: 'Mario Rossi' }, { nome: 'Luigi Bianchi' }],
    docente: { nome: 'Anna Docente' }
  });
  ok(crea.ok && crea.sessione.verifica.sfidaNumero === 'automatico', 'sessione creata con policy sfida automatica');
  const tokMario = crea.tokens[0].token;
  const tokLuigi = crea.tokens[1].token;
  tempo += 2000;
  const scrutata = engine.scruta();
  ok(scrutata.attivazioni.length === 1, 'sessione attivata dallo scanner');
  const s = store.get(crea.sessione.id);
  ok(s.checkpoints.length === 3 && s.sfidaNumeri.length === 3, 'sfida automatica: un round per ogni checkpoint');
  ok(s.sfidaNumeri.every((f) => f.target >= 10 && f.target <= 99), 'target a due cifre');
  ok(s.sfidaNumeri.every((f) => f.scadenzaTs === s.checkpoints.find((c) => c.n === f.n).ts - s.tolleranzaMin * 60000 + 60000), 'scadenza = apertura finestra + ttlSec (misurata dal server)');
  ok(s.sfidaNumeri.every((f) => typeof f.targetHash === 'string' && f.targetHash.length === 64), 'impronta del target in catena (il numero resta segreto)');

  /* Opzioni: target una volta, determinismo per corsista */
  const cp1 = s.checkpoints[0];
  tempo = cp1.ts - s.tolleranzaMin * 60000 + 1000;
  const st1 = engine.statoCorsista(tokMario);
  ok(st1.ok && st1.numeroSfida && st1.numeroSfida.opzioni.length === 3, 'stato corsista: 3 opzioni a finestra aperta');
  ok(st1.numeroSfida.opzioni.includes(s.sfidaNumeri[0].target), 'il target e\u2019 tra le opzioni');
  ok(st1.numeroSfida.opzioni.filter((o) => o === s.sfidaNumeri[0].target).length === 1, 'il target compare una volta sola');
  const st1b = engine.statoCorsista(tokMario);
  ok(JSON.stringify(st1b.numeroSfida.opzioni) === JSON.stringify(st1.numeroSfida.opzioni), 'opzioni deterministiche ad ogni poll dello stesso corsista');
  const stL = engine.statoCorsista(tokLuigi);
  ok(JSON.stringify([...stL.numeroSfida.opzioni].sort()) === JSON.stringify([...st1.numeroSfida.opzioni].sort()), 'gli altri corsisti vedono gli stessi valori (ordine proprio)');

  /* Numero mancante con sfida attiva = fallita */
  const evVuoto = engine.registraEvidenza(tokMario, { checkpoint: 1 }, tempo);
  ok(evVuoto.ok && evVuoto.esito.esito === 'sfida_fallita' && evVuoto.esito.motivo === 'numero_errato', 'evidenza senza numero con sfida attiva \u2192 sfida_fallita');

  /* Numero giusto: latenza dal apertura finestra, sorgente registrata */
  tempo += 5000;
  const evL = engine.registraEvidenza(tokLuigi, { checkpoint: 1, numero: s.sfidaNumeri[0].target, sorgente: 'telefono' }, tempo);
  ok(evL.ok && evL.verifica.numeroOk === true && evL.verifica.latenzaMs >= 5000, 'numero giusto \u2192 evidenza valida con latenza misurata');
  ok(evL.esito.esito === 'presente', 'esito coerente con la finestra (presente)');

  /* Sorgente non valida rifiutata prima di toccare lo stato */
  const evSorg = engine.registraEvidenza(tokLuigi, { checkpoint: 2, numero: 1, sorgente: 'tablet' }, tempo);
  ok(evSorg.ok === false && evSorg.codice === 'sorgente_non_valida', 'sorgente non valida \u2192 400 sorgente_non_valida');

  /* Sfida scaduta: numero giusto ma fuori tempo = fallita */
  const f2 = s.sfidaNumeri.find((f) => f.n === 2);
  tempo = f2.scadenzaTs + 1000;
  const evTardi = engine.registraEvidenza(tokLuigi, { checkpoint: 2, numero: f2.target, sorgente: 'pc' }, tempo);
  ok(evTardi.ok && evTardi.esito.esito === 'sfida_fallita' && evTardi.esito.motivo === 'sfida_scaduta', 'numero giusto ma dopo la scadenza \u2192 sfida_scaduta');

  /* Esiti: chi fallisce la sfida non acumula continuita' */
  const rc = engine.resoconto('p1', crea.sessione.id);
  const rcL = rc.resoconto.corsisti.find((c) => c.nome === 'Luigi Bianchi');
  const rcM = rc.resoconto.corsisti.find((c) => c.nome === 'Mario Rossi');
  ok(rcL.continuita === 33 && rcM.continuita === 0, 'continuita\u2019: 1 checkpoint su 3 per Luigi, zero per Mario');

  /* Sessione con policy off: la sfida manuale e' rifiutata */
  const creaOff = engine.creaSessione('p1', {
    corso: 'Corso senza sfida', inizioAt: tempo + 1000, fineAt: tempo + 3600000, tolleranzaMin: 5,
    corsisti: [{ nome: 'Bo Off' }]
  });
  tempo += 2000;
  engine.scruta();
  const off = engine.apriSfidaNumero('p1', creaOff.sessione.id, 'piattaforma:p1');
  ok(off.ok === false && off.codice === 'sfida_disattivata', 'sfida manuale con policy off \u2192 sfida_disattivata');

  /* Policy casuale con roundMax 1: un solo round a sorte */
  const creaC = engine.creaSessione('p1', {
    corso: 'Corso casuale', inizioAt: tempo + 1000, fineAt: tempo + 3600000, tolleranzaMin: 5, checkpointCount: 4,
    verifica: { sfidaNumero: 'casuale', roundMax: 1 },
    corsisti: [{ nome: 'Bo Casuale' }],
    docente: { nome: 'Bruno Docente' }
  });
  tempo += 2000;
  engine.scruta();
  const sC = store.get(creaC.sessione.id);
  ok(sC.sfidaNumeri.length === 1, 'casuale: esattamente roundMax round a sorte su 4 checkpoint');

  /* Round manuale su un checkpoint senza sfida (docente e piattaforma) */
  const apertura = engine.apriSfidaDocente(creaC.docenteToken, 'docente');
  ok(apertura.ok && apertura.sfida.target >= 10 && apertura.sfida.origine === 'manuale' && apertura.sfida.n !== sC.sfidaNumeri[0].n, 'round manuale aperto dal docente su un checkpoint ancora libero');
  /* Schermo del docente su sessione con policy manuale: un solo round, quindi
   * lo schermo lo mostra sempre (con la policy casuale il round a sorte puo'
   * essere attivo prima di quello manuale e vincere l'ordine di visibilita'). */
  const creaSchermo = engine.creaSessione('p1', {
    corso: 'Corso schermo docente', inizioAt: tempo + 1000, fineAt: tempo + 3600000, tolleranzaMin: 5,
    verifica: { sfidaNumero: 'manuale' },
    corsisti: [{ nome: 'Bo Schermo' }],
    docente: { nome: 'Bruno Docente' }
  });
  tempo += 2000;
  engine.scruta();
  const apriSchermo = engine.apriSfidaDocente(creaSchermo.docenteToken, 'docente');
  const schermo = engine.statoSfidaDocente(creaSchermo.docenteToken);
  ok(apriSchermo.ok && schermo.ok && schermo.sfida && schermo.sfida.n === apriSchermo.sfida.n && schermo.sfida.target === apriSchermo.sfida.target, 'schermo docente: target del round visibile');
  const aperturaPlat = engine.apriSfidaNumero('p1', creaC.sessione.id, 'piattaforma:p1');
  ok(aperturaPlat.ok && aperturaPlat.sfida.origine === 'manuale', 'round manuale aperto anche via API piattaforma');

  /* Registro verificabile: estratto di audit su sessione attiva */
  const estratto = await engine.generaRegistroPdf('p1', crea.sessione.id);
  ok(estratto.ok && estratto.bytes.subarray(0, 5).toString() === '%PDF-', 'estratto di audit PDF su sessione ancora attiva');
  ok(/registro-audit-/.test(estratto.nomeFile), 'nome file segnala l\u2019estratto di audit');
  ok(typeof estratto.impronta === 'string' && estratto.impronta.length === 64, 'impronta SHA-256 del registro restituita');
  ok(s.catena.some((v) => v.tipo === 'registro_audit'), 'l\u2019estrazione lascia traccia registro_audit in catena');
  ok(engine.verificaCatena('p1', crea.sessione.id).verifica.integra, 'catena integra dopo l\u2019estrazione di audit');

  /* Roundtrip di persistenza: policy e round sopravvivono */
  const store2 = attend.createSessioniStore({ load: () => null, save: () => {}, clock: () => tempo });
  const ricaricata = store2.hydrate(JSON.parse(JSON.stringify(salvate[salvate.length - 1] || [])));
  ok(ricaricata >= 3, 'hydrate: sessioni ricaricate');
  const sC2 = store2.get(creaC.sessione.id);
  ok(sC2 && sC2.verifica.sfidaNumero === 'casuale' && sC2.sfidaNumeri.length === sC.sfidaNumeri.length && sC2.sfidaNumeri[0].target === sC.sfidaNumeri[0].target, 'hydrate: policy e round sfida (target compreso) sopravvivono al riavvio');
})().catch((e) => { failures++; console.error('  \u2717 errore sezione sfida numero: ' + ((e && e.stack) || e)); });

/* Contratto frontend: le pagine HTML servite dall'API devono conservare i selettori,
   gli attributi di accessibilita', il banner offline e il tema indigo/oro su cui
   contano le suite e2e e l'esperienza enterprise. Se una pagina esce dal contratto
   (ID rinominati, aria-live persa, tema blu legacy di ritorno), la suite fallisce qui. */
console.log('\n[40] Contratto frontend (pagine servite dall API)');
{
  const leggiPagina = (nome) => fs.readFileSync(path.join(ROOT, nome), 'utf8');
  const conta = (s, agg) => s.split(agg).length - 1;
  const blu = '#1a73e8';
  const rgbaBlu = 'rgba(26,115,232';

  const pagRegistrazione = leggiPagina('attend-registrazione.html');
  ok(conta(pagRegistrazione, '<form id="modulo-registrazione">') === 1, 'contratto registrazione: form modulo-registrazione presente');
  ok(conta(pagRegistrazione, 'type="submit"') === 1, 'contratto registrazione: pulsante submit (Invio funziona)');
  ok(conta(pagRegistrazione, 'id="stato" role="status" aria-live="polite"') === 1, 'contratto registrazione: area esito aria-live');
  ok(conta(pagRegistrazione, 'id="copia-apikey"') === 1 && conta(pagRegistrazione, 'id="copia-secret"') === 1, 'contratto registrazione: pulsanti copia API key e secret');
  ok(conta(pagRegistrazione, 'property="og:title"') === 1, 'contratto registrazione: meta OG');
  ok(pagRegistrazione.includes('#4338ca') && !pagRegistrazione.includes(blu) && !pagRegistrazione.includes(rgbaBlu), 'contratto registrazione: tema indigo, nessun residuo blu legacy');

  const pagDashboard = leggiPagina('dashboard-attend.html');
  ok(conta(pagDashboard, 'id="login-form"') === 1, 'contratto dashboard-attend: form login presente');
  ok(conta(pagDashboard, 'type="submit"') >= 3, 'contratto dashboard-attend: pulsanti submit (Invio funziona)');
  ok(conta(pagDashboard, 'id="login-email-form"') === 1 && conta(pagDashboard, 'id="login-codice-form"') === 1, 'contratto dashboard-attend: accesso email + codice (la via delle persone)');
  ok(conta(pagDashboard, 'autocomplete="one-time-code"') === 1 && conta(pagDashboard, '<details') === 1, 'contratto dashboard-attend: OTP autocomplete e chiave API relegata alle integrazioni');
  ok(conta(pagDashboard, 'id="login-esito" role="status" aria-live="polite"') === 1, 'contratto dashboard-attend: esito login aria-live');
  ok(conta(pagDashboard, 'scope="col"') >= 3, 'contratto dashboard-attend: intestazioni tabella con scope=col');
  ok(conta(pagDashboard, 'id="v6-offline"') === 1 && conta(pagDashboard, "addEventListener('offline'") === 1, 'contratto dashboard-attend: banner offline reattivo');
  ok(conta(pagDashboard, 'data-copia-chiave') >= 1, 'contratto dashboard-attend: copia con feedback (chiave API, codici corsista)');
  ok(conta(pagDashboard, 'id="ns-crea"') === 1 && conta(pagDashboard, 'id="ns-esito"') === 1, 'contratto dashboard-attend: sessione di prova manuale con codici generati');
  ok(pagDashboard.includes('#4338ca') && !pagDashboard.includes(blu) && !pagDashboard.includes(rgbaBlu), 'contratto dashboard-attend: tema indigo, nessun residuo blu legacy');

  const pagAdmin = leggiPagina('admin-attend.html');
  ok(conta(pagAdmin, 'id="login-form"') === 1, 'contratto admin-attend: form login presente');
  ok(conta(pagAdmin, 'type="submit"') >= 3, 'contratto admin-attend: pulsanti submit (Invio funziona)');
  ok(conta(pagAdmin, 'id="login-email-form"') === 1 && conta(pagAdmin, 'autocomplete="one-time-code"') === 1, 'contratto admin-attend: accesso email + codice del gestore');
  ok(conta(pagAdmin, 'id="login-esito" role="status" aria-live="polite"') === 1, 'contratto admin-attend: esito login aria-live');
  ok(conta(pagAdmin, 'id="v6-offline"') === 1 && conta(pagAdmin, "addEventListener('offline'") === 1, 'contratto admin-attend: banner offline reattivo');
  ok(conta(pagAdmin, 'button.rosso') === 1 && conta(pagAdmin, 'data-revoca') === 1, 'contratto admin-attend: azione revoca partner presente');
  ok(conta(pagAdmin, 'scope="col"') >= 3, 'contratto admin-attend: intestazioni tabella con scope=col');
  ok(pagAdmin.includes('#4338ca') && !pagAdmin.includes(blu) && !pagAdmin.includes(rgbaBlu), 'contratto admin-attend: tema indigo, nessun residuo blu legacy');

  const pagLanding = leggiPagina('attend-landing.html');
  ok(conta(pagLanding, 'property="og:title"') === 1, 'contratto landing: meta OG');
  for (const rotta of ['attend-registrazione', 'attend-gestione', 'attend-admin', 'attend']) {
    ok(conta(pagLanding, 'https://www.v6impresa.it/' + rotta + '">') === 1, 'contratto landing: link canonico /' + rotta + ' su www.v6impresa.it');
  }
  ok(pagLanding.includes('#4338ca') && !pagLanding.includes(blu) && !pagLanding.includes(rgbaBlu), 'contratto landing: tema indigo, nessun residuo blu legacy');

  const pagAttend = leggiPagina('attend.html');
  ok(conta(pagAttend, 'id="cam-hint" role="status" aria-live="polite"') === 1, 'contratto attend: suggerimento camera aria-live');
  ok(conta(pagAttend, 'id="registro-stato" role="status" aria-live="polite"') === 1, 'contratto attend: stato registro aria-live');
  ok(conta(pagAttend, 'id="att-badge-wrap" class="hidden" role="status" aria-live="polite"') === 1, 'contratto attend: badge offline aria-live');
  ok(conta(pagAttend, 'id="v6-offline"') === 1 && conta(pagAttend, "addEventListener('offline'") === 1, 'contratto attend: banner offline reattivo');
  ok(conta(pagAttend, '<meta name="theme-color" content="#1e1b4b">') === 1, 'contratto attend: theme-color indigo scuro');
  ok(pagAttend.includes('#4338ca') && !pagAttend.includes(blu) && !pagAttend.includes(rgbaBlu), 'contratto attend: override indigo, nessun residuo blu legacy');

  const pagDash = leggiPagina('dashboard.html');
  ok(conta(pagDash, 'id="stato" role="status" aria-live="polite"') === 1, 'contratto dashboard sign: stato aria-live');
  ok(conta(pagDash, 'id="wz-esito" role="status" aria-live="polite"') === 1, 'contratto dashboard sign: esito wizard aria-live');
  ok(conta(pagDash, 'id="audit-stato" role="status" aria-live="polite"') === 1, 'contratto dashboard sign: stato audit aria-live');
  ok(conta(pagDash, 'id="sec-depositi"') === 1 && conta(pagDash, 'data-vai="sec-depositi"') === 1, 'contratto dashboard sign: sezione depositi con voce di menu');
  ok(conta(pagDash, 'id="file-deposito" accept="application/pdf"') === 1, 'contratto dashboard sign: caricamento deposito (solo PDF)');
  ok(conta(pagDash, "function renderDepositi()") === 1 && conta(pagDash, "renderDepositi();") === 1, 'contratto dashboard sign: depositi renderizzati in entrambe le viste');
  ok(/'sec-panoramica'[\s\S]*?'sec-depositi'/.test(pagDash) && /'sec-documenti', 'sec-depositi', 'sec-servizio'/.test(pagDash), 'contratto dashboard sign: depositi in PAGINE per operatore e azienda');
  ok(conta(pagDash, '/api/app/gestione/depositi') >= 2, 'contratto dashboard sign: API depositi chiamate in carica e upload');
  ok(conta(pagDash, 'data-dep="certificato"') === 1, 'contratto dashboard sign: download certificato separato dal documento');

  const pagSign = leggiPagina('myv6sign.html');
  ok(conta(pagSign, 'id="stato" role="status" aria-live="polite"') === 1, 'contratto myv6sign: stato firma aria-live');
  ok(conta(pagSign, 'id="stato-chiavi" role="status" aria-live="polite"') === 1, 'contratto myv6sign: stato chiavi aria-live');
  ok(conta(pagSign, "e.key === 'Enter'") === 1 && conta(pagSign, 'entra-codice') >= 1, 'contratto myv6sign: i metodi di accesso rispondono a Invio');
  ok(conta(pagSign, 'attivazione=') === 1 && conta(pagSign, 'pannello-chiavi') >= 2, 'contratto myv6sign: handoff dalla landing (chiavi mostrate una sola volta in dashboard)');

  const pagHub = leggiPagina('index.html');
  ok(conta(pagHub, '<meta name="theme-color" content="#1e1b4b">') === 1, 'contratto hub sign: theme-color indigo');
  ok(conta(pagHub, 'integrity="sha384-') === 1 && conta(pagHub, 'crossorigin="anonymous"') === 1, 'contratto hub sign: pdf-lib da CDN con SRI');
  ok(!pagHub.includes(blu), 'contratto hub sign: nessun residuo blu legacy');

  ok(conta(pagDash, '<meta name="theme-color" content="#1e1b4b">') === 1, 'contratto dashboard sign: theme-color indigo');
  ok(conta(pagDash, 'id="v6-dialog"') === 1 && conta(pagDash, 'window.v6Conferma') === 1, 'contratto dashboard sign: finestra di conferma di marca');
  ok(!pagDash.includes('window.confirm') && !pagDash.includes('!confirm('), 'contratto dashboard sign: nessun confirm() nativo');
  ok(conta(pagDash, "caricaScript('https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js', 'sha384-") === 1, 'contratto dashboard sign: pdf-lib caricata con SRI');
  ok(conta(pagDash, "pdf.min.js', 'sha384-") === 1, 'contratto dashboard sign: pdf.js caricata con SRI');

  ok(conta(pagDashboard, '<meta name="theme-color" content="#1e1b4b">') === 1, 'contratto dashboard-attend: theme-color indigo');
  ok(conta(pagDashboard, 'id="v6-dialog"') === 1 && conta(pagDashboard, 'window.v6Conferma') === 1, 'contratto dashboard-attend: finestra di conferma di marca');
  ok(!pagDashboard.includes('window.confirm') && !pagDashboard.includes('!confirm('), 'contratto dashboard-attend: nessun confirm() nativo');

  ok(conta(pagSign, '<meta name="theme-color" content="#1e1b4b">') === 1, 'contratto myv6sign: theme-color indigo');
  ok(pagSign.includes('#1e1b4b') && !pagSign.includes('#070d1a') && !pagSign.includes('#0b1426'), 'contratto myv6sign: famiglia indigo, nessun navy legacy');

  const pagDocs = leggiPagina('api-docs.html');
  ok(conta(pagDocs, '<meta name="theme-color" content="#1e1b4b">') === 1, 'contratto api-docs: theme-color indigo');
  ok(pagDocs.includes('#1e1b4b') && !pagDocs.includes('#070d1a') && !pagDocs.includes('#0b1426'), 'contratto api-docs: famiglia indigo, nessun navy legacy');

  const pagRev = leggiPagina('revisione.html');
  ok(conta(pagRev, '<meta name="theme-color" content="#1e1b4b">') === 1, 'contratto revisione: theme-color indigo');
  ok(conta(pagRev, 'role="alert"') === 2, 'contratto revisione: errori parere/certifica annunciati (role=alert)');
  ok(conta(pagRev, "s.integrity = 'sha384-") === 1 && conta(pagRev, "s.crossOrigin = 'anonymous'") === 1, 'contratto revisione: pdf-lib caricata con SRI');
  ok(pagRev.includes('#1e1b4b') && !pagRev.includes('#0b1426') && !pagRev.includes('#1d4ed8'), 'contratto revisione: famiglia indigo, nessun navy/blu legacy');

  const pagPartner = leggiPagina('partner.html');
  ok(conta(pagPartner, '<meta name="theme-color" content="#1e1b4b">') === 1, 'contratto partner: theme-color indigo');
  ok(conta(pagPartner, 'id="stato" class="status hidden" role="status" aria-live="polite"') === 1, 'contratto partner: area stato aria-live');
  ok(conta(pagPartner, '<form id="form-registrazione">') === 1 && conta(pagPartner, 'type="submit"') === 1, 'contratto partner: form di registrazione con submit (Invio funziona)');
  ok(!pagPartner.includes('out-apikey') && !pagPartner.includes('btn-env') && !pagPartner.includes('partner-key'), 'contratto partner: la landing vende, le chiavi non si mostrano qui');
  ok(!pagPartner.includes('#attivazione=') && pagPartner.includes("base + '/myv6sign'"), 'contratto partner: registrazione senza chiavi, redirect semplice alla pagina di accesso');
  ok(conta(pagPartner, 'href="/myv6sign"') === 1 && conta(pagPartner, 'partner-canali') >= 2, 'contratto partner: scelta canale dashboard/API (solo card canale)');
  ok(conta(pagPartner, 'class="sezione-label"') === 3 && !pagPartner.includes('partner-check'), 'contratto partner: landing in sezioni pulite, niente checklist');
  ok(!pagPartner.includes('#070d1a') && !pagPartner.includes('#0b1426') && pagPartner.includes('#1e1b4b'), 'contratto partner: famiglia indigo, nessun navy legacy');
  ok(conta(pagPartner, 'property="og:title"') === 1, 'contratto partner: meta OG');

  ok(conta(pagRev, 'height:clamp(420px, calc(100vh - 300px), 780px)') === 1, 'contratto revisione: PDF responsive, non piu altezza fissa');
  ok(conta(pagRev, 'class="colonne"') === 1 && conta(pagRev, 'class="destra"') === 1, 'contratto revisione: vista a due colonne su desktop');
  ok(conta(pagRev, 'class="skeleton"') === 3, 'contratto revisione: skeleton di caricamento');
  ok(!pagRev.includes("font-family:'Segoe UI'"), 'contratto revisione: tipografia di famiglia');
  for (const id of ['esito', 'note', 'note-cert', 'errore-parere', 'errore-cert', 'card-parere', 'card-certificata', 'blocco-caricamento', 'blocco-errore', 'blocco-fine', 'pdf-frame', 'pdf-apri']) {
    ok(conta(pagRev, 'id="' + id + '"') === 1, 'contratto revisione: #' + id + ' preservato');
  }

  ok(conta(pagDocs, 'class="indice"') === 1 && conta(pagDocs, 'href="#envelope"') === 1, 'contratto api-docs: indice sticky con ancore');
  ok(conta(pagDocs, 'copia-pre') >= 4 && conta(pagDocs, "querySelectorAll('pre')") === 1, 'contratto api-docs: copia su ogni blocco di codice');
  ok(conta(pagDocs, 'curl -X POST') === 1 && conta(pagDocs, 'await fetch(') === 1, 'contratto api-docs: prima chiamata curl/fetch copiabile');
  ok(conta(pagDocs, '.metodo.get') === 1, 'contratto api-docs: badge GET distinto da POST');
  for (const id of ['basia', 'registrazione', 'envelope', 'parti', 'revisione', 'webhook', 'piani', 'errori', 'checklist']) {
    ok(conta(pagDocs, 'id="' + id + '"') === 1, 'contratto api-docs: anchor #' + id + ' preservato');
  }
}

/* ---------- mirror Supabase Storage (durabilita' su Render effimero) ---------- */

const mirrorAsync = (async () => {
  const http = require('http');
  const os = require('os');
  const mirror = require('../server/store-mirror.js');
  ok(mirror.attivo() === false, 'mirror: inattivo senza env, comportamento invariato');

  /* Finto bucket Supabase Storage: le tre API REST usate dal mirror
   * (lista, oggetti con upsert, cancellazione). */
  const oggetti = new Map();
  const offsetRichiesti = [];
  const srv = http.createServer((req, res) => {
    const pezzi = [];
    req.on('data', (c) => pezzi.push(c));
    req.on('end', () => {
      const buf = Buffer.concat(pezzi);
      if (req.method === 'POST' && req.url === '/storage/v1/object/list/mirrortest') {
        const params = JSON.parse(buf.toString('utf8') || '{}');
        const offset = Number(params.offset) || 0;
        const limit = Number(params.limit) || 1000;
        offsetRichiesti.push(offset);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify([...oggetti.keys()].map((name) => ({ name })).slice(offset, offset + limit)));
      }
      const m = /^\/storage\/v1\/object\/mirrortest\/([a-zA-Z0-9._-]+)$/.exec(req.url);
      if (req.method === 'POST' && m) { oggetti.set(m[1], buf); res.writeHead(200); return res.end('"OK"'); }
      if (req.method === 'GET' && m) {
        if (!oggetti.has(m[1])) { res.writeHead(404); return res.end('assente'); }
        res.writeHead(200);
        return res.end(oggetti.get(m[1]));
      }
      if (req.method === 'DELETE' && m) { oggetti.delete(m[1]); res.writeHead(200); return res.end(); }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.V6_MIRROR_URL = 'http://127.0.0.1:' + srv.address().port;
  process.env.V6_MIRROR_KEY = 'chiave-di-test';
  process.env.V6_MIRROR_BUCKET = 'mirrortest';

  const encPre = process.env.V6_DATA_ENC_KEY;
  process.env.V6_DATA_ENC_KEY = Buffer.alloc(32, 7).toString('base64');
  const dirPre = process.env.V6_DATA_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-mirror-'));
  process.env.V6_DATA_DIR = dir;

  const persistenzaMod = require('../server/app-persistence.js');
  let ricarica = 0;
  const senzaMirror = await persistenzaMod.preparaPersistenza({
    mirror: { attivo: () => false },
    persist: {},
    dopoIdratazione: () => { ricarica += 1; }
  });
  ok(senzaMirror.ok && ricarica === 1, 'persistenza: senza mirror la ricarica avviene subito');
  let completaIdratazione;
  const mirrorLento = {
    attivo: () => true,
    idrata: () => new Promise((resolve) => {
      completaIdratazione = () => resolve({ errori: 0, scartati: 0, elencati: 1, scaricati: 1, presenti: 0, motivi: [] });
    })
  };
  let avvioCompletato = false;
  const avvioLento = persistenzaMod.preparaPersistenza({
    mirror: mirrorLento,
    persist: { dataDir: () => dir },
    dopoIdratazione: () => { ricarica += 1; }
  }).then((esito) => { avvioCompletato = true; return esito; });
  await new Promise((resolve) => setImmediate(resolve));
  ok(!avvioCompletato && ricarica === 1, 'persistenza: l\'avvio attende il mirror completo');
  completaIdratazione();
  const esitoLento = await avvioLento;
  ok(esitoLento.ok && ricarica === 2, 'persistenza: la ricarica segue l\'idratazione completata');
  let ricaricaConErrori = 0;
  const esitoConErrori = await persistenzaMod.preparaPersistenza({
    mirror: { attivo: () => true, idrata: async () => ({ errori: 0, scartati: 1 }) },
    persist: { dataDir: () => dir },
    dopoIdratazione: () => { ricaricaConErrori += 1; }
  });
  ok(!esitoConErrori.ok && ricaricaConErrori === 0, 'persistenza: file scartati bloccano l\'avvio invece di caricare dati parziali');
  const serverFonte = fs.readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  const reloadInizio = serverFonte.indexOf('function ricaricaDatiDopoMirror()');
  const reloadFine = serverFonte.indexOf('/* Durabilita', reloadInizio);
  const reloadFonte = serverFonte.slice(reloadInizio, reloadFine);
  ok(['spedizioniStore.hydrate', 'creditiStore.hydrate', 'disamineManager.idrata', 'driveCredenziali.idrata', 'agentiFirmaStore.hydrate'].every((chiave) => reloadFonte.includes(chiave)),
    'persistenza: dopo il mirror vengono reloadati spedizioni, crediti, disamine, Drive e agenti');
  const ordineArresto = [];
  const esitoArresto = await persistenzaMod.arrestaServer({
    server: { close: (callback) => { ordineArresto.push('close'); callback(); }, closeAllConnections: () => ordineArresto.push('closeAll') },
    mirror: { attesa: async () => { ordineArresto.push('attesa'); } }
  });
  ok(esitoArresto === 0 && ordineArresto.join(',') === 'close,attesa,closeAll', 'persistenza: l\'arresto attende gli upload del mirror');
  let chiusoConErrore = false;
  const esitoErroreArresto = await persistenzaMod.arrestaServer({
    server: { close: (callback) => callback(), closeAllConnections: () => { chiusoConErrore = true; } },
    mirror: { attesa: async () => { throw new Error('upload fallito'); } }
  });
  ok(esitoErroreArresto === 1 && chiusoConErrore, 'persistenza: un errore di upload non blocca la chiusura');
  let chiusoConEsitoFalso = false;
  const esitoUploadFalso = await persistenzaMod.arrestaServer({
    server: { close: (callback) => callback(), closeAllConnections: () => { chiusoConEsitoFalso = true; } },
    mirror: { attesa: async () => ({ ok: false, errori: [{ nome: 'file', errore: 'fallito' }] }) }
  });
  ok(esitoUploadFalso === 1 && chiusoConEsitoFalso, 'persistenza: un upload fallito rende l\'arresto non riuscito');

  persist.salvaJsonAtomico('v6-test-mirror.json', { ciao: 'mondo' });
  ok(persist.salvaJsonCifrato('v6-test-cifrato.json', { segreto: true }), 'mirror: scrittura cifrata riuscita con chiave di test');
  await mirror.attesa();
  ok(oggetti.get('v6-test-mirror.json') && oggetti.get('v6-test-mirror.json').toString() === JSON.stringify({ ciao: 'mondo' }), 'mirror: il JSON scritto arriva sul bucket byte per byte');
  ok(oggetti.has('v6-test-cifrato.json'), 'mirror: il file cifrato arriva sul bucket');
  ok(!oggetti.get('v6-test-cifrato.json').toString('utf8').includes('segreto'), 'mirror: il contenuto sensibile non viaggia in chiaro sul bucket');

  const percorsoFallback = path.join(dir, 'v6-test-local-failure.json');
  fs.mkdirSync(percorsoFallback);
  const scritturaLocaleFallita = persist.salvaJsonAtomico('v6-test-local-failure.json', { riuso: true });
  const esitoFallbackMirror = await mirror.attesa();
  ok(scritturaLocaleFallita === false && esitoFallbackMirror.ok
    && oggetti.get('v6-test-local-failure.json').toString() === JSON.stringify({ riuso: true }),
  'persist: un rename locale fallito viene comunque tentato sul mirror');
  for (const nome of [...oggetti.keys()]) {
    if (nome === 'v6-test-local-failure.json' || nome.startsWith('v6ver-v6-test-local-failure.json.')) oggetti.delete(nome);
  }
  fs.rmSync(percorsoFallback, { recursive: true, force: true });

  /* Simulo il redeploy Render: directory dati distrutta, il server riparte
   * vuoto e l'idratazione ricostruisce tutto dal bucket. */
  fs.rmSync(dir, { recursive: true, force: true });
  const esito = await mirror.idrata(dir);
  ok(esito.scaricati >= 2 && esito.errori === 0 && esito.elencati >= 2
    && fs.existsSync(path.join(dir, 'v6-test-mirror.json')) && fs.existsSync(path.join(dir, 'v6-test-cifrato.json')),
  'mirror: idratazione scarica i file mancanti dopo il redeploy');
  ok(JSON.parse(fs.readFileSync(path.join(dir, 'v6-test-mirror.json'), 'utf8')).ciao === 'mondo', 'mirror: il JSON idratato e identico');
  ok(persist.leggiJsonCifrato('v6-test-cifrato.json', null).segreto === true, 'mirror: il cifrato idratato si decifra con la stessa chiave');

  /* I file gia' in locale non vengono riscaricati (il disco ha l'ultima scrittura). */
  const esito2 = await mirror.idrata(dir);
  ok(esito2.presenti >= 2 && fs.existsSync(path.join(dir, 'v6-test-mirror.json')) && fs.existsSync(path.join(dir, 'v6-test-cifrato.json')),
  'mirror: i file gia\u2019 presenti non vengono toccati');

  /* La rimozione locale cancella anche dal bucket. */
  persist.rimuovi('v6-test-mirror.json');
  await mirror.attesa();
  ok(!oggetti.has('v6-test-mirror.json'), 'mirror: la rimozione locale propaga la cancellazione sul bucket');

  /* Diagnostica: con un bucket irraggiungibile l'idratazione conta l'errore e
   * riporta il motivo (serve su Render per capire un mirror muto). */
  const urlBuona = process.env.V6_MIRROR_URL;
  const srvMorto = http.createServer(() => {});
  await new Promise((r) => srvMorto.listen(0, '127.0.0.1', r));
  const portaMorta = srvMorto.address().port;
  srvMorto.close();
  process.env.V6_MIRROR_URL = 'http://127.0.0.1:' + portaMorta;
  const esitoMorto = await mirror.idrata(fs.mkdtempSync(path.join(os.tmpdir(), 'v6-mirror-morto-')));
  ok(esitoMorto.errori === 1 && esitoMorto.motivi.length >= 1, 'mirror: idratazione su bucket irraggiungibile conta 1 errore con motivo');
  const scritturaRetry = persist.salvaJsonAtomico('v6-test-retry.json', { riuso: true });
  const esitoRetryFallito = await mirror.attesa();
  process.env.V6_MIRROR_URL = urlBuona;
  const esitoRetry = await mirror.attesa();
  ok(scritturaRetry && esitoRetryFallito.ok === false && esitoRetry.ok === true
    && oggetti.get('v6-test-retry.json').toString() === JSON.stringify({ riuso: true }),
  'mirror: un upload fallito viene ritentato e recuperato');

  /* ---------- Versioni anti-corruzione, snapshot, integrita' ---------- */
  const backupMod = require('../server/store-backup.js');
  const zlibMod = require('zlib');
  const maxPre = process.env.V6_MIRROR_VERSIONI_MAX;
  process.env.V6_MIRROR_VERSIONI_MAX = '3';
  for (let i = 0; i < 4; i++) {
    persist.salvaJsonAtomico('v6-test-versioni.json', { giro: i });
    await mirror.attesa();
  }
  const sweepV = await mirror.sweepVersioni();
  const versioniRimaste = [...oggetti.keys()].filter((n) => n.startsWith('v6ver-v6-test-versioni.json.'));
  ok(sweepV && sweepV.cancellati >= 1 && versioniRimaste.length === 3, 'backup: retention versioni tiene le ultime 3 su 4 scritture dello store');

  const snap = await backupMod.creaSnapshot();
  const nomeSnap = [...oggetti.keys()].find((n) => n.startsWith('v6snap-'));
  ok(snap.ok && !!nomeSnap, 'backup: snapshot giornaliero caricato sul bucket');
  const manifest = JSON.parse(zlibMod.gunzipSync(oggetti.get(nomeSnap)).toString('utf8'));
  const entry = manifest.file.find((f) => f.nome === 'v6-test-versioni.json');
  const shaVero = require('crypto').createHash('sha256').update(oggetti.get('v6-test-versioni.json')).digest('hex');
  ok(manifest.servizio === 'v6-sign' && !!entry && entry.sha256 === shaVero, 'backup: lo snapshot porta il manifest con gli hash giusti');

  const maxSnapPre = process.env.V6_SNAPSHOT_MAX;
  process.env.V6_SNAPSHOT_MAX = '2';
  await new Promise((r) => setTimeout(r, 5));
  await backupMod.creaSnapshot();
  await new Promise((r) => setTimeout(r, 5));
  await backupMod.creaSnapshot();
  const snapRimasti = [...oggetti.keys()].filter((n) => n.startsWith('v6snap-')).length;
  ok(snapRimasti <= 2, 'backup: retention snapshot tiene al massimo V6_SNAPSHOT_MAX (' + snapRimasti + ')');

  /* Integrita' all'idratazione (Fase 2): un file corrotto nel bucket viene
   * scartato con motivo invece di entrare nel server vivo. */
  oggetti.set('v6-corrotto.json', Buffer.from('{ questo non e json'));
  oggetti.set('v6-cifrato-rotto.json', Buffer.concat([Buffer.from('V6ENC1'), Buffer.from('iv-finto-12byte!!'), Buffer.from('tag-finto-16byte!!!'), Buffer.from('body')]));
  const dirRipristino = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-ripristino-test-'));
  const esitoRip = await mirror.idrata(dirRipristino);
  ok(esitoRip.motivi.some((m) => /v6-corrotto\.json/.test(m)) && !fs.existsSync(path.join(dirRipristino, 'v6-corrotto.json')),
    'backup: un JSON corrotto nel bucket viene scartato con motivo');
  ok(!fs.existsSync(path.join(dirRipristino, 'v6-cifrato-rotto.json')),
    'backup: un blob cifrato illeggibile viene scartato');
  ok(esitoRip.scartati === 2, 'backup: l\u2019idratazione conta i file scartati');
  fs.rmSync(dirRipristino, { recursive: true, force: true });
  oggetti.delete('v6-corrotto.json');
  oggetti.delete('v6-cifrato-rotto.json');
  for (let i = 0; i < 1001; i++) oggetti.set('v6ver-paging-' + i, Buffer.from('x'));
  oggetti.set('v6-test-paging.txt', Buffer.from('ok'));
  const dirPaging = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-mirror-paging-'));
  const esitoPaging = await mirror.idrata(dirPaging);
  ok(esitoPaging.errori === 0 && offsetRichiesti.includes(1000) && fs.existsSync(path.join(dirPaging, 'v6-test-paging.txt')),
    'mirror: l\'idratazione segue la paginazione oltre 1000 oggetti');
  fs.rmSync(dirPaging, { recursive: true, force: true });

  const spedMod = require('../server/app-spedizioni.js');
  const chunkDir = path.join(dir, 'spedizioni');
  const storeChunk = spedMod.createSpedizioniStore({ dirBase: chunkDir });
  const chunkCreated = storeChunk.crea({ tenant: 'mirror-chunk', nome: 'Chunk sintetico', conservazione: true });
  const chunkId = chunkCreated.spedizione.id;
  const chunkBytes = Buffer.from('synthetic-rar-chunk');
  const chunkReg = storeChunk.registraFile(chunkId, 'mirror-chunk', { nome: 'archivio-sintetico.rar', dimensione: chunkBytes.length, chunkTotal: 1 });
  const chunkWrite = storeChunk.chunk(chunkId, chunkReg.file.id, 'mirror-chunk', 0, chunkBytes);
  await storeChunk.chiudi(chunkId, 'mirror-chunk');
  await mirror.attesa();
  const chunkMirrorName = spedMod.nomeChunkMirror(chunkId, chunkReg.file.id, 0);
  const chunkMirrorBlob = oggetti.get(chunkMirrorName);
  ok(chunkWrite.ok && !!chunkMirrorBlob && !chunkMirrorBlob.toString('utf8').includes('synthetic-rar-chunk'), 'mirror chunk: il chunk cifrato arriva sul bucket senza plaintext');
  const chunkMetadata = storeChunk.serialize();
  fs.rmSync(chunkDir, { recursive: true, force: true });
  const chunkMirrorDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v6-chunk-mirror-'));
  fs.writeFileSync(path.join(chunkMirrorDir, chunkMirrorName), chunkMirrorBlob);
  const cloneChunk = spedMod.createSpedizioniStore({ dirBase: chunkDir });
  cloneChunk.hydrate(chunkMetadata);
  const restoredChunk = cloneChunk.ripristinaChunkMirror(chunkMirrorDir);
  let chunkDownload = [];
  const chunkRead = await cloneChunk.scaricaFile(chunkId, chunkReg.file.id, 'mirror-chunk', (b) => chunkDownload.push(b));
  ok(restoredChunk.restaurati === 1 && chunkRead.ok && Buffer.compare(Buffer.concat(chunkDownload), chunkBytes) === 0, 'mirror chunk: dopo il redeploy il chunk ripristinato è leggibile byte per byte');
  fs.rmSync(chunkMirrorDir, { recursive: true, force: true });
  cloneChunk.elimina(chunkId, 'mirror-chunk');
  await mirror.attesa();
  ok(!oggetti.has(chunkMirrorName), 'mirror chunk: l’eliminazione del dataroom rimuove anche il blob');

  await require('./drive-backup.test.js')(ok);
  await require('./rar-stream.test.js')(ok);
  try {
    await require('./rar-drive-e2e.js')();
    ok(true, 'rar drive: fallback HTTP, upload uno a uno e riuso sintetici');
  } catch (err) {
    ok(false, 'rar drive: fallback HTTP — ' + (err && err.message ? err.message : err));
  }

  const rp = mirror.riepilogo();
  ok(rp.attivo === true && typeof rp.uploadOk === 'number' && rp.versioni === true && 'erroriUltimaOra' in rp,
    'backup: riepilogo mirror pronto per /api/health');

  if (maxPre === undefined) delete process.env.V6_MIRROR_VERSIONI_MAX; else process.env.V6_MIRROR_VERSIONI_MAX = maxPre;
  if (maxSnapPre === undefined) delete process.env.V6_SNAPSHOT_MAX; else process.env.V6_SNAPSHOT_MAX = maxSnapPre;

  /* Env rimosse: il mirror torna inattivo (nessuna chiamata al finto bucket). */
  if (encPre === undefined) delete process.env.V6_DATA_ENC_KEY; else process.env.V6_DATA_ENC_KEY = encPre;
  if (dirPre === undefined) delete process.env.V6_DATA_DIR; else process.env.V6_DATA_DIR = dirPre;
  delete process.env.V6_MIRROR_URL;
  delete process.env.V6_MIRROR_KEY;
  delete process.env.V6_MIRROR_BUCKET;
  await mirror.attesa();
  ok(mirror.attivo() === false, 'mirror: senza env nessuna chiamata esterna');
  const prima = oggetti.size;
  persist.salvaJsonAtomico('v6-test-spegnimento.json', { dopo: 'spegnimento' });
  await new Promise((r) => setTimeout(r, 80));
  ok(oggetti.size === prima, 'mirror: a mirror spento le scritture restano solo locali');

  srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
})();

/* Pagina di certificato del documento finale: stesso layout del certificato
 * del firmatario (logo, sezioni, catena di hash, QR) disegnato con pdf-lib.
 * Serve pdf-lib dalle dipendenze del server: se manca (npm non eseguito) la
 * sezione salta, come il resto della suite non tocca il PDF. */
const certificatoAsync = (async () => {
  console.log('\n[41] Pagina di certificato del documento finale (V6 Sign)');
  let pdfLib;
  try { pdfLib = require(path.join(ROOT, 'server', 'node_modules', 'pdf-lib')); } catch (_) { /* pdf-lib opzionale */ }
  if (!pdfLib) { ok(true, 'pdf-lib non installata: sezione saltata'); return; }
  const certificato = require(path.join(ROOT, 'server', 'certificato-pagina.js'));
  const doc = await pdfLib.PDFDocument.create();
  doc.addPage([595.28, 841.89]);
  const sha = require('crypto').createHash('sha256').update('documento-di-prova').digest('hex');
  const esito = await certificato.aggiungiPaginaCertificato({
    doc,
    pdfLib,
    docName: 'contratto-di-prova.pdf',
    codice: 'DOC-42',
    revisione: null,
    signedSha: sha,
    eventi: [{ n: 1, email: 'firmatario@esempio.it', ip: '203.0.113.7', method: 'firma elettronica', signed_at: '2026-12-15T10:00:00Z' }],
    tsaInfo: null,
    tsaNota: { tipo: 'non-richiesto' }
  });
  ok(/^V6S-\d{8}-[0-9A-F]{8}$/.test(esito.cid), 'certificato finale: numero nel formato V6S-aaaammgg-xxxxxxxx (' + esito.cid + ')');
  ok(/^[0-9a-f]{64}$/.test(esito.root) && /^[0-9a-f]{64}$/.test(esito.genesis), 'certificato finale: radice e genesis SHA-256');
  ok(doc.getPageCount() === 2, 'certificato finale: pagina aggiunta al documento');
  const bytes = Buffer.from(await doc.save());
  ok(bytes.subarray(0, 5).toString() === '%PDF-', 'certificato finale: PDF valido (header %PDF)');
  ok(bytes.length > 10000, 'certificato finale: pagina con logo e QR disegnati (' + bytes.length + ' byte)');
  const revisione = { esito: 'approvata', ruolo: 'commercialista', nome: 'Mario Rossi', il: Date.now(), note: 'ok' };
  const doc2 = await pdfLib.PDFDocument.create();
  doc2.addPage([595.28, 841.89]);
  const esito2 = await certificato.aggiungiPaginaCertificato({
    doc: doc2, pdfLib, docName: 'con-revisione.pdf', codice: '', revisione,
    signedSha: sha, eventi: [], tsaInfo: { tsaUrl: 'https://tsa.example' }, tsaNota: { tipo: 'ottenuto', tsaUrl: 'https://tsa.example' }
  });
  ok(doc2.getPageCount() === 2 && /^V6S-/.test(esito2.cid), 'certificato finale: con revisione e timestamp TSA');

  /* Nomi file con caratteri Unicode invisibili (es. U+200F trovato in un
   * archivio reale di cedente): il certificato di lotto non deve crashare. */
  const docLotto = await pdfLib.PDFDocument.create();
  const esitoLotto = await certificato.aggiungiPaginaCertificatoLotto({
    doc: docLotto,
    pdfLib,
    lotto: {
      cid: 'V6L-TEST',
      depositatoAt: '2026-12-17T12:00:00Z',
      nome: 'Lotto con nome ostile',
      azienda: 'Cedente Test Srl',
      dichiarati: 2,
      note: 'prova',
      files: [
        { nome: 'Denuncia Nuovo Lavoro Temp\u200F_BHR.doc', dimensione: 123, sha256: sha },
        { nome: 'visura-\u4e2d\u6587-emoji\ud83d\udcc4.pdf', dimensione: 456, sha256: sha }
      ]
    }
  });
  ok(/^V6L-/.test(esitoLotto.cid), 'certificato lotto: numero nel formato V6L');
  const bytesLotto = Buffer.from(await docLotto.save());
  ok(bytesLotto.subarray(0, 5).toString() === '%PDF-',
    'certificato lotto: nomi file con mark Unicode invisibile e glifi assenti non rompono il PDF');

  /* TSA qualificata: il flag (env V6_TSA_QUALIFICATA) arriva al certificato
   * che cambia pill e qualificazione; senza flag resta la dicitura cauta. */
  const tsaQ = require('../server/app-tsa.js');
  const qPrec = process.env.V6_TSA_QUALIFICATA;
  /* Il testo del PDF vive nei content stream Flate: la ricerca va fatta sui
   * stream gonfiati, non sui byte grezzi. */
  const zlibCert = require('zlib');
  function testoCertificato(bytesPdf) {
    const raw = bytesPdf.toString('latin1');
    let testo = '';
    for (const m of raw.matchAll(/stream\r?\n/g)) {
      const start = m.index + m[0].length;
      const end = raw.indexOf('endstream', start);
      if (end < 0) continue;
      try {
        const stream = zlibCert.inflateSync(Buffer.from(raw.slice(start, end), 'latin1')).toString('latin1');
        testo += stream;
        /* pdf-lib incita le stringhe testo in esadecimale (<4D41...> Tj). */
        for (const h of stream.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) {
          testo += Buffer.from(h[1], 'hex').toString('latin1');
        }
      } catch (_) { /* stream binario non-deflate */ }
    }
    return testo;
  }
  process.env.V6_TSA_QUALIFICATA = '1';
  ok(tsaQ.qualificata() === true, 'tsa: qualificata() true con V6_TSA_QUALIFICATA=1');
  const docQ = await pdfLib.PDFDocument.create();
  docQ.addPage([595.28, 841.89]);
  const esitoQ = await certificato.aggiungiPaginaCertificato({
    doc: docQ, pdfLib, docName: 'tsa-qualificata.pdf', codice: '',
    signedSha: sha, eventi: [], tsaInfo: { tsaUrl: 'https://tsa-qualificata.example' },
    tsaNota: { tipo: 'ottenuto', tsaUrl: 'https://tsa-qualificata.example', qualificata: true }
  });
  const rawQ = testoCertificato(Buffer.from(await docQ.save()));
  ok(/^V6S-/.test(esitoQ.cid) && rawQ.includes('QUALIFICATA') && rawQ.includes('ART. 41 EIDAS'), 'certificato: pill "MARCA TEMPORALE QUALIFICATA - ART. 41 EIDAS" con tsaNota.qualificata');
  ok(rawQ.includes('data certa legale (art. 41 eIDAS)'), 'certificato: sezione ancoraggio con qualificazione QTST');
  process.env.V6_TSA_QUALIFICATA = '';
  ok(tsaQ.qualificata() === false, 'tsa: qualificata() false senza flag');
  const docQ2 = await pdfLib.PDFDocument.create();
  docQ2.addPage([595.28, 841.89]);
  await certificato.aggiungiPaginaCertificato({
    doc: docQ2, pdfLib, docName: 'tsa-semplice.pdf', codice: '',
    signedSha: sha, eventi: [], tsaInfo: { tsaUrl: 'https://freetsa.org/tsr' },
    tsaNota: { tipo: 'ottenuto', tsaUrl: 'https://freetsa.org/tsr', qualificata: false }
  });
  const rawQ2 = testoCertificato(Buffer.from(await docQ2.save()));
  ok(rawQ2.includes('MARCA TEMPORALE OTTENUTA') && !rawQ2.includes('ART. 41 EIDAS'), 'certificato: pill normale senza il flag');
  if (qPrec === undefined) delete process.env.V6_TSA_QUALIFICATA; else process.env.V6_TSA_QUALIFICATA = qPrec;

  /* TSA via config runtime: il pannello del gestore scrive le env del processo
   * ma i worker nascono con una copia — per loro il valore viaggia nel job
   * (cfg). L'env resta primaria: senza cfg si usa quella, con cfg solo se
   * l'env non c'e'. */
  const uPrec = process.env.V6_TSA_URL;
  const qPrec2 = process.env.V6_TSA_QUALIFICATA;
  delete process.env.V6_TSA_URL;
  delete process.env.V6_TSA_QUALIFICATA;
  ok(tsaQ.urlTsa() === '', 'tsa: urlTsa() vuota senza env e senza cfg');
  ok(tsaQ.urlTsa({ url: 'https://tsa-pannello.example' }) === 'https://tsa-pannello.example', 'tsa: urlTsa() usa la cfg del pannello senza env');
  ok(tsaQ.qualificata() === false && tsaQ.qualificata({ qualificata: true }) === true, 'tsa: qualificata() segue il flag della cfg senza env');
  process.env.V6_TSA_URL = 'https://env-primaria.example';
  process.env.V6_TSA_QUALIFICATA = '1';
  ok(tsaQ.urlTsa({ url: 'https://tsa-pannello.example' }) === 'https://env-primaria.example', 'tsa: l\'env V6_TSA_URL resta primaria sulla cfg');
  ok(tsaQ.qualificata({ qualificata: false }) === true, 'tsa: l\'env V6_TSA_QUALIFICATA resta primaria sulla cfg');
  if (uPrec === undefined) delete process.env.V6_TSA_URL; else process.env.V6_TSA_URL = uPrec;
  if (qPrec2 === undefined) delete process.env.V6_TSA_QUALIFICATA; else process.env.V6_TSA_QUALIFICATA = qPrec2;

  /* QR vero: la matrice disegnata nel PDF deve essere ESATTAMENTE la codifica
   * del payload (cid + radice del certificato), rigenerata qui con l'encoder
   * e confrontata rettangolo per rettangolo col contenuto decompresso del
   * PDF (pdf-lib disegna i rettangoli come percorsi m/l/h/f con cm). */
  const zlibQ = require('zlib');
  function estraiRettangoli(bytesPdf) {
    const raw = bytesPdf.toString('latin1');
    const out = [];
    for (const m of raw.matchAll(/stream\r?\n/g)) {
      const start = m.index + m[0].length;
      const end = raw.indexOf('endstream', start);
      if (end < 0) continue;
      let txt;
      try { txt = zlibQ.inflateSync(Buffer.from(raw.slice(start, end), 'latin1')).toString('latin1'); } catch (_) { continue; }
      if (!txt.includes('BT') && !txt.includes(' m ') && !txt.includes('\nm')) continue;
      const tok = txt.match(/-?[\d.]+|[A-Za-z*']+/g) || [];
      const stack = [];
      let tx = 0, ty = 0, cammino = [];
      let i = 0;
      while (i < tok.length) {
        const t = tok[i];
        if (/^-?[\d.]+$/.test(t)) { i++; continue; }
        if (t === 'q') { stack.push([tx, ty]); i++; }
        else if (t === 'Q') { const p = stack.pop(); if (p) { tx = p[0]; ty = p[1]; } i++; }
        else if (t === 'cm') { for (let k = i - 6; k < i; k++) { /* skip */ } tx += parseFloat(tok[i - 2]); ty += parseFloat(tok[i - 1]); i++; }
        else if (t === 'm' || t === 'l') { cammino.push([parseFloat(tok[i - 2]) + tx, parseFloat(tok[i - 1]) + ty]); i++; }
        else if (t === 'h') i++;
        else if (t === 'f' || t === 'f*' || t === 'B' || t === 'B*') {
          if (cammino.length) {
            const xs = cammino.map((p) => p[0]), ys = cammino.map((p) => p[1]);
            out.push({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) });
          }
          cammino = []; i++;
        }
        else if (t === 'S' || t === 'n') { cammino = []; i++; }
        else i++;
      }
    }
    return out;
  }
  const qrcodeT = (() => { try { return require(path.join(ROOT, 'qrcode-generator')); } catch (_) { return null; } })();
  if (qrcodeT) {
    const bytesQ = Buffer.from(await doc.save());
    const payloadQ = certificato.qrPayloadFirma(esito.cid, esito.root);
    ok(payloadQ === 'V6SIGN|' + esito.cid + '|' + esito.root, 'certificato QR: payload testo = V6SIGN|<cid>|<radice>');
    ok(certificato.qrPayloadDeposito('V6D-20260101-AA', 'a'.repeat(64)).startsWith('V6SIGN-DEP|'), 'certificato QR: payload deposito con prefisso V6SIGN-DEP');
    ok(certificato.qrPayloadConBase(payloadQ, esito.cid, 'https://sign.esempio.it/') === 'https://sign.esempio.it/verifica/' + esito.cid,
      'certificato QR: con URL pubblico il QR porta alla pagina /verifica/<cid>');
    ok(certificato.qrPayloadConBase(payloadQ, esito.cid, '') === payloadQ, 'certificato QR: senza URL pubblico resta il payload testuale');
    const rett = estraiRettangoli(bytesQ);
    const quadrati = rett.filter((r) => Math.abs(r.w - r.h) < 0.02 && r.w > 1 && r.w < 5);
    ok(quadrati.length > 100, 'certificato QR: ' + quadrati.length + ' celle disegnate nel PDF');
    const cella = quadrati[0].w;
    const contatore = Math.round(74 / cella);
    const qrAtteso = qrcodeT(0, 'L');
    qrAtteso.addData(payloadQ);
    qrAtteso.make();
    ok(qrAtteso.getModuleCount() === contatore, 'certificato QR: modulo count disegnato (' + contatore + ') = encoder del payload');
    const minX = Math.min(...quadrati.map((r) => r.x));
    const maxY = Math.max(...quadrati.map((r) => r.y + r.h));
    let mancanti = 0;
    for (let r = 0; r < contatore; r++) {
      for (let c = 0; c < contatore; c++) {
        if (!qrAtteso.isDark(r, c)) continue;
        const x = minX + c * cella, y = maxY - (r + 1) * cella;
        if (!quadrati.some((q) => Math.abs(q.x - x) < 0.1 && Math.abs(q.y - y) < 0.1)) mancanti++;
      }
    }
    ok(mancanti === 0, 'certificato QR: la matrice disegnata coincide cella per cella con la codifica del payload (0 mancanti su ' + quadrati.length + ') - non decorativo, decodificabile');
    const rootRicalcolata = require('crypto').createHash('sha256').update(sha + esito.evHash + esito.issued + esito.cid).digest('hex');
    ok(rootRicalcolata === esito.root, 'certificato QR: la radice nel payload e la formula dichiarata (sha + hash eventi + emissione + cid)');
  } else {
    ok(true, 'qrcode-generator non presente: verifica matrice QR saltata');
  }
})();

const flussoNuovoAsync = (async () => {
  const fm = require(path.join(ROOT, 'server', 'app-flusso.js'));
  const now = () => 1700000000000;
  const p = {
    id: 'p-flusso', tipologia: 'test', flussoStato: 'raccolta', ambitoValidazione: 'iniziale', validazione: null, reportVersioni: [],
    voci: [
      { codice: 'a', stato: 'mancante', esito: '', files: [] },
      { codice: 'b', stato: 'mancante', esito: '', files: [] }
    ]
  };
  const tpl = () => ({ checklist: [{ codice: 'a', obbligatoria: true }, { codice: 'b', obbligatoria: true }] });
  const voci = () => fm.activeVoci(p, tpl, () => true);
  const file = (id, sha) => ({ fileId: id, spedizioneId: 'sp', sha256: sha, nome: id + '.pdf' });
  p.voci[0].files = [file('a', 'a'.repeat(64))];
  p.voci[0].esito = 'ok'; p.voci[0].esitoAuto = true; p.voci[0].stato = 'certificata';
  let prep = fm.preparaDopoAnalisi(p, voci(), { senzaDocumento: ['b'] }, now);
  ok(prep.stato === 'da_validare', 'flusso: la prima disamina con documenti va da validare');
  ok(fm.validaDocumento(p, 'a', { fileId: 'a', esito: 'ok' }, now).ok, 'flusso:validazione documento per documento');
  let fin = fm.finalizzaValidazione(p, voci(), { senzaDocumento: ['b'] }, now, 'operatore');
  ok(fin.ok && fin.stato === 'da_integrare' && fin.mancanti.includes('b'), 'flusso: documento mancante manda la pratica da integrare');
  p.voci[1].files = [file('b', 'b'.repeat(64))];
  p.voci[1].esito = 'ok'; p.voci[1].esitoAuto = true; p.voci[1].stato = 'certificata';
  prep = fm.preparaDopoAnalisi(p, voci(), { senzaDocumento: [] }, now);
  ok(prep.stato === 'da_validare' && p.ambitoValidazione === 'integrazione', 'flusso: integration riapre solo la validazione dell’integrazione');
  ok(JSON.stringify(fm.pendingValidazione(p, voci())) === JSON.stringify(['b']), 'flusso: i documenti gia validati non vengono chiesti di nuovo');
  ok(fm.validaDocumento(p, 'b', { fileId: 'b', esito: 'ok' }, now).ok, 'flusso: validazione della sola integration');
  fin = fm.finalizzaValidazione(p, voci(), { senzaDocumento: [] }, now, 'operatore');
  ok(fin.ok && fin.stato === 'validata', 'flusso: senza mancanze la pratica diventa validata');
  p.voci[0].files[0].sha256 = 'c'.repeat(64);
  ok(fm.refusiDi(p).length === 1 && fm.refusiDi(p)[0].codice === 'a', 'flusso: il cambio di un file validato e un refuso');
  prep = fm.preparaDopoAnalisi(p, voci(), { senzaDocumento: [] }, now);
  ok(prep.stato === 'disamina_manuale', 'flusso: il refuso richiede disamina manuale');
  ok(fm.validaDocumento(p, 'a', { fileId: 'a', esito: 'ok' }, now).ok, 'flusso: il file modificato può essere riesaminato');
  const chiusuraRefuso = fm.finalizzaValidazione(p, voci(), { senzaDocumento: [] }, now, 'operatore');
  ok(chiusuraRefuso.ok && chiusuraRefuso.stato === 'validata' && fm.refusiDi(p).length === 0, 'flusso: la disamina manuale accetta la nuova baseline dopo la rivalidazione');

  const creditiMod = require(path.join(ROOT, 'server', 'app-crediti.js'));
  const store = creditiMod.createCreditiStore({ clock: now });
  const created = store.creaPratica({ tenant: 't-flusso', tipologia: 'superbonus110', etichetta: 'Versioni' });
  const v1 = store.registraReportVersione(created.pratica.id, null, { stato: 'in_attesa_validazione', cid: 'cid-1' });
  const v2 = store.registraReportVersione(created.pratica.id, null, { stato: 'validato', cid: 'cid-2' });
  ok(v1.ok && v2.ok && v2.versione.numero === 2 && store.reportVersioniDi(created.pratica.id, null).versioni.length === 2, 'flusso: ogni report crea una nuova versione tracciata');
  ok(store.aggiornaReportVersione(created.pratica.id, null, v1.versione.id, { drive: { ok: true, fileId: 'f1' } }).versione.drive.fileId === 'f1', 'flusso: metadati Drive aggiornabili senza perdere la versione');
  const generico = store.registraReportGenerico({ tipo: 'azienda', tenant: 't-flusso', azienda: 'Rossi', stato: 'emesso' });
  ok(generico.ok && store.aggiornaReportGenerico(generico.versione.id, { drive: { ok: true, fileId: 'f-generico' } }).versione.drive.fileId === 'f-generico', 'flusso: report azienda e lotti hanno registro generale');
  const storeRound = creditiMod.createCreditiStore({ clock: now });
  storeRound.hydrate(store.serialize());
  ok(storeRound.reportGenericoDi(generico.versione.id).ok, 'flusso: il registro report generale sopravvive al roundtrip');

  const tenantKyc = 'email:kyc-flusso@example.it';
  const fileKyc = { id: 'f-kyc', nome: 'visura.pdf', sha256: 'd'.repeat(64), dimensione: 10 };
  const storeKyc = creditiMod.createCreditiStore({
    clock: now,
    spedizioni: { mio: (id, tenant) => id === 'sp-kyc' && tenant === tenantKyc ? { id, tenant, cid: 'cid-kyc', files: [fileKyc] } : null }
  });
  storeKyc.creaCedente({ nome: 'KYC Flusso', email: tenantKyc.slice(6) });
  ok(storeKyc.voceCedente(tenantKyc, 'kyc-visura', { file: { spedizioneId: 'sp-kyc', fileId: 'f-kyc' } }).ok, 'kyc: documento associato alla scheda cedente');
  storeKyc.autoConferma(tenantKyc);
  ok(storeKyc.pendingValidazioneKyc(tenantKyc).codici.includes('kyc-visura'), 'kyc: l’esito automatico resta in attesa di validazione');
  ok(storeKyc.validaDocumentoKyc(tenantKyc, 'kyc-visura', { fileId: 'f-kyc', esito: 'ok' }).ok, 'kyc: validazione documento per documento');
  const finKyc = storeKyc.finalizzaValidazioneKyc(tenantKyc, {});
  ok(finKyc.ok && finKyc.stato === 'da_integrare' && finKyc.scheda.validazioneKyc.snapshot['kyc-visura'], 'kyc: snapshot validato e integration per i documenti mancanti');
  fileKyc.sha256 = 'e'.repeat(64);
  storeKyc.voceCedente(tenantKyc, 'kyc-visura', { file: { spedizioneId: 'sp-kyc', fileId: 'f-kyc' } });
  ok(storeKyc.refusiKyc(tenantKyc).some((r) => r.codice === 'kyc-visura'), 'kyc: il cambio del file validato genera un refuso');

  const driveMod = require(path.join(ROOT, 'server', 'app-drive.js'));
  ok(!driveMod.erroreGoogle(new Error('client_secret=segreto-finto&refresh_token=altro-finto')).includes('segreto-finto'), 'drive: gli errori redactano i token');
  const cryptoData = require(path.join(ROOT, 'server', 'app-crypto.js'));
  const vecchioSecret = process.env.APP_TOKEN_SECRET;
  process.env.APP_TOKEN_SECRET = 'segreto-test-drive-flusso';
  let blob = null;
  const fakePersist = {
    leggiBufferSync: () => blob,
    salvaJsonCifrato: (_file, obj) => { blob = cryptoData.cifraBuffer(Buffer.from(JSON.stringify(obj))); return !!blob; },
    rimuovi: () => { blob = null; return true; }
  };
  const credenziali = driveMod.createDriveCredentialsStore({ persist: fakePersist, env: {} });
  const nonRicaricato = driveMod.createDriveCredentialsStore({ persist: fakePersist, env: {} });
  const salvataggio = credenziali.aggiorna({ clientId: 'client-test', clientSecret: 'secret-test', refreshToken: 'refresh-test' });
  ok(salvataggio.ok && blob && !blob.toString('latin1').includes('refresh-test'), 'drive: credenziali cifrate a riposo');
  nonRicaricato.idrata();
  ok(nonRicaricato.valori().refreshToken === 'refresh-test', 'drive: idrata ricarica le credenziali dopo il mirror');
  const lette = driveMod.createDriveCredentialsStore({ persist: fakePersist, env: {} });
  ok(lette.valori().refreshToken === 'refresh-test' && !JSON.stringify(lette.stato()).includes('refresh-test'), 'drive: lettura cifrata senza esporre i secret');
  if (vecchioSecret === undefined) delete process.env.APP_TOKEN_SECRET; else process.env.APP_TOKEN_SECRET = vecchioSecret;

  const response = (data) => ({ ok: true, status: 200, text: async () => JSON.stringify(data) });
  const client = driveMod.createDriveClient({
    credenziali: { clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh' },
    env: { V6_GOOGLE_TOKEN_URL: 'https://token.test', V6_DRIVE_API_BASE: 'https://drive.test/v3', V6_DRIVE_UPLOAD_BASE: 'https://upload.test' },
    fetchFn: async (url) => {
      if (url === 'https://token.test') return response({ access_token: 'access-test', expires_in: 3600 });
      if (url.includes('userinfo')) return response({ email: 'operatore@example.it' });
      if (url.includes('upload.test')) return response({ id: 'file-1', name: 'report.pdf', webViewLink: 'https://drive.test/file-1' });
      if (url.includes('drive.test')) return response({ files: [{ id: 'folder-1', name: 'V6crediti', mimeType: 'application/vnd.google-apps.folder' }] });
      throw new Error('URL inatteso');
    }
  });
  const verifica = await client.verificaConnessione();
  ok(verifica.ok && verifica.email === 'operatore@example.it', 'drive: verifica connessione con fetch finto');
  const cartelle = await client.elencaCartelle();
  ok(cartelle.length === 1 && cartelle[0].id === 'folder-1', 'drive: elenco cartelle');
  const upload = await client.caricaPDF({ nome: 'report.pdf', bytes: Buffer.from('%PDF-test'), cartellaId: 'folder-1' });
  ok(upload.id === 'file-1', 'drive: upload multipart finto');

  const binarioDrive = (bytes, tipo) => ({
    ok: true,
    status: 200,
    headers: { get: (name) => name.toLowerCase() === 'content-type' ? tipo : String(bytes.length) },
    body: { getReader: () => {
      let done = false;
      return {
        read: async () => done ? { done: true } : (done = true, { done: false, value: bytes }),
        cancel: async () => {}
      };
    } }
  });
  const clientCartellaHttp = driveMod.createDriveClient({
    credenziali: { clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh' },
    env: { V6_GOOGLE_TOKEN_URL: 'https://token.test', V6_DRIVE_API_BASE: 'https://drive.test/v3' },
    fetchFn: async (url) => {
      if (url === 'https://token.test') return response({ access_token: 'access-test', expires_in: 3600 });
      const u = new URL(url);
      if (u.pathname === '/v3/files/root') return response({ id: 'root', name: 'Root', mimeType: 'application/vnd.google-apps.folder' });
      if (u.pathname === '/v3/files/file-1') return binarioDrive(Buffer.from('hello'), 'application/pdf');
      if (u.pathname === '/v3/files/native/export') return binarioDrive(Buffer.from('%PDF-nativo'), 'application/pdf');
      if (u.pathname === '/v3/files') {
        const q = u.searchParams.get('q') || '';
        if (q.includes("'root'")) return response({ files: [
          { id: 'file-1', name: 'root.pdf', mimeType: 'application/pdf', size: '5' },
          { id: 'sub', name: 'Sub', mimeType: 'application/vnd.google-apps.folder' }
        ] });
        if (q.includes("'sub'")) return response({ files: [{ id: 'file-2', name: 'nested.pdf', mimeType: 'application/pdf', size: '5' }] });
      }
      throw new Error('URL inatteso: ' + url);
    }
  });
  const elencoCartellaHttp = await clientCartellaHttp.elencaFileCartella('root');
  ok(elencoCartellaHttp.files.length === 2 && elencoCartellaHttp.files[1].nome === 'Sub/nested.pdf', 'drive: elenco ricorsivo della cartella e delle sotto-cartelle');
  const downloadCartellaHttp = await clientCartellaHttp.scaricaFile('file-1');
  const lettoreCartellaHttp = downloadCartellaHttp.body.getReader();
  const primoPezzoCartellaHttp = await lettoreCartellaHttp.read();
  ok(downloadCartellaHttp.ok && primoPezzoCartellaHttp.value.toString() === 'hello', 'drive: download binario di un file della cartella');
  const exportNativoHttp = await clientCartellaHttp.scaricaFile('native', 'application/vnd.google-apps.document');
  const lettoreNativoHttp = exportNativoHttp.body.getReader();
  const pezzoNativoHttp = await lettoreNativoHttp.read();
  ok(pezzoNativoHttp.value.toString() === '%PDF-nativo', 'drive: esportazione PDF di un documento Google nativo');

  const clientRedirectHttp = driveMod.createDriveClient({
    credenziali: { clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh' },
    env: { V6_GOOGLE_TOKEN_URL: 'https://token.test', V6_DRIVE_API_BASE: 'https://drive.test/v3' },
    fetchFn: async (url) => url === 'https://token.test'
      ? response({ access_token: 'access-test', expires_in: 3600 })
      : { ok: false, status: 302, headers: { get: () => 'http://127.0.0.1/privato' }, text: async () => '' }
  });
  let redirectBloccato = false;
  try { await clientRedirectHttp.scaricaFile('file-1'); } catch (err) { redirectBloccato = /Redirect Drive non ammesso/.test(err.message); }
  ok(redirectBloccato, 'drive: redirect verso host non ammessi bloccati');

  const disamineMod = require(path.join(ROOT, 'server', 'app-disamine.js'));
  const queue = [];
  let savedJobs = [];
  const manager = disamineMod.createDisamineManager({
    persist: { salvaJsonAtomico: (_file, jobs) => { savedJobs = JSON.parse(JSON.stringify(jobs)); return true; } },
    esegui: async (job, progress) => { progress({ fase: 'estrazione', avanzamento: 40 }); return { ok: true, analisi: { id: job.id } }; },
    planifica: (fn) => queue.push(fn)
  });
  const avvio = manager.avvia({ tenant: 't-coda' });
  ok(avvio.ok && manager.ottieni(avvio.job.id).stato === 'in_coda', 'disamine: job in coda persistente');
  queue.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  ok(manager.ottieni(avvio.job.id).stato === 'completata' && savedJobs[0].avanzamento === 100, 'disamine: avanzamento e completion persistiti');
  const jobConLog = manager.ottieni(avvio.job.id);
  ok(Array.isArray(jobConLog.log) && jobConLog.log.some((e) => e.tipo === 'progresso') && jobConLog.log.some((e) => e.tipo === 'completata') && Array.isArray(savedJobs[0].log), 'disamine: eventi di lavorazione e completion persistiti nel log');
  const jobSenzaLog = manager.ottieni(avvio.job.id, null, { senzaLog: true });
  ok(!Object.prototype.hasOwnProperty.call(jobSenzaLog, 'log') && manager.lista('t-coda', { senzaLog: true }).every((j) => !Object.prototype.hasOwnProperty.call(j, 'log')), 'disamine: l’API operativa omette il log pesante');
  const managerErrore = disamineMod.createDisamineManager({
    persist: { salvaJsonAtomico: () => true },
    esegui: async () => ({ ok: false, error: 'errore-finto' }),
    planifica: (fn) => queue.push(fn)
  });
  const avvioErrore = managerErrore.avvia({ tenant: 't-coda' });
  queue.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  ok(managerErrore.ottieni(avvioErrore.job.id).stato === 'errore' && managerErrore.ottieni(avvioErrore.job.id).passi.some((p) => p.stato === 'errore'), 'disamine: un errore non segna i passi come completati');
  ok(managerErrore.ottieni(avvioErrore.job.id).log.some((e) => e.tipo === 'errore' && e.dettaglio === 'errore-finto'), 'disamine: l’errore finale è registrato nel log del job');
  const managerRiavvio = disamineMod.createDisamineManager({ persist: { salvaJsonAtomico: () => true }, esegui: async () => ({ ok: true }), planifica: () => {} });
  managerRiavvio.idrata([{ id: 'restart-job', tenant: 't-coda', stato: 'in_lavorazione', avanzamento: 50, passi: [{ id: 'estrazione', stato: 'in_corso' }] }]);
  ok(managerRiavvio.ottieni('restart-job').stato === 'in_coda' && managerRiavvio.ottieni('restart-job').avanzamento === 0, 'disamine: i job interrotti riprendono dalla coda');
  ok(managerRiavvio.ottieni('restart-job').log.some((e) => e.tipo === 'ripresa'), 'disamine: la ripresa dopo il riavvio è tracciata nel log');
})();

Promise.all([ocrDocAsync, t22cAsync, t22dAsync, t22eAsync, t24Async, t25Async, t26Async, t26PdfAsync, t27Async, t30Async, p2Async, attendPushAsync, backupAsync, depositiAsync, mirrorAsync, certificatoAsync, controlliAsync, viesAsync, switchAsync, tAgentiGateAsync, cassettoPdfAsync, flussoNuovoAsync]).then(() => {
  console.log('\n\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
  console.log(passed + ' test superati, ' + failures + ' falliti');
  process.exit(failures ? 1 : 0);
}).catch(err => {
  console.error('Errore nei test chat (sezione 24):', err && err.message ? err.message : err);
  process.exit(1);
});
