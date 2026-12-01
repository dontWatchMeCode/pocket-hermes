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

/**
 * Put an older history page in front of the transcript. Rows already shown (same id) or
 * newer than `boundary` are dropped. A page can start with the result of a call made on
 * the page before it; that orphan result is folded back into its call.
 */
export function prependPage(older: ChatMessage[], current: ChatMessage[], boundary: number | null): ChatMessage[] {
  const existing = new Set(current.map(message => message.id))
  const fresh = older
    .filter(message => !existing.has(message.id) && boundary !== null && Number(message.id) <= boundary)
    .map(message => ({ ...message, parts: [...message.parts] }))
  const calls = new Map<string, { message: ChatMessage, index: number }>()
  for (const message of fresh) {
    message.parts.forEach((part, index) => {
      if (part.type === 'data-tool' && !Object.hasOwn(part.data, 'output')) calls.set(part.data.callId, { message, index })
    })
  }
  const rest: ChatMessage[] = []
  for (const message of current) {
    const parts = message.parts.filter((part) => {
      if (part.type !== 'data-tool' || !Object.hasOwn(part.data, 'output')) return true
      const call = calls.get(part.data.callId)
      const target = call?.message.parts[call.index]
      if (target?.type !== 'data-tool') return true
      call!.message.parts[call!.index] = { ...target, data: { ...target.data, output: part.data.output, state: part.data.state } }
      calls.delete(part.data.callId)
      return false
    })
    if (parts.length === message.parts.length) rest.push(message)
    else if (parts.length) rest.push({ ...message, parts })
  }
  return [...fresh, ...rest]
}

/** Stored rows have numeric ids; live rows (`local-`, `live-`, mock ids) do not. */
export function isStoredId(id: string) {
  return /^\d+$/.test(id)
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
