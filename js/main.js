/* PWA V6 — Punto di ingresso: binding UI e avvio */

import { analisiBack, downloadAnalisiReport, sendAnalisi, startAnalisi } from './analisi.js';
import { exportBackup, importBackup } from './backup.js';
import { bpBack, downloadBpReport, sendBp, startBp } from './bp.js';
import { confirmSignature, downloadPdfs, nextQuestion, prevQuestion, sendEmail, sharePdfs, signPad, skipQuestion, skipSignature, startQuiz, updateFallback } from './compilatore.js';
import { addContabEvent, contabRegisterImportRows, downloadContabIcs, downloadExpenseReport, exportAccountantZip, handleContabImport } from './contab-extra.js';
import { addContabMovement, contabDownloadSeries, contabRequestForecast, contabSaveSettings, contabSeries, contabSettings, downloadContabReport, fillContabCats, handleContabFile, handleContabPhoto, renderContabForecast, sendContab } from './contab.js';
import { addMagDdtRow, addMagItem, addMagMovement, addMagReservation, addMagWarehouse, applyMagScan, createDdt, downloadDdt, downloadMagForecast, downloadMargins, generateLabelsPdf, handleMagAttach, handleMagInvoiceImport, magSaveSettings, registerInvoiceLines, renderMagForecast, renderMagMovType, renderMagazzino, sendDdt, sendMargins, setMagWarehouse, startMagScan, stopMagScan } from './magazzino.js';
import { applyLogo, applyTheme, applyThemeFromInputs, loadSettings, normalizeLogo, show, status, updatePwaManifest } from './core.js';
import { dbDelete, dbPut } from './db.js';
import { addPdfFiles, applySettingsFromForm, renderHome, renderServices, renderSettings, testApi } from './services.js';
import { loginGestione, logoutGestione, refreshGestione, renderGestione, salvaProfessionista, setGestTab, uploadModello } from './gestione.js';
import { addParty, profileSave } from './profile.js';

/* ---------- init ---------- */

function bind() {
  $('gest-login-btn').addEventListener('click', loginGestione);
  $('gest-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') loginGestione(); });
  $('gest-tab-dashboard').addEventListener('click', () => setGestTab('dashboard'));
  $('gest-tab-agenti').addEventListener('click', () => setGestTab('agenti'));
  $('gest-tab-modelli').addEventListener('click', () => setGestTab('modelli'));
  $('gest-tab-documenti').addEventListener('click', () => setGestTab('documenti'));
  $('gest-tab-osservabilita').addEventListener('click', () => setGestTab('osservabilita'));
  $('gest-add-modello').addEventListener('click', () => $('gest-file-input').click());
  $('gest-prof-add').addEventListener('click', salvaProfessionista);
  $('gest-file-input').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    uploadModello(f);
  });
  $('gest-refresh').addEventListener('click', refreshGestione);
  $('gest-refresh-agenti').addEventListener('click', refreshGestione);
  $('gest-refresh2').addEventListener('click', refreshGestione);
  $('gest-refresh3').addEventListener('click', refreshGestione);
  $('gest-logout').addEventListener('click', logoutGestione);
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
  $('btn-mag-item-add').addEventListener('click', addMagItem);
  $('btn-mag-mov-add').addEventListener('click', addMagMovement);
  $('btn-mag-attach').addEventListener('click', () => $('mag-attach-input').click());
  $('mag-attach-input').addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    handleMagAttach(f);
  });
  $('mag-mov-type').addEventListener('change', renderMagMovType);
  $('mag-company').addEventListener('change', magSaveSettings);
  $('mag-piva').addEventListener('change', magSaveSettings);
  $('btn-mag-ddt-row-add').addEventListener('click', addMagDdtRow);
  $('btn-mag-ddt-create').addEventListener('click', createDdt);
  $('btn-mag-ddt-send').addEventListener('click', sendDdt);
  $('btn-mag-ddt-download').addEventListener('click', downloadDdt);
  $('mag-warehouse').addEventListener('change', (e) => {
    setMagWarehouse(e.target.value);
    renderMagazzino();
  });
  $('btn-mag-warehouse-add').addEventListener('click', addMagWarehouse);
  $('btn-mag-import-inv').addEventListener('click', () => $('mag-import-inv-input').click());
  $('mag-import-inv-input').addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    handleMagInvoiceImport(f);
  });
  $('btn-mag-import-register').addEventListener('click', registerInvoiceLines);
  $('btn-mag-labels').addEventListener('click', generateLabelsPdf);
  $('btn-mag-res-add').addEventListener('click', addMagReservation);
  $('btn-mag-scan-start').addEventListener('click', startMagScan);
  $('btn-mag-scan-stop').addEventListener('click', stopMagScan);
  $('btn-mag-scan-apply').addEventListener('click', applyMagScan);
  $('btn-mag-margins-send').addEventListener('click', sendMargins);
  $('btn-mag-margins-pdf').addEventListener('click', downloadMargins);
  $('btn-mag-fc-csv').addEventListener('click', () => downloadMagForecast('csv'));
  $('btn-mag-fc-json').addEventListener('click', () => downloadMagForecast('json'));
  $('mag-fc-months').addEventListener('change', renderMagForecast);
  $('btn-prof-save').addEventListener('click', profileSave);
  $('btn-prof-party-add').addEventListener('click', addParty);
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
  $('btn-home').addEventListener('click', () => {
    renderHome().then(() => show('home'));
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
/* Ingresso diretto da My V6 Sign (myv6sign.html): l'azienda atterra subito
 * sulla propria dashboard invece che nella home generale dell'app. */
if (new URLSearchParams(location.search).get('apri') === 'gestione') {
  renderGestione();
} else {
  renderHome().then(() => show('home'));
}
renderServices();
