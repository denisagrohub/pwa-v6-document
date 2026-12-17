/* PWA V6 \u2014 Gestione V6 Sign: libreria modelli PDF e archivio documenti firmati.
 * Schermata dell'azienda (admin) dietro lo stesso token di accesso della PWA:
 * login con codice \u2192 Bearer sulle API /api/app/gestione/* del server. */

import { $, apiBase, show, status } from './core.js';

const LS_KEY = 'v6-sign-access-token';
let tab = 'dashboard';
let modelli = [];
let documenti = [];
let partners = [];
let professionisti = [];
let richieste = [];
let osservabilita = null;
let agenti = [];
let agentiSenzaRegistrazione = false;
let agentiVerificaTtlMin = 10;

const RUOLO_LABEL = { avvocato: 'Avvocato', commercialista: 'Commercialista' };

function badgeRevisione(m) {
  if (m.stato === 'approvato' && m.revisione) {
    const chi = RUOLO_LABEL[m.revisione.ruolo] || 'Revisore';
    return '<span class="gest-badge gest-badge-ok">\u2705 Approvato \u2014 ' + esc(chi) + ' ' + esc(m.revisione.nome) + '</span>';
  }
  if (m.revisione && m.revisione.esito === 'modifiche') {
    return '<span class="gest-badge gest-badge-err">\u270f\ufe0f Modifiche richieste</span>';
  }
  return '<span class="gest-badge">\ud83d\udd0d Da revisionare</span>';
}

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
  tab = next === 'agenti' || next === 'documenti' || next === 'modelli' || next === 'osservabilita' ? next : 'dashboard';
  renderTab();
}

function renderTab() {
  const isDash = tab === 'dashboard';
  const isAgenti = tab === 'agenti';
  const isMod = tab === 'modelli';
  const isOss = tab === 'osservabilita';
  $('gest-tab-dashboard').classList.toggle('active', isDash);
  $('gest-tab-agenti').classList.toggle('active', isAgenti);
  $('gest-tab-modelli').classList.toggle('active', isMod);
  $('gest-tab-documenti').classList.toggle('active', !isDash && !isAgenti && !isMod && !isOss);
  $('gest-tab-osservabilita').classList.toggle('active', isOss);
  $('gest-pane-dashboard').classList.toggle('hidden', !isDash);
  $('gest-pane-agenti').classList.toggle('hidden', !isAgenti);
  $('gest-pane-modelli').classList.toggle('hidden', !isMod);
  $('gest-pane-documenti').classList.toggle('hidden', isDash || isAgenti || isMod || isOss);
  $('gest-pane-osservabilita').classList.toggle('hidden', !isOss);
  renderDashboard();
  renderAgenti();
  renderModelli();
  renderDocumenti();
  renderPartners();
  renderProfessionisti();
  renderRichiesteRevisione();
  renderOsservabilita();
}

/* ---------- Agenti con potere di firma (firma da V6 Chat) ---------- */

function renderAgenti() {
  const wrap = $('gest-agenti-list');
  if (!wrap) return;
  if (agentiSenzaRegistrazione) {
    wrap.innerHTML = '<p class="hint">Nessuna registrazione azienda attiva con questa email: attiva prima le tue API dalla sezione "Le mie API", poi torna qui per gli agenti.</p>';
    return;
  }
  if (!agenti.length) {
    wrap.innerHTML = '<p class="hint">Nessun agente ancora: qui appaiono quando <strong>installano V6 Chat</strong> e risultano della tua azienda. Fai installare V6 Chat ai tuoi agenti: l\u2019elenco si aggiorna da solo con \u21bb Aggiorna.</p>';
    return;
  }
  wrap.innerHTML = '';
  for (const a of agenti) {
    const row = document.createElement('div');
    row.className = 'gest-row';
    const stato = a.abilitato
      ? '<span class="gest-badge gest-badge-ok">\u2705 Firma abilitata</span>'
      : (a.emailVerificata
        ? '<span class="gest-badge">Email verificata \u2014 firma da abilitare</span>'
        : '<span class="gest-badge gest-badge-err">\u2709 Email da verificare</span>');
    const emailRiga = a.email
      ? '<span class="hint">' + esc(a.email) + (a.emailVerificata ? ' \u00b7 verificata' : '') + '</span>'
      : '<span class="hint">Email del firmatario mancante</span>';
    row.innerHTML =
      '<div class="gest-row-main"><strong>' + esc(a.nome) + '</strong>' + stato +
      '<span class="hint">' + esc(a.mxid) + ' \u00b7 ' + esc(a.ruolo) + (a.reparto ? ' \u00b7 ' + esc(a.reparto) : '') + ' \u00b7 ' + esc(a.azienda) + '</span>' +
      emailRiga + '</div>' +
      '<div class="gest-row-actions gest-agenti-actions"></div>';
    const azioni = row.querySelector('.gest-agenti-actions');
    if (!a.email || !a.emailVerificata) {
      const blocco = document.createElement('div');
      blocco.className = 'gest-agenti-verifica';
      blocco.innerHTML =
        '<input class="gest-agente-email" type="email" placeholder="Email del firmatario" value="' + esc(a.email) + '" aria-label="Email del firmatario">' +
        '<button class="btn btn-ghost gest-agente-codice" type="button">\u2709 Invia codice</button>';
      azioni.appendChild(blocco);
      if (a.email) {
        const conferma = document.createElement('div');
        conferma.className = 'gest-agenti-verifica';
        conferma.innerHTML =
          '<input class="gest-agente-verifica-codice" type="text" inputmode="numeric" maxlength="6" placeholder="Codice (valide ' + agentiVerificaTtlMin + ' min)" aria-label="Codice di verifica">' +
          '<button class="btn btn-ghost gest-agente-conferma" type="button">Conferma</button>';
        azioni.appendChild(conferma);
        conferma.querySelector('.gest-agente-conferma').addEventListener('click', () => confermaCodiceAgente(a.mxid, conferma.querySelector('.gest-agente-verifica-codice').value));
      }
      blocco.querySelector('.gest-agente-codice').addEventListener('click', () => inviaCodiceAgente(a.mxid, blocco.querySelector('.gest-agente-email').value));
    } else {
      const btn = document.createElement('button');
      btn.className = 'btn ' + (a.abilitato ? 'btn-ghost' : 'btn-primary');
      btn.type = 'button';
      btn.textContent = a.abilitato ? 'Revoca firma' : '\u270d\ufe0f Abilita firma';
      btn.addEventListener('click', () => toggleFirmaAgente(a.mxid, !a.abilitato));
      azioni.appendChild(btn);
    }
    wrap.appendChild(row);
  }
}

async function inviaCodiceAgente(mxid, email) {
  const st = $('gest-status');
  status(st, '\u23f3 Invio il codice di verifica\u2026', 'info');
  try {
    const res = await gestFetch('/api/app/gestione/agenti/verifica', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mxid, email })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Invio non riuscito');
    status(st, '\u2709 Codice inviato a ' + email + ': valido ' + data.expiresInMinutes + ' minuti.', 'ok');
    await refreshGestione();
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function confermaCodiceAgente(mxid, codice) {
  const st = $('gest-status');
  try {
    const res = await gestFetch('/api/app/gestione/agenti/verifica/conferma', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mxid, codice })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Codice non valido');
    status(st, '\u2705 Email verificata: ora puoi abilitare la firma.', 'ok');
    await refreshGestione();
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function toggleFirmaAgente(mxid, abilitato) {
  const st = $('gest-status');
  try {
    const res = await gestFetch('/api/app/gestione/agenti', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mxid, abilitato })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Operazione non riuscita');
    status(st, abilitato ? '\u2705 Potere di firma abilitato: avviso inviato in chat e via email.' : '\u274c Potere di firma revocato: avviso inviato in chat e via email.', 'ok');
    await refreshGestione();
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
  }
}

/* Console di amministrazione: fotografia del sistema Sign-as-a-Service
 * (aziende, webhook, inviti, storage, email) letta dal server in una chiamata. */
function renderOsservabilita() {
  const wrapA = $('gest-oss-aziende');
  const wrapW = $('gest-oss-webhook');
  const wrapS = $('gest-oss-sistema');
  if (!wrapA || !wrapW || !wrapS) return;
  if (!osservabilita) {
    wrapA.innerHTML = '<p class="hint">Dati non ancora caricati.</p>';
    wrapW.innerHTML = '';
    wrapS.innerHTML = '';
    return;
  }
  if (!osservabilita.aziende || !osservabilita.aziende.length) {
    wrapA.innerHTML = '<p class="hint">Nessuna azienda SaaS registrata: quelle che si attivano su /partner.html compaiono qui con envelope e ultimo utilizzo.</p>';
  } else {
    const righe = osservabilita.aziende.map((a) =>
      '<tr><td><strong>' + esc(a.azienda) + '</strong><br><span class="hint">' + esc(a.email) + '</span></td>' +
      '<td>' + esc(PIANO_LABEL[a.piano] || a.piano) + (a.stato === 'attiva' ? ' <span class="gest-badge gest-badge-ok">Attiva</span>' : ' <span class="gest-badge gest-badge-err">Revocata</span>') + '</td>' +
      '<td>' + a.envelopeTotali + ' totali<br><span class="hint">' + a.envelope7gg + ' negli ultimi 7 giorni</span></td>' +
      '<td>' + a.envelopeComplete + ' complete</td>' +
      '<td>' + (a.webhook ? '\u2705 configurato' : '\u2796 no') + '</td>' +
      '<td>' + fmtDate(a.ultimaAttivita) + '</td></tr>').join('');
    wrapA.innerHTML = '<h3 class="gest-subtitle">Aziende SaaS</h3><div class="gest-table-wrap"><table class="gest-table"><thead><tr><th>Azienda</th><th>Piano</th><th>Envelope</th><th>Completate</th><th>Webhook</th><th>Ultima attivit\u00e0</th></tr></thead><tbody>' + righe + '</tbody></table></div>';
  }
  const w = osservabilita.webhook || {};
  const u = w.ultimo || null;
  wrapW.innerHTML = '<h3 class="gest-subtitle">Consegne webhook</h3><p class="hint">In coda adesso: <strong>' + (w.inCoda || 0) + '</strong> \u00b7 consegnati: <strong>' + (w.consegnati || 0) + '</strong> \u00b7 falliti (in retry): <strong>' + (w.falliti || 0) + '</strong> \u00b7 scartati: <strong>' + (w.scartati || 0) + '</strong>' +
    (u ? '<br>Ultimo tentativo: ' + esc(u.evento) + ' per ' + esc(u.envelopeId) + ' \u2014 ' + (u.ok ? 'consegnato' : 'fallito (' + esc(u.motivo || ('HTTP ' + u.status)) + ')') + ' al ' + fmtDate(u.esitoIl) : '') + '</p>';
  const inv = osservabilita.inviti || {};
  const st = osservabilita.storage || {};
  const em = osservabilita.email || {};
  wrapS.innerHTML = '<h3 class="gest-subtitle">Sistema</h3><p class="hint">' +
    'Inviti vivi: <strong>' + (inv.docs || 0) + '</strong> \u00b7 consumati: <strong>' + (inv.consumed || 0) + '</strong><br>' +
    'Documenti in archivio: <strong>' + (st.docs || 0) + '</strong> \u00b7 firme raccolte: <strong>' + (st.entries || 0) + '</strong> \u00b7 firmati completi: <strong>' + (st.finals || 0) + '</strong><br>' +
    'Modelli in libreria: <strong>' + (st.modelli || 0) + '</strong> \u00b7 envelope SaaS: <strong>' + (st.envelope || 0) + '</strong><br>' +
    'Email inviate dal boot: <strong>' + (em.inviate || 0) + '</strong> \u00b7 errori: <strong>' + (em.errori || 0) + '</strong>' +
    (em.ultimoErrore ? '<br>Ultimo errore email: ' + esc(em.ultimoErrore) + ' (' + fmtDate(em.ultimoErroreIl) + ')' : '') + '</p>';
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
          '<button class="btn btn-ghost gest-checkout" type="button">\ud83d\udcb3 Abbonamento</button>' +
          '<button class="btn btn-ghost gest-revoca" type="button">Revoca</button>'
        : '<span class="gest-badge gest-badge-err">Revocata</span>') +
      '</div>';
    if (p.stato === 'attiva') {
      row.querySelector('.gest-revoca').addEventListener('click', () => revocaPartner(p.partnerId, p.azienda));
      row.querySelector('.gest-piano').addEventListener('change', (e) => cambioPiano(p.partnerId, e.target.value));
      row.querySelector('.gest-checkout').addEventListener('click', () => apriCheckout(p.partnerId, row.querySelector('.gest-piano').value, p.azienda));
    }
    wrap.appendChild(row);
  }
}

async function apriCheckout(partnerId, piano, azienda) {
  const st = $('gest-status');
  status(st, '\u23f3 Apro il checkout Stripe\u2026', 'info');
  try {
    const res = await gestFetch('/api/app/gestione/partners/' + encodeURIComponent(partnerId) + '/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ piano })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.url) throw new Error(data.error || 'Checkout non disponibile');
    status(st, '\ud83d\udcb3 Checkout "' + (PIANO_LABEL[piano] || piano) + '" per "' + azienda + '": completa il pagamento nella finestra aperta.', 'info');
    const w = window.open(data.url, '_blank');
    if (!w) location.href = data.url;
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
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
    kpiChip('Modelli in libreria', modelli.length) +
    kpiChip('Modelli approvati', modelli.filter((m) => m.stato === 'approvato').length + ' / ' + modelli.length, 'gest-kpi-ok');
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
    const parere = m.revisione && m.revisione.nome
      ? '<span class="hint">' + esc(RUOLO_LABEL[m.revisione.ruolo] || 'Revisore') + ' ' + esc(m.revisione.nome) +
        ' \u00b7 il ' + fmtDate(m.revisione.il) + (m.revisione.note ? ' \u00b7 \u201c' + esc(m.revisione.note) + '\u201d' : '') + '</span>'
      : '';
    const row = document.createElement('div');
    row.className = 'gest-row gest-row-modello';
    row.innerHTML =
      '<div class="gest-row-main"><strong>' + esc(m.name) + '</strong>' +
      '<span class="hint">' + fmtSize(m.size) + ' \u00b7 aggiunto il ' + fmtDate(m.addedAt) + '</span>' +
      parere + '</div>' +
      '<div class="gest-row-actions">' + badgeRevisione(m) +
      '<button class="btn btn-ghost gest-view" type="button">\ud83d\udc41\ufe0f Apri</button>' +
      '<button class="btn btn-ghost gest-rev-toggle" type="button">\u2696\ufe0f Revisione</button>' +
      '<button class="btn btn-ghost gest-spinta-toggle" type="button">\ud83d\udce8 Invia a revisione</button>' +
      '<button class="btn btn-ghost gest-del" type="button">\ud83d\uddd1\ufe0f Rimuovi</button>' +
      '</div>';
    const form = document.createElement('div');
    form.className = 'gest-rev-form';
    form.hidden = true;
    form.innerHTML =
      '<label>Professionista <input class="rev-nome" type="text" maxlength="80" placeholder="Nome e cognome"></label>' +
      '<label>Ruolo <select class="rev-ruolo"><option value="avvocato">Avvocato</option><option value="commercialista">Commercialista</option></select></label>' +
      '<label>Note del parere <textarea class="rev-note" maxlength="300" rows="2" placeholder="Esito della revisione, eventuali modifiche richieste\u2026"></textarea></label>' +
      '<div class="gest-row-actions"><button class="btn btn-ghost rev-ok" type="button">\u2705 Approva per l\u2019uso</button>' +
      '<button class="btn btn-ghost rev-no" type="button">\u270f\ufe0f Richiedi modifiche</button></div>';
    row.appendChild(form);
    const spinta = document.createElement('div');
    spinta.className = 'gest-rev-form';
    spinta.hidden = true;
    spinta.innerHTML = professionisti.filter((p) => p.attivo !== false).length
      ? '<label>Professionista <select class="spinta-prof">' +
        professionisti.filter((p) => p.attivo !== false).map((p) => '<option value="' + p.id + '">' + esc(p.nome) + ' (' + esc(RUOLO_LABEL[p.ruolo] || p.ruolo) + (p.categorie && p.categorie.length ? ' \u00b7 ' + esc(p.categorie.join(', ')) : '') + ')</option>').join('') +
        '</select></label>' +
        '<div class="gest-row-actions"><button class="btn btn-ghost spinta-ok" type="button">\ud83d\udce8 Spedisci il modello con notifica email</button></div>'
      : '<p class="hint">Nessun professionista nel registro: aggiungilo nella sezione Professionisti partner qui sotto, poi torna qui per la spinta.</p>';
    row.appendChild(spinta);
    row.querySelector('.gest-rev-toggle').addEventListener('click', () => { form.hidden = !form.hidden; if (!form.hidden) spinta.hidden = true; });
    row.querySelector('.gest-spinta-toggle').addEventListener('click', () => { spinta.hidden = !spinta.hidden; if (!spinta.hidden) form.hidden = true; });
    const spintaOk = spinta.querySelector('.spinta-ok');
    if (spintaOk) spintaOk.addEventListener('click', () => spintaRevisione(m, spinta.querySelector('.spinta-prof').value));
    row.querySelector('.rev-ok').addEventListener('click', () => revisionaModello(m, 'approvato', form));
    row.querySelector('.rev-no').addEventListener('click', () => revisionaModello(m, 'modifiche', form));
    row.querySelector('.gest-view').addEventListener('click', () => viewModello(m.id, m.name));
    row.querySelector('.gest-del').addEventListener('click', () => deleteModello(m.id, m.name));
    wrap.appendChild(row);
  }
}

async function spintaRevisione(m, professionistaId) {
  const st = $('gest-status');
  status(st, '\u23f3 Spedisco il modello al professionista\u2026', 'info');
  try {
    const res = await gestFetch('/api/app/gestione/modelli/' + encodeURIComponent(m.id) + '/revisione-richiesta', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ professionistaId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Spinta non riuscita');
    status(st, data.emailInviata
      ? '\u2705 Modello "' + m.name + '" inviato: il professionista riceve il link del portale via email.'
      : '\u26a0\ufe0f Richiesta creata ma email non inviata (SMTP non configurato): consegna a mano il link del portale.', data.emailInviata ? 'ok' : 'info');
    await refreshGestione();
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
  }
}

function renderProfessionisti() {
  const wrap = $('gest-professionisti-list');
  if (!wrap) return;
  if (!professionisti.length) {
    wrap.innerHTML = '<p class="hint">Nessun professionista: aggiungi avvocati e commercialisti partner per spingere loro i modelli da revisionare (ricevono il link del portale via email).</p>';
    return;
  }
  wrap.innerHTML = '';
  for (const p of professionisti) {
    const row = document.createElement('div');
    row.className = 'gest-row';
    row.innerHTML =
      '<div class="gest-row-main"><strong>' + esc(p.nome) + '</strong>' +
      '<span class="hint">' + esc(RUOLO_LABEL[p.ruolo] || p.ruolo) + ' \u00b7 ' + esc(p.email) + (p.categorie && p.categorie.length ? ' \u00b7 ' + esc(p.categorie.join(', ')) : '') + '</span></div>' +
      '<div class="gest-row-actions"><button class="btn btn-ghost gest-prof-del" type="button">\ud83d\uddd1\ufe0f Rimuovi</button></div>';
    row.querySelector('.gest-prof-del').addEventListener('click', () => rimuoviProfessionista(p.id, p.nome));
    wrap.appendChild(row);
  }
}

async function salvaProfessionista() {
  const st = $('gest-status');
  const dati = {
    nome: $('gest-prof-nome').value.trim(),
    ruolo: $('gest-prof-ruolo').value,
    email: $('gest-prof-email').value.trim(),
    categorie: $('gest-prof-categorie').value.split(',').map((c) => c.trim()).filter(Boolean)
  };
  if (dati.nome.length < 2 || !dati.email) { status(st, '\u274c Servono nome (min 2 caratteri) ed email valide.', 'err'); return; }
  try {
    const res = await gestFetch('/api/app/gestione/professionisti', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dati)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Salvataggio non riuscito');
    $('gest-prof-nome').value = '';
    $('gest-prof-email').value = '';
    $('gest-prof-categorie').value = '';
    status(st, '\u2705 Professionista "' + data.professionista.nome + '" nel registro.', 'ok');
    await refreshGestione();
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function rimuoviProfessionista(id, nome) {
  const st = $('gest-status');
  if (!window.confirm('Rimuovere "' + nome + '" dal registro? Le richieste già inviate restano valide fino a scadenza.')) return;
  try {
    const res = await gestFetch('/api/app/gestione/professionisti/' + encodeURIComponent(id), { method: 'DELETE' });
    if (!res.ok) throw new Error('Rimozione non riuscita');
    status(st, '\ud83d\uddd1\ufe0f "' + nome + '" rimosso dal registro.', 'ok');
    await refreshGestione();
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
  }
}

function renderRichiesteRevisione() {
  const wrap = $('gest-richieste-list');
  if (!wrap) return;
  if (!richieste.length) {
    wrap.innerHTML = '<p class="hint">Nessuna revisione spinta: usa "Invia a revisione" su un modello della libreria.</p>';
    return;
  }
  const STATO_LABEL = { in_attesa: '\u23f3 In attesa del parere', sostituita: '\u21aa\ufe0f Sostituita (nuova versione del file)', eseguita: '\u2705 Parere rilasciato' };
  wrap.innerHTML = richieste.slice(0, 10).map((r) =>
    '<div class="gest-row"><div class="gest-row-main"><strong>' + esc(r.professionista && r.professionista.nome ? r.professionista.nome : 'Professionista') + '</strong>' +
    '<span class="hint">creata il ' + fmtDate(r.creataIl) + (r.eseguitaIl ? ' \u00b7 parere il ' + fmtDate(r.eseguitaIl) : ' \u00b7 scade il ' + fmtDate(r.scadeIl)) + '</span></div>' +
    '<div class="gest-row-actions"><span class="gest-badge">' + (STATO_LABEL[r.stato] || r.stato) + '</span></div></div>'
  ).join('');
}

async function revisionaModello(m, esito, box) {
  const st = $('gest-status');
  const nome = box.querySelector('.rev-nome').value.trim();
  const ruolo = box.querySelector('.rev-ruolo').value;
  const note = box.querySelector('.rev-note').value.trim();
  if (nome.length < 2) { status(st, '\u274c Indica il nome del professionista che ha revisionato il modello.', 'err'); return; }
  try {
    const r = await gestFetch('/api/app/gestione/modelli/' + encodeURIComponent(m.id) + '/revisione', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ esito, ruolo, nome, note })
    });
    if (!r.ok) {
      const err = new Error('Revisione non registrata.');
      err.needLogin = r.status === 401;
      throw err;
    }
    status(st, esito === 'approvato' ? '\u2705 Parere registrato: modello approvato per l\u2019uso.' : '\u270f\ufe0f Parere registrato: modello in bozza fino a nuove modifiche.', 'ok');
    await refreshGestione();
  } catch (err) {
    if (err.needLogin) { renderGestione(); return; }
    status(st, '\u274c ' + err.message, 'err');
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
    const [m, d, p, prof, rev, oss, ag] = await Promise.all([
      gestFetch('/api/app/gestione/modelli').then((r) => r.json()),
      gestFetch('/api/app/gestione/documenti').then((r) => r.json()),
      gestFetch('/api/app/gestione/partners').then((r) => r.json()).catch(() => ({})),
      gestFetch('/api/app/gestione/professionisti').then((r) => r.json()).catch(() => ({})),
      gestFetch('/api/app/gestione/revisioni').then((r) => r.json()).catch(() => ({})),
      gestFetch('/api/app/gestione/osservabilita').then((r) => r.json()).catch(() => null),
      gestFetch('/api/app/gestione/agenti').then((r) => r.json()).catch(() => ({}))
    ]);
    modelli = m.modelli || [];
    documenti = d.documenti || [];
    partners = p.partners || [];
    professionisti = prof.professionisti || [];
    richieste = rev.richieste || [];
    osservabilita = oss && oss.ok ? oss : null;
    agenti = ag.agenti || [];
    agentiSenzaRegistrazione = ag.senzaRegistrazione === true;
    agentiVerificaTtlMin = ag.verificaTtlMin || 10;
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

export { cambioPiano, deleteModello, loginGestione, logoutGestione, refreshGestione, renderGestione, revocaPartner, revisionaModello, salvaProfessionista, setGestTab, uploadModello, viewFinale, viewModello };
