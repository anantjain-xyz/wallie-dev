# Bug-fix invariants: Feature UI

How to read this: [README](README.md).

### 004940de-3: A GitHub install callback can be replayed by another browser or user

- Fix: [`004940de`](https://github.com/anantjain-xyz/wallie-dev/commit/004940de9bc9ab154efe5b293434e09f872b62ea) ([#467](https://github.com/anantjain-xyz/wallie-dev/pull/467))
- Invariant: For every sequence of install or link callbacks, including one delivered twice at once, the installation is connected at most once and only from the browser and user that started the flow, within ten minutes, while they manage the workspace both before and after GitHub authorization.
- Root cause: replayable-token
- Test: `src/app/api/github/connect-flow.invariants.test.ts`, “a GitHub connect state > connects at most once, and only for the browser and user that started it, before expiry, while they still manage the workspace”
  - With the bug back: `Counterexample: ["install",[{"concurrent":false,"cookie":"none","minutes":0,"role":"manager","user":"11111111-1111-4111-8111-111111111111"},{"concurrent":false,"cookie":"none","minutes":0,"role":"demoted","user":"333333…`
- Note: Generated sequences vary cookie, user, clock, role and concurrency; the real route and state code run on an in-memory table and are compared with a small model.

### 004940de-4: A suspended GitHub installation is recorded as active

- Fix: [`004940de`](https://github.com/anantjain-xyz/wallie-dev/commit/004940de9bc9ab154efe5b293434e09f872b62ea) ([#467](https://github.com/anantjain-xyz/wallie-dev/pull/467))
- Invariant: For every installation GitHub returns, the stored and returned suspended flag is true exactly when suspended_at is a time, on connect and on reconnect.
- Root cause: hardcoded-status
- Test: `src/features/github/installation-suspension.invariants.test.ts`, “stores suspended exactly when GitHub reports a suspension time, on connect and on reconnect”
  - With the bug back: `Counterexample: ["2015-01-01T00:00:00.000Z",null,1,"Organization"]`
- Note: Payloads and the previously stored row are generated for both the insert and the update.

### 04295d99-1: Sessions list says 'In progress' while Pipeline says 'Failed'

- Fix: [`04295d99`](https://github.com/anantjain-xyz/wallie-dev/commit/04295d99e9a5b27f9ac5e2209917f5f0a0d901ec) ([#459](https://github.com/anantjain-xyz/wallie-dev/pull/459))
- Invariant: For every phase and newest run status, the sessions list row and the pipeline board card announce the same status; and every row of get_session_list_page carries the status of the session's newest run, or none without a run.
- Root cause: divergent-derivations
- Test: `supabase/tests/session_list_filter_invariants.sql`, “every session list row carries the status of the session's newest run, or none without a run”
  - With the bug back: `("latest run","all, stage any, search nothing, sorted by updated, 7 per page","{""id"": ""1a7e0000-0000-4000-8000-000000000101"", ""title"": ""alphabet"", ""number"": 1, ""createdAt"": ""2026-01-01T00:00:00+00:00"", ""u…`
- Test: `src/features/sessions/display-status.invariants.test.tsx`, “the status of a session > reads the same in the sessions list and on the pipeline board for every phase and newest run”
  - With the bug back: `AssertionError: {"latestRunStatus":"error","phaseStatus":"in_progress"}: expected [ 'In progress' ] to deeply equal [ 'Failed' ]`

### 047cf51d-1: Retry-unavailable reason shown on runs that did not fail

- Fix: [`047cf51d`](https://github.com/anantjain-xyz/wallie-dev/commit/047cf51dec773cdc583f4f36458f0d85cd5b9252) ([#973](https://github.com/anantjain-xyz/wallie-dev/pull/973))
- Invariant: For every stage phase, current run status, archive state and reason, the text that says why retry is unavailable appears only inside the card of a failed or canceled run.
- Root cause: message-shown-in-wrong-state
- Test: `src/features/wallie/session-wallie-panel.invariants.test.tsx`, “session run panel retry copy > explains why retry is unavailable only inside the card of a failed or canceled run”
  - With the bug back: `AssertionError: expected { phaseStatus: 'in_progress', …(3) } to deeply equal { phaseStatus: 'in_progress', …(3) }`
- Note: Finite domain enumerated through the session run panel.

### 047cf51d-2: Claimed run labelled Working while the stage rail says Starting

- Fix: [`047cf51d`](https://github.com/anantjain-xyz/wallie-dev/commit/047cf51dec773cdc583f4f36458f0d85cd5b9252) ([#973](https://github.com/anantjain-xyz/wallie-dev/pull/973))
- Invariant: For every active run status, stalled or not, the run card's label corresponds to the stage rail's label, and is 'Starting' exactly when the Runs list says 'Starting'.
- Root cause: inconsistent-status-label
- Test: `src/features/wallie/run-activity.invariants.test.tsx`, “wallie run card invariants > names every active run status the way the stage rail and the Runs list do”
  - With the bug back: `AssertionError: expected 'started: Run in progress' to be 'started: Starting the run' // Object.is equality`
- Note: All members of the finite domain are enumerated.

### 047cf51d-3: Usage called "not reported" while the run is still active

- Fix: [`047cf51d`](https://github.com/anantjain-xyz/wallie-dev/commit/047cf51dec773cdc583f4f36458f0d85cd5b9252) ([#973](https://github.com/anantjain-xyz/wallie-dev/pull/973))
- Invariant: For every run status, finalized flag and set of counts, the run card prints no usage line exactly when the run is active, its usage is not finalized and no count is recorded.
- Root cause: pending-shown-as-missing
- Test: `src/features/wallie/run-activity.invariants.test.tsx`, “wallie run card invariants > says nothing about usage exactly while a run is active, not finalized and without counts”
  - With the bug back: `AssertionError: expected { status: 'queued', …(3) } to deeply equal { status: 'queued', …(3) }`
- Note: Finite domain enumerated for the prominent and the expanded history card.

### 047cf51d-4: "Last activity just now" shown before there was any activity

- Fix: [`047cf51d`](https://github.com/anantjain-xyz/wallie-dev/commit/047cf51dec773cdc583f4f36458f0d85cd5b9252) ([#973](https://github.com/anantjain-xyz/wallie-dev/pull/973))
- Invariant: For every status, message count and activity age, the current run card shows a last-activity time exactly when the run is started or running and it has messages or has stalled.
- Root cause: default-value-shown-as-data
- Test: `src/features/wallie/run-activity.invariants.test.tsx`, “wallie run card invariants > shows a last-activity time only for a working run that has messages or has stalled”
  - With the bug back: `AssertionError: expected { status: 'started', count: +0, …(2) } to deeply equal { status: 'started', count: +0, …(2) }`
- Note: Finite domain enumerated.

### 047cf51d-5: Elapsed time counted for runs that never started

- Fix: [`047cf51d`](https://github.com/anantjain-xyz/wallie-dev/commit/047cf51dec773cdc583f4f36458f0d85cd5b9252) ([#973](https://github.com/anantjain-xyz/wallie-dev/pull/973))
- Invariant: For every finished run shown as the current run, a duration is shown only if both startedAt and finishedAt are recorded, and it equals their difference at the displayed precision.
- Root cause: duration-from-wrong-start
- Test: `src/features/wallie/run-activity.invariants.test.tsx`, “wallie run card invariants > gives a finished current run a duration only when it both started and finished, and exactly that long”
  - With the bug back: `Counterexample: ["success",0,null,null]`
- Note: Covers the card for the current run. The history row shows a time whenever startedAt is set.

### 047cf51d-6: Disabled Retry described as if it would queue an attempt

- Fix: [`047cf51d`](https://github.com/anantjain-xyz/wallie-dev/commit/047cf51dec773cdc583f4f36458f0d85cd5b9252) ([#973](https://github.com/anantjain-xyz/wallie-dev/pull/973))
- Invariant: For every failed or canceled run, repository state, run mode and sandbox connection state, the Retry button's description states the effect of retrying when it is enabled, and otherwise says that retry is unavailable and names each missing repository or sandbox requirement instead.
- Root cause: message-shown-in-wrong-state
- Test: `src/features/wallie/session-wallie-panel.invariants.test.tsx`, “session run panel retry copy > describes Retry by its effect when it is enabled and by what blocks it when it is disabled”
  - With the bug back: `AssertionError: expected { unavailable: false, …(3) } to deeply equal { unavailable: true, …(3) }`
- Note: Finite domain enumerated through the session run panel.

### 0566fa3e-4: A Vercel token under 20 characters could never load its teams

- Fix: [`0566fa3e`](https://github.com/anantjain-xyz/wallie-dev/commit/0566fa3e77cc862b12bdcde38185abaa0601ea8d) ([#1268](https://github.com/anantjain-xyz/wallie-dev/pull/1268))
- Invariant: Every printable token of 8 or more characters, whatever its length or prefix, is looked up once with its trimmed value, and the message follows the server's verdict.
- Root cause: client-format-guess-blocks-server-check
- Test: `src/features/settings/vercel-target-picker.invariants.test.tsx`, “Vercel token field > asks the server for the teams of every token of 8 or more characters, whatever its length or format, and shows the server's verdict”
  - With the bug back: `Counterexample: ["vca_0aAA","",false]`
- Note: The fix lowered the limit from 20 to 8; tokens under 8 characters are outside the claim.

### 06722b25-1: Session could run on the wrong repository

- Fix: [`06722b25`](https://github.com/anantjain-xyz/wallie-dev/commit/06722b25265a062746f000674acecca379a74449) ([#122](https://github.com/anantjain-xyz/wallie-dev/pull/122))
- Invariant: For every combination of repositories named by the session, its latest pull request, the primary profile and onboarding, each unset, deleted, of another workspace or factory, archived or active, an unpinned resolution returns the first that exists in the session's workspace and factory, in that order, and none when there is none, whatever other repositories or older pull requests there are.
- Root cause: arbitrary-fallback-choice
- Test: `src/features/sessions/effective-repository.candidates.invariants.test.ts`, “resolveEffectiveSessionRepository > uses the first repository that exists in the session's workspace and factory among those named by the session, its latest pull request, the primary profile and onboarding, in that order, and none otherwise, whatever other repositories exist”
  - With the bug back: `Counterexample: [{"candidates":["none","none","deleted","none"],"olderPullRequest":false,"unrelated":[]}]`

### 07e81610-1: Phone session header repeated the status shown directly below it

- Fix: [`07e81610`](https://github.com/anantjain-xyz/wallie-dev/commit/07e81610f6a8f1d463ddbda49e9411fb267ffc03) ([#1077](https://github.com/anantjain-xyz/wallie-dev/pull/1077))
- Invariant: For every stage name, phase and archive state, the phone status line names the current stage and gives its state, except when the stage status block below already leads with the same stage and state.
- Root cause: duplicate-status-display
- Test: `src/features/sessions/detail/session-detail-page-client.header.invariants.test.tsx`, “session page header > always names the current stage on the phone status line and gives its state there, unless the stage status block below already leads with those words”
  - With the bug back: `Counterexample: ["Aaa",0]`

### 07fec74d-1: Fast double clicks sent duplicate requests

- Fix: [`07fec74d`](https://github.com/anantjain-xyz/wallie-dev/commit/07fec74d199aa30f3b68f99e4a7276bc7b7f51dc) ([#267](https://github.com/anantjain-xyz/wallie-dev/pull/267))
- Invariant: useApiAction, the New session dialog, the workspace creation form, the Claude Code and Codex key forms, credential removal, ChatGPT sign-in start and cancel, and the runtime settings form each send one request for any burst of activations until it is answered.
- Root cause: state-guard-allows-double-submit
- Test: `src/features/settings/use-api-action.invariants.test.tsx`, “useApiAction > sends one request for any burst of activations until it is answered, and one again for the next burst”
  - With the bug back: `Counterexample: [[{"late":0,"outcome":"ok","sameFrame":2}]]`
- Test: `src/features/sessions/create-session-dialog.burst.invariants.test.tsx`, “New session dialog > sends one request for any burst of submits, in one frame or later, while the first is unanswered”
  - With the bug back: `Counterexample: [["form","form"],[]]`
- Test: `src/features/settings/double-submit.invariants.test.tsx`, “actions with their own request guard > save Claude Code key: sends one request for any burst of activations, in one frame or later, while the first is unanswered”
  - With the bug back: `Counterexample: [2,0]`
- Test: `src/features/settings/double-submit.invariants.test.tsx`, “actions with their own request guard > save Codex key: sends one request for any burst of activations, in one frame or later, while the first is unanswered”
  - With the bug back: `Counterexample: [2,0]`
- Test: `src/features/settings/double-submit.invariants.test.tsx`, “actions with their own request guard > start ChatGPT sign-in: sends one request for any burst of activations, in one frame or later, while the first is unanswered”
  - With the bug back: `Counterexample: [2,0]`
- Test: `src/features/settings/double-submit.invariants.test.tsx`, “actions with their own request guard > cancel ChatGPT sign-in: sends one request for any burst of activations, in one frame or later, while the first is unanswered”
  - With the bug back: `Counterexample: [2,0]`
- Test: `src/features/settings/double-submit.invariants.test.tsx`, “actions with their own request guard > save runtime settings: sends one request for any burst of activations, in one frame or later, while the first is unanswered”
  - With the bug back: `Counterexample: [2,0]`
- Test: `src/features/settings/double-submit.invariants.test.tsx`, “actions with their own request guard > create workspace: sends one request for any burst of activations, in one frame or later, while the first is unanswered”
  - With the bug back: `Counterexample: [2,0]`
- Test: `src/features/settings/double-submit.invariants.test.tsx`, “actions with their own request guard > remove Claude Code key: sends one request for any burst of activations, in one frame or later, while the first is unanswered”
  - With the bug back: `Counterexample: [2,0]`
- Note: Every guard the fix added and HEAD still has is covered, except the Sessions list's: the fix added that ref with a new one-click archive, not to repair a double submit. The Settings pipeline editor and its guard were removed in fcb126778 (#936).

### 07fec74d-2: Workspace form stopped showing progress immediately

- Fix: [`07fec74d`](https://github.com/anantjain-xyz/wallie-dev/commit/07fec74d199aa30f3b68f99e4a7276bc7b7f51dc) ([#267](https://github.com/anantjain-xyz/wallie-dev/pull/267))
- Invariant: For every answer to the create request and every wait or repeated submit before it arrives, the form stays disabled and shows "Creating…" with one request sent, and afterwards every answer that did not open a page shows an error.
- Root cause: floating-promise
- Test: `src/components/onboarding/workspace-onboarding-form.invariants.test.tsx`, “WorkspaceOnboardingForm > stays busy and sends nothing more until the create request settles, then says so when it did not succeed”
  - With the bug back: `Counterexample: ["A","network error",[]]`

### 09b8baf4-1: Runs table figures broke in the middle of a number

- Fix: [`09b8baf4`](https://github.com/anantjain-xyz/wallie-dev/commit/09b8baf4aac373bd114368d394bda39bd7d05e51) ([#1000](https://github.com/anantjain-xyz/wallie-dev/pull/1000))
- Invariant: For every run listed in the All runs table, no duration, cost or start time cell may break its value across lines from the md breakpoint up, by the compiled stylesheet.
- Root cause: overflow-wrap-anywhere-collapses-column
- Test: `src/features/wallie/runs-list.invariants.test.tsx`, “Runs list on its real stylesheet > never lets a duration, cost or start time in the All runs table break across lines from md up”
  - With the bug back: `Counterexample: [[{"createdAt":"2026-11-14T21:00:00.000Z","finishedAt":null,"sessionTitle":" ","startedAt":null,"status":"queued","usage":{"costProvenance":"reported","finalized":false,"inputTokens":null,"outputTokens":…`

### 0a9f0327-1: Settings outline grew as sections loaded

- Fix: [`0a9f0327`](https://github.com/anantjain-xyz/wallie-dev/commit/0a9f03275506b9b040d082bb56daa195712b5e01) ([#1215](https://github.com/anantjain-xyz/wallie-dev/pull/1215))
- Invariant: The outline and the loading skeleton list the same registered sections whichever of them have loaded, except sections that opted out.
- Root cause: ui-derived-from-loading-dom
- Test: `src/features/settings/settings-nav.invariants.test.tsx`, “Settings outline > lists every registered section at every point of loading, except those that opted out, as does the skeleton”
  - With the bug back: `Counterexample: [["connected-clients"],[false,false,false,false,false,false],false]`

### 0a9f0327-2: Settings section highlight got stuck

- Fix: [`0a9f0327`](https://github.com/anantjain-xyz/wallie-dev/commit/0a9f03275506b9b040d082bb56daa195712b5e01) ([#1215](https://github.com/anantjain-xyz/wallie-dev/pull/1215))
- Invariant: For any scroll history, the outline highlights the first section in the reading band, or keeps the last one when none is; a jump pins its target until the reader next scrolls; a hash never stops tracking.
- Root cause: scroll-spy-event-delta
- Test: `src/features/settings/settings-nav.invariants.test.tsx`, “Settings outline > highlights the first section in the reading band, or the last highlight when none is, until a jump pins its target up to the reader's next scroll”
  - With the bug back: `Counterexample: [0,[{"changes":[[1,true]],"kind":"cross"},{"event":"wheel","kind":"scroll"},{"event":"wheel","kind":"scroll"},{"changes":[[0,false]],"kind":"cross"},{"event":"wheel","kind":"scroll"},{"event":"wheel","ki…`

### 0c5b5d98-2: Turns queued within one millisecond were ordered differently in the UI than in SQL

- Fix: [`0c5b5d98`](https://github.com/anantjain-xyz/wallie-dev/commit/0c5b5d989ac9b825ad9d1e4b4e9173516a8717ed) ([#1305](https://github.com/anantjain-xyz/wallie-dev/pull/1305))
- Invariant: For every set of queued turns, Stop applies to the turn that order by (queued_at in microseconds, id) puts last and reply streaming to the first; for every set of failed turns, Try again is offered only on the last.
- Root cause: timestamp-precision-loss
- Test: `src/features/bots/bot-thread-state.invariants.test.ts`, “bot turn order invariants > applies Stop to the turn the database orders last and streams the one it orders first”
  - With the bug back: `Counterexample: [[{"id":"85d8765a-2163-1000-8000-000000000000","queued":0},{"id":"00000000-0000-1000-8000-000000000000","queued":1}]]`
- Test: `src/features/bots/bot-thread-state.invariants.test.ts`, “bot turn order invariants > offers Try again only on the failed turn the database orders last”
  - With the bug back: `Counterexample: [[{"id":"b828770c-00d2-1000-8000-000000000000","queued":0},{"id":"00000000-0000-1000-8000-000000000000","queued":1}],0]`

### 0c6842dd-1: Direct GitHub requests lacked User-Agent on Cloudflare

- Fix: [`0c6842dd`](https://github.com/anantjain-xyz/wallie-dev/commit/0c6842dd9d5bf4076c8448e21dde4e0dc284bbe7) ([#607](https://github.com/anantjain-xyz/wallie-dev/pull/607))
- Invariant: In every src or cloudflare file that names api.github.com, every object literal with an Accept or Authorization header sends a literal nonempty User-Agent unless its Accept is a literal type of another service, except in three listed files: two that run only on Node, and one that sends no credentials or GitHub headers.
- Root cause: runtime-default-assumed
- Test: `src/features/github/user-agent.invariants.test.ts`, “sends a nonempty User-Agent in every header object built for api.github.com, except in the files listed as uncovered”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: The scan enumerates all header objects and fails on any caller file it cannot classify. A second test proves that the Cloudflare worker cannot load the two Node-only files. source-pull-request.ts, the sixth file the fix changed, was removed in e56fbc8b0 (#1139).

### 0eaf88fc-1: Every visible session link auto-prefetched its full detail page

- Fix: [`0eaf88fc`](https://github.com/anantjain-xyz/wallie-dev/commit/0eaf88fc0bcb88f595f1b0b078f5c6f6489b2e48) ([#240](https://github.com/anantjain-xyz/wallie-dev/pull/240))
- Invariant: For every set of Board cards, List rows or bare detail links and every sequence of focus, mouse, pen and touch gestures within 15 seconds, detail pages are requested once for each distinct session that was focused or hovered with a mouse or pen, and never for any other session.
- Root cause: unbounded-fanout
- Test: `src/features/sessions/components/session-detail-link.invariants.test.tsx`, “session detail prefetching > requests one detail page per session the reader hovers or focuses within 15 seconds on the Board, on the List and in a bare link, and none for the rest”
  - With the bug back: `Counterexample: [1,[]]`
- Note: The time bound is part of the invariant since 7580ee7b: a repeated hover after 15 seconds requests again on purpose.

### 0feef036-1: Runs session picker list ran past the bottom of a phone screen

- Fix: [`0feef036`](https://github.com/anantjain-xyz/wallie-dev/commit/0feef03678c280139878b6c1324fa79192eac596) ([#1076](https://github.com/anantjain-xyz/wallie-dev/pull/1076))
- Invariant: For every generated screen below 640px and every set of sessions, the session options are shown only inside a sheet body that scrolls within the screen, never in a popup.
- Root cause: popup-exceeds-viewport
- Test: `src/features/wallie/runs-list.invariants.test.tsx`, “Runs list on its real stylesheet > lists sessions below 640px only inside a sheet that scrolls within the screen, never in a popup”
  - With the bug back: `Counterexample: [0,[{"height":320,"width":280},{"height":320,"width":280}],640]`

### 10fb5c50-1: Other non-destructive confirmations still used the danger tone

- Fix: [`10fb5c50`](https://github.com/anantjain-xyz/wallie-dev/commit/10fb5c503f538a8bea1d40980448571ea46eb923) ([#971](https://github.com/anantjain-xyz/wallie-dev/pull/971))
- Invariant: For every DestructiveConfirmationDialog call site except the Mark ready and Roll back confirmations, and every label its source can produce, the confirm button is primary when the action puts something into service and danger when it ends, withdraws or overwrites something.
- Root cause: wrong-severity-signal
- Test: `src/components/ui/destructive-confirmation-dialog.invariants.test.tsx`, “confirmation tone invariants > signals danger at every call site exactly when its action takes something away, except Mark ready and Roll back”
  - With the bug back: `AssertionError: expected [ …(2) ] to deeply equal []`
- Note: Uses the committed test of d8d64df8-1. Each of the four dialogs this fix changed has its own proof. The two exceptions are named in that test, and Mark ready is already recorded as a live violation there.

### 11f758cc-1: A live update cut an expanded sidebar list to 100 sessions

- Fix: [`11f758cc`](https://github.com/anantjain-xyz/wallie-dev/commit/11f758ccfd4b81b01e558e907c7d2f1231098c2b) ([#1343](https://github.com/anantjain-xyz/wallie-dev/pull/1343))
- Invariant: For every number of sessions and pins and every order of created, renamed and archived sessions, page answers and waits while all sessions are shown, once reading settles the sidebar holds every session of the workspace exactly once.
- Root cause: capped-refetch-truncates-list
- Test: `src/features/sessions/sidebar/session-sidebar-subscription.invariants.test.ts`, “holds every session exactly once after any order of live updates and page loads while all are shown”
  - With the bug back: `Counterexample: [31,0,[]]`

### 12218569-2: Unfinished onboarding steps are labelled Blocked

- Fix: [`12218569`](https://github.com/anantjain-xyz/wallie-dev/commit/12218569950ae249acd25a53112c9ed2b275e5e9) ([#211](https://github.com/anantjain-xyz/wallie-dev/pull/211))
- Invariant: For every state of the pipeline, Linear and runtime steps and every readiness of their setup, buildVerifyChecklist in onboarding mode labels an unfinished step "Not finished" in the neutral tone and never "Blocked".
- Root cause: negation-conflates-states
- Test: `src/features/onboarding/runtime-readiness.invariants.test.ts`, “setup step items > labels every unfinished step Not finished in neutral, never Blocked, however ready its setup is”
  - With the bug back: `AssertionError: runtime of {"linear":"completed","pipeline":"completed","runtime":"unfinished"}, ready false: expected [ 'Blocked', 'warning' ] to deeply equal [ 'Not finished', 'neutral' ]`
- Note: The invariant covers buildVerifyChecklist. getSetupVerificationChecklist later overrides an item on purpose when the server refused to finish setup or no pipeline exists.

### 14bdb171-1: "Review execution grants" link opens the top of the Access page

- Fix: [`14bdb171`](https://github.com/anantjain-xyz/wallie-dev/commit/14bdb1717d7ac551725dcb01355cfdd273c7717f) ([#976](https://github.com/anantjain-xyz/wallie-dev/pull/976))
- Invariant: For every factory, workspace slug and execution grant, the definition editor has one link that names execution grants, and it opens that factory's Access page at the section titled Execution grants.
- Root cause: link-misses-target-section
- Test: `src/features/factory-definition/definition-editor.reads.invariants.test.tsx`, “definition editor reads > links Review execution grants to the grants section of the Access page, for every factory and definition”
  - With the bug back: `Counterexample: [undefined,"aa",undefined]`
- Note: The section title is read from the page's source because the page is an async server component. The same link in workflow-editor.tsx:451 carries the fragment too.

### 15ae8c1c-1: Stage filters are ordered by session arrival

- Fix: [`15ae8c1c`](https://github.com/anantjain-xyz/wallie-dev/commit/15ae8c1c7ef3b806637879d506faca89e6aac440) ([#228](https://github.com/anantjain-xyz/wallie-dev/pull/228))
- Invariant: Whatever order one factory's stages load in, the stage picker lists them by pipeline position, then name.
- Root cause: arrival-order-shown-as-pipeline-order
- Test: `src/features/sessions/list/sessions-command-bar.invariants.test.tsx`, “sessions command bar stage picker > lists one factory's stages by pipeline position, then name, for every order in which they load”
  - With the bug back: `Counterexample: [[{"name":"zzzzzzzzz","position":9},{"name":"aa","position":0},{"name":"a","position":0},{"name":"aaaaaaaaa","position":9}]]`
- Note: Real command bar rendered with shuffled stage facets; expected order computed in the test. The pre-fix stage chips became this select.

### 1673699c-1: Selecting a stage scrolled the whole page

- Fix: [`1673699c`](https://github.com/anantjain-xyz/wallie-dev/commit/1673699c4b2e773e9dd2c27d6f665b2961fa1e1f) ([#262](https://github.com/anantjain-xyz/wallie-dev/pull/262))
- Invariant: For every rail width, set of stage widths and sequence of selections, selecting a stage scrolls only the rail and leaves the stage centred unless the rail is already at the end that would correct it.
- Root cause: scroll-ancestor-leak
- Test: `src/features/sessions/detail/stage-timeline.invariants.test.tsx`, “stage timeline chip invariants > centres the selected stage as far as the rail can scroll and never moves another scroller”
  - With the bug back: `Counterexample: [100,[44],[0]]`

### 1673699c-2: Software keyboard covered dialogs and toasts

- Fix: [`1673699c`](https://github.com/anantjain-xyz/wallie-dev/commit/1673699c4b2e773e9dd2c27d6f665b2961fa1e1f) ([#262](https://github.com/anantjain-xyz/wallie-dev/pull/262))
- Invariant: For every page size, safe area and visible part of the page of at least 180px, the tallest box that the stylesheet allows a centred dialog, a phone sheet dialog or the toast stack lies vertically inside the visual viewport.
- Root cause: layout-vs-visual-viewport
- Test: `src/components/ui/viewport-coordinator.invariants.test.tsx`, “ViewportCoordinator > keeps centred dialogs inside what the keyboard leaves visible, however tall their content”
  - With the bug back: `Counterexample: [{"screen":{"height":480,"safeArea":{"bottom":0,"left":0,"right":0,"top":0},"width":280},"visible":{"height":463,"offsetTop":0}},"resize"]`
- Test: `src/components/ui/viewport-coordinator.invariants.test.tsx`, “ViewportCoordinator > keeps toasts inside what the keyboard leaves visible, however tall their content”
  - With the bug back: `Counterexample: [{"screen":{"height":480,"safeArea":{"bottom":0,"left":0,"right":0,"top":0},"width":640},"visible":{"height":463,"offsetTop":0}},"resize"]`
- Test: `src/components/ui/viewport-coordinator.invariants.test.tsx`, “ViewportCoordinator > keeps dialogs that dock as a sheet on phones inside what the keyboard leaves visible, however tall their content”
  - With the bug back: `Counterexample: [{"screen":{"height":480,"safeArea":{"bottom":0,"left":0,"right":0,"top":0},"width":280},"visible":{"height":479,"offsetTop":0}},"resize"]`

### 1673699c-3: Fixed nested scrollers broke page scrolling and scroll restore

- Fix: [`1673699c`](https://github.com/anantjain-xyz/wallie-dev/commit/1673699c4b2e773e9dd2c27d6f665b2961fa1e1f) ([#262](https://github.com/anantjain-xyz/wallie-dev/pull/262))
- Invariant: No element around a page in the app shell is fixed or absolute, has a set or maximum height, or clips or scrolls vertically; and neither the markdown renderer nor any place that shows its output puts such a pane around it.
- Root cause: nested-scroll-container
- Test: `src/components/app-shell/app-shell.layout.invariants.test.tsx`, “app shell layout > leaves vertical scrolling to the document: nothing around a page pins, caps or clips its height”
  - With the bug back: `Counterexample: ["/w/acme",{"coarsePointer":false,"height":320,"safeArea":{"bottom":0,"left":0,"right":0,"top":0},"width":320}] Got AssertionError: DIV fixed inset-x-0 top-0 h-[100dvh] min-h-[100svh] overflow-hidden bg-…`
- Test: `src/components/app-shell/app-shell.layout.invariants.test.tsx`, “app shell layout > lets an artifact take its full height in the page, whatever markdown it holds”
  - With the bug back: `Counterexample: [["# Plan"],{"coarsePointer":false,"height":320,"safeArea":{"bottom":0,"left":0,"right":0,"top":0},"width":320}] Got AssertionError: expected '480px' to match /^(?:auto|none)$/`
- Test: `src/components/app-shell/app-shell.layout.invariants.test.tsx`, “app shell layout > adds no pane of its own around markdown at any place that shows it”
  - With the bug back: `AssertionError: app/w/[workspaceSlug]/(app)/sessions/[sessionNumber]/page.tsx:191 at 320px: expected '480px' to match /^(?:auto|none)$/`
- Note: Separate proofs cover the two shell elements, the renderer and the session page. Restored scroll positions still need a real browser; e2e/scroll-overlay-shell.spec.ts covers them.

### 1673699c-4: Form errors were not announced with their fields

- Fix: [`1673699c`](https://github.com/anantjain-xyz/wallie-dev/commit/1673699c4b2e773e9dd2c27d6f665b2961fa1e1f) ([#262](https://github.com/anantjain-xyz/wallie-dev/pull/262))
- Invariant: For every form error shown in the New session dialog, the prompt and the Linear field name it in aria-describedby, the Linear error is described on the Linear field and sits in a live region, and every aria-describedby id resolves; for every rejected or empty title on the session page, the title field names the error alert.
- Root cause: unlinked-error-message
- Test: `src/features/sessions/detail/session-detail-page-client.invariants.test.tsx`, “session page > names every title error, whether the title is empty or refused, in the description of the title field and announces it”
  - With the bug back: `Counterexample: [[],"aaa"]`
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > names every visible form error in the description of the prompt and Linear fields, and announces the Linear error”
  - With the bug back: `Counterexample: [[],"https://linear.app/acme/issue/WAL-1/aaa","https://linear.app/acme/project/aaa"]`
- Note: The title half is tested in src/features/sessions/detail/session-detail-page-client.invariants.test.tsx ("session page > names every title error, whether the title is empty or refused, in the description of the title field and announces it"). The fix covered the session page title editor, which is intact at HEAD; the List row editor was never covered (see elsewhere).

### 16f26250-1: Moving a card in realtime lost keyboard focus

- Fix: [`16f26250`](https://github.com/anantjain-xyz/wallie-dev/commit/16f26250ff0da1eb68b4a6b4949562c1ef8d738d) ([#260](https://github.com/anantjain-xyz/wallie-dev/pull/260))
- Invariant: For every sequence of realtime moves of the focused card to loaded lanes with room that leave its links unchanged, focus stays on the same link of that card, and the card is rendered once.
- Root cause: focus-lost-on-remount
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > keeps focus on the same control of the only copy of a card through realtime moves to loaded lanes with room”
  - With the bug back: `Counterexample: [2,[0,0,0,0],0,0,[{"phaseStatus":"in_progress","step":1},{"phaseStatus":"in_progress","step":0}]]`

### 16f26250-2: New sessions in a full lane were unreachable

- Fix: [`16f26250`](https://github.com/anantjain-xyz/wallie-dev/commit/16f26250ff0da1eb68b4a6b4949562c1ef8d738d) ([#260](https://github.com/anantjain-xyz/wallie-dev/pull/260))
- Invariant: For every sequence of inserts, moves and removals of sessions the board knows, each lane's totalCount equals the sessions it owns, and it has a cursor exactly when totalCount exceeds its loaded cards.
- Root cause: dropped-update
- Test: `src/features/pipeline/model.invariants.test.ts`, “pipeline board model invariants > counts every session a lane owns and offers another page exactly while some of them are not loaded”
  - With the bug back: `Counterexample: [[24,24,24],[{"kind":"insert","stage":0},{"kind":"insert","stage":0},{"kind":"remove","pick":0}]]`

### 17dc793d-1: Pause control hidden while schedule evidence loads

- Fix: [`17dc793d`](https://github.com/anantjain-xyz/wallie-dev/commit/17dc793d631a1521b84aca66a6253f8a2a7249f6) ([#979](https://github.com/anantjain-xyz/wallie-dev/pull/979))
- Invariant: For every outcome of reading an automation's schedule (never answered, refused, unavailable or loaded), every revision shown and both states, the first HTML of the automation page has an enabled Pause or Resume button.
- Root cause: control-blocked-by-optional-data
- Test: `src/app/w/[workspaceSlug]/(app)/automations/page.pause-control.invariants.test.tsx`, “offers Pause or Resume in the first HTML of an automation, whether its schedule loads, fails or never answers”
  - With the bug back: `Counterexample: [() => new Promise(() => undefined),false,undefined]`

### 180db71a-1: Session search overwrote or could not clear a draft

- Fix: [`180db71a`](https://github.com/anantjain-xyz/wallie-dev/commit/180db71ad3f2156821da2183cf37d1409a25ff82) ([#618](https://github.com/anantjain-xyz/wallie-dev/pull/618))
- Invariant: For every order of edits, submissions, focus changes and answers to those submissions, the search draft (apart from spaces around it) changes only when the person types or clears it, and Clear is offered for, and empties, every draft that is not blank.
- Root cause: server-state-overwrites-user-input
- Test: `src/features/sessions/list/sessions-command-bar.invariants.test.tsx`, “sessions command bar search > changes a draft only when the person types or clears it, and always clears it, for every order of edits, submissions and answers”
  - With the bug back: `Counterexample: [[],[{"kind":"type","text":"first"},{"kind":"submit"},{"kind":"type","text":"second"},{"kind":"leave"},{"kind":"respond"}],[]]`
- Note: Two proofs: the unfocused overwrite, and Clear offered only for applied filters.

### 18431815-1: Pipeline board shows failed runs as 'Changes requested'

- Fix: [`18431815`](https://github.com/anantjain-xyz/wallie-dev/commit/18431815ace800048a297a09506a759cf3f26415) ([#354](https://github.com/anantjain-xyz/wallie-dev/pull/354))
- Invariant: For every phase and latest run status, the card and the lane summary show Failed when the latest run failed and otherwise the phase (a rejected phase shows Run stopped or In progress while a canceled or active run is latest), after load and after a live run event; and the Board status filter finds the session under exactly the status it displays, stopped runs under rejected; and every card the server sends carries its newest run's id and status.
- Root cause: derived-status-ignores-input
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > shows and summarizes every phase and latest run pair by its display status, as loaded and after a live run event”
  - With the bug back: `AssertionError: expected [ 'in_progress', 'error', …(1) ] to deeply equal [ 'in_progress', 'error', …(1) ]`
- Test: `supabase/tests/pipeline_status_filter_invariants.sql`, “every session is found by exactly one Board status filter: Failed when its latest run failed, whatever its phase”
  - With the bug back: `Results differ beginning at row 5: have: (approved,19)`
- Test: `supabase/tests/pipeline_status_filter_invariants.sql`, “every Board card carries the id and status of its session's newest run, or neither without a run”
  - With the bug back: `Results differ beginning at row 1: have: (1,,)`
- Note: The Failed filter moved from the browser into get_filtered_pipeline_dashboard_page in 77aba72d, so its proof, and that of the run fields on the server's cards, is in supabase/tests/pipeline_status_filter_invariants.sql; display and summary are proven in the jsdom test. Phases and run statuses are enumerated in full.

### 18b6bb55-1: Session row tooltip opened over the phone actions sheet

- Fix: [`18b6bb55`](https://github.com/anantjain-xyz/wallie-dev/commit/18b6bb55a0d03f3c862e0392ac87d9e969756135) ([#1174](https://github.com/anantjain-xyz/wallie-dev/pull/1174))
- Invariant: For every way of opening a row's actions on a phone-sized screen (mouse click before or after the tooltip delay, tap, Enter, Space, ArrowDown), the actions sheet is open with no tooltip once the delay has passed, and one Escape closes it.
- Root cause: prevented-event-breaks-composed-handler
- Test: `src/features/sessions/list/session-ledger-row.invariants.test.tsx`, “the actions of a session row > open on a phone as a sheet that no tooltip covers and one Escape closes, whichever way and however long after hovering they were opened”
  - With the bug back: `Counterexample: [0,0]`

### 191fa434-1: Opening an action menu makes the page inert

- Fix: [`191fa434`](https://github.com/anantjain-xyz/wallie-dev/commit/191fa434be14f147f59f14dd86bcd7e952b805c0) ([#387](https://github.com/anantjain-xyz/wallie-dev/pull/387))
- Invariant: For every action menu and every page around it, opening the menu leaves each previously exposed element free of aria-hidden and inert, and the page scrollable.
- Root cause: modal-overlay-for-nonmodal-control
- Test: `src/components/ui/action-menu.invariants.test.tsx`, “ActionMenu invariants > leaves every element of the page exposed and scrollable while any action menu is open”
  - With the bug back: `Counterexample: [[],"popover","Enter",{"after":0,"before":0,"depth":0}]`

### 19bec1fb-1: Failed run history has no way to recover

- Fix: [`19bec1fb`](https://github.com/anantjain-xyz/wallie-dev/commit/19bec1fbc7d9f80dfd21bb2aeec52190b79ed824) ([#422](https://github.com/anantjain-xyz/wallie-dev/pull/422))
- Invariant: For every error thrown while the session activity connects or reads, the activity region shows a retry button that requests a refresh on each click, and the button is disabled exactly while a refresh or action is pending.
- Root cause: no-recovery-path
- Test: `src/features/sessions/detail/session-activity.invariants.test.tsx`, “SessionActivity > offers a retry that requests the data again after every failed load, disabled only while a refresh is already running”
  - With the bug back: `Counterexample: ["","connecting",false,[],null]`

### 19c463d6-2: Running a completed session creates a run that never ends

- Fix: [`19c463d6`](https://github.com/anantjain-xyz/wallie-dev/commit/19c463d6c75fd4ea2d9303ed3a6dc7b28b36cc4d) ([#200](https://github.com/anantjain-xyz/wallie-dev/pull/200))
- Invariant: For every session phase, archived or not, every run that enqueue_session_job_with_run accepts is one that start_session_job_attempt then starts.
- Root cause: accepted-but-unprocessable-state
- Test: `supabase/tests/session_runnable_phase_invariants.sql`, “for every session phase, archived or not, every run that enqueue accepts can be started by its claim”
  - With the bug back: `have: approved: accepted=t started=f want: NULL`
- Test: `src/lib/wallie/archived-session.invariants.test.ts`, “retryWallieRun > refuses every finished run of an archived session, in every phase, before using the admin client”
  - With the bug back: `AssertionError: expected { phase_status: 'approved', …(2) } to match object { …(2) }`
- Note: The database half has its own pgTAP test; the service half is proved with the committed archived-session test, which already enumerates approved sessions.

### 1b0c35c7-1: A repository with an open setup PR could not be selected

- Fix: [`1b0c35c7`](https://github.com/anantjain-xyz/wallie-dev/commit/1b0c35c7706a698aa389ce65733f834bc9775ace) ([#1281](https://github.com/anantjain-xyz/wallie-dev/pull/1281))
- Invariant: For every skills status and saved-commands state of an active repository, alone, beside an archived one or beside another active one, and for every selection (it, none, an archived one): while none is selected every active repository has an enabled Use button, and otherwise the checklist item the footer waits for has an enabled button (viewer can manage, nothing pending).
- Root cause: dead-end-ui-state
- Test: `src/features/onboarding/steps/repository-step.invariants.test.tsx`, “the Repository step's checklist as it opens, for an owner or admin > lets every active repository be chosen while none is, and always enables an action on the item Continue waits for”
  - With the bug back: `AssertionError: expected [ { choose: 'main', …(1) }, …(47) ] to deeply equal []`
- Note: The status, commands, neighbourhood and selection domains are enumerated in full. Both halves of the old dead end (choosing a repository, and analyzing a selected one, only once skills are ready) have their own proof.

### 1b0c35c7-2: Prepare Wallie skills stayed a primary button next to the real next action

- Fix: [`1b0c35c7`](https://github.com/anantjain-xyz/wallie-dev/commit/1b0c35c7706a698aa389ce65733f834bc9775ace) ([#1281](https://github.com/anantjain-xyz/wallie-dev/pull/1281))
- Invariant: For every skills status, saved-commands state, neighbourhood and selection, the Repository checklist as it opens shows at most one primary button, and only inside the item the footer's Continue is waiting for.
- Root cause: css-selector-defeated-by-wrapper
- Test: `src/features/onboarding/steps/repository-step.invariants.test.tsx`, “the Repository step's checklist as it opens, for an owner or admin > shows at most one primary button, always on the item Continue waits for”
  - With the bug back: `AssertionError: expected [ { labels: [ …(2) ], …(3) }, …(17) ] to deeply equal []`
- Note: Same enumeration. The oracle is the footer's reason text, not the checklist model that picks the primary action.

### 1bb6ab07-1: Routing feedback is squeezed into a narrow column

- Fix: [`1bb6ab07`](https://github.com/anantjain-xyz/wallie-dev/commit/1bb6ab07c9525496964401c71198f236ec92ba53) ([#163](https://github.com/anantjain-xyz/wallie-dev/pull/163))
- Invariant: The Linear routing feedback message spans the full width of its form row.
- Root cause: fixed-width-constraint
- Outcome: **no-test**
- Reason: Needs a real browser layout engine: jsdom computes no widths, and the only alternative is to assert that one class name is still there, which is a change detector. At HEAD the message in linear-routing-editor.tsx and in its successor factory-linear-stage-routing.tsx has w-full and no width cap.

### 1c2f58ad-1: Session page misses updates made while disconnected

- Fix: [`1c2f58ad`](https://github.com/anantjain-xyz/wallie-dev/commit/1c2f58ad144f683eaebedac7294ce7979ee48f76) ([#421](https://github.com/anantjain-xyz/wallie-dev/pull/421))
- Invariant: For every sequence of realtime interruptions (closed, failed or timed-out channel, hidden tab, offline browser), changes made on the server meanwhile are shown within two seconds of the connection coming back.
- Root cause: missed-event-no-reconcile
- Test: `src/features/sessions/detail/session-detail-page-client.recovery.invariants.test.tsx`, “session page realtime > shows every change that was made while its realtime connection was interrupted once the connection is back”
  - With the bug back: `Counterexample: [[{"cause":"CLOSED","changes":1,"seconds":1}]]`

### 1c2f58ad-2: A refreshed snapshot overwrites newer live or optimistic state

- Fix: [`1c2f58ad`](https://github.com/anantjain-xyz/wallie-dev/commit/1c2f58ad144f683eaebedac7294ce7979ee48f76) ([#421](https://github.com/anantjain-xyz/wallie-dev/pull/421))
- Invariant: For every set of artifacts, attachments, stage completions or pull requests, a refreshed snapshot replaces only the rows that did not change on screen after the refresh began, and the session's own fields come from whichever of the two is newer; for every sequence of snapshots that arrive while a Stop is unanswered, the run stays stopped on screen until the Stop is answered.
- Root cause: stale-snapshot-overwrites-newer
- Test: `src/features/sessions/detail/realtime.invariants.test.ts`, “session realtime state > keeps every row that changed after a refresh began, takes every other row from the refreshed snapshot, and takes the session's own fields from the newer of the two”
  - With the bug back: `Counterexample: ["artifacts",[],{"before":null,"change":"none","live":null,"server":null},0,0]`
- Test: `src/features/sessions/detail/session-detail-page-client.review.invariants.test.tsx`, “session decisions > keeps a run stopped on screen while the stop is unanswered, whatever refreshed snapshots from before it arrive, and running again only once it is refused”
  - With the bug back: `Counterexample: [[0],false]`

### 1c52a740-2: Expired benchmark export stayed downloadable

- Fix: [`1c52a740`](https://github.com/anantjain-xyz/wallie-dev/commit/1c52a740b0bb26af41f3e95450c08fc719e7bfd2) ([#928](https://github.com/anantjain-xyz/wallie-dev/pull/928))
- Invariant: For the snapshots listed when the page opens, download links are offered only while less time than the server's remaining lifetime has elapsed since then, whatever the client clock says, and a click after the page slept past that point is refused.
- Root cause: expiry-not-enforced-on-open-page
- Test: `src/features/factory-benchmarks/benchmark-comparison-exports.invariants.test.tsx`, “benchmark snapshot downloads > are offered only until the server's expiry by elapsed time, whatever the client clock says, and refused on click after a sleep”
  - With the bug back: `Counterexample: [{"lifetime":83992494,"asleep":83992495,"awake":83992493,"clientSkew":-152172122,"link":2}]`
- Note: Lifetime, awake time, sleep and clock skew are generated.

### 1c52a740-3: Repeating an export after a lost response created a second export

- Fix: [`1c52a740`](https://github.com/anantjain-xyz/wallie-dev/commit/1c52a740b0bb26af41f3e95450c08fc719e7bfd2) ([#928](https://github.com/anantjain-xyz/wallie-dev/pull/928))
- Invariant: After any sequence of lost, 5xx or unreadable answers, the snapshot form says the request is unconfirmed and offers to retry it under the same request id, until a receipt or an expired answer settles it.
- Root cause: boolean-hides-unknown-outcome
- Test: `src/features/factory-benchmarks/benchmark-comparison-exports.invariants.test.tsx`, “benchmark snapshot requests > say they are unconfirmed after a lost or unreadable answer, and offer to retry under the same id until a receipt or an expiry settles it”
  - With the bug back: `Counterexample: [[{"kind":"unconfirmed","reply":() => Response.json(body, { status })}]]`
- Note: Correction to the entry: the code before the fix already kept the request id after a lost answer, so no duplicate was created. What was wrong, and what the proofs restore, is that the button still offered a new creation and a 5xx was shown as a definite failure.

### 1c52a740-4: Trial transcript showed pages from another attempt

- Fix: [`1c52a740`](https://github.com/anantjain-xyz/wallie-dev/commit/1c52a740b0bb26af41f3e95450c08fc719e7bfd2) ([#928](https://github.com/anantjain-xyz/wallie-dev/pull/928))
- Invariant: For every inspected benchmark trial attempt and every attempt a fetched transcript page belongs to, the page's text is shown only if the attempts are equal; otherwise the transcript is reported unavailable.
- Root cause: missing-response-identity-check
- Test: `src/features/wallie/run-transcript-live.invariants.test.tsx`, “benchmark trial transcript > shows a fetched page only if it belongs to the inspected attempt, also after the source changed”
  - With the bug back: `Counterexample: [1,2,false]`
- Note: Covers paging back and the re-read after a 409.

### 1c52a740-5: Run inspector suggested retrying in an archived factory

- Fix: [`1c52a740`](https://github.com/anantjain-xyz/wallie-dev/commit/1c52a740b0bb26af41f3e95450c08fc719e7bfd2) ([#928](https://github.com/anantjain-xyz/wallie-dev/pull/928))
- Invariant: For every run status and recovery state, the recovery notice of a run in an archived factory contains no sentence that tells the reader to check, review, open, inspect or retry something.
- Root cause: missing-status-filter
- Test: `src/features/wallie/run-inspector-recovery.invariants.test.tsx`, “run page recovery notice > never tells the reader to act or retry when the factory is archived”
  - With the bug back: `Counterexample: [{"id":"9633f4f3-0000-4000-8000-000000000001","factoryId":"9633f4f3-0000-4000-8000-000000000001","sessionId":"9633f4f3-0000-4000-8000-000000000001","sessionNumber":42,"sessionTitle":"Harden the endpoint"…`
- Note: Covers the recovery notice (heading and description), which is what the fix changed.

### 1c52a740-7: Expired validation log was reported as withheld

- Fix: [`1c52a740`](https://github.com/anantjain-xyz/wallie-dev/commit/1c52a740b0bb26af41f3e95450c08fc719e7bfd2) ([#928](https://github.com/anantjain-xyz/wallie-dev/pull/928))
- Invariant: For every way a failed check's log can read, the evidence is expired exactly when retention removed the log before the read, withheld exactly when the log was redacted before it, and available otherwise, with a log that can't be read marked unavailable; evidence that the viewer may not open is not viewable, never withheld.
- Root cause: conflated-states
- Test: `src/features/factory-failures/failure-validation-data.invariants.test.ts`, “loadFailureValidation > reports an expired log as expired, a redacted one as withheld, and any other as neither”
  - With the bug back: `Counterexample: ["expired",{"fromLookup":1,"read":{"status":"available","bytes":Uint8Array.from([])}}]`
- Test: `src/features/factory-failures/failure-validation-data.invariants.test.ts`, “loadFailureValidation > reports evidence the viewer may not open as not viewable, never as withheld: with a log that is kept”
  - With the bug back: `AssertionError: expected { state: 'withheld', evidence: null } to deeply equal { state: 'not_viewable', …(1) }`
- Note: Two proofs, one per state that was shown as withheld. A log that is withheld during the read is covered when the bytes are read, missing or inaccessible. After an integrity mismatch or an unavailable store the code does not look again, so that log shows as unavailable; this is outside the invariant.

### 1c74104f-1: Theme toggle server snapshot assumed light

- Fix: [`1c74104f`](https://github.com/anantjain-xyz/wallie-dev/commit/1c74104ff1ff3896626cca2c0ec7e284379928ce) ([#276](https://github.com/anantjain-xyz/wallie-dev/pull/276))
- Invariant: For every saved setting, page attribute, system theme and blocked storage, the theme button is served with the same markup that names no theme and shows no picture, and it hydrates without errors to the setting in effect.
- Root cause: nondeterministic-render
- Test: `src/components/app-shell/theme-toggle.invariants.test.tsx`, “theme button > is served without naming a theme and hydrates cleanly to the saved one, whatever was saved”
  - With the bug back: `AssertionError: expected [ 'light', 'a picture' ] to deeply equal []`

### 1da08d00-1: Connector button promised to find projects but only checked access

- Fix: [`1da08d00`](https://github.com/anantjain-xyz/wallie-dev/commit/1da08d005c0ad3ac61571d2e6989da38488731ce) ([#1196](https://github.com/anantjain-xyz/wallie-dev/pull/1196))
- Invariant: For GitHub and Linear and every list of up to three installations, the setup button reads "Check ... access" exactly when no installation is connected, and "Find ..." otherwise.
- Root cause: label-action-mismatch
- Test: `src/features/factory-connectors/setup.invariants.test.tsx`, “ConnectorSetup > offers to check GitHub or Linear access exactly while no installation is connected, and to find resources otherwise”
  - With the bug back: `Counterexample: [{"provider":"github","installations":[],"selected":-1}]`

### 1da08d00-2: Connector sections drew two divider lines

- Fix: [`1da08d00`](https://github.com/anantjain-xyz/wallie-dev/commit/1da08d005c0ad3ac61571d2e6989da38488731ce) ([#1196](https://github.com/anantjain-xyz/wallie-dev/pull/1196))
- Invariant: For every connection status and mapping state of the GitHub, Linear and Slack connector panels, exactly one line is drawn above each section; and the confirmed access label never shares a line box with the button after it.
- Root cause: duplicate-border-owner
- Test: `src/features/factory-connectors/resources.invariants.test.tsx`, “ConnectorResources > draws exactly one line above each github setup section, for every connection and mapping state”
  - With the bug back: `AssertionError: expected [ 2 ] to deeply equal [ 1 ]`
- Test: `src/features/factory-connectors/resources.invariants.test.tsx`, “ConnectorResources > draws exactly one line above each linear setup section, for every connection and mapping state”
  - With the bug back: `AssertionError: expected [ 2 ] to deeply equal [ 1 ]`
- Test: `src/features/factory-connectors/setup.invariants.test.tsx`, “ConnectorSetup > keeps the confirmed access label on its own line, apart from the button that follows it”
  - With the bug back: `Counterexample: [{"shown":{"provider":"github","installations":[],"selected":-1},"tenant":0}]`
- Note: A second proven test in setup.invariants.test.tsx covers the access label. The Slack case has no proof of its own, because its first section never had a border.

### 1dbf9c7b-1: Relative times caused hydration mismatches

- Fix: [`1dbf9c7b`](https://github.com/anantjain-xyz/wallie-dev/commit/1dbf9c7b90f4e9d7e12f26dc01121b1945844108) ([#263](https://github.com/anantjain-xyz/wallie-dev/pull/263))
- Invariant: For every timestamp, display variant, pair of server and browser clocks and pair of machine time zones, hydrating a TimeDisplay produces no text or attribute mismatch with the server HTML.
- Root cause: nondeterministic-render
- Test: `src/components/shared/time-display.invariants.test.tsx`, “TimeDisplay > renders first in the browser exactly what the server sent, whatever either machine's clock and time zone”
  - With the bug back: `Counterexample: [{"active":false,"absoluteStyle":"full","endAge":null,"variant":"relative"},1577836800000,0,60000,["America/Los_Angeles","UTC"]]`

### 1dbf9c7b-2: Relative time labels never updated

- Fix: [`1dbf9c7b`](https://github.com/anantjain-xyz/wallie-dev/commit/1dbf9c7b90f4e9d7e12f26dc01121b1945844108) ([#263](https://github.com/anantjain-xyz/wallie-dev/pull/263))
- Invariant: For every timestamp and every sequence of waits, a mounted relative TimeDisplay shows the label that belongs to the current moment, and unmounting leaves no timer.
- Root cause: stale-derived-time
- Test: `src/components/shared/time-display.invariants.test.tsx`, “TimeDisplay > shows the relative label of the current moment for as long as it stays on the page”
  - With the bug back: `Counterexample: [1577836800000,60000,[59999]]`

### 1dc0e119-3: Context, memory and access actions reported success without checking the receipt

- Fix: [`1dc0e119`](https://github.com/anantjain-xyz/wallie-dev/commit/1dc0e1198e93b7922a2dbc2f0ec53f0c336a4919) ([#931](https://github.com/anantjain-xyz/wallie-dev/pull/931))
- Invariant: For each of eight Context and Memory actions, success is claimed only for a successful answer with that record's receipt (a removal must also be marked deleted, an edit or import must name its pending revision), and every lost, 5xx, unreadable or mismatched answer is reported as unconfirmed, with a removal or forget dialog still open; revoking a grant closes only for the same grant at version + 1 with a revocation time, and creating a principal or approving a grant succeeds only for an answer that names the new record.
- Root cause: unverified-success
- Test: `src/features/factory-content/content-actions.receipts.invariants.test.tsx`, “Context and Memory receipts > claims success for removing a source only when the answer names that record's change, and says every lost, failed, unreadable or mismatched answer could not be confirmed”
  - With the bug back: `Counterexample: [{"answer":null,"proven":false}]`
- Test: `src/features/factory-content/content-actions.receipts.invariants.test.tsx`, “Context and Memory receipts > claims success for forgetting a note only when the answer names that record's change, and says every lost, failed, unreadable or mismatched answer could not be confirmed”
  - With the bug back: `Counterexample: [{"answer":{"body":"{\"memory\":{\"id\":\"00000000-0000-4000-8000-000000000000\"}}","status":200},"proven":false}]`
- Test: `src/features/factory-content/content-actions.receipts.invariants.test.tsx`, “Context and Memory receipts > claims success for approving a note only when the answer names that record's change, and says every lost, failed, unreadable or mismatched answer could not be confirmed”
  - With the bug back: `Counterexample: [{"answer":{"body":"{}","status":200},"proven":false}]`
- Test: `src/features/factory-content/content-actions.receipts.invariants.test.tsx`, “Context and Memory receipts > claims success for rejecting a note only when the answer names that record's change, and says every lost, failed, unreadable or mismatched answer could not be confirmed”
  - With the bug back: `Counterexample: [{"answer":{"body":"{\"memory\":{\"id\":\"00000000-0000-4000-8000-000000000000\"}}","status":200},"proven":false}]`
- Test: `src/features/factory-content/content-actions.receipts.invariants.test.tsx`, “Context and Memory receipts > claims success for syncing a source only when the answer names that record's change, and says every lost, failed, unreadable or mismatched answer could not be confirmed”
  - With the bug back: `Counterexample: [{"answer":{"body":"{\"source\":{\"status\":\"synced\",\"id\":\"00000000-0000-4000-8000-000000000000\"}}","status":200},"proven":false}]`
- Test: `src/features/factory-content/content-actions.receipts.invariants.test.tsx`, “Context and Memory receipts > claims success for adding a source only when the answer names that record's change, and says every lost, failed, unreadable or mismatched answer could not be confirmed”
  - With the bug back: `Counterexample: [{"answer":{"body":"{}","status":200},"proven":false}]`
- Test: `src/features/factory-content/content-actions.receipts.invariants.test.tsx`, “Context and Memory receipts > claims success for importing a note only when the answer names that record's change, and says every lost, failed, unreadable or mismatched answer could not be confirmed”
  - With the bug back: `Counterexample: [{"answer":{"body":"{\"memory\":{\"pending_revision_id\":\"58200000-0000-4000-8000-000000000004\",\"id\":\"not an id \"}}","status":200},"proven":false}]`
- Test: `src/features/factory-content/content-actions.receipts.invariants.test.tsx`, “Context and Memory receipts > claims success for editing a note only when the answer names that record's change, and says every lost, failed, unreadable or mismatched answer could not be confirmed”
  - With the bug back: `Counterexample: [{"answer":{"body":"{\"memory\":{\"pending_revision_id\":\"58200000-0000-4000-8000-000000000004\",\"id\":\"00000000-0000-4000-8000-000000000000\"}}","status":200},"proven":false}]`
- Test: `src/features/factory-governance/governance-actions.receipts.invariants.test.tsx`, “RevokeGrant > closes only for a receipt of the same grant at the next version with a revocation time”
  - With the bug back: `Counterexample: [1,{"id":"60900000-0000-4000-8000-000000000004","revoked_at":"2026-11-26T00:00:00Z","step":1}]`
- Test: `src/features/factory-governance/governance-actions.receipts.invariants.test.tsx`, “RevokeGrant > reports the revocation as unconfirmed for every lost, failed or unreadable answer”
  - With the bug back: `Counterexample: [[4,null]]`
- Test: `src/features/factory-governance/governance-actions.receipts.invariants.test.tsx`, “CreateServicePrincipal and ApproveGrant > opens the new service principal only when the answer names it, and says every lost, failed, unreadable or nameless answer could not be confirmed”
  - With the bug back: `Counterexample: [{"body":"{\"principal\":{\"id\":\"not an id \"}}","status":200}]`
- Test: `src/features/factory-governance/governance-actions.receipts.invariants.test.tsx`, “CreateServicePrincipal and ApproveGrant > announces an approved grant only when the answer names it, and says every lost, failed, unreadable or nameless answer could not be confirmed”
  - With the bug back: `Counterexample: [{"body":"{\"grant\":{\"id\":\"not an id \"}}","status":200}]`
- Note: The generic claim "every action checks the next version" is not true at HEAD: only grant revocation has a version in its receipt, so the invariant is stated per action. Commands that create a record can only check that some record is named. The machine-token, OAuth and event-subscription panels were read: they check a boolean or a secret, the only receipt their routes send.

### 1dc0e119-4: Automation publish accepted a receipt for another revision

- Fix: [`1dc0e119`](https://github.com/anantjain-xyz/wallie-dev/commit/1dc0e1198e93b7922a2dbc2f0ec53f0c336a4919) ([#931](https://github.com/anantjain-xyz/wallie-dev/pull/931))
- Invariant: For every combination of automation id, revision id, published revision id and draft revision id in a publish receipt, the editor says that the draft was published exactly when the receipt names this automation and has this draft both as its revision and as the published one; otherwise it says that the update could not be confirmed.
- Root cause: unvalidated-write-receipt
- Test: `src/features/factory-automations/automation-editor.invariants.test.tsx`, “calls a draft published only when the receipt names this automation and this draft, both as its revision and as the published one”
  - With the bug back: `AssertionError: expected [ …(4) ] to deeply equal []`

### 1dc0e119-5: Failed older-deliveries page went back to the newest page

- Fix: [`1dc0e119`](https://github.com/anantjain-xyz/wallie-dev/commit/1dc0e1198e93b7922a2dbc2f0ec53f0c336a4919) ([#931](https://github.com/anantjain-xyz/wallie-dev/pull/931))
- Invariant: After any sequence of older, newest and reload requests, each of which can succeed or fail, reloading event deliveries asks for the same page as the last request, and so does every reload within the sequence.
- Root cause: pagination-state-lost-on-error
- Test: `src/features/factory-governance/governance-event-subscriptions.invariants.test.tsx`, “GovernanceEventSubscriptions > reloads the delivery page last asked for, whether that request failed or succeeded”
  - With the bug back: `Counterexample: [[{"go":"older","answer":"unavailable"}]]`

### 1dc0e119-6: Context page paging links dropped the other list's position

- Fix: [`1dc0e119`](https://github.com/anantjain-xyz/wallie-dev/commit/1dc0e1198e93b7922a2dbc2f0ec53f0c336a4919) ([#931](https://github.com/anantjain-xyz/wallie-dev/pull/931))
- Invariant: For every factory and pair of list positions, the links that page the repository choices keep the sources position, and "Back to first page" on an empty sources page keeps the repository position.
- Root cause: navigation-state-lost
- Test: `src/features/factory-content/context-page-view.invariants.test.tsx`, “Context paging > keeps the factory and the sources page on every link that pages the repository choices”
  - With the bug back: `Counterexample: ["00000000-0000-1000-8000-000000000000",{"after":"00000000-0000-1000-8000-000000000000","grantAfter":"00000000-0000-1000-8000-000000000000","repoAfter":"00000000-0000-1000-8000-000000000000"},"00000000-0…`
- Test: `src/features/factory-content/context-page-view.invariants.test.tsx`, “Context paging > leads from every empty sources page back to the first one, keeping the factory and the repository choices”
  - With the bug back: `Counterexample: ["00000000-0000-1000-8000-000000000000",{"after":"00000000-0000-1000-8000-000000000000"},false]`
- Note: The entry says every paging link was built from the full query. The diff fixed two: "Back to first repository choices" and the missing way back from an empty sources page. "More repositories" was already right. "More sources" was not fixed and still drops the repository position at HEAD, so the invariant names the covered links and the rest is in elsewhere.

### 2343fa71-1: New session offered repositories of other factories and suspended installations

- Fix: [`2343fa71`](https://github.com/anantjain-xyz/wallie-dev/commit/2343fa717007146d189d9f60fb96a8e10c684e9b) ([#880](https://github.com/anantjain-xyz/wallie-dev/pull/880))
- Invariant: The repository options for a new session are exactly the chosen factory's unarchived repositories whose GitHub installation is not suspended.
- Root cause: missing-factory-scope
- Test: `src/features/sessions/repository-options.invariants.test.ts`, “loadSessionRepositoryOptionsWithPrimary > offers exactly the chosen factory's unarchived repositories whose GitHub installation is not suspended”
  - With the bug back: `Counterexample: [[{"factory_id":"factory-1","github_installations":{"suspended":false,"workspace_id":"workspace-1"},"is_archived":false,"workspace_id":"workspace-1","workspace_repository_profiles":[],"full_name":"acme/r…`
- Note: A small in-memory PostgREST applies the filters the real loader sends, including inner-join embedding. Three proofs: factory filter, suspended filter, inner join.

### 23ac211f-1: Scrollable regions were unreachable by keyboard and unnamed

- Fix: [`23ac211f`](https://github.com/anantjain-xyz/wallie-dev/commit/23ac211fea42e0292f8531710b0394358ca59e9a) ([#285](https://github.com/anantjain-xyz/wallie-dev/pull/285))
- Invariant: Every element that scrolls in rendered artifact or conversation Markdown, and every element that scrolls the lanes of the pipeline board on any screen, is keyboard focusable and has a role and an accessible name.
- Root cause: unfocusable-scroll-region
- Test: `src/components/shared/markdown-content.invariants.test.tsx`, “renderMarkdown > lets a keyboard reach every scrolling part of an artifact or conversation, and names it”
  - With the bug back: `Counterexample: ["'''\n'''","| a |\n| --- |",[],false,280]`
- Test: `src/features/pipeline/pipeline-page-client.scroll-region.invariants.test.tsx`, “pipeline board > lets a keyboard scroll the lanes, and names what scrolls them, on every screen where the board has its own scrollbars”
  - With the bug back: `Counterexample: [[1,0],[{"height":320,"width":280},{"height":320,"width":280},{"height":320,"width":280},{"height":320,"width":280},{"height":320,"width":280},{"height":320,"width":280},{"height":320,"width":280},{"heig…`
- Note: The third element the fix named, the session inspector's "Run input" pre, was removed in 785dc659 (#451) and nothing at HEAD renders it. Other scrolling blocks without a name are listed under elsewhere.

### 23ac211f-2: Settings nested a second main landmark

- Fix: [`23ac211f`](https://github.com/anantjain-xyz/wallie-dev/commit/23ac211fea42e0292f8531710b0394358ca59e9a) ([#285](https://github.com/anantjain-xyz/wallie-dev/pull/285))
- Invariant: Among all modules loaded by routes inside the application shell, only the shell header writes a main landmark, and it writes one.
- Root cause: duplicate-landmark
- Test: `src/components/app-shell/shell-header.landmark.invariants.test.ts`, “main landmark in the application shell > is written once, by the shell, and by no module that a route inside the shell loads”
  - With the bug back: `AssertionError: expected [ [ …(2) ], [ …(2) ] ] to deeply equal [ [ …(2) ] ]`

### 23ac211f-4: Long stage names overflowed the stage timeline

- Fix: [`23ac211f`](https://github.com/anantjain-xyz/wallie-dev/commit/23ac211fea42e0292f8531710b0394358ca59e9a) ([#285](https://github.com/anantjain-xyz/wallie-dev/pull/285))
- Invariant: For every stage name, archived state and tested width, the stage chip has a maximum width under 20rem and its label may break anywhere.
- Root cause: unbounded-text-overflow
- Test: `src/features/sessions/detail/stage-timeline.invariants.test.tsx`, “stage timeline chip invariants > bounds every stage chip's width and lets its name break anywhere, however long the name”
  - With the bug back: `Counterexample: [[" "],false,20]`

### 249ab0f3-1: Copy named Vercel Sandbox when no provider was chosen

- Fix: [`249ab0f3`](https://github.com/anantjain-xyz/wallie-dev/commit/249ab0f372d35645af04cea6d7ba22403407442c) ([#301](https://github.com/anantjain-xyz/wallie-dev/pull/301))
- Invariant: In every state where the Codex panel blocks ChatGPT sign-in (no workspace, no ready sandbox, sandbox status unknown, with or without a link to the sandbox step), its text names no sandbox provider.
- Root cause: hardcoded-provider-assumption
- Test: `src/features/settings/codex-connection-panel.invariants.test.tsx`, “Codex access panel > names no single sandbox provider in any state where ChatGPT sign-in is blocked”
  - With the bug back: `AssertionError: expected [ …(10) ] to deeply equal []`
- Note: Of the other four places the fix changed, the runtime step and integration islands no longer pass a label, settings-page-client.tsx is deleted, and verify-setup-section.tsx has no fallback label: it names only the provider a check ran on.

### 24fb89b6-1: Changes requested status filter label was cut off

- Fix: [`24fb89b6`](https://github.com/anantjain-xyz/wallie-dev/commit/24fb89b62e71d353ea34d2a8aaa4023dcaa74402) ([#1189](https://github.com/anantjain-xyz/wallie-dev/pull/1189))
- Invariant: At every width that shows them, the Sessions status trigger has room for the longest status label, and the Sessions and Board status menus take the width of their content rather than of the trigger.
- Root cause: fixed-width-clips-content
- Test: `src/features/pipeline/pipeline-page-client.status-filter.invariants.test.tsx`, “Board status filter > sizes its menu to the longest status label, never to the trigger, at every width that shows a menu”
  - With the bug back: `AssertionError: menu width at 40rem: expected undefined to be 'max-content' // Object.is equality`
- Test: `src/features/sessions/list/sessions-command-bar.invariants.test.tsx`, “sessions command bar layout > gives the status filter's trigger and menu room for the longest status label at every width that shows them”
  - With the bug back: `AssertionError: trigger room for "Changes requested or stopped" at 40rem: expected 6.625 to be greater than or equal to 12.25`
- Note: Compiled declarations with an estimate of half an em per character; real text measurement stays in e2e/status-filter-label-fit.spec.ts. Separate proofs for the trigger's two caps, the Sessions menu and the Board menu (pipeline-page-client.status-filter.invariants.test.tsx).

### 251d42b7-1: Codex sign-in test timed out while its dynamic import was being transformed

- Fix: [`251d42b7`](https://github.com/anantjain-xyz/wallie-dev/commit/251d42b76b7b880ed526f94ff9a8cd369b73427a) ([#1272](https://github.com/anantjain-xyz/wallie-dev/pull/1272))
- Invariant: In every onboarding test, a findBy or waitFor that names text only a code-split module (one an app module loads with import()) contains either comes after that module's import in the test file or sets its own timeout.
- Root cause: test-waits-on-cold-import
- Test: `src/lib/verification/code-split-test-waits.invariants.test.ts`, “onboarding tests > load a code-split component before they wait for text only it renders, or set that wait's own timeout”
  - With the bug back: `AssertionError: expected [ { line: 26, safe: false, …(1) } ] to deeply equal []`
- Note: The race itself needs a loaded machine, so the test checks the rule instead: it builds the module graph of all onboarding tests, step loaders included, and classifies every such wait; a findBy whose text cannot be read from the call fails the scan. Limited to src/features/onboarding because other directories break the rule today (see elsewhere).

### 259681fe-1: Submitting with Enter skipped Linear URL validation

- Fix: [`259681fe`](https://github.com/anantjain-xyz/wallie-dev/commit/259681fe0adf962b5f3b9094a3d8c969f196b3a2) ([#239](https://github.com/anantjain-xyz/wallie-dev/pull/239))
- Invariant: For every prompt, every sequence of values typed in the Linear field, blurred or not, and every way of submitting (Ctrl+Enter, Meta+Enter, Start session, form submit), a create request is sent iff the prompt or the current Linear value is non-blank and that value is blank or a Linear issue link.
- Root cause: stale-validation-state
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > sends a request, by shortcut, button or form submit, exactly when it has a prompt or a Linear issue link and the Linear field, blurred or not, holds nothing but an issue link”
  - With the bug back: `Counterexample: [[],{"blur":false,"link":{"ok":true,"value":""},"submit":"button","text":"aaa"},"aaa","https://example.com/acme/issue/WAL-1/aaa","","https://linear.app/acme/issue/WAL-1/aaa"]`

### 25b8f730-1: Workflow edits were discarded by navigation or reload without warning

- Fix: [`25b8f730`](https://github.com/anantjain-xyz/wallie-dev/commit/25b8f73015decd81f28e88ee97ae7a3950e861cd) ([#818](https://github.com/anantjain-xyz/wallie-dev/pull/818))
- Invariant: For every sequence of edits to a step ID, a number field or the grant choice, closing the tab, following an in-app link, going back in the app and loading the latest draft ask for confirmation exactly while the graph differs from the saved draft; for every sequence of template role picks and clears, closing the tab, following a link and going back ask exactly while a role is chosen.
- Root cause: unsaved-changes-unguarded
- Test: `src/features/factory-workflows/workflow-editor.invariants.test.tsx`, “leaving the workflow editor > asks before leaving or reloading exactly while the graph differs from the saved draft, so undoing an edit clears it”
  - With the bug back: `Counterexample: [[{"field":0,"value":1}],false]`
- Test: `src/features/factory-workflows/workflow-editor.invariants.test.tsx`, “leaving the workflow editor > asks before leaving exactly while a template role is chosen but not applied”
  - With the bug back: `Counterexample: [[[0,true]]]`

### 25b8f730-3: Diagnostics for indexed fields were not attached to any control

- Fix: [`25b8f730`](https://github.com/anantjain-xyz/wallie-dev/commit/25b8f73015decd81f28e88ee97ae7a3950e861cd) ([#818](https://github.com/anantjain-xyz/wallie-dev/pull/818))
- Invariant: For every schema diagnostic inside an approver, eligible-rule, allowed-destination or branch-output list, or inside a fallback, profile or writer-grant reference, the control that owns that list or reference has the id workflowFieldId gives, is marked invalid and shows every distinct message.
- Root cause: path-mismatch
- Test: `src/features/factory-workflows/editor-fields.invariants.test.tsx`, “workflow diagnostics > shows every distinct problem inside a list or a reference on the control that owns it, whatever the item's index”
  - With the bug back: `Counterexample: [{"approvers":["00000001-0000-4000-8000-000000000001"],"rules":["ok"],"allowed":["ok"],"branches":["ok"],"foreman":{"definitionRevisionId":"00000001-0000-4000-8000-000000000001","definitionDigest":"aaaaa…`

### 25b8f730-5: Unconnected steps were offered as route and loop destinations

- Fix: [`25b8f730`](https://github.com/anantjain-xyz/wallie-dev/commit/25b8f73015decd81f28e88ee97ae7a3950e861cd) ([#818](https://github.com/anantjain-xyz/wallie-dev/pull/818))
- Invariant: For every graph and Route step, the offered allowed destinations are exactly the other steps its own Route or Loop transitions reach, except its fallback, and the offered fallbacks are exactly its Route targets that are not already allowed.
- Root cause: invalid-option-offered
- Test: `src/features/factory-workflows/editor-fields.invariants.test.tsx`, “route destination pickers > offers as allowed exactly the other targets of the step's own Route or Loop transitions that are not its fallback, and as fallback exactly its Route targets that are not allowed”
  - With the bug back: `Counterexample: [[],[],"a"]`

### 26a1339d-1: Inbox reported every hidden state as an access failure

- Fix: [`26a1339d`](https://github.com/anantjain-xyz/wallie-dev/commit/26a1339d77c9b8621b0886e118a72d97ebf5c867) ([#747](https://github.com/anantjain-xyz/wallie-dev/pull/747))
- Invariant: For every sequence of Inbox reads and connectivity changes, the message shown while rows are hidden names the latest cause: checking while a read is pending or was cut off, offline while the browser is offline, unavailable only after 401, 403 or 404 or when the server rendered the page without an Inbox it may show, and a failed read otherwise; a 404 that names the factory says the factory is unavailable.
- Root cause: conflated-error-states
- Test: `src/features/factory-inbox/inbox-page.invariants.test.tsx`, “inbox page invariants > names the latest cause whenever a read, a signal or going offline hides the rows: checking, offline, access refused only on 401, 403 or 404, otherwise a failed read”
  - With the bug back: `Counterexample: [false,false,[{"elapsed":30000,"type":"focus"}]]`
- Note: A small reference model predicts the one state on screen after every step, including going offline (with or without the event) or timing out during a read.

### 26a1339d-2: Inbox mounted offline kept protected rows visible

- Fix: [`26a1339d`](https://github.com/anantjain-xyz/wallie-dev/commit/26a1339d77c9b8621b0886e118a72d97ebf5c867) ([#747](https://github.com/anantjain-xyz/wallie-dev/pull/747))
- Invariant: For every way the browser can be offline (before mount, with an offline event, without one), no Inbox row or count is shown from mount, from the event, or from the first focus or tab switch.
- Root cause: event-only-state-sync
- Test: `src/features/factory-inbox/inbox-page.invariants.test.tsx`, “inbox page invariants > shows no row or count from mount, from the offline event, or from the first focus or tab switch while the browser is offline”
  - With the bug back: `Counterexample: ["before mount",0,["focus"]]`
- Note: Generated drop kind, elapsed time and signal sequence. Between a silent drop and the next signal the page cannot know, so the invariant starts at that signal.

### 273be85c-1: Onboarding dropped unsaved step edits on navigation

- Fix: [`273be85c`](https://github.com/anantjain-xyz/wallie-dev/commit/273be85c64efba07b84e0330ace4c20b6e2ed354) ([#838](https://github.com/anantjain-xyz/wallie-dev/pull/838))
- Invariant: For Back, Skip, Continue, Exit setup, the step list, a link inside the step, the Linear pointer, Review verification, Back to sessions, browser Back and closing the tab: a step that reports unsaved edits is left only after confirmation (a Continue that first saves the edits is not covered) and a step that reports a save in progress is not left. The pipeline, Linear, sandbox (E2B, Daytona) and agent-limit fields report their edits.
- Root cause: unsaved-changes-unguarded
- Test: `src/features/onboarding/onboarding-page-client.invariants.test.tsx`, “OnboardingPageClient > every way out of a setup step asks before discarding unsaved edits, waits for a save in progress and otherwise leaves at once”
  - With the bug back: `AssertionError: a link inside the step (in_progress, edited): expected { asked: false, left: true } to deeply equal { asked: true, left: false }`
- Test: `src/features/onboarding/onboarding-page-client.steps.invariants.test.tsx`, “OnboardingPageClient with the shipped steps > text typed on the pipeline step into any field of the pipeline editor is kept until the person confirms leaving, and undoing it frees the step”
  - With the bug back: `Counterexample: [0,20,"e2b","Exit setup"]`
- Test: `src/features/onboarding/onboarding-page-client.steps.invariants.test.tsx`, “OnboardingPageClient with the shipped steps > text typed on the linear step into any field of the Linear key is kept until the person confirms leaving, and undoing it frees the step”
  - With the bug back: `Counterexample: [0,20,"e2b","Exit setup"]`
- Test: `src/features/onboarding/onboarding-page-client.steps.invariants.test.tsx`, “OnboardingPageClient with the shipped steps > text typed on the sandbox step into any field of the E2B or Daytona connection is kept until the person confirms leaving, and undoing it frees the step”
  - With the bug back: `Counterexample: [0,20,"e2b","Exit setup"]`
- Test: `src/features/onboarding/onboarding-page-client.steps.invariants.test.tsx`, “OnboardingPageClient with the shipped steps > text typed on the runtime step into any field of the agent limits is kept until the person confirms leaving, and undoing it frees the step”
  - With the bug back: `Counterexample: [0,20,"e2b","Exit setup"]`

### 273be85c-2: Finishing onboarding left setup on the Back stack

- Fix: [`273be85c`](https://github.com/anantjain-xyz/wallie-dev/commit/273be85c64efba07b84e0330ace4c20b6e2ed354) ([#838](https://github.com/anantjain-xyz/wallie-dev/pull/838))
- Invariant: For every workspace, finishing setup from the Verify step, first time or again, replaces the wizard entry in the browser history with a page of that workspace.
- Root cause: history-entry-left-behind
- Test: `src/features/onboarding/onboarding-page-client.invariants.test.tsx`, “OnboardingPageClient > finishing setup, for the first time or again, replaces the wizard in the browser history”
  - With the bug back: `Counterexample: ["a",null]`

### 273be85c-3: A Linear route to a deleted stage was shown as valid

- Fix: [`273be85c`](https://github.com/anantjain-xyz/wallie-dev/commit/273be85c64efba07b84e0330ace4c20b6e2ed354) ([#838](https://github.com/anantjain-xyz/wallie-dev/pull/838))
- Invariant: For every published pipeline and every saved rework or landing stage, a factory's stage routing select shows "Saved stage unavailable" exactly when no current stage has the saved ID or the saved slug, and the matching stage's name otherwise.
- Root cause: dangling-reference-hidden
- Test: `src/features/settings/factory-linear-stage-routing.invariants.test.tsx`, “factory Linear stage routing > marks a saved rework or landing stage unavailable exactly when no current stage has its ID or slug, and shows the stage's name otherwise”
  - With the bug back: `Counterexample: [["plan"],{"slug":"build","id":"current","oldSlug":false},null,false]`
- Note: Stage routing moved from linear-routing-editor.tsx to factory-linear-stage-routing.tsx in 82ce01729 (#1213); the workspace editor no longer names stages.

### 288249f3-1: Saved sandbox credentials look absent

- Fix: [`288249f3`](https://github.com/anantjain-xyz/wallie-dev/commit/288249f3105c4e4c4821b21d2d2f2d130cf53920) ([#375](https://github.com/anantjain-xyz/wallie-dev/pull/375))
- Invariant: For every set of saved connections and every selected provider, a configured provider shows a masked summary and no secret input until Replace is pressed; an unconfigured one shows its form.
- Root cause: missing-saved-state
- Test: `src/features/settings/sandbox-provider-section.invariants.test.tsx`, “sandbox provider panel > shows every saved connection as a masked summary, with a secret input only after Replace”
  - With the bug back: `Counterexample: [{"active":"daytona","statuses":{"daytona":"absent","e2b":"connected","vercel":"connected"}},false]`

### 28c065d0-1: Add comment button slid from under the pointer when pressed

- Fix: [`28c065d0`](https://github.com/anantjain-xyz/wallie-dev/commit/28c065d0b0a595a3e2e4b7626407192048c1ff70) ([#1093](https://github.com/anantjain-xyz/wallie-dev/pull/1093))
- Invariant: No class that a stylesheet moves with `transform` is used on a button, so the pressed-button transform never replaces a position.
- Root cause: css-property-overridden-by-shared-state-style
- Test: `src/app/globals.button-transform.invariants.test.ts`, “the pressed-button transform > has no other transform to replace: no class that a stylesheet moves with `transform` is on a button”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: Scans every stylesheet, CSS module and .ts/.tsx file in src with the TypeScript parser; the pressed state itself needs a browser. A transformed class outside a className, a computed CSS-module lookup, a transform rule without a class and an unlisted component all fail the scan.

### 2b8bb49b-1: Review history showed blank or raw metadata

- Fix: [`2b8bb49b`](https://github.com/anantjain-xyz/wallie-dev/commit/2b8bb49b8757a7775e7e04396e52fe54cd668a09) ([#620](https://github.com/anantjain-xyz/wallie-dev/pull/620))
- Invariant: For every combination of present, null and empty model provider, model name, attempt and reviewer, and every valid, missing or invalid time, the feedback row, run identity and submitted-by line show the known values or "Model unavailable", "unknown", "Unknown reviewer" and "Unknown time", with no empty part between separators and no raw timestamp.
- Root cause: missing-null-fallback
- Test: `src/features/sessions/review/revision-review-panel.invariants.test.tsx`, “revision review metadata > names the run's model, the reviewer and the time, or says that each is unknown, for every missing or invalid value”
  - With the bug back: `Counterexample: [{"model_provider":null,"model_name":"gpt-5.5","attempt_count":null},{"actor_label":"Reviewer A","created_at":null}]`

### 2d8f24a2-1: Sandbox capability check shows only a date

- Fix: [`2d8f24a2`](https://github.com/anantjain-xyz/wallie-dev/commit/2d8f24a2a728a93883d0c511e08dc4afa4a48bdb) ([#964](https://github.com/anantjain-xyz/wallie-dev/pull/964))
- Invariant: For every two checks at least a minute apart, on the same day or not, the sandbox check section shows different text.
- Root cause: precision-lost-in-display
- Test: `src/features/settings/sandbox-capability-section.settings.invariants.test.tsx`, “sandbox check results > shows different times for any two checks at least a minute apart, on the same day or not”
  - With the bug back: `Counterexample: [0,1,0]`

### 2d983439-1: Publication token request threw on Cloudflare before it was sent

- Fix: [`2d983439`](https://github.com/anantjain-xyz/wallie-dev/commit/2d983439874ab461159d25a21ff603deca50b069) ([#1035](https://github.com/anantjain-xyz/wallie-dev/pull/1035))
- Invariant: On workerd, for every purpose, every generated body token and every status from 200 to 599 that can carry a body, with or without a signal, exactly one fetch is made for the token, unfollowed when a signal is given, and a token is returned only for a 2xx response that has a nonempty one.
- Root cause: runtime-unsupported-api-option
- Test: `cloudflare/tests/github-token.invariants.test.ts`, “sends every token request on workerd and returns a token only for a success response that has one”
  - With the bug back: `Counterexample: [200,"_",true,"checkout"]`
- Note: Runs in the workerd pool, where building the Request rejects redirect: "error" as in production.

### 2d9c33d4-1: Approval-review realtime channel joined without auth or recovery

- Fix: [`2d9c33d4`](https://github.com/anantjain-xyz/wallie-dev/commit/2d9c33d4a811a2ba79331d28bac5011b2e0049bb) ([#590](https://github.com/anantjain-xyz/wallie-dev/pull/590))
- Invariant: For every run of failed session lookups and every sequence of channel errors, timeouts and closes, the approval-review channel of useApprovalReview is joined only with the signed-in reviewer's token set, and each terminal status is followed by a new join and a fresh read of the review.
- Root cause: realtime-subscribe-without-auth-or-recovery
- Test: `src/features/sessions/detail/use-approval-review.invariants.test.ts`, “useApprovalReview realtime channel > joins the approval-review channel only with the signed-in reviewer's token set, and does join after any run of failed session lookups”
  - With the bug back: `Counterexample: [[]]`
- Test: `src/features/sessions/detail/use-approval-review.invariants.test.ts`, “useApprovalReview realtime channel > rejoins the approval-review channel and reads the review again after every channel error, timeout or close, however many follow each other”
  - With the bug back: `Counterexample: [[{"joinedFirst":false,"status":"CHANNEL_ERROR"}]]`

### 2de69ba4-1: The onboarding stage editor could not be left without saving

- Fix: [`2de69ba4`](https://github.com/anantjain-xyz/wallie-dev/commit/2de69ba467bddd7360729db7facc96d379f99fce) ([#1258](https://github.com/anantjain-xyz/wallie-dev/pull/1258))
- Invariant: For every sequence of edits in the onboarding stage editor, Cancel is available once there is an edit or a summary to return to; after any discard is confirmed the saved pipeline is shown again and the reported draft is clean, and an editor opened from the summary closes with focus on the button that opened it.
- Root cause: dead-end-ui-state
- Test: `src/features/onboarding/onboarding-pipeline-editor.invariants.test.tsx`, “OnboardingPipelineEditor > a stage editor opened from the summary can always be cancelled: the saved stages return, the draft is clean and focus goes back to the button that opened it”
  - With the bug back: `Counterexample: [false,1,[]]`
- Test: `src/features/onboarding/onboarding-pipeline-editor.invariants.test.tsx`, “OnboardingPipelineEditor > in a stage editor with no summary to return to, cancelling unsaved edits restores every saved field and leaves a clean draft”
  - With the bug back: `Counterexample: [1,[]]`

### 2f9e0d55-1: Reviewer capabilities read failure hid the approve button

- Fix: [`2f9e0d55`](https://github.com/anantjain-xyz/wallie-dev/commit/2f9e0d555b8392220abd5067e38babb524dc9fb1) ([#1172](https://github.com/anantjain-xyz/wallie-dev/pull/1172))
- Invariant: For every viewer, stage and read error, a failed read of the viewer's membership or of the session rejects with that error instead of answering, and with both reads working canApprove is exactly the stage's approver rule.
- Root cause: ignored-supabase-error
- Test: `src/features/sessions/detail/review-capabilities.invariants.test.ts`, “review capabilities > never answers when the viewer's membership or the session could not be read, and otherwise grants approval exactly to the stage's approvers”
  - With the bug back: `Counterexample: [{"anyoneCanApprove":false,"factoryRole":"manager","found":{"member":false,"session":false},"listed":"nobody","role":"owner","runStatus":"error","rows":{"agent_runs":{"created_at":"2026-12-01T00:00:00.00…`

### 2f9e0d55-2: Retained content access read failure looked like no access

- Fix: [`2f9e0d55`](https://github.com/anantjain-xyz/wallie-dev/commit/2f9e0d555b8392220abd5067e38babb524dc9fb1) ([#1172](https://github.com/anantjain-xyz/wallie-dev/pull/1172))
- Invariant: For every non-administrator member and read error, canManageSessionRetainedContent rejects with the error when the factory role cannot be read, and with a working read it is true exactly for workspace owners, admins and factory managers.
- Root cause: ignored-supabase-error
- Test: `src/features/sessions/detail/review-capabilities.invariants.test.ts`, “retained content access > never answers for a member whose factory role could not be read, and otherwise admits workspace administrators and factory managers only”
  - With the bug back: `Counterexample: [{"anyoneCanApprove":false,"factoryRole":"manager","found":{"member":false,"session":false},"listed":"nobody","role":"owner","runStatus":"error","rows":{"agent_runs":{"created_at":"2026-12-01T00:00:00.00…`

### 2f9e0d55-6: Node and Cloudflare workers disagreed on WORKER_MAX_CONCURRENT_JOBS

- Fix: [`2f9e0d55`](https://github.com/anantjain-xyz/wallie-dev/commit/2f9e0d555b8392220abd5067e38babb524dc9fb1) ([#1172](https://github.com/anantjain-xyz/wallie-dev/pull/1172))
- Invariant: For every value of WORKER_MAX_CONCURRENT_JOBS, the Node and the Cloudflare environment schemas both refuse it or both return the same number.
- Root cause: duplicated-validation-drift
- Test: `src/worker/config.invariants.test.ts`, “WORKER_MAX_CONCURRENT_JOBS > means the same to the Node and the Cloudflare worker, or is refused by both, for every value”
  - With the bug back: `Counterexample: [""]`

### 31ef8d1e-1: New session dialog actions scrolled out of view

- Fix: [`31ef8d1e`](https://github.com/anantjain-xyz/wallie-dev/commit/31ef8d1eb961ca3f2e87f9a5007c949895a541b3) ([#613](https://github.com/anantjain-xyz/wallie-dev/pull/613))
- Invariant: For every shape of session options, at a phone and a desktop width, every field of the New session dialog is inside a scrolling box, and Discard draft, Close and Start session are either outside every box that can scroll or, on phones, pinned with position: sticky to the bottom of one. A box with overflow: auto cannot scroll when a flex column of shrinkable boxes leads from it to an inner scrolling box that gives up the missing height.
- Root cause: action-in-scroll-container
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > scrolls its fields and keeps the Discard, Close and Start actions outside every scrolling box, or on phones pinned to the bottom of one”
  - With the bug back: `Counterexample: [{"canAutoApprovePlanStage":false,"canDraftSpecification":false,"linearIssueLinking":false,"repositories":1,"stages":1},"aaa"]`
- Note: The claim is limited to the New session dialog, the only one the fix changed. Since #1346 the dialog body also has overflow: auto at every width, but it never overflows because the fields inside it shrink and scroll: Chromium measured body scrollHeight equal to clientHeight, and every action on screen, from 320x568 to 1280x320. Overflow and position come from the compiled stylesheet; pixel visibility needs a browser.

### 31ef8d1e-2: Select list placed outside its scroll boundary

- Fix: [`31ef8d1e`](https://github.com/anantjain-xyz/wallie-dev/commit/31ef8d1eb961ca3f2e87f9a5007c949895a541b3) ([#613](https://github.com/anantjain-xyz/wallie-dev/pull/613))
- Invariant: For every trigger position, scroll boundary and visual viewport, the top and bottom of the select list stay inside the intersection of the boundary and the visual viewport.
- Root cause: wrong-viewport-reference
- Test: `src/components/ui/select-popup.invariants.test.tsx`, “SelectPopup invariants > keeps its top and bottom inside its scroll boundary and the visual viewport for every trigger position”
  - With the bug back: `Counterexample: [{"align":"end","border":{"bottom":0,"left":0,"right":0,"top":0},"bounds":{"bottom":182,"left":0,"right":270,"top":22},"listHeight":40,"scroll":{"left":0,"top":0},"trigger":{"bottom":137,"left":8,"right"…`
- Note: Block axis only: the inline axis breaks the same rule on main (see elsewhere).

### 3594552e-1: Sessions command bar and settings menus overflow narrow windows

- Fix: [`3594552e`](https://github.com/anantjain-xyz/wallie-dev/commit/3594552ec496466ea3caf7d07d6af1816979b62c) ([#423](https://github.com/anantjain-xyz/wallie-dev/pull/423))
- Invariant: At every width, each row of controls in the Sessions command bar wraps, scrolls sideways (only the phone filter chips), or holds nothing but buttons beside a search field that can shrink to nothing.
- Root cause: nowrap-row-overflows
- Test: `src/features/sessions/list/sessions-command-bar.invariants.test.tsx`, “sessions command bar layout > lets every row of controls wrap at every width, unless it scrolls on phones or has only buttons beside a search field that shrinks”
  - With the bug back: `AssertionError: "flex flex-wrap items-stretch gap-2 border-0 py-1.5 max-sm:flex-nowrap max-sm:py-0 sm:items-end lg:flex-nowrap" at 64rem does not wrap: expected [ 'DIV' ] to deeply equal [ 'BUTTON' ]`
- Note: Every row with two or more controls is found in the rendered bar, and its compiled Tailwind declarations are evaluated on both sides of every breakpoint; jsdom has no layout, so real overflow stays with the responsive e2e spec. Covers the command bar only: the settings submenu row was deleted in 0c9968684 (#1222) and the rate-limit rows in 68c67523f (#814).

### 36d42545-2: Costs under a dollar were rounded to cents, so rows did not add up

- Fix: [`36d42545`](https://github.com/anantjain-xyz/wallie-dev/commit/36d4254568599dfb4c2c7f4f6d2aeca4461dfcd1) ([#1299](https://github.com/anantjain-xyz/wallie-dev/pull/1299))
- Invariant: For every cost from one cent to one dollar, formatBotCost shows an amount within half of the fourth decimal of the real one.
- Root cause: lossy-display-rounding
- Test: `src/features/bots/bot-settings-state.invariants.test.ts`, “bot usage cost invariants > shows every cost from one cent to one dollar to within half of its fourth decimal”
  - With the bug back: `Counterexample: [0.060051]`

### 3beb48a7-1: Hand-rolled dialogs did not trap or restore focus

- Fix: [`3beb48a7`](https://github.com/anantjain-xyz/wallie-dev/commit/3beb48a7893995b91e745ec4f8868cde3c561215) ([#247](https://github.com/anantjain-xyz/wallie-dev/pull/247))
- Invariant: For every modal dialog, opening it moves focus inside, no Tab sequence leaves it and closing it returns focus to the opener; and no file outside the shared primitives declares a modal of its own.
- Root cause: incomplete-aria-pattern
- Test: `src/components/ui/dialog.invariants.test.tsx`, “modal focus invariants > takes focus on open, keeps it through every Tab sequence and returns it to the opener”
  - With the bug back: `Counterexample: ["navigation",["button"],[false]]`
- Test: `src/components/ui/dialog.invariants.test.tsx`, “modal focus invariants > is the only way to be modal: no file outside the shared primitives declares its own”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`

### 3beb48a7-2: A failed destructive action closed its confirmation

- Fix: [`3beb48a7`](https://github.com/anantjain-xyz/wallie-dev/commit/3beb48a7893995b91e745ec4f8868cde3c561215) ([#247](https://github.com/anantjain-xyz/wallie-dev/pull/247))
- Invariant: For each of the four confirmations delete workspace, leave workspace, remove Linear API key and delete secret, and every sequence of failures and dismissal attempts, the confirmation stays open while the request is pending and shows an error after every failure; an idle cancel closes it, and so does success for the two actions that stay on the page.
- Root cause: premature-dialog-dismissal
- Test: `src/components/ui/destructive-confirmation-dialog.invariants.test.tsx`, “destructive confirmation invariants > keeps the 'Delete workspace' confirmation open while pending and after every failure, until success or an idle cancel”
  - With the bug back: `Counterexample: [[{"dismissals":[],"failure":"network"},{"dismissals":[],"failure":{"body":"{\"error\":\"Unavailable\"}","status":400}}],false]`
- Test: `src/components/ui/destructive-confirmation-dialog.invariants.test.tsx`, “destructive confirmation invariants > keeps the 'Leave workspace' confirmation open while pending and after every failure, until success or an idle cancel”
  - With the bug back: `Counterexample: [[{"dismissals":[],"failure":{"body":"{\"error\":\"Unavailable\"}","status":400}}],false]`
- Test: `src/components/ui/destructive-confirmation-dialog.invariants.test.tsx`, “destructive confirmation invariants > keeps the 'Remove Linear API key' confirmation open while pending and after every failure, until success or an idle cancel”
  - With the bug back: `Counterexample: [[{"dismissals":[],"failure":"network"}],false]`
- Test: `src/components/ui/destructive-confirmation-dialog.invariants.test.tsx`, “destructive confirmation invariants > keeps the 'Delete secret' confirmation open while pending and after every failure, until success or an idle cancel”
  - With the bug back: `Counterexample: [[{"dismissals":[],"failure":{"body":"{\"error\":\"Unavailable\"}","status":400}}],false]`
- Note: The invariant names four actions because other confirmations break it on main (see elsewhere). Each action has its own test and its own proof.

### 3c1d60dd-1: Verify step marked completed although its check is out of date

- Fix: [`3c1d60dd`](https://github.com/anantjain-xyz/wallie-dev/commit/3c1d60dd0c61c5f8174d74365620d90583e38f46) ([#940](https://github.com/anantjain-xyz/wallie-dev/pull/940))
- Invariant: For every setup state, while the setup list is told that verification needs attention, the Verify row is not shown as completed, by word or by glyph.
- Root cause: stale-result-shown-as-current
- Test: `src/features/onboarding/setup-step-list.invariants.test.tsx`, “setup step list > never shows Verify as completed while verification needs attention, whatever was finished before”
  - With the bug back: `Counterexample: [{"active":"github","completed":[],"finished":"never","needsAttention":false,"skipped":[]},"now"]`
- Note: Covers the list, where the wrong status was chosen. That the page passes the flag for a stale check is covered by the example test "does not infer optional outcomes or mark a stale check complete after finishing" in verification-interactions.test.tsx.

### 3c1d60dd-2: Skipped optional steps shown as completed after setup finishes

- Fix: [`3c1d60dd`](https://github.com/anantjain-xyz/wallie-dev/commit/3c1d60dd0c61c5f8174d74365620d90583e38f46) ([#940](https://github.com/anantjain-xyz/wallie-dev/pull/940))
- Invariant: For every setup state after setup finished, a linear or runtime step that counts as completed is shown as "Not recorded", or "Skipped" if it was skipped, and never as completed.
- Root cause: default-value-shown-as-data
- Test: `src/features/onboarding/setup-step-list.invariants.test.tsx`, “setup step list > shows an optional step as not recorded, never completed, once setup has finished, unless it was skipped”
  - With the bug back: `Counterexample: [{"active":"github","completed":[],"finished":"never","needsAttention":false,"skipped":[]}]`

### 3e234a17-1: A revisited finished step showed both 'Current step' and 'Completed'

- Fix: [`3e234a17`](https://github.com/anantjain-xyz/wallie-dev/commit/3e234a176b8cba138a475ef0a9c6373482f21518) ([#1254](https://github.com/anantjain-xyz/wallie-dev/pull/1254))
- Invariant: For every setup state and active step, each row of the setup list has exactly one status word, or none on an unfinished active row; the word matches the glyph; and exactly the active row has aria-current="step".
- Root cause: contradictory-status-display
- Test: `src/features/onboarding/setup-step-list.invariants.test.tsx`, “setup step list > gives every row one status word (none on an unfinished active row) that matches its glyph, and marks exactly the active row current”
  - With the bug back: `Counterexample: [{"active":"github","completed":[],"finished":"never","needsAttention":false,"skipped":[]}]`
- Note: The visible double label was added in 3c1d60dd (#940) and removed in 7bea1564 (#1250), one PR before this fix in the same series; this fix replaced the map with the list that must keep the rule. The proof puts the #940 label into that list.

### 3e8764ee-1: Image preview URLs were never released

- Fix: [`3e8764ee`](https://github.com/anantjain-xyz/wallie-dev/commit/3e8764ee4fb494be50fcf0fb9a0615d3b047df6c) ([#1339](https://github.com/anantjain-xyz/wallie-dev/pull/1339))
- Invariant: For every sequence of adding, removing, sending, failing, confirming, editing, retrying and dismissing in the bot composer, the object URLs still held are exactly the previews on screen, and leaving the thread has released each created URL exactly once.
- Root cause: resource-leak-object-url
- Test: `src/features/bots/bot-chat-view.images.invariants.test.tsx`, “bot composer image invariants > holds exactly the image previews on screen while the thread is open, and releases each one once by the time it closes”
  - With the bug back: `Counterexample: [[]]`

### 3e8764ee-2: Editing a failed message dropped images that did not fit

- Fix: [`3e8764ee`](https://github.com/anantjain-xyz/wallie-dev/commit/3e8764ee4fb494be50fcf0fb9a0615d3b047df6c) ([#1339](https://github.com/anantjain-xyz/wallie-dev/pull/1339))
- Invariant: For every number of images in the composer (0 to 4) and on a failed message (0 to 4), Edit either moves all of the message's images into the composer or changes nothing and says how many images are over the limit.
- Root cause: silent-truncation-on-merge
- Test: `src/features/bots/bot-chat-view.images.invariants.test.tsx`, “bot composer image invariants > moves all of a failed message's images into the composer on Edit, or changes nothing and says how many are over the limit”
  - With the bug back: `AssertionError: expected { Object (images, says, ...) } to deeply equal { images: [ 'shot-1.png' ], …(3) }`

### 3f517447-1: An improvement could be dismissed without seeing which revision was displayed

- Fix: [`3f517447`](https://github.com/anantjain-xyz/wallie-dev/commit/3f5174470dc71dd7fae21402f61a6614239bcd50) ([#831](https://github.com/anantjain-xyz/wallie-dev/pull/831))
- Invariant: For every displayed revision and review version, a dismissal is sent only from the confirmation opened for that revision and version.
- Root cause: unconfirmed-side-effect
- Test: `src/features/factory-proposals/improvement-review-form.invariants.test.tsx`, “improvement review form invariants > sends a dismissal only from a confirmation that is open for the revision and review version on screen”
  - With the bug back: `Counterexample: [{"revision":0,"version":0},[{"type":"open"},{"shown":{"revision":0,"version":0},"type":"show"}]]`
- Note: Generated opens, cancels, confirms and refreshes to another revision or version.

### 3f517447-2: A review note was reapplied to a newer proposal after a conflict

- Fix: [`3f517447`](https://github.com/anantjain-xyz/wallie-dev/commit/3f5174470dc71dd7fae21402f61a6614239bcd50) ([#831](https://github.com/anantjain-xyz/wallie-dev/pull/831))
- Invariant: For every sequence of notes, conflicts and refreshes, a note is sent only for the revision it was written on, a note refused by a conflict stays readable, and only the version that conflicted is blocked.
- Root cause: draft-not-keyed-to-target
- Test: `src/features/factory-proposals/improvement-review-form.invariants.test.tsx`, “improvement review form invariants > sends a note only for the revision it was written on, keeps every note refused by a conflict readable, and blocks only the version that conflicted”
  - With the bug back: `Counterexample: [[{"action":"comment","next":"newer revision","reply":"conflict","typed":true},{"action":"comment","next":"same","reply":"conflict","typed":false}],false]`
- Note: Generated note, conflict and refresh sequences against a small model.

### 3f517447-3: A failed active-definition read looked like a changed base

- Fix: [`3f517447`](https://github.com/anantjain-xyz/wallie-dev/commit/3f5174470dc71dd7fae21402f61a6614239bcd50) ([#831](https://github.com/anantjain-xyz/wallie-dev/pull/831))
- Invariant: For every way the read of the active release can fail, adoption says it could not verify the active configuration; it says the base changed exactly when a successful read does not show the recorded release.
- Root cause: error-treated-as-empty
- Test: `src/features/factory-proposals/improvement-adoption.invariants.test.tsx`, “improvement adoption invariants > says the active configuration could not be verified for every failed read, and that the base changed exactly when a read does not show the recorded release”
  - With the bug back: `Counterexample: [{"activationNumber":1,"digest":"digest-a","revisionId":"revision-a"},false,{"kind":"failed","error":{"code":"57014","message":""},"thrown":false}]`
- Note: Runs the receipts loader and the adoption view together, so the error is followed from the query to the text.

### 40366398-1: Leaving the workspace name editor dropped keyboard focus

- Fix: [`40366398`](https://github.com/anantjain-xyz/wallie-dev/commit/403663984238ca7540312a71359e3546550dcd6c) ([#372](https://github.com/anantjain-xyz/wallie-dev/pull/372))
- Invariant: Every way out of the workspace name editor (Escape, Discard, and Enter or Save with an unchanged name, a saved one, or one saved after a refusal) leaves focus on the Edit button.
- Root cause: focus-lost-on-unmount
- Test: `src/features/settings/workspace-avatar-section.invariants.test.tsx`, “workspace name editor > puts focus on the Edit button after every way back to the read view: cancelled, unchanged, saved, or saved after a refusal”
  - With the bug back: `Counterexample: ["Aa",[{"draft":"Aa","keep":false,"refused":false}]]`

### 41a704a8-4: Latest run failure lookup ignored read errors

- Fix: [`41a704a8`](https://github.com/anantjain-xyz/wallie-dev/commit/41a704a82899978c210589f85a37a0e7b389d553) ([#1163](https://github.com/anantjain-xyz/wallie-dev/pull/1163))
- Invariant: For every run state and read error, resolveLatestRunFailure rejects with the error when the run cannot be read, and otherwise reports a failure exactly when the latest run ended in error.
- Root cause: ignored-supabase-error
- Test: `src/features/sessions/detail/review-capabilities.invariants.test.ts`, “review capabilities > never answers whether the latest run failed when the run could not be read, and otherwise reports exactly its failure”
  - With the bug back: `Counterexample: [{"anyoneCanApprove":false,"factoryRole":"manager","found":{"member":false,"session":false},"listed":"nobody","role":"owner","runStatus":"error","rows":{"agent_runs":{"created_at":"2026-12-01T00:00:00.00…`

### 41a704a8-6: Invalid WORKER_MAX_CONCURRENT_JOBS silently became 10

- Fix: [`41a704a8`](https://github.com/anantjain-xyz/wallie-dev/commit/41a704a82899978c210589f85a37a0e7b389d553) ([#1163](https://github.com/anantjain-xyz/wallie-dev/pull/1163))
- Invariant: For every value of WORKER_MAX_CONCURRENT_JOBS that is set, not blank and not a whole number from 1 to 100, building the Node worker configuration throws; a whole number in range is used as it is and a blank value means the default.
- Root cause: invalid-config-silently-defaulted
- Test: `src/worker/config.invariants.test.ts`, “WORKER_MAX_CONCURRENT_JOBS > stops the Node worker from starting on every set value that is not a whole number from 1 to 100”
  - With the bug back: `Counterexample: ["101",{"text":"1","value":1},""]`

### 422c1cb5-1: Every context-source 409 said the item had changed

- Fix: [`422c1cb5`](https://github.com/anantjain-xyz/wallie-dev/commit/422c1cb5e026452f9f1329dab8b799ca45797040) ([#828](https://github.com/anantjain-xyz/wallie-dev/pull/828))
- Invariant: For every 4xx answer to a context-source sync or registration, the panel shows the server's own message and offers the recovery its code names; and the route answers each of ten register, claim and settle failures with a message naming its cause, its status and the code its recovery needs, never the database's text.
- Root cause: error-detail-lost
- Test: `src/features/factory-content/content-actions.invariants.test.tsx`, “context source failures > shows the server's own message for every rejected sync, and refreshes or offers a refresh by its code”
  - With the bug back: `Counterexample: [{"code":"sync_in_progress","error":" ","existingSourceId":undefined,"status":409}]`
- Test: `src/features/factory-content/content-actions.invariants.test.tsx`, “context source failures > shows the server's own message for every rejected registration, and links the source or grants its code names”
  - With the bug back: `Counterexample: [{"code":"sync_in_progress","error":" ","existingSourceId":undefined,"status":409}]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/context-sources/route.failures.invariants.test.ts`, “context source failures > names the cause of a path registered under another grant, with the code its recovery needs and never the database's text”
  - With the bug back: `Counterexample: ["private 00000000-0000-1000-8000-000000000000",false]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/context-sources/route.failures.invariants.test.ts`, “context source failures > names the cause of a registration without access, with the code its recovery needs and never the database's text”
  - With the bug back: `Counterexample: ["private 00000000-0000-1000-8000-000000000000",false]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/context-sources/route.failures.invariants.test.ts`, “context source failures > names the cause of a registration in an archived factory, with the code its recovery needs and never the database's text”
  - With the bug back: `Counterexample: ["private 00000000-0000-1000-8000-000000000000",false]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/context-sources/route.failures.invariants.test.ts`, “context source failures > names the cause of a sync that is already running, with the code its recovery needs and never the database's text”
  - With the bug back: `Counterexample: ["private 00000000-0000-1000-8000-000000000000",false]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/context-sources/route.failures.invariants.test.ts`, “context source failures > names the cause of a sync in an archived factory, with the code its recovery needs and never the database's text”
  - With the bug back: `Counterexample: ["private 00000000-0000-1000-8000-000000000000",false]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/context-sources/route.failures.invariants.test.ts`, “context source failures > names the cause of a sync of a missing source, with the code its recovery needs and never the database's text”
  - With the bug back: `Counterexample: ["private 00000000-0000-1000-8000-000000000000",false]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/context-sources/route.failures.invariants.test.ts`, “context source failures > names the cause of a sync whose grant was revoked, with the code its recovery needs and never the database's text”
  - With the bug back: `Counterexample: ["private 00000000-0000-1000-8000-000000000000",false]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/context-sources/route.failures.invariants.test.ts`, “context source failures > names the cause of a sync of a removed source, with the code its recovery needs and never the database's text”
  - With the bug back: `Counterexample: ["private 00000000-0000-1000-8000-000000000000",false]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/context-sources/route.failures.invariants.test.ts`, “context source failures > names the cause of a sync that lost its lease, with the code its recovery needs and never the database's text”
  - With the bug back: `Counterexample: ["private 00000000-0000-1000-8000-000000000000",false]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/context-sources/route.failures.invariants.test.ts`, “context source failures > names the cause of a source that vanished during its sync, with the code its recovery needs and never the database's text”
  - With the bug back: `Counterexample: ["private 00000000-0000-1000-8000-000000000000",false]`
- Note: Two halves, tested apart: the client (content-actions.invariants.test.tsx) and the route (route.failures.invariants.test.ts). A registration in an archived factory has no code because it offers no recovery; the two settle failures share one code and message. Lost and 5xx answers are covered by 1dc0e119-3. Removing a source is not covered: its errors stay generic.

### 422c1cb5-2: A sync that did not get a file was reported without explanation

- Fix: [`422c1cb5`](https://github.com/anantjain-xyz/wallie-dev/commit/422c1cb5e026452f9f1329dab8b799ca45797040) ([#828](https://github.com/anantjain-xyz/wallie-dev/pull/828))
- Invariant: For every status in a successful sync answer for the source, only "synced" shows a success message and every other status shows one error.
- Root cause: unhandled-outcome
- Test: `src/features/factory-content/content-actions.invariants.test.tsx`, “context source sync > reports success only when the sync answer says synced, and an error for every other status”
  - With the bug back: `Counterexample: ["Synced",{"currentRevisionId":null,"pinnedRevisionId":undefined,"placement":"page","selectedIsCurrent":false}]`

### 422c1cb5-3: Repository choice was resolved by list position

- Fix: [`422c1cb5`](https://github.com/anantjain-xyz/wallie-dev/commit/422c1cb5e026452f9f1329dab8b799ca45797040) ([#828](https://github.com/anantjain-xyz/wallie-dev/pull/828))
- Invariant: For every reordering, addition or removal of the repository choices between selection and submit, the form registers exactly the selected repository, grant and version, or sends nothing when that choice is gone.
- Root cause: identity-by-position
- Test: `src/features/factory-content/content-actions.invariants.test.tsx`, “context source registration > registers exactly the selected repository, grant and version however the choices refresh, or nothing once it is gone”
  - With the bug back: `Counterexample: [{"before":[{"grant":{"expiresAt":"2032-01-02T12:00:00.000Z","principalName":"Docs reader","published":false},"grant_id":"57800000-0000-4000-8000-000000000201","grant_version":2,"repository_full_name":"a…`

### 4245e123-1: Closing the New session dialog erases the draft

- Fix: [`4245e123`](https://github.com/anantjain-xyz/wallie-dev/commit/4245e12366f9e499f015b4602bf569de9797644e) ([#410](https://github.com/anantjain-xyz/wallie-dev/pull/410))
- Invariant: For every sequence of edits to the prompt, Linear link, repository, Plan auto-approval and images, and every close by Escape or Close, reopening the dialog for the same viewer and workspace shows the same draft, and after Discard draft it shows an empty one; the shell header keeps the prompt the same way.
- Root cause: state-lost-on-unmount
- Test: `src/components/app-shell/shell-header.invariants.test.tsx`, “New session in the application shell > shows the prompt as it was left every time the dialog is reopened from the header”
  - With the bug back: `Counterexample: [[{"canManage":true,"id":"factory-0","isDefault":true,"name":"aaaa","status":"active"},{"canManage":true,"id":"factory-1","isDefault":false,"name":"aaab","status":"active"}],() => Promise.reject(new Type…`
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > shows the same prompt, Linear link, repository, Plan auto-approval and images after every Escape or Close, until the draft is discarded”
  - With the bug back: `Counterexample: [[],"aaa"]`
- Note: The shell half, which must keep the dialog mounted, is tested in src/components/app-shell/shell-header.invariants.test.tsx ("New session in the application shell > shows the prompt as it was left every time the dialog is reopened from the header") for the prompt. Submits are not part of the generated visits.

### 4245e123-2: An image upload that finishes after the dialog closes is orphaned

- Fix: [`4245e123`](https://github.com/anantjain-xyz/wallie-dev/commit/4245e12366f9e499f015b4602bf569de9797644e) ([#410](https://github.com/anantjain-xyz/wallie-dev/pull/410))
- Invariant: For every set of up to five uploads, each finishing before or after the composer is torn down (unmount, other workspace, other account) without a submit, in any order, every upload that succeeds is deleted exactly once in its own workspace and failed ones are not.
- Root cause: late-completion-after-dispose
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > deletes every image upload that finishes, before or after the composer is torn down without a submit, exactly once”
  - With the bug back: `Counterexample: [[],"unmount",Stream(55464056…)]`

### 42b07149-1: Automation form says no target is available when targets exist

- Fix: [`42b07149`](https://github.com/anantjain-xyz/wallie-dev/commit/42b07149f8cd5de92b0158441168aa40128785b4) ([#945](https://github.com/anantjain-xyz/wallie-dev/pull/945))
- Invariant: For every setup of a new automation, the agent or workflow select asks to choose one whenever at least one can be chosen, and says that none is available only when there is none.
- Root cause: unselected-shown-as-empty
- Test: `src/features/factory-automations/automation-editor-fields.invariants.test.tsx`, “asks a new automation for an agent or workflow whenever one can be chosen, and calls none available only when there is none”
  - With the bug back: `Counterexample: [{"agentName":"Aa","workflows":[]}]`

### 42b07149-2: Context and Automations links drop the factory or page position

- Fix: [`42b07149`](https://github.com/anantjain-xyz/wallie-dev/commit/42b07149f8cd5de92b0158441168aa40128785b4) ([#945](https://github.com/anantjain-xyz/wallie-dev/pull/945))
- Invariant: For every factory and list position, "Back to context", each revision link of a source page and each listed source carry that factory and both cursors; and the page for an unavailable automation or revision leads back to the same factory and list page.
- Root cause: navigation-state-lost
- Test: `src/features/factory-content/context-page-view.invariants.test.tsx`, “Context source page > keeps the factory and both list positions on every link back to the list and to another revision”
  - With the bug back: `Counterexample: ["00000000-0000-1000-8000-000000000000",{"after":"00000000-0000-1000-8000-000000000000"},{"before":undefined,"isOperator":false,"missing":false,"selected":undefined}]`
- Test: `src/features/factory-content/context-page-view.invariants.test.tsx`, “Context source page > carries the factory and both list positions into every source it lists”
  - With the bug back: `Counterexample: ["00000000-0000-1000-8000-000000000000",{"after":"00000000-0000-1000-8000-000000000000"}]`
- Test: `src/app/w/[workspaceSlug]/(app)/automations/page.position.invariants.test.tsx`, “Automations page > leads from every unavailable automation or revision back to the same factory and list page”
  - With the bug back: `Counterexample: [["00000000-0000-1000-8000-000000000000"],0,{"afterId":undefined,"automation":"00000000-0000-1000-8000-000000000000","revision":undefined}]`
- Note: A malformed automation link (query that does not parse) returns to the factory's first page by design, since its cursor cannot be trusted; it is not part of the invariant. The remaining "More sources" link is recorded under 1dc0e119-6.

### 42bfc8c2-1: Run failure cause inferred from agent activity

- Fix: [`42bfc8c2`](https://github.com/anantjain-xyz/wallie-dev/commit/42bfc8c2211efcb174ba3e0df8d1e91d2352034e) ([#617](https://github.com/anantjain-xyz/wallie-dev/pull/617))
- Invariant: For every failed run and every set of worker and agent messages, the cause on the run card is the recorded run_failure entry or 'not recorded', and the run page loader returns that entry without loading activity.
- Root cause: inferred-instead-of-recorded
- Test: `src/features/wallie/run-activity.invariants.test.tsx`, “wallie run card invariants > names the recorded terminal failure as a failed run's cause, never anything the agent or worker wrote”
  - With the bug back: `Counterexample: [[{"kind":"worker_error","message_md":"tests failed: 2 of 9 #0"}],null,0,false]`
- Test: `src/features/wallie/server.invariants.test.ts`, “run page loader > returns each failed run with its recorded failure, or none, although no activity is loaded”
  - With the bug back: `Counterexample: [[{"status":"error","recorded":"credentials","workerErrors":0},{"status":"queued","recorded":null,"workerErrors":0}]]`
- Note: Second test in src/features/wallie/server.invariants.test.ts: 'run page loader > returns each failed run with its recorded failure, or none, although no activity is loaded'.

### 42bfc8c2-2: Error message bodies rendered without redaction

- Fix: [`42bfc8c2`](https://github.com/anantjain-xyz/wallie-dev/commit/42bfc8c2211efcb174ba3e0df8d1e91d2352034e) ([#617](https://github.com/anantjain-xyz/wallie-dev/pull/617))
- Invariant: For every worker error message and every credential printed in one of six common shapes at any position, the message sent to the browser does not contain the credential.
- Root cause: missing-redaction
- Test: `src/features/wallie/data.invariants.test.ts`, “run messages sent to the browser > never carry a credential a worker error printed, wherever it sits in the text”
  - With the bug back: `Counterexample: [[],{"secret":"sk-AAAAAAAAAAAAAAAAAAAAAAAA","printed":"invalid key sk-AAAAAAAAAAAAAAAAAAAAAAAA"},[]]`
- Note: Shapes: provider keys, GitHub tokens, bearer headers, password assignments, JSON tokens, URL credentials.

### 437c7d6d-1: GitHub App panel understated the permissions it requests

- Fix: [`437c7d6d`](https://github.com/anantjain-xyz/wallie-dev/commit/437c7d6da2623facfe27374f74366cd63c3a37aa) ([#412](https://github.com/anantjain-xyz/wallie-dev/pull/412))
- Invariant: Every repository permission the self-hosting guide requires with read and write access is named in the connection panel's write clause.
- Root cause: ui-server-rule-drift
- Test: `src/features/github/github-connection-panel.invariants.test.tsx`, “names as write access every repository permission the setup guide requires with write access”
  - With the bug back: `AssertionError: expected [ 'contents' ] to deeply equal []`
- Note: All documented permissions are enumerated and compared with the rendered sentence. Permissions required read-only are not covered: the panel omits some of them, see elsewhere.

### 444b8fe2-1: Realtime stage change moved a card to the Other lane when its stage was not in the default pipeline snapshot

- Fix: [`444b8fe2`](https://github.com/anantjain-xyz/wallie-dev/commit/444b8fe262fb8f5cce60358f56eba5d4e239e75b) ([#248](https://github.com/anantjain-xyz/wallie-dev/pull/248))
- Invariant: For every live move of a loaded session, the card is shown in the lane with the row's pipeline id and stage id if that lane is loaded; otherwise the board stays unchanged and reloads, after which the card is in that lane.
- Root cause: realtime-resolves-against-partial-snapshot
- Test: `src/features/pipeline/pipeline-page-client.realtime.invariants.test.tsx`, “pipeline page realtime invariants > moves a live card only into the lane of its own pipeline and stage, and reloads the board to find a lane it has not loaded”
  - With the bug back: `Counterexample: [1,1,1,0,false,0]`

### 4484a772-2: Long creator identity overflowed the inspector

- Fix: [`4484a772`](https://github.com/anantjain-xyz/wallie-dev/commit/4484a7725d43070d70be5f90a7ab312a36cefab0) ([#324](https://github.com/anantjain-xyz/wallie-dev/pull/324))
- Invariant: For every creator name and screen width, the element that shows the name in the session context may shrink to zero width and breaks long words anywhere.
- Root cause: unbounded-text-overflow
- Test: `src/features/sessions/detail/session-detail-page-client.header.invariants.test.tsx`, “session page header > lets a creator name of any length wrap instead of overflowing the session context”
  - With the bug back: `Counterexample: ["--a@a@a@.@@@-a.0a0@...--0-0-..0@0.0a.aaa",20]`

### 4491ca19-1: Long repository names overlap the Updated column

- Fix: [`4491ca19`](https://github.com/anantjain-xyz/wallie-dev/commit/4491ca194cbf945aaf071dd02d34fb08c5263f25) ([#953](https://github.com/anantjain-xyz/wallie-dev/pull/953))
- Invariant: For every sessions-list row at desktop width, each element whose compiled classes declare an ellipsis is block-level or an item of a flex or grid parent, so its overflow is clipped; the repository name is one of them.
- Root cause: truncate-on-inline-element
- Test: `src/features/sessions/list/session-ledger-row.invariants.test.tsx`, “a row of the Sessions list > truncates text only in elements that overflow can clip: block-level ones, or items of a flex or grid parent”
  - With the bug back: `Counterexample: [{"archivedAt":null,"createdAt":"2026-12-01T10:00:00.000Z","currentArtifactVersion":1,"currentStageId":"stage","currentStageName":"a","currentStagePosition":1,"currentStageSlug":"build","id":"session","l…`
- Note: Not covered: the column widths the fix rebalanced in globals.css, because whether two columns overlap by pixels needs a browser layout engine; and its compact-row grid column, which #1063 (1ee438f7c) removed together with the repository name of that row.

### 45a7760f-1: Encryption key accepted any 32-character phrase

- Fix: [`45a7760f`](https://github.com/anantjain-xyz/wallie-dev/commit/45a7760f4499793c83a87d62da78666b699c105d) ([#45](https://github.com/anantjain-xyz/wallie-dev/pull/45))
- Invariant: For every string, the server environment accepts it as WALLIE_ENCRYPTION_KEY exactly when it is at least 43 characters of the hex, base64 or base64url alphabets followed by at most two equals signs.
- Root cause: weak-input-validation
- Test: `src/env/server.invariants.test.ts`, “server environment > accepts an encryption key exactly when it is 43 or more characters of hex, base64 or base64url with at most two trailing equals signs”
  - With the bug back: `Counterexample: ["correct correct correct correct correct",Buffer.from([0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]),"hex"]`

### 46518f72-1: Shared review links carried a stale review decision target

- Fix: [`46518f72`](https://github.com/anantjain-xyz/wallie-dev/commit/46518f7243254f41835831e0dff70e6916082e32) ([#806](https://github.com/anantjain-xyz/wallie-dev/pull/806))
- Invariant: For every current query, a link to a review artifact or thread drops reviewStageId, reviewRevision and clarificationId, carries exactly the requested artifact, version, stage and thread, and keeps every other parameter.
- Root cause: stale-query-parameter-carried-over
- Test: `src/features/sessions/review/artifact-review-link.invariants.test.ts`, “reviewArtifactLink > drops the review decision target, carries exactly the requested artifact, and keeps every other parameter”
  - With the bug back: `Counterexample: [[],["reviewStageId","clarificationId"],{"id":" ","stage":" ","thread":null,"version":0}]`
- Test: `src/features/sessions/review/review-panel.invariants.test.tsx`, “thread link > opens the thread without the review decision target of the page it was copied from, and keeps every other parameter”
  - With the bug back: `Counterexample: [[],["reviewRevision"]]`
- Note: One proof for each parameter the pre-fix helper kept, and one for the review panel's own Thread link, which built its URL inline before the fix (review-panel.invariants.test.tsx).

### 479a439d-1: Mobile Board dropped the stage the user picked when it had no cards

- Fix: [`479a439d`](https://github.com/anantjain-xyz/wallie-dev/commit/479a439d18eb4d720e0cff75f1d4cdc7a9dbaa3d) ([#869](https://github.com/anantjain-xyz/wallie-dev/pull/869))
- Invariant: For every sequence of filtered refreshes that keep the stage, the stage a person picked by click or keyboard stays selected, whatever its session count.
- Root cause: user-selection-overridden-on-refresh
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > keeps the stage a person picked through every filtered refresh, whatever its session count”
  - With the bug back: `Counterexample: [2,0,false,[[0,0,0,0],[0,2,0,0]]]`

### 47f0b398-1: Disconnect guidance pushes sandbox actions out of alignment

- Fix: [`47f0b398`](https://github.com/anantjain-xyz/wallie-dev/commit/47f0b398d426f26e9ed4940abb3624f165db3c1e) ([#378](https://github.com/anantjain-xyz/wallie-dev/pull/378))
- Invariant: The disconnect guidance of the connected default provider is rendered once, outside the row that holds the heading and the action buttons.
- Root cause: layout-slot-misuse
- Test: `src/features/settings/sandbox-provider-section.invariants.test.tsx`, “sandbox provider panel > puts the default provider's disconnect guidance beside the heading and actions row, never inside it”
  - With the bug back: `AssertionError: vercel connected, manage true, replacing false: the guidance shares a column with the actions: expected undefined to be defined`

### 48ceefd1-1: Exact review link still allowed review after the revision changed

- Fix: [`48ceefd1`](https://github.com/anantjain-xyz/wallie-dev/commit/48ceefd1660b6be110b3ea12b3aebf0115a050fe) ([#881](https://github.com/anantjain-xyz/wallie-dev/pull/881))
- Invariant: For every exact-link revision r and loaded review revision q (or none), Request changes and Approve are enabled only if q equals r.
- Root cause: stale-review-target
- Test: `src/features/sessions/detail/session-review-bar.invariants.test.tsx`, “review decision availability > offers the decisions of an exact review link only while the loaded review is that revision”
  - With the bug back: `Counterexample: [1,0,null]`

### 48ceefd1-2: Review refresh accepted an older revision or silently rebased the draft

- Fix: [`48ceefd1`](https://github.com/anantjain-xyz/wallie-dev/commit/48ceefd1660b6be110b3ea12b3aebf0115a050fe) ([#881](https://github.com/anantjain-xyz/wallie-dev/pull/881))
- Invariant: For every sequence of review responses received by the open modal feedback sheet, the held revision never decreases and rises only when the reviewer accepts the update; whenever the last response differs from the held revision an alert shows and Queue rerun is disabled.
- Root cause: non-monotonic-state-update
- Test: `src/features/sessions/detail/session-review-bar.invariants.test.tsx`, “request changes form > never moves the modal feedback sheet to another review revision by itself, or to an older one at all, and says when the review differs”
  - With the bug back: `Counterexample: [1,[{"accept":true,"revision":0},{"accept":true,"revision":0}]]`
- Note: Scoped to the modal sheet: the docked drawer added later folds newer revisions in by design.

### 49448449-3: Settings did not follow a running sandbox check

- Fix: [`49448449`](https://github.com/anantjain-xyz/wallie-dev/commit/494484493f689c5c0690cf1744eb884e107a4aa2) ([#116](https://github.com/anantjain-xyz/wallie-dev/pull/116))
- Invariant: For every sequence of successful and failed polls, a sandbox check that was already running when the section opened is followed to its result: failed polls show one error and polling goes on, and after the result polling stops and a new check can be started.
- Root cause: no-recovery-from-poll-error
- Test: `src/features/settings/sandbox-capability-section.settings.invariants.test.tsx`, “sandbox check progress > follows a check that is already running through any failed polls to its result, then offers a new one”
  - With the bug back: `Counterexample: [[],"success"]`
- Note: Corrected: at HEAD a failed poll does not end the check, so the action stays disabled until the check has a result.

### 49f27336-1: Restoring an archived stage dropped its own agent runtime

- Fix: [`49f27336`](https://github.com/anantjain-xyz/wallie-dev/commit/49f27336b0b0513245b934622f3f5850f51cb73b) ([#1003](https://github.com/anantjain-xyz/wallie-dev/pull/1003))
- Invariant: For every archived stage, with its own runtime or without one, restoring it to the draft adds a stage equal to the archived one, runtime included.
- Root cause: field-dropped-when-copying
- Test: `src/features/factory-definition/structured-editor.invariants.test.tsx`, “restores every archived stage with the runtime it was archived with, or without one”
  - With the bug back: `Counterexample: [{"provider":"codex","model":"gpt-5.5","effort":null},[]]`

### 4a043fd6-1: A failed comparison-history read took down the whole suite page

- Fix: [`4a043fd6`](https://github.com/anantjain-xyz/wallie-dev/commit/4a043fd635de531e97310be9d397d70f2fef403d) ([#995](https://github.com/anantjain-xyz/wallie-dev/pull/995))
- Invariant: The comparison history loader never rejects when one of its pages cannot be read: a 403 gives null, and any other failure gives a result marked failed that holds no comparison.
- Root cause: optional-read-fails-whole-page
- Test: `src/features/factory-benchmarks/suites-data.invariants.test.ts`, “benchmark comparison history > never rejects when a page of it cannot be read: no access is null, and any other failure is marked failed and holds no comparison”
  - With the bug back: `Counterexample: [1,0,new Error("Refused.")]`
- Note: The failing page and the kind of failure are generated; the comparison list call and the signed-in user are faked.

### 4a043fd6-2: Comparison form saved a pair split across two sandbox connections that can never start

- Fix: [`4a043fd6`](https://github.com/anantjain-xyz/wallie-dev/commit/4a043fd635de531e97310be9d397d70f2fef403d) ([#995](https://github.com/anantjain-xyz/wallie-dev/pull/995))
- Invariant: The comparison form can save a baseline and candidate only when both toolchains were checked on the same sandbox connection.
- Root cause: missing-cross-field-check
- Test: `src/features/factory-benchmarks/benchmark-comparison-form.invariants.test.tsx`, “benchmark comparison form > can save a baseline and candidate only when both toolchains were checked on the same sandbox connection”
  - With the bug back: `Counterexample: [[[12],0],[[13],0]]`
- Note: Connections and toolchains are generated.

### 4a244e5a-1: Insights sat further from its neighbours in the sidebar

- Fix: [`4a244e5a`](https://github.com/anantjain-xyz/wallie-dev/commit/4a244e5ac1543e76dac3c6e5263e5064f3d837c1) ([#1029](https://github.com/anantjain-xyz/wallie-dev/pull/1029))
- Invariant: On every page of the tested set and for managers and members, all sidebar destinations before Settings have the same vertical margin, padding and border.
- Root cause: per-item-layout-exception
- Test: `src/components/app-shell/app-shell.layout.invariants.test.tsx`, “app shell layout > spaces every sidebar destination before Settings alike, on every page and for every viewer”
  - With the bug back: `AssertionError: /w/acme margin-top: expected [ '0', 'calc(0.25rem * 2)' ] to have a length of 1 but got 2`

### 4b180b85-1: Linear step completion lived in component memory and was lost on reload

- Fix: [`4b180b85`](https://github.com/anantjain-xyz/wallie-dev/commit/4b180b8557f77d51afc31473c36fd51043f58436) ([#1262](https://github.com/anantjain-xyz/wallie-dev/pull/1262))
- Invariant: For every sequence of saves, key tests and reloads with any server answers, a fresh visit allows Continue exactly when the server holds a Linear key, so a reload never blocks a Continue that was allowed.
- Root cause: progress-kept-only-in-client-state
- Test: `src/features/onboarding/steps/linear-step.invariants.test.tsx`, “linear step across visits > lets Continue through on a fresh visit exactly when the server holds a key, so a reload never blocks a Continue that was allowed”
  - With the bug back: `Counterexample: [false,[]]`
- Note: The cluster entry overstates the symptom: just before this fix the shared footer already allowed Continue with a saved key. What depended on client state was the step's own completion, which needed a key test and saved routing from the same mount. A key that failed its test counts as saved after a reload; the PR documents that.

### 4b180b85-2: Continue on a skipped Linear step marked it completed without a key

- Fix: [`4b180b85`](https://github.com/anantjain-xyz/wallie-dev/commit/4b180b8557f77d51afc31473c36fd51043f58436) ([#1262](https://github.com/anantjain-xyz/wallie-dev/pull/1262))
- Invariant: For every completed, skipped or untouched Linear step and every setup status, Continue is blocked unless this visit's test accepted a key or, with no test on this visit, the server holds a key.
- Root cause: completed-without-precondition
- Test: `src/features/onboarding/steps/action-states.invariants.test.ts`, “linear step > blocks Continue without a saved or accepted key, whether the step was skipped, completed or untouched”
  - With the bug back: `AssertionError: {"configured":false,"keyCheck":null,"outcome":{"completedSteps":["linear"],"skippedSteps":[]},"secret":false,"status":"not_started"}: expected true to be false // Object.is equality`

### 4b93c559-1: A transient transcript failure broke the whole run inspector

- Fix: [`4b93c559`](https://github.com/anantjain-xyz/wallie-dev/commit/4b93c559e3b8dd9620d43fe307efae475c3db7b1) ([#819](https://github.com/anantjain-xyz/wallie-dev/pull/819))
- Invariant: For every transient failure of the transcript event read the run page data still loads with transcript null, and every access denial of the event read or the owner check answers not found.
- Root cause: partial-failure-not-isolated
- Test: `src/features/wallie/run-inspector-data.invariants.test.ts`, “run page data > survives every transient failure of the transcript event read with the rest of the run”
  - With the bug back: `Counterexample: [{"status":"queued","finishedAt":null},{"data":null,"error":{"code":"08000","message":"read failed"},"status":400}]`
- Test: `src/features/wallie/run-inspector-data.invariants.test.ts`, “run page data > answers not found for every access denial of the transcript's owner check or event read”
  - With the bug back: `Counterexample: [{"status":"queued","finishedAt":null},{"data":null,"error":{"code":"PGRST301","message":"read failed"},"status":401},false]`
- Note: Second test for denials: 'run page data > answers not found for every access denial of the transcript's owner check or event read'. A transient failure of the owner check itself is not isolated, see elsewhere.

### 4b93c559-2: Runs filter options came only from the current page

- Fix: [`4b93c559`](https://github.com/anantjain-xyz/wallie-dev/commit/4b93c559e3b8dd9620d43fe307efae475c3db7b1) ([#819](https://github.com/anantjain-xyz/wallie-dev/pull/819))
- Invariant: For every applied session and stage filter that the scoped lookups can find, the filter controls and chips name them, whichever runs are on the current page.
- Root cause: picker-bound-to-page
- Test: `src/features/wallie/runs-list-data.invariants.test.tsx`, “Runs list page > names the applied session and stage whichever runs are on the current page”
  - With the bug back: `Counterexample: [{"factoryId":undefined,"page":[],"session":0,"sessions":1,"stage":null,"stages":249,"title":"Aaa"}]`

### 4b93c559-4: Benchmark capture was offered to people who cannot capture

- Fix: [`4b93c559`](https://github.com/anantjain-xyz/wallie-dev/commit/4b93c559e3b8dd9620d43fe307efae475c3db7b1) ([#819](https://github.com/anantjain-xyz/wallie-dev/pull/819))
- Invariant: For every run without a recorded context, and every run status, finish time and set of the viewer's factories, benchmark capture is offered exactly when the run is terminal and finished and the viewer manages the run's own active factory.
- Root cause: missing-permission-check
- Test: `src/features/wallie/run-inspector-data.invariants.test.ts`, “run page data > offers benchmark capture for a run without recorded context exactly when it finished and the viewer manages its active factory”
  - With the bug back: `AssertionError: expected { status: 'success', …(3) } to deeply equal { status: 'success', …(3) }`
- Note: Finite domain enumerated for runs without a recorded context, the case that hid the missing check.

### 4b93c559-5: Returning from a run lost the list filters and cursor

- Fix: [`4b93c559`](https://github.com/anantjain-xyz/wallie-dev/commit/4b93c559e3b8dd9620d43fe307efae475c3db7b1) ([#819](https://github.com/anantjain-xyz/wallie-dev/pull/819))
- Invariant: For every valid Runs list address of a workspace (any filters, factory and page), the back link of a run opened from the All runs table leads to that same list state.
- Root cause: state-lost-on-navigation
- Test: `src/features/wallie/runs-list-state.invariants.test.tsx`, “Returning from a run to the Runs list > leads back to the same filters, factory and page from every valid Runs list address”
  - With the bug back: `Counterexample: ["a",{"status":"queued"}]`

### 4bdd67f9-1: Archived factory's run still offers workflow controls

- Fix: [`4bdd67f9`](https://github.com/anantjain-xyz/wallie-dev/commit/4bdd67f9d88589d6a1185b8a68e125b48ce34465) ([#944](https://github.com/anantjain-xyz/wallie-dev/pull/944))
- Invariant: For every lifecycle status, manage permission, workflow link and subject, a read-only WorkflowInspectionPanel shows no pause, resume or cancel button and no settings link, and pressing every button it does show sends only reads. The run page renders it read-only exactly when the factory is archived, for a running, paused or canceled workflow.
- Root cause: missing-read-only-gate
- Test: `src/features/factory-workflows/workflow-inspection-panel.invariants.test.tsx`, “offers a read-only inspection no lifecycle action, no settings link and no way to send a change, whatever the workflow's state”
  - With the bug back: `Counterexample: [{"root":{"sessionId":"65690000-0000-4000-8000-000000000001","sessionNumber":41,"workspaceId":"65690000-0000-4000-8000-000000000002","factoryId":"65690000-0000-4000-8000-000000000003","graphRevisionId":"…`
- Test: `src/features/wallie/run-inspector.archived-workflow.invariants.test.tsx`, “offers workflow controls and settings on a run page only outside an archived factory ('running', archived: true)”
  - With the bug back: `AssertionError: expected { controls: 2, settings: 1 } to deeply equal { controls: +0, settings: +0 }`
- Test: `src/features/wallie/run-inspector.archived-workflow.invariants.test.tsx`, “offers workflow controls and settings on a run page only outside an archived factory ('paused', archived: true)”
  - With the bug back: `AssertionError: expected { controls: 2, settings: 1 } to deeply equal { controls: +0, settings: +0 }`

### 4ddb879b-2: Archived session's selected stage had no forced-colors indicator

- Fix: [`4ddb879b`](https://github.com/anantjain-xyz/wallie-dev/commit/4ddb879b7085920b01ab582d5950ad5af59ba8d4) ([#1028](https://github.com/anantjain-xyz/wallie-dev/pull/1028))
- Invariant: For every stage status, archived or not, the selected stage chip and only it has the forced-colors outline classes.
- Root cause: fix-missed-sibling-branch
- Test: `src/features/sessions/detail/stage-timeline.invariants.test.tsx`, “stage timeline chip invariants > outlines only the selected stage in forced colors, in every status, archived or not”
  - With the bug back: `AssertionError: completed, archived: true: expected [ false, false, false, false, …(5) ] to deeply equal [ true, false, false, false, …(5) ]`

### 4fa14699-2: Agents received GitHub tokens that could push and change pull requests

- Fix: [`4fa14699`](https://github.com/anantjain-xyz/wallie-dev/commit/4fa14699c8b9cdd215553c0124327cd3d08cc4d6) ([#580](https://github.com/anantjain-xyz/wallie-dev/pull/580))
- Invariant: Every purpose except execution gets read-only permissions, every use of mintSandboxRepositoryToken is a direct call with spelled-out purposes or an import, and only source-delivery.ts and publication-server.ts can ask it for execution.
- Root cause: excess-privilege-credential
- Test: `src/features/github/sandbox-token.invariants.test.ts`, “only trusted publication holds a token that can write > lets no module outside trusted publication ask mintSandboxRepositoryToken for the execution purpose”
  - With the bug back: `AssertionError: expected [ 'src/lib/pipeline/processor.ts' ] to deeply equal []`
- Test: `src/features/github/sandbox-token.invariants.test.ts`, “only trusted publication holds a token that can write > grants read-only permissions for every purpose except execution”
  - With the bug back: `Counterexample: [{"installationId":1,"owner":"_","repository":"a","repositoryId":undefined,"signalled":false}]`
- Note: Purposes are enumerated over generated repositories, and every call site is classified by the purposes its expression can take; an alias, an indirect use or an unclassified site fails.

### 4fa892f9-1: Onboarding footer stayed disabled after a step unmounted mid-save

- Fix: [`4fa892f9`](https://github.com/anantjain-xyz/wallie-dev/commit/4fa892f986c264d8f042b754fa5cc525c7f2780f) ([#1235](https://github.com/anantjain-xyz/wallie-dev/pull/1235))
- Invariant: For every sequence of step changes and editor mounts, reports and unmounts on the setup page, navigation is locked and leaving warns exactly according to the draft of the editor mounted now; and for every order in which the clears of earlier steps arrive late, an unsaved or pending draft of the step open now is kept.
- Root cause: stale-state-after-unmount
- Test: `src/features/onboarding/use-report-step-draft.invariants.test.tsx`, “OnboardingPageClient > locks navigation and warns before leaving only for the draft of the editor mounted now, whatever unmounted before”
  - With the bug back: `Counterexample: [[],false,[]]`
- Test: `src/features/onboarding/use-report-step-draft.invariants.test.tsx`, “applyStepDraftReport > keeps the draft of the step open now when an earlier step's clear arrives, however late”
  - With the bug back: `Counterexample: [["sandbox","pipeline"],[{"clearedAfter":0,"drafts":[{"dirty":false,"pending":false}]},{"clearedAfter":0,"drafts":[{"dirty":true,"pending":false}]},{"clearedAfter":0,"drafts":[{"dirty":false,"pending":fa…`
- Note: The first test runs the real page with the real reporting hook; only the step content is replaced, and every run includes a save that unmounts its own editor. React runs a clear before the next report, so the second half of the fix (ignoring a late clear from another step) cannot show in the page and is tested on the exported reducer.

### 4fb8bc38-2: Realtime pull request refresh on the board shows pull requests from another factory repository

- Fix: [`4fb8bc38`](https://github.com/anantjain-xyz/wallie-dev/commit/4fb8bc38bce415a5581766073f94b8a60585eca5) ([#660](https://github.com/anantjain-xyz/wallie-dev/pull/660))
- Invariant: For every session_pull_requests row, the realtime refresh keeps it on the card exactly when it has no repository or its repository is visible and belongs to the session's factory.
- Root cause: client-refresh-diverges-from-server-filter
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > keeps a live pull request on a card exactly when it has no repository or its repository belongs to the session's factory”
  - With the bug back: `Counterexample: ["factory-1",["hidden","none"]]`

### 4fc30fdf-2: Connector setup linked to #github and #linear anchors that no longer exist on the page

- Fix: [`4fc30fdf`](https://github.com/anantjain-xyz/wallie-dev/commit/4fc30fdf0d56791aba3fd80142bd0cef2ec5ac57) ([#1226](https://github.com/anantjain-xyz/wallie-dev/pull/1226))
- Invariant: In every connection state, each link in GitHub, Linear or Slack connector setup goes to that provider's section of Workspace integrations or to an element that is on the page.
- Root cause: dead-link
- Test: `src/features/factory-connectors/setup.invariants.test.tsx`, “ConnectorSetup > links github setup only to that provider's Workspace integrations section or to a section on this page”
  - With the bug back: `Counterexample: [{"provider":"github","installations":[],"selected":-1}]`
- Test: `src/features/factory-connectors/setup.invariants.test.tsx`, “ConnectorSetup > links linear setup only to that provider's Workspace integrations section or to a section on this page”
  - With the bug back: `Counterexample: [{"provider":"linear","installations":[],"selected":-1}]`
- Note: Covers connector setup only, one proof per provider that had a dead link. Whether an arbitrary hash link in the app has a target depends on the page that is composed around it, so there is no repository-wide scan.

### 50b65470-1: Verification polling had no timeout and could overlap

- Fix: [`50b65470`](https://github.com/anantjain-xyz/wallie-dev/commit/50b654709f47f7a408e8dd50fe1a4e4a8e4b694b) ([#929](https://github.com/anantjain-xyz/wallie-dev/pull/929))
- Invariant: For every pattern of status response delays, at most one request is in flight, every request is given up within 10 seconds and another follows, and an answer without a check is reported until a later answer carries one.
- Root cause: unbounded-wait
- Test: `src/features/onboarding/steps/verify-step.invariants.test.tsx`, “VerifyStep while a check runs > has at most one status request in flight, for any response delays”
  - With the bug back: `Counterexample: [2100,[]]`
- Test: `src/features/onboarding/steps/verify-step.invariants.test.tsx`, “VerifyStep while a check runs > gives up on every status request within 10 seconds and then asks again, for any response delays”
  - With the bug back: `Counterexample: [[],[]]`
- Test: `src/features/onboarding/steps/verify-step.invariants.test.tsx`, “VerifyStep while a check runs > shows an alert exactly while the latest answer carried no check, for any order of answers”
  - With the bug back: `Counterexample: [[],[]]`
- Note: Fake timers with generated delays, including requests that never answer. The three parts of the fix (overlap, time limit, silent empty answer) have one test and one proof each. The Settings sandbox check, factory checks and Cursor sign-in polls were read and have the same guards.

### 50b65470-2: Old expired-credential failure kept setup blocked after reconnecting

- Fix: [`50b65470`](https://github.com/anantjain-xyz/wallie-dev/commit/50b654709f47f7a408e8dd50fe1a4e4a8e4b694b) ([#929](https://github.com/anantjain-xyz/wallie-dev/pull/929))
- Invariant: For every failed Codex or Cursor check and every state of that provider's credential, setup asks to reconnect (in the check's text and as the recovery step) exactly when the failure was an expired credential and no connected credential was updated after the check.
- Root cause: stale-result-not-invalidated
- Test: `src/features/onboarding/verification-presentation.invariants.test.ts`, “getSetupVerificationChecklist > asks to reconnect after an expired-credential failure exactly while the credential was not renewed since”
  - With the bug back: `Counterexample: [{"connected":true,"expired":true,"provider":"codex","suffix":"Z","updatedAfterMs":1}]`
- Note: The record overstates the bug: 50b65470^ kept showing the old 'credential has expired, update it' text after a reconnect, but still let the check run again. The recovery step came with the same fix, so its guard has its own proof.

### 50b65470-3: Duplicate runtime variable names were silently merged

- Fix: [`50b65470`](https://github.com/anantjain-xyz/wallie-dev/commit/50b654709f47f7a408e8dd50fe1a4e4a8e4b694b) ([#929](https://github.com/anantjain-xyz/wallie-dev/pull/929))
- Invariant: For every list of entered variables with a repeated name, no write is sent and an error is shown.
- Root cause: silent-dedupe
- Outcome: **no-test**
- Reason: Code deleted in c4568d1cf (#1264): it removed the Agent step's whole 'Repository environment variables' section, including the duplicate check. The successor is Settings, WorkspaceSecretsPanel in src/features/settings/secrets-section.tsx, which has one name field and one value field and sends one POST per submit, so a list with a repeated name cannot be entered and there is nothing to merge; the old Map collapse cannot be put back without rebuilding the multi-row form. Searched src/features and src/components for other multi-row name/value editors and for `new Map(` over form rows: none.

### 50b65470-4: Runtime step save lost saved secrets and overwrote newer data

- Fix: [`50b65470`](https://github.com/anantjain-xyz/wallie-dev/commit/50b654709f47f7a408e8dd50fe1a4e4a8e4b694b) ([#929](https://github.com/anantjain-xyz/wallie-dev/pull/929))
- Invariant: For every set of edited agent limits, every set of page-data changes that land while the save is in flight, and every outcome (confirmed with the sent or with other values, refused, lost), the page data ends as those changes plus exactly the entries the server confirmed.
- Root cause: stale-closure
- Test: `src/features/onboarding/steps/runtime-step-editing.invariants.test.tsx`, “RuntimeStep > adds exactly the settings the server confirmed to whatever the page data became during the save”
  - With the bug back: `Counterexample: [[{"draft":"7","key":"concurrency_limit","label":"Concurrency","value":7}],["effort"],"confirmed",0]`
- Note: Covers the stale-closure half of the fix. The other half, a loop that saved several secrets and applied them only at the end, was deleted with the variables section in c4568d1cf; Settings now saves one secret per request and applies each with a functional update, and the agent settings go in one all-or-nothing request (a4ca016a test in runtime-step-batch-save.invariants.test.tsx).

### 50b65470-5: Repository profile response was applied to another repository

- Fix: [`50b65470`](https://github.com/anantjain-xyz/wallie-dev/commit/50b654709f47f7a408e8dd50fe1a4e4a8e4b694b) ([#929](https://github.com/anantjain-xyz/wallie-dev/pull/929))
- Invariant: For every order of analysis requests, answers (for the asked or for another repository) and selection changes made outside the step, the setup commands shown belong to the selected repository, and an answer for another repository is reported as a failure; an answer to a save is accepted only when it is for the repository that was saved.
- Root cause: missing-response-identity-check
- Test: `src/features/onboarding/steps/repository-step.invariants.test.tsx`, “the Repository step while analyses and selections interleave > shows setup commands only under the repository they came from, and reports an answer for another repository”
  - With the bug back: `Counterexample: ["other","repo-b",[]]`
- Test: `src/features/onboarding/steps/repository-step.invariants.test.tsx`, “the Repository step while analyses and selections interleave > accepts a save of the setup commands only when the answer is for the repository that was saved”
  - With the bug back: `Counterexample: ["repo-a","another","not_set_up"]`
- Note: The record is partly wrong: 50b65470^ already dropped a late answer when the selection had moved (selectedRepositoryIdRef). What it lacked was the check of the answer's own repository id, and the editor and save rendered any existing draft under the newly selected repository. Each part has its own proof.

### 50b65470-8: Setup steps displayed raw server error text

- Fix: [`50b65470`](https://github.com/anantjain-xyz/wallie-dev/commit/50b654709f47f7a408e8dd50fe1a4e4a8e4b694b) ([#929](https://github.com/anantjain-xyz/wallie-dev/pull/929))
- Invariant: For every internal message, whether thrown while rendering, thrown by a lost request or sent as an unrecognised body.error with any status, these ten places report their own failure text without it: step rendering, repository analysis, setup commands, the pipeline, agent settings, starting and following verification, setup progress, finishing setup, refreshing checks; and no text recorded by a failed sandbox check or connection test appears on the Verify step.
- Root cause: raw-error-leak
- Test: `src/features/onboarding/verification-presentation.errors.invariants.test.tsx`, “a failure during setup > is reported without the server’s or the exception’s own text: a step that throws while rendering”
  - With the bug back: `Counterexample: [{"detail":"duplicate key value violates unique constraint \"zqaaaaaaaa\"","status":null,"word":"zqaaaaaaaa"}]`
- Test: `src/features/onboarding/verification-presentation.errors.invariants.test.tsx`, “a failure during setup > is reported without the server’s or the exception’s own text: analyzing a repository”
  - With the bug back: `Counterexample: [{"detail":"duplicate key value violates unique constraint \"zqaaaaaaaa\"","status":400,"word":"zqaaaaaaaa"}]`
- Test: `src/features/onboarding/verification-presentation.errors.invariants.test.tsx`, “a failure during setup > is reported without the server’s or the exception’s own text: saving setup commands”
  - With the bug back: `Counterexample: [{"detail":"duplicate key value violates unique constraint \"zqaaaaaaaa\"","status":400,"word":"zqaaaaaaaa"}]`
- Test: `src/features/onboarding/verification-presentation.errors.invariants.test.tsx`, “a failure during setup > is reported without the server’s or the exception’s own text: saving agent settings”
  - With the bug back: `Counterexample: [{"detail":"duplicate key value violates unique constraint \"zqaaaaaaaa\"","status":400,"word":"zqaaaaaaaa"}]`
- Test: `src/features/onboarding/verification-presentation.errors.invariants.test.tsx`, “a failure during setup > is reported without the server’s or the exception’s own text: saving the pipeline”
  - With the bug back: `Counterexample: [{"detail":"duplicate key value violates unique constraint \"zqaaaaaaaa\"","status":400,"word":"zqaaaaaaaa"}]`
- Test: `src/features/onboarding/verification-presentation.errors.invariants.test.tsx`, “a failure during setup > is reported without the server’s or the exception’s own text: starting verification”
  - With the bug back: `Counterexample: [{"detail":"duplicate key value violates unique constraint \"zqaaaaaaaa\"","status":400,"word":"zqaaaaaaaa"}]`
- Test: `src/features/onboarding/verification-presentation.errors.invariants.test.tsx`, “a failure during setup > is reported without the server’s or the exception’s own text: following a running verification”
  - With the bug back: `Counterexample: [{"detail":"duplicate key value violates unique constraint \"zqaaaaaaaa\"","status":400,"word":"zqaaaaaaaa"}]`
- Test: `src/features/onboarding/verification-presentation.errors.invariants.test.tsx`, “a failure during setup > is reported without the server’s or the exception’s own text: saving setup progress”
  - With the bug back: `Counterexample: [{"detail":"duplicate key value violates unique constraint \"zqaaaaaaaa\"","status":400,"word":"zqaaaaaaaa"}]`
- Test: `src/features/onboarding/verification-presentation.errors.invariants.test.tsx`, “a failure during setup > is reported without the server’s or the exception’s own text: finishing setup”
  - With the bug back: `Counterexample: [{"detail":"duplicate key value violates unique constraint \"zqaaaaaaaa\"","status":400,"word":"zqaaaaaaaa"}]`
- Test: `src/features/onboarding/verification-presentation.errors.invariants.test.tsx`, “a failure during setup > is reported without the server’s or the exception’s own text: refreshing the checks”
  - With the bug back: `Counterexample: [{"detail":"duplicate key value violates unique constraint \"zqaaaaaaaa\"","status":400,"word":"zqaaaaaaaa"}]`
- Test: `src/features/onboarding/verification-presentation.errors.invariants.test.tsx`, “a failure during setup > keeps what the last sandbox check or connection test recorded off the Verify step, naming the failed check instead”
  - With the bug back: `Counterexample: [{"detail":"duplicate key value violates unique constraint \"zqaaaaaaaa\"","status":400,"word":"zqaaaaaaaa"},[],"check"]`
- Note: The ten places in the onboarding feature where the fix stopped showing an error message and that still exist; a refused and a lost request leaked separately, so each has its own proof. The fix also stopped the Verify step from printing the stored check error, capability details and connection error, which the last test covers with one proof each. Recognised messages are mapped to fixed copy and are out of scope.

### 50b65470-9: GitHub panel reported success for a missing install URL or suspended install

- Fix: [`50b65470`](https://github.com/anantjain-xyz/wallie-dev/commit/50b654709f47f7a408e8dd50fe1a4e4a8e4b694b) ([#929](https://github.com/anantjain-xyz/wallie-dev/pull/929))
- Invariant: For every install response the panel shows an error exactly when the response is refused or its installUrl is missing, null or empty; for every refresh response it says 'Repositories refreshed' exactly when the response succeeds and the returned installation is not suspended.
- Root cause: unvalidated-write-receipt
- Test: `src/features/github/github-connection-panel.invariants.test.tsx`, “shows an error for every install response that is refused or has no install URL, and none otherwise”
  - With the bug back: `Counterexample: [{},200,"onboarding"]`
- Test: `src/features/github/github-connection-panel.invariants.test.tsx`, “says repositories were refreshed exactly when the refresh succeeds and the installation it returns is not suspended”
  - With the bug back: `Counterexample: [false,true,200,"onboarding"]`
- Note: Bodies, status codes and both page variants are generated and driven through the rendered panel.

### 50ec0152-1: A selected onboarding step hides whether it is done

- Fix: [`50ec0152`](https://github.com/anantjain-xyz/wallie-dev/commit/50ec0152d39ccf8ee86ac7b3ce9f60de29ba9519) ([#442](https://github.com/anantjain-xyz/wallie-dev/pull/442))
- Invariant: For every stored onboarding progress, each step has the same displayState whichever step is selected, and exactly the selected step is active.
- Root cause: single-enum-for-independent-facts
- Test: `src/features/onboarding/flow.invariants.test.ts`, “getOnboardingStepRailItems > selecting a step never changes whether that step or any other shows as completed, skipped or open”
  - With the bug back: `Counterexample: [{"completedSteps":[],"currentStep":"github","skippedSteps":[],"status":"not_started"}]`

### 524638b3-1: Cached PR diff shown after the reviewed revision changed

- Fix: [`524638b3`](https://github.com/anantjain-xyz/wallie-dev/commit/524638b3ac2c6da4a796e26403a1a0ea02ae1a1c) ([#599](https://github.com/anantjain-xyz/wallie-dev/pull/599))
- Invariant: For every sequence of (session, PR, head, base) changes, a diff loaded for one tuple is never shown for another, and any shown diff whose head or base differs from the verified one is flagged.
- Root cause: stale-cache-key
- Test: `src/features/sessions/detail/session-review-diff.invariants.test.tsx`, “code changes in the delivery panel > drops a loaded diff when the session, pull request, head or base changes, and flags a diff of any other head or base”
  - With the bug back: `Counterexample: [{"base":"a","head":"a","pr":1,"session":1},[{"change":{"base":"b"},"served":{"base":"a","head":"a"}},{"change":{"base":"a"},"served":{"base":"a","head":"a"}}]]`

### 524ecf6e-1: Scorer trends picker showed another revision when the current one was not on the page

- Fix: [`524ecf6e`](https://github.com/anantjain-xyz/wallie-dev/commit/524ecf6eec46279562e26cf924c2942c8e2512e3) ([#767](https://github.com/anantjain-xyz/wallie-dev/pull/767))
- Invariant: For every selected cohort and every page of cohorts, the cohort picker names and submits that cohort when the page lists it, and otherwise names and submits one the page does list.
- Root cause: stale-derived-state
- Test: `src/features/factory-scorers/scorer-trends.invariants.test.tsx`, “scorer trends invariants > names and submits the charted cohort when the page of cohorts lists it, and otherwise one the page does list”
  - With the bug back: `Counterexample: [[0],null]`
- Note: The revision picker this fix was about was removed in #1349. The test holds the cohort picker, which the same fix changed in the same way.

### 538797f9-1: Publishing or rolling back a factory definition left stale session-creation options cached

- Fix: [`538797f9`](https://github.com/anantjain-xyz/wallie-dev/commit/538797f92f45b41c8d7b2fb4fe5527ffc3c4b8b3) ([#740](https://github.com/anantjain-xyz/wallie-dev/pull/740))
- Invariant: For every publish, routing activation and rollback in the definition editor, after any explicitly rejected attempts, conflicts included, the session-repository change event for the workspace is sent once per activation the editor confirmed by reading the release back, before the editor reports success, and never for a rejected attempt.
- Root cause: missing-cache-invalidation
- Test: `src/features/factory-definition/definition-editor.writes.invariants.test.tsx`, “definition editor writes > announces changed session repositories for the workspace once per publish it confirmed by reading the release back, before saying so, and never for a rejected one”
  - With the bug back: `Counterexample: [[],"receipt"]`
- Test: `src/features/factory-definition/definition-editor.writes.invariants.test.tsx`, “definition editor writes > announces changed session repositories for the workspace once per rollback it confirmed by reading the release back, before saying so, and never for a rejected one”
  - With the bug back: `Counterexample: [[],"receipt"]`
- Note: Covers the definition editor's own activations. Setup writes and other pages are outside the invariant; one other page violates it (see elsewhere).

### 53bcfe7f-1: Invisible link covered session row controls

- Fix: [`53bcfe7f`](https://github.com/anantjain-xyz/wallie-dev/commit/53bcfe7fbab76d6c0a5fe0373df206cbbab4c44b) ([#275](https://github.com/anantjain-xyz/wallie-dev/pull/275))
- Invariant: For every session row, the only link to the session is the title link with the title as its text, and every link in the row shows text of its own and is not absolutely positioned.
- Root cause: overlay-intercepts-input
- Test: `src/features/sessions/list/session-ledger-row.invariants.test.tsx`, “a row of the Sessions list > links to its session only through its visible title, and every link in it shows text of its own”
  - With the bug back: `Counterexample: [{"archivedAt":null,"createdAt":"2026-12-01T10:00:00.000Z","currentArtifactVersion":1,"currentStageId":"stage","currentStageName":"a","currentStagePosition":1,"currentStageSlug":"build","id":"session","l…`

### 53e0554f-2: Panel tells the user to enter a code when no code is known

- Fix: [`53e0554f`](https://github.com/anantjain-xyz/wallie-dev/commit/53e0554ffe2db2a1879e18b088d5ca5536316c1b) ([#132](https://github.com/anantjain-xyz/wallie-dev/pull/132))
- Invariant: For every ChatGPT sign-in state, with and without a code and a verification link, the panel says "Enter this code" only while it shows a non-empty code.
- Root cause: null-state-not-handled
- Test: `src/features/settings/codex-connection-panel.invariants.test.tsx`, “Codex access panel > asks for a ChatGPT code only while showing one, for every sign-in state with and without a code”
  - With the bug back: `AssertionError: expected [ { status: 'prompted', …(1) }, …(3) ] to deeply equal []`

### 54fde8b3-1: New session dialog dropped its factory choices when a refresh failed

- Fix: [`54fde8b3`](https://github.com/anantjain-xyz/wallie-dev/commit/54fde8b3ebf0fd4b4eb5feef6064c7c37b45eaad) ([#1045](https://github.com/anantjain-xyz/wallie-dev/pull/1045))
- Invariant: For every scope and every sequence of loaded, failed, pending and late factory lists, reopenings, reloads, page changes and shell updates, the New session dialog offers the latest list it was given or loaded, and once that list is not empty it reports neither loading nor an error.
- Root cause: refresh-failure-discards-good-data
- Test: `src/features/sessions/creation-destination.invariants.test.tsx`, “useSessionCreationDestination > offers the latest factory list it was given or loaded, without an error, through every pending, failed or repeated load once that list is not empty”
  - With the bug back: `Counterexample: [{"kind":"all"},undefined,[],[{"id":"bench","name":"Bench"}]]`
- Test: `src/components/app-shell/shell-header.invariants.test.tsx`, “New session in the application shell > offers every active factory the shell knows while the dialog's own list is loading or has failed”
  - With the bug back: `Counterexample: [[{"canManage":true,"id":"factory-0","isDefault":true,"name":"aaaa","status":"active"},{"canManage":true,"id":"factory-1","isDefault":false,"name":"aaab","status":"active"}],() => Promise.reject(new Type…`
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > reads the factory list again after a refusal exactly when it says the factory is archived, denied or missing, and stops offering a factory that is gone”
  - With the bug back: `Counterexample: [[],{"code":"factory_archived","status":409}]`
- Note: The other parts of the fix have their own tests and proofs: the shell passes its factories (src/components/app-shell/shell-header.invariants.test.tsx, "New session in the application shell > offers every active factory the shell knows while the dialog's own list is loading or has failed"), and an archived, denied or missing factory reloads the list (src/features/sessions/create-session-dialog.invariants.test.tsx, "New session dialog > reads the factory list again after a refusal exactly when it says the factory is archived, denied or missing, and stops offering a factory that is gone").

### 56699755-1: Route progress ends before the new page is usable

- Fix: [`56699755`](https://github.com/anantjain-xyz/wallie-dev/commit/56699755d24bab7213497fd1f4b25669aa9d4d96) ([#427](https://github.com/anantjain-xyz/wallie-dev/pull/427))
- Invariant: For every order of URL commits, same-URL commits, skeletons, content and long waits, route progress keeps running until a committed route shows non-skeleton content, and it stops then.
- Root cause: completion-signalled-early
- Test: `src/components/ui/route-progress.invariants.test.tsx`, “route progress invariants > runs until a committed route shows content, and always stops then, for every order of events”
  - With the bug back: `Counterexample: [[],[]]`

### 57ca27dd-2: Routing preview called a stage without a rule "Escalated"

- Fix: [`57ca27dd`](https://github.com/anantjain-xyz/wallie-dev/commit/57ca27ddab58ebf9ba196ea71daceeae57338492) ([#1022](https://github.com/anantjain-xyz/wallie-dev/pull/1022))
- Invariant: For every routing decision a per-stage policy can return (every escalation reason and every selection source), the preview heading is 'No rule for this stage' exactly for unmatched_class and no_rule, and 'Escalated' only for the other escalation reasons.
- Root cause: distinct-states-share-label
- Test: `src/features/factory-definition/routing-preview.invariants.test.tsx`, “heads a per-stage decision escalated for no_rule as unruled only without a rule, and Escalated only when a rule escalated”
  - With the bug back: `AssertionError: expected 'Escalated' to deeply equal 'No rule for this stage'`
- Test: `src/features/factory-definition/routing-preview.invariants.test.tsx`, “heads a per-stage decision escalated for unmatched_class as unruled only without a rule, and Escalated only when a rule escalated”
  - With the bug back: `AssertionError: expected 'Escalated' to deeply equal 'No rule for this stage'`

### 57ca27dd-3: Stage runtime hint claimed a rule that does not exist

- Fix: [`57ca27dd`](https://github.com/anantjain-xyz/wallie-dev/commit/57ca27ddab58ebf9ba196ea71daceeae57338492) ([#1022](https://github.com/anantjain-xyz/wallie-dev/pull/1022))
- Invariant: For every per-stage routing policy and every stage slug, the runtime hint says the stage is routed by a rule if and only if the policy has a rule for the task class with that slug.
- Root cause: message-ignores-actual-state
- Test: `src/features/factory-definition/stage-runtime.invariants.test.ts`, “says a stage is routed by a rule exactly when a per-stage policy has a rule for the class named after it”
  - With the bug back: `Counterexample: [[{"slug":"aaa","ruled":true},{"slug":"aab","ruled":false}],"other-aaaa"]`

### 57ca27dd-4: Two routing targets had the same label in the new session dialog

- Fix: [`57ca27dd`](https://github.com/anantjain-xyz/wallie-dev/commit/57ca27ddab58ebf9ba196ea71daceeae57338492) ([#1022](https://github.com/anantjain-xyz/wallie-dev/pull/1022))
- Invariant: For every set of routing targets that share role, model, harness and runtime and whose definition revisions differ in their first eight characters, the routing override picker lists as many different names as options, stage scoped or not.
- Root cause: ambiguous-option-label
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > gives routing override choices different names whenever the first eight characters of their definition revisions differ”
  - With the bug back: `Counterexample: [{"harness":"codex","modelKey":"openai/gpt-5.5","target":"primary","workerRuntime":"node"},["00000000-0000-1000-8000-000000000000","00000001-0000-1000-8000-000000000000"],false]`
- Note: Revisions are shown by their first eight characters, so two that share those still look the same; the invariant excludes that (random UUIDs collide with odds of about one in four billion).

### 57e4fd1e-1: Scorer page fails entirely when release state cannot be read

- Fix: [`57e4fd1e`](https://github.com/anantjain-xyz/wallie-dev/commit/57e4fd1ee3fe1b12c51dc77870b4a6257d9b679c) ([#984](https://github.com/anantjain-xyz/wallie-dev/pull/984))
- Invariant: For every step of the release read that fails, the scorer detail still loads the scorer, its history and the opened revision, and marks only the release as unavailable.
- Root cause: optional-read-fails-page
- Test: `src/features/factory-scorers/scorer-pages-data.invariants.test.ts`, “scorer detail data invariants > loads the scorer, its history and the opened revision when any step of reading the release fails, and marks only the release unavailable”
  - With the bug back: `Counterexample: ["activation answers an error",1,null,null,false]`
- Note: Each query of the release read fails in turn, by error result or by rejection.

### 598e6b58-1: A rejected stage read "Waiting for a run"

- Fix: [`598e6b58`](https://github.com/anantjain-xyz/wallie-dev/commit/598e6b5886c3745c65f8f9fec8066566cb572996) ([#1056](https://github.com/anantjain-xyz/wallie-dev/pull/1056))
- Invariant: For every phase, archived flag, run and recorded failure, the current stage reads Changes requested exactly when it is rejected in an unarchived session with no active, failed or stopped run, and no other stage ever does.
- Root cause: message-ignores-actual-state
- Test: `src/features/sessions/detail/stage-timeline.invariants.test.tsx`, “stage timeline status invariants > says Changes requested exactly when the current stage is rejected with no active, failed or stopped run”
  - With the bug back: `AssertionError: {"archived":false,"failureRecorded":false,"phaseStatus":"rejected","run":null}: expected false to be true // Object.is equality`

### 5a20a509-1: Scorer draft values were lost on scale switch or rerender

- Fix: [`5a20a509`](https://github.com/anantjain-xyz/wallie-dev/commit/5a20a509edacbc499c9ea623eac137548cdeda14) ([#829](https://github.com/anantjain-xyz/wallie-dev/pull/829))
- Invariant: For every sequence of field edits, scale switches and rerenders, returning to a scale shows the values last entered for it.
- Root cause: uncontrolled-draft-lost
- Test: `src/features/factory-scorers/scorer-form.drafts.invariants.test.tsx`, “scorer form draft invariants > shows the values last entered for a scale when the form returns to it, in any order of edits, scale switches and rerenders”
  - With the bug back: `Counterexample: [false,[{"type":"rerender"}],[0,0],{"field":"Minimum score","type":"number","value":"0"}]`
- Note: A small model holds the last value of every scoring field, for both the create and the revise form.

### 5a20a509-3: A dirty scorer draft was discarded by navigation without a prompt

- Fix: [`5a20a509`](https://github.com/anantjain-xyz/wallie-dev/commit/5a20a509edacbc499c9ea623eac137548cdeda14) ([#829](https://github.com/anantjain-xyz/wallie-dev/pull/829))
- Invariant: For every sequence of edits and attempts to leave through a guarded scorer link, the factory picker or a page unload, unsaved rubric edits are kept until discarding is confirmed, and a clean form asks nothing.
- Root cause: unsaved-changes-unguarded
- Test: `src/features/factory-scorers/scorer-draft-guard.invariants.test.tsx`, “scorer draft guard invariants > keeps unsaved rubric edits until discarding is confirmed when a guarded scorer link is followed, the factory changes or the page unloads”
  - With the bug back: `Counterexample: ["create",[{"discard":false,"text":"Stricter","way":"back"}]]`
- Note: The invariant names three routes. `src/features/factories/use-factory-page-leave-guard.invariants.test.tsx` covers links, workspace navigation and browser Back for this and the other Factory editors.

### 5b549d13-1: Unscoped Sessions was unavailable when the default factory was inaccessible

- Fix: [`5b549d13`](https://github.com/anantjain-xyz/wallie-dev/commit/5b549d13d1f7efbbbaeba2d04e88e4476a3df11b) ([#834](https://github.com/anantjain-xyz/wallie-dev/pull/834))
- Invariant: For every set of visible factories, an unscoped Sessions request resolves to an active visible factory, or to all factories when none is active, and never to unavailable.
- Root cause: default-not-access-checked
- Test: `src/features/factories/factory-selection.invariants.test.ts`, “factory selection invariants > opens an unscoped Sessions list on an active visible factory, or on all factories when none is active”
  - With the bug back: `Counterexample: [[]]`
- Note: The page's own choice moved into resolveWorkspaceScope, which is what the test calls.

### 5b549d13-2: An undecodable Sessions cursor looked like an empty older page

- Fix: [`5b549d13`](https://github.com/anantjain-xyz/wallie-dev/commit/5b549d13d1f7efbbbaeba2d04e88e4476a3df11b) ([#834](https://github.com/anantjain-xyz/wallie-dev/pull/834))
- Invariant: For every cursor string and sort, the loaded page's query state holds the cursor exactly when it decodes to a position (session id and update time) for that sort; otherwise the first page is queried and the cursor is dropped.
- Root cause: invalid-input-retained
- Test: `src/features/sessions/list/data.invariants.test.tsx`, “the cursor of the Sessions list > stays in the page's query state exactly when it names a position for the current sort, and is otherwise neither queried nor kept”
  - With the bug back: `Counterexample: [{"at":{"id":"bca21e86-ffe3-8fff-8000-0006fdb99352","number":7,"updatedAt":"2028-06-26T15:00:02.139Z"},"raw":"eyJpZCI6ImJjYTIxZTg2LWZmZTMtOGZmZi04MDAwLTAwMDZmZGI5OTM1MiIsIm51bWJlciI6NywidXBkYXRlZEF0IjoiM…`

### 5b549d13-3: Row hidden state leaked across scopes in the Sessions list

- Fix: [`5b549d13`](https://github.com/anantjain-xyz/wallie-dev/commit/5b549d13d1f7efbbbaeba2d04e88e4476a3df11b) ([#834](https://github.com/anantjain-xyz/wallie-dev/pull/834))
- Invariant: For every sequence of archive, unarchive, undo, refresh and scope change over the sessions of a list page, with confirmed, refused and lost answers, each list refresh shows exactly the sessions the server lists for the scope; and in every scope a row that leaves the list on archive or unarchive hands focus to the search field. When renaming ends, saved or given up, the title link has the focus.
- Root cause: stale-derived-state
- Test: `src/features/sessions/list/session-row-actions.invariants.test.tsx`, “a session in the Sessions list > is shown after every list refresh exactly when the server lists it for the scope, whatever was archived, unarchived, undone or refused before, and leaves the active and archived lists as soon as its change is confirmed”
  - With the bug back: `Counterexample: [1,[{"kind":"scope","scope":"all"}]]`
- Test: `src/features/sessions/list/session-row-actions.invariants.test.tsx`, “a session in the Sessions list > hands the keyboard to the search field when archiving or unarchiving takes away the row that had it, in every scope that drops the row”
  - With the bug back: `AssertionError: expected <body style><div>…(2)</div></body> to be <input …(11)></input> // Object.is equality`
- Test: `src/features/sessions/list/session-row-actions.invariants.test.tsx`, “a session in the Sessions list > hands the keyboard back to the title link when renaming ends, whether a new or the same title was saved or it was given up, in every scope”
  - With the bug back: `AssertionError: all, save, Session: expected <body style><div>…(2)</div></body> to be <a data-list-nav-target …(3)></a> // Object.is equality`

### 5cb4f7de-3: Provider access checks and removals can hang forever

- Fix: [`5cb4f7de`](https://github.com/anantjain-xyz/wallie-dev/commit/5cb4f7de22f2b9fa68eedfefaadd8fd8e4e7e7d6) ([#927](https://github.com/anantjain-xyz/wallie-dev/pull/927))
- Invariant: Every status check of the four provider panels, every credential removal and every personal app disconnect ends within ACCESS_REQUEST_TIMEOUT_MS and has its signal aborted then, wherever the response or body stalls; the shared wrapper passes on an earlier result unchanged.
- Root cause: missing-timeout
- Test: `src/features/settings/access-request-deadline.invariants.test.tsx`, “provider access requests > settle with their own result before the deadline and are aborted and rejected at it otherwise”
  - With the bug back: `Counterexample: [null,false]`
- Test: `src/features/settings/access-request-deadline.invariants.test.tsx`, “provider access requests > end every provider's status check at the deadline, wherever the server stalls”
  - With the bug back: `Counterexample: ["Claude Code","response",0]`
- Test: `src/features/settings/access-request-deadline.invariants.test.tsx`, “provider access requests > end a credential removal at the deadline when the server never answers”
  - With the bug back: `Counterexample: [0]`
- Test: `src/features/settings/access-request-deadline.invariants.test.tsx`, “provider access requests > end an app disconnect at the deadline, wherever the server stalls”
  - With the bug back: `Counterexample: ["response",200,0]`
- Note: Saves and sign-in starts are outside the invariant: they still have no deadline (see elsewhere).

### 5cb4f7de-4: Older provider status response overwrites a newer one

- Fix: [`5cb4f7de`](https://github.com/anantjain-xyz/wallie-dev/commit/5cb4f7de22f2b9fa68eedfefaadd8fd8e4e7e7d6) ([#927](https://github.com/anantjain-xyz/wallie-dev/pull/927))
- Invariant: For every order in which overlapping status checks answer, the hook shows and reports only the result of the latest check or change; and the Cursor panel always shows the most recently checked status the page has passed.
- Root cause: stale-response-overwrites-newer
- Test: `src/features/settings/provider-access-status.invariants.test.tsx`, “provider access status > shows and reports only the latest check or change, in whatever order overlapping checks answer”
  - With the bug back: `Counterexample: [[{"kind":"check","keep":false},{"kind":"check","keep":false},{"kind":"answer","keep":false,"pick":0,"clock":0,"ok":true},{"kind":"answer","keep":false,"pick":0,"clock":0,"ok":false}]]`
- Test: `src/features/settings/provider-access-status.invariants.test.tsx`, “provider access status > keeps the most recently checked Cursor account, in whatever order the page passes statuses”
  - With the bug back: `Counterexample: [[2,0]]`
- Note: checkedAt does not order responses to requests: the latest request wins whatever its checkedAt. checkedAt orders only statuses handed in by the page.

### 5d1b88ed-1: Pipeline board never recovers missed live updates

- Fix: [`5d1b88ed`](https://github.com/anantjain-xyz/wallie-dev/commit/5d1b88ed21b80e2909e3ccd1527e912c1f01a526) ([#425](https://github.com/anantjain-xyz/wallie-dev/pull/425))
- Invariant: For every gap in live updates (channel error, resubscription, hidden tab, offline) and every set of changes missed in it, the board ends equal to the server's board plus the session changes seen after that board was requested (lanes within one page).
- Root cause: missed-event-no-reconcile
- Test: `src/features/pipeline/pipeline-page-client.realtime.invariants.test.tsx`, “pipeline page realtime invariants > ends a gap in live updates with the server's board plus the changes seen since that board was requested, in lanes of one page”
  - With the bug back: `Counterexample: ["channel error",[0,0,1],[{"kind":"insert","offPage":false,"pick":0,"stage":0}],[]]`

### 5d1b88ed-2: Out-of-order PR lookups overwrite newer links

- Fix: [`5d1b88ed`](https://github.com/anantjain-xyz/wallie-dev/commit/5d1b88ed21b80e2909e3ccd1527e912c1f01a526) ([#425](https://github.com/anantjain-xyz/wallie-dev/pull/425))
- Invariant: For every order in which overlapping pull request lookups finish, only the lookup issued last for a session can change its card, a lookup issued before a board reload never replaces the reload's links, and the board reloads when the last lookup of a session failed.
- Root cause: stale-async-result-applied
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > shows the pull requests of the lookup issued last for each session, for lookups that all succeed in any order, and reloads the board exactly when that one fails”
  - With the bug back: `Counterexample: [[{"fails":false,"session":0},{"fails":false,"session":1},{"fails":false,"session":1}],Stream(528,495,163…)]`
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > shows the pull requests of the lookup issued last for each session, for lookups that may fail in any order, and reloads the board exactly when that one fails”
  - With the bug back: `Counterexample: [[{"fails":false,"session":0},{"fails":true,"session":1},{"fails":false,"session":0}],Stream(572,425,794…)]`
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > ends a board reload with its own pull requests unless a later lookup answered, whatever the order they finish in”
  - With the bug back: `Counterexample: [1,0,Stream(954,132…)]`

### 5debaf83-1: Wallie never animated after reduced motion was turned off

- Fix: [`5debaf83`](https://github.com/anantjain-xyz/wallie-dev/commit/5debaf83b5751af9a83cd6e8344961e539c7a2de) ([#1177](https://github.com/anantjain-xyz/wallie-dev/pull/1177))
- Invariant: For every initial state and every sequence of changes to the system setting, the app setting and whether Wallie is on screen, a frame is scheduled exactly when a mounted Wallie is on screen and neither setting reduces motion.
- Root cause: missing-subscription-on-early-return
- Test: `src/components/shared/wallie.invariants.test.tsx`, “Wallie > animates exactly while one is on screen and neither the system nor the app reduces motion, through every change of either setting”
  - With the bug back: `Counterexample: [false,true,[]]`

### 602aa53a-3: Client accepted malformed phase-mutation results

- Fix: [`602aa53a`](https://github.com/anantjain-xyz/wallie-dev/commit/602aa53a403693f911213bd87dc39be9d632f06f) ([#925](https://github.com/anantjain-xyz/wallie-dev/pull/925))
- Invariant: For every JSON body, isSessionPhaseMutationResult returns true for a complete result and false when any one of the required fields (archivedAt null-or-string, artifactVersion, currentStage and its fields, currentStageId equal to currentStage.id, id, phaseStatus one of the four statuses, rejectionCount, updatedAt) is missing or has another type.
- Root cause: weak-response-validation
- Test: `src/features/sessions/client.invariants.test.ts`, “isSessionPhaseMutationResult > accepts a complete result and rejects it once any one required field is missing or mistyped, including an unknown phase status or a non-string archive time”
  - With the bug back: `Counterexample: [{"archivedAt":null,"artifactVersion":0,"currentStage":{"description":"00000000-0000-1000-8000-000000000000","id":"","name":"","position":0,"slug":""},"id":"","phaseStatus":"in_progress","rejectionCount"…`
- Note: The entry claimed archivedAt must be a valid timestamp; HEAD (and the fix) only require null or a string, so the invariant says that. Optional receipt fields (feedbackBatchId, revision\*) are not checked by the guard and not claimed.

### 602aa53a-4: Archive and Stop accepted a response for a different session

- Fix: [`602aa53a`](https://github.com/anantjain-xyz/wallie-dev/commit/602aa53a403693f911213bd87dc39be9d632f06f) ([#925](https://github.com/anantjain-xyz/wallie-dev/pull/925))
- Invariant: For every archive, unarchive or Stop answer that is otherwise well formed, the session is changed only if the answer names the requested session: mutateSessionArchive resolves iff id equals the requested id, and the session page treats the run as stopped iff the /cancel answer has the open session id.
- Root cause: missing-response-identity-check
- Test: `src/features/sessions/client.invariants.test.ts`, “archive responses > are accepted, for archive and unarchive alike, only when they name the requested session”
  - With the bug back: `Counterexample: ["00000000-0000-1000-8000-000000000000","00000000-0000-1000-8000-000000000001",null,"in_progress","2000-01-01T00:00:00.000Z"]`
- Test: `src/features/sessions/detail/session-detail-page-client.invariants.test.tsx`, “session page > treats a run as stopped only when the answer to Stop names the open session”
  - With the bug back: `Counterexample: ["","00000000-0000-1000-8000-000000000000",0]`
- Note: Two tests, one per part of the fix: the archive client and, in src/features/sessions/detail/session-detail-page-client.invariants.test.tsx ("session page > treats a run as stopped only when the answer to Stop names the open session"), the Stop button. The claim is limited to these mutations; approve and reject already compared the id, title and stage reads still do not (see elsewhere).

### 602aa53a-5: Approval success was shown although the session had not advanced

- Fix: [`602aa53a`](https://github.com/anantjain-xyz/wallie-dev/commit/602aa53a403693f911213bd87dc39be9d632f06f) ([#925](https://github.com/anantjain-xyz/wallie-dev/pull/925))
- Invariant: For every phase and stage in the answer, an approval is reported as done exactly when the session is approved or its current stage is no longer the approved one; every other answer is reported as not confirmed.
- Root cause: unvalidated-write-receipt
- Test: `src/features/sessions/detail/session-detail-page-client.review.invariants.test.tsx`, “session decisions > reports an approval as done only when the answer has left the approved stage or completed the session: awaiting_review on stage 0”
  - With the bug back: `AssertionError: expected true to be false // Object.is equality`

### 602aa53a-6: Already-created session was treated as a retryable failure

- Fix: [`602aa53a`](https://github.com/anantjain-xyz/wallie-dev/commit/602aa53a403693f911213bd87dc39be9d632f06f) ([#925](https://github.com/anantjain-xyz/wallie-dev/pull/925))
- Invariant: For every failure status 400-599 and every creation error code, createSessionFromClient throws one of its final-refusal errors exactly when the status is 4xx other than 408; in particular a 409 session_request_conflict is final and keeps its code, and every 5xx or 408 stays unconfirmed.
- Root cause: error-misclassification
- Test: `src/features/sessions/client.invariants.test.ts`, “createSessionFromClient > reports a refusal as final for every 4xx answer but a timeout, a request conflict included, and as unconfirmed for every other failure”
  - With the bug back: `Counterexample: [400,null]`

### 602aa53a-7: Rejected replay discarded the unconfirmed create attempt

- Fix: [`602aa53a`](https://github.com/anantjain-xyz/wallie-dev/commit/602aa53a403693f911213bd87dc39be9d632f06f) ([#925](https://github.com/anantjain-xyz/wallie-dev/pull/925))
- Invariant: For every sequence of failed create answers, in the foreground and background submission paths, once an answer leaves a request unconfirmed the dialog resends that identical request, whatever other refusals follow, until a request conflict, changed-options or changed-images answer releases it; the next request then has a new id.
- Root cause: unconfirmed-state-cleared-early
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > keeps replaying one unconfirmed request, in the foreground and in the background, until a conflict or a changed-options or changed-images answer releases it”
  - With the bug back: `Counterexample: [[],"denied"]`
- Note: The entry named only success and conflict as releases; HEAD also releases on session_options_changed and session_attachments_changed, so those are in the invariant. Success closes the dialog and is not in the generated sequences.

### 602aa53a-8: Lost verification acknowledgement stopped evidence polling

- Fix: [`602aa53a`](https://github.com/anantjain-xyz/wallie-dev/commit/602aa53a403693f911213bd87dc39be9d632f06f) ([#925](https://github.com/anantjain-xyz/wallie-dev/pull/925))
- Invariant: For every response to Refresh verification and every reloaded evidence status, the panel polls exactly when a queued:true receipt arrived or, for an unconfirmed request, the reloaded evidence is pending or claimed; otherwise an unconfirmed request without a new observation says it was not confirmed.
- Root cause: unconfirmed-write-reported-as-failed
- Test: `src/features/sessions/detail/session-review-evidence.notices.invariants.test.tsx`, “delivery readiness notices > keeps polling after Refresh verification exactly when a receipt or the reloaded evidence says it is queued, and reports only what is known”
  - With the bug back: `Counterexample: ["lost","pending",false]`

### 602aa53a-9: Rejection reported only success or failure and lost drafts could be resent

- Fix: [`602aa53a`](https://github.com/anantjain-xyz/wallie-dev/commit/602aa53a403693f911213bd87dc39be9d632f06f) ([#925](https://github.com/anantjain-xyz/wallie-dev/pull/925))
- Invariant: For every answer to a rejection, it is called refused only for an explicit client-error refusal; when the answer is lost, late, a server error or unreadable it is called not confirmed and the retry resends the identical submission.
- Root cause: boolean-hides-unknown-outcome
- Test: `src/features/sessions/detail/session-detail-page-client.review.invariants.test.tsx`, “session decisions > calls a rejection refused only when the server said so, and offers to retry the same submission whenever its fate is unknown”
  - With the bug back: `Counterexample: [{"answer":() => new Response(null, { status: 503 }),"kind":"unknown"}]`

### 6162a3e8-1: All-factories stage filter was labelled with one factory's stage name

- Fix: [`6162a3e8`](https://github.com/anantjain-xyz/wallie-dev/commit/6162a3e8759c356c2b62d1659d20bff64fbdba00) ([#884](https://github.com/anantjain-xyz/wallie-dev/pull/884))
- Invariant: Across factories, the stage picker's options, selected value and filter chip depend only on stage slugs, never on the names or positions a factory gives them.
- Root cause: one-tenant-label-shown-for-aggregate
- Test: `src/features/sessions/list/sessions-command-bar.invariants.test.tsx`, “sessions command bar stage picker > shows the same options, selection and filter chip across factories whatever each factory calls or numbers the stage”
  - With the bug back: `Counterexample: [[{"names":["A","A"],"positions":[0,0],"slug":"a"},{"names":["A","A"],"positions":[0,0],"slug":"b"}],0]`
- Note: Same slugs are rendered under two sets of names and positions and compared. Three proofs: option label, selected label, ordering.

### 61a49908-2: Two artifacts with the same version label were indistinguishable

- Fix: [`61a49908`](https://github.com/anantjain-xyz/wallie-dev/commit/61a499084941124dc9738885b42fd36768aa517a) ([#544](https://github.com/anantjain-xyz/wallie-dev/pull/544))
- Invariant: For every set of artifacts, including ones that share a stage and version: realtime merging keeps one row per id with its newest copy; the artifact route returns a body only when the request names exactly one artifact; the version history shows exactly the artifact that was picked; the page sends a decision only for the session's current artifact id, and none while that id is unknown; and the database accepts an approval or rejection only for that id.
- Root cause: ambiguous-identity-key
- Test: `src/features/sessions/detail/realtime.invariants.test.ts`, “session realtime state > keeps every artifact that arrives under its own id, whichever stages and versions they share, and only a newer copy of the same id replaces it”
  - With the bug back: `Counterexample: [[],{"id":"a","minute":0,"stage_slug":"plan","version":1}]`
- Test: `src/app/api/sessions/[sessionId]/artifacts/route.ambiguous-version.invariants.test.ts`, “GET /api/sessions/[sessionId]/artifacts > returns an artifact only when the request names exactly one: its own id, a version nothing else shares, or the latest of a stage whose current artifact is known”
  - With the bug back: `Counterexample: [{"current":null,"isCurrentStage":false,"pick":0,"versions":[1]}]`
- Test: `src/features/sessions/detail/artifact-panel.invariants.test.tsx`, “ArtifactPanel > shows exactly the artifact picked in the version history, also when others share its version or it was opened before”
  - With the bug back: `Counterexample: [{"picks":[],"versions":[]}]`
- Test: `src/features/sessions/detail/session-detail-page-client.review.invariants.test.tsx`, “session decisions > sends a decision only for the current artifact by its id, however many artifacts share its stage and version, and none while that id is unknown”
  - With the bug back: `Counterexample: [{"current":null,"others":1},"approve"]`
- Test: `supabase/tests/artifact_identity_invariants.sql`, “an approval is accepted only for the exact current artifact, never for one that shares its stage and version”
  - With the bug back: `have: 1 twins, current: publication, named: old-label-1 was accepted; 1 twins, current: twin, named: stage-1 was accepted; 2 twins, current: publication, named: old-label-1 was accepted; 2 twins, current: publication, n…`
- Test: `supabase/tests/artifact_identity_invariants.sql`, “a rejection is accepted only for the exact current artifact, never for one that shares its stage and version”
  - With the bug back: `have: 1 twins, current: publication, named: old-label-1 was accepted; 1 twins, current: twin, named: stage-1 was accepted; 2 twins, current: publication, named: old-label-1 was accepted; 2 twins, current: publication, n…`
- Note: One property for each place that used (stage, version) as the key: realtime merging, the route, the artifact panel's history and body cache, the decision on the session page, and the approve and reject functions (supabase/tests/artifact_identity_invariants.sql).

### 62084b10-1: Edits during a pipeline save were lost or duplicated stages

- Fix: [`62084b10`](https://github.com/anantjain-xyz/wallie-dev/commit/62084b1089c7ae425bef70956cce91a56e8ef93b) ([#284](https://github.com/anantjain-xyz/wallie-dev/pull/284))
- Invariant: For every save of the onboarding pipeline editor, all of its fields and buttons are disabled until the response arrives, and afterwards the draft is clean and the next save sends the ids, slugs and prompts the server returned.
- Root cause: unsynced-after-save
- Test: `src/features/onboarding/onboarding-pipeline-editor.invariants.test.tsx`, “OnboardingPipelineEditor > while a save is pending every editor control is disabled, and the next save sends the stages the server returned”
  - With the bug back: `Counterexample: [1,1,"00000000-0000-1000-8000-000000000000"," "]`

### 62084b10-2: Reordering new stages mixed up their rows

- Fix: [`62084b10`](https://github.com/anantjain-xyz/wallie-dev/commit/62084b1089c7ae425bef70956cce91a56e8ef93b) ([#284](https://github.com/anantjain-xyz/wallie-dev/pull/284))
- Invariant: For every sequence of adding, moving and removing stages in the onboarding pipeline editor, each stage keeps the DOM row (and so the row state) it was first rendered with.
- Root cause: index-as-identity
- Test: `src/features/onboarding/onboarding-pipeline-editor.invariants.test.tsx`, “OnboardingPipelineEditor > through any adding, moving and removing of stages, every stage keeps its own row”
  - With the bug back: `Counterexample: [1,[{"at":0,"kind":"add","text":""},{"at":0,"kind":"add","text":""},{"at":0,"kind":"add","text":""},{"at":0,"kind":"add","text":""},{"at":0,"kind":"add","text":""}]]`

### 62084b10-3: Editor accepted stages the API rejects

- Fix: [`62084b10`](https://github.com/anantjain-xyz/wallie-dev/commit/62084b1089c7ae425bef70956cce91a56e8ef93b) ([#284](https://github.com/anantjain-xyz/wallie-dev/pull/284))
- Invariant: For every draft whose text is within the editor fields' maxLength, if validatePipelineDraft accepts it, the pipeline route's request schema accepts it and every stage it stores has a non-blank prompt and anyone or at least one member who can approve.
- Root cause: client-server-validation-drift
- Test: `src/features/onboarding/pipeline-draft.invariants.test.ts`, “validatePipelineDraft > a draft within the fields' length limits that the editor accepts is accepted by the pipeline API, and each stage it saves has a prompt and someone who can approve it”
  - With the bug back: `Counterexample: [{"name":"!","stages":[{"anyoneCanApprove":false,"approverMemberIds":["00000000-0000-1000-8000-000000000000"],"description":"","name":"!","promptTemplateMd":"!","slug":"ssssssssssssssssssssssssssssssssss…`

### 62d73b2b-1: Realtime channels are torn down on every run or message update

- Fix: [`62d73b2b`](https://github.com/anantjain-xyz/wallie-dev/commit/62d73b2b319fa2cc0bd1fea0eff6441d933ebcc1) ([#140](https://github.com/anantjain-xyz/wallie-dev/pull/140))
- Invariant: For every sequence of run and message updates, the current run finishing included, that keeps the same current run, open run and attempts, no channel is removed or re-created and every message on those channels is shown.
- Root cause: unstable-effect-dependency
- Test: `src/features/wallie/session-wallie-panel.live.invariants.test.tsx`, “SessionWalliePanel live updates > keeps every channel joined, and its messages arriving, through any updates to the runs shown”
  - With the bug back: `Counterexample: [[{"kind":"message","status":null}],false]`

### 62d73b2b-2: Approve and reject stay clickable while the request is in flight

- Fix: [`62d73b2b`](https://github.com/anantjain-xyz/wallie-dev/commit/62d73b2b319fa2cc0bd1fea0eff6441d933ebcc1) ([#140](https://github.com/anantjain-xyz/wallie-dev/pull/140))
- Invariant: For every sequence of clicks on approve, request changes and queue rerun made while a decision is unanswered, exactly one decision is sent; once it is answered the next click sends the next one.
- Root cause: in-flight-guard-missing
- Test: `src/features/sessions/detail/session-detail-page-client.review.invariants.test.tsx`, “session decisions > sends at most one decision however often approve, request changes and queue rerun are clicked before the answer, and takes the next one after it”
  - With the bug back: `Counterexample: ["approve",[]]`

### 639867a4-1: Generic secret forms can overwrite the dedicated Linear key

- Fix: [`639867a4`](https://github.com/anantjain-xyz/wallie-dev/commit/639867a455114f55bd82004cbc92ff39fc3b6d36) ([#937](https://github.com/anantjain-xyz/wallie-dev/pull/937))
- Invariant: The workspace secrets form sends no request for any name that trims and upper-cases to LINEAR_API_KEY, by button or by Enter, and sends every other name it was tested with.
- Root cause: ui-server-rule-drift
- Test: `src/features/settings/secrets-section.invariants.test.tsx`, “workspace secrets panel > never saves a name that trims and upper-cases to LINEAR_API_KEY, by button or by Enter, and still saves every other name”
  - With the bug back: `Counterexample: [{"linear":true,"name":"LINEAR_API_KEY"},"button"]`

### 64bb3455-1: Sandboxes received installation-wide GitHub tokens

- Fix: [`64bb3455`](https://github.com/anantjain-xyz/wallie-dev/commit/64bb345533e5fe063364812057160e004c2cf55d) ([#554](https://github.com/anantjain-xyz/wallie-dev/pull/554))
- Invariant: For every purpose and repository, mintSandboxRepositoryToken asks for exactly that repository and an explicit permission set, and every access-token request written in src and cloudflare names one repository and permissions. Tokens Octokit mints inside getInstallationOctokit, used only by server code, are not covered.
- Root cause: over-broad-credential-scope
- Test: `src/features/github/sandbox-token.invariants.test.ts`, “installation tokens name one repository and their permissions > asks GitHub for exactly the named repository and an explicit permission set, for every purpose”
  - With the bug back: `Counterexample: [{"installationId":1,"owner":"a","repository":"_","repositoryId":undefined,"signalled":false}]`
- Test: `src/features/github/sandbox-token.invariants.test.ts`, “installation tokens name one repository and their permissions > names one repository and permissions at every access-token request in src and cloudflare”
  - With the bug back: `AssertionError: expected [ 'src/lib/pipeline/processor.ts' ] to deeply equal []`
- Note: Requests are generated for every purpose, and all request sites are enumerated from source; a site that cannot be classified fails.

### 64c6af30-1: Setup blocker told disconnected workspaces to connect Vercel

- Fix: [`64c6af30`](https://github.com/anantjain-xyz/wallie-dev/commit/64c6af3023626a88490f7eb818c92447655ee627) ([#303](https://github.com/anantjain-xyz/wallie-dev/pull/303))
- Invariant: For every default sandbox provider that is not connected (never saved or in error), checklist mode and earlier check, neither the sandbox check item nor the capability section names a sandbox provider when it asks for one.
- Root cause: hardcoded-provider-assumption
- Test: `src/features/onboarding/runtime-readiness.invariants.test.ts`, “sandbox capability check item > names no sandbox provider while the default one isn't connected, whichever it is and whatever was checked before”
  - With the bug back: `AssertionError: vercel missing: expected 'Connect Vercel Sandbox before running…' not to match /vercel|e2b|daytona/i`
- Test: `src/features/settings/sandbox-capability-section.invariants.test.tsx`, “sandbox capability section > asks for a sandbox provider without naming one exactly while none is connected, for every role and earlier check”
  - With the bug back: `AssertionError: expected 'Connect Vercel Sandbox before running…' not to match /vercel|e2b|daytona/iu`
- Note: Two proofs: the readiness checklist and the capability section. The sandbox connection item may name a provider whose saved connection is broken; 83c53d0d-3 covers it.

### 651fc967-2: Two navigation links were both named Analytics

- Fix: [`651fc967`](https://github.com/anantjain-xyz/wallie-dev/commit/651fc9679e3bedbdcafb9c0482997bcdec4932a1) ([#1199](https://github.com/anantjain-xyz/wallie-dev/pull/1199))
- Invariant: For every page, factory list and role, no page label in the rail, drawer or tabs equals a sidebar destination label, and labels do not repeat within a destination.
- Root cause: duplicate-accessible-name
- Test: `src/components/app-shell/workspace-location.invariants.test.ts`, “workspace location > never gives a page the name of a sidebar destination, for any viewer on any page”
  - With the bug back: `Counterexample: [[],false] Got AssertionError: insights: expected [ 'Analytics' ] to deeply equal []`

### 68c67523-3: A later claim failure discarded saved GitHub verification results

- Fix: [`68c67523`](https://github.com/anantjain-xyz/wallie-dev/commit/68c67523f03c8ffa9fcaa6853c290ed8fd2bbb35) ([#814](https://github.com/anantjain-xyz/wallie-dev/pull/814))
- Invariant: For every sequence of claim, provider and completion outcomes in a workspace batch, the returned counts equal the claims made and the results saved, incomplete is set exactly when a claim or completion failed after the first claim, and the call throws only when nothing was claimed.
- Root cause: partial-progress-discarded
- Test: `src/features/github/pr-verification-service.invariants.test.ts`, “returns the counts already saved, marked incomplete, wherever a workspace batch fails after its first claim”
  - With the bug back: `Counterexample: [[{"claim":"claimed","collected":false,"finish":"accepted"},{"claim":"claim fails","collected":false,"finish":"accepted"},{"claim":"claimed","collected":false,"finish":"rejected"}]]`
- Note: Three-step batches are generated and counted by an independent fake of the RPCs.

### 68c67523-6: Retention limits were tightened without warning

- Fix: [`68c67523`](https://github.com/anantjain-xyz/wallie-dev/commit/68c67523f03c8ffa9fcaa6853c290ed8fd2bbb35) ([#814](https://github.com/anantjain-xyz/wallie-dev/pull/814))
- Invariant: For every saved and new retention policy, saving asks for confirmation exactly when a limit gets shorter or becomes finite, and the confirmation names exactly those limits.
- Root cause: unconfirmed-side-effect
- Test: `src/features/factory-retention/factory-run-retention-controls.invariants.test.tsx`, “factory run retention invariants > asks before saving exactly when a limit gets shorter or becomes finite, and names those limits”
  - With the bug back: `Counterexample: [{"contextDays":null,"evidenceDays":null,"transcriptDays":null},{"contextDays":null,"evidenceDays":null,"transcriptDays":1},false]`
- Note: The controls moved from run-history-controls.tsx to factory-run-retention-controls.tsx; the test covers the current file.

### 68c67523-7: Counts from an earlier maintenance run stayed beside a failed rerun

- Fix: [`68c67523`](https://github.com/anantjain-xyz/wallie-dev/commit/68c67523f03c8ffa9fcaa6853c290ed8fd2bbb35) ([#814](https://github.com/anantjain-xyz/wallie-dev/pull/814))
- Invariant: For every sequence of maintenance runs, the counts shown are those of the latest run, and no counts are shown while it is running or after it failed.
- Root cause: stale-derived-state
- Test: `src/features/settings/maintenance-panel.invariants.test.tsx`, “maintenance panel > shows only the latest run's counts, and none while it is running or after it failed”
  - With the bug back: `Counterexample: [[[0,0,0,0,0,0,0,0,0],"server error"]]`

### 6d759b39-1: Opening any select or dropdown hides the whole page

- Fix: [`6d759b39`](https://github.com/anantjain-xyz/wallie-dev/commit/6d759b3903bda6a0488ea0f8b1a703c886588d77) ([#393](https://github.com/anantjain-xyz/wallie-dev/pull/393))
- Invariant: For every Select and DropdownMenu, whatever its options and the page around it, opening it leaves each previously exposed element free of aria-hidden and inert, and the page scrollable.
- Root cause: modal-overlay-for-nonmodal-control
- Test: `src/components/ui/dropdown-menu.invariants.test.tsx`, “DropdownMenu invariants > leaves every element of the page exposed and scrollable while any dropdown menu is open”
  - With the bug back: `Counterexample: [[],"popover",{"after":0,"before":0,"depth":0}]`
- Test: `src/components/ui/select.invariants.test.tsx`, “Select invariants > leaves every element of the page exposed and scrollable while any select is open”
  - With the bug back: `Counterexample: ["field",[{"disabled":false,"label":"Alpha 0","value":"option-0"}],{"after":0,"before":0,"depth":0}]`

### 6d8a8ff3-1: The new session form stayed behind its loading state after it was ready

- Fix: [`6d8a8ff3`](https://github.com/anantjain-xyz/wallie-dev/commit/6d8a8ff30cf2cf693f6db418ab34599639b88ba6) ([#578](https://github.com/anantjain-xyz/wallie-dev/pull/578))
- Invariant: Whenever the code of the new session form arrives, the form replaces the loading state without any time passing, and code that was there before opening never shows the loading state.
- Root cause: suspense-fallback-throttle
- Test: `src/components/app-shell/new-session-action.invariants.test.tsx`, “lazy new session dialog > shows the form as soon as its code arrives, however long that took”
  - With the bug back: `Counterexample: [0] Got AssertionError: expected null not to be null`
- Test: `src/components/app-shell/new-session-action.invariants.test.tsx`, “lazy new session dialog > never shows the loading state when its code was there before opening”
  - With the bug back: `AssertionError: expected null not to be null`
- Note: The entry called this example-only; the arrival time is generated and React runs outside act on a controlled clock, where its 300 ms hold applies. A second test covers code that was there before opening.

### 6dd60865-1: Hidden text in the bot thread stretched the whole page

- Fix: [`6dd60865`](https://github.com/anantjain-xyz/wallie-dev/commit/6dd6086586ce93fc4771888e98ab535d49222675) ([#1324](https://github.com/anantjain-xyz/wallie-dev/pull/1324))
- Invariant: For every bot thread and window width, each absolutely positioned element inside the thread's scroller, visually hidden text included, has its nearest positioned ancestor at or inside that scroller.
- Root cause: unpositioned-scroll-container
- Test: `src/features/bots/bot-chat-view.invariants.test.tsx`, “bot chat invariants > keeps every absolutely positioned element of the bot thread, hidden text included, anchored inside the thread's scroller”
  - With the bug back: `Counterexample: [{"name":"Wallie","status":"active"},[{"createdAt":"2026-12-19T09:00:00.000Z","id":"message-1","requestId":"request-1","sequence":1,"turnId":"turn-1","text":"leo","view":"user"}],false,320]`
- Note: The page overflow itself needs a browser's layout; the containing-block rule that causes it is what the test evaluates against the real stylesheet.

### 6dd60865-2: The bot thread's scrollbar sat in the middle of the page

- Fix: [`6dd60865`](https://github.com/anantjain-xyz/wallie-dev/commit/6dd6086586ce93fc4771888e98ab535d49222675) ([#1324](https://github.com/anantjain-xyz/wallie-dev/pull/1324))
- Invariant: For every bot thread and window width, the thread scroller and every box around it on the bot page have no maximum width, side padding or side margin, while the header, messages and composer sit in a 48rem column.
- Root cause: scroll-container-in-narrow-column
- Test: `src/features/bots/bot-chat-view.invariants.test.tsx`, “bot chat invariants > lets the bot page and its thread scroller span any window, and keeps the header, messages and composer in one reading column”
  - With the bug back: `Counterexample: [{"name":"Wallie","status":"active"},[],320]`

### 6dd60865-3: The wheel did nothing outside the bot thread

- Fix: [`6dd60865`](https://github.com/anantjain-xyz/wallie-dev/commit/6dd6086586ce93fc4771888e98ab535d49222675) ([#1324](https://github.com/anantjain-xyz/wallie-dev/pull/1324))
- Invariant: For every wheel event without Ctrl in the app shell, the bot thread scrolls by the event's delta in pixels exactly when the target is outside the thread and no box around the target scrolls by itself.
- Root cause: scroll-input-not-forwarded
- Test: `src/features/bots/bot-chat-view.invariants.test.tsx`, “bot chat invariants > scrolls the thread by every wheel event in the app shell whose target is outside it and does not scroll itself”
  - With the bug back: `Counterexample: [{"box":{"overflows":false,"overflowY":"auto"},"ctrlKey":false,"deltaMode":0,"deltaY":1,"where":"composer"}]`

### 6f654867-1: 'Workflow policies' header was larger than the disclosures beside it

- Fix: [`6f654867`](https://github.com/anantjain-xyz/wallie-dev/commit/6f65486766bc7a4aae171c286b548f24dbd796dc) ([#961](https://github.com/anantjain-xyz/wallie-dev/pull/961))
- Invariant: For every workflow, with or without workflow and delegation limits, the editor's section titles share one set of type, padding and minimum-height classes, and so do the three group titles in Access & limits and all step and transition open/close headers.
- Root cause: inconsistent-sibling-styles
- Test: `src/features/factory-workflows/workflow-editor.invariants.test.tsx`, “headers in the workflow editor > gives the section titles, the group titles beside each other in Access & limits, and the open and close headers each one type size, weight, padding and height”
  - With the bug back: `Counterexample: [false,false,0]`
- Note: The three disclosures were removed in 9a99e7cf (#978); the test covers what replaced them, by class because jsdom does no layout.

### 702864cf-1: Approved session described as archived in comments

- Fix: [`702864cf`](https://github.com/anantjain-xyz/wallie-dev/commit/702864cfca298c2c64557220fd11d0ddf9bb8622) ([#615](https://github.com/anantjain-xyz/wallie-dev/pull/615))
- Invariant: For every read-only cause, the review panel names that cause and no other, and the artifact reader names it and calls only archived sessions archived.
- Root cause: message-assumes-single-cause
- Test: `src/features/sessions/review/review-panel.invariants.test.tsx`, “read-only comments > say approved, and no other cause, for an unarchived, approved session”
  - With the bug back: `AssertionError: expected [ 'archived' ] to deeply equal [ 'approved' ]`
- Test: `src/features/sessions/review/inline-artifact-review.invariants.test.tsx`, “inline artifact review > names approved, and only archived sessions as archived, beside the artifact”
  - With the bug back: `AssertionError: expected 'CommentsArchived session · Comments a…' to match /completed session/`
- Note: Every cause is enumerated for both surfaces; one proof each for the panel and the reader (inline-artifact-review.invariants.test.tsx).

### 702864cf-2: Overlapping comment load hid a failed permission refresh

- Fix: [`702864cf`](https://github.com/anantjain-xyz/wallie-dev/commit/702864cfca298c2c64557220fd11d0ddf9bb8622) ([#615](https://github.com/anantjain-xyz/wallie-dev/pull/615))
- Invariant: For every interleaving of thread and comment refreshes, a resource's load error with its Reload action shows exactly until the newest request for that resource succeeds.
- Root cause: shared-error-state-cleared-by-other-request
- Test: `src/features/sessions/review/review-panel.invariants.test.tsx`, “overlapping refreshes > show a load error, with its Reload action, exactly until the newest request for that resource succeeds”
  - With the bug back: `Counterexample: [[{"ok":false,"refresh":0,"resource":"threads"},{"ok":true,"refresh":0,"resource":"comments"}]]`
- Note: Two proofs, one for each request that cleared the other's error.

### 714edc93-1: Next comment silently stayed blocking after saving a blocker

- Fix: [`714edc93`](https://github.com/anantjain-xyz/wallie-dev/commit/714edc93c7821fe9535f6a4a0bb41e8a6c255aed) ([#610](https://github.com/anantjain-xyz/wallie-dev/pull/610))
- Invariant: After every saved comment the composer is an empty discussion, and after every failed one it keeps its draft and kind.
- Root cause: incomplete-form-reset
- Test: `src/features/sessions/review/review-panel.invariants.test.tsx`, “comment composer > returns to a discussion with an empty body after every saved comment, and keeps the draft after every failed one”
  - With the bug back: `Counterexample: [[],[]]`
- Note: Generates sequences of drafts, kinds and server answers against the real panel.

### 72c6039f-2: Repositories with an older skill version cannot be upgraded

- Fix: [`72c6039f`](https://github.com/anantjain-xyz/wallie-dev/commit/72c6039f24e2cbc4ebeddc33015ef0658e814a70) ([#175](https://github.com/anantjain-xyz/wallie-dev/pull/175))
- Invariant: For every onboarding status and installed skill version, including none, skills count as current exactly when the repository is ready at CURRENT_WALLIE_SKILL_VERSION, and the setup controls offer "Update skills" for every other ready repository.
- Root cause: version-not-compared
- Test: `src/features/repositories/repository-setup-controls.invariants.test.tsx`, “counts skills as current only for a ready repository at exactly the current version, and offers every other ready one the update”
  - With the bug back: `Counterexample: ["ready",null]`

### 734d4fbb-1: Returning to Sessions with saved filters loads the list twice

- Fix: [`734d4fbb`](https://github.com/anantjain-xyz/wallie-dev/commit/734d4fbbab8f0da9d215a39356deb37576f8ffdb) ([#461](https://github.com/anantjain-xyz/wallie-dev/pull/461))
- Invariant: For every saved scope, sort and stage and every list address, opening the Sessions list of one factory runs one list query, with the saved filters when the address names no scope, sort, stage, status, factory or cursor and with the address's own otherwise, and mounting the command bar calls no router navigation.
- Root cause: redundant-fetch
- Test: `src/features/sessions/list/data.invariants.test.tsx`, “returning to the Sessions list > queries once, already with the saved scope, sort and stage, and the page navigates nowhere on mount, unless the address itself names a filter, a factory or a page”
  - With the bug back: `Counterexample: [{"scope":"active","sort":"updated","stageSlug":"plan"},{},"acme"]`

### 749d011e-1: Workspace with no active factory shown as a permission problem

- Fix: [`749d011e`](https://github.com/anantjain-xyz/wallie-dev/commit/749d011ef5beecb71cc9d7fb616b2ff88a86ac98) ([#933](https://github.com/anantjain-xyz/wallie-dev/pull/933))
- Invariant: For every page that needs one factory, factory list and scope with no factory to choose, a viewer given the manage link sees it and is not told to ask for access, and a viewer without it is told to ask.
- Root cause: empty-state-as-access-denied
- Test: `src/components/app-shell/workspace-scope-required.invariants.test.tsx`, “page that needs a factory > links a viewer who may manage factories to them, and never tells that viewer to ask for access, when no factory fits”
  - With the bug back: `AssertionError: agents with an archived factory, pick: expected false to be true // Object.is equality`

### 7580ee7b-1: Session detail first painted a prefetch up to five minutes old

- Fix: [`7580ee7b`](https://github.com/anantjain-xyz/wallie-dev/commit/7580ee7b65d3a5531e1d29f08783093c9cc4c308) ([#1099](https://github.com/anantjain-xyz/wallie-dev/pull/1099))
- Invariant: For every sequence of hovers, focuses, waits, session changes and clicks on a detail link, a click after intent opens a page the router has cached only if that page was requested at most 15 seconds earlier for the session version the link now shows.
- Root cause: stale-prefetch-reused
- Test: `src/features/sessions/components/session-detail-link.invariants.test.tsx`, “session detail prefetching > opens a prefetched page only when it was requested at most 15 seconds ago for the session's current version”
  - With the bug back: `Counterexample: [[],15001,false]`
- Note: The router cache is modelled as: one address keeps its page for five minutes and repeated prefetches of it are ignored meanwhile. The version half holds for links that pass a version; links without one are covered by age alone.

### 7580ee7b-2: A dropped first realtime join showed a reconnecting banner

- Fix: [`7580ee7b`](https://github.com/anantjain-xyz/wallie-dev/commit/7580ee7b65d3a5531e1d29f08783093c9cc4c308) ([#1099](https://github.com/anantjain-xyz/wallie-dev/pull/1099))
- Invariant: For every sequence of failed joins on a page whose channels are all live within six seconds of opening, with reads that succeed, only 'connecting' and 'live' are ever published.
- Root cause: transient-startup-state-announced
- Test: `src/features/wallie/realtime-recovery.invariants.test.ts`, “realtime recovery invariants > a page whose channels are live within 6 seconds of opening never shows an outage or a restored notice”
  - With the bug back: `Counterexample: [[[0,0,"CLOSED"]],false]`

### 7580ee7b-3: Approve and Request changes moved while review status loaded

- Fix: [`7580ee7b`](https://github.com/anantjain-xyz/wallie-dev/commit/7580ee7b65d3a5531e1d29f08783093c9cc4c308) ([#1099](https://github.com/anantjain-xyz/wallie-dev/pull/1099))
- Invariant: For every combination of unverified artifact and unloaded review comments, the decision bar shows the same visible rows as once loaded with no notice, and the delivery panel renders nothing while loading with no evidence known.
- Root cause: transient-row-causes-layout-shift
- Test: `src/features/sessions/detail/session-review-bar.invariants.test.tsx`, “review decision layout > shows the same rows around the decisions while the artifact or its comments load as once they have loaded”
  - With the bug back: `AssertionError: {"artifact":null,"canApprove":true,"review":null}: expected [ [ …(2) ], …(1) ] to deeply equal [ …(2) ]`
- Test: `src/features/sessions/detail/session-review-evidence.notices.invariants.test.tsx`, “delivery readiness notices > takes no space until delivery evidence is known, so a stage without any looks the same loading and loaded”
  - With the bug back: `AssertionError: expected '<section aria-label="Delivery readine…' to be '' // Object.is equality`

### 7580ee7b-4: Artifact panel showed an empty card while the body was pending

- Fix: [`7580ee7b`](https://github.com/anantjain-xyz/wallie-dev/commit/7580ee7b65d3a5531e1d29f08783093c9cc4c308) ([#1099](https://github.com/anantjain-xyz/wallie-dev/pull/1099))
- Invariant: For every sequence of artifacts, a Markdown artifact whose formatted body has not arrived shows only the loading message until the body or an error arrives, and any other artifact shows its body at once.
- Root cause: pending-state-rendered-as-empty
- Test: `src/features/sessions/detail/artifact-panel.invariants.test.tsx`, “ArtifactPanel > says a Markdown artifact without its formatted body is loading until that body or an error arrives, and shows every other artifact at once”
  - With the bug back: `Counterexample: [[]]`

### 759302ea-1: Price status named a cause the data cannot establish

- Fix: [`759302ea`](https://github.com/anantjain-xyz/wallie-dev/commit/759302ea785b20243434b4d12676bbf9fb42518c) ([#1012](https://github.com/anantjain-xyz/wallie-dev/pull/1012))
- Invariant: For any generated mix of priced trials and missing-cost reasons, the price status text never names token usage as the reason a cost is missing, and under a pinned price it says that cost is not available yet exactly when a cost is missing.
- Root cause: claims-unproven-cause
- Test: `src/features/factory-benchmarks/benchmark-model-price-model.invariants.test.ts`, “model price status text > never blames token usage for a missing cost, and under a pinned price says only that cost is not available yet”
  - With the bug back: `Counterexample: [[{"pricedTrials":6,"pricedUsd":"1.8","unavailableCost":6,"exclusions":["unavailable_cost"]}],{"id":"7c000000-0000-4000-8000-000000000080","revision":1,"createdAt":"2026-11-01T09:00:00Z"},null]`
- Note: Pure text function over generated comparisons.

### 759302ea-2: A failed price read failed the whole comparison page

- Fix: [`759302ea`](https://github.com/anantjain-xyz/wallie-dev/commit/759302ea785b20243434b4d12676bbf9fb42518c) ([#1012](https://github.com/anantjain-xyz/wallie-dev/pull/1012))
- Invariant: The benchmark model price loader resolves to null whichever of its three reads fail (error answer, thrown, aborted or malformed), and resolves to both price maps when none does.
- Root cause: optional-read-fails-whole-page
- Test: `src/features/factory-benchmarks/benchmark-model-prices-data.invariants.test.ts`, “benchmark model price loader > returns null instead of rejecting whichever of its reads fail, and both price maps when none does”
  - With the bug back: `Counterexample: [["pinned revisions"],(read) => read === "current prices" ? Response.json({ message: "Down." }, { status: 500 }) : Response.json([{`
- Note: Real loader and Supabase client; only HTTP is faked.

### 759302ea-3: Price editor retried forever with a stale revision

- Fix: [`759302ea`](https://github.com/anantjain-xyz/wallie-dev/commit/759302ea785b20243434b4d12676bbf9fb42518c) ([#1012](https://github.com/anantjain-xyz/wallie-dev/pull/1012))
- Invariant: Over any generated sequence of price saves that are answered, lost, stored without an answer or preceded by a peer's save, each save sends the revision last read from the server, saving is paused while that read fails, and a save the read finds stored is not sent again.
- Root cause: stale-expected-revision
- Test: `src/features/factory-benchmarks/benchmark-model-prices.invariants.test.tsx`, “model price editor > sends each save with the revision last read from the server, pauses saving while that read fails, and never repeats a save the read finds stored”
  - With the bug back: `Counterexample: [null,[{"peerSavesFirst":true,"save":"stored, 502","failedReads":0},{__proto__:null,"peerSavesFirst":true,"save":"not stored, 500","failedReads":0}]]`
- Note: Drives the real editor against a compare-and-swap price store behind a fake fetch.

### 759302ea-4: Pinned comparison showed the current rates as the ones used

- Fix: [`759302ea`](https://github.com/anantjain-xyz/wallie-dev/commit/759302ea785b20243434b4d12676bbf9fb42518c) ([#1012](https://github.com/anantjain-xyz/wallie-dev/pull/1012))
- Invariant: Beside a comparison, a pinned price revision whose rates were read is always shown with those rates, the current price is shown apart from it, and a price is called used only where it priced a cost.
- Root cause: label-shows-wrong-version
- Test: `src/features/factory-benchmarks/benchmark-model-prices.invariants.test.tsx`, “model prices beside a comparison > shows the pinned revision's own rates, the current price apart from them, and calls a price used only where it priced a cost”
  - With the bug back: `Counterexample: [[{"priced":false}],1,null]`
- Note: Renders the real component from generated configurations, pinned and current prices.

### 75b009e3-6: A missing workspace redirected new users into onboarding

- Fix: [`75b009e3`](https://github.com/anantjain-xyz/wallie-dev/commit/75b009e383b490609d7c687fe455d135380347a5) ([#816](https://github.com/anantjain-xyz/wallie-dev/pull/816))
- Invariant: For every requested workspace and every set of workspaces a signed-in person belongs to, opening one they do not belong to ends in not-found, never a redirect, and opening one of theirs returns it.
- Root cause: wrong-redirect
- Test: `src/features/workspaces/authenticated-context.missing-workspace.invariants.test.ts`, “answers not found for a workspace the signed-in person cannot open, whichever other workspaces they have, and opens it otherwise”
  - With the bug back: `Counterexample: ["acme",[]]`

### 76c75ce2-1: Select popup overflows a dialog that clips its overflow

- Fix: [`76c75ce2`](https://github.com/anantjain-xyz/wallie-dev/commit/76c75ce25685bb7f5fcf6b7966d34c6364cee566) ([#967](https://github.com/anantjain-xyz/wallie-dev/pull/967))
- Invariant: For every portal container that clips its block overflow and every trigger in it, the top and bottom of the select list stay inside the container and the visual viewport.
- Root cause: wrong-layout-reference
- Test: `src/components/ui/select-popup.invariants.test.tsx`, “SelectPopup invariants > keeps its top and bottom inside every portal container that clips its overflow”
  - With the bug back: `Counterexample: [{"align":"end","border":{"bottom":0,"left":0,"right":0,"top":0},"bounds":{"bottom":160,"left":0,"right":535,"top":0},"listHeight":40,"scroll":{"left":0,"top":0},"trigger":{"bottom":115,"left":8,"right":…`
- Note: Block axis only: the inline axis breaks the same rule on main (see elsewhere).

### 76c75ce2-2: Select popup origin ignores container border and scroll offset

- Fix: [`76c75ce2`](https://github.com/anantjain-xyz/wallie-dev/commit/76c75ce25685bb7f5fcf6b7966d34c6364cee566) ([#967](https://github.com/anantjain-xyz/wallie-dev/pull/967))
- Invariant: For every containing block, whatever its border widths and scroll offset, the select list lands on the same screen position as it does without a containing block.
- Root cause: coordinate-space-mismatch
- Test: `src/components/ui/select-popup.invariants.test.tsx`, “SelectPopup invariants > lands on the same screen position whatever the borders and scroll offset of its containing block”
  - With the bug back: `Counterexample: [{"align":"end","border":{"bottom":0,"left":0,"right":0,"top":0},"bounds":{"bottom":160,"left":0,"right":270,"top":0},"listHeight":40,"scroll":{"left":0,"top":1},"trigger":{"bottom":28,"left":8,"right":8…`

### 7781c717-2: Retention form trusted any 200 response and lost the draft on reload

- Fix: [`7781c717`](https://github.com/anantjain-xyz/wallie-dev/commit/7781c717a74d4f2517a44e7f58e69929a17cdbfc) ([#926](https://github.com/anantjain-xyz/wallie-dev/pull/926))
- Invariant: For every save response, success is shown only for a receipt equal to the submitted limits; otherwise the edits stay, also after the saved limits are reloaded.
- Root cause: unvalidated-write-receipt
- Test: `src/features/factory-retention/factory-run-retention-controls.invariants.test.tsx`, “factory run retention invariants > reports success only for a receipt equal to the submitted limits, and otherwise keeps the edits, also over limits reloaded after an unconfirmed or refused save”
  - With the bug back: `Counterexample: [{"contextDays":null,"evidenceDays":null,"transcriptDays":null},{"contextDays":null,"evidenceDays":null,"transcriptDays":null},{"contextDays":null,"evidenceDays":null,"transcriptDays":null},{"kind":"othe…`
- Note: Generated policies and responses: matching, mismatched, malformed, conflict, refusal and network failure.

### 7781c717-4: Administrative actions reported lost responses as definite failures

- Fix: [`7781c717`](https://github.com/anantjain-xyz/wallie-dev/commit/7781c717a74d4f2517a44e7f58e69929a17cdbfc) ([#926](https://github.com/anantjain-xyz/wallie-dev/pull/926))
- Invariant: After a lost answer, a 5xx or a malformed success, OAuth client registration and revocation, factory rename, slug change, archive and restore, maintenance, workspace deletion and leaving a workspace say that the outcome is unconfirmed; a 401, 403 or 404 does not. Factory access removal does so after a lost answer or a malformed success. Registration, rename and slug change are not sent again.
- Root cause: unconfirmed-write-reported-as-failed
- Test: `src/features/settings/administrative-writes.invariants.test.tsx`, “administrative writes > say the outcome of OAuth client registration is unconfirmed after a lost or malformed answer, but not after a 401, 403 or 404”
  - With the bug back: `Counterexample: [null]`
- Test: `src/features/settings/administrative-writes.invariants.test.tsx`, “administrative writes > say the outcome of OAuth registration revocation is unconfirmed after a lost or malformed answer, but not after a 401, 403 or 404”
  - With the bug back: `Counterexample: [null]`
- Test: `src/features/settings/administrative-writes.invariants.test.tsx`, “administrative writes > say the outcome of OAuth app disconnection is unconfirmed after a lost or malformed answer, but not after a 401, 403 or 404”
  - With the bug back: `Counterexample: [null]`
- Test: `src/features/settings/administrative-writes.invariants.test.tsx`, “administrative writes > say the outcome of factory rename is unconfirmed after a lost or malformed answer, but not after a 401, 403 or 404”
  - With the bug back: `Counterexample: [null]`
- Test: `src/features/settings/administrative-writes.invariants.test.tsx`, “administrative writes > say the outcome of factory slug change is unconfirmed after a lost or malformed answer, but not after a 401, 403 or 404”
  - With the bug back: `Counterexample: [null]`
- Test: `src/features/settings/administrative-writes.invariants.test.tsx`, “administrative writes > say the outcome of factory archive is unconfirmed after a lost or malformed answer, but not after a 401, 403 or 404”
  - With the bug back: `Counterexample: [null]`
- Test: `src/features/settings/administrative-writes.invariants.test.tsx`, “administrative writes > say the outcome of factory restore is unconfirmed after a lost or malformed answer, but not after a 401, 403 or 404”
  - With the bug back: `Counterexample: [null]`
- Test: `src/features/settings/administrative-writes.invariants.test.tsx`, “administrative writes > say the outcome of factory access removal is unconfirmed after a lost or malformed answer, but not after a 401, 403 or 404”
  - With the bug back: `Counterexample: [null]`
- Test: `src/features/settings/administrative-writes.invariants.test.tsx`, “administrative writes > say the outcome of maintenance is unconfirmed after a lost or malformed answer, but not after a 401, 403 or 404”
  - With the bug back: `Counterexample: [null]`
- Test: `src/features/settings/administrative-writes.invariants.test.tsx`, “administrative writes > say the outcome of workspace deletion is unconfirmed after a lost or malformed answer, but not after a 401, 403 or 404”
  - With the bug back: `Counterexample: [null]`
- Test: `src/features/settings/administrative-writes.invariants.test.tsx`, “administrative writes > say the outcome of leaving a workspace is unconfirmed after a lost or malformed answer, but not after a 401, 403 or 404”
  - With the bug back: `Counterexample: [null]`
- Note: Every handler has its own proof, as do the registration lock and the receipt checks. A 5xx answer to a factory access change is outside the invariant because the code at HEAD breaks it there (see elsewhere).

### 77aba72d-2: Pipeline cards showed a raw Linear UUID as the issue label

- Fix: [`77aba72d`](https://github.com/anantjain-xyz/wallie-dev/commit/77aba72d4d0767ea8264d78f138f30e8099d8247) ([#827](https://github.com/anantjain-xyz/wallie-dev/pull/827))
- Invariant: For every linked session, with or without an issue URL, no text, aria-label or title on its board card shows a Linear issue UUID, and a real issue key is shown.
- Root cause: raw-id-as-label
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > never shows a Linear UUID on a card, with or without a link, and always shows a real issue key”
  - With the bug back: `Counterexample: [[{"id":"00000000-0000-1000-8000-000000000000","isKey":false}],false]`

### 780148ac-1: Sandbox provider test read draft state before the save settled

- Fix: [`780148ac`](https://github.com/anantjain-xyz/wallie-dev/commit/780148acc823dfc361fcae96fc87b36a4ee5d976) ([#1084](https://github.com/anantjain-xyz/wallie-dev/pull/1084))
- Invariant: The Daytona save-failure test reaches the same result however late the draft-state effect runs.
- Root cause: test-asserts-before-async-settles
- Outcome: **no-test**
- Reason: The diff changes one assertion in sandbox-provider-section.interaction.test.tsx (a direct expect became waitFor) and no product code. The product was right, so there is no product behaviour to break: putting the old assertion back fails only on some schedules of the test environment, and no property of sandbox-provider-section.tsx would fail with it.

### 78bcf25a-1: GitHub connect failures were swallowed: no reason shown and nothing logged

- Fix: [`78bcf25a`](https://github.com/anantjain-xyz/wallie-dev/commit/78bcf25a585b3f13763fc49114c838b57feef3e6) ([#1245](https://github.com/anantjain-xyz/wallie-dev/pull/1245))
- Invariant: For every generated failure after the callback has accepted the state (denied, code exchange, user, installation list, ownership rule, membership, storing the installation), exactly one log entry is written, the log and the redirect carry the code of that cause (none and 'unknown' when it has no code), and no provider text, OAuth code or token reaches either.
- Root cause: error-swallowed
- Test: `src/app/api/github/connect-flow.invariants.test.ts`, “a GitHub callback that fails > logs once and redirects with the code of the actual cause, or none when it has no code, and leaks no provider text, code or token”
  - With the bug back: `Counterexample: [["install",{"reason":null,"upsertError":new Error("SECRET-provider-text")}]]`
- Note: Real callback, OAuth, state and redirect code; only fetch, the database, access and the installation writer are faked. Failure copy for every reason is enforced by a Record type and read by the 903492b8-2 test.

### 7942ae52-2: The foreman profile picker offered profiles that could not run it, with no reason

- Fix: [`7942ae52`](https://github.com/anantjain-xyz/wallie-dev/commit/7942ae52e3087668987f35e411d7d91300144df8) ([#1279](https://github.com/anantjain-xyz/wallie-dev/pull/1279))
- Invariant: For every loaded execution profile, the foreman picker enables it if and only if foremanProviderRoute accepts its agent, and gives a reason on every other option and beside a saved profile that cannot run.
- Root cause: invalid-option-offered
- Test: `src/features/factory-workflows/editor-fields.invariants.test.tsx`, “foreman profile picker > enables a loaded profile exactly when its agent has a foreman route, and gives a reason for every other or already saved one”
  - With the bug back: `Counterexample: [[5],0]`

### 7a5ea04a-1: Request export button jumped when the details opened

- Fix: [`7a5ea04a`](https://github.com/anantjain-xyz/wallie-dev/commit/7a5ea04a6edeac4973158e94bd29267a850b1a27) ([#1195](https://github.com/anantjain-xyz/wallie-dev/pull/1195))
- Invariant: Opening "Download access and expiry" does not move the Request export button, at desktop and tablet widths.
- Root cause: layout-shift-on-disclosure
- Outcome: **no-test**
- Reason: Needs a real browser layout engine: the jump comes from flex wrapping, which jsdom does not compute. e2e/run-export-header-layout.spec.ts, added by the fix, measures the button at four widths in Chromium; the proof runner has no Playwright mode, and a jsdom test could only compare class names. At 390 px the button sits below the text and does move down, by design.

### 7a88ac54-1: Onboarding keeps the old scroll position after a step change

- Fix: [`7a88ac54`](https://github.com/anantjain-xyz/wallie-dev/commit/7a88ac549211483740e73037dd956778dcac5f36) ([#149](https://github.com/anantjain-xyz/wallie-dev/pull/149))
- Invariant: For every sequence of Back, Continue, Skip and step-list moves, answered by the server with success or with a conflict that moves the step, the page scrolls to the top once per change of the shown step and not otherwise.
- Root cause: stale-ui-state-on-navigation
- Test: `src/features/onboarding/onboarding-page-client.invariants.test.tsx`, “OnboardingPageClient > each change of the setup step scrolls the page to the top once, and an action that keeps the step leaves the scroll position alone”
  - With the bug back: `Counterexample: ["github",[{"action":0,"conflictStep":null},{"action":"Continue","conflictStep":null}]]`

### 7b646153-1: Opening Factory from Settings showed a blank page

- Fix: [`7b646153`](https://github.com/anantjain-xyz/wallie-dev/commit/7b646153339fc5290ee9a92cefe04a47b32a8d09) ([#1205](https://github.com/anantjain-xyz/wallie-dev/pull/1205))
- Invariant: A remembered scope the shell can check links to ?factory= and any other to ?lastFactory=, on every scoped page; and each page that needs one factory answers a ?lastFactory= address with a loading state and a client-side replace, never a server redirect.
- Root cause: redirect-inside-streamed-response
- Test: `src/components/app-shell/workspace-location.invariants.test.ts`, “workspace location > links a remembered scope to its canonical address unless only the server can check it”
  - With the bug back: `Counterexample: [[],0] Got AssertionError: agents: expected { lastFactory: 'all' } to deeply equal { factory: 'all' }`
- Test: `src/components/app-shell/workspace-factory-page.invariants.test.tsx`, “factory page opened with a remembered factory > draws its loading state while the browser moves to the canonical address, never a redirect from the page”
  - With the bug back: `Counterexample: [[],0,{},false]`

### 7bad3bff-1: Hidden table headers made phone pages pan sideways

- Fix: [`7bad3bff`](https://github.com/anantjain-xyz/wallie-dev/commit/7bad3bff19deafa465b208b3599c3c7aaf2a4305) ([#1067](https://github.com/anantjain-xyz/wallie-dev/pull/1067))
- Invariant: At 390, 700 and 1280px, every shipped element that scrolls sideways is positioned if visually hidden text is written inside it in the same component's markup with no positioned element between them, except two named ones.
- Root cause: hidden-text-escapes-scroller
- Test: `src/app/globals.scrollers.invariants.test.ts`, “sideways scrollers > are positioned wherever visually hidden text is written inside them, except two known ones, so the text cannot widen the page from outside the scroller”
  - With the bug back: `AssertionError: features/factory-benchmarks/benchmark-catalog-view.tsx <div>`
- Note: Reads every JSX element and evaluates the compiled stylesheet. One of the two exceptions measured no widening in Chromium; the other is the live bug in elsewhere. Hidden text rendered by a child component is not seen.

### 7bad3bff-3: Back links were too small to tap

- Fix: [`7bad3bff`](https://github.com/anantjain-xyz/wallie-dev/commit/7bad3bff19deafa465b208b3599c3c7aaf2a4305) ([#1067](https://github.com/anantjain-xyz/wallie-dev/pull/1067))
- Invariant: For every class a caller passes to BackLink and every screen width, the area a coarse pointer can hit is at least 44px tall.
- Root cause: touch-target-too-small
- Test: `src/components/ui/back-link.invariants.test.tsx`, “BackLink invariants > is at least 44px tall to a coarse pointer for every class a caller adds and every screen”
  - With the bug back: `Counterexample: [[],"",20]`

### 7bad3bff-4: Export panel opened off the screen

- Fix: [`7bad3bff`](https://github.com/anantjain-xyz/wallie-dev/commit/7bad3bff19deafa465b208b3599c3c7aaf2a4305) ([#1067](https://github.com/anantjain-xyz/wallie-dev/pull/1067))
- Invariant: For every viewport from 320 to 2560 px and every position of the Export button, the export panel opens horizontally between the 16 px margins, and it is not moved when it already lies there. Its vertical position and a resize while it is open are not covered.
- Root cause: popover-not-clamped-to-viewport
- Test: `src/features/factory-analytics/analytics-export-controls.invariants.test.tsx`, “the export panel > opens between the left and right screen margins wherever its button is, and moves only if it must”
  - With the bug back: `Counterexample: [{"viewport":320,"buttonRight":40}]`

### 7bad3bff-5: A shortened session title could not be read on touch screens

- Fix: [`7bad3bff`](https://github.com/anantjain-xyz/wallie-dev/commit/7bad3bff19deafa465b208b3599c3c7aaf2a4305) ([#1067](https://github.com/anantjain-xyz/wallie-dev/pull/1067))
- Invariant: For every session title, opening a row's actions on a coarse pointer shows the full title as text that the compiled styles do not hide, in the menu on wider screens and in the sheet on phones.
- Root cause: hover-only-content
- Test: `src/features/sessions/list/session-ledger-row.invariants.test.tsx`, “the actions of a session row > show the full session title as visible text on a coarse pointer, in the menu and in the phone sheet”
  - With the bug back: `Counterexample: [{"archivedAt":null,"createdAt":"2026-12-01T10:00:00.000Z","currentArtifactVersion":1,"currentStageId":"stage","currentStageName":"a","currentStagePosition":1,"currentStageSlug":"build","id":"session","l…`

### 7cefcd34-1: Switching factory kept filters and cursors that belonged to the previous factory

- Fix: [`7cefcd34`](https://github.com/anantjain-xyz/wallie-dev/commit/7cefcd3480c1036ad76fc2724770b456fd6c593c) ([#763](https://github.com/anantjain-xyz/wallie-dev/pull/763))
- Invariant: For every query of the Benchmarks, Governance and Scorers pages, switching factory drops each parameter that names or searches the previous factory's records or positions in its lists, and keeps Benchmarks' name and purpose filters; for every valid Analytics query, the switched link is valid and keeps only the report's dates, comparison, breakdown and environment.
- Root cause: stale-derived-state
- Test: `src/app/w/[workspaceSlug]/(app)/factory-switch.invariants.test.tsx`, “switching factory > turns every valid Analytics link into a valid one that keeps the report filters and nothing that names the previous factory's records”
  - With the bug back: `Counterexample: [{"compare":undefined,"dimension":undefined,"environment":undefined,"range":{}},{"bucket":undefined,"cursor":undefined,"facet":undefined,"metric":"cost-merges","period":undefined},{"beforeCohortAt":undef…`
- Test: `src/app/w/[workspaceSlug]/(app)/factory-switch.invariants.test.tsx`, “switching factory > drops every filter and cursor of the previous factory and keeps the rest on governance”
  - With the bug back: `Counterexample: [{"actor":undefined,"afterBinding":undefined,"afterGrant":undefined,"afterOAuthClient":undefined,"afterOAuthGrant":undefined,"afterPrincipal":undefined,"afterToken":"00000000-0000-1000-8000-000000000000"…`
- Test: `src/app/w/[workspaceSlug]/(app)/factory-switch.invariants.test.tsx`, “switching factory > drops every filter and cursor of the previous factory and keeps the rest on scorers”
  - With the bug back: `Counterexample: [{"after":undefined,"preset":"blank","q":undefined,"revision":undefined},{}]`
- Test: `src/app/w/[workspaceSlug]/(app)/factory-switch.invariants.test.tsx`, “switching factory > drops every filter and cursor of the previous factory and keeps the rest on benchmarks”
  - With the bug back: `Counterexample: [{"after":undefined,"newSuite":"1"},{"purpose":undefined,"q":undefined}]`
- Note: Covers the four pages whose lists the fix corrected; each missing parameter is proved alone.

### 7dbb853a-1: Closing run details shows a false 'Live updates paused'

- Fix: [`7dbb853a`](https://github.com/anantjain-xyz/wallie-dev/commit/7dbb853a4d65f3ae6a33c4c465a56f7457703c29) ([#440](https://github.com/anantjain-xyz/wallie-dev/pull/440))
- Invariant: For every sequence of opening, closing and channel statuses, whatever a channel reports after the page removed it leaves the controller's snapshots and channel count exactly as if it had reported nothing.
- Root cause: intentional-close-treated-as-failure
- Test: `src/features/wallie/realtime-recovery.invariants.test.ts`, “realtime recovery invariants > a channel the page removed itself never changes the connection state, whatever it reports later”
  - With the bug back: `Counterexample: [[{"type":"wait","ms":9900},{"type":"open","key":"run"},{"type":"wait","ms":0},{"type":"status","key":"run","status":"SUBSCRIBED"},{"type":"late","pick":0,"status":"CLOSED"},{"type":"status","key":"run",…`
- Note: Same generated script on two pages, one of which also hears from removed channels; snapshots compared after every step.

### 7dbb853a-2: A failed realtime channel is never retried

- Fix: [`7dbb853a`](https://github.com/anantjain-xyz/wallie-dev/commit/7dbb853a4d65f3ae6a33c4c465a56f7457703c29) ([#440](https://github.com/anantjain-xyz/wallie-dev/pull/440))
- Invariant: While the page is visible and online, a channel that is not joined is replaced within 36 seconds, and after a reported failure saved data is re-read at least every 20 seconds until it is live.
- Root cause: no-recovery-path
- Test: `src/features/wallie/realtime-recovery.invariants.test.ts`, “realtime recovery invariants > while the page is visible and online, a channel that is not joined is replaced within 36 seconds”
  - With the bug back: `Counterexample: [[],"CLOSED",false,0]`
- Test: `src/features/wallie/realtime-recovery.invariants.test.ts`, “realtime recovery invariants > after a channel failure on a visible, online page, saved data is re-read at least every 20 seconds until it is live”
  - With the bug back: `Counterexample: [[],"CLOSED",["ok","ok","ok","ok"]]`
- Note: Second test for the fallback poll: 'after a channel failure on a visible, online page, saved data is re-read at least every 20 seconds until it is live'. The bounds come from the longest backoff plus jitter and from the read timeout plus the poll interval.

### 7e5efd62-1: Stage still marked failed while its rerun was queued

- Fix: [`7e5efd62`](https://github.com/anantjain-xyz/wallie-dev/commit/7e5efd627afc2a33af9afc5aac0d85355eaa5c70) ([#621](https://github.com/anantjain-xyz/wallie-dev/pull/621))
- Invariant: For every set of runs of the current stage in any arrival order, while the session is in progress or rejected the stage label is decided by the newest run and never by an older failure: queued, starting or running as such, failed or stopped as such, unless an in-progress session was updated after that run ended, which reads In progress.
- Root cause: latest-state-ignored
- Test: `src/features/sessions/detail/stage-timeline.invariants.test.tsx`, “stage timeline status invariants > labels the working or rejected current stage from its newest run, in any arrival order”
  - With the bug back: `Counterexample: [[{"minute":1,"status":"queued"}],"in_progress",false,false]`

### 8092aa34-1: Pull request banner overflowed on phones

- Fix: [`8092aa34`](https://github.com/anantjain-xyz/wallie-dev/commit/8092aa3437a8da01d14b3d5949b8e2ef055438b6) ([#1126](https://github.com/anantjain-xyz/wallie-dev/pull/1126))
- Invariant: For every pull request banner state, repository name, set of pull request numbers and width below 40rem, the links sit in a wrapping, width-limited group stacked below the text, and the repository and PR text may break anywhere.
- Root cause: non-wrapping-row-overflows
- Test: `src/features/sessions/detail/session-pull-request-banner.invariants.test.tsx`, “pull request banner on phones > stacks its links below its text, wraps the links, and lets a long repository name break, in every state”
  - With the bug back: `Counterexample: [18,{"name":"a","owner":"a"},[1],{"archived":false,"draft":false,"hold":null,"phaseStatus":"in_progress","state":"ready"}]`
- Note: Evaluates compiled declarations at phone widths; measured overflow stays in e2e/session-review-evidence.spec.ts. The removed Delivery readiness link has no successor to test.

### 81823bcc-1: Review hold released while CI was running without Administration permission

- Fix: [`81823bcc`](https://github.com/anantjain-xyz/wallie-dev/commit/81823bccbc25f0861ec4123a4d82eb6e60c561cd) ([#1118](https://github.com/anantjain-xyz/wallie-dev/pull/1118))
- Invariant: For every installation permission set that grants the four reads the collector requires (contents, checks, statuses, pull requests) but not Administration, a head with a queued, running or unreported required check (classic rule, ruleset or policy) is held, never released, when the branch reports its protection and every classic check names its source App or any source.
- Root cause: missing-optional-permission-fails-open
- Test: `src/features/github/pr-verification-api.invariants.test.ts`, “holds a head whose required check is still running, for every permission set that can read checks but not Administration, when the branch reports its protection and its checks' sources”
  - With the bug back: `Counterexample: [{"permissions":{"contents":"read","checks":"read","statuses":"read","pull_requests":"read","administration":undefined,"actions":undefined,"members":undefined},"running":{"requiredBy":"classic rule","sta…`
- Note: Permission sets, check states, rule sources and merge states are generated and passed through the real collector and hold decision. Without one of the four required reads the collector throws before it observes anything, so those sets are outside the property.

### 81e9da9a-1: Refresh after undoing an unarchive is dropped

- Fix: [`81e9da9a`](https://github.com/anantjain-xyz/wallie-dev/commit/81e9da9af52ffb524af01d1f9a293019d8569321) ([#424](https://github.com/anantjain-xyz/wallie-dev/pull/424))
- Invariant: For every successful Undo of an archive, the route is refreshed exactly once and, while the page is open, only after its controls have settled; it is also refreshed when the page was left before or during the Undo, and never after a failed Undo.
- Root cause: request-dropped-while-busy
- Test: `src/features/sessions/detail/session-detail-page-client.archive.invariants.test.tsx`, “archiving from the session page > refreshes the route once after each successful Undo and only when the page has settled, also after the page was left, and never after a failed Undo”
  - With the bug back: `Counterexample: ["approved","stay",false]`
- Note: The entry says every refresh waits for pending work. At HEAD other refreshes are skipped, not queued, while an action is pending, so the invariant covers the refresh after Undo.

### 82a9bef3-1: The mobile pipeline loses most of the screen to fixed controls

- Fix: [`82a9bef3`](https://github.com/anantjain-xyz/wallie-dev/commit/82a9bef3ec4a2390df4440292da63bef158d486e) ([#437](https://github.com/anantjain-xyz/wallie-dev/pull/437))
- Invariant: On every screen narrower than 48rem or shorter than 32rem, the compiled styles of the stage board page and its skeleton let the document scroll the full board (no inner scroll area, no fixed height), and on every screen the skeleton's page, controls area, stage tab area, scroll area, grid and lanes have the loaded stage board's styles.
- Root cause: responsive-breakpoint-missing
- Test: `src/features/pipeline/layout.invariants.test.tsx`, “pipeline layout invariants > lets the document scroll the full stage board, in the page and its skeleton, on screens narrower than 48rem or shorter than 32rem”
  - With the bug back: `Counterexample: [{"factorySelector":false,"sessions":[1]},[{"chrome":[6,2],"content":1,"insets":[0,0],"size":{"height":20,"width":20}},{"chrome":[6,2],"content":1,"insets":[0,0],"size":{"height":20,"width":20}},{"chrome…`
- Test: `src/features/pipeline/layout.invariants.test.tsx`, “pipeline layout invariants > gives the skeleton's page, controls area, stage tab area, scroll area, grid and lanes the same styles as the loaded stage board on every screen”
  - With the bug back: `Counterexample: [{"factorySelector":false,"sessions":[1]},[{"chrome":[6,2],"content":1,"insets":[0,0],"size":{"height":20,"width":48}},{"chrome":[6,2],"content":1,"insets":[0,0],"size":{"height":20,"width":20}},{"chrome…`
- Note: jsdom has no layout engine: the test compiles the real globals.css with Tailwind and evaluates its media queries for generated screens.

### 82b44b53-1: Page headers had an empty row on phones

- Fix: [`82b44b53`](https://github.com/anantjain-xyz/wallie-dev/commit/82b44b535938ec7b8c994a5d6eda25a290991ead) ([#1049](https://github.com/anantjain-xyz/wallie-dev/pull/1049))
- Invariant: For every combination of title, description and eyebrow on every phone width, an actions slot with nothing visible adds no row to the header.
- Root cause: empty-slot-takes-space
- Test: `src/components/ui/page-shell.invariants.test.tsx`, “PageHeader invariants > adds no row on phones for an actions slot with nothing visible, whatever the other slots hold”
  - With the bug back: `Counterexample: [{"description":null,"eyebrow":null,"title":1},{"actionsRightOnDesktop":true,"titleAsChild":false},20]`

### 82eb72de-1: A retrying session still said "Changes requested"

- Fix: [`82eb72de`](https://github.com/anantjain-xyz/wallie-dev/commit/82eb72deffae0e64e4caf483777817469a3603d0) ([#1048](https://github.com/anantjain-xyz/wallie-dev/pull/1048))
- Invariant: For every phase and newest run status, the list and the board show a rejected session with a queued, started or running run as In progress; otherwise only an errored run (Failed) or a canceled run of a rejected session (Run stopped) replaces the phase, so awaiting review is never hidden by an active run.
- Root cause: derived-status-ignores-active-run
- Test: `src/features/sessions/display-status.invariants.test.tsx`, “the status of a session > shows a rejected session with a queued, started or running run as in progress on the list and the board, and otherwise lets only a failed run override the phase, or a canceled one a rejection”
  - With the bug back: `AssertionError: {"latestRunStatus":"queued","phaseStatus":"rejected"}: expected { Object (board, list) } to deeply equal { board: [ 'In progress' ], …(1) }`

### 835e8bd0-1: Missing grant details reported as lost source access

- Fix: [`835e8bd0`](https://github.com/anantjain-xyz/wallie-dev/commit/835e8bd09c26c4c36bb0789999193c4667dcf466) ([#980](https://github.com/anantjain-xyz/wallie-dev/pull/980))
- Invariant: For every saved status, access answer and presence of grant details on an active factory's source page, the access-lost recovery appears exactly when the source is saved as revoked or is not removed and its access is revoked; missing grant details alone give only the "could not load this grant" note.
- Root cause: unknown-shown-as-failure
- Test: `src/features/factory-content/context-page-view.invariants.test.tsx`, “Context source page > reports lost access only when the source or its access says revoked, never for missing grant details alone”
  - With the bug back: `Counterexample: [{"access":"available","grantShown":false,"isOperator":false,"saved":"synced"}]`

### 8362fdb0-1: The worker crashed at startup on an ESM-only import

- Fix: [`8362fdb0`](https://github.com/anantjain-xyz/wallie-dev/commit/8362fdb0866af63749689933e2b3b56cdb5e71d1) ([#563](https://github.com/anantjain-xyz/wallie-dev/pull/563))
- Invariant: For every module the worker loads at startup, every statically imported package resolves through a CommonJS require.
- Root cause: esm-only-static-import
- Test: `src/worker/static-imports.invariants.test.ts`, “imports statically, in every module the worker loads at startup, only packages its CommonJS loader can resolve”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: Same property as c4dcb1dd-2; each fix has its own mutation.

### 83679bfa-1: Inbox nav badge count unreadable in dark mode

- Fix: [`83679bfa`](https://github.com/anantjain-xyz/wallie-dev/commit/83679bfa0f3492f6aebd71ad4d3e13c05bbb3d90) ([#1113](https://github.com/anantjain-xyz/wallie-dev/pull/1113))
- Invariant: In the dark theme, every text colour that a shared class or a class list in the app sets has a contrast of 4.5:1 or more on the fill set with it, apart from four named file and colour pairs.
- Root cause: hardcoded-color-ignores-theme-pair
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > keeps every dark theme text colour at 4.5:1 on every surface and every fill it is paired with”
  - With the bug back: `AssertionError: features/factory-inbox/inbox-nav-badge.tsx:16 var(--color-white) on var(--primary) 1.99:1: expected [ Array(1) ] to deeply equal []`
- Note: The committed scan for 6c6b7883 already quantifies over every class list, including the Inbox badge; the old badge classes fail it, so no second scan was added. The four exceptions are listed in the scan, each with its reason.

### 83c53d0d-2: Provider list marked an unconnected provider as the Workspace default

- Fix: [`83c53d0d`](https://github.com/anantjain-xyz/wallie-dev/commit/83c53d0d15879fd945e90312f817a2fb5e07c1e3) ([#1243](https://github.com/anantjain-xyz/wallie-dev/pull/1243))
- Invariant: A provider is badged "Workspace default" exactly when it is the default and its connection is usable.
- Root cause: state-shown-without-precondition
- Test: `src/features/settings/sandbox-provider-section.invariants.test.tsx`, “sandbox provider panel > badges a provider as the Workspace default exactly when it is the default and connected”
  - With the bug back: `AssertionError: {"active":"vercel","statuses":{"daytona":"absent","e2b":"absent","vercel":"absent"}}: expected [ 'vercel' ] to deeply equal []`

### 83c53d0d-3: Sandbox readiness told people to connect Vercel even when another provider was connected

- Fix: [`83c53d0d`](https://github.com/anantjain-xyz/wallie-dev/commit/83c53d0d15879fd945e90312f817a2fb5e07c1e3) ([#1243](https://github.com/anantjain-xyz/wallie-dev/pull/1243))
- Invariant: For every default provider, set of saved connections and set of enabled providers, the sandbox readiness detail names a provider only if it has a saved connection or is the disabled default, and says to set a workspace default if and only if an enabled provider other than an unusable default is connected; and the run blocker for a missing connection names no provider.
- Root cause: message-names-wrong-entity
- Test: `src/features/onboarding/sandbox-connection-health.invariants.test.ts`, “sandbox connection health > names only providers with a saved connection or a disabled default, and says to set a default exactly when only another provider is connected”
  - With the bug back: `AssertionError: {"connections":{"daytona":"none","e2b":"none","vercel":"none"},"defaultProvider":"vercel","enabled":["vercel"]}: Connect Vercel Sandbox before running Wallie sessions.: expected 'Connect Vercel Sandbox b…`
- Test: `src/features/wallie/utils.invariants.test.ts`, “wallie blocking reasons > asks for any sandbox provider, naming none, whenever the default provider has no saved connection”
  - With the bug back: `AssertionError: {"chosen":{"provider":"vercel","providerLabel":"Vercel Sandbox"},"hasActiveRun":false,"mode":"code","status":"missing"}: expected 'Connect Vercel Sandbox in workspace s…' to match /^Connect a sandbox pro…`
- Note: Two proofs: the setup checklist and buildWallieBlockingReasons. The cluster entry omitted the disabled default, which the detail names on purpose.

### 864994ac-1: Unknown status rendered an empty label

- Fix: [`864994ac`](https://github.com/anantjain-xyz/wallie-dev/commit/864994acf5efd38e6cceae0625775df0eee1ee9d) ([#255](https://github.com/anantjain-xyz/wallie-dev/pull/255))
- Invariant: For every runtime value, known status or not, the status resolver returns a non-empty label and description and a tone from the grammar, and Status renders visible text.
- Root cause: unhandled-enum-value
- Test: `src/components/ui/status.invariants.test.tsx`, “status grammar invariants > gives every runtime value, known or not, a readable label and a real tone”
  - With the bug back: `Counterexample: [""]`

### 8651bc23-1: Revision history highlighted the wrong activation when a revision was activated more than once

- Fix: [`8651bc23`](https://github.com/anantjain-xyz/wallie-dev/commit/8651bc2338cab7683b7b5f70fac5c2acf836ad65) ([#749](https://github.com/anantjain-xyz/wallie-dev/pull/749))
- Invariant: For every activation history that repeats a revision, selecting an activation marks exactly that row as pressed.
- Root cause: ambiguous-identity-key
- Test: `src/features/factory-definition/revision-history.invariants.test.tsx`, “marks exactly the selected release as pressed, also when releases share a revision”
  - With the bug back: `Counterexample: [[0,0]]`

### 86c67c18-1: Settings implied agents use workspace secrets that no run ever received

- Fix: [`86c67c18`](https://github.com/anantjain-xyz/wallie-dev/commit/86c67c1802630c86cc7a3283e297d8bb2445aeb2) ([#1270](https://github.com/anantjain-xyz/wallie-dev/pull/1270))
- Invariant: Owners and members are told that runs get workspace secrets as environment variables, and for managers exactly the saved names the run environment leaves out are marked.
- Root cause: undocumented-behaviour
- Test: `src/features/settings/secrets-section.invariants.test.tsx`, “workspace secrets panel > tells every viewer that runs get workspace secrets as environment variables, and marks exactly the saved names a run would not get”
  - With the bug back: `Counterexample: [["PATH"]]`
- Note: The fix said secrets did not reach runs; 58459e44 (#1275) then made runs receive them, so the test pins the current truth against the real run environment loader. The "Suggested env keys" label the fix also changed no longer exists.

### 877010aa-1: Onboarding saves from one tab overwrote another

- Fix: [`877010aa`](https://github.com/anantjain-xyz/wallie-dev/commit/877010aa65380acfedd75d747b585096e08e4993) ([#256](https://github.com/anantjain-xyz/wallie-dev/pull/256))
- Invariant: For every interleaving of up to four progress saves, with setup completion among them, at most one save based on a given updated_at is stored; every save based on an older updated_at changes nothing and returns a 409 with the current progress.
- Root cause: lost-update
- Test: `src/features/onboarding/data.invariants.test.ts`, “saving onboarding progress > of overlapping progress saves based on one version of the row at most one is stored, and a save based on an older version changes nothing and returns the current progress”
  - With the bug back: `Counterexample: [schedulerFor()'`
- Test: `src/features/onboarding/data.invariants.test.ts`, “saving onboarding progress > finishing setup from an older version of the row, or while another save lands first, changes nothing and returns the current progress”
  - With the bug back: `Counterexample: [schedulerFor()'`

### 877010aa-2: Settings crashed because rpc was called detached

- Fix: [`877010aa`](https://github.com/anantjain-xyz/wallie-dev/commit/877010aa65380acfedd75d747b585096e08e4993) ([#256](https://github.com/anantjain-xyz/wallie-dev/pull/256))
- Invariant: For every role and stored progress, the onboarding loader resolves when run on the real supabase-js client, so it never calls a client method without its receiver.
- Root cause: unbound-method
- Test: `src/features/onboarding/data.invariants.test.ts`, “the onboarding loader > loads for every role and progress through the real Supabase client, which rejects any method called without it”
  - With the bug back: `Counterexample: ["owner",{"completed_steps":[],"current_step":"github","status":"not_started"}]`
- Note: Detached references elsewhere in src are covered by the lint rule wallie-supabase/no-unbound-client-methods and its tests in src/verifiers.

### 8810ba7c-2: A changed toolchain was reselected silently in the form

- Fix: [`8810ba7c`](https://github.com/anantjain-xyz/wallie-dev/commit/8810ba7c0a4a8632893341dd118cc0d7541226a8) ([#832](https://github.com/anantjain-xyz/wallie-dev/pull/832))
- Invariant: When the toolchain catalog changes, a chosen toolchain is never replaced: unless the same id with the same digest is still offered, saving stops until a toolchain is chosen again.
- Root cause: selection-silently-replaced
- Test: `src/features/factory-benchmarks/benchmark-comparison-form.invariants.test.tsx`, “benchmark comparison form > never replaces a chosen toolchain when the catalog changes: unless that exact toolchain is still offered, saving stops until one is chosen again”
  - With the bug back: `Counterexample: [{"fates":["checked again"],"chosen":0}]`
- Note: Each toolchain's fate (kept, removed, checked again) and the chosen one are generated.

### 8810ba7c-3: A comparison could be submitted for an empty suite or unavailable pins

- Fix: [`8810ba7c`](https://github.com/anantjain-xyz/wallie-dev/commit/8810ba7c0a4a8632893341dd118cc0d7541226a8) ([#832](https://github.com/anantjain-xyz/wallie-dev/pull/832))
- Invariant: With both toolchains chosen, the comparison form can be saved exactly when the suite has a task and the chosen policy and every chosen scorer are still in the catalog.
- Root cause: stale-selection-submitted
- Test: `src/features/factory-benchmarks/benchmark-comparison-form.invariants.test.tsx`, “benchmark comparison form > can be saved exactly when the suite has a task and the chosen policy and every chosen scorer are still in the catalog”
  - With the bug back: `Counterexample: [[false,true],0,[],1]`
- Note: The policy and scorer conditions are proven. The empty-suite part of the fix changed only a message: the code before it already refused an empty suite.

### 8a2d574e-1: Undefined Tailwind classes left panels transparent and errors unstyled

- Fix: [`8a2d574e`](https://github.com/anantjain-xyz/wallie-dev/commit/8a2d574eeb0a192fee0576983e895c29d5ea4a77) ([#1183](https://github.com/anantjain-xyz/wallie-dev/pull/1183))
- Invariant: Every literal class name in a className attribute, a cn() call or a \*Class constant is defined by the Tailwind theme or a stylesheet, apart from the listed names.
- Root cause: undefined-css-class
- Test: `src/app/globals.class-names.invariants.test.ts`, “class names > are defined by the Tailwind theme or a stylesheet wherever a component writes one, apart from the listed names”
  - With the bug back: `AssertionError: expected [ [ 'bg-surface', …(1) ] ] to deeply equal []`
- Note: Compiles globals.css with Tailwind and checks each class emits a rule. Names that emit nothing today are listed in the test: hook classes, and the live defects given in elsewhere.

### 8a2d574e-2: Native title tooltips hid information from keyboard and touch users

- Fix: [`8a2d574e`](https://github.com/anantjain-xyz/wallie-dev/commit/8a2d574eeb0a192fee0576983e895c29d5ea4a77) ([#1183](https://github.com/anantjain-xyz/wallie-dev/pull/1183))
- Invariant: No element written in the shipped TSX with a lowercase tag, or as Button, has a title attribute, except input and iframe.
- Root cause: native-title-inaccessible
- Test: `src/app/native-titles.invariants.test.ts`, “no HTML element or Button in the shipped interface carries a native title, except input and iframe”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`

### 8a4493ab-1: An outdated run reconcile can show an error

- Fix: [`8a4493ab`](https://github.com/anantjain-xyz/wallie-dev/commit/8a4493ab41443bdf9e42b7797f16a6cba67cf09c) ([#426](https://github.com/anantjain-xyz/wallie-dev/pull/426))
- Invariant: For every order in which overlapping run history reads settle after offline and online cycles, neither the data nor the failure of a superseded read changes the panel; and for every pending read, its runs are not applied once the page was hidden.
- Root cause: stale-async-result-applied
- Test: `src/features/wallie/session-wallie-panel.live.invariants.test.tsx`, “SessionWalliePanel live updates > shows neither the data nor the failure of a run history read that a reconnect superseded”
  - With the bug back: `Counterexample: [{"answers":[{"failure":null,"status":"queued","tick":1},{"failure":null,"status":"queued","tick":1}],"order":[1,0]}]`
- Test: `src/features/wallie/session-wallie-panel.live.invariants.test.tsx`, “SessionWalliePanel live updates > applies the runs of a pending run history read unless the page was hidden before it settled”
  - With the bug back: `Counterexample: ["queued","success",1]`
- Note: After pagehide only the data is covered: the failure of such a read still reaches the panel at HEAD, see elsewhere.

### 8c267802-1: The account menu overlaps the header divider

- Fix: [`8c267802`](https://github.com/anantjain-xyz/wallie-dev/commit/8c267802edf45e97bd262bbb6822f88d76768499) ([#436](https://github.com/anantjain-xyz/wallie-dev/pull/436))
- Invariant: At every breakpoint from 640px, with a mouse and with a coarse pointer (also with a top safe area), the account menu opens strictly below the bottom line of the shell header and of the workspace setup header.
- Root cause: overlay-offset-too-small
- Test: `src/components/app-shell/app-shell.layout.invariants.test.tsx`, “app shell layout > opens the account menu below the header line, at every width where it is a dropdown”
  - With the bug back: `AssertionError: workspace setup at 640px: expected 56 to be greater than 57`
- Note: The entry called this example-only; the header sizes come from the compiled stylesheet and the position from the real popper, over all breakpoints.

### 8d9f7b58-1: Lost factory publish/save/rollback response could be replayed

- Fix: [`8d9f7b58`](https://github.com/anantjain-xyz/wallie-dev/commit/8d9f7b58be4eae2ab861ca4867b0fbe9784b9ff7) ([#932](https://github.com/anantjain-xyz/wallie-dev/pull/932))
- Invariant: For every editor write (publish, routing activation, rollback, save, pipeline creation) and every answer that is neither a valid receipt nor an explicit rejection, and for every accepted write whose result could not be read back, no second write is sent until a read of the current definition succeeded.
- Root cause: unconfirmed-write-replayed
- Test: `src/features/factory-definition/definition-editor.writes.invariants.test.tsx`, “definition editor writes > sends no second save after an unclear answer until the current definition was read”
  - With the bug back: `Counterexample: ["lost",false,0]`
- Test: `src/features/factory-definition/definition-editor.writes.invariants.test.tsx`, “definition editor writes > sends no second publish after an unclear answer until the current definition was read”
  - With the bug back: `Counterexample: ["lost",false,0]`
- Test: `src/features/factory-definition/definition-editor.writes.invariants.test.tsx`, “definition editor writes > sends no second rollback after an unclear answer until the current definition was read”
  - With the bug back: `Counterexample: ["lost",false,0]`
- Test: `src/features/factory-definition/definition-editor.writes.invariants.test.tsx`, “definition editor writes > sends no second save after an accepted one whose result could not be read back”
  - With the bug back: `AssertionError: reads answer 401: expected [ { action: 'draft', …(3) }, …(2) ] to have a length of 1 but got 3`

### 8d9f7b58-2: Editor combined a snapshot and history from different activations

- Fix: [`8d9f7b58`](https://github.com/anantjain-xyz/wallie-dev/commit/8d9f7b58be4eae2ab861ca4867b0fbe9784b9ff7) ([#932](https://github.com/anantjain-xyz/wallie-dev/pull/932))
- Invariant: For every placement of activations before the up to three reads of one load or reload, the release and the history the editor shows end with the same activation and revision, or no release is shown.
- Root cause: non-atomic-read
- Test: `src/features/factory-definition/definition-editor.reads.invariants.test.tsx`, “definition editor reads > shows a release and a history that ended with that release, whenever activations land between its reads”
  - With the bug back: `AssertionError: first load, schedule 10: expected false to be true // Object.is equality`

### 8d9f7b58-3: Activation receipt was matched by revision only

- Fix: [`8d9f7b58`](https://github.com/anantjain-xyz/wallie-dev/commit/8d9f7b58be4eae2ab861ca4867b0fbe9784b9ff7) ([#932](https://github.com/anantjain-xyz/wallie-dev/pull/932))
- Invariant: For every history, repeated revisions included, and every answer (a valid receipt, a lost answer, the receipt of any other release), the editor reports a rollback only when the activation right after the expected one is that rollback.
- Root cause: unvalidated-write-receipt
- Test: `src/features/factory-definition/definition-editor.writes.invariants.test.tsx`, “definition editor writes > reports a rollback only when the release right after the expected one is that rollback, whatever revisions the history repeats”
  - With the bug back: `Counterexample: [[],{"receiptOf":0},[]]`
- Note: The same check serves publish and routing activation; the test varies rollback, the only operation that can name an already released revision. Checking the status of a lost answer did not exist before the fix; the test covers it, the proof does not.

### 8d9f7b58-4: Any conflict while creating an agent retried with a new identifier

- Fix: [`8d9f7b58`](https://github.com/anantjain-xyz/wallie-dev/commit/8d9f7b58be4eae2ab861ca4867b0fbe9784b9ff7) ([#932](https://github.com/anantjain-xyz/wallie-dev/pull/932))
- Invariant: For every sequence of answers to creating an agent under a suggested identifier, a new identifier is posted only directly after the code identifier_in_use, and never once an attempt had an unknown outcome.
- Root cause: overbroad-error-mapping
- Test: `src/features/factory-agents/agent-prompt-form.invariants.test.tsx`, “the identifier a new agent is created with > is generated anew only straight after “identifier in use”, never after an attempt with an unknown outcome”
  - With the bug back: `Counterexample: [["coded conflict","in use"]]`

### 8d9f7b58-5: Service-credential attach/revoke could be replayed after a lost response

- Fix: [`8d9f7b58`](https://github.com/anantjain-xyz/wallie-dev/commit/8d9f7b58be4eae2ab861ca4867b0fbe9784b9ff7) ([#932](https://github.com/anantjain-xyz/wallie-dev/pull/932))
- Invariant: For every attach or revoke of a service credential that ends without a confirmed result or with a conflict, the panel sends no further write until the bindings were read again successfully.
- Root cause: unconfirmed-write-replayed
- Test: `src/features/factory-definition/service-credentials-panel.invariants.test.tsx`, “sends no further write after an unconfirmed or conflicting attach until the bindings were read again”
  - With the bug back: `Counterexample: [[]]`
- Test: `src/features/factory-definition/service-credentials-panel.invariants.test.tsx`, “sends no further write after an unconfirmed or conflicting revoke until the bindings were read again”
  - With the bug back: `Counterexample: [[]]`

### 8d9f7b58-6: Scorer and workflow creation could be repeated after a lost response

- Fix: [`8d9f7b58`](https://github.com/anantjain-xyz/wallie-dev/commit/8d9f7b58be4eae2ab861ca4867b0fbe9784b9ff7) ([#932](https://github.com/anantjain-xyz/wallie-dev/pull/932))
- Invariant: For every save the server neither confirmed nor refused, the scorer form, the create workflow dialog and the workflow editor send no second write, whatever checks find, until a check finds exactly what was submitted (or, in the create dialog, finds nothing, and the retry names the same workflow), and report success only on such a find.
- Root cause: unconfirmed-write-replayed
- Test: `src/features/factory-scorers/scorer-form.drafts.invariants.test.tsx`, “scorer form draft invariants > locks a scorer save the server neither confirmed nor refused, and reports it saved only when a check finds the submitted scorer, number and definition”
  - With the bug back: `Counterexample: [false,null,["exact"]]`
- Test: `src/features/factory-workflows/unconfirmed-writes.invariants.test.tsx`, “unconfirmed workflow writes > locks a workflow creation the server neither confirmed nor refused, opens it only when a check finds the submitted workflow, and allows another try only when it is missing”
  - With the bug back: `Counterexample: ["",null,["exact","other name"]]`
- Test: `src/features/factory-workflows/unconfirmed-writes.invariants.test.tsx`, “unconfirmed workflow writes > sends no second workflow save or publish, whatever the checks find, until one finds the receipt and the draft it names”
  - With the bug back: `Counterexample: ["save",null,["other action","unreadable draft","exact"]]`
- Note: Three tests: this one, "unconfirmed workflow writes > sends no second workflow save or publish, whatever the checks find, until one finds the receipt and the draft it names" in the same file, and "scorer form draft invariants > locks a scorer save the server neither confirmed nor refused, and reports it saved only when a check finds the submitted scorer, number and definition" in src/features/factory-scorers/scorer-form.drafts.invariants.test.tsx. Generated network errors, malformed bodies, retryable statuses, gateway pages and receipts for something else.

### 8e09a647-1: Back or Forward discarded unsaved automation edits without asking

- Fix: [`8e09a647`](https://github.com/anantjain-xyz/wallie-dev/commit/8e09a64745f40843f89acf5d149e2015e4a408e7) ([#898](https://github.com/anantjain-xyz/wallie-dev/pull/898))
- Invariant: For every cancelable same-document Back or Forward to another route while an automation has unsaved edits, history stays on the editor and the draft stays on screen until the user chooses Discard changes.
- Root cause: unguarded-history-navigation
- Test: `src/components/app-shell/history-traversal-guard.invariants.test.tsx`, “history traversal guard > keeps an automation's unsaved edits on screen through any Back or Forward the browser lets a page cancel, until the user discards them”
  - With the bug back: `Counterexample: [[{"key":"0","url":"https://wallie.test/w/acme/automations?automation=rule"},{"key":"1","url":"https://wallie.test/w/acme"}]," ",[{"leave":false,"to":3}]] Got AssertionError: expected false to be true //…`

### 8f0dc9f7-2: Supabase public config required unrelated NEXT_PUBLIC_APP_URL

- Fix: [`8f0dc9f7`](https://github.com/anantjain-xyz/wallie-dev/commit/8f0dc9f73d3c92f5fdb27e7ec57cff7148e20669)
- Invariant: For every valid Supabase URL and publishable key, resolving the public Supabase configuration returns them whatever every other environment variable holds, and it fails when either is missing.
- Root cause: over-broad-config-validation
- Test: `src/lib/supabase/config.required-variables.invariants.test.ts`, “Supabase configuration > resolves the public URL and publishable key whatever any other variable holds, and only needs those two”
  - With the bug back: `Counterexample: [{"publishableKey":"a","secretKey":"_","url":"http://a.aa"},{}]`

### 8faa0b6d-1: A build keeps the Supabase settings it was built with

- Fix: [`8faa0b6d`](https://github.com/anantjain-xyz/wallie-dev/commit/8faa0b6da683ca4c99461d43f44d9f857c3e409a) ([#475](https://github.com/anantjain-xyz/wallie-dev/pull/475))
- Invariant: For every pair of build-time and run-time settings, the metadata base and the configuration that reaches the browser Supabase client are the run-time ones, and no module under src except the worker-only qualified trial names a NEXT_PUBLIC variable directly on process.env, where Next would inline it.
- Root cause: build-time-config-inlined
- Test: `src/app/layout.runtime-config.invariants.test.tsx`, “runtime configuration > gives the page address and the browser's Supabase client the settings the server runs with, not those it was built with”
  - With the bug back: `Counterexample: ["https://a.example","https://a.supabase.example","0"]`
- Test: `src/app/layout.runtime-config.invariants.test.tsx`, “runtime configuration > names no NEXT_PUBLIC variable directly on process.env in any module but one that only the worker runs”
  - With the bug back: `AssertionError: expected [ …(3) ] to deeply equal []`

### 8faa3de3-1: Escape on an open select closed the whole New session dialog

- Fix: [`8faa3de3`](https://github.com/anantjain-xyz/wallie-dev/commit/8faa3de3dd7e64e47c891bb1891f13a02a01e4fe) ([#1080](https://github.com/anantjain-xyz/wallie-dev/pull/1080))
- Invariant: For every combination of factory, repository, workflow and routing choices, pressing Escape while any one of these four selects of the New session dialog is open closes that select and leaves the dialog open.
- Root cause: nested-overlay-escape-not-contained
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > stays open when Escape closes any of its open selects: Factory, Repository, Workflow or Routing”
  - With the bug back: `Counterexample: [2,0,[]]`

### 8fba9299-1: Run activity loaded the oldest messages and dropped the newest past the row cap

- Fix: [`8fba9299`](https://github.com/anantjain-xyz/wallie-dev/commit/8fba9299d8a678bb2e3ab6f5d6b2374921d32131) ([#283](https://github.com/anantjain-xyz/wallie-dev/pull/283))
- Invariant: For every number of stored rows up to 1,500, an open earlier run shows its newest 100 Wallie notes in chronological order and the current run's card shows its newest update.
- Root cause: silent-row-cap-truncation
- Test: `src/features/wallie/session-wallie-panel.messages.invariants.test.tsx`, “SessionWalliePanel messages > shows an open earlier run's newest 100 Wallie notes in order, and the current run's newest update, for any number of rows”
  - With the bug back: `Counterexample: [1001,0]`

### 903492b8-1: Installations shared by many workspaces crowded others out of the link picker

- Fix: [`903492b8`](https://github.com/anantjain-xyz/wallie-dev/commit/903492b84b4eace620284a44740ec5e93a2da8b3) ([#1273](https://github.com/anantjain-xyz/wallie-dev/pull/1273))
- Invariant: For every set of up to 2,000 linked rows the user can read, the picker lists the 100 lowest distinct unsuspended installations of other workspaces once each, with every workspace name, sorted by account name.
- Root cause: limit-applied-before-grouping
- Test: `src/features/github/linkable-installations.invariants.test.ts`, “lists the first 100 distinct installations by id once each, with every workspace name, however many workspaces share one (up to 2,000 rows)”
  - With the bug back: `Counterexample: [[{"id":1,"name":"A0","size":100},{"id":2,"name":"a-1","size":1}],0]`
- Note: Skewed installation sizes are generated and compared with a grouped reference over an in-memory query that applies the real filters, order, range and limit.

### 903492b8-2: A failed link told the user to install the GitHub App

- Fix: [`903492b8`](https://github.com/anantjain-xyz/wallie-dev/commit/903492b84b4eace620284a44740ec5e93a2da8b3) ([#1273](https://github.com/anantjain-xyz/wallie-dev/pull/1273))
- Invariant: For every failure reason, and for every generated failure of the callback and the link route, a link flow lands on link_failed and its message never says Install GitHub App unless there is no installation to link, and an install flow's message never says Link.
- Root cause: message-names-wrong-action
- Test: `src/app/api/github/connect-flow.invariants.test.ts`, “the message after a failed GitHub connection > is worded for a link after every failed link callback and for an install after every failed install callback”
  - With the bug back: `Counterexample: [["pick",{"github":{"exchange":"network error"},"reason":"github_unavailable","pickReason":undefined}]]`
- Test: `src/app/api/github/connect-flow.invariants.test.ts`, “the message after a failed GitHub connection > is worded for a link after every refusal or error of the link route”
  - With the bug back: `Counterexample: [() => mocked.linkable.mockRejectedValue(error),"onboarding"]`
- Test: `src/app/api/github/connect-flow.invariants.test.ts`, “the message after a failed GitHub connection > names the retry of the flow that failed, not the other one, for reason denied”
  - With the bug back: `AssertionError: GitHub didn’t grant access, so nothing was connected. Start again with Install GitHub App when you’re ready.: expected true to be false // Object.is equality`
- Note: Reasons are enumerated; callback and link-route failures are generated and read through the real presentation code.

### 90d820a9-1: Artifact history test asserted an effect callback before it ran

- Fix: [`90d820a9`](https://github.com/anantjain-xyz/wallie-dev/commit/90d820a96427e6d94be19cd6a2d5b863f020e795) ([#587](https://github.com/anantjain-xyz/wallie-dev/pull/587))
- Invariant: No product invariant: the callback was always delivered; an existing test read the mock before the effect that calls it had run.
- Root cause: test-asserts-before-async-effect
- Outcome: **no-test**
- Reason: Only assertions in artifact-panel.test.ts changed (wrapped in waitFor); the product code was right, and undoing it fails only on some schedules. The callback has since become a layout effect (c3dc1f27), so it now arrives in the same commit as the DOM change; the property for c3dc1f27-5 checks exactly that.

### 9140d2c4-1: New session dialog collapsed while its options refreshed

- Fix: [`9140d2c4`](https://github.com/anantjain-xyz/wallie-dev/commit/9140d2c423a0b43e70d4b55de989c05c9de6ec70) ([#1198](https://github.com/anantjain-xyz/wallie-dev/pull/1198))
- Invariant: For every shape of session options without published workflows, the New session dialog shows the same fields, actions, headings and lists whether the options are fresh, refreshing or out of date after a failed refresh, and Start session is enabled only for fresh ones.
- Root cause: stale-conflated-with-missing
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > lays out the same fields, workflow choice aside, for fresh, refreshing and out-of-date options, and enables Start only for fresh ones”
  - With the bug back: `Counterexample: [{"canAutoApprovePlanStage":false,"canDraftSpecification":false,"linearIssueLinking":false,"repositories":1,"stages":1},null]`
- Note: The workflow choice is excluded because HEAD still violates the rule there (see elsewhere).

### 9140d2c4-2: New session options were preloaded only once per page

- Fix: [`9140d2c4`](https://github.com/anantjain-xyz/wallie-dev/commit/9140d2c423a0b43e70d4b55de989c05c9de6ec70) ([#1198](https://github.com/anantjain-xyz/wallie-dev/pull/1198))
- Invariant: For every sequence of preload intents, the form's code is downloaded again only after a failure, and every intent with a factory asks for its options once the code is there; the shell also warms the factory a new session would use when idle and on each hover or focus, including the only active factory under All factories.
- Root cause: one-shot-preload-guard
- Test: `src/components/app-shell/new-session-action.invariants.test.tsx`, “preloading the new session dialog > downloads the code until it has it, and asks for the factory's options on every intent”
  - With the bug back: `Counterexample: [[{"factoryId":"one","online":true,"optionsLoad":false,"thenWait":false,"userId":"ada"},{"factoryId":"one","online":true,"optionsLoad":false,"thenWait":false,"userId":"ada"}]] Got AssertionError: expecte…`
- Test: `src/components/app-shell/shell-header.launch.invariants.test.tsx`, “warming the new session form > fetches the options of the factory a new session would use once the page is idle”
  - With the bug back: `Counterexample: [[{"canManage":true,"id":"factory-0","isDefault":false,"name":"factory-0","status":"active"}],{"all":false,"path":"/w/acme"}] Got AssertionError: expected [] to deeply equal [ Array(1) ]`
- Test: `src/components/app-shell/shell-header.launch.invariants.test.tsx`, “warming the new session form > checks those options again each time the pointer or focus reaches the button”
  - With the bug back: `Counterexample: [[{"canManage":true,"id":"factory-0","isDefault":false,"name":"factory-0","status":"active"}],{"all":true,"path":"/w/acme"},["focus"]] Got AssertionError: expected [] to deeply equal [ Array(1) ]`

### 9140d2c4-5: Unclassified time could be named the main bottleneck

- Fix: [`9140d2c4`](https://github.com/anantjain-xyz/wallie-dev/commit/9140d2c423a0b43e70d4b55de989c05c9de6ec70) ([#1198](https://github.com/anantjain-xyz/wallie-dev/pull/1198))
- Invariant: For every flow summary, the dominant phase is a named phase with the most seconds (or none when all are zero), the verdict never names unplaced time, and the totals that shares are computed from add up the named phases only.
- Root cause: sentinel-included-in-aggregate
- Test: `src/features/factory-analytics/analytics-model.invariants.test.ts`, “recorded time by phase > never names unplaced time as the main phase, whatever its size”
  - With the bug back: `Counterexample: [{"queued":{"seconds":1,"segments":0,"sessions":0},"active":{"seconds":1,"segments":0,"sessions":0},"failed":{"seconds":0,"segments":0,"sessions":0},"blocked":{"seconds":1,"segments":0,"sessions":0},"rev…`
- Test: `src/features/factory-analytics/analytics-model.invariants.test.ts`, “recorded time by phase > adds up the named phases only, so unplaced time changes no share”
  - With the bug back: `Counterexample: [{"queued":{"seconds":1,"segments":0,"sessions":0},"active":{"seconds":0,"segments":0,"sessions":0},"failed":{"seconds":0,"segments":0,"sessions":0},"blocked":{"seconds":1,"segments":0,"sessions":0},"rev…`

### 9140d2c4-6: Analytics told people to clear a queue they could not act on

- Fix: [`9140d2c4`](https://github.com/anantjain-xyz/wallie-dev/commit/9140d2c423a0b43e70d4b55de989c05c9de6ec70) ([#1198](https://github.com/anantjain-xyz/wallie-dev/pull/1198))
- Invariant: For every count of waiting sessions and every state of the viewer's own Inbox counts, the verdict and the next steps on Analytics link to the review queue only when sessions wait and that Inbox has at least one review.
- Root cause: action-offered-without-capability
- Test: `src/features/factory-analytics/analytics-model.invariants.test.ts`, “the call to clear the review queue > is in the verdict only when sessions wait and the viewer’s own Inbox has a review”
  - With the bug back: `Counterexample: [{"waiting":1,"queue":null,"merged":0}]`
- Test: `src/features/factory-analytics/analytics-model.invariants.test.ts`, “the call to clear the review queue > is a next step only when sessions wait and the viewer’s own Inbox has a review”
  - With the bug back: `Counterexample: [{"waiting":1,"queue":null,"merged":0}]`

### 91622b9c-1: Archived-only workspace saw the first-run screen

- Fix: [`91622b9c`](https://github.com/anantjain-xyz/wallie-dev/commit/91622b9cc2818911c182d9e2ee9b73758be9fe92) ([#339](https://github.com/anantjain-xyz/wallie-dev/pull/339))
- Invariant: For every set of sessions, archived or not, the board snapshot reports hasAnySession exactly when the active factories in view hold a session; and a stage board that offers onboarding, holds no active session and has no filter applied shows the first-run state exactly when none was reported and none has been seen live.
- Root cause: empty-filter-treated-as-empty-set
- Test: `src/features/pipeline/data.invariants.test.ts`, “pipeline dashboard loader invariants > reports session history exactly when the active factories in view hold any session, archived ones included”
  - With the bug back: `Counterexample: [[{"archived":true,"factory":"factory-1","workspace":"workspace-a"}],{"factory-1":"active","factory-2":"active","factory-3":"active"},undefined]`
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > shows a stage board that offers onboarding in its first-run state exactly when no session, archived or seen live, ever existed”
  - With the bug back: `Counterexample: [false,true,[{"archive":true,"pick":0,"stage":0},{"archive":true,"pick":0,"stage":0}]]`

### 9633f4f3-1: Run inspector gave no notice when the worker deadline had passed

- Fix: [`9633f4f3`](https://github.com/anantjain-xyz/wallie-dev/commit/9633f4f326e906ab914368964b15b44266364948) ([#879](https://github.com/anantjain-xyz/wallie-dev/pull/879))
- Invariant: For every run status and recovery state, the run page shows a recovery notice whenever the runs list shows a recovery label, and when recovery details are loaded both name the same state.
- Root cause: enum-not-exhaustive
- Test: `src/features/wallie/run-inspector-recovery.invariants.test.tsx`, “run page recovery notice > appears whenever the runs list shows a recovery label, and names the same state once recovery details are loaded”
  - With the bug back: `Counterexample: [{"id":"9633f4f3-0000-4000-8000-000000000001","factoryId":"9633f4f3-0000-4000-8000-000000000001","sessionId":"9633f4f3-0000-4000-8000-000000000001","sessionNumber":42,"sessionTitle":"Harden the endpoint"…`
- Note: When only part of the recovery metadata could be read, the page says so instead of naming the state.

### 96a1e40e-1: Execution-grant principal picker offered only the visible page of principals

- Fix: [`96a1e40e`](https://github.com/anantjain-xyz/wallie-dev/commit/96a1e40ebbeea32610231037decf8eb59b2a2440) ([#830](https://github.com/anantjain-xyz/wallie-dev/pull/830))
- Invariant: For every number of principals from 0 to 1,001 and every principal page cursor, the grant approval choices are exactly the factory's principals.
- Root cause: picker-bound-to-page
- Test: `src/features/factory-governance/governance-data.invariants.test.ts`, “loadGovernance > offers exactly the factory's principals when approving a grant, whichever page of principals is listed”
  - With the bug back: `Counterexample: [21,null]`

### 96a1e40e-2: Governance evidence names resolved only from the visible page

- Fix: [`96a1e40e`](https://github.com/anantjain-xyz/wallie-dev/commit/96a1e40ebbeea32610231037decf8eb59b2a2440) ([#830](https://github.com/anantjain-xyz/wallie-dev/pull/830))
- Invariant: Every principal, repository, policy, tool operation and agent that a listed grant, credential binding or audit event refers to resolves to its name, whichever page or choice list is loaded.
- Root cause: lookup-bound-to-page
- Test: `src/features/factory-governance/governance-data.invariants.test.ts`, “loadGovernance > names everything the listed grants, credentials and audit events refer to, whichever pages and choices are loaded”
  - With the bug back: `Counterexample: [{"afterPrincipal":"41000000-b955-4d48-b776-000000000001","afterGrant":null,"listed":[],"events":[],"grants":[{"service_principal_id":"41000000-b955-4d48-b776-000000000001","github_repository_id":"420000…`
- Note: Five proofs, one per kind of name.

### 96a1e40e-3: Revoke stayed armed after a stale-version conflict

- Fix: [`96a1e40e`](https://github.com/anantjain-xyz/wallie-dev/commit/96a1e40ebbeea32610231037decf8eb59b2a2440) ([#830](https://github.com/anantjain-xyz/wallie-dev/pull/830))
- Invariant: After any sequence of refused or lost revoke requests, once one is refused with 409 no further revoke request is sent, however often it is confirmed or the dialog is reopened, until the page is reloaded.
- Root cause: stale-action-not-disabled
- Test: `src/features/factory-governance/governance-actions.revoke.invariants.test.tsx`, “RevokeGrant > sends no further revoke request once one is refused with 409, however often it is confirmed or reopened”
  - With the bug back: `Counterexample: [[],[{"reopen":false,"reason":false}]]`
- Note: The disabled button and the early return are two guards on the same state, so the proof removes the state change that both depend on.

### 96a1e40e-4: Replaying an event delivery with an unknown outcome needed no confirmation

- Fix: [`96a1e40e`](https://github.com/anantjain-xyz/wallie-dev/commit/96a1e40ebbeea32610231037decf8eb59b2a2440) ([#830](https://github.com/anantjain-xyz/wallie-dev/pull/830))
- Invariant: For every delivery status, with or without an earlier unknown attempt, a replay is sent on the first click exactly when neither the status nor an earlier attempt is unknown; otherwise it is sent once, after confirmation.
- Root cause: unconfirmed-side-effect
- Test: `src/features/factory-governance/governance-event-subscriptions.invariants.test.tsx`, “GovernanceEventSubscriptions > asks before replaying a delivery exactly when an outcome is unknown: with only its own status unknown”
  - With the bug back: `AssertionError: expected { status: 'unknown', …(2) } to deeply equal { status: 'unknown', …(2) }`
- Test: `src/features/factory-governance/governance-event-subscriptions.invariants.test.tsx`, “GovernanceEventSubscriptions > asks before replaying a delivery exactly when an outcome is unknown: with an earlier unknown attempt”
  - With the bug back: `AssertionError: expected { status: 'claimed', …(2) } to deeply equal { status: 'claimed', …(2) }`

### 9775f5a0-1: Analytics export expiry test depended on effect timing

- Fix: [`9775f5a0`](https://github.com/anantjain-xyz/wallie-dev/commit/9775f5a039ae837c0dd7bd8d97fc6d7f3dcf2de8) ([#842](https://github.com/anantjain-xyz/wallie-dev/pull/842))
- Invariant: No product invariant: the export controls always expired the right receipt; the test looked for the timer before React had run the passive effect that sets it.
- Root cause: flaky-test-timing
- Outcome: **no-test**
- Reason: The fix is test-only: 9775f5a0 changes only analytics-export-controls.test.tsx (fake timers, clicks inside act) and leaves the component as it was, so a property has no wrong behaviour to violate. Undoing it fails only when React runs the passive effect late, which cannot be forced on every run. The behaviour that test checks, that an older receipt's timer never expires a newer one, is covered for generated lifetimes by the f1088417-2 test, which drives time only through fake timers inside act.

### 97823440-1: Factory shows a capability receipt from a replaced sandbox connection as current

- Fix: [`97823440`](https://github.com/anantjain-xyz/wallie-dev/commit/97823440082980ead97ab142e602b480d3dae0c2) ([#939](https://github.com/anantjain-xyz/wallie-dev/pull/939))
- Invariant: For every sandbox provider and connection revision of the selected setup (a missing revision included) and every provider and revision a passed capability check was made with, Factory reports the check as current exactly when both match and the setup has a connection, and shows the out-of-date text for every runtime otherwise.
- Root cause: stale-result-shown-as-current
- Test: `src/features/factory-definition/capability-probe.invariants.test.tsx`, “shows a passed check of one runtime as current exactly when its provider and connection are the present ones”
  - With the bug back: `Counterexample: [{"provider":"vercel","revision":undefined},{"provider":"vercel","revision":"connection-1"}]`
- Test: `src/features/factory-definition/capability-probe.invariants.test.tsx`, “shows a passed check of several runtimes as current exactly when its provider and connection are the present ones”
  - With the bug back: `Counterexample: [{"provider":"vercel","revision":undefined},{"provider":"vercel","revision":"connection-1"}]`

### 97823440-2: Failed capability load leaves another definition's result on screen

- Fix: [`97823440`](https://github.com/anantjain-xyz/wallie-dev/commit/97823440082980ead97ab142e602b480d3dae0c2) ([#939](https://github.com/anantjain-xyz/wallie-dev/pull/939))
- Invariant: For every sequence of definition targets and load outcomes, the section never shows a check loaded for another draft or revision, whether the new load is pending, refused, lost, empty or done.
- Root cause: stale-data-after-failed-load
- Test: `src/features/settings/sandbox-capability-section.settings.invariants.test.tsx`, “sandbox check results > never shows another definition's result while a definition's check is loading, failed or loaded”
  - With the bug back: `Counterexample: [[{"id":"one","kind":"draft","outcome":"found"},{"id":"two","kind":"draft","outcome":"refused"}]]`

### 99c42313-1: Sandbox check shown as Blocked while running, not started or failed

- Fix: [`99c42313`](https://github.com/anantjain-xyz/wallie-dev/commit/99c42313b72bf7bee40b1badbc1c6d30d042beaf) ([#153](https://github.com/anantjain-xyz/wallie-dev/pull/153))
- Invariant: For every checklist mode, check state, connection and repository, the sandbox check item shows Blocked exactly without a sandbox connection, Unavailable with a connection but no repository, and otherwise the label and tone of its check state; and with both, the setup-check row status differs for never run, running, passed and failed.
- Root cause: enum-not-exhaustive
- Test: `src/features/onboarding/runtime-readiness.invariants.test.ts`, “sandbox capability check item > gives every check state its own label, tone and row status, and says Blocked only without a sandbox connection”
  - With the bug back: `AssertionError: onboarding, null, connected true, repository false: expected [ 'Blocked', 'warning' ] to deeply equal [ 'Unavailable', 'neutral' ]`
- Note: Two proofs: the checklist item, and the row status that both tables now show.

### 9b1ae914-1: New session dialog hung on Loading when its chunk failed

- Fix: [`9b1ae914`](https://github.com/anantjain-xyz/wallie-dev/commit/9b1ae91407f2b00ff265c20187e6ccc5e84ac162) ([#815](https://github.com/anantjain-xyz/wallie-dev/pull/815))
- Invariant: For every number of failed downloads in a row (0 to 4), each one ends in an error with Try again and no loading state, and the first success after them shows the form.
- Root cause: swallowed-error
- Test: `src/components/app-shell/new-session-action.invariants.test.tsx`, “lazy new session dialog > ends every failed download in an error with a retry, and shows the form after the one that succeeds”
  - With the bug back: `AssertionError: expected <div aria-busy="true" …(1)>…(2)</div> to be null`

### 9b1ae914-2: Cancelling a ?create=1 launch stranded the user on another factory's Sessions

- Fix: [`9b1ae914`](https://github.com/anantjain-xyz/wallie-dev/commit/9b1ae91407f2b00ff265c20187e6ccc5e84ac162) ([#815](https://github.com/anantjain-xyz/wallie-dev/pull/815))
- Invariant: For every page of the workspace, cancelling a session launched from it returns there without launch parameters; for every return address outside the workspace or malformed, it goes to the factory Sessions page instead.
- Root cause: state-lost-on-navigation
- Test: `src/components/app-shell/shell-header.launch.invariants.test.tsx`, “launching a session from another page > returns on Cancel to the workspace page it was launched from, and to no address outside the workspace”
  - With the bug back: `Counterexample: [{"hash":"","path":[],"query":[]}] Got AssertionError: expected [ Array(1) ] to deeply equal [ '/w/acme' ]`

### 9b1ae914-3: Theme toggle announced a contradictory pressed state

- Fix: [`9b1ae914`](https://github.com/anantjain-xyz/wallie-dev/commit/9b1ae91407f2b00ff265c20187e6ccc5e84ac162) ([#815](https://github.com/anantjain-xyz/wallie-dev/pull/815))
- Invariant: In each of the three theme settings, the theme button, whose name states the setting, has no aria-pressed.
- Root cause: conflicting-aria-state
- Test: `src/components/app-shell/theme-toggle.invariants.test.tsx`, “theme button > says the theme in its name alone and never claims to be pressed, for every theme it reaches”
  - With the bug back: `AssertionError: expected 'false' to be null`

### 9d9dd25e-1: Historical memory views could manage the live note

- Fix: [`9d9dd25e`](https://github.com/anantjain-xyz/wallie-dev/commit/9d9dd25e4614d3c440c477785c1f34b26efa1214) ([#835](https://github.com/anantjain-xyz/wallie-dev/pull/835))
- Invariant: For every combination of live, viewed and requested revision, decision, history page, forgotten and archived state, Edit, Forget, Approve and Reject appear only when the viewed revision is the live one (pending, else current; else the plain view), and an edit starts from the live text and expiry or empty.
- Root cause: action-on-stale-view
- Test: `src/features/factory-content/memory-page-view.invariants.test.tsx`, “Memory note page > offers approve, edit and forget only on the live revision, never on an older one, a decision or a closed record”
  - With the bug back: `Counterexample: [{"archived":false,"before":3,"decision":undefined,"forgotten":false,"state":"pending beside current","viewed":"current"}]`
- Test: `src/features/factory-content/memory-page-view.invariants.test.tsx`, “Memory note page > starts an edit from the live revision's note and expiry, and from an empty form when no revision is live”
  - With the bug back: `Counterexample: ["none","a",null]`

### 9d9dd25e-2: An expired or empty memory revision could be approved

- Fix: [`9d9dd25e`](https://github.com/anantjain-xyz/wallie-dev/commit/9d9dd25e4614d3c440c477785c1f34b26efa1214) ([#835](https://github.com/anantjain-xyz/wallie-dev/pull/835))
- Invariant: For every pending revision, Approve is enabled exactly when its note text is present and its expiry is absent or later than the page's load time, and Reject is always enabled.
- Root cause: missing-precondition
- Test: `src/features/factory-content/memory-page-view.invariants.test.tsx`, “Memory note page > lets a pending revision be approved only with a note and an expiry still ahead, and always be rejected”
  - With the bug back: `Counterexample: ["2026-11-25T00:00:00.000Z"," "]`
- Note: The comparison uses the time the page was loaded; a revision that expires while the page is open is refused by the server with its own message.

### a3308726-1: Capability check with no revision matched a connection with no revision

- Fix: [`a3308726`](https://github.com/anantjain-xyz/wallie-dev/commit/a3308726514372654e3eafc2e583cad6b373f6ce) ([#919](https://github.com/anantjain-xyz/wallie-dev/pull/919))
- Invariant: For every pair of recorded and current revisions (including null and missing) and every pair of providers, a check counts as evidence only if the provider matches and both revisions are the same non-null value.
- Root cause: null-equals-null-match
- Test: `src/features/onboarding/runtime-readiness.invariants.test.ts`, “sandbox check evidence > matches a check to a connection only when both recorded the same revision, so unknown never matches unknown”
  - With the bug back: `AssertionError: vercel@null against vercel@null: expected { Object (currentSetup, verifyItem) } to deeply equal { currentSetup: false, …(1) }`

### a3308726-2: Legacy team/project match kept a rotated sandbox connection verified

- Fix: [`a3308726`](https://github.com/anantjain-xyz/wallie-dev/commit/a3308726514372654e3eafc2e583cad6b373f6ce) ([#919](https://github.com/anantjain-xyz/wallie-dev/pull/919))
- Invariant: For every pair of default connections that differ in provider, revision, status or enabled flag, a check recorded for one never verifies the other, even with the same Vercel team and project; and connection health is connected exactly when the default provider is enabled and its saved status is connected.
- Root cause: legacy-fallback-too-permissive
- Test: `src/features/onboarding/runtime-readiness.invariants.test.ts`, “sandbox check evidence > drops a check once the default connection has another revision, status or provider or is disabled, even with the same team and project”
  - With the bug back: `AssertionError: checked {"enabled":true,"provider":"vercel","revision":"revision-1","status":"connected"}, now {"enabled":true,"provider":"vercel","revision":"revision-2","status":"connected"}: expected { Object (curren…`
- Test: `src/features/onboarding/sandbox-connection-health.invariants.test.ts`, “sandbox connection health > is connected exactly when the default provider is enabled and its saved connection is connected”
  - With the bug back: `AssertionError: {"connections":{"daytona":"none","e2b":"none","vercel":"connected"},"defaultProvider":"vercel","enabled":[]}: expected true to be false // Object.is equality`
- Note: Two proofs: the match by team and project, and the connected flag that the Continue gates read.

### a340c739-1: Artifact Markdown rendered sandbox file paths as live links

- Fix: [`a340c739`](https://github.com/anantjain-xyz/wallie-dev/commit/a340c739432abca4445f110814f1418625525d72) ([#611](https://github.com/anantjain-xyz/wallie-dev/pull/611))
- Invariant: For every sandbox path or file URL, in every generated spelling with valid percent-encoding, artifact Markdown renders no anchor, and an evidence asset is served and linked for an artifact exactly when it belongs to the run and commit that produced the artifact.
- Root cause: untrusted-link-rendered-live
- Test: `src/components/shared/markdown-content.invariants.test.tsx`, “renderMarkdown > renders no link to a sandbox file, however its path, host or valid percent-encoding is spelled, and keeps ordinary links”
  - With the bug back: `Counterexample: ["/vercel/sandbox","https://example.com/tmp/a",(destination) => write(destination.replaceAll("\\", "\\\\"))]`
- Test: `src/app/api/sessions/[sessionId]/validation-evidence/assets/[assetId]/route.artifact-run.invariants.test.ts`, “evidence of an artifact > is served and linked for an artifact exactly when it belongs to the run and commit that produced that artifact”
  - With the bug back: `Counterexample: [[{"artifact":false,"assets":1,"receipt":"same commit"},{"artifact":false,"assets":1,"receipt":"same commit"}]]`

### a38e7ac1-4: Lost workspace-create response allowed a second workspace

- Fix: [`a38e7ac1`](https://github.com/anantjain-xyz/wallie-dev/commit/a38e7ac1b0e8d1cbc03451442898c3d2efc940ac) ([#924](https://github.com/anantjain-xyz/wallie-dev/pull/924))
- Invariant: For every answer to a create request other than a 400 or 409 refusal, submitting again sends no second create request, and for every answer the form opens a workspace exactly when it is a 201 whose body names the workspace and its own setup page.
- Root cause: unconfirmed-write-replayed
- Test: `src/components/onboarding/workspace-onboarding-form.invariants.test.tsx`, “WorkspaceOnboardingForm > sends no second create request after any answer except a 400 or 409 refusal”
  - With the bug back: `Counterexample: ["A",{"outcome":{"body":{"workspace":{"slug":"a"}},"status":201},"resend":false}]`
- Test: `src/components/onboarding/workspace-onboarding-form.invariants.test.tsx`, “WorkspaceOnboardingForm > opens the new workspace exactly when a 201 answer names it and its own setup page”
  - With the bug back: `Counterexample: ["A",{"destination":null,"outcome":{"body":{"redirectTo":"/w/Two Words/onboarding","workspace":{"slug":"Two Words"}},"status":201}}]`

### a38e7ac1-5: Every toast action was announced as "Undo action"

- Fix: [`a38e7ac1`](https://github.com/anantjain-xyz/wallie-dev/commit/a38e7ac1b0e8d1cbc03451442898c3d2efc940ac) ([#924](https://github.com/anantjain-xyz/wallie-dev/pull/924))
- Invariant: For every toast with an action, the live region announces the title followed by the altText the caller gave, or else the action's own label.
- Root cause: hardcoded-accessible-name
- Test: `src/components/ui/toast.invariants.test.tsx`, “announces every toast action by its own label unless the caller gives other words”
  - With the bug back: `Counterexample: ["Aa","Retry",undefined,"assertive"]`

### a38e7ac1-6: Select showed a raw UUID for an option that no longer exists

- Fix: [`a38e7ac1`](https://github.com/anantjain-xyz/wallie-dev/commit/a38e7ac1b0e8d1cbc03451442898c3d2efc940ac) ([#924](https://github.com/anantjain-xyz/wallie-dev/pull/924))
- Invariant: For every option list and every saved value outside it, the trigger of Select and SelectField shows readable text that does not contain the value.
- Root cause: raw-value-leaked-to-ui
- Test: `src/components/ui/select.invariants.test.tsx`, “Select invariants > never shows a saved value that no option matches”
  - With the bug back: `Counterexample: ["field",[{"disabled":false,"label":"Alpha 0","value":"option-0"}],"a-a/a"]`

### a503f74d-1: Long page titles push header actions onto a second row

- Fix: [`a503f74d`](https://github.com/anantjain-xyz/wallie-dev/commit/a503f74d632143e8b22bb3a3e300d8af45d77426) ([#350](https://github.com/anantjain-xyz/wallie-dev/pull/350))
- Invariant: For every title length from the sm breakpoint up, right-pinned actions share the title's row at their natural width and the two never exceed the container.
- Root cause: flex-wrap-displaces-actions
- Test: `src/components/ui/page-shell.invariants.test.tsx`, “PageHeader invariants > keeps right-pinned actions beside the title for every title length from sm up”
  - With the bug back: `Counterexample: [{"description":null,"eyebrow":null,"title":30,"actions":4.6},false,40]`

### a9e0b14b-1: Retry offered on sessions the service refuses

- Fix: [`a9e0b14b`](https://github.com/anantjain-xyz/wallie-dev/commit/a9e0b14b1b281e49885b2f4530c318e40380a87b) ([#616](https://github.com/anantjain-xyz/wallie-dev/pull/616))
- Invariant: For every session phase, archived or not, with setup complete, no active run and no exhausted specification budget, a failed or canceled run offers an enabled Retry exactly when retryWallieRun accepts that session, both on the current card and in history; a successful run offers none.
- Root cause: ui-server-rule-drift
- Test: `src/features/wallie/session-wallie-panel.retry.invariants.test.tsx`, “SessionWalliePanel retries > offers Retry on a failed or canceled run exactly when the retry service accepts its session”
  - With the bug back: `AssertionError: expected { archivedAt: null, …(3) } to deeply equal { archivedAt: null, …(3) }`

### a9e0b14b-2: Retry setup checks used the page mode instead of the run

- Fix: [`a9e0b14b`](https://github.com/anantjain-xyz/wallie-dev/commit/a9e0b14b1b281e49885b2f4530c318e40380a87b) ([#616](https://github.com/anantjain-xyz/wallie-dev/pull/616))
- Invariant: For every repository and sandbox setup and either session mode, Retry on a run is enabled exactly when the setup needed by that run's own type is complete.
- Root cause: wrong-entity-checked
- Test: `src/features/wallie/session-wallie-panel.retry.invariants.test.tsx`, “SessionWalliePanel retries > enables Retry on each run by the setup its own type needs, whatever the session's mode”
  - With the bug back: `AssertionError: expected { project: false, code: false, …(2) } to deeply equal { code: false, mode: 'code', …(2) }`

### a9e0b14b-3: Two quick retry clicks sent two requests

- Fix: [`a9e0b14b`](https://github.com/anantjain-xyz/wallie-dev/commit/a9e0b14b1b281e49885b2f4530c318e40380a87b) ([#616](https://github.com/anantjain-xyz/wallie-dev/pull/616))
- Invariant: For every series of Retry clicks made before the first request settles, on the current or an earlier run, exactly one retry request is sent.
- Root cause: state-guard-race
- Test: `src/features/wallie/session-wallie-panel.retry.invariants.test.tsx`, “SessionWalliePanel retries > sends one retry request for any clicks made before that request settles”
  - With the bug back: `Counterexample: [["run-1","run-1"],"failed"]`
- Note: Limited to retry requests: Stop has no synchronous guard, see elsewhere.

### ad11305b-2: A link to a missing screenshot said no screenshots were recorded or nothing

- Fix: [`ad11305b`](https://github.com/anantjain-xyz/wallie-dev/commit/ad11305b39d957be20b67737208b171d897db217) ([#836](https://github.com/anantjain-xyz/wallie-dev/pull/836))
- Invariant: For every set of screenshot records of a benchmark trial and every linked screenshot ID, the trial evidence says the linked screenshot is unavailable exactly when no captured record has that ID, and never says instead that no screenshots were recorded.
- Root cause: dangling-reference-hidden
- Test: `src/features/wallie/browser-screenshot-evidence.invariants.test.tsx`, “benchmark trial screenshot links > say the linked screenshot is unavailable exactly when the trial captured none with that ID”
  - With the bug back: `Counterexample: [[],0,"original"]`
- Note: Covers trial evidence, the scope the fix added the message for.

### ad78cc9e-1: Archived status badge text failed contrast

- Fix: [`ad78cc9e`](https://github.com/anantjain-xyz/wallie-dev/commit/ad78cc9e839949a8d3dff35b1e5ba363d2cb1274) ([#745](https://github.com/anantjain-xyz/wallie-dev/pull/745))
- Invariant: For every status value, theme, surface and density, the badge text keeps a contrast ratio of at least 4.5:1 against its background after opacity is applied.
- Root cause: opacity-reduces-contrast
- Test: `src/components/ui/status.invariants.test.tsx`, “status badge contrast > keeps every status readable at 4.5:1 in every theme, on every surface and at every density”
  - With the bug back: `AssertionError: expected [ …(18) ] to deeply equal []`

### ad90aeed-1: Settings sidebar did not stay in view

- Fix: [`ad90aeed`](https://github.com/anantjain-xyz/wallie-dev/commit/ad90aeedeb452efb9c6de0e8199104934e9a6691) ([#289](https://github.com/anantjain-xyz/wallie-dev/pull/289))
- Invariant: No sticky child of a Settings frame grid is stretched to its row's height at any breakpoint, so it can stick.
- Root cause: css-sticky-stretch
- Test: `src/features/settings/settings-nav.invariants.test.tsx`, “Settings outline > never stretches a sticky child of a Settings frame grid to its row's height, at any screen width”
  - With the bug back: `Counterexample: [false,64]`

### ae4acf3a-1: Skipped onboarding steps are shown as Done

- Fix: [`ae4acf3a`](https://github.com/anantjain-xyz/wallie-dev/commit/ae4acf3a68701fa8c656a1e96077f6c2b4d1bdf1) ([#416](https://github.com/anantjain-xyz/wallie-dev/pull/416))
- Invariant: For every stored onboarding progress, every step in skippedSteps is shown as Skipped in the step list, also when it is in completedSteps or setup is completed.
- Root cause: branch-precedence
- Test: `src/features/onboarding/flow.invariants.test.ts`, “getOnboardingStepRailItems > a step the person skipped is always shown as Skipped, even when it is also recorded as completed or setup has finished”
  - With the bug back: `Counterexample: [{"completedSteps":[],"currentStep":"github","skippedSteps":["verify"],"status":"completed"}]`

### ae7ffb60-1: Deep link focus was lost when a lazy island replaced its section

- Fix: [`ae7ffb60`](https://github.com/anantjain-xyz/wallie-dev/commit/ae7ffb60fd923e03022894b9a918be0ecc25344d) ([#1278](https://github.com/anantjain-xyz/wallie-dev/pull/1278))
- Invariant: After a hash link is reached, focus follows every replacement of the section until the reader's first key press, pointer press, touch move or wheel, and is not moved by a replacement after it.
- Root cause: focus-lost-on-node-replacement
- Test: `src/features/settings/workspace-area-navigation.invariants.test.tsx`, “a #hash link into a Workspace area page > keeps focus on the section through every replacement of its element until the reader's first input, and never moves focus after it”
  - With the bug back: `Counterexample: ["a","replace",[]]`

### b0f153d0-1: Compact issue and pull-request links were too small to tap

- Fix: [`b0f153d0`](https://github.com/anantjain-xyz/wallie-dev/commit/b0f153d0d2741986354b6d87d95193c91a9417ea) ([#748](https://github.com/anantjain-xyz/wallie-dev/pull/748))
- Invariant: For every Linear link, pull request set and compact/quiet combination, each link SessionConnections renders carries ui-touch-target and compiles, with the real stylesheet, to a height or minimum height of at least 24px.
- Root cause: undersized-touch-target
- Test: `src/features/sessions/components/session-connections.invariants.test.tsx`, “SessionConnections > gives every issue link and pull request link the touch-target class and at least 24px of height, compact or not”
  - With the bug back: `Counterexample: [null,null,[],"http://a.aa",false]`
- Note: Heights come from the compiled class list, not from a browser layout; what ui-touch-target adds on coarse pointers is not measured here.

### b17cb111-1: Feedback field errors are not announced and controls are too small on mobile

- Fix: [`b17cb111`](https://github.com/anantjain-xyz/wallie-dev/commit/b17cb111e693342f714a5a17fe5b6307e0d08730) ([#420](https://github.com/anantjain-xyz/wallie-dev/pull/420))
- Invariant: For every feedback draft and server error, the Request changes textarea is aria-invalid exactly when an error shows and its aria-describedby resolves to that error, or to the counter when there is none; and below 40rem every review-bar button is at least 44px tall.
- Root cause: aria-association-missing
- Test: `src/features/sessions/detail/session-review-bar.invariants.test.tsx`, “request changes form > marks the feedback field invalid exactly when an error shows, and describes it with that error or the counter”
  - With the bug back: `Counterexample: ["",null]`
- Test: `src/features/sessions/detail/session-review-bar.invariants.test.tsx`, “review decision layout > keeps every review-bar button at least 44px tall below sm”
  - With the bug back: `Counterexample: [18,false,false,{}]`

### b2eb64d7-1: Repeated Inbox refresh clicks started duplicate reads

- Fix: [`b2eb64d7`](https://github.com/anantjain-xyz/wallie-dev/commit/b2eb64d7ab39c9c6b4a8c3031e64131bf7a8e3b3) ([#826](https://github.com/anantjain-xyz/wallie-dev/pull/826))
- Invariant: For every number of refresh clicks during a pending read, one read is in flight and completion is announced once.
- Root cause: missing-in-flight-guard
- Outcome: **no-test**
- Reason: The Refresh control, its pending state and its completion message were deleted in d2c5b61aa (#1188) and nothing replaced them: Inbox now re-reads only on its own signals, so there is no click or announcement to test. The entry also overstates the bug: recovery.retry() already returned early while a read was in flight (realtime-recovery.ts before b2eb64d7), so extra clicks did nothing and what was missing was the pending feedback.

### b2eb64d7-2: An empty factory-scoped Inbox claimed the user was all caught up

- Fix: [`b2eb64d7`](https://github.com/anantjain-xyz/wallie-dev/commit/b2eb64d7ab39c9c6b4a8c3031e64131bf7a8e3b3) ([#826](https://github.com/anantjain-xyz/wallie-dev/pull/826))
- Invariant: For every combination of factory, item type and page with no items, shown to a member with an active factory, the statement that nothing is waiting appears only with no factory, no type and no page, and every empty factory view or later page links to the Inbox across all factories with the type kept.
- Root cause: scoped-empty-shown-as-global
- Test: `src/features/factory-inbox/inbox-page.invariants.test.tsx`, “inbox page invariants > claims an empty Inbox means nothing is waiting only without a factory, type or page, and links every empty factory view or later page to all factories, for a member with an active factory”
  - With the bug back: `AssertionError: expected 'Inbox zero—nothing waiting on you' not to be 'Inbox zero—nothing waiting on you' // Object.is equality`
- Note: The finite domain (2 factories x 3 types x 2 pages) is enumerated. A member without an active factory sees a different message, which came later, and has no wider Inbox to open.

### b314dfbd-1: Agent prompt draft was tied to a stale base after a conflict

- Fix: [`b314dfbd`](https://github.com/anantjain-xyz/wallie-dev/commit/b314dfbdfe2509e0e667bfb0930f3b8c1a377893) ([#820](https://github.com/anantjain-xyz/wallie-dev/pull/820))
- Invariant: For every sequence of stale-save conflicts and page refreshes with newer revisions, the prompt draft keeps its exact text, and once a newer revision is known it is sent only after its author chose that revision as the base, with that revision's number.
- Root cause: uncontrolled-draft-lost
- Test: `src/features/factory-agents/agent-detail-page.invariants.test.tsx`, “keeps an unsaved prompt draft whenever the agent page refreshes with newer revisions”
  - With the bug back: `Counterexample: [" ",[[1,""]]]`
- Test: `src/features/factory-agents/agent-prompt-form.invariants.test.tsx`, “a prompt draft after another person saved a revision > keeps its exact text, and is sent only from the newer revision once its author chose that as the base”
  - With the bug back: `Counterexample: [" ",[{"newer":1,"theirs":"My draft\n with formatting","failedLoads":0,"arrival":"load after conflict"}],1]`

### b314dfbd-2: The published prompt was not identified for default or older bindings

- Fix: [`b314dfbd`](https://github.com/anantjain-xyz/wallie-dev/commit/b314dfbdfe2509e0e667bfb0930f3b8c1a377893) ([#820](https://github.com/anantjain-xyz/wallie-dev/pull/820))
- Invariant: For every prompt history of up to 45 revisions and every live definition, the agent page's published prompt is exactly the pinned revision, or revision 1 of the unpinned default agent, or none, and it is the revision shown first when the URL names neither a revision nor an older page.
- Root cause: latest-mistaken-for-active
- Test: `src/features/factory-agents/agent-pages-data.invariants.test.ts`, “the prompt revision an agent page calls published > is the pinned one, or revision 1 of an unpinned default agent, wherever it is in the history”
  - With the bug back: `Counterexample: [{"length":42,"pinned":"unpinned","isDefault":true,"requested":undefined,"before":undefined}]`
- Test: `src/features/factory-agents/agent-pages-data.invariants.test.ts`, “the prompt revision an agent page calls published > is the one shown first when the URL names neither a revision nor an older page”
  - With the bug back: `Counterexample: [{"length":2,"pinned":1,"isDefault":false,"requested":undefined,"before":undefined}]`

### b314dfbd-3: A missing published definition revision was reported as "no definition"

- Fix: [`b314dfbd`](https://github.com/anantjain-xyz/wallie-dev/commit/b314dfbdfe2509e0e667bfb0930f3b8c1a377893) ([#820](https://github.com/anantjain-xyz/wallie-dev/pull/820))
- Invariant: For every history of activations, the agent list and the agent page fail when the newest activation's revision cannot be read, and report no release only when the factory has no activation.
- Root cause: error-treated-as-empty
- Test: `src/features/factory-agents/agent-pages-data.invariants.test.ts`, “agent pages when the live factory definition cannot be read > fail, and report nothing published only when the factory has no activation”
  - With the bug back: `Counterexample: [[false],false]`

### b314dfbd-4: Unscoped Agents was unavailable without default-factory access

- Fix: [`b314dfbd`](https://github.com/anantjain-xyz/wallie-dev/commit/b314dfbdfe2509e0e667bfb0930f3b8c1a377893) ([#820](https://github.com/anantjain-xyz/wallie-dev/pull/820))
- Invariant: For every list of factories a viewer can see, an Agents page without a factory in its URL (or with factory=all) opens the default factory if it is visible, else the only visible one, else asks for a choice, and is unavailable only when no factory is visible.
- Root cause: default-not-access-checked
- Test: `src/features/factory-agents/agent-navigation.invariants.test.ts`, “the factory an Agents page opens > without a factory in the URL is the visible default, else the only visible one, else a choice”
  - With the bug back: `Counterexample: [[{"id":"00000000-0000-1000-8000-000000000000","name":"Factory 0","isDefault":false,"status":"active"}],undefined]`

### b4daf978-1: The account button ignores the user's photo

- Fix: [`b4daf978`](https://github.com/anantjain-xyz/wallie-dev/commit/b4daf9788ff1658da775da6ee7fb42946b6178b5) ([#399](https://github.com/anantjain-xyz/wallie-dev/pull/399))
- Invariant: The app header shows the viewer's saved photo, or their initial when they have none; every page that draws the account menu passes it, the layout data comes from the viewer's own profile, and every successful profile save refreshes the route.
- Root cause: saved-state-not-shown
- Test: `src/components/app-shell/account-menu.invariants.test.tsx`, “account menu > shows the viewer's photo in the app header, and their initial only while they have none”
  - With the bug back: `Counterexample: [null,[null],"http://a.aa"] Got AssertionError: expected [] to deeply equal [ 'http://a.aa' ]`
- Test: `src/components/app-shell/app-shell.layout.invariants.test.tsx`, “account menu in the pages > is given the viewer's photo by every page that draws it”
  - With the bug back: `AssertionError: expected [ { attributes: [ 'email' ], …(5) } ] to deeply equal []`
- Test: `src/features/workspaces/workspace-layout-data.invariants.test.ts`, “workspace layout data > hands the shell the photo saved in the viewer's own profile, or null when they have none”
  - With the bug back: `Counterexample: [[{"avatar_url":"http://a.aa","id":"00000000-0000-1000-8000-000000000000"}],0,"00000000-0000-1000-8000-000000000000"] Got AssertionError: expected null to be 'http://a.aa' // Object.is equality`
- Test: `src/features/settings/workspace-profile-section.invariants.test.tsx`, “profile settings > reloads the page around it, so the header shows the change, after each profile that was saved and only then”
  - With the bug back: `Counterexample: ["http://a.aa",[{"photo":"keep","status":200}]] Got AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times`

### b50bb43b-1: Inbox favicon badge crashed React on soft navigation

- Fix: [`b50bb43b`](https://github.com/anantjain-xyz/wallie-dev/commit/b50bb43bca9dff60170053078362cdde11ca42b0) ([#1112](https://github.com/anantjain-xyz/wallie-dev/pull/1112))
- Invariant: For every sequence of badge updates, clears, disposals and soft navigations, every link the framework placed in the head stays attached in its original order, and once the badge is cleared each link has its original rel.
- Root cause: detaching-framework-owned-dom-nodes
- Test: `src/features/factory-inbox/inbox-favicon-controller.invariants.test.ts`, “inbox favicon controller invariants > never detaches or reorders a link the framework put in the head, and gives each its own rel back when the badge clears”
  - With the bug back: `Counterexample: [["icon"],[]]`
- Note: Generated rel values (icon, shortcut icon, upper case, unrelated) and step sequences; a navigation removes the links through their parent exactly as React does.

### b5a67aa6-1: Header actions squeeze the title on phones

- Fix: [`b5a67aa6`](https://github.com/anantjain-xyz/wallie-dev/commit/b5a67aa6e3716e804c370b1ccb203accaacd18cb) ([#413](https://github.com/anantjain-xyz/wallie-dev/pull/413))
- Invariant: For every phone width and every width of the actions, the PageHeader title keeps at least 8rem of the row.
- Root cause: responsive-breakpoint-missing
- Test: `src/components/ui/page-shell.invariants.test.tsx`, “PageHeader invariants > never lets actions of any width squeeze the title below 8rem on phones”
  - With the bug back: `Counterexample: [{"description":null,"eyebrow":null,"title":30,"actions":9.3},{"actionsRightOnDesktop":true,"titleAsChild":false},20]`

### b66a92c7-1: An empty workspace is told that no sessions match

- Fix: [`b66a92c7`](https://github.com/anantjain-xyz/wallie-dev/commit/b66a92c7703885ee621e50eb7f644cbff1aa1045) ([#221](https://github.com/anantjain-xyz/wallie-dev/pull/221))
- Invariant: On the first page of the default factory, viewed without a search, stage or status filter, a list without any session offers to create the first session and never says that no sessions match.
- Root cause: empty-state-blames-wrong-cause
- Test: `src/features/sessions/list/sessions-page.invariants.test.tsx`, “empty sessions list > offers a first session, and never says that no sessions match, on the first unfiltered page of a default factory without sessions”
  - With the bug back: `AssertionError: expected 'No matching sessions' not to contain 'No matching sessions'`
- Note: Every combination of scope, blank search and factory choice is enumerated. Limited to the view that offers onboarding (the active default factory) without filters: with a filter active HEAD intentionally says that no sessions match, and other factories are covered by e167d053-1.

### b79340ba-1: Unavailable factory pages were a dead end

- Fix: [`b79340ba`](https://github.com/anantjain-xyz/wallie-dev/commit/b79340ba2fd506f494148c24b8e91fef347bde9f) ([#744](https://github.com/anantjain-xyz/wallie-dev/pull/744))
- Invariant: For every factory catalog, FactoryUnavailable links to all sessions exactly when an active factory exists, and to factory management exactly when its caller passes that link.
- Root cause: dead-end-error-state
- Test: `src/features/factories/factory-unavailable.invariants.test.tsx`, “FactoryUnavailable invariants > links to a working page whenever an active factory or factory management is open to the member”
  - With the bug back: `Counterexample: [[{"id":"00000000-0000-1000-8000-000000000000","isDefault":false,"name":"","status":"active"}],false,undefined,"a"]`

### b87bb1d1-1: Route progress never finishes on pages with an active run

- Fix: [`b87bb1d1`](https://github.com/anantjain-xyz/wallie-dev/commit/b87bb1d14c93c762c58ed988225fc667a539336e) ([#429](https://github.com/anantjain-xyz/wallie-dev/pull/429))
- Invariant: For every mix of busy status regions, a page with a heading counts as usable unless a route skeleton is mounted; no loading.tsx counts as usable on its own, and none does beside a heading except the seven unmarked files listed under elsewhere.
- Root cause: overbroad-selector
- Test: `src/components/ui/route-progress.invariants.test.tsx`, “route progress invariants > counts a page as usable for every mix of busy regions unless one is a route skeleton”
  - With the bug back: `Counterexample: [[{"busy":false,"marker":true,"role":"status"}]]`
- Test: `src/app/loading.invariants.test.tsx`, “route loading files > never count as loaded content on their own, nor beside a heading unless listed as unmarked”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: A second test, src/app/loading.invariants.test.tsx, renders every loading.tsx with and without a heading and is proven against each of the four skeletons the fix marked.

### b941da70-1: Phone layout squeezed the stage Name field and hid labels in setup

- Fix: [`b941da70`](https://github.com/anantjain-xyz/wallie-dev/commit/b941da70e65dc51134af85a493786e8e8f15345f) ([#1267](https://github.com/anantjain-xyz/wallie-dev/pull/1267))
- Invariant: For every width from 320px up to the sm breakpoint, an editable stage's Name spans every column of a grid row that its buttons do not share; at every width from 320px the header setup link shows text contained in its accessible name; and every fixed label of Verify's primary action is at most 32 characters.
- Root cause: responsive-layout-squeeze
- Test: `src/features/onboarding/pipeline-stage-editor.invariants.test.tsx`, “onboarding stage row layout > gives an editable stage's Name every column of its own grid row at each width from 320px up to the sm breakpoint”
  - With the bug back: `AssertionError: 20rem: expected 1 to be 3 // Object.is equality`
- Test: `src/components/app-shell/resume-setup-link.invariants.test.tsx`, “header setup link > shows text that its accessible name contains at every width from 320px, for every unfinished setup and role”
  - With the bug back: `AssertionError: Resume setup at 20rem: expected '' not to be '' // Object.is equality`
- Test: `src/features/onboarding/steps/action-states.invariants.test.ts`, “verify step > keeps every fixed label of its primary action short enough for one footer row on a 390px phone”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: Three proofs, one for each part of the fix. The first two read the real Tailwind CSS compiled for each width. The footer part checks a character budget, because jsdom cannot measure text; the real wrap of the footer needs a browser layout engine.

### b941da70-2: A new stage's required prompt was hidden behind a closed disclosure

- Fix: [`b941da70`](https://github.com/anantjain-xyz/wallie-dev/commit/b941da70e65dc51134af85a493786e8e8f15345f) ([#1267](https://github.com/anantjain-xyz/wallie-dev/pull/1267))
- Invariant: For every prompt text, error state and role, a stage row renders with the disclosure around its prompt open if and only if the prompt is blank or has an error.
- Root cause: required-field-hidden
- Test: `src/features/onboarding/pipeline-stage-editor.invariants.test.tsx`, “onboarding stage prompt > renders a stage with its prompt field in view whenever the prompt is blank or has an error, and only then”
  - With the bug back: `AssertionError: "", error undefined: expected false to be true // Object.is equality`

### bb2aa88d-1: Self-hosted production exposes the /dev fixture pages

- Fix: [`bb2aa88d`](https://github.com/anantjain-xyz/wallie-dev/commit/bb2aa88d842704f26d18b93d800e11e74303577a) ([#473](https://github.com/anantjain-xyz/wallie-dev/pull/473))
- Invariant: For every combination of WALLIE_DEPLOY_ENV, VERCEL_ENV and NODE_ENV, the deployment is what WALLIE_DEPLOY_ENV names, else what a recognized VERCEL_ENV names, else production exactly when NODE_ENV is production; an unknown WALLIE_DEPLOY_ENV throws.
- Root cause: wrong-environment-signal
- Test: `src/env/deploy.invariants.test.ts`, “deployment environment > is production for every NODE_ENV=production host that neither setting names otherwise, and an unknown WALLIE_DEPLOY_ENV is refused”
  - With the bug back: `AssertionError: {"NODE_ENV":"production"}: expected false to be true // Object.is equality`

### bc568b50-1: Inbox tab counts sat above the label baseline

- Fix: [`bc568b50`](https://github.com/anantjain-xyz/wallie-dev/commit/bc568b50ed2173fb3a80b9fb458d6f4542773bef) ([#1127](https://github.com/anantjain-xyz/wallie-dev/pull/1127))
- Invariant: For every set of view tabs, count and screen, the count and its label are items of one flex row aligned on the baseline.
- Root cause: mixed-size-text-center-aligned
- Test: `src/components/ui/view-tabs.invariants.test.tsx`, “ViewTab > sets every label and its smaller count on one baseline, on every screen”
  - With the bug back: `Counterexample: [["A"],false,0,{"coarsePointer":false,"width":280}]`

### bd0903ad-1: Final approval used a readiness check from before verification changed

- Fix: [`bd0903ad`](https://github.com/anantjain-xyz/wallie-dev/commit/bd0903adf7c0aef7b734ca66c3429685e0b37fac) ([#822](https://github.com/anantjain-xyz/wallie-dev/pull/822))
- Invariant: For every sequence of artifact and PR-verification changes, rechecks and answers in any order, useApprovalReview shows only a review requested after the last change; and for every page verification state, or none, and every answered delivery state, SessionReviewBar enables Approve only without an open blocking request and while every gate that applies says ready: the delivery where it is required, and with it the page's verification where there is one.
- Root cause: stale-async-response
- Test: `src/features/sessions/detail/use-approval-review.invariants.test.ts`, “useApprovalReview > only shows an approval review requested after the last change of artifact or PR verification, and shows the newest one once answered, whatever order answers arrive in”
  - With the bug back: `Counterexample: [{"artifact":"artifact-1","verification":undefined},[{"kind":"show","next":{"artifact":"artifact-1","verification":"blocked"}},{"kind":"answer","fails":false,"pick":0},{"kind":"recheck"},{"kind":"recheck…`
- Test: `src/features/sessions/detail/session-review-bar.display.invariants.test.tsx`, “SessionReviewBar > enables Approve only without an open blocking request and while every gate says ready: the approval review where it is required, and with it the page's PR verification where there is one”
  - With the bug back: `AssertionError: {"blockingCount":0,"delivery":null,"verification":"unknown"}: expected true to be false // Object.is equality`

### bd0903ad-2: Archiving a running session stopped its work without warning

- Fix: [`bd0903ad`](https://github.com/anantjain-xyz/wallie-dev/commit/bd0903adf7c0aef7b734ca66c3429685e0b37fac) ([#822](https://github.com/anantjain-xyz/wallie-dev/pull/822))
- Invariant: For every phase status and latest run status, clicking Archive sends the archive request at once exactly when no work is in progress; otherwise nothing is sent until the reader confirms, and then it is sent once.
- Root cause: unconfirmed-side-effect
- Test: `src/features/sessions/detail/session-detail-page-client.archive.invariants.test.tsx`, “archiving from the session page > archives at once only when nothing would be stopped, and otherwise waits for confirmation: in_progress with latest run queued”
  - With the bug back: `AssertionError: expected [ { body: {}, method: 'POST', …(1) } ] to have a length of +0 but got 1`

### bd0903ad-3: Compare-to-previous picked an older version when the predecessor was missing

- Fix: [`bd0903ad`](https://github.com/anantjain-xyz/wallie-dev/commit/bd0903adf7c0aef7b734ca66c3429685e0b37fac) ([#822](https://github.com/anantjain-xyz/wallie-dev/pull/822))
- Invariant: For every list of recorded versions, with gaps and repeats, the panel compares by default with the only artifact at version - 1, and loads no comparison when that version is missing or recorded more than once.
- Root cause: nearest-instead-of-exact
- Test: `src/features/sessions/review/revision-review-panel.invariants.test.tsx`, “default comparison > compares with the one artifact at exactly the previous version, and with none when that version is missing or recorded twice”
  - With the bug back: `Counterexample: [3,[1]]`

### be866a24-1: OpenCode provider key draft followed a provider change

- Fix: [`be866a24`](https://github.com/anantjain-xyz/wallie-dev/commit/be866a24d9db523451f758414afae3ac6611cd4a) ([#817](https://github.com/anantjain-xyz/wallie-dev/pull/817))
- Invariant: For every order of provider ID edits, model changes, key input and saves, each OpenCode provider key sent was typed while the same trimmed provider ID was in the field, and changing that ID empties the key field.
- Root cause: draft-not-keyed-to-target
- Test: `src/features/settings/opencode-connection-panel.invariants.test.tsx`, “OpenCode provider keys > are saved only for the provider they were typed for, through every order of provider, model, key and save steps”
  - With the bug back: `Counterexample: [undefined,[{"kind":"key","text":"k"},{"kind":"provider","text":"openai"},{"kind":"save","ok":false}]]`

### be866a24-2: Turning off Linear intake validated and submitted unsaved filter edits

- Fix: [`be866a24`](https://github.com/anantjain-xyz/wallie-dev/commit/be866a24d9db523451f758414afae3ac6611cd4a) ([#817](https://github.com/anantjain-xyz/wallie-dev/pull/817))
- Invariant: For every saved Linear intake policy, loaded or saved since, and every unsaved draft (an empty one included), turning intake off sends one command that carries the last saved statuses and label.
- Root cause: unsaved-draft-submitted
- Test: `src/features/factory-connectors/linear-policies.invariants.test.tsx`, “LinearConnectorPolicies > turns intake off with the last saved filters, whatever the unsaved ones are”
  - With the bug back: `Counterexample: [{"stateIds":["68300000-0000-4000-8000-000000000010"],"labelId":null},null,{"stateIds":[],"labelId":"68300000-0000-4000-8000-000000000020"}]`
- Note: Three proofs: validating the draft, sending its statuses and sending its label are each caught alone.

### be866a24-3: Approvers with the same or no name could not be told apart

- Fix: [`be866a24`](https://github.com/anantjain-xyz/wallie-dev/commit/be866a24d9db523451f758414afae3ac6611cd4a) ([#817](https://github.com/anantjain-xyz/wallie-dev/pull/817))
- Invariant: For every member list, each selectable approver in a stage row has a non-blank label that contains no member id, and two approvers with the same name have different details unless both lack an email.
- Root cause: ambiguous-label
- Test: `src/features/onboarding/pipeline-stage-editor.invariants.test.tsx`, “onboarding stage approvers > labels every selectable approver with a non-blank name that is never a member id”
  - With the bug back: `Counterexample: [[],false]`
- Test: `src/features/onboarding/pipeline-stage-editor.invariants.test.tsx`, “onboarding stage approvers > tells apart approvers who share a name by their details, unless two of them have no email”
  - With the bug back: `Counterexample: [[]]`
- Note: Two proofs, for the label and for the details. Narrowed: at HEAD two members with the same name and role and no email still read the same, and the onboarding editor replaces the label of unnamed approvers (see elsewhere).

### be866a24-4: A failed Linear policy load could not be retried

- Fix: [`be866a24`](https://github.com/anantjain-xyz/wallie-dev/commit/be866a24d9db523451f758414afae3ac6611cd4a) ([#817](https://github.com/anantjain-xyz/wallie-dev/pull/817))
- Invariant: After each of up to five failed Linear policy loads (offline, 5xx or malformed answer from either route), the panel offers a retry, and the first load that succeeds shows the policy.
- Root cause: no-recovery-from-error
- Test: `src/features/factory-connectors/linear-policies.invariants.test.tsx`, “LinearConnectorPolicies > offers a retry after every failed policy load, and shows the policies once a load succeeds”
  - With the bug back: `Counterexample: [[{"route":"/linear-discovery/","answer":"offline"}],{"stateIds":["68300000-0000-4000-8000-000000000012","68300000-0000-4000-8000-000000000019"],"labelId":null}]`

### be8e3b34-1: The current run is listed twice

- Fix: [`be8e3b34`](https://github.com/anantjain-xyz/wallie-dev/commit/be8e3b3466203b52d9d3767ac7b47e09782003ab) ([#379](https://github.com/anantjain-xyz/wallie-dev/pull/379))
- Invariant: For every list of up to eight runs, whichever stage is current and whichever run is open, each run is rendered exactly once in the panel.
- Root cause: duplicate-rendering
- Test: `src/features/wallie/session-wallie-panel.retry.invariants.test.tsx`, “SessionWalliePanel retries > shows every loaded run exactly once, whichever run is current or open”
  - With the bug back: `Counterexample: [[{"stage_id":"build","status":"queued"}],"build",0]`

### bf83563c-1: Factory Content test fixture missed a required scope field

- Fix: [`bf83563c`](https://github.com/anantjain-xyz/wallie-dev/commit/bf83563c555e14ea884c8770b354767335178706) ([#841](https://github.com/anantjain-xyz/wallie-dev/pull/841))
- Root cause: test-fixture-type-error
- Outcome: **not-a-bug**
- Reason: The diff changes only content-data.test.ts (mockScope gains actorMemberId and a separate actorUserId); its message says "Assertions and production code are unchanged." No product behaviour was wrong: main only failed type checking, because #830 added GovernanceScope.actorMemberId while another branch added this fixture. loadMemoryPage reads neither id. The required "lint-and-format" check runs tsc over every fixture, which is already the universal form of this rule.

### c152129b-1: Workflow multi-select dropped other choices on a plain click

- Fix: [`c152129b`](https://github.com/anantjain-xyz/wallie-dev/commit/c152129b26295eee48bfc5615d22703873eb8047) ([#865](https://github.com/anantjain-xyz/wallie-dev/pull/865))
- Invariant: In each of the four workflow checkbox pickers (approvers, route destinations, rules eligible for repair, assigned branch outputs), for every initial selection and sequence of clicks, a click changes exactly the clicked choice and the saved ids stay in option order, after any saved ids that are no longer offered.
- Root cause: native-control-misuse
- Test: `src/features/factory-workflows/editor-fields.invariants.test.tsx`, “checkbox pickers > changes only the clicked choice of 'Required approvers' and keeps the rest in option order”
  - With the bug back: `Counterexample: [[],[0,0]]`
- Test: `src/features/factory-workflows/editor-fields.invariants.test.tsx`, “checkbox pickers > changes only the clicked choice of 'Allowed route destinations' and keeps the rest in option order”
  - With the bug back: `Counterexample: [[],[0,0]]`
- Test: `src/features/factory-workflows/editor-fields.invariants.test.tsx`, “checkbox pickers > changes only the clicked choice of 'Rules eligible for repair' and keeps the rest in option order”
  - With the bug back: `Counterexample: [[],[0,0]]`
- Test: `src/features/factory-workflows/editor-fields.invariants.test.tsx`, “checkbox pickers > changes only the clicked choice of 'Assigned branch outputs' and keeps the rest in option order”
  - With the bug back: `Counterexample: [[],[0,0]]`

### c199b68c-1: Split failure groups were labelled by array position

- Fix: [`c199b68c`](https://github.com/anantjain-xyz/wallie-dev/commit/c199b68c1ab67ec29f2496d763ca4fe13fd41531) ([#833](https://github.com/anantjain-xyz/wallie-dev/pull/833))
- Invariant: For every list of one to three split groups, in any order, each link is named by the side recorded on that group.
- Root cause: positional-identity
- Test: `src/features/factory-failures/failure-group-detail-view.invariants.test.tsx`, “failure group page links > name every split group by its recorded side, whichever groups are listed and in whatever order”
  - With the bug back: `Counterexample: [{"id":"00000000-0000-1000-8000-000000000000","agent_id":"00000000-0000-1000-8000-000000000000","task_class_slug":"build","symptom_kind":"scorer","symptom_label":"check-a","failure_count":1,"support_coun…`

### c199b68c-2: Improvements link from a split group pointed at the partition id

- Fix: [`c199b68c`](https://github.com/anantjain-xyz/wallie-dev/commit/c199b68c1ab67ec29f2496d763ca4fe13fd41531) ([#833](https://github.com/anantjain-xyz/wallie-dev/pull/833))
- Invariant: From an original failure group and from either part split from it, the improvements link filters by the original group.
- Root cause: wrong-entity-id
- Test: `src/features/factory-failures/failure-group-detail-view.invariants.test.tsx`, “failure group page links > open improvements for the original group, from it and from each part split from it”
  - With the bug back: `Counterexample: [{"id":"00000000-0000-1000-8000-000000000000","agent_id":"00000000-0000-1000-8000-000000000000","task_class_slug":"build","symptom_kind":"scorer","symptom_label":"check-a","failure_count":1,"support_coun…`

### c199b68c-4: Failure evidence run link omitted the attempt

- Fix: [`c199b68c`](https://github.com/anantjain-xyz/wallie-dev/commit/c199b68c1ab67ec29f2496d763ca4fe13fd41531) ([#833](https://github.com/anantjain-xyz/wallie-dev/pull/833))
- Invariant: For every failure listed on a failure group page, the run link opens the recorded run attempt, a scorer failure's evidence link opens the recorded evaluation attempt, and a validation failure's evidence link, shown exactly when the evidence is available, opens that failure's own evidence.
- Root cause: unpinned-evidence-link
- Test: `src/features/factory-failures/failure-group-detail-view.invariants.test.tsx`, “failure group page links > open the run attempt and the evidence each listed failure was recorded on”
  - With the bug back: `Counterexample: [{"id":"00000000-0000-1000-8000-000000000000","agent_id":"00000000-0000-1000-8000-000000000000","task_class_slug":"build","symptom_kind":"scorer","symptom_label":"check-a","failure_count":1,"support_coun…`
- Note: Two proofs: the run link and the validation evidence link each lost the attempt before the fix.

### c314710f-1: Connector Resources test drove a native select that had been replaced

- Fix: [`c314710f`](https://github.com/anantjain-xyz/wallie-dev/commit/c314710f8460b79eee4681bb034921cc72a9db69) ([#857](https://github.com/anantjain-xyz/wallie-dev/pull/857))
- Invariant: Every selectOption(s) call in a unit test or browser spec names a field that the app renders as a native select, or sits in a test that replaces the shared picker with a native select.
- Root cause: fixture-drift
- Test: `src/lib/verification/native-select-interactions.invariants.test.ts`, “tests that choose an option > use the native select helpers only on fields that the app, or the test itself, renders as a native select”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: The bug was in a test, so the proof puts the failing line back into resources.test.tsx. The scan covers the choosing of options, not toHaveValue, and matches fields by label. A call whose target it cannot read is a failure.

### c3dc1f27-1: Approval showed the next stage before the server confirmed it

- Fix: [`c3dc1f27`](https://github.com/anantjain-xyz/wallie-dev/commit/c3dc1f27032175e0634365af40e519fecbdc6089) ([#873](https://github.com/anantjain-xyz/wallie-dev/pull/873))
- Invariant: For every answer that does not confirm an approval, the stage timeline shows the last confirmed stage and phase from the click on Approve until the answer and after it.
- Root cause: premature-optimistic-update
- Test: `src/features/sessions/detail/session-detail-page-client.review.invariants.test.tsx`, “session decisions > shows the last confirmed stage and phase from the click on Approve until the server confirms, and still shows them when it refuses or the answer is lost”
  - With the bug back: `Counterexample: [() => Response.json(body),1]`

### c3dc1f27-2: Reviewer could act on an artifact that was no longer the current version

- Fix: [`c3dc1f27`](https://github.com/anantjain-xyz/wallie-dev/commit/c3dc1f27032175e0634365af40e519fecbdc6089) ([#873](https://github.com/anantjain-xyz/wallie-dev/pull/873))
- Invariant: For every session state, approve and request changes are enabled and send a decision exactly when the session is awaiting review, not archived, and its current stage and artifact version are those of the displayed artifact.
- Root cause: stale-review-target
- Test: `src/features/sessions/detail/session-detail-page-client.review.invariants.test.tsx`, “session decisions > sends a decision only for an awaiting, unarchived session whose current stage and version are the ones displayed”
  - With the bug back: `Counterexample: [{"archived":false,"phaseStatus":"awaiting_review","sameStage":true,"version":2},"approve"]`

### c3dc1f27-3: Phase-action response for another session was accepted

- Fix: [`c3dc1f27`](https://github.com/anantjain-xyz/wallie-dev/commit/c3dc1f27032175e0634365af40e519fecbdc6089) ([#873](https://github.com/anantjain-xyz/wallie-dev/pull/873))
- Invariant: For every decision and every valid answer that names another session, the stage timeline stays as it was and the decision is reported as not confirmed; the same answer for this session is applied.
- Root cause: missing-response-identity-check
- Test: `src/features/sessions/detail/session-detail-page-client.review.invariants.test.tsx`, “session decisions > ignores an otherwise valid answer that names another session, leaves the page as it was and reports the decision as not confirmed”
  - With the bug back: `Counterexample: ["approve","00000000-0000-1000-8000-000000000000",1]`

### c3dc1f27-4: Approve stayed enabled for an unverified artifact and showed the wrong blocker

- Fix: [`c3dc1f27`](https://github.com/anantjain-xyz/wallie-dev/commit/c3dc1f27032175e0634365af40e519fecbdc6089) ([#873](https://github.com/anantjain-xyz/wallie-dev/pull/873))
- Invariant: For every combination of verified artifact, running action, blocking count and delivery state, Request changes is enabled only for a verified artifact with no action running, Approve additionally only when the loaded review has no blocker, and the blocker named is the first one that is not the artifact's own feedback.
- Root cause: missing-disabled-guard
- Test: `src/features/sessions/detail/session-review-bar.invariants.test.tsx`, “review decision availability > enables a decision only for a verified artifact with no action running, and Approve only once a loaded review has no blocker”
  - With the bug back: `Counterexample: [false,null,{"blockingCount":0,"delivery":null}]`
- Test: `src/features/sessions/detail/session-review-bar.invariants.test.tsx`, “review decision availability > names the first delivery blocker that is not the artifact's own blocking feedback”
  - With the bug back: `Counterexample: [["artifact_blocking_feedback_open","github_pr_draft"],"blocked"]`

### c3dc1f27-5: Displayed-artifact notification lagged a paint behind the artifact

- Fix: [`c3dc1f27`](https://github.com/anantjain-xyz/wallie-dev/commit/c3dc1f27032175e0634365af40e519fecbdc6089) ([#873](https://github.com/anantjain-xyz/wallie-dev/pull/873))
- Invariant: For every sequence of artifacts, in every React commit the artifact identity and the old-version flag last reported to the page equal what the panel displays in that commit.
- Root cause: effect-after-paint-race
- Test: `src/features/sessions/detail/artifact-panel.invariants.test.tsx`, “ArtifactPanel > tells the page which artifact is displayed, and whether it is an old one, in the same commit that displays it”
  - With the bug back: `Counterexample: [["formatted"],false]`

### c4110720-1: Account menu ignored arrow keys

- Fix: [`c4110720`](https://github.com/anantjain-xyz/wallie-dev/commit/c4110720531515b0af3822e206e46b54ca4cac1a) ([#261](https://github.com/anantjain-xyz/wallie-dev/pull/261))
- Invariant: The account menu, opened from the keyboard, focuses its first action, and any sequence of ArrowUp, ArrowDown, Home and End moves focus among its actions, stopping at both ends.
- Root cause: incomplete-aria-pattern
- Test: `src/components/app-shell/account-menu.invariants.test.tsx`, “account menu > opens on its first action and lets Arrow, Home and End keys reach every action”
  - With the bug back: `Counterexample: [null,true,["ArrowDown"]] Got AssertionError: expected -1 to be +0 // Object.is equality`

### c4126609-1: Renaming a stage slug loses its completion state

- Fix: [`c4126609`](https://github.com/anantjain-xyz/wallie-dev/commit/c4126609db57a4c219721b11a995c011cb9e0e6d) ([#411](https://github.com/anantjain-xyz/wallie-dev/pull/411))
- Invariant: After any stage slug rename, a stage stays recorded as completed once, both for realtime rows and for approvals made here; slugs are compared only when a stage id is missing.
- Root cause: mutable-key-used-as-identity
- Test: `src/features/sessions/detail/realtime.updates.invariants.test.ts`, “stage completions after a slug rename > stay recorded once per stage when realtime rows arrive under the new slugs”
  - With the bug back: `Counterexample: [{"completedBefore":[3],"completedAfter":[3,0],"slugs":["build","plan","plan-0","verify-1"]}]`
- Test: `src/features/sessions/detail/realtime.updates.invariants.test.ts`, “stage completions after a slug rename > stay recorded once per stage when approvals made here use the new slugs”
  - With the bug back: `Counterexample: [{"completedBefore":[2],"completedAfter":[2,0],"slugs":["build","plan","build-0","verify-1"]}]`
- Note: Two proofs, realtime.ts and optimistic.ts. The timeline half is c4126609-2 in stage-timeline.invariants.test.tsx, and the SQL half is covered by supabase/tests/session_completion_identity.sql.

### c4126609-2: The stage timeline claims stages are done that were never approved

- Fix: [`c4126609`](https://github.com/anantjain-xyz/wallie-dev/commit/c4126609db57a4c219721b11a995c011cb9e0e6d) ([#411](https://github.com/anantjain-xyz/wallie-dev/pull/411))
- Invariant: For every pipeline, completion history, current stage and phase, a stage reads Completed exactly when it is the current stage of an approved session, or another stage with a completion recorded for its id (or, in legacy rows without an id, its slug).
- Root cause: status-inferred-from-position
- Test: `src/features/sessions/detail/stage-timeline.invariants.test.tsx`, “stage timeline status invariants > shows Completed only for a recorded completion of that stage, or the current stage of an approved session”
  - With the bug back: `Counterexample: [2,1,"in_progress",[]]`

### c4dcb1dd-2: Static import of ESM-only Octokit broke the worker

- Fix: [`c4dcb1dd`](https://github.com/anantjain-xyz/wallie-dev/commit/c4dcb1dd987b4e94ad7b709df1dfb8513f1b705d) ([#69](https://github.com/anantjain-xyz/wallie-dev/pull/69))
- Invariant: For every module the worker loads at startup, every statically imported package resolves through a CommonJS require.
- Root cause: esm-only-static-import
- Test: `src/worker/static-imports.invariants.test.ts`, “imports statically, in every module the worker loads at startup, only packages its CommonJS loader can resolve”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: All static imports in the worker's startup graph are enumerated and resolved by Node itself. pull-request.ts, the other module the fix changed, was removed in 5ed4d0b8 (#562); its successors are in the scanned graph.

### c604344f-1: Workflow publish rejection hidden behind a generic message

- Fix: [`c604344f`](https://github.com/anantjain-xyz/wallie-dev/commit/c604344ff29c104cd39bd12b9e5e1e2f1df46667) ([#957](https://github.com/anantjain-xyz/wallie-dev/pull/957))
- Invariant: For every reason text the server returns with a 422 to a publish and no field diagnostics, the editor's alert is exactly that text and the saved draft stays open and publishable.
- Root cause: opaque-error
- Test: `src/features/factory-workflows/workflow-editor.invariants.test.tsx`, “a refused publish > shows the server's reason for every 422 without field diagnostics and leaves the saved draft open”
  - With the bug back: `Counterexample: ["!",{}]`

### c66b4dc7-1: Readiness stayed stale after saving a credential

- Fix: [`c66b4dc7`](https://github.com/anantjain-xyz/wallie-dev/commit/c66b4dc7634de79a55884b235f37b4ebc3ebdd64) ([#114](https://github.com/anantjain-xyz/wallie-dev/pull/114))
- Invariant: For a Codex, Claude Code or OpenCode Zen key, after every status check, save and removal in the Agent step's provider panel, the onboarding data the step uses has the server's connected state without a reload.
- Root cause: missing-state-propagation
- Test: `src/features/onboarding/steps/runtime-step.provider-access.invariants.test.tsx`, “the Agent step's view of personal provider access > matches the server after every check, save and removal of 'codex' access”
  - With the bug back: `AssertionError: expected false to be true // Object.is equality`
- Test: `src/features/onboarding/steps/runtime-step.provider-access.invariants.test.tsx`, “the Agent step's view of personal provider access > matches the server after every check, save and removal of 'claude-code' access”
  - With the bug back: `AssertionError: expected false to be true // Object.is equality`
- Note: Corrected from "exactly once": OpenCode removal reports twice (the change, then a refresh), which is harmless. Finite domain, enumerated: loaded and actual state, then two changes. Cursor is not included, because its sign-in runs in a popup.

### c66b4dc7-2: Credential label contradicted its state

- Fix: [`c66b4dc7`](https://github.com/anantjain-xyz/wallie-dev/commit/c66b4dc7634de79a55884b235f37b4ebc3ebdd64) ([#114](https://github.com/anantjain-xyz/wallie-dev/pull/114))
- Invariant: For every agent provider and credential state, the readiness detail says a credential is saved exactly when it is connected and says to reconnect exactly when a Codex or Cursor sign-in expired or needs reconnecting, whatever its dates, account and type are.
- Root cause: derived-from-wrong-field
- Test: `src/features/onboarding/runtime-readiness.invariants.test.ts`, “agent credential readiness > says a credential is saved exactly when it is connected, and to reconnect exactly when it expired, whatever its dates and type”
  - With the bug back: `Counterexample: ["codex","connected",{"checkedAt":"2026-01-01T00:00:00.000Z","updatedAt":null},{"accountEmail":null,"credentialType":null,"expiresAt":null,"reconnectReason":null}]`
- Note: The health panel that had the bug was removed; buildRuntimeReadiness is its successor. Two proofs: Codex and the Anthropic key each used updatedAt.

### c982dac1-1: Sticky decision bar painted over the sticky shell header

- Fix: [`c982dac1`](https://github.com/anantjain-xyz/wallie-dev/commit/c982dac197d8c455b39e96422eb76f6096fbf16d) ([#1055](https://github.com/anantjain-xyz/wallie-dev/pull/1055))
- Invariant: Every z-index declared in a CSS module under src is strictly lower than the sticky shell header's, except the below-64rem comments sheet and its selection action, and the top bars of the landing and docs pages, which render outside the shell.
- Root cause: z-index-layer-collision
- Test: `src/features/sessions/detail/session-review-layout.invariants.test.tsx`, “session review layout > stacks every positioned rule of a CSS module below the sticky shell header, apart from the comments sheet and the top bars of the landing and docs pages”
  - With the bug back: `AssertionError: expected [ { …(3) } ] to deeply equal []`
- Note: The comments sheet (z-index 30/31) covers the page on purpose below 64rem and is listed as an exception with a reason. The landing and docs top bars (z-index 30, added in #1346) are listed too: those pages have no shell header to cover.

### ca1607fc-1: Capability without recorded detail is shown as a failure

- Fix: [`ca1607fc`](https://github.com/anantjain-xyz/wallie-dev/commit/ca1607fcc5d4dd97495ec8a1450f2c8a8a6f0493) ([#214](https://github.com/anantjain-xyz/wallie-dev/pull/214))
- Invariant: For every set of capability results and every check status, a capability is Blocked only if it is not ok and has a detail, Healthy if ok, and Not started otherwise.
- Root cause: missing-data-treated-as-failure
- Test: `src/features/settings/sandbox-capability-section.settings.invariants.test.tsx`, “sandbox check results > calls a capability blocked only when it failed with a recorded detail, and not started when nothing was recorded”
  - With the bug back: `Counterexample: [[undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined],"success"]`

### ca1607fc-2: Capability check time ignores the shared date format

- Fix: [`ca1607fc`](https://github.com/anantjain-xyz/wallie-dev/commit/ca1607fcc5d4dd97495ec8a1450f2c8a8a6f0493) ([#214](https://github.com/anantjain-xyz/wallie-dev/pull/214))
- Invariant: The first markup of a finished sandbox capability check on a UTC/en-US server is identical in every tested browser locale and time zone, with formatters made at import included.
- Root cause: hydration-locale-mismatch
- Test: `src/features/settings/sandbox-capability-section.dates.invariants.test.tsx`, “sandbox capability check time > renders the same first markup for a check on a server and in browsers of other locales and time zones”
  - With the bug back: `Counterexample: [new Date("2020-01-01T00:00:00.000Z")]`
- Note: The fixed RelativeTime was replaced by TimeDisplay in 2d8f24a2a (#964); the test covers the current component.

### ca3ef936-2: Skipping Linear left no pointer to where it can be connected later

- Fix: [`ca3ef936`](https://github.com/anantjain-xyz/wallie-dev/commit/ca3ef936513cb0f4f0a08de0f51e8dbdeed025e8) ([#1252](https://github.com/anantjain-xyz/wallie-dev/pull/1252))
- Invariant: For every active step, skip state and saved-key state, the setup page (outside the step's own content) links to Workspace integrations at Linear exactly when the step is Linear, Linear was skipped and neither the health nor the loaded secrets show a key.
- Root cause: recovery-path-removed
- Test: `src/features/onboarding/onboarding-page-client.invariants.test.tsx`, “OnboardingPageClient > the Linear step links to Integrations at Linear exactly when Linear was skipped and no key is saved, and no other step does”
  - With the bug back: `AssertionError: {"currentStep":"linear","keyReported":false,"keyVisible":false,"skipped":true}: expected [] to deeply equal [ Array(1) ]`

### cae60c58-1: Buttons used a CSS class that does not exist

- Fix: [`cae60c58`](https://github.com/anantjain-xyz/wallie-dev/commit/cae60c58f9affffecea9a3fb68ab88a05684c6fe) ([#1115](https://github.com/anantjain-xyz/wallie-dev/pull/1115))
- Invariant: Every ui-\* class name written in a string or template of a non-test source file under src is defined by a selector in some src stylesheet, except the four names the test lists with a reason (a module path, two unstyled hooks and a composed toast prefix).
- Root cause: undefined-css-class
- Test: `src/app/globals.ui-classes.invariants.test.ts`, “ui-_ classes > defines in a stylesheet every ui-_ class a component names, apart from the listed unstyled names”
  - With the bug back: `AssertionError: expected [ [ 'ui-button-secondary', …(1) ] ] to deeply equal []`

### cc80dc46-2: A 30-minute ceiling repeated in several places ended most Build attempts

- Fix: [`cc80dc46`](https://github.com/anantjain-xyz/wallie-dev/commit/cc80dc46580a84ee012b6d54878bc8801dad6942) ([#1034](https://github.com/anantjain-xyz/wallie-dev/pull/1034))
- Invariant: For every attempt timeout from 1 ms to 24 hours, the Node and Cloudflare worker environments accept it, the Workflow step that runs the attempt lasts at least as long, and the database accepts it as a dispatch deadline, as a phase budget and within a sandbox reservation; from 1 minute up, the sandbox is requested for exactly the time the attempt has left; both environments refuse timeouts longer than 24 hours.
- Root cause: duplicated-limit-disagrees
- Test: `cloudflare/tests/attempt-timeout.invariants.test.ts`, “lets every attempt timeout up to 24 hours pass both worker environments and finish inside the Workflow's step, and refuses longer ones”
  - With the bug back: `Counterexample: [1800001,86400001]`
- Test: `src/lib/pipeline/processor-sandbox-lifetime.invariants.test.ts`, “asks for a sandbox that lives as long as the attempt may still run, for every attempt of 1 minute to 24 hours”
  - With the bug back: `Counterexample: [1800001]`
- Test: `supabase/tests/attempt_timeout_invariants.sql`, “the dispatch claim gives an attempt exactly its timeout, for every timeout up to 24 hours”
  - With the bug back: `have: 43 refused, such as 1800001 ms: Invalid worker dispatch limits want: NULL`
- Test: `supabase/tests/attempt_timeout_invariants.sql`, “a phase timing accepts a budget as long as the attempt, for every timeout up to 24 hours”
  - With the bug back: `have: 43 refused, such as 1800001 ms: new row for relation "timings" violates check constraint "session_attempt_phase_timings_budget_ms_check" want: NULL`
- Test: `supabase/tests/attempt_timeout_invariants.sql`, “a sandbox reservation can outlast the attempt, for every timeout up to 24 hours”
  - With the bug back: `have: 36 refused, such as 7600906 ms: Invalid resource recovery deadline. want: NULL`

### cdbc87c0-1: Pipeline validation reported only the first problem

- Fix: [`cdbc87c0`](https://github.com/anantjain-xyz/wallie-dev/commit/cdbc87c07f0faeaa6ea1ebb26000f7fd1ab32f81) ([#254](https://github.com/anantjain-xyz/wallie-dev/pull/254))
- Invariant: For every draft built from valid stages with any seeded mix of missing pipeline name, stage name, prompt, approver, malformed slug and repeated slug, the issue list contains exactly one entry per seeded defect.
- Root cause: first-error-only-validation
- Test: `src/features/onboarding/pipeline-draft.invariants.test.ts`, “validatePipelineDraft > a draft with any mix of missing names, prompts and approvers and bad or repeated slugs lists every one of them at once”
  - With the bug back: `Counterexample: [{"name":"!","stages":[{"anyoneCanApprove":false,"approverMemberIds":["00000000-0000-1000-8000-000000000000"],"description":"","name":"!","promptTemplateMd":"!","slug":"0","id":null,"key":"new-00000000-0…`

### cdbc87c0-2: Stage inputs had only placeholders for names

- Fix: [`cdbc87c0`](https://github.com/anantjain-xyz/wallie-dev/commit/cdbc87c07f0faeaa6ea1ebb26000f7fd1ab32f81) ([#254](https://github.com/anantjain-xyz/wallie-dev/pull/254))
- Invariant: For every generated pipeline, member list and role, before and after a save attempt, every field, button and fieldset in the onboarding pipeline editor has a non-blank accessible name once placeholders are removed; and for every sequence of filter changes, the chosen session scope is the one exposed as checked.
- Root cause: unlabelled-control
- Test: `src/features/onboarding/pipeline-stage-editor.invariants.test.tsx`, “onboarding pipeline editor controls > names every field, button and group without relying on its placeholder, before and after a save attempt”
  - With the bug back: `Counterexample: [[{"anyoneCanApprove":false,"description":"","name":"","promptTemplateMd":""}],[],"Default",false]`
- Test: `src/features/sessions/list/sessions-command-bar.invariants.test.tsx`, “sessions command bar filters > navigates to, and shows, the fold of every scope, stage, status and sort change, whenever the server answers”
  - With the bug back: `Counterexample: [{"query":"","sort":"updated"},[]]`
- Note: Two proofs. The board filter chips are gone: scope is now a radio group, covered by the committed test "navigates to, and shows, the fold of every scope, stage, status and sort change, whenever the server answers" in sessions-command-bar.invariants.test.tsx, and stages are a select. The slug field no longer exists.

### ce1bdb3c-1: Seeded default pipeline was shown as already reviewed

- Fix: [`ce1bdb3c`](https://github.com/anantjain-xyz/wallie-dev/commit/ce1bdb3ce911b4bce040a510d50426ade2c0b5e9) ([#304](https://github.com/anantjain-xyz/wallie-dev/pull/304))
- Invariant: For every onboarding state and pipeline, pipelineStepReviewed is true if and only if setup finished or finished before, or completedSteps includes "pipeline"; the pipeline itself never matters.
- Root cause: existence-treated-as-completion
- Test: `src/features/onboarding/steps/action-states.invariants.test.ts`, “pipeline step > counts as reviewed only once setup finished or the pipeline step was completed, whatever pipeline the workspace was seeded with”
  - With the bug back: `Counterexample: [0,"not_started",null,[]]`
- Note: The checklist panel with the bug was removed; pipelineStepReviewed is where the rule lives now.

### cea35730-2: Factory links with an uppercase UUID report the factory as unavailable

- Fix: [`cea35730`](https://github.com/anantjain-xyz/wallie-dev/commit/cea35730c56479be20ff900a142460a9e85f2331) ([#671](https://github.com/anantjain-xyz/wallie-dev/pull/671))
- Invariant: For every visible factory and every letter casing of its UUID, resolveFactorySelection resolves to it, and the Sessions list opens on it when it is active.
- Root cause: case-sensitive-identifier-compare
- Test: `src/features/factories/factory-selection.invariants.test.ts`, “factory selection invariants > resolves a visible factory from every letter casing of its UUID”
  - With the bug back: `Counterexample: [{"factories":[{"canManage":false,"id":"00000000-0000-1000-8000-0000009c858a","name":"","status":"active","isDefault":false}],"factory":{"canManage":false,"id":"00000000-0000-1000-8000-0000009c858a","nam…`
- Test: `src/features/factories/factory-selection.invariants.test.ts`, “factory selection invariants > opens the Sessions list on an active factory from every letter casing of its UUID”
  - With the bug back: `Counterexample: [{"factories":[{"canManage":false,"id":"00000000-0000-1000-8000-00000000098a","name":"","status":"active","isDefault":false}],"factory":{"canManage":false,"id":"00000000-0000-1000-8000-00000000098a","nam…`
- Note: resolveWorkspaceScope took over page URLs from resolveFactorySelection, so both are tested and proved.

### cfa1705e-3: Retry offered on successful runs

- Fix: [`cfa1705e`](https://github.com/anantjain-xyz/wallie-dev/commit/cfa1705e830c2dc9332c4479ef3261982d4b3731) ([#125](https://github.com/anantjain-xyz/wallie-dev/pull/125))
- Invariant: For every list of runs, normalizeWallieRuns marks a run as retryable exactly when it is failed or canceled and no listed run is active.
- Root cause: action-shown-in-invalid-state
- Test: `src/features/wallie/data.retry.invariants.test.ts`, “normalizeWallieRuns > marks a run as retryable exactly when it failed or was canceled and no listed run is active”
  - With the bug back: `Counterexample: [["success","error"]]`
- Note: The listed invariant (offered only for statuses the endpoint accepts) is weaker than the fix: retryWallieRun also accepts successful runs, so the test asserts the display rule itself. The panel deliberately adds one exception on top, a successful run whose review identity is unavailable, which the test does not cover.

### d045680f-1: Repository step dead-ended when no repository was available

- Fix: [`d045680f`](https://github.com/anantjain-xyz/wallie-dev/commit/d045680f2556f0f8793fdd6cc35e5158edbc91ee) ([#1255](https://github.com/anantjain-xyz/wallie-dev/pull/1255))
- Invariant: For every installation state and list of repositories, the Repository step lists repositories exactly when one is unarchived; otherwise a manager gets an enabled button to the GitHub step without an installation, or the installation link plus a refresh (by button and on returning to the tab) that shows a repository as soon as GitHub reports one.
- Root cause: dead-end-ui-state
- Test: `src/features/onboarding/steps/repository-zero-state.invariants.test.tsx`, “the Repository step > whenever no unarchived repository is listed, a manager can go to the GitHub step, or open the installation and refresh the list by hand or by returning, until one appears”
  - With the bug back: `Counterexample: ["suspended",[],"button",0]`

### d0d851d5-1: Empty wrapper indented the time label

- Fix: [`d0d851d5`](https://github.com/anantjain-xyz/wallie-dev/commit/d0d851d545d67269210a9c40332491290e7f483c) ([#124](https://github.com/anantjain-xyz/wallie-dev/pull/124))
- Invariant: For every set of Linear links and pull requests, the session context row of the session page has no empty child, and its first child holds links exactly when the session has a Linear link or a linked pull request.
- Root cause: empty-wrapper-rendered
- Test: `src/features/sessions/detail/session-inspector.invariants.test.tsx`, “SessionInspector > starts the session context row with its links when there are any and never with an empty box”
  - With the bug back: `Counterexample: [null,[],false,false]`
- Note: The Board card the fix edited no longer renders SessionConnections: its references are now one line (CardReferenceLine) that always starts with the session number, so it cannot be empty. The rule is tested on the remaining flex row that renders the component directly. The List row still wraps the component in .sessions-ledger-connections, but globals.css hides that wrapper with :empty { display: none }, so it leaves no gap.

### d1c8621d-1: Lane counts are wrong when an off-page session changes during a refresh

- Fix: [`d1c8621d`](https://github.com/anantjain-xyz/wallie-dev/commit/d1c8621d0142c00be6ae1af5849deebb8762061f) ([#428](https://github.com/anantjain-xyz/wallie-dev/pull/428))
- Invariant: For every snapshot and set of sessions changed or deleted during its read, a follow-up refresh is requested exactly when a changed session is absent from the snapshot or now sits in a stage the snapshot lacks.
- Root cause: concurrent-change-during-refresh
- Test: `src/features/pipeline/model.invariants.test.ts`, “pipeline board model invariants > asks for another refresh exactly when a session changed during the read is missing from the snapshot or sits in a stage it lacks”
  - With the bug back: `Counterexample: [[],{"s1":null},[2],Stream(…)]`

### d1c8621d-2: PR links are lost for cards not on the board when fetched

- Fix: [`d1c8621d`](https://github.com/anantjain-xyz/wallie-dev/commit/d1c8621d0142c00be6ae1af5849deebb8762061f) ([#428](https://github.com/anantjain-xyz/wallie-dev/pull/428))
- Invariant: For every pull request lookup recorded during a refresh (issued and answered while it ran), the fetched links are on the session's card after the snapshot is applied if the snapshot holds that session, whether or not the card was loaded before.
- Root cause: payload-not-retained
- Test: `src/features/pipeline/model.invariants.test.ts`, “pipeline board model invariants > shows the pull requests recorded during a refresh on every card of the snapshot, loaded before it or not”
  - With the bug back: `Counterexample: [[{"before":null,"fetched":null,"id":"s1","snapshot":null},{"before":null,"fetched":null,"id":"s2","snapshot":null},{"before":null,"fetched":null,"id":"s3","snapshot":null},{"before":null,"fetched":[],"i…`

### d29e71d3-1: Session detail tests asserted an effect-driven refresh synchronously

- Fix: [`d29e71d3`](https://github.com/anantjain-xyz/wallie-dev/commit/d29e71d3cfa829f6993299c089d6850f887abc8b) ([#997](https://github.com/anantjain-xyz/wallie-dev/pull/997))
- Invariant: No product invariant: the refresh after an answer always ran; two existing tests read the router mock before the passive effect that calls it.
- Root cause: sync-assert-on-passive-effect
- Outcome: **no-test**
- Reason: The fix is test-only ("no product code changes"): two assertions in session-detail-page-client.test.ts were wrapped in waitFor. Product behavior was never wrong, so a property has nothing to violate. Undoing it fails only when React runs the passive effect late, and a source scan cannot tell a mock called from an effect from one called synchronously.

### d29e71d3-2: Transcript test read the latest realtime registration before the effect made it

- Fix: [`d29e71d3`](https://github.com/anantjain-xyz/wallie-dev/commit/d29e71d3cfa829f6993299c089d6850f887abc8b) ([#997](https://github.com/anantjain-xyz/wallie-dev/pull/997))
- Invariant: When the live registration is made only after the first render returns, the transcript tests still refresh through a registration that exists and is active.
- Root cause: sync-assert-on-passive-effect
- Test: `src/features/wallie/run-transcript-live.registration.invariants.test.tsx`, “exact run transcript > replaces activity after the bound attempt changes”
  - With the bug back: `AssertionError: expected undefined to be defined`
- Outcome: **example**
- Reason: The defect is a timing assumption in a test helper, not product behaviour over inputs. This suite runs the same transcript tests with the registering effect postponed by one timer tick, which is the interleaving that failed in CI.

### d349456d-1: Keyboard shortcuts dialog could not scroll to its last rows

- Fix: [`d349456d`](https://github.com/anantjain-xyz/wallie-dev/commit/d349456d5e2978ea2971bdd08c57cbf216794ad7) ([#1085](https://github.com/anantjain-xyz/wallie-dev/pull/1085))
- Invariant: For any number of shortcuts and any viewport, the shortcuts list has exactly one vertical scroller between its rows and the dialog, it holds every row, it is capped below the viewport height, it can shrink, and it draws no scrollbar.
- Root cause: nested-scroll-container
- Test: `src/components/app-shell/app-shell.layout.invariants.test.tsx`, “app shell layout > scrolls any number of shortcuts in one place, the list, without drawing a scrollbar”
  - With the bug back: `Counterexample: [[],{"coarsePointer":false,"height":320,"safeArea":{"bottom":0,"left":0,"right":0,"top":0},"width":320}] Got AssertionError: expected null to be 'none' // Object.is equality`
- Note: The entry was wrong: the body already had a maximum height and scrolled before the fix. The defect was a second scroller on the dialog itself and visible scrollbars over the shortcut keys. The overflow-hidden class the fix put on the dialog no longer has an effect, because a later shared rule sets overflow: visible; the test holds whichever of them applies.

### d48bd775-1: Unreported workspace usage displayed as zero

- Fix: [`d48bd775`](https://github.com/anantjain-xyz/wallie-dev/commit/d48bd775244ef2441fe2c1af55b44fdafb716674) ([#601](https://github.com/anantjain-xyz/wallie-dev/pull/601))
- Invariant: For every usage row that is absent or counts at least one run, the usage page shows a missing input, output or cost total as Unavailable and a reported one, zero included, as its number; and for every mix of measured, estimated and unreported runs (at least one run), get_workspace_usage returns a total as null exactly when no run reported it and flags it when any run did not.
- Root cause: null-treated-as-zero
- Test: `src/features/settings/data.workspace-usage.invariants.test.tsx`, “workspace usage totals > shows every missing total as unavailable and every reported total as its number, zero included”
  - With the bug back: `Counterexample: [null]`
- Test: `supabase/tests/workspace_usage_coverage_invariants.sql`, “with at least one run, a usage total is missing exactly when no run reported it, and is flagged when any run did not”
  - With the bug back: `("{unavailable} tokens, {unavailable} cost","{""total_runs"": 1, ""total_cost_usd"": null, ""cost_unavailable"": true, ""has_estimated_cost"": false, ""tokens_unavailable"": true, ""total_input_tokens"": 0, ""total_outp…`
- Note: With no runs at all the function returns 0 and the page shows its empty state, so both halves need at least one run. The SQL test enumerates every set of one to three runs.

### d5033077-1: The bot kept saying a session waits on you after it was handled elsewhere

- Fix: [`d5033077`](https://github.com/anantjain-xyz/wallie-dev/commit/d50330770c23594a6906d737c83f3b39ad4da6b2) ([#1330](https://github.com/anantjain-xyz/wallie-dev/pull/1330))
- Invariant: For every mix of review and question notices, the bot thread lists one as waiting only while its session's newest known state is still at that artifact or question; and when a session is reported to have been approved, sent back, archived, given a newer artifact or answered elsewhere, the open thread stops listing it and keeps the rest.
- Root cause: derived-state-ignores-current-source
- Test: `src/features/bots/bot-thread-layout.invariants.test.ts`, “bot waiting tray invariants > lists a review or question as waiting only while its session's newest known state is still at that artifact or question”
  - With the bug back: `Counterexample: [[{"age":0,"artifactId":null,"clarificationId":null,"event":"review_ready"},{"age":86400000,"artifactId":null,"clarificationId":null,"event":"review_ready"},{"age":0,"artifactId":null,"clarificationId":n…`
- Test: `src/features/bots/bot-chat.waiting.invariants.test.tsx`, “bot thread waiting invariants > stops listing a review or question as soon as its session is reported to have moved on elsewhere, and keeps the rest”
  - With the bug back: `Counterexample: [["review_ready"],[{"event":"answered","pick":0}]]`
- Note: Every part of the fix is proved alone: the check, the ids the notice names, the workspace the page passes, the Realtime subscription, the sessions asked for, the route, the server read, the two reducer merges and the state the view passes on.

### d54cc9d3-1: An inline button's 44px touch target stretched its text line

- Fix: [`d54cc9d3`](https://github.com/anantjain-xyz/wallie-dev/commit/d54cc9d3f83ed5960a41e30ca28cad3cae521baf) ([#1315](https://github.com/anantjain-xyz/wallie-dev/pull/1315))
- Invariant: For every ended bot card that carries text, on a narrow or touch screen the button inside its result line has a 44px target yet takes no more height than the 20px line.
- Root cause: touch-target-grows-inline-layout
- Test: `src/features/bots/bot-card.invariants.test.tsx`, “bot card invariants > keeps every button inside an ended card's result line no taller than the line on touch and narrow screens”
  - With the bug back: `Counterexample: [{"card":{"kind":"session_action","action":"approve","sentence":"Proposal to approve #12 “Fix the flaky test”.","requestId":"b0730000-0000-4000-8000-0000000000b1","resolutionRequestId":"b0730000-0000-400…`
- Note: The entry's focus-ring half was not a bug: globals.css already outlined every focused button in the focus ring colour before the fix, so only the line height is tested.

### d5ba6e1f-1: The board missed changes made between page load and the realtime join

- Fix: [`d5ba6e1f`](https://github.com/anantjain-xyz/wallie-dev/commit/d5ba6e1fac0028daef65f150310aca05f89b48fd) ([#559](https://github.com/anantjain-xyz/wallie-dev/pull/559))
- Invariant: For every set of session inserts, moves, edits and archives before and after the first realtime join, and every read latency, the board shows exactly the stored open sessions in their lanes once the channel has joined and traffic has settled.
- Root cause: subscribe-snapshot-gap
- Test: `src/features/pipeline/pipeline-page-client.recovery.invariants.test.tsx`, “pipeline board recovery > shows the stored sessions once the first join and all traffic settle, whichever changes came before the join”
  - With the bug back: `Counterexample: [1,[{"type":"insert","pick":0,"stage":0,"waitMs":0}],[],0]`
- Note: Changes before the join are never delivered; changes after it are. The dashboard endpoint is a fake over the same table.

### d5ba6e1f-2: Changes to sessions outside the loaded pages left lane contents and counts wrong

- Fix: [`d5ba6e1f`](https://github.com/anantjain-xyz/wallie-dev/commit/d5ba6e1fac0028daef65f150310aca05f89b48fd) ([#559](https://github.com/anantjain-xyz/wallie-dev/pull/559))
- Invariant: For every stream of session events, including events for sessions not loaded, the lane counts converge to the database's counts and every shown card matches the database; deletes on a one-factory board are excluded.
- Root cause: dropped-event-for-unloaded-row
- Test: `src/features/pipeline/pipeline-page-client.realtime.invariants.test.tsx`, “pipeline page realtime invariants > converges to the database's lane counts and cards after realtime traffic that includes an unloaded session's delete, except for deletes on a one-factory board”
  - With the bug back: `Counterexample: [false,[5,4],{"kind":"delete","offPage":true,"pick":0,"stage":0},[]]`
- Test: `src/features/pipeline/pipeline-page-client.realtime.invariants.test.tsx`, “pipeline page realtime invariants > converges to the database's lane counts and cards after realtime traffic that includes an unloaded session's archive, except for deletes on a one-factory board”
  - With the bug back: `Counterexample: [false,[5,4],{"kind":"archive","offPage":true,"pick":0,"stage":0},[]]`
- Test: `src/features/pipeline/pipeline-page-client.realtime.invariants.test.tsx`, “pipeline page realtime invariants > converges to the database's lane counts and cards after realtime traffic that includes an unloaded session's move, except for deletes on a one-factory board”
  - With the bug back: `Counterexample: [false,[5,4],{"kind":"move","offPage":true,"pick":0,"stage":0},[]]`
- Test: `src/features/pipeline/pipeline-page-client.realtime.invariants.test.tsx`, “pipeline page realtime invariants > converges to the database's lane counts and cards after realtime traffic that includes an unloaded session's restore, except for deletes on a one-factory board”
  - With the bug back: `Counterexample: [false,[5,4],{"kind":"restore","offPage":true,"pick":0,"stage":0},[]]`
- Note: One-factory boards ignore deletes of unloaded sessions at HEAD, so the title and generator exclude them; see elsewhere.

### d5ba6e1f-3: A slow "load more" response brought moved or deleted cards back

- Fix: [`d5ba6e1f`](https://github.com/anantjain-xyz/wallie-dev/commit/d5ba6e1fac0028daef65f150310aca05f89b48fd) ([#559](https://github.com/anantjain-xyz/wallie-dev/pull/559))
- Invariant: For every set of session changes that arrive while a lane page is loading, no card is shown in a lane or with a title the database no longer has, and a page still loading for the previous workspace neither changes nor blocks the open one; deletes on a one-factory board are excluded.
- Root cause: stale-response-accepted
- Test: `src/features/pipeline/pipeline-page-client.realtime.invariants.test.tsx`, “pipeline page realtime invariants > never shows a card in a lane or with a title the database no longer has when a page read before realtime changes arrives after them, except for deletes on a one-factory board”
  - With the bug back: `Counterexample: [false,4,0,[{"kind":"edit","offPage":true,"pick":0,"stage":0}]]`
- Test: `src/features/pipeline/pipeline-page-client.realtime.invariants.test.tsx`, “pipeline page realtime invariants > pages the workspace that is open, unaffected by a page still loading for the previous one”
  - With the bug back: `Counterexample: [4,4,false]`
- Note: One-factory boards ignore deletes of unloaded sessions at HEAD, so the title and generator exclude them; see elsewhere.

### d5ba6e1f-4: An in-flight read repopulated the repository cache after it was invalidated

- Fix: [`d5ba6e1f`](https://github.com/anantjain-xyz/wallie-dev/commit/d5ba6e1fac0028daef65f150310aca05f89b48fd) ([#559](https://github.com/anantjain-xyz/wallie-dev/pull/559))
- Invariant: For every interleaving of loads, forced loads, answers, failures, user switches and changes of two factories, a result the cache marks fresh, and an error it reports, comes from a read that began after the last invalidation of that factory.
- Root cause: stale-response-accepted
- Test: `src/features/sessions/session-repository-cache.invariants.test.ts`, “session repository cache under overlapping reads and changes > never keeps as fresh a result whose read began before the last change to that factory”
  - With the bug back: `Counterexample: [[{"kind":"load","factory":0,"force":false},{"kind":"change","factory":0,"announce":false},{"kind":"change","factory":0,"announce":false}]]`
- Test: `src/features/sessions/session-repository-cache.invariants.test.ts`, “session repository cache under overlapping reads and changes > never reports the failure of a read that began before the last change to that factory”
  - With the bug back: `Counterexample: [[{"kind":"load","factory":1,"force":false},{"kind":"change","factory":1,"announce":false},{"kind":"answer","read":0,"fails":true},{"kind":"change","factory":0,"announce":false},{"kind":"change","factory…`

### d5ba6e1f-6: Losing workspace access looked like an empty board

- Fix: [`d5ba6e1f`](https://github.com/anantjain-xyz/wallie-dev/commit/d5ba6e1fac0028daef65f150310aca05f89b48fd) ([#559](https://github.com/anantjain-xyz/wallie-dev/pull/559))
- Invariant: For every answer of the dashboard RPC, the board snapshot and the lane page reject with PipelineWorkspaceUnavailableError exactly when an answer is null; a non-null payload without lanes gives an empty board or a missing lane.
- Root cause: null-treated-as-empty
- Test: `src/features/pipeline/data.invariants.test.ts`, “pipeline dashboard loader invariants > rejects a board snapshot as workspace unavailable whenever the RPC answers null for any factory, and only then”
  - With the bug back: `Counterexample: [[null,{"lanes":[{"cards":[],"cursor":null,"description":"","id":"stage-of-pipeline","name":"Plan","pipeline":{"id":"pipeline","isDefault":true,"name":"Default"},"position":1,"slug":"plan","totalCount":0…`
- Test: `src/features/pipeline/data.invariants.test.ts`, “pipeline dashboard loader invariants > rejects a lane page as workspace unavailable whenever the RPC answers null, and only then”
  - With the bug back: `Counterexample: [null,[]]`

### d6cfdc0d-1: Pending memory notes beyond the current page missing from review

- Fix: [`d6cfdc0d`](https://github.com/anantjain-xyz/wallie-dev/commit/d6cfdc0d2e7fad6a1174503889962308a8fb1b5e) ([#982](https://github.com/anantjain-xyz/wallie-dev/pull/982))
- Invariant: For every set of memory notes, library cursor and title search, the review total equals the number of notes with a pending revision, the queue lists the 20 oldest of them, and the library lists none.
- Root cause: derived-from-page
- Test: `src/features/factory-content/content-data.invariants.test.tsx`, “Memory page > counts every note awaiting review and lists the 20 oldest, whichever library page or search is open”
  - With the bug back: `Counterexample: [[{"id":"58100000-0000-4000-8000-000000001000","state":"pending","tick":0,"title":"Build note 0"}],{"after":0,"q":undefined}]`

### d6cfdc0d-2: Memory notes past the read limit labelled as used by future runs

- Fix: [`d6cfdc0d`](https://github.com/anantjain-xyz/wallie-dev/commit/d6cfdc0d2e7fad6a1174503889962308a8fb1b5e) ([#982](https://github.com/anantjain-xyz/wallie-dev/pull/982))
- Invariant: For every set of notes, the library rows under "Read by new sessions" over all pages, and the place shown on a note's own page, are exactly the 8 newest approved, unexpired notes with text and an approval, and none are listed while the workspace is being deleted.
- Root cause: rule-mirrored-incompletely
- Test: `src/features/factory-content/content-data.invariants.test.tsx`, “Memory page > marks a listed note as read by new sessions exactly when it is one of the 8 newest that runs can read”
  - With the bug back: `Counterexample: [[{"id":"58100000-0000-4000-8000-000000001000","state":"approval missing","tick":0,"title":"Build note 0"}],false]`
- Test: `src/features/factory-content/content-data.invariants.test.tsx`, “Memory page > says on a note's own page whether it is one of the 8 newest that runs can read, and how many come before it”
  - With the bug back: `Counterexample: [[{"id":"58100000-0000-4000-8000-000000001000","state":"approval missing","tick":0,"title":"Build note 0"}],0]`
- Note: The oracle restates the rule and limit of read_factory_memory_context from the generated state of each note; the RPC itself is covered by supabase/tests/factory_memory_revisions.sql.

### d74670cb-1: Renaming a tag-based suite silently froze it to explicit tasks

- Fix: [`d74670cb`](https://github.com/anantjain-xyz/wallie-dev/commit/d74670cb9b39d31adf33999fbe7bfd359b01fc41) ([#825](https://github.com/anantjain-xyz/wallie-dev/pull/825))
- Invariant: Saving a suite after editing only its name or purpose keeps its tag rule and its exact task revisions, through the real form and route.
- Root cause: edit-drops-hidden-setting
- Test: `src/features/factory-benchmarks/suite-curation-form.invariants.test.tsx`, “benchmark suite form > keeps the tag rule and the exact task revisions of a suite when only its name or purpose is edited”
  - With the bug back: `Counterexample: [{__proto__:null,"tags":["slow","api","ui"],"purpose":"holdout","tasks":[{__proto__:null,"member":false,"revised":false,"tags":[]}]},{"rename":false,"purpose":"holdout"}]`
- Note: The form and route are real and the database is a fake. The database function's own copy of the tasks is covered by example in supabase/tests/factory_benchmarks.sql, not by this property.

### d74670cb-4: A bad suite cursor turned the catalog into a 404

- Fix: [`d74670cb`](https://github.com/anantjain-xyz/wallie-dev/commit/d74670cb9b39d31adf33999fbe7bfd359b01fc41) ([#825](https://github.com/anantjain-xyz/wallie-dev/pull/825))
- Invariant: The Benchmarks page never answers 404 to a page cursor: a valid cursor lists exactly the suites after it, and an invalid one says the link is invalid and links to the first page of the same factory.
- Root cause: recoverable-input-answers-404
- Test: `src/app/w/[workspaceSlug]/(app)/benchmarks/page.invariants.test.tsx`, “Benchmarks page > never answers 404 to a page cursor: it lists the suites after it, or says what is wrong and links to the first page”
  - With the bug back: `Counterexample: [{"suites":[],"after":"0000000d-77b2-50de-8000-001dfffffff"}]`
- Note: Renders the real page with generated cursors and suites; only HTTP, navigation and the workspace context are faked.

### d8d64df8-1: Publishing a draft is styled as a destructive action

- Fix: [`d8d64df8`](https://github.com/anantjain-xyz/wallie-dev/commit/d8d64df89b5d0cab59e686c058394dce7b24abf7) ([#970](https://github.com/anantjain-xyz/wallie-dev/pull/970))
- Invariant: For every DestructiveConfirmationDialog call site except the Mark ready and Roll back confirmations, and every label its source can produce, the confirm button is primary when the action puts something into service and danger when it ends, withdraws or overwrites something.
- Root cause: wrong-severity-signal
- Test: `src/components/ui/destructive-confirmation-dialog.invariants.test.tsx`, “confirmation tone invariants > signals danger at every call site exactly when its action takes something away, except Mark ready and Roll back”
  - With the bug back: `AssertionError: expected [ …(2) ] to deeply equal []`
- Test: `src/components/ui/destructive-confirmation-dialog.invariants.test.tsx`, “confirmation tone invariants > styles the confirm button by the tone it was given, whatever its label and state”
  - With the bug back: `Counterexample: ["primary","Aaa",false,false]`
- Note: Labels are resolved through constants, conditionals, lookup tables and template heads, and the test fails on any label it cannot resolve or classify. Two are named exceptions: Mark ready breaks the rule on main (see elsewhere), and #970 deliberately kept Roll back red.

### d8e7bc13-1: Board cards painted over sticky lane headers

- Fix: [`d8e7bc13`](https://github.com/anantjain-xyz/wallie-dev/commit/d8e7bc13eaffaadf9d809d06861c31c350f2dffb) ([#337](https://github.com/anantjain-xyz/wallie-dev/pull/337))
- Invariant: Every board card, in the stage board and in the All factories overview, contains z-indexed controls and creates its own stacking context.
- Root cause: missing-stacking-context
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > isolates every board card, so the z-indexes inside it never compete with anything outside it”
  - With the bug back: `Counterexample: [[{"linearIssueId":null,"linearIssueUrl":null,"phaseStatus":"in_progress","pullRequests":[]}],false]`
- Note: Paint order needs a browser; the test asserts the compiled isolation property that decides it.

### d997fb8d-1: Setup steps hid Continue or disabled it without saying why

- Fix: [`d997fb8d`](https://github.com/anantjain-xyz/wallie-dev/commit/d997fb8d71d42ce7a4610b929c2224c4d1216853) ([#1261](https://github.com/anantjain-xyz/wallie-dev/pull/1261))
- Invariant: For each of the seven steps, and any mix of GitHub installation, repositories, pipeline, Linear key, sandbox and agent connections of an unfinished setup a manager opens with no save or check in flight, the footer shows Continue or the step's own primary action, and when it is disabled aria-describedby points to a non-empty reason.
- Root cause: disabled-control-without-reason
- Test: `src/features/onboarding/onboarding-page-client.steps.invariants.test.tsx`, “OnboardingPageClient with the shipped steps > with no save or check in flight, the github step of an unfinished setup always shows its primary footer button, and a disabled one names the reason it is linked to”
  - With the bug back: `Counterexample: [{"agentConfig":{"agent_model":"gpt-5.6-sol","agent_provider":"codex"},"canManage":true,"currentMember":{"id":"member-1","role":"owner"},"github":{"installation":null,"missingAppKeys":[],"missingWebhookK…`
- Test: `src/features/onboarding/onboarding-page-client.steps.invariants.test.tsx`, “OnboardingPageClient with the shipped steps > with no save or check in flight, the linear step of an unfinished setup always shows its primary footer button, and a disabled one names the reason it is linked to”
  - With the bug back: `Counterexample: [{"agentConfig":{"agent_model":"gpt-5.6-sol","agent_provider":"codex"},"canManage":true,"currentMember":{"id":"member-1","role":"owner"},"github":{"installation":null,"missingAppKeys":[],"missingWebhookK…`
- Test: `src/features/onboarding/onboarding-page-client.steps.invariants.test.tsx`, “OnboardingPageClient with the shipped steps > with no save or check in flight, the repository step of an unfinished setup always shows its primary footer button, and a disabled one names the reason it is linked to”
  - With the bug back: `Counterexample: [{"agentConfig":{"agent_model":"gpt-5.6-sol","agent_provider":"codex"},"canManage":true,"currentMember":{"id":"member-1","role":"owner"},"github":{"installation":null,"missingAppKeys":[],"missingWebhookK…`
- Test: `src/features/onboarding/onboarding-page-client.steps.invariants.test.tsx`, “OnboardingPageClient with the shipped steps > with no save or check in flight, the runtime step of an unfinished setup always shows its primary footer button, and a disabled one names the reason it is linked to”
  - With the bug back: `Counterexample: [{"agentConfig":{"agent_model":"gpt-5.6-sol","agent_provider":"codex"},"canManage":true,"currentMember":{"id":"member-1","role":"owner"},"github":{"installation":null,"missingAppKeys":[],"missingWebhookK…`

### dad890e4-1: Linear-only sessions were rejected for a missing prompt

- Fix: [`dad890e4`](https://github.com/anantjain-xyz/wallie-dev/commit/dad890e41ed85ecd7cf0d1b8784d35adc7139447) ([#323](https://github.com/anantjain-xyz/wallie-dev/pull/323))
- Invariant: For every prompt and Linear URL, the create payload passes content checks iff (the prompt is non-blank or a URL is present) and any non-blank URL is a linear.app issue link; the browser client sends a request iff the prompt or the URL is non-blank; and the New session dialog sends one, by any way of submitting, iff the prompt or the URL is non-blank and any URL is an issue link.
- Root cause: over-strict-validation
- Test: `src/features/sessions/create.invariants.test.ts`, “createSessionPayloadSchema > accepts a payload exactly when it has a prompt or a Linear issue link, and any link it has names a Linear issue”
  - With the bug back: `Counterexample: [{"filled":false,"value":undefined},undefined,undefined,"https://linear.app/acme/issue/Aa-1","https://linear.app/acme","00000000-0000-1000-8000-000000000000"]`
- Test: `src/features/sessions/client.invariants.test.ts`, “createSessionFromClient > sends a request exactly when the input has a non-blank prompt or a non-blank Linear link”
  - With the bug back: `Counterexample: [{"filled":true,"value":"!"},{"filled":false,"value":undefined},"!"]`
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > sends a request, by shortcut, button or form submit, exactly when it has a prompt or a Linear issue link and the Linear field, blurred or not, holds nothing but an issue link”
  - With the bug back: `Counterexample: [[],{"blur":false,"link":{"ok":false,"value":"https://example.com/acme/issue/WAL-1/aaa"},"submit":"button","text":""},"aaa","https://linear.app/acme/project/aaa","","https://linear.app/acme/issue/WAL-1/a…`
- Note: The entry said a non-blank prompt alone is enough; HEAD also rejects a non-blank URL that is not a Linear issue link even with a prompt, so the invariant was corrected. The browser client is tested in src/features/sessions/client.invariants.test.ts ("createSessionFromClient > sends a request exactly when the input has a non-blank prompt or a non-blank Linear link") and the dialog in src/features/sessions/create-session-dialog.invariants.test.tsx ("New session dialog > sends a request, by shortcut, button or form submit, exactly when it has a prompt or a Linear issue link and the Linear field, blurred or not, holds nothing but an issue link").

### dad890e4-2: Linear URLs without an issue id were accepted

- Fix: [`dad890e4`](https://github.com/anantjain-xyz/wallie-dev/commit/dad890e41ed85ecd7cf0d1b8784d35adc7139447) ([#323](https://github.com/anantjain-xyz/wallie-dev/pull/323))
- Invariant: For every scheme, host, path and query, a link is accepted by the create-session API schema and by the dialog's link check exactly when it is an http(s) URL on linear.app or a subdomain whose path contains /issue/ followed by an issue key as a whole path segment: a team key of two or more letters and digits that starts with a letter, a hyphen and a number.
- Root cause: underspecified-input-validation
- Test: `src/features/sessions/linear-issue-url.invariants.test.ts`, “a Linear link on a new session > is accepted by the API schema and by the form exactly when it is an http(s) linear.app address whose path names an issue”
  - With the bug back: `Counterexample: [{"ok":true,"text":"https"},{"ok":false,"text":"linear.app.aa"},{"ok":true,"text":"/aa/issue/Aa-0"},""]`

### dbeaa30a-1: Applying edits to the latest draft overwrote concurrent changes

- Fix: [`dbeaa30a`](https://github.com/anantjain-xyz/wallie-dev/commit/dbeaa30a763bd2aff2560dffd8894af972d44a76) ([#811](https://github.com/anantjain-xyz/wallie-dev/pull/811))
- Invariant: For every original, local and latest definition and every set of choices, the merged draft keeps the latest value of each field group the local editor left alone, takes the local value of a group only it changed, and is refused while a group both changed differently has no choice.
- Root cause: lost-update
- Test: `src/features/factory-definition/draft-review.invariants.test.ts`, “keeps the latest value of every field group the editor left alone, and resolves a group both sides changed only by an explicit choice”
  - With the bug back: `Counterexample: [{"operatingRulesMd":0,"provider":0,"model":0,"effort":0,"concurrencyLimit":0,"stallTimeoutMs":0,"maxRetries":0,"sandboxProvider":0,"pipeline":0,"pipelineName":0,"stages":0,"repository":0,"writableReposi…`
- Test: `src/features/factory-definition/definition-editor.reads.invariants.test.tsx`, “definition editor reads > saves another operator's change to every field this editor left alone, after its edits are applied to the latest draft”
  - With the bug back: `Counterexample: [["mine","theirs","mine"]]`

### dbeaa30a-2: Baseline change went unnoticed when no draft or activation existed

- Fix: [`dbeaa30a`](https://github.com/anantjain-xyz/wallie-dev/commit/dbeaa30a763bd2aff2560dffd8894af972d44a76) ([#811](https://github.com/anantjain-xyz/wallie-dev/pull/811))
- Invariant: For every edit begun with no draft and no release, and every later reading of the pipeline baseline, the editor asks for a review and blocks saving exactly while the baseline source or pipeline name differs from the one the edit began with; a different key order is not a difference.
- Root cause: incomplete-staleness-check
- Test: `src/features/factory-definition/definition-editor.reads.invariants.test.tsx`, “definition editor reads > asks for a review of an edit begun without a draft or release exactly while the pipeline it began from reads differently”
  - With the bug back: `Counterexample: [{"schemaVersion":1,"kind":"serial","pipeline":"10000000-0000-4000-8000-000000000002","repository":"10000000-0000-4000-8000-000000000003","sandboxProvider":"vercel","agent":{"provider":"codex","model":"g…`

### dbeaa30a-3: Late revision response replaced a newer selection

- Fix: [`dbeaa30a`](https://github.com/anantjain-xyz/wallie-dev/commit/dbeaa30a763bd2aff2560dffd8894af972d44a76) ([#811](https://github.com/anantjain-xyz/wallie-dev/pull/811))
- Invariant: For every order of followed release links, history picks and reloads, and every order in which the answers to their reads arrive, the release pressed in the history is the one asked for last.
- Root cause: stale-async-response
- Test: `src/features/factory-definition/definition-editor.reads.invariants.test.tsx`, “definition editor reads > selects the release asked for last, whatever order links, history picks, reloads and their answers come in”
  - With the bug back: `Counterexample: [[{"link":2},{"pick":1}],[1,0]]`

### dbeaa30a-4: Stale preview survived a save conflict

- Fix: [`dbeaa30a`](https://github.com/anantjain-xyz/wallie-dev/commit/dbeaa30a763bd2aff2560dffd8894af972d44a76) ([#811](https://github.com/anantjain-xyz/wallie-dev/pull/811))
- Invariant: For every request that compares the editor's input with the saved definition (save draft and validate, each from the form and from JSON, and leaving JSON for the form), once it answers that the definition changed no earlier validated preview is shown.
- Root cause: stale-derived-state
- Test: `src/features/factory-definition/definition-editor.reads.invariants.test.tsx`, “definition editor reads > shows no validated preview after any request for it found that the definition changed”
  - With the bug back: `AssertionError: Save draft: expected 'Runtime & ReleasesRevision historyLoa…' not to contain 'Validated edit'`
- Note: All five request and format pairs that can answer with a conflict are enumerated.

### dc6b4d72-1: Pull request state read from a table nothing wrote

- Fix: [`dc6b4d72`](https://github.com/anantjain-xyz/wallie-dev/commit/dc6b4d725a423d6307e179ede3b52a8f5543b455) ([#39](https://github.com/anantjain-xyz/wallie-dev/pull/39))
- Invariant: For every generated session pull request, the session list shows its number, URL, state and draft flag and the session page its number and URL, as Wallie's own publication (canonical pull requests) or the latest newer webhook (canonical, known number, or bound by branch) left them.
- Root cause: read-from-unwritten-source
- Test: `supabase/tests/session_pull_request_read_invariants.sql`, “the session list shows the number, URL, state and draft flag of every session's pull request as its publication or latest webhook left them”
  - With the bug back: `have: slot 1 round 0 shows nothing, not [{"d": false, "n": 501, "s": "open", "u": "https://github.com/read/app/pull/501"}] slot 3 round 0 shows nothing, not [{"d": false, "n": 503, "s": "open", "u": "https://github.com/…`
- Test: `supabase/tests/session_pull_request_read_invariants.sql`, “the session page shows the number and URL of every session's pull request as its publication or latest webhook left them”
  - With the bug back: `have: slot 1 round 0 shows nothing, not [{"n": 501, "u": "https://github.com/read/app/pull/501"}] slot 3 round 0 shows nothing, not [{"n": 503, "u": "https://github.com/read/app/pull/503"}]`
- Note: 18 sessions and five rounds of generated events run through the real publication and webhook RPCs and the RPCs both pages read. The reads and writes moved from TypeScript into these functions.

### dce4c09f-1: Blank optional env placeholders failed validation

- Fix: [`dce4c09f`](https://github.com/anantjain-xyz/wallie-dev/commit/dce4c09fce374a498398f194e34a0741f3e10647) ([#1](https://github.com/anantjain-xyz/wallie-dev/pull/1))
- Invariant: For every optional variable of the server environment schema except WALLIE_ORDERED_RUN_CAPTURE_ENABLED, an empty value parses exactly like an unset one, and so does a whitespace-only value except in WORKER_JOB_TIMEOUT_MS and the four worker wake and event relay settings.
- Root cause: empty-string-treated-as-value
- Test: `src/env/server.invariants.test.ts`, “server environment > reads every blank optional variable as unset, except the run capture switch and spaces in the job timeout, worker wake and event relay settings”
  - With the bug back: `AssertionError: OPENROUTER_API_KEY="": expected [Function] to not throw an error but '[\n {\n "code": "too_small",\n …' was thrown`

### dce4c09f-2: Admin client needed the full server env

- Fix: [`dce4c09f`](https://github.com/anantjain-xyz/wallie-dev/commit/dce4c09fce374a498398f194e34a0741f3e10647) ([#1](https://github.com/anantjain-xyz/wallie-dev/pull/1))
- Invariant: For every valid Supabase URL, publishable key and secret key, resolving the admin configuration returns them whatever every other environment variable holds, and it fails when any of the three is missing.
- Root cause: over-broad-config-validation
- Test: `src/lib/supabase/config.required-variables.invariants.test.ts`, “Supabase configuration > resolves the admin URL and keys whatever any other variable holds, and only needs those three”
  - With the bug back: `Counterexample: [{"publishableKey":"a","secretKey":"0","url":"http://127.0.0.1:54321"},{}]`

### dd976473-2: Changing the default repository redirected or broke queued work

- Fix: [`dd976473`](https://github.com/anantjain-xyz/wallie-dev/commit/dd976473da0579608e1c234921a8d0df0b90540a) ([#577](https://github.com/anantjain-xyz/wallie-dev/pull/577))
- Invariant: For every repository now named by the session, its pull request, the primary profile and onboarding, a job with a recorded Git input, in a session without a pinned factory definition, asks for a token and a sandbox only for the recorded repository, and for none when that repository is archived, its connection is suspended or the session was moved to another repository.
- Root cause: moving-reference-not-pinned
- Test: `src/features/sessions/effective-repository.candidates.invariants.test.ts`, “resolveEffectiveSessionRepository > uses the repository a job was queued with, whatever the session, pull request, profile and onboarding name now”
  - With the bug back: `Counterexample: [{"candidates":["usable","deleted","usable","usable"],"olderPullRequest":false,"unrelated":[]},false]`
- Test: `src/lib/pipeline/processor-repository-pin.invariants.test.ts`, “a job with a recorded Git input, in a session without a pinned factory definition > asks for a token and a sandbox only for the recorded repository, whatever the session, pull request, profile and onboarding name now”
  - With the bug back: `Counterexample: [null,null,null,null,"connected"]`

### df2bc30a-1: Run history loaded everything and opened a channel per run

- Fix: [`df2bc30a`](https://github.com/anantjain-xyz/wallie-dev/commit/df2bc30a1d30f615e5112946c4304107390eda6b) ([#272](https://github.com/anantjain-xyz/wallie-dev/pull/272))
- Invariant: For every run history, equal created_at values included, following the page cursors returns each run once, newest first, and loads the details of at most 21 runs for a page of 20; for every number of listed runs the panel holds one channel for the session, one for the current run and one for an open earlier run.
- Root cause: unbounded-fanout
- Test: `src/features/wallie/server.later.invariants.test.ts`, “loadWallieRunPage > pages through any run history once, newest first, loading the details of at most 21 runs for a page of 20”
  - With the bug back: `Error: Property failed after 1 tests`
- Test: `src/features/wallie/session-wallie-panel.live.invariants.test.tsx`, “SessionWalliePanel live updates > uses one channel for the session, one for the current run and one for an open earlier run, however many runs there are”
  - With the bug back: `Counterexample: [["queued"],null]`
- Note: Limited to run details: to number the attempts, the loader still reads the id, time and stage of every run of the session on purpose.

### df2bc30a-2: Run changes between page load and subscribe were lost

- Fix: [`df2bc30a`](https://github.com/anantjain-xyz/wallie-dev/commit/df2bc30a1d30f615e5112946c4304107390eda6b) ([#272](https://github.com/anantjain-xyz/wallie-dev/pull/272))
- Invariant: For every timing of run changes around the snapshot, joins and drops, once the session channel is joined and its catch-up read has run, the panel shows the server's run status.
- Root cause: missed-events-on-subscribe
- Test: `src/features/wallie/session-wallie-panel.live.invariants.test.tsx`, “SessionWalliePanel live updates > shows the server's run once joined, whenever it changed around the snapshot, joins and drops”
  - With the bug back: `Counterexample: [["queued","queued"],[{"act":"change","status":"running"}]]`

### dfe28aa0-1: Create-session dialog is painted under page rows

- Fix: [`dfe28aa0`](https://github.com/anantjain-xyz/wallie-dev/commit/dfe28aa059275bd26b84b12601f59d38bf35cb92) ([#157](https://github.com/anantjain-xyz/wallie-dev/pull/157))
- Invariant: For every modal dialog, wherever in the page or the app header it is opened, no ancestor of the dialog or its backdrop creates a stacking context.
- Root cause: stacking-context-trap
- Test: `src/components/ui/dialog.invariants.test.tsx`, “modal stacking invariants > paints above the page: no ancestor of an open dialog or its backdrop traps it in a layer”
  - With the bug back: `Counterexample: ["navigation",[]]`

### dfe28aa0-2: Mobile browser chrome clips full-height layouts

- Fix: [`dfe28aa0`](https://github.com/anantjain-xyz/wallie-dev/commit/dfe28aa059275bd26b84b12601f59d38bf35cb92) ([#157](https://github.com/anantjain-xyz/wallie-dev/pull/157))
- Invariant: No shipped class, stylesheet rule or custom property sets a height, minimum height or maximum height in vh, unless a later declaration of the same rule overrides it or a min() caps it with a small or dynamic unit; the component galleries used only by /dev are excluded.
- Root cause: static-viewport-unit
- Test: `src/components/app-shell/app-shell.layout.invariants.test.tsx`, “app shell layout > gives no shipped page a height in `vh`, which a phone's browser bars cover, unless a small or dynamic viewport unit overrides or caps it”
  - With the bug back: `AssertionError: expected [ '.h-screen { height: 100vh }' ] to deeply equal []`

### e167d053-1: Empty factory or slice reported as "No matching sessions / Adjust filters"

- Fix: [`e167d053`](https://github.com/anantjain-xyz/wallie-dev/commit/e167d053a95e63493b540d0e2562f49779125cfc) ([#743](https://github.com/anantjain-xyz/wallie-dev/pull/743))
- Invariant: On an empty Sessions list, the filter-miss message appears exactly when a search, stage or status filter is active on the first page; every other cause has its own different title.
- Root cause: empty-state-blames-wrong-cause
- Test: `src/features/sessions/list/sessions-page.invariants.test.tsx`, “empty sessions list > blames filters exactly when a search, stage or status filter is active on the first page, and names every other cause differently”
  - With the bug back: `AssertionError: factory has no session says "No matching sessions": expected true to be false // Object.is equality`
- Note: All reachable combinations are enumerated. Excluded: a list that has sessions in its factories, no filter and scope All sessions, yet no rows; the RPC computes both from the same factories, so it cannot return that.

### e167d053-2: Archiving the last visible row claimed the whole list was empty

- Fix: [`e167d053`](https://github.com/anantjain-xyz/wallie-dev/commit/e167d053a95e63493b540d0e2562f49779125cfc) ([#743](https://github.com/anantjain-xyz/wallie-dev/pull/743))
- Invariant: When every row of a Sessions page was archived or restored in this browser, the page speaks only about this page and links to the first page or to all sessions.
- Root cause: empty-state-blames-wrong-cause
- Test: `src/features/sessions/list/sessions-page.invariants.test.tsx`, “sessions page whose rows are all hidden here > speaks only about this page, and links to the first page or to all sessions, however many rows were archived or restored”
  - With the bug back: `Counterexample: [{"cursor":null,"filter":{},"hasMore":false,"rows":1,"scope":"active"}]`
- Note: Generates scope, filters, cursor, further pages and row count, then hides every row through the real mutation path.

### e1b040d8-1: Quick successive session filter changes drop earlier ones

- Fix: [`e1b040d8`](https://github.com/anantjain-xyz/wallie-dev/commit/e1b040d87b05b65f522155f12e2532baae05506b) ([#447](https://github.com/anantjain-xyz/wallie-dev/pull/447))
- Invariant: After any sequence of scope, stage, status and sort changes in the Sessions command bar, the last navigation and the controls equal the fold of all changes, whenever the server answers.
- Root cause: stale-props-lose-pending-update
- Test: `src/features/sessions/list/sessions-command-bar.invariants.test.tsx`, “sessions command bar filters > navigates to, and shows, the fold of every scope, stage, status and sort change, whenever the server answers”
  - With the bug back: `Counterexample: [{"query":"","sort":"updated"},[]]`
- Note: A simulated router keeps transitions suspended until the test answers. Two proofs: merging into the rendered prop, and showing the prop instead of the optimistic query.

### e1b040d8-2: The sessions search box loses focus and typing after a refresh

- Fix: [`e1b040d8`](https://github.com/anantjain-xyz/wallie-dev/commit/e1b040d87b05b65f522155f12e2532baae05506b) ([#447](https://github.com/anantjain-xyz/wallie-dev/pull/447))
- Invariant: Through every answered search the search input is the same DOM node, keeps focus and keeps what was typed after submitting.
- Root cause: remount-on-prop-change-loses-focus
- Test: `src/features/sessions/list/sessions-command-bar.invariants.test.tsx`, “sessions command bar search > keeps the same focused search input, and what is typed in it, through every answered search”
  - With the bug back: `Counterexample: [[{"later":null,"query":"alpha"}]]`
- Note: The keyed uncontrolled input moved to sessions-search-form.tsx; the proof puts key and defaultValue back there.

### e1b040d8-3: Opening a select scrolls the page

- Fix: [`e1b040d8`](https://github.com/anantjain-xyz/wallie-dev/commit/e1b040d87b05b65f522155f12e2532baae05506b) ([#447](https://github.com/anantjain-xyz/wallie-dev/pull/447))
- Invariant: For every option list and key sequence, focusing the highlighted option of a Select never asks the browser to scroll the page.
- Root cause: focus-scroll-side-effect
- Test: `src/components/ui/select.invariants.test.tsx`, “Select invariants > never lets the browser scroll the page to an option, for every key sequence”
  - With the bug back: `Counterexample: ["field",[{"disabled":false,"label":"Alpha 0","value":"option-0"}],[]]`

### e34b082c-1: Accepted workspace deletion was reported as a failure

- Fix: [`e34b082c`](https://github.com/anantjain-xyz/wallie-dev/commit/e34b082c0dc1ee805ab69113bd55794f69143fa8) ([#837](https://github.com/anantjain-xyz/wallie-dev/pull/837))
- Invariant: While the danger zone is on screen, for every sequence of delete responses, an accepted deletion (202, deleted:false) is shown as in progress with no error, the first-time delete form never comes back, and every retry repeats the typed confirmation; and one press or several in one frame send one request.
- Root cause: async-accept-treated-as-error
- Test: `src/features/settings/danger-zone-section.invariants.test.tsx`, “workspace deletion > shows an accepted deletion as in progress, never as an error or as a new deletion, through every retry outcome”
  - With the bug back: `Counterexample: ["Northwind",[{"outcome":"accepted","reopen":false}]]`
- Test: `src/features/settings/danger-zone-section.invariants.test.tsx`, “workspace deletion > sends one delete request however often the action is clicked before the screen updates”
  - With the bug back: `Counterexample: ["Northwind",2,"accepted"]`

### e34b082c-2: One failed settings read hid the whole Members section

- Fix: [`e34b082c`](https://github.com/anantjain-xyz/wallie-dev/commit/e34b082c0dc1ee805ab69113bd55794f69143fa8) ([#837](https://github.com/anantjain-xyz/wallie-dev/pull/837))
- Invariant: For every subset of failed reads, in any completion order, members, invitations and profile each show an error exactly when their own read failed, and their data otherwise.
- Root cause: optional-read-fails-whole-page
- Test: `src/features/settings/workspace-member-settings.invariants.test.tsx`, “workspace members, invitations and profile > shows an error for exactly the reads that failed and the data of every other one, in whatever order they finish”
  - With the bug back: `Counterexample: [schedulerFor()'`

### e34b082c-3: Members list ignored refreshed server data

- Fix: [`e34b082c`](https://github.com/anantjain-xyz/wallie-dev/commit/e34b082c0dc1ee805ab69113bd55794f69143fa8) ([#837](https://github.com/anantjain-xyz/wallie-dev/pull/837))
- Invariant: For every sequence of member lists from the server, the section shows exactly the names, emails and roles of the latest one, in its order.
- Root cause: state-seeded-from-props
- Test: `src/features/settings/workspace-members-section.invariants.test.tsx`, “workspace members > shows exactly the latest list the server sent, after any sequence of refreshes”
  - With the bug back: `Counterexample: [[[{"id":"member-0","fullName":"Alex Kim","role":"member","avatarUrl":null,"email":null}],[],[]]]`

### e34b082c-4: Expired invitations were shown as Pending

- Fix: [`e34b082c`](https://github.com/anantjain-xyz/wallie-dev/commit/e34b082c0dc1ee805ab69113bd55794f69143fa8) ([#837](https://github.com/anantjain-xyz/wallie-dev/pull/837))
- Invariant: A pending invitation reads Expired exactly when its expiry is at or before the server time plus the time elapsed since render, otherwise Pending.
- Root cause: time-derived-state-ignored
- Test: `src/features/settings/workspace-invitations-section.invariants.test.tsx`, “workspace invitation rows > reads Expired from the moment an invitation's expiry is reached and Pending before it, at first render and as time passes”
  - With the bug back: `Counterexample: [new Date("2026-01-01T00:00:00.000Z"),[-1],[]]`

### e34b082c-5: Members with the same name were indistinguishable in role and remove confirmations

- Fix: [`e34b082c`](https://github.com/anantjain-xyz/wallie-dev/commit/e34b082c0dc1ee805ab69113bd55794f69143fa8) ([#837](https://github.com/anantjain-xyz/wallie-dev/pull/837))
- Invariant: For every list of members, the role-change and removal confirmations of each member that can be managed contain the display name and, when there is one, the email, so no two members with an email get the same confirmation.
- Root cause: ambiguous-label
- Test: `src/features/settings/workspace-members-section.invariants.test.tsx`, “workspace members > names the member and their email in the 'role change' confirmation, so members who share a name differ”
  - With the bug back: `Counterexample: [[{"id":"member-0","fullName":"Alex Kim","role":"member","avatarUrl":null,"email":"member-0@example.com"}]]`
- Test: `src/features/settings/workspace-members-section.invariants.test.tsx`, “workspace members > names the member and their email in the 'removal' confirmation, so members who share a name differ”
  - With the bug back: `Counterexample: [[{"id":"member-0","fullName":"Alex Kim","role":"member","avatarUrl":null,"email":"member-0@example.com"}]]`

### e369454f-1: Delivery readiness panel overlapped the decision rail

- Fix: [`e369454f`](https://github.com/anantjain-xyz/wallie-dev/commit/e369454fae451d5b296ee010dac775e9dac5ca31) ([#1123](https://github.com/anantjain-xyz/wallie-dev/pull/1123))
- Invariant: In every two-column state of the review workbench (decision, contents, drawer, comments and viewport combinations), the delivery panel occupies only column one and the rail spans both rows of column two; and the delivery panel's grid columns never depend on the viewport width.
- Root cause: grid-area-overlap
- Test: `src/features/sessions/detail/session-review-evidence.notices.invariants.test.tsx`, “delivery readiness notices > lays out its columns by its own width, never by the viewport's”
  - With the bug back: `AssertionError: expected [ null, null, null, null, null, …(31) ] to deeply equal [ null, null, null, null, null, …(31) ]`
- Test: `src/features/sessions/detail/session-review-layout.invariants.test.tsx`, “session review layout > keeps the delivery panel in the first column and the rail beside every row, in every two-column state”
  - With the bug back: `AssertionError: {"commentsOpen":false,"decision":null,"toc":true,"height":20,"width":64}: expected { column: [ 1, 2 ], row: null } to deeply equal { column: [ 1, 1 ], row: null }`
- Note: Evaluates the real stylesheet against the rendered workspace; measured pixels stay in e2e/session-review-layout.spec.ts. The fix's `grid-template-rows: auto 1fr` is not asserted: it only spreads spare height once the rail spans two rows, so its absence was not part of the overlap.

### e3e2fd0d-1: Comparison handoff test asserted focus before it moved

- Fix: [`e3e2fd0d`](https://github.com/anantjain-xyz/wallie-dev/commit/e3e2fd0d3e72ff9893a3e26de3658e26103a6b4a) ([#1032](https://github.com/anantjain-xyz/wallie-dev/pull/1032))
- Invariant: No product invariant: the component always moved focus right after the commit; the test asserted it before the passive effect had run.
- Root cause: sync-assert-on-passive-effect
- Outcome: **no-test**
- Reason: The fix is test-only: one focus assertion was wrapped in waitFor and the component is unchanged. The author could not reproduce the failure, and undoing the fix fails only when React runs the effect late. A source scan cannot tell the cases apart: 68 of 291 focus assertions in the tests directly follow an awaited query, whether or not a passive effect moves the focus.

### e54f5b5c-1: Settings Verify reported Linear as blocked after it was skipped, and disagreed with onboarding

- Fix: [`e54f5b5c`](https://github.com/anantjain-xyz/wallie-dev/commit/e54f5b5c893ae7417c43cc072b3152ed8ec5aa88) ([#1271](https://github.com/anantjain-xyz/wallie-dev/pull/1271))
- Invariant: For every combination of saved key and completed or skipped Linear step, the Settings checklist passes Linear if and only if a key is saved or the step was skipped; if both checklists pass it, they show the same status; and neither shows it as done without a key.
- Root cause: duplicated-rule-diverged
- Test: `src/features/onboarding/runtime-readiness.invariants.test.ts`, “setup step items > passes Linear in Settings exactly when a key is saved or the step was skipped, and shows it done only with a key in both checklists”
  - With the bug back: `AssertionError: key false, completed , skipped linear: expected false to be true // Object.is equality`

### e54f5b5c-2: Pipeline check said '1 pipeline stages are configured'

- Fix: [`e54f5b5c`](https://github.com/anantjain-xyz/wallie-dev/commit/e54f5b5c893ae7417c43cc072b3152ed8ec5aa88) ([#1271](https://github.com/anantjain-xyz/wallie-dev/pull/1271))
- Invariant: For every stage count from 0 to 120, the pipeline detail in the Settings checklist uses the singular noun and verb exactly when the count is 1.
- Root cause: missing-singular-form
- Test: `src/features/onboarding/runtime-readiness.invariants.test.ts`, “setup step items > counts pipeline stages in Settings with the singular noun and verb exactly at one”
  - With the bug back: `AssertionError: expected [ 1, 'stages', 'are' ] to deeply equal [ 1, 'stage', 'is' ]`

### e58e3555-1: Changing the implementation agent kept secret bindings of the previous agent

- Fix: [`e58e3555`](https://github.com/anantjain-xyz/wallie-dev/commit/e58e35559a832ef180d1a22ddbb6a09f255cbc6e) ([#823](https://github.com/anantjain-xyz/wallie-dev/pull/823))
- Invariant: For every sequence of picks in the Implementation agent field, picking a prompt of another agent, or none, clears credentialBindingId and every MCP secretBindingId, and picking another prompt of the same agent keeps them.
- Root cause: dependent-field-not-cleared
- Test: `src/features/factory-definition/structured-editor.invariants.test.tsx`, “clears every secret binding when another implementation agent is picked, and keeps them for another prompt of the same agent”
  - With the bug back: `Counterexample: [0,[],[false],false]`

### e5eeab5c-2: Workspaces without an onboarding row crashed

- Fix: [`e5eeab5c`](https://github.com/anantjain-xyz/wallie-dev/commit/e5eeab5c750635575bcd14be62d57874ed9655c3) ([#89](https://github.com/anantjain-xyz/wallie-dev/pull/89))
- Invariant: For every workspace, loading onboarding resolves with the stored progress when the row exists or appears during the load, and with default progress when there is none; and every role is offered the setup action unless the row says completed, a missing row included.
- Root cause: missing-row-not-handled
- Test: `src/features/onboarding/data.invariants.test.ts`, “the onboarding loader > a workspace whose onboarding row is present, missing or created by another request meanwhile always loads, with stored progress intact”
  - With the bug back: `Counterexample: ["missing",{"completed_steps":[],"current_step":"github","status":"not_started"}]`
- Test: `src/features/onboarding/flow.invariants.test.ts`, “onboardingSetupAction > setup is offered to every role until it is completed, also in a workspace without an onboarding row”
  - With the bug back: `AssertionError: {"canManage":true,"row":null}: expected 'nothing' to be 'Resume setup' // Object.is equality`
- Note: The second half is proven by "onboardingSetupAction > setup is offered to every role until it is completed, also in a workspace without an onboarding row" in src/features/onboarding/flow.invariants.test.ts.

### e624ff5e-1: Approve button collapsed below its padded width beside Request changes

- Fix: [`e624ff5e`](https://github.com/anantjain-xyz/wallie-dev/commit/e624ff5ea0e9e8f63567e43a2567d4e5b1d17e9d) ([#1100](https://github.com/anantjain-xyz/wallie-dev/pull/1100))
- Invariant: For every approve text, shortcut-hint and pending state and every width from 40rem, neither Approve nor Request changes combines a zero flex basis with a zero minimum width.
- Root cause: flex-basis-zero-collapses-control
- Test: `src/features/sessions/detail/session-review-bar.invariants.test.tsx`, “review decision layout > never sizes Approve or Request changes from a zero flex basis that may shrink below its content, from sm up”
  - With the bug back: `Counterexample: ["Approve",false,null,40]`
- Note: The test evaluates the compiled flex declarations; measured widths need a browser. The same commit also widened the decision column (15.25rem/27% to 20rem/32%); that is not asserted because, without the zero flex basis, the button group's flex-wrap moves a button that does not fit to its own line in the old column too.

### e7e0d915-1: Pipeline board height ignores real header height, hiding last cards

- Fix: [`e7e0d915`](https://github.com/anantjain-xyz/wallie-dev/commit/e7e0d9150a542cfdd0d9ca82e7cfb5e752408822) ([#351](https://github.com/anantjain-xyz/wallie-dev/pull/351))
- Invariant: For every header and stage-strip height that leaves the board room, on screens at least 48rem by 32rem, the compiled styles of the stage board page and of its skeleton keep the board scroll area above the bottom of the screen, and that area scrolls when its content is taller.
- Root cause: magic-number-viewport-height
- Test: `src/features/pipeline/layout.invariants.test.tsx`, “pipeline layout invariants > keeps the stage board's whole scroll area on screen under a header of any height that leaves it room, in the page and its skeleton, on screens at least 48rem by 32rem”
  - With the bug back: `Counterexample: [{"factorySelector":false,"sessions":[1]},[{"chrome":[6,2],"content":1,"insets":[0,0],"size":{"height":32,"width":48}},{"chrome":[6,2],"content":1,"insets":[0,0],"size":{"height":32,"width":48}},{"chrome…`
- Note: jsdom has no layout engine: the test compiles the real globals.css with Tailwind and applies block and flex-column rules to the rendered classes. Pixel-level reachability is not measured.

### e8bc8140-2: Projection action dropped keyboard focus and hid which action was running

- Fix: [`e8bc8140`](https://github.com/anantjain-xyz/wallie-dev/commit/e8bc8140eb70020d346b7e0af192f1ce94720f43) ([#812](https://github.com/anantjain-xyz/wallie-dev/pull/812))
- Invariant: For every projection state and every action it allows, and every sequence of presses while the request is pending, the pressed button keeps keyboard focus, the running action is named on the button and in the status, and one request is sent.
- Root cause: focus-lost-on-disable
- Test: `src/features/factory-overview/projection-controls.invariants.test.tsx`, “projection controls invariants > keeps keyboard focus on the pressed button, names the running action and sends one request, however often the buttons are pressed meanwhile”
  - With the bug back: `Counterexample: [{"action":"pause","label":"Pause data updates","paused":false,"pending":"Pausing…"},[],false,false]`
- Note: Generated initial state (paused, rebuilding), action, presses and response.

### eae689d7-1: PKCS#1 GitHub App keys failed on the Cloudflare worker

- Fix: [`eae689d7`](https://github.com/anantjain-xyz/wallie-dev/commit/eae689d792fad52b573c09537fd5b6da00cc06b0) ([#602](https://github.com/anantjain-xyz/wallie-dev/pull/602))
- Invariant: For every RSA key (512 to 2048 bits, exponent 3, 17 or 65537) whose newlines are stored literally, escaped, mixed or without the last one, normalizePrivateKey turns its PKCS#1 or PKCS#8 PEM into a PKCS#8 PEM of the same key that WebCrypto imports.
- Root cause: input-format-not-normalized
- Test: `src/features/github/config.invariants.test.ts`, “turns every RSA key, PKCS#1 or PKCS#8, into a PKCS#8 PEM of the same key that WebCrypto imports”
  - With the bug back: `Counterexample: [512,3,(pem) => pem.replace(/\n/g, "\\n")]`
- Note: Keys, sizes and newline styles are generated; the oracle is node:crypto's own export and WebCrypto's importer.

### eba7625e-1: Run messages from a previous session can appear

- Fix: [`eba7625e`](https://github.com/anantjain-xyz/wallie-dev/commit/eba7625e3ab58603a4cba3f80229a88f324850d8) ([#430](https://github.com/anantjain-xyz/wallie-dev/pull/430))
- Invariant: For every order in which message reads settle, a read started before a pagehide, or before another session was opened and this one reopened, adds neither its messages nor its failure to the panel.
- Root cause: stale-async-result-applied
- Test: `src/features/wallie/session-wallie-panel.messages.invariants.test.tsx`, “SessionWalliePanel messages > discards every message read that started before the page was hidden”
  - With the bug back: `Counterexample: [{"failures":[false,false],"order":[1,0]}]`
- Test: `src/features/wallie/session-wallie-panel.messages.invariants.test.tsx`, “SessionWalliePanel messages > discards every message read that started before another session was opened in between”
  - With the bug back: `Counterexample: [{"failures":[false,false],"order":[1,0]}]`

### ebbc20f6-1: Session card "full log" silently contains only the latest 100 events

- Fix: [`ebbc20f6`](https://github.com/anantjain-xyz/wallie-dev/commit/ebbc20f667eef28800a75c1930bd779855c96963) ([#988](https://github.com/anantjain-xyz/wallie-dev/pull/988))
- Invariant: For every number of recorded events and page size, an opened run card paged back to the beginning shows every event exactly once and in order.
- Root cause: silent-truncation
- Test: `src/features/wallie/run-activity.invariants.test.tsx`, “wallie run card invariants > pages an opened card back to its first event, showing every recorded event once and in order”
  - With the bug back: `Counterexample: [101,25]`
- Note: The transcript endpoint is a paged fake over the generated events.

### ebbc20f6-2: Trial recovery focus assertions race the focus effect

- Fix: [`ebbc20f6`](https://github.com/anantjain-xyz/wallie-dev/commit/ebbc20f667eef28800a75c1930bd779855c96963) ([#988](https://github.com/anantjain-xyz/wallie-dev/pull/988))
- Invariant: No product invariant: the product moved focus correctly; the test asserted it before the passive effect had run.
- Root cause: sync-assert-on-passive-effect
- Outcome: **no-test**
- Reason: This part of the commit only made a test wait for focus. Undoing it fails only on some effect schedules (about 1 in 20 under load), so no test can fail every time with it undone. A source scan cannot tell the cases apart: 68 of 291 focus assertions in the tests directly follow an awaited query, whether or not a passive effect moves the focus.

### eca37af3-1: Archived factories appeared in factory pickers

- Fix: [`eca37af3`](https://github.com/anantjain-xyz/wallie-dev/commit/eca37af3385d3caccf73fe3b8f5214a2ab437792) ([#922](https://github.com/anantjain-xyz/wallie-dev/pull/922))
- Invariant: For every page and factory list, the scope options are exactly the active factories, limited to managed ones on Automations, Workflows, Governance, Context and Memory.
- Root cause: missing-status-filter
- Test: `src/components/app-shell/workspace-location.invariants.test.ts`, “workspace location > offers on every page exactly the active factories, and only the managed ones where managing is required”
  - With the bug back: `Counterexample: [[{"canManage":false,"id":"3b58bf2a-4229-780b-8000-001cc57a7690","isDefault":true,"name":"Factory 0","status":"active"},{"canManage":false,"id":"b4c089fd-0014-1000-8000-001900000018","isDefault":false,"n…`

### eca37af3-3: A Board lane of an archived factory could still be paged

- Fix: [`eca37af3`](https://github.com/anantjain-xyz/wallie-dev/commit/eca37af3385d3caccf73fe3b8f5214a2ab437792) ([#922](https://github.com/anantjain-xyz/wallie-dev/pull/922))
- Invariant: For every request for a lane that its pipeline has, the loader returns a page exactly when the pipeline belongs to the workspace, its factory is active, and it is the requested factory if one is named.
- Root cause: missing-status-filter
- Test: `src/features/pipeline/data.invariants.test.ts`, “pipeline dashboard loader invariants > pages a lane only while the factory that owns its pipeline is active and in the requested scope”
  - With the bug back: `Counterexample: [[{"factory":"factory-3","workspace":"workspace-a"}],{"factory-1":"active","factory-2":"active","factory-3":"archived"},undefined,0]`

### eca37af3-4: Factory list was cut at the API row limit and unknown statuses became active

- Fix: [`eca37af3`](https://github.com/anantjain-xyz/wallie-dev/commit/eca37af3385d3caccf73fe3b8f5214a2ab437792) ([#922](https://github.com/anantjain-xyz/wallie-dev/pull/922))
- Invariant: For every number of factories and mix of statuses, loadWorkspaceFactoryOptions lists each active or archived factory exactly once and none in another status.
- Root cause: unpaged-query
- Test: `src/features/factories/factory-options-data.invariants.test.ts`, “workspace factory options invariants > lists every active or archived factory exactly once, however many there are, and no factory in another status”
  - With the bug back: `Counterexample: [1001,["active"]]`

### eca37af3-5: Late Board search response resurrected or dropped factory groups

- Fix: [`eca37af3`](https://github.com/anantjain-xyz/wallie-dev/commit/eca37af3385d3caccf73fe3b8f5214a2ab437792) ([#922](https://github.com/anantjain-xyz/wallie-dev/pull/922))
- Invariant: For every interleaving of board and search reads, the All factories groups are the factories of the most recently issued read that has arrived (restricted to matches while a search is applied), and the match count sums only those groups.
- Root cause: out-of-order-response
- Test: `src/features/pipeline/pipeline-page-client.realtime.invariants.test.tsx`, “pipeline page realtime invariants > groups the All factories Board by the most recently issued factory list that has arrived, in whatever order board and search reads finish”
  - With the bug back: `Counterexample: [["factory-1"],["factory-2"],["factory-2"],[],false]`

### eca37af3-6: Grants of archived factories were counted as active

- Fix: [`eca37af3`](https://github.com/anantjain-xyz/wallie-dev/commit/eca37af3385d3caccf73fe3b8f5214a2ab437792) ([#922](https://github.com/anantjain-xyz/wallie-dev/pull/922))
- Invariant: A grant is counted as active (its dependencies are read and listed) exactly when its factory is active, it is not revoked and it expires after the read time.
- Root cause: missing-status-filter
- Test: `src/features/factory-governance/governance-data.invariants.test.ts`, “loadGovernanceEvidence > counts a grant as active only in an active factory, while it is unrevoked and expires after the read”
  - With the bug back: `Counterexample: ["archived",[]]`

### f09668a7-1: Approval review disappeared during a background refresh

- Fix: [`f09668a7`](https://github.com/anantjain-xyz/wallie-dev/commit/f09668a727a92c413ff241312c4b6c98aefb3f2a) ([#1103](https://github.com/anantjain-xyz/wallie-dev/pull/1103))
- Invariant: For every sequence of rechecks, answers and target changes, the loaded approval review stays available until the newest answer for the same artifact and verification arrives, and is dropped as soon as either changes.
- Root cause: refresh-clears-current-value
- Test: `src/features/sessions/detail/use-approval-review.invariants.test.ts`, “useApprovalReview > keeps the loaded approval review through every recheck of the same artifact and verification until the newest answer arrives, and drops it when either changes”
  - With the bug back: `Counterexample: [{"artifact":"artifact-1","verification":undefined},[{"kind":"answer","fails":false,"pick":0},{"kind":"recheck"},{"kind":"show","next":{"artifact":"artifact-1","verification":undefined}},{"kind":"answer"…`

### f1088417-1: Invalid Analytics filters replaced the form and lost the factory and dates

- Fix: [`f1088417`](https://github.com/anantjain-xyz/wallie-dev/commit/f1088417424c00aa28c919a7f3c57300b1f82f07) ([#840](https://github.com/anantjain-xyz/wallie-dev/pull/840))
- Invariant: For every Analytics URL in which some parameters are invalid, the recovered query keeps every valid factory, range, comparison, breakdown, environment and canary, and a valid routing alert beside a valid canary, and an error names only invalid fields. The evidence selection is not covered.
- Root cause: state-lost-on-recovery
- Test: `src/features/factory-analytics/analytics-query.invariants.test.ts`, “Analytics filters read from a URL > keep every valid factory, range, comparison, breakdown, environment, canary and its alert when another parameter is invalid, and blame only invalid ones”
  - With the bug back: `Counterexample: [{"factory":{"value":undefined,"ok":true},"dates":{"value":{"from":"2026-02-30","to":"2026-03-05"},"ok":false},"compare":{"value":"sometimes","ok":false},"dimension":{"value":"team","ok":false},"environm…`

### f1088417-2: Export download links outlived the snapshot

- Fix: [`f1088417`](https://github.com/anantjain-xyz/wallie-dev/commit/f1088417424c00aa28c919a7f3c57300b1f82f07) ([#840](https://github.com/anantjain-xyz/wallie-dev/pull/840))
- Invariant: For every sequence of analytics export snapshots whose downloads are not refused, the download links belong to the newest snapshot and are shown exactly until it expires while the page’s timers run; if the device slept through the timer, a click after the expiry sends no request and removes the links.
- Root cause: expiry-ignored
- Test: `src/features/factory-analytics/analytics-export-controls.invariants.test.tsx`, “the download links of an analytics export > belong to the newest snapshot and are shown exactly until that snapshot expires”
  - With the bug back: `Counterexample: [[{"lifetime":1,"waits":[]}]]`
- Test: `src/features/factory-analytics/analytics-export-controls.invariants.test.tsx`, “the download links of an analytics export > request nothing once the snapshot has expired, even if the device slept through its timer”
  - With the bug back: `Counterexample: [1,1,"CSV"]`

### f25a4fd9-1: Early-release warning stayed after every blocker cleared

- Fix: [`f25a4fd9`](https://github.com/anantjain-xyz/wallie-dev/commit/f25a4fd90fba2fe3cbefaa2c39f15dcee6b33c47) ([#1120](https://github.com/anantjain-xyz/wallie-dev/pull/1120))
- Invariant: For every released hold with a recorded outcome, the early-review note shows unless at least one blocker was recorded, all are resolved and no repair was started.
- Root cause: snapshot-shown-as-current-state
- Test: `src/features/sessions/detail/session-review-evidence.notices.invariants.test.tsx`, “delivery readiness notices > drops the early-review note once every recorded item has cleared, unless a repair was started”
  - With the bug back: `Counterexample: [[{"class":"repairable","code":"github_required_check_failed","requirement":"check-0","resolved":true}],"not_waiting"]`

### f2c3e9db-1: Sessions search and filters only saw the first 1000 sessions

- Fix: [`f2c3e9db`](https://github.com/anantjain-xyz/wallie-dev/commit/f2c3e9db14483cc5c0466f6458686bd91ff1a020) ([#232](https://github.com/anantjain-xyz/wallie-dev/pull/232))
- Invariant: For every scope, stage filter, search text, sort and page size, following next-page cursors of get_session_list_page to the end returns each matching session of the workspace exactly once, also when there are more sessions than one page holds.
- Root cause: silent-row-cap-truncation
- Test: `supabase/tests/session_list_filter_invariants.sql`, “following the cursor to the end lists every session that matches the scope, stage and search exactly once, however many sessions there are”
  - With the bug back: `(pages,"all, stage any, search nothing, sorted by updated, 7 per page","all pages hold {1,2,3,5,7,8,9,10,11,13,16,18,20,22,26,27,28,29,32,33,34,35,36,38,39} instead of {1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20…`

### f4bdd0fd-1: Overview reports an unpublished draft after it was published

- Fix: [`f4bdd0fd`](https://github.com/anantjain-xyz/wallie-dev/commit/f4bdd0fd901fe8f2f73ff134fa177afa78f49dde) ([#983](https://github.com/anantjain-xyz/wallie-dev/pull/983))
- Invariant: For every history of releases and drafts, the overview reports a draft exactly when the member may manage the definition and one of the factory's drafts was started from the live release, or from none before the first release.
- Root cause: stale-record-counted-as-current
- Test: `src/features/factories/factory-overview-data.invariants.test.ts`, “factory overview invariants > reports a draft exactly when the member may manage the definition and one was started from the live release, or from none before the first”
  - With the bug back: `Counterexample: [{"drafts":[{"base":null,"factory":"factory"}],"releases":3},true]`

### f4bdd0fd-2: Failed draft lookup shown as "no draft"

- Fix: [`f4bdd0fd`](https://github.com/anantjain-xyz/wallie-dev/commit/f4bdd0fd901fe8f2f73ff134fa177afa78f49dde) ([#983](https://github.com/anantjain-xyz/wallie-dev/pull/983))
- Invariant: For every factory history, a failed draft lookup gives hasDraft null, never false, whatever else fails with it.
- Root cause: read-failure-shown-as-empty
- Test: `src/features/factories/factory-overview-data.invariants.test.ts`, “factory overview invariants > reports an unknown draft, never no draft, whenever the draft lookup fails”
  - With the bug back: `Counterexample: [{"drafts":[],"releases":0},[]]`

### f4bdd0fd-3: Blocked workflows beyond the first four are hidden

- Fix: [`f4bdd0fd`](https://github.com/anantjain-xyz/wallie-dev/commit/f4bdd0fd901fe8f2f73ff134fa177afa78f49dde) ([#983](https://github.com/anantjain-xyz/wallie-dev/pull/983))
- Invariant: For every loaded page of up to 50 workflows, the overview lists each published workflow whose intake is blocked, in page order, wherever it is in the page.
- Root cause: silent-truncation
- Test: `src/features/factories/factory-overview-data.invariants.test.ts`, “factory overview invariants > lists every blocked published workflow of the loaded page, wherever it is in the page”
  - With the bug back: `Counterexample: [[null,null,null,null,{"intake":"definition_changed","number":1}]]`

### f68cda0b-1: Onboarding health used another repository's sandbox capability check

- Fix: [`f68cda0b`](https://github.com/anantjain-xyz/wallie-dev/commit/f68cda0b423b893fdc79bddc51058637c1094e6a) ([#85](https://github.com/anantjain-xyz/wallie-dev/pull/85))
- Invariant: For every set of capability checks across repositories, when the selected repository has the primary profile, setup health reports that repository's check, and none when it has none.
- Root cause: query-missing-scope-filter
- Test: `src/features/onboarding/data.invariants.test.ts`, “the onboarding loader > for any checks across repositories, setup health reports the selected primary repository's own check, or none when it has none”
  - With the bug back: `Counterexample: ["repo-a",false,["repo-c"]]`

### f6c14ea8-1: Verify setup ignored changes made in other sections

- Fix: [`f6c14ea8`](https://github.com/anantjain-xyz/wallie-dev/commit/f6c14ea8383d2ea6effc00d995675744cdec715f) ([#344](https://github.com/anantjain-xyz/wallie-dev/pull/344))
- Invariant: On first mount, Verify setup reflects every change that another Settings section saved, and Repository every GitHub change, once and in order, wherever the mount falls among the changes.
- Root cause: missed-event-no-reconcile
- Test: `src/features/settings/islands/settings-islands.invariants.test.tsx`, “Settings islands > Verify setup shows every settings change and Repository every GitHub change, once and in order, whether made before or after the island mounts”
  - With the bug back: `Counterexample: [[{"kind":"other"}],1,0]`
- Test: `src/features/settings/islands/settings-islands.invariants.test.tsx`, “Settings islands > Verify setup shows what every other Settings section last saved, whether that was before or after the island mounts”
  - With the bug back: `Counterexample: [["sandbox","github","linearRouting","agentConfig","repository","workspaceSecrets"],0]`
- Note: The second test in the same file covers each section that must announce its change; the first covers replay, order and isolation between workspaces. Cursor status, added later, is not generated.

### f6c14ea8-2: Links to a still-loading settings section did not scroll

- Fix: [`f6c14ea8`](https://github.com/anantjain-xyz/wallie-dev/commit/f6c14ea8383d2ea6effc00d995675744cdec715f) ([#344](https://github.com/anantjain-xyz/wallie-dev/pull/344))
- Invariant: A hash link focuses and scrolls to its section when that section appears and is visible, however many others load first, on Settings and on Workspace area pages.
- Root cause: missed-event-no-reconcile
- Test: `src/features/settings/settings-nav.invariants.test.tsx`, “Settings outline > focuses and scrolls to the section a hash names as soon as it is on the page, whatever loads before it”
  - With the bug back: `Counterexample: [["profile"]]`
- Test: `src/features/settings/workspace-area-navigation.invariants.test.tsx`, “a #hash link into a Workspace area page > focuses and scrolls to its section as soon as that section is on the page and visible, however many others arrive first”
  - With the bug back: `Counterexample: ["a",0,"section"]`

### f6ede2f3-1: External-link arrow rendered as an emoji on mobile

- Fix: [`f6ede2f3`](https://github.com/anantjain-xyz/wallie-dev/commit/f6ede2f363e350baab124ef520cb5ee6db6e7001) ([#1086](https://github.com/anantjain-xyz/wallie-dev/pull/1086))
- Invariant: On every page of the tested set and for managers and members, neither the shell nor the phone drawer renders a character with an emoji form.
- Root cause: emoji-presentation-text-glyph
- Test: `src/components/app-shell/app-shell.layout.invariants.test.tsx`, “app shell layout > shows no character that a phone may draw as an emoji, in the shell or its phone drawer, on any page”
  - With the bug back: `AssertionError: /w/acme: expected [ '↗', '↗' ] to deeply equal []`
- Note: Limited to the shell because other components still use such characters; they are listed as live.

### f70cf2b7-1: Archived sessions show a 'Wallie is not ready to run' warning

- Fix: [`f70cf2b7`](https://github.com/anantjain-xyz/wallie-dev/commit/f70cf2b7bf4d7a5a3b6a9a7897feaf1a4f8caf7d) ([#418](https://github.com/anantjain-xyz/wallie-dev/pull/418))
- Invariant: For every session phase, archive state, setup and run status, the missing-setup warning is shown exactly when the session has no run, is neither archived nor completed, and lacks setup.
- Root cause: missing-state-guard
- Test: `src/features/wallie/session-wallie-panel.retry.invariants.test.tsx`, “SessionWalliePanel retries > lists missing setup only for a session without runs that is neither archived nor complete”
  - With the bug back: `AssertionError: expected { …(5) } to deeply equal { …(5) }`

### f789017e-1: Settings hash lookup matched inherited object keys

- Fix: [`f789017e`](https://github.com/anantjain-xyz/wallie-dev/commit/f789017e6d17e9ff1ee4fa1675b7bab9bd94db51) ([#871](https://github.com/anantjain-xyz/wallie-dev/pull/871))
- Invariant: A Settings hash has a home only if it is a listed anchor (or a factory row anchor); every other string, inherited object keys included, gives null and forwards nowhere.
- Root cause: prototype-key-lookup
- Test: `src/features/settings/settings-section-homes.invariants.test.ts`, “settingsAnchorHome > finds a home for every listed anchor and, factory rows aside, for nothing else, inherited object keys included”
  - With the bug back: `TypeError: home.href is not a function`

### f789017e-4: Blocked connector deliveries were not shown as failures

- Fix: [`f789017e`](https://github.com/anantjain-xyz/wallie-dev/commit/f789017e6d17e9ff1ee4fa1675b7bab9bd94db51) ([#871](https://github.com/anantjain-xyz/wallie-dev/pull/871))
- Invariant: For every delivery status in the connector delivery schema, and whatever else the row records, the delivery history shows the failure state exactly when the status is failed, denied or blocked.
- Root cause: enum-not-exhaustive
- Test: `src/features/factory-connectors/history.invariants.test.tsx`, “ConnectorDeliveryHistory > marks a delivery as a failure exactly when it failed, was denied or was blocked, whatever else it records”
  - With the bug back: `Counterexample: [[{"id":"00000000-0000-4000-8000-000000000000","kind":"github_admission","status":"queued","reason":"observed","recordedAt":"2026-05-16T18:00:00.000Z","nextAttemptAt":null,"deadlineAt":null,"attempts":0,…`

### f789017e-6: Failed integration details hid GitHub and connector settings

- Fix: [`f789017e`](https://github.com/anantjain-xyz/wallie-dev/commit/f789017e6d17e9ff1ee4fa1675b7bab9bd94db51) ([#871](https://github.com/anantjain-xyz/wallie-dev/pull/871))
- Root cause: none
- Outcome: **not-a-bug**
- Reason: The claimed cause was not in the code. At f789017e^, IntegrationsCategory already rendered GithubIntegrationIsland, props.connectorSettings and automationPreview outside &lt;Suspense>&lt;IntegrationDetails/>&lt;/Suspense>, and IntegrationDetails settled setupData itself and returned only SettingsSectionError label="Integration details" on failure. Everything inside it needs setupData, and the fix still hides the default-factory editors when that read fails; it only split one error into two. The test added with the fix would pass before it. settings-server-shell.test.tsx covers the isolation that exists today.

### f84e3cb5-1: Late realtime rows overwrote newer session state

- Fix: [`f84e3cb5`](https://github.com/anantjain-xyz/wallie-dev/commit/f84e3cb5185c6e24aaa3c00fd755c92349f0d518) ([#245](https://github.com/anantjain-xyz/wallie-dev/pull/245))
- Invariant: For every delivery order of realtime rows, the session, an artifact and a stage's completion each end at the row with the greatest timestamp, to the microsecond.
- Root cause: out-of-order-event-overwrites-newer
- Test: `src/features/sessions/detail/realtime.updates.invariants.test.ts`, “session realtime rows > leave the session at the version with the greatest updated_at, to the microsecond, in every delivery order”
  - With the bug back: `Counterexample: [{"delivered":[{"archived_at":"2026-05-21T13:00:00.000005+00:00","created_at":"2026-05-21T13:00:00+00:00","current_artifact_id":"artifact-1","current_artifact_version":5,"current_stage_id":"stage-2","id"…`
- Test: `src/features/sessions/detail/realtime.updates.invariants.test.ts`, “session realtime rows > leave an artifact at its row with the greatest created_at in every delivery order”
  - With the bug back: `Counterexample: [{"delivered":[{"artifact_json":"# Body 2","created_at":"2026-05-21T13:00:00.000003+00:00","id":"artifact-1","session_id":"session-1","stage_slug":"plan","version":1},{"artifact_json":"# Body 0","created…`
- Test: `src/features/sessions/detail/realtime.updates.invariants.test.ts`, “session realtime rows > leave a stage's completion at its row with the greatest completed_at in every delivery order”
  - With the bug back: `Counterexample: [{"delivered":[{"completed_at":"2026-05-21T13:00:00.000002+00:00","id":"completion-1","session_id":"session-1","stage_id":"stage-0","stage_slug":"plan"},{"completed_at":"2026-05-21T13:00:00.000001+00:00"…`
- Note: One test and one proof per row type: session, artifact, completion.

### f8c636b2-1: Linear save feedback appears out of view

- Fix: [`f8c636b2`](https://github.com/anantjain-xyz/wallie-dev/commit/f8c636b24018bab93c73535d6ebe2ab408c0337b) ([#152](https://github.com/anantjain-xyz/wallie-dev/pull/152))
- Invariant: For every outcome of saving or replacing a Linear key, testing the saved key, saving status mappings and saving a factory's stage routing, exactly one message appears and it is inside the controls that own the button.
- Root cause: feedback-not-colocated
- Test: `src/features/settings/linear-key-controls.invariants.test.tsx`, “Linear settings feedback > appears once inside the key controls when saving or replacing a key ends in: refused”
  - With the bug back: `AssertionError: expected [] to deeply equal [ { inside: true, …(1) } ]`
- Test: `src/features/settings/linear-key-controls.invariants.test.tsx`, “Linear settings feedback > appears once inside the key controls when testing the saved key ends in: success”
  - With the bug back: `AssertionError: expected [] to deeply equal [ { inside: true, …(1) } ]`
- Test: `src/features/settings/linear-key-controls.invariants.test.tsx`, “Linear settings feedback > appears once inside the status mapping form when saving mappings ends in: success”
  - With the bug back: `AssertionError: expected [] to deeply equal [ { inside: true, …(1) } ]`
- Test: `src/features/settings/linear-key-controls.invariants.test.tsx`, “Linear settings feedback > appears once inside the factory stage routing form when saving stages ends in: success”
  - With the bug back: `AssertionError: expected [] to deeply equal [ { inside: true, …(1) } ]`
- Note: Finite domain, enumerated: every action with six response kinds, and for a successful save every outcome of the test that follows. The routing editor the fix changed is now two forms, status mappings and factory stage routing (82ce01729, #1213); both are covered.

### f984b163-1: Board HTML exceeded its response-size budget on main

- Fix: [`f984b163`](https://github.com/anantjain-xyz/wallie-dev/commit/f984b1636a9fd2d075aea84f0ae67afb96277c8b) ([#1083](https://github.com/anantjain-xyz/wallie-dev/pull/1083))
- Invariant: For every session in every phase and latest-run status, the visible inline status pill of its Board card and List row spends at most 256 bytes on class names.
- Root cause: repeated-markup-exceeds-budget
- Test: `src/features/sessions/components/sessions-workbench.invariants.test.tsx`, “inline session status > costs every Board card and List row at most 256 bytes of class names, whatever the session's status”
  - With the bug back: `Counterexample: [[{"archivedAt":null,"createdAt":"2026-09-07T10:00:00Z","currentArtifactVersion":0,"currentStageId":"plan","currentStageName":"","currentStagePosition":0,"currentStageSlug":"plan","id":"00000000-0000-100…`
- Note: This bounds the repeated part that broke the budget. The 325,000-byte limit on the whole authenticated Board response needs a production build and the performance job, so it is not asserted here.

### fa5d7b06-1: Element-boundary selections could not be commented on

- Fix: [`fa5d7b06`](https://github.com/anantjain-xyz/wallie-dev/commit/fa5d7b06860ac332e161e8f3956e45b81b2a1b18) ([#625](https://github.com/anantjain-xyz/wallie-dev/pull/625))
- Invariant: For every rendered artifact and every selection from the start of one annotated text run to the end of another, the anchor covers exactly that source, whether each end is a text position or an element boundary at any ancestor level directly beside that run.
- Root cause: dom-boundary-not-normalized
- Test: `src/features/sessions/review/selection.invariants.test.ts`, “anchors a selection of whole text runs to the same source whether its ends are text positions or any element boundary at the same place”
  - With the bug back: `Counterexample: ["retry",0,0,0,1]`

### fa5d7b06-2: Captured selection lost before a comment could be added

- Fix: [`fa5d7b06`](https://github.com/anantjain-xyz/wallie-dev/commit/fa5d7b06860ac332e161e8f3956e45b81b2a1b18) ([#625](https://github.com/anantjain-xyz/wallie-dev/pull/625))
- Invariant: Whatever the order of selections, the permission answer and focus, the last text selected in the artifact can be commented on, by pointer or keyboard.
- Root cause: event-missed-before-ready
- Test: `src/features/sessions/review/inline-artifact-review.invariants.test.tsx`, “inline artifact review > lets the last selected text be commented on, whatever the order of selections, permission answer and focus”
  - With the bug back: `Counterexample: [{"initially":"unavailable","order":[{"end":6,"event":"keyUp","kind":"select","start":0},{"kind":"allow"}]},"pointer"]`
- Note: Three proofs, one for each lost selection: made before permission, cleared by focusing the button, cleared by the button's own pointerup.

### fad7b389-1: Runtime step inputs were editable by members who cannot manage setup

- Fix: [`fad7b389`](https://github.com/anantjain-xyz/wallie-dev/commit/fad7b3892358a29d2b93152efc8478ce5fb60e47) ([#872](https://github.com/anantjain-xyz/wallie-dev/pull/872))
- Invariant: For every agent provider, listed model or typed custom one, and every combination of canManage, the step's own save and the page's save, the provider, model, custom model, effort, concurrency, stall-timeout and retry controls are enabled only when the viewer can manage setup and nothing is saving.
- Root cause: missing-permission-gate-in-ui
- Test: `src/features/onboarding/steps/runtime-step-editing.invariants.test.tsx`, “RuntimeStep > enables the provider, model, effort and limit controls only for managers while nothing is saving”
  - With the bug back: `AssertionError: expected [ { canManage: true, …(5) }, …(302) ] to deeply equal []`
- Note: All combinations are enumerated; the missing permission and the missing page-save condition are also proven one at a time. The provider access panel below has its own rules and is not covered.

### fad7b389-2: Verify checklist passed with only archived repositories or no usable default pipeline

- Fix: [`fad7b389`](https://github.com/anantjain-xyz/wallie-dev/commit/fad7b3892358a29d2b93152efc8478ce5fb60e47) ([#872](https://github.com/anantjain-xyz/wallie-dev/pull/872))
- Invariant: For every recorded progress, repository list, installation state and default pipeline, the checklist passes GitHub only if some repository is not archived, and passes Pipeline only if the default pipeline is configured.
- Root cause: stale-progress-treated-as-ready
- Test: `src/features/onboarding/verification-presentation.invariants.test.ts`, “getSetupVerificationChecklist > passes GitHub only while some repository is not archived, whatever progress was recorded”
  - With the bug back: `Counterexample: [{"archived":[],"completed":[],"installed":true,"pipeline":"empty","data":{"agentConfig":{"agent_model":"gpt-5.6-sol","agent_provider":"codex"},"canManage":true,"currentMember":{"id":"member-1","role":"o…`
- Test: `src/features/onboarding/verification-presentation.invariants.test.ts`, “getSetupVerificationChecklist > passes Pipeline only while the default pipeline exists and has stages, whatever progress was recorded”
  - With the bug back: `Counterexample: [{"archived":[],"completed":["github","repository","pipeline","linear","sandbox","runtime","verify"],"installed":false,"pipeline":"empty","data":{"agentConfig":{"agent_model":"gpt-5.6-sol","agent_provide…`
- Note: One test and one proof for each of the two items.

### fc095b40-1: Password managers offered to fill the workspace name and agent variable fields

- Fix: [`fc095b40`](https://github.com/anantjain-xyz/wallie-dev/commit/fc095b40bcc6ef8e22abcae4230d9265dce573ce) ([#1240](https://github.com/anantjain-xyz/wallie-dev/pull/1240))
- Invariant: For every state of the workspace creation form and the agent setup step, each text and number input that is not a credential turns autocomplete off and carries the ignore attribute of every supported password manager.
- Root cause: missing-autofill-opt-out
- Test: `src/components/ui/password-manager.invariants.test.tsx`, “password manager invariants > keeps autofill off every identifier field of workspace creation and agent setup, in every state”
  - With the bug back: `Counterexample: [{"address":null,"name":"a","surface":"create workspace"}]`

### fc095b40-2: First setup page showed a large empty box while the GitHub step chunk loaded

- Fix: [`fc095b40`](https://github.com/anantjain-xyz/wallie-dev/commit/fc095b40bcc6ef8e22abcae4230d9265dce573ce) ([#1240](https://github.com/anantjain-xyz/wallie-dev/pull/1240))
- Invariant: For every setup step, the first server render contains the step itself if it is the one a new workspace opens, and otherwise only that step's own labelled placeholder.
- Root cause: first-view-behind-lazy-chunk
- Test: `src/features/onboarding/steps/active-step.invariants.test.tsx`, “first render of a setup step > contains the step a new workspace opens, and for every other step only that step's own labelled placeholder”
  - With the bug back: `AssertionError: github: expected 'github' to be null // Object.is equality`
- Note: Covers the server HTML. How the bundler splits the chunks is not observable here.

### fc422897-1: Factory settings showed the old value and stayed locked after a save

- Fix: [`fc422897`](https://github.com/anantjain-xyz/wallie-dev/commit/fc422897e1a92f90af4e7a4979dc06fbd03122e5) ([#1142](https://github.com/anantjain-xyz/wallie-dev/pull/1142))
- Invariant: While a page refresh is pending, a confirmed rename, slug change, access grant, role change or access removal is shown and its form is usable; a changed server name or slug then replaces the shown one.
- Root cause: stale-server-prop-after-save
- Test: `src/features/settings/workspace-factory-management-panel.invariants.test.tsx`, “factory management saves > a confirmed name or slug shows and can be edited again while the page refresh is still running, until a new server value replaces it”
  - With the bug back: `Counterexample: ["name","billing",[]]`
- Test: `src/features/settings/workspace-factory-management-panel.invariants.test.tsx`, “factory management saves > a confirmed access grant, role change or removal, for any member, shows in the list and unlocks the form while the page refresh is still running”
  - With the bug back: `AssertionError: Sam Lee: null to member: expected null to be 'Member' // Object.is equality`
- Note: The fix also covered archive and restore. That part is gone: a confirmed archive or restore now navigates to the factory's new place (router.replace in FactoryLifecycle), so no saved status is shown in the old one.

### fcd9c06a-1: Onboarding test double accepted a detached rpc method

- Fix: [`fcd9c06a`](https://github.com/anantjain-xyz/wallie-dev/commit/fcd9c06ac0697e50398ae82ca3b062a3bec7fd66) ([#259](https://github.com/anantjain-xyz/wallie-dev/pull/259))
- Invariant: For every test in data.test.ts that loads onboarding data directly, the admin client double throws when rpc is called with any receiver other than the client, and answers when called on it.
- Root cause: unfaithful-test-double
- Test: `src/features/onboarding/data.test-double.invariants.test.ts`, “the Supabase double in the onboarding loader's tests > answers an rpc called on its own client and throws for every other receiver, in every test that loads onboarding data”
  - With the bug back: `Counterexample: ["load_workspace_onboarding_sandbox_checks",undefined]`
- Note: fcd9c06a has an empty diff on main: its change landed with 877010aa6 (#256). The production half is covered by 877010aa-2.

### fe83e230-1: Analytics freshness link was read out with a stray space

- Fix: [`fe83e230`](https://github.com/anantjain-xyz/wallie-dev/commit/fe83e23082968b0bb3bdd36f682980005cd08413) ([#1200](https://github.com/anantjain-xyz/wallie-dev/pull/1200))
- Invariant: For every freshness state of the flow summary, including one that could not be loaded, the accessible name of the Analytics freshness link is its visible text followed directly by ". See Data health".
- Root cause: accessible-name-from-hidden-span
- Test: `src/features/factory-analytics/analytics-view.invariants.test.tsx`, “names the data freshness link by its visible text followed directly by “. See Data health”, for every freshness state”
  - With the bug back: `Counterexample: [{"status":"ready","data":{"window":{"from":"2026-11-01T00:00:00Z","to":"2026-11-08T00:00:00Z","deploymentEnvironment":null},"metricRevisions":{"workflow_flow":2,"request_to_merge":1,"request_to_deployme…`

### fe83e230-3: Opt-in Analytics specs and a capability test asserted stale or early state

- Fix: [`fe83e230`](https://github.com/anantjain-xyz/wallie-dev/commit/fe83e23082968b0bb3bdd36f682980005cd08413) ([#1200](https://github.com/anantjain-xyz/wallie-dev/pull/1200))
- Invariant: For every assertion on state set by an effect or a later render, the test uses a retrying assertion.
- Root cause: test-asserts-before-settled
- Outcome: **no-test**
- Reason: The defect was only in tests. The product code these assertions check did not change for this item (the one product change of #1200, the freshness link name, is another item). Taking the two waitFor wrappers out of a copy of capability-probe.test.tsx gave 3 passing and 2 failing runs out of 5, so the old defect cannot be caught on every run. The five opt-in Analytics specs need a real browser, a production build and a seeded Supabase with the WALLIE*FACTORY*\*\_E2E flags, which neither CI nor this container provides, and a scan for assertions that should retry cannot tell a settled state from an unsettled one.

### ff0c2ff4-1: Automation edits were lost on navigation, including browser Back

- Fix: [`ff0c2ff4`](https://github.com/anantjain-xyz/wallie-dev/commit/ff0c2ff4c58bbbe9340a8c7138e4be0b59e8a853) ([#824](https://github.com/anantjain-xyz/wallie-dev/pull/824))
- Invariant: For every edited automation draft, a same-tab link, a workspace menu navigation, Back or Forward leaves the draft text and the page unchanged until the manager chooses Discard changes, and closing the tab is warned about exactly while the draft has edits. Back and Forward are covered for browsers with the Navigation API (modelled, jsdom has none); the others show a notice instead.
- Root cause: unsaved-changes-unguarded
- Test: `src/features/factory-automations/automation-draft-navigation.invariants.test.tsx`, “leaving the automation editor in the same tab > by a link, the workspace menu, Back or Forward keeps an edited draft and its page until the manager discards it”
  - With the bug back: `Counterexample: ["a",[{"by":"link","to":"/w/example/settings"}],{"by":"history","to":"back","cancelable":false}]`
- Test: `src/features/factory-automations/automation-draft-navigation.invariants.test.tsx`, “leaving the automation editor in the same tab > by closing or reloading the tab is warned about exactly while the draft has edits”
  - With the bug back: `Counterexample: [true,{"by":"history","to":"back","cancelable":false}]`

### ff0c2ff4-4: Schedule dry run implied the sample time matched the cron

- Fix: [`ff0c2ff4`](https://github.com/anantjain-xyz/wallie-dev/commit/ff0c2ff4c58bbbe9340a8c7138e4be0b59e8a853) ([#824](https://github.com/anantjain-xyz/wallie-dev/pull/824))
- Invariant: For every dry run answer to a schedule sample, the result says only whether the target is eligible and never speaks of a match; for pull request and issue samples it says whether the event matches.
- Root cause: misleading-result-label
- Test: `src/features/factory-automations/automation-dry-run-panel.invariants.test.tsx`, “reports only target eligibility for a schedule sample, and a match or mismatch for other events”
  - With the bug back: `Counterexample: ["schedule",false,{"status":"eligible","agentName":"Release reviewer","workflowName":null,"executionPolicyRevisionId":"65900000-0000-4000-8000-000000000005"}]`
