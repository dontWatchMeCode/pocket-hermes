import assert from 'node:assert/strict'
import { test } from 'node:test'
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

test('activity overrides are removed, not left to shadow the poll', () => {
  let local = withActivity({}, 'a', 'working')
  local = withActivity(local, 'b', 'working')
  assert.equal(mergeActivity({ a: 'idle', b: 'idle' }, local).a, 'working')
  local = withActivity(local, 'a', null)
  assert.equal(mergeActivity({ a: 'idle', b: 'idle' }, local).a, 'idle')
  local = withActivity(local, 'b', null)
  assert.deepEqual(mergeActivity({ a: 'idle', b: 'idle' }, local), { a: 'idle', b: 'idle' })
})
