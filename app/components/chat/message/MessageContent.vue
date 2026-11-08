<script setup lang="ts">
import { isTextUIPart } from 'ai'
import type { ChatMessage } from '~~/shared/chat'
import { isPartStreaming } from '@nuxt/ui/utils/ai'
import { isActivityPart } from '~~/shared/chat-presentation'

const props = defineProps<{ message: ChatMessage }>()

const activity = computed(() => props.message.role === 'assistant' ? props.message.parts.filter(isActivityPart) : [])
const text = computed(() => props.message.parts.filter(isTextUIPart))
</script>

<template>
  <div class="chat-message-content">
    <ChatActivityChain v-if="activity.length" :parts="activity" />
    <div v-if="text.length" class="chat-bubble" :class="message.role === 'user' ? 'chat-bubble-user' : 'chat-bubble-assistant'">
      <template v-for="(part, index) in text" :key="`${message.id}-${index}`">
        <ChatComark
          v-if="message.role === 'assistant'"
          :value="part.text"
          class="[&_img]:max-h-[70vh] [&_img]:max-w-full [&_img]:rounded-lg [&_img]:object-contain"
          :streaming="isPartStreaming(part)"
        />
        <p v-else class="whitespace-pre-wrap">
          {{ part.text }}
        </p>
      </template>
    </div>
  </div>
</template>
