import type { UIMessage } from 'ai'

export interface ToolActivity {
  callId: string
  name: string
  label: string
  state: 'running' | 'completed' | 'failed' | 'interrupted' | 'unavailable'
  input?: unknown
  output?: unknown
  duration?: number
}

export type ChatMessage = UIMessage<unknown, { tool: ToolActivity }>
export type ChatStatus = 'ready' | 'submitted' | 'streaming' | 'error'
export interface HistoryPage {
  id: string
  messages: ChatMessage[]
  nextOffset: number | null
  latestId: number | null
}

export function toolFailed(value: unknown): boolean {
  if (typeof value === 'string') {
    try {
      return toolFailed(JSON.parse(value))
    } catch {
      return false
    }
  }
  if (!value || typeof value !== 'object') return false
  const result = value as Record<string, unknown>
  return Boolean(result.error) || result.success === false || result.ok === false
}

export function displayValue(value: unknown): string {
  if (value === undefined) return ''
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return text.length > 20_000 ? `${text.slice(0, 20_000)}\n… output truncated` : text
}
