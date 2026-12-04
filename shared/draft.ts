/**
 * Composer drafts kept in `localStorage`: one key per chat id, plus a fixed key for the
 * start page, which has no session yet. Only the typed text is stored — staged files are
 * File objects that cannot survive a reload — together with the moment it was typed, so an
 * abandoned draft does not live in the store forever.
 */
export const DRAFT_KEY_PREFIX = 'hermes-pwa:draft:'
/** The start page's draft id. Session ids are UUID-like, so this never collides. */
export const NEW_DRAFT_ID = 'new'

/** Drop another page's stored draft — the chat page consuming a start-page handoff. */
export function forgetDraftOf(id: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(draftKey(id))
  } catch {
    // Unreadable storage leaves a stale draft; expiry pruning will take it.
  }
}
/**
 * Beyond this a prompt is not a draft but a payload. It is left unsaved instead of being
 * truncated: restoring half of a prompt would send half of a prompt.
 */
export const DRAFT_MAX_CHARS = 100_000
/** A draft is a scratch note, not an archive; a week is long enough to come back to it. */
export const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export function draftKey(id: string): string {
  return `${DRAFT_KEY_PREFIX}${id}`
}

/** What a mount does with a draft entry: drop it, leave the last copy, or overwrite it. */
export type DraftWrite
  = | { action: 'remove' }
  /** Over the cap: the last saved copy stays, since clearing it would lose the good text. */
    | { action: 'keep' }
    | { action: 'store', value: string }

/** The storage value for this text, or what to do with the key instead. */
export function draftWrite(text: string, at: number = Date.now()): DraftWrite {
  if (!text.trim()) return { action: 'remove' }
  if (text.length > DRAFT_MAX_CHARS) return { action: 'keep' }
  return { action: 'store', value: JSON.stringify({ text, at }) }
}

/** The stored text, or '' for a missing, stale, oversized or unreadable value. */
export function draftFromStore(raw: string | null | undefined, now: number = Date.now()): string {
  if (typeof raw !== 'string' || !raw) return ''
  let entry: unknown
  try {
    entry = JSON.parse(raw)
  } catch {
    return ''
  }
  if (!entry || typeof entry !== 'object') return ''
  const { text, at } = entry as { text?: unknown, at?: unknown }
  if (typeof text !== 'string' || typeof at !== 'number' || !Number.isFinite(at)) return ''
  if (!text.trim() || text.length > DRAFT_MAX_CHARS) return ''
  if (now - at > DRAFT_MAX_AGE_MS) return ''
  return text
}

/**
 * Draft keys a mount may delete: anything older than the cap, or a value this reader cannot
 * use. One pass over the store keeps abandoned chats from piling up.
 */
export function staleDraftKeys(entries: Iterable<{ key: string, value: string | null }>, now: number): string[] {
  const stale: string[] = []
  for (const { key, value } of entries) {
    if (!key.startsWith(DRAFT_KEY_PREFIX) || value === null) continue
    if (!draftFromStore(value, now)) stale.push(key)
  }
  return stale
}
