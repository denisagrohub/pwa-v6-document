/* PWA V6 — PDF Compilatore: domande, firma, invio email, archivio */

import { $, apiBase, bytesToB64, extractQuestions, extractSignatureTargets, hideLoader, loadSignaturePad, otsStamp, prettySignLabel, saveSettings, sendOnce, setLoaderText, sha256Hex, show, showLoader, state, status, wakeServer } from './core.js';
import { archiveAdd, archiveAll, archiveDelete, archivePut, dbAll, dbPut } from './db.js';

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

export { advanceSignQueue, buildQuestions, buildSignQueue, compilePdfs, confirmSignature, downloadPdfs, downloadRun, nextQuestion, prevQuestion, renderArchive, renderQuestion, runRow, saveCurrentAnswer, sendEmail, sharePdfs, shareRun, showEmailStep, showEmailStepDirect, showSignScreen, signPad, skipQuestion, skipSignature, startQuiz, stripAccents, trimSignatureDataUrl, updateFallback };
