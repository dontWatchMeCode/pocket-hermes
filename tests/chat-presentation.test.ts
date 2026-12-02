import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatMessage } from '../shared/chat.ts'
import { activitySummary, conversationMessages, isActivityPart, markdownToPlain, oneLine, rowEntrances, toolPreview, toolTitle, transcriptRows } from '../shared/chat-presentation.ts'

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
    label: 'Used 3', names: 'Terminal, Read file', issues: '', running: false
  })
})

test('collapsed summaries expose live work and failures without hiding status', () => {
  assert.equal(activitySummary([{ type: 'reasoning', text: 'Checking', state: 'streaming' }]).label, 'Thinking…')
  const summary = activitySummary([
    { type: 'data-tool', data: { callId: '1', name: 'read_file', label: 'read', state: 'running' } },
    { type: 'data-tool', data: { callId: '2', name: 'terminal', label: 'run', state: 'failed' } },
    { type: 'data-tool', data: { callId: '3', name: 'terminal', label: 'run', state: 'interrupted' } }
  ])
  assert.equal(summary.label, 'Using Read file…')
  assert.equal(summary.running, true)
  assert.equal(summary.issues, '1 failed, 1 stopped')
})

test('collapsed rows preview a call in one line from the live label or the stored arguments', () => {
  const tool = { callId: '1', name: 'terminal', state: 'completed' as const }
  assert.equal(toolTitle('read_file'), 'Read file')
  assert.equal(toolPreview({ ...tool, label: 'ls -la\n  /tmp' }), 'ls -la /tmp')
  // History rows carry only the name as label, plus raw JSON arguments.
  assert.equal(toolPreview({ ...tool, label: 'terminal', input: '{"timeout":5,"command":"pnpm dev"}' }), 'pnpm dev')
  assert.equal(toolPreview({ ...tool, label: 'terminal', input: { note: 'first string wins' } }), 'first string wins')
  assert.equal(toolPreview({ ...tool, label: 'terminal', input: 'not json' }), 'not json')
  assert.equal(toolPreview({ ...tool, label: 'terminal', input: [1, 2] }), '')
  assert.equal(toolPreview({ ...tool, label: 'terminal' }), '')
  assert.equal(oneLine('  Port 3000\n is taken. '), 'Port 3000 is taken.')
})

test('rows keep source keys across prepend, append and activity expansion', () => {
  const first: ChatMessage = {
    id: '2', role: 'assistant', parts: [
      { type: 'reasoning', text: 'Checking', state: 'done' },
      { type: 'text', text: 'Answer', state: 'done' },
      { type: 'data-tool', data: { callId: 'call', name: 'terminal', label: 'pwd', state: 'completed' } }
    ]
  }
  const open = new Set<string>()
  assert.deepEqual(transcriptRows(conversationMessages([first]), open).map(row => [row.id, row.type]), [
    ['group:turn-tail', 'group'], ['2:1', 'text']
  ])
  open.add('2:0')
  const older: ChatMessage = { id: '1', role: 'assistant', parts: [{ type: 'reasoning', text: 'Earlier', state: 'done' }] }
  const next: ChatMessage = { id: '3', role: 'user', parts: [{ type: 'text', text: 'Next' }] }
  const rows = transcriptRows(conversationMessages([older, first, next]), open)
  assert.deepEqual(rows.map(row => [row.id, row.type]), [
    ['group:turn-before-3', 'group'], ['1:0', 'activity'], ['2:0', 'activity'],
    ['2:2', 'activity'], ['2:1', 'text'], ['3:0', 'text']
  ])
  assert.equal(rows[0]?.type === 'group' && rows[0].open, true)
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length)
})

test('a huge assistant turn becomes one row per part, not a single growing container', () => {
  const messages: ChatMessage[] = Array.from({ length: 300 }, (_, index) => ({
    id: String(index), role: 'assistant',
    parts: [{ type: 'text', text: `Answer ${index}`, state: 'done' }]
  }))
  const rows = transcriptRows(conversationMessages(messages), new Set())
  assert.equal(rows.length, 300)
  assert.equal(rows.every(row => row.type === 'text'), true)
})

test('new rows fade in above what is shown, open below it, and stay still in between', () => {
  const chrome = new Set(['history', 'working'])
  const entrances = (previous: string[], next: string[], prepended = false) => Object.fromEntries(rowEntrances(previous, next, chrome, prepended))
  // Older page under the history row; the live turn replaces the working row at the tail.
  assert.deepEqual(
    entrances(['history', 'a', 'b', 'working'], ['history', 'x', 'y', 'a', 'b', 'c'], true),
    { x: 'fade', y: 'fade', c: 'open' }
  )
  // An older page joining the first turn lands below its (unchanged) group header.
  assert.deepEqual(
    entrances(['history', 'group:t', 'p:1', 'u'], ['history', 'o', 'group:t', 'p:0', 'p:1', 'u'], true),
    { 'o': 'fade', 'p:0': 'fade' }
  )
  // A turn renamed by the next user message, and an expanded group, are not arrivals.
  assert.deepEqual(entrances(['group:turn-tail', 'a'], ['group:turn-before-u', 'a', 'u']), { u: 'open' })
  assert.deepEqual(entrances(['g', 'a'], ['g', 'g:0', 'g:1', 'a']), {})
  assert.deepEqual(entrances(['a'], ['a', 'working']), { working: 'open' })
  assert.deepEqual(entrances([], ['a']), {})
})

test('a parked reply reads as text, not Markdown syntax', () => {
  assert.equal(
    markdownToPlain('# Title\n\nSee **the [docs](https://x.dev)** and `run()`.\n\n- one\n2. two\n> quoted\n```ts\ncode\n```\n![chart](a.png)'),
    'Title\n\nSee the docs and run().\n\none\ntwo\nquoted\n\ncode\n\nchart'
  )
})
