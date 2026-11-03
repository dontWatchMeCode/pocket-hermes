/**
 * Request guard for the API surface.
 *
 * The app has no login (see docs/plan.md): the deployment model is "reachable
 * only from my tailnet". That makes two things worth enforcing here rather than
 * trusting the browser: the Host header (DNS rebinding would otherwise turn any
 * page into a same-origin client that can drive the agent) and basic abuse caps
 * on the one route that spends money.
 */

const CHAT_WINDOW_MS = 60_000
const CHAT_MAX_REQUESTS = 20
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

  if (!event.path.startsWith('/api/chat')) return

  const declared = Number(getRequestHeader(event, 'content-length') ?? 0)
  if (declared > MAX_BODY_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
  }

  const now = Date.now()
  const key = getRequestIP(event, { xForwardedFor: false }) ?? 'local'
  const entry = hits.get(key)
  if (!entry || entry.resetAt <= now) {
    hits.set(key, { count: 1, resetAt: now + CHAT_WINDOW_MS })
    return
  }
  if (++entry.count > CHAT_MAX_REQUESTS) {
    throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  }
})
