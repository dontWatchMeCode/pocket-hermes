# Plan — hermes-pwa

One page. Decisions first, then phases, then the open questions that decide the rest.
Anything not listed under "v1 scope" is a non-goal.

## Verdict

A Nuxt PWA is the cheapest route to a Hermes client that looks and scrolls the way I want:
3-4 focused days, no APK, no store, updates on refresh. Native (RN/Flutter) costs 8-12 days
for the same bar and buys only background execution and notifications, which I do not need.

## Starting point

`nuxt-ui-templates/chat` — MIT, 380 stars, last push 2026-11-02. Nuxt 4.6.3, `@nuxt/ui` 4.12
(free package; no `ui-pro` dependency), AI SDK v7 (`ai` + `@ai-sdk/vue`), Drizzle + libSQL,
`nuxt-auth-utils` GitHub OAuth, `@nuxthub/core`, `@vercel/blob`, Shiki, motion-v, ESLint 10.
It already ships `UChatMessages` / `UChatMessage` / `UChatPrompt` with autoscroll, "scroll to
bottom" affordance, streaming caret and markdown+highlight, plus a collapsible session sidebar.

Strip on fork: GitHub OAuth (`nuxt-auth-utils`), `@nuxthub/core`, `@vercel/blob`,
`@ai-sdk/anthropic|google|openai` providers we do not call, and the Drizzle store unless the
session decision below says keep it.

## Decisions

| Topic | Decision | Why | Reversible? |
|---|---|---|---|
| Transport | Nitro WebSocket proxy `/api/gateway` to the Hermes gateway's canonical JSON-RPC `/api/ws`; the server holds Dashboard credentials and mints a one-use ticket per connection | Same session authority as Desktop/TUI/CLI, so conversations continue across surfaces; live tools, approvals and clarify questions; the key never reaches the browser | Yes, but nothing else reaches CLI/Desktop-owned sessions |
| Session identity | The gateway's own stored session id is the route id; `session.create` for new chats, `session.resume` to attach | Sessions exist once, on the box | No |
| Auth | No app login: tailnet access behind `tailscale serve` is the only gate; the Nitro proxy authenticates to the Dashboard (basic auth) and never exposes that cookie or the API key | Single user, already behind a private tailnet; credentials stay server-side. The Host rule is anti-rebinding, not access control | Yes, add a real login later |
| Hosting | `nuxt build`, SSR on Node, own port, `tailscale serve` in front; PWA manifest + service worker | Needs a server for the proxy and the key; static-only would expose the key | No (key is the constraint) |
| Rendering | Markdown split into settled blocks + live tail; `content-visibility: auto` on old messages | Re-parsing the whole message per token is the flicker in every client I rejected | Yes |

## v1 scope

1. Send a message with up to four attachments, stream the answer, stop the turn on the gateway.
2. Session list from Hermes (`GET /api/sessions`), open/resume any stored session, new session.
3. Markdown + code highlighting, copy button, scroll-to-bottom affordance, tool rows.
4. Answer approval and clarify prompts inline.
5. PWA: installable, standalone window, offline shell, network-first for `/api`.

## Non-goals v1

Voice, push notifications, background runs, multi-user, profile switching, artifacts/files
browser.

## Phases

| # | Phase | Deliverable | Est. | State |
|---|---|---|---|---|
| 0 | Probe | evidence over `/api/ws` for: streaming event shape, resume of a CLI-created session, approval/clarify reachability, session list shape | 2h | done |
| 1 | Skeleton | template forked, stripped, `pnpm lint/typecheck` green, dev server up against the gateway | 4h | done |
| 2 | Chat | streaming, stop, markdown, code copy | 1d | done |
| 3 | Sessions | list, resume, new, titles | 0.5d | done |
| 4 | Approvals | tool rows + inline approval/clarify prompts | 1d | done |
| 5 | PWA + polish | manifest, SW, safe-area, keyboard, scroll anchoring, dark theme | 1d | done |

## Open questions

1. **Tool output size.** Tool results are shown in full up to 20k characters in the expanded row.
   Long `terminal`/`read_file` results may still be heavy on a phone; measure before capping.
2. **Attach latency.** A cold attach resumes the session, which rebuilds the agent (~10s here).
   Options were probed: `lazy`/`defer_history` on `session.resume` made the attach hang on the
   deployed 0.22.5, so the plain resume stays until a gateway upgrade.
3. **Model picker.** `model`/`provider` are per-request fields on the API server; over the
   gateway the equivalent is `/model` through `session.mutate` or `config.set model`. Not built:
   the floating info button only displays the model reported by `session.info`.

## Status (gateway migration)

The client now speaks Hermes Desktop's canonical JSON-RPC over `/api/ws`, through a Nitro
WebSocket proxy at `/api/gateway`.

What is implemented (protocol behaviours verified against the live gateway, Hermes 0.22.5;
newer recovery races are harness-tested only):

- `session.create` (new chat, idempotency key) and `session.resume` for stored sessions,
  including a CLI-created (`source: local`) conversation.
- `prompt.submit` streaming: `message.start`, `thinking.delta`, `message.delta`
  (`turn_id`/`segment`/`offset`), `tool.start`, `tool.complete`, `message.complete`,
  `session.info`, `session.title`.
- `session.interrupt` as the only Stop. Closing the browser socket detaches; it does not cancel.
- The sidebar marks busy sessions with the pulsing loading indicator (white, in the chat icon slot) and
  pending questions with an amber dot. Source: `session.active_list`, polled every 2.5 s, keyed by
  `session_key`, with the attached session's own status written straight from its event stream so
  short phases show immediately; the event stream only covers the attached session.
- `?mock=1` on any chat opens the mock transcript (`app/utils/mock-chat.ts`): fixtures for
  markdown, code, reasoning, completed/failed/interrupted tools, approval and clarify cards, plus
  a "Simulate working" toggle that drives the composer and the sidebar indicator without a gateway
  turn. The chat page's floating info button (fixed, top right of the viewport) opens with
  the chat's name, its model and the mock toggle; opening mock suspends the shared socket
  (no dialing, heartbeat or reconnect), skips the sessions fetch and the activity poll, and
  closing it — by that toggle, the back button or a fresh URL — re-arms all three. The
  trigger is labelled "Chat info" ("Chat info (mock chat)" while mock) and takes focus back
  after the toggle remounts the page; the flag is dropped if that navigation fails.
- Attachments: the attach button, a paste or a drop queues up to four files (16 MiB each) as
  chips with an image thumbnail (or a file icon), size and a remove button. A plain-text paste
  over 3,000 characters becomes a `pasted-text-N.txt` chip while a chip slot is free, unless
  its UTF-8 size is over the 16 MiB limit, in which case it stays in the field as an ordinary
  paste. The start page
  takes the same chips and hands them, with the typed text, to the new chat once its history
  is applied; if navigation does not land there, the chips come back on the start page. Bytes
  stay in the browser until send; Nitro then stages the file under the dashboard's managed
  root (`/api/files/upload-stream`, cookie session — the dashboard surface disables the
  browser upload route). A `file.attach` adds its `@file:` reference to the prompt text, while
  `image.attach` binds the image to the session and the gateway appends its own `@image:` line
  to the stored row — images are never prepended as prompt text. The client never names a
  path: the proxy accepts only a path under this box's staging directory
  (`…/uploads/pwa-<uuid>-…`), and the upload route checks the decoded byte size (16 MiB) rather
  than the character count. Read-only refuses the upload and both attach methods. Staged files
  stay under the gateway's `uploads/` because a path attach references them in place; a definite
  attach failure discards its copy, and staging files older than a week (or beyond 300) are
  swept — so a transcript older than that may reference a removed staging file. Removing an
  already-attached image detaches it first, and the chip stays if that fails. A failed send
  returns the typed text and the picked chips to the composer. A turn may carry files and no
  text (the transcript lists their names), and in `?mock=1` the chips are shown with no upload
  or attach traffic. A sent or stored user row draws its images as thumbnails that open a
  fullscreen lightbox and its files as name chips, parsed from the same `@file:`/`@image:`
  lines the live bubble writes.
- Composer commands: `/` opens a debounced `complete.slash` palette (commands, aliases and
  project skills; the gateway ranks them), and `@` opens `complete.path` for `@file:`/`@folder:`/
  `@url:`/`@image:`/`@tool:`/`@git:` refs plus `@diff`/`@staged`. ↑/↓ moves the highlighted row
  (scrolled into view); Enter/Tab accepts a ready row, Esc closes — even while a completion
  request is pending — and stays closed; accepted rows replace the whole token even from a caret
  inside it, and arg completions use the server's 0-based `replace_from`. A refresh of the same
  token keeps the previous rows mounted but disables them: Arrow, Enter and Tab neither accept
  nor move while loading, Enter submits the normal prompt/command, Tab keeps its normal focus
  behavior, Shift+Enter inserts a newline, and Esc still closes. When the response lands, the
  selected insertion stays selected if it is still in the results, otherwise the first row is.
  A completion response that lands after a newer query or a dismissal is discarded.
  The start page completes session-less; its first line (prompt or command) runs on the new
  chat once it is attached and its history is applied, not merely on attach. On a coarse
  pointer (a phone keyboard has no Shift) Enter inserts a newline and Ctrl/Cmd+Enter sends;
  the Send button still sends.
- Steer: mid-turn, plain text without files goes out with Enter as
  `session.steer`; the model reads it after its running tool, without an interrupt. Nothing is
  shown in the transcript until the gateway accepts it: a `queued`/`redirected` answer inserts
  the steer under what has streamed, marked "Steer", and the reply continues in a new bubble
  below it, while a running tool still finishes in the bubble above — unless the runtime or the
  turn changed meanwhile, which reports the acceptance instead. A completion after a steer is
  the final segment: the whole text the reader saw above the steer, tool rows included, is
  stripped from it, so only the continuation is written below the steer, and nothing is written
  when the bubble below already reads as that continuation.
 While the answer is pending the
  Send button spins and no other line can be sent (local commands excepted); typing and Stop stay
  available. A refused steer (`rejected`/`voice_stopped`, an
  undelivered-correction reason, or a JSON-RPC error with a code) puts nothing in the transcript and returns
  the words to an empty composer; if a draft is already there it stays and "Steer not sent. Your
  current draft was kept." is posted above the composer with the refused words. A timeout or an
  unrecognised answer posts "Could not confirm steer delivery…" and does not restore the words,
  so a steer that may have landed is not sent twice; each notice is dismissible. A refused steer
  no longer splits streaming text. Unverified: whether Hermes stores a steer as its own user row
  (the desktop app treats it as text injected into a tool result).
  `/new`, `/clear`, `/reset` navigate; `/stop` runs locally and also works mid-turn; everything
  else goes through `command.dispatch`, falling back to `slash.exec` when the gateway says it
  is not a quick/plugin/skill command. `exec`/`plugin` output appears in a dismissible panel
  (warning and notice lines included), one remote command at a time with a `Running…` panel;
  `send`/`skill` becomes a prompt (the transcript shows the invocation, never the expanded
  skill body), `prefill` fills the composer only when it is blank, and aliases re-dispatch with
  a depth cap. A failed command restores the typed draft. Read-only allows completions but
  refuses the executing RPCs, and mock mode opens no palette at all. Commands live inside a
  session: the new-chat composer on `/` still sends plain text (it has no attached session yet).
- Assistant markdown is model output, so the renderer runs comark's `security` plugin (no raw
  `<script>`/`<iframe>`/`<form>`/`<svg>`, no event handlers, no `javascript:`/`data:` URLs) plus a
  prop filter that deletes `as`, `class`/`classname`, `id`, `style`, `tabindex`, `autofocus`,
  `ping`, `srcset`, `poster`, `to`, `url`, `favicon`, `action`, `formaction` and every `on*`
  handler — a reply cannot borrow the app's Tailwind classes to draw its own overlay.
  Shiki runs after that filter, so fence highlighting and token colours still land. An off-origin
  `http(s)` link resolves against a placeholder origin and opens in a new tab with
  `noopener noreferrer`, which also covers protocol-relative `//host` and `https:\host` forms;
  a same-origin link stays clickable only for `/` and `/chat/…` routes, while any other path — a
  model's `/home/…` or `~/notes.md` — loses its `href` and keeps its label as text, so following
  it cannot route the conversation view into a 404. `HREF`, `:href` and `v-bind:href` are folded
  into one plain `href` first, so a bound spelling is judged as the URL it renders.
- Sidebar search: the button beside "New chat" becomes a focused input; typing filters by title.
  Running delegates appear as a count above the composer and beside the sidebar title, polled
  with `subagent.list` for the open chat and for chats that are not idle, on the runtimes Hermes
  still exposes to this connection. A failed read keeps the previous count once, two failures in
  a row clear it, an "unknown method" answer stops asking and clears it, and a disconnect clears
  it too. The sidebar shows an unread dot when a reply that was working or streaming finishes
  out of view; the first poll after a reconnect only re-primes the baseline and marks nothing.
  Opening the chat (or returning to its visible tab) clears the dot; unread state lasts for the
  current page load.
  Pins live on the server (`NUXT_PINS_FILE`, default `.data/pins.json`): hover a row, click the
  pin, and it moves to a "Pinned" section above the date groups in every browser. A pin is keyed
  by the chat's lineage root (`root ?? id`), so an auto-compression does not drop it; a stored pin
  on a plain id that now sits inside a row's lineage still shows that row as pinned, and unpinning
  removes every stored id that maps to it.
  `POST /api/pins {id, pinned}` toggles one id — a serialised read-modify-write with a unique
  temp file per save and a 101,532-byte body cap (500 ids at 200 characters, about 102 KB), so a
  stale browser cannot drop another client's pins; a corrupt file is renamed to `.corrupt` rather
  than overwritten.
  Pinned rows reorder by drag (SortableJS via `useSortable`; hold 200 ms on touch so a swipe still
  scrolls) or Alt+↑/↓ on a focused row, both stopping at either end. `POST /api/pins {order}`
  merges into the stored list: pins the order does not name keep their place after it, ids no
  longer pinned are ignored. Only the rows the sidebar renders move — a pin outside that window
  keeps its stored slot, so a drag or keypress cannot demote it.
  Sorting is off while searching, in read-only and in mock mode.
- Chat icons: click a row's icon to pick one of 24 icons and 10 colors; each pick saves at once.
  Stored like pins (`NUXT_CHAT_STYLES_FILE`, default `.data/chat-styles.json`, same JSON-file
  store) via `POST /api/chat-styles {id, style}`; `style: null` or the default drops the entry.
  Choices are an allowlist in `shared/chat-style.ts`, checked on both sides.
- `NUXT_READONLY=true` is a viewer for design work: the proxy refuses `prompt.submit`,
  `session.create`, `session.interrupt`, `session.steer`, `clarify.lock`, command execution
  (`command.dispatch`/`slash.exec`; `/` and `@` completions still resolve), `file.attach`/
  `image.attach`/`image.detach`, every approval/answer frame, pin writes and chat-style writes;
  the composer/Stop/answer controls, the attach button and the sidebar icon picker are
  disabled, and the sidebar shows a read-only badge.
  Reads, live events and mock mode still work.
- An orange info button next to Send or Stop opens chat notices without dimming the transcript
  or taking space above the composer. It holds connection details and Reconnect, history
  errors and Retry, attachment failures, unconfirmed submissions or replies, and steer notices.
  A screen-reader live region (`role="status"`, `aria-atomic="false"`) lists each notice's title
  and detail. `?mock=1` has a "Simulate disconnect" toggle for the same connection notice.
  Approval and clarification prompts stay inline.
- Approval and clarify prompts arrive as server→client JSON-RPC requests and are answered
  inline (`respond` for approvals, `clarify.lock` with `question_id` for questions). A batch
  shows one question at a time and ignores a second answer while one is in flight; questions
  already locked elsewhere (replayed `answers`) stay hidden (`shared/clarify.ts`). The resume
  answer re-delivers open requests before it resolves, so a request whose session is not yet
  known is held, and a shown card is kept too; held and shown requests survive a transient
  attach failure, disconnect or reclaim. Once a resume succeeds it names the runtime: this
  chat's requests (stored id or runtime id) become cards and foreign ones are declined
  (`shared/server-requests.ts`). Stop, unmount and leaving the chat decline whatever is left.
  A decline is the `4404` no-viewer refusal ("no window here shows this"), not an approval
  denial. Only a card of the attached runtime can answer. "Always allow" asks inline first —
  one line plus "Yes, always allow" and Cancel — because that answer writes a permanent rule to
  the gateway config; the confirmation is per card, and Cancel returns the choices.
  `approval.cancelled` is a broadcast: its `stored_session_id`/`session_id` must name this chat
  before the listed request ids lose their cards. A broadcast that names this chat with the
  `request_ids` field plainly absent withdrew every approval and clarify card it owned, prompts
  still held before the attach included, so all of those go; a malformed `request_ids` value is
  ignored.
- Reconnect uses Desktop's vendored client: heartbeat, `session.events.since` replay and
  server-request replay. A resume that fails while the socket stays up is retried by itself on a
  1/2/4/8 s ladder (four tries, only while connected and never stacked on a queued connect or the
  reconnect flow); a successful attach or a fresh socket resets it, and after the ladder the
  reconnect notice keeps the manual Retry. `submission_id` is not sent, because 0.22.5 rejects it as extra input;
  an unconfirmed submit is surfaced as uncertain — an attachments-only turn shows the banner
  too, with no draft to copy — and never retried automatically. The `sessionStorage` record
  (`shared/pending-prompt.ts`) holds the shown text, the transport prompt and the newest stored
  row id at send time; it is dropped on the `prompt.submit` ACK, the first frame of the turn
  that was submitted, or a definitive refusal, and
  otherwise kept across reloads until an attach confirms it or the reader uses "Copy to draft" or
  "Dismiss". A turn completing is not a confirmation (it may be another client's turn), and a
  new send is refused while a record is unresolved, so it can never be replaced unseen. After a
  reload the banner waits for attach: a user row stored after the send, or a running/queued
  prompt, equal to the transport prompt or the typed text confirms it. Anything looser (a row
  that merely contains the text, any row after a file-only send) could be another client's turn,
  so a row Hermes rewrote (@-refs, images) stays for the reader to judge; a failure with no live
  or stored match keeps offering the text. `confirmPending` is shared by a successful attach, a
  REST failure during attach (live `inflight.user`/`queued.user` proof), and a successful idle
  REST repair (stored-row proof only); it returns early while the ACK is still pending. A
  running/queued turn is therefore confirmed even when history fails, and no false banner is
  raised. An attach that lands while a send still waits for its ACK leaves the record
  to that ACK. The backoff ladder resets only after a socket stayed open long enough
  (`isStableOpen`, 5 s; a requested reconnect keeps the uptime for that accounting), so an
  accept-then-close proxy cannot turn into a redial storm, and a dial that reports both `error`
  and `closed` counts as one step. A socket that closes before the greeting fails the dial at
  once with its close code, and a failed dial always schedules the next step. Returning to the
  foreground — visibility, focus or `online` — coalesces for 250 ms, then dials at once if the
  socket is down (restarting the ladder) or probes a live socket with `gateway.ping` (5 s); a
  socket that does not answer is dropped so the ordinary reconnect path redials, while any
  JSON-RPC answer, even a refusal, proves the peer is there. While any chat is submitted or
  streaming, one missed ping buys a single re-probe 3 s later before the socket drops, because a
  busy gateway can stall on its own turn. An `offline` event pauses the
  ladder until `online`.
- `attached` (this session resumed) gates sending, the composer and the pending-prompt handoff.
  A generation bump releases the attach latch and a connect that lands mid-attach is queued for
  one more run if that attach went stale or failed, so a chat cannot wedge on a stale attach
  and a cold connect resumes once. Releasing the runtime (disconnect, reclaim, stop) also drops
  the Stop and lost-turn deadlines (Stop's is generation-guarded; the lost-turn one is cancelled
  by release and by any turn frame), so neither can settle a resumed turn. A refused
  send puts the text back in the composer with the picked files; a definitive JSON-RPC refusal
  drops the optimistic row instead of claiming the turn is unconfirmed. The pending prompt is
  `{ id, text, attachments }` and is consumed only by its own chat.
- On reopen the transcript is saved history only. `session.resume` is sent with
  `omit_messages`; it names the runtime and reports `running`/`queued`, but its snapshot text is
  never inserted into the transcript and no stored row is synthesized or reconciled from it
  (there is no cursor tying snapshot text to REST rows or buffered frames). Frames that arrive
  while the REST page loads are buffered only to detect activity or an invalidated read, never
  replayed into the transcript; the buffer resets at each resume attempt. A new local send
  streams normally through the reducer.
- Recovery is explicit. If the resume reports `running`/`queued`, or any of the nine turn
  events (`message.start`/`delta`/`interim`/`complete`, `reasoning.delta`, `thinking.delta`,
  `reasoning.available`, `tool.start`/`complete`) arrives while the chat is not submitted or
  streaming, the chat displays saved history plus a "Reply in progress" line when connected,
  with the current tool activity and a queued notice. It never adds a queued user
  row or snapshot output; `queued` is status only. A recovering or detached chat still takes the
  full attach path (resume + REST), with no snapshot text merge. While recovering, a 5 s check
  probes `session.active_list`; a confirmed busy runtime leaves history alone unless the saved
  read failed, in which case the probe repairs that history in place with no resume. A terminal
  event, an idle or missing runtime, a failed probe, or a manual check triggers resume + REST.
- A `session.info` heartbeat with `running: false` is the turn end when `message.complete` was
  lost. A turn the backend proved live (a start, a delta or a running heartbeat) settles on it
  2 s later unless a turn frame arrives first (the report often precedes the terminal event), and saved history is repaired in place, without a resume; a submit whose first event has not
  arrived waits out a 15 s pre-start grace: that idle report re-arms the deadline to the grace's
  end instead of settling early or being dropped (an armed turn that never goes live still settles
  past it, but a later `running: true` cancels that deadline), and a heartbeat for a session that was never busy changes nothing. While recovering, the
  same idle heartbeat takes the full attach path. That settle drops the approval and clarify cards
  the turn parked, and so does an `error` for this session; approvals whose kind is `access` or
  `network` stay, because the sandbox, not the turn, waits on them.
- A `session.replay_gap` naming this chat resumes only this chat: the shared socket keeps serving
  every other conversation instead of being dropped for all of them. One that arrives mid-attach
  or mid-hydration is remembered and re-attached once that attach ends. While hydrating, frames
  whose `session_id` is the runtime a reconnect replaced (`replayId`) are accepted as this chat's,
  so a replayed `message.complete` or `error` is not dropped by the runtime-id filter.
- A history error is repaired without a reattach, idle or not. `repairHistory` on an attached chat
  calls `fetchHistoryPage` directly: it does not reattach, set hydration, bump the attach/runtime
  generations, write the shared history cache or buffer events. It is single-flight and defers
  while a local send/staging, an older-page load, or a submitted/streaming turn on a chat that is
  not recovering is active. It captures the attach and turn generations, runtime id and base
  page; only a still-valid response may merge the CURRENT rows/cursor and run reply/prompt proof,
  and a stale success or failure is dropped. A send bumps the turn token before asynchronous staging. The reader can also request
  a check. No timeout or REST response certifies that the server is idle.
  While a reply runs, its live rows are kept below the saved rows: the optimistic prompt and any
  steer row go once the page's last user row says the same text, and a live bubble goes once the
  page's last row of that turn is a reply holding all of its text. A stored partial copy identical
  to a kept live bubble is shown once. If the page's last user row is not the live prompt, the page
  describes an earlier turn and every live row stays.
- A terminal that arrives while a history read is loading discards that page and makes at most
  three resume + REST attempts on the same connection, then saved history and recovery are
  published anyway. A REST failure does not revoke a successful runtime resume:
  approvals, clarify cards and Stop stay usable, an idle session stays ready and sendable with a
  separate `historyError` and retry, and activity seen during the failed read keeps it busy.
  `reconnecting` means socket or attach failure only. A sessionless `error` is a gateway-wide
  diagnostic, not this chat's terminal event; a `session.title` refreshes the sidebar even
  during hydration.
- Received assistant text is protected separately: every terminal with text is copied into
  memory, keyed by the persisted row id or a stable event identity (random when neither is
  available), and a seen-reply key prevents replay. If a later saved-history refresh replaces
  the live bubble without proving that row, the text is offered in its own "Received reply not
  confirmed in saved history" details until proof or Dismiss. Confirmation is one-to-one
  across explicit row and legacy text modes, uses the newest stored row as the baseline when
  there is no row proof, and runs against merged saved history and again after an older page
  loads. A local reply bubble id hides its footer while that bubble is displayed; unique UUID
  live ids keep it from hiding another bubble. Only received text is protected this way, not
  nontext tool output. Being outside the loaded window is not proof the row was saved or
  deleted, so a conservative footer can persist until an actual row proves it. Nothing new is
  stored as plaintext beyond the existing pending-prompt record.
- The reducer still tracks `segment`/`segmentStart`/`segmentBase`, so replay cannot slice a
  part's head and a real gap is surfaced and kept when the turn ends. A healthy final settles
  text the reader already has — an interim that sealed it, or a replay — instead of painting it
  twice, and a cumulative final strips an exact raw prefix through the bubble's last tool call
  before settling the rest; a final that stops exactly at that prefix drops the streamed
  post-call draft, since it was never part of the reply. `interrupted` and `partial` finals only
  extend what was shown, never shorten or replace it, and a buffer whose missing tail follows a
  trailing tool row lands below that row instead of growing the commentary above it. A failed
  turn's `text` becomes the error, not a bubble, and `thinking.delta` moves status
  only — it never writes reasoning. An `error` ends the live bubble, so the next turn opens its
  own.
- `prompt.submit` waits up to 1,800,000 ms for its ACK, the backend's own turn ceiling: a slow
  ACK on a busy control lane is a slow turn, not an unconfirmed send. A `message.start` or
  `message.delta` of this chat's submitted turn frees the composer, dismisses the pending record
  and leaves the ACK vestigial, so a lost ACK cannot wedge the chat. Attempts are guarded: a
  stale ACK that times out after a later send has begun is ignored instead of settling that
  send's composer or raising its own unconfirmed banner. Approval/clarify requests for another session
  are declined rather than answered. Activity overrides are dropped on unmount and the
  `session.active_list` poll is skipped in mock mode and while a reconnect is already scheduled.
- `shared/ids.ts` always returns a v4 UUID: `crypto.randomUUID` is SecureContext-only and the
  tailnet is plain http, so it falls back to `getRandomValues` and sets the version bits itself.
- PWA is hand-written: `public/manifest.webmanifest` plus `public/sw.js` (registered in
  production only; network-first for navigations and `/api`, cache-first for `/_nuxt/` and the
  icons). No `@vite-pwa/nuxt` dependency.

Earlier feature-review history (not the slice-1 QA result below): the earlier three rounds
(four reviewers each plus a deep-think pass) are complete. The final MEDIA hard-break boundary
checks and the `Sessions unavailable.` sidebar copy landed after that round cap; the feature
itself is implemented and tested. That note is historical and does not qualify the clean
slice-1 result below.

Historical: the OpenAI chat-completions transport and its AI SDK proxy are gone. Phase-0
findings about `/v1/responses` ignoring `X-Hermes-Session-Id` and `streamText({ headers })`
not reaching the request no longer apply.

### QA loop — slice 1 (gateway/chat state)

Status: **clean within the slice-1 targeted scope** after six rounds. The user extended the
targeted run's cap from three to six, with an early stop when clean. Round 4 verified the prior
post-cap fixes (unique live ids, one-to-one reply proof, older-page proof and explicit unpaired
results). Round 5's full four-reviewer batch found one correctness issue — a false unconfirmed-
submission banner on REST failure while the session was running/queued — fixed in one call path with four
regression tests. Round 6's affected correctness review and deep-think pass were clean: the
validator confirmed running/queued proof across REST failure, unmatched prompts retained, the
ACK guard intact, the outer-failure copy offer intact, no additional findings and no material
findings, so implementation review can stop.

Historical blocked runs: the council's three available members had agreed on the recovery
redesign; Opus was unavailable. The earlier snapshot-merge blockers are structurally gone:
resume no longer supplies transcript text, and recovery only publishes saved history. The
hidden-only rewind and Stop-before-start deadline bugs also have harness regressions.

Accepted limitations, not unresolved findings in this scope:

- Recovery guarantees saved history and terminal TEXT only. Unpersisted partial tokens and
  nontext tool output are not guaranteed after a lost turn.
- The upstream history API cannot tell a queued prompt from a new turn, so a result across that
  boundary stays explicitly `Unpaired result` and the earlier call remains unresolved.
- A legacy reply without row identity is confirmed by exact body only after its stored
  baseline, so a conservative footer can persist rather than infer from a loaded-window miss.

Validation: `pnpm lint`, `pnpm typecheck`, `pnpm test` (189 passing in seventeen files),
`pnpm build`, `git diff --check` and both R6 browser mock checks pass. Race validation is
harness-only; there is no live gateway race reproduction, and the browser checks are mock mode,
not live proof. The reviewed changes use `769bf5d` as their baseline. Scope 2 (server/security) and
scope 3 (UI) are not started and not certified.

### Session data

- **One socket for the app** (`app/composables/useGatewayConnection.ts`): a module-level
  client, connected once, shared by every chat. Switching chats pays only `session.resume`
  (the agent build), not ticket mint + handshake. Subscribers register/unregister handlers and
  reconnect/backoff lives there; a reconnect re-attaches the open chat by itself.
- **History cache + prefetch** (`app/composables/useHistoryCache.ts`): one page per session,
  most recent 12. A cached page paints immediately when a chat opens; `pointerdown`/`focus`
  on a session row warms the page and its route chunk before the click lands. Attaching
  always refetches after `session.resume` (a prefetched page may predate a finished turn);
  a slower, older response never replaces a newer cached page. The fetch times out after 20 s
  into the retryable history error instead of leaving "Loading conversation…" up.
- **Live state**: the gateway (`/api/ws` via `/api/gateway`). Owns execution, history and the
  pending approvals/questions.
- **Session list**: REST `GET /api/sessions` through `server/utils/session-list.ts`, using the
  existing Dashboard cookie client rather than the API-server key. Two queries run in
  parallel per page so the database filters before `LIMIT`:
  `limit=P&offset=N&order=recent&exclude_sources=cron&min_messages=0` for chats (empty
  interactive drafts included) and the same with `source=cron&min_messages=1` for populated
  scheduler runs, where `P` is one shared page size (`SESSION_PAGE_SIZE`,
  `shared/session-page.ts`) used by the client, the route and the sidebar. Results are merged,
  deduped by id, and sorted by recent activity. The gateway's own compression projection
  returns a root's live tip, so the row carries its chain: `_lineage_root_id` and
  `_lineage_ids` (root first, tip last) become `root` and `lineage` on the summary, and a route
  id that matches any of them highlights that row and
  supplies its title (`findSessionRow`, used by the sidebar and the chat page). An older
  gateway omits both fields and rows stay plain. A pin outside the loaded page is read by id
  (`GET /api/sessions/{id}`, four at a time); a pinned chat that
  has since auto-compressed follows `GET /api/sessions/{id}/latest-descendant` to its tip, so
  the pin shows the conversation rather than a sealed root. Every pin id and session-id
  dashboard read goes through `server/utils/session-id.ts`, which rejects `.` and `..` so an
  encoded id cannot make the server read `GET /api/` or a parent path. `GET /api/sessions?offset=N`
  pages both sources; `hasMore` comes from the upstream `total` (a full page when it is
  absent), and a page that returns no rows stops paging. The sidebar's "Load more" appends
  one page per source by id, never twice. The list refetches every loaded page when the window
  regains focus or visibility, at most once per 5 s; a refresh keeps rows that newer activity
  pushed below the refetched window, after it, so a deep list does not shrink, while a final
  page that reports no more makes the window the whole list and drops rows missing from it.
  The session `key` keeps that state shared
  between the sidebar and the chat page. An exact-zero postfilter still drops
  `source === 'cron' && message_count === 0` rows if a payload ignores the filter; an unknown
  count is not coerced to zero. The database `min_messages=1` excludes a literal `NULL` count
  only if the upstream data is corrupt or incomplete (normal writes are numeric). There is no
  scan or `MAXPAGES` loop left. If either query fails the route answers a generic 502 instead
  of returning a partial list, and the sidebar's `Sessions unavailable.` line carries a Retry
  button. History keeps its separate API-server-key endpoint. On the live
  box this returned 79 rows (75 non-cron + 4 cron); three dashboard-only ids still answered
  200 from the history API.
- **History**: REST `GET /api/sessions/[id]/messages`, one 100-row page at a time. Visible rows
  are mapped to user/assistant text plus `reasoning`, and `tool` rows are paired back to the
  assistant call by unresolved `tool_call_id` within the current visible turn; an unpaired
  result gets its own row. The queued-prompt ambiguity is documented under History pagination.
- **Vendored transport**: `third_party/hermes/*` is the unmodified MIT TypeScript from
  NousResearch/hermes-agent at revision `30d8f534f1f02eed9fb116fcb11ae7b9cc9165d8`
  (`scripts/vendor-hermes.mjs` re-copies it). The full generated contract is kept so those files
  need no edits. It is excluded from ESLint and copied verbatim on upgrade. The contract is newer
  than the deployed 0.22.5 gateway, so a field it declares may never arrive. An approval that no
  socket took (`respond()` returns `false`) keeps its card and says so.

### Image previews

- `MarkdownImage.vue` replaces rendered Markdown/`MEDIA:` images that fail to load with
  an accessible filename + “Image unavailable” card, and the same component backs user-message
  thumbnails. Composer thumbnails that cannot be decoded use the same image-off icon while
  retaining their attachment name and remove action. Working images are unchanged; no remote
  image permissions were loosened.
  Run `MEDIA_TEST_URL=http://127.0.0.1:3310 node tests/media-fallback.browser.mjs`
  against a running app for the reply fallback, mobile width and broken/working composer
  thumbnails. The fixture uses mock mode and never sends files to the gateway.
- Assistant `MEDIA:<path>` lines: a Comark `post` AST plugin (`shared/media.ts`, registered with
  `security`, the prop filter and Shiki in `app/components/chat/Comark.ts`) turns a standalone
  local raster line into an `img` node for `/api/media?path=…`. It builds the node directly, so
  a filename cannot become Markdown syntax or an attribute. It accepts CRLF, spaces,
  parentheses and single/double quoted paths; an inline or bold label before or after the line
  is a boundary only on a soft newline or a hard break (`  `, `\`, `<br>`). Only whole
  paragraph lines are considered, so inline fragments stay text; inline, fenced and indented
  code stay literal, and headings, blockquotes and tight list items remain literal.
- `server/api/media.get.ts` forwards to the Dashboard's own `/api/media` with its cookie. The
  exception is a staged upload — a path under this box's `uploads/` staging directory — which
  is read as raw bytes through the dashboard's `/api/files/download` under the same single read
  slot, typed by its checked extension and bounded at 16 MiB. `isImageMediaPath` accepts local
  absolute or `~/` paths ending in png/jpeg/gif/webp/bmp; URLs, SVG, non-image extensions and
  remote paths are refused before any request. The
  dashboard resolves symlinks and enforces its image/screenshots/cache roots plus a 20 MiB
  image cap; the PWA caps the authenticated JSON body at 32 MiB, allows one active read with
  16 queued, and answers the 18th with 429 as deliberate backpressure (a failed read releases
  its slot). Responses are `private, no-store` with `nosniff` and same-origin CORP; credentials
  stay server-side.
- Live HTTP check (no browser test): a real user JPEG returned 200 (48283 bytes), an invalid
  path 400, a path outside the allowed roots 403, and a missing file 404; with the dashboard
  credentials absent, both `/api/sessions` and `/api/media` answered a generic 502 without
  leaking them.

### Host and proxy limits

- One rule, `server/utils/host.ts`, serves both the HTTP guard and the WebSocket upgrade:
  loopback (`localhost`, `127.0.0.1`, `::1`) is always allowed, anything else must be listed in
  `NUXT_ALLOWED_HOSTS` as host or hostname. An empty list therefore means loopback only, which
  is what closes DNS rebinding. It is not access control: the app has no login, so bind to
  loopback and put `tailscale serve` in front.
- `server/middleware/guard.ts` applies it to every request: a declared body over 64 KB is
  refused up front (`/api/upload` allows the base64 envelope of one 16 MiB file), and mutating
  requests must come from a page this server served (same `Origin` rule as the WebSocket
  upgrade). `/api/log` adds 60 requests per IP per minute, `/api/upload` 30 with two uploads in
  flight at a time, and every route that parses JSON reads a capped stream (`readJsonLimited`),
  so a chunked body cannot grow memory past its own limit.
- `/api/gateway` answers an invalid or rate-limited client frame with a JSON-RPC `-32001`
  instead of closing the socket, so one bad request does not cost the event stream. One IP may
  open 120 gateway sockets a minute; several devices behind one NAT and every foregrounding
  phone dialing once fit, a redial storm does not.
  `file.attach` / `image.attach` have their own 60/min per-IP bucket and must name a path under
  this box's staging root — the four-file limit is the composer's, not a per-session server
  counter. `command.dispatch` / `slash.exec` are capped at 30/min and `complete.slash` /
  `complete.path` at 600/min (reads, so refetching a palette is cheap); the completion schemas
  take `text`/`word` plus an optional `session_id` and no `cwd`. Frame caps split by direction: a
  gateway→client frame over 16 MB (by bytes) is dropped, but a dropped response still sends an
  error that settles the call waiting for it, while client→gateway frames keep the 2 MB cap
  because the browser only sends prompts there (attachment bytes go through the upload route).
  `queued` bookkeeping runs in one `finally`, and the
  server-request ownership set is capped at 512 entries.

### History pagination

- `GET /api/sessions/[id]/messages?offset=N` requests exactly one gateway page:
  `limit=100&offset=N&order=latest`, i.e. the newest 100 raw rows, then sorts and maps them by
  row id. It returns `nextOffset` (`offset + 100`) or `null` on a short page, plus `latestId`
  and `oldestId` computed from the raw page before hidden-row filtering and tool folding. A
  page whose `latestId` is below the newest stored row is a rewind: shown rows and the cursor
  follow it even when no visible row is returned. A hidden-only page whose `latestId` still
  reaches the loaded rows is retention, not a rewind. An empty newest page with `latestId: null`
  and `nextOffset: null` remains an authoritative clear: it replaces the shown rows and resets
  paging. That is the same answer as the 404 no-history fallback, so a first-open session and a
  cleared one are indistinguishable by contract. The old full-history loop over the endpoint's
  500-row clamp is gone.
- The client opens the newest page; reaching the actual top requests one older page.
  `HistoryEdge` disarms until the reader leaves the top, so completing a request or
  changing readiness never drains the rest of the history automatically. Short or
  hidden-only pages can be advanced with the "Load older messages" button, which also
  makes unloaded history explicit; a failed page shows "Could not load older messages
  — retry" in its place. `loadOlder` is guarded by the attach generation and the page it
  started from, so a superseded response cannot move a rewound cursor. A reattach's newest
  page (`mergeNewestPage`) keeps the older pages already loaded and the next offset when its
  raw `oldestId` reaches back into rows shown; one that does not (more than a page stored
  meanwhile) starts paging over rather than leave a hole. Both requests build the URL with
  `historyUrl` (encoded session id). Tool results are folded only within visible user
  boundaries by the shared newest/prepend folding and the server mapping. A user row can
  actually be a queued prompt inside the running turn, and the history API does not expose
  enough to disambiguate that from a new turn. **This is not an exact fix across queued
  prompts.** The ambiguous orphan is labelled `Unpaired result` and the earlier call stays
  unresolved; no result is guessed across a user row. An exact fix needs a history contract
  that exposes queued metadata or stable tool UIDs, which is out of scope.
- `ChatTranscript` is a normal-flow list. `MeasuredRow` renders every newly fetched row
  first, records its real height, then replaces settled offscreen content with an equal-height
  spacer. There are no text-height guesses, synthetic total size or absolute row positions.
  Restored Markdown reserves its cached height until ready; pending images, live output and
  focused content stay mounted; a lazy image never loaded does not block parking. Rows
  re-render when their content (compared by value, so a history reload re-renders nothing),
  expansion or the width changes. One shared `IntersectionObserver` (`NearObserver`, 800px
  margin) tells rows when they come near.
  Source text parts and individual expanded activities are separate rows, never one huge turn.
  The browser handles native scroll anchoring, except while an older page lands: browsers
  don't anchor at `scrollTop` 0 (iOS Safari never does), so `ChatTranscript` keeps the first
  visible text/activity row at its offset, with native anchoring off, for a fixed 2 s
  (late Markdown included). Group headers and the history row never carry the position: a
  page cut inside a long tool turn ends on a call, so it joins that turn's first activity
  group and lands under that group's row. A prepend is detected by the first source part, not
  the first row. A turn streaming below doesn't
  move the held row, and reader scrolling picks a new row instead of ending the hold.
  JavaScript follows content growth only while the viewport is at the bottom; only scrolling
  away stops it, not a click or wheel that moves nothing.
  Expansion state is kept outside rows, so unmounting content doesn't collapse its state.
  The old reversed layout and custom DOM-anchor correction are removed. A new page must render
  once before it can shed offscreen DOM.
  `SCROLL_TEST_URL=http://127.0.0.1:3310 node tests/transcript-scroll.browser.mjs` checks measured
  spacers, prepending (also into the first turn and while a turn streams), following after
  input at the live edge and restored expansion using a 200-turn mock transcript. The mock
  older page ends on a call, so it joins the first group: the test asserts that header's DOM
  node is still connected under the same key and now reports more calls.
  A "Working…" row stands in while a turn runs with nothing visibly live.
- Presentation: the workspace is a charcoal surface (`#111`) with a darker sidebar and a
  centred 60rem chat lane. The chat's info button floats at the viewport's top right (0.75rem
  inset; on desktop `top` 0.75rem, `right` 1.5rem), sized by `--chat-info-size` (2.5rem) with
  `--chat-info-clear` (`size + 1.5rem`) in `main.css`. The phone header is a three-column grid
  that reserves the button's width on the right, so the read-only badge never runs under it and
  the title truncates; desktop has no header, so the transcript and the empty/error lane start
  `--chat-info-clear` down. Stored assistant/tool segments with the same role are merged into
  one turn for display (`shared/chat-presentation.ts`) without touching the underlying
  messages, so history and the live reducer stay unchanged. Activity keeps source order: each run
  of thoughts/tools between two texts of a turn is its own group with an expandable summary —
  "Thinking…", "Using <tool>…" while working, otherwise "Used N" with
  distinct tool names and `failed`/`stopped`/`unavailable` counts. A group is named
  `group:<first part key>`, but a group already shown keeps its id while the member it was named
  after is still in the run: `Transcript.vue` hands the previous rows' group ids to the computed,
  so an older page joining the front or the live turn growing never remounts the header. Open
  state is keyed by member part keys, not the header id. Expanded tool/thought rows
  default to one-line previews; native `<details>` opens their full input/result or text, with
  terminal escape codes stripped from tool output.
  Only user turns have a panel: they sit right in a rounded bubble (8px × 12px padding, 18px
  radius). Assistant turns sit left on the page background, aligned with the activity rows,
  with no panel of their own. One copy button sits under the last reply text of each turn —
  a steer row stays inside that turn and does not split it — and is hidden while the text
  streams.
  Text type is 15px/1.5 on the transcript lane; after a user bubble the gap is 12px, after
  assistant text 24px (no panel, so separate replies need the room). Inside a bubble
  Nuxt UI's prose margins are stripped for one rhythm (blocks 8px apart, 16px above a
  heading, list items tight, code and tables 14px), including inside blockquotes and between
  block children of list items, so a reply reads as conversation; code blocks keep Nuxt UI's
  own padding, and a table wider than the bubble scrolls sideways inside it instead of
  stretching the lane.
  The composer shares the lane
  with a rounded field, and the new-chat page centres its composer under the prompt. Typing is
  saved per chat in `localStorage` under `{ text, at }` (the start page under the key `new`, kept
  through the navigation into the new chat and cleared when that chat consumes the handoff) a
  pause after it stops, restored on return, and removed once the text is sent; a prompt over
  100k characters keeps the last saved draft instead of replacing or truncating it, and a draft
  untouched for a week is discarded on the next read (a mount prunes the other stale keys in
  one pass).
  Markdown headings, lists and tables are scaled down inside a bubble so answers read as
  conversation.
- `pnpm test` covers history mapping, raw-bound
  pagination, newest-page merge/retention/rewind, the top-of-history edge and the ambiguous
  queued/orphan tool result (`tests/history.test.ts`, 16 tests; `tests/history-edge.test.ts`,
  2), the gateway transport, reducer, auth and proxy/host policy (`tests/gateway.test.ts`, 20),
  the reducer's settlement rules — an already-shown final, cumulative finals that restate
  pre-tool text, extend-only interrupted/partial buffers, a tail landing below a trailing tool
  row, a failed turn's text as the error, `thinking.delta` kept out of reasoning
  (`tests/gateway-transcript.test.ts`, 21) — steer splitting (`tests/steer.test.ts`, 3), ANSI
  stripping (`tests/ansi.test.ts`, 5), the regression set — UUID fallback without `randomUUID`,
  segment offsets and gap errors, resume segment sealing, activity overrides, empty deltas
  (`tests/regressions.test.ts`, 11),
  clarify progress plus the shared session-id/pin grammar (`tests/clarify.test.ts`), the markdown
  sanitizer run against the real parser (overlay classes, ids, off-origin link forms, same-origin
  routes versus model file paths and a
  Shiki-highlighted fence) plus a MEDIA preview through that same security pipeline
  (`tests/markdown.test.ts`), attachment limits (decoded bytes, names, prompt refs and the proxy
  schema; `tests/attachments.test.ts`), the draft store — timestamps, expiry, over-cap keeps the
  last copy, stale-key pruning and forgetting another page's key (`tests/draft.test.ts`) — and
  the large-paste threshold including
  the attachment byte limit (`tests/large-paste.test.ts`), composer `/`/`@` trigger parsing plus the command RPC
  schemas/read-only list (`tests/composer-triggers.test.ts`, `tests/commands.test.ts`), the
  sidebar contract — filters, dedupe, compression lineage, pin backfill and paging plus the
  refresh merge that keeps rows below its window (17,
  `tests/session-list.test.ts`) plus pin keying, migration and reorder (14,
  `tests/pins.test.ts`) — the image preview parser
  and proxy — marker conversion, code/non-image refusal, data-URL validation,
  oversized-response cancellation and bounded reads with a 429 (`tests/media.test.ts`, 10),
  unconfirmed-send records and their confirmation rules (`tests/pending-prompt.test.ts`), and
  eight `useComposerCommands` tests (`tests/composer-commands.test.ts`). Eleven tests cover the
  chat presentation layer (`tests/chat-presentation.test.ts`), including a group that keeps its
  id while an older page joins its front and distinct ids for several kept groups in one turn.
  `tests/gateway-harness.ts` runs the real chat and connection composables over a scripted
  socket, history stub and storage without Nuxt. `tests/gateway-chat.test.ts` (90) covers cold
  attach, reconnect and reattach, held/shown request ownership, pending-prompt recovery, Stop
  generations, the history timeout, unique live ids, an idle history outage that stays
  sendable/retryable, received-reply proof priority/one-to-one/replay identity, proof after an
  older page, the idle-repair guard set — single-flight, deferred sends/staging/streams,
  stale success/failure rejection, runtime replacement, ACK protection and the no-false-banner
  REST-failure path — plus a lost terminal settled by the idle heartbeat (and its pre-start
  grace), the bounded attach-retry ladder, a per-chat replay gap, the replay-id acceptance during
  hydration, turn-end card clearing that keeps `access`/`network` approvals, a broadcast
  `approval.cancelled` with no ids, and turn frames that settle a lost submit ACK before a
  stale bound lands;
  `tests/gateway-connection.test.ts` (8) covers a socket closing before or
  after open but before the greeting, ladder reset and close-reason isolation, and the busy
  re-probe;
  `tests/server-requests.test.ts` (3) covers ownership classes, claiming/deduping held requests
  and `approval.cancelled` identity.

Dependencies: the first `pnpm install` was refused because nuxt 4.6.3, comark 0.8.0 and
motion-v 2.9.0 were younger than the 14-day gate. Ranges were relaxed instead of adding
exclusions; 928 packages then resolved inside the gate. The AI SDK runtime packages
(`@ai-sdk/openai`, `@ai-sdk/vue`) were removed with the OpenAI transport; `ai` stays for the
`UIMessage` types and part guards (`isTextUIPart`, `isReasoningUIPart`).

## Running it

```bash
pnpm install
pnpm dev --port 3010        # http://127.0.0.1:3010
pnpm build && PORT=3020 node .output/server/index.mjs
```

Both credentials are read server-side only. `.env` is gitignored. The server reads ten names:
`NUXT_HERMES_BASE_URL` (API server), `NUXT_HERMES_API_SERVER_KEY`, `NUXT_HERMES_DASHBOARD_URL`
(Dashboard/Webapp, where `/api/ws` lives; defaults to `http://127.0.0.1:9119`),
`HERMES_DASHBOARD_BASIC_AUTH_USERNAME` / `HERMES_DASHBOARD_BASIC_AUTH_PASSWORD`,
`NUXT_ALLOWED_HOSTS` (empty = loopback only), `NUXT_READONLY` (viewer mode),
`NUXT_LOG_FILE` (default `.data/logs/app.log`), `NUXT_PINS_FILE`
(default `.data/pins.json`) and `NUXT_CHAT_STYLES_FILE` (default `.data/chat-styles.json`).
`.env.example` lists all ten.

Errors are appended to `.data/logs/app.log` as JSON lines (rotated to `app.log.1` at 2 MB):
`ts`, `source`, `message` plus `level`, `status`, `stack`, `path`, `method` where the source
provides them. Sources: `server` (Nitro error hook),
`client` (Vue errorHandler, window error, unhandledrejection → `POST /api/log`), `gateway`
(upstream non-404 failures). Override the path with `NUXT_LOG_FILE`. The WebSocket proxy never
logs upstream error objects: a failed upgrade can embed the one-use ticket URL.

## Review round (gateway migration, historical)

1. **Stop is explicit.** Disconnecting only detaches; the turn keeps running. Stop sends
   `session.interrupt` and the UI waits for the terminal event instead of assuming the ACK
   stopped execution. Verified: `sleep 40` cut short.
2. **Unconfirmed submits are never retried.** After a lost acknowledgement the prompt may have
   run, so the composer keeps the text in `sessionStorage` and the page says the outcome is
   unknown until history or the running turn shows it. No `submission_id` is sent, because the deployed 0.22.5 rejects it as extra input.
3. **Replay cannot double-apply deltas.** `message.delta` carries `turn_id`/`segment`/`offset`;
   the reducer appends only the unseen suffix of a segment, and a gap is surfaced instead of
   silently dropping text.
4. **Tool ids are scoped to their turn.** Provider call ids repeat (`call_0`), so a completion
   only updates the running part inside the current live message.
5. **An unfinished tool is not success.** `message.complete` seals still-running tool rows as
   `interrupted` or `unavailable`, never as completed without a result.
6. **The proxy is not an open tunnel.** Only whitelisted methods reach the gateway, every
   params shape is a strict schema (no `profile` override), the browser must send a matching
   `Origin`, the same Host rule as the HTTP guard applies (loopback, else `NUXT_ALLOWED_HOSTS`;
   empty = loopback only, and it is not access control), payloads and per-IP connect/submit
   rates are capped, and a JSON-RPC response is forwarded only when it answers a server request
   the browser was actually given. In read-only mode those answers are refused too, so a
   viewer cannot approve a tool call. A refused frame is answered with `-32001` and the stream
   stays open; an oversized upstream frame is dropped with an error that settles the waiting
   call.
7. **Credentials stay server-side.** Login cookie and ticket live in the Nitro process; the
   browser only ever sees `/api/gateway`.

Historical (superseded by the gateway transport): the OpenAI `streamText` abort-signal fix and
the AI SDK `onError` mapping. Still true: the sidebar orders by recent activity, empty
scheduler runs are dropped, a failed session list shows `Sessions unavailable.` instead of a
partial list (history has its own retry), the sw no longer precaches `/`.

## Observed, not fixed

- The queued-prompt ambiguity is not fixed: a result whose `tool_call_id` follows a user row
  that may be a queued prompt inside the running turn is rendered as `Unpaired result`, and the
  earlier call stays unresolved. Exact folding needs history metadata for queued prompts or
  stable tool UIDs (out of scope). A page boundary alone no longer splits a call from its
  result: the newest-page and older-page merges fold it back.
- Loaded history is never dropped: offscreen rows become measured spacers (`MeasuredRow`),
  but every loaded page keeps its rows. The `content-visibility: auto` idea from the
  Rendering decision is not implemented.
- A cold attach rebuilds the agent (about 10 s here); the composer stays disabled until
  `session.resume` and the history read land, with the "Loading conversation…" overlay on an
  empty transcript.

References:
- <https://hermes-agent.nousresearch.com/docs/developer-guide/gateway-local-sessions>
- <https://hermes-agent.nousresearch.com/docs/developer-guide/programmatic-integration>
- <https://hermes-agent.nousresearch.com/docs/user-guide/features/api-server>
