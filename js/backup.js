/* PWA V6 — Backup e ripristino dati */

import { renderArchive } from './compilatore.js';
import { CONTAB_EVENTS_KEY } from './contab-extra.js';
import { CONTAB_KEY, movAll, renderMovements } from './contab.js';
import { $, applyLogo, applyTheme, bytesToB64, hideLoader, loadSettings, showLoader, status } from './core.js';
import { ARCHIVE, COMPANY, DDTS, ITEMS, MOVEMENTS, PARTIES, RESERVATIONS, STOCK_MOVES, STORE, archiveAll, archivePut, coGet, ddtAll, dbAll, dbPut, itemAll, openDb, partAll, resAll, smAll, storePut } from './db.js';
import { renderServices, renderSettings } from './services.js';
import { MAG_KEY, renderMagazzino } from './magazzino.js';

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

const BACKUP_SETTINGS_KEYS = ['pdf-compilatore-settings', CONTAB_KEY, CONTAB_EVENTS_KEY, MAG_KEY];

async function exportBackup() {
  const st = $('backup-status');
  showLoader('Preparo il backup\u2026');
  try {
    const [pdfs, archive, moves, items, stockmoves, ddts, reservations, parties, company] = await Promise.all([dbAll(), archiveAll(), movAll(), itemAll(), smAll(), ddtAll(), resAll(), partAll(), coGet('main')]);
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
      items: backupEncode(items),
      stockmoves: backupEncode(stockmoves),
      ddts: backupEncode(ddts),
      reservations: backupEncode(reservations),
      parties: backupEncode(parties),
      company: company ? backupEncode([company]) : [],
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
    status(st, '\u2705 Backup esportato: ' + pdfs.length + ' PDF, ' + archive.length + ' documenti in archivio, ' + moves.length + ' movimenti, ' + items.length + ' articoli, ' + stockmoves.length + ' movimenti di magazzino, ' + ddts.length + ' DDT, ' + parties.length + ' clienti/fornitori.', 'ok');
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

async function importBackup(file) {
  const st = $('backup-status');
  if (!file) return;
  if (!confirm('Il ripristino sostituisce tutti i dati attuali (PDF, archivio, movimenti, magazzino, impostazioni). Continuare?')) return;
  showLoader('Ripristino dal backup\u2026');
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'pwa-v6-document' || !data.version) throw new Error('File non riconosciuto come backup di questa app');
    await dbClear(STORE);
    await dbClear(ARCHIVE);
    await dbClear(MOVEMENTS);
    await dbClear(ITEMS);
    await dbClear(STOCK_MOVES);
    await dbClear(DDTS);
    await dbClear(RESERVATIONS);
    await dbClear(PARTIES);
    await dbClear(COMPANY);
    let nPdfs = 0, nArch = 0, nMov = 0, nItems = 0, nSm = 0, nDdt = 0, nRes = 0, nPart = 0;
    for (const rec of backupDecode(data.pdfs || [])) { await dbPut(rec); nPdfs++; }
    for (const rec of backupDecode(data.archive || [])) { await archivePut(rec); nArch++; }
    for (const rec of backupDecode(data.movements || [])) { await movPut(rec); nMov++; }
    for (const rec of backupDecode(data.items || [])) { await storePut(ITEMS, rec); nItems++; }
    for (const rec of backupDecode(data.stockmoves || [])) { await storePut(STOCK_MOVES, rec); nSm++; }
    for (const rec of backupDecode(data.ddts || [])) { await storePut(DDTS, rec); nDdt++; }
    for (const rec of backupDecode(data.reservations || [])) { await storePut(RESERVATIONS, rec); nRes++; }
    for (const rec of backupDecode(data.parties || [])) { await storePut(PARTIES, rec); nPart++; }
    for (const rec of backupDecode(data.company || [])) { await storePut(COMPANY, rec); }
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
    await renderMagazzino();
    hideLoader();
    status(st, '\u2705 Ripristino completato: ' + nPdfs + ' PDF, ' + nArch + ' documenti, ' + nMov + ' movimenti, ' + nItems + ' articoli, ' + nSm + ' movimenti di magazzino, ' + nDdt + ' DDT, ' + nRes + ' riserve, ' + nPart + ' clienti/fornitori.', 'ok');
  } catch (err) {
    hideLoader();
    status(st, '\u274c ' + err.message, 'err');
  }
}

export { BACKUP_SETTINGS_KEYS, b64ToBytes, backupDecode, backupEncode, dbClear, exportBackup, importBackup, movPut };
