import { hostAllowed } from '../utils/host'
import { requestAllowed } from '../utils/request-limit'

// Host allowlist (DNS rebinding). Loopback is always accepted; any other host must be
// listed in NUXT_ALLOWED_HOSTS, so an unset list means "this box only", not "anyone".
const LOG_MAX_REQUESTS = 60
const MAX_BODY_BYTES = 2_000_000
const LOG_WINDOW_MS = 60_000

export default defineEventHandler((event) => {
  const config = useRuntimeConfig()
  if (!hostAllowed(new Headers(event.node.req.headers as Record<string, string>), String(config.allowedHosts ?? ''))) {
    throw createError({ statusCode: 421, statusMessage: 'Unknown host' })
  }

  if (!event.path.startsWith('/api/log')) return

  const declared = Number(getRequestHeader(event, 'content-length') ?? 0)
  if (declared > MAX_BODY_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
  }

  const key = `log:${getRequestIP(event, { xForwardedFor: false }) ?? 'local'}`
  if (!requestAllowed(key, LOG_MAX_REQUESTS, Date.now(), LOG_WINDOW_MS)) {
    throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  }
})
