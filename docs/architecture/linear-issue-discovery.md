# Linear issue discovery

Enable discovery on a mapped Linear team or project. The factory's published
definition supplies the named agent, writer repository, execution grant, and
budget payer. A discovery configuration pins that definition until an operator
confirms a replacement. Publishing another definition pauses discovery: no
issue starts a session until an owner or admin saves the configuration again.
The settings and the connector history report paused discovery as off, the same
way as discovery that someone turned off. Activating the pinned definition
again, for example by a rollback, resumes it unless it was saved as off first.

| Setting       | Effect                                                                             |
| ------------- | ---------------------------------------------------------------------------------- |
| Resource      | The exact Linear team or project in the verified organization                      |
| States        | One to twenty Linear workflow state IDs                                            |
| Label         | An optional issue-label ID                                                         |
| Service actor | An optional verified Linear actor link to the factory's approved service principal |

For human attribution, the issue creator needs a verified link and current
access to the mapped factory. For service attribution, the authenticated
Linear viewer must match the configured identity. The execution grant supplies
the payer in both cases. An explicitly configured project takes precedence over
team discovery of the same issue. Disabling the project stops discovery there.

The worker fetches at most one 20-issue page per due resource during a sweep,
using Linear's issue filters and Relay cursor. Each page and its cursor advance
commit together under the current installation, mapping and configuration
revisions. A workspace/tenant/issue UUID receipt deduplicates replays and moves
between resources and retains the normalized issue-state event. Linear's
previous issue identifiers also protect legacy links after a team move. Session
origin links retain the human-readable issue identifier and URL. The
conversation source uses the mapped resource UUID as its namespace and the
canonical issue UUID as its thread ID.

A provider rate limit defers polling for every mapping that uses the same
workspace credential and material revision. The next worker sweep respects the
recorded deadline. Newly verified credential material can poll immediately.

Discovery uses its own cursor. The linked-session reconciler still records the
first coherent state span as a baseline and applies later transitions through
its existing receipts. Those transitions include Rework, which intentionally
re-runs an approved session that is still unarchived; see the
[lifecycle contract](pipeline-worker-lifecycle.md#the-three-status-domains).
[Linear filtering](https://linear.app/developers/filtering),
[Linear pagination](https://linear.app/developers/pagination).

## Configuration

Use `GET` and `PUT` on
`/api/workspaces/{workspaceId}/factories/{factoryId}/linear-discovery/{resourceId}`.
A workspace owner or admin can save `enabled`, `expectedRevision`, the current
`mappingRevision`, `stateIds`, and optional `labelId` and `serviceActorId`.
Enabling or changing a configuration restarts discovery from the first page.
`GET` returns `enabled` as false while the configuration pins a definition that
is no longer active.

## Qualification

1. In a disposable Wallie project, save the approved test organization's Linear
   key. Verify that organization and the exact test resource, then configure the
   installation and publish the resource mapping.
2. Verify and link the selected existing test issue's creator. For service
   attribution, use an approved service identity whose ID matches Linear's
   authenticated viewer.
3. Enable discovery for the issue's state and a label unique to that test
   fixture. Use the existing service-backed factory definition.
4. Run one scoped sweep with the disposable project's app environment. The
   sweep records the qualifying session and its first queued job.

```bash
node --env-file=.env.local --import ./scripts/register-server-only.mjs --import tsx --input-type=module - <<'JS'
import { createRequire } from 'node:module';
const load = createRequire(import.meta.url);
const { createSupabaseAdminClient } = load('./src/lib/supabase/admin.ts');
const { reconcileLinearIssueDiscovery } = load('./src/lib/connectors/linear-discovery.ts');

const database = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://invalid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname)) {
  throw new Error('Use a disposable local Supabase project.');
}
const workspaceId = process.env.OP672_WORKSPACE_ID;
if (!workspaceId) throw new Error('Set OP672_WORKSPACE_ID to the disposable workspace.');
console.log(await reconcileLinearIssueDiscovery(createSupabaseAdminClient(), { workspaceId }));
JS
```

5. Open the session in Wallie and verify its Linear origin link. After the next
   polling interval, run the same command again and verify that the session and
   its first queued job are unchanged.

## Linked Linear outcomes

A mapped Linear team or project can publish Wallie progress and outcomes to
the issue that started the session. Each notice includes the signed-in Wallie
session link. Review notices include the exact stage and artifact version.
Each approved artifact gets its own outcome comment, so a session that Rework
runs again also reports its later completion.
The outbox assigns each comment a stable Linear comment UUID. If a write has
an unknown result, Wallie reads that exact comment before settling the
delivery.

An owner or admin configures the resource at
`/api/workspaces/{workspaceId}/factories/{factoryId}/linear-outbound/{resourceId}`.
Use `GET` to load the current policy and mapping revisions. A `PUT` includes
`expectedRevision`, `mappingRevision`, `commentsEnabled`, and `statusMapping`.
Set `statusMapping` to null to disable automatic transitions. A mapping pins
the exact Linear `teamId`, `fromStateId`, and `toStateId`.

Disabling the resource mapping suspends comments and transitions, and `GET`
returns them as off. Enabling the mapping resumes the saved policy without
another save. Notices queued before the mapping changed are not sent.

An automatic transition requires final approval, a current configured
mapping, and the original open Linear state span on the same issue. Wallie
checks the span before sending. Linear applies the update through its normal
issue mutation, which has no atomic compare-and-set argument. Wallie records
the delivery separately from the session so a change in provider access
preserves the conversation and review history.
