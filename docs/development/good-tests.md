# Good tests

Tests that caught a real mistake between 26 November and 26 December 2026: they failed in pull-request CI or in an agent's working session, and the fix changed product code, a migration or a checked-in artifact, not the test. Think twice before you trim or delete one.

This list adds to the [bug-fix invariants](bug-fix-invariants/README.md), which name the test that holds the rule for each bug fixed on `main`. Tests listed there are proven by putting the bug back; tests listed here by the failure they produced. The causes were classified by agents from CI logs, diffs and session transcripts and were not re-run.

## Unit and component tests

| Test file                                                                | What it caught                                                                   |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `src/lib/supabase/migration-versions.test.ts`                            | Two migrations with the same version, on several pull requests                   |
| `src/lib/factory-client-examples/contract.test.ts`                       | A generated API client that was stale after an API change                        |
| `src/verifiers/frozen-lint-violations.test.ts`                           | Stale entries in the frozen lint list                                            |
| `src/worker/cloudflare/redirect-mode.test.ts`                            | `redirect: "error"` in code the Cloudflare worker loads, where it is unsupported |
| `src/features/sessions/list/session-row-actions.invariants.test.tsx`     | A session shown in the wrong list after an archive and Undo                      |
| `src/features/sessions/list/sessions-page-client.accessibility.test.tsx` | A tooltip over the phone sheet that swallowed the first Escape                   |
| `src/features/sessions/detail/session-detail-page-client.test.ts`        | Approval that sent no request for the pinned artifact                            |
| `src/features/sessions/create-session-dialog.accessibility.test.tsx`     | A checked draft lost when the session options refreshed                          |
| `src/features/wallie/session-wallie-panel.client.test.tsx`               | Button names with the words run together                                         |
| `src/features/wallie/realtime-recovery.test.ts`                          | A lost connection hidden by a new grace period                                   |
| `src/features/factory-workflows/workflow-editor.test.tsx`                | A closing dialog that stole focus from the invalid field                         |
| `src/features/factory-definition/definition-editor.test.tsx`             | An outline link whose name ran into its badge                                    |
| `src/features/factory-content/context-page-view.test.tsx`                | Links to different sources with the same accessible name                         |
| `src/features/factories/factory-overview.test.tsx`                       | A new sub-navigation item with an empty, ungated Overview row                    |
| `src/features/settings/destructive-dialogs.test.tsx`                     | A dialog description that ran an email address into the sentence                 |
| `src/features/settings/sandbox-provider-section.interaction.test.tsx`    | A field that lost its label                                                      |
| `src/features/github/graphql-ids.test.ts`                                | An id schema that refused null                                                   |
| `src/features/github/review-comment-evidence.test.ts`                    | Comment ids lost because threads were parsed twice                               |
| `src/components/insights/charts.test.tsx`                                | A chart reading kept after its data changed                                      |
| `src/components/ui/dialog-drawer.test.tsx`                               | A drawer that ignored a caller's veto of Escape                                  |
| `src/components/ui/section-picker.test.tsx`                              | A picker without its view and position in its name                               |

## Browser tests

| Test file                             | What it caught                                                |
| ------------------------------------- | ------------------------------------------------------------- |
| `e2e/factory-reference.spec.ts`       | A linked section that lost focus when its lazy content loaded |
| `e2e/status-filter-label-fit.spec.ts` | A clipped status filter option                                |
| `e2e/factory-overview.spec.ts`        | A stray space in a link's accessible name                     |

## Database tests

| Test file                                                  | What it caught                                                  |
| ---------------------------------------------------------- | --------------------------------------------------------------- |
| `supabase/tests/schema_invariants.sql`                     | A new RLS policy without a membership check                     |
| `supabase/tests/benchmark_inference_provider_registry.sql` | Provider names hardcoded in a new SQL function                  |
| `supabase/tests/benchmark_trial_production_exclusions.sql` | A redefined function that lost its production-only gate         |
| `supabase/tests/factory_monitoring_incidents.sql`          | The same redefinition, which also lost monitoring evidence      |
| `supabase/tests/review_ready_hold.sql`                     | A table alias that shadowed a variable in the review-hold sweep |
| `supabase/tests/hold_review_until_pr_sync.sql`             | The same shadowed variable                                      |
| `supabase/tests/automatic_review_comment_repair.sql`       | Review threads that were never claimed                          |
