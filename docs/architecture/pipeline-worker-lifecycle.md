# Pipeline and Worker Lifecycle

This document is the contract for sessions, jobs, runs, artifacts, review
actions, cancellation, and worker recovery. It describes current behavior,
including the places where a workflow intentionally spans more than one
transaction.

## Canonical owners

- [`src/lib/pipeline/processor.ts`](../../src/lib/pipeline/processor.ts): generic
  stage execution and approval orchestration.
- [`src/lib/sessions/`](../../src/lib/sessions/): source-neutral session creation,
  state reads, cancellation, and review follow-up.
- [`src/lib/pipeline/stages.ts`](../../src/lib/pipeline/stages.ts): pipeline and
  stage loading plus prior-artifact projection.
- [`src/lib/pipeline/cancel.ts`](../../src/lib/pipeline/cancel.ts): shared
  cancellation and sandbox cleanup.
- [`src/lib/pipeline/archive.ts`](../../src/lib/pipeline/archive.ts): user-facing
  archive and unarchive ordering.
- [`src/lib/wallie/service.ts`](../../src/lib/wallie/service.ts): interactive job
  and run enqueue lifecycle.
- [`src/worker/`](../../src/worker/): claim scheduling, heartbeats, stalls,
  reconciliation, and reaping.
- [`supabase/migrations/`](../../supabase/migrations/): status enums, constraints,
  indexes, and transactional RPC definitions.

The applied schema is the ordered result of the baseline and every forward
migration. A function redefined by a later migration is governed by the latest
definition, not by the copy in the baseline.

## Run catalog

- `GET /api/workspaces/{workspaceId}/runs` lists up to 50 runs. Filters are
  `sessionId`, `status`, `provider`, and `stageId`. Use `nextCursor` with the
  same workspace and filters to read the next page.
- The cursor uses the run's original `created_at` and ID, newest first.
  Preserve it across older-page requests. Fetch the head again on reconnect
  and merge by run ID to pick up new runs and status changes. Status filters
  match the current state on each request. Restart from the head when the
  filter changes.
- `GET /api/workspaces/{workspaceId}/runs/{runId}` finds one exact attempt,
  including older retries. `sessionRunHref` opens that run in existing Session
  activity. The catalog uses the stored job attempt count, which may be absent
  on historical or unclaimed runs. The session UI still displays stage ordinals,
  and reads the catalog's `stage_ordinal` for a linked run outside the loaded
  history.
- List and lookup return transcript availability, usage, and recovery metadata.
  They use bounded reads and keep transcript content in the history loaders.
  Recovery metadata distinguishes queue state, publication timing, and retained
  source. A recorded timeout identifies an interrupted execution. Capture
  interruption is tracked separately from execution outcome. Activity age
  alone does not prove a worker has stopped. A run is quiet once its activity
  age reaches the stall limit the worker applies: the pinned definition's for a
  session that executes one, otherwise the workspace's. If a run's limit cannot
  be read, its activity state is unknown.
- The catalog runs under workspace membership and row-level security. The
  recovery lookup uses the run IDs from that authorized page. Endpoints send
  private, non-cacheable responses.
- Open **Runs** from **Sessions** to find an execution and inspect its exact
  attempt. The inspector links to the source session and to the accepted
  artifact version when that attempt has one recorded.
- `GET /api/workspaces/{workspaceId}/runs/{runId}/transcript` returns the latest
  30 entries by default. Use `olderCursor` to read earlier activity and
  `newerCursor` to resume after a disconnect. Each entry is at most 8 KiB. When
  an agent reports its final answer as the summary too, the entry carries it once,
  as `finalOutput`, with an empty `summary`. Cursors bind to the workspace,
  run, attempt, and event sequence. Start from the latest page after a `409`
  reset.
- Exact run notifications trigger authenticated transcript page reads. An active
  run can receive its first event after the inspector opens. A terminal run
  with no captured events shows that its transcript is unavailable.

## Execution ownership

Workers and control paths use these service-role-only APIs for state transitions.

An execution owner is the captured `(agent_jobs.id, attempt_count)` from queue
claim. A started run stores that attempt in `agent_runs.attempt_count`; historical
runs and queued placeholders may remain unbound (`null`). New execution intents use new job IDs, and retries
use a new attempt. Callers must never reload the latest attempt to authorize an
older worker's writes.

| API                                                            | Atomic boundary                                                                                               |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `start_session_job_attempt`                                    | Validate the claimed attempt, expected stage/version, bind legacy job stage, and claim/start its run.         |
| `prepare_run_source_and_checkpoint_publication`                | Save source and immutable artifact intent for the exact attempt before remote publication.                    |
| `adopt_session_checkpoint_publication`                         | Validate the publication claim and retained-ref proof, adopt source/artifact, and complete the exact job/run. |
| `complete_session_job_attempt`                                 | Close only the exact published job/run, including after approval advances the session.                        |
| `fail_session_job_attempt`                                     | Fail/retry only the captured owner; a published run remains successful and its artifact remains intact.       |
| `cancel_session_job_attempts` / `archive_session_job_attempts` | Cancel owned work and park/archive the session before sandbox cleanup.                                        |

The functions lock the session before its jobs and runs. Cancellation returns
run IDs for cleanup outside the transaction. A stale expected run cannot cancel
its successor attempt. Publication, failure, and completion never authorize a
worker using artifact version alone.

### Run requester

`agent_runs.triggered_by_member_id` names the member who requested a run. It is
null when nobody in the workspace did, and also after that member's account is
deleted. `requester_kind` tells these apart. A trigger records it when the run is
queued, and deleting the member leaves it in place:

| `requester_kind` | Meaning                                                                      | Run card without a member      |
| ---------------- | ---------------------------------------------------------------------------- | ------------------------------ |
| `human`          | A member. A null member means the account was deleted.                       | Former member                  |
| `service`        | The service account in `requester_service_principal_id`.                     | Its name, or "Service account" |
| `system`         | Wallie: a Linear status, a workflow, or an automatic review repair.          | Wallie                         |
| null             | An earlier run whose requester was not recorded and could not be backfilled. | Not recorded                   |

A service account that creates a session requests its first job only. It also
requests the runs that its own feedback or clarification answers queue. Later
runs belong to whoever queued them. A new attempt of a job keeps the requester of
the earlier attempt. Only factory managers can read a service account's name.

### Execution budget admission

A policy-pinned session adds budget checks to the same ownership chain. New job
inserts reserve repair attempts or validate normal-stage admission; automatic
failure/requeue reserves the next repair in `fail_session_job_attempt`; and
`start_session_job_attempt` revalidates exhaustion before binding a run. Active
job adoption consumes no extra repair. The processor applies the remaining
elapsed deadline and records usage through the exact-attempt
`record_session_run_usage` RPC before publication or failure can lose it.

Exhaustion is durable and prevents later execution rather than creating another
repair job. It is independent of `phase_status`: final review/delivery can still
finish, while nonfinal execution cannot advance. Missing finalized token/cost
telemetry is `unavailable`, never zero or proof of compliance. See
[Execution budgets](execution-budgets.md) for policy revisions, metric semantics,
and provider limitations.

## The three status domains

| Row                    | Active states                                | Terminal states                | Purpose                                   |
| ---------------------- | -------------------------------------------- | ------------------------------ | ----------------------------------------- |
| Session `phase_status` | `in_progress`, `awaiting_review`, `rejected` | `approved`                     | Product position within the current stage |
| Agent job `status`     | `queued`, `started`, `running`               | `success`, `error`, `canceled` | Durable queue and retry unit              |
| Agent run `status`     | `queued`, `started`, `running`               | `success`, `error`, `canceled` | One observable agent execution            |

`sessions.archived_at` is an orthogonal freeze marker, not another phase.
The enqueue and start RPCs lock the session and reject archived work. Archive
uses the same session lock, so interactive and Linear enqueue cannot slip past
its cancellation pass.

`rejected` is also the general parked/recoverable phase. Reviewer rejection,
explicit cancellation, generation failure, stall recovery, and some Linear
reroutes can all place a session there.

`approved` ends review and generation, with one intended exception. Final
approval archives the session unless it is Linear-linked and Linear Done can
close it: its factory's Linear stage routing has no land stage, or names one by
slug alone that the session does not include
(`internal.session_has_landing_stage`). Those sessions stay unarchived
until Linear Done, and the reconciler keeps observing them. A route that names
the land stage by ID, and any pinned session, cannot be closed that way when the
stage is missing (`missing_stage`), so approval archives them. Unless the pipeline
opts out, that final approval also queues a squash merge of the session's PR
([Merge on approval](#merge-on-approval)); the merge never changes the session's
`approved` state. If the issue moves to
a status mapped to Rework, `apply_linear_session_transition` moves the session
to its factory's configured rework stage as `rejected` and enqueues a new run. This is
intended product behavior, not a lost race: Rework may reopen approved work.
The exception is a triage session whose scope was accepted: that scope is final,
so the transition returns `scope_accepted` and leaves the session approved. Start
a new session to change the scope.
Archived sessions are never rerouted. The [TLA+ model](tla/SessionLifecycle.tla)
leaves Linear rerouting out, so its `ApprovedIsTerminal` property holds only
within that scope.

## Stage identity

- A stage is identified durably by `pipeline_stages.id`.
- A pipeline save stores a new stage under the id submitted with it, so repeating a save whose response was lost updates that stage. A new stage without an id, or with one another pipeline uses, gets a generated id.
- Its slug is workspace-editable display and template identity; artifact rows
  retain both stage ID and slug where the schema requires them.
- Stage ordering comes from `pipeline_stages.position`.
- The generic runner executes the session's current stage. It must not branch on
  the seeded default stage names or slugs.
- Plan auto-approval is the one option tied to the seeded `plan` slug. It follows
  that stage by ID when the slug is renamed; see
  [plan auto-approval](state-machines.md#plan-auto-approval).
- A session remains pinned to its pipeline. Advancement finds the next greater
  stage position on that pipeline.

## Normal lifecycle

| Event                        | Guard or atomic boundary                                                                                                                    | Durable result                                                                                                                            | Follow-up                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Create session               | `create_session_with_first_job` runs transactionally                                                                                        | Session at first stage, queued job, and queued run are inserted together                                                                  | Worker polling discovers the job                                                                 |
| Claim job                    | `claim_next_agent_job` locks and CAS-updates a ready queued job while enforcing workspace capacity                                          | Job becomes running and its attempt count advances                                                                                        | Scheduler advertises the job in its heartbeat                                                    |
| Claim session for generation | `start_session_job_attempt` validates captured job/attempt, expected stage/version, and archive state                                       | Session becomes or remains `in_progress`                                                                                                  | Generic stage execution begins                                                                   |
| Complete generation          | `adopt_session_checkpoint_publication` validates retained-ref proof and atomically adopts the checkpoint/artifact and completes the job/run | Artifact version becomes current; eligible code sessions stay `in_progress` with a pending-review gate, others become `awaiting_review`   | `finish_session_pr_sync` (or its merge variant) records the PR and promotes to `awaiting_review` |
| Fail generation              | `fail_session_job_attempt` checks the captured job/attempt/run before failure or retry                                                      | Run becomes error; session parks in `rejected`; job is queued with backoff or becomes terminally errored                                  | A later claim may start the retry                                                                |
| Reject artifact              | `reject_session_stage` locks the session row and applies feedback, enqueue, and `rejected` in one transaction                               | Feedback is recorded; a queued rerun is inserted or a queued job is adopted; a publishing generation is replaced                          | Worker claim returns it to `in_progress`                                                         |
| Approve nonterminal stage    | `approve_session_stage` validates workspace, review identity, phase, and approver; records completion, advances, and enqueues atomically    | Session points to next stage at its maximum historical version and `in_progress`; next job/run are queued                                 | Worker polling discovers the next job                                                            |
| Approve terminal stage       | Same approval transaction                                                                                                                   | Session is `approved`; linked sessions without a land stage stay open until Linear Done, others archive; a PR merge request may be queued | No further job is created; the PR merge drain merges the reviewed head                           |

The processor calls `start_session_job_attempt` before creating a sandbox. After
successful final output, it durably saves source and the immutable publication
intent. Trusted publication verifies the exact retained remote ref and SHA before
`adopt_session_checkpoint_publication` atomically accepts the checkpoint,
artifact, review pointer, and exact job/run success. No-code output reuses its
input checkpoint instead of creating a remote ref.

Artifact rows are inserted once; publication never overwrites existing markdown
or deletes a losing attempt's output. Recovery retries the same intent within its
original deadline without rerunning the agent. Canonical PR synchronization is
separate and uses the durable checkpoint, not the coding-agent sandbox. A late
failure cannot change an adopted artifact or its successful run.

The database also enforces these boundaries for every writer, raising SQLSTATE
23514:

- `agent_jobs` and `agent_runs` statuses move only along the edges in
  `internal.lifecycle_transition_allowed()`. `success`, `error`, and `canceled`
  are absorbing. The one exit is `agent_jobs` `canceled → queued`, which is how a
  paused factory workflow resumes its retired job.
- `agent_jobs.attempt_count` never decreases.
- No write puts a session in `awaiting_review` without a `current_artifact_id`:
  neither entering review without one nor clearing it while in review. A
  legacy row already in that state stays writable, so it can still be archived
  or leave review.

Session phases are not constrained this way, because `approved` can re-run on
Linear Rework.

## Review concurrency

Approval is one transactional database operation:

- The session must belong to the expected workspace.
- It must still be `awaiting_review`.
- The current stage, immutable artifact ID, and version must match the displayed review snapshot.
- The approver must be an active member of the session workspace. Authorization
  then follows this precedence: `anyone_can_approve = true` allows any active
  member; otherwise a nonempty approver list allows only its active members;
  otherwise only active owners and admins may approve.
  Removing a member prunes them from live stages. A pinned definition is
  immutable, so `internal.session_execution_stages` and `withActiveApprovers()`
  leave out its listed approvers who are no longer active human members. When
  none is left, the list counts as empty. When removal empties a live stage's
  list, it sets `pipeline_stages.approvers_left_at`, so the pipeline page can say
  why owners and admins approve. No approver check reads that column. Saving the
  stage with an approver, or letting anyone approve it, clears it.
- An active predecessor must have an exact successful job attempt and run for
  the reviewed stage. Approval completes only that job; PR delivery uses the
  durable checkpoint and does not require the coding-agent sandbox to remain alive.
- Completion recording, stage advancement, and the next job/run commit together.
  Queue failure rolls back the entire decision, including predecessor completion.
- The next stage starts from its maximum retained artifact version, avoiding
  collisions when a previously visited stage is selected again.
- A repeated request returns no receipt after the reviewed snapshot changes;
  it cannot approve the next stage or different markdown at the same version.

Rejection is one transactional database operation (`reject_session_stage`):

- The function locks the session row for the rest of the transaction.
- The session must belong to the expected workspace.
- It must still be `awaiting_review` and unarchived.
- The current stage, immutable artifact ID, and version must match the displayed review snapshot.
- Feedback is recorded, the rerun job and queued run are inserted or an
  already-active dedupe row is adopted, and the session becomes `rejected`
  in the same transaction.

A concurrent approval serializes behind the same row lock and re-validates
the phase. After rejection commits, approval observes `rejected` and returns
empty instead of racing a later unguarded write. Validation failures raise so
the whole transaction rolls back.

The inline review UI uses `submit_artifact_feedback_batch` around that same
rejection transition. It checks the session's review revision, copies the selected
thread/comment revisions into immutable snapshots, and binds the batch to the
returned job and reviewed checkpoint. The session lock also serializes comment
writes, so a changed review conflicts before enqueueing. A request ID is scoped
to its workspace and human reviewer; an exact retry returns the original batch
and generation before checking the newer session state. Edited payloads cannot
reuse the receipt. Later comments remain unsent and the worker reads the saved
feedback by exact job ID, including after a restart.

TypeScript resolves the workspace agent config before calling the RPC; those
reads are not state transitions. Do not describe rejection as a compensated
multi-step workflow.

The review contract is covered by `atomic_approval_handoff.sql` (rollback,
identity, predecessor ownership, and retained history) and
`checkpoint_lifecycle_concurrency.sql` (simultaneous duplicate decisions and both
approval/rejection lock orders).

Both actions require `stageId`, `artifactId`, and `version` from the artifact
displayed to the reviewer. The initial detail payload includes that artifact
ID; the rejection dialog keeps its opening snapshot even if a newer artifact
arrives through realtime.

## Session commands

Browser adapters authenticate and rate-limit the caller. Shared commands receive
that actor or an authorized reader. Database mutations recheck current factory
access before honoring a scoped request, including receipt replays.

`POST /api/sessions` allows each member 10 requests a minute per workspace
(`RATE_LIMITS.sessionCreate`), counted after workspace access is confirmed and
before the create command runs. A replayed `requestId` and a request the
command later refuses both count. Past the limit the route answers 429 with
`Retry-After` and creates nothing; the New session dialog keeps the draft and
a bot card reports `rate_limited`. Rate-limited routes that act on an existing
session, such as approve or reject, cancel and archive, share
`RATE_LIMITS.phaseAction` (30 a minute). The factory API and MCP create
sessions through `/api/v1` and do not use this budget.

| Command           | Durable result                                                                                                                                                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create or restart | The existing actor and workspace request key resolves to the original session, first job, and first run. The receipt inherits the session's factory and any restart source. The fingerprint covers normalized input before defaults, generated titles, or Linear data. |
| Review follow-up  | An immutable feedback batch binds the actor and session's factory to the exact stage, artifact, version, review revision, and digest of the submitted feedback intent. Replay returns the same batch, job, and run.                                                    |
| Cancel with a key | The actor, factory, and request key bind a session and expected run to the exact canceled job and run IDs. The cancellation and its receipt commit together. Sandbox cleanup uses those IDs on every call.                                                             |
| Read              | The canonical current phase and pinned stage, visible through the authorized reader or a supplied workspace and factory scope.                                                                                                                                         |

Each operation owns its receipt namespace. Changing the intent for an accepted
request produces a conflict. Browser creation uses default factory admission.
Existing browser cancels still require an in-progress phase and use the same
cancellation and cleanup operations.

### Session repository

A session writes only to the repository it records at creation. A request that
names neither a factory nor a repository records the workspace default at that
moment: the primary repository profile, then the onboarding selection, then the
first active repository. The New session dialog sends the repository it shows,
or none when no active repository exists. A session on a pinned factory definition follows
its admission receipt; see
[Repository bindings](factory-session-inputs.md#repository-bindings).

`resolveEffectiveSessionRepository` and `get_session_detail_page` read the
recorded repository and nothing else. A session without one never takes one that
the workspace links, selects or names in a pull request later. Its attempt fails
before a sandbox starts, and a retry is refused with `repository_unavailable`
before anything is queued, whatever `run_type` the earlier run stored. The way
on is a new session. Disconnecting a repository clears it from the unpinned
sessions that recorded it, so they are refused in the same way.

Migration `20261228005800` recorded a repository for older sessions that had
found one through their Git lineage, latest pull request, primary profile or
onboarding selection.

## Shared conversation

Each session owns one conversation. The initial request, review-ready
publication, and submitted feedback record messages in the transaction that
accepts the corresponding work. Messages carry the author, originating member,
and the exact run, artifact, or source identity when applicable.

- A source alias identifies one provider, integration namespace, and external
  thread within a workspace. The linked session determines its factory access.
- Append and bind operations authorize the actor against the owning factory.
  Repeated deliveries recover the same message or association. Changed input
  under the same message key fails without creating another message.
- Appends serialize on the session before assigning a sequence. Older pages read
  below the first displayed sequence, and reconnects read above the last
  returned sequence. The reader advances only over messages it has received.
- The session inspector loads history on demand. A revoked viewer loses access
  to the messages, source links, and previews. It renders sanitized Markdown and
  displays image descriptions without fetching external images.

## Collaborative specifications

The session form offers **Draft a specification in the first stage** when the active factory
definition selects a named agent. Wallie pins that role to the session’s first
admitted stage. Its artifacts are versioned in the Review Workbench. A
specification run publishes against the unchanged source checkpoint.

A clarification belongs to the exact published artifact and run. The workbench
shows the current question and waits for a reply before approval. An answer
records the actor and continues the same stage with the saved input. Requests
for a superseded artifact fail without advancing the session. A recorded
answer can be replayed under the same request ID.

The existing repair budget applies to the continuation. The workbench shows
when an answer was saved and the budget prevented a new run. Later stages use
their configured prompts and normal review and delivery rules.

## Deduplication

Every enqueue producer uses:

```text
session:<session_id>:active
```

The database also enforces one active job per session. New execution intents
create new job IDs; only retries of the same intent reuse a job with an advanced
attempt. Terminal jobs are never reactivated.

## Cancellation and archive

[`cancelSessionWork`](../../src/lib/pipeline/cancel.ts) calls
`cancel_session_job_attempts` to cancel active jobs/runs and park an
`in_progress` session under one session lock. Run-level cancellation supplies
`expectedRunId`; an outdated button cannot cancel a successor attempt.

A workflow join reopens a reviewed or approved parent stage. Run-level
cancellation and archive both return that stage to its earlier review or
approval instead of rejecting it.

The returned run IDs are the cleanup authority. Provider cleanup stops only
those resources, including a successfully published run whose job was still
active when canceled. That run and its artifact remain successful. A sandbox
that attaches after cancellation is stopped by the processor's guarded callback;
an unrecorded resource after a crash still relies on its provider TTL.

Archive uses `archive_session_job_attempts` to set the archive marker and cancel
work atomically. It preserves an existing review, rejection, or approved phase;
Linear completion explicitly marks the session approved, including when a
concurrent user archive won first, and retains the original archive timestamp.
Cleanup never writes session state after a provider await. A failed metadata read is retried three
times; cancellation/archive still report the committed result if cleanup must
be deferred to the reaper.

Workspace deletion commits every session's cancellation before provider cleanup.
Retries also recover recorded terminal runs, including legacy runs without a
parent job. A metadata, credential lookup, or provider failure returns `503`
before the workspace cascade removes those references and credentials. Definite
provider not-found responses are successful cleanup; a verified absent
connection is logged and skipped because no credentials remain to preserve.
Unarchive compares the expected archive marker when supplied and does not enqueue work.

## Worker scheduling and recovery

- One process runs up to `WORKER_MAX_CONCURRENT_JOBS`; the claim RPC separately
  enforces the per-workspace concurrency limit (`workspace_agent_config`
  `concurrency_limit`, shared by every factory; pinned definitions do not
  override it).
- The worker heartbeat records the full in-flight set of job attempts.
- A fresh heartbeat protects the attempts it names from the stall detector. An
  older attempt still unwinding does not protect the attempt that replaced it.
- A claimed job whose run is already `success` for the same captured attempt
  is completed through the ownership RPC. Historical successful runs do not
  complete a newer retry or protect its older sandbox. Recovery skips provider
  cleanup if publication wins its failure RPC race.
- A run with no activity beyond its workspace timeout and no fresh owning
  heartbeat is failed through the captured job/attempt/run guard before its
  sandbox is stopped. Its job is rescheduled with backoff or terminally errored.
  Stale snapshots never authorize mutations using a reloaded latest attempt.
- A running job with no `agent_runs` row is retried only after this
  attempt's `started_at` (falling back to `created_at`) exceeds the
  workspace stall timeout. `claim_next_agent_job` refreshes `started_at` on
  every claim so a retried job is not immediately expired. That covers the
  claim → heartbeat → `start_session_job_attempt` gap for Linear-routed jobs.
- When a retryable stage failure cannot be recorded, because the retry limit
  could not be read or the failure RPC failed, the worker leaves the attempt
  running. Stall recovery then retires it under the workspace's limit, so a
  database error does not spend the remaining retries.
- Recovery of an interrupted Cloudflare attempt applies the workspace's
  `max_retries` (3 when unset), also when the attempt has no `agent_runs` row.
- Claimed jobs in the legacy `started` status are included in the
  terminal-run recovery sweep so their active dedupe keys cannot stick.
- Stall recovery parks only the current owned stage in `rejected`; atomic
  attempt start returns an eligible retry to `in_progress`.
- Linear reconciliation consumes a durable source transition receipt and commits
  cancellation, rerouting, and replacement enqueue together. Repeated polls do
  not restart reviewed or advanced work.
- The sandbox reaper stops only provider resources whose IDs Wallie already
  recorded for the exact connection revision and whose run, matching job attempt, or capability
  check is no longer active. It skips unknown provider sandboxes, including one
  created before a crash that prevented ownership from being recorded; those
  rely on provider TTLs or operator cleanup. Credential rotation/disconnection
  uses the same matching-attempt rule for terminal run protection. A completed
  successful job stays protected while a fresh worker heartbeat still names its
  current attempt and the run matches that attempt; canceled/error jobs never gain
  that protection. Rotation/disconnection waits for protected work in the owning
  workspace so credentials stay available through PR delivery.
- Graceful worker shutdown stops new claims, keeps heartbeats and maintenance
  timers active while already-claimed jobs finish, then waits for timer
  callbacks already in progress before deregistering. Hard termination still
  makes recorded active jobs and runs eligible for stall recovery after their
  heartbeat becomes stale; unrecorded provider resources remain outside that
  recovery path.

## Linear stage routing

Linear routing has two scopes. The status mappings (which Linear status names
mean Rework, Merging, Done, …) are workspace-level, in
`workspace_linear_routing`. The stage targets are per factory, in
`factory_linear_stage_routing`: the rework stage (default `build`) and the
optional stage for automated landing (null means manual merge), plus their
stable stage IDs once someone saves them against a published definition or a
published definition renames the stage.

- Every factory has a row: the migration copied each workspace's former targets
  to its default factory and started other factories from the defaults; new
  factories are seeded by trigger. A factory without a row is read as the
  defaults, never as an error.
- `save_factory_linear_stage_routing` requires a factory manager (workspace
  owner/admin or a factory `manager` grant) and an active factory. It validates
  targets against that factory's active revision stages, or, with no published
  definition, its baseline pipeline (the default pipeline for the default
  factory). A stale displayed revision returns `PT409`; an unknown stage `PT422`.
- Readers resolve by the session's factory: final approval's manual-merge rule,
  `apply_linear_session_transition`'s rework/landing target, and the reconciler
  that picks the run's model for that target. Transition semantics, locks and
  guards are unchanged.
- `workspace_linear_routing.updated_at` stays the single routing version that
  transitions compare and share-lock. Any factory stage-routing change advances
  it, so a reconciler snapshot read before the change is refused as `stale`.
  The reconciler reads that version before the factory rows. Routing writers
  lock the workspace routing row before a factory row.
- A route without a stage ID names its stage by slug. When an activated
  definition gives that stage another slug, the trigger
  `factory_definition_activations_follow_renamed_linear_stages` records the
  stage's ID and new slug, also when another stage takes the old slug. A slug
  that names no stage cannot be resolved: the transition returns
  `missing_stage`, the reconciler logs the sessions, and the stage routing form
  says that Rework or landing does nothing until someone chooses a stage.
- Status mappings are names, and Linear keeps a status's ID when it is renamed.
  Each sweep records the statuses of linked issues in
  `linear_observed_statuses`: the ID, the current name, and the name a mapping
  matched last. A name that a mapping matches always decides. A status whose name
  matches nothing follows its earlier name through the current mappings, so
  removing that name from the mappings ends it. The reconciler passes that name to
  the transition. A sweep that cannot read these records routes nothing. Workspace
  → Integrations → Linear lists the statuses seen in the last week that match
  nothing, and the renamed ones. A status renamed before Wallie saw it under a
  mapped name cannot be recognized and is listed as having no action.
- Each factory's stage routing is edited on **Factory → Connectors → Linear
  stage routing** (`/w/<slug>/connectors?factory=<id>#linear-stage-routing`,
  built by `factoryLinearStageRoutingPath` in
  `src/lib/factory-section-routes.ts`). Every member who can open the page sees
  it; only factory managers can save, read-only for others, as the API decides. Unsaved edits take part in the page's leave guard (reload, links,
  sidebar, factory switch, Back/Forward). Workspace → Integrations → Linear
  shows the workspace key and status mappings and links to each factory's stage
  routing. Its mappings save alone (`PUT /api/workspaces/<id>/linear-routing`
  → `save_linear_status_mappings`); that endpoint refuses a payload that also
  carries stage targets. Onboarding does not edit Linear routing: new
  workspaces start from the defaults.

## Linear transition receipts

- Source identity is Linear's current `IssueStateSpan.id` and `startedAt` from
  `Issue.stateHistory`; unrelated issue edits retain the span, while a missed
  leave/return has a new span. History is paginated until the open span is found.
  Missing, inconsistent, or changing snapshots fail closed until the next sweep.
- `apply_linear_session_transition` validates session and routing-config
  snapshots, then locks pipeline → config → session → jobs/runs. Its private
  receipt rejects older observations and deduplicates the source span plus its
  effective route/target. Unrelated mapping edits do not restart work.
- A Rework route applies to unarchived `approved` sessions too and returns them
  to `rejected` at the rework stage; see
  [the three status domains](#the-three-status-domains).
- Todo and In Progress queue a run of the current stage when its phase is
  `in_progress` or `rejected`. They are only recorded while the current artifact
  waits behind the pending-review gate: that stage has finished, and its review
  opens on its own. Rework and landing targets still replace such an artifact.
- Pause, ignore, and unmapped observations are also recorded. A changed effective
  route or a later source span can apply once; polls are latest-state observation,
  not replay of every intermediate Linear transition.
- The same transaction cancels owned attempts, invalidates target/downstream
  completion and feedback, preserves artifact history, resets the stage, and
  enqueues its replacement job/run. Only returned run IDs authorize sandbox
  cleanup after commit. A failed enqueue rolls back the transition and receipt.
- Stage changes normalize the artifact counter to at least the highest preserved
  version for that stable stage ID. Publication allocates above both this history
  and the job's captured slug history; version gaps preserve old labels without
  collisions. Publication records the allocated version and exact artifact ID
  atomically. Approval, rejection, and current-review reads require that ID.
- Legacy reviews receive an artifact ID only when their stage/version identifies
  exactly one row. Ambiguous history remains intact; review stays unavailable
  until a fresh run publishes an exact identity. A completed run can be queued
  again through the existing authenticated retry endpoint.
- Historical bodies and UI caches use artifact IDs, so duplicate legacy version
  labels remain independently readable. Prompts require valid completion rows
  and reject ambiguous latest versions. Stale downstream history remains visible
  but is excluded from `artifact.previousStages`.
- Session creation atomically seeds a baseline receipt. Its preexisting Linear
  stage intent is consumed without undoing explicit session creation. Canceled and manual Done are enforced even
  on the first poll; a verified Done can complete a concurrently archived session
  while preserving its archive timestamp. Routing never unarchives a session.
- One session per workspace holds a Linear issue. A restart that cites the
  issue of its source moves the link to the new session, from the source or from
  another session restarted on that issue, in the creation transaction. The
  earlier sessions keep the issue URL and their work. Todo, In Progress, Rework
  and landing statuses no longer reach them. When Done or Canceled ends the new
  session, it ends them too, once and in the same way: Done completes them. Done
  that starts landing the new session archives them, because no later status can
  reach them. If an unrelated session holds the issue,
  it keeps it, the restart has no link, and the issue's status reaches neither
  the restart nor the sessions it replaced. If someone archives the new session
  by hand, the issue stays with it, so an earlier session that still runs must be
  archived by hand too.
- A Linear issue that moves to another team gets a new key. Session creation asks
  Linear for the issue's ID and earlier keys. When a session in the workspace
  already stores one of them, creation uses that stored value, so the unique index
  refuses a second session and a restart moves the link. The session keeps the
  stored key.
- A restart is a deliberate start on an issue that may already be Done or
  Canceled. That status is only observed until the session is approved; a later
  move acts as usual.

Proof: `supabase test db --local` includes sequential receipt and overlapping
transition tests; `pnpm test src/worker/reconciler.test.ts
src/lib/linear-routing/observations.test.ts src/lib/pipeline/stages.test.ts`
checks observation, receipt cleanup, and prompt-history behavior.

## Race outcomes that are normal

Callers must treat these as expected concurrency outcomes, not exceptional
corruption:

- A job is claimed by another worker first.
- A session is archived or approved before a queued job claims it.
- An approval or rejection observes a stale artifact version.
- A second rejection finds the session no longer awaiting review.
- Cancellation wins while a worker is inserting an artifact or recording a
  sandbox ID.
- A retry collides with an existing active dedupe key.

Handled losing-race paths are designed to close or preserve their own job, run,
artifact, and sandbox state without resurrecting work. Unrecorded provider
resources remain outside recovery as described above.

## Change checklist

When adding or changing a transition:

1. Name the semantic owner: RPC for transactional cross-row behavior, otherwise
   a single domain service.
2. State the expected phase, version, archive, job, and run predicates.
3. Define the losing-race result and whether it is an idempotent success,
   conflict, no-op, or retry.
4. Account for artifact versions, feedback, active dedupe rows, and sandbox
   cleanup.
5. Test the success path and at least one stale, concurrent, canceled, and
   archived path as applicable.
6. Update this document if the durable contract changes.

## Review promotion after canonical PR synchronization

A code-producing attempt stays `in_progress` after checkpoint adoption until its
canonical PR synchronizes. See
[Review gate follows canonical PR creation](git-checkpoint-lineage.md#review-gate-follows-canonical-pr-creation).

## Merge on approval

Approving the final stage of a code session squash-merges its canonical PR. The
setting is per pipeline (`pipeline_merge_on_approval_settings`, saved through
`save_pipeline_merge_on_approval` by owners and admins) and on when no row
exists. Sessions with an `analysis` delivery policy, sessions that include the
land stage of their factory's Linear stage routing (the agent lands those), and
evaluation sessions never merge. The test is on the session, not the factory: a
session that left the land stage out, or whose pipeline or admitted definition
has none, merges. A route slug that names no stage in the factory counts as
included, so nothing merges until the route is saved again.

- **Enqueue.** `internal.approve_session_stage` calls
  `internal.enqueue_session_pr_merge_request` after writing the approval
  receipt, in the approval transaction. It inserts one
  `session_pr_merge_requests` row bound to the receipt, the current open PR
  epoch and number, and the reviewed checkpoint's commit
  (`expected_head_sha`), with a deadline 24 hours after approval. Dashboard,
  Slack and automatic approvals all pass through this function. It is an
  outbox row, not an `agent_jobs` row, so the session lifecycle model is
  unchanged.
- **Drain.** `drainSessionPrMerges()` (`src/lib/pipeline/pr-merge.ts`) runs in
  the Node worker's reconciliation and its own 15-second single-flight timer,
  and in the Cloudflare maintenance tick. `claim_session_pr_merge_requests`
  leases due rows for three minutes, settling rows whose session or PR moved on.
  Before calling GitHub, `begin_session_pr_merge` re-checks under the session
  lock that the session is still `approved` on the same head and PR epoch. The
  merge is `PUT /pulls/{n}/merge` with `merge_method: squash` and
  `sha: expected_head_sha`, so GitHub refuses any head that was not reviewed.
- **Outcomes.** `finish_session_pr_merge` records them under the claim token.
  Merged records the merge commit and also records the merge observation on the
  PR epoch. 405 (checks, reviews, protection, conflicts, draft) is `blocked` and
  retried with backoff up to 30 minutes until the deadline, then `failed`. A 409
  head mismatch is `superseded`. 401/403, workflow-file permission, disabled
  squash merging, 404 and 422 are `failed` at once. Rate limits and unknown or
  5xx answers are retried. A lost merge response is never treated as a result;
  the next GET decides. If the lease expires after the deadline there is no next
  GET: the request fails with `merge_outcome_unknown`. An observed merge of the
  reviewed head then settles the epoch's newest request as `merged` when it
  failed with that code or `github_unavailable`; other failures stand.
- **Supersede.** When the session leaves `approved` (Linear Rework, a new
  run), a trigger supersedes its active request; a new final approval replaces
  any older one; a closed or merged epoch settles it. Approval, rejection and
  Rework all lock the session row first, so a request is never merged after its
  session reopened, and the expected SHA keeps any later commit out.

The session view reads `session_pr_merge_status` (RLS-checked) to label the
final decision **Approve and merge** and to show the merge outcome after
approval.
