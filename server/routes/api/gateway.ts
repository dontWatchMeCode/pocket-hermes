import { gatewayAuthenticator } from '../../utils/gateway-auth'
import { gatewayOriginAllowed, gatewayRequest } from '../../utils/gateway-policy'
import { requestAllowed } from '../../utils/request-limit'

let authenticate: ReturnType<typeof gatewayAuthenticator> | undefined
const connections = new Map<string, {
  upstream?: WebSocket
  ready: Promise<void>
  closed: boolean
  queued: number
  requests: Set<string>
}>()
const MAX_BYTES = 2_000_000

export default defineWebSocketHandler({
  upgrade(request) {
    if (!gatewayOriginAllowed(request.headers, String(useRuntimeConfig().allowedHosts ?? ''))) {
      return new Response('Forbidden', { status: 403 })
    }
  },
  open(peer) {
    if (!requestAllowed(`gateway-connect:${peer.remoteAddress ?? 'local'}`, 30)) {
      peer.close(1008, 'Too many gateway connections')
      return
    }
    const connection = {
      upstream: undefined as WebSocket | undefined,
      ready: Promise.resolve(),
      closed: false,
      queued: 0,
      requests: new Set<string>()
    }
    connections.set(peer.id, connection)
    connection.ready = (async () => {
      authenticate ??= gatewayAuthenticator({
        baseUrl: String(useRuntimeConfig().hermesDashboardUrl),
        username: process.env.HERMES_DASHBOARD_BASIC_AUTH_USERNAME ?? '',
        password: process.env.HERMES_DASHBOARD_BASIC_AUTH_PASSWORD ?? ''
      })
      const url = await authenticate()
      if (connection.closed) return
      const upstream = new WebSocket(url)
      connection.upstream = upstream
      upstream.addEventListener('message', (event) => {
        if (connection.closed || typeof event.data !== 'string') return
        // Remember server-request ownership; arbitrary client responses cannot become RPCs.
        try {
          const frame = JSON.parse(event.data)
          if (typeof frame.id === 'string' && frame.method && frame.method !== 'event') connection.requests.add(frame.id)
          for (const entry of frame.result?.open_requests ?? []) {
            if (typeof entry.id === 'string') connection.requests.add(entry.id)
          }
        } catch { return }
        peer.send(event.data)
      })
      upstream.addEventListener('close', () => {
        if (!connection.closed) peer.close(1013, 'Gateway disconnected; reconnect to resume')
      })
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          upstream.close()
          reject(new Error('Gateway connection timed out'))
        }, 15_000)
        upstream.addEventListener('open', () => {
          clearTimeout(timeout)
          resolve()
        }, { once: true })
        upstream.addEventListener('error', () => {
          clearTimeout(timeout)
          reject(new Error('Gateway connection failed'))
        }, { once: true })
      })
    })().catch(() => {
      // Never log upstream errors: WebSocket errors can embed the one-use ticket URL.
      peer.close(1013, 'Gateway unavailable; check dashboard URL and server credentials')
    })
  },
  async message(peer, message) {
    const connection = connections.get(peer.id)
    if (!connection || connection.closed) return
    if (message.uint8Array().byteLength > MAX_BYTES || ++connection.queued > 32) {
      peer.close(1009, 'Too much gateway data')
      return
    }
    let value: Record<string, unknown>
    try {
      value = JSON.parse(message.text())
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid frame')
      if (!value.method) {
        if (value.jsonrpc !== '2.0' || typeof value.id !== 'string' || !connection.requests.delete(value.id)
          || Object.keys(value).some(key => !['jsonrpc', 'id', 'result', 'error'].includes(key))
          || (!('result' in value) && !('error' in value))) throw new Error('Unknown server request')
      } else {
        value = gatewayRequest(value)
        if (value.method === 'prompt.submit' || value.method === 'session.create') {
          if (!requestAllowed(`gateway-submit:${peer.remoteAddress ?? 'local'}`, 20)) throw new Error('Too many submissions')
        }
      }
    } catch {
      peer.close(1008, 'Invalid or unsupported gateway request')
      return
    }
    try {
      await connection.ready
      if (!connection.closed && connection.upstream?.readyState === WebSocket.OPEN) {
        if (connection.upstream.bufferedAmount > MAX_BYTES) peer.close(1009, 'Gateway is too slow')
        else connection.upstream.send(JSON.stringify(value))
      }
    } finally { connection.queued-- }
  },
  close(peer) {
    const connection = connections.get(peer.id)
    if (connection) {
      connection.closed = true
      connection.upstream?.close()
      connections.delete(peer.id)
    }
    // Detach only. An explicit session.interrupt is the only Stop operation.
  },
  error(peer) {
    peer.close(1011, 'Gateway connection failed')
  }
})
