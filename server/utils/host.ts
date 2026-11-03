const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

function parseHost(raw: string | null): string | null {
  if (!raw) return null
  try {
    return new URL(`http://${raw}`).hostname.toLowerCase()
  } catch {
    return null
  }
}

/**
 * One rule for both the HTTP guard and the WebSocket upgrade: loopback is always
 * allowed, anything else must be listed in `NUXT_ALLOWED_HOSTS` (host or host:port).
 * An empty list therefore means "this box only", which is what closes DNS rebinding.
 */
export function hostAllowed(headers: Headers, allowed: string, hostHeader = headers.get('host')): boolean {
  const raw = hostHeader?.toLowerCase()
  const hostname = parseHost(hostHeader)
  if (!raw || !hostname) return false
  if (LOOPBACK.has(hostname)) return true
  return allowed
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean)
    .some(entry => entry === raw || entry === hostname)
}

/** A browser may only upgrade from a page this server served on an allowed host. */
export function originAllowed(headers: Headers, allowed: string): boolean {
  const raw = headers.get('host')?.toLowerCase()
  const origin = headers.get('origin')
  if (!raw || !origin) return false
  if (!hostAllowed(headers, allowed, raw)) return false
  try {
    return new URL(origin).host.toLowerCase() === raw
  } catch {
    return false
  }
}
