// Service worker: precaches the app shell and case files, serves them offline.
// Bump CACHE_VERSION whenever any precached file changes.
const CACHE_VERSION = 'v1';
const CACHE = `case-files-${CACHE_VERSION}`;

const PRECACHE = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/style.css',
  'js/app.js',
  'js/i18n.js',
  'locales/sl.json',
  'icons/icon.svg',
  'icons/icon-192.png',
  'cases/last-toast/case.json',
  'cases/last-toast/locales/sl.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  // Video uses range requests; let the browser handle those directly.
  if (request.headers.has('range')) return;

  // Network first for JSON and HTML so content updates arrive; cache first for the rest.
  const networkFirst = request.mode === 'navigate' || request.url.endsWith('.json');
  event.respondWith(networkFirst ? fromNetwork(request) : fromCache(request));
});

async function fromNetwork(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) || (await cache.match('index.html'));
  }
}

async function fromCache(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}
