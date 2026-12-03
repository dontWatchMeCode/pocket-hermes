import type { ComposerAttachment } from './useChatAttachments'

export interface StartDraft {
  id: string
  text: string
  attachments: ComposerAttachment[]
}

/** Client-only handoff: the selected File objects never enter the SSR payload. */
export function useStartDraft() {
  return useState<StartDraft | null>('pendingPrompt', () => null)
}
