<script setup lang="ts">
import { useChat } from '@ai-sdk/vue'
import { DefaultChatTransport, type UIMessage } from 'ai'

const route = useRoute()
const id = route.params.id as string
const toast = useToast()
const pending = useState<string>('pendingPrompt', () => '')
const input = ref('')

const { data } = await useFetch<{ id: string, messages: UIMessage[] }>(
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
  },
  onError(err) {
    let message = err.message
    if (message.startsWith('{')) {
      try {
        message = JSON.parse(message).message ?? message
      } catch {
        // keep raw text
      }
    }
    toast.add({ description: message, icon: 'i-lucide-alert-circle', color: 'error', duration: 0 })
  }
})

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
    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <UChatMessages
        should-auto-scroll
        :messages="messages"
        :status="status"
        class="mx-auto max-w-3xl px-3 py-4"
      >
        <template #content="{ message }">
          <ChatMessageContent :message="message" />
        </template>
      </UChatMessages>
    </div>

    <p v-if="error" class="mx-auto max-w-3xl px-3 pb-2 text-sm text-(--ui-error)">
      {{ error.message }}
    </p>

    <ChatComposer v-model="input" :status="status" @submit="submit" @stop="stop()" />
  </div>
</template>
