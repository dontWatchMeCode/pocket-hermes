import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RECONNECT_STABLE_OPEN_MS } from '../third_party/hermes/reconnect-backoff.ts'
import { nextAttemptCount } from '../shared/reconnect.ts'
import { mockApproval, mockLongTranscript, mockMessages, mockQuestion, mockRunning } from '../app/utils/mock-chat.ts'
import { applyGatewayEvent, transcriptState } from '../shared/gateway-transcript.ts'
import { randomId } from '../shared/ids.ts'
import { mergeActivity, withActivity } from '../shared/activity.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

test('idempotency keys stay UUIDs without crypto.randomUUID (insecure origin)', async () => {
  const original = globalThis.crypto
  try {
    // `randomUUID` is SecureContext-only; the tailnet deployment is plain http.
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: original.getRandomValues.bind(original) } })
    for (let index = 0; index < 5; index++) assert.match(randomId(), UUID)
  } finally {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: original })
  }
})

test('text after a tool row in the same segment appends instead of reporting a gap', () => {
  let state = transcriptState()
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Checking.', offset: 0, segment: 0 } })
  state = applyGatewayEvent(state, { type: 'tool.start', payload: { tool_id: 'call_0', name: 'terminal' } })
  // Same segment continues; the offset counts the segment, not the last part.
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Done.', offset: 9, segment: 0 } })
  assert.equal(state.error, '')
  const parts = state.messages[0]!.parts
  assert.deepEqual(parts.map(part => part.type), ['text', 'data-tool', 'text'])
  assert.equal(parts[2]?.type === 'text' && parts[2].text, 'Done.')
})

test('a real gap is reported and survives the turn ending without its own error', () => {
  let state = applyGatewayEvent(transcriptState(), { type: 'message.delta', payload: { text: 'abc', offset: 0, segment: 0 } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'xyz', offset: 40, segment: 0 } })
  assert.match(state.error, /segment was missed/)
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: '', status: 'complete' } })
  assert.match(state.error, /segment was missed/)
})

test('resume snapshot is sealed so the next delta does not slice its head', () => {
  let state = applyGatewayEvent(transcriptState(), { type: 'message.delta', payload: { text: 'partial' } })
  state = { ...state, sealed: true }
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'more', offset: 7, segment: 0 } })
  const parts = state.messages[0]!.parts
  assert.equal(parts.length, 2)
  assert.equal(parts[1]?.type === 'text' && parts[1].text, 'more')
})

test('interim commentary then a new segment starts its own part without dropping text', () => {
  let state = applyGatewayEvent(transcriptState(), { type: 'message.delta', payload: { text: 'Thinking...', offset: 0, segment: 0 } })
  state = applyGatewayEvent(state, { type: 'message.interim', payload: { text: 'Thinking...', already_streamed: true } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Here', offset: 0, segment: 1 } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: ' is', offset: 4, segment: 1 } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: ' it', offset: 7, segment: 1 } })
  assert.equal(state.error, '')
  const texts = state.messages[0]!.parts.flatMap(part => part.type === 'text' ? [part.text] : [])
  assert.deepEqual(texts, ['Thinking...', 'Here is it'])
})

test('resume snapshot at a later segment is not treated as that segment prefix', () => {
  let state = applyGatewayEvent(transcriptState(), { type: 'message.delta', payload: { text: 'x'.repeat(300) } })
  state = { ...state, sealed: true }
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'abc', offset: 300, segment: 2 } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'def', offset: 303, segment: 2 } })
  assert.equal(state.error, '')
  const texts = state.messages[0]!.parts.flatMap(part => part.type === 'text' ? [part.text] : [])
  assert.equal(texts.at(-1), 'abcdef')
})

test('reconnect ladder climbs for a socket that dies immediately and resets once stable', () => {
  const now = 1_000_000
  // Dial 1 opens and the proxy drops it 40 ms later: the ladder must still climb.
  let attempts = nextAttemptCount(0, now, now + 40, RECONNECT_STABLE_OPEN_MS)
  assert.equal(attempts, 1)
  attempts = nextAttemptCount(attempts, now + 1000, now + 1040, RECONNECT_STABLE_OPEN_MS)
  assert.equal(attempts, 2)
  attempts = nextAttemptCount(attempts, now + 2000, now + 2040, RECONNECT_STABLE_OPEN_MS)
  assert.equal(attempts, 3)
  // A socket that stayed up resets it, so the next drop starts the ladder over.
  assert.equal(nextAttemptCount(attempts, now, now + RECONNECT_STABLE_OPEN_MS, RECONNECT_STABLE_OPEN_MS), 0)
})

test('after a reconnect, a re-delivered chunk is not applied twice', () => {
  let state = applyGatewayEvent(transcriptState(), { type: 'message.delta', payload: { text: 'Hello', offset: 0, segment: 0 } })
  // The replay ring re-sends the same frame once the socket is back.
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Hello', offset: 0, segment: 0 } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: ' world', offset: 5, segment: 0 } })
  const text = state.messages[0]!.parts[0]
  assert.equal(text?.type === 'text' && text.text, 'Hello world')
  assert.equal(state.error, '')
})

test('mock fixtures stay the shape the chat expects', () => {
  const base = mockMessages()
  const running = mockRunning()
  // The running turn is appended, so follow-scroll can be judged under real history.
  assert.equal(running.length, base.length + 2)
  const last = running.at(-1)!
  assert.equal(last.role, 'assistant')
  assert.equal(last.parts.filter(part => part.type === 'data-tool' && part.data.state === 'running').length, 1)
  assert.ok(last.parts.some(part => part.type === 'text' && part.state === 'streaming'))
  // Enough turns to scroll, and every one carries a tool row.
  const long = mockLongTranscript()
  assert.ok(long.length >= 20)
  assert.ok(long.every(message => message.parts.length > 0))
  // Approval choices must match what the card renders.
  const approval = mockApproval()
  assert.deepEqual(approval.params.choices, ['once', 'session', 'always', 'deny'])
  const question = mockQuestion()
  const questions = question.params.questions as { qid: string, multi_select?: boolean }[]
  assert.equal(questions.length, 3)
  assert.equal(questions.filter(item => item.multi_select).length, 1)
})

test('activity overrides are removed, not left to shadow the poll', () => {
  let local = withActivity({}, 'a', 'working')
  local = withActivity(local, 'b', 'working')
  assert.equal(mergeActivity({ a: 'idle', b: 'idle' }, local).a, 'working')
  local = withActivity(local, 'a', null)
  assert.equal(mergeActivity({ a: 'idle', b: 'idle' }, local).a, 'idle')
  local = withActivity(local, 'b', null)
  assert.deepEqual(mergeActivity({ a: 'idle', b: 'idle' }, local), { a: 'idle', b: 'idle' })
})

test('an empty delta after completion does not open a stray assistant bubble', () => {
  let state = applyGatewayEvent(transcriptState(), { type: 'message.start', session_id: 's' })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'hi', offset: 0, segment: 0 } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: '', status: 'complete' } })
  const before = state.messages.length
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: '', offset: 0, segment: 1 } })
  assert.equal(state.messages.length, before)
})
