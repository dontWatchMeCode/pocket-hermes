import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatMessage } from '../shared/chat.ts'
import { gatewayRequest } from '../server/utils/gateway-policy.ts'
import { applyGatewayEvent, dropSteer, steerTurn, transcriptState, type TranscriptState } from '../shared/gateway-transcript.ts'

const prompt: ChatMessage = { id: '10', role: 'user', parts: [{ type: 'text', text: 'Fix the build' }] }
const shape = (state: TranscriptState) => state.messages.map(message => [message.role, message.parts.map(part =>
  part.type === 'data-tool' ? `tool:${part.data.callId}:${part.data.state}` : `${part.type}:${part.type === 'text' || part.type === 'reasoning' ? part.text : ''}`)])

function midTurn() {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.start', payload: {} })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Looking.' } })
  return applyGatewayEvent(state, { type: 'tool.start', payload: { tool_id: 'call_1', name: 'terminal', context: 'make' } })
}

test('a steer sits after the streamed reply, which continues below it', () => {
  let state = steerTurn(midTurn(), 'k', 'use pnpm')
  state = applyGatewayEvent(state, { type: 'tool.complete', payload: { tool_id: 'call_1', result: 'ok' } })
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Switching to pnpm.' } })
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Switching to pnpm.' } })
  assert.deepEqual(shape(state), [
    ['user', ['text:Fix the build']],
    // The running call finishes in its own bubble, not as a copy below the steer.
    ['assistant', ['text:Looking.', 'tool:call_1:completed']],
    ['user', ['text:use pnpm']],
    ['assistant', ['text:Switching to pnpm.']]
  ])
  assert.equal(state.status, 'ready')
})

test('a turn ending right after a steer does not repeat its final text', () => {
  let state = transcriptState([prompt])
  state = applyGatewayEvent(state, { type: 'message.delta', payload: { text: 'Done.' } })
  state = steerTurn(state, 'k', 'also docs')
  state = applyGatewayEvent(state, { type: 'message.complete', payload: { text: 'Done.' } })
  assert.deepEqual(shape(state), [['user', ['text:Fix the build']], ['assistant', ['text:Done.']], ['user', ['text:also docs']]])
})

test('a refused steer is taken back', () => {
  const before = midTurn()
  const state = dropSteer(steerTurn(before, 'k', 'nope'), 'k')
  assert.deepEqual(shape(state), shape(before))
})

test('the proxy forwards a steer with text only', () => {
  const frame = { jsonrpc: '2.0', id: 1, method: 'session.steer', params: { session_id: 's1', text: 'use pnpm' } }
  assert.deepEqual(gatewayRequest(frame).params, { session_id: 's1', text: 'use pnpm' })
  assert.throws(() => gatewayRequest({ ...frame, params: { session_id: 's1', text: '  ' } }))
  assert.throws(() => gatewayRequest({ ...frame, params: { session_id: 's1', text: 'x', mode: 'redirect' } }))
})
