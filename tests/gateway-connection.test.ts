import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { drain, FakeSocket, greetingSocket, install, loadConnection, sockets } from './gateway-harness.ts'

/** Each dial takes the next scripted socket; once they run out, every dial greets. */
let script: Array<() => FakeSocket> = []
install(() => (script.shift() ?? greetingSocket)())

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
