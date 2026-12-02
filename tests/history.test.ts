import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HISTORY_PAGE_SIZE, historyPage } from '../server/utils/history.ts'
import type { HermesMessage } from '../server/utils/hermes.ts'
import { historyUrl, mergeNewestPage, prependPage, type ChatMessage, type HistoryPage } from '../shared/chat.ts'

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

test('an older page takes back the orphan result of its own tool call', () => {
  const older: ChatMessage[] = [{ id: '1', role: 'assistant', parts: [{ type: 'data-tool', data: { callId: 'c1', name: 'terminal', label: 'terminal', state: 'unavailable' } }] }]
  const current: ChatMessage[] = [
    { id: '2', role: 'assistant', parts: [{ type: 'data-tool', data: { callId: 'c1', name: 'terminal', label: 'terminal', output: 'ok', state: 'completed' } }] },
    { id: '3', role: 'assistant', parts: [{ type: 'text', text: 'Done', state: 'done' }] }
  ]
  const merged = prependPage([...older, { id: '3', role: 'user', parts: [] }], current, 3)
  assert.deepEqual(merged.map(message => message.id), ['1', '3'])
  const part = merged[0]!.parts[0]
  assert.equal(part?.type === 'data-tool' && part.data.output, 'ok')
  assert.equal(part?.type === 'data-tool' && part.data.state, 'completed')
})

const shown = (from: number, to: number): ChatMessage[] => Array.from({ length: to - from + 1 }, (_, index) => ({ id: String(from + index), role: 'user', parts: [{ type: 'text', text: `${from + index}` }] }))
const newest = (from: number, to: number, nextOffset: number | null): HistoryPage => ({ id: 's', messages: shown(from, to), nextOffset, latestId: to, oldestId: from })

test('a reattach keeps the older pages already loaded and where the next one starts', () => {
  // Newest page plus two older pages shown; five rows stored while the socket was down.
  const merged = mergeNewestPage([...shown(1, 300), { id: 'local-1', role: 'user', parts: [{ type: 'text', text: '301' }] }], newest(206, 305, 100), 300)
  assert.deepEqual(merged.messages.map(message => message.id), shown(1, 305).map(message => message.id))
  assert.equal(merged.nextOffset, 300)
  // Everything was already loaded: still nothing older to fetch.
  assert.equal(mergeNewestPage(shown(1, 300), newest(206, 305, 100), null).nextOffset, null)
})

test('a first page, or one that does not reach the rows shown, starts paging over', () => {
  assert.deepEqual(mergeNewestPage([], newest(1, 100, 100), undefined), { messages: shown(1, 100), nextOffset: 100 })
  // More than a page stored meanwhile: keeping the old rows would leave a hole above the page.
  assert.deepEqual(mergeNewestPage(shown(1, 300), newest(401, 500, 100), 300), { messages: shown(401, 500), nextOffset: 100 })
})

test('history URLs encode the session id and carry the page offset', () => {
  assert.equal(historyUrl('a/b?c'), '/api/sessions/a%2Fb%3Fc/messages')
  assert.equal(historyUrl('s', 200), '/api/sessions/s/messages?offset=200')
  assert.equal(historyUrl('s', null), '/api/sessions/s/messages')
})

test('exactly adjacent globally numbered rows retain loaded pages, but a gap restarts paging', () => {
  const merged = mergeNewestPage(shown(1, 300), newest(301, 400, 100), 300)
  assert.deepEqual(merged.messages, shown(1, 400))
  assert.equal(merged.nextOffset, 300)
  assert.deepEqual(mergeNewestPage(shown(1, 300), newest(302, 401, 100), 300).messages, shown(302, 401))
})

test('hidden-only history preserves established visible rows; an authoritative clear does not', () => {
  const current = shown(1, 100)
  assert.deepEqual(mergeNewestPage(current, { id: 's', messages: [], latestId: 200, oldestId: 101, nextOffset: 100 }, 100), { messages: current, nextOffset: 100 })
  assert.deepEqual(mergeNewestPage(current, { id: 's', messages: [], latestId: null, oldestId: null, nextOffset: null }, 100), { messages: [], nextOffset: null })
})

test('a rewind restarts pagination rather than using an offset beyond the new end', () => {
  assert.deepEqual(mergeNewestPage(shown(101, 300), newest(51, 150, 100), 200), { messages: shown(51, 150), nextOffset: 100 })
})

test('a hidden-only rewind drops deleted rows and restarts from the new raw cursor', () => {
  assert.deepEqual(mergeNewestPage(shown(101, 300), { id: 's', messages: [], latestId: 150, oldestId: 51, nextOffset: 100 }, 200), { messages: [], nextOffset: 100 })
})

test('hidden-only growth after loading all history retains rows but opens raw-page pagination', () => {
  assert.deepEqual(mergeNewestPage(shown(1, 100), { id: 's', messages: [], latestId: 250, oldestId: 151, nextOffset: 100 }, null), { messages: shown(1, 100), nextOffset: 100 })
})

test('raw hidden rows at the newest page edge do not discard established history', () => {
  const raw = Array.from({ length: 100 }, (_, index) => row(201 + index, index === 0 ? { display_kind: 'hidden' } : {}))
  const page = historyPage('s', raw, 0)
  assert.equal(page.oldestId, 201)
  assert.equal(page.messages[0]?.id, '202')
  const merged = mergeNewestPage(shown(1, 200), page, 200)
  assert.equal(merged.messages.length, 299)
  assert.equal(merged.messages[0]?.id, '1')
  assert.equal(merged.nextOffset, 200)
})

test('a newest page folds its orphan tool result into the retained call without mutating sources', () => {
  const prefix = historyPage('s', [row(1, { role: 'user', content: 'Go' }), row(2, { content: null, tool_calls: [{ id: 'x', function: { name: 'terminal' } }] })], 100).messages
  const page = historyPage('s', [row(3, { role: 'tool', content: 'ok', tool_call_id: 'x', tool_name: 'terminal' }), row(4, { role: 'user' })], 0)
  const before = JSON.stringify({ prefix, page })
  const merged = mergeNewestPage(prefix, page, 100)
  const calls = merged.messages.flatMap(message => message.parts.filter(part => part.type === 'data-tool'))
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.type === 'data-tool' && calls[0].data.output, 'ok')
  assert.equal(JSON.stringify({ prefix, page }), before)
})

test('page merges never give a previous turn the result of a repeated call id', () => {
  const older = historyPage('s', [row(1, { role: 'user' }), row(2, { content: null, tool_calls: [{ id: 'x', function: { name: 'terminal' } }] })], 100).messages
  const current = historyPage('s', [row(3, { role: 'user' }), row(4, { role: 'tool', content: 'new turn', tool_call_id: 'x', tool_name: 'terminal' })], 0)
  for (const messages of [prependPage(older, current.messages, 4), mergeNewestPage(older, current, 100).messages]) {
    const calls = messages.flatMap(message => message.parts.filter(part => part.type === 'data-tool'))
    assert.equal(calls.length, 2)
    assert.equal(calls[0]?.type === 'data-tool' && Object.hasOwn(calls[0].data, 'output'), false)
    assert.equal(calls[1]?.type === 'data-tool' && calls[1].data.output, 'new turn')
  }
  const samePage = historyPage('s', [
    row(1, { role: 'user' }), row(2, { content: null, tool_calls: [{ id: 'x', function: { name: 'terminal' } }] }),
    row(3, { role: 'user' }), row(4, { role: 'tool', content: 'new turn', tool_call_id: 'x', tool_name: 'terminal' })
  ], 0)
  assert.equal(samePage.messages.filter(message => message.parts.some(part => part.type === 'data-tool')).length, 2)
})

test('a result across an ambiguous queued-or-new user row stays explicitly unpaired', () => {
  const page = historyPage('s', [
    row(1, { role: 'user', content: 'Running prompt' }),
    row(2, { content: null, tool_calls: [{ id: 'x', function: { name: 'terminal' } }] }),
    row(3, { role: 'user', content: 'Could be queued or a new turn' }),
    row(4, { role: 'tool', content: 'Preserved output', tool_call_id: 'x', tool_name: 'terminal' })
  ], 0)
  const calls = page.messages.flatMap(message => message.parts.filter(part => part.type === 'data-tool'))
  assert.equal(calls.length, 2)
  assert.equal(calls[0]?.type === 'data-tool' && Object.hasOwn(calls[0].data, 'output'), false)
  assert.equal(calls[1]?.type === 'data-tool' && calls[1].data.label, 'Unpaired result')
  assert.equal(calls[1]?.type === 'data-tool' && calls[1].data.output, 'Preserved output')
})
