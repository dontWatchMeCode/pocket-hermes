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
| Transport | Nitro route proxies `/api/chat` to Hermes `/v1/chat/completions` with `streamText` from `@ai-sdk/openai` pointed at `baseURL: HERMES_URL/v1` | Client keeps the stock AI SDK UI protocol, so the template's chat components work untouched; the gateway key stays server-side | Yes, swap the route |
| Session identity | Send `X-Hermes-Session-Id` from the proxy so threads continue server-side in `state.db` and show up in TUI/dashboard | Sessions then exist once, on the box, not per-client | Yes |
| Auth | Tailscale only; no login screen in v1. `<meta name="robots">` noindex, no public route | Single user, already behind a private tailnet | Yes, add `nuxt-auth-utils` later |
| Hosting | `nuxt build`, SSR on Node, own port, `tailscale serve` in front; PWA manifest + service worker | Needs a server for the proxy and the key; static-only would expose the key | No (key is the constraint) |
| Rendering | Markdown split into settled blocks + live tail; `content-visibility: auto` on old messages | Re-parsing the whole message per token is the flicker in every client I rejected | Yes |

## v1 scope

1. Send a message, stream the answer, stop mid-stream.
2. Session list from Hermes (`GET /api/sessions`), open/resume, new session.
3. Markdown + code highlighting, copy button, scroll-to-bottom affordance.
4. Image attachment in (inline images are supported by `/v1/chat/completions`).
5. PWA: installable, standalone window, offline shell, network-first for `/api`.

## Non-goals v1

Voice, push notifications, background runs, file uploads (unsupported by the API), multi-user,
profile switching, artifacts/files browser.

## Phases

| # | Phase | Deliverable | Est. |
|---|---|---|---|
| 0 | Probe | curl evidence for: streaming shape, `X-Hermes-Session-Id` continuity, approval/clarify reachability, session list shape | 2h |
| 1 | Skeleton | template forked, stripped, `pnpm lint/typecheck` green, dev server up against the gateway | 4h |
| 2 | Chat | streaming, stop, markdown, code copy | 1d |
| 3 | Sessions | list, resume, new, titles | 0.5d |
| 4 | Approvals | tool rows + approval/clarify prompts (see open question 1) | 1d |
| 5 | PWA + polish | manifest, SW, safe-area, keyboard, scroll anchoring, dark theme | 1d |

## Open questions (each has a probe, none has an answer yet)

1. **Approvals.** `/v1/chat/completions` streams tool progress as text and cannot answer a prompt.
   The Runs API (`POST /v1/runs`, `GET /v1/runs/{id}/events`, `POST /v1/runs/{id}/approval`,
   `POST /v1/runs/{id}/clarify`) can. If approvals work over `/v1/runs`, phase 4 switches the
   transport for approval-requiring turns only; if they do not, approvals are desktop-only and
   this client is read-only while a run waits.
2. **Session continuity.** Docs say a Chat Completions request with `X-Hermes-Session-Id` takes
   history from the session. Probe: two calls, same id, second one asks "what did I just say".
3. **`@vite-pwa/nuxt` on Nuxt 4.6** — confirm the module's Nuxt 4 support and its release age
   before adding it (repo rule: 14 days).
4. **Streaming protocol details** — whether the gateway emits the tool-progress frames as
   `delta.content` (text) or as unknown chunks the AI SDK transport drops silently. Probe with
   `curl -N`.

## Status (updated on top of bce1b8a)

Phase 0 done. Probes answered: `/v1/chat/completions` streams OpenAI chunks with
`delta.content`; `X-Hermes-Session-Id` does continue server-side history (verified by
recalling a codeword two turns later); `/v1/runs` exists and emits typed SSE
(`message.delta`, `run.completed`), so approvals are reachable there in phase 4.

Two findings that changed the implementation:

1. **The AI SDK OpenAI provider defaults to `/v1/responses`, not `/v1/chat/completions`.**
   On the responses path the gateway ignores `X-Hermes-Session-Id` and mints its own
   session id every turn, so transcripts were never found again. `hermes.chat('hermes-agent')`
   pins the chat-completions path; this is load-bearing, not style.
2. **`streamText({ headers })` and the provider's own `headers` option did not reach the
   request.** Session identity is injected by wrapping the provider's `fetch`.

Phases 1, 1b, 2, 3 and 5 are implemented and verified in a real browser: stream, stop,
markdown, session list, history reload after a full page load, PWA shell + service worker
(registered in production builds only). Phase 4 (approvals) is not started.

### History pagination (current behavior — supersedes the full-history loop below)

- `GET /api/sessions/[id]/messages?offset=N` requests exactly one gateway page:
  `limit=100&offset=N&order=latest`, i.e. the newest 100 raw rows, then drops hidden/tool
  rows and sorts by row id. It returns `nextOffset` (`offset + 100`) or `null` on a short
  page, plus `latestId` to exclude post-open turns if newer rows shift offsets.
  The 500-row clamp is no longer worked around by looping.
- The client opens the newest page, then loads older pages on scroll-up (`scrollTop < 160`)
  and through a "Load older messages" button; after a failure the button reads
  "Could not load older messages — retry". Prepending keeps the message being read in place
  by applying the height delta, with `overflow-anchor: none` during the swap.
- Mount scrolls once: `UChatMessages`' initial scroll-to-bottom is disabled
  (`:should-scroll-to-bottom="false"`) and the transcript is positioned
  (`scrollTop = scrollHeight`) after the markdown Suspense boundary resolves and before
  it is revealed (`invisible` until `historyReady`). History fetches are client-only to
  keep the server and hydration loading states consistent.
  A `ResizeObserver` follows the bottom until the user scrolls up, covering
  markdown/highlighting that settles after the first DOM update. Older content uses native
  scroll anchoring.
- `pnpm test` runs two Node built-in tests over `historyPage` (`tests/history.test.ts`):
  filtering/sorting that keeps `internal_notification` rows, and pagination counting raw
  rows even when a page contains no visible messages.

Dependencies: the first `pnpm install` was refused because nuxt 4.6.3, comark 0.8.0 and
motion-v 2.9.0 were younger than the 14-day gate. Ranges were relaxed instead of adding
exclusions; 928 packages then resolved inside the gate.

## Running it

```bash
pnpm install
pnpm dev --port 3010        # http://127.0.0.1:3010
pnpm build && PORT=3020 NUXT_HERMES_BASE_URL=http://127.0.0.1:8642 \
  NUXT_HERMES_API_SERVER_KEY=... node .output/server/index.mjs
```

The key is read server-side only (`runtimeConfig.hermesApiServerKey`); `.env` is gitignored
and `.env.example` carries the two variable names.

Errors are appended to `.data/logs/app.log` as JSON lines (rotated to `app.log.1` at 2 MB):
`{"ts","level","source","message","stack","path","method"}`. Sources: `server` (Nitro error hook),
`client` (Vue errorHandler, window error, unhandledrejection → `POST /api/log`), `gateway`
(upstream non-404 failures), `chat` (a turn that failed mid-stream). Override the path with
`NUXT_LOG_FILE`.

## Review round (qa-loop, 4 reviewers + glm validator)

Findings that survived validation and are now fixed:

1. **Stop was cosmetic.** `streamText` had no `abortSignal`, so closing the browser socket left
   the run alive on the gateway and the "stopped" answer reappeared in full on reload. Now an
   `AbortController` is bound to `event.node.res` close and passed to `streamText`. Verified:
   a 60-number answer cut at 30 and persisted truncated; a normal turn still completes.
2. **History silently truncated at 500 rows** (historical — **superseded** by the pagination
   section above). The original fix had `messages.get.ts` walk `offset` until a short page
   arrived and order by row id; a 636-row session then returned 61 usable messages instead of
   46. That full-history loop is gone: the endpoint now reads one latest-first 100-row page
   and returns `nextOffset`.
3. **`last_activity_at` does not exist** — the gateway returns `last_active`, so the sidebar
   ordered by creation time. Fixed, and the interface now says which field is real.
4. **Every failure read "An error occurred."** — the AI SDK default `onError`. Now mapped to the
   real message and logged server-side.
5. **A failed history fetch rendered as "New conversation"**, and a failed session list as
   "No sessions yet". Both now surface an error with a retry.
6. **Machine rows leaked into the transcript**: `hidden` and `async_delegation_complete` rows are
   dropped (but `internal_notification` is kept — real user prompts carry it).
7. Guards: Host allowlist (`NUXT_ALLOWED_HOSTS`, empty = any), 2 MB body cap and 20 requests/min
   on `/api/chat`, session ids restricted to `^[A-Za-z0-9_-]{1,128}$`, standard security headers.
   Upstream URLs no longer travel to the browser in error payloads.
8. Service worker no longer precaches `/` (it embedded session titles in Cache Storage); the shell
   is cached on first navigation instead. Template residue removed (`striptags`, `date-fns`,
   `motion-v`, `@vueuse/core`, dead vite/nitro flags).

Rejected by the validator: duplicate `theme-color`/`viewport` metas (Unhead dedupes; SSR output has
one of each). Deferred: `display_kind` tool rows and approvals (phase 4). Two Node built-in
history tests now exist (`pnpm test`); the reviewers' other listed tests are not written.

## Observed, not fixed

`.data/logs/app.log` contains two `chat` schema-validation errors from one `web_search` turn:
Hermes emits non-OpenAI progress payloads (`{"tool":"web_search","label":…,"status":"running"}`
and `{"tool":"web_search","toolCallId":…,"status":"completed"}`) that the AI SDK OpenAI chunk
schema rejects because neither `choices` nor `error` is present. Not fixed.

Reference: <https://hermes-agent.nousresearch.com/docs/user-guide/features/api-server>
