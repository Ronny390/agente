const CACHE_NAME = 'finanzas-shell-v20';
const SHELL_ASSETS = [
  '/',
  '/styles.css',
  '/app.js',
  '/manifest.webmanifest',
  '/icon-192.png?v=2',
  '/icon-512.png?v=2',
  '/icon.svg?v=2'
];
const NETWORK_FIRST_PATHS = new Set(['/', '/index.html', '/app.js', '/styles.css']);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => null)
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

async function fetchAndUpdateCache(req, url, timeoutMs = 0) {
  let timer = null;
  const ctrl = timeoutMs > 0 && typeof AbortController !== 'undefined' ? new AbortController() : null;
  if (ctrl) timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(ctrl ? new Request(req, { signal: ctrl.signal, cache: 'no-cache' }) : req);
    if (!resp || resp.status !== 200) return resp;
    const ct = String(resp.headers.get('content-type') || '').toLowerCase();
    if ((url.pathname === '/app.js' || url.pathname === '/styles.css') && ct.includes('text/html')) {
      return resp;
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const cloned = resp.clone();
      const html = await cloned.text();
      if (!html.includes('Billetera')) return resp;
    }
    const toCache = resp.clone();
    caches.open(CACHE_NAME).then((cache) => cache.put(req, toCache)).catch(() => null);
    return resp;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (NETWORK_FIRST_PATHS.has(url.pathname)) {
    event.respondWith(
      fetchAndUpdateCache(req, url, 3500)
        .then((resp) => (resp && resp.ok ? resp : caches.match(req)))
        .catch(() => caches.match(req).then((c) => c || caches.match('/')))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const networkPromise = fetchAndUpdateCache(req, url).catch(() => null);
      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }
      return networkPromise.then((resp) => resp || caches.match('/'));
    })
  );
});
