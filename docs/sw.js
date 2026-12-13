/**
 * Service Worker offline-first per Mercatini 3D POS.
 * - Precache di tutti gli asset statici dell'app (inclusa html5-qrcode.min.js)
 * - Le richieste verso Google Apps Script restano sempre Network-Only (mai in cache)
 */

const CACHE_NAME = 'mercatini-3d-pos-v21-resoconto';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './resoconto.html',
  './resoconto.css',
  './js/resoconto.js',
  './labels.html',
  './ricevuta.html',
  './ricevuta.css',
  './js/ricevuta.js',
  './js/receipts.js',
  './js/quote-receipts.js',
  './preventivi.html',
  './preventivi.css',
  './js/preventivi.js',
  './styles.css',
  './labels.css',
  './manifest.json',
  './js/app.js',
  './js/store.js',
  './js/offline-vault.js',
  './js/api.js',
  './js/scanner.js',
  './js/labels.js',
  './js/demo-data.js',
  './vendor/html5-qrcode.min.js',
  './vendor/qrcode.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Mai mettere in cache le chiamate API verso Google Apps Script o domini esterni
  if (url.origin !== self.location.origin) {
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((networkResp) => {
        if (networkResp && networkResp.status === 200 && networkResp.type === 'basic') {
          const copy = networkResp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return networkResp;
      });
    })
  );
});
