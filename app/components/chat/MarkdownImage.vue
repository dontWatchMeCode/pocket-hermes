<script setup lang="ts">
// Replaces <img> in rendered markdown: a missing or blocked image becomes a labelled card
// instead of the browser's broken-image glyph.
defineOptions({ inheritAttrs: false })

const props = defineProps<{ src?: string, alt?: string }>()
const image = useTemplateRef<HTMLImageElement>('image')
const failed = ref(false)
const name = computed(() => props.alt?.trim() || 'Image')

watch(() => props.src, () => {
  failed.value = false
})
// An image that failed before this component listened (cache, hydration) never fires error.
// `decode()` rather than `naturalWidth`: an SVG without intrinsic size has none, yet loaded.
onMounted(() => {
  const element = image.value
  if (!element?.complete) return
  const src = props.src
  element.decode().catch(() => {
    if (props.src === src) failed.value = true
  })
})
</script>

<template>
  <span
    v-if="failed || !src"
    class="media-fallback"
    role="img"
    :aria-label="`${name} — image unavailable`"
    data-testid="media-fallback"
  >
    <UIcon name="i-lucide-image-off" mode="svg" class="size-5 shrink-0" />
    <span class="min-w-0">
      <span class="block truncate font-medium text-(--ui-text)">{{ name }}</span>
      <span class="block text-xs">Image unavailable</span>
    </span>
  </span>
  <img
    v-else
    ref="image"
    v-bind="$attrs"
    :src
    :alt
    @error="failed = true"
  >
</template>
