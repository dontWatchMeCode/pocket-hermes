<script setup lang="ts">
import { randomId } from '~~/shared/ids'

const input = ref('')
const pending = useState<string>('pendingPrompt', () => '')
const creating = ref(false)
const error = ref('')
let requestId: string | undefined

async function submit() {
  const text = input.value.trim()
  if (!text || creating.value) return
  creating.value = true
  error.value = ''
  requestId ??= randomId()
  try {
    const { createGatewaySession } = await import('~/utils/gateway')
    const id = await createGatewaySession(requestId)
    pending.value = text
    await refreshNuxtData('sessions')
    await navigateTo(`/chat/${id}`)
  } catch {
    error.value = 'Could not create a gateway session. Your draft is unchanged; try again.'
  } finally { creating.value = false }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex flex-1 flex-col items-center justify-center px-4">
      <h1 class="mb-6 text-2xl font-semibold tracking-tight text-(--ui-text-highlighted)">
        What's on your mind?
      </h1>
    </div>

    <ChatComposer
      v-model="input"
      :status="creating ? 'submitted' : 'ready'"
      :disabled="creating"
      placeholder="Ask Hermes anything…"
      @submit="submit"
    />
    <p v-if="error" class="px-4 pb-3 text-center text-sm text-(--ui-error)" role="alert">
      {{ error }}
    </p>
  </div>
</template>
