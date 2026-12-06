// Reeltape Service Worker
// Strategy: cache-first for the app shell (so the app boots instantly offline),
// network-first (falling back to cache) for everything else it touches.
// Bump CACHE_VERSION whenever shipped files change — this is the app's whole
// "version management" story: it forces old caches to be dropped on activate.

const CACHE_VERSION = 'reeltape-v2.33.0'; // ReelTape 2.8.0 release candidate
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const RUNTIME_CACHE = `${CACHE_VERSION}-runtime`;

// Files that must be available offline from the very first load.
// Vite fingerprints built assets, so in production we also lean on the
// runtime cache (populated as files are requested) rather than a hardcoded
// asset list here — that keeps this file build-tool-agnostic.
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('reeltape-') && key !== SHELL_CACHE && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Never intercept non-GET requests (e.g. any future API calls).
  if (request.method !== 'GET') return;

  // Don't cache cross-origin requests (fonts CDN etc.) beyond the browser's
  // own HTTP cache — avoids silently storing third-party content forever.
  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (sameOrigin && response && response.status === 200) {
            const clone = response.clone();
            caches.open(RUNTIME_CACHE).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => cached || caches.match('./index.html'));

      // Cache-first for the app shell so first paint is instant offline;
      // otherwise race isn't needed — return cache immediately if present,
      // and still refresh it in the background for next time.
      if (cached) {
        networkFetch.catch(() => {});
        return cached;
      }
      return networkFetch;
    })
  );
});

// Allows the page to ask the SW to activate immediately after an update
// (used by ui/updateBanner in app.js when a new version is detected).
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
