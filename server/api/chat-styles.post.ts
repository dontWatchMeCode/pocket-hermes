import { z } from 'zod'
import { CHAT_COLORS, CHAT_ICONS } from '../../shared/chat-style'
import { MAX_CHAT_STYLE_BODY_BYTES } from '../utils/body'
import { setChatStyle } from '../utils/chat-styles'
import { isReadOnly } from '../utils/readonly'
import { SESSION_ID } from '../utils/session-id'

const bodySchema = z.object({
  id: z.string().regex(SESSION_ID),
  style: z.object({
    icon: z.enum(CHAT_ICONS),
    color: z.enum(Object.keys(CHAT_COLORS) as [keyof typeof CHAT_COLORS])
  }).strict().nullable()
}).strict()

/** One chat at a time, like pins: the map is shared, the client never sends a snapshot. */
export default defineEventHandler(async (event) => {
  if (isReadOnly()) {
    throw createError({ statusCode: 403, statusMessage: 'Read-only mode' })
  }
  const parsed = bodySchema.safeParse(await readJsonLimited(event, MAX_CHAT_STYLE_BODY_BYTES))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid chat style' })
  }
  return { styles: await setChatStyle(parsed.data.id, parsed.data.style) }
})
