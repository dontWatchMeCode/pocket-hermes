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
  oldestId: number | null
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
  return foldToolResults([...fresh, ...current])
}

/** Page boundaries can split a call from its result, never a turn from its own call ids. */
function foldToolResults(messages: ChatMessage[]): ChatMessage[] {
  const calls = new Map<string, { message: ChatMessage, index: number }>()
  const result: ChatMessage[] = []
  for (const source of messages) {
    if (source.role === 'user') calls.clear()
    const message = { ...source, parts: [] as ChatMessage['parts'] }
    for (const part of source.parts) {
      if (part.type === 'data-tool') {
        const call = calls.get(part.data.callId)
        const target = call?.message.parts[call.index]
        if (Object.hasOwn(part.data, 'output') && call && target?.type === 'data-tool') {
          call.message.parts[call.index] = { ...target, data: { ...target.data, output: part.data.output, state: part.data.state, duration: part.data.duration ?? target.data.duration } }
          calls.delete(part.data.callId)
          continue
        }
        if (!Object.hasOwn(part.data, 'output')) calls.set(part.data.callId, { message, index: message.parts.length })
      }
      message.parts.push(part)
    }
    if (message.parts.length || !source.parts.length) result.push(message)
  }
  return result
}

export function historyUrl(id: string, offset?: number | null) {
  const path = `/api/sessions/${encodeURIComponent(id)}/messages`
  return offset ? `${path}?offset=${offset}` : path
}

/**
 * Put a fresh newest page (a reattach) under the transcript and say where the next older page
 * starts; `offset` is that position before, `undefined` when nothing was paged yet. Everything
 * from the page's oldest row on is replaced by the page, live rows included. When the page
 * reaches back into stored rows already shown, the older rows stay and so does the progress:
 * offsets count from the newest row, so rows stored meanwhile only make the next page overlap
 * (deduplicated by id). A page that does not reach them may leave a gap, so it starts over.
 */
export function mergeNewestPage(current: ChatMessage[], page: HistoryPage, offset: number | null | undefined): { messages: ChatMessage[], nextOffset: number | null } {
  const boundary = page.oldestId ?? Infinity
  const stored = current.filter(message => isStoredId(message.id))
  const newest = stored.reduce((max, message) => Math.max(max, Number(message.id)), 0)
  if (page.latestId !== null && page.latestId < newest) {
    return { messages: page.messages, nextOffset: page.nextOffset }
  }
  // An empty visible page can still contain raw hidden rows. It is not a history clear.
  if (offset !== undefined && !page.messages.length && page.latestId !== null) {
    return { messages: stored, nextOffset: offset ?? page.nextOffset }
  }
  if (offset === undefined || boundary > newest + 1) {
    return { messages: page.messages, nextOffset: page.nextOffset }
  }
  return {
    messages: foldToolResults([...stored.filter(message => Number(message.id) < boundary), ...page.messages]),
    nextOffset: offset === null || page.nextOffset === null ? null : Math.max(offset, page.nextOffset)
  }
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
