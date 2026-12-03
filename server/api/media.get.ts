import { isImageMediaPath } from '../../shared/media'
import { dashboard } from '../utils/dashboard'
import { readMediaImage, readStagedImage, withMediaRead } from '../utils/media'
import { isStagedUpload } from '../utils/uploads'

export default defineEventHandler(async (event) => {
  const path = getQuery(event).path
  if (!isImageMediaPath(path)) throw createError({ statusCode: 400, statusMessage: 'Invalid image path' })
  try {
    // The dashboard enforces resolved media roots, symlink safety and its file-size cap.
    // Images the user attached sit in this app's staging dir, outside those roots: only
    // that dir is read through the file manager.
    const image = await withMediaRead(async () => {
      const staged = await isStagedUpload(path)
      const response = await dashboard().request(`${staged ? '/api/files/download' : '/api/media'}?path=${encodeURIComponent(path)}`)
      if (!response.ok) {
        await response.body?.cancel()
        throw createError({
          statusCode: [400, 403, 404, 413, 415].includes(response.status) ? response.status : 502,
          statusMessage: 'Image is unavailable'
        })
      }
      return staged ? readStagedImage(response, path) : readMediaImage(response)
    })
    setResponseHeaders(event, {
      'Content-Type': image.mime,
      'Cache-Control': 'private, no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff'
    })
    return image.bytes
  } catch (cause) {
    if ((cause as { statusCode?: number }).statusCode) throw cause
    throw createError({ statusCode: 502, statusMessage: 'Image is unavailable' })
  }
})
