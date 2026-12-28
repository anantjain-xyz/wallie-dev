# Factory scope and membership

Workspace remains the tenant boundary. A factory is a named child of exactly one
workspace that owns a scoped set of sessions, pipelines and GitHub repositories.
Each workspace has one default factory, which owns every resource that is not in
a named factory.

| Record              | What it records                                                                                                                                                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Factory             | Stable UUID, workspace ownership, name, workspace-unique slug, `active`/`archived` status and archive attribution. `is_default` marks the workspace default factory.                                                                                                         |
| Factory membership  | A workspace member's `manager` or `member` grant for one factory, with grant attribution, revocation attribution and append-only history. Active grants are unique per factory/member.                                                                                       |
| Factory audit event | Immutable `factory.created`, `factory.renamed`, `factory.slug_changed`, `factory.archived`, `factory.restored`, `membership.granted`, `membership.revoked`, `membership.suspended` and `membership.reinstated` events. Actor and subject attribution survive member removal. |
| Scoped resource     | `sessions.factory_id`, `pipelines.factory_id` and `github_repositories.factory_id`. A resource stays in its factory for its full lifetime.                                                                                                                                   |

## Access resolution

`internal.can_access_factory(workspace_id, factory_id)` is true for an active
workspace owner/admin or an active factory member. `internal.can_manage_factory`
is true for the same workspace managers and for factory `manager` grants. Both
helpers also require the workspace deletion fence to be clear. Ordinary members
only see their granted factories; workspace managers remain operators over every
factory in their workspace.

Row-level security uses the same helpers for factory lists, definition history,
sessions, pipelines, repositories, pipeline stages, run and artifact evidence,
review threads, git/PR/validation lineage and validation storage objects.
Child rows inherit the session's factory fence through
`internal.can_access_session(session_id)`. Repository profiles, onboarding
status, and repository capability checks inherit access from their repository.
The `sessions`, `agent_runs`, `github_repositories`,
`workspace_repository_profiles` and `factory_definition_revisions` read policies apply the same rule through
`internal.current_user_factory_ids()`, the set of factories
`can_access_factory` admits, resolved once per statement (see
[database-and-rls.md](database-and-rls.md)).

New workspace members inherit a `member` grant in the default factory. Owners
and admins get operator access from their current workspace role. Demotion
removes that access while preserving explicit factory grants. Deactivation
removes factory access and records `membership.suspended`. Reactivation records
`membership.reinstated`.

## Lifecycle and admission

Creating a factory requires a workspace owner/admin. The creator becomes its
first manager. Archive and restore are audited operator actions available to a
workspace manager or a factory manager. An archived factory

- rejects new session admission with `P0011` while keeping the factory, its
  pinned sessions, artifacts and audit history readable by authorized people
- rejects new pipeline and repository creation while GitHub sync continues to
  refresh existing repositories, remove disconnected ones and take back the
  ones the factory had before
- cannot receive new membership grants until restored.

Existing sessions do not need to be rewritten or moved when a factory is
archived. Restoring the factory reopens admission without changing any pinned
session identity. When workspace member removal would leave a factory without
an explicit manager, the factory promotes an eligible member when one exists.
Workspace operators can still manage factories with no explicit manager.

Disconnecting GitHub, or removing a repository from the installation, deletes the
repository's row, so it is unusable and unreadable at once.
`internal.github_repository_identities` remembers its ID and factory per
workspace and GitHub repository ID. When GitHub sync brings it back it returns to
that factory with that ID, so definitions, grants and history that name it apply
again. A repository the workspace never had goes to the default factory.

Factory definitions can only reference pipelines and repositories in the same
factory. Session repository lookup and Git pinning also enforce this scope.

## Inbox, Sessions, and Runs

With no `factory` in the URL, the Sessions Board and List and the Runs list use
the authorized default factory when available. A factory ID scopes rows and
counts to that factory while it is active.
`factory=all` reads across the viewer's authorized active factories. The app
scopes rows, counts, and filters before paging. An explicitly archived scope
shows the same unavailable state as a factory the viewer can't access, without
falling back to the default or All. Switching factories resets stage and
pagination filters.

Only **Workspace → Factories** lists archived factories. Restoring
one returns the same factory ID to browse results. Authorized links to exact
sessions, runs, and retained evidence keep working. Those detail views do not
make the factory available for browsing or widen access to other evidence.
Analytics stays active-only. Managers can pause, resume, or rebuild projections
from the archived factory’s Reporting disclosure in Workspace → Factories. Archiving does not
change the projection state.

Sessions is where people move and review work. Runs opens directly from the
workspace navigation and lists execution attempts and their outcomes. Opening
an attempt locks the scope to its factory. The inspector's Back link restores
the list's factory, filters, and page when opened from Runs.

## Commands

| Command                                                                | Purpose                                                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `read_factory_scope(workspace, actor)`                                 | Accessible factory rows plus session/pipeline/repository/member counts and effective role. |
| `create_factory(workspace, actor, name, slug)`                         | Create a non-default factory and grant the creator manager access.                         |
| `archive_factory(workspace, factory, actor, reason)`                   | Stop new admission and record the archive event.                                           |
| `restore_factory(workspace, factory, actor)`                           | Reopen an archived factory and record the restore event.                                   |
| `grant_factory_membership(workspace, factory, actor, member, role)`    | Grant or update an active membership and record the event.                                 |
| `revoke_factory_membership(workspace, factory, actor, member, reason)` | Revoke membership immediately and record the event.                                        |

The browser edge exposes these through
`/api/workspaces/[workspaceId]/factories` and its `[factoryId]` lifecycle,
membership and audit routes. Routes call the service-role command RPCs only after
`requireWorkspaceAccessById`; the database independently checks the same actor
and factory-manager authority.

## Where people manage a factory

A factory's own records are edited in the Factory area, on its **Access** page
(`/w/<slug>/governance?factory=<uuid>`). The page has two parts: people access
and machine access (service principals, execution grants, tokens, app
connections, event subscriptions and the access audit).

- **Members** (`#factory-members`) lists explicit `manager` and `member` grants
  and lets managers add, change or remove them. Only workspace `member` rows can be
  assigned; owners and admins already operate every factory. The last explicit
  manager can't be removed or demoted until another manager is assigned, and the
  database enforces the same rule.
- **Factory details** (`#factory-details`) updates the display name
  (`rename_factory`) and slug (`set_factory_slug`) independently, including for
  the workspace default, and archives any factory except the default. Each
  command checks the displayed value and authorizes against the current
  workspace role or factory grant under lock. Archiving the factory being viewed
  opens its archived panel in Workspace → Factories, where it can be restored.

The Access page resolves only active factories the viewer manages, the same
authority as the API routes. Plain factory members and people without a grant
can't open it.

**Workspace → Factories** keeps the workspace-level jobs: the full
list, including archived factories, creating a factory, and an archived
factory's panel with its read-only roster, Reporting disclosure and restore.
Each active factory's **Manage** action opens its Access page, so every record
has one editor. Old `?manageFactory=<uuid>` Settings links forward to that
factory's Access page while it is active and the viewer can manage it;
otherwise they keep the archived panel or the unavailable notice. The
`#factory-row-<uuid>` and `#factory-setup` anchors still land on the workspace
list.

The directory and the browser factory-list API show the current slug as
metadata. App links, versioned API paths, connectors, grants and stored
definitions use stable factory IDs, not slugs. The legacy default is resolved by
`is_default`; `default` remains reserved to the original factory even if it
chooses a different slug. Every former slug stays reserved to its original ID
for the workspace's lifetime. That factory can reclaim it, but creation or an
edit can never attach it to another factory in the workspace. Reservations do
not add a slug lookup or change access.

Archive goes through `archive_additional_factory`, which preserves the
workspace default and calls the existing archive command for every other
factory. Archived factories keep their history and grants; restore one in
Workspace → Factories before editing it on its Access page. Factory grants never change workspace roles or access
to other factories.

See [Factory definition records](factory-definition-records.md) for definition
draft, revision and activation history.
