import { z } from 'zod'

const schema = z.object({
  level: z.enum(['error', 'warn']).default('error'),
  message: z.string().max(2000),
  stack: z.string().max(4000).optional(),
  context: z.record(z.string(), z.unknown()).optional()
})

/** Browser-side errors land in the same file as server ones (no devtools on a phone). */
export default defineEventHandler(async (event) => {
  const body = await readBody(event)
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
