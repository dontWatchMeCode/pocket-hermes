# AGENTS.md

Rules that bind every session in this folder.

## Package age

- Every dependency resolves through pnpm with `minimumReleaseAge: 20160` (14 days, in minutes), set in `pnpm-workspace.yaml`. This is the whole point of the setting: a version published less than two weeks ago must not install.
- Do not add `minimumReleaseAgeExclude` entries. A package that cannot satisfy the 14-day rule waits, or gets dropped.
- `pnpm-lock.yaml` is committed. Upgrades go through `pnpm up --latest` and land as their own commit so the age gate is visible in CI output.

## Lint and format

- `pnpm lint` (ESLint 10 via `@nuxt/eslint`, plus the Tailwind class checker) must pass before a commit. `pnpm lint:fix` applies the formatting.
- ESLint's stylistic layer *is* the formatter here — there is no Prettier, so the two can never disagree. Do not hand-format against it.
- `pnpm typecheck` (`nuxt typecheck`) must pass before a commit that touches `.ts`/`.vue`.

## Models

- Default is `deepseek-v4.1-flash` for the main loop and for children: `delegation.model` is deliberately empty so subagents inherit the parent. ~90% of work runs on it.
- The key's allowlist is exactly three ids: `deepseek-v4.1-flash`, `glm-5.3-flash`, `muse-spark-1.3-contributor`. Anything else returns HTTP 403 "Model access is disabled" — that is the allowance working, not a broken key. Do not debug it.
- Second opinion only, not by default: `glm-5.3-flash` for validating findings (qa-loop reviewer pass), `muse-spark-1.3-contributor` as a tie-breaker. A review or a diff read uses deepseek unless a second opinion is explicitly wanted; switch `delegation.model` for that run and set it back to empty after.

## Sync

- Remote is `https://github.com/dontWatchMeCode/pocket-hermes`, branch `main`. Push after every completed step, not at the end of a session.
- Commit messages: `area: what changed`, imperative, no emoji.

## Secrets

- The Hermes gateway key lives in `.env` (gitignored) and is read only by the Nitro proxy route. It must never reach the browser bundle, a commit, or a log line.
