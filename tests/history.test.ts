import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HISTORY_PAGE_SIZE, historyPage } from '../server/utils/history.ts'
import type { HermesMessage } from '../server/utils/hermes.ts'

function row(id: number, overrides: Partial<HermesMessage> = {}): HermesMessage {
  return {
    id,
    role: 'assistant',
    content: `Message ${id}`,
    tool_name: null,
    display_kind: null,
    reasoning_content: null,
    timestamp: id,
    ...overrides
  }
}

test('history sorts visible conversation rows and preserves real notifications', () => {
  const page = historyPage('session', [
    row(8),
    row(7, { display_kind: 'hidden' }),
    row(6, { role: 'tool' }),
    row(5, { content: ' ' }),
    row(4, { display_kind: 'async_delegation_complete' }),
    row(3, { role: 'user', display_kind: 'internal_notification' })
  ], 0)
  assert.deepEqual(page.messages.map(m => m.id), ['3', '8'])
  assert.equal(page.nextOffset, null)
  assert.equal(page.latestId, 8)
})

test('pagination counts raw rows, including pages with no visible messages', () => {
  const rows = Array.from({ length: HISTORY_PAGE_SIZE }, (_, id) => row(id, { role: 'tool' }))
  const page = historyPage('session', rows, 100)
  assert.deepEqual(page.messages, [])
  assert.equal(page.nextOffset, 200)
  assert.equal(page.latestId, HISTORY_PAGE_SIZE - 1)
  assert.equal(historyPage('session', [], 200).nextOffset, null)
  assert.equal(historyPage('session', [], 200).latestId, null)
})

test('history restores tool-only assistant rows and pairs results by unresolved call ID', () => {
  const page = historyPage('session', [
    row(1, { content: null, tool_calls: [{ id: 'call_0', function: { name: 'terminal', arguments: '{"command":"pwd"}' } }] }),
    row(2, { role: 'tool', tool_call_id: 'call_0', content: '/workspace' }),
    row(3, { content: null, tool_calls: [{ id: 'call_0', function: { name: 'terminal' } }] }),
    row(4, { role: 'tool', tool_call_id: 'call_0', content: '{"error":"denied"}' })
  ], 0)
  const first = page.messages[0]?.parts[0]
  const second = page.messages[1]?.parts[0]
  assert.equal(first?.type === 'data-tool' && first.data.output, '/workspace')
  assert.equal(second?.type === 'data-tool' && second.data.state, 'failed')
})
