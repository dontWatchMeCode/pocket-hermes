import { z } from 'zod'

const session = z.string().regex(/^[\w.:-]{1,200}$/)
const ref = { session_id: session }
const methods = {
  'client.capabilities': z.object({ server_requests: z.literal(true) }).strict(),
  'gateway.ping': z.object({}).strict(),
  'session.create': z.object({
    source: z.literal('gui'),
    close_on_disconnect: z.literal(false),
    idempotency_key: z.string().uuid()
  }).strict(),
  'session.resume': z.object({ ...ref, omit_messages: z.literal(true), close_on_disconnect: z.literal(false) }).strict(),
  'session.active_list': z.object({}).strict(),
  'session.interrupt': z.object(ref).strict(),
  'session.events.since': z.object({ ...ref, last_seen: z.number().int().nonnegative(), replay_epoch: z.string().max(200).optional() }).strict(),
  // The deployed 0.22.5 gateway rejects newer fields (submission_id, clarify_batch)
  // as extra input, so the proxy sends the shape that version accepts.
  'prompt.submit': z.object({
    ...ref,
    text: z.string().trim().min(1).max(100_000)
  }).strict(),
  'clarify.lock': z.object({
    request_id: z.string().min(1).max(200),
    question_id: z.string().min(1).max(200),
    answer: z.string().max(20_000).nullable()
  }).strict()
} as const

const envelope = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().min(1).max(200), z.number().int()]),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).default({})
}).strict()

export function gatewayRequest(value: unknown) {
  const frame = envelope.parse(value)
  if (!Object.hasOwn(methods, frame.method)) throw new Error('Unsupported gateway method')
  const schema = methods[frame.method as keyof typeof methods]
  return { ...frame, params: schema.parse(frame.params) }
}

/**
 * A browser may only upgrade from a page this server actually served, on a host this
 * deployment expects. Same-origin alone is not a rebinding defence (the attacker's host
 * matches itself), so non-loopback hosts must be listed in `NUXT_ALLOWED_HOSTS`.
 */
export function gatewayOriginAllowed(headers: Headers, hosts: string): boolean {
  const raw = headers.get('host')?.toLowerCase()
  const origin = headers.get('origin')
  if (!raw || !origin) return false
  let hostname: string
  let originHost: string
  try {
    // The Host header carries no scheme; parse it against a placeholder.
    const hostUrl = new URL(`${origin.startsWith('https:') ? 'https' : 'http'}://${raw}`)
    hostname = hostUrl.hostname.toLowerCase()
    originHost = new URL(origin).host.toLowerCase()
  } catch {
    return false
  }
  if (originHost !== raw) return false
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1') return true
  return hosts
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean)
    .some(entry => entry === raw || entry === hostname)
}
