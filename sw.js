/* EngFlow Service Worker — Cache-First for static assets & curated reading data */
const CACHE_VERSION = 'engflow-v50';
const OFFLINE_URL = './offline.html';

// Everything needed to run the reading & listening app offline after first load.
const PRECACHE_URLS = [
  './',
  './index.html',
  './offline.html',
  './manifest.json',
  './src/css/styles.css',
  './src/js/app.js',
  './src/js/router.js',
  './src/js/store.js',
  './src/js/cloud.js',
  './src/js/firebase-config.js',
  './src/js/ui.js',
  './src/js/net.js',
  './src/js/data.js',
  './src/js/speech.js',
  './src/js/dictionaryService.js',
  './src/js/progression.js',
  './src/js/gamification.js',
  './src/js/i18n.js',
  './src/js/placement.js',
  './src/js/home.js',
  './src/js/library.js',
  './src/js/importer.js',
  './src/js/profile.js',
  './src/js/reader.js',
  './src/js/readingPractice.js',
  './src/js/vocab.js',
  './src/data/library.json',
  './src/data/lexicon.json',
  './src/data/placement.json',
  './src/assets/icons/icon-192.png',
  './src/assets/icons/icon-512.png',
  './src/assets/icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) =>
      Promise.allSettled(PRECACHE_URLS.map((url) => cache.add(url)))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  // Skip cross-origin requests completely (Firebase, Dictionary API, MyMemory, audio CDN)
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Navigation requests: network-first, fall back to cached shell, then offline page.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((c) => c.put(request, copy));
          }
          return res;
        })
        .catch(() =>
          caches.match('./index.html').then((r) => r || caches.match(OFFLINE_URL))
        )
    );
    return;
  }

  // Same-origin static assets & JSON data: cache-first, never return offline.html on failure.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((c) => c.put(request, copy));
          }
          return res;
        })
        .catch(() => Response.error());
    })
  );
});

// Allow the page to trigger an immediate update.
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
