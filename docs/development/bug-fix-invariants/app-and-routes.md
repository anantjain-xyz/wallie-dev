# Bug-fix invariants: Route handlers and pages

How to read this: [README](README.md).

### 004940de-1: A workspace can claim a GitHub installation it does not own

- Fix: [`004940de`](https://github.com/anantjain-xyz/wallie-dev/commit/004940de9bc9ab154efe5b293434e09f872b62ea) ([#467](https://github.com/anantjain-xyz/wallie-dev/pull/467))
- Invariant: A GitHub callback stores at most the one installation its flow is bound to, at most once per flow, only in the browser that holds the state, and only when GitHub reports that installation as this app's, not suspended, and owned by the authorizing user (own personal account, or active admin of exactly that organization).
- Root cause: unverified-ownership
- Test: `src/app/api/github/callback/route.invariants.test.ts`, “GET /api/github/callback > connects only the installation its flow holds, once, and only when GitHub confirms the user owns it”
  - With the bug back: `Counterexample: [{"installations":[{"installation":{"account":{"id":1000,"login":"account-0","type":"User"},"app_id":12345,"id":70,"suspended_at":null,"target_type":"User"},"membership":null}]},"link",0,[{"browserHoldsS…`

### 07a87f14-1: Unknown sign-in error code showed no message

- Fix: [`07a87f14`](https://github.com/anantjain-xyz/wallie-dev/commit/07a87f14a50f03d3c83620831fa1e13002e41eda) ([#266](https://github.com/anantjain-xyz/wallie-dev/pull/266))
- Invariant: AuthEntryPanel shows a non-empty message for every non-empty error code.
- Root cause: unhandled-enum-value
- Test: `src/components/auth/auth-entry-panel.invariants.test.tsx`, “AuthEntryPanel invariants > explains every non-empty error code with a non-empty message”
  - With the bug back: `Counterexample: [{"canUseEmailCode":false,"mode":"signin","next":"/w/acme","statusCode":null}," "]`

### 083b6a1d-3: Retry waited for a run that a runless active job would never have

- Fix: [`083b6a1d`](https://github.com/anantjain-xyz/wallie-dev/commit/083b6a1d57f36bb5851d2c7e2a4d06820d38c97e) ([#538](https://github.com/anantjain-xyz/wallie-dev/pull/538))
- Invariant: For every active job, with no run, a run that is not visible, or a run in any status, the retry route answers with success and that job's id, and names a run only when that run is active.
- Root cause: wait-for-state-that-may-never-come
- Test: `src/app/api/agent-runs/[runId]/retry/route.invariants.test.ts`, “POST /api/agent-runs/[runId]/retry > accepts the retry with the active job's id whatever its run: 'none', created false”
  - With the bug back: `Counterexample: ["00000000-0000-1000-8000-000000000000"]`

### 15adc384-1: Sign-in emails could be triggered by scripts without any check

- Fix: [`15adc384`](https://github.com/anantjain-xyz/wallie-dev/commit/15adc3849ac3e9b6fe8c6a434efaa239153f3bdd) ([#1041](https://github.com/anantjain-xyz/wallie-dev/pull/1041))
- Invariant: For every form post with a valid email while a CAPTCHA site key is configured, no Supabase client is created and no sign-in call is made without a non-blank captchaToken, and a non-blank token is passed to signInWithOtp trimmed; without a site key no token is sent.
- Root cause: missing-abuse-check
- Test: `src/app/auth/email/route.invariants.test.ts`, “POST /auth/email > makes no Supabase Auth call without a CAPTCHA token while a site key is configured, and passes the token on otherwise”
  - With the bug back: `Counterexample: [{"siteKey":"00000000-0000-1000-8000-000000000000","captchaToken":undefined,"mode":undefined,"next":undefined,"user":"a"}]`

### 18b6bb55-2: Phase action test fake ignored its query filters

- Fix: [`18b6bb55`](https://github.com/anantjain-xyz/wallie-dev/commit/18b6bb55a0d03f3c862e0392ac87d9e969756135) ([#1174](https://github.com/anantjain-xyz/wallie-dev/pull/1174))
- Invariant: For every combination of memberships, an approval or rejection is recorded as the caller's own active human membership of the session's workspace, and is refused with 403 when there is none; so removing any filter from the membership read fails the test.
- Root cause: test-double-ignores-arguments
- Test: `src/app/api/sessions/[sessionId]/phase-action/route.invariants.test.ts`, “POST /api/sessions/[sessionId]/phase-action > acts only as the caller's own active human membership in the session's workspace”
  - With the bug back: `AssertionError: expected { action: 'approve', …(4) } to deeply equal { action: 'approve', actors: [], …(3) }`

### 19c463d6-1: Archived sessions still accept approval, rejection and new runs

- Fix: [`19c463d6`](https://github.com/anantjain-xyz/wallie-dev/commit/19c463d6c75fd4ea2d9303ed3a6dc7b28b36cc4d) ([#200](https://github.com/anantjain-xyz/wallie-dev/pull/200))
- Invariant: An archived session, in every phase, refuses approval, rejection (plain or keyed), a new job and the start of a queued job, and none of its rows change; the phase-action route refuses an approval or a plain rejection, and the retry service refuses every finished run, before any write.
- Root cause: missing-state-guard
- Test: `src/app/api/sessions/[sessionId]/phase-action/route.invariants.test.ts`, “POST /api/sessions/[sessionId]/phase-action > refuses an approval or a plain rejection of an archived session in every phase, before any write”
  - With the bug back: `AssertionError: expected { action: 'approve', …(4) } to deeply equal { action: 'approve', …(4) }`
- Test: `src/lib/wallie/archived-session.invariants.test.ts`, “retryWallieRun > refuses every finished run of an archived session, in every phase, before using the admin client”
  - With the bug back: `AssertionError: expected { phase_status: 'in_progress', …(3) } to deeply equal { adminReads: [], …(3) }`
- Test: `supabase/tests/session_command_target_invariants.sql`, “an archived session accepts no approval, rejection, new job or job start, and none of its rows change”
  - With the bug back: `(archive,"approve a review session","an archived session was changed")`

### 1c52a740-1: Temporary evidence failure was returned as a permanent conflict

- Fix: [`1c52a740`](https://github.com/anantjain-xyz/wallie-dev/commit/1c52a740b0bb26af41f3e95450c08fc719e7bfd2) ([#928](https://github.com/anantjain-xyz/wallie-dev/pull/928))
- Invariant: For a member reading a validation evidence text asset, over every combination of a withholding lookup before the read, a Storage answer and a lookup after it, the route answers 503 exactly when a temporary failure (network, lookup or Storage error that is not a refusal) is what withheld the bytes, 409 when the asset itself is ineligible (expired, redacted, refused, missing or altered), and 200 otherwise.
- Root cause: wrong-status-code
- Test: `src/app/api/sessions/[sessionId]/validation-evidence/assets/[assetId]/route.invariants.test.ts`, “GET validation evidence asset > answers 503 exactly when a temporary failure withheld the asset, and 409 when the asset itself is ineligible”
  - With the bug back: `AssertionError: not withheld / exact bytes / lookup 500: got 409, expected 503`

### 1c52a740-6: Runs page queried runs with no active factory

- Fix: [`1c52a740`](https://github.com/anantjain-xyz/wallie-dev/commit/1c52a740b0bb26af41f3e95450c08fc719e7bfd2) ([#928](https://github.com/anantjain-xyz/wallie-dev/pull/928))
- Invariant: The Runs page reads runs only for active accessible factories, and reads none and says so when there are none.
- Root cause: empty-scope-means-unscoped
- Test: `src/app/w/[workspaceSlug]/(app)/runs/page.invariants.test.tsx`, “Runs page > reads runs of active accessible factories only, and none when there is no such factory”
  - With the bug back: `Counterexample: [[[],{}],false]`

### 1dc0e119-1: Every service-account conflict was shown as "identifier in use"

- Fix: [`1dc0e119`](https://github.com/anantjain-xyz/wallie-dev/commit/1dc0e1198e93b7922a2dbc2f0ec53f0c336a4919) ([#931](https://github.com/anantjain-xyz/wallie-dev/pull/931))
- Invariant: For every failure of create_service_principal, the route answers identifier_taken only for a PT409 with the exact slug conflict text and factory_archived only for P0011; and for every 409 body, JSON or not, the dialog asks for another identifier only for the code identifier_taken.
- Root cause: overbroad-error-mapping
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/service-principals/route.invariants.test.ts`, “creating a service principal > names the reason for a used identifier and for an archived factory, and names neither for any other failure”
  - With the bug back: `Counterexample: ["PT409","A service principal already uses this slug in the factory."]`
- Test: `src/features/factory-governance/governance-actions.invariants.test.tsx`, “CreateServicePrincipal > asks for another identifier only when the server says the identifier is taken, for every conflict”
  - With the bug back: `Counterexample: [{"body":{"code":null,"error":""},"text":"{\"code\":null,\"error\":\"\"}"}]`

### 1dc0e119-2: Any context-source or memory conflict was read as "already exists" or "already running"

- Fix: [`1dc0e119`](https://github.com/anantjain-xyz/wallie-dev/commit/1dc0e1198e93b7922a2dbc2f0ec53f0c336a4919) ([#931](https://github.com/anantjain-xyz/wallie-dev/pull/931))
- Invariant: For every PT409 message, registering a context source says the path is already registered only for the exact text the database raises for that, syncing says a sync is running only for its exact text, and every other PT409 is reported as changed repository access; for every database error, a memory proposal says it was already imported only for a PT409 with that exact text.
- Root cause: overbroad-error-mapping
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/context-sources/route.invariants.test.ts`, “context source conflicts > says a path is already registered only for that conflict, and reports every other one as changed access”
  - With the bug back: `Counterexample: ["Remove the prior context source before registering a new connection or grant. Retry later."]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/context-sources/route.invariants.test.ts`, “context source conflicts > says a sync is already running only for that conflict, and reports every other one as changed access”
  - With the bug back: `Counterexample: ["Remove the prior context source before registering a new connection or grant."]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/memories/route.invariants.test.ts`, “factory memory command failures > says a proposal was already imported only for that conflict”
  - With the bug back: `Counterexample: ["PT409","Repository access changed."]`

### 214398f9-1: PKCE email confirmation links rejected

- Fix: [`214398f9`](https://github.com/anantjain-xyz/wallie-dev/commit/214398f90d7b2545f34520c3b70f2138ebb7c022)
- Invariant: For every /auth/confirm link carrying any mix of code, token_hash and an email, recovery or invite type, the route attempts exactly the matching exchange (code first) and shows the error page only when neither credential is usable or the exchange fails.
- Root cause: input-variant-not-handled
- Test: `src/app/auth/confirm/route.invariants.test.ts`, “GET /auth/confirm > tries the exchange that matches the link and shows the error page only when neither credential is present or the exchange fails”
  - With the bug back: `Counterexample: ["_",undefined,"email",false]`

### 23ac211f-3: Overlays and bars ignored left and right safe areas

- Fix: [`23ac211f`](https://github.com/anantjain-xyz/wallie-dev/commit/23ac211fea42e0292f8531710b0394358ca59e9a) ([#285](https://github.com/anantjain-xyz/wallie-dev/pull/285))
- Invariant: On every screen and safe area, dialogs, toasts, the navigation drawer, the docked drawer, the shell header, the rail, the review decision bar, the two setup screens and full-width fixed bars keep their content clear of the left and right insets, and select and tooltip popups are never wider than the space between them.
- Root cause: missing-safe-area-inset
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > keeps the content of the centred dialog clear of the left and right safe areas on every screen”
  - With the bug back: `Counterexample: [{"safeArea":{"bottom":0,"left":0,"right":29,"top":0},"width":568}] Got AssertionError: expected 28 to be greater than or equal to 29`
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > keeps the content of the toasts clear of the left and right safe areas on every screen”
  - With the bug back: `Counterexample: [{"safeArea":{"bottom":0,"left":5,"right":28,"top":0},"width":280}] Got AssertionError: expected 4 to be greater than or equal to 5`
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > never lets .ui-select-content grow wider than the space between the left and right safe areas”
  - With the bug back: `AssertionError: 280px wide with 0px and 47px insets: expected 248 to be less than or equal to 233`
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > never lets .ui-tooltip-content grow wider than the space between the left and right safe areas”
  - With the bug back: `AssertionError: 280px wide with 0px and 47px insets: expected 248 to be less than or equal to 233`
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > keeps the content of the navigation drawer clear of the left and right safe areas on every screen”
  - With the bug back: `Counterexample: [{"safeArea":{"bottom":0,"left":25,"right":0,"top":0},"width":900}] Got AssertionError: expected 24 to be greater than or equal to 25`
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > keeps the content of the shell header clear of the left and right safe areas on every screen”
  - With the bug back: `Counterexample: [{"safeArea":{"bottom":0,"left":0,"right":9,"top":0},"width":568}] Got AssertionError: expected 8 to be greater than or equal to 9`
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > keeps the content of the shell rail clear of the left and right safe areas on every screen”
  - With the bug back: `Counterexample: [{"safeArea":{"bottom":0,"left":9,"right":0,"top":0},"width":280}] Got AssertionError: expected 8 to be greater than or equal to 9`
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > keeps the content of the review decision bar clear of the left and right safe areas on every screen”
  - With the bug back: `Counterexample: [{"safeArea":{"bottom":0,"left":0,"right":13,"top":0},"width":280}] Got AssertionError: expected 12 to be greater than or equal to 13`
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > keeps the content of the workspace setup header clear of the left and right safe areas on every screen”
  - With the bug back: `Counterexample: [{"safeArea":{"bottom":0,"left":0,"right":25,"top":0},"width":568}] Got AssertionError: expected 24 to be greater than or equal to 25`
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > keeps the content of the setup flow clear of the left and right safe areas on every screen”
  - With the bug back: `Counterexample: [{"safeArea":{"bottom":0,"left":0,"right":13,"top":0},"width":568}] Got AssertionError: expected 12 to be greater than or equal to 13`

### 292fcf7e-1: Login page drops the next target for signed-in users

- Fix: [`292fcf7e`](https://github.com/anantjain-xyz/wallie-dev/commit/292fcf7e23acdb96eef63931871307c61a5f318a) ([#165](https://github.com/anantjain-xyz/wallie-dev/pull/165))
- Invariant: For every local next path in the form the URL parser gives it and outside /w/&lt;slug>/sessions, other than "/", a signed-in visit to /login redirects to exactly that path; a sessions list or session link keeps its page; a missing, "/" or outside next goes to the home page.
- Root cause: redirect-target-dropped
- Test: `src/app/login/page.invariants.test.ts`, “/login for a signed-in user > redirects to exactly the requested safe path, for a sessions link at least to its page, and to the home page only when there is none”
  - With the bug back: `Counterexample: ["/invite/A"]`
- Note: Session links are only required to keep their page, because sanitizeAuthSessionNext reduces their query to an allow-list by design.

### 292fcf7e-2: Sign-out loses the return path

- Fix: [`292fcf7e`](https://github.com/anantjain-xyz/wallie-dev/commit/292fcf7e23acdb96eef63931871307c61a5f318a) ([#165](https://github.com/anantjain-xyz/wallie-dev/pull/165))
- Invariant: For every local next path in the form the URL parser gives it and outside /w/&lt;slug>/sessions, a successful sign-out redirects to the login page with exactly that next; a sessions list or session link keeps its page; an outside address becomes "/".
- Root cause: redirect-target-dropped
- Test: `src/app/auth/signout/route.invariants.test.ts`, “POST /auth/signout > carries every safe next path to the login page, a sessions link at least to its page, and never an outside address”
  - With the bug back: `Counterexample: ["/w/a/settings?A=",false]`
- Note: Session links are only required to keep their page, because sanitizeAuthSessionNext reduces their query to an allow-list by design.

### 323899aa-4: Cursor connection started a new flow after cancelling the old one failed

- Fix: [`323899aa`](https://github.com/anantjain-xyz/wallie-dev/commit/323899aa7fad6cfe707d7ef9e5c98a643cd9b2cb) ([#1148](https://github.com/anantjain-xyz/wallie-dev/pull/1148))
- Invariant: If canceling the user's earlier Cursor sign-in flows fails, the route returns 500, creates no flow and wakes no worker; when the cancel and the insert both succeed the user is left with exactly one open flow.
- Root cause: query-error-ignored
- Test: `src/app/api/cursor/connection/route.invariants.test.ts`, “/api/cursor/connection > starts a new flow only after canceling the user's earlier ones succeeded”
  - With the bug back: `Counterexample: ["10000000-0000-4000-8000-000000000000",[{"status":"starting","user_id":"10000000-0000-4000-8000-000000000000","id":"40000000-0000-4000-8000-000000000000"}],true]`

### 323899aa-5: Membership lookup error returned workspace not found

- Fix: [`323899aa`](https://github.com/anantjain-xyz/wallie-dev/commit/323899aa7fad6cfe707d7ef9e5c98a643cd9b2cb) ([#1148](https://github.com/anantjain-xyz/wallie-dev/pull/1148))
- Invariant: When starting a Cursor sign-in for a workspace, a failed membership lookup returns 500, and 404 is returned only when the lookup succeeds and finds no active membership of that user.
- Root cause: query-error-ignored
- Test: `src/app/api/cursor/connection/route.invariants.test.ts`, “/api/cursor/connection > answers 404 for a workspace only when the membership lookup succeeds and finds no active membership”
  - With the bug back: `Counterexample: ["10000000-0000-4000-8000-000000000000","20000000-0000-4000-8000-000000000000",[],true]`

### 377c1da7-1: Skip link had no target on the OAuth consent page

- Fix: [`377c1da7`](https://github.com/anantjain-xyz/wallie-dev/commit/377c1da737d342ac7c52d8597117d30b68512ccd) ([#746](https://github.com/anantjain-xyz/wallie-dev/pull/746))
- Invariant: For every page.tsx outside src/app/dev, the source of the page, of one of its layouts, or of a module whose components they render contains an element with id main-content for the skip link in the root layout.
- Root cause: dangling-anchor-target
- Test: `src/app/oauth/authorize/layout.invariants.test.tsx`, “skip link target > exists on every product route: the page or one of its layouts composes a main-content element”
  - With the bug back: `AssertionError: expected [ 'oauth/authorize/page.tsx', …(1) ] to deeply equal []`
- Note: Checks at module level that a target is composed, not that every conditional branch of a page shows it, nor that it is focusable or unique: HEAD violates focusability on workspace onboarding (see elsewhere).

### 37dd02fc-1: Skip link on the landing page did not skip the header

- Fix: [`37dd02fc`](https://github.com/anantjain-xyz/wallie-dev/commit/37dd02fc6bc82d81a9af4c749ebbc33bbece4b12) ([#813](https://github.com/anantjain-xyz/wallie-dev/pull/813))
- Invariant: On the signed-out pages enumerated by the test, the skip link target is one focusable main landmark that comes after the header.
- Root cause: skip-target-before-navigation
- Test: `src/app/skip-target.invariants.test.tsx`, “skip link target on signed-out pages > is one focusable main landmark after the header, so Tab goes on into the content: src/components/landing/landing-page.tsx”
  - With the bug back: `AssertionError: Tab lands in: expected '<header class="_mast_62888f _shell_62…' to be undefined // Object.is equality`

### 397aa2c3-1: The sidebar scrolled sideways with long session names

- Fix: [`397aa2c3`](https://github.com/anantjain-xyz/wallie-dev/commit/397aa2c31e82b8a51fd92c297a53b92f74dab236) ([#1341](https://github.com/anantjain-xyz/wallie-dev/pull/1341))
- Invariant: Every element that scrolls the sidebar rail vertically hides horizontal overflow, and every session name in it is cut with an ellipsis.
- Root cause: horizontal-overflow
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > never scrolls the sidebar rail sideways, however long its session names are”
  - With the bug back: `Counterexample: [[{"factoryId":"factory","id":"00000000-0000-1000-8000-000000000000","number":0,"phaseStatus":"approved","pinnedAt":null,"title":" ","updatedAt":"2026-06-07T10:00:00.000Z"}],1024] Got AssertionError: exp…`

### 3e2dc560-2: Confirm route rejects type=magiclink

- Fix: [`3e2dc560`](https://github.com/anantjain-xyz/wallie-dev/commit/3e2dc56058d842a2ab43547bc0815f3130be48ff) ([#181](https://github.com/anantjain-xyz/wallie-dev/pull/181))
- Invariant: For every type that a checked-in auth email template puts in a token_hash link, plus recovery and the older magiclink, /auth/confirm calls verifyOtp with a type in {email, recovery, invite}; a type outside Supabase's list never reaches verifyOtp.
- Root cause: enum-not-exhaustive
- Test: `src/app/auth/confirm/route.invariants.test.ts`, “GET /auth/confirm > verifies every link type our email templates send and the older magiclink type, and no unknown type”
  - With the bug back: `Counterexample: ["a"]`
- Note: Narrowed from "every OTP type Supabase can send": signup and email_change are still refused in token_hash links, but no checked-in template sends them (confirmation.html and email_change.html use ConfirmationURL).

### 42b07149-3: Linked sections open underneath the sticky header

- Fix: [`42b07149`](https://github.com/anantjain-xyz/wallie-dev/commit/42b07149f8cd5de92b0158441168aa40128785b4) ([#945](https://github.com/anantjain-xyz/wallie-dev/pull/945))
- Root cause: anchor-hidden-by-sticky-header
- Outcome: **not-a-bug**
- Reason: No wrong behaviour in the diff. Before 42b07149, globals.css:211 already set html scroll-padding-block-start to --shell-scroll-padding, and shell-header.tsx:211-223 already kept that variable equal to the measured sticky header height. The commit only raised scroll-mt-4 or no margin to scroll-mt-24, which adds space. A static Chromium model with that padding and a 52px header put an unmargined target at 52px, level with the header bottom, not under it. Only before the header is measured (3rem fallback) did it sit 4px under. The real page was not opened.

### 45e0bb8d-3: Factory definition page offers every workspace repository, including archived ones and those of other factories

- Fix: [`45e0bb8d`](https://github.com/anantjain-xyz/wallie-dev/commit/45e0bb8d8c03b0c02d8e53d1a4ca556a4990f04e) ([#663](https://github.com/anantjain-xyz/wallie-dev/pull/663))
- Invariant: The definition page offers exactly the unarchived repositories of the selected factory that are on the workspace's active GitHub installation.
- Root cause: missing-factory-scope
- Test: `src/app/w/[workspaceSlug]/(app)/definition/page.invariants.test.tsx`, “Factory definition page > offers exactly the factory's own unarchived repositories on an active installation”
  - With the bug back: `Counterexample: [[{"factory_id":"81b90000-0000-4000-8000-000000000002","github_installation_id":"81b90000-0000-4000-8000-000000000008","is_archived":true,"workspace_id":"81b90000-0000-4000-8000-000000000001"},{"factory_…`

### 4bc205bb-1: The docked drawer's header was taller than the app's top bar

- Fix: [`4bc205bb`](https://github.com/anantjain-xyz/wallie-dev/commit/4bc205bbd016aeac2b61f11443d657b18f7258b5) ([#1327](https://github.com/anantjain-xyz/wallie-dev/pull/1327))
- Invariant: At every width from 768px and every top inset, a docked drawer's header with a one-line title is exactly as tall as the app's top bar.
- Root cause: duplicated-dimension-drift
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > draws a docked drawer's title-only header exactly as tall as the app's top bar”
  - With the bug back: `Counterexample: [{"safeArea":{"bottom":0,"left":0,"right":0,"top":0},"width":900}," "] Got AssertionError: expected 55 to be close to 49, received difference is 6, but expected 0.0000049999999999999996`

### 4ddb879b-1: Focus on a selected nav link was invisible in forced colors

- Fix: [`4ddb879b`](https://github.com/anantjain-xyz/wallie-dev/commit/4ddb879b7085920b01ab582d5950ad5af59ba8d4) ([#1028](https://github.com/anantjain-xyz/wallie-dev/pull/1028))
- Invariant: In forced colors, focus on every selected nav link, segment, view tab, filter chip and control styled by an aria-\* selected-state variant draws an outline that differs from its selected ring.
- Root cause: specificity-hides-focus-ring
- Test: `src/app/globals.selection.invariants.test.tsx`, “globals.css selection, border and motion invariants > gives focus on every selected control that has a ring its own ring in forced colors”
  - With the bug back: `AssertionError: globals.css .ui-shell-nav-link looks like "2px solid Highlight 2px solid Highlight at -2px" either way`

### 50b65470-7: Repository setup errors were returned as a 500

- Fix: [`50b65470`](https://github.com/anantjain-xyz/wallie-dev/commit/50b654709f47f7a408e8dd50fe1a4e4a8e4b694b) ([#929](https://github.com/anantjain-xyz/wallie-dev/pull/929))
- Invariant: For every combination of repository state (ready, archived, missing), GitHub installation state and workspace deletion state, starting repository setup (POST) and marking it ready (PATCH) give the same status and error text: 404, 400 or 409 for the known problem, and never an unexplained 500.
- Root cause: unmapped-error-code
- Test: `src/app/api/workspaces/[workspaceId]/repositories/[repositoryId]/onboarding/route.invariants.test.ts`, “repository setup > explains every known setup problem with the same client error, whether setup is started or marked ready”
  - With the bug back: `AssertionError: [`
- Note: The cluster entry names GET and POST; the route has no GET. The fix made POST use the mapping PATCH already had, so the test compares those two.

### 56699755-2: No error or not-found boundaries

- Fix: [`56699755`](https://github.com/anantjain-xyz/wallie-dev/commit/56699755d24bab7213497fd1f4b25669aa9d4d96) ([#427](https://github.com/anantjain-xyz/wallie-dev/pull/427))
- Invariant: Every page has a nearest error and not-found boundary with a heading and a link to another page, and every error boundary can be retried.
- Root cause: missing-error-boundary
- Test: `src/app/error.invariants.test.tsx`, “route failure invariants > gives every page a nearest error page that explains itself and offers a way on”
  - With the bug back: `AssertionError: error.tsx says nothing`
- Test: `src/app/error.invariants.test.tsx`, “route failure invariants > gives every page a nearest not-found page that explains itself and offers a way on”
  - With the bug back: `AssertionError: not-found.tsx says nothing`

### 598e6b58-2: The reviewer's feedback was not shown on the session page

- Fix: [`598e6b58`](https://github.com/anantjain-xyz/wallie-dev/commit/598e6b5886c3745c65f8f9fec8066566cb572996) ([#1056](https://github.com/anantjain-xyz/wallie-dev/pull/1056))
- Invariant: latestFeedback is the newest non-blank feedback on the stage's highest rejected version that has any, or null when there is none, and the stage status quotes it word for word exactly while changes are requested.
- Root cause: stored-data-not-surfaced
- Test: `src/app/api/sessions/[sessionId]/artifacts/route.invariants.test.ts`, “GET /api/sessions/[sessionId]/artifacts > returns the newest written feedback on the highest rejected version of the stage, or null when none was written”
  - With the bug back: `Counterexample: [[]]`
- Test: `src/features/sessions/detail/session-stage-feedback.invariants.test.tsx`, “SessionStageStatus > quotes the reviewer's latest feedback word for word exactly while the stage has changes requested”
  - With the bug back: `Counterexample: ["rejected","!",1]`

### 5a20a509-2: Every scorer 409 was treated as a stale revision

- Fix: [`5a20a509`](https://github.com/anantjain-xyz/wallie-dev/commit/5a20a509edacbc499c9ea623eac137548cdeda14) ([#829](https://github.com/anantjain-xyz/wallie-dev/pull/829))
- Invariant: For every database error code, a scorer write answers identifier_in_use only for 23505 and stale_revision only for PT409; and for every refusal status the scorer routes give (400, 401, 403, 404, 409, 413, 415, 422), the form asks for a reload only when revising and the code is stale_revision, and flags the entered identifier only when creating and the code is identifier_in_use.
- Root cause: error-codes-conflated
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/scorers/route-responses.invariants.test.ts`, “scorer write failures > tells a used identifier from a stale revision, and calls no other database error either”
  - With the bug back: `Counterexample: ["23505",""]`
- Test: `src/features/factory-scorers/scorer-form.invariants.test.tsx`, “ScorerForm > asks for a reload only after a stale revision, and for another identifier only after a used one: 'revise', 409 'identifier_in_use'”
  - With the bug back: `AssertionError: expected [ <a class="ui-button" …(1)></a> ] to have a length of +0 but got 1`
- Test: `src/features/factory-scorers/scorer-form.invariants.test.tsx`, “ScorerForm > asks for a reload only after a stale revision, and for another identifier only after a used one: 'revise', 409 undefined”
  - With the bug back: `AssertionError: expected [ <a class="ui-button" …(1)></a> ] to have a length of +0 but got 1`
- Test: `src/features/factory-scorers/scorer-form.invariants.test.tsx`, “ScorerForm > asks for a reload only after a stale revision, and for another identifier only after a used one: 'create', 409 'identifier_in_use'”
  - With the bug back: `AssertionError: expected false to be true // Object.is equality`

### 5b040f51-1: Chart axis tick labels overlapped at 320px

- Fix: [`5b040f51`](https://github.com/anantjain-xyz/wallie-dev/commit/5b040f517f6a1c3e6bdc6f2ce281e28e3097fc91) ([#1069](https://github.com/anantjain-xyz/wallie-dev/pull/1069))
- Invariant: On phone plots 200-600px wide, column, line and scatter charts hide x-axis labels until no two visible ones overlap or only the first and last remain, and those two always stay.
- Root cause: label-collision-ignores-text-width
- Test: `src/components/insights/charts.invariants.test.tsx`, “Insights chart invariants > drops x-axis labels of a column chart on a phone until the rest fit or only the first and last are left”
  - With the bug back: `Counterexample: [{"kind":"column","labels":["Jan 7","Jan 8","Jan 9","Jan 10"]},200]`
- Test: `src/components/insights/charts.invariants.test.tsx`, “Insights chart invariants > drops x-axis labels of a line chart on a phone until the rest fit or only the first and last are left”
  - With the bug back: `Counterexample: [{"kind":"line","labels":["Jan 1 – Jan 7","Jan 8 – Jan 14","Jan 15 – Jan 21"]},200]`
- Test: `src/components/insights/charts.invariants.test.tsx`, “Insights chart invariants > drops x-axis labels of a scatter chart on a phone until the rest fit or only the first and last are left”
  - With the bug back: `Counterexample: [{"kind":"scatter","points":[{"label":"model-a","x":0.0001,"y":0}]},200]`

### 5b040f51-2: Screen-reader text inside non-positioned scroll wrappers widened the page

- Fix: [`5b040f51`](https://github.com/anantjain-xyz/wallie-dev/commit/5b040f517f6a1c3e6bdc6f2ce281e28e3097fc91) ([#1069](https://github.com/anantjain-xyz/wallie-dev/pull/1069))
- Invariant: The screen-reader text of the insights chart tables and of RankedBars is contained by the scrolling wrapper that holds it.
- Root cause: absolute-child-escapes-unpositioned-scroller
- Test: `src/components/insights/charts.invariants.test.tsx`, “Insights chart invariants > contains the screen-reader text of every chart's table inside the table's own scroller”
  - With the bug back: `Counterexample: [{"kind":"scatter","points":[{"label":"model-a","x":0.0001,"y":0}]},false]`
- Test: `src/components/insights/marks.invariants.test.tsx`, “RankedBars invariants > keeps all its screen-reader text inside whatever scrolling wrapper holds the bars”
  - With the bug back: `Counterexample: [[],false,undefined]`

### 5b040f51-3: Chart values could not be read by touch

- Fix: [`5b040f51`](https://github.com/anantjain-xyz/wallie-dev/commit/5b040f517f6a1c3e6bdc6f2ce281e28e3097fc91) ([#1069](https://github.com/anantjain-xyz/wallie-dev/pull/1069))
- Invariant: Tapping a ChartFigure point with a finger or pen shows its reading in the phone row and the tooltip, still there after the pointer lifts.
- Root cause: hover-only-interaction
- Test: `src/components/insights/chart-figure.invariants.test.tsx`, “ChartFigure invariants > reads out the point a finger or pen taps, in the phone row and the tooltip, after it lifts”
  - With the bug back: `Counterexample: [[{"rows":[{"name":"Series 0","value":"0 runs"},{"name":"Series 1","value":"0 runs"}],"title":"Point 0"}],[[0,"touch"]]]`

### 5cb4f7de-6: Removing the Cursor key also cancels an unrelated sign-in

- Fix: [`5cb4f7de`](https://github.com/anantjain-xyz/wallie-dev/commit/5cb4f7de22f2b9fa68eedfefaadd8fd8e4e7e7d6) ([#927](https://github.com/anantjain-xyz/wallie-dev/pull/927))
- Invariant: For every request to remove the saved Cursor credential (DELETE without a flowId), whatever its If-Match value and outcome, no sign-in flow row changes.
- Root cause: overbroad-side-effect
- Test: `src/app/api/cursor/connection/route.invariants.test.ts`, “/api/cursor/connection > removing the saved credential changes no sign-in flow”
  - With the bug back: `Counterexample: ["10000000-0000-4000-8000-000000000000",[{"status":"starting","user_id":"10000000-0000-4000-8000-000000000000","id":"40000000-0000-4000-8000-000000000000"}],null,null]`

### 602aa53a-1: Unknown approval errors were reported as a changed review

- Fix: [`602aa53a`](https://github.com/anantjain-xyz/wallie-dev/commit/602aa53a403693f911213bd87dc39be9d632f06f) ([#925](https://github.com/anantjain-xyz/wallie-dev/pull/925))
- Invariant: When the approval command fails, the route reports stale_version only for PT412, 40001 or a codeless refusal; approval_preparation_failed is 422, each other known code has its own answer, every other code is 500 mutation_failed, and the answer never repeats the error text of the command.
- Root cause: unmapped-error-code
- Test: `src/app/api/sessions/[sessionId]/phase-action/route.invariants.test.ts`, “POST /api/sessions/[sessionId]/phase-action > reports a failed approval command as a changed review only for PT412, 40001 or a codeless refusal, and never repeats its error text”
  - With the bug back: `Counterexample: [{"code":"08006","kind":"error"},"00000000"]`

### 602aa53a-2: Phase-action route leaked the database error message

- Fix: [`602aa53a`](https://github.com/anantjain-xyz/wallie-dev/commit/602aa53a403693f911213bd87dc39be9d632f06f) ([#925](https://github.com/anantjain-xyz/wallie-dev/pull/925))
- Invariant: When a review decision has been committed but reading the session back fails with a database error, the response never contains that error's text: it is 500 reconciliation_required, or 202 with the feedback receipt.
- Root cause: raw-error-leak
- Test: `src/app/api/sessions/[sessionId]/phase-action/route.invariants.test.ts`, “POST /api/sessions/[sessionId]/phase-action > never repeats the database's message when a committed decision cannot be read back”
  - With the bug back: `Counterexample: ["approve",false," "]`

### 61a49908-1: Renaming a stage hid its artifacts and blocked approval

- Fix: [`61a49908`](https://github.com/anantjain-xyz/wallie-dev/commit/61a499084941124dc9738885b42fd36768aa517a) ([#544](https://github.com/anantjain-xyz/wallie-dev/pull/544))
- Invariant: After any renames and slug swaps, a stage's artifact list, bodies, authors and change requests are the same as before apart from the displayed slug, every stage publishes from its own version, the page shows the output under review, the next prompt gets each earlier stage's own text under its current name, a stage awaiting review can still be approved or rejected, and every approved stage gets one completion of its own.
- Root cause: mutable-label-as-identity
- Test: `src/app/api/sessions/[sessionId]/artifacts/route.invariants.test.ts`, “GET /api/sessions/[sessionId]/artifacts > returns the same artifacts, bodies, authors and change requests for a stage after any renames and slug swaps”
  - With the bug back: `Counterexample: [{"after":["ship","build"],"stages":[[false],[false]]}]`
- Test: `src/lib/pipeline/stage-rename.invariants.test.ts`, “loadAttemptPredecessors > gives the next prompt each earlier stage's own text under its current name after any renames and slug swaps”
  - With the bug back: `Counterexample: [{"slugs":["ship"],"stages":[{"approved":false,"versions":[""]}]}]`
- Test: `supabase/tests/session_command_target_invariants.sql`, “a stage awaiting review can be approved or sent back after any renames and slug swaps of the stages”
  - With the bug back: `(rename,"approve 1","the decision was refused after a rename") (rename,"approve 2","the decision was refused after a rename")`
- Test: `supabase/tests/session_command_target_invariants.sql`, “when stages are renamed or swap slugs before each approval, every stage publishes from its own version, the page shows the output under review, and every approved stage gets one completion”
  - With the bug back: `("rename through","session 1, review 1 of 2","the page does not show the output under review") ("rename through","session 1, review 2 of 2","the page does not show the output under review")`

### 6485a2ed-1: Menu items use the default cursor

- Fix: [`6485a2ed`](https://github.com/anantjain-xyz/wallie-dev/commit/6485a2ed047a2f7db6ff91398cc74e309df5b40f) ([#452](https://github.com/anantjain-xyz/wallie-dev/pull/452))
- Invariant: Every menu item and select item the app renders shows a pointer cursor while it is enabled.
- Root cause: missing-affordance
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > shows a pointer on every enabled .ui-menu-item the app renders”
  - With the bug back: `AssertionError: components/ui/dropdown-menu.tsx:114 <div> cursor: default`
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > shows a pointer on every enabled .ui-select-item the app renders”
  - With the bug back: `AssertionError: components/ui/editable-combobox.tsx:178 <li> cursor: default`

### 678f1c86-1: Title-only toast content sits above the dismiss button

- Fix: [`678f1c86`](https://github.com/anantjain-xyz/wallie-dev/commit/678f1c8673ce09260ef39ee2da61dc8950ec7bad) ([#355](https://github.com/anantjain-xyz/wallie-dev/pull/355))
- Invariant: Every toast, whatever its tone, description and action, centres both its text and its dismiss button on the cross axis.
- Root cause: misaligned-grid-items
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > centres the text of every toast on its dismiss button”
  - With the bug back: `Counterexample: ["danger"," ",undefined,undefined,320] Got AssertionError: expected [ 'flex-start', 'flex-start' ] to deeply equal [ 'center', 'center' ]`

### 6ad52846-3: Malformed but signed GitHub webhooks returned 500

- Fix: [`6ad52846`](https://github.com/anantjain-xyz/wallie-dev/commit/6ad528462f1ea95e19acae6eae256d8eb0495645) ([#561](https://github.com/anantjain-xyz/wallie-dev/pull/561))
- Invariant: Every correctly signed webhook body that is not JSON, an empty one included, and every signed installation, installation_repositories or pull_request event whose required field is missing or has the wrong JSON type, is answered 400 without an exception and without any database call.
- Root cause: missing-input-validation
- Test: `src/app/api/github/webhooks/route.invariants.test.ts`, “POST /api/github/webhooks > answers 400 without touching the database for a signed installation or pull_request event with a required field missing or of the wrong type”
  - With the bug back: `Counterexample: [{"event":"installation","rawBody":"{\"installation\":{\"id\":123}}"}]`
- Test: `src/app/api/github/webhooks/route.invariants.test.ts`, “POST /api/github/webhooks > answers 400 without touching the database for every signed body that is not JSON, empty included”
  - With the bug back: `Counterexample: [{"event":"installation","rawBody":" "}]`

### 6c6b7883-1: Theme colour pairs failed WCAG AA contrast

- Fix: [`6c6b7883`](https://github.com/anantjain-xyz/wallie-dev/commit/6c6b788344fcd342fd958d3fe82e6cadd7655594) ([#242](https://github.com/anantjain-xyz/wallie-dev/pull/242))
- Invariant: In both themes, at rest and hovered, every text colour that a shared class or a class list in the app sets has a contrast of 4.5:1 or more on the fill set with it, or on every surface token when it has no fill, apart from two named file and colour pairs.
- Root cause: insufficient-contrast
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > keeps every light theme text colour at 4.5:1 on every surface and every fill it is paired with”
  - With the bug back: `AssertionError: muted on surface-canvas 2.97:1`
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > keeps every dark theme text colour at 4.5:1 on every surface and every fill it is paired with”
  - With the bug back: `AssertionError: components/insights/lists.tsx:51 var(--accent-foreground) on var(--accent) 1.99:1`

### 6c6b7883-2: Focus indicator was too faint to see

- Fix: [`6c6b7883`](https://github.com/anantjain-xyz/wallie-dev/commit/6c6b788344fcd342fd958d3fe82e6cadd7655594) ([#242](https://github.com/anantjain-xyz/wallie-dev/pull/242))
- Invariant: In both themes, every focusable control draws a focus mark with a contrast of 3:1 or more against every surface.
- Root cause: insufficient-focus-indicator
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > gives every focusable control in the light theme a focus mark of 3:1 or more on every surface”
  - With the bug back: `AssertionError: app/global-error.tsx:18 marks [rgba(94, 106, 210, 0.32),#ffffff] on surface-canvas`
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > gives every focusable control in the dark theme a focus mark of 3:1 or more on every surface”
  - With the bug back: `AssertionError: app/global-error.tsx:18 marks [rgba(139, 149, 255, 0.42),#191919] on surface-canvas`

### 6c6b7883-3: Shared controls were below the minimum target size

- Fix: [`6c6b7883`](https://github.com/anantjain-xyz/wallie-dev/commit/6c6b788344fcd342fd958d3fe82e6cadd7655594) ([#242](https://github.com/anantjain-xyz/wallie-dev/pull/242))
- Invariant: Shared and native controls, checkboxes and radios apart, are at least 44px tall, and icon buttons and labelled buttons at least 44px wide, for touch and on phone widths; icon and overlay close buttons are at least 32px square with a mouse.
- Root cause: undersized-target
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > keeps every shared and native control, checkboxes and radios apart, at least 44px tall to touch and on phone widths”
  - With the bug back: `AssertionError: app/global-error.tsx:18 0px at {"coarsePointer":true,"width":1280}`
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > keeps every icon button and labelled button at least 44px wide to touch and on phone widths”
  - With the bug back: `AssertionError: app/w/[workspaceSlug]/(app)/scorers/page.tsx:345 0px at {"coarsePointer":true,"width":1280}`
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > keeps every icon button and overlay close button at least 32px square with a mouse”
  - With the bug back: `AssertionError: components/app-shell/account-menu.tsx:46 height 28px`

### 6d3c039e-1: The navigation drawer covered the whole screen on small phones

- Fix: [`6d3c039e`](https://github.com/anantjain-xyz/wallie-dev/commit/6d3c039e457b9e2ea43b29afaa9dea216a714f0a) ([#1051](https://github.com/anantjain-xyz/wallie-dev/pull/1051))
- Invariant: At viewport widths from 240px to 1024px the navigation drawer leaves at least 56px of backdrop beside it, and at least 48px of that is one strip between the drawer's end and the right safe area (side insets up to 60px are covered from 568px, the width of a phone on its side).
- Root cause: overlay-leaves-no-dismiss-area
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > leaves at least 56px of backdrop beside the navigation drawer at every width, 48px of it in one strip at its end clear of the right safe area”
  - With the bug back: `AssertionError: backdrop at 240px with 0px and 0px insets: expected 0 to be greater than or equal to 56`

### 713e139a-1: A workspace with a revoked Vercel token could not reconnect

- Fix: [`713e139a`](https://github.com/anantjain-xyz/wallie-dev/commit/713e139ad5fe02c98685f94cac63d9a38ac773e6) ([#564](https://github.com/anantjain-xyz/wallie-dev/pull/564))
- Invariant: For every combination of target project and team, revoked or valid saved token and number of running sandboxes, replacing a saved Vercel connection with validated credentials succeeds when the target is the same project and team or the saved token still works, after every old sandbox is stopped and the cleanup is recorded for the old connection revision; otherwise the request answers 409 and nothing is stopped or saved.
- Root cause: cleanup-with-revoked-credential
- Test: `src/app/api/workspaces/[workspaceId]/sandbox-connections/[provider]/route.invariants.test.tsx`, “replacing a saved Vercel connection > succeeds for the same project and team even when the saved token was revoked, after stopping every old sandbox”
  - With the bug back: `AssertionError: [`
- Note: The E2B and Daytona siblings with the same mistake, first recorded here as live, were fixed by 0ef759aeb (#1345) and are covered by refused-credentials.test.ts beside the route.

### 75b009e3-2: Sign-out reported success when it failed

- Fix: [`75b009e3`](https://github.com/anantjain-xyz/wallie-dev/commit/75b009e383b490609d7c687fe455d135380347a5) ([#816](https://github.com/anantjain-xyz/wallie-dev/pull/816))
- Invariant: For every error returned or thrown by signOut, or thrown while creating the client, sign-out redirects to /recovery?signOut=failed, and it redirects to /login only on success.
- Root cause: ignored-error-result
- Test: `src/app/auth/signout/route.invariants.test.ts`, “POST /auth/signout > sends every returned or thrown sign-out error to recovery and only a success to login”
  - With the bug back: `Counterexample: [new Error(""),"/w/a/settings?a=",false]`

### 75b009e3-4: The sign-in code form submitted itself

- Fix: [`75b009e3`](https://github.com/anantjain-xyz/wallie-dev/commit/75b009e383b490609d7c687fe455d135380347a5) ([#816](https://github.com/anantjain-xyz/wallie-dev/pull/816))
- Invariant: EmailCodeInputs never submits its form by itself, however digits are typed, autofilled or pasted.
- Root cause: implicit-submit
- Test: `src/components/auth/email-code-inputs.invariants.test.tsx`, “EmailCodeInputs invariants > never submits by itself however the digits are typed, autofilled or pasted, only when asked”
  - With the bug back: `Counterexample: [[{"kind":"autofill","index":0,"text":"000000"}],[{"kind":"type","index":0,"text":"0"},{"kind":"type","index":1,"text":"0"},{"kind":"type","index":2,"text":"0"},{"kind":"type","index":3,"text":"0"},{"kin…`

### 75b009e3-5: OAuth consent failures showed raw JSON

- Fix: [`75b009e3`](https://github.com/anantjain-xyz/wallie-dev/commit/75b009e383b490609d7c687fe455d135380347a5) ([#816](https://github.com/anantjain-xyz/wallie-dev/pull/816))
- Invariant: For every answer the consent decision route gives to reject a same-origin post whose Accept header names text/html (invalid form, missing login, refused or failed RPC, unusable receipt), the response is a 303 to a local login or recovery page, and every cross-origin post gets 403 without a redirect; the consent form itself blocks Allow with no factory selected and nothing else.
- Root cause: raw-error-to-user
- Test: `src/app/oauth/authorize/decision/route.invariants.test.ts`, “OAuth consent decision > sends every rejected same-origin browser post to a local recovery or login page”
  - With the bug back: `Counterexample: ["text/html",undefined]`
- Test: `src/app/oauth/authorize/consent-form.invariants.test.tsx`, “ConsentForm > posts every factory selection and decision except Allow with none, which it explains in place”
  - With the bug back: `AssertionError: Allow access: : expected [ [] ] to deeply equal []`
- Note: Covers the rejections the route returns. An Auth outage makes the route throw instead of answering; see elsewhere.

### 762a13ee-1: Failure-groups error page returned to a different factory

- Fix: [`762a13ee`](https://github.com/anantjain-xyz/wallie-dev/commit/762a13eee987714720e63f2901927fbc0c0b6f4d) ([#886](https://github.com/anantjain-xyz/wallie-dev/pull/886))
- Invariant: The failure groups error page links back to the failure groups of the exact factory value in the URL, or to the plain list when there is none.
- Root cause: lost-scope-in-link
- Test: `src/app/w/[workspaceSlug]/(app)/failure-groups/error.invariants.test.tsx`, “Failure groups error page > returns to the groups of the factory in the URL, whatever that factory value is”
  - With the bug back: `Counterexample: ["a"," ",{}]`

### 7781c717-3: Invitation routes returned raw email-provider errors

- Fix: [`7781c717`](https://github.com/anantjain-xyz/wallie-dev/commit/7781c717a74d4f2517a44e7f58e69929a17cdbfc) ([#926](https://github.com/anantjain-xyz/wallie-dev/pull/926))
- Invariant: For every error the email provider returns or throws while an invitation is created or resent, for a new or an already registered address, the response is a 502 with fixed text that contains none of the provider's text.
- Root cause: raw-error-leak
- Test: `src/app/api/workspaces/[workspaceId]/invitations/route.invariants.test.ts`, “invitation email failures > creating an invitation never shows the email provider's error text”
  - With the bug back: `Counterexample: [new Error("smtp-internal "),{"failure":"returned","step":"invitation"},false]`
- Test: `src/app/api/workspaces/[workspaceId]/invitations/route.invariants.test.ts`, “invitation email failures > resending an invitation never shows the email provider's error text”
  - With the bug back: `Counterexample: [new Error("smtp-internal "),{"failure":"returned","step":"invitation"},false]`

### 7781c717-5: Demoting the last factory manager gave a generic error

- Fix: [`7781c717`](https://github.com/anantjain-xyz/wallie-dev/commit/7781c717a74d4f2517a44e7f58e69929a17cdbfc) ([#926](https://github.com/anantjain-xyz/wallie-dev/pull/926))
- Invariant: For every SQLSTATE the membership commands can fail with, saving and removing a factory member give the same status; an archived factory (P0011) and a last manager (23514) get their own message, the same in both, and every other code gets the generic text of that action, without database text.
- Root cause: unmapped-error-code
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/members/route.invariants.test.ts`, “factory membership refusals > explains an archived factory and a last manager the same way when saving and when removing, and gives every other failure the generic text”
  - With the bug back: `Counterexample: ["42501","row secret_"]`

### 780dd5eb-1: Product copy names five stages that no workspace gets

- Fix: [`780dd5eb`](https://github.com/anantjain-xyz/wallie-dev/commit/780dd5ebc74678af6befedef8c548c28ab49063f)
- Invariant: Default stage names spelled out in README, AGENTS.md, docs, the sample factory, site metadata and landing page are the seeded stages in order.
- Root cause: copy-drifted-from-config
- Test: `src/components/landing/scenario.invariants.test.tsx`, “default stage names in product copy > are the seeded stages, in order, wherever the README, AGENTS.md or docs spell them out”
  - With the bug back: `AssertionError: expected [ { file: 'README.md', …(1) }, …(4) ] to deeply equal [ { file: 'README.md', …(1) }, …(4) ]`
- Test: `src/components/landing/scenario.invariants.test.tsx`, “default stage names in product copy > are the seeded stages in the sample factory and in any list of stages in the site metadata”
  - With the bug back: `AssertionError: expected [ [ 'product', 'design', …(3) ] ] to deeply equal [ [ 'plan', 'build' ] ]`
- Test: `src/components/landing/scenario.invariants.test.tsx`, “default stage names in product copy > are the seeded stages in the sample factory and in any list of stages in the landing page”
  - With the bug back: `AssertionError: expected [ [ 'product', 'design', …(3) ] ] to deeply equal [ [ 'plan', 'build' ] ]`

### 78bcf25a-2: A failed repository sync after a successful connect was reported as a failed connect

- Fix: [`78bcf25a`](https://github.com/anantjain-xyz/wallie-dev/commit/78bcf25a585b3f13763fc49114c838b57feef3e6) ([#1245](https://github.com/anantjain-xyz/wallie-dev/pull/1245))
- Invariant: Once the callback has stored the installation it redirects with status connected whatever the repository sync or onboarding update does, with reason repositories_unsynced exactly when the sync failed, and a connection started from onboarding still tries to advance the onboarding step after a failed sync.
- Root cause: partial-success-reported-as-failure
- Test: `src/app/api/github/callback/route.invariants.test.ts`, “GET /api/github/callback > reports connected once the installation is stored, whatever fails afterwards, and names a failed repository sync”
  - With the bug back: `AssertionError: expected { reason: null, status: 'failed' } to deeply equal { …(2) }`

### 7ab0e438-1: Session creation had no rate limit

- Fix: [`7ab0e438`](https://github.com/anantjain-xyz/wallie-dev/commit/7ab0e438dc7352c372f65e4287762ce2ff2c65e7) ([#1298](https://github.com/anantjain-xyz/wallie-dev/pull/1298))
- Invariant: For every sequence of POST /api/sessions requests from several members and workspaces, no member starts more than RATE_LIMITS.sessionCreate.max sessions in one workspace within any window, a refused request writes nothing, and requests of other members or in other workspaces are never refused because of them (per server instance).
- Root cause: missing-rate-limit
- Test: `src/app/api/sessions/route.invariants.test.ts`, “POST /api/sessions > never lets one member of a workspace start more sessions in a minute than the limit, and never slows other members”
  - With the bug back: `Counterexample: [[{"caller":{"userId":"user-1","workspaceId":"22222222-2222-4222-8222-222222222222"},"pauseMs":0},{"caller":{"userId":"user-1","workspaceId":"22222222-2222-4222-8222-222222222222"},"pauseMs":0},{"caller"…`

### 7bad3bff-2: Focusing a field zoomed the page on iPhones

- Fix: [`7bad3bff`](https://github.com/anantjain-xyz/wallie-dev/commit/7bad3bff19deafa465b208b3599c3c7aaf2a4305) ([#1067](https://github.com/anantjain-xyz/wallie-dev/pull/1067))
- Invariant: Every text field has a font size of 16px or more on a coarse pointer and on phone widths, whatever size its classes ask for.
- Root cause: platform-minimum-not-met
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > renders every text field at 16px or more to touch and on phone widths, whatever size it asks for”
  - With the bug back: `AssertionError: expected [ …(75) ] to deeply equal []`

### 7dbb853a-3: Approval rights of one stage can apply to another

- Fix: [`7dbb853a`](https://github.com/anantjain-xyz/wallie-dev/commit/7dbb853a4d65f3ae6a33c4c465a56f7457703c29) ([#440](https://github.com/anantjain-xyz/wallie-dev/pull/440))
- Invariant: Once a successful capabilities response arrives, the page offers approval only if the response grants it for the displayed current stage, and recovery returns approval rights only together with the stage they were computed for, retrying when the two reads saw different stages.
- Root cause: unbound-async-result
- Test: `src/features/sessions/detail/review-capability-stage.invariants.test.ts`, “session recovery and its capabilities endpoint > pair approval rights only with the stage they were computed for, whichever stage each read saw”
  - With the bug back: `Counterexample: ["stage-1","stage-3",{"stage-1":false,"stage-2":false,"stage-3":false}]`
- Test: `src/features/sessions/detail/session-page-identity.invariants.test.tsx`, “SessionDetailPageClient > offers approval after a capabilities response only if it grants it for the stage on show”
  - With the bug back: `AssertionError: expected { granted: true, offered: true, …(2) } to deeply equal { granted: true, offered: false, …(2) }`

### 841acebb-2: Readiness was checked only after the session was inserted

- Fix: [`841acebb`](https://github.com/anantjain-xyz/wallie-dev/commit/841acebb5cdb3af146d072a8f4e83a7fe43009dc) ([#271](https://github.com/anantjain-xyz/wallie-dev/pull/271))
- Invariant: For every POST /api/sessions to the default factory without a published definition, whatever the sandbox connection state and whichever of the requested, primary, onboarding and other repositories are active, archived or absent, a session is written exactly when the connection is usable and the repository allows it, and every refusal writes nothing. The repository allows it when the requested one is active or, with none requested, when any repository is active or neither the primary nor the onboarding repository exists.
- Root cause: validate-after-write
- Test: `src/app/api/sessions/route.invariants.test.ts`, “POST /api/sessions > writes a session only when the sandbox connection and the repository are ready”
  - With the bug back: `AssertionError: {"status":"connected","onboarding":"archived","other":"absent","primary":"absent"}: 1 writes, status 422`

### 862ec848-1: Interactive controls had no pointer cursor

- Fix: [`862ec848`](https://github.com/anantjain-xyz/wallie-dev/commit/862ec848f198fd0372e512926488e62c7d85768c) ([#15](https://github.com/anantjain-xyz/wallie-dev/pull/15))
- Invariant: Every shared control class, on every element the app renders with it, shows a pointer cursor while it is enabled and not busy.
- Root cause: framework-default-change
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > shows a pointer on every enabled .ui-button the app renders”
  - With the bug back: `AssertionError: app/oauth/authorize/consent-form.tsx:78 <button> cursor: default`
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > shows a pointer on every enabled .ui-icon-button the app renders”
  - With the bug back: `AssertionError: components/app-shell/account-menu.tsx:46 <button> cursor: default`
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > shows a pointer on every enabled .ui-filter-chip the app renders”
  - With the bug back: `AssertionError: features/sessions/list/sessions-command-bar.tsx:498 <button> cursor: default`

### 86fbaf5d-1: Trial page back link loses the comparison's settings

- Fix: [`86fbaf5d`](https://github.com/anantjain-xyz/wallie-dev/commit/86fbaf5d572eff814c46dd4b625aa93f81832099) ([#992](https://github.com/anantjain-xyz/wallie-dev/pull/992))
- Invariant: A trial's back link restores the comparison it was opened from: factory, scorer, plain-decimal quality floor and minimum, and cursors.
- Root cause: navigation-state-lost
- Test: `src/app/w/[workspaceSlug]/(app)/benchmarks/[suiteId]/comparisons/[experimentId]/trials/[trialId]/page.invariants.test.tsx`, “Benchmark trial page > returns to the comparison it was opened from: same scorer, plain-decimal floor, minimum, cursors”
  - With the bug back: `Counterexample: [{"afterFrontierCandidateKey":undefined,"afterTrialId":"00000000-0000-1000-8000-000000000000","minResolvedTrials":"2","qualityFloorPercent":"0","scorerRevisionId":undefined},"00000000-0000-1000-8000-0000…`

### 86fbaf5d-2: Configuration table and frontier page out of step

- Fix: [`86fbaf5d`](https://github.com/anantjain-xyz/wallie-dev/commit/86fbaf5d572eff814c46dd4b625aa93f81832099) ([#992](https://github.com/anantjain-xyz/wallie-dev/pull/992))
- Invariant: The comparison page reads the configuration table and the frontier from the same candidate cursor, and a linked routing candidate comes first on that page.
- Root cause: paired-lists-paged-separately
- Test: `src/app/w/[workspaceSlug]/(app)/benchmarks/[suiteId]/comparisons/[experimentId]/page.invariants.test.tsx`, “Benchmark comparison page > pages the configuration table and the frontier together, and to the linked candidate”
  - With the bug back: `Counterexample: [{"candidates":["0000000000000000000000000000000000000000000000000000000000000000","0000000000000000000000000000000000000000000000000000000000000009"],"query":{"afterCandidateKey":undefined,"afterFrontie…`

### 9329dcfe-1: Text fields show two stacked focus rings

- Fix: [`9329dcfe`](https://github.com/anantjain-xyz/wallie-dev/commit/9329dcfec672570119d9c04ee85c134f26f4542f) ([#450](https://github.com/anantjain-xyz/wallie-dev/pull/450))
- Invariant: A focused text field draws exactly one focus mark, and in forced colors that mark is an outline.
- Root cause: conflicting-css-rules
- Test: `src/app/globals.controls.invariants.test.tsx`, “globals.css control invariants > draws exactly one focus mark on every text field, and an outline in forced colors”
  - With the bug back: `AssertionError: app/w/[workspaceSlug]/(app)/agents/page.tsx:185 draws [outline, halo]`

### 954f1450-2: A review decision could land on an artifact the reviewer never saw

- Fix: [`954f1450`](https://github.com/anantjain-xyz/wallie-dev/commit/954f14507dcf92991a5cc3989c13e3319203d5a9) ([#542](https://github.com/anantjain-xyz/wallie-dev/pull/542))
- Invariant: Approve and reject requests must name a stage, artifact and version and those reach the database unchanged; the page sends an approval only for the displayed artifact while it is current; the change-request dialog sends only the artifact shown when it opened; and the database applies a decision only when stage, artifact and version all equal the session's current ones, otherwise changing nothing.
- Root cause: missing-optimistic-concurrency-token
- Test: `src/app/api/sessions/[sessionId]/phase-action/route.invariants.test.ts`, “POST /api/sessions/[sessionId]/phase-action > decides on exactly the stage, artifact and version the reviewer sent, never the live ones”
  - With the bug back: `Counterexample: ["approve",{"artifactId":"00000000-0000-1000-8000-000000000000","stageId":"00000000-0000-1000-8000-000000000000","version":0},"artifactId"]`
- Test: `supabase/tests/session_command_target_invariants.sql`, “a review decision is applied only while the stage, artifact and version it names are all current”
  - With the bug back: `(decide,"approve 1, outdated: artifact","an outdated decision was applied to the session") (decide,"approve 2, outdated: artifact","an outdated decision was applied to the session")`
- Test: `src/features/sessions/detail/session-review-identity.invariants.test.tsx`, “SessionReviewBar > sends requested changes only for the artifact shown when the dialog opened, however often it is replaced”
  - With the bug back: `Counterexample: [{"artifactId":"artifact-1","stageId":"stage-1","version":1},[null]]`
- Test: `src/features/sessions/detail/session-page-identity.invariants.test.tsx`, “SessionDetailPageClient > sends an approval only for the artifact on show, and only while that is the current one”
  - With the bug back: `Counterexample: [{"id":"artifact-2","stageSlug":"plan","version":1},{"id":"artifact-1","stageSlug":"plan","version":1}]`

### 9d9dd25e-3: Memory API collapsed distinct failures into one message

- Fix: [`9d9dd25e`](https://github.com/anantjain-xyz/wallie-dev/commit/9d9dd25e4614d3c440c477785c1f34b26efa1214) ([#835](https://github.com/anantjain-xyz/wallie-dev/pull/835))
- Invariant: For each memory command (propose, correct, review, forget), the failures that need different recovery (missing access, archived factory, unavailable note, an already imported proposal or a changed memory, an expiry in the past, an expired revision on review, unknown error) each get their own message and the matching status, and no answer contains the database text.
- Root cause: error-codes-conflated
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/memories/route.invariants.test.ts`, “factory memory command failures > gives each failure of the propose command its own message and status, and never the database text”
  - With the bug back: `Counterexample: ["relation secret_","relation secret_"]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/memories/route.invariants.test.ts`, “factory memory command failures > gives each failure of the correct command its own message and status, and never the database text”
  - With the bug back: `Counterexample: ["relation secret_","relation secret_"]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/memories/route.invariants.test.ts`, “factory memory command failures > gives each failure of the review command its own message and status, and never the database text”
  - With the bug back: `Counterexample: ["relation secret_","relation secret_"]`
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/memories/route.invariants.test.ts`, “factory memory command failures > gives each failure of the forget command its own message and status, and never the database text”
  - With the bug back: `Counterexample: ["relation secret_","relation secret_"]`

### a18822a7-1: One-sided accent stripes curled at rounded corners

- Fix: [`a18822a7`](https://github.com/anantjain-xyz/wallie-dev/commit/a18822a77eb44cf1e5e119b7318e65f1e6d4543d) ([#1027](https://github.com/anantjain-xyz/wallie-dev/pull/1027))
- Invariant: At desktop width, at rest, selected, and hovered with focus, no box with a rounded corner has a border or inset shadow on one side that differs from the side it meets there, whatever size the shared radius tokens have, apart from the loading spinner and the neutral 1px light or shade that the Liquid Glass look (#1346) draws along the upper edge of panels and fields.
- Root cause: one-sided-border-on-rounded-box
- Test: `src/app/globals.selection.invariants.test.tsx`, “globals.css selection, border and motion invariants > never stripes one side of a box, by border or inset shadow, where it meets a rounded corner, the look's neutral 1px light along an upper edge apart”
  - With the bug back: `AssertionError: components/insights/verdict.tsx:76 "ui-sheet border-l-[3px] grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-1 px-4 py-3.5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:px-5" top 1px rgba(35,…`

### a18822a7-2: Selected navigation items were invisible in forced colors

- Fix: [`a18822a7`](https://github.com/anantjain-xyz/wallie-dev/commit/a18822a77eb44cf1e5e119b7318e65f1e6d4543d) ([#1027](https://github.com/anantjain-xyz/wallie-dev/pull/1027))
- Invariant: In forced colors, every selected nav link, segment, view tab, filter chip, stage timeline item and control styled by an aria-\* selected-state variant has a system-colour ring, apart from the named files and classes, two of which are known gaps.
- Root cause: state-shown-only-by-discarded-style
- Test: `src/app/globals.selection.invariants.test.tsx`, “globals.css selection, border and motion invariants > rings every shared selected control and every selected-state variant, named exceptions apart, in forced colors”
  - With the bug back: `AssertionError: globals.css .ui-shell-nav-link: "" beside ""`
- Test: `src/app/globals.selection.invariants.test.tsx`, “globals.css selection, border and motion invariants > rings only the selected stage of a timeline in forced colors (archived: false)”
  - With the bug back: `AssertionError: expected [ false, false, false, false ] to deeply equal [ true, false, false, false ]`

### a2034958-1: Analytics silently switched to the default factory for an invalid factory

- Fix: [`a2034958`](https://github.com/anantjain-xyz/wallie-dev/commit/a20349588e1c9b38724b4e3261cd320ddf02a683) ([#876](https://github.com/anantjain-xyz/wallie-dev/pull/876))
- Invariant: The Analytics page reads and shows metrics only for the active accessible factory the request names; any other present factory value shows no metrics.
- Root cause: invalid-input-falls-back-silently
- Test: `src/app/w/[workspaceSlug]/(app)/analytics/page.invariants.test.tsx`, “Analytics factory selection > shows metrics only for the active factory the request names, never another one instead”
  - With the bug back: `Counterexample: [[[{"canManage":true,"id":"3781f705-ba4e-8840-bcc4-ec343ab2ee6a","status":"archived","isDefault":true,"name":"Factory 0"},{"canManage":true,"id":"bf182e01-d652-7cf3-81a3-798b2d41e2be","status":"archived"…`

### a38e7ac1-2: Malformed account-switch form signed the user out everywhere

- Fix: [`a38e7ac1`](https://github.com/anantjain-xyz/wallie-dev/commit/a38e7ac1b0e8d1cbc03451442898c3d2efc940ac) ([#924](https://github.com/anantjain-xyz/wallie-dev/pull/924))
- Invariant: For every POST body, sign-out is global only for a parsed form with no switchAccount field, local only for exactly one switchAccount equal to "1", and in every other case signOut is not called.
- Root cause: invalid-input-falls-back-silently
- Test: `src/app/auth/signout/route.invariants.test.ts`, “POST /auth/signout > signs out everywhere only for a parsed form without switchAccount, locally only for a single 1, and nobody otherwise”
  - With the bug back: `Counterexample: ["","application/json"]`

### a38e7ac1-3: Failed account switch lost the page the user was going to

- Fix: [`a38e7ac1`](https://github.com/anantjain-xyz/wallie-dev/commit/a38e7ac1b0e8d1cbc03451442898c3d2efc940ac) ([#924](https://github.com/anantjain-xyz/wallie-dev/pull/924))
- Invariant: For every local next path in the form the URL parser gives it and outside /w/&lt;slug>/sessions, other than "/", a failed account switch redirects to a recovery page whose retry form posts exactly the same next and switchAccount=1.
- Root cause: lost-return-path
- Test: `src/app/auth/signout/route.invariants.test.ts`, “POST /auth/signout > offers a retry after a failed account switch that posts the same next path and switchAccount=1”
  - With the bug back: `Counterexample: ["/w/a/settings?a="]`

### a4ca016a-1: A failed agent setting left earlier settings saved

- Fix: [`a4ca016a`](https://github.com/anantjain-xyz/wallie-dev/commit/a4ca016a49563862a3e29c1e3688d9331e45af2f) ([#264](https://github.com/anantjain-xyz/wallie-dev/pull/264))
- Invariant: A save of agent settings is all or nothing: the route writes a batch in one statement only when every entry is valid, and the Settings and onboarding forms send all edited fields in one request, so a refused field leaves none of them saved.
- Root cause: non-atomic-multi-write
- Test: `src/app/api/agent-config/batch-save.invariants.test.ts`, “POST /api/agent-config > writes a batch in one statement when every entry is valid, and writes nothing when any is not”
  - With the bug back: `Counterexample: [[{"key":"agent_effort","valid":true,"value":"low"},{"key":"max_retries","valid":false,"value":-1}]]`
- Test: `src/features/settings/agent-config-batch-save.invariants.test.tsx`, “AgentConfigSection > saves all edited runtime settings, or none when the server refuses one”
  - With the bug back: `AssertionError: expected { agent_effort: 'xhigh', …(5) } to deeply equal { agent_effort: 'xhigh', …(5) }`
- Test: `src/features/onboarding/steps/runtime-step-batch-save.invariants.test.tsx`, “RuntimeStep > saves all edited agent settings, or none when the server refuses one”
  - With the bug back: `AssertionError: expected { concurrency_limit: 7 } to deeply equal {}`

### a58edccc-1: GitHub callback route exported a helper Next.js does not allow in a route module

- Fix: [`a58edccc`](https://github.com/anantjain-xyz/wallie-dev/commit/a58edccca6841f05f2900988808bc5a08732d96b) ([#1234](https://github.com/anantjain-xyz/wallie-dev/pull/1234))
- Invariant: Every runtime export of every src/app/\*\*/route module is an HTTP method handler, generateStaticParams, or a config option that the type check Next.js generates for route modules accepts.
- Root cause: framework-module-contract-violated
- Test: `src/lib/verification/route-exports.invariants.test.ts`, “App Router route modules > export only HTTP method handlers and route segment config at runtime”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`

### a6642d04-1: Every invitation error offers 'Sign out and try another account'

- Fix: [`a6642d04`](https://github.com/anantjain-xyz/wallie-dev/commit/a6642d04214d219c18cbe59ef0ef6bbdbe50e938) ([#432](https://github.com/anantjain-xyz/wallie-dev/pull/432))
- Invariant: For every refusal of an invitation (each code accept_workspace_invitation returns, unknown codes and malformed results), the page offers the account-switch form if and only if the code is email_mismatch.
- Root cause: action-shown-for-wrong-state
- Test: `src/app/invite/[token]/route.invariants.test.ts`, “GET /invite/[token] refused > offers the account switch if and only if the invitation is for a different email”
  - With the bug back: `Counterexample: ["a",""]`

### ab4c4de5-1: Two dev fixture pages are 404 on preview deployments

- Fix: [`ab4c4de5`](https://github.com/anantjain-xyz/wallie-dev/commit/ab4c4de595ac25c89a8ae2946f800ebd25d7c29d) ([#407](https://github.com/anantjain-xyz/wallie-dev/pull/407))
- Invariant: For every page under src/app/dev and every combination of WALLIE_DEPLOY_ENV, VERCEL_ENV and NODE_ENV, the page behind the dev layout opens if and only if the deployment is not production, NODE_ENV counting only when neither deployment variable is set.
- Root cause: wrong-environment-signal
- Test: `src/app/dev/layout.invariants.test.ts`, “development fixture pages > open on every preview and development deployment, whatever NODE_ENV says, and never in production”
  - With the bug back: `AssertionError: ui-primitives/page.tsx with {"vercel":"preview","node":"production"}: expected false to be true // Object.is equality`
- Note: /dev/pipeline-editor was deleted in fcb126778; the shared dev layout gate is tested as its successor.

### ad54f2a7-4: POST /api/workspaces answered 500 for an address conflict

- Fix: [`ad54f2a7`](https://github.com/anantjain-xyz/wallie-dev/commit/ad54f2a7fbcb2bb2ad304d48e66b2b8130f37822) ([#1251](https://github.com/anantjain-xyz/wallie-dev/pull/1251))
- Invariant: For every SQLSTATE create_workspace fails with, POST /api/workspaces answers 409 and asks for another address exactly for a unique violation (23505), and a 500 without the database text for every other code.
- Root cause: db-error-misclassified
- Test: `src/app/api/workspaces/route.invariants.test.ts`, “POST /api/workspaces > answers 409 and asks for another address exactly when the address was taken, and 500 for every other database error”
  - With the bug back: `Counterexample: ["23505","constraint secret_slug"]`

### bd0903ad-4: Blocking feedback on another stage or version could not be reached from the approval footer

- Fix: [`bd0903ad`](https://github.com/anantjain-xyz/wallie-dev/commit/bd0903adf7c0aef7b734ca66c3429685e0b37fac) ([#822](https://github.com/anantjain-xyz/wallie-dev/pull/822))
- Invariant: With include=blockingTarget the approval review names the oldest open blocking thread of the session (by created_at, then id) with its own id, artifact, version and stage, or null when none is open, and the approval footer offers to open exactly that thread.
- Root cause: blocked-without-location
- Test: `src/app/api/sessions/[sessionId]/approval-review/route.invariants.test.ts`, “GET /api/sessions/[sessionId]/approval-review > names the oldest open blocking thread by its own id, artifact, version and stage, or null when none is open”
  - With the bug back: `Counterexample: [[]]`
- Test: `src/features/sessions/detail/session-review-identity.invariants.test.tsx`, “SessionReviewBar > offers to open the blocking thread it names, wherever it is, whenever approval is blocked by one”
  - With the bug back: `Counterexample: [1,{"artifactId":"00000000-0000-1000-8000-000000000000","artifactVersion":1,"stageSlug":"plan","threadId":"00000000-0000-1000-8000-000000000000"}]`

### be10bc34-1: A full code pasted into a later box is truncated

- Fix: [`be10bc34`](https://github.com/anantjain-xyz/wallie-dev/commit/be10bc340604984923ad6de2ab8a36b79d06f028) ([#187](https://github.com/anantjain-xyz/wallie-dev/pull/187))
- Invariant: Pasting a six-digit code made only of digits, whitespace and hyphens fills all six boxes, whichever box has focus.
- Root cause: offset-truncation
- Test: `src/components/auth/email-code-inputs.invariants.test.tsx`, “EmailCodeInputs invariants > fills all six boxes with a pasted code of digits, spaces and hyphens, whichever box has focus”
  - With the bug back: `Counterexample: [1,{"digits":"000000","text":"000000"},[]]`

### c199b68c-3: Malformed failure-group revision filter dead-ended and lost the other filters

- Fix: [`c199b68c`](https://github.com/anantjain-xyz/wallie-dev/commit/c199b68c1ab67ec29f2496d763ca4fe13fd41531) ([#833](https://github.com/anantjain-xyz/wallie-dev/pull/833))
- Invariant: When the revision filter is malformed or not one of the factory's, the failure groups page has a "Clear revision filter" link that keeps factory, symptom and disposition.
- Root cause: state-lost-on-recovery
- Test: `src/app/w/[workspaceSlug]/(app)/failure-groups/page.invariants.test.tsx`, “Failure groups page > offers a link that clears an unusable revision and keeps every other list filter”
  - With the bug back: `Counterexample: [["00000000-0000-1000-8000-000000000000"],{},undefined]`

### c982dac1-2: Wide artifact tables squeezed columns to a few characters instead of scrolling

- Fix: [`c982dac1`](https://github.com/anantjain-xyz/wallie-dev/commit/c982dac197d8c455b39e96422eb76f6096fbf16d) ([#1055](https://github.com/anantjain-xyz/wallie-dev/pull/1055))
- Invariant: Every table in rendered markdown sits in a horizontally scrolling wrapper, each cell has a minimum width above 64px and inline code in it does not wrap.
- Root cause: missing-min-width-in-scroll-container
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > scrolls every artifact table instead of squeezing its columns or wrapping its code”
  - With the bug back: `Counterexample: [[["a"],["a"]],320] Got AssertionError: expected 0 to be greater than 64`

### ce247676-1: Refreshing during setup reverted the sandbox provider to Vercel

- Fix: [`ce247676`](https://github.com/anantjain-xyz/wallie-dev/commit/ce247676169795dbc8596173887fe9b47b6cbf23) ([#568](https://github.com/anantjain-xyz/wallie-dev/pull/568))
- Invariant: For every combination of active provider, saved connections and enabled providers, the onboarding GET and PATCH responses carry exactly the sandbox settings of the onboarding data they loaded.
- Root cause: response-field-dropped
- Test: `src/app/api/workspaces/[workspaceId]/onboarding/route.invariants.test.ts`, “onboarding responses > return the sandbox settings of the loaded onboarding data unchanged, for every provider and connection”
  - With the bug back: `Counterexample: [{"activeProvider":"vercel","connections":{"daytona":null,"e2b":null,"vercel":null},"enabledProviders":[],"revision":1,"updatedAt":null}]`

### cea35730-1: Audit history endpoint answers non-managers with an empty list instead of a refusal

- Fix: [`cea35730`](https://github.com/anantjain-xyz/wallie-dev/commit/cea35730c56479be20ff900a142460a9e85f2331) ([#671](https://github.com/anantjain-xyz/wallie-dev/pull/671))
- Invariant: For every workspace role and every set of factory membership rows (current, revoked, in another factory, of another member), the audit endpoint returns the history with 200 exactly when the viewer is a workspace owner or admin or a current manager of that factory, and answers 403 without an events list otherwise.
- Root cause: denied-read-reported-as-empty
- Test: `src/app/api/workspaces/[workspaceId]/factories/[factoryId]/audit/route.invariants.test.ts`, “factory audit route > returns history to workspace owners, admins and current managers of the factory, and refuses every other member instead of showing none”
  - With the bug back: `AssertionError: member with []: 200 {"events":[],"nextCursor":null}`

### de72c359-1: No skip link or main landmark target

- Fix: [`de72c359`](https://github.com/anantjain-xyz/wallie-dev/commit/de72c35942274aa8d891ce615ab54287640dbf5a)
- Invariant: The root layout starts with a skip link, and every shipped page, error and not-found screen loads exactly one module that renders its target, on a main element.
- Root cause: missing-accessible-landmark
- Test: `src/app/layout.invariants.test.tsx`, “RootLayout invariants > starts every page with a skip link whose target is the page's one main element”
  - With the bug back: `Counterexample: [function AuthorizeLayout({ children }) { Got AssertionError: expected 'none' to match /^#./`
- Test: `src/app/layout.invariants.test.tsx`, “RootLayout invariants > gives every screen exactly one module that renders the skip link's target”
  - With the bug back: `AssertionError: w/[workspaceSlug]/(app)/error.tsx: 0 targets`

### de72c359-2: Animations ignored prefers-reduced-motion

- Fix: [`de72c359`](https://github.com/anantjain-xyz/wallie-dev/commit/de72c35942274aa8d891ce615ab54287640dbf5a)
- Invariant: Under prefers-reduced-motion: reduce, every animation and transition declared in a shipped stylesheet or utility class lasts at most 1ms, whether the system or the app setting asks for it.
- Root cause: user-preference-ignored
- Test: `src/app/globals.selection.invariants.test.tsx`, “globals.css selection, border and motion invariants > shortens every animation and transition in every stylesheet to an instant for reduced motion”
  - With the bug back: `AssertionError: system: .animate-pulse { animation: var(--animate-pulse) }`

### e0f1cda4-1: Timeline axis timestamps overlapped and were clipped

- Fix: [`e0f1cda4`](https://github.com/anantjain-xyz/wallie-dev/commit/e0f1cda4f614814e3728d33096b6669d0024c38e) ([#1105](https://github.com/anantjain-xyz/wallie-dev/pull/1105))
- Invariant: From a 120px track up, Timeline axis labels do not overlap or run past the track, and ticks are not cut short.
- Root cause: label-collision-ignores-text-width
- Test: `src/components/insights/timeline.invariants.test.tsx`, “Timeline axis invariants > never overlaps axis labels, runs them past the track or cuts a tick short, from 120px up”
  - With the bug back: `Counterexample: [{"end":1796040180000,"markers":[],"trackWidth":120}]`

### e2aef8d8-1: Stop run cancels whichever run is current, not the one the user saw

- Fix: [`e2aef8d8`](https://github.com/anantjain-xyz/wallie-dev/commit/e2aef8d81a151d1d27abd877ecede5c2150d9ff3) ([#680](https://github.com/anantjain-xyz/wallie-dev/pull/680))
- Invariant: A stop request must name one run and one request id; a first request cancels that run only if it is the session's active run, otherwise it returns 409 and changes nothing; and the page names exactly the run it shows, keeping one request id until the answer is known.
- Root cause: missing-generation-fence
- Test: `supabase/tests/session_command_target_invariants.sql`, “stopping a run cancels only the active run the request names, and otherwise changes nothing”
  - With the bug back: `(cancel,"ended run, live run started","a request for a run that is not active changed something or was accepted: canceled") (cancel,"other session run, live run started","a request for a run that is not active changed s…`
- Test: `src/app/api/sessions/[sessionId]/cancel/route.invariants.test.ts`, “POST /api/sessions/[sessionId]/cancel > stops only the run the request names, and answers 409 without stopping any when another run is active”
  - With the bug back: `Counterexample: ["00000000-0000-1000-8000-000000000000","00000000-0000-1000-8000-000000000001","00000000-0000-1000-8000-000000000000"]`
- Test: `src/app/api/sessions/[sessionId]/cancel/route.invariants.test.ts`, “POST /api/sessions/[sessionId]/cancel > answers 400 and stops nothing for every body that does not name one run and one request id”
  - With the bug back: `Counterexample: [""]`
- Test: `src/features/sessions/detail/session-page-identity.invariants.test.tsx`, “SessionDetailPageClient > asks to stop exactly the run on show, under one request id until the answer is known”
  - With the bug back: `Counterexample: ["00000000-0000-1000-8000-000000000000","queued","stage-1"]`

### e4142bac-1: Phase-action endpoint trusts an unvalidated body

- Fix: [`e4142bac`](https://github.com/anantjain-xyz/wallie-dev/commit/e4142bac227b5b4f4294b81ff2ea9d4164161624) ([#405](https://github.com/anantjain-xyz/wallie-dev/pull/405))
- Invariant: For every request body a member posts for a session awaiting review, a review command runs only if the body is JSON that matches the documented contract, keyed feedback submissions included, and a rejection carries a note or selected threads; every other body gets 400 and runs nothing.
- Root cause: unvalidated-request-body
- Test: `src/app/api/sessions/[sessionId]/phase-action/route.invariants.test.ts`, “POST /api/sessions/[sessionId]/phase-action > answers 400 without running a review command for every body outside the contract”
  - With the bug back: `Counterexample: ["null"]`

### ee78d945-1: A Vercel outage told the user to check their connection details

- Fix: [`ee78d945`](https://github.com/anantjain-xyz/wallie-dev/commit/ee78d94589b205070e4b506ef816bbfdf2024af6) ([#1269](https://github.com/anantjain-xyz/wallie-dev/pull/1269))
- Invariant: For every way a Vercel check of well-formed credentials can end without an answer (network failure, or an error status other than a refusal, from the project or the sandbox API; the deadline is not covered), the route answers 400 with one fixed code and no provider text, and the settings form shows that answer as a retry, not as wrong connection details.
- Root cause: outage-reported-as-rejection
- Test: `src/app/api/workspaces/[workspaceId]/sandbox-connections/[provider]/route.invariants.test.tsx`, “a Vercel check that could not finish > is answered with one fixed code and none of the provider's text”
  - With the bug back: `Counterexample: [{"detail":"provider-detail ","kind":"network","status":400}]`
- Test: `src/app/api/workspaces/[workspaceId]/sandbox-connections/[provider]/route.invariants.test.tsx`, “a Vercel check that could not finish > is shown in the settings form as a retry, not as wrong connection details”
  - With the bug back: `Counterexample: [{"detail":"provider-detail ","kind":"network","status":400}]`

### f1417ae8-1: Email code step showed two back links on one line

- Fix: [`f1417ae8`](https://github.com/anantjain-xyz/wallie-dev/commit/f1417ae87fe7b7075edffd6eb431995fc69e8d53) ([#1042](https://github.com/anantjain-xyz/wallie-dev/pull/1042))
- Invariant: AuthEntryPanel offers exactly one way back per step: email entry from the code step, home otherwise.
- Root cause: two-controls-for-one-action
- Test: `src/components/auth/auth-entry-panel.invariants.test.tsx`, “AuthEntryPanel invariants > offers one way back per step: to email entry from the code step, home otherwise”
  - With the bug back: `Counterexample: [{"canUseEmailCode":true,"mode":"signin","next":"/w/acme","statusCode":"check_email"},null,null]`

### f6d083b1-1: Session row links and archived label align under the number, not the title

- Fix: [`f6d083b1`](https://github.com/anantjain-xyz/wallie-dev/commit/f6d083b14add221635a94d22ec5b72982d121527) ([#353](https://github.com/anantjain-xyz/wallie-dev/pull/353))
- Invariant: In every wide session row, the links, factory and archived label are placed in the same grid column as the title.
- Root cause: misplaced-grid-column
- Test: `src/app/globals.layout.invariants.test.tsx`, “globals.css layout invariants > puts the links, factory and archived label of every wide session row under its title”
  - With the bug back: `Counterexample: [[{"id":"00000000-0000-1000-8000-000000000000","pullRequestNumber":null,"pullRequestUrl":"https://github.com/acme/app/pull/1"}],false,false,undefined,849] Got AssertionError: column of sessions-ledger-co…`

### ff0c2ff4-2: Stale automation links ended in a 404

- Fix: [`ff0c2ff4`](https://github.com/anantjain-xyz/wallie-dev/commit/ff0c2ff4c58bbbe9340a8c7138e4be0b59e8a853) ([#824](https://github.com/anantjain-xyz/wallie-dev/pull/824))
- Invariant: For someone who can manage an active factory, no Automations page query in the tested parameters throws a 404; without lastFactory it shows Automations with a link back, or asks for a factory.
- Root cause: invalid-input-dead-end
- Test: `src/app/w/[workspaceSlug]/(app)/automations/page.invariants.test.tsx`, “Automations page > never answers a manager of a factory with a 404, only with Automations or a way back to it”
  - With the bug back: `Counterexample: [{"afterId":undefined,"automation":"69a90000-0000-4000-8000-000000000010","factory":"69a90000-0000-4000-8000-000000000030","historyBefore":undefined,"historyBeforeId":"00000000-0000-1000-8000-00000000000…`
