/* PWA V6 — Persistenza IndexedDB (PDF, archivio, movimenti) */

/* ---------- IndexedDB ---------- */

const DB_NAME = 'pdf-compilatore';
const STORE = 'pdfs';
const ARCHIVE = 'archive';
const MOVEMENTS = 'movements';
const ITEMS = 'items';
const STOCK_MOVES = 'stockmoves';
const DDTS = 'ddts';
const RESERVATIONS = 'reservations';
const COMPANY = 'company';
const PARTIES = 'parties';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 6);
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
      if (!db.objectStoreNames.contains(ITEMS)) {
        db.createObjectStore(ITEMS, { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(STOCK_MOVES)) {
        db.createObjectStore(STOCK_MOVES, { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(DDTS)) {
        db.createObjectStore(DDTS, { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(RESERVATIONS)) {
        db.createObjectStore(RESERVATIONS, { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(COMPANY)) {
        db.createObjectStore(COMPANY, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(PARTIES)) {
        db.createObjectStore(PARTIES, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function storeAll(store) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  }));
}

function storeAdd(store, rec) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).add(rec);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

function storePut(store, rec) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).put(rec);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  }));
}

function storeDelete(store, key) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).delete(key);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
  }));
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

const itemAll = () => storeAll(ITEMS);
const itemAdd = (rec) => storeAdd(ITEMS, rec);
const itemPut = (rec) => storePut(ITEMS, rec);
const itemDelete = (id) => storeDelete(ITEMS, id);
const smAll = () => storeAll(STOCK_MOVES);
const smAdd = (rec) => storeAdd(STOCK_MOVES, rec);
const smDelete = (id) => storeDelete(STOCK_MOVES, id);
const resAll = () => storeAll(RESERVATIONS);
const resAdd = (rec) => storeAdd(RESERVATIONS, rec);
const resDelete = (id) => storeDelete(RESERVATIONS, id);
const ddtAll = () => storeAll(DDTS);
const ddtAdd = (rec) => storeAdd(DDTS, rec);
const ddtDelete = (id) => storeDelete(DDTS, id);
const coGet = (key) => storeAll(COMPANY).then((rows) => rows.find((r) => r.key === key) || null);
const coPut = (rec) => storePut(COMPANY, rec);
const partAll = () => storeAll(PARTIES);
const partAdd = (rec) => storeAdd(PARTIES, rec);
const partPut = (rec) => storePut(PARTIES, rec);
const partDelete = (id) => storeDelete(PARTIES, id);

export { ARCHIVE, COMPANY, DB_NAME, DDTS, ITEMS, MOVEMENTS, PARTIES, RESERVATIONS, STOCK_MOVES, STORE, archiveAdd, archiveAll, archiveDelete, archivePut, coGet, coPut, ddtAdd, ddtAll, ddtDelete, dbAll, dbDelete, dbPut, itemAdd, itemAll, itemDelete, itemPut, openDb, partAdd, partAll, partDelete, partPut, resAdd, resAll, resDelete, smAdd, smAll, smDelete, storeAll, storeDelete, storePut };
