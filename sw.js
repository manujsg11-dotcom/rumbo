const scope = self.registration.scope;
const prefix = 'rumbo:' + scope + ':';
const cacheName = prefix + '4';
const home = new URL('./', scope).href;
const index = new URL('index.html', scope).href;
const assets = new Set([
  home, index, ...['manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png',
    'sync-web.mjs?v=4', 'sync-core.mjs?v=4', 'firebase-config.mjs?v=4']
    .map(path => new URL(path, scope).href),
]);

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll([...assets])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(name => name.startsWith(prefix) && name !== cacheName)
      .map(name => caches.delete(name))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (request.mode === 'navigate') url.search = '';
  if (!assets.has(url.href)) return;

  // La última versión correcta sigue disponible si falla la red o el servidor.
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const key = url.href === home ? index : url.href;
    if (url.pathname.endsWith('.mjs')) {
      const versioned = await cache.match(key);
      if (versioned) return versioned;
    }
    try {
      const response = await fetch(request);
      if (response.ok) {
        await cache.put(key, response.clone()).catch(() => {});
        return response;
      }
      return (response.status >= 500 && await cache.match(key)) || response;
    } catch (error) {
      const fallback = await cache.match(key);
      if (fallback) return fallback;
      throw error;
    }
  })());
});
