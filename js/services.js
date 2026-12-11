/* PWA V6 — Hub servizi, home e schermata impostazioni */

import { renderArchive } from './compilatore.js';
import { renderContab } from './contab.js';
import { renderMagazzino } from './magazzino.js';
import { renderGestione } from './gestione.js';
import { PROFILE_KEYS, apiBase, applyLogo, extractQuestions, saveSettings, show, state, status } from './core.js';
import { prefillAnalisi, renderProfile } from './profile.js';
import { dbAll, dbDelete, dbPut } from './db.js';

/* ---------- servizi ---------- */

const PLANES = [
  { key: 'gestione', title: '\U0001F3E2 Gestione azienda', grid: 'services-grid-gestione' },
  { key: 'studio', title: '\U0001F9ED Studio & consulenza', grid: 'services-grid-studio' },
  { key: 'util', title: '\U0001F527 Strumenti', grid: 'services-grid-util' }
];

const SERVICES = [
  { id: 'profilo', plane: 'gestione', name: 'Profilo Azienda', glyph: '\ud83c\udfe2', gradient: 'svc-gold', available: true, hint: 'Anagrafica unica, clienti e fornitori (Data Core)' },
  { id: 'contab', plane: 'gestione', name: 'Contabilit\u00e0 & Previsionale', glyph: '\ud83d\udcb0', gradient: 'svc-gold', available: true, hint: 'Prima nota, cash flow e budget a 12 mesi' },
  { id: 'v6sign', plane: 'gestione', name: 'V6 Sign \u2014 Gestione', glyph: '\u270d\ufe0f', gradient: 'svc-indigo', available: true, hint: 'Libreria modelli PDF e documenti firmati' },
  { id: 'magazzino', plane: 'gestione', name: 'Magazzino & DDT', glyph: '\ud83d\udce6', gradient: 'svc-indigo', available: true, hint: 'Articoli, giacenze, movimenti e DDT in PDF' },
  { id: 'analisi', plane: 'studio', name: 'Analisi Aziendale', glyph: '\ud83d\udcca', gradient: 'svc-indigo', available: true, hint: 'Diagnosi Kairos e piano di intervento sui clienti' },
  { id: 'bp', plane: 'studio', name: 'Business Plan', glyph: '\ud83d\udcc8', gradient: 'svc-gold', available: true, hint: 'VAN, TIR, Payback e DSCR del progetto' },
  { id: 'cassetto-fiscale', plane: 'studio', name: 'Valutazione Cassetto Fiscale', glyph: '\ud83d\uddc2\ufe0f', gradient: 'svc-gold', available: false, hint: 'In arrivo' },
  { id: 'pdf', plane: 'util', name: 'PDF Compilatore', glyph: '\ud83d\udcc4', gradient: 'svc-indigo', available: true, hint: 'Compila moduli e invia via email' },
  { id: 'telefonia', plane: 'util', name: 'Telefonia IP', glyph: '\ud83d\udcde', gradient: 'svc-indigo', available: true, hint: 'Chiamate VoIP con Linphone (app open source)' }
];

function serviceEnabled(id) {
  return state.settings.services[id] !== false;
}

function renderServices() {
  for (const p of PLANES) {
    const grid = $(p.grid);
    if (!grid) continue;
    grid.innerHTML = '';
    for (const s of SERVICES.filter((s) => s.plane === p.key && serviceEnabled(s.id))) {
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
  }
  const pdfOn = serviceEnabled('pdf');
  $('card-pdf').classList.toggle('hidden', !pdfOn);
  $('archive-card').classList.toggle('hidden', !pdfOn);
}

function openService(s) {
  if (s.id === 'profilo') {
    show('profile');
    renderProfile();
    return;
  }
  if (s.id === 'analisi') {
    show('analisi');
    prefillAnalisi();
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
  if (s.id === 'v6sign') {
    renderGestione();
    return;
  }
  if (s.id === 'magazzino') {
    show('magazzino');
    renderMagazzino();
    return;
  }
  if (s.id === 'telefonia') {
    const before = Date.now();
    window.location.href = 'linphone://';
    setTimeout(() => {
      if (!document.hidden && Date.now() - before < 3000) {
        status($('home-status'), '\ud83d\udcde Linphone non risulta installato: installalo gratuitamente dal Play Store / App Store (client SIP open source) e riprova.', 'err');
      }
    }, 1500);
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
  let lastPlane = null;
  for (const s of SERVICES) {
    if (s.plane !== lastPlane) {
      lastPlane = s.plane;
      const head = document.createElement('div');
      head.className = 'pdf-meta';
      head.style.margin = '6px 0 2px';
      head.textContent = (PLANES.find((p) => p.key === s.plane) || {}).title || '';
      wrap.appendChild(head);
    }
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

export { PLANES, SERVICES, addPdfFiles, applySettingsFromForm, openService, renderHome, renderServiceSettings, renderServices, renderSettings, serviceEnabled, testApi };
