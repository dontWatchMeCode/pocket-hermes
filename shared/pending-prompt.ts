import { isStoredId, type ChatMessage } from './chat.ts'

/**
 * A sent turn whose acknowledgement is outstanding: the text shown (and offered for copying),
 * the prompt that went over the wire, and the newest stored row id when it was sent.
 */
export interface PendingPrompt {
  text: string
  prompt: string
  attached: boolean
  after: number
}

export function parsePendingPrompt(raw: string | null): PendingPrompt | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<Record<keyof PendingPrompt, unknown>> | null
    if (typeof value?.text === 'string' && typeof value.prompt === 'string' && typeof value.after === 'number') {
      return { text: value.text, prompt: value.prompt, attached: value.attached === true, after: value.after }
    }
  } catch {
    // Unreadable: nothing to offer.
  }
  return null
}

export function latestStoredId(messages: ChatMessage[]): number {
  return messages.reduce((latest, message) => isStoredId(message.id) ? Math.max(latest, Number(message.id)) : latest, 0)
}

/**
 * The gateway shows the turn: as a user row stored after the send, or as the running or queued
 * prompt. History keeps the transport prompt (skill expansion, attachment refs), which Hermes
 * may rewrite further (@-expansion, images), so a stored row also counts when it contains the
 * typed text. A running or queued prompt has no position to tell it from another client's turn
 * that merely contains the same words, so it must match exactly.
 */
export function pendingConfirmed(record: PendingPrompt, messages: ChatMessage[], live: (string | null | undefined)[]): boolean {
  const exact = (value: string) => [record.prompt, record.text].includes(value.trim())
  if (live.some(value => value && exact(value))) return true
  return messages.some(message => message.role === 'user' && isStoredId(message.id) && Number(message.id) > record.after
    && (!record.text || exact(messageText(message)) || messageText(message).includes(record.text)))
}

function messageText(message: ChatMessage) {
  return message.parts.map(part => part.type === 'text' ? part.text : '').join('\n')
}
