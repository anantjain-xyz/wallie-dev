# Bug-fix invariants: Route handlers and pages

How to read this: [README](README.md).

### 07a87f14-1: Unknown sign-in error code showed no message

- Fix: [`07a87f14`](https://github.com/anantjain-xyz/wallie-dev/commit/07a87f14a50f03d3c83620831fa1e13002e41eda) ([#266](https://github.com/anantjain-xyz/wallie-dev/pull/266))
- Invariant: AuthEntryPanel shows a non-empty message for every non-empty error code.
- Root cause: unhandled-enum-value
- Test: `src/components/auth/auth-entry-panel.invariants.test.tsx`, “AuthEntryPanel invariants > explains every non-empty error code with a non-empty message”
  - With the bug back: `Counterexample: [{"canUseEmailCode":false,"mode":"signin","next":"/w/acme","statusCode":null}," "]`

### 15adc384-1: Sign-in emails could be triggered by scripts without any check

- Fix: [`15adc384`](https://github.com/anantjain-xyz/wallie-dev/commit/15adc3849ac3e9b6fe8c6a434efaa239153f3bdd) ([#1041](https://github.com/anantjain-xyz/wallie-dev/pull/1041))
- Invariant: For every form post with a valid email while a CAPTCHA site key is configured, no Supabase client is created and no sign-in call is made without a non-blank captchaToken, and a non-blank token is passed to signInWithOtp trimmed; without a site key no token is sent.
- Root cause: missing-abuse-check
- Test: `src/app/auth/email/route.invariants.test.ts`, “POST /auth/email > makes no Supabase Auth call without a CAPTCHA token while a site key is configured, and passes the token on otherwise”
  - With the bug back: `Counterexample: [{"siteKey":"00000000-0000-1000-8000-000000000000","captchaToken":undefined,"mode":undefined,"next":undefined,"user":"a"}]`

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

### 50b65470-7: Repository setup errors were returned as a 500

- Fix: [`50b65470`](https://github.com/anantjain-xyz/wallie-dev/commit/50b654709f47f7a408e8dd50fe1a4e4a8e4b694b) ([#929](https://github.com/anantjain-xyz/wallie-dev/pull/929))
- Invariant: For every combination of repository state (ready, archived, missing), GitHub installation state and workspace deletion state, starting repository setup (POST) and marking it ready (PATCH) give the same status and error text: 404, 400 or 409 for the known problem, and never an unexplained 500.
- Root cause: unmapped-error-code
- Test: `src/app/api/workspaces/[workspaceId]/repositories/[repositoryId]/onboarding/route.invariants.test.ts`, “repository setup > explains every known setup problem with the same client error, whether setup is started or marked ready”
  - With the bug back: `AssertionError: [`
- Note: The cluster entry names GET and POST; the route has no GET. The fix made POST use the mapping PATCH already had, so the test compares those two.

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

### 713e139a-1: A workspace with a revoked Vercel token could not reconnect

- Fix: [`713e139a`](https://github.com/anantjain-xyz/wallie-dev/commit/713e139ad5fe02c98685f94cac63d9a38ac773e6) ([#564](https://github.com/anantjain-xyz/wallie-dev/pull/564))
- Invariant: For every combination of target project and team, revoked or valid saved token and number of running sandboxes, replacing a saved Vercel connection with validated credentials succeeds when the target is the same project and team or the saved token still works, after every old sandbox is stopped and the cleanup is recorded for the old connection revision; otherwise nothing is saved.
- Root cause: cleanup-with-revoked-credential
- Test: `src/app/api/workspaces/[workspaceId]/sandbox-connections/[provider]/route.invariants.test.tsx`, “replacing a saved Vercel connection > succeeds for the same project and team even when the saved token was revoked, after stopping every old sandbox”
  - With the bug back: `AssertionError: [`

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

### 7ab0e438-1: Session creation had no rate limit

- Fix: [`7ab0e438`](https://github.com/anantjain-xyz/wallie-dev/commit/7ab0e438dc7352c372f65e4287762ce2ff2c65e7) ([#1298](https://github.com/anantjain-xyz/wallie-dev/pull/1298))
- Invariant: For every sequence of POST /api/sessions requests from several members and workspaces, no member starts more than RATE_LIMITS.sessionCreate.max sessions in one workspace within any window, a refused request writes nothing, and requests of other members or in other workspaces are never refused because of them (per server instance).
- Root cause: missing-rate-limit
- Test: `src/app/api/sessions/route.invariants.test.ts`, “POST /api/sessions > never lets one member of a workspace start more sessions in a minute than the limit, and never slows other members”
  - With the bug back: `Counterexample: [[{"caller":{"userId":"user-1","workspaceId":"22222222-2222-4222-8222-222222222222"},"pauseMs":0},{"caller":{"userId":"user-1","workspaceId":"22222222-2222-4222-8222-222222222222"},"pauseMs":0},{"caller"…`

### 841acebb-2: Readiness was checked only after the session was inserted

- Fix: [`841acebb`](https://github.com/anantjain-xyz/wallie-dev/commit/841acebb5cdb3af146d072a8f4e83a7fe43009dc) ([#271](https://github.com/anantjain-xyz/wallie-dev/pull/271))
- Invariant: For every POST /api/sessions to the default factory without a published definition, whatever the sandbox connection state and whichever of the requested, primary, onboarding and other repositories are active, archived or absent, a session is written exactly when the connection is usable and the repository allows it, and every refusal writes nothing. The repository allows it when the requested one is active or, with none requested, when any repository is active or neither the primary nor the onboarding repository exists.
- Root cause: validate-after-write
- Test: `src/app/api/sessions/route.invariants.test.ts`, “POST /api/sessions > writes a session only when the sandbox connection and the repository are ready”
  - With the bug back: `AssertionError: {"status":"connected","onboarding":"archived","other":"absent","primary":"absent"}: 1 writes, status 422`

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

### e0f1cda4-1: Timeline axis timestamps overlapped and were clipped

- Fix: [`e0f1cda4`](https://github.com/anantjain-xyz/wallie-dev/commit/e0f1cda4f614814e3728d33096b6669d0024c38e) ([#1105](https://github.com/anantjain-xyz/wallie-dev/pull/1105))
- Invariant: From a 120px track up, Timeline axis labels do not overlap or run past the track, and ticks are not cut short.
- Root cause: label-collision-ignores-text-width
- Test: `src/components/insights/timeline.invariants.test.tsx`, “Timeline axis invariants > never overlaps axis labels, runs them past the track or cuts a tick short, from 120px up”
  - With the bug back: `Counterexample: [{"end":1796040180000,"markers":[],"trackWidth":120}]`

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

### ff0c2ff4-2: Stale automation links ended in a 404

- Fix: [`ff0c2ff4`](https://github.com/anantjain-xyz/wallie-dev/commit/ff0c2ff4c58bbbe9340a8c7138e4be0b59e8a853) ([#824](https://github.com/anantjain-xyz/wallie-dev/pull/824))
- Invariant: For someone who can manage an active factory, no Automations page query in the tested parameters throws a 404; without lastFactory it shows Automations with a link back, or asks for a factory.
- Root cause: invalid-input-dead-end
- Test: `src/app/w/[workspaceSlug]/(app)/automations/page.invariants.test.tsx`, “Automations page > never answers a manager of a factory with a 404, only with Automations or a way back to it”
  - With the bug back: `Counterexample: [{"afterId":undefined,"automation":"69a90000-0000-4000-8000-000000000010","factory":"69a90000-0000-4000-8000-000000000030","historyBefore":undefined,"historyBeforeId":"00000000-0000-1000-8000-00000000000…`
