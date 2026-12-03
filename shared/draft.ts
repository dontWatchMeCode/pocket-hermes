/**
 * Composer drafts kept in `localStorage`: one key per chat id, plus a fixed key for the
 * start page, which has no session yet. Only the typed text is stored — staged files are
 * File objects that cannot survive a reload.
 */
export const DRAFT_KEY_PREFIX = 'hermes-pwa:draft:'
/** The start page's draft id. Session ids are UUID-like, so this never collides. */
export const NEW_DRAFT_ID = 'new'
/**
 * Beyond this a prompt is not a draft but a payload. It is left unsaved instead of being
 * truncated: restoring half of a prompt would send half of a prompt.
 */
export const DRAFT_MAX_CHARS = 100_000

export function draftKey(id: string): string {
  return `${DRAFT_KEY_PREFIX}${id}`
}

/** What to store, or null to clear the key (empty, whitespace-only, or too large). */
export function draftToStore(text: string): string | null {
  if (!text.trim() || text.length > DRAFT_MAX_CHARS) return null
  return text
}

/** The stored text unchanged, or '' for a missing, blank, or oversized value. */
export function draftFromStore(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > DRAFT_MAX_CHARS) return ''
  return raw
}
