<script setup lang="ts">
import { isReasoningUIPart, isTextUIPart } from 'ai'
import type { ChatMessage } from '~~/shared/chat'
import { isPartStreaming } from '@nuxt/ui/utils/ai'

const props = defineProps<{ message: ChatMessage }>()

// Tool rows and reasoning are one tight activity block; the answer gets room to breathe.
function kindOf(part: ChatMessage['parts'][number]) {
  if (part.type === 'data-tool') return 'tool'
  if (isReasoningUIPart(part)) return 'reasoning'
  return props.message.role === 'user' ? 'prompt' : 'answer'
}
</script>

<template>
  <div class="chat-parts">
    <div
      v-for="(part, index) in message.parts"
      :key="`${message.id}-${index}`"
      class="chat-part"
      :data-part="kindOf(part)"
    >
      <UChatReasoning
        v-if="isReasoningUIPart(part)"
        :text="part.text"
        :streaming="isPartStreaming(part)"
        chevron="leading"
      >
        <!-- Hermes reasoning is raw model text (arrows, backticks, half-finished markdown):
             render it verbatim instead of parsing it. -->
        <p class="whitespace-pre-wrap break-words text-[13px] leading-5 text-neutral-400">
          {{ part.text }}
        </p>
      </UChatReasoning>

      <ChatToolActivity v-else-if="part.type === 'data-tool'" :tool="part.data" />

      <template v-else-if="isTextUIPart(part)">
        <ChatComark
          v-if="message.role === 'assistant'"
          :value="part.text"
          class="[&_img]:max-h-[70vh] [&_img]:max-w-full [&_img]:rounded-lg [&_img]:object-contain"
          :streaming="isPartStreaming(part)"
        />
        <p v-else class="whitespace-pre-wrap text-[15px] leading-6">
          {{ part.text }}
        </p>
      </template>
    </div>
  </div>
</template>
