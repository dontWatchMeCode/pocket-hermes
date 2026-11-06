/**
 * Composer triggers for the gateway's slash/at completion RPCs. Pure so the
 * caret rules can be tested without a DOM: a `/` only counts on the first line
 * of the prompt, an `@` only at a token boundary.
 */
export interface ComposerTrigger {
  kind: 'slash' | 'mention'
  /** Absolute index of the `/` or `@` in the text. */
  start: number
  /** Slash: the whole line up to the caret. Mention: text after `@`. */
  query: string
}

export function composerTrigger(text: string, caret: number): ComposerTrigger | null {
  const position = Math.max(0, Math.min(caret, text.length))
  const before = text.slice(0, position)

  // Slash commands only parse at position 0, and only on the first line.
  if (before.startsWith('/') && !before.includes('\n')) {
    return { kind: 'slash', start: 0, query: before }
  }

  const match = /(?:^|\s)@([^\s@]*)$/.exec(before)
  if (match) {
    return { kind: 'mention', start: position - match[1]!.length - 1, query: match[1]! }
  }
  return null
}

/** Replace one trigger token (start..caret) with an accepted row. */
export function insertCompletion(
  text: string,
  trigger: ComposerTrigger,
  caret: number,
  insertion: string
): { caret: number, text: string } {
  const next = `${text.slice(0, trigger.start)}${insertion}${text.slice(caret)}`
  return { text: next, caret: trigger.start + insertion.length }
}

/** `command.dispatch` only serves quick/plugin/bundle/skill commands; built-ins fall back. */
export function isBuiltinDispatchRefusal(message: string): boolean {
  return /not a quick\/plugin\/(?:bundle\/)?skill command/i.test(message)
}
