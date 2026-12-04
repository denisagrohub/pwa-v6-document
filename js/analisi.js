/* PWA V6 — Analisi Aziendale (Matrice di Kairos) */

import { renderArchive, stripAccents } from './compilatore.js';
import { apiBase, bytesToB64, hideLoader, loadPdfLib, otsStamp, sendOnce, setLoaderText, sha256Hex, show, showLoader, state, status, wakeServer } from './core.js';
import { archiveAdd, archivePut } from './db.js';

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

export { KAIROS_PLAN, analisiBack, analisiChoice, analisiCurrentStep, analisiQuadrant, buildAnalisiBody, confirmAnalisiCrit, downloadAnalisiReport, generateAnalisiReport, mkAnalisiBtn, renderAnalisiResults, renderAnalisiStep, sanitizePdfText, sendAnalisi, startAnalisi, wrapPdfText };
