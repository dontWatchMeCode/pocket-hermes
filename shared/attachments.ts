/**
 * Composer attachments. Bytes leave the browser only when the user sends: each file is read
 * once, attached to the live session over JSON-RPC, and the returned reference is prepended to
 * the prompt text (the same convention as Desktop's `file.attach` / `image.attach`).
 */
export const MAX_ATTACHMENTS = 4
export const MAX_ATTACHMENT_NAME = 120
export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024
/** Base64 grows by 4/3; leave room for the `data:` prefix and JSON envelope. */
export const MAX_ATTACHMENT_DATA_URL = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 1024

export type AttachmentKind = 'file' | 'image'

export interface AttachmentFacts {
  name: string
  size: number
  type: string
}

export function attachmentKind(type: string): AttachmentKind {
  return type.toLowerCase().startsWith('image/') ? 'image' : 'file'
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
  return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

/** Why a picked file cannot be attached, or null. The count is checked by the caller. */
/** Why a name cannot be staged. One rule for the picker, the upload route and the proxy. */
export function attachmentNameProblem(name: string): string | null {
  if (!name.trim()) return 'That file has no name.'
  if (name.length > MAX_ATTACHMENT_NAME) return `${name.slice(0, 40)}… has a name that is too long.`
  if (name === '.' || name === '..' || /[\\/]/.test(name)) {
    return 'That file name contains characters the gateway cannot store.'
  }
  if ([...name].some(char => char.charCodeAt(0) < 32)) {
    return 'That file name contains characters the gateway cannot store.'
  }
  return null
}

export function attachmentRejectReason(file: AttachmentFacts, existingCount: number): string | null {
  const problem = attachmentNameProblem(file.name)
  if (problem) return problem
  if (!file.size) return `${file.name} is empty.`
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return `${file.name} is larger than ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MiB.`
  }
  if (existingCount >= MAX_ATTACHMENTS) return `You can attach at most ${MAX_ATTACHMENTS} files.`
  return null
}

/** Decoded size of base64 text, including a leading `data:…;base64,` wrapper. */
export function base64Bytes(value: string): number {
  const comma = value.indexOf(',')
  const encoded = (comma >= 0 ? value.slice(comma + 1) : value).replace(/\s+/g, '')
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor(encoded.length * 3 / 4) - padding)
}

/** The one spelling a staged file gets: same name on disk, in the chip and in the RPC. */
export function sanitizeAttachmentName(name: string): string {
  const clean = [...name.replace(/[\\/]/g, '-').replace(/\.{2,}/g, '.')]
    .filter(char => char.charCodeAt(0) >= 32)
    .join('')
    .trim()
    .slice(0, MAX_ATTACHMENT_NAME)
  return clean && clean !== '.' && clean !== '..' ? clean : 'file'
}

export function attachmentLabel(items: readonly { name: string }[]): string {
  return items.map(item => item.name).join(', ')
}

/** The RPC that copies one staged file into the session; kept pure so it is testable. */
export function attachmentRequest(
  kind: AttachmentKind,
  sessionId: string,
  name: string,
  path: string
): { method: 'file.attach' | 'image.attach', params: Record<string, string> } {
  return kind === 'image'
    ? { method: 'image.attach', params: { session_id: sessionId, path } }
    : { method: 'file.attach', params: { session_id: sessionId, name, path } }
}

/** The transport prompt: attachment references first, then what the user typed. */
export function promptWithAttachments(text: string, refs: readonly string[]): string {
  return [refs.filter(ref => ref.trim()).join('\n'), text.trim()].filter(Boolean).join('\n\n')
}

/** Only an absolute path Nitro staged can be attached or deleted. */
export function isUploadPath(value: string): boolean {
  if (!value.startsWith('/') || value.includes('%') || value.includes('\\')) return false
  if (value.split('/').includes('..')) return false
  if ([...value].some(char => char.charCodeAt(0) < 32)) return false
  return /^\/.+\/uploads\/pwa-[0-9a-f-]{36}-[^/]{1,120}$/.test(value)
}

export interface StagedFile {
  path: string
  /** Epoch seconds (dashboard listing) or milliseconds; anything else is skipped. */
  mtime?: unknown
}

/** Which staging files the sweep may delete: old ones first, then the overflow. */
export function stagedDeletionPlan(
  entries: readonly StagedFile[],
  now: number,
  maxAgeMs: number,
  maxFiles: number
): string[] {
  const valid = entries
    .map((entry) => {
      const raw = Number(entry.mtime)
      if (!Number.isFinite(raw) || raw <= 0) return null
      const ms = raw > 1e12 ? raw : raw * 1000
      return { path: entry.path, ms }
    })
    .filter((entry): entry is { path: string, ms: number } => !!entry && isUploadPath(entry.path))
    .sort((a, b) => a.ms - b.ms)
  return valid
    .filter((entry, index) => now - entry.ms >= maxAgeMs || valid.length - index > maxFiles)
    .map(entry => entry.path)
}
