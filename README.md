# hermes-pwa

A personal, phone-first web client for Hermes Agent: Nuxt 4 + Nuxt UI chat components, installed as a PWA, talking to the self-hosted gateway over Tailscale.

It speaks Hermes Desktop's canonical JSON-RPC (`/api/ws`) through a server-side proxy, so a phone can open and continue the same conversations as the CLI, TUI and Desktop, with live tool rows, approvals and clarification questions.

Why this and not the existing clients: the official desktop/webapp renderer is React+Electron and cannot be reused in a native shell; the community Android clients are large and janky or not MIT. A web client gets native streaming, CSS-level control of the look, instant updates, and no APK pipeline.

Scope is one user: me. Private repo, no multi-tenancy, no store distribution.

See `docs/plan.md` for decisions, phases and the open questions.
