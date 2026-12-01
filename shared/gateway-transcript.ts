import type { GatewayEvent } from '../third_party/hermes/gateway-events.ts'
import { toolFailed, type ChatMessage, type ChatStatus, type ToolActivity } from './chat.ts'

export interface TranscriptState {
  messages: ChatMessage[]
  status: ChatStatus
  activeId: string | null
  error: string
  sequence: number
  segment: number
  /** Index of the first part written since the last seal (a seal starts a fresh chunk). */
  segmentStart: number
  /** Gateway offset the current chunk starts at; offsets are compared relative to it. */
  segmentBase: number
  sealed: boolean
}

export function transcriptState(messages: ChatMessage[] = []): TranscriptState {
  return { messages, status: 'ready', activeId: null, error: '', sequence: 0, segment: 0, segmentStart: 0, segmentBase: 0, sealed: false }
}

/** Presentation reducer; request correlation, heartbeat and replay belong to Desktop's client. */
export function applyGatewayEvent(state: TranscriptState, event: GatewayEvent): TranscriptState {
  // Copy only what changes: the transcript can be thousands of parts long, and this runs
  // once per streamed token.
  const next: TranscriptState = { ...state, messages: [...state.messages] }
  const payload = (event.payload ?? {}) as Record<string, unknown>
  function assistant() {
    let message = next.messages.find(message => message.id === next.activeId)
    if (!message) {
      next.activeId = `live-${event.session_id}-${++next.sequence}`
      message = { id: next.activeId, role: 'assistant', parts: [] }
      next.messages = [...next.messages, message]
      next.sealed = false
      next.segment = 0
      next.segmentStart = 0
      next.segmentBase = 0
      return message
    }
    // Give the touched message a fresh parts array, leaving the rest referentially stable.
    const index = next.messages.indexOf(message)
    if (message.parts === state.messages[index]?.parts) {
      message = { ...message, parts: [...message.parts] }
      next.messages[index] = message
    }
    return message
  }
  function text(type: 'text' | 'reasoning', value: string, offset?: number, segment?: number) {
    // An empty chunk is a boundary marker, not transcript content.
    if (!value) return
    const message = assistant()
    if (segment !== undefined && segment !== next.segment) {
      next.segment = segment
      // A new segment always opens its own part; the old text must not be extended.
      next.sealed = true
      next.segmentStart = message.parts.length
      next.segmentBase = offset ?? 0
    }
    const last = message.parts.at(-1)
    const append = !next.sealed && last?.type === type
    if (append && last) {
      // Hermes offsets count UTF-16 units already sent for this chunk's segment; a seal
      // (tool row, interim) starts a new chunk, so measure from there.
      let sent = 0
      for (let index = next.segmentStart; index < message.parts.length; index++) {
        const part = message.parts[index]
        if (part?.type === type) sent += part.text.length
      }
      if (offset !== undefined) {
        const applied = offset - next.segmentBase
        if (applied > sent) {
          next.error = 'A stream segment was missed. Reload to refresh the conversation.'
          return
        }
        const chunk = value.slice(Math.max(0, sent - applied))
        if (chunk) message.parts[message.parts.length - 1] = { ...last, text: last.text + chunk }
      } else {
        message.parts[message.parts.length - 1] = { ...last, text: last.text + value }
      }
    } else {
      // A fresh part starts the segment timeline at this chunk's own offset, which is what
      // makes a resume snapshot at segment N work: the snapshot is not its prefix.
      next.segmentStart = message.parts.length
      if (offset !== undefined) next.segmentBase = offset
      // Only the newest text/reasoning part is live: answer text after a thought ends it.
      message.parts = message.parts.map(part => (part.type === 'text' || part.type === 'reasoning') && part.state === 'streaming'
        ? { ...part, state: 'done' as const }
        : part)
      message.parts.push({ type, text: value, state: 'streaming' })
    }
    next.sealed = false
  }
  switch (event.type) {
    case 'message.start':
      next.status = 'streaming'
      assistant()
      break
    case 'message.delta':
      next.status = 'streaming'
      // `text: null` is the contract's segment boundary; the next chunk opens a fresh part.
      if (payload.text === null) next.sealed = true
      else if (typeof payload.text === 'string') text('text', payload.text, typeof payload.offset === 'number' ? payload.offset : undefined, typeof payload.segment === 'number' ? payload.segment : undefined)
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
      const callId = String(payload.tool_id ?? '')
      if (!callId) break
      // After a reattach mid-turn the call is a stored history row, not part of the live
      // message: finish it there instead of adding a second copy.
      if (event.type === 'tool.complete' && completeStoredCall(next, callId, payload)) {
        next.status = 'streaming'
        break
      }
      const message = assistant()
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
      // A tool row seals the open text so the next delta starts its own part, but it does
      // not advance the segment number.
      next.sealed = true
      next.status = 'streaming'
      break
    }
    case 'message.complete': {
      // Final text is authoritative for the final segment, not earlier commentary. A complete
      // with no text for a turn this client never saw start must not open an empty bubble.
      if (typeof payload.text === 'string' && payload.text) {
        const message = assistant()
        const last = message.parts.at(-1)
        if (!next.sealed && last?.type === 'text') message.parts[message.parts.length - 1] = { type: 'text', text: payload.text, state: 'done' }
        else message.parts.push({ type: 'text', text: payload.text, state: 'done' })
      }
      closeOpenParts(next, payload.status === 'interrupted' ? 'interrupted' : 'unavailable')
      next.status = payload.status === 'error' ? 'error' : 'ready'
      // Keep a gap warning raised during the turn; only a real failure message replaces it.
      if (typeof payload.error === 'string' && payload.error) next.error = payload.error
      next.activeId = null
      break
    }
    case 'error':
      // A failed turn sends no `message.complete`; nothing it started is still running.
      closeOpenParts(next, 'unavailable')
      next.error = String(payload.message ?? 'Gateway reported an error')
      next.status = 'error'
      break
  }
  return next
}

/** Settle every live part: spinners must not outlive the turn that started them. */
export function closeOpenParts(state: TranscriptState, toolState: 'interrupted' | 'unavailable') {
  state.messages = state.messages.map((message) => {
    if (!message.parts.some(part => part.type === 'data-tool' ? part.data.state === 'running' : (part.type === 'text' || part.type === 'reasoning') && part.state === 'streaming')) return message
    return {
      ...message,
      parts: message.parts.map((part) => {
        if (part.type === 'data-tool' && part.data.state === 'running') return { ...part, data: { ...part.data, state: toolState } }
        return (part.type === 'text' || part.type === 'reasoning') && part.state === 'streaming' ? { ...part, state: 'done' as const } : part
      })
    }
  })
}

function completeStoredCall(state: TranscriptState, callId: string, payload: Record<string, unknown>): boolean {
  if (state.messages.find(message => message.id === state.activeId)?.parts.some(part => part.type === 'data-tool' && part.data.callId === callId && part.data.state === 'running')) return false
  for (let index = state.messages.length - 1; index >= 0; index--) {
    const message = state.messages[index]!
    const at = message.parts.findIndex(part => part.type === 'data-tool' && part.data.callId === callId && !Object.hasOwn(part.data, 'output'))
    if (at < 0) continue
    const part = message.parts[at]!
    if (part.type !== 'data-tool') return false
    const output = payload.result ?? payload.result_text ?? payload.summary
    const parts = [...message.parts]
    parts[at] = { ...part, data: { ...part.data, output, state: toolFailed(output) ? 'failed' : 'completed', duration: typeof payload.duration_s === 'number' ? payload.duration_s : undefined } }
    state.messages[index] = { ...message, parts }
    return true
  }
  return false
}

/** A resumed running turn: its stored calls without a result are still running, not lost. */
export function reopenRunningCalls(messages: ChatMessage[]): ChatMessage[] {
  const start = messages.findLastIndex(message => message.role === 'user') + 1
  return messages.map((message, index) => index < start || !message.parts.some(part => part.type === 'data-tool' && !Object.hasOwn(part.data, 'output'))
    ? message
    : { ...message, parts: message.parts.map(part => part.type === 'data-tool' && !Object.hasOwn(part.data, 'output') ? { ...part, data: { ...part.data, state: 'running' as const } } : part) })
}
