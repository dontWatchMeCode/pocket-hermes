<script setup lang="ts">
import type { SortableEvent } from 'sortablejs'
import { useSortable } from '@vueuse/integrations/useSortable'
import type { LiveSessionStatus } from '~~/third_party/hermes/gateway-contract.generated'
import { moveVisiblePin, pinKey, pinnedEntries } from '~~/shared/pins'
import { delegateRunningLabel } from '~~/shared/session-badges'
import { prefetchChat } from '~/composables/useHistoryCache'
import { usePins } from '~/composables/usePins'
import { useReadOnly } from '~/composables/useReadOnly'

const props = defineProps<{ groups: SessionGroup[], activeId?: string, live?: Record<string, LiveSessionStatus>, unread: ReadonlySet<string>, error?: string, loading?: boolean, hasMore?: boolean }>()
const emit = defineEmits<{ newChat: [], select: [id: string], loadMore: [], refresh: [] }>()

const query = ref('')
const searchOpen = ref(false)
const searchInput = ref<{ inputRef?: HTMLInputElement } | null>(null)
const { pinned, toggle: togglePin, reorder: reorderPins } = usePins()
const { styleOf } = useChatStyles()
const delegates = useSessionDelegates()
const styling = ref<{ id: string, title: string } | null>(null)
const readonly = useReadOnly()
const mock = computed(() => useRoute().query.mock === '1')

function openSearch() {
  searchOpen.value = true
  nextTick(() => searchInput.value?.inputRef?.focus())
}

const searchBar = useTemplateRef<HTMLElement>('searchBar')
const searchButton = ref<{ $el?: HTMLElement } | null>(null)

/** `refocus`: an explicit close puts focus back on the button that opened the search. */
function closeSearch(refocus = false) {
  searchOpen.value = false
  query.value = ''
  if (refocus) void nextTick(() => searchButton.value?.$el?.focus())
}

// Moving to the close button is not leaving the search.
function onSearchBlur(event: FocusEvent) {
  if (query.value || searchBar.value?.contains(event.relatedTarget as Node | null)) return
  closeSearch()
}

const needle = computed(() => query.value.trim().toLowerCase())
const allItems = computed(() => props.groups.flatMap(group => group.items))
const matches = (item: SessionSummary) => !needle.value || item.title.toLowerCase().includes(needle.value)

// A pin names the row it was saved on; after an auto-compression that id can sit inside the
// row's lineage, so resolve stored ids onto rows (root key first) instead of exact ids.
const pinnedEntriesByPin = computed(() => pinnedEntries(pinned.value, allItems.value))
const pinnedVisible = computed(() => pinnedEntriesByPin.value.filter(entry => matches(entry.row)))
const pinnedItems = computed(() => pinnedVisible.value.map(entry => entry.row))
const pinnedKeys = computed(() => new Set(pinnedEntriesByPin.value.map(entry => pinKey(entry.row))))

/** Which stored id each rendered pinned row belongs to; a reorder must name that one. */
const pinnedOrderIds = computed(() => pinnedVisible.value.map(entry => entry.pin))

const visibleGroups = computed(() => props.groups
  .map(group => ({
    ...group,
    items: group.items.filter(item => matches(item) && !pinnedKeys.value.has(pinKey(item)))
  }))
  .filter(group => group.items.length > 0)
)

const sections = computed(() => [
  ...(pinnedItems.value.length ? [{ id: 'pinned', label: 'Pinned', pinned: true, items: pinnedItems.value }] : []),
  ...visibleGroups.value.map(group => ({ ...group, pinned: false }))
])

// Read-only and mock both freeze pins and chat icons; say why once instead of per attribute.
const pinsDisabled = computed(() => readonly.value || mock.value)
function iconLabel(session: SessionSummary) {
  const state = stateLabel(stateOf(session.id))
  return [state, `Change icon for ${session.title}`].filter(Boolean).join('. ')
}
function pinLabel(pinned: boolean) {
  if (mock.value) return 'Pins are disabled in mock mode'
  if (readonly.value) return 'Pins are disabled in read-only mode'
  return pinned ? 'Unpin chat' : 'Pin chat'
}

// Pinned rows reorder by drag (hold first on touch, so a swipe still scrolls) or Alt+↑/↓.
// A filtered list would reorder only what is visible, so search turns sorting off.
const pinnedList = ref<HTMLElement | null>(null)
function setPinnedList(el: Element | ComponentPublicInstance | null) {
  pinnedList.value = el instanceof HTMLElement ? el : null
}
const sortingOff = computed(() => pinsDisabled.value || !!needle.value)

function movePinned(from: number, to: number) {
  const order = moveVisiblePin(pinned.value, pinnedOrderIds.value, from, to)
  if (!order) return false
  void reorderPins(order)
  return true
}

const sortable = useSortable(pinnedList, [], {
  watchElement: true,
  animation: 150,
  delay: 200,
  delayOnTouchOnly: true,
  ghostClass: 'opacity-40',
  // Sortable moved the node itself; put it back so Vue stays the only one ordering rows.
  onUpdate: (event: SortableEvent) => {
    const { item, from, oldIndex, newIndex } = event
    if (oldIndex === undefined || newIndex === undefined) return
    item.remove()
    from.insertBefore(item, from.children[oldIndex] ?? null)
    if (!sortingOff.value) movePinned(oldIndex, newIndex)
  }
})

// The instance is rebuilt whenever the pinned section reappears, so set this after each.
watch([sortingOff, pinnedList], ([off]) => sortable.option('disabled', off), { flush: 'post', immediate: true })

function onPinnedKey(event: KeyboardEvent, id: string) {
  if (sortingOff.value || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
  event.preventDefault()
  const from = pinnedItems.value.findIndex(item => item.id === id)
  if (!movePinned(from, from + (event.key === 'ArrowUp' ? -1 : 1))) return
  // Moving a focused node can drop its focus; keep the keyboard on the row.
  void nextTick(() => pinnedList.value?.querySelector<HTMLElement>(`[data-pin-id="${CSS.escape(id)}"] > button`)?.focus())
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
  <nav class="no-scrollbar flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-2.5 pb-6" aria-label="Chats">
    <div ref="searchBar" class="flex gap-2">
      <template v-if="!searchOpen">
        <UButton
          block
          color="neutral"
          variant="ghost"
          icon="i-lucide-plus"
          label="New chat"
          class="min-h-10 justify-start rounded-full bg-white/5 px-3.5"
          :disabled="mock"
          :title="mock ? 'Leave mock mode to start a real chat' : undefined"
          @click="emit('newChat')"
        />
        <UButton
          ref="searchButton"
          color="neutral"
          variant="ghost"
          icon="i-lucide-search"
          class="size-10 shrink-0 justify-center rounded-full bg-white/5"
          aria-label="Search chats"
          @click="openSearch"
        />
      </template>
      <UInput
        v-else
        ref="searchInput"
        v-model="query"
        color="neutral"
        icon="i-lucide-search"
        placeholder="Search chats"
        class="w-full"
        :ui="{ base: 'h-10 focus-visible:outline-none focus-visible:ring-accented' }"
        aria-label="Search chats"
        @keydown.esc="closeSearch(true)"
        @blur="onSearchBlur"
      >
        <template #trailing>
          <UButton
            color="neutral"
            variant="link"
            size="sm"
            icon="i-lucide-x"
            class="relative tap-target"
            aria-label="Close search"
            @mousedown.prevent
            @click="closeSearch(true)"
          />
        </template>
      </UInput>
    </div>

    <div v-for="section in sections" :key="section.id" class="flex flex-col gap-0.5">
      <p class="px-3 pb-1 text-xs font-medium text-(--chat-muted)">
        {{ section.label }}
      </p>
      <div
        :ref="section.pinned ? setPinnedList : undefined"
        class="flex flex-col gap-0.5"
      >
        <div
          v-for="session in section.items"
          :key="session.id"
          class="group relative"
          :data-pin-id="section.pinned ? session.id : undefined"
        >
          <button
            type="button"
            :aria-keyshortcuts="section.pinned && !sortingOff ? 'Alt+ArrowUp Alt+ArrowDown' : undefined"
            class="flex min-h-12 w-full items-center gap-1.5 rounded-2xl py-2 pl-13.5 pr-10 text-left text-[13px] leading-5 text-(--ui-text) transition-colors"
            :class="session.id === activeId ? 'bg-white/8' : 'hover:bg-white/5'"
            :aria-current="session.id === activeId ? 'page' : undefined"
            @keydown="section.pinned && onPinnedKey($event, session.id)"
            @pointerdown="prefetch(session.id)"
            @focus="prefetch(session.id)"
            @click="emit('select', session.id)"
          >
            <span class="min-w-0 flex-1 truncate">{{ session.title }}</span>
            <span v-if="unread.has(session.id)" class="size-1.5 shrink-0 rounded-full bg-(--ui-primary)" title="Unread reply">
              <span class="sr-only">Unread reply</span>
            </span>
            <span
              v-if="!mock && delegates[session.id]"
              class="flex shrink-0 items-center gap-1 rounded-full bg-white/8 px-1.5 text-xs text-(--chat-muted)"
              :title="delegateRunningLabel(delegates[session.id]!)"
            >
              <UIcon name="i-lucide-users" class="size-3" />
              <span aria-hidden="true">{{ delegates[session.id] }}</span>
              <span class="sr-only">{{ delegateRunningLabel(delegates[session.id]!) }}</span>
            </span>
          </button>
          <!-- Beside the row button, not inside it: a button cannot hold another. -->
          <button
            type="button"
            class="absolute top-1/2 left-2.5 grid size-8 -translate-y-1/2 place-items-center rounded-full transition-[filter] hover:brightness-150"
            :class="[styleOf(session.id).classes.circle, styleOf(session.id).classes.icon]"
            :aria-label="iconLabel(session)"
            :title="stateLabel(stateOf(session.id)) || 'Change icon'"
            :disabled="pinsDisabled"
            @click="styling = { id: session.id, title: session.title }"
          >
            <LoadingIndicator v-if="stateOf(session.id) === 'busy'" class="size-3.5 text-white" />
            <span v-else-if="stateOf(session.id) === 'waiting'" class="size-1.5 rounded-full bg-amber-400" />
            <UIcon v-else :name="styleOf(session.id).icon" class="size-3.5" />
          </button>
          <button
            type="button"
            class="absolute right-2 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md transition-opacity tap-target hover:bg-white/10 hover:text-white focus-visible:opacity-100"
            :class="section.pinned
              ? 'text-(--ui-primary)'
              : 'text-(--chat-muted) pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100'"
            :aria-label="pinLabel(section.pinned)"
            :title="pinLabel(section.pinned)"
            :disabled="pinsDisabled"
            @click.stop="togglePin(session)"
          >
            <UIcon name="i-lucide-pin" class="size-3.5" />
          </button>
        </div>
      </div>
    </div>

    <p v-if="nothingMatches" class="px-2 text-sm text-(--chat-muted)">
      No chats match “{{ query.trim() }}”.
    </p>

    <UButton
      v-if="hasMore && !needle"
      block
      color="neutral"
      variant="ghost"
      label="Load more"
      class="min-h-10 justify-center rounded-full bg-white/5"
      :disabled="loading"
      @click="emit('loadMore')"
    />

    <div v-if="error" class="flex flex-col items-start gap-2 px-2">
      <p class="text-sm text-(--ui-error)">
        {{ error }}
      </p>
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        icon="i-lucide-refresh-cw"
        label="Retry"
        @click="emit('refresh')"
      />
    </div>

    <p v-if="!groups.length && !error && loading" class="flex items-center gap-2 px-2 text-sm text-(--chat-muted)" role="status">
      <LoadingIndicator class="size-4" />
      Loading chats…
    </p>
    <p v-else-if="!groups.length && !error" class="px-2 text-sm text-(--chat-muted)">
      No sessions yet.
    </p>

    <ChatStylePicker :chat="styling" @close="styling = null" />
  </nav>
</template>
