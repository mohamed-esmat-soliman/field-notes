/* Field Notes service worker.
 *
 * Strategy:
 *   install   precache the app shell, so the first offline open works
 *   activate  delete caches from older versions, then take control
 *   navigate  serve the cached shell (the app is a single page, so any
 *             navigation lands on index.html); network only if the cache misses
 *   assets    stale-while-revalidate: answer from cache immediately and refresh
 *             the cache in the background for the next load
 *
 * Bump VERSION whenever a shell file changes. The browser compares this file
 * byte for byte, so a changed VERSION is what tells an installed app that there
 * is something new to download.
 */

const VERSION = '2026-12-19.1';
const CACHE = `field-notes-${VERSION}`;

const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './db.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => {
        // Do not skip waiting: the page shows "a new version is ready" and the
        // reader decides when to reload.
        if (self.registration.waiting) self.registration.waiting.postMessage({ type: 'READY' });
      })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (response && response.ok && response.type === 'basic') cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);
  return cached || (await network) || new Response('', { status: 504, statusText: 'Offline' });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then((cached) => cached || fetch(request).catch(() => caches.match('./index.html')))
    );
    return;
  }

  event.respondWith(staleWhileRevalidate(request));
});
