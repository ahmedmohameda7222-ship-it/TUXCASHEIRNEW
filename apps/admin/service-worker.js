// Generated with the exact production build's public static assets. No user data.
const CACHE_PREFIX = 'tux-admin-static-';
const CACHE = CACHE_PREFIX + '__TUX_BUILD_ID__';
const ASSETS = __TUX_ASSETS__;
const staticPaths = new Set(ASSETS);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(ASSETS.map(path => new Request(path, { credentials: 'omit', cache: 'reload' })));
  })());
  // Wait until an owner explicitly asks for activation, or every old window closes.
});

self.addEventListener('message', event => {
  if (event.data?.type !== 'TUX_ADMIN_ACTIVATE_UPDATE' || !event.source?.url) return;
  const source = new URL(event.source.url);
  if (source.origin !== self.location.origin) return;
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // A manually activated worker can control old documents that still use
    // their previous build's hashed lazy chunks. Keep those caches until a
    // natural activation with no open windows. No private data is stored.
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows.length > 0) return;
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE).map(key => caches.delete(key)));
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      url.pathname.startsWith('/api/') || url.pathname === '/api') return;
  if (request.mode === 'navigate') {
    // A navigation gets the active worker's coherent shell. Existing
    // documents are never navigated by the service worker.
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match('/index.html')) || fetch(request);
    })());
  } else if (!url.search && staticPaths.has(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match(url.pathname)) || fetch(request);
    })());
  } else if (!url.search && url.pathname.startsWith('/assets/')) {
    // Only public, build-generated immutable asset paths qualify. Never use
    // a previous HTML shell, an API response, or arbitrary runtime cache.
    event.respondWith((async () => {
      const keys = await caches.keys();
      for (const key of keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE)) {
        const cached = await (await caches.open(key)).match(url.pathname);
        if (cached) return cached;
      }
      return fetch(request);
    })());
  }
});
