# Verification

Verification should match the claim being made. A focused unit test proves a
function; it does not prove the worker is deployed, a browser journey works, or
RLS isolates two workspaces.

## Canonical validation profiles

The repository owns two validation profiles:

```bash
pnpm check:fast
pnpm check
```

The fast profile runs:

```text
verify:validation → check:migrations → format:check → lint → typecheck → check:privileged-imports → check:trusted-prompts → check:deps → check:unused
```

The full profile runs `check:fast`, the complete Node Vitest suite, and
`check:cloudflare` (native runtime types, workerd tests, and a Wrangler dry build).
Before review, run `pnpm check`, the repository-owned full pre-PR gate.

Pull-request CI runs the `pnpm check:fast` commands in two jobs gated by `lint-and-format`,
`pnpm test` split across five `test-shard` jobs gated by the `test` job, and
`pnpm check:cloudflare` in the `cloudflare-worker` job. Together these cover the
full `pnpm check` profile without repeating fast validation. A separate CI job builds the production
app and enforces route budgets; production builds and route-budget checks are
not part of either canonical profile.

## Change-scoped check

`pnpm check:changed` runs the fast gates on what differs from the merge-base
with `origin/main`: committed, staged, unstaged, and untracked files. It is the
quickest first signal while iterating, not a substitute for either profile.

```bash
pnpm check:changed              # working tree vs origin/main
pnpm check:changed --list       # print the plan and exit
pnpm check:changed --committed  # commits only (what the pre-push hook checks)
pnpm check:changed --no-tests   # skip related Vitest tests
pnpm check:changed --db         # also run changed pgTAP files (needs supabase start)
pnpm check:changed --base <ref> # compare against another ref
```

It runs, three at a time, and reports every failure in one pass:

- `verify:validation` and `check:migrations` (repository-wide, about 1 s each);
- Prettier and ESLint (`--cache`) on the changed files, or on everything when
  the lint configuration, a `tsconfig.json`, the root `package.json` or the
  lockfile changed, or more than 300 files changed;
- `tsc --noEmit`, reusing the incremental `tsconfig.tsbuildinfo` that
  `pnpm typecheck` also writes, when TypeScript files or dependencies changed;
- `typecheck:cloudflare` when `cloudflare/`, `src/worker/`, `src/env/`, or
  `wrangler.jsonc` changed;
- `check:privileged-imports`, `check:trusted-prompts`, `check:deps`, and
  `check:unused` (knip) when code changed;
- `vitest related --run` on the changed code files.

It prints reminders for checks it cannot scope: the full suite after test
configuration or dependency changes, the DB lane after `supabase/` changes, and
`check:tla` after migration changes. Measured on 4 cores with a warm
`tsconfig.tsbuildinfo`, a one-file diff takes about 15 s with `--no-tests`, and
20–50 s with related tests, depending on how many test files import the change
(19 files for a shared contracts module). A change to a widely imported module
can select hundreds of test files and take minutes; use `--no-tests` while
iterating and let CI run the suite. The first run in a fresh checkout pays a
cold `tsc` pass (about 75 s alone).

### Pre-push hook

`pnpm install` installs a [lefthook](https://lefthook.dev) `pre-push` hook
(`lefthook.yml`) through the `prepare` script, except when `CI` is set. The hook
runs `pnpm check:changed --committed` and blocks the push when it fails. The file
list comes from the pushed commits, but the checks read the working tree, so
stash or commit unrelated edits first. Git hands hooks `GIT_DIR` (and sometimes
`GIT_INDEX_FILE`), which would send tests' git fixture commands in temp
directories to this repository; `check:changed` and the Vitest setup file
`test/git-environment-isolation.ts` clear them (see
`src/lib/verification/git-environment.ts`). To opt out:

- one push: `LEFTHOOK=0 git push` (or `git push --no-verify`);
- this clone: `pnpm exec lefthook uninstall`;
- personal overrides: a git-ignored `lefthook-local.yml`.

CI remains the gate; the hook only saves a CI round trip.

### Claude Code project hooks

`.claude/settings.json` registers hooks for Claude Code sessions in this
repository. Their rules live in `.claude/hooks/guards.mjs` and are tested by
`src/lib/verification/agent-hooks.test.ts`.

| Event                     | What it does                                                                                                                                                                                                                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SessionStart`            | In Claude Code cloud sessions only (`CLAUDE_CODE_REMOTE=true`): fetches the base branch, which a restored container snapshot leaves stale, and runs `pnpm install --frozen-lockfile` when `package.json`, `pnpm-lock.yaml` or `pnpm-workspace.yaml` changed since the last install |
| `PreToolUse` (file edits) | Denies edits to `src/lib/supabase/database.types.ts`, `pnpm-lock.yaml`, `.codex/environments/*`, and migrations that already exist on the base branch                                                                                                                              |
| `PreToolUse` (Bash)       | Denies `git … --no-verify`, plain force pushes (`--force-with-lease` is allowed), pushes to `main`, `git reset --hard`, `git clean -f`, `pkill -f`, and `gh repo create/delete`                                                                                                    |
| `PostToolUse` (edits)     | Formats the edited file with Prettier and returns ESLint errors to the agent; reminds about the DB lane after SQL edits                                                                                                                                                            |
| `Stop`                    | Runs `pnpm check:changed` and returns failures to the agent. Skips an unchanged tree that already passed, a second consecutive stop, and runs while another checkout of the repository holds the check lock (so parallel agents do not stack type checks on one machine)           |

Every hook fails open: missing `node`, `pnpm`, `node_modules`, git, or base
branch means no decision. Opt out in your git-ignored
`.claude/settings.local.json` with `"env": { "WALLIE_AGENT_HOOKS": "0" }` (all
hooks), `"WALLIE_AGENT_STOP_CHECK": "0"` (only the `Stop` check) or
`"WALLIE_AGENT_SESSION_START": "0"` (only the `SessionStart` refresh). Wallie's own
Claude Code runner starts the CLI with `--bare`, which skips project hooks, so
product runs are unaffected. Other agent tools rely on the pre-push hook and CI.

`.claude/skills/` holds the project skills Claude Code loads: `ui-proof`
(screenshots of fixture routes through `capture.mjs`), `land-pr`, and
`diagnose-session`. `.agents/skills/` is for other agent tools; Claude Code
does not read it.

## Unused code

`pnpm check:unused` runs [knip](https://knip.dev) with `knip.jsonc`. It fails
on unused files, dependencies, binaries, and exports, and on duplicate exports.
It runs in `check:fast` because it takes about 5–10 s on 4 cores, against
minutes for lint and types.

- Entry points come from knip's Next.js, Vitest, Playwright, ESLint, and
  Wrangler plugins, plus the `entry` list in `knip.jsonc` (scripts, release
  harnesses, Cloudflare tests, the factory client package, and the Claude Code
  hooks).
- Exports used only inside their own module are not reported
  (`ignoreExportsUsedInFile`); exporting them is harmless to importers.
- `ignoreIssues` freezes the known exceptions: generated files and intentional
  aliases. Fix new findings rather than adding to it. Remove an unused export,
  or delete the code; if something is used only by tests, say so in its JSDoc
  and point to the production twin.
- The default mode counts test imports as uses, so it does not catch
  test-only exports. `pnpm exec knip --production` reports those, but it needs
  production entry tagging before it can gate.

## CI scope

The `Lint and Format` and `Test` workflows run these jobs on pull requests and
main pushes:

| Job                         | Coverage                                                                |
| --------------------------- | ----------------------------------------------------------------------- |
| `formatting-and-lint`       | The `pnpm check:fast` commands up to ESLint, each as its own step       |
| `types-and-boundaries`      | The rest of `pnpm check:fast`, from the typecheck on, one step each     |
| `lint-and-format`           | Passes only when both jobs above succeeded; runs no checks itself       |
| `test-shard (n/5)`          | One fifth of the Vitest suite each, via `pnpm test --shard=n/5`         |
| `test`                      | Passes only when every `test-shard` job succeeded; runs no tests itself |
| `cloudflare-worker`         | Native runtime types, workerd tests, and Wrangler build                 |
| `route-budgets`             | Production Next.js build and route bundle ceilings                      |
| `database-test-shard (n/2)` | Half of the pgTAP suite each, over four copies of the database          |
| `database-checks`           | Type drift, TLA+ fence, and continuity fixtures on disposable Supabase  |
| `database-tests`            | Passes only when every database shard and `database-checks` succeeded   |

- `formatting-and-lint` and `types-and-boundaries` run at the same time. Together
  they run each `check:fast` command as a separate step, in the same order as the
  package script. Each step runs after a successful install
  even when an earlier step failed, so one CI round reports every fast-check
  failure. The validation contract keeps these steps identical to `check:fast`.
  On pull requests Prettier and TypeScript start from a cache that main saved and
  check only what changed since. Main restores nothing, so every main run checks
  everything from scratch.
  `formatting-and-lint` checks out full history so `check:migrations` can compare
  `supabase/migrations` with the merge-base of the base branch; in CI an
  unresolvable base fails the check instead of skipping it.
- The unit suite runs as a five-shard matrix with `fail-fast: false`, so every
  shard reports its failures. The `test` job uses `if: always()` and fails
  unless `needs.test-shard.result` is `success`; failed, cancelled, or skipped
  shards therefore never produce a passing `test` check. Reproduce one shard
  locally with `pnpm test --shard=1/5`.
- The database jobs follow the same pattern: two `database-test-shard` jobs
  and `database-checks`, each on its own disposable Supabase, gated by the
  required `database-tests` job.
- Both workflows, and `E2E`, use concurrency groups. A new push to a pull
  request cancels that pull request's superseded run. Main pushes share one
  group per workflow: the running run always finishes, and only the newest
  waiting commit runs next. After a burst of merges, some main commits therefore
  have no result of their own.
  - A cancelled check on a main commit normally means a newer commit replaced it
    while it waited, not that the commit failed. The newer run tests the merged
    code of both. GitHub does not guarantee the order of pushes made seconds
    apart, so after a burst check that the newest commit has a result.
  - When a main run is red, look through every commit since the last green run of
    that workflow, not only the commit it ran on. To test a replaced commit by
    itself, re-run its workflow once no newer main run is waiting; a re-run joins
    the same group and would replace that newer run.
- `browser-screenshot-runtime` and `e2e-fixtures` install the system packages
  Chromium needs from a cache for each runner image and Playwright version. They
  contact the Ubuntu mirror only when that cache is missing or fails to install.

- Deployment target: Vercel web, hosted Supabase, and native Cloudflare orchestration configured in `wrangler.jsonc`. Native qualification and live provider checks are described in [Cloudflare worker](../deployment/cloudflare-worker.md).
- Local Supabase tests protect application database behavior used by hosted Supabase; keep them in CI.
- Retired checks: six AWS infrastructure workflows, AWS web/worker container qualification, and upstream self-hosted Supabase qualification. Their infrastructure, scripts, and local verification commands remain available for an explicitly resumed AWS effort.
- `Lint and Format` retains fast validation; `Test` runs Vitest directly instead of repeating `check:fast` through `pnpm check`.
- The `main` ruleset requires `lint-and-format`, `test`, `route-budgets`, `database-tests`, and `cloudflare-worker`. Do not rename these jobs or give them a `name:`. The `formatting-and-lint`, `types-and-boundaries`, `test-shard`, `database-test-shard`, and `database-checks` jobs are not required checks themselves, and neither is `browser-screenshot-runtime`, which verifies browser evidence capture with Chromium and FFmpeg.

The [signed-in runtime benchmark](../performance/authenticated-runtime.md) has a separate, path-scoped CI job. It uses a production build and disposable Supabase to gate response size and correctness, and records HTTP timing without enforcing latency thresholds.

## Verification lanes

| Lane                       | Command                                           | What it proves                                                                                                                                         | What it does not prove                                            |
| -------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Focused unit or contract   | `pnpm test path/to/file.test.ts`                  | The selected Vitest file in the Node test environment                                                                                                  | Unrelated tests, formatting, types, browser behavior              |
| Focused behavior           | `pnpm test -t "name"`                             | Tests matching one title                                                                                                                               | That the intended file was the only match                         |
| Migration hygiene          | `pnpm check:migrations`                           | Valid, unique migration versions; base migrations unchanged; new ones sort last; squawk finds no unexplained lock or compatibility hazards in new ones | That migrations apply or behave correctly                         |
| Formatting                 | `pnpm format:check`                               | Tracked and nonignored files match Prettier                                                                                                            | Types or behavior                                                 |
| Static analysis            | `pnpm lint`                                       | ESLint and repository custom rules pass with zero warnings                                                                                             | TypeScript or runtime behavior                                    |
| Types                      | `pnpm typecheck`                                  | TypeScript compiles with no emit                                                                                                                       | Database runtime compatibility                                    |
| Module layering            | `pnpm check:deps`                                 | No new layering, cycle, SDK-adapter, dev-only or undeclared package, or worker-runtime import violations beyond baseline                               | That the baselined violations are fixed                           |
| Unit suite                 | `pnpm test`                                       | All colocated Vitest tests pass                                                                                                                        | A real browser, worker, provider, or hosted database              |
| Canonical fast profile     | `pnpm check:fast`                                 | Contract, migrations, format, lint, types, privileged imports, trusted prompts, layering, and knip pass                                                | Unit tests, production build, route budgets, E2E                  |
| Native worker profile      | `pnpm check:cloudflare`                           | Native types, simulated workerd execution, and Wrangler build pass                                                                                     | Live sandbox/agent parity or deployed configuration               |
| Canonical full profile     | `pnpm check`                                      | Fast validation, unit tests, and the native worker profile pass together                                                                               | Web production build, route budgets, E2E, live integrations       |
| Production route budget    | `pnpm build && pnpm check:route-budgets`          | Next production build succeeds and committed route ceilings hold                                                                                       | Interaction latency or user-perceived behavior                    |
| Authenticated bundle check | `pnpm build && pnpm analyze:authenticated-bundle` | Selected authenticated chunks omit the script's prohibited bundle markers                                                                              | A general dependency audit or runtime correctness                 |
| Local schema reset         | `supabase db reset`                               | The full migration chain and seed apply to a clean local stack                                                                                         | Upgrade compatibility from an older deployed schema               |
| SQL test suite             | `pnpm check:db-tests`                             | The checked-in pgTAP tests pass against local Supabase                                                                                                 | Complete RLS/RPC coverage beyond the checked-in assertions        |
| Generated-types comparison | `pnpm db:types:check` / `pnpm check:types-drift`  | Actual local schema projection exactly matches committed types without rewriting the file                                                              | RLS behavior or unapplied migrations                              |
| Generated types            | `pnpm db:types` followed by a clean diff          | Applied local schema projects to the committed TypeScript types                                                                                        | RLS behavior for multiple identities                              |
| TLA+ model check           | `pnpm check:tla`                                  | The session lifecycle model holds its invariants and still reaches the race its must-fail configuration replays                                        | That the model matches the SQL; it transcribes RPC guards by hand |
| TLA+ drift fence           | `pnpm check:tla-fence`                            | The SQL functions the model transcribes are unchanged since the manifest was last regenerated                                                          | That the model is still right after a reviewed change             |

## Lint and compiler strictness

`pnpm lint` also enforces repository discipline rules:

- Production code in the directories listed by `tsconfig.typed-lint.json` (the
  worker and the pipeline, session, sandbox, agent-runner and Wallie service
  modules) is linted with type information. There, promises must be handled
  (`no-floating-promises`, `no-misused-promises`, `await-thenable`), only errors
  are thrown or rejected, switches over unions are exhaustive, and deprecated
  APIs fail. The program is deliberately narrow: type-aware linting of all of
  `src/lib` and `src/app/api` roughly doubles `pnpm lint` time.
- `wallie-supabase/no-ignored-query-error` (all of `src` and `cloudflare`):
  supabase-js resolves failures as `{ error }`, so an awaited query, RPC, or
  Storage call must check `error` or chain `.throwOnError()`. Mark deliberate
  fire-and-forget cleanup with a preceding `// best-effort: <reason>` comment.
- `wallie-discipline/no-direct-env-access`: read environment variables through
  the Zod schemas in `src/env/` and list them in `.env.example`;
  `src/env/env-example.invariants.test.ts` checks the list.
- `wallie-discipline/intentional-bare-catch` (`src/worker`, `src/lib/pipeline`,
  `cloudflare`): a `catch {` that drops the error needs an
  `// intentional: <reason>` comment.
- `preserve-caught-error`: a new error thrown from a `catch` carries `cause`,
  unless an inline disable explains why (for example, credential-bearing Git
  errors).

Files that predated a rule are listed per rule in
`eslint-rules/frozen-violations.mjs`. Remove a file once it is fixed; never add
one. `src/verifiers/frozen-lint-violations.test.ts` fails on missing or fixed
entries. `src/verifiers/rpc-pgtap-coverage.test.ts` likewise requires every
newly called RPC to be named in a `supabase/tests/*.sql` file.

`tsconfig.json` adds `noImplicitReturns`, `noFallthroughCasesInSwitch`, and
`noImplicitOverride` to `strict`.

`pnpm db:types` rewrites a generated file. Run it only against the intended
local Supabase schema and inspect the diff.

`pnpm db:types:check` (`pnpm check:types-drift`) invokes the Supabase CLI against
local services and compares its output with the committed generated file. It
fails on drift, invalid output, or unavailable services; Git history and the
latest migration's timestamp do not affect the result. Apply the intended
migration chain first. This environment-dependent check runs in the database CI
job before SQL tests and is not part of `check:fast`.

The Test workflow runs the database checks on every pull request and main push.
Each database job installs a pinned Supabase CLI and starts its own disposable
local services with migrations and seed data. Two `database-test-shard` jobs
each run `pnpm check:db-tests --shard n/2 --lanes 4`; `database-checks` verifies
`pnpm db:types:check` and `pnpm check:tla-fence`, then runs the continuity
fixtures. The required `database-tests` job passes only when all of them
succeeded. The jobs use no hosted database or production credentials. Studio, the Edge
runtime, analytics, and the pooler are excluded because the SQL tests do not need
them. If `supabase start` fails, the step prints its captured output. Failure
diagnostics print local container status and, when the database container
exists, its logs. No job stops Supabase, because its runner is discarded. The validation contract rejects skipped or
non-blocking variants of these jobs.

Shards are balanced by the per-file seconds in `scripts/db-test-timings.json`
(`src/lib/verification/db-test-shards.ts`). Every pgTAP file runs in exactly
one shard; a file without a recorded time counts as the median, so new tests
need no extra step. When shards drift out of balance, refresh the weights with
a full local run: `pnpm check:db-tests --record-timings`. Reproduce one CI
shard locally with `supabase db reset && pnpm check:db-tests --shard 2/2`.

`--lanes <n>` runs the files in `n` copies of the migrated database at the same
time (`scripts/db-test-lanes.ts`). Each lane is its own Postgres container on a
copy of the data volume, so lanes share no locks, roles or activity views, and
the original database is left alone. Lanes print their output one after the
other when they finish. The full suite takes about three minutes with
`--lanes 4` on four cores.

Locally, continue to run `pnpm check:db-tests` after `supabase start`. The SQL suite
is a required CI check outside `pnpm check`, so `pnpm check` remains usable without
Docker.

`pnpm check:db-tests` also runs the runtime invariant oracle: each pgTAP file
must leave no new `internal.runtime_invariant_violations()` row on a session
with a job. A file that builds a violating state on purpose opts out with an
`-- invariant-oracle:` line and a reason. See
[the runtime invariants section](../architecture/tla/README.md#runtime-invariants).

Database, browser, sandbox-provider, and hosted-integration checks depend on
additional local services, credentials, or external environments. Run the
relevant lane explicitly when the change makes that claim; neither canonical
profile substitutes for it.

## TLA+ model check

`docs/architecture/tla/SessionLifecycle.tla` models the session, job, and run
RPCs. Re-run it after changing those RPCs:

```bash
pnpm check:tla
```

The command needs Java 17 or later. `scripts/tla/run-tlc.sh` downloads the
pinned `tla2tools.jar` into the git-ignored `.wallie/tla/` and verifies its
SHA-256 before every run. It then runs two configurations:

1. `SessionLifecycleMustFail.cfg` sets `ClearGateOnStart = FALSE`. It passes
   only when TLC exits with code 12 and reports a `NoReviewWhileGenerating`
   counterexample, which takes about a second. A clean pass means the model has
   become vacuous; any other violation or a parse error also fails.
2. `SessionLifecycle.cfg`, the shipped configuration, must pass. It explores
   about 5.4 million distinct states in about 3 minutes on 4 cores.

The `TLA+ Model Check` workflow (`.github/workflows/tla.yml`, job
`tla-model-check`) runs both on pull requests and main pushes that change
`supabase/migrations/**`, `docs/architecture/tla/**`, `scripts/tla/**`, or the
workflow, and on manual dispatch. It is not a required check and is not part of
`pnpm check:fast` or `pnpm check`. See
[the model README](../architecture/tla/README.md).

`pnpm check:tla-fence` keeps the model and the SQL from drifting apart. Against
a migrated local database, it hashes each function listed in
`docs/architecture/tla/functions.txt` (normalized body plus stable attributes)
and compares the hashes with `docs/architecture/tla/functions.sha256`. The
`database-checks` job, gated by the required `database-tests` check, runs it. When it fails, re-read the model, then
update it or write "no model impact" in the pull request, and regenerate the
manifest with `pnpm check:tla-fence --write`. The failure log ends with the
regenerated manifest. See
[the drift fence section](../architecture/tla/README.md#drift-fence).

## Rendered prompt goldens

`src/lib/prompt-templates/golden/prompt-golden.test.ts` renders the default plan
and build stages, CI and review-comment repair, a full-context build, and the
specification stage from a fixed session whose untrusted data contains template
syntax, forged boundary markers, and injection-like text. It compares each
prompt with `src/lib/prompt-templates/golden/__golden__/<case>.txt`. The default
stage prompts and operating rules are read from the latest migration that
defines them.

`__golden__/manifest.json` records `STAGE_PROMPT_RENDERER_VERSION` and a digest
per prompt. Changed output at the same version fails, also under `-u`; a
version bump without regenerated goldens fails too. After an intentional
change, bump the version in `src/lib/prompt-templates/index.ts` and the mock
that pins it in `src/lib/pipeline/processor.test.ts`, then run:

```bash
pnpm test src/lib/prompt-templates/golden -u
```

Review the `.txt` diffs before committing. When a default prompt changes, also
update the MD5 digests in `supabase/tests/default_pipeline.sql`; the golden test
names the ones that are stale, and pgTAP checks them against the database.

`src/lib/prompt-templates/golden/directive-conflicts.test.ts` scans the same
rendered prompts, the default onboarding skills, and the onboarding AGENTS.md
block for sentences that ask the agent to push, create or edit pull requests,
merge, reply on review threads, create screenshot commits, or add
`Co-authored-by` trailers, all of which Wallie's publication policy forbids.
It expects no conflicts. Changing an onboarding skill or the AGENTS.md block
also needs a `CURRENT_WALLIE_SKILL_VERSION` bump and the previous bytes kept as
upgradable legacy files; see [Agent harness](../architecture/agent-harness.md#repository-onboarding-skills).

## Runtime development

An end-to-end local session needs three services:

```bash
supabase start
pnpm dev
pnpm worker
```

Run the web app and worker in separate terminals. Without the worker, queued
sessions remain in `in_progress`.

For hermetic pipeline tests and local work that must not allocate a remote
sandbox, set:

```bash
WALLIE_SANDBOX_IMPL=fake
```

The fake proves Wallie's orchestration contract. It does not prove Vercel, E2B,
Daytona, GitHub credentials, agent CLI installation, network access, or resource
limits.

## Factory qualification

Use a disposable local Supabase project with current migrations. Run the
runtime suite in isolation so it owns the local queue.

```bash
pnpm check:factory-runtime --workdir /path/to/disposable-project
pnpm check:db-tests --workdir /path/to/disposable-project
```

For M12, follow the [automation qualification and safe-disable runbook](factory-automation-qualification.md) for the worker restart replay and isolated Actions and monitoring proof.

- The runtime suite runs the Node worker and native Workflow in sequence. Each
  uses the real processor, credential fences, and attempt receipts. Synthetic
  Git, sandbox, and agent transport keep the run local.
- For the production browser journey, export the disposable project’s
  `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and
  `SUPABASE_SECRET_KEY`. Clear `WALLIE_WORKER_WAKE_URL` and `OPENROUTER_API_KEY`.
  Build the app with `pnpm build`, then run
  `WALLIE_ENABLED_SANDBOX_PROVIDERS=vercel,e2b WALLIE_FACTORY_QUALIFICATION=1 pnpm exec playwright test e2e/factory-navigation.spec.ts e2e/factory-qualification.spec.ts`.
- The two-factory fixtures cover scoped candidate publication, sibling
  repository, skill, tool and credential rejection, and revocation after
  admission. They inspect the original attempt after revocation and rollback.
  Operator session creation follows the default factory. The named factory
  fixture exercises configured scope and execution fences.

Hosted enrollment follows the existing
[candidate smoke checks](../architecture/factory-candidate-smoke.md). Use
[worker operations](../deployment/worker-operations.md#controlled-checkpoint-continuity-release)
for the hosted release control and recovery steps.

### Frozen context and browser evidence

Use an exclusive, disposable local Supabase project with the current migrations
and an empty worker queue. Install the Playwright Chromium browser and make
FFmpeg and FFprobe available on `PATH`.

```bash
pnpm exec playwright install chromium
pnpm check:factory-runtime --workdir /path/to/disposable-project --m05
```

- The launcher builds and starts production Wallie on loopback. It runs the real
  Node worker and native Workerd Workflow sequentially with synthetic repository,
  sandbox and agent transports.
- The qualification freezes a synced document and an approved memory. After a
  source change, retry compares its original manifest and digest. Separate
  attempts cover revoked document access and corrected memory. A fresh request
  records its currently eligible inputs.
- Node captures an exact PNG and WebM using the trusted local browser broker.
  After sandbox and broker teardown, the authenticated browser checks both
  same-run receipts, decodes the recording, and seeks to the exact recorded
  step. Workerd records `runtime_unavailable` for browser capture and retains
  independent command validation.
- Capture eligibility binds the run, attempt, commit, validation tree, and plan.
  Missing, malformed, withheld and wrong-run media cannot satisfy required
  evidence. An erased session keeps its receipts available while cleanup retries
  exact private Storage paths.

Screenshots from the authenticated fixture are saved to
`.wallie/m05-qualification`. Set `WALLIE_FACTORY_MEDIA_PROOF_DIR` to choose a
different local directory. See
[browser recording limits](../deployment/worker-operations.md#video-recording-support)
and [retention and erasure](../architecture/validation-evidence.md#retention-and-erasure).

### Shared work across browser, API and MCP

Use a disposable Supabase project with the current migrations, a working local
mailbox, Chromium, and the `psql` client. Use the project's loopback API and
database URLs. Export its `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`. Set
`WALLIE_CROSS_SURFACE_DATABASE_URL` to its local Postgres URL and
`NEXT_PUBLIC_APP_URL` to the Playwright loopback origin. Keep the worker stopped
so the fixture owns its synthetic attempts. Clear deployed worker wake and
provider credentials and use `WALLIE_SANDBOX_IMPL=fake`.

```sh
pnpm build
WALLIE_CROSS_SURFACE_E2E=1 pnpm exec playwright test e2e/factory-cross-surface.spec.ts
```

| Boundary                 | Evidence checked by the fixture                                                                                                                                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session and conversation | The browser captures its own request key, API and MCP replay the same receipt, changed or reordered intents leave the original session intact, and both clients resume the same conversation.                                                        |
| Human review             | Inbox opens the exact question and specification revision. One signed-in approval authorizes the downstream result against the exact artifact.                                                                                                       |
| External access          | Revoking the writer token during a disconnect blocks reads and mutation replays. Pinned queued work remains available to the worker, and the browser reconciles with the current Inbox upon reconnect. The observer grant loses access after expiry. |
| Outbound recovery        | A process exits after claiming and beginning a send. Recovery preserves an unknown outcome and the event ID for the retry. A queued delivery with revoked authority releases neither event nor signing material.                                     |

The qualifying run recorded one creation receipt and one human approval of the
second specification revision. Three exact attempts used the pinned service
credential, including the downstream result after writer token revocation.
The receiver retry retained the original event ID.

The run uses synthetic Git, worker attempts and receiver data. Use
[Factory API and MCP](../architecture/factory-api.md) for client contracts and
[outbound delivery recovery](../deployment/worker-operations.md#outbound-factory-delivery)
for operator procedures.

### Factory outcome analytics

Use exclusive disposable Supabase projects with the current migrations.
Install Chromium and make `psql` available. Run the runtime qualification from
an isolated checkout without `.env.local` so the daemon receives the selected
loopback project configuration. Start with an empty runtime database. The SQL
regression suite uses the repository’s demo seed in its separate local project.

```sh
pnpm exec playwright install chromium
supabase db reset --local --no-seed --workdir /path/to/disposable-runtime-project
pnpm check:factory-runtime --workdir /path/to/disposable-runtime-project --m06
pnpm check:db-tests --workdir /path/to/seeded-disposable-project
```

For the signed-in browser run, set `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY` from the same
local project. Set `WALLIE_FACTORY_ANALYTICS_DATABASE_URL` to its loopback
Postgres URL. Use the same `localhost` origin for `NEXT_PUBLIC_APP_URL` and
Playwright. Set a disposable `WALLIE_ENCRYPTION_KEY`, for example with
`openssl rand -hex 32`. Run the runtime and browser fixtures separately so
each owns the test database queue.

```sh
pnpm build
WALLIE_FACTORY_OUTCOMES_E2E=1 pnpm exec playwright test e2e/factory-outcome-release.spec.ts
```

| Evidence          | What the qualification verifies                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Outcome facts     | Retry and cancellation observations, duplicate and late merge evidence, corrected deployments, and measured, estimated, and missing costs                                             |
| Reported cohorts  | Exact Analytics filters, no-merge periods, mature and incomplete revert windows, and source drilldowns                                                                                |
| Export snapshots  | CSV and JSON membership, frozen facts after a late correction, and a reconciliation that recomputes durations, distributions, counts, and ratios from the exact exported observations |
| Runtime recovery  | Projection pause, replay, rebuild, and convergence through the Node daemon and native Workerd maintenance                                                                             |
| Access boundaries | Signed-in requests and exports stay scoped to the authorized workspace and factory                                                                                                    |

The browser proof uses synthetic source evidence and signed-in local accounts.
See [metric coverage](../architecture/factory-outcomes.md#qualification-and-coverage-limits)
and [projection recovery](../deployment/worker-operations.md#factory-outcome-projection-recovery).

### Evidence-backed model routing

Use the disposable loopback Supabase and signed-in browser setup above. The
routing fixture seeds frozen benchmark, smoke, and observed attempt evidence.
Chromium drives the real application from the frozen comparison through the
candidate's Run Inspector and rollback. Capture those three points and compare
the active attempt's admission and manifest before and after rollback.

```sh
pnpm check
pnpm check:db-tests supabase/tests/factory_benchmark_frontier.sql \
  supabase/tests/factory_definition_activation.sql \
  supabase/tests/factory_scope_and_membership.sql \
  supabase/tests/session_credential_authorization.sql
WALLIE_FACTORY_BENCHMARKS_E2E=1 pnpm exec playwright test e2e/factory-routing-rollback.spec.ts
```

- The routing suite covers unsupported fallback, explicit overrides, revoked credentials, and stale or insufficient benchmark evidence.
- The activation and access suites cover concurrent head changes, credential revocation, and scoped reads and mutations.
- Verify that new admissions use the restored profile and that the original comparison and canary alert still open their exact evidence.

Use the [rollout criteria](../architecture/model-routing.md#rollout-criteria)
to review shadow, canary, and full enrollment decisions.

### Factory scorer qualification

Use an isolated checkout without deployment environment files and an exclusive
disposable Supabase project. The runtime command starts production Wallie on
loopback, then runs the Node worker and native Workerd Workflows in sequence.
Install Chromium before running the signed-in browser checks. The independent
SQL suite uses the demo seed in a separate disposable project.

```sh
pnpm exec playwright install chromium
supabase db reset --local --no-seed --workdir /path/to/disposable-runtime-project
pnpm check:factory-runtime --workdir /path/to/disposable-runtime-project --m07
pnpm check:db-tests --workdir /path/to/seeded-disposable-project supabase/tests/factory_scorer_sampling.sql
pnpm check
```

| Evidence                 | What the fixture verifies                                                                                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Published run            | The accepted artifact, sampled receipt, and judgment all reference the exact run, commit, and rubric. Event replay keeps the same logical evaluation.                                              |
| Judge outage             | The judge request holds its permit while the required reviewer approves the published artifact. A simulated provider outage records an evaluation failure and schedules a retry independently.     |
| Cancellation and history | Canceling a permitted job keeps the canceled receipt when the late response arrives. Publishing a new rubric and policy leaves the older verdict and both current and frozen cohort totals intact. |
| Signed-in browser        | Follow the older cohort to its run and retained artifact, then inspect the canceled evaluation in the newer cohort.                                                                                |

The fixture uses synthetic Git, sandbox, and agent transport. Its OpenRouter
HTTP fixture uses a dedicated synthetic key and exercises the real judge
adapter, credential permit, citation validation, and settlement. Node saves browser screenshots to
`.wallie/m07-qualification`. Set `WALLIE_FACTORY_SCORER_PROOF_DIR` to change
that directory. See [enrollment and rollback](../architecture/factory-scorer-evaluation.md#enrollment-and-rollback).

### Connector conversation qualification

Use the [connector qualification recipe](factory-connector-qualification.md)
for the deterministic Linear and GitHub fixture, followed by the isolated
real-account journeys.

### Benchmark replay qualification

Use an isolated checkout without deployment environment files and an exclusive
disposable Supabase project. Install Chromium, Python 3, and the repository's
normal Node, Git, and Supabase CLI tools. Run the SQL suite separately against
a disposable project with the demo seed.

```sh
pnpm exec playwright install chromium
supabase db reset --local --no-seed --workdir /path/to/disposable-runtime-project
pnpm check:factory-runtime --workdir /path/to/disposable-runtime-project --m08
pnpm check:db-tests --workdir /path/to/seeded-disposable-project
pnpm check
```

| Evidence                 | What the fixture verifies                                                                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Capture and freeze       | An eligible run and a run with missing history produce two tasks. Two configurations over two repetitions retain eight slots after a live suite edit.                                                                    |
| Isolation                | Node restores the archived Git bytes and publishes a private result. Git, issue, chat, and deploy write attempts are denied. Native Workerd refuses an exact ref that became unavailable after capture.                  |
| Restart and cancellation | A fresh process retires the interrupted claim and admits only the next frozen ID. Cancellation preserves all eight dispositions and the exact cost provenance and reserves.                                              |
| Browser and export       | Signed-in review opens the original trial evidence. A sibling factory is denied. The export verifier independently checks file hashes, each trial ID, configuration totals, and execution and evaluation usage coverage. |

The fixture uses disposable data and synthetic Git and sandbox transport. Its
artifacts are under `.wallie/m08-qualification/`. Run the hosted provider
rehearsal separately with the test factory and dedicated OpenAI project in
[benchmark replay qualification](../architecture/benchmark-qualification.md).

### Factory improvement loop qualification

Use the [factory improvement loop fixture](factory-improvement-loop-qualification.md)
for exact cohort-to-proposal validation, a scoped GitHub draft with human review,
and the authenticated adoption and rollback proof.

## Browser and benchmark commands

The checked-in Playwright suites are targeted rather than one universal E2E
command:

| Command                                  | Primary claim                                   |
| ---------------------------------------- | ----------------------------------------------- |
| `pnpm test:e2e:onboarding`               | Onboarding mutation requests and setup flow     |
| `pnpm test:e2e:responsive`               | Responsive product behavior                     |
| `pnpm test:e2e:session-prefetch`         | Session-detail navigation and prefetch behavior |
| `pnpm test:e2e:factory-reference`        | Current Wallie visual and navigation reference  |
| `pnpm test:e2e:fixtures`                 | Fixture and signed-out specs that CI runs       |
| `pnpm test:benchmark:interaction`        | Repeated interaction timing benchmark           |
| `pnpm test:benchmark:content-visibility` | Content-visibility benchmark                    |

The [durable run history qualification](durable-run-history-qualification.md)
covers exact-attempt history after browser and worker restarts. It requires an
isolated local Supabase stack.

These scripts build first. Other specs in [`e2e/`](../../e2e/) may be run directly
with Playwright when their journey is affected.

`pnpm test:e2e:fixtures` lists the specs that need no database, sign-in or
network service. The `e2e-fixtures` job in
[`.github/workflows/e2e.yml`](../../.github/workflows/e2e.yml) runs them on every
pull request with `pnpm test:e2e:fixtures:run`, which skips the build. Add a spec
to that list once it passes on a production build without a local stack.

`e2e/http-surface.spec.ts` in that list pins the status and error or redirect
that every recorded route returns to a signed-out caller. After an intended
change, build, then re-record with
`WALLIE_RECORD_HTTP_SURFACE=1 pnpm exec playwright test e2e/http-surface.spec.ts`
and review the diff of `e2e/fixtures/http-surface.json`. It does not cover
signed-in behavior.

### Current design reference

Run `pnpm test:e2e:factory-reference` to capture Wallie’s current components
at desktop (1440px) and compact (390px) widths in light and dark themes.
The suite starts a production build in preview mode. It uses synthetic data,
fixed time and controlled API responses, so it needs no database, worker,
provider account, or login. Install Chromium with `pnpm exec playwright install
chromium` if needed. The build fetches the same fonts as the application.

| Surface          | Captured states                                              |
| ---------------- | ------------------------------------------------------------ |
| Pipeline         | Populated, loading, empty, partial lane and pagination error |
| Sessions         | Populated, empty and loading                                 |
| Review Workbench | Artifact and review actions                                  |
| Settings         | Integrations, partial usage and recoverable setup error      |
| Onboarding       | Setup and blocked verification                               |
| Route recovery   | Recoverable page error                                       |

The suite writes 60 named PNGs to `test-results/factory-reference/` and attaches
them to its test results. The repository keeps no committed reference images;
run the suite on `main` and on your branch to compare.

The suite checks keyboard focus, document scrolling, Settings anchors and axe
on the populated surfaces. The Sessions ledger allows two existing axe findings
on their specific elements: low contrast on archived badges and small Linear
issue links at 390px. The rest of the page remains covered.

The checked-in development visual-proof surfaces are the retained `/dev/*`
routes: `/dev/content-visibility` for the rendering benchmark,
`/dev/sessions-ledger` for hydration coverage, `/dev/ui-primitives` for the
accessibility-primitives walkthrough, and `/dev/statuses` for the responsive
status showcase. For other user-facing changes, capture the affected
production route at the relevant states and viewports; there is no separate
unreferenced fixture-lab route to keep in sync.

Pipeline authoring and recovery are exercised on the real Factory route by
`e2e/factory-qualification.spec.ts -g "Default Pipeline cutover"` with disposable local Supabase
(`WALLIE_FACTORY_QUALIFICATION=1`).
The same spec’s `Default controls hand off` case verifies the Runtime, Verify setup
and draft review links on the real Settings and Factory routes. Run it with
`WALLIE_ENABLED_SANDBOX_PROVIDERS=vercel,e2b` to exercise recovery for a saved Daytona provider.
The fixture substitutes hosted capability execution and smoke-test execution; it
keeps the real exact-record reads, smoke receipt, publish and member permissions.

To run the complete checked-in Playwright inventory after building:

```bash
pnpm build
pnpm exec playwright test
```

For a user-facing change, exercise the actual changed journey at the relevant
desktop and mobile viewports. A screenshot proves rendered appearance at one
state and viewport; keyboard behavior, focus movement, async recovery, and
performance require separate evidence.

## Claim-to-proof matrix

| Claim                                  | Required evidence                                                                                  |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Pure transformation or parser behavior | Focused unit tests including invalid input                                                         |
| Session/job state behavior             | Focused transition tests with stale or losing-race cases                                           |
| RLS or workspace isolation             | Positive identity plus cross-workspace negative identity                                           |
| Migration correctness                  | Clean reset; for compatibility-sensitive DDL, an isolated upgrade from the prior schema            |
| Route authentication or mutation       | Route test covering unauthenticated, unauthorized, stale, and success outcomes                     |
| Worker recovery                        | Worker test or local run showing job/run/session terminal state and sandbox cleanup                |
| Sandbox provider support               | Contract tests plus a real capability check for that provider                                      |
| Realtime reconciliation                | Initial snapshot, event update, reconnect/fallback, and stale-event behavior                       |
| User-facing workflow                   | Focused tests plus browser exercise of the critical journey                                        |
| Responsive or accessibility behavior   | Viewport matrix, keyboard path, focus state, and automated accessibility evidence where applicable |
| Performance budget                     | Production build output or benchmark tied to a committed threshold                                 |
| Deployment health                      | Web smoke test, fresh worker heartbeat, claimed test job, and observed artifact/review completion  |

## Test conventions

- Vitest discovers `src/**/*.test.{ts,tsx}` in a Node environment.
- Tests are colocated with their owner.
- `@/` resolves to `src/`.
- `server-only` is replaced by `test/server-only-stub.ts`.
- Prefer production-shaped mocks. Receiver-sensitive SDK methods must preserve
  their receiver; database races should return the same empty-row shape as the
  real CAS.
- A verifier needs both a passing fixture and a deliberately failing fixture.
  A test that only searches for a token should also prove that comments and
  strings cannot create a false green.
- Use isolated temporary resources for database, browser, and provider tests.
  Never reset a developer's shared or hosted project as part of an automated
  check.

## Reporting proof

A pull request should state:

1. The behavior or invariant changed.
2. The exact commands run and their outcomes.
3. Any required proof that was not run, with the reason.
4. For UI work, the exercised route, state, viewport, and interaction.
5. For operations work, the environment and durable receipt: heartbeat, job,
   run, artifact, deployment, or provider cleanup result.

Do not claim the full gate from a focused test, or a deployed outcome from local
checks. Keep temporary browser output, caches, traces, and screenshots out of
the repository unless the artifact is intentionally reviewed and owned.

## Browser release check

Use the separate release configuration to run the responsive/accessibility matrix,
auth-session checks, invitation-link recovery, and navigation recovery in Chromium and WebKit:

```bash
pnpm exec playwright install chromium webkit
supabase start
# Export the API URL, anon/publishable key, and service-role key from this local
# stack's `supabase status` output as the variables below. Do not use hosted keys.
export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
export NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY='<local-anon-or-publishable-key>'
export SUPABASE_SECRET_KEY='<local-service-role-key>'
export NEXT_PUBLIC_APP_URL=http://localhost:3100
pnpm test:e2e:release
```

The stack must have this checkout's migrations and demo seed, including
`anant@example.com` and the Acme Corp workspace. Use a disposable local stack;
the auth scenarios create and remove a temporary user. The release configuration
requires explicit local connection settings and rejects hosted Supabase URLs.
Keep keys out of commits and shared logs.

The command builds once and runs both engines serially against the production
server. For a single engine after building, run
`pnpm exec playwright test --config playwright.release.config.ts --project webkit`.
Screenshots and failure traces are written to `test-results/`, separated by
project. Existing individual E2E and benchmark commands keep their default
Chromium configuration.

Each engine covers 110 route/viewport/theme combinations, including an active
session, plus selected axe scans and keyboard/touch/reduced-motion scenarios.
Readiness waits for route and nested loading fallbacks, excluding the ongoing
agent-run progress indicator.
WebKit coverage is a browser-engine check, not certification of shipping Safari,
iOS keyboards, device safe areas, email delivery, or real provider execution.
Those still require the corresponding release rehearsal.

The keyboard check uses Tab in Chromium and Option+Tab in WebKit to include
links and controls in Safari's tab order. The layout matrix lets background
reads settle before intentionally reloading for a theme change or leaving a
sample; interruption behavior is exercised separately in the route-recovery
suite. Application console errors and page errors still fail the layout matrix.

Invitation recovery checks cover signed-out redirect preservation, invalid-link layouts at 320/390/1440px, and returning to the workspace without signing out. They do not send invitations or verify production email delivery or successful membership acceptance.
