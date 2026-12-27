# State machines

Wallie has no state-machine library. States live in status columns, nullable
timestamps, lease tokens, unique keys, provider responses and React state, and
the transitions live in SQL functions, triggers, route handlers, worker loops
and components. This page lists each machine: where its state is stored, which
code may change it, its transitions, and the invariants that must hold.

How to read it:

- **State lives in** names the columns, provider state or variables. A state in
  _italics_ is derived from several of them.
- A guard is what the transition checks in the same transaction or request.
- Each invariant says what enforces it: a constraint, a trigger, a row lock, a
  compare-and-swap (CAS), or _code only_, which nothing in the database stops.
- **Retry, race and double-submit behaviour** says what a repeated or concurrent
  request gets.

Rules that most machines share:

1. A worker owns a row through a lease or attempt token. A write that no longer
   holds the token changes nothing.
2. A user decision names the version that was on screen. A stale version gets a
   conflict, not a silent overwrite.
3. A command that can be retried carries a request id, and the retry returns the
   first receipt.
4. An external call that cannot be deduplicated is recorded before it is sent.
   Its result can stay unknown, and unknown never counts as success or as proof
   that it was not sent.
5. A terminal state is left only by a transition listed here.

The executable model of the session, job and run core is
[SessionLifecycle.tla](tla/README.md). The topic documents in this folder own
the reasons behind each contract. Code, migrations and tests are the source of
truth: when you add or change a state or a transition, update its table here in
the same pull request.

## Contents

| Area                                                                                                                                                | State machines                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Sessions, jobs and worker](#sessions-jobs-and-worker)                                                                                              | [Session phase](#session-phase), [Agent job](#agent-job), [Agent run](#agent-run), [Pending-review gate and review hold (session side)](#pending-review-gate-and-review-hold-session-side), [Linear state-span receipt](#linear-state-span-receipt), [Execution budget](#execution-budget), [Plan auto-approval](#plan-auto-approval), [Manual-retry feedback and retry checkpoints](#manual-retry-feedback-and-retry-checkpoints), [Git continuity release](#git-continuity-release), [Worker dispatch (Cloudflare)](#worker-dispatch-cloudflare), [Node worker process](#node-worker-process), [Smaller machines](#smaller-machines), [Tables and symbols without a state machine](#tables-and-symbols-without-a-state-machine)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [Git continuity and pull requests](#git-continuity-and-pull-requests)                                                                               | [Session Git lineage](#session-git-lineage), [Checkpoint publication](#checkpoint-publication), [Retained checkpoint cleanup](#retained-checkpoint-cleanup), [Canonical PR synchronization](#canonical-pr-synchronization), [Canonical PR epoch](#canonical-pr-epoch), [Canonical PR operation](#canonical-pr-operation), [Pending review gate](#pending-review-gate), [Review-ready hold](#review-ready-hold), [Merge on approval](#merge-on-approval), [PR verification refresh](#pr-verification-refresh), [PR readiness decision](#pr-readiness-decision), [Session pull request link and GitHub events](#session-pull-request-link-and-github-events), [Repository setup](#repository-setup), [GitHub connection](#github-connection), [GitHub install and link flow](#github-install-and-link-flow), [Delivery policy and pipeline delivery settings](#delivery-policy-and-pipeline-delivery-settings), [Git continuity release](#git-continuity-release-1), [Retry checkpoint](#retry-checkpoint), [Tables and symbols without a state machine](#tables-and-symbols-without-a-state-machine-1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [Artifact review, repairs, evidence, attachments and retention](#artifact-review-repairs-evidence-attachments-and-retention)                        | [Inline review thread](#inline-review-thread), [Review comment](#review-comment), [Review panel draft (client)](#review-panel-draft-client), [Whole-stage feedback submission](#whole-stage-feedback-submission), [Stage approval](#stage-approval), [Automatic review repair](#automatic-review-repair), [Review thread disposition and write-back](#review-thread-disposition-and-write-back), [Specification clarification](#specification-clarification), [Session conversation](#session-conversation), [Session attachment](#session-attachment), [Bot message image](#bot-message-image), [Review-ready hold and its settings](#review-ready-hold-and-its-settings), [Slack review action](#slack-review-action), [Profile and workspace avatars](#profile-and-workspace-avatars), [Run inputs and evidence recorded once per run](#run-inputs-and-evidence-recorded-once-per-run), [Attempt phase timing](#attempt-phase-timing), [Evidence withholding and purge](#evidence-withholding-and-purge), [Transcript expiration](#transcript-expiration), [Retained-content erasure](#retained-content-erasure), [Run retention policy](#run-retention-policy), [Run export](#run-export), [Tables and symbols without a state machine](#tables-and-symbols-without-a-state-machine-2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [Factory workflow execution](#factory-workflow-execution)                                                                                           | [Workflow execution lifecycle](#workflow-execution-lifecycle), [Node occurrence, result and transition](#node-occurrence-result-and-transition), [Route decision](#route-decision), [Foreman inference](#foreman-inference), [Foreman command](#foreman-command), [Attempt reservation](#attempt-reservation), [Triage configuration, binding and accepted scope](#triage-configuration-binding-and-accepted-scope), [Accepted triage route dispatch](#accepted-triage-route-dispatch), [Authored workflow, draft and activation](#authored-workflow-draft-and-activation), [Authored entry and successor dispatch](#authored-entry-and-successor-dispatch), [Delegation](#delegation), [Branch dispatch and branch slot](#branch-dispatch-and-branch-slot), [Secondary repository base and head](#secondary-repository-base-and-head), [Workflow join](#workflow-join), [Join conflict report](#join-conflict-report), [Repository delivery](#repository-delivery), [Repository validation](#repository-validation), [Exact review](#exact-review), [Review repair](#review-repair), [Sandbox acquisition](#sandbox-acquisition), [Sandbox stop](#sandbox-stop), [Linear transition receipt](#linear-transition-receipt), [Workflow editor (client state)](#workflow-editor-client-state), [Minor client machines](#minor-client-machines), [Tables and symbols without a state machine](#tables-and-symbols-without-a-state-machine-3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [Bots](#bots)                                                                                                                                       | [Bot turn](#bot-turn), [Turn runner (worker memory)](#turn-runner-worker-memory), [Bot](#bot), [Bot message log](#bot-message-log), [Action card](#action-card), [Message image](#message-image), [Model call ledger and spend limits](#model-call-ledger-and-spend-limits), [Thread summary](#thread-summary), [Notes](#notes), [Session event outbox and briefs](#session-event-outbox-and-briefs), [Workspace default model](#workspace-default-model), [Browser state](#browser-state), [Tables and symbols without a state machine](#tables-and-symbols-without-a-state-machine-4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [Connectors, events, automations, Linear and delivery](#connectors-events-automations-linear-and-delivery)                                          | [Connector installation](#connector-installation), [Connector actor link](#connector-actor-link), [Slack OAuth flow](#slack-oauth-flow), [Connector resource mapping](#connector-resource-mapping), [Subscription cursor](#subscription-cursor), [Outbound connector delivery](#outbound-connector-delivery), [Notice producers](#notice-producers), [Slack review card](#slack-review-card), [Slack modal context](#slack-modal-context), [Slack review action](#slack-review-action-1), [Slack event receipt](#slack-event-receipt), [GitHub request rule](#github-request-rule), [GitHub work intake](#github-work-intake), [GitHub comment](#github-comment), [GitHub pull request automation event](#github-pull-request-automation-event), [Linear issue discovery](#linear-issue-discovery), [Linear outbound policy](#linear-outbound-policy), [Linear status mapping and stage routing](#linear-status-mapping-and-stage-routing), [Linked Linear session transition](#linked-linear-session-transition), [Linear automation span scan](#linear-automation-span-scan), [Automation rule](#automation-rule), [Automation schedule](#automation-schedule), [Automation occurrence](#automation-occurrence), [Monitoring binding](#monitoring-binding), [Monitoring incident](#monitoring-incident), [Factory event subscription](#factory-event-subscription), [Factory event delivery](#factory-event-delivery), [Delivery command](#delivery-command), [GitHub Actions delivery request](#github-actions-delivery-request), [Deployment source](#deployment-source), [Deployment observation](#deployment-observation), [Canonical merge evidence](#canonical-merge-evidence), [Revert records](#revert-records), [Factory context source](#factory-context-source), [Factory memory](#factory-memory), [GitHub refresh deduplication](#github-refresh-deduplication), [GitHub App install flow](#github-app-install-flow), [Browser state](#browser-state-1), [Tables and symbols without a state machine](#tables-and-symbols-without-a-state-machine-5)                                                                                                                                                                                                                                                                                                                                                                        |
| [Benchmarks, evaluations, scorers, diagnosis, improvements and projections](#benchmarks-evaluations-scorers-diagnosis-improvements-and-projections) | [Evaluation job](#evaluation-job), [Evaluation attempt and judge invocation](#evaluation-attempt-and-judge-invocation), [Evaluation lane, judge profile and scorer pause](#evaluation-lane-judge-profile-and-scorer-pause), [Evaluation admission backfill](#evaluation-admission-backfill), [Benchmark schedule](#benchmark-schedule), [Benchmark trial](#benchmark-trial), [Live sandbox binding](#live-sandbox-binding), [Benchmark inference request and connection](#benchmark-inference-request-and-connection), [Benchmark tasks and suites](#benchmark-tasks-and-suites), [Benchmark experiment and comparison export](#benchmark-experiment-and-comparison-export), [Replay policy and execution](#replay-policy-and-execution), [Diagnosis](#diagnosis), [Failure cohort and review](#failure-cohort-and-review), [Improvement proposal and review](#improvement-proposal-and-review), [Improvement publication](#improvement-publication), [Improvement validation and adoption](#improvement-validation-and-adoption), [Flow projection](#flow-projection), [Scorer revisions, sampling and calibration](#scorer-revisions-sampling-and-calibration), [Routing activation, canary and rollback](#routing-activation-canary-and-rollback), [Routing draft evidence](#routing-draft-evidence), [Provider model catalog](#provider-model-catalog), [Model price](#model-price), [Analytics export](#analytics-export), [Revert relationship and coverage](#revert-relationship-and-coverage), [Tables and symbols without a state machine](#tables-and-symbols-without-a-state-machine-6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| [Auth, credentials, sandboxes, workspaces and governance](#auth-credentials-sandboxes-workspaces-and-governance)                                    | [Email code sign-in](#email-code-sign-in), [Codex device sign-in](#codex-device-sign-in), [Codex credential](#codex-credential), [Cursor sign-in](#cursor-sign-in), [Worker auth dispatch](#worker-auth-dispatch), [Personal API keys](#personal-api-keys), [Sandbox connection](#sandbox-connection), [Sandbox connection mutation lock](#sandbox-connection-mutation-lock), [Active sandbox provider](#active-sandbox-provider), [Workspace resource operation](#workspace-resource-operation), [Workflow sandbox acquisition and stop](#workflow-sandbox-acquisition-and-stop), [Sandbox capability check](#sandbox-capability-check), [Sandbox acquisition and stop (process)](#sandbox-acquisition-and-stop-process), [Sandbox command](#sandbox-command), [Detached sandbox command](#detached-sandbox-command), [Benchmark replay network seal](#benchmark-replay-network-seal), [Workspace invitation](#workspace-invitation), [Workspace member](#workspace-member), [Workspace deletion](#workspace-deletion), [Workspace onboarding](#workspace-onboarding), [Factory](#factory), [Factory member](#factory-member), [Execution policy](#execution-policy), [Factory definition](#factory-definition), [Factory smoke test](#factory-smoke-test), [Factory routing activation](#factory-routing-activation), [Service principal and execution grant](#service-principal-and-execution-grant), [Factory machine token](#factory-machine-token), [Factory OAuth client](#factory-oauth-client), [Factory OAuth authorization](#factory-oauth-authorization), [Factory OAuth grant and token pair](#factory-oauth-grant-and-token-pair), [Factory command admission](#factory-command-admission), [Workspace secret and secret bindings](#workspace-secret-and-secret-bindings), [MCP server and skill revisions](#mcp-server-and-skill-revisions), [Settings forms (client)](#settings-forms-client), [Tables and symbols without a state machine](#tables-and-symbols-without-a-state-machine-7)                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [Client state](#client-state)                                                                                                                       | [Session detail view model](#session-detail-view-model), [Exact review link](#exact-review-link), [Session title editor](#session-title-editor), [Request changes sheet and review threads](#request-changes-sheet-and-review-threads), [Artifact panel](#artifact-panel), [Specification questions](#specification-questions), [Review evidence, repairs and PR checks](#review-evidence-repairs-and-pr-checks), [Create session dialog](#create-session-dialog), [Session image attachment](#session-image-attachment), [Session option catalog](#session-option-catalog), [Sessions list row](#sessions-list-row), [Sidebar sessions](#sidebar-sessions), [Sessions board](#sessions-board), [Realtime recovery](#realtime-recovery), [Dictation](#dictation), [Provider sign-in and saved keys](#provider-sign-in-and-saved-keys), [Shared request hooks](#shared-request-hooks), [Run list, inspector and live transcript](#run-list-inspector-and-live-transcript), [Session conversation](#session-conversation-1), [Pull request banner, merge status and retained content](#pull-request-banner-merge-status-and-retained-content), [Factory configuration draft](#factory-configuration-draft), [Settings with an expected revision](#settings-with-an-expected-revision), [Settings without a revision](#settings-without-a-revision), [Workspace invitations](#workspace-invitations), [Factory management](#factory-management), [Sandbox connection and capability check](#sandbox-connection-and-capability-check), [Repository setup](#repository-setup-1), [Onboarding flow](#onboarding-flow), [Onboarding pipeline editor](#onboarding-pipeline-editor), [Definition editor and candidate tests](#definition-editor-and-candidate-tests), [Automations](#automations), [Idempotent form commands](#idempotent-form-commands), [Revision forms](#revision-forms), [Connectors](#connectors), [Access and governance forms](#access-and-governance-forms), [Context sources and memories](#context-sources-and-memories), [Inbox subscription](#inbox-subscription), [Failure diagnosis, analytics data and comparison schedule](#failure-diagnosis-analytics-data-and-comparison-schedule), [Sign-in form and captcha](#sign-in-form-and-captcha), [Create workspace form](#create-workspace-form), [App shell](#app-shell), [Tables and symbols without a state machine](#tables-and-symbols-without-a-state-machine-8) |

## Sessions, jobs and worker

### Session phase

**State lives in** `public.sessions.phase_status`, `current_stage_id`, `current_artifact_id`, `current_artifact_version`, `rejection_count`, `archived_at`. **Owners**: the RPCs below; TypeScript writes `archived_at` only through `unarchiveSession()` in `src/lib/pipeline/archive.ts`.

**States**: `in_progress` (queued or executing, or a published artifact waiting behind the pending-review gate), `awaiting_review` (a named artifact is open for a decision), `rejected` (parked: feedback submitted, attempt failed, canceled or rerouted; may hold a queued job), `approved` (final stage accepted). `archived_at` is orthogonal and freezes execution.

| From                                                           | Event / function                                                                                                               | To                                                                                                                                                                                                                       | Guard                                                                                                                                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none                                                           | `internal.create_attributed_session_from_profile` (all `create_session_*` / `restart_session_*`)                               | `in_progress`, first stage, job + run queued                                                                                                                                                                             | request receipt, stage selection, repository and membership checks                                                                                                           |
| `in_progress`, `rejected`, `awaiting_review`                   | `start_session_job_attempt`                                                                                                    | `in_progress`, gate cleared                                                                                                                                                                                              | exact job/attempt, expected stage and version, unarchived, budget admissible, workflow running, attempt has no run yet; from `awaiting_review` the job has no successful run |
| `in_progress`                                                  | `publish_session_job_attempt` inside `adopt_session_checkpoint_publication`                                                    | `awaiting_review`, new artifact and version                                                                                                                                                                              | exact running job/run, version CAS, `should_defer_review_for_pr_sync` false                                                                                                  |
| `in_progress`                                                  | same, code-producing run                                                                                                       | `in_progress` with gate set, job and run `success`                                                                                                                                                                       | `should_defer_review_for_pr_sync` true                                                                                                                                       |
| `in_progress` + gate                                           | `internal.promote_session_pending_review_now`                                                                                  | `awaiting_review`, gate cleared                                                                                                                                                                                          | unarchived, current artifact equals gate artifact                                                                                                                            |
| `in_progress` + gate                                           | `start_session_review_repair`                                                                                                  | `in_progress`, gate cleared, repair job queued                                                                                                                                                                           | live hold, no active job, observation matches the head, repair limit and budget                                                                                              |
| `awaiting_review`                                              | `approve_session_stage`, stages remain                                                                                         | `in_progress` at the next selected stage, artifact null, version = highest retained, `rejection_count` 0, job queued                                                                                                     | displayed stage, artifact, version, review revision; no blocking thread; no unpublished active work                                                                          |
| `awaiting_review`                                              | `approve_session_stage`, final stage                                                                                           | `approved`; also archived unless Linear-linked without a landing stage                                                                                                                                                   | same                                                                                                                                                                         |
| `awaiting_review`                                              | `reject_session_stage`                                                                                                         | `rejected`, `rejection_count` + 1, job queued or adopted                                                                                                                                                                 | stage, artifact, version match, unarchived                                                                                                                                   |
| `awaiting_review`                                              | `reject_session_stage`, budget exhausted                                                                                       | `rejected`, feedback saved, no job                                                                                                                                                                                       | same                                                                                                                                                                         |
| `in_progress`                                                  | `fail_session_job_attempt`                                                                                                     | `rejected` (job requeued or `error`)                                                                                                                                                                                     | owning attempt, job stage equals current stage                                                                                                                               |
| `in_progress`                                                  | `cancel_session_job_attempts(p_park_phase_status => true)`                                                                     | `rejected`, gate cleared                                                                                                                                                                                                 | expected run still owns the job, when given                                                                                                                                  |
| any unarchived                                                 | `archive_session_job_attempts`                                                                                                 | same phase archived; `in_progress` becomes `rejected`, or the phase before a canceled join; gate cleared                                                                                                                 | first archive time is kept                                                                                                                                                   |
| any                                                            | `archive_session_job_attempts(p_completed => true)` (Linear Done, no landing stage)                                            | `approved`, archived                                                                                                                                                                                                     | session row lock                                                                                                                                                             |
| any unarchived, including `approved` and a gated `in_progress` | `apply_linear_session_transition`, Rework or landing route                                                                     | `rejected` at the target stage, `rejection_count` 0, `public.session_artifact_feedback` and completions of that stage and later ones deleted, job queued; a set gate is cleared when that attempt starts or by the sweep | new state span, session and routing `updated_at` CAS, budget, triage scope not yet accepted                                                                                  |
| `in_progress`, `rejected`                                      | `apply_linear_session_transition`, `todo` / `in_progress` route                                                                | unchanged; job queued or active job adopted                                                                                                                                                                              | same, and no pending-review gate on the current artifact; a gated session and every other phase only record the span                                                         |
| `approved`                                                     | `internal.enqueue_factory_workflow_join`                                                                                       | `in_progress`, unarchived, join job queued                                                                                                                                                                               | workflow join marker                                                                                                                                                         |
| `in_progress`, `awaiting_review`                               | `internal.enqueue_factory_workflow_join`                                                                                       | unchanged until the join job's attempt starts                                                                                                                                                                            | same                                                                                                                                                                         |
| `in_progress`, `rejected`                                      | `internal.park_factory_workflow_join_review` (from run cancellation, archive, workflow pause or cancel, final attempt failure) | the phase and archive time before the join                                                                                                                                                                               | join job `error` or `canceled`, no active job, same stage, artifact and version, unarchived, earlier phase `awaiting_review` or `approved`                                   |
| `in_progress`                                                  | `control_factory_workflow_lifecycle` pause                                                                                     | `in_progress` without a job; resume requeues the same job                                                                                                                                                                | workflow generation CAS; a stage that resume skips, or a canceled workflow, becomes `rejected`                                                                               |
| archived                                                       | `unarchiveSession()`                                                                                                           | same phase, unarchived                                                                                                                                                                                                   | guarded UPDATE; refused once retained content is erased                                                                                                                      |

**Invariants**

1. `awaiting_review` names an artifact. Enforced by triggers `zz_enforce_session_review_artifact_*`.
2. An unarchived `in_progress` session has an active job, a pending-review gate or a live or paused workflow. Code only; monitored as `NoStrandedInProgress`.
3. Archived or approved sessions have no active job. Session row lock in each RPC; monitored as `FrozenHasNoWork`.
4. No run executes while a review is open. Phase guards in start and promote; monitored as `NoReviewWhileGenerating`. A _queued_ job may coexist with an open review; approval then refuses with 55000.
5. Artifact versions never repeat in a session and stage. Unique `(session_id, stage_slug, version)` plus trigger `sessions_preserve_artifact_version_history`.
6. A decision applies to the displayed artifact only. Session row lock plus stage, artifact, version and revision comparison.
7. `rejection_count` identifies a rejection within one review cycle of a stage. It returns to 0 on stage approval and Linear reroute, so a later cycle reuses values; the surviving `session_artifact_feedback` rows mark the current cycle. Code only; `public.artifact_feedback_batches` has no unique key on it.
8. `sessions.(workspace_id, linear_issue_id)` is unique when set. Partial unique index.

**Retry, race and double-submit behaviour**: approve, reject, cancel, archive and Linear routing serialize on the session row; the loser re-reads the phase and gets 55000, 40001 or PT412. Follow-ups carry a request id and replay from a receipt. Approval has no request id: a second click is refused because the phase moved. A rejection saved after the budget ran out answers with its `feedbackBatchId` and `executionExhausted: true`, without a job or run. Unarchive never requeues work. An approved triage root (a row in `internal.factory_workflow_triage_bindings` with an accepted scope) can also be rerouted by Linear, but the approval of the rerun raises PT409 "Accepted scope was already recorded for another review identity.", so the session stays `awaiting_review`; adopted joins and repairs of that root can be approved. Lock order is session, job, run, publication, PR sync.

### Agent job

**State lives in** `public.agent_jobs.status`, `attempt_count`, `scheduled_at`, `git_continuity_release_revision`, `claimed_worker_runtime`. **Owners**: queue, attempt and lifecycle RPCs.

**States**: `queued` (claimable when `scheduled_at` is due), `started` (treated as running; no function writes it), `running` (claimed by attempt N), `success`, `error`, `canceled`.

| From       | Event / function                                                                       | To                                                    | Guard                                                                                                                                                                               |
| ---------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none       | create, approve, reject, `enqueue_session_job_with_run`, review repair, workflow join  | `queued` + unbound queued run                         | active-job index; trigger `admit_agent_job_execution` can drop the insert when the budget is spent                                                                                  |
| `queued`   | `claim_next_agent_job`                                                                 | `running`, attempt + 1                                | release enabled, workspace live, workspace concurrency, workflow running, matching worker runtime, session enrolled in Git continuity, sandbox connection not changing, skip locked |
| `running`  | `complete_session_job_attempt`, checkpoint adoption                                    | `success`                                             | exact attempt's run is `success`                                                                                                                                                    |
| `running`  | `fail_session_job_attempt`, retryable                                                  | `queued`, backoff 5·2^n up to 300 s                   | attempts minus deferral credits below the limit (the pinned definition's `agent.maxRetries` when pinned), stage current, unarchived, budget                                         |
| `running`  | `fail_session_job_attempt`, final; `fail_deadline_*`                                   | `error`                                               | exact attempt                                                                                                                                                                       |
| `running`  | `defer_session_job_for_continuity_release`                                             | `queued`, one deferral credit                         | release paused or revision changed, attempt not started                                                                                                                             |
| active     | `cancel_session_job_attempts`, `archive_session_job_attempts`, Linear reroute          | `canceled`                                            | session lock                                                                                                                                                                        |
| active     | `reject_session_stage` replacing a publishing job; `approve_session_stage` closing one | `success` (or `error` with no live or successful run) | session lock                                                                                                                                                                        |
| `canceled` | `control_factory_workflow_lifecycle` resume                                            | `queued`                                              | job was paused by that workflow                                                                                                                                                     |

**Invariants**

1. One active job per session. Unique indexes `agent_jobs_active_session_idx`, `agent_jobs_active_dedupe_key_idx`.
2. Terminal jobs do not reactivate except `canceled` to `queued`; attempts never decrease. Trigger `zz_enforce_agent_job_transition`.
3. A successful job has a successful run for its attempt. RPC code; monitored as `SuccessJobHasSuccessRun`.
4. Only the holder of `(id, attempt_count)` may settle an attempt. CAS under the job lock.
5. Claims beyond the retry limit are only deferrals or workflow resumes. Code; monitored as `RetryLimitExceeded`.

**Retry, race and double-submit behaviour**: enqueue returns the existing active job with `created = false`, including a job in backoff, whose run id is null. A late settle for an older attempt changes nothing. Repeating complete is a success; repeating fail is a no-op.

### Agent run

**State lives in** `public.agent_runs.status`, `attempt_count` (null = unbound placeholder), `last_activity_at`, `sandbox_*`, usage provenance and `usage_finalized_at`. **Owners**: attempt RPCs; `processor.ts` attaches the sandbox and marks `source_recovery_required`.

| From      | Event / function                                | To                                  | Guard                   |
| --------- | ----------------------------------------------- | ----------------------------------- | ----------------------- |
| none      | enqueue paths                                   | `queued`, attempt null              | one placeholder per job |
| `queued`  | `start_session_job_attempt`                     | `running`, attempt bound            | see Session phase       |
| none      | `start_session_job_attempt` on a retry          | `running`                           | no placeholder left     |
| active    | `start_session_job_attempt` for a later attempt | `error`                             | older attempt           |
| `running` | publish / adopt                                 | `success`                           | exact attempt           |
| active    | fail RPCs                                       | `error` + one `run_failure` message | exact attempt           |
| active    | cancel, archive, reroute, reject of a live run  | `canceled`                          | session lock            |

**Invariants**: 1. One run per job attempt (unique `agent_runs_job_attempt_idx`). 2. Terminal statuses are final (trigger using `internal.lifecycle_transition_allowed`). 3. A running run belongs to a running job (code; monitored). 4. Usage has a value exactly when its provenance is not `unavailable` (CHECK). 5. One terminal failure message per run (unique index).

**Retry, race and double-submit behaviour**: canceling a terminal run returns it unchanged. A sandbox attached after cancellation is stopped by the guarded attach path. Usage updates are accepted only while the run is `running`; measured values are not replaced by estimates.

### Pending-review gate and review hold (session side)

**State lives in** `public.session_pr_sync.pending_review_*` and `review_hold_*`. **Owners**: `ensure_session_pending_review`, `hold_session_pending_review`, `promote_session_pending_review(_now)`, `clear_session_pending_review`, `release_expired_pending_pr_reviews`.

| From          | Event / function                                 | To                               | Guard                                                            |
| ------------- | ------------------------------------------------ | -------------------------------- | ---------------------------------------------------------------- |
| clear         | publication of a code artifact                   | gated                            | sync `pending` or `error`, artifact current, phase `in_progress` |
| gated         | PR sync settles, hold not configured             | clear, session `awaiting_review` | current target generation                                        |
| gated         | PR sync settles, hold configured                 | gated + held with deadline       | open PR epoch, release enabled                                   |
| held          | settle, member release, deadline                 | clear, session `awaiting_review` | artifact unchanged                                               |
| held          | `start_session_review_repair`                    | clear, repair queued             | see Session phase                                                |
| gated         | 5 minutes, terminal sync failure, release paused | clear, session `awaiting_review` | phase `in_progress`, artifact current                            |
| gated or held | start, cancel (parking), archive                 | clear                            | session lock                                                     |

**Invariants**: 1. The three gate columns are set together (CHECK `session_pr_sync_pending_review_pair`). 2. Hold columns agree (CHECK `session_pr_sync_review_hold_shape`). 3. A gate opens a review only for the current artifact (code under session lock).

**Retry, race and double-submit behaviour**: a second sync receipt finds no gate and changes no phase. A member's manual retry may queue behind the gate; the gate stays until that attempt starts.

### Linear state-span receipt

**State lives in** `internal.session_linear_transition_receipts`. **Owners**: trigger `sessions_seed_linear_transition_receipt`, `apply_linear_session_transition`.

| From     | Event                           | To                                                                              | Guard                                                                                                                                                |
| -------- | ------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| none     | session insert                  | baseline (`baseline_at`, no span)                                               | trigger                                                                                                                                              |
| baseline | span older than the baseline    | recorded, no stage work                                                         | Done and Canceled still apply                                                                                                                        |
| span A   | newer span B                    | applied: `routed`, `queued`, `archived`, `completed`, `observed` or `exhausted` | started/updated order, session and routing CAS; `todo` / `in_progress` is `observed` while the current artifact waits behind the pending-review gate |
| span A   | span A, same route and target   | `duplicate`                                                                     | none                                                                                                                                                 |
| span A   | span A, changed route or target | applied once more                                                               | none                                                                                                                                                 |
| span A   | older observation               | `stale`, unchanged                                                              | order comparison                                                                                                                                     |

**Invariants**: 1. A span with an unchanged effective route acts once (receipt under the session lock). 2. Routing never unarchives (code). 3. A failed replacement rolls back the transition and the receipt (one transaction).

**Retry, race and double-submit behaviour**: any concurrent session update makes the snapshot `stale`; the next sweep retries. `missing_stage` does not consume the span; `exhausted` does.

### Execution budget

**State lives in** `sessions.execution_policy_revision_id`, `execution_repair_attempts`, `execution_exhausted_at`, `execution_exhaustion_code`, `execution_exhaustion_detail`, `agent_jobs.is_repair`. **Owners**: `reserve_session_repair_attempt`, `refresh_session_execution_exhaustion`, `exhaust_session_execution`.

States: admissible, exhausted. `exhaust_session_execution` moves admissible to exhausted once and the first code is kept; no function moves back.

**Invariants**: 1. Reserved repairs never exceed the pinned policy (trigger `zz_enforce_session_repair_budget_*`). 2. Exhausted sessions admit no job and start no attempt (insert trigger and start check). 3. The pinned revision's limits do not change (immutable revision row).

**Retry, race and double-submit behaviour**: reservation runs under the session lock. Rejecting an exhausted session saves feedback without queueing; approving a non-final stage of one is refused; approving the final stage is allowed.

### Plan auto-approval

**State lives in** `sessions.auto_approve_plan_stage_id`, `auto_approve_plan_attempted_artifact_id`. **Owners**: `pin_session_auto_approve_plan_stage`, `src/lib/pipeline/auto-approve-plan.ts`.

| From                      | Event                               | To                                               | Guard                               |
| ------------------------- | ----------------------------------- | ------------------------------------------------ | ----------------------------------- |
| off                       | creation with the option            | armed for the plan stage                         | creation transaction                |
| armed, artifact in review | `maybeAutoApprovePlanStage` success | stage approved as the creator                    | full approval guards                |
| armed                     | non-retryable refusal               | attempted for that artifact                      | update filtered by current artifact |
| armed                     | transient failure                   | unchanged; `drainAutoApprovedPlanStages` retries | error code list                     |

**Invariant**: at most one refused attempt per artifact (code only). A new artifact arms it again.

**Sweep bounds**: `drainAutoApprovedPlanStages` tries the oldest sessions first and stops after 10 settled sessions or 60 seconds. A transient failure does not count toward the 10, so it cannot hold back newer plans; each one is logged as `[plan-auto-approval] will retry`.

### Manual-retry feedback and retry checkpoints

**State lives in** `public.artifact_feedback_batch_jobs`, `public.session_retry_checkpoints`, `public.session_retry_checkpoint_jobs`, `internal.session_context_manual_retry_origins`.

| From                       | Event                                          | To                                                                                      | Guard                                                                                                                                                                                                                |
| -------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| unbound job                | feedback batch inserted                        | job linked to that batch                                                                | trigger                                                                                                                                                                                                              |
| unbound `manual_retry` job | `internal.bind_manual_retry_feedback` at start | linked to the one matching batch; no match leaves the job unlinked; several raise 23514 | first start only; the batch has the session's stage and `rejection_count`, a version not above the current one, a `session_artifact_feedback` row for its target version, and no automatic repair of a later version |
| no checkpoint              | `save_session_retry_checkpoint`                | saved snapshot                                                                          | owned running attempt, durable object, before the deadline                                                                                                                                                           |
| saved snapshot             | handoff save                                   | final handoff snapshot                                                                  | not yet bound to a job                                                                                                                                                                                               |
| failed run with snapshot   | `enqueue_session_retry_with_checkpoint`        | new job bound to the snapshot                                                           | timeout failure, same stage, Git input and `rejection_count`                                                                                                                                                         |

**Invariants**: 1. A job has at most one batch and one checkpoint (primary keys). 2. Batch links are append-only (trigger). 3. A checkpoint head differs from its input (CHECK).

**Retry, race and double-submit behaviour**: saving the same snapshot again succeeds. Starting a later attempt of a linked job keeps its batch. A Linear reroute deletes the `session_artifact_feedback` rows of the target stage and later ones, so batches of an earlier review cycle never match, even when `rejection_count` has the same value again.

### Git continuity release

**State lives in** `internal.git_continuity_release_control` (`enabled`, `revision`), `internal.git_continuity_release_audit`, `internal.session_job_release_deferrals`, `agent_jobs.git_continuity_release_revision`. **Owners**: `set_git_continuity_release`, `claim_next_agent_job`, `defer_session_job_for_continuity_release`.

| From                         | Event                                 | To                             | Guard                       |
| ---------------------------- | ------------------------------------- | ------------------------------ | --------------------------- |
| paused                       | `set_git_continuity_release(true)`    | enabled, revision + 1, audited | expected revision           |
| enabled                      | `set_git_continuity_release(false)`   | paused, revision + 1, audited  | expected revision           |
| job claimed under revision R | start with another revision or paused | job `queued`, credit recorded  | raises P499P, worker defers |

**Invariants**: 1. One control row (singleton key). 2. One credit per job attempt (primary key); credited attempts do not count toward the retry limit. 3. Work starts only under the revision that claimed it (start check).

### Worker dispatch (Cloudflare)

**State lives in** `public.worker_dispatches.dispatched_at`, `execution_started_at`, `deadline_at`; Durable Object alarm in `cloudflare/index.ts`. **Owners**: `claim_next_worker_dispatch`, `begin_worker_dispatch`, `src/worker/cloudflare/dispatch.ts`.

| From                           | Event                                                 | To                            | Guard                                                     |
| ------------------------------ | ----------------------------------------------------- | ----------------------------- | --------------------------------------------------------- |
| job `queued`                   | `claim_next_worker_dispatch`                          | claimed row                   | global advisory lock and maximum, queue claim             |
| claimed                        | Workflow created                                      | dispatched                    | workflow id `job-<id>-<attempt>`                          |
| dispatched                     | `begin_worker_dispatch`                               | executing                     | job still running this attempt, not begun, deadline ahead |
| claimed, dispatched, executing | Workflow lost, interrupted or past deadline           | attempt recovered or failed   | exact attempt                                             |
| claimed, dispatched, executing | continuity deferral                                   | row deleted, job queued again | no active or successful run for this attempt              |
| claimed                        | delivery finds the job no longer running this attempt | row deleted                   | exact attempt                                             |

**Invariants**: 1. One dispatch per job attempt, one Workflow id (primary and unique keys). 2. An attempt begins once (CAS on `execution_started_at`). A replayed Workflow step therefore cannot run the stage twice.

### Node worker process

**State lives in** memory: `createWorkerLifecycle` (`lifecycle.ts`), `createTimerTaskTracker` (`shutdown.ts`), scheduler active set (`scheduler.ts`); `public.worker_heartbeats`.

| From                             | Event                                         | To                                                                           | Guard                                                                                                                              |
| -------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `running`                        | control `drain`                               | `draining`: claims, maintenance timers and auxiliary intake stop             | one way                                                                                                                            |
| `draining`                       | jobs, auxiliary work and tracked tasks settle | `drained`, still heartbeating                                                | `Promise.all` of the three waits; the task wait repeats until no tracked task is active, including tasks started by a running task |
| `running`, `draining`, `drained` | SIGINT or SIGTERM                             | `stopping`: starts the same drain if none has started, resolves once drained | none                                                                                                                               |
| registered                       | graceful stop                                 | heartbeat row deleted                                                        | heartbeats settled first                                                                                                           |

**Invariants**: 1. No job claim starts after draining begins (scheduler flag), and no timer or stall sweep starts a canonical PR drain (`draining` flag). A reconciliation sweep already running finishes its remaining steps, including its leased PR and merge drains, before the worker is drained. 2. A late heartbeat cannot recreate a deleted row (UPDATE only). 3. Single-flight flags stop the 15 s canonical PR and merge timers, the 2 s Slack inbox and connector reply drains, run exports, the invariant monitor and most factory tasks from overlapping themselves (memory only). The reconciliation, stall and reaper ticks have no flag, and the reconciliation sweep runs the PR and merge drains outside theirs; database leases and attempt checks cover the overlap.

### Smaller machines

| Machine                  | State                                                                            | Transitions                                                                                                                                                                           | Enforced by                                                                                                                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Stall recovery           | `last_activity_at`, heartbeat                                                    | running and stale with no fresh heartbeat: publication recovery, deferral, or `fail_stalled_session_job_attempt`                                                                      | exact attempt CAS; returns `stale` for a live publication                                                                                                                                        |
| Sandbox reaper           | sandbox id recorded on a run, capability check or Codex sign-in, plus its status | older than 5 minutes and no longer owned: stopped; a failed stop is retried on the next sweep                                                                                         | only recorded ids; retained source is skipped; a successful run's current attempt is protected while its job is active or a fresh worker heartbeat lists it                                      |
| Session creation request | `internal.session_creation_requests`                                             | absent to accepted; same id and hash replays, different hash P0005                                                                                                                    | advisory lock, primary key                                                                                                                                                                       |
| Cancellation request     | `internal.session_cancellation_requests`                                         | absent to accepted; replay returns the recorded run ids                                                                                                                               | advisory lock, primary key                                                                                                                                                                       |
| Mutation receipt         | `internal.session_mutation_receipts`                                             | absent to accepted; replay returns the stored result                                                                                                                                  | key lock, unique `(workspace, factory, operation, request)`                                                                                                                                      |
| Attempt phase timing     | `public.session_attempt_phase_timings`                                           | open to ended with outcome; ending the run closes open rows                                                                                                                           | CHECK end and outcome together; trigger                                                                                                                                                          |
| Run transcript           | `public.agent_run_events`, `public.agent_run_transcript_expirations`             | capturing (contiguity by `capture_gap`), `capture_end`, expired, purged in batches                                                                                                    | primary key `(run, attempt, sequence)`; identical re-append succeeds; expiry row stamped `purged_at` when empty                                                                                  |
| Stage completion         | `public.session_phase_completions`                                               | absent to present on approval; deleted from the target stage on by Linear reroute                                                                                                     | session lock                                                                                                                                                                                     |
| Session pin              | `public.session_pins`                                                            | absent to pinned to absent; pinning beyond 50 live pins per member is PT409                                                                                                           | primary key `(member, session)`; the count runs under a per-member advisory lock (`session_pins:<member>`); unpinning takes no lock                                                              |
| Pipeline stage           | `public.pipeline_stages.archived_at`, `position`; `public.pipelines`             | absent to live to archived when `rewrite_default_pipeline` omits it, back to live when it is submitted again; a new stage keeps its submitted id unless that id already names a stage | pipeline row lock; unique slug and position per pipeline (deferred); a repeated save updates that stage; last save wins; Linear routes follow renames; archiving moves them to the nearest stage |
| Invariant violation      | `internal.invariant_violations`                                                  | absent to open to resolved to deleted after 30 days; recurrence opens a new row                                                                                                       | table lock, unique open row per check and entity                                                                                                                                                 |

### Tables and symbols without a state machine

`public.session_factory_admission_inputs`: immutable record of the definition revision, stages, policy, model, actor and routing decision a session was admitted with (guard trigger). `public.session_factory_routing_overrides` and `public.session_factory_stage_routing_decisions` are immutable records of the routing chosen at admission (triggers).

Immutable records and receipts: `public.session_artifacts`, `session_artifact_feedback` (last write per target version), `public.session_stage_approval_receipts`, `public.session_attempt_manifests`, `public.session_run_context_manifests`, `public.session_job_git_inputs` (pinned once), `public.session_selected_stages`, `public.session_restart_lineages`, `public.agent_run_messages`, `public.execution_policy_revisions` (append-only) and `public.execution_policies` (pointer to the current revision).

Described in other sections: `public.session_attachments`, `public.session_source_deliveries`, `public.session_checkpoint_publications`, `session_pr_sync` synchronization columns, `public.session_pr_merge_requests`, `public.session_review_repairs`, `artifact_feedback_batches`, `public.worker_auth_dispatches`.

Stateless symbols: `src/lib/sessions/commands.ts`, `src/lib/pipeline/retry-failure.ts`, `src/lib/pipeline/worker-attempt-deadline.ts`, `src/worker/control.ts` (transport for the process machine).

## Git continuity and pull requests

Lock order: workspace (share, where taken) → `public.sessions` → `public.agent_jobs` → `public.agent_runs` → `public.session_checkpoint_publications` → `public.factories` (KEY SHARE, through the foreign keys of `internal.factory_outcome_observations` and `internal.factory_outbound_events`, which triggers on `agent_jobs`, `agent_runs` and `public.session_git_checkpoints` write); for pull requests `sessions` → `public.session_pr_sync` → `public.session_pr_epochs` → `public.session_pr_operations`; for merges `sessions` → `public.session_pr_merge_requests`. Drains take sessions with `skip locked`. All writers are service-role RPCs unless noted.

### Session Git lineage

**State lives in** `public.session_git_roots`, `public.session_job_git_inputs.pinned_run_id` / `.pinned_attempt_count`, `session_git_checkpoints`, `public.session_git_heads.checkpoint_run_id`.
**Owners**: `internal.prepare_session_job_git_input` (enqueue, approval, rejection, repair), `pin_session_job_git_input` (worker), checkpoint adoption.
**States** of a job input: _absent_; _selected_ (row, binding pair null); _pinned_ (binding pair set once). A session is _unrooted_, _rooted_ (repository, base branch and initial commit fixed) or _headed_ (one current checkpoint).

| From             | Event / function                | To                           | Guard                                                                                                                      |
| ---------------- | ------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| absent           | `prepare_session_job_git_input` | selected                     | job `queued`, no live run; an explicit checkpoint must be the session head                                                 |
| absent, unrooted | `pin_session_job_git_input`     | rooted, pinned               | job and run are the current attempt; session `in_progress`; repository connected, not archived, installation not suspended |
| selected         | `pin_session_job_git_input`     | pinned                       | same; observed commit equals the selected commit                                                                           |
| pinned           | later attempt of the same job   | unchanged                    | the input and first binding are kept                                                                                       |
| headed or rooted | checkpoint adoption             | headed on the new checkpoint | see Checkpoint publication                                                                                                 |

**Invariants**

1. Roots, checkpoints and every identity field of an input are immutable; the binding pair is written once. (trigger `guard_git_lineage`)
2. Lineage rows are deleted only with their session or workspace. (trigger)
3. A new input starts from the current session head, or from the root when there is no head. (trigger, session lock)
4. A checkpoint row exists only for a successful run whose retained remote ref was verified under a live publication lease. (trigger)
5. The base branch survives a default-branch rename. (stored on the root)

**Retry, race and double-submit behaviour**: a job retry advances `attempt_count` and reuses the input. A second prepare for the same job is a no-op, or 23514 if it names another checkpoint. A second pin with other values fails with 23514.

### Checkpoint publication

**State lives in** `session_checkpoint_publications`: `status`, `claim_id`, `lease_expires_at`, `deadline_at`, `next_attempt_at`, `publication_attempt_count`, `remote_verified_*`.
**Owners**: `prepare_run_source_and_checkpoint_publication` (`source-delivery.ts`), `claim_session_checkpoint_publication`, `release_session_checkpoint_publication`, `adopt_session_checkpoint_publication` (`checkpoint-publication.ts`; worker timer, reconciliation, Cloudflare maintenance).
**States**: `pending`; `claimed` (two-minute lease, never past the deadline); `adopted` (terminal); `stale` (terminal).

| From                                          | Event / function                                | To                                                                                    | Guard                                                                                                                           |
| --------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| none                                          | `prepare_run_source_and_checkpoint_publication` | `pending`                                                                             | current job attempt and artifact version; source and artifact intent saved in the same transaction                              |
| `pending`, or `claimed` with an expired lease | claim                                           | `claimed`                                                                             | before the deadline; execution still current; due                                                                               |
| `pending`, `claimed`                          | claim or release, execution replaced            | `stale` (`stale_execution`)                                                           | session, job, run or artifact version moved on; session archived or exhausted; repository renamed or its installation suspended |
| `pending`, `claimed`                          | claim, past `deadline_at`                       | `stale` (`publication_deadline_exceeded`); job failed                                 | default deadline 30 minutes                                                                                                     |
| `claimed`                                     | release after a remote failure                  | `pending` with backoff                                                                | claim matches                                                                                                                   |
| `claimed`                                     | `adopt_session_checkpoint_publication`          | `adopted`; run and job complete, artifact and checkpoint inserted, session head moved | claim and lease valid; retained ref verified at the exact commit                                                                |

**Invariants**

1. The intent (commits, artifact text, expected version, deadline) never changes. (prepare compares; guard trigger)
2. One publication per run and one artifact per publication. (primary key, unique `artifact_id`)
3. Artifact, checkpoint, head, run and job completion commit together. (RPC transaction)
4. The agent is not run again to recover a publication before the deadline. (stall detector skips jobs with a live publication; code only)

**Retry, race and double-submit behaviour**: prepare is idempotent for an identical intent. Adoption with the claim that already adopted returns true. An expired claim holder is refused by the claim assertion before the push and again in adoption. A lost adoption response is settled by reading `status`. Pushing the retained ref is idempotent because the ref names the run and commit.

### Retained checkpoint cleanup

**State lives in** `public.session_checkpoint_cleanup`: `status`, `claim_id`, `lease_expires_at`, `next_attempt_at`, `cleanup_attempt_count`, `remote_absent_at`.
**Owners**: cleanup RPCs called by `drainCheckpointCleanup` (`checkpoint-cleanup.ts`; Node reconciliation, Cloudflare maintenance).
**States**: `pending`; `claimed`; `deleted` (terminal); `blocked`.

| From                                             | Event / function             | To                                                                                                                     | Guard                                                                                                             |
| ------------------------------------------------ | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| none                                             | claim                        | row inserted `pending`, then `claimed` or `blocked` in the same transaction; an unfinished publication becomes `stale` | publication not adopted; deadline at least 7 days old                                                             |
| `pending`, `blocked` when due, expired `claimed` | claim                        | `claimed`                                                                                                              | no live lease or execution; commit unreferenced                                                                   |
| `claimed`                                        | finish                       | `deleted`                                                                                                              | remote ref observed absent                                                                                        |
| `claimed`                                        | failure                      | `pending` with backoff                                                                                                 | claim matches                                                                                                     |
| `claimed`                                        | ref points at another commit | `blocked` for a day                                                                                                    | claim matches                                                                                                     |
| `pending`, `blocked`, expired `claimed`          | claim, not permitted         | `blocked` for an hour                                                                                                  | `live_publication_lease`, `live_execution`, `repository_unavailable`, `repository_identity_unknown`, `referenced` |

**Invariants**: 1. a retained ref in use is never retired, and a retired ref is never selected as an input (advisory lock on repository and commit, checked by cleanup and by lineage inserts); 2. claim and lease are both set or both null (CHECK).
**Retry, race and double-submit behaviour**: deletion carries the expected commit, so a moved ref is never deleted; a repeated deletion observes absence and settles.

### Canonical PR synchronization

**State lives in** `session_pr_sync`: `status`, `target_generation`, `current_epoch_id`, `next_attempt_at`, `last_error_code`.
**Owners**: trigger on `session_git_heads` (enqueue); `claim_session_pr_sync`, `finish_session_pr_sync[_with_merge]`, `fail_session_pr_sync` (`canonical-pr-publisher.ts`); `begin/finish_session_pr_observation[_with_merge]` (webhook, merge drain); `authorize_session_pr_successor` (`POST /api/sessions/[sessionId]/pull-request`).
**States**: `not_needed`; `pending`; `synced`; `error` (retried); `conflict` (stopped until the head moves or the PR is observed again); `successor_required` (current PR closed or merged).

| From                 | Event / function                                      | To                                                                                | Guard                                                                                          |
| -------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| none, any            | session head moved                                    | `pending` or `not_needed`; `target_generation + 1`                                |                                                                                                |
| any                  | session head moved, current epoch closed or merged    | `successor_required`                                                              |                                                                                                |
| `pending`, `error`   | claim                                                 | unchanged; operation `claimed`                                                    | due; continuity release enabled and session enrolled; workspace not being deleted              |
| `pending`, `error`   | claim, no code to publish                             | `not_needed`                                                                      | no epoch                                                                                       |
| `pending`, `error`   | claim, repository archived, renamed or disconnected   | `error` (`repository_unavailable`)                                                |                                                                                                |
| `pending`, `error`   | claim, open legacy PR                                 | `error` (`legacy_pr_cutover_required`)                                            |                                                                                                |
| `pending`, `error`   | finish, PR open                                       | `synced`, or `pending` when a newer generation exists                             | claim, observation token, exact head and fence                                                 |
| any                  | finish or observation, PR closed or merged            | `successor_required`                                                              | the epoch is current; an event of a predecessor epoch settles only that epoch's own operations |
| `pending`, `error`   | finish, PR head is not the desired commit             | `conflict` (`pr_head_mismatch`); the pending review opens                         | claim, observation token                                                                       |
| `pending`, `error`   | fail                                                  | `error` with backoff min(5·2^n, 300) s; `conflict` for a ref or identity conflict | claim matches                                                                                  |
| any                  | `begin_session_pr_observation` (webhook, merge drain) | `pending`; `successor_required` when the epoch is closed or merged                | the epoch is current                                                                           |
| `pending`            | observation finishes, PR open                         | `pending` (`pr_observation_changed`), claimed again                               | the epoch is current                                                                           |
| `successor_required` | `authorize_session_pr_successor`                      | `pending` on a new epoch                                                          | active human member; expected epoch is current and closed or merged                            |

**Invariants**

1. `target_generation` increases by one with every head move. (code only: the head trigger is its only writer)
2. `synced` means that the current epoch's PR head is the desired checkpoint. (finish)
3. The target is the session's current head and the epoch belongs to the session. (trigger `guard_session_pr_protocol`)
4. A closed or merged PR is never replaced without a recorded human request. (RPC, `internal.session_pr_successor_requests`)

**Retry, race and double-submit behaviour**: a successor request is keyed by workspace, actor and request UUID: a replay returns the same epoch, other content fails with 23505. A second authorization for the same expected epoch returns nothing (409). Pausing continuity stops new claims; held operations finish.

### Canonical PR epoch

**State lives in** `session_pr_epochs`: `pr_state`, `pr_number`, `create_attempted`, `observation_id`, `pr_updated_at`, `acknowledged_*_sha`.
**States**: _uncreated_ (`pr_state` null); _armed_ (uncreated, `create_attempted`); _numbered_ (`pr_number` recorded, state not yet); `open`; `closed`; `merged`. Independently, _observed_ while `observation_id` is set.

| From             | Event / function                                   | To                         | Guard                                                                                                                                                                                                                                                                                            |
| ---------------- | -------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| none             | first claim, or successor request                  | uncreated                  |                                                                                                                                                                                                                                                                                                  |
| uncreated        | `arm_session_pr_creation`                          | armed                      | operation claim; not armed before                                                                                                                                                                                                                                                                |
| armed            | `fail_session_pr_sync` with `pr_creation_rejected` | uncreated                  | GitHub definitively rejected the request, or the publisher did not send it: the arm call failed on an epoch it read as not armed, the claim check after the arm failed, or the drain was aborted first. The claim that armed it is enough, even without its lease or while publication is paused |
| uncreated, armed | `begin_session_pr_sync_observation`                | numbered                   | operation claim; number and URL are pinned                                                                                                                                                                                                                                                       |
| numbered, `open` | finish (sync or observation)                       | `open`, `closed`, `merged` | token matches; `pr_updated_at` not older                                                                                                                                                                                                                                                         |
| `closed`         | finish                                             | `merged`                   | same                                                                                                                                                                                                                                                                                             |

**Invariants**

1. Repository, branch, number and URL never change once set. (trigger)
2. `merged` is final and `closed` never becomes `open`. (trigger and RPC)
3. At most one creation request is sent while its outcome is unknown. (`create_attempted` CAS)
4. One epoch per session number and per branch. (unique indexes)
5. Only the newest observation is recorded. (token replaced on each begin)
6. A closed or merged epoch settles its active merge requests. (trigger)

**Retry, race and double-submit behaviour**: a reader reserves the token, reads GitHub, then finishes; a finish with a replaced token returns false. A lost creation response is resolved by listing PRs of every state for the branch. The publisher renders the PR body before it arms. After the arm it only checks its claim again, and a failed check gives the arm back. Releasing the arm may take up to 5 seconds after an abort. A process that dies between the arm and the request leaves the epoch armed without a PR, which the next claims report as `pr_creation_uncertain`.

### Canonical PR operation

**State lives in** `session_pr_operations`: `status`, `claim_id`, `lease_expires_at`, `attempt_count`, `next_attempt_at`, `receipt_*`.
**States**: `pending`; `claimed` (two-minute lease); `succeeded`, `terminal` (PR closed or merged), `conflict` (all final).

| From                               | Event / function             | To                             | Guard                                      |
| ---------------------------------- | ---------------------------- | ------------------------------ | ------------------------------------------ |
| none, `pending`, expired `claimed` | claim                        | `claimed`, `attempt_count + 1` | no other unresolved operation on the epoch |
| `claimed`                          | finish                       | `succeeded` or `terminal`      | claim, lease, token, exact refs            |
| `claimed`                          | fail                         | `pending` or `conflict`        | claim, lease                               |
| `pending`, `claimed`               | PR observed closed or merged | `terminal`                     |                                            |

**Invariants**: 1. one unresolved operation per epoch (partial unique index); 2. desired refs and receipts are immutable (trigger); 3. claim and lease are both set or both null (CHECK); 4. branch and fence are pushed together with a lease on their previous commits, so an external push is a conflict, not an overwrite (Git atomic push).
**Retry, race and double-submit behaviour**: a repeated finish with the same receipt returns true. Fence commit contents are fixed at insert, so a retried push produces the same commits and is recognized as already applied.

### Pending review gate

**State lives in** `session_pr_sync.pending_review_artifact_id`, `.pending_review_run_id`, `.pending_review_since`; `sessions.phase_status`.
**States**: _none_; _pending_ (session stays `in_progress` with a published artifact).

| From    | Event / function                                                                                                                                  | To                                                       | Guard                                                              |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------ |
| none    | session head moved with code to publish                                                                                                           | pending                                                  | session `in_progress` on that artifact; epoch not closed or merged |
| pending | sync finished, or terminal sync failure (`conflict`, `pr_creation_uncertain`, `repository_unavailable`, `legacy_pr_cutover_required`, 5 attempts) | none; session `awaiting_review`, or a review hold starts | operation is of the current generation                             |
| pending | PR observed closed or merged                                                                                                                      | none; session `awaiting_review`                          | the PR belongs to the session's current epoch                      |
| pending | `release_expired_pending_pr_reviews`                                                                                                              | none; session `awaiting_review`                          | 5 minutes without an open hold, or continuity paused               |
| pending | cancel, archive, new job attempt                                                                                                                  | none                                                     |                                                                    |

**Invariants**: 1. the three columns are all null or all set (CHECK); 2. promotion needs the session `in_progress`, unarchived and on the gated artifact, otherwise only the gate is cleared (RPC); 3. promotion, `review_ready` message and gate removal commit together (RPC).
**Retry, race and double-submit behaviour**: a second promotion finds no gate and does nothing; the message key contains the artifact ID.

### Review-ready hold

**State lives in** `session_pr_sync.review_hold_*`; `public.session_review_hold_releases` (immutable audit of member releases; only deleting the member clears `member_id`); `public.pipeline_review_ready_settings`.
**Owners**: `internal.hold_session_pending_review`, `settle_session_review_hold`, `release_session_review_hold` (`POST /api/sessions/[sessionId]/review-hold`), `release_expired_pending_pr_reviews`, `start_session_review_repair`, trigger `track_session_review_hold`; `review-ready.ts`.
**States**: _none_; _held_ (`started_at` set, `released_at` null); _released_ with outcome `review_ready`, `not_waiting`, `timed_out`, `fail_open`, `canceled`, `repair_started`, `repair_skipped` or `released_by_member`.

| From           | Event / function                           | To                                                                 | Guard                                                                 |
| -------------- | ------------------------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| none, released | review would open                          | held, `deadline_at` = now + configured seconds                     | sync `synced`; PR open; setting on; code delivery; continuity enabled |
| held           | same artifact synchronized again           | held, original deadline                                            |                                                                       |
| held           | `settle_session_review_hold`               | released (`review_ready`, `not_waiting`) or held with new blockers | latest GitHub observation of the current head and epoch               |
| held           | deadline passed                            | released (`timed_out`)                                             |                                                                       |
| held           | setting turned off or continuity paused    | released (`fail_open`)                                             | sweep                                                                 |
| held           | `release_session_review_hold`              | released (`released_by_member`)                                    | a reviewer of the stage; displayed artifact                           |
| held           | `start_session_review_repair`              | released (`repair_started`), job queued                            | see Automatic review repair                                           |
| held           | repair refused                             | released (`repair_skipped`)                                        |                                                                       |
| held           | gate cleared or replaced by another writer | released (`fail_open`, `canceled`)                                 | trigger                                                               |

**Invariants**: 1. the hold columns form a valid shape (CHECK); 2. a held row has a pending gate for the same artifact (trigger); 3. a hold never outlives its deadline by more than one sweep (code only).
**Retry, race and double-submit behaviour**: settle returns `stale` for an outdated observation and `not_held` after another writer released the hold. A repeated member release returns the recorded release, unique on session, artifact and hold start; the page shows 409 as "no longer waiting". A PR re-synchronization that keeps failing for 5 minutes opens the review with the hold recorded as `fail_open`.

### Merge on approval

**State lives in** `session_pr_merge_requests`: `status`, `claim_token`, `lease_expires_at`, `attempt_count`, `next_attempt_at`, `deadline_at`, `settled_at`.
**Owners**: `internal.enqueue_session_pr_merge_request` (final approval), `claim_session_pr_merge_requests`, `begin_session_pr_merge`, `finish_session_pr_merge` (`pr-merge.ts`), triggers `session_pr_epochs_settle_pr_merge_requests` and `sessions_supersede_pr_merge_requests`.
**States**: `pending`; `claimed` (three-minute lease); `blocked` (retried); `merged`, `failed`, `superseded` (settled).

| From                                                          | Event / function                                    | To                                                                                                                 | Guard                                                                                                        |
| ------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| none                                                          | final approval                                      | `pending`; an older active request becomes `superseded` (`approval_replaced`)                                      | setting on; code delivery; no Linear landing stage; PR open                                                  |
| `pending`, `blocked`, expired `claimed`                       | claim                                               | `claimed`, `attempt_count + 1`                                                                                     | due; session `approved`; head, epoch and PR unchanged                                                        |
| same                                                          | claim                                               | `superseded`                                                                                                       | `session_reopened`, `head_changed`, `pr_closed`, `pr_epoch_changed`                                          |
| same                                                          | claim                                               | `merged`                                                                                                           | epoch already `merged`                                                                                       |
| same                                                          | claim                                               | `blocked` (`pr_sync_pending`)                                                                                      | PR not yet at the reviewed head; `failed` with that code past the deadline                                   |
| same                                                          | claim, past the deadline after at least one attempt | `failed`: `merge_outcome_unknown` for an expired lease, otherwise the last error code or `merge_deadline_exceeded` |                                                                                                              |
| same                                                          | claim, repository disconnected                      | `failed` (`github_repository_unavailable`)                                                                         |                                                                                                              |
| `claimed`                                                     | finish                                              | `merged`, `blocked`, `failed`, `superseded`; `retry` → `pending`                                                   | token; `blocked` and `retry` become `failed` at the deadline                                                 |
| `claimed`                                                     | finish `released`                                   | `pending` or `blocked`, attempt refunded                                                                           | token                                                                                                        |
| `pending`, `claimed`, `blocked`                               | epoch closed or merged                              | `superseded` or `merged`                                                                                           | trigger                                                                                                      |
| `failed` with `merge_outcome_unknown` or `github_unavailable` | epoch merged                                        | `merged`, error cleared                                                                                            | trigger; the epoch's newest request; merged head equal to the reviewed head; an unknown head settles nothing |
| `pending`, `claimed`, `blocked`                               | session leaves `approved`                           | `superseded` (`session_reopened`), token kept                                                                      | trigger                                                                                                      |
| `superseded`, `merged`                                        | late finish `merged`                                | `merged` with the commit                                                                                           | token                                                                                                        |

**Invariants**

1. One active request per session and one request per approval receipt. (unique indexes)
2. `settled_at` is set exactly in settled states; `claimed` has a token; token and lease go together. (CHECK)
3. Only the reviewed commit can be merged. (`sha` in the GitHub request; `begin_session_pr_merge` rechecks under the session lock)
4. The deadline is 24 hours after approval; a request that never ran gets one attempt after it. (claim)

**Retry, race and double-submit behaviour**: approval, rejection and Rework all lock the session first, so a request created by an approval is superseded by a later reopening. An expired holder's token no longer matches. A drain starts a merge only when it can finish inside the lease and otherwise hands the claim back. A retry reads the PR before it sends a merge, and a refused or unanswered merge is followed by another read.
The client (`use-session-pr-merge.ts`) numbers its status reads and drops a response that a newer read overtook.

### PR verification refresh

**State lives in** `public.session_pr_refresh_queue`: `status`, `requested_generation`, `claim_generation`, `claim_token`, `lease_expires_at`, `next_attempt_at`, `last_observation_id`; `public.github_pr_refresh_watermarks.revision`.
**Owners**: webhooks (`handleGitHubVerificationEvent`), `POST /api/sessions/[sessionId]/pr-verification/refresh`, `enqueue_due_github_pr_refreshes`, `reconcileGitHubPrVerification` (worker and `runMaintenanceTick`).
**States**: `pending`; `claimed` (two-minute lease); `current` (requested again when due or when its context changed); `error` (retried).

| From                                               | Event / function                                | To                                                          | Guard                                                   |
| -------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------- |
| none, `current` when due or with a changed context | `enqueue_due_github_pr_refreshes`               | `pending`, `requested_generation + 1`                       | unarchived session with a numbered PR and a code policy |
| none, any                                          | refresh requested                               | `pending`, `requested_generation + 1`; a live claim is kept | delivery ID not seen in the last 7 days (webhooks)      |
| due `pending` or `error`, expired `claimed`        | claim                                           | `claimed`                                                   | production session with a code policy or an active hold |
| `claimed`                                          | finish                                          | `current` with the new observation                          | token; same generation, policy, epoch and head          |
| `claimed`                                          | finish after a newer request or changed context | `pending`                                                   | token                                                   |
| `claimed`                                          | failure                                         | `error`, backoff min(30·2^(n-1), 900) s                     | token                                                   |
| `pending`, `error`                                 | claim without a usable GitHub identity          | `error` (`github_identity_unavailable`), 5 minutes          |                                                         |

**Invariants**: 1. token, lease and claim generation go together (CHECK); 2. an observation is accepted only for the generation and context it was read for (RPC); 3. a webhook with more than 100 targets bumps the repository watermark instead of rows, and claims compare against it (RPC).
**Retry, race and double-submit behaviour**: requests coalesce into one generation. `internal.github_pr_refresh_deliveries` drops redelivered webhooks.

### PR readiness decision

**State lives in** `public.session_pr_verification_observations`, `public.session_pr_verification_results.state` (`checking`, `blocked`, `ready`, `unknown`, `merged`, `closed`, `not_applicable`), view `public.session_pr_verification_currentness`.
**Owners**: `record_pr_verification_observation`, `record_pr_verification_result` (`pr-readiness.ts`, `pr-verification-service.ts`).
**States**: each result is immutable; the view makes it _current_ or _stale_. A result is stale once the policy revision, epoch, PR number, head, base, checkpoint, review revision or freshness window no longer matches.
**Transitions**: only insertion. A newer observation replaces the older one as the latest.
**Invariants**: 1. history is immutable (trigger); 2. `ready` needs every dimension attested and no blockers (trigger); 3. approval with a delivery gate uses the newest current decision and requires that it consumed the queue's last observation (`internal.assert_delivery_readiness_gate`, PT428).
**Retry, race and double-submit behaviour**: an observation without its result has no effect on approval. An evaluation overtaken by a refresh fails the consumed-observation check.

### Session pull request link and GitHub events

**State lives in** `public.session_pull_requests`: `pull_request_state`, `github_updated_at`, `github_observation_token`.
**Owners**: `apply_github_pull_request_event`, `begin/finish_github_pull_request_observation` (`webhooks.ts`, legacy branches); canonical branches are written only through their epoch.
**States**: null or `open`; `closed`; `merged`.

| From             | Event / function                                                 | To                                        | Guard                                    |
| ---------------- | ---------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------- |
| any              | event with a newer `updated_at`                                  | event's state                             | `merged` is kept                         |
| `open`, `closed` | event with an equal `updated_at` and state `merged`              | `merged`                                  | none                                     |
| `open`, `closed` | event with an equal `updated_at` and another state or draft flag | reserved, then the state read from GitHub | observation token; the read is not older |
| any              | older event                                                      | unchanged                                 |                                          |

**Invariants**: 1. one link per session and branch, and per workspace and branch (unique); 2. any change of the row clears its observation token (trigger); 3. for canonical PRs the link mirrors the epoch (same transaction).
**Retry, race and double-submit behaviour**: redelivered and reordered events are absorbed by the timestamp comparison; only equal timestamps need a read.

### Repository setup

**State lives in** `public.repository_onboarding_status`: `status`, `setup_pr_number`, `setup_pr_state`, `setup_pr_updated_at`, `setup_pr_observation_token`.
**Owners**: `startRepositoryOnboarding`, `markRepositoryOnboardingReady` (`src/lib/repo-onboarding/server.ts`; `POST` and `PATCH /api/workspaces/[workspaceId]/repositories/[repositoryId]/onboarding`); GitHub event RPCs above.
**States**: `not_set_up` (or no row); _reserved_ (`setup_branch_name` set, `setup_pr_number` null; `status` unchanged); `pr_open`; `ready`; `conflict` (a customized file is left for the owner; a setup PR may also be open); `error` (setup PR closed unmerged).

| From                         | Event / function         | To                                                                                   | Guard                                                              |
| ---------------------------- | ------------------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| any                          | start, nothing to change | `ready`, or `conflict`                                                               | manager                                                            |
| any without an open setup PR | start, files to change   | reserved                                                                             | manager; workspace not being deleted; branch and PR number as read |
| reserved                     | setup PR opened or found | `pr_open`, or `conflict` with a PR                                                   | same branch, no PR number yet                                      |
| open setup PR                | start, files to change   | PR re-read from GitHub: unchanged while open, otherwise as the merged or closed rows | manager                                                            |
| `pr_open`                    | setup PR merged          | `ready`                                                                              | fresher event                                                      |
| `pr_open`, `conflict`        | setup PR closed          | `error`                                                                              | fresher event                                                      |
| `error`                      | setup PR reopened        | `pr_open`, or `conflict` when conflicts were reported                                | fresher event                                                      |
| `conflict`                   | setup PR merged          | `conflict`; the PR is no longer open, so the next start may reserve again            | fresher event                                                      |
| any                          | mark ready               | `ready`                                                                              | manager                                                            |

**Invariants**: 1. one row per workspace and repository (unique); 2. a changed setup PR identity resets the observed PR state (trigger); 3. one open setup PR (the branch is reserved by compare-and-set before it is created, and GitHub allows one open PR per branch); 4. a tracked PR belongs to the reserved branch (compare-and-set).
**Retry, race and double-submit behaviour**: after creating a PR the server saves it and re-reads GitHub, which covers a webhook that arrived first. Of two concurrent starts only one reserves a branch; the other creates nothing and returns the saved state, reported as `existing` when that state has an open setup PR. A start that finds a reserved branch, after a crash or a lost response, continues on it: it tracks the branch's PR if there is one, and otherwise reuses the branch and opens the PR. If the reservation is gone when the PR is saved, for example because a member marked the repository ready, the PR is closed and its branch deleted. The same cleanup runs when workspace deletion interrupts setup. Cleanup touches only a ref and PR that still match, and a failed cleanup is logged for manual removal. If GitHub does not answer a file read (anything but 404), the start fails and the saved state is kept. The setup buttons are disabled while a request is pending.

### GitHub connection

**State lives in** `public.github_installations` (one row per workspace, `suspended`), `public.github_repositories` (`is_archived`).
**Owners**: `upsertGitHubInstallationForWorkspace`, `syncGitHubRepositoriesForWorkspace`, `disconnectGitHubInstallationForWorkspace` (`src/features/github/service.ts`); installation webhooks.
**States**: _disconnected_ (no row); _connected_; _suspended_. A repository is _listed_, _archived_ or absent.

| From                      | Event / function                 | To                                                                                               | Guard                                                                                                                                                                                |
| ------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| disconnected              | OAuth callback                   | connected, repositories synced                                                                   | ownership proved through OAuth                                                                                                                                                       |
| connected, suspended      | `suspend` or `unsuspend` webhook | suspended or connected, as read from GitHub                                                      | GitHub is read again after each write, so overlapping deliveries end on its current state; a 404 changes nothing; when the first read fails, the event's action is stored and logged |
| connected, suspended      | refresh repositories, callback   | connected or suspended, from GitHub                                                              | manager                                                                                                                                                                              |
| any                       | disconnect; `deleted` webhook    | disconnected, repositories deleted                                                               | manager; none                                                                                                                                                                        |
| repository absent, listed | sync                             | listed or archived; repositories stored before the listing began and missing from it are deleted |                                                                                                                                                                                      |

**Invariants**: 1. one installation per workspace (unique); 2. a repository is listed once per installation (unique); 3. the list equals GitHub's list after a sync (code only).
**Retry, race and double-submit behaviour**: webhook handlers reach every workspace linked to the installation. Late or reordered suspension events store GitHub's present state, unless GitHub cannot be read. Syncs are not serialized with each other; each reads the stored rows before it lists GitHub, so it never deletes a repository that another sync added during its listing. A second callback for the same installation updates the row that won the insert; another installation is refused.

### GitHub install and link flow

**State lives in** `public.github_install_flows`: `kind`, `phase`, `state_hash`, `expires_at`; an HttpOnly state cookie.
**Owners**: `src/features/github/state.ts`; the install, link, setup and callback routes.
**States**: install: `install` → `authorize` → _consumed_ (row deleted). Link by installation ID: `authorize` → _consumed_. Link by search: `pick` → _consumed_, which creates a `choose` row; `choose` → `authorize` → _consumed_. _Expired_ after 10 minutes.

| From                | Event / function                           | To                                                       | Guard                                                |
| ------------------- | ------------------------------------------ | -------------------------------------------------------- | ---------------------------------------------------- |
| none                | start install or link                      | `install`, `pick`, or `authorize`                        | manager                                              |
| `install`, `choose` | return from GitHub, or installation chosen | `authorize`                                              | same user and workspace; cookie; unexpired           |
| `authorize`         | OAuth callback                             | consumed                                                 | same; GitHub account can administer the installation |
| `pick`              | OAuth callback                             | consumed; new `choose` row with the user's installations | same                                                 |

**Invariants**: 1. phase matches kind (CHECK); 2. each phase is used once (guarded update or delete, zero rows means refused); 3. only the state's hash is stored.
**Retry, race and double-submit behaviour**: of two callbacks with one state, one consumes the row and the other gets an expired-state error. A repeated connection upserts the workspace's single row.

### Delivery policy and pipeline delivery settings

**State lives in** `public.delivery_policies.revision` with `public.delivery_policy_revisions`; `public.pipeline_merge_on_approval_settings.revision`; `pipeline_review_ready_settings.revision`.
Each save locks the pipeline row, compares the expected revision (0 for a missing row) and increments it; a mismatch fails with PT409 and the form asks for a reload. Policy revisions are immutable (trigger), and the current pointer must name a matching, higher revision (trigger). A missing merge setting means on; a missing review-ready setting means off. Merge eligibility is decided at approval and is not re-evaluated for a queued merge; the review-ready setting is read again on each sweep.

### Git continuity release

**State lives in** `internal.git_continuity_release_control.enabled`, `.revision`; `public.session_git_continuity_enrollments`.
_Enabled_ ⇄ _paused_ through `set_git_continuity_release` with an expected revision; a stale revision returns no row and an unchanged value does not add a revision. Every change is audited in `internal.git_continuity_release_audit`. Claims read the control row under a share lock and stamp its revision on jobs and PR operations. Pausing stops PR claims and releases pending review gates through the sweep. Enrollment is insert-only.

### Retry checkpoint

**State lives in** `public.session_retry_checkpoints` (`handoff_snapshot`), `public.session_retry_checkpoint_jobs`.
_None_ → _saved_ (`save_session_retry_checkpoint` by the running attempt, before its deadline, with the uploaded object present) → _handoff_ (replaced once by a final snapshot) → _bound_ to one manual-retry job. A bound checkpoint cannot be replaced, and it is offered only while `sessions.rejection_count` is unchanged. A replay with the same content returns true; other content returns false.

### Tables and symbols without a state machine

- `public.session_source_deliveries`: immutable source record, one per run.
- `session_git_checkpoints`, `session_git_roots`, `delivery_policy_revisions`, `session_pr_verification_observations`, `session_pr_verification_results`, `session_review_hold_releases`, `session_retry_checkpoint_jobs`, `internal.session_pr_successor_requests`, `internal.git_continuity_release_audit`: immutable records or receipts.
- `internal.github_pr_refresh_deliveries`: webhook receipts, pruned after 7 days.
- `github_pr_refresh_watermarks`: monotonic counter per repository.
- `session_pr_verification_currentness`: view.
- `internal.factory_canonical_pull_request_merge_observations`, `internal.factory_canonical_pull_request_merge_receipts`, `internal.factory_canonical_pull_request_merge_runs`, `internal.factory_canonical_pull_request_merges`, `internal.current_factory_canonical_pull_request_merges`: append-only merge attribution and its projection.
- `src/lib/maintenance`: stateless; one tick runs the stall sweep, then Linear reconciliation and PR verification.
- Automatic review repair, thread write-back and repair settlement are described with artifact review; GitHub connector comments, work intake and automation deliveries with connectors.

## Artifact review, repairs, evidence, attachments and retention

Lock order used throughout: `public.sessions` (`for no key update`) → `public.agent_jobs` → `public.agent_runs` → `public.session_pr_sync`. Error codes `PT4xx` map to the HTTP status of the same number.

### Inline review thread

**State lives in** `public.artifact_review_threads.status`, `.revision`, `.kind`; every write also bumps `sessions.artifact_review_revision`.
**Owners**: `create_artifact_review_thread_once`, `transition_artifact_review_thread_once`, `write_artifact_review_comment_once` (called from `src/features/sessions/review/repository.ts` by `/api/sessions/[sessionId]/reviews/**`).
**States**: `open`; `resolved`; `superseded`. `kind` (`discussion` | `blocking`) is fixed at creation.

| From                     | Event / function                                   | To                        | Guard                                                                                                                                                                                                 |
| ------------------------ | -------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none                     | `create_artifact_review_thread_once`               | `open`                    | active human member with factory access; session unarchived and not `approved`; a `blocking` thread needs phase `in_progress`/`awaiting_review` and the current stage (`guard_open_artifact_blocker`) |
| `open`                   | `transition_artifact_review_thread_once`           | `resolved`, `superseded`  | `expected_revision` CAS (`PT412`); reason 1..10000 characters; blocking: a stage reviewer; discussion: its author or a reviewer (42501)                                                               |
| `resolved`, `superseded` | `transition_artifact_review_thread_once`           | `open`                    | same, plus the blocking guard above; a closed thread cannot move to the other closed state (23514)                                                                                                    |
| any                      | `write_artifact_review_comment_once` (add or edit) | unchanged, `revision + 1` | an edit needs the comment's author and its `expected_revision`                                                                                                                                        |

**Invariants**

1. Thread, comment, event and session review revision change in one transaction under the session row lock (`for no key update`). (lock in RPC)
2. `sessions.artifact_review_revision` increases with every review write, so an approval or feedback submission made against an older view is refused. (RPC, compared in `approve_session_stage` and `submit_artifact_feedback_batch`)
3. A closed session (archived or `approved`) accepts no review write. (`internal.artifact_review_actor`)
4. A reviewed artifact's identity and content cannot change. (trigger `guard_reviewed_artifact_identity`)
5. `public.artifact_review_events` is append-only. (trigger and grants)
6. An open blocking thread anywhere in the session prevents approval. (`internal.approve_session_stage_before_execution_budget`, PT409)

**Retry, race and double-submit behaviour**: each write carries a request UUID stored in `internal.artifact_review_requests`. A replay with the same payload returns the original response after rechecking access; a different payload fails with 23505. Of two concurrent transitions the second sees `PT412`. The panel (`review-panel.tsx`) keeps the UUID while a result is unconfirmed and drops it after a definite 4xx. A transition's UUID is tied to the thread, the decision and `expectedRevision`: a retry at the same revision reuses it, and the same decision at a later revision gets a new one.

### Review comment

**State lives in** `public.artifact_review_comments.revision`. Append, then author-only edits by revision CAS. Comments can be added to closed threads. There is no delete state. Same receipts and locks as the thread.

### Review panel draft (client)

**State lives in** `review-panel.tsx`: `selectedId`, `threadDrafts`, `editingTarget`, `requestMemory`, `inFlight`, `threadLoadSequence`, `commentLoadSequence`.
`inFlight` admits one write at a time and blocks thread changes until it settles. Each load takes the next sequence number and a response with an older number is dropped. Drafts are kept per thread, and a rejected edit reloads the comment to rebase `expectedRevision` without losing the text.

### Whole-stage feedback submission

**State lives in** `public.artifact_feedback_batches` (one immutable row per submission), `public.artifact_feedback_batch_threads` (thread snapshots), `public.artifact_feedback_batch_jobs` (which job consumed which batch), `public.session_artifact_feedback` (latest text per session, stage and target version), `sessions.phase_status`, `sessions.rejection_count`.
**Owners**: `followUpSessionCommand()` → `submit_session_follow_up_once` → `submit_artifact_feedback_batch` → `reject_session_stage`; `internal.bind_manual_retry_feedback` (from `start_session_job_attempt`).
**States**: none; _submitted_ (batch row, original job linked); _consumed again_ (one further job link per manual retry).

| From      | Event / function                                          | To                                                                                            | Guard                                                                                                                                                                                                                                          |
| --------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none      | `submit_artifact_feedback_batch`                          | submitted; session `awaiting_review` → `rejected`, `rejection_count + 1`, `comment_retry` job | exact stage, artifact, version and review revision (`PT412`); unarchived; at most 20 open threads, 100 comments, 4,000/40,000 characters                                                                                                       |
| none      | `submit_artifact_feedback_batch`, repair budget exhausted | submitted without a job; session → `rejected`                                                 | `public.reject_session_stage` records the exhaustion                                                                                                                                                                                           |
| submitted | `start_session_job_attempt` of a `manual_retry` job       | consumed again                                                                                | batch of the same session, stage and `rejection_count`, artifact version not above the current one, a `session_artifact_feedback` row for that version (the current review cycle), and not overtaken by an automatic repair of a later version |
| none      | `reject_session_stage` without a request id               | `session_artifact_feedback` only, no batch                                                    | refused for a specification stage (22023)                                                                                                                                                                                                      |

**Invariants**

1. Batches and thread snapshots never change. (trigger)
2. One batch per original job, one batch per consuming job. (unique `job_id`; primary key on `artifact_feedback_batch_jobs`)
3. A queued job is adopted by the newer submission; a stale active job is closed and replaced, so at most one job is active. (RPC under the session lock; one-active-job unique index)
4. A manual retry binds to at most one batch of the current review cycle and refuses to choose between several (23514); without a match it runs unlinked. (`internal.bind_manual_retry_feedback`)
5. `rejection_count` returns to 0 when a stage is approved and when a Linear status re-routes the session. Batches are kept, while a reroute deletes the `session_artifact_feedback` rows of the target stage and later ones, which ends the review cycle. (`internal.approve_session_stage_before_execution_budget`, `apply_linear_session_transition`)

**Retry, race and double-submit behaviour**: the request UUID is unique per workspace and submitter, and a replay returns the original batch, job and run even after the session has moved on or been archived. Approve and reject serialize on the session lock; the loser sees `PT412` or an empty result, both shown as a stale review. When the execution budget is exhausted the route answers with `feedbackBatchId` and `executionExhausted: true`, and the page reports saved feedback without a rerun.

The worker reads feedback with `loadJobFeedback()` (`src/lib/pipeline/job-feedback.ts`): batch linked to the job, else automatic repair linked to the job, else the latest `session_artifact_feedback`, unless a newer automatic repair supersedes it. `public.artifact_feedback_outputs` is a view of the artifacts produced by jobs that consumed a batch.

### Stage approval

**State lives in** `public.session_stage_approval_receipts` (immutable, `approval_number` unique per session) and `public.session_phase_completions` (inserted once per stage, deleted by a Linear re-route).
**Owners**: `public.approve_session_stage` → `internal.approve_session_stage`.
**States**: _not approved_ → _approved_ (one receipt per accepted artifact).

| From              | Event / function                               | To                                                          | Guard                                                                                                                                                                            |
| ----------------- | ---------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `awaiting_review` | `approve_session_stage`, stage has a successor | next stage `in_progress`, `rejection_count = 0`, job queued | exact stage, artifact, version; review revision (PT412); no pending clarification (PT423); no open blocking thread (PT409); no active or unpublished work (55000); approver rule |
| `awaiting_review` | `approve_session_stage`, last stage            | `approved`, merge request queued when eligible              | same, plus the delivery readiness gate (PT428)                                                                                                                                   |

**Invariants**: 1. receipt, completion, phase change and next job commit together (single transaction); 2. receipts never change (trigger).
**Retry, race and double-submit behaviour**: a second approval finds another stage, artifact or phase and returns no row, which the route reports as `stale_version`.

### Automatic review repair

**State lives in** `public.session_review_repairs.outcome`, `.finished_at`, `.job_id`.
**Owners**: `start_session_review_repair` (`src/lib/pipeline/review-repair.ts`), `settle_session_review_repairs` (worker and Cloudflare maintenance).
**States**: `started`; `skipped` (terminal at insert, with `skip_reason`); `completed`; `run_failed`; `run_canceled`; `superseded`.

| From      | Event / function                                                | To                                                                                   | Guard                                                                                                                                                                                                                             |
| --------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none      | `start_session_review_repair`                                   | `started`; hold closed as `repair_started`; job queued; session stays `in_progress`  | unexpired, unreleased review-ready hold; the setting for the failing evidence kind enabled; continuity enabled; checks finished; no active job; observation still latest; no row for this head; repair limit and execution budget |
| any       | `start_session_review_repair` for a head that already has a row | no new row; hold closed as `repair_skipped` (`automatic_repair_already_attempted`)   | same                                                                                                                                                                                                                              |
| none      | `start_session_review_repair`, not permitted                    | `skipped`                                                                            | `execution_budget_exhausted`, `repair_limit_reached`, `execution_unavailable`, `repair_unsupported`                                                                                                                               |
| `started` | `settle_session_review_repairs`                                 | `completed`                                                                          | no active job; the current artifact was published by the repair job                                                                                                                                                               |
| `started` | `settle_session_review_repairs`                                 | `superseded`                                                                         | no active job; another artifact is current, or the session is archived, `approved` or already in review                                                                                                                           |
| `started` | `settle_session_review_repairs`                                 | `run_failed`, `run_canceled`; session → `awaiting_review` for the unchanged artifact | no active job; same artifact; phase `in_progress` or `rejected`                                                                                                                                                                   |

**Invariants**

1. One repair per session and head commit. (unique `(session_id, head_sha)`)
2. One repair per job. (unique `job_id`)
3. Only `outcome` and `finished_at` change, once, from `started`. (guard trigger)
4. At most `session_review_repair_limit()` (3) repairs per stage. (RPC under the session lock)
5. A failed repair returns the reviewed artifact to review instead of leaving the session without work. (settle pass)

**Retry, race and double-submit behaviour**: competing starters serialize on the session; the loser gets `busy`, `not_held` or `stale`, and a starter whose setting is off gets `disabled`. Settlement is repeatable. The Node reconciler runs repair settlement, then thread write-back, then review-ready holds (`src/worker/reconciliation.ts`); Cloudflare uses the same order.

### Review thread disposition and write-back

**State lives in** `public.session_review_thread_dispositions`: `disposition`, `write_back_status`, `write_back_claim_token`, `write_back_claimed_until`, `write_back_attempts`, `write_back_next_at`, `replied_at`, `resolved_at`.
**Owners**: `record_session_review_repair_dispositions`, `claim_session_review_thread_write_backs`, `finish_session_review_thread_write_back`; `src/lib/pipeline/review-thread-write-back.ts`.
**States**: _unreported_ (`disposition` null); _pending_ (`fixed` or `declined`, unclaimed); _claimed_ (pending with a token and a future `write_back_claimed_until`); `done`; `failed`; `skipped`.

| From                                      | Event / function                                                                                 | To                                                                              | Guard                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| unreported                                | `record_session_review_repair_dispositions`                                                      | pending                                                                         | repair `started`, its run active                                    |
| pending (earlier attempt)                 | report of a later attempt, or the claim pass finding that the publishing attempt was a later one | unreported                                                                      | not claimed                                                         |
| pending, or claimed with an expired lease | `claim_session_review_thread_write_backs`                                                        | claimed, `attempts + 1`                                                         | repair settled; PR synced; due                                      |
| pending                                   | `claim_session_review_thread_write_backs`                                                        | `skipped`                                                                       | repair not `completed`; head changed or session archived; PR closed |
| pending                                   | `claim_session_review_thread_write_backs`                                                        | `failed`                                                                        | 5 attempts used; repository gone                                    |
| claimed                                   | `finish_session_review_thread_write_back`                                                        | `done`, `failed`, `skipped`                                                     | token matches                                                       |
| claimed                                   | `finish_session_review_thread_write_back('retry')`                                               | pending, `next_at` = min(2^attempts, 30) minutes; `failed` at the attempt limit | token matches                                                       |
| claimed                                   | `finish_session_review_thread_write_back('released')`                                            | pending, attempt refunded                                                       | token matches                                                       |

**Invariants**: 1. only the lease holder settles a row (token CAS); 2. a reply is posted once per thread (code only: a hidden marker is searched before posting); 3. a thread with comments the repair did not see stays open (code only); 4. nothing is written to GitHub before the repair's commit is published (claim guard).
**Retry, race and double-submit behaviour**: the lease lasts 3 minutes and a drain stops starting work before its deadline. The holder of an expired lease gets `false` from finish and its result is discarded; the next holder finds the marker and does not reply twice.

### Specification clarification

**State lives in** `public.session_specification_clarifications.status`, `.answered_at`, `.answer_text`, `.execution_exhausted`; `internal.session_specification_clarification_answers`.
**Owners**: `internal.publish_session_job_attempt_with_conversation` (creates), `answer_session_specification_clarification_once` (web, Slack), `answer_machine_session_clarification` (API).
**States**: `pending`; `answered`; _retired_ (still `pending` but its artifact is no longer current; readers filter on the current artifact).

| From      | Event / function                                                          | To                                                            | Guard                                          |
| --------- | ------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------- |
| none      | publication of a specification artifact with a question                   | `pending`                                                     | ordinal 1..3                                   |
| `pending` | `internal.apply_session_specification_answer`                             | `answered`; feedback batch; session `rejected` with a new job | exact artifact, stage, review revision (P0003) |
| `pending` | `internal.apply_session_specification_answer`, execution budget exhausted | `answered` with `execution_exhausted`; no job                 | same                                           |
| `pending` | reviewer requests changes                                                 | retired                                                       | feedback submission guards                     |

**Invariants**: 1. answered rows carry the answer and time, pending rows neither (CHECK); 2. at most three questions per session, one per artifact and per run attempt (unique indexes, CHECK); 3. a stage with a pending question for its current artifact cannot be approved (PT423), and machine follow-ups wait for the answer.
**Retry, race and double-submit behaviour**: replay of the same request returns the receipt; a reused id with another answer is P0005; the second of two different answers gets P0003.

### Session conversation

**State lives in** `public.session_conversations.last_sequence`, `public.session_conversation_messages` (append-only), `internal.session_mutation_receipts`.
`internal.append_session_conversation_message` allocates the next sequence under the conversation lock. Messages are unique per receipt key (`internal.session_conversation_message_receipts`) and per external source id. `public.session_conversation_sources` binds a conversation to its connector thread and never changes (trigger). An identical replay returns the stored message, a different payload is P0005, and an archived session is P0003.

### Session attachment

**State lives in** `public.session_attachments.status`, `.delete_claimed_at`, `.expires_at`, `.session_id`, `.position`, `.attached_at`.
**Owners**: `/api/workspaces/[workspaceId]/session-attachments/**`, `create_session_with_first_job_and_attachments`, `internal.create_session_command_once`, `claim_expired_session_attachments`, `src/lib/storage/session-attachment-cleanup.ts`.
**States**: `ready` (uploaded, unattached, expires); `attached` (bound to a session, terminal until the session is deleted); `deleting` (15-minute deletion lease).

| From                                                     | Event / function                    | To                                 | Guard                                   |
| -------------------------------------------------------- | ----------------------------------- | ---------------------------------- | --------------------------------------- |
| none                                                     | upload route: object, then row      | `ready`                            | object is removed when the insert fails |
| `ready`                                                  | session creation                    | `attached`, position 1..5          | row lock; uploader; unexpired (P0004)   |
| `ready`                                                  | DELETE route                        | `deleting`                         | CAS on `ready` and `session_id is null` |
| `ready` and expired, or `deleting` with an expired lease | `claim_expired_session_attachments` | `deleting`                         | skip locked                             |
| `deleting`                                               | object and row removed              | none                               | `delete_claimed_at` matches             |
| `deleting`                                               | storage error                       | `ready` (cleanup: expiry + 1 hour) | `delete_claimed_at` matches             |

**Invariants**: 1. the columns agree with the status (lifecycle CHECK); 2. a deleting row cannot be attached (row lock and status check); 3. one attachment per position in a session (unique index).
**Retry, race and double-submit behaviour**: attach and delete serialize on the row, and the loser sees a changed attachment. When the object is gone but the row delete failed, the row stays `deleting` and is claimed again after the lease.

### Bot message image

**State lives in** `public.bot_message_images.status`, `.expires_at`, `.delete_claimed_at`, `.attached_at`, `.message_id`.
Same machine as a session attachment: `ready` → `attached` when the bot message is accepted, `ready` → `deleting` by `claim_expired_bot_message_images`, then deleted by `src/lib/storage/bot-message-image-cleanup.ts`. A storage error returns the row to `ready` with its expiry unchanged, so the next pass retries it.

### Review-ready hold and its settings

**State lives in** `session_pr_sync.review_hold_*`, `public.session_review_hold_releases`, `public.pipeline_review_ready_settings.revision`.
A hold keeps a published artifact `in_progress` while checks and automated review finish. It ends once: released by the settle pass, by a reviewer (`release_session_review_hold`, one audit row in `session_review_hold_releases`), or closed as `repair_started`. The release route sends the displayed artifact id; a hold for another artifact returns a conflict. Settings are saved by revision CAS.

### Slack review action

**State lives in** `internal.slack_review_actions.result`, `.lease_id`, `.lease_expires_at`, `.attempt_count`, `.next_attempt_at`, `.deadline_at`, `.settled_at`.
_Queued_ (`queue_slack_review_action`, unique per team, app, actor and delivery key) → _leased_ (30 seconds, `claim_slack_review_action`; an expired lease is claimed again) → _settled_ with `applied`, `stale`, `denied`, `blocked`, `expired` (10-minute deadline) or `attempt_limit` (6 attempts). Settled rows are deleted after 30 days. `complete_slack_review_action` approves or answers and settles in the same transaction, so a lost lease holder changes nothing. The clarification answer uses the action id as its request id. `internal.slack_review_targets` pins the artifact, version and review revision the card showed, and a changed review settles as `stale`. `internal.slack_clarification_modal_contexts` holds one answer dialog: _prepared_ → _bound_ to one Slack view → _expired_ after 10 minutes, then deleted; a second view or a wrong binding nonce is `denied`.

### Profile and workspace avatars

**State lives in** `public.workspaces.avatar_path` and the profile's avatar path. Each upload uses a new object path, then replaces the stored path (last writer wins) and removes the previous object. A failed step leaves only an unreferenced object: a new upload is removed only when the database refused the update with an error code, because after a lost response it may already be referenced.

### Run inputs and evidence recorded once per run

| Record                                                                                                                             | Function                                                                                       | Rule                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `public.session_validation_plans`                                                                                                  | `pin_session_validation_plan`                                                                  | Pinned before evidence or delivery. Identical replay succeeds; a different plan is PT409. Immutable.               |
| `public.session_validation_evidence`, `public.session_validation_assets`                                                           | `persistValidationEvidence()` in `src/lib/validation-evidence/service.ts`                      | One set per run, checked against the plan by trigger. Immutable.                                                   |
| `public.session_visual_proof_assets`, `public.session_browser_verification_receipts`, `public.session_browser_verification_assets` | `record_session_browser_verification`, `record_session_validation_evidence_with_visual_proofs` | Object is uploaded under a `public.workspace_resource_operations` row, then recorded. Immutable.                   |
| `public.session_source_deliveries`                                                                                                 | `internal.prepare_session_source_delivery`                                                     | One per run; identical replay succeeds, otherwise refused; immutable once accepted.                                |
| `public.session_attempt_manifests`, `public.session_run_context_manifests`                                                         | `pin_session_attempt_manifest`                                                                 | One per run; identical replay succeeds, otherwise PT409.                                                           |
| `public.session_retry_checkpoints`, `public.session_retry_checkpoint_jobs`                                                         | `store_session_retry_checkpoint`, `enqueue_session_retry_with_checkpoint`                      | Stored once per source run, with one permitted handoff upgrade; bound to a retry of the same rejection generation. |

### Attempt phase timing

**State lives in** `public.session_attempt_phase_timings.started_at`, `.ended_at`, `.outcome`. _Open_ → _closed_ once. `record_session_attempt_timing` inserts with `on conflict do nothing` and ends only an open row; the `finish_session_attempt_timings` trigger closes open rows as `completed` or `interrupted` when the run ends.

### Evidence withholding and purge

**State lives in** `public.session_validation_asset_withholdings`, `public.session_browser_asset_withholdings`, `public.session_visual_proof_withholdings`: `state`, `purged_at`, `cleanup_claim_id`, `cleanup_available_at`.
**Owners**: `mark_expired_workspace_run_content`, `mark_expired_visual_proofs`, `erase_session_retained_content`; `claim_run_evidence_purges`, `complete_run_evidence_purges`, `claim_visual_proof_purges`, `complete_visual_proof_purges`; `src/lib/run-retention/maintenance.ts`.
**States**: _available_ (no row); _withheld_ (`redacted`, `expired` or `erased`); _purging_ (claim, 2 minutes); _purged_ (`purged_at`).

| From                                       | Event / function                      | To       | Guard                                                                                                              |
| ------------------------------------------ | ------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------ |
| available                                  | retention sweep, redaction or erasure | withheld | policy limit passed on a finished run, and the session archived when the asset is required; or an authorized actor |
| withheld, or purging with an expired lease | claim                                 | purging  | skip locked                                                                                                        |
| purging                                    | complete                              | purged   | claim id matches; browser and visual proof also need a live lease and the object to be absent                      |

**Invariants**: 1. a withheld asset is never served again: readers check before and after fetching the object (code only); 2. `purged_at` is set after the object is removed (complete RPC); 3. no function lifts a withholding (code only); a browser asset can move from `expired` to `erased`.
**Retry, race and double-submit behaviour**: removing an object twice is harmless; a late holder's completion changes nothing.

### Transcript expiration

**State lives in** `public.agent_run_transcript_expirations.expired_at`, `.purged_at`. _Retained_ (no row) → _expired_ (readers hide the transcript) → _purged_ after `purge_expired_run_transcripts` has deleted every event in batches. Repeated passes continue where the last one stopped.

### Retained-content erasure

**State lives in** `public.session_retained_content_erasures` (one row per session, terminal).
`erase_session_retained_content` needs an archived session whose `archived_at` equals the caller's value and which has no active work. It takes the session lock with `nowait`, so contention is PT409. Unarchiving an erased session is refused by `guard_erased_session_restore` (PT409). A repeated request returns the existing erasure. Erasure also expires running and completed exports that include the session.

### Run retention policy

**State lives in** `public.factory_run_retention` (limits, `last_swept_at`); `public.workspace_run_retention` holds workspace-level limits that no sweep reads, and `save_workspace_run_retention` always refuses (PT409).
Saves compare the expected limits (PT409), and shortening a limit needs confirmation (PT422). Shortening the transcript or evidence limit expires the workspace's running and completed exports (trigger `revoke_exports_on_stricter_retention`). A save that changes a limit clears `last_swept_at`. Sweeps pick the policy with the oldest `last_swept_at`.

### Run export

**State lives in** `public.run_exports.status`, `.lease_token`, `.lease_expires_at`, `.next_ordinal`, `.failure_code`, `.expires_at`, `.snapshot_attempts`, `.cleaned_at`; `internal.run_export_entries`, `internal.run_export_session_archives`, `internal.run_export_archive_deadlines`, `public.run_export_pages`, `public.run_export_assets`.
**Owners**: `request_run_export`, `claim_run_export`, `commit_run_export_page`, `complete_run_export`, `release_run_export`, `list_run_export_cleanup`, `finish_run_export_cleanup`; `src/lib/run-exports/worker.ts`.
**States**: `queued`; `running` (2-minute lease); `completed`; `failed` (`build_timeout`); `expired` (`source_withheld`, or the end of a completed export's life); _cleaned_ (`cleaned_at` on a failed or expired export).

| From                                         | Event / function                                            | To                                                                    | Guard                                                                  |
| -------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| none                                         | `request_run_export`                                        | `queued`                                                              | owner or admin; one active export per workspace (55000)                |
| `queued`, or `running` with an expired lease | `claim_run_export`                                          | `running`                                                             | skip locked; the first claim takes the snapshot                        |
| `queued`                                     | `claim_run_export`, snapshot fails or times out             | `queued`, back-off of 5, then 10 minutes                              | first or second failure                                                |
| `queued`                                     | same, third failure                                         | `failed` (`build_timeout`)                                            | `snapshot_attempts`                                                    |
| `running`                                    | `commit_run_export_page`                                    | `running`, `next_ordinal` advanced, lease extended by 2 minutes       | lease token and ordinal match                                          |
| `running`                                    | `release_run_export`                                        | claimable after 5 seconds                                             | lease token                                                            |
| `running`                                    | `complete_run_export`                                       | `completed`, expires after 168 hours or at the earliest source expiry | lease token; every entry committed                                     |
| `queued`, `running`                          | build deadline (`expires_at`)                               | `failed` (`build_timeout`)                                            | recorded by `list_run_export_cleanup` or the next `request_run_export` |
| `running`, `completed`                       | retention shortened, retained content erased                | `expired` (`source_withheld`)                                         | trigger, `erase_session_retained_content`                              |
| `queued`, `running`, `completed`             | a source expires                                            | `expired` (`source_withheld`)                                         | `internal.run_export_current_status`                                   |
| `completed`                                  | `expires_at` passed                                         | `expired`                                                             | same                                                                   |
| `failed`, `expired`                          | `list_run_export_cleanup`, then `finish_run_export_cleanup` | cleaned                                                               | listed again every 2 minutes until no stored object remains            |

**Invariants**: 1. one active export per workspace (unique index `run_exports_active_workspace_idx`); 2. pages are written once and in order (lease and ordinal CAS); 3. an export never outlives its earliest source expiry (`run_export_current_status`, checked at download); 4. objects are admitted to storage only for the current lease (storage trigger).
**Retry, race and double-submit behaviour**: a repeated `request_id` returns the same export. The first claim builds the snapshot in the claim transaction. A failed snapshot is rolled back on its own, so the claim still records the attempt and moves `ready_at`, and the next claim reaches another workspace. The settings page keeps the id until a receipt arrives. A worker that lost its lease gets `false` and stops.

### Tables and symbols without a state machine

- Append-only records: `artifact_review_events`, `artifact_feedback_batch_threads`, `session_conversation_messages`, `session_review_hold_releases`, `session_phase_completions`, `public.session_git_checkpoints`, `public.session_pr_verification_observations`.
- Request receipts: `internal.artifact_review_requests`, `internal.session_mutation_receipts`, `internal.session_specification_clarification_answers`.
- Projections: `artifact_feedback_outputs` (view), `internal.run_export_entries`, `internal.run_export_session_archives`, `internal.run_export_archive_deadlines`.
- Latest-value rows: `session_artifact_feedback` (upsert per session, stage and version).

## Factory workflow execution

`PT409`, `PT404`, `PT422` and `42501` are the SQLSTATEs the functions raise.

Shared locking and fencing:

- Lock order is `internal.git_continuity_release_control` (share) → workspace (share) → factory → root session (`FOR NO KEY UPDATE`) → execution row → member sessions → jobs → runs → publication. The factory lock is share for service and worker paths and `FOR UPDATE` for user commands that go through `internal.assert_factory_manager`. `control_factory_workflow_lifecycle_for_user` makes the same checks with a share lock, because it goes on to wait for member sessions.
- Paths that start at a session, such as checkpoint adoption, take `KEY SHARE` on the factory last, through the foreign keys of the outcome and outbound-event rows their triggers insert. That inverts the order against the `FOR UPDATE` commands.
- `internal.lock_factory_workflow_root` takes the scope and root locks. `internal.lock_factory_workflow_generation` adds the generation check and requires `running`. `internal.lock_factory_workflow_owner` adds the ownership-token check. A mismatch raises `PT409`.
- Queue drains run every 60 s in the Node worker (`src/worker/index.ts`) and once per Cloudflare maintenance pass (`cloudflare/index.ts`). Dispatchers scan a bounded, ordered batch with `SKIP LOCKED`.

### Workflow execution lifecycle

**State lives in** `internal.factory_workflow_executions.lifecycle_status`, `generation`, `ownership_token`; history in `internal.factory_workflow_lifecycle_commands`.
**Owners** `start_factory_workflow_graph_execution`, `control_factory_workflow_lifecycle_for_user` (POST `/api/sessions/[sessionId]/workflow-lifecycle`, factory managers), `acquire_factory_workflow_ownership`.

**States**: absent (no row); `running`; `paused`; `canceled` (terminal). There is no "completed" value: a finished graph stays `running` with no due work.

| From                | Event / function                               | To                                      | Guard                                                                                                                                            |
| ------------------- | ---------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| absent              | `start_factory_workflow_graph_execution`       | `running`, generation 1                 | current adopted checkpoint, or a current `pending` or `claimed` publication; a delegated child cannot enroll; authored or triage pins must match |
| `running`           | `control_factory_workflow_lifecycle('pause')`  | `paused`, generation+1, new token       | manager; expected generation                                                                                                                     |
| `paused`            | `control_factory_workflow_lifecycle('resume')` | `running`, generation+1, new token      | pinned definition, grant and root budget rechecked                                                                                               |
| `running`, `paused` | `control_factory_workflow_lifecycle('cancel')` | `canceled`, generation+1, new token     | manager; expected generation                                                                                                                     |
| `running`           | `acquire_factory_workflow_ownership`           | `running`, generation+1, caller's token | expected generation; production caller is the triage claim                                                                                       |

Effects by command:

- **Pause** cancels started or running member jobs and leaves their stage `in_progress`. It also cancels queued join and repository-validation jobs. Other queued jobs stay queued, and claims refuse them. A repository-validation session whose job it retires is set to `rejected` and archived. The receipt lists each retired session, job, attempt, run, stage and artifact, and `restartRequired`. That flag is false for join and validation jobs, for archived members and for runs that had already succeeded.
- **Resume** reads the pause receipt applied at the current generation. For each `restartRequired` entry whose stage, artifact, archive state, budget and lineage still match, it requeues the same job and reserves attempt+1. An entry that does not match is skipped: if its session is still `in_progress`, unarchived, has no active job and no review pending in `public.session_pr_sync.pending_review_artifact_id`, the session moves to `rejected`.
- **Cancel** cancels queued, started and running member jobs. Every unarchived member that is `in_progress` with no active job and no pending review moves to `rejected`, including members retired by an earlier pause. Repository-validation sessions are rejected and archived.
- Pause and cancel call `internal.park_factory_workflow_join_review` for retired join jobs. `internal.cancel_session_mutation`, `archive_session_job_attempts` and `fail_session_job_attempt` do the same for a single session. Inserting any receipt enqueues sandbox stops for its retired runs.

**Invariants**

1. One execution per root. Primary key.
2. `generation` is between 1 and 2^53-1 and only increases. CHECK; root lock and compare-and-set.
3. One command per applied generation, with `applied = expected + 1`. Unique index; CHECK.
4. No agent job is inserted for a member of a workflow that is not running. Trigger `internal.guard_factory_workflow_job_lifecycle`.
5. The workflow digest matches the stored bytes. CHECK. Graph pins cannot change for an authored session. Trigger `internal.guard_factory_workflow_authoring_execution`.
6. A canceled workflow has no member with active work. Root lock and cancel loop (code only).
7. A canceled workflow has no unarchived member left `in_progress` without a job. Code only, by the parking step of the resume and cancel commands; reported by `internal.runtime_invariant_violations()` as `NoStrandedInProgress`, which exempts members of running and paused workflows.

**Retry, race and double-submit behaviour**

- The same request UUID and intent returns the stored receipt; a different intent raises `PT409`. A second command for the same generation raises `PT409` (HTTP 409).
- The panel (`workflow-inspection-panel.tsx`) reuses its request UUID after a 5xx or network failure and drops it after a 4xx.
- A command and a worker finish serialize on the root and session locks. The loser sees a changed generation or attempt and writes nothing.
- A refused attempt reservation raises `PT409` and rolls back the whole resume, so lifecycle and generation stay as they were.
- `acquire_factory_workflow_ownership` replays when the caller's token already owns the next generation. In any other mismatched state it returns no row. A repeated enrollment returns the execution with `created = false`.

### Node occurrence, result and transition

**State lives in** `internal.factory_workflow_node_occurrences`, `internal.factory_workflow_node_results`, `internal.factory_workflow_transition_receipts`.
**Owners** `admit_factory_workflow_next`, `admit_factory_workflow_route_decision`, `record_factory_workflow_node_result`, `record_factory_workflow_command_result`, `record_factory_workflow_delegated_result`, `record_factory_workflow_branch_outcome`, `open_factory_workflow_branch_group`, `internal.open_factory_workflow_join`, `adopt_session_checkpoint_publication` (joins), the exact-review functions, `internal.handoff_factory_workflow_triage_approval`.

**States**: admitted (occurrence row); settled (result row `succeeded`, `failed` or `canceled`); advanced (transition receipt from that result).

| From                | Event / function                                          | To                        | Guard                                 |
| ------------------- | --------------------------------------------------------- | ------------------------- | ------------------------------------- |
| absent              | enrollment, next, route, branch, join or repair admission | admitted                  | owner; visit and loop limits          |
| admitted            | `internal.insert_factory_workflow_node_result`            | settled                   | owner; proof suited to the node kind  |
| settled `succeeded` | `admit_factory_workflow_next`                             | advanced, target admitted | one `next` edge from the exact result |

**Invariants**

1. One entry occurrence per root. Partial unique index.
2. One immutable result per occurrence. Primary key; a different outcome or evidence reference raises `PT409`.
3. One receipt per source and edge, and one source per target. Primary key and unique index.
4. A join does not succeed while a secondary repository is undelivered. Trigger `internal.wait_for_factory_workflow_repository_results` drops the insert.
5. A review succeeds or advances only from an exact passing report. Trigger `internal.guard_factory_workflow_exact_review_progress`.
6. Node visits and loop traversals stay within the route policy; at most 1024 occurrences. Root lock (code only). An accepted join or review result is kept when its successor would pass the limit.

**Retry, race and double-submit behaviour**: an exact replay returns the existing row with `created = false`. Concurrent admissions serialize on the root lock.

### Route decision

**State lives in** `internal.factory_workflow_route_decisions` (primary key root, route occurrence).
**Owners** `admit_factory_workflow_route_decision`, called by the foreman command dispatcher.

**States**: undecided (no row); `selected`; `fallback`; `clarification`.

| From      | Event / function                                         | To              | Guard                  |
| --------- | -------------------------------------------------------- | --------------- | ---------------------- |
| undecided | allowed destination at or above the minimum confidence   | `selected`      | owner; route capacity  |
| undecided | low confidence or no proposed destination, edge fallback | `fallback`      | declared fallback edge |
| undecided | the same, clarification fallback                         | `clarification` | none                   |
| undecided | proposed destination is not allowed                      | undecided       | raises `PT422`         |
| undecided | route budget unavailable                                 | undecided       | returns no row         |

**Invariants**: (1) one immutable decision per occurrence — primary key and trigger; (2) `clarification` has no selected edge, the others have one — CHECK; (3) `clarification` writes no node result — code only.

**Retry, race and double-submit behaviour**: exact replay returns the decision; a different proposal raises `PT409`.

### Foreman inference

**State lives in** `internal.factory_workflow_foreman_runs.status`, `deadline_at`, `issue_id`, `settled_at`.
**Owners** `begin_factory_workflow_foreman_inference`, `settle_factory_workflow_foreman_inference`; `src/lib/factory-workflows/foreman-runtime.ts`, `foreman-store.ts`, `foreman-usage-recovery.ts`.

**States**: absent; `issued`; `accepted` (plan stored); `blocked` (code stored); `stale` (code stored). The last three are terminal. TypeScript treats an `issued` run past its deadline as a `timeout` blocker.

| From     | Event / function                                                   | To                                     | Guard                                                                                                                                   |
| -------- | ------------------------------------------------------------------ | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| absent   | `begin_factory_workflow_foreman_inference`                         | `issued`                               | owner; profile, grant, lineage and budget available                                                                                     |
| `issued` | settle with outcome `blocked`                                      | `blocked`                              | exact issue identity; applies after the deadline too                                                                                    |
| `issued` | settle after the deadline                                          | `stale` (`inference_deadline_elapsed`) | exact issue identity                                                                                                                    |
| `issued` | settle `accepted`                                                  | `accepted`, commands created           | exact issue identity; workflow running at the issued generation; no result for the route; lineage current; usage within the reservation |
| `issued` | settle `accepted`, usage above the reservation                     | `blocked` (`budget_exhausted`)         | the same                                                                                                                                |
| `issued` | settle `accepted`, generation, workflow, result or lineage changed | `stale` (`ownership_lost`)             | exact issue identity                                                                                                                    |

The issue identity is the issue ID with its issued generation and owner. A mismatch raises `42501`.

**Invariants**

1. One inference per route occurrence, never issued twice. Primary key.
2. `issued` ⇔ no `settled_at`; `accepted` ⇔ plan; `blocked` or `stale` ⇔ blocker code. CHECK.
3. The deadline is after issue, at most 30 s later and within the root's remaining execution time. CHECK for order; code only for the length.
4. Usage only increases. Code (`greatest`).

**Retry, race and double-submit behaviour**: a second begin returns `existing` and gives no permission to call the model. Settlement is tried twice, then usage is written to an encrypted journal and settled on a later pass. A later settlement only raises usage; another provider receipt or another accepted plan raises `PT409`.

### Foreman command

**State lives in** `internal.factory_workflow_foreman_commands.receipt_json`, `dispatched_at`.
**Owner** `dispatch_factory_workflow_foreman_command`.

**States**: pending (no receipt); `accepted` receipt; `blocked` receipt.

| From    | Event / function                                                                                                                                                | To                    | Guard                                                                                        |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------- |
| pending | dispatch succeeds                                                                                                                                               | `accepted`            | owner; accepted run; earlier ordinals settled; lineage, grant and credential binding current |
| pending | usage above the reservation, no authorized target, missing or changed checkpoint, child limit, other child intent, child admission denied, or child unavailable | `blocked` with a code | the same                                                                                     |
| pending | route budget unavailable                                                                                                                                        | pending               | reply is `waiting`                                                                           |
| pending | lineage or grant not current                                                                                                                                    | pending               | raises `PT409` or `42501`                                                                    |

**Invariants**: (1) ordinals settle in order — `FOR UPDATE` and check; (2) a receipt is written once — code only; (3) `delegate` targets the agent admitted by the `route` command directly before it — code only.

**Retry, race and double-submit behaviour**: a settled command returns its receipt. Later owners resume pending commands without a new inference.

### Attempt reservation

**State lives in** `internal.factory_workflow_attempt_reservations` (primary key job, attempt).
**Owners** `internal.reserve_factory_workflow_attempt`, run start, `internal.charge_factory_workflow_attempt` through `record_session_run_usage`.

**States**: reserved (`run_id` null); bound (`run_id` set); reported (provenance `estimated` or `measured`).

| From     | Event / function                                                     | To       | Guard                                                |
| -------- | -------------------------------------------------------------------- | -------- | ---------------------------------------------------- |
| absent   | delegation, branch slot, join, resume, repair, repository validation | reserved | attempts, tokens and spend within `delegationPolicy` |
| reserved | attempt start                                                        | bound    | exact job and attempt                                |
| bound    | usage report                                                         | reported | exact run; measured replaces estimated               |

**Invariants**: (1) one reservation per attempt and one run per reservation — primary key and unique index; (2) reservations never exceed the root policy — root lock (code only).

**Retry, race and double-submit behaviour**: reserving an existing attempt succeeds without a new row. A refused reservation on resume rolls back the whole command. Usage is accepted after cancellation.

### Triage configuration, binding and accepted scope

**State lives in** `internal.factory_workflow_triage_configurations`, `internal.factory_workflow_triage_bindings`, `internal.factory_workflow_accepted_scopes`.
**Owners** `configure_factory_workflow_triage`, session admission, trigger `internal.handoff_factory_workflow_triage_approval`.

**States** of a session: unbound; bound (binding before the first attempt); accepted (scope receipt, execution, gate result and first transition).

| From      | Event / function                                              | To                             | Guard                                                                  |
| --------- | ------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------- |
| version n | configure                                                     | version n+1                    | manager; expected version n                                            |
| unbound   | session admission on the configured stage                     | bound                          | current configuration; production session; first stage; no attempt yet |
| bound     | stage approval                                                | accepted                       | canonical scope, exact run evidence, no open clarification             |
| accepted  | later approval of the exact adopted join or repair checkpoint | accepted                       | the recorded scope is kept                                             |
| accepted  | approval of any other artifact on the triage stage            | accepted, approval rolled back | `PT409`: a scope exists for another review identity                    |

**Invariants**: (1) all three tables are append-only — triggers; (2) one binding per session — primary key; (3) approval, scope and enrollment commit together — trigger in the approval transaction.

**Retry, race and double-submit behaviour**: repeating the current configuration with the current or the previous expected version returns the current version; any other stale version raises `PT409`. An ineligible scope aborts the approval with `PT422`.

### Accepted triage route dispatch

**State lives in** `internal.factory_workflow_triage_route_dispatches.due_at`, `lease_token`, `lease_generation`, `lease_expires_at`, `finished_at`.
**Owners** trigger `internal.queue_factory_workflow_accepted_triage_route`; `claim_factory_workflow_accepted_triage_route`; `finish_factory_workflow_accepted_triage_route`; `src/lib/factory-workflows/triage-dispatch.ts`.

**States**: due (no live lease, `due_at` reached); deferred (`due_at` in the future); leased (90 s); finished (terminal).

| From   | Event / function                              | To                            | Guard                                                                        |
| ------ | --------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------- |
| absent | gate transition to a configured foreman route | due                           | triage binding exists; authored workflows use the authoring dispatch instead |
| due    | claim                                         | leased, workflow generation+1 | root approved; workflow running; no live foreman inference                   |
| due    | claim, scope artifact no longer current       | deferred 30 s                 | none                                                                         |
| leased | finish, not completed or a command is pending | deferred 15 s                 | live lease; owner                                                            |
| leased | finish, completed                             | finished                      | every command settled, or one blocked                                        |
| leased | lease expires                                 | due                           | time                                                                         |

**Invariants**: (1) one dispatch per root — primary key; (2) lease tokens are unique — unique index; (3) a claimed lease owns the workflow generation — claim transaction; (4) a claim examines at most 12 due rows of running workflows, oldest first — code only. Rows of paused workflows wait for a resume and do not count.

**Retry, race and double-submit behaviour**: repeating a claim token returns the live lease; an expired token returns nothing. A stale finish returns false. A lifecycle command during a lease makes its finish stale.

### Authored workflow, draft and activation

**State lives in** `internal.factory_workflow_authoring_workflows.discarded_at`, `internal.factory_workflow_authoring_drafts`, `internal.factory_workflow_authoring_activations`, `internal.factory_workflow_authoring_session_pins`.
**Owners** the workflow authoring routes and `src/lib/factory-workflows/authoring.ts`.

**States**: created (no draft); drafted (highest revision); published (highest activation); discarded (terminal).

| From                        | Event             | To                      | Guard                                                                                           |
| --------------------------- | ----------------- | ----------------------- | ----------------------------------------------------------------------------------------------- |
| created, drafted, published | save              | drafted, revision+1     | expected draft, activation and base definition; a changed base activation needs the rebase flag |
| drafted, published          | publish           | published, activation+1 | the same; the draft is the latest and not already published; compiles                           |
| created, drafted            | discard           | discarded               | never published, no session pin                                                                 |
| published                   | session admission | session pin             | current activation                                                                              |

**Invariants**: (1) revision and activation numbers are unique per workflow, and a draft is activated once — unique indexes; (2) drafts, activations and pins are immutable — triggers; (3) a discarded workflow accepts no draft or activation — trigger; (4) discard cannot be undone — trigger.

**Retry, race and double-submit behaviour**: each save, publish and discard carries a request UUID unique per workflow. An exact replay returns the receipt (`discarded: false` for a discard); other content under the UUID raises `PT409`. Concurrent editors conflict on the expected draft. Another command on a discarded workflow raises `P0002`.

### Authored entry and successor dispatch

**State lives in** `internal.factory_workflow_authoring_dispatches.next_attempt_at`, `lease_id`, `lease_expires_at`, `lease_generation`, `lease_ownership_token`, `occurrence_id`, `completed_at`.
**Owners** triggers `internal.enqueue_factory_workflow_authoring_dispatch` and `internal.enqueue_factory_workflow_authoring_successor`; `claim_factory_workflow_authoring_dispatch`; `finish_factory_workflow_authoring_dispatch`; `src/lib/factory-workflows/authoring-dispatch.ts`.

**States**: due; deferred; leased (75 s); completed (terminal).

| From          | Event / function                                      | To                 | Guard                                                                                                                                              |
| ------------- | ----------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| absent        | preparation publication adopted                       | due, no occurrence | final selected stage awaiting review; not triage                                                                                                   |
| absent        | transition receipt                                    | due for the target | workflow running, same generation; authored pin; not a review node                                                                                 |
| due           | claim, preparation superseded                         | completed          | no execution yet                                                                                                                                   |
| due           | claim, enrollment refused (`PT409`, `PT422`, `42501`) | deferred 1 min     | none                                                                                                                                               |
| due           | claim                                                 | leased             | exact pin, input run and running workflow                                                                                                          |
| leased        | finish, unresolved                                    | deferred 30 s      | live lease; captured generation and token                                                                                                          |
| leased        | finish, resolved                                      | completed          | route decision, terminal foreman run, foreman commands all settled or one blocked, branch group, or a node result that needs no further transition |
| due, deferred | preparation artifact rejected before enrollment       | completed          | trigger on the session                                                                                                                             |

**Invariants**: (1) one dispatch per session, input run and occurrence — unique index, nulls equal; (2) lease columns are all set or all null, and a completed row has no lease — CHECK; (3) while enrollment is pending, the session leaves `awaiting_review` only by rejection, and after enrollment the preparation artifact cannot be rejected — trigger `internal.guard_factory_workflow_authoring_pending_review` (`PT409`); (4) a claim examines at most 16 rows — code only.

**Retry, race and double-submit behaviour**: repeating a lease ID returns the live lease. A pause or resume makes the finish `stale`, and the row is claimed again after the lease expires.

### Delegation

**State lives in** `internal.factory_workflow_delegations` plus the child session's own job and phase.
**Owners** `admit_factory_workflow_delegated_session`, `admit_factory_workflow_branch_slot`, `record_factory_workflow_delegated_result`, `record_factory_workflow_branch_outcome`.

**States**: absent; admitted (child session, job and Git root); settled (node result on the target occurrence).

| From                   | Event / function                           | To                                          | Guard                                                                             |
| ---------------------- | ------------------------------------------ | ------------------------------------------- | --------------------------------------------------------------------------------- |
| absent                 | admit                                      | admitted                                    | owner; lineage; `maxChildren`, `maxConcurrentChildren`; grant subset; reservation |
| admitted               | `record_factory_workflow_delegated_result` | settled `succeeded`                         | completion proof of the exact child job and attempt                               |
| admitted (branch slot) | `record_factory_workflow_branch_outcome`   | settled `succeeded`, `failed` or `canceled` | see Branch dispatch and branch slot                                               |

A delegated child outside a branch that fails or is canceled writes no node result.

**Invariants**: (1) one child per target occurrence and per branch slot — unique indexes; (2) source, prompt digests and scope receipt are immutable — trigger; (3) every ancestor is a pinned production session with a current grant, is not rejected, and is unarchived or approved — `internal.recheck_factory_workflow_delegation_lineage` under session locks.

**Retry, race and double-submit behaviour**: repeating the same intent returns the child; another intent raises `PT409`.

### Branch dispatch and branch slot

**State lives in** `internal.factory_workflow_branch_dispatches`, `internal.factory_workflow_branch_groups`, `internal.factory_workflow_branch_slots`, `internal.factory_workflow_branch_slot_dispatches`, `internal.factory_workflow_branch_outcomes`.
**Owners** trigger `internal.queue_factory_workflow_branch_occurrence`; `dispatch_next_factory_workflow_branch` → `advance_factory_workflow_branch_occurrence`; `open_factory_workflow_branch_group`; `record_factory_workflow_branch_outcome`; `src/lib/factory-workflows/branch-dispatch.ts`.

**States**: dispatch — due, deferred (10 s), completed. Slot — unadmitted, delegated, blocked (`terminal_blocker`), settled (`succeeded`, `failed`, `canceled`). Join status is derived: `pending`, `ready`, `required_blocked`, `optional_failure`, and `paused` or `canceled` when the workflow is not running.

| From            | Event / function                        | To          | Guard                                                                   |
| --------------- | --------------------------------------- | ----------- | ----------------------------------------------------------------------- |
| slot unadmitted | advance                                 | delegated   | source checkpoint current; secondary base pinned; capacity              |
| slot unadmitted | advance, lifetime limit reached         | blocked     | visit, child or attempt limit; marks every unadmitted slot of the group |
| slot delegated  | child approved with an exact checkpoint | `succeeded` | exact job, attempt, run; grant current                                  |
| slot delegated  | job ends in error                       | `failed`    | exact attempt; not provisional                                          |
| slot delegated  | job canceled                            | `canceled`  | exact attempt; not provisional                                          |
| dispatch due    | every slot blocked or settled           | completed   | group exists                                                            |

**Invariants**

1. One immutable group per branch occurrence; slots and outcomes are immutable. Unique indexes and triggers.
2. One outcome per slot. Primary key.
3. `succeeded` has a checkpoint, artifact and SHAs; other outcomes have none. CHECK.
4. A settled child receives no new job. Trigger `internal.reject_factory_workflow_terminal_branch_job`.

**Retry, race and double-submit behaviour**: recording the same attempt again returns the outcome; another attempt raises `PT409`. An ended job is provisional, and writes no outcome, only while its child is unarchived and one of these holds: a resume receipt requeued the attempt and it has not been claimed, or a pause receipt retired the attempt and no resume has been applied to that pause. An attempt that a later resume did not requeue settles as `canceled`, and so does an archived child. An `approved` child never settles as `failed` or `canceled`. A child retry between scan and record is observed on the next pass.

### Secondary repository base and head

**State lives in** `internal.factory_workflow_branch_repository_bases`, `internal.factory_workflow_secondary_repository_heads`.
**Owners** `pin_factory_workflow_branch_repository_base` (`branch-repository-bases.ts`), `settle_factory_workflow_repository_delivery`.

- States: unobserved → head recorded and base pinned → head replaced on each adopted delivery.
- Guards: running workflow and expected generation; current writer grant; matching installation; the first base must be the default branch.
- Invariants: a pinned base is immutable (trigger); head receipt IDs are unique (index); a head advances only from its expected receipt (compare-and-set under the root lock).
- Two observers serialize on the root lock. Observing the pinned base again returns true; a different SHA returns false.

### Workflow join

**State lives in** `internal.factory_workflow_joins`, `internal.factory_workflow_join_inputs`, `internal.factory_workflow_join_jobs`, `internal.factory_workflow_join_attempts`, `internal.factory_workflow_join_candidates`, `internal.factory_workflow_join_outcomes`, `internal.factory_workflow_join_adoption_fences`, plus the typed `public.agent_jobs` row and the parent session phase.
**Owners** `enqueue_factory_workflow_join_for_user` (POST `/api/sessions/[sessionId]/workflow-join`), `start_factory_workflow_join_attempt`, `record_active_factory_workflow_join_candidate`, `settle_factory_workflow_join_blocker`, `adopt_session_checkpoint_publication`, `internal.park_factory_workflow_join_review`; `join-worker-runtime.ts`.

**States**: queued (job, no attempt); started (attempt); candidate (candidate); `adopted`, `conflict`, `validation_failed` (outcome); retired (job in error or canceled with no outcome).

| From                       | Event / function                                               | To                                       | Guard                                                                                                                                                                                                                                        |
| -------------------------- | -------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| absent                     | manager request                                                | queued; parent `in_progress`, unarchived | parent `in_progress`, `awaiting_review` or `approved`; an approved parent has an approval receipt no older than its archive; parent head is the branch source; all slots terminal; every required output selected; no active or adopted join |
| queued                     | worker start                                                   | started                                  | first effective attempt; same generation, head, stage and artifact                                                                                                                                                                           |
| started                    | integration                                                    | candidate                                | active attempt before its deadline                                                                                                                                                                                                           |
| started                    | settle blocker `conflict`                                      | `conflict`                               | retained conflict report; no candidate or prepared publication                                                                                                                                                                               |
| candidate                  | settle blocker `validation_failed`                             | `validation_failed`                      | evidence for the exact candidate does not pass; no prepared publication                                                                                                                                                                      |
| candidate                  | publication adopted                                            | `adopted`; parent `awaiting_review`      | validated candidate; adoption fence in the same transaction                                                                                                                                                                                  |
| queued, started, candidate | job failure, session cancel or archive, pause, workflow cancel | retired; parent restored                 | parent unarchived, `in_progress` or `rejected`, with no active job and the same stage and artifact; previous phase `awaiting_review` or `approved`                                                                                           |

**Invariants**

1. One join per request ID and one job per join. Unique indexes.
2. One active or adopted join per branch group and generation. Root lock (code only).
3. `adopted` has a checkpoint and artifact; other outcomes have neither. CHECK.
4. All join rows are immutable. Triggers.
5. A join attempt is never retried automatically. `fail_session_job_attempt` forces no retry.
6. A retired join returns its parent to `previous_phase` and `previous_archived_at`. Code only, in `internal.park_factory_workflow_join_review`, called by `fail_session_job_attempt`, `internal.cancel_session_mutation`, `archive_session_job_attempts` and the lifecycle command.

**Retry, race and double-submit behaviour**: repeating a request returns the same job and run; other inputs under the UUID raise `PT409`. A duplicate worker start returns `started_elsewhere`; a superseded one returns `retired`, and the worker then fails the job. Settling returns `blocked` when recorded or repeated, `stale` after a publication is prepared or the attempt is superseded, and `unproved` without the report or evidence; a different outcome raises `PT409`. After a retired or blocked join a new request opens a new occurrence.

### Join conflict report

**State lives in** `public.workspace_resource_operations` (`kind = 'upload'`, bucket `factory-workflow-join-conflicts`): `recovery_after`, `settled_at`; plus the storage object.
**Owners** `reserve_factory_workflow_join_conflict`, `settle_factory_workflow_join_blocker`, `claim_factory_workflow_join_conflict_cleanup`.

**States**: absent; reserved (5 min); uploaded (object exists); settled.

| From               | Event / function          | To                        | Guard                                                                  |
| ------------------ | ------------------------- | ------------------------- | ---------------------------------------------------------------------- |
| absent             | reserve                   | reserved                  | active join attempt before its deadline; no candidate                  |
| reserved           | worker upload             | uploaded                  | storage trigger `internal.guard_factory_workflow_join_conflict_object` |
| uploaded           | settle blocker `conflict` | settled                   | same transaction as the join outcome; reservation unexpired            |
| reserved, uploaded | cleanup claim             | settled, object removable | `recovery_after` passed; owning run not active, or workspace deleting  |

**Invariants**: (1) the path names workspace, root, join, run and report digest — code only; (2) an uploaded report is not replaced — storage trigger.

**Retry, race and double-submit behaviour**: repeating a reservation returns the same operation while it is live, and null once settled or expired. Settlement and cleanup serialize on the reservation row; settling after a cleanup claim returns `unproved`.

### Repository delivery

**State lives in** `internal.factory_workflow_repository_delivery_state` (`status`, `blocker`, `claim_id`, `claim_generation`, `claim_until`, `next_attempt_at`, `prospective_remote_ref`, `adopted_claim_id`, `adopted_at`), `internal.factory_workflow_repository_delivery_targets`, `internal.factory_workflow_repository_delivery_intents`.
**Owners** trigger `internal.pin_factory_workflow_repository_delivery_targets`; `dispatch_next_factory_workflow_repository_validation`; `finish_factory_workflow_repository_validation` → `internal.seal_factory_workflow_repository_delivery`; `claim_factory_workflow_repository_delivery`; `settle_factory_workflow_repository_delivery`; `repository-delivery.ts`, `repository-publication.ts`.

**States**: `awaiting_validation`, `pending`, `claimed` (2 min), `blocked` (terminal), `adopted` (terminal).

| From                                                           | Event / function                                                                              | To                       | Guard                                                  |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------ |
| absent                                                         | join opened                                                                                   | `awaiting_validation`    | one per secondary writer; base pinned; 30 min deadline |
| `awaiting_validation`                                          | validation passes and seals                                                                   | `pending`                | exact attempt; authority; evidence                     |
| `awaiting_validation`                                          | conflict, failed validation, lost authority, deadline, or primary join ended without adoption | `blocked`                | none                                                   |
| `pending`, `claimed` with an expired claim or older generation | claim                                                                                         | `claimed`                | owner; delivery fence                                  |
| `claimed`                                                      | settle `retry`                                                                                | `pending`, +5 s          | live claim                                             |
| `claimed`                                                      | settle `incompatible_ref`                                                                     | `blocked`                | observed different SHA                                 |
| `claimed`                                                      | settle `adopt`                                                                                | `adopted`, head advanced | exact repository, ref and SHA                          |
| `pending`, `claimed`                                           | delivery fence fails on claim or settle                                                       | `blocked`                | authority, head, evidence or deadline                  |
| `pending`                                                      | claim before the primary join is adopted                                                      | `pending`                | returns null                                           |

**Invariants**

1. Claim fields are set together and exactly when `claimed`; adoption fields exactly when `adopted`. CHECK.
2. Targets and intents are immutable, one per join and repository. Triggers and primary keys.
3. The last adopted repository writes the join's node result. Trigger `internal.record_factory_workflow_repository_result`.
4. The retained ref is created only if absent and is read back before adoption. Code only.

**Retry, race and double-submit behaviour**: an uncertain push is resolved by reading the ref. Repeating `adopt` with the same claim and proof returns `adopted`; an old or expired claim returns `stale_lease`; another repository, ref or SHA returns `proof_mismatch` and keeps the claim. A sealed intent survives pause and resume without another validation.

### Repository validation

**State lives in** `internal.factory_workflow_repository_validation_jobs`, `internal.factory_workflow_repository_validation_attempts`, plus a dedicated session and job.
**Owners** `dispatch_next_factory_workflow_repository_validation`, `internal.start_factory_workflow_repository_validation_attempt`, `finish_factory_workflow_repository_validation`.

**States**: none; queued; started; passed (session `approved` and archived); failed; retired by pause or workflow cancel (session `rejected` and archived).

| From             | Event / function                             | To                           | Guard                                                          |
| ---------------- | -------------------------------------------- | ---------------------------- | -------------------------------------------------------------- |
| none             | dispatch                                     | queued, new session          | primary join adopted; workflow running; authority; reservation |
| queued           | worker start                                 | started                      | same generation; first effective attempt; authority            |
| started          | finish `passed`                              | passed; delivery `pending`   | active attempt; sealed intent                                  |
| started          | finish `validation_failed`, `merge_conflict` | failed; delivery `blocked`   | active attempt                                                 |
| queued, started  | pause                                        | retired by pause             | lifecycle command                                              |
| queued, started  | workflow cancel                              | retired                      | lifecycle command                                              |
| retired by pause | dispatch after resume                        | queued, another new session  | pause receipt names the exact job and attempt                  |
| queued, started  | delivery deadline                            | canceled; delivery `blocked` | dispatcher or start                                            |
| queued           | authority or repository head lost at start   | canceled; delivery `blocked` | authority check                                                |

**Invariants**: (1) one validation job per target and generation, one session per job — unique indexes; (2) one attempt per job — unique index; (3) a validation session never writes a checkpoint or publication — triggers; (4) any other ended job blocks the delivery with `validation_unavailable` — code only; (5) an attempt ends at the earliest of the delivery deadline, the worker deadline, 30 min after its claim and the session's remaining execution time — code only.

**Retry, race and double-submit behaviour**: evidence from a retired attempt cannot seal its replacement. Two dispatchers serialize on the root and delivery rows. With no free capacity the delivery waits; once the attempt budget is spent for good it blocks. A second start of the same attempt returns `started_elsewhere`; a superseded one returns `retired`.

### Exact review

**State lives in** `internal.factory_workflow_exact_reviews`, `internal.factory_workflow_review_attempts`, `internal.factory_workflow_exact_review_reports`, `internal.factory_workflow_exact_review_failures`; dispatch order in `internal.factory_workflow_exact_review_dispatches.last_attempted_at`.
**Owners** trigger `internal.admit_factory_workflow_review_after_join_result`; `dispatch_next_factory_workflow_exact_review`, `claim_factory_workflow_exact_review`, `record_factory_workflow_exact_review`, `fail_factory_workflow_exact_review`, `expire_next_factory_workflow_exact_review`; `exact-review-runtime.ts`.

**States**: admitted (review occurrence); bound (exact source); issued (attempt, at most 90 s); reported `pass` or `findings`; failed (`source_unavailable`, `provider_unavailable`, `invalid_report`, `deadline`, `generation_retired`, `budget_exhausted`). Reported and failed are terminal.

| From            | Event / function                                     | To                                           | Guard                                                    |
| --------------- | ---------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------- |
| absent          | whole join succeeds, or a repair is reserved         | admitted                                     | `next` edge to a review node                             |
| admitted        | claim                                                | bound, issued                                | owner; lineage; source current; budget                   |
| admitted, bound | claim with a stale source or a budget spent for good | failed                                       | no attempt issued                                        |
| admitted, bound | claim refused (`PT422`, `42501` or null)             | unchanged; `last_attempted_at` set           | tried again after the others                             |
| issued          | record `pass`                                        | reported; node succeeded; successor admitted | permit; same generation; before deadline; source current |
| issued          | record `findings`                                    | reported                                     | the same                                                 |
| issued          | fail                                                 | failed                                       | permit; same generation; no report                       |
| issued          | expire                                               | failed (`deadline`, `generation_retired`)    | deadline passed or generation changed                    |

**Invariants**: (1) one permit per review and generation, and none after an earlier generation's — primary key, unique permit and code; (2) one report and one failure row per review, immutable — primary keys and triggers; (3) a report and a failure exclude each other — root lock (code only); (4) a failure without a run is `budget_exhausted` or `source_unavailable` — CHECK.

**Retry, race and double-submit behaviour**: a model is called only for the claim that created the attempt. A transient failure while reading the source (network, GitHub outage or rate limit, database connection or timeout) is read again up to twice within the attempt; any other failure, and a third transient one, is stored as `source_unavailable` with its cause logged as `[exact-review] failed`. Repeating a report returns its receipt; a different report raises `PT409`. A failure reported after the deadline is stored as `deadline`. Pause and resume retire an issued review for good. The dispatcher scans at most 16 occurrences, those never refused first, then the longest since their last refusal, so a refused review does not hold back the others.

### Review repair

**State lives in** `internal.factory_workflow_review_repairs`, `internal.factory_workflow_repair_dispatch_outcomes`, plus the repair job.
**Owners** `dispatch_next_factory_workflow_review_repair` → `admit_factory_workflow_review_repair`; triggers on checkpoints.

**States**: undispatched (findings, no outcome row); `repair_recorded`; `escalated` (`finding_ineligible`, `finding_repeated`, `repair_budget_exhausted`, `repair_stage_unavailable`); `stale_review`.

| From              | Event / function                                                             | To                                                                        | Guard                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| undispatched      | eligible findings                                                            | `repair_recorded`; job queued; next review admitted; parent `in_progress` | owner; lineage; source current; repair and execution budgets; parent `awaiting_review` with no active job |
| undispatched      | ineligible, repeated, over budget, or parent stage unavailable               | `escalated`                                                               | parent has no active job when the dispatcher picks it                                                     |
| undispatched      | source or lineage changed, or execution authority missing (`42501`, `PT422`) | `stale_review`                                                            | none                                                                                                      |
| `repair_recorded` | repair checkpoint adopted                                                    | next review claimable                                                     | fresh passing evidence for the exact output                                                               |

**Invariants**: (1) one repair per review and one job per repair — primary key and unique index; (2) one immutable dispatch outcome per review — primary key and trigger; (3) the repair checkpoint needs atomic adoption and fresh evidence — trigger `internal.guard_factory_workflow_repair_checkpoint`; (4) repairs per edge stay within `maxRepairs` along the checkpoint ancestry, counting adopted repairs — root lock (code only).

**Retry, race and double-submit behaviour**: a repeated admission returns the existing repair. Each dispatcher call settles at most one review. A failed or canceled repair job shows as `repair_unsuccessful` unless a resume has queued its next attempt.

### Sandbox acquisition

**State lives in** `internal.factory_workflow_sandbox_acquisitions.lookup_completed_at`, `stopped_sandbox_ids`, `recovery_after`, linked to `public.workspace_resource_operations`. Stop proofs are rows in `public.workspace_sandbox_cleanup_receipts`.
**Owners** `register_factory_workflow_sandbox_acquisition`, `settle_factory_workflow_sandbox_acquisition`, `record_workspace_sandbox_acquisition_stop`.

**States**: absent; open (`lookup_completed_at` null); settled (with stopped IDs, or none found).

| From          | Event / function        | To                  | Guard                                                     |
| ------------- | ----------------------- | ------------------- | --------------------------------------------------------- |
| absent        | register                | open                | active attempt; running workflow; unsettled reservation   |
| open, settled | sandbox stop recorded   | open, ID appended   | matching provider and connection                          |
| open          | settle with stopped IDs | settled             | every ID has a cleanup receipt and known IDs are included |
| open          | settle with no IDs      | settled, none found | `recovery_after` passed                                   |

**Invariants**: (1) one acquisition per run — unique index; (2) at most 100 stopped IDs — CHECK; (3) earlier stop proofs are kept — code only.

**Retry, race and double-submit behaviour**: settlement merges IDs with earlier proofs, so it can be repeated. Locks go workspace → operation → acquisition → stop. Registering a run outside any workflow returns true and stores nothing.

### Sandbox stop

**State lives in** `internal.factory_workflow_sandbox_stops.confirmed_at`, `lookup_expired_at`, `acquisition_unregistered_at`, `lease_token`, `lease_until`, `next_attempt_at`.
**Owners** trigger `internal.enqueue_factory_workflow_sandbox_stops`; `claim_factory_workflow_sandbox_stops`; `settle_factory_workflow_sandbox_stop`; `record_late_factory_workflow_sandbox`; `sandbox-stop-drain.ts` (`src/worker/reconciliation.ts`).

**States**: unresolved (no sandbox ID); due; leased (2 min); confirmed; expired (nothing found); unregistered (no acquisition and no ID).

| From                              | Event / function              | To                                                  | Guard                                               |
| --------------------------------- | ----------------------------- | --------------------------------------------------- | --------------------------------------------------- |
| absent                            | pause or cancel retires a run | unresolved, due, confirmed, expired or unregistered | provider is not `fake`                              |
| unresolved, expired, unregistered | late sandbox ID               | due                                                 | exact run and attempt; same provider and connection |
| due                               | claim                         | leased                                              | ID, provider and connection known                   |
| leased                            | settle, confirmed             | confirmed                                           | lease token, unexpired                              |
| leased                            | settle, unconfirmed           | due, +30 s                                          | lease token, unexpired                              |
| unresolved, due                   | acquisition settled           | confirmed or expired                                | stop proof, or empty lookup                         |

**Invariants**: (1) one stop per run — unique index; (2) never both confirmed and expired — CHECK; (3) lease token and expiry are paired — CHECK; (4) an unregistered stop has no acquisition and no ID — CHECK.

**Retry, race and double-submit behaviour**: a stop is confirmed only by the provider result. An expired lease is claimed again, and stopping the same sandbox twice is safe.

### Linear transition receipt

**State lives in** `internal.session_linear_transition_receipts` (one row per linked session).
**Owners** trigger function `internal.seed_session_linear_transition_receipt`; `public.apply_linear_session_transition`.

- States: baseline (no `source_span_id`); observed (latest Linear state span and routing configuration).
- Transition: a newer span with matching session and routing versions is applied and recorded. An older span or a changed version returns `stale`; the same span and routing returns `duplicate`; an unavailable target stage returns `missing_stage`. None of these records a new span. A spent execution budget returns `exhausted`, keeps the session's work and records the span. An archived session accepts only a `done` status without a landing stage. A span that began before the session was created is recorded without rerouting work. A status that only continues the stage does not rerun it while its artifact waits for the pull request sync.
- Invariants: one row per session (primary key); source and issue times never go back (session lock and check); a span keeps its state and start time (raises `22023`).
- Workflow members use the same function. The job-insert trigger refuses work while their workflow is paused or canceled, and the whole transition rolls back.

### Workflow editor (client state)

**State lives in** React state in `src/features/factory-workflows/workflow-editor.tsx`; recovery copies in `sessionStorage` (`editor-recovery.ts`).

**States**: clean; dirty (graph or role picks differ from the snapshot); busy (`action` set, `submitting` ref); unconfirmed (a command with no confirmed result); conflict (`hasConflict`); read only (historical draft or no base definition).

| From        | Event                                  | To                               | Guard                                                              |
| ----------- | -------------------------------------- | -------------------------------- | ------------------------------------------------------------------ |
| clean       | edit                                   | dirty                            | not busy, not read only                                            |
| dirty       | save                                   | busy                             | no unconfirmed command, conflict or unapplied roles                |
| clean       | publish                                | busy                             | `publishReason` is null                                            |
| busy        | receipt and snapshot agree             | clean                            | exact draft ID and digest                                          |
| busy        | network failure or unreadable receipt  | unconfirmed                      | none                                                               |
| busy        | 4xx other than 409                     | dirty, with diagnostics          | none                                                               |
| busy        | 409, or another editor moved the draft | conflict                         | also when the command is confirmed but the draft has since moved   |
| unconfirmed | check finds the receipt                | clean, or dirty with newer edits | the same request UUID                                              |
| unconfirmed | check finds no receipt                 | unconfirmed                      | none                                                               |
| any         | reload latest                          | clean                            | not busy; confirmation when dirty; a failed reload keeps the edits |

**Invariants**: (1) one request at a time — `submitting` ref (code only); (2) fields are disabled while busy — code only; (3) an unconfirmed command blocks save and publish until checked or reloaded — code only; (4) unsaved edits have a recovery copy in the tab — effect; (5) a copy from an earlier visit is moved to its own slot before new edits take the working one, and stays until the user restores or removes it — effect.

**Retry, race and double-submit behaviour**: an uncertain command is checked by its original request UUID, never sent again. The dirty state guards unload, links and history navigation.

### Minor client machines

| Component                       | States                                                          | Guard against double submit                                                                                                                                 |
| ------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create-workflow-form.tsx`      | idle, pending, unconfirmed, created                             | the workflow UUID is kept for the same name and template; "check status" reads it back                                                                      |
| `delete-workflow-draft.tsx`     | closed, open, pending, error                                    | `pendingRef`; one request UUID per dialog; "already gone" counts as success                                                                                 |
| `template-setup.tsx`            | role picks empty, partial, applied                              | applying writes only the local graph                                                                                                                        |
| `workflow-inspection-panel.tsx` | loading, ready, action pending, refresh required, error         | one `AbortController`; request UUID kept after 5xx, network failure or an unreadable receipt; a 409 drops it and requires a refresh, as do 401, 403 and 404 |
| `workflow-directory-state.ts`   | "Not saved yet", "Draft n", "Published vn", launch availability | derived; no stored state                                                                                                                                    |

### Tables and symbols without a state machine

- `internal.factory_workflow_graph_revisions`: immutable compiled graph revisions, unique by definition and digest.
- `internal.factory_workflow_repository_writers`: immutable projection of a graph revision's secondary writers.
- `internal.factory_workflow_foreman_models`, `internal.factory_workflow_foreman_model_denylist`: reference rows for allowed foreman models.
- `internal.factory_workflow_authoring_session_pins`, `internal.factory_workflow_triage_bindings`: immutable per-session pins.
- `internal.factory_workflow_accepted_scopes`, `internal.factory_workflow_lifecycle_commands`, `internal.factory_workflow_transition_receipts`: append-only receipts.
- `internal.factory_workflow_attempt_reservations`: one row per reserved attempt; its binding and usage are the states above.
- `internal.factory_workflow_exact_review_dispatches`: the time of the last refused claim per review occurrence, used only to order the dispatcher.
- `internal.factory_workflow_branch_groups`, `internal.factory_workflow_branch_slots`, `internal.factory_workflow_branch_repository_bases`, `internal.factory_workflow_join_inputs`, `internal.factory_workflow_repository_delivery_targets`, `internal.factory_workflow_repository_delivery_intents`: frozen manifests of the machines above.
- `internal.factory_workflow_join_jobs`, `internal.factory_workflow_repository_validation_jobs`: immutable markers linking a typed job to its workflow.
- `internal.factory_workflow_join_candidates`, `internal.factory_workflow_exact_reviews`, `internal.factory_workflow_exact_review_reports`, `internal.factory_workflow_exact_review_failures`, `internal.factory_workflow_repair_dispatch_outcomes`: write-once facts; their presence is a state above.
- `internal.factory_workflow_join_adoption_fences`: a transaction-scoped marker that lets only the adoption transaction write a join or repair checkpoint.

## Bots

Lock order:

- Member RPCs: owner member row (share) → owner advisory lock (create and unarchive only) → bot row (`for no key update`) → turn row.
- `claim_bot_turn` and recovery: bot row → turn row → workspace row (share).
- `begin_bot_model_call`: owner spend advisory lock → turn row (share). It takes no bot lock.
- `heartbeat_bot_turn` and `finish_bot_turn`: turn row only.

RPCs run READ COMMITTED; each one re-reads its guard after the lock.

### Bot turn

**State lives in** `public.bot_turns.status`, `attempt_count`, lease group (`attempt_id`, `lease_id`, `lease_expires_at`, `deadline_at`), `queued_at`/`started_at`/`finished_at`, `error_code`, `retry_of_turn_id` + `retry_request_id`, `brief_of_message_id`. **Owners**: `internal.enqueue_bot_turn`, `claim_bot_turn`, `begin_bot_turn`, `heartbeat_bot_turn`, `finish_bot_turn`, `internal.recover_expired_bot_turns`, `stop_bot_turn`, `retry_bot_turn`, `archive_bot`, `set_bot_briefs`, `internal.deliver_bot_session_event`; `src/lib/bots/worker.ts`.

**States**: `queued` (no lease, not finished; attempt 0..2) · `running` (lease group set, attempt 1..3) · `succeeded` · `failed` (`error_code` set) · `canceled` (`error_code` set). Two kinds share the enum: a _member turn_ (`brief_of_message_id` null) and a _brief turn_ (`wake_reason = session_event`, linked to its notice).

| From                | Event / function                                 | To                                                      | Guard                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none                | `post_bot_message` → `internal.enqueue_bot_turn` | `queued`                                                | Active bot and owner; joins an existing queued member turn instead of inserting                                                                                                                                        |
| none                | `retry_bot_turn`                                 | `queued` (new row, `retry_of_turn_id`)                  | Target is the newest failed member turn, has a retryable code, is not yet retried and answers a member message; no newer member message, no running turn of either kind, no queued member turn                         |
| none                | `internal.deliver_bot_session_event`             | `queued` brief                                          | `briefs_enabled`, below the daily brief cap, notice inserted in the same transaction                                                                                                                                   |
| `queued`            | `claim_bot_turn`                                 | `running`                                               | Bot active, owner active, workspace not deleting, no running turn on the bot; attempt below 3; member turns before briefs, then oldest `queued_at`; `for update skip locked`; attempt + 1, 90 s lease, 15 min deadline |
| `running`           | `heartbeat_bot_turn`                             | `running`                                               | Matching attempt and lease, lease and deadline live; lease extended up to the deadline                                                                                                                                 |
| `running`           | `heartbeat_bot_turn`                             | `canceled` `authorization_revoked`                      | Bot, owner's membership or workspace no longer available                                                                                                                                                               |
| `running`           | `finish_bot_turn`                                | `succeeded` / `failed`                                  | Matching attempt and lease, lease live                                                                                                                                                                                 |
| `running`, expired  | `recover_expired_bot_turns`                      | `succeeded`, or `failed` with the notice's `error_code` | A message with `payload.final` is stored; applies at any attempt count. Usage stays null                                                                                                                               |
| `running`, expired  | `recover_expired_bot_turns`                      | `failed` `lease_expired`                                | Attempt 3 used                                                                                                                                                                                                         |
| `running`, expired  | `recover_expired_bot_turns`                      | `canceled` `superseded`                                 | Member turn while another member turn is queued                                                                                                                                                                        |
| `running`, expired  | `recover_expired_bot_turns`                      | `canceled` `workspace_deleting`                         | Workspace deletion started                                                                                                                                                                                             |
| `running`, expired  | `recover_expired_bot_turns`                      | `queued`                                                | Otherwise; lease group cleared, attempt kept                                                                                                                                                                           |
| `queued`, `running` | `stop_bot_turn`                                  | `canceled` `stopped_by_member`                          | Named turn and every earlier active one by `(queued_at, id)`                                                                                                                                                           |
| `queued`, `running` | `archive_bot`                                    | `canceled` `bot_archived`                               | Same transaction as the archive                                                                                                                                                                                        |
| `queued` brief      | `set_bot_briefs(false)`                          | `canceled` `briefs_off`                                 | A running brief finishes                                                                                                                                                                                               |

**Invariants**

1. At most one running turn per bot. Unique index `bot_turns_one_running_per_bot`.
2. At most one queued member turn per bot. Unique index `bot_turns_one_queued_member_turn_per_bot`.
3. One brief per notice. Unique index `bot_turns_one_per_brief`.
4. One retry per turn; one turn per retry request id. Unique indexes `bot_turns_one_retry_per_turn`, `bot_turns_retry_request_per_bot`.
5. `finished_at` is null exactly while active; the lease group is all or none; `running` has a lease, `queued` has none; lease ≤ deadline; attempts 0..3; `error_code` exactly on `failed`/`canceled`; no usage while active. CHECKs.
6. A retry never names itself, and a brief is never a retry. CHECKs.
7. Terminal turns are never revived. Code only: every writer filters on `queued`/`running`.
8. No active turn in a deleting workspace. Trigger `bot_turns_workspace_admission` on entry to `queued`/`running`, plus the recovery branch.
9. At most one message with `payload.final` per turn. Code only (deterministic request ids).

**Retry, race and double-submit behaviour**: attempt and lease ids fence each worker. After recovery, stop or archive, the old holder gets `PT409` from append and model-call RPCs, null from heartbeat and false from finish, then stops. Stop on a turn that already ended reports its real status and changes nothing. A repeated retry request id returns the same turn; a different id gets `already_retried`; the same id for another turn fails `P0005`. A refused retry names one of `not_found`, `not_failed`, `not_retryable`, `already_retried`, `not_newest`, `nothing_to_answer`, `newer_message`, `turn_active`. Recovery runs inside claim, in batches of 32, and skips locked rows. Its outcomes are tried in the order of the table rows. A heartbeat past the deadline returns null and leaves the row to recovery. A new attempt resumes from the stored steps of the earlier one. An expired turn with a stored final message is settled, never requeued, and an attempt that finds one only finishes the turn, without a model call.

### Turn runner (worker memory)

**State lives in** `runClaimedBotTurn` locals in `src/lib/bots/worker.ts`: lost `AbortController`, step counter, terminal-attempted flag, `quiet`; `src/lib/bots/pool.ts`: active, running, probing. **Owners**: `src/worker/index.ts`, `cloudflare/index.ts`.

**States**: `begin` → `loop` (model call, then tools, per step) → `terminal` (final message appended) → `summary` (best effort) → `finished`; `lost` from any of them.

| From       | Event / function                  | To         | Guard                                                                                  |
| ---------- | --------------------------------- | ---------- | -------------------------------------------------------------------------------------- |
| `begin`    | Stored final message found        | `finished` | `finishAsStored`: status from the stored payload                                       |
| `begin`    | Context valid                     | `loop`     | OpenRouter key present, spend allowed                                                  |
| `loop`     | Tool calls                        | `loop`     | Step below the maximum; each step's messages use deterministic request ids             |
| `loop`     | Answer, or a failure              | `terminal` | Brief turns append no failure notice                                                   |
| `terminal` | `finish_bot_turn`                 | `finished` | Tried twice; after that, lease recovery settles the turn from the stored final message |
| any        | Heartbeat null, `PT409`, deadline | `lost`     | Aborts provider and tool requests                                                      |

**Invariants**: 1. A pool runs at most four turns. Code only. 2. One probe claims at a time. Code only. 3. A replayed step writes the same messages. Unique `(bot_id, request_id)` and body comparison (`P0005`).

**Retry, race and double-submit behaviour**: a wake during a probe is remembered and probed again. Shutdown aborts running turns; their leases expire, and recovery requeues or settles them. `quiet` comes from the claim's `wake_reason`, so a brief appends no failure notice even when `begin_bot_turn` fails.

**Context**: a member turn also reads up to 60 messages, cards and notices that other turns stored after its member message. They are placed before the messages it answers. Failure notices of attempts that were retried (`retry_of_turn_id`) are left out; their cards are kept.

### Bot

**State lives in** `public.bots.status`, `is_default`, `create_request_id` + `create_request_digest`, `instructions_revision`, `briefs_enabled` + `briefs_revision`, `model` + `model_revision`, `last_message_sequence`, `last_read_sequence`. **Owners**: `ensure_my_bot`, `create_bot`, `rename_bot`, `set_bot_profile`, `set_bot_instructions`, `set_bot_model`, `set_bot_briefs`, `archive_bot`, `unarchive_bot`, `mark_bot_read`.

**States**: `active` · `archived` (readable; takes no message, turn or card resolution).

| From       | Event / function                                          | To                           | Guard                                                                                                                              |
| ---------- | --------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| none       | `ensure_my_bot`                                           | `active` default             | Unique default per owner; a loser reads the winner's row                                                                           |
| none       | `create_bot`                                              | `active`                     | At most 10 active and 50 total; unique lower-case name                                                                             |
| `active`   | `archive_bot`                                             | `archived`                   | Not the default bot; cancels active turns                                                                                          |
| `archived` | `unarchive_bot`                                           | `active`                     | Active capacity                                                                                                                    |
| `active`   | `set_bot_instructions`, `set_bot_model`, `set_bot_briefs` | `active`, revision + 1       | `expected_revision` matches, otherwise `PT409`; an unchanged value succeeds without a new revision; briefs on the default bot only |
| `active`   | `rename_bot`, `set_bot_profile`                           | `active`, new values         | Valid and, for a name, unique                                                                                                      |
| any        | `mark_bot_read`                                           | `last_read_sequence` forward | Clamped to `last_message_sequence`                                                                                                 |

**Invariants**

1. One default bot per owner and workspace. Unique index `bots_one_default_per_owner`.
2. Names unique per owner, ignoring case. Unique index `bots_owner_name_unique`.
3. Capacity. Owner advisory lock in the RPCs.
4. Only the default bot has briefs, and it keeps the classic indigo look. CHECKs.
5. The default bot is never archived. Code only.
6. The read marker never goes back. Code only (`greatest` under the row lock).
7. Message sequences have no duplicates. Bot row lock and unique `(bot_id, sequence)`.

**Retry, race and double-submit behaviour**: a repeated create request id with the same input returns the same bot, and with different input fails `P0005`. Archive and unarchive are idempotent. A losing settings save gets `PT409` and must reload. Name and profile have no revision: the last write wins. Settings changes on an archived bot fail `P0003`.

### Bot message log

**State lives in** `public.bot_messages.(sequence, request_id, author, kind, payload)`. **Owners**: `internal.append_bot_message` and its callers.

Append-only; `internal.preserve_bot_message_history` rejects updates and direct deletes. **Invariants**: 1. unique sequence and request id per bot (unique indexes); 2. only system messages have no turn, and user messages are always `message` (CHECKs); 3. same request id, same content (`P0005`, code only). A repeated post returns the stored message and queues nothing.

### Action card

**State lives in** the `card` message, its `card_resolved` notice, and the browser's `localStorage` key `wallie.bot-card-outcome:<messageId>` with `BotCardLocalState`. **Owners**: `propose_bot_session_action`, `resolve_bot_card`; `src/features/bots/bot-chat.tsx`, `bot-card-actions.ts`.

**States**: stored: `pending` · `expired` (`expiresAt`, 24 h, judged by the browser) · `confirmed` · `dismissed` · `failed` (with `result_code`, including `unconfirmed`). Browser: none · `confirming` · `dismissing` · `recording` · `record_failed`; storage: absent · `started` (optionally with edited text) · outcome JSON.

| From                    | Event / function                        | To                                     | Guard                                                        |
| ----------------------- | --------------------------------------- | -------------------------------------- | ------------------------------------------------------------ |
| none                    | `propose_bot_session_action`            | `pending`                              | Running lease, writes allowed, 3 cards per turn, 30 per 24 h |
| `pending`               | Confirm → `confirmBotCardOnce`          | `confirming`, storage `started`        | No local state; not expired                                  |
| `confirming`, `started` | Action route answers                    | `recording`, storage outcome           | None                                                         |
| storage `started`       | Confirm or Dismiss, card expired or not | `failed` / `unconfirmed` → `recording` | Sends no action; keeps the edited text                       |
| `expired`               | Confirm                                 | `failed` / `expired` → `recording`     | Not started; sends no action                                 |
| `pending`               | Dismiss                                 | `dismissing` → `recording`             | No local state                                               |
| storage outcome         | Page load                               | `recording`                            | Card has no notice yet                                       |
| `recording`             | `resolve_bot_card`                      | Stored outcome; storage cleared        | Bot active and owned                                         |
| `recording`             | Recording retries used up               | `record_failed`                        | Retry repeats the recording only                             |

**Invariants**: 1. One resolution per card. Unique `(bot_id, request_id)` with a request id derived from the card. 2. A resolution never changes. Append-only trigger and `P0005`. 3. The browser sends a card's action at most once. Code only (`started` mark, per browser). 4. Expiry stops Confirm. Browser code only.

**Retry, race and double-submit behaviour**: the first recorded outcome wins. An identical repeat returns the stored notice; a different one gets `already_resolved`, and the page drops its own outcome and re-reads the thread. On an archived bot a new recording fails `P0003`, while an identical repeat still replays. A `confirmed` outcome with `result_code` `execution_budget_exhausted` means the feedback was saved and no rerun was started. `cardsInFlight` blocks a second click in the same tab.

### Message image

**State lives in** `public.bot_message_images.status`, `expires_at`, `delete_claimed_at`, `attached_at`, `message_id`. **Owners**: image routes under `src/app/api/bots/[botId]/images`, `post_bot_message`, `claim_expired_bot_message_images`, `src/lib/storage/bot-message-image-cleanup.ts`.

**States**: `ready` (24 h) · `attached` · `deleting` (leased by `delete_claimed_at`) · row gone.

| From                          | Event / function                    | To                    | Guard                                                                                       |
| ----------------------------- | ----------------------------------- | --------------------- | ------------------------------------------------------------------------------------------- |
| none                          | Upload route                        | `ready`               | Object stored first; removed again when the insert fails                                    |
| `ready`                       | `post_bot_message`                  | `attached`            | Same bot and uploader, not expired, 1 to 4 images, message inserted in the same transaction |
| `ready`                       | Delete route                        | `deleting`            | Conditional update on `ready`                                                               |
| `ready`, expired              | `claim_expired_bot_message_images`  | `deleting`            | `skip locked`                                                                               |
| `deleting`, lease over 15 min | `claim_expired_bot_message_images`  | `deleting`, new lease | `skip locked`                                                                               |
| `deleting`                    | Object removed                      | row gone              | Delete route: by row id; cleanup job: matching `delete_claimed_at`                          |
| `deleting`                    | Storage failure in the cleanup job  | `ready`               | Matching `delete_claimed_at`                                                                |
| `deleting`                    | Storage failure in the delete route | `deleting`            | Reclaimed once the lease passes 15 min                                                      |

**Invariants**: 1. Status, link and timestamps agree (CHECK `bot_message_images_lifecycle_check`). 2. One image per position (unique index). 3. One row per object (unique `storage_path`). 4. An attached image is never cleaned up (code only: claims filter on status).

**Retry, race and double-submit behaviour**: attach and delete serialize on the image row; the loser sees a status other than `ready` and refuses. A repeated post compares the body and image ids with the stored message.

### Model call ledger and spend limits

**State lives in** `public.bot_model_calls.(lease_id, usage_recorded_at)`, `public.workspace_bot_spend_limits.revision`. **Owners**: `begin_bot_model_call`, `record_bot_model_call`, `set_workspace_bot_spend_limits`, `internal.bot_member_spend`.

**States**: `begun` (lease set, usage unknown) → `recorded` (`usage_recorded_at` set; each amount may still be null). A call whose worker died, or whose usage the provider did not report, stays `begun` and still counts as a call.

**Invariants**: 1. One row per turn, attempt and step (unique). 2. Usage only once recorded (CHECK). 3. Usage recorded once: an equal repeat replays, different values fail `P0005`, a lease other than the row's own `PT409` (code only). The turn's current lease is not checked, so usage of a finished turn is still recorded. A repeated begin with another model fails `P0005`. 4. Limits are read and the row inserted under the member's advisory lock, so parallel bots cannot pass the call limit together. The dollar limit can be passed by calls in flight, whose cost is unknown.

Limits: absent (defaults) → row, revision + 1 on each change, compare-and-set under the workspace advisory lock (`PT409`).

### Thread summary

**State lives in** `public.bot_thread_summaries.(body, covers_through_sequence, revision, turn_id, step, written_at, cleared_at)`. **Owners**: `save_bot_thread_summary` (worker), `clear_bot_thread_summary` (member).

| From              | Event / function           | To                    | Guard                                                               |
| ----------------- | -------------------------- | --------------------- | ------------------------------------------------------------------- |
| absent or cleared | `save_bot_thread_summary`  | stored, revision + 1  | Live lease, expected revision                                       |
| stored            | `save_bot_thread_summary`  | stored, revision + 1  | Expected revision (`stale`), coverage moves forward (`not_forward`) |
| stored            | `clear_bot_thread_summary` | cleared, revision + 1 | Owner                                                               |

**Invariants**: 1. Cleared or fully stored, never half (CHECK `bot_thread_summaries_state_check`). 2. Coverage only grows between clears (code only). A summary written from the text before a clear loses on revision. The same turn and step replays.

### Notes

**State lives in** row presence in `public.bot_notes`, and the notices of saves and deletions. **Owners**: `save_bot_note`, `forget_bot_note` (worker), `delete_bot_note` (member).

Absent → present (live lease, at most 3 saves per turn and 30 notes per bot) → deleted. **Invariants**: 1. one note per normalized text (unique `bot_notes_one_per_key`); 2. cap 30 (bot row lock); 3. one notice per step or deletion (unique message request id). Saving a known note is refused as `duplicate`. Deleting a missing note returns the stored notice or `not_found`; deletion also works on an archived bot.

### Session event outbox and briefs

**State lives in** row presence in `internal.bot_session_events`. **Owners**: triggers on `public.sessions`, `public.agent_jobs`, `public.session_specification_clarifications`; `drain_bot_session_events`; `src/lib/bots/events.ts`.

| From    | Event / function                                                                                    | To                     | Guard                                                                                                         |
| ------- | --------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| none    | `review_ready`, `session_done`, `run_failed` (job error or budget exhausted), `clarification_asked` | pending                | Trigger `WHEN` clauses; production sessions, which delivery checks again and alone checks for a clarification |
| pending | `drain_bot_session_events`                                                                          | delivered, row deleted | Advisory lock: one drain at a time                                                                            |
| pending | `drain_bot_session_events`, event no longer current                                                 | row deleted, no notice | None                                                                                                          |
| pending | Lock not available or deadlock                                                                      | pending                | Deferred to the next drain                                                                                    |
| pending | Any other error                                                                                     | dropped, row deleted   | Counted as failed                                                                                             |

**Invariants**: 1. One notice per bot and event (request id from `internal.bot_session_event_request_id`, unique per bot). 2. At most 50 recipients per event, 100 notices and 20 briefs per bot in 24 h (code only, under the bot lock); a drain takes at most 100 events. 3. Notice, brief turn and outbox delete commit together.

### Workspace default model

**State lives in** `public.workspace_bot_default_models.(model, revision)`. **Owner**: `set_workspace_bot_model`. Absent → set or cleared (row kept), revision + 1; compare-and-set under the workspace advisory lock (`PT409`). An unchanged value succeeds without a new revision. A turn resolves its model once, in `begin_bot_turn`: bot choice, then workspace, then deployment.

### Browser state

| Machine                                                  | State lives in                                                                                                                                    | States and transitions                                                                                                                 | Enforcement                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Thread                                                   | `bot-thread-state.ts` reducer, `bot-chat.tsx`                                                                                                     | `ready` → `unavailable` (403/404). Pages merge messages by sequence, turns by id                                                       | The newest `updatedAt` wins for a turn. `botRevision` marks a local bot change (rename, profile, archive, unarchive, or a send or retry refused as archived): a read begun before it keeps the current bot summary, still applies messages and turns, and the thread is read again; code only |
| Send                                                     | `state.pending`                                                                                                                                   | `sending` → `failed` → `sending` (same request id) → removed when the stored message arrives                                           | Request id                                                                                                                                                                                                                                                                                    |
| Retry of a turn                                          | `state.retries`                                                                                                                                   | `pending` → `failed` → `pending` (same request id) → removed                                                                           | Request id; `retry_bot_turn`                                                                                                                                                                                                                                                                  |
| Stop                                                     | `state.stops`                                                                                                                                     | `pending` → `failed` or removed                                                                                                        | `stop_bot_turn` is idempotent                                                                                                                                                                                                                                                                 |
| Forget note                                              | `state.notes`                                                                                                                                     | `forgetting` → `failed`, `gone`, or removed                                                                                            | `delete_bot_note` is idempotent                                                                                                                                                                                                                                                               |
| Reply stream                                             | `bot-reply-stream.ts`, `replyStream`                                                                                                              | none → text for (turn, attempt, step) → reset, or replaced by the stored answer                                                        | Newer attempt or step wins; gaps hide the text                                                                                                                                                                                                                                                |
| Read marker                                              | `bot-read-marker.ts`                                                                                                                              | idle → posting → idle, with the newest sequence queued; a failed post waits for the next seen message, and a 404 stops the marker      | Server marker only moves forward                                                                                                                                                                                                                                                              |
| Sidebar list                                             | `bot-unread-subscription.ts`                                                                                                                      | `loading` → `ready` / `none` / `error` / `offline` / `unavailable`                                                                     | Per-bot revision lets a verified count beat an older read                                                                                                                                                                                                                                     |
| Composer images                                          | `bot-chat-view.tsx` `imageDrafts`                                                                                                                 | `uploading` → `ready` / `error` → `uploading`; removed or sent                                                                         | Send waits until all are settled; an image removed during upload is deleted when the upload ends                                                                                                                                                                                              |
| Create dialog                                            | `bot-create-dialog.tsx`                                                                                                                           | idle → pending → closed / failed                                                                                                       | Request id kept until the draft changes                                                                                                                                                                                                                                                       |
| Instructions, profile, bot model, briefs, notes, summary | `bot-settings-state.ts`, `bot-profile-state.ts`, `bot-model-section.tsx`, `bot-briefs-section.tsx`, `bot-memory-state.ts`, `bot-summary-state.ts` | `loading` → `ready` → `saving` → `ready` / `stale` / `failed`; a reload that finds a new revision under an unsaved draft gives `stale` | Server revision, except profile, notes and clear                                                                                                                                                                                                                                              |
| Spend limits, workspace model                            | `bot-spend-section.tsx`, `workspace-bot-model-section.tsx`                                                                                        | `loading` → `ready` / `failed`; `saving`                                                                                               | Server revision; one save at a time                                                                                                                                                                                                                                                           |
| Archived list                                            | `bot-list-archived.tsx`                                                                                                                           | none → `pending` → `failed` or restored until the list agrees                                                                          | `unarchive_bot` is idempotent                                                                                                                                                                                                                                                                 |

### Tables and symbols without a state machine

- `public.bot_message_images.position`, `original_filename`, `content_type`, `size_bytes`: immutable upload facts.
- `public.bots.look`, `color`, `job`, `name`: values, last write wins.
- `list_my_bots`, `my_bot_unread`, `get_bot_usage`, `get_my_bot_spend`, `get_workspace_bot_spend`, `get_bot_owner_artifact`, `get_bot_owner_session`, `get_bot_owner_session_conversation`, `list_bot_owner_inbox`, `list_bot_owner_sessions`, `list_bot_owner_session_runs`: read-only projections.
- `internal.bot_limits`, `internal.bot_brief_limits`, `internal.bot_card_limits`, `internal.bot_card_input_limits`, `internal.bot_note_limits`, `internal.bot_profile_limits`, `internal.bot_session_event_limits`, `internal.bot_thread_summary_limits`, `internal.bot_spend_bounds`, `internal.bot_model_required_parameters`: constants.

## Connectors, events, automations, Linear and delivery

Conventions: "CAS" is a compare-and-set on the named generation or revision. `PT409` is a conflict and `PT403`/`42501` a refusal. RPC names are in `public` unless prefixed `internal.`. Worker drains run from the Node worker and from Cloudflare maintenance, so every drain can overlap with itself.

### Connector installation

**State lives in** `internal.connector_installations.(generation, disconnected_at, legacy_credential_id, linear_material_revision)`, `internal.slack_connector_credentials.(credential_id, encrypted_token, configured_at)`. **Owners**: `configure_connector_installation`, `configure_slack_connector_installation`, `disconnect_connector_installation`, `revoke_slack_connector_installations`; `src/lib/connectors/{installations,setup}.ts`, `src/app/api/slack/events/route.ts`.
**States**: `absent` (no row); `connected` (`disconnected_at` null and the credential is live); `credential_unavailable` (`disconnected_at` null, but the GitHub installation is suspended, the Linear secret id or material revision differs, or the Slack token is null); `disconnected` (`disconnected_at` set). Availability is derived by `internal.connector_installation_is_available`.

| From                                 | Event / function                                                                    | To                           | Guard                                                                                                                                                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| absent                               | `configure_*` with expected generation 0                                            | connected, generation 1      | Owner or admin; advisory lock on the external installation; for Linear and Slack, proof of provider admin when another workspace holds the organization or the (team, app) (`PT403`) |
| connected                            | `configure_*` (rotate or reauthorize)                                               | connected, generation + 1    | Row lock; generation CAS (`PT409`)                                                                                                                                                   |
| credential_unavailable, disconnected | `configure_*`                                                                       | connected, generation + 1    | Same; only these states accept a different external installation id                                                                                                                  |
| connected, credential_unavailable    | `disconnect_connector_installation`                                                 | disconnected, generation + 1 | Generation CAS; credentials cleared                                                                                                                                                  |
| connected                            | Slack `app_uninstalled` / `tokens_revoked` → `revoke_slack_connector_installations` | disconnected, generation + 1 | Every row for (team, app), filtered by bot user and by `configured_at < event_time`; both rechecked under the installation row lock                                                  |
| connected                            | Linear key replaced or removed; GitHub App suspended                                | credential_unavailable       | Derived; no write                                                                                                                                                                    |
| credential_unavailable               | The original GitHub App is unsuspended                                              | connected                    | Derived; generation unchanged                                                                                                                                                        |

**Invariants**

1. One row per workspace, provider and tenant (unique index).
2. A credential change always advances `generation` (RPCs).
3. A Slack credential has both an id and a token or neither (CHECK).
4. Work authorized under one generation is not authorized under another (generation comparison in each consumer).

**Retry, race and double-submit behaviour**: the loser of two configure calls gets `PT409`. Disconnecting a disconnected installation succeeds without a new generation. A Slack revocation event can be retried or arrive late, so it carries its event time, and a reconnect that commits while the event waits for the row is kept. `suspended` on a GitHub installation is set from GitHub's current installation state, not from the webhook action; a 404 changes nothing.

### Connector actor link

**State lives in** `internal.connector_actor_links.revoked_at`. **Owners**: `link_connector_actor`, `revoke_connector_actor_link`.
Absent → `active` → `revoked`; a new link after revocation is a new row. **Invariants**: 1. one active human link per installation and external actor, one active service link per installation, factory and external actor, and for Slack one active external identity per member (unique partial indexes); 2. a link belongs to the current installation generation at creation (installation row lock and CAS). Linking the same owner again returns the existing row; another owner gets `PT409`. Revoking twice returns false.

### Slack OAuth flow

**State lives in** row presence and `expires_at` in `internal.slack_connector_oauth_states`, plus a 60-second encrypted cookie between the provider callback and its completion request. **Owners**: `start_slack_connector_oauth`, `consume_slack_connector_oauth`; `src/lib/connectors/slack/`.

| From    | Event / function              | To                     | Guard                                                                                                           |
| ------- | ----------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| none    | `start_slack_connector_oauth` | pending                | Expected generation matches the installation; stores purpose, generation and a digest bound to the auth session |
| pending | Callback                      | consumed (row deleted) | Atomic `DELETE … RETURNING`; digest, actor and expiry match                                                     |
| pending | Expiry                        | expired                | Purged 32 at a time on the actor's next start                                                                   |

**Invariants**: 1. a state is used once (delete); 2. a consumed state can only configure the generation it was started for (CAS in `configure_slack_connector_installation`). A second callback finds no row.

### Connector resource mapping

**State lives in** `public.factory_connector_resources.(current_revision, released_at)`, `public.factory_connector_mapping_revisions.enabled`. **Owners**: `publish_connector_resource_mapping`, `release_connector_resource`; `src/features/factory-connectors/`.
**States**: `enabled`, `disabled` (the current revision's flag), `released` (`released_at` set).

| From                                              | Event / function                 | To                                | Guard                                                              |
| ------------------------------------------------- | -------------------------------- | --------------------------------- | ------------------------------------------------------------------ |
| none                                              | Publish with expected revision 0 | enabled or disabled, revision 1   | Installation row lock; generation CAS; external resource unclaimed |
| enabled, disabled                                 | Publish                          | enabled or disabled, revision + 1 | Generation and revision CAS                                        |
| disabled, or any with a disconnected installation | Release                          | released                          | Installation generation and revision CAS                           |

**Invariants**: 1. mapping revisions are append-only; 2. one unreleased claim per external resource (unique partial index); 3. `released` is terminal, and a later claim creates a new row. The loser of a race gets `PT409`.

### Subscription cursor

**State lives in** `internal.connector_subscription_cursors.(generation, position)` per resource and stream. **Owners**: `advance_connector_subscription_cursor`, `configure_linear_issue_discovery`.
`position` null (start) → value → null (end of the listing). Every write is generation + 1. **Invariant**: a page commits only under the installation generation, mapping revision and cursor generation it was read with (installation lock and CAS). A configuration change resets the position and fences any page in flight.

### Outbound connector delivery

**State lives in** `internal.connector_outbound_deliveries.(status, uncertain, lease_id, lease_expires_at, next_action_at, send_attempts, observation_attempts, blocked_generation, deadline_at)`, `internal.connector_outbound_attempts.(authorized_at, settled_at, result)`, `internal.connector_outbound_cooldowns.retry_at`. **Owners**: `claim_connector_outbound_delivery`, `confirm_connector_outbound_authority`, `settle_connector_outbound_delivery`, `retry_factory_connector_delivery`; `src/lib/connectors/outbound.ts` and its Slack, Linear and GitHub adapters.
**States**: `queued`; `sending` (leased write, unauthorized until `authorized_at`); `unknown` (a write may have happened, `uncertain` true); `observing` (leased read of an uncertain write); `blocked` (no live authority; `blocked_generation` names a generation the provider rejected); `delivered`; `failed`. An `unknown` or `blocked` row with `next_action_at` null is finished.

| From                              | Event / function                                                    | To                                                      | Guard                                                                                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none                              | Notice trigger, card edit                                           | queued                                                  | Unique logical key per source; deadline 24 h                                                                                                                                                      |
| queued, or blocked and certain    | Claim                                                               | sending, 45 s lease                                     | Live authority; no other lease on the installation; no cooldown; under 6 sends                                                                                                                    |
| unknown, or blocked and uncertain | Claim                                                               | observing, 45 s lease                                   | Same; under 8 observations                                                                                                                                                                        |
| queued, unknown, blocked          | Claim without authority, or same generation as `blocked_generation` | blocked                                                 | Rechecked every 30 s                                                                                                                                                                              |
| sending                           | Confirm                                                             | sending, authorized                                     | Once per lease; generation and mapping unchanged; attempt counted here                                                                                                                            |
| sending, observing                | Confirm, authority missing or changed                               | blocked, due in 30 s                                    | Settled as `credential_unavailable`                                                                                                                                                               |
| sending, observing                | Confirm during a cooldown                                           | queued, unknown                                         | Due when the cooldown ends                                                                                                                                                                        |
| sending                           | Settle `sent`                                                       | delivered                                               | Live lease and authorized, unsettled attempt                                                                                                                                                      |
| sending                           | Settle `not_sent`                                                   | queued                                                  | The next claim fails it at the deadline or the attempt limit                                                                                                                                      |
| sending                           | Settle `uncertain`                                                  | unknown                                                 |                                                                                                                                                                                                   |
| sending                           | Settle `rejected`                                                   | failed                                                  |                                                                                                                                                                                                   |
| sending, observing                | Settle `credential_unavailable`                                     | blocked                                                 | Records `blocked_generation` when the attempt's generation and mapping revision are still live; the next claim clears it                                                                          |
| sending, observing                | Settle `rate_limited`                                               | queued, unknown                                         | Sets the installation cooldown                                                                                                                                                                    |
| observing                         | Settle `found`                                                      | delivered                                               |                                                                                                                                                                                                   |
| observing                         | Settle `absent`                                                     | queued                                                  | Definitive absence only                                                                                                                                                                           |
| observing                         | Settle `inconclusive`                                               | unknown                                                 |                                                                                                                                                                                                   |
| sending                           | Lease expired                                                       | queued or failed if unauthorized, unknown if authorized | Next claim                                                                                                                                                                                        |
| observing                         | Lease expired                                                       | unknown                                                 | Next claim                                                                                                                                                                                        |
| queued, unknown, blocked          | Attempts spent or 10 s from the deadline                            | failed (certain), unknown or blocked, finished          | Claim                                                                                                                                                                                             |
| queued, unknown, blocked          | Manual retry                                                        | same status, due now                                    | Manager; `next_action_at` still set; live authority at a generation other than `blocked_generation`; no cooldown; attempts left; mode `retry` or `observe` matches `uncertain`; row lock `NOWAIT` |

**Invariants**

1. A lease exists exactly in `sending` and `observing` (CHECK).
2. `provider_reply_id` exists exactly in `delivered` (CHECK).
3. `unknown` and `observing` imply `uncertain`; `blocked_generation` implies `blocked` (CHECK).
4. An uncertain write is never repeated without a definitive absence (claim kind follows `uncertain`).
5. One unexpired lease per installation (claim).
6. One unfailed successor per edited delivery (unique partial index).
7. An edit has both a predecessor and an edit target (CHECK).

**Retry, race and double-submit behaviour**: `(workspace, factory, resource, source, logical_key)` deduplicates producers; the later insert is dropped. The delivery UUID is the provider correlation key. Claims use `SKIP LOCKED`. A holder whose lease expired gets false from confirm and settle. Backoff is `15 s × 2^n`; a lock conflict during a claim defers the row 1 s. A manual retry of a locked row returns false. Review sends for an archived session are skipped by the claim, and one that was paused before it left is not counted as an attempt (trigger `internal.refund_paused_slack_review_send`).

### Notice producers

**State lives in** the logical keys of the deliveries above, `internal.linear_connector_notice_targets.(expected_phase, policy_revision, mapping_revision)`. **Owners**: triggers `internal.capture_github_connector_notice`, `internal.capture_linear_connector_notice`, `internal.capture_slack_connector_notice`, `internal.queue_*_connector_notice`.

| Session or source event                     | Logical key suffix                                              | Providers             |
| ------------------------------------------- | --------------------------------------------------------------- | --------------------- |
| Request accepted                            | `accepted`                                                      | GitHub, Linear, Slack |
| Artifact awaiting review                    | `review:<artifact>`                                             | GitHub, Linear, Slack |
| Clarification asked                         | `clarification:<id>`                                            | Slack                 |
| Session approved                            | `approved`                                                      | GitHub, Slack         |
| Session approved                            | `approved:<artifact>`, or `approved` without a current artifact | Linear                |
| Session approved, status mapping configured | `approved-status`                                               | Linear                |
| Execution budget exhausted                  | `budget-exhausted`                                              | GitHub, Linear, Slack |

GitHub and Slack report approval once per source. Linear reports it once per approved artifact, so approval after a Rework rerun is reported again. `approved-status` is queued at most once, and only when the admitted issue's origin span, team and from-state match the policy. A Linear notice is sent only while the session phase, artifact, policy revision and mapping revision still match its target (`resolve_linear_connector_delivery`, `may_send`); otherwise the adapter settles it as rejected. An uncertain notice stays observable after any of these change.

### Slack review card

**State lives in** `internal.slack_review_targets.(card_message_ts, installation_generation, mapping_revision, artifact_id, review_revision)`, `internal.slack_connector_notice_actions.reserving_lease_id`, successor deliveries `slack:refresh-card:<delivery>:<revision>` and `slack:close-card:<delivery>`. **Owners**: `resolve_slack_connector_delivery`, `internal.queue_slack_review_card_edit`, `internal.capture_settled_slack_review_card`.

| From     | Event / function                                                             | To                                                                                                                    | Guard                                                        |
| -------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| none     | `resolve_slack_connector_delivery` for a review or clarification notice      | reserved                                                                                                              | Live lease; the artifact, revision and authority are current |
| reserved | Another attempt after `not_sent`, `rate_limited` or `credential_unavailable` | reserved by the new lease; a new target when the review revision, installation generation or mapping revision changed | No uncertain send; `card_message_ts` null                    |
| reserved | Send settles as delivered                                                    | posted (`card_message_ts` set)                                                                                        | Set once                                                     |
| posted   | Review revision changes                                                      | refresh edit queued                                                                                                   | Per-session advisory lock                                    |
| posted   | Review ends                                                                  | close edit queued                                                                                                     | Same lock                                                    |

**Invariants**: 1. one target per exact review (unique, nulls not distinct); 2. an action resolves only through a posted target; 3. edits of a session's cards are serialized (`internal.lock_slack_review_card_edit`).

### Slack modal context

**State lives in** `internal.slack_clarification_modal_contexts.(view_id, expires_at)`. **Owners**: `prepare_slack_clarification_modal`, `register_slack_clarification_view`. Absent → created (view id null) → bound to one view (at registration, or at submission with the binding nonce) → expired. A submission does not consume the context. **Invariant**: `view_id` is unique and set once. A submission after expiry is refused. Expired rows are deleted by the next prepare for the target, or by `claim_slack_review_action` 10 minutes after expiry.

### Slack review action

**State lives in** `internal.slack_review_actions.(result, lease_id, lease_expires_at, attempt_count, next_attempt_at, settled_at, deadline_at)`. **Owners**: `queue_slack_review_action`, `claim_slack_review_action`, `complete_slack_review_action`; `src/lib/connectors/slack/review-actions.ts`.
**States**: `pending` (`result` null), `claimed` (live lease), settled as `applied`, `stale`, `denied`, `blocked`, `expired` or `attempt_limit`.

| From    | Event / function                 | To                                                                                                                              | Guard                                                                                  |
| ------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| none    | Signed interaction               | pending                                                                                                                         | Key: team, app, actor, delivery key                                                    |
| pending | Claim                            | claimed, 30 s lease                                                                                                             | `SKIP LOCKED`; at most 6 attempts                                                      |
| pending | Claim, target no longer current  | stale                                                                                                                           |                                                                                        |
| claimed | Complete                         | applied                                                                                                                         | Live lease; authority and target rechecked in the transaction that approves or answers |
| claimed | Complete, refused                | `blocked` (`PT409`, `PT422`, `PT423`, `PT428`), `stale` (`P0003`, `PT404`, `PT412`, `55000`), `denied` (insufficient privilege) | Live lease                                                                             |
| claimed | Any other error, or lease expiry | pending                                                                                                                         | Due when the 30 s lease ends                                                           |
| pending | Deadline or attempts spent       | expired, attempt_limit                                                                                                          | Claim                                                                                  |

**Invariants**: 1. a settled result is final; 2. the decision and the receipt commit together, so a retried click cannot approve twice. Settled rows are purged after 30 days.

### Slack event receipt

**State lives in** `internal.slack_connector_event_receipts.(result, lease_id, lease_expires_at, attempt_count, wait_for_root_until, next_attempt_at, deadline_at)`, `internal.slack_connector_message_versions.(version_ts, deleted)`, `internal.slack_connector_event_cooldowns.retry_at`. **Owners**: `enqueue_slack_connector_event`, `claim_slack_connector_event`, `settle_slack_connector_event`, `defer_slack_connector_membership_lookup`; `src/worker/slack-inbox.ts`.
**States**: `pending`, `claimed` (30 s lease), settled as `admitted`, `appended`, `deleted`, `stale`, `ignored`, `actor_denied`, `membership_denied`, `authority_unavailable`, `expired` or `attempt_limit`.

| From             | Event / function                                                | To                                                  | Guard                                                                                                             |
| ---------------- | --------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| none             | Signed event                                                    | pending                                             | Unique team, app, event id; a replay must have the same input hash                                                |
| pending          | Claim                                                           | claimed                                             | `SKIP LOCKED`; cooldown; at most 6 attempts                                                                       |
| pending          | A reply whose thread root is not admitted                       | pending                                             | Rechecked every 5 s for up to 60 s; due at once when the root is admitted; `ignored` when no pending root remains |
| pending, claimed | Installation, mapping or actor authority lost; session archived | authority_unavailable; ignored                      | Claim or settle                                                                                                   |
| claimed          | Settle `verified`                                               | admitted, appended, deleted, stale, ignored, denied | Live lease; authority rechecked; version fence                                                                    |
| claimed          | Settle `unavailable`                                            | membership_denied                                   | Final                                                                                                             |
| claimed          | Settle `retry`                                                  | pending                                             | Due after 1 to 900 s (55 s after a Slack outage); `attempt_limit` at 6 attempts, `expired` past the deadline      |
| claimed          | Settle `rate_limited`                                           | pending                                             | Same delay and limits; cooldown per team, app and method                                                          |
| claimed          | Lease expired                                                   | pending                                             | Next claim                                                                                                        |

**Invariants**: 1. a message version applies once, and an older version or an edit after deletion is `stale` (per-channel advisory lock); 2. one root creates one session; 3. a membership lookup deferral does not consume an attempt. A repeated event id with different input gets `PT409`. The worker's `running` flag prevents overlap in one process and is reset in `finally`; leases cover other processes.

### GitHub request rule

**State lives in** `internal.github_connector_request_rules.(revision, enabled, mapping_revision, definition_digest, configured_at)`. Absent → `enabled` ⇄ `disabled`, revision + 1 on each save (CAS, `PT409`). **Invariants**: 1. a rule applies only under the mapping revision, grant version and definition digest it was saved with, and `list_factory_connector_resources` reports it as enabled only while all of them are current; 2. events in or before the second of `configured_at` do not start work. Enabling a rule sets `configured_at`; disabling keeps it.

### GitHub work intake

**State lives in** `internal.github_connector_work_deliveries.disposition` (append-only), with `provider_updated_at` as the source watermark. **Owners**: `ingest_github_connector_work`; `src/features/github/connector-work-intake.ts`.
**Dispositions**: `observed`, `linked`, `admitted`, `denied`, `stale`, `deleted`. A labelled, open and current source with a matching rule and actor is `admitted` and creates one session; later labels on it are `linked`. An older snapshot is `stale`. `deleted` is terminal for the source. A delivery for a mapping without an enabled rule leaves no row, except `deleted`; issue events after `deleted` are `stale`. **Invariants**: 1. one row per connector resource and delivery (unique, under a delivery advisory lock); 2. one session per source (thread advisory lock). A lock conflict fails the webhook, and the redelivery is processed as new.

### GitHub comment

**State lives in** `internal.github_connector_comments.(provider_updated_at, action)`, `internal.github_connector_comment_deliveries`, `internal.github_connector_comment_retries.(status, attempt_count, next_attempt_at, deadline_at, settled_at)`. **Owners**: `ingest_github_connector_comment`, `defer_github_connector_comment`, `drain_github_connector_comment_retries`; `src/features/github/connector-conversation.ts`.

| From            | Event / function                              | To                         | Guard                                                                 |
| --------------- | --------------------------------------------- | -------------------------- | --------------------------------------------------------------------- |
| none            | First event recorded for the comment          | created, edited or deleted | Linked thread, verified actor                                         |
| created, edited | Newer `edited`                                | edited                     | `provider_updated_at`; an edit in the same second may follow a create |
| any             | `deleted`                                     | deleted                    | Terminal                                                              |
| —               | Ingest fails with `55P03`, `40P01` or `40001` | retry pending              | Keyed by delivery                                                     |
| retry pending   | Drain succeeds                                | retry settled              | One drainer (advisory lock); body cleared                             |
| retry pending   | Retryable failure                             | retry pending              | `5 s × 2^n` up to 300 s, at most 8 attempts, deadline                 |
| retry pending   | Manual retry                                  | retry pending, due now     | Manager                                                               |
| retry pending   | Other failure, limit or deadline              | retry failed               | Terminal                                                              |

**Invariants**: 1. a deleted comment is not revived; 2. a delivery id is applied once. Retry rows are purged 7 days after they were recorded.

### GitHub pull request automation event

**State lives in** `internal.github_automation_pr_deliveries.(disposition, provider_updated_at)` (append-only). **Owners**: `ingest_factory_github_automation_pr`; `src/features/github/pr-automation.ts`.
**Dispositions**: `accepted`, `causal_suppressed`, `duplicate`, `ambiguous`, `stale`. An unmerged closed pull request can reopen; a merge is terminal. **Invariants**: 1. one receipt per delivery and workspace; 2. one occurrence per rule and semantic event (occurrence key). A workspace whose rows are locked returns `busy` without a receipt; the webhook fails, and a manual redelivery records only that workspace.

### Linear issue discovery

**State lives in** `internal.linear_issue_discovery_config.(revision, enabled, definition_digest, next_scan_at)`, the `linear-discovery` subscription cursor, `internal.linear_issue_discovery_cooldowns.retry_at`, `internal.linear_issue_discovery_failures`, `internal.linear_issue_discovery_receipts`. **Owners**: `configure_linear_issue_discovery`, `claim_linear_issue_discovery`, `commit_linear_issue_discovery_page`, `defer_linear_issue_discovery`, `record_linear_issue_discovery_failure`; `src/lib/connectors/linear-discovery.ts`.

| From                      | Event / function | To                                              | Guard                                                                           |
| ------------------------- | ---------------- | ----------------------------------------------- | ------------------------------------------------------------------------------- |
| absent, enabled, disabled | Configure        | enabled or disabled, revision + 1, cursor reset | Owner or admin; mapping and configuration CAS; active definition pinned         |
| enabled and due           | Claim            | claimed for 60 s (`next_scan_at` moved)         | `SKIP LOCKED`; no cooldown for the credential                                   |
| claimed                   | Commit page      | cursor advanced, eligible issues admitted       | Installation, mapping, cursor and configuration CAS; pinned digest still active |
| claimed                   | Rate limit       | cooldown 60 to 3,600 s                          | Per credential and material revision; deadlines only extend                     |
| claimed                   | Other failure    | failure recorded, due again after 60 s          | Claim expiry and all revisions still match                                      |

**Invariants**

1. One session per issue: receipt unique by (workspace, tenant, issue), an advisory lock per issue, and the unique Linear issue index on sessions.
2. A page and its cursor commit together.
3. A mapped project owns its issues ahead of its team.
4. A service admission permit does not outlive its transaction.

**Retry, race and double-submit behaviour**: a late or duplicate page gets `PT409` and admits nothing. New credential material has no cooldown. The key's viewer must match the linked service actor.

### Linear outbound policy

**State lives in** `internal.linear_connector_outbound_policies.(revision, mapping_revision, comments_enabled, status_*)`. **Owner**: `configure_linear_connector_outbound`. Absent → configured, revision + 1 (policy and mapping CAS, `PT409`). The three status columns are set together. A new mapping revision suspends the policy until it is saved again, because each notice joins on `mapping_revision`.

### Linear status mapping and stage routing

**State lives in** `public.workspace_linear_routing.(status_mappings, updated_at)`, `public.factory_linear_stage_routing`. **Owners**: `save_linear_status_mappings`, `save_factory_linear_stage_routing`, the default pipeline rewrite; `src/lib/linear-routing/server.ts`.
Seeded with the workspace or factory, then replaced. **Invariants**: 1. every routing write advances `public.workspace_linear_routing.updated_at` (trigger and RPC), which the transition RPC compares; 2. stage targets exist in the published pipeline, or among the factory pipeline's active stages when nothing is published (RPC; with `p_check_revision`, the caller's published factory revision is compared); 3. writers lock the workspace row before a factory row. Status mappings have no expected revision: the last save wins. Stage routing has no revision of its own: two saves against the same published factory revision overwrite each other, and the last save wins.

### Linked Linear session transition

**State lives in** `internal.session_linear_transition_receipts.(baseline_at, source_span_id, source_started_at, source_state_id, issue_updated_at, routing_config)`. **Owners**: `apply_observed_linear_session_transition`, `apply_linear_session_transition`, trigger `internal.seed_session_linear_transition_receipt`; `src/worker/reconciler.ts`.
**States**: `seeded` (no span), `observed` (last applied span and its routing).

| From                      | Observed Linear status                                                                                  | Outcome                                                       | Guard                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------- |
| any                       | Older span or older issue update                                                                        | `stale`                                                       | Receipt watermark                              |
| any                       | Session or routing changed since it was read                                                            | `stale`                                                       | `updated_at` CAS, routing `updated_at` CAS     |
| observed                  | Same span, same routing                                                                                 | `duplicate`                                                   |                                                |
| seeded                    | Span started at or before the session baseline                                                          | `observed`, except canceled, and done without a landing stage | Baseline                                       |
| any                       | Rework; merging or done with a landing stage                                                            | `routed`: work canceled, stage moved, new run queued          | Stage selected for the session, budget remains |
| `in_progress`, `rejected` | Todo or in progress                                                                                     | `queued`                                                      |                                                |
| any                       | Todo or in progress while `public.session_pr_sync.pending_review_artifact_id` holds a finished artifact | `observed`                                                    |                                                |
| archived                  | Any status except done without a landing stage                                                          | `stale`                                                       |                                                |
| any                       | Canceled; done without a landing stage                                                                  | `archived`, `completed`                                       |                                                |
| any                       | Execution budget spent                                                                                  | `exhausted`                                                   | Prior work is restored                         |
| any                       | Rework, or merging or done with a landing stage, after the triage scope was accepted                    | `scope_accepted`: nothing changes                             | Accepted scope recorded for the session        |
| any                       | Target stage absent                                                                                     | `missing_stage`                                               | No receipt; retried each sweep                 |

**Invariants**: 1. a span acts once per routing configuration; 2. a span keeps its start time and state (exception); 3. cancel, move and enqueue commit together. A stale outcome is retried on the next sweep with fresh values. A budget exhaustion is recorded on the receipt. A routing change that leaves the stage the same is a `duplicate`.

Once a triage session's scope is accepted (`internal.factory_workflow_triage_bindings`, `internal.factory_workflow_accepted_scopes`), no Linear status reruns it: the accepted scope is final, and a rerun could never be approved. The session keeps its approval, artifact and work, and the refused span is recorded. To change the scope, start a new session.

### Linear automation span scan

**State lives in** `internal.issue_automation_scan_cursors.(after_session_id, generation)`, `internal.issue_automation_state_spans`, `internal.issue_automation_span_watermarks.(source_span_id, source_updated_at)`. **Owners**: `read_linear_automation_span_cursor`, `commit_linear_automation_span_page`, `internal.record_issue_automation_state_span`.
Cursor: start → after a session → start when a page has under 50 links. Issue: no span → `baseline` span (no occurrence) → later spans (occurrences for matching rules). **Invariants**: 1. a page commits only for the exact links it observed (cursor CAS and session locks, `PT409`); 2. a span is recorded once; 3. an older span or update never replaces the watermark; 4. a span keeps its start time and state. The loser of a scan race changes nothing.

### Automation rule

**State lives in** `internal.factory_automations.(draft_revision_id, published_revision_id, archived_at, admission_paused, max_concurrent_sessions, admission_generation)`; revisions are immutable. **Owners**: `create_factory_automation`, `save_factory_automation_draft`, `publish_factory_automation`, `archive_factory_automation`, `configure_factory_automation_admission`; `src/lib/factory-automations/service.ts`.
**States**: `draft` (nothing published), `published`, `published with draft` (pointers differ), `archived`; and, independently, `admitting` or `paused`.

| From                        | Event / function    | To                          | Guard                                                   |
| --------------------------- | ------------------- | --------------------------- | ------------------------------------------------------- |
| none                        | Create              | draft                       | Client-supplied id                                      |
| draft, published            | Save                | draft, published with draft | Draft id CAS                                            |
| draft, published with draft | Publish             | published                   | Draft id CAS; target, grant, payer and credential valid |
| any live                    | Archive             | archived                    | Draft and published id CAS; terminal                    |
| admitting ⇄ paused          | Configure admission | generation + 1              | `admission_generation` CAS                              |

**Invariants**: 1. one draft pointer and at most one published pointer; 2. archived rules admit nothing (occurrence admission rechecks); 3. every command is audited. Saving an unchanged definition and repeating a publish or an archive succeed without a new revision. A repeated create with the same id gets `PT409`; the editor then reads the rule and continues if it matches.

### Automation schedule

**State lives in** `internal.factory_automation_schedule_cursors.(cursor_version, scanned_through, next_due_at, recheck_at, resume_through, last_resume_occurrence_at)`. **Owners**: trigger `internal.sync_factory_automation_schedule_cursor`, `commit_factory_automation_schedule`, `defer_factory_automation_schedule`; `src/lib/factory-automations/{schedule,schedule-service}.ts`.
**States**: `scheduled` (`next_due_at` set), `recheck` (no due time found yet), `resuming` (`resume_through` set after an unpause), inactive when the rule is paused, archived or on another revision.

| From               | Event / function            | To                                          | Guard                                                             |
| ------------------ | --------------------------- | ------------------------------------------- | ----------------------------------------------------------------- |
| none               | Publish a schedule revision | recheck, due now                            | Trigger                                                           |
| scheduled, recheck | Commit                      | scheduled or recheck; one occurrence if due | Cursor version and `admission_generation` CAS; locks `NOWAIT`     |
| paused rule        | Unpause                     | resuming                                    | Trigger                                                           |
| resuming           | Commit through that time    | scheduled or recheck                        | `resume_through` matches                                          |
| any                | Defer                       | same, recheck in 5 minutes                  | Cursor version and `admission_generation` CAS; the recheck is due |

**Invariants**: 1. one occurrence per rule and scheduled minute (occurrence key); 2. missed minutes collapse to the latest. A worker that loses the CAS or a lock gets false and writes nothing.

### Automation occurrence

**State lives in** `internal.factory_automation_occurrences.(status, reason, attempt_count, next_attempt_at, session_id, settled_at)`. **Owners**: `record_factory_automation_occurrence`, `admit_next_factory_automation_occurrence`; `src/lib/factory-automations/admission-service.ts`.
**States**: `pending` (reason null, `paused`, `capacity` or `authority_changing`), `admitted`, `denied` (`factory_unavailable`, `automation_archived`, `revision_changed`, `event_no_match`, `retry_exhausted`, `invalid_assignment`, `recursive_event`, `invalid_cause`, `budget_exhausted`).

| From    | Event / function                       | To                           | Guard                                                 |
| ------- | -------------------------------------- | ---------------------------- | ----------------------------------------------------- |
| none    | Schedule, pull request or issue span   | pending                      | Unique rule, namespace and source key                 |
| pending | Admit, rule paused                     | pending `paused`             | Due again when resumed                                |
| pending | Admit, limit reached                   | pending `capacity`           | Every 30 s; no attempt counted                        |
| pending | Admit, lock conflict or `PT409`        | pending `authority_changing` | `5 s × 2^n`; denied at 5 attempts                     |
| pending | Admit                                  | admitted                     | Workspace, factory, rule and row locks, `SKIP LOCKED` |
| pending | Admit, a rule or authority check fails | denied                       |                                                       |

**Invariants**: 1. settled rows are immutable (trigger); 2. an admitted row has one session and one mutation receipt (CHECK, request id is the occurrence id); 3. concurrency stays within `max_concurrent_sessions` (rule row lock); 4. `internal.factory_automation_admission_permits` rows exist only inside the admitting transaction. A replay returns the first receipt.

### Monitoring binding

**State lives in** `internal.factory_monitoring_bindings.disabled_at`. **Owners**: `approve_factory_monitoring_binding`, `disable_factory_monitoring_binding`. Absent → `active` → `disabled` (terminal). **Invariants**: 1. one active binding per scope (unique partial index); 2. at most 10 active per factory (manager lock). A repeated approve gets `PT409`; a repeated disable keeps the first time.

### Monitoring incident

**State lives in** `internal.factory_monitoring_incidents.(status, denial_reason, attempts, next_attempt_at, suppress_until)`, `internal.factory_monitoring_signals`. **Owners**: `record_factory_monitoring_signal`, `admit_next_factory_monitoring_incident`; `src/lib/factory-monitoring/{sentry,maintenance}.ts`.

| From              | Event / function                                  | To                        | Guard                                                                                                                |
| ----------------- | ------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| none              | Signal matching the current successful deployment | pending                   | At most 24 pending per factory; 100 signals a minute per factory and 30 per scope                                    |
| pending, admitted | Another signal inside the window                  | same, signal `suppressed` | A pending incident must have the same binding and observation                                                        |
| pending           | Admit, four active incident sessions              | pending                   | Every 30 s                                                                                                           |
| pending           | Admit, lock conflict or `PT409`                   | pending                   | Every 30 s; denied at 5 attempts                                                                                     |
| pending           | Admit                                             | admitted                  | Deployment, cause and authority unchanged                                                                            |
| pending           | Admit, a check fails or 30 minutes pass           | denied                    | `monitor_unavailable`, `incident_expired`, `deployment_changed`, `incident_authority_unavailable`, `retry_exhausted` |

**Invariants**: 1. one signal per scope and event id; a replay with another body digest is `ignored`; 2. a deployment caused by an incident session cannot open one; 3. `internal.factory_monitoring_admission_permits` rows exist only inside the admitting transaction. Lock conflicts at ingress return 503, and a replayed event returns its receipt.

### Factory event subscription

**State lives in** `internal.factory_event_subscriptions.(status, revision, verification_digest, verification_started_at, verification_expires_at)`. **Owners**: `create_factory_event_subscription`, `begin_factory_event_subscription_verification`, `confirm_factory_event_subscription`, `revoke_factory_event_subscription`; `src/lib/factory-event-subscriptions/management.ts`.

| From            | Event / function   | To                               | Guard                                     |
| --------------- | ------------------ | -------------------------------- | ----------------------------------------- |
| none            | Create             | pending                          | At most 20 live or created within a day   |
| pending         | Begin verification | pending, challenge for 2 minutes | One challenge per 30 s                    |
| pending         | Confirm            | active, revision + 1             | Digest matches, unexpired, live authority |
| pending, active | Revoke             | revoked, revision + 1            | Terminal                                  |

**Invariants**: 1. only the latest challenge confirms (row lock, digest); 2. an active subscription receives only events after `verified_at`. Revoked rows are pruned after 7 days, once their deliveries are gone.

### Factory event delivery

**State lives in** `internal.factory_outbound_deliveries.(status, lease_id, lease_expires_at, next_attempt_at, attempt_count, attempt_limit, manual_retries, has_unknown_outcome)`, `internal.factory_outbound_delivery_attempts.(send_started_at, settled_at, outcome)`. **Owners**: `internal.emit_factory_outbound_event`, `claim_factory_event_delivery`, `begin_factory_event_send`, `settle_factory_event_delivery`, `retry_factory_event_delivery`; `src/lib/factory-event-subscriptions/dispatch.ts`.

| From                         | Event / function                     | To                                          | Guard                                                                                                             |
| ---------------------------- | ------------------------------------ | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| none                         | Lifecycle trigger                    | queued                                      | Unique event type and anchor per factory                                                                          |
| queued, unknown and due      | Claim                                | claimed, 45 s lease                         | `SKIP LOCKED`; attempts and deadline remain; attempt counted here                                                 |
| claimed                      | Begin                                | sending                                     | Live lease; subscription active at the same revision                                                              |
| claimed                      | Begin without authority              | revoked                                     |                                                                                                                   |
| claimed                      | Begin, subscription revision changed | claimed until the lease expires             | Returns `stale`                                                                                                   |
| sending                      | Settle 2xx                           | delivered                                   | Exact attempt and live lease                                                                                      |
| claimed, sending             | Settle retryable                     | queued, or unknown after an earlier unknown | Attempts and deadline remain; otherwise failed or unknown, finished                                               |
| claimed, sending             | Settle permanent                     | failed, or unknown after an earlier unknown |                                                                                                                   |
| sending                      | Lost response or lease expiry        | unknown                                     | Sent again; receivers deduplicate on the event id                                                                 |
| claimed                      | Lease expiry                         | queued                                      |                                                                                                                   |
| queued, unknown              | Claim after revocation               | revoked                                     |                                                                                                                   |
| queued, unknown and due      | Claim, no attempts or time left      | failed, or unknown after an earlier unknown | Deadline within 10 s or attempts used; the claim goes on to the next row                                          |
| failed, unknown and finished | Manual retry                         | queued, one more attempt                    | Manager; active subscription with authority; at most 3 retries and 9 attempts; more than 10 s before the deadline |

**Invariants**: 1. an event and its deliveries commit with the change that caused them; 2. an unknown outcome is not reported as failed; 3. a settled attempt is final. The retry delay is `15 s × 2^n` or the receiver's `Retry-After` (at most 3,600 s), whichever is longer. Deliveries and events are pruned after 7 days.

### Delivery command

**State lives in** `internal.factory_delivery_commands.(dispatch_state, outcome, lease_id, lease_expires_at, dispatch_started_at, deployment_observation_revision)`. **Owners**: `prepare_factory_delivery_command`, `claim_factory_delivery_command`, `settle_factory_delivery_dispatch`, `cancel_factory_delivery_command`, `expire_factory_delivery_dispatches`, trigger `internal.correlate_factory_delivery_observation`.

| From                           | Event / function             | To                                                            | Guard                                                        |
| ------------------------------ | ---------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------ |
| none                           | Prepare                      | queued                                                        | Approved session, exact checkpoint, merge, policy and source |
| queued                         | Claim                        | dispatching, 60 s lease                                       | Authority rechecked, then row lock                           |
| queued                         | Claim, authority changed     | blocked                                                       | Lock contention leaves it queued                             |
| queued                         | Cancel                       | cancelled                                                     | Row lock                                                     |
| dispatching                    | Settle                       | accepted/pending, rejected, unknown/unknown                   | Lease matches and is live                                    |
| dispatching                    | Lease expired                | unknown/unknown                                               | Never dispatched again automatically                         |
| dispatching, accepted, unknown | Newer deployment observation | accepted with its outcome, or unknown when the source differs | Highest revision, observed at or after `dispatch_started_at` |
| unknown                        | Actions run verified         | accepted/pending                                              | No deployment observation yet                                |

**Invariants**: 1. a lease exists exactly in `dispatching`; `outcome` exists exactly in `accepted` and `unknown`; `dispatch_started_at` exists exactly after dispatch began (CHECK); 2. one command that is not blocked, cancelled or rejected per session, source and target (unique partial index); 3. each change appends a receipt (trigger). Preparing the same command id again returns it; different input gets `PT409`.

### GitHub Actions delivery request

**State lives in** `internal.factory_actions_delivery_requests.(reason, next_check_at, observation_id, run_id, run_status, run_conclusion)`. **Owners**: `prepare_factory_actions_delivery_command`, `claim_factory_actions_dispatch`, `defer_factory_actions_dispatch`, `settle_factory_actions_dispatch`, `reserve_factory_actions_observations`, `settle_factory_actions_observation`, trigger `internal.park_terminal_factory_actions_delivery`; `src/lib/factory-delivery-commands/actions-maintenance.ts`.

| From                  | Event / function                           | To                                                           | Guard                                                         |
| --------------------- | ------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------- |
| none                  | Prepare                                    | awaiting dispatch                                            | Same transaction as the command (deferred constraint trigger) |
| awaiting dispatch     | Lock conflict                              | deferred 1 minute                                            |                                                               |
| awaiting dispatch     | Claim, installation unavailable or changed | parked, `installation_unavailable`                           | The command becomes blocked, or rejected after its claim      |
| awaiting dispatch     | Dispatch settled                           | awaiting run, `dispatch_unknown`, or parked with the refusal | Command lease                                                 |
| awaiting run, unknown | Reserve                                    | observing for 90 s (`observation_id`)                        | `SKIP LOCKED`, 8 at a time; repeated until the run completes  |
| observing             | Settle                                     | run verified, or a reason                                    | Reservation id matches and is live; run id cannot change      |
| observing             | Run completed                              | parked                                                       |                                                               |
| awaiting run, unknown | 30 minutes since dispatch                  | parked, `observation_expired` when no run was seen           | Reserve                                                       |
| any                   | Command blocked, cancelled or rejected     | parked                                                       |                                                               |

Parked means `next_check_at = 'infinity'`. **Invariants**: 1. a run status requires a run id, and a conclusion requires `completed` (CHECK); 2. a workflow is dispatched once per command. A result that arrives after its reservation is ignored.

### Deployment source

**State lives in** `internal.factory_deployment_sources.revoked_at`. **Owners**: `approve_factory_deployment_source`, `revoke_factory_deployment_source`, `ingest_factory_github_deployment_status`. Absent → `active` (approved, or created by the first GitHub production status) → `revoked`. **Invariants**: 1. one active source per scope (unique partial index, `PT409`); 2. a revoked GitHub source is not recreated by a webhook (`source_revoked`). Revoking again keeps the first time.

### Deployment observation

**State lives in** the highest `revision` in `internal.factory_deployment_observation_revisions`. **Owners**: `execute_factory_deployment_observation`, `ingest_factory_github_deployment_status`; `src/lib/factory-deployments/github-ingest.ts`.
Outcomes `pending`, `failed`, `unknown`, `succeeded`; any later revision can follow any earlier one. API reports supply their revision, and a lower one is kept as history. GitHub statuses take the next revision (`recorded`); an older status is `stale`, and a repeated status id is `replayed`. **Invariants**: 1. a revision, or a GitHub status id, is immutable (unique, `PT409` when it differs); 2. reports of one deployment are serialized (row lock). `factory_deployment_included_commits` is filled after the observation commits and is completed by a redelivery.

### Canonical merge evidence

**State lives in** `internal.factory_canonical_pull_request_merges` and its observations; the current status is derived in `internal.current_factory_canonical_pull_request_merges`. **Owner**: `internal.record_canonical_merge_after_fence`. None → `observed` → `observed` with newer evidence, or `conflicting` when evidence disagrees. **Invariants**: 1. one owner per pull request (unique index; another epoch raises `23514`); 2. evidence is append-only and one receipt id maps to one fact. A replay must match exactly.

### Revert records

| Machine      | State lives in                                                      | Transitions                                                                        | Enforcement                                                                                                                |
| ------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Relationship | `internal.factory_revert_relationship_revisions.(revision, status)` | none → `candidate` or `confirmed` → any of `candidate`, `confirmed`, `invalidated` | Expected revision under the merge row lock; unique request id. `confirmed` needs current merge evidence and a GitHub proof |
| Coverage     | `internal.factory_revert_coverage.withdrawn_at`                     | recorded → withdrawn                                                               | Unique request id; second withdrawal keeps the first time                                                                  |

### Factory context source

**State lives in** `public.factory_context_sources.(status, current_revision_id, sync_lease_id, sync_lease_expires_at, deleted_at)`, `public.factory_context_source_revisions.content_purged_at`. **Owners**: `register_factory_context_source`, `claim_factory_context_source_sync`, `settle_factory_context_source_sync`, `delete_factory_context_source`, `internal.purge_factory_retained_context`; `context-sources/route.ts`.

| From        | Event / function                            | To                                                   | Guard                                                          |
| ----------- | ------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------- |
| none        | Register                                    | pending                                              | One live source per repository and path; same input returns it |
| not deleted | Claim                                       | same, 60 s lease                                     | Manager; no live lease (`PT409`)                               |
| not deleted | Claim without access                        | access_revoked                                       | Lease cleared                                                  |
| leased      | Settle `synced`                             | synced                                               | Lease matches and is live; access rechecked                    |
| leased      | Settle `synced` with a purged body          | stale, unavailable                                   |                                                                |
| leased      | Settle `unavailable`                        | stale with a current revision, otherwise unavailable |                                                                |
| leased      | Settle `upstream_deleted`, `access_revoked` | same                                                 | Current revision cleared                                       |
| any         | Delete                                      | deleted                                              | Terminal; bodies erased                                        |

**Invariants**: 1. `synced` and `stale` exactly when a current revision exists (CHECK); 2. a deleted source has no lease (CHECK); 3. a body is present or has a purge time (CHECK); 4. retention never erases the current revision (workspace lock shared with settle). An expired lease can be taken over, and its old holder gets `PT409`.

### Factory memory

**State lives in** `public.factory_memories.(current_revision_id, current_approval_id, pending_revision_id, forgotten_at)`, `public.factory_memory_revisions.expires_at`, presence in `public.factory_memory_revision_bodies`, `internal.factory_run_memory_proposals`. **Owners**: `stage_factory_run_memory_proposal`, `propose_factory_memory`, `review_factory_memory`, `correct_factory_memory`, `forget_factory_memory`, `purge_expired_factory_memory_bodies`.

| From                 | Event / function            | To                              | Guard                                                                 |
| -------------------- | --------------------------- | ------------------------------- | --------------------------------------------------------------------- |
| none                 | Agent run stages a proposal | staged                          | Exact attempt; one per run                                            |
| staged               | Retention cutoff            | absent                          | The run has ended                                                     |
| staged               | Propose                     | pending                         | Artifact digest matches; one memory per artifact; staged row consumed |
| pending              | Approve                     | current                         | Body present and unexpired                                            |
| pending              | Reject                      | rejected (no revision pointers) |                                                                       |
| any except forgotten | Correct                     | pending, no current revision    | New revision                                                          |
| any except forgotten | Forget                      | forgotten                       | Terminal; bodies deleted                                              |
| current, pending     | Revision expires            | same pointers, body purged      | Memory row lock                                                       |

**Invariants**: 1. every command compares both revision pointers under the row lock (`PT409`); 2. at most one pending revision; 3. each command records a review event. A second click gets `PT409`.

### GitHub refresh deduplication

**State lives in** row presence in `internal.github_pr_refresh_deliveries`, `public.github_pr_refresh_watermarks.revision`. **Owners**: `enqueue_github_pr_refresh_event`, `enqueue_due_github_pr_refreshes`. A delivery id is seen once and purged after 7 days; a late redelivery only schedules another read. The repository watermark increases when an event matches more than 100 sessions, which marks their earlier observations as outdated. The refresh queue belongs to pull request verification.

### GitHub App install flow

**State lives in** `public.github_install_flows.(phase, installation_id, expires_at)`, keyed by a hash of the OAuth state. Install flows go `install` → `authorize`. A link flow starts at `authorize` when the installation is known; a `pick` flow is deleted when consumed, and a `choose` flow, created with the installations it offers, moves to `authorize`. **Invariants**: the phase matches the flow kind and whether an installation is known (CHECK); a state is single-use and expires. The flow is owned by the GitHub installation domain.

### Browser state

| Machine                        | State lives in                                                                        | States and transitions                                                                                                                               | Enforcement                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Automation editor              | `automation-editor.tsx` `snapshot`, `action`, `feedback`, `createAttempt`, `inFlight` | idle → `saving`, `publishing` or `loading` → success, `error`, `conflict`, `unconfirmed`                                                             | `inFlight` ref; draft id CAS. A create keeps its id across retries. A conflict blocks saving until the latest draft is merged |
| Automation leave guard         | `automation-draft-navigation.tsx`                                                     | clean ⇄ dirty → confirm → left or stayed                                                                                                             | Code only                                                                                                                     |
| Admission control              | `automation-admission-panel.tsx`                                                      | idle → pending → idle                                                                                                                                | `busy` ref; the highest generation wins                                                                                       |
| Linear intake and update rules | `linear-policies.tsx`                                                                 | loading → ready → saving → ready or error                                                                                                            | Expected revision from the last save                                                                                          |
| Delivery history               | `history.tsx`                                                                         | loading → ready → retrying or loading more                                                                                                           | Aborted requests are ignored; a 409 reloads                                                                                   |
| Connector resources            | `resources.tsx`, `setup.tsx`, `slack-access.tsx`                                      | loading → ready ⇄ refreshing                                                                                                                         | Aborted requests are ignored; server CAS                                                                                      |
| Linear routing editors         | `linear-routing-editor.tsx`, `factory-linear-stage-routing.tsx`                       | clean ⇄ edited → saving → clean, or edited with an error; stage routing needs a reload after the published pipeline changed, until a reload succeeds | Published factory revision for stage routing, so the last of two saves against it wins; none for status mappings              |

### Tables and symbols without a state machine

- `internal.factory_automation_revisions`, `public.factory_connector_mapping_revisions`, `public.delivery_policy_revisions`: immutable revisions. `public.delivery_policies` holds the current pointer and belongs to delivery policy.
- `internal.factory_outbound_events`, `internal.factory_monitoring_signals`, `internal.factory_delivery_command_receipts`, `public.factory_memory_review_events`: append-only records.
- `internal.factory_canonical_pull_request_merge_observations`, `internal.factory_canonical_pull_request_merge_receipts`, `internal.factory_canonical_pull_request_merge_runs`: append-only evidence.
- `internal.factory_deployments`: deployment identity. `internal.factory_deployment_included_commits`: append-only list.
- `internal.linear_issue_discovery_receipts`, `internal.linear_issue_discovery_failures`: admission receipt and latest failure. `internal.linear_issue_discovery_permits`: transaction-scoped.
- `internal.github_connector_pr_issue_ids`: identity map. `internal.github_connector_comment_deliveries`: receipts.
- `internal.linear_connector_notice_targets`: immutable send conditions.
- `internal.factory_event_live_credentials`: view of live credentials.
- `internal.factory_current_deployment_observations`: view of the highest revision per deployment. `internal.current_factory_linked_deployment_deliveries`: view of current successful deployments joined to exactly one current canonical merge of the same commit. `internal.current_factory_revert_relationships`: view of the latest revision per relationship.
- `internal.factory_request_attribution`: immutable source (`browser`, `api` or `mcp`) of the command that created a session, written once per session from its first creation receipt (trigger `internal.capture_factory_request_attribution`).
- `internal.factory_workflow_repository_delivery_intents`, `internal.factory_workflow_repository_delivery_state`, `internal.factory_workflow_repository_delivery_targets`, `internal.factory_workflow_node_occurrences`: owned by the workflow domain.
- `internal.factory_automation_admission_permits`, `internal.factory_monitoring_admission_permits`: transaction-scoped.
- `src/lib/factory-automations/{cron,schedule}.ts`, `src/lib/linear/state-spans.ts`, `src/lib/linear-routing/contracts.ts`: pure calculations.

## Benchmarks, evaluations, scorers, diagnosis, improvements and projections

Manager commands in this section start with `internal.assert_factory_manager`, which ends holding the `public.factories` row `FOR UPDATE`. Two manager commands in one factory are therefore serialized. Commands on evaluation lanes, judge profiles and model prices need a workspace manager instead and do not take the factory lock. `internal.assert_factory_accepts_work` raises `P0011` for an archived factory. A failed compare-and-set (CAS) raises `PT409`.

### Evaluation job

**State lives in** `public.factory_evaluation_jobs.status`, `available_at`, `finished_at`, `attempt_count`, `benchmark_deferral_count`. **Owners**: `internal.admit_factory_evaluation_job`, `request_factory_scorer_reevaluation`, `internal.reconcile_factory_benchmark_evaluations`, `internal.claim_factory_evaluation_job`, the finish and cancel RPCs, `maintain_factory_evaluation_queue`.

**States**: `queued` (`available_at` set), `claimed` (one live attempt), `succeeded`, `failed`, `canceled` (terminal; `finished_at` set).

| From                | Event / function                                                                         | To          | Guard                                                                                                            |
| ------------------- | ---------------------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------- |
| none                | sample trigger or queue maintenance: `internal.admit_factory_evaluation_job`             | `queued`    | Scorer row `FOR SHARE`; a paused scorer records `public.factory_scorer_admission_skips` instead                  |
| none                | `request_factory_scorer_reevaluation`                                                    | `queued`    | Manager; `PT409` when paused, `PT422` when evidence is unavailable                                               |
| none                | `reconcile_factory_benchmark_evaluations`                                                | `queued`    | `SKIP LOCKED`; one per trial and scorer revision                                                                 |
| `queued`            | `claim_factory_judge_job`                                                                | `claimed`   | Due; lane not paused and below `max_concurrent`; profile usable; scorer not paused; benchmark schedule claimable |
| `claimed`           | attempt settles `succeeded`                                                              | `succeeded` | Live lease                                                                                                       |
| `claimed`           | attempt settles `retryable_failure` or `lease_expired`                                   | `queued`    | `attempt_count < attempt_limit`; backoff `min(60, 5 * 2^(n-1))` s                                                |
| `claimed`           | attempt settles `permanent_failure`, or the limit is reached                             | `failed`    |                                                                                                                  |
| `claimed`           | benchmark deferral (`schedule_paused`, `evaluation_budget_wait`)                         | `queued`    | Uses no attempt; `internal.factory_benchmark_evaluation_blocks` records the reason                               |
| `queued`, `claimed` | `cancel_factory_evaluation_job`                                                          | `canceled`  | Manager; benchmark jobs answer `P0002`                                                                           |
| `queued`, `claimed` | `internal.cancel_factory_benchmark_evaluation_jobs`, or a block with `schedule_canceled` | `canceled`  | Schedule canceled                                                                                                |
| `queued`, `claimed` | block with `evaluation_budget_exhausted`                                                 | `failed`    |                                                                                                                  |

**Invariants**

1. Status agrees with `available_at`, `finished_at` and the attempt allowance (1 to 6): CHECK.
2. A terminal job and a job's identity do not change: trigger `internal.guard_factory_evaluation_job`.
3. One automatic job per (workspace, factory, run, scorer revision): partial unique index where `source_attempt_id` is null.
4. One re-evaluation per (`source_attempt_id`, `scorer_revision_id`), and one job per (`benchmark_trial_id`, `scorer_revision_id`): unique indexes.

**Retry, race and double-submit behaviour**: a repeated admission does nothing; a repeated re-evaluation returns the existing job. Claims lock workspace, factory, lane, then job with `SKIP LOCKED`. Canceling a terminal job leaves it unchanged.

### Evaluation attempt and judge invocation

**State lives in** `public.factory_evaluation_attempts` (`lease_id`, `lease_expires_at`, `settled_at`, `outcome`) and `public.factory_judge_invocations.status`. **Owners**: claim, `prepare_factory_judge_invocation`, `begin_factory_judge_invocation`, `finish_factory_judge_invocation`, maintenance; `src/lib/factory-evaluations/judge-worker.ts`.

**States**: attempt: live (`settled_at` null, 90 s lease), then settled with `succeeded`, `retryable_failure`, `permanent_failure`, `lease_expired` or `canceled`. Invocation: absent (provider not called), `started`, then `completed`, `missing_evidence`, `unsupported_evidence`, `evidence_unavailable`, `profile_unavailable`, `invalid_output`, `provider_unavailable`, `timeout`, `canceled` or `lease_expired`.

| From      | Event / function                    | To                                   | Guard                                                         |
| --------- | ----------------------------------- | ------------------------------------ | ------------------------------------------------------------- |
| none      | claim                               | live attempt                         | Job `queued`; unique unsettled attempt per job                |
| absent    | `begin_factory_judge_invocation`    | `started`                            | Live lease; benchmark budget reserved in the same transaction |
| absent    | finish with a preflight failure     | terminal invocation                  | Live lease                                                    |
| `started` | `finish_factory_judge_invocation`   | terminal invocation, attempt settled | Job then attempt `FOR UPDATE`, live lease                     |
| live      | `maintain_factory_evaluation_queue` | `lease_expired`                      | Lease elapsed; a trigger closes a `started` invocation        |
| live      | job canceled                        | `canceled`                           | A trigger closes a `started` invocation                       |

**Invariants**

1. At most one unsettled attempt per job; attempt numbers and lease IDs are unique: unique indexes.
2. A settled attempt is immutable: trigger.
3. One immutable `public.factory_evaluation_receipts` row per settled attempt: primary key, written by the finish wrapper or by trigger `internal.record_factory_evaluation_terminal_fallback`.
4. One provider call per attempt: `public.factory_judge_invocations` primary key on `attempt_id`.

`completed`, `missing_evidence` and `unsupported_evidence` settle the attempt as `succeeded`. `evidence_unavailable`, `profile_unavailable`, `provider_unavailable` and `timeout` are retryable; `invalid_output` is permanent.

**Retry, race and double-submit behaviour**: a second begin returns `already_started` and no credential. A finish after expiry or cancellation returns false. The worker leaves transport errors to lease expiry; the next attempt may call the provider again.

### Evaluation lane, judge profile and scorer pause

**State lives in** `public.factory_evaluation_lanes` (`paused`, `max_concurrent`, `revision`), `public.factory_judge_profile_revisions` with head `internal.factory_judge_credential_heads`, and `public.factory_scorer_pauses` (`paused`, `revision`).

| From                              | Event / function  | To              | Guard                                                                                     |
| --------------------------------- | ----------------- | --------------- | ----------------------------------------------------------------------------------------- |
| any lane revision                 | save lane         | next revision   | Workspace manager; revision CAS; `max_concurrent` 1 to 16                                 |
| unconfigured, configured, revoked | configure profile | configured      | Workspace manager; revision CAS; upserts the credential head                              |
| configured                        | revoke profile    | revoked         | Workspace manager; revision CAS; deletes the head and appends a disabled revision         |
| active scorer, paused scorer      | set pause         | the other state | Revision CAS under the scorer row lock; appends `public.factory_scorer_pause_transitions` |

**Invariants**: profile revisions and pause transitions are append-only (trigger). A paused scorer admits and claims no work (lock and recheck in the RPCs).
**Retry, race and double-submit behaviour**: a stale revision gets `PT409`. Setting the current pause value again is a no-op, and revoking a revoked profile returns it unchanged. Pausing does not stop a judge call that has already begun.

### Evaluation admission backfill

**State lives in** `internal.factory_evaluation_admission_progress` (one row: cursor, `completed`). It moves from in progress to completed, one page per maintenance pass. Admission uniqueness makes a repeated page harmless.

### Benchmark schedule

**State lives in** `public.factory_benchmark_schedules.state`, `admission_issue`, `last_reconciled_at`. **Owners**: `configure_factory_benchmark_schedule`, `configure_factory_benchmark_live_schedule`, `control_factory_benchmark_schedule`, `reconcile_factory_benchmark_schedules`.

**States**: `active`, `paused`, `canceled` (terminal). `admission_issue` is null, `pinned-input-unavailable` or `trial-identity-conflict`. No stored state means "all trials finished"; that is derived.

| From               | Event / function                                                                 | To                              | Guard                                                                                                |
| ------------------ | -------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| none               | configure                                                                        | `active`                        | Manager; identical configuration replays, another gets `PT409`                                       |
| `active`           | `control(pause)`                                                                 | `paused`                        | Factory, then schedule `FOR UPDATE`                                                                  |
| `paused`           | `control(resume)`                                                                | `active`                        | Sets the actor and clears `admission_issue`                                                          |
| `active`, `paused` | `control(cancel)`                                                                | `canceled`                      | Cancels queued and running trials in the same transaction                                            |
| `active`           | reconcile, frozen input, authority or manager no longer valid, or trial ID taken | `active`, `admission_issue` set | No trial in that pass; the next pass checks again                                                    |
| `active`           | reconcile                                                                        | `active`                        | Global advisory try-lock; at most one new trial per schedule and pass, within budget and concurrency |

**Invariants**

1. One schedule per (workspace, factory, experiment): primary key.
2. A canceled schedule never resumes: RPC check under lock.
3. Each reservation in `public.factory_benchmark_schedule_trials` and `public.factory_benchmark_schedule_evaluations` is accounted once: guarded update in `internal.refresh_factory_benchmark_schedule_costs`. An unavailable cost keeps the full reserve.

**Retry, race and double-submit behaviour**: a second reconciler returns without work. On a canceled schedule, pause and resume get `PT409` and a repeated cancel is accepted.

### Benchmark trial

**State lives in** `public.factory_benchmark_trials.status`, `attempt_count`, `deadline_at`, `failure_code`, with its `public.agent_jobs` and `public.agent_runs` rows. **Owners**: `internal.start_factory_benchmark_trial`, the finish, fail and cancel RPCs, `fail_deadline_session_job_attempt`, trigger `internal.record_factory_benchmark_job_terminal`; `trial-runner.ts` and `qualified-trial.ts`.

**States**: `queued`, `running` (deadline at most the frozen timeout away), `success`, `error`, `canceled`.

| From                | Event / function                                                        | To                    | Guard                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none                | schedule reconcile or manual trial creation                             | `queued`              | Advisory lock on the trial ID; a trial of a frozen experiment is created only by its schedule (`PT409`)                                                     |
| `queued`            | `start_factory_benchmark_trial`                                         | `running`             | Exact job and attempt; a mismatch returns null and the worker reports `idle`. Live trials need the workerd runtime, a live dispatch and a usable connection |
| `queued`            | start with no execution budget or time left                             | `error`               | Job and trial end together                                                                                                                                  |
| `running`           | `finish_factory_benchmark_trial`, `finish_factory_benchmark_live_trial` | `success`             | Exact trial, job, run and attempt; before the deadline; live trials need the inference receipt                                                              |
| `running`           | `fail_factory_benchmark_trial`                                          | `error`               | Exact attempt                                                                                                                                               |
| `queued`, `running` | terminal `public.agent_jobs` update                                     | `error` or `canceled` | Trigger; `attempt_lost`, `deadline_elapsed` or canceled                                                                                                     |
| `queued`, `running` | `cancel_factory_benchmark_trial`, schedule cancel                       | `canceled`            | Manager                                                                                                                                                     |

**Invariants**

1. A trial has one attempt; a failed trial is never requeued: the trigger turns a job requeue into an error.
2. Trial, job and run end together: one transaction, lock order session, job, run, trial.
3. `public.factory_benchmark_trial_results` and `internal.factory_benchmark_trial_diffs` are immutable: triggers.

The deadline is the earliest of the frozen timeout (180 s for a trial outside an experiment, up to 30 minutes otherwise), the dispatch deadline and the remaining execution budget. The runners stop at that deadline, and trial evidence reports the time it gave the run. Stall recovery waits that long too, and at least 180 s, because a trial reports no activity while its agent runs and is never retried.

**Retry, race and double-submit behaviour**: finishing again with the same result digest, or failing again with the same code, returns true; any other late finish returns false. A lost finish response leaves the staged upload to the storage cleanup obligation.

### Live sandbox binding

**State lives in** `internal.factory_benchmark_live_sandbox_bindings`.
**States**: armed (nonce hash, at most 30 s), consumed (signed sandbox ID stored), ready (`ready_at`), closed (`closed_at`).

| From     | Event / function                             | To       | Guard                                       |
| -------- | -------------------------------------------- | -------- | ------------------------------------------- |
| none     | `arm_factory_benchmark_live_sandbox_binding` | armed    | Running trial, exact attempt                |
| armed    | relay bind request                           | consumed | Matching, unexpired nonce; single use       |
| consumed | `enable_factory_benchmark_live_inference`    | ready    | Same signed sandbox ID                      |
| ready    | `close_factory_benchmark_live_inference`     | closed   | Exact attempt; writes the inference receipt |

**Invariants**: one binding per trial; a nonce is consumed once (CAS in the RPC). A binding that never became ready keeps its state and stops working when the trial leaves `running`. **Retry, race and double-submit behaviour**: a repeated close returns the receipt; the runner reads the binding from the database after the probe, so a lost probe response is harmless. The nonce is never sent twice.

### Benchmark inference request and connection

**State lives in** `internal.factory_benchmark_inference_requests.status`, `internal.factory_benchmark_inference_receipts`, `internal.factory_benchmark_inference_connections.revoked_at`. **Owners**: `begin_factory_benchmark_inference_request`, `finish_factory_benchmark_inference_request`, `record_factory_benchmark_inference_model_conflict`; `inference-relay.ts`, `inference-relay-scope.ts`.
**States**: request: `started`, then `completed`, `failed` or `unavailable`. Connection: active, revoked.

| From              | Event / function                             | To                                   | Guard                                                                                                         |
| ----------------- | -------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| none              | `begin_factory_benchmark_inference_request`  | `started`                            | Binding ready; at most 40 per trial                                                                           |
| `started`         | `finish_factory_benchmark_inference_request` | `completed`, `failed`, `unavailable` | Exact request; `completed` is stored as `unavailable` when the binding, connection or trial is no longer open |
| `started`         | close inference                              | `unavailable`                        | Trial closing                                                                                                 |
| `unavailable`     | late usage or model identity                 | same status, evidence filled         | Once                                                                                                          |
| active connection | configure another                            | revoked, the new one active          | Manager                                                                                                       |
| active connection | revoke                                       | revoked                              | Manager; names the connection revision                                                                        |

**Invariants**: one receipt per trial (unique `trial_id`); one active connection per workspace, factory and provider (partial unique index). **Retry, race and double-submit behaviour**: the relay settles each authorized request once through a memoized promise. It polls once per second whether the trial is still open and gives up after 280 s.

### Benchmark tasks and suites

**State lives in** `public.factory_benchmark_tasks`, `public.factory_benchmark_task_revisions`, `public.factory_benchmark_suites`, `public.factory_benchmark_suite_revisions`, `public.factory_benchmark_suite_members`. **Owners**: `create_factory_benchmark_task`, `save_factory_benchmark_task_revision`, `curate_factory_benchmark_suite`, `save_factory_benchmark_suite_revision`, `capture_factory_benchmark_run`.
**States**: absent, then revision _n_. The latest revision is current; earlier ones stay frozen.

| From      | Event / function               | To                    | Guard                                                           |
| --------- | ------------------------------ | --------------------- | --------------------------------------------------------------- |
| absent    | capture a task                 | revision 1            | Manager; finished production run; one task per source run       |
| absent    | create a task                  | revision 1            | Manager; production run of the factory; one task per source run |
| absent    | save a suite without `suiteId` | new suite, revision 1 | Manager; client-supplied `newSuiteId` (`p_new_suite_id`)        |
| absent    | capture into a new suite       | new suite, revision 1 | Client-supplied suite ID                                        |
| suite _n_ | capture into an existing suite | suite _n_ + 1         | Expected suite and task revisions are the latest                |
| _n_       | save                           | _n_ + 1               | `expected_revision_id` is the latest, else `PT409`              |

**Invariants**

1. Revisions and members are immutable: triggers.
2. Revision numbers are unique per task and per suite; a task appears once per suite revision: unique indexes.
3. A tag selection saves exactly the previewed members (`PT412`); an empty suite needs consent (`PT428`): RPC checks.

**Retry, race and double-submit behaviour**: a capture retried after commit returns the pinned revision with `added: false`. A repeated edit gets `PT409`. Saving a new suite again with the same `newSuiteId` and the same name, purpose, tags and members or preview returns revision 1; the check runs under the factory lock, before the `PT412` and `PT428` checks. The same ID with other input gets `PT409`, and an ID together with an existing suite gets `22023`. The new-suite form keeps one `newSuiteId` for every save while it is open. A call without the ID creates a new suite each time.

### Benchmark experiment and comparison export

**State lives in** `public.factory_benchmark_experiments` and its candidates, trials and dimensions; `internal.factory_benchmark_comparison_exports`.
**States**: experiment: absent, frozen (immutable). Export: active (24 h), expired, deleted.

| From    | Event / function     | To      | Guard                                        |
| ------- | -------------------- | ------- | -------------------------------------------- |
| absent  | freeze experiment    | frozen  | Client experiment ID                         |
| absent  | create export        | active  | Advisory lock; quota (`PT429`)               |
| active  | 24 h elapse          | expired | Derived from `expires_at`; reads get `PT410` |
| expired | next export creation | deleted | At most 10 rows per call                     |

**Invariants**: one export per (workspace, factory, requester, request ID): unique index. **Retry, race and double-submit behaviour**: the same ID with the same inputs returns the first snapshot; with other inputs it gets `PT409`.

### Replay policy and execution

**State lives in** `public.factory_benchmark_replay_policy_revisions`, `internal.factory_benchmark_replay_revocations`, `public.factory_benchmark_replay_executions`, `public.factory_benchmark_replay_operations`. A policy revision is usable until a revocation row exists; revocation is permanent. Revisions are appended with a revision CAS. Executions and operations are inserted once by ID, and an exact repeat returns the recorded row.

### Diagnosis

**State lives in** `internal.factory_diagnoses` (`status`, `attempt_id`, `lease_id`, `lease_expires_at`, `deadline_at`). **Owners**: the request, claim, prepare, begin, finish and cancel RPCs; `src/lib/factory-diagnosis/`.
**States**: `queued` (expires after 10 min), `claimed` (90 s lease), `running`, then `completed`, `invalid_result`, `provider_unavailable`, `timeout`, `budget_exhausted`, `canceled`, `lease_expired`, `authorization_revoked` or `evidence_unavailable`.

| From                           | Event / function                          | To                                                                                                       | Guard                                                          |
| ------------------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| none                           | request                                   | `queued`                                                                                                 | Manager; no pending diagnosis for the cohort                   |
| `queued`                       | claim                                     | `claimed`                                                                                                | Global advisory try-lock; no active diagnosis in the workspace |
| `claimed`                      | prepare or begin, access or evidence gone | `authorization_revoked`, `evidence_unavailable`                                                          | Exact attempt and lease                                        |
| `claimed`                      | begin                                     | `running`                                                                                                | Exact attempt and lease; `deadline_at` within the lease        |
| `running`                      | finish                                    | terminal; authorization, evidence, deadline, budget and result are rechecked and can replace `completed` | Exact attempt and lease                                        |
| `queued`, `claimed`, `running` | cancel                                    | `canceled`                                                                                               | Manager                                                        |
| `queued`, `claimed`, `running` | sweep in claim (at most 32)               | `timeout`                                                                                                | Queue time or `deadline_at` elapsed                            |
| `claimed`, `running`           | the same sweep                            | `lease_expired`                                                                                          | Lease elapsed otherwise                                        |

**Invariants**: one pending diagnosis per cohort and one active per workspace (partial unique indexes); terminal rows and identity are immutable (trigger). There is no automatic retry.
**Retry, race and double-submit behaviour**: the request ID is unique per factory, and the page reuses it after a network error or 5xx. A worker without the current lease gets null or false.

### Failure cohort and review

**State lives in** `internal.factory_failure_cohorts`, `internal.factory_failure_cohort_members`, `internal.factory_failure_cohort_reviews` (`revision`, `disposition`), `internal.factory_failure_cohort_inbox`, `internal.factory_failure_cohort_backfill`.
**States**: review: open (no terminal review), `dismissed`, `split`. Inbox row: present means pending. Backfill: in progress, completed.

| From                 | Event / function                           | To                              | Guard                                                                                                                                            |
| -------------------- | ------------------------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| backfill in progress | cohort processor, one page per source kind | in progress or completed        | The same lock                                                                                                                                    |
| inbox pending        | cohort processor                           | member added, inbox row deleted | Backfill row `FOR UPDATE SKIP LOCKED` serializes processors                                                                                      |
| open                 | label                                      | open, next revision             | Revision CAS                                                                                                                                     |
| open                 | dismiss                                    | `dismissed`                     | Revision CAS                                                                                                                                     |
| open                 | split                                      | `split`                         | Revision CAS and membership digest; freezes `internal.factory_failure_cohort_partitions` and `internal.factory_failure_cohort_partition_members` |

**Invariants**: cohort identity is immutable and members are append-only (trigger, unique `NULLS NOT DISTINCT`); one inbox row per source. **Retry, race and double-submit behaviour**: a review request ID replays with the same actor and digest and gets `PT409` otherwise. `dismissed` and `split` refuse every further action with `PT409`. New members can join a reviewed cohort; a split keeps its frozen partitions.

### Improvement proposal and review

**State lives in** `internal.factory_improvement_proposals`, `internal.factory_improvement_proposal_revisions`, `internal.factory_improvement_review_events`.
**States**: revision: `compiled` (candidate) or `invalid` (diagnostics). Disposition, from the latest non-comment event: `open`, `investigate`, `revise`, `dismissed` (terminal for the revision).

| From                            | Event / function       | To                     | Guard                                                      |
| ------------------------------- | ---------------------- | ---------------------- | ---------------------------------------------------------- |
| none, _n_                       | save proposal revision | _n_ + 1, `open`        | `previous_revision_id` CAS; request ID                     |
| `open`, `investigate`, `revise` | review event           | the chosen disposition | Latest proposal revision; expected version CAS; request ID |
| `open`, `investigate`, `revise` | comment                | unchanged              | Latest proposal revision; expected version CAS; request ID |

**Invariants**: revisions and events are append-only (trigger); a revision has a candidate or diagnostics, never both (CHECK); event versions are unique. **Retry, race and double-submit behaviour**: an exact request ID replays. The form keeps the pending command in `sessionStorage` and resends the same one.

### Improvement publication

**State lives in** `internal.factory_improvement_publications` (`claim_id`, `lease_until`, base and head pins, `creation_claim_id`, pull request); one target per factory in `internal.factory_improvement_publication_targets`. `src/lib/factory-proposals/publication-server.ts`, `publication-github.ts`.
**States**: created, claimed (2 min lease), base frozen, head pinned, creation armed, published.

| From                        | Event / function    | To                          | Guard                                                                                                                                                                                                                 |
| --------------------------- | ------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| created, released or lapsed | claim               | claimed                     | Returns `busy` under another live claim, `published` when done. Needs the latest revision, the current base, no dismissal and a current qualification, which is not checked once creation is armed (`PT409`, `PT422`) |
| claimed                     | release             | released                    | Claim                                                                                                                                                                                                                 |
| claimed                     | freeze base         | base frozen                 | Claim; qualification rechecked                                                                                                                                                                                        |
| base frozen                 | pin head            | head pinned                 | Claim; qualification rechecked; the head has one parent, the base                                                                                                                                                     |
| head pinned                 | arm creation        | creation armed              | Claim; qualification rechecked                                                                                                                                                                                        |
| creation armed              | reset               | head pinned, claim released | Only the claim that armed it                                                                                                                                                                                          |
| creation armed              | record pull request | published                   | Claim; verified number, base and head                                                                                                                                                                                 |

**Invariants**: base, head and pull request are recorded once (trigger). An armed creation whose response is unknown stays armed; later claims look for the pull request instead of creating another.
**Retry, race and double-submit behaviour**: the review branch is create-only at the pinned commit, so a repeated ref creation is confirmed by reading it.

### Improvement validation and adoption

**State lives in** `internal.factory_improvement_validations`, `internal.factory_improvement_adoptions`.
**States**: validation: absent, frozen; `qualified`, `failed`, `inconclusive` and `stale` are derived on read. Adoption: absent, adopted.

| From   | Event / function | To      | Guard                                                                                                                                                  |
| ------ | ---------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| absent | start validation | frozen  | Manager; creates two experiments and two schedules in the same transaction                                                                             |
| absent | adopt            | adopted | Human owner or admin; qualified validation; merged and approved pull request with proof at most 2 min old; definition-head CAS; no live routing canary |

**Invariants**: one validation and one adoption per proposal revision (unique); adoption appends the definition activation, and the routing activation when needed, atomically under the workspace advisory lock. **Retry, race and double-submit behaviour**: an exact repeat returns the receipt (`replay: true`); a different one gets `PT409`.

### Flow projection

**State lives in** `internal.factory_flow_projection_controls`, `internal.factory_flow_projection_dirty_sessions`, `internal.factory_outcome_projection_watermarks.status`. **Owners**: `control_factory_flow_projection`, `process_factory_flow_projection`, trigger `internal.queue_factory_flow_session`, `enqueue_factory_flow_rebuild`.
**States**: control: healthy, paused (`paused_at`), failed (`failed_at`, `failed_attempts`, `retry_after`). Rebuild: idle, queued, building (enumerating sessions), completed. Session: clean, dirty (row present). Watermark: `building`, `ready`, `failed`.

| From                    | Event / function                 | To                | Guard                                                                           |
| ----------------------- | -------------------------------- | ----------------- | ------------------------------------------------------------------------------- |
| healthy, failed         | pause                            | paused            | Manager; per-factory advisory lock                                              |
| paused                  | resume                           | healthy or failed | Same lock                                                                       |
| rebuild idle, completed | rebuild                          | rebuild queued    | No-op while a rebuild is unfinished; clears `retry_after`                       |
| rebuild queued          | process                          | building          | Cursor `rebuild_after_session_id`                                               |
| building                | last page enumerated and drained | completed         | `rebuild_enumerated_at` set                                                     |
| session clean           | outcome observation inserted     | dirty             | Trigger                                                                         |
| session dirty           | process                          | clean             | `FOR UPDATE SKIP LOCKED`; projection and delete in one transaction              |
| healthy                 | batch fails                      | failed            | Batch rolled back; backoff 5 s doubling to 900 s; `failed_attempts` stops at 30 |
| failed                  | later batch succeeds             | healthy           | `retry_after` elapsed                                                           |

**Invariants**: `failed_at` is null exactly when `failed_attempts` is 0; `retry_after` follows `failed_at`; rebuild completion follows enumeration (CHECKs). One processor per factory (advisory try-lock).
**Retry, race and double-submit behaviour**: an observation committed during projection leaves or recreates the dirty row, so the session is projected again. `enqueue_factory_flow_rebuild` marks one page of sessions dirty for a manager and leaves the control row unchanged.

### Scorer revisions, sampling and calibration

**State lives in** `public.factory_scorers`, `public.factory_scorer_revisions`, `public.factory_scorer_sampling_policies`, `public.factory_scorer_sample_receipts.outcome`, `internal.factory_scorer_sampling_cursor`, `public.factory_scorer_calibration_revisions`, `public.factory_scorer_adjudications`.
**States**: scorer, policy and calibration set: revision _n_. Run under a policy: undecided, then `sampled`, `not_sampled` or `excluded` (final).

| From      | Event / function                     | To            | Guard                                                                          |
| --------- | ------------------------------------ | ------------- | ------------------------------------------------------------------------------ |
| _n_       | save revision, policy or calibration | _n_ + 1       | Revision CAS; scorer row lock, or scorer revision row lock for a policy        |
| undecided | sampling pass or backfill            | final outcome | Observation below the transaction horizon; cursor row `FOR UPDATE SKIP LOCKED` |
| absent    | save adjudication                    | recorded      | Authorized stage reviewer; client ID                                           |

**Invariants**: one sample receipt per (policy, run); scorer slug unique per factory; revisions and adjudications append-only. **Retry, race and double-submit behaviour**: a losing sampler returns the winner's receipt. An exact adjudication or last-calibration repeat returns the saved row; a different one gets `PT409`.

### Routing activation, canary and rollback

**State lives in** `public.factory_routing_activations`, `public.factory_routing_canaries`, `public.factory_routing_rollbacks`, `internal.factory_routing_canary_alert_state`, `public.factory_routing_canary_alerts`.
**States**: the highest activation number is the head. A canary is live while its activation is the head, and ended after any later activation. No column stores "ended".

| From                   | Event / function               | To                        | Guard                                                                                    |
| ---------------------- | ------------------------------ | ------------------------- | ---------------------------------------------------------------------------------------- |
| head _n_               | activate reviewed routing      | head _n_ + 1              | Workspace advisory lock; expected activation CAS                                         |
| head _n_, not a canary | start canary                   | head _n_ + 1, canary live | 1 to 9999 basis points; the baseline is _n_; the workflow differs only in `modelRouting` |
| canary live            | promote, activate or roll back | canary ended              | Same lock and CAS; a rollback targets an earlier activation that was not a canary        |
| canary live            | alert evaluation               | alert recorded            | At most every 5 min; `SKIP LOCKED`; rechecks the head                                    |

**Invariants**: activations are append-only and each names _n_ - 1; a baseline is never a canary (RPC check); one alert per (canary, metric) for `pass_rate`, `spend` and `wall_time` (unique).
**Retry, race and double-submit behaviour**: the second of two activations gets `PT409`. Alerts do not roll back on their own.

### Routing draft evidence

**State lives in** `public.factory_routing_draft_evidence`. Absent, then recorded; immutable. The request ID is unique for directly created drafts and compared by digest. `createRoutingDraft` reads the existing receipt before writing and again after a conflict. Triggers carry receipts to later drafts.

### Provider model catalog

**State lives in** `internal.provider_model_catalog_refreshes` and `internal.provider_model_catalog.delisted_at`. **Owners**: the claim RPC and `refresh_provider_model_catalog`; `src/worker/reconciliation.ts`, `cloudflare/index.ts`.
**States**: refresh: idle, leased (5 min). Model: listed, delisted, pruned (row deleted).

| From                  | Event / function                 | To                     | Guard                                                         |
| --------------------- | -------------------------------- | ---------------------- | ------------------------------------------------------------- |
| idle, or lease lapsed | claim                            | leased                 | 12 h after the last success and 15 min after the last attempt |
| leased                | `refresh_provider_model_catalog` | idle, success recorded | Matching live token, else `PT409`                             |
| listed                | refresh without the model        | delisted               | Skipped when the list has under half of the current models    |
| delisted              | refresh with the model           | listed                 |                                                               |
| delisted              | 30 days elapse                   | pruned                 | During a refresh                                              |

**Invariants**: one lease per provider (row lock, token). **Retry, race and double-submit behaviour**: a failed refresh lets its lease lapse; a late result is rejected.

### Model price

**State lives in** `public.benchmark_model_prices.revision` with history in `public.benchmark_model_price_revisions`. Each save moves revision _n_ to _n_ + 1 under an advisory lock and revision CAS. A stale save gets `PT409`; the page rereads the price after a lost response. History is immutable (trigger).

### Analytics export

**State lives in** `internal.factory_analytics_exports`. Active for 24 h, then expired (`expires_at`; reads return nothing), then deleted by `prune_factory_analytics_exports`. The request ID is unique per requester: the same filters replay the receipt, others get `PT409`, and repeating it after the expiry gets `PT410`. The quota of 100 live exports per factory and 10 per requester answers `PT429`. A per-factory advisory lock serializes creation.

### Revert relationship and coverage

**State lives in** `internal.factory_revert_relationship_revisions` (`revision`, `status`) and `internal.factory_revert_coverage.withdrawn_at`. **Owners**: `save_factory_revert_relationship`, `record_factory_revert_coverage`, `withdraw_factory_revert_coverage`.
**States**: relationship: `candidate`, `confirmed` (GitHub merge proof), `invalidated`; `stale` and `untrusted` are derived by `internal.factory_revert_link_state`. Coverage: active, withdrawn.

| From             | Event / function   | To            | Guard                                                    |
| ---------------- | ------------------ | ------------- | -------------------------------------------------------- |
| none, any status | save `candidate`   | `candidate`   | Original merge currently observed                        |
| none, any status | save `confirmed`   | `confirmed`   | Exact original observation; verified, later revert merge |
| any status       | save `invalidated` | `invalidated` | A previous revision exists; keeps its evidence           |
| none             | record coverage    | active        | At most 366 days, ending in the past                     |
| active           | withdraw coverage  | withdrawn     | Row `FOR UPDATE`                                         |

**Invariants**: revisions are unique per (original merge, revert pull request); a confirmed revision has a merge SHA and a candidate has none (CHECKs); only the withdrawal of coverage can change (trigger `internal.guard_factory_revert_history`).
**Retry, race and double-submit behaviour**: request IDs replay exact commands and reject others with `PT409`. The merge proof is not part of the comparison. The original merge row lock and `p_expected_revision` order decisions. A second withdrawal returns the first receipt.

### Tables and symbols without a state machine

| Table                                                                                                                                                                                         | Why                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `public.factory_benchmark_task_inputs`, `public.factory_benchmark_replay_fixture_revisions`, `internal.factory_benchmark_replay_policy_fixtures`                                              | Frozen inputs, inserted once                                                                                                   |
| `public.factory_benchmark_experiment_candidates`, `public.factory_benchmark_experiment_trials`, `public.factory_benchmark_evaluation_plans`, `public.factory_benchmark_evaluation_dimensions` | Frozen parts of an experiment                                                                                                  |
| `public.factory_benchmark_trial_results`, `internal.factory_benchmark_trial_diffs`, `internal.factory_benchmark_comparison_export_pages`                                                      | Immutable outputs                                                                                                              |
| `internal.factory_benchmark_evaluation_outputs`, `internal.factory_outcome_history_sources`                                                                                                   | Views                                                                                                                          |
| `internal.benchmark_inference_providers`, `internal.factory_workflow_foreman_model_denylist`                                                                                                  | Reference rows changed by migration                                                                                            |
| `public.factory_evaluation_receipts`, `public.factory_scorer_admission_skips`, `public.factory_scorer_pause_transitions`                                                                      | Append-only receipts                                                                                                           |
| `internal.factory_outcome_observations`                                                                                                                                                       | Append-only facts; a repeated source key is ignored                                                                            |
| `internal.factory_outcome_metric_revisions`, `internal.factory_outcome_capture_coverage`                                                                                                      | Metric definitions and capture start times                                                                                     |
| `internal.factory_flow_projection_sessions`, `internal.factory_flow_projection_segments`                                                                                                      | Projection output, replaced per session. `phase` is `queued`, `active`, `failed`, `blocked`, `review`, `delivery` or `unknown` |
| `public.session_factory_routing_overrides`, `public.session_factory_stage_routing_decisions`                                                                                                  | Immutable per-session routing records                                                                                          |
| `internal.factory_routing_canary_override_requests`                                                                                                                                           | Carries an override inside one transaction, keyed by transaction ID                                                            |
| `internal.factory_failure_cohort_targets`, `internal.current_factory_revert_relationships`                                                                                                    | Views over the latest rows                                                                                                     |

Related tables documented with their own domains: `public.workspace_linear_routing` and `public.factory_linear_stage_routing` (Linear), `internal.factory_workflow_branch_outcomes`, `internal.factory_workflow_join_outcomes` and `internal.factory_workflow_repair_dispatch_outcomes` (workflows).

## Auth, credentials, sandboxes, workspaces and governance

Error codes used below: `PT409`, `PT422` and `PT403` map to the HTTP status of the same number; `P0002` is not found; `42501` is forbidden; `P0010` means the workspace is being deleted or a sandbox cleanup is pending; `P0011` means the factory is archived or the sandbox connection revision changed; `23514` is a refused change.
`internal.assert_workspace_accepts_work` locks the `public.workspaces` row `FOR SHARE` and raises `P0010` once deletion is requested. Most inserts in this section pass through it.

### Email code sign-in

**State lives in** two httpOnly cookies, `wallie_email_code_address` and `wallie_email_retry_address` (`<uuid>:<email>`), each lasting 10 minutes, plus the Supabase session. **Owners**: `src/app/auth/{email,code,confirm,callback,signout}/route.ts`, `src/lib/auth-email-code-cookie.ts`.
**States**: `entry` (no address cookie); `code sent` (address cookie set); `send failed` (retry cookie set and matching `retry` query); `signed in`.

| From                                | Event / function                  | To                                                  | Guard                                                                                            |
| ----------------------------------- | --------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `entry`, `code sent`, `send failed` | `POST /auth/email`                | `code sent` (retry cookie cleared) or `send failed` | CAPTCHA token present; Supabase Auth verifies it and limits sends                                |
| `code sent`                         | `POST /auth/code`, code accepted  | `signed in`, address cookie cleared                 | six digits; address from the cookie, else from the form; Supabase verifies and consumes the code |
| `code sent`                         | `POST /auth/code`, code refused   | `code sent`, cookie renewed                         | none                                                                                             |
| any                                 | `/auth/confirm`, `/auth/callback` | `signed in`                                         | Supabase one-time token                                                                          |
| `signed in`                         | `/auth/signout`                   | `entry`                                             | none                                                                                             |

**Invariants**

1. A code or link signs in once. (Supabase Auth)
2. A retry form shows only the address whose UUID is in the URL. (code only)
3. The cookie or form supplies only the address to verify; Supabase must still accept the code for it. (code only)

**Retry, race and double-submit behaviour**: a second send replaces the first code. A second submit of a consumed code returns `email_code_failed`.

### Codex device sign-in

**State lives in** `public.codex_device_auth_flows.status`, `.expires_at`, `.sandbox_id`, `.sandbox_connection_revision`. **Owners**: `src/lib/codex/device-auth.ts`, `/auth/codex`, `/auth/callback/codex`, `begin_codex_device_auth_flow` (a flow without a workspace connection is inserted directly).
**States**: `starting` (`sandbox_id = provisioning:<flow id>` until a sandbox is recorded); `prompted` (code shown); `authenticated` (the only state that can hold `encrypted_auth_json`); `canceled`; `error`; `expired`. The flow lives 10 minutes.

| From                   | Event / function                               | To                                                             | Guard                                                                        |
| ---------------------- | ---------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| none                   | `begin_codex_device_auth_flow`                 | `starting`                                                     | workspace advisory lock; no connection mutation; connection revision matches |
| `starting`             | device code read                               | `prompted`                                                     | CAS on id, user and status                                                   |
| `starting`, `prompted` | login process exits 0 with auth JSON           | `authenticated`, sandbox stopped                               | same CAS; accepted even after `expires_at`                                   |
| `starting`, `prompted` | nonzero exit, missing auth or exception        | `error`, sandbox stopped                                       | same CAS                                                                     |
| `starting`, `prompted` | `expires_at` passed                            | `expired`, sandbox stopped                                     | same CAS                                                                     |
| `starting`, `prompted` | `DELETE` callback, or a new start              | `canceled`, sandbox stopped                                    | same CAS                                                                     |
| `authenticated`        | read after `expires_at`                        | `expired`, auth JSON cleared, sandbox stopped                  | same CAS                                                                     |
| `authenticated`        | callback saves `public.user_codex_credentials` | row deleted; kept without auth JSON if the sandbox stop failed | none                                                                         |

**Invariants**

1. Auth JSON exists only in `authenticated`. (CHECK)
2. A terminal flow never changes status. (code only: status CAS; a zero-row update re-reads)
3. A live flow blocks changes to its sandbox connection. (`begin_sandbox_connection_mutation`, `set_active_sandbox_provider`)
4. No flow starts in a workspace being deleted. (trigger `codex_auth_workspace_admission`)
5. At most one live flow per user. (code only: a start cancels earlier flows; there is no unique index)

**Retry, race and double-submit behaviour**: a repeated start returns an already authenticated flow. Cancel loses to authentication and returns `false`. Two polls that both see success save the same credential, then both delete the row. The reaper stops a sandbox whose process died.

### Codex credential

**State lives in** `public.user_codex_credentials`: `credential_generation`, `credential_version`, `auth_reconnect_required`. **Owners**: `src/lib/codex/tokens.ts`, `src/lib/agent-runner/codex.ts`, `src/app/api/codex/connection/route.ts`, `persist_codex_auth_json`, `mark_codex_auth_reconnect_required`.
**States**: `absent`; `connected` (`auth_reconnect_required` false); `reconnect required`.

| From        | Event / function                               | To                                     | Guard                                                               |
| ----------- | ---------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------- |
| any         | new sign-in or saved key                       | `connected`, new generation, version 1 | signed-in user                                                      |
| `connected` | `persist_codex_auth_json` after a run          | `connected`, version + 1               | same generation, and the version matches or `last_refresh` is newer |
| `connected` | `mark_codex_auth_reconnect_required`           | `reconnect required`                   | same generation and version                                         |
| present     | `DELETE` with `If-Match: "generation.version"` | `absent`                               | 428 without the header, 412 on mismatch                             |

**Invariants**

1. A run can never overwrite a credential connected after it started. (generation CAS in RPC)
2. An auth failure from an older token cannot flag a newer one. (generation and version CAS in RPC)
3. Version increases with every change in a generation. (trigger `user_codex_credentials_bump_version`)

**Retry, race and double-submit behaviour**: parallel runs start from the same token; the one with the newest `last_refresh` wins. The loser's write returns no row and is ignored. A run cut short by its budget, deadline or a cancellation also saves its refreshed sign-in, best effort within 5 seconds, unless the CLI already reported an authentication failure (`saveInterruptedChatGptAuth`). `persist_codex_auth_json` applies only to `chatgpt_auth_json` credentials.

### Cursor sign-in

**State lives in** `public.cursor_auth_flows`: `status`, `claimed_by`, `claimed_at`, `expires_at`. **Owners**: `src/app/api/cursor/connection/route.ts`, `src/lib/cursor/auth-processor.ts`, `claim_next_cursor_auth_flow`, `complete_cursor_auth_flow`.
**States**: `starting`; `processing` (claimed); `prompted` (URL shown, still claimed); `authenticated`; `canceled`; `expired`; `error`.

| From                     | Event / function                                                                           | To                                                        | Guard                                   |
| ------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------------- | --------------------------------------- |
| none                     | `POST`                                                                                     | `starting`; earlier live flow → `canceled`                | one-live-flow unique index              |
| `starting`               | `claim_next_cursor_auth_flow`                                                              | `processing`                                              | `FOR UPDATE SKIP LOCKED`                |
| `processing`, `prompted` | same RPC, claim older than 15 s                                                            | `starting`, then `processing`                             | lease age                               |
| `processing`             | login URL read                                                                             | `prompted`                                                | CAS on `claimed_by` and status          |
| `processing`, `prompted` | `complete_cursor_auth_flow`                                                                | `authenticated`, credential saved in the same transaction | claim token; `expires_at` in the future |
| `processing`, `prompted` | worker shutdown, a renewal that finds the claim gone, or 13 s without a successful renewal | `starting`                                                | claim token                             |
| `processing`, `prompted` | processor reaches `expires_at`                                                             | `expired`                                                 | claim token                             |
| any live                 | `claim_next_cursor_auth_flow` finds `expires_at` passed                                    | `expired`                                                 | global advisory lock                    |
| `processing`, `prompted` | login fails, or its URL cannot be published                                                | `error`                                                   | claim token                             |
| live                     | `DELETE`                                                                                   | `canceled`                                                | status                                  |

**Invariants**

1. One live flow per user. (unique partial index `cursor_auth_flows_one_active_per_user_idx`)
2. Only the current claimant writes a claimed flow. (CAS on `claimed_by`)
3. A canceled flow never saves a credential. (row lock and status check in the completion RPC)

**Retry, race and double-submit behaviour**: the claimant renews its 15-second lease every second; one failed or slow renewal does not end the claim, and a late one never moves the lease back (`claimed_at` only increases). A processor runs at most 4 flows at once. Of two concurrent `POST`s one fails on the unique index. A reclaimed flow starts a new login, so its earlier URL stops working.

### Worker auth dispatch

**State lives in** `public.worker_auth_dispatches`: `dispatched_at`, `execution_started_at`, `expires_at`; key `(flow_id, claim_token)`. **Owners**: `src/worker/cloudflare/dispatch.ts`, `CursorAuthWorkflow` in `cloudflare/index.ts`, `claim_next_worker_auth_dispatch`.
`claim_next_worker_auth_dispatch` claims a flow and inserts its dispatch in one transaction, with at most 4 flows claimed at once; it also expires overdue flows and releases claims older than 15 s.
`pending` → `dispatched` (workflow created) → `started` (compare-and-set on a null `execution_started_at`). A dispatch runs at most once: a repeated workflow step finds `execution_started_at` set and exits. An undelivered dispatch is sent again with the same workflow id, which the platform and the unique `workflow_id` index deduplicate.

### Personal API keys

**State lives in** `public.user_claude_code_credentials`, `public.user_opencode_credentials`, `public.user_opencode_provider_credentials`, `public.user_cursor_credentials`: `credential_generation`, and for Cursor `reconnect_required`.
Each is `absent` or `connected`; Cursor also has `reconnect required`. Trigger `rotate_personal_api_key_generation` sets a new generation whenever the key changes; `complete_cursor_auth_flow` sets Cursor's. Removal needs the current generation in `If-Match` (`src/lib/agent-credentials/remove-personal.ts`), so a stale tab gets 412 and cannot remove a replacement. Saves are last write wins.

### Sandbox connection

**State lives in** `status` and `connection_revision` of `public.workspace_vercel_sandbox_connections`, `public.workspace_e2b_sandbox_connections` and `public.workspace_daytona_sandbox_connections`. **Owners**: `src/lib/sandbox-connections/server.ts`, `src/lib/vercel-sandbox/server.ts`, `/api/workspaces/[workspaceId]/sandbox-connections/[provider]`.
**States**: `absent`; `connected`. The CHECK also allows `error`, which no code writes.

| From        | Event / function | To                                                                              | Guard                                                                                      |
| ----------- | ---------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `absent`    | `PUT`            | `connected`, new revision; becomes the default if the default has no connection | provider accepts the credentials; mutation lock                                            |
| `connected` | `PUT`            | `connected`, new revision                                                       | as above; sandboxes of the old revision are stopped, or retired by the replacement (below) |
| `connected` | `DELETE`         | `absent`                                                                        | not the active provider; mutation lock; confirmed cleanup                                  |

`PUT` cleans up with the stored credentials; for Vercel it uses the replacement token when team and project are unchanged. If the provider refuses the stored credentials (`SandboxCredentialsRefusedError`), the validated replacement retires the old revision's sandboxes and failed acquisitions. For E2B and Daytona, `assertReplacementOwnsSandboxes` requires the new key to see a recorded, unexpired sandbox, running or stopped, or every such sandbox to have a cleanup receipt or be past its lifetime. Sandboxes of finished runs without recoverable source do not count. Daytona must also keep its endpoint. Otherwise the answer is 409 and nothing changes. `DELETE` with refused stored credentials is 409. Acquisitions that are neither settled nor past `recovery_after` are left alone and still block (`cleanupReplacedSandboxAcquisitions`).

**Invariants**

1. Every credential change gets a new `connection_revision`. (BEFORE UPDATE trigger)
2. Credentials do not change while an acquisition of that provider is unsettled or awaiting cleanup. (trigger `preserve_deleting_workspace_credentials`, `P0010`)
3. Credentials do not change while a live run, Codex flow or recent capability check uses that provider, or while any job is live if it is the active provider. (`begin_sandbox_connection_mutation`)
4. A failed run whose source is still recoverable keeps its credentials. (code only: `hasRetainedSandboxSource`)

**Retry, race and double-submit behaviour**: the second of two concurrent changes gets 409 from the mutation lock. A `P0010` from the credential trigger is also returned as 409.

### Sandbox connection mutation lock

**State lives in** `public.workspace_sandbox_connection_mutations` (one row per workspace and provider, `lock_id`, `expires_at`). `free` → `held` through `begin_sandbox_connection_mutation`, which returns `locked`, `active` or a lock id under the workspace advisory lock. `held` → `free` by deleting with `lock_id`, or by expiry after 15 minutes. A holder that outlives its lease cannot delete the next holder's lock. Acquisitions, Codex flows and capability checks refuse to start while it is held.

### Active sandbox provider

**State lives in** `public.workspace_sandbox_settings.active_provider`, `.revision`. `set_active_sandbox_provider` moves between providers with a revision CAS and returns `updated`, `stale`, `locked`, `active`, `missing`, `unsupported` or `invalid`. The target must be connected and no work may be active. After saving a connection, `adoptSandboxProviderIfNoDefault` attempts the same change and keeps the old default if it is refused.

### Workspace resource operation

**State lives in** `public.workspace_resource_operations`: `resource_id`, `settled_at`, `recovery_after`, `connection_revision`. **Owners**: `src/lib/workspaces/resource-operations.ts`, `src/lib/workspaces/deletion.ts`, `begin_workspace_resource_operation`, `record_workspace_resource_operation`, `settle_workspace_resource_operation`.
**States**: `reserved` (no `resource_id`, not settled); `recorded` (`resource_id` set, not settled); `cleanup pending` (`settled_at` set); `gone` (row deleted).

| From                                        | Event / function                      | To                                                                                    | Guard                                                                 |
| ------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| none                                        | `begin_workspace_resource_operation`  | `reserved`                                                                            | workspace accepts work; no mutation lock; current connection revision |
| `reserved`                                  | `record_workspace_resource_operation` | `recorded`; returns false if the workspace is being deleted, with the id still stored | `resource_id` null or the same                                        |
| `reserved`, `recorded`                      | settle, success                       | `gone` (ownership moved to the run, check or upload owner)                            | workspace not deleting                                                |
| `reserved`, `recorded`                      | settle, failure or workspace deleting | `cleanup pending`                                                                     | none                                                                  |
| `cleanup pending`, or past `recovery_after` | `cleanupResourceReservations`         | `gone`                                                                                | provider confirms the stop; delete CAS on `resource_id`               |

**Invariants**

1. A provider call is always preceded by a row. (code only)
2. An id recorded late survives a cleanup that saw none. (CAS on `resource_id`)
3. `recovery_after` is at most 26 hours ahead for a sandbox and 3 hours for an upload. (RPC)

**Retry, race and double-submit behaviour**: cleanup can run twice; stopping a missing sandbox succeeds. For an unrecorded sandbox, cleanup searches the provider by acquisition id after `recovery_after`.

### Workflow sandbox acquisition and stop

**State lives in** `internal.factory_workflow_sandbox_acquisitions` (`lookup_completed_at`, `stopped_sandbox_ids`) and `internal.factory_workflow_sandbox_stops` (`lease_token`, `lease_until`, `next_attempt_at`, `confirmed_at`, `lookup_expired_at`, `acquisition_unregistered_at`).
**Acquisition states**: `registered`; `settled with stopped ids`; `settled empty`.
**Stop states**: `waiting for id`; `ready`; `leased`; `confirmed`; `lookup expired`; `unregistered` (no acquisition and no id was known).

| From                                               | Event / function                                 | To                                                                      | Guard                                                                       |
| -------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| none                                               | `register_factory_workflow_sandbox_acquisition`  | acquisition `registered`                                                | workflow `running`; exact active job and run attempt; unsettled reservation |
| `registered`                                       | `settle_factory_workflow_sandbox_acquisition`    | `settled …`                                                             | a cleanup receipt for each id; an empty result only after `recovery_after`  |
| `settled empty`                                    | later settle with ids                            | `settled with stopped ids`; a `lookup expired` stop becomes `confirmed` | a cleanup receipt for each id                                               |
| none                                               | trigger `enqueue_factory_workflow_sandbox_stops` | any stop state except `leased`                                          | run retired by a workflow transition; one row per run                       |
| `waiting for id`, `lookup expired`, `unregistered` | `record_late_factory_workflow_sandbox`           | `ready`                                                                 | same run attempt; no conflicting id, provider or revision                   |
| `ready`, lease expired                             | `claim_factory_workflow_sandbox_stops`           | `leased` for 2 minutes                                                  | `SKIP LOCKED`; 1 to 20 per claim                                            |
| `leased`                                           | `settle_factory_workflow_sandbox_stop(true)`     | `confirmed`, receipt written                                            | exact live lease token                                                      |
| `leased`                                           | `settle_factory_workflow_sandbox_stop(false)`    | `ready` in 30 s                                                         | exact live lease token                                                      |
| not confirmed                                      | acquisition settles                              | `confirmed` or `lookup expired`                                         | row locks                                                                   |

**Invariants**: `confirmed_at` and `lookup_expired_at` are never both set; lease columns are set together; `unregistered` has neither an acquisition nor an id. (CHECK)
**Retry, race and double-submit behaviour**: an expired claimant's settle returns `false`; the next claimant repeats the stop. Repeating a settle with the same ids returns `true`.

### Sandbox capability check

**State lives in** `public.sandbox_capability_checks.status`, `.checked_at`. **Owners**: `src/lib/sandbox-capabilities/{server,readiness}.ts`, `src/lib/factory-definitions/capability-checks.ts`, `start_sandbox_capability_check`, `start_factory_definition_capability_check`.
**States**: `running`; `success`; `error`.

| From      | Event / function                                | To                                            | Guard                                                                                                                               |
| --------- | ----------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| none      | start RPC                                       | `running`, `checked_at` set to the start time | no mutation lock; a workspace check records the current connection revision, a candidate check requires a live connection (`PT422`) |
| `running` | `updateCheck` in the route's `after()` callback | `success` or `error`; `checked_at` unchanged  | status `running`; a check that already finished is read back unchanged                                                              |

Readiness is derived from the row with the newest `checked_at`, the check started last: `current`, `stale` (other connection revision, agent or model), `running`, `failed` or missing. Session execution (`assertCurrentSandboxCapabilityCheck`) and factory authority (`internal.assert_factory_authority`) require `current`.

**Invariants**

1. A check's repository belongs to the same workspace. (trigger `enforce_sandbox_capability_check_refs`)
2. A `running` check older than 1 hour does not block connection changes or the reaper. (`STALE_SANDBOX_CAPABILITY_CHECK_MS` and RPCs)
3. A check that never finishes is read as failed: `readSandboxCapabilityCheckOutcome` reports a `running` row older than 1 hour as `error`. The row is unchanged and a late result still applies. (code only)

**Retry, race and double-submit behaviour**: starting a workspace check while the repository's latest one is read as `running` returns that check. Two starts in the same instant can still both run, and candidate checks are not deduplicated. The settings UI disables its button and polls every 2 seconds while the latest check is read as `running`.

### Sandbox acquisition and stop (process)

**State lives in** `runBoundedSandboxProviderOperation` and `finalizeSandboxAcquisition` (`src/lib/sandbox/lifecycle.ts`). `acquiring` → `created` (id recorded) → `prepared` → `stopped`. Abort, deadline or a setup error stops the handle once, through a memoized promise. A create that resolves after its deadline is stopped by `onLateSuccess`. `src/worker/sandbox-reaper.ts` stops recorded sandboxes that have no active owner after a 5-minute grace period.

### Sandbox command

**State lives in** memory: `SandboxExecHandle` from `src/lib/sandbox/{vercel,e2b,daytona}.ts`.
**States**: `started`; `running`; `exited` (exit code known); `killed`; `wait failed` (`exitCode` rejects).

| From      | Event                           | To                                          | Guard                      |
| --------- | ------------------------------- | ------------------------------------------- | -------------------------- |
| `started` | provider accepts the command    | `running`                                   | none                       |
| `running` | command ends                    | `exited`                                    | none                       |
| `running` | caller kills it                 | `killed`, exit code 137 for E2B and Daytona | provider confirms the kill |
| `running` | E2B stream fails without a kill | `wait failed`                               | none                       |
| `running` | Vercel wait gets a 5xx          | `running`; the wait is repeated             | until exit or caller abort |

A Daytona log stream can end before its command. Both `exec` and `execBuffered` poll the status, from 250 ms doubling to 2 s, until an exit code exists. `exec` also stops when the command is killed (exit code 137) or the handle's lifetime passes, and then deletes the provider session. In `exec`, a status request that fails without an answer about the command (timeout, lost connection, 408, 429 or 5xx) leaves it `running` and is repeated; a failure a minute or more after the first in a row, or any other 4xx, gives `wait failed`.
E2B and Daytona settle a killed or aborted command with exit code 137 once the provider confirms the kill, even if the command's stream stays open. When the provider refuses the kill or does not answer within 30 s, the command may still be running: `exitCode`, `logs()` and `kill()` reject with `SandboxKillUnconfirmedError`, and an agent stopped at its time limit gets no source snapshot.
**Invariants**: one exec call submits its command once (code only).
**Retry, race and double-submit behaviour**: only the wait is retried, never the command.

### Detached sandbox command

**State lives in** `/tmp/wallie-codex-auth/<commandId>.exit` and `.log` inside an E2B or Daytona sandbox, read by `FileBackedDetachedCommand` (`src/lib/sandbox/detached-command.ts`).
`running` (exit file absent or empty) → `exited` (status in the file; unreadable text counts as 1). The file is polled every 100 ms, and a later handle can follow the same command. If the shell dies before it writes the file, the command stays `running` until the caller aborts or the sandbox ends.

### Benchmark replay network seal

**State lives in** memory: `VercelBenchmarkReplaySandboxHandle.#phase` in `src/lib/sandbox/vercel.ts`.
**States**: `bootstrap`; `sealing`; `sealed`; `inference`.

| From                  | Event / function                    | To                                                           | Guard                                  |
| --------------------- | ----------------------------------- | ------------------------------------------------------------ | -------------------------------------- |
| `bootstrap`           | `seal`                              | `sealing`, then `sealed`                                     | provider reports the deny-all policy   |
| `bootstrap`, `sealed` | `sealBenchmarkInference`            | `sealing`, then `inference`; from `bootstrap` it seals first | provider reports the proxy-only policy |
| `sealing`             | policy cannot be verified, or abort | `sealing`                                                    | none                                   |

**Invariants** (code only): commands are refused while `sealing`; environment variables are refused in `sealed` and `inference`; the network never returns to `bootstrap`; `seal` runs once.

### Workspace invitation

**State lives in** `public.workspace_invitations.status`, `.token_hash`, `.expires_at`. **Owners**: `internal.accept_workspace_invitation`, invitation routes, `src/lib/workspace-invitations/`.
**States**: `pending`; `accepted`; `revoked`; _expired_ (pending past `expires_at`).

| From                 | Event / function | To                                      | Guard                                           |
| -------------------- | ---------------- | --------------------------------------- | ----------------------------------------------- |
| none                 | invite           | `pending`                               | manager; unique pending per workspace and email |
| `pending`, _expired_ | resend           | `pending`, new token and expiry         | CAS on `token_hash`                             |
| `pending`, _expired_ | revoke           | `revoked`                               | status                                          |
| `pending`            | accept           | `accepted`, member added or reactivated | row lock; matching email; not expired           |

**Invariants**: status and its timestamp agree (CHECK); one pending invitation per address (unique partial index); accepting never lowers an active member's role, and a reactivated member gets the invited role (RPC).
**Retry, race and double-submit behaviour**: a second accept returns `already_accepted` (409). Inviting an address with a pending invitation rotates that invitation; an active member's address gets 409. If sending the email fails, a new invitation is deleted and a rotated one gets its previous token back, by CAS on `token_hash`, so a newer resend is kept.

### Workspace member

**State lives in** `public.workspace_members.is_active`, `.role`. `absent` → `active` (workspace creation or accepted invitation) → `inactive` (`internal.remove_workspace_member`, never the owner) → `active` (new invitation). Factory access follows `is_active`; trigger `audit_workspace_member_factory_suspension` records the change. Removal locks the workspace's pipelines, then the member and its factories without waiting; on contention it releases everything and retries up to 20 times, 50 ms apart, before it waits like any other writer.

### Workspace deletion

**State lives in** `public.workspaces.deletion_requested_at` and the existence of the row. **Owners**: `src/lib/workspaces/deletion.ts`, `src/lib/vercel-sandbox/teardown.ts`, the begin and finish deletion RPCs.
**States**: `live`; `deleting`; `gone`.

| From       | Event / function                                                  | To         | Guard                                                                                                                 |
| ---------- | ----------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------- |
| `live`     | begin deletion                                                    | `deleting` | owner and matching name; `FOR UPDATE`                                                                                 |
| `deleting` | begin deletion                                                    | unchanged  | the first timestamp is kept                                                                                           |
| `deleting` | `resumeWorkspaceDeletion` (route or maintenance), then finish RPC | `gone`     | no resource operations, connection mutations, active jobs or runs, claimed PR work, cleanup leases or storage objects |

**Invariants**

1. `deleting` never returns to `live`. (no writer clears the column)
2. No new work starts once deleting. (`internal.assert_workspace_accepts_work`)
3. Credentials needed for cleanup survive until it finishes. (trigger `preserve_deleting_workspace_credentials`)

**Retry, race and double-submit behaviour**: every step can be repeated, and an error leaves the fence and owners in place for the next maintenance pass. Other routes answer 409 through `requireWorkspaceAccessById`.

### Workspace onboarding

**State lives in** `public.workspace_onboarding`: `status`, `dismissed_at`, `completed_at`, completed steps, `updated_at`. **Owners**: `src/features/onboarding/**`, `src/lib/onboarding/contracts.ts`, onboarding routes.
**States**: `not_started`; `in_progress`; `dismissed`; `completed`.

| From                         | Event                     | To                                                                             | Guard                                      |
| ---------------------------- | ------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------ |
| `not_started`, `dismissed`   | save a step or resume     | `in_progress`                                                                  | `updated_at` CAS                           |
| `not_started`, `in_progress` | exit                      | `dismissed`                                                                    | `updated_at` CAS                           |
| any                          | complete route            | `completed`                                                                    | no verification blockers; `updated_at` CAS |
| `completed`                  | choose another repository | `in_progress`; repository, runtime and verify steps reset, `completed_at` kept | `updated_at` CAS                           |

**Invariants**: verification before completion is checked in the complete route only (code only); status controls the UI and gates no execution.
**Retry, race and double-submit behaviour**: a stale save gets 409 with the current state. The client allows one save at a time with `saveInFlightRef`. Workspace creation has no idempotency key; the form guards with `inFlightRef` and shows an unconfirmed state after a network failure.

### Factory

**State lives in** `public.factories.status`, `.archived_at`. `active` → `archived` (`archive_additional_factory`, manager) → `active` (`restore_factory`, manager). Both lock the row, and repeating either raises PT409. The default factory cannot be archived (23514). Name and slug edits use CAS. `internal.assert_factory_accepts_work` refuses new work with P0011.

### Factory member

**State lives in** `public.factory_members.revoked_at`. `active` → `revoked` (`revoke_factory_membership`, final); `grant_factory_membership` inserts a new row, or changes the role of an active member. One active row per member (`factory_members_active_unique_idx`). Removing or demoting the last manager raises 23514.

### Execution policy

**State lives in** `public.execution_policies.revision` with immutable `public.execution_policy_revisions`. `save_execution_policy` compares the expected revision under a workspace lock and appends revision n + 1. A guard trigger prevents the head from going back. Sessions pin a revision at creation.

### Factory definition

**State lives in** the latest `public.factory_definition_drafts` row for the current base activation, and the highest `activation_number` in `public.factory_definition_activations`. **Owners**: `src/lib/factory-definitions/{mutations,settings-persistence}.ts`, `internal.lock_factory_definition_head`, `internal.latest_factory_draft_id`.
**States**: `published` (no newer draft); `draft` (newer draft on the current activation). A draft based on an earlier activation is history.

| From                 | Event / function | To                                                   | Guard                                                                                                                          |
| -------------------- | ---------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `published`, `draft` | save draft       | `draft`                                              | expected activation number and expected latest draft id (PT409)                                                                |
| `draft`              | publish          | `published`, revision and activation n + 1           | same head; draft saved against it; authority check; passed smoke test                                                          |
| `published`, `draft` | roll back        | `published`, activation n + 1 of an earlier revision | same head; reviewed routing uses `rollback_factory_routing_activation` instead (PT422); the already active revision gets PT409 |

**Invariants**: drafts, revisions and activations never change (triggers); activations are numbered without gaps under the factory lock (RPC); publishing applies settings and inserts the activation in one transaction (RPC).
**Retry, race and double-submit behaviour**: the second of two publishes or saves gets PT409. `provision_factory_serial_setup` and `repair_empty_default_pipeline` take the same head lock and refuse a second pipeline or existing stages.

### Factory smoke test

**State lives in** `public.factory_definition_smoke_tests`: `status`, `lease_expires_at`, `finished_at`. **Owners**: `src/lib/factory-definitions/candidate-smoke{,-execution}.ts`.
**States**: `running` (5-minute lease); `passed`; `blocked`; `failed`; `unsupported`; `canceled`.

| From                     | Event      | To                                             | Guard                                                                   |
| ------------------------ | ---------- | ---------------------------------------------- | ----------------------------------------------------------------------- |
| none                     | start      | `running`, or `blocked` directly               | exact digest and activation; one running test per target (unique index) |
| `running`                | finish     | `passed`, `blocked`, `failed` or `unsupported` | still `running` and lease live                                          |
| `running`                | cancel     | `canceled`                                     | status; repeating it succeeds                                           |
| `running`, lease expired | next start | `failed`                                       | lease                                                                   |

Activation needs the newest test to be `passed`, under 24 hours old and for the same digest, connection revision and base activation, with its creator still a manager.
**Retry, race and double-submit behaviour**: finish and cancel race on the status CAS. An expired `running` row is displayed as failed before it is swept. The client (`use-candidate-tests.ts`) allows one mutation at a time and marks an unanswered one as unconfirmed until the list shows its effect.

### Factory routing activation

**State lives in** `public.factory_routing_activations`, one immutable row per activation. The head definition activation is _plain_ (no routing row), a _canary_ (row in `public.factory_routing_canaries`) or _reviewed_ (row here). `activate_reviewed_factory_routing`, `activate_factory_routing_canary` and `rollback_factory_routing_activation` take the definition head lock and append an activation, so a stale caller gets PT409. Rollback names an exact earlier activation, refuses one that holds a canary, and requalifies retained benchmark evidence. `save_factory_routing_draft` is idempotent by request id and digest.

### Service principal and execution grant

**State lives in** `public.factory_execution_grants`: `version`, `expires_at`, `revoked_at`. `public.service_principals` has no status.
**States**: `active`; `revoked`; _expired_ (past `expires_at`).

| From                | Event         | To                     | Guard                            |
| ------------------- | ------------- | ---------------------- | -------------------------------- |
| none                | approve       | `active`, version 1    | factory manager                  |
| `active`, _expired_ | approve again | `active`, version + 1  | expected version; same principal |
| `active`, _expired_ | revoke        | `revoked`, version + 1 | expected version                 |

**Invariants**: revocation columns are set together (CHECK); every token, OAuth binding and command names an exact grant version, so any change cuts off the credentials issued earlier (RPC).
**Retry, race and double-submit behaviour**: the loser of two edits gets PT409.

### Factory machine token

**State lives in** `public.factory_machine_tokens`: `expires_at`, `revoked_at`, with the digest stored separately. `active` → `revoked` (idempotent, deletes the digest) or _expired_. Scopes and expiry stay within the grant. The credential is returned once; if that response is lost, the token must be revoked and reissued.

### Factory OAuth client

**State lives in** `public.factory_oauth_clients.revoked_at`. `active` → `revoked`, which revokes all its grants in the same transaction. Registration and its bindings commit together.

### Factory OAuth authorization

**State lives in** `internal.factory_oauth_authorizations`: `decided_at`, `code_expires_at`, `code_consumed_at`, `expires_at`. **Owners**: `src/app/oauth/authorize/**`, `src/app/oauth/token/route.ts`, `src/lib/factory-oauth/**`.
**States**: `requested` (10 minutes); `denied`; `code issued` (2 minutes); `code consumed`; _expired_.

| From          | Event    | To                                                  | Guard                                                    |
| ------------- | -------- | --------------------------------------------------- | -------------------------------------------------------- |
| none          | begin    | `requested`                                         | active client; exact redirect URI; PKCE                  |
| `requested`   | decide   | `denied` or `code issued`                           | row lock; undecided; same browser session; active member |
| `code issued` | exchange | `code consumed`; grant and first token pair created | row lock; verifier; not expired                          |

**Retry, race and double-submit behaviour**: a second decision or exchange is refused. Expired rows are pruned.

### Factory OAuth grant and token pair

**State lives in** `public.factory_oauth_grants` (`expires_at`, `revoked_at`, reason) and `internal.factory_oauth_token_pairs` (`access_expires_at`, `refresh_expires_at`, `replaced_at`).
**Grant states**: `active`; `revoked` (`disconnected`, `refresh_reuse` or `client_revoked`); _expired_. **Pair states**: `current`; `replaced`; _expired_.

| From            | Event                        | To                                    | Guard                                       |
| --------------- | ---------------------------- | ------------------------------------- | ------------------------------------------- |
| pair `current`  | refresh                      | `replaced`, with a new `current` pair | grant `FOR UPDATE`; refresh token live      |
| pair `replaced` | refresh token used again     | grant `revoked` (`refresh_reuse`)     | same lock                                   |
| grant `active`  | disconnect or client revoked | `revoked`                             | member, or workspace manager for the client |

**Invariants**: a grant lasts at most 90 days and no longer than its earliest bound execution grant (RPC); access lasts 10 minutes and refresh 30 days, within the grant (RPC); the revocation reason and time agree (CHECK); pairs are pruned only after their grant ends (RPC).
**Retry, race and double-submit behaviour**: two concurrent refreshes with one token serialize, and the second revokes the family. A lock conflict (`PT409`) rolls back and is returned as `server_error`, which is safe to retry.

### Factory command admission

**State lives in** `internal.factory_command_admissions` (immutable), `internal.factory_command_leases` (`lease_id`, `expires_at`), `internal.factory_command_uses` and `internal.factory_command_quotas`. **Owners**: `admit_factory_command`, `require_factory_command`, `src/lib/factory-command-authorization/{server,maintenance}.ts`.
**States**: _unknown request_; `admitted with lease`; `verified` (`verified_transaction` set in the effect's transaction); `admitted, lease gone`.

| From                              | Event / function          | To                     | Guard                                                                      |
| --------------------------------- | ------------------------- | ---------------------- | -------------------------------------------------------------------------- |
| _unknown request_                 | `admit_factory_command`   | `admitted with lease`  | quota row lock; rate and concurrency limits; exact grant version and scope |
| `admitted with lease`             | `require_factory_command` | `verified`             | lease live and unused; authority checked again                             |
| `admitted with lease`, `verified` | release or lease expiry   | `admitted, lease gone` | `lease_id`                                                                 |

**Invariants**: one admission per workspace, principal and request id (unique); quota decisions are serial per workspace (row lock); a lease authorizes one transaction (RPC); the use is recorded in that transaction (RPC).
**Retry, race and double-submit behaviour**: an exact replay returns `already_admitted` without a lease; a changed payload returns `request_conflict`. Other refusals are `rate_limited`, `concurrency_limited`, `forbidden` and `unauthorized`. Admissions are pruned after 7 days. Quota edits are last write wins.

### Workspace secret and secret bindings

**State lives in** `public.workspace_secrets.material_revision`, `public.factory_secret_bindings` (`version`, `revoked_at`) and `public.factory_mcp_secret_bindings` (`revoked_at`).
A secret is `absent`, `unbound` or `bound`. A value change increments `material_revision` (trigger). A binding moves `active` → `revoked` and never back: agent bindings by version CAS, MCP bindings idempotently.
**Invariants**: one active binding per scope (unique partial indexes); a secret belongs to at most one binding, of either kind, for ever (unique keys and a cross-table trigger); a bound secret keeps its key and has no preview (trigger).
**Retry, race and double-submit behaviour**: creating or replacing an unbound secret through `/api/secrets` is last write wins. A second delete gets 404.

### MCP server and skill revisions

**State lives in** `public.factory_mcp_server_revisions.revoked_at`, `public.factory_skill_revisions.revoked_at`. Revisions append with an expected-revision CAS under the factory lock. Each moves `live` → `revoked`, idempotently and finally.

### Settings forms (client)

**State lives in** `useApiAction` (`src/features/settings/use-api-action.ts`): `idle` → `pending` → `success` or `error`. `inFlightRef` drops a second click in the same frame. A request without an answer ends after 305 s, when no route can still be running, and shows the form's "unconfirmed" text where one is defined.

### Tables and symbols without a state machine

- `public.workspace_sandbox_cleanup_receipts`: insert-only proof that one sandbox of one connection revision stopped.
- `public.factory_run_credential_receipts`: insert-only record of the binding and material revision a run used.
- `internal.factory_run_mcp_material_pins`: the secret revision pinned to a run.
- `public.factory_oauth_client_bindings`, `public.factory_oauth_grant_bindings`: fixed grant versions; their life follows the client or grant.
- `internal.factory_command_uses`: insert-only.
- `internal.factory_oauth_grant_resources`: the resources fixed when an OAuth grant is created.
- `internal.factory_machine_token_digests`: the digest of a machine token; deleted on revocation.
- `public.factory_routing_draft_evidence`, `public.factory_routing_rollbacks`: insert-only records behind the routing activation.
- `internal.factory_command_quotas`: configuration.
- `public.execution_policy_revisions`, `public.factory_definition_drafts`, `public.factory_definition_revisions`, `public.factory_definition_activations`, `public.factory_routing_activations`: immutable history behind the heads above.
- `public.service_principals`: identity only.
- `public.factory_audit_events`: insert-only.
- `src/lib/rate-limit`: per-instance sliding window with no stored state.
- `/api/provider-access/verify`: reads and reports; stores nothing.

## Client state

### Session detail view model

**State lives in** `session` and its child rows in `src/features/sessions/detail/session-detail-page-client.tsx`. **Owners**: `applySnapshot` (RSC props), `catchUpSession` (GET `/state`), `handleSessionRealtimeUpdate` (Realtime `sessions` row), mutation receipts through `reconcileSessionMutationPatch`, optimistic patches and `rollbackSessionMutationPatch` in `src/features/sessions/optimistic.ts`.

**States**: the server's `phaseStatus` × `archivedAt`, plus one local action slot: `none`, `phase` (`pendingPhaseAction` approve or reject), `stop` (`stopPending`), `archive` / `unarchive` (`archivePending`).

| From        | Event / function                     | To                                                                                                  | Guard                                                                          |
| ----------- | ------------------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| slot `none` | Approve                              | `phase`; phase unchanged until the receipt                                                          | exact review link checked for the displayed stage, artifact, version, revision |
| slot `none` | Request changes                      | `phase`; optimistic `rejected`, `rejectionCount` + 1                                                | feedback sheet's snapshot revision                                             |
| slot `none` | Stop run (`handleStopRun`)           | `stop`; optimistic `rejected`                                                                       | request id reused for the same session and run until it succeeds               |
| slot `none` | Archive, Undo                        | `archive`/`unarchive`; optimistic `archivedAt` (and `rejected` if running)                          | `archiveUndoVersionRef`; Undo sends the expected `archivedAt`                  |
| any pending | success receipt                      | slot `none`; patch applied                                                                          | newer `updatedAt`, or equal with `advancesSameTimestampState`                  |
| any pending | failure                              | slot `none`; each optimistic key returns to the last confirmed server state (`confirmedSessionRef`) | the key still holds the optimistic value                                       |
| any         | Realtime row                         | newer row merged; long text the event omits keeps its loaded value                                  | `updatedAt` newer, or equal and advancing                                      |
| any         | Realtime row naming an unknown stage | GET `/state`                                                                                        | recovery coordinator                                                           |
| any         | RSC refresh                          | snapshot reconciled with rows changed since its baseline                                            | deferred while an action is pending                                            |

**Invariants**

1. At most one phase, stop or archive action is in flight. Code only (`actionPending`).
2. Displayed state never moves to an older `updatedAt`. Code only (`compareSessionTimestamps`).
3. A child row touched during a recovery read keeps its live value (`reconcileSessionRecoverySnapshot`). Code only.
4. A failed action leaves no trace of its optimistic patch: `confirmedSessionRef` follows snapshots, Realtime rows and receipts, never optimistic patches. Code only.
5. An older row or snapshot does not replace a saved title, which keeps its own version (`titleReceiptRef`). Code only.

**Retry, race and double-submit behaviour**: buttons are disabled by `actionPending`. `write-outcome.ts` classifies failures: no response, 408, 5xx and `reconciliation_required` are _unconfirmed_ and trigger a refresh; other 4xx are definite. A recovery read during an action throws `RecoveryDeferredError` and is retried after 1 s. Feedback saved after the execution budget ran out returns `executionExhausted: true`; the page shows "Feedback saved." and no rerun starts.

### Exact review link

**State lives in** the review-link check of `session-detail-page-client.tsx` and `use-approval-review.ts`. **States**: `closed`, `checking`, `checking_clarification`, `clarification`, `clarification_error`, `stale` (another artifact or revision is current), `error`, `review`.

| From                 | Event / function                         | To                                                                                                       | Guard                                                        |
| -------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| any                  | link target or revision changes          | `checking`                                                                                               | sequence ref; older responses are dropped                    |
| `checking`           | server confirms the revision             | `review`                                                                                                 | response key equals the current key                          |
| `checking`           | another revision is current              | `stale`                                                                                                  | same                                                         |
| any                  | link opened for a specification question | `checking` or `checking_clarification`, then `clarification`, `clarification_error`, `stale` or `closed` | question id, artifact, version and revision equal the link's |
| `checking`, `review` | failed request                           | `error`; retry returns to `checking`                                                                     | same                                                         |
| any                  | the linked review is no longer open      | `closed`                                                                                                 | none                                                         |

**Invariants**: approve is offered only in `review` for the confirmed key (code; the server re-checks). Rechecking the same key keeps the confirmed value on screen.

### Session title editor

**State lives in** `EditableSessionTitle` (`session-detail-page-client.tsx`) and `title` override in `list/session-row-actions.tsx`. **States**: `viewing`, `editing`, `saving`.

| From      | Event / function | To                                                | Guard                                                 |
| --------- | ---------------- | ------------------------------------------------- | ----------------------------------------------------- |
| `viewing` | Edit             | `editing`                                         | not archived, no pending save                         |
| `editing` | Enter / Save     | `saving`, optimistic title                        | title normalized and changed                          |
| `editing` | Escape / Cancel  | `viewing`                                         | none                                                  |
| `saving`  | receipt          | `viewing`, title committed                        | no newer receipt, and no newer row with another title |
| `saving`  | failure          | `editing` with an error; confirmed title restored | displayed title is still the optimistic one           |

In the list the override is keyed to the authoritative title and drops as soon as a server row changes it.

### Request changes sheet and review threads

**State lives in** `detail/session-feedback-sheet.tsx`, `review/review-panel.tsx`, `review/revision-review-panel.tsx`, `review/inline-artifact-review.tsx`. **States** per submission: `draft`, `submitting`, `unconfirmed` (kept request id), `sent`.

| From          | Event / function     | To                                 | Guard                                                                        |
| ------------- | -------------------- | ---------------------------------- | ---------------------------------------------------------------------------- |
| `draft`       | submit               | `submitting`                       | in-flight ref; request id from `requestMemory`, keyed by payload fingerprint |
| `submitting`  | success              | `sent`; key deleted, draft cleared | response matches the thread / revision                                       |
| `submitting`  | definite rejection   | `draft`; key deleted               | none                                                                         |
| `submitting`  | unconfirmed failure  | `unconfirmed`; key kept            | none                                                                         |
| `unconfirmed` | submit, same payload | `submitting` with the same id      | fingerprint equal                                                            |
| `unconfirmed` | edit                 | `draft` with a new id on submit    | fingerprint differs                                                          |

**Invariants**: one request id names one payload (code; server receipts reject a mismatch). The fingerprint of a resolve or reopen includes the thread revision, so the same decision after a change gets a new id. A reply loaded for one thread never lands in another (per-thread sequence).

### Artifact panel

**State lives in** `detail/artifact-panel.tsx`: body cache, metadata cache, selected version (URL). **States** per version: `absent`, `loading`, `ready`, `error`; panel: `latest` or `pinned version`.

| From      | Event / function     | To                                  | Guard                                                               |
| --------- | -------------------- | ----------------------------------- | ------------------------------------------------------------------- |
| `absent`  | version shown        | `loading`                           | one abort controller for the latest body, one for the selected body |
| `loading` | body arrives         | `ready`                             | controller not aborted                                              |
| `loading` | failure              | `error`; retry returns to `loading` | same                                                                |
| `latest`  | new artifact version | `latest` on the new version         | the user has not pinned a version                                   |
| `latest`  | version picked       | `pinned version` in the URL         | version exists                                                      |

**Invariants**: artifact bodies are immutable per `(stage, version)`, so cached bodies never go stale.

### Specification questions

**State lives in** `detail/session-specification.tsx`. **States**: `checking`, `ready`, `error`; answer form `draft`, `submitting`, `unconfirmed`. The request id is kept per answer and review revision. Only one answer is in flight, and an aborted one is ignored. A 409 keeps the draft and blocks another submit until the question is refreshed; 401, 403 and 404 re-read it.

### Review evidence, repairs and PR checks

**State lives in** `use-review-evidence.ts`, `session-review-evidence.tsx`, `session-review-repairs.tsx`, `use-session-pr-merge.ts`, `use-pr-diff.ts`. **States**: `loading`, `ready`, `error`; check `idle`, `requested`, `polling`, `observed`, `timed out`. A failed read keeps the last evidence and shows an error; a failed merge status read clears it.

| From        | Event / function                                                   | To                                                               | Guard                                                  |
| ----------- | ------------------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------ |
| any         | key change, window focus, freshness window elapsed, Realtime event | `loading` with the old value kept                                | sequence ref                                           |
| `idle`      | Check now                                                          | `requested`                                                      | button disabled                                        |
| `requested` | accepted                                                           | `polling`, up to 10 reads: the first after 1.2 s, then 2 s apart | baseline observation captured first                    |
| `idle`      | evidence shows a queued or claimed refresh                         | `polling`                                                        | code delivery; once per refresh status and observation |
| `polling`   | refresh is `current` with another observation                      | `observed`                                                       | differs from the baseline                              |
| `polling`   | refresh is `error`                                                 | `idle`                                                           | none                                                   |
| `polling`   | tenth read                                                         | `timed out`                                                      | Realtime still updates the value                       |

Returning to the tab reads evidence and approval state once: the recovery read reuses the focus read if it is under 1 s old and the channel stayed live. Realtime events of one transaction share a read, which starts at the first of them (`review-read-reuse.ts`).

### Create session dialog

**State lives in** `src/features/sessions/create-session-dialog.tsx` (outer manager: `activePreviewRef`, `inFlightRef`, `failedRef`, `initialDraft`, `revision`; form: fields, `attemptRef`, `unconfirmedAttempt`). Drafts are held in memory for the life of the mounted dialog, not in `localStorage`.

**States** per attempt: `draft`, `pending`, `committed`, `failed` (recoverable from a toast), `unconfirmed` (restored with its original input and request id), `discarded`.

| From          | Event / function            | To                                                                                                                     | Guard                                                                                       |
| ------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `draft`       | Start                       | `pending`; dialog closes and the preview opens                                                                         | `submitInFlightRef`, `draftSubmittedRef`, options fresh, no image uploading, dictation idle |
| `pending`     | success, preview still open | `committed`; navigates                                                                                                 | attempt is the active preview                                                               |
| `pending`     | success, preview left       | `committed` silently                                                                                                   | none                                                                                        |
| `pending`     | failure, preview still open | draft restored in the dialog                                                                                           | same attempt                                                                                |
| `pending`     | failure, preview left       | `failed`; toast with Open draft, queued until the dialog closes                                                        | none                                                                                        |
| `failed`      | Open draft                  | `draft` or `unconfirmed` in a new form instance; an edited unsent draft is set aside and offered back in its own toast | entry still in `failedRef`                                                                  |
| `failed`      | dismiss toast               | `discarded`; uploads deleted when the server rejected the request                                                      | `canDiscardAttachments`                                                                     |
| `unconfirmed` | Retry original request      | `pending` with the same input                                                                                          | launch link and factory match the original                                                  |
| `draft`       | Discard draft               | new empty form; uploads deleted                                                                                        | not `pending`                                                                               |
| `draft`       | close                       | unchanged                                                                                                              | dialog stays mounted                                                                        |

**Invariants**

1. One request id names one immutable input (`attemptRef`). The server receipt enforces it.
2. An uploaded image belongs to one form or one attempt; ownership moves through `transferredAttachmentIdsRef`. Code only.
3. A replay is offered whenever a session may already exist. Code only.
4. When a draft reopens in a new form, images that were uploading start again as `local` and images being removed are dropped. Code only.

### Session image attachment

**State lives in** `imageDrafts[].status`. **States**: `local`, `uploading`, `ready` (attachment id and expiry), `removing`, `error`.

| From        | Event / function                                      | To                                                 | Guard                                           |
| ----------- | ----------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------- |
| none        | add, paste, drop                                      | `local`, then `uploading`                          | type, size, count limit                         |
| `uploading` | success                                               | `ready`                                            | draft still present, else the upload is deleted |
| `uploading` | failure                                               | `error`; retry returns to `uploading`              | same                                            |
| `ready`     | expiry seen on open, or `session_attachments_changed` | `uploading`                                        | no unconfirmed attempt                          |
| `ready`     | Remove                                                | `removing`, then gone, or `error` with the id kept | not submitting                                  |

### Session option catalog

**State lives in** `session-repository-cache.ts`, `creation-destination.ts`. **States** per `(workspace, factory)`: `empty`, `loading`, `fresh` (30 s), `stale`, `error`. One flight per key; `invalidate` bumps a generation, and a flight from an older generation is repeated instead of stored. Submission needs `fresh`.

### Sessions list row

**State lives in** `list/session-row-actions.tsx`, `list/sessions-list-mutations.ts`. **States**: `idle`, `archiving`, `unarchiving`, `renaming`.

| From        | Event / function | To                                       | Guard                      |
| ----------- | ---------------- | ---------------------------------------- | -------------------------- |
| `idle`      | Archive          | row hidden                               | `archiveInFlightRef`       |
| `archiving` | receipt          | override confirmed, refresh, Undo toast  | `shouldApplyArchiveResult` |
| `archiving` | failure          | override removed; refresh if unconfirmed | same attempt               |
| `idle`      | Undo             | row shown                                | expected `archivedAt`      |

**Invariants**: an override applies only while the server row still has the `archivedAt` and title it was based on.

### Sidebar sessions

**State lives in** `sidebar/session-sidebar-subscription.ts`, `session-sidebar-list.tsx`. **States**: `loading`, `ready`, `offline`, `unavailable`, `error`; page `first`, `loading more`, `load more failed`; override per session `hide`, `place`, `pin`.

| From             | Event / function   | To                                               | Guard               |
| ---------------- | ------------------ | ------------------------------------------------ | ------------------- |
| any              | read finishes      | `ready`                                          | newest read only    |
| any              | archive, undo, pin | override pending                                 | token per override  |
| override pending | `confirm()`        | kept until a read started after the confirmation | logical clock       |
| override pending | `revert()`         | removed                                          | token still current |

Archive asks for confirmation when the session is `in_progress` or `rejected`, because a rejected session can hold a queued rerun or retry; the list does not carry job state, so an idle rejected session asks too. Other phases archive on one click. An `awaiting_review` session whose workflow has queued a join that no worker has claimed is therefore not asked about.

### Sessions board

**State lives in** the reducer in `src/features/pipeline/model.ts` and `pipeline-page-client.tsx`. **States** per card: `loaded` in one lane, `off page` (counted in `offPageCardLaneKeys`, last version in `offPageCards`), `unknown`. Board: `live`, `recovering`, `filtering`, `filter failed`, `access lost`. Lane: `idle`, `loading`, `blocked`.

| From                  | Event / function                           | To                                                                                                                                                                                                                                          | Guard                                                                                                                           |
| --------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| any                   | `recover` (dashboard GET)                  | snapshot, with rows changed during the read kept                                                                                                                                                                                            | refresh generation; `updatedAt` for touched rows                                                                                |
| any                   | `reconcile` (new page props)               | props merged by lane; a live card newer than the props is kept, on or off the page, with its run and PRs taken from the props unless Realtime changed them since the last snapshot (`liveRelatedFields`); a card Realtime removed stays out | `updatedAt`; `invalidatedCardIds`; `removedCards`                                                                               |
| `loaded` / `off page` | Realtime `sessions` row                    | moved or updated; a title the event omits keeps its loaded value, or the recovery snapshot's while one is in flight                                                                                                                         | row in this factory                                                                                                             |
| any                   | Realtime row with `archived_at`, or DELETE | removed; `removedCards` keeps the archived version, or null for a deleted session                                                                                                                                                           | none                                                                                                                            |
| `unknown`             | Realtime UPDATE                            | recovery requested                                                                                                                                                                                                                          | none                                                                                                                            |
| `loaded`              | `public.agent_runs` event                  | run status set                                                                                                                                                                                                                              | INSERT, or same run id                                                                                                          |
| lane `idle`           | Load more                                  | `loading`, then appended                                                                                                                                                                                                                    | one page at a time; dropped, and the board read again, if a session event arrived meanwhile or a run the page shows was deleted |
| filter typed          | 200 ms debounce                            | filtered board                                                                                                                                                                                                                              | URL and filter revision still current                                                                                           |
| filtered              | Realtime event                             | filtered board read again                                                                                                                                                                                                                   | a run UPDATE counts only when its status changed or is not known, as after a gap or a failed read                               |
| any                   | 401, 403, `workspace_unavailable`          | `access lost`; leaves the page                                                                                                                                                                                                              | latched                                                                                                                         |

**Invariants**: a card is in at most one lane (`claimedCardIds`, reducer). A page read that overlaps a session event, or the deletion of a run it shows, is discarded; other run and pull request changes that arrive during the read are applied to its cards. Filtered results show only for the filter they were requested with.

### Realtime recovery

**State lives in** `src/features/wallie/realtime-recovery.ts`, one coordinator per page. **States** per source: `connecting`, `live`, `degraded` (not subscribed, but the last read succeeded), `reconnecting` (neither), `failed` (the last read failed), `offline`. The page shows the worst state of its required sources, and `recovered` for 4 s after a shown outage ends.

| From                                 | Event / function                              | To                                                                  | Guard                                                                       |
| ------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `connecting`                         | `SUBSCRIBED`                                  | `live` after one read of that source                                | generation                                                                  |
| `connecting`                         | first join fails                              | stays `connecting` for up to 6 s, then `reconnecting` or `degraded` | opening grace; never live before                                            |
| `live`                               | channel error, timeout, close                 | `reconnecting`                                                      | current channel                                                             |
| `reconnecting`                       | snapshot read succeeds without a subscription | `degraded`                                                          | revision unchanged since the read began                                     |
| any unsubscribed                     | retry time reached                            | new channel                                                         | after a close: 1, 2, 5, 10, 30 s with 20% jitter; otherwise a 30 s watchdog |
| any                                  | snapshot read fails or times out              | `failed`                                                            | generation and revision unchanged                                           |
| any                                  | browser offline                               | `offline`; reads and acknowledgements invalidated                   | none                                                                        |
| `offline`                            | online, visible                               | `reconnecting` and a snapshot read                                  | none                                                                        |
| `reconnecting`, `degraded`, `failed` | subscribed and read succeeded                 | `live`                                                              | revision unchanged since the read began                                     |
| unhealthy                            | every 10 s                                    | snapshot read                                                       | one flight per page, aborted after 10 s                                     |
| any                                  | `RecoveryDeferredError`                       | retried after 1 s                                                   | none                                                                        |

**Invariants**: `live` means subscribed and synced by a read that began after the subscription. A callback from a replaced channel is ignored (`isCurrent`). A join re-reads only its own source; failures, new channels, coming back online or visible, and the 10 s poll re-read the page. The poll ends once every source is live and none has a deferred read.

### Dictation

**State lives in** `src/features/dictation/use-dictation.ts`. **States**: `idle`, `requesting` (microphone prompt), `recording`, `transcribing`.

| From                                      | Event / function                | To                                                     | Guard                                          |
| ----------------------------------------- | ------------------------------- | ------------------------------------------------------ | ---------------------------------------------- |
| `idle`                                    | Dictate                         | `requesting`                                           | state ref is `idle`                            |
| `requesting`                              | stream granted                  | `recording`                                            | mounted and not discarded, else tracks stopped |
| `requesting`                              | denied or missing device        | `idle` + error                                         | mounted                                        |
| `recording`                               | Stop, or the duration limit     | `transcribing`                                         | recorder active                                |
| `requesting`, `recording`, `transcribing` | Cancel, surface closed, unmount | `idle`; audio dropped, tracks stopped, request aborted | none                                           |
| `transcribing`                            | text                            | `idle`; inserted at the caret                          | not aborted, mounted                           |
| `transcribing`                            | failure or no speech            | `idle` + error                                         | same                                           |

**Invariants**: tracks are released on every exit from `recording`. The create dialog refuses to submit while dictation is busy.

### Provider sign-in and saved keys

**State lives in** `src/features/settings/{codex,cursor,claude-code,opencode}-connection-panel.tsx`, `provider-access-status.tsx`. **States** for device sign-in: `none`, `starting`, `processing` (Cursor), `prompted`, `authenticated`, `canceled`, `expired`, `error`. Saved key: `absent`, `saved`, `expired`, `reconnect required`.

| From                                 | Event / function                          | To                                  | Guard                                                                  |
| ------------------------------------ | ----------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------- |
| `none`                               | Sign in                                   | `starting`                          | in-flight ref, no active flow                                          |
| `starting`, `prompted`               | poll (2 s Codex, 1 s Cursor)              | server status                       | one poll at a time; flow id equal                                      |
| `starting`, `processing`, `prompted` | connected                                 | `none` + saved                      | flow still active                                                      |
| `starting`, `prompted`               | Cancel (Codex)                            | `none`                              | waits for the current poll if the DELETE is unconfirmed, then re-reads |
| `starting`, `prompted`               | switch to another credential type (Codex) | `none`, best-effort DELETE          | none                                                                   |
| any                                  | poll answer lost or 5xx                   | unchanged; the next poll asks again | flow not expired                                                       |
| any                                  | poll refused, or lost after expiry        | `none` + saved, or `none` + error   | saved access is re-read first; not aborted, not canceling              |
| `saved`                              | Remove                                    | `absent`                            | credential tag unchanged                                               |

**Invariants**: a poll response for a flow that is no longer active is ignored. A key save or Cursor sign-in without an answer ends after 15 s, and the start of a ChatGPT sign-in after 305 s; both are reported as unconfirmed.
Status reads (`useProviderAccessStatus`) are `checking`, `ready`, `unavailable` or `signed-out`; each read takes a new `checkId`, and applying a mutation receipt also advances it, so an older read cannot replace a newer status. Removal and key saves share one mutation lock. A removal needs the saved credential tag; without one it re-reads the status first. After an unconfirmed removal, closing the dialog re-reads the status before the lock is released.

### Shared request hooks

| Hook                                       | States                         | Behaviour                                                                                                                |
| ------------------------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `features/settings/use-api-action.ts`      | idle, pending, success, error  | `inFlightRef` drops a second call; cleared in `finally`. A lost response uses the `unconfirmed` text where one is given. |
| `features/settings/use-saved-value.ts`     | server value, saved value held | The saved value shows until its refreshes settle and the server value moves.                                             |
| `features/settings/use-confirmed-value.ts` | server value, override         | The override is dropped when the server prop's value or reference changes.                                               |

### Run list, inspector and live transcript

**State lives in** `src/features/wallie/session-wallie-panel.tsx`, `run-transcript-live.tsx`, `run-session-filter.tsx`, `runs-list-state.ts`.

| From            | Event / function        | To                                               | Guard                                                          |
| --------------- | ----------------------- | ------------------------------------------------ | -------------------------------------------------------------- |
| idle            | Retry                   | pending, then queued or already active           | `actionPendingRef`, `run.canRetry`, no blocking reason         |
| pending         | response lost           | idle; "Rerun not confirmed" with a reload action | none                                                           |
| idle            | Stop                    | pending, then stopped or already finished        | button state                                                   |
| reload notice   | run history re-read     | "Run history reloaded"                           | the notice shown is the one awaiting the reload                |
| transcript live | newer event             | appended                                         | attempt count matches; a newer attempt replaces the transcript |
| transcript live | terminal status         | ended; not reverted by later rows                | none                                                           |
| transcript any  | expired, or access lost | `expiredAt` / `accessLost` latched               | none                                                           |

**Invariants**: (1) a run snapshot is merged by `mergeWallieRuns`; only the latest reconcile generation for the current session applies. (2) Runs and the summary run's messages are required Realtime sources; an expanded historical run is optional. All enforced in code.

The runs list keeps filters and cursor in the URL and has no client mutation. The session filter debounces 180 ms, aborts the previous search and never shows options for another query. `run-catalog-recovery.ts` derives queue, publication, activity and worker facts for each exact attempt and stores nothing.

### Session conversation

**State lives in** `src/features/sessions/detail/session-conversation.tsx`. **States**: `idle`, `loading` (with or without a page), `ready`, `error` (keeps page and request), `unavailable`.

Opening, reconnecting and paging each abort the previous request. Pages merge by message `sequence`. Reading newer messages repeats until `hasMoreNewer` is false and fails when the cursor does not advance. 401, 403 and 404 drop the page and move to `unavailable`. Retry repeats the failed request.

### Pull request banner, merge status and retained content

| Machine                  | State lives in                    | States and transitions                                                           | Guard                                                                          |
| ------------------------ | --------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Review-ready hold banner | `session-pull-request-banner.tsx` | hidden, linked, held until deadline, repairing; Open review now moves to opening | artifact id sent; 409 means the hold ended and refreshes                       |
| Merge status             | `use-session-pr-merge.ts`         | null, or the server status for the current session                               | request `sequence`; re-read on merge request, PR sync and merge setting events |
| Erase retained content   | `archived-retention-actions.tsx`  | erasable, erasing, erased                                                        | `expectedArchivedAt`; a receipt replaces the initial status                    |

### Factory configuration draft

**State lives in** `src/features/settings/factory-settings.tsx`. **States**: `loading`, `ready`, `legacy`, `error`; plus busy, conflict and a set of dirty sections, each with the snapshot it was edited from.

| From      | Event / function | To                                         | Guard                                                            |
| --------- | ---------------- | ------------------------------------------ | ---------------------------------------------------------------- |
| `loading` | read             | `ready` or `legacy`                        | not aborted                                                      |
| `ready`   | save section     | saving, then `ready` with the new snapshot | shared `inFlight`; `expectedActivationNumber`, `expectedDraftId` |
| saving    | 409              | `ready` + conflict; the edits stay         | none                                                             |
| any       | Reload           | `ready`                                    | shared `inFlight`; a failed reload keeps `ready`                 |

**Invariant**: a save advances another dirty section's baseline only when that section is unchanged between the two snapshots (`advanceUnchangedSections`).

### Settings with an expected revision

`delivery-policy-section.tsx`, `execution-policy-section.tsx`, `merge-on-approval-section.tsx`, `review-ready-hold-section.tsx`, `bot-spend-section.tsx`, `workspace-bot-model-section.tsx` and `factory-retention/factory-run-retention-controls.tsx` share one shape.

| From         | Event / function | To                                         | Guard                                                                                |
| ------------ | ---------------- | ------------------------------------------ | ------------------------------------------------------------------------------------ |
| loading      | read             | ready or error                             | aborted on unmount or reload                                                         |
| ready, dirty | Save             | saving, then ready with the receipt        | one request at a time; expected revision (retention sends the whole expected policy) |
| saving       | revision moved   | ready + conflict or error; the draft stays | server CAS                                                                           |
| saving       | response lost    | ready + "couldn't confirm" text            | none                                                                                 |

Linear stage routing (`factory-linear-stage-routing.tsx`) sends `expectedFactoryRevisionId`, the published factory revision, not a revision of the routing itself. A newly published pipeline is refused with a reload prompt; two managers who save different routes against the same published revision overwrite each other, and the last save wins. Each load starts a new draft; a save keeps the controls, which show its confirmation.

Retention also has `changed`, `unconfirmed` and `reloaded`: saving is blocked until the limits are reloaded, and reloading keeps only the edited fields. Shortening a limit needs a separate confirmation.

### Settings without a revision

| Machine                            | State lives in                                                  | States and transitions                                                         | Repeat behaviour                                                                                                           |
| ---------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Run concurrency                    | `workspace-concurrency-section.tsx`                             | loading, ready, error; saving                                                  | last write wins                                                                                                            |
| Agent runtime                      | `agent-config-section.tsx`                                      | clean, dirty, saving, field errors; the draft resets when the baseline changes | `saveInFlightRef`; upsert by key                                                                                           |
| Secrets, Linear key                | `secrets-section.tsx`, `linear-key-controls.tsx`                | absent, saved, tested, deleting                                                | upsert and delete by key                                                                                                   |
| Linear status mapping              | `linear-routing-editor.tsx`                                     | saved, edited, saving                                                          | whole mapping sent                                                                                                         |
| Workspace name and avatar, profile | `workspace-avatar-section.tsx`, `workspace-profile-section.tsx` | viewing, editing, saving                                                       | in-flight ref; last write wins; a save refreshes the app shell                                                             |
| Members                            | `workspace-members-section.tsx`                                 | listed, changing role, removing                                                | one action at a time; a new server snapshot replaces local rows                                                            |
| Leave workspace                    | `leave-workspace-section.tsx`                                   | idle, leaving, left                                                            | redirect on receipt; a lost response asks for a check                                                                      |
| Delete workspace                   | `danger-zone-section.tsx`                                       | idle, confirming, deleting, cleanup accepted (202), deleted                    | `inFlight`; an accepted confirmation is reused while cleanup continues; a page loaded meanwhile starts in cleanup accepted |
| Create factory                     | `create-factory-dialog-content.tsx`                             | editing, submitting, slug taken, needs check                                   | shared `inFlight`; no resubmission while a check is needed                                                                 |
| Personal OAuth grant               | `personal-oauth-actions.tsx`                                    | connected, revoking, revoked                                                   | no second confirm after an error; closing re-reads                                                                         |
| Personal Slack account             | `personal-slack-account-panel.tsx`                              | loading, installation states, revoking                                         | `expectedGeneration`                                                                                                       |
| Provider key test                  | `provider-key-verification.tsx`                                 | idle, testing, verified, rejected, unknown                                     | `inFlight`                                                                                                                 |
| Model catalog                      | `model-catalog-picker.tsx`                                      | loading, ready, unavailable                                                    | one module-level request shared by all pickers, cleared on failure                                                         |
| Maintenance tick                   | `maintenance-panel.tsx`                                         | idle, running, result                                                          | server rate limit (429)                                                                                                    |

### Workspace invitations

**State lives in** `workspace-invitations-section.tsx`. **States**: `pending`, `expired` (by a client timer), `accepted`, `revoked`. Create, resend and revoke share one `busyActionRef`. A local mutation overrides the server snapshot while it is newer.

### Factory management

**State lives in** `workspace-factory-management-panel.tsx`. Name and slug fields are `clean`, `draft`, `stale` (server value moved under the draft) or `unconfirmed`, and each write sends the `expected` value. Granting a member is optimistic and rolls back on failure. A factory is `active` or `archived`, with archive and restore as separate commands.

### Sandbox connection and capability check

| From                       | Event / function | To                        | Guard                                              |
| -------------------------- | ---------------- | ------------------------- | -------------------------------------------------- |
| none                       | Save             | connected                 | one pending operation (save, delete, activate)     |
| connected                  | Replace          | replacing, then connected | draft kept on failure                              |
| connected                  | Activate         | active provider           | `expectedRevision`                                 |
| connected                  | Delete           | none                      | confirmation; not the workspace default            |
| check none, success, error | Verify           | running                   | `startingRef`; repository set                      |
| check running              | poll every 2 s   | success or error          | one poll at a time, 10 s limit, aborted on unmount |

A check that has been running for over 1 hour is shown as failed, so Verify is available again. A finished check that no longer matches the setup is marked previous or stale, with a different rule on each surface: onboarding compares repository, agent and sandbox connection for any result; the factory list compares provider and connection revision for any result; the settings and definition section compares the setup only for a passed check, so a failed check from an older connection still shows as the latest one. Files: `sandbox-provider-section.tsx`, `sandbox-capability-section.tsx`, `sandbox-factory-checks.tsx`, `onboarding/steps/verify-step.tsx`.

The Vercel target picker (`vercel-target-picker.tsx`) moves token → teams → project, or to manual ids when the token cannot list targets (422). Each lookup aborts the previous one, and changing the token or team clears later choices.

### Repository setup

**State lives in** `settings/repository-analysis-section.tsx` and `onboarding/steps/repository-step.tsx`. **States**: no repository, `selecting`, `analyzing`, `saving`, profile draft (clean, dirty, or unsaved because it has no id).

Selection is an onboarding PATCH with `expectedUpdatedAt`; a conflict response replaces the local onboarding data. An analysis result applies only if its repository is still the active one. Switching repository, or dropping an unsaved draft in settings, asks for confirmation; in settings the draft also counts for the Workspace page's leave guard (links, shell navigation, reload, Back/Forward). The GitHub panel (`features/github/github-connection-panel.tsx`) applies one refresh at a time and merges it into the latest known repositories.

### Onboarding flow

**State lives in** `src/features/onboarding/onboarding-page-client.tsx`. **States**: a selected step; saving; conflict; completion unconfirmed; dismissed; completed.

| From   | Event / function          | To                                                                       | Guard                                                                                           |
| ------ | ------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| step   | Continue, Skip            | next step                                                                | `saveInFlightRef`, `expectedUpdatedAt`; blocked while a step reports a pending or invalid draft |
| step   | rail click                | selected step at once; saved in the background unless setup is completed | `saveInFlightRef`; a dirty step asks before its edits are discarded                             |
| step   | exit                      | dismissed                                                                | not completed                                                                                   |
| step   | another repository chosen | repository, runtime and verify steps cleared; `in_progress`              | `saveInFlightRef`, `expectedUpdatedAt`                                                          |
| saving | conflict                  | server data replaces local data                                          | none                                                                                            |
| verify | Finish                    | completed                                                                | checklist passed on the server                                                                  |
| verify | response lost             | completion unconfirmed; refresh required                                 | none                                                                                            |

The Linear step keeps the key check as untested, passed or failed; a new key counts as done only after Linear accepts it on that visit; after leaving the step, any saved key counts as done. The runtime step saves changed agent settings before Continue; a key or token that was typed but not saved, for any provider, blocks Continue.

### Onboarding pipeline editor

**State lives in** `onboarding/onboarding-pipeline-editor.tsx`. **States**: clean, dirty, invalid, saving, save unconfirmed. There is no autosave.

| From   | Event / function           | To                          | Guard             |
| ------ | -------------------------- | --------------------------- | ----------------- |
| clean  | edit, add, move, remove    | dirty                       | manager           |
| dirty  | Save                       | invalid, or saving          | client validation |
| saving | receipt                    | clean, with saved stage ids | none              |
| saving | rejected, or response lost | dirty with a message        | none              |
| dirty  | Discard                    | clean (last known pipeline) | confirmation      |

The PUT carries the whole pipeline without a revision, so the last write wins. Stages missing from it are archived: `public.pipeline_stages.archived_at` retires them from the live pipeline, and their slug stays reserved (`archived_stage_slug_conflict`). The editor therefore gives a new stage that reuses the name of a removed or archived stage the next free slug, such as `review-2`. `rewrite_default_pipeline` matches existing stages by id only. A new stage is sent with an id derived from its client key (`submittedStageId`) and stored under it, so repeating a save whose response was lost updates that stage. An id that names another pipeline's stage is replaced with a new one.

### Definition editor and candidate tests

**State lives in** `factory-definition/definition-editor.tsx`, `use-candidate-tests.ts`. **States**: loading, clean, dirty, one pending operation, conflict, write unconfirmed then checked.

A 409 moves to conflict and keeps the edits recoverable in memory. After a lost response the editor reads the draft back before another write. Leaving while dirty prompts. A candidate test action is `pending`, `failed` or `unconfirmed`, until the list shows its effect. The list is read every 2 s while a test of the current activation runs and otherwise every 20 s, only while the page is visible.

### Automations

**State lives in** `factory-automations/automation-editor.tsx`, `automation-admission-panel.tsx`. Editor: `new`, `clean`, `dirty`, with saving, publishing or loading; a conflict offers a rebase onto the saved draft. A create keeps its id (`createAttempt`) across retries. Admission: `enabled` or `paused`, changed with `expectedGeneration`; a newer server control replaces the local one.

### Idempotent form commands

| Machine                        | State lives in                                                 | Request id                                  | When it is replaced                                      |
| ------------------------------ | -------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------- |
| Run export                     | `settings/run-exports-controls.tsx`                            | one per request                             | on a receipt; polls every 5 s while queued or running    |
| Analytics export               | `factory-analytics/analytics-export-controls.tsx`              | one per filter set                          | on a receipt or 410                                      |
| Benchmark comparison export    | `factory-benchmarks/benchmark-comparison-exports.tsx`          | one per comparison                          | on a receipt or 410; a lost response replays the same id |
| Comparison form, routing draft | `benchmark-comparison-form.tsx`, `benchmark-routing-draft.tsx` | keyed by payload JSON                       | payload edit                                             |
| Capture run                    | `capture-run.client.tsx`                                       | one new-suite id per dialog                 | reopening the dialog                                     |
| Calibration set                | `factory-scorers/scorer-governance-controls.tsx`               | one new-set id, `expectedRevision`          | on a receipt                                             |
| Adjudication                   | `factory-scorers/evaluation-governance-controls.tsx`           | keyed by fingerprint                        | payload edit                                             |
| Improvement review             | `factory-proposals/improvement-review-form.tsx`                | stored with its command in `sessionStorage` | on a receipt; a 409 turns the note into an unsent draft  |
| Improvement qualification      | `improvement-run-qualification.tsx`                            | one per dialog opening, 30 s deadline       | reopening; the server allows one validation per revision |
| Failure group review           | `factory-failures/failure-group-review.tsx`                    | keyed by payload                            | payload edit                                             |

### Revision forms

`agent-prompt-form.tsx`, `scorer-form.tsx`, `suite-curation-form.tsx`, `task-curation-editor.tsx` and `benchmark-model-prices.tsx` move clean → dirty → saving → saved, conflict or unconfirmed. An edit sends the expected revision. After a lost response the agent and scorer forms block saving until a check compares the saved revision with the submitted one; the price form re-reads the price and closes if it matches. A new benchmark suite keeps one `newSuiteId` across the saves of a form. A price re-read is dropped when a newer one started (`reloadToken`).

The agent, scorer, suite, task and memory note editors share `usePageLeaveGuard` (`features/factories/use-factory-page-leave-guard.ts`). While one holds unsaved edits it asks, in one dialog, before a link, a shell navigation or factory switch, or browser Back/Forward closes it, and the browser asks before a reload. A saved, cancelled or unchanged editor does not ask.

### Connectors

| Machine                   | State lives in                   | States and transitions                             | Guard                                                                                                                                                                                                  |
| ------------------------- | -------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connector catalog         | `factory-connectors/catalog.tsx` | loading, ready, unavailable                        | keyed by query, aborted on change                                                                                                                                                                      |
| Mappings and intake rules | `setup.tsx`, `resources.tsx`     | choosing, saving, confirming a change or removal   | one action at a time in each section; mapping commands send `expectedGeneration` and `expectedMappingRevision`, connect and disconnect send `expectedGeneration`; intake rules send `expectedRevision` |
| Linear policies           | `linear-policies.tsx`            | loading, ready, failed; each form saves on its own | `expectedRevision`, `mappingRevision`; a lost response asks for a reload                                                                                                                               |
| Delivery history          | `history.tsx`                    | loading, ready, failed; retry scheduled            | remounted per direction; 409 re-reads; an uncertain outbound delivery is observed, not resent                                                                                                          |
| Slack installation        | `slack-access.tsx`               | disconnected, connected, credential unavailable    | `expectedGeneration`; OAuth return carried in the URL                                                                                                                                                  |

### Access and governance forms

Service principals, execution grants, machine tokens, OAuth clients and event subscriptions (`src/features/factory-governance`) are closed → open → submitting → done, conflict or unconfirmed. None sends a request id: an unconfirmed create asks for a reload before another try. Revoking a grant sends the expected version; a 409 or an unexpected receipt marks the dialog stale. Approving always creates a new grant, so the form stays locked while the new grant opens and after an unconfirmed result. OAuth client registration also blocks a second submit after an unconfirmed result; the other create forms show the warning but stay enabled. A one-time secret is held in memory: it stays on screen until Done, even when the page data refreshes, but a browser reload or leaving the page loses it. An event subscription is `pending`, `active` or `revoked`, and "Authorization unavailable" is derived.

### Context sources and memories

**State lives in** `factory-content/content-actions.tsx`. One command at a time in each form or action (register, sync, remove; propose, correct, review, forget); separate actions, such as syncing two sources, can overlap. A memory review and an open edit of the same note exclude each other. A lost response, a 5xx, or an unreadable or mismatched receipt is unconfirmed: a registration asks the user to check Context, a sync is disabled until its refresh action is used, and the other commands ask for a reload but stay enabled. A registration conflict links to the existing source.

### Inbox subscription

**State lives in** `factory-inbox/pending-inbox-subscription.ts`, `inbox-page.tsx`. **States**: loading or checking, ready, offline, unavailable, factory unavailable, error. A result applies only for the latest revision or request sequence; the count is rechecked every 30 s.

### Failure diagnosis, analytics data and comparison schedule

| Machine              | State lives in                             | States and transitions                   | Guard                                                                       |
| -------------------- | ------------------------------------------ | ---------------------------------------- | --------------------------------------------------------------------------- |
| Diagnosis            | `failure-group-review.tsx`                 | idle, sending, requested, stalled, error | at most 60 reads, 3 s apart; the request id is kept until a definite answer |
| Analytics projection | `factory-overview/projection-controls.tsx` | running, paused; rebuilding              | one action; rebuild disabled while rebuilding                               |
| Comparison schedule  | `benchmark-comparison-start.tsx`           | not started, active, paused, canceled    | one action (start or resume); the page refreshes once done                  |
| Adoption             | `improvement-adoption-action.tsx`          | open, pending, complete, error           | pending state                                                               |

### Sign-in form and captcha

**State lives in** `src/components/auth/auth-form.tsx`. **States**: `idle`, `checking` (request id, challenge open or not), `ready` (token), `failed` (error or timeout).

| From             | Event / function        | To                           | Guard                                 |
| ---------------- | ----------------------- | ---------------------------- | ------------------------------------- |
| `idle`, `failed` | submit                  | `checking`                   | submit prevented until a token exists |
| `checking`       | token                   | `ready`, then submitted once | request id not yet submitted          |
| `checking`       | timeout or widget error | `failed`                     | request id equal                      |
| `checking`       | challenge dismissed     | `idle`                       | none                                  |
| `ready`          | token expired or reset  | `idle`                       | none                                  |

**Invariant**: each check submits the form at most once (`submittedRequestIdRef`). A submitted form stays pending until the page navigates.

### Create workspace form

**State lives in** `src/components/onboarding/workspace-onboarding-form.tsx`. **States**: editing, pending, address taken, rejected, unconfirmed. `inFlightRef` drops a second submit; after `unconfirmed` the form refuses to submit again. An address preview applies only to the address that asked for it.

### App shell

| Machine                      | State lives in                                                      | States and transitions                                                                                                                                                           | Guard                                                                                           |
| ---------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| New session dialog owner     | `app-shell/shell-header.tsx`                                        | closed; opened by the user at a location; opened by `?create=1`; dismissed for that URL; recoverable while a URL launch is created in the background, so a failure can reopen it | owner is cleared when user, workspace or location changes                                       |
| Dialog module                | `app-shell/new-session-action.tsx`                                  | not loaded, loading, failed, loaded                                                                                                                                              | attempt number; module cached                                                                   |
| Factory scope                | `app-shell/workspace-scope-context.tsx`                             | published snapshot, or none; last choice in `localStorage`                                                                                                                       | user, workspace and location must match                                                         |
| Route progress               | `ui/route-progress.tsx`                                             | idle, navigating, visible, slow                                                                                                                                                  | a held or download click starts none; ends on usable content, a new route error or Dismiss      |
| Keyboard shortcuts           | `app-shell/workspace-shortcuts-*.tsx`                               | enabled, disabled; suspended; pending prefix                                                                                                                                     | prefix cleared by the next key, a timeout, Escape, blur, a route change or the shortcuts dialog |
| Theme, sidebar width, drawer | `theme-toggle.tsx`, `sidebar-resize-handle.tsx`, `shell-header.tsx` | stored preference; dragging; drawer open for one location                                                                                                                        | storage failures ignored                                                                        |

### Tables and symbols without a state machine

This section describes client state only; database tables belong to the server sections. Stateless or derived: `runs-list-state.ts` (URL parsing and labels), `run-catalog-recovery.ts`, `run-pagination.ts`, `pipeline-save-presentation.ts`, `footer-state` and `action-states` (derived from step data), evidence viewers (`browser-evidence-client.ts`, `visual-proof-evidence-client.ts`: one aborted read per scope, with retry), `navigation-motion.tsx`, `account-menu.tsx`.
