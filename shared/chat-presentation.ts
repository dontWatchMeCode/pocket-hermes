import type { ChatMessage } from './chat.ts'

type Part = ChatMessage['parts'][number]
export type ActivityPart = Extract<Part, { type: 'reasoning' | 'data-tool' }>

export function isActivityPart(part: Part): part is ActivityPart {
  return part.type === 'reasoning' || part.type === 'data-tool'
}

/** Stored assistant/tool segments and a live turn share the same presentation. */
export function conversationMessages(messages: ChatMessage[]): ChatMessage[] {
  const result: ChatMessage[] = []
  for (const message of messages) {
    const previous = result.at(-1)
    if (message.role === 'assistant' && previous?.role === 'assistant') {
      previous.parts.push(...message.parts)
    } else {
      result.push(message.role === 'assistant' ? { ...message, parts: [...message.parts] } : message)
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
