const SHELL_CACHE = 'bookhighlighter-shell-v3';
const COVERS_CACHE = 'bookhighlighter-covers-v1';
const MODELS_CACHE = 'bookhighlighter-models-v1';
const SHELL_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

/**
 * A file that is gone is answered with the page itself, and a 200: kept as the
 * script it was asked for, it broke the app until the cache was cleared.
 */
const isPage = response =>
  (response.headers.get('content-type') || '').includes('text/html');

/** Keep the newest page, and let go of the scripts of the build before it. */
const keepPage = async response => {
  const cache = await caches.open(SHELL_CACHE);
  const page = await response.clone().text();
  const before = await cache.match('/index.html');
  if (before && (await before.text()) !== page) {
    const kept = await cache.keys();
    await Promise.all(
      kept
        .filter(({ url }) => {
          const { pathname } = new URL(url);
          return pathname.startsWith('/assets/') && !page.includes(pathname);
        })
        .map(old => cache.delete(old)),
    );
  }
  await cache.put('/index.html', response);
};

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then(cache => cache.addAll(SHELL_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys =>
        Promise.all(
          keys
            .filter(
              key =>
                key !== SHELL_CACHE &&
                key !== COVERS_CACHE &&
                key !== MODELS_CACHE,
            )
            .map(key => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Stale-while-revalidate runtime cache for Cloudinary book covers & avatars.
  if (url.hostname === 'res.cloudinary.com') {
    event.respondWith(
      caches.open(COVERS_CACHE).then(async cache => {
        const cached = await cache.match(request);
        const network = fetch(request)
          .then(response => {
            if (response.ok || response.type === 'opaque') {
              void cache.put(request, response.clone());
            }
            return response;
          })
          .catch(() => cached);
        return cached || (await network) || Response.error();
      }),
    );
    return;
  }

  // Same-origin App Shell + hashed Vite static chunks (/assets/*).
  if (url.origin === self.location.origin) {
    if (request.mode === 'navigate') {
      event.respondWith(
        fetch(request, { cache: 'no-cache' })
          .then(response => {
            if (response.ok) event.waitUntil(keepPage(response.clone()));
            return response;
          })
          .catch(async () => {
            const cache = await caches.open(SHELL_CACHE);
            return (
              (await cache.match('/index.html')) ||
              (await cache.match('/')) ||
              Response.error()
            );
          }),
      );
      return;
    }

    if (url.pathname.startsWith('/models/')) {
      event.respondWith(
        caches.open(MODELS_CACHE).then(async cache => {
          const cached = await cache.match(request);
          if (cached) return cached;

          try {
            const response = await fetch(request);
            if (response.ok) void cache.put(request, response.clone());
            return response;
          } catch {
            return Response.error();
          }
        }),
      );
      return;
    }

    if (
      url.pathname.startsWith('/assets/') ||
      url.pathname.startsWith('/icons/') ||
      SHELL_URLS.includes(url.pathname)
    ) {
      event.respondWith(
        caches.open(SHELL_CACHE).then(async cache => {
          const cached = await cache.match(request);
          if (cached && url.pathname.startsWith('/assets/')) return cached;

          try {
            const response = await fetch(request);
            if (response.ok && !isPage(response))
              void cache.put(request, response.clone());
            return response;
          } catch {
            return cached || Response.error();
          }
        }),
      );
    }
  }
});
