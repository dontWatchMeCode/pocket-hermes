<script setup lang="ts">
const { groups, error: sessionsError } = useSessions()
const { statuses } = useActiveSessions()
const route = useRoute()
const drawerOpen = ref(false)

const activeId = computed(() => (route.params.id as string | undefined))

function newChat() {
  drawerOpen.value = false
  return navigateTo('/')
}

function select(id: string) {
  drawerOpen.value = false
  return navigateTo(`/chat/${id}`)
}

watch(() => route.fullPath, () => {
  drawerOpen.value = false
})
</script>

<template>
  <div class="flex h-dvh overflow-hidden bg-(--ui-bg) text-(--ui-text)">
    <aside
      class="hidden w-64 shrink-0 flex-col border-r border-(--ui-border) pt-4 md:flex"
    >
      <div class="px-4 pb-3 text-sm font-semibold tracking-tight">
        Hermes
      </div>
      <SessionList
        :groups="groups"
        :active-id="activeId"
        :live="statuses"
        :error="sessionsError ? 'Sessions unavailable — gateway not reachable.' : ''"
        @new-chat="newChat"
        @select="select"
      />
    </aside>

    <USlideover v-model:open="drawerOpen" side="left" title="Sessions">
      <template #body>
        <SessionList
          :groups="groups"
          :active-id="activeId"
          :live="statuses"
          @new-chat="newChat"
          @select="select"
        />
      </template>
    </USlideover>

    <div class="flex min-w-0 flex-1 flex-col">
      <header class="flex items-center gap-2 px-3 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:hidden">
        <UButton
          icon="i-lucide-menu"
          color="neutral"
          variant="ghost"
          aria-label="Open sessions"
          @click="drawerOpen = true"
        />
        <span class="text-sm font-semibold">Hermes</span>
      </header>

      <main class="flex min-h-0 flex-1 flex-col">
        <slot />
      </main>
    </div>
  </div>
</template>
