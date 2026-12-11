/* PWA V6 — Stato, helper, impostazioni, tema/logo, loader e server di invio */

import { dbAll } from './db.js';

/* PDF Compilatore — PWA client */
'use strict';

const PDFLIB_URL = 'https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js';
const SIGNPAD_URL = 'https://unpkg.com/signature_pad@5/dist/signature_pad.umd.min.js';
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
const JSBARCODE_URL = 'https://unpkg.com/jsbarcode@3.11.6/dist/JsBarcode.ean-upc.min.js';
const JSBARCODE_ALL_URL = 'https://unpkg.com/jsbarcode@3.11.6/dist/JsBarcode.all.min.js';
const ZXING_URL = 'https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js';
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

const DEFAULT_API_BASE = 'https://v6-document-api.onrender.com';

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
    services: { pdf: true, analisi: true, bp: true, contab: true, magazzino: true, telefonia: true, profilo: true }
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


/* ---------- helpers ---------- */

const $ = (id) => document.getElementById(id);

function show(screen) {
  for (const s of document.querySelectorAll('.screen')) s.classList.add('hidden');
  $('screen-' + screen).classList.remove('hidden');
  const titles = { home: 'PDF Compilatore', quiz: 'Compilazione', sign: 'Firma', email: 'Email di invio', settings: 'Impostazioni', gestione: 'V6 Sign — Gestione', analisi: 'Analisi Aziendale', 'analisi-quiz': 'Intervista', 'analisi-result': 'Matrice di Kairos', bp: 'Business Plan', 'bp-quiz': 'Dati del piano', 'bp-result': 'Sostenibilità', contab: 'Contabilità & Previsionale', 'contab-forecast': 'Previsionale 12 mesi', magazzino: 'Magazzino & DDT', profile: 'Profilo Azienda' };
  const titleText = $('title-text');
  if (titleText) titleText.textContent = titles[screen] || '';
  const homeBtn = $('btn-home');
  if (homeBtn) homeBtn.classList.toggle('hidden', screen === 'home');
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


/* ---------- settings persistence ---------- */

function loadSettings() {
  try {
    const raw = localStorage.getItem('pdf-compilatore-settings');
    if (raw) Object.assign(state.settings, JSON.parse(raw));
    if (!state.settings.apiBase || !state.settings.apiBase.trim()) state.settings.apiBase = DEFAULT_API_BASE;
    state.settings.theme = Object.assign({ primary: '#4338ca', accent: '#d4af37' }, state.settings.theme || {});
    if (state.settings.signEnabled === undefined) state.settings.signEnabled = true;
    if (state.settings.otsEnabled === undefined) state.settings.otsEnabled = true;
    state.settings.services = Object.assign({ pdf: true, analisi: true, bp: true, contab: true, magazzino: true, telefonia: true, profilo: true }, state.settings.services || {});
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

export { $, JSBARCODE_ALL_URL, JSBARCODE_URL, LOADER_MESSAGES, OTS_CALENDARS, PDFLIB_URL, PROFILE_KEYS, SIGNPAD_URL, TESSERACT_URL, apiBase, applyLogo, applyTheme, applyThemeFromInputs, bytesToB64, checkServerStatus, cssVar, extractQuestions, extractSignatureTargets, fieldInfo, hideLoader, loadPdfLib, loadScript, loadSettings, loadSignaturePad, logoRecord, normalizeLogo, otsStamp, pdfTextValue, prettify, prettySignLabel, profileGuess, renderIcon, saveSettings, sendOnce, setLoaderText, sha256Hex, show, showLoader, state, status, updatePwaManifest, wakeServer, ZXING_URL };
