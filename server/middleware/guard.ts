import { MAX_BODY_BYTES, MAX_PIN_BODY_BYTES } from '../utils/body'
import { MAX_UPLOAD_BODY } from '../utils/uploads'
import { hostAllowed, originAllowed } from '../utils/host'
import { requestAllowed } from '../utils/request-limit'

// Host allowlist (DNS rebinding). Loopback is always accepted; any other host must be
// listed in NUXT_ALLOWED_HOSTS, so an unset list means "this box only", not "anyone".
const LOG_MAX_REQUESTS = 60
const LOG_WINDOW_MS = 60_000

export default defineEventHandler((event) => {
  const config = useRuntimeConfig()
  if (!hostAllowed(new Headers(event.node.req.headers as Record<string, string>), String(config.allowedHosts ?? ''))) {
    throw createError({ statusCode: 421, statusMessage: 'Unknown host' })
  }

  const method = getMethod(event)
  if (method !== 'GET' && method !== 'HEAD') {
    // Same rule as the WebSocket upgrade: a page this server served, on an allowed host.
    if (!originAllowed(new Headers(event.node.req.headers as Record<string, string>), String(config.allowedHosts ?? ''))) {
      throw createError({ statusCode: 403, statusMessage: 'Cross-origin request refused' })
    }
  }

  // A cheap refusal before any body is read; routes still cap their own reader.
  const path = event.path.split('?')[0]
  const limit = path === '/api/upload' ? MAX_UPLOAD_BODY : path === '/api/pins' ? MAX_PIN_BODY_BYTES : MAX_BODY_BYTES
  const declared = Number(getRequestHeader(event, 'content-length') ?? 0)
  if (declared > limit) {
    throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
  }

  if (!event.path.startsWith('/api/log')) return

  const key = `log:${getRequestIP(event, { xForwardedFor: false }) ?? 'local'}`
  if (!requestAllowed(key, LOG_MAX_REQUESTS, Date.now(), LOG_WINDOW_MS)) {
    throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  }
})
