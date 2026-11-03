import { z } from 'zod'
import { isReadOnly } from '../utils/readonly'

const bodySchema = z.object({
  ids: z.array(z.string().regex(/^[\w.:-]{1,200}$/)).max(500)
})

export default defineEventHandler(async (event) => {
  if (isReadOnly()) {
    throw createError({ statusCode: 403, statusMessage: 'Read-only mode' })
  }
  const parsed = bodySchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid pin list' })
  }
  return { ids: await writePins(parsed.data.ids) }
})
