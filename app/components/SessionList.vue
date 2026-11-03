<script setup lang="ts">
import { prefetchChat } from '~/composables/useHistoryCache'

defineProps<{ groups: SessionGroup[], activeId?: string, error?: string }>()
const emit = defineEmits<{ newChat: [], select: [id: string] }>()

// Warm the history page and route chunk before the click lands. pointerdown fires on
// touch too, which is the device this is built for.
const prefetched = new Set<string>()
function prefetch(id: string) {
  if (id === useRoute().params.id || prefetched.has(id)) return
  prefetched.add(id)
  prefetchChat(id)
}
</script>

<template>
  <nav class="no-scrollbar flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-2 pb-6">
    <UButton
      block
      color="neutral"
      variant="subtle"
      icon="i-lucide-plus"
      label="New chat"
      class="justify-start rounded-xl"
      @click="emit('newChat')"
    />

    <div v-for="group in groups" :key="group.id" class="flex flex-col gap-0.5">
      <p class="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
        {{ group.label }}
      </p>
      <button
        v-for="session in group.items"
        :key="session.id"
        type="button"
        class="truncate rounded-lg px-2 py-2 text-left text-[13.5px] leading-5 text-neutral-300 transition-colors hover:bg-white/5 hover:text-white"
        :class="session.id === activeId && 'bg-white/10 text-white'"
        @pointerdown="prefetch(session.id)"
        @focus="prefetch(session.id)"
        @click="emit('select', session.id)"
      >
        {{ session.title }}
      </button>
    </div>

    <p v-if="error" class="px-2 text-sm text-(--ui-error)">
      {{ error }}
    </p>

    <p v-if="!groups.length && !error" class="px-2 text-sm text-neutral-500">
      No sessions yet.
    </p>
  </nav>
</template>
