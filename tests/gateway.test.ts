import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JsonRpcRequestChannel } from '../third_party/hermes/json-rpc-channel.ts'
import { gatewayAuthenticator } from '../server/utils/gateway-auth.ts'
import { gatewayRequest } from '../server/utils/gateway-policy.ts'
import { hostAllowed, originAllowed } from '../server/utils/host.ts'
import { applyGatewayEvent, reopenRunningCalls, resumeTurn, transcriptState } from '../shared/gateway-transcript.ts'

test('Desktop channel advertises interactive requests and correlates RPC replies', async () => {
  const sent: Record<string, unknown>[] = []
  const channel = new JsonRpcRequestChannel({ heartbeatIntervalMs: 0 })
  channel.attach({ send: text => sent.push(JSON.parse(text)) })
  channel.handleFrame(JSON.stringify({ method: 'event', params: { type: 'gateway.ready', payload: {} } }))
  assert.equal(sent[0]?.method, 'client.capabilities')
  channel.handleFrame(JSON.stringify({ id: sent[0]?.id, result: { server_requests: true } }))
  const call = channel.request('session.resume', { session_id: 'saved' })
  channel.handleFrame(JSON.stringify({ id: sent[1]?.id, result: { session_id: 'runtime' } }))
  assert.deepEqual(await call, { session_id: 'runtime' })
  channel.detach(new Error('closed'))
})

test('Desktop channel replays questions and sends only one answer', async () => {
  const sent: Record<string, unknown>[] = []
  const channel = new JsonRpcRequestChannel()
  channel.attach({ send: text => sent.push(JSON.parse(text)) })
  channel.onRequest((request) => {
    assert.equal(request.replayed, true)
    request.respond({ choice: 'once' })
    request.respond({ choice: 'deny' })
  })
  const call = channel.request('session.resume')
  channel.handleFrame(JSON.stringify({ id: sent[0]?.id, result: { open_requests: [{ id: 'q1', method: 'approval', params: { session_id: 'runtime' } }] } }))
  await call
  assert.equal(sent.filter(frame => frame.id === 'q1').length, 1)
  channel.detach(new Error('closed'))
})

test('Desktop channel rejects outstanding calls on detach instead of resubmitting', async () => {
  const channel = new JsonRpcRequestChannel()
  channel.attach({ send: () => {} })
  const call = channel.request('prompt.submit', {}, 0)
  channel.detach(new Error('disconnected'))
  await assert.rejects(call, /disconnected/)
})

test('gateway proxy enforces same-origin, expected host and a closed RPC surface', () => {
  assert.equal(originAllowed(new Headers({ host: 'localhost:3010', origin: 'http://localhost:3010' }), ''), true)
  assert.equal(originAllowed(new Headers({ host: '127.0.0.1:3010', origin: 'http://127.0.0.1:3010' }), ''), true)
  assert.equal(originAllowed(new Headers({ host: 'pwa.test', origin: 'https://pwa.test' }), ''), false)
  assert.equal(originAllowed(new Headers({ host: 'pwa.test', origin: 'https://pwa.test' }), 'pwa.test'), true)
  assert.equal(originAllowed(new Headers({ host: 'pwa.test:8443', origin: 'https://pwa.test:8443' }), 'pwa.test:8443'), true)
  assert.equal(originAllowed(new Headers({ host: 'pwa.test:8443', origin: 'https://pwa.test:8443' }), 'other.test'), false)
  assert.equal(originAllowed(new Headers({ host: 'pwa.test', origin: 'https://attacker.test' }), 'pwa.test'), false)
  assert.equal(originAllowed(new Headers({ host: 'pwa.test' }), ''), false)
  // The HTTP guard and the upgrade share one rule, so a listed host means the same thing.
  assert.equal(hostAllowed(new Headers({ host: 'pwa.test:8443' }), 'pwa.test'), true)
  assert.equal(hostAllowed(new Headers({ host: 'pwa.test:8443' }), ''), false)
  assert.equal(hostAllowed(new Headers({ host: 'localhost:3010' }), ''), true)
  // A proxy that appends the default port must not 403 the upgrade.
  assert.equal(originAllowed(new Headers({ host: 'pwa.test:443', origin: 'https://pwa.test' }), 'pwa.test'), true)
  // Userinfo in Host is never loopback.
  assert.equal(hostAllowed(new Headers({ host: 'evil@localhost:3010' }), ''), false)
  const frame = { jsonrpc: '2.0', id: '1', method: 'prompt.submit', params: { session_id: 'runtime', text: 'hello' } }
  assert.equal(gatewayRequest(frame).method, 'prompt.submit')
  assert.throws(() => gatewayRequest({ ...frame, method: 'shell.exec' }))
  assert.throws(() => gatewayRequest({ ...frame, params: { ...frame.params, profile: 'another-profile' } }))
  assert.throws(() => gatewayRequest({ ...frame, params: { ...frame.params, submission_id: 'newer-backend-only' } }))
  assert.throws(() => gatewayRequest({ ...frame, params: { ...frame.params, text: '   ' } }))
  // clarify answers: a string, a JSON array string (multi-select) or null ("none of these").
  const clarify = (answer: unknown) => gatewayRequest({ jsonrpc: '2.0', id: '2', method: 'clarify.lock', params: { request_id: 'r1', question_id: 'q1', answer } })
  assert.equal(clarify('staging').method, 'clarify.lock')
  assert.equal(clarify('["tests","docs"]').method, 'clarify.lock')
  assert.equal(clarify(null).method, 'clarify.lock')
  assert.throws(() => clarify(42))
})

test('dashboard credentials stay in login; fresh tickets use the session cookie', async () => {
  let logins = 0
  let tickets = 0
  const authenticate = gatewayAuthenticator({
    baseUrl: 'https://dashboard.test', username: 'operator', password: 'test-only-password',
    fetch: async (input, init) => {
      if (String(input).endsWith('/auth/password-login')) {
        logins++
        assert.equal(JSON.parse(String(init?.body)).password, 'test-only-password')
        return new Response('{}', { headers: { 'Set-Cookie': 'session=test-cookie; HttpOnly; Secure' } })
      }
      tickets++
      assert.equal(new Headers(init?.headers).get('Cookie'), 'session=test-cookie')
      assert.equal(String(init?.body).includes('test-only-password'), false)
      return Response.json({ ticket: `one-use-${tickets}` })
    }
  })
  const urls = await Promise.all([authenticate(), authenticate()])
  assert.equal(logins, 1)
  assert.equal(tickets, 2)
  assert.notEqual(urls[0], urls[1])
  assert.equal(new URL(urls[0]!).protocol, 'wss:')
})

test('expired dashboard sessions reauthenticate once; errors never contain credentials', async () => {
  let loginCount = 0
  let ticketCount = 0
  const authenticate = gatewayAuthenticator({
    baseUrl: 'https://dashboard.test', username: 'operator', password: 'test-only-password',
    fetch: async (input) => {
      if (String(input).endsWith('/auth/password-login')) {
        loginCount++
        return new Response('{}', { headers: { 'Set-Cookie': 'session=valid; HttpOnly' } })
      }
      ticketCount++
      return ticketCount === 1 ? new Response('', { status: 401 }) : Response.json({ ticket: 'fresh' })
    }
  })
  await authenticate()
  assert.equal(loginCount, 2)
  const failed = gatewayAuthenticator({ baseUrl: 'https://dashboard.test', username: 'operator', password: 'test-only-password', fetch: async () => new Response('secret error body', { status: 401 }) })
  await assert.rejects(failed, error => error instanceof Error && error.message === 'Dashboard login failed (401)')
})

test('tool lifecycle preserves text order and repeated IDs belong to their own turn', () => {
  let state = transcriptState()
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Checking.' } })
  state = applyGatewayEvent(state, { type: 'tool.start', payload: { tool_id: 'call_0', name: 'web_search', context: 'Find docs' } })
  state = applyGatewayEvent(state, { type: 'tool.complete', payload: { tool_id: 'call_0', name: 'web_search', result: 'Found docs' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Answer.', status: 'complete' } })
  assert.deepEqual(state.messages[0]?.parts.map(part => part.type), ['text', 'data-tool', 'text'])
  state = applyGatewayEvent(state, { type: 'tool.start', payload: { tool_id: 'call_0', name: 'web_search' } })
  assert.equal(state.messages.length, 2)
  const old = state.messages[0]?.parts[1]
  assert.equal(old?.type === 'data-tool' && old.data.state, 'completed')
})

test('stream offsets deduplicate replay and final text replaces only the live final segment', () => {
  let state = transcriptState()
  const delta = { type: 'message.delta' as const, payload: { text: 'Hello', offset: 0, segment: 0 } }
  state = applyGatewayEvent(state, delta)
  state = applyGatewayEvent(state, delta)
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Hello!', status: 'complete' } })
  assert.deepEqual(state.messages[0]?.parts, [{ type: 'text', text: 'Hello!', state: 'done' }])
})

test('turn completion does not invent a successful result for unfinished tools', () => {
  let state = applyGatewayEvent(transcriptState(), { type: 'tool.start', payload: { tool_id: '1', name: 'terminal' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { status: 'interrupted' } })
  const part = state.messages[0]?.parts[0]
  assert.equal(part?.type === 'data-tool' && part.data.state, 'interrupted')
  assert.equal(part?.type === 'data-tool' && Object.hasOwn(part.data, 'output'), false)
})

test('answer text ends the live thought, so the chain stops saying Thinking', () => {
  let state = applyGatewayEvent(transcriptState(), { type: 'reasoning.delta', payload: { text: 'Hmm.' } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Answer' } })
  assert.deepEqual(state.messages[0]?.parts.map(part => 'state' in part && part.state), ['done', 'streaming'])
})

test('a gateway error settles running tools and streaming parts', () => {
  let state = applyGatewayEvent(transcriptState(), { type: 'message.delta', payload: { text: 'Working' } })
  state = applyGatewayEvent(state, { type: 'tool.start', payload: { tool_id: '1', name: 'terminal' } })
  state = applyGatewayEvent(state, { type: 'error', payload: { message: 'boom' } })
  const [text, tool] = state.messages[0]!.parts
  assert.equal(text?.type === 'text' && text.state, 'done')
  assert.equal(tool?.type === 'data-tool' && tool.data.state, 'unavailable')
})

test('a textless complete for a turn never seen does not open an empty bubble', () => {
  const state = applyGatewayEvent(transcriptState(), { type: 'message.complete', payload: { status: 'interrupted' } })
  assert.equal(state.messages.length, 0)
  assert.equal(state.status, 'ready')
})

test('a null delta is a segment boundary', () => {
  let state = applyGatewayEvent(transcriptState(), { type: 'message.delta', payload: { text: 'One' } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: null } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Two' } })
  assert.deepEqual(state.messages[0]?.parts.map(part => part.type === 'text' && part.text), ['One', 'Two'])
})

test('a reattached turn finishes its stored running call instead of duplicating it', () => {
  const stored = reopenRunningCalls([
    { id: '1', role: 'user', parts: [{ type: 'text', text: 'Go' }] },
    { id: '2', role: 'assistant', parts: [{ type: 'data-tool', data: { callId: 'c1', name: 'terminal', label: 'terminal', state: 'unavailable' } }] }
  ])
  const call = stored[1]!.parts[0]
  assert.equal(call?.type === 'data-tool' && call.data.state, 'running')
  let state = applyGatewayEvent(transcriptState(stored), { type: 'message.start' })
  state = applyGatewayEvent(state, { type: 'tool.complete', payload: { tool_id: 'c1', name: 'terminal', result: 'one' } })
  const tools = state.messages.flatMap(message => message.parts.filter(part => part.type === 'data-tool'))
  assert.equal(tools.length, 1)
  assert.equal(tools[0]?.type === 'data-tool' && tools[0].data.state, 'completed')
})

const texts = (state: ReturnType<typeof transcriptState>) => state.messages.flatMap(message => message.parts.flatMap(part => part.type === 'text' ? [`${message.role}:${part.text}`] : []))

test('resuming a running turn does not repeat its stored prompt or commentary', () => {
  // Hermes stores the prompt at submit and each finished row as it goes; the snapshot's
  // assistant text accumulates the whole turn.
  const state = resumeTurn(transcriptState([
    { id: '1', role: 'user', parts: [{ type: 'text', text: 'Check the logs' }] },
    { id: '2', role: 'assistant', parts: [
      { type: 'text', text: 'Looking at the logs first.', state: 'done' },
      { type: 'data-tool', data: { callId: 'c1', name: 'terminal', label: 'terminal', state: 'unavailable' } }
    ] }
  ]), 'runtime', { user: 'Check the logs', assistant: 'Looking at the logs first.The error is in' })
  assert.deepEqual(texts(state), ['user:Check the logs', 'assistant:Looking at the logs first.', 'assistant:The error is in'])
  const call = state.messages[1]!.parts[1]
  assert.equal(call?.type === 'data-tool' && call.data.state, 'running')
  assert.equal(state.status, 'streaming')
})

test('resuming a turn whose prompt history lacks adds it once', () => {
  const state = resumeTurn(transcriptState([
    { id: '1', role: 'user', parts: [{ type: 'text', text: 'Earlier' }] },
    { id: '2', role: 'assistant', parts: [{ type: 'text', text: 'Answer', state: 'done' }] }
  ]), 'runtime', { user: 'Next', assistant: 'Answer' })
  assert.deepEqual(texts(state), ['user:Earlier', 'assistant:Answer', 'user:Next', 'assistant:Answer'])
})

test('frames buffered while history loaded do not repeat rows it already stored', () => {
  // The turn finished during the history fetch: its call and final row are stored.
  let state = resumeTurn(transcriptState([
    { id: '1', role: 'user', parts: [{ type: 'text', text: 'Go' }] },
    { id: '2', role: 'assistant', parts: [{ type: 'data-tool', data: { callId: 'c1', name: 'terminal', label: 'terminal', state: 'unavailable' } }] },
    { id: '4', role: 'assistant', parts: [{ type: 'text', text: 'Done.', state: 'done' }] }
  ]), 'runtime', { user: 'Go', assistant: 'Done.' })
  state = applyGatewayEvent(state, { type: 'tool.start', session_id: 'runtime', payload: { tool_id: 'c1', name: 'terminal' } })
  state = applyGatewayEvent(state, { type: 'message.complete', session_id: 'runtime', payload: { text: 'Done.' } })
  assert.deepEqual(texts(state), ['user:Go', 'assistant:Done.'])
  assert.equal(state.messages.flatMap(message => message.parts.filter(part => part.type === 'data-tool')).length, 1)
  assert.equal(state.status, 'ready')
})

test('the final text of a resumed segment replaces the snapshot and the deltas after it', () => {
  const resumed = resumeTurn(transcriptState([
    { id: '1', role: 'user', parts: [{ type: 'text', text: 'Go' }] }
  ]), 'runtime', { user: 'Go', assistant: 'The error is in' })
  const streamed = applyGatewayEvent(resumed, { type: 'message.delta', session_id: 'runtime', payload: { text: ' the config.', offset: 15, segment: 0 } })
  for (const state of [resumed, streamed]) {
    const done = applyGatewayEvent(state, { type: 'message.complete', session_id: 'runtime', payload: { text: 'The error is in the config.' } })
    assert.deepEqual(texts(done), ['user:Go', 'assistant:The error is in the config.'])
  }
  // A tool after the snapshot ends that segment: the final text is a segment of its own.
  let tooled = applyGatewayEvent(resumed, { type: 'tool.start', session_id: 'runtime', payload: { tool_id: 'c9', name: 'terminal' } })
  tooled = applyGatewayEvent(tooled, { type: 'message.complete', session_id: 'runtime', payload: { text: 'Fixed.' } })
  assert.deepEqual(texts(tooled), ['user:Go', 'assistant:The error is in', 'assistant:Fixed.'])
})

test('without a stored or live prompt, resume does not cut the snapshot against older turns', () => {
  const state = resumeTurn(transcriptState([
    { id: '2', role: 'assistant', parts: [{ type: 'text', text: 'OK', state: 'done' }] }
  ]), 'runtime', { assistant: 'OK, checking' })
  assert.deepEqual(texts(state), ['assistant:OK', 'assistant:OK, checking'])
})

test('a final text the live turn never streamed is still shown', () => {
  let state = applyGatewayEvent(transcriptState([{ id: 'local-1', role: 'user', parts: [{ type: 'text', text: 'Go' }] }]), { type: 'message.start' })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Done.' } })
  assert.deepEqual(texts(state), ['user:Go', 'assistant:Done.'])
})
