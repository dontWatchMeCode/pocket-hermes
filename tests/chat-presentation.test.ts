import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatMessage } from '../shared/chat.ts'
import { activitySummary, conversationMessages, isActivityPart, oneLine, rowEntrances, toolPreview, toolTitle, transcriptRows } from '../shared/chat-presentation.ts'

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
    ['group:2:0', 'group'], ['2:1', 'text'], ['group:2:2', 'group']
  ])
  open.add('2:0')
  const older: ChatMessage = { id: '1', role: 'assistant', parts: [{ type: 'reasoning', text: 'Earlier', state: 'done' }] }
  const next: ChatMessage = { id: '3', role: 'user', parts: [{ type: 'text', text: 'Next' }] }
  const rows = transcriptRows(conversationMessages([older, first, next]), open)
  // The older part joins the first run; opening it leaves the run after the text shut.
  assert.deepEqual(rows.map(row => [row.id, row.type]), [
    ['group:1:0', 'group'], ['1:0', 'activity'], ['2:0', 'activity'],
    ['2:1', 'text'], ['group:2:2', 'group'], ['3:0', 'text']
  ])
  assert.equal(rows[0]?.type === 'group' && rows[0].open, true)
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length)
})

test('a group already shown keeps its id when an older page joins its front', () => {
  const newer: ChatMessage = { id: '2', role: 'assistant', parts: [
    { type: 'data-tool', data: { callId: 'b', name: 'terminal', label: 'ls', state: 'completed' } },
    { type: 'text', text: 'Done', state: 'done' }
  ] }
  const older: ChatMessage = { id: '1', role: 'assistant', parts: [{ type: 'reasoning', text: 'Earlier', state: 'done' }] }
  const groups = (rows: ReturnType<typeof transcriptRows>) => new Set(rows.flatMap(row => row.type === 'group' ? [row.id] : []))
  const before = transcriptRows(conversationMessages([newer]), new Set())
  assert.deepEqual([...groups(before)], ['group:2:0'])
  const after = transcriptRows(conversationMessages([older, newer]), new Set(), groups(before))
  assert.deepEqual(after.map(row => row.id), ['group:2:0', '2:1'])
  assert.deepEqual(after[0]?.type === 'group' && after[0].entries.map(entry => entry.key), ['1:0', '2:0'])
  // Nothing shown yet: named after its first part.
  assert.deepEqual(transcriptRows(conversationMessages([older, newer]), new Set()).map(row => row.id), ['group:1:0', '2:1'])
  // The kept header is not a new row, so it neither fades nor remounts.
  const chrome = new Set(['history'])
  assert.deepEqual(Object.fromEntries(rowEntrances(before.map(row => row.id), after.map(row => row.id), chrome, true)), {})
  // The member it was named after is gone (the turn was rebuilt): back to its first part.
  const rebuilt: ChatMessage = { ...newer, id: '5' }
  assert.deepEqual(transcriptRows(conversationMessages([rebuilt]), new Set(), groups(before)).map(row => row.id), ['group:5:0', '5:1'])
})

test('several kept groups in one turn keep distinct ids', () => {
  const tool = (callId: string) => ({ type: 'data-tool' as const, data: { callId, name: 'terminal', label: callId, state: 'completed' as const } })
  const turn: ChatMessage = { id: '2', role: 'assistant', parts: [tool('a'), { type: 'text', text: 'One', state: 'done' }, tool('b'), { type: 'text', text: 'Two', state: 'done' }] }
  const older: ChatMessage = { id: '1', role: 'assistant', parts: [tool('z')] }
  const shown = new Set(['group:2:0', 'group:2:2'])
  const rows = transcriptRows(conversationMessages([older, turn]), new Set(), shown)
  assert.deepEqual(rows.map(row => row.id), ['group:2:0', '2:1', 'group:2:2', '2:3'])
  // An older page that ends on text stays its own group; the kept one is untouched.
  const closed: ChatMessage = { id: '1', role: 'assistant', parts: [tool('z'), { type: 'text', text: 'Earlier', state: 'done' }] }
  const apart = transcriptRows(conversationMessages([closed, turn]), new Set(), shown)
  assert.deepEqual(apart.map(row => row.id), ['group:1:0', '1:1', 'group:2:0', '2:1', 'group:2:2', '2:3'])
  assert.deepEqual(apart[2]?.type === 'group' && apart[2].entries.map(entry => entry.key), ['2:0'])
})

test('a live turn starts a new closed group after each text; earlier groups keep id and state', () => {
  const tool = (callId: string) => ({ type: 'data-tool' as const, data: { callId, name: 'terminal', label: callId, state: 'completed' as const } })
  const live: ChatMessage = { id: 't', role: 'assistant', parts: [{ type: 'reasoning', text: 'Plan', state: 'done' }, tool('a')] }
  const open = new Set(['t:0', 't:1'])
  const shape = (rows: ReturnType<typeof transcriptRows>) => rows.map(row => row.type === 'group' ? `${row.id}:${row.open ? 'open' : 'shut'}` : row.id)
  const first = transcriptRows(conversationMessages([live]), open)
  assert.deepEqual(shape(first), ['group:t:0:open', 't:0', 't:1'])
  live.parts.push({ type: 'text', text: 'Found it', state: 'done' }, tool('b'))
  const grown = transcriptRows(conversationMessages([live]), open, new Set(['group:t:0']))
  assert.deepEqual(shape(grown), ['group:t:0:open', 't:0', 't:1', 't:2', 'group:t:3:shut'])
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
