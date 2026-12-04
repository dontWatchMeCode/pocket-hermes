import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { calls, deferred, drain, harness, install, loadConnection, mountChat, sockets, storage, vue, type FakeSocket } from './gateway-harness.ts'
import { isStoredId } from '../shared/chat.ts'
import { messageText } from '../shared/pending-prompt.ts'
import type { HistoryPage } from '../shared/chat.ts'

install()

const runtime = { session_id: 'runtime', info: {} }
const page = (messages: HistoryPage['messages'] = []): HistoryPage => ({
  id: 'saved', messages, nextOffset: null,
  latestId: messages.length ? Math.max(...messages.map(message => Number(message.id))) : null,
  oldestId: messages.length ? Math.min(...messages.map(message => Number(message.id))) : null
})

/** Script the gateway; `resume` answers `session.resume`, undefined holds it for the test. */
function gateway(resume: (socket: FakeSocket, id: string | number) => unknown = () => runtime, extra: Record<string, unknown> = {}) {
  harness.server = (socket, frame) => {
    if (frame.method === 'client.capabilities') return { declines_not_shown: true }
    if (frame.method === 'session.resume') return resume(socket, frame.id!)
    return extra[frame.method!] ?? {}
  }
}

const declined = () => sockets.flatMap(socket => socket.sent.filter(frame => frame.error && frame.error.code !== -32601).map(frame => frame.id))
const approval = (id: string, session: string) => ({ id, method: 'approval', params: { session_id: session, command: 'rm -rf build' } })

/** The `?mock=1` route switch: the same chat with a toggleable `enabled`. */
async function mountToggleChat() {
  const connection = await loadConnection()
  const { useGatewayChat } = await import(new URL(`../app/composables/useGatewayChat.ts?v=${harness.version}`, import.meta.url).href) as typeof import('../app/composables/useGatewayChat.ts')
  const globals = globalThis as unknown as { onMounted: (run: () => void) => void }
  const mounted: Array<() => void> = []
  const restore = globals.onMounted
  globals.onMounted = run => mounted.push(run)
  const enabled = vue.ref(true)
  const scope = vue.effectScope()
  const chat = scope.run(() => useGatewayChat('saved', enabled))!
  globals.onMounted = restore
  for (const run of mounted) run()
  return {
    chat,
    enabled,
    dispose() {
      scope.stop()
      connection.suspendGateway()
    }
  }
}

beforeEach(() => {
  sockets.length = 0
  storage.clear()
  harness.refreshes = 0
  harness.history = async () => page()
  gateway()
})

test('a cold connect resumes once', async (t) => {
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(calls('session.resume').length, 1)
  assert.equal(chat.ready.value, true)
})

test('a reconnect while an attach is still loading history attaches again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const history = deferred<HistoryPage>()
  harness.history = () => history.promise
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  harness.history = async () => page()
  sockets[0]!.close(1006)
  t.mock.timers.tick(20_000)
  await drain()
  history.resolve(page())
  await drain()
  assert.equal(calls('session.resume').length, 2)
  assert.equal(chat.ready.value, true)
})

test('requests that beat the resume are kept for this chat and declined for others', async (t) => {
  let answer = () => {}
  gateway((socket, id) => {
    answer = () => socket.receive({ id, result: runtime })
    return undefined
  })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.receive(approval('mine', 'runtime'))
  sockets[0]!.receive(approval('foreign', 'other'))
  sockets[0]!.receive(approval('stored', 'saved'))
  await drain()
  assert.deepEqual(declined(), [])
  answer()
  await drain()
  assert.deepEqual(chat.controls.value.map(control => control.id), ['stored', 'mine'])
  assert.deepEqual(declined(), ['foreign'])
})

test('unknown requests survive an attach failure until ownership can be established or the reader leaves', async (t) => {
  // Held until the requests are in; a connect that landed mid-attach retries once.
  let held = true
  const waiting: Array<() => void> = []
  const fail = () => {
    held = false
    for (const send of waiting.splice(0)) send()
  }
  gateway((socket, id) => {
    const send = () => socket.receive({ id, error: { code: -32000, message: 'session not found' } })
    if (held) waiting.push(send)
    else queueMicrotask(send)
    return undefined
  })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.receive(approval('mine', 'runtime'))
  sockets[0]!.receive(approval('foreign', 'other'))
  fail()
  await drain()
  assert.deepEqual(declined(), [])
  sockets[0]!.receive(approval('late', 'runtime'))
  await drain()
  assert.deepEqual(declined(), [])
  assert.deepEqual(chat.controls.value, [])
  assert.equal(chat.attached.value, false)
  dispose()
  assert.deepEqual(declined(), ['mine', 'foreign', 'late'])
})

test('leaving a chat declines its owned requests', async () => {
  const { dispose } = await mountChat()
  await drain()
  sockets[0]!.receive(approval('mine', 'runtime'))
  await drain()
  dispose()
  assert.deepEqual(declined(), ['mine'])
})

test('replacement runtime open_requests survive until resume identifies their owner', async (t) => {
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  gateway(() => ({ session_id: 'replacement', info: {}, open_requests: [approval('replacement-card', 'replacement')] }))
  sockets[0]!.event({ type: 'session.reclaimed', payload: { session_id: 'runtime', stored_session_id: 'saved' } })
  await drain()
  assert.equal(chat.attached.value, true)
  assert.deepEqual(chat.controls.value.map(control => control.id), ['replacement-card'])
  assert.deepEqual(declined(), [])
})

test('a failed reclaim exposes reconnect recovery and retains known-runtime requests', async (t) => {
  harness.history = async () => page([{ id: '1', role: 'user', parts: [{ type: 'text', text: 'Go' }] }])
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  gateway((socket, id) => {
    queueMicrotask(() => socket.receive({ id, error: { code: -32000, message: 'resume failed' } }))
    return undefined
  })
  sockets[0]!.event({ type: 'session.reclaimed', payload: { session_id: 'runtime', stored_session_id: 'saved' } })
  await drain()
  sockets[0]!.receive(approval('mine', 'runtime'))
  assert.equal(chat.reconnecting.value, true)
  assert.equal(chat.attached.value, false)
  assert.deepEqual(chat.controls.value.map(control => control.id), ['mine'])
  assert.deepEqual(declined(), [])
})

test('manual retry queues a replacement while resume is pending', async (t) => {
  let answer = () => {}
  gateway((socket, id) => {
    answer = () => socket.receive({ id, result: runtime })
    return undefined
  })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  gateway()
  await chat.retry()
  answer()
  await drain()
  assert.equal(chat.ready.value, true)
  assert.equal(calls('session.resume').length, 2)
})

for (const terminal of ['message.complete', 'error']) {
  test(`an ambiguous submit still shows its recovery offer after ${terminal}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    gateway()
    const { chat, dispose } = await mountChat()
    t.after(dispose)
    await drain()
    const original = harness.server
    harness.server = (socket, frame) => frame.method === 'prompt.submit' ? undefined : original(socket, frame)
    const send = chat.sendMessage({ text: 'one' })
    await drain()
    sockets[0]!.event({ type: terminal, session_id: 'runtime', payload: {} })
    // The ACK bound matches the backend turn ceiling, so only that long a silence is unconfirmed.
    t.mock.timers.tick(1_800_001)
    await drain()
    assert.equal(await send, false)
    assert.equal(chat.uncertainPrompt.value, 'one')
    assert.equal(chat.uncertain.value, false)
  })
}

for (const status of ['interrupted', 'not_interrupted']) {
  test(`a delayed Stop ${status} response cannot settle a replacement turn`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { chat, dispose } = await mountChat()
    t.after(dispose)
    await drain()
    let answer = () => {}
    harness.server = (socket, frame) => {
      if (frame.method === 'session.interrupt') {
        answer = () => socket.receive({ id: frame.id, result: { status } })
        return undefined
      }
      if (frame.method === 'session.resume') return { ...runtime, running: true, inflight: { user: 'New', assistant: 'Working' } }
      return {}
    }
    const stop = chat.stop()
    await drain()
    sockets[0]!.event({ type: 'session.reclaimed', payload: { session_id: 'runtime', stored_session_id: 'saved' } })
    await drain()
    answer()
    await stop
    t.mock.timers.tick(10_000)
    assert.equal(chat.status.value, 'streaming')
  })
}

test('a card cannot answer once its chat is detached', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.receive(approval('mine', 'runtime'))
  await drain()
  const control = chat.controls.value[0]!
  sockets[0]!.close(1006)
  await drain()
  chat.approve(control, 'once')
  assert.equal(chat.controls.value.length, 1)
  assert.equal(sockets[0]!.sent.some(frame => frame.id === 'mine'), false)
})

test('an approval the closing socket could not send keeps its card', async (t) => {
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.receive(approval('mine', 'runtime'))
  await drain()
  // Closing, but the close event has not arrived: the chat still looks attached.
  sockets[0]!.readyState = 2
  chat.approve(chat.controls.value[0]!, 'once')
  assert.equal(chat.controls.value.length, 1)
  assert.match(chat.error.value?.message ?? '', /Approval not sent/)
  assert.equal(sockets[0]!.sent.some(frame => frame.id === 'mine'), false)
})

test('approval.cancelled removes only this chat\'s cards', async (t) => {
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.receive(approval('mine', 'runtime'))
  await drain()
  sockets[0]!.event({ type: 'approval.cancelled', payload: { session_id: 'elsewhere', stored_session_id: 'other', reason: 'interrupt', cancelled_count: 1, request_ids: ['mine'] } })
  assert.deepEqual(chat.controls.value.map(control => control.id), ['mine'])
  sockets[0]!.event({ type: 'approval.cancelled', payload: { session_id: 'runtime', stored_session_id: 'saved', reason: 'interrupt', cancelled_count: 1, request_ids: ['mine'] } })
  assert.deepEqual(chat.controls.value, [])
})

test('approval.cancelled without ids withdraws every prompt card it owns', async (t) => {
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.receive(approval('mine', 'runtime'))
  await drain()
  assert.deepEqual(chat.controls.value.map(control => control.id), ['mine'])
  sockets[0]!.event({ type: 'approval.cancelled', payload: { session_id: 'runtime', stored_session_id: 'saved', reason: 'interrupt', cancelled_count: 1 } })
  assert.deepEqual(chat.controls.value, [])
})

test('approval.cancelled without ids withdraws prompts still held before the attach', async (t) => {
  let answer = () => {}
  gateway((socket, id) => {
    answer = () => socket.receive({ id, result: runtime })
    return undefined
  })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.receive(approval('mine', 'runtime'))
  await drain()
  sockets[0]!.event({ type: 'approval.cancelled', payload: { stored_session_id: 'saved', reason: 'interrupt', cancelled_count: 1 } })
  answer()
  await drain()
  assert.deepEqual(chat.controls.value, [])
})

test('turn frames free the composer and settle the record when the ACK frame is lost', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  const original = harness.server
  harness.server = (socket, frame) => frame.method === 'prompt.submit' ? undefined : original(socket, frame)
  void chat.sendMessage({ text: 'one' })
  await drain()
  assert.equal(chat.sending.value, true)
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Working.' } })
  await drain()
  assert.equal(chat.sending.value, false)
  assert.equal(chat.uncertainPrompt.value, '')
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Working.', status: 'complete' } })
  await drain()
  harness.server = original
  assert.equal(await chat.sendMessage({ text: 'two' }), true)
  assert.equal(calls('prompt.submit').length, 2)
})

test('a stale ACK timeout cannot land on a later send', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  const original = harness.server
  harness.server = (socket, frame) => frame.method === 'prompt.submit' ? undefined : original(socket, frame)
  const first = chat.sendMessage({ text: 'one' })
  await drain()
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'One.', status: 'complete' } })
  await drain()
  harness.server = original
  assert.equal(await chat.sendMessage({ text: 'two' }), true)
  assert.equal(chat.status.value, 'submitted')
  // Turn one's ACK bound finally rejects: it must not touch turn two's state, and turn two's
  // own ACK has already settled its record.
  t.mock.timers.tick(1_800_001)
  await drain()
  assert.equal(chat.status.value, 'submitted')
  assert.equal(chat.uncertainPrompt.value, '')
  assert.equal(storage.has('hermes-pending-saved'), false)
  assert.equal(await first, false)
})

test('a replay gap re-attaches only the chat it names', async (t) => {
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.event({ type: 'session.replay_gap', session_id: 'other', payload: {} })
  await drain()
  assert.equal(calls('session.resume').length, 1)
  assert.equal(sockets[0]!.readyState, 1)
  sockets[0]!.event({ type: 'session.replay_gap', session_id: 'runtime', payload: {} })
  await drain()
  assert.equal(sockets[0]!.readyState, 1)
  assert.equal(calls('session.resume').length, 2)
  assert.equal(chat.ready.value, true)
})

test('a replay gap during hydration re-attaches once that attach ends', async (t) => {
  const history = deferred<HistoryPage>()
  harness.history = () => history.promise
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.event({ type: 'session.replay_gap', session_id: 'runtime', payload: {} })
  assert.equal(calls('session.resume').length, 1)
  assert.equal(sockets[0]!.readyState, 1)
  harness.history = async () => page()
  history.resolve(page())
  await drain()
  assert.equal(calls('session.resume').length, 2)
  assert.equal(chat.ready.value, true)
  assert.equal(sockets[0]!.readyState, 1)
})

const unconfirmed = JSON.stringify({ text: 'NEVER ACCEPTED', prompt: 'NEVER ACCEPTED', after: 0 })

test('an unrelated completion keeps an unconfirmed prompt on offer', async (t) => {
  storage.set('hermes-pending-saved', unconfirmed)
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(chat.uncertainPrompt.value, 'NEVER ACCEPTED')
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'another client\'s turn' } })
  assert.equal(chat.uncertainPrompt.value, 'NEVER ACCEPTED')
  assert.equal(storage.get('hermes-pending-saved'), unconfirmed)
})

test('a new send waits until the unconfirmed prompt is copied or dismissed', async (t) => {
  storage.set('hermes-pending-saved', unconfirmed)
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(await chat.sendMessage({ text: 'next' }), false)
  assert.equal(calls('prompt.submit').length, 0)
  assert.equal(storage.get('hermes-pending-saved'), unconfirmed)
  assert.equal(chat.uncertainPrompt.value, 'NEVER ACCEPTED')
  chat.dismissPending()
  assert.equal(await chat.sendMessage({ text: 'next' }), true)
  assert.equal(calls('prompt.submit').length, 1)
  assert.equal(storage.has('hermes-pending-saved'), false)
})

test('a Stop deadline from before a reconnect does not settle the resumed turn', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  gateway(() => ({ ...runtime, running: true, inflight: { user: 'Go', assistant: 'Working' } }), { 'session.interrupt': { status: 'interrupted' } })
  harness.history = async () => page([{ id: '1', role: 'user', parts: [{ type: 'text', text: 'Go' }] }])
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(chat.status.value, 'streaming')
  await chat.stop()
  sockets[0]!.close(1006)
  t.mock.timers.tick(1_000)
  await drain()
  assert.equal(chat.ready.value, true)
  t.mock.timers.tick(10_000)
  assert.equal(chat.status.value, 'streaming')
})

test('a history request that never answers times out instead of loading forever', async (t) => {
  const timeout = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => timeout.signal)
  t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
  }))
  const { fetchHistory } = await import('../app/composables/useHistoryCache.ts')
  const request = fetchHistory('saved')
  timeout.abort(new DOMException('timed out', 'TimeoutError'))
  await assert.rejects(request, /timed out/)
})

for (const running of [false, true]) {
  test(`buffered completion covered by newer history is not repeated after ${running ? 'empty running' : 'idle'} resume`, async (t) => {
    const history = deferred<HistoryPage>()
    harness.history = () => history.promise
    gateway(() => ({ ...runtime, running, inflight: running ? { user: 'Go', assistant: '' } : null }))
    const { chat, dispose } = await mountChat()
    t.after(dispose)
    await drain()
    sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
    sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Done', offset: 0, segment: 0 } })
    sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Done' } })
    history.resolve({ ...page([
      { id: '1', role: 'user', parts: [{ type: 'text', text: 'Go' }] },
      { id: '2', role: 'assistant', parts: [{ type: 'text', text: 'Done', state: 'done' }] }
    ]), latestId: 2 })
    await drain()
    assert.deepEqual(chat.messages.value.flatMap(message => message.parts.flatMap(part => part.type === 'text' ? [part.text] : [])), ['Go', 'Done'])
    assert.equal(chat.messages.value.length, 2)
  })
}

for (const startBeforeAck of [false, true]) {
  test(`Stop before the first token retains its deadline with start ${startBeforeAck ? 'before' : 'after'} ACK`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { chat, dispose } = await mountChat()
    t.after(dispose)
    await drain()
    await chat.sendMessage({ text: 'Go' })
    let ack = () => {}
    const original = harness.server
    harness.server = (socket, frame) => {
      if (frame.method !== 'session.interrupt') return original(socket, frame)
      ack = () => socket.receive({ id: frame.id, result: { status: 'interrupted' } })
      return undefined
    }
    const stopping = chat.stop()
    await drain()
    const start = () => {
      sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
      sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Working' } })
    }
    if (startBeforeAck) start()
    ack()
    await stopping
    if (!startBeforeAck) start()
    t.mock.timers.tick(10_000)
    assert.equal(chat.status.value, 'ready')
  })
}

test('an old Stop ACK after completion and a new send cannot settle the new turn', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'First' })
  let ack = () => {}
  const original = harness.server
  harness.server = (socket, frame) => {
    if (frame.method !== 'session.interrupt') return original(socket, frame)
    ack = () => socket.receive({ id: frame.id, result: { status: 'not_interrupted' } })
    return undefined
  }
  const stopping = chat.stop()
  await drain()
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Finished' } })
  await chat.sendMessage({ text: 'Second' })
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  ack()
  await stopping
  t.mock.timers.tick(10_000)
  assert.equal(chat.status.value, 'streaming')
})

const userRow = (id: string, text: string): HistoryPage['messages'][number] => ({ id, role: 'user', parts: [{ type: 'text', text }] })
const assistantRow = (id: string, text: string): HistoryPage['messages'][number] => ({ id, role: 'assistant', parts: [{ type: 'text', text, state: 'done' }] })

for (const snapshotText of ['', 'Let me ch', 'Let me check.Done']) {
  test(`saved multi-segment history is not merged with snapshot ${JSON.stringify(snapshotText)} or buffered frames`, async (t) => {
    let resumes = 0
    gateway(() => ++resumes === 1
      ? { ...runtime, running: true, inflight: { user: 'Original prompt', assistant: snapshotText }, queued: { user: 'Next' } }
      : { ...runtime, running: false })
    const pending = deferred<HistoryPage>()
    const saved = page([
      userRow('1', 'Rewritten prompt'),
      assistantRow('2', 'Let me check.'),
      { id: '3', role: 'assistant', parts: [{ type: 'data-tool', data: { callId: 'c1', name: 'terminal', label: 'terminal', state: 'completed', output: 'ok' } }] },
      { id: '4', role: 'assistant', parts: [{ type: 'reasoning', text: 'Thought', state: 'done' }, { type: 'text', text: 'Done', state: 'done' }] },
      userRow('5', 'Next'),
      assistantRow('6', 'Already answered')
    ])
    harness.history = () => pending.promise
    const { chat, dispose } = await mountChat()
    t.after(dispose)
    await drain()
    const event = (type: string, payload: Record<string, unknown>) => sockets[0]!.event({ type, session_id: 'runtime', payload })
    event('message.delta', { text: 'eck.' })
    event('message.interim', { text: 'Let me check.', already_streamed: true })
    event('tool.complete', { tool_id: 'c1', result: 'ok' })
    event('reasoning.delta', { text: 'Thought' })
    event('message.delta', { text: 'Done' })
    event('message.complete', { text: 'Done', persisted_turn: { row_ids: [1, 2, 3, 4], final_assistant_row_id: 4, complete: true } })
    assert.deepEqual(chat.messages.value, [])
    harness.history = async () => saved
    pending.resolve(saved)
    await drain()
    assert.deepEqual(chat.messages.value, saved.messages)
    assert.equal(chat.recovering.value, false)
    assert.equal(chat.status.value, 'ready')
    assert.deepEqual(chat.unsavedReplies.value, [])
  })
}

test('a nonterminal delta overlapping the resume snapshot stays out of saved history', async (t) => {
  gateway((socket) => {
    socket.event({ type: 'message.delta', session_id: 'saved', payload: { text: 'A', offset: 0, segment: 0 } })
    return { ...runtime, running: true, inflight: { user: 'Go', assistant: 'A' } }
  })
  const saved = page([userRow('1', 'Go')])
  harness.history = async () => saved
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(chat.recovering.value, true)
  assert.deepEqual(chat.messages.value, saved.messages)
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'B', offset: 1, segment: 0 } })
  assert.deepEqual(chat.messages.value, saved.messages)
  gateway()
  const final = page([userRow('1', 'Go'), assistantRow('2', 'AB')])
  harness.history = async () => final
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'AB' } })
  await drain()
  assert.deepEqual(chat.messages.value, final.messages)
  assert.equal(chat.recovering.value, false)
})

test('recovery status checks discover a missed terminal without reconnecting the socket', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  gateway(() => ({ ...runtime, running: true, inflight: { user: 'Go', assistant: 'Partial' } }))
  harness.history = async () => page([userRow('1', 'Go')])
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(chat.recovering.value, true)
  gateway()
  harness.history = async () => page([userRow('1', 'Go'), assistantRow('2', 'Finished')])
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(chat.recovering.value, false)
  assert.equal(chat.status.value, 'ready')
  assert.equal(sockets.length, 1)
  assert.deepEqual(chat.messages.value.map(message => message.id), ['1', '2'])
})

test('a still-running reply does not repeatedly reload saved history', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  gateway(() => ({ ...runtime, running: true }), {
    'session.active_list': { sessions: [{ id: 'runtime', session_key: 'saved', status: 'working' }] }
  })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(chat.recovering.value, true)
  assert.equal(calls('session.resume').length, 1)
  assert.equal(calls('session.active_list').length, 1)
  gateway()
  harness.history = async () => page([userRow('1', 'Go'), assistantRow('2', 'Finished')])
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(chat.recovering.value, false)
  assert.equal(chat.messages.value.length, 2)
})

test('continuous completions bound immediate hydration work and leave saved history readable', async (t) => {
  gateway(() => ({ ...runtime, running: true }))
  harness.history = async () => {
    sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Done' } })
    return page([userRow('1', 'Go'), assistantRow('2', 'Done')])
  }
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(calls('session.resume').length, 3)
  assert.equal(chat.ready.value, true)
  assert.equal(chat.historyPending.value, false)
  assert.equal(chat.recovering.value, true)
  assert.deepEqual(chat.messages.value.map(message => message.id), ['1', '2'])
})

test('recovery keeps approvals and live activity usable without adding transcript rows', async (t) => {
  gateway(() => ({ ...runtime, running: true, queued: { user: 'Next' } }))
  const saved = page([userRow('1', 'Go')])
  harness.history = async () => saved
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.receive(approval('mine', 'runtime'))
  sockets[0]!.event({ type: 'tool.start', session_id: 'runtime', payload: { tool_id: 'c1', name: 'terminal' } })
  assert.equal(chat.recoveryActivity.value, 'Using terminal')
  assert.equal(chat.queued.value, true)
  assert.deepEqual(chat.messages.value, saved.messages)
  chat.approve(chat.controls.value[0]!, 'once')
  assert.equal(sockets[0]!.sent.some(frame => frame.id === 'mine' && frame.result), true)
})

test('a received reply absent from failed history refresh stays available separately', async (t) => {
  gateway(() => ({ ...runtime, running: true }))
  const saved = page([userRow('1', 'Go')])
  harness.history = async () => saved
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  harness.history = async () => {
    throw new Error('offline')
  }
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Unsaved accepted output' } })
  await drain()
  assert.deepEqual(chat.messages.value, saved.messages)
  assert.equal(chat.unsavedReplies.value[0]?.text, 'Unsaved accepted output')
  assert.equal(chat.reconnecting.value, false)
  assert.equal(chat.attached.value, true)
  assert.ok(chat.historyError.value)
  gateway()
  harness.history = async () => page([userRow('1', 'Go'), assistantRow('2', 'Unsaved accepted output')])
  await chat.checkRecovery()
  assert.deepEqual(chat.unsavedReplies.value, [])
  assert.equal(chat.recovering.value, false)
})

test('a superseded older-page response cannot overwrite a rewound history cursor', async (t) => {
  harness.history = async () => ({ ...page([userRow('201', 'old'), assistantRow('300', 'old answer')]), nextOffset: 100 })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  const older = deferred<HistoryPage>()
  harness.history = offset => offset ? older.promise : Promise.resolve({ ...page([userRow('51', 'rewound'), assistantRow('150', 'answer')]), nextOffset: 100 })
  const loading = chat.loadOlder()
  await drain()
  sockets[0]!.event({ type: 'session.reclaimed', payload: { session_id: 'runtime', stored_session_id: 'saved' } })
  await drain()
  older.resolve(page())
  await loading
  assert.equal(chat.nextOffset.value, 100)
  assert.deepEqual(chat.messages.value.map(message => message.id), ['51', '150'])
  assert.equal(chat.loadingOlder.value, false)
  assert.equal(chat.olderError.value, false)
})

test('gateway-wide diagnostics neither split a local live reply nor invalidate Stop', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  gateway(() => runtime, { 'session.interrupt': { status: 'interrupted' } })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Hello' } })
  await chat.stop()
  sockets[0]!.event({ type: 'error', payload: { message: 'Gateway-wide diagnostic' } })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: ' world' } })
  assert.equal(chat.messages.value.filter(message => message.role === 'assistant').length, 1)
  t.mock.timers.tick(10_000)
  assert.equal(chat.status.value, 'ready')
})

test('an unresolved submission with empty display text still offers dismissal', async (t) => {
  storage.set('hermes-pending-saved', JSON.stringify({ text: '', prompt: 'Expanded text', after: 0 }))
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(chat.uncertain.value, true)
  assert.equal(await chat.sendMessage({ text: 'Next' }), false)
  chat.dismissPending()
  assert.equal(await chat.sendMessage({ text: 'Next' }), true)
})

test('new local replies continue to stream normally after recovery has finished', async (t) => {
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Live', offset: 0, segment: 0 } })
  assert.equal(chat.recovering.value, false)
  const part = chat.messages.value.at(-1)?.parts[0]
  assert.equal(part?.type === 'text' && part.text, 'Live')
})

test('Stop stays available during recovery reads and never certifies a running session idle', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  gateway(() => ({ ...runtime, running: true }), { 'session.interrupt': { status: 'interrupted' } })
  const pending = deferred<HistoryPage>()
  harness.history = () => pending.promise
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(chat.attached.value, true)
  assert.equal(chat.recovering.value, true)
  await chat.stop()
  assert.equal(calls('session.interrupt').length, 1)
  pending.resolve(page([userRow('1', 'Go')]))
  await drain()
  t.mock.timers.tick(5_000)
  await drain()
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(chat.recovering.value, true)
  assert.equal(chat.status.value, 'streaming')
})

test('a history-only failure keeps controls usable and the recovery status check alive', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  gateway(() => ({ ...runtime, running: true }), { 'session.interrupt': { status: 'interrupted' } })
  harness.history = async () => page([userRow('1', 'Go')])
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  harness.history = async () => {
    throw new Error('one REST failure')
  }
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(chat.attached.value, true)
  assert.equal(chat.reconnecting.value, false)
  assert.ok(chat.historyError.value, 'the failed history read is reported')
  // The runtime still reports busy, so only the broken history read forces the next retry.
  gateway(() => ({ ...runtime, running: true }), {
    'session.interrupt': { status: 'interrupted' },
    'session.active_list': { sessions: [{ id: 'runtime', session_key: 'saved', status: 'working' }] }
  })
  sockets[0]!.receive(approval('after-failure', 'runtime'))
  chat.approve(chat.controls.value[0]!, 'once')
  assert.ok(sockets[0]!.sent.some(frame => frame.id === 'after-failure' && frame.result))
  await chat.stop()
  assert.equal(calls('session.interrupt').length, 1)
  // Still busy: the broken history read is retried on its own, without another resume.
  gateway(() => ({ ...runtime, running: true }), {
    'session.interrupt': { status: 'interrupted' },
    'session.active_list': { sessions: [{ id: 'runtime', session_key: 'saved', status: 'working' }] }
  })
  harness.history = async () => page([userRow('1', 'Go'), assistantRow('2', 'Partial')])
  const resumes = calls('session.resume').length
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(calls('session.resume').length, resumes)
  assert.equal(chat.historyError.value, undefined)
  assert.equal(chat.recovering.value, true)
  // The turn has ended: the next probe sees an idle runtime and resumes for the final reply.
  gateway()
  harness.history = async () => page([userRow('1', 'Go'), assistantRow('2', 'Finished')])
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(chat.recovering.value, false)
  assert.equal(chat.messages.value[1]?.parts[0]?.type === 'text' && chat.messages.value[1].parts[0].text, 'Finished')
  assert.equal(chat.historyError.value, undefined)
  assert.equal(sockets.length, 1)
})

for (const type of ['message.interim', 'reasoning.available', 'tool.complete', 'message.complete']) {
  test(`an idle ${type} is unanchored and never inserts a live transcript row`, async (t) => {
    const saved = page([userRow('1', 'Go'), assistantRow('2', 'Saved')])
    harness.history = async () => saved
    const { chat, dispose } = await mountChat()
    t.after(dispose)
    await drain()
    sockets[0]!.event({ type, session_id: 'runtime', payload: { text: 'Unanchored', tool_id: 'c1', name: 'terminal', result: 'ok' } })
    assert.deepEqual(chat.messages.value, saved.messages)
    assert.equal(chat.recovering.value, true)
    await drain()
    assert.deepEqual(chat.messages.value, saved.messages)
    assert.equal(chat.status.value, 'ready')
  })
}

test('title events refresh the sidebar during hydration and recovery', async (t) => {
  gateway(() => ({ ...runtime, running: true }))
  const pending = deferred<HistoryPage>()
  harness.history = () => pending.promise
  const { dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.event({ type: 'session.title', session_id: 'runtime', payload: { title: 'New title' } })
  assert.equal(harness.refreshes, 1)
  pending.resolve(page())
  await drain()
  sockets[0]!.event({ type: 'session.title', session_id: 'runtime', payload: { title: 'Another title' } })
  assert.equal(harness.refreshes, 2)
})

test('in-place resume holds replacement-runtime requests until ownership is resolved', async (t) => {
  gateway(() => ({ ...runtime, running: true }))
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  gateway(() => ({ session_id: 'replacement', info: {}, open_requests: [approval('replacement-card', 'replacement'), approval('foreign-card', 'other')] }))
  await chat.checkRecovery()
  assert.deepEqual(chat.controls.value.map(control => control.id), ['replacement-card'])
  assert.deepEqual(declined(), ['foreign-card'])
})

test('distinct received replies with identical text retain their separate row proofs', async (t) => {
  gateway(() => ({ ...runtime, running: true }))
  harness.history = async () => page([userRow('1', 'Go')])
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  const pending = deferred<HistoryPage>()
  harness.history = () => pending.promise
  gateway()
  const complete = (rowId: number) => sockets[0]!.event({
    type: 'message.complete', session_id: 'runtime', payload: { text: 'Done', persisted_turn: { row_ids: [rowId], final_assistant_row_id: rowId, complete: true } }
  })
  complete(2)
  await drain()
  complete(4)
  assert.equal(chat.unsavedReplies.value.length, 2)
  const saved = page([userRow('1', 'Go'), assistantRow('2', 'Done')])
  harness.history = async () => saved
  pending.resolve(saved)
  await drain()
  assert.deepEqual(chat.unsavedReplies.value.map(reply => reply.rowId), [4])
})

test('an older identical saved reply cannot confirm a new unpersisted legacy reply', async (t) => {
  gateway(() => ({ ...runtime, running: true }))
  const saved = page([userRow('1', 'Old'), assistantRow('2', 'Done'), userRow('3', 'New')])
  harness.history = async () => saved
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  gateway()
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Done' } })
  await drain()
  assert.equal(chat.unsavedReplies.value.length, 1)
  assert.equal(chat.unsavedReplies.value[0]?.after, 3)
  harness.history = async () => page([...saved.messages, assistantRow('4', 'Done')])
  await chat.checkRecovery()
  assert.deepEqual(chat.unsavedReplies.value, [])
})

test('normal local completion is protected before a later history replacement', async (t) => {
  harness.history = async () => page([userRow('1', 'Earlier')])
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Unsaved local final' } })
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Unsaved local final' } })
  assert.deepEqual(chat.unsavedReplies.value, [])
  await chat.checkRecovery()
  assert.equal(chat.unsavedReplies.value[0]?.text, 'Unsaved local final')
  harness.history = async () => page([userRow('1', 'Earlier'), userRow('2', 'Go'), assistantRow('3', 'Unsaved local final')])
  await chat.checkRecovery()
  assert.deepEqual(chat.unsavedReplies.value, [])
})

test('a missing received reply remains visible while the next local turn streams', async (t) => {
  harness.history = async () => page([userRow('1', 'Earlier')])
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'First' })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Missing first final' } })
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Missing first final' } })
  await chat.checkRecovery()
  assert.equal(chat.unsavedReplies.value[0]?.text, 'Missing first final')
  await chat.sendMessage({ text: 'Second' })
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Second reply' } })
  assert.equal(chat.unsavedReplies.value[0]?.text, 'Missing first final')
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Second reply' } })
  assert.equal(chat.unsavedReplies.value[0]?.text, 'Missing first final')
})

test('an idle history outage remains sendable and saved-history checks still retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  harness.history = async () => {
    throw new Error('REST unavailable')
  }
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(chat.attached.value, true)
  assert.equal(chat.status.value, 'ready')
  assert.equal(chat.recovering.value, false)
  assert.ok(chat.historyError.value)
  assert.equal(await chat.sendMessage({ text: 'Allowed during the outage' }), true)
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Received during outage' } })
  harness.history = async () => page()
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(calls('session.resume').length, 1)
  assert.equal(chat.historyError.value, undefined)
  assert.equal(await chat.sendMessage({ text: 'Allowed on the healthy runtime' }), true)
  assert.equal(sockets.length, 1)
})

test('activity arriving during an idle history read stays busy if that read fails', async (t) => {
  const pending = deferred<HistoryPage>()
  harness.history = () => pending.promise
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  pending.reject(new Error('REST unavailable'))
  await drain()
  assert.equal(chat.recovering.value, true)
  assert.equal(chat.status.value, 'streaming')
  assert.equal(chat.attached.value, true)
})

for (const receiptFirst of [false, true]) {
  test(`one saved row cannot confirm mixed proof modes with ${receiptFirst ? 'receipt' : 'legacy'} arriving first`, async (t) => {
    gateway(() => ({ ...runtime, running: true }))
    harness.history = async () => page([userRow('1', 'Go')])
    const { chat, dispose } = await mountChat()
    t.after(dispose)
    await drain()
    gateway()
    const pending = deferred<HistoryPage>()
    harness.history = () => pending.promise
    const complete = (receipt: boolean) => sockets[0]!.event({
      type: 'message.complete', session_id: 'runtime', payload: {
        text: 'Done', ...(receipt ? { persisted_turn: { row_ids: [2], final_assistant_row_id: 2, complete: true } } : {})
      }
    })
    complete(receiptFirst)
    await drain()
    complete(!receiptFirst)
    const saved = page([userRow('1', 'Go'), assistantRow('2', 'Done')])
    harness.history = async () => saved
    pending.resolve(saved)
    await drain()
    assert.equal(chat.unsavedReplies.value.length, 1)
    assert.equal(chat.unsavedReplies.value[0]?.rowId, null)
    await chat.checkRecovery()
    assert.equal(chat.unsavedReplies.value.length, 1)
    complete(true)
    await drain()
    assert.equal(chat.unsavedReplies.value.length, 1)
    harness.history = async () => page([...saved.messages, assistantRow('4', 'Done')])
    await chat.checkRecovery()
    assert.deepEqual(chat.unsavedReplies.value, [])
  })
}

test('loading an older page can prove a received reply outside the newest window', async (t) => {
  harness.history = async () => page([userRow('1', 'Go')])
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Local' })
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Older final', persisted_turn: { row_ids: [2], final_assistant_row_id: 2, complete: true } } })
  harness.history = async () => ({ ...page([userRow('101', 'Later'), assistantRow('200', 'Newest')]), nextOffset: 100 })
  await chat.checkRecovery()
  assert.equal(chat.unsavedReplies.value.length, 1)
  harness.history = async () => page([userRow('1', 'Go'), assistantRow('2', 'Older final')])
  await chat.loadOlder()
  assert.deepEqual(chat.unsavedReplies.value, [])
})

test('a hanging idle repair stays sendable and cannot erase a prompt awaiting its ACK', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  harness.history = async () => {
    throw new Error('initial history outage')
  }
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  const repair = deferred<HistoryPage>()
  harness.history = () => repair.promise
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(chat.ready.value, true)
  assert.equal(chat.recovering.value, false)
  let ack = () => {}
  const original = harness.server
  harness.server = (socket, frame) => {
    if (frame.method !== 'prompt.submit') return original(socket, frame)
    ack = () => socket.receive({ id: frame.id, result: {} })
    return undefined
  }
  const sending = chat.sendMessage({ text: 'Do not erase this prompt' })
  await drain()
  const optimistic = [...chat.messages.value]
  repair.resolve(page([userRow('1', 'Stale history')]))
  await drain()
  assert.deepEqual(chat.messages.value, optimistic)
  assert.equal(chat.status.value, 'submitted')
  ack()
  assert.equal(await sending, true)
  assert.deepEqual(chat.messages.value, optimistic)
  assert.equal(calls('prompt.submit').length, 1)
  assert.equal(calls('session.resume').length, 1)
})

test('history checks defer while a local reply streams and repair after it settles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let reads = 0
  harness.history = async () => {
    reads++
    throw new Error('initial history outage')
  }
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Live first' } })
  t.mock.timers.tick(5_000)
  await drain()
  await chat.checkRecovery()
  assert.equal(reads, 1)
  assert.equal(chat.recovering.value, false)
  assert.equal(chat.ready.value, true)
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: ' and second' } })
  const live = chat.messages.value.at(-1)?.parts[0]
  assert.equal(live?.type === 'text' && live.text, 'Live first and second')
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Live first and second' } })
  harness.history = async () => {
    reads++
    return page([userRow('1', 'Go'), assistantRow('2', 'Live first and second')])
  }
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(reads, 2)
  assert.equal(chat.historyError.value, undefined)
  assert.equal(chat.recovering.value, false)
  assert.equal(calls('session.resume').length, 1)
})

test('a scheduled history check cannot invalidate asynchronous attachment staging', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  harness.history = async () => {
    throw new Error('initial history outage')
  }
  gateway(() => runtime, { 'file.attach': { attached: true, ref_text: '@file:/staged.txt' } })
  let finishRead = () => {}
  class Reader {
    result = 'data:text/plain;base64,eA=='
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    readAsDataURL() {
      finishRead = () => this.onload?.()
    }
  }
  for (const [name, value] of Object.entries({ FileReader: Reader, $fetch: async () => ({ path: '/staged.txt' }) })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  const file = new File(['x'], 'note.txt', { type: 'text/plain' })
  const sending = chat.sendMessage({ text: 'With file', attachments: [{ id: 'file', file, name: file.name, size: file.size, kind: 'file' }] })
  await drain()
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(calls('session.resume').length, 1)
  assert.equal(calls('prompt.submit').length, 0)
  finishRead()
  assert.equal(await sending, true)
  assert.equal(calls('file.attach').length, 1)
  assert.equal(calls('prompt.submit').length, 1)
  assert.equal(chat.error.value, undefined)
})

for (const fails of [false, true]) {
  test(`a repair ${fails ? 'failure' : 'success'} is stale even if a local turn finishes before it answers`, async (t) => {
    harness.history = async () => {
      throw new Error('original history error')
    }
    const { chat, dispose } = await mountChat()
    t.after(dispose)
    await drain()
    const originalError = chat.historyError.value
    const repair = deferred<HistoryPage>()
    harness.history = () => repair.promise
    const checking = chat.checkRecovery()
    await drain()
    await chat.sendMessage({ text: 'Go' })
    sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Protected local final' } })
    sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Protected local final', persisted_turn: { row_ids: [2], final_assistant_row_id: 2, complete: true } } })
    const local = [...chat.messages.value]
    if (fails) repair.reject(new Error('stale later error'))
    else repair.resolve({ ...page([userRow('1', 'Stale'), assistantRow('2', 'Protected local final')]), nextOffset: 100 })
    await checking
    assert.deepEqual(chat.messages.value, local)
    assert.equal(chat.historyError.value, originalError)
    assert.equal(chat.nextOffset.value, null)
    // The superseded response must not consume the receipt's saved-row proof either.
    harness.history = async () => page()
    await chat.checkRecovery()
    assert.equal(chat.unsavedReplies.value[0]?.text, 'Protected local final')
  })
}

test('idle repairs are single-flight and never supersede an older-page request', async (t) => {
  harness.history = async () => ({ ...page([userRow('101', 'Current')]), nextOffset: 100 })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  const repair = deferred<HistoryPage>()
  const older = deferred<HistoryPage>()
  let repairReads = 0
  harness.history = (offset) => {
    if (offset) return older.promise
    repairReads++
    return repair.promise
  }
  const checking = chat.checkRecovery()
  await drain()
  await chat.checkRecovery()
  assert.equal(repairReads, 1)
  const loading = chat.loadOlder()
  await drain()
  repair.resolve({ ...page([userRow('101', 'Replacement')]), nextOffset: 200 })
  await checking
  assert.equal(chat.loadingOlder.value, true)
  older.resolve(page([userRow('1', 'Older')]))
  await loading
  assert.equal(chat.loadingOlder.value, false)
  assert.deepEqual(chat.messages.value.map(message => message.id), ['1', '101'])
  assert.equal(chat.nextOffset.value, null)
})

test('an idle repair response is retired by a real runtime reclaim', async (t) => {
  harness.history = async () => page([userRow('1', 'Before')])
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  const repair = deferred<HistoryPage>()
  harness.history = () => repair.promise
  const checking = chat.checkRecovery()
  await drain()
  harness.history = async () => page([userRow('2', 'After reclaim')])
  sockets[0]!.event({ type: 'session.reclaimed', payload: { session_id: 'runtime', stored_session_id: 'saved' } })
  await drain()
  repair.resolve(page([userRow('1', 'Stale repair')]))
  await checking
  assert.deepEqual(chat.messages.value.map(message => message.id), ['1', '2'])
  assert.deepEqual(chat.messages.value, [userRow('1', 'Before'), userRow('2', 'After reclaim')])
  assert.equal(chat.attached.value, true)
  assert.equal(calls('session.resume').length, 2)
})

test('a successful idle repair can confirm a prompt hidden by the initial history outage', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  storage.set('hermes-pending-saved', unconfirmed)
  harness.history = async () => {
    throw new Error('initial history outage')
  }
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(chat.uncertainPrompt.value, 'NEVER ACCEPTED')
  harness.history = async () => page([userRow('1', 'NEVER ACCEPTED')])
  t.mock.timers.tick(5_000)
  await drain()
  assert.equal(chat.uncertainPrompt.value, '')
  assert.equal(storage.has('hermes-pending-saved'), false)
  assert.equal(calls('session.resume').length, 1)
})

for (const mode of ['running', 'queued', 'unmatched'] as const) {
  test(`a ${mode} resume judges pending-prompt proof even when history is unavailable`, async (t) => {
    storage.set('hermes-pending-saved', JSON.stringify({ text: 'Go', prompt: 'Go', after: 0 }))
    gateway(() => ({
      ...runtime,
      ...(mode === 'running' ? { running: true, inflight: { user: 'Go' } } : {}),
      ...(mode === 'queued' ? { queued: { user: 'Go' } } : {})
    }))
    harness.history = async () => {
      throw new Error('history unavailable')
    }
    const { chat, dispose } = await mountChat()
    t.after(dispose)
    await drain()
    assert.equal(chat.attached.value, true)
    assert.ok(chat.historyError.value)
    assert.equal(chat.uncertainPrompt.value, mode === 'unmatched' ? 'Go' : '')
    assert.equal(storage.has('hermes-pending-saved'), mode === 'unmatched')
    if (mode === 'unmatched') {
      assert.equal(await chat.sendMessage({ text: 'Do not replace an unconfirmed prompt' }), false)
      assert.equal(calls('prompt.submit').length, 0)
    }
  })
}

test('snapshot proof during a history outage still leaves an in-flight submit to its ACK', async (t) => {
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  let ack = () => {}
  harness.server = (socket, frame) => {
    if (frame.method === 'prompt.submit') {
      ack = () => socket.receive({ id: frame.id, result: {} })
      return undefined
    }
    if (frame.method === 'session.resume') return { ...runtime, running: true, inflight: { user: 'Go' } }
    return {}
  }
  const sending = chat.sendMessage({ text: 'Go' })
  await drain()
  harness.history = async () => {
    throw new Error('history unavailable')
  }
  sockets[0]!.event({ type: 'session.reclaimed', payload: { session_id: 'runtime', stored_session_id: 'saved' } })
  await drain()
  assert.equal(chat.sending.value, true)
  assert.equal(storage.has('hermes-pending-saved'), true)
  assert.equal(chat.uncertainPrompt.value, '')
  ack()
  assert.equal(await sending, true)
  assert.equal(storage.has('hermes-pending-saved'), false)
})

test('a steer reaches the running turn and stays; a refused one is taken back', async (t) => {
  let verdict = 'queued'
  harness.server = (_socket, frame) => {
    if (frame.method === 'client.capabilities') return { declines_not_shown: true }
    if (frame.method === 'session.resume') return runtime
    if (frame.method === 'session.steer') return { status: verdict, text: (frame.params as { text: string }).text }
    return {}
  }
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  // Idle: nothing to steer.
  assert.equal(await chat.steer('too early'), false)
  assert.equal(calls('session.steer').length, 0)
  await chat.sendMessage({ text: 'Go' })
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Working', offset: 0, segment: 0 } })
  assert.equal(await chat.steer('use pnpm'), true)
  assert.deepEqual(calls('session.steer')[0]?.params, { session_id: 'runtime', text: 'use pnpm' })
  const last = chat.messages.value.at(-1)
  assert.equal(last?.role, 'user')
  assert.equal(last?.parts[0]?.type === 'text' && last.parts[0].text, 'use pnpm')
  verdict = 'rejected'
  assert.equal(await chat.steer('too late'), false)
  // The prompt and the accepted steer; the refused one is gone.
  assert.deepEqual(chat.messages.value.filter(message => message.role === 'user').map(message => message.parts[0]?.type === 'text' && message.parts[0].text), ['Go', 'use pnpm'])
})

test('a refused steer does not split streaming text', async (t) => {
  gateway(() => runtime, { 'session.steer': { status: 'rejected' } })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'First ', offset: 0, segment: 0 } })
  assert.equal(await chat.steer('try this'), false)
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'second', offset: 6, segment: 0 } })
  assert.deepEqual(chat.messages.value.filter(message => message.role === 'assistant').flatMap(message => message.parts), [
    { type: 'text', text: 'First second', state: 'streaming' }
  ])
})

test('Stop stays available and a steer accepted after completion is reported', async (t) => {
  let acknowledge = () => {}
  gateway()
  const original = harness.server
  harness.server = (socket, frame) => {
    if (frame.method !== 'session.steer') return original(socket, frame)
    acknowledge = () => socket.receive({ id: frame.id, result: { status: 'queued' } })
    return undefined
  }
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  const steer = chat.steer('try this')
  await drain()
  assert.equal(chat.sending.value, false)
  assert.equal(chat.steering.value, true)
  await chat.stop()
  assert.equal(calls('session.interrupt').length, 1)
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Done' } })
  acknowledge()
  assert.equal(await steer, true)
  assert.match(chat.steerNotices.value[0]?.message ?? '', /accepted.*changed/)
  assert.equal(chat.steerNotices.value[0]?.text, 'try this')
  assert.equal(chat.steering.value, false)
})

test('a steer timeout leaves an unconfirmed notice instead of inviting a retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  gateway()
  const original = harness.server
  harness.server = (socket, frame) => frame.method === 'session.steer' ? undefined : original(socket, frame)
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  const steer = chat.steer('try this')
  await drain()
  t.mock.timers.tick(20_000)
  assert.equal(await steer, true)
  assert.match(chat.steerNotices.value[0]?.message ?? '', /Could not confirm/)
  const second = chat.steer('another steer')
  await drain()
  t.mock.timers.tick(20_000)
  assert.equal(await second, true)
  assert.deepEqual(chat.steerNotices.value.map(notice => notice.text), ['try this', 'another steer'])
  chat.dismissSteerNotice(chat.steerNotices.value[1]!.id)
  assert.deepEqual(chat.steerNotices.value.map(notice => notice.text), ['try this'])
})

test('a repair while a reply runs keeps live rows but not a prompt the page already holds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  gateway()
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Live', offset: 0, segment: 0 } })
  // Reconnect into a running turn whose saved history cannot be read.
  gateway(() => ({ ...runtime, running: true }), {
    'session.active_list': { sessions: [{ id: 'runtime', session_key: 'saved', status: 'working' }] }
  })
  harness.history = async () => {
    throw new Error('offline')
  }
  await chat.retry()
  await drain()
  assert.ok(chat.historyError.value)
  assert.equal(chat.recovering.value, true)
  // The page now holds the stored prompt only: its optimistic copy must not stay beside it.
  harness.history = async () => page([userRow('1', 'Go')])
  t.mock.timers.tick(5_000)
  await drain()
  // The stored prompt replaced its optimistic copy; the live reply bubble is kept.
  assert.deepEqual(chat.messages.value.map(message => message.role), ['user', 'assistant'])
  assert.equal(chat.messages.value[0]?.id, '1')
  assert.equal(chat.messages.value[1]?.parts[0]?.type === 'text' && chat.messages.value[1].parts[0].text, 'Live')
})

test('a repair keeps a partially streamed bubble until the page holds the finished reply', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  gateway()
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Live', offset: 0, segment: 0 } })
  gateway(() => ({ ...runtime, running: true }), {
    'session.active_list': { sessions: [{ id: 'runtime', session_key: 'saved', status: 'working' }] }
  })
  harness.history = async () => {
    throw new Error('offline')
  }
  await chat.retry()
  await drain()
  assert.ok(chat.historyError.value)
  const text = (index: number) => chat.messages.value[index]?.parts[0]?.type === 'text' && chat.messages.value[index]!.parts[0].text
  // Mid-turn the page may already hold a partial copy. It is the same frozen text as the
  // live bubble, so the reader sees it once.
  harness.history = async () => page([userRow('1', 'Go'), assistantRow('2', 'Live')])
  t.mock.timers.tick(5_000)
  await drain()
  assert.deepEqual(chat.messages.value.map(message => message.role), ['user', 'assistant'])
  assert.equal(text(1), 'Live')
  // The turn has ended: the next probe sees an idle runtime and resumes for the final reply.
  gateway(() => runtime, { 'session.active_list': { sessions: [] } })
  harness.history = async () => page([userRow('1', 'Go'), assistantRow('2', 'Live and finished')])
  t.mock.timers.tick(5_000)
  await drain()
  assert.deepEqual(chat.messages.value.map(message => message.role), ['user', 'assistant'])
  assert.equal(text(1), 'Live and finished')
})

test('a repair never matches the live bubble against an earlier reply', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  harness.history = async () => page([userRow('1', 'Sure?'), assistantRow('2', 'Sure, I will check that now.')])
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'again' })
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Sure', offset: 0, segment: 0 } })
  // The first history read of the resume fails, so the chat recovers with its live rows kept.
  gateway(() => ({ ...runtime, running: true }), {
    'session.active_list': { sessions: [{ id: 'runtime', session_key: 'saved', status: 'working' }] }
  })
  harness.history = async () => {
    throw new Error('offline')
  }
  await chat.retry()
  await drain()
  assert.ok(chat.historyError.value, 'the resume keeps the chat attached with its live rows')
  // The page still lacks the new prompt; its earlier reply starts with the live text.
  harness.history = async () => page([userRow('1', 'Sure?'), assistantRow('2', 'Sure, I will check that now.')])
  t.mock.timers.tick(5_000)
  await drain()
  const live = chat.messages.value.filter(message => !isStoredId(message.id))
  assert.deepEqual(live.map(message => [message.role, messageText(message)]), [['user', 'again'], ['assistant', 'Sure']])
})

test('a lost message.complete is settled by the idle heartbeat and history repaired', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let reads = 0
  harness.history = async () => {
    reads++
    return page([userRow('1', 'Go'), assistantRow('2', 'Finished')])
  }
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Finished' } })
  assert.equal(chat.status.value, 'streaming')
  // The agent loop's finally block reports idle even though no terminal event arrived.
  sockets[0]!.event({ type: 'session.info', session_id: 'runtime', payload: { running: false } })
  await drain()
  // The terminal event may still be on its way: nothing settles at once.
  assert.equal(chat.status.value, 'streaming')
  t.mock.timers.tick(2_000)
  await drain()
  assert.equal(chat.status.value, 'ready')
  assert.equal(chat.recovering.value, false)
  // No resume: the runtime is healthy, only saved history needed a repair.
  assert.equal(calls('session.resume').length, 1)
  assert.equal(reads, 2)
  assert.deepEqual(chat.messages.value.map(message => message.id), ['1', '2'])
})

test('an idle heartbeat just before the terminal event keeps the live reply', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Done' } })
  sockets[0]!.event({ type: 'session.info', session_id: 'runtime', payload: { running: false } })
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Done' } })
  t.mock.timers.tick(2_000)
  await drain()
  assert.equal(chat.status.value, 'ready')
  assert.equal(chat.recovering.value, false)
  assert.equal(calls('session.resume').length, 1)
  assert.equal(chat.messages.value.at(-1)?.parts[0]?.type === 'text' && chat.messages.value.at(-1)!.parts[0].text, 'Done')
})

test('a running report cancels the settle deadline an idle report armed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  // The pre-start idle report arms the deadline; admission answers it, so a slow first
  // token must not settle the turn out from under the stream that follows.
  sockets[0]!.event({ type: 'session.info', session_id: 'runtime', payload: { running: false } })
  sockets[0]!.event({ type: 'session.info', session_id: 'runtime', payload: { running: true } })
  t.mock.timers.tick(20_000)
  await drain()
  assert.equal(chat.status.value, 'submitted')
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'message.delta', session_id: 'runtime', payload: { text: 'Working.' } })
  await drain()
  assert.equal(chat.status.value, 'streaming')
})

test('an idle heartbeat before the turn starts does not settle the submit', async (t) => {
  let reads = 0
  harness.history = async () => {
    reads++
    return page()
  }
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  assert.equal(chat.status.value, 'submitted')
  // The backend reports idle until the agent loop spins up; the submit is still pending.
  sockets[0]!.event({ type: 'session.info', session_id: 'runtime', payload: { running: false } })
  await drain()
  assert.equal(chat.status.value, 'submitted')
  assert.equal(reads, 1)
})

test('an idle report inside the pre-start grace still settles the submit past it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let reads = 0
  harness.history = async () => {
    reads++
    return page([userRow('1', 'Go'), assistantRow('2', 'Finished')])
  }
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  assert.equal(chat.status.value, 'submitted')
  // The only idle report this turn gets: the first event never arrives.
  sockets[0]!.event({ type: 'session.info', session_id: 'runtime', payload: { running: false } })
  await drain()
  t.mock.timers.tick(2_000)
  await drain()
  assert.equal(chat.status.value, 'submitted')
  t.mock.timers.tick(13_000)
  await drain()
  assert.equal(chat.status.value, 'ready')
  assert.equal(calls('session.resume').length, 1)
  assert.equal(reads, 2)
})

test('stopping the chat clears the lost-turn deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { chat, enabled, dispose } = await mountToggleChat()
  t.after(dispose)
  await drain()
  await chat.sendMessage({ text: 'Go' })
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'session.info', session_id: 'runtime', payload: { running: false } })
  await drain()
  enabled.value = false
  await drain()
  t.mock.timers.tick(2_000)
  await drain()
  // The mock toggle parks the rows without settling them: no stale deadline may settle them.
  assert.equal(chat.status.value, 'streaming')
})

test('a failed resume retries attach on its own while the socket stays up', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let fail = true
  gateway((socket, id) => {
    if (!fail) return runtime
    queueMicrotask(() => socket.receive({ id, error: { code: -32000, message: 'resume failed' } }))
    return undefined
  })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  assert.equal(chat.attached.value, false)
  assert.equal(chat.reconnecting.value, true)
  const initial = calls('session.resume').length
  t.mock.timers.tick(1_000)
  await drain()
  assert.equal(calls('session.resume').length, initial + 1)
  fail = false
  t.mock.timers.tick(2_000)
  await drain()
  assert.equal(calls('session.resume').length, initial + 2)
  assert.equal(chat.attached.value, true)
  assert.equal(chat.ready.value, true)
  assert.equal(chat.reconnecting.value, false)
  assert.equal(sockets.length, 1)
})

test('attach retries stop after the ladder and keep the manual Retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  gateway((socket, id) => {
    queueMicrotask(() => socket.receive({ id, error: { code: -32000, message: 'resume failed' } }))
    return undefined
  })
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  const initial = calls('session.resume').length
  assert.ok(initial >= 1)
  for (const delay of [1_000, 2_000, 4_000, 8_000]) {
    t.mock.timers.tick(delay)
    await drain()
  }
  assert.equal(calls('session.resume').length, initial + 4)
  t.mock.timers.tick(60_000)
  await drain()
  assert.equal(calls('session.resume').length, initial + 4)
  assert.equal(chat.attached.value, false)
  assert.equal(chat.reconnecting.value, true)
  assert.match(chat.error.value?.message ?? '', /resume failed/)
})

test('a failed turn clears its approval and clarify cards', async (t) => {
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.receive(approval('mine', 'runtime'))
  sockets[0]!.receive({ id: 'question', method: 'clarify', params: { session_id: 'runtime', questions: [{ qid: 'q1', question: 'Which?' }] } })
  await drain()
  assert.equal(chat.controls.value.length, 2)
  sockets[0]!.event({ type: 'error', session_id: 'runtime', payload: { message: 'provider failed' } })
  await drain()
  assert.deepEqual(chat.controls.value, [])
  assert.equal(chat.status.value, 'error')
  assert.equal(chat.error.value?.message, 'provider failed')
})

test('a completion keeps approvals that outlive the turn', async (t) => {
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  sockets[0]!.receive({ id: 'folder', method: 'approval', params: { session_id: 'runtime', kind: 'access', path: '/srv/data' } })
  sockets[0]!.receive({ id: 'site', method: 'approval', params: { session_id: 'runtime', kind: 'network', host: 'example.com' } })
  sockets[0]!.receive(approval('command', 'runtime'))
  await drain()
  assert.equal(chat.controls.value.length, 3)
  await chat.sendMessage({ text: 'Go' })
  sockets[0]!.event({ type: 'message.start', session_id: 'runtime', payload: {} })
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Done' } })
  await drain()
  assert.deepEqual(chat.controls.value.map(control => control.id), ['folder', 'site'])
})

test('a replayed frame from the runtime a reconnect replaced is buffered while hydrating', async (t) => {
  const { chat, dispose } = await mountChat()
  t.after(dispose)
  await drain()
  let answer = () => {}
  let first = true
  gateway((socket, id) => {
    if (!first) return { session_id: 'replacement', info: {} }
    first = false
    answer = () => socket.receive({ id, result: { session_id: 'replacement', info: {} } })
    return undefined
  })
  sockets[0]!.event({ type: 'session.reclaimed', payload: { session_id: 'runtime', stored_session_id: 'saved' } })
  await drain()
  assert.equal(calls('session.resume').length, 2)
  // The replay is keyed by the runtime the reconnect replaced, not the one being resumed.
  sockets[0]!.event({ type: 'message.complete', session_id: 'runtime', payload: { text: 'Old runtime final' } })
  assert.equal(chat.recovering.value, true)
  answer()
  await drain()
  assert.equal(chat.ready.value, true)
  assert.deepEqual(chat.unsavedReplies.value.map(reply => reply.text), ['Old runtime final'])
})
