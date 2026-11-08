<script setup lang="ts">
import { randomId } from '~~/shared/ids'
import { ensureGateway, gatewayRequest } from '~/composables/useGatewayConnection'
import { useReadOnly } from '~/composables/useReadOnly'

const input = ref('')
const pending = useState<{ id: string | null, text: string }>('pendingPrompt', () => ({ id: null, text: '' }))
const creating = ref(false)
const readonly = useReadOnly()
const error = ref('')
let requestId: string | undefined

async function submit() {
  const text = input.value.trim()
  if (!text || creating.value || readonly.value) return
  creating.value = true
  error.value = ''
  requestId ??= randomId()
  try {
    await ensureGateway()
    const result = await gatewayRequest<{ stored_session_id?: string }>('session.create', {
      source: 'gui', close_on_disconnect: false, idempotency_key: requestId
    })
    if (!result.stored_session_id) throw new Error('Gateway returned no stored session id')
    pending.value = { id: result.stored_session_id, text }
    await refreshNuxtData('sessions')
    await navigateTo(`/chat/${result.stored_session_id}`)
  } catch {
    error.value = 'Could not create a gateway session. Your draft is unchanged; try again.'
  } finally { creating.value = false }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex flex-1 flex-col items-center justify-center px-4 pb-[12vh]">
      <UIcon name="i-lucide-orbit" class="mb-5 size-9 text-neutral-500" />
      <h1 class="mb-2 text-2xl font-medium tracking-tight text-(--ui-text-highlighted)">
        What's on your mind?
      </h1>
      <p class="mb-10 text-sm text-(--chat-muted)">
        A conversation with your own agent.
      </p>
      <div class="w-full">
        <ChatComposer
          v-model="input"
          :status="creating ? 'submitted' : 'ready'"
          :disabled="creating || readonly"
          :placeholder="readonly ? 'Read-only mode — sending is disabled' : 'Ask Hermes anything…'"
          @submit="submit"
        />
      </div>
      <p v-if="error" class="px-4 pt-3 text-center text-sm text-(--ui-error)" role="alert">
        {{ error }}
      </p>
    </div>
  </div>
</template>
