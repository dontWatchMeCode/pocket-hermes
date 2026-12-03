<script setup lang="ts">
import { resumeGateway, suspendGateway } from '~/composables/useGatewayConnection'

const { sessions, groups, error: sessionsError, pending: sessionsPending, hasMore, loadMore, refresh } = useSessions()
const { loaded: pinsLoaded } = usePins()
const { statuses, unread } = useActiveSessions()
const readonly = useReadOnly()
const route = useRoute()
const drawerOpen = ref(false)

const routeId = computed(() => (route.params.id as string | undefined))
/** A route id can be any id of a compression chain; the row it belongs to is the live tip. */
const routeRow = computed(() => {
  const id = routeId.value
  if (!id) return undefined
  return sessions.value.find(session => session.id === id)
    ?? sessions.value.find(session => session.lineage?.includes(id))
})
const activeId = computed(() => routeRow.value?.id ?? routeId.value)
const mock = computed(() => route.query.mock === '1')
const currentTitle = computed(() => {
  if (routeRow.value) return routeRow.value.title
  return routeId.value ? NEW_CHAT_TITLE : 'Hermes'
})

function newChat() {
  if (mock.value) return
  drawerOpen.value = false
  return navigateTo('/')
}

function select(id: string) {
  drawerOpen.value = false
  // Keep the mock view when moving between chats; otherwise the next Enter becomes a real turn.
  return navigateTo(`/chat/${id}${mock.value ? '?mock=1' : ''}`)
}

// First load only: pins land after the list and would push it down, so cover the app until
// both are in. A later sessions refresh updates in place.
// Capped, so a hung request leaves a list that shifts once instead of a blank app.
const booted = ref(false)
const BOOT_CAP_MS = 2000
watchEffect(() => {
  if (!sessionsPending.value && pinsLoaded.value) booted.value = true
})
onMounted(() => {
  setTimeout(() => {
    booted.value = true
  }, BOOT_CAP_MS)
})

watch(() => route.fullPath, () => {
  drawerOpen.value = false
})

// One owner for the mock promise, outside the page instance: leaving `?mock=1` by the back
// button, a deep link or a PWA relaunch must hand the socket back as well.
watch(() => mock.value, (on) => {
  if (on) suspendGateway()
  else resumeGateway()
}, { immediate: true })
</script>

<template>
  <div class="flex h-(--app-height) overflow-hidden bg-(--ui-bg) text-(--ui-text)">
    <aside
      class="hidden w-[calc(17rem+env(safe-area-inset-left))] shrink-0 flex-col border-r border-(--ui-border) bg-(--chat-sidebar) pt-5 pl-[env(safe-area-inset-left)] md:flex"
    >
      <!-- The page header with its badge is md:hidden, so desktop shows read-only here. -->
      <span
        v-if="readonly"
        class="mr-5 self-end rounded-full bg-amber-400/10 px-2 py-0.5 text-[10px] font-medium text-amber-400"
      >
        read-only
      </span>
      <SessionList
        :groups="groups"
        :active-id="activeId"
        :live="statuses"
        :unread="unread"
        :loading="sessionsPending"
        :has-more="hasMore"
        :error="sessionsError"
        @new-chat="newChat"
        @load-more="loadMore"
        @refresh="refresh"
        @select="select"
      />
    </aside>

    <USlideover
      v-model:open="drawerOpen"
      side="left"
      title="Chats"
      :ui="{
        content: 'bg-(--chat-sidebar) pl-[env(safe-area-inset-left)]',
        header: 'pt-[max(1rem,env(safe-area-inset-top))]',
        close: 'top-[max(1rem,env(safe-area-inset-top))] size-10 justify-center',
        body: 'pb-[max(1rem,env(safe-area-inset-bottom))]'
      }"
    >
      <template #body>
        <SessionList
          :groups="groups"
          :active-id="activeId"
          :live="statuses"
          :unread="unread"
          :loading="sessionsPending"
          :has-more="hasMore"
          :error="sessionsError"
          @new-chat="newChat"
          @load-more="loadMore"
          @refresh="refresh"
          @select="select"
        />
      </template>
    </USlideover>

    <!-- Landscape phones reach `md`: keep both edges off the notch and the rounded corners. -->
    <div class="flex min-w-0 flex-1 flex-col pr-[env(safe-area-inset-right)] max-md:pl-[env(safe-area-inset-left)]">
      <!-- Equal sides keep the title centred while there is room; they never shrink below their
           content, so a long title truncates instead of running under the badge. The chat's
           model and mock toggle live in the chat page's floating info button. -->
      <header class="grid grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-2 px-3 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:hidden">
        <div class="flex">
          <UButton
            icon="i-lucide-menu"
            color="neutral"
            variant="ghost"
            aria-label="Open sessions"
            class="size-10 shrink-0 justify-center"
            @click="drawerOpen = true"
          />
        </div>
        <span class="min-w-0 truncate text-sm font-medium">
          {{ currentTitle }}
        </span>
        <div class="flex items-center justify-end gap-2">
          <span v-if="readonly" class="shrink-0 rounded-full bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-400">
            read-only
          </span>
          <!-- The chat page's floating info button sits here (same 0.75rem inset as this header). -->
          <span class="w-(--chat-info-size) shrink-0" aria-hidden="true" />
        </div>
      </header>

      <main class="flex min-h-0 flex-1 flex-col">
        <slot />
      </main>
    </div>

    <Transition leave-active-class="transition-opacity duration-(--enter-fade)" leave-to-class="opacity-0">
      <div
        v-if="!booted"
        class="fixed inset-0 z-50 grid place-items-center bg-(--ui-bg) text-neutral-400"
        role="status"
        aria-label="Loading"
      >
        <LoadingIndicator class="size-10" />
      </div>
    </Transition>
  </div>
</template>
