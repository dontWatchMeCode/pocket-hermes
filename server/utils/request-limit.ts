const hits = new Map<string, { count: number, resetAt: number }>()

/** Shared across socket generations: reconnecting cannot bypass submission limits. */
export function requestAllowed(key: string, limit: number, now = Date.now(), windowMs = 60_000): boolean {
  if (hits.size > 10_000) {
    for (const [key, value] of hits) if (value.resetAt <= now) hits.delete(key)
    if (hits.size > 10_000) return false
  }
  const entry = hits.get(key)
  if (!entry || entry.resetAt <= now) {
    hits.set(key, { count: 1, resetAt: now + windowMs })
    return true
  }
  return ++entry.count <= limit
}
