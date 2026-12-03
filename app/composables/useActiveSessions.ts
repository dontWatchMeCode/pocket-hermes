import { JSON_RPC_METHOD_NOT_FOUND, JsonRpcGatewayError } from '~~/third_party/hermes/json-rpc-channel'
import type { LiveSessionStatus, SessionActiveListResult, SubagentListResult } from '~~/third_party/hermes/gateway-contract.generated'
import { mergeActivity, withActivity } from '~~/shared/activity'
import { finishedSessions, isSessionWorking, runningDelegateCount } from '~~/shared/session-badges'
import { gatewayConnected, gatewayReconnecting, gatewayRequest, subscribeGateway } from './useGatewayConnection'

const POLL_MS = 2500
// Without a chat page nobody owns the reconnect ladder; the poll may dial, but rarely, or it
// burns the proxy's connect budget while the gateway is down.
const DIAL_MS = 30_000

// Status of the session this tab is attached to, written straight from its event stream
// and dropped again on unmount so it never outlives the page that knew about it.
const local = ref<Record<string, LiveSessionStatus>>({})
const runtimes = new Map<string, string>()
const delegates = shallowRef<Record<string, number>>({})

const delegateFailures = new Map<string, number>()

/** Failure counts belong to one runtime: a fresh runtime starts with a clean slate. */
export function trackSessionRuntime(id: string, runtime: string) {
  runtimes.delete(id)
  runtimes.set(id, runtime)
  delegateFailures.delete(id)
  if (runtimes.size > 8) runtimes.delete(runtimes.keys().next().value!)
}

/** The gateway answered "unknown method": asking again every poll would only fail again. */
function isMethodMissing(cause: unknown) {
  return cause instanceof JsonRpcGatewayError && cause.code === JSON_RPC_METHOD_NOT_FOUND
}

export function useSessionDelegates() {
  return delegates
}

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
  const unread = shallowRef(new Set<string>())
  const activeId = computed(() => route.params.id as string | undefined)
  let eventCompletions = new Set<string>()
  let socketEpoch = 0
  let unsupported = false
  let disconnected = false
  let timer: ReturnType<typeof setInterval> | undefined
  let unsubscribe: (() => void) | undefined
  let alive = true
  let refreshing = false
  let lastDial = -Infinity

  function isViewing(id: string) {
    return activeId.value === id && document.visibilityState === 'visible'
  }

  function markFinished(ids: string[]) {
    const unseen = ids.filter(id => !isViewing(id))
    if (unseen.length) unread.value = new Set([...unread.value, ...unseen])
  }

  function clearViewed() {
    const id = activeId.value
    if (!id || !isViewing(id) || !unread.value.has(id)) return
    const next = new Set(unread.value)
    next.delete(id)
    unread.value = next
  }

  watch(activeId, clearViewed)

  async function refreshDelegates() {
    if (unsupported) return clearDelegates()
    // Hermes only exposes the roster to transports attached to the parent session, so only
    // chats that are producing a reply are worth asking about.
    const candidates = [...runtimes].filter(([id]) => id === activeId.value || isSessionWorking(statuses.value[id]))
    const epoch = socketEpoch
    const failures = delegateFailures
    const counts = await Promise.all(candidates.map(async ([id, runtime]) => {
      try {
        const result = await gatewayRequest<SubagentListResult>('subagent.list', { session_id: runtime }, 2500)
        failures.delete(id)
        return { id, runtime, count: runningDelegateCount(result.subagents ?? []) }
      } catch (cause) {
        if (isMethodMissing(cause)) unsupported = true
        // One missed read is not zero delegates; two in a row is a roster we cannot see.
        const missed = epoch === socketEpoch && runtimes.get(id) === runtime ? (failures.get(id) ?? 0) + 1 : 0
        if (missed) failures.set(id, missed)
        return { id, runtime, count: missed > 1 ? 0 : delegates.value[id] ?? 0 }
      }
    }))
    if (!alive || socketEpoch !== epoch || route.query.mock === '1' || !gatewayConnected()) return
    if (unsupported) return clearDelegates()
    const next = Object.fromEntries(counts.filter(({ id, runtime, count }) => count > 0 && runtimes.get(id) === runtime)
      .map(({ id, count }) => [id, count]))
    if (JSON.stringify(next) !== JSON.stringify(delegates.value)) delegates.value = next
  }

  /** Clearing is itself a change: skip it when there is nothing to clear. */
  function clearDelegates() {
    if (Object.keys(delegates.value).length) delegates.value = {}
  }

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
    const epoch = socketEpoch
    try {
      const result = await gatewayRequest<SessionActiveListResult>('session.active_list', {})
      // An answer from before a disconnect describes a state the reader has already left.
      if (!alive || route.query.mock === '1' || epoch !== socketEpoch) return
      const next = Object.fromEntries((result.sessions ?? [])
        .filter(session => session.session_key && session.status)
        .map(session => [session.session_key, session.status]))
      // The first poll after a reconnect re-primes the baseline: statuses may have changed
      // during the gap without the reader seeing anything.
      if (!disconnected) markFinished(finishedSessions(polled.value, next).filter(id => !eventCompletions.has(id)))
      disconnected = false
      eventCompletions = new Set([...eventCompletions].filter(id => isSessionWorking(next[id])))
      polled.value = next
      await refreshDelegates()
    } catch {
      // A dropped socket is reported by the chat page; the poll retries on its own.
    } finally { refreshing = false }
  }

  onMounted(() => {
    unsubscribe = subscribeGateway({
      onState: (state) => {
        if (state === 'disconnected') {
          // Events for the gap are unknown: nothing seen before may suppress a finish after it.
          socketEpoch++
          disconnected = true
          eventCompletions = new Set()
          clearDelegates()
        }
      },
      onEvent: (event) => {
        if (route.query.mock === '1' || event.replayed || event.type !== 'message.complete' || !event.session_id) return
        const id = [...runtimes].find(([stored, runtime]) => stored === event.session_id || runtime === event.session_id)?.[0]
        if (id) {
          eventCompletions.add(id)
          markFinished([id])
        }
      }
    })
    void refresh()
    timer = setInterval(() => void refresh(), POLL_MS)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', clearViewed)
  })
  onBeforeUnmount(() => {
    alive = false
    unsubscribe?.()
    clearInterval(timer)
    window.removeEventListener('focus', refresh)
    document.removeEventListener('visibilitychange', clearViewed)
  })

  return { statuses, unread, refresh }
}
