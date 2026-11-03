import type { GatewayEvent } from '~~/third_party/hermes/gateway-events'
import type { ServerRequest, ServerRequestHandler } from '~~/third_party/hermes/json-rpc-channel'
import { JsonRpcGatewayClient } from '~~/third_party/hermes/json-rpc-gateway'
import { reconnectBackoffDelayMs } from '~~/third_party/hermes/reconnect-backoff'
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
let reconnectTimer: ReturnType<typeof setTimeout> | undefined

function fanout(state: 'connected' | 'disconnected') {
  for (const subscriber of subscribers) subscriber.onState?.(state)
}

function scheduleReconnect() {
  if (reconnectTimer || !subscribers.size) return
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined
    void ensureGateway().catch(() => undefined)
  }, reconnectBackoffDelayMs(attempts++))
}

function ensureClient(): JsonRpcGatewayClient {
  if (client) return client
  client = new JsonRpcGatewayClient()
  client.onState((state) => {
    if (state !== 'closed' && state !== 'error') return
    live = false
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
  if (client && live) return client
  if (opening) return opening
  const current = ensureClient()
  opening = openGateway(current)
    .then(() => {
      live = true
      attempts = 0
      fanout('connected')
      return current
    })
    .finally(() => { opening = undefined })
  return opening
}

export async function gatewayRequest<T>(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
  const current = await ensureGateway()
  return current.request<T>(method, params, timeoutMs)
}

/** Drop the current socket so `ensureGateway()` dials a fresh one. */
export function invalidateGateway(message = 'Reconnect requested') {
  live = false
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
