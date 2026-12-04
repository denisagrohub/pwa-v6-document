/* PWA V6 — Profilo Azienda: anagrafica unica (Data Core) e clienti/fornitori.
   Fonte unica di verità per i dati aziendali; in Fase 3 sarà sincronizzato con Odoo (res.company / res.partner). */

import { coGet, coPut, partAdd, partAll, partDelete, partPut } from './db.js';
import { $, state, status } from './core.js';

const COMPANY_KEY = 'main';

/* ---------- helper puri (testabili) ---------- */

function profileFallback(magS, contabS, prof) {
  const out = {};
  for (const k of ['company', 'piva']) {
    out[k] = (prof && prof[k]) || (magS && magS[k]) || (contabS && contabS[k]) || '';
  }
  return out;
}

function partyLabel(p) {
  if (!p) return '';
  const bits = [p.name, p.piva ? 'P.IVA ' + p.piva : '', p.email || ''].filter(Boolean);
  return bits.join(' \u00b7 ');
}

function partyTermsDays(p) {
  const n = Number(p && p.termsDays);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/* ---------- azienda ---------- */

async function profileGet() {
  return (await coGet(COMPANY_KEY)) || {};
}

async function profileSave() {
  const st = $('prof-status');
  const name = $('prof-company').value.trim();
  if (!name) { status(st, 'La ragione sociale \u00e8 obbligatoria.', 'err'); return; }
  const prev = await profileGet();
  const rec = Object.assign({}, prev, {
    key: COMPANY_KEY,
    company: name,
    piva: $('prof-piva').value.trim(),
    address: $('prof-address').value.trim(),
    sector: $('prof-sector').value.trim(),
    email: $('prof-email').value.trim(),
    recipient: $('prof-recipient').value.trim(),
    phone: $('prof-phone').value.trim(),
    currentClient: $('prof-current-client').value || '',
    updatedAt: new Date().toISOString()
  });
  if (rec.recipient) {
    state.settings.recipient = rec.recipient;
  }
  await coPut(rec);
  status(st, '\u2705 Profilo azienda salvato. Tutti i servizi useranno questi dati.', 'ok');
  await renderProfile();
}

/* ---------- clienti & fornitori ---------- */

async function addParty() {
  const st = $('prof-party-status');
  const kind = $('prof-party-kind').value;
  const name = $('prof-party-name').value.trim();
  if (!name) { status(st, 'Indica la ragione sociale.', 'err'); return; }
  const email = $('prof-party-email').value.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { status(st, 'Email non valida.', 'err'); return; }
  const rec = {
    kind,
    name,
    piva: $('prof-party-piva').value.trim(),
    email,
    address: $('prof-party-address').value.trim(),
    termsDays: partyTermsDays({ termsDays: $('prof-party-terms').value }),
    note: $('prof-party-note').value.trim(),
    createdAt: new Date().toISOString()
  };
  const parties = await partAll();
  if (parties.some((p) => p.kind === kind && p.name.toLowerCase() === name.toLowerCase())) {
    status(st, 'Contatto gi\u00e0 presente in ' + kind + '.', 'err');
    return;
  }
  await partAdd(rec);
  ['prof-party-name', 'prof-party-piva', 'prof-party-email', 'prof-party-address', 'prof-party-terms', 'prof-party-note'].forEach((id) => { $(id).value = ''; });
  status(st, '\u2705 ' + (kind === 'cliente' ? 'Cliente' : 'Fornitore') + ' \u201c' + name + '\u201d salvato nel profilo.', 'ok');
  await renderProfile();
}

async function deleteParty(id) {
  await partDelete(id);
  await renderProfile();
}

function renderParties(parties) {
  const wrap = $('prof-party-list');
  wrap.innerHTML = '';
  if (!parties.length) {
    wrap.innerHTML = '<span class="empty-note">Nessun cliente/fornitore: aggiungili qui, verranno proposti in DDT, riserve e preventivi.</span>';
    return;
  }
  const sorted = parties.slice().sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'cliente' ? -1 : 1));
  for (const p of sorted) {
    const li = document.createElement('li');
    li.className = 'mov-row';
    const info = document.createElement('div');
    info.className = 'mov-info';
    const title = document.createElement('div');
    title.className = 'pdf-name';
    title.textContent = (p.kind === 'cliente' ? '\ud83d\udc65 ' : '\ud83d\ude9b ') + p.name;
    const meta = document.createElement('div');
    meta.className = 'pdf-meta';
    meta.textContent = [p.piva ? 'P.IVA ' + p.piva : '', p.email || '', p.address || '', partyTermsDays(p) ? 'pagamento ' + partyTermsDays(p) + ' gg' : '', p.note || ''].filter(Boolean).join(' \u00b7 ');
    info.appendChild(title);
    info.appendChild(meta);
    li.appendChild(info);
    const del = document.createElement('button');
    del.className = 'remove';
    del.textContent = '\ud83d\uddd1';
    del.setAttribute('aria-label', 'Rimuovi ' + p.name);
    del.addEventListener('click', () => deleteParty(p.id));
    li.appendChild(del);
    wrap.appendChild(li);
  }
}

/* ---------- prefill cross-servizio ---------- */

async function fillPartyDatalists() {
  const dlC = $('dl-clienti');
  const dlF = $('dl-fornitori');
  if (!dlC || !dlF) return;
  const parties = await partAll();
  dlC.innerHTML = '';
  dlF.innerHTML = '';
  for (const p of parties.filter((x) => x.kind === 'cliente')) {
    const o = document.createElement('option');
    o.value = p.name;
    dlC.appendChild(o);
  }
  for (const p of parties.filter((x) => x.kind === 'fornitore')) {
    const o = document.createElement('option');
    o.value = p.name;
    dlF.appendChild(o);
  }
}

async function prefillCompanyFields(getters) {
  const prof = await profileGet();
  for (const g of getters) {
    const el = $(g.id);
    if (el && !el.value && prof[g.key]) el.value = prof[g.key];
  }
  return prof;
}

async function prefillAnalisi() {
  const prof = await profileGet();
  const el = $('analisi-company');
  if (el && !el.value) el.value = prof.currentClient || prof.company || '';
}

async function prefillRecipient(id) {
  const el = $(id);
  const prof = await profileGet();
  if (el && !el.value && prof.recipient) el.value = prof.recipient;
}

/* ---------- rendering schermata ---------- */

async function renderProfile() {
  const prof = await profileGet();
  $('prof-company').value = prof.company || '';
  $('prof-piva').value = prof.piva || '';
  $('prof-address').value = prof.address || '';
  $('prof-sector').value = prof.sector || '';
  $('prof-email').value = prof.email || '';
  $('prof-phone').value = prof.phone || '';
  $('prof-recipient').value = prof.recipient || state.settings.recipient || '';
  const parties = await partAll();
  const clients = parties.filter((p) => p.kind === 'cliente');
  const curSel = $('prof-current-client');
  const prev = curSel.value;
  curSel.innerHTML = '';
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = '\u2014 nessun cliente selezionato \u2014';
  curSel.appendChild(empty);
  for (const c of clients) {
    const o = document.createElement('option');
    o.value = c.name;
    o.textContent = c.name;
    curSel.appendChild(o);
  }
  curSel.value = prev || prof.currentClient || '';
  renderParties(parties);
  await fillPartyDatalists();
}

export { COMPANY_KEY, addParty, deleteParty, fillPartyDatalists, partyLabel, partyTermsDays, prefillAnalisi, prefillCompanyFields, prefillRecipient, profileFallback, profileGet, profileSave, renderProfile };
