/** Session list for the sidebar. Thin proxy over the gateway's /api/sessions. */
export default defineEventHandler(async () => {
  const res = await hermesGet<{ data?: HermesSession[] }>('/api/sessions?limit=100&order=recent')

  return (res.data ?? [])
    .filter(s => s && s.id)
    .map(s => ({
      id: s.id,
      title: s.title?.trim() || 'Untitled',
      source: s.source,
      messageCount: s.message_count ?? 0,
      updatedAt: (s.last_activity_at ?? s.started_at ?? 0) * 1000
    }))
})
