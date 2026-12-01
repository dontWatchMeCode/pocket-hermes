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
   the header only displays the model reported by `session.info`.

## Status (after the three-round review loop)

The client now speaks Hermes Desktop's canonical JSON-RPC over `/api/ws`, through a Nitro
WebSocket proxy at `/api/gateway`.

What is implemented and verified against the live gateway (Hermes 0.22.5):

- `session.create` (new chat, idempotency key) and `session.resume` for stored sessions,
  including a CLI-created (`source: local`) conversation.
- `prompt.submit` streaming: `message.start`, `thinking.delta`, `message.delta`
  (`turn_id`/`segment`/`offset`), `tool.start`, `tool.complete`, `message.complete`,
  `session.info`, `session.title`.
- `session.interrupt` as the only Stop. Closing the browser socket detaches; it does not cancel.
- The sidebar marks busy sessions with a spinner (white, indenting the title while it shows) and
  pending questions with an amber dot. Source: `session.active_list`, polled every 2.5 s, keyed by
  `session_key`, with the attached session's own status written straight from its event stream so
  short phases show immediately; the event stream only covers the attached session.
- `?mock=1` on any chat opens the mock transcript (`app/utils/mock-chat.ts`): fixtures for
  markdown, code, reasoning, completed/failed/interrupted tools, approval and clarify cards, plus
  a "Simulate working" toggle that drives the composer and the sidebar spinner without a gateway
  turn. The flask button beside the model name toggles it; opening it suspends the shared socket
  (no dialing, heartbeat or reconnect), skips the sessions fetch and the activity poll, and
  closing it — by the button, the back button or a fresh URL — re-arms all three.
- Attachments: the paperclip, a paste or a drop queues up to four files (16 MiB each) as chips
  with an image thumbnail, size and a remove button. Bytes stay in the browser until send; Nitro
  then stages the file under the dashboard's managed root (`/api/files/upload-stream`, cookie
  session — the dashboard surface disables the browser upload route), and the gateway's
  `file.attach` / `image.attach` turns that path into the reference prepended to the prompt. The
  client never names a path: the proxy accepts only a path under this box's staging directory
  (`…/uploads/pwa-<uuid>-…`), and the upload route checks the decoded byte size (16 MiB) rather
  than the character count. Read-only refuses the upload and both attach methods. Staged files
  stay under the gateway's `uploads/` because a path attach references them in place; a definite
  attach failure discards its copy, and staging files older than a week (or beyond 300) are
  swept — so a transcript older than that may reference a removed staging file. Removing an
  already-attached image detaches it first, and the chip stays if that fails. A turn may carry
  files and no text (the transcript lists their names), and in `?mock=1` the chips are shown
  with no upload or attach traffic.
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
  chat once the resume snapshot is applied, not merely on attach.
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
  small prop filter that drops `as`, `style`, `srcset` and `poster`.
- Sidebar search: the button beside "New chat" becomes a focused input; typing filters by title.
  Pins live on the server (`NUXT_PINS_FILE`, default `.data/pins.json`): hover a row, click the
  pin, and it moves to a "Pinned" section above the date groups in every browser.
  `POST /api/pins {id, pinned}` toggles one id — a serialised read-modify-write with a unique
  temp file per save and a 2 KB body cap, so a stale browser cannot drop another client's pins;
  a corrupt file is renamed to `.corrupt` rather than overwritten.
- `NUXT_READONLY=true` is a viewer for design work: the proxy refuses `prompt.submit`,
  `session.create`, `session.interrupt`, `clarify.lock`, command execution
  (`command.dispatch`/`slash.exec`; `/` and `@` completions still resolve), every
  approval/answer frame and pin writes; the composer/Stop/answer controls and the paperclip are
  disabled, and the sidebar shows a read-only badge.
  Reads, live events and mock mode still work.
- A dropped socket fades the transcript and floats a status bar (`max-width: 450px`) above the
  composer with the real error — close code and reason included — and a Reconnect button; the
  bar grows in height, never in width. It appears only after a first successful attach
  (only a real socket close raises it, not a chat switch or history load), and while attached the same error is
  printed above the prompts. `?mock=1` has a "Simulate disconnect" toggle for the same state.
- Approval and clarify prompts arrive as server→client JSON-RPC requests and are answered
  inline (`respond` for approvals, `clarify.lock` with `question_id` for questions). A batch
  shows one question at a time and ignores a second answer while one is in flight; questions
  already locked elsewhere (replayed `answers`) stay hidden, and a request replayed during
  resume is accepted and then pruned to the attached session (`shared/clarify.ts`).
- Reconnect uses Desktop's vendored client: heartbeat, `session.events.since` replay and
  server-request replay. `submission_id` is not sent, because 0.22.5 rejects it as extra input;
  an unconfirmed submit is surfaced as uncertain — an attachments-only turn shows the banner
  too, with no draft to copy — and never retried automatically. The `sessionStorage` record
  (`shared/pending-prompt.ts`) holds the shown text, the transport prompt and the newest stored
  row id at send time; it is dropped on the `prompt.submit` ACK, and otherwise kept across
  reloads until a later send succeeds or the reader uses "Copy to draft" or "Dismiss". After a
  reload the banner waits for attach: a user row stored after the send (matching the transport
  prompt, or containing the typed text since Hermes rewrites @-refs and images) or a
  running/queued prompt equal to it confirms it; an attach failure keeps offering the text. An
  attach that lands while a send still waits for its ACK leaves the record to that ACK. The backoff
  ladder resets only after a socket stayed open long enough (`isStableOpen`, 5 s), so an
  accept-then-close proxy cannot turn into a redial storm, and a dial that reports both `error`
  and `closed` counts as one step.
- `attached` (this session resumed) gates sending, the composer and the pending-prompt handoff.
  A generation bump releases the attach latch and a connect that lands mid-attach is queued for
  one more run, so a chat cannot wedge on a stale attach. A refused send puts the text back in
  the composer with the picked files; a definitive JSON-RPC refusal drops the optimistic row
  instead of claiming the turn is unconfirmed. The pending prompt is `{ id, text }` and is
  consumed only by its own chat.
- Frames that arrive while the history snapshot is rebuilt are buffered and applied in order
  afterwards; the buffer is reset at snapshot time. A running turn is rebuilt by
  `resumeTurn`: Hermes stores the turn's user row at submit and each finished assistant row as
  it goes, while `inflight.assistant` accumulates every delta since the turn began, so the
  stored prompt is not added again and stored segments after it are cut from the snapshot text.
  A buffered `tool.start` for a call the turn already stored, or a `message.complete` whose
  text the stored final row already shows, adds nothing. The part rebuilt from the snapshot is
  remembered (`resumedPart`): a final text that continues it replaces it and the deltas after
  it, unless a tool ended that segment first. The reducer tracks
  `segment`/`segmentStart`/`segmentBase`, so replay cannot slice a part's head and a real gap is
  surfaced and kept when the turn ends.
- `prompt.submit` waits at most 20 s for its ACK. Approval/clarify requests for another session
  are declined rather than answered. Activity overrides are dropped on unmount and the
  `session.active_list` poll is skipped in mock mode and while a reconnect is already scheduled.
- `shared/ids.ts` always returns a v4 UUID: `crypto.randomUUID` is SecureContext-only and the
  tailnet is plain http, so it falls back to `getRandomValues` and sets the version bits itself.
- PWA is hand-written: `public/manifest.webmanifest` plus `public/sw.js` (registered in
  production only; network-first for navigations and `/api`, cache-first for `/_nuxt/` and the
  icons). No `@vite-pwa/nuxt` dependency.

Review state: three rounds (four reviewers each plus a deep-think pass) are complete. The final
MEDIA hard-break boundary checks and the `Sessions unavailable.` sidebar copy landed after the
round cap, so that last change still awaits independent review; the feature itself is
implemented and tested.

Historical: the OpenAI chat-completions transport and its AI SDK proxy are gone. Phase-0
findings about `/v1/responses` ignoring `X-Hermes-Session-Id` and `streamText({ headers })`
not reaching the request no longer apply.

### Session data

- **One socket for the app** (`app/composables/useGatewayConnection.ts`): a module-level
  client, connected once, shared by every chat. Switching chats pays only `session.resume`
  (the agent build), not ticket mint + handshake. Subscribers register/unregister handlers and
  reconnect/backoff lives there; a reconnect re-attaches the open chat by itself.
- **History cache + prefetch** (`app/composables/useHistoryCache.ts`): one page per session,
  most recent 12. A cached page paints immediately when a chat opens; `pointerdown`/`focus`
  on a session row warms the page and its route chunk before the click lands. Attaching
  always refetches after `session.resume` (a prefetched page may predate a finished turn);
  a slower, older response never replaces a newer cached page.
- **Live state**: the gateway (`/api/ws` via `/api/gateway`). Owns execution, history and the
  pending approvals/questions.
- **Session list**: REST `GET /api/sessions` through `server/utils/session-list.ts`, using the
  existing Dashboard cookie client rather than the API-server key. Two constant queries run in
  parallel so the database filters before `LIMIT`:
  `limit=100&order=recent&exclude_sources=cron&min_messages=0` for chats (empty interactive
  drafts included) and `limit=100&order=recent&source=cron&min_messages=1` for populated
  scheduler runs. Results are merged, deduped by id (pins are backfilled onto both lists), and
  sorted by recent activity, so up to 100 per category plus backfilled pins are returned and
  old chats can no longer be pushed out by cron noise. An exact-zero postfilter still drops
  `source === 'cron' && message_count === 0` rows if a payload ignores the filter; an unknown
  count is not coerced to zero. The database `min_messages=1` excludes a literal `NULL` count
  only if the upstream data is corrupt or incomplete (normal writes are numeric). There is no
  offset pagination, scan or `MAXPAGES` loop left. If either query fails the route answers a
  generic 502 instead of returning a partial list. History keeps its separate API-server-key
  endpoint. On the live box this returned 79 rows (75 non-cron + 4 cron); three dashboard-only
  ids still answered 200 from the history API.
- **History**: REST `GET /api/sessions/[id]/messages`, one 100-row page at a time. Visible rows
  are mapped to user/assistant text plus `reasoning`, and `tool` rows are paired back to the
  assistant call by unresolved `tool_call_id`.
- **Vendored transport**: `third_party/hermes/*` is the unmodified MIT TypeScript from
  NousResearch/hermes-agent at revision `40618183853d47d96d65331bf86241b518837017`
  (`scripts/vendor-hermes.mjs` re-copies it). The full generated contract is kept so those files
  need no edits. It is excluded from ESLint and copied verbatim on upgrade.

### Image previews

- `MarkdownImage.vue` replaces rendered Markdown/`MEDIA:` images that fail to load with
  an accessible filename + “Image unavailable” card. Composer thumbnails that cannot be
  decoded use the same image-off icon while retaining their attachment name and remove
  action. Working images are unchanged; no remote image permissions were loosened.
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
- `server/api/media.get.ts` forwards only to the Dashboard's own `/api/media` with its cookie.
  `isImageMediaPath` accepts local absolute or `~/` paths ending in png/jpeg/gif/webp/bmp;
  URLs, SVG, non-image extensions and remote paths are refused before any request. The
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
  instead of closing the socket, so one bad request does not cost the event stream.
  `file.attach` / `image.attach` have their own 60/min per-IP bucket and must name a path under
  this box's staging root — the four-file limit is the composer's, not a per-session server
  counter. `command.dispatch` / `slash.exec` are capped at 30/min and `complete.slash` /
  `complete.path` at 600/min (reads, so refetching a palette is cheap); the completion schemas
  take `text`/`word` plus an optional `session_id` and no `cwd`. Upstream frames over 2 MB (by
  bytes) are dropped, but a dropped response still sends
  an error that settles the call waiting for it. `queued` bookkeeping runs in one `finally`, and the
  server-request ownership set is capped at 512 entries.

### History pagination

- `GET /api/sessions/[id]/messages?offset=N` requests exactly one gateway page:
  `limit=100&offset=N&order=latest`, i.e. the newest 100 raw rows, then sorts and maps them by
  row id. It returns `nextOffset` (`offset + 100`) or `null` on a short page, plus `latestId`
  to exclude post-open turns if newer rows shift offsets. The old full-history loop over the
  endpoint's 500-row clamp is gone.
- The client opens the newest page; reaching the actual top requests one older page.
  `HistoryEdge` disarms until the reader leaves the top, so completing a request or
  changing readiness never drains the rest of the history automatically. Short or
  hidden-only pages can be advanced with the "Load older messages" button, which also
  makes unloaded history explicit; a failed page shows "Could not load older messages
  — retry" in its place. An older page folds the orphan result at its newer neighbour's head
  back into its own tool call (`prependPage`).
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
  page cut inside a long tool turn joins that turn's group row and lands under it. A prepend
  is detected by the first source part, not the first row. A turn streaming below doesn't
  move the held row, and reader scrolling picks a new row instead of ending the hold.
  JavaScript follows content growth only while the viewport is at the bottom; only scrolling
  away stops it, not a click or wheel that moves nothing.
  Expansion state is kept outside rows, so unmounting content doesn't collapse its state.
  The old reversed layout and custom DOM-anchor correction are removed. A new page must render
  once before it can shed offscreen DOM.
  `SCROLL_TEST_URL=http://127.0.0.1:3310 node tests/transcript-scroll.browser.mjs` checks measured
  spacers, prepending (also into the first turn and while a turn streams), following after
  input at the live edge and restored expansion using a 200-turn mock transcript.
  A "Working…" row stands in while a turn runs with nothing visibly live.
- Presentation: the workspace is a charcoal surface (`#111`) with a darker sidebar and a
  centred 60rem chat lane. Stored assistant/tool segments with the same role are merged into
  one turn for display (`shared/chat-presentation.ts`) without touching the underlying
  messages, so history and the live reducer stay unchanged. Each turn has an expandable
  activity summary — "Thinking…", "Using <tool>…" while working, otherwise "Used N" with
  distinct tool names and `failed`/`stopped`/`unavailable` counts. Expanded tool/thought rows
  default to one-line previews; native `<details>` opens their full input/result or text.
  Source text parts render in rounded bubbles; user turns sit right, assistant turns left.
  The composer shares the lane
  with a rounded field, and the new-chat page centres its composer under the prompt.
  Markdown headings, lists and tables are scaled down inside a bubble so answers read as
  conversation.
- `pnpm test` runs 102 Node built-in tests in fourteen files: history mapping/pagination
  (`tests/history.test.ts`), the gateway transport, reducer, auth and proxy/host policy
  (`tests/gateway.test.ts`), the regression set — UUID fallback without `randomUUID`,
  segment offsets and gap errors, resume-snapshot sealing, activity overrides, empty deltas
  (`tests/regressions.test.ts`), clarify progress plus the shared session-id/pin grammar
  (`tests/clarify.test.ts`), the markdown sanitizer run against the real parser plus a MEDIA
  preview through that same security pipeline (`tests/markdown.test.ts`), attachment limits
  (including decoded-byte and name checks), prompt refs and the proxy attachment schema
  (`tests/attachments.test.ts`), composer `/`/`@` trigger parsing plus the command RPC
  schemas/read-only list (`tests/composer-triggers.test.ts`, `tests/commands.test.ts`), the
  sidebar DB-filter/dedupe contract (`tests/session-list.test.ts`, 4 tests), and the image
  preview parser and proxy — marker conversion (CRLF, parentheses, spaces, quoted paths, hard
  breaks), code/non-image refusal, data-URL validation, oversized-response cancellation and
  bounded reads with a 429 (`tests/media.test.ts`, 10 tests), unconfirmed-send records and
  their confirmation rules (`tests/pending-prompt.test.ts`). Seven tests drive the real
  `useComposerCommands` composable over a stubbed transport: retained-but-disabled rows during
  a same-token refresh, refusal of stale acceptance/movement, selection preservation, closing
  during a refresh, kind changes, an empty refresh not reissuing the request, an older
  response not replacing newer rows, and a failure clearing rows without autonomous retry
  (`tests/composer-commands.test.ts`), and the chat presentation layer — one turn from
  consecutive assistant segments, collapsed activity counts/names/status, and live
  "Thinking…"/"Using …" summaries (`tests/chat-presentation.test.ts`, 3 tests).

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

Both credentials are read server-side only. `.env` is gitignored. The server reads nine names:
`NUXT_HERMES_BASE_URL` (API server), `NUXT_HERMES_API_SERVER_KEY`, `NUXT_HERMES_DASHBOARD_URL`
(Dashboard/Webapp, where `/api/ws` lives; defaults to `http://127.0.0.1:9119`),
`HERMES_DASHBOARD_BASIC_AUTH_USERNAME` / `HERMES_DASHBOARD_BASIC_AUTH_PASSWORD`,
`NUXT_ALLOWED_HOSTS` (empty = loopback only), `NUXT_READONLY` (viewer mode),
`NUXT_LOG_FILE` (default `.data/logs/app.log`) and `NUXT_PINS_FILE`
(default `.data/pins.json`). `.env.example` lists all nine.

Errors are appended to `.data/logs/app.log` as JSON lines (rotated to `app.log.1` at 2 MB):
`ts`, `source`, `message` plus `level`, `status`, `stack`, `path`, `method` where the source
provides them. Sources: `server` (Nitro error hook),
`client` (Vue errorHandler, window error, unhandledrejection → `POST /api/log`), `gateway`
(upstream non-404 failures). Override the path with `NUXT_LOG_FILE`. The WebSocket proxy never
logs upstream error objects: a failed upgrade can embed the one-use ticket URL.

## Review round (gateway migration)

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

- A page boundary can split a tool call from its result: the result is then rendered as its own
  row and the call row stays `unavailable` (a result row whose `tool_call_id` has no matching
  call row on the same page). Worth revisiting if it bites.
- Loaded history is never dropped: offscreen rows become measured spacers (`MeasuredRow`),
  but every loaded page keeps its rows. The `content-visibility: auto` idea from the
  Rendering decision is not implemented.
- A cold attach rebuilds the agent (about 10 s here); the composer stays disabled with a
  "Connecting to gateway…" banner until `session.resume` returns.

References:
- <https://hermes-agent.nousresearch.com/docs/developer-guide/gateway-local-sessions>
- <https://hermes-agent.nousresearch.com/docs/developer-guide/programmatic-integration>
- <https://hermes-agent.nousresearch.com/docs/user-guide/features/api-server>
