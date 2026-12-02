import type { GatewayEvent } from '~~/third_party/hermes/gateway-events'
import type { ServerRequest, ServerRequestHandler } from '~~/third_party/hermes/json-rpc-channel'
import { JsonRpcGatewayClient } from '~~/third_party/hermes/json-rpc-gateway'
import { RECONNECT_STABLE_OPEN_MS, reconnectBackoffDelayMs } from '~~/third_party/hermes/reconnect-backoff'
import { nextAttemptCount } from '~~/shared/reconnect'
import { openGateway } from '~/utils/gateway'

export interface GatewaySubscriber {
  onEvent?: (event: GatewayEvent) => void
  onRequest?: ServerRequestHandler
  onState?: (state: 'connected' | 'disconnected') => void
}

// One socket for the whole app: switching chats must not pay the handshake
// (ticket mint, upstream connect, gateway.ready) again.
const subscribers = new Set<GatewaySubscriber>()
let client: JsonRpcGatewayClient | undefined
let opening: Promise<JsonRpcGatewayClient> | undefined
let live = false
let attempts = 0
let openedAt: number | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | undefined
let suspended = false
// A failed dial reports `error` and then `closed`; the ladder must climb once per dial.
let failureCounted = false
// One dial owns `opening`; a suspended attempt must not clobber the next one.
let openGeneration = 0
let lastClose: { code?: number, reason?: string } | null = null

function fanout(state: 'connected' | 'disconnected') {
  for (const subscriber of subscribers) subscriber.onState?.(state)
}

function scheduleReconnect() {
  if (suspended || reconnectTimer || !subscribers.size) return
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined
    void ensureGateway().catch(() => undefined)
  // `attempts` counts failures (see onState); the ladder is 0-based.
  }, reconnectBackoffDelayMs(Math.max(0, attempts - 1)))
}

/**
 * All ladder accounting happens here: a socket that had been up long enough resets it, a socket
 * that died right after the handshake still climbs, so an accept-then-close proxy cannot turn
 * into a redial storm. One dial = one step, however many ways it reports failing.
 */
function countFailure() {
  if (!failureCounted) {
    attempts = nextAttemptCount(attempts, openedAt, Date.now(), RECONNECT_STABLE_OPEN_MS)
    failureCounted = true
  }
  openedAt = null
}

function ensureClient(): JsonRpcGatewayClient {
  if (client) return client
  client = new JsonRpcGatewayClient({
    // The vendored client reports a state string only; keep the close frame so the bar can
    // say "403/1013 …" instead of a generic "disconnected".
    socketFactory: (url) => {
      const generation = openGeneration
      const socket = new WebSocket(url)
      socket.addEventListener('close', (event) => {
        if (generation === openGeneration) lastClose = { code: event.code, reason: event.reason }
      })
      return socket
    }
  })
  client.onState((state) => {
    if (state !== 'closed' && state !== 'error') return
    // A deliberate suspend is not a failure: no error, no backoff, no reconnect.
    if (suspended) return
    live = false
    countFailure()
    fanout('disconnected')
    scheduleReconnect()
  })
  client.onAny((event) => {
    for (const subscriber of subscribers) subscriber.onEvent?.(event)
  })
  client.onRequest((request: ServerRequest) => {
    for (const subscriber of subscribers) {
      if (subscriber.onRequest?.(request)) return true
    }
    return false
  })
  return client
}

export async function ensureGateway(): Promise<JsonRpcGatewayClient> {
  if (suspended) throw new Error('Gateway suspended')
  if (client && live) return client
  if (opening) return opening
  const current = ensureClient()
  const generation = ++openGeneration
  // A new dial starts a new failure streak; `closed` after `error` is still the same dial.
  failureCounted = false
  lastClose = null
  const attempt = openGateway(current, gatewayCloseReason)
    .then(() => {
      if (generation !== openGeneration || suspended) throw new Error('Gateway attempt superseded')
      live = true
      lastClose = null
      openedAt = Date.now()
      fanout('connected')
      return current
    })
    .catch((error: unknown) => {
      // A failed dial that reported no close of its own must still climb and redial; one that
      // did already has its retry scheduled.
      if (generation === openGeneration && !suspended) {
        countFailure()
        scheduleReconnect()
      }
      throw error
    })
    .finally(() => {
      if (generation === openGeneration) opening = undefined
    })
  opening = attempt
  return attempt
}

export async function gatewayRequest<T>(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
  const current = await ensureGateway()
  return current.request<T>(method, params, timeoutMs)
}

/** Drop the current socket so `ensureGateway()` dials a fresh one. */
export function invalidateGateway(message = 'Reconnect requested') {
  live = false
  // `openedAt` stays for the close this causes: a healthy socket's uptime resets the ladder.
  // Retire an in-flight handshake too, or the next `ensureGateway()` awaits the doomed dial.
  openGeneration++
  opening = undefined
  client?.invalidate(message)
}

export function subscribeGateway(subscriber: GatewaySubscriber): () => void {
  subscribers.add(subscriber)
  if (live) subscriber.onState?.('connected')
  return () => {
    subscribers.delete(subscriber)
  }
}

export function gatewayConnected(): boolean {
  return live
}

export function gatewayReconnecting(): boolean {
  return reconnectTimer !== undefined || opening !== undefined
}

/** Mock mode is a promise that no traffic leaves the page: stop the socket entirely. */
export function suspendGateway(): void {
  suspended = true
  // Retire the in-flight handshake too: resuming must dial again, not await a socket that
  // was invalidated while the greeting was still pending.
  openGeneration++
  opening = undefined
  clearTimeout(reconnectTimer)
  reconnectTimer = undefined
  live = false
  openedAt = null
  client?.close()
}

export function resumeGateway(): void {
  if (!suspended) return
  suspended = false
  void ensureGateway().catch(() => undefined)
}

/** Close detail for the reconnect bar; empty when the socket has not closed. */
export function gatewayCloseReason(): string {
  if (!lastClose) return ''
  const { code, reason } = lastClose
  return reason ? `Gateway closed (${code}): ${reason}` : `Gateway closed (code ${code ?? 'unknown'})`
}
