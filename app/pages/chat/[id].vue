<script setup lang="ts">
import type { HistoryPage } from '~~/shared/chat'

const route = useRoute()
const id = route.params.id as string
const pending = useState<string>('pendingPrompt', () => '')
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
const { messages, status, error, historyPending, historyError, page: data, connected, model, controls, activity, uncertainPrompt, sendMessage, stop, approve, answer, retry } = useGatewayChat(id)
const historyStatus = computed(() => historyPending.value ? 'pending' : historyError.value ? 'error' : 'success')

const hasContent = computed(() =>
  messages.value.some(message => message.parts?.some(part => part.type === 'data-tool' || ((part.type === 'text' || part.type === 'reasoning') && part.text?.trim())))
)

// One loading state on first open: history fetch and gateway attach run together and both
// end in the same spinner, instead of stacking two status lines above the composer.
const initialising = computed(() => !hasContent.value && (historyPending.value || !connected.value))

// useLazyFetch resolves after first paint; adopt the transcript once it lands.
watch([historyStatus, data, mounted, initialising], () => {
  if (historyStatus.value !== 'success' || !mounted.value) return
  nextOffset.value = data.value?.nextOffset ?? null
  historyBoundary = data.value?.latestId ?? null
  // Nothing to position: reveal the empty state once the gateway is attached.
  if (!hasContent.value && !initialising.value) historyReady.value = true
}, { immediate: true })

async function revealHistory() {
  if (historyReady.value) return
  await nextTick()
  if (viewport.value) viewport.value.scrollTop = viewport.value.scrollHeight
  historyReady.value = true
}

const busy = computed(() => status.value === 'submitted' || status.value === 'streaming')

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
  if (!text || !connected.value) return
  followBottom.value = true
  input.value = ''
  void sendMessage({ text })
}

watch(connected, (ready) => {
  if (!ready || !pending.value) return
  const text = pending.value
  pending.value = ''
  void sendMessage({ text })
})

onMounted(() => {
  mounted.value = true
  // Markdown/highlighting can finish after Vue's first DOM update.
  const observer = new ResizeObserver(() => {
    if (followBottom.value && historyReady.value && viewport.value) {
      viewport.value.scrollTop = viewport.value.scrollHeight
    }
  })
  if (transcript.value) observer.observe(transcript.value)
  onBeforeUnmount(() => observer.disconnect())
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <header class="hidden items-center gap-3 border-b border-(--ui-border) px-4 py-2.5 md:flex">
      <p class="truncate text-[13px] font-medium text-neutral-300">
        {{ title }}
      </p>
      <span class="ml-auto shrink-0 rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-neutral-400">
        {{ model }}
      </span>
    </header>

    <div class="relative flex min-h-0 flex-1 flex-col">
      <div ref="viewport" class="min-h-0 flex-1 overflow-y-auto overscroll-contain" @scroll="onScroll">
        <div ref="transcript" class="mx-auto w-full max-w-3xl px-4 pt-6 text-[15px] leading-7">
          <div v-if="historyStatus === 'success' && nextOffset !== null" class="flex justify-center pb-4" aria-live="polite">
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
                :messages="messages"
                :status="status"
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

      <!-- Covers the transcript while it is measured and scrolled, so the first paint is
           already at the bottom and nothing jumps when it is revealed. Outside the scroll
           container so it can never scroll away. -->
      <div
        v-if="!historyReady && !historyError"
        class="absolute inset-0 flex items-center justify-center gap-2 bg-(--ui-bg) text-sm text-neutral-400"
        aria-live="polite"
      >
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
        Loading conversation…
      </div>
    </div>

    <div class="mx-auto w-full max-w-3xl px-4">
      <ChatGatewayControls
        :controls="controls"
        :disabled="!connected"
        @approve="approve"
        @answer="answer"
      />
      <p v-if="!connected && hasContent" class="pb-2 text-sm text-neutral-400" role="status">
        Reconnecting to the gateway…
      </p>
      <div v-if="activity" class="flex items-center gap-2 pb-2 text-xs text-neutral-400" role="status">
        <UIcon name="i-lucide-loader-circle" class="size-3.5 animate-spin" />
        <span>{{ activity.label }}</span>
        <span v-if="activity.subagents > 0" class="text-neutral-500">
          · {{ activity.subagents }} subagent{{ activity.subagents === 1 ? '' : 's' }}
        </span>
      </div>
      <p v-if="error && !historyError" class="pb-2 text-sm text-(--ui-error)" role="alert">
        {{ error.message }} <button type="button" class="underline" @click="retry">
          Reconnect
        </button>
      </p>
      <p v-if="uncertainPrompt" class="pb-2 text-sm text-amber-400" role="status">
        A previous submission could not be confirmed. Check history before sending it again.
        <button type="button" class="underline" @click="input = uncertainPrompt">
          Copy to draft
        </button>
      </p>
    </div>

    <ChatComposer
      v-model="input"
      :status="status"
      :disabled="!connected || historyPending"
      @submit="submit"
      @stop="stop()"
    />
  </div>
</template>
