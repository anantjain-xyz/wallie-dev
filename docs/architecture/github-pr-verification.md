# GitHub PR verification collection

OP-506 collects authoritative GitHub observations for canonical session PRs.
It does not approve artifacts, merge PRs, or change production settings.
OP-507 supplies execution evidence; OP-508 combines the observations and
evidence into readiness decisions. See [DELIVERY-POLICY](delivery-policy.md)
for the evaluator and the final-approval delivery gate.

## GitHub App access

The installation must grant repository read access to `contents`, `checks`,
`statuses`, `pull_requests`, `actions`, and `metadata`.
Wallie's existing publishing paths still need write access to contents and
pull requests. The collector uses an installation token restricted to the
session's numeric repository identity and read permissions. An installation
grant of write access does not give the collector a write token.

Branch rules never need **Administration** access. The
[rules-for-a-branch API](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch)
returns active rulesets across repository and organization levels with the
metadata permission. For classic branch protection, the
[branch API](https://docs.github.com/en/rest/branches/branches#get-a-branch)
reports with `contents` access whether a rule applies and which checks it
requires. The rest of a classic rule (required approvals, code-owner review,
resolved conversations, an up-to-date branch) is not read as settings: GitHub's
own review decision and merge state for the pull request already say whether
those requirements are met. A branch GitHub reports as behind under a classic
rule is treated as needing an update.

An installation that already grants **Administration: read** keeps using
[GitHub's branch protection API](https://docs.github.com/en/rest/branches/branch-protection#get-branch-protection),
which names each classic requirement, so blockers such as a missing code-owner
approval stay specific. A Wallie policy that itself requires code-owner review
can only be verified against a ruleset or with that access.

Subscribe the App to these events at `/api/github/webhooks`:

- `check_run`, `check_suite`, and `status` for check and status changes.
- `pull_request`, `pull_request_review`, `pull_request_review_comment`, and
  `pull_request_review_thread` for PR state and review changes.
- `push` for head and base branch changes.
- `deployment_status` for deployment tracking. This one also needs the
  **Deployments: read** repository permission. Wallie records production
  deployments as factory outcomes and, after a success, reads GitHub's compare
  API with a separate token limited to the repository and to **Contents** and
  **Deployments** read. See
  [factory outcomes](factory-outcomes.md#github-deployments).

GitHub delivers installation lifecycle events automatically.
Each delivery is signature-verified before it can enqueue a refresh. The
delivery ID deduplicates a repeated notification; payloads provide scope and
invalidation signals, not successful verification results. See GitHub's
[event and delivery header reference](https://docs.github.com/en/webhooks/webhook-events-and-payloads).
Periodic reconciliation recovers missed events and settings changes.

[Automated-review comment repair](delivery-policy.md#automated-review-comment-repair)
is the one path that writes to GitHub outside publishing: after a repair
publishes, a trusted drain replies on review threads (REST
`POST /repos/{owner}/{repo}/pulls/{number}/comments/{id}/replies`) and resolves
fixed ones (GraphQL `resolveReviewThread`). It mints a separate token for the
pinned repository with **Pull requests: write** and **Contents: read** only,
and only when the installation grants pull-request write; otherwise each
write-back is recorded as `github_permission_missing` and shown in the
session's repair panel. GitHub documents pull-request write for review-comment
replies; that it also suffices for `resolveReviewThread` is inferred from the
GraphQL permission model and has not been verified against a live
installation. The verification collector's token stays read-only.

Changing an App permission is a separate operator action: update its requested
permissions, have each installation owner approve them, then rerun the audit.
This PR does not perform those changes. Missing permissions and subscriptions
must remain visible during rollout.

## Observation boundaries

Collection reads the pinned canonical PR, its exact head and base, current
checks and source Apps, applicable protection and rules, review decisions,
unresolved review threads, and mergeability. It verifies the PR identity again
before accepting a snapshot. Results for another head or repository cannot
satisfy the current observation. Test-merge checks and workflow provenance are
handled according to GitHub's required-check semantics.

An empty or unavailable check list is not a passing check result. Unknown
mergeability, unsupported repository rules, incomplete pagination, access loss,
rate limiting, and identity changes produce explicit nonpassing outcomes.
Only normalized evidence is retained; provider credentials and arbitrary
provider error bodies are excluded.

GitHub's legacy commit-status response cannot independently attest a source
App. A same-name legacy status under an App-pinned requirement therefore
remains unknown even when a check run from the expected App passed. A status
creator's user ID or login is not an App identity.

Collection does not require generic artifact approval and does not bypass it.
See the independent [delivery policy contract](delivery-policy.md).

### All-checks summary

Required checks decide `ready`; the [review-ready hold](delivery-policy.md#review-ready-hold)
also needs every check on the head. Each collection therefore adds an
`allChecks` object to the observation payload, summarizing every check run and
commit status on the PR head (latest per App and name, and per status context)
plus the latest workflow run per workflow and triggering event, required or not:

- `success`, `neutral`, and `skipped` pass;
- queued, in-progress, waiting, and other unfinished runs, and `pending`
  statuses, wait;
- any other finished conclusion or status (`failure`, `cancelled`,
  `timed_out`, `action_required`, `error`, and anything unknown) fails.

The summary is `{ version: 1, sha, outcome, total, pending, failed, truncated }`.
`outcome` is `blocked` when anything failed, `checking` when anything is
pending or nothing at all is reported, and `passed` otherwise. `pending` and
`failed` hold at most 100 `{ kind, name }` items each (`check_run`, `status`,
or `workflow_run`); `truncated` marks a longer list. Names are GitHub check,
context, and workflow names, never provider bodies.

To see workflows that have not created check runs yet, the head always reads
`actions/runs?head_sha=` when the installation has Actions read; without it,
workflow runs are simply not counted and their check runs still are. A
superseded run of the same workflow (for example one cancelled by a
concurrency group) does not count against the head. Workflows are told apart
by `workflow_id`, not by display name, which two workflow files may share; the
same workflow started by two events (`push` and `pull_request`) counts both
runs, and a run with no workflow id is never treated as superseded.

The change is additive: the base payload, its version, and required-check
semantics are unchanged, and readers parse `allChecks` separately. Observations
stored before this field existed, or with a malformed summary, still evaluate
`ready` as before but never read as all green for review-ready.

### Review threads

`reviewEvidence.unresolvedThreads` lists every unresolved review thread
(`{ id, isResolved, isOutdated }`). Since automated-review repair, each
collection also requests, per thread, its `path`, `line`, the root comment
(`comments(first:1)`) and the newest five comments (`comments(last:5)`, with
`totalCount`) — each as `fullDatabaseId`, `createdAt`, and the author's
`__typename` and `login`, never the body — and marks the payload with
`reviewEvidence.threadDetail: 1`. The first 50 unresolved threads are stored
as `{ id, isResolved, isOutdated, path, line, root, comments, commentCount }`,
where `root` and each comment are `{ databaseId, authorType, authorLogin,
self, createdAt }` (`authorType` is `Bot`, `User`, or `Other`; `self` marks
Wallie's own App, matched by the installation's App slug from
`GET /app/installations/{id}`, ignoring a `[bot]` suffix). Threads past that
limit, or without a readable root comment, keep only their identity, which
the hold treats as unverified (human-only). Paths are sanitized onto one line.

Comment ids are read as GraphQL `fullDatabaseId` (a BigInt, sent as a decimal
string): review comment ids no longer fit the deprecated 32-bit `databaseId`.
Wallie stores the parsed number as `databaseId`; a comment whose id is missing
or not a positive safe integer is treated as having none.

Comment bodies are deliberately absent: members read observation payloads in
full. When a repair starts, the worker reads the bodies of at most ten
selected threads with one GraphQL `nodes(ids:)` query (20 comments per
thread, 4,000 characters per comment, 12,000 in total, under 20 KB
serialized), sanitized and redacted with the CI-evidence helpers, and stores
them only in the repair's service-only `evidence` column. Provider errors
degrade to thread locations with a fixed code.

### CI failure evidence

[Automatic CI repair](delivery-policy.md#automatic-ci-repair) needs more than
check names, so `collectCiFailureEvidence` (`src/features/github/ci-failure-evidence.ts`)
reads failure details for one exact head on the trusted side, with the same
read-only, repository-scoped installation token. The agent sandbox never sees
the token or makes these calls. It reads:

- failing check runs (`commits/{sha}/check-runs?filter=latest`, at most three
  pages) with name, App, conclusion, details URL, and output title and summary;
- up to 20 annotations per check run;
- for a GitHub Actions check run, the tail of its job log
  (`actions/jobs/{id}/logs`) when the installation has Actions read. The API
  answers with a redirect; only an `https` redirect to `*.githubusercontent.com`
  or `*.blob.core.windows.net` is followed, without the Authorization header;
- failing commit statuses (newest per context) with description and target URL.

Bounds: eight checks in detail and 50 by name; 200 characters per title, 2,000
per summary, 500 per annotation, a 4,000-character log tail (reading at most
8 MiB of log); 24,000 characters of untrusted text in total; serialized
evidence under 80 KB (log tails, then annotations, then summaries are dropped
first). Every cut carries a `[truncated]` marker. All text is stripped of ANSI
escapes, control, zero-width, line-separator, and bidirectional characters, and
Actions log timestamps, then redacted with the run redaction helper and the
token itself; names, conclusions, and paths are kept on one line. A log window
that starts mid-line drops that partial line, so a secret cut by the window
cannot leave an unredactable tail. Check and status URLs keep only an `https`
origin and path (never userinfo, query, or fragment, where CI providers put
signed tokens), and are dropped when redaction would change them.

Provider trouble never fails the hold loop: each failed request records a
fixed code (`check_runs:github_rate_limited`, `job_logs:github_redirect_rejected`,
…), a rate limit stops further requests, and the evidence degrades to the
failed-check names from the observation's all-checks summary. Every GitHub
string stays untrusted: it is stored as data, rendered into the prompt only as
`ci.failureEvidence`, and shown in the UI only as plain text.

## Queue and recovery

At most one refresh queue entry exists per session. Events received during an
in-flight collection advance its generation; the older claim cannot publish a
current observation. Policy, review revision, checkpoint, canonical PR epoch,
and repository identity are fenced again when a claim finishes. Dirty or failed
entries invalidate historical verification currentness immediately.

Webhook fanout queues at most 100 eligible active sessions. An event that exceeds
that limit advances a durable invalidation watermark, conservatively making all
prior observations for that repository stale immediately. The watermark remains
in each claim's identity so periodic batches recover the remainder without
requiring another delivery. Archived sessions do not consume the fanout limit.
Events within the limit invalidate only their matching sessions.

Periodic admission selects at most 20 due sessions per cycle (RPC maximum 100).
The worker bounds each collection batch to three claims and 40 seconds. Claims
have two-minute leases, so a worker crash does not permanently lose the refresh.
After success the next poll is half the configured freshness, bounded between
30 and 300 seconds. Failures retry with exponential backoff between 30 and 900
seconds. Delivery deduplication records are retained for seven days and pruned
in bounded batches.

An active workspace member can request a refresh with
`POST /api/sessions/{sessionId}/pr-verification/refresh`. The server derives the
repository, installation, and canonical PR from the authorized session; request
bodies cannot select provider targets. A valid request returns 202 and queues
collection. An archived session or missing code-policy/canonical-PR prerequisites
returns 409. This API does not approve an artifact or write a readiness decision.

## Read-only permission smoke

Use the existing `anantjain-xyz/wallie-dev` repository. This audit reads one
existing PR and mints a short-lived token scoped to that repository. It does
not create a repository, branch, PR, check, webhook delivery, or settings change.
The output contains permission names, event names, identities, HTTP status
codes, and counts. Tokens, private keys, provider bodies, and review content
are not printed or saved.

Load the appropriate server environment privately, then run:

```bash
node --env-file=/private/path/to/server.env \
  --import ./scripts/register-server-only.mjs --import tsx \
  scripts/audit-github-pr-verification.ts \
  --repository anantjain-xyz/wallie-dev --repository-id 1196742316 \
  --pr 592 --output /tmp/wallie-op-506-github-permissions.json
```

The audit verifies access, not readiness. Its list probes request one page,
and the existing PR may already be merged. Full collection fixtures cover
pagination, stale head/base races, duplicate and reordered signals, check
identity, and failure handling. A failed audit reports only its stage and
HTTP status; do not paste credentials or raw provider errors when diagnosing it.
If the configured App cannot resolve the repository installation, it writes a
partial audit and exits unsuccessfully. That report describes the configured
environment only; a development App's permissions do not establish production
permissions. An operator-token smoke is separate evidence and cannot establish
that the installed App has the same access or event subscriptions.

## Qualification evidence for OP-506

These receipts stay in Git history at `a567807d`.

The [configured local App audit](https://github.com/anantjain-xyz/wallie-dev/blob/a567807db7a2b3e5d2781fda071130b2407e0622/docs/evidence/op-506-github-permissions.json) on
November 6, 2026 identified `wallie.dev.local` (App 4361881). That App could not
resolve an installation for `anantjain-xyz/wallie-dev` (HTTP 404), lacked
Administration read access, and had no event subscriptions. A separate
app-authenticated installation inventory returned no installations. These are
local configuration blockers; production App configuration was not inspected
or changed. Before enabling collection in an environment, its operator must
verify the intended installation, grant the documented read permissions, and
approve the subscriptions. The audit must pass using that environment's App.

The separate [operator smoke](https://github.com/anantjain-xyz/wallie-dev/blob/a567807db7a2b3e5d2781fda071130b2407e0622/docs/evidence/op-506-github-collector-smoke.json) read
existing wallie-dev PR #592 with the authorized GitHub CLI user's credentials.
The collector observed the PR as merged, verified protection, and collected
passing checks, reviews, and threads. Unknown mergeability remained explicit
with `github_mergeability_unknown`; collection did not invent a passing value.
This smoke proves the reader's live API compatibility for that PR. It does not
prove App access, actual webhook delivery, or overall readiness. No production
database, App configuration, repository setting, or Git ref was changed.
