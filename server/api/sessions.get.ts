// Sidebar list. The gateway returns `last_active`; `last_activity_at` never exists.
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
