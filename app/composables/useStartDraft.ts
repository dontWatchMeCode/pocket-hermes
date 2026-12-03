import type { ComposerAttachment } from './useChatAttachments'

export interface StartDraft {
  /** The session the start page just created; null when nothing is waiting. */
  id: string | null
  text: string
  attachments: ComposerAttachment[]
}

export const emptyStartDraft = (): StartDraft => ({ id: null, text: '', attachments: [] })

/** What the start page typed and picked, sent by the chat page once its session is ready. */
export function useStartDraft() {
  return useState<StartDraft>('pendingPrompt', emptyStartDraft)
}
