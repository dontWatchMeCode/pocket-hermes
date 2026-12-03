/** One grammar for session ids everywhere (gateway allowlist, pins, pin writes). */
export const MAX_SESSION_ID_LENGTH = 200
export const SESSION_ID = new RegExp(`^[\\w.:-]{1,${MAX_SESSION_ID_LENGTH}}$`)
export const MAX_PINS = 500
