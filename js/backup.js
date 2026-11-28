/* PWA V6 — Backup e ripristino dati */

import { renderArchive } from './compilatore.js';
import { CONTAB_EVENTS_KEY } from './contab-extra.js';
import { CONTAB_KEY, movAll, renderMovements } from './contab.js';
import { applyLogo, applyTheme, bytesToB64, hideLoader, loadSettings, showLoader, status } from './core.js';
import { ARCHIVE, MOVEMENTS, STORE, archiveAll, archivePut, dbAll, dbPut, openDb } from './db.js';
import { renderServices, renderSettings } from './services.js';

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

export { BACKUP_SETTINGS_KEYS, b64ToBytes, backupDecode, backupEncode, dbClear, exportBackup, importBackup, movPut };
