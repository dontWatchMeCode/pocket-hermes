import type { ChatMessage } from './chat.ts'

type Part = ChatMessage['parts'][number]
export type ActivityPart = Extract<Part, { type: 'reasoning' | 'data-tool' }>

export function isActivityPart(part: Part): part is ActivityPart {
  return part.type === 'reasoning' || part.type === 'data-tool'
}

/** A transcript row as drawn: `keys[i]` names `parts[i]` by the stored row it came from. */
export type DisplayMessage = ChatMessage & { keys: string[] }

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

export function activitySummary(parts: ActivityPart[]) {
  const tools = parts.flatMap(part => part.type === 'data-tool' ? [part.data] : [])
  const running = tools.find(tool => tool.state === 'running')
  const thinking = parts.some(part => part.type === 'reasoning' && part.state === 'streaming')
  const names = [...new Set(tools.map(tool => tool.name.replaceAll('_', ' ')))]
  const issues = [
    ['failed', 'failed'],
    ['interrupted', 'stopped'],
    ['unavailable', 'unavailable']
  ].flatMap(([state, label]) => {
    const count = tools.filter(tool => tool.state === state).length
    return count ? [`${count} ${label}`] : []
  })
  return {
    label: running
      ? `Using ${running.name.replaceAll('_', ' ')}…`
      : thinking
        ? 'Thinking…'
        : tools.length ? `Used ${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}` : 'Thought process',
    names: names.join(', '),
    issues: issues.join(', '),
    running: !!running || thinking
  }
}
