# Worker Operations

Production orchestration runs on Cloudflare Workers and Workflows; see [Native Cloudflare worker](cloudflare-worker.md). The local/container worker is an always-on Node process. It claims durable jobs, executes
pipeline stages, publishes heartbeats, detects stalls, reconciles Linear state,
and reaps orphaned sandboxes. It cannot run as a Vercel serverless callback.

Deployment setup lives in [Self-hosting](self-hosting.md). Session transition
semantics live in
[Pipeline and worker lifecycle](../architecture/pipeline-worker-lifecycle.md).
For graph enrollment and recovery, see
[Factory workflow rollout and recovery](factory-workflow-rollout.md).

## Runtime entry

Node/container deployments start Node directly so the worker receives the host's `SIGTERM`
signal. The command preloads process crash handlers and the `server-only`
registration shim before importing [`src/worker/index.ts`](../../src/worker/index.ts):

```bash
node --env-file-if-exists=.env.local --import ./scripts/install-crash-handlers.mjs --import ./scripts/register-server-only.mjs --import tsx src/worker/index.ts
```

`pnpm worker` remains a local development convenience with the same startup
flags. Keep any Node/container host command aligned with those flags.
Package-manager wrappers can intercept shutdown signals, preventing the worker
from entering its graceful drain.

Startup performs:

1. Parse worker configuration.
2. Create the service-role Supabase client.
3. Register a heartbeat row.
4. Create the bounded scheduler.
5. Start heartbeat, stall, Linear reconciliation, and sandbox-reaper timers.
6. Enter the claim loop.

The code is authoritative for defaults:

| Setting                        | Current default | Owner                        |
| ------------------------------ | --------------- | ---------------------------- |
| Poll interval                  | 2 seconds       | `src/worker/config.ts`       |
| Heartbeat interval             | 10 seconds      | `src/worker/config.ts`       |
| Stall sweep interval           | 30 seconds      | `src/worker/config.ts`       |
| Linear reconciliation interval | 60 seconds      | `src/worker/config.ts`       |
| Sandbox reaper interval        | 60 seconds      | `src/worker/config.ts`       |
| Default stall timeout          | 15 minutes      | `src/worker/config.ts`       |
| Hard attempt deadline          | 30 minutes      | `WORKER_JOB_TIMEOUT_MS`      |
| Attempt deadline ceiling       | 24 hours        | `src/env/worker.ts`          |
| Default workspace concurrency  | 2               | Claim RPC/config fallback    |
| Process concurrency (1-100)    | 10              | `WORKER_MAX_CONCURRENT_JOBS` |

Workspace `concurrency_limit`, `stall_timeout_ms`, and `max_retries` live in
database configuration. Runtime workspace concurrency is enforced by the
`claim_next_agent_job` SQL: every running job in the workspace, across all
factories, counts against the workspace's `concurrency_limit`
(`workspace_agent_config`), edited in Workspace → Integrations → Run
concurrency and applied to the next claim. A factory definition's legacy
`agent.concurrencyLimit` is not read.

## Claim and scheduling loop

The scheduler fills free process slots through `claim_next_agent_job`. The RPC:

- Selects the oldest ready queued job with row locking.
- Skips future `scheduled_at` values.
- Avoids a workspace whose active sandbox connection is being mutated.
- Checks current running jobs against the workspace limit, once per workspace: a
  full workspace's other queued jobs are skipped until the next claim.
- Atomically moves one queued job to running.
- Increments its attempt count.

After claim, the scheduler advertises the job immediately in its heartbeat and
starts processing it. A claim error backs off to twice the normal poll interval.
At capacity, the scheduler wakes when a job finishes or the poll interval
expires.

Each attempt has a wall-clock deadline covering configuration reads, sandbox
setup, agent execution, publication, and cleanup. `WORKER_JOB_TIMEOUT_MS` accepts
a positive integer up to 24 hours; unset means 30 minutes. The deadline is a
backstop against a runaway attempt, not a target: a sandbox is released as soon
as its attempt ends. Heartbeats cannot extend this deadline.

The sandbox is created with the same lifetime, so the deadline must fit the
plan of every connected sandbox account:

| Provider | Longest sandbox lifetime                            |
| -------- | --------------------------------------------------- |
| E2B      | 24 hours on Pro, 1 hour on Hobby                    |
| Vercel   | 24 hours on Pro and Enterprise, 45 minutes on Hobby |
| Daytona  | No documented ceiling                               |

The 30-minute default fits every plan. The checked-in production Worker
configuration sets 1 hour, the longest lifetime the connected E2B Hobby account
grants; a Vercel Hobby connection would need 45 minutes or less. A provider
rejects a sandbox that asks for more than its plan allows (E2B answers
`400: Timeout cannot be greater than 1 hours`), and every attempt on that
connection then fails during setup, so keep `WORKER_JOB_TIMEOUT_MS` within the
shortest plan of any connected account. Raise it, up to the 24-hour ceiling,
only after every connected account is on a plan that allows the longer lifetime.

Other limits do not move with the deadline:

- The GitHub installation token placed in the sandbox expires after one hour.
  Wallie mints a fresh token for publication, so delivery is unaffected, but an
  agent's own `git fetch` or `gh` call can fail later in a long attempt.
- A Cloudflare Workflow step has no wall-clock limit while it waits on I/O,
  but it has at most five minutes of CPU time (`limits.cpu_ms`). Relaying an
  agent's events spends it slowly; a very long, very chatty attempt can still
  reach it and is then recovered as an interrupted attempt.
- The stall sweep only recovers attempts whose worker stopped sending
  heartbeats. A live worker whose agent hangs holds its workspace slot and its
  sandbox until the deadline, or until someone cancels the session.
- Without an [execution policy](../architecture/execution-budgets.md), token
  spend is bounded only by this deadline.
- A sandbox creation that fails before the provider returns an ID keeps its
  reservation until the sandbox could no longer exist: acquisition time plus
  the requested lifetime. Until then that provider's connection cannot be
  rotated or removed, and workspace deletion waits. With a 24-hour deadline
  that is about a day instead of about an hour, including when the provider
  refused the request outright.

Lower the deadline before restoring older database limits, never after: an
attempt already claimed with a long deadline would request a sandbox
reservation the older three-hour bound rejects, and fail during setup. Stop
issuing long claims and let outstanding attempts finish or be recovered first.

On expiry, the worker aborts execution, starts sandbox cleanup,
and uses `fail_session_job_attempt` to retire only the captured job and attempt.
If a start races a runless failure, recovery re-reads the same attempt once.
Recovery itself is limited to 10 seconds, after which the scheduler releases its
slot and stops advertising the job; the stall sweeper handles a database outage.
Late setup and iterator results check cancellation before starting or publishing
work, while the database ownership guards protect replacement attempts.

For policy-pinned sessions, the processor also applies the remaining summed
execution-time budget. Its earlier deadline records `elapsed_execution` and does
not queue another repair; inactivity stalls and the infrastructure attempt
deadline remain separate controls. Linear reconciliation skips an already
exhausted repair observation instead of submitting it every minute. Usage/cost
exhaustion is recorded through the exact owned run before retry or publication.
See [Execution budgets](../architecture/execution-budgets.md).

### Reserved handoff inside the existing deadline

The shared stage runner gives the agent an earlier handoff cutoff. Both Node and
Workerd keep their existing claim and sandbox envelope: the configured attempt
deadline from claim, or less when the pinned session budget requires it.
Setup is part of that time. The runner calculates the reserve before provisioning
the sandbox, so slow setup cannot spend it on the agent.

- After budget admission, code and legacy stages reserve up to 10 minutes or
  one third of the remaining attempt time, whichever is smaller. Wallie cannot
  know an agent-authored validation plan before handoff. The default leaves
  room for several checks: prior healthy multi-check runs completed validation
  in about five to six minutes, apart from source and publication work.
- Evidence persistence, source and exact checkpoint adoption reserve up to two
  minutes, or one sixth of the same remaining time. This time is part of the
  code-stage reserve. A specification stage or an analysis delivery policy
  reserves only finalization time and does not execute a repository check.
  The reserves round down to whole seconds. Earlier completions hand off
  immediately, and earlier validation completion starts finalization immediately.
- Wallie freezes the exact source and plan at handoff. Declared command
  timeouts are upper limits, so their sum is not an admission test. Commands
  run in order. Each one may run until its own timeout or until 32 seconds
  before finalization, whichever comes first. A command that this cutoff stops,
  or that has less than one second left before it, ends the attempt with the
  `insufficient_runway` outcome. A command that reaches its own timeout ends
  it with `timeout`. Four checks declared at 300, 300, 300 and 120 seconds
  pass with 16 minutes left when they finish in time. Required commands,
  reports and media cannot be omitted to fit. A completed non-required check
  can still report failure.
  Required reports upload first. Optional command logs and reports share at
  most five seconds or a tenth of the remaining finalization time, whichever
  is smaller.
- The run prompt tells the agent the validation time that is guaranteed even
  if it uses its whole turn: the validation part of the reserve less those 32
  seconds. That is 447 seconds for a 30-minute attempt, because the reserve
  rounds down once setup has used any time. Source capture and plan pinning
  run inside that window before the first command, so the prompt gives it as
  an approximate figure. Finishing earlier leaves more.
  GitHub CI and other execution engines keep their own budgets.

If the agent misses handoff, Wallie does not start validation or accept its
output: an interrupted agent has produced no final result and no validation
plan. The retry scanner attempts to save eligible committed source before
the cutoff. At the cutoff Wallie waits up to 15 seconds for the runner to
acknowledge the stop, then spends up to one minute of the unused reserve on a
snapshot of the working tree, uncommitted changes included, and keeps it as the
preferred source for manual Retry. A runner that does not acknowledge the stop,
or whose shutdown fails, may still be writing or holding a credential, so its
tree is not captured. If its scoped-credential cleanup failed, Wallie discards
the sandbox. A backup of committed source still in flight gets up to 15 seconds
to finish before the snapshot starts, and is not cancelled when no snapshot is
taken. The
snapshot passes the same reserved-path and sensitive-value checks as any source
checkpoint. A process the stopped CLI left behind can still write; a tree that
changes under the snapshot is captured once more. If no snapshot is taken, the
earlier backup of committed source remains usable and the attempt fails as
before. A plan that runs out of time, an unavailable required check or
validation expiry also prevents adoption; Wallie can retain the source captured before
validation for manual Retry, without rereading a checkout where an interrupted
command may still be winding down. A verified handoff supersedes an earlier
backup only while the worker still owns the attempt, before retirement and
before Retry binds the source. If that save fails, the earlier backup remains usable.
The sandbox wrapper bounds and cancels its command process group. A retained
bundle is not an accepted checkpoint.
The existing immutable publication intent, once created from a valid result,
may recover within its original deadline. PR synchronization remains downstream
of adoption. Storage acknowledging a file does not release the sandbox until
the source record is confirmed in Postgres. Retry never infers permission or
identity from an unbound Storage object. Required visual checks still need the existing approved capture
runtime; the Workerd fallback does not add one or treat unavailable media as
passing.

The service-only `session_attempt_phase_timings` table records server-clock
start/end times, sanitized outcomes, and budget caps by exact attempt and
command/media ordinal. A hard interruption can close an open entry as
`interrupted` without inventing a check result. Timings contain no command text,
output or credentials and cannot satisfy validation policy. Raising the deadline
does not extend any in-flight claim.
Apply the forward timing, Retry and deadline-ceiling migrations before starting
the new worker. The dispatcher tolerates the opposite order for the ceiling: a
database that still rejects a deadline above 30 minutes is claimed at 30
minutes, with a logged warning, until its migration is applied.

Do not manually set a queued job to running. That bypasses row locks, workspace
capacity, mutation locks, attempt accounting, and heartbeat ownership.

## Ordered run capture

Deploy the events-only schema and its matching web and worker versions together.
Ordered capture defaults to `true`. Verify an exact run, transcript, checkpoint,
and artifact before expanding enrollment.

Set `WALLIE_ORDERED_RUN_CAPTURE_ENABLED=false` in the worker environment to
pause ordered capture for subsequently started attempts. Those attempts still
refresh run activity and can publish artifacts. Runs and Review keep reading
retained ordered events under the workspace’s access and retention policies.

Set the variable to `true` to resume capture for subsequent attempts. Use the
[durable run history qualification](../development/durable-run-history-qualification.md)
to verify recovery and the capture switch.

## Controlled checkpoint continuity release

Checkpoint continuity starts **paused** after the OP-499 migration. The database
control is shared by Node and Cloudflare workers; changing a process environment
variable cannot override it. No migration, deployment hook, or production worker
automatically enables this release.

Use trusted service-role RPCs to inspect `get_git_continuity_release_state()` and
call `set_git_continuity_release(p_enabled, p_expected_revision, p_reason)` with
the observed revision and an operational reason. A stale expected revision returns
no row: reload and review the newer decision. Each actual toggle advances an
audited revision; do not edit the private control or audit tables.

```sql
-- These are service-role RPC calls; run through an authorized operator client.
select * from public.get_git_continuity_release_state();
-- Replace N with the returned revision, after completing the release proof.
select * from public.set_git_continuity_release(true, N, 'Qualified checkpoint continuity release');
-- Pause with the CURRENT revision, not a revision saved before enablement.
select * from public.set_git_continuity_release(false, N, 'Pause checkpoint execution and PR promotion');
```

Before enablement: apply migrations and regenerate/verify types; deploy compatible
workers; run `pnpm check`, `pnpm check:db-tests` and `pnpm check:continuity` against
an isolated local project; complete the Vercel/GitHub smoke below; inspect recovery
and cleanup backlogs; then explicitly enable the reviewed cohort. Provider/auth
qualification and normal worker dispatch controls remain separate requirements.

Pausing blocks new pipeline claims, new execution starts and canonical PR
promotion. A claim caught between admission and start is deferred under its same
job generation, retaining fixed Git inputs and the queued run. A previous release
revision cannot revive across disable/re-enable. Claim attempt IDs remain
monotonic for fencing, while release-only deferrals do not consume the execution
retry budget or increase execution retry backoff. Already-started runs and durable
checkpoint publication/recovery can finish, including retained-ref pushes needed
to preserve completed source. Cleanup and auth dispatch remain available. A pause
cannot revoke an already-authorized or already-issued GitHub request: wait for claims/provider resources
to become quiescent, inspect receipts, and let the same immutable operation
reconcile after resume. Never use pause as a substitute for cancellation.

Only sessions created after this migration are enrolled. Existing sessions retain
artifacts/history and can recover already-produced output, but require an explicit
fresh start for further execution or canonical promotion. Inspect
`get_session_git_continuity_state(session_id)` for `fresh_start_required`,
`release_paused`, or `enabled`; it is tenant-scoped for signed-in viewers. Do not
insert enrollment rows or infer code from the latest timestamp, PR, artifact or
workspace default. Recover legacy work in a human-reviewed repository branch/new
commit and create a new session against the intended repository. If provenance is
unknown, keep the old session for investigation and start fresh; no automatic
legacy-head adoption is offered.

## Submitted artifact feedback

Request changes can include selected open inline threads and an optional
whole-stage note. The submission checks the displayed artifact, version and
review revision, saves the selected comment revisions, and queues one job from
the reviewed artifact's exact checkpoint in the same transaction. Later comment
edits and replies remain unsent; they do not change that job's prompt.

An uncertain response should be retried with the same request ID and content.
The saved receipt returns the same feedback batch and job generation even after
the session advances. Reusing that ID for different content conflicts. If the
transaction commits but the session refresh fails, the API returns an accepted
receipt and the UI refreshes state; it must not roll back or submit another job.

Each batch permits 20 threads, 100 comments, 4,000 code points of whole-stage
feedback and 40,000 code points of rendered feedback, including quoted text.
Oversized submissions fail without truncation or enqueueing. Select fewer
threads or shorten the note before retrying. A stale review requires an explicit
refresh so the reviewer can inspect the changed comments.

Existing whole-stage integrations continue to use their established rejection
path. Feedback batches do not enable continuity or bypass legacy fresh-start
requirements.

## Source durability and delivery

```mermaid
flowchart LR
  Agent[Agent completes locally] --> Capture[Safe commit and bounded bundle]
  Capture --> Intent[Private source plus immutable artifact intent]
  Intent --> Retain[Push and verify exact retained ref]
  Retain --> Adopt[Atomically accept checkpoint, artifact and review state]
  Adopt --> Stop[Stop original sandbox]
  Adopt --> Canonical[Durable canonical PR intent]
  Canonical --> CAS[Atomic code and unique fence leases]
  CAS --> PR[One pinned PR and fenced fresh observation]
```

A bundle is at most 4 MiB, stored privately under
`session-source-checkpoints/<workspace>/<run>.bundle`, with a bounded database
fallback during a Storage outage. The artifact is not accepted until the exact
retained ref is verified. Interrupted publication retries the immutable intent
within the original attempt deadline; it never reruns the agent from partial
output. A text-only result preserves its producing input SHA/ref.

Canonical PR synchronization is independent of artifact acceptance. It preserves
external commits, uses an operation fence as well as a code SHA lease, and cannot
report a stale PR observation as synchronized. Closed/merged epochs require an
explicit human successor. An uncertain creation POST is reconciled by all-state
reads, never a blind POST retry. See [checkpoint lineage](../architecture/git-checkpoint-lineage.md)
for receipt, successor and conflict-recovery details.

When source cannot be preserved for an untyped reason, the run error ends with
a fixed-vocabulary diagnostic, for example
`Diagnostic: stage=capture failure=script step=index-refresh exit=128.` The
stage is `capture`, `validation` (the post-validation recapture) or `prepare`
(the source/intent record). Capture failures name the in-sandbox script step and
its exit status, or the failing sandbox call (`directory`, `runtime-values`,
`transport`) by error class. Record failures carry only a SQLSTATE or PGRST code.
Sandbox output, provider messages, paths and source bytes are never included.

Inspect `session_checkpoint_publications`, `session_pr_sync`,
`session_pr_operations` and their safe error/claim metadata. Never log bundle,
artifact draft, provider credential or installation-token bytes. Trusted recovery
uses utility sandboxes and Git plumbing only; it never executes repository source.

### Retained-ref policy and cleanup

| Ref or payload                                                                   | Policy                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accepted checkpoint, live/pinned input, artifact lineage, recoverable revision   | Retain the required ref. Accepted lineage is conservatively retained while its session exists.                                                                                                            |
| Canonical PR, operation-fence, attempt, human or arbitrary ref                   | Never deleted by checkpoint candidate cleanup.                                                                                                                                                            |
| Unadopted owned retained candidate                                               | Eligible seven days after its immutable original publication deadline, only after irreversible stale retirement and reference/lease checks.                                                               |
| Candidate ref changed externally                                                 | Preserve it, record a conflict, require operator reconciliation.                                                                                                                                          |
| Missing candidate after a lost delete response                                   | Exact absent-ref receipt is idempotent recovery.                                                                                                                                                          |
| Disconnected repository, deleting/deleted workspace, unavailable GitHub/provider | Cleanup is blocked or retried; seven days is eligibility, not a promise during outages or after identity/credentials are removed.                                                                         |
| Private bundles and original draft payloads                                      | Retained for forensic/source recovery until workspace deletion; remote-ref cleanup does not fake delivery or clear payloads. Storage-only failed-prepare orphans share this explicit retention exception. |

Candidate cleanup is a durable lease/receipt protocol. Workspace admission and
session → job → run → publication locks precede cleanup state; a repository/SHA
advisory boundary serializes new consumers with retirement. Once a delete claim
has existed, its tombstone also fences late consumers after an uncertain delete
or expired lease. A separately verified accepted ref for the same SHA remains a
valid restore source. The conservative tombstone also blocks a new raw-SHA root
from ordinary `main` when that SHA was retired, even if `main` now contains it;
use a new reachable commit or an explicitly verified retained source, rather than
expecting a new session alone to bypass retirement. The worker uses the pinned
`refs/wallie/checkpoints/<run>/<recorded-sha>` ref or its historical
`refs/heads/wallie/checkpoints/...` form. It compares the exact remote SHA, deletes
with an explicit lease, and confirms absence.

Monitor `session_checkpoint_cleanup` for due, claimed, deleted and blocked intents.
Restore the exact repository/installation connection before retrying a disconnected
candidate. Do not manufacture an absence receipt, clear a tombstone, alter a
publication deadline, or delete refs directly from guessed naming patterns. After
workspace deletion, retained remote history belongs to the repository owner and
requires explicit owner review; tenant cleanup does not guess what to remove.

### Isolated release proof

`pnpm check:db-tests` temporarily enables admission only on the loopback Supabase
project identified by the local CLI, runs the SQL suite, then restores its prior
state. `pnpm check:continuity` runs an opt-in local-DB processor fixture with a
deterministic runner and fake provider/remote transport. It exercises real
lifecycle RPCs, capture/publication, request changes, stale replacement and a fresh
worker process. Neither command enables a hosted project. Use an exclusive test
project; tests deliberately toggle the release revision.

The guarded `scripts/smoke-continuity-release.ts` runs actual lifecycle RPCs with
real Vercel utility sandboxes and the existing `anantjain-xyz/wallie-dev` GitHub
repository (exact numeric identity checked). It never creates a repository. Preview
its plan first; use `--execute` only with a loopback test DB and dedicated fixture
bindings. Each run creates its own test base/drift branches and a clearly labeled
smoke PR targeting that base, never `main`. Guarded pushes cannot delete or update
unrelated refs, and existing refs/PRs are checked afterward. Test history is
retained; do not delete repositories or refs as automatic cleanup. Fixture source
uses `vercel.json` to disable automatic deployment for its test branches. Fence and
checkpoint refs use `refs/wallie/*`. The test leaves Vercel project settings in place.
Operator credentials stay in process memory/environment. It uses
deterministic source edits and manual trusted transport orchestration, not an LLM
or the deployed daemon. Fresh child processes restore persisted inputs and a
prepared publication after the original sandbox has stopped. Retain its safe
SHA/ref/PR/digest receipts and sandbox cleanup evidence with the release review.

## Trusted screenshot capture

Use a Node worker on a host that supports the Chromium sandbox. Install the
browser for the same user that runs the worker. On supported Linux hosts, run
`pnpm exec playwright-core install --with-deps chromium`. The standard worker
container does not include Chromium. Native Workerd reports captures unavailable.

Configure all four values in the Node worker environment.

| Variable                                | Value                                                                         |
| --------------------------------------- | ----------------------------------------------------------------------------- |
| `WALLIE_BROWSER_FIXTURE_BROKER_URL`     | Fixed HTTPS endpoint that resolves independently verified synthetic fixtures. |
| `WALLIE_BROWSER_FIXTURE_BROKER_TOKEN`   | Dedicated bearer token sent only to the broker.                               |
| `WALLIE_BROWSER_FIXTURE_ORIGIN`         | The exact HTTPS origin allowed to serve fixture documents.                    |
| `WALLIE_BROWSER_FIXTURE_APPROVAL_SCOPE` | The exact MCP tool revision UUID and approved operation, separated by `/`.    |

Local fixtures may use HTTP at `127.0.0.1`. The broker endpoint and preview
origin cannot include user information, fragments, or queries. The approval
scope must be pinned in the factory definition and allowed by its live execution
grant before Wallie calls the broker.

The JSON broker request is a `POST` with these fields.

| Field          | Meaning                                                    |
| -------------- | ---------------------------------------------------------- |
| `nonce`        | A fresh UUID for this request.                             |
| `identity`     | Exact `runId`, `attemptCount`, `commitSha`, and `treeSha`. |
| `path`         | The frozen fixture path.                                   |
| `regionTestId` | The one region allowed for this check.                     |
| `policy`       | The fixed value `isolated-fixture-v1`.                     |

The broker independently verifies the exact source and approved synthetic
fixture before echoing those fields. It adds `previewUrl` on the configured
origin at the exact path, `expiresAt` as an ISO timestamp at most 90 seconds
ahead, and `documentSha256` as the lowercase SHA-256 of the standalone UTF-8
HTML. The broker response is limited to 8 KiB. The worker makes one bounded
`GET` for at most 512 KiB of `text/html` without credentials. An optional
short-lived preview ticket can be carried in the preview URL query. Redirects
are rejected on both requests. Chromium receives only the verified HTML at a
separate synthetic origin. Tickets, tokens, and cookies from the fetch never
enter its fresh context.

The fixture may use inline JavaScript to respond to an exact `data-testid`
`click` or expose a target for `expectVisible` inside the approved region.
External resources, network actions, popups, form submissions, and embedded
browser content cannot be used for a passing capture. The fixture must use
synthetic data and mark private and credential-bearing elements with
`data-wallie-private` and `data-wallie-credential`. Wallie also excludes
form controls and the plan's unique `excludedTestIds`. It disables fixture
scripts before final capture, rejects author shadow content, removes excluded
and outside-region nodes, and clips the PNG within a 960×540 viewport.

To run the loopback broker and real-pixel qualification fixture:

```sh
WALLIE_REQUIRE_BROWSER_CAPTURE_TESTS=1 pnpm test src/lib/validation-evidence/browser-runtime.test.ts
```

The fixture clicks through a change, checks the retained pixels for private
canaries, and verifies that a second capture starts with empty cookie and local
storage state. It uses synthetic data and does not require any live account.

### Video recording support

Install FFmpeg with VP8 encoding through libvpx and the matching FFprobe
binary on the Node worker. Point these settings to trusted executables.

| Setting                               | Value                                                             |
| ------------------------------------- | ----------------------------------------------------------------- |
| `WALLIE_BROWSER_VIDEO_APPROVAL_SCOPE` | A factory-approved `<tool revision UUID>/record_video` operation. |
| `WALLIE_BROWSER_FFMPEG_PATH`          | The absolute FFmpeg executable path.                              |
| `WALLIE_BROWSER_FFPROBE_PATH`         | The absolute FFprobe executable path.                             |

Use the same trusted fixture broker, with explicit `video` requests in the
frozen validation plan. The worker encodes only sanitized, clipped images
and verifies the completed WebM before any upload. The output contains a
bounded sequence of half-second frames. Node deployments with missing
encoder tools record video as unavailable while command and screenshot
evidence continue through their existing paths.

With Chromium and FFmpeg installed, verify frame privacy and cancellation by
running `WALLIE_REQUIRE_BROWSER_VIDEO_TESTS=1 pnpm test src/lib/validation-evidence/browser-runtime.test.ts`.

## Heartbeats and activity

- Registration upserts worker start time, heartbeat time, and an empty active
  job list.
- Periodic, claim, and completion paths each publish a snapshot of the
  scheduler's in-flight set. Those writes are not serialized, so an older
  snapshot can commit after a newer one and temporarily omit a live job.
- Heartbeat failure is logged but does not crash the worker.
- Before processing, the worker touches activity on linked active runs.
- Persisting an agent event refreshes the run's `last_activity_at`.
- The stall detector protects jobs advertised by a heartbeat newer than its
  freshness window.
- Graceful shutdown deletes the worker's row. A worker that stops without that
  step (a crash, or a retired host) leaves a stale row. Readers ignore rows
  outside the 60-second freshness window, so a stale row only shows up when
  you list `worker_heartbeats`. Nothing prunes these rows automatically.
  Migration `20261220182200_prune_stale_worker_heartbeats` (now in the schema
  baseline) removed the ones that had built up before it.

During an out-of-order heartbeat window, freshness alone does not prove that
every live job appears in the stored snapshot. A long-running setup or runner
that emits no activity can therefore be treated as unowned and recovered once
its activity exceeds the stall timeout.

There is no public worker health endpoint. The optional [local control socket](worker-container.md#drain-before-a-planned-stop) reports drain status, not application readiness. Service-role-only
`worker_heartbeats`, worker logs, and durable job/run activity are the health
evidence.

## Recovery loops

### Stall detector

The stall sweep (`sweepStalledRuns` in `src/worker/stall-detector.ts`):

1. Pages claimed (`started` or `running`) jobs, scoped to one workspace when
   workspace maintenance runs it.
2. Skips jobs advertised by a worker heartbeat from the last 60 seconds.
3. Loads the remaining jobs' runs, their pinned recovery settings, and each
   workspace's `stall_timeout_ms` and `max_retries`. If any of these reads
   fails, the sweep stops and reports `sweep_incomplete`
   (`recovery_settings_unreadable`) rather than recover at default thresholds,
   whether or not it is scoped to one workspace.
4. Acknowledges an attempt whose exact run already succeeded with
   `complete_session_job_attempt`, reported as `publication_ack_recovered`.
   It leaves an attempt whose run already ended any other way alone.
5. Measures inactivity from the attempt's run `last_activity_at` (or
   `created_at`), or from the job's `started_at` (or `created_at`) for a claim
   with no run. The timeout is the pinned value, then the workspace value, then
   15 minutes. For a benchmark trial the pinned value is the time its run was
   given, and at least three minutes; a trial is never retried.
6. Skips an attempt whose checkpoint publication is `pending` or `claimed` and
   still within its deadline.
7. Calls `fail_stalled_session_job_attempt` with the exact job, attempt and run.
   Under the session, job and run locks, the RPC re-checks ownership and any
   saved publication. It then marks the run `error` and records its failure
   message. It re-queues the job with exponential backoff (capped at five
   minutes) while retries and the execution budget remain, otherwise it marks
   the job `error`. A session that still owns the stage moves to `rejected`.
8. Acts only on a `queued` or `error` outcome. It adds a `worker_error` run
   message, re-reads the run to confirm the retired attempt still owns its
   sandbox, and stops the sandbox.

The RPC is the compare-and-swap boundary. If the attempt published, finished
or was replaced after the sweep's read, it returns `success` or `stale`, and
the sweep leaves the run, its messages and its sandbox alone. A scheduled retry
returns to `in_progress` only after a worker claims it.

A read, write or stop that fails is reported as `sweep_incomplete`, and the
sweep continues with the remaining attempts. A sandbox that could not be
stopped is left to the reaper.

### Linear reconciler

The reconciler reads nonarchived, Linear-linked sessions in unique ID order,
50 at a time. It batches existing links by workspace, reads the current open
provider state span before routing a session. Legacy stage routing applies
the workspace's status-name mappings, the rework and landing stages of the
session's factory, and its exact per-session transition receipt.

- Automation polling uses the canonical issue ID and provider span ID.
  Identifier and UUID links to one issue in the same factory identify the same
  source. State, team, and project filters use provider IDs.
- The first coherent observation establishes a baseline. A subsequent entry
  gets one occurrence per matching published rule. Leaving and returning can
  trigger the rule again when the provider assigns the return a new span ID.
- Unrelated edits and repeat reads of the same span do not rematch rules.
  The first accepted filter payload is retained. Older snapshots cannot move
  the issue watermark backward.
- Each workspace has its own automation cursor. Postgres verifies every link on
  the page, including links with no returned observation, before committing the
  cursor, watermarks, and matching occurrences together. A failed or throttled
  read, or an unreadable configured key, leaves that workspace at its last
  committed page. A short final page resets its cursor to the beginning. Normal
  and workspace-scoped sweeps share the same workspace cursor.
- Lifecycle routing starts at the first linked session each sweep. It reads
  fresh state and can finish later pages while automation is polling its own
  cursor. Automation may reuse fresh observations for links on its current page.
  A nonterminal route outside that page does not retain an automation span.
  If the issue leaves before automation polls its link, that span may be missed.
- Postgres checks the canonical issue watermark under lock before applying
  any lifecycle route. A terminal route also retains its exact span in that
  transaction. A failed or stale write keeps the link available for another
  sweep.

Linear rejects a whole batch when the key cannot read one of its issues, for
example a deleted issue or one in a private team. The reconciler asks again
without the issue Linear names, so the other sessions still sync, and treats the
named issue as a link with no returned observation. Each process skips that
issue for 10 minutes before it tries again with the same key.

A Linear rate limit defers that workspace until the next sweep. The worker only
reads existing links and only considers the current open span. Historical closed spans, issue discovery, and provider
subscriptions are outside this polling path.

### Sandbox reaper

The reaper is independent of stall detection so it can recover resources whose
IDs were recorded on run, capability-check, or Codex device sign-in rows and
later lost their active owner. It gives new resources a creation grace period
and only attempts to stop provider resources that are known to Wallie and are
not protected by an active run, job, recent capability check, or unexpired
sign-in that is still waiting. Device sign-in keeps its flow row when its own
cleanup can't stop the sandbox, so the reaper retries that stop.

A process death after provider allocation but before `onSandboxCreated` records
the ID leaves no Wallie-known row for the reaper to match. Such an unrecorded
resource relies on provider TTL or operator cleanup.

The reaper counts a sandbox as reaped only when the provider confirms the stop.
Each connection reports `listed` (with `stopped` and `stopFailed`) or
`list_failed`. A failed listing, such as a revoked key or a saved key that
cannot be decrypted, is never treated as an empty provider and never stops the
other connections' sweep.

Timer tasks are fire-and-forget. There is currently no mutex preventing a slow
sweep from overlapping its next interval or a manager-triggered maintenance
tick. Worker drain stops new maintenance ticks and waits for callbacks already running.

### Recovery events

The stall sweep, the sandbox reaper, the maintenance checkpoint publication
drain and Cloudflare interrupted-attempt recovery report self-healing as
recovery events. The Node worker, the Cloudflare maintenance workflow, the
Cloudflare dispatcher and its attempt Workflows, and the workspace maintenance
endpoint emit them through `src/lib/worker/recovery-events.ts`. Each
event is one JSON log line: `level: "error"` lines go to `console.error`, and
`level: "warn"` lines go to `console.warn`. A run of quiet retries is then
visible as a pattern. For example, if run activity stops being recorded, every
run is killed at the stall timeout and retried.

Every line has these fields. Treat version 1 as a stable contract for alerting.
Fields can be added. Renaming or removing one requires a new `version`.

| Field     | Value                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------ |
| `kind`    | Always `wallie.recovery`. Match on this field.                                                   |
| `version` | `1`                                                                                              |
| `level`   | `warn` or `error`, fixed per event                                                               |
| `origin`  | `node-worker`, `cloudflare-maintenance`, `cloudflare-dispatch` or `workspace-maintenance`        |
| `at`      | ISO timestamp of emission                                                                        |
| `event`   | One of the events below                                                                          |
| Entity    | `workspaceId`, `sessionId`, `jobId`, `attemptCount`, `runId`, `sandboxId`, `provider` when known |

| Event                            | Level | Fields beyond entity IDs                               | Meaning                                                                                                                                    |
| -------------------------------- | ----- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `stall_retry`                    | warn  | `reason`                                               | A stalled attempt was failed and its job re-queued.                                                                                        |
| `stall_terminal`                 | error | `reason`                                               | A stalled attempt was failed and its job has no retries left.                                                                              |
| `publication_ack_recovered`      | error | —                                                      | An attempt published but its worker never acknowledged it. The worker died mid-protocol.                                                   |
| `publication_adoption_recovered` | warn  | `publicationAttemptCount`                              | Maintenance adopted a saved checkpoint publication its attempt did not finish. The worker died, or its in-attempt push or adoption failed. |
| `stall_rate_high`                | error | `stalled`, `attempts`, `rate`, `threshold`, `windowMs` | Stalls exceed 5% of recent attempts. Emitted only on a sweep that stalled an attempt.                                                      |
| `sweep_incomplete`               | warn  | `sweep` (`stall` or `reaper`), `reason`                | A read, write or stop failed, so the sweep skipped that work. The next sweep retries it.                                                   |
| `orphan_reaped`                  | warn  | `ageMs`                                                | The reaper stopped a known sandbox whose run had finished. A cleanup path missed it.                                                       |
| `orphan_stop_failed`             | error | `ageMs`, `error` (redacted)                            | The provider failed to stop an orphan. It keeps running until the next pass.                                                               |
| `sandbox_list_failed`            | error | `error` (redacted)                                     | A connection's sandboxes could not be listed: the provider refused, or the saved key cannot be decrypted.                                  |

`sweep_incomplete` reasons for the stall sweep are `claimed_jobs_unreadable`,
`worker_heartbeats_unreadable`, `attempt_runs_unreadable`,
`recovery_settings_unreadable`, `publication_ack_failed`,
`invalid_activity_timestamp`, `publication_unreadable`, `stall_recovery_failed`,
`run_message_failed`, `cleanup_ownership_unreadable` and `sandbox_not_stopped`.
The reaper reports `sandbox_ownership_unreadable`.

`sweepStalledRuns` also returns per-sweep `counts`: `claimedAttempts`,
`heartbeatProtected`, `retried`, `terminal`, `publicationAcksRecovered`,
`sandboxesStopped` and `incompleteSteps`. `reapOrphanSandboxes` returns
`reapedSandboxIds`, `stopFailed`, `listFailed` and per-connection outcomes.
`drainCheckpointPublications` returns `adopted`, `failed` and `events`. Only a
maintenance drain (one without `runId`) reports adoptions; an attempt
adopting its own publication is not a recovery.

Cloudflare `recoverAttempt` runs when an attempt Workflow is interrupted or its
dispatch expired. When the attempt's run had already succeeded, it acknowledges
the attempt and emits `publication_ack_recovered` with origin
`cloudflare-dispatch`.

The stall rate's denominator is the set of distinct claimed (`started` or
`running`) attempts that sweeps loaded. The sweep never loads attempts that
finished, so a true share of all recent attempts would need another query.

- The Node worker keeps a rolling one-hour window of distinct attempts across
  sweeps. An attempt that starts and finishes between two sweeps is never seen,
  so the rate can read high.
- A Cloudflare maintenance instance is fresh each tick, so it measures only the
  attempts that its sweep loaded (`windowMs: null`). With fewer than 20 claimed
  attempts, any stall in that sweep exceeds 5%.

### Workspace deletion

Deletion retains the workspace and provider credentials until cleanup finishes.

Workspace deletion drains Wallie-owned sandboxes, private Storage, and database
state. GitHub repositories, commits, branches, and PRs remain repository artifacts.
A live setup request attempts bounded cleanup of the exact ref and PR it created
when admission fails. Process death can leave a visible setup ref or PR for the
repository owner to remove; cleanup does not guarantee rollback across services.

```mermaid
flowchart LR
  Owner[Owner confirms name] --> Fence[Persist deletion fence]
  Fence --> Cancel[Cancel owned generations]
  Cancel --> Sandbox[Stop recorded sandboxes]
  Sandbox --> Storage[Drain workspace Storage prefixes]
  Storage --> Cascade[Hard delete workspace]
  Sandbox -. failure or pending acquisition .-> Retry[Worker retries]
  Storage -. failure .-> Retry
  Retry --> Cancel
```

| State or evidence                                  | Meaning and recovery                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DELETE returns `202`, `deleted: false`             | Deletion was accepted; cleanup remains pending. The owner can retry, and the worker resumes it on the reconciliation interval.                                                                                                                                                                                                                 |
| `workspaces.deletion_requested_at` is set          | New session creation, generation starts/retries, probes, device authentication, and uploads are fenced in the database. Settings mutations return `409`.                                                                                                                                                                                       |
| `workspace_resource_operations` contains a sandbox | Allocation was reserved before calling the provider. Its connection revision is fixed. Changes to that provider's credentials wait until ownership transfers or cleanup succeeds; until then the save answers `409`. A replacement for revoked credentials of the same project or account clears settled and recovery-due acquisitions itself. |
| A recorded sandbox ID cannot be stopped            | Keep its ownership and credentials. Provider errors, missing credentials, or revision mismatches prevent hard deletion, even after the recovery deadline.                                                                                                                                                                                      |
| An exact sandbox cleanup receipt exists            | Rotation/disconnect verified the stop before discarding credentials. Deletion accepts only the receipt for the same workspace, provider, credential revision, and sandbox ID; audit IDs remain intact.                                                                                                                                         |
| An acquisition has no recorded ID                  | Wait through the provider acquisition deadline, requested sandbox lifetime, and a ten-minute allowance. Recovery relies on provider-enforced expiry for this crash window; it cannot discover an arbitrary unreturned ID.                                                                                                                      |
| An upload has an ambiguous outcome                 | Retain its exact bucket/path for five minutes before retry cleanup. Storage metadata writes also honor the deletion fence.                                                                                                                                                                                                                     |

- Both avatar and attachment prefixes are drained in pages, including nested paths, before the database cascade. A failed list/remove keeps deletion pending.
- A reservation that cannot be cleaned up is logged as `[workspace-delete] resource reservation will retry` with its operation ID and reason. Cleanup continues with the other reservations, and the workspace stays until all of them are released. When one has failed, a pass over a workspace ends after 60 seconds.
- Inspect `[workspace-delete] cleanup will retry` and `resource recovery will retry` logs together with the reservation rows. Restore provider access when cleanup cannot proceed; do not delete reservations or credential rows to force completion.
- Legacy sandbox IDs without matching credentials or receipts remain pending. An operator must verify the original provider account and restore its matching encrypted credentials and recorded revision under controlled database maintenance before retrying cleanup. The deletion fence intentionally prevents ordinary settings edits; never fabricate receipts or erase ownership to bypass it.
- The database cascade is one statement under the 8-second service timeout. On a local database, 2,000 sessions took about 5 seconds, and longer than 8 seconds when the machine was busy. A workspace of about 2,000 sessions or more can therefore time out, roll back, and stay pending. The worker's log then shows `cleanup will retry` with a statement timeout; retry when the database is quieter, or finish it by calling `finish_workspace_deletion` as `service_role` from a direct database session with a longer `statement_timeout`.
- During rollout, apply the migration and deploy compatible web/worker versions, then drain older processes before requesting deletion. Older in-flight acquisitions have no reservation record.

### Outbound factory delivery

Open **Governance → Event subscriptions → Inspect deliveries** for the affected
factory and subscription. Compare the stable event ID, current state, last HTTP
status, and next attempt time with the receiving system.

- For a queued retry, let the daemon or configured native relay claim the next
  attempt. A worker restart recovers expired leases. A send interrupted after its
  permit was recorded may appear as **Delivery unconfirmed**.
- Before retrying an unconfirmed send, use the event ID to check whether the
  receiver already applied it. The configured receiver should deduplicate on
  that ID across retries. Select **Retry delivery** when the history shows that
  the attempt is eligible.
- To stop future delivery, revoke the subscription or its backing credential.
  An already permitted send may finish settling. Configure a new subscription
  and verify its destination if the bound authorization needs replacing.
- If a browser loses connectivity, reopen or reload Inbox after reconnect.
  Inspect the exact review artifact before acting. After a machine client
  reconnects, resume with its last conversation cursor and repeat an unconfirmed
  command using its original key and intent.

The [shared-work qualification](../development/verification.md#shared-work-across-browser-api-and-mcp)
exercises these recovery boundaries on a disposable stack.

## Factory outcome projection recovery

Factory managers can pause and rebuild one factory’s flow and delivery
projection, labelled analytics data in the app, from **Data health** on its
**Analytics** page. For an archived factory, the same controls are under
**Reporting** when you manage it from workspace **Settings**. Sessions and
outcome capture continue while projection work is paused. Cost, throughput,
and revert summaries continue to read their authoritative sources.

1. Select the affected factory in **Analytics** and open **Data health**.
   Record **Last update**, **Waiting to be processed**, and **Last failure** when
   present.
2. Select **Pause data updates** to stop processing that factory’s queued
   observations. Select **Rebuild data** to queue a bounded replay of its
   retained facts.
3. Select **Resume data updates**. Leave the existing worker running so its
   maintenance cycle can drain the backlog and finish the rebuild.
4. Reload **Analytics**. A successful rebuild shows **Last rebuild** with its
   completion time, and the status returns to **Current** when pending work is
   clear. Open the affected metric’s evidence with the same filters.

If the status remains **Failed**, use **Next retry** and the worker’s
`factory flow projection` maintenance logs to diagnose the failure.
Failed batches roll back their changes and retry with backoff. Pending facts
and the last coherent snapshot are retained.

The rebuilt result is limited to eligible retained evidence and known capture
coverage. Compare the [metric clocks and limitations](../architecture/factory-outcomes.md#reading-analytics).

## Cancellation and shutdown

User and reconciler cancellation must call the shared cancellation service.
Direct status updates do not close sandbox-attachment and late-write races.

Worker drain and process termination are separate steps:

| State      | Behavior                                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------------------------- |
| `running`  | Claims jobs, handles Cursor sign-ins, and schedules maintenance.                                                           |
| `draining` | Stops new intake; waits for pending claims, owned jobs, Cursor flow release, and running maintenance. Heartbeats continue. |
| `drained`  | No new work; stays alive and heartbeating until stopped.                                                                   |
| `stopping` | `SIGINT`/`SIGTERM` requested; completes the same drain, settles heartbeat writes, deregisters, and exits.                  |

- Use the [local drain command](worker-container.md#drain-before-a-planned-stop) before planned termination on hosts with a short stop deadline.
- A pending claim can return another owned job after drain begins; an empty active-job list alone does **not** prove drain completion.
- Cursor sign-in flows are aborted and released for another worker; pipeline jobs finish normally.
- Each Cursor sign-in poll is one `claim_next_cursor_auth_flow` call. It returns at once when no flow is active; otherwise it expires overdue flows, reclaims flows whose lease lapsed, and claims the oldest waiting flow under one advisory lock.
- Direct `SIGINT`/`SIGTERM` still drains gracefully, including when local control is disabled.

The worker does not impose a separate drain deadline. Sandbox provider timeouts
bound normal execution, while a shorter application deadline would recreate the
orphaned-command window that graceful draining is intended to close.

Crash handlers log a stack and exit nonzero; the host restart policy is
responsible for starting a replacement.

Hard kills, OOM termination, and hosts that do not deliver a graceful signal
still rely on stale-heartbeat detection, retries, provider TTLs, and the reaper.

## Deployment and scaling

- Deploy the web app and worker from compatible code and schema versions.
- The hosted worker is automatically deployed by Cloudflare from its connected
  repository. Routine merges do not need a separate manual worker deployment.
  Verify the Cloudflare deployment's commit/version and effective configuration;
  Vercel deployment and GitHub CI are not evidence of a successful worker deploy.
  See [Production deployment](cloudflare-worker.md#production-deployment).
- Give both runtimes the required shared environment; keep service-role and
  encryption values server-side.
- For the Node daemon, use an always-on host with restart-on-exit.
- Multiple worker processes are safe at the queue-claim layer because the
  database claim uses locks and workspace capacity checks.
- Process concurrency and per-workspace concurrency are independent limits.
- Apply expand/contract database changes so old and new worker versions can
  coexist during a rollout.
- Confirm the deployment system watches every transitive worker owner, not only
  `src/worker/**`.

Cloudflare dispatch and recovery use Workflows rather than process signals.
For native deployment, qualification, and rollback, follow the
[Cloudflare worker guide](cloudflare-worker.md). For a generic Node/container host,
configure direct `SIGTERM` delivery and a 45-minute drain, or explicitly drain and
verify the exact worker before asking a host with a shorter stop budget to replace it.

## Safe troubleshooting

| Symptom                                         | Read-only evidence                                                                                                                               | Safe action                                                                                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Jobs remain queued                              | `get_session_git_continuity_state`, release revision/enrollment, worker startup/fatal logs, heartbeat, `scheduled_at`, connection-mutation state | Inspect pause/fresh-start reason first; explicitly enable the qualified release or create a fresh session; otherwise restore worker/schema or wait for backoff |
| Job remains running                             | Fresh heartbeat ownership, run status, `last_activity_at`, messages                                                                              | Fresh ownership means wait; stale ownership is handled by the stall timeout                                                                                    |
| Session remains `in_progress`                   | Latest job/run status and error, provider connection, capability readiness                                                                       | Fix readiness; cancel active work through the session action when needed                                                                                       |
| Session is `rejected` without reviewer feedback | Latest run error/cancel message and queued retry                                                                                                 | Distinguish recovery parking from human rejection before rerunning                                                                                             |
| Orphan sandbox suspected                        | Recorded provider/revision/ID and reaper/provider logs                                                                                           | Use cancellation or the maintenance path; preserve ownership rows until cleanup                                                                                |
| Linear state is stale                           | Reconciler errors/rate-limit messages                                                                                                            | Run one manager maintenance tick or wait for the next sweep                                                                                                    |
| Connection cannot rotate                        | Active jobs/runs/checks/device-auth or mutation-lock evidence                                                                                    | Finish or cancel related work; do not delete the lock or credential row                                                                                        |

The manager maintenance endpoint runs workspace-scoped stall cleanup and Linear
reconciliation, but its sandbox-reaper call is currently global. A manager can
therefore trigger reaping of eligible Wallie-known resources belonging to other
workspaces. It does not process queued jobs. Treat this cross-workspace reaper
scope as an implementation gap, and do not use the endpoint as a replacement
worker loop.

## Unsafe manual repairs

Avoid:

- Setting jobs to running or success by hand.
- Flipping session phase without its transition owner.
- Deleting active runs, capability checks, provider connections, or ownership
  rows before sandbox cleanup.
- Clearing connection-mutation locks while work may still be active.
- Requeueing canceled jobs outside the guarded retry owner.
- Running destructive database reset or migration commands against a shared or
  hosted project.

Those actions bypass CAS, authorization, retry, cancellation, and resource
ownership invariants.

## Operational proof

A healthy deployment should provide:

1. Successful worker startup and registration.
2. A fresh heartbeat containing the expected in-flight set.
3. A queued test job claimed within the poll interval.
4. Run activity and normalized messages.
5. A reviewable artifact or an actionable terminal error.
6. No surviving sandbox after completion/cancellation beyond provider cleanup
   latency.
7. Recovery of a deliberately interrupted job through stale heartbeat and retry
   in a safe test environment.

## Known operational gaps

- No public worker readiness/health endpoint or code/schema compatibility
  marker exists.
- Periodic recovery sweeps can overlap.
- Heartbeat writes are not serialized, so a stale snapshot can overwrite a
  newer in-flight job set.
- Manager-triggered maintenance invokes the sandbox reaper without a workspace
  filter.
- The reaper cannot discover a sandbox whose provider ID was never recorded on
  a run or capability-check row.
- Native Cloudflare SDK transports and all twelve combinations still require
  live qualification before production dispatch is enabled.

Keep these visible during deployment work; do not silently describe the desired
future state as current behavior.

The worker passes its absolute attempt deadline into the publication RPC. PostgreSQL checks wall-clock time after ownership locks and after writes, rolling back the artifact and success transition if a lock wait crosses the deadline. Aborting the HTTP request alone is insufficient. Timed-out runs retain the controlled deadline reason in their visible run history. Deploy the forward deadline migration before updated workers; the optional RPC argument permits older workers during rollout.
