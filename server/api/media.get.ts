import { isImageMediaPath } from '../../shared/media'
import { dashboard } from '../utils/dashboard'
import { readMediaImage, withMediaRead } from '../utils/media'

export default defineEventHandler(async (event) => {
  const path = getQuery(event).path
  if (!isImageMediaPath(path)) throw createError({ statusCode: 400, statusMessage: 'Invalid image path' })
  try {
    // The dashboard enforces resolved media roots, symlink safety and its file-size cap.
    const image = await withMediaRead(async () => {
      const response = await dashboard().request(`/api/media?path=${encodeURIComponent(path)}`)
      if (!response.ok) {
        await response.body?.cancel()
        throw createError({
          statusCode: [400, 403, 404, 413, 415].includes(response.status) ? response.status : 502,
          statusMessage: 'Image is unavailable'
        })
      }
      return readMediaImage(response)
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
