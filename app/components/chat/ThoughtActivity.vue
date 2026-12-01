<script setup lang="ts">
import { oneLine } from '~~/shared/chat-presentation'

defineProps<{ text: string, streaming: boolean, open: boolean }>()
defineEmits<{ 'update:open': [value: boolean] }>()
</script>

<template>
  <details :open @toggle="$emit('update:open', ($event.target as HTMLDetailsElement).open)">
    <summary class="activity-row-summary">
      <UIcon v-if="streaming" name="i-lucide-loader-circle" class="size-3.5 shrink-0 motion-safe:animate-spin" />
      <span class="shrink-0 font-medium text-(--ui-text)">{{ streaming ? 'Thinking' : 'Thought' }}</span>
      <span class="min-w-0 truncate">{{ oneLine(text) }}</span>
    </summary>
    <p class="activity-row-body max-h-80 overflow-auto whitespace-pre-wrap break-words text-[13px] leading-6">
      {{ text }}
    </p>
  </details>
</template>
