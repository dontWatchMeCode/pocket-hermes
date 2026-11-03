import type { HistoryPage } from '~~/shared/chat'

// Client-only memo of one history page per session: returning to a chat paints the last
// 100 rows immediately instead of waiting for the round trip. Nothing here runs on the
// server, so the cache never leaks between requests.
const pages = new Map<string, HistoryPage>()
const inflight = new Map<string, Promise<HistoryPage>>()
const MAX_PAGES = 12

export function cachedHistory(id: string): HistoryPage | undefined {
  return pages.get(id)
}

export async function fetchHistory(id: string): Promise<HistoryPage> {
  const pending = inflight.get(id)
  if (pending) return pending
  const request = fetch(`/api/sessions/${encodeURIComponent(id)}/messages`, { headers: { accept: 'application/json' } })
    .then((response) => {
      if (!response.ok) throw new Error(`history ${response.status}`)
      return response.json() as Promise<HistoryPage>
    })
    .then((page) => {
      pages.delete(id)
      pages.set(id, page)
      while (pages.size > MAX_PAGES) pages.delete(pages.keys().next().value!)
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

export function forgetHistory(id: string) {
  pages.delete(id)
}
