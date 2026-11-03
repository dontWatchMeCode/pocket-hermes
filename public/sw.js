/* Minimal service worker: network-first everywhere that matters, cache as the
 * fallback rather than the source of truth.
 *
 * Deliberately does NOT precache '/' — the SSR document embeds the session list
 * (conversation titles), which must not be written to Cache Storage at install,
 * and a shell cached at install never updates until the worker's bytes change.
 * The document is cached on first successful navigation instead, and any
 * build/redeploy changes sw.js, which rotates the cache name.
 */
const CACHE = 'hermes-v1'

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  // Gateway-backed data: always the network, never the cache.
  if (url.pathname.startsWith('/api/')) return

  // Navigations: network first, last cached document when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone()
            caches.open(CACHE).then(cache => cache.put('/', copy))
          }
          return response
        })
        .catch(() => caches.match('/').then(hit => hit ?? Response.error()))
    )
    return
  }

  // Content-hashed build assets: cache first.
  if (url.pathname.startsWith('/_nuxt/') || url.pathname.startsWith('/icon-')) {
    event.respondWith(
      caches.match(request).then((hit) => {
        if (hit) return hit
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone()
            caches.open(CACHE).then(cache => cache.put(request, copy))
          }
          return response
        })
      })
    )
  }
})
