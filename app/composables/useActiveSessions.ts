import type { LiveSessionStatus, SessionActiveListResult } from '~~/third_party/hermes/gateway-contract.generated'
import { mergeActivity, withActivity } from '~~/shared/activity'
import { gatewayConnected, gatewayReconnecting, gatewayRequest } from './useGatewayConnection'

const POLL_MS = 2500
// Without a chat page nobody owns the reconnect ladder; the poll may dial, but rarely, or it
// burns the proxy's connect budget while the gateway is down.
const DIAL_MS = 30_000

// Status of the session this tab is attached to, written straight from its event stream
// and dropped again on unmount so it never outlives the page that knew about it.
const local = ref<Record<string, LiveSessionStatus>>({})

export function setSessionActivity(id: string, status: LiveSessionStatus | null) {
  local.value = withActivity(local.value, id, status)
}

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
  let lastDial = -Infinity

  async function refresh() {
    // The socket owner handles dialing and backoff: stay out of the way while a reconnect
    // is scheduled, and dial on its own at most every DIAL_MS.
    // The mock transcript promises that nothing leaves the page.
    if (refreshing || route.query.mock === '1') return
    if (!gatewayConnected()) {
      if (gatewayReconnecting() || Date.now() - lastDial < DIAL_MS) return
      lastDial = Date.now()
    }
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
