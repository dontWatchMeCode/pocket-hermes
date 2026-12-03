/**
 * Large-paste policy: a wall of pasted text becomes a `.txt` attachment instead of
 * flooding the composer (and the prompt). Short pastes stay inline.
 */
import { MAX_ATTACHMENTS } from './attachments.ts'

/** Characters beyond which a plain-text paste turns into an attachment. */
export const LARGE_PASTE_CHARS = 3_000

export interface PasteContext {
  /** Chips already staged; the attachment limit applies to the paste too. */
  existing: number
  /** Attaching is available at all (not read-only, not sending). */
  attachable: boolean
}

export function shouldAttachPaste(text: string, context: PasteContext): boolean {
  return context.attachable
    && context.existing < MAX_ATTACHMENTS
    && text.length > LARGE_PASTE_CHARS
}

/** The name every converted paste gets; the index keeps two pastes apart in the chips. */
export function pastedTextName(index: number): string {
  return `pasted-text-${index}.txt`
}
