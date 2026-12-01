<script setup lang="ts">
import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'
import type { HistoryPage } from '~~/shared/chat'
import type { CommandDispatchResult, SlashExecResult } from '~~/third_party/hermes/gateway-contract.generated'
import { isBuiltinDispatchRefusal, parseSlashCommand } from '~~/shared/composer-triggers'
import { attachmentLabel } from '~~/shared/attachments'
import { transcriptState } from '~~/shared/gateway-transcript'
import { conversationMessages } from '~~/shared/chat-presentation'
import { mockApproval, mockLongTranscript, mockMessages, mockQuestion, mockRunningTurn } from '~/utils/mock-chat'
import { setSessionActivity } from '~/composables/useActiveSessions'
import { useComposerCommands } from '~/composables/useComposerCommands'
import { gatewayRequest } from '~/composables/useGatewayConnection'
import { useReadOnly } from '~/composables/useReadOnly'

definePageMeta({
  key: route => `${route.params.id}${route.query.mock === '1' ? '-mock' : ''}`
})

const route = useRoute()
const id = route.params.id as string
const mock = computed(() => route.query.mock === '1')
const readonly = useReadOnly()
const pending = useState<{ id: string | null, text: string }>('pendingPrompt', () => ({ id: null, text: '' }))
const input = ref('')
const composer = ref<{ setCaret: (position: number) => void } | null>(null)
const caret = ref(0)
const commandOutput = ref<{ name: string, text: string } | null>(null)
const { items: attachments, error: attachmentError, add: addAttachments, remove: removeAttachment, clear: clearAttachments } = useChatAttachments()

async function dropAttachment(id: string) {
  const item = attachments.value.find(entry => entry.id === id)
  if (!item || mock.value) {
    removeAttachment(id)
    return
  }
  // A staged image stays queued on the gateway; keep the chip if detaching failed so the
  // user can retry instead of silently letting it ride the next prompt.
  if (!(await detachAttachment(item))) return
  removeAttachment(id)
}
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
const { messages, status, error, historyPending, historyError, page: data, attached, ready, model, controls, uncertainPrompt, uncertain, answering, reconnecting, sending, sendMessage, detachAttachment, runtimeSession, stop, approve, answer, retry } = useGatewayChat(id, computed(() => !mock.value))
const historyStatus = computed(() => historyPending.value ? 'pending' : historyError.value ? 'error' : 'success')

const {
  open: suggestionsOpen,
  rows: suggestions,
  index: suggestionIndex,
  loading: suggestionsLoading,
  refresh: refreshSuggestions,
  move: moveSuggestion,
  accept: acceptSuggestion,
  close: closeSuggestions
} = useComposerCommands(
  () => runtimeSession.value,
  () => !mock.value && attached.value
)
const commandRunning = ref(false)

// Mock chat: same components, no gateway and no tokens. `?mock=1` on a real session so the
// sidebar row for it is the one that shows the working spinner.
const mockState = shallowRef(transcriptState(mockMessages()))
const mockControls = shallowRef<ServerRequest[]>([])
const viewMessages = computed(() => mock.value ? mockState.value.messages : messages.value)
const displayMessages = computed(() => conversationMessages(viewMessages.value))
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
  // Append under whatever is on screen (fixtures, a long transcript, an answered question)
  // so follow-scroll and growth can be judged against real context.
  mockState.value = {
    ...mockState.value,
    status: 'streaming',
    messages: [...mockState.value.messages, ...mockRunningTurn()]
  }
  followBottom.value = true
  void scrollTranscriptToBottom()
  setSessionActivity(id, 'working')
  startStream()
}

const mockActions = computed(() => [
  {
    id: 'work',
    icon: mockWorking.value ? 'i-lucide-square' : 'i-lucide-loader-circle',
    label: mockWorking.value ? 'Stop the simulated turn' : 'Simulate a streaming turn',
    active: mockWorking.value,
    run: toggleWorking
  },
  {
    id: 'approval',
    icon: 'i-lucide-shield',
    label: mockHasApproval.value ? 'Hide approval card' : 'Approval card',
    active: mockHasApproval.value,
    run: toggleApproval
  },
  {
    id: 'clarify',
    icon: 'i-lucide-circle-help',
    label: mockHasQuestion.value ? 'Hide clarify card' : 'Clarify card',
    active: mockHasQuestion.value,
    run: toggleQuestion
  },
  {
    id: 'disconnect',
    icon: 'i-lucide-wifi-off',
    label: mockDisconnected.value ? 'Reconnect' : 'Simulate a dropped connection',
    active: mockDisconnected.value,
    run: () => { mockDisconnected.value = !mockDisconnected.value }
  },
  {
    id: 'long',
    icon: 'i-lucide-rows-3',
    label: 'Long transcript',
    active: false,
    toggle: false,
    run: toggleLongTranscript
  },
  {
    id: 'empty',
    icon: 'i-lucide-square-dashed',
    label: 'Empty conversation',
    active: false,
    toggle: false,
    run: clearMock
  }
])

const mockBusyState = computed(() =>
  mockWorking.value || mockHasApproval.value || mockHasQuestion.value || mockDisconnected.value
)

function toggleLongTranscript() {
  stopMockWorking()
  mockControls.value = []
  mockState.value = transcriptState(mockLongTranscript())
  followBottom.value = true
  void scrollTranscriptToBottom()
}

function clearMock() {
  stopMockWorking()
  mockControls.value = []
  mockState.value = transcriptState()
  followBottom.value = true
}

onBeforeUnmount(() => {
  stopStream()
})
function toggleApproval() {
  mockControls.value = mockControls.value.some(control => control.id === 'mock-approval')
    ? mockControls.value.filter(control => control.id !== 'mock-approval')
    : [...mockControls.value, mockApproval()]
}
function toggleQuestion() {
  mockControls.value = mockControls.value.some(control => control.id === 'mock-question')
    ? mockControls.value.filter(control => control.id !== 'mock-question')
    : [...mockControls.value, mockQuestion()]
}

function onApprove(control: ServerRequest, choice: string) {
  if (mock.value) mockControls.value = mockControls.value.filter(item => item !== control)
  else approve(control, choice)
}
function onAnswer(control: ServerRequest, qid: string, value: string | null) {
  if (!mock.value) {
    void answer(control, qid, value)
    return
  }
  // Mirror the real flow: the card survives until its last question is answered.
  const questions = Array.isArray(control.params.questions)
    ? control.params.questions.filter((question: { qid?: string }) => question.qid !== qid)
    : []
  mockControls.value = questions.length
    ? mockControls.value.map(item => item === control ? { ...control, params: { ...control.params, questions } } : item)
    : mockControls.value.filter(item => item !== control)
}

const hasContent = computed(() =>
  viewMessages.value.some(message => message.parts?.some(part => part.type === 'data-tool' || ((part.type === 'text' || part.type === 'reasoning') && part.text?.trim())))
)

// One loading state on first open: history fetch and gateway attach run together and both
// end in the same spinner, instead of stacking two status lines above the composer.
const initialising = computed(() => !mock.value && !hasContent.value && (historyPending.value || !ready.value || pending.value.id === id))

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
const stale = computed(() => mock.value ? mockDisconnected.value : reconnecting.value)

async function loadOlder() {
  if (mock.value) return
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

function onCaret(text: string, position: number) {
  caret.value = position
  refreshSuggestions(text, position)
}

function applySuggestion(position?: number) {
  const result = acceptSuggestion(input.value, position)
  if (!result) return
  input.value = result.text
  caret.value = result.caret
  void nextTick(() => composer.value?.setCaret(result.caret))
}

async function executeSlash(command: { name: string, arg: string, raw: string }, depth = 0) {
  const { name, arg, raw } = command
  if (['new', 'clear', 'reset'].includes(name)) {
    void navigateTo('/')
    return
  }
  if (name === 'stop') {
    stop()
    return
  }
  if (depth > 4) {
    commandOutput.value = { name: `/${name}`, text: 'Alias loop: the command points back to itself.' }
    return
  }
  const session = runtimeSession.value
  if (!session) {
    commandOutput.value = { name: `/${name}`, text: 'Reconnect to run commands.' }
    return
  }
  commandRunning.value = true
  commandOutput.value = { name: `/${name}`, text: 'Running…' }
  try {
    let result: CommandDispatchResult | SlashExecResult
    try {
      result = await gatewayRequest<CommandDispatchResult>('command.dispatch', {
        name,
        ...(arg ? { arg } : {}),
        session_id: session
      }, 60_000)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : ''
      // Built-ins are not quick/plugin/skill commands: the worker path serves them.
      if (!isBuiltinDispatchRefusal(message)) throw cause
      result = await gatewayRequest<SlashExecResult>('slash.exec', { session_id: session, command: raw }, 90_000)
    }
    await applyCommandResult(name, arg, raw, result, depth)
  } catch (cause) {
    if (!input.value) input.value = raw
    commandOutput.value = {
      name: `/${name}`,
      text: cause instanceof Error ? cause.message : 'The command failed.'
    }
  } finally {
    commandRunning.value = false
  }
}

async function applyCommandResult(
  name: string,
  arg: string,
  raw: string,
  result: CommandDispatchResult | SlashExecResult,
  depth: number
) {
  const warning = 'warning' in result ? result.warning : undefined
  const extra = [warning, result.notice].filter(Boolean).join('\n\n')
  if (result.type === 'alias' && result.target) {
    const target = result.target.trim().replace(/^\/+/, '')
    const [targetName = target, ...rest] = target.split(/\s+/)
    const nextArg = [rest.join(' '), arg].filter(Boolean).join(' ')
    await executeSlash({ name: targetName.toLowerCase(), arg: nextArg, raw: `/${targetName}${nextArg ? ` ${nextArg}` : ''}` }, depth + 1)
    return
  }
  if (result.type === 'prefill') {
    if (input.value.trim()) {
      commandOutput.value = { name: `/${name}`, text: result.message ?? '' }
      return
    }
    commandOutput.value = null
    input.value = result.message ?? ''
    caret.value = input.value.length
    await nextTick()
    composer.value?.setCaret(input.value.length)
    return
  }
  if (result.type === 'send' || result.type === 'skill') {
    if (!result.message) {
      if (!input.value) input.value = raw
      commandOutput.value = { name: `/${name}`, text: 'The command produced no message.' }
      return
    }
    // The transcript shows the invocation (`/skill`), the model receives the expansion.
    commandOutput.value = null
    const sent = await sendMessage({ text: result.message, displayText: result.display ?? raw })
    if (!sent) {
      if (!input.value) input.value = raw
      commandOutput.value = { name: `/${name}`, text: `Could not send ${result.display ?? `/${name}`}.` }
    }
    return
  }
  commandOutput.value = {
    name: `/${name}`,
    text: [extra, (result.output ?? '').trim() || 'Command finished.'].filter(Boolean).join('\n\n')
  }
}

function submit() {
  const text = input.value.trim()
  if (!text && !attachments.value.length) return
  if (readonly.value && !mock.value) return
  if (!mock.value && !ready.value) return
  const command = mock.value ? null : parseSlashCommand(input.value)
  if (command) {
    if (commandRunning.value && !['stop', 'new', 'clear', 'reset'].includes(command.name)) return
    followBottom.value = true
    input.value = ''
    closeSuggestions()
    void executeSlash(command)
    return
  }
  followBottom.value = true
  input.value = ''
  closeSuggestions()
  if (mock.value) {
    mockState.value = {
      ...mockState.value,
      messages: [
        ...mockState.value.messages,
        { id: `mock-user-${Date.now()}`, role: 'user', parts: [{ type: 'text', text: text || attachmentLabel(attachments.value) }] },
        { id: `mock-reply-${Date.now()}`, role: 'assistant', parts: [{ type: 'text', text: 'Mock reply — nothing was sent to the gateway.', state: 'done' }] }
      ]
    }
    clearAttachments()
    return
  }
  void sendMessage({ text, attachments: attachments.value }).then((sent) => {
    // Never lose typed text or the picked files to a refusal.
    if (sent) clearAttachments()
    else input.value = text
  })
}

// The draft typed on the start page goes through the normal submit path (slash commands
// included), but only once the resume snapshot is applied: `attached` alone is too early.
watch(ready, (value) => {
  const draft = pending.value
  if (!value || mock.value || draft.id !== id || !draft.text) return
  pending.value = { id: null, text: '' }
  input.value = draft.text
  submit()
}, { immediate: true })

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
    if (mock.value) setSessionActivity(id, null)
  })
})

watch(() => mock.value, (value) => {
  // The socket itself is suspended by the layout, which outlives this page.
  if (value) mockDisconnected.value = false
  if (value && mockWorking.value) {
    setSessionActivity(id, 'working')
    startStream()
  }
  // The query changes on the same component instance, so the Suspense boundary does not
  // resolve again: re-run the measure-and-scroll step when the real chat comes back.
  if (value) historyReady.value = true
  else {
    void scrollTranscriptToBottom()
  }
  if (!value) setSessionActivity(id, null)
}, { immediate: true })

// The mock transcript paints synchronously; nothing to measure under a spinner.
watch(hasContent, (value) => {
  if (mock.value && value) historyReady.value = true
}, { immediate: true })
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <header class="relative hidden min-h-16 items-center gap-3 px-6 py-3 md:flex">
      <p class="absolute left-1/2 flex max-w-[55%] -translate-x-1/2 items-center gap-2 rounded-full border border-(--ui-border) bg-(--chat-panel) px-3.5 py-1.5 text-[13px] font-medium">
        <UIcon name="i-lucide-message-circle" class="size-3.5 shrink-0 text-(--chat-muted)" />
        <span class="truncate">{{ title }}</span>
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
        <span class="max-w-[11rem] shrink-0 truncate rounded-full bg-white/5 px-2.5 py-1 text-[11px] text-neutral-400">
          {{ mock ? 'mock' : model }}
        </span>
      </div>
    </header>

    <div class="relative flex min-h-0 flex-1 flex-col">
      <div
        ref="viewport"
        class="chat-viewport min-h-0 flex-1 overflow-y-auto overscroll-contain transition-opacity"
        :class="stale ? 'opacity-40' : ''"
        @scroll="onScroll"
      >
        <div ref="transcript" class="chat-lane px-3 pt-5 text-[15px] leading-6 sm:px-6 sm:pt-8">
          <div v-if="mock || (historyStatus === 'success' && nextOffset !== null)" class="flex justify-center pb-4" aria-live="polite">
            <UButton
              color="neutral"
              variant="ghost"
              :loading="loadingOlder"
              :disabled="mock || busy || !historyReady"
              :title="mock ? 'Not available in mock mode' : undefined"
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
                :messages="displayMessages"
                :user="{ variant: 'naked', ui: { container: 'max-w-[88%] sm:max-w-[78%] pb-0', content: 'p-0' } }"
                :assistant="{ ui: { container: 'pb-0', content: 'p-0' } }"
                :ui="{ root: 'gap-5 px-0 pb-6 [&>article]:last-of-type:min-h-0' }"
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

          <div v-else-if="!mock && historyError" class="mb-4 rounded-xl border border-(--ui-error)/30 bg-(--ui-error)/5 px-3 py-2 text-sm text-(--ui-error)">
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

    <div class="chat-lane px-3 sm:px-6">
      <ChatGatewayControls
        :controls="viewControls"
        :disabled="(readonly && !mock) || (mock ? mockDisconnected : !attached) || answering"
        @approve="onApprove"
        @answer="onAnswer"
      />
      <p v-if="!mock && error && !stale && !historyError" class="pb-2 text-sm text-(--ui-error)" role="alert">
        {{ error.message }}
      </p>
      <p v-if="attachmentError" class="pb-2 text-sm text-(--ui-error)" role="alert">
        {{ attachmentError }}
      </p>
      <div
        v-if="commandOutput"
        class="mb-2 rounded-xl border border-(--ui-border) bg-(--ui-bg-elevated) px-3 py-2"
        role="status"
      >
        <div class="flex items-center gap-2">
          <p class="text-[11px] font-semibold tracking-wide text-neutral-400 uppercase">
            {{ commandOutput.name }}
          </p>
          <button
            type="button"
            class="ml-auto text-xs text-neutral-500 hover:text-white"
            aria-label="Dismiss command output"
            @click="commandOutput = null"
          >
            Dismiss
          </button>
        </div>
        <pre class="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-neutral-300">{{ commandOutput.text }}</pre>
      </div>
      <p v-if="!mock && (uncertain || uncertainPrompt)" class="pb-2 text-sm text-amber-400" role="status">
        A previous submission could not be confirmed. Check history before sending it again.
        <button
          v-if="uncertainPrompt"
          type="button"
          class="underline"
          @click="input = uncertainPrompt"
        >
          Copy to draft
        </button>
      </p>
    </div>

    <!-- One compact trigger; the labelled switches live in a popover so nothing is guesswork
         on a phone and the strip cannot squeeze the transcript it is meant to judge. -->
    <div v-if="mock" class="chat-lane flex items-center gap-2 px-3 sm:px-6">
      <UPopover :content="{ align: 'start', side: 'top' }">
        <UButton
          size="sm"
          color="neutral"
          :variant="mockBusyState ? 'soft' : 'ghost'"
          icon="i-lucide-sliders-horizontal"
          label="Mock controls"
          :trailing-icon="mockBusyState ? 'i-lucide-circle' : undefined"
        />
        <template #content>
          <div class="w-64 p-1.5" role="group" aria-label="Mock controls">
            <p class="px-2 pb-1 text-[11px] font-semibold tracking-wider text-neutral-500 uppercase">
              Mock — no prompts, no model turns
            </p>
            <button
              v-for="action in mockActions"
              :key="action.id"
              type="button"
              class="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm text-neutral-300 transition-colors hover:bg-white/5 hover:text-white"
              :aria-pressed="action.toggle === false ? undefined : action.active"
              @click="action.run"
            >
              <UIcon :name="action.icon" class="size-4 shrink-0 text-neutral-400" />
              <span class="min-w-0 flex-1 whitespace-normal break-words">{{ action.label }}</span>
              <UIcon v-if="action.active" name="i-lucide-check" class="size-4 shrink-0 text-(--ui-primary)" />
            </button>
          </div>
        </template>
      </UPopover>
    </div>

    <ChatComposer
      ref="composer"
      v-model="input"
      :placeholder="readonly && !mock ? 'Read-only mode — sending is disabled' : undefined"
      :status="viewStatus"
      :disabled="(readonly && !mock) || (mock ? mockDisconnected : !ready)"
      :sending="!mock && sending"
      :attachments="attachments"
      :can-attach="!readonly || mock"
      :suggestions="suggestions"
      :suggestion-index="suggestionIndex"
      :suggestions-open="suggestionsOpen"
      :suggestions-loading="suggestionsLoading"
      @caret="onCaret"
      @suggest-move="moveSuggestion"
      @suggest-accept="applySuggestion()"
      @suggest-pick="applySuggestion"
      @suggest-close="closeSuggestions"
      @submit="submit"
      @stop="mock ? toggleWorking() : stop()"
      @add-files="addAttachments"
      @remove-attachment="dropAttachment"
    />
  </div>
</template>
