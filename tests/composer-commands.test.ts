import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const nuxtRequire = createRequire(import.meta.resolve('nuxt/package.json'))
const vueURL = pathToFileURL(nuxtRequire.resolve('vue')).href
const { effectScope } = await import(vueURL) as typeof import('vue')

// Exercise the real composable without dialing a gateway or booting Nuxt.
const transport = `data:text/javascript,${encodeURIComponent(`
  export const requests = [];
  export function gatewayRequest() {
    return new Promise((resolve, reject) => requests.push({ resolve, reject }));
  }
`)}`
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/app/composables/useComposerCommands.ts')) {
      if (specifier === 'vue') return { url: vueURL, shortCircuit: true }
      if (specifier === './useGatewayConnection') return { url: transport, shortCircuit: true }
      if (specifier === '~~/shared/composer-triggers') {
        return { url: new URL('../shared/composer-triggers.ts', import.meta.url).href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  }
})
const { useComposerCommands } = await import('../app/composables/useComposerCommands.ts')
const { requests } = await import(transport) as {
  requests: Array<{ resolve: (result: { items: Array<{ text: string }> }) => void, reject: (error: Error) => void }>
}
hooks.deregister()

for (const prefix of ['/', '@']) {
  test(`${prefix} keeps rows mounted during refresh but cannot accept stale rows`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    requests.length = 0
    const scope = effectScope()
    t.after(() => scope.stop())
    const commands = scope.run(() => useComposerCommands(() => 'session', () => true))!
    commands.refresh(`${prefix}a`, 2)
    t.mock.timers.tick(120)
    requests[0]!.resolve({ items: [{ text: 'alpha' }, { text: 'alpine' }] })
    await Promise.resolve()
    commands.move(1)
    const previous = commands.rows.value

    commands.refresh(`${prefix}al`, 3)
    assert.equal(commands.loading.value, true)
    assert.equal(commands.open.value, true)
    assert.equal(commands.rows.value, previous)
    assert.equal(commands.accept(`${prefix}al`), null)
    commands.move(1)
    assert.equal(commands.index.value, 1)

    t.mock.timers.tick(120)
    requests[1]!.resolve({ items: [{ text: 'alpine' }, { text: 'alps' }] })
    await Promise.resolve()
    assert.equal(commands.loading.value, false)
    assert.equal(commands.rows.value[commands.index.value]?.insert, 'alpine')
    const insertion = prefix === '/' ? '/alpine ' : 'alpine '
    assert.deepEqual(commands.accept(`${prefix}al`), { text: insertion, caret: insertion.length })
  })
}

test('the start page completes without a session', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  requests.length = 0
  const scope = effectScope()
  t.after(() => scope.stop())
  const commands = scope.run(() => useComposerCommands(() => undefined, () => true))!
  commands.refresh('/he', 3)
  t.mock.timers.tick(120)
  assert.equal(requests.length, 1)
  requests[0]!.resolve({ items: [{ text: 'help' }] })
  await Promise.resolve()
  assert.equal(commands.open.value, true)
})

test('closing while retained rows refresh discards the late response', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  requests.length = 0
  const scope = effectScope()
  t.after(() => scope.stop())
  const commands = scope.run(() => useComposerCommands(() => 'session', () => true))!
  commands.refresh('@a', 2)
  t.mock.timers.tick(120)
  requests[0]!.resolve({ items: [{ text: '@file:a' }] })
  await Promise.resolve()
  commands.refresh('@ab', 3)
  t.mock.timers.tick(120)
  commands.close()
  requests[1]!.resolve({ items: [{ text: '@file:ab' }] })
  await Promise.resolve()
  assert.equal(commands.open.value, false)
  assert.deepEqual(commands.rows.value, [])
  t.mock.timers.tick(1000)
  assert.equal(requests.length, 2)
})

test('changing completion kind clears retained rows', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  requests.length = 0
  const scope = effectScope()
  t.after(() => scope.stop())
  const commands = scope.run(() => useComposerCommands(() => 'session', () => true))!
  commands.refresh('/a', 2)
  t.mock.timers.tick(120)
  requests[0]!.resolve({ items: [{ text: 'alpha' }] })
  await Promise.resolve()
  commands.refresh('@a', 2)
  assert.equal(commands.open.value, false)
  assert.deepEqual(commands.rows.value, [])
})

test('empty refresh results settle without reissuing the request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  requests.length = 0
  const scope = effectScope()
  t.after(() => scope.stop())
  const commands = scope.run(() => useComposerCommands(() => 'session', () => true))!
  commands.refresh('@a', 2)
  commands.refresh('@ab', 3)
  t.mock.timers.tick(120)
  requests[0]!.resolve({ items: [] })
  await Promise.resolve()
  t.mock.timers.tick(1000)
  assert.equal(commands.loading.value, false)
  assert.equal(requests.length, 1)
})

test('typing slash arguments hides command-name rows until real argument suggestions arrive', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  requests.length = 0
  const scope = effectScope()
  t.after(() => scope.stop())
  const commands = scope.run(() => useComposerCommands(() => 'session', () => true))!
  commands.refresh('/test', 5)
  t.mock.timers.tick(120)
  requests[0]!.resolve({ items: [{ text: 'test' }] })
  await Promise.resolve()
  assert.equal(commands.open.value, true)
  commands.refresh('/test  asd asd', 14)
  assert.equal(commands.open.value, false)
  assert.deepEqual(commands.rows.value, [])
  t.mock.timers.tick(120)
  requests[1]!.resolve({ items: [] })
  await Promise.resolve()
  commands.refresh('/test  asd asdf', 15)
  assert.equal(commands.open.value, false)
})

test('responses for an older in-flight query cannot replace the latest rows', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  requests.length = 0
  const scope = effectScope()
  t.after(() => scope.stop())
  const commands = scope.run(() => useComposerCommands(() => 'session', () => true))!
  commands.refresh('@a', 2)
  t.mock.timers.tick(120)
  commands.refresh('@ab', 3)
  t.mock.timers.tick(120)
  requests[1]!.resolve({ items: [{ text: '@file:ab' }] })
  await Promise.resolve()
  requests[0]!.resolve({ items: [{ text: '@file:a' }] })
  await Promise.resolve()
  assert.equal(commands.rows.value[0]?.insert, '@file:ab')
  assert.equal(commands.loading.value, false)
})

test('failed refreshes clear retained rows and do not retry autonomously', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  requests.length = 0
  const scope = effectScope()
  t.after(() => scope.stop())
  const commands = scope.run(() => useComposerCommands(() => 'session', () => true))!
  commands.refresh('@a', 2)
  t.mock.timers.tick(120)
  requests[0]!.resolve({ items: [{ text: '@file:a' }] })
  await Promise.resolve()
  commands.refresh('@ab', 3)
  t.mock.timers.tick(120)
  requests[1]!.reject(new Error('unavailable'))
  await Promise.resolve()
  t.mock.timers.tick(1000)
  assert.equal(commands.open.value, false)
  assert.equal(commands.loading.value, false)
  assert.deepEqual(commands.rows.value, [])
  assert.equal(requests.length, 2)
})
