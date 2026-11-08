import type { HermesSession } from './hermes.ts'

interface SessionListPage {
  sessions?: HermesSession[]
}

/** Empty scheduler runs are not conversations; keep empty interactive drafts. */
export async function sidebarSessions(request: (path: string) => Promise<SessionListPage>) {
  // Use the web app's DB filters before LIMIT. Empty cron runs must never crowd
  // real chats out of the result window, however many scheduler runs exist.
  const pages = await Promise.all([
    request('/api/sessions?limit=100&order=recent&exclude_sources=cron&min_messages=0'),
    request('/api/sessions?limit=100&order=recent&source=cron&min_messages=1')
  ])
  const sessions = new Map<string, HermesSession>()
  for (const page of pages) {
    for (const session of page.sessions ?? []) {
      if (!session?.id || (session.source === 'cron' && session.message_count === 0)) continue
      // Preserve backfilled pins, without duplicating a row present in both lists.
      if (!sessions.has(session.id)) sessions.set(session.id, session)
    }
  }

  return [...sessions.values()].map(session => ({
    id: session.id,
    title: session.title?.trim() || 'Untitled',
    updatedAt: (session.last_active ?? session.started_at ?? 0) * 1000
  })).sort((a, b) => b.updatedAt - a.updatedAt)
}
