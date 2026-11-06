import { z } from 'zod'
import { readJsonLimited } from '../utils/body'
import { isReadOnly } from '../utils/readonly'
import { isUploadPath } from '../../shared/attachments'
import { requestAllowed } from '../utils/request-limit'
import { discardUpload, isStagedUpload } from '../utils/uploads'

const bodySchema = z.object({ path: z.string().max(4096).refine(isUploadPath) }).strict()

/** Drop a staged file that was never attached. */
export default defineEventHandler(async (event) => {
  if (isReadOnly()) throw createError({ statusCode: 403, statusMessage: 'Read-only mode' })
  if (!requestAllowed(`upload:${getRequestIP(event, { xForwardedFor: false }) ?? 'local'}`, 30)) {
    throw createError({ statusCode: 429, statusMessage: 'Too many uploads' })
  }
  const parsed = bodySchema.safeParse(await readJsonLimited(event, 8_000))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid upload' })
  if (!(await isStagedUpload(parsed.data.path))) throw createError({ statusCode: 400, statusMessage: 'Invalid upload' })
  await discardUpload(parsed.data.path)
  return { ok: true }
})
