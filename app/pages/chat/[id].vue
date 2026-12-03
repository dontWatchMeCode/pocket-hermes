<script setup lang="ts">
import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'
import type { CommandDispatchResult, SlashExecResult } from '~~/third_party/hermes/gateway-contract.generated'
import { isBuiltinDispatchRefusal, isLocalChatCommand, parseSlashCommand } from '~~/shared/composer-triggers'
import { delegateRunningLabel } from '~~/shared/session-badges'
import { attachmentLabel } from '~~/shared/attachments'
import { transcriptState } from '~~/shared/gateway-transcript'
import { conversationMessages } from '~~/shared/chat-presentation'
import { randomId } from '~~/shared/ids'
import { mockApproval, mockLongTranscript, mockMessages, mockQuestion, mockRunningTurn, mockTurnSegment } from '~/utils/mock-chat'
import { setSessionActivity } from '~/composables/useActiveSessions'
import { useComposerCommands } from '~/composables/useComposerCommands'
import { gatewayRequest } from '~/composables/useGatewayConnection'
import { useReadOnly } from '~/composables/useReadOnly'

definePageMeta({
  key: route => `${route.params.id}${route.query.mock === '1' ? '-mock' : ''}`
})

const route = useRoute()
const id = route.params.id as string
const delegates = useSessionDelegates()
const mock = computed(() => route.query.mock === '1')
const readonly = useReadOnly()
const pending = useStartDraft()
const input = ref('')
const composer = ref<{ setCaret: (position: number) => void, focus: () => void } | null>(null)
const caret = ref(0)
const commandOutput = ref<{ name: string, text: string } | null>(null)
const { items: attachments, error: attachmentError, add: addAttachments, remove: removeAttachment, clear: clearAttachments, adopt: adoptAttachments } = useChatAttachments()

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
const transcript = useTemplateRef<{ toBottom: () => Promise<void> }>('transcript')
const { messages, status, error, historyPending, historyError, nextOffset, loadingOlder, olderError, loadOlder, recovering, recoveryActivity, queued, unsavedReplies, dismissReply, checkRecovery, attached, ready, model, controls, uncertainPrompt, uncertain, dismissPending, answering, reconnecting, sending, sendMessage, steering, steerNotices, addSteerNotice, dismissSteerNotice, steer, detachAttachment, runtimeSession, stop, approve, answer, retry } = useGatewayChat(id, computed(() => !mock.value))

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

// Toggling mock remounts this page: the new one gives the keyboard back to the info button.
// Cleared when the navigation fails, so it never fires on an unrelated mount.
const refocusInfo = useState('chat-info-refocus', () => false)
const info = useTemplateRef<HTMLElement>('info')

async function toggleMock() {
  refocusInfo.value = true
  // `router.push` resolves `undefined` once it navigated, a failure object when it did not.
  const result = await Promise.resolve(navigateTo(mock.value ? `/chat/${id}` : `/chat/${id}?mock=1`))
    .catch(() => false)
  if (result !== undefined) refocusInfo.value = false
}

onMounted(() => {
  if (!refocusInfo.value) return
  refocusInfo.value = false
  info.value?.querySelector('button')?.focus()
})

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
  toBottom()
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
    id: 'older',
    icon: 'i-lucide-rows-3',
    label: 'Prepend older history',
    active: false,
    toggle: false,
    run: () => {
      mockState.value = {
        ...mockState.value,
        messages: [...mockTurnSegment(`mock-older-${randomId()}`), ...mockState.value.messages]
      }
    }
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
  toBottom()
}

function clearMock() {
  stopMockWorking()
  mockControls.value = []
  mockState.value = transcriptState()
  toBottom()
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
const initialising = computed(() => !mock.value && !hasContent.value && (historyPending.value || (!ready.value && !recovering.value) || pending.value?.id === id))

const showTranscript = computed(() => hasContent.value || (!mock.value && nextOffset.value !== null))
// The transcript paints invisibly until its Markdown settles; keep the loading state over it
// until then, so opening reads loading → content with no blank beat in between.
const transcriptRevealed = ref(false)
watch(showTranscript, (shown) => {
  if (!shown) transcriptRevealed.value = false
})
const loadingShown = computed(() => (initialising.value || (showTranscript.value && !transcriptRevealed.value)) && !historyError.value)

const busy = computed(() => viewStatus.value === 'submitted' || viewStatus.value === 'streaming')
const canLoadOlder = computed(() => !mock.value && nextOffset.value !== null
  && !loadingOlder.value && !olderError.value && !initialising.value)
function toBottom() {
  return transcript.value?.toBottom()
}
/** The text is in the draft now, so the record has nothing left to protect. */
function copyPending() {
  input.value = uncertainPrompt.value
  dismissPending()
}
// The turn is running but nothing on screen is visibly live (sent, between tools…).
const thinking = computed(() => {
  if (!busy.value) return false
  const last = displayMessages.value.at(-1)
  return last?.role !== 'assistant' || !last.parts.some(part => part.type === 'data-tool'
    ? part.data.state === 'running'
    : (part.type === 'text' || part.type === 'reasoning') && part.state === 'streaming')
})
// The transcript is on screen but the socket is not attached: fade it, float the bar.
// In mock mode a toggle drives the same state so it can be checked without killing anything.
const stale = computed(() => mock.value ? mockDisconnected.value : reconnecting.value)
const staleMessage = computed(() => mock.value
  ? 'Simulated disconnect — nothing was contacted.'
  : (error.value?.message ?? 'Reconnecting to the gateway…'))

function retryOlder() {
  olderError.value = false
  void loadOlder()
}

const { sessions } = useSessions()
const title = computed(() => sessions.value?.find(session => session.id === id)?.title ?? NEW_CHAT_TITLE)
useHead({ title: () => `${title.value} · Hermes` })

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
  if (steering.value && !isLocalChatCommand(command?.name)) return
  if (command) {
    if (commandRunning.value && !isLocalChatCommand(command.name)) return
    toBottom()
    input.value = ''
    closeSuggestions()
    void executeSlash(command)
    return
  }
  toBottom()
  input.value = ''
  closeSuggestions()
  // Mid-turn, words steer the reply instead of waiting for it (files wait: a steer is text only).
  if (!mock.value && busy.value && !attachments.value.length) {
    void steer(text).then((steered) => {
      if (steered) return
      if (!input.value) input.value = text
      else addSteerNotice('Steer not sent. Your current draft was kept.', text)
    })
    return
  }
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
  if (!value || mock.value || draft?.id !== id) return
  pending.value = null
  input.value = draft.text
  adoptAttachments(draft.attachments)
  submit()
}, { immediate: true })

watch(() => mock.value, (value) => {
  // The socket itself is suspended by the layout, which outlives this page.
  if (value) mockDisconnected.value = false
  if (value && mockWorking.value) {
    setSessionActivity(id, 'working')
    startStream()
  }
  if (!value) setSessionActivity(id, null)
}, { immediate: true })

onBeforeUnmount(() => {
  if (mock.value) setSessionActivity(id, null)
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <h1 class="sr-only">
      {{ title }}
    </h1>

    <div class="relative flex min-h-[calc(var(--app-height)*0.25)] flex-1 flex-col">
      <ChatTranscript
        v-if="showTranscript"
        ref="transcript"
        :messages="displayMessages"
        :has-older="!mock && nextOffset !== null"
        :can-load-older="canLoadOlder"
        :loading-older="loadingOlder"
        :older-error="olderError"
        :thinking="thinking"
        class="transition-opacity"
        :class="stale ? 'pb-24 opacity-40' : ''"
        @revealed="transcriptRevealed = true"
        @load-older="loadOlder"
        @retry-older="retryOlder"
      />
      <div
        v-else
        class="chat-viewport min-h-0 flex-1 overflow-y-auto"
      >
        <!-- Desktop has no header: clear the floating info button, as the transcript does. -->
        <div class="chat-lane px-3 pt-5 text-[15px] leading-6 sm:px-6 sm:pt-8 md:pt-(--chat-info-clear)">
          <div v-if="!mock && historyError" class="mb-4 rounded-xl border border-(--ui-error)/30 bg-(--ui-error)/5 px-3 py-2 text-sm text-(--ui-error)">
            {{ historyError.message }}
            <button type="button" class="relative underline tap-target" @click="checkRecovery()">
              Retry
            </button>
          </div>

          <div v-else-if="!initialising" class="flex flex-col items-center gap-2 py-16 text-center">
            <p class="text-base font-medium text-neutral-300">
              New conversation
            </p>
            <p class="max-w-sm text-sm text-(--chat-muted)">
              It runs on your own gateway — tools, files and history stay on the box.
            </p>
          </div>
        </div>
      </div>

      <!-- The transcript is stale while the socket is down: fade it and float the status
           bar over its lower edge, just above the composer. -->
      <!-- Live regions must exist before their text changes, or nothing is announced. -->
      <p class="sr-only" role="status">
        {{ loadingShown ? 'Loading conversation…' : stale ? staleMessage : '' }}
      </p>

      <div
        v-if="stale && !loadingShown"
        class="absolute inset-x-0 bottom-0 z-20 px-3 pb-2"
      >
        <!-- Shrinks to the message, so a short one stays a one-line pill; a long error wraps
             up to the cap with the dot and button centred against it. -->
        <div class="mx-auto flex w-fit max-w-[min(100%,28rem)] items-center gap-2.5 rounded-2xl border border-(--ui-border) bg-(--ui-bg-elevated) py-1.5 pr-1.5 pl-3.5 text-[13px] leading-5 shadow-lg">
          <LoadingIndicator class="size-3.5 text-(--chat-muted)" />
          <p class="min-w-0 whitespace-pre-wrap break-words text-neutral-300">
            {{ staleMessage }}
          </p>
          <UButton
            color="neutral"
            variant="soft"
            size="sm"
            class="relative shrink-0 rounded-xl tap-target"
            @click="reconnect"
          >
            Reconnect
          </UButton>
        </div>
      </div>

      <div
        v-if="loadingShown"
        class="absolute inset-0 flex items-center justify-center gap-2 bg-(--ui-bg) text-sm text-neutral-400"
        aria-hidden="true"
      >
        <LoadingIndicator class="size-4" />
        Loading conversation…
      </div>
    </div>

    <!-- One height budget below the transcript, which keeps at least a quarter of the screen:
         this band and the composer's lists shrink and scroll; the input row never does. -->
    <div class="chat-lane max-h-[calc(var(--app-height)*0.4)] overflow-y-auto overscroll-contain px-3 sm:px-6">
      <p v-if="!mock && delegates[id]" class="flex items-center gap-2 pb-2 text-sm text-(--chat-muted)" role="status">
        <UIcon name="i-lucide-users" class="size-4 shrink-0" />
        {{ delegateRunningLabel(delegates[id]!) }}
      </p>
      <div
        v-if="!mock && recovering && !reconnecting"
        class="pb-2 text-sm text-neutral-400"
        role="status"
        aria-live="polite"
      >
        <p>Reply in progress. This chat will show the full reply when it’s saved.</p>
        <p v-if="recoveryActivity">
          {{ recoveryActivity }}
        </p>
        <p v-if="queued">
          A message is queued.
        </p>
        <button type="button" class="min-h-10 underline" @click="checkRecovery()">
          Check again
        </button>
      </div>
      <ChatGatewayControls
        :controls="viewControls"
        :disabled="(readonly && !mock) || (mock ? mockDisconnected : !attached) || answering"
        @approve="onApprove"
        @answer="onAnswer"
        @vacated="composer?.focus()"
      />
      <details
        v-for="reply in mock ? [] : unsavedReplies"
        :key="reply.id"
        class="mb-2 rounded-xl border border-amber-500/30 p-3 text-sm"
      >
        <summary class="cursor-pointer text-amber-400">
          Received reply not confirmed in saved history
        </summary>
        <pre class="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words">{{ reply.text }}</pre>
        <button type="button" class="mt-1 min-h-10 underline" @click="dismissReply(reply.id)">
          Dismiss received reply
        </button>
      </details>
      <div v-for="notice in mock ? [] : steerNotices" :key="notice.id" class="mb-2 rounded-xl border border-amber-500/30 p-3 text-sm">
        <p class="text-amber-400" role="status">
          {{ notice.message }}
        </p>
        <p class="mt-1 whitespace-pre-wrap break-words">
          {{ notice.text }}
        </p>
        <button type="button" class="mt-1 min-h-10 underline" @click="dismissSteerNotice(notice.id)">
          Dismiss steer notice
        </button>
      </div>
      <p v-if="!mock && error && !stale && !historyError" class="pb-2 text-sm text-(--ui-error)" role="alert">
        {{ error.message }}
      </p>
      <p v-if="!mock && historyError && hasContent" class="pb-2 text-sm text-(--ui-error)" role="alert">
        {{ historyError.message }}
        <button type="button" class="relative underline tap-target" @click="checkRecovery()">
          Retry saved history
        </button>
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
            class="-mr-2 ml-auto min-h-10 px-2 text-xs text-(--chat-muted) hover:text-white"
            aria-label="Dismiss command output"
            @click="commandOutput = null"
          >
            Dismiss
          </button>
        </div>
        <pre class="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-neutral-300">{{ commandOutput.text }}</pre>
      </div>
      <p v-if="!mock && (uncertain || uncertainPrompt)" class="pb-2 text-sm text-amber-400" role="status">
        A previous submission could not be confirmed. Check history, then copy it to the draft or dismiss this notice to send again.
        <button
          v-if="uncertainPrompt"
          type="button"
          class="relative underline tap-target"
          @click="copyPending"
        >
          Copy to draft
        </button>
        <button
          type="button"
          class="relative ml-2 underline tap-target"
          aria-label="Dismiss the unconfirmed submission notice"
          @click="dismissPending"
        >
          Dismiss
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
            <p class="px-2 pb-1 text-[11px] font-semibold tracking-wider text-(--chat-muted) uppercase">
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
      :disabled="(readonly && !mock) || (mock ? mockDisconnected : (!attached || (!ready && !recovering)))"
      :sending="!mock && sending"
      :steering-pending="!mock && steering"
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

    <!-- Fixed to the viewport's top right: in the phone header's empty right side, over the
         transcript's top corner on desktop. Rows scroll under it like under any floating button. -->
    <div ref="info" class="fixed top-[max(0.5rem,env(safe-area-inset-top))] right-[calc(0.75rem+env(safe-area-inset-right))] z-20 md:top-3 md:right-[calc(1.5rem+env(safe-area-inset-right))]">
      <ChatInfoButton
        :title="title"
        :model="model"
        :mock="mock"
        @toggle-mock="toggleMock"
      />
    </div>
  </div>
</template>
