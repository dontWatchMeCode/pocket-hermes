<script setup lang="ts">
import { CHAT_COLORS, CHAT_ICONS, DEFAULT_CHAT_STYLE, type ChatColor, type ChatIcon } from '~~/shared/chat-style'

const props = defineProps<{ chat: { id: string, title: string } | null }>()
const emit = defineEmits<{ close: [] }>()
const { styleOf, setStyle } = useChatStyles()

const open = computed({
  get: () => !!props.chat,
  set: (value) => {
    if (!value) emit('close')
  }
})
const current = computed(() => props.chat ? styleOf(props.chat.id) : null)
const colors = Object.entries(CHAT_COLORS) as [ChatColor, typeof CHAT_COLORS[ChatColor]][]

// Every pick saves at once; there is no draft to confirm or lose.
function pick(change: { icon?: ChatIcon, color?: ChatColor }) {
  if (!props.chat || !current.value) return
  void setStyle(props.chat.id, { icon: change.icon ?? current.value.icon, color: change.color ?? current.value.color })
}

function reset() {
  if (props.chat) void setStyle(props.chat.id, null)
}

const isDefault = computed(() => current.value?.icon === DEFAULT_CHAT_STYLE.icon && current.value.color === DEFAULT_CHAT_STYLE.color)
</script>

<template>
  <UModal
    v-model:open="open"
    title="Chat icon"
    :description="chat?.title"
    :ui="{ content: 'max-w-sm', wrapper: 'min-w-0', description: 'truncate pe-9' }"
  >
    <template #body>
      <div v-if="current" class="flex flex-col gap-5">
        <fieldset>
          <legend class="pb-2 text-xs font-medium text-(--chat-muted)">
            Color
          </legend>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="[name, color] in colors"
              :key="name"
              type="button"
              class="relative grid size-8 place-items-center rounded-full tap-target"
              :class="color.swatch"
              :aria-label="name"
              :aria-pressed="current.color === name"
              @click="pick({ color: name })"
            >
              <UIcon v-if="current.color === name" name="i-lucide-check" class="size-4 text-black" />
            </button>
          </div>
        </fieldset>
        <fieldset>
          <legend class="pb-2 text-xs font-medium text-(--chat-muted)">
            Icon
          </legend>
          <div class="grid grid-cols-6 gap-2">
            <button
              v-for="icon in CHAT_ICONS"
              :key="icon"
              type="button"
              class="grid aspect-square place-items-center rounded-full transition-colors"
              :class="current.icon === icon
                ? [current.classes.circle, current.classes.icon, 'ring-2 ring-white/40']
                : 'text-(--chat-muted) hover:bg-white/8 hover:text-(--ui-text)'"
              :aria-label="icon.replace('i-lucide-', '').replaceAll('-', ' ')"
              :aria-pressed="current.icon === icon"
              @click="pick({ icon })"
            >
              <UIcon :name="icon" class="size-4.5" />
            </button>
          </div>
        </fieldset>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-between">
        <UButton
          color="neutral"
          variant="ghost"
          label="Reset"
          :disabled="isDefault"
          @click="reset"
        />
        <UButton
          color="neutral"
          variant="soft"
          label="Done"
          @click="emit('close')"
        />
      </div>
    </template>
  </UModal>
</template>
