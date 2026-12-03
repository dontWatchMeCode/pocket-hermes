/**
 * Composer triggers for the gateway's slash/at completion RPCs. Pure so the
 * caret rules can be tested without a DOM: a `/` only counts on the first line
 * of the prompt, an `@` only at a token boundary.
 */
export interface ComposerTrigger {
  kind: 'slash' | 'mention'
  /** Absolute index of the `/` or `@` in the text. */
  start: number
  /** End of the token being completed (never before the caret). */
  end: number
  /** Slash: the whole line up to the caret. Mention: text after `@`. */
  query: string
}

export interface ParsedSlashCommand {
  name: string
  arg: string
  /** The line as typed, used for `slash.exec`. */
  raw: string
}

export function isLocalChatCommand(name: string | undefined) {
  return name === 'stop' || name === 'new' || name === 'clear' || name === 'reset'
}

/** The one rule for "this prompt is a slash command": `/` at column 0. */
export function parseSlashCommand(text: string): ParsedSlashCommand | null {
  // A trailing newline from Shift+Enter must not turn a command into prose.
  const line = text.trimEnd()
  if (!line.startsWith('/') || line.startsWith('//')) return null
  const match = /^\/([^\s/]+)(?:[ \t]+([\s\S]*))?$/.exec(line)
  if (!match) return null
  return { name: match[1]!.toLowerCase(), arg: (match[2] ?? '').trim(), raw: line }
}

function tokenEnd(text: string, caret: number): number {
  let end = caret
  while (end < text.length && !/[\s@]/.test(text[end]!)) end++
  return end
}

export function composerTrigger(text: string, caret: number): ComposerTrigger | null {
  const position = Math.max(0, Math.min(caret, text.length))
  const before = text.slice(0, position)

  // The palette opens for a first-line `/` token (including a bare `/` while the
  // user starts typing). Whether it is executable is `parseSlashCommand`'s call.
  if (before.startsWith('/') && !before.startsWith('//') && !before.includes('\n')) {
    return { kind: 'slash', start: 0, end: tokenEnd(text, position), query: before }
  }

  const match = /(?:^|\s)@([^\s@]*)$/.exec(before)
  if (match) {
    const start = position - match[1]!.length - 1
    return { kind: 'mention', start, end: tokenEnd(text, position), query: match[1]! }
  }
  return null
}

/** Replace [start, end) with an accepted row; the caret lands after it. */
export function replaceRange(
  text: string,
  start: number,
  end: number,
  insertion: string
): { caret: number, text: string } {
  const next = `${text.slice(0, start)}${insertion}${text.slice(end)}`
  return { text: next, caret: start + insertion.length }
}

/** Replace the trigger token with an accepted row. */
export function insertCompletion(
  text: string,
  trigger: ComposerTrigger,
  insertion: string
): { caret: number, text: string } {
  return replaceRange(text, trigger.start, trigger.end, insertion)
}

/** Completion labels are rendered verbatim; strip characters that can spoof a path. */
export function cleanCompletionLabel(value: string): string {
  return [...value]
    .filter((char) => {
      const code = char.charCodeAt(0)
      return code >= 32 && !(code >= 0x7f && code <= 0x9f)
        && !(code >= 0x202a && code <= 0x202e) && !(code >= 0x2066 && code <= 0x2069)
        && code !== 0x200e && code !== 0x200f
    })
    .join('')
}

/** `command.dispatch` only serves quick/plugin/bundle/skill commands; built-ins fall back. */
export function isBuiltinDispatchRefusal(message: string): boolean {
  return /not a quick\/plugin\/(?:bundle\/)?skill command/i.test(message)
}
