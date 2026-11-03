/** One grammar for session ids everywhere (gateway allowlist, pins, pin writes). */
export const SESSION_ID = /^[\w.:-]{1,200}$/
export const MAX_PINS = 500
