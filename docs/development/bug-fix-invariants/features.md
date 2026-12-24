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

### 191fa434-1: Opening an action menu makes the page inert

- Fix: [`191fa434`](https://github.com/anantjain-xyz/wallie-dev/commit/191fa434be14f147f59f14dd86bcd7e952b805c0) ([#387](https://github.com/anantjain-xyz/wallie-dev/pull/387))
- Invariant: For every action menu and every page around it, opening the menu leaves each previously exposed element free of aria-hidden and inert, and the page scrollable.
- Root cause: modal-overlay-for-nonmodal-control
- Test: `src/components/ui/action-menu.invariants.test.tsx`, “ActionMenu invariants > leaves every element of the page exposed and scrollable while any action menu is open”
  - With the bug back: `Counterexample: [[],"popover","Enter",{"after":0,"before":0,"depth":0}]`

### 2d983439-1: Publication token request threw on Cloudflare before it was sent

- Fix: [`2d983439`](https://github.com/anantjain-xyz/wallie-dev/commit/2d983439874ab461159d25a21ff603deca50b069) ([#1035](https://github.com/anantjain-xyz/wallie-dev/pull/1035))
- Invariant: On workerd, for every purpose, every generated body token and every status from 200 to 599 that can carry a body, with or without a signal, exactly one fetch is made for the token, unfollowed when a signal is given, and a token is returned only for a 2xx response that has a nonempty one.
- Root cause: runtime-unsupported-api-option
- Test: `cloudflare/tests/github-token.invariants.test.ts`, “sends every token request on workerd and returns a token only for a success response that has one”
  - With the bug back: `Counterexample: [200,"_",true,"checkout"]`
- Note: Runs in the workerd pool, where building the Request rejects redirect: "error" as in production.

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

### 437c7d6d-1: GitHub App panel understated the permissions it requests

- Fix: [`437c7d6d`](https://github.com/anantjain-xyz/wallie-dev/commit/437c7d6da2623facfe27374f74366cd63c3a37aa) ([#412](https://github.com/anantjain-xyz/wallie-dev/pull/412))
- Invariant: Every repository permission the self-hosting guide requires with read and write access is named in the connection panel's write clause.
- Root cause: ui-server-rule-drift
- Test: `src/features/github/github-connection-panel.invariants.test.tsx`, “names as write access every repository permission the setup guide requires with write access”
  - With the bug back: `AssertionError: expected [ 'contents' ] to deeply equal []`
- Note: All documented permissions are enumerated and compared with the rendered sentence. Permissions required read-only are not covered: the panel omits some of them, see elsewhere.

### 4fa14699-2: Agents received GitHub tokens that could push and change pull requests

- Fix: [`4fa14699`](https://github.com/anantjain-xyz/wallie-dev/commit/4fa14699c8b9cdd215553c0124327cd3d08cc4d6) ([#580](https://github.com/anantjain-xyz/wallie-dev/pull/580))
- Invariant: Every purpose except execution gets read-only permissions, every use of mintSandboxRepositoryToken is a direct call with spelled-out purposes or an import, and only source-delivery.ts and publication-server.ts can ask it for execution.
- Root cause: excess-privilege-credential
- Test: `src/features/github/sandbox-token.invariants.test.ts`, “only trusted publication holds a token that can write > lets no module outside trusted publication ask mintSandboxRepositoryToken for the execution purpose”
  - With the bug back: `AssertionError: expected [ 'src/lib/pipeline/processor.ts' ] to deeply equal []`
- Test: `src/features/github/sandbox-token.invariants.test.ts`, “only trusted publication holds a token that can write > grants read-only permissions for every purpose except execution”
  - With the bug back: `Counterexample: [{"installationId":1,"owner":"_","repository":"a","repositoryId":undefined,"signalled":false}]`
- Note: Purposes are enumerated over generated repositories, and every call site is classified by the purposes its expression can take; an alias, an indirect use or an unclassified site fails.

### 50b65470-9: GitHub panel reported success for a missing install URL or suspended install

- Fix: [`50b65470`](https://github.com/anantjain-xyz/wallie-dev/commit/50b654709f47f7a408e8dd50fe1a4e4a8e4b694b) ([#929](https://github.com/anantjain-xyz/wallie-dev/pull/929))
- Invariant: For every install response the panel shows an error exactly when the response is refused or its installUrl is missing, null or empty; for every refresh response it says 'Repositories refreshed' exactly when the response succeeds and the returned installation is not suspended.
- Root cause: unvalidated-write-receipt
- Test: `src/features/github/github-connection-panel.invariants.test.tsx`, “shows an error for every install response that is refused or has no install URL, and none otherwise”
  - With the bug back: `Counterexample: [{},200,"onboarding"]`
- Test: `src/features/github/github-connection-panel.invariants.test.tsx`, “says repositories were refreshed exactly when the refresh succeeds and the installation it returns is not suspended”
  - With the bug back: `Counterexample: [false,true,200,"onboarding"]`
- Note: Bodies, status codes and both page variants are generated and driven through the rendered panel.

### 56699755-1: Route progress ends before the new page is usable

- Fix: [`56699755`](https://github.com/anantjain-xyz/wallie-dev/commit/56699755d24bab7213497fd1f4b25669aa9d4d96) ([#427](https://github.com/anantjain-xyz/wallie-dev/pull/427))
- Invariant: For every order of URL commits, same-URL commits, skeletons, content and long waits, route progress keeps running until a committed route shows non-skeleton content, and it stops then.
- Root cause: completion-signalled-early
- Test: `src/components/ui/route-progress.invariants.test.tsx`, “route progress invariants > runs until a committed route shows content, and always stops then, for every order of events”
  - With the bug back: `Counterexample: [[],[]]`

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

### 81823bcc-1: Review hold released while CI was running without Administration permission

- Fix: [`81823bcc`](https://github.com/anantjain-xyz/wallie-dev/commit/81823bccbc25f0861ec4123a4d82eb6e60c561cd) ([#1118](https://github.com/anantjain-xyz/wallie-dev/pull/1118))
- Invariant: For every installation permission set that grants the four reads the collector requires (contents, checks, statuses, pull requests) but not Administration, a head with a queued, running or unreported required check (classic rule, ruleset or policy) is held, never released, when the branch reports its protection and every classic check names its source App or any source.
- Root cause: missing-optional-permission-fails-open
- Test: `src/features/github/pr-verification-api.invariants.test.ts`, “holds a head whose required check is still running, for every permission set that can read checks but not Administration, when the branch reports its protection and its checks' sources”
  - With the bug back: `Counterexample: [{"permissions":{"contents":"read","checks":"read","statuses":"read","pull_requests":"read","administration":undefined,"actions":undefined,"members":undefined},"running":{"requiredBy":"classic rule","sta…`
- Note: Permission sets, check states, rule sources and merge states are generated and passed through the real collector and hold decision. Without one of the four required reads the collector throws before it observes anything, so those sets are outside the property.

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

### c4dcb1dd-2: Static import of ESM-only Octokit broke the worker

- Fix: [`c4dcb1dd`](https://github.com/anantjain-xyz/wallie-dev/commit/c4dcb1dd987b4e94ad7b709df1dfb8513f1b705d) ([#69](https://github.com/anantjain-xyz/wallie-dev/pull/69))
- Invariant: For every module the worker loads at startup, every statically imported package resolves through a CommonJS require.
- Root cause: esm-only-static-import
- Test: `src/worker/static-imports.invariants.test.ts`, “imports statically, in every module the worker loads at startup, only packages its CommonJS loader can resolve”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: All static imports in the worker's startup graph are enumerated and resolved by Node itself. pull-request.ts, the other module the fix changed, was removed in 5ed4d0b8 (#562); its successors are in the scanned graph.

### d8d64df8-1: Publishing a draft is styled as a destructive action

- Fix: [`d8d64df8`](https://github.com/anantjain-xyz/wallie-dev/commit/d8d64df89b5d0cab59e686c058394dce7b24abf7) ([#970](https://github.com/anantjain-xyz/wallie-dev/pull/970))
- Invariant: For every DestructiveConfirmationDialog call site except the Mark ready and Roll back confirmations, and every label its source can produce, the confirm button is primary when the action puts something into service and danger when it ends, withdraws or overwrites something.
- Root cause: wrong-severity-signal
- Test: `src/components/ui/destructive-confirmation-dialog.invariants.test.tsx`, “confirmation tone invariants > signals danger at every call site exactly when its action takes something away, except Mark ready and Roll back”
  - With the bug back: `AssertionError: expected [ …(2) ] to deeply equal []`
- Test: `src/components/ui/destructive-confirmation-dialog.invariants.test.tsx`, “confirmation tone invariants > styles the confirm button by the tone it was given, whatever its label and state”
  - With the bug back: `Counterexample: ["primary","Aaa",false,false]`
- Note: Labels are resolved through constants, conditionals, lookup tables and template heads, and the test fails on any label it cannot resolve or classify. Two are named exceptions: Mark ready breaks the rule on main (see elsewhere), and #970 deliberately kept Roll back red.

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

### eae689d7-1: PKCS#1 GitHub App keys failed on the Cloudflare worker

- Fix: [`eae689d7`](https://github.com/anantjain-xyz/wallie-dev/commit/eae689d792fad52b573c09537fd5b6da00cc06b0) ([#602](https://github.com/anantjain-xyz/wallie-dev/pull/602))
- Invariant: For every RSA key (512 to 2048 bits, exponent 3, 17 or 65537) whose newlines are stored literally, escaped, mixed or without the last one, normalizePrivateKey turns its PKCS#1 or PKCS#8 PEM into a PKCS#8 PEM of the same key that WebCrypto imports.
- Root cause: input-format-not-normalized
- Test: `src/features/github/config.invariants.test.ts`, “turns every RSA key, PKCS#1 or PKCS#8, into a PKCS#8 PEM of the same key that WebCrypto imports”
  - With the bug back: `Counterexample: [512,3,(pem) => pem.replace(/\n/g, "\\n")]`
- Note: Keys, sizes and newline styles are generated; the oracle is node:crypto's own export and WebCrypto's importer.

### fc095b40-1: Password managers offered to fill the workspace name and agent variable fields

- Fix: [`fc095b40`](https://github.com/anantjain-xyz/wallie-dev/commit/fc095b40bcc6ef8e22abcae4230d9265dce573ce) ([#1240](https://github.com/anantjain-xyz/wallie-dev/pull/1240))
- Invariant: For every state of the workspace creation form and the agent setup step, each text and number input that is not a credential turns autocomplete off and carries the ignore attribute of every supported password manager.
- Root cause: missing-autofill-opt-out
- Test: `src/components/ui/password-manager.invariants.test.tsx`, “password manager invariants > keeps autofill off every identifier field of workspace creation and agent setup, in every state”
  - With the bug back: `Counterexample: [{"address":null,"name":"a","surface":"create workspace"}]`
