import { SIDEBAR_PAGE_SIZE, sidebarSessions, type HermesListRow, type SessionListPage } from '../utils/session-list'
import { dashboard } from '../utils/dashboard'
import { readPins } from '../utils/pins'

function pageNumber(raw: unknown, fallback: number): number {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return fallback
  return Number(raw)
}

async function read<T>(path: string): Promise<T> {
  const response = await dashboard().request(path)
  if (!response.ok) throw new Error('Session list request failed')
  return await response.json() as T
}

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const offset = pageNumber(query.offset, 0)
  const limit = Math.min(SIDEBAR_PAGE_SIZE, Math.max(1, pageNumber(query.limit, SIDEBAR_PAGE_SIZE)))
  try {
    // A pins failure must not cost the list; an unpinned sidebar is still usable.
    const pins = await readPins().catch(() => [])
    return await sidebarSessions({
      pins,
      offset,
      limit,
      reader: {
        list: (path: string) => read<SessionListPage>(path),
        detail: async (id: string) => {
          const response = await dashboard().request(`/api/sessions/${encodeURIComponent(id)}`)
          // A pin on a deleted chat is not an error.
          if (response.status === 404) return null
          if (!response.ok) throw new Error('Session detail request failed')
          return await response.json() as HermesListRow
        },
        lineage: async (id: string) => {
          const response = await dashboard().request(`/api/sessions/${encodeURIComponent(id)}/latest-descendant`)
          if (!response.ok) return null
          const data = await response.json() as { path?: unknown }
          return Array.isArray(data.path) && data.path.every(entry => typeof entry === 'string')
            ? data.path as string[]
            : null
        }
      }
    })
  } catch {
    throw createError({ statusCode: 502, statusMessage: 'Session list is unavailable' })
  }
})
