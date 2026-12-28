# Review evidence and readiness

OP-509 exposes the OP-506 GitHub observations, OP-507 harness receipts, and the
OP-508 server-owned readiness decision in the session review surface. It does
not merge, deploy, approve, or collect provider state by itself.

## What the reviewer sees

The delivery panel appears above the review actions for code-delivery pipelines.
It shows the live evaluator state (`ready`, `checking`, `blocked`, `unknown`,
`merged`, or `closed`), the canonical repository/PR, head and base SHAs, the
observation time and configured freshness, required checks, current-head
approvals, unresolved GitHub and Wallie threads, merge state, named evidence,
and every named blocker. A historical artifact selection keeps the panel visible
but labels the readiness and diff as the current canonical PR rather than the
older artifact. Approval-only completion text never says a PR merged or the code
deployed; merge state comes only from GitHub observations.

Each required check shows its own result. The collector assesses every required
check it lists and records a problem for each one that has not passed, so a
listed check without a problem reads **Passed** even while another one fails or
runs. A check reads **Unknown** when its source or provenance could not be
verified, when the observation describes an earlier PR, or when an observation
that does not list its required checks did not pass.

Every blocker has a deterministic label and a source link:

- check, review, thread, draft, and mergeability blockers open the canonical PR
  (checks, reviews, or the pull request itself);
- named evidence blockers scroll to the in-page evidence section, where harness
  receipts and private asset downloads are listed;
- blocking artifact feedback opens a Comments panel pinned to the exact blocking
  thread and artifact version, independently of the selected reader tab, stage,
  or historical artifact;
- refresh and observation-currency blockers point at the refresh control.

The diff is lazy-loaded. It displays explicit limits instead of silently omitting
content: GitHub files without a text patch are labelled binary/too large, a
truncated patch says so, and a paginated result says that only the first page is
shown and links to GitHub for the complete view. A GitHub head that moved after
the last verification is called out with both SHAs and a refresh instruction. Loaded
code changes are invalidated when the canonical head or base changes, while an
expanded diff remains open.

### Review-ready hold

When the pipeline [holds review until the PR is review-ready](delivery-policy.md#review-ready-hold),
`review-evidence` also returns `reviewHold`: `held` or `released`, start and
deadline times, the outcome (`review_ready`, `not_waiting`, `timed_out`,
`fail_open`, `canceled`, `repair_started`, `repair_skipped`, or
`released_by_member`), and the latest classified blockers. It is only
returned for the session's current artifact, so a later artifact never shows
an earlier artifact's released hold. Older responses without it parse as
`null`.

- While held, the session is still `in_progress`. The pull request banner reads
  **Waiting on CI checks**, keeps the canonical PR link (taken from the
  evidence if the session's PR list has not caught up), and says review opens
  when checks finish or by the deadline. Readiness's own state is hidden there,
  since it still includes the human review the hold deliberately excludes.
  The stage status below also reads **Waiting on CI checks** instead of
  **Publishing pull request…**, because the PR is already open and synced.
- When a hold released without the PR being review-ready (`not_waiting`,
  `timed_out`, or `fail_open`), the delivery panel says why review opened
  early and lists what was still open, using the same blocker labels. A
  review-ready release, a canceled hold, or a historical selection adds no
  notice.

- A person who can approve the held stage sees **Open for review now** on the
  banner while the hold is active; it calls the
  [release route](delivery-policy.md#opening-a-held-review-early) and the hold
  closes as `released_by_member`.
- While an automatic repair runs (`repair_started` on the held artifact,
  session `in_progress`), the banner names what it is fixing from
  `reviewHold.repairReasons`: **Fixing failing CI**, **Addressing reviewer comments**
  ([automated-review repair](delivery-policy.md#automated-review-comment-repair)),
  or **Fixing failing CI and reviewer comments** when one repair covers both.
  The reasons come from the started repair's own `session_review_repairs` row
  (`reason`, plus `review_comments` when it received threads). The hold's
  blockers cannot say: they also list failed evidence, which no repair handles,
  and failed CI the pipeline did not opt into repairing. The delivery panel's
  note uses the same reasons. A response without them only says that an
  automatic repair is running.
  An **Automatic repairs** panel
  (`GET /api/sessions/{sessionId}/review-repairs`, readable through RLS only
  with access to the session's factory; the member column grant excludes
  `evidence` and `rendered_feedback_text`, which only the worker reads) lists
  the latest repairs:
  running, produced a new version, failed or canceled (review opened on the
  version CI failed on), replaced by other work, or skipped and why (already
  tried for this commit, specification stage, stage limit, repair budget), with the short commit,
  PR number, attempt N of 3, the session's repair budget when a policy pins
  one, and the failed check names as plain text.
- A repair that included reviewer threads also shows per-thread results from
  `session_review_thread_dispositions` (read with
  `internal.can_access_session`; the member column grant excludes the
  write-back claim token, and the table never stores comment text): "Reviewer
  threads: X fixed, Y declined, Z left for review.", each declined thread's
  `path:line` and the agent's bounded reason as plain text, and a note when
  Wallie could not reply on GitHub because the App lacks a permission. Threads
  the agent did not report, reported invalidly, or that changed after the
  repair are counted as left.

The evidence hook loads during a finished run's PR publication, so the banner
and the stage status see the hold, and reloads on `session_pr_sync` changes as
the hold starts, settles, and releases.

## APIs

Both routes require an authenticated active workspace member and use
`Cache-Control: private, no-store`.

- `GET /api/sessions/{sessionId}/review-evidence` returns the current evaluator
  detail derived from the same stored state as the final-approval gate. It
  returns `{ "delivery": null }` when the pipeline has no delivery policy. No
  request value can supply a readiness state or an observation.
- `GET /api/sessions/{sessionId}/review-evidence/diff` resolves the canonical
  epoch from the session's server-side synchronization row, mints a read-only
  installation token scoped to that exact repository, verifies the PR identity,
  and returns a bounded first page of changed files. It returns deterministic
  conflicts when no canonical PR exists or repository/installation access is
  unavailable, and fixed provider error codes otherwise.

Refresh uses the existing
`POST /api/sessions/{sessionId}/pr-verification/refresh` endpoint. The panel
shows queued/in-progress/error states, polls a bounded number of times while a
request is pending, permits an explicit retry after failure, and never labels a
merge or deployment from a refresh result. The UI does not write verification
records or approval decisions. It reloads when review threads, the refresh
queue, or stored observations change, and schedules its own re-read when the
displayed observation reaches the configured freshness limit. A refresh-queue
observation from a predecessor PR epoch is never merged with the current
canonical PR: the panel shows the current epoch identity without the
predecessor's head, checks, review, or terminal state.

## Bounds

One diff response contains at most 100 files, 400 patch lines and 24,000 patch
characters per file, and 160,000 patch characters across the response. The
provider response is size- and time-bounded. These are presentation limits, not
readiness limits; GitHub remains the full source.

## Verification

```bash
pnpm test src/features/github/pr-diff.test.ts \
  src/features/sessions/detail/session-review-evidence.test.tsx \
  src/features/sessions/detail/session-review-diff.test.tsx \
  src/features/sessions/detail/session-pull-request-banner.test.tsx \
  src/lib/pipeline/pr-readiness.test.ts
pnpm check
```

Browser proof covers ready, stale, blocked, refresh failure, large/binary diff,
and historical selection at desktop and 390px widths. GitHub App permissions and
webhook subscriptions remain the rollout prerequisite documented in
[GitHub PR verification](github-pr-verification.md).
