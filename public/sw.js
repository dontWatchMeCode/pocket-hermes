// Network-first; the shell is cached on first navigation, never at install
// (the SSR document embeds session titles).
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

  // Gateway data: network only.
  if (url.pathname.startsWith('/api/')) return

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

  // Content-hashed: safe to cache first. `/_nuxt/builds/` is the build manifest under a
  // fixed name; caching it would pin a client to the build it first saw.
  if ((url.pathname.startsWith('/_nuxt/') && !url.pathname.startsWith('/_nuxt/builds/')) || url.pathname.startsWith('/icon-')) {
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
