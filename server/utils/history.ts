import { toolFailed, type ChatMessage } from '../../shared/chat.ts'
import type { HermesMessage } from './hermes'

export const HISTORY_PAGE_SIZE = 100

const HIDDEN_DISPLAY_KINDS = new Set(['hidden', 'async_delegation_complete'])

export function historyPage(id: string, rows: HermesMessage[], offset: number) {
  const messages: ChatMessage[] = []
  for (const row of [...rows].sort((a, b) => a.id - b.id)) {
    if (HIDDEN_DISPLAY_KINDS.has(row.display_kind ?? '')) continue
    if (row.role === 'tool') {
      let paired = false
      for (const message of [...messages].reverse()) {
        if (message.role === 'user') break
        const part = message.parts.find(part => part.type === 'data-tool' && part.data.callId === row.tool_call_id && !Object.hasOwn(part.data, 'output'))
        if (part?.type === 'data-tool') {
          part.data = { ...part.data, output: row.content, state: toolFailed(row.content) ? 'failed' : 'completed' }
          paired = true
          break
        }
      }
      // A raw-row page may start with the result of a call on the previous page.
      if (!paired && row.content?.trim() && row.tool_name) messages.push({
        id: String(row.id), role: 'assistant', parts: [{ type: 'data-tool', data: {
          callId: row.tool_call_id ?? String(row.id), name: row.tool_name, label: 'Unpaired result',
          output: row.content, state: toolFailed(row.content) ? 'failed' : 'completed'
        } }]
      })
      continue
    }
    if (row.role !== 'user' && row.role !== 'assistant') continue
    const parts: ChatMessage['parts'] = []
    if (row.role === 'assistant' && row.reasoning_content?.trim()) parts.push({ type: 'reasoning', text: row.reasoning_content, state: 'done' })
    if (row.content?.trim()) parts.push({ type: 'text', text: row.content, state: 'done' })
    for (const call of row.tool_calls ?? []) {
      const name = call.function?.name ?? 'tool'
      parts.push({ type: 'data-tool', data: { callId: call.id ?? call.call_id ?? `${row.id}-${parts.length}`, name, label: name, input: call.function?.arguments, state: 'unavailable' } })
    }
    if (parts.length) messages.push({ id: String(row.id), role: row.role, parts })
  }

  return {
    id,
    messages,
    latestId: rows.length ? Math.max(...rows.map(row => row.id)) : null,
    oldestId: rows.length ? Math.min(...rows.map(row => row.id)) : null,
    nextOffset: rows.length === HISTORY_PAGE_SIZE ? offset + rows.length : null
  }
}
