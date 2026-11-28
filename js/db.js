/* PWA V6 — Persistenza IndexedDB (PDF, archivio, movimenti) */

/* ---------- IndexedDB ---------- */

const DB_NAME = 'pdf-compilatore';
const STORE = 'pdfs';
const ARCHIVE = 'archive';
const MOVEMENTS = 'movements';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 3);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'name' });
      }
      if (!db.objectStoreNames.contains(ARCHIVE)) {
        db.createObjectStore(ARCHIVE, { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(MOVEMENTS)) {
        db.createObjectStore(MOVEMENTS, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbAll() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(rec) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readwrite').objectStore(STORE).put(rec);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}

async function dbDelete(name) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readwrite').objectStore(STORE).delete(name);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}

async function archiveAdd(run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(ARCHIVE, 'readwrite').objectStore(ARCHIVE).add(run);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function archiveAll() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(ARCHIVE, 'readonly').objectStore(ARCHIVE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function archivePut(run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(ARCHIVE, 'readwrite').objectStore(ARCHIVE).put(run);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}

async function archiveDelete(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(ARCHIVE, 'readwrite').objectStore(ARCHIVE).delete(id);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  });
}

export { ARCHIVE, DB_NAME, MOVEMENTS, STORE, archiveAdd, archiveAll, archiveDelete, archivePut, dbAll, dbDelete, dbPut, openDb };
