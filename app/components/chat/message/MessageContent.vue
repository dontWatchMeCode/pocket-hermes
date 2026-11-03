<script setup lang="ts">
import { getToolName, isReasoningUIPart, isTextUIPart, isToolUIPart, type UIMessage } from 'ai'
import { isPartStreaming } from '@nuxt/ui/utils/ai'

defineProps<{ message: UIMessage }>()
</script>

<template>
  <template v-for="(part, index) in message.parts" :key="`${message.id}-${index}`">
    <UChatReasoning
      v-if="isReasoningUIPart(part)"
      :text="part.text"
      :streaming="isPartStreaming(part)"
      chevron="leading"
    >
      <ChatComark :value="part.text" :streaming="isPartStreaming(part)" />
    </UChatReasoning>

    <UChatTool
      v-else-if="isToolUIPart(part)"
      :text="getToolName(part)"
      :streaming="isPartStreaming(part)"
      chevron="leading"
    />

    <template v-else-if="isTextUIPart(part)">
      <ChatComark
        v-if="message.role === 'assistant'"
        :value="part.text"
        :streaming="isPartStreaming(part)"
      />
      <p v-else class="whitespace-pre-wrap text-[15px] leading-6">
        {{ part.text }}
      </p>
    </template>
  </template>
</template>
