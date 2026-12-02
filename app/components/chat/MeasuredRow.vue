<script setup lang="ts">
import type { NearObserver } from '~/utils/near-observer'

// Render once in normal flow. Only settled, measured rows may become spacers.
const props = defineProps<{
  observer: NearObserver | undefined
  revision: unknown
  width: number
  expanded: boolean
  defer: boolean
  active: boolean
  enter?: 'open' | 'fade'
  /** Plain text kept for screen readers and Find while the row is parked. */
  text?: string
}>()
// Read once: the entrance belongs to the row's arrival, not to un-parking it later.
const entrance = ref(props.enter)
const wrapper = useTemplateRef<HTMLElement>('wrapper')
const content = useTemplateRef<HTMLElement>('content')
const rendered = ref(true)
const height = ref<number>()
const near = ref(true)
const ready = ref(!props.defer)
let resize: ResizeObserver | undefined
let frame = 0

function measure() {
  if (!content.value || !ready.value) return
  height.value = content.value.getBoundingClientRect().height
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => {
    const element = content.value
    if (!element || near.value || !ready.value || props.active || !height.value) return
    if (element.contains(document.activeElement)) return
    // An eager image has no final height until loaded; keep it mounted until then. A lazy
    // one never loads this far away, and re-renders before it comes into view.
    if ([...element.querySelectorAll('img')].some(image => !image.complete && image.loading !== 'lazy')) return
    rendered.value = false
  })
}

function settled() {
  ready.value = true
  void nextTick(measure)
}

function onNear(value: boolean) {
  near.value = value
  if (value && !rendered.value) {
    ready.value = !props.defer
    rendered.value = true
  }
  void nextTick(measure)
}

watch([() => props.revision, () => props.expanded, () => props.width], () => {
  if (!rendered.value) ready.value = !props.defer
  rendered.value = true
  void nextTick(measure)
})
watch(() => props.active, () => {
  void nextTick(measure)
})
watch(content, (element, previous) => {
  if (previous) resize?.unobserve(previous)
  if (element) resize?.observe(element)
}, { flush: 'post' })
watch(() => props.observer, (observer, previous) => {
  if (!wrapper.value) return
  previous?.unobserve(wrapper.value)
  observer?.observe(wrapper.value, onNear)
}, { flush: 'post' })

onMounted(() => {
  resize = new ResizeObserver(measure)
  if (content.value) resize.observe(content.value)
  measure()
  if (wrapper.value) props.observer?.observe(wrapper.value, onNear)
})
onBeforeUnmount(() => {
  cancelAnimationFrame(frame)
  resize?.disconnect()
  if (wrapper.value) props.observer?.unobserve(wrapper.value)
})
</script>

<template>
  <div
    ref="wrapper"
    class="relative"
    :data-parked="!rendered"
    :class="{ 'enter-open': entrance === 'open', 'enter-fade': entrance === 'fade' }"
    :style="!rendered ? { height: `${height}px` } : !ready && height ? { minHeight: `${height}px` } : undefined"
    @animationend.self="entrance = undefined"
  >
    <div
      v-if="rendered"
      ref="content"
      class="flow-root"
      @load.capture="measure"
      @error.capture="measure"
    >
      <slot :settled="settled" />
    </div>
    <div v-else-if="text" class="sr-only whitespace-pre-wrap">
      {{ text }}
    </div>
  </div>
</template>
