/* PDF Compilatore — PWA client */
'use strict';

const PDFLIB_URL = 'https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js';
const SIGNPAD_URL = 'https://unpkg.com/signature_pad@5/dist/signature_pad.umd.min.js';
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
const OTS_CALENDARS = [
  'https://a.pool.opentimestamps.org',
  'https://b.pool.opentimestamps.org',
  'https://ots.btc.catallaxy.com',
  'https://alice.btc.catallaxy.com'
];

const PROFILE_KEYS = [
  { key: 'nome', label: 'Nome' },
  { key: 'cognome', label: 'Cognome' },
  { key: 'email', label: 'Email' },
  { key: 'telefono', label: 'Telefono' },
  { key: 'indirizzo', label: 'Indirizzo' },
  { key: 'codicefiscale', label: 'Codice fiscale' },
  { key: 'datadinascita', label: 'Data di nascita' },
  { key: 'luogodinascita', label: 'Luogo di nascita' }
];

const LOADER_MESSAGES = [
  'Risveglio del server\u2026',
  'Il server gratuito si accende al primo utilizzo, un attimo\u2026',
  'Ancora un istante\u2026',
  'Quasi pronto\u2026'
];

const state = {
  pdfs: [],          // { name, bytes, size }
  questions: [],     // { pdfIndex, field: {name, type, options}, value, skipped }
  qIndex: 0,
  settings: {
    apiBase: '',
    recipient: '',
    subject: '',
    signature: '',
    profile: {},
    theme: { primary: '#4338ca', accent: '#d4af37' },
    signEnabled: true,
    otsEnabled: true,
    services: { pdf: true, analisi: true, bp: true, contab: true }
  },
  signTargets: [],
  signQueue: [],
  signQueueIndex: 0,
  signResults: {},
  signatureDone: false,
  analisi: null,
  bp: null,
  contab: null,
  signatureBytes: null,
  project: ''
};

/* ---------- servizi ---------- */

const SERVICES = [
  {
    id: 'pdf',
    name: 'PDF Compilatore',
    glyph: '\ud83d\udcc4',
    gradient: 'svc-indigo',
    available: true,
    hint: 'Compila moduli e invia via email'
  },
  {
    id: 'analisi',
    name: 'Analisi Aziendale',
    glyph: '\ud83d\udcca',
    gradient: 'svc-indigo',
    available: true,
    hint: 'Diagnosi Kairos e piano di intervento'
  },
  {
    id: 'bp',
    name: 'Business Plan',
    glyph: '\ud83d\udcc8',
    gradient: 'svc-gold',
    available: true,
    hint: 'VAN, TIR, Payback e DSCR del progetto'
  },
  {
    id: 'contab',
    name: 'Contabilità & Previsionale',
    glyph: '\ud83d\udcb0',
    gradient: 'svc-gold',
    available: true,
    hint: 'Prima nota, cash flow e budget a 12 mesi'
  },
  {
    id: 'cassetto-fiscale',
    name: 'Valutazione Cassetto Fiscale',
    glyph: '\ud83d\uddc2\ufe0f',
    gradient: 'svc-gold',
    available: false,
    hint: 'In arrivo'
  }
];

function serviceEnabled(id) {
  return state.settings.services[id] !== false;
}

function renderServices() {
  const grid = $('services-grid');
  if (!grid) return;
  grid.innerHTML = '';
  const active = SERVICES.filter((s) => serviceEnabled(s.id));
  for (const s of active) {
    const tile = document.createElement('button');
    tile.className = 'service-tile';
    tile.type = 'button';
    const icon = document.createElement('span');
    icon.className = 'service-icon ' + (s.gradient || 'svc-indigo');
    icon.textContent = s.glyph;
    const label = document.createElement('span');
    label.className = 'service-label';
    label.textContent = s.name;
    tile.appendChild(icon);
    tile.appendChild(label);
    if (!s.available) {
      tile.disabled = true;
      tile.classList.add('service-soon');
      tile.title = 'Servizio in arrivo';
    }
    tile.addEventListener('click', () => openService(s));
    grid.appendChild(tile);
  }
  const pdfOn = serviceEnabled('pdf');
  $('card-pdf').classList.toggle('hidden', !pdfOn);
  $('archive-card').classList.toggle('hidden', !pdfOn);
}

function openService(s) {
  if (s.id === 'analisi') {
    show('analisi');
    return;
  }
  if (s.id === 'bp') {
    show('bp');
    return;
  }
  if (s.id === 'contab') {
    show('contab');
    renderContab();
    return;
  }
  if (s.id === 'pdf') {
    const card = $('card-pdf');
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    card.classList.remove('flash');
    requestAnimationFrame(() => card.classList.add('flash'));
  }
}

function renderServiceSettings() {
  const wrap = $('services-settings');
  if (!wrap) return;
  wrap.innerHTML = '';
  for (const s of SERVICES) {
    const row = document.createElement('label');
    row.className = 'check-row';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = serviceEnabled(s.id);
    input.disabled = !s.available;
    input.addEventListener('change', () => {
      state.settings.services[s.id] = input.checked;
      saveSettings();
      renderServices();
    });
    const span = document.createElement('span');
    span.textContent = s.glyph + ' ' + s.name + (s.available ? '' : ' (in arrivo)');
    row.appendChild(input);
    row.appendChild(span);
    wrap.appendChild(row);
  }
}

/* ---------- helpers ---------- */

const $ = (id) => document.getElementById(id);

function show(screen) {
  for (const s of document.querySelectorAll('.screen')) s.classList.add('hidden');
  $('screen-' + screen).classList.remove('hidden');
  const titles = { home: 'PDF Compilatore', quiz: 'Compilazione', sign: 'Firma', email: 'Email di invio', settings: 'Impostazioni', analisi: 'Analisi Aziendale', 'analisi-quiz': 'Intervista', 'analisi-result': 'Matrice di Kairos', bp: 'Business Plan', 'bp-quiz': 'Dati del piano', 'bp-result': 'Sostenibilità', contab: 'Contabilità & Previsionale', 'contab-forecast': 'Previsionale 12 mesi' };
  const titleText = $('title-text');
  if (titleText) titleText.textContent = titles[screen] || '';
  window.scrollTo(0, 0);
  if (screen === 'home') checkServerStatus();
}

async function checkServerStatus() {
  const pill = $('server-pill');
  const base = apiBase();
  if (!base) return;
  pill.classList.remove('hidden');
  pill.textContent = '\u23f3 Verifico il server\u2026';
  const standby = '\ud83d\udfe1 Server in standby: si accender\u00e0 al primo invio (fino a un minuto)';
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(base + '/health', { signal: ctrl.signal });
    clearTimeout(t);
    const data = await res.json().catch(() => ({}));
    pill.textContent = res.ok && data.ok ? '\ud83d\udfe2 Server pronto per l\u2019invio' : standby;
  } catch (_) {
    pill.textContent = standby;
  }
}

function status(el, text, kind) {
  el.textContent = text;
  el.className = 'status ' + (kind || 'info');
  el.classList.remove('hidden');
}

function prettify(name) {
  return String(name)
    .replace(/[_.\-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^./, (c) => c.toUpperCase());
}

function profileGuess(label) {
  const norm = label.toLowerCase().replace(/[^a-z]/g, '');
  for (const p of PROFILE_KEYS) {
    const v = state.settings.profile[p.key];
    if (v && norm.includes(p.key)) return v;
  }
  return '';
}

function loadScript(url, errText) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.onload = resolve;
    s.onerror = () => reject(new Error(errText));
    document.head.appendChild(s);
  });
}

async function loadPdfLib() {
  if (window.PDFLib) return;
  await loadScript(PDFLIB_URL, 'Impossibile scaricare pdf-lib');
}

async function loadSignaturePad() {
  if (window.SignaturePad) return;
  await loadScript(SIGNPAD_URL, 'Impossibile scaricare la libreria firma');
}

async function sha256Hex(bytes) {
  try {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch (_) {
    return '';
  }
}

async function otsStamp(hashHex) {
  if (!hashHex) return null;
  for (const calendar of OTS_CALENDARS) {
    try {
      const res = await fetch(calendar + '/timestamp/' + hashHex, { method: 'POST' });
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
    } catch (_) { /* calendario successivo */ }
  }
  return null;
}

function bytesToB64(bytes) {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function pdfTextValue(value) {
  if (!value) return '';
  try { if (typeof value.decodeText === 'function') return value.decodeText(); } catch (_) { /* fallback */ }
  try { if (typeof value.asString === 'function') return value.asString(); } catch (_) { /* fallback */ }
  return value.toString().replace(/^\//, '');
}

function prettySignLabel(name) {
  const raw = String(name || 'Firma').replace(/[_\-\.]+/g, ' ').trim();
  const spaced = raw.replace(/([a-zà-ù])([A-Z])/g, '$1 $2');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

async function extractSignatureTargets(bytes) {
  await loadPdfLib();
  const lib = window.PDFLib;
  const targets = [];
  try {
    const doc = await lib.PDFDocument.load(bytes, { ignoreEncryption: true });
    const acroForm = doc.getForm().acroForm;
    const formDict = acroForm && (acroForm.dict || acroForm);
    const fields = formDict && formDict.get(lib.PDFName.of('Fields'));
    if (!fields) return targets;
    const pages = doc.getPages();
    for (const ref of fields.asArray()) {
      const dict = doc.context.lookup(ref);
      if (!dict || !dict.get(lib.PDFName.of('FT')) || dict.get(lib.PDFName.of('FT')).toString() !== '/Sig') continue;
      const fieldName = pdfTextValue(dict.get(lib.PDFName.of('T')));
      const kids = dict.get(lib.PDFName.of('Kids'));
      const widgets = kids ? kids.asArray().map((r) => doc.context.lookup(r)) : [dict];
      for (const w of widgets) {
        if (!w || !w.get(lib.PDFName.of('Rect'))) continue;
        const rect = w.get(lib.PDFName.of('Rect')).asRectangle();
        let pageIndex = pages.length - 1;
        const pageRef = w.get(lib.PDFName.of('P'));
        if (pageRef) {
          const idx = pages.findIndex((p) => p.ref === pageRef);
          if (idx >= 0) pageIndex = idx;
        }
        targets.push({ pageIndex, rect, name: fieldName || pdfTextValue(w.get(lib.PDFName.of('T'))) || 'Firma' });
      }
    }
  } catch (_) { /* nessun campo firma rilevabile */ }
  return targets;
}

/* ---------- IndexedDB ---------- */

const DB_NAME = 'pdf-compilatore';
const STORE = 'pdfs';
const ARCHIVE = 'archive';
const MOVEMENTS = 'movements';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 3);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'name' });
      }
      if (!db.objectStoreNames.contains(ARCHIVE)) {
        db.createObjectStore(ARCHIVE, { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(MOVEMENTS)) {
        db.createObjectStore(MOVEMENTS, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbAll() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(rec) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readwrite').objectStore(STORE).put(rec);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}

async function dbDelete(name) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readwrite').objectStore(STORE).delete(name);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}

async function archiveAdd(run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(ARCHIVE, 'readwrite').objectStore(ARCHIVE).add(run);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function archiveAll() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(ARCHIVE, 'readonly').objectStore(ARCHIVE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function archivePut(run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(ARCHIVE, 'readwrite').objectStore(ARCHIVE).put(run);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}

async function archiveDelete(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(ARCHIVE, 'readwrite').objectStore(ARCHIVE).delete(id);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}

/* ---------- settings persistence ---------- */

function loadSettings() {
  try {
    const raw = localStorage.getItem('pdf-compilatore-settings');
    if (raw) Object.assign(state.settings, JSON.parse(raw));
    state.settings.theme = Object.assign({ primary: '#4338ca', accent: '#d4af37' }, state.settings.theme || {});
    if (state.settings.signEnabled === undefined) state.settings.signEnabled = true;
    if (state.settings.otsEnabled === undefined) state.settings.otsEnabled = true;
    state.settings.services = Object.assign({ pdf: true, analisi: true, bp: true, contab: true }, state.settings.services || {});
  } catch (_) { /* ignore */ }
}

function saveSettings() {
  localStorage.setItem('pdf-compilatore-settings', JSON.stringify(state.settings));
}

function apiBase() {
  const configured = state.settings.apiBase.trim().replace(/\/+$/, '');
  if (configured) return configured;
  if (location.protocol.startsWith('http')) return location.origin + '/api';
  return '';
}

/* ---------- PDF field extraction ---------- */

function fieldInfo(field) {
  const name = field.getName();
  const ctor = field.constructor.name;
  if (ctor === 'PDFTextField') {
    return { name, kind: 'text', value: field.getText() || '' };
  }
  if (ctor === 'PDFCheckBox') {
    return { name, kind: 'checkbox', value: field.isChecked() ? 'Sì' : '' };
  }
  if (ctor === 'PDFDropdown') {
    const sel = field.getSelected();
    return { name, kind: 'choice', options: field.getOptions().filter(Boolean), value: (sel && sel[0]) || '' };
  }
  if (ctor === 'PDFRadioGroup') {
    return { name, kind: 'choice', options: field.getOptions().filter(Boolean), value: field.getSelected() || '' };
  }
  if (ctor === 'PDFOptionList') {
    const sel = field.getSelected();
    return { name, kind: 'choice', options: field.getOptions().filter(Boolean), value: (sel && sel[0]) || '' };
  }
  return null;
}

async function extractQuestions(bytes) {
  await loadPdfLib();
  const doc = await window.PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
  const form = doc.getForm();
  const out = [];
  for (const f of form.getFields()) {
    const info = fieldInfo(f);
    if (!info) continue;
    const label = prettify(info.name);
    if (info.kind === 'text' && !info.value.trim()) {
      out.push({ field: info, label, type: 'text', prefill: profileGuess(label) });
    } else if (info.kind === 'checkbox' && !info.value) {
      out.push({ field: info, label, type: 'yesno', prefill: '' });
    } else if (info.kind === 'choice' && (!info.value || !info.options.includes(info.value))) {
      out.push({ field: info, label, type: 'choice', options: info.options, prefill: '' });
    }
  }
  return out;
}

/* ---------- tema: colori e logo ---------- */

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function applyTheme() {
  const t = state.settings.theme;
  const root = document.documentElement;
  root.style.setProperty('--primary', t.primary);
  root.style.setProperty('--accent', t.accent);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = t.primary;
}

async function applyThemeFromInputs(persist) {
  state.settings.theme.primary = $('set-primary').value;
  state.settings.theme.accent = $('set-accent').value;
  applyTheme();
  if (persist) saveSettings();
}

async function logoRecord() {
  return (await dbAll()).find((r) => r.name === '__logo__') || null;
}

async function applyLogo() {
  const rec = await logoRecord();
  const url = rec ? URL.createObjectURL(new Blob([rec.bytes], { type: 'image/png' })) : 'icons/icon-192.png';
  const brand = $('brand-logo');
  if (brand) brand.src = url;
  $('logo-preview-img').src = url;
  const favicon = document.querySelector('link[rel="icon"]');
  if (favicon) favicon.href = url;
  await updatePwaManifest();
}

async function updatePwaManifest() {
  try {
    const rec = await logoRecord();
    if (!rec) return;
    const logo = await createImageBitmap(new Blob([rec.bytes], { type: 'image/png' }));
    const manifest = await (await fetch('manifest.webmanifest')).json();
    manifest.icons = [
      { src: renderIcon(logo, 192, false), sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: renderIcon(logo, 512, false), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: renderIcon(logo, 512, true), sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ];
    manifest.theme_color = state.settings.theme.primary;
    const url = URL.createObjectURL(new Blob([JSON.stringify(manifest)], { type: 'application/manifest+json' }));
    $('manifest-link').href = url;
  } catch (_) { /* resta attivo il manifest statico */ }
}

function renderIcon(bitmap, size, maskable) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, state.settings.theme.primary);
  grad.addColorStop(1, cssVar('--primary-2') || state.settings.theme.primary);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const w = size * (maskable ? 0.42 : 0.58);
  ctx.drawImage(bitmap, (size - w) / 2, (size - w) / 2, w, w);
  return canvas.toDataURL('image/png');
}

async function normalizeLogo(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('formato immagine non riconosciuto'));
      image.src = url;
    });
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    const scale = Math.min(size / img.width, size / img.height) * 0.82;
    const w = img.width * scale;
    const h = img.height * scale;
    ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
    const bin = atob(canvas.toDataURL('image/png').split(',')[1]);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ---------- home ---------- */

async function renderHome() {
  const list = $('pdf-list');
  list.innerHTML = '';
  const recs = await dbAll();
  state.pdfs = recs.filter((r) => r.name !== '__logo__').map((r) => ({ name: r.name, bytes: r.bytes, size: r.size }));
  $('project-name').value = state.settings.lastProject || '';
  renderArchive();
  if (!state.pdfs.length) {
    const li = document.createElement('li');
    li.innerHTML = '<span class="empty-note">Nessun PDF salvato. Tocca “Aggiungi PDF” per iniziare.</span>';
    list.appendChild(li);
  }
  for (const pdf of state.pdfs) {
    const li = document.createElement('li');
    const info = document.createElement('div');
    info.className = 'pdf-name';
    info.textContent = pdf.name;
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    meta.textContent = (pdf.size / 1024).toFixed(0) + ' KB';
    info.appendChild(meta);
    const del = document.createElement('button');
    del.className = 'remove';
    del.textContent = '🗑';
    del.setAttribute('aria-label', 'Rimuovi ' + pdf.name);
    del.addEventListener('click', async () => {
      await dbDelete(pdf.name);
      renderHome();
    });
    li.appendChild(info);
    li.appendChild(del);
    list.appendChild(li);
  }
}

async function addPdfFiles(files) {
  const ok = [];
  for (const file of files) {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') continue;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await extractQuestions(bytes);
      await dbPut({ name: file.name, bytes, size: bytes.length });
      ok.push(file.name);
    } catch (err) {
      alert('“' + file.name + '” non è un PDF compilabile valido:\n' + err.message);
    }
  }
  await renderHome();
  if (ok.length) status($('home-status'), 'Aggiunti ' + ok.length + ' PDF: ' + ok.join(', '), 'ok');
}

/* ---------- archivio compilati ---------- */

async function renderArchive() {
  const wrap = $('archive-list');
  if (!wrap) return;
  wrap.innerHTML = '';
  const runs = (await archiveAll()).sort((a, b) => b.date.localeCompare(a.date));
  const dl = $('project-list');
  dl.innerHTML = '';
  for (const p of [...new Set(runs.map((r) => r.project))]) {
    const o = document.createElement('option');
    o.value = p;
    dl.appendChild(o);
  }
  if (!runs.length) {
    const note = document.createElement('p');
    note.className = 'empty-note';
    note.textContent = 'Nessun documento compilato: apparirà qui dopo il primo invio.';
    wrap.appendChild(note);
    return;
  }
  const byProject = new Map();
  for (const run of runs) {
    if (!byProject.has(run.project)) byProject.set(run.project, []);
    byProject.get(run.project).push(run);
  }
  for (const [project, projectRuns] of byProject) {
    const det = document.createElement('details');
    det.className = 'arch-project';
    const sum = document.createElement('summary');
    sum.textContent = '📁 ' + project + ' (' + projectRuns.length + ')';
    det.appendChild(sum);
    for (const run of projectRuns) det.appendChild(runRow(run));
    wrap.appendChild(det);
  }
}

function runRow(run) {
  const row = document.createElement('div');
  row.className = 'arch-run';
  const info = document.createElement('div');
  const d = new Date(run.date);
  const title = document.createElement('div');
  title.textContent = d.toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' }) +
    ' · ' + d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  const meta = document.createElement('div');
  meta.className = 'pdf-meta';
  meta.textContent = run.files.length + ' PDF · ' + (run.sent ? '✅ inviata' : '⚠️ non inviata');
  info.appendChild(title);
  info.appendChild(meta);
  const actions = document.createElement('div');
  actions.className = 'run-actions';
  const dlBtn = document.createElement('button');
  dlBtn.textContent = '⬇️';
  dlBtn.title = 'Scarica i PDF di questo invio';
  dlBtn.addEventListener('click', () => downloadRun(run));
  const shareBtn = document.createElement('button');
  shareBtn.textContent = '📤';
  shareBtn.title = 'Condividi i PDF di questo invio';
  shareBtn.addEventListener('click', () => shareRun(run));
  const delBtn = document.createElement('button');
  delBtn.textContent = '🗑';
  delBtn.title = 'Elimina questo invio dall\'archivio';
  delBtn.addEventListener('click', async () => {
    await archiveDelete(run.id);
    renderArchive();
  });
  actions.appendChild(dlBtn);
  actions.appendChild(shareBtn);
  actions.appendChild(delBtn);
  row.appendChild(info);
  row.appendChild(actions);
  return row;
}

function downloadRun(run) {
  for (const f of run.files) {
    const blob = new Blob([f.bytes], { type: 'application/pdf' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = f.name;
    a.click();
    URL.revokeObjectURL(a.href);
  }
}

async function shareRun(run) {
  const files = run.files.map((f) => new File([f.bytes], f.name, { type: 'application/pdf' }));
  if (navigator.canShare && navigator.canShare({ files })) {
    try {
      await navigator.share({ files, title: run.project });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  downloadRun(run);
}

/* ---------- quiz ---------- */

function buildQuestions() {
  state.questions = [];
  state.qIndex = 0;
}

async function startQuiz() {
  if (!state.pdfs.length) {
    status($('home-status'), 'Aggiungi almeno un PDF prima di iniziare.', 'err');
    return;
  }
  state.project = $('project-name').value.trim();
  state.settings.lastProject = state.project;
  saveSettings();
  state.signatureDone = false;
  state.signTargets = [];
  for (let i = 0; i < state.pdfs.length; i++) {
    state.signTargets[i] = await extractSignatureTargets(state.pdfs[i].bytes);
  }
  buildQuestions();
  for (let i = 0; i < state.pdfs.length; i++) {
    try {
      const qs = await extractQuestions(state.pdfs[i].bytes);
      for (const q of qs) {
        state.questions.push({ pdfIndex: i, pdfName: state.pdfs[i].name, ...q, value: '' });
      }
    } catch (err) {
      status($('home-status'), 'Errore leggendo “' + state.pdfs[i].name + '”: ' + err.message, 'err');
      return;
    }
  }
  if (!state.questions.length) {
    status($('home-status'), 'I PDF non hanno campi vuoti da compilare: vado direttamente all\u2019email.', 'info');
    showEmailStep();
    return;
  }
  show('quiz');
  renderQuestion();
}

function renderQuestion() {
  const total = state.questions.length;
  const q = state.questions[state.qIndex];
  $('progress-fill').style.width = (state.qIndex / total) * 100 + '%';
  $('progress-text').textContent = (state.qIndex + 1) + ' / ' + total;
  $('q-pdf').textContent = q.pdfName;
  $('q-label').textContent = q.label;
  $('q-type').textContent = q.type === 'choice' ? '\u26ab\ufe0f Scelta'
    : q.type === 'yesno' ? '\u2705 S\u00ec o No'
    : '\u270d\ufe0f Testo';
  $('q-hint').textContent = q.type === 'choice' ? 'Scegli una delle opzioni:'
    : q.type === 'yesno' ? 'Rispondi sì o no:'
    : (q.prefill ? 'Proposto dai tuoi dati predefiniti: puoi modificarlo.' : 'Scrivi la risposta:');
  const area = $('q-input-area');
  area.innerHTML = '';
  const input = document.createElement('input');
  input.type = 'text';

  if (q.type === 'text') {
    input.value = q.value || q.prefill || '';
    input.placeholder = 'La tua risposta…';
    input.id = 'q-input';
    input.autocomplete = 'off';
    area.appendChild(input);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') nextQuestion(); });
    setTimeout(() => input.focus(), 60);
  } else if (q.type === 'yesno') {
    const group = document.createElement('div');
    group.className = 'choice-group';
    for (const opt of ['Sì', 'No']) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = opt;
      if (q.value === opt) b.classList.add('selected');
      b.addEventListener('click', () => {
        group.querySelectorAll('button').forEach((x) => x.classList.remove('selected'));
        b.classList.add('selected');
        state.questions[state.qIndex].value = opt;
        state.questions[state.qIndex].skipped = false;
        setTimeout(nextQuestion, 140);
      });
      group.appendChild(b);
    }
    area.appendChild(group);
  } else {
    const group = document.createElement('div');
    group.className = 'choice-group';
    for (const opt of q.options) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = opt;
      if (q.value === opt) b.classList.add('selected');
      b.addEventListener('click', () => {
        group.querySelectorAll('button').forEach((x) => x.classList.remove('selected'));
        b.classList.add('selected');
        state.questions[state.qIndex].value = opt;
        state.questions[state.qIndex].skipped = false;
        setTimeout(nextQuestion, 140);
      });
      group.appendChild(b);
    }
    area.appendChild(group);
  }
  $('btn-back').disabled = state.qIndex === 0;
}

function saveCurrentAnswer() {
  const q = state.questions[state.qIndex];
  const input = $('q-input');
  if (q.type === 'text' && input) q.value = input.value.trim();
}

function nextQuestion() {
  saveCurrentAnswer();
  if (state.qIndex < state.questions.length - 1) {
    state.qIndex++;
    renderQuestion();
  } else {
    showEmailStep();
  }
}

function prevQuestion() {
  saveCurrentAnswer();
  if (state.qIndex > 0) {
    state.qIndex--;
    renderQuestion();
  }
}

function skipQuestion() {
  const q = state.questions[state.qIndex];
  q.skipped = true;
  q.value = '';
  nextQuestion();
}

/* ---------- loader di risveglio ---------- */

function showLoader(text) {
  $('loader-text').textContent = text;
  $('loader-overlay').classList.remove('hidden');
}

function setLoaderText(text) {
  $('loader-text').textContent = text;
}

function hideLoader() {
  $('loader-overlay').classList.add('hidden');
}

async function wakeServer() {
  const base = apiBase();
  if (!base) return false;
  const deadline = Date.now() + 90000;
  let i = 0;
  while (Date.now() < deadline) {
    setLoaderText(LOADER_MESSAGES[i % LOADER_MESSAGES.length]);
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      const res = await fetch(base + '/health', { signal: ctrl.signal });
      clearTimeout(t);
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.ok) return true;
      }
    } catch (_) { /* server ancora spento */ }
    i++;
    await new Promise((r) => setTimeout(r, 3000));
  }
  return false;
}

async function sendOnce(payload) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120000);
  try {
    const res = await fetch(apiBase() + '/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: {}, networkError: err.name !== 'AbortError' };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------- firma ---------- */

let signPad = null;

function buildSignQueue() {
  state.signQueue = [];
  state.signQueueIndex = 0;
  state.signResults = {};
  for (let i = 0; i < state.pdfs.length; i++) {
    const seen = new Set();
    for (const t of state.signTargets[i] || []) {
      if (seen.has(t.name)) continue;
      seen.add(t.name);
      state.signQueue.push({ pdfIndex: i, pdfName: state.pdfs[i].name, name: t.name });
    }
  }
}

async function showSignScreen() {
  show('sign');
  const item = state.signQueue[state.signQueueIndex];
  const total = state.signQueue.length;
  if (!item) { state.signatureDone = true; showEmailStep(); return; }
  try {
    await loadSignaturePad();
  } catch (err) {
    status($('home-status'), err.message, 'err');
    showEmailStepDirect();
    return;
  }
  const progress = $('sign-progress');
  progress.textContent = total > 1
    ? 'Firma ' + (state.signQueueIndex + 1) + ' di ' + total + ' · Documento: ' + item.pdfName
    : 'Documento: ' + item.pdfName;
  progress.classList.remove('hidden');
  $('sign-field').textContent = prettySignLabel(item.name);
  $('sign-all-row').classList.toggle('hidden', total - state.signQueueIndex < 2);
  $('sign-all').checked = false;
  const canvas = $('sign-canvas');
  const ratio = Math.max(window.devicePixelRatio || 1, 1);
  const width = canvas.offsetWidth || canvas.parentElement.clientWidth - 40;
  const height = 220;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  canvas.style.height = height + 'px';
  canvas.getContext('2d').scale(ratio, ratio);
  if (signPad) signPad.off();
  signPad = new SignaturePad(canvas, { penColor: '#1c1c4e', minWidth: 1.1 });
  const rec = (await dbAll()).find((r) => r.name === '__signature__');
  if (rec) {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min((width * 0.6) / img.width, (height * 0.7) / img.height, 1);
      canvas.getContext('2d').drawImage(img, 10, 10, img.width * scale, img.height * scale);
    };
    img.src = URL.createObjectURL(new Blob([rec.bytes], { type: 'image/png' }));
  }
}

function showEmailStepDirect() {
  state.signatureDone = true;
  showEmailStep();
}

function advanceSignQueue(bytes, applyAll) {
  const item = state.signQueue[state.signQueueIndex];
  if (item && bytes) {
    if (!state.signResults[item.pdfIndex]) state.signResults[item.pdfIndex] = {};
    state.signResults[item.pdfIndex][item.name] = bytes;
  }
  state.signQueueIndex++;
  if (applyAll) {
    while (state.signQueueIndex < state.signQueue.length) {
      const next = state.signQueue[state.signQueueIndex];
      if (!state.signResults[next.pdfIndex]) state.signResults[next.pdfIndex] = {};
      state.signResults[next.pdfIndex][next.name] = bytes;
      state.signQueueIndex++;
    }
  }
  if (state.signQueueIndex < state.signQueue.length) showSignScreen();
  else { state.signatureDone = true; showEmailStep(); }
}

function trimSignatureDataUrl(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let minX = c.width, minY = c.height, maxX = -1, maxY = -1;
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          if (data[(y * c.width + x) * 4 + 3] > 8) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < 0) return resolve(dataUrl);
      const pad = 8;
      const cw = Math.min(maxX + pad, c.width) - Math.max(minX - pad, 0);
      const ch = Math.min(maxY + pad, c.height) - Math.max(minY - pad, 0);
      const out = document.createElement('canvas');
      out.width = cw;
      out.height = ch;
      out.getContext('2d').drawImage(img, Math.max(minX - pad, 0), Math.max(minY - pad, 0), cw, ch, 0, 0, cw, ch);
      resolve(out.toDataURL('image/png'));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

async function confirmSignature() {
  if (!signPad || signPad.isEmpty()) {
    alert('Disegna la firma prima di continuare, oppure salta questo campo o disattiva la firma dalle Impostazioni.');
    return;
  }
  const trimmed = await trimSignatureDataUrl(signPad.toDataURL('image/png'));
  const bin = atob(trimmed.split(',')[1]);
  state.signatureBytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  await dbPut({ name: '__signature__', bytes: state.signatureBytes, size: state.signatureBytes.length });
  advanceSignQueue(state.signatureBytes, $('sign-all').checked);
}

function skipSignature() {
  advanceSignQueue(null, false);
}

/* ---------- email step ---------- */

function showEmailStep() {
  if (!state.signatureDone && state.settings.signEnabled !== false &&
      state.signTargets.some((t) => t && t.length)) {
    buildSignQueue();
    showSignScreen();
    return;
  }
  const s = state.settings;
  $('email-to').value = s.recipient || '';
  $('email-subject').value = s.subject || 'Moduli PDF compilati';
  const filled = state.questions.filter((q) => !q.skipped && q.value);
  const summary = filled.length
    ? 'Verranno compilati ' + filled.length + ' campi in ' + state.pdfs.length + ' PDF.'
    : 'Nessun campo da compilare: i PDF originali verranno allegati così come sono.';
  $('email-summary').textContent = summary;
  updateFallback();
  show('email');
}

function updateFallback() {
  const base = apiBase();
  $('btn-fallback').classList.toggle('hidden', !!base && typeof navigator.share !== 'undefined');
}

/* ---------- compile & send ---------- */

function stripAccents(text) {
  return String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

async function compilePdfs() {
  const answers = new Map();
  for (const q of state.questions) {
    if (q.skipped || !q.value) continue;
    if (!answers.has(q.pdfIndex)) answers.set(q.pdfIndex, []);
    answers.get(q.pdfIndex).push(q);
  }
  const out = [];
  for (const [pdfIndex, qs] of answers) {
    const pdf = state.pdfs[pdfIndex];
    const doc = await window.PDFLib.PDFDocument.load(pdf.bytes, { ignoreEncryption: true });
    const form = doc.getForm();
    for (const q of qs) {
      const field = form.getField(q.field.name);
      if (!field) continue;
      const ctor = field.constructor.name;
      try {
        if (ctor === 'PDFTextField') {
          try {
            field.setText(q.value);
          } catch (_) {
            field.setText(stripAccents(q.value));
          }
        } else if (ctor === 'PDFCheckBox') {
          if (q.value === 'Sì' || q.value === 'Si') field.check(); else field.uncheck();
        } else if (ctor === 'PDFDropdown' || ctor === 'PDFRadioGroup' || ctor === 'PDFOptionList') {
          field.select(q.value);
        }
      } catch (err) {
        console.warn('Campo saltato: ' + q.field.name, err);
      }
    }
    if (state.settings.signEnabled !== false && (state.signTargets[pdfIndex] || []).length) {
      const perPdf = state.signResults[pdfIndex] || {};
      const imgs = {};
      try {
        for (const t of state.signTargets[pdfIndex]) {
          const sigBytes = perPdf[t.name];
          if (!sigBytes) continue;
          if (!imgs[t.name]) imgs[t.name] = await doc.embedPng(sigBytes);
          const page = doc.getPages()[t.pageIndex];
          if (!page) continue;
          const pad = Math.max(Math.min(t.rect.width, t.rect.height) * 0.06, 1);
          page.drawImage(imgs[t.name], {
            x: t.rect.x + pad,
            y: t.rect.y + pad,
            width: Math.max(t.rect.width - pad * 2, 1),
            height: Math.max(t.rect.height - pad * 2, 1)
          });
        }
      } catch (err) {
        console.warn('Firma non applicata', err);
      }
    }
    const bytes = await doc.save();
    const dot = pdf.name.lastIndexOf('.');
    const name = (dot > 0 ? pdf.name.slice(0, dot) : pdf.name) + '-compilato.pdf';
    out.push({ name, bytes, hash: await sha256Hex(bytes) });
  }
  return out;
}

async function sendEmail() {
  const to = $('email-to').value.trim();
  const subject = $('email-subject').value.trim();
  const body = ($('email-body').value + '\n\n' + (state.settings.signature || '')).trim();
  const st = $('send-status');
  if (!to) {
    status(st, 'Inserisci il destinatario.', 'err');
    return;
  }
  if (!apiBase()) {
    status(st, 'Nessun server di invio configurato (vedi Impostazioni).', 'err');
    return;
  }
  $('btn-send').disabled = true;
  status(st, 'Compilo i PDF e preparo l’invio…', 'info');
  try {
    const files = await compilePdfs();
    const hashNotes = [];
    if (state.settings.otsEnabled !== false) {
      showLoader('Certificazione su blockchain (OpenTimestamps)…');
      for (const f of files) {
        if (!f.hash) continue;
        const ots = await otsStamp(f.hash);
        if (ots) {
          f.ots = ots;
          hashNotes.push(f.name + ' — SHA-256 ' + f.hash + ' — proof OpenTimestamps allegata (.ots), ancoraggio Bitcoin entro ore.');
        } else {
          hashNotes.push(f.name + ' — SHA-256 ' + f.hash + ' — proof non disponibile, hash registrato in questa email.');
        }
      }
    }
    const runId = await archiveAdd({
      project: state.project || 'Senza progetto',
      date: new Date().toISOString(),
      files: files.map((f) => ({ name: f.name, bytes: f.bytes, ots: f.ots || null })),
      sent: false
    });
    const attachments = files.map((f) => ({ filename: f.name, content: bytesToB64(f.bytes) }));
    for (const f of files) {
      if (f.ots) attachments.push({ filename: f.name + '.ots', content: bytesToB64(f.ots) });
    }
    const payload = {
      to,
      subject,
      body: hashNotes.length ? body + '\n\n🔐 Integrità documenti (SHA-256):\n' + hashNotes.join('\n') : body,
      attachments
    };
    showLoader('Invio in corso…');
    let r = await sendOnce(payload);
    if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
      const woken = await wakeServer();
      if (woken) {
        setLoaderText('Server pronto, invio in corso…');
        r = await sendOnce(payload);
      }
    }
    hideLoader();
    if (r.ok) {
      await archivePut({ id: runId, project: state.project || 'Senza progetto', date: new Date().toISOString(), files: files.map((f) => ({ name: f.name, bytes: f.bytes })), sent: true });
      status(st, '✅ Email inviata a ' + to + ' con ' + payload.attachments.length + ' PDF allegati. Salvata nell\'archivio.', 'ok');
      state.questions = [];
      state.pdfs.forEach((p) => (p.compiled = true));
      renderArchive();
    } else {
      throw new Error(r.data.error || (r.status ? 'Errore del server (' + r.status + ')' : 'Server non raggiungibile'));
    }
  } catch (err) {
    hideLoader();
    status(st, '❌ ' + err.message, 'err');
    updateFallback();
  }
  $('btn-send').disabled = false;
}

async function sharePdfs() {
  const st = $('send-status');
  try {
    status(st, 'Compilo i PDF…', 'info');
    const files = await compilePdfs();
    await archiveAdd({
      project: state.project || 'Senza progetto',
      date: new Date().toISOString(),
      files: files.map((f) => ({ name: f.name, bytes: f.bytes })),
      sent: false
    });
    renderArchive();
    const shareFiles = files.map((f) => new File([f.bytes], f.name, { type: 'application/pdf' }));
    const to = $('email-to').value.trim();
    const subject = $('email-subject').value.trim();
    const body = ($('email-body').value + '\n\n' + (state.settings.signature || '')).trim();
    if (navigator.canShare && navigator.canShare({ files: shareFiles })) {
      await navigator.share({ files: shareFiles, title: subject, text: body });
      status(st, 'PDF condivisi: completa l\u2019invio dall\u2019app email.', 'ok');
    } else {
      downloadPdfs();
      const url = 'mailto:' + encodeURIComponent(to) + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
      location.href = url;
      status(st, 'PDF scaricati: allegali manualmente all\u2019email aperta.', 'info');
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    status(st, '❌ ' + err.message, 'err');
  }
}

function downloadPdfs() {
  compilePdfs().then((files) => {
    for (const f of files) {
      const blob = new Blob([f.bytes], { type: 'application/pdf' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = f.name;
      a.click();
      URL.revokeObjectURL(a.href);
    }
  });
}

/* ---------- settings screen ---------- */

function renderSettings() {
  renderServiceSettings();
  $('set-api').value = state.settings.apiBase;
  $('set-recipient').value = state.settings.recipient;
  $('set-subject').value = state.settings.subject;
  $('set-signature').value = state.settings.signature;
  $('set-primary').value = state.settings.theme.primary;
  $('set-accent').value = state.settings.theme.accent;
  $('set-sign-enabled').checked = state.settings.signEnabled !== false;
  $('set-ots-enabled').checked = state.settings.otsEnabled !== false;
  applyLogo();
  const wrap = $('profile-fields');
  wrap.innerHTML = '';
  for (const p of PROFILE_KEYS) {
    const label = document.createElement('label');
    label.textContent = p.label;
    const input = document.createElement('input');
    input.type = 'text';
    input.value = state.settings.profile[p.key] || '';
    input.addEventListener('change', () => {
      state.settings.profile[p.key] = input.value.trim();
      saveSettings();
    });
    label.appendChild(input);
    wrap.appendChild(label);
  }
}

function applySettingsFromForm() {
  state.settings.apiBase = $('set-api').value.trim();
  state.settings.recipient = $('set-recipient').value.trim();
  state.settings.subject = $('set-subject').value.trim();
  state.settings.signature = $('set-signature').value;
  state.settings.signEnabled = $('set-sign-enabled').checked;
  state.settings.otsEnabled = $('set-ots-enabled').checked;
  saveSettings();
}

async function testApi() {
  applySettingsFromForm();
  const st = $('api-status');
  const base = apiBase();
  if (!base) {
    status(st, 'Nessun URL API impostato: se l\u2019app è servita dal server stesso, lo stesso dominio verrà usato.', 'info');
    return;
  }
  status(st, 'Verifico…', 'info');
  try {
    const res = await fetch(base + '/health');
    const data = await res.json();
    if (res.ok && data.ok) status(st, '✅ Server raggiungibile e pronto a inviare.', 'ok');
    else throw new Error(data.error || 'Risposta inattesa');
  } catch (err) {
    status(st, '❌ Server non raggiungibile: ' + err.message, 'err');
  }
}

/* ---------- analisi aziendale (Matrice di Kairos) ---------- */

function analisiCurrentStep() {
  const a = state.analisi;
  if (!a.history.length) return { type: 'crit', itemIndex: 0 };
  const last = a.history[a.history.length - 1];
  if (last.type === 'crit') return { type: 'impact', itemIndex: last.itemIndex };
  if (last.type === 'impact') return { type: 'readiness', itemIndex: last.itemIndex };
  if (last.type === 'readiness') return { type: 'more', itemIndex: last.itemIndex };
  return { type: 'done' };
}

function startAnalisi() {
  const company = $('analisi-company').value.trim();
  if (!company) {
    status($('home-status'), 'Indica l\u2019azienda (o il contesto) prima di iniziare.', 'err');
    return;
  }
  state.analisi = { company, items: [], history: [] };
  show('analisi-quiz');
  renderAnalisiStep();
}

function analisiBack() {
  const a = state.analisi;
  if (!a || !a.history.length) {
    show('analisi');
    return;
  }
  const last = a.history.pop();
  if (last.type === 'crit') a.items.splice(last.itemIndex, 1);
  renderAnalisiStep();
}

function mkAnalisiBtn(label, cls, fn) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = label;
  b.addEventListener('click', fn);
  return b;
}

function analisiChoice(area, options, current, onPick) {
  const group = document.createElement('div');
  group.className = 'choice-group';
  for (const opt of options) {
    const b = mkAnalisiBtn(opt.label, '', () => onPick(opt.value));
    if (current === opt.value) b.classList.add('selected');
    group.appendChild(b);
  }
  area.appendChild(group);
}

function renderAnalisiStep() {
  const a = state.analisi;
  const step = analisiCurrentStep();
  if (step.type === 'done') {
    renderAnalisiResults();
    return;
  }
  const type = $('analisi-q-type');
  const label = $('analisi-q-label');
  const hint = $('analisi-q-hint');
  const area = $('analisi-q-area');
  const nav = $('analisi-nav');
  area.innerHTML = '';
  nav.innerHTML = '';
  const done = a.history.length;
  $('analisi-progress-fill').style.width = Math.round((done / (done + 3)) * 100) + '%';
  $('analisi-progress-text').textContent = 'Criticit\u00e0 ' + (step.itemIndex + 1);
  $('btn-analisi-back').classList.toggle('hidden', !a.history.length);
  if (step.type === 'crit') {
    type.textContent = 'Criticit\u00e0 n. ' + (step.itemIndex + 1);
    label.textContent = 'Quale criticit\u00e0 vuoi mappare?';
    hint.textContent = 'Processo lento, costo che cresce, reparti che comunicano male, attivit\u00e0 che frena l\u2019azienda: descrivila in una frase.';
    const input = document.createElement('input');
    input.type = 'text';
    input.id = 'analisi-crit-input';
    input.autocomplete = 'off';
    input.placeholder = 'Es. Ordini gestiti su carta, tempi lunghi di risposta\u2026';
    input.value = (a.items[step.itemIndex] && a.items[step.itemIndex].text) || '';
    area.appendChild(input);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') confirmAnalisiCrit(input.value); });
    nav.appendChild(mkAnalisiBtn('Conferma criticit\u00e0 \u2192', 'btn btn-primary', () => confirmAnalisiCrit(input.value)));
    setTimeout(() => input.focus(), 60);
  } else if (step.type === 'impact') {
    type.textContent = 'Criticit\u00e0 n. ' + (step.itemIndex + 1) + ' \u00b7 1 di 2';
    label.textContent = 'Quanto impatto ha sull\u2019azienda?';
    hint.textContent = '\u201c' + a.items[step.itemIndex].text + '\u201d';
    analisiChoice(area,
      [{ label: 'Alto \u2014 frena risultati o margini', value: 'alto' }, { label: 'Basso \u2014 fastidio, non priorit\u00e0', value: 'basso' }],
      a.items[step.itemIndex].impact,
      (v) => { a.items[step.itemIndex].impact = v; a.history.push({ type: 'impact', itemIndex: step.itemIndex, value: v }); renderAnalisiStep(); });
  } else if (step.type === 'readiness') {
    type.textContent = 'Criticit\u00e0 n. ' + (step.itemIndex + 1) + ' \u00b7 2 di 2';
    label.textContent = 'Quanto \u00e8 pronta l\u2019organizzazione ad affrontarla?';
    hint.textContent = 'Persone, strumenti e procedure per affrontarla adesso.';
    analisiChoice(area,
      [{ label: 'Alta \u2014 si pu\u00f2 partire subito', value: 'alta' }, { label: 'Bassa \u2014 serve preparare prima', value: 'bassa' }],
      a.items[step.itemIndex].readiness,
      (v) => { a.items[step.itemIndex].readiness = v; a.history.push({ type: 'readiness', itemIndex: step.itemIndex, value: v }); renderAnalisiStep(); });
  } else if (step.type === 'more') {
    type.textContent = 'Riepilogo';
    label.textContent = 'Criticit\u00e0 mappate: ' + a.items.length;
    hint.textContent = 'Vuoi aggiungere un\u2019altra criticit\u00e0, o vai alla matrice?';
    nav.appendChild(mkAnalisiBtn('\uff0b Aggiungi un\u2019altra', 'btn btn-secondary', () => {
      a.history.push({ type: 'more', value: 'si' });
      renderAnalisiStep();
    }));
    nav.appendChild(mkAnalisiBtn('Vai alla matrice \u2192', 'btn btn-primary', () => {
      a.history.push({ type: 'more', value: 'no' });
      renderAnalisiStep();
    }));
  }
}

function confirmAnalisiCrit(text) {
  const a = state.analisi;
  const clean = String(text || '').trim();
  if (!clean) {
    alert('Descrivi la criticit\u00e0 in una frase prima di confermare.');
    return;
  }
  const step = analisiCurrentStep();
  if (!a.items[step.itemIndex]) a.items[step.itemIndex] = { text: clean, impact: '', readiness: '' };
  else a.items[step.itemIndex].text = clean;
  a.history.push({ type: 'crit', itemIndex: step.itemIndex, value: clean });
  renderAnalisiStep();
}

function analisiQuadrant(item) {
  if (item.impact === 'alto' && item.readiness === 'alta') return 'kairos';
  if (item.impact === 'alto') return 'prepara';
  if (item.readiness === 'alta') return 'quickwin';
  return 'nonprior';
}

const KAIROS_PLAN = [
  { key: 'kairos', tag: 'Kair\u00f3s Autentico', why: 'Impatto alto e organizzazione pronta: \u00e8 il momento giusto per agire.' },
  { key: 'quickwin', tag: 'Quick Win', why: 'Risultato rapido e visibile: utile per costruire fiducia nel cambiamento.' },
  { key: 'prepara', tag: 'Prepara le condizioni', why: 'Impatto alto ma prontezza bassa: costruisci l\u2019organizzazione prima di affrontarlo.' },
  { key: 'nonprior', tag: 'Non prioritario', why: 'N\u00e9 urgente n\u00e9 determinante: si registra e si rivaluta pi\u00f9 avanti.' }
];

function renderAnalisiResults() {
  const a = state.analisi;
  for (const q of ['kairos', 'prepara', 'quickwin', 'nonprior']) {
    $('kx-' + q).innerHTML = '';
  }
  for (const item of a.items) {
    const chip = document.createElement('span');
    chip.className = 'kx-chip';
    chip.textContent = item.text;
    chip.title = item.text;
    $('kx-' + analisiQuadrant(item)).appendChild(chip);
  }
  const counts = {};
  for (const item of a.items) counts[analisiQuadrant(item)] = (counts[analisiQuadrant(item)] || 0) + 1;
  $('analisi-summary').textContent = a.company + ' \u00b7 ' + a.items.length + ' criticit\u00e0 mappate \u00b7 Kair\u00f3s ' + (counts.kairos || 0) + ' \u00b7 Quick Win ' + (counts.quickwin || 0) + ' \u00b7 Prepara ' + (counts.prepara || 0) + ' \u00b7 Non prioritario ' + (counts.nonprior || 0);
  const plan = $('analisi-plan');
  plan.innerHTML = '';
  for (const g of KAIROS_PLAN) {
    const items = a.items.filter((it) => analisiQuadrant(it) === g.key);
    if (!items.length) continue;
    const li = document.createElement('li');
    li.innerHTML = '<strong>' + g.tag + '</strong> \u2014 ' + g.why;
    const ul = document.createElement('ul');
    for (const it of items) {
      const sub = document.createElement('li');
      sub.textContent = it.text;
      ul.appendChild(sub);
    }
    li.appendChild(ul);
    plan.appendChild(li);
  }
  if (!$('analisi-email-subject').value) $('analisi-email-subject').value = 'Analisi Aziendale \u2014 ' + a.company;
  if (!$('analisi-email-body').value) {
    $('analisi-email-body').value = 'In allegato la prima diagnosi di ' + a.company + ' con la Matrice di Kairos: ' + a.items.length + ' criticit\u00e0 mappate e piano di intervento consigliato.\n\n' + (state.settings.signature || '');
  }
  if (!$('analisi-email-to').value && state.settings.recipient) $('analisi-email-to').value = state.settings.recipient;
  show('analisi-result');
}

function sanitizePdfText(text) {
  let t = String(text)
    .replace(/[\u2018\u2019\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201e]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2192/g, '->')
    .replace(/\u00a0/g, ' ');
  return stripAccents(t).replace(/[^\u0009\u000a\u0020-\u007e\u00a1-\u00ff\u20ac\u20a1\u20a2\u20a3\u20a4\u20a6\u20a7\u20a8\u20a9\u20aa\u20ab\u20ac]/g, '');
}

function wrapPdfText(text, font, size, maxWidth) {
  const words = sanitizePdfText(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const cand = line ? line + ' ' + w : w;
    if (font.widthOfTextAtSize(cand, size) <= maxWidth) line = cand;
    else {
      if (line) lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

async function generateAnalisiReport() {
  await loadPdfLib();
  const lib = window.PDFLib;
  const a = state.analisi;
  const W = 595.28, H = 841.89, M = 48;
  const doc = await lib.PDFDocument.create();
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  const bold = await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const indigo = lib.rgb(0.263, 0.22, 0.792);
  const indigoDark = lib.rgb(0.192, 0.18, 0.506);
  const gold = lib.rgb(0.831, 0.686, 0.216);
  const tint = (r, g, b) => lib.rgb(0.88 + (r - 0.88) * 0.2, 0.88 + (g - 0.88) * 0.2, 0.88 + (b - 0.88) * 0.2);

  let page = doc.addPage([W, H]);
  let y = H;

  const newPage = () => { page = doc.addPage([W, H]); y = H - M; };
  const need = (h) => { if (y - h < M + 40) newPage(); };
  const line = (text, x, yy, size, f, color) => page.drawText(text, { x, y: yy, size, font: f, color });

  page.drawRectangle({ x: 0, y: H - 130, width: W, height: 130, color: indigoDark });
  page.drawRectangle({ x: 0, y: H - 134, width: W, height: 4, color: gold });
  line('ANALISI AZIENDALE', M, H - 62, 24, bold, lib.rgb(1, 1, 1));
  line('Prima diagnosi - Matrice di Kairos', M, H - 84, 12, font, lib.rgb(0.85, 0.86, 0.97));
  const dateStr = new Date().toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
  line(sanitizePdfText(a.company), M, H - 112, 14, bold, lib.rgb(0.831, 0.757, 0.42));
  line(dateStr, W - M - font.widthOfTextAtSize(dateStr, 10), H - 112, 10, font, lib.rgb(0.7, 0.72, 0.85));
  y = H - 170;

  line('Matrice di Kairos', M, y, 14, bold, indigoDark);
  y -= 14;
  const qW = (W - M * 2 - 10) / 2, qH = 128;
  const quads = [
    { key: 'prepara', x: M, top: 1, fill: lib.rgb(0.86, 0.86, 0.95), title: 'Prepara le condizioni', sub: 'Impatto alto - Prontezza bassa', color: indigoDark },
    { key: 'kairos', x: M + qW + 10, top: 1, fill: lib.rgb(0.9, 0.9, 0.99), title: "Kair\u00f3s Autentico", sub: 'Impatto alto - Prontezza alta', color: indigo },
    { key: 'nonprior', x: M, top: 0, fill: lib.rgb(0.92, 0.92, 0.94), title: 'Non prioritario', sub: 'Impatto basso - Prontezza bassa', color: lib.rgb(0.4, 0.42, 0.5) },
    { key: 'quickwin', x: M + qW + 10, top: 0, fill: lib.rgb(0.97, 0.93, 0.83), title: 'Quick Win', sub: 'Impatto basso - Prontezza alta', color: lib.rgb(0.6, 0.47, 0.09) }
  ];
  for (const q of quads) {
    const qy = y - qH - (1 - q.top) * (qH + 10);
    page.drawRectangle({ x: q.x, y: qy, width: qW, height: qH, color: q.fill, borderColor: q.color, borderWidth: 1 });
    line(q.title, q.x + 10, qy + qH - 20, 10, bold, q.color);
    line(q.sub, q.x + 10, qy + qH - 33, 7.5, font, q.color);
    const items = a.items.filter((it) => analisiQuadrant(it) === q.key);
    let ty = qy + qH - 50;
    for (const it of items) {
      for (const ln of wrapPdfText('\u2022 ' + it.text, font, 8, qW - 20)) {
        if (ty < qy + 8) break;
        line(ln, q.x + 10, ty, 8, font, lib.rgb(0.12, 0.12, 0.2));
        ty -= 11;
      }
      ty -= 2;
    }
    if (!items.length) line('Nessuna criticit\u00e0 in questo quadrante', q.x + 10, qy + qH - 50, 8, font, lib.rgb(0.5, 0.52, 0.6));
  }
  y -= qH * 2 + 28;

  need(60);
  line('Piano di intervento consigliato', M, y, 14, bold, indigoDark);
  y -= 22;
  let n = 0;
  for (const g of KAIROS_PLAN) {
    const items = a.items.filter((it) => analisiQuadrant(it) === g.key);
    if (!items.length) continue;
    need(50);
    n++;
    line(n + '. ' + g.tag, M, y, 11, bold, g.key === 'quickwin' ? lib.rgb(0.6, 0.47, 0.09) : indigo);
    y -= 14;
    for (const ln of wrapPdfText(g.why, font, 9, W - M * 2)) { line(ln, M + 14, y, 9, font, lib.rgb(0.35, 0.37, 0.45)); y -= 12; }
    for (const it of items) {
      for (const ln of wrapPdfText('- ' + it.text, font, 9, W - M * 2 - 14)) {
        need(30);
        line(ln, M + 28, y, 9, font, lib.rgb(0.12, 0.12, 0.2));
        y -= 12;
      }
    }
    y -= 8;
  }

  need(80);
  page.drawRectangle({ x: M, y: y - 46, width: W - M * 2, height: 50, color: lib.rgb(0.97, 0.95, 0.88), borderColor: gold, borderWidth: 0.8 });
  line('Nota di metodo', M + 10, y - 8, 9, bold, lib.rgb(0.6, 0.47, 0.09));
  const disclaimer = wrapPdfText('Prima analisi indicativa basata sulle criticit\u00e0 mappate in intervista: non sostituisce la diagnosi approfondita V6 Impresa (v6impresa.it).', font, 8, W - M * 2 - 20);
  let dy = y - 22;
  for (const ln of disclaimer) { line(ln, M + 10, dy, 8, font, lib.rgb(0.35, 0.32, 0.2)); dy -= 11; }

  const bytes = await doc.save();
  const hash = await sha256Hex(bytes);
  const safeName = a.company.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'azienda';
  const name = 'Analisi-' + safeName + '-' + new Date().toISOString().slice(0, 10) + '.pdf';
  return { name, bytes, hash, notes: buildAnalisiBody(a) };
}

function buildAnalisiBody(a) {
  const counts = {};
  for (const item of a.items) counts[analisiQuadrant(item)] = (counts[analisiQuadrant(item)] || 0) + 1;
  const rows = KAIROS_PLAN
    .map((g) => g.tag + ': ' + (counts[g.key] || 0))
    .join(' | ');
  return 'Matrice di Kairos - ' + rows;
}

async function downloadAnalisiReport() {
  if (!state.analisi) return;
  showLoader('Genero il report PDF\u2026');
  try {
    const rep = await generateAnalisiReport();
    hideLoader();
    const url = URL.createObjectURL(new Blob([rep.bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = rep.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (err) {
    hideLoader();
    status($('analisi-status'), '\u274c Errore nella generazione: ' + err.message, 'err');
  }
}

async function sendAnalisi() {
  const a = state.analisi;
  const to = $('analisi-email-to').value.trim();
  const subject = $('analisi-email-subject').value.trim() || 'Analisi Aziendale - ' + a.company;
  const body = $('analisi-email-body').value;
  const st = $('analisi-status');
  if (!to) { status(st, 'Inserisci il destinatario.', 'err'); return; }
  if (!apiBase()) { status(st, 'Nessun server di invio configurato (vedi Impostazioni).', 'err'); return; }
  $('btn-analisi-send').disabled = true;
  showLoader('Genero il report PDF\u2026');
  try {
    const rep = await generateAnalisiReport();
    const hashNotes = [];
    let ots = null;
    if (state.settings.otsEnabled !== false) {
      setLoaderText('Certificazione su blockchain (OpenTimestamps)\u2026');
      ots = await otsStamp(rep.hash);
      hashNotes.push(rep.name + ' - SHA-256 ' + rep.hash + (ots ? ' - proof OpenTimestamps allegata (.ots), ancoraggio Bitcoin entro ore.' : ' - proof non disponibile, hash registrato in questa email.'));
    }
    const runId = await archiveAdd({
      project: 'Analisi ' + a.company,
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
      await archivePut({ id: runId, project: 'Analisi ' + a.company, date: new Date().toISOString(), files: [{ name: rep.name, bytes: rep.bytes }], sent: true });
      status(st, '\u2705 Report inviato a ' + to + ' e salvato nell\u2019archivio.', 'ok');
      renderArchive();
    } else {
      throw new Error(r.data.error || (r.status ? 'Errore del server (' + r.status + ')' : 'Server non raggiungibile'));
    }
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
  $('btn-analisi-send').disabled = false;
}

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
  if (s.company && !$('contab-company').value) $('contab-company').value = s.company;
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
  if (!supplier && !total) throw new Error('FatturaPA non riconosciuta');
  if (!total) throw new Error('ImportoTotaleDocumento mancante');
  return { supplier, number, date, total, vatPct, description };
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

/* ---------- backup & ripristino dati ---------- */

function b64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function backupEncode(value) {
  if (value instanceof Uint8Array) return { __b64: bytesToB64(value) };
  if (Array.isArray(value)) return value.map(backupEncode);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = backupEncode(value[k]);
    return out;
  }
  return value;
}

function backupDecode(value) {
  if (Array.isArray(value)) return value.map(backupDecode);
  if (value && typeof value === 'object') {
    if (typeof value.__b64 === 'string') return b64ToBytes(value.__b64);
    const out = {};
    for (const k of Object.keys(value)) out[k] = backupDecode(value[k]);
    return out;
  }
  return value;
}

async function dbClear(store) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).clear();
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}

async function movPut(rec) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(MOVEMENTS, 'readwrite').objectStore(MOVEMENTS).put(rec);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}

const BACKUP_SETTINGS_KEYS = ['pdf-compilatore-settings', CONTAB_KEY, CONTAB_EVENTS_KEY];

async function exportBackup() {
  const st = $('backup-status');
  showLoader('Preparo il backup\u2026');
  try {
    const [pdfs, archive, moves] = await Promise.all([dbAll(), archiveAll(), movAll()]);
    const settings = {};
    for (const k of BACKUP_SETTINGS_KEYS) {
      const raw = localStorage.getItem(k);
      if (raw) settings[k] = JSON.parse(raw);
    }
    const data = {
      app: 'pwa-v6-document',
      version: 1,
      date: new Date().toISOString(),
      pdfs: backupEncode(pdfs),
      archive: backupEncode(archive),
      movements: backupEncode(moves),
      settings
    };
    hideLoader();
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'backup-pwa-v6-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    status(st, '\u2705 Backup esportato: ' + pdfs.length + ' PDF, ' + archive.length + ' documenti in archivio, ' + moves.length + ' movimenti.', 'ok');
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function importBackup(file) {
  const st = $('backup-status');
  if (!file) return;
  if (!confirm('Il ripristino sostituisce tutti i dati attuali (PDF, archivio, movimenti, impostazioni). Continuare?')) return;
  showLoader('Ripristino dal backup\u2026');
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'pwa-v6-document' || !data.version) throw new Error('File non riconosciuto come backup di questa app');
    await dbClear(STORE);
    await dbClear(ARCHIVE);
    await dbClear(MOVEMENTS);
    let nPdfs = 0, nArch = 0, nMov = 0;
    for (const rec of backupDecode(data.pdfs || [])) { await dbPut(rec); nPdfs++; }
    for (const rec of backupDecode(data.archive || [])) { await archivePut(rec); nArch++; }
    for (const rec of backupDecode(data.movements || [])) { await movPut(rec); nMov++; }
    for (const k of BACKUP_SETTINGS_KEYS) {
      if (data.settings && data.settings[k]) localStorage.setItem(k, JSON.stringify(data.settings[k]));
    }
    loadSettings();
    applyTheme();
    applyLogo();
    renderSettings();
    renderServices();
    renderArchive();
    await renderMovements();
    hideLoader();
    status(st, '\u2705 Ripristino completato: ' + nPdfs + ' PDF, ' + nArch + ' documenti, ' + nMov + ' movimenti.', 'ok');
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

/* ---------- init ---------- */

function bind() {
  $('btn-add-pdf').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', (e) => {
    addPdfFiles(Array.from(e.target.files));
    e.target.value = '';
  });
  $('btn-start').addEventListener('click', startQuiz);
  $('btn-next').addEventListener('click', nextQuestion);
  $('btn-back').addEventListener('click', prevQuestion);
  $('btn-skip').addEventListener('click', skipQuestion);
  $('btn-send').addEventListener('click', sendEmail);
  $('btn-sign-ok').addEventListener('click', confirmSignature);
  $('btn-sign-clear').addEventListener('click', () => {
    if (signPad) signPad.clear();
  });
  $('btn-sign-skip').addEventListener('click', skipSignature);
  $('btn-analisi-start').addEventListener('click', startAnalisi);
  $('btn-analisi-back').addEventListener('click', analisiBack);
  $('btn-analisi-send').addEventListener('click', sendAnalisi);
  $('btn-analisi-download').addEventListener('click', downloadAnalisiReport);
  $('btn-bp-start').addEventListener('click', startBp);
  $('bp-company').addEventListener('keydown', (e) => { if (e.key === 'Enter') startBp(); });
  $('btn-bp-back').addEventListener('click', bpBack);
  $('btn-bp-send').addEventListener('click', sendBp);
  $('btn-bp-download').addEventListener('click', downloadBpReport);
  $('contab-company').addEventListener('change', contabSaveSettings);
  $('contab-kind').addEventListener('change', fillContabCats);
  $('btn-contab-mov').addEventListener('click', addContabMovement);
  $('btn-contab-photo').addEventListener('click', () => $('contab-photo-input').click());
  $('contab-photo-input').addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    handleContabPhoto(f);
  });
  $('btn-contab-file').addEventListener('click', () => $('contab-file-input').click());
  $('contab-file-input').addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    handleContabFile(f);
  });
  $('btn-contab-forecast-go').addEventListener('click', () => {
    const s = contabSettings();
    const b = s.budget || {};
    if (b.revMonthly) $('contab-rev-monthly').value = String(b.revMonthly);
    if (b.revGrowth !== undefined) $('contab-rev-growth').value = String(b.revGrowth);
    if (b.fixedCost !== undefined) $('contab-fixed').value = String(b.fixedCost);
    if (b.variablePct !== undefined) $('contab-var').value = String(b.variablePct);
    if (b.vatRate !== undefined) $('contab-vat-rate').value = String(b.vatRate);
    if (b.scenarioPct !== undefined) $('contab-scen').value = String(b.scenarioPct);
    if (b.collectDelay !== undefined) $('contab-collect').value = String(b.collectDelay);
    if (b.payDelay !== undefined) $('contab-pay').value = String(b.payDelay);
    show('contab-forecast');
  });
  $('btn-contab-calc').addEventListener('click', renderContabForecast);
  $('btn-contab-send').addEventListener('click', sendContab);
  $('btn-contab-download').addEventListener('click', downloadContabReport);
  $('btn-contab-csv').addEventListener('click', async () => contabDownloadSeries(await contabSeries(), 'csv'));
  $('btn-contab-json').addEventListener('click', async () => contabDownloadSeries(await contabSeries(), 'json'));
  $('btn-contab-ts').addEventListener('click', contabRequestForecast);
  $('contab-ts-url').addEventListener('change', contabSaveSettings);
  $('btn-contab-import').addEventListener('click', () => $('contab-import-input').click());
  $('contab-import-input').addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    handleContabImport(f);
  });
  $('btn-contab-import-send').addEventListener('click', contabRegisterImportRows);
  $('btn-contab-ev-add').addEventListener('click', addContabEvent);
  $('btn-contab-ics').addEventListener('click', downloadContabIcs);
  $('btn-contab-zip').addEventListener('click', exportAccountantZip);
  $('btn-contab-relazione').addEventListener('click', downloadExpenseReport);
  $('btn-backup-export').addEventListener('click', exportBackup);
  $('btn-backup-import').addEventListener('click', () => $('backup-input').click());
  $('backup-input').addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    importBackup(f);
  });
  $('btn-fallback').addEventListener('click', sharePdfs);
  $('btn-download').addEventListener('click', downloadPdfs);
  $('btn-restart').addEventListener('click', () => {
    $('send-status').classList.add('hidden');
    renderHome().then(() => show('home'));
  });
  $('btn-settings').addEventListener('click', () => {
    renderSettings();
    show('settings');
  });
  $('btn-settings-back').addEventListener('click', () => {
    applySettingsFromForm();
    updateFallback();
    renderHome().then(() => show('home'));
  });
  $('btn-test-api').addEventListener('click', testApi);
  $('btn-upload-logo').addEventListener('click', () => $('logo-input').click());
  $('logo-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const bytes = await normalizeLogo(file);
      await dbPut({ name: '__logo__', bytes, size: bytes.length });
      await applyLogo();
    } catch (err) {
      alert('Logo non valido: ' + err.message);
    }
  });
  $('btn-remove-logo').addEventListener('click', async () => {
    await dbDelete('__logo__');
    await applyLogo();
  });
  document.querySelectorAll('.swatch').forEach((b) => b.addEventListener('click', () => {
    $('set-primary').value = b.dataset.p;
    $('set-accent').value = b.dataset.a;
    applyThemeFromInputs(true);
  }));
  $('set-primary').addEventListener('input', () => applyThemeFromInputs(false));
  $('set-accent').addEventListener('input', () => applyThemeFromInputs(false));
  $('set-primary').addEventListener('change', () => {
    applyThemeFromInputs(true);
    updatePwaManifest();
  });
  $('set-accent').addEventListener('change', () => applyThemeFromInputs(true));
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

loadSettings();
applyTheme();
bind();
applyLogo();
renderHome().then(() => show('home'));
renderServices();
