import type { GatewayEvent } from '../third_party/hermes/gateway-events.ts'
import { isStoredId, toolFailed, type ChatMessage, type ChatStatus, type ToolActivity } from './chat.ts'
import { oneLine } from './chat-presentation.ts'
import { randomId } from './ids.ts'

export interface TranscriptState {
  messages: ChatMessage[]
  status: ChatStatus
  activeId: string | null
  error: string
  segment: number
  /** Index of the first part written since the last seal (a seal starts a fresh chunk). */
  segmentStart: number
  /** Gateway offset the current chunk starts at; offsets are compared relative to it. */
  segmentBase: number
  sealed: boolean
}

export function transcriptState(messages: ChatMessage[] = []): TranscriptState {
  return { messages, status: 'ready', activeId: null, error: '', segment: 0, segmentStart: 0, segmentBase: 0, sealed: false }
}

type TextPart = Extract<ChatMessage['parts'][number], { type: 'text' }>

/** Streaming reflows whitespace, so comparisons use what the reader sees, not raw bytes. */
const textParts = (message: ChatMessage) => message.parts.filter((part): part is TextPart => part.type === 'text')
const textOf = (message: ChatMessage) => oneLine(textParts(message).map(part => part.text).join(''))

export function isTurnActivity(event: GatewayEvent): boolean {
  return ['message.start', 'message.delta', 'message.interim', 'message.complete',
    'reasoning.delta', 'thinking.delta', 'reasoning.available', 'tool.start', 'tool.complete'].includes(event.type)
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
      next.activeId = `live-${randomId()}`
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
  /** The live bubble, else the turn's last reply bubble: a steer closes the bubble, not the turn. */
  function reply() {
    const live = next.messages.find(message => message.id === next.activeId)
    if (live) return live
    const start = turnStart(next)
    const index = next.messages.findLastIndex((message, at) => at >= start && message.role === 'assistant')
    return index < 0 ? undefined : next.messages[index]
  }
  /** Store a message's new parts, keeping the rest of the transcript referentially stable. */
  function write(message: ChatMessage, parts: ChatMessage['parts']) {
    const index = next.messages.indexOf(message)
    if (index < 0) next.messages.push({ ...message, parts })
    else next.messages[index] = { ...message, parts }
  }
  function withText(message: ChatMessage, part: TextPart, text: string) {
    write(message, message.parts.map(item => (item === part ? { ...part, text, state: 'done' as const } : item)))
  }
  /** Raw text of a bubble's parts through its last tool call; '' when it has none. */
  function textThroughLastTool(message: ChatMessage): string {
    const at = message.parts.findLastIndex(part => part.type === 'data-tool')
    if (at < 0) return ''
    let text = ''
    for (const part of message.parts.slice(0, at + 1)) if (part.type === 'text') text += part.text
    return text
  }

  /**
   * A healthy final states the final segment. When that segment is already on screen — an
   * interim sealed it, or a replay re-sent it — settle it instead of painting it twice.
   */
  function settleFinal(value: string) {
    const message = reply()
    const after = message && next.messages[next.messages.indexOf(message) + 1]
    // A steer row right below closed this bubble: its continuation belongs under the steer,
    // and the steer split below already accounts for everything the reader saw above it.
    const steered = Boolean(message && after && isSteerRow(after))
    // Some terminal frames carry the whole turn's text. Everything through the bubble's last
    // tool call is already on screen, so only what follows that call is new — and a final that
    // stops exactly there leaves the streamed post-call text provisional, never a reply.
    const head = !steered && message ? textThroughLastTool(message) : ''
    if (message && head && value.startsWith(head)) {
      const rest = value.slice(head.length)
      if (!rest.trim()) {
        const at = message.parts.findLastIndex(part => part.type === 'data-tool')
        write(message, [...message.parts.slice(0, at + 1), ...message.parts.slice(at + 1).filter(part => part.type !== 'text')])
        return
      }
      return settleFinal(rest)
    }
    const last = message && textParts(message).at(-1)
    if (message && last) {
      const final = oneLine(value)
      const shown = oneLine(last.text)
      // A cumulative final for the whole bubble is already on screen.
      if (textOf(message) === final) return
      if (shown && shown === final) return
      if (shown && final.startsWith(shown) && !steered) {
        withText(message, last, value)
        return
      }
    }
    const target = next.messages.find(item => item.id === next.activeId) ?? assistant()
    // A steer closed the bubble mid-segment, so the final restates what is now above the
    // steer — all of it, tool rows included: only what follows that text is new below it.
    const above = steeredBubble(next, target)
    const rest = above && segmentRest(textOf(above), value)
    const extra = rest === undefined ? undefined : oneLine(rest)
    const below = textOf(target)
    // Nothing remains, or the split segment already reads as its final below the steer.
    if (extra !== undefined && (!extra || extra === below)) return
    // A remainder that does not continue what is shown below falls through: text is never dropped.
    if (rest !== undefined && extra !== undefined && (!below || extra.startsWith(below))) {
      if (below) {
        const tail = textParts(target).at(-1)
        if (tail && target.parts.at(-1) === tail) withText(target, tail, tail.text + extra.slice(below.length))
        else write(target, [...target.parts, { type: 'text', text: extra.slice(below.length), state: 'done' }])
        return
      }
      write(target, [...target.parts, { type: 'text', text: rest, state: 'done' }])
      return
    }
    const tail = target.parts.at(-1)
    // Past a steer only the remainder is new; the segment's head is already above the steer.
    const part: TextPart = { type: 'text', text: rest ?? value, state: 'done' }
    const parts = !next.sealed && tail?.type === 'text' ? [...target.parts.slice(0, -1), part] : [...target.parts, part]
    write(target, parts)
  }
  /**
   * A stop's completion carries every token the turn retained, not the last segment. Stop has
   * already settled what was painted and dropped the deltas after it, so the buffer may only
   * extend what the reader saw: a shorter or merely different text must never replace it.
   */
  function extendRetained(value: string) {
    const message = reply()
    if (!message) {
      const created = assistant()
      write(created, [{ type: 'text', text: value, state: 'done' }])
      return
    }
    const parts = textParts(message)
    if (!parts.length) {
      write(message, [...message.parts, { type: 'text', text: value, state: 'done' }])
      return
    }
    const final = oneLine(value)
    if (!final || textOf(message).includes(final)) return
    const tail = parts.at(-1)!
    const raw = parts.map(part => part.text).join('')
    // A tool row can trail the text: the buffer's missing tail belongs below it, not grown
    // into the commentary above the card.
    const trailingText = message.parts.at(-1) === tail
    if (value.startsWith(raw) && value.length > raw.length) {
      // Only the missing tail lands in the last part; the rest is already on screen.
      if (trailingText) withText(message, tail, tail.text + value.slice(raw.length))
      else write(message, [...message.parts, { type: 'text', text: value.slice(raw.length), state: 'done' }])
      return
    }
    // A single part can still be replaced wholesale when the buffer extends it verbatim.
    if (trailingText && parts.length === 1 && value.startsWith(tail.text) && value.length > tail.text.length) withText(message, tail, value)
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
    case 'reasoning.available':
      next.status = 'streaming'
      if (typeof payload.text === 'string') text('reasoning', payload.text)
      break
    case 'thinking.delta':
      // Hermes uses thinking.delta for spinner/status rewrites, never transcript reasoning.
      next.status = 'streaming'
      break
    case 'message.interim': {
      if (!payload.already_streamed && typeof payload.text === 'string') {
        // A re-delivered interim can arrive with already_streamed false; identical text is
        // the same sealed segment, not a second one.
        const message = next.messages.find(item => item.id === next.activeId)
        const last = message && textParts(message).at(-1)
        if (!last || oneLine(last.text) !== oneLine(payload.text)) text('text', payload.text)
      }
      next.sealed = true
      break
    }
    case 'tool.start':
    case 'tool.complete': {
      const callId = String(payload.tool_id ?? '')
      if (!callId) break
      // After a reattach mid-turn the call is a stored history row, not part of the live
      // message: finish it there instead of adding a second copy.
      if (event.type === 'tool.complete') {
        const stored = completeStoredCall(next, callId, payload)
        if (stored) {
          if (stored === 'updated') next.status = 'streaming'
          break
        }
      }
      // A start buffered while history loaded can name a call this turn already stored. Ids
      // repeat across turns, so only stored rows after the turn's prompt count.
      if (event.type === 'tool.start' && next.messages
        .slice(turnStart(next))
        .some(message => isStoredId(message.id)
          && message.parts.some(part => part.type === 'data-tool' && part.data.callId === callId))) {
        break
      }
      const message = assistant()
      const index = message.parts.findLastIndex(part => part.type === 'data-tool' && part.data.callId === callId)
      const previous = index < 0 ? undefined : message.parts[index]
      const old = previous?.type === 'data-tool' ? previous.data : undefined
      if (old && Object.hasOwn(old, 'output')) break
      const tool: ToolActivity = {
        ...old,
        callId,
        name: String(payload.name ?? old?.name ?? 'tool'),
        label: String(payload.context ?? payload.preview ?? old?.label ?? payload.name ?? 'Tool'),
        state: 'running',
        input: payload.args ?? old?.input,
        ...(event.type === 'tool.complete' ? toolOutcome(payload) : {})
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
      const status = payload.status
      const partial = payload.partial === true
      const text = typeof payload.text === 'string' ? payload.text : ''
      // A failed turn's `text` is the error string, not a reply: it is surfaced as the error.
      const failed = status === 'error' && !partial
      // Final text is authoritative for the final segment, not earlier commentary. A complete
      // with no text for a turn this client never saw start must not open an empty bubble.
      if (text && !failed && !streamedBeforeSteer(next, text)) {
        const shown = reply()
        // The backend says every word is already on screen; a bubble that missed the deltas
        // (reconnect) still has to take the text.
        const reused = payload.response_reused === true && shown !== undefined && textOf(shown).includes(oneLine(text))
        if (!reused) {
          if (status === 'interrupted' || partial) extendRetained(text)
          else settleFinal(text)
        }
      }
      closeOpenParts(next, status === 'interrupted' ? 'interrupted' : 'unavailable')
      next.status = status === 'error' ? 'error' : 'ready'
      // Keep a gap warning raised during the turn; only a real failure message replaces it.
      if (typeof payload.error === 'string' && payload.error) next.error = payload.error
      else if (failed && text) next.error = text
      next.activeId = null
      break
    }
    case 'error':
      // A failed turn sends no `message.complete`; nothing it started is still running.
      closeOpenParts(next, 'unavailable')
      next.error = String(payload.message ?? 'Gateway reported an error')
      next.status = 'error'
      // The next turn opens its own bubble instead of continuing the failed one.
      next.activeId = null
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

const STEER_PREFIX = 'steer-'

export function isSteerRow(message: Pick<ChatMessage, 'role' | 'id'>) {
  return message.role === 'user' && message.id.startsWith(STEER_PREFIX)
}

/**
 * Show a steer where it landed: after what the turn has streamed so far. The live bubble is
 * closed, so the rest of the reply opens a new one below the steer; a tool still running in
 * the closed bubble finishes there (a steer does not start a turn, see `turnStart`).
 */
export function steerTurn(state: TranscriptState, key: string, text: string): TranscriptState {
  const row: ChatMessage = { id: `${STEER_PREFIX}${key}`, role: 'user', parts: [{ type: 'text', text }] }
  const next: TranscriptState = { ...state, messages: [...state.messages, row], activeId: null }
  // Settle streaming text, not tools: the closed bubble's prose is done, its calls are not.
  next.messages = next.messages.map(message => message.id === state.activeId
    ? { ...message, parts: message.parts.map(part => (part.type === 'text' || part.type === 'reasoning') && part.state === 'streaming' ? { ...part, state: 'done' as const } : part) }
    : message)
  return next
}

/** A turn that ends right after a steer repeats text the bubble above the steer already has. */
function streamedBeforeSteer(state: TranscriptState, text: string) {
  if (state.activeId) return false
  const last = state.messages.findLastIndex(message => !isSteerRow(message))
  const message = state.messages[last]
  if (last === state.messages.length - 1 || message?.role !== 'assistant') return false
  const part = message.parts.findLast(part => part.type === 'text')
  return part?.type === 'text' && part.text === text
}

/** The bubble a steer split off from `target`: everything it already showed stays above. */
function steeredBubble(state: TranscriptState, target: ChatMessage) {
  let at = state.messages.indexOf(target) - 1
  if (at < 0) return
  let steered = false
  while (at >= 0 && isSteerRow(state.messages[at]!)) {
    steered = true
    at--
  }
  const above = steered ? state.messages[at] : undefined
  return above?.role === 'assistant' ? above : undefined
}

/** What a final leaves of a segment the reader already sees above a steer. */
function segmentRest(shown: string, value: string) {
  if (!shown) return
  if (value.startsWith(shown)) return value.slice(shown.length)
  const prefix = oneLine(shown)
  const final = oneLine(value)
  return prefix && final.startsWith(prefix) ? final.slice(prefix.length) : undefined
}

/**
 * The current turn's rows start after its prompt. A queued prompt kept below the live bubble
 * does not start it, and neither does a steer.
 */
function turnStart(state: TranscriptState) {
  const live = state.messages.findIndex(message => message.id === state.activeId)
  const end = live < 0 ? state.messages.length : live
  return state.messages.findLastIndex((message, index) => index < end && message.role === 'user' && !isSteerRow(message)) + 1
}

function toolOutcome(payload: Record<string, unknown>): Pick<ToolActivity, 'output' | 'state' | 'duration'> {
  const output = payload.result ?? payload.result_text ?? payload.summary
  return { output, state: toolFailed(output) ? 'failed' : 'completed', duration: typeof payload.duration_s === 'number' ? payload.duration_s : undefined }
}

function completeStoredCall(state: TranscriptState, callId: string, payload: Record<string, unknown>): 'updated' | 'duplicate' | false {
  if (state.messages.find(message => message.id === state.activeId)?.parts.some(part => part.type === 'data-tool' && part.data.callId === callId && part.data.state === 'running')) return false
  // Ids repeat across turns: an earlier turn's unfinished call is not this one.
  const start = turnStart(state)
  for (let index = state.messages.length - 1; index >= start; index--) {
    const message = state.messages[index]!
    const at = message.parts.findIndex(part => part.type === 'data-tool' && part.data.callId === callId)
    if (at < 0) continue
    const part = message.parts[at]!
    if (part.type !== 'data-tool') return false
    if (Object.hasOwn(part.data, 'output')) return 'duplicate'
    const parts = [...message.parts]
    parts[at] = { ...part, data: { ...part.data, ...toolOutcome(payload) } }
    state.messages[index] = { ...message, parts }
    return 'updated'
  }
  return false
}
