<script lang="ts">
export interface ChatNotice {
  id: string
  title: string
  detail?: string
  text?: string
  headerAction?: { label: string, icon: string, run: () => void }
  actions?: Array<{ label: string, run: () => void, disabled?: boolean, close?: boolean }>
}
</script>

<script setup lang="ts">
const props = defineProps<{ items: ChatNotice[] }>()
const open = ref(false)
const label = computed(() => `Chat notices (${props.items.length})`)

watch(() => props.items.length, (count) => {
  if (!count) open.value = false
})
</script>

<template>
  <!-- Screen readers get each notice, not only the count on the button. -->
  <p class="sr-only" role="status" aria-atomic="false">
    <span v-for="item in items" :key="item.id" class="block">{{ item.title }}. {{ item.detail }}</span>
  </p>
  <UPopover
    v-if="items.length"
    v-model:open="open"
    :content="{ side: 'top', align: 'end', sideOffset: 10, collisionPadding: 12 }"
    arrow
  >
    <UButton
      type="button"
      icon="i-lucide-info"
      color="neutral"
      variant="ghost"
      size="sm"
      class="relative size-8 shrink-0 justify-center rounded-full text-orange-300 tap-target hover:bg-orange-400/10"
      :class="{ 'bg-orange-400/10': open }"
      :aria-label="label"
      :title="label"
    />
    <template #content>
      <div class="max-h-[min(60dvh,24rem)] w-[min(24rem,calc(100vw-1.5rem))] overflow-auto overscroll-contain px-3 py-2.5">
        <p class="pb-1 text-sm font-medium">
          Chat notices
        </p>
        <ul class="divide-y divide-(--ui-border)">
          <li v-for="item in items" :key="item.id" class="py-2 text-sm">
            <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <p class="min-w-0 font-medium">
                {{ item.title }}
              </p>
              <UButton
                v-if="item.headerAction"
                type="button"
                color="neutral"
                variant="link"
                size="sm"
                class="relative shrink-0 px-0 py-0 text-(--chat-muted) hover:text-(--ui-text) tap-target"
                :ui="{ trailingIcon: 'size-3' }"
                :label="item.headerAction.label"
                :trailing-icon="item.headerAction.icon"
                @click="item.headerAction.run()"
              />
            </div>
            <p v-if="item.detail" class="mt-1 whitespace-pre-wrap break-words text-(--chat-muted)">
              {{ item.detail }}
            </p>
            <pre v-if="item.text" class="mt-2 max-h-40 overflow-auto rounded-lg bg-(--ui-bg-elevated) p-2 text-xs whitespace-pre-wrap break-words">{{ item.text }}</pre>
            <div v-if="item.actions?.length" class="mt-1 flex flex-wrap gap-2">
              <UButton
                v-for="action in item.actions"
                :key="action.label"
                type="button"
                color="neutral"
                variant="ghost"
                size="sm"
                :label="action.label"
                :disabled="action.disabled"
                @click="action.run(); if (action.close) open = false"
              />
            </div>
          </li>
        </ul>
      </div>
    </template>
  </UPopover>
</template>
