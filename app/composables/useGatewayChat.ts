import type { SessionResumeResult } from '~~/third_party/hermes/gateway-contract.generated'
import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'
import { reconnectBackoffDelayMs } from '~~/third_party/hermes/reconnect-backoff'
import { applyGatewayEvent, transcriptState } from '~~/shared/gateway-transcript'
import type { ChatMessage, HistoryPage } from '~~/shared/chat'
import { randomId } from '~~/shared/ids'
import { JsonRpcGatewayClient, openGateway } from '~/utils/gateway'

export function useGatewayChat(id: string) {
  const state = shallowRef(transcriptState())
  const messages = computed({
    get: () => state.value.messages,
    set: (messages: ChatMessage[]) => {
      state.value = { ...state.value, messages }
    }
  })
  const status = computed(() => state.value.status)
  const error = ref<Error>()
  const historyError = ref<Error>()
  const historyPending = ref(true)
  const connected = ref(false)
  const model = ref('hermes-agent')
  const controls = shallowRef<ServerRequest[]>([])
  const uncertainPrompt = ref('')
  const page = shallowRef<HistoryPage>()
  const client = new JsonRpcGatewayClient()
  let runtimeId: string | undefined
  let disposed = false
  let connecting = false
  let hydrating = true
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let reconnectAttempts = 0
  const pendingKey = `hermes-pending-${id}`

  async function loadHistory() {
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(id)}/messages`, { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`history ${response.status}`)
      const result = await response.json() as HistoryPage
      if (disposed) return
      const boundary = result.messages.length ? Math.min(...result.messages.map(message => Number(message.id))) : Infinity
      const older = messages.value.filter(message => Number.isFinite(Number(message.id)) && Number(message.id) < boundary)
      state.value = transcriptState([...older, ...result.messages])
      page.value = result
      historyError.value = undefined
    } catch {
      historyError.value = new Error('Could not load conversation history')
    } finally { historyPending.value = false }
  }

  function scheduleReconnect() {
    if (disposed || reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      void connect()
    }, reconnectBackoffDelayMs(reconnectAttempts++))
  }

  client.onState((connection) => {
    if (connection !== 'closed' && connection !== 'error') return
    connected.value = false
    controls.value = []
    if (!disposed) {
      error.value = new Error('Gateway disconnected. Reconnecting; accepted work may still be running.')
      scheduleReconnect()
    }
  })
  client.onRequest((request) => {
    if (!['approval', 'clarify'].includes(request.method)) return false
    if (runtimeId && request.params.session_id !== runtimeId && request.params.session_id !== id) return false
    controls.value = [...controls.value.filter(control => control.id !== request.id), request]
    return true
  })
  client.onAny((event) => {
    if (event.session_id !== runtimeId && event.session_id !== id) return
    if (event.type === 'request.cancel') {
      const requestId = (event.payload as { id?: string } | undefined)?.id
      controls.value = controls.value.filter(control => control.id !== requestId)
      return
    }
    if (event.type === 'session.info') {
      const info = event.payload as { model?: string } | undefined
      if (typeof info?.model === 'string') model.value = info.model
      return
    }
    if (event.type === 'session.replay_gap') {
      if (!hydrating) client.invalidate('Conversation snapshot required')
      return
    }
    if (hydrating) return
    state.value = applyGatewayEvent(state.value, event)
    if (event.type === 'error') error.value = new Error(state.value.error)
    if (event.type === 'message.complete') {
      controls.value = []
      sessionStorage.removeItem(pendingKey)
      uncertainPrompt.value = ''
      if (state.value.error) error.value = new Error(state.value.error)
      void refreshNuxtData('sessions')
      // The received turn stays visible until the next attach. No text-based matching
      // or blind merge of live and persisted copies (Desktop's same ownership rule).
    }
    if (event.type === 'session.title') void refreshNuxtData('sessions')
  })

  async function connect() {
    if (disposed || connecting) return
    connecting = true
    connected.value = false
    hydrating = true
    try {
      await openGateway(client)
      if (disposed) return
      if (runtimeId) await client.sessionReplayBarrier(runtimeId)
      // Attach first, then snapshot: the resume answer carries any live turn, and the
      // replay barrier above covers the gap. Fetching history first would drop every
      // event that lands while the (slow) resume builds the agent.
      const snapshot = await client.request<SessionResumeResult>('session.resume', {
        session_id: id, omit_messages: true, close_on_disconnect: false
      })
      if (disposed) return
      runtimeId = snapshot.session_id
      if (!runtimeId) throw new Error('Gateway returned no runtime session id')
      controls.value = controls.value.filter(control => control.params.session_id === runtimeId || control.params.session_id === id)
      model.value = String(snapshot.info?.model ?? 'hermes-agent')
      // Stored history is the transcript of record; the snapshot only restores a live tail.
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
      hydrating = false
      reconnectAttempts = 0
      error.value = undefined
      // A turn that is not running cannot have an unconfirmed outcome left over.
      uncertainPrompt.value = snapshot.running ? (sessionStorage.getItem(pendingKey) ?? '') : ''
      if (!snapshot.running) sessionStorage.removeItem(pendingKey)
    } catch (cause) {
      if (!disposed) {
        error.value = new Error(cause instanceof Error ? cause.message : 'Gateway connection failed')
        if (!page.value) {
          historyPending.value = false
          historyError.value = error.value
        }
        client.close()
        scheduleReconnect()
      }
    } finally { connecting = false }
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
      await client.request('prompt.submit', { session_id: runtimeId, text }, 0)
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
      const result = await client.request<{ status?: string }>('session.interrupt', { session_id: runtimeId })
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
      const result = await client.request<{ remaining?: string[], status?: string }>('clarify.lock', { request_id: control.id, question_id: qid, answer })
      const questions = control.params.questions
      if (result.status === 'expired' || !result.remaining?.length) controls.value = controls.value.filter(request => request !== control)
      else if (Array.isArray(questions)) controls.value = controls.value.map(request => request === control
        ? { ...request, params: { ...request.params, questions: questions.filter(question => result.remaining?.includes(question.qid)) } }
        : request)
    } catch { error.value = new Error('Question could not be answered. It may have expired; reconnect to refresh.') }
  }

  function retry() {
    clearTimeout(reconnectTimer)
    reconnectTimer = undefined
    client.close()
    return connect()
  }

  onMounted(() => {
    uncertainPrompt.value = sessionStorage.getItem(pendingKey) ?? ''
    void connect()
  })
  onBeforeUnmount(() => {
    disposed = true
    clearTimeout(reconnectTimer)
    client.close()
  })

  return { messages, status, error, historyError, historyPending, page, connected, model, controls, uncertainPrompt, sendMessage, stop, approve, answer, retry }
}
