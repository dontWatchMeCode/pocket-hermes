<script setup lang="ts">
import { resumeGateway, suspendGateway } from '~/composables/useGatewayConnection'

const { groups, error: sessionsError, pending: sessionsPending } = useSessions()
const { loaded: pinsLoaded } = usePins()
const { statuses } = useActiveSessions()
const readonly = useReadOnly()
const route = useRoute()
const drawerOpen = ref(false)

const activeId = computed(() => (route.params.id as string | undefined))
const mock = computed(() => route.query.mock === '1')
const currentTitle = computed(() => {
  const item = groups.value.flatMap(group => group.items).find(session => session.id === activeId.value)
  if (!activeId.value) return 'Hermes'
  return item?.title ?? NEW_CHAT_TITLE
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

function toggleMock() {
  const id = activeId.value
  if (!id) return
  return navigateTo(`/chat/${id}${mock.value ? '' : '?mock=1'}`)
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
      <div class="flex items-center gap-2.5 px-5 pb-5 text-base font-semibold tracking-tight">
        <UIcon name="i-lucide-orbit" class="size-5 text-neutral-400" />
        Hermes
        <span v-if="readonly" class="ml-auto rounded-full bg-amber-400/10 px-2 py-0.5 text-[10px] font-medium text-amber-400">
          read-only
        </span>
      </div>
      <SessionList
        :groups="groups"
        :active-id="activeId"
        :live="statuses"
        :loading="sessionsPending"
        :error="sessionsError ? 'Sessions unavailable.' : ''"
        @new-chat="newChat"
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
          :loading="sessionsPending"
          :error="sessionsError ? 'Sessions unavailable.' : ''"
          @new-chat="newChat"
          @select="select"
        />
      </template>
    </USlideover>

    <!-- Landscape phones reach `md`: keep both edges off the notch and the rounded corners. -->
    <div class="flex min-w-0 flex-1 flex-col pr-[env(safe-area-inset-right)] max-md:pl-[env(safe-area-inset-left)]">
      <!-- Equal flexible sides keep the title centred whatever sits on the right. -->
      <header class="flex items-center gap-2 px-3 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:hidden">
        <div class="flex flex-1 basis-0">
          <UButton
            icon="i-lucide-menu"
            color="neutral"
            variant="ghost"
            aria-label="Open sessions"
            class="size-10 shrink-0 justify-center"
            @click="drawerOpen = true"
          />
        </div>
        <component :is="activeId ? 'h1' : 'span'" class="min-w-0 truncate text-sm font-medium">
          {{ currentTitle }}
        </component>
        <div class="flex flex-1 basis-0 items-center justify-end gap-2">
          <span v-if="mock" class="shrink-0 rounded-full bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-400" title="Mock — no prompts, no model turns">
            mock
          </span>
          <span v-else-if="readonly" class="shrink-0 rounded-full bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-400">
            read-only
          </span>
          <button
            v-if="activeId"
            class="grid size-10 shrink-0 place-items-center rounded-md text-neutral-400 transition-colors hover:bg-white/5 hover:text-white"
            type="button"
            :aria-label="mock ? 'Exit mock chat' : 'Open mock chat'"
            :title="mock ? 'Exit mock chat' : 'Mock chat: fixtures, no model turns'"
            @click="toggleMock"
          >
            <UIcon :name="mock ? 'i-lucide-x' : 'i-lucide-flask-conical'" class="size-4" />
          </button>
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
