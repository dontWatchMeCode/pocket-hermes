import { randomUUID } from 'node:crypto'
import { isUploadPath, MAX_ATTACHMENT_DATA_URL, sanitizeAttachmentName, stagedDeletionPlan } from '../../shared/attachments'
import { dashboard } from './dashboard'

/** JSON envelope around the base64 data URL. */
export const MAX_UPLOAD_BODY = MAX_ATTACHMENT_DATA_URL + 4096

/** Staged copies are the gateway's to read, not an archive: old ones are reaped. */
const MAX_STAGED_FILES = 300
const MAX_STAGED_AGE_MS = 7 * 24 * 60 * 60 * 1000
const SWEEP_INTERVAL_MS = 10 * 60 * 1000

let managedRoot: string | undefined
let rootRetryAt = 0
let lastSweep = 0

/** The dashboard's managed root; staging lives under it so `file.attach` can see it. */
async function uploadRoot(): Promise<string> {
  if (managedRoot) return managedRoot
  // A dashboard that is down must not be re-dialled on every attach frame.
  if (Date.now() < rootRetryAt) throw createError({ statusCode: 502, statusMessage: 'Upload target is unavailable' })
  try {
    const response = await dashboard().request('/api/files')
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('Could not find the upload root')
    }
    const data = await response.json() as { root?: unknown }
    if (typeof data.root !== 'string' || !data.root.startsWith('/')) throw new Error('Invalid upload root')
    managedRoot = data.root
    return managedRoot
  } catch {
    rootRetryAt = Date.now() + 5_000
    throw createError({ statusCode: 502, statusMessage: 'Upload target is unavailable' })
  }
}

interface StagedEntry {
  name?: unknown
  path?: unknown
  mtime?: unknown
}

/** Best effort: drop week-old staging files and keep the directory bounded. */
async function sweepStaged(root: string): Promise<void> {
  const now = Date.now()
  if (now - lastSweep < SWEEP_INTERVAL_MS) return
  lastSweep = now
  try {
    const response = await dashboard().request(`/api/files?path=${encodeURIComponent(`${root}/uploads`)}`)
    if (!response.ok) return
    const data = await response.json() as { entries?: StagedEntry[] }
    const staged = (data.entries ?? [])
      .filter((entry): entry is { path: string, mtime?: unknown } =>
        typeof entry.name === 'string' && /^pwa-/.test(entry.name) && typeof entry.path === 'string')
      .map(entry => ({ path: entry.path, mtime: entry.mtime }))
    for (const path of stagedDeletionPlan(staged, now, MAX_STAGED_AGE_MS, MAX_STAGED_FILES)) {
      await discardUpload(path)
    }
  } catch {
    // A failed sweep must not block the upload; the next one retries.
  }
}

/** The proxy's attach check: a path under this box's staging dir, nothing else. */
export async function isStagedUpload(path: string): Promise<boolean> {
  if (!isUploadPath(path)) return false
  try {
    return path.startsWith(`${await uploadRoot()}/uploads/`)
  } catch {
    return false
  }
}

export async function stageUpload(name: string, dataUrl: string): Promise<{ name: string, path: string }> {
  const root = await uploadRoot()
  void sweepStaged(root)
  const clean = sanitizeAttachmentName(name)
  const path = `${root}/uploads/pwa-${randomUUID()}-${clean}`
  const comma = dataUrl.indexOf(',')
  const mime = dataUrl.slice(5, Math.max(5, comma)).replace(/;base64$/, '') || 'application/octet-stream'
  const bytes = Buffer.from(dataUrl.slice(comma + 1), 'base64')
  // The streaming endpoint is the one built for large bodies: JSON data URLs trip its
  // proxy limits and take minutes for a 16 MiB file.
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: mime }), clean)
  form.append('path', path)
  try {
    const response = await dashboard().request('/api/files/upload-stream', {
      method: 'POST',
      body: form,
      // A 16 MiB body over a slow tailnet can take minutes; loopback deployments are quick.
      signal: AbortSignal.timeout(300_000)
    })
    if (!response.ok) throw createError({ statusCode: 502, statusMessage: `${clean} could not be uploaded` })
  } catch (cause) {
    if ((cause as { name?: string }).name === 'TimeoutError' || (cause as { name?: string }).name === 'AbortError') {
      throw createError({ statusCode: 504, statusMessage: `${clean} upload timed out` })
    }
    if ((cause as { statusCode?: number }).statusCode) throw cause
    throw createError({ statusCode: 502, statusMessage: `${clean} could not be uploaded` })
  }
  return { name: clean, path }
}

/** Remove a staged file that no reference points at. */
export async function discardUpload(path: string): Promise<void> {
  if (!(await isStagedUpload(path))) return
  try {
    await dashboard().request('/api/files', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path })
    })
  } catch {
    // Best effort; the sweep retries.
  }
}
