# Run retention and exports

Retention limits are set **per factory**, so a factory handling sensitive
customer data can keep content for less time than a product development
factory. Workspace owners and admins edit one factory's limits on **Factory →
Environment → Policies → Run retention**
(`/w/<slug>/policies?factory=<id>#run-retention`, built by
`factoryRunRetentionPath` in `src/lib/factory-section-routes.ts`). The section saves immediately (it is not part of the
factory definition draft) and joins the page's unsaved-edit guard. This is the only
place retention is edited; old Settings links (`#run-history`) forward here. Exports
stay workspace-wide and are requested from **Workspace → Usage & retention → Run
exports** (`/w/<slug>/workspace/usage#run-exports`).

| Data                                                                                                 | Retention rule                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Exact-attempt ordered events                                                                         | A finite setting expires terminal transcripts by run age. Blank keeps transcripts indefinitely.                                                              |
| Validation evidence files                                                                            | A finite setting expires eligible files by run and receipt age. Required evidence remains available for unarchived sessions. Blank keeps files indefinitely. |
| Run identity, usage, worker diagnostics, stage Markdown, checkpoint lineage, and validation receipts | Wallie preserves these records until workspace deletion.                                                                                                     |
| Export copies                                                                                        | Completed exports expire at seven days or the earliest source retention deadline, whichever comes first.                                                     |

Limits accept whole days from 1 to 3650 and apply to existing content. Workers
mark expired transcripts and evidence before purging their data. Catalog entries
continue to explain why content is unavailable.

The ordered-events migration removes the superseded transcript copies and
expires exports that included them. It keeps explicit worker diagnostics and
any recorded ordered events.

## Per-factory limits

`factory_run_retention` holds one row per `(workspace_id, factory_id)`. A
factory without a row keeps all three kinds of content indefinitely, which is
how every new factory starts. Each run is evaluated only against the limits of
its own session's factory: the sweep, the visual-proof sweep, the export
snapshot's source deadlines and the benchmark transcript-expiry readout all
join `sessions.factory_id` to the policy row. A run whose session or factory
does not resolve to a policy row matches no limit and is kept. Historical
context limits purge only that factory's context revisions and run memory
proposals. The safety rules above are unchanged: only terminal runs expire,
required evidence stays until its session is archived, current context
revisions stay, and existing withholdings are never reactivated.

Saves compare all three reviewed limits for that factory against its current
policy under the workspace lock. Shortening any limit requires confirmation
against those same values. Shortening a transcript or evidence limit in any
factory still expires the workspace's running and completed exports, because an
export can contain every factory's runs. When another editor saves first,
Wallie reloads the current limits and keeps the editor’s changed fields for
review. Saving does not run a sweep. Only active factories can be edited; an
archived factory keeps its saved limits, and they keep applying to its runs,
until it is restored and changed.

| Operation   | Endpoint                                                                | Authority                                  |
| ----------- | ----------------------------------------------------------------------- | ------------------------------------------ |
| Read limits | `GET /api/workspaces/[workspaceId]/factories/[factoryId]/run-retention` | Workspace owner or admin                   |
| Save limits | `PUT` on the same path, through `save_factory_run_retention`            | Workspace owner or admin, rechecked in SQL |

Factory managers who are not workspace owners or admins cannot change
retention. Members with access to a factory can read its row through RLS.

The worker's `p_workspace_limit` argument to `mark_expired_workspace_run_content`
and `mark_expired_visual_proofs` bounds the number of factory policies swept per
call (least recently swept first).

### Migration from workspace limits

`20261220200200_factory_run_retention` copied each workspace's
`workspace_run_retention` limits to every factory in that workspace, active or
archived, so no content expires sooner or stays longer on deploy. That table
stays in place but is no longer read or written, and
`save_workspace_run_retention` now refuses with `PT409` so an old Settings page
asks the editor to reload. A later migration can drop both.

## Export contract

A worker freezes a workspace catalog snapshot on the first claim. A lease and
durable ordinal let another worker resume from the last committed page after a
restart. Each page commits only after its private objects are stored with their
SHA-256 digests. Completion requires contiguous coverage of the entire snapshot.

1. Download the JSON manifest from the export row. It contains the snapshot
   timestamp, record count, and ordered page URLs with SHA-256 digests and sizes.
2. Fetch the page URLs on the same Wallie origin with an active workspace admin
   session. Each page lists typed records with ordinals and availability.
3. Fetch any available asset using its link in the page. Verify page and asset
   bytes against the supplied SHA-256 digests when archiving them offline. A
   record marked `payloadEncoding: "base64"` contains UTF-8 text encoded as base64.

Records identify capture gaps, expired or redacted content, missing files, and
metadata-only checkpoints. The manifest covers ordered activity, worker diagnostics, and catalog entries,
including Markdown without an exact checkpoint link. A complete
export can contain unavailable records. It means every record in scope is
accounted for.

Wallie checks the live Auth session, workspace role, and export status on each download. The Storage bucket
is private. Export object URLs point to Wallie, which checks the digest before
serving a file. Workspace deletion fences new work, then uses the existing
cancellation and cleanup flow to remove catalog rows and private files.

## Worker operation

Deploy the migrations before the application and workers. The Node worker and
the native Cloudflare worker process exports and retention outside the browser.
A transient Storage error leaves the durable cursor or cleanup claim available
for retry. An export that cannot finish within 24 hours becomes failed.

Every minute `drainRunExports` builds pages of at most 25 records until no export
is ready or its time slice ends: 50 seconds on the Node worker, 20 seconds on
Cloudflare, where maintenance tasks run one after another. It holds at most four
exports at a time. They take turns of 12 pages and a newly claimed export joins the
back of the line, so neither a long export nor a stream of short ones holds up the
rest. At the end of the slice, or when the worker starts to shut down, it finishes
the current page and releases every lease it still holds.

The first claim builds the snapshot under the API statement timeout (8 seconds
on Supabase) while it holds the workspace row lock. If the snapshot fails or
times out, `claim_run_export` keeps the claim transaction, returns no row, and
counts the attempt in `run_exports.snapshot_attempts`. The export waits 5 and
then 10 minutes, so other workspaces' exports are claimed in between. The third
failure ends it as `failed` with `build_timeout`, and an admin can request a new
export. Postgres logs each failed attempt as a warning. A workspace whose
snapshot never fits the timeout cannot be exported.
