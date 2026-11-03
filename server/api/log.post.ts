import { z } from 'zod'

const schema = z.object({
  level: z.enum(['error', 'warn']).default('error'),
  message: z.string().max(2000),
  stack: z.string().max(4000).optional(),
  context: z.record(z.string(), z.unknown()).optional()
})

const MAX_BODY_BYTES = 64_000

/** Read at most MAX_BODY_BYTES: a chunked body has no Content-Length to trust. */
async function limitedBody(event: Parameters<typeof readBody>[0]): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of event.node.req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY_BYTES) {
      event.node.req.destroy()
      throw createError({ statusCode: 413, statusMessage: 'Payload too large' })
    }
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Browser-side errors land in the same file as server ones (no devtools on a phone). */
export default defineEventHandler(async (event) => {
  let body: unknown
  try {
    body = JSON.parse(await limitedBody(event))
  } catch {
    throw createError({ statusCode: 400, statusMessage: 'Invalid log payload' })
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid log payload' })
  }
  await logError({
    source: 'client',
    userAgent: getRequestHeader(event, 'user-agent'),
    ...parsed.data
  })
  return { ok: true }
})
