<script setup lang="ts">
import { isReasoningUIPart, isTextUIPart } from 'ai'
import type { ChatMessage } from '~~/shared/chat'
import { isPartStreaming } from '@nuxt/ui/utils/ai'

defineProps<{ message: ChatMessage }>()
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

    <ChatToolActivity v-else-if="part.type === 'data-tool'" :tool="part.data" />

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
