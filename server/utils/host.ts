const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

function parse(raw: string | null): { hostname: string, host: string } | null {
  if (!raw || /[\\/@]/.test(raw)) return null
  try {
    const url = new URL(`http://${raw}`)
    return { hostname: url.hostname.toLowerCase(), host: url.host.toLowerCase() }
  } catch {
    return null
  }
}

/**
 * One rule for both the HTTP guard and the WebSocket upgrade: loopback is always
 * allowed, anything else must be listed in `NUXT_ALLOWED_HOSTS` (host or host:port).
 * An empty list therefore means "this box only", which is what closes DNS rebinding.
 * This is not access control: a peer that can reach the port can still set these headers.
 */
export function hostAllowed(headers: Headers, allowed: string, hostHeader = headers.get('host')): boolean {
  const parsed = parse(hostHeader)
  if (!parsed) return false
  if (LOOPBACK.has(parsed.hostname)) return true
  return allowed
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean)
    .some(entry => entry === parsed.host || entry === parsed.hostname)
}

/** A browser may only upgrade from a page this server served on an allowed host. */
export function originAllowed(headers: Headers, allowed: string): boolean {
  const host = parse(headers.get('host'))
  const origin = headers.get('origin')
  if (!host || !origin) return false
  if (!hostAllowed(headers, allowed)) return false
  try {
    const originUrl = new URL(origin)
    // Compare scheme-normalised hosts: a proxy that appends :443 to Host must not 403.
    const normalise = (url: URL) => `${url.hostname.toLowerCase()}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`
    const originHost = normalise(originUrl)
    const hostUrl = new URL(`${originUrl.protocol}//${host.host}`)
    return originHost === normalise(hostUrl)
  } catch {
    return false
  }
}
