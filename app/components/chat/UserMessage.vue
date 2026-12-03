<script setup lang="ts">
import { attachmentDisplayName, messageAttachments } from '~~/shared/attachments'
import { isImageMediaPath } from '~~/shared/media'

/** `steer`: sent mid-turn; the model reads it after its current tool, not as a new turn. */
const props = defineProps<{ text: string, steer?: boolean }>()

// Same row shape live and stored: refs become thumbnails and chips, the rest is the bubble.
const parsed = computed(() => messageAttachments(props.text))
const images = computed(() => parsed.value.images.map(path => ({
  path,
  name: attachmentDisplayName(path),
  src: isImageMediaPath(path) ? `/api/media?path=${encodeURIComponent(path)}` : undefined
})))

const viewing = ref<{ src: string, name: string } | null>(null)
const lightboxOpen = computed({
  get: () => !!viewing.value,
  set: (open) => {
    if (!open) viewing.value = null
  }
})
</script>

<template>
  <div class="flex max-w-[88%] min-w-0 flex-col items-end gap-1.5 sm:max-w-[78%]">
    <div v-if="images.length" class="flex flex-wrap justify-end gap-1.5" data-testid="message-images">
      <button
        v-for="image in images"
        :key="image.path"
        type="button"
        class="block overflow-hidden rounded-2xl"
        :disabled="!image.src"
        :aria-label="`View ${image.name}`"
        @click="image.src && (viewing = { src: image.src, name: image.name })"
      >
        <ChatMarkdownImage
          :src="image.src"
          :alt="image.name"
          loading="lazy"
          class="max-h-60 max-w-full object-cover"
        />
      </button>
    </div>
    <div v-if="parsed.files.length" class="flex flex-wrap justify-end gap-1.5" data-testid="message-files">
      <span
        v-for="file in parsed.files"
        :key="file"
        class="flex max-w-full items-center gap-2 rounded-xl border border-(--ui-border) px-2.5 py-1.5 text-xs text-neutral-200"
        :title="file"
      >
        <UIcon name="i-lucide-file-text" class="size-4 shrink-0 text-neutral-400" />
        <span class="truncate">{{ attachmentDisplayName(file) }}</span>
      </span>
    </div>
    <span v-if="steer" class="flex items-center gap-1 px-1 text-xs text-(--chat-muted)">
      <UIcon name="i-lucide-corner-down-right" class="size-3" />
      Steer
    </span>
    <div v-if="parsed.text" class="chat-bubble chat-bubble-user">
      <p class="whitespace-pre-wrap">
        {{ parsed.text }}
      </p>
    </div>
    <UModal
      v-model:open="lightboxOpen"
      fullscreen
      :title="viewing?.name"
      :ui="{ content: 'bg-black/90 backdrop-blur-sm' }"
    >
      <template #content="{ close }">
        <!-- Any click closes, the image included: there is nothing in here to interact with. -->
        <div class="relative grid size-full cursor-zoom-out place-items-center p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]" @click="close">
          <img
            v-if="viewing"
            :src="viewing.src"
            :alt="viewing.name"
            class="max-h-full max-w-full rounded-lg object-contain"
          >
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            aria-label="Close image"
            class="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-[max(0.75rem,env(safe-area-inset-right))] size-10 justify-center rounded-full"
            @click.stop="close"
          />
        </div>
      </template>
    </UModal>
  </div>
</template>
