/**
 * Tool output reaches the transcript as terminal bytes: colour codes, OSC hyperlinks and
 * cursor movement. Printing them raw puts `[0m` and `]8;;…` in the middle of the text, so
 * the escapes are removed before display, leaving plain visible text.
 *
 * Covers CSI (complete and truncated tails), OSC (hyperlinks, titles, BEL or ST terminated),
 * other DCS/SOS/PM/APC strings, single ESC sequences, stray ESC bytes, and C0 controls other
 * than tab and newline (which are real layout in output).
 */
const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
const ANSI_OSC_RE = new RegExp(`${ESC}\\][\\s\\S]*?(?:${BEL}|${ESC}\\\\)`, 'g')
const ANSI_STRING_RE = new RegExp(`${ESC}[PX^_][\\s\\S]*?(?:${BEL}|${ESC}\\\\)`, 'g')
const ANSI_CSI_RE = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, 'g')
// A sequence cut off at the end of the buffer has no final byte; drop what is left of it.
const ANSI_INCOMPLETE_CSI_RE = new RegExp(`${ESC}\\[[0-?]*[ -/]*(?=${ESC}|\\n|$)`, 'g')
const ANSI_NON_CSI_ESC_SEQ_RE = new RegExp(`${ESC}(?!\\[|\\]|P|X|\\^|_)[ -/]*[0-~]`, 'g')
const ANSI_STRAY_ESC_RE = new RegExp(`${ESC}(?!\\[)[\\s\\S]?`, 'g')
// eslint-disable-next-line no-control-regex -- stripping control bytes is the point
const CONTROL_RE = /[\x00-\x08\x0B\x0C\x0D\x0E-\x1A\x1C-\x1F\x7F]/g

/** Remove every escape sequence and control byte, returning plain visible text. */
export function stripAnsi(text: string) {
  return text
    .replace(ANSI_OSC_RE, '')
    .replace(ANSI_STRING_RE, '')
    .replace(ANSI_INCOMPLETE_CSI_RE, '')
    .replace(ANSI_CSI_RE, '')
    .replace(ANSI_INCOMPLETE_CSI_RE, '')
    .replace(ANSI_NON_CSI_ESC_SEQ_RE, '')
    .replace(ANSI_STRAY_ESC_RE, '')
    .replace(CONTROL_RE, '')
}
