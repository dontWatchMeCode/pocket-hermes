import type { LiveSessionStatus, SessionActiveListResult } from '~~/third_party/hermes/gateway-contract.generated'
import { mergeActivity as merge, withActivity } from '~~/shared/activity'
import { gatewayConnected, gatewayReconnecting, gatewayRequest } from './useGatewayConnection'

const POLL_MS = 2500

// Status of the session this tab is attached to, written straight from its event stream
// and dropped again on unmount so it never outlives the page that knew about it.
const local = ref<Record<string, LiveSessionStatus>>({})

export function setSessionActivity(id: string, status: LiveSessionStatus | null) {
  local.value = withActivity(local.value, id, status)
}

export const mergeActivity = merge

/**
 * Which live sessions are busy. The sidebar only knows sessions by their stored id, so the
 * map is keyed by `session_key`. Polled rather than pushed: the gateway streams events for
 * the session this client is attached to, not for every chat on the box.
 */
export function useActiveSessions() {
  const route = useRoute()
  const polled = ref<Record<string, LiveSessionStatus>>({})
  const statuses = computed(() => mergeActivity(polled.value, local.value))
  let timer: ReturnType<typeof setInterval> | undefined
  let refreshing = false

  async function refresh() {
    // The socket owner handles dialing and backoff: poll the first time, then stay out of
    // the way while a reconnect is already scheduled.
    // The mock transcript promises that nothing leaves the page.
    if (refreshing || route.query.mock === '1') return
    if (!gatewayConnected() && gatewayReconnecting()) return
    refreshing = true
    try {
      const result = await gatewayRequest<SessionActiveListResult>('session.active_list', {})
      const next: Record<string, LiveSessionStatus> = {}
      for (const session of result.sessions ?? []) {
        if (session.session_key && session.status) next[session.session_key] = session.status
      }
      polled.value = next
    } catch {
      // A dropped socket is reported by the chat page; the poll retries on its own.
    } finally { refreshing = false }
  }

  onMounted(() => {
    void refresh()
    timer = setInterval(() => void refresh(), POLL_MS)
    window.addEventListener('focus', refresh)
  })
  onBeforeUnmount(() => {
    clearInterval(timer)
    window.removeEventListener('focus', refresh)
  })

  return { statuses, refresh }
}
