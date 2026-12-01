import type { SessionResumeResult, AttachedImageResult, FileAttachResult, ImageDetachResult } from '~~/third_party/hermes/gateway-contract.generated'
import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'
import type { ComposerAttachment } from './useChatAttachments'
import { attachmentLabel, attachmentRequest, MAX_ATTACHMENT_DATA_URL, promptWithAttachments } from '~~/shared/attachments'
import { afterAnswer } from '~~/shared/clarify'
import { applyGatewayEvent, closeOpenParts, reopenRunningCalls, transcriptState } from '~~/shared/gateway-transcript'
import type { ChatMessage, HistoryPage } from '~~/shared/chat'
import { randomId } from '~~/shared/ids'
import { ensureGateway, gatewayCloseReason, gatewayRequest, invalidateGateway, subscribeGateway } from './useGatewayConnection'
import { cachedHistory, fetchHistory } from './useHistoryCache'
import { setSessionActivity } from './useActiveSessions'

const FRESH_MS = 10_000

/** The gateway answered "not attached" rather than staying silent; the staged copy is dead. */
class AttachmentRefusedError extends Error {}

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
  /** Attached to *this* session: the socket being up is not enough to send. */
  const attached = ref(false)
  // The bar is for a socket that dropped, not for a normal chat switch while the next
  // session resumes and its history loads.
  const reconnecting = ref(false)
  const model = ref('hermes-agent')
  const controls = shallowRef<ServerRequest[]>([])
  const uncertainPrompt = ref('')
  // Runtime id for RPCs that need the live session (commands, completions).
  const runtimeSession = ref<string>()
  // One lock at a time: a double tap must not race two answers for the same card.
  const answering = ref(false)
  // An attachment-only turn has no text to show, but its outcome still matters.
  const uncertain = ref(false)
  // Staging attachments happens before `prompt.submit`; this keeps the composer honest and
  // prevents a second send while a large file is still crossing the socket.
  const sending = ref(false)
  const page = shallowRef<HistoryPage | undefined>(seed)
  // Attached and the resume snapshot applied: the first moment `sendMessage` accepts a turn.
  const ready = computed(() => attached.value && !hydrating.value)
  let runtimeId: string | undefined
  // Survives a disconnect: the reconnect replay is keyed by the runtime id it was observed on,
  // and attaching must wait for it even though `runtimeId` is cleared meanwhile.
  let replayId: string | undefined
  let interruptTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let attaching = false
  const hydrating = ref(true)
  let started = false
  let attachGeneration = 0
  let pendingAttach = false
  let buffered: Parameters<typeof applyGatewayEvent>[1][] = []
  let unsubscribe = () => {}
  const pendingKey = `hermes-pending-${id}`

  /** The unconfirmed-turn record: text for the banner, plus whether files were staged. */
  function pendingRecord(raw: string | null): { text: string, attached: boolean } {
    if (!raw) return { text: '', attached: false }
    try {
      const value = JSON.parse(raw) as { text?: unknown, attached?: unknown }
      if (value && typeof value === 'object' && typeof value.text === 'string') {
        return { text: value.text, attached: value.attached === true }
      }
    } catch {
      // Older records were the plain prompt text.
    }
    return { text: raw, attached: false }
  }

  let firstLoad = true
  async function loadHistory() {
    try {
      // A page prefetched on hover a moment ago is current; a reattach always refetches.
      const result = await fetchHistory(id, firstLoad ? FRESH_MS : 0)
      firstLoad = false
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
    for (const event of pending) apply(event)
  }

  /** The one place a transcript event lands, live or buffered, with its side effects. */
  function apply(event: Parameters<typeof applyGatewayEvent>[1]) {
    state.value = applyGatewayEvent(state.value, event)
    if (state.value.error) error.value = new Error(state.value.error)
    if (event.type === 'message.complete') {
      clearTimeout(interruptTimer)
      uncertain.value = false
      controls.value = []
      sessionStorage.removeItem(pendingKey)
      uncertainPrompt.value = ''
      setSessionActivity(id, null)
      void refreshNuxtData('sessions')
    }
    if (event.type === 'session.title') void refreshNuxtData('sessions')
  }

  async function attach() {
    if (disposed || attaching) return
    attaching = true
    hydrating.value = true
    const generation = ++attachGeneration
    const stale = () => disposed || !started || generation !== attachGeneration
    try {
      const client = await ensureGateway()
      if (disposed) return
      if (replayId) await client.sessionReplayBarrier(replayId)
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
      replayId = runtimeId
      runtimeSession.value = runtimeId
      if (!runtimeId) throw new Error('Gateway returned no runtime session id')
      // Requests replayed before the resume answer are already in `controls`; anything from
      // the previous chat this socket stayed attached to does not belong on this one.
      controls.value = controls.value.filter(control => [id, runtimeId].includes(String(control.params.session_id ?? '')))
      model.value = String(snapshot.info?.model ?? 'hermes-agent')
      // Enable the composer from the cached transcript now; the REST refresh below only
      // keeps it fresh and must not make every chat switch look like a reconnect.
      attached.value = true
      reconnecting.value = false
      error.value = undefined
      const history = loadHistory()
      if (stale()) return
      await history
      if (stale()) return
      const inflight = snapshot.inflight
      if (snapshot.running || inflight?.streaming) {
        // History already holds this turn's calls; a call without a result is still running.
        messages.value = reopenRunningCalls(messages.value)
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
      hydrating.value = false
      flushBuffer()
      const recovery = pendingRecord(sessionStorage.getItem(pendingKey))
      // A turn that is not running is settled only if history shows it; a prompt that never
      // reached the gateway must stay offered for copying, not vanish.
      const stored = !recovery.text || messages.value.some(message => message.role === 'user'
        && message.parts.some(part => part.type === 'text' && part.text.trim() === recovery.text))
      uncertainPrompt.value = snapshot.running || !stored ? recovery.text : ''
      // A file-only turn has no text to show, but it still may be running.
      uncertain.value = Boolean(snapshot.running) && !recovery.text && recovery.attached
      if (!snapshot.running) sessionStorage.removeItem(pendingKey)
    } catch (cause) {
      if (stale()) return
      hydrating.value = false
      attached.value = false
      flushBuffer()
      error.value = new Error(cause instanceof Error ? cause.message : 'Gateway connection failed')
      // Never leave the "Loading conversation…" overlay up when the attach failed. An empty
      // page has nothing to protect, so the history panel can carry the error there too.
      historyPending.value = false
      if (!page.value || !page.value.messages.length) historyError.value = error.value
    } finally {
      // `attach` is serialised by `attaching`, so there is never a second run to protect:
      // a generation bump must release the latch or the chat can never attach again.
      attaching = false
      if (generation !== attachGeneration) {
        hydrating.value = false
        buffered = []
      }
      const queued = pendingAttach
      pendingAttach = false
      if (queued && !disposed && started && toValue(enabled)) void attach()
    }
  }

  function onState(connection: 'connected' | 'disconnected') {
    // (attach-generation bumps happen in the disconnected branch below)
    if (connection === 'disconnected') {
      // Bump first: an attach that was mid-flight must not come back and claim a dead socket.
      attachGeneration++
      attached.value = false
      reconnecting.value = true
      runtimeId = undefined
      runtimeSession.value = undefined
      // Keep the cards mounted so half-typed clarify answers survive the reconnect.
      setSessionActivity(id, null)
      if (!disposed) {
        error.value = new Error(gatewayCloseReason() || 'Gateway disconnected. Reconnecting; accepted work may still be running.')
      }
      return
    }
    if (attaching) {
      pendingAttach = true
      return
    }
    void attach()
  }

  function onRequest(request: ServerRequest) {
    if (!['approval', 'clarify'].includes(request.method)) return false
    const sessionId = String(request.params.session_id ?? '')
    if (runtimeId && sessionId !== id && sessionId !== runtimeId) {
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
    if (event.type === 'session.reclaimed') {
      // A broadcast naming its session in the payload. The backend took the runtime away, so
      // every later send would fail against it: resume a fresh one.
      const payload = event.payload as { session_id?: string, stored_session_id?: string } | undefined
      if (!runtimeId || (payload?.session_id !== runtimeId && payload?.stored_session_id !== id)) return
      attachGeneration++
      attached.value = false
      runtimeId = undefined
      runtimeSession.value = undefined
      if (attaching) pendingAttach = true
      else void attach()
      return
    }
    // Only a session-less error is a broadcast; another chat's error is not this chat's.
    if (event.session_id ? event.session_id !== runtimeId && event.session_id !== id : event.type !== 'error') return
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
      if (!hydrating.value) invalidateGateway('Conversation snapshot required')
      return
    }

    if (hydrating.value) {
      // The snapshot below is older than these frames, and the replay ring has already
      // advanced past them; replay them once the rebuild is done instead of dropping them.
      buffered.push(event)
      return
    }
    apply(event)
  }

  function start() {
    if (started) return
    started = true
    const recovery = pendingRecord(sessionStorage.getItem(pendingKey))
    uncertainPrompt.value = recovery.text
    uncertain.value = !recovery.text && recovery.attached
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
    runtimeSession.value = undefined
    controls.value = []
    setSessionActivity(id, null)
  }

  function readDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(new Error(`Could not read ${file.name}`))
      reader.readAsDataURL(file)
    })
  }

  /**
   * Stage one file into the live session: Nitro uploads the bytes, then `file.attach` /
   * `image.attach` bind the staged path to the runtime session. The returned reference goes
   * into the prompt text.
   */
  async function attachFile(item: ComposerAttachment, sessionId: string): Promise<{ ref: string, path?: string }> {
    if (item.refText && item.stagedFor === sessionId) return { ref: item.refText, path: item.gatewayPath }
    const dataUrl = await readDataUrl(item.file)
    if (dataUrl.length > MAX_ATTACHMENT_DATA_URL) throw new Error(`${item.name} is too large to attach.`)
    // Bytes reach the box through Nitro (the dashboard's browser-upload surface may be
    // disabled); only the resulting path rides the socket.
    const staged = await $fetch<{ path: string }>('/api/upload', {
      method: 'POST',
      body: { name: item.name, data_url: dataUrl }
    })
    try {
      const request = attachmentRequest(item.kind, sessionId, item.name, staged.path)
      if (request.method === 'image.attach') {
        const result = await gatewayRequest<AttachedImageResult>(request.method, request.params, 120_000)
        if (!result.attached) throw new AttachmentRefusedError(result.message || `Could not attach ${item.name}`)
        return { ref: [result.text, result.remainder].filter(Boolean).join('\n'), path: result.path ?? undefined }
      }
      const result = await gatewayRequest<FileAttachResult>(request.method, request.params, 120_000)
      if (!result.attached) throw new AttachmentRefusedError(`Could not attach ${item.name}`)
      // Attached but without a reference is malformed, not refused: keep the copy.
      if (!result.ref_text) throw new Error(`${item.name} attached without a reference`)
      // A path attach references the staged file in place (the gateway only copies bytes
      // sent inline), so it must stay until the turn has read it.
      return { ref: result.ref_text }
    } catch (cause) {
      // Only a definite refusal is safe to delete: a timeout may still be queued upstream.
      if (cause instanceof AttachmentRefusedError) {
        void $fetch('/api/upload', { method: 'DELETE', body: { path: staged.path } }).catch(() => undefined)
      }
      throw cause
    }
  }

  /** Undo a staged image when its chip is removed; false means the chip must stay. */
  async function detachAttachment(item: ComposerAttachment): Promise<boolean> {
    const session = item.stagedFor
    if (!item.gatewayPath || !session) return true
    if (!attached.value) {
      error.value = new Error('Reconnect before removing an image that was already attached.')
      return false
    }
    // Staged into a runtime that is gone: nothing can carry it any more, and the staging
    // sweep removes the copy.
    if (runtimeId !== session) {
      item.refText = undefined
      item.stagedFor = undefined
      item.gatewayPath = undefined
      return true
    }
    try {
      const result = await gatewayRequest<ImageDetachResult>('image.detach', { session_id: session, path: item.gatewayPath }, 20_000)
      if (!result.detached) {
        error.value = new Error(`Could not detach ${item.name}; it may already have been sent.`)
        return false
      }
    } catch (cause) {
      error.value = new Error(cause instanceof Error ? cause.message : 'Could not detach the image')
      return false
    }
    item.refText = undefined
    item.stagedFor = undefined
    item.gatewayPath = undefined
    return true
  }

  async function sendMessage({ text, displayText, attachments = [] }: { text: string, displayText?: string, attachments?: ComposerAttachment[] }) {
    if (!attached.value || !runtimeId || hydrating.value || sending.value || ['submitted', 'streaming'].includes(status.value)) return false
    const transport = text.trim()
    // Expansions (skills) go to the model; the transcript shows the invocation.
    const visible = (displayText ?? text).trim()
    if (!transport && !attachments.length) return false
    // Pin the send to the runtime it started on: a drop mid-staging must not stage into one
    // session and submit into another.
    const targetSession = runtimeId
    const generation = attachGeneration
    const ensureLive = () => {
      if (disposed || !started || attachGeneration !== generation
        || !attached.value || runtimeId !== targetSession) {
        throw new Error('Connection dropped while attaching. Check the transcript before retrying.')
      }
    }
    sending.value = true
    let localId = ''
    try {
      const refs: string[] = []
      for (const item of attachments) {
        const staged = await attachFile(item, targetSession)
        item.refText = staged.ref
        item.stagedFor = targetSession
        item.gatewayPath = staged.path
        refs.push(staged.ref)
        ensureLive()
      }
      const prompt = promptWithAttachments(transport, refs)
      if (!prompt) throw new Error(`${attachments[0]?.name ?? 'That file'} produced no reference to send.`)
      ensureLive()
      localId = randomId()
      sessionStorage.setItem(pendingKey, JSON.stringify({ text: visible, attached: attachments.length > 0 }))
      uncertainPrompt.value = ''
      error.value = undefined
      state.value = { ...state.value, status: 'submitted', error: '', activeId: null }
      uncertain.value = false
      messages.value = [...messages.value, {
        id: `local-${localId}`,
        role: 'user',
        parts: [{ type: 'text', text: visible || attachmentLabel(attachments) }]
      }]
      // A live-but-silent socket must surface as "unconfirmed", not wedge the composer, so
      // this waits for the ACK with a bound. It is never retried automatically.
      await gatewayRequest('prompt.submit', { session_id: runtimeId, text: prompt }, 20_000)
      return true
    } catch (cause) {
      error.value = new Error(cause instanceof Error ? cause.message : 'The message could not be sent')
      // A JSON-RPC error answer is definitive: the gateway rejected the turn, so there is no
      // "unconfirmed" outcome to warn about.
      const definitive = typeof (cause as { code?: unknown }).code === 'number'
      if (definitive) {
        sessionStorage.removeItem(pendingKey)
        if (localId) messages.value = messages.value.filter(message => message.id !== `local-${localId}`)
        // Another client may be streaming this session; only clear our own submitted state.
        if (status.value === 'submitted') state.value = { ...state.value, status: 'ready', activeId: null }
      } else if (status.value === 'submitted') {
        uncertain.value = true
        uncertainPrompt.value = visible
        state.value = { ...state.value, status: 'ready', activeId: null }
      }
      return false
    } finally {
      sending.value = false
    }
  }

  async function interrupt() {
    if (!attached.value || !runtimeId) return
    try {
      const result = await gatewayRequest<{ status?: string }>('session.interrupt', { session_id: runtimeId })
      // An ACK alone does not prove the turn stopped; the terminal event does. But a
      // `not_interrupted` answer means nothing was running, so drop the busy state.
      if (result.status === 'not_interrupted') settleTurn()
      else {
        // An accepted interrupt ends in `message.complete`; if that never arrives the turn
        // must not stay busy (Stop shown, sends blocked) forever.
        clearTimeout(interruptTimer)
        interruptTimer = setTimeout(settleTurn, 10_000)
      }
    } catch { error.value = new Error('Could not confirm Stop. Reconnect and check the session.') }
  }

  /** End a turn locally: nothing it started may keep spinning. */
  function settleTurn() {
    if (!['submitted', 'streaming'].includes(status.value)) return
    const next = { ...state.value, status: 'ready' as const, activeId: null }
    closeOpenParts(next, 'interrupted')
    state.value = next
    setSessionActivity(id, null)
  }

  function approve(control: ServerRequest, choice: string) {
    if (!controls.value.includes(control)) return
    control.respond({ choice })
    controls.value = controls.value.filter(request => request !== control)
  }

  async function answer(control: ServerRequest, qid: string, value: string | null) {
    if (!controls.value.includes(control) || answering.value) return
    answering.value = true
    try {
      const result = await gatewayRequest<{ remaining?: string[], status?: string }>('clarify.lock', { request_id: control.id, question_id: qid, answer: value })
      const remaining = Array.isArray(result.remaining) ? result.remaining : null
      const { questions: keep, done } = afterAnswer(
        control.params.questions,
        qid,
        remaining,
        result.status === 'expired'
      )
      controls.value = done
        ? controls.value.filter(request => request.id !== control.id)
        : controls.value.map(request => request.id === control.id
            ? {
                ...request,
                params: {
                  ...request.params,
                  questions: keep,
                  // Locked answers survive a replay, so the card cannot ask again.
                  answers: { ...(request.params.answers as object ?? {}), [qid]: value }
                }
              }
            : request)
    } catch {
      error.value = new Error('Question could not be answered. It may have expired; reconnect to refresh.')
    }
    answering.value = false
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
    clearTimeout(interruptTimer)
    stop()
    setSessionActivity(id, null)
  })

  return { messages, status, error, historyError, historyPending, page, attached, ready, model, controls, uncertainPrompt, uncertain, answering, reconnecting, sending, sendMessage, detachAttachment, runtimeSession, stop: interrupt, approve, answer, retry }
}
