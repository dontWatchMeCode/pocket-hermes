export interface SessionSummary {
  id: string
  title: string
  source: string
  messageCount: number
  updatedAt: number
}

export interface SessionGroup {
  id: string
  label: string
  items: SessionSummary[]
}

/** Sidebar session list from the gateway, grouped by recency like a messenger. */
export function useSessions() {
  const { data, refresh, pending } = useFetch<SessionSummary[]>('/api/sessions', {
    key: 'sessions',
    default: () => []
  })

  const groups = computed<SessionGroup[]>(() => {
    const buckets = new Map<string, SessionGroup>()
    const order = ['today', 'yesterday', 'week', 'month', 'older']
    const labels: Record<string, string> = {
      today: 'Today',
      yesterday: 'Yesterday',
      week: 'Previous 7 days',
      month: 'Previous 30 days',
      older: 'Older'
    }
    for (const id of order) buckets.set(id, { id, label: labels[id]!, items: [] })

    const now = Date.now()
    const day = 86_400_000

    for (const session of data.value ?? []) {
      const age = now - (session.updatedAt || 0)
      const startOfToday = new Date()
      startOfToday.setHours(0, 0, 0, 0)
      const id = session.updatedAt >= startOfToday.getTime()
        ? 'today'
        : age < 2 * day
          ? 'yesterday'
          : age < 7 * day
            ? 'week'
            : age < 30 * day
              ? 'month'
              : 'older'
      buckets.get(id)!.items.push(session)
    }

    for (const bucket of buckets.values()) {
      bucket.items.sort((a, b) => b.updatedAt - a.updatedAt)
    }

    return order.map(id => buckets.get(id)!).filter(group => group.items.length > 0)
  })

  return { sessions: data, groups, refresh, pending }
}
