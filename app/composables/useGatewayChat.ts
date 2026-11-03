import type { SessionResumeResult } from '~~/third_party/hermes/gateway-contract.generated'
import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'
import { applyGatewayEvent, transcriptState, type TranscriptState } from '~~/shared/gateway-transcript'
import type { ChatMessage, HistoryPage } from '~~/shared/chat'
import { randomId } from '~~/shared/ids'
import { ensureGateway, gatewayConnected, gatewayRequest, invalidateGateway, subscribeGateway } from './useGatewayConnection'
import { cachedHistory, fetchHistory } from './useHistoryCache'
import { setSessionActivity } from './useActiveSessions'

export function useGatewayChat(id: string, enabled: MaybeRefOrGetter<boolean> = true) {
  const seed = cachedHistory(id)
  const state = shallowRef(transcriptState(seed?.messages ?? []))
  const messages = computed({
    get: () => state.value.messages,
    set: (messages: ChatMessage[]) => {
      state.value = { ...state.value, messages }
    }
  })
  const status = computed(() => state.value.status)
  const error = ref<Error>()
  const historyError = ref<Error>()
  const historyPending = ref(!seed)
  const connected = ref(false)
  /** Attached to *this* session: the socket being up is not enough to send. */
  const attached = ref(false)
  const model = ref('hermes-agent')
  const controls = shallowRef<ServerRequest[]>([])
  const uncertainPrompt = ref('')
  const page = shallowRef<HistoryPage | undefined>(seed)
  let runtimeId: string | undefined
  let disposed = false
  let attaching = false
  let hydrating = true
  let started = false
  let attachGeneration = 0
  let buffered: Parameters<typeof applyGatewayEvent>[1][] = []
  let unsubscribe = () => {}
  const pendingKey = `hermes-pending-${id}`

  async function loadHistory() {
    try {
      const result = await fetchHistory(id)
      if (disposed) return
      const boundary = result.messages.length ? Math.min(...result.messages.map(message => Number(message.id))) : Infinity
      const older = messages.value.filter(message => Number.isFinite(Number(message.id)) && Number(message.id) < boundary)
      state.value = transcriptState([...older, ...result.messages])
      page.value = result
      historyError.value = undefined
    } catch {
      if (disposed) return
      historyError.value = new Error('Could not load conversation history')
    } finally { historyPending.value = false }
  }

  /** Events that arrived while the snapshot was being rebuilt, applied in order afterwards. */
  function flushBuffer() {
    const pending = buffered
    buffered = []
    for (const event of pending) state.value = applyGatewayEvent(state.value, event)
    if (state.value.error) error.value = new Error(state.value.error)
  }

  async function attach() {
    if (disposed || attaching) return
    attaching = true
    hydrating = true
    const generation = ++attachGeneration
    const stale = () => disposed || !started || generation !== attachGeneration
    try {
      const client = await ensureGateway()
      if (disposed) return
      if (runtimeId) await client.sessionReplayBarrier(runtimeId)
      // Frames before this point are covered by the resume snapshot's inflight turn; keeping
      // them would apply the same text twice.
      buffered = []
      // Attach before snapshotting history: the resume answer carries any live turn, and
      // the replay barrier covers the gap.
      const snapshot = await gatewayRequest<SessionResumeResult>('session.resume', {
        session_id: id, omit_messages: true, close_on_disconnect: false
      })
      if (stale()) return
      runtimeId = snapshot.session_id
      if (!runtimeId) throw new Error('Gateway returned no runtime session id')
      model.value = String(snapshot.info?.model ?? 'hermes-agent')
      await loadHistory()
      if (stale()) return
      const inflight = snapshot.inflight
      if (snapshot.running || inflight?.streaming) {
        const last = messages.value.at(-1)
        const lastText = last?.parts.find(part => part.type === 'text')
        const alreadyStored = last?.role === 'user' && lastText?.type === 'text' && lastText.text === inflight?.user
        if (inflight?.user && !alreadyStored) {
          messages.value = [...messages.value, { id: `live-${randomId()}`, role: 'user', parts: [{ type: 'text', text: inflight.user }] }]
        }
        state.value = applyGatewayEvent(state.value, { type: 'message.start', session_id: runtimeId })
        if (inflight?.assistant) {
          state.value = applyGatewayEvent(state.value, { type: 'message.delta', session_id: runtimeId, payload: { text: inflight.assistant } })
          // The snapshot is a whole segment; seal it so the next delta starts its own part
          // instead of being measured against text it never carried.
          state.value = { ...state.value, sealed: true }
        }
      }
      attached.value = true
      connected.value = true
      hydrating = false
      flushBuffer()
      error.value = undefined
      // A turn that is not running cannot have an unconfirmed outcome left over.
      uncertainPrompt.value = snapshot.running ? (sessionStorage.getItem(pendingKey) ?? '') : ''
      if (!snapshot.running) sessionStorage.removeItem(pendingKey)
    } catch (cause) {
      if (stale()) return
      hydrating = false
      attached.value = false
      flushBuffer()
      error.value = new Error(cause instanceof Error ? cause.message : 'Gateway connection failed')
      if (!page.value) {
        historyPending.value = false
        historyError.value = error.value
      }
    } finally {
      attaching = false
    }
  }

  function onState(connection: 'connected' | 'disconnected') {
    if (connection === 'disconnected') {
      connected.value = false
      attached.value = false
      runtimeId = undefined
      controls.value = []
      setSessionActivity(id, null)
      if (!disposed) error.value = new Error('Gateway disconnected. Reconnecting; accepted work may still be running.')
      return
    }
    connected.value = gatewayConnected()
    void attach()
  }

  function onRequest(request: ServerRequest) {
    if (!['approval', 'clarify'].includes(request.method)) return false
    const sessionId = String(request.params.session_id ?? '')
    if (sessionId !== id && sessionId !== runtimeId) {
      // Another chat's prompt: abstain without answering it for the agent. `decline` is a
      // distinct code the backend counts as "no window here shows this", not as an answer;
      // before `client.capabilities` lands it sends nothing, so fall through to the channel's
      // own refusal instead of leaving the asker waiting out its deadline.
      request.decline?.('This app is showing another conversation')
      return false
    }
    controls.value = [...controls.value.filter(control => control.id !== request.id), request]
    return true
  }

  function onEvent(event: Parameters<typeof applyGatewayEvent>[1]) {
    if (event.session_id !== runtimeId && event.session_id !== id) return
    if (event.type === 'request.cancel') {
      const requestId = (event.payload as { id?: string } | undefined)?.id
      controls.value = controls.value.filter(control => control.id !== requestId)
      return
    }
    if (event.type === 'session.info' || event.type === 'session.usage') {
      const payload = event.payload as { model?: unknown } | undefined
      if (typeof payload?.model === 'string') model.value = payload.model
      return
    }
    if (event.type === 'session.replay_gap') {
      if (!hydrating) invalidateGateway('Conversation snapshot required')
      return
    }
    if (hydrating) {
      // The snapshot below is older than these frames, and the replay ring has already
      // advanced past them; replay them once the rebuild is done instead of dropping them.
      buffered.push(event)
      return
    }
    state.value = applyGatewayEvent(state.value, event)
    if (state.value.error) error.value = new Error(state.value.error)
    if (event.type === 'message.complete') {
      controls.value = []
      sessionStorage.removeItem(pendingKey)
      uncertainPrompt.value = ''
      setSessionActivity(id, 'idle')
      void refreshNuxtData('sessions')
    }
    if (event.type === 'session.title') void refreshNuxtData('sessions')
  }

  function start() {
    if (started) return
    started = true
    uncertainPrompt.value = sessionStorage.getItem(pendingKey) ?? ''
    unsubscribe = subscribeGateway({ onState, onRequest, onEvent })
    // A cached transcript paints before the socket is ready; attach follows immediately.
    void attach()
  }

  function stop() {
    if (!started) return
    attachGeneration++
    started = false
    unsubscribe()
    attached.value = false
    runtimeId = undefined
    controls.value = []
    setSessionActivity(id, null)
  }

  async function sendMessage({ text }: { text: string }) {
    if (!attached.value || !runtimeId || ['submitted', 'streaming'].includes(status.value)) return false
    const localId = randomId()
    sessionStorage.setItem(pendingKey, text)
    uncertainPrompt.value = ''
    error.value = undefined
    state.value = { ...state.value, status: 'submitted', error: '', activeId: null }
    messages.value = [...messages.value, { id: `local-${localId}`, role: 'user', parts: [{ type: 'text', text }] }]
    try {
      // A live-but-silent socket must surface as "unconfirmed", not wedge the composer, so
      // this waits for the ACK with a bound. It is never retried automatically.
      await gatewayRequest('prompt.submit', { session_id: runtimeId, text }, 20_000)
      return true
    } catch (cause) {
      uncertainPrompt.value = text
      error.value = new Error(cause instanceof Error ? cause.message : 'Submission could not be confirmed')
      state.value = { ...state.value, status: 'error' }
      return false
    }
  }

  async function interrupt() {
    if (!attached.value || !runtimeId) return
    try {
      const result = await gatewayRequest<{ status?: string }>('session.interrupt', { session_id: runtimeId })
      // An ACK alone does not prove the turn stopped; the terminal event does. But a
      // `not_interrupted` answer means nothing was running, so drop the busy state.
      if (result.status === 'not_interrupted' && ['submitted', 'streaming'].includes(status.value)) {
        state.value = { ...state.value, status: 'ready', activeId: null }
        setSessionActivity(id, null)
      }
    } catch { error.value = new Error('Could not confirm Stop. Reconnect and check the session.') }
  }

  function approve(control: ServerRequest, choice: string) {
    if (!controls.value.includes(control)) return
    control.respond({ choice })
    controls.value = controls.value.filter(request => request !== control)
  }

  async function answer(control: ServerRequest, qid: string, value: string | null) {
    if (!controls.value.includes(control)) return
    try {
      const result = await gatewayRequest<{ remaining?: string[], status?: string }>('clarify.lock', { request_id: control.id, question_id: qid, answer: value })
      const questions = control.params.questions
      // Only an expired lock or an explicitly empty `remaining` means the batch is done; a
      // missing field keeps the card so the remaining questions can still be answered.
      const done = result.status === 'expired' || (Array.isArray(result.remaining) && result.remaining.length === 0)
      if (done) controls.value = controls.value.filter(request => request !== control)
      else if (Array.isArray(result.remaining) && Array.isArray(questions)) {
        controls.value = controls.value.map(request => request === control
          ? { ...request, params: { ...request.params, questions: questions.filter(question => result.remaining?.includes(question.qid)) } }
          : request)
      }
    } catch { error.value = new Error('Question could not be answered. It may have expired; reconnect to refresh.') }
  }

  function retry() {
    invalidateGateway('Reconnect requested from the chat')
    return attach()
  }

  // The sidebar reads this straight away, so a short thinking phase still shows up.
  watch(status, (value) => {
    if (!started) return
    if (value === 'ready' || value === 'error') setSessionActivity(id, null)
    else setSessionActivity(id, 'working')
  }, { immediate: true })

  onMounted(() => {
    if (toValue(enabled)) start()
  })
  // `?mock=1` toggles on the same route, so the page is not remounted: stop touching the
  // gateway while the mock is open, and re-arm when it closes.
  watch(() => toValue(enabled), (on) => {
    if (on) start()
    else stop()
  })

  onBeforeUnmount(() => {
    disposed = true
    stop()
    setSessionActivity(id, null)
  })

  return { state: state as unknown as { value: TranscriptState }, messages, status, error, historyError, historyPending, page, connected, attached, model, controls, uncertainPrompt, sendMessage, stop: interrupt, approve, answer, retry }
}
