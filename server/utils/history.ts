import type { UIMessage } from 'ai'
import type { HermesMessage } from './hermes'

export const HISTORY_PAGE_SIZE = 100

const HIDDEN_DISPLAY_KINDS = new Set(['hidden', 'async_delegation_complete'])

export function historyPage(id: string, rows: HermesMessage[], offset: number) {
  const messages: UIMessage[] = rows
    .filter(m => (m.role === 'user' || m.role === 'assistant')
      && typeof m.content === 'string' && m.content.trim()
      && !HIDDEN_DISPLAY_KINDS.has(m.display_kind ?? ''))
    .sort((a, b) => a.id - b.id)
    .map(m => ({
      id: String(m.id),
      role: m.role as 'user' | 'assistant',
      parts: [{ type: 'text', text: m.content as string }]
    }))

  return {
    id,
    messages,
    latestId: rows.length ? Math.max(...rows.map(row => row.id)) : null,
    nextOffset: rows.length === HISTORY_PAGE_SIZE ? offset + rows.length : null
  }
}
