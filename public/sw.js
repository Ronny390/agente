const CACHE_NAME = 'finanzas-shell-v13';
const SHELL_ASSETS = [
  '/',
  '/styles.css',
  '/app.js',
  '/manifest.webmanifest',
  '/icon-192.png?v=2',
  '/icon-512.png?v=2',
  '/icon.svg?v=2'
];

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

async function fetchAndUpdateCache(req, url) {
  const resp = await fetch(req);
  if (!resp || resp.status !== 200) return resp;
  const ct = String(resp.headers.get('content-type') || '').toLowerCase();
  if ((url.pathname === '/app.js' || url.pathname === '/styles.css') && ct.includes('text/html')) {
    return resp;
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    const cloned = resp.clone();
    const html = await cloned.text();
    if (!html.includes('Asistente Financiero')) return resp;
  }
  const toCache = resp.clone();
  caches.open(CACHE_NAME).then((cache) => cache.put(req, toCache)).catch(() => null);
  return resp;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // Stale-while-revalidate: abre al instante desde caché (evita esperar pantallas de arranque) y actualiza en segundo plano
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
