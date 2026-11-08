<script setup lang="ts">
import { activitySummary, type ActivityPart } from '~~/shared/chat-presentation'

const props = defineProps<{ parts: ActivityPart[] }>()
const summary = computed(() => activitySummary(props.parts))
</script>

<template>
  <details class="activity-chain group/chain" data-testid="activity-chain">
    <summary class="activity-summary" :aria-label="[summary.label, summary.names, summary.issues].filter(Boolean).join('. ')">
      <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 transition-transform group-open/chain:rotate-90 motion-reduce:transition-none" />
      <UIcon v-if="summary.running" name="i-lucide-loader-circle" class="size-3.5 shrink-0 motion-safe:animate-spin" />
      <span class="max-w-full truncate font-medium">{{ summary.label }}</span>
      <span v-if="!summary.running && summary.names" class="truncate text-(--chat-muted)">{{ summary.names }}</span>
      <span v-if="summary.issues" class="shrink-0 text-amber-500">{{ summary.issues }}</span>
    </summary>
    <div class="activity-details">
      <template v-for="(part, index) in parts" :key="part.type === 'data-tool' ? `${part.data.callId}-${index}` : `thought-${index}`">
        <ChatToolActivity v-if="part.type === 'data-tool'" :tool="part.data" />
        <div v-else class="py-1.5">
          <p class="mb-1 text-xs font-medium text-(--chat-muted)">
            Thought
          </p>
          <p class="max-h-80 overflow-auto whitespace-pre-wrap break-words text-[13px] leading-6 text-(--chat-muted)">
            {{ part.text }}
          </p>
        </div>
      </template>
    </div>
  </details>
</template>
