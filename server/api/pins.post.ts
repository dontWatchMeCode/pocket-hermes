import { z } from 'zod'
import { MAX_PIN_BODY_BYTES } from '../utils/body'
import { SESSION_ID } from '../utils/session-id'
import { setPin } from '../utils/pins'
import { isReadOnly } from '../utils/readonly'

const bodySchema = z.object({
  id: z.string().regex(SESSION_ID),
  pinned: z.boolean()
}).strict()

/** Toggle one pin server-side: the list is shared, so the client never sends a whole snapshot. */
export default defineEventHandler(async (event) => {
  if (isReadOnly()) {
    throw createError({ statusCode: 403, statusMessage: 'Read-only mode' })
  }
  const parsed = bodySchema.safeParse(await readJsonLimited(event, MAX_PIN_BODY_BYTES))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid pin request' })
  }
  return { ids: await setPin(parsed.data.id, parsed.data.pinned) }
})
