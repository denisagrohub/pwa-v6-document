/* PWA V6 — Business Plan / Project Finance */

import { mkAnalisiBtn, sanitizePdfText, wrapPdfText } from './analisi.js';
import { renderArchive } from './compilatore.js';
import { apiBase, bytesToB64, hideLoader, loadPdfLib, otsStamp, sendOnce, setLoaderText, sha256Hex, show, showLoader, state, status, wakeServer } from './core.js';
import { archiveAdd, archivePut } from './db.js';

/* ---------- business plan / project finance ---------- */

const BP_STEPS = ['Investimenti', 'Orizzonte e finanziamento', 'Ricavi', 'Parametri finanziari', 'Riepilogo'];

function bpDefault() {
  return {
    company: '',
    years: 5,
    capex: [{ desc: '', amount: null }],
    equityPct: 30,
    debtRate: 5,
    debtYears: 5,
    rev1: null,
    revGrowth: 5,
    ebitdaMargin: 20,
    wacc: 8,
    taxRate: 28,
    step: 0
  };
}

function bpNum(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  const s = String(v == null ? '' : v).replace(/[\s\u20ac]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  const n = parseFloat(s);
  return isFinite(n) ? n : null;
}

function fmtEur(n) {
  if (n === null || n === undefined || !isFinite(n)) return '\u2014';
  return n.toLocaleString('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
}

function fmtNum(n, dec) {
  if (n === null || n === undefined || !isFinite(n)) return '\u2014';
  return n.toLocaleString('it-IT', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function bpField(area, labelText, value, placeholder) {
  const lab = document.createElement('label');
  lab.textContent = labelText;
  const input = document.createElement('input');
  input.type = 'text';
  input.inputMode = 'decimal';
  input.autocomplete = 'off';
  input.placeholder = placeholder || '';
  if (value !== null && value !== undefined && value !== '') input.value = String(value);
  lab.appendChild(input);
  area.appendChild(lab);
  return input;
}

function annuityPayment(P, i, n) {
  if (n <= 0) return 0;
  if (i <= 0) return P / n;
  return P * i / (1 - Math.pow(1 + i, -n));
}

function irrBisection(cashflows) {
  const npvAt = (r) => cashflows.reduce((s, cf, t) => s + cf / Math.pow(1 + r, t), 0);
  let lo = -0.9, hi = 10;
  let flo = npvAt(lo), fhi = npvAt(hi);
  if (!isFinite(flo) || !isFinite(fhi) || flo * fhi > 0) return null;
  for (let k = 0; k < 200; k++) {
    const mid = (lo + hi) / 2;
    const fm = npvAt(mid);
    if (Math.abs(fm) < 1e-7) return mid;
    if (flo * fm < 0) { hi = mid; } else { lo = mid; flo = fm; }
  }
  return (lo + hi) / 2;
}

function bpCompute(bp) {
  const n = Math.max(1, bp.years);
  const capex = bp.capex.reduce((s, c) => s + (c.amount || 0), 0);
  const equity = capex * bp.equityPct / 100;
  const debt = Math.max(0, capex - equity);
  const rate = bp.debtRate / 100;
  const debtLife = Math.max(1, Math.min(bp.debtYears, n));
  const pay = annuityPayment(debt, rate, debtLife);
  const dep = capex / n;
  const rows = [];
  let residual = debt;
  let cum = 0;
  let payback = null;
  let minDscr = null;
  for (let t = 1; t <= n; t++) {
    const rev = bp.rev1 * Math.pow(1 + bp.revGrowth / 100, t - 1);
    const ebitda = rev * bp.ebitdaMargin / 100;
    const ebit = ebitda - dep;
    const interest = residual * rate;
    const principal = Math.min(Math.max(0, pay - interest), residual);
    residual = Math.max(0, residual - principal);
    const taxable = ebit - interest;
    const tax = Math.max(0, taxable) * bp.taxRate / 100;
    const net = taxable - tax;
    const cfads = ebitda - tax;
    const debtService = interest + principal;
    const dscr = debtService > 0.01 ? cfads / debtService : null;
    if (dscr !== null) minDscr = minDscr === null ? dscr : Math.min(minDscr, dscr);
    const fcf = ebit * (1 - bp.taxRate / 100) + dep;
    const prevCum = cum;
    cum += fcf;
    if (payback === null && capex > 0 && cum >= capex && fcf > 0) {
      payback = (t - 1) + (capex - prevCum) / fcf;
    }
    rows.push({ t, rev, ebitda, ebit, interest, principal, tax, net, cfads, dscr, fcf, debtService });
  }
  let npv = -capex;
  for (const r of rows) npv += r.fcf / Math.pow(1 + bp.wacc / 100, r.t);
  const irr = irrBisection([-capex].concat(rows.map((r) => r.fcf)));
  return { capex, equity, debt, rows, npv, irr, payback, minDscr };
}

function bpVerdict(bp, res) {
  const good = res.npv > 0 && res.irr !== null && res.irr > bp.wacc / 100;
  if (good && res.minDscr !== null && res.minDscr >= 1.3) return { key: 'robusto', label: '\u2705 Piano robusto', text: 'VAN positivo, TIR sopra il costo del capitale e debito ben servito: il progetto regge anche con scenari peggiori.' };
  if (good && (res.debt === 0 || (res.minDscr !== null && res.minDscr >= 1.2))) return { key: 'sostenibile', label: '\ud83d\udfe2 Piano sostenibile', text: 'Indicatori solidi: VAN positivo e debito sostenibile. Da curare la solidit\u00e0 delle ipotesi di ricavo nei primi anni.' };
  if (res.npv > 0 || (res.minDscr !== null && res.minDscr >= 1)) return { key: 'osservazione', label: '\ud83d\udfe1 Sotto osservazione', text: 'Indicatori borderline: il progetto crea valore ma i margini di sicurezza sono sottili, soprattutto sul servizio del debito.' };
  return { key: 'critico', label: '\ud83d\udd34 Piano critico', text: 'VAN o DSCR insufficienti: nelle ipotesi attuali il progetto non regge. Rivedere la struttura finanziaria o le assunzioni operative.' };
}

function bpAdvice(bp, res) {
  const out = [];
  if (res.debt > 0 && res.minDscr !== null && res.minDscr < 1) out.push('\ud83d\udd34 DSCR sotto 1 in almeno un anno: il flusso non copre la rata. Aumenta la quota di capitale proprio (oggi ' + fmtNum(bp.equityPct, 0) + '%) o allunga la durata del finanziamento.');
  else if (res.debt > 0 && res.minDscr !== null && res.minDscr < 1.2) out.push('\ud83d\udfe1 DSCR sotto la soglia prudenziale 1,2: le banche richiedono in genere almeno 1,2\u20131,3. Valuta rate pi\u00f9 lunghe o un finanziamento minore.');
  if (res.irr !== null && res.irr <= bp.wacc / 100) out.push('\ud83d\udfe1 TIR (' + fmtNum(res.irr * 100, 1) + '%) non superiore al costo del capitale (' + fmtNum(bp.wacc, 1) + '%): rivedi ricavi attesi, margine o dimensione degli investimenti.');
  if (res.npv <= 0) out.push('\ud83d\udd34 VAN negativo (' + fmtEur(res.npv) + '): nelle ipotesi attuali il progetto distrugge valore. Intervenire su margine EBITDA o ricavi.');
  if (bp.equityPct < 25) out.push('\ud83d\udfe1 Capitale proprio al ' + fmtNum(bp.equityPct, 0) + '%: sotto il 25% le banche chiedono in genere pi\u00f9 garanzie. Valuta una quota equity pi\u00f9 alta.');
  if (res.payback !== null && res.payback > bp.years * 0.7) out.push('\ud83d\udfe1 Payback a ' + fmtNum(res.payback, 1) + ' anni su un orizzonte di ' + bp.years + ': resta poco margine per gli imprevisti; valuta progetti che anticipano i flussi di cassa.');
  if (!out.length) out.push('\u2705 Tutti gli indicatori principali sono solidi: procedi con il piano di dettaglio e prepara la documentazione per il finanziamento.');
  return out;
}

function startBp() {
  const company = $('bp-company').value.trim();
  if (!company) {
    status($('home-status'), 'Indica l\u2019azienda o il progetto prima di iniziare.', 'err');
    return;
  }
  state.bp = bpDefault();
  state.bp.company = company;
  show('bp-quiz');
  renderBpStep();
}

function bpBack() {
  const bp = state.bp;
  if (!bp || bp.step <= 0) {
    show('bp');
    return;
  }
  bp.step--;
  renderBpStep();
}

function bpAdvance() {
  const bp = state.bp;
  if (!bpCollectStep()) return;
  if (bp.step >= BP_STEPS.length - 1) {
    renderBpResult();
    return;
  }
  bp.step++;
  renderBpStep();
}

function bpCollectStep() {
  const bp = state.bp;
  const step = BP_STEPS[bp.step];
  if (step === 'Investimenti') {
    const descs = Array.from(document.querySelectorAll('.bp-capex-desc'));
    const amounts = Array.from(document.querySelectorAll('.bp-capex-amount'));
    const capex = [];
    descs.forEach((d, i) => {
      const amount = bpNum(amounts[i] && amounts[i].value);
      if (d.value.trim() && amount && amount > 0) capex.push({ desc: d.value.trim(), amount });
    });
    if (!capex.length) {
      status($('bp-status-quiz') || $('home-status'), 'Inserisci almeno un investimento con importo.', 'err');
      return false;
    }
    bp.capex = capex;
    return true;
  }
  if (step === 'Orizzonte e finanziamento') {
    const years = bpNum($('bp-years').value);
    const eq = bpNum($('bp-equity').value);
    const rate = bpNum($('bp-rate').value);
    const dy = bpNum($('bp-debt-years').value);
    if (!years || years < 3 || years > 10) { status($('bp-status-quiz') || $('home-status'), 'Orizzonte: indicare un numero di anni tra 3 e 10.', 'err'); return false; }
    if (eq === null || eq < 0 || eq > 100) { status($('bp-status-quiz') || $('home-status'), 'Quota capitale proprio: indicare un valore tra 0 e 100.', 'err'); return false; }
    if (rate === null || rate < 0 || rate > 30) { status($('bp-status-quiz') || $('home-status'), 'Tasso di interesse: indicare un valore tra 0 e 30.', 'err'); return false; }
    if (!dy || dy < 1 || dy > 20) { status($('bp-status-quiz') || $('home-status'), 'Durata finanziamento: indicare un numero di anni tra 1 e 20.', 'err'); return false; }
    bp.years = Math.round(years);
    bp.equityPct = eq;
    bp.debtRate = rate;
    bp.debtYears = Math.round(dy);
    return true;
  }
  if (step === 'Ricavi') {
    const rev = bpNum($('bp-rev1').value);
    const growth = bpNum($('bp-growth').value) || 0;
    const margin = bpNum($('bp-margin').value);
    if (!rev || rev <= 0) { status($('bp-status-quiz') || $('home-status'), 'Indicare i ricavi previsti per il primo anno.', 'err'); return false; }
    if (margin === null || margin < 0 || margin > 100) { status($('bp-status-quiz') || $('home-status'), 'Margine EBITDA: indicare un valore tra 0 e 100.', 'err'); return false; }
    if (growth < -50 || growth > 100) { status($('bp-status-quiz') || $('home-status'), 'Crescita annua: indicare un valore tra -50 e 100.', 'err'); return false; }
    bp.rev1 = rev;
    bp.revGrowth = growth;
    bp.ebitdaMargin = margin;
    return true;
  }
  if (step === 'Parametri finanziari') {
    const wacc = bpNum($('bp-wacc').value);
    const tax = bpNum($('bp-tax').value);
    if (wacc === null || wacc < 0 || wacc > 30) { status($('bp-status-quiz') || $('home-status'), 'Tasso di sconto (WACC): indicare un valore tra 0 e 30.', 'err'); return false; }
    if (tax === null || tax < 0 || tax > 60) { status($('bp-status-quiz') || $('home-status'), 'Aliquota fiscale: indicare un valore tra 0 e 60.', 'err'); return false; }
    bp.wacc = wacc;
    bp.taxRate = tax;
    return true;
  }
  return true;
}

function renderBpStep() {
  const bp = state.bp;
  const step = BP_STEPS[bp.step];
  const type = $('bp-q-type');
  const label = $('bp-q-label');
  const hint = $('bp-q-hint');
  const area = $('bp-q-area');
  const nav = $('bp-nav');
  area.innerHTML = '';
  nav.innerHTML = '';
  const st = $('bp-status-quiz');
  if (st) { st.classList.add('hidden'); st.textContent = ''; }
  $('bp-progress-fill').style.width = Math.round((bp.step / (BP_STEPS.length - 1)) * 100) + '%';
  $('bp-progress-text').textContent = (bp.step + 1) + ' / ' + BP_STEPS.length;
  $('btn-bp-back').classList.toggle('hidden', bp.step === 0);
  type.textContent = 'Passo ' + (bp.step + 1) + ' di ' + BP_STEPS.length;
  if (step === 'Investimenti') {
    label.textContent = 'Quali investimenti (CAPEX) servono al progetto?';
    hint.textContent = 'Macchinari, impianti, software, opere civili\u2026 aggiungi una riga per ciascuno con l\u2019importo complessivo.';
    const list = document.createElement('div');
    list.id = 'bp-capex-list';
    bp.capex.forEach((c) => list.appendChild(bpCapexRow(c)));
    area.appendChild(list);
    const add = mkAnalisiBtn('\uff0b Aggiungi investimento', 'btn btn-secondary', () => {
      bp.capex.push({ desc: '', amount: null });
      list.appendChild(bpCapexRow(bp.capex[bp.capex.length - 1]));
    });
    area.appendChild(add);
    const tot = document.createElement('p');
    tot.className = 'hint';
    tot.id = 'bp-capex-total';
    area.appendChild(tot);
    const updTot = () => {
      const total = Array.from(document.querySelectorAll('.bp-capex-amount')).reduce((s, el) => s + (bpNum(el.value) || 0), 0);
      tot.textContent = 'Totale investimenti: ' + fmtEur(total);
    };
    list.addEventListener('input', updTot);
    updTot();
  } else if (step === 'Orizzonte e finanziamento') {
    label.textContent = 'Come finanzierai il piano e per quanti anni?';
    hint.textContent = 'Orizzonte del piano, quota di capitale proprio, costo e durata del finanziamento bancario.';
    bpField(area, 'Orizzonte del piano (anni)', bp.years, 'Es. 5');
    $('bp-q-area').lastChild.querySelector('input').id = 'bp-years';
    bpField(area, 'Quota capitale proprio (% dell\u2019investimento)', bp.equityPct, 'Es. 30');
    $('bp-q-area').lastChild.querySelector('input').id = 'bp-equity';
    bpField(area, 'Tasso di interesse del finanziamento (%)', bp.debtRate, 'Es. 5');
    $('bp-q-area').lastChild.querySelector('input').id = 'bp-rate';
    bpField(area, 'Durata del finanziamento (anni)', bp.debtYears, 'Es. 5');
    $('bp-q-area').lastChild.querySelector('input').id = 'bp-debt-years';
  } else if (step === 'Ricavi') {
    label.textContent = 'Ricavi e margini previsti';
    hint.textContent = 'Ricavi del primo anno, crescita annua attesa e margine EBITDA (percentuale dei ricavi che resta come utile operativo ante ammortamenti, interessi e tasse).';
    bpField(area, 'Ricavi anno 1 (\u20ac)', bp.rev1, 'Es. 800.000');
    $('bp-q-area').lastChild.querySelector('input').id = 'bp-rev1';
    bpField(area, 'Crescita annua dei ricavi (%)', bp.revGrowth, 'Es. 5');
    $('bp-q-area').lastChild.querySelector('input').id = 'bp-growth';
    bpField(area, 'Margine EBITDA (% dei ricavi)', bp.ebitdaMargin, 'Es. 20');
    $('bp-q-area').lastChild.querySelector('input').id = 'bp-margin';
  } else if (step === 'Parametri finanziari') {
    label.textContent = 'Parametri finanziari';
    hint.textContent = 'Tasso di sconto (WACC) per il VAN e aliquota fiscale per il calcolo dei flussi netti. I valori predefiniti sono prudenziali.';
    bpField(area, 'Tasso di sconto / WACC (%)', bp.wacc, 'Es. 8');
    $('bp-q-area').lastChild.querySelector('input').id = 'bp-wacc';
    bpField(area, 'Aliquota fiscale (%)', bp.taxRate, 'Es. 28');
    $('bp-q-area').lastChild.querySelector('input').id = 'bp-tax';
  } else if (step === 'Riepilogo') {
    label.textContent = 'Riepilogo del piano';
    hint.textContent = 'Controlla i dati: al passaggio successivo il piano calcola VAN, TIR, Payback e DSCR anno per anno.';
    const total = bp.capex.reduce((s, c) => s + c.amount, 0);
    const box = document.createElement('ul');
    box.className = 'analisi-plan';
    [
      'Progetto: ' + bp.company,
      'Investimenti: ' + fmtEur(total) + ' (' + bp.capex.length + ' voci)',
      'Capitale proprio: ' + fmtNum(bp.equityPct, 0) + '% \u00b7 Finanziamento: ' + fmtNum(100 - bp.equityPct, 0) + '% al ' + fmtNum(bp.debtRate, 1) + '% per ' + bp.debtYears + ' anni',
      'Ricavi anno 1: ' + fmtEur(bp.rev1) + ' \u00b7 crescita ' + fmtNum(bp.revGrowth, 1) + '%/anno \u00b7 margine EBITDA ' + fmtNum(bp.ebitdaMargin, 1) + '%',
      'WACC: ' + fmtNum(bp.wacc, 1) + '% \u00b7 aliquota fiscale: ' + fmtNum(bp.taxRate, 0) + '% \u00b7 orizzonte: ' + bp.years + ' anni'
    ].forEach((t) => {
      const li = document.createElement('li');
      li.textContent = t;
      box.appendChild(li);
    });
    area.appendChild(box);
  }
  nav.appendChild(mkAnalisiBtn(bp.step === BP_STEPS.length - 1 ? '\u2699\ufe0f Calcola il piano \u2192' : 'Avanti \u2192', 'btn btn-primary', bpAdvance));
}

function bpCapexRow(c) {
  const row = document.createElement('div');
  row.className = 'row bp-capex-row';
  const desc = document.createElement('input');
  desc.type = 'text';
  desc.className = 'bp-capex-desc';
  desc.autocomplete = 'off';
  desc.placeholder = 'Descrizione (es. linea di confezionamento)';
  desc.value = c.desc || '';
  const amount = document.createElement('input');
  amount.type = 'text';
  amount.className = 'bp-capex-amount';
  amount.inputMode = 'decimal';
  amount.autocomplete = 'off';
  amount.placeholder = 'Importo \u20ac';
  if (c.amount) amount.value = fmtEur(c.amount);
  row.appendChild(desc);
  row.appendChild(amount);
  return row;
}

function renderBpResult() {
  const bp = state.bp;
  const res = bpCompute(bp);
  bp.res = res;
  const v = bpVerdict(bp, res);
  $('bp-verdict').textContent = v.label;
  $('bp-verdict-text').textContent = bp.company + ' \u00b7 orizzonte ' + bp.years + ' anni \u00b7 ' + v.text;
  const kpis = [
    ['Investimento', fmtEur(res.capex)],
    ['Capitale proprio', fmtEur(res.equity) + ' (' + fmtNum(bp.equityPct, 0) + '%)'],
    ['Finanziamento', res.debt > 0 ? fmtEur(res.debt) + ' al ' + fmtNum(bp.debtRate, 1) + '%' : '\u2014'],
    ['VAN (' + fmtNum(bp.wacc, 1) + '%)', fmtEur(res.npv)],
    ['TIR', res.irr !== null ? fmtNum(res.irr * 100, 1) + '%' : '\u2014'],
    ['Payback', res.payback !== null ? fmtNum(res.payback, 1) + ' anni' : '\u2265 ' + bp.years + ' anni'],
    ['DSCR minimo', res.minDscr !== null ? fmtNum(res.minDscr, 2) : '\u2014']
  ];
  const grid = $('bp-kpis');
  grid.innerHTML = '';
  for (const [k, val] of kpis) {
    const cell = document.createElement('div');
    cell.className = 'kpi-card';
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
  const tbl = $('bp-table');
  let html = '<thead><tr>' + ['Anno', 'Ricavi', 'EBITDA', 'Utile netto', 'Flusso libero', 'DSCR'].map((h) => '<th>' + h + '</th>').join('') + '</tr></thead><tbody>';
  for (const r of res.rows) {
    html += '<tr><td>' + r.t + '</td><td>' + fmtEur(r.rev) + '</td><td>' + fmtEur(r.ebitda) + '</td><td>' + fmtEur(r.net) + '</td><td>' + fmtEur(r.fcf) + '</td><td>' + (r.dscr !== null ? fmtNum(r.dscr, 2) : '\u2014') + '</td></tr>';
  }
  html += '</tbody>';
  tbl.innerHTML = html;
  const ul = $('bp-advice');
  ul.innerHTML = '';
  for (const a of bpAdvice(bp, res)) {
    const li = document.createElement('li');
    li.textContent = a;
    ul.appendChild(li);
  }
  if (!$('bp-email-subject').value) $('bp-email-subject').value = 'Business Plan \u2014 ' + bp.company;
  if (!$('bp-email-body').value) {
    $('bp-email-body').value = 'In allegato il Business Plan di ' + bp.company + ':\n\u2022 VAN (' + fmtNum(bp.wacc, 1) + '%): ' + fmtEur(res.npv) + '\n\u2022 TIR: ' + (res.irr !== null ? fmtNum(res.irr * 100, 1) + '%' : '\u2014') + '\n\u2022 Payback: ' + (res.payback !== null ? fmtNum(res.payback, 1) + ' anni' : '\u2265 ' + bp.years + ' anni') + '\n\u2022 DSCR minimo: ' + (res.minDscr !== null ? fmtNum(res.minDscr, 2) : '\u2014') + '\n\n' + (state.settings.signature || '');
  }
  if (!$('bp-email-to').value && state.settings.recipient) $('bp-email-to').value = state.settings.recipient;
  show('bp-result');
}

async function generateBpReport() {
  await loadPdfLib();
  const lib = window.PDFLib;
  const bp = state.bp;
  const res = bp.res || bpCompute(bp);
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
  line('BUSINESS PLAN / PROJECT FINANCE', M, H - 62, 20, bold, lib.rgb(1, 1, 1));
  line('Piano finanziario e sostenibilit\u00e0 del debito', M, H - 84, 12, font, lib.rgb(0.85, 0.86, 0.97));
  const dateStr = new Date().toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
  line(sanitizePdfText(bp.company), M, H - 112, 14, bold, lib.rgb(0.831, 0.757, 0.42));
  line(dateStr, W - M - font.widthOfTextAtSize(dateStr, 10), H - 112, 10, font, lib.rgb(0.7, 0.72, 0.85));
  y = H - 170;

  const v = bpVerdict(bp, res);
  need(40);
  line(v.label.replace(/[\u2705\ud83c\udf01\ud83d\udfe1\ud83d\udfe2\ud83d\udd34]/g, '').trim(), M, y, 15, bold, v.key === 'critico' ? lib.rgb(0.75, 0.15, 0.15) : v.key === 'osservazione' ? lib.rgb(0.6, 0.47, 0.09) : indigoDark);
  y -= 16;
  for (const ln of wrapPdfText(sanitizePdfText(v.text), font, 9, W - M * 2)) { line(ln, M, y, 9, font, grey); y -= 12; }
  y -= 8;

  need(110);
  line('Indicatori principali', M, y, 13, bold, indigoDark);
  y -= 16;
  const total = res.capex;
  const kpiRows = [
    ['Investimento complessivo', fmtEur(total)],
    ['Capitale proprio', fmtEur(res.equity) + ' (' + fmtNum(bp.equityPct, 0) + '%)'],
    ['Finanziamento', res.debt > 0 ? fmtEur(res.debt) + ' al ' + fmtNum(bp.debtRate, 1) + '% per ' + bp.debtYears + ' anni' : 'Nessuno'],
    ['VAN al ' + fmtNum(bp.wacc, 1) + '%', fmtEur(res.npv)],
    ['TIR', res.irr !== null ? fmtNum(res.irr * 100, 1) + '%' : 'Non determinabile'],
    ['Payback', res.payback !== null ? fmtNum(res.payback, 1) + ' anni' : 'Oltre l\u2019orizzonte'],
    ['DSCR minimo', res.minDscr !== null ? fmtNum(res.minDscr, 2) : 'Nessun debito']
  ];
  for (const [k, val] of kpiRows) {
    need(16);
    line(k, M, y, 9, font, grey);
    const tw = bold.widthOfTextAtSize(val, 9);
    line(val, W - M - tw, y, 9, bold, dark);
    page.drawLine({ start: { x: M, y: y - 4 }, end: { x: W - M, y: y - 4 }, thickness: 0.4, color: lib.rgb(0.88, 0.88, 0.92) });
    y -= 16;
  }
  y -= 6;

  need(150);
  line('Flussi annuali', M, y, 13, bold, indigoDark);
  y -= 14;
  const cols = [
    { h: 'Anno', w: 42 }, { h: 'Ricavi', w: 96 }, { h: 'EBITDA', w: 90 }, { h: 'Utile netto', w: 96 }, { h: 'Flusso libero', w: 96 }, { h: 'DSCR', w: 63 }
  ];
  const sum = cols.reduce((s, c) => s + c.w, 0);
  cols.forEach((c) => { c.w = c.w * (W - M * 2) / sum; });
  const cell = (c, text, yy, f, color, alignRight) => {
    const tw = f.widthOfTextAtSize(text, 8);
    line(text, alignRight ? c.x + c.w - 6 - tw : c.x + 6, yy, 8, f, color);
  };
  const drawTableHead = () => {
    page.drawRectangle({ x: M, y: y - 16, width: W - M * 2, height: 16, color: indigoDark });
    let cx = M;
    for (const c of cols) { c.x = cx; cell(c, c.h, y - 11, bold, lib.rgb(1, 1, 1), c.h !== 'Anno'); cx += c.w; }
    y -= 16;
  };
  drawTableHead();
  res.rows.forEach((r, i) => {
    if (y < M + 60) { newPage(); y -= 0; drawTableHead(); }
    if (i % 2 === 0) page.drawRectangle({ x: M, y: y - 14, width: W - M * 2, height: 14, color: lib.rgb(0.95, 0.95, 0.98) });
    const vals = [String(r.t), fmtEur(r.rev), fmtEur(r.ebitda), fmtEur(r.net), fmtEur(r.fcf), r.dscr !== null ? fmtNum(r.dscr, 2) : '\u2014'];
    cols.forEach((c, j) => cell(c, vals[j], y - 10, j === 0 ? bold : font, dark, j !== 0));
    y -= 14;
  });
  y -= 14;

  need(90);
  line('Consigli del piano', M, y, 13, bold, indigoDark);
  y -= 18;
  for (const a of bpAdvice(bp, res)) {
    for (const ln of wrapPdfText(sanitizePdfText(a.replace(/[\u2705\ud83c\udf01\ud83d\udfe1\ud83d\udfe2\ud83d\udd34]/g, '').trim()), font, 9, W - M * 2 - 10)) {
      need(16);
      line('\u2022 ' + ln, M + 4, y, 9, font, dark);
      y -= 12;
    }
    y -= 3;
  }

  need(70);
  page.drawRectangle({ x: M, y: y - 46, width: W - M * 2, height: 50, color: lib.rgb(0.97, 0.95, 0.88), borderColor: gold, borderWidth: 0.8 });
  line('Nota di metodo', M + 10, y - 8, 9, bold, lib.rgb(0.6, 0.47, 0.09));
  const disclaimer = wrapPdfText('Proiezioni indicative basate sulle ipotesi inserite (flussi liberi, ammortamento lineare, rate costanti): non sostituiscono un business plan redatto a supporto di un finanziamento (v6impresa.it).', font, 8, W - M * 2 - 20);
  let dy = y - 22;
  for (const ln of disclaimer) { line(ln, M + 10, dy, 8, font, lib.rgb(0.35, 0.32, 0.2)); dy -= 11; }

  const bytes = await doc.save();
  const hash = await sha256Hex(bytes);
  const safeName = bp.company.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'progetto';
  const name = 'Business-Plan-' + safeName + '-' + new Date().toISOString().slice(0, 10) + '.pdf';
  return { name, bytes, hash, notes: buildBpBody(bp, res) };
}

function buildBpBody(bp, res) {
  return 'Business Plan - ' + bp.company + ' | VAN ' + fmtEur(res.npv) + ' | TIR ' + (res.irr !== null ? fmtNum(res.irr * 100, 1) + '%' : 'n.d.') + ' | Payback ' + (res.payback !== null ? fmtNum(res.payback, 1) + ' anni' : '> ' + bp.years + ' anni') + ' | DSCR min ' + (res.minDscr !== null ? fmtNum(res.minDscr, 2) : 'n.d.');
}

async function downloadBpReport() {
  if (!state.bp) return;
  showLoader('Genero il report PDF\u2026');
  try {
    const rep = await generateBpReport();
    hideLoader();
    const url = URL.createObjectURL(new Blob([rep.bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = rep.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (err) {
    hideLoader();
    status($('bp-status'), '\u274c Errore nella generazione: ' + err.message, 'err');
  }
}

async function sendBp() {
  const bp = state.bp;
  const to = $('bp-email-to').value.trim();
  const subject = $('bp-email-subject').value.trim() || 'Business Plan - ' + bp.company;
  const body = $('bp-email-body').value;
  const st = $('bp-status');
  if (!to) { status(st, 'Inserisci il destinatario.', 'err'); return; }
  if (!apiBase()) { status(st, 'Nessun server di invio configurato (vedi Impostazioni).', 'err'); return; }
  $('btn-bp-send').disabled = true;
  showLoader('Genero il report PDF\u2026');
  try {
    const rep = await generateBpReport();
    const hashNotes = [];
    let ots = null;
    if (state.settings.otsEnabled !== false) {
      setLoaderText('Certificazione su blockchain (OpenTimestamps)\u2026');
      ots = await otsStamp(rep.hash);
      hashNotes.push(rep.name + ' - SHA-256 ' + rep.hash + (ots ? ' - proof OpenTimestamps allegata (.ots), ancoraggio Bitcoin entro ore.' : ' - proof non disponibile, hash registrato in questa email.'));
    }
    const runId = await archiveAdd({
      project: 'Business Plan ' + bp.company,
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
      await archivePut({ id: runId, project: 'Business Plan ' + bp.company, date: new Date().toISOString(), files: [{ name: rep.name, bytes: rep.bytes }], sent: true });
      status(st, '\u2705 Report inviato a ' + to + ' e salvato nell\u2019archivio.', 'ok');
      renderArchive();
    } else {
      throw new Error(r.data.error || (r.status ? 'Errore del server (' + r.status + ')' : 'Server non raggiungibile'));
    }
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
  $('btn-bp-send').disabled = false;
}

export { BP_STEPS, annuityPayment, bpAdvance, bpAdvice, bpBack, bpCapexRow, bpCollectStep, bpCompute, bpDefault, bpField, bpNum, bpVerdict, buildBpBody, downloadBpReport, fmtEur, fmtNum, generateBpReport, irrBisection, renderBpResult, renderBpStep, sendBp, startBp };
