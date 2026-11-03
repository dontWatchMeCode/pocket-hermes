/**
 * Reconnect ladder accounting: a socket that stayed open long enough resets the backoff,
 * one that closed immediately still climbs. Kept pure so it can be regression-tested.
 */
export function nextAttemptCount(attempts: number, openedAt: number | null, now: number, stableMs: number): number {
  if (openedAt !== null && now - openedAt >= stableMs) return 0
  return attempts + 1
}
