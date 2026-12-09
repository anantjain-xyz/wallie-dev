# Database and RLS

Supabase Postgres is Wallie's durable authority for identity-scoped data,
pipelines, sessions, jobs, runs, artifacts, encrypted connections, and atomic
transitions. This document defines how code may exercise that authority and how
the schema evolves.

## Schema ownership

The current schema is the ordered result of:

1. The frozen consolidated baseline
   [`20260422000000_init.sql`](../../supabase/migrations/20260422000000_init.sql).
2. Every later SQL file in [`supabase/migrations/`](../../supabase/migrations/) in
   filename order.

A function or policy redefined by a forward migration is governed by its latest
definition. The generated
[`database.types.ts`](../../src/lib/supabase/database.types.ts) is a projection of
the applied local schema and must not be hand-edited.

## Client authority

| Client  | Identity and key                                | Authority    | Intended callers                                                     |
| ------- | ----------------------------------------------- | ------------ | -------------------------------------------------------------------- |
| Browser | Publishable key plus browser auth session       | RLS-scoped   | Client components and Realtime subscriptions                         |
| Server  | Publishable key plus cookie-backed user session | RLS-scoped   | Server components, actions, route identity, and membership checks    |
| Admin   | Secret service-role key                         | Bypasses RLS | Worker and explicitly privileged server services after authorization |

Canonical constructors live in
[`src/lib/supabase/`](../../src/lib/supabase/). Passing a workspace ID to an admin
query is not authorization by itself.

## Privileged request pattern

A user-triggered privileged route must:

1. Verify the authenticated JWT identity.
2. Resolve active workspace membership with the server client.
3. Require the role appropriate for the operation.
4. Only then create or call an admin-backed service.
5. Scope every user-derived admin query to the already-authorized workspace.
   The manager maintenance reaper currently violates this rule, as called out
   below.
6. Repeat identity, workspace, version, or state predicates inside the final
   transactional RPC when the mutation must be atomic.

Return not-found for cross-workspace resource probes where revealing existence
would cross the tenant boundary.

The manager-triggered maintenance path is a current exception to this pattern.
It scopes stall detection and Linear reconciliation to the authorized
workspace, but invokes sandbox reaping without a workspace filter. The reaper
can therefore inspect and stop eligible Wallie-known resources for other
workspaces. Do not treat workspace-manager authorization on that endpoint as a
tenant-scoped reaper boundary.

The worker is different: it is an infrastructure principal and uses the admin
client directly across pipelines and stages, sessions, jobs, runs, messages,
artifacts, PR records, sandbox connection and capability state, workspace
configuration, and integration routing. Reconciliation also reads and decrypts
workspace secrets such as Linear API keys. Because the service role bypasses
RLS, explicit workspace and state predicates, transition guards, database
constraints, and narrowly scoped secret loaders are the worker's authority
boundaries.

## Tenant and identity model

- Tenant-owned rows carry `workspace_id`.
- User-global exceptions include profiles and personal agent credentials.
- Active workspace membership is the reusable authorization relationship.
- Tenant-owned references enforce that a child and its parent belong to the
  same workspace, through constraints or `internal.enforce_*_refs` triggers.
  BEFORE triggers fire in name order, so name a new reference trigger to sort
  after the table's `*_workspace_admission` trigger; otherwise a write to a
  deleted workspace reports a missing reference instead of the admission error.
- RLS policy and SQL privilege are separate gates. A policy cannot compensate
  for an accidentally broad grant, and a revoke cannot express row-level
  identity.
- Plaintext credential decryption stays in server-only services. Personal agent
  credential tables (`user_codex_credentials`, `user_claude_code_credentials`,
  `user_cursor_credentials`, `user_opencode_credentials`,
  `user_opencode_provider_credentials`) grant `authenticated` only column-level
  `SELECT` on non-ciphertext status columns, limited to the caller's own row by
  RLS, plus self-`DELETE`. Ciphertext columns are readable only by
  `service_role`. Routes read status and decrypt through the admin client after
  verifying the caller and scoping to that user id.
- Worker-only fencing and claim tokens are not readable by browser roles.
  `session_pull_requests.github_observation_token`,
  `repository_onboarding_status.setup_pr_observation_token`,
  `session_pr_refresh_queue.claim_token`, `session_pr_epochs.observation_id`,
  and `session_validation_asset_withholdings.cleanup_claim_id` are minted and
  checked only inside
  service-role RPCs. `authenticated` has column-level `SELECT` on every other
  column and keeps its existing write privileges, so Realtime payloads omit the
  token. On these tables an RLS-client read must name its columns (`select=*`
  fails with 42501), and a migration that adds a column must also grant
  `SELECT` on it to `authenticated` if members should read it. New claim,
  lease, or observation tokens on member-readable tables should follow the same
  pattern.
- Service-only tables revoke authenticated access and use explicit restrictive
  policies as defense in depth.
- Every `internal` table has RLS enabled with no policies. Access is through
  roles that bypass RLS (`postgres`, `service_role`) or definer functions owned
  by `postgres`.
- Owner policies call `(select auth.uid())`, never a bare `auth.uid()`, so the
  identity is resolved once per statement instead of once per row.
- Execution policy revisions and current pointers are readable only through
  workspace-membership RLS. `save_execution_policy` is service-only and rechecks
  active manager identity plus optimistic revision. Session pins, repair
  reservations, usage provenance, and exhaustion are service-owned lifecycle
  state; browser roles cannot call `record_session_run_usage` or privileged
  budget-state RPCs. See [Execution budgets](execution-budgets.md).

## New public table checklist

One migration introducing a tenant-owned table should include:

- `workspace_id`, foreign keys, and deliberate delete behavior.
- Cross-workspace consistency enforcement for every tenant-owned reference.
- Domain constraints and indexes.
- `ALTER TABLE … ENABLE ROW LEVEL SECURITY`.
- Initial `REVOKE ALL`, followed by narrow role and column grants.
- Named policies for each authenticated operation that is actually granted.
- Service-role privileges where worker or privileged services need them.
- Realtime publication and replica identity only when a real subscriber needs
  them.
- Positive member access and negative cross-workspace tests.

Do not leave RLS, grants, or cross-tenant triggers for a later migration unless
the table is unreachable until that migration lands.

## Function and RPC security

Prefer `SECURITY INVOKER` when ordinary grants and RLS are sufficient.

Use `SECURITY DEFINER` only when the function needs elevated authority or owns a
transactional invariant. Every definer function must:

- Set a fixed safe `search_path` and schema-qualify referenced objects.
- Revoke execution from `PUBLIC`, `anon`, and every unintended role.
- Grant the exact intended signature to the narrowest role.
- Re-establish grants when a signature changes.
- Validate `auth.uid()`, active membership, workspace, and resource
  relationships internally when exposed to authenticated callers.
- Accept only already-authorized inputs when service-role-only.
- Have success, wrong-workspace, wrong-role, stale-state, and direct-call tests
  appropriate to its authority.

`supabase/tests/definer_rpc_exposure.sql` compares the applied catalog with
explicit lists: every `public` definer function that `authenticated` or `anon`
can execute, every definer function executable by `PUBLIC`, and every definer
function whose `search_path` is not empty. Adding or exposing a definer function
means updating that list in the same change, after the function validates the
caller as described above. `internal.can_access_factory` and
`internal.can_manage_factory` require a `factories` row matching the full
`(workspace_id, factory_id)` pair for every caller, including the service role
and workspace owners and admins.

`supabase/tests/schema_invariants.sql` checks rules that hold across every
table, column, policy, and function in `public` and `internal`: RLS is enabled
on every table; every `public` table has `workspace_id` or a listed exemption;
every definer function sets `search_path = ''`; the `public` functions that
`authenticated` can execute match a checked-in snapshot and `anon` can execute
none; no text-like column named for ciphertext, a secret, a token, or a key is
readable by `authenticated` or `anon`; and every policy that applies to
`authenticated` either denies outright or depends on a membership helper such
as `internal.can_access_session`. Current exceptions are listed in the file with
a reason. A new table, column, policy, or callable RPC that breaks a rule fails
the file; fix it rather than extending a list, or add it to the list with a
reason after review.

`public.ensure_own_profile` stores the caller's Auth email (`auth.users.email`)
as `profiles.primary_email` and ignores its `actor_email` argument, which stays
only for signature compatibility.

RLS predicates are evaluated per row, so their shape decides read cost:

- Do not write `EXISTS (select … from <parent> where … and <definer helper>(…))`
  in a policy. The planner may hash that subquery over the entire parent table,
  calling the helper once per parent row. Use one definer helper keyed on the
  row's own foreign key instead, as `internal.can_access_agent_run` does for run
  transcripts.
- A SQL-language definer helper that calls another non-inlinable SQL helper
  re-plans the inner one on every call (about 0.5 ms on Postgres 17). Write
  per-row helpers in PL/pgSQL and make the nested call a bare `return <call>`
  expression so its plan is reused for the rest of the transaction.
  `internal.can_access_session`, which backs most session-child policies, has
  this shape (`20261220181700_member_read_latency.sql`).
- An invoker page RPC pays every table's policy for each row it reads, not each
  row it returns. Select the page from an index whose order matches the page,
  attach a parent with a correlated `LIMIT 1` primary-key probe rather than a
  plain join so the planner cannot hash-join and sort the whole set, and add
  per-row decorations (repositories, pull requests, latest run) after `LIMIT`.
- A "newest child of a parent" lookup needs an index covering every equality
  predicate and the order, such as
  `agent_runs (workspace_id, session_id, created_at desc, id desc)`, so it stops
  at the first visible row instead of checking the policy for every child.

RPCs that the worker polls should not pay for a wide candidate query when there
is nothing to do. After authorization, locks, and any housekeeping the idle
path already performs, add an `EXISTS` guard over a subset of the candidate
query's own tables and conditions, and return the idle result when it finds
nothing. The guard must be implied by every row the candidate query can return.
`20261219100000_guard_benchmark_evaluation_reconcile.sql` and
`20261220125700_polling_rpc_idle_guards.sql` are the examples. Do not restate a
frequently edited function such as `claim_next_agent_job` only to add a guard.

`session_source_deliveries` is the durable source record of every attempt
(bundle, fallback, source identity) and is referenced by checkpoint publication
and Git lineage. It no longer drives pull requests, which are owned by
`session_pr_sync`. The legacy per-attempt PR queue was retired in
`20261220171700_retire_legacy_source_delivery.sql`, and
`20261220182000_drop_retired_source_delivery_queue.sql` dropped its stub RPCs,
queue columns and delivered-ref guard. A changed source must keep its digest and
either its checkpoint object or its fallback bytes
(`session_source_deliveries_check`). Source records are written only by
`prepare_run_source_and_checkpoint_publication`, which calls
`internal.prepare_session_source_delivery`; source preparation is not exposed
through the Data API. `20261220182400_drop_source_delivery_title_body.sql`
dropped the unused `title` and `body` columns, which only the retired queue read.
It kept `prepare_session_source_and_checkpoint_publication`, the previous RPC
with `p_title` and `p_body`, as a wrapper for workers deployed before it;
`20261220182600_drop_legacy_source_publication_rpc.sql` dropped that wrapper.

Service-role RPCs such as atomic session creation or job claim do not replace
route authorization. They own atomicity after a trusted caller has established
who may request the operation.

For these flows, the supported service-role surface is deliberately narrow:
`claim_next_agent_job(integer)` owns worker scheduling and workspace-capacity
enforcement, while `create_session_with_first_job(...)` allocates the workspace
session number in the same transaction that creates the session, first job, and
first run.

## Forward migration workflow

1. Never edit, delete, or rename the baseline or an applied migration.
2. Add one migration with a unique 14-digit timestamp prefix.
3. Make the new schema compatible with the currently deployed web and worker
   versions.
4. Backfill before adding `NOT NULL` or a stricter constraint.
5. Deploy code that can read old and new representations.
6. Contract old columns, values, or function signatures only in a later rollout
   after old processes can no longer call them.
7. Regenerate TypeScript bindings from the applied local schema.
8. Prove a clean reset and, for destructive or rolling changes, an isolated
   upgrade from the previous schema.

Dropping a column while an older worker is still running is not a safe
"forward-only" migration. Use expand, compatible deployment, backfill, and
later contract.

Function replacement must account for Postgres's exact argument signature.
Dropping an old overload and creating a new one in one migration is acceptable
only when no deployed caller still requires the old signature and grants are
reapplied explicitly.

Sandbox connection mutations follow that rule for the retired Vercel lock:
`workspace_sandbox_connection_mutations` plus
`begin_sandbox_connection_mutation(workspace_id, provider)` is the only
mutation-lock mechanism. The dual-lock compatibility window with
`workspace_vercel_sandbox_connection_mutations` /
`begin_vercel_sandbox_connection_mutation` ended after the legacy endpoint was
retired; deploy application code that no longer calls the legacy RPC before
applying the schema drop so no old instance races the removal.

## Generated bindings

Generate against local Supabase:

```bash
pnpm db:types
```

Then inspect the complete diff. To check freshness without rewriting the file,
run `pnpm db:types:check` (`scripts/check-db-types-drift.ts`). The CI
`database-tests` job runs it against the freshly migrated local schema.

Application code must not cast away generated types merely to hide a stale
projection. When a deliberate forward RPC is temporarily ahead of bindings,
isolate the cast at one owner and remove it when bindings catch up.

Supabase methods may depend on their client receiver. Call `client.rpc(...)` or
bind deliberately; do not detach a raw method and rely on a context-free test
mock.

## Realtime and Storage

- Realtime tables are explicitly added to the publication.
- Consumers of delete events may require `REPLICA IDENTITY FULL`.
- Publication changes must be applied on a live local stack (`supabase db reset`
  and `pnpm check:db-tests` when the stack is running). SQL-text assertions are
  not a substitute.
- Storage buckets have their own access surface. Public object reads do not
  imply public mutation authority.
- Workspace-avatar mutation is mediated by privileged server code with size and
  MIME validation; authenticated clients do not receive a service-role storage
  client.

## Required proof

| Claim                                  | Proof                                                                                          |
| -------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Migration chain is self-consistent     | `supabase db reset`                                                                            |
| SQL privileges and RLS behavior        | `pnpm check:db-tests` plus the relevant identity matrix                                        |
| Generated schema projection is current | `pnpm db:types:check` (or `pnpm db:types` and a clean generated diff)                          |
| Migration versions are unique          | Existing migration-version Vitest                                                              |
| Realtime projection is current         | pgTAP catalog assertion in `supabase/tests/realtime_publication.sql` via `pnpm check:db-tests` |
| Rolling compatibility                  | Isolated upgrade using the prior schema and old/new caller versions                            |
| TypeScript consumers remain sound      | Focused tests and `pnpm check`                                                                 |

String inspection of SQL is useful for narrow projections; it is not a
substitute for applying the migration or exercising Postgres identities.

## Known implementation gaps

- Some privileged paths use the admin client for reads that an already
  authenticated RLS client could perform.
- A temporary loose Supabase client remains in production call paths.
- Manager-triggered maintenance scopes stall and Linear work to one workspace
  but runs sandbox reaping globally.
- Definer function grants are inventoried in CI, but table grants and RLS
  policies have no equivalent applied-schema inventory.
- Most migration tests inspect source text; the transactional session-creation
  pgTAP suite is the main current database-executed authorization model.

Treat these as migration targets. Do not copy them into new code as precedent.
