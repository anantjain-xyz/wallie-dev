# Versioned delivery policy and verification records

OP-505 establishes the configuration and persistence contract for milestone 7.
It does not collect GitHub state or execute validation by itself. [OP-506 collects GitHub observations](github-pr-verification.md), OP-507
captures execution evidence, and OP-508 evaluates readiness and enforces the
final-approval delivery gate. Approving the final stage then squash-merges the
canonical PR unless the pipeline opts out; see
[Merge on approval](pipeline-worker-lifecycle.md#merge-on-approval).

## Configure a pipeline

Workspace owners and admins edit a factory's delivery policy on **Factory →
Environment → Policies** (`/w/<slug>/policies?factory=<id>`). There it is a
section of the factory definition draft: saving stages it, and it applies to new
sessions only after the draft is published in **Runtime & Releases**. A legacy
workspace whose default factory has no definition edits its workspace-wide
delivery policy in **Workspace → Integrations → Delivery policy**, which saves
pipeline policies directly through the API below.
A policy belongs to a pipeline, not a stage name. Code delivery always
requires a canonical session PR. Analysis work can explicitly use `analysis`,
which supports `not_applicable` without a repository or PR.

The initial form is an unsaved draft. It has no effect until saved. Every field
is required in the stored version-1 object, including deliberately empty check
and evidence lists and zero approvals. Unknown fields and versions are rejected.
No configuration is inferred from legacy stage names or artifact approvals.

The authenticated API is:

- `GET /api/workspaces/{workspaceId}/delivery-policy?pipelineId={pipelineId}`
  returns `{ policy: null }` when no policy exists.
- `PUT /api/workspaces/{workspaceId}/delivery-policy` accepts
  `{ pipelineId, expectedRevision, requirements }`. `expectedRevision: 0` creates
  the first revision. A stale save returns 409; reload the current policy before
  retrying. The authenticated user supplies no actor or workspace authority in
  the request body.

The database uses `PT409` for a stale revision so the REST transport returns a
semantic conflict without treating it as a serialization failure. See
[PostgREST custom HTTP status errors](https://docs.postgrest.org/en/stable/references/errors.html#raise-errors-with-http-status-codes).

```json
{
  "version": 1,
  "deliveryMode": "code",
  "requiredChecks": ["check:fast", "test"],
  "minimumApprovals": 1,
  "requireCodeOwnerReview": false,
  "requireResolvedThreads": true,
  "requiredEvidence": ["smoke"],
  "freshnessSeconds": 3600,
  "requireArtifactApprovalForDelivery": true
}
```

Check/evidence names are exact, case-sensitive identifiers, unique within each
list (at most 100 names, 1–200 characters each). Approval counts range from 0 to
20; the collector counts current-head approvals from people who can push, so the
minimum works without a GitHub rule that requires reviews. Freshness ranges from
60 seconds to seven days. Empty lists mean that the manager explicitly
configured no additional named requirement of that kind.
Repository rules still need reconciliation by the GitHub collector/evaluator.
An empty list never waives canonical PR identity, GitHub access, freshness, or
known state.

## Policy decision table

These are the semantics that the collectors and the readiness evaluator
honor. Persisting this policy alone does not implement the decision algorithm;
the table below is enforced by the evaluator and gate described above.

| Condition                                                                                       | Required interpretation                                                                              |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| No policy, malformed policy, unsupported version, or no observation                             | Unknown; never infer a successful history                                                            |
| Explicit analysis policy with no repository/PR                                                  | Not applicable; no synthetic PR or merge                                                             |
| Code delivery without a canonical PR/checkpoint/complete identity                               | Cannot be Ready; a successful code observation cannot be recorded without identity                   |
| GitHub access missing/revoked or pagination/information incomplete                              | Unknown or blocked; cannot imply successful checks or review                                         |
| Any named required check absent/pending/failing                                                 | Checking or blocked; absent is not success                                                           |
| Required approval count or code-owner review not satisfied                                      | Blocked                                                                                              |
| Resolved threads required, and blocking feedback remains                                        | Blocked; a revision alone does not resolve feedback                                                  |
| Any named evidence absent, failing, or for different commits                                    | Blocked                                                                                              |
| Policy revision, repository, PR epoch/number, head/base, checkpoint, or review revision differs | Previous decision is stale; re-observe/re-evaluate                                                   |
| Observation older than configured freshness                                                     | Previous decision is stale even when checks previously passed                                        |
| Every requirement known and satisfied for current identity                                      | Eligible for Ready, independently of generic artifact approval                                       |
| `requireArtifactApprovalForDelivery` enabled                                                    | Final delivery approval requires both current artifact approval and independently verified readiness |
| PR merged/closed                                                                                | Merged/closed only from authoritative GitHub observations; artifact approval never implies either    |

`unknown`, `checking`, `blocked`, `ready`, `merged`, `closed`, and
`not_applicable` are a separate database enum from `phase_status`. No build,
review, or land slug has special meaning here. Artifact approval is deliberately
absent from the readiness inputs, avoiding a circular approval gate.

## Readiness evaluation and the delivery gate

`src/lib/pipeline/pr-readiness.ts` owns the deterministic evaluator. It reads
only stored state — the completed GitHub observation behind
`session_pr_refresh_queue.last_observation_id`, the accepted checkpoint and
canonical PR epoch, the current policy revision, the session's artifact review
revision, open blocking review threads, and the OP-507 harness receipts bound to
the accepted commit — and derives one decision per dimension:

| Dimension                    | Derived from                                                                                     | Unknown fails closed as                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| GitHub access                | the collector's attested `githubAccess` plus repository/installation availability                | `github_access_unavailable`, `github_repository_archived`, `github_installation_suspended`                   |
| Identity / synchronization   | policy revision, PR epoch/number, sync status, checkpoint, PR head                               | `pr_epoch_changed`, `pr_head_checkpoint_mismatch`, …                                                         |
| Observation currency         | a clean (`current`) refresh queue and the consumed observation's age within configured freshness | `github_refresh_pending`, `github_refresh_failed`, `github_observation_expired`, `github_observation_future` |
| Required checks              | the collector's check outcome                                                                    | `github_checks_not_passed`                                                                                   |
| GitHub reviews               | the collector's review outcome                                                                   | `github_reviews_not_passed`                                                                                  |
| Threads                      | collector threads plus open Wallie blocking feedback                                             | `artifact_blocking_feedback_open`                                                                            |
| Named evidence               | revalidated harness receipts for the exact accepted commit                                       | `evidence_missing`/`_stale`/`_failed`/`_unavailable`                                                         |
| Mergeability and draft state | the collector's mergeability plus the authoritative draft flag                                   | `github_pr_draft`, `github_mergeability_not_passed`                                                          |

A decision is `ready` only when every dimension is `passed`; `merged` and
`closed` come only from the authoritative PR state; anything unknown is
`unknown`, never success. The evaluator records its decision through the same
service-only observation/result RPCs, bound to the exact repository, PR epoch
and number, head/base SHA, checkpoint run, policy revision, and artifact review
revision it consumed, with `observed_at` from the evaluation moment. The
payload also records `sourceObservationId` — the exact completed GitHub
observation the evaluation consumed — so a decision evaluated from a
superseded collection is distinguishable from one bound to the latest
completed observation. The currency checks mirror the delivery gate, so the
review-time summary never shows Ready where the gate would reject.

The worker's reconciliation drains `reconcilePrReadiness` after each GitHub
refresh cycle. Archived sessions are excluded before the batch limit — their
queue rows stay `current` forever with old timestamps and would permanently
occupy the batch — and already-consumed work is skipped without occupying an
evaluation slot, so completed history cannot starve active sessions. The
approval path (`handleApproval`) evaluates and records once more immediately
before the gated RPC, so the gate validates a decision bound to the current
identity.

### The final-approval gate

`internal.assert_delivery_readiness_gate` runs inside `approve_session_stage`
after its session lock, so every readiness-invalidating writer — refresh
enqueue/finish, publication, rejection, review writers — serializes with it.
It applies only when the session's pipeline has a current **code** policy with
`requireArtifactApprovalForDelivery` enabled **and** the approved stage is the
final selected stage. The gate then requires the newest `ready` decision from a
`readiness`-source observation to still be `is_current` per
`session_pr_verification_currentness`: same repository, canonical PR epoch and
number, head and base SHA, accepted checkpoint, policy revision, artifact
review revision, within configured freshness, consuming the latest completed
GitHub observation of a clean refresh queue. The decision's recorded
`sourceObservationId` must equal the queue's current `last_observation_id`:
the currentness view's created-at ordering alone cannot tell that a refresh
landed between the evaluator's read and its recording with unchanged
head/base SHAs, so the gate binds the accepted decision to the exact
observation it consumed. A missing or absent `sourceObservationId` fails
closed.

- No policy, an `analysis` policy, or a policy without the approval gate:
  approval proceeds without a PR gate; `not_applicable` is the analysis
  outcome and never a code state.
- Missing, stale, or blocked readiness raises `PT428`; the phase-action route
  maps it to a deterministic conflict. A stale review token still raises
  `PT412` first.
- Approval of a non-final stage never consults readiness; a configured final
  approval validates the current artifact and readiness atomically in one
  transaction.
- The reviewer sees the server-owned readiness summary beside the blocking
  count through `GET /api/sessions/{sessionId}/approval-review`, which adds a
  `delivery` object derived from the same evaluator. Clients cannot submit a
  readiness value anywhere; every decision is server-derived.

The readiness gate itself never merges. A final approval that passes it queues
a squash merge of the reviewed head in the same transaction, unless the
pipeline turned **Merge the pull request when the last stage is approved** off,
the policy is `analysis`, or the factory lands through a land stage; see
[Merge on approval](pipeline-worker-lifecycle.md#merge-on-approval). `merged` and
`closed` still appear only from authoritative GitHub observations, and manual
successor PRs remain the only path after a close or merge. Reviewers inspect the live decision,
blocker sources, validation receipts, and a bounded canonical diff in the
[session review evidence surface](review-evidence.md).

## Review-ready hold

A code pipeline can hold a session's review gate until its canonical PR is
**review-ready**, so reviewers and notifications are not asked to look at a PR
whose CI is still running. It is off by default and has no effect on `ready`,
on `internal.assert_delivery_readiness_gate`, or on any version-1 policy.

### Opting in

Workspace owners and admins use **Factory → Environment → Policies →
Review-ready hold** for the factory's pipeline (or, for a default factory that has
no definition yet, **Workspace → Integrations → Delivery policy → Wait for checks
before review**).
The Policies page labels it "Applies immediately". The setting is a separate, live, per-pipeline
row in `pipeline_review_ready_settings` (`hold_until_review_ready`, default
`false`; `settle_timeout_seconds`, default 1800, bounded to 300–14400). It is
not a delivery policy version: a new policy version would have changed the
strict version-1 schema, its SQL validator, the delivery gate, and every
parser, while this setting only changes when the review gate opens. A missing
row means off, and the hold applies only while the pipeline also has a current
**code** delivery policy (pinned or live, the same way readiness resolves it).
In factory mode the setting still saves immediately; it is not part of the
factory draft.

- `GET /api/workspaces/{workspaceId}/review-ready-hold?pipelineId=…` reads
  through RLS and returns the default-off setting with `revision: 0` when none
  is saved.
- `PUT /api/workspaces/{workspaceId}/review-ready-hold` accepts
  `{ pipelineId, expectedRevision, holdUntilReviewReady, settleTimeoutSeconds }`
  and calls the service-only `save_pipeline_review_ready_hold` RPC, which locks
  the pipeline, requires an active human owner/admin (`42501`), checks bounds
  (`22023`) and the expected revision (`PT409` → 409), and upserts the row.

### What review-ready means

`evaluateReviewReadiness` shares the readiness evaluator's core and the same
stored GitHub observation. Review-ready is everything `ready` requires except
human review: minimum approvals, code-owner review, an unknown/required review
decision, and GitHub's `BLOCKED` merge state (which only reflects those) are
dropped. Explicit requested changes still block. In addition, **every** check
run, commit status, and latest workflow run on the PR head must be finished
and non-failing (see the [collector's all-checks summary](github-pr-verification.md#all-checks-summary)).
An observation without that summary, or with one for another SHA, is never
all green (`github_all_checks_unobserved`); a head with nothing reported yet
waits (`github_head_checks_not_reported`). Merged/closed come only from the
current PR identity. An observation of another head (a superseded
checkpoint, a predecessor epoch, or a PR head collected before the canonical
push landed: `checkpoint_changed`, `pr_epoch_changed`,
`pr_head_checkpoint_mismatch`) contributes none of its own blockers: only current-state blockers remain, so the hold waits for
an observation of the current head rather than holding or releasing on another
head's checks.

### Blocker classes

`src/lib/pipeline/review-ready.ts` classifies every blocker code the evaluator
and collector emit (a unit test scans both sources):

| Class        | Meaning                                 | Examples                                                                                                                                   |
| ------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `wait`       | Resolves on its own                     | `github_check_pending`, `github_required_check_pending`, `github_head_checks_not_reported`, `github_refresh_pending`, `checkpoint_changed` |
| `repairable` | An agent run could fix it               | `github_check_failed`, `github_workflow_failed`, `github_review_threads_unresolved`, `github_merge_conflict`, `evidence_failed`            |
| `human_only` | Needs a person, or the state is unknown | `github_changes_requested`, `github_pr_draft`, `github_access_unavailable`, `github_rule_unsupported`                                      |

Unknown codes are `human_only`. Human-only codes that describe an unknown or
unavailable state (access, protection, provenance, refresh failure, umbrella
`*_not_passed` codes, missing policy) are marked fail-open: the hold releases
at once rather than waiting behind them.

### Hold lifecycle

The hold extends the [pending-review gate](git-checkpoint-lineage.md#review-ready-hold).
Every existing promotion site still calls `internal.promote_session_pending_review`;
it now starts or keeps a hold instead of promoting only when the PR sync row is
`synced`, the epoch is open with a PR number, the pending artifact is the
session's current artifact, the session is `in_progress` and not archived,
continuity is enabled, and the pipeline is opted in. Every other state promotes
exactly as before (fails open). While held, the session stays `in_progress`,
no `review_ready` message or notification is sent, and `session_pr_sync`
records `review_hold_started_at`, `review_hold_deadline_at` (settle window from
the PR sync), the latest classified blockers, and later the outcome.

The worker (`reconcileReviewReadyHolds`, run after PR readiness in both the
Node worker and Cloudflare maintenance) evaluates each active hold and calls
`settle_session_review_hold`:

| Evaluation                                                                  | Decision       | Result                                                     |
| --------------------------------------------------------------------------- | -------------- | ---------------------------------------------------------- |
| Review-ready                                                                | `review_ready` | Promote; outcome `review_ready`                            |
| Any wait blocker, no fail-open blocker                                      | `hold`         | Record blockers; past the deadline, promote as `timed_out` |
| Only repairable/human-only blockers                                         | `not_waiting`  | Promote; record blockers                                   |
| Merged/closed, unknown state, missing/non-code policy, any evaluation error | `fail_open`    | Promote; record the reason                                 |

The evaluation carries at most 64 blockers. When a head has more than that
(a large CI matrix), unknown-state and wait blockers are kept ahead of
human-only and repairable ones, so a long list of failed checks cannot hide
that another check is still running. The decision is made from that list; the
blockers stored on the hold are then cut in the same order to fit the 16 KiB
the settle RPC accepts.

`release_expired_pending_pr_reviews` (already swept by both runtimes) releases
holds whose deadline passed as `timed_out`, and holds whose pipeline opted out
or lost its code policy at once, so a stopped worker or stuck refresh cannot
hold a session past its deadline. Pausing continuity releases every gate.
Cancel and archive clear the gate; the hold closes as `canceled` and a late
settle returns `not_held`.

Atomicity follows the existing lock order: session (`for no key update`) →
`session_pr_sync` (`for update`). `settle_session_review_hold` rechecks the
active hold, the pending artifact, and the session state under those locks and
promotes through the original promotion body, so promotion happens once and
the `review_ready` message keeps its idempotency key. A `review_ready` release
is additionally bound to the refresh queue's latest completed GitHub
observation for the synchronized PR head, checkpoint, and open epoch (with
`allChecks.outcome = passed` for that head); an evaluation that raced a newer
refresh returns `stale` and leaves the hold in place. A trigger closes any
active hold whenever its pending gate is cleared or replaced, so no writer can
strand a hold.

Accepted edges: `fail_session_pr_sync` keeps its existing 5-minute rule, so a
failing re-sync during a hold can release it early (fail open). Repositories
without CI wait for checks to report until the deadline.

### Opening a held review early

A person who may approve the held stage can end an active hold with **Open for
review now** on the session's pull request banner. `POST
/api/sessions/{sessionId}/review-hold` with `{ artifactId }` resolves the
caller's active human membership and calls the service-only
`release_session_review_hold`, which first takes `approve_session_stage`'s
access fences in its order (a production session, an active human member, a
workspace not being deleted, and a live grant on the session's factory:
`forbidden` → 403), then the same session → sync locks,
requires an active hold for exactly that artifact (`not_held` → 409), applies
the stage's approval rule in SQL exactly as `approve_session_stage` does
(`forbidden` → 403: anyone-can-approve, else the approver list, else
owners/admins), closes the hold as `released_by_member`, and appends an
immutable `session_review_hold_releases` row naming the member. The row outlives
the member's account, with a null `member_id`. It promotes
through the same body as every other release, so the `review_ready` message is
sent once; a later reconciler settle returns `not_held`. It does not approve,
merge, or skip any check: the reviewer still decides.

## Automatic CI repair

A pipeline that holds review can also opt into **Automatically fix failing CI
before review** (`pipeline_review_ready_settings.auto_repair_ci`, default
`false`; a check constraint and the settings RPC allow it only together with
the hold, and turning the hold off turns it off). Off, every hold behaves
exactly as above.

`PUT /api/workspaces/{workspaceId}/review-ready-hold` accepts an optional
`autoRepairCi`. With it, the route calls `save_pipeline_review_ready_settings`,
which saves both flags under the same pipeline lock, manager check, and
revision check (`22023` when repair is requested without the hold); without
it, the original `save_pipeline_review_ready_hold` keeps the saved flag while
the hold stays on, so older clients never turn repair off by accident.

### When a repair starts

`decideReviewReadyHold(evaluation, { ci_failure })` returns `repair` only when
the decision would otherwise be `not_waiting` (no wait blocker, no fail-open
blocker: every check on the head has finished) and at least one remaining
blocker is a CI failure. Every `repairable` classification must name its
automatic repair (`ci_failure`) or `null`; the type forces the choice, so a
new code cannot silently start or skip a repair. CI failures are
`github_check_failed`, `github_status_failed`, `github_workflow_failed`,
`github_required_check_failed`, and `github_required_status_failed`.
Unaddressed automated-reviewer threads have their own loop
([below](#automated-review-comment-repair)); branch-protection thread
resolution, merge conflicts, and evidence are repairable but have no automatic
loop yet; human-only blockers that do not fail open (requested changes, approvals) do
not prevent a CI repair. A running check always wins: the hold waits. At the
deadline the hold times out to the human as before, even with failures beside
pending checks.

The reconciler offers such a hold to an injected repair driver (both
runtimes pass one; without it the hold is unchanged). The driver re-reads the
pipeline's opt-in, takes the failing checks from the consumed observation's
all-checks summary (never the 64-entry blocker list), collects evidence on the
trusted side ([CI failure evidence](github-pr-verification.md#ci-failure-evidence)),
and calls `start_session_review_repair`. Any driver error settles the hold as
`not_waiting`, exactly as without repair.

### `start_session_review_repair`

Service-only, `security definer`, empty search path. Locks session →
`agent_jobs` → `agent_runs` → `session_pr_sync`, the order publication and
rejection use, then verifies, in order:

| Check                                                                                                                                                                                                                                                                                       | Outcome    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Active hold for exactly this artifact, before its deadline; session `in_progress`, not archived, workspace not deleting                                                                                                                                                                     | `not_held` |
| Pipeline still holds and still opts into repair (`for share`), and git continuity is enabled                                                                                                                                                                                                | `disabled` |
| The observation is the refresh queue's latest, from GitHub, for the synchronized open epoch whose PR head is the requested SHA and the accepted checkpoint's output; GitHub access available; PR open; all-checks summary for that SHA is `blocked` with no pending and at least one failed | `stale`    |
| No queued/started/running job                                                                                                                                                                                                                                                               | `busy`     |
| No earlier repair for this (session, head SHA)                                                                                                                                                                                                                                              | `skipped`  |
| The held stage is not the session's specification stage (Markdown-only; a workflow join has its own review repair)                                                                                                                                                                          | `skipped`  |
| Fewer than three automatic repairs for this stage                                                                                                                                                                                                                                           | `skipped`  |
| The execution budget reserves a repair attempt                                                                                                                                                                                                                                              | `skipped`  |

`not_held`, `disabled`, `stale`, and `busy` change nothing. `skipped` records
an immutable `session_review_repairs` row (`skip_reason`) where one applies,
and releases the hold to the human as `repair_skipped` with the recorded
blockers plus `automatic_repair_already_attempted`,
`automatic_repair_unsupported`, `automatic_repair_limit_reached`,
`automatic_repair_budget_exhausted`, or `automatic_repair_unavailable`. `started` inserts a same-stage job
(`trigger_type = comment_retry`, `is_repair = true`, no requesting member)
whose insert trigger reserves the attempt, a queued run on the pinned agent,
and the job's git input pinned to the reviewed checkpoint (the same base a
rejection uses); records the repair (`outcome = started`, with the budget
snapshot); and closes the hold as `repair_started`, clearing the pending gate.
The session stays `in_progress`. `rejection_count`, artifact feedback, and
review messages are untouched: a system rerun is not a human rejection.

Reusing `comment_retry` is deliberate: it is the trigger the existing insert
trigger reserves a repair for, and nothing else reads it as "a person asked"
(Linear and GitHub write-backs, dedupe keys, and labels never branch on it; the
factory outcome log records the trigger with no actor). The repair is told
apart by its `session_review_repairs` row and its null requesting member. The
job never has a feedback batch: `loadJobFeedback` reads the repair's recorded
evidence by job. A later manual retry of a failed repair does not replay human
feedback an earlier version already addressed: `bind_manual_retry_feedback`
skips a batch older than a started repair, and the whole-stage fallback gives
the retry the repair's evidence while the version CI failed on is current.

`session_review_repairs` is unique on `(session_id, head_sha)`: the fence and
the audit record in one. Rows are immutable except `started` → a terminal
outcome. `reason` is a discriminator (`ci_failure`, or `review_comments` for
a repair of automated-review threads alone) so another loop can reuse the
table, fence, and RPC shape.

### How the loop ends

The repair run publishes like any run. Its new checkpoint pushes a new PR head,
which starts a fresh hold with a fresh deadline, so each head gets its own
settle window and at most one repair. `settle_session_review_repairs` (run by
both runtimes before holds are read) closes started repairs once no job is
active (repairs whose session still has active work are not even candidates,
so they cannot starve the batch): `completed` when the repair's job produced the current artifact,
`superseded` when other work or a reviewer decision took over, and
`run_failed`/`run_canceled` when the run ended without publishing; in that
case it returns the session to `awaiting_review` on the held artifact with the
`review_ready` message, so a failed repair is never stranded. The loop is
bounded by the fence (one per head), the per-stage cap of three, and the
session's repair budget, and always ends in human review.
`settle_session_review_repairs` settles each repair in its own subtransaction:
one repair that cannot be settled raises a warning and leaves the rest of the
batch to settle.

Races are resolved by the session lock: approve, reject, cancel, archive, a
superseding checkpoint, a PR re-sync, the deadline sweep, a second worker, or
turning the setting off all either close the hold first (the RPC returns
`not_held`/`disabled`) or find it already closed as `repair_started` (the late
settle returns `not_held`).

## Automated-review comment repair

A pipeline that holds review can also opt into **Automatically address
automated reviewer comments before review**
(`pipeline_review_ready_settings.auto_repair_review_comments`, default
`false`; allowed only together with the hold, and cleared with it). It is the
second instance of the automatic-repair pattern above and reuses its fence,
per-stage cap, budget, start RPC, and settle path. Off, nothing below changes
any decision.

`PUT /api/workspaces/{workspaceId}/review-ready-hold` accepts an optional
`autoRepairReviewComments`, only together with `autoRepairCi`; with both, the
route calls the eight-argument `save_pipeline_review_ready_settings`. The
six- and seven-argument saves keep a saved comment flag while the hold stays
on, so older clients never turn it off by accident.

### Which threads count

The GitHub collector records text-free metadata for unresolved review threads
(see [review threads](github-pr-verification.md#review-threads)): location,
the root comment's author type (`Bot`, `User`, other) and id, and the newest
few comments' authors and ids. A thread is **automated** when a GitHub `Bot`
account wrote its root comment and that Bot is not Wallie's own App (matched
by the installation's App slug). Threads a person opened are human-only: never
repaired, replied to, or resolved, and they keep their step-2 semantics (they
block only when branch protection requires resolution).

### Addressed tracking

A started repair records one `session_review_thread_dispositions` row per
thread it received, with `last_comment_id`: the newest non-Wallie comment id
the repair saw (its watermark). The agent reports each thread as `fixed` or
`declined` (with a reason); Wallie records the report before publishing the
repaired version. A thread is **addressed** while any disposition recorded by
a repair whose outcome is `started` or `completed` has a watermark at least
the thread's newest non-Wallie comment id now. Consequences:

- A declined thread stays unresolved on GitHub but is addressed: it does not
  trigger another repair.
- Wallie's own reply never raises the newest non-Wallie id, so it cannot
  reopen a thread.
- A new comment from the reviewer after Wallie's reply raises the newest id
  above the watermark and makes the thread unaddressed again.
- A thread the agent did not report stays unaddressed; the fence and the cap
  bound how often it is retried.
- Dispositions of a repair whose run failed or was superseded never count: it
  published nothing.

### Hold semantics

With the opt-in on, `applyAutomatedReviewGate` (in
`src/lib/pipeline/automated-review.ts`) adds blockers to the review-ready
evaluation, independent of branch protection, only when the plain decision
would release (review-ready or not waiting):

| Blocker                                      | Class                            | When                                                                                |
| -------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------- |
| `github_automated_review_settling`           | `wait`                           | Within the quiet period after the hold started                                      |
| `github_review_threads_unobserved`           | `wait`                           | The observation predates per-thread detail and has unresolved threads               |
| `github_automated_review_threads_unverified` | `human_only`                     | Unresolved threads the collector did not describe (past its 50-thread detail limit) |
| `github_automated_review_thread_unaddressed` | `repairable` (`review_comments`) | Each unresolved automated thread Wallie has not addressed                           |

The **quiet period** (`AUTOMATED_REVIEW_QUIET_PERIOD_MS`, 240 seconds) runs
from `review_hold_started_at`, when the held head's PR sync completed: review
bots comment minutes after a push, so releasing before they do would hand the
human a PR about to collect comments. It is below the 300-second minimum
settle window and is capped at the hold deadline, so it never extends a hold.
Failing to read the recorded dispositions fails open
(`review_ready_evaluation_failed`).

### Starting a repair

`decideReviewReadyHold` returns one `repair` decision naming every opted-in
reason with blockers (`reasons`), so failed CI and unaddressed threads on the
same head start **one** repair; its primary `reason` is `ci_failure` whenever
failed checks are included, else `review_comments`. A running check still
wins: the hold waits until every check has finished. The driver gives at most
ten threads to one repair (keys `t1`…`t10`), reads their comment text with
the read-only installation token (each thread's root and newest 19
comments, the newest first in the text budget), renders them (keeping or
leaving out whole comments, never cutting the rendered text afterwards),
bounds each thread's watermark by the newest reviewer comment whose whole
text is in that rendering, drops threads none of whose comments made it (they
get no key; with no failed checks left either, nothing starts), and calls
`start_session_review_repair`
with `p_review_threads`. The RPC additionally requires the comment opt-in for
threads (`disabled` otherwise), accepts an all-checks summary that `passed`
for a thread-only repair, and checks that each requested thread is an
unresolved, non-Wallie, Bot-rooted thread of the consumed observation with
the same root comment (`stale` otherwise). Everything else (locks, fence,
specification-stage refusal, cap, budget, job/run creation) is unchanged.

The prompt gets trusted framing (`wallie.reviewCommentRepairInstructions`,
interpolating only the SHA, integers, thread keys, and Wallie's report path)
and the combined evidence as one untrusted value
(`review.automatedRepairEvidence`). The agent writes its report to
`/tmp/wallie-review-dispositions-<runId>.json`, outside the checkout and
protected from run events. The worker reads it (bounded to 32 KiB), keeps
entries for the repair's own keys, redacts and bounds reasons to 500
characters, and calls `record_session_review_repair_dispositions`, which only
accepts the attempt that currently owns the repair's job and records each
thread once per attempt. A retried attempt of the same job has a new run and
reports for itself; its report replaces one an earlier attempt recorded before
failing. A missing or malformed report is recorded as an empty one, so it
also withdraws the earlier attempt's. If even that cannot be recorded, the
write-back claim withdraws any report recorded before the publishing attempt
started, so a discarded attempt's report is never replied to or resolved. A
repair a person retried runs as a different job and reports nothing. A report
problem never fails the run.

### Write-back

`drainReviewThreadWriteBacks` (both runtimes, after repairs settle) leases
recorded dispositions through `claim_session_review_thread_write_backs`:

- a repair that did not complete, or whose checkpoint is no longer the
  session head, is skipped for good (`repair_not_published`,
  `head_superseded`); a closed or replaced PR is skipped
  (`pull_request_unavailable`);
- a PR not yet synchronized to the repaired commit waits.

For each lease, the worker mints a pull-request-write token for the pinned
repository, re-reads the thread on GitHub, and skips it when the PR head is
not the repaired commit. `fixed`: replies "Wallie addressed this comment in
commit <sha>" and resolves the thread, unless the thread has a comment
not written by Wallie's App newer than the disposition's watermark (the bot
commented again, or a person replied): then it replies but leaves the thread
open (`thread_has_newer_comments`, shown in the session panel), and the hold
sees the thread as unaddressed again. Wallie's earlier reply is recognized by
its marker only on a comment its own App wrote. `declined`: replies with the reason
and leaves the thread unresolved. Threads with no disposition get no reply.
Replies are fixed Wallie framing; a reason is redacted again, bounded, placed
in a plain-text code block, with `@`, `<`, `>`, and a leading `/` or `!`
(a bot command) replaced by full-width forms. Each reply carries a hidden `wallie-review-thread:<disposition id>`
marker: a retry that finds it (or a recorded reply id) never posts again, and
a reply posted before a failed resolution is kept. GitHub errors retry with
backoff up to five attempts, then `failed`; a lease that expires unsettled
spends its attempt too (`write_back_attempts_exhausted` at the limit); a
drain starts a write-back only while it can still finish inside the lease
(the rest are `released` unspent, so two drains never write the same thread,
which the marker alone cannot prevent when both read before either posts);
and a
write-back waiting for the PR to synchronize moves to the back of the queue
without spending one; a missing pull-request write
permission is final (`github_permission_missing`) and shown in the session
panel. Write-back status never changes whether a thread is addressed.

### Why the loop ends

Every path below is bounded by the per-(session, head) fence, the per-stage
cap of three, and the session's repair budget; each repair needs a new head.

| Case                                      | Bound                                                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Bots never comment                        | The quiet period ends; the hold releases (`automated-review.test.ts`)                                              |
| The agent fixes every thread              | Fixed threads are addressed; the next head releases once its own quiet period passes                               |
| The agent declines a thread               | Declined threads are addressed and never retrigger, though they stay unresolved                                    |
| The agent reports nothing                 | The thread stays unaddressed; the next head may repair again, until the cap or budget releases it to the human     |
| The bot comments again on every push      | Each new comment reopens its thread, but each repair needs a new head and the cap of three per stage ends the loop |
| The repaired head is the same commit      | The fence skips (`automatic_repair_already_attempted`) and releases to the human                                   |
| Write-back fails                          | Does not affect addressedness; at most five attempts per thread                                                    |
| More threads than the collector describes | `github_automated_review_threads_unverified` is human-only: release to the human                                   |
| Old observation without thread detail     | Waits for a refresh; the deadline sweep releases it                                                                |

`supabase/tests/automatic_review_comment_repair.sql` covers the RPCs, grants,
RLS, the fence, combined repairs, write-back leasing, retries, and the
per-row settle hardening; the Vitest suites cover each case above.

## Persistence and authorization

`delivery_policies` holds the current revision pointer;
`delivery_policy_revisions` is append-only. The service-only
`save_delivery_policy` RPC locks the pipeline, verifies an active human manager,
checks the expected revision, appends the new revision, and advances the pointer
atomically. Updating a policy retains historical verification records but makes
their old policy identity noncurrent. There is no legacy backfill.

`session_pr_verification_observations` stores immutable source snapshots bound
to workspace, session, policy revision, repository ID/name, canonical PR epoch
and number, head/base SHA, checkpoint run, artifact-review revision, source,
payload, and observation time. `session_pr_verification_results` stores immutable
decisions and blockers referencing those snapshots. All verification writes use
service-only RPCs. An authenticated user cannot manufacture observations or
results, and the policy API exposes no verification-write endpoint.

A code `ready` result requires a `readiness` source and explicit trusted receipt
fields `githubAccess: "available"`, `checks: "passed"`, `reviews: "passed"`,
`evidence: "passed"`, and `threads: "passed"`. Missing or unknown outcomes cannot
be stored as Ready. This is a minimal storage guard; the evaluator derives these
outcomes from exact, current source evidence before recording them.

Authenticated reads use workspace RLS. The invoker-security
`session_pr_verification_currentness` view reports whether a result still matches
the stored policy, review revision, accepted checkpoint, synchronized PR head,
configured age, and known repository/installation availability. Archiving a
repository or suspending its installation makes prior records noncurrent.
This is identity metadata, not permission to merge or a readiness decision:
the GitHub refresh queue supplies authoritative current base/check/review
observations, and the evaluator combines them with evidence before exposing
Ready. A dirty or failed refresh invalidates previous decisions; code decisions
must reference the latest completed GitHub observation and its exact
head/base, policy, checkpoint, PR epoch, and review revision.
The persisted base SHA remains part of the immutable observation identity.

History cannot be edited or deleted independently; deletion is allowed only as
part of its owning workspace/pipeline/session purge. Existing checkpoint
continuity release controls and worker deployment settings are unchanged.

## Verification

Run `pnpm check` and the database regression suite with the forward migration
applied to an isolated local Supabase stack. Database types must be generated
from that applied schema. SQL fixtures exercise manager authorization, RLS,
immutability, revision invalidation, canonical code identity, the evaluator
truth table, stale-decision rejection, the approval/refresh race, and
analysis/legacy cases. `supabase/tests/review_ready_hold.sql` covers the hold:
default-off, authorization, every release path, exactly-once promotion, stale
observation races, fail-open cases, and cancel/archive. Browser proof covers the configuration form and the
review-time readiness summary at desktop and 390px widths.
