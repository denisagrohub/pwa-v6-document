/* PWA V6 \u2014 Magazzino & DDT: articoli, giacenze, movimenti e documento di trasporto */

import { renderArchive } from './compilatore.js';
import { sanitizePdfText, wrapPdfText } from './analisi.js';
import { bpNum, fmtEur, fmtNum } from './bp.js';
import { parseFatturaPA } from './contab-extra.js';
import { contabDownscaleImage, contabSettings, movAdd } from './contab.js';
import { fillPartyDatalists, prefillCompanyFields } from './profile.js';
import { archiveAdd, archivePut, ddtAdd, ddtAll, itemAdd, itemAll, itemDelete, itemPut, resAdd, resAll, resDelete, smAdd, smAll, smDelete } from './db.js';
import { $, JSBARCODE_ALL_URL, JSBARCODE_URL, ZXING_URL, apiBase, bytesToB64, hideLoader, loadPdfLib, loadScript, otsStamp, sendOnce, setLoaderText, sha256Hex, showLoader, state, status, wakeServer } from './core.js';

/* ---------- impostazioni ---------- */

const MAG_KEY = 'magazzino-settings';

function magSettings() {
  try {
    return JSON.parse(localStorage.getItem(MAG_KEY)) || {};
  } catch (_) {
    return {};
  }
}

function magSaveSettings() {
  const s = Object.assign({}, magSettings(), {
    company: $('mag-company').value.trim(),
    piva: $('mag-piva').value.trim()
  });
  localStorage.setItem(MAG_KEY, JSON.stringify(s));
  return s;
}

function magWarehouses() {
  const s = magSettings();
  const list = Array.isArray(s.warehouses) && s.warehouses.length ? s.warehouses : ['Centrale'];
  return list;
}

function activeWarehouse() {
  const s = magSettings();
  const list = magWarehouses();
  return list.includes(s.active) ? s.active : list[0];
}

function setMagWarehouse(w) {
  const s = magSettings();
  localStorage.setItem(MAG_KEY, JSON.stringify(Object.assign({}, s, { active: w })));
}

async function addMagWarehouse() {
  const st = $('mag-status-wh');
  const name = $('mag-warehouse-new').value.trim();
  if (!name) { status(st, 'Indica il nome del magazzino.', 'err'); return; }
  const list = magWarehouses();
  if (list.includes(name)) { status(st, 'Magazzino già presente.', 'err'); return; }
  const s = magSettings();
  localStorage.setItem(MAG_KEY, JSON.stringify(Object.assign({}, s, { warehouses: list.concat([name]) })));
  $('mag-warehouse-new').value = '';
  status(st, '\u2705 Magazzino \u201c' + name + '\u201d creato.', 'ok');
  await renderMagazzino();
}

async function removeMagWarehouse(name) {
  const list = magWarehouses();
  if (list.length <= 1) { alert('Serve almeno un magazzino.'); return; }
  const moves = await smAll();
  if (moves.some((m) => m.warehouse === name)) { alert('Il magazzino ha movimenti: elimina o sposta i movimenti prima di rimuoverlo.'); return; }
  const s = magSettings();
  const next = list.filter((w) => w !== name);
  localStorage.setItem(MAG_KEY, JSON.stringify(Object.assign({}, s, { warehouses: next, active: s.active === name ? next[0] : s.active })));
  await renderMagazzino();
}

/* ---------- helper puri ---------- */

function stockQty(moves, itemId, warehouse) {
  return moves
    .filter((m) => m.itemId === itemId && (!warehouse || m.warehouse === warehouse))
    .reduce((acc, m) => acc + (m.type === 'carico' ? m.qty : m.type === 'scarico' ? -m.qty : m.delta), 0);
}

function ean13CheckDigit(d12) {
  const digits = String(d12).replace(/\D/g, '');
  if (digits.length !== 12) return null;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

function genEan13(itemId) {
  const base = '2' + String(itemId).padStart(11, '0');
  return base + ean13CheckDigit(base);
}

function ddtTotal(rows) {
  let net = 0;
  let vat = 0;
  for (const r of rows) {
    const rowNet = (r.qty || 0) * (r.price || 0);
    net += rowNet;
    vat += rowNet * ((r.vat || 0) / 100);
  }
  return { net, vat, total: net + vat };
}

function formatDdtNumber(n) {
  return 'DDT-' + String(Math.max(0, Math.floor(n || 0))).padStart(4, '0');
}

function stockStatus(item, qty) {
  if (qty <= 0) return { key: 'out', label: '\ud83d\udd34 Esaurito' };
  const min = item.min !== undefined && item.min !== null ? item.min : 0;
  if (min > 0 && qty < min) return { key: 'low', label: '\ud83d\udfe1 Sotto scorta minima' };
  return { key: 'ok', label: '\ud83d\udfe2 Disponibile' };
}

function reservedQty(reservations, itemId) {
  return reservations
    .filter((r) => r.itemId === itemId && r.state !== 'evasa')
    .reduce((acc, r) => acc + r.qty, 0);
}

function reorderList(items, moves, reservations, warehouse) {
  return items
    .map((it) => {
      const qty = stockQty(moves, it.id, warehouse);
      const reserved = reservedQty(reservations, it.id);
      const available = qty - reserved;
      const min = it.min || 0;
      if (min <= 0 || available >= min) return null;
      return { item: it, qty, reserved, available, order: Math.max(min * 2 - available, min) };
    })
    .filter(Boolean);
}

/* ---------- helper prezzi, margini e previsionale ---------- */

function shelfBarcode(loc) {
  return 'LOC:' + String(loc || '').trim();
}

function parseScannedCode(text, items) {
  const v = String(text || '').trim();
  if (!v) return { kind: 'empty' };
  if (/^loc:/i.test(v)) return { kind: 'shelf', loc: v.slice(4).trim() };
  const item = items.find((i) => i.barcode && i.barcode === v);
  if (item) return { kind: 'item', item };
  return { kind: 'unknown', value: v };
}

function priceHistory(moves, itemId) {
  return moves
    .filter((m) => m.itemId === itemId && m.type === 'carico' && m.unitCost > 0)
    .map((m) => ({ date: m.date, unitCost: m.unitCost, supplier: m.supplier || '', ref: m.ref || '' }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

function priceStats(moves, itemId) {
  const h = priceHistory(moves, itemId);
  if (!h.length) return null;
  const costs = h.map((p) => p.unitCost);
  return {
    history: h,
    first: h[0].unitCost,
    last: costs[costs.length - 1],
    avg: costs.reduce((a, c) => a + c, 0) / costs.length,
    min: Math.min.apply(null, costs),
    max: Math.max.apply(null, costs),
    count: h.length
  };
}

function supplierPrices(moves, itemId) {
  const bySup = {};
  for (const p of priceHistory(moves, itemId)) {
    const key = p.supplier || 'Fornitore non registrato';
    (bySup[key] = bySup[key] || []).push(p.unitCost);
  }
  return Object.keys(bySup)
    .map((supplier) => {
      const costs = bySup[supplier];
      return { supplier, avg: costs.reduce((a, c) => a + c, 0) / costs.length, last: costs[costs.length - 1], count: costs.length };
    })
    .sort((a, b) => a.avg - b.avg);
}

function marketGap(stats, marketPrice) {
  if (!stats || !marketPrice || marketPrice <= 0) return null;
  return (stats.avg - marketPrice) / marketPrice;
}

function marginStats(items) {
  return items
    .filter((i) => i.price > 0)
    .map((i) => {
      const cost = i.cost || 0;
      const margin = i.price - cost;
      const marginPct = i.price > 0 ? (margin / i.price) * 100 : 0;
      const hint = margin < 0 ? 'loss' : marginPct < 10 ? 'thin' : 'ok';
      return { item: i, cost, margin, marginPct, hint };
    })
    .sort((a, b) => a.marginPct - b.marginPct);
}

function categoryMargins(items) {
  const cats = {};
  for (const i of items) {
    if (!(i.price > 0)) continue;
    const key = i.cat || 'Senza categoria';
    (cats[key] = cats[key] || { revenue: 0, cost: 0 });
    cats[key].revenue += i.price;
    cats[key].cost += i.cost || 0;
  }
  return Object.keys(cats)
    .map((cat) => {
      const revenue = cats[cat].revenue;
      const cost = cats[cat].cost;
      const margin = revenue - cost;
      return { cat, revenue, cost, margin, marginPct: revenue ? (margin / revenue) * 100 : 0 };
    })
    .sort((a, b) => a.marginPct - b.marginPct);
}

function forecastNeeds(moves, items, months, reservations) {
  const m = Math.max(1, Math.min(24, Math.floor(months) || 12));
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth() - 5, 1).toISOString().slice(0, 10);
  const end = today.toISOString().slice(0, 10);
  return items
    .map((it) => {
      const out = moves.filter((mv) => mv.itemId === it.id && mv.type === 'scarico' && mv.date >= start && mv.date <= end);
      const consumed = out.reduce((a, mv) => a + (mv.qty || 0), 0);
      const monthly = consumed / 6;
      const stats = priceStats(moves, it.id);
      const unitCost = stats ? stats.last : it.cost || 0;
      const available = stockQty(moves, it.id) - reservedQty(reservations || [], it.id);
      const projected = monthly * m;
      const need = Math.max(0, projected - available);
      return { item: it, monthly, projected, available, need, unitCost, budget: need * unitCost };
    })
    .filter((f) => f.projected > 0 || f.need > 0)
    .sort((a, b) => b.budget - a.budget);
}

function forecastBudget(list) {
  return list.reduce((a, f) => a + f.budget, 0);
}

function forecastMonthlySeries(list, months) {
  const m = Math.max(1, Math.min(24, Math.floor(months) || 12));
  const today = new Date();
  const series = [];
  for (let k = 1; k <= m; k++) {
    const d = new Date(today.getFullYear(), today.getMonth() + k, 1);
    series.push({ ds: d.toISOString().slice(0, 7), y: 0 });
  }
  const perMonth = {};
  for (const f of list) {
    const spread = f.projected > 0 ? f.budget / m : 0;
    for (let k = 1; k <= m; k++) {
      const d = new Date(today.getFullYear(), today.getMonth() + k, 1);
      const key = d.toISOString().slice(0, 7);
      perMonth[key] = (perMonth[key] || 0) + spread;
    }
  }
  for (const s of series) s.y = Math.round((perMonth[s.ds] || 0) * 100) / 100;
  return series;
}

function forecastCsv(list, months) {
  const series = forecastMonthlySeries(list, months);
  let csv = 'mese;budget_acquisti\n';
  for (const s of series) csv += s.ds + ';' + s.y.toFixed(2) + '\n';
  return csv;
}

function forecastTimestralJson(list, months, company) {
  const series = forecastMonthlySeries(list, months);
  const detail = list.map((f) => ({ item: f.item.name, code: f.item.code || '', uom: f.item.uom || 'pz', monthly: Math.round(f.monthly * 100) / 100, projected: Math.round(f.projected * 100) / 100, available: Math.round(f.available * 100) / 100, need: Math.round(f.need * 100) / 100, unitCost: Math.round(f.unitCost * 100) / 100, budget: Math.round(f.budget * 100) / 100 }));
  return { name: (company || 'magazzino') + ' - budget acquisti', frequency: 'M', series, detail, horizon: series.length, quantiles: [0.2, 0.5, 0.8] };
}

/* ---------- stato locale ---------- */

let magRows = [];
let magDdt = null;
let magAttach = null;
let magInvoice = null;
let magCache = { items: [], moves: [], ddts: [], reservations: [] };

/* ---------- articoli ---------- */

async function addMagItem() {
  const st = $('mag-status-item');
  const code = $('mag-item-code').value.trim();
  const name = $('mag-item-name').value.trim();
  if (!code && !name) { status(st, 'Indica almeno un codice o un nome articolo.', 'err'); return; }
  const rec = {
    code,
    name: name || code,
    cat: $('mag-item-cat').value.trim(),
    uom: $('mag-item-uom').value.trim() || 'pz',
    cost: bpNum($('mag-item-cost').value),
    price: bpNum($('mag-item-price').value),
    vat: bpNum($('mag-item-vat').value) || 0,
    min: bpNum($('mag-item-min').value),
    loc: $('mag-item-loc').value.trim(),
    supplier: $('mag-item-supplier').value.trim(),
    supplierEmail: $('mag-item-supemail').value.trim(),
    warehouse: activeWarehouse()
  };
  const itemId = await itemAdd(rec);
  rec.id = itemId;
  rec.barcode = genEan13(itemId);
  await itemPut(rec);
  ['mag-item-code', 'mag-item-name', 'mag-item-cat', 'mag-item-loc', 'mag-item-supplier', 'mag-item-supemail', 'mag-item-cost', 'mag-item-price', 'mag-item-min'].forEach((id) => { $(id).value = ''; });
  $('mag-item-vat').value = '22';
  status(st, '\u2705 Articolo inserito con codice a barre ' + rec.barcode + '.', 'ok');
  await renderMagazzino();
}

async function assignBarcode(id) {
  const it = magCache.items.find((i) => i.id === id);
  if (!it) return;
  it.barcode = it.barcode || genEan13(it.id);
  await itemPut(it);
  await renderMagazzino();
}

async function deleteMagItem(id) {
  const moves = await smAll();
  if (moves.some((m) => m.itemId === id)) {
    if (!confirm('L\u2019articolo ha movimenti: eliminerai anche la sua giacenza. Continuare?')) return;
    for (const m of moves.filter((m) => m.itemId === id)) await smDelete(m.id);
  }
  await itemDelete(id);
  await renderMagazzino();
}

/* ---------- movimenti ---------- */

async function handleMagAttach(file) {
  const st = $('mag-status-mov');
  if (!file) return;
  if (file.size > 15 * 1024 * 1024) { status(st, '\u274c File troppo grande (massimo 15 MB).', 'err'); return; }
  try {
    if (/^image\//.test(file.type)) {
      magAttach = await contabDownscaleImage(file);
    } else {
      magAttach = { name: file.name || 'documento', mime: file.type || 'application/octet-stream', bytes: new Uint8Array(await file.arrayBuffer()) };
    }
    renderMagAttachPreview();
  } catch (err) {
    status(st, '\u274c ' + err.message, 'err');
  }
}

function renderMagAttachPreview() {
  const box = $('mag-attach-preview');
  if (!magAttach) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = '';
  const row = document.createElement('div');
  row.className = 'attach-preview-row';
  if (magAttach.mime === 'image/jpeg') {
    const img = document.createElement('img');
    img.src = URL.createObjectURL(new Blob([magAttach.bytes], { type: magAttach.mime }));
    img.alt = magAttach.name;
    row.appendChild(img);
  }
  const label = document.createElement('span');
  label.textContent = '\ud83d\udcce ' + magAttach.name + ' \u00b7 ' + Math.round(magAttach.bytes.length / 1024) + ' KB (allegato al prossimo movimento)';
  row.appendChild(label);
  const rm = document.createElement('button');
  rm.className = 'remove';
  rm.textContent = '\ud83d\uddd1';
  rm.setAttribute('aria-label', 'Rimuovi allegato');
  rm.addEventListener('click', () => { magAttach = null; renderMagAttachPreview(); });
  row.appendChild(rm);
  box.appendChild(row);
}

async function addMagMovement() {
  const st = $('mag-status-mov');
  const type = $('mag-mov-type').value;
  const itemId = Number($('mag-mov-item').value);
  const date = $('mag-date').value || new Date().toISOString().slice(0, 10);
  if (!itemId) { status(st, 'Seleziona un articolo.', 'err'); return; }
  const item = magCache.items.find((i) => i.id === itemId);
  if (!item) { status(st, 'Articolo non trovato.', 'err'); return; }
  const qty = bpNum($('mag-mov-qty').value);
  if (!qty || qty < 0) { status(st, 'Indica una quantit\u00e0 valida.', 'err'); return; }
  const rec = { date, itemId, type, warehouse: activeWarehouse(), reason: $('mag-mov-reason').value.trim(), ref: $('mag-mov-ref').value.trim() };
  if (type === 'inventario') {
    const current = stockQty(magCache.moves, itemId);
    const delta = qty - current;
    if (delta === 0) { status(st, 'La quantit\u00e0 conteggiata corrisponde alla giacenza: nessun rettifica.', 'err'); return; }
    rec.qty = Math.abs(delta);
    rec.delta = delta;
    rec.counted = qty;
  } else {
    rec.qty = qty;
  }
  if (type === 'carico') {
    const unitCost = bpNum($('mag-mov-unitcost').value);
    if (unitCost) rec.unitCost = unitCost;
    if (item.supplier) rec.supplier = item.supplier;
  }
  if (magAttach) rec.attach = magAttach;
  await smAdd(rec);
  if (type === 'carico' && $('mag-mov-contab').checked) {
    const cs = contabSettings();
    const amount = (rec.unitCost !== undefined ? rec.unitCost : item.cost || 0) * rec.qty;
    if (amount > 0) {
      await movAdd({ date, kind: 'out', category: 'Materia prima', amount, vatPct: 22, desc: 'Carico magazzino \u2014 ' + item.name + ' x ' + fmtNum(rec.qty, 2) + ' ' + (item.uom || 'pz') });
    }
  }
  if (magAttach) { magAttach = null; renderMagAttachPreview(); }
  ['mag-mov-qty', 'mag-mov-unitcost', 'mag-mov-reason', 'mag-mov-ref'].forEach((id) => { $(id).value = ''; });
  status(st, '\u2705 Movimento registrato' + (rec.attach ? ' con allegato \ud83d\udcce' : '') + (type === 'carico' && $('mag-mov-contab').checked ? ' e in prima nota.' : '.'), 'ok');
  await renderMagazzino();
}

async function deleteMagMove(id) {
  await smDelete(id);
  await renderMagazzino();
}

/* ---------- rendering ---------- */

async function renderMagazzino() {
  const s = magSettings();
  await prefillCompanyFields([{ id: 'mag-company', key: 'company' }, { id: 'mag-piva', key: 'piva' }]);
  $('mag-company').value = $('mag-company').value || s.company || '';
  $('mag-piva').value = $('mag-piva').value || s.piva || '';
  const whHint = $('mag-item-wh-hint');
  if (whHint) whHint.value = activeWarehouse();
  const [items, moves, ddts, reservations] = await Promise.all([itemAll(), smAll(), ddtAll(), resAll()]);
  magCache = { items, moves, ddts, reservations };
  fillItemSelects(items);
  fillResSelect(items);
  renderMagItems(items);
  renderMagStock(items, moves);
  renderMagMoves(moves, items);
  renderMagDdtList(ddts);
  if (!magDdt) {
    const next = (s.ddtNext || 1);
    $('mag-ddt-number').value = formatDdtNumber(next);
  }
  const today = new Date().toISOString().slice(0, 10);
  if (!$('mag-date').value) $('mag-date').value = today;
  if (!$('mag-ddt-date').value) $('mag-ddt-date').value = today;
  renderMagDdtRows();
  renderMagWarehouses();
  fillMagLabelSelect(items);
  renderMagImportPreview();
  renderMagReservations();
  renderReorder();
  renderMagPrices();
  renderMagMargins();
  renderMagForecast();
  await fillPartyDatalists();
}

function fillItemSelects(items) {
  for (const id of ['mag-mov-item', 'mag-ddt-item', 'mag-res-item']) {
    const sel = $(id);
    const prev = sel.value;
    sel.innerHTML = '';
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = id === 'mag-mov-item' ? '\u2014 seleziona articolo \u2014' : id === 'mag-res-item' ? '\u2014 seleziona articolo da riservare \u2014' : '\u2014 seleziona articolo da movimentare \u2014';
    sel.appendChild(empty);
    for (const it of items) {
      const opt = document.createElement('option');
      opt.value = String(it.id);
      opt.textContent = (it.code ? it.code + ' \u2014 ' : '') + it.name;
      sel.appendChild(opt);
    }
    if (prev) sel.value = prev;
  }
}

function renderMagItems(items) {
  const wrap = $('mag-items-list');
  wrap.innerHTML = '';
  if (!items.length) {
    wrap.innerHTML = '<span class="empty-note">Nessun articolo: inserisci il primo qui sopra.</span>';
    return;
  }
  for (const it of items) {
    const li = document.createElement('li');
    li.className = 'mov-row';
    const info = document.createElement('div');
    info.className = 'mov-info';
    const title = document.createElement('div');
    title.className = 'pdf-name';
    title.textContent = (it.code ? it.code + ' \u2014 ' : '') + it.name;
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    meta.textContent = [it.cat, it.uom, it.cost ? 'costo ' + fmtEur(it.cost) : '', it.price ? 'prezzo ' + fmtEur(it.price) : '', it.vat ? 'IVA ' + fmtNum(it.vat, 0) + '%' : '', it.min ? 'scorta min ' + fmtNum(it.min, 2) : '', it.supplier ? 'forn. ' + it.supplier : '', it.warehouse ? it.warehouse + (it.loc ? ' \u00b7 ' + it.loc : '') : it.loc].filter(Boolean).join(' \u00b7 ');
    info.appendChild(title);
    info.appendChild(meta);
    if (it.barcode) {
      const bc = document.createElement('div');
      bc.className = 'pdf-meta';
      bc.textContent = 'EAN-13 ' + it.barcode;
      info.appendChild(bc);
    }
    const actions = document.createElement('div');
    actions.className = 'row';
    if (!it.barcode) {
      const btn = document.createElement('button');
      btn.className = 'btn btn-secondary';
      btn.textContent = '\ud83c\udff7 Codice a barre';
      btn.addEventListener('click', () => assignBarcode(it.id));
      actions.appendChild(btn);
    }
    const del = document.createElement('button');
    del.className = 'remove';
    del.textContent = '\ud83d\uddd1';
    del.setAttribute('aria-label', 'Elimina ' + it.name);
    del.addEventListener('click', () => deleteMagItem(it.id));
    actions.appendChild(del);
    li.appendChild(info);
    li.appendChild(actions);
    wrap.appendChild(li);
  }
}

function renderMagStock(items, moves) {
  const wrap = $('mag-stock-list');
  wrap.innerHTML = '';
  if (!items.length) {
    wrap.innerHTML = '<span class="empty-note">Le giacenze appariranno qui dopo il primo articolo.</span>';
    return;
  }
  const wh = activeWarehouse();
  for (const it of items) {
    const qty = stockQty(moves, it.id, wh);
    const reserved = reservedQty(magCache.reservations, it.id);
    const avail = qty - reserved;
    const stt = stockStatus(it, avail);
    const li = document.createElement('li');
    li.className = 'mov-row';
    const info = document.createElement('div');
    info.className = 'mov-info';
    const title = document.createElement('div');
    title.className = 'pdf-name';
    title.textContent = (it.code ? it.code + ' \u2014 ' : '') + it.name;
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    meta.textContent = [fmtNum(qty, 2) + ' ' + (it.uom || 'pz') + ' in giacenza', reserved ? 'riservati ' + fmtNum(reserved, 2) + ' \u2192 disponibili ' + fmtNum(avail, 2) : '', it.loc ? 'ubicazione: ' + it.loc : '', magWarehouses().length > 1 ? 'totale tutti i magazzini: ' + fmtNum(stockQty(moves, it.id), 2) : ''].filter(Boolean).join(' \u00b7 ');
    info.appendChild(title);
    info.appendChild(meta);
    const badge = document.createElement('span');
    badge.className = 'stock-badge stock-' + stt.key;
    badge.textContent = stt.label;
    li.appendChild(info);
    li.appendChild(badge);
    wrap.appendChild(li);
  }
}

function renderMagWarehouses() {
  const sel = $('mag-warehouse');
  if (sel) {
    sel.innerHTML = '';
    for (const w of magWarehouses()) {
      const opt = document.createElement('option');
      opt.value = w;
      opt.textContent = w;
      if (w === activeWarehouse()) opt.selected = true;
      sel.appendChild(opt);
    }
  }
  const list = $('mag-warehouse-list');
  if (list) {
    list.innerHTML = '';
    for (const w of magWarehouses()) {
      const li = document.createElement('li');
      li.className = 'mov-row';
      const info = document.createElement('div');
      info.className = 'mov-info';
      const title = document.createElement('div');
      title.className = 'pdf-name';
      title.textContent = (w === activeWarehouse() ? '\u2b50 ' : '') + w;
      info.appendChild(title);
      const del = document.createElement('button');
      del.className = 'remove';
      del.textContent = '\ud83d\uddd1';
      del.setAttribute('aria-label', 'Rimuovi ' + w);
      del.addEventListener('click', () => removeMagWarehouse(w));
      li.appendChild(info);
      li.appendChild(del);
      list.appendChild(li);
    }
  }
}

function fillMagLabelSelect(items) {
  const sel = $('mag-label-item');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = '';
  const all = document.createElement('option');
  all.value = '';
  all.textContent = 'Tutti gli articoli con codice a barre';
  sel.appendChild(all);
  for (const it of items.filter((i) => i.barcode)) {
    const opt = document.createElement('option');
    opt.value = String(it.id);
    opt.textContent = (it.code ? it.code + ' \u2014 ' : '') + it.name;
    sel.appendChild(opt);
  }
  if (prev) sel.value = prev;
}

function renderMagMoves(moves, items) {
  const wrap = $('mag-moves-list');
  wrap.innerHTML = '';
  const sorted = moves.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.id - a.id));
  if (!sorted.length) {
    wrap.innerHTML = '<span class="empty-note">Nessun movimento registrato.</span>';
    return;
  }
  for (const m of sorted) {
    const it = items.find((i) => i.id === m.itemId) || { name: '?' };
    const li = document.createElement('li');
    li.className = 'mov-row';
    const info = document.createElement('div');
    info.className = 'mov-info';
    const title = document.createElement('div');
    title.className = 'pdf-name';
    const glyph = m.type === 'carico' ? '\u2b07' : m.type === 'scarico' ? '\u2b06' : '\u2291';
    const sign = m.type === 'carico' ? '+' : m.type === 'scarico' ? '\u2212' : (m.delta >= 0 ? '+' : '\u2212');
    title.textContent = glyph + ' ' + it.name + ' \u00b7 ' + sign + fmtNum(m.qty, 2) + ' ' + (it.uom || 'pz') + ' (' + m.type + ')';
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    meta.textContent = [m.date, m.warehouse, m.reason, m.ref ? 'rif. ' + m.ref : '', m.attach ? '\ud83d\udcce ' + m.attach.name : ''].filter(Boolean).join(' \u00b7 ');
    info.appendChild(title);
    info.appendChild(meta);
    const del = document.createElement('button');
    del.className = 'remove';
    del.textContent = '\ud83d\uddd1';
    del.setAttribute('aria-label', 'Elimina movimento');
    del.addEventListener('click', () => deleteMagMove(m.id));
    li.appendChild(info);
    li.appendChild(del);
    wrap.appendChild(li);
  }
}

/* ---------- DDT ---------- */

async function addMagDdtRow() {
  const st = $('mag-status-ddt');
  const itemId = Number($('mag-ddt-item').value);
  const qty = bpNum($('mag-ddt-qty').value);
  if (!itemId) { status(st, 'Seleziona un articolo per la riga.', 'err'); return; }
  const it = magCache.items.find((i) => i.id === itemId);
  if (!it) { status(st, 'Articolo non trovato.', 'err'); return; }
  if (!qty || qty <= 0) { status(st, 'Indica una quantit\u00e0 valida.', 'err'); return; }
  magRows.push({
    itemId,
    code: it.code,
    desc: it.name,
    uom: it.uom || 'pz',
    qty,
    price: it.price || 0,
    vat: it.vat || 0
  });
  $('mag-ddt-qty').value = '';
  renderMagDdtRows();
  status(st, '\u2705 Riga aggiunta (' + magRows.length + ' nel documento).', 'ok');
}

function renderMagDdtRows() {
  const wrap = $('mag-ddt-rows-list');
  wrap.innerHTML = '';
  if (!magRows.length) {
    wrap.innerHTML = '<span class="empty-note">Nessuna riga: seleziona articolo e quantit\u00e0, poi \u201cAggiungi riga\u201d.</span>';
    return;
  }
  magRows.forEach((r, i) => {
    const li = document.createElement('li');
    li.className = 'mov-row';
    const info = document.createElement('div');
    info.className = 'mov-info';
    const title = document.createElement('div');
    title.className = 'pdf-name';
    title.textContent = (r.code ? r.code + ' \u2014 ' : '') + r.desc + ' \u00d7 ' + fmtNum(r.qty, 2) + ' ' + r.uom;
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    const net = r.qty * r.price;
    meta.textContent = fmtEur(net) + ' + IVA ' + fmtNum(r.vat, 0) + '% \u2192 ' + fmtEur(net * (1 + r.vat / 100));
    info.appendChild(title);
    info.appendChild(meta);
    const del = document.createElement('button');
    del.className = 'remove';
    del.textContent = '\ud83d\uddd1';
    del.setAttribute('aria-label', 'Rimuovi riga');
    del.addEventListener('click', () => { magRows.splice(i, 1); renderMagDdtRows(); });
    li.appendChild(info);
    li.appendChild(del);
    wrap.appendChild(li);
  });
  const tot = ddtTotal(magRows);
  const t = document.createElement('li');
  t.className = 'mov-row';
  t.innerHTML = '<div class="mov-info"><div class="pdf-name">Totale documento</div><div class="pdf-meta">Netto ' + fmtEur(tot.net) + ' \u00b7 IVA ' + fmtEur(tot.vat) + ' \u00b7 <strong>' + fmtEur(tot.total) + '</strong></div></div>';
  wrap.appendChild(t);
}

async function createDdt() {
  const st = $('mag-status-ddt');
  const customer = $('mag-ddt-customer').value.trim();
  if (!customer) { status(st, 'Indica il destinatario del documento.', 'err'); return; }
  if (!magRows.length) { status(st, 'Aggiungi almeno una riga al documento.', 'err'); return; }
  const s = magSaveSettings();
  const number = formatDdtNumber(s.ddtNext || 1);
  const rec = {
    number,
    warehouse: activeWarehouse(),
    date: $('mag-ddt-date').value || new Date().toISOString().slice(0, 10),
    customer,
    customerPiva: $('mag-ddt-piva').value.trim(),
    customerAddr: $('mag-ddt-addr').value.trim(),
    cause: $('mag-ddt-cause').value,
    aspect: $('mag-ddt-aspect').value.trim() || 'A vista',
    pkgs: $('mag-ddt-pkgs').value.trim(),
    rows: magRows.slice(),
    notes: $('mag-ddt-notes').value.trim()
  };
  await ddtAdd(rec);
  if ($('mag-ddt-stock').checked) {
    for (const r of rec.rows) {
      await smAdd({ date: rec.date, itemId: r.itemId, type: 'scarico', qty: r.qty, reason: 'DDT ' + number, ref: rec.customer });
    }
  }
  if ($('mag-ddt-contab').checked) {
    const tot = ddtTotal(rec.rows);
    if (tot.total > 0) {
      await movAdd({ date: rec.date, kind: 'in', category: 'Vendite', amount: tot.total, vatPct: 22, desc: 'DDT n. ' + number + ' \u2014 ' + rec.customer });
    }
  }
  const next = (s.ddtNext || 1) + 1;
  localStorage.setItem(MAG_KEY, JSON.stringify(Object.assign({}, s, { ddtNext: next })));
  magDdt = rec;
  magRows = [];
  $('mag-ddt-customer').value = '';
  $('mag-ddt-piva').value = '';
  $('mag-ddt-addr').value = '';
  $('mag-ddt-pkgs').value = '';
  $('mag-ddt-notes').value = '';
  $('mag-ddt-number').value = formatDdtNumber(next);
  $('card-mag-email').classList.remove('hidden');
  $('mag-email-subject').value = 'DDT n. ' + number + ' \u2014 ' + (s.company || '') ;
  status(st, '\u2705 DDT ' + number + ' creato' + ($('mag-ddt-stock').checked ? ', scaricato da magazzino' : '') + ($('mag-ddt-contab').checked ? ' e registrato in prima nota' : '') + '. Ora puoi generare il PDF e inviarlo.', 'ok');
  await renderMagazzino();
}

/* ---------- PDF DDT ---------- */

async function generateDdtPdf(ddt) {
  await loadPdfLib();
  const lib = window.PDFLib;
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
  line('DOCUMENTO DI TRASPORTO', M, H - 62, 20, bold, lib.rgb(1, 1, 1));
  line('D.P.R. 472/96 \u2014 art. 6, co. 1 e art. 4, co. 4', M, H - 84, 12, font, lib.rgb(0.85, 0.86, 0.97));
  line(sanitizePdfText(ddt.number), W - M - bold.widthOfTextAtSize(ddt.number, 16), H - 100, 16, bold, lib.rgb(0.831, 0.757, 0.42));
  const dateIt = ddt.date.split('-').reverse().join('/');
  line('Data: ' + dateIt, W - M - font.widthOfTextAtSize('Data: ' + dateIt, 10), H - 116, 10, font, lib.rgb(0.7, 0.72, 0.85));
  y = H - 165;
  need(90);
  line('MITTENTE', M, y, 11, bold, indigoDark);
  y -= 14;
  for (const ln of [s.company || '', s.piva ? 'P.IVA ' + s.piva : '']) {
    if (!ln) continue;
    line(sanitizePdfText(ln), M, y, 9.5, font, dark);
    y -= 12;
  }
  line('DESTINATARIO', M + 300, H - 165, 11, bold, indigoDark);
  let dy = H - 179;
  for (const ln of [ddt.customer, ddt.customerAddr || '', ddt.customerPiva ? 'P.IVA ' + ddt.customerPiva : '']) {
    if (!ln) continue;
    line(sanitizePdfText(ln), M + 300, dy, 9.5, font, dark);
    dy -= 12;
  }
  if (dy < y) y = dy;
  y -= 8;
  need(110);
  const infoRows = [
    ['Causale del trasporto', ddt.cause],
    ['Aspetto dei beni', ddt.aspect],
    ['Numero colli', ddt.pkgs || '1'],
    ['Trasporto a mezzo', 'Mittente']
  ];
  for (const [k, v] of infoRows) {
    line(k, M, y, 9, font, grey);
    line(sanitizePdfText(String(v)), M + 150, y, 9, bold, dark);
    page.drawLine({ start: { x: M, y: y - 4 }, end: { x: W - M, y: y - 4 }, thickness: 0.4, color: lib.rgb(0.88, 0.88, 0.92) });
    y -= 16;
  }
  y -= 6;
  need(120);
  line('Descrizione dei beni', M, y, 13, bold, indigoDark);
  y -= 14;
  const cols = [
    { h: 'Codice', w: 70 }, { h: 'Descrizione', w: 210 }, { h: 'UM', w: 40 }, { h: 'Q.t\u00e0', w: 55 }, { h: 'Prezzo', w: 65 }, { h: 'IVA', w: 45 }, { h: 'Totale', w: 70 }
  ];
  const sum = cols.reduce((acc, c) => acc + c.w, 0);
  cols.forEach((c) => { c.w = c.w * (W - M * 2) / sum; });
  const cell = (c, text, yy, f, color, alignRight) => {
    const tw = f.widthOfTextAtSize(text, 7.5);
    line(text, alignRight ? c.x + c.w - 5 - tw : c.x + 5, yy, 7.5, f, color);
  };
  const drawTableHead = () => {
    page.drawRectangle({ x: M, y: y - 15, width: W - M * 2, height: 15, color: indigoDark });
    let cx = M;
    for (const c of cols) { c.x = cx; cell(c, c.h, y - 10, bold, lib.rgb(1, 1, 1), c.h !== 'Descrizione'); cx += c.w; }
    y -= 15;
  };
  drawTableHead();
  ddt.rows.forEach((r, i) => {
    if (y < M + 60) { newPage(); drawTableHead(); }
    if (i % 2 === 0) page.drawRectangle({ x: M, y: y - 13, width: W - M * 2, height: 13, color: lib.rgb(0.95, 0.95, 0.98) });
    const vals = [sanitizePdfText(r.code || ''), sanitizePdfText(r.desc), r.uom, fmtNum(r.qty, 2), fmtEur(r.price), fmtNum(r.vat, 0) + '%', fmtEur(r.qty * r.price * (1 + r.vat / 100))];
    cols.forEach((c, j) => cell(c, vals[j], y - 9, j === 1 ? font : j === 0 ? font : font, dark, j >= 3));
    y -= 13;
  });
  const tot = ddtTotal(ddt.rows);
  y -= 6;
  need(30);
  line('Totale documento', M, y, 10, bold, dark);
  const totStr = 'Netto ' + fmtEur(tot.net) + ' \u00b7 IVA ' + fmtEur(tot.vat) + ' \u00b7 ' + fmtEur(tot.total);
  line(totStr, W - M - bold.widthOfTextAtSize(totStr, 10), y, 10, bold, indigoDark);
  y -= 20;
  if (ddt.notes) {
    need(40);
    for (const ln of wrapPdfText(sanitizePdfText('Note: ' + ddt.notes), font, 9, W - M * 2)) {
      line(ln, M, y, 9, font, grey);
      y -= 12;
    }
    y -= 6;
  }
  need(90);
  line('Firma del mittente', M, y, 9, font, grey);
  line('Firma del vettore', M + 180, y, 9, font, grey);
  line('Firma del destinatario', M + 360, y, 9, font, grey);
  page.drawLine({ start: { x: M, y: y - 24 }, end: { x: M + 120, y: y - 24 }, thickness: 0.5, color: grey });
  page.drawLine({ start: { x: M + 180, y: y - 24 }, end: { x: M + 300, y: y - 24 }, thickness: 0.5, color: grey });
  page.drawLine({ start: { x: M + 360, y: y - 24 }, end: { x: W - M, y: y - 24 }, thickness: 0.5, color: grey });
  y -= 44;
  page.drawRectangle({ x: M, y: y - 46, width: W - M * 2, height: 50, color: lib.rgb(0.97, 0.95, 0.88), borderColor: gold, borderWidth: 0.8 });
  line('Nota di metodo', M + 10, y - 8, 9, bold, lib.rgb(0.6, 0.47, 0.09));
  const disclaimer = wrapPdfText('Documento redatto ai sensi del D.P.R. 472/96. La copia digitale compilata in app ha valore di bozza operativa: ai fini fiscali e doganali fai riferimento alle procedure del tuo commercialista e alla conservazione dei documenti originali.', font, 8, W - M * 2 - 20);
  let ny = y - 22;
  for (const ln of disclaimer) { line(ln, M + 10, ny, 8, font, lib.rgb(0.35, 0.32, 0.2)); ny -= 11; }
  const bytes = await doc.save();
  const hash = await sha256Hex(bytes);
  const name = ddt.number + '-' + (ddt.customer || 'cliente').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) + '-' + ddt.date + '.pdf';
  return { name, bytes, hash, notes: 'DDT ' + ddt.number + ' - ' + ddt.customer + ' - ' + ddt.rows.length + ' righe - totale ' + fmtEur(tot.total) };
}

/* ---------- invio / download ---------- */

async function sendDdt() {
  if (!magDdt) { status($('mag-send-status'), 'Crea prima il DDT.', 'err'); return; }
  const to = $('mag-email-to').value.trim();
  const subject = $('mag-email-subject').value.trim() || 'DDT n. ' + magDdt.number;
  const body = $('mag-email-body').value;
  const st = $('mag-send-status');
  if (!to) { status(st, 'Inserisci il destinatario.', 'err'); return; }
  if (!apiBase()) { status(st, 'Nessun server di invio configurato (vedi Impostazioni).', 'err'); return; }
  $('btn-mag-ddt-send').disabled = true;
  showLoader('Genero il DDT in PDF\u2026');
  try {
    const rep = await generateDdtPdf(magDdt);
    const hashNotes = [];
    let ots = null;
    if (state.settings.otsEnabled !== false) {
      setLoaderText('Certificazione su blockchain (OpenTimestamps)\u2026');
      ots = await otsStamp(rep.hash);
      hashNotes.push(rep.name + ' - SHA-256 ' + rep.hash + (ots ? ' - proof OpenTimestamps allegata (.ots), ancoraggio Bitcoin entro ore.' : ' - proof non disponibile, hash registrato in questa email.'));
    }
    const runId = await archiveAdd({
      project: 'Magazzino DDT ' + (magSettings().company || ''),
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
      await archivePut({ id: runId, project: 'Magazzino DDT ' + (magSettings().company || ''), date: new Date().toISOString(), files: [{ name: rep.name, bytes: rep.bytes }], sent: true });
      status(st, '\u2705 DDT inviato a ' + to + ' e salvato nell\u2019archivio.', 'ok');
      renderArchive();
    } else {
      throw new Error(r.data.error || (r.status ? 'Errore del server (' + r.status + ')' : 'Server non raggiungibile'));
    }
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
  $('btn-mag-ddt-send').disabled = false;
}

async function downloadDdt() {
  if (!magDdt) { status($('mag-send-status'), 'Crea prima il DDT.', 'err'); return; }
  showLoader('Genero il DDT in PDF\u2026');
  try {
    const rep = await generateDdtPdf(magDdt);
    hideLoader();
    const url = URL.createObjectURL(new Blob([rep.bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = rep.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (err) {
    hideLoader();
    status($('mag-send-status'), '\u274c Errore nella generazione: ' + err.message, 'err');
  }
}

async function deleteMagDdt(id) {
  await ddtDelete(id);
  await renderMagazzino();
}

function renderMagDdtList(ddts) {
  const wrap = $('mag-ddt-list');
  wrap.innerHTML = '';
  const sorted = ddts.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.id - a.id));
  if (!sorted.length) {
    wrap.innerHTML = '<span class="empty-note">Nessun DDT creato: compila il modulo qui sopra.</span>';
    return;
  }
  for (const d of sorted) {
    const li = document.createElement('li');
    li.className = 'mov-row';
    const info = document.createElement('div');
    info.className = 'mov-info';
    const title = document.createElement('div');
    title.className = 'pdf-name';
    title.textContent = d.number + ' \u00b7 ' + d.customer;
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    const tot = ddtTotal(d.rows);
    meta.textContent = [d.date, d.cause, d.rows.length + ' righe', fmtEur(tot.total), d.pkgs ? d.pkgs + ' colli' : ''].filter(Boolean).join(' \u00b7 ');
    info.appendChild(title);
    info.appendChild(meta);
    const del = document.createElement('button');
    del.className = 'remove';
    del.textContent = '\ud83d\uddd1';
    del.setAttribute('aria-label', 'Elimina ' + d.number);
    del.addEventListener('click', () => deleteMagDdt(d.id));
    li.appendChild(info);
    li.appendChild(del);
    wrap.appendChild(li);
  }
}

function renderMagMovType() {
  const type = $('mag-mov-type').value;
  const qtyLabel = $('mag-mov-qty-label');
  if (qtyLabel) {
    const span = qtyLabel.childNodes[0];
    span.textContent = type === 'inventario' ? 'Quantit\u00e0 conteggiata\n            ' : 'Quantit\u00e0\n            ';
  }
  const showCost = type === 'carico';
  $('mag-mov-unitcost').closest('label').classList.toggle('hidden', !showCost);
  $('mag-mov-contab').closest('label').classList.toggle('hidden', !showCost);
}

/* ---------- codici a barre ---------- */

async function loadBarcode() {
  if (window.JsBarcode) return window.JsBarcode;
  await loadScript(JSBARCODE_ALL_URL);
  return window.JsBarcode;
}

async function barcodePng(code, format) {
  const JsBarcode = await loadBarcode();
  const canvas = document.createElement('canvas');
  JsBarcode(canvas, code, { format: format || 'EAN13', width: 2, height: 50, displayValue: true, fontSize: 14, margin: 4 });
  return canvas.toDataURL('image/png');
}

/* ---------- scanner da fotocamera ---------- */

let scanStream = null;
let scanTimer = null;
let scanReader = null;
let scanBusy = false;
let scanPending = null;

async function startMagScan() {
  const st = $('mag-status-scan');
  const video = $('mag-scan-video');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { status(st, '\u274c Fotocamera non disponibile su questo browser/dispositivo.', 'err'); return; }
  if (scanStream) return;
  try {
    showLoader('Attivo la fotocamera\u2026');
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    video.srcObject = scanStream;
    await video.play();
    video.classList.remove('hidden');
    $('btn-mag-scan-stop').classList.remove('hidden');
    $('btn-mag-scan-start').classList.add('hidden');
    hideLoader();
    status(st, '\ud83d\udcf7 Fotocamera attiva: inquadra il codice a barre (EAN-13 articolo o LOC: scaffale).', 'ok');
    if ('BarcodeDetector' in window) {
      const det = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'code_128', 'qr_code'] });
      scanTimer = setInterval(async () => {
        if (scanBusy) return;
        try {
          const codes = await det.detect(video);
          if (codes.length) { scanBusy = true; await handleScannedValue(codes[0].rawValue); scanBusy = false; }
        } catch (_) { scanBusy = false; }
      }, 400);
    } else {
      await loadScript(ZXING_URL);
      const ZX = window.ZXing;
      scanReader = new ZX.BrowserMultiFormatReader();
      scanReader.decodeFromVideoElement(video, (result) => {
        if (result && !scanBusy) { scanBusy = true; handleScannedValue(result.getText()).then(() => { scanBusy = false; }).catch(() => { scanBusy = false; }); }
      });
    }
  } catch (err) {
    hideLoader();
    stopMagScan();
    status(st, '\u274c Impossibile accedere alla fotocamera: ' + err.message, 'err');
  }
}

function stopMagScan() {
  if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
  if (scanReader) { try { scanReader.reset(); } catch (_) {} scanReader = null; }
  if (scanStream) { for (const t of scanStream.getTracks()) t.stop(); scanStream = null; }
  const video = $('mag-scan-video');
  if (video) { video.srcObject = null; video.classList.add('hidden'); }
  const stop = $('btn-mag-scan-stop');
  const start = $('btn-mag-scan-start');
  if (stop) stop.classList.add('hidden');
  if (start) start.classList.remove('hidden');
}

function showScanPending(text, meta) {
  const wrap = $('mag-scan-result');
  wrap.innerHTML = '';
  const li = document.createElement('li');
  li.className = 'mov-row';
  const info = document.createElement('div');
  info.className = 'mov-info';
  const title = document.createElement('div');
  title.className = 'pdf-name';
  title.textContent = text;
  const m = document.createElement('div');
  m.className = 'pdf-meta';
  m.textContent = meta;
  info.appendChild(title);
  info.appendChild(m);
  li.appendChild(info);
  wrap.appendChild(li);
}

async function handleScannedValue(value) {
  const st = $('mag-status-scan');
  const mode = $('mag-scan-mode').value;
  const parsed = parseScannedCode(value, magCache.items);
  if (parsed.kind === 'empty') return;
  if (parsed.kind === 'unknown') {
    showScanPending('Codice non riconosciuto: ' + parsed.value, 'Nessun articolo con questo codice a barre e non \u00e8 un\u2019etichetta scaffale (LOC:...).');
    return;
  }
  if (mode === 'posiziona') {
    if (!scanPending) {
      if (parsed.kind === 'shelf') { status(st, 'Inquadra prima l\u2019etichetta dell\u2019articolo, poi quella dello scaffale.', 'err'); return; }
      scanPending = { item: parsed.item };
      showScanPending((parsed.item.code ? parsed.item.code + ' \u2014 ' : '') + parsed.item.name, 'Articolo riconosciuto \u00b7 ubicazione attuale: ' + (parsed.item.loc || 'non impostata') + ' \u00b7 ora inquadra l\u2019etichetta dello scaffale (LOC:...)');
      status(st, '', 'ok');
      return;
    }
    if (parsed.kind === 'item') {
      scanPending = { item: parsed.item };
      showScanPending((parsed.item.code ? parsed.item.code + ' \u2014 ' : '') + parsed.item.name, 'Articolo riconosciuto \u00b7 ubicazione attuale: ' + (parsed.item.loc || 'non impostata') + ' \u00b7 ora inquadra l\u2019etichetta dello scaffale (LOC:...)');
      return;
    }
    const it = scanPending.item;
    it.loc = parsed.loc;
    await itemPut(it);
    scanPending = null;
    showScanPending('\ud83d\udccd ' + it.name + ' \u2192 ' + parsed.loc, 'Posizionamento aggiornato in magazzino ' + (it.warehouse || activeWarehouse()) + '.');
    status(st, '\u2705 Ubicazione di ' + it.name + ' aggiornata a ' + parsed.loc + '.', 'ok');
    await renderMagazzino();
    return;
  }
  if (parsed.kind === 'shelf') { status(st, 'In modalit\u00e0 scarico serve il codice a barre dell\u2019articolo (la foto \u00e8 un\u2019etichetta scaffale).', 'err'); return; }
  scanPending = { item: parsed.item };
  const qty = stockQty(magCache.moves, parsed.item.id, activeWarehouse());
  const avail = qty - reservedQty(magCache.reservations, parsed.item.id);
  showScanPending((parsed.item.code ? parsed.item.code + ' \u2014 ' : '') + parsed.item.name, 'Articolo riconosciuto \u00b7 disponibili ' + fmtNum(Math.max(0, avail), 2) + ' ' + (parsed.item.uom || 'pz') + ' \u00b7 indica la quantit\u00e0 e registra lo scarico.');
  const apply = $('btn-mag-scan-apply');
  apply.classList.remove('hidden');
  status(st, '', 'ok');
}

async function applyMagScan() {
  const st = $('mag-status-scan');
  if (!scanPending || !scanPending.item) { status(st, 'Inquadra prima il codice a barre di un articolo.', 'err'); return; }
  const item = scanPending.item;
  const qty = bpNum($('mag-scan-qty').value);
  if (!qty || qty < 0) { status(st, 'Indica una quantit\u00e0 valida.', 'err'); return; }
  const wh = activeWarehouse();
  const date = new Date().toISOString().slice(0, 10);
  const avail = stockQty(magCache.moves, item.id, wh) - reservedQty(magCache.reservations, item.id);
  if (qty > avail && !confirm('La quantit\u00e0 supera la disponibilit\u00e0 (' + fmtNum(avail, 2) + ' ' + (item.uom || 'pz') + '). Registrare comunque lo scarico?')) return;
  showLoader('Registro lo scarico da scan\u2026');
  try {
    const res = (magCache.reservations || []).filter((r) => r.itemId === item.id && r.state !== 'evasa').sort((a, b) => (a.date < b.date ? -1 : 1))[0];
    if (res && res.qty <= qty) {
      await smAdd({ date, itemId: item.id, type: 'scarico', warehouse: wh, qty: res.qty, reason: 'Scan fotocamera \u2014 evasione riserva' + (res.customer ? ' ' + res.customer : ''), ref: res.ref || '' });
      await resDelete(res.id);
      if (qty > res.qty) await smAdd({ date, itemId: item.id, type: 'scarico', warehouse: wh, qty: qty - res.qty, reason: 'Scan fotocamera', ref: '' });
    } else {
      await smAdd({ date, itemId: item.id, type: 'scarico', warehouse: wh, qty, reason: 'Scan fotocamera', ref: '' });
    }
    scanPending = null;
    $('mag-scan-qty').value = '';
    $('btn-mag-scan-apply').classList.add('hidden');
    $('mag-scan-result').innerHTML = '';
    hideLoader();
    status(st, '\u2705 Scarico registrato: ' + fmtNum(qty, 2) + ' ' + (item.uom || 'pz') + ' di ' + item.name + ' da ' + wh + '.', 'ok');
    await renderMagazzino();
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

/* ---------- import fattura fornitore ---------- */

async function handleMagInvoiceImport(file) {
  const st = $('mag-status-import');
  if (!file) return;
  showLoader('Leggo la fattura\u2026');
  try {
    const xml = await file.text();
    const inv = parseFatturaPA(xml);
    if (!inv.lines || !inv.lines.length) throw new Error('La fattura non contiene righe di dettaglio');
    magInvoice = { supplier: inv.supplier, number: inv.number, date: inv.date, total: inv.total, vatPct: inv.vatPct, lines: inv.lines };
    hideLoader();
    status(st, '\u2705 Fattura ' + inv.number + ' di ' + inv.supplier + ': ' + inv.lines.length + ' righe lette. Seleziona le righe da caricare a magazzino.', 'ok');
    renderMagImportPreview();
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

function renderMagImportPreview() {
  const wrap = $('mag-import-list');
  if (!wrap) return;
  wrap.innerHTML = '';
  if (!magInvoice) {
    wrap.innerHTML = '<span class="empty-note">Nessuna fattura caricata: importa un XML FatturaPA.</span>';
    return;
  }
  const head = document.createElement('li');
  head.className = 'mov-row';
  head.innerHTML = '<div class="mov-info"><div class="pdf-name">Fattura n. ' + magInvoice.number + ' \u2014 ' + magInvoice.supplier + '</div><div class="pdf-meta">' + (magInvoice.date || '') + ' \u00b7 totale ' + fmtEur(magInvoice.total) + '</div></div>';
  wrap.appendChild(head);
  magInvoice.lines.forEach((ln, i) => {
    const li = document.createElement('li');
    li.className = 'mov-row';
    const lab = document.createElement('label');
    lab.className = 'check-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.dataset.line = String(i);
    lab.appendChild(cb);
    const span = document.createElement('span');
    span.textContent = ln.desc + ' \u00d7 ' + fmtNum(ln.qty, 2) + ' @ ' + fmtEur(ln.unitPrice);
    lab.appendChild(span);
    li.appendChild(lab);
    wrap.appendChild(li);
  });
  $('btn-mag-import-register').classList.remove('hidden');
}

async function findOrCreateInvoiceItem(ln, wh) {
  let it = magCache.items.find((i) => (ln.desc && i.name.toLowerCase() === ln.desc.toLowerCase()) || (i.code && i.code.toLowerCase() === ln.desc.toLowerCase()));
  if (it) return { it, created: false };
  const id = await itemAdd({ code: '', name: ln.desc || 'Articolo da fattura', cat: '', uom: 'pz', cost: ln.unitPrice || 0, price: 0, vat: ln.vat || magInvoice.vatPct || 22, min: 0, loc: '', supplier: magInvoice.supplier || '', supplierEmail: '', warehouse: wh });
  it = { id, code: '', name: ln.desc || 'Articolo da fattura', uom: 'pz', cost: ln.unitPrice || 0, price: 0, vat: ln.vat || magInvoice.vatPct || 22, min: 0, loc: '', supplier: magInvoice.supplier || '', supplierEmail: '', warehouse: wh };
  it.barcode = genEan13(id);
  await itemPut(it);
  return { it, created: true };
}

async function registerInvoiceLines() {
  const st = $('mag-status-import');
  if (!magInvoice) { status(st, 'Importa prima una fattura.', 'err'); return; }
  const mode = $('mag-import-mode').value;
  const boxes = Array.from($('mag-import-list').querySelectorAll('input[type=checkbox][data-line]')).filter((c) => c.checked);
  if (!boxes.length) { status(st, 'Seleziona almeno una riga.', 'err'); return; }
  const wh = activeWarehouse();
  const date = magInvoice.date || new Date().toISOString().slice(0, 10);
  showLoader(mode === 'riserva' ? 'Registro la riserva del materiale\u2026' : mode === 'scarico' ? 'Registro lo scarico da magazzino\u2026' : 'Registro il carico a magazzino\u2026');
  try {
    let nNew = 0, nMissing = 0, nDone = 0;
    for (const cb of boxes) {
      const ln = magInvoice.lines[Number(cb.dataset.line)];
      if (mode === 'scarico') {
        const it = magCache.items.find((i) => (ln.desc && i.name.toLowerCase() === ln.desc.toLowerCase()) || (i.code && i.code.toLowerCase() === ln.desc.toLowerCase()));
        if (!it) { nMissing++; continue; }
        await smAdd({ date, itemId: it.id, type: 'scarico', warehouse: wh, qty: ln.qty || 1, reason: 'Fattura in uscita n. ' + magInvoice.number, ref: magInvoice.supplier });
        nDone++;
      } else if (mode === 'riserva') {
        const { it, created } = await findOrCreateInvoiceItem(ln, wh);
        if (created) nNew++;
        await resAdd({ itemId: it.id, qty: ln.qty || 1, customer: magInvoice.supplier || '', ref: 'Preventivo/fattura n. ' + magInvoice.number, date, warehouse: wh, state: 'attiva' });
        nDone++;
      } else {
        const { it, created } = await findOrCreateInvoiceItem(ln, wh);
        if (created) nNew++;
        await smAdd({ date, itemId: it.id, type: 'carico', warehouse: wh, qty: ln.qty || 1, unitCost: ln.unitPrice || it.cost || 0, reason: 'Fattura n. ' + magInvoice.number, ref: magInvoice.supplier, supplier: magInvoice.supplier });
        nDone++;
      }
    }
    if ($('mag-import-contab').checked && mode !== 'riserva') {
      await movAdd({ date, kind: mode === 'scarico' ? 'in' : 'out', category: mode === 'scarico' ? 'Vendite' : 'Materia prima', amount: magInvoice.total, vatPct: magInvoice.vatPct || 22, desc: (mode === 'scarico' ? 'Fattura in uscita' : 'Fattura') + ' n. ' + magInvoice.number + ' \u2014 ' + magInvoice.supplier });
    }
    magInvoice = null;
    hideLoader();
    const label = mode === 'riserva' ? 'Riserve registrate' : mode === 'scarico' ? 'Scarico registrato' : 'Carico registrato';
    const extra = mode === 'scarico' && nMissing ? ' \u2014 ' + nMissing + ' righe senza articolo corrispondente (crea l\u2019articolo e riprova)' : '';
    status(st, '\u2705 ' + label + ' (' + (nNew ? nNew + ' articoli nuovi, ' : '') + nDone + ' righe) nel magazzino \u201c' + wh + '\u201d' + (mode !== 'riserva' && $('mag-import-contab').checked ? ' e in prima nota.' : '.') + extra, 'ok');
    await renderMagazzino();
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

/* ---------- riserve (preventivi) ---------- */

async function addMagReservation() {
  const st = $('mag-status-res');
  const itemId = Number($('mag-res-item').value);
  const qty = bpNum($('mag-res-qty').value);
  const customer = $('mag-res-customer').value.trim();
  if (!itemId) { status(st, 'Seleziona un articolo.', 'err'); return; }
  if (!qty || qty <= 0) { status(st, 'Indica una quantità valida.', 'err'); return; }
  const it = magCache.items.find((i) => i.id === itemId);
  const wh = activeWarehouse();
  const avail = stockQty(magCache.moves, itemId, wh) - reservedQty(magCache.reservations, itemId);
  if (qty > avail && !confirm('Disponibilità attuale ' + fmtNum(avail, 2) + ' ' + (it && it.uom || 'pz') + ': la riserva supera la disponibilità. Continuare?')) return;
  await resAdd({ itemId, qty, customer, ref: $('mag-res-ref').value.trim(), date: new Date().toISOString().slice(0, 10), warehouse: wh, state: 'attiva' });
  ['mag-res-qty', 'mag-res-customer', 'mag-res-ref'].forEach((id) => { $(id).value = ''; });
  status(st, '\u2705 Riserva registrata per ' + (it ? it.name : 'articolo') + '.', 'ok');
  await renderMagazzino();
}

async function fulfillReservation(id) {
  const r = magCache.reservations.find((x) => x.id === id);
  if (!r) return;
  await smAdd({ date: new Date().toISOString().slice(0, 10), itemId: r.itemId, type: 'scarico', warehouse: r.warehouse || activeWarehouse(), qty: r.qty, reason: 'Evasione riserva' + (r.ref ? ' ' + r.ref : ''), ref: r.customer });
  await resDelete(id);
  await renderMagazzino();
}

async function releaseReservation(id) {
  await resDelete(id);
  await renderMagazzino();
}

function renderMagReservations() {
  const wrap = $('mag-res-list');
  if (!wrap) return;
  wrap.innerHTML = '';
  const active = magCache.reservations.filter((r) => r.state !== 'evasa');
  if (!active.length) {
    wrap.innerHTML = '<span class="empty-note">Nessuna riserva attiva: registrala da qui o dall\u2019import preventivo.</span>';
    return;
  }
  for (const r of active) {
    const it = magCache.items.find((i) => i.id === r.itemId) || { name: '?' };
    const li = document.createElement('li');
    li.className = 'mov-row';
    const info = document.createElement('div');
    info.className = 'mov-info';
    const title = document.createElement('div');
    title.className = 'pdf-name';
    title.textContent = '\ud83d\udd10 ' + it.name + ' \u00d7 ' + fmtNum(r.qty, 2) + ' ' + (it.uom || 'pz');
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    meta.textContent = [r.customer, r.ref, r.date, r.warehouse].filter(Boolean).join(' \u00b7 ');
    info.appendChild(title);
    info.appendChild(meta);
    const actions = document.createElement('div');
    actions.className = 'row';
    const ok = document.createElement('button');
    ok.className = 'btn btn-secondary';
    ok.textContent = '\u2705 Evadi (scarico)';
    ok.addEventListener('click', () => fulfillReservation(r.id));
    actions.appendChild(ok);
    const del = document.createElement('button');
    del.className = 'remove';
    del.textContent = '\ud83d\uddd1';
    del.setAttribute('aria-label', 'Rilascia riserva');
    del.addEventListener('click', () => releaseReservation(r.id));
    actions.appendChild(del);
    li.appendChild(info);
    li.appendChild(actions);
    wrap.appendChild(li);
  }
}

/* ---------- etichette ---------- */

async function generateLabelsPdf() {
  const st = $('mag-status-labels');
  const kind = $('mag-label-kind').value;
  const sel = $('mag-label-item').value;
  const copies = Math.max(1, Math.min(200, bpNum($('mag-label-copies').value) || 1));
  const labels = [];
  if (kind === 'shelves') {
    const seen = {};
    for (const it of magCache.items) {
      const loc = (it.loc || '').trim();
      if (loc && !seen[loc]) {
        seen[loc] = true;
        labels.push({ title: loc, meta: 'Scaffale \u00b7 ' + (it.warehouse || activeWarehouse()), barcode: shelfBarcode(loc), format: 'CODE128', price: 0 });
      }
    }
  } else {
    const targets = sel ? magCache.items.filter((i) => i.id === Number(sel) && i.barcode) : magCache.items.filter((i) => i.barcode);
    for (const it of targets) labels.push({ title: it.name || it.code, meta: [it.code || '', it.loc || ''].filter(Boolean).join(' \u00b7 '), barcode: it.barcode, format: 'EAN13', price: it.price || 0 });
  }
  if (!labels.length) {
    status(st, kind === 'shelves' ? 'Nessuna ubicazione: imposta la posizione negli articoli.' : 'Nessun articolo con codice a barre.', 'err');
    return;
  }
  showLoader('Genero le etichette\u2026');
  try {
    await loadPdfLib();
    const lib = window.PDFLib;
    const doc = await lib.PDFDocument.create();
    const font = await doc.embedFont(lib.StandardFonts.Helvetica);
    const bold = await doc.embedFont(lib.StandardFonts.HelveticaBold);
    const indigoDark = lib.rgb(0.192, 0.18, 0.506);
    const dark = lib.rgb(0.12, 0.12, 0.2);
    const grey = lib.rgb(0.35, 0.37, 0.45);
    const pngs = {};
    for (const lb of labels) {
      if (!pngs[lb.barcode]) pngs[lb.barcode] = await doc.embedPng(await barcodePng(lb.barcode, lb.format));
    }
    const W = 595.28, H = 841.89;
    const cols = 3, rows = 8;
    const mx = 14, my = 14;
    const lw = (W - mx * 2) / cols, lh = (H - my * 2) / rows;
    let page = null;
    const total = labels.reduce((acc, lb) => acc + copies, 0);
    for (let n = 0; n < total; n++) {
      const pos = n % (cols * rows);
      if (pos === 0) {
        page = doc.addPage([W, H]);
        page.drawRectangle({ x: 0, y: H - 4, width: W, height: 4, color: lib.rgb(0.831, 0.686, 0.216) });
      }
      const lb = labels[Math.floor(n / copies) % labels.length];
      const col = pos % cols, row = Math.floor(pos / cols);
      const x = mx + col * lw, yTop = H - my - row * lh;
      page.drawRectangle({ x: x + 4, y: yTop - lh + 4, width: lw - 8, height: lh - 8, borderColor: lib.rgb(0.88, 0.88, 0.92), borderWidth: 0.5 });
      page.drawText(sanitizePdfText((lb.title || '').slice(0, 38)), { x: x + 10, y: yTop - 20, size: 9, font: bold, color: indigoDark });
      if (lb.meta) page.drawText(sanitizePdfText(lb.meta).slice(0, 60), { x: x + 10, y: yTop - 32, size: 7.5, font: font, color: grey });
      if (lb.price) page.drawText(fmtEur(lb.price), { x: x + lw - 52, y: yTop - 20, size: 9, font: bold, color: dark });
      const bw = 120, bh = 50;
      page.drawImage(pngs[lb.barcode], { x: x + (lw - bw) / 2, y: yTop - lh + 24, width: bw, height: bh });
    }
    const bytes = await doc.save();
    hideLoader();
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'etichette-' + kind + '-' + new Date().toISOString().slice(0, 10) + '.pdf';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    status(st, '\u2705 ' + total + ' etichette (' + labels.length + (kind === 'shelves' ? ' ubicazioni) pronte in A4, Code 128.' : ' articoli) pronte in A4, 3 \u00d7 8 per foglio.'), 'ok');
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

/* ---------- analisi prezzi & fornitori ---------- */

function renderMagPrices() {
  const wrap = $('mag-prices-list');
  if (!wrap) return;
  wrap.innerHTML = '';
  const rows = magCache.items
    .map((it) => ({ it, stats: priceStats(magCache.moves, it.id), sups: supplierPrices(magCache.moves, it.id) }))
    .filter((r) => r.stats);
  if (!rows.length) {
    wrap.innerHTML = '<span class="empty-note">Analisi disponibili quando registri carichi con costo unitario (manuali o da fattura fornitore).</span>';
    return;
  }
  for (const r of rows) {
    const s = r.stats;
    const li = document.createElement('li');
    li.className = 'mov-row';
    const info = document.createElement('div');
    info.className = 'mov-info';
    const title = document.createElement('div');
    title.className = 'pdf-name';
    title.textContent = (r.it.code ? r.it.code + ' \u2014 ' : '') + r.it.name;
    const trend = s.last > s.first ? '\ud83d\udd34 in aumento' : s.last < s.first ? '\ud83d\udfe2 in calo' : '\u26aa stabile';
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    meta.textContent = 'ultimo costo ' + fmtEur(s.last) + ' \u00b7 medio ' + fmtEur(s.avg) + ' \u00b7 min\u2013max ' + fmtEur(s.min) + '\u2013' + fmtEur(s.max) + ' (' + s.count + ' acquisti) \u00b7 ' + trend;
    info.appendChild(title);
    info.appendChild(meta);
    if (r.sups.length > 1) {
      const best = r.sups[0];
      for (const sp of r.sups) {
        const line = document.createElement('div');
        line.className = 'pdf-meta';
        const star = sp === best ? '\u2b50 ' : '';
        const delta = sp !== best && best.avg ? ' (+' + fmtNum(((sp.avg - best.avg) / best.avg) * 100, 1) + '% vs migliore)' : '';
        line.textContent = star + sp.supplier + ': medio ' + fmtEur(sp.avg) + ' \u00b7 ultimo ' + fmtEur(sp.last) + ' (' + sp.count + ' carichi)' + delta;
        info.appendChild(line);
      }
    }
    const row = document.createElement('div');
    row.className = 'row';
    const lbl = document.createElement('label');
    lbl.textContent = 'Prezzo di mercato \u20ac ';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.inputMode = 'decimal';
    inp.placeholder = 'Es. 9,90';
    if (r.it.marketPrice) inp.value = fmtNum(r.it.marketPrice, 2);
    inp.addEventListener('change', async () => {
      const v = bpNum(inp.value);
      r.it.marketPrice = v > 0 ? v : undefined;
      await itemPut(r.it);
      renderMagPrices();
    });
    lbl.appendChild(inp);
    row.appendChild(lbl);
    const gap = marketGap(s, r.it.marketPrice);
    if (gap !== null) {
      const badge = document.createElement('span');
      badge.className = 'stock-badge ' + (gap > 0.02 ? 'stock-out' : gap < -0.02 ? 'stock-ok' : 'stock-low');
      badge.textContent = gap > 0.02 ? '\ud83d\udd34 sopra mercato +' + fmtNum(gap * 100, 1) + '%' : gap < -0.02 ? '\ud83d\udfe2 sotto mercato ' + fmtNum(gap * 100, 1) + '%' : '\ud83d\udfe1 in linea col mercato';
      row.appendChild(badge);
    }
    info.appendChild(row);
    li.appendChild(info);
    wrap.appendChild(li);
  }
}

/* ---------- margini ---------- */

function renderMagMargins() {
  const wrap = $('mag-margins-list');
  if (!wrap) return;
  wrap.innerHTML = '';
  const rows = marginStats(magCache.items);
  if (!rows.length) {
    wrap.innerHTML = '<span class="empty-note">Servono articoli con prezzo di vendita per calcolare i margini.</span>';
    return;
  }
  for (const cm of categoryMargins(magCache.items)) {
    const li = document.createElement('li');
    li.className = 'mov-row';
    const info = document.createElement('div');
    info.className = 'mov-info';
    const title = document.createElement('div');
    title.className = 'pdf-name';
    title.textContent = '\ud83d\udcd8 ' + cm.cat + ' (categoria)';
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    meta.textContent = 'margine ' + fmtEur(cm.margin) + ' \u00b7 ' + fmtNum(cm.marginPct, 1) + '% su base listino';
    info.appendChild(title);
    info.appendChild(meta);
    li.appendChild(info);
    wrap.appendChild(li);
  }
  const badgeFor = { loss: ['stock-out', '\ud83d\udd34 in perdita'], thin: ['stock-low', '\ud83d\udfe1 margine sottile'], ok: ['stock-ok', '\ud83d\udfe2 margine sano'] };
  for (const m of rows) {
    const li = document.createElement('li');
    li.className = 'mov-row';
    const info = document.createElement('div');
    info.className = 'mov-info';
    const title = document.createElement('div');
    title.className = 'pdf-name';
    title.textContent = (m.item.code ? m.item.code + ' \u2014 ' : '') + m.item.name;
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    meta.textContent = 'costo ' + fmtEur(m.cost) + ' \u00b7 prezzo ' + fmtEur(m.item.price) + ' \u00b7 margine ' + fmtEur(m.margin) + ' (' + fmtNum(m.marginPct, 1) + '%)';
    info.appendChild(title);
    info.appendChild(meta);
    li.appendChild(info);
    const b = badgeFor[m.hint];
    const badge = document.createElement('span');
    badge.className = 'stock-badge ' + b[0];
    badge.textContent = b[1];
    li.appendChild(badge);
    wrap.appendChild(li);
  }
}

async function generateMarginsPdf() {
  await loadPdfLib();
  const lib = window.PDFLib;
  const items = marginStats(magCache.items);
  if (!items.length) throw new Error('Nessun articolo con prezzo di vendita: impossibile calcolare i margini.');
  const cats = categoryMargins(magCache.items);
  const s = magSettings();
  const W = 595.28, H = 841.89, M = 48;
  const doc = await lib.PDFDocument.create();
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  const bold = await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const indigoDark = lib.rgb(0.192, 0.18, 0.506);
  const gold = lib.rgb(0.831, 0.686, 0.216);
  const dark = lib.rgb(0.12, 0.12, 0.2);
  const grey = lib.rgb(0.35, 0.37, 0.45);
  const page = doc.addPage([W, H]);
  const line = (text, x, yy, size, f, color) => page.drawText(text, { x, y: yy, size, font: f, color });
  page.drawRectangle({ x: 0, y: H - 110, width: W, height: 110, color: indigoDark });
  page.drawRectangle({ x: 0, y: H - 114, width: W, height: 4, color: gold });
  line('ANALISI MARGINI MATERIALE', M, H - 56, 20, bold, lib.rgb(1, 1, 1));
  line('Margini per articolo e categoria \u00b7 magazzino ' + activeWarehouse(), M, H - 78, 11, font, lib.rgb(0.85, 0.86, 0.97));
  const dateStr = new Date().toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
  line(dateStr, W - M - font.widthOfTextAtSize(dateStr, 10), H - 96, 10, font, lib.rgb(0.7, 0.72, 0.85));
  let y = H - 145;
  line(sanitizePdfText(s.company ? s.company + (s.piva ? ' \u00b7 P.IVA ' + s.piva : '') : 'Azienda non impostata'), M, y, 9.5, font, grey);
  y -= 26;
  line('Margini per categoria', M, y, 12, bold, indigoDark);
  y -= 14;
  const drawTable = (head, cols, rows2, fmts) => {
    const sum = cols.reduce((a, c) => a + c.w, 0);
    cols.forEach((c) => { c.w = c.w * (W - M * 2) / sum; });
    const cell = (c, text, yy, f, color, alignRight) => {
      const tw = f.widthOfTextAtSize(text, 7.5);
      line(text, alignRight ? c.x + c.w - 5 - tw : c.x + 5, yy, 7.5, f, color);
    };
    page.drawRectangle({ x: M, y: y - 15, width: W - M * 2, height: 15, color: indigoDark });
    let cx = M;
    for (const c of cols) { c.x = cx; cell(c, c.h, y - 10, bold, lib.rgb(1, 1, 1), c.h !== head[0]); cx += c.w; }
    y -= 15;
    for (let i = 0; i < rows2.length; i++) {
      if (i % 2 === 0) page.drawRectangle({ x: M, y: y - 13, width: W - M * 2, height: 13, color: lib.rgb(0.95, 0.95, 0.98) });
      cols.forEach((c, j) => cell(c, fmts[j](rows2[i]), y - 9, j === 0 ? bold : font, dark, j > 0));
      y -= 13;
    }
  };
  drawTable(
    'Categoria',
    [{ h: 'Categoria', w: 170 }, { h: 'Ricavo teorico', w: 85 }, { h: 'Costo', w: 80 }, { h: 'Margine', w: 85 }, { h: 'Margine %', w: 65 }],
    cats,
    [(r) => sanitizePdfText(r.cat), (r) => fmtEur(r.revenue), (r) => fmtEur(r.cost), (r) => fmtEur(r.margin), (r) => fmtNum(r.marginPct, 1) + '%']
  );
  y -= 24;
  line('Articoli (dal margine pi\u00f9 basso)', M, y, 12, bold, indigoDark);
  y -= 14;
  drawTable(
    'Articolo',
    [{ h: 'Articolo', w: 165 }, { h: 'Costo', w: 70 }, { h: 'Prezzo', w: 70 }, { h: 'Margine', w: 85 }, { h: 'Margine %', w: 65 }, { h: 'Esito', w: 55 }],
    items,
    [(r) => sanitizePdfText((r.item.code ? r.item.code + ' ' : '') + (r.item.name || '')), (r) => fmtEur(r.cost), (r) => fmtEur(r.item.price), (r) => fmtEur(r.margin), (r) => fmtNum(r.marginPct, 1) + '%', (r) => r.hint === 'loss' ? 'PERDITA' : r.hint === 'thin' ? 'SOTTILE' : 'OK']
  );
  y -= 20;
  page.drawRectangle({ x: M, y: y - 46, width: W - M * 2, height: 50, color: lib.rgb(0.97, 0.95, 0.88), borderColor: gold, borderWidth: 0.8 });
  line('Nota di metodo', M + 10, y - 8, 9, bold, lib.rgb(0.6, 0.47, 0.09));
  const note = wrapPdfText('Margine = prezzo di vendita \u2212 costo; margine % = margine / prezzo. Base listini anagrafici: gli articoli in perdita o con margine < 10% andrebbero riprezzati o rinegoziati col fornitore (vedi analisi prezzi).', font, 8, W - M * 2 - 20);
  let dy = y - 22;
  for (const ln of note) { line(ln, M + 10, dy, 8, font, lib.rgb(0.35, 0.32, 0.2)); dy -= 11; }
  const bytes = await doc.save();
  const hash = await sha256Hex(bytes);
  const name = 'Analisi-Margini-' + new Date().toISOString().slice(0, 10) + '.pdf';
  const totalMargin = items.reduce((a, m) => a + m.margin, 0);
  return { name, bytes, hash, body: 'Analisi margini magazzino: ' + items.length + ' articoli, ' + cats.length + ' categorie, margine complessivo ' + fmtEur(totalMargin) + '. Dettaglio nel PDF allegato.' };
}

async function sendMargins() {
  const st = $('mag-status-margins');
  const to = $('mag-margins-to').value.trim() || state.settings.recipient || '';
  if (!to) { status(st, 'Indica il destinatario del report (o imposta il destinatario predefinito nelle Impostazioni).', 'err'); return; }
  if (!apiBase()) { status(st, 'Nessun server di invio configurato (vedi Impostazioni).', 'err'); return; }
  showLoader('Genero l\u2019analisi margini\u2026');
  try {
    const rep = await generateMarginsPdf();
    let ots = null;
    if (state.settings.otsEnabled !== false) {
      setLoaderText('Certificazione su blockchain (OpenTimestamps)\u2026');
      ots = await otsStamp(rep.hash);
    }
    const project = 'Magazzino Analisi ' + (magSettings().company || '');
    const runId = await archiveAdd({ project, date: new Date().toISOString(), files: [{ name: rep.name, bytes: rep.bytes, ots: ots || null }], sent: false });
    const attachments = [{ filename: rep.name, content: bytesToB64(rep.bytes) }];
    if (ots) attachments.push({ filename: rep.name + '.ots', content: bytesToB64(ots) });
    const payload = { to, subject: 'Analisi margini magazzino \u2014 ' + (magSettings().company || ''), body: rep.body, attachments };
    setLoaderText('Invio report a ' + to + '\u2026');
    let r = await sendOnce(payload);
    if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
      const woken = await wakeServer();
      if (woken) r = await sendOnce(payload);
    }
    hideLoader();
    if (r.ok) {
      await archivePut({ id: runId, project, date: new Date().toISOString(), files: [{ name: rep.name, bytes: rep.bytes }], sent: true });
      status(st, '\u2705 Analisi margini inviata a ' + to + ' e salvata nell\u2019archivio.', 'ok');
      renderArchive();
    } else {
      throw new Error(r.data.error || (r.status ? 'Errore del server (' + r.status + ')' : 'Server non raggiungibile'));
    }
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function downloadMargins() {
  const st = $('mag-status-margins');
  showLoader('Genero l\u2019analisi margini\u2026');
  try {
    const rep = await generateMarginsPdf();
    hideLoader();
    const url = URL.createObjectURL(new Blob([rep.bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = rep.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    status(st, '\u2705 PDF pronto: ' + rep.name, 'ok');
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

/* ---------- previsionale fabbisogno & costi ---------- */

function renderMagForecast() {
  const wrap = $('mag-fc-list');
  if (!wrap) return;
  wrap.innerHTML = '';
  const months = Number($('mag-fc-months').value) || 12;
  const list = forecastNeeds(magCache.moves, magCache.items, months, magCache.reservations);
  if (!list.length) {
    wrap.innerHTML = '<span class="empty-note">Servono scarichi negli ultimi 6 mesi per stimare il fabbisogno.</span>';
    return;
  }
  for (const f of list) {
    const li = document.createElement('li');
    li.className = 'mov-row';
    const info = document.createElement('div');
    info.className = 'mov-info';
    const title = document.createElement('div');
    title.className = 'pdf-name';
    title.textContent = (f.item.code ? f.item.code + ' \u2014 ' : '') + f.item.name;
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    meta.textContent = 'consumo medio ' + fmtNum(f.monthly, 2) + '/mese \u00b7 fabbisogno ' + months + ' mesi: ' + fmtNum(f.projected, 2) + ' ' + (f.item.uom || 'pz') + ' \u00b7 disponibili ' + fmtNum(Math.max(0, f.available), 2) + ' \u00b7 da acquistare ' + fmtNum(f.need, 2) + ' a ' + fmtEur(f.unitCost) + (f.need ? ' \u2192 budget ' + fmtEur(f.budget) : '');
    info.appendChild(title);
    info.appendChild(meta);
    li.appendChild(info);
    if (f.need > 0) {
      const badge = document.createElement('span');
      badge.className = 'stock-badge stock-low';
      badge.textContent = '\ud83d\udcb0 ' + fmtEur(f.budget);
      li.appendChild(badge);
    }
    wrap.appendChild(li);
  }
  const tot = document.createElement('li');
  tot.className = 'mov-row';
  const info = document.createElement('div');
  info.className = 'mov-info';
  const title = document.createElement('div');
  title.className = 'pdf-name';
  title.textContent = 'Budget acquisti totale (' + months + ' mesi): ' + fmtEur(forecastBudget(list));
  info.appendChild(title);
  tot.appendChild(info);
  wrap.appendChild(tot);
}

function forecastList() {
  return forecastNeeds(magCache.moves, magCache.items, Number($('mag-fc-months').value) || 12, magCache.reservations);
}

function downloadMagForecast(ext) {
  const st = $('mag-status-fc');
  const list = forecastList();
  if (!list.length) { status(st, 'Nessun fabbisogno stimabile: servono scarichi negli ultimi 6 mesi.', 'err'); return; }
  const months = Number($('mag-fc-months').value) || 12;
  const company = (magSettings().company || 'magazzino').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  let blob;
  if (ext === 'csv') {
    blob = new Blob([forecastCsv(list, months)], { type: 'text/csv' });
  } else {
    blob = new Blob([JSON.stringify(forecastTimestralJson(list, months, magSettings().company), null, 2)], { type: 'application/json' });
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'serie-timestral-magazzino-' + company + '.' + ext;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  status(st, '\u2705 Serie Timestral-ready (' + months + ' mesi) esportata in ' + ext.toUpperCase() + '.', 'ok');
}

/* ---------- riordino automatico ---------- */

function renderReorder() {
  const wrap = $('mag-reorder-list');
  if (!wrap) return;
  wrap.innerHTML = '';
  const list = reorderList(magCache.items, magCache.moves, magCache.reservations, activeWarehouse());
  if (!list.length) {
    wrap.innerHTML = '<span class="empty-note">Tutte le disponibilit\u00e0 sono sopra la scorta minima: nessun riordino necessario.</span>';
    return;
  }
  const groups = {};
  for (const r of list) {
    const key = r.item.supplier || 'Fornitore da definire';
    (groups[key] = groups[key] || []).push(r);
  }
  for (const supplier of Object.keys(groups)) {
    const rows = groups[supplier];
    const head = document.createElement('li');
    head.className = 'mov-row';
    const info = document.createElement('div');
    info.className = 'mov-info';
    const title = document.createElement('div');
    title.className = 'pdf-name';
    title.textContent = '\ud83d\udce7 ' + supplier + ' (' + rows.length + ' articoli)';
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    const email = rows.map((r) => r.item.supplierEmail).filter(Boolean)[0] || '';
    meta.textContent = email ? 'ordine via email a ' + email : 'email fornitore non impostata (valorizzala nella anagrafica articolo)';
    info.appendChild(title);
    info.appendChild(meta);
    const actions = document.createElement('div');
    actions.className = 'row';
    const btnSend = document.createElement('button');
    btnSend.className = 'btn btn-primary';
    btnSend.textContent = '\ud83d\udce4 Ordina via email';
    btnSend.addEventListener('click', () => sendOrder(supplier));
    actions.appendChild(btnSend);
    const btnPdf = document.createElement('button');
    btnPdf.className = 'btn btn-secondary';
    btnPdf.textContent = '\u2b07\ufe0f PDF';
    btnPdf.addEventListener('click', () => downloadOrder(supplier));
    actions.appendChild(btnPdf);
    head.appendChild(info);
    head.appendChild(actions);
    wrap.appendChild(head);
    for (const r of rows) {
      const li = document.createElement('li');
      li.className = 'mov-row';
      const rinfo = document.createElement('div');
      rinfo.className = 'mov-info';
      const rtitle = document.createElement('div');
      rtitle.className = 'pdf-name';
      rtitle.textContent = (r.item.code ? r.item.code + ' \u2014 ' : '') + r.item.name;
      const rmeta = document.createElement('div');
      rmeta.className = 'pdf-meta';
      rmeta.textContent = 'disponibili ' + fmtNum(r.available, 2) + ' \u00b7 scorta min ' + fmtNum(r.item.min, 2) + ' \u00b7 da ordinare ' + fmtNum(r.order, 2) + ' ' + (r.item.uom || 'pz');
      rinfo.appendChild(rtitle);
      rinfo.appendChild(rmeta);
      li.appendChild(rinfo);
      wrap.appendChild(li);
    }
  }
}

function orderGroup(supplier) {
  return reorderList(magCache.items, magCache.moves, magCache.reservations, activeWarehouse())
    .filter((r) => (r.item.supplier || 'Fornitore da definire') === supplier);
}

async function generateOrderPdf(supplier) {
  await loadPdfLib();
  const lib = window.PDFLib;
  const rows = orderGroup(supplier);
  if (!rows.length) throw new Error('Nessun articolo da ordinare per ' + supplier);
  const s = magSettings();
  const W = 595.28, H = 841.89, M = 48;
  const doc = await lib.PDFDocument.create();
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  const bold = await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const indigoDark = lib.rgb(0.192, 0.18, 0.506);
  const gold = lib.rgb(0.831, 0.686, 0.216);
  const dark = lib.rgb(0.12, 0.12, 0.2);
  const grey = lib.rgb(0.35, 0.37, 0.45);
  const page = doc.addPage([W, H]);
  const line = (text, x, yy, size, f, color) => page.drawText(text, { x, y: yy, size, font: f, color });
  page.drawRectangle({ x: 0, y: H - 130, width: W, height: 130, color: indigoDark });
  page.drawRectangle({ x: 0, y: H - 134, width: W, height: 4, color: gold });
  line('ORDINE DI ACQUISTO', M, H - 62, 20, bold, lib.rgb(1, 1, 1));
  line('Riordino automatico sotto scorta minima', M, H - 84, 12, font, lib.rgb(0.85, 0.86, 0.97));
  line(sanitizePdfText('Fornitore: ' + supplier), M, H - 112, 14, bold, lib.rgb(0.831, 0.757, 0.42));
  const dateStr = new Date().toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
  line(dateStr, W - M - font.widthOfTextAtSize(dateStr, 10), H - 112, 10, font, lib.rgb(0.7, 0.72, 0.85));
  let y = H - 170;
  line(sanitizePdfText('Mittente: ' + (s.company || '') + (s.piva ? ' \u00b7 P.IVA ' + s.piva : '')), M, y, 9.5, font, grey);
  y -= 22;
  const cols = [
    { h: 'Articolo', w: 150 }, { h: 'Codice', w: 70 }, { h: 'Ubicazione', w: 80 }, { h: 'Disp.', w: 55 }, { h: 'Scorta min', w: 60 }, { h: 'Da ordinare', w: 75 }
  ];
  const sum = cols.reduce((acc, c) => acc + c.w, 0);
  cols.forEach((c) => { c.w = c.w * (W - M * 2) / sum; });
  const cell = (c, text, yy, f, color, alignRight) => {
    const tw = f.widthOfTextAtSize(text, 7.5);
    line(text, alignRight ? c.x + c.w - 5 - tw : c.x + 5, yy, 7.5, f, color);
  };
  page.drawRectangle({ x: M, y: y - 15, width: W - M * 2, height: 15, color: indigoDark });
  let cx = M;
  for (const c of cols) { c.x = cx; cell(c, c.h, y - 10, bold, lib.rgb(1, 1, 1), c.h !== 'Articolo'); cx += c.w; }
  y -= 15;
  rows.forEach((r, i) => {
    if (i % 2 === 0) page.drawRectangle({ x: M, y: y - 13, width: W - M * 2, height: 13, color: lib.rgb(0.95, 0.95, 0.98) });
    const vals = [sanitizePdfText(r.item.name || ''), sanitizePdfText(r.item.code || ''), sanitizePdfText(r.item.loc || ''), fmtNum(r.available, 2), fmtNum(r.item.min, 2), fmtNum(r.order, 2) + ' ' + (r.item.uom || '')];
    cols.forEach((c, j) => cell(c, vals[j], y - 9, j === 0 ? bold : font, dark, j >= 3));
    y -= 13;
  });
  y -= 20;
  page.drawRectangle({ x: M, y: y - 46, width: W - M * 2, height: 50, color: lib.rgb(0.97, 0.95, 0.88), borderColor: gold, borderWidth: 0.8 });
  line('Nota di metodo', M + 10, y - 8, 9, bold, lib.rgb(0.6, 0.47, 0.09));
  const disclaimer = wrapPdfText('Quantità da ordinare = (scorta minima × 2) − disponibilità (giacenza − riservato), minimo la scorta minima. Elaborato automaticamente dall\u2019app sul magazzino attivo (' + activeWarehouse() + ').', font, 8, W - M * 2 - 20);
  let dy = y - 22;
  for (const ln of disclaimer) { line(ln, M + 10, dy, 8, font, lib.rgb(0.35, 0.32, 0.2)); dy -= 11; }
  const bytes = await doc.save();
  const hash = await sha256Hex(bytes);
  const name = 'Ordine-' + supplier.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) + '-' + new Date().toISOString().slice(0, 10) + '.pdf';
  return { name, bytes, hash, rows, body: 'Ordine di acquisto automatico: ' + rows.length + ' articoli sotto scorta minima (disponibilità = giacenza − riservato). Dettaglio nel PDF allegato.' };
}

async function sendOrder(supplier) {
  const st = $('mag-status-reorder');
  const rows = orderGroup(supplier);
  const to = rows.map((r) => r.item.supplierEmail).filter(Boolean)[0] || '';
  if (!to) { status(st, 'Email del fornitore non impostata: valorizza \u201cfornitore\u201d e \u201cemail fornitore\u201d nell\u2019anagrafica articolo.', 'err'); return; }
  if (!apiBase()) { status(st, 'Nessun server di invio configurato (vedi Impostazioni).', 'err'); return; }
  showLoader('Genero l\u2019ordine di acquisto\u2026');
  try {
    const rep = await generateOrderPdf(supplier);
    let ots = null;
    if (state.settings.otsEnabled !== false) {
      setLoaderText('Certificazione su blockchain (OpenTimestamps)\u2026');
      ots = await otsStamp(rep.hash);
    }
    const runId = await archiveAdd({
      project: 'Magazzino Ordini ' + (magSettings().company || ''),
      date: new Date().toISOString(),
      files: [{ name: rep.name, bytes: rep.bytes, ots: ots || null }],
      sent: false
    });
    const attachments = [{ filename: rep.name, content: bytesToB64(rep.bytes) }];
    if (ots) attachments.push({ filename: rep.name + '.ots', content: bytesToB64(ots) });
    const payload = { to, subject: 'Ordine di acquisto — ' + (magSettings().company || ''), body: rep.body, attachments };
    setLoaderText('Invio ordine a ' + to + '\u2026');
    let r = await sendOnce(payload);
    if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
      const woken = await wakeServer();
      if (woken) r = await sendOnce(payload);
    }
    hideLoader();
    if (r.ok) {
      await archivePut({ id: runId, project: 'Magazzino Ordini ' + (magSettings().company || ''), date: new Date().toISOString(), files: [{ name: rep.name, bytes: rep.bytes }], sent: true });
      status(st, '\u2705 Ordine inviato a ' + to + ' (' + rep.rows.length + ' articoli) e salvato nell\u2019archivio.', 'ok');
      renderArchive();
    } else {
      throw new Error(r.data.error || (r.status ? 'Errore del server (' + r.status + ')' : 'Server non raggiungibile'));
    }
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function downloadOrder(supplier) {
  const st = $('mag-status-reorder');
  showLoader('Genero l\u2019ordine di acquisto\u2026');
  try {
    const rep = await generateOrderPdf(supplier);
    hideLoader();
    const url = URL.createObjectURL(new Blob([rep.bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = rep.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    status(st, '\u2705 PDF ordine pronto: ' + rep.name, 'ok');
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

export { MAG_KEY, activeWarehouse, addMagDdtRow, addMagItem, addMagMovement, addMagReservation, addMagWarehouse, applyMagScan, assignBarcode, categoryMargins, createDdt, ddtTotal, deleteMagDdt, deleteMagItem, deleteMagMove, downloadDdt, downloadMagForecast, downloadMargins, downloadOrder, ean13CheckDigit, forecastBudget, forecastCsv, forecastNeeds, forecastTimestralJson, formatDdtNumber, fulfillReservation, genEan13, generateDdtPdf, generateLabelsPdf, generateMarginsPdf, generateOrderPdf, handleMagAttach, handleMagInvoiceImport, magSaveSettings, magSettings, magWarehouses, marginStats, marketGap, parseScannedCode, priceHistory, priceStats, reorderList, registerInvoiceLines, releaseReservation, renderMagAttachPreview, renderMagDdtRows, renderMagForecast, renderMagMargins, renderMagMovType, renderMagPrices, renderMagazzino, renderReorder, reservedQty, sendDdt, sendMargins, sendOrder, setMagWarehouse, shelfBarcode, startMagScan, stockQty, stockStatus, stopMagScan, supplierPrices };