<script setup lang="ts">
import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'
import type { HistoryPage } from '~~/shared/chat'
import { transcriptState } from '~~/shared/gateway-transcript'
import { mockApproval, mockLongTranscript, mockMessages, mockQuestion, mockRunning } from '~/utils/mock-chat'
import { setSessionActivity } from '~/composables/useActiveSessions'
import { useReadOnly } from '~/composables/useReadOnly'

const route = useRoute()
const id = route.params.id as string
const mock = computed(() => route.query.mock === '1')
const readonly = useReadOnly()
const pending = useState<{ id: string | null, text: string }>('pendingPrompt', () => ({ id: null, text: '' }))
const input = ref('')
const viewport = ref<HTMLElement>()
const transcript = ref<HTMLElement>()
const followBottom = ref(true)
let lastScrollTop = 0
const mounted = ref(false)
const historyReady = ref(false)
const nextOffset = ref<number | null>(null)
const loadingOlder = ref(false)
const olderError = ref(false)
let historyBoundary: number | null = null
const { messages, status, error, historyPending, historyError, page: data, attached, model, controls, uncertainPrompt, sendMessage, stop, approve, answer, retry } = useGatewayChat(id, computed(() => !mock.value))
const historyStatus = computed(() => historyPending.value ? 'pending' : historyError.value ? 'error' : 'success')

// Mock chat: same components, no gateway and no tokens. `?mock=1` on a real session so the
// sidebar row for it is the one that shows the working spinner.
const mockState = shallowRef(transcriptState(mockMessages()))
const mockControls = shallowRef<ServerRequest[]>([])
const viewMessages = computed(() => mock.value ? mockState.value.messages : messages.value)
const viewStatus = computed(() => mock.value ? mockState.value.status : status.value)
const viewControls = computed(() => mock.value ? mockControls.value : controls.value)
const mockWorking = computed(() => mock.value && mockState.value.status !== 'ready')
const mockDisconnected = ref(false)
const mockHasApproval = computed(() => mockControls.value.some(control => control.id === 'mock-approval'))
const mockHasQuestion = computed(() => mockControls.value.some(control => control.id === 'mock-question'))

// Streaming text, so caret/reflow/auto-follow can be judged instead of only the settled view.
const STREAM_STEPS = [
  'Checking the stream. ',
  'A second sentence arrives while the viewport is pinned. ',
  'Then a third, slightly longer one that has to wrap on a phone. ',
  'And a fourth to make sure the follow behaviour still holds. '
]
let streamTimer: ReturnType<typeof setInterval> | undefined

function stopStream() {
  if (streamTimer) clearInterval(streamTimer)
  streamTimer = undefined
}

function startStream() {
  stopStream()
  let step = 0
  streamTimer = setInterval(() => {
    if (!mock.value || step >= STREAM_STEPS.length) {
      stopStream()
      return
    }
    const fragment = STREAM_STEPS[step++]!
    mockState.value = {
      ...mockState.value,
      messages: mockState.value.messages.map((message, index) => index === mockState.value.messages.length - 1
        ? {
            ...message,
            parts: message.parts.map((part, partIndex) => part.type === 'text' && partIndex === 1
              ? { ...part, text: part.text + fragment }
              : part)
          }
        : message)
    }
  }, 400)
}

/** Stop shows the transition real turns have: tool → interrupted, status → ready. */
function stopMockWorking() {
  stopStream()
  mockState.value = {
    ...mockState.value,
    status: 'ready',
    activeId: null,
    messages: mockState.value.messages.map(message => ({
      ...message,
      parts: message.parts.map((part) => {
        if (part.type === 'data-tool' && part.data.state === 'running') {
          return { ...part, data: { ...part.data, state: 'interrupted' as const } }
        }
        return part.type === 'text' || part.type === 'reasoning' ? { ...part, state: 'done' as const } : part
      })
    }))
  }
  setSessionActivity(id, null)
}

function toggleMock() {
  return navigateTo(mock.value ? `/chat/${id}` : `/chat/${id}?mock=1`)
}

function reconnect() {
  if (mock.value) {
    mockDisconnected.value = false
    return
  }
  void retry()
}

function toggleWorking() {
  if (mockWorking.value) {
    stopMockWorking()
    return
  }
  // Append a running turn under the history: follow-scroll and growth need the tail.
  mockState.value = { ...transcriptState(mockRunning()), status: 'streaming' }
  setSessionActivity(id, 'working')
  startStream()
}

function toggleLongTranscript() {
  stopMockWorking()
  mockState.value = transcriptState(mockLongTranscript())
}

function clearMock() {
  stopMockWorking()
  mockState.value = transcriptState()
}

onBeforeUnmount(() => {
  stopStream()
})
function toggleApproval() {
  mockControls.value = mockControls.value.some(control => control.id === 'mock-approval')
    ? mockControls.value.filter(control => control.id !== 'mock-approval')
    : [...mockControls.value, mockApproval() as unknown as ServerRequest]
}
function toggleQuestion() {
  mockControls.value = mockControls.value.some(control => control.id === 'mock-question')
    ? mockControls.value.filter(control => control.id !== 'mock-question')
    : [...mockControls.value, mockQuestion() as unknown as ServerRequest]
}

function onApprove(control: ServerRequest, choice: string) {
  if (mock.value) mockControls.value = mockControls.value.filter(item => item !== control)
  else approve(control, choice)
}
function onAnswer(control: ServerRequest, qid: string, value: string | null) {
  if (mock.value) mockControls.value = mockControls.value.filter(item => item !== control)
  else void answer(control, qid, value)
}

const hasContent = computed(() =>
  viewMessages.value.some(message => message.parts?.some(part => part.type === 'data-tool' || ((part.type === 'text' || part.type === 'reasoning') && part.text?.trim())))
)

// One loading state on first open: history fetch and gateway attach run together and both
// end in the same spinner, instead of stacking two status lines above the composer.
const initialising = computed(() => !mock.value && !hasContent.value && (historyPending.value || !attached.value))

watch([historyStatus, data, mounted, initialising], () => {
  if (mock.value) return
  if (historyStatus.value !== 'success' || !mounted.value) return
  nextOffset.value = data.value?.nextOffset ?? null
  historyBoundary = data.value?.latestId ?? null
  // Nothing to position: reveal the empty state once the gateway is attached.
  if (!hasContent.value && !initialising.value) historyReady.value = true
}, { immediate: true })

async function scrollTranscriptToBottom() {
  await nextTick()
  if (viewport.value) viewport.value.scrollTop = viewport.value.scrollHeight
}

async function revealHistory() {
  if (historyReady.value) return
  await scrollTranscriptToBottom()
  historyReady.value = true
}

const busy = computed(() => viewStatus.value === 'submitted' || viewStatus.value === 'streaming')
// The transcript is on screen but the socket is not attached: fade it, float the bar.
// In mock mode a toggle drives the same state so it can be checked without killing anything.
const stale = computed(() => hasContent.value && (mock.value ? mockDisconnected.value : !attached.value))

async function loadOlder() {
  if (nextOffset.value === null || loadingOlder.value || busy.value || !historyReady.value) return
  loadingOlder.value = true
  olderError.value = false
  try {
    const page = await $fetch<HistoryPage>(`/api/sessions/${id}/messages`, {
      query: { offset: nextOffset.value }
    })
    if (busy.value) return
    const el = viewport.value
    const height = el?.scrollHeight ?? 0
    const top = el?.scrollTop ?? 0
    followBottom.value = false
    if (el) el.style.overflowAnchor = 'none'
    const existing = new Set(messages.value.map(message => message.id))
    messages.value = [
      ...page.messages.filter(message => !existing.has(message.id)
        && historyBoundary !== null && Number(message.id) <= historyBoundary),
      ...messages.value
    ]
    nextOffset.value = page.nextOffset
    await nextTick()
    // Prepending history must leave the message being read in the same place.
    if (el) {
      el.scrollTop = top + el.scrollHeight - height
      el.style.overflowAnchor = ''
    }
  } catch {
    olderError.value = true
  } finally {
    if (viewport.value) viewport.value.style.overflowAnchor = ''
    loadingOlder.value = false
  }
}

function onScroll() {
  const el = viewport.value
  const previousTop = lastScrollTop
  if (el) {
    if (el.scrollTop < lastScrollTop) followBottom.value = false
    else if (el.scrollHeight - el.scrollTop - el.clientHeight < 100) followBottom.value = true
    lastScrollTop = el.scrollTop
  }
  if (el && el.scrollTop < 160 && el.scrollTop < previousTop && el.scrollHeight > el.clientHeight && !olderError.value) {
    void loadOlder()
  }
}

const { sessions } = useSessions()
const title = computed(() => sessions.value?.find(session => session.id === id)?.title ?? 'New conversation')

function submit() {
  const text = input.value.trim()
  if (!text) return
  if (readonly.value && !mock.value) {
    input.value = text
    return
  }
  followBottom.value = true
  input.value = ''
  if (mock.value) {
    mockState.value = {
      ...mockState.value,
      messages: [
        ...mockState.value.messages,
        { id: `mock-user-${Date.now()}`, role: 'user', parts: [{ type: 'text', text }] },
        { id: `mock-reply-${Date.now()}`, role: 'assistant', parts: [{ type: 'text', text: 'Mock reply — nothing was sent to the gateway.', state: 'done' }] }
      ]
    }
    return
  }
  if (!attached.value) {
    input.value = text
    return
  }
  void sendMessage({ text }).then((sent) => {
    // Never lose typed text to a refusal (still attaching, busy, unconfirmed).
    if (!sent) input.value = text
  })
}

watch(attached, (ready) => {
  const draft = pending.value
  if (!ready || draft.id !== id || !draft.text) return
  pending.value = { id: null, text: '' }
  void sendMessage({ text: draft.text }).then((sent) => {
    if (!sent) input.value = draft.text
  })
})

onMounted(() => {
  mounted.value = true
  if (mock.value) historyReady.value = true
  // Markdown/highlighting can finish after Vue's first DOM update.
  const observer = new ResizeObserver(() => {
    if (followBottom.value && historyReady.value && viewport.value) {
      viewport.value.scrollTop = viewport.value.scrollHeight
    }
  })
  if (transcript.value) observer.observe(transcript.value)
  onBeforeUnmount(() => {
    observer.disconnect()
    if (mock.value) setSessionActivity(id, 'idle')
  })
})

watch(mock, (value) => {
  if (value && mockWorking.value) setSessionActivity(id, 'working')
  // The query changes on the same component instance, so the Suspense boundary does not
  // resolve again: re-run the measure-and-scroll step when the real chat comes back.
  if (value) historyReady.value = true
  else {
    void scrollTranscriptToBottom()
  }
  if (!value) setSessionActivity(id, null)
})

// The mock transcript paints synchronously; nothing to measure under a spinner.
watch(hasContent, (value) => {
  if (mock.value && value) historyReady.value = true
}, { immediate: true })
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <header class="hidden items-center gap-3 border-b border-(--ui-border) px-4 py-2.5 md:flex">
      <p class="truncate text-[13px] font-medium text-neutral-300">
        {{ title }}
      </p>
      <div class="ml-auto flex shrink-0 items-center gap-2">
        <button
          type="button"
          class="grid size-6 place-items-center rounded-md text-neutral-400 transition-colors hover:bg-white/5 hover:text-white"
          :aria-label="mock ? 'Exit mock chat' : 'Open mock chat'"
          :title="mock ? 'Exit mock chat' : 'Mock chat: fixtures, no gateway'"
          @click="toggleMock"
        >
          <UIcon :name="mock ? 'i-lucide-x' : 'i-lucide-flask-conical'" class="size-3.5" />
        </button>
        <span class="shrink-0 rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-neutral-400">
          {{ mock ? 'mock' : model }}
        </span>
      </div>
    </header>

    <div class="relative flex min-h-0 flex-1 flex-col">
      <div
        ref="viewport"
        class="min-h-0 flex-1 overflow-y-auto overscroll-contain transition-opacity"
        :class="stale ? 'opacity-40' : ''"
        @scroll="onScroll"
      >
        <div ref="transcript" class="mx-auto w-full max-w-3xl px-4 pt-6 text-[15px] leading-7">
          <div v-if="!mock && historyStatus === 'success' && nextOffset !== null" class="flex justify-center pb-4" aria-live="polite">
            <UButton
              color="neutral"
              variant="ghost"
              :loading="loadingOlder"
              :disabled="busy || !historyReady"
              @click="loadOlder"
            >
              {{ olderError ? 'Could not load older messages — retry' : 'Load older messages' }}
            </UButton>
          </div>

          <div v-if="hasContent" :class="{ invisible: !historyReady }">
            <Suspense @resolve="revealHistory">
              <UChatMessages
                should-auto-scroll
                :should-scroll-to-bottom="false"
                :messages="viewMessages"
                :status="viewStatus"
                :spacing-offset="140"
              >
                <template #content="{ message }">
                  <ChatMessageContent :message="message" />
                </template>
              </UChatMessages>
              <template #fallback>
                <div class="h-24" />
              </template>
            </Suspense>
          </div>

          <div v-else-if="historyError" class="mb-4 rounded-xl border border-(--ui-error)/30 bg-(--ui-error)/5 px-3 py-2 text-sm text-(--ui-error)">
            Could not load this conversation — the gateway did not answer.
            <button type="button" class="underline" @click="retry">
              Retry
            </button>
          </div>

          <div v-else-if="!initialising" class="flex flex-col items-center gap-2 py-16 text-center">
            <p class="text-base font-medium text-neutral-300">
              New conversation
            </p>
            <p class="max-w-sm text-sm text-neutral-500">
              It runs on your own gateway — tools, files and history stay on the box.
            </p>
          </div>
        </div>
      </div>

      <!-- The transcript is stale while the socket is down: fade it and float the status
           bar over its lower edge, just above the composer. -->
      <div
        v-if="stale"
        class="absolute inset-x-0 bottom-0 z-20 px-3 pb-2"
        role="status"
        aria-live="polite"
      >
        <div class="mx-auto flex w-full max-w-[450px] items-start gap-2 rounded-xl border border-(--ui-border) bg-(--ui-bg-elevated) px-3 py-2 text-sm shadow-lg">
          <UIcon name="i-lucide-loader-circle" class="mt-0.5 size-4 shrink-0 animate-spin text-neutral-400" />
          <!-- Width stays fixed; long errors wrap and the bar grows in height only. -->
          <p class="min-w-0 flex-1 whitespace-pre-wrap break-words text-neutral-300">
            {{ mock ? 'Simulated disconnect — nothing was contacted.' : (error?.message ?? 'Reconnecting to the gateway…') }}
          </p>
          <UButton
            size="xs"
            color="neutral"
            variant="soft"
            class="shrink-0"
            @click="reconnect"
          >
            Reconnect
          </UButton>
        </div>
      </div>

      <!-- Covers the transcript while it is measured and scrolled, so the first paint is
           already at the bottom and nothing jumps when it is revealed. Outside the scroll
           container so it can never scroll away. -->
      <div
        v-if="!mock && !historyReady && !historyError"
        class="absolute inset-0 flex items-center justify-center gap-2 bg-(--ui-bg) text-sm text-neutral-400"
        aria-live="polite"
      >
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
        Loading conversation…
      </div>
    </div>

    <div class="mx-auto w-full max-w-3xl px-4">
      <ChatGatewayControls
        :controls="viewControls"
        :disabled="readonly || (mock ? mockDisconnected : !attached)"
        @approve="onApprove"
        @answer="onAnswer"
      />
      <p v-if="!mock && uncertainPrompt" class="pb-2 text-sm text-amber-400" role="status">
        A previous submission could not be confirmed. Check history before sending it again.
        <button type="button" class="underline" @click="input = uncertainPrompt">
          Copy to draft
        </button>
      </p>
    </div>

    <!-- One 28px icon row: the mock chrome must not steal the space it is meant to judge. -->
    <div v-if="mock" class="mx-auto flex w-full max-w-3xl items-center gap-1 px-4 pb-2">
      <button
        type="button"
        class="grid size-7 place-items-center rounded-md transition-colors"
        :class="mockWorking ? 'bg-white/10 text-white' : 'text-neutral-400 hover:bg-white/5 hover:text-white'"
        :aria-pressed="mockWorking"
        :title="mockWorking ? 'Stop the simulated turn' : 'Simulate a running turn (streams text)'"
        aria-label="Simulate work"
        @click="toggleWorking"
      >
        <UIcon :name="mockWorking ? 'i-lucide-square' : 'i-lucide-loader-circle'" class="size-4" />
      </button>
      <button
        type="button"
        class="grid size-7 place-items-center rounded-md transition-colors"
        :class="mockHasApproval ? 'bg-white/10 text-white' : 'text-neutral-400 hover:bg-white/5 hover:text-white'"
        :aria-pressed="mockHasApproval"
        :title="mockHasApproval ? 'Hide the approval card' : 'Show an approval card'"
        aria-label="Approval card"
        @click="toggleApproval"
      >
        <UIcon name="i-lucide-shield" class="size-4" />
      </button>
      <button
        type="button"
        class="grid size-7 place-items-center rounded-md transition-colors"
        :class="mockHasQuestion ? 'bg-white/10 text-white' : 'text-neutral-400 hover:bg-white/5 hover:text-white'"
        :aria-pressed="mockHasQuestion"
        :title="mockHasQuestion ? 'Hide the clarify card' : 'Show a clarify card (single, multi, free text)'"
        aria-label="Clarify card"
        @click="toggleQuestion"
      >
        <UIcon name="i-lucide-circle-help" class="size-4" />
      </button>
      <button
        type="button"
        class="grid size-7 place-items-center rounded-md transition-colors"
        :class="mockDisconnected ? 'bg-amber-400/15 text-amber-400' : 'text-neutral-400 hover:bg-white/5 hover:text-white'"
        :aria-pressed="mockDisconnected"
        :title="mockDisconnected ? 'Reconnect' : 'Simulate a dropped connection'"
        aria-label="Simulated disconnect"
        @click="mockDisconnected = !mockDisconnected"
      >
        <UIcon name="i-lucide-wifi-off" class="size-4" />
      </button>
      <button
        type="button"
        class="grid size-7 place-items-center rounded-md text-neutral-400 transition-colors hover:bg-white/5 hover:text-white"
        title="Load a long transcript (scroll and stickiness)"
        aria-label="Long transcript"
        @click="toggleLongTranscript"
      >
        <UIcon name="i-lucide-rows-3" class="size-4" />
      </button>
      <button
        type="button"
        class="grid size-7 place-items-center rounded-md text-neutral-400 transition-colors hover:bg-white/5 hover:text-white"
        title="Empty conversation state"
        aria-label="Empty state"
        @click="clearMock"
      >
        <UIcon name="i-lucide-square-dashed" class="size-4" />
      </button>
      <span class="ml-1 truncate text-[11px] text-neutral-500">Mock — no prompts, no model turns</span>
    </div>

    <ChatComposer
      v-model="input"
      :placeholder="readonly && !mock ? 'Read-only mode — sending is disabled' : undefined"
      :status="viewStatus"
      :disabled="readonly || (mock ? mockDisconnected : (!attached || historyPending))"
      @submit="submit"
      @stop="mock ? toggleWorking() : stop()"
    />
  </div>
</template>
