/* Service Worker - Biblioteka - PWA
 * Strategie:
 *  - /api/ (GET): network-first, cache tylko udanych odpowiedzi; mutacje zawsze sieć i czyszczą cache API.
 *  - /covers/, /assets/, /icons/: cache-first (runtime cache).
 *  - Nawigacja / HTML: network-first z fallbackiem do cache /index.html.
 * Podbij CACHE_VERSION przy zmianie app shell.
 */
const CACHE_VERSION = 'v4'
const SHELL_CACHE = `biblioteczka-shell-${CACHE_VERSION}`
const RUNTIME_CACHE = `biblioteczka-runtime-${CACHE_VERSION}`
const API_CACHE = `biblioteczka-api-${CACHE_VERSION}`

const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-192.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  const current = new Set([SHELL_CACHE, RUNTIME_CACHE, API_CACHE])
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('biblioteczka-') && !current.has(key))
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

function apiErrorResponse() {
  return new Response(
    JSON.stringify({
      error: 'Brak połączenia z serwerem. Spróbuj ponownie, gdy wrócisz do sieci.',
    }),
    {
      status: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    },
  )
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  const url = new URL(req.url)

  // Tylko nasz origin; resztę (np. Google Fonts) zostawiamy przeglądarce.
  if (url.origin !== self.location.origin) return

  // --- API: network-first, bez cache'owania błędów ---
  if (url.pathname.startsWith('/api/')) {
    if (req.method !== 'GET') {
      // Mutacje zawsze przez sieć; po sukcesie czyścimy cache GET /api/,
      // żeby offline nie pokazywał nieaktualnego stanu biblioteki.
      event.respondWith(
        fetch(req).then(async (res) => {
          if (res.ok) {
            try {
              await caches.delete(API_CACHE)
            } catch {
              /* ignore */
            }
          }
          return res
        }),
      )
      return
    }
    event.respondWith(
      fetch(req)
        .then(async (res) => {
          if (res.ok) {
            try {
              const cache = await caches.open(API_CACHE)
              await cache.put(req, res.clone())
            } catch {
              /* ignore */
            }
          }
          return res
        })
        .catch(async () => {
          const cached = await caches.match(req)
          return cached || apiErrorResponse()
        }),
    )
    return
  }

  // --- Okładki, hashowane assety i ikony: cache-first ---
  if (
    url.pathname.startsWith('/covers/') ||
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/')
  ) {
    event.respondWith(
      caches.open(RUNTIME_CACHE).then(async (cache) => {
        const cached = await cache.match(req)
        if (cached) return cached
        const res = await fetch(req)
        if (res.ok && res.status === 200) {
          await cache.put(req, res.clone())
        }
        return res
      }),
    )
    return
  }

  // --- Nawigacja / HTML: network-first z fallbackiem offline do index.html ---
  if (req.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(
      fetch(req)
        .then(async (res) => {
          if (res.ok) {
            try {
              const cache = await caches.open(SHELL_CACHE)
              await cache.put('/index.html', res.clone())
            } catch {
              /* ignore */
            }
          }
          return res
        })
        .catch(async () => {
          const cached =
            (await caches.match('/index.html')) || (await caches.match('/'))
          return cached || Response.error()
        }),
    )
    return
  }

  // --- Pozostałe pliki z roota (manifest, sw.js itd.): network-first, cache fallback ---
  event.respondWith(
    fetch(req)
      .then(async (res) => {
        if (res.ok && req.method === 'GET') {
          try {
            const cache = await caches.open(SHELL_CACHE)
            await cache.put(req, res.clone())
          } catch {
            /* ignore */
          }
        }
        return res
      })
      .catch(() => caches.match(req).then((cached) => cached || Response.error())),
  )
})
