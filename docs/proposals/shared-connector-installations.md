# Proposal: connector installations shared across workspaces

Status: **decided: Option A** (2026-12-13). The open questions were settled with these defaults:

- Resources stay exclusive, and an admin of the owning workspace releases one explicitly (`released_at`).
- Linear linking requires `viewer.admin` on the workspace's own key.
- Slack linking requires a Slack admin or owner, which adds the `users:read` scope.
- Workspaces don't show which other workspaces use the same tenant.
- Disconnecting affects only that workspace.
- Ship order: GitHub, then Linear, then Slack.

Line numbers marked `init:` refer to `supabase/migrations/20260422000000_init.sql`.

## Current state

### Tables

- **`internal.connector_installations`** (init:9277) is scoped to one workspace.
  - Columns: `id, workspace_id, provider, external_tenant_id, external_installation_id, generation, legacy_credential_id, linear_material_revision, disconnected_at`.
  - `legacy_credential_id` is polymorphic and has no FK. It points to one of:
    - `github_installations.id`
    - `workspace_secrets.id` (`LINEAR_API_KEY`)
    - `slack_connector_credentials.credential_id`
  - Liveness is computed by `internal.connector_installation_is_available()`.
- **`public.factory_connector_resources`** (init:74955) maps an external team, project, repository or channel to one factory.
  - Mapping history lives in `factory_connector_mapping_revisions`.
- Provider-specific tables:
  - `internal.slack_connector_credentials`: the encrypted bot token.
  - `internal.slack_connector_oauth_states`
  - `internal.connector_actor_links`
  - Outbound deliveries and cursors, Linear discovery, and `github_connector_*` tables, all keyed by installation or resource.

### Code

- UI: `src/features/factory-connectors/*`.
- Logic: `src/lib/connectors/*`. `setup.ts` and `installations.ts` handle install; `linear-discovery.ts` and `slack/*` handle the providers.
- Doc: `docs/architecture/connector-installations.md`.

### What forces one workspace per external tenant (three layers)

1. **A global unique constraint on installations:** `connector_installations UNIQUE (provider, external_tenant_id, external_installation_id)` (init:76619).
   - For Linear, both values are the Linear organization id.
   - For Slack, the values are `(team_id, app_id)`.
   - For GitHub, the values are `(owner id, installation id)`.
2. **An explicit refusal in the configure functions:** `configure_connector_installation` (init:45634, check at :45654) and `configure_slack_connector_installation` (check at :46488) raise "Connector installation is unavailable" when another workspace has already claimed the tenant.
3. **A global unique constraint on resources:** `factory_connector_resources UNIQUE (provider, external_tenant_id, resource_kind, external_resource_id)` (init:79651). Each Linear team or project, GitHub repository or Slack channel can be mapped to only one factory across the whole deployment.
   - Ingest depends on this, because it resolves to exactly one row:
     - `ingest_github_connector_work` and `ingest_github_connector_comment`
     - `enqueue_slack_connector_event`
     - Linear discovery's per-resource polling

`connector-installations.md:12-15` states the rule: only the first workspace that configures the connector for a GitHub installation can use it.

### Credentials per provider

- **Linear:**
  - There is no OAuth and no credential owned by the connector. The connector verifies and pins the workspace's personal `LINEAR_API_KEY` (`workspace_secrets`) by id and `material_revision`.
  - Intake is polling, not webhooks. `linear-discovery.ts:211` checks that `organization.id` equals the pinned tenant.
  - Outbound goes through `resolve_linear_connector_delivery`, which returns the encrypted key.
- **GitHub:** the credential is the workspace's own `github_installations` row. Tokens are minted from the App key.
- **Slack:** OAuth flow `start_slack_connector_oauth` → `/api/slack/callback` → `consume_slack_connector_oauth` → `configure_slack_connector_installation`. The bot token is stored with AES-GCM v2 in `slack_connector_credentials`.
- **Webhooks:**
  - GitHub: `/api/github/webhooks`, verified with one app-wide HMAC secret.
  - Slack: `/api/slack/events`, verified with the global `SLACK_SIGNING_SECRET`.

### Permissions and RLS

- Install and disconnect need factory manager and workspace owner/admin (`assert_factory_secret_binding_owner`, init:4150).
- `connector_installations` and `slack_connector_credentials`: RLS on, no policies, no grants. They are reachable only through SECURITY DEFINER functions granted to service_role.
- Users get read-only access to mapping tables through `can_access_factory`.
- Disconnecting (`disconnect_connector_installation`, init:49158) clears the credential pointer and Slack token, sets `disconnected_at` and bumps `generation`. Mappings and actor history are kept.

### How shared GitHub installations work today (the model to follow)

These came in #1253, #1260 and #1273.

- **Schema:**
  - `20261220201500_shared_github_installations.sql` dropped the global unique key on `github_installations.installation_id`.
  - `UNIQUE (workspace_id)` stays. There is one `github_installations` row per (workspace, installation), and each workspace has its own copy of `github_repositories`.
  - There is no join table and no shared credential row, so RLS did not change: each row is still scoped to its workspace.
- **Linking** (`POST /api/github/link`, `src/app/api/github/link/route.ts`, then `/api/github/callback`):
  - The user must be a workspace owner or admin (`requireWorkspaceAccessById(..., { requireManager: true })`).
  - Ownership is proven with a short-lived GitHub user-to-server token from a state-cookie + PKCE flow: `verifyGitHubInstallationOwnership` in `src/features/github/oauth.ts:127`.
    - For a user account: the account must be the user's own.
    - For an organization: `/user/memberships/orgs/{login}` must return an active `admin`.
  - The token is never stored.
  - The picker (#1273) lists only installations the user could link.
- **Revocation:**
  - Unlinking in one workspace deletes only that workspace's row (`disconnectGitHubInstallationForWorkspace`, `src/features/github/service.ts:273`).
  - GitHub's `installation.deleted` and `suspend` events update every linked row (`src/features/github/webhooks.ts:113-150`).
  - Webhooks that concern work fan out per linked workspace (`forEachLinkedWorkspace`, and per-workspace subtransactions in `ingest_factory_github_automation_pr`).
- **The gap:** the factory connector built on that GitHub row was not made shareable. The migration header says so: "internal.connector_installations stays one workspace per external installation".

### Organization model

There is no organization entity above workspaces. Users belong to several workspaces through `workspace_members` (role `owner | admin | member | agent`). "Same organization" can only be proven through the provider: a GitHub org admin, a Linear workspace admin, or a Slack workspace admin or owner.

## The problem

A company running several Wallie workspaces against one Linear workspace or one Slack workspace hits a wall in the second Wallie workspace: it shows "Connector installation is unavailable".

- **GitHub:** the App installation is already linked to both workspaces, but only the first can use the connector. The UI offers a link that then dead-ends.
- **Linear:** each Wallie workspace already holds its own API key for the same Linear organization, yet only one may configure the connector. The other workspaces' factories can't discover issues from any Linear team, even teams nobody has mapped.
- **The workaround:** split the work into separate Linear or Slack tenants, or put everything in one workspace. That defeats having separate workspaces for multi-tenancy.

## Options

### Option A: per-workspace installation rows, exclusive resources (mirror GitHub)

Change only the installation layer:

- **Schema:**
  - Drop the global `UNIQUE (provider, external_tenant_id, external_installation_id)`.
  - Keep `UNIQUE (workspace_id, provider, external_tenant_id)`.
  - Remove the "claimed by another workspace" refusals.
  - Each workspace gets its own `connector_installations` row, with its own `generation`, credential pointer and disconnect state.
- **Resources stay globally exclusive:** a given Linear team, GitHub repository or Slack channel still maps to one factory in one workspace. Sharing an installation means different workspaces can map different teams, repositories and channels of the same tenant. Ingest still resolves exactly one row, so **no event fan-out is needed** and work is never duplicated.
- **Linking (owner or org admin only, proven by the provider), like GitHub:**
  - **GitHub:** reuse the existing link flow. A workspace may configure the connector for its own `github_installations` row once that row exists, and the row exists only after the OAuth admin proof.
  - **Slack:** for every workspace after the first, require the existing Slack OAuth with a `link-installation` purpose. The installing Slack user must be a Slack workspace admin or owner: check `users.info` for `is_admin`/`is_owner`, which needs `users:read`. Each Wallie workspace stores **its own encrypted copy** of the bot token from its own OAuth exchange, so no credential is shared across rows.
  - **Linear:** there is no OAuth today. Proof is "this workspace's own `LINEAR_API_KEY` reaches the same organization, and its `viewer.admin` is true". Each workspace keeps its own key, so revoking one key affects only that workspace. If a personal key isn't strong enough proof for you, this depends on moving Linear to OAuth (see open questions).
- **Revocation:**
  - Disconnecting in one workspace touches only that workspace's row. Its factories' mappings become unavailable. Other workspaces are unaffected, and their resources stay mapped.
  - A provider-side uninstall fans out to **every** workspace row for the tenant:
    - GitHub `installation.deleted` already deletes all linked `github_installations` rows, which makes each connector row unavailable.
    - Slack: handle `app_uninstalled` and `tokens_revoked` for every row matching `(team_id, app_id)`. Today they resolve to one row.
    - Linear: a key that is revoked or rotated already shows as `credential_unavailable` for that workspace only.
  - **Reclaiming a resource needs new work.** Today a resource row stays reserved forever.
    - Disconnecting keeps the `factory_connector_resources` row.
    - Disabling a mapping only appends a mapping revision.
    - `publish_connector_resource_mapping` (init:59272) rejects any existing row whose `(workspace_id, factory_id, installation_id)` differs from the caller's (init:59296–59301), before it checks availability.
    - So without a change, a team workspace A once mapped can never move to workspace B, or to another factory in workspace A.
  - **Proposed fix, history-safe:**
    - Add `released_at` to `factory_connector_resources`.
    - Replace the global unique constraint with a partial unique index `WHERE released_at IS NULL`.
    - Add a `release_connector_resource` RPC that the owning workspace's owner or admin can call when the mapping is disabled or the installation is disconnected. It takes the existing lock and generation checks.
    - Mapping revisions, deliveries, cursors, actor links and discovery state stay on the released row. A new claim creates a new row, so history is never rewritten or carried into another workspace.
    - Ingest and authority lookups add `released_at IS NULL`.
  - pgTAP tests for reclaiming:
    - A resource can't be claimed while it is active elsewhere.
    - Release, then claim from another workspace.
    - The old workspace's history is still readable only by it.
    - A late event for a released row is ignored.
  - Alternative, if you'd rather not build this: state plainly that a resource stays reserved by the first workspace even after disconnect.
- **RLS:** no new policies. Rows stay scoped to one workspace and service-only.
  - pgTAP tests needed:
    - Two workspaces configure the same tenant.
    - A resource claimed by workspace 1 is refused in workspace 2.
    - Disconnecting in workspace 1 leaves workspace 2 available.
    - Slack uninstall marks both unavailable.
    - Grants are unchanged.
    - A lock-isolation test, as in `github_installation_shared_lock_isolation.sql`.
- **Migrations:** one forward-only migration drops the installation constraint and redefines the two configure functions plus Slack event resolution, with no backfill. A second adds `released_at`, swaps the resource unique constraint for a partial index, and adds the release RPC. Existing rows stay active, so it needs no backfill either.

|               |                                                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Security      | Credentials stay per workspace, the same blast radius as today. Linking needs owner/admin in Wallie plus admin proven by the provider.                             |
| Multi-tenancy | Unchanged; there are no rows that span workspaces.                                                                                                                 |
| UX            | Covers the common case: one org, several workspaces, each owning different teams, repositories or channels. It can't put the same Linear team into two workspaces. |

### Option B: Option A, plus shared resources with fan-out

Do Option A, and also drop the global resource unique constraint, so one Linear team or Slack channel can feed factories in several workspaces.

- Ingest must fan out per workspace, like `ingest_factory_github_automation_pr`, with per-workspace subtransactions and retry handling for workspaces that are busy.
- **Conflicts on the external system:**
  - Two factories would each start a session for the same Linear issue.
  - Both would write Linear status, comments and labels through outbound deliveries.
  - Slack review threads would get replies from two factories.
  - So this needs ownership rules per issue: for example, first claim wins, or label-based routing, with every other workspace read-only.
- Outbound cooldowns and subscription cursors are keyed per resource and would need to be re-keyed per workspace.

|               |                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Security      | Same as A.                                                                                                                      |
| Multi-tenancy | Rows stay per workspace, but a single external event now writes into several tenants. This needs careful pgTAP isolation tests. |
| Migrations    | Larger: several functions and new keys.                                                                                         |
| UX            | Most flexible, but outcomes on the shared Linear issue get confusing.                                                           |

### Option C: one shared installation owned by a user or org, linked into workspaces

- A new table, `internal.connector_installation_links (installation_id, workspace_id, linked_by, linked_at)`. The installation and its credential are stored **once** and owned by the user who linked it, or by a new org entity.
- Rotation and revocation happen in one place, and a credential owner could see every workspace that uses it.

|               |                                                                                                                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Security      | One credential now acts for several tenants. Decrypting it on behalf of workspace B uses a secret that workspace A's admin entered. When the owning user leaves workspace A, ownership needs rules. A compromised link spans tenants. |
| Multi-tenancy | Breaks the one-workspace-per-row invariant that all connector, outbound and actor-link functions rely on. RLS and every SECURITY DEFINER function would need to join through links.                                                   |
| Migrations    | Largest: a credential model with no org entity to hang it on.                                                                                                                                                                         |
| UX            | Cleanest admin story ("manage once"), but there is no org concept in the product to show it in.                                                                                                                                       |

## Recommendation

**Option A.** It matches the decision already made for GitHub: shared installations are allowed, only an owner or org admin may link one, and ownership is proven through the provider. It keeps every credential and row scoped to one workspace, so RLS and the blast radius don't change. Because resources stay exclusive, there is no webhook fan-out or duplicate work.

Suggested order, one small PR each:

1. **GitHub connector:** the link proof already exists, so this is the smallest change. Drop the global installation constraint, remove the configure refusal, and update `connector-installations.md`. Add pgTAP tests.
2. **Linear connector:** allow the same organization per workspace, with a `viewer.admin` proof on that workspace's key. Add pgTAP and unit tests, plus a ui-proof of the connector setup copy.
3. **Slack connector:** an OAuth link with a Slack admin check, a token per workspace, and uninstall fan-out. Add pgTAP tests and ui-proof.

Revisit Option B later only if users actually ask to route one Linear team into two workspaces.

## Open questions for the founder

1. **Resource exclusivity:** is it acceptable that a given Linear team or project, GitHub repository or Slack channel still belongs to one factory across all workspaces (Option A)? Or is "the same team in two workspaces" a real need (Option B)?
2. **Linear proof:** is "this workspace's own Linear API key belongs to a Linear admin of the same organization" enough to link? Or should shared Linear wait until Linear moves to OAuth, so the proof comes from an OAuth flow as with GitHub?
3. **Slack proof:** should linking a second workspace require a Slack workspace admin or owner (adds the `users:read` scope)? Or is "the user could complete the app install OAuth" enough, which in many Slack workspaces any member can do?
4. **What another workspace can see:** should workspace B see that the tenant is also connected in workspace A (for example, "also used by 2 other workspaces you belong to", limited to the user's own memberships, as the GitHub picker does)? Or should it stay invisible?
5. **Disconnect semantics:** please confirm that disconnecting in one workspace must never affect other workspaces, and that only a provider-side uninstall or a revoked credential disconnects all of them.
6. **Reclaiming resources:** should a disabled or disconnected mapping be released only by an explicit admin action (recommended), released automatically on disconnect, or never released?
7. **Order:** should GitHub, then Linear, then Slack ship as three PRs, or do you want Linear first because it is the onboarding default?
