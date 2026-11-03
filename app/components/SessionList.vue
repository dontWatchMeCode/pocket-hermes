<script setup lang="ts">
import type { LiveSessionStatus } from '~~/third_party/hermes/gateway-contract.generated'
import { prefetchChat } from '~/composables/useHistoryCache'

defineProps<{ groups: SessionGroup[], activeId?: string, live?: Record<string, LiveSessionStatus>, error?: string }>()
const emit = defineEmits<{ newChat: [], select: [id: string] }>()

// Warm the history page and route chunk before the click lands. pointerdown fires on
// touch too, which is the device this is built for.
const prefetched = new Set<string>()
function prefetch(id: string) {
  if (id === useRoute().params.id || prefetched.has(id)) return
  prefetched.add(id)
  prefetchChat(id)
}

const BUSY = new Set<LiveSessionStatus>(['starting', 'working', 'streaming', 'resuming'])

function stateOf(id: string, live?: Record<string, LiveSessionStatus>) {
  const status = live?.[id]
  if (!status) return 'idle'
  if (status === 'waiting') return 'waiting'
  return BUSY.has(status) ? 'busy' : 'idle'
}

function stateLabel(state: string) {
  return state === 'waiting' ? 'Waiting for you' : state === 'busy' ? 'Working' : ''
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
        class="flex items-center gap-2 rounded-lg px-2 py-2 text-left text-[13.5px] leading-5 text-neutral-300 transition-colors hover:bg-white/5 hover:text-white"
        :class="session.id === activeId && 'bg-white/10 text-white'"
        @pointerdown="prefetch(session.id)"
        @focus="prefetch(session.id)"
        @click="emit('select', session.id)"
      >
        <span
          class="grid shrink-0 place-items-center overflow-hidden transition-all duration-200 ease-out"
          :class="stateOf(session.id, live) === 'idle' ? 'w-0 opacity-0' : 'mr-2 w-3.5 opacity-100'"
          :role="stateOf(session.id, live) === 'idle' ? undefined : 'img'"
          :aria-label="stateLabel(stateOf(session.id, live)) || undefined"
          :title="stateLabel(stateOf(session.id, live)) || undefined"
        >
          <span
            v-if="stateOf(session.id, live) === 'busy'"
            class="size-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white"
          />
          <span
            v-else-if="stateOf(session.id, live) === 'waiting'"
            class="size-1.5 rounded-full bg-amber-400"
          />
        </span>
        <span class="truncate">{{ session.title }}</span>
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
