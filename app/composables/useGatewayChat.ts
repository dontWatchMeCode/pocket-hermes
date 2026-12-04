import type { SessionActiveListResult, SessionResumeResult, AttachedImageResult, FileAttachResult, ImageDetachResult } from '~~/third_party/hermes/gateway-contract.generated'
import { isUndeliveredCorrectionRefusal, JsonRpcGatewayError, type ServerRequest } from '~~/third_party/hermes/json-rpc-channel'
import type { ComposerAttachment } from './useChatAttachments'
import { attachmentRequest, IMAGE_ONLY_PROMPT, MAX_ATTACHMENT_DATA_URL, promptWithAttachments, userRowText } from '~~/shared/attachments'
import { afterAnswer } from '~~/shared/clarify'
import { applyGatewayEvent, closeOpenParts, isTurnActivity, steerTurn, transcriptState } from '~~/shared/gateway-transcript'
import { isStoredId, mergeNewestPage, prependPage, type ChatMessage, type HistoryPage } from '~~/shared/chat'
import { randomId } from '~~/shared/ids'
import { isSessionWorking } from '~~/shared/session-badges'
import { latestStoredId, messageText, parsePendingPrompt, pendingConfirmed, type PendingPrompt } from '~~/shared/pending-prompt'
import { cancelledAllPrompts, cancelledRequests, claimRequests, requestOwner, withRequests } from '~~/shared/server-requests'
import { ensureGateway, gatewayCloseReason, gatewayConnected, gatewayRequest, invalidateGateway, registerGatewayBusy, subscribeGateway } from './useGatewayConnection'
import { cachedHistory, fetchHistory, fetchHistoryPage } from './useHistoryCache'
import { setSessionActivity, trackSessionRuntime } from './useActiveSessions'

/** The gateway answered "not attached" rather than staying silent; the staged copy is dead. */
class AttachmentRefusedError extends Error {}

/**
 * A submit arms a turn before the backend reports it live, so a `running: false` heartbeat that
 * lands in that gap says nothing about the turn. Past this window an armed turn that never went
 * live still settles, or a lost submit latches the composer busy for good.
 */
const PRE_START_GRACE_MS = 15_000
// The idle report often lands a moment before the turn's own terminal event; give that a chance.
const LOST_TURN_DELAY_MS = 2_000
/** The submit ack is bounded by the backend's own turn ceiling (official parity): a slow ack
 * on a busy control lane is a slow turn, not an unconfirmed send. */
const SUBMIT_ACK_TIMEOUT_MS = 1_800_000
/** A failed resume retries by itself while the socket stays up; after this ladder the reader decides. */
const ATTACH_RETRY_DELAYS = [1_000, 2_000, 4_000, 8_000]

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
  // The wake probe asks this chat whether dropping the socket would interrupt a live turn.
  const releaseBusyProbe = registerGatewayBusy(() => !disposed && ['submitted', 'streaming'].includes(status.value))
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
  const steering = ref(false)
  const steerNotices = ref<Array<{ id: string, message: string, text: string }>>([])
  function addSteerNotice(message: string, text: string) {
    steerNotices.value.push({ id: randomId(), message, text })
  }
  function dismissSteerNotice(id: string) {
    steerNotices.value = steerNotices.value.filter(notice => notice.id !== id)
  }
  const page = shallowRef<HistoryPage | undefined>(seed)
  // Where the next older history page starts; reattaching keeps the pages already loaded.
  const nextOffset = ref<number | null>(seed?.nextOffset ?? null)
  const loadingOlder = ref(false)
  const olderError = ref(false)
  const recovering = ref(false)
  const recoveryActivity = ref('')
  const queued = ref(false)
  const receivedReplies = ref<Array<{ id: string, text: string, rowId: number | null, after: number, liveId: string | null }>>([])
  const unsavedReplies = computed(() => receivedReplies.value.filter(reply => !reply.liveId || !messages.value.some(message => message.id === reply.liveId)))
  const confirmedReplyRows = new Set<string>()
  const seenReplies = new Set<string>()
  // Attached and the resume snapshot applied: the first moment `sendMessage` accepts a turn.
  const ready = computed(() => attached.value && !hydrating.value)
  let runtimeId: string | undefined
  // Survives a disconnect: the reconnect replay is keyed by the runtime id it was observed on,
  // and attaching must wait for it even though `runtimeId` is cleared meanwhile.
  let replayId: string | undefined
  let interruptTimer: ReturnType<typeof setTimeout> | undefined
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined
  let runtimeGeneration = 0
  let recoveryError: Error | undefined
  let turnGeneration = 0
  // Sends serialize through `sending`, but one whose ACK frame was lost outlives its turn:
  // only the newest attempt may touch composer state when its long bound finally rejects.
  let submitAttempt = 0
  let disposed = false
  let attaching = false
  let repairingHistory = false
  let resuming = false
  const hydrating = ref(true)
  let started = false
  let attachGeneration = 0
  let pendingAttach = false
  // The turn is live only once the backend proved it (a start, a delta or a running heartbeat).
  // Until then a `running: false` heartbeat is a pre-start report, not a turn end.
  let turnLive = false
  let turnArmedAt: number | undefined
  let attachRetryTimer: ReturnType<typeof setTimeout> | undefined
  let lostTurnTimer: ReturnType<typeof setTimeout> | undefined
  let attachRetries = 0
  // A replay gap that landed while this chat was hydrating: resume again once that attach ends.
  let replayGap = false
  let buffered: Parameters<typeof applyGatewayEvent>[1][] = []
  // Requests that arrived before the resume named this chat's runtime (the resume answer
  // re-delivers its open requests before it resolves): kept or declined once it does.
  let held: ServerRequest[] = []
  let unsubscribe = () => {}
  const pendingKey = `hermes-pending-${id}`

  /** Raise the banner for a turn nothing has confirmed; `confirmed` clears it. */
  function showPending(record: PendingPrompt | null, confirmed = false) {
    uncertainPrompt.value = record && !confirmed ? record.text : ''
    // A file-only turn has no text to copy, but its outcome still matters.
    uncertain.value = Boolean(record && !confirmed && !record.text)
  }

  /** The turn was acknowledged, or the reader took the text: nothing is left to offer. */
  function dismissPending() {
    sessionStorage.removeItem(pendingKey)
    showPending(null)
  }

  function confirmPending(live: (string | null | undefined)[] = []) {
    // A submission still waiting for its ACK settles itself.
    if (sending.value) return
    const record = parsePendingPrompt(sessionStorage.getItem(pendingKey))
    const confirmed = !record || pendingConfirmed(record, messages.value, live)
    showPending(record, confirmed)
    if (confirmed) sessionStorage.removeItem(pendingKey)
  }

  function rememberReply(event: Parameters<typeof applyGatewayEvent>[1]) {
    const payload = event.payload as { text?: unknown, persisted_turn?: { final_assistant_row_id?: number } } | undefined
    if (event.type !== 'message.complete' || typeof payload?.text !== 'string' || !payload.text.trim()) return
    const row = payload.persisted_turn?.final_assistant_row_id
    const rowId = typeof row === 'number' && Number.isSafeInteger(row) && row > 0 ? row : null
    const key = rowId !== null
      ? `row:${id}:${rowId}`
      : event.seq !== undefined ? `event:${event.session_id}:${event.replay_epoch ?? event.replayEpoch ?? runtimeGeneration}:${event.seq}` : randomId()
    if (seenReplies.has(key)) return
    seenReplies.add(key)
    receivedReplies.value.push({ id: key, text: payload.text, rowId, after: latestStoredId(messages.value), liveId: null })
    return key
  }

  function dismissReply(id: string) {
    receivedReplies.value = receivedReplies.value.filter(reply => reply.id !== id)
  }

  function confirmReplies(saved: ChatMessage[]) {
    const confirmed = new Set<string>()
    // Explicit row identity wins over legacy body matching. Every saved row can confirm
    // only one received reply, even across subsequent history reads.
    const pending = [...receivedReplies.value].sort((a, b) => Number(a.rowId === null) - Number(b.rowId === null))
    for (const reply of pending) {
      const stored = saved.find(message => message.role === 'assistant' && isStoredId(message.id)
        && !confirmedReplyRows.has(message.id)
        && (reply.rowId === null ? Number(message.id) > reply.after : message.id === String(reply.rowId))
        && message.parts.some(part => part.type === 'text' && part.text.trim() === reply.text.trim()))
      if (!stored) continue
      confirmedReplyRows.add(stored.id)
      confirmed.add(reply.id)
    }
    receivedReplies.value = receivedReplies.value.filter(reply => !confirmed.has(reply.id))
  }

  /** A turn-end drops every card it parked; folder and site approvals outlive the turn. */
  function releaseTurnControls() {
    controls.value = controls.value.filter((control) => {
      const kind = control.params.kind
      return kind === 'access' || kind === 'network'
    })
  }

  function clearAttachRetry() {
    clearTimeout(attachRetryTimer)
    attachRetryTimer = undefined
  }

  /** A resume that failed on a live socket is retried on a short ladder, not left to the reader. */
  function scheduleAttachRetry() {
    if (disposed || !started || attached.value || attaching || attachRetryTimer) return
    if (attachRetries >= ATTACH_RETRY_DELAYS.length) return
    const delay = ATTACH_RETRY_DELAYS[attachRetries++]
    attachRetryTimer = setTimeout(() => {
      attachRetryTimer = undefined
      // A socket that went away re-attaches through the connection layer's own flow.
      if (disposed || !started || attached.value || attaching || !gatewayConnected()) return
      void attach()
    }, delay)
  }

  /** The turn ended without its terminal event: settle it, then repair saved history. */
  function settleLostTurn() {
    if (!['submitted', 'streaming'].includes(status.value)) return
    // Its first event has not arrived: the agent has not started, so this is not a turn end.
    if (!turnLive && turnArmedAt !== undefined) {
      const left = PRE_START_GRACE_MS - (Date.now() - turnArmedAt)
      if (left > 0) {
        // The idle report may have been the only one this turn ever sends: keep the deadline
        // alive for the rest of the grace instead of latching the composer busy for good.
        lostTurnTimer = setTimeout(() => {
          lostTurnTimer = undefined
          if (!disposed) settleLostTurn()
        }, left)
        return
      }
    }
    settleTurn()
    releaseTurnControls()
    void checkRecovery()
  }

  function scheduleRecovery() {
    if (!started || disposed || !attached.value || (!recovering.value && !historyError.value) || recoveryTimer) return
    // Completion can be lost without a socket close. Recheck status, never assume idle.
    recoveryTimer = setTimeout(() => {
      recoveryTimer = undefined
      void checkRecovery(true)
    }, 5_000)
  }

  async function checkRecovery(probe = false) {
    if (!started || disposed) return
    if (!attached.value) return attach()
    if (recovering.value) {
      // Probing, not reattaching: a reply still running needs no resume, and its saved
      // rows stay apart from the live turn either way.
      if (probe && runtimeId) {
        const generation = attachGeneration
        let working = false
        try {
          const result = await gatewayRequest<SessionActiveListResult>('session.active_list', {}, 4_000)
          working = isSessionWorking(result.sessions?.find(session => session.id === runtimeId && session.session_key === id)?.status)
        } catch {
          // A failed probe cannot establish whether a reply is still active.
        }
        if (generation !== attachGeneration || !started || disposed || !recovering.value) return
        // Still running: only a broken history read needs attention, and that is repaired
        // here without another resume.
        if (working) return historyError.value ? repairHistory() : scheduleRecovery()
      }
      return attach()
    }
    // History repair must not retire an optimistic prompt, attachment staging or live
    // local stream. The next check can run after that work settles.
    if (sending.value || loadingOlder.value || ['submitted', 'streaming'].includes(status.value)) {
      scheduleRecovery()
      return
    }
    return repairHistory()
  }

  async function repairHistory() {
    if (attaching || hydrating.value || repairingHistory) return
    const generation = attachGeneration
    const turn = turnGeneration
    const runtime = runtimeId
    const base = page.value
    // A recovering chat is "streaming" by definition; its saved rows may still be repaired.
    const current = () => started && !disposed && attached.value && runtime === runtimeId
      && generation === attachGeneration && turn === turnGeneration && base === page.value
      && !attaching && !hydrating.value && !sending.value && !loadingOlder.value
      && (recovering.value || !['submitted', 'streaming'].includes(status.value))
    repairingHistory = true
    try {
      // Speculative reads must not update the shared cache before the validity guard.
      const result = await fetchHistoryPage(id)
      if (!current()) return
      const merged = mergeNewestPage(messages.value, result, page.value ? nextOffset.value : undefined)
      // While a reply runs its live rows stay, below the saved ones. Only the page's last turn
      // can be this turn, since earlier replies often share a prefix with the live one: the
      // optimistic prompt (and a steer) goes once the page's last user row says the same, and a
      // live bubble goes once the page's last reply holds all of its text (the finished reply).
      // A page whose last user row is not the live prompt describes an earlier turn: nothing
      // in it can stand for the live rows.
      const lastUser = merged.messages.findLastIndex(row => row.role === 'user')
      const prompt = merged.messages[lastUser]
      const livePrompt = state.value.messages.find(message => !isStoredId(message.id) && message.role === 'user')
      const sameTurn = !!livePrompt && !!prompt && messageText(prompt) === messageText(livePrompt)
      const turnReply = sameTurn ? merged.messages.slice(lastUser + 1).at(-1) : undefined
      const live = recovering.value
        ? state.value.messages.filter((message) => {
            if (isStoredId(message.id)) return false
            const liveText = messageText(message)
            const saved = message.role === 'user' ? (sameTurn ? prompt : undefined) : turnReply
            // An empty live bubble has nothing to compare yet; keep it until it has text.
            if (!saved || saved.role !== message.role || !liveText) return true
            const savedText = messageText(saved)
            // True keeps the live row; the page's copy replaces it only when it says the
            // same (a prompt or steer) or holds all of the streamed text (the finished reply).
            if (message.role === 'user') return savedText !== liveText
            return savedText.length <= liveText.length || !savedText.startsWith(liveText)
          })
        : []
      // A kept live bubble makes the page's partial copy of it redundant (and it is frozen:
      // recovery shows no further deltas until the next attach).
      const liveReply = live.find(message => message.role === 'assistant')
      const saved = merged.messages.filter(row => !(sameTurn && liveReply && row === turnReply && messageText(row) === messageText(liveReply)))
      messages.value = [...saved, ...live]
      nextOffset.value = merged.nextOffset
      page.value = result
      confirmReplies(merged.messages)
      confirmPending()
      historyError.value = undefined
    } catch {
      if (current()) historyError.value = new Error('Could not refresh saved messages')
    } finally {
      repairingHistory = false
      scheduleRecovery()
    }
  }

  async function loadOlder() {
    if (!ready.value || loadingOlder.value || nextOffset.value === null) return
    const generation = attachGeneration
    const base = page.value
    const current = () => !disposed && generation === attachGeneration && base === page.value
    loadingOlder.value = true
    olderError.value = false
    try {
      const older = await fetchHistoryPage(id, nextOffset.value)
      if (!current()) return
      messages.value = prependPage(older.messages, messages.value, base?.latestId ?? null)
      nextOffset.value = older.nextOffset
      confirmReplies(messages.value)
    } catch {
      if (current()) olderError.value = true
    } finally {
      if (current()) loadingOlder.value = false
    }
  }

  /** The one place a transcript event lands, live or buffered, with its side effects. */
  function apply(event: Parameters<typeof applyGatewayEvent>[1]) {
    if (event.type === 'message.complete' || event.type === 'error'
      || (event.type === 'message.start' && !['submitted', 'streaming'].includes(status.value))) {
      turnGeneration++
      if (event.type !== 'message.start') {
        turnLive = false
        turnArmedAt = undefined
      }
    }
    state.value = applyGatewayEvent(state.value, event)
    if (state.value.error) error.value = new Error(state.value.error)
    if (event.type === 'message.complete' || event.type === 'error') {
      // A failed turn parked cards it can no longer answer; folder and site approvals stay
      // because the sandbox, not the turn, waits on them.
      releaseTurnControls()
    }
    if (event.type === 'message.complete') {
      // Any turn ends this way, not only the one an unconfirmed prompt started: the pending
      // record stays until its ACK, a confirming attach, or the reader copies or dismisses it.
      clearTimeout(interruptTimer)
      setSessionActivity(id, null)
      void refreshNuxtData('sessions')
    }
  }

  async function attach() {
    if (disposed || attaching) return
    attaching = true
    hydrating.value = true
    clearTimeout(recoveryTimer)
    recoveryTimer = undefined
    loadingOlder.value = false
    olderError.value = false
    const generation = ++attachGeneration
    const stale = () => disposed || !started || generation !== attachGeneration
    try {
      const client = await ensureGateway()
      if (disposed) return
      if (replayId) await client.sessionReplayBarrier(replayId)
      let terminalError = recoveryError
      // A busy automated session need not become quiescent. Bound immediate retries, then
      // publish saved history in recovery mode and let the status check try again later.
      for (let attempt = 0; attempt < 3; attempt++) {
        buffered = []
        let snapshot: SessionResumeResult
        resuming = true
        try {
          snapshot = await gatewayRequest<SessionResumeResult>('session.resume', {
            session_id: id, omit_messages: true, close_on_disconnect: false
          })
        } finally { resuming = false }
        if (stale()) return
        if (!snapshot.session_id) throw new Error('Gateway returned no runtime session id')
        if (replayId !== snapshot.session_id) runtimeGeneration++
        runtimeId = snapshot.session_id
        replayId = runtimeId
        runtimeSession.value = runtimeId
        trackSessionRuntime(id, runtimeId)
        const { own, foreign } = claimRequests(withRequests(controls.value, held), id, runtimeId)
        held = []
        for (const request of foreign) request.decline?.('This app is showing another conversation')
        controls.value = own
        model.value = String(snapshot.info?.model ?? 'hermes-agent')
        attached.value = true
        attachRetries = 0
        const snapshotActive = Boolean(snapshot.running || snapshot.inflight?.streaming || snapshot.queued)
        if (snapshotActive) {
          recovering.value = true
          queued.value = Boolean(snapshot.queued)
          state.value = { ...state.value, status: 'streaming' }
        }
        let result: HistoryPage
        try {
          result = await fetchHistory(id)
        } catch {
          if (stale()) return
          // A REST failure does not revoke a successful runtime resume. Keep Stop/cards
          // available and retry the saved-history read on the next status check.
          const active = snapshotActive || buffered.some(isTurnActivity)
          recovering.value = active
          queued.value = Boolean(snapshot.queued)
          const next = { ...state.value, status: active ? 'streaming' as const : 'ready' as const, activeId: active ? state.value.activeId : null }
          if (!active) {
            recoveryActivity.value = ''
            closeOpenParts(next, 'unavailable')
          }
          state.value = next
          historyError.value = new Error('Could not refresh saved messages')
          reconnecting.value = false
          hydrating.value = false
          confirmPending([snapshot.inflight?.user, snapshot.queued?.user])
          return
        }
        if (stale()) return
        const events = buffered
        buffered = []
        const terminal = events.some(event => event.type === 'message.complete' || event.type === 'error')
        for (const event of events) {
          if (event.type === 'error') terminalError = new Error(String((event.payload as { message?: unknown })?.message ?? 'The reply failed'))
        }
        terminalError = recoveryError ?? terminalError
        if (snapshot.inflight?.error) terminalError = new Error(snapshot.inflight.error)
        if (terminal && attempt < 2) continue

        const merged = mergeNewestPage(messages.value, result, page.value ? nextOffset.value : undefined)
        const active = snapshotActive || events.some(isTurnActivity) || terminal
        // Snapshot text has no cursor linking it to either REST or buffered frames. Only
        // saved rows enter the transcript; uncertain running text stays out of it.
        state.value = { ...transcriptState(merged.messages), status: active ? 'streaming' : terminalError ? 'error' : 'ready' }
        nextOffset.value = merged.nextOffset
        page.value = result
        recovering.value = active
        queued.value = Boolean(snapshot.queued)
        if (!active) recoveryActivity.value = ''
        confirmReplies(merged.messages)
        historyError.value = undefined
        error.value = terminalError
        recoveryError = undefined
        reconnecting.value = false
        hydrating.value = false
        confirmPending([snapshot.inflight?.user, snapshot.queued?.user])
        break
      }
    } catch (cause) {
      if (stale()) return
      hydrating.value = false
      attached.value = false
      reconnecting.value = true
      buffered = []
      // Nothing could be checked: keep offering the unconfirmed prompt.
      showPending(parsePendingPrompt(sessionStorage.getItem(pendingKey)))
      error.value = new Error(cause instanceof Error ? cause.message : 'Gateway connection failed')
      // Never leave the "Loading conversation…" overlay up when the attach failed. An empty
      // page has nothing to protect, so the history panel can carry the error there too.
      if (!page.value || !page.value.messages.length) historyError.value = error.value
    } finally {
      historyPending.value = false
      // `attach` is serialised by `attaching`, so there is never a second run to protect:
      // a generation bump must release the latch or the chat can never attach again.
      attaching = false
      if (generation !== attachGeneration) {
        hydrating.value = false
        buffered = []
      }
      // A connect fanned out by this attach's own dial needs no second resume; one that
      // landed after the attach went stale (or failed) does.
      const queued = pendingAttach && (generation !== attachGeneration || !attached.value)
      pendingAttach = false
      // Missing frames named by a replay gap are repaired by one more resume of this chat.
      // A stale attach leaves the flag to the attach that replaced it.
      const gap = replayGap && generation === attachGeneration
      if (generation === attachGeneration) replayGap = false
      if (queued && !disposed && started && toValue(enabled)) void attach()
      else if (gap && !disposed && started && toValue(enabled)) void attach()
      else {
        scheduleRecovery()
        // The socket is still up, so a failed resume may just have lost a race. Retry on a
        // bounded ladder; once it is spent the reconnect notice keeps the manual Retry.
        scheduleAttachRetry()
      }
    }
  }

  function declineHeld(message: string) {
    for (const request of held) request.decline?.(message)
    held = []
  }

  /**
   * The runtime is gone (socket dropped, reclaimed, stopped). The generation bump comes first:
   * an attach that was mid-flight must not come back and claim it, and nothing it started
   * (an interrupt deadline, held requests) may act on the next one.
   */
  function releaseRuntime() {
    attachGeneration++
    runtimeGeneration++
    attached.value = false
    runtimeId = undefined
    runtimeSession.value = undefined
    recoveryActivity.value = ''
    clearTimeout(interruptTimer)
    clearTimeout(recoveryTimer)
    recoveryTimer = undefined
    clearTimeout(lostTurnTimer)
    lostTurnTimer = undefined
    clearAttachRetry()
    setSessionActivity(id, null)
  }

  function onState(connection: 'connected' | 'disconnected') {
    if (connection === 'disconnected') {
      // Keep the cards mounted so half-typed clarify answers survive the reconnect.
      releaseRuntime()
      reconnecting.value = true
      if (!disposed) {
        error.value = new Error(gatewayCloseReason() || 'Gateway disconnected. Reconnecting; accepted work may still be running.')
      }
      return
    }
    // A new socket is a new resume: the old ladder says nothing about this one.
    clearAttachRetry()
    attachRetries = 0
    if (attaching) {
      pendingAttach = true
      return
    }
    void attach()
  }

  function onRequest(request: ServerRequest) {
    if (!['approval', 'clarify'].includes(request.method)) return false
    // The last runtime remains ours during recovery, but a replacement runtime cannot be
    // classified as foreign until the resume answer names it.
    const knownOwn = requestOwner(request, id, runtimeId ?? replayId) === 'own'
    const owner = knownOwn ? 'own' : resuming ? 'unknown' : requestOwner(request, id, runtimeId)
    if (owner === 'foreign') {
      // Another chat's prompt: abstain without answering it for the agent. `decline` is a
      // distinct code the backend counts as "no window here shows this", not as an answer;
      // before `client.capabilities` lands it sends nothing, so fall through to the channel's
      // own refusal instead of leaving the asker waiting out its deadline.
      request.decline?.('This app is showing another conversation')
      return false
    }
    if (owner === 'unknown') held = withRequests(held, [request])
    else controls.value = withRequests(controls.value, [request])
    return true
  }

  function onEvent(event: Parameters<typeof applyGatewayEvent>[1]) {
    if (event.type === 'session.reclaimed') {
      // A broadcast naming its session in the payload. The backend took the runtime away, so
      // every later send would fail against it: resume a fresh one.
      const payload = event.payload as { session_id?: string, stored_session_id?: string } | undefined
      if (!runtimeId || (payload?.session_id !== runtimeId && payload?.stored_session_id !== id)) return
      releaseRuntime()
      reconnecting.value = true
      if (attaching) pendingAttach = true
      else void attach()
      return
    }
    if (event.type === 'approval.cancelled') {
      // A broadcast too: an interrupt or teardown dropped these approvals, so their cards go.
      const cancelled = cancelledRequests(event.payload, id, runtimeId)
      // Broadcasts that name no ids withdrew every prompt the interrupt found, and a dead
      // card would answer a request the backend already deny-resolved.
      const all = cancelledAllPrompts(event.payload, id, runtimeId)
      if (!cancelled.size && !all) return
      controls.value = all
        ? controls.value.filter(control => control.method !== 'approval' && control.method !== 'clarify')
        : controls.value.filter(control => !cancelled.has(control.id))
      held = all
        ? held.filter(request => request.method !== 'approval' && request.method !== 'clarify')
        : held.filter(request => !cancelled.has(request.id))
      return
    }
    if (!event.session_id) {
      // Gateway-wide diagnostics do not end this chat's turn or invalidate Stop.
      if (event.type === 'error') error.value = new Error(String((event.payload as { message?: unknown })?.message ?? 'Gateway reported an error'))
      return
    }
    // A replay keyed by the runtime a reconnect replaced was still observed for this chat:
    // accept it while the attach that will adopt the new runtime is in flight, or its
    // terminal frame and its error are dropped on the floor.
    const accepted = event.session_id === runtimeId || event.session_id === id
      || ((hydrating.value || resuming) && event.session_id === replayId)
    if (!accepted) return
    if (event.type === 'request.cancel') {
      const requestId = (event.payload as { id?: string } | undefined)?.id
      controls.value = controls.value.filter(control => control.id !== requestId)
      held = held.filter(request => request.id !== requestId)
      return
    }
    if (event.type === 'session.info' || event.type === 'session.usage') {
      const payload = event.payload as { model?: unknown, running?: unknown } | undefined
      if (typeof payload?.model === 'string') model.value = payload.model
      if (event.type === 'session.info') {
        // The agent loop's finally block reports idle even when the terminal event was lost
        // to a gap, so it is the only turn end some turns ever deliver.
        if (payload?.running === true) {
          turnLive = true
          // Admission is proof of life: a settle deadline armed by an idle report that raced
          // the submit must not fire through it and unlock the composer mid-turn.
          clearTimeout(lostTurnTimer)
          lostTurnTimer = undefined
        } else if (payload?.running === false && !hydrating.value) {
          // A recovering chat keeps its live rows: it needs the full resume path a replayed
          // terminal would take, not a local settle.
          if (recovering.value) void attach()
          else if (!lostTurnTimer) {
            lostTurnTimer = setTimeout(() => {
              lostTurnTimer = undefined
              if (!disposed) settleLostTurn()
            }, LOST_TURN_DELAY_MS)
          }
        }
      }
      return
    }
    if (event.type === 'session.title') {
      void refreshNuxtData('sessions')
      return
    }
    if (event.type === 'session.replay_gap') {
      // Only this chat's view lost frames; dropping the shared socket would take every other
      // conversation with it. Resume this session again instead.
      if (attaching || hydrating.value) replayGap = true
      else void attach()
      return
    }

    if (event.type === 'message.start' || event.type === 'message.delta') {
      turnLive = true
      // Frames of this chat's submitted turn prove the gateway took the prompt: the ACK
      // frame may be the one that was lost, and its long bound must not keep the composer
      // locked or leave a record that refuses the next send. Vestigial from here on, the
      // ACK can no longer settle anything.
      if (sending.value && status.value === 'submitted') {
        submitAttempt++
        sending.value = false
        dismissPending()
      }
    }
    // Any turn frame after an idle report means the turn is still ending (or running) on its own.
    if (isTurnActivity(event) || event.type === 'error') {
      clearTimeout(lostTurnTimer)
      lostTurnTimer = undefined
    }
    if (event.type === 'message.start' || event.type === 'message.complete' || event.type === 'error') recoveryActivity.value = ''
    if (event.type === 'tool.start') {
      const payload = event.payload as { name?: unknown } | undefined
      recoveryActivity.value = `Using ${String(payload?.name ?? 'tool')}`
    } else if (event.type === 'tool.complete') recoveryActivity.value = ''

    const received = rememberReply(event)
    if (event.type === 'error') recoveryError = new Error(String((event.payload as { message?: unknown })?.message ?? 'The reply failed'))
    if (event.type === 'message.complete') {
      const failure = (event.payload as { error?: unknown })?.error
      if (typeof failure === 'string' && failure) recoveryError = new Error(failure)
    }
    if (hydrating.value) {
      if (isTurnActivity(event)) {
        recovering.value = true
        state.value = { ...state.value, status: 'streaming' }
      }
      buffered.push(event)
      return
    }
    if (recovering.value) {
      if (event.type === 'message.complete' || event.type === 'error') {
        turnGeneration++
        clearTimeout(interruptTimer)
        void attach()
      }
      return
    }
    if (!['submitted', 'streaming'].includes(status.value)
      && isTurnActivity(event)) {
      // An externally started turn has no local submission boundary.
      recovering.value = true
      state.value = { ...state.value, status: 'streaming' }
      void attach()
      return
    }
    apply(event)
    if (received) {
      // The local bubble already shows this reply. Offer the safety copy only if a later
      // authoritative refresh replaces it without confirming its saved row.
      const reply = receivedReplies.value.find(reply => reply.id === received)
      const live = messages.value.at(-1)
      if (reply && live?.role === 'assistant') reply.liveId = live.id
    }
  }

  function start() {
    if (started) return
    started = true
    // An unconfirmed prompt from before a reload is judged once attach can check it.
    unsubscribe = subscribeGateway({ onState, onRequest, onEvent })
    // A cached transcript paints before the socket is ready; attach follows immediately.
    void attach()
  }

  function stop() {
    if (!started) return
    started = false
    unsubscribe()
    for (const control of controls.value) control.decline?.('This app is showing another conversation')
    declineHeld('This app is showing another conversation')
    releaseRuntime()
    controls.value = []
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
    if (item.stagedFor === sessionId && (item.refText || item.gatewayPath)) return { ref: item.refText ?? '', path: item.gatewayPath }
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
        // The image rides the session, not the prompt: the gateway appends its own `@image:`
        // line to the stored row. The reply's `text` is a display hint and stays out.
        return { ref: '', path: result.path ?? staged.path }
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
    // One unresolved prompt at a time: a new record would hide the old one, which may never
    // have arrived. The banner says why and offers Copy or Dismiss.
    const unresolved = parsePendingPrompt(sessionStorage.getItem(pendingKey))
    if (unresolved) {
      showPending(unresolved)
      return false
    }
    const transport = text.trim()
    // Expansions (skills) go to the model; the transcript shows the invocation.
    const visible = (displayText ?? text).trim()
    if (!transport && !attachments.length) return false
    // Invalidate a pending idle repair before even asynchronous file staging begins.
    turnGeneration++
    // Nothing has proved this turn live yet; until it does, `running: false` is a pre-start
    // report and may not settle the turn.
    turnLive = false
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
    // Replaced when this attempt flips the chat to submitted: from there only that attempt
    // may touch the composer state, so an ACK that outlives its turn cannot land on a later
    // send. A failure before the flip still owns everything it staged.
    let attempt = submitAttempt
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
      const images = attachments.filter(item => item.kind === 'image' && item.gatewayPath)
      // An image-only turn still needs words to submit; this matches the desktop app.
      const prompt = promptWithAttachments(transport || (images.length ? IMAGE_ONLY_PROMPT : ''), refs)
      if (!prompt) throw new Error(`${attachments[0]?.name ?? 'That file'} produced no reference to send.`)
      ensureLive()
      localId = randomId()
      const record: PendingPrompt = { text: visible, prompt, after: latestStoredId(messages.value) }
      sessionStorage.setItem(pendingKey, JSON.stringify(record))
      showPending(null)
      error.value = undefined
      recoveryError = undefined
      // Staging can take minutes on a slow link: the pre-start grace measures the submitted
      // turn, not the time spent uploading files before it.
      turnArmedAt = Date.now()
      attempt = ++submitAttempt
      state.value = { ...state.value, status: 'submitted', error: '', activeId: null }
      messages.value = [...messages.value, {
        id: `local-${localId}`,
        role: 'user',
        // Same shape as the stored row, so the bubble renders identically before and after a reload.
        parts: [{ type: 'text', text: userRowText(visible || (images.length ? IMAGE_ONLY_PROMPT : ''), refs, images.map(item => item.gatewayPath!)) }]
      }]
      // A live-but-silent socket must surface as "unconfirmed", not wedge the composer, so
      // this waits for the ACK with a bound. It is never retried automatically.
      await gatewayRequest('prompt.submit', { session_id: runtimeId, text: prompt }, SUBMIT_ACK_TIMEOUT_MS)
      // A later send owns the record and the composer now: its ACK must not settle this one.
      if (attempt !== submitAttempt) return true
      dismissPending()
      return true
    } catch (cause) {
      // A stale rejection is this attempt's own ACK arriving late — the turn it belonged to
      // has ended, and a newer send may be mid-flight.
      if (attempt !== submitAttempt) return false
      error.value = new Error(cause instanceof Error ? cause.message : 'The message could not be sent')
      // A JSON-RPC error answer is definitive: the gateway rejected the turn, so there is no
      // "unconfirmed" outcome to warn about.
      const definitive = cause instanceof JsonRpcGatewayError && cause.code !== undefined
      if (definitive) {
        dismissPending()
        if (localId) messages.value = messages.value.filter(message => message.id !== `local-${localId}`)
        // Another client may be streaming this session; only clear our own submitted state.
        if (status.value === 'submitted') state.value = { ...state.value, status: 'ready', activeId: null }
      } else {
        showPending(parsePendingPrompt(sessionStorage.getItem(pendingKey)))
        if (status.value === 'submitted') state.value = { ...state.value, status: 'ready', activeId: null }
      }
      return false
    } finally {
      if (attempt === submitAttempt) sending.value = false
    }
  }

  async function interrupt() {
    if (!attached.value || !runtimeId) return
    const generation = runtimeGeneration
    const turn = turnGeneration
    const current = () => generation === runtimeGeneration && turn === turnGeneration
    try {
      const result = await gatewayRequest<{ status?: string }>('session.interrupt', { session_id: runtimeId })
      if (!current()) return
      // An ACK alone does not prove the turn stopped; the terminal event does. But a
      // `not_interrupted` answer means nothing was running, so drop the busy state.
      if (result.status === 'not_interrupted') {
        if (recovering.value) void attach()
        else settleTurn()
      } else {
        // An accepted interrupt ends in `message.complete`; if that never arrives the turn
        // must not stay busy (Stop shown, sends blocked) forever.
        clearTimeout(interruptTimer)
        interruptTimer = setTimeout(() => {
          if (!current()) return
          if (recovering.value) void attach()
          else settleTurn()
        }, 10_000)
      }
    } catch {
      if (current()) error.value = new Error('Could not confirm Stop. Reconnect and check the session.')
    }
  }

  /** Return false only if it is safe to put the steer back into the draft. */
  async function steer(text: string): Promise<boolean> {
    const words = text.trim()
    if (!words || !ready.value || !runtimeId || sending.value || steering.value || !['submitted', 'streaming'].includes(status.value)) return false
    const generation = runtimeGeneration
    const turn = turnGeneration
    steering.value = true
    try {
      const result = await gatewayRequest<{ status?: string, voice_stopped?: boolean }>('session.steer', { session_id: runtimeId, text: words }, 20_000)
      if (result.status === 'rejected' || result.voice_stopped) return false
      if (result.status === 'queued' || result.status === 'redirected') {
        if (generation === runtimeGeneration && turn === turnGeneration) state.value = steerTurn(state.value, randomId(), words)
        else addSteerNotice('Gateway accepted this steer, but the reply changed before confirmation. Check the reply before resending.', words)
        return true
      }
    } catch (cause) {
      if (isUndeliveredCorrectionRefusal(cause)) return false
      if (cause instanceof JsonRpcGatewayError && cause.code !== undefined) {
        error.value = cause
        return false
      }
    } finally {
      steering.value = false
    }
    addSteerNotice('Could not confirm steer delivery. Check the reply before resending.', words)
    return true
  }

  /** End a turn locally: nothing it started may keep spinning. */
  function settleTurn() {
    if (!['submitted', 'streaming'].includes(status.value)) return
    turnGeneration++
    turnLive = false
    turnArmedAt = undefined
    const next = { ...state.value, status: 'ready' as const, activeId: null }
    closeOpenParts(next, 'interrupted')
    state.value = next
    setSessionActivity(id, null)
  }

  /** Only a shown card of this chat's attached runtime may answer for its agent. */
  function answerable(control: ServerRequest) {
    return attached.value && controls.value.includes(control) && requestOwner(control, id, runtimeId) === 'own'
  }

  function approve(control: ServerRequest, choice: string) {
    if (!answerable(control)) return
    // Nothing reached a socket: the agent still waits, so the card stays for another try.
    if (control.respond({ choice }) === false) {
      error.value = new Error('Approval not sent: the connection dropped. Try again once reconnected.')
      return
    }
    controls.value = controls.value.filter(request => request !== control)
  }

  async function answer(control: ServerRequest, qid: string, value: string | null) {
    if (!answerable(control) || answering.value) return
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
    if (attaching) pendingAttach = true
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
    clearTimeout(lostTurnTimer)
    disposed = true
    clearTimeout(interruptTimer)
    releaseBusyProbe()
    stop()
    setSessionActivity(id, null)
  })

  return { messages, status, error, historyError, historyPending, nextOffset, loadingOlder, olderError, loadOlder, recovering, recoveryActivity, queued, unsavedReplies, dismissReply, checkRecovery, attached, ready, model, controls, uncertainPrompt, uncertain, dismissPending, answering, reconnecting, sending, sendMessage, steering, steerNotices, addSteerNotice, dismissSteerNotice, steer, detachAttachment, runtimeSession, stop: interrupt, approve, answer, retry }
}
