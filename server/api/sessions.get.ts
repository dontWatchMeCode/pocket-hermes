import { sidebarSessions, type HermesListRow, type SessionListPage } from '../utils/session-list'
import { SESSION_PAGE_SIZE } from '../../shared/session-page'
import { dashboard } from '../utils/dashboard'
import { readPins } from '../utils/pins'
import { isSessionId } from '../utils/session-id'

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
  // `sidebarSessions` clamps both, so the page size lives in one place.
  const offset = pageNumber(query.offset, 0)
  const limit = pageNumber(query.limit, SESSION_PAGE_SIZE)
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
          // An id that is not a chat name would make this read a different endpoint.
          if (!isSessionId(id)) return null
          const response = await dashboard().request(`/api/sessions/${encodeURIComponent(id)}`)
          // A pin on a deleted chat is not an error.
          if (response.status === 404) return null
          if (!response.ok) throw new Error('Session detail request failed')
          return await response.json() as HermesListRow
        },
        lineage: async (id: string) => {
          if (!isSessionId(id)) return null
          const response = await dashboard().request(`/api/sessions/${encodeURIComponent(id)}/latest-descendant`)
          if (!response.ok) return null
          const data = await response.json() as { path?: unknown }
          if (!Array.isArray(data.path)) return null
          // Each entry becomes a detail read, so anything that cannot name a chat is dropped.
          return data.path.filter(isSessionId)
        }
      }
    })
  } catch {
    throw createError({ statusCode: 502, statusMessage: 'Session list is unavailable' })
  }
})
