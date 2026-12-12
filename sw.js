const CACHE = 'pdf-compilatore-v22';
const PDFLIB_URL = 'https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js';
const SIGNPAD_URL = 'https://unpkg.com/signature_pad@5/dist/signature_pad.umd.min.js';
const JSBARCODE_URL = 'https://unpkg.com/jsbarcode@3.11.6/dist/JsBarcode.ean-upc.min.js';
const JSBARCODE_ALL_URL = 'https://unpkg.com/jsbarcode@3.11.6/dist/JsBarcode.all.min.js';
const ZXING_URL = 'https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js';

const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './js/core.js',
  './js/db.js',
  './js/services.js',
  './js/compilatore.js',
  './js/analisi.js',
  './js/bp.js',
  './js/contab.js',
  './js/contab-extra.js',
  './js/backup.js',
  './js/profile.js',
  './js/magazzino.js',
  './js/main.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  PDFLIB_URL,
  SIGNPAD_URL,
  JSBARCODE_URL,
  JSBARCODE_ALL_URL,
  ZXING_URL
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* Network-first: ogni apertura scarica la pagina aggiornata (come V6 Chat),
 * la cache serve solo da offline. Prima era cache-first e a ogni
 * aggiornamento il telefono mostrava il bundle vecchio finché non si
 * cancellavano i dati del sito. */
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.pathname.includes('/api/')) return;
  event.respondWith(
    fetch(event.request).then((response) => {
      if (response.ok && (url.origin === location.origin || url.origin === 'https://unpkg.com')) {
        const clone = response.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, clone));
      }
      return response;
    }).catch(() =>
      caches.match(event.request, { ignoreSearch: url.origin === location.origin }).then((cached) => {
        if (cached) return cached;
        if (event.request.mode === 'navigate') return caches.match('./index.html');
      })
    )
  );
});
