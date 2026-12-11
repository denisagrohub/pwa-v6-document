/* PWA V6 \u2014 Gestione V6 Sign: libreria modelli PDF e archivio documenti firmati.
 * Schermata dell'azienda (admin) dietro lo stesso token di accesso della PWA:
 * login con codice \u2192 Bearer sulle API /api/app/gestione/* del server. */

import { $, apiBase, show, status } from './core.js';

const LS_KEY = 'v6-sign-access-token';
let tab = 'dashboard';
let modelli = [];
let documenti = [];
let partners = [];

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function getAccess() {
  try { return localStorage.getItem(LS_KEY) || ''; } catch (_) { return ''; }
}

function setAccess(token) {
  try { localStorage.setItem(LS_KEY, token); } catch (_) { /* modalit\u00e0 privata */ }
}

function clearAccess() {
  try { localStorage.removeItem(LS_KEY); } catch (_) { /* ignora */ }
}

async function gestFetch(path, opts) {
  const token = getAccess();
  if (!token) throw Object.assign(new Error('Serve il login azienda'), { needLogin: true });
  const res = await fetch(apiBase() + path, Object.assign({}, opts, {
    headers: Object.assign({ Authorization: 'Bearer ' + token }, (opts && opts.headers) || {})
  }));
  if (res.status === 401) {
    clearAccess();
    throw Object.assign(new Error('Sessione scaduta, rifai il login'), { needLogin: true });
  }
  return res;
}

async function loginGestione() {
  const st = $('gest-status');
  const code = ($('gest-code').value || '').trim();
  if (!code) { status(st, 'Inserisci il codice di accesso.', 'err'); return; }
  status(st, '\ud83d\udd10 Verifico il codice\u2026', 'info');
  try {
    const res = await fetch(apiBase() + '/api/app/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'code', code })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.token) throw new Error(data.error || 'Codice rifiutato');
    setAccess(data.token);
    $('gest-code').value = '';
    status(st, '');
    await renderGestione();
  } catch (err) {
    status(st, '\u274c ' + err.message, 'err');
  }
}

function logoutGestione() {
  clearAccess();
  renderGestione();
}

function fmtDate(ts) {
  if (!ts) return '\u2014';
  try {
    return new Date(ts).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
  } catch (_) { return '\u2014'; }
}

function fmtSize(n) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}

function setGestTab(next) {
  tab = next === 'documenti' || next === 'modelli' ? next : 'dashboard';
  renderTab();
}

function renderTab() {
  const isDash = tab === 'dashboard';
  const isMod = tab === 'modelli';
  $('gest-tab-dashboard').classList.toggle('active', isDash);
  $('gest-tab-modelli').classList.toggle('active', isMod);
  $('gest-tab-documenti').classList.toggle('active', !isDash && !isMod);
  $('gest-pane-dashboard').classList.toggle('hidden', !isDash);
  $('gest-pane-modelli').classList.toggle('hidden', !isMod);
  $('gest-pane-documenti').classList.toggle('hidden', isDash || isMod);
  renderDashboard();
  renderModelli();
  renderDocumenti();
  renderPartners();
}

function renderPartners() {
  const wrap = $('gest-partners-list');
  if (!wrap) return;
  if (!partners.length) {
    wrap.innerHTML = '<p class="hint">Nessuna piattaforma esterna registrata. Le aziende che attivano l\u2019account API su <a href="/partner.html" target="_blank" rel="noopener">/partner.html</a> compaiono qui con la loro chiave (solo impronta) e possono essere revocate.</p>';
    return;
  }
  wrap.innerHTML = '';
  for (const p of partners) {
    const row = document.createElement('div');
    row.className = 'gest-row';
    row.innerHTML =
      '<div class="gest-row-main"><strong>' + esc(p.azienda) + '</strong>' +
      '<span class="hint">' + esc(p.email) + ' \u00b7 chiave ' + esc(p.chiave) + ' \u00b7 piano ' + esc(PIANO_LABEL[p.piano] || p.piano) + '</span>' +
      '<span class="hint">Attivato il ' + fmtDate(p.createdAt) + (p.callbackUrl ? ' \u00b7 webhook configurato' : '') + '</span></div>' +
      '<div class="gest-row-actions">' +
      (p.stato === 'attiva'
        ? '<span class="gest-badge gest-badge-ok">Attiva</span>' +
          '<select class="gest-piano" aria-label="Piano">' +
          Object.keys(PIANO_QUOTA).map((k) => '<option value="' + k + '"' + (k === p.piano ? ' selected' : '') + '>' + PIANO_QUOTA[k] + '</option>').join('') +
          '</select>' +
          '<button class="btn btn-ghost gest-revoca" type="button">Revoca</button>'
        : '<span class="gest-badge gest-badge-err">Revocata</span>') +
      '</div>';
    if (p.stato === 'attiva') {
      row.querySelector('.gest-revoca').addEventListener('click', () => revocaPartner(p.partnerId, p.azienda));
      row.querySelector('.gest-piano').addEventListener('change', (e) => cambioPiano(p.partnerId, e.target.value));
    }
    wrap.appendChild(row);
  }
}

const PIANO_LABEL = { gratuita: 'Gratuita', starter: 'Starter', business: 'Business', enterprise: 'Enterprise' };
const PIANO_QUOTA = { gratuita: 'Gratuita (2/sett.)', starter: 'Starter (20/mese)', business: 'Business (100/mese)', enterprise: 'Enterprise (illimitato)' };

async function cambioPiano(partnerId, piano) {
  const st = $('gest-status');
  try {
    const res = await gestFetch('/api/app/gestione/partners/' + encodeURIComponent(partnerId) + '/piano', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ piano })
    });
    if (!res.ok) throw new Error('Cambio piano non riuscito');
    status(st, '\ud83d\udcc8 Piano aggiornato a "' + (PIANO_LABEL[piano] || piano) + '".', 'ok');
    await refreshGestione();
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
    await refreshGestione();
  }
}

async function revocaPartner(partnerId, azienda) {
  const st = $('gest-status');
  if (!window.confirm('Revocare l\u2019accesso API di "' + azienda + '"? Le chiamate con la sua chiave verranno rifiutate.')) return;
  try {
    const res = await gestFetch('/api/app/gestione/partners/' + encodeURIComponent(partnerId), { method: 'DELETE' });
    if (!res.ok) throw new Error('Revoca non riuscita');
    status(st, '\ud83d\udd12 Accesso API revocato a "' + azienda + '".', 'ok');
    await refreshGestione();
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
  }
}

function kpiChip(label, value, cls) {
  return '<div class="gest-kpi ' + (cls || '') + '"><strong>' + esc(value) + '</strong><span>' + esc(label) + '</span></div>';
}

function calcolaKpi() {
  const ora = Date.now();
  let raccolte = 0;
  let attese = 0;
  let inFirma = 0;
  let complete = 0;
  let scaduti = 0;
  const alerts = [];
  for (const d of documenti) {
    raccolte += d.firme.length;
    attese += d.totale > 0 ? d.totale : d.firme.length;
    if (d.finale) { complete++; continue; }
    if (d.scadenza && d.scadenza < ora) {
      scaduti++;
      alerts.push('\u23f0 "' + (d.name || 'Documento') + '" scaduto il ' + fmtDate(d.scadenza) + ' senza completare le firme (' + d.firme.length + '/' + (d.totale || '?') + ')');
    } else if (d.scadenza && d.scadenza - ora < 48 * 3600000) {
      alerts.push('\u26a0\ufe0f "' + (d.name || 'Documento') + '" scade tra poco (' + fmtDate(d.scadenza) + '): mancano ' + Math.max(0, (d.totale || d.firme.length) - d.firme.length) + ' firme');
    } else {
      inFirma++;
    }
  }
  const pct = attese > 0 ? Math.round((raccolte / attese) * 100) : 0;
  return { raccolte, attese, inFirma, complete, scaduti, alerts, pct, totali: documenti.length };
}

function renderDashboard() {
  const grid = $('gest-kpi-grid');
  if (!grid) return;
  const k = calcolaKpi();
  grid.innerHTML =
    kpiChip('Documenti totali', k.totali) +
    kpiChip('In firma', k.inFirma, k.inFirma ? 'gest-kpi-warn' : '') +
    kpiChip('Firma completa', k.complete, 'gest-kpi-ok') +
    kpiChip('Scaduti', k.scaduti, k.scaduti ? 'gest-kpi-err' : '') +
    kpiChip('Firme raccolte', k.raccolte + ' / ' + k.attese) +
    kpiChip('Completamento', k.pct + '%') +
    kpiChip('Modelli in libreria', modelli.length);
  const al = $('gest-kpi-alerts');
  al.innerHTML = k.alerts.map((a) => '<p class="gest-alert">' + esc(a) + '</p>').join('');
  const rows = $('gest-kpi-rows');
  if (!documenti.length) {
    rows.innerHTML = '<p class="hint">Nessun documento ancora mandato in firma dalla chat: la dashboard si popola da sola al primo invio.</p>';
    return;
  }
  const ora = Date.now();
  rows.innerHTML = '';
  const ordinati = [...documenti].sort((a, b) => {
    const ka = a.finale ? 2 : (a.scadenza && a.scadenza < ora ? 1 : 0);
    const kb = b.finale ? 2 : (b.scadenza && b.scadenza < ora ? 1 : 0);
    return ka - kb || (b.aggiuntoIl || 0) - (a.aggiuntoIl || 0);
  });
  for (const d of ordinati) {
    const tot = d.totale > 0 ? d.totale : Math.max(1, d.firme.length);
    const pct = Math.min(100, Math.round((d.firme.length / tot) * 100));
    const stato = d.finale
      ? '<span class="gest-badge gest-badge-ok">\u2705 Firma completa</span>'
      : (d.scadenza && d.scadenza < ora
        ? '<span class="gest-badge gest-badge-err">\u23f0 Scaduto</span>'
        : '<span class="gest-badge">' + d.firme.length + '/' + tot + ' firme</span>');
    const row = document.createElement('div');
    row.className = 'gest-kpi-row';
    row.innerHTML =
      '<div class="gest-kpi-row-head"><strong>' + esc(d.name || 'Documento senza nome') + '</strong>' + stato + '</div>' +
      '<div class="gest-kpi-bar"><div class="gest-kpi-fill' + (d.finale ? ' gest-kpi-fill-ok' : '') + '" style="width:' + pct + '%"></div></div>' +
      '<span class="hint">' + (d.firme.map((f) => esc(f.email)).join(', ') || 'nessun firmatario ancora') + ' \u00b7 scade il ' + fmtDate(d.scadenza) + '</span>';
    rows.appendChild(row);
  }
}

function renderModelli() {
  const wrap = $('gest-modelli-list');
  if (!modelli.length) {
    wrap.innerHTML = '<p class="hint">Nessun modello in libreria: carica qui i PDF compilabili dell\u2019azienda (massimo 50) per mandarli in firma dal tavolo o dal compendio.</p>';
    return;
  }
  wrap.innerHTML = '';
  for (const m of modelli) {
    const row = document.createElement('div');
    row.className = 'gest-row';
    row.innerHTML =
      '<div class="gest-row-main"><strong>' + esc(m.name) + '</strong>' +
      '<span class="hint">' + fmtSize(m.size) + ' \u00b7 aggiunto il ' + fmtDate(m.addedAt) + '</span></div>' +
      '<div class="gest-row-actions">' +
      '<button class="btn btn-ghost gest-view" type="button">\ud83d\udc41\ufe0f Apri</button>' +
      '<button class="btn btn-ghost gest-del" type="button">\ud83d\uddd1\ufe0f Rimuovi</button>' +
      '</div>';
    row.querySelector('.gest-view').addEventListener('click', () => viewModello(m.id, m.name));
    row.querySelector('.gest-del').addEventListener('click', () => deleteModello(m.id, m.name));
    wrap.appendChild(row);
  }
}

function renderDocumenti() {
  const wrap = $('gest-documenti-list');
  if (!documenti.length) {
    wrap.innerHTML = '<p class="hint">Nessun documento in firma. Ogni invito mandato dalla chat (tavolo o compendio) compare qui con i suoi firmatari.</p>';
    return;
  }
  wrap.innerHTML = '';
  for (const d of documenti) {
    const finiti = d.firme.length;
    const badge = d.finale
      ? '<span class="gest-badge gest-badge-ok">\u2705 Firma completa</span>'
      : '<span class="gest-badge">' + finiti + '/' + (d.totale || '?') + ' firme</span>';
    const nomi = d.firme.map((f) => esc(f.email)).join(', ') || 'nessun firmatario ancora';
    const row = document.createElement('div');
    row.className = 'gest-row';
    row.innerHTML =
      '<div class="gest-row-main"><strong>' + esc(d.name || 'Documento senza nome') + '</strong>' +
      '<span class="hint">Firmano: ' + nomi + '</span>' +
      '<span class="hint">Inviato il ' + fmtDate(d.aggiuntoIl) + ' \u00b7 scade il ' + fmtDate(d.scadenza) + '</span></div>' +
      '<div class="gest-row-actions">' + badge +
      (d.finale ? '<button class="btn btn-ghost gest-finale" type="button">\u2b07\ufe0f Scarica firmato</button>' : '') +
      '</div>';
    if (d.finale) row.querySelector('.gest-finale').addEventListener('click', () => viewFinale(d.doc, d.name));
    wrap.appendChild(row);
  }
}

async function refreshGestione() {
  const st = $('gest-status');
  try {
    const [m, d, p] = await Promise.all([
      gestFetch('/api/app/gestione/modelli').then((r) => r.json()),
      gestFetch('/api/app/gestione/documenti').then((r) => r.json()),
      gestFetch('/api/app/gestione/partners').then((r) => r.json()).catch(() => ({}))
    ]);
    modelli = m.modelli || [];
    documenti = d.documenti || [];
    partners = p.partners || [];
    renderTab();
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function renderGestione() {
  show('gestione');
  const logged = !!getAccess();
  $('gest-login').classList.toggle('hidden', logged);
  $('gest-content').classList.toggle('hidden', !logged);
  const st = $('gest-status');
  status(st, '');
  if (!logged) return;
  status(st, '\u23f3 Carico libreria e archivio\u2026', 'info');
  await refreshGestione();
  status(st, '');
}

async function uploadModello(file) {
  const st = $('gest-status');
  if (!file) return;
  status(st, '\u23f3 Carico "' + file.name + '"\u2026', 'info');
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    const bin = Array.from(buf, (b) => String.fromCharCode(b)).join('');
    const res = await gestFetch('/api/app/gestione/modelli', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: file.name, pdfBase64: btoa(bin) })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Caricamento rifiutato');
    status(st, '\u2705 Modello "' + data.modello.name + '" in libreria.', 'ok');
    await refreshGestione();
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function openPdfBlob(res) {
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const w = window.open(url, '_blank');
  if (!w) { location.href = url; }
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}

async function viewModello(id) {
  const st = $('gest-status');
  status(st, '\u23f3 Apro il modello\u2026', 'info');
  try {
    const res = await gestFetch('/api/app/gestione/modelli/' + encodeURIComponent(id));
    if (!res.ok) throw new Error('Modello non pi\u00f9 disponibile');
    await openPdfBlob(res);
    status(st, '');
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function deleteModello(id, name) {
  const st = $('gest-status');
  if (!window.confirm('Rimuovere "' + name + '" dalla libreria?')) return;
  try {
    const res = await gestFetch('/api/app/gestione/modelli/' + encodeURIComponent(id), { method: 'DELETE' });
    if (!res.ok) throw new Error('Rimozione non riuscita');
    status(st, '\ud83d\uddd1\ufe0f Modello rimosso.', 'ok');
    await refreshGestione();
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function viewFinale(doc, name) {
  const st = $('gest-status');
  status(st, '\u23f3 Preparo "' + (name || 'documento') + '"\u2026', 'info');
  try {
    const res = await gestFetch('/api/app/gestione/documenti/' + encodeURIComponent(doc) + '/final');
    if (res.status === 409) throw new Error('Il documento firmato non \u00e8 ancora assemblato: serve l\u2019ultima firma');
    if (!res.ok) throw new Error('Documento non pi\u00f9 disponibile');
    await openPdfBlob(res);
    status(st, '');
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
  }
}

export { cambioPiano, deleteModello, loginGestione, logoutGestione, refreshGestione, renderGestione, revocaPartner, setGestTab, uploadModello, viewFinale, viewModello };
