<script setup lang="ts">
import { useChat } from '@ai-sdk/vue'
import { DefaultChatTransport, type UIMessage } from 'ai'

const route = useRoute()
const id = route.params.id as string
const pending = useState<string>('pendingPrompt', () => '')
const input = ref('')

const { data, pending: historyPending, error: historyError } = useLazyFetch<{ id: string, messages: UIMessage[] }>(
  `/api/sessions/${id}/messages`,
  { key: `messages-${id}`, default: () => ({ id, messages: [] }) }
)

const { messages, status, error, sendMessage, stop } = useChat({
  id,
  messages: data.value?.messages ?? [],
  transport: new DefaultChatTransport({
    api: '/api/chat',
    body: () => ({ sessionId: id })
  }),
  onFinish: () => {
    void refreshNuxtData('sessions')
  }
})

// useLazyFetch resolves after first paint; adopt the transcript once it lands.
watch([historyPending, data], () => {
  if (historyPending.value || messages.value.length) return
  const loaded = data.value?.messages ?? []
  if (loaded.length) messages.value = loaded
}, { immediate: true })

const hasContent = computed(() =>
  messages.value.some(message => message.parts?.some(part => part.type === 'text' && part.text?.trim()))
)

const { sessions } = useSessions()
const title = computed(() => sessions.value?.find(session => session.id === id)?.title ?? 'New conversation')

function submit() {
  const text = input.value.trim()
  if (!text) return
  input.value = ''
  sendMessage({ text })
}

onMounted(() => {
  if (pending.value) {
    sendMessage({ text: pending.value })
    pending.value = ''
  }
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <header class="hidden items-center gap-3 border-b border-(--ui-border) px-4 py-2.5 md:flex">
      <p class="truncate text-[13px] font-medium text-neutral-300">
        {{ title }}
      </p>
      <span class="ml-auto shrink-0 rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-neutral-400">
        hermes-agent
      </span>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div class="mx-auto w-full max-w-3xl px-4 pt-6 text-[15px] leading-7">
        <div
          v-if="historyPending"
          class="flex items-center justify-center gap-2 py-16 text-sm text-neutral-400"
          aria-live="polite"
        >
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
          Loading conversation…
        </div>

        <div
          v-else-if="historyError"
          class="mb-4 rounded-xl border border-(--ui-error)/30 bg-(--ui-error)/5 px-3 py-2 text-sm text-(--ui-error)"
        >
          Could not load this conversation's history — the gateway did not answer.
          <button type="button" class="underline" @click="refreshNuxtData(`messages-${id}`)">
            Retry
          </button>
        </div>

        <div v-else-if="!hasContent" class="flex flex-col items-center gap-2 py-16 text-center">
          <p class="text-base font-medium text-neutral-300">
            New conversation
          </p>
          <p class="max-w-sm text-sm text-neutral-500">
            It runs on your own gateway — tools, files and history stay on the box.
          </p>
        </div>

        <UChatMessages
          v-else
          should-auto-scroll
          :messages="messages"
          :status="status"
          :spacing-offset="140"
        >
          <template #content="{ message }">
            <ChatMessageContent :message="message" />
          </template>
        </UChatMessages>
      </div>
    </div>

    <p v-if="error" class="mx-auto w-full max-w-3xl px-4 pb-2 text-sm text-(--ui-error)">
      {{ error.message }}
    </p>

    <ChatComposer
      v-model="input"
      :status="status"
      @submit="submit"
      @stop="stop()"
    />
  </div>
</template>
