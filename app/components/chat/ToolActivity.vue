<script setup lang="ts">
import { displayValue, type ToolActivity } from '~~/shared/chat'

const props = defineProps<{ tool: ToolActivity }>()
const running = computed(() => props.tool.state === 'running')
const label = computed(() => {
  const name = props.tool.name.replaceAll('_', ' ')
  if (props.tool.state === 'interrupted') return `${name} — stopped`
  if (props.tool.state === 'unavailable') return `${name} — result unavailable`
  if (props.tool.state === 'failed') return `${name} — failed`
  return props.tool.label || name
})
const input = computed(() => displayValue(props.tool.input))
const output = computed(() => displayValue(props.tool.output))
</script>

<template>
  <UChatTool
    :text="label"
    :streaming="running"
    :loading="running"
    :icon="tool.state === 'failed' ? 'i-lucide-circle-alert' : 'i-lucide-wrench'"
    :suffix="tool.duration === undefined ? undefined : `${tool.duration.toFixed(1)}s`"
    chevron="leading"
    :class="tool.state === 'failed' ? 'text-(--ui-error)' : 'text-neutral-400'"
  >
    <div class="space-y-2 pb-3 text-xs">
      <template v-if="input">
        <p class="font-medium">
          Input
        </p>
        <pre class="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-white/5 p-3">{{ input }}</pre>
      </template>
      <template v-if="output">
        <p class="font-medium">
          Result
        </p>
        <pre class="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-white/5 p-3">{{ output }}</pre>
      </template>
      <p v-if="!input && !output">
        No additional details available.
      </p>
    </div>
  </UChatTool>
</template>
