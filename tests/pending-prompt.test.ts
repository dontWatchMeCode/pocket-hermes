import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatMessage } from '../shared/chat.ts'
import { latestStoredId, parsePendingPrompt, pendingConfirmed, type PendingPrompt } from '../shared/pending-prompt.ts'

const user = (id: string, text: string): ChatMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] })
const record = (fields: Partial<PendingPrompt>): PendingPrompt => ({ text: 'Hello', prompt: 'Hello', attached: false, after: 10, ...fields })

test('pending records round-trip and reject unknown shapes', () => {
  const value = record({ attached: true })
  assert.deepEqual(parsePendingPrompt(JSON.stringify(value)), value)
  assert.equal(parsePendingPrompt('plain text'), null)
  assert.equal(parsePendingPrompt(JSON.stringify({ text: 'Hello' })), null)
  assert.equal(parsePendingPrompt(null), null)
})

test('the newest stored id ignores live rows', () => {
  assert.equal(latestStoredId([user('4', 'a'), user('local-x', 'b'), user('12', 'c'), user('live-y', 'd')]), 12)
  assert.equal(latestStoredId([]), 0)
})

test('a stored row confirms a skill or attachment send by its transport prompt', () => {
  assert.ok(pendingConfirmed(record({ text: '/review', prompt: 'Review the diff carefully…' }), [user('11', 'Review the diff carefully…')], []))
  // Hermes may rewrite the stored row (@-expansion, images); the typed text survives in it.
  assert.ok(pendingConfirmed(record({ text: 'What is this?', prompt: '@image:/tmp/a.png\nWhat is this?' }), [user('11', '[image]\nWhat is this?')], []))
  // A file-only send: any user row after it.
  assert.ok(pendingConfirmed(record({ text: '', prompt: '@file:/tmp/a.txt', attached: true }), [user('11', 'expanded file body')], []))
})

test('a running or queued turn confirms the send', () => {
  assert.ok(pendingConfirmed(record({}), [], ['Hello', undefined]))
  assert.ok(pendingConfirmed(record({ text: '/review', prompt: 'Expanded' }), [], [undefined, 'Expanded']))
})

test('another running turn that merely contains the typed text does not confirm it', () => {
  assert.equal(pendingConfirmed(record({ text: 'ok', prompt: 'ok' }), [], ['ok, now fix the tests', 'look']), false)
  assert.ok(pendingConfirmed(record({ text: 'ok', prompt: 'ok' }), [], ['  ok ']))
})

test('a prompt the gateway never shows stays unconfirmed', () => {
  // Same text stored before the send, a live optimistic row, or another prompt running.
  assert.equal(pendingConfirmed(record({}), [user('9', 'Hello'), user('local-1', 'Hello')], ['Something else']), false)
  assert.equal(pendingConfirmed(record({ text: '', prompt: '@file:/tmp/a.txt', attached: true }), [user('10', 'old')], []), false)
})
