import type { SessionResumeResult } from '~~/third_party/hermes/gateway-contract.generated'
import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'
import { applyGatewayEvent, transcriptState } from '~~/shared/gateway-transcript'
import type { ChatMessage, HistoryPage } from '~~/shared/chat'
import { randomId } from '~~/shared/ids'
import { ensureGateway, gatewayConnected, gatewayRequest, invalidateGateway, subscribeGateway } from './useGatewayConnection'
import { cachedHistory, fetchHistory } from './useHistoryCache'

export function useGatewayChat(id: string) {
  const seed = cachedHistory(id)
  const state = shallowRef(transcriptState(seed?.messages ?? []))
  const messages = computed({
    get: () => state.value.messages,
    set: (messages: ChatMessage[]) => {
      state.value = { ...state.value, messages }
    }
  })
  const status = computed(() => state.value.status)
  // One line that says what the turn is doing right now: the tool it is running, or the
  // phase, plus how many delegated workers are alive.
  const activity = computed(() => {
    const working = status.value === 'submitted' || status.value === 'streaming'
    if (!working && !subagents.value) return null
    const running = messages.value
      .flatMap(message => message.parts)
      .filter(part => part.type === 'data-tool' && part.data.state === 'running')
      .at(-1)
    const last = messages.value.at(-1)?.parts.at(-1)
    const label = running?.type === 'data-tool'
      ? (running.data.label || running.data.name)
      : last?.type === 'reasoning'
        ? 'Thinking'
        : status.value === 'submitted' ? 'Sending' : 'Working'
    return { label, subagents: subagents.value }
  })
  const error = ref<Error>()
  const historyError = ref<Error>()
  const historyPending = ref(!seed)
  const connected = ref(false)
  const model = ref('hermes-agent')
  const controls = shallowRef<ServerRequest[]>([])
  const uncertainPrompt = ref('')
  const subagents = ref(0)
  const page = shallowRef<HistoryPage | undefined>(seed)
  let runtimeId: string | undefined
  let disposed = false
  let attaching = false
  let hydrating = true
  const pendingKey = `hermes-pending-${id}`
  let unsubscribe = () => {}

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

  async function attach() {
    if (disposed || attaching) return
    attaching = true
    hydrating = true
    try {
      await ensureGateway()
      if (disposed) return
      const client = await ensureGateway()
      if (runtimeId) await client.sessionReplayBarrier(runtimeId)
      // Attach before snapshotting history: the resume answer carries any live turn, and
      // the replay barrier covers the gap.
      const snapshot = await gatewayRequest<SessionResumeResult>('session.resume', {
        session_id: id, omit_messages: true, close_on_disconnect: false
      })
      if (disposed) return
      runtimeId = snapshot.session_id
      if (!runtimeId) throw new Error('Gateway returned no runtime session id')
      controls.value = controls.value.filter(control => control.params.session_id === runtimeId || control.params.session_id === id)
      model.value = String(snapshot.info?.model ?? 'hermes-agent')
      await loadHistory()
      if (disposed) return
      const inflight = snapshot.inflight
      if (snapshot.running || inflight?.streaming) {
        const last = messages.value.at(-1)
        const lastText = last?.parts.find(part => part.type === 'text')
        const alreadyStored = last?.role === 'user' && lastText?.type === 'text' && lastText.text === inflight?.user
        if (inflight?.user && !alreadyStored) {
          messages.value = [...messages.value, { id: `live-${randomId()}`, role: 'user', parts: [{ type: 'text', text: inflight.user }] }]
        }
        state.value = applyGatewayEvent(state.value, { type: 'message.start', session_id: runtimeId })
        if (inflight?.assistant) state.value = applyGatewayEvent(state.value, { type: 'message.delta', session_id: runtimeId, payload: { text: inflight.assistant } })
      }
      connected.value = true
      error.value = undefined
      // A turn that is not running cannot have an unconfirmed outcome left over.
      uncertainPrompt.value = snapshot.running ? (sessionStorage.getItem(pendingKey) ?? '') : ''
      if (!snapshot.running) {
        sessionStorage.removeItem(pendingKey)
        subagents.value = 0
      }
    } catch (cause) {
      if (disposed) return
      error.value = new Error(cause instanceof Error ? cause.message : 'Gateway connection failed')
      if (!page.value) {
        historyPending.value = false
        historyError.value = error.value
      }
    } finally {
      attaching = false
      hydrating = false
    }
  }

  async function sendMessage({ text }: { text: string }) {
    if (!connected.value || !runtimeId || ['submitted', 'streaming'].includes(status.value)) return false
    const localId = randomId()
    sessionStorage.setItem(pendingKey, text)
    uncertainPrompt.value = ''
    error.value = undefined
    state.value = { ...state.value, status: 'submitted', error: '', activeId: null }
    messages.value = [...messages.value, { id: `local-${localId}`, role: 'user', parts: [{ type: 'text', text }] }]
    try {
      // Never retry a submission automatically: after a lost ACK its outcome is unknown.
      await gatewayRequest('prompt.submit', { session_id: runtimeId, text }, 0)
      return true
    } catch (cause) {
      uncertainPrompt.value = text
      error.value = new Error(cause instanceof Error ? cause.message : 'Submission could not be confirmed')
      state.value = { ...state.value, status: 'error' }
      return false
    }
  }

  async function stop() {
    if (!connected.value || !runtimeId) return
    try {
      const result = await gatewayRequest<{ status?: string }>('session.interrupt', { session_id: runtimeId })
      // An ACK alone does not prove the turn stopped; the terminal event does. But a
      // `not_interrupted` answer means nothing was running, so drop the busy state.
      if (result.status === 'not_interrupted' && ['submitted', 'streaming'].includes(status.value)) {
        state.value = { ...state.value, status: 'ready', activeId: null }
      }
    } catch { error.value = new Error('Could not confirm Stop. Reconnect and check the session.') }
  }

  function approve(control: ServerRequest, choice: string) {
    if (!connected.value || !controls.value.includes(control)) return
    control.respond({ choice })
    controls.value = controls.value.filter(request => request !== control)
  }

  async function answer(control: ServerRequest, qid: string, answer: string) {
    if (!connected.value || !controls.value.includes(control)) return
    try {
      const result = await gatewayRequest<{ remaining?: string[], status?: string }>('clarify.lock', { request_id: control.id, question_id: qid, answer })
      const questions = control.params.questions
      if (result.status === 'expired' || !result.remaining?.length) controls.value = controls.value.filter(request => request !== control)
      else if (Array.isArray(questions)) controls.value = controls.value.map(request => request === control
        ? { ...request, params: { ...request.params, questions: questions.filter(question => result.remaining?.includes(question.qid)) } }
        : request)
    } catch { error.value = new Error('Question could not be answered. It may have expired; reconnect to refresh.') }
  }

  function retry() {
    invalidateGateway('Reconnect requested from the chat')
    return attach()
  }

  onMounted(() => {
    uncertainPrompt.value = sessionStorage.getItem(pendingKey) ?? ''
    unsubscribe = subscribeGateway({
      onState(connection) {
        if (connection === 'connected') {
          connected.value = gatewayConnected()
          void attach()
          return
        }
        connected.value = false
        controls.value = []
        if (!disposed) error.value = new Error('Gateway disconnected. Reconnecting; accepted work may still be running.')
      },
      onRequest(request) {
        if (!['approval', 'clarify'].includes(request.method)) return false
        if (runtimeId && request.params.session_id !== runtimeId && request.params.session_id !== id) return false
        controls.value = [...controls.value.filter(control => control.id !== request.id), request]
        return true
      },
      onEvent(event) {
        if (event.session_id !== runtimeId && event.session_id !== id) return
        if (event.type === 'request.cancel') {
          const requestId = (event.payload as { id?: string } | undefined)?.id
          controls.value = controls.value.filter(control => control.id !== requestId)
          return
        }
        if (event.type === 'session.info' || event.type === 'session.usage') {
          const payload = event.payload as { model?: unknown, active_subagents?: unknown, usage?: { active_subagents?: unknown } } | undefined
          if (typeof payload?.model === 'string') model.value = payload.model
          const workers = payload?.active_subagents ?? payload?.usage?.active_subagents
          if (typeof workers === 'number') subagents.value = workers
          return
        }
        if (event.type === 'session.replay_gap') {
          if (!hydrating) invalidateGateway('Conversation snapshot required')
          return
        }
        if (hydrating) return
        state.value = applyGatewayEvent(state.value, event)
        if (event.type === 'error') error.value = new Error(state.value.error)
        if (event.type === 'message.complete') {
          controls.value = []
          subagents.value = 0
          sessionStorage.removeItem(pendingKey)
          uncertainPrompt.value = ''
          if (state.value.error) error.value = new Error(state.value.error)
          void refreshNuxtData('sessions')
        }
        if (event.type === 'session.title') void refreshNuxtData('sessions')
      }
    })
    // A cached transcript paints before the socket is ready; attach follows immediately.
    void attach()
  })

  onBeforeUnmount(() => {
    disposed = true
    unsubscribe()
  })

  return { messages, status, activity, error, historyError, historyPending, page, connected, model, controls, uncertainPrompt, sendMessage, stop, approve, answer, retry }
}
