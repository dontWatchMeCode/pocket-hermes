<script setup lang="ts">
const input = ref('')
const pending = useState<string>('pendingPrompt', () => '')

// crypto.randomUUID is gated on a secure context; a tailnet IP over plain http
// throws and the typed message would be lost.
function newSessionId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

function submit() {
  const text = input.value.trim()
  if (!text) return
  const id = newSessionId()
  pending.value = text
  input.value = ''
  return navigateTo(`/chat/${id}`)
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
      status="ready"
      placeholder="Ask Hermes anything…"
      @submit="submit"
    />
  </div>
</template>
