export interface SessionSummary {
  id: string
  title: string
  updatedAt: number
}

export interface SessionGroup {
  id: string
  label: string
  items: SessionSummary[]
}

const DAY = 86_400_000

const BUCKETS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'week', label: 'Previous 7 days' },
  { id: 'month', label: 'Previous 30 days' },
  { id: 'older', label: 'Older' }
] as const

function bucketFor(updatedAt: number, startOfToday: number, now: number): string {
  const age = now - updatedAt
  if (updatedAt >= startOfToday) return 'today'
  if (updatedAt >= startOfToday - DAY) return 'yesterday'
  if (age < 7 * DAY) return 'week'
  if (age < 30 * DAY) return 'month'
  return 'older'
}

/** Sidebar session list from the gateway, grouped by recency like a messenger. */
export function useSessions() {
  const { data, refresh, pending, error } = useFetch<SessionSummary[]>('/api/sessions', {
    key: 'sessions',
    default: () => []
  })

  const groups = computed<SessionGroup[]>(() => {
    const now = Date.now()
    const startOfToday = new Date(now).setHours(0, 0, 0, 0)
    const buckets = new Map<string, SessionSummary[]>(BUCKETS.map(bucket => [bucket.id, []]))

    for (const session of data.value ?? []) {
      buckets.get(bucketFor(session.updatedAt ?? 0, startOfToday, now))!.push(session)
    }

    return BUCKETS
      .map(bucket => ({
        id: bucket.id,
        label: bucket.label,
        items: (buckets.get(bucket.id) ?? []).sort((a, b) => b.updatedAt - a.updatedAt)
      }))
      .filter(group => group.items.length > 0)
  })

  return { sessions: data, groups, refresh, pending, error }
}
