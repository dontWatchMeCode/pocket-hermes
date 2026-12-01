import type { Ref } from 'vue'

/** Within this many px of the live edge the transcript follows new content. */
const PIN_PX = 32
/** Start fetching older rows this far before the top is actually reached. */
const PRELOAD_PX = 1200
/**
 * Anchor candidates, coarse to fine. A whole turn can be one message thousands of px tall,
 * so anchoring must reach down to its blocks; a container is only used when nothing
 * inside it is on screen.
 */
const ANCHORS = '[data-message], .activity-chain, .activity-details > *, .comark-content > *, .chat-bubble-user'

/**
 * Scroll behaviour for a `flex-col-reverse` viewport. The browser keeps a reversed list
 * anchored to its bottom (scrollTop is 0 there and negative above), so streaming at the
 * live edge and prepending older rows need no scroll writes — which is what keeps iOS
 * momentum scrolling intact. Two writes are left, both only while reading above the live
 * edge: a live turn growing below keeps the topmost visible block in place, and an
 * expanded activity chain keeps its own summary in place. History that renders late
 * (markdown, images) is left to the layout; correcting it too double-shifts.
 */
export function useTranscriptScroll(options: {
  viewport: Ref<HTMLElement | undefined>
  content: Ref<HTMLElement | undefined>
  sentinel: Ref<HTMLElement | undefined>
  /** A turn is streaming into the bottom of the transcript. */
  live: () => boolean
  onTop: () => void
}) {
  const { viewport, content, sentinel, live, onTop } = options
  let anchor: { element: Element, top: number } | null = null
  // Prepending is anchored by the reversed layout itself; correcting it would double it.
  let prepending = false
  let toggled: { element: Element, top: number } | null = null
  let frame = 0
  let resize: ResizeObserver | undefined
  let reach: IntersectionObserver | undefined

  const pinned = () => (viewport.value?.scrollTop ?? 0) > -PIN_PX

  function recordAnchor() {
    const el = viewport.value
    anchor = null
    if (!el || pinned()) return
    const top = el.getBoundingClientRect().top
    for (const element of el.querySelectorAll(ANCHORS)) {
      const rect = element.getBoundingClientRect()
      if (rect.bottom <= top) continue
      anchor = { element, top: rect.top - top }
      // Descendants follow in document order; keep looking for a finer visible block.
      if (!element.querySelector(ANCHORS)) return
    }
  }

  function onScroll() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(recordAnchor)
  }

  function keepAnchor() {
    const el = viewport.value
    const target = toggled ?? (live() ? anchor : null)
    toggled = null
    if (prepending) prepending = false
    else if (el && target?.element.isConnected && !pinned()) {
      const drift = target.element.getBoundingClientRect().top - el.getBoundingClientRect().top - target.top
      if (Math.abs(drift) >= 1) el.scrollTop += drift
    }
    recordAnchor()
  }

  /** Before a `<details>` opens or closes: its summary is what the reader is looking at. */
  function onClick(event: MouseEvent) {
    const summary = (event.target as Element | null)?.closest('summary')
    const el = viewport.value
    if (!summary || !el) return
    toggled = { element: summary, top: summary.getBoundingClientRect().top - el.getBoundingClientRect().top }
  }

  /** Insert older rows above; the reversed layout keeps the reading position by itself. */
  function prepend(mutate: () => void) {
    prepending = true
    mutate()
    // A page that added nothing never resizes; rAF runs before the observer in a frame, so
    // two frames later the flag has either been consumed or is stale.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      prepending = false
    }))
  }

  /** Back to the live edge, e.g. after the user sends. */
  function toBottom() {
    if (viewport.value) viewport.value.scrollTop = 0
    anchor = null
  }

  /** Ask again after a load: a short page can leave the top still in reach. */
  function rearm() {
    if (!reach || !sentinel.value) return
    reach.unobserve(sentinel.value)
    reach.observe(sentinel.value)
  }

  onMounted(() => {
    // Runs after layout and before paint, so a corrected position is the first one drawn.
    resize = new ResizeObserver(keepAnchor)
    if (content.value) resize.observe(content.value)
    reach = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting)) onTop()
    }, { root: viewport.value, rootMargin: `${PRELOAD_PX}px 0px 0px 0px` })
    if (sentinel.value) reach.observe(sentinel.value)
    viewport.value?.addEventListener('scroll', onScroll, { passive: true })
    viewport.value?.addEventListener('click', onClick, { capture: true })
  })

  onBeforeUnmount(() => {
    cancelAnimationFrame(frame)
    resize?.disconnect()
    reach?.disconnect()
    viewport.value?.removeEventListener('scroll', onScroll)
    viewport.value?.removeEventListener('click', onClick, { capture: true })
  })

  return { pinned, prepend, rearm, toBottom }
}
