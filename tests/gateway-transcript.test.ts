import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatMessage } from '../shared/chat.ts'
import { applyGatewayEvent, steerTurn, transcriptState, type TranscriptState } from '../shared/gateway-transcript.ts'

const prompt: ChatMessage = { id: 'local-1', role: 'user', parts: [{ type: 'text', text: 'Go' }] }

const texts = (state: TranscriptState) => state.messages.flatMap(message => message.parts.flatMap(part =>
  part.type === 'text' ? [part.text] : []))
const replyParts = (state: TranscriptState) => state.messages.at(-1)!.parts

test('a completion matching its sealed interim keeps one part', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.start', payload: {} })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Here it is.' } })
  state = applyGatewayEvent(state, { type: 'message.interim', payload: { text: 'Here it is.', already_streamed: true } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Here it is.', status: 'complete' } })
  assert.deepEqual(texts(state), ['Go', 'Here it is.'])
  assert.equal(replyParts(state).length, 1)
  assert.equal(state.messages.at(-1)?.parts[0]?.type === 'text' && state.messages.at(-1)?.parts[0].state, 'done')
  assert.equal(state.status, 'ready')
})

test('a final that extends the sealed interim replaces it instead of repeating it', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Checking' } })
  state = applyGatewayEvent(state, { type: 'message.interim', payload: { text: 'Checking', already_streamed: true } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Checking the build.', status: 'complete' } })
  assert.deepEqual(texts(state), ['Go', 'Checking the build.'])
  assert.equal(replyParts(state).length, 1)
})

test('a reused response already on screen is not added or replaced', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'First.' } })
  state = applyGatewayEvent(state, { type: 'message.interim', payload: { text: 'First.', already_streamed: true } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Second.' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'First.', response_reused: true } })
  assert.deepEqual(texts(state), ['Go', 'First.', 'Second.'])
})

test('a reused response the bubble never received is still painted', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.start', payload: {} })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Reconnected final.', response_reused: true } })
  assert.deepEqual(texts(state), ['Go', 'Reconnected final.'])
})

test('an interrupted buffer extends what is shown, never shortens it', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Working on' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Working on the build.', status: 'interrupted' } })
  assert.deepEqual(texts(state), ['Go', 'Working on the build.'])
  assert.equal(replyParts(state).length, 1)

  let short = transcriptState([prompt])
  short = applyGatewayEvent(short, { type: 'message.delta', payload: { text: 'Working on the build.' } })
  short = applyGatewayEvent(short, { type: 'message.complete', payload: { text: 'Working on', status: 'interrupted' } })
  assert.deepEqual(texts(short), ['Go', 'Working on the build.'])
})

test('an interrupted buffer with nothing painted opens its own bubble', () => {
  const state = applyGatewayEvent(transcriptState([prompt]), {
    type: 'message.complete', payload: { text: 'Stopped reply.', status: 'interrupted' }
  })
  assert.deepEqual(texts(state), ['Go', 'Stopped reply.'])
  assert.equal(state.status, 'ready')
})

test('a partial failure keeps its retained buffer instead of being treated as an error string', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Half' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { status: 'error', partial: true, text: 'Half a reply, kept.' } })
  assert.deepEqual(texts(state), ['Go', 'Half a reply, kept.'])
  assert.equal(state.status, 'error')
})

test('a failed turn surfaces its text as the error, not as a reply bubble', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Working' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { status: 'error', text: 'Provider exploded' } })
  assert.deepEqual(texts(state), ['Go', 'Working'])
  assert.equal(state.error, 'Provider exploded')
  assert.equal(state.status, 'error')

  let named = transcriptState([prompt])
  named = applyGatewayEvent(named, { type: 'message.complete', payload: { status: 'error', text: 'Provider exploded', error: 'Real failure' } })
  assert.deepEqual(texts(named), ['Go'])
  assert.equal(named.error, 'Real failure')
})

test('thinking deltas stay out of the reasoning transcript', () => {
  let state = applyGatewayEvent(transcriptState(), { type: 'thinking.delta', payload: { text: 'Reading files…' } })
  assert.equal(state.status, 'streaming')
  assert.equal(state.messages.length, 0)
  state = applyGatewayEvent(state, { type: 'reasoning.delta', payload: { text: 'Hmm.' } })
  assert.equal(state.messages[0]?.parts[0]?.type, 'reasoning')
  state = applyGatewayEvent(state, { type: 'reasoning.available', payload: { text: ' Deduced.' } })
  assert.equal(state.messages[0]?.parts[0]?.type === 'reasoning' && state.messages[0].parts[0].text, 'Hmm. Deduced.')
})

test('a re-delivered interim with identical text is not appended twice', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Let me check.' } })
  state = applyGatewayEvent(state, { type: 'message.interim', payload: { text: 'Let me check.', already_streamed: true } })
  state = applyGatewayEvent(state, { type: 'message.interim', payload: { text: 'Let me check.', already_streamed: false } })
  assert.deepEqual(texts(state), ['Go', 'Let me check.'])

  state = applyGatewayEvent(state, { type: 'message.interim', payload: { text: 'A new segment.', already_streamed: false } })
  assert.deepEqual(texts(state), ['Go', 'Let me check.', 'A new segment.'])
})

test('a distinct final after an interim still appends', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Checking.' } })
  state = applyGatewayEvent(state, { type: 'message.interim', payload: { text: 'Checking.', already_streamed: true } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'All done.', status: 'complete' } })
  assert.deepEqual(texts(state), ['Go', 'Checking.', 'All done.'])
})

test('a cumulative final already shown across a tool row is not painted twice', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Let me check.' } })
  state = applyGatewayEvent(state, { type: 'tool.start', payload: { tool_id: 'c1', name: 'terminal' } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Done.' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Let me check.Done.', status: 'complete' } })
  assert.deepEqual(texts(state), ['Go', 'Let me check.', 'Done.'])
})

test('a completion after a steer does not repeat the reply above it', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Done.' } })
  state = steerTurn(state, 'k', 'also docs')
  const equal = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Done.' } })
  assert.deepEqual(texts(equal), ['Go', 'Done.', 'also docs'])

  const extended = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Done. And filed.', status: 'interrupted' } })
  assert.deepEqual(texts(extended), ['Go', 'Done. And filed.', 'also docs'])
})

test('a completion restates a segment a steer split only once', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Part one.' } })
  state = steerTurn(state, 'k', 'also docs')
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: ' Part two.' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Part one. Part two.' } })
  assert.deepEqual(texts(state).map(text => text.trim()), ['Go', 'Part one.', 'also docs', 'Part two.'])
  assert.equal(state.status, 'ready')
})

test('without a steer the whole segment lands in its one bubble', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Part one.' } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: ' Part two.' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Part one. Part two.' } })
  assert.deepEqual(texts(state), ['Go', 'Part one. Part two.'])
})

test('a remainder that does not continue the text below a steer is still written, never dropped', () => {
  let state = applyGatewayEvent(transcriptState([{ id: '1', role: 'user', parts: [{ type: 'text', text: 'Go' }] }]), { type: 'message.delta', session_id: 's', payload: { text: 'Part one.' } })
  state = steerTurn(state, 'k', 'also docs')
  state = applyGatewayEvent(state, { type: 'message.delta', session_id: 's', payload: { text: 'Checking.' } })
  state = applyGatewayEvent(state, { type: 'message.interim', session_id: 's', payload: { text: 'Checking.', already_streamed: true } })
  state = applyGatewayEvent(state, { type: 'message.delta', session_id: 's', payload: { text: 'Done.' } })
  state = applyGatewayEvent(state, { type: 'message.complete', session_id: 's', payload: { text: 'Part one. Done. And filed.' } })
  const shown = state.messages.flatMap(message => message.parts.flatMap(part => part.type === 'text' ? [part.text] : [])).join(' ')
  assert.match(shown, /And filed\./)
  assert.equal(shown.match(/Part one\./g)?.length, 1, shown)
})

test('a cumulative final with separators does not repaint the pre-tool commentary', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Let me check.' } })
  state = applyGatewayEvent(state, { type: 'tool.start', payload: { tool_id: 'c1', name: 'terminal' } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Done.' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Let me check. Done.', status: 'complete' } })
  assert.deepEqual(texts(state), ['Go', 'Let me check.', 'Done.'])
})

test('a final that stops at the pre-tool text drops the streamed post-call draft', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Let me check.' } })
  state = applyGatewayEvent(state, { type: 'tool.start', payload: { tool_id: 'c1', name: 'terminal' } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Draft.' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Let me check.', status: 'complete' } })
  assert.deepEqual(texts(state), ['Go', 'Let me check.'])
  assert.equal(state.messages.at(-1)?.parts.some(part => part.type === 'data-tool'), true)
})

test('a cumulative final after a steer keeps the continuation below the steer', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Part one.' } })
  state = steerTurn(state, 'k', 'also docs')
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Part one. Part two.', status: 'complete' } })
  assert.deepEqual(texts(state).map(text => text.trim()), ['Go', 'Part one.', 'also docs', 'Part two.'])
})

test('a cumulative final after a steer with a tool above it keeps the continuation below', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Checking. ' } })
  state = applyGatewayEvent(state, { type: 'tool.start', payload: { tool_id: 'c1', name: 'terminal' } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Part one.' } })
  state = steerTurn(state, 'k', 'also docs')
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Part two' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Checking. Part one. Part two.', status: 'complete' } })
  assert.deepEqual(texts(state).map(text => text.trim()), ['Go', 'Checking.', 'Part one.', 'also docs', 'Part two.'])
})

test('an interrupted buffer after a dropped draft extends below the tool row, not above it', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Checking.' } })
  state = applyGatewayEvent(state, { type: 'tool.start', payload: { tool_id: 'c1', name: 'terminal' } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Draft.' } })
  // A cumulative final that stops at the pre-tool text drops the streamed post-call draft…
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Checking.', status: 'complete' } })
  // …and a later interrupted buffer for the same turn must not grow the text above the card.
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Checking. Draft.', status: 'interrupted' } })
  const bubble = state.messages.at(-1)!
  const order = bubble.parts.map(part => part.type === 'text' ? `text:${part.text.trim()}` : part.type)
  assert.deepEqual(order, ['text:Checking.', 'data-tool', 'text:Draft.'])
})
