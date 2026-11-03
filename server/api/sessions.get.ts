/**
 * Session list for the sidebar. Thin proxy over the gateway's /api/sessions.
 *
 * `last_active` is the field the gateway actually returns; `last_activity_at`
 * never exists, and falling back to it silently ordered the sidebar by the time
 * a session was *created* instead of last used.
 */
export default defineEventHandler(async () => {
  const res = await hermesGet<{ data?: HermesSession[] }>('/api/sessions?limit=100')

  return (res.data ?? [])
    .filter(s => s && s.id)
    .map(s => ({
      id: s.id,
      title: s.title?.trim() || 'Untitled',
      updatedAt: (s.last_active ?? s.started_at ?? 0) * 1000
    }))
})
