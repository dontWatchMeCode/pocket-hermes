// HTTP Host allowlist (DNS rebinding) and client log abuse limits.
// WebSocket origin, payload and submission limits live in routes/api/gateway.ts.

const CHAT_WINDOW_MS = 60_000
const LOG_MAX_REQUESTS = 60
const MAX_BODY_BYTES = 2_000_000

const hits = new Map<string, { count: number, resetAt: number }>()

function allowedHosts(): string[] {
  return String(useRuntimeConfig().allowedHosts ?? '')
    .split(',')
    .map(host => host.trim().toLowerCase())
    .filter(Boolean)
}

export default defineEventHandler((event) => {
  const allow = allowedHosts()
  if (allow.length) {
    const host = (getRequestHeader(event, 'host') ?? '').toLowerCase()
    if (!allow.includes(host)) {
      throw createError({ statusCode: 421, statusMessage: 'Unknown host' })
    }
  }

  const isLog = event.path.startsWith('/api/log')
  if (!isLog) return

  const declared = Number(getRequestHeader(event, 'content-length') ?? 0)
  if (declared > MAX_BODY_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
  }

  const limit = LOG_MAX_REQUESTS

  const now = Date.now()
  const key = getRequestIP(event, { xForwardedFor: false }) ?? 'local'
  const entry = hits.get(key)
  if (!entry || entry.resetAt <= now) {
    hits.set(key, { count: 1, resetAt: now + CHAT_WINDOW_MS })
    return
  }
  if (++entry.count > limit) {
    throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  }
})
