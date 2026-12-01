<script setup lang="ts">
import type { DisplayMessage } from '~~/shared/chat-presentation'
import { isPartStreaming } from '@nuxt/ui/utils/ai'
import { isActivityPart } from '~~/shared/chat-presentation'

const props = defineProps<{ message: DisplayMessage }>()

const entries = computed(() => props.message.parts.map((part, index) => ({ part, key: props.message.keys[index]! })))
const activity = computed(() => props.message.role === 'assistant'
  ? entries.value.flatMap(({ part, key }) => isActivityPart(part) ? [{ part, key }] : [])
  : [])
const text = computed(() => entries.value.flatMap(({ part, key }) => part.type === 'text' ? [{ part, key }] : []))
</script>

<template>
  <div class="chat-message-content">
    <ChatActivityChain v-if="activity.length" :entries="activity" />
    <div v-if="text.length" class="chat-bubble" :class="message.role === 'user' ? 'chat-bubble-user' : 'chat-bubble-assistant'">
      <template v-for="{ part, key } in text" :key="key">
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
