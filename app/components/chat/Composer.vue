<script setup lang="ts">
const modelValue = defineModel<string>({ default: '' })
const props = defineProps<{ status: 'ready' | 'submitted' | 'streaming' | 'error', placeholder?: string, disabled?: boolean }>()
const emit = defineEmits<{ submit: [], stop: [] }>()

const textarea = ref<HTMLTextAreaElement | null>(null)
const busy = computed(() => ['submitted', 'streaming'].includes(props.status))

function resize() {
  const el = textarea.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 200)}px`
}

watch(modelValue, () => nextTick(resize))

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    send()
  }
}

function send() {
  if (!modelValue.value.trim() || busy.value || props.disabled) return
  emit('submit')
}

onMounted(() => {
  textarea.value?.focus()
  resize()
})
</script>

<template>
  <form
    class="sticky bottom-0 mx-auto w-full max-w-3xl px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
    @submit.prevent="send"
  >
    <div
      class="flex items-end gap-2 rounded-3xl border border-(--ui-border) bg-(--ui-bg-elevated) px-3 py-2 shadow-sm focus-within:border-(--ui-border-accented)"
    >
      <textarea
        ref="textarea"
        v-model="modelValue"
        rows="1"
        :disabled="disabled"
        :placeholder="placeholder ?? 'Message Hermes…'"
        class="max-h-[200px] min-h-[2.25rem] flex-1 resize-none bg-transparent py-1.5 text-[16px] leading-6 outline-none placeholder:text-neutral-400"
        data-testid="composer-input"
        @keydown="onKeydown"
        @input="resize"
      />

      <UButton
        v-if="busy"
        icon="i-lucide-square"
        color="neutral"
        variant="solid"
        size="sm"
        :disabled="disabled"
        aria-label="Stop"
        class="mb-0.5 rounded-full"
        @click="emit('stop')"
      />
      <UButton
        v-else
        type="submit"
        icon="i-lucide-arrow-up"
        color="primary"
        size="sm"
        aria-label="Send"
        class="mb-0.5 rounded-full disabled:opacity-40"
        :disabled="disabled || !modelValue.trim()"
      />
    </div>
  </form>
</template>
