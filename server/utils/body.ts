import { MAX_PINS, MAX_SESSION_ID_LENGTH } from './session-id.ts'

/** One place for body caps: the guard refuses early, each reader enforces its own. */
export const MAX_BODY_BYTES = 64_000
export const MAX_LOG_BODY_BYTES = 64_000
export const MAX_CHAT_STYLE_BODY_BYTES = 2_000
export const MAX_PIN_BODY_BYTES = MAX_PINS * (MAX_SESSION_ID_LENGTH + 3) + 32

/** Read a JSON body with a hard byte cap: `readBody` buffers whatever arrives. */
export async function readJsonLimited<T = unknown>(event: Parameters<typeof readBody>[0], maxBytes: number): Promise<T> {
  const declared = Number(getRequestHeader(event, 'content-length') ?? 0)
  if (declared > maxBytes) {
    throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of event.node.req) {
    size += (chunk as Buffer).length
    if (size > maxBytes) {
      throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
    }
    chunks.push(chunk as Buffer)
  }
  if (!chunks.length) return {} as T
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T
  } catch {
    throw createError({ statusCode: 400, statusMessage: 'Invalid JSON body' })
  }
}
