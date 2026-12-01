<script setup lang="ts">
import { displayValue, type ToolActivity } from '~~/shared/chat'
import { TOOL_ISSUES, toolPreview, toolTitle } from '~~/shared/chat-presentation'

const props = defineProps<{ tool: ToolActivity, open: boolean }>()
defineEmits<{ 'update:open': [value: boolean] }>()
const running = computed(() => props.tool.state === 'running')
const title = computed(() => toolTitle(props.tool.name))
const preview = computed(() => toolPreview(props.tool))
const status = computed(() => TOOL_ISSUES[props.tool.state])
const input = computed(() => displayValue(props.tool.input))
const output = computed(() => displayValue(props.tool.output))
</script>

<template>
  <details :open data-testid="tool-activity" @toggle="$emit('update:open', ($event.target as HTMLDetailsElement).open)">
    <summary class="activity-row-summary">
      <UIcon v-if="running" name="i-lucide-loader-circle" class="size-3.5 shrink-0 motion-safe:animate-spin" />
      <span v-if="running" class="sr-only">Running:</span>
      <span class="shrink-0 font-medium" :class="tool.state === 'failed' ? 'text-(--ui-error)' : 'text-(--ui-text)'">{{ title }}</span>
      <span v-if="preview" class="min-w-0 truncate font-mono text-xs">{{ preview }}</span>
      <span v-if="status" class="shrink-0 text-amber-500">{{ status }}</span>
      <span v-if="tool.duration !== undefined" class="ml-auto shrink-0 pl-2 tabular-nums">{{ tool.duration.toFixed(1) }}s</span>
    </summary>
    <div class="activity-row-body space-y-2 text-xs">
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
  </details>
</template>
