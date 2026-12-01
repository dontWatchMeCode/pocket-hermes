<script setup lang="ts">
import { activitySummary, type ActivityEntry } from '~~/shared/chat-presentation'

const props = defineProps<{ entries: ActivityEntry[], open: boolean }>()
defineEmits<{ toggle: [] }>()
const summary = computed(() => activitySummary(props.entries.map(entry => entry.part)))
</script>

<template>
  <div class="activity-chain" data-testid="activity-chain">
    <button
      type="button"
      class="activity-summary w-full"
      :aria-expanded="open"
      :aria-label="[summary.label, summary.names, summary.issues].filter(Boolean).join('. ')"
      @click="$emit('toggle')"
    >
      <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 transition-transform motion-reduce:transition-none" :class="{ 'rotate-90': open }" />
      <UIcon v-if="summary.running" name="i-lucide-loader-circle" class="size-3.5 shrink-0 motion-safe:animate-spin" />
      <span class="max-w-full truncate font-medium">{{ summary.label }}</span>
      <span v-if="!summary.running && summary.names" class="truncate font-medium">{{ summary.names }}</span>
      <span v-if="summary.issues" class="shrink-0 text-amber-500">{{ summary.issues }}</span>
    </button>
  </div>
</template>
