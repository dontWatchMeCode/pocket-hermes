<script setup lang="ts">
const input = ref('')
const pending = useState<string>('pendingPrompt', () => '')

function submit() {
  const text = input.value.trim()
  if (!text) return
  pending.value = text
  input.value = ''
  return navigateTo(`/chat/${crypto.randomUUID()}`)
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
