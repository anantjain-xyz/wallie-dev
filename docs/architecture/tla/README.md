# Session lifecycle TLA+ model

`SessionLifecycle.tla` models one Wallie session: its phase, its job queue, its
runs, its artifact pointer, and the pending-review gate. Each action is one
database transaction and transcribes the guards of the RPC named in its comment,
as applied by every migration in `supabase/migrations/`. Stale workers and the
stall detector are covered. Linear rerouting, workflow joins, execution budgets,
leases, deadlines, and sandbox cleanup are left out. Re-run TLC after changing
the session, job, or run RPCs.

## Run it

Java 17 or later is required. From the repository root:

```bash
pnpm check:tla
```

`scripts/tla/run-tlc.sh` downloads the pinned `tla2tools.jar` into the
git-ignored `.wallie/tla/` and checks its SHA-256 before running TLC. It then
runs two configurations:

| Configuration                  | Expected result                                       |
| ------------------------------ | ----------------------------------------------------- |
| `SessionLifecycleMustFail.cfg` | Violates `NoReviewWhileGenerating` (TLC exit code 12) |
| `SessionLifecycle.cfg`         | No error                                              |

To run one configuration:

```bash
scripts/tla/run-tlc.sh SessionLifecycle.cfg
scripts/tla/run-tlc.sh --expect-violation NoReviewWhileGenerating SessionLifecycleMustFail.cfg
```

`TLC_WORKERS` sets the worker count (default: all cores). `TLC_JAVA_OPTS` passes
extra JVM options.

## The must-fail check

A model can pass because it no longer reaches the states an invariant guards.
`SessionLifecycleMustFail.cfg` sets `ClearGateOnStart = FALSE`, which replays
the race that `start_session_job_attempt` closes by calling
`internal.clear_session_pending_review`. TLC
must find a `NoReviewWhileGenerating` counterexample. The check fails if TLC
passes, reports a different violation, or exits with any other error.

## CI

The `TLA+ Model Check` workflow (`.github/workflows/tla.yml`) runs both
configurations on pull requests and main pushes that change
`supabase/migrations/`, this directory, `scripts/tla/`, or the workflow. It can
also be started manually. It is not a required check.

## Drift fence

The model is a hand transcription, so a guard can change in SQL while the model
stays the same. `pnpm check:tla-fence` catches that. It needs a migrated
database (`supabase start`) and runs in the `database-tests` CI job right after
the generated-types check.

- `functions.txt` lists every SQL function the model or this README names, plus
  the callees that implement their guards: the renamed wrapper chains (public
  to internal, `_before_*`, `_with_*` and `_without_*`, overloads) and the
  helpers that read or write the pending-review gate. Signatures are written as
  `oid::regprocedure::text` renders them with `search_path = pg_catalog`, for
  example `public.claim_next_agent_job(integer)`.
- `functions.sha256` holds a SHA-256 per listed function. The hash covers
  `prosrc` with line endings normalized and its ends trimmed, plus the
  identity arguments, return type, language, `prosecdef`, `proconfig`, and
  volatility. It does not use `pg_get_functiondef`, whose formatting can differ
  between Postgres versions; `prosrc` is stored verbatim. Whitespace is not
  folded, because it can be significant inside string literals, so any edit to
  a body, including re-indenting or a comment, changes the hash.

The check fails when a listed function's hash changed, when a listed function
is missing from the database, or when the list and the manifest disagree. When
it fails:

1. Re-read the action in `SessionLifecycle.tla` that names each changed
   function. Update the model and run `pnpm check:tla`, or write "no model
   impact" in the pull request description with the reason.
2. If a function was renamed or re-signed, update `functions.txt` to the
   functions that now carry the guard.
3. Regenerate the manifest and commit it:

   ```bash
   pnpm check:tla-fence --write
   ```

On failure the check also prints the regenerated manifest on stdout, so it can
be copied from a CI log. `--db-url <url>` selects another local database; the
default is the local Supabase database on port 54322. The rules live in
`src/lib/verification/tla-function-fence.ts`.

`unarchiveSession` (the `Unarchive` action) is a guarded `UPDATE` in
`src/lib/pipeline/archive.ts`, not a SQL function, so the fence does not cover
it. Callers outside the model's scope, such as factory workflow joins and Slack
review actions, are not listed either.

## Runtime invariants

TLC checks the invariants against the model. `internal.runtime_invariant_violations()`
(in the schema baseline, `supabase/migrations/20260422000000_init.sql`) checks
the same invariants against real rows. It returns one
`(check_name, entity_id, detail)` row per violation, and every `detail` names
the `sessionId`. It is read-only, `SECURITY DEFINER` with an empty
`search_path`, and only `service_role` can execute it.

The model's variables map to tables as follows:

| Model      | Rows                                                                                                           |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| `phase`    | `sessions.phase_status`                                                                                        |
| `archived` | `sessions.archived_at is not null`                                                                             |
| `stage`    | `sessions.current_stage_id`                                                                                    |
| `ver`      | `sessions.current_artifact_version`                                                                            |
| `curArt`   | `sessions.current_artifact_id` (0 is null)                                                                     |
| `jobs`     | `agent_jobs` of the session. A model `running` job is `started` or `running`; active is queued/started/running |
| `runs`     | `agent_runs` with an `agent_job_id`. The placeholder's null `attempt_count` is model attempt 0                 |
| `gate`     | `session_pr_sync.pending_review_artifact_id` (0 is null or no row)                                             |
| `wk`       | Worker memory and `worker_heartbeats`. No model invariant reads it                                             |

| Check                          | Model invariant or source                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `OneActiveJob`                 | `OneActiveJob`. `agent_jobs_active_session_idx` enforces it; the check is a backstop                 |
| `ReviewHasArtifact`            | `ReviewHasArtifact`                                                                                  |
| `NoStrandedInProgress`         | `NoStrandedInProgress`. Members of a running or paused factory workflow are exempt                   |
| `FrozenHasNoWork`              | `FrozenHasNoWork`                                                                                    |
| `NoReviewWhileGenerating`      | `NoReviewWhileGenerating`. Any started or running job-owned run counts                               |
| `SuccessJobHasSuccessRun`      | `SuccessJobHasSuccessRun`                                                                            |
| `RunningRunHasRunningJob`      | `RunningRunHasRunningJob`                                                                            |
| `StaleQueuedJob`               | Ready to claim for over 1 hour: two `DEFAULT_WORKER_JOB_TIMEOUT_MS` (30 minutes)                     |
| `UnsweptStalledJob`            | Claimed, no heartbeat within 60 s (`FRESH_WORKER_HEARTBEAT_MS`), idle past the stall timeout + 5 min |
| `OverdueCheckpointPublication` | Pending or claimed more than 5 minutes past `deadline_at`                                            |
| `RetryLimitExceeded`           | `attempt_count`, less release deferrals and workflow resumes, above `max_retries + 1`                |
| `RepairBudgetExceeded`         | `sessions.execution_repair_attempts` above the pinned `maxRepairAttempts`                            |

A heartbeat counts for `UnsweptStalledJob` only when it names the claimed
attempt, or comes from an older worker that lists job ids without attempts.

`ApprovedIsTerminal` is not checked: Linear Rework re-runs an approved,
unarchived session.

Two scope limits cover what the model leaves out. Factory workflows dispatch
their members' work from workflow obligations: pausing retires running
attempts without parking the session, maintenance requeues one obligation at a
time after resume, and canceling optional branch work leaves the child in
progress. Runs without an `agent_job_id` predate the job queue.

The 5-minute allowance covers the Cloudflare maintenance workflow, which runs
its steps one after another with a 5-minute step timeout. The stall timeout and
`max_retries` resolve like the stall detector: the pinned agent settings, then
the workspace setting, then 15 minutes and 3 retries. `RetryLimitExceeded`
skips an unpinned job when the workspace `max_retries` changed after the job
was created, since the limit the job ran under is then unknown.

### Test oracle

`pnpm check:db-tests` runs each pgTAP file through
`src/lib/verification/invariant-oracle.ts`. The generated copy records the
violations present before the file starts, then asserts before `finish()` that
the file left no new violation on a session that has an `agent_jobs` row.
Fixture sessions without any job are ignored, because many files insert bare
sessions to test something else; the production monitor ignores nothing. A
constraint trigger deferred to commit would not help: most files roll back.

A file opts out on a line of its own, with a reason:

```sql
-- invariant-oracle: allow RunningRunHasRunningJob -- the fixture keeps a running run after its job fails
-- invariant-oracle: skip -- this file builds violating states on purpose
```

`allow` ignores the named checks; `skip` runs the file unchanged.
`src/lib/verification/invariant-oracle.test.ts` pins the list of opt-outs, so
a new one is a reviewed change.

### Production monitor

`public.record_runtime_invariant_violations()` (service role only) records the
current violations in `internal.invariant_violations`, resolves the ones that
disappeared, and returns only the new ones. A violation that returns opens a
new row. The Node worker calls it every 5 minutes, and the Cloudflare
maintenance workflow once per five ticks (`src/worker/invariant-monitor.ts`).
Each new violation is logged once as a JSON line on `console.error`:

```json
{
  "event": "invariant_violation",
  "check": "ReviewHasArtifact",
  "entityId": "…",
  "firstSeenAt": "…",
  "detail": { "sessionId": "…" }
}
```

The monitor never changes lifecycle rows, so legacy rows that violate a check
are reported without blocking other work.
