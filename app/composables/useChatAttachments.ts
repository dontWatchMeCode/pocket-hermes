import type { AttachmentKind } from '~~/shared/attachments'
import { attachmentKind, attachmentRejectReason, sanitizeAttachmentName } from '~~/shared/attachments'
import { randomId } from '~~/shared/ids'

export interface ComposerAttachment {
  id: string
  file: File
  name: string
  size: number
  kind: AttachmentKind
  previewUrl?: string
  /** Set once the gateway has staged it; a retry then reuses the reference. */
  refText?: string
  /** Runtime session the reference belongs to; a resume can return a different one. */
  stagedFor?: string
  /** Gateway path for a staged image, used to detach it if the chip is removed. */
  gatewayPath?: string
}

/**
 * Files picked for the next prompt. They stay local until send: only then are the bytes
 * read and attached, so a removed chip costs nothing and a failed turn can be retried
 * without staging a second copy.
 */
export function useChatAttachments() {
  const items = shallowRef<ComposerAttachment[]>([])
  const error = ref('')

  function release(item: ComposerAttachment) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
  }

  function add(files: Iterable<File>) {
    const next = [...items.value]
    let rejection = ''
    for (const file of files) {
      const reason = attachmentRejectReason(file, next.length)
      if (reason) {
        rejection ||= reason
        continue
      }
      const kind = attachmentKind(file.type)
      next.push({
        // Unique across instances: chips move from the start page into the chat page.
        id: randomId(),
        file,
        name: sanitizeAttachmentName(file.name || 'attachment'),
        size: file.size,
        kind,
        ...(kind === 'image' ? { previewUrl: URL.createObjectURL(file) } : {})
      })
    }
    items.value = next
    error.value = rejection
  }

  function remove(id: string) {
    const item = items.value.find(entry => entry.id === id)
    if (item) release(item)
    items.value = items.value.filter(entry => entry.id !== id)
    error.value = ''
  }

  function clear() {
    items.value.forEach(release)
    items.value = []
    error.value = ''
  }

  /** Hand the chips to another owner; their previews stay alive past this unmount. */
  function take() {
    const taken = items.value
    items.value = []
    error.value = ''
    return taken
  }

  /** Receive chips handed over by `take`. */
  function adopt(list: ComposerAttachment[]) {
    // Plain objects again: they passed through `useState`, which proxies them.
    items.value = [...items.value, ...list.map(item => toRaw(item))]
  }

  onBeforeUnmount(clear)

  return { items, error, add, remove, clear, take, adopt }
}
