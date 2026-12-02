<script setup lang="ts">
defineProps<{
  title: string
  /** The model the gateway reports for this chat. */
  model: string
  /** Mock chat: the fixtures stand in for the model and the toggle becomes the exit. */
  mock: boolean
}>()
const emit = defineEmits<{ toggleMock: [] }>()
</script>

<template>
  <UPopover :content="{ side: 'top', align: 'end' }" arrow>
    <UButton
      icon="i-lucide-info"
      color="neutral"
      variant="subtle"
      class="relative size-10 justify-center rounded-full shadow-lg"
      aria-label="Chat info"
      title="Chat info"
    >
      <span
        v-if="mock"
        class="absolute top-1 right-1 size-1.5 rounded-full bg-amber-400"
        aria-hidden="true"
      />
    </UButton>
    <template #content>
      <div class="w-64 p-1.5">
        <dl class="px-2">
          <dt class="text-[11px] font-semibold tracking-wider text-(--chat-muted) uppercase">
            Chat
          </dt>
          <dd class="truncate text-sm text-neutral-200" :title="title">
            {{ title }}
          </dd>
          <dt class="mt-2 text-[11px] font-semibold tracking-wider text-(--chat-muted) uppercase">
            Model
          </dt>
          <dd class="truncate text-sm text-neutral-200">
            {{ mock ? 'mock' : model }}
          </dd>
        </dl>
        <button
          type="button"
          class="mt-1.5 flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm text-neutral-300 transition-colors hover:bg-white/5 hover:text-white"
          :aria-pressed="mock"
          title="Fixtures only — no prompts, no model turns"
          @click="emit('toggleMock')"
        >
          <UIcon :name="mock ? 'i-lucide-x' : 'i-lucide-flask-conical'" class="size-4 shrink-0 text-neutral-400" />
          <span class="min-w-0 flex-1">{{ mock ? 'Exit mock chat' : 'Mock chat' }}</span>
          <UIcon v-if="mock" name="i-lucide-check" class="size-4 shrink-0 text-(--ui-primary)" />
        </button>
      </div>
    </template>
  </UPopover>
</template>
