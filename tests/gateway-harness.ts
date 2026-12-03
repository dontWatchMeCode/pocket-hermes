// Runs the real chat and connection composables against a scripted socket, without Nuxt.
import { createRequire, registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import type { HistoryPage } from '../shared/chat.ts'

const root = new URL('../', import.meta.url)
const nuxtRequire = createRequire(import.meta.resolve('nuxt/package.json'))
export const vue = await import(pathToFileURL(nuxtRequire.resolve('vue')).href) as typeof import('vue')

interface Frame { id?: string | number, method?: string, params?: Record<string, unknown>, result?: unknown, error?: { code: number, message: string } }

/** Answers one client call: a result, or undefined to leave it for the test. */
type Server = (socket: FakeSocket, frame: Frame) => unknown

export const sockets: FakeSocket[] = []
export const harness: { server: Server, history: (offset?: number | null) => Promise<HistoryPage>, version: number, refreshes: number } = {
  server: () => ({}),
  history: async () => ({ id: 'saved', messages: [], nextOffset: null, latestId: null, oldestId: null }),
  version: 0,
  refreshes: 0
}

export class FakeSocket extends EventTarget {
  static OPEN = 1
  readyState = 0
  sent: Frame[] = []
  constructor() {
    super()
    sockets.push(this)
  }

  open() {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }

  receive(frame: Record<string, unknown>) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', ...frame }) }))
  }

  event(params: Record<string, unknown>) {
    this.receive({ method: 'event', params })
  }

  send(text: string) {
    const frame = JSON.parse(text) as Frame
    this.sent.push(frame)
    if (!frame.method) return
    const result = harness.server(this, frame)
    if (result !== undefined) queueMicrotask(() => this.receive({ id: frame.id, result }))
  }

  close(code = 1000, reason = '') {
    if (this.readyState === 3) return
    this.readyState = 3
    this.dispatchEvent(Object.assign(new Event('close'), { code, reason }))
  }
}

/** A socket that opens and greets on its own: the ordinary healthy gateway. */
export function greetingSocket() {
  const socket = new FakeSocket()
  queueMicrotask(() => {
    socket.open()
    socket.event({ type: 'gateway.ready', payload: {} })
  })
  return socket
}

export const storage = new Map<string, string>()
export function install(socket: () => FakeSocket = greetingSocket) {
  Object.assign(globalThis, {
    ...vue,
    onMounted: (run: () => void) => { mounted.push(run) },
    onBeforeUnmount: (run: () => void) => { unmounted.push(run) },
    refreshNuxtData: async () => { harness.refreshes++ },
    window: { location: { href: 'http://localhost:3000/' } },
    sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
    // Called with `new`: a constructor that returns an object yields that object.
    WebSocket: Object.assign(function () {
      return socket()
    }, { OPEN: 1 })
  })
}
const mounted: Array<() => void> = []
const unmounted: Array<() => void> = []

const stubs: Record<string, string> = {
  './useActiveSessions': 'export function setSessionActivity() {} export function trackSessionRuntime() {}',
  './useHistoryCache': 'export const cachedHistory = () => undefined; export const fetchHistory = () => globalThis.harnessHistory(); export const fetchHistoryPage = (_id, offset) => globalThis.harnessHistory(offset)'
}
Object.defineProperty(globalThis, 'harnessHistory', { value: (offset?: number | null) => harness.history(offset) })
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!context.parentURL?.startsWith(root.href) || context.parentURL.includes('/node_modules/')) return nextResolve(specifier, context)
    if (stubs[specifier]) return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true }
    if (specifier === 'vue') return { url: pathToFileURL(nuxtRequire.resolve('vue')).href, shortCircuit: true }
    if (specifier.startsWith('~~/')) return { url: new URL(`${specifier.slice(3)}.ts`, root).href, shortCircuit: true }
    if (specifier === '~/utils/gateway') return { url: new URL('app/utils/gateway.ts', root).href, shortCircuit: true }
    if (specifier === './useGatewayConnection') return { url: new URL(`app/composables/useGatewayConnection.ts?v=${harness.version}`, root).href, shortCircuit: true }
    if (specifier.startsWith('.') && !/\.(ts|js|mjs)$/.test(specifier)) return { url: new URL(`${specifier}.ts`, context.parentURL).href, shortCircuit: true }
    if (specifier.startsWith('.') && specifier.endsWith('.js')) return { url: new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL).href, shortCircuit: true }
    return nextResolve(specifier, context)
  }
})

/** Fresh connection state per call: module state must not leak between tests. */
export async function loadConnection() {
  harness.version++
  return await import(new URL(`app/composables/useGatewayConnection.ts?v=${harness.version}`, root).href) as typeof import('../app/composables/useGatewayConnection.ts')
}

export async function mountChat(id = 'saved') {
  const connection = await loadConnection()
  const { useGatewayChat } = await import(new URL(`app/composables/useGatewayChat.ts?v=${harness.version}`, root).href) as typeof import('../app/composables/useGatewayChat.ts')
  const scope = vue.effectScope()
  mounted.length = 0
  unmounted.length = 0
  const chat = scope.run(() => useGatewayChat(id))!
  const teardown = [...unmounted]
  for (const run of mounted) run()
  return {
    chat,
    connection,
    dispose() {
      for (const run of teardown.splice(0)) run()
      scope.stop()
      connection.suspendGateway()
    }
  }
}

export async function drain(rounds = 50) {
  for (let index = 0; index < rounds; index++) await Promise.resolve()
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

/** Client calls to `method` on every socket so far. */
export function calls(method: string) {
  return sockets.flatMap(socket => socket.sent.filter(frame => frame.method === method))
}
