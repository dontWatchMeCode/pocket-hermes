<script setup lang="ts">
import type { LiveSessionStatus } from '~~/third_party/hermes/gateway-contract.generated'
import { prefetchChat } from '~/composables/useHistoryCache'
import { usePins } from '~/composables/usePins'
import { useReadOnly } from '~/composables/useReadOnly'

const props = defineProps<{ groups: SessionGroup[], activeId?: string, live?: Record<string, LiveSessionStatus>, error?: string }>()
const emit = defineEmits<{ newChat: [], select: [id: string] }>()

const query = ref('')
const searchOpen = ref(false)
const searchInput = ref<{ inputRef?: HTMLInputElement } | null>(null)
const { pinned, toggle: togglePin } = usePins()
const readonly = useReadOnly()
const mock = computed(() => useRoute().query.mock === '1')

function openSearch() {
  searchOpen.value = true
  nextTick(() => searchInput.value?.inputRef?.focus())
}

function closeSearch() {
  searchOpen.value = false
  query.value = ''
}

const needle = computed(() => query.value.trim().toLowerCase())
const allItems = computed(() => props.groups.flatMap(group => group.items))
const matches = (item: SessionSummary) => !needle.value || item.title.toLowerCase().includes(needle.value)

const pinnedItems = computed(() =>
  pinned.value
    .map(id => allItems.value.find(item => item.id === id))
    .filter((item): item is SessionSummary => !!item)
    .filter(matches)
)

const visibleGroups = computed(() => props.groups
  .map(group => ({
    ...group,
    items: group.items.filter(item => matches(item) && !pinned.value.includes(item.id))
  }))
  .filter(group => group.items.length > 0)
)

const sections = computed(() => [
  ...(pinnedItems.value.length ? [{ id: 'pinned', label: 'Pinned', pinned: true, items: pinnedItems.value }] : []),
  ...visibleGroups.value.map(group => ({ ...group, pinned: false }))
])

// Read-only and mock both freeze the pin list; say why once instead of per attribute.
const pinsDisabled = computed(() => readonly.value || mock.value)
function pinLabel(pinned: boolean) {
  if (mock.value) return 'Pins are disabled in mock mode'
  if (readonly.value) return 'Pins are disabled in read-only mode'
  return pinned ? 'Unpin chat' : 'Pin chat'
}

const nothingMatches = computed(() =>
  visibleGroups.value.length === 0 && pinnedItems.value.length === 0 && needle.value.length > 0
)

// Warm the history page and route chunk before the click lands. pointerdown fires on
// touch too, which is the device this is built for.
const prefetched = new Set<string>()
function prefetch(id: string) {
  if (mock.value || id === useRoute().params.id || prefetched.has(id)) return
  prefetched.add(id)
  prefetchChat(id)
}

const BUSY = new Set<LiveSessionStatus>(['starting', 'working', 'streaming', 'resuming'])

function stateOf(id: string) {
  const status = props.live?.[id]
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
    <div class="flex gap-2">
      <template v-if="!searchOpen">
        <UButton
          block
          color="neutral"
          variant="subtle"
          icon="i-lucide-plus"
          label="New chat"
          class="justify-start rounded-xl"
          :disabled="mock"
          :title="mock ? 'Leave mock mode to start a real chat' : undefined"
          @click="emit('newChat')"
        />
        <UButton
          color="neutral"
          variant="subtle"
          icon="i-lucide-search"
          class="rounded-xl"
          aria-label="Search chats"
          @click="openSearch"
        />
      </template>
      <UInput
        v-else
        ref="searchInput"
        v-model="query"
        icon="i-lucide-search"
        placeholder="Search chats"
        class="w-full"
        aria-label="Search chats"
        @keydown.esc="closeSearch"
        @blur="!query && closeSearch()"
      />
    </div>

    <div v-for="section in sections" :key="section.id" class="flex flex-col gap-0.5">
      <p class="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
        {{ section.label }}
      </p>
      <div v-for="session in section.items" :key="session.id" class="group relative">
        <button
          type="button"
          class="flex w-full items-center gap-2 rounded-lg py-2 pl-2 pr-8 text-left text-[13.5px] leading-5 text-neutral-300 transition-colors hover:bg-white/5 hover:text-white"
          :class="session.id === activeId && 'bg-white/10 text-white'"
          @pointerdown="prefetch(session.id)"
          @focus="prefetch(session.id)"
          @click="emit('select', session.id)"
        >
          <span
            class="grid shrink-0 place-items-center overflow-hidden transition-all duration-200 ease-out"
            :class="stateOf(session.id) === 'idle' ? 'w-0 opacity-0' : 'mr-2 w-3.5 opacity-100'"
            :role="stateOf(session.id) === 'idle' ? undefined : 'img'"
            :aria-label="stateLabel(stateOf(session.id)) || undefined"
            :title="stateLabel(stateOf(session.id)) || undefined"
          >
            <span
              v-if="stateOf(session.id) === 'busy'"
              class="size-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white"
            />
            <span v-else-if="stateOf(session.id) === 'waiting'" class="size-1.5 rounded-full bg-amber-400" />
          </span>
          <span class="truncate">{{ session.title }}</span>
        </button>
        <button
          type="button"
          class="absolute right-1 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md transition-opacity hover:bg-white/10 hover:text-white focus-visible:opacity-100"
          :class="section.pinned
            ? 'text-(--ui-primary)'
            : 'text-neutral-500 max-md:opacity-100 md:opacity-0 md:group-hover:opacity-100'"
          :aria-label="pinLabel(section.pinned)"
          :title="pinLabel(section.pinned)"
          :disabled="pinsDisabled"
          @click.stop="togglePin(session.id)"
        >
          <UIcon name="i-lucide-pin" class="size-3.5" />
        </button>
      </div>
    </div>

    <p v-if="nothingMatches" class="px-2 text-sm text-neutral-500">
      No chats match “{{ query.trim() }}”.
    </p>

    <p v-if="error" class="px-2 text-sm text-(--ui-error)">
      {{ error }}
    </p>

    <p v-if="!groups.length && !error" class="px-2 text-sm text-neutral-500">
      No sessions yet.
    </p>
  </nav>
</template>
