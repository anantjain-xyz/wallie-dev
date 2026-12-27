# Execution Budgets and Usage Accounting

Wallie can pin a versioned execution policy to each new session. The policy bounds automated repair and normalized provider accounting without changing pipeline stages, checkpoint lineage, artifact review, or PR delivery readiness.

## Policy identity and lifecycle

- Workspace owners and admins edit a factory's execution policy on **Factory → Environment → Policies** (`/w/<slug>/policies?factory=<id>`). It is a section of that factory's definition draft: saving stages the requirements in the draft, and publishing the draft in **Runtime & Releases** creates the immutable `execution_policy_revisions` row and pins it in the activation transaction. Workspace → Integrations → Agent runtime still edits the default factory's policy through the same draft until it moves; it links to the default factory's Policies page.
- A legacy workspace without a factory definition edits its workspace-wide policy in Workspace → Integrations. Each save there creates an immutable `execution_policy_revisions` row with optimistic revision checks.
- A session pins `execution_policy_revision_id` at creation. Editing a policy affects only later sessions; it never rewrites an existing session's limits or clears exhaustion.
- A legacy session with no policy remains unlimited. The migration does not invent historical repair counts or usage measurements.
- Every policy requires `maxRepairAttempts` (0–100) and `maxExecutionMs` (1 second–24 hours). `maxTotalTokens` and `maxCostUsd` are optional.
- Exhaustion stores its first durable code, time, observed/limit details, and policy identity on the session. `repair_attempts`, `elapsed_execution`, `tokens`, `tokens_unavailable`, `spend`, and `spend_unavailable` are separate reasons.
- A rejection that the budget refuses to rerun still commits its feedback batch, without a job or run. `phase-action` then answers with `feedbackBatchId` and `executionExhausted: true` instead of revision ids, and the session page and bot cards say that the feedback was saved and no rerun was queued.
- Final artifact approval and manual PR delivery remain available. An exhausted session cannot start or enqueue another execution; archive and cancellation remain available.

## Repair and elapsed semantics

A repair is a manual retry, reviewer-requested revision, Linear rework/continuation, automatic retry, [automatic CI repair](delivery-policy.md#automatic-ci-repair), or [automated-review comment repair](delivery-policy.md#automated-review-comment-repair). Normal stage advancement is not a repair.

- An automatic repair job (CI, reviewer comments, or both in one repair) is inserted with `is_repair = true`, so its insert trigger reserves the attempt under the same session → job → run locks. When the budget refuses (or `repair_attempts` is already exhausted), no job is created: the repair is recorded as `skipped` (`execution_budget_exhausted` with the exhaustion code) and the hold releases to the human with `automatic_repair_budget_exhausted`. Each started repair records the used/limit snapshot. Independent of any policy, a stage gets at most three automatic repairs in total, whatever their reason, and at most one per PR head, so sessions without an execution policy are still bounded. Replying on and resolving reviewer threads after a repair is not agent execution and reserves nothing.

- Creating a new repair job reserves one attempt. Adopting the same active job reserves nothing.
- Automatic requeue reserves one attempt in `fail_session_job_attempt`, including a runless setup failure. Proven release-only deferrals retain their existing credit and are not repairs.
- A repair job that is admitted with the final slot may finish. A later repair request marks `repair_attempts` and creates no job.
- Reservation, enqueue adoption, automatic retry, and final start validation serialize on the existing session → job → run locks. Claim identities are never decremented or reused.
- A trigger on `sessions` refuses any write that raises `execution_repair_attempts` above the pinned `maxRepairAttempts` (SQLSTATE 23514), whichever RPC performs it. New or redefined RPCs read the budget through `internal.session_repair_budget_state(session_id)` rather than repeating the `>= maxRepairAttempts` comparison.
- Elapsed execution is the sum of `finished_at - started_at` for completed runs plus database-clock elapsed for the active run. Queue time and human-review idle time do not count.
- The processor uses the earlier of the worker deadline and remaining session elapsed budget. Expiration cancels the exact attempt and records the reason without another repair.

## Usage provenance

Each started run has independent token and cost provenance:

| State         | Meaning                                                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| `measured`    | The provider CLI explicitly reported the value. Explicit zero is valid.                                         |
| `estimated`   | A bounded estimate with a required estimation revision. A later measured value replaces rather than adds to it. |
| `unavailable` | No trustworthy total exists. Stored numeric totals remain `NULL`; they are never zero.                          |

Run cost provenance has no priced state. Benchmark comparisons can derive a separate **priced** cost from a trial's measured tokens and a workspace model price pinned at freeze; it never changes a run's recorded cost, session or workspace aggregates, or budget enforcement. See [model prices](./benchmark-suites.md#model-prices).

`record_session_run_usage` is service-only and fenced to the exact `(job_id, attempt_count, run_id)`. It runs before checkpoint publication and on unsuccessful completion, so failure and cancellation do not discard reported usage. A measured value cannot be downgraded to an estimate. Terminal runs record finalization time and a fixed unavailable reason where needed.

Workspace and session aggregates derive from run rows, including successful, failed, and canceled executions. Queued unstarted placeholders are excluded. Known values are summed once; unavailable coverage and estimated contributions are explicit. Partial aggregates use `+` and a partial/estimated label rather than presenting unknown data as complete or `$0.00`.

## Provider support

Sandbox setup currently installs largely unpinned CLIs. This matrix describes the event shapes Wallie parses, not a guarantee about every future CLI release.

| Provider    | Token evidence                                                                                                                                                               | Cost evidence                                                                    | Turn/token CLI limits                                                   | Reporting and enforcement                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Codex       | `turn.completed` / `result` `usage.input_tokens` and `output_tokens`, when complete and valid                                                                                | Unavailable                                                                      | No verified `maxTurns` or `maxTokens` option is supplied                | Terminal usage is measured reactively; attempts and elapsed remain enforceable                      |
| Claude Code | Successful and unsuccessful `result` `usage.input_tokens` plus `cache_read_input_tokens` and `cache_creation_input_tokens`; `output_tokens`                                  | Provider-reported `result.total_cost_usd`                                        | `--max-turns` is not passed; no verified `maxTokens` option is supplied | Terminal usage/cost are measured reactively; attempts and elapsed remain enforceable                |
| OpenCode    | Aggregated `step_finish.part.tokens.input` plus `tokens.cache.read` and `tokens.cache.write`; `output`. Any malformed step or aggregate overflow makes the total unavailable | Aggregated `step_finish.part.cost` only when every usage-bearing step reports it | No verified `maxTurns` or `maxTokens` option is supplied                | Steps are aggregated into a terminal measured snapshot; attempts and elapsed remain enforceable     |
| Pi          | Aggregated assistant `usage.input` plus `cacheRead` and `cacheWrite`; `output`. Any malformed response makes the total unavailable                                           | Aggregated `usage.cost.total` only when every response reports a cost            | No verified `maxTurns` or `maxTokens` option is supplied                | Responses are aggregated into a terminal measured snapshot; attempts and elapsed remain enforceable |
| Cursor      | Unavailable in the current adapter                                                                                                                                           | Unavailable                                                                      | No verified `maxTurns` or `maxTokens` option is supplied                | Attempt and elapsed limits only                                                                     |

The processor passes the remaining token ceiling through `AgentRunnerStartInput.maxTokens` for adapter forward compatibility. No current CLI adapter has a verified max-output-token option, so Wallie does not claim proactive token enforcement. Terminal-only telemetry cannot prevent the final in-flight provider request from crossing a cap. It does prevent publication, automatic retry, and later execution after the measured excess is recorded.

When a token or spend cap is configured, finalized unavailable telemetry is not budget compliance. The first execution may run using the mandatory attempt/elapsed limits; finalization then records `tokens_unavailable` or `spend_unavailable` and blocks subsequent execution. Subscription/non-metered credentials must not be presented as zero spend.

## Canonical owners

- `src/lib/execution-policy/contracts.ts` and the execution-policy API: strict versioned configuration.
- `src/features/settings/execution-policy-section.tsx`: manager editor and read-only policy view, mounted on the factory Policies page (`src/features/factory-policies/factory-policies-view.tsx`) and, for the default factory, in Workspace → Integrations.
- `supabase/migrations/20260422000000_init.sql` (`execution_policy_revisions` and the budget RPCs): immutable revisions, session pins, reservations, exhaustion, usage provenance, and run-derived aggregates.
- `src/lib/pipeline/execution-budget.ts` and `processor.ts`: remaining deadlines, adapter limits, fenced telemetry, and reactive exhaustion.
- `src/lib/agent-runner/usage.ts`: finite/nonnegative provider normalization.
- `src/features/wallie/run-activity.tsx` and Workspace → Usage & retention: measured, estimated, partial, pending, and unavailable presentation.

Required regression coverage includes adapter fixtures, `execution_budgets.sql`, `execution_budgets_concurrency.sql`, processor cancellation/reactive-exhaustion tests, and missing-usage UI tests. Run the full `pnpm check` gate and desktop/390px browser proof for UI changes.
