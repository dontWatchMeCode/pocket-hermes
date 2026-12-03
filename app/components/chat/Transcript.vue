<script setup lang="ts">
import { isSteerRow } from '~~/shared/gateway-transcript'
import { isPartStreaming } from '@nuxt/ui/utils/ai'
import { activitySummary, rowEntrances, transcriptRows, type DisplayMessage, type TranscriptRow } from '~~/shared/chat-presentation'
import { HistoryEdge } from '~~/shared/history-edge'
import { NearObserver } from '~/utils/near-observer'

const props = defineProps<{
  messages: DisplayMessage[]
  hasOlder: boolean
  canLoadOlder: boolean
  loadingOlder: boolean
  olderError: boolean
  thinking: boolean
}>()
const emit = defineEmits<{ loadOlder: [], retryOlder: [], revealed: [] }>()
const viewport = useTemplateRef<HTMLElement>('viewport')
const content = useTemplateRef<HTMLElement>('content')
// Keep expansion state when an offscreen row becomes a measured spacer.
const openGroups = reactive(new Set<string>())
const openDetails = reactive(new Set<string>())
const width = ref(0)
const edge = new HistoryEdge()
const near = shallowRef<NearObserver>()
let interacted = false
let following = true
let frame = 0
// While older rows land above, keep the row being read where it is. Browsers don't
// anchor at scrollTop 0 (and iOS Safari never does), so the new page would otherwise push
// the reading position down. Holding a row rather than the distance from the bottom keeps
// a turn streaming below from moving it. Reader scrolling picks a new row instead of
// ending the hold: the first page's Markdown chunk can settle much later.
let reading: { key: string, top: number } | null = null
// The hold's own writes also fire scroll events; only reader scrolling moves it.
let heldTop = -1
const holding = ref(false)
let holdTimer: ReturnType<typeof setTimeout> | undefined
const HOLD_MS = 2000
type Row = TranscriptRow | { id: string, type: 'history' } | { id: string, type: 'working' }
// Group ids carry over from the previous rows, so a group that grows at either end keeps its row.
const rows = computed<Row[]>(previous => [
  ...(props.hasOlder ? [{ id: 'history', type: 'history' as const }] : []),
  ...transcriptRows(props.messages, openGroups, new Set(previous?.flatMap(row => row.type === 'group' ? [row.id] : []))),
  ...(props.thinking ? [{ id: 'working', type: 'working' as const }] : [])
])
const CHROME = new Set(['history', 'working'])
// Filled before render, read once by each new row's setup; rows present at mount just show.
let entrances = new Map<string, 'open' | 'fade'>()
watch([() => rows.value.map(row => row.id), () => props.messages[0]?.keys[0]], ([next, part], [previous, previousPart]) => {
  entrances = rowEntrances(previous, next, CHROME, !!previousPart && part !== previousPart)
}, { flush: 'pre' })

// The first paint has every assistant row empty until its Markdown resolves, then the rows
// grow and the view re-pins to the bottom. Keep it invisible until that settles (or a cap
// passes, so a slow chunk never leaves it blank), then fade in.
const revealed = ref(false)
let unsettled = rows.value.filter(row => row.type === 'text' && row.role === 'assistant').length
let revealTimer: ReturnType<typeof setTimeout> | undefined
const REVEAL_CAP_MS = 300

function reveal() {
  if (revealed.value) return
  clearTimeout(revealTimer)
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(async () => {
    if (!interacted) await toBottom()
    revealed.value = true
    emit('revealed')
  })
}

// An older page can join the first turn without changing its row (a long tool turn cut
// mid-way), so detect prepends by the first source part instead.
const firstPart = computed(() => props.messages[0]?.keys[0])

/**
 * The first source row on screen. Group headers and the history row stay put while an older
 * page lands under them (it can join the first turn), so they never carry the position.
 */
function readingRow() {
  const element = viewport.value
  if (!element) return null
  const top = element.getBoundingClientRect().top
  for (const row of element.querySelectorAll<HTMLElement>('[data-row-type="text"], [data-row-type="activity"]')) {
    const rect = row.getBoundingClientRect()
    if (rect.bottom > top) return { key: row.dataset.rowKey!, top: rect.top - top }
  }
  return null
}

function hold() {
  const element = viewport.value
  if (!reading || !element) return
  const row = [...element.querySelectorAll<HTMLElement>('[data-row-key]')].find(row => row.dataset.rowKey === reading!.key)
  if (!row) return release()
  const drift = row.getBoundingClientRect().top - element.getBoundingClientRect().top - reading.top
  if (Math.abs(drift) >= 1) element.scrollTop += drift
  heldTop = element.scrollTop
}

function release() {
  reading = null
  holding.value = false
  clearTimeout(holdTimer)
}

watch(firstPart, (next, previous) => {
  if (!previous || next === previous || following) return
  reading = readingRow()
  if (!reading) return
  // Native anchoring would correct the same growth a second time.
  holding.value = true
  clearTimeout(holdTimer)
  holdTimer = setTimeout(release, HOLD_MS)
}, { flush: 'pre' })
watch(firstPart, hold, { flush: 'post' })

// By content, not object identity: a history reload rebuilds every part without changing them,
// and must not re-render every parked row.
function revision(row: Row) {
  if (row.type === 'text') return `${row.part.state}:${row.part.text}`
  if (row.type === 'activity') return row.part.type === 'reasoning'
    ? `${row.part.state}:${row.part.text}`
    : `${row.part.data.state}:${row.part.data.label}:${row.part.data.duration}`
  if (row.type === 'group') return JSON.stringify(activitySummary(row.entries.map(entry => entry.part)))
  if (row.type === 'history') return `${props.loadingOlder}:${props.olderError}:${props.canLoadOlder}`
  return row.type
}

function active(row: Row) {
  if (row.type === 'text') return row.part.state === 'streaming'
  if (row.type === 'activity') return row.part.type === 'reasoning'
    ? row.part.state === 'streaming'
    : row.part.data.state === 'running'
  return false
}

// One permanent live region: a status row inserted with its text is usually not announced.
// From the source parts, so a collapsed group still counts while its tools run.
const replying = computed(() => props.thinking || props.messages.some(message => message.parts.some(part =>
  part.type === 'data-tool'
    ? part.data.state === 'running'
    : (part.type === 'text' || part.type === 'reasoning') && part.state === 'streaming')))
const announcement = ref('')
watch(replying, (now, before) => {
  announcement.value = now ? 'Hermes is working…' : before ? 'Reply finished' : ''
})

function toggleGroup(row: Extract<TranscriptRow, { type: 'group' }>) {
  for (const entry of row.entries) {
    if (row.open) openGroups.delete(entry.key)
    else openGroups.add(entry.key)
  }
}

function toggleDetail(id: string, open: boolean) {
  if (open) openDetails.add(id)
  else openDetails.delete(id)
}

// One copy button per turn, under its last reply text: commentary between tools is not the answer.
// A steer row stays inside the running turn's boundary.
const answerRows = computed(() => {
  const ids = new Set<string>()
  let last = ''
  for (const row of rows.value) {
    if (row.type !== 'text' || isSteerRow(row)) continue
    if (row.role === 'user') {
      if (last) ids.add(last)
      last = ''
    } else last = row.id
  }
  if (last) ids.add(last)
  return ids
})

// Copy feedback belongs to one row at a time: the label flips to "Copied" and back.
const copiedRow = ref('')
let copyTimer: ReturnType<typeof setTimeout> | undefined
const COPY_FEEDBACK_MS = 1500

/** Clipboard API needs a secure context; an offscreen selection is the fallback. */
async function writeClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    try {
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      area.remove()
    }
  }
}

async function copyAnswer(id: string, text: string) {
  clearTimeout(copyTimer)
  copiedRow.value = (await writeClipboard(text)) ? id : ''
  if (!copiedRow.value) return
  copyTimer = setTimeout(() => {
    copiedRow.value = ''
  }, COPY_FEEDBACK_MS)
}

async function toBottom() {
  await nextTick()
  release()
  following = true
  if (viewport.value) viewport.value.scrollTop = viewport.value.scrollHeight
}
defineExpose({ toBottom })

function markdownReady() {
  // Initial Markdown setup is async. Finish opening at the latest message, but
  // never drag a reader back down if they started navigating in the meantime.
  if (!revealed.value) {
    if (--unsettled <= 0) reveal()
    return
  }
  if (!interacted) scheduleBottom()
}

function scheduleBottom() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => {
    if (following) void toBottom()
  })
}

function atBottom(element: HTMLElement) {
  return element.scrollHeight - element.clientHeight - element.scrollTop <= 32
}

/**
 * Input that may start a scroll. Whether it left the bottom is only the position's call
 * (`onScroll`): a click or a wheel at the bottom moves nothing, and must not stop following.
 * Scroll events run before animation frames, so a scheduled follow sees the new position.
 */
function navigate() {
  interacted = true
}

function loadOlder() {
  if (!props.canLoadOlder) return
  edge.requested()
  emit('loadOlder')
}

function onScroll() {
  const element = viewport.value
  if (!element) return
  if (!interacted) return
  if (reading && Math.abs(element.scrollTop - heldTop) >= 1) reading = readingRow()
  following = atBottom(element)
  if (edge.reached(element.scrollTop, props.canLoadOlder)) emit('loadOlder')
}

function onWheel(event: WheelEvent) {
  navigate()
  // A short page may have no scroll event, even when wheeling upward at its top.
  if (event.deltaY < 0 && edge.reached(viewport.value?.scrollTop ?? 0, props.canLoadOlder)) emit('loadOlder')
}

let resize: ResizeObserver | undefined
onMounted(() => {
  resize = new ResizeObserver(() => {
    width.value = viewport.value?.clientWidth ?? 0
    if (reading) hold()
    else if (following) scheduleBottom()
  })
  if (content.value) resize.observe(content.value)
  if (viewport.value) {
    resize.observe(viewport.value)
    near.value = new NearObserver(viewport.value, '800px')
  }
  void toBottom()
  if (unsettled > 0) revealTimer = setTimeout(reveal, REVEAL_CAP_MS)
  else reveal()
})
onBeforeUnmount(() => {
  release()
  clearTimeout(revealTimer)
  clearTimeout(copyTimer)
  cancelAnimationFrame(frame)
  resize?.disconnect()
  near.value?.disconnect()
})
</script>

<template>
  <div
    ref="viewport"
    class="chat-viewport min-h-0 flex-1 overflow-y-auto overscroll-contain"
    :class="{ '[overflow-anchor:none]': holding }"
    data-testid="measured-transcript"
    role="region"
    aria-label="Conversation"
    tabindex="0"
    @wheel.passive="onWheel"
    @touchstart.passive="navigate"
    @pointerdown="navigate"
    @keydown="navigate"
    @scroll.passive="onScroll"
  >
    <p class="sr-only" role="status">
      {{ announcement }}
    </p>
    <!-- Desktop has no header: the top padding clears the floating info button for the first row. -->
    <div ref="content" class="chat-lane py-3 text-[15px] leading-[1.65] md:pt-(--chat-info-clear)" :class="revealed ? 'enter-fade' : 'opacity-0'">
      <ChatMeasuredRow
        v-for="(row, index) in rows"
        :key="row.id"
        v-slot="{ settled }"
        :observer="near"
        :revision="revision(row)"
        :width="width"
        :expanded="row.type === 'group' ? row.open : openDetails.has(row.id)"
        :defer="row.type === 'text' && row.role === 'assistant'"
        :active="active(row)"
        :enter="entrances.get(row.id)"
        :data-row-key="row.id"
        :data-row-type="row.type"
        data-message
        class="px-3 sm:px-6"
      >
        <div v-if="row.type === 'history'" class="flex min-h-13 items-center justify-center text-sm text-(--chat-muted)" aria-live="polite">
          <span v-if="loadingOlder" class="flex items-center gap-2">
            <LoadingIndicator class="size-4" />
            Loading older messages…
          </span>
          <button
            v-else-if="olderError"
            type="button"
            class="min-h-10 px-2 underline"
            @click="emit('retryOlder')"
          >
            Could not load older messages — retry
          </button>
          <button
            v-else
            type="button"
            class="min-h-10 px-2 underline"
            :disabled="!canLoadOlder"
            @click="loadOlder"
          >
            Load older messages
          </button>
        </div>
        <ChatActivityChain
          v-else-if="row.type === 'group'"
          :entries="row.entries"
          :open="row.open"
          @toggle="toggleGroup(row)"
        />
        <!-- The open chain ends with room before the reply it led to; the gap sits outside the rule. -->
        <div
          v-else-if="row.type === 'activity'"
          class="ml-2.5 border-l border-(--ui-border) pl-4 text-(--chat-muted)"
          :class="rows[index + 1]?.type !== 'activity' && 'mb-4'"
        >
          <ChatToolActivity
            v-if="row.part.type === 'data-tool'"
            :tool="row.part.data"
            :open="openDetails.has(row.id)"
            @update:open="toggleDetail(row.id, $event)"
          />
          <ChatThoughtActivity
            v-else
            :text="row.part.text"
            :streaming="row.part.state === 'streaming'"
            :open="openDetails.has(row.id)"
            @update:open="toggleDetail(row.id, $event)"
          />
        </div>
        <!-- Assistant text has no panel, so separate replies get twice the gap to read apart. -->
        <div
          v-else-if="row.type === 'text'"
          class="flex min-w-0"
          :class="row.role === 'user' ? 'justify-end pb-3' : 'pb-6'"
        >
          <ChatUserMessage v-if="row.role === 'user'" :text="row.part.text" :steer="isSteerRow(row)" />
          <div v-else class="flex w-full min-w-0 flex-col items-start">
            <div class="chat-bubble">
              <Suspense @resolve="settled(); markdownReady()">
                <ChatComark
                  :value="row.part.text"
                  :streaming="isPartStreaming(row.part)"
                  class="[&_img]:max-h-[70vh] [&_img]:max-w-full [&_img]:rounded-lg [&_img]:object-contain"
                />
              </Suspense>
            </div>
            <button
              v-if="answerRows.has(row.id) && !isPartStreaming(row.part)"
              type="button"
              class="relative mt-1 inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-xs text-(--chat-muted) transition-colors hover:text-(--ui-text) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ui-text)"
              :aria-label="copiedRow === row.id ? 'Answer copied' : 'Copy answer'"
              @click="copyAnswer(row.id, row.part.text)"
            >
              <UIcon :name="copiedRow === row.id ? 'i-lucide-check' : 'i-lucide-copy'" class="size-3.5" />
              <span aria-live="polite">{{ copiedRow === row.id ? 'Copied' : '' }}</span>
            </button>
          </div>
        </div>
        <div v-else class="flex items-center gap-2 px-1 pb-3 text-sm text-(--chat-muted)">
          <LoadingIndicator class="size-4" />
          Working…
        </div>
      </ChatMeasuredRow>
    </div>
  </div>
</template>
