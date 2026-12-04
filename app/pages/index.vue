<script setup lang="ts">
import type { ChatNotice } from '~/components/chat/Notices.vue'
import { randomId } from '~~/shared/ids'
import { NEW_DRAFT_ID } from '~~/shared/draft'
import { parseSlashCommand } from '~~/shared/composer-triggers'
import { handoffDraft } from '~~/shared/start-handoff'
import { useComposerCommands } from '~/composables/useComposerCommands'
import { ensureGateway, gatewayRequest } from '~/composables/useGatewayConnection'
import { useReadOnly } from '~/composables/useReadOnly'

const input = ref('')
// The start page has no session yet, so its draft lives under one fixed key.
// Restores and saves the start page's stored draft; the composable's return is unused here.
useDraft(NEW_DRAFT_ID, input)
const composer = ref<{ setCaret: (position: number) => void } | null>(null)
const pending = useStartDraft()
const { items: attachments, error: attachmentError, add: addAttachments, remove: removeAttachment, take: takeAttachments, adopt: adoptAttachments, clear: clearAttachments } = useChatAttachments()
const router = useRouter()
const creating = ref(false)
const readonly = useReadOnly()
const error = ref('')
const notices = computed<ChatNotice[]>(() => [
  ...(error.value ? [{ id: 'session', title: 'New chat unavailable', detail: error.value }] : []),
  ...(attachmentError.value ? [{ id: 'attachment', title: 'Attachment not added', detail: attachmentError.value }] : [])
])
let requestId: string | undefined
let disposed = false
onBeforeUnmount(() => {
  disposed = true
})

// No session exists yet: completions run session-less, and the chat page runs the
// submitted line (prompt or slash command) once its session is attached.
const {
  open: suggestionsOpen,
  rows: suggestions,
  index: suggestionIndex,
  loading: suggestionsLoading,
  refresh: refreshSuggestions,
  move: moveSuggestion,
  accept: acceptSuggestion,
  close: closeSuggestions
} = useComposerCommands(() => undefined, () => !readonly.value && !creating.value)

function applySuggestion(position?: number) {
  const result = acceptSuggestion(input.value, position)
  if (!result) return
  input.value = result.text
  void nextTick(() => composer.value?.setCaret(result.caret))
}

async function submit() {
  const text = input.value.trim()
  if ((!text && !attachments.value.length) || creating.value || readonly.value) return
  closeSuggestions()
  // Already on a fresh conversation: nothing to create.
  if (['new', 'clear', 'reset'].includes(parseSlashCommand(text)?.name ?? '')) {
    input.value = ''
    return
  }
  creating.value = true
  error.value = ''
  requestId ??= randomId()
  try {
    await ensureGateway()
    const result = await gatewayRequest<{ stored_session_id?: string }>('session.create', {
      source: 'gui', close_on_disconnect: false, idempotency_key: requestId
    })
    if (!result.stored_session_id) throw new Error('Gateway returned no stored session id')
    await refreshNuxtData('sessions')
    if (disposed) return
    const id = result.stored_session_id
    const path = `/chat/${id}`
    const entered = await handoffDraft(pending, { id, text, attachments: takeAttachments() }, async () => {
      await navigateTo(path)
      return router.currentRoute.value.path === path
    }, (draft) => {
      adoptAttachments(draft.attachments)
      if (disposed) clearAttachments()
    })
    if (!entered) throw new Error('Could not open the new conversation')
    // The stored start draft stays until the chat page consumes the handoff: between this
    // navigation and the page's first ready, it is the only durable copy of the text.
  } catch {
    error.value = 'Could not open a new chat. Your draft is unchanged; try again.'
  } finally { creating.value = false }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
    <!-- Scrolls when the keyboard or a long draft leaves too little height; short screens
         drop the decoration so the composer keeps its room. -->
    <div class="flex min-h-full flex-col items-center justify-center px-4 pb-[12vh] [@media(max-height:560px)]:py-4">
      <UIcon name="i-lucide-orbit" class="mb-5 size-9 text-(--chat-muted) [@media(max-height:560px)]:hidden" />
      <h1 class="mb-2 text-2xl font-medium tracking-tight text-(--ui-text-highlighted)">
        What's on your mind?
      </h1>
      <p class="mb-10 text-sm text-(--chat-muted) [@media(max-height:560px)]:mb-4">
        A conversation with your own agent.
      </p>
      <div class="w-full">
        <ChatComposer
          ref="composer"
          v-model="input"
          status="ready"
          :sending="creating"
          :disabled="readonly"
          :placeholder="readonly ? 'Read-only mode — sending is disabled' : 'Ask Hermes anything…'"
          :attachments="attachments"
          :can-attach="!readonly"
          :suggestions="suggestions"
          :suggestion-index="suggestionIndex"
          :suggestions-open="suggestionsOpen"
          :suggestions-loading="suggestionsLoading"
          @caret="refreshSuggestions"
          @suggest-move="moveSuggestion"
          @suggest-accept="applySuggestion()"
          @suggest-pick="applySuggestion"
          @suggest-close="closeSuggestions"
          @submit="submit"
          @add-files="addAttachments"
          @remove-attachment="removeAttachment"
        >
          <template #before-actions>
            <ChatNotices :items="notices" />
          </template>
        </ChatComposer>
      </div>
    </div>
  </div>
</template>
