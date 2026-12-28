# Sandbox Provider Contracts

Wallie uses an ephemeral sandbox for every agent job. Production providers are
Vercel Sandbox, E2B, and Daytona. The fake implementation is for tests and local
orchestration proof; it is not a production provider.

This document describes the provider-neutral lifecycle. Provider-specific SDK
behavior belongs behind [`src/lib/sandbox/`](../../src/lib/sandbox/).

## Required driver surface

Every production provider implements:

- `create`: allocate, report ownership, prepare the repository, and return a
  command-capable handle.
- `createUtility`: allocate a short-lived command-capable helper without installing
  an agent; source delivery records its resource reservation and connection revision.
- `listRunning`: discover live Wallie-owned resources within the provider's
  supported scope.
- `hasRecoverableSource`: read-only check; `false` proves the sandbox no longer
  retains its source filesystem.
- `findAcquisition`: find sandboxes created for a reserved operation ID, for
  cleanup when no provider ID was recorded.
- `stopById`: idempotently request cleanup of a known resource.
- `validate`: check connection credentials without starting a session job, and say
  whether a failure means the provider refused them (`rejected`).
- `isCredentialRefusal`: tell refused credentials from an outage or timeout.
- `createDetached` / `attachDetached`: boot a short-lived sandbox with no
  checkout for one background command that later requests reattach to by
  sandbox and command id. Codex device sign-in uses it. Vercel uses its native
  detached commands; E2B and Daytona track the command's output and exit
  status in files under `/tmp/wallie-codex-auth`. Device sign-in does not
  need the workspace default: `loadCodexAuthSandboxConnection()` uses the
  active provider when it is connected, otherwise the first connected, enabled
  provider, and `begin_codex_device_auth_flow` accepts any connected provider.
  The façade bounds both calls: `createDetachedSandbox` gives up after 90
  seconds (Daytona's own create timeout is 60) and stops a sandbox that arrives
  later; `attachDetachedSandbox` gives up after 30 seconds and closes a late
  handle. Device sign-in reports either with a message that says to start
  again, and `/auth/codex` answers 503 when the sandbox didn't start. Its cleanup stops a flow's sandbox with `stopSandboxById`; when
  the flow's connection can't be loaded or the stop fails, the flow row stays
  as the record the reaper retries.

The public façade chooses a driver from `SandboxProvider`, validates that the
connection discriminator matches, and redacts secrets from surfaced creation
errors.

## Provider matrix

| Concern          | Vercel                                       | E2B                                 | Daytona                              |
| ---------------- | -------------------------------------------- | ----------------------------------- | ------------------------------------ |
| Connection       | Project ID, team ID, token                   | API key, optional template          | API key, optional API URL and target |
| Repository root  | `/vercel/sandbox`                            | `/home/user/wallie/repo`            | `/home/daytona/wallie/repo`          |
| Base runtime     | Node 22 sandbox                              | Base or named template, plus Node   | `node:22-bookworm` image             |
| Default lifetime | 30 minutes                                   | 30 minutes with kill-on-timeout     | Requested lifetime plus TTL margin   |
| Discovery        | Project-scoped, reconciled with DB ownership | Wallie metadata and workspace scope | Wallie labels and workspace scope    |
| Stop             | Provider stop                                | Kill sandbox                        | Forced delete and client disposal    |

A command's result is its exit code, not the end of its log stream. When a
Daytona log socket closes while the command runs, `exec` polls the command
until it exits, the caller aborts, or the requested lifetime passes, then
appends the output the stream missed to the logs. No live output arrives in
between. A status request that times out, loses its connection, is throttled
(408 or 429) or gets a 5xx is repeated. The wait ends when every request has failed
for a minute since the first failure in a row; one that hangs fails after 30
seconds, so that can take up to two minutes. Any other 4xx ends the wait at once.

Daytona custom endpoints must be HTTPS, contain no embedded credentials, query,
or fragment, and exactly match the cloud endpoint or operator allowlist.

### E2B sandbox size

E2B fixes CPU and memory when a template is built; `Sandbox.create` accepts no
per-sandbox resources. Without a template, Wallie runs on E2B's base template
(2 vCPU, 512 MB, plus a 1 GB swap file Wallie adds). That is too small for a
repository whose lint or typecheck needs gigabytes of heap: Node aborts with
"JavaScript heap out of memory" and the stage ends on its handoff deadline.

To give runs more memory, build a template in the E2B account that owns the
workspace's API key and save its name on the connection (**Workspace -> Integrations ->
Sandbox provider -> E2B -> Template**):

```bash
E2B_API_KEY=e2b_... pnpm exec tsx scripts/build-e2b-template.ts wallie-8gb-browser 8192 2
```

The script extends E2B's base image—which already provides `apt`, `sudo`,
`npm`, and the `user` home directory—and pre-installs:

- Node 22 with Corepack's `pnpm` shim enabled, and `gh`;
- the global `playwright@^1.56.0` package, Chromium's system libraries and
  Chromium itself. The package and browser are installed as `user`, the account
  that runs sandbox setup, so setup can still replace them.

Sandbox setup installs whatever a template lacks, so templates built before a
tool was added to this list, and the base template, keep working; they only
start slower. For the browser, setup skips its installs only when the global
package is in range and Chromium launches headless and closes within 20 seconds.
Any other result runs the full install. The agent CLI is installed on every run.
A template built another way must provide the same base tools.

What is baked in stays at its build-time version, including the `apt` package
lists: a run on a template that has everything may need `sudo apt-get update`
before installing a system package. Rebuild every month or two, when the
Playwright range in `src/lib/sandbox/setup.ts` changes, or when runs on the
template start slowly again.

Building under a name that is in use replaces that template for every new run at
once, so roll out each rebuild under a new name:

1. Build under a new name, such as `wallie-8gb-browser`. The build fails if
   Chromium does not launch.
2. Save the new name on the connection of a workspace you can test with, run the
   repository capability check, then one plan run. The check also passes when
   setup had to install the browser itself, so compare the run's time before the
   agent starts with earlier runs.
3. Switch the remaining connections. Keep the previous template (for example
   `wallie-8gb`): to roll back, save its name on the connection again.

Session sandboxes and the repository capability check both start from the saved
template, so the check exercises the size real runs get. Wallie does not verify
the name when the connection is saved; a missing or inaccessible template fails
sandbox creation with E2B's error.

## Common creation sequence

After the provider allocates a resource:

1. Invoke `onSandboxCreated` immediately with the provider sandbox ID.
2. Persist the sandbox ID, provider, connection revision, and provider ownership
   fields on the still-active run.
3. If persistence loses a cancellation race, stop the new sandbox immediately.
4. Clone or verify the repository and check out the stage branch.
5. Write GitHub credentials with owner-only permissions and configure the
   Wallie commit identity.
6. Install the selected agent CLI.
7. Install Playwright and Chromium support, unless the image already has a
   working copy (never skipped on Vercel).
8. Return the handle only after setup succeeds.

On an ordinary ownership-callback or later setup failure, the provider must stop
the sandbox before propagating the error. A process death after provider
allocation but before the callback records the ID is different: the reaper
matches recorded provider IDs, so it cannot recover that resource. Provider TTL
bounds it, and maintenance looks it up by its reserved operation ID after
`recovery_after`.

## Connections and revisions

- A workspace may retain multiple provider connections but selects one active
  provider.
- Each provider connection has a generated revision that changes on update and
  identifies the credential generation that owns runs, checks, and sandboxes.
  Connection update routes do not submit or compare an expected revision, so it
  is not an optimistic stale-writer guard.
- Active-provider settings have their own optimistic revision.
- Secrets are encrypted in provider-specific database rows and decrypted only
  in server code.
- Execution fails closed when the selected provider is disabled, missing,
  disconnected, or does not match the requested implementation.
- Connection mutation uses the provider-keyed
  `workspace_sandbox_connection_mutations` lock exclusively. Concurrent
  mutations for the same workspace/provider are mutually exclusive; active
  jobs, runs, capability checks, and Codex device-auth flows also block unsafe
  connection changes.
- Saving rotated credentials normally cleans up owned sandboxes from the
  previous revision first. If a stored Daytona custom endpoint no longer passes
  the current allowlist or URL policy, the cleanup loader returns no usable
  previous connection; rotation then skips that cleanup and overwrites the
  credentials and revision. Resources reachable only through the old endpoint
  can remain without credentials for later Wallie cleanup.
- When the provider refuses the stored credentials (`SandboxCredentialsRefusedError`),
  the validated replacement retires the previous revision's sandboxes, records
  their receipts, and clears its failed acquisitions. A Vercel token must be for
  the same team and project. An E2B or Daytona key carries no account identity,
  so `assertReplacementOwnsSandboxes()` requires it to see a recorded sandbox, or
  every recorded sandbox to be past its longest possible lifetime (about a day
  for runs, 45 minutes otherwise). Finished runs without recoverable source do
  not count: their sandboxes were already stopped, and one that was not expires
  on its own. Daytona must also keep its endpoint. Otherwise the save answers 409
  and changes nothing.
- Disconnecting needs working stored credentials: a refusal answers 409, and
  saving a replacement first clears it.
- The active connection cannot be disconnected while another enabled provider is
  connected: select that provider first, so runs always have a working default.
  When no other provider is connected there is nothing to select, so it can be
  disconnected under the same rules as any other connection: no active job, run,
  capability check or sign-in, no source or acquisition that still needs the
  credentials. The workspace keeps the provider name with no connection, as a new
  workspace does: execution fails closed, and the next connection saved becomes
  the active one.

**Vercel target discovery.** In onboarding or Workspace → Integrations → Sandbox, paste the
Vercel token. Wallie looks up its teams automatically; select a named team and
project. Lookup only lists targets accessible to that token; it does not save or replace
the connection. If a restricted token can access the target but cannot list
teams or projects, use **Enter IDs instead**. Copy the
[Team ID](https://vercel.com/docs/accounts#find-your-team-id) from Team Settings →
General and the
[Project ID](https://vercel.com/docs/project-configuration/general-settings#project-id)
from Project Settings → General. The save path still validates access to that
exact project and its Sandbox API before replacing an existing connection.

Run and capability-check ownership must record both provider and connection
revision. Cleanup must use that pair so credential rotation cannot make an old
resource appear to belong to a new connection.

## Capability and readiness

A repository capability check records:

- Git availability.
- Node and package-manager availability.
- The configured agent CLI.
- Required Codex external-sandbox flags where applicable.
- Playwright and Chromium.
- Screenshot smoke behavior.

A session without a pinned factory definition is ready only when the latest
workspace check row for the repository is itself successful, matches agent provider/model, sandbox
provider, and connection revision, and reports every required capability as
passed. An older successful row is not authoritative when a newer check is
running, failed, or mismatched. Checks are ordered by `checked_at`, the time they
started, so an older check that finishes late cannot replace a newer result.

A factory definition is ready when each runtime it declares has a passing check.
[Checking a saved runtime](factory-definition-activation.md#checking-a-saved-runtime)
says which check decides.

Only the process that runs a check completes its row, and it stops the check
and records an error after 14 minutes (`SANDBOX_CAPABILITY_CHECK_LIMIT_MS`).
A row still `running` after 15 minutes (`STALE_SANDBOX_CAPABILITY_CHECK_MS`)
belongs to a process that died. It reads as an interrupted, failed check
everywhere, so a manager can run another one or change the connection. The row
itself is not rewritten, and a late completion still applies.

The current readiness function does not apply a wall-clock expiration. "Stale"
currently includes a latest check that is not successful or whose configuration
identity or revision no longer matches; it does not mean that a fixed number of
hours elapsed.

### Checking factories after a connection change

Replacing a connection gives it a new revision, so every factory check that ran
against the old revision is stale and those factories cannot start runs. In
**Workspace → Integrations → Sandbox connections**, a workspace owner or admin
sees, under each connected provider, the active factories whose live release or
current draft runs on that provider. Each declared runtime shows its deciding
check as **Passing**, **Failed**, or **Running**. Without one it shows
**Stale** when the runtime was last checked on an earlier revision, or **Never
run**. Each has a **Run check** button. The list reloads when the connection is
saved or replaced.

- The list comes from
  `GET /api/workspaces/[workspaceId]/sandbox-connections/[provider]/factory-checks`.
  It requires a workspace manager and reads through the caller's RLS client.
  It returns factory names, definition identities, repository names, and check
  state, never connection credentials. Other members see only a note that an
  owner or admin can run the checks.
- **Run check** calls the existing per-factory endpoint,
  `/api/workspaces/[workspaceId]/factories/[factoryId]/definition/capability-check`,
  with the definition target, repository, and runtime, then polls it until the
  check finishes. The result appears in the row. **Open in Factory** opens
  the same check on the factory page with its full capability report.
- Every check starts a real sandbox. Saving a connection never starts one. A
  factory runs one check at a time from this list: its other **Run check**
  buttons stay disabled until the running check finishes.
- A workspace whose factories have no saved definition keeps the workspace
  check in **Verify setup**. Its default provider links there with **Go to
  sandbox check**.

## Command and deadline behavior

- Provider adapters translate `AbortSignal` into their SDK's command
  cancellation mechanism.
- Setup, auth, and capability operations must have a bounded provider timeout or
  an explicit job-lifetime signal.
- Long-running agent execution is bounded by the job/sandbox lifetime and
  remains cancellable.
- Provider SDK calls stay in adapters so generic pipeline code can reason about
  command, timeout, abort, and stop semantics uniformly.

## Cleanup layers

1. Normal processor `finally` stops the sandbox.
2. Setup failure stops the resource before returning an error.
3. User or reconciler cancellation marks jobs/runs terminal, then stops recorded
   sandboxes.
4. The stall detector stops the sandbox for stale activity before retrying or
   terminating the job.
5. The reaper discovers older Wallie-known resources with no active run, job,
   recent capability check, or unexpired Codex sign-in that is still waiting
   (`starting` or `prompted`).
6. Workspace deletion stops run, capability-check, and device-auth resources
   before cascading away ownership rows and credentials.
7. Provider TTLs bound resources missed by best-effort cleanup.

Cleanup is best effort. `stopSandboxById` resolves `true` only when the provider
confirms the stop. A best-effort failure is logged and resolves `false`, and a
`throwOnError` caller gets the error. A returned "stopped sandbox ID" therefore
means a confirmed stop; a failed one may require a later reaper pass.
`listRunningSandboxes` always throws a provider failure, so an empty list means
nothing is running.
Therefore database ownership rows and connection credentials must remain until
cleanup has had a chance to run.

## Adding a provider

A provider change is incomplete until it covers:

- Provider union and exhaustive driver loading.
- Connection schema, encryption, preview/status model, and mutation lock.
- Active-provider settings and UI.
- Credential validation and the detached sandbox used by Codex device sign-in.
- Sandbox create callback ordering and setup-failure cleanup.
- Repository setup, runtime resources, and default lifetime.
- Abort, timeout, idempotent stop, and paginated discovery behavior.
- Run/check ownership fields including connection revision.
- Capability probe and readiness matching.
- Cancellation, stall, reaper, rotation, disconnect, and workspace deletion.
- Worker deployment inputs and watch paths.
- Secret-redacted errors and realistic positive/failing contract tests.

## Known implementation gaps

- `SANDBOX_PROVIDER_CONTRACTS` (`src/lib/sandbox/provider-contract.ts`) is
  exhaustive over providers, but provider switches remain in connection
  storage and routes, readiness and UI. A new driver that compiles can still
  miss one.
- Sandboxes allocated before their provider ID is recorded cannot be discovered
  by the reaper. Provider TTL bounds them until maintenance looks them up by
  reserved operation ID after `recovery_after`.
- Policy-rejected stored Daytona endpoints cause rotation to skip cleanup of the
  previous revision and can strand resources reachable only through the old
  endpoint.
- Successful capability checks have no wall-clock freshness policy.
- Native Cloudflare deployment bundles and tests the complete provider graph;
  live qualification of every agent and sandbox combination remains a release gate.

## Proof

- Driver contract tests with deliberately failing implementations.
- Setup-failure and ownership-callback cleanup tests.
- Abort and idempotent-stop tests.
- Capability/readiness tests across provider, model, repository, and revision.
- Cancellation and attach-after-cancel race tests.
- Reaper tests for young, known-active, unknown, terminal, and rotated
  resources.
- A real capability check for every production provider whose support is
  claimed.
