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

### 0c6842dd-1: Direct GitHub requests lacked User-Agent on Cloudflare

- Fix: [`0c6842dd`](https://github.com/anantjain-xyz/wallie-dev/commit/0c6842dd9d5bf4076c8448e21dde4e0dc284bbe7) ([#607](https://github.com/anantjain-xyz/wallie-dev/pull/607))
- Invariant: In every src or cloudflare file that names api.github.com, every object literal with an Accept or Authorization header sends a literal nonempty User-Agent unless its Accept is a literal type of another service, except in five listed files: two that violate it on workerd, two that run only on Node, and one that sends no credentials or GitHub headers.
- Root cause: runtime-default-assumed
- Test: `src/features/github/user-agent.invariants.test.ts`, “sends a nonempty User-Agent in every header object built for api.github.com, except in the files listed as uncovered”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: The scan enumerates all header objects and fails on any caller file it cannot classify. The two violating files are live bugs, listed under elsewhere, so the test names them instead of claiming them. source-pull-request.ts, the sixth file the fix changed, was removed in e56fbc8b0 (#1139).

### 0eaf88fc-1: Every visible session link auto-prefetched its full detail page

- Fix: [`0eaf88fc`](https://github.com/anantjain-xyz/wallie-dev/commit/0eaf88fc0bcb88f595f1b0b078f5c6f6489b2e48) ([#240](https://github.com/anantjain-xyz/wallie-dev/pull/240))
- Invariant: For every set of Board cards, List rows or bare detail links and every sequence of focus, mouse, pen and touch gestures within 15 seconds, detail pages are requested once for each distinct session that was focused or hovered with a mouse or pen, and never for any other session.
- Root cause: unbounded-fanout
- Test: `src/features/sessions/components/session-detail-link.invariants.test.tsx`, “session detail prefetching > requests one detail page per session the reader hovers or focuses within 15 seconds on the Board, on the List and in a bare link, and none for the rest”
  - With the bug back: `Counterexample: [1,[]]`
- Note: The time bound is part of the invariant since 7580ee7b: a repeated hover after 15 seconds requests again on purpose.

### 1673699c-1: Selecting a stage scrolled the whole page

- Fix: [`1673699c`](https://github.com/anantjain-xyz/wallie-dev/commit/1673699c4b2e773e9dd2c27d6f665b2961fa1e1f) ([#262](https://github.com/anantjain-xyz/wallie-dev/pull/262))
- Invariant: For every rail width, set of stage widths and sequence of selections, selecting a stage scrolls only the rail and leaves the stage centred unless the rail is already at the end that would correct it.
- Root cause: scroll-ancestor-leak
- Test: `src/features/sessions/detail/stage-timeline.invariants.test.tsx`, “stage timeline chip invariants > centres the selected stage as far as the rail can scroll and never moves another scroller”
  - With the bug back: `Counterexample: [100,[44],[0]]`

### 1673699c-4: Form errors were not announced with their fields

- Fix: [`1673699c`](https://github.com/anantjain-xyz/wallie-dev/commit/1673699c4b2e773e9dd2c27d6f665b2961fa1e1f) ([#262](https://github.com/anantjain-xyz/wallie-dev/pull/262))
- Invariant: For every form error shown in the New session dialog, the prompt and the Linear field name it in aria-describedby, the Linear error is described on the Linear field and sits in a live region, and every aria-describedby id resolves; for every rejected or empty title on the session page, the title field names the error alert.
- Root cause: unlinked-error-message
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > names every visible form error in the description of the prompt and Linear fields, and announces the Linear error”
  - With the bug back: `Counterexample: [[],"https://linear.app/acme/issue/WAL-1/aaa","https://example.com/acme/issue/WAL-1/aaa"]`
- Test: `src/features/sessions/detail/session-detail-page-client.invariants.test.tsx`, “session page > names every title error, whether the title is empty or refused, in the description of the title field and announces it”
  - With the bug back: `Counterexample: [[],"aaa"]`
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

### 191fa434-1: Opening an action menu makes the page inert

- Fix: [`191fa434`](https://github.com/anantjain-xyz/wallie-dev/commit/191fa434be14f147f59f14dd86bcd7e952b805c0) ([#387](https://github.com/anantjain-xyz/wallie-dev/pull/387))
- Invariant: For every action menu and every page around it, opening the menu leaves each previously exposed element free of aria-hidden and inert, and the page scrollable.
- Root cause: modal-overlay-for-nonmodal-control
- Test: `src/components/ui/action-menu.invariants.test.tsx`, “ActionMenu invariants > leaves every element of the page exposed and scrollable while any action menu is open”
  - With the bug back: `Counterexample: [[],"popover","Enter",{"after":0,"before":0,"depth":0}]`

### 23ac211f-4: Long stage names overflowed the stage timeline

- Fix: [`23ac211f`](https://github.com/anantjain-xyz/wallie-dev/commit/23ac211fea42e0292f8531710b0394358ca59e9a) ([#285](https://github.com/anantjain-xyz/wallie-dev/pull/285))
- Invariant: For every stage name, archived state and tested width, the stage chip has a maximum width under 20rem and its label may break anywhere.
- Root cause: unbounded-text-overflow
- Test: `src/features/sessions/detail/stage-timeline.invariants.test.tsx`, “stage timeline chip invariants > bounds every stage chip's width and lets its name break anywhere, however long the name”
  - With the bug back: `Counterexample: [[" "],false,20]`

### 259681fe-1: Submitting with Enter skipped Linear URL validation

- Fix: [`259681fe`](https://github.com/anantjain-xyz/wallie-dev/commit/259681fe0adf962b5f3b9094a3d8c969f196b3a2) ([#239](https://github.com/anantjain-xyz/wallie-dev/pull/239))
- Invariant: For every prompt, every sequence of values typed in the Linear field, blurred or not, and every way of submitting (Ctrl+Enter, Meta+Enter, Start session, form submit), a create request is sent iff the prompt or the current Linear value is non-blank and that value is blank or a Linear issue link.
- Root cause: stale-validation-state
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > sends a request, by shortcut, button or form submit, exactly when it has a prompt or a Linear issue link and the Linear field, blurred or not, holds nothing but an issue link”
  - With the bug back: `Counterexample: [[],{"blur":false,"link":{"ok":false,"value":"https://linear.app/acme/project/aaa"},"submit":"button","text":""},"aaa","aaa","","https://linear.app/acme/issue/WAL-1/aaa"]`

### 2d983439-1: Publication token request threw on Cloudflare before it was sent

- Fix: [`2d983439`](https://github.com/anantjain-xyz/wallie-dev/commit/2d983439874ab461159d25a21ff603deca50b069) ([#1035](https://github.com/anantjain-xyz/wallie-dev/pull/1035))
- Invariant: On workerd, for every purpose, every generated body token and every status from 200 to 599 that can carry a body, with or without a signal, exactly one fetch is made for the token, unfollowed when a signal is given, and a token is returned only for a 2xx response that has a nonempty one.
- Root cause: runtime-unsupported-api-option
- Test: `cloudflare/tests/github-token.invariants.test.ts`, “sends every token request on workerd and returns a token only for a success response that has one”
  - With the bug back: `Counterexample: [200,"_",true,"checkout"]`
- Note: Runs in the workerd pool, where building the Request rejects redirect: "error" as in production.

### 31ef8d1e-1: New session dialog actions scrolled out of view

- Fix: [`31ef8d1e`](https://github.com/anantjain-xyz/wallie-dev/commit/31ef8d1eb961ca3f2e87f9a5007c949895a541b3) ([#613](https://github.com/anantjain-xyz/wallie-dev/pull/613))
- Invariant: For every shape of session options, at a phone and a desktop width, every field of the New session dialog is inside a scrolling box, and Discard draft, Close and Start session are either outside all scrolling boxes or, on phones, pinned with position: sticky to the bottom of the only one.
- Root cause: action-in-scroll-container
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > scrolls its fields and keeps the Discard, Close and Start actions outside every scrolling box, or on phones pinned to the bottom of one”
  - With the bug back: `Counterexample: [{"canAutoApprovePlanStage":false,"canDraftSpecification":false,"linearIssueLinking":false,"repositories":1,"stages":1},"aaa"]`
- Note: The claim is limited to the New session dialog, the only one the fix changed. The entry said the footer is outside the scroller; on phones the sheet body added later scrolls too and the footer is sticky in it, so the invariant says that. Overflow and position come from the compiled stylesheet, pixel visibility needs a browser.

### 31ef8d1e-2: Select list placed outside its scroll boundary

- Fix: [`31ef8d1e`](https://github.com/anantjain-xyz/wallie-dev/commit/31ef8d1eb961ca3f2e87f9a5007c949895a541b3) ([#613](https://github.com/anantjain-xyz/wallie-dev/pull/613))
- Invariant: For every trigger position, scroll boundary and visual viewport, the top and bottom of the select list stay inside the intersection of the boundary and the visual viewport.
- Root cause: wrong-viewport-reference
- Test: `src/components/ui/select-popup.invariants.test.tsx`, “SelectPopup invariants > keeps its top and bottom inside its scroll boundary and the visual viewport for every trigger position”
  - With the bug back: `Counterexample: [{"align":"end","border":{"bottom":0,"left":0,"right":0,"top":0},"bounds":{"bottom":182,"left":0,"right":270,"top":22},"listHeight":40,"scroll":{"left":0,"top":0},"trigger":{"bottom":137,"left":8,"right"…`
- Note: Block axis only: the inline axis breaks the same rule on main (see elsewhere).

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

### 4245e123-1: Closing the New session dialog erases the draft

- Fix: [`4245e123`](https://github.com/anantjain-xyz/wallie-dev/commit/4245e12366f9e499f015b4602bf569de9797644e) ([#410](https://github.com/anantjain-xyz/wallie-dev/pull/410))
- Invariant: For every sequence of edits to the prompt, Linear link, repository, Plan auto-approval and images, and every close by Escape or Close, reopening the dialog for the same viewer and workspace shows the same draft, and after Discard draft it shows an empty one; the shell header keeps the prompt the same way.
- Root cause: state-lost-on-unmount
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > shows the same prompt, Linear link, repository, Plan auto-approval and images after every Escape or Close, until the draft is discarded”
  - With the bug back: `Counterexample: [[],"aaa"]`
- Test: `src/components/app-shell/shell-header.invariants.test.tsx`, “New session in the application shell > shows the prompt as it was left every time the dialog is reopened from the header”
  - With the bug back: `Counterexample: [[{"canManage":true,"id":"factory-0","isDefault":true,"name":"aaaa","status":"active"},{"canManage":true,"id":"factory-1","isDefault":false,"name":"aaab","status":"active"}],() => Promise.reject(new Type…`
- Note: The shell half, which must keep the dialog mounted, is tested in src/components/app-shell/shell-header.invariants.test.tsx ("New session in the application shell > shows the prompt as it was left every time the dialog is reopened from the header") for the prompt. Submits are not part of the generated visits.

### 4245e123-2: An image upload that finishes after the dialog closes is orphaned

- Fix: [`4245e123`](https://github.com/anantjain-xyz/wallie-dev/commit/4245e12366f9e499f015b4602bf569de9797644e) ([#410](https://github.com/anantjain-xyz/wallie-dev/pull/410))
- Invariant: For every set of up to five uploads, each finishing before or after the composer is torn down (unmount, other workspace, other account) without a submit, in any order, every upload that succeeds is deleted exactly once in its own workspace and failed ones are not.
- Root cause: late-completion-after-dispose
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > deletes every image upload that finishes, before or after the composer is torn down without a submit, exactly once”
  - With the bug back: `Counterexample: [[],"unmount",Stream(831930531…)]`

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

### 479a439d-1: Mobile Board dropped the stage the user picked when it had no cards

- Fix: [`479a439d`](https://github.com/anantjain-xyz/wallie-dev/commit/479a439d18eb4d720e0cff75f1d4cdc7a9dbaa3d) ([#869](https://github.com/anantjain-xyz/wallie-dev/pull/869))
- Invariant: For every sequence of filtered refreshes that keep the stage, the stage a person picked by click or keyboard stays selected, whatever its session count.
- Root cause: user-selection-overridden-on-refresh
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > keeps the stage a person picked through every filtered refresh, whatever its session count”
  - With the bug back: `Counterexample: [2,0,false,[[0,0,0,0],[0,2,0,0]]]`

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

### 4fb8bc38-2: Realtime pull request refresh on the board shows pull requests from another factory repository

- Fix: [`4fb8bc38`](https://github.com/anantjain-xyz/wallie-dev/commit/4fb8bc38bce415a5581766073f94b8a60585eca5) ([#660](https://github.com/anantjain-xyz/wallie-dev/pull/660))
- Invariant: For every session_pull_requests row, the realtime refresh keeps it on the card exactly when it has no repository or its repository is visible and belongs to the session's factory.
- Root cause: client-refresh-diverges-from-server-filter
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > keeps a live pull request on a card exactly when it has no repository or its repository belongs to the session's factory”
  - With the bug back: `Counterexample: ["factory-1",["hidden","none"]]`

### 50b65470-9: GitHub panel reported success for a missing install URL or suspended install

- Fix: [`50b65470`](https://github.com/anantjain-xyz/wallie-dev/commit/50b654709f47f7a408e8dd50fe1a4e4a8e4b694b) ([#929](https://github.com/anantjain-xyz/wallie-dev/pull/929))
- Invariant: For every install response the panel shows an error exactly when the response is refused or its installUrl is missing, null or empty; for every refresh response it says 'Repositories refreshed' exactly when the response succeeds and the returned installation is not suspended.
- Root cause: unvalidated-write-receipt
- Test: `src/features/github/github-connection-panel.invariants.test.tsx`, “shows an error for every install response that is refused or has no install URL, and none otherwise”
  - With the bug back: `Counterexample: [{},200,"onboarding"]`
- Test: `src/features/github/github-connection-panel.invariants.test.tsx`, “says repositories were refreshed exactly when the refresh succeeds and the installation it returns is not suspended”
  - With the bug back: `Counterexample: [false,true,200,"onboarding"]`
- Note: Bodies, status codes and both page variants are generated and driven through the rendered panel.

### 524638b3-1: Cached PR diff shown after the reviewed revision changed

- Fix: [`524638b3`](https://github.com/anantjain-xyz/wallie-dev/commit/524638b3ac2c6da4a796e26403a1a0ea02ae1a1c) ([#599](https://github.com/anantjain-xyz/wallie-dev/pull/599))
- Invariant: For every sequence of (session, PR, head, base) changes, a diff loaded for one tuple is never shown for another, and any shown diff whose head or base differs from the verified one is flagged.
- Root cause: stale-cache-key
- Test: `src/features/sessions/detail/session-review-diff.invariants.test.tsx`, “code changes in the delivery panel > drops a loaded diff when the session, pull request, head or base changes, and flags a diff of any other head or base”
  - With the bug back: `Counterexample: [{"base":"a","head":"a","pr":1,"session":1},[{"change":{"base":"b"},"served":{"base":"a","head":"a"}},{"change":{"base":"a"},"served":{"base":"a","head":"a"}}]]`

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

### 57ca27dd-4: Two routing targets had the same label in the new session dialog

- Fix: [`57ca27dd`](https://github.com/anantjain-xyz/wallie-dev/commit/57ca27ddab58ebf9ba196ea71daceeae57338492) ([#1022](https://github.com/anantjain-xyz/wallie-dev/pull/1022))
- Invariant: For every set of routing targets that share role, model, harness and runtime and whose definition revisions differ in their first eight characters, the routing override picker lists as many different names as options, stage scoped or not.
- Root cause: ambiguous-option-label
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > gives routing override choices different names whenever the first eight characters of their definition revisions differ”
  - With the bug back: `Counterexample: [{"harness":"codex","modelKey":"openai/gpt-5.5","target":"primary","workerRuntime":"node"},["00000000-0000-1000-8000-000000000000","00000001-0000-1000-8000-000000000000"],false]`
- Note: Revisions are shown by their first eight characters, so two that share those still look the same; the invariant excludes that (random UUIDs collide with odds of about one in four billion).

### 598e6b58-1: A rejected stage read "Waiting for a run"

- Fix: [`598e6b58`](https://github.com/anantjain-xyz/wallie-dev/commit/598e6b5886c3745c65f8f9fec8066566cb572996) ([#1056](https://github.com/anantjain-xyz/wallie-dev/pull/1056))
- Invariant: For every phase, archived flag, run and recorded failure, the current stage reads Changes requested exactly when it is rejected in an unarchived session with no active, failed or stopped run, and no other stage ever does.
- Root cause: message-ignores-actual-state
- Test: `src/features/sessions/detail/stage-timeline.invariants.test.tsx`, “stage timeline status invariants > says Changes requested exactly when the current stage is rejected with no active, failed or stopped run”
  - With the bug back: `AssertionError: {"archived":false,"failureRecorded":false,"phaseStatus":"rejected","run":null}: expected false to be true // Object.is equality`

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

### 64bb3455-1: Sandboxes received installation-wide GitHub tokens

- Fix: [`64bb3455`](https://github.com/anantjain-xyz/wallie-dev/commit/64bb345533e5fe063364812057160e004c2cf55d) ([#554](https://github.com/anantjain-xyz/wallie-dev/pull/554))
- Invariant: For every purpose and repository, mintSandboxRepositoryToken asks for exactly that repository and an explicit permission set, and every access-token request written in src and cloudflare names one repository and permissions. Tokens Octokit mints inside getInstallationOctokit, used only by server code, are not covered.
- Root cause: over-broad-credential-scope
- Test: `src/features/github/sandbox-token.invariants.test.ts`, “installation tokens name one repository and their permissions > asks GitHub for exactly the named repository and an explicit permission set, for every purpose”
  - With the bug back: `Counterexample: [{"installationId":1,"owner":"a","repository":"_","repositoryId":undefined,"signalled":false}]`
- Test: `src/features/github/sandbox-token.invariants.test.ts`, “installation tokens name one repository and their permissions > names one repository and permissions at every access-token request in src and cloudflare”
  - With the bug back: `AssertionError: expected [ 'src/lib/pipeline/processor.ts' ] to deeply equal []`
- Note: Requests are generated for every purpose, and all request sites are enumerated from source; a site that cannot be classified fails.

### 68c67523-3: A later claim failure discarded saved GitHub verification results

- Fix: [`68c67523`](https://github.com/anantjain-xyz/wallie-dev/commit/68c67523f03c8ffa9fcaa6853c290ed8fd2bbb35) ([#814](https://github.com/anantjain-xyz/wallie-dev/pull/814))
- Invariant: For every sequence of claim, provider and completion outcomes in a workspace batch, the returned counts equal the claims made and the results saved, incomplete is set exactly when a claim or completion failed after the first claim, and the call throws only when nothing was claimed.
- Root cause: partial-progress-discarded
- Test: `src/features/github/pr-verification-service.invariants.test.ts`, “returns the counts already saved, marked incomplete, wherever a workspace batch fails after its first claim”
  - With the bug back: `Counterexample: [[{"claim":"claimed","collected":false,"finish":"accepted"},{"claim":"claim fails","collected":false,"finish":"accepted"},{"claim":"claimed","collected":false,"finish":"rejected"}]]`
- Note: Three-step batches are generated and counted by an independent fake of the RPCs.

### 6d759b39-1: Opening any select or dropdown hides the whole page

- Fix: [`6d759b39`](https://github.com/anantjain-xyz/wallie-dev/commit/6d759b3903bda6a0488ea0f8b1a703c886588d77) ([#393](https://github.com/anantjain-xyz/wallie-dev/pull/393))
- Invariant: For every Select and DropdownMenu, whatever its options and the page around it, opening it leaves each previously exposed element free of aria-hidden and inert, and the page scrollable.
- Root cause: modal-overlay-for-nonmodal-control
- Test: `src/components/ui/dropdown-menu.invariants.test.tsx`, “DropdownMenu invariants > leaves every element of the page exposed and scrollable while any dropdown menu is open”
  - With the bug back: `Counterexample: [[],"popover",{"after":0,"before":0,"depth":0}]`
- Test: `src/components/ui/select.invariants.test.tsx`, “Select invariants > leaves every element of the page exposed and scrollable while any select is open”
  - With the bug back: `Counterexample: ["field",[{"disabled":false,"label":"Alpha 0","value":"option-0"}],{"after":0,"before":0,"depth":0}]`

### 7580ee7b-1: Session detail first painted a prefetch up to five minutes old

- Fix: [`7580ee7b`](https://github.com/anantjain-xyz/wallie-dev/commit/7580ee7b65d3a5531e1d29f08783093c9cc4c308) ([#1099](https://github.com/anantjain-xyz/wallie-dev/pull/1099))
- Invariant: For every sequence of hovers, focuses, waits, session changes and clicks on a detail link, a click after intent opens a page the router has cached only if that page was requested at most 15 seconds earlier for the session version the link now shows.
- Root cause: stale-prefetch-reused
- Test: `src/features/sessions/components/session-detail-link.invariants.test.tsx`, “session detail prefetching > opens a prefetched page only when it was requested at most 15 seconds ago for the session's current version”
  - With the bug back: `Counterexample: [[],15001,false]`
- Note: The router cache is modelled as: one address keeps its page for five minutes and repeated prefetches of it are ignored meanwhile. The version half holds for links that pass a version; links without one are covered by age alone.

### 7580ee7b-3: Approve and Request changes moved while review status loaded

- Fix: [`7580ee7b`](https://github.com/anantjain-xyz/wallie-dev/commit/7580ee7b65d3a5531e1d29f08783093c9cc4c308) ([#1099](https://github.com/anantjain-xyz/wallie-dev/pull/1099))
- Invariant: For every combination of unverified artifact and unloaded review comments, the decision bar shows the same visible rows as once loaded with no notice, and the delivery panel renders nothing while loading with no evidence known.
- Root cause: transient-row-causes-layout-shift
- Test: `src/features/sessions/detail/session-review-bar.invariants.test.tsx`, “review decision layout > shows the same rows around the decisions while the artifact or its comments load as once they have loaded”
  - With the bug back: `AssertionError: {"artifact":null,"canApprove":true,"review":null}: expected [ [ …(2) ], …(1) ] to deeply equal [ …(2) ]`
- Test: `src/features/sessions/detail/session-review-evidence.notices.invariants.test.tsx`, “delivery readiness notices > takes no space until delivery evidence is known, so a stage without any looks the same loading and loaded”
  - With the bug back: `AssertionError: expected '<section aria-label="Delivery readine…' to be '' // Object.is equality`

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

### 77aba72d-2: Pipeline cards showed a raw Linear UUID as the issue label

- Fix: [`77aba72d`](https://github.com/anantjain-xyz/wallie-dev/commit/77aba72d4d0767ea8264d78f138f30e8099d8247) ([#827](https://github.com/anantjain-xyz/wallie-dev/pull/827))
- Invariant: For every linked session, with or without an issue URL, no text, aria-label or title on its board card shows a Linear issue UUID, and a real issue key is shown.
- Root cause: raw-id-as-label
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > never shows a Linear UUID on a card, with or without a link, and always shows a real issue key”
  - With the bug back: `Counterexample: [[{"id":"00000000-0000-1000-8000-000000000000","isKey":false}],false]`

### 78bcf25a-1: GitHub connect failures were swallowed: no reason shown and nothing logged

- Fix: [`78bcf25a`](https://github.com/anantjain-xyz/wallie-dev/commit/78bcf25a585b3f13763fc49114c838b57feef3e6) ([#1245](https://github.com/anantjain-xyz/wallie-dev/pull/1245))
- Invariant: For every generated failure after the callback has accepted the state (denied, code exchange, user, installation list, ownership rule, membership, storing the installation), exactly one log entry is written, the log and the redirect carry the code of that cause (none and 'unknown' when it has no code), and no provider text, OAuth code or token reaches either.
- Root cause: error-swallowed
- Test: `src/app/api/github/connect-flow.invariants.test.ts`, “a GitHub callback that fails > logs once and redirects with the code of the actual cause, or none when it has no code, and leaks no provider text, code or token”
  - With the bug back: `Counterexample: [["install",{"reason":null,"upsertError":new Error("SECRET-provider-text")}]]`
- Note: Real callback, OAuth, state and redirect code; only fetch, the database, access and the installation writer are faked. Failure copy for every reason is enforced by a Record type and read by the 903492b8-2 test.

### 7bad3bff-3: Back links were too small to tap

- Fix: [`7bad3bff`](https://github.com/anantjain-xyz/wallie-dev/commit/7bad3bff19deafa465b208b3599c3c7aaf2a4305) ([#1067](https://github.com/anantjain-xyz/wallie-dev/pull/1067))
- Invariant: For every class a caller passes to BackLink and every screen width, the area a coarse pointer can hit is at least 44px tall.
- Root cause: touch-target-too-small
- Test: `src/components/ui/back-link.invariants.test.tsx`, “BackLink invariants > is at least 44px tall to a coarse pointer for every class a caller adds and every screen”
  - With the bug back: `Counterexample: [[],"",20]`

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

### 82a9bef3-1: The mobile pipeline loses most of the screen to fixed controls

- Fix: [`82a9bef3`](https://github.com/anantjain-xyz/wallie-dev/commit/82a9bef3ec4a2390df4440292da63bef158d486e) ([#437](https://github.com/anantjain-xyz/wallie-dev/pull/437))
- Invariant: On every screen narrower than 48rem or shorter than 32rem, the compiled styles of the stage board page and its skeleton let the document scroll the full board (no inner scroll area, no fixed height), and on every screen the skeleton's page, controls area, stage tab area, scroll area, grid and lanes have the loaded stage board's styles.
- Root cause: responsive-breakpoint-missing
- Test: `src/features/pipeline/layout.invariants.test.tsx`, “pipeline layout invariants > lets the document scroll the full stage board, in the page and its skeleton, on screens narrower than 48rem or shorter than 32rem”
  - With the bug back: `Counterexample: [{"factorySelector":false,"sessions":[1]},[{"chrome":[6,2],"content":1,"insets":[0,0],"size":{"height":20,"width":20}},{"chrome":[6,2],"content":1,"insets":[0,0],"size":{"height":20,"width":48}},{"chrome…`
- Test: `src/features/pipeline/layout.invariants.test.tsx`, “pipeline layout invariants > gives the skeleton's page, controls area, stage tab area, scroll area, grid and lanes the same styles as the loaded stage board on every screen”
  - With the bug back: `Counterexample: [{"factorySelector":false,"sessions":[1]},[{"chrome":[6,2],"content":1,"insets":[0,0],"size":{"height":20,"width":48}},{"chrome":[6,2],"content":1,"insets":[0,0],"size":{"height":20,"width":48}},{"chrome…`
- Note: jsdom has no layout engine: the test compiles the real globals.css with Tailwind and evaluates its media queries for generated screens.

### 82b44b53-1: Page headers had an empty row on phones

- Fix: [`82b44b53`](https://github.com/anantjain-xyz/wallie-dev/commit/82b44b535938ec7b8c994a5d6eda25a290991ead) ([#1049](https://github.com/anantjain-xyz/wallie-dev/pull/1049))
- Invariant: For every combination of title, description and eyebrow on every phone width, an actions slot with nothing visible adds no row to the header.
- Root cause: empty-slot-takes-space
- Test: `src/components/ui/page-shell.invariants.test.tsx`, “PageHeader invariants > adds no row on phones for an actions slot with nothing visible, whatever the other slots hold”
  - With the bug back: `Counterexample: [{"description":null,"eyebrow":null,"title":1},{"actionsRightOnDesktop":true,"titleAsChild":false},20]`

### 8362fdb0-1: The worker crashed at startup on an ESM-only import

- Fix: [`8362fdb0`](https://github.com/anantjain-xyz/wallie-dev/commit/8362fdb0866af63749689933e2b3b56cdb5e71d1) ([#563](https://github.com/anantjain-xyz/wallie-dev/pull/563))
- Invariant: For every module the worker loads at startup, every statically imported package resolves through a CommonJS require.
- Root cause: esm-only-static-import
- Test: `src/worker/static-imports.invariants.test.ts`, “imports statically, in every module the worker loads at startup, only packages its CommonJS loader can resolve”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: Same property as c4dcb1dd-2; each fix has its own mutation.

### 864994ac-1: Unknown status rendered an empty label

- Fix: [`864994ac`](https://github.com/anantjain-xyz/wallie-dev/commit/864994acf5efd38e6cceae0625775df0eee1ee9d) ([#255](https://github.com/anantjain-xyz/wallie-dev/pull/255))
- Invariant: For every runtime value, known status or not, the status resolver returns a non-empty label and description and a tone from the grammar, and Status renders visible text.
- Root cause: unhandled-enum-value
- Test: `src/components/ui/status.invariants.test.tsx`, “status grammar invariants > gives every runtime value, known or not, a readable label and a real tone”
  - With the bug back: `Counterexample: [""]`

### 8faa3de3-1: Escape on an open select closed the whole New session dialog

- Fix: [`8faa3de3`](https://github.com/anantjain-xyz/wallie-dev/commit/8faa3de3dd7e64e47c891bb1891f13a02a01e4fe) ([#1080](https://github.com/anantjain-xyz/wallie-dev/pull/1080))
- Invariant: For every combination of factory, repository, workflow and routing choices, pressing Escape while any one of these four selects of the New session dialog is open closes that select and leaves the dialog open.
- Root cause: nested-overlay-escape-not-contained
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > stays open when Escape closes any of its open selects: Factory, Repository, Workflow or Routing”
  - With the bug back: `Counterexample: [2,0,[]]`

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

### 9140d2c4-1: New session dialog collapsed while its options refreshed

- Fix: [`9140d2c4`](https://github.com/anantjain-xyz/wallie-dev/commit/9140d2c423a0b43e70d4b55de989c05c9de6ec70) ([#1198](https://github.com/anantjain-xyz/wallie-dev/pull/1198))
- Invariant: For every shape of session options without published workflows, the New session dialog shows the same fields, actions, headings and lists whether the options are fresh, refreshing or out of date after a failed refresh, and Start session is enabled only for fresh ones.
- Root cause: stale-conflated-with-missing
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > lays out the same fields, workflow choice aside, for fresh, refreshing and out-of-date options, and enables Start only for fresh ones”
  - With the bug back: `Counterexample: [{"canAutoApprovePlanStage":false,"canDraftSpecification":false,"linearIssueLinking":false,"repositories":1,"stages":1},null]`
- Note: The workflow choice is excluded because HEAD still violates the rule there (see elsewhere).

### 91622b9c-1: Archived-only workspace saw the first-run screen

- Fix: [`91622b9c`](https://github.com/anantjain-xyz/wallie-dev/commit/91622b9cc2818911c182d9e2ee9b73758be9fe92) ([#339](https://github.com/anantjain-xyz/wallie-dev/pull/339))
- Invariant: For every set of sessions, archived or not, the board snapshot reports hasAnySession exactly when the active factories in view hold a session; and a stage board that offers onboarding, holds no active session and has no filter applied shows the first-run state exactly when none was reported and none has been seen live.
- Root cause: empty-filter-treated-as-empty-set
- Test: `src/features/pipeline/data.invariants.test.ts`, “pipeline dashboard loader invariants > reports session history exactly when the active factories in view hold any session, archived ones included”
  - With the bug back: `Counterexample: [[{"archived":true,"factory":"factory-1","workspace":"workspace-a"}],{"factory-1":"active","factory-2":"active","factory-3":"active"},undefined]`
- Test: `src/features/pipeline/pipeline-page-client.invariants.test.tsx`, “pipeline page invariants > shows a stage board that offers onboarding in its first-run state exactly when no session, archived or seen live, ever existed”
  - With the bug back: `Counterexample: [false,true,[{"archive":true,"pick":0,"stage":0},{"archive":true,"pick":0,"stage":0}]]`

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

### ad78cc9e-1: Archived status badge text failed contrast

- Fix: [`ad78cc9e`](https://github.com/anantjain-xyz/wallie-dev/commit/ad78cc9e839949a8d3dff35b1e5ba363d2cb1274) ([#745](https://github.com/anantjain-xyz/wallie-dev/pull/745))
- Invariant: For every status value, theme, surface and density, the badge text keeps a contrast ratio of at least 4.5:1 against its background after opacity is applied.
- Root cause: opacity-reduces-contrast
- Test: `src/components/ui/status.invariants.test.tsx`, “status badge contrast > keeps every status readable at 4.5:1 in every theme, on every surface and at every density”
  - With the bug back: `AssertionError: expected [ …(18) ] to deeply equal []`

### b0f153d0-1: Compact issue and pull-request links were too small to tap

- Fix: [`b0f153d0`](https://github.com/anantjain-xyz/wallie-dev/commit/b0f153d0d2741986354b6d87d95193c91a9417ea) ([#748](https://github.com/anantjain-xyz/wallie-dev/pull/748))
- Invariant: For every Linear link, pull request set and compact/quiet combination, each link or button SessionConnections renders carries ui-touch-target and compiles, with the real stylesheet, to a height or minimum height of at least 24px.
- Root cause: undersized-touch-target
- Test: `src/features/sessions/components/session-connections.invariants.test.tsx`, “SessionConnections > gives every issue link, pull request link and link-issue button the touch-target class and at least 24px of height, compact or not”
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

### b5a67aa6-1: Header actions squeeze the title on phones

- Fix: [`b5a67aa6`](https://github.com/anantjain-xyz/wallie-dev/commit/b5a67aa6e3716e804c370b1ccb203accaacd18cb) ([#413](https://github.com/anantjain-xyz/wallie-dev/pull/413))
- Invariant: For every phone width and every width of the actions, the PageHeader title keeps at least 8rem of the row.
- Root cause: responsive-breakpoint-missing
- Test: `src/components/ui/page-shell.invariants.test.tsx`, “PageHeader invariants > never lets actions of any width squeeze the title below 8rem on phones”
  - With the bug back: `Counterexample: [{"description":null,"eyebrow":null,"title":30,"actions":9.3},{"actionsRightOnDesktop":true,"titleAsChild":false},20]`

### b87bb1d1-1: Route progress never finishes on pages with an active run

- Fix: [`b87bb1d1`](https://github.com/anantjain-xyz/wallie-dev/commit/b87bb1d14c93c762c58ed988225fc667a539336e) ([#429](https://github.com/anantjain-xyz/wallie-dev/pull/429))
- Invariant: For every mix of busy status regions, a page with a heading counts as usable unless a route skeleton is mounted; no loading.tsx counts as usable on its own, and none does beside a heading except the seven unmarked files listed under elsewhere.
- Root cause: overbroad-selector
- Test: `src/components/ui/route-progress.invariants.test.tsx`, “route progress invariants > counts a page as usable for every mix of busy regions unless one is a route skeleton”
  - With the bug back: `Counterexample: [[{"busy":false,"marker":true,"role":"status"}]]`
- Test: `src/app/loading.invariants.test.tsx`, “route loading files > never count as loaded content on their own, nor beside a heading unless listed as unmarked”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: A second test, src/app/loading.invariants.test.tsx, renders every loading.tsx with and without a heading and is proven against each of the four skeletons the fix marked.

### c3dc1f27-4: Approve stayed enabled for an unverified artifact and showed the wrong blocker

- Fix: [`c3dc1f27`](https://github.com/anantjain-xyz/wallie-dev/commit/c3dc1f27032175e0634365af40e519fecbdc6089) ([#873](https://github.com/anantjain-xyz/wallie-dev/pull/873))
- Invariant: For every combination of verified artifact, running action, blocking count and delivery state, Request changes is enabled only for a verified artifact with no action running, Approve additionally only when the loaded review has no blocker, and the blocker named is the first one that is not the artifact's own feedback.
- Root cause: missing-disabled-guard
- Test: `src/features/sessions/detail/session-review-bar.invariants.test.tsx`, “review decision availability > enables a decision only for a verified artifact with no action running, and Approve only once a loaded review has no blocker”
  - With the bug back: `Counterexample: [false,null,{"blockingCount":0,"delivery":null}]`
- Test: `src/features/sessions/detail/session-review-bar.invariants.test.tsx`, “review decision availability > names the first delivery blocker that is not the artifact's own blocking feedback”
  - With the bug back: `Counterexample: [["artifact_blocking_feedback_open","github_pr_draft"],"blocked"]`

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

### c982dac1-1: Sticky decision bar painted over the sticky shell header

- Fix: [`c982dac1`](https://github.com/anantjain-xyz/wallie-dev/commit/c982dac197d8c455b39e96422eb76f6096fbf16d) ([#1055](https://github.com/anantjain-xyz/wallie-dev/pull/1055))
- Invariant: Every z-index declared in a CSS module under src is strictly lower than the sticky shell header's, except the below-64rem comments sheet and its selection action.
- Root cause: z-index-layer-collision
- Test: `src/features/sessions/detail/session-review-layout.invariants.test.tsx`, “session review layout > stacks every positioned rule of a CSS module below the sticky shell header, apart from the comments sheet”
  - With the bug back: `AssertionError: expected [ { …(3) } ] to deeply equal []`
- Note: The comments sheet (z-index 30/31) covers the page on purpose below 64rem and is listed as an exception with a reason.

### cae60c58-1: Buttons used a CSS class that does not exist

- Fix: [`cae60c58`](https://github.com/anantjain-xyz/wallie-dev/commit/cae60c58f9affffecea9a3fb68ab88a05684c6fe) ([#1115](https://github.com/anantjain-xyz/wallie-dev/pull/1115))
- Invariant: Every ui-\* class name written in a string or template of a non-test source file under src is defined by a selector in some src stylesheet, except the four names the test lists with a reason (a module path, two unstyled hooks and a composed toast prefix).
- Root cause: undefined-css-class
- Test: `src/app/globals.ui-classes.invariants.test.ts`, “ui-_ classes > defines in a stylesheet every ui-_ class a component names, apart from the listed unstyled names”
  - With the bug back: `AssertionError: expected [ [ 'ui-button-secondary', …(1) ] ] to deeply equal []`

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

### d5ba6e1f-6: Losing workspace access looked like an empty board

- Fix: [`d5ba6e1f`](https://github.com/anantjain-xyz/wallie-dev/commit/d5ba6e1fac0028daef65f150310aca05f89b48fd) ([#559](https://github.com/anantjain-xyz/wallie-dev/pull/559))
- Invariant: For every answer of the dashboard RPC, the board snapshot and the lane page reject with PipelineWorkspaceUnavailableError exactly when an answer is null; a non-null payload without lanes gives an empty board or a missing lane.
- Root cause: null-treated-as-empty
- Test: `src/features/pipeline/data.invariants.test.ts`, “pipeline dashboard loader invariants > rejects a board snapshot as workspace unavailable whenever the RPC answers null for any factory, and only then”
  - With the bug back: `Counterexample: [[null,{"lanes":[{"cards":[],"cursor":null,"description":"","id":"stage-of-pipeline","name":"Plan","pipeline":{"id":"pipeline","isDefault":true,"name":"Default"},"position":1,"slug":"plan","totalCount":0…`
- Test: `src/features/pipeline/data.invariants.test.ts`, “pipeline dashboard loader invariants > rejects a lane page as workspace unavailable whenever the RPC answers null, and only then”
  - With the bug back: `Counterexample: [null,[]]`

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

### dad890e4-1: Linear-only sessions were rejected for a missing prompt

- Fix: [`dad890e4`](https://github.com/anantjain-xyz/wallie-dev/commit/dad890e41ed85ecd7cf0d1b8784d35adc7139447) ([#323](https://github.com/anantjain-xyz/wallie-dev/pull/323))
- Invariant: For every prompt and Linear URL, the create payload passes content checks iff (the prompt is non-blank or a URL is present) and any non-blank URL is a linear.app issue link; the browser client sends a request iff the prompt or the URL is non-blank; and the New session dialog sends one, by any way of submitting, iff the prompt or the URL is non-blank and any URL is an issue link.
- Root cause: over-strict-validation
- Test: `src/features/sessions/create.invariants.test.ts`, “createSessionPayloadSchema > accepts a payload exactly when it has a prompt or a Linear issue link, and any link it has names a Linear issue”
  - With the bug back: `Counterexample: [{"filled":false,"value":undefined},undefined,undefined,"https://linear.app/acme/issue/Aa-1","https://linear.app/acme","00000000-0000-1000-8000-000000000000"]`
- Test: `src/features/sessions/client.invariants.test.ts`, “createSessionFromClient > sends a request exactly when the input has a non-blank prompt or a non-blank Linear link”
  - With the bug back: `Counterexample: [{"filled":true,"value":"!"},{"filled":false,"value":undefined},"!"]`
- Test: `src/features/sessions/create-session-dialog.invariants.test.tsx`, “New session dialog > sends a request, by shortcut, button or form submit, exactly when it has a prompt or a Linear issue link and the Linear field, blurred or not, holds nothing but an issue link”
  - With the bug back: `Counterexample: [[],{"blur":false,"link":{"ok":true,"value":"https://linear.app/acme/issue/WAL-1/aaa"},"submit":"button","text":""},"aaa","https://linear.app/acme/project/aaa","","https://linear.app/acme/issue/WAL-1/aaa…`
- Note: The entry said a non-blank prompt alone is enough; HEAD also rejects a non-blank URL that is not a Linear issue link even with a prompt, so the invariant was corrected. The browser client is tested in src/features/sessions/client.invariants.test.ts ("createSessionFromClient > sends a request exactly when the input has a non-blank prompt or a non-blank Linear link") and the dialog in src/features/sessions/create-session-dialog.invariants.test.tsx ("New session dialog > sends a request, by shortcut, button or form submit, exactly when it has a prompt or a Linear issue link and the Linear field, blurred or not, holds nothing but an issue link").

### dc6b4d72-1: Pull request state read from a table nothing wrote

- Fix: [`dc6b4d72`](https://github.com/anantjain-xyz/wallie-dev/commit/dc6b4d725a423d6307e179ede3b52a8f5543b455) ([#39](https://github.com/anantjain-xyz/wallie-dev/pull/39))
- Invariant: For every generated session pull request, the session list shows its number, URL, state and draft flag and the session page its number and URL, as Wallie's own publication (canonical pull requests) or the latest newer webhook (canonical, known number, or bound by branch) left them.
- Root cause: read-from-unwritten-source
- Test: `supabase/tests/session_pull_request_read_invariants.sql`, “the session list shows the number, URL, state and draft flag of every session's pull request as its publication or latest webhook left them”
  - With the bug back: `have: slot 1 round 0 shows nothing, not [{"d": false, "n": 501, "s": "open", "u": "https://github.com/read/app/pull/501"}] slot 3 round 0 shows nothing, not [{"d": false, "n": 503, "s": "open", "u": "https://github.com/…`
- Test: `supabase/tests/session_pull_request_read_invariants.sql`, “the session page shows the number and URL of every session's pull request as its publication or latest webhook left them”
  - With the bug back: `have: slot 1 round 0 shows nothing, not [{"n": 501, "u": "https://github.com/read/app/pull/501"}] slot 3 round 0 shows nothing, not [{"n": 503, "u": "https://github.com/read/app/pull/503"}]`
- Note: 18 sessions and five rounds of generated events run through the real publication and webhook RPCs and the RPCs both pages read. The reads and writes moved from TypeScript into these functions.

### dfe28aa0-1: Create-session dialog is painted under page rows

- Fix: [`dfe28aa0`](https://github.com/anantjain-xyz/wallie-dev/commit/dfe28aa059275bd26b84b12601f59d38bf35cb92) ([#157](https://github.com/anantjain-xyz/wallie-dev/pull/157))
- Invariant: For every modal dialog, wherever in the page or the app header it is opened, no ancestor of the dialog or its backdrop creates a stacking context.
- Root cause: stacking-context-trap
- Test: `src/components/ui/dialog.invariants.test.tsx`, “modal stacking invariants > paints above the page: no ancestor of an open dialog or its backdrop traps it in a layer”
  - With the bug back: `Counterexample: ["navigation",[]]`

### e1b040d8-3: Opening a select scrolls the page

- Fix: [`e1b040d8`](https://github.com/anantjain-xyz/wallie-dev/commit/e1b040d87b05b65f522155f12e2532baae05506b) ([#447](https://github.com/anantjain-xyz/wallie-dev/pull/447))
- Invariant: For every option list and key sequence, focusing the highlighted option of a Select never asks the browser to scroll the page.
- Root cause: focus-scroll-side-effect
- Test: `src/components/ui/select.invariants.test.tsx`, “Select invariants > never lets the browser scroll the page to an option, for every key sequence”
  - With the bug back: `Counterexample: ["field",[{"disabled":false,"label":"Alpha 0","value":"option-0"}],[]]`

### e369454f-1: Delivery readiness panel overlapped the decision rail

- Fix: [`e369454f`](https://github.com/anantjain-xyz/wallie-dev/commit/e369454fae451d5b296ee010dac775e9dac5ca31) ([#1123](https://github.com/anantjain-xyz/wallie-dev/pull/1123))
- Invariant: In every two-column state of the review workbench (decision, contents, drawer, comments and viewport combinations), the delivery panel occupies only column one and the rail spans both rows of column two; and the delivery panel's grid columns never depend on the viewport width.
- Root cause: grid-area-overlap
- Test: `src/features/sessions/detail/session-review-layout.invariants.test.tsx`, “session review layout > keeps the delivery panel in the first column and the rail beside every row, in every two-column state”
  - With the bug back: `AssertionError: {"commentsOpen":false,"decision":null,"toc":true,"height":20,"width":64}: expected { column: [ 1, 2 ], row: null } to deeply equal { column: [ 1, 1 ], row: null }`
- Test: `src/features/sessions/detail/session-review-evidence.notices.invariants.test.tsx`, “delivery readiness notices > lays out its columns by its own width, never by the viewport's”
  - With the bug back: `AssertionError: expected [ null, null, null, null, null, …(31) ] to deeply equal [ null, null, null, null, null, …(31) ]`
- Note: Evaluates the real stylesheet against the rendered workspace; measured pixels stay in e2e/session-review-layout.spec.ts. The fix's `grid-template-rows: auto 1fr` is not asserted: it only spreads spare height once the rail spans two rows, so its absence was not part of the overlap.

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

### eae689d7-1: PKCS#1 GitHub App keys failed on the Cloudflare worker

- Fix: [`eae689d7`](https://github.com/anantjain-xyz/wallie-dev/commit/eae689d792fad52b573c09537fd5b6da00cc06b0) ([#602](https://github.com/anantjain-xyz/wallie-dev/pull/602))
- Invariant: For every RSA key (512 to 2048 bits, exponent 3, 17 or 65537) whose newlines are stored literally, escaped, mixed or without the last one, normalizePrivateKey turns its PKCS#1 or PKCS#8 PEM into a PKCS#8 PEM of the same key that WebCrypto imports.
- Root cause: input-format-not-normalized
- Test: `src/features/github/config.invariants.test.ts`, “turns every RSA key, PKCS#1 or PKCS#8, into a PKCS#8 PEM of the same key that WebCrypto imports”
  - With the bug back: `Counterexample: [512,3,(pem) => pem.replace(/\n/g, "\\n")]`
- Note: Keys, sizes and newline styles are generated; the oracle is node:crypto's own export and WebCrypto's importer.

### eca37af3-3: A Board lane of an archived factory could still be paged

- Fix: [`eca37af3`](https://github.com/anantjain-xyz/wallie-dev/commit/eca37af3385d3caccf73fe3b8f5214a2ab437792) ([#922](https://github.com/anantjain-xyz/wallie-dev/pull/922))
- Invariant: For every request for a lane that its pipeline has, the loader returns a page exactly when the pipeline belongs to the workspace, its factory is active, and it is the requested factory if one is named.
- Root cause: missing-status-filter
- Test: `src/features/pipeline/data.invariants.test.ts`, “pipeline dashboard loader invariants > pages a lane only while the factory that owns its pipeline is active and in the requested scope”
  - With the bug back: `Counterexample: [[{"factory":"factory-3","workspace":"workspace-a"}],{"factory-1":"active","factory-2":"active","factory-3":"archived"},undefined,0]`

### eca37af3-5: Late Board search response resurrected or dropped factory groups

- Fix: [`eca37af3`](https://github.com/anantjain-xyz/wallie-dev/commit/eca37af3385d3caccf73fe3b8f5214a2ab437792) ([#922](https://github.com/anantjain-xyz/wallie-dev/pull/922))
- Invariant: For every interleaving of board and search reads, the All factories groups are the factories of the most recently issued read that has arrived (restricted to matches while a search is applied), and the match count sums only those groups.
- Root cause: out-of-order-response
- Test: `src/features/pipeline/pipeline-page-client.realtime.invariants.test.tsx`, “pipeline page realtime invariants > groups the All factories Board by the most recently issued factory list that has arrived, in whatever order board and search reads finish”
  - With the bug back: `Counterexample: [["factory-1"],["factory-2"],["factory-2"],[],false]`

### f25a4fd9-1: Early-release warning stayed after every blocker cleared

- Fix: [`f25a4fd9`](https://github.com/anantjain-xyz/wallie-dev/commit/f25a4fd90fba2fe3cbefaa2c39f15dcee6b33c47) ([#1120](https://github.com/anantjain-xyz/wallie-dev/pull/1120))
- Invariant: For every released hold with a recorded outcome, the early-review note shows unless at least one blocker was recorded, all are resolved and no repair was started.
- Root cause: snapshot-shown-as-current-state
- Test: `src/features/sessions/detail/session-review-evidence.notices.invariants.test.tsx`, “delivery readiness notices > drops the early-review note once every recorded item has cleared, unless a repair was started”
  - With the bug back: `Counterexample: [[{"class":"repairable","code":"github_required_check_failed","requirement":"check-0","resolved":true}],"not_waiting"]`

### f984b163-1: Board HTML exceeded its response-size budget on main

- Fix: [`f984b163`](https://github.com/anantjain-xyz/wallie-dev/commit/f984b1636a9fd2d075aea84f0ae67afb96277c8b) ([#1083](https://github.com/anantjain-xyz/wallie-dev/pull/1083))
- Invariant: For every session in every phase and latest-run status, the visible inline status pill of its Board card and List row spends at most 256 bytes on class names.
- Root cause: repeated-markup-exceeds-budget
- Test: `src/features/sessions/components/sessions-workbench.invariants.test.tsx`, “inline session status > costs every Board card and List row at most 256 bytes of class names, whatever the session's status”
  - With the bug back: `Counterexample: [[{"archivedAt":null,"createdAt":"2026-09-07T10:00:00Z","currentArtifactVersion":0,"currentStageId":"plan","currentStageName":"","currentStagePosition":0,"currentStageSlug":"plan","id":"00000000-0000-100…`
- Note: This bounds the repeated part that broke the budget. The 325,000-byte limit on the whole authenticated Board response needs a production build and the performance job, so it is not asserted here.

### fc095b40-1: Password managers offered to fill the workspace name and agent variable fields

- Fix: [`fc095b40`](https://github.com/anantjain-xyz/wallie-dev/commit/fc095b40bcc6ef8e22abcae4230d9265dce573ce) ([#1240](https://github.com/anantjain-xyz/wallie-dev/pull/1240))
- Invariant: For every state of the workspace creation form and the agent setup step, each text and number input that is not a credential turns autocomplete off and carries the ignore attribute of every supported password manager.
- Root cause: missing-autofill-opt-out
- Test: `src/components/ui/password-manager.invariants.test.tsx`, “password manager invariants > keeps autofill off every identifier field of workspace creation and agent setup, in every state”
  - With the bug back: `Counterexample: [{"address":null,"name":"a","surface":"create workspace"}]`
