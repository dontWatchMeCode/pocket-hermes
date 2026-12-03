import { z } from 'zod'
import { MAX_PIN_BODY_BYTES } from '../utils/body'
import { MAX_PINS, SESSION_ID } from '../utils/session-id'
import { orderPins, setPin } from '../utils/pins'
import { isReadOnly } from '../utils/readonly'

const bodySchema = z.union([
  z.object({ id: z.string().regex(SESSION_ID), pinned: z.boolean() }).strict(),
  z.object({ order: z.array(z.string().regex(SESSION_ID)).max(MAX_PINS) }).strict()
])

/**
 * Toggle one pin, or reorder: the list is shared, so a reorder is merged into what is stored
 * (never a snapshot that could drop or revive a pin).
 */
export default defineEventHandler(async (event) => {
  if (isReadOnly()) {
    throw createError({ statusCode: 403, statusMessage: 'Read-only mode' })
  }
  const parsed = bodySchema.safeParse(await readJsonLimited(event, MAX_PIN_BODY_BYTES))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid pin request' })
  }
  const body = parsed.data
  return { ids: 'order' in body ? await orderPins(body.order) : await setPin(body.id, body.pinned) }
})
