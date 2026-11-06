import { z } from 'zod'
import { attachmentNameProblem, base64Bytes, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_DATA_URL } from '../../shared/attachments'
import { readJsonLimited } from '../utils/body'
import { isReadOnly } from '../utils/readonly'
import { requestAllowed } from '../utils/request-limit'
import { MAX_UPLOAD_BODY, stageUpload } from '../utils/uploads'

const bodySchema = z.object({
  name: z.string().trim().min(1).max(120).refine(name => attachmentNameProblem(name) === null),
  data_url: z.string().min(8).max(MAX_ATTACHMENT_DATA_URL).regex(/^data:[^,]+;base64,/)
}).strict()

// A 22 MB body is decoded into a 16 MiB buffer before forwarding; two at a time keeps the
// peak bounded on a small box.
let inFlight = 0

/**
 * Stage one picked file under the gateway's managed root so `file.attach` / `image.attach`
 * can copy it into the session. The browser sends bytes here, never a server path.
 */
export default defineEventHandler(async (event) => {
  if (isReadOnly()) throw createError({ statusCode: 403, statusMessage: 'Read-only mode' })
  if (!requestAllowed(`upload:${getRequestIP(event, { xForwardedFor: false }) ?? 'local'}`, 30)) {
    throw createError({ statusCode: 429, statusMessage: 'Too many uploads' })
  }
  if (inFlight >= 2) {
    event.node.req.resume()
    throw createError({ statusCode: 429, statusMessage: 'Another upload is in progress' })
  }
  inFlight++
  try {
    // A stalled body must not hold one of the two slots forever.
    event.node.req.setTimeout(120_000)
    const parsed = bodySchema.safeParse(await readJsonLimited(event, MAX_UPLOAD_BODY))
    if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Invalid upload' })
    if (base64Bytes(parsed.data.data_url) > MAX_ATTACHMENT_BYTES) {
      throw createError({ statusCode: 413, statusMessage: 'File is too large' })
    }
    return await stageUpload(parsed.data.name, parsed.data.data_url)
  } finally {
    inFlight--
  }
})
