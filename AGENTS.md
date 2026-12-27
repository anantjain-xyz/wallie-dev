# Repository Guidelines

## Purpose

This repo is the implementation target for Wallie at `wallie.dev`.

## Architecture Direction

Build for:

- Next.js App Router on Vercel
- Supabase Auth
- Supabase Postgres + RLS
- Supabase Realtime
- Supabase Storage

Use Vercel route handlers for privileged and third-party integrations.

## Commands

```bash
pnpm check:fast                 # validation contract + migration hygiene + format + lint + typecheck + privileged imports + trusted prompts + module layering + knip
pnpm check:deps                 # module layering (dependency-cruiser) against the known-violations baseline
pnpm check                      # check:fast + test + check:cloudflare — pre-PR gate; no DB tests or route budgets
pnpm check:changed              # fast gates + related tests on files changed vs origin/main; also the pre-push hook (LEFTHOOK=0 skips)
pnpm check:cloudflare           # native runtime types + workerd tests + Wrangler build
pnpm build && pnpm check:route-budgets  # production build + route bundle ceilings
pnpm check:tla                  # TLA+ session lifecycle model (needs Java 17+, ~3 min); not in check/check:fast
pnpm test path/to/file.test.ts  # run a single test file
pnpm test -t "name of test"     # run tests matching a name
pnpm test:watch                 # Vitest watch mode
pnpm lint                       # ESLint, zero warnings allowed
pnpm typecheck                  # tsc --noEmit, with an 8 GB heap limit
pnpm check:migrations           # offline migration naming/uniqueness/immutability/ordering vs origin/main + squawk on new migrations
pnpm db:migration:new <name>    # create supabase/migrations/<next version>_<name>.sql
pnpm dev                        # Next.js dev server (localhost:3000)
pnpm worker                     # background worker daemon (required for jobs to progress)
supabase start                  # local Postgres/Auth/Realtime/Storage via Docker
supabase db reset               # re-apply migrations + seed
# These need a running local stack (`supabase start`, Docker):
pnpm check:db-tests             # pgTAP suite; pass supabase/tests/<name>.sql files to narrow it, --shard n/2 for one CI shard, or --lanes 4 to run in parallel
pnpm check:continuity           # checkpoint continuity + worker recovery proof
pnpm db:types                   # regenerate src/lib/supabase/database.types.ts
pnpm db:types:check             # fail on generated-type drift without rewriting
pnpm db:snapshot --out <file>   # deterministic catalog snapshot (schema, grants, policies, reference rows); diff two to prove equivalence
pnpm db:squash <commit>         # regenerate the baseline from the local database (see docs/architecture/database-and-rls.md)
```

Required PR checks on `main` are `lint-and-format` (`check:fast`, split over two parallel jobs), `test` (Vitest), `cloudflare-worker` (`check:cloudflare`), `route-budgets` (production build + route ceilings), and `database-tests` (aggregates the two pgTAP `database-test-shard` jobs and `database-checks` — type drift, TLA+ fence, continuity — each on its own disposable local Supabase). Other environment-dependent verification still requires its local service or credentials; see `docs/development/verification.md`.

Every PR is reviewed automatically by Codex or Greptile, whichever is turned on for the repository when the PR opens. A reviewer's approval counts only for the commit it reviewed, and it is not an owner review: a PR that touches a path in `.github/CODEOWNERS` (route ceilings, the privileged admin allowlist and its boundary config, trusted prompt sources) also needs the repository owner's explicit approval. The `land-pr` skill has the details for each reviewer, including how to confirm which commit an approval covers.

`docs/architecture/tla/SessionLifecycle.tla` models the session/job/run RPCs; re-run TLC after changing them with `pnpm check:tla` (needs Java 17+; downloads a SHA-256-pinned `tla2tools.jar` into `.wallie/tla/`, about 3 minutes on 4 cores). It runs the must-fail `SessionLifecycleMustFail.cfg`, which must report a `NoReviewWhileGenerating` violation so the model cannot pass vacuously, then the shipped `SessionLifecycle.cfg`. The non-required `TLA+ Model Check` workflow (`.github/workflows/tla.yml`) runs both on PRs and main pushes that touch `supabase/migrations/**`, `docs/architecture/tla/**`, or `scripts/tla/**`. See `docs/architecture/tla/README.md`.

Running the app end-to-end needs two terminals: `pnpm dev` and `pnpm worker`. Without the worker, sessions stay stuck in `in_progress`.

## Architecture

Wallie turns Linear issues into **sessions** that move through a user-configurable **pipeline** of **stages**, each producing a versioned markdown **artifact** that a human approves or rejects from the dashboard. See the README for the full walkthrough; the essentials:

**Stages are data, not code.** Each stage is a row in `pipeline_stages` (slug, position, prompt template, approver list). Nothing in code distinguishes one stage from another — a single generic runner drives all of them. New workspaces are seeded with `plan → build`, but workspaces can edit, add, remove, or reorder stages. Sessions are pinned to a pipeline ID at create time. Sessions with `execute_pinned_definition` run the stages of their immutable `factory_definition_revisions` row, so later edits do not affect them. Other (legacy or provenance-only) sessions read the shared live `pipeline_stages` rows, so edits can change their prompts or ordering.

**The core loop:** a job is enqueued (one active job per session) → the worker claims a ready job through `claim_next_agent_job` → `processPipelineJob()` captures that job/attempt and calls `start_session_job_attempt` to claim the eligible session and run atomically, renders the stage's prompt template against session context, spins up the configured sandbox with the workspace's GitHub repo, runs the configured agent CLI, saves a private incremental source checkpoint and immutable publication intent, and verifies an exact retained remote ref before `adopt_session_checkpoint_publication` atomically accepts the checkpoint/artifact, completes the exact run/job, and flips the session to `awaiting_review`; leased maintenance recovers interrupted publication within the original deadline and separately synchronizes its PR → approval calls the `approve_session_stage` RPC with the displayed stage/artifact/version to record the decision, advance by position, and enqueue the next job/run in one transaction (a final approval instead queues a squash merge of the reviewed PR head in `session_pr_merge_requests`, which `drainSessionPrMerges()` performs from worker/Cloudflare maintenance); rejection goes through `followUpSessionCommand()` → `submit_session_follow_up_once`, whose `reject_session_stage` transition saves feedback and re-runs the same stage with `{{attempt.feedback}}` injected.

**Four layers:** the Supabase schema defines the nouns; `src/lib/pipeline/` is the verb engine; `src/app/api/` is the edge (ingest + ack); `src/worker/` drains the queue. Everything else is UI glue or integration plumbing.

**Hub files** (read these first):

- `src/lib/pipeline/processor.ts` — generic stage runner (`processPipelineJob()`); re-exports `handleApproval`
- `src/lib/pipeline/approval.ts` — approval handler (`approve_session_stage` RPC)
- `src/lib/sessions/follow-up-command.ts` — rejection/follow-up command (`submit_session_follow_up_once` → `reject_session_stage`)
- `src/lib/pipeline/stages.ts` — pipeline/stage loaders, prior-artifact map for prompts
- `src/app/api/sessions/[sessionId]/phase-action/route.ts` — in-app approve/reject endpoint
- `src/lib/wallie/service.ts` — job enqueue, dedupe keys, run lifecycle
- `src/worker/index.ts` — daemon entry (heartbeat, poll loop, stall detector, reconciler, sandbox reaper)

## Key Conventions

- **Multi-tenancy via RLS.** Every row is scoped to `workspace_id`; Supabase RLS enforces isolation. Three client flavors in `src/lib/supabase/`: `admin.ts` (service role, bypasses RLS — only the worker runtimes and the exact modules in `scripts/privileged-admin-allowlist.ts`; `import "server-only"` does not qualify, and `pnpm check:privileged-imports` fails new or stale entries, so add one only after confirming the RLS client cannot do the work), `server.ts` (RLS, user session), `browser.ts` (anon). `database.types.ts` is auto-generated — don't hand-edit.
- **Migrations are forward-only.** `20260422000000_init.sql` is the baseline (tables, RLS, triggers, RPCs), generated by `pnpm db:squash` from the 398 migrations it replaced in December 2026 (their history is in git; see `docs/architecture/database-and-rls.md`). Add new migrations rather than editing it; a later migration that redefines a baseline function wins. Create migrations with `pnpm db:migration:new <name>`; `check:migrations` enforces valid unique timestamps, byte-identical base-branch migrations (no edits, deletes, or renames), and new versions after the base's latest. It also runs squawk (`.squawk.toml`) on new migrations: start with `set lock_timeout`, and waive a finding only with `-- squawk-ignore <rule>` directly under a comment that says why.
- **Env vars are Zod-validated** in `src/env/` (`client.ts`, `server.ts`, `deploy.ts`). Add new env vars to the schema there and to `.env.example`.
- **Workspace secrets live in the DB, not env.** Linear keys, workspace secrets, and sandbox provider connections are entered in Workspace → Integrations, and personal agent credentials in Settings → Provider access; all are stored AES-256-GCM encrypted (`src/lib/secrets/crypto.ts`).
- **Tests are colocated** as `src/**/*.test.ts` (Vitest, node environment, globals enabled). `@/` aliases `src/`; the `server-only` package is stubbed via `test/server-only-stub.ts`. Set `WALLIE_SANDBOX_IMPL=fake` to use the in-process sandbox fake (`src/lib/sandbox/`).
- **Prompt trust boundaries are typed.** The production `runStage()` path classifies control text with `trustedPromptValue()` and session/feedback/artifact data with `untrustedPromptValue()` before passing them to `renderStagePrompt()`. When extending prompts, add an explicit source classification, preserve the typed value through the rendering API, and cross into a renderer string only with `verifyPromptBoundary()`; never pass a raw string across the prompt boundary. `pnpm check:trusted-prompts` restricts each trusted source to the modules mapped in `scripts/trusted-prompt-sources.config.ts` and requires literal or const values unless an expression is allowlisted there with a reason.
- **Concurrency uses separate guards.** Queue claims, session generation claims, artifact publication, and stage approvals each enforce their own expected state. Rejection uses `reject_session_stage`, which serializes with approval via the session row lock; preserve and test every boundary when changing transitions.
- **Execution budgets are versioned per session.** `execution_policy_revisions` pin repair/elapsed/token/spend limits at session creation. Postgres reserves repairs and records exhaustion under the existing session → job → run locks; the processor applies elapsed deadlines and exact-attempt usage accounting. Unknown usage is `unavailable`, never zero. See `docs/architecture/execution-budgets.md`.
- **Validation plans belong to runs.** Wallie supplies an attempt-specific plan path outside the checkout and freezes the plan in `session_validation_plans` before execution. Do not create or update `.wallie/validation-evidence.json`; it is obsolete. Evidence remains bound to the exact commit and validation tree. See `docs/architecture/validation-evidence.md`.
- **Module layering is enforced** by `pnpm check:deps` (dependency-cruiser; part of `check:fast`). Rules:
  - `lib-not-to-upper-layers`: `src/lib` must not import `src/features`, `src/components`, `src/app`, or `src/worker`.
  - `features-components-not-to-app`: `src/features` and `src/components` must not import `src/app`.
  - `no-circular`: no runtime import cycles (cycles through a type-only import are allowed).
  - `sdk-adapters-only`: `e2b`, `@daytona/sdk`, `@vercel/sandbox`, and `@cursor/sdk` are imported only from their adapters (`src/lib/sandbox/{e2b,daytona,vercel}.ts`, `src/lib/vercel-sandbox/`, `src/lib/cursor/`).
  - `no-dev-dependencies-at-runtime`: `src` and `cloudflare` import only packages in `dependencies` at run time, because the container images install production dependencies only; a dev-only or undeclared package fails. Tests and `*.fixtures.ts(x)` are exempt.
  - `worker-no-next`: nothing the worker daemon (`src/worker/index.ts`) loads at runtime may import `next/*`.
  - `cloudflare-no-node-only`: nothing `cloudflare/index.ts` loads at runtime may import `fs` or `child_process`.

  The first five rules live in `.dependency-cruiser.mjs`; the two runtime reachability rules live in `.dependency-cruiser-runtime.mjs` and must stay at zero violations. `.dependency-cruiser-known-violations.json` freezes pre-existing violations of the first five. That baseline must only shrink: fix a new violation instead of adding it. After fixing baselined violations, run `pnpm deps:baseline`, which removes fixed entries and never adds new ones.

## Claude Code Cloud Sessions

The cloud container is restored from a snapshot: nothing is running when a session starts, and the snapshot can be older than the checkout. A `SessionStart` hook (`.claude/hooks/session-start.mjs`) refreshes `origin/main` and reinstalls dependencies when `pnpm-lock.yaml` changed.

- **Docker is installed but not running.** Do not conclude that database, pgTAP or continuity checks are unavailable. Start the daemon, then the same trimmed stack CI uses (about 75 s cold):

  ```bash
  (setsid nohup dockerd > /tmp/dockerd.log 2>&1 &); until docker info > /dev/null 2>&1; do sleep 1; done
  supabase start --exclude studio,edge-runtime,logflare,vector,supavisor
  ```

  After a container resume Docker restarts the old containers; if `supabase start` answers `… is not ready: starting`, run it again.

- **Look at UI changes.** `src/app/dev/*` is a fixture gallery (`/dev/settings`, `/dev/statuses`, `/dev/ui-primitives`, …) that renders real components with no sign-in or database. Use the `ui-proof` skill to capture before/after screenshots, show them to the user, and add them to the PR. Extend a fixture instead of writing a throwaway route. `pnpm exec playwright test` cannot launch its pinned Chromium in the container.
- **Iterate with `pnpm check:changed`; run `pnpm check:fast` once before the PR.** A cold `check:fast` takes several minutes: give it a 10-minute timeout or run it in the background rather than letting the default 2-minute limit cut it off.
- **One heavy command at a time.** Every shell and subagent shares one memory limit; parallel `tsc`, ESLint, Vitest or `next build` runs are killed (exit 137).
- **Run `rm -rf .next` before `pnpm typecheck`** after `pnpm dev` or `pnpm build`. `tsconfig.json` includes `.next/types`, and stale route types fail the check.
- **Keep scratch files out of the checkout.** Use the session scratchpad or the git-ignored `.wallie/`. Give each parallel subagent its own git worktree outside the repository (`pnpm install --frozen-lockfile --offline` there takes seconds) so the lead checkout stays clean for the stop checks.
- **Skills** in `.claude/skills/`: `ui-proof` (screenshots), `land-pr` (pre-push checks, waiting for CI and the Codex or Greptile review without polling, merging), `diagnose-session` (why a deployed session, job or run failed, from database rows).

## Coordination Rules

- You are not alone in the codebase.
- Stay within your ownership boundary.
- Do not overwrite unrelated work.
- Coordinate via PR descriptions when making cross-cutting changes.
- Use the existing `anantjain-xyz/wallie-dev` repository for GitHub smoke tests. Create uniquely scoped test refs and target a test base branch, preserving `main`, repository settings, and unrelated refs/PRs. Do not create per-run repositories or delete existing repositories/test history without explicit user authorization.

## Working Norms

- Prefer small, reviewable commits.
- Prefer direct and typed data contracts.
- Keep DB naming stable once feature agents begin.
- Treat schema, auth, GitHub, secrets, and Wallie orchestration as separate domains.

## Glossary

- **Session** — top-level entity representing one end-to-end Wallie workflow. Replaces the legacy "issue" framing. `approved` is not always final: a Linear Rework status intentionally re-runs an unarchived approved session (see `docs/architecture/pipeline-worker-lifecycle.md`).
- **Pipeline** — an ordered, workspace-owned list of stages. Sessions are pinned to a pipeline at create time.
- **Stage** — a row in `pipeline_stages` (slug, position, name, prompt template, approver list). User-configurable; new workspaces are seeded with `plan → build`. The legacy term "phase" survives in column names like `phase_status`.
- **Artifact** — versioned markdown output per stage. Stored in `session_artifacts`, keyed on `(session_id, stage_slug, version)`.
- **Run** — one agent execution within a stage. A rejected artifact triggers a new run of the same stage.
- **Factory** — a workspace-owned scope (`src/lib/factory-*`, `src/features/factory-*`) with a versioned **definition**: drafts compile and publish to immutable `factory_definition_revisions`; the highest activation selects the active revision.
- **Pinned execution** — admission pins a session to the active revision; with `execute_pinned_definition` it runs that revision's compiled stages. See `docs/architecture/factory-definition-records.md`, the other `docs/architecture/factory-*.md` contracts, and the task map in `docs/README.md`.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
