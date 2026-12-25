# Bug-fix invariants: Database functions, policies and migrations

How to read this: [README](README.md).

### 004940de-2: Connecting an installation moves it away from its workspace

- Fix: [`004940de`](https://github.com/anantjain-xyz/wallie-dev/commit/004940de9bc9ab154efe5b293434e09f872b62ea) ([#467](https://github.com/anantjain-xyz/wallie-dev/pull/467))
- Invariant: For every generated order of connects (up to three at once) and disconnects by three workspaces over three installations, each connection row that existed before a step keeps its workspace and installation unless that step disconnects its own workspace. The database refuses every update that changes the workspace or installation of a connection row.
- Root cause: implicit-ownership-transfer
- Test: `src/features/github/installation-ownership.invariants.test.ts`, “connecting a GitHub installation never moves, retargets or removes an existing connection”
  - With the bug back: `Counterexample: [[[{"kind":"connect","workspaceId":"workspace-b","installationId":1},{"kind":"connect","workspaceId":"workspace-a","installationId":1}],[{"kind":"connect","workspaceId":"workspace-a","installationId":1}]…`
- Test: `supabase/tests/github_installation_ownership_invariants.sql`, “no update of a stored GitHub connection changes its workspace or installation, and every other update is stored”
  - With the bug back: `(1,service_role,"the connection now names another installation") (2,postgres,"the connection now names another installation")`

### 006770e3-1: Four RLS policies did not check membership explicitly

- Fix: [`006770e3`](https://github.com/anantjain-xyz/wallie-dev/commit/006770e3f61e2abb5795be6ba4182082b86ae31d) ([#1171](https://github.com/anantjain-xyz/wallie-dev/pull/1171))
- Invariant: For every permissive policy on a table with a workspace_id that applies to signed-in users and is not constantly false, the policy itself calls a SECURITY DEFINER function that checks workspace_members for the caller.
- Root cause: policy-relies-on-joined-tables-policy
- Test: `supabase/tests/catalog_access_invariants.sql`, “every policy that opens a workspace table to signed-in users calls a membership check itself”
  - With the bug back: `(repository_onboarding_status,repository_onboarding_status_select_membership)`

### 006770e3-2: SECURITY DEFINER session detail function had a writable search_path

- Fix: [`006770e3`](https://github.com/anantjain-xyz/wallie-dev/commit/006770e3f61e2abb5795be6ba4182082b86ae31d) ([#1171](https://github.com/anantjain-xyz/wallie-dev/pull/1171))
- Invariant: For every SECURITY DEFINER function in public or internal that no extension owns, search_path is set to the empty string.
- Root cause: definer-writable-search-path
- Test: `supabase/tests/catalog_access_invariants.sql`, “every SECURITY DEFINER function in public and internal runs with an empty search_path”
  - With the bug back: `("internal.get_session_detail_page(text,integer)","{""search_path=public, pg_temp""}")`

### 006770e3-3: New factories still received retired push and land skills

- Fix: [`006770e3`](https://github.com/anantjain-xyz/wallie-dev/commit/006770e3f61e2abb5795be6ba4182082b86ae31d) ([#1171](https://github.com/anantjain-xyz/wallie-dev/pull/1171))
- Invariant: For every skill slug that Wallie ships now, once shipped, or the database provisions, the rows internal.provision_factory_builtin_skills gives a new factory equal the current TypeScript skill (slug, version path and content), and there are none for a retired slug.
- Root cause: sql-copy-not-updated-with-typescript
- Test: `src/lib/repo-onboarding/factory-builtin-skills.invariants.test.ts`, “skills the database gives a new factory > match the current onboarding skill byte for byte, or are absent, for every skill ever shipped”
  - With the bug back: `AssertionError: push: expected [ { slug: 'push', …(2) } ] to deeply equal []`

### 006770e3-4: SQL and TypeScript normalized Linear status names differently

- Fix: [`006770e3`](https://github.com/anantjain-xyz/wallie-dev/commit/006770e3f61e2abb5795be6ba4182082b86ae31d) ([#1171](https://github.com/anantjain-xyz/wallie-dev/pull/1171))
- Invariant: For every character of the basic plane, internal.normalize_linear_status_name trims and collapses it exactly when ECMAScript calls it whitespace, and apply_linear_session_transition resolves the configured route whenever the observed and the configured status name differ only in such whitespace and ASCII case, whichever of the two carries it.
- Root cause: sql-typescript-normalization-drift
- Test: `supabase/tests/linear_status_name_invariants.sql`, “a status name loses exactly the whitespace that JavaScript trims and collapses”
  - With the bug back: `(9," in qa ") (a," in qa ")`
- Test: `supabase/tests/linear_status_name_invariants.sql`, “a Linear transition finds the configured route however JavaScript whitespace and case spell the name”
  - With the bug back: `(backlog,"\\342\\200\\250\\342\\200\\202\\342\\200\\204backlog\\357\\273\\277\\342\\200\\257",backlog,) (backlog,"\\342\\200\\203\\302\\240backlog\\342\\200\\203",backlog,)`
- Test: `supabase/tests/linear_status_name_invariants.sql`, “a name configured with other JavaScript whitespace or case still matches the plain name Linear sends”
  - With the bug back: `(backlog,"\\342\\200\\250\\342\\200\\202\\342\\200\\204backlog\\357\\273\\277\\342\\200\\257",backlog,) (backlog,"\\342\\200\\203\\302\\240backlog\\342\\200\\203",backlog,)`
- Note: The TypeScript side is String.prototype.trim and \s; the test states that set as the ECMA-262 code points instead of running JavaScript.

### 0644d55a-1: A provider's identity policy could change under recorded evidence

- Fix: [`0644d55a`](https://github.com/anantjain-xyz/wallie-dev/commit/0644d55a2c22cf61dafbd62d5a46decade9ebda2) ([#1024](https://github.com/anantjain-xyz/wallie-dev/pull/1024))
- Invariant: For every registered provider and every combination of the allowed values of model_pinning, observed_model_source and harnesses with three id patterns, an update of those four columns is refused with PT409 exactly when it changes model_pinning or observed_model_source.
- Root cause: mutable-row-referenced-by-evidence
- Test: `supabase/tests/benchmark_inference_invariants.sql`, “an update that changes how a provider identifies its model is refused, and one that changes only its pattern or harnesses is accepted”
  - With the bug back: `(openrouter,pinned,response.model,^[a-z0-9][a-z0-9.-]+[/][a-z0-9][a-z0-9.-]+$,{codex},t,) (openrouter,pinned,response.model,^[a-z0-9][a-z0-9.-]+[/][a-z0-9][a-z0-9.-]+$,{opencode},t,)`

### 0644d55a-2: A late model identity without usage was dropped

- Fix: [`0644d55a`](https://github.com/anantjain-xyz/wallie-dev/commit/0644d55a2c22cf61dafbd62d5a46decade9ebda2) ([#1024](https://github.com/anantjain-xyz/wallie-dev/pull/1024))
- Invariant: For every sequence of one to three late reports (a model alone, usage alone, or both) for a provider-unpinned request closed as unavailable, the first model that arrives alone or with the first usage is stored on the request and reflected in its receipt identity, and no later report replaces it.
- Root cause: late-data-dropped
- Test: `supabase/tests/benchmark_inference_invariants.sql`, “the first model to arrive for a given-up request, alone or with its first usage, is kept on the request and receipt and never replaced”
  - With the bug back: `({a},,chat-a/fp-a,"single chat-a fp-a","single chat-a fp-a",1,1) ({a2},,chat-a/fp-b,"single chat-a fp-a","mixed chat-a",1,1)`

### 06722b25-2: Sessions marked generating with nothing queued

- Fix: [`06722b25`](https://github.com/anantjain-xyz/wallie-dev/commit/06722b25265a062746f000674acecca379a74449) ([#122](https://github.com/anantjain-xyz/wallie-dev/pull/122))
- Invariant: For every generated sequence of creation, publication, approval and rejection, whenever the session is generating or rejected-for-rerun it has exactly one active job and exactly one queued run for its current stage.
- Root cause: state-without-work-item
- Test: `supabase/tests/session_work_lifecycle_invariants.sql`, “a session moved into generating by creation, approval or rejection has exactly one active job with one queued run”
  - With the bug back: `(waiting,1/1,"in_progress with 0 jobs and 0 queued runs") (waiting,2/1,"in_progress with 0 jobs and 0 queued runs")`
- Note: Three proofs, one per path that had the bug (creation, approval, rejection).

### 06722b25-3: Processor created a second run

- Fix: [`06722b25`](https://github.com/anantjain-xyz/wallie-dev/commit/06722b25265a062746f000674acecca379a74449) ([#122](https://github.com/anantjain-xyz/wallie-dev/pull/122))
- Invariant: For every attempt number and every earlier run state of a job, starting the attempt returns the queued run when one exists and leaves that run as the job's only active run.
- Root cause: duplicate-record-instead-of-claim
- Test: `supabase/tests/session_work_lifecycle_invariants.sql`, “starting an attempt turns the queued run into the only active run of its job”
  - With the bug back: `(start,"(t,1,)","active runs after start: {a1c94fb9-2332-4c02-80c2-4cf01712f2e4,14af5943-71d2-4d0d-8d29-e1065e2d5b08}") (start,"(t,2,)","active runs after start: {ebf540cb-2697-4666-85fc-e49f6235bab1,ebec3ac3-2d4f-474a-…`

### 07380d9f-1: Deleting a context source keeps its private document bodies

- Fix: [`07380d9f`](https://github.com/anantjain-xyz/wallie-dev/commit/07380d9f502369910c7f7dfd64e4c71feb2087f9) ([#697](https://github.com/anantjain-xyz/wallie-dev/pull/697))
- Invariant: For every context source, whatever its number of revisions, earlier purges, repeated deletions or a sync that reports late, no revision of it has a stored body after deletion, its digests remain, and other sources are unchanged.
- Root cause: incomplete-erasure
- Test: `supabase/tests/retention_invariants.sql`, “a deleted context source keeps no revision body, however many revisions, repeated deletions or late syncs it had”
  - With the bug back: `have: 86 stored bodies left, such as "Private note 1 of source 11" want: NULL`

### 07380d9f-2: Evidence retention never expires browser screenshots and recordings

- Fix: [`07380d9f`](https://github.com/anantjain-xyz/wallie-dev/commit/07380d9f502369910c7f7dfd64e4c71feb2087f9) ([#697](https://github.com/anantjain-xyz/wallie-dev/pull/697))
- Invariant: For every stored command report, visual proof, browser screenshot and browser recording, the retention sweep withholds it if and only if its run has ended, both that end and the storing of its receipt are longer ago than its factory's evidence limit, and it is optional or its session is archived; every withheld file is claimed for deletion once, its deletion can be completed, and neither storage nor the browser evidence reader returns it.
- Root cause: new-asset-type-missing-from-cleanup
- Test: `supabase/tests/retention_invariants.sql`, “retention withholds a command report, visual proof, browser screenshot or recording exactly when it is past the factory limit and unprotected”
  - With the bug back: `have: 14 assets, such as a browser recording: due t, withheld f want: NULL`
- Test: `supabase/tests/retention_invariants.sql`, “the clean-up claims the stored file of every withheld evidence asset once, whatever its kind”
  - With the bug back: `have: 14 withheld files never claimed or claimed twice, such as a browser recording want: NULL`
- Test: `supabase/tests/retention_invariants.sql`, “completing the claims closes the clean-up of every deleted evidence file, whatever its kind”
  - With the bug back: `have: 6 deleted files still open, such as a browser recording want: NULL`
- Test: `supabase/tests/retention_invariants.sql`, “a signed-in member cannot read a withheld evidence file of any kind straight from storage”
  - With the bug back: `have: 8 files, such as a browser recording want: NULL`
- Test: `src/lib/validation-evidence/browser-assets.invariants.test.ts`, “private browser evidence > returns a screenshot or recording only if it is not withheld when the download ends, and never downloads a withheld one”
  - With the bug back: `Counterexample: [Uint8Array.from([0]),{"from":"before the read","state":"expired"},false,false]`

### 07e4b50d-1: Finished jobs and runs could be reopened or lose attempts

- Fix: [`07e4b50d`](https://github.com/anantjain-xyz/wallie-dev/commit/07e4b50d20b2fd3e503b978133f38dcc537c81da) ([#1169](https://github.com/anantjain-xyz/wallie-dev/pull/1169))
- Invariant: For every pair of statuses, a direct update of a job or run away from success, error or canceled is refused (only a canceled job may be queued again), and no job update lowers attempt_count.
- Root cause: missing-db-transition-guard
- Test: `supabase/tests/lifecycle_contract_invariants.sql`, “a finished job or run never changes status, except that a canceled job can be queued again”
  - With the bug back: `(agent_jobs,success,queued,0,0,accepted) (agent_jobs,success,queued,0,1,accepted)`
- Test: `supabase/tests/lifecycle_contract_invariants.sql`, “no job update lowers attempt_count, whatever the statuses”
  - With the bug back: `(queued,queued,1,0,accepted) (queued,queued,2,0,accepted)`

### 07e4b50d-2: A session could await review with no artifact

- Fix: [`07e4b50d`](https://github.com/anantjain-xyz/wallie-dev/commit/07e4b50d20b2fd3e503b978133f38dcc537c81da) ([#1169](https://github.com/anantjain-xyz/wallie-dev/pull/1169))
- Invariant: For every phase status and artifact pointer, no insert or update leaves a session newly in awaiting_review with a null current_artifact_id, and no seeded session is in that state.
- Root cause: missing-db-state-constraint
- Test: `supabase/tests/lifecycle_contract_invariants.sql`, “no insert or update puts a session in review without an artifact, or takes the artifact away”
  - With the bug back: `(,f,awaiting_review,f,accepted)`
- Test: `supabase/tests/lifecycle_contract_invariants.sql`, “no session in the seeded database waits for review without an artifact”
  - With the bug back: `(a2b2c3d4-0009-4000-8000-000000000009,"Role-based access control for workspaces") (a2b2c3d4-0007-4000-8000-000000000007,"Dark mode and theme customization")`

### 07e4b50d-3: Repair attempts could exceed the pinned budget

- Fix: [`07e4b50d`](https://github.com/anantjain-xyz/wallie-dev/commit/07e4b50d20b2fd3e503b978133f38dcc537c81da) ([#1169](https://github.com/anantjain-xyz/wallie-dev/pull/1169))
- Invariant: For every pinned repair limit and count, an insert or update that sets execution_repair_attempts above the maxRepairAttempts of the pinned policy is refused, and any count up to it is accepted.
- Root cause: limit-enforced-only-in-one-writer
- Test: `supabase/tests/lifecycle_contract_invariants.sql`, “a session's repair attempts never exceed the limit in its pinned execution policy”
  - With the bug back: `(0,1,t,accepted) (0,2,t,accepted)`

### 083b6a1d-1: One session could have several active jobs under different dedupe keys

- Fix: [`083b6a1d`](https://github.com/anantjain-xyz/wallie-dev/commit/083b6a1d57f36bb5851d2c7e2a4d06820d38c97e) ([#538](https://github.com/anantjain-xyz/wallie-dev/pull/538))
- Invariant: For every generated sequence of RPC enqueues, direct job inserts under any dedupe key, finishes and reopens, a session has at most one job that is queued, started or running after each step.
- Root cause: divergent-dedupe-key
- Test: `supabase/tests/job_attempt_invariants.sql`, “a session never has two active jobs, whatever dedupe keys and enqueue order are used”
  - With the bug back: `(enqueue,1/1,"active jobs with keys {session:4cfe7816-ff41-4a80-90d6-60367e127ad0:active,c4ca4238a0b923820dcc509a6f75849b} after c4ca4238a0b923820dcc509a6f75849b") (enqueue,2/2,"active jobs with keys {session:9aaa7eab-4…`

### 083b6a1d-2: Job and run were inserted separately, leaving runless jobs

- Fix: [`083b6a1d`](https://github.com/anantjain-xyz/wallie-dev/commit/083b6a1d57f36bb5851d2c7e2a4d06820d38c97e) ([#538](https://github.com/anantjain-xyz/wallie-dev/pull/538))
- Invariant: For every row write that can fail during enqueue_session_job_with_run on a session without active work, the session afterwards has either one queued job with one queued run or no active job.
- Root cause: non-atomic-multi-write
- Test: `supabase/tests/job_attempt_invariants.sql`, “an enqueue stores a job together with its queued run or stores neither, whichever write fails”
  - With the bug back: `(pair,canceled/5,"left queued job with no run") (pair,canceled,"never enqueued")`

### 09f588a6-1: A missing sandbox check still offered a configuration test that could only be blocked

- Fix: [`09f588a6`](https://github.com/anantjain-xyz/wallie-dev/commit/09f588a667777ba6d56fde6b49430269864fe9e8) ([#1328](https://github.com/anantjain-xyz/wallie-dev/pull/1328))
- Invariant: For every current factory candidate whose skills are available and that has no running test, canTest is true exactly when a test started now would run instead of being recorded as blocked; every ineligible candidate names one blocker (candidate, then prerequisite, then test); and Publish never reads a blocked receipt as a test result.
- Root cause: readiness-read-ignores-a-gate-the-action-enforces
- Test: `supabase/tests/factory_candidate_eligibility_invariants.sql`, “a current factory candidate with available skills and no running test reads as testable exactly when a test started now would run, not be blocked”
  - With the bug back: `("newest draft","{""sandbox check""}",f,"{""reason"": ""A current capability check is required for this repository, sandbox, and agent."", ""testId"": null, ""canTest"": true, ""eligible"": false, ""activationNumber"": …`
- Test: `supabase/tests/factory_candidate_eligibility_invariants.sql`, “an ineligible factory candidate names one blocker: the candidate, then a prerequisite, then the missing test”
  - With the bug back: `("published draft",{},f,"{""reason"": ""The draft was saved against a different activation. Save a new draft before publishing."", ""testId"": null, ""canTest"": false, ""eligible"": false, ""activationNumber"": 2}") ("…`
- Test: `src/features/factory-definition/publish-readiness.invariants.test.ts`, “never reads a blocked receipt as a test result, and offers a test only when the database says one can run”
  - With the bug back: `Counterexample: [{"writeRecovery":false,"conflict":false,"dirty":false,"busy":false,"sandboxCurrent":true,"activationNumber":2,"tests":{"eligible":false,"eligibility":{"activationNumber":2,"blocker":"test","canTest":tru…`
- Note: Covers drafts and rollback revisions with seven prerequisites broken alone and in combination. The Publish half is src/features/factory-definition/publish-readiness.invariants.test.ts. Unavailable skill bundles are not generated.

### 0ef0b3ed-1: A job that fails before its run id is known leaves the run queued

- Fix: [`0ef0b3ed`](https://github.com/anantjain-xyz/wallie-dev/commit/0ef0b3ed1d5e4c60ab3b51223edbb3e5a661dcab) ([#171](https://github.com/anantjain-xyz/wallie-dev/pull/171))
- Invariant: For every way an attempt can end (failure, stall, cancel, archive), with or without a started run or known run id, a job that reaches a terminal state has no queued, started or running run.
- Root cause: orphaned-active-child-row
- Test: `supabase/tests/session_work_lifecycle_invariants.sql`, “a job that reached a terminal state has no active run left”
  - With the bug back: `(end,"(fail,f,f,t,0)","job error still has an active run") (end,"(fail,f,f,f,0)","job error still has an active run")`

### 0f6089d0-1: Priced benchmark cost lost its last decimals above $10,000

- Fix: [`0f6089d0`](https://github.com/anantjain-xyz/wallie-dev/commit/0f6089d027b73376fa5f3049381b4f8be7f45929) ([#1005](https://github.com/anantjain-xyz/wallie-dev/pull/1005))
- Invariant: For every price with up to six decimals and every input, cached and output token count, the priced cost times 10^12 equals the whole number (uncached input x input rate + cached x cached rate + output x output rate), with rates in millionths of a dollar.
- Root cause: inexact-numeric-division
- Test: `supabase/tests/benchmark_invariants.sql`, “a priced cost is the exact sum of tokens times rate, with no decimal lost”
  - With the bug back: `have: 13 costs, such as 16270400000 input (6182752000 cached) and 96497100000 output tokens at 97443991134, 655605 and 89773923674 millionths: 9645908025.88038319 want: NULL`
- Note: The entry's limit is wrong: on this Postgres version the pre-fix expression loses decimals above about 100 million dollars, not 10,000, so the generated costs reach beyond a billion dollars.

### 0f6089d0-2: One freeze could pin two different prices for the same model

- Fix: [`0f6089d0`](https://github.com/anantjain-xyz/wallie-dev/commit/0f6089d027b73376fa5f3049381b4f8be7f45929) ([#1005](https://github.com/anantjain-xyz/wallie-dev/pull/1005))
- Invariant: For every model key, saved before or not, the candidate insert trigger pins the current price revision and leaves its transaction holding, in shared mode, the one advisory lock that a price save of that model takes exclusively, so no save can commit between two inserts of one freeze.
- Root cause: read-without-lock-shared-with-writer
- Test: `supabase/tests/benchmark_inference_invariants.sql`, “pinning a price holds the lock that a save of the same model needs until the comparison commits”
  - With the bug back: `(openai/pin-1-a.b-c/deepseek,t,{2198684334:1565284976:1},t) (openai/pin-1-deepseek/a.b-c/v4,t,{3611718486:808608151:1},t)`
- Note: The interleaving itself needs two connections and committed rows; the test checks the lock that excludes it, reading the lock key from a real save.

### 0fff4256-1: A second workspace could link a GitHub installation but not configure its connector

- Fix: [`0fff4256`](https://github.com/anantjain-xyz/wallie-dev/commit/0fff4256444d8db097f92644496341188ddede74) ([#1280](https://github.com/anantjain-xyz/wallie-dev/pull/1280))
- Invariant: For every order in which workspaces configure, disconnect and suspend their own links to a shared GitHub installation, configuring the GitHub connector succeeds exactly when that workspace's own link is unsuspended (given its current generation), and no step changes another workspace's connector row.
- Root cause: global-unique-key-on-tenant-scoped-resource
- Test: `supabase/tests/shared_connector_installation_invariants.sql`, “a workspace configures the GitHub connector whenever its own link is unsuspended, and no step changes another workspace's row”
  - With the bug back: `(1,5,3,configure,t,f,1,P0002,"Connector installation is unavailable.") (1,7,2,configure,t,f,1,P0002,"Connector installation is unavailable.")`
- Note: The claimed-elsewhere check and the global unique key are proven separately; either one alone refuses the second workspace.

### 104a374d-1: Default Build prompt told agents to push and open PRs against Wallie's own publication policy

- Fix: [`104a374d`](https://github.com/anantjain-xyz/wallie-dev/commit/104a374d8be7ba0ee1bbdef7a0fe75fe7a2db952) ([#1153](https://github.com/anantjain-xyz/wallie-dev/pull/1153))
- Invariant: For every built-in stage and every session title, request, feedback, plan and CI repair, each sentence outside untrusted data that mentions pushing, publishing or a pull request forbids it outright or says that Wallie does it, apart from the policy line that overrides such orders.
- Root cause: conflicting-prompt-directives
- Test: `src/lib/prompt-templates/default-prompts.invariants.test.ts`, “default pipeline prompts > never tell the agent to push, publish or report a pull request, for every default stage and session”
  - With the bug back: `Counterexample: [{"title":"","request":"","attempt":1,"feedback":undefined,"plan":undefined,"repair":undefined}]`

### 11e1ba58-1: Removing a pipeline stage in use fails with a foreign key error

- Fix: [`11e1ba58`](https://github.com/anantjain-xyz/wallie-dev/commit/11e1ba5808b6db728c7584f0039973edf50bcc98) ([#369](https://github.com/anantjain-xyz/wallie-dev/pull/369))
- Invariant: For every pipeline save, including when sessions reference any of the stages, the save succeeds, every earlier stage row still exists, and each omitted stage is archived with its id, position, slug and text unchanged.
- Root cause: hard-delete-of-referenced-row
- Test: `supabase/tests/pipeline_rewrite_invariants.sql`, “a pipeline save never fails on or removes a stage in use: an omitted stage is archived in place”
  - With the bug back: `(2,"save failed: {""raised"": ""update or delete on table \\""pipeline_stages\\"" violates foreign key constraint \\""sessions_current_stage_id_fkey\\"" on table \\""sessions\\""""}") (2,"stage new-4be50f8e790ba961e15b6…`

### 11e1ba58-2: Removing a routed stage leaves Linear routes pointing nowhere

- Fix: [`11e1ba58`](https://github.com/anantjain-xyz/wallie-dev/commit/11e1ba5808b6db728c7584f0039973edf50bcc98) ([#369](https://github.com/anantjain-xyz/wallie-dev/pull/369))
- Invariant: For every accepted default pipeline save and every prior rework/land route of that pipeline's factory (unset, active, archived or unknown slug), each route that is non-null afterwards names an active stage of the default pipeline. For a factory without a published pipeline, a person's choice of Linear routes is accepted exactly when every stage it names is active.
- Root cause: dangling-reference
- Test: `supabase/tests/linear_route_invariants.sql`, “after a default pipeline save, every Linear route that is set names an active stage”
  - With the bug back: `(1,rework,stage-3,stage-3) (2,rework,gone,gone)`
- Test: `supabase/tests/linear_route_invariants.sql`, “a choice of Linear routes is saved exactly when every stage it names is active”
  - With the bug back: `(13,new-277ed98de01ec7db67565ad21894c90e,renamed-95a159842aafb6cec9cec2f1931823e2,f,t,saved) (18,renamed-85e2221398e09c6ec969cd3da020d111,renamed-9b25582ef8fe6e0836bdc43e72ade63e,f,t,saved)`

### 11e1ba58-3: A session can start with a stage being removed

- Fix: [`11e1ba58`](https://github.com/anantjain-xyz/wallie-dev/commit/11e1ba5808b6db728c7584f0039973edf50bcc98) ([#369](https://github.com/anantjain-xyz/wallie-dev/pull/369))
- Invariant: For every default-pipeline save that archives stages of a three-stage pipeline and every way create_session_with_first_job can choose its stages (default or named pipeline, all stages or an explicit subset), a creation that starts while the save is still uncommitted selects no stage that the save archived.
- Root cause: check-then-act-race
- Test: `supabase/tests/pipeline_rewrite_race_invariants.sql`, “a session created while a pipeline save commits never selects a stage that the save archived”
  - With the bug back: `({1},,f,"stage-2,stage-3") ({2},,f,"stage-1,stage-3")`

### 1643f1be-1: Upstream model ids containing a slash were cut (latent until OpenRouter)

- Fix: [`1643f1be`](https://github.com/anantjain-xyz/wallie-dev/commit/1643f1befef5c06438177cc5ec9508819a0220b6) ([#1025](https://github.com/anantjain-xyz/wallie-dev/pull/1025))
- Invariant: For every model id of one to four slash-separated segments after the provider, a live trial claims exactly that id, asks the provider for exactly that id, and is comparable once the provider reports it, whether the trial succeeded, failed or timed out.
- Root cause: delimiter-split-truncates
- Test: `supabase/tests/benchmark_inference_invariants.sql`, “a trial claims, requests and compares the whole model id after the provider, however many slashes it has”
  - With the bug back: `(deepseek/gemini-3.5-flash,timed_out,,deepseek,{},,"Could not retain exact frontier provider outcome.") (gemini-3.5-flash/v4,timed_out,,gemini-3.5-flash,{},,"Could not retain exact frontier provider outcome.")`
- Note: The TypeScript mirror was added by the fix and never had the bug; the existing parity test covers it.

### 19c463d6-3: A job that cannot be claimed leaves its queued run behind

- Fix: [`19c463d6`](https://github.com/anantjain-xyz/wallie-dev/commit/19c463d6c75fd4ea2d9303ed3a6dc7b28b36cc4d) ([#200](https://github.com/anantjain-xyz/wallie-dev/pull/200))
- Invariant: For every reason a claimed job's session cannot be started (approved, archived, moved to another stage) and every attempt number, closing the job leaves none of its runs active.
- Root cause: orphaned-active-child-row
- Test: `supabase/tests/session_work_lifecycle_invariants.sql`, “closing a job whose session could not be claimed leaves no active run behind”
  - With the bug back: `(unclaimable,"(approved,1,t)","job error or its run is still active") (unclaimable,"(approved,2,t)","job error or its run is still active")`

### 20e13186-1: Stage approval does not recheck factory access in the approval transaction

- Fix: [`20e13186`](https://github.com/anantjain-xyz/wallie-dev/commit/20e1318614f28c86dffe7a4a711441f6c8166b6c) ([#681](https://github.com/anantjain-xyz/wallie-dev/pull/681))
- Invariant: For every approval of a specification stage, an ordinary stage or the final stage, in a default or additional factory, and for every state of the approver's role, activity and factory membership, approve_session_stage records the approval if and only if the approver is active and has access to the session's factory at that moment.
- Root cause: missing-access-check
- Test: `supabase/tests/session_access_invariants.sql`, “an approval is recorded only for an active human who has access to the session factory, whatever the stage kind”
  - With the bug back: `have: 8 violations, such as: approve, final stage, factory 1: active member with membership never was allowed want: NULL`
- Note: The test covers the state seen by the approving transaction. The interleaving with a concurrent revocation (lock order) stays covered by exact_human_review_authority.sql.

### 21de1508-1: A departed member's personal agent credentials were still used

- Fix: [`21de1508`](https://github.com/anantjain-xyz/wallie-dev/commit/21de1508bb29a6a95a30d135e246c6fc547e945c) ([#534](https://github.com/anantjain-xyz/wallie-dev/pull/534))
- Invariant: For every credential reader (Codex with and without an expected user, Claude Code, Cursor, OpenCode Zen, OpenCode custom provider), every member (active or not, human or system, with or without credentials) and each workspace asked for, the reader returns that member's own ciphertext if and only if the member is human, active, belongs to the asked workspace and has the credential.
- Root cause: missing-active-membership-check
- Test: `supabase/tests/session_credential_invariants.sql`, “a session loads a personal credential exactly when its owner is an active human member of its own workspace”
  - With the bug back: `(claude,human,f,t,t,"21de1508-0001-4000-8000-000000000003 claude 3") (claude,human,f,t,t,"21de1508-0001-4000-8000-000000000004 claude 4")`

### 25b8f730-4: Live workflow revision had no number once 20 newer drafts existed

- Fix: [`25b8f730`](https://github.com/anantjain-xyz/wallie-dev/commit/25b8f73015decd81f28e88ee97ae7a3950e861cd) ([#818](https://github.com/anantjain-xyz/wallie-dev/pull/818))
- Invariant: For every number of drafts and every live and selected draft, the history of read_factory_workflow_authoring lists min(20, drafts) of them, newest first, always with the live and the selected one, and otherwise the newest.
- Root cause: recent-window-truncation
- Test: `supabase/tests/list_paging_invariants.sql`, “the workflow history holds at most 20 drafts, always with the live and the selected one, then the newest”
  - With the bug back: `have: 21 histories, such as 25 drafts with live and 2 selected: {25,24,23,22,21,20,19,18,17,16,15,14,13,12,11,10,9,8,7,6} want: NULL`

### 3a1fa312-1: Cached benchmark input was priced at the full input rate

- Fix: [`3a1fa312`](https://github.com/anantjain-xyz/wallie-dev/commit/3a1fa312e2c6d26c96b3c0c1a64f200dd81ffbe4) ([#1011](https://github.com/anantjain-xyz/wallie-dev/pull/1011))
- Invariant: For every usage object of a streamed or plain OpenAI response, the relay settles exactly the cached and reasoning counts that are whole numbers within their totals and omits any other; and for every price and every one to three completed requests, the priced cost of the trial charges the cached tokens at the cached rate when all requests reported them and the full input rate otherwise.
- Root cause: reported-value-dropped-at-boundary
- Test: `supabase/tests/benchmark_inference_invariants.sql`, “a priced trial charges reported cached tokens at the cached rate, and the full rate when a request reports none”
  - With the bug back: `(succeeded,"[{""input"": 82463, ""model"": ""a.b-c/deepseek"", ""cached"": 37651, ""output"": 2674, ""status"": ""completed""}, {""input"": 84125, ""model"": ""a.b-c/deepseek"", ""cached"": 49887, ""output"": 1889, ""st…`
- Test: `src/lib/factory-benchmarks/inference-usage.invariants.test.ts`, “benchmark inference usage > settles exactly the cached and reasoning counts a response reports, and omits an unknown one”
  - With the bug back: `Counterexample: [{"input":0,"output":0,"cached":{"count":0,"known":true},"reasoning":{"count":0,"known":true}},false,"completed"]`
- Note: Two tests: the SQL one named here for storage and pricing, and src/lib/factory-benchmarks/inference-usage.invariants.test.ts for the relay.

### 3f517447-4: Recently revised improvements were buried on later pages

- Fix: [`3f517447`](https://github.com/anantjain-xyz/wallie-dev/commit/3f5174470dc71dd7fae21402f61a6614239bcd50) ([#831](https://github.com/anantjain-xyz/wallie-dev/pull/831))
- Invariant: For every review state (or none), page size and cursor kind (proposal or revision), paging a factory's improvement proposals to the end returns each matching proposal once, ordered by the creation time of its latest revision, newest first.
- Root cause: wrong-sort-key
- Test: `supabase/tests/list_paging_invariants.sql`, “paging the improvements to their end lists every matching proposal once, the most recently revised first”
  - With the bug back: `have: 40 lists, such as all proposals, 1 a page want: NULL`

### 4056c414-1: Repeated Linear polls re-applied the same status and erased review work

- Fix: [`4056c414`](https://github.com/anantjain-xyz/wallie-dev/commit/4056c414fa32dcfe80589434bb3fd014da5cd88d) ([#543](https://github.com/anantjain-xyz/wallie-dev/pull/543))
- Invariant: For every sequence of Linear state spans and any repeats of the newest or previous span between worker and reviewer steps, a span is applied once and every repeat leaves the session, its jobs, runs, artifacts, feedback and completions unchanged (with an unchanged routing configuration).
- Root cause: non-idempotent-replay
- Test: `supabase/tests/linear_routing_invariants.sql`, “a Linear state span is applied to a session once; observing the same or an older span again changes nothing”
  - With the bug back: `(replay,1/2,"repeating Rework after publish was routed and changed the session") (replay,2/5,"repeating Rework after publish was routed and changed the session")`

### 4056c414-2: Linear reroute ran as separate deletes and updates whose errors were ignored

- Fix: [`4056c414`](https://github.com/anantjain-xyz/wallie-dev/commit/4056c414fa32dcfe80589434bb3fd014da5cd88d) ([#543](https://github.com/anantjain-xyz/wallie-dev/pull/543))
- Invariant: For every generated route (rework, merging, canceled), starting stage and progress, and whichever single row write fails, a Linear transition either completes the whole reset with one queued job and run for the target stage and every artifact kept, or changes nothing.
- Root cause: non-atomic-multi-write
- Test: `supabase/tests/linear_routing_invariants.sql`, “a Linear move resets the later stages, keeps every artifact and queues the target stage as one change, or changes nothing, whichever write fails”
  - With the bug back: `(atomic,"(Rework,1,queued)5","no single queued job and run") (atomic,"(Rework,2,queued)5","no single queued job and run")`

### 40814b1e-1: Linear routing lost its target when a stage was renamed

- Fix: [`40814b1e`](https://github.com/anantjain-xyz/wallie-dev/commit/40814b1ef994b94db9216b856f1c7a2beb140e00) ([#654](https://github.com/anantjain-xyz/wallie-dev/pull/654))
- Invariant: For every permutation or replacement of the published stage labels after routing was saved, whether or not the live rows were renamed and whether the session was admitted before or after, Rework and Merging reach the stage ID selected at save time.
- Root cause: mutable-label-used-as-identity
- Test: `supabase/tests/linear_routing_invariants.sql`, “after any renaming of published stages, a Linear move still reaches the stage that was selected when routing was saved”
  - With the bug back: `(rename,"","(5,3,1,2,t) Rework was routed to stage 4 instead of 2") (rename,"","(5,3,1,2,t) Rework was routed to stage 4 instead of 2")`

### 40814b1e-2: Linear routing save checked stages before a separate write

- Fix: [`40814b1e`](https://github.com/anantjain-xyz/wallie-dev/commit/40814b1ef994b94db9216b856f1c7a2beb140e00) ([#654](https://github.com/anantjain-xyz/wallie-dev/pull/654))
- Invariant: For every combination of active, displayed and named stages, a routing save is accepted only when its targets are active stages of the published pipeline (or of the live pipeline if nothing is published) and the displayed revision, when given, is the active one; otherwise the stored routing is unchanged; and whichever of a save and an edit of the live pipeline commits first, routing never keeps a stage that the edit archived.
- Root cause: check-then-act-race
- Test: `supabase/tests/linear_routing_invariants.sql`, “saving Linear stage routing succeeds only for active stages of the displayed published pipeline; any other save changes nothing”
  - With the bug back: `(save,"second active, (none,t,second,)","saved instead of PT409") (save,"second active, (first,t,second,)","saved instead of PT409")`
- Test: `supabase/tests/command_race_invariants.sql`, “whichever of a routing save and a pipeline edit commits first, routing never keeps a stage that the edit archived”
  - With the bug back: `(routing,"rework, edit first","routing points to stage-2, which the pipeline edit archived") (routing,"land, edit first","routing points to stage-2, which the pipeline edit archived")`

### 4484a772-1: Session creator with only an email showed as Unknown member

- Fix: [`4484a772`](https://github.com/anantjain-xyz/wallie-dev/commit/4484a7725d43070d70be5f90a7ab312a36cefab0) ([#324](https://github.com/anantjain-xyz/wallie-dev/pull/324))
- Invariant: For every combination of missing, blank and filled name, username and email, the session detail page shows the creator by the first filled one, and as an unknown member only when none is filled.
- Root cause: incomplete-fallback-chain
- Test: `supabase/tests/session_read_model_invariants.sql`, “a session creator with any name, username or email is shown by it, never as an unknown member”
  - With the bug back: `(creator,"(,,ada@example.test)","shown as Unknown member") (creator,"(,"""",ada@example.test)","shown as Unknown member")`

### 452ddf5a-2: Delivery gate passed on an older Ready decision

- Fix: [`452ddf5a`](https://github.com/anantjain-xyz/wallie-dev/commit/452ddf5af54091c8654f0d9c3a0e288e35369520) ([#644](https://github.com/anantjain-xyz/wallie-dev/pull/644))
- Invariant: For every history of readiness decisions (every state that code delivery allows, also about a superseded GitHub observation) and GitHub refreshes, the final approval under a code delivery policy passes if and only if the newest decision since the last refresh is ready and about that refresh.
- Root cause: any-match-instead-of-latest
- Test: `supabase/tests/delivery_readiness_invariants.sql`, “after any history of decisions and refreshes, the final approval passes exactly when the newest current decision is ready”
  - With the bug back: `(gate,"ready, closed",approved) (gate,"ready, merged",approved)`

### 45e0bb8d-1: Restarting a session does not check access to the source session factory

- Fix: [`45e0bb8d`](https://github.com/anantjain-xyz/wallie-dev/commit/45e0bb8d8c03b0c02d8e53d1a4ca556a4990f04e) ([#663](https://github.com/anantjain-xyz/wallie-dev/pull/663))
- Invariant: For every role, activity and state of membership of a human member of the default factory and a source session in the default factory, another factory or another workspace, a restart succeeds if and only if the member is active, the source is in the workspace, and they are an owner or admin or have an unrevoked membership in its factory; a refused restart creates nothing.
- Root cause: missing-access-check
- Test: `supabase/tests/session_restart_access_invariants.sql`, “a member restarts a session, and takes over its Linear issue, exactly when they are active and own, administer or belong to its factory”
  - With the bug back: `(restart,"{""role"": ""member"", ""slot"": 103, ""place"": ""other factory"", ""active"": true, ""source_id"": ""1a7e0000-0000-4000-8000-000000000061"", ""membership"": ""none""}",restarted) (restart,"{""role"": ""membe…`

### 45e0bb8d-2: Session work is accepted on a repository whose GitHub installation is suspended or whose factory differs

- Fix: [`45e0bb8d`](https://github.com/anantjain-xyz/wallie-dev/commit/45e0bb8d8c03b0c02d8e53d1a4ca556a4990f04e) ([#663](https://github.com/anantjain-xyz/wallie-dev/pull/663))
- Invariant: For every combination of archived, suspended, other factory and other workspace, a job pins its Git input, a published definition admits a session, and the create command and the repository picker accept a repository, only if it is unarchived, in the session workspace and factory, and on an installation that is not suspended; the worker loads the pinned repository of a job under the same conditions, except that an archived one is returned and marked as archived.
- Root cause: missing-status-check
- Test: `supabase/tests/session_git_input_invariants.sql`, “a job pins its Git input, and a published definition admits a session, only on an unarchived repository of its workspace and factory whose installation is not suspended”
  - With the bug back: `(repository,"live pipeline, pin the Git input of a job, {""archived"": false, ""suspended"": true, ""other_factory"": false, ""other_workspace"": false}",accepted) (repository,"published definition, pin the Git input of…`
- Test: `src/features/sessions/effective-repository.invariants.test.ts`, “resolveEffectiveSessionRepository > gives a job its pinned repository only while that belongs to the session workspace and factory and its installation is not suspended, and never another one”
  - With the bug back: `AssertionError: {"archived":true,"ownFactory":true,"ownInstallation":true,"ownWorkspace":true,"suspended":true}: expected { archived: true, …(3) } to deeply equal { archived: undefined, …(3) }`
- Test: `src/app/api/workspaces/[workspaceId]/session-repositories/route.invariants.test.ts`, “offers a session of a published definition exactly its bound repositories that are unarchived, in its workspace and factory, and on an installation that is not suspended”
  - With the bug back: `AssertionError: expected [ 'repository-6', 'repository-14' ] to deeply equal [ 'repository-6' ]`
- Test: `src/lib/sessions/creation-command.invariants.test.ts`, “creates a session only on an unarchived repository of its workspace and factory whose installation is not suspended”
  - With the bug back: `AssertionError: {"archived":false,"ownFactory":false,"ownInstallation":true,"ownWorkspace":true,"published":true,"suspended":false}: expected { …(2) } to deeply equal { created: [], ok: false }`
- Note: Correction of the entry: before 45e0bb8d the insert guard on sessions already refused a repository of another factory, so the factory predicate that the fix added to the create RPC changed the error, not the acceptance; it has no proof of its own. The Git input pin and the three TypeScript readers did accept such repositories and each has one.

### 4697adca-1: Pipeline save was not atomic

- Fix: [`4697adca`](https://github.com/anantjain-xyz/wallie-dev/commit/4697adcab09371e8abf3088ee9475d671415fce4) ([#60](https://github.com/anantjain-xyz/wallie-dev/pull/60))
- Invariant: For every pipeline edit and every single row write that can fail during it, the stored pipeline afterwards equals either the full submitted list or the previous list.
- Root cause: non-atomic-multi-write
- Test: `supabase/tests/pipeline_rewrite_invariants.sql`, “a pipeline save stores the full submitted list or leaves the previous one, whichever write fails”
  - With the bug back: `(1,8,"failed but changed the pipeline") (2,8,"failed but changed the pipeline")`

### 4697adca-2: Unknown approvers dropped and duplicate stage ids not checked

- Fix: [`4697adca`](https://github.com/anantjain-xyz/wallie-dev/commit/4697adcab09371e8abf3088ee9475d671415fce4) ([#60](https://github.com/anantjain-xyz/wallie-dev/pull/60))
- Invariant: For every pipeline save, each submitted stage and approver is stored exactly as sent, or the save changes nothing and returns an error listing the bad approver ids, repeated stage ids or repeated slugs.
- Root cause: invalid-input-silently-dropped
- Test: `supabase/tests/pipeline_rewrite_invariants.sql`, “a pipeline save stores every approver and stage as sent or fails naming the bad ids”
  - With the bug back: `(2,2,"invalid save was accepted: {""ok"": true}") (3,3,"invalid save was accepted: {""ok"": true}")`

### 49886dd6-1: Workspace usage totals ignored runs past the row cap

- Fix: [`49886dd6`](https://github.com/anantjain-xyz/wallie-dev/commit/49886dd6a771fe6634f434258c5920e0a9d72f8e) ([#249](https://github.com/anantjain-xyz/wallie-dev/pull/249))
- Invariant: For every number of runs in a workspace, on both sides of the 1,000-row API cap, the reported run, token and cost totals equal the sum over all of them.
- Root cause: row-cap-truncation
- Test: `supabase/tests/session_read_model_invariants.sql`, “workspace usage totals equal the sum over every run, however many runs there are”
  - With the bug back: `(usage,"1001 runs","{""total_runs"": 1000, ""total_cost_usd"": 4967.876300, ""cost_unavailable"": false, ""has_estimated_cost"": false, ""tokens_unavailable"": false, ""total_input_tokens"": 50165998, ""total_output_tok…`

### 4b93c559-3: Runs list showed the job attempt instead of the stage attempt

- Fix: [`4b93c559`](https://github.com/anantjain-xyz/wallie-dev/commit/4b93c559e3b8dd9620d43fe307efae475c3db7b1) ([#819](https://github.com/anantjain-xyz/wallie-dev/pull/819))
- Invariant: For every session stage, the attempt numbers of its runs in creation order are 1 to n, and the Runs list and run page label each run with that number.
- Root cause: wrong-counter
- Test: `supabase/tests/list_paging_invariants.sql`, “the attempt numbers of a session stage count its runs 1, 2, 3 in creation order, whatever attempt their jobs were on”
  - With the bug back: `have: 143 runs, such as run 1 of session 1 on stage 0: attempt 1, not 2 want: NULL`
- Test: `src/features/wallie/run-attempt-label.invariants.test.tsx`, “run attempt labels > number a run by its place among the stage's runs in the list and on its page, never by its job attempt”
  - With the bug back: `Counterexample: [[{"stageOrdinal":1,"jobAttempt":2,"status":"success"}]]`
- Note: Second test: src/features/wallie/run-attempt-label.invariants.test.tsx :: run attempt labels > number a run by its place among the stage's runs in the list and on its page, never by its job attempt covers the labels, which the fix also changed.

### 4fb8bc38-1: Session list and pipeline board SQL expose repositories and pull requests of another factory

- Fix: [`4fb8bc38`](https://github.com/anantjain-xyz/wallie-dev/commit/4fb8bc38bce415a5581766073f94b8a60585eca5) ([#660](https://github.com/anantjain-xyz/wallie-dev/pull/660))
- Invariant: For every combination of session factory, session repository and linked pull requests, and for the owner and a member of each factory, the session list and the pipeline board name a repository or a pull request only if it belongs to the factory of the session or has no repository.
- Root cause: missing-factory-scope
- Test: `supabase/tests/session_list_page_invariants.sql`, “a session row on the list or the board names only repositories and pull requests of its own factory, or without a repository”
  - With the bug back: `(factory,"list for viewer 1, (list,203,t,other,{},fixture/other,[],0)","a repository of another factory is named") (factory,"list for viewer 1, (list,205,f,home,{},fixture/generated,[],0)","a repository of another facto…`

### 53236135-1: A second workspace could not connect a Linear organization already used elsewhere

- Fix: [`53236135`](https://github.com/anantjain-xyz/wallie-dev/commit/53236135710c69f8ca97760f8df18d8f35de8440) ([#1282](https://github.com/anantjain-xyz/wallie-dev/pull/1282))
- Invariant: For every sequence of claims on a Linear organization, a workspace with its current key and generation can configure it unless another workspace already has a connector row for it (even a disconnected one) and this workspace's key does not belong to a Linear administrator, in which case it is refused with PT403; setup sends the administrator status Linear reports.
- Root cause: global-unique-key-on-tenant-scoped-resource
- Test: `supabase/tests/shared_connector_installation_invariants.sql`, “a workspace configures a Linear organization unless another workspace has a row for it and its key is not an administrator's”
  - With the bug back: `(1,3,2,configure,f,t,PT403,P0002,"Connector installation is unavailable.") (1,6,2,configure,f,t,PT403,P0002,"Connector installation is unavailable.")`
- Test: `src/lib/connectors/setup.invariants.test.ts`, “connects a Linear organization unless another workspace holds it and this workspace's key is not an administrator's”
  - With the bug back: `Counterexample: [true,true,0]`
- Note: The setup half is src/lib/connectors/setup.invariants.test.ts. The claims run one after another: the advisory lock for two simultaneous first claims was added by the fix, was never a bug on main, and is not covered.

### 575740cd-2: A saturated workspace hides ready work of all others

- Fix: [`575740cd`](https://github.com/anantjain-xyz/wallie-dev/commit/575740cd1cf098fae89aadab669d245fadad2f92) ([#168](https://github.com/anantjain-xyz/wallie-dev/pull/168))
- Invariant: For every generated queue across workspaces with any limits, running counts and schedules, each claim returns the oldest ready job whose workspace is below its limit, and returns none only when no such job exists.
- Root cause: head-of-line-blocking
- Test: `supabase/tests/queue_claim_invariants.sql`, “a worker always gets the oldest ready job of any workspace below its limit, however many blocked jobs are older”
  - With the bug back: `(1,"expected 579a84f4-9b53-4eab-922e-7d8dc15496ac, got none") (3,"expected d17bfdc2-eed9-471f-8439-f032656f0205, got none")`

### 57ca27dd-1: Drafting a second routing rule dropped the first rule's evidence

- Fix: [`57ca27dd`](https://github.com/anantjain-xyz/wallie-dev/commit/57ca27ddab58ebf9ba196ea71daceeae57338492) ([#1022](https://github.com/anantjain-xyz/wallie-dev/pull/1022))
- Invariant: For every generated sequence of two to four steps (drafting the plan or build rule from its comparison, changing either rule's constraints, renaming a class), the latest draft holds exactly one receipt for each rule drafted since its last change, and both activating it and restoring that activation are refused exactly when the comparison behind a held receipt is running again.
- Root cause: key-too-coarse-overwrites
- Test: `supabase/tests/stage_routing_invariants.sql`, “a draft keeps the receipt of every rule qualified since its last change, in whatever order the rules were drafted”
  - With the bug back: `("{""draft build"",rename,""draft plan""}",{plan},"{plan,build}") ("{""change plan"",""draft build"",""draft plan"",""change plan""}",{},{build})`
- Test: `supabase/tests/stage_routing_invariants.sql`, “activation is refused when the evidence behind any one of the kept receipts no longer qualifies”
  - With the bug back: `("{""draft build"",rename,""draft plan""}",activated,"The comparison is still in progress.",activated) ("{""draft build"",""draft plan"",""draft build"",rename}",activated,activated,"The comparison is still in progress.…`
- Test: `supabase/tests/stage_routing_invariants.sql`, “restoring a reviewed activation is refused when the evidence behind any one of its receipts no longer qualifies”
  - With the bug back: `("{""draft build"",rename,""draft plan""}",activated,"The comparison is still in progress.",activated) ("{""draft build"",""draft plan"",""draft build"",rename}",activated,activated,"The comparison is still in progress.…`
- Note: Three tests: this one plus 'activation is refused when the evidence behind any one of the kept receipts no longer qualifies' and 'restoring a reviewed activation is refused when the evidence behind any one of its receipts no longer qualifies'. The canary report and Run Inspector also read receipts by rule since the fix; routing_rule_receipts.sql covers them by example.

### 59047a65-1: Members could insert session rows directly

- Fix: [`59047a65`](https://github.com/anantjain-xyz/wallie-dev/commit/59047a654d24ec8b1fb6f437b36fd3962a111a3f) ([#535](https://github.com/anantjain-xyz/wallie-dev/pull/535))
- Invariant: For every column of public.sessions and both browser roles (anon, authenticated), a direct INSERT is refused by the permission check, and no permissive INSERT or ALL row policy exists on the table.
- Root cause: over-broad-grant
- Test: `supabase/tests/client_write_invariants.sql`, “no browser role can insert a session through any column”
  - With the bug back: `(authenticated,insert,public.sessions,workspace_id,"passed the permission check: Workspace has no default factory.") (authenticated,insert,public.sessions,number,"passed the permission check: Workspace has no default fa…`
- Test: `supabase/tests/client_write_invariants.sql`, “no row policy admits a directly inserted session”
  - With the bug back: `(sessions_insert_membership,{authenticated}) Looks like you failed 1 test of 3`

### 5b1848f8-1: Archived factories still accept definition drafts, probes and activations

- Fix: [`5b1848f8`](https://github.com/anantjain-xyz/wallie-dev/commit/5b1848f8fc858bc1f8afdfe86d1378094b7c843f) ([#670](https://github.com/anantjain-xyz/wallie-dev/pull/670))
- Invariant: For every public command that takes the shared factory definition lock, the definition capability check and the candidate eligibility read, and for every default or additional factory, the call is refused as unavailable exactly when the factory is archived; and selectFactory finds a factory only while it is active.
- Root cause: missing-status-check
- Test: `supabase/tests/factory_definition_invariants.sql`, “every command under the shared definition lock is refused on an archived factory and only there”
  - With the bug back: `have: 24 violations, such as: activate_reviewed_factory_routing(uuid,uuid,uuid,bigint,uuid,text[],text[]), archived additional factory: Review a routing draft with qualified benchmark evidence first. want: NULL`
- Test: `supabase/tests/factory_definition_invariants.sql`, “a definition capability check starts for any active factory and never for an archived one”
  - With the bug back: `have: 2 violations, such as: capability check, active additional factory: unavailable want: NULL`
- Test: `supabase/tests/factory_definition_invariants.sql`, “candidate eligibility is readable for any active factory and never for an archived one”
  - With the bug back: `have: 2 violations, such as: eligibility, active additional factory: unavailable want: NULL`
- Test: `src/lib/factory-definitions/storage.invariants.test.ts`, “factory selection for definition work > finds the requested or default factory of the workspace only while it is active”
  - With the bug back: `Counterexample: [[{"id":"0b000000-0000-4000-8000-000000000001","workspace_id":"0a000000-0000-4000-8000-000000000001","name":"Factory 0","status":"archived","is_default":true}]]`

### 5c20a904-1: Workspace job count was gated by a per-factory limit

- Fix: [`5c20a904`](https://github.com/anantjain-xyz/wallie-dev/commit/5c20a9044ec2ca11118b837894980dd20f97d6b5) ([#1203](https://github.com/anantjain-xyz/wallie-dev/pull/1203))
- Invariant: With ready jobs pinned to revisions of three factories that carry different old concurrency limits, repeated claims start exactly the oldest N jobs of the workspace, where N is the saved workspace limit or, without one, the worker default, for every queue order.
- Root cause: stale-pinned-setting
- Test: `supabase/tests/claim_concurrency_invariants.sql`, “a workspace runs its oldest jobs up to its one saved limit, or the worker default, in every factory”
  - With the bug back: `(,1,1,"{1,7,5,2}",{1}) (1,1,1,"{1,7,5,2}",{1})`

### 5cb4f7de-2: Replacing an API key leaves no new generation to compare against

- Fix: [`5cb4f7de`](https://github.com/anantjain-xyz/wallie-dev/commit/5cb4f7de22f2b9fa68eedfefaadd8fd8e4e7e7d6) ([#927](https://github.com/anantjain-xyz/wallie-dev/pull/927))
- Invariant: For every table that holds a person's own encrypted API key, every write of the key by its writers (a plain update, an upsert, the same key again, an update that repeats an old generation, or a finished Cursor sign-in) gives the row a credential_generation it never had.
- Root cause: missing-version-bump
- Test: `supabase/tests/personal_credential_invariants.sql`, “replacing a personal API key always gives it a generation the row never had, so a request to remove the old key cannot remove the new one”
  - With the bug back: `have: 28 replaced keys kept an old generation, such as in user_claude_code_credentials want: NULL`

### 61a49908-3: Publishing collided with version numbers already used by old history

- Fix: [`61a49908`](https://github.com/anantjain-xyz/wallie-dev/commit/61a499084941124dc9738885b42fd36768aa517a) ([#544](https://github.com/anantjain-xyz/wallie-dev/pull/544))
- Invariant: For every set of retained artifacts and every session pointer, publishing a stage succeeds and its version is greater than the pointer and than every retained version with that stage id or stage slug.
- Root cause: counter-not-derived-from-history
- Test: `supabase/tests/stage_publication_invariants.sql`, “publishing succeeds over any retained history, with a version above the session pointer and every version kept for that stage or label”
  - With the bug back: `(version,24,"pointer 0, highest retained 7: duplicate key value violates unique constraint ""session_artifacts_unique_version""") (version,40,"pointer 3, highest retained 4: duplicate key value violates unique constrain…`

### 6650902c-1: Four child tables had no workspace scope

- Fix: [`6650902c`](https://github.com/anantjain-xyz/wallie-dev/commit/6650902c8f481211020a6dc21efe717218b649f1) ([#1176](https://github.com/anantjain-xyz/wallie-dev/pull/1176))
- Invariant: Every public table with a foreign key to a table whose workspace_id is never null has its own non-null workspace_id, and for the three withholding tables and the schedule evaluations every insert lands in the parent row's workspace or is refused.
- Root cause: child-table-without-tenant-scope
- Test: `supabase/tests/workspace_scope_invariants.sql`, “a withholding or schedule evaluation always lands in its parent's workspace, or is refused”
  - With the bug back: `(session_browser_asset_withholdings,6650902c-0000-4000-8000-000000000002,6650902c-0000-4000-8000-000000000001,6650902c-0000-4000-8000-000000000001) (session_browser_asset_withholdings,6650902c-0000-4000-8000-00000000000…`
- Test: `supabase/tests/workspace_scope_invariants.sql`, “every public table that references a workspace-scoped table has its own non-null workspace_id”
  - With the bug back: `(session_browser_asset_withholdings,session_browser_verification_assets)`
- Note: Many other child tables still reference scoped parents by id alone, so the cross-workspace half is asserted only for the four tables this fix changed.

### 6a244534-1: Late pull request sync opened a stale review during a retry

- Fix: [`6a244534`](https://github.com/anantjain-xyz/wallie-dev/commit/6a244534a66a744736ea248310b3644c6a2a1f7e) ([#1133](https://github.com/anantjain-xyz/wallie-dev/pull/1133))
- Invariant: For every order of attempt start, publication, pull request claim, receipt, failure, waiting and sweep, a session with a running attempt stays in_progress and gets no review_ready message for an earlier artifact.
- Root cause: stale-gate-not-cleared-on-restart
- Test: `supabase/tests/review_gate_invariants.sql`, “a session with a running attempt never opens for review of an earlier artifact”
  - With the bug back: `(2,9,sweep,awaiting_review,1,0) (4,4,finish,awaiting_review,1,0)`

### 6ad52846-1: Delayed GitHub events reopened closed or merged pull requests

- Fix: [`6ad52846`](https://github.com/anantjain-xyz/wallie-dev/commit/6ad528462f1ea95e19acae6eae256d8eb0495645) ([#561](https://github.com/anantjain-xyz/wallie-dev/pull/561))
- Invariant: For every order of the events of a generated pull request history, with one of them repeated and conflicts within one second read again from GitHub, the session link and the repository setup end with the newest state.
- Root cause: stale-write-overwrites-newer
- Test: `supabase/tests/github_pull_request_invariants.sql`, “in whatever order and however often the events of a pull request arrive, its session and its repository setup end with the newest state”
  - With the bug back: `(newest,"{""(open,f,\\""2026-10-10 00:00:01+00\\"")"",""(open,t,\\""2026-10-10 00:00:03+00\\"")""} in order {1,2,1}","session shows (open,f,""2026-10-10 00:00:01+00"")") (newest,"{""(open,f,\\""2026-10-10 00:00:01+00\\"…`

### 6ad52846-2: A pull request from another repository or a fork attached to a session by branch name

- Fix: [`6ad52846`](https://github.com/anantjain-xyz/wallie-dev/commit/6ad528462f1ea95e19acae6eae256d8eb0495645) ([#561](https://github.com/anantjain-xyz/wallie-dev/pull/561))
- Invariant: For every combination of the session repository, link repository and number, event repository, head repository and branch, an event changes a link only when repository and number match, or for a link without a number when repository, head repository and branch all match.
- Root cause: missing-scope-filter
- Test: `supabase/tests/github_pull_request_invariants.sql`, “an event reaches a session only through its own repository and pull request number, or, before the number is known, when repository, head repository and branch all match”
  - With the bug back: `(link,"link no repository #-, event own wallie/change, head repository matches","applied t, stored #42") (link,"link no repository #-, event sibling wallie/change, head repository matches","applied t, stored #42")`

### 727185dd-1: Session-scope routing applied a stage-specific override to every stage (latent)

- Fix: [`727185dd`](https://github.com/anantjain-xyz/wallie-dev/commit/727185dd4353ad4f4385348a57fb6446c6c5b27e) ([#1010](https://github.com/anantjain-xyz/wallie-dev/pull/1010))
- Invariant: For every session-scoped admission (unrouted, routed, or canary baseline) and every subset of a session-wide override and overrides naming three stages, the effective execution for no stage and for each stage is the session-wide override if present, else the execution of the admission.
- Root cause: missing-scope-predicate
- Test: `supabase/tests/stage_routing_invariants.sql`, “a session-scoped admission runs every stage on its session-wide override or its own execution, never on an override that names a stage”
  - With the bug back: `(none,"{""stage 1""}",session,"{""override"": 1}",null) (none,"{""stage 1""}","stage 1","{""override"": 1}",null)`

### 754e1603-1: Every rejection with feedback fails with an ambiguous column

- Fix: [`754e1603`](https://github.com/anantjain-xyz/wallie-dev/commit/754e160367454cbde702eade66ece51d92015362) ([#415](https://github.com/anantjain-xyz/wallie-dev/pull/415))
- Invariant: For every PL/pgSQL function in the public and internal schemas (without #variable_conflict use_column) and every ON CONFLICT column list in its source, no listed column has the name of one of the function's parameters or result columns.
- Root cause: plpgsql-name-shadowing
- Test: `supabase/tests/conflict_target_invariants.sql`, “no PL/pgSQL function names an ON CONFLICT column that one of its parameters or result columns shadows”
  - With the bug back: `("internal.reject_session_stage(uuid,uuid,integer,text,text,text,text,uuid)",session_id)`

### 762d57cd-1: Workspace default factory could be archived through the API

- Fix: [`762d57cd`](https://github.com/anantjain-xyz/wallie-dev/commit/762d57cd53a5c1d6eb38849e3362af05e7236984) ([#890](https://github.com/anantjain-xyz/wallie-dev/pull/890))
- Invariant: For every sequence of archive and restore requests on the factories of a workspace, by any member, the workspace default factory stays active; an archive request on it is refused with 422.
- Root cause: missing-precondition-check
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/route.invariants.test.ts`, “factory lifecycle route > keeps the workspace default factory active through any archive and restore requests, and applies them to the others”
  - With the bug back: `Counterexample: [[{"factory":0,"body":{"action":"restore"}},{"factory":0,"body":{"action":"restore"}},{"factory":0,"body":{"action":"archive"}},{"factory":0,"body":{"action":"restore"}},{"factory":0,"body":{"action":"re…`
- Test: `supabase/tests/factory_lifecycle_invariants.sql`, “any order of archive and restore commands leaves the workspace default factory active and changes other factories only for their managers”
  - With the bug back: `have: 56 commands, such as archive of a default factory that was active: done and now archived want: NULL`
- Note: Second test: supabase/tests/factory_lifecycle_invariants.sql :: any order of archive and restore commands leaves the workspace default factory active and changes other factories only for their managers covers the database function the route now calls.

### 7781c717-1: Concurrent retention edits overwrote each other and could shorten retention unnoticed

- Fix: [`7781c717`](https://github.com/anantjain-xyz/wallie-dev/commit/7781c717a74d4f2517a44e7f58e69929a17cdbfc) ([#926](https://github.com/anantjain-xyz/wallie-dev/pull/926))
- Invariant: For every stored, expected and requested set of the three limits, a factory retention save succeeds only if the expected limits equal the stored ones, a save that shortens any limit also needs the confirmation, a successful save stores exactly the request, and a refused one changes nothing.
- Root cause: lost-update
- Test: `supabase/tests/retention_invariants.sql`, “a retention edit is saved exactly as asked only if the editor saw the limits stored now; otherwise nothing changes”
  - With the bug back: `have: 2131 edits, such as {"contextDays": 2, "evidenceDays": 2, "transcriptDays": 2}, page showed , asked for {"contextDays": 2, "evidenceDays": 2, "transcriptDays": 2}: saved want: NULL`
- Test: `supabase/tests/retention_invariants.sql`, “an edit that shortens any retention limit is refused unless it is confirmed, and no other current edit is”
  - With the bug back: `have: 1056 edits, such as {"contextDays": 2, "evidenceDays": 2, "transcriptDays": 5} to {"contextDays": 2, "evidenceDays": 2, "transcriptDays": 2} with confirmation false: saved want: NULL`
- Note: The test covers saves made one after another, which is the original defect (nothing was compared). The row lock that makes two simultaneous saves wait for each other is not exercised: that needs two sessions with committed rows, which a file that rolls back cannot have.

### 77aba72d-1: Pipeline search and status filter covered only loaded cards

- Fix: [`77aba72d`](https://github.com/anantjain-xyz/wallie-dev/commit/77aba72d4d0767ea8264d78f138f30e8099d8247) ([#827](https://github.com/anantjain-xyz/wallie-dev/pull/827))
- Invariant: For every search, status and page size, paging a Board lane to its end lists exactly the sessions of that lane that match, once each, waiting for review first and then newest update first.
- Root cause: filter-after-pagination
- Test: `supabase/tests/list_paging_invariants.sql`, “paging a Board lane to its end lists every session that matches the search and status, once and in order, for any page size”
  - With the bug back: `have: 103 filtered lanes, such as search " EXPORT_" with status : 1 of 11 sessions listed want: NULL`
- Test: `src/app/api/workspaces/[workspaceId]/pipeline-dashboard/route.invariants.test.ts`, “Pipeline dashboard route > lists every session that matches the search and status across a lane's pages, and no other”
  - With the bug back: `Counterexample: [[{"id":"77aba72d-0000-4000-8000-000000000100","title":"Fix the export 0","status":"awaiting_review"},{"id":"77aba72d-0000-4000-8000-000000000101","title":"Fix the export 1","status":"awaiting_review"},{…`
- Note: Second test: src/app/api/workspaces/[workspaceId]/pipeline-dashboard/route.invariants.test.ts :: Pipeline dashboard route > lists every session that matches the search and status across a lane's pages, and no other covers the route and loader that carry the filter to the database. The search box itself, which turns the typed text into the route's q and status parameters, is not covered by either test.

### 78f55d0e-1: Session search did not match session numbers

- Fix: [`78f55d0e`](https://github.com/anantjain-xyz/wallie-dev/commit/78f55d0e3a0e5b49f57d16de615315eba1d7b8f0) ([#612](https://github.com/anantjain-xyz/wallie-dev/pull/612))
- Invariant: For every session number, spelling (plain, #, leading zeros, padding), sort order and page size, a reader who can see the session finds it first, and all pages together hold it and the sessions whose text mentions the number exactly once each.
- Root cause: identifier-not-searchable
- Test: `supabase/tests/session_list_page_invariants.sql`, “searching a session number, with or without # and zeros, lists that session first and once over all pages, then the sessions that mention it”
  - With the bug back: `(search,"""70"" sorted by updated, 1 per page","first is nothing") (search,"""#70"" sorted by updated, 50 per page","first is nothing")`

### 82ce0172-1: Linear stage routing only worked for the default factory

- Fix: [`82ce0172`](https://github.com/anantjain-xyz/wallie-dev/commit/82ce01729d0e9f0c5946991855e7d48a2e4d7f19) ([#1213](https://github.com/anantjain-xyz/wallie-dev/pull/1213))
- Invariant: For five factories with overlapping stage slugs, published or not, and every pair of targets: a factory accepts exactly its own stages; Rework, Merging, Done and final approval follow the targets of the session's own factory, or build and manual merge without a row; a default pipeline rewrite moves only the default factory; and the reconciler picks the run config of the same stage.
- Root cause: scope-too-coarse
- Test: `supabase/tests/factory_stage_target_invariants.sql`, “Linear Rework, Merging and Done move a session to the targets its own factory chose, or to the defaults”
  - With the bug back: `(2,ship,triage,Rework,missing_stage,ship) (2,fix,triage,Rework,missing_stage,fix)`
- Test: `supabase/tests/factory_stage_target_invariants.sql`, “final approval archives a Linear session exactly when its own factory has a stage that lands the merge”
  - With the bug back: `(3,land,build,"kept open") (3,review,build,"kept open")`
- Test: `supabase/tests/factory_stage_target_invariants.sql`, “a factory accepts exactly its own stages as targets, and saving them changes no other factory”
  - With the bug back: `(2,fix,,"""refused""","{""1"": [""build"", null, null, null], ""2"": [""fix"", ""82ce0172-0000-4000-8000-000000001022"", null, null], ""3"": [""build"", null, null, null], ""4"": [""build"", null, null, null], ""5"": ["…`
- Test: `supabase/tests/factory_stage_target_invariants.sql`, “dropping default pipeline stages moves only the default factory off them, and only when its target is gone”
  - With the bug back: `({plan},plan,plan,"{""default"": [""plan"", null, ""plan"", null], ""others changed"": true}") ({build},plan,plan,"{""default"": [""build"", null, ""build"", null], ""others changed"": true}")`
- Test: `src/worker/reconciler.invariants.test.ts`, “the stage a Linear status starts comes from the routing of the session's own factory, or from the defaults”
  - With the bug back: `Counterexample: [[{"rework":"build","land":null,"published":false},{"rework":"build","land":null,"published":true},null,null],[{"factory":1,"status":"Rework"},{"factory":0,"status":"Rework"}]]`

### 82eb72de-2: Status filters disagreed with the status shown

- Fix: [`82eb72de`](https://github.com/anantjain-xyz/wallie-dev/commit/82eb72deffae0e64e4caf483777817469a3603d0) ([#1048](https://github.com/anantjain-xyz/wallie-dev/pull/1048))
- Invariant: For every session phase, every latest run status and every earlier run, and for every status filter, the pipeline board and the session list return the session exactly when its status badge (sessionDisplayStatus) shows the filter; the rejected filter, labelled "Changes requested or stopped", also covers the stopped badge.
- Root cause: filter-and-display-derive-separately
- Test: `supabase/tests/session_status_filter_invariants.sql`, “a status filter on the board and the session list returns exactly the sessions whose badge shows that status”
  - With the bug back: `(board,in_progress,"Status mix rejected after error",{},"{940097,940101,940105}") (board,rejected,"Status mix rejected after error","{940086,940097,940101,940105,940109}","{940086,940109}")`
- Note: The badge table in the test is written out by hand; it equals sessionDisplayStatus for every phase and run status at HEAD, and display-status.test.tsx covers that function. SQL cannot call it.

### 841acebb-1: Creating a session could leave it without a first job

- Fix: [`841acebb`](https://github.com/anantjain-xyz/wallie-dev/commit/841acebb5cdb3af146d072a8f4e83a7fe43009dc) ([#271](https://github.com/anantjain-xyz/wallie-dev/pull/271))
- Invariant: For every create request and every row write that can fail during it, either the session exists with its allocated number, one queued job and one queued run, or nothing it writes changed.
- Root cause: non-atomic-multi-write
- Test: `supabase/tests/session_work_lifecycle_invariants.sql`, “creating a session stores its number, first job and run with it, or stores nothing, whichever write fails”
  - With the bug back: `(create,1/5,"created without a number, job and run") (create,2/6,"created without a number, job and run")`

### 8707ce9b-1: A failure part-way through a rejection wedges the session

- Fix: [`8707ce9b`](https://github.com/anantjain-xyz/wallie-dev/commit/8707ce9b903468a1f757e86eec04b09b3b115d54) ([#408](https://github.com/anantjain-xyz/wallie-dev/pull/408))
- Invariant: For every session awaiting review (first to third version; its last job completed, still open, or a manual rerun already queued) and every row write that can fail, a rejection through submit_session_follow_up_once either stores the feedback, one added rejection, the rejected phase and exactly one queued job with its run, or changes no row of the session.
- Root cause: partial-failure-no-transaction
- Test: `supabase/tests/review_decision_invariants.sql`, “a rejection stores its feedback, count, phase, job and run together or changes nothing, whichever write fails”
  - With the bug back: `("queued rerun",3,f,2,"failed, yet the count went from 2 to 3 in phase awaiting_review") (none,1,f,2,"failed, yet the count went from 0 to 1 in phase awaiting_review")`

### 8707ce9b-2: A rejection can overwrite a concurrent approval

- Fix: [`8707ce9b`](https://github.com/anantjain-xyz/wallie-dev/commit/8707ce9b903468a1f757e86eec04b09b3b115d54) ([#408](https://github.com/anantjain-xyz/wallie-dev/pull/408))
- Invariant: For every ordered pair of approve/reject decisions sent with the identity of the same artifact version, on a last or non-last stage, when the second arrives before the first commits, the committed session state is exactly what the first decision recorded.
- Root cause: check-then-act-race
- Test: `supabase/tests/review_decision_race_invariants.sql`, “when two decisions on one artifact version race, the second never changes what the first recorded”
  - With the bug back: `(approve,reject,1,"approved at stage-1, 0 rejections, 1 approvals, 0 feedback, work ","rejected at stage-1, 1 rejections, 1 approvals, 1 feedback, work stage-1:comment_retry:queued") (reject,reject,1,"rejected at stage-…`

### 8707ce9b-8: A reclaimed job looks stalled at once

- Fix: [`8707ce9b`](https://github.com/anantjain-xyz/wallie-dev/commit/8707ce9b903468a1f757e86eec04b09b3b115d54) ([#408](https://github.com/anantjain-xyz/wallie-dev/pull/408))
- Invariant: For every claim of a job through claim_next_agent_job, first or retried and however old the previous start is, the claimed row's started_at is the claim time.
- Root cause: timestamp-not-reset-on-retry
- Test: `supabase/tests/job_attempt_invariants.sql`, “every claim of a job, first or retried, starts its clock at that claim”
  - With the bug back: `(claim,00:00:01/1,"started 00:00:01 before its claim") (claim,00:00:01/2,"started 00:00:01 before its claim")`

### 8810ba7c-1: A comparison could be frozen with a different toolchain than shown

- Fix: [`8810ba7c`](https://github.com/anantjain-xyz/wallie-dev/commit/8810ba7c0a4a8632893341dd118cc0d7541226a8) ([#832](https://github.com/anantjain-xyz/wallie-dev/pull/832))
- Invariant: For every pair of expected toolchain digests (absent, current, swapped, different, null), freezing a comparison succeeds if and only if every stated digest equals the toolchain it freezes, and a refused freeze leaves no experiment, candidate or trial. The form and its route always state the two digests they show.
- Root cause: check-then-act-race
- Test: `supabase/tests/benchmark_invariants.sql`, “a comparison is frozen only with exactly the toolchains its caller expected; otherwise it is refused and nothing is stored”
  - With the bug back: `have: 64 comparisons, such as pins current and null: frozen with 2 candidates frozen want: NULL`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/benchmarks/experiment-axes/route.invariants.test.tsx`, “benchmark comparison form and route > save a plan with exactly the toolchains the form shows, or no plan if either changed”
  - With the bug back: `Counterexample: [["0000000000000000000000000000000000000000000000000000000000000000","7777777777777777777777777777777777777777777777777777777777777777","3333333333333333333333333333333333333333333333333333333333333333",…`
- Note: Second test: src/app/api/workspaces/[workspaceId]/factories/[factoryId]/benchmarks/experiment-axes/route.invariants.test.tsx :: benchmark comparison form and route > save a plan with exactly the toolchains the form shows, or no plan if either changed. The database accepts a candidate without a digest, so the form must send it.

### 8e3e6040-1: Retrying a session create makes duplicate sessions

- Fix: [`8e3e6040`](https://github.com/anantjain-xyz/wallie-dev/commit/8e3e6040864b76f7cdb7feecf1f292946bf762ea) ([#445](https://github.com/anantjain-xyz/wallie-dev/pull/445))
- Invariant: For every generated order of submissions over 24 creation requests (create_session_command_once or create_session_once_with_first_job, two members, zero to three images, a newly generated title each time), a repeat with the same request id and hash returns the first session row, a repeat with another hash is refused, and the workspace holds one session, job, run and number per accepted request.
- Root cause: non-idempotent-retry
- Test: `supabase/tests/session_creation_retry_invariants.sql`, “repeating a session creation returns the first session and creates nothing more; changed input is refused”
  - With the bug back: `(7,16,1,"changed input was not refused","refused P0004: Session attachments changed, expired, or are not available") (8,16,2,"a valid submission was refused","refused P0004: Session attachments changed, expired, or are …`

### 9140d2c4-3: Analytics counted reviews that nobody was waiting on

- Fix: [`9140d2c4`](https://github.com/anantjain-xyz/wallie-dev/commit/9140d2c423a0b43e70d4b55de989c05c9de6ec70) ([#1198](https://github.com/anantjain-xyz/wallie-dev/pull/1198))
- Invariant: After every sequence of archive, Linear Done, Canceled and Rework, approval, change request, cancelled rerun, superseded artifact and new review, the Analytics review count of the cohort and the Inbox count of a member who may approve every stage both equal the number of unarchived sessions in awaiting_review.
- Root cause: count-from-stale-projection
- Test: `supabase/tests/factory_flow_phase_invariants.sql`, “after every way a review starts or ends, Analytics and the Inbox both count exactly the sessions in review”
  - With the bug back: `(25,Canceled,24,23,23) (26,Rework,24,22,22)`

### 9140d2c4-4: Time after a failed job was recorded as unknown

- Fix: [`9140d2c4`](https://github.com/anantjain-xyz/wallie-dev/commit/9140d2c423a0b43e70d4b55de989c05c9de6ec70) ([#1198](https://github.com/anantjain-xyz/wallie-dev/pull/1198))
- Invariant: For every live-observed session whose jobs start, fail, succeed, are reviewed, clarified and retried after any waits, and whose jobs are not cancelled one by one, every minute from request to session cancellation is projected into the phase the session was in and none into unknown.
- Root cause: unclassified-state-gap
- Test: `supabase/tests/factory_flow_phase_invariants.sql`, “every minute from request to finish is in the phase the session was in, never unknown”
  - With the bug back: `(1,failed,,1) (55,failed,,2)`

### 9140d2c4-7: Factories with no deployment source showed sessions as still deploying

- Fix: [`9140d2c4`](https://github.com/anantjain-xyz/wallie-dev/commit/9140d2c423a0b43e70d4b55de989c05c9de6ec70) ([#1198](https://github.com/anantjain-xyz/wallie-dev/pull/1198))
- Invariant: For every factory, environment filter and set of approved and revoked deployment sources, with lifecycle and pull request capture already on, an undeployed session is censored exactly when it was requested at or after the earliest approval of an active matching source, and unknown otherwise.
- Root cause: global-instead-of-scoped-state
- Test: `supabase/tests/factory_deployment_coverage_invariants.sql`, “an undeployed session is still deploying only if its factory had an active deployment source when it was requested”
  - With the bug back: `(1,,"2026-12-24 08:42:00+00",,censored) (1,,"2026-12-24 08:47:00+00",,censored)`

### 954f1450-1: Approval advanced the session before the next job was queued

- Fix: [`954f1450`](https://github.com/anantjain-xyz/wallie-dev/commit/954f14507dcf92991a5cc3989c13e3319203d5a9) ([#542](https://github.com/anantjain-xyz/wallie-dev/pull/542))
- Invariant: For every generated stage selection and whichever single row write fails, an approval either stores the decision and the advance together with the queued next job and run (or the final approved state), or changes nothing.
- Root cause: non-atomic-multi-write
- Test: `supabase/tests/session_work_lifecycle_invariants.sql`, “an approval records the decision and advances with its job and run, or changes nothing, whichever write fails”
  - With the bug back: `(approve,2/3,"approved without advancing: in_progress") (approve,3/4,"approved without advancing: in_progress")`
- Note: Shares the approval test added for e3005de6 (same rule, same RPC); this fix has its own proof: only the enqueue is detached, as before 954f1450.

### 9633b994-1: Production held grants the migrations never gave

- Fix: [`9633b994`](https://github.com/anantjain-xyz/wallie-dev/commit/9633b994b9125b4b970ea7974ed356266f58c017) ([#1190](https://github.com/anantjain-xyz/wallie-dev/pull/1190))
- Invariant: For every sequence in public and internal, no API role holds SELECT or USAGE, and for every worker dispatch table every API role is refused an insert.
- Root cause: production-grant-drift
- Test: `supabase/tests/catalog_access_invariants.sql`, “no API role can read or draw from a sequence directly”
  - With the bug back: `(factory_audit_events_id_seq,anon,SELECT) (factory_audit_events_id_seq,anon,USAGE)`
- Test: `supabase/tests/catalog_access_invariants.sql`, “every API role is refused an insert into every worker dispatch table”
  - With the bug back: `Results differ beginning at row 6: have: (service_role,worker_dispatches,23502)`
- Note: The remaining half, that production holds exactly these grants, needs a catalog snapshot of the production database (pnpm db:snapshot) and cannot be asserted in a repository test.

### 9675f38a-1: A retry re-queues a canceled job

- Fix: [`9675f38a`](https://github.com/anantjain-xyz/wallie-dev/commit/9675f38a247eea98ff90e6ceba8828acf474cf6a) ([#198](https://github.com/anantjain-xyz/wallie-dev/pull/198))
- Invariant: For every terminal job status and every form of failure, stall or retry call, the job's status is the same afterwards.
- Root cause: unguarded-state-transition
- Test: `supabase/tests/session_work_lifecycle_invariants.sql`, “a failure or retry call never changes a job that already ended”
  - With the bug back: `(terminal,"(canceled,f,f,t,fail,in_progress)","became queued") (terminal,"(canceled,f,f,f,fail,in_progress)","Illegal lifecycle transition on public.agent_jobs: canceled -> error.")`

### 9675f38a-2: A late worker overwrites a canceled run, job or session

- Fix: [`9675f38a`](https://github.com/anantjain-xyz/wallie-dev/commit/9675f38a247eea98ff90e6ceba8828acf474cf6a) ([#198](https://github.com/anantjain-xyz/wallie-dev/pull/198))
- Invariant: For every order of publish, complete, fail, stall and start calls that arrive after a cancel, the canceled job, its run and the session's stage, phase and artifact stay as the cancel left them.
- Root cause: unguarded-state-transition
- Test: `supabase/tests/session_work_lifecycle_invariants.sql`, “after a cancel, no order of late worker calls changes the job, the run or the session”
  - With the bug back: `(canceled,"4: publish cancel complete publish","(canceled,success,awaiting_review,06722b25-0000-4000-8000-000000000011,1,afacd68c-6b0f-48be-805d-1b1c6d5ee0ec) became (canceled,success,awaiting_review,06722b25-0000-4000-…`

### 9e530929-1: New sessions, jobs and uploads could start while a workspace was being deleted

- Fix: [`9e530929`](https://github.com/anantjain-xyz/wallie-dev/commit/9e530929be67d5c29fc336fc1149bec61a185218) ([#560](https://github.com/anantjain-xyz/wallie-dev/pull/560))
- Invariant: For every fenced way to start work or reserve a resource (sessions, jobs, runs, sandbox checks, Codex sign-ins, attachments, bots and their turns, repository onboarding, connection changes, fenced uploads and reservations), an active workspace accepts it and a workspace whose deletion was requested refuses it with P0010, and for both commit orders the work commits before the deletion starts or is refused.
- Root cause: check-then-act-race
- Test: `supabase/tests/workspace_deletion_invariants.sql`, “every way to start work or reserve a resource is accepted in an active workspace and refused once its deletion was requested”
  - With the bug back: `(admission,"public.sessions insert","accepted during deletion")`
- Test: `supabase/tests/command_race_invariants.sql`, “work that overlaps a deletion request is either committed before the deletion starts or refused”
  - With the bug back: `(deletion,session,"admitted after deletion was requested ") (deletion,"sandbox check","admitted after deletion was requested ")`

### 9e530929-4: Replacing provider credentials raced a sandbox that was still being created

- Fix: [`9e530929`](https://github.com/anantjain-xyz/wallie-dev/commit/9e530929be67d5c29fc336fc1149bec61a185218) ([#560](https://github.com/anantjain-xyz/wallie-dev/pull/560))
- Invariant: For every provider, both commit orders and both replacing and deleting its credentials, a sandbox reservation and a credential change that overlap never both succeed, and a reservation is only made with the credential revision that is stored; and createWorkspaceSessionSandbox holds such a reservation from before it calls the provider until a run owns the sandbox, whichever step fails.
- Root cause: check-then-act-race
- Test: `supabase/tests/command_race_invariants.sql`, “when a sandbox reservation and a credential change overlap, exactly the first wins and a reserved sandbox keeps its credentials”
  - With the bug back: `(credential,"daytona delete after reservation","a reserved sandbox lost the credentials that can stop it") (credential,"daytona replace after reservation","a reserved sandbox lost the credentials that can stop it")`
- Test: `supabase/tests/workspace_deletion_invariants.sql`, “a sandbox can be reserved only with the revision of the credentials now stored for its provider”
  - With the bug back: `(vercel,vercel,2,) (vercel,e2b,2,)`
- Test: `supabase/tests/workspace_deletion_invariants.sql`, “provider credentials can change exactly when the workspace is active and that provider has no reserved sandbox”
  - With the bug back: `(credential,"save e2b, reserved {e2b}",changed) (credential,"rotate e2b, reserved {e2b}",changed)`
- Test: `src/lib/workspaces/resource-operations.invariants.test.ts`, “createWorkspaceSessionSandbox > holds a reservation for the loaded credentials from before the provider is called until a run owns the sandbox, whichever step fails”
  - With the bug back: `Counterexample: ["vercel","00000000-0000-1000-8000-000000000000","00000000-0000-1000-8000-000000000000","nothing"]`

### 9e9171b6-1: A second workspace could not connect a GitHub installation already used by another workspace

- Fix: [`9e9171b6`](https://github.com/anantjain-xyz/wallie-dev/commit/9e9171b6707591966574c0ede1e6fb0cf655aa09) ([#1253](https://github.com/anantjain-xyz/wallie-dev/pull/1253))
- Invariant: For every GitHub installation linked to several workspaces, each workspace can hold its own link; a PR refresh event queues each workspace's matching pull request once in every workspace that is not being deleted; a PR automation event leaves one receipt in every live workspace whose link is not suspended and whose repository is active; the repository-sync and pull-request webhook handlers run once per linked workspace; and nothing reaches a workspace linked to another installation or repository.
- Root cause: global-unique-key-on-tenant-scoped-resource
- Test: `supabase/tests/shared_github_installation_invariants.sql`, “every workspace can link a GitHub installation, however many other workspaces link it already”
  - With the bug back: `(1,1,1,"duplicate key value violates unique constraint ""github_installations_installation_id_key""") (1,2,1,"duplicate key value violates unique constraint ""github_installations_installation_id_key""")`
- Test: `supabase/tests/shared_github_installation_invariants.sql`, “a pull request refresh event queues the matching pull request once in every linked workspace that is not being deleted, and in no other”
  - With the bug back: `("{live,live,live,live,live}",{1},"{1,2,3}",0) ("{suspended,live,live,live,live}",{1},"{1,2,3}",0)`
- Test: `supabase/tests/shared_github_installation_invariants.sql`, “a pull request automation event leaves one receipt in every linked, live, unsuspended workspace, and in no other”
  - With the bug back: `("{live,live,live,live,live}",{1},"{1,2,3}",0,) ("{suspended,live,live,live,live}",{},"{2,3}",0,)`
- Test: `src/features/github/webhooks.invariants.test.ts`, “syncs repositories once for every workspace linked to the installation, and fails only if one of them failed”
  - With the bug back: `Counterexample: [[{"shared":true,"hasRepository":true,"fails":false,"id":"workspace-0"},{"shared":true,"hasRepository":true,"fails":false,"id":"workspace-1"}]]`
- Test: `src/features/github/webhooks.invariants.test.ts`, “applies a pull request event once to every linked workspace that has the repository, and fails only if one of them failed”
  - With the bug back: `Counterexample: [[{"shared":true,"hasRepository":true,"fails":false,"id":"workspace-0"},{"shared":true,"hasRepository":true,"fails":false,"id":"workspace-1"}],"opened"]`
- Test: `src/features/github/service.invariants.test.ts`, “connects a workspace unless that workspace itself holds a different installation, whatever other workspaces hold”
  - With the bug back: `Counterexample: [[{"installationId":1,"workspaceId":"workspace-c"},{"installationId":1,"workspaceId":"workspace-a"}]]`
- Note: Three pgTAP properties plus src/features/github/webhooks.invariants.test.ts and service.invariants.test.ts; each part of the fix has its own proof entry. The 'busy' receipt status is new behaviour of the fix, not part of the bug, and is not covered.

### a15f480a-1: Pending sandbox blocked credential changes for every provider

- Fix: [`a15f480a`](https://github.com/anantjain-xyz/wallie-dev/commit/a15f480ae7bd166ff24494dd38e94af12a461e47) ([#624](https://github.com/anantjain-xyz/wallie-dev/pull/624))
- Invariant: For every set of reserved providers, edited provider and kind of credential change in an active workspace, the change is refused if and only if the edited provider has a reserved sandbox.
- Root cause: missing-scope-filter
- Test: `supabase/tests/workspace_deletion_invariants.sql`, “provider credentials can change exactly when the workspace is active and that provider has no reserved sandbox”
  - With the bug back: `(credential,"save e2b, reserved {vercel}","Sandbox acquisition cleanup is still pending.") (credential,"save vercel, reserved {e2b}","Sandbox acquisition cleanup is still pending.")`

### a1a100fd-1: Saving the pipeline turns manual merge back into an automated stage

- Fix: [`a1a100fd`](https://github.com/anantjain-xyz/wallie-dev/commit/a1a100fd8b62093969d5d845f4905b69b3ebf861) ([#382](https://github.com/anantjain-xyz/wallie-dev/pull/382))
- Invariant: For every accepted default pipeline save, a NULL land route stays NULL and any route to a stage that stays active still names that stage, under its new slug if the save renamed it.
- Root cause: null-treated-as-missing
- Test: `supabase/tests/linear_route_invariants.sql`, “a default pipeline save keeps an unset Linear route unset and a route to a surviving stage on that stage”
  - With the bug back: `(6,land,,new-7b5274b4824eebb622d3d6023e584963) (7,land,,stage-3)`

### a1ae81b8-1: Rejection feedback could be lost silently

- Fix: [`a1ae81b8`](https://github.com/anantjain-xyz/wallie-dev/commit/a1ae81b846e1e1815c13a96fc7a3976f6f9d70ee) ([#51](https://github.com/anantjain-xyz/wallie-dev/pull/51))
- Invariant: For every feedback text, submission form and row write that can fail, a rejection reported as successful has stored that feedback against the reviewed stage and version and queued the rerun; otherwise nothing changed.
- Root cause: write-error-ignored
- Test: `supabase/tests/session_work_lifecycle_invariants.sql`, “a rejection reported as successful stored its feedback and queued the rerun; otherwise nothing changed”
  - With the bug back: `(reject,1/1,"rejected without its feedback or rerun") (reject,2/1,"rejected without its feedback or rerun")`

### a1cdbea3-2: Database check constraint rejects valid OpenCode model ids

- Fix: [`a1cdbea3`](https://github.com/anantjain-xyz/wallie-dev/commit/a1cdbea36f129ffa72fa3bb0f124e58b3dd6f2b2) ([#395](https://github.com/anantjain-xyz/wallie-dev/pull/395))
- Invariant: For every model id that parseAgentConfigValue("agent_model", ...) accepts, the saved value satisfies the agent_model rule of the latest workspace_agent_config CHECK constraint in supabase/migrations.
- Root cause: validator-drift
- Test: `src/lib/agent-config/model-check-constraint.invariants.test.ts`, “agent model CHECK constraint accepts every model id that the settings validation accepts”
  - With the bug back: `Counterexample: ["openrouter/anthropic/claude-opus-5.5",""]`

### a4bd3fdc-1: Replaying a session creation request skips the factory access check

- Fix: [`a4bd3fdc`](https://github.com/anantjain-xyz/wallie-dev/commit/a4bd3fdc954921d4688fcffb7956c3d6e6b78eb4) ([#673](https://github.com/anantjain-xyz/wallie-dev/pull/673))
- Invariant: For every stored creation receipt (default or additional factory, specification or ordinary session) and every state of the creator's role, activity and factory membership, find_session_creation_command and create_session_command_once return the session only if the creator has access to the session's factory now.
- Root cause: missing-access-check
- Test: `supabase/tests/session_access_invariants.sql`, “looking up a creation receipt returns the session only to an actor who has access to its factory now”
  - With the bug back: `have: 102 violations, such as: find, final stage, factory 1: active member with membership never was allowed want: NULL`
- Test: `supabase/tests/session_access_invariants.sql`, “repeating a creation request returns the session only to an actor who has access to its factory now”
  - With the bug back: `have: 102 violations, such as: create, final stage, factory 1: active member with membership never was allowed want: NULL`

### a89e53b4-1: Session opened for review before its pull request existed

- Fix: [`a89e53b4`](https://github.com/anantjain-xyz/wallie-dev/commit/a89e53b4262466fcf0f9178140c67c1f148179d2) ([#1047](https://github.com/anantjain-xyz/wallie-dev/pull/1047))
- Invariant: For every order of publication, retry, rejection, pull request claim, receipt, failure, waiting and sweep in a session with no review hold and no closed pull request, a session whose accepted checkpoint carries code is in_progress and unannounced until the sync of that checkpoint is receipted or fails for good, or a sweep or a failed sync finds it five minutes old, and is then awaiting_review with exactly one review_ready message; a checkpoint with no code at all opens at once.
- Root cause: state-advanced-before-dependent-side-effect
- Test: `supabase/tests/review_gate_invariants.sql`, “without a review hold, an accepted checkpoint with code opens for review exactly once, when its pull request sync settles or five minutes pass”
  - With the bug back: `(1,1,publish,awaiting_review,in_progress,1,0) (2,1,publish,awaiting_review,in_progress,1,0)`
- Note: With a review hold (the later delivery policy) the wait is longer than five minutes by design, so the test runs without one.

### aa017b59-1: A stale pipeline editor could make a removed member the only approver

- Fix: [`aa017b59`](https://github.com/anantjain-xyz/wallie-dev/commit/aa017b59422badc1b79bfc3e380c13833b9797e0) ([#557](https://github.com/anantjain-xyz/wallie-dev/pull/557))
- Invariant: For every set of approvers drawn from every kind, role, activity and workspace of member, a pipeline save stores them all if each is an active human member of the workspace and otherwise changes no stage; and for both commit orders of an edit and a member removal, the removed member approves no stage.
- Root cause: missing-active-membership-check
- Test: `supabase/tests/approver_eligibility_invariants.sql`, “a pipeline save stores exactly the given approvers when all are active human members of the workspace, and nothing otherwise”
  - With the bug back: `(approver,13,"same active system was stored") (approver,37,"same active human, same active human, same active human, same active system, inactive , inactive was stored")`
- Test: `supabase/tests/command_race_invariants.sql`, “whichever of a pipeline edit and a member removal commits first, the removed member approves no stage”
  - With the bug back: `(approver,"removal, edit","removed member left as approver: t; errors: , ")`

### ac2dabca-2: Whitespace-only benchmark candidate key passed validation

- Fix: [`ac2dabca`](https://github.com/anantjain-xyz/wallie-dev/commit/ac2dabcafe1b740cba4d5008e3769a5339d1b1a6) ([#1020](https://github.com/anantjain-xyz/wallie-dev/pull/1020))
- Invariant: For every candidate key of up to three characters over space, tab, newline, carriage return, form feed, vertical tab and two visible characters, a stage routing decision accepts it as the key of its execution, or of its canary baseline execution, exactly when it holds a visible character.
- Root cause: btrim-strips-only-spaces
- Test: `supabase/tests/stage_routing_invariants.sql`, “a routed or canary baseline execution needs a candidate key with a visible character, whatever whitespace surrounds it”
  - With the bug back: `(execution,"""\\t""",t) (execution,"""\\n""",t)`

### ac2dabca-3: Stage ids were compared as text, so another uuid spelling did not match

- Fix: [`ac2dabca`](https://github.com/anantjain-xyz/wallie-dev/commit/ac2dabcafe1b740cba4d5008e3769a5339d1b1a6) ([#1020](https://github.com/anantjain-xyz/wallie-dev/pull/1020))
- Invariant: For all eight spellings of a stage uuid (upper or lower case, with or without hyphens, with or without braces) in the pinned definition, admitting a session records one decision for each routed stage under its uuid and slug, running the reviewed target of that rule.
- Root cause: identifier-compared-as-text
- Test: `supabase/tests/stage_routing_invariants.sql`, “a stage is routed to its reviewed target however its pinned definition spells the stage id as a uuid”
  - With the bug back: `(ab000000-0000-4000-8000-00000000c0de,CD000000-0000-4000-9000-0000000BEEF1,{plan:plan:t},) (AB000000-0000-4000-8000-00000000C0DE,{cd000000-0000-4000-9000-0000000beef1},{},)`

### acba336b-1: Next stage read the latest artifact, not the approved one

- Fix: [`acba336b`](https://github.com/anantjain-xyz/wallie-dev/commit/acba336bdb6bbd6694f93abd07968ff22e8d8694) ([#651](https://github.com/anantjain-xyz/wallie-dev/pull/651))
- Invariant: For every history of approvals, rejections, Linear moves and retained unreviewed versions, each earlier stage with an approval receipt is given to the next attempt as exactly the version in its latest receipt, and a text that differs from the recorded digest is refused.
- Root cause: latest-treated-as-approved
- Test: `src/lib/pipeline/stages.invariants.test.ts`, “predecessor artifacts of an attempt > gives every approved stage's prompt text and identity from the approved version, whatever newer versions were retained”
  - With the bug back: `Counterexample: [[{"texts":["v1 ","v2 "],"approvedVersion":1,"renamed":false}]]`
- Test: `src/lib/pipeline/stages.invariants.test.ts`, “predecessor artifacts of an attempt > refuses every artifact text that differs from the text the approval receipt recorded”
  - With the bug back: `Counterexample: [[{"texts":["v1 "],"approvedVersion":1,"renamed":false}],0,(text) => '${text} ']`
- Test: `supabase/tests/stage_predecessor_invariants.sql`, “after any history of approvals, rejections, moves and unreviewed versions, a stage is given exactly the artifact last approved for each earlier stage”
  - With the bug back: `(predecessors,"reject at 1, approve at 1, unreviewed version of 1","given {""1a7e0000-0000-4000-8000-000000000011"": {""text"": ""Never reviewed 2"", ""digest"": ""efb17f12f1569c7c955864de34c7598b168a1c6325dd5b99ecae7cf…`

### ad54f2a7-1: Two workspaces created at once with the same name failed with a 500

- Fix: [`ad54f2a7`](https://github.com/anantjain-xyz/wallie-dev/commit/ad54f2a7fbcb2bb2ad304d48e66b2b8130f37822) ([#1251](https://github.com/anantjain-xyz/wallie-dev/pull/1251))
- Invariant: Creates of one name get distinct addresses when a competitor takes the chosen address between check and insert up to four times in a row; a fifth loss raises the address key violation, and a violation of another unique key is raised after one attempt.
- Root cause: check-then-act-race
- Test: `supabase/tests/workspace_address_invariants.sql`, “workspaces with one name get distinct addresses even after four lost races, and only an address clash is retried”
  - With the bug back: `(1,no,workspaces_slug_key,1) (2,no,workspaces_slug_key,1)`

### ad54f2a7-3: The create form previewed an address different from the one the workspace got

- Fix: [`ad54f2a7`](https://github.com/anantjain-xyz/wallie-dev/commit/ad54f2a7fbcb2bb2ad304d48e66b2b8130f37822) ([#1251](https://github.com/anantjain-xyz/wallie-dev/pull/1251))
- Invariant: For every valid address and set of taken addresses, preview_workspace_slug returns a free address that the next create_workspace call allocates; and for every typing sequence and reply order the form shows only the local or the server address of the text typed last, ending on the server address when the last reply succeeds.
- Root cause: preview-diverges-from-allocation
- Test: `supabase/tests/workspace_address_invariants.sql`, “the previewed address is free and is the one the next created workspace gets, whatever is already taken”
  - With the bug back: `(invariant-address,1,invariant-address,invariant-address-1) (invariant-address,3,invariant-address,invariant-address-2)`
- Test: `src/components/onboarding/workspace-address-preview.invariants.test.tsx`, “the workspace address preview shows the address the server will give the typed name, however late or out of order replies come”
  - With the bug back: `Counterexample: [[{"entry":{"name":"Wallie","slug":"wallie"},"wait":0}],[{"delay":0,"fails":false},{"delay":0,"fails":false},{"delay":0,"fails":false},{"delay":0,"fails":false},{"delay":0,"fails":false},{"delay":0,"fail…`

### aef8031c-1: Migration used an unqualified gin_trgm_ops

- Fix: [`aef8031c`](https://github.com/anantjain-xyz/wallie-dev/commit/aef8031ccc58f629deb6516b1a7bb599d644ec73)
- Invariant: For every use in any migration of a function or operator class installed by an extension the migrations create, the reference is written with the schema that extension is installed in.
- Root cause: unqualified-schema-reference
- Test: `src/lib/verification/migration-extension-references.invariants.test.ts`, “migration references to extension objects > writes every extension function and operator class with the schema the extension is installed in”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`

### b3a748df-1: Seeded demo sessions show no stage rail

- Fix: [`b3a748df`](https://github.com/anantjain-xyz/wallie-dev/commit/b3a748df50719b97dfc730a699126cae99e229b2) ([#414](https://github.com/anantjain-xyz/wallie-dev/pull/414))
- Invariant: Every session of the seeded demo workspace has at least one selected stage, every selected stage belongs to the session's own pipeline and workspace, and its current stage is one of them.
- Root cause: seed-missing-derived-rows
- Test: `supabase/tests/seed_invariants.sql`, “every seeded session has selected stages, all from its own pipeline and including its current stage”
  - With the bug back: `(9,"Role-based access control for workspaces",0) (4,"Rich-text editor for session prompts",0)`

### b6858fad-2: A retry adopted the previous attempt's active run row

- Fix: [`b6858fad`](https://github.com/anantjain-xyz/wallie-dev/commit/b6858fade7a643a70d5288053b2045282d2f4780) ([#537](https://github.com/anantjain-xyz/wallie-dev/pull/537))
- Invariant: For every attempt from 2 to 4 of a job and every status of an earlier attempt's run, start_session_job_attempt returns the waiting unbound run if there is one and otherwise a new run, and leaves the earlier run its attempt number, sandbox and branch.
- Root cause: missing-ownership-fence
- Test: `supabase/tests/job_attempt_invariants.sql`, “starting an attempt binds the waiting run or a new one, never a run that belongs to an earlier attempt”
  - With the bug back: `(start,"(queued,2,1,f)","attempt 2 took over the run of attempt 1 in earlier-sandbox") (start,"(queued,3,1,f)","attempt 3 took over the run of attempt 1 in earlier-sandbox")`

### b835e328-1: Signing in overwrites or erases the profile name

- Fix: [`b835e328`](https://github.com/anantjain-xyz/wallie-dev/commit/b835e3288d50e82a85550b693b485948a24806fe) ([#380](https://github.com/anantjain-xyz/wallie-dev/pull/380))
- Invariant: For every stored profile and any provider metadata (missing, blank, padded, over-long or a different name), ensure_own_profile leaves a non-blank stored name unchanged apart from trimming outer spaces, and never turns a stored email or avatar into null.
- Root cause: upsert-clobbers-user-data
- Test: `supabase/tests/profile_name_invariants.sql`, “a sign-in never changes a stored profile name beyond trimming it and never erases a stored email or avatar”
  - With the bug back: `(12,"Name 3d5c87fc563bc3774febddef9ee76802",,stored-12@example.test,profile-name-12@example.test,https://avatars.example/3d5c87fc563bc3774febddef9ee76802.png,https://avatars.example/3d5c87fc563bc3774febddef9ee76802.png)…`

### b835e328-2: Members without a workspace name appear as email addresses

- Fix: [`b835e328`](https://github.com/anantjain-xyz/wallie-dev/commit/b835e3288d50e82a85550b693b485948a24806fe) ([#380](https://github.com/anantjain-xyz/wallie-dev/pull/380))
- Invariant: For every person whose profile name has 1 to 100 characters after trimming, a sign-in or name edit leaves none of their human workspace memberships without a name, and accepting an invitation or creating a workspace leaves the membership in that workspace named.
- Root cause: denormalized-copy-drift
- Test: `supabase/tests/profile_name_invariants.sql`, “after a sign-in, name edit, accepted invitation or new workspace, a person with a valid profile name has a name in that workspace”
  - With the bug back: `(4,"sign in","Zoë Müller"," ") (8,"sign in",éééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééé,)`

### b835e328-3: Users can write their own profile row directly

- Fix: [`b835e328`](https://github.com/anantjain-xyz/wallie-dev/commit/b835e3288d50e82a85550b693b485948a24806fe) ([#380](https://github.com/anantjain-xyz/wallie-dev/pull/380))
- Invariant: For every column of public.profiles and both browser roles (anon, authenticated), a direct INSERT or UPDATE of that column is refused by the permission check.
- Root cause: missing-write-restriction
- Test: `supabase/tests/client_write_invariants.sql`, “no browser role can insert or update any column of a profile directly”
  - With the bug back: `(authenticated,insert,public.profiles,id,"new row violates row-level security policy for table ""profiles""") (authenticated,insert,public.profiles,primary_email,"new row violates row-level security policy for table ""p…`

### bb1dc9ec-7: Retry reuses the saved checkpoint for only one kind of timeout

- Fix: [`bb1dc9ec`](https://github.com/anantjain-xyz/wallie-dev/commit/bb1dc9ecd1be781797217d24adc0f519befe7542) ([#930](https://github.com/anantjain-xyz/wallie-dev/pull/930))
- Invariant: For every recorded phase and outcome, failure message and origin of the saved source (the failed attempt or the one it retried), Retry of a failed attempt restores that source exactly when the attempt hit its worker deadline, its agent phase timed out, or its validation or finalization phase ended as timeout, failed, insufficient_runway or unavailable.
- Root cause: incomplete-case-enumeration
- Test: `supabase/tests/retry_checkpoint_invariants.sql`, “Retry starts from the saved source exactly when the attempt hit its deadline, its agent timed out, or its validation or finalization timed out, failed, ran short of time or was unavailable”
  - With the bug back: `have: 18 cases, such as agent timeout and "codex CLI exited with code 1" with inherited saved source: retry restores nothing, not ddddddd want: NULL`

### c0211e3f-1: Benchmark trials that hit their deadline were recorded as attempt_lost

- Fix: [`c0211e3f`](https://github.com/anantjain-xyz/wallie-dev/commit/c0211e3ffaf075f2578feeae809bf6a68ae35072) ([#732](https://github.com/anantjain-xyz/wallie-dev/pull/732))
- Invariant: For every benchmark attempt, wherever it was waiting, the worker, the dispatcher and the Workflow retire it through the deadline command if and only if one of its own deadlines elapsed, never for a provider timeout, abort or interruption; and the trial's stored failure code is deadline_elapsed if and only if that command, the start command or an older worker's own deadline sentence reported it.
- Root cause: failure-cause-misclassified
- Test: `supabase/tests/benchmark_invariants.sql`, “a trial is recorded as past its deadline exactly when a worker or the start reported that, whatever else failed it”
  - With the bug back: `have: 72 trials, such as a claimed trial ended as failed with "Worker attempt deadline expired before execution.": error attempt_lost want: NULL`
- Test: `src/worker/attempt-deadline.invariants.test.ts`, “benchmark attempt deadlines > retires an attempt as past its deadline if and only if its worker, dispatch or trial deadline ended it, wherever it was waiting”
  - With the bug back: `Counterexample: [{"runner":"recorded-fixture-v1","at":"processor","fails":null,"workerMs":1,"dispatchMs":1,"trialMs":1}]`
- Test: `src/worker/attempt-deadline.invariants.test.ts`, “benchmark attempt deadlines > ends a start that is never answered as past its deadline, at that deadline, without a signal from the worker”
  - With the bug back: `Counterexample: ["recorded-fixture-v1",1] AssertionError: expected DOMException{ stack: 'TimeoutError: …' } to be an instance of WorkerAttemptDeadlineError`
- Test: `src/worker/attempt-deadline.invariants.test.ts`, “benchmark attempt deadlines > recovers a dispatched attempt as past its deadline if and only if that deadline is what ended it”
  - With the bug back: `Counterexample: [null,0,null]`
- Test: `cloudflare/tests/attempt-deadline.invariants.test.ts`, “Workflow attempt deadlines > retires a Workflow attempt as past its deadline if and only if the deadline passed before it could execute”
  - With the bug back: `AssertionError: deadline passed during dispatch, problem: nothing: expected [ 'fail_stalled_session_job_attempt' ] to deeply equal [ 'fail_deadline_session_job_attempt' ]`
- Note: Second test: src/worker/attempt-deadline.invariants.test.ts (worker loop, both benchmark runners, dispatcher). Third test: cloudflare/tests/attempt-deadline.invariants.test.ts (the Workflow; its 12 cases are enumerated). They cover the components that report the deadline.

### c4d1ae16-1: Data health warned about merges that no deployment could ever link to

- Fix: [`c4d1ae16`](https://github.com/anantjain-xyz/wallie-dev/commit/c4d1ae16cce4c65a439de1b84f9567e6b2d007cb) ([#1231](https://github.com/anantjain-xyz/wallie-dev/pull/1231))
- Invariant: For every factory and window, trackedMergesInWindow equals the number of merges in the window at or after the earliest active source approval, and zero without one; the gap warning appears exactly when that count is positive on a connected source with no linked deployment, and quotes that count, never the period total.
- Root cause: count-over-wrong-window
- Test: `supabase/tests/factory_deployment_coverage_invariants.sql`, “the merges a deployment should have shipped are exactly those in the window since the first active source”
  - With the bug back: `(4,-5,5,10,1) (4,-5,10,10,1)`
- Test: `src/features/factory-analytics/deployment-gap-warning.invariants.test.ts`, “the warning that no deployment linked to a merge appears only for merges since deployment coverage started, and counts exactly those”
  - With the bug back: `Counterexample: [1,0,0,0,true]`

### c4f1053b-1: A late worker could fail a newer attempt of the same job

- Fix: [`c4f1053b`](https://github.com/anantjain-xyz/wallie-dev/commit/c4f1053b441b64d987036386076067808c9c7bf5) ([#541](https://github.com/anantjain-xyz/wallie-dev/pull/541))
- Invariant: For every complete, fail, stall or deadline call on a job at attempt 3, with any caller attempt (null, 0 to 4) and that attempt's run or none, the session's job and run rows change only if the caller attempt is 3 and the job is running.
- Root cause: missing-ownership-fence
- Test: `supabase/tests/job_attempt_invariants.sql`, “completing or failing a job changes nothing unless the caller holds the current attempt of an active job”
  - With the bug back: `(end,"(t,,running,running)(fail,1,f)","attempt 1 changed a running job of attempt 3: error, now error after attempt 3") (end,"(t,,running,running)(""fail and retry"",1,f)","attempt 1 changed a running job of attempt 3: …`

### c4f1053b-9: Starting and publishing a stage were separate unfenced writes

- Fix: [`c4f1053b`](https://github.com/anantjain-xyz/wallie-dev/commit/c4f1053b441b64d987036386076067808c9c7bf5) ([#541](https://github.com/anantjain-xyz/wallie-dev/pull/541))
- Invariant: For every start, publish or agent event call: if the caller is not the attempt that owns the job and run (and, for a start or publish, the stage and artifact version), nothing changes; and whichever single row write of a start or publish fails, the session, artifact, pointer and run change together or not at all.
- Root cause: non-atomic-multi-write
- Test: `supabase/tests/stage_publication_invariants.sql`, “only the attempt that owns the job, run and artifact version can publish; any other publish changes nothing”
  - With the bug back: `(owner,"none(-1,own,0,f)","publish returned true") (owner,"reclaimed(-1,own,0,f)","publish returned true")`
- Test: `supabase/tests/stage_publication_invariants.sql`, “only the attempt that claimed the job for the current stage and version can start; any other start changes nothing”
  - With the bug back: `(starter,"none(1,0,0,f)","start returned 53181499-08f6-4c0f-8524-04659124b92c") (starter,"reclaimed(2,0,0,f)","start returned 9eeb368a-f241-475c-af80-ce01b2b738d9")`
- Test: `supabase/tests/stage_publication_invariants.sql`, “starting an attempt claims the session and its run together, or changes nothing, whichever write fails”
  - With the bug back: `(start,fixture,"The attempt never started.")`
- Test: `supabase/tests/stage_publication_invariants.sql`, “publishing stores the artifact, session pointer, review status and run result together, or changes nothing, whichever write fails”
  - With the bug back: `(publish,false/false/3,"returned true with session awaiting_review, run running and 1 artifacts") (publish,false/true/3,"returned true with session awaiting_review, run running and 2 artifacts")`
- Test: `supabase/tests/stage_publication_invariants.sql`, “only the attempt that owns the job and run can record what its agent does; any other recording changes nothing”
  - With the bug back: `(recorder,"none(1,own,f)","recording returned true") (recorder,"reclaimed(1,own,f)","recording returned true")`
- Note: The attempt filter that the fix also added to updateRunSandbox and touchRunActivity has no proof of its own: start_session_job_attempt never gives an earlier attempt's run to a later one, so a run id already identifies one attempt, and the filter on active runs existed before the fix.

### cc4e3c50-1: One failing factory batch blocks flow projection for every factory

- Fix: [`cc4e3c50`](https://github.com/anantjain-xyz/wallie-dev/commit/cc4e3c507dbbade41988a0242c4ca398371e0a01) ([#708](https://github.com/anantjain-xyz/wallie-dev/pull/708))
- Invariant: For every generated queue of factories, session counts, queue order, batch size and failing subset, repeated projection calls empty the queue of every factory that does not fail, and record the failure and a retry time on every factory that does, whose sessions stay queued until the retry succeeds.
- Root cause: poison-item-blocks-queue
- Test: `supabase/tests/factory_flow_projection_invariants.sql`, “every factory whose projection works is brought up to date, whichever other factories fail and whatever the queue order”
  - With the bug back: `have: 38 healthy factories, such as factory 1 of example 10 with 1 of 1 sessions waiting want: NULL`
- Test: `supabase/tests/factory_flow_projection_invariants.sql`, “a factory whose projection fails has the failure and a retry time recorded and keeps its sessions queued”
  - With the bug back: `have: 49 failing factories, such as factory 1 of example 1: failure recorded f, 2 of 2 sessions waiting want: NULL`

### cc8a2ef1-1: worker_heartbeats was readable by anon

- Fix: [`cc8a2ef1`](https://github.com/anantjain-xyz/wallie-dev/commit/cc8a2ef15be13a86f8bc75b6c1d61e5440a440dd) ([#52](https://github.com/anantjain-xyz/wallie-dev/pull/52))
- Invariant: For every table in public and internal and for each of anon and authenticated, a caller who belongs to no workspace reads zero rows, and every row policy that applies to the role is either false or scoped to the caller.
- Root cause: missing-rls-lockdown
- Test: `supabase/tests/browser_role_exposure_invariants.sql`, “no table shows a row to a browser caller outside every workspace”
  - With the bug back: `(anon,worker_heartbeats,"3 rows") (authenticated,worker_heartbeats,"3 rows")`

### d74670cb-2: Tag matches could change between preview and save

- Fix: [`d74670cb`](https://github.com/anantjain-xyz/wallie-dev/commit/d74670cb9b39d31adf33999fbe7bfd359b01fc41) ([#825](https://github.com/anantjain-xyz/wallie-dev/pull/825))
- Invariant: For every set of tagged tasks, preview and later change, saving a suite by tags with that preview stores exactly the previewed task revisions, or is refused with a conflict and stores nothing; it is refused only if the matches changed. The form and its route always send the preview they show.
- Root cause: check-then-act-race
- Test: `supabase/tests/benchmark_invariants.sql`, “a suite chosen by tags holds exactly the previewed task revisions, or is refused as changed and not saved”
  - With the bug back: `have: 61 saves, such as example 103: 1 tasks shown, 2 matching, saved with 2 want: NULL`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/benchmarks/suites/route.invariants.test.tsx`, “benchmark suite form and route > save a suite by tags with exactly the tasks the form shows, or not at all if the matches changed”
  - With the bug back: `Counterexample: [[{"shown":{"revisionId":"d74670cb-0000-4000-8000-000000000100","tags":["api"]},"current":{"revisionId":"d74670cb-0000-4000-8000-000000000100","tags":["api"]}},{"shown":{"revisionId":"d74670cb-0000-4000-…`
- Note: Second test: src/app/api/workspaces/[workspaceId]/factories/[factoryId]/benchmarks/suites/route.invariants.test.tsx :: benchmark suite form and route > save a suite by tags with exactly the tasks the form shows, or not at all if the matches changed. The database accepts a save without a preview, so the form and route must send it.

### d74670cb-3: An empty benchmark suite was saved without consent

- Fix: [`d74670cb`](https://github.com/anantjain-xyz/wallie-dev/commit/d74670cb9b39d31adf33999fbe7bfd359b01fc41) ([#825](https://github.com/anantjain-xyz/wallie-dev/pull/825))
- Invariant: For every tag or explicit selection, a suite with no tasks is saved if and only if the caller explicitly allows an empty suite, and no selection with tasks is refused as empty.
- Root cause: missing-precondition
- Test: `supabase/tests/benchmark_invariants.sql`, “a selection of no tasks is saved only if the caller explicitly allows an empty suite, and no other selection needs that”
  - With the bug back: `have: 29 saves, such as example 1 of 0 tasks with empty suites allowed not said: saved want: NULL`

### daeb4989-1: Foreman gates accepted whole model families the worker can never run

- Fix: [`daeb4989`](https://github.com/anantjain-xyz/wallie-dev/commit/daeb4989fd44f2459f026373190e3e8cb7d6eefc) ([#1266](https://github.com/anantjain-xyz/wallie-dev/pull/1266))
- Invariant: For every agent provider and model name, the profile editor offers a profile as a foreman exactly when the worker's transport for its ticket would call the provider, and the database accepts it only for a registered Codex model or one exact openrouter/&lt;author>/&lt;model>.
- Root cause: gate-wider-than-the-worker-capability
- Test: `supabase/tests/foreman_profile_gate_invariants.sql`, “the database accepts a foreman profile only for a registered Codex model or one exact OpenRouter author and model”
  - With the bug back: `(codex,gpt-5.4-mini-next,f) (codex," gpt-5.4-mini",f)`
- Test: `src/lib/factory-workflows/foreman-provider-route.invariants.test.ts`, “offers a profile as a foreman exactly when the worker's transport would call its provider”
  - With the bug back: `Counterexample: ["codex","gpt-00"]`
- Note: The database half is supabase/tests/foreman_profile_gate_invariants.sql. #1266's fixed OpenCode list was replaced by an exact pattern plus a denylist in 20261220203400, so OpenCode is tested against that shape. The existing foreman-models-drift.test.ts keeps the SQL registry equal to FOREMAN_MODELS.

### dd976473-1: The next stage started without the code accepted in the previous one

- Fix: [`dd976473`](https://github.com/anantjain-xyz/wallie-dev/commit/dd976473da0579608e1c234921a8d0df0b90540a) ([#577](https://github.com/anantjain-xyz/wallie-dev/pull/577))
- Invariant: For every generated history of results with and without code, failed attempts, approvals and rejections, the Git input of the next queued job is the commit of the last accepted checkpoint, or the initial base if there is none.
- Root cause: stale-reference-carried-forward
- Test: `supabase/tests/session_git_input_invariants.sql`, “after any history of accepted code, results without code, failures, approvals and rejections, the next job starts from the last accepted commit”
  - With the bug back: `(input,"code approved","the next job starts from the initial base") (input,"code approved","the next job starts from the initial base")`

### e3005de6-2: Approval written as three separate updates

- Fix: [`e3005de6`](https://github.com/anantjain-xyz/wallie-dev/commit/e3005de6e1a000d30a56c9de5bddf2c20ec4baf0)
- Invariant: For every approval, at any selected stage, and every row write that can fail during it, either the completion, receipt and next-stage advance with its job and run (or the final approved state) are all stored, or nothing changed.
- Root cause: non-atomic-multi-write
- Test: `supabase/tests/session_work_lifecycle_invariants.sql`, “an approval records the decision and advances with its job and run, or changes nothing, whichever write fails”
  - With the bug back: `(approve,2/3,"approved without advancing: approved") (approve,3/4,"approved without advancing: approved")`

### e480c50f-1: Members could read internal fencing tokens

- Fix: [`e480c50f`](https://github.com/anantjain-xyz/wallie-dev/commit/e480c50f1b29f776248fdc6d9cf18ff9980ae7f5) ([#1135](https://github.com/anantjain-xyz/wallie-dev/pull/1135))
- Invariant: For every column of a public table or view named as a claim, lease, fence or observation id or as a token, and that does not name a stored row (a foreign key, or one of two listed verification observation columns), neither anon nor authenticated has SELECT on it.
- Root cause: table-wide-grant-exposes-secret-column
- Test: `supabase/tests/tenant_isolation_invariants.sql`, “no browser role can read a public column that holds a claim, lease or observation token”
  - With the bug back: `(authenticated,session_pull_requests,github_observation_token)`

### e56fbc8b-1: Factory access helpers accepted a factory from another workspace

- Fix: [`e56fbc8b`](https://github.com/anantjain-xyz/wallie-dev/commit/e56fbc8b0be6a872d8229a85f6ac865c14b63082) ([#1139](https://github.com/anantjain-xyz/wallie-dev/pull/1139))
- Invariant: For every pair of workspace and factory ids (matching, mismatched, unknown and null) and every caller (service role, and each combination of member role, activity and factory grant), can_access_factory and can_manage_factory return true only if the factory belongs to that workspace and the caller holds it.
- Root cause: cross-workspace-reference-unchecked
- Test: `supabase/tests/tenant_isolation_invariants.sql`, “the factory access helpers accept a factory only when it belongs to the given workspace and the caller holds it”
  - With the bug back: `(,7e4a0000-0000-4000-8000-000000000001,40f607e2-58e0-4d71-9df0-b43301ad3026,2,t,t,f) (,7e4a0000-0000-4000-8000-000000000001,7e4a0000-0000-4000-8000-000000000012,2,f,t,f)`

### e56fbc8b-2: Members could read two more internal claim ids

- Fix: [`e56fbc8b`](https://github.com/anantjain-xyz/wallie-dev/commit/e56fbc8b0be6a872d8229a85f6ac865c14b63082) ([#1139](https://github.com/anantjain-xyz/wallie-dev/pull/1139))
- Invariant: For every column of a public table or view named as a claim, lease, fence or observation id or as a token, and that does not name a stored row (a foreign key, or one of two listed verification observation columns), neither anon nor authenticated has SELECT on it.
- Root cause: table-wide-grant-exposes-secret-column
- Test: `supabase/tests/tenant_isolation_invariants.sql`, “no browser role can read a public column that holds a claim, lease or observation token”
  - With the bug back: `(authenticated,session_pr_epochs,observation_id)`

### e56fbc8b-3: Old internal definer helpers were executable by everyone

- Fix: [`e56fbc8b`](https://github.com/anantjain-xyz/wallie-dev/commit/e56fbc8b0be6a872d8229a85f6ac865c14b63082) ([#1139](https://github.com/anantjain-xyz/wallie-dev/pull/1139))
- Invariant: For every SECURITY DEFINER function in the internal schema, neither PUBLIC nor anon has EXECUTE, and a trigger function has it for no API role.
- Root cause: default-public-execute-grant
- Test: `supabase/tests/catalog_access_invariants.sql`, “no internal SECURITY DEFINER function is executable by PUBLIC or anon, nor a trigger one by any API role”
  - With the bug back: `("internal.can_manage_workspace(uuid)",public) ("internal.can_manage_workspace(uuid)",anon)`

### e56fbc8b-4: Profile email came from the caller instead of the signed-in account

- Fix: [`e56fbc8b`](https://github.com/anantjain-xyz/wallie-dev/commit/e56fbc8b0be6a872d8229a85f6ac865c14b63082) ([#1139](https://github.com/anantjain-xyz/wallie-dev/pull/1139))
- Invariant: For every actor_email argument, account email and existing profile, ensure_own_profile stores the caller's own auth.users email, or keeps the saved one when the account has none.
- Root cause: caller-supplied-identity-trusted
- Test: `supabase/tests/caller_identity_invariants.sql`, “a profile keeps the signed-in account's email, or the saved one, whatever email the caller claims”
  - With the bug back: `(1," ",kept-1@example.test,kept-1@example.test,own-1@example.test,kept-1@example.test) (3,own-4@example.test,own-4@example.test,own-4@example.test," ",)`

### e82faf35-1: Members could read encrypted personal credentials

- Fix: [`e82faf35`](https://github.com/anantjain-xyz/wallie-dev/commit/e82faf35da8b49b09409a92832c8de8e0ce5ef51) ([#1132](https://github.com/anantjain-xyz/wallie-dev/pull/1132))
- Invariant: For every column of a public table or view whose name says it holds encrypted or cipher data, neither anon nor authenticated has SELECT on it.
- Root cause: table-wide-grant-exposes-secret-column
- Test: `supabase/tests/tenant_isolation_invariants.sql`, “no browser role can read a public column that holds ciphertext”
  - With the bug back: `(authenticated,user_codex_credentials,encrypted_credential)`

### e82faf35-2: save_workspace_repository_profile executable by anonymous callers

- Fix: [`e82faf35`](https://github.com/anantjain-xyz/wallie-dev/commit/e82faf35da8b49b09409a92832c8de8e0ce5ef51) ([#1132](https://github.com/anantjain-xyz/wallie-dev/pull/1132))
- Invariant: For every function in the public schema, neither PUBLIC nor anon has EXECUTE on it.
- Root cause: default-public-execute-grant
- Test: `supabase/tests/tenant_isolation_invariants.sql`, “no function in the public schema is executable by PUBLIC or anon”
  - With the bug back: `(public,"save_workspace_repository_profile(uuid,uuid,text,text[],text[],text,text,text,text[],text,text,jsonb)") (anon,"save_workspace_repository_profile(uuid,uuid,text,text[],text[],text,text,text,text[],text,text,json…`
- Note: The cluster entry called the function SECURITY DEFINER; it is SECURITY INVOKER, so the rule covers every public function, not only definer ones.

### e82faf35-3: Nine service-only internal tables had no row level security

- Fix: [`e82faf35`](https://github.com/anantjain-xyz/wallie-dev/commit/e82faf35da8b49b09409a92832c8de8e0ce5ef51) ([#1132](https://github.com/anantjain-xyz/wallie-dev/pull/1132))
- Invariant: For every ordinary or partitioned table in the public and internal schemas, row level security is enabled.
- Root cause: rls-not-enabled
- Test: `supabase/tests/tenant_isolation_invariants.sql`, “every table in the public and internal schemas has row level security enabled”
  - With the bug back: `(internal.benchmark_inference_providers)`

### e82faf35-4: Rows could point at another workspace's repository

- Fix: [`e82faf35`](https://github.com/anantjain-xyz/wallie-dev/commit/e82faf35da8b49b09409a92832c8de8e0ce5ef51) ([#1132](https://github.com/anantjain-xyz/wallie-dev/pull/1132))
- Invariant: For every table except session_source_deliveries that authenticated or service_role can write and that has a foreign key to github_repositories, and for every workspace and repository, an insert that names a repository of another workspace is refused and one of its own workspace is not refused for that reason; for every such row that two ids alone can create, an update of its repository follows the same rule and an update that moves the row to another workspace while it keeps its repository is refused.
- Root cause: cross-workspace-reference-unchecked
- Test: `supabase/tests/tenant_isolation_invariants.sql`, “every client-writable table except session_source_deliveries refuses a repository of another workspace and never its own”
  - With the bug back: `(repository_onboarding_status,insert,t,12) (repository_onboarding_status,"change repository",t,20)`

### f6779748-1: One failing review repair rolled back the whole settle batch

- Fix: [`f6779748`](https://github.com/anantjain-xyz/wallie-dev/commit/f67797480916348820f3dec37603257e421b6e5a) ([#1114](https://github.com/anantjain-xyz/wallie-dev/pull/1114))
- Invariant: For every mix of four healthy, broken and still running automatic repairs, every session phase in_progress, rejected or approved, and every batch size, one settle_session_review_repairs call closes exactly the oldest finished repairs of the batch except those that raise while reopening their review.
- Root cause: batch-not-isolated-per-item
- Test: `supabase/tests/review_repair_settlement_invariants.sql`, “one settle call closes every finished repair in its batch, whichever of the others fail”
  - With the bug back: `("{healthy,broken,healthy,healthy}","{rejected,rejected,rejected,in_progress}",4,"{1,3,4}",{},,"new row for relation ""session_conversation_messages"" violates check constraint ""session_conversation_messages_check""") …`
- Note: The exclusion of sessions with active jobs predates the fix (it is in 20261217120000_automatic_ci_repair.sql), so only the exception block is put back.

### f82b8390-1: Privileged functions callable by anonymous clients

- Fix: [`f82b8390`](https://github.com/anantjain-xyz/wallie-dev/commit/f82b839068b045f00c547886d6d62ec02511e985) ([#128](https://github.com/anantjain-xyz/wallie-dev/pull/128))
- Invariant: For every SECURITY DEFINER function in public and internal, PUBLIC and anon cannot execute it, and authenticated can only if the function reaches a check of the caller's identity.
- Root cause: default-public-execute-grant
- Test: `supabase/tests/browser_role_exposure_invariants.sql`, “every SECURITY DEFINER function is closed to PUBLIC and anon, and to authenticated unless it checks the caller”
  - With the bug back: `(public,"create_workspace(uuid,text,text,text,text,text)") (anon,"create_workspace(uuid,text,text,text,text,text)")`

### f82b8390-2: GraphQL endpoint exposed the schema

- Fix: [`f82b8390`](https://github.com/anantjain-xyz/wallie-dev/commit/f82b839068b045f00c547886d6d62ec02511e985) ([#128](https://github.com/anantjain-xyz/wallie-dev/pull/128))
- Invariant: The API serves exactly the schemas that the repository's Supabase clients query, and for every function a browser role can call its schema is one the app or platform uses.
- Root cause: unneeded-exposed-surface
- Test: `src/lib/supabase/api-schemas.invariants.test.ts`, “schemas exposed by the API > serves exactly the schemas that the repository's Supabase clients query”
  - With the bug back: `AssertionError: expected [ 'graphql_public', 'public' ] to deeply equal [ 'public' ]`
- Test: `supabase/tests/browser_role_exposure_invariants.sql`, “browser roles can call functions only in the schemas the app and platform use”
  - With the bug back: `(authenticated,graphql,comment_directive) (authenticated,graphql,resolve)`
- Note: The fix had two halves, so there are two proofs: the config.toml half is proven by src/lib/supabase/api-schemas.invariants.test.ts and the pg_graphql half by the pgTAP test.

### f82b8390-3: Service-only tables without a deny policy

- Fix: [`f82b8390`](https://github.com/anantjain-xyz/wallie-dev/commit/f82b839068b045f00c547886d6d62ec02511e985) ([#128](https://github.com/anantjain-xyz/wallie-dev/pull/128))
- Invariant: For every table and browser role, the role holds a table or column privilege only for a command that an enabled, non-false row policy filters, and never TRUNCATE, REFERENCES, TRIGGER or MAINTAIN.
- Root cause: missing-rls-lockdown
- Test: `supabase/tests/browser_role_exposure_invariants.sql`, “a browser role holds a table privilege only for a command that a row policy filters”
  - With the bug back: `(anon,workspace_agent_config,SELECT) (anon,workspace_agent_config,INSERT)`
- Note: The invariant recorded for this fix (every service-only table has an explicit deny policy) is not true at HEAD: 49 public tables rely on RLS with no policy, which denies every row just the same. The test asserts the effective rule, which covers the workspace_agent_config broad grant and any grant later added to a service-only table.

### ff0c2ff4-3: Automation history linked to the current revision instead of the one that fired

- Fix: [`ff0c2ff4`](https://github.com/anantjain-xyz/wallie-dev/commit/ff0c2ff4c58bbbe9340a8c7138e4be0b59e8a853) ([#824](https://github.com/anantjain-xyz/wallie-dev/pull/824))
- Root cause: none
- Outcome: **not-a-bug**
- Reason: The entry is wrong: before the fix no receipt linked to any revision. git show ff0c2ff4^:src/features/factory-automations/automation-occurrence-history.tsx has only &lt;span className="text-muted">Revision {occurrence.revisionNumber}&lt;/span>, and the pre-fix list_factory_automation_occurrence_history already took that number from the revision recorded on the occurrence (join on page.revision_id), so the text was right after a republish too. The commit added revisionId and a new link; the only change to existing behaviour here is a feature. Its own test, automation-occurrence-history.test.tsx, covers the new link.
