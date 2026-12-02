import type { ChatMessage, ToolActivity } from './chat.ts'

type Part = ChatMessage['parts'][number]
export type ActivityPart = Extract<Part, { type: 'reasoning' | 'data-tool' }>

export function isActivityPart(part: Part): part is ActivityPart {
  return part.type === 'reasoning' || part.type === 'data-tool'
}

/** A transcript row as drawn: `keys[i]` names `parts[i]` by the stored row it came from. */
export type DisplayMessage = ChatMessage & { keys: string[] }
export type ActivityEntry = { part: ActivityPart, key: string }
type TextPart = Extract<Part, { type: 'text' }>
export type TranscriptRow
  = | { id: string, type: 'group', entries: ActivityEntry[], open: boolean }
    | { id: string, type: 'activity', part: ActivityPart }
    | { id: string, type: 'text', role: ChatMessage['role'], part: TextPart }

/** One row per source part, not per merged turn (one turn can contain hundreds of calls). */
export function transcriptRows(messages: DisplayMessage[], openGroups: ReadonlySet<string>): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  for (const message of messages) {
    const entries = message.parts.flatMap((part, index) => isActivityPart(part)
      ? [{ part, key: message.keys[index]! }]
      : [])
    if (message.role === 'assistant' && entries.length) {
      // Remember the group's members, not its header id: adding older pages or a new
      // user message can rename the merged turn, but its source part keys survive.
      const open = entries.some(entry => openGroups.has(entry.key))
      rows.push({ id: `group:${message.id}`, type: 'group', entries, open })
      if (open) rows.push(...entries.map(entry => ({ id: entry.key, type: 'activity' as const, part: entry.part })))
    }
    message.parts.forEach((part, index) => {
      if (part.type === 'text') rows.push({ id: message.keys[index]!, type: 'text', role: message.role, part })
    })
  }
  return rows
}

/**
 * Stored assistant/tool segments and a live turn share the same presentation. Keys must
 * survive older pages joining a turn at the top and the live turn growing at the bottom, or
 * Vue remounts (or re-feeds) what is on screen and the transcript jumps: a merged turn is
 * named after the user message that follows it (or `turn-tail`), and each part after its
 * source row and position there.
 */
export function conversationMessages(messages: ChatMessage[]): DisplayMessage[] {
  const result: DisplayMessage[] = []
  for (const message of messages) {
    const previous = result.at(-1)
    const keys = message.parts.map((_, index) => `${message.id}:${index}`)
    if (message.role === 'assistant' && previous?.role === 'assistant') {
      previous.parts.push(...message.parts)
      previous.keys.push(...keys)
    } else {
      if (previous?.role === 'assistant') previous.id = `turn-before-${message.id}`
      result.push(message.role === 'assistant'
        ? { ...message, id: 'turn-tail', parts: [...message.parts], keys }
        : { ...message, keys })
    }
  }
  return result
}

/** `read_file` → `Read file`. */
export function toolTitle(name: string) {
  const words = name.replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * How each newly added row enters: rows below everything already shown are the live turn
 * (open). When an older page `prepended`, every other new row came with it (fade only; the
 * scroll hold anchors them) — including parts that joined the first turn below its header.
 * Otherwise they are renamed or expanded rows that were already there and stay still.
 * `chrome` rows (history, working) come and go on their own and anchor nothing.
 */
export function rowEntrances(previous: readonly string[], next: readonly string[], chrome: ReadonlySet<string>, prepended: boolean) {
  const known = new Set(previous.filter(id => !chrome.has(id)))
  const entrances = new Map<string, 'open' | 'fade'>()
  const last = next.findLastIndex(id => known.has(id))
  if (last === -1) return entrances
  next.forEach((id, index) => {
    if (known.has(id)) return
    if (index > last) entrances.set(id, 'open')
    else if (prepended && !chrome.has(id)) entrances.set(id, 'fade')
  })
  return entrances
}

/**
 * Markdown as it reads aloud: link and image text without URLs, no emphasis, heading, quote,
 * list or fence markers. Only for a parked row's stand-in, not for display.
 */
export function markdownToPlain(text: string) {
  return text
    .replace(/^```.*$/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]{0,3}(?:#{1,6}|>|[-*+]|\d+\.)[ \t]+/gm, '')
    .replace(/(\*\*|__|\*|_|~~|`)(\S(?:.*?\S)?)\1/g, '$2')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Collapses text to one line for a collapsed row; CSS truncates it to the width. */
export function oneLine(text: string) {
  return text.replace(/\s+/g, ' ').trim()
}

// Argument names that best say what a call did, in order of preference.
const PREVIEW_KEYS = ['command', 'cmd', 'path', 'file_path', 'url', 'query', 'pattern', 'skill', 'name']

/**
 * What a collapsed tool row shows after its name: the gateway's own preview while live,
 * else the most telling argument (history rows only carry the name and raw arguments).
 */
export function toolPreview(tool: ToolActivity) {
  if (tool.label && tool.label !== tool.name) return oneLine(tool.label)
  let args = tool.input
  if (typeof args === 'string') {
    const raw = args
    try {
      args = JSON.parse(raw)
    } catch {
      return oneLine(raw)
    }
  }
  if (!args || typeof args !== 'object') return ''
  const record = args as Record<string, unknown>
  const key = PREVIEW_KEYS.find(key => typeof record[key] === 'string')
  const value = key ? record[key] : Object.values(record).find(value => typeof value === 'string')
  return typeof value === 'string' ? oneLine(value) : ''
}

/** How a call that did not complete reads, on its own row and counted in a summary. */
export const TOOL_ISSUES: Partial<Record<ToolActivity['state'], string>> = {
  failed: 'failed',
  interrupted: 'stopped',
  unavailable: 'unavailable'
}

export function activitySummary(parts: ActivityPart[]) {
  const tools = parts.flatMap(part => part.type === 'data-tool' ? [part.data] : [])
  const running = tools.find(tool => tool.state === 'running')
  const thinking = parts.some(part => part.type === 'reasoning' && part.state === 'streaming')
  const names = [...new Set(tools.map(tool => toolTitle(tool.name)))]
  const issues = Object.entries(TOOL_ISSUES).flatMap(([state, label]) => {
    const count = tools.filter(tool => tool.state === state).length
    return count ? [`${count} ${label}`] : []
  })
  return {
    label: running
      ? `Using ${toolTitle(running.name)}…`
      : thinking
        ? 'Thinking…'
        : tools.length ? `Used ${tools.length}` : 'Thought',
    names: names.join(', '),
    issues: issues.join(', '),
    running: !!running || thinking
  }
}
