# Factory scorer evaluation

Each run uses the scorer revision IDs pinned by its session's factory
definition. A sampling policy belongs to one of those revisions. A factory
manager can append policy revisions with an expected revision number.

## Policy and eligibility

| Field             | Rule                                                              |
| ----------------- | ----------------------------------------------------------------- |
| Rate              | Integer basis points from 0 to 10,000                             |
| Seed              | Stable text used with the run UUID to compute the draw            |
| Terminal statuses | Success, error, or canceled. The default cohort includes success. |
| Stages            | Optional list of stage UUIDs in the factory                       |

The sampler checks the terminal status, stage, and retained evidence first.
It then compares a SHA-256 draw with the policy rate. Keeping the seed and
increasing the rate preserves membership for runs that already fell below
the lower rate. A new policy revision records a separate cohort.

Each policy and run pair has one immutable receipt. The receipt records the
attempt, pinned definition, finish time, commit when available, and evidence
references. Unsupported lineage, missing evidence, and withheld evidence
produce explicit exclusions. Command reports must match the frozen validation
plan and the exact input and final commit and tree.

## Live sampling and backfill

- The worker reads committed `run.finished` observations. Each observation uses
  the latest policy that existed when Wallie recorded it. The sampler advances
  through committed transaction IDs so a late commit cannot be skipped.
- Service-only backfill uses an explicit policy revision and a fixed exclusive
  finish time. The first page freezes the set of committed transactions.
  Continue with the returned run ID, finish timestamp, and signed horizon.
  Forward the timestamp strings unchanged to preserve their precision.
- Repeat a page with the same inputs to reuse its receipts. Start a new
  traversal to include runs that committed after the previous horizon.
- Candidates equal eligible plus excluded. Eligible includes sampled and
  unsampled runs. Sampled counts measure admission to the sampled cohort.

## Evaluation queue

Each sampled receipt can create one evaluation job for its run and scorer
revision. The job pins the receipt and target commit. Sampling another policy
revision for the same run and scoring rules reuses the existing job.

| Event                              | Queue behavior                                                                             |
| ---------------------------------- | ------------------------------------------------------------------------------------------ |
| Claim                              | Reserve one workspace slot and issue a 90-second lease with a new attempt ID.              |
| Retryable failure or expired lease | Retain the attempt and schedule a retry with backoff. The job allows up to three attempts. |
| Permanent failure or cancellation  | Close the job and retain attempt history.                                                  |
| Pause or factory archive           | Keep queued jobs and hold new claims. Active attempts keep their existing leases.          |

An attempt can settle only its own current, unexpired lease. An expired or
canceled attempt cannot complete another worker's claim. The worker can
recover leases in both Node and Cloudflare.

Workspace owners and admins can pause the evaluation lane or set its
concurrency limit. Factory managers can cancel scoped jobs. Evaluations have
their own locks and capacity. Production runs, publication, and human
review continue through their existing commands.

## Judge execution

Workspace owners and admins can configure a dedicated OpenRouter judge
through `/api/workspaces/[workspaceId]/evaluation-lane/judge-profile`.

| Method   | Purpose                                                                                                                                               |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | Read the current profile revision and approved media types.                                                                                           |
| `PUT`    | Save the model, provider route, and media permissions against `expectedRevision`. Supply a dedicated API key to enable the profile or rotate its key. |
| `DELETE` | Revoke the active key against `expectedRevision` and retain prior profile metadata.                                                                   |

The dedicated key is encrypted and kept outside production credential
bindings. A worker can claim judge work when the workspace has an enabled
profile. Wallie releases the key once per attempt after checking the current
lease, profile, evidence references, and retention state.

The judge reads only the sampled evidence for the exact run and commit.
Snapshots and reports retain their private paths. The worker verifies the exact
bytes before it sends inline media. Commit comparisons reject missing changes
and comparisons that differ from the accepted checkpoint.

The request uses one approved provider route with no fallback. Wallie asks for
structured output and validates the score and any cited locations. Rubrics and
evidence enter the model as data. The judge has no tools or production write
access. Wallie applies the pinned thresholds after parsing the score.
[OpenRouter structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs)
· [OpenRouter provider routing](https://openrouter.ai/docs/guides/routing/provider-selection)

The adapter bounds text to 96 KiB, screenshots to 1 MiB, and recordings to
8 MiB and 30 seconds. A missing, unsupported, malformed, or unavailable input
or answer produces an explicit non-passing state. The invocation records
the model, worker runtime, evidence digest, and typed candidate result.
Temporary evidence outages use the queue's retry limit. Cancellation and
lease expiry close the owning invocation without adopting a candidate.

## Evaluation receipts

Wallie records one immutable receipt when an evaluation attempt settles.
The receipt pins the job, attempt, target commit, scorer revision, and
original sample. An authorized invocation also pins the judge profile and
the digest of the evidence the worker prepared. A worker can settle only
the exact current attempt before its lease expires. Duplicate or late
completion cannot add another receipt or change the recorded result.

| Usage provenance | When Wallie records it                                       |
| ---------------- | ------------------------------------------------------------ |
| Measured         | The provider reports the paired token counts or billed cost. |
| Estimated        | A trusted writer supplies the estimate and its revision.     |
| Unavailable      | The attempt completes without that measurement or estimate.  |

Tokens and cost each have their own provenance. An unavailable amount stays
null and leaves its job total unavailable. A recorded zero remains a known
amount. Cancellation and lease recovery keep the attempt's timing and
identity even when usage is unavailable. Production execution budgets use
their existing usage records.

Authorized factory readers can open the bounded attempt history at
`GET /api/workspaces/[workspaceId]/factories/[factoryId]/evaluations/[evaluationId]`.
Use the evaluation job ID in the path. Wallie checks the run's current
visibility and withholds explanations and evidence locations when the
underlying evidence is no longer readable.

## Scorer presets

Factory managers can copy a shipped version from **Scorers → New scorer**.
The copy fills the draft name, rubric, evidence requirements, and scoring
settings. It leaves **Identifier** blank; saving with a blank identifier
generates one from the scorer name. Select **Reset to preset** to revert the
current draft to those values, which also clears a custom identifier. Edit the
draft and select **Create scorer** to save its first revision, then pin that
exact revision in Runtime & Releases. A new copy starts from the shipped
version each time.

| Version 1 preset                | Required evidence      | What the judge checks                                        |
| ------------------------------- | ---------------------- | ------------------------------------------------------------ |
| Correctness                     | Code diff and artifact | Whether the change supports the intended behavior.           |
| Verification                    | Validation report      | Whether relevant checks ran and passed for the exact commit. |
| Scope                           | Code diff and artifact | Whether material changes belong to the requested work.       |
| Redundant tests and scaffolding | Code diff              | Whether new coverage or setup adds a distinct test outcome.  |

The redundant-test preset distinguishes a regression test that detects a
previously uncaught behavior from an assertion that repeats existing coverage
or uses unrelated setup. Findings cite the relevant lines in the exact diff.
Ambiguous context and unsupported diffs produce an inconclusive receipt with
a reason. Presets use the same sampling and binding controls as custom rubrics.

## Scorer trends

Open **Scorers** for a rubric revision and its sampling policies. **Analytics**
also lets you select a scorer revision. Each trend covers one policy revision
and a UTC date range. Different rubric or policy revisions have separate totals.
Use the older revision and cohort links to browse earlier options.

| Count     | Population                                                 |
| --------- | ---------------------------------------------------------- |
| Candidate | Runs with a sampling receipt for the selected policy.      |
| Eligible  | Candidates that meet the policy and evidence requirements. |
| Sampled   | Eligible runs selected by the deterministic draw.          |
| Usable    | Sampled runs with a typed score.                           |
| Decided   | Usable results that pass or fail the rubric thresholds.    |

A numeric result between thresholds is usable and remains inconclusive.
Pass rate divides passed results by decided results. The mean uses typed
numeric scores for the selected rubric revision. A missing denominator or
mean displays as unavailable.

A canceled evaluation counts as skipped, including a job canceled before its
first attempt. Earlier snapshots keep the state recorded at their cutoff.

The chart, table, and result filters use one signed cohort snapshot. Open a
run to inspect the exact attempt used in that snapshot. The run page also shows
sampling exclusions and unsampled decisions. Evidence links check current
access and retention, while the historical verdict remains visible. A recording
citation opens the retained asset at the cited time.

## Scorer health and review

Scorer health shows the selected cohort's coverage and evaluator errors over
settled results. A factory manager can pause the scorer across its rubric
revisions. Sampling continues and records when a pause prevents admission. New
claims and retries wait while the scorer is paused, and active attempts can
settle or recover. Resuming opens future admission. **Pause history** retains
the actor and time for each change, and each skipped admission records the
pause revision that applied.

Open an exact attempt from **Runs** to confirm or dispute its verdict. The
attempt's recorded stage approval policy determines who can adjudicate. A
dispute can include an expected result. The model verdict and reviewer
decision each keep their own record. Production approval follows its existing
stage requirements.

Factory managers can publish a calibration set version with a rubric revision
and up to 40 adjudications. Use **Load older calibration cases** to browse past
the first page. Each set version links to its pinned rubric and exact saved
adjudications. Editing an existing set preserves its rubric pin. Managers can
also re-evaluate the original commit under a newer revision of the same scorer
when the required evidence remains available.
The new job links to the earlier attempt and appears in the run's evaluation
history. Online cohort totals use the original sampling decisions.

## Enrollment and rollback

1. A workspace owner or admin reads the current judge profile and saves the
   chosen model, explicit provider route, and permitted media types against
   its revision. Use a dedicated key and record the returned profile ID.
2. A factory manager saves a scorer revision with its evidence and score
   requirements. Create a sampling policy for that revision through the
   service-side `save_factory_scorer_sampling_policy` command. Start with a
   single controlled stage and a sampling rate appropriate to the canary.
3. Bind the exact scorer revision in the factory definition, run its current
   capability check, and publish the definition. Run one canary session with
   the required evidence and complete its normal human approval. Record the
   definition, rubric, and policy revisions used by the run. [Factory definition activation](factory-definition-activation.md)

| Action                                            | Effect                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pause the scorer from **Scorers → Scorer health** | New sampled admissions are skipped and queued claims wait. Active leases can finish. Resume admits future samples and releases queued work.                                                                                                                                                        |
| Pause the workspace evaluation lane               | A workspace owner or admin can use `PUT /api/workspaces/[workspaceId]/evaluation-lane` to hold claims for every scorer.                                                                                                                                                                            |
| Revoke or replace the judge key                   | Use the judge-profile endpoint with the current profile revision. Revocation blocks future credential release. Both also stop pending [failure diagnoses](factory-diagnosis.md), which use the same key. Restoring a previous model and route creates a new profile revision with a dedicated key. |
| Roll back a rubric binding                        | Activate a previously published factory definition with an eligible capability receipt. New sessions use that revision. Existing sessions retain their admission pin, and cohorts retain their original sampling policies and results.                                                             |

The bounded judge smoke uses `openai/gpt-4.1-mini` with the `openai` route and
text artifact evidence. The release fixture validates the request and receipt
with synthetic provider responses. For hosted enrollment, capture one
controlled run with the configured provider and retain the following evidence.

- The profile revision, explicit route, exact attempts and commit, pinned
  rubric and policy revisions, and retained artifact citation.
- The settled verdict, evidence digest, worker runtime, and usage provenance.
  Record missing token or cost measurements as unavailable.
- The signed-in trend and run detail for the exact score, the normal human
  approval receipt, and confirmation that replay keeps one evaluation.

Keep credentials and evidence bytes out of the enrollment record. The local
qualification command and its failure and cancellation checks are in
[Factory scorer qualification](../development/verification.md#factory-scorer-qualification).
