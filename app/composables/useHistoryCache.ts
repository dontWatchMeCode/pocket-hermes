import { historyUrl, type HistoryPage } from '~~/shared/chat'

// Client-only memo of one history page per session: returning to a chat paints the last
// 100 rows immediately instead of waiting for the round trip. Nothing here runs on the
// server, so the cache never leaks between requests.
const pages = new Map<string, HistoryPage>()
const requested = new Map<string, number>()
const inflight = new Map<string, Promise<HistoryPage>>()
const MAX_PAGES = 12
const HISTORY_TIMEOUT_MS = 20_000
let sequence = 0

export function cachedHistory(id: string): HistoryPage | undefined {
  return pages.get(id)
}

export async function fetchHistoryPage(id: string, offset?: number | null): Promise<HistoryPage> {
  const response = await fetch(historyUrl(id, offset), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`history ${response.status}`)
  return response.json()
}

/**
 * Always a new request: the page must be read after the caller's `session.resume`, or a
 * turn that finished in between would be missing. The cache only paints the next visit.
 */
export async function fetchHistory(id: string): Promise<HistoryPage> {
  const order = ++sequence
  // A request that never answers must end in the retryable history error, not an endless spinner.
  const request = fetchHistoryPage(id)
    .then((page) => {
      // A slower, older request (e.g. a hover prefetch) must not replace a newer page.
      if ((requested.get(id) ?? 0) > order) return page
      pages.delete(id)
      pages.set(id, page)
      requested.set(id, order)
      while (pages.size > MAX_PAGES) {
        const oldest = pages.keys().next().value!
        pages.delete(oldest)
        requested.delete(oldest)
      }
      return page
    })
    .finally(() => {
      if (inflight.get(id) === request) inflight.delete(id)
    })
  inflight.set(id, request)
  return request
}

/** Warm the cache and the route chunk without navigating. */
export function prefetchChat(id: string) {
  if (!pages.has(id) && !inflight.has(id)) void fetchHistory(id).catch(() => undefined)
  if (import.meta.client) void preloadRouteComponents(`/chat/${id}`).catch(() => undefined)
}
