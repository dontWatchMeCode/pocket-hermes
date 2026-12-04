import { dashboard } from '../../utils/dashboard'
import { isStagedUpload } from '../../utils/uploads'
import { gatewayRequest, MUTATION_METHODS } from '../../utils/gateway-policy'
import { originAllowed } from '../../utils/host'
import { requestAllowed } from '../../utils/request-limit'
import { isReadOnly } from '../../utils/readonly'

// Methods that change state on the box. Read-only mode answers them without forwarding.
const MUTATIONS = new Set<string>(MUTATION_METHODS)

let authenticate: (() => Promise<string>) | undefined

const connections = new Map<string, {
  upstream?: WebSocket
  ready: Promise<void>
  closed: boolean
  queued: number
  requests: Set<string>
}>()
// Official relays frames unbounded; keep a ceiling high enough that no real tool result is
// lost — a dropped frame is gone for good, because the replay cursor moves past its seq.
const MAX_RELAY_BYTES = 16_000_000
// The browser only ever sends prompts over this socket (attachment bytes go through
// /api/upload), so the client direction keeps the tight bound.
const MAX_CLIENT_BYTES = 2_000_000
// Staging gets its own rate bucket; the four-file rule is the composer's, and the proxy
// bounds abuse with the bucket instead of tracking per-session counts.
const ATTACH_METHODS = new Set(['file.attach', 'image.attach'])
const COMMAND_METHODS = new Set(['command.dispatch', 'slash.exec'])
const COMPLETE_METHODS = new Set(['complete.slash', 'complete.path'])

function refuse(peer: { send: (data: string) => void }, id: string | number, message: string) {
  peer.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32001, message } }))
}

export default defineWebSocketHandler({
  upgrade(request) {
    if (!originAllowed(request.headers, String(useRuntimeConfig().allowedHosts ?? ''))) {
      return new Response('Forbidden', { status: 403 })
    }
  },
  open(peer) {
    // Several devices share one NAT and every foregrounding phone dials once; 30/min locked
    // them out during an outage. The budget still stops a true redial storm.
    if (!requestAllowed(`gateway-connect:${peer.remoteAddress ?? 'local'}`, 120)) {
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
      authenticate ??= dashboard().ticketUrl
      const url = await authenticate()
      if (connection.closed) return
      const upstream = new WebSocket(url)
      connection.upstream = upstream
      upstream.addEventListener('message', (event) => {
        if (connection.closed || typeof event.data !== 'string') return
        // A tool result can legitimately be large, and a dropped frame is lost for good (the
        // replay cursor moves past its seq), so the ceiling sits far above any real result.
        if (Buffer.byteLength(event.data) > MAX_RELAY_BYTES) {
          // A dropped *response* must still settle the client call that waits for it,
          // otherwise the UI silently times out.
          let id: unknown
          try {
            const dropped = JSON.parse(event.data)
            if (!dropped.method) id = dropped.id
          } catch { /* not parseable; nothing to settle */ }
          if (typeof id === 'string' || typeof id === 'number') {
            peer.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Gateway response exceeded the relay limit' } }))
          } else {
            peer.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'error', session_id: null, payload: { message: 'A gateway frame was too large to relay.' } } }))
          }
          return
        }
        // Remember server-request ownership; arbitrary client responses cannot become RPCs.
        const remember = (requestId: string) => {
          connection.requests.add(requestId)
          while (connection.requests.size > 512) connection.requests.delete(connection.requests.values().next().value!)
        }
        try {
          const frame = JSON.parse(event.data)
          if (typeof frame.id === 'string' && frame.method && frame.method !== 'event') remember(frame.id)
          for (const entry of frame.result?.open_requests ?? []) {
            if (typeof entry.id === 'string') remember(entry.id)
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
    connection.queued++
    try {
      if (message.uint8Array().byteLength > MAX_CLIENT_BYTES || connection.queued > 32) {
        peer.close(1009, 'Too much gateway data')
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(message.text())
      } catch {
        peer.close(1008, 'Malformed gateway frame')
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        peer.close(1008, 'Malformed gateway frame')
        return
      }
      let value = parsed as Record<string, unknown>
      try {
        if (typeof value.method === 'string' && MUTATIONS.has(value.method) && isReadOnly()) {
          const id = value.id
          if (typeof id === 'string' || typeof id === 'number') refuse(peer, id, 'Read-only mode: the gateway is not writable')
          return
        }
        if (!value.method) {
          if (isReadOnly()) {
            // Answers (approvals included) are mutations: a viewer may watch, never decide.
            const id = value.id
            if (typeof id === 'string' || typeof id === 'number') refuse(peer, id, 'Read-only mode: answers are disabled')
            return
          }
          if (value.jsonrpc !== '2.0' || typeof value.id !== 'string' || !connection.requests.delete(value.id)
            || Object.keys(value).some(key => !['jsonrpc', 'id', 'result', 'error'].includes(key))
            || (!('result' in value) && !('error' in value))) throw new Error('Unknown server request')
        } else {
          value = gatewayRequest(value)
          const method = String(value.method)
          const params = value.params as Record<string, unknown>
          if (method === 'prompt.submit' || method === 'session.create') {
            if (!requestAllowed(`gateway-submit:${peer.remoteAddress ?? 'local'}`, 20)) throw new Error('Too many submissions')
          }
          if (ATTACH_METHODS.has(method)) {
            // Cheapest checks first: a slow dashboard must not be dialled on every frame.
            if (!requestAllowed(`gateway-attach:${peer.remoteAddress ?? 'local'}`, 60)) throw new Error('Too many attachments')
            if (!(await isStagedUpload(String(params.path ?? '')))) throw new Error('Not a staged upload')
          }
          if (COMMAND_METHODS.has(method)
            && !requestAllowed(`gateway-command:${peer.remoteAddress ?? 'local'}`, 30)) {
            throw new Error('Too many commands')
          }
          if (COMPLETE_METHODS.has(method)
            && !requestAllowed(`gateway-complete:${peer.remoteAddress ?? 'local'}`, 600)) {
            throw new Error('Too many completions')
          }
        }
      } catch {
        // A refusal is an answer, not a reason to drop the live event stream.
        const id = value.id
        if (typeof id === 'string' || typeof id === 'number') refuse(peer, id, 'Request refused by the proxy')
        return
      }
      await connection.ready
      if (!connection.closed && connection.upstream?.readyState === WebSocket.OPEN) {
        if (connection.upstream.bufferedAmount > MAX_CLIENT_BYTES) peer.close(1009, 'Gateway is too slow')
        else connection.upstream.send(JSON.stringify(value))
      } else if (value.method && (typeof value.id === 'string' || typeof value.id === 'number')) {
        // Fail the call now instead of letting the client wait out its own timeout.
        refuse(peer, value.id, 'Gateway connection is not open')
      }
    } finally {
      connection.queued--
    }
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
