/** One grammar for session ids everywhere (gateway allowlist, pins, pin writes, dashboard reads). */
export const MAX_SESSION_ID_LENGTH = 200

/**
 * `.` and `..` are directory names, not ids: they survive `encodeURIComponent`, so a pin or a
 * route carrying one would make the server read `GET /api/` or a parent path. No real id
 * contains `..`, so every dotted segment is refused.
 */
export const SESSION_ID = new RegExp(`^(?!\\.$)(?!.*\\.\\.)[\\w.:-]{1,${MAX_SESSION_ID_LENGTH}}$`)

export const MAX_PINS = 500

/** Whether an untrusted value may name a chat. */
export function isSessionId(id: unknown): id is string {
  return typeof id === 'string' && SESSION_ID.test(id)
}
