# AGENTS.md

Rules that bind every session in this folder.

## Package age

- Every dependency resolves through pnpm with `minimumReleaseAge: 20160` (14 days, in minutes), set in `pnpm-workspace.yaml`. This is the whole point of the setting: a version published less than two weeks ago must not install.
- Do not add `minimumReleaseAgeExclude` entries. A package that cannot satisfy the 14-day rule waits, or gets dropped.
- `pnpm-lock.yaml` is committed. Upgrades go through `pnpm up --latest` and land as their own commit so the age gate is visible in CI output.

## Lint and format

- `pnpm lint` (ESLint 10 via `@nuxt/eslint`) and `pnpm format:check` (Prettier 3, `eslint-config-prettier` so the two never disagree) must both pass before a commit.
- `pnpm typecheck` (`nuxt typecheck`) must pass before a commit that touches `.ts`/`.vue`.
- Prettier config is the only formatting opinion in the repo; do not hand-format around it.

## Sync

- Remote is `http://gitea:3000/agents/hermes-pwa.git`, branch `main`. Push after every completed step, not at the end of a session.
- Commit messages: `area: what changed`, imperative, no emoji.

## Secrets

- The Hermes gateway key lives in `.env` (gitignored) and is read only by the Nitro proxy route. It must never reach the browser bundle, a commit, or a log line.
