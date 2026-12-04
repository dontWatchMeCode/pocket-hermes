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

/** Anything the sidebar lists by id: enough of a row for a refresh merge. */
interface Identified {
  id: string
}

/**
 * A refresh re-reads the loaded window of the CURRENT ordering. Rows that newer activity
 * pushed below that window are kept after it, so a deep list survives a refresh instead of
 * shrinking; with no pages beyond the window the union is the whole list and old rows are
 * gone for real (deleted or renamed), so they drop.
 */
export function mergedRefresh<T extends Identified>(pages: Array<{ sessions: T[], hasMore: boolean }>, previous: T[]): { sessions: T[], hasMore: boolean } {
  const unique = new Map<string, T>()
  for (const page of pages) {
    for (const session of page.sessions) if (!unique.has(session.id)) unique.set(session.id, session)
  }
  const hasMore = pages.at(-1)?.hasMore === true
  const keep = hasMore ? previous.filter(session => !unique.has(session.id)) : []
  return { sessions: [...unique.values(), ...keep], hasMore }
}
