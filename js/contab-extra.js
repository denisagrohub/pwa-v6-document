/* PWA V6 — Import FatturaPA/CSV, ZIP commercialista, relazione spese, scadenze, consulente fiscale */

import { sanitizePdfText, wrapPdfText } from './analisi.js';
import { bpNum, fmtEur, fmtNum } from './bp.js';
import { contabMonthLabel, contabSettings, contabSuggestCategory, movAdd, movAll, renderMovements } from './contab.js';
import { hideLoader, loadPdfLib, loadScript, sha256Hex, showLoader, state, status } from './core.js';

/* ---------- import XML/CSV, ZIP commercialista, relazione spese, scadenze, consulente fiscale ---------- */

const JSZIP_URL = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';

async function loadJsZip() {
  if (window.JSZip) return;
  await loadScript(JSZIP_URL, 'Impossibile scaricare la libreria ZIP');
}

const CONTAB_FISCAL = {
  'Forniture ufficio': { pct: 100, cap: 5000, tip: 'Forniture e cancelleria interamente deducibili (rif. piattaforma V6: max 5.000 \u20ac/anno per spese di ufficio). Lo scontrino non vale come documento IVA: chiedi sempre la fattura.' },
  'Formazione': { pct: 100, cap: 10000, tip: 'Formazione del personale interamente deducibile (limite operativo 10.000 \u20ac/anno per corsi esterni): piattaforme e-learning, lingue, informatica.' },
  'Ristorazione': { pct: 75, cap: 4000, tip: 'Pasti di lavoro e rappresentanza deducibili al 75% entro 4.000 \u20ac/anno: lo scontrino non \u00e8 documento IVA, chiedi la fattura intestata.' },
  'Carburante': { pct: 20, cap: 20000, tip: 'Carburante di veicoli non commerciali deducibile solo al 20% (rif. V6: max 20.000 \u20ac/anno). Con veicolo N1 commerciale ad uso esclusivo aziendale la deducibilit\u00e0 sale al 100%.' },
  'Consulenze': { pct: 100, cap: null, tip: 'Consulenze interamente deducibili: verifica la ritenuta d\u2019acconto 20% se il fornitore \u00e8 un professionista.' },
  'Utenze': { pct: 100, cap: null, tip: 'Utenze deducibili se intestate all\u2019azienda (forfettario: 100% affitto, 35% utenze). Verifica la tua regime fiscale col commercialista.' },
  'Affitto': { pct: 100, cap: null, tip: 'Affitto dell\u2019immobile aziendale deducibile (forfettario 100%): il contratto deve essere registrato.' },
  'Marketing': { pct: 100, cap: null, tip: 'Pubblicit\u00e0 e marketing interamente deducibili (rif. V6 branding: max 3.000 \u20ac/anno per spese di brand identity): conserva contratti e prove del servizio.' },
  'Manutenzione': { pct: 100, cap: null, tip: 'Manutenzione ordinaria interamente deducibile; la straordinaria (migliorie) va capitalizzata, non dedotta.' },
  'Materia prima': { pct: 100, cap: null, tip: 'Materia prima e beni destinati alla rivendita interamente deducibili: imputa al periodo di competenza.' },
  'Personale': { pct: 100, cap: null, tip: 'Costo del personale interamente deducibile: esistono contributi agevolati (assunzioni under 36, donne, aree cratere) verificabili su INPS.' },
  'Tasse e contributi': { pct: 0, cap: null, tip: 'Imposte (IRES, IVA, imposte locali) NON deducibili; i contributi INPS a carico azienda s\u00ec: separali in categorie diverse.' },
  'Rate finanziamenti': { pct: 50, cap: null, tip: 'Della rata solo gli interessi sono deducibili, il capitale no: registra capitale e interessi come movimenti separati.' },
  'Altri costi': { pct: null, cap: null, tip: 'Categoria generica: verifica la natura del costo per stabilire la deducibilit\u00e0.' }
};

function contabFiscalClass(mv) {
  const rule = CONTAB_FISCAL[mv.category];
  if (!rule || rule.pct === null) return { key: 'unknown', pct: null, label: '\u2753 da verificare' };
  if (rule.pct === 0) return { key: 'no', pct: 0, label: '\ud83d\udd34 non deducibile' };
  if (rule.pct >= 100) return { key: 'full', pct: 100, label: '\ud83d\udfe2 deducibile 100%' };
  return { key: 'partial', pct: rule.pct, label: '\ud83d\udfe1 deducibile ' + rule.pct + '%' };
}

async function renderContabFiscal() {
  const moves = await movAll();
  const outs = moves.filter((mv) => mv.kind === 'out');
  const noAtt = outs.filter((mv) => !mv.attach).length;
  const totals = { full: 0, partial: 0, no: 0 };
  for (const mv of outs) {
    const cls = contabFiscalClass(mv);
    if (cls.key === 'full') totals.full += mv.amount;
    else if (cls.key === 'partial') totals.partial += mv.amount;
    else if (cls.key === 'no') totals.no += mv.amount;
  }
  const parts = [];
  if (outs.length) {
    parts.push('\ud83d\udfe2 ' + fmtEur(totals.full) + ' interamente deducibili');
    parts.push('\ud83d\udfe1 ' + fmtEur(totals.partial) + ' parzialmente deducibili');
    parts.push('\ud83d\udd34 ' + fmtEur(totals.no) + ' non deducibili');
  }
  if (noAtt) parts.push('\ud83d\udcc4 ' + noAtt + ' spese senza giustificativo');
  $('contab-fiscal-summary').textContent = outs.length
    ? parts.join(' \u00b7 ')
    : 'Registra le spese: il consulente fiscale classificher\u00e0 la deducibilit\u00e0 di ogni movimento secondo la legislazione italiana.';
  const cats = {};
  for (const mv of outs) cats[mv.category] = (cats[mv.category] || 0) + mv.amount;
  const tips = [];
  if (noAtt) tips.push('\ud83d\udccd Regola d\u2019oro: senza documento fiscale valido (fattura, non scontrino) la spesa rischia di non essere deducibile. Allega il giustificativo al movimento.');
  for (const [cat, tot] of Object.entries(cats).sort((a, b) => b[1] - a[1])) {
    const rule = CONTAB_FISCAL[cat];
    tips.push((rule ? rule.tip : cat + ': categoria libera, verifica la deducibilit\u00e0 col commercialista.') + ' [' + cat + ' \u00b7 ' + fmtEur(tot) + ']');
  }
  if (tips.length < 3) {
    tips.push('\ud83d\udcbb Investimenti in tecnologia e digitalizzazione (hardware, software, SaaS) sono interamente deducibili (rif. V6: max 15.000 \u20ac/anno): non accumularli in \u201cAltri costi\u201d.');
    tips.push('\u2714 Viaggi e trasferte di lavoro sono deducibili al 100% (rif. V6: max 8.000 \u20ac/anno): registrali con la causale corretta.');
  }
  const ul = $('contab-fiscal-tips');
  ul.innerHTML = '';
  for (const t of tips.slice(0, 8)) {
    const li = document.createElement('li');
    li.textContent = t;
    ul.appendChild(li);
  }
}

function parseFatturaPA(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('XML non valido');
  const pick = (tag) => {
    const els = doc.getElementsByTagName(tag);
    return els.length ? (els[0].textContent || '').trim() : '';
  };
  const supplier = pick('Denominazione') || (pick('Nome') + ' ' + pick('Cognome')).trim();
  const number = pick('Numero');
  const total = bpNum(pick('ImportoTotaleDocumento'));
  let vatPct = 22;
  const riep = doc.getElementsByTagName('DatiRiepilogo');
  if (riep.length) {
    const ali = parseFloat((riep[0].getElementsByTagName('Aliquota')[0] || { textContent: '' }).textContent);
    if (!isNaN(ali)) vatPct = ali;
  }
  const descBits = [pick('Causale'), pick('Descrizione')].filter(Boolean);
  const description = descBits.join(' ') || 'Fattura ' + number;
  let date = pick('Data') || null;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) date = null;
  const lines = [];
  for (const dl of Array.from(doc.getElementsByTagName('DettaglioLinee'))) {
    const g = (tag) => {
      const e = dl.getElementsByTagName(tag);
      return e.length ? (e[0].textContent || '').trim() : '';
    };
    const qty = parseFloat(g('Quantita').replace(',', '.'));
    const unitPrice = parseFloat(g('PrezzoUnitario').replace(',', '.'));
    lines.push({ desc: g('Descrizione'), qty: isNaN(qty) ? 1 : qty, unitPrice: isNaN(unitPrice) ? 0 : unitPrice, vat: parseFloat(g('AliquotaIVA').replace(',', '.')) || vatPct });
  }
  if (!supplier && !total) throw new Error('FatturaPA non riconosciuta');
  if (!total) throw new Error('ImportoTotaleDocumento mancante');
  return { supplier, number, date, total, vatPct, description, lines };
}

function parseBankCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  let delim = ';';
  let best = 0;
  for (const d of [';', ',', '\t']) {
    const c = lines[0].split(d).length;
    if (c > best) { best = c; delim = d; }
  }
  const splitLine = (l) => l.split(delim).map((c) => c.trim().replace(/^"|"$/g, ''));
  const rows = lines.map(splitLine);
  const dateRe = /^\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}$|^\d{4}-\d{2}-\d{2}$/;
  const numRe = /^-?\s*(?:\u20ac|eur)?\s*[\d.,]+\s*(?:\u20ac)?$/i;
  const toIso = (s) => {
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return s;
    m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);
    if (m) {
      const y = m[3].length === 2 ? '20' + m[3] : m[3];
      return y + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
    }
    return null;
  };
  let cols = null;
  const out = [];
  for (const r of rows) {
    if (!cols) {
      const di = r.findIndex((c) => dateRe.test(c));
      if (di === -1) continue;
      const ai = r.findIndex((c, i) => i !== di && numRe.test(c));
      if (ai === -1) continue;
      let si = -1;
      let bestLen = -1;
      r.forEach((c, i) => { if (i !== di && i !== ai && c.length > bestLen) { bestLen = c.length; si = i; } });
      cols = { di, ai, si };
    }
    const date = toIso(r[cols.di]);
    const amount = bpNum((r[cols.ai] || '').replace(/[\s\u20ac]|eur/gi, ''));
    if (!date || amount === null || !isFinite(amount)) continue;
    out.push({ date, amount, desc: (cols.si >= 0 ? (r[cols.si] || '') : '').slice(0, 120) });
  }
  return out;
}

let contabImportRows = [];

function renderContabImportList() {
  const box = $('contab-import-list');
  const send = $('btn-contab-import-send');
  box.innerHTML = '';
  if (!contabImportRows.length) {
    send.classList.add('hidden');
    return;
  }
  for (const r of contabImportRows) {
    r.selected = !r.existing;
    const row = document.createElement('div');
    row.className = 'mov-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !r.existing;
    cb.disabled = r.existing;
    cb.addEventListener('change', () => { r.selected = cb.checked; });
    const main = document.createElement('div');
    main.className = 'mov-main';
    const t = document.createElement('span');
    t.className = 'mov-title';
    t.textContent = r.desc || 'Riga estratto conto';
    const s = document.createElement('span');
    s.className = 'mov-sub';
    s.textContent = r.date + ' \u00b7 ' + (r.existing ? '\u2705 gi\u00e0 registrata (riconciliata)' : 'nuova');
    main.appendChild(t);
    main.appendChild(s);
    const amt = document.createElement('span');
    amt.className = 'mov-amount ' + (r.amount < 0 ? 'mov-out' : 'mov-in');
    amt.textContent = (r.amount < 0 ? '\u2212 ' : '+ ') + fmtEur(Math.abs(r.amount));
    row.appendChild(cb);
    row.appendChild(main);
    row.appendChild(amt);
    box.appendChild(row);
  }
  send.classList.remove('hidden');
}

async function handleContabImport(file) {
  const st = $('contab-status-mov');
  if (!file) return;
  const name = file.name || '';
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = new TextDecoder('utf-8').decode(bytes);
  if (/\.p7m$/i.test(name)) {
    status(st, '\u274c Le fatture firmate .p7m non sono supportate: sbusta prima il file (vanno bene i .xml).', 'err');
    return;
  }
  if (/\.xml$/i.test(name)) {
    try {
      const inv = parseFatturaPA(text);
      const cat = contabSuggestCategory(inv.description + ' ' + inv.supplier) || 'Altri costi';
      await movAdd({
        date: inv.date || new Date().toISOString().slice(0, 10),
        kind: 'out',
        category: cat,
        amount: inv.total,
        vatPct: inv.vatPct,
        desc: (inv.supplier ? inv.supplier + ' ' : '') + (inv.number ? 'n. ' + inv.number : ''),
        attach: { name, mime: 'application/xml', bytes }
      });
      await renderMovements();
      status(st, '\u2705 Fattura elettronica registrata: ' + inv.supplier + (inv.number ? ' n. ' + inv.number : '') + ' \u00b7 ' + fmtEur(inv.total) + ' \u00b7 XML allegato.', 'ok');
    } catch (err) {
      status(st, '\u274c XML non leggibile (' + err.message + ').', 'err');
    }
    return;
  }
  if (/\.csv$/i.test(name)) {
    const rows = parseBankCsv(text);
    if (!rows.length) {
      status(st, '\u274c Nessuna riga riconosciuta nell\u2019estratto conto (attese colonne data, importo, descrizione).', 'err');
      return;
    }
    const moves = await movAll();
    contabImportRows = rows.map((r) => {
      const existing = moves.some((mv) => Math.abs(mv.amount - Math.abs(r.amount)) <= 0.01 && Math.abs(Date.parse(mv.date + 'T00:00:00') - Date.parse(r.date + 'T00:00:00')) <= 3 * 86400000);
      return { date: r.date, amount: r.amount, desc: r.desc, existing };
    });
    renderContabImportList();
    status(st, '\u2705 ' + rows.length + ' righe lette: ' + contabImportRows.filter((r) => r.existing).length + ' gi\u00e0 presenti, ' + contabImportRows.filter((r) => !r.existing).length + ' da registrare.', 'info');
    return;
  }
  status(st, '\u274c Formato non supportato: usa XML (FatturaPA) o CSV (estratto conto).', 'err');
}

async function contabRegisterImportRows() {
  const st = $('contab-status-mov');
  const sel = contabImportRows.filter((r) => r.selected && !r.existing);
  if (!sel.length) {
    status(st, 'Nessuna riga nuova selezionata.', 'err');
    return;
  }
  let n = 0;
  for (const r of sel) {
    const cat = contabSuggestCategory(r.desc) || (r.amount < 0 ? 'Altri costi' : 'Altri incassi');
    await movAdd({
      date: r.date,
      kind: r.amount < 0 ? 'out' : 'in',
      category: cat,
      amount: Math.abs(r.amount),
      vatPct: 0,
      desc: r.desc
    });
    n++;
  }
  contabImportRows = [];
  renderContabImportList();
  await renderMovements();
  status(st, '\u2705 ' + n + ' movimenti registrati dall\u2019estratto conto.', 'ok');
}

async function exportAccountantZip() {
  const st = $('contab-status-mov');
  showLoader('Preparo lo ZIP per il commercialista\u2026');
  try {
    await loadJsZip();
    const moves = (await movAll()).sort((a, b) => a.date.localeCompare(b.date));
    if (!moves.length) {
      hideLoader();
      status(st, 'Nessun movimento da esportare.', 'err');
      return;
    }
    const company = contabSettings().company || 'azienda';
    const safe = company.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    const root = 'Contabilita-' + safe;
    const zip = new window.JSZip();
    let csv = 'data;tipo;categoria;importo;iva;descrizione;giustificativo\n';
    for (const mv of moves) {
      const month = root + '/' + mv.date.slice(0, 7) + '/';
      if (mv.attach) zip.file(month + (mv.attach.name || 'documento'), mv.attach.bytes);
      csv += [mv.date, mv.kind === 'in' ? 'entrata' : 'uscita', mv.category, mv.amount.toFixed(2), (mv.vatPct || 0).toFixed(2), (mv.desc || '').replace(/;/g, ','), mv.attach ? (mv.attach.name || 'documento') : ''].join(';') + '\n';
    }
    zip.file(root + '/_prospetto.csv', csv);
    const blob = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    hideLoader();
    const url = URL.createObjectURL(new Blob([blob], { type: 'application/zip' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = root + '-' + new Date().toISOString().slice(0, 10) + '.zip';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    status(st, '\u2705 ZIP creato: una cartella per mese con allegati e prospetto riepilogativo.', 'ok');
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function generateExpenseReport() {
  await loadPdfLib();
  const lib = window.PDFLib;
  const s = contabSettings();
  const moves = (await movAll()).filter((mv) => mv.kind === 'out').sort((a, b) => a.date.localeCompare(b.date));
  if (!moves.length) throw new Error('Nessuna spesa registrata');
  const W = 595.28, H = 841.89, M = 48;
  const doc = await lib.PDFDocument.create();
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  const bold = await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const indigoDark = lib.rgb(0.192, 0.18, 0.506);
  const gold = lib.rgb(0.831, 0.686, 0.216);
  const dark = lib.rgb(0.12, 0.12, 0.2);
  const grey = lib.rgb(0.35, 0.37, 0.45);
  let page = doc.addPage([W, H]);
  let y = H;
  const newPage = () => { page = doc.addPage([W, H]); y = H - M; };
  const need = (h) => { if (y - h < M + 40) newPage(); };
  const line = (text, x, yy, size, f, color) => page.drawText(text, { x, y: yy, size, font: f, color });
  page.drawRectangle({ x: 0, y: H - 130, width: W, height: 130, color: indigoDark });
  page.drawRectangle({ x: 0, y: H - 134, width: W, height: 4, color: gold });
  line('RELAZIONE GIUSTIFICATIVA SPESE', M, H - 62, 18, bold, lib.rgb(1, 1, 1));
  line('Deducibilit\u00e0 dei costi per il commercialista', M, H - 84, 12, font, lib.rgb(0.85, 0.86, 0.97));
  const dateStr = new Date().toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
  line(sanitizePdfText(s.company || 'Registro spese'), M, H - 112, 14, bold, lib.rgb(0.831, 0.757, 0.42));
  line(dateStr, W - M - font.widthOfTextAtSize(dateStr, 10), H - 112, 10, font, lib.rgb(0.7, 0.72, 0.85));
  y = H - 170;
  need(40);
  const period = 'Periodo: dal ' + moves[0].date + ' al ' + moves[moves.length - 1].date + ' \u00b7 ' + moves.length + ' spese registrate.';
  for (const ln of wrapPdfText(sanitizePdfText(period), font, 9, W - M * 2)) { line(ln, M, y, 9, font, grey); y -= 12; }
  y -= 8;
  need(110);
  line('Dettaglio spese', M, y, 13, bold, indigoDark);
  y -= 14;
  const cols = [
    { h: 'Data', w: 56 }, { h: 'Categoria', w: 96 }, { h: 'Descrizione', w: 128 }, { h: 'Importo', w: 60 }, { h: 'IVA', w: 38 }, { h: 'Giust.', w: 42 }, { h: 'Deduc.', w: 52 }
  ];
  const sum = cols.reduce((s2, c2) => s2 + c2.w, 0);
  cols.forEach((c2) => { c2.w = c2.w * (W - M * 2) / sum; });
  const cell = (c2, text, yy, f, color, alignRight) => {
    const tw = f.widthOfTextAtSize(text, 7);
    line(text, alignRight ? c2.x + c2.w - 5 - tw : c2.x + 5, yy, 7, f, color);
  };
  const drawTableHead = () => {
    page.drawRectangle({ x: M, y: y - 15, width: W - M * 2, height: 15, color: indigoDark });
    let cx = M;
    for (const c2 of cols) { c2.x = cx; cell(c2, c2.h, y - 10, bold, lib.rgb(1, 1, 1), c2.h === 'Importo'); cx += c2.w; }
    y -= 15;
  };
  drawTableHead();
  for (let i = 0; i < moves.length; i++) {
    const mv = moves[i];
    if (y < M + 60) { newPage(); drawTableHead(); }
    if (i % 2 === 0) page.drawRectangle({ x: M, y: y - 13, width: W - M * 2, height: 13, color: lib.rgb(0.95, 0.95, 0.98) });
    const cls = contabFiscalClass(mv);
    const deducText = cls.key === 'full' ? '100%' : cls.key === 'partial' ? cls.pct + '%' : cls.key === 'no' ? 'no' : 'n.d.';
    const vals = [mv.date, mv.category.slice(0, 26), (mv.desc || '\u2014').slice(0, 34), fmtEur(mv.amount), fmtNum(mv.vatPct || 0, 0) + '%', mv.attach ? 's\u00ec' : 'no', deducText];
    cols.forEach((c2, j) => cell(c2, vals[j], y - 9, j === 1 ? bold : font, dark, j === 3 || j === 6));
    y -= 13;
  }
  y -= 14;
  need(120);
  line('Riepilogo per deducibilit\u00e0', M, y, 13, bold, indigoDark);
  y -= 16;
  const totals = { full: 0, partial: 0, no: 0, unknown: 0 };
  let totAll = 0;
  for (const mv of moves) {
    totAll += mv.amount;
    const cls = contabFiscalClass(mv);
    if (cls.key === 'full') totals.full += mv.amount;
    else if (cls.key === 'partial') totals.partial += mv.amount;
    else if (cls.key === 'no') totals.no += mv.amount;
    else totals.unknown += mv.amount;
  }
  const sumRows = [
    ['Totale spese registrate', fmtEur(totAll)],
    ['Interamente deducibili', fmtEur(totals.full)],
    ['Parzialmente deducibili', fmtEur(totals.partial)],
    ['Non deducibili', fmtEur(totals.no)]
  ];
  if (totals.unknown) sumRows.push(['Da verificare', fmtEur(totals.unknown)]);
  for (const [k, val] of sumRows) {
    need(16);
    line(k, M, y, 9, font, grey);
    const tw = bold.widthOfTextAtSize(val, 9);
    line(val, W - M - tw, y, 9, bold, dark);
    y -= 16;
  }
  y -= 6;
  need(80);
  line('Consulente fiscale \u2014 suggerimenti', M, y, 13, bold, indigoDark);
  y -= 18;
  const cats = {};
  for (const mv of moves) cats[mv.category] = (cats[mv.category] || 0) + mv.amount;
  const tips = Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([cat]) => CONTAB_FISCAL[cat] ? CONTAB_FISCAL[cat].tip : cat + ': verifica la deducibilit\u00e0 col commercialista.');
  if (!tips.length) tips.push('Nessuna spesa da commentare.');
  for (const t of tips.slice(0, 6)) {
    for (const ln of wrapPdfText(sanitizePdfText(t), font, 8.5, W - M * 2 - 10)) {
      need(15);
      line('\u2022 ' + ln, M + 4, y, 8.5, font, dark);
      y -= 11;
    }
    y -= 3;
  }
  need(70);
  page.drawRectangle({ x: M, y: y - 46, width: W - M * 2, height: 50, color: lib.rgb(0.97, 0.95, 0.88), borderColor: gold, borderWidth: 0.8 });
  line('Nota di metodo', M + 10, y - 8, 9, bold, lib.rgb(0.6, 0.47, 0.09));
  const disclaimer = wrapPdfText('Classificazione della deducibilit\u00e0 indicativa, basata su regole generali della legislazione italiana (IRES 24%, forfettario) e sulle regole di deduzione della piattaforma V6: non sostituisce il parere del commercialista n\u00e9 la contabilit\u00e0 ufficiale.', font, 8, W - M * 2 - 20);
  let dy = y - 22;
  for (const ln of disclaimer) { line(ln, M + 10, dy, 8, font, lib.rgb(0.35, 0.32, 0.2)); dy -= 11; }
  const bytes = await doc.save();
  const hash = await sha256Hex(bytes);
  const safeName = (s.company || 'spese').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'spese';
  const name = 'Relazione-Spese-' + safeName + '-' + new Date().toISOString().slice(0, 10) + '.pdf';
  return { name, bytes, hash };
}

async function downloadExpenseReport() {
  const st = $('contab-status-mov');
  showLoader('Genero la relazione spese\u2026');
  try {
    const rep = await generateExpenseReport();
    hideLoader();
    const url = URL.createObjectURL(new Blob([rep.bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = rep.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    status(st, '\u2705 Relazione spese generata (' + rep.name + ').', 'ok');
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

const CONTAB_EVENTS_KEY = 'contab-events';

function contabManualEvents() {
  try {
    return JSON.parse(localStorage.getItem(CONTAB_EVENTS_KEY)) || [];
  } catch (_) {
    return [];
  }
}

function addContabEvent() {
  const title = $('contab-ev-title').value.trim();
  const date = $('contab-ev-date').value;
  if (!title || !date) return;
  const list = contabManualEvents();
  list.push({ date, title, note: 'Appuntamento inserito manualmente.' });
  localStorage.setItem(CONTAB_EVENTS_KEY, JSON.stringify(list));
  $('contab-ev-title').value = '';
  $('contab-ev-date').value = '';
  renderContabEvents();
}

function contabDeadlines() {
  const events = [];
  const c = state.contab;
  if (c && c.res) {
    for (const r of c.res.months) {
      if (r.ivaDebito > 0.01) {
        const now = new Date();
        const d = new Date(now.getFullYear(), now.getMonth() + r.m, 16);
        events.push({ date: d.toISOString().slice(0, 10), title: 'Versamento IVA ' + contabMonthLabel(r.m), note: 'IVA a debito ' + fmtEur(r.ivaDebito) });
      }
    }
  }
  const y = new Date().getFullYear();
  events.push({ date: y + '-06-30', title: 'Acconto IRES/IRAP + saldo imposte', note: 'Primo acconto e saldo delle imposte sui redditi.' });
  events.push({ date: y + '-11-30', title: 'Secondo acconto IRES/IRAP', note: 'Secondo acconto delle imposte sui redditi.' });
  for (const ev of contabManualEvents()) events.push(ev);
  const seen = {};
  return events.filter((ev) => {
    const k = ev.date + '|' + ev.title;
    if (seen[k]) return false;
    seen[k] = true;
    return true;
  }).sort((a, b) => a.date.localeCompare(b.date));
}

function contabGcalUrl(ev) {
  const d = ev.date.replace(/-/g, '');
  const parts = ev.date.split('-').map(Number);
  const nd = new Date(parts[0], parts[1] - 1, parts[2] + 1);
  const nds = nd.getFullYear() + String(nd.getMonth() + 1).padStart(2, '0') + String(nd.getDate()).padStart(2, '0');
  const details = ((ev.note || '') + (contabSettings().company ? ' \u2014 ' + contabSettings().company : '')).trim();
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent(ev.title) + '&dates=' + d + '/' + nds + (details ? '&details=' + encodeURIComponent(details) : '');
}

function renderContabEvents() {
  const box = $('contab-events-list');
  box.innerHTML = '';
  const evs = contabDeadlines();
  if (!evs.length) {
    box.innerHTML = '<p class="hint">Nessuna scadenza: calcola il previsionale per generare i versamenti IVA, o aggiungi un appuntamento qui sopra.</p>';
    return;
  }
  for (const ev of evs) {
    const row = document.createElement('div');
    row.className = 'mov-row';
    const main = document.createElement('div');
    main.className = 'mov-main';
    const t = document.createElement('span');
    t.className = 'mov-title';
    t.textContent = ev.title;
    const s = document.createElement('span');
    s.className = 'mov-sub';
    s.textContent = new Date(ev.date + 'T00:00:00').toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' }) + (ev.note ? ' \u00b7 ' + ev.note : '');
    main.appendChild(t);
    main.appendChild(s);
    const link = document.createElement('a');
    link.className = 'mov-gcal';
    link.href = contabGcalUrl(ev);
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = '\ud83d\udcc5 Google';
    row.appendChild(main);
    row.appendChild(link);
    box.appendChild(row);
  }
}

function buildIcs(events) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  let ics = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//PWA V6//Contabilita//IT\r\nCALSCALE:GREGORIAN\r\n';
  for (const ev of events) {
    const d = ev.date.replace(/-/g, '');
    const uid = 'contab-' + d + '-' + ev.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30) + '@pwa-v6';
    ics += 'BEGIN:VEVENT\r\nUID:' + uid + '\r\nDTSTAMP:' + stamp + '\r\nDTSTART;VALUE=DATE:' + d + '\r\nSUMMARY:' + ev.title.replace(/\r?\n/g, ' ') + '\r\n';
    if (ev.note) ics += 'DESCRIPTION:' + ev.note.replace(/\r?\n/g, ' ') + '\r\n';
    ics += 'END:VEVENT\r\n';
  }
  ics += 'END:VCALENDAR\r\n';
  return ics;
}

async function downloadContabIcs() {
  const ics = buildIcs(contabDeadlines());
  const blob = new Blob([ics], { type: 'text/calendar' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'scadenze-contabilita.ics';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export { CONTAB_EVENTS_KEY, CONTAB_FISCAL, JSZIP_URL, addContabEvent, buildIcs, contabDeadlines, contabFiscalClass, contabGcalUrl, contabImportRows, contabManualEvents, contabRegisterImportRows, downloadContabIcs, downloadExpenseReport, exportAccountantZip, generateExpenseReport, handleContabImport, loadJsZip, parseBankCsv, parseFatturaPA, renderContabEvents, renderContabFiscal, renderContabImportList };
