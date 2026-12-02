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

/** Title for a chat the session list does not name yet. */
export const NEW_CHAT_TITLE = 'New conversation'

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

let watchingMockExit = false

export function useSessions() {
  // Mock mode is a promise that no request leaves the page; the sidebar can be empty there.
  const route = useRoute()
  const mock = computed(() => route.query.mock === '1')
  const { data, refresh, pending, error } = useFetch<SessionSummary[]>('/api/sessions', {
    key: 'sessions',
    default: () => [],
    immediate: !mock.value
  })
  // Coming back from `?mock=1` must populate the list it skipped. One watcher for the
  // shared key, whichever component mounted first.
  if (!watchingMockExit) {
    watchingMockExit = true
    watch(() => mock.value, (value) => {
      if (!value) void refresh()
    })
  }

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
