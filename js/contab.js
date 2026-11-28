/* PWA V6 — Contabilità & Previsionale 12 mesi */

import { sanitizePdfText, wrapPdfText } from './analisi.js';
import { bpNum, fmtEur, fmtNum } from './bp.js';
import { renderArchive } from './compilatore.js';
import { contabFiscalClass, renderContabEvents, renderContabFiscal } from './contab-extra.js';
import { TESSERACT_URL, apiBase, bytesToB64, hideLoader, loadPdfLib, loadScript, otsStamp, sendOnce, setLoaderText, sha256Hex, showLoader, state, status, wakeServer } from './core.js';
import { MOVEMENTS, archiveAdd, archivePut, openDb } from './db.js';
import { profileGet } from './profile.js';

/* ---------- contabilità & previsionale 12 mesi ---------- */

const CONTAB_CATEGORIES = {
  in: ['Vendite', 'Servizi', 'Finanziamenti', 'Rimborsi', 'Altri incassi'],
  out: ['Materia prima', 'Personale', 'Utenze', 'Affitto', 'Carburante', 'Ristorazione', 'Forniture ufficio', 'Formazione', 'Manutenzione', 'Consulenze', 'Marketing', 'Tasse e contributi', 'Rate finanziamenti', 'Altri costi']
};
const CONTAB_MONTHS = ['Gen', 'Feb', 'Mar', 'Apr', 'Mag', 'Giu', 'Lug', 'Ago', 'Set', 'Ott', 'Nov', 'Dic'];
const CONTAB_KEY = 'contab-settings';

function contabSettings() {
  try {
    return JSON.parse(localStorage.getItem(CONTAB_KEY)) || {};
  } catch (_) {
    return {};
  }
}

function contabSaveSettings() {
  const s = contabSettings();
  s.company = $('contab-company').value.trim();
  s.tsUrl = $('contab-ts-url') ? $('contab-ts-url').value.trim() : '';
  localStorage.setItem(CONTAB_KEY, JSON.stringify(s));
}

function contabBudgetFromForm() {
  return {
    revMonthly: bpNum($('contab-rev-monthly').value),
    revGrowth: bpNum($('contab-rev-growth').value) || 0,
    fixedCost: bpNum($('contab-fixed').value),
    variablePct: bpNum($('contab-var').value) || 0,
    vatRate: bpNum($('contab-vat-rate').value) || 0,
    scenarioPct: bpNum($('contab-scen').value) || 10,
    collectDelay: parseInt($('contab-collect').value, 10) || 0,
    payDelay: parseInt($('contab-pay').value, 10) || 0
  };
}

async function movAll() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(MOVEMENTS, 'readonly').objectStore(MOVEMENTS).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function movAdd(rec) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(MOVEMENTS, 'readwrite').objectStore(MOVEMENTS).add(rec);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function movDelete(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(MOVEMENTS, 'readwrite').objectStore(MOVEMENTS).delete(id);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}

let pendingAttach = null;

function contabDownscaleImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const max = 1600;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      canvas.toBlob(async (blob) => {
        URL.revokeObjectURL(url);
        if (!blob) { reject(new Error('Immagine non elaborabile')); return; }
        const bytes = new Uint8Array(await blob.arrayBuffer());
        resolve({ name: (file.name || 'scontrino') + '.jpg', mime: 'image/jpeg', bytes });
      }, 'image/jpeg', 0.8);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Immagine non leggibile')); };
    img.src = url;
  });
}

async function loadTesseract() {
  if (window.Tesseract) return;
  await loadScript(TESSERACT_URL, 'Impossibile scaricare il motore OCR');
}

function parseReceipt(text) {
  const t = text.replace(/\s+/g, ' ');
  let amount = null;
  const totPatterns = [
    /(?:^|[^a-z\u00e0-\u00f9])totale[^0-9]{0,14}(\d{1,3}(?:[.\s]\d{3})*,\d{2})/gi,
    /(?:^|[^a-z\u00e0-\u00f9])totale[^0-9]{0,14}(\d+,\d{2})/gi,
    /(?:^|[^a-z\u00e0-\u00f9])totale[^0-9]{0,14}(\d{1,3}(?:,\d{3})*\.\d{2})/gi
  ];
  for (const re of totPatterns) {
    let m, last = null;
    while ((m = re.exec(t))) last = m[1];
    if (last) { amount = bpNum(last); break; }
  }
  if (amount === null || amount <= 0) {
    const amts = [...t.matchAll(/(?:\u20ac|\beur\b)\s*([\d.,]+)/gi)].map((m) => bpNum(m[1])).filter((x) => x && x > 0);
    if (amts.length) amount = Math.max(...amts);
  }
  let date = null;
  const md = t.match(/(\d{2})[\/.\-](\d{2})[\/.\-](\d{2,4})/);
  if (md) {
    const y = md[3].length === 2 ? '20' + md[3] : md[3];
    const dstr = y + '-' + md[2].padStart(2, '0') + '-' + md[1].padStart(2, '0');
    if (!isNaN(Date.parse(dstr))) date = dstr;
  }
  return { amount, date, text: t.slice(0, 600) };
}

const CONTAB_KEYWORDS = [
  [/carbur|benzina|diesel|pompa|agip|eni|q8|tamoil/i, 'Carburante'],
  [/ristor|pranzo|cena|caff|bar\s|pizzeria|hotel/i, 'Ristorazione'],
  [/cartucce|canceller|forniture|ufficio|papeter/i, 'Forniture ufficio'],
  [/manut|riparaz|officina|ricambi/i, 'Manutenzione'],
  [/energia|luce|gas\b|acqua|telef|vodafone|tim\b|wind|iliad/i, 'Utenze'],
  [/affitto|locazione/i, 'Affitto'],
  [/consul|commercialist|notaio|periz/i, 'Consulenze'],
  [/pubblicit|ads\b|adv\b|marketing|google|meta\b|facebook/i, 'Marketing'],
  [/stipend|inps|contribut|fiscale|fisco|agenzia entrate/i, 'Tasse e contributi']
];

function contabSuggestCategory(text) {
  for (const [re, cat] of CONTAB_KEYWORDS) if (re.test(text)) return cat;
  return null;
}

function renderContabAttachPreview() {
  const box = $('contab-attach-preview');
  if (!pendingAttach) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = '';
  const row = document.createElement('div');
  row.className = 'mov-row';
  const info = document.createElement('div');
  info.className = 'mov-main';
  const t = document.createElement('span');
  t.className = 'mov-title';
  t.textContent = (pendingAttach.mime === 'image/jpeg' ? '\ud83d\udcbc ' : '\ud83d\udcc4 ') + pendingAttach.name + (pendingAttach.previewUrl ? '' : '');
  const s = document.createElement('span');
  s.className = 'mov-sub';
  s.textContent = Math.round(pendingAttach.bytes.length / 1024) + ' KB · allegato al prossimo movimento';
  info.appendChild(t);
  info.appendChild(s);
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'mov-del';
  del.textContent = '\u2715';
  del.addEventListener('click', () => {
    if (pendingAttach && pendingAttach.previewUrl) URL.revokeObjectURL(pendingAttach.previewUrl);
    pendingAttach = null;
    renderContabAttachPreview();
  });
  row.appendChild(info);
  row.appendChild(del);
  box.appendChild(row);
}

async function handleContabPhoto(file) {
  const st = $('contab-status-mov');
  if (!file) return;
  showLoader('Elaboro lo scontrino\u2026');
  try {
    const att = await contabDownscaleImage(file);
    pendingAttach = att;
    setLoaderText('Leggo lo scontrino (OCR)\u2026');
    let parsed = { amount: null, date: null, text: '' };
    try {
      await loadTesseract();
      const worker = await window.Tesseract.createWorker('ita');
      const res = await worker.recognize(new Blob([att.bytes], { type: 'image/jpeg' }));
      await worker.terminate();
      parsed = parseReceipt(res.data.text || '');
    } catch (ocrErr) {
      setLoaderText('OCR non disponibile: compila i campi a mano\u2026');
      await new Promise((r) => setTimeout(r, 1200));
    }
    if (!state.contab) state.contab = {};
    state.contab.ocr = parsed;
    if (parsed.date) $('contab-date').value = parsed.date;
    if (parsed.amount) $('contab-amount').value = fmtNum(parsed.amount, 2);
    if (!parsed.amount && !parsed.date) status(st, '\ud83d\udd0d Scontrino allegato, ma non ho letto totali/data: controlla i campi.', 'info');
    else status(st, '\u2705 Scontrino allegato' + (parsed.amount ? ' · totale ' + fmtEur(parsed.amount) : '') + (parsed.date ? ' · data ' + parsed.date : '') + '.', 'ok');
    const cat = contabSuggestCategory(parsed.text);
    if (cat && $('contab-kind').value === 'out' && CONTAB_CATEGORIES.out.includes(cat)) {
      $('contab-cat').value = cat;
    }
    renderContabAttachPreview();
  } catch (err) {
    status(st, '\u274c ' + err.message, 'err');
  }
  hideLoader();
}

async function handleContabFile(file) {
  const st = $('contab-status-mov');
  if (!file) return;
  if (file.size > 15 * 1024 * 1024) { status(st, 'File troppo grande (max 15 MB).', 'err'); return; }
  const bytes = new Uint8Array(await file.arrayBuffer());
  pendingAttach = { name: file.name || 'documento', mime: file.type || 'application/octet-stream', bytes };
  renderContabAttachPreview();
  status(st, '\u2705 ' + (file.name || 'File') + ' pronto: verr\u00e0 allegato al movimento.', 'ok');
}

async function contabDownloadAttachment(mv) {
  if (!mv.attach) return;
  const blob = new Blob([mv.attach.bytes], { type: mv.attach.mime || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = mv.attach.name || 'allegato';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}


async function renderContab() {
  const s = contabSettings();
  if (!$('contab-company').value) {
    const prof = await profileGet();
    $('contab-company').value = s.company || prof.company || '';
  }
  if (s.tsUrl && $('contab-ts-url')) $('contab-ts-url').value = s.tsUrl;
  $('contab-date').value = new Date().toISOString().slice(0, 10);
  fillContabCats();
  await renderMovements();
}

function fillContabCats() {
  const sel = $('contab-cat');
  const kind = $('contab-kind').value;
  sel.innerHTML = '';
  for (const c of CONTAB_CATEGORIES[kind]) {
    const o = document.createElement('option');
    o.value = c;
    o.textContent = c;
    sel.appendChild(o);
  }
}

async function renderMovements() {
  const list = $('contab-list');
  const moves = (await movAll()).sort((a, b) => b.date.localeCompare(a.date));
  list.innerHTML = '';
  let tin = 0, tout = 0;
  for (const mv of moves) {
    if (mv.kind === 'in') tin += mv.amount; else tout += mv.amount;
    const row = document.createElement('div');
    row.className = 'mov-row';
    if (mv.attach) {
      const th = document.createElement('button');
      th.type = 'button';
      th.className = 'mov-attach';
      th.title = mv.attach.name + ' \u2014 tocca per scaricare';
      if (mv.attach.mime === 'image/jpeg') {
        const img = document.createElement('img');
        img.src = 'data:image/jpeg;base64,' + bytesToB64(mv.attach.bytes);
        img.alt = mv.attach.name;
        th.appendChild(img);
      } else {
        th.textContent = '\ud83d\udcc4';
      }
      th.addEventListener('click', () => contabDownloadAttachment(mv));
      row.appendChild(th);
    }
    const main = document.createElement('div');
    main.className = 'mov-main';
    const top = document.createElement('span');
    top.className = 'mov-title';
    top.textContent = (mv.kind === 'in' ? '\u2197 ' : '\u2198 ') + mv.category + (mv.desc ? ' \u2014 ' + mv.desc : '');
    const sub = document.createElement('span');
    sub.className = 'mov-sub';
    sub.textContent = new Date(mv.date + 'T00:00:00').toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' \u00b7 IVA ' + fmtNum(mv.vatPct || 0, 0) + '%';
    main.appendChild(top);
    main.appendChild(sub);
    if (mv.kind === 'out') {
      const cls = contabFiscalClass(mv);
      const badge = document.createElement('span');
      badge.className = 'fiscal-badge fiscal-' + cls.key;
      badge.textContent = cls.label;
      main.appendChild(badge);
    }
    const amt = document.createElement('span');
    amt.className = 'mov-amount ' + (mv.kind === 'in' ? 'mov-in' : 'mov-out');
    amt.textContent = (mv.kind === 'in' ? '+' : '\u2212') + ' ' + fmtEur(mv.amount);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'mov-del';
    del.textContent = '\u2715';
    del.setAttribute('aria-label', 'Elimina movimento');
    del.addEventListener('click', async () => {
      await movDelete(mv.id);
      renderMovements();
    });
    row.appendChild(main);
    row.appendChild(amt);
    row.appendChild(del);
    list.appendChild(row);
  }
  if (!moves.length) list.innerHTML = '<p class="hint">Nessun movimento: registra il primo qui sopra (funziona anche offline).</p>';
  $('contab-totals').textContent = moves.length + ' movimenti \u00b7 Entrate ' + fmtEur(tin) + ' \u00b7 Uscite ' + fmtEur(tout) + ' \u00b7 Saldo ' + fmtEur(tin - tout);
  const s = contabSettings();
  s.totIn = tin; s.totOut = tout;
  localStorage.setItem(CONTAB_KEY, JSON.stringify(s));
  renderContabFiscal();
  renderContabEvents();
}

async function addContabMovement() {
  const st = $('contab-status-mov');
  const amount = bpNum($('contab-amount').value);
  const date = $('contab-date').value;
  if (!date) { status(st, 'Indica la data del movimento.', 'err'); return; }
  if (!amount || amount <= 0) { status(st, 'Indica un importo valido.', 'err'); return; }
  const rec = {
    date,
    kind: $('contab-kind').value,
    category: $('contab-cat').value,
    amount,
    vatPct: bpNum($('contab-vat').value) || 0,
    desc: $('contab-desc').value.trim()
  };
  if (pendingAttach) rec.attach = pendingAttach;
  await movAdd(rec);
  $('contab-amount').value = '';
  $('contab-desc').value = '';
  if (pendingAttach) {
    pendingAttach = null;
    renderContabAttachPreview();
  }
  status(st, '\u2705 Movimento registrato' + (rec.attach ? ' con allegato \ud83d\udcce' : '') + '.', 'ok');
  renderMovements();
}

function contabMonthRev(b, k) {
  if (k <= 0) return b.revMonthly;
  return b.revMonthly * Math.pow(1 + b.revGrowth / 100, k - 1);
}

function contabMonthCost(b, k) {
  return b.fixedCost + b.variablePct / 100 * contabMonthRev(b, k);
}

function contabCompute(b) {
  const months = [];
  let cash = 0;
  let minCash = null;
  let ricavi12 = 0, costi12 = 0, iva12 = 0;
  for (let m = 1; m <= 12; m++) {
    const rev = contabMonthRev(b, m);
    const costi = contabMonthCost(b, m);
    const incassi = contabMonthRev(b, m - b.collectDelay);
    const pagamenti = contabMonthCost(b, m - b.payDelay);
    const ivaDebito = Math.max(0, (rev - costi) * b.vatRate / 100);
    const ivaVersata = m - b.payDelay >= 1 ? Math.max(0, (contabMonthRev(b, m - 1) - contabMonthCost(b, m - 1)) * b.vatRate / 100) : 0;
    cash += incassi - pagamenti - ivaVersata;
    ricavi12 += rev;
    costi12 += costi;
    iva12 += ivaDebito;
    if (minCash === null || cash < minCash.value) minCash = { value: cash, month: m };
    months.push({ m, rev, incassi, costi, pagamenti, ivaDebito, ivaVersata, saldo: cash });
  }
  return { months, minCash, ricavi12, costi12, ebitda: ricavi12 - costi12, iva12, cashEnd: cash };
}

function contabVerdict(res, b) {
  const fuel = b.fixedCost || 1;
  if (res.minCash.value >= fuel * 0.5) return { label: '\u2705 Cassa solida', text: 'Il saldo di cassa resta positivo con riserva pari a oltre due settimane di costi fissi: il piano \u00e8 sostenibile.' };
  if (res.minCash.value >= 0) return { label: '\ud83d\udfe1 Cassa in tensione gestibile', text: 'La cassa resta positiva ma la riserva \u00e8 sottile nel mese pi\u00f9 critico: monitora gli incassi e prepara una linea di credito prudente.' };
  return { label: '\ud83d\udd34 Cassa negativa', text: 'In ' + res.minCash.month + ' mesi il saldo scende sotto zero: serve copertura (linea di credito, capitale o anticipo incassi) prima di partire.' };
}

function contabAdvice(b, res) {
  const out = [];
  if (res.minCash.value < 0) out.push('\ud83d\udd34 Copertura necessaria: circa ' + fmtEur(-res.minCash.value) + ' nel mese ' + res.minCash.month + '. Valuta una linea di credito o un anticipo degli incassi.');
  else if (res.minCash.value < b.fixedCost * 0.5) out.push('\ud83d\udfe1 Riserva di cassa sottile (minimo ' + fmtEur(res.minCash.value) + ' al mese ' + res.minCash.month + '): conviene accordare in anticipo una linea di credito non utilizzata.');
  if (res.ebitda < 0) out.push('\ud83d\udd34 EBITDA annuo negativo (' + fmtEur(res.ebitda) + '): i costi superano i ricavi. Intervenire su margini, prezzi o costi fissi.');
  else if (res.ebitda < b.fixedCost * 2) out.push('\ud83d\udfe1 EBITDA annuo (' + fmtEur(res.ebitda) + ') contenuto rispetto ai costi fissi: cura il margine sui ricavi variabili.');
  if (b.collectDelay > 0) out.push('\ud83d\udfe1 Incassi posticipati di ' + b.collectDelay + ' mese/i: le fatture emesse a inizio anno tengono in vita la cassa con il saldo iniziale; valuta sconti per pagamento anticipato o factoring.');
  if (res.iva12 > res.ebitda * 0.5 && res.ebitda > 0) out.push('\ud83d\udfe1 IVA a debito rilevante (' + fmtEur(res.iva12) + ' in 12 mesi): verifica gli acconti e la rateizzazione per non scoprire la cassa nei mesi di versamento.');
  if (!out.length) out.push('\u2705 Scenario base solido: cassa positiva tutto l\u2019anno, EBITDA sano e IVA gestibile. Aggiorna il piano ogni mese con i consuntivi.');
  return out;
}

function contabMonthLabel(mIndex) {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() + mIndex - 1, 1);
  return CONTAB_MONTHS[d.getMonth()] + ' ' + d.getFullYear();
}

function renderContabForecast() {
  const b = contabBudgetFromForm();
  if (!b.revMonthly || b.revMonthly <= 0) { status($('contab-status-calc'), 'Indica i ricavi base mensili.', 'err'); return; }
  if (b.fixedCost === null || b.fixedCost < 0) { status($('contab-status-calc'), 'Indica i costi fissi mensili (anche 0).', 'err'); return; }
  $('contab-status-calc').classList.add('hidden');
  const sset = contabSettings();
  sset.budget = b;
  localStorage.setItem(CONTAB_KEY, JSON.stringify(sset));
  const res = contabCompute(b);
  state.contab = { budget: b, res };
  const v = contabVerdict(res, b);
  $('card-contab-result').classList.remove('hidden');
  $('card-contab-report').classList.remove('hidden');
  $('card-contab-series').classList.remove('hidden');
  $('contab-verdict').textContent = v.label;
  $('contab-verdict-text').textContent = (contabSettings().company || 'Piano') + ' \u00b7 12 mesi \u00b7 ' + v.text;
  const kpis = [
    ['Ricavi 12 mesi', fmtEur(res.ricavi12)],
    ['EBITDA 12 mesi', fmtEur(res.ebitda)],
    ['IVA a debito', fmtEur(res.iva12)],
    ['Cassa finale', fmtEur(res.cashEnd)],
    ['Cassa minima', fmtEur(res.minCash.value) + ' (mese ' + res.minCash.month + ')'],
    ['Costi 12 mesi', fmtEur(res.costi12)]
  ];
  const grid = $('contab-kpis');
  grid.innerHTML = '';
  for (const [k, val] of kpis) {
    const cell = document.createElement('div');
    cell.className = 'kpi-card';
    cell.innerHTML = '';
    const kk = document.createElement('span');
    kk.className = 'kpi-label';
    kk.textContent = k;
    const vv = document.createElement('span');
    vv.className = 'kpi-value';
    vv.textContent = val;
    cell.appendChild(kk);
    cell.appendChild(vv);
    grid.appendChild(cell);
  }
  const tbl = $('contab-table');
  let html = '<thead><tr>' + ['Mese', 'Ricavi', 'Incassi', 'Costi', 'Pagamenti', 'IVA', 'Saldo'].map((h) => '<th>' + h + '</th>').join('') + '</tr></thead><tbody>';
  for (const r of res.months) {
    html += '<tr><td>' + contabMonthLabel(r.m) + '</td><td>' + fmtEur(r.rev) + '</td><td>' + fmtEur(r.incassi) + '</td><td>' + fmtEur(r.costi) + '</td><td>' + fmtEur(r.pagamenti) + '</td><td>' + fmtEur(r.ivaVersata) + '</td><td>' + fmtEur(r.saldo) + '</td></tr>';
  }
  html += '</tbody>';
  tbl.innerHTML = html;
  const scens = [
    ['\ud83d\udfe2 Ottimista (+' + fmtNum(b.scenarioPct, 0) + '%)', 1 + b.scenarioPct / 100],
    ['\u2699\ufe0f Base', 1],
    ['\ud83d\udfe1 Prudente (\u2212' + fmtNum(b.scenarioPct, 0) + '%)', 1 - b.scenarioPct / 100]
  ];
  const sc = $('contab-scen-cards');
  sc.innerHTML = '';
  for (const [label, mult] of scens) {
    const r2 = contabCompute(Object.assign({}, b, { revMonthly: b.revMonthly * mult }));
    const cell = document.createElement('div');
    cell.className = 'kpi-card';
    const kk = document.createElement('span');
    kk.className = 'kpi-label';
    kk.textContent = label;
    const vv = document.createElement('span');
    vv.className = 'kpi-value';
    vv.textContent = 'Cassa min ' + fmtEur(r2.minCash.value) + ' (mese ' + r2.minCash.month + ') \u00b7 finale ' + fmtEur(r2.cashEnd);
    cell.appendChild(kk);
    cell.appendChild(vv);
    sc.appendChild(cell);
  }
  const ul = $('contab-advice');
  ul.innerHTML = '';
  for (const a of contabAdvice(b, res)) {
    const li = document.createElement('li');
    li.textContent = a;
    ul.appendChild(li);
  }
  if (!$('contab-email-subject').value) $('contab-email-subject').value = 'Previsionale 12 mesi \u2014 ' + (contabSettings().company || 'piano');
  if (!$('contab-email-body').value) {
    $('contab-email-body').value = 'In allegato il previsionale a 12 mesi:\n\u2022 Ricavi: ' + fmtEur(res.ricavi12) + ' \u00b7 EBITDA: ' + fmtEur(res.ebitda) + '\n\u2022 Cassa minima: ' + fmtEur(res.minCash.value) + ' (mese ' + res.minCash.month + ')\n\u2022 Cassa finale: ' + fmtEur(res.cashEnd) + '\n\n' + (state.settings.signature || '');
  }
  if (!$('contab-email-to').value && state.settings.recipient) $('contab-email-to').value = state.settings.recipient;
}

function contabSeries() {
  const months = {};
  return movAll().then((moves) => {
    for (const mv of moves) {
      const key = mv.date.slice(0, 7);
      months[key] = months[key] || { in: 0, out: 0 };
      months[key][mv.kind] += mv.amount;
    }
    return Object.keys(months).sort().map((k) => ({ ds: k, entrate: months[k].in, uscite: months[k].out, saldo: months[k].in - months[k].out }));
  });
}

function contabDownloadSeries(rows, ext) {
  const company = contabSettings().company || 'azienda';
  const safe = company.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  let blob;
  if (ext === 'csv') {
    let csv = 'mese;entrate;uscite;saldo\n';
    for (const r of rows) csv += r.ds + ';' + r.entrate.toFixed(2) + ';' + r.uscite.toFixed(2) + ';' + r.saldo.toFixed(2) + '\n';
    blob = new Blob([csv], { type: 'text/csv' });
  } else {
    const json = { name: company, frequency: 'M', series: rows.map((r) => ({ ds: r.ds, y: r.saldo })), detail: rows, horizon: 12, quantiles: [0.2, 0.5, 0.8] };
    blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' });
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'serie-' + (ext === 'csv' ? 'timestral' : 'timestral') + '-' + safe + '.' + ext;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function contabRequestForecast() {
  const st = $('contab-ts-status');
  const url = $('contab-ts-url').value.trim();
  if (!url) { status(st, 'Indica l\u2019endpoint previsionale (Impostazioni del servizio).', 'err'); return; }
  status(st, '\u23f3 Richiedo la previsione\u2026', 'info');
  try {
    const rows = await contabSeries();
    if (!rows.length) { status(st, 'Nessun dato storico: registra movimenti prima di richiedere una previsione.', 'err'); return; }
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: contabSettings().company || 'azienda', frequency: 'M', series: rows.map((r) => ({ ds: r.ds, y: r.saldo })), horizon: 12 })
    });
    if (!res.ok) throw new Error('Endpoint ha risposto ' + res.status);
    const data = await res.json();
    const fc = data.forecast || data.prediction || data;
    if (!Array.isArray(fc) || !fc.length) throw new Error('Risposta non riconosciuta (atteso {forecast: [{month, median, q10, q90}]}).');
    const box = $('contab-ts-result');
    let html = '<div class="bp-table-wrap"><table class="bp-table"><thead><tr><th>Mese</th><th>Mediana</th><th>Q10</th><th>Q90</th></tr></thead><tbody>';
    for (const f of fc) {
      html += '<tr><td>' + (f.month || f.ds || '\u2014') + '</td><td>' + fmtEur(f.median ?? f.y) + '</td><td>' + fmtEur(f.q10 ?? f.q20) + '</td><td>' + fmtEur(f.q90 ?? f.q80) + '</td></tr>';
    }
    html += '</tbody></table></div>';
    box.innerHTML = html;
    box.classList.remove('hidden');
    status(st, '\u2705 Previsione ricevuta (banda 80%).', 'ok');
  } catch (err) {
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function generateContabReport() {
  await loadPdfLib();
  const lib = window.PDFLib;
  const s = contabSettings();
  const c = state.contab;
  if (!c) throw new Error('Calcola prima il piano');
  const b = c.budget, res = c.res;
  const moves = await movAll();
  const withAtt = moves.filter((mv) => mv.attach).length;
  const W = 595.28, H = 841.89, M = 48;
  const doc = await lib.PDFDocument.create();
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  const bold = await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const indigo = lib.rgb(0.263, 0.22, 0.792);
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
  line('CONTABILITA\u0300 & PREVISIONALE', M, H - 62, 20, bold, lib.rgb(1, 1, 1));
  line('Cash flow e budget a 12 mesi', M, H - 84, 12, font, lib.rgb(0.85, 0.86, 0.97));
  const dateStr = new Date().toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
  line(sanitizePdfText(s.company || 'Piano finanziario'), M, H - 112, 14, bold, lib.rgb(0.831, 0.757, 0.42));
  line(dateStr, W - M - font.widthOfTextAtSize(dateStr, 10), H - 112, 10, font, lib.rgb(0.7, 0.72, 0.85));
  y = H - 170;
  const v = contabVerdict(res, b);
  need(40);
  line(v.label.replace(/[\u2705\ud83d\udfe1\ud83d\udfe2\ud83d\udd34]/g, '').trim(), M, y, 15, bold, v.label.indexOf('\ud83d\udd34') === 0 ? lib.rgb(0.75, 0.15, 0.15) : v.label.indexOf('\ud83d\udfe1') === 0 ? lib.rgb(0.6, 0.47, 0.09) : indigoDark);
  y -= 16;
  for (const ln of wrapPdfText(sanitizePdfText(v.text), font, 9, W - M * 2)) { line(ln, M, y, 9, font, grey); y -= 12; }
  y -= 8;
  need(110);
  line('Indicatori 12 mesi', M, y, 13, bold, indigoDark);
  y -= 16;
  const kpiRows = [
    ['Ricavi 12 mesi', fmtEur(res.ricavi12)],
    ['Costi 12 mesi', fmtEur(res.costi12)],
    ['EBITDA 12 mesi', fmtEur(res.ebitda)],
    ['IVA a debito', fmtEur(res.iva12)],
    ['Cassa finale', fmtEur(res.cashEnd)],
    ['Cassa minima', fmtEur(res.minCash.value) + ' (mese ' + res.minCash.month + ')']
  ].concat(moves.length ? [['Giustificativi allegati', withAtt + ' su ' + moves.length + ' movimenti']] : []);
  for (const [k, val] of kpiRows) {
    need(16);
    line(k, M, y, 9, font, grey);
    const tw = bold.widthOfTextAtSize(val, 9);
    line(val, W - M - tw, y, 9, bold, dark);
    page.drawLine({ start: { x: M, y: y - 4 }, end: { x: W - M, y: y - 4 }, thickness: 0.4, color: lib.rgb(0.88, 0.88, 0.92) });
    y -= 16;
  }
  y -= 6;
  need(120);
  line('Cassa mese per mese', M, y, 13, bold, indigoDark);
  y -= 14;
  const cols = [
    { h: 'Mese', w: 52 }, { h: 'Ricavi', w: 82 }, { h: 'Incassi', w: 82 }, { h: 'Costi', w: 82 }, { h: 'Pagamenti', w: 82 }, { h: 'IVA', w: 62 }, { h: 'Saldo', w: 85 }
  ];
  const sum = cols.reduce((s2, c2) => s2 + c2.w, 0);
  cols.forEach((c2) => { c2.w = c2.w * (W - M * 2) / sum; });
  const cell = (c2, text, yy, f, color, alignRight) => {
    const tw = f.widthOfTextAtSize(text, 7.5);
    line(text, alignRight ? c2.x + c2.w - 5 - tw : c2.x + 5, yy, 7.5, f, color);
  };
  const drawTableHead = () => {
    page.drawRectangle({ x: M, y: y - 15, width: W - M * 2, height: 15, color: indigoDark });
    let cx = M;
    for (const c2 of cols) { c2.x = cx; cell(c2, c2.h, y - 10, bold, lib.rgb(1, 1, 1), c2.h !== 'Mese'); cx += c2.w; }
    y -= 15;
  };
  drawTableHead();
  res.months.forEach((r, i) => {
    if (y < M + 60) { newPage(); drawTableHead(); }
    if (i % 2 === 0) page.drawRectangle({ x: M, y: y - 13, width: W - M * 2, height: 13, color: lib.rgb(0.95, 0.95, 0.98) });
    const vals = [contabMonthLabel(r.m), fmtEur(r.rev), fmtEur(r.incassi), fmtEur(r.costi), fmtEur(r.pagamenti), fmtEur(r.ivaVersata), fmtEur(r.saldo)];
    cols.forEach((c2, j) => cell(c2, vals[j], y - 9, j === 0 ? bold : font, dark, j !== 0));
    y -= 13;
  });
  y -= 14;
  need(70);
  line('Scenari', M, y, 13, bold, indigoDark);
  y -= 16;
  const scens = [['Ottimista (+' + fmtNum(b.scenarioPct, 0) + '%)', 1 + b.scenarioPct / 100], ['Base', 1], ['Prudente (\u2212' + fmtNum(b.scenarioPct, 0) + '%)', 1 - b.scenarioPct / 100]];
  for (const [label, mult] of scens) {
    const r2 = contabCompute(Object.assign({}, b, { revMonthly: b.revMonthly * mult }));
    need(14);
    line(label, M, y, 9, bold, dark);
    line('Cassa min ' + fmtEur(r2.minCash.value) + ' (mese ' + r2.minCash.month + ') \u00b7 Cassa finale ' + fmtEur(r2.cashEnd), M + 150, y, 9, font, grey);
    y -= 14;
  }
  y -= 6;
  need(80);
  line('Consigli del piano', M, y, 13, bold, indigoDark);
  y -= 18;
  for (const a of contabAdvice(b, res)) {
    for (const ln of wrapPdfText(sanitizePdfText(a.replace(/[\u2705\ud83d\udfe1\ud83d\udfe2\ud83d\udd34]/g, '').trim()), font, 9, W - M * 2 - 10)) {
      need(16);
      line('\u2022 ' + ln, M + 4, y, 9, font, dark);
      y -= 12;
    }
    y -= 3;
  }
  need(70);
  page.drawRectangle({ x: M, y: y - 46, width: W - M * 2, height: 50, color: lib.rgb(0.97, 0.95, 0.88), borderColor: gold, borderWidth: 0.8 });
  line('Nota di metodo', M + 10, y - 8, 9, bold, lib.rgb(0.6, 0.47, 0.09));
  const disclaimer = wrapPdfText('Previsione deterministica su ipotesi di budget (scenari come deviazioni simmetrica dei ricavi): non sostituisce il controllo di gestione e la contabilit\u00e0 ufficiale (Odoo / commercialista).', font, 8, W - M * 2 - 20);
  let dy = y - 22;
  for (const ln of disclaimer) { line(ln, M + 10, dy, 8, font, lib.rgb(0.35, 0.32, 0.2)); dy -= 11; }
  const bytes = await doc.save();
  const hash = await sha256Hex(bytes);
  const safeName = (s.company || 'piano').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'piano';
  const name = 'Previsionale-12-' + safeName + '-' + new Date().toISOString().slice(0, 10) + '.pdf';
  return { name, bytes, hash, notes: 'Previsionale 12 mesi - Ricavi ' + fmtEur(res.ricavi12) + ' | EBITDA ' + fmtEur(res.ebitda) + ' | Cassa min ' + fmtEur(res.minCash.value) + ' (mese ' + res.minCash.month + ')' };
}

async function downloadContabReport() {
  if (!state.contab) { status($('contab-status'), 'Calcola prima il piano.', 'err'); return; }
  showLoader('Genero il report PDF\u2026');
  try {
    const rep = await generateContabReport();
    hideLoader();
    const url = URL.createObjectURL(new Blob([rep.bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = rep.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (err) {
    hideLoader();
    status($('contab-status'), '\u274c Errore nella generazione: ' + err.message, 'err');
  }
}

async function sendContab() {
  const s = contabSettings();
  const to = $('contab-email-to').value.trim();
  const subject = $('contab-email-subject').value.trim() || 'Previsionale 12 mesi - ' + (s.company || 'piano');
  const body = $('contab-email-body').value;
  const st = $('contab-status');
  if (!to) { status(st, 'Inserisci il destinatario.', 'err'); return; }
  if (!apiBase()) { status(st, 'Nessun server di invio configurato (vedi Impostazioni).', 'err'); return; }
  if (!state.contab) { status(st, 'Calcola prima il piano.', 'err'); return; }
  $('btn-contab-send').disabled = true;
  showLoader('Genero il report PDF\u2026');
  try {
    const rep = await generateContabReport();
    const hashNotes = [];
    let ots = null;
    if (state.settings.otsEnabled !== false) {
      setLoaderText('Certificazione su blockchain (OpenTimestamps)\u2026');
      ots = await otsStamp(rep.hash);
      hashNotes.push(rep.name + ' - SHA-256 ' + rep.hash + (ots ? ' - proof OpenTimestamps allegata (.ots), ancoraggio Bitcoin entro ore.' : ' - proof non disponibile, hash registrato in questa email.'));
    }
    const runId = await archiveAdd({
      project: 'Contabilit\u00e0 ' + (s.company || ''),
      date: new Date().toISOString(),
      files: [{ name: rep.name, bytes: rep.bytes, ots: ots || null }],
      sent: false
    });
    const attachments = [{ filename: rep.name, content: bytesToB64(rep.bytes) }];
    if (ots) attachments.push({ filename: rep.name + '.ots', content: bytesToB64(ots) });
    const fullBody = (body + '\n\n' + rep.notes + (hashNotes.length ? '\n\n\ud83d\udd10 Integrit\u00e0 documento (SHA-256):\n' + hashNotes.join('\n') : '')).trim();
    const payload = { to, subject, body: fullBody, attachments };
    setLoaderText('Invio in corso\u2026');
    let r = await sendOnce(payload);
    if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
      const woken = await wakeServer();
      if (woken) {
        setLoaderText('Server pronto, invio in corso\u2026');
        r = await sendOnce(payload);
      }
    }
    hideLoader();
    if (r.ok) {
      await archivePut({ id: runId, project: 'Contabilit\u00e0 ' + (s.company || ''), date: new Date().toISOString(), files: [{ name: rep.name, bytes: rep.bytes }], sent: true });
      status(st, '\u2705 Report inviato a ' + to + ' e salvato nell\u2019archivio.', 'ok');
      renderArchive();
    } else {
      throw new Error(r.data.error || (r.status ? 'Errore del server (' + r.status + ')' : 'Server non raggiungibile'));
    }
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
  $('btn-contab-send').disabled = false;
}

export { CONTAB_CATEGORIES, CONTAB_KEY, CONTAB_KEYWORDS, CONTAB_MONTHS, addContabMovement, contabAdvice, contabBudgetFromForm, contabCompute, contabDownloadAttachment, contabDownloadSeries, contabDownscaleImage, contabMonthCost, contabMonthLabel, contabMonthRev, contabRequestForecast, contabSaveSettings, contabSeries, contabSettings, contabSuggestCategory, contabVerdict, downloadContabReport, fillContabCats, generateContabReport, handleContabFile, handleContabPhoto, loadTesseract, movAdd, movAll, movDelete, parseReceipt, pendingAttach, renderContab, renderContabAttachPreview, renderContabForecast, renderMovements, sendContab };
