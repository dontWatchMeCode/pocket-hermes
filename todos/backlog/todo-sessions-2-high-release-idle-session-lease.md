---
id: 2
section: sessions
status: todo
severity: high
---

# Chats opened here can't be resumed in the Hermes webapp

## Problem

Opening a chat in the Hermes webapp (or Desktop) after it was opened in this app fails with
`Resume failed: runtime_coordination_required`.

Upstream bug: [NousResearch/hermes-agent#148450](https://github.com/NousResearch/hermes-agent/issues/148450)
(open; reproduced on 0.22.6–0.23.1). Attaching a session makes the dashboard process take a lease in
`runtime/active_sessions.json`. The WS orphan reap (20 s grace) never releases it while the
dashboard pid is alive, so other surfaces see the session as active until the dashboard restarts.

We make it worse: `session.create` (`app/pages/index.vue:67`) and `session.resume`
(`app/composables/useGatewayChat.ts:396`) pass `close_on_disconnect: false` on purpose (a turn
survives a phone sleep or socket drop), and nothing ever releases a chat when you leave it:
`server/utils/gateway-policy.ts` allows neither `session.close` nor `session.detach`. Every chat
opened in this app stays held.

Workaround today: restart the dashboard process (releases every lease at once).

## Plan

- [ ] Confirm against the live gateway (0.22.5) that `session.close` on an idle session drops its
      lease entry and that the webapp can resume it right after. Also check `session.detach`
      (needs `subscription_id`) as the gentler option; prefer it if it releases the lease.
- [ ] Allow the chosen method in `server/utils/gateway-policy.ts` (strict schema, session ref only)
      and add it to `MUTATION_METHODS` if it counts as one.
- [ ] In `useGatewayChat`, release the previous session when the chat route changes or the
      component unmounts, only while no turn is running (no streaming part, no running tool, no
      pending approval/clarify). A running turn keeps the attach so it can finish.
- [ ] Release on `pagehide` too (best effort); a killed app/tab still leaks until upstream fixes it.
- [ ] Re-opening a released chat must resume cleanly (a fresh `session.resume`, no stale runtime id).
- [ ] Tests: policy accepts/rejects the new frame (`tests/gateway.test.ts`); harness covers
      release-on-leave when idle and no release while a turn runs (`tests/gateway-chat.test.ts`).
- [ ] Note the lease behaviour in `docs/plan.md`. Revisit once upstream PR #152402 (refuse
      resume only while a turn runs) is deployed; drop the workaround if it is then redundant.
