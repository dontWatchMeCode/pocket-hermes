import type { HistoryPage } from '~~/shared/chat'

// Client-only memo of one history page per session: returning to a chat paints the last
// 100 rows immediately instead of waiting for the round trip. Nothing here runs on the
// server, so the cache never leaks between requests.
const pages = new Map<string, HistoryPage>()
const fetchedAt = new Map<string, number>()
const inflight = new Map<string, Promise<HistoryPage>>()
const MAX_PAGES = 12

export function cachedHistory(id: string): HistoryPage | undefined {
  return pages.get(id)
}

/** `maxAgeMs` > 0 reuses a page fetched that recently (e.g. the sidebar's hover prefetch). */
export async function fetchHistory(id: string, maxAgeMs = 0): Promise<HistoryPage> {
  const pending = inflight.get(id)
  if (pending) return pending
  const cached = pages.get(id)
  if (cached && Date.now() - (fetchedAt.get(id) ?? 0) < maxAgeMs) return cached
  const request = fetch(`/api/sessions/${encodeURIComponent(id)}/messages`, { headers: { accept: 'application/json' } })
    .then((response) => {
      if (!response.ok) throw new Error(`history ${response.status}`)
      return response.json() as Promise<HistoryPage>
    })
    .then((page) => {
      pages.delete(id)
      pages.set(id, page)
      fetchedAt.set(id, Date.now())
      while (pages.size > MAX_PAGES) {
        const oldest = pages.keys().next().value!
        pages.delete(oldest)
        fetchedAt.delete(oldest)
      }
      return page
    })
    .finally(() => { inflight.delete(id) })
  inflight.set(id, request)
  return request
}

/** Warm the cache and the route chunk without navigating. */
export function prefetchChat(id: string) {
  if (!pages.has(id) && !inflight.has(id)) void fetchHistory(id).catch(() => undefined)
  if (import.meta.client) void preloadRouteComponents(`/chat/${id}`).catch(() => undefined)
}
