# Native Cloudflare worker

Wallie's production worker runs on Workers Paid, using Workflows and a singleton
Durable Object dispatcher. Vercel hosts the web app; Supabase owns durable state.

```mermaid
flowchart LR
  Web[Vercel routes] -->|Commit queue transaction| DB[Supabase]
  Web -->|Authenticated wake| Dispatcher[Dispatcher Durable Object]
  Cron[One-minute Cron] --> Dispatcher
  Dispatcher -->|Claim + dispatch outbox| DB
  Dispatcher --> Attempt[Workflow per captured attempt]
  Attempt --> Sandbox[Vercel / E2B / Daytona]
  Attempt -->|Messages, artifact, checkpoint| DB
```

## Release scope

| Agent       | Vercel Sandbox | E2B      | Daytona  |
| ----------- | -------------- | -------- | -------- |
| Codex       | In scope       | In scope | In scope |
| Claude Code | In scope       | In scope | In scope |
| Cursor      | In scope       | In scope | In scope |
| OpenCode    | In scope       | In scope | In scope |

- Existing workspace selections, model settings, capability checks, and connection revisions apply.
- Agent CLIs run in provider sandboxes. Workers handle orchestration and persist live events.
- Codex credential refresh, Cursor sign-in/reconnect, and OpenCode custom credentials retain their existing storage contracts.
- Git delivery uses a short-lived utility sandbox on the workspace's selected provider. Helpers receive repository credentials only, preserve non-force recovery branches, and retain cleanup reservations until confirmed stopped.
- The fake sandbox remains a Node/local testing facility.

## Production deployment

The hosted wallie.dev worker is automatically built and deployed by Cloudflare
from its connected Git repository. Routine releases do **not** require an operator
to run `pnpm worker:deploy` after merging. Vercel deploys the web app separately;
a successful Vercel deployment does not establish the worker's deployment status.

After merging to the production branch configured in Cloudflare:

1. Check the Cloudflare build/deployment for the expected Git commit. A merge
   triggers the configured automation; it is not proof that deployment succeeded.
2. Confirm the active Worker version, bindings, runtime variables, and secrets.
   Preserve the intended dispatch/auth state and the existing dispatcher and
   Workflow bindings. Apply required compatible database migrations before the
   new worker needs them.
3. Inspect dispatch/maintenance logs and the relevant job/run evidence. A deployed
   fix affects subsequent execution; deployment alone does not retry failed jobs,
   recover unpublished sandbox work, or rewrite existing run errors.

Cloudflare owns the repository connection, production branch, build/deploy
commands, and build watch paths. Inspect those settings in Cloudflare when
troubleshooting a missing deployment; they are not fully described by the GitHub
Actions workflows. Ensure watch paths cover transitive worker code and configuration,
not only `cloudflare/**` or `src/worker/**`. Repository CI remains validation,
not the production deployment owner.

The `worker:deploy` script is still available for explicit manual recovery and
self-hosted/qualification Workers. Do not run a second manual production deploy
just because a PR merged, or race it against Cloudflare's automatic deployment.

## Configuration

Apply the forward dispatch migration before enabling the worker. Generate types
from the migrated database; never edit `database.types.ts` manually.

| Where                  | Setting                                                                  | Value                                                               |
| ---------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Cloudflare variables   | `NEXT_PUBLIC_APP_URL`                                                    | Existing Vercel origin                                              |
| Cloudflare variables   | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`       | Existing Supabase project                                           |
| Cloudflare variables   | `GITHUB_APP_ID`                                                          | Existing GitHub App                                                 |
| Cloudflare secrets     | `SUPABASE_SECRET_KEY`, `WALLIE_ENCRYPTION_KEY`, `GITHUB_APP_PRIVATE_KEY` | Current rotated backend values                                      |
| Both platforms, secret | `WALLIE_WORKER_WAKE_SECRET`                                              | Same random value, at least 32 characters                           |
| Vercel server variable | `WALLIE_WORKER_WAKE_URL`                                                 | Deployed Worker URL ending in `/internal/wake`                      |
| Cloudflare variable    | `WALLIE_WORKER_DISPATCH_ENABLED`                                         | Defaults to `false`; enable after live qualification                |
| Cloudflare variable    | `WALLIE_WORKER_AUTH_ENABLED`                                             | Defaults to `false`; enable Cursor sign-in while jobs remain paused |
| Cloudflare variables   | `WORKER_MAX_CONCURRENT_JOBS`, `WORKER_JOB_TIMEOUT_MS`                    | Checked in: `10`, `3600000` (1 hour; schema default `1800000`)      |
| Cloudflare variables   | `WALLIE_ENABLED_SANDBOX_PROVIDERS`, `WALLIE_DAYTONA_API_URL_ALLOWLIST`   | Match the web deployment's enablement and endpoint policy           |

Workspace sandbox and personal agent credentials stay encrypted in Supabase.
Use the web deployment's **current** encryption key. Reconnect credentials that
no longer decrypt after rotation; do not restore revoked keys.

Vercel masks hidden Secret values as `[SENSITIVE]` in environment exports. Never
upload those placeholders to Cloudflare or use them to audit saved credentials.
Set the original encryption key and GitHub App private key from your secret store
through Wrangler's secret prompts. Do not rotate the encryption key during setup.

```bash
pnpm check:cloudflare
pnpm exec wrangler secret put SUPABASE_SECRET_KEY
pnpm exec wrangler secret put WALLIE_ENCRYPTION_KEY
pnpm exec wrangler secret put GITHUB_APP_PRIVATE_KEY
pnpm exec wrangler secret put WALLIE_WORKER_WAKE_SECRET
```

Set nonsecret connection variables in `wrangler.jsonc` or deployment `--var`
arguments. Never put secrets in that file or pass secret values on command lines.
`keep_vars` preserves dashboard variables that are not explicitly set in the
Wrangler configuration; it does not override checked-in values. The checked-in
configuration sets dispatch and auth to `false`. Ensure the effective Cloudflare
automated deploy command/configuration preserves the qualified production values
(e.g. an explicit deployment `--var` override), and verify them after deployment.
Do not assume a previous one-off CLI override survives the next automatic build.
Preview and test Workers must use separate binding names and isolated database
credentials.

For local native development, put local Supabase values and a test wake secret in
an ignored `.dev.vars` file, then run `pnpm worker:dev`. Set
`WALLIE_WORKER_DISPATCH_ENABLED=true` there to exercise dispatch. The Node daemon
remains available through `pnpm worker`.

## Delivery and recovery

- Vercel wakes the dispatcher after successful creation, approval, rejection, retry, and Cursor sign-in commits. The request has no job payload and times out after two seconds; a failed wake does not undo accepted work. Browser routes for session creation, approval, rejection, clarification answers and retry, and for bot messages and turn retries, start the wake at once but respond without waiting for it.
- While jobs only run, the dispatcher makes a full pass about every 10 seconds and, every 2 seconds between, one read for a due queued job, which starts a full pass at once. A wake always runs a full pass. Undelivered attempts, sign-ins, pull request work that is making progress and busy bot work keep full passes 2 seconds apart.
- The dispatcher drains due canonical pull request work in the background and looks again two seconds after a drain that processed or failed a row. A due row that nothing can claim, such as an archived session's, waits for the next pass, at most about a minute away.
- Database claims enforce workspace and global capacity. Each claim and its dispatch record commit in one transaction.
- Dispatch retries reuse the same Workflow ID. Execution has a separate one-shot database fence; a replay cannot launch a duplicate agent.
- The absolute attempt deadline starts at claim and is `WORKER_JOB_TIMEOUT_MS`, at most 24 hours. The whole attempt is one Workflow step: its wall-clock time is not limited while it waits on I/O, but its CPU time is (`limits.cpu_ms`, five minutes). The bounded supervisor stops advertising the attempt on expiry; publication still checks ownership and deadline in the database. See [the deadline's other limits](worker-operations.md#claim-and-scheduling-loop).
- About one minute before the agent's handoff cutoff, the worker tries to save a private Git checkpoint of the attempt's committed changes. An agent that is still working at the cutoff also has its working tree, uncommitted changes included, saved for Retry. After a worker timeout, **Retry** restores that checkpoint in a fresh sandbox when the stage and accepted Git input match.
- Each executing Workflow sends ten-second heartbeats. Dispatcher and maintenance activity never advertise job ownership.
- Scheduled maintenance recovers stalls, delivers durable source, reconciles Linear, reaps sandboxes, cleans attachments, and resumes workspace deletion. One maintenance Workflow runs at a time.
- Cursor flows retain a fifteen-second renewable lease and a four-flow concurrency cap. A failed renewal request is retried until the lease is about to lapse; the flow then returns to `starting` with a new sign-in link instead of expiring. Superseded or canceled claims cannot publish credentials.
- During credential reconnection, enable only `WALLIE_WORKER_AUTH_ENABLED`. Agent claims and maintenance remain paused until `WALLIE_WORKER_DISPATCH_ENABLED` is enabled. Normal processing also enables sign-in dispatch.
- Cloudflare-specific HTTP pooling and WebSocket adapters keep Node socket implementations out of provider request paths. Native tests exercise every provider's HTTP validation path and all twelve runner/setup combinations.

## Dispatcher location

The database is in Oregon, so the dispatcher and the Workflows it creates ask
Cloudflare for western North America (`wnam`). The hint is best effort. Check
`request.cf.colo` and `response.origin_time` in the Supabase edge logs to see
where worker calls really come from.

A Durable Object never moves: the hint counts only when a name is first used. The
dispatcher therefore got a new name, `CURRENT_DISPATCHER` in
`src/worker/cloudflare/dispatch.ts`. The object it replaced, `production`, is in
`RETIRED_DISPATCHERS`: its pending alarm fires once more, does nothing, and arms
no other. Keep every former name in that list.

After a deployment that changes the name, both objects can dispatch for up to
about five minutes, because Cloudflare lets an active object finish on its old
code. Database claims keep a job, bot turn, or delivery from running twice, but
two maintenance Workflows can overlap. Bot turns still running in the old object
when it resets recover through their leases.

To move back, follow [Undo a dispatcher move](#undo-a-dispatcher-move).

## Qualification and cutover

Offline checks establish packaging and simulated behavior. **They do not establish
live provider parity.** Keep dispatch disabled on production until these pass:

1. Run `pnpm check`, database regressions, generated-type verification, the production build, and route-budget checks.
2. Deploy an isolated qualification Worker with separate binding names and test database credentials. Connect a test repository and all three sandbox providers.
3. Run one source-changing stage for each of the twelve combinations. Record Worker deployment ID, agent/model, sandbox/revision, session/run URL, artifact version, checkpoint publication result, canonical PR URL, and cleanup result. Do not record credentials.
4. Exercise approval, rejection/retry, cancellation, an interrupted Workflow, expired delivery leases, Codex refresh, Cursor login/cancel/reconnect, and OpenCode custom credentials.
5. Verify source checkpoints survive sandbox loss and that delivery retries reuse the existing PR or recovery branch. Confirm helper reservations clear after cleanup.
6. Configure the production Worker secrets and Vercel wake URL, recover old Railway work through cancellation/stall recovery, then enable dispatch for a limited production canary.

Enable explicitly after qualification through the production deployment
configuration, and ensure subsequent automatic deployments preserve that choice.
For an explicitly requested manual deployment or a self-hosted qualification
Worker, the equivalent CLI override is:

```bash
pnpm worker:deploy --var WALLIE_WORKER_DISPATCH_ENABLED:true
```

This is not an extra step for routine releases of the automatically deployed
hosted worker. Changing a dispatch flag does not replace live qualification.

Watch Cloudflare logs for dispatch failures, queue age, failed attempts, and auth
flow failures. Inspect `worker_dispatches`, `worker_auth_dispatches`,
`worker_heartbeats`, `session_checkpoint_publications`, and `session_pr_sync`
through privileged tooling. Never log source bundles, tokens, or login verifiers.

## Ordered run capture

Use the Worker variable `WALLIE_ORDERED_RUN_CAPTURE_ENABLED=false` to pause
ordered capture on subsequently started attempts. The worker still refreshes
run activity and can publish artifacts. Keep the override in the deployment
configuration until capture resumes. A Worker with the variable unset uses
ordered capture.
[Enrollment and rollback](worker-operations.md#ordered-run-capture).

## Rollback

- Set `WALLIE_WORKER_DISPATCH_ENABLED=false` through the controlled deployment configuration to stop claims and maintenance scheduling from subsequent dispatcher batches. Keep that setting effective on automatic builds. An already running batch can claim up to `WORKER_MAX_CONCURRENT_JOBS` jobs and schedule maintenance. Wait for it to return and account for its claims before rolling back. Existing attempts finish or recover through their captured ownership guards.
- Select the previous Cloudflare revision for subsequent attempts and coordinate the automatic deployment source so the next build does not immediately reintroduce the bad revision. Preserve the dispatcher binding, Workflow classes, database records, checkpoints, and delivery outbox. A revision from before a dispatcher move needs [extra steps](#undo-a-dispatcher-move), or two dispatchers run.
- For schema changes, retain compatibility with in-flight Workflow versions. Never delete Workflow definitions or Durable Object namespaces as part of rollback.
- Railway is retired. Generic Node/container operations remain documented in [Worker operations](worker-operations.md) and [Worker container](worker-container.md).

### Undo a dispatcher move

Do not simply select a Cloudflare revision, or revert to a commit, from before the
move. That code does not know the new object is retired, so the new object keeps
re-arming its alarm and two dispatchers run until someone stops one.

**Preferred: deploy forward.** In `src/worker/cloudflare/dispatch.ts`, set
`CURRENT_DISPATCHER` to `production` and `RETIRED_DISPATCHERS` to
`["production-wnam"]`, then deploy. The original object resumes where it was first
created and the new one retires. To also stop placing Workflows, drop
`locationHint` from `ensureWorkflow`. Existing attempts continue.

**If an older revision is unavoidable**, stop both alarm chains first:

1. Deploy the current code with `WALLIE_WORKER_DISPATCH_ENABLED=false` and
   `WALLIE_WORKER_AUTH_ENABLED=false`. Both must be off: either one keeps the
   alarm armed. Attempts that already started continue; new jobs and bot replies
   wait until step 3.
2. Wait at least seven minutes: up to five for an active object to take the new
   configuration and one for its last alarm. Confirm that
   `claim_next_worker_dispatch` calls have stopped in the Supabase edge logs.
3. Select the older revision with its previous flag values. Cron and web wake-ups
   then start only the dispatcher that revision names.

If an older revision is already live and two dispatchers run, redeploy the current
code, or do steps 1 to 3.
