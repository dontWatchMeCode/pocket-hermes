<script setup lang="ts">
defineProps<{ groups: SessionGroup[]; activeId?: string }>()
const emit = defineEmits<{ newChat: []; select: [id: string] }>()
</script>

<template>
  <nav class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-2 pb-4">
    <UButton
      block
      color="neutral"
      variant="subtle"
      icon="i-lucide-plus"
      label="New chat"
      class="justify-start rounded-xl"
      @click="emit('newChat')"
    />

    <div v-for="group in groups" :key="group.id" class="flex flex-col gap-1">
      <p class="px-2 text-xs font-medium tracking-wide text-(--ui-text-dimmed)">
        {{ group.label }}
      </p>
      <button
        v-for="session in group.items"
        :key="session.id"
        type="button"
        class="truncate rounded-lg px-2 py-1.5 text-left text-sm text-(--ui-text-muted) transition-colors hover:bg-(--ui-bg-elevated) hover:text-(--ui-text)"
        :class="session.id === activeId && 'bg-(--ui-bg-elevated) text-(--ui-text)'"
        @click="emit('select', session.id)"
      >
        {{ session.title }}
      </button>
    </div>

    <p v-if="!groups.length" class="px-2 text-sm text-(--ui-text-dimmed)">
      No sessions yet.
    </p>
  </nav>
</template>
