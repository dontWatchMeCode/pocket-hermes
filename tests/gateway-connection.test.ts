import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { calls, drain, FakeSocket, greetingSocket, harness, install, loadConnection, mountChat, sockets } from './gateway-harness.ts'

/** Each dial takes the next scripted socket; once they run out, every dial greets. */
let script: Array<() => FakeSocket> = []
install(() => (script.shift() ?? greetingSocket)())

// The wake listeners are installed when the connection module loads, so the fake window and
// document must be in place before `loadConnection()`.
const wakeWindow = Object.assign(new EventTarget(), { location: { href: 'http://localhost:3000/' } })
const wakeDocument = Object.assign(new EventTarget(), { visibilityState: 'visible' })
Object.assign(globalThis, { window: wakeWindow, document: wakeDocument })

/** What the phone fires when the app comes back, or when the radio dies. */
function wake(signal: 'focus' | 'visible' | 'online' | 'offline') {
  if (signal === 'visible') {
    wakeDocument.visibilityState = 'visible'
    wakeDocument.dispatchEvent(new Event('visibilitychange'))
    return
  }
  wakeWindow.dispatchEvent(new Event(signal))
}

beforeEach(() => {
  sockets.length = 0
  script = []
})

function closing(open: boolean) {
  return () => {
    const socket = new FakeSocket()
    queueMicrotask(() => {
      if (open) socket.open()
      socket.close(1013, 'proxy unavailable')
    })
    return socket
  }
}

for (const open of [false, true]) {
  test(`a socket that closes ${open ? 'after opening but before the greeting' : 'before opening'} fails the dial and redials`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    script = [closing(open)]
    const connection = await loadConnection()
    const unsubscribe = connection.subscribeGateway({})
    t.after(() => {
      unsubscribe()
      connection.suspendGateway()
    })
    await assert.rejects(Promise.race([connection.ensureGateway(), drain().then(() => 'pending')]), /1013\): proxy unavailable/)
    // The next step of the ladder dials again, long before the 30 s greeting deadline.
    t.mock.timers.tick(1_000)
    await drain()
    assert.equal(sockets.length, 2)
    assert.equal(connection.gatewayConnected(), true)
  })
}

test('a reconnect requested after a healthy uptime starts the ladder over', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  // Full jitter at its ceiling: the delay tells the ladder step.
  t.mock.method(Math, 'random', () => 0.999)
  const connection = await loadConnection()
  const unsubscribe = connection.subscribeGateway({})
  t.after(() => {
    unsubscribe()
    connection.suspendGateway()
  })
  await connection.ensureGateway()
  for (let cycle = 0; cycle < 3; cycle++) {
    t.mock.timers.tick(6_000)
    const before = sockets.length
    connection.invalidateGateway('Reconnect requested')
    // Step 0 waits at most 300 ms; a ratcheted ladder would wait 600 ms, then 1200 ms.
    t.mock.timers.tick(300)
    await drain()
    assert.equal(sockets.length, before + 1, `cycle ${cycle}`)
    assert.equal(connection.gatewayConnected(), true)
  }
})

test('a later greeting timeout does not report an earlier dial close reason', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  script = [closing(true), () => {
    const socket = new FakeSocket()
    queueMicrotask(() => socket.open())
    return socket
  }]
  const connection = await loadConnection()
  t.after(() => connection.suspendGateway())
  await assert.rejects(connection.ensureGateway(), /1013/)
  const second = assert.rejects(connection.ensureGateway(), /Gateway did not become ready/)
  await drain()
  t.mock.timers.tick(30_000)
  await second
})

test('a wake while disconnected dials at once instead of waiting out the backoff', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const connection = await loadConnection()
  const unsubscribe = connection.subscribeGateway({})
  t.after(() => {
    unsubscribe()
    connection.suspendGateway()
  })
  await connection.ensureGateway()
  const before = sockets.length
  connection.invalidateGateway('Reconnect requested')
  await drain()
  // The ladder queued a timer; no time has passed, so nothing has redialed.
  assert.equal(sockets.length, before)
  assert.equal(connection.gatewayReconnecting(), true)
  wake('visible')
  await drain()
  assert.equal(sockets.length, before + 1)
  assert.equal(connection.gatewayConnected(), true)
  // The backoff the wake cleared must not fire a second dial later.
  t.mock.timers.tick(15_000)
  await drain()
  assert.equal(sockets.length, before + 1)
})

test('a wake while connected drops a socket whose ping never answers and redials', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  harness.server = (_socket, frame) => (frame.method === 'gateway.ping' ? undefined : {})
  t.after(() => {
    harness.server = () => ({})
  })
  const connection = await loadConnection()
  const unsubscribe = connection.subscribeGateway({})
  t.after(() => {
    unsubscribe()
    connection.suspendGateway()
  })
  await connection.ensureGateway()
  const before = sockets.length
  wake('focus')
  await drain()
  assert.equal(calls('gateway.ping').length, 1)
  assert.equal(connection.gatewayConnected(), true)
  // No pong within the wake probe's window: the half-open socket is dropped.
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(connection.gatewayConnected(), false)
  assert.equal(sockets.length, before)
  // The ordinary ladder then redials.
  t.mock.timers.tick(300)
  await drain()
  assert.equal(sockets.length, before + 1)
  assert.equal(connection.gatewayConnected(), true)
})

test('a busy chat buys a missed wake ping one re-probe before the socket drops', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  harness.server = (_socket, frame) => (frame.method === 'gateway.ping' ? undefined : {})
  t.after(() => {
    harness.server = () => ({})
  })
  const connection = await loadConnection()
  const release = connection.registerGatewayBusy(() => true)
  t.after(release)
  const unsubscribe = connection.subscribeGateway({})
  t.after(() => {
    unsubscribe()
    connection.suspendGateway()
  })
  await connection.ensureGateway()
  const before = sockets.length
  wake('focus')
  await drain()
  assert.equal(connection.gatewayConnected(), true)
  // First miss: a live turn keeps the socket; the probe tries again rather than dropping it.
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(connection.gatewayConnected(), true)
  t.mock.timers.tick(3_000)
  await drain()
  assert.equal(calls('gateway.ping').length, 2)
  // Second miss: the socket really is gone, busy turn or not.
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(connection.gatewayConnected(), false)
  assert.equal(sockets.length, before)
  t.mock.timers.tick(300)
  await drain()
  assert.equal(sockets.length, before + 1)
  assert.equal(connection.gatewayConnected(), true)
})

test('offline stops the ladder until online dials again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const connection = await loadConnection()
  const unsubscribe = connection.subscribeGateway({})
  t.after(() => {
    unsubscribe()
    connection.suspendGateway()
  })
  await connection.ensureGateway()
  const before = sockets.length
  connection.invalidateGateway('Reconnect requested')
  await drain()
  wake('offline')
  t.mock.timers.tick(60_000)
  await drain()
  assert.equal(sockets.length, before)
  assert.equal(connection.gatewayConnected(), false)
  wake('online')
  await drain()
  assert.equal(sockets.length, before + 1)
  assert.equal(connection.gatewayConnected(), true)
})

test('a chat mid-turn defers the wake probe through its registered busy state', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  harness.server = (_socket, frame) => {
    if (frame.method === 'session.resume') return { session_id: 'runtime', info: {} }
    return frame.method === 'gateway.ping' ? undefined : {}
  }
  t.after(() => {
    harness.server = () => ({})
  })
  harness.history = async () => ({ id: 'saved', messages: [], nextOffset: null, latestId: null, oldestId: null })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(await chat.sendMessage({ text: 'one' }), true)
  wake('focus')
  await drain()
  // First miss while the chat is submitted: the socket survives for one re-probe.
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(calls('gateway.ping').length, 1)
  assert.equal(chat.status.value, 'submitted')
  t.mock.timers.tick(3_000)
  await drain()
  assert.equal(calls('gateway.ping').length, 2)
  // The second miss drops the socket even while the chat is mid-turn.
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(chat.reconnecting.value, true)
})
