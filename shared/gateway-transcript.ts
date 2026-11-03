import type { GatewayEvent } from '../third_party/hermes/gateway-events.ts'
import { toolFailed, type ChatMessage, type ChatStatus, type ToolActivity } from './chat.ts'

export interface TranscriptState {
  messages: ChatMessage[]
  status: ChatStatus
  activeId: string | null
  error: string
  sequence: number
  segment: number
  sealed: boolean
}

export function transcriptState(messages: ChatMessage[] = []): TranscriptState {
  return { messages, status: 'ready', activeId: null, error: '', sequence: 0, segment: 0, sealed: false }
}

/** Presentation reducer; request correlation, heartbeat and replay belong to Desktop's client. */
export function applyGatewayEvent(state: TranscriptState, event: GatewayEvent): TranscriptState {
  const next = { ...state, messages: state.messages.map(message => ({ ...message, parts: [...message.parts] })) }
  const payload = (event.payload ?? {}) as Record<string, unknown>
  function assistant() {
    let message = next.messages.find(message => message.id === next.activeId)
    if (!message) {
      next.activeId = `live-${event.session_id}-${++next.sequence}`
      message = { id: next.activeId, role: 'assistant', parts: [] }
      next.messages.push(message)
      next.sealed = false
      next.segment = 0
    }
    return message
  }
  function text(type: 'text' | 'reasoning', value: string, offset?: number, segment?: number) {
    if (!value) return
    const message = assistant()
    const last = message.parts.at(-1)
    const sameSegment = segment === undefined || segment === next.segment
    if (!next.sealed && sameSegment && last?.type === type) {
      // Hermes offsets are UTF-16, matching JavaScript string indices.
      if (offset !== undefined && offset > last.text.length) {
        next.error = 'A stream segment was missed. Reconnect to refresh the conversation.'
        return
      }
      const delta = offset === undefined ? value : value.slice(Math.max(0, last.text.length - offset))
      message.parts[message.parts.length - 1] = { ...last, text: last.text + delta }
    } else {
      message.parts.push({ type, text: value, state: 'streaming' })
    }
    if (segment !== undefined) next.segment = segment
    next.sealed = false
  }
  switch (event.type) {
    case 'message.start':
      next.status = 'streaming'
      assistant()
      break
    case 'message.delta':
      next.status = 'streaming'
      if (typeof payload.text === 'string') text('text', payload.text, typeof payload.offset === 'number' ? payload.offset : undefined, typeof payload.segment === 'number' ? payload.segment : undefined)
      break
    case 'reasoning.delta':
    case 'thinking.delta':
    case 'reasoning.available':
      next.status = 'streaming'
      if (typeof payload.text === 'string') text('reasoning', payload.text)
      break
    case 'message.interim':
      if (!payload.already_streamed && typeof payload.text === 'string') text('text', payload.text)
      next.sealed = true
      break
    case 'tool.start':
    case 'tool.complete': {
      const message = assistant()
      const callId = String(payload.tool_id ?? '')
      if (!callId) break
      const index = message.parts.findLastIndex(part => part.type === 'data-tool' && part.data.callId === callId && part.data.state === 'running')
      const previous = index < 0 ? undefined : message.parts[index]
      const old = previous?.type === 'data-tool' ? previous.data : undefined
      const complete = event.type === 'tool.complete'
      const output = payload.result ?? payload.result_text ?? payload.summary
      const tool: ToolActivity = {
        ...old,
        callId,
        name: String(payload.name ?? old?.name ?? 'tool'),
        label: String(payload.context ?? payload.preview ?? old?.label ?? payload.name ?? 'Tool'),
        state: complete ? (toolFailed(output) ? 'failed' : 'completed') : 'running',
        input: payload.args ?? old?.input,
        ...(complete ? { output, duration: typeof payload.duration_s === 'number' ? payload.duration_s : undefined } : {})
      }
      const part = { type: 'data-tool' as const, id: callId, data: tool }
      if (index < 0) message.parts.push(part)
      else message.parts[index] = part
      next.sealed = true
      next.status = 'streaming'
      break
    }
    case 'message.complete': {
      const message = assistant()
      // Final text is authoritative for the final segment, not earlier commentary.
      if (typeof payload.text === 'string' && payload.text) {
        const last = message.parts.at(-1)
        if (!next.sealed && last?.type === 'text') message.parts[message.parts.length - 1] = { type: 'text', text: payload.text, state: 'done' }
        else message.parts.push({ type: 'text', text: payload.text, state: 'done' })
      }
      for (const current of next.messages) {
        current.parts = current.parts.map((part) => {
          if (part.type === 'data-tool' && part.data.state === 'running') {
            return { ...part, data: { ...part.data, state: payload.status === 'interrupted' ? 'interrupted' : 'unavailable' } }
          }
          return part.type === 'text' || part.type === 'reasoning' ? { ...part, state: 'done' } : part
        })
      }
      next.status = payload.status === 'error' ? 'error' : 'ready'
      next.error = typeof payload.error === 'string' ? payload.error : ''
      next.activeId = null
      break
    }
    case 'error':
      next.error = String(payload.message ?? 'Gateway reported an error')
      next.status = 'error'
      break
  }
  return next
}
