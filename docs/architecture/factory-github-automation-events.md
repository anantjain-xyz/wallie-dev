# GitHub pull request automation events

A factory can trigger work from pull request lifecycle events in an installed repository. Wallie verifies the webhook signature and resolves the GitHub installation and base repository to an active factory in each workspace linked to that installation before recording automation work. Every linked workspace gets its own receipt for the same delivery. The RPC always returns `{"receipts": [...]}`, one entry per matched workspace in workspace order, each tagged with `workspaceId`. Each workspace is recorded in its own subtransaction: if another transaction holds a lock on one workspace's repository or installation row, that workspace is reported with status `busy` and no receipt, and the other workspaces still commit theirs. The webhook then fails the delivery so GitHub's redelivery records the busy workspace; the committed receipts replay.

| GitHub action                                   | Automation action                               |
| ----------------------------------------------- | ----------------------------------------------- |
| Opened, reopened, synchronize, ready for review | Opened, reopened, synchronize, ready for review |
| Closed without a merge                          | Closed                                          |
| Closed after a merge, with a merge commit       | Merged                                          |

The automation receipt retains the scoped delivery ID, provider PR ID, PR number, update time, base branch, head branch, and source SHA. One semantic event can record one occurrence per matching published rule. Redelivery returns the same receipt. A different delivery ID for the same semantic event creates a duplicate receipt without another occurrence.

Older snapshots and updates after a merge are stale. An unmerged closed PR can reopen. Contradictory snapshots at the same provider timestamp are retained as ambiguous, unless a verified merge establishes the terminal state. An accepted PR event creates a receipt even when every rule filters it out.

Wallie resolves causal sessions from exact, repository-scoped canonical and legacy PR links. A PR from an automation-owned session or workflow child is suppressed. A PR from an incident session or its workflow child records an occurrence that admission denies as a recursive event. An unrelated fork using the same branch text does not acquire that identity.

A same-repository PR from a `wallie/` branch can arrive before its link is stored, and setup and improvement PRs never get one. Without a resolved link it is suppressed, so that Wallie's own PRs cannot start more work, unless both of these show that a person owns it:

- The signed event says a person opened the PR (`pull_request.user.type` is `User`). Wallie opens its PRs as its GitHub App, which GitHub reports as `Bot`.
- The branch name contains no UUID. Every branch Wallie names for a session, run, join, or improvement contains the ID of that record.

So `wallie/my-fix` opened by a person runs its automations like any other branch. [GitHub requests](connector-installations.md#github-requests) apply the same check to a labeled PR. Name a new kind of Wallie branch with a record ID, or open its PR as the App.

The occurrence worker still checks the pinned rule, pause state, execution authority, and remaining capacity before admitting a session. The session prompt carries the trusted repository name, PR number, and source head SHA.

PR verification and canonical reconciliation keep their existing receipts and follow the same verified webhook regardless of automation eligibility. Verification may succeed even when automation capture fails.

GitHub leaves failed webhook deliveries for manual recovery. Within three days, a GitHub App owner or manager can open **Settings → Developer settings → GitHub Apps**, edit the app, and select **Recent Deliveries** on the **Advanced** tab. Open the original delivery by its GUID and select **Redeliver**. Use the delivery GUID to coordinate recovery and keep webhook payloads and signatures in the GitHub App delivery view. [GitHub App webhook redelivery](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks#redelivering-github-app-webhooks)

A replay returns the original automation receipt when capture already succeeded. If the original failed and a newer event has advanced the automation's PR watermark, Wallie records the replay as stale without creating an occurrence. PR verification can already be current in either case.
