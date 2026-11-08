import { sidebarSessions } from '../utils/session-list'
import { dashboard } from '../utils/dashboard'

export default defineEventHandler(async () => {
  try {
    return await sidebarSessions(async (path) => {
      const response = await dashboard().request(path)
      if (!response.ok) throw new Error('Session list request failed')
      return response.json()
    })
  } catch {
    throw createError({ statusCode: 502, statusMessage: 'Session list is unavailable' })
  }
})
