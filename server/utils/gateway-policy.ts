import { z } from 'zod'

import { attachmentNameProblem, isUploadPath, MAX_ATTACHMENT_NAME } from '../../shared/attachments.ts'
import { SESSION_ID } from './session-id.ts'

const session = z.string().regex(SESSION_ID)
// The name is echoed into the gateway-built reference, so path separators and control
// characters have no business here. 255 bytes is the gateway's own filename cap.
const attachmentName = z.string().trim().min(1).max(MAX_ATTACHMENT_NAME)
  .refine(name => attachmentNameProblem(name) === null, 'Invalid file name')
// Only the path Nitro staged can be attached; the browser cannot name a server file.
const stagedPath = z.string().max(4096).refine(isUploadPath, 'Not a staged upload')
const ref = { session_id: session }
/** Allowlisted methods, with the ones that change state on the box marked alongside. */
export const gatewayMethods = {
  'client.capabilities': z.object({ server_requests: z.literal(true) }).strict(),
  'gateway.ping': z.object({}).strict(),
  'session.create': z.object({
    source: z.literal('gui'),
    close_on_disconnect: z.literal(false),
    idempotency_key: z.string().uuid()
  }).strict(),
  'session.resume': z.object({ ...ref, omit_messages: z.literal(true), close_on_disconnect: z.literal(false) }).strict(),
  'session.interrupt': z.object(ref).strict(),
  // Mid-turn text the model reads after its running tool; the turn is not interrupted.
  'session.steer': z.object({ ...ref, text: z.string().trim().min(1).max(100_000) }).strict(),
  'session.active_list': z.object({}).strict(),
  'subagent.list': z.object(ref).strict(),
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
  }).strict(),
  // Staging is path-only: Nitro uploads the bytes and the browser just echoes the path it
  // was given. Inline data URLs are deliberately absent from this surface.
  'file.attach': z.object({ ...ref, name: attachmentName, path: stagedPath }).strict(),
  'image.attach': z.object({ ...ref, path: stagedPath }).strict(),
  // Undo a staged image the user removed after a failed send. The path is the one the
  // gateway returned; it is session-scoped there, so this cannot reach another chat.
  'image.detach': z.object({ ...ref, path: z.string().min(1).max(4096) }).strict(),
  // `/` and `@` completions. Reads only; execution is gated as a mutation below.
  'complete.slash': z.object({ text: z.string().max(2_000).optional(), session_id: session.optional() }).strict(),
  'complete.path': z.object({
    word: z.string().max(2_000).optional(),
    session_id: session.optional()
  }).strict(),
  'command.dispatch': z.object({
    name: z.string().min(1).max(200),
    arg: z.string().max(20_000).optional(),
    session_id: session.optional()
  }).strict(),
  'slash.exec': z.object({
    session_id: session,
    command: z.string().min(1).max(100_000)
  }).strict()
} as const

// Read-only answers these instead of forwarding them; keep it beside the allowlist so a new
// state-changing method cannot be added without a decision.
export const MUTATION_METHODS = ['prompt.submit', 'session.create', 'session.interrupt', 'session.steer', 'clarify.lock', 'file.attach', 'image.attach', 'image.detach', 'command.dispatch', 'slash.exec'] as const

const envelope = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().min(1).max(200), z.number().int()]),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).default({})
}).strict()

export function gatewayRequest(value: unknown) {
  const frame = envelope.parse(value)
  if (!Object.hasOwn(gatewayMethods, frame.method)) throw new Error('Unsupported gateway method')
  const schema = gatewayMethods[frame.method as keyof typeof gatewayMethods]
  return { ...frame, params: schema.parse(frame.params) }
}
