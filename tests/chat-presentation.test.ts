import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatMessage } from '../shared/chat.ts'
import { activitySummary, conversationMessages, isActivityPart } from '../shared/chat-presentation.ts'

test('stored assistant segments form one turn without changing transport/history messages', () => {
  const messages: ChatMessage[] = [
    { id: 'user', role: 'user', parts: [{ type: 'text', text: 'Check it' }] },
    { id: 'thought', role: 'assistant', parts: [{ type: 'reasoning', text: 'Checking', state: 'done' }] },
    { id: 'tool', role: 'assistant', parts: [{ type: 'data-tool', data: { callId: '1', name: 'terminal', label: 'ls', state: 'completed' } }] },
    { id: 'answer', role: 'assistant', parts: [{ type: 'text', text: 'Done', state: 'done' }] },
    { id: 'user2', role: 'user', parts: [{ type: 'text', text: 'Again' }] },
    { id: 'live', role: 'assistant', parts: [{ type: 'text', text: 'Working', state: 'streaming' }] }
  ]
  const original = structuredClone(messages)
  const grouped = conversationMessages(messages)
  assert.deepEqual(grouped.map(message => message.id), ['user', 'turn-before-user2', 'user2', 'turn-tail'])
  assert.deepEqual(grouped[1]!.parts.map(part => part.type), ['reasoning', 'data-tool', 'text'])
  assert.deepEqual(messages, original)
  assert.equal(grouped[3]!.parts[0]?.type === 'text' && grouped[3]!.parts[0].state, 'streaming')
})

test('a turn keeps its key while older rows join it from above', () => {
  const tail: ChatMessage[] = [
    { id: '5', role: 'assistant', parts: [{ type: 'text', text: 'B', state: 'done' }] },
    { id: '6', role: 'user', parts: [{ type: 'text', text: 'Next' }] }
  ]
  const older: ChatMessage = { id: '4', role: 'assistant', parts: [{ type: 'text', text: 'A', state: 'done' }] }
  assert.equal(conversationMessages(tail)[0]!.id, conversationMessages([older, ...tail])[0]!.id)
})

test('activity summaries count calls but list repeated tool names only once', () => {
  const parts: ChatMessage['parts'] = [
    { type: 'reasoning', text: 'Thinking', state: 'done' },
    ...['terminal', 'read_file', 'terminal'].map((name, index) => ({ type: 'data-tool' as const, data: { callId: String(index), name, label: name, state: 'completed' as const } })),
    { type: 'text', text: 'Answer' }
  ]
  assert.deepEqual(activitySummary(parts.filter(isActivityPart)), {
    label: 'Used 3 tools', names: 'terminal, read file', issues: '', running: false
  })
})

test('collapsed summaries expose live work and failures without hiding status', () => {
  assert.equal(activitySummary([{ type: 'reasoning', text: 'Checking', state: 'streaming' }]).label, 'Thinking…')
  const summary = activitySummary([
    { type: 'data-tool', data: { callId: '1', name: 'read_file', label: 'read', state: 'running' } },
    { type: 'data-tool', data: { callId: '2', name: 'terminal', label: 'run', state: 'failed' } },
    { type: 'data-tool', data: { callId: '3', name: 'terminal', label: 'run', state: 'interrupted' } }
  ])
  assert.equal(summary.label, 'Using read file…')
  assert.equal(summary.running, true)
  assert.equal(summary.issues, '1 failed, 1 stopped')
})
