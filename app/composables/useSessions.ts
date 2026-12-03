import type { PinRowIdentity } from '~~/shared/pins'
import { SESSION_PAGE_SIZE } from '~~/shared/session-page'

export interface SessionSummary extends PinRowIdentity {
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

/** Coming back to a focused window refetches at most this often. */
const REFRESH_MIN_MS = 5000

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

interface SessionsPayload {
  sessions?: SessionSummary[]
  hasMore?: boolean
}

/** One page plus the paging cursor; the server already merged both source lists. */
async function fetchPage(offset: number) {
  const payload = await $fetch<SessionsPayload>('/api/sessions', { query: { offset }, timeout: 15_000 })
  return { sessions: payload.sessions ?? [], hasMore: payload.hasMore === true }
}

// One load at a time, whichever sidebar instance asks: the state is shared, so overlapping
// responses could otherwise append the same page twice.
let inFlight: Promise<void> | undefined
/** A refresh asked for while another load ran: the answer may predate what prompted it. */
let refreshAgain = false
/** A "load more" asked for while another load ran must run after it, not vanish. */
let loadMoreAgain = false
let lastLoad = 0
/** The list is shared: only the first mounted consumer loads it, later pages reuse it. */
let loadedOnce = false
let watchingFocus = false
let watchingMockExit = false
/** Prepared for `refreshNuxtData('sessions')`, which no longer has a `useFetch` entry to refresh. */
let watchingTitleRefresh = false

function armFocusRefresh(refresh: () => Promise<void>) {
  if (watchingFocus || typeof window === 'undefined') return
  watchingFocus = true
  const maybe = () => {
    if (document.visibilityState === 'hidden' || inFlight) return
    if (Date.now() - lastLoad < REFRESH_MIN_MS) return
    void refresh()
  }
  window.addEventListener('focus', maybe)
  document.addEventListener('visibilitychange', maybe)
}

export function useSessions() {
  // Mock mode is a promise that no request leaves the page; the sidebar can be empty there.
  const route = useRoute()
  const mock = computed(() => route.query.mock === '1')
  const sessions = useState<SessionSummary[]>('sessionList', () => [])
  const loadedPages = useState('sessionListPages', () => 0)
  const hasMore = useState('sessionListHasMore', () => false)
  const pending = useState('sessionListPending', () => false)
  const error = useState('sessionListError', () => '')

  /** One load at a time; returns the running one so a second caller joins instead of racing. */
  function run(load: () => Promise<void>) {
    if (inFlight) return inFlight
    pending.value = true
    error.value = ''
    inFlight = load()
      .catch(() => {
        error.value = 'Sessions unavailable.'
      })
      .finally(() => {
        pending.value = false
        lastLoad = Date.now()
        inFlight = undefined
        // Whatever was asked for while the load ran runs now, in the order it was asked: a
        // refresh first, then the extra page the "Load more" click wanted.
        const again = refreshAgain
        const more = loadMoreAgain
        refreshAgain = false
        loadMoreAgain = false
        if (again || more) {
          void (async () => {
            if (again) await refresh()
            if (more) await loadMore()
          })()
        }
      })
    return inFlight
  }

  /** Reload every page already loaded, so a deep list survives a refresh instead of shrinking. */
  function refresh(): Promise<void> {
    if (inFlight) {
      refreshAgain = true
      return inFlight
    }
    return run(async () => {
      const count = Math.max(1, loadedPages.value)
      const pages = await Promise.all(Array.from({ length: count }, (_, index) => fetchPage(index * SESSION_PAGE_SIZE)))
      const unique = new Map<string, SessionSummary>()
      for (const page of pages) {
        for (const session of page.sessions) {
          if (!unique.has(session.id)) unique.set(session.id, session)
        }
      }
      sessions.value = [...unique.values()]
      loadedPages.value = count
      hasMore.value = pages.at(-1)?.hasMore === true
    })
  }

  /** "Load more": one more page per source, appended once by id. */
  function loadMore(): Promise<void> {
    if (!hasMore.value) return Promise.resolve()
    if (inFlight) {
      loadMoreAgain = true
      return inFlight
    }
    const offset = loadedPages.value * SESSION_PAGE_SIZE
    return run(async () => {
      const page = await fetchPage(offset)
      // A full `total` with nothing returned cannot be paged further; stop offering it.
      if (page.sessions.length === 0) {
        hasMore.value = false
        return
      }
      const known = new Set(sessions.value.map(session => session.id))
      sessions.value = [...sessions.value, ...page.sessions.filter(session => !known.has(session.id))]
      loadedPages.value += 1
      hasMore.value = page.hasMore
    })
  }

  async function initialLoad() {
    if (mock.value) {
      pending.value = false
      return
    }
    if (loadedOnce) return
    await refresh()
    loadedOnce = true
  }

  onMounted(() => {
    armFocusRefresh(refresh)
    void initialLoad()
  })

  // Coming back from `?mock=1` must populate the list it skipped. One watcher for the
  // shared key, whichever component mounted first.
  if (!watchingMockExit) {
    watchingMockExit = true
    watch(() => mock.value, (value) => {
      if (!value) void refresh()
    })
  }

  // A `session.title` event asks for the shared key to be refetched. There is no `useFetch`
  // entry behind it any more, so Nuxt falls through to this hook; own it here, and return the
  // promise so `await refreshNuxtData('sessions')` waits for the list it asked for.
  if (import.meta.client && !watchingTitleRefresh) {
    watchingTitleRefresh = true
    useNuxtApp().hook('app:data:refresh', (keys) => {
      if (!keys?.length || keys.includes('sessions')) return refresh()
      return undefined
    })
  }

  const groups = computed<SessionGroup[]>(() => {
    const now = Date.now()
    const startOfToday = new Date(now).setHours(0, 0, 0, 0)
    const buckets = new Map<string, SessionSummary[]>(BUCKETS.map(bucket => [bucket.id, []]))

    for (const session of sessions.value) {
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

  return { sessions, groups, refresh, loadMore, hasMore, pending, error }
}
