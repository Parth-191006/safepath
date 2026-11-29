/**
 * App-shell service worker.
 *
 * The shell is fetched **network-first**: a cache-first shell pins every installed
 * copy to the build it first saw, so a new deploy (or a new APK bundle) would keep
 * running old JavaScript. Offline, the cached shell is the fallback.
 *
 * It never caches /api responses and never caches map tiles — offline maps are
 * Phase 3, and stale safety data would be worse than no data. Hashed assets under
 * /assets/ are cache-first because their names change with their content.
 */
const CACHE_NAME = 'safepath-shell-v2';
const SHELL = ['/index.html', '/manifest.webmanifest', '/icon.svg', '/icon-192.png'];

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => caches.open(CACHE_NAME))
      .then((cache) => cache.addAll(SHELL).catch(() => undefined))
      .then(() => self.clients.claim()),
  );
});

function isShellRequest(request, url) {
  return request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html';
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  // Never cache the dev server's module graph (or this worker itself): stale modules
  // in development are worse than no cache at all.
  if (
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/@') ||
    url.pathname.includes('/node_modules/') ||
    url.pathname === '/sw.js'
  ) {
    return;
  }

  if (isShellRequest(request, url)) {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          const cache = await caches.open(CACHE_NAME);
          await cache.put('/index.html', fresh.clone()).catch(() => undefined);
          return fresh;
        } catch {
          const cache = await caches.open(CACHE_NAME);
          return (await cache.match('/index.html')) ?? (await cache.match(request)) ?? Response.error();
        }
      })(),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => undefined);
        }
        return response;
      });
    }),
  );
});

/**
 * Tells any open tab that an alert arrived. Useful as a UI refresh, and it keeps a
 * received alert observable on machines whose notification platform is unavailable
 * (a remote desktop can accept showNotification and still record nothing).
 */
async function broadcast(payload) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) client.postMessage(payload);
}

/**
 * SOS alerts from a linked contact. The notification is intentionally blunt and
 * opens the shared location page; the payload carries no phone numbers.
 */
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }

  const title = typeof payload.title === 'string' ? payload.title : 'SafePath';
  const body = typeof payload.body === 'string' ? payload.body : 'Open SafePath.';
  const url = typeof payload.url === 'string' ? payload.url : '/';

  event.waitUntil(
    (async () => {
      try {
        await self.registration.showNotification(title, {
          body,
          tag: typeof payload.tag === 'string' ? payload.tag : undefined,
          renotify: true,
          requireInteraction: true,
          icon: '/icon.svg',
          badge: '/icon.svg',
          data: { url },
        });
      } catch {
        // Some environments deny the notification platform; the tab message below
        // is the fallback and must not be skipped because of it.
      }
      await broadcast({ type: 'safepath:push', title, body, url });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const existing = clients.find((client) => client.url.startsWith(self.location.origin));
      if (existing) {
        return existing.focus().then(() => (existing.navigate ? existing.navigate(target) : undefined));
      }
      return self.clients.openWindow(target);
    }),
  );
});
