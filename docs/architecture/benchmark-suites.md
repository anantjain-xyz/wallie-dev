# Benchmark suites and task revisions

A suite revision records the exact task revisions it contains. Task and suite
edits append revisions under stable identities.

| Record         | Frozen data                                                               |
| -------------- | ------------------------------------------------------------------------- |
| Task           | Factory, source run and session IDs, and copied run provenance            |
| Task revision  | Name, acceptance criteria, tags, and replay eligibility with its reason   |
| Suite revision | Name, purpose (`regression` or `holdout`), and selection tags when used   |
| Suite member   | Exact task revision, with one entry per stable task ID per suite revision |

## Save and read revisions

- Factory managers save through service-role RPCs. Each edit provides the
  current revision ID. A stale edit returns `PT409` so the caller can reload.
- A new suite carries an ID its client chose and keeps while the form is open
  (`p_new_suite_id`). Saving it again after a lost response returns the suite's
  first revision, even if the matching tasks changed since. The same ID with
  another name, purpose or selection returns `PT409`.
- Specify task revision IDs to curate a suite explicitly, including an empty
  suite. Specify tags to select the latest revision of each task that has every
  requested tag. The save writes those members in the same transaction.
- Read `factory_benchmark_suite_members` by suite revision ID. Follow
  `task_revision_id` for the criteria and eligibility saved with that suite.
- Factory access controls all reads. Composite foreign keys keep suites and
  members in the same workspace and factory.

## Source evidence

The task copies source IDs and run metadata at creation. The capture keeps
that provenance if the source run changes or is removed. Tasks begin as
`unverified` when eligibility is unknown. Replay requires separate checks of
retained inputs and current access to their contents.

## Capture a historical run

- A factory manager opens **Add to benchmark** on a finished run. The preview
  reads the original request, effective checkout, and exact definition and
  context receipts. The rendered prompt receipt records its digest.
- Capture checks the historical Git reference and current access to recorded
  context before assigning eligibility. Missing inputs leave an inspectable
  task with a reason. Replay will verify retained bytes again when it restores
  the task. Historical image inputs without an integrity receipt make the
  task ineligible.
- The capture command writes the task and suite membership in one transaction.
  Adding the same run to a suite returns its existing member. An explicit
  addition copies the suite's latest frozen members before appending the new
  task revision. If the previewed task or suite changed, the save returns a
  conflict so the manager can review the new revision.
- Private input receipts keep references and digests. Original prompt and
  context bodies stay under their existing retention and access controls.

## Curate a suite

- Open **Benchmarks** and select a factory. Use tags to collect tasks by work
  type and set the suite purpose to **Regression** or **Holdout**.
- Open a suite revision to inspect its members, criteria, and recorded
  eligibility. Use revision history to inspect a previous selection.
- Editing a task saves a new task revision. To change a suite's criteria,
  select that task revision and save the suite. The previous suite revision
  remains available with its original criteria.

## Restore captured inputs

The server-side replay boundary accepts an exact task revision, an authorized
factory manager, and an explicit utility sandbox connection. It verifies live
access to the source session, Git repositories and selected context before
restoring. Revocation, source erasure, missing records, and digest mismatches
stop restoration. A retained ref must still resolve to the captured commit. A
historical SHA without a named ref must be fetched by SHA from the same
repository. A manual retry can also require the original private Git bundle.

| Input                              | Verification                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------- |
| Checkout and optional retry bundle | Exact retained ref or commit, private bundle digest, final commit and Git tree              |
| Original request and definition    | Admission prompt bytes and canonical definition digest                                      |
| Context, feedback and predecessors | Canonical manifest and the original fingerprints for selected bodies and repository commits |
| Skills and agent prompt            | Exact scoped revisions and independently checked digests                                    |

Feedback covers reviewer batches, earlier reviewer notes, and the evidence
recorded for an automatic CI or review-comment repair.

Verified text is staged in a private temporary file outside the checkout.
Read-context repositories are exported at the recorded commits. The restoration
receipt identifies the task revision, source attempt, checkout and tree, staged
bundle digest, original renderer and runtime identity, and reproducibility
limits. The receipt contains no prompt or context bodies. Wallie only returns
the restored files to the authorized server operation. It removes the temporary
bundle and stops the sandbox when that operation ends.

The original task prompt is available when its admission receipt survives.
The historical rendered prompt is digest-only. The receipt reports missing
rendered bytes, renderer version drift, unverified model aliases, and unknown
runtime versions separately. The [saved repository setup](agent-harness.md#saved-repository-setup)
that a run received is part of those missing rendered bytes: its text is not
retained, so restoration and benchmark trials do not include it, for any
candidate. The receipt identifies the actual utility provider and
connection revision, with an explicit limit when either differs. Requested candidate changes are identified
explicitly and do not replace the restored baseline. Restoration opens no PR,
updates no ref, and starts no agent.

For the read-only Vercel smoke, use credentials for a dedicated sandbox test
project and the archived fixture in the existing Wallie repository:

```sh
node --env-file="$WALLIE_VERCEL_SMOKE_ENV" \
  --import ./scripts/register-server-only.mjs --import tsx \
  scripts/smoke-benchmark-replay.ts \
  refs/heads/wallie/checkpoints/5ba156cc-ba2e-40a8-87e8-29e383ef815d/538c7db75b663a795d8ce6fde06b98b4d42ed3e4 \
  538c7db75b663a795d8ce6fde06b98b4d42ed3e4
```

The smoke verifies the same tree and bundle receipt in two fresh sandboxes.
It confirms the original sandbox is stopped and its source removed before
starting the second.

## Isolate replay tools

| Policy profile      | Tool behavior                                                                                            |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| `blocked`           | Deny every call.                                                                                         |
| `recorded_fixtures` | Serve an approved, pinned fixture for an exact tool read. Deny other calls.                              |
| `isolated_test`     | Serve an approved, pinned local response for an exact recognized operation, including a simulated write. |

- Each execution pins the task revision, restoration receipt, and policy
  revision. Wallie records the decision before returning a denial or the
  digest-checked fixture bytes. Revocation stops future fixture responses.
- Trusted restoration uses repository-scoped read credentials and GitHub-only
  egress. Before the trial can run, Wallie removes the checkout remote, verifies
  Vercel's `deny-all` policy, and rechecks access. Trial commands cannot inject
  environment variables. The replay broker has no production transport.
- The isolated runtime receives approved task context for local processing.
  Snapshot exports contain IDs, digests, and qualification codes. Private
  context, raw fixture responses, endpoints, and credentials are outside that
  export.

Run the hosted smoke with the dedicated Vercel test project:

```sh
node --env-file="$WALLIE_VERCEL_SMOKE_ENV" \
  --import ./scripts/register-server-only.mjs --import tsx \
  scripts/smoke-benchmark-replay-isolation.ts
```

## Run one isolated trial

- Admission pins the task revision, policy and approved fixture, Vercel connection,
  and runner version. The internal session uses the ordinary queue and exact
  job/run claim. Updated Node and Workerd workers opt in to benchmark claims.
- The worker rechecks current access as the admitted actor. The
  `recorded-fixture-v1` runner reads a pinned Git blob in the sealed sandbox,
  commits its result locally, and validates the produced commit and tree.
- One terminal transaction binds the restored input receipt, approved tool
  response receipt, private artifact and checkpoint to the exact attempt.
  Cancellation or an expired claim prevents a late result from being adopted.
- Trial sessions stay outside production session numbers, totals, notifications,
  scorer sampling, and Git or pull-request publication.

Run the live fixture against disposable Supabase and the Vercel test project:

```sh
WALLIE_BENCHMARK_TRIAL_SMOKE_WORKDIR=/path/to/disposable-supabase \
  node --env-file="$WALLIE_VERCEL_SMOKE_ENV" node_modules/vitest/vitest.mjs \
  run src/lib/factory-benchmarks/trial-live.fixture.test.ts
```

The fixture uses anonymous read access to the archived public Wallie ref.
It checks the private bundle in Storage and removes the temporary trial data.

## Freeze a comparison

- An experiment pins the suite revision, replay policy revision, and exact
  candidate factory revisions. In the suite’s comparison form, choose the
  model, harness, worker runtime, and whole factory revision for each side.
- Qualified comparisons use exact OpenAI model snapshots through Codex or
  OpenCode, or OpenRouter models through OpenCode only, with Vercel. A provider-unpinned model is compared only while its
  reported identity stays constant; see [model identity](#model-identity). A capability check must match the repository, harness,
  native model ID, and active connection. Managed live replay uses the Workerd
  runtime and a digest-pinned image. A repository
  mismatch with an eligible task, unresolved stage, unavailable skill, remote
  tool, or unsupported runtime blocks a new freeze.
- The baseline and candidate positions retain the definition digest, model and
  harness IDs, capability receipt, connection revision, CLI version, and
  toolchain digest. The check qualifies the configured tools. Actual replay
  results require a runner that uses those exact pins. The recorded-fixture
  scheduler rejects comparisons with these pins.
- The freeze command materializes one identity per task, candidate, and
  repetition. Repeated candidates share the planned seed for each repetition.
  Each cell retains its exact task revision, timeout, and recorded eligibility.
- A trial runs for its frozen timeout, up to 30 minutes. The worker's dispatch
  deadline and the session execution budget can end it earlier. The trial keeps
  the resulting deadline, and its evidence reports the time the run was given.
  Stall recovery also waits for that long, and at least three minutes.
- The trials table lists trials by task, then configuration, then repeat.
- The receipt reports expected, materialized, eligible, and ineligible counts.
  Unverified tasks count as ineligible and keep their recorded status in the
  matrix. A matching retry returns the same comparison. Scheduling uses these
  frozen identities as the input to trial admission.

## Schedule a frozen experiment

Factory managers use `GET` and `POST` at
`/api/workspaces/{workspaceId}/factories/{factoryId}/benchmarks/experiments/{experimentId}/schedule`.
`GET` returns the schedule state, trial counts, known spend, outstanding
reserves, and counts of attempts with unavailable spend.

Freezing doesn't admit any trials. On a comparison for an active factory,
open **Schedule API details** to get the scoped endpoint and, for a qualified
comparison, its exact frozen inference connection revision. Use a signed-in
factory manager session and start with `GET`. If no schedule is configured,
review the frozen pins and an approved budget before sending `POST` with
`Content-Type: application/json`. A successful `configure` activates the
schedule immediately. If the exact pinned inputs are no longer available, do
not substitute their current revisions; prepare a new comparison instead.

| `POST` action | Behavior                                                                              |
| ------------- | ------------------------------------------------------------------------------------- |
| `configure`   | Save the schedule's pins and limits. An exact retry reads the existing schedule.      |
| `pause`       | Stop new admissions and claims. Already claimed executions can finish.                |
| `resume`      | Continue with the same pins, limits, and queued trial identities.                     |
| `cancel`      | Permanently stop admission and retire the experiment's queued and running executions. |

Configure with `runnerRevision` set to `recorded-fixture-v1`, a connected
Vercel revision, and one approved `tool_read` fixture key per eligible task
revision. Supply an execution reserve, an evaluation reserve, a budget, a
factory concurrency limit, and a maximum number of admitted trials.

The recorded runner exercises the frozen matrix through the isolated fixture
path. The matrix describes the planned factory revision, model, harness, and
runtime. Each execution records its actual runner revision and worker runtime.

To run a qualified OpenAI comparison, configure `openai-responses-v1` with its
pinned inference connection; for OpenRouter candidates, configure
`openrouter-chat-v1`. Each needs its pinned inference connection, a positive execution reserve, and a blocked
replay policy. The pinned connection must belong to the runner's provider. See [qualified live replay](./qualified-benchmark-replay.md).

For `configure`, include these fields with explicitly approved values:

| Field                     | What to send                                                            |
| ------------------------- | ----------------------------------------------------------------------- |
| `action`                  | `"configure"`                                                           |
| `runnerRevision`          | The runner that can use the exact frozen inputs                         |
| `maxAdmittedTrials`       | An integer from 1 to 10,000, no higher than the approved trial count    |
| `factoryConcurrencyLimit` | An integer from 1 to 100, set to the approved concurrency limit         |
| `budgetLimitUsd`          | The approved admission budget for execution plus evaluation             |
| `executionReserveUsd`     | Reserve per execution; positive for live replay and no more than budget |
| `evaluationReserveUsd`    | Reserve per evaluation                                                  |

The live runner also needs `inferenceConnectionRevision`. The fixture runner
instead needs `sandboxConnectionRevision` and `taskFixtures` (one
`{ "taskRevisionId": "...", "fixtureKey": "..." }` per eligible frozen task
revision). Fixture replay isn't a substitute for qualified live execution.
After configuring or resuming, use `GET` to confirm the state and inspect
admission, held reserves, and unavailable costs.

- Node and Workerd run the same bounded reconciliation. Admission reserves
  spend and enqueues the exact frozen trial identity in one transaction.
  Worker recovery retires interrupted attempts. Reconciliation can then
  admit a different eligible cell within the limits.
- The shared claimant gives ready production jobs priority. Multi-slot
  workers and workspaces preserve capacity for production. A shared cap
  bounds concurrently claimed benchmark jobs within a factory.
- A reservation fits when the budget covers reported execution and evaluation
  spend, outstanding reserves, and the proposed reserve. Evaluation work can
  reserve against the same budget by exact attempt ID before invocation.
- Reconciliation records measured or estimated spend once for each terminal
  attempt, including failures. An attempt that never starts releases its
  reserve. When a started attempt has unavailable spend, the full reserve
  stays held. Late charges can exceed the budget and leave no capacity for
  further reservations. This is an admission limit, not a hard cap on provider
  charges. Do not use it when a guaranteed spend ceiling is required.

## Score a frozen comparison

- Choose published scorer revisions and an evaluation budget when freezing the
  comparison. The saved revision IDs and ceiling stay fixed when an operator
  publishes a new rubric. Both freeze commands accept an optional
  `evaluation` object with `scorerRevisionIds` and `budgetLimitUsd`.
- The evaluation queue checks retained output and reserves each judge attempt
  against both the evaluation ceiling and the experiment budget. A zero
  evaluation ceiling prevents paid calls.
- The judge reads the exact retained artifact or validation output. Missing
  private diffs or media produce an explicit evidence disposition. The judge
  does not publish benchmark output to obtain evidence.
- The evaluation projection keeps every eligible trial and selected revision
  in its denominator. It exposes pending and unavailable results and reports
  execution and evaluation spend, outstanding reserves, and unavailable costs.

## Inspect and export a comparison

Open **Frozen comparisons** on the selected suite revision. The comparison
links back to that revision and lists the frozen candidate configurations and
scorer revisions. Factory managers can read and export comparisons from active
and archived factories they can still manage.

- The planned count includes every materialized task, candidate, and
  repetition. Excluded trials stay visible alongside eligible trials.
  Pending, running, and terminal counts reconcile to the eligible count.
- Quality counts use the full eligible denominator for each exact scorer
  revision. The latency sample count covers trials with observed start and
  finish times. Trial rows include the seed and any recorded exclusion or
  failure reason.
- Spending covers execution, evaluation, and both together. It reports
  measured and estimated amounts, outstanding reserves, and holds for
  attempts with unavailable cost. The available amount is a subtotal when
  a trial has unknown charges.

Use **Create result export** to preserve the comparison at the captured time. The
JSON manifest includes all frozen trial IDs in order, the scorer revisions,
the totals, and directories for the numbered trial and candidate parts.
Download each part and verify its byte count and SHA-256 against the manifest.
The trial parts together contain one row per manifest trial ID. The candidate
parts contain every frozen configuration and its totals. Suite edits and
later trial state changes leave an existing export intact. Only the requester
can download it, with current factory manager access, for 24 hours after
capture.

The API base is `/api/workspaces/{workspaceId}/factories/{factoryId}/benchmarks`.

| Request                                                                        | Parameters and result                                                                                                                                   |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /comparisons`                                                             | Filter by `suiteRevisionId`. Pass the cursor's `createdAt` and `experimentId` as `beforeCreatedAt` and `beforeExperimentId`.                            |
| `GET /experiments/{experimentId}/comparison`                                   | Use `trialsAfter` with `limit` and `afterCandidateKey` with `candidateLimit` to page independently. The totals always cover the full matrix.            |
| `POST /experiments/{experimentId}/exports`                                     | Send `{ "requestId": "<uuid>" }`. Reuse the ID to retry the same capture. The receipt gives the export ID, expiry, and trial and candidate part counts. |
| `GET /experiments/{experimentId}/exports`                                      | List the caller's unexpired exports. Pass the cursor's `capturedAt` and `exportId` as `beforeCapturedAt` and `beforeExportId`.                          |
| `GET /experiments/{experimentId}/exports/{exportId}`                           | Download the manifest.                                                                                                                                  |
| `GET /experiments/{experimentId}/exports/{exportId}/parts/{ordinal}`           | Download a numbered trial part.                                                                                                                         |
| `GET /experiments/{experimentId}/exports/{exportId}/candidate-parts/{ordinal}` | Download a numbered candidate part.                                                                                                                     |

## Compare cost and quality

The cost and quality frontier uses a selected frozen scorer. Its default policy
requires at least an 80% pass rate and two resolved trials. Choose different
thresholds on the comparison page to share a view of the same frozen matrix.

Each candidate needs exact runs and resolved outcomes for the same eligible
task revisions, seeds, repetitions, and deadlines. Successful trials require
a pass or fail from a comparable judge. Exact executed failures and timeouts
count as non-passes. The table reports cancellations, absent or pending
scores, unmatched executions, and exclusions with their coverage counts.

The cost axis is mean USD per eligible trial. It includes execution and every
started attempt for the selected scorer, including failed attempts and
retries. The existing comparison totals include all selected scorers.
Estimated dollars, reserved spend, and measured tokens have their own
provenance. A candidate needs complete measured or priced dollars to enter
the frontier. Estimated dollars still exclude a candidate.

### Model identity

Each provider in the inference registry declares where the observed model
comes from and whether its model IDs are `pinned` or `provider-unpinned`.
The relay reads only `response.model`; the database registry also defines
`modelVersion` and `model+fingerprint`, which no provider uses. OpenAI is
`response.model` and `pinned`: every request must report the requested
snapshot, exactly as before, and pinned candidates carry no identity fields.
OpenRouter is `response.model` and `provider-unpinned`, with no fingerprint.
OpenRouter may serve one model ID from several upstream hosts; Wallie neither
pins nor records the host, so OpenRouter results measure the model under the
routing OpenRouter applies to the benchmark key. Routing preferences saved on
the OpenRouter account or key still apply, so give the benchmark key and the
key production sessions use the same settings. A host change is not an
identity change; a change of the reported `model` is.

A provider-unpinned model ID names a model the provider can change without a
new ID. Requests through such a provider may report a different model. Each
request records the observed model. The database can also store a fingerprint,
where a missing one is its own value, but the relay sends none. The trial
receipt records a `single` identity (one model and fingerprint pair) or a
`mixed` one. A response that reports two models makes its request count as
two identities, so its trial is always `mixed`.

For each provider-unpinned candidate the frontier reports `modelIdentity`: the
number of distinct identities across its resolved trials, and whether that is
exactly one. When the identity changed, the candidate is excluded with
`model_identity_changed`, is never recommended, and routing evidence for it is
`evidence_unavailable`. The stage filter still applies. Fingerprint semantics
are not documented upstream, so this check is best effort: a fingerprint change
may not mean a model change, and an unchanged fingerprint does not prove the
model is the same.

A trial's execution cost is **priced** when the execution has no measured or
estimated dollars, the trial recorded measured token usage, and the candidate
has a pinned workspace price. Priced cost is the trial's measured tokens times
that price. Judge dollars stay measured. A candidate's mean is labelled priced
when any contributing trial is priced; the frontier's policy revision is
`measured-or-priced-usd-v2`. Priced cost never counts as measured spend: the
schedule's budget, reserves, and comparison spending totals are unchanged.

## Model prices

Workspace owners and admins enter a model's price in USD per million tokens.
OpenRouter models are priced the same way, under their full key, for example
`openrouter/deepseek/deepseek-chat-v3.1`. OpenRouter lists prices in USD per
token (`pricing.prompt`, `pricing.completion`, `pricing.input_cache_read`);
multiply by 1,000,000 before entering them. An OpenRouter price can differ by
upstream, and cache-write tokens have no separate price: Wallie bills them as
input.
Wallie seeds no prices. Each save appends an immutable revision keyed by the
workspace and the candidate's exact canonical model key (for example
`openai/gpt-4.1-2025-04-14`). A revision records the input price, an optional
cached-input price, the output price, a source note, its author, and its time.
Saves send the current revision number, and a stale save returns `PT409`.
Workspace members can read prices. Only workspace deletion removes them.

| Recorded token category                        | Price used                                                  |
| ---------------------------------------------- | ----------------------------------------------------------- |
| Input tokens                                   | Input price                                                 |
| Cached input tokens, when usage separates them | Cached-input price, or the input price when none is entered |
| Output tokens, including reasoning tokens      | Output price                                                |

The live relay records each request's input and output tokens and, when the
provider reports them, its cached-input and reasoning token counts. The trial's
inference receipt sums each detail only when every request in the trial
reported it; otherwise the detail is unknown, never zero. Priced cost bills
the cached count at the cached-input price, and the rest of the input at the
input price, only when the trial's inference receipt is complete (no request
has unavailable usage) and its input and output totals equal the run's token
counts being priced. Otherwise, including when the cached count is unknown, as
for trials recorded before Wallie kept it, every input token is billed at the
input price, so
priced cost is an upper bound when the provider charges less for cached input.
Reasoning tokens are part of output tokens and are billed once, at the output
price; Wallie records them for reporting only. Missing or partial token usage
leaves the trial's cost unavailable, never zero. Prices have at most six
decimal places. Token counts times prices divided by one million are exact,
with at most twelve decimal places, so
Wallie does not round a trial's priced cost. Means use the same exact decimal
division as measured cost.

Freezing a comparison pins the current price revision for each candidate's
model. Later price saves never change an existing comparison. A comparison
frozen before a price was saved keeps unavailable cost. To get priced cost,
save the price and freeze a new comparison.

On a finished comparison page, the **Model prices** section lists each exact
model key on the current page of configurations. It shows the price this
comparison pinned, the workspace's current price, and what the difference
means for this comparison. When a newer price was saved after the freeze, it
shows both sets of rates: the ones used by this comparison and the current
ones for future comparisons. Owners and admins enter or update a price there
(input, optional cached input, and output per million tokens, plus a source
note); other members see it read only. If a save fails or conflicts, the
dialog reloads the stored price and revision and keeps the typed values. If
prices cannot be read, the section says so and offers a retry; the rest of the
comparison still renders. A "Cost unavailable" cell, a verdict
that ranks nothing for lack of cost, and a routing draft rejected for missing
cost each link to that section. Cost cells label each mean **Measured** or
**Priced**, and priced cells add "Tokens measured in each trial × the price
entered on {date}". The routing draft evidence panel in Factory definition
labels a version 2 receipt's cost as priced.

| Request                                                                   | Parameters and result                                                                                                                                          |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/workspaces/{workspaceId}/benchmark-model-prices?modelKey={key}` | Returns the current `price` or `null` and whether the caller `canManage` prices. Prices are decimal strings.                                                   |
| `PUT /api/workspaces/{workspaceId}/benchmark-model-prices`                | Send `modelKey`, `expectedRevision`, `inputUsdPerMillion`, `cachedInputUsdPerMillion` (or `null`), `outputUsdPerMillion` as decimal strings, and `sourceNote`. |

Send `expectedRevision: 0` for a model's first price and the current
`price.revision` afterwards. A save based on an older revision returns HTTP 409;
reload the price before retrying. A freeze and a price save for the same model
never interleave: every candidate of one model in a comparison pins the same
revision.

The frontier contains configurations for which the eligible candidates offer
no cheaper matching quality and no better quality at the same cost. The
recommendation favors the cheapest qualifying frontier point and reports its
cost provenance. Equal cost and quality share the recommendation. The
recommendation reason codes keep their original names, such as
`lowest_measured_cost`, when the winning cost is priced. The table gives the reason for
each exclusion, the underlying counts, and the observed range for complete
repetitions over the same task set. These ranges describe the repetitions
that ran. Routing and approvals remain separate operator decisions.

The live OpenAI and OpenRouter relays record provider token coverage but no
provider dollar cost, including OpenRouter's reported `cost`. Without a pinned price, the cost and recommendation
for those candidates stay unavailable.

### Rollout

Apply the priced-cost migration and deploy the app together. The frontier
response changed shape (policy revision `measured-or-priced-usd-v2`) and its
contract is strict on both sides, so while the database and the app run
different versions the Benchmarks frontier view shows its error state. Nothing
is written in that window. Once a routing draft based on priced cost has been
saved (a version 2 receipt), do not roll the app back past this change: earlier
versions cannot read that receipt.

## Inspect trial evidence

Open a trial row to see its frozen task, configuration, repetition, and
checkout. The original run and replay output show their own commit and tree
identities. Browser evidence requires the corresponding exact run, attempt,
validation plan, receipt, and retained bytes.

- The output diff is a bounded capture of the two exact commits in the
  replay sandbox. Older trials and unsupported changes can lack a diff.
- Qualified runs can retain paginated, redacted activity. Recorded fixtures
  run a fixed operation and have no conversational transcript.
- Score explanations refer to the selected scorer revision and its exact
  retained output. Current access and retention checks govern metadata,
  transcript pages, and downloads, including saved links.

## Qualify replay

Use the [local replay qualification fixture](../development/verification.md#benchmark-replay-qualification) and the
[production rehearsal runbook](benchmark-qualification.md) to verify isolation, recovery, and frozen result accounting.
