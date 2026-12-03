import { MAX_ATTACHMENT_BYTES } from '../../shared/attachments.ts'

const MAX_MEDIA_JSON = 32 * 1024 * 1024
let reading = 0
const waiting: Array<() => void> = []

/** Bound aggregate base64 memory; a small queue lets normal image grids finish. */
export async function withMediaRead<T>(read: () => Promise<T>): Promise<T> {
  if (reading >= 1) {
    if (waiting.length >= 16) throw Object.assign(new Error('Too many image requests'), { statusCode: 429 })
    await new Promise<void>((resolve) => {
      waiting.push(resolve)
    })
  } else reading++
  try {
    return await read()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else reading--
  }
}

async function readBounded(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing image response')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new Error('Image response is too large')
      chunks.push(value)
    }
  } finally {
    await reader.cancel()
  }
  return Buffer.concat(chunks)
}

const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }

/** A staged upload as raw bytes; the type comes from the checked extension, never upstream. */
export async function readStagedImage(response: Response, path: string): Promise<{ mime: string, bytes: Buffer }> {
  const mime = IMAGE_MIME[path.split('.').at(-1)!.toLowerCase()]
  if (!mime) throw new Error('Not an image path')
  return { mime, bytes: await readBounded(response, MAX_ATTACHMENT_BYTES) }
}

/** Bound the authenticated upstream JSON before parsing its base64 image. */
export async function readMediaImage(response: Response): Promise<{ mime: string, bytes: Buffer }> {
  const result = JSON.parse((await readBounded(response, MAX_MEDIA_JSON)).toString('utf8')) as { data_url?: unknown }
  const match = typeof result?.data_url === 'string'
    ? /^data:(image\/(?:png|jpeg|gif|webp|bmp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(result.data_url)
    : null
  if (!match) throw new Error('Invalid image response')
  return { mime: match[1]!, bytes: Buffer.from(match[2]!, 'base64') }
}
