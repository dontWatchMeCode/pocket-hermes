/**
 * Rows per source in one list page. The gateway caps `limit` here
 * (`web_routers/sessions.py`), so the client, the route and the sidebar share this number.
 */
export const SESSION_PAGE_SIZE = 100

/** A requested page size, clamped to what one page may ask for. */
export function pageSize(limit?: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return SESSION_PAGE_SIZE
  return Math.min(SESSION_PAGE_SIZE, Math.max(1, Math.trunc(limit)))
}

/** A requested page offset; never negative, never fractional, never NaN. */
export function pageOffset(offset?: number): number {
  if (typeof offset !== 'number' || !Number.isFinite(offset)) return 0
  return Math.max(0, Math.trunc(offset))
}
