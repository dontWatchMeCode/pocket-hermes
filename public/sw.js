/* Minimal service worker: the shell is cached, everything that talks to the
 * gateway is network-first so a stale worker can never serve an old answer.
 * There is no offline queue — a chat client that silently defers sends lies
 * about what the agent has seen. */
const SHELL_CACHE = 'hermes-shell-v1'
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== SHELL_CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  // Gateway-backed data: always the network, never the cache.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/v1/')) {
    return
  }

  // Navigations: network first, cached shell when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match('/').then(hit => hit ?? Response.error()))
    )
    return
  }

  // Build assets and icons: cache first, they are content-hashed.
  event.respondWith(
    caches.match(request).then((hit) => {
      if (hit) return hit
      return fetch(request).then((response) => {
        if (response.ok && (url.pathname.startsWith('/_nuxt/') || url.pathname.startsWith('/icon-'))) {
          const copy = response.clone()
          caches.open(SHELL_CACHE).then(cache => cache.put(request, copy))
        }
        return response
      })
    })
  )
})
