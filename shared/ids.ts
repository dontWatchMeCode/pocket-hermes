/** `crypto.randomUUID` needs a secure context; a plain-http tailnet address throws. */
export function randomId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
