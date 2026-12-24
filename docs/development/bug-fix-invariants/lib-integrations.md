# Bug-fix invariants: Integrations, bots, factory and shared library code

How to read this: [README](README.md).

### 0566fa3e-5: A Vercel outage while saving was answered 422 as if the credentials were rejected

- Fix: [`0566fa3e`](https://github.com/anantjain-xyz/wallie-dev/commit/0566fa3e77cc862b12bdcde38185abaa0601ea8d) ([#1268](https://github.com/anantjain-xyz/wallie-dev/pull/1268))
- Invariant: For every pair of outcomes of the Vercel project check and sandbox check (HTTP errors, network errors, timeouts, unreadable bodies), saving the connection answers 422 exactly when Vercel answered 401 or 403 to either check or 404 to the project check, 200 when both passed, and 400 otherwise. A 200 answer passes the project check whatever its body.
- Root cause: outage-reported-as-rejection
- Test: `src/app/api/workspaces/[workspaceId]/sandbox-connections/[provider]/route.connections.invariants.test.ts`, “saving a Vercel sandbox connection > answers 422 exactly when Vercel refused the credentials: 401 or 403 from either check, or 404 for the project”
  - With the bug back: `Counterexample: [{"project":{"body":"html","status":200},"sandboxes":{"body":"valid","status":400}}]`

### 0644d55a-3: identityCount was limited by trials instead of requests

- Fix: [`0644d55a`](https://github.com/anantjain-xyz/wallie-dev/commit/0644d55a2c22cf61dafbd62d5a46decade9ebda2) ([#1024](https://github.com/anantjain-xyz/wallie-dev/pull/1024))
- Invariant: For any identity count, the frontier schema accepts it if and only if it is at most 400,000: 40 requests in each of 10,000 trials.
- Root cause: schema-bound-too-small
- Test: `src/lib/factory-benchmarks/frontier-contracts.invariants.test.ts`, “benchmark frontier invariants > accepts a distinct model identity for each of 40 requests in each of 10,000 trials, and no more”
  - With the bug back: `Counterexample: [399997]`

### 06e257ed-1: Two migrations share version 20260606000001

- Fix: [`06e257ed`](https://github.com/anantjain-xyz/wallie-dev/commit/06e257edd9c5bea52e0b7a1f9471f4f331f9cf03) ([#184](https://github.com/anantjain-xyz/wallie-dev/pull/184))
- Invariant: For every list of well-formed migration file names, checkMigrationNames reports exactly the files whose 14-digit version another file in the list shares; the files in supabase/migrations share none.
- Root cause: duplicate-identifier
- Test: `src/lib/verification/migration-hygiene.storage.invariants.test.ts`, “migration version uniqueness > reports every migration whose version another file shares, and no other, in any directory listing”
  - With the bug back: `Counterexample: [[{"name":"20260606000001_add_vercel_sandbox_connections.sql","shared":true},{"name":"20260606000001_no_screenshot_commits.sql","shared":true}]]`
- Note: The migration files of this fix were squashed into the baseline 20260422000000_init.sql. The test covers the guard that replaced the manual rename: the hygiene rule run by pnpm check:migrations.

### 093398cf-1: A malformed workflow directory cursor returned 404

- Fix: [`093398cf`](https://github.com/anantjain-xyz/wallie-dev/commit/093398cfba6c3604e624db1e94560d7cd85bc807) ([#821](https://github.com/anantjain-xyz/wallie-dev/pull/821))
- Invariant: Every q and after value a URL can carry (absent, repeated, over-long, with NUL or a lone surrogate, not a UUID) parses to a safe query or to needsReset, and every factory query resolves to the manageable factory it names or to none; neither throws or raises a 404.
- Root cause: invalid-input-dead-end
- Test: `src/lib/factory-workflows/directory.invariants.test.ts`, “workflow directory query invariants > turns every q and after a URL can carry into a safe query or a reset, and never throws”
  - With the bug back: `Counterexample: [{"sent":[],"usable":false},{"sent":[],"usable":false}]`
- Test: `src/features/factory-workflows/authoring-page-data.invariants.test.ts`, “workflow authoring scope invariants > resolves every factory query to the manageable factory it names, or to none, and never to a 404”
  - With the bug back: `Counterexample: [{"options":[],"query":[]}]`

### 0aa025cc-1: Draft configuration smoke never installs Node in a bare utility sandbox

- Fix: [`0aa025cc`](https://github.com/anantjain-xyz/wallie-dev/commit/0aa025cc781ef6d33492d73eb124268f82b9cc84) ([#963](https://github.com/anantjain-xyz/wallie-dev/pull/963))
- Invariant: For every provider, image Node version and bootstrap outcome, the smoke run provisions Node before checking it, passes when a suitable Node results, reports node_unavailable otherwise, and always stops the sandbox.
- Root cause: missing-runtime-bootstrap
- Test: `src/lib/factory-definitions/candidate-smoke-execution.invariants.test.ts`, “candidate smoke execution invariants > provisions Node in every acquired utility sandbox before checking it, and reports what the check finds”
  - With the bug back: `Counterexample: [{"provider":"e2b","node":null,"install":"works"},1]`

### 0c5b5d98-1: A lost lease aborted a model call that was billed anyway

- Fix: [`0c5b5d98`](https://github.com/anantjain-xyz/wallie-dev/commit/0c5b5d989ac9b825ad9d1e4b4e9173516a8717ed) ([#1305](https://github.com/anantjain-xyz/wallie-dev/pull/1305))
- Invariant: For any turn whose lease is lost during a model call (answer or summary, streamed or not), the call is not aborted and its usage is recorded.
- Root cause: abort-loses-billed-usage
- Test: `src/lib/bots/worker.invariants.test.ts`, “bot turn accounting invariants > never aborts a model call, an answer or a summary, streamed or not, when the lease is lost during it, and records its usage”
  - With the bug back: `Counterexample: [[{"input":1,"output":null,"cost":null},{"input":1,"output":null,"cost":null},{"input":1,"output":null,"cost":null},{"input":1,"output":null,"cost":null}],{"call":0,"summary":false},"canceled",false]`

### 0cc10ef0-1: Agent config stored arbitrary values

- Fix: [`0cc10ef0`](https://github.com/anantjain-xyz/wallie-dev/commit/0cc10ef0037cafdb57e6a5afc397d0b4781f0ff0) ([#53](https://github.com/anantjain-xyz/wallie-dev/pull/53))
- Invariant: For every submitted set of agent config values, the API stores it only if every value is in its documented range, list or syntax, and the run loader then returns the stored provider, model and effort; the database independently refuses every out-of-range limit, unknown provider or effort, and malformed model.
- Root cause: missing-input-validation
- Test: `src/app/api/agent-config/route.invariants.test.ts`, “agent-config route stores a submission only when every value is in its documented range, list or syntax, and runs then load it”
  - With the bug back: `Counterexample: [[{"key":"agent_provider","value":"anthropic_api","valid":false},{"key":"stall_timeout_ms","value":30000,"valid":true}]]`
- Test: `supabase/tests/agent_config_value_invariants.sql`, “the database stores a limit, provider, model or effort only when it is inside the documented range, list or syntax”
  - With the bug back: `(value,"concurrency_limit = -196066","stored: true") (value,"concurrency_limit = 1265330","stored: true")`
- Note: The CHECK is wider than the API for models (any slug, not only known families), so the two do not accept the same set; the test states only what is true. The API trims a value before checking it, so padded strings are not generated.

### 0d02c00f-1: Decryption accepted truncated authentication tags

- Fix: [`0d02c00f`](https://github.com/anantjain-xyz/wallie-dev/commit/0d02c00f7cdddd9af0387ba20c9b6fef912f0916) ([#1140](https://github.com/anantjain-xyz/wallie-dev/pull/1140))
- Invariant: For every v1 or v2 payload and every proper prefix of its authentication tag or IV, including the empty one, decryptSecretValue throws.
- Root cause: unchecked-crypto-parameter-length
- Test: `src/lib/secrets/crypto.invariants.test.ts`, “stored secrets > are refused when the authentication tag or the IV was cut to any shorter length”
  - With the bug back: `Counterexample: [{"encrypted":"v2.mvjeIq-nQJCICdZE.5w.0SuDNFkZACLOcmZKrETfUw","key":"!","text":" "}]`

### 0d02c00f-2: Decryption ignored extra payload parts

- Fix: [`0d02c00f`](https://github.com/anantjain-xyz/wallie-dev/commit/0d02c00f7cdddd9af0387ba20c9b6fef912f0916) ([#1140](https://github.com/anantjain-xyz/wallie-dev/pull/1140))
- Invariant: For every v1 or v2 payload and every non-empty list of dot-separated parts appended to it, empty parts included, decryptSecretValue throws.
- Root cause: lenient-payload-parsing
- Test: `src/lib/secrets/crypto.invariants.test.ts`, “stored secrets > are refused when anything follows the fourth part of the payload”
  - With the bug back: `Counterexample: [{"encrypted":"v2.JDSsWSq-wlqcSl40.vQ.049Yhnehk1w_XKM4oSSUYw","key":"!","text":" "},[""]]`

### 104a374d-2: Onboarding installed push, pr-feedback and land skills that contradict the publication policy

- Fix: [`104a374d`](https://github.com/anantjain-xyz/wallie-dev/commit/104a374d8be7ba0ee1bbdef7a0fe75fe7a2db952) ([#1153](https://github.com/anantjain-xyz/wallie-dev/pull/1153))
- Invariant: For every repository tree, setup installs none of push, pr-feedback and land, and removes such a file exactly when its bytes equal a version Wallie wrote.
- Root cause: contradictory-prompt-directives
- Test: `src/lib/repo-onboarding/planner.invariants.test.ts`, “repository onboarding planner invariants > never installs a retired skill, and deletes a retired file exactly when Wallie wrote its bytes”
  - With the bug back: `Counterexample: [{".agents/skills/workpad/SKILL.md":{"kind":"edited","content":"x---\nname: workpad\ndescription: Manage the single Wallie Workpad comment on a Linear issue.\n---\n\n# Workpad\n\nUse the Wallie Workpad a…`
- Test: `src/lib/repo-onboarding/server.invariants.test.ts`, “startRepositoryOnboarding invariants > opens a setup pull request that removes exactly the retired skill files Wallie wrote and adds none”
  - With the bug back: `Counterexample: [[{"path":".agents/skills/push/SKILL.md","body":"---\nname: push\ndescription: Push the branch and ensure a GitHub pull request exists.\n---\n\n# Push\n\nSteps:\n- Confirm validation passed on the latest…`

### 104a374d-3: Prompt renderer version not bumped when the rendered prompt changed

- Fix: [`104a374d`](https://github.com/anantjain-xyz/wallie-dev/commit/104a374d8be7ba0ee1bbdef7a0fe75fe7a2db952) ([#1153](https://github.com/anantjain-xyz/wallie-dev/pull/1153))
- Invariant: For each of the nine golden prompt cases, the SHA-256 of the prompt rendered at HEAD equals the one recorded for the current STAGE_PROMPT_RENDERER_VERSION.
- Root cause: version-not-bumped-with-content
- Test: `src/lib/prompt-templates/golden/prompt-golden.test.ts`, “rendered prompt goldens > changes rendered prompts only together with a renderer version bump”
  - With the bug back: `AssertionError: Rendered prompts changed at renderer version 11. Bump STAGE_PROMPT_RENDERER_VERSION, then run 'pnpm test src/lib/prompt-templates/golden -u'.: expected [ 'spec.first-draft', …(1) ] to deeply equal []`
- Note: The finite domain is all golden cases. The fix itself added this enumeration, which is the exact invariant, so the proof runs the existing test instead of a duplicate file with a second manifest to maintain.

### 170bcff5-1: Valid generated titles discarded by a two-second timeout

- Fix: [`170bcff5`](https://github.com/anantjain-xyz/wallie-dev/commit/170bcff52e2b0e80b5bda04bb97250a1d4c8dd4b) ([#1116](https://github.com/anantjain-xyz/wallie-dev/pull/1116))
- Invariant: For every valid title and every split of the response time between headers and body, a title that is complete in under 5 seconds is used and one that takes longer is dropped.
- Root cause: wrong-constant
- Test: `src/lib/sessions/generate-title.invariants.test.ts`, “generateSessionTitle > uses a valid title whenever the provider finishes its answer in under 5 seconds, and gives up after that”
  - With the bug back: `Counterexample: ["a",2001,0]`

### 170bcff5-2: Title generation failures all logged the same reason

- Fix: [`170bcff5`](https://github.com/anantjain-xyz/wallie-dev/commit/170bcff52e2b0e80b5bda04bb97250a1d4c8dd4b) ([#1116](https://github.com/anantjain-xyz/wallie-dev/pull/1116))
- Invariant: For every HTTP error status and every unusable answer (not JSON, wrong shape, unfinished, empty or too long, not a plain line) the one log entry names that status or that reason.
- Root cause: error-detail-lost
- Test: `src/lib/sessions/generate-title.invariants.test.ts`, “generateSessionTitle > logs the HTTP status or the exact reason the answer was unusable for every refused or invalid answer”
  - With the bug back: `Counterexample: [{"answer":() => new Response(text),"logged":{"failureCategory":"response","responseReason":"json"}}]`

### 181a4ac1-1: Cursor model id auto-smart is rejected

- Fix: [`181a4ac1`](https://github.com/anantjain-xyz/wallie-dev/commit/181a4ac10a1a86155162162fade568eb06a8fff8) ([#389](https://github.com/anantjain-xyz/wallie-dev/pull/389))
- Invariant: For every well-formed lowercase suffix that keeps the id within 100 characters, the Cursor model ids auto and auto-&lt;suffix> pass both the save validation and the Cursor provider match.
- Root cause: allowlist-too-narrow
- Test: `src/lib/agent-config/contracts.invariants.test.ts`, “agent config contracts accepts auto and every well-formed lowercase auto-&lt;suffix> model for Cursor”
  - With the bug back: `Counterexample: ["a",false]`
- Note: The live Cursor catalog is remote, so the generated class is the auto family that the fix opened.

### 20e13186-2: Signing in from a review link drops the linked artifact and revision

- Fix: [`20e13186`](https://github.com/anantjain-xyz/wallie-dev/commit/20e1318614f28c86dffe7a4a711441f6c8166b6c) ([#681](https://github.com/anantjain-xyz/wallie-dev/pull/681))
- Invariant: For every workspace, session and exact review target, the link opened while signed out leads through the proxy, the login path and the sign-in check back to the same session and the same target.
- Root cause: redirect-drops-query
- Test: `src/lib/sessions/review-link-sign-in.invariants.test.ts`, “an exact review link opened while signed out > leads back to the same session and the same review target after sign-in”
  - With the bug back: `Counterexample: ["0",1,{"artifactId":"00000000-0000-1000-8000-000000000000","artifactVersion":1,"clarificationId":null,"reviewRevision":0,"stageId":"00000000-0000-1000-8000-000000000000","stageSlug":"0"}]`

### 2242e68d-1: Expensive routes had no rate limit

- Fix: [`2242e68d`](https://github.com/anantjain-xyz/wallie-dev/commit/2242e68d68ac9543194fbee275436f34c2c14cbf) ([#48](https://github.com/anantjain-xyz/wallie-dev/pull/48))
- Invariant: For every schedule of requests to one server instance, the run-retry and stage approve/reject routes start work for at most their cap per workspace member in any 60 seconds, and a refused request starts none.
- Root cause: missing-rate-limit
- Test: `src/lib/rate-limit.invariants.test.ts`, “rate limited routes run retry starts work for at most its cap (10) of one member's requests in any minute, and none for a refused one”
  - With the bug back: `Counterexample: [[{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapM…`
- Test: `src/lib/rate-limit.invariants.test.ts`, “rate limited routes stage approval starts work for at most its cap (30) of one member's requests in any minute, and none for a refused one”
  - With the bug back: `Counterexample: [[{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapM…`
- Test: `src/lib/rate-limit.invariants.test.ts`, “rate limited routes stage rejection starts work for at most its cap (30) of one member's requests in any minute, and none for a refused one”
  - With the bug back: `Counterexample: [[{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapMs":0},{"caller":0,"gapM…`
- Note: The limiter counts in memory, so the cap holds per server instance; that is what is asserted. Of the other routes in the fix, POST /api/agent-runs was removed by 1555ef0a8 (#338); its successor POST /api/sessions got its own limiter in a separate fix (7ab0e438, #1298). a265929a2 (#67) removed the Slack route and its limits, and the connector route added in a7936509c (#808) has no request limiter to test. Routes without a limit that were read are under elsewhere.

### 24febae2-1: Deleting a workspace orphans its running sandboxes

- Fix: [`24febae2`](https://github.com/anantjain-xyz/wallie-dev/commit/24febae22ef14f7165b98bef044369637dc7330e) ([#229](https://github.com/anantjain-xyz/wallie-dev/pull/229))
- Invariant: For every workspace deletion, all sandboxes recorded by its runs, capability checks and Codex sign-ins whose provider connection is still stored are stopped before finish_workspace_deletion removes the workspace row and its credentials.
- Root cause: owner-deleted-before-resource
- Test: `src/lib/workspaces/deletion.invariants.test.ts`, “workspace deletion > stops every sandbox its runs, checks and sign-ins recorded with a connected provider before the workspace row and credentials are deleted”
  - With the bug back: `Counterexample: [[{"provider":"e2b","refuses":false,"owner":{"table":"sandbox_capability_checks","state":["","running"]}}]]`

### 25b8f730-2: Saved workflow references outside the first catalog page looked missing

- Fix: [`25b8f730`](https://github.com/anantjain-xyz/wallie-dev/commit/25b8f73015decd81f28e88ee97ae7a3950e861cd) ([#818](https://github.com/anantjain-xyz/wallie-dev/pull/818))
- Invariant: For every set of pins in a saved graph, the editor catalog lists each accessible pinned prompt, approver, profile and writer grant with its label, adds nothing else, and keeps the first page and next cursors unchanged.
- Root cause: picker-bound-to-page
- Test: `src/lib/factory-workflows/reference-catalog.invariants.test.ts`, “workflow reference catalog invariants > lists every accessible reference a saved graph pins with its label, wherever it falls in the pages, and leaves the page and cursors alone”
  - With the bug back: `Counterexample: [{"prompts":[0],"approvers":[],"profiles":[],"writers":[]}]`

### 2f9e0d55-4: Cloudflare worker logs omitted the error

- Fix: [`2f9e0d55`](https://github.com/anantjain-xyz/wallie-dev/commit/2f9e0d555b8392220abd5067e38babb524dc9fb1) ([#1172](https://github.com/anantjain-xyz/wallie-dev/pull/1172))
- Invariant: For every database call that fails, and every Workflow creation that leaves no instance, while the Cloudflare dispatcher delivers work or recovers an attempt, the logged or thrown error carries the underlying reason; for every error that a maintenance task, maintenance start, dispatch batch or canonical PR drain throws, the log line carries its message and its cause; and those log lines carry no credential. Log lines keep the first 500 characters.
- Root cause: dropped-error-cause
- Test: `src/worker/cloudflare/dispatch.invariants.test.ts`, “Cloudflare dispatch failures > reports the underlying reason of any failed database call or unconfirmed Workflow creation, without its credentials, for every kind of dispatch work”
  - With the bug back: `Counterexample: ["database said aaaa aaaa","ghs_aaaaAaAAAaAA0Aa0a000aaaA0A0aAaAaAa0a"]`
- Test: `cloudflare/tests/maintenance-reporting.invariants.test.ts`, “Cloudflare maintenance reporting > logs the redacted error and cause of every maintenance task that fails, whichever tasks fail together”
  - With the bug back: `Counterexample: [["model catalog refresh"],[{"reasons":["reason aaaa aaaa","reason aaaa aaaa"],"token":"ghs_a0aaA000aaaa0AAaAAa000AA00AaaA00AAAa","error":new Error("reason aaaa aaaa")}]]`
- Test: `cloudflare/tests/maintenance-reporting.invariants.test.ts`, “Cloudflare maintenance reporting > logs the redacted error and cause when starting maintenance, a dispatch batch or a pull request drain fails”
  - With the bug back: `Counterexample: [["maintenance"],{"reasons":["reason aaaa aaaa","reason aaaa aaaa"],"token":"ghs_AaAa00a00aA0AaAAAAa0aA0A0A00a00aaA00","error":new Error("reason aaaa aaaa")}]`
- Note: Three tests: dispatch.ts (every call that dispatchWork and recoverAttempt make) and two for the catch blocks in cloudflare/index.ts. The Workflow attempt and sign-in steps are outside the claim; see elsewhere.

### 2f9e0d55-7: Exact review rule list bypassed the prompt trust boundary

- Fix: [`2f9e0d55`](https://github.com/anantjain-xyz/wallie-dev/commit/2f9e0d555b8392220abd5067e38babb524dc9fb1) ([#1172](https://github.com/anantjain-xyz/wallie-dev/pull/1172))
- Invariant: For every rule list, reviewer prompt, diff and prior finding, the system message the exact review runtime sends is exactly the trusted values that crossed verifyPromptBoundary, the user message exactly the untrusted ones, and the declared rules are one of the trusted values.
- Root cause: untrusted-data-in-trusted-prompt
- Test: `src/lib/factory-workflows/exact-review-runtime.invariants.test.ts`, “exact review runtime invariants > builds each message only from classified values that crossed the prompt boundary, with trusted values alone in the system message”
  - With the bug back: `Counterexample: [{"ruleIds":["a"],"promptMd":"Review for .","diff":"","prior":null}]`

### 3389a846-1: A failed invitation email undid a concurrent change to the invitation

- Fix: [`3389a846`](https://github.com/anantjain-xyz/wallie-dev/commit/3389a84688ba407f0dfc18ab01986b5ae52c7a34) ([#555](https://github.com/anantjain-xyz/wallie-dev/pull/555))
- Invariant: For every interleaving of invites, resends, revocations and acceptances of one invitation, a token rotation or its undo changes the row only while it is pending and still carries a token hash that the same request read or wrote.
- Root cause: missing-optimistic-concurrency-token
- Test: `src/lib/workspace-invitations/persistence.invariants.test.ts`, “workspace invitation delivery > for every interleaving of invites, resends, revocations and acceptances, a rotation or its undo changes only a pending invitation still carrying a token that request read or wrote”
  - With the bug back: `Counterexample: [schedulerFor()'`

### 36d42545-1: Model calls of attempts that lost their lease were never metered

- Fix: [`36d42545`](https://github.com/anantjain-xyz/wallie-dev/commit/36d4254568599dfb4c2c7f4f6d2aeca4461dfcd1) ([#1299](https://github.com/anantjain-xyz/wallie-dev/pull/1299))
- Invariant: For any turn, a ledger row is opened before every model call, every answered call's row is completed with the usage the answer reported even when the attempt then loses its lease or fails, and a bot's usage in a window sums every call begun in it, of finished and lost attempts alike.
- Root cause: usage-recorded-only-on-success
- Test: `supabase/tests/bot_usage_invariants.sql`, “a bot's usage in any window sums every model call begun in it, of finished and lost attempts alike”
  - With the bug back: `have: 37 want: 0`
- Test: `src/lib/bots/worker.invariants.test.ts`, “bot turn accounting invariants > opens a ledger row before every model call and completes it with that call's usage, wherever the attempt then loses its lease or fails”
  - With the bug back: `Counterexample: [[{"input":1,"output":null,"cost":null},{"input":1,"output":null,"cost":null},{"input":1,"output":null,"cost":null},{"input":1,"output":null,"cost":null},{"input":1,"output":null,"cost":null}],0,false,nu…`

### 3a1fa312-3: SQL parity check accepted regex bounds Postgres cannot compile

- Fix: [`3a1fa312`](https://github.com/anantjain-xyz/wallie-dev/commit/3a1fa312e2c6d26c96b3c0c1a64f200dd81ffbe4) ([#1011](https://github.com/anantjain-xyz/wallie-dev/pull/1011))
- Invariant: For every repetition bound from 0 to 1,000, the SQL parity check accepts a model id pattern with that bound if and only if the bound is at most 255, the largest Postgres compiles.
- Root cause: validator-weaker-than-target
- Test: `src/lib/factory-benchmarks/inference-providers.sql-parity.invariants.test.ts`, “inference provider SQL parity invariants > accepts a repetition bound exactly when Postgres can compile it, for every bound up to 1,000”
  - With the bug back: `AssertionError: expected [ +0, 1, 2, 3, 4, 5, 6, 7, 8, …(992) ] to deeply equal [ +0, 1, 2, 3, 4, 5, 6, 7, 8, …(247) ]`
- Note: The pattern is private to an existing test file, which could not be edited, so the test reads the regular expression from that file and runs it.

### 3e2dc560-3: Email links and metadata use a wrong or hard-coded origin

- Fix: [`3e2dc560`](https://github.com/anantjain-xyz/wallie-dev/commit/3e2dc56058d842a2ab43547bc0815f3130be48ff) ([#181](https://github.com/anantjain-xyz/wallie-dev/pull/181))
- Invariant: For every configured app URL and every request host, sign-in, invitation and resent-invitation email links and the page metadata base have the configured app origin, and normalizeNextPath keeps an absolute URL only when it is on that origin.
- Root cause: hard-coded-origin
- Test: `src/lib/app-url.invariants.test.ts`, “the configured app address is the origin of every sign-in email link, whatever host served the request”
  - With the bug back: `Counterexample: [{"appOrigin":"https://a.example","suffix":"","requestOrigin":"https://a.test"}]`
- Test: `src/lib/app-url.invariants.test.ts`, “the configured app address is the origin of every new invitation link, whatever host served the request”
  - With the bug back: `Counterexample: [{"appOrigin":"https://a.test","suffix":"","requestOrigin":"https://a.test:8443"},false]`
- Test: `src/lib/app-url.invariants.test.ts`, “the configured app address is the origin of every resent invitation link, whatever host served the request”
  - With the bug back: `Counterexample: [{"appOrigin":"https://a.example","suffix":"","requestOrigin":"https://a.test"},false]`
- Test: `src/lib/app-url.invariants.test.ts`, “the configured app address is the base of every page's metadata links”
  - With the bug back: `Counterexample: [{"appOrigin":"https://a.example","suffix":"","requestOrigin":"https://a.example"}]`
- Test: `src/lib/auth.invariants.test.ts`, “normalizeNextPath keeps an absolute URL's path exactly when its origin is the configured app origin”
  - With the bug back: `Counterexample: ["https://a.test","https://a.test:8443","/"]`

### 4056c414-3: Unreadable Linear routing config silently became the defaults

- Fix: [`4056c414`](https://github.com/anantjain-xyz/wallie-dev/commit/4056c414fa32dcfe80589434bb3fd014da5cd88d) ([#543](https://github.com/anantjain-xyz/wallie-dev/pull/543))
- Invariant: For every set of workspaces whose routing row is valid, missing, malformed or unreadable, the sweep applies transitions exactly in the workspaces with a valid configuration.
- Root cause: error-treated-as-default
- Test: `src/worker/reconciler.definitions.invariants.test.ts`, “reconcileLinearState invariants > applies no transition in a workspace whose routing configuration cannot be read or parsed, and still sweeps the others”
  - With the bug back: `Counterexample: [[{"routing":{"kind":"error"},"state":{"name":"Backlog","type":"backlog"}}]]`

### 41a704a8-1: Recovered publication acknowledgements and adoptions were invisible

- Fix: [`41a704a8`](https://github.com/anantjain-xyz/wallie-dev/commit/41a704a82899978c210589f85a37a0e7b389d553) ([#1163](https://github.com/anantjain-xyz/wallie-dev/pull/1163))
- Invariant: For every publication acknowledged by recoverAttempt or adopted by a drain that does not act for its own attempt, exactly one recovery event is emitted, and none otherwise; Node reconciliation and Cloudflare maintenance log each adoption event.
- Root cause: silent-partial-recovery
- Test: `src/worker/cloudflare/dispatch.invariants.test.ts`, “Cloudflare dispatch failures > emits exactly one recovery event when it acknowledges an attempt that published, and none otherwise”
  - With the bug back: `Counterexample: ["success",true,false,"00000000-0000-1000-8000-000000000000",1]`
- Test: `src/lib/worker/recovery-events.invariants.test.ts`, “recovered publications > a checkpoint drain returns one recovery event per publication it adopts for others, and none for an attempt's own”
  - With the bug back: `Counterexample: [[true],false,0]`
- Test: `src/lib/worker/recovery-events.invariants.test.ts`, “recovered publications > the Node worker's reconciliation logs one recovery event per publication it adopts”
  - With the bug back: `Counterexample: [[true]]`
- Test: `cloudflare/tests/maintenance-reporting.invariants.test.ts`, “Cloudflare maintenance reporting > logs every recovery event a checkpoint publication drain returns”
  - With the bug back: `Counterexample: [[{"event":"publication_adoption_recovered","publicationAttemptCount":2,"workspaceId":"workspace","sessionId":"00000000-0000-1000-8000-000000000000","jobId":"00000000-0000-1000-8000-000000000000","attemp…`
- Note: The stall sweep interval inside main() of src/worker/index.ts also emits adoption events and is not reachable from a test: main() starts the whole daemon and exports nothing.

### 41a704a8-5: Join worker error lost its original cause

- Fix: [`41a704a8`](https://github.com/anantjain-xyz/wallie-dev/commit/41a704a82899978c210589f85a37a0e7b389d553) ([#1163](https://github.com/anantjain-xyz/wallie-dev/pull/1163))
- Invariant: Whatever the join claim throws, the generic error the join worker rethrows carries that value as its cause, both for a failed dispatch and for a release deferral that could not be verified.
- Root cause: dropped-error-cause
- Test: `src/lib/factory-workflows/join-worker-runtime.definitions.invariants.test.ts`, “workflow join worker invariants > keeps whatever the claim threw as the cause of every generic join error”
  - With the bug back: `Counterexample: [new Error(""),false]`

### 42064fe5-1: Missing agent provider shows blank while runs use Codex

- Fix: [`42064fe5`](https://github.com/anantjain-xyz/wallie-dev/commit/42064fe56c7d76abc5aa69cc1cad1928b0ae776b) ([#373](https://github.com/anantjain-xyz/wallie-dev/pull/373))
- Invariant: For every stored agent_provider value, Settings and onboarding resolve to the provider a run uses, or to no supported provider when the run refuses it; when none is stored, the next save of any setting in either editor writes the shown one.
- Root cause: ui-runtime-default-drift
- Test: `src/lib/agent-config/drafts.invariants.test.ts`, “agent config drafts shows the provider that runs use for every stored value that runs accept”
  - With the bug back: `Counterexample: [""]`
- Test: `src/lib/agent-config/drafts.invariants.test.ts`, “agent config drafts saves the shown provider when none is stored, and leaves a stored one alone”
  - With the bug back: `Counterexample: [""]`
- Test: `src/features/settings/agent-config-section.invariants.test.tsx`, “agent settings model field shows Codex when no provider is stored, and writes it with the next save of any other setting”
  - With the bug back: `Counterexample: [undefined,0]`
- Test: `src/features/onboarding/steps/runtime-step-model.invariants.test.tsx`, “runtime step shows Codex when no provider is stored, and writes it with the next save of any other setting”
  - With the bug back: `Counterexample: [undefined,0]`

### 44be8cf9-1: Queued runs were stamped with a stub model

- Fix: [`44be8cf9`](https://github.com/anantjain-xyz/wallie-dev/commit/44be8cf96e8aafe6cd325549bde8d373d700d6bd) ([#47](https://github.com/anantjain-xyz/wallie-dev/pull/47))
- Invariant: For every workspace agent configuration, a run or retry queued for a session without a pinned definition carries exactly the provider and model that loadWorkspaceAgentConfig gives the runner.
- Root cause: hardcoded-placeholder-value
- Test: `src/lib/wallie/service.invariants.test.ts`, “queued run invariants > queues every unpinned run and retry with the provider and model its workspace configured for the runner”
  - With the bug back: `Counterexample: [{"saved":"codex","canonical":"codex"},undefined,undefined,"manual_retry"]`

### 45a7760f-2: Secrets key derived with unsalted SHA-256

- Fix: [`45a7760f`](https://github.com/anantjain-xyz/wallie-dev/commit/45a7760f4499793c83a87d62da78666b699c105d) ([#45](https://github.com/anantjain-xyz/wallie-dev/pull/45))
- Invariant: For every configured key and non-empty plaintext, the stored ciphertext does not open under the plain SHA-256 of the key, it decrypts to the plaintext, and so does a legacy v1 payload written under that hash.
- Root cause: weak-key-derivation
- Test: `src/lib/secrets/crypto.invariants.test.ts`, “stored secrets > are encrypted under a key other than the plain SHA-256 of the configured one, and every non-empty secret decrypts, legacy v1 payloads included”
  - With the bug back: `Counterexample: ["!"," "]`
- Note: The empty plaintext is excluded: its payload has an empty part, which decryptSecretValue refuses.

### 49448449-1: Capability probe passed on empty output

- Fix: [`49448449`](https://github.com/anantjain-xyz/wallie-dev/commit/494484493f689c5c0690cf1744eb884e107a4aa2) ([#116](https://github.com/anantjain-xyz/wallie-dev/pull/116))
- Invariant: For every combination of exit codes and (single-stream) outputs of the probe commands, git, node, packageManager, agentCli and playwrightPackage are ok only when their command exits 0 with visible output; only the Chromium install and the screenshot may succeed silently.
- Root cause: missing-evidence-treated-as-success
- Test: `src/lib/sandbox-capabilities/probe-results.invariants.test.ts`, “probeSandboxCapabilities > reports a tool as present only when its command exits 0 and prints something; only the Chromium install and the screenshot may succeed silently”
  - With the bug back: `Counterexample: [{"git":{"code":1,"stderr":"","stdout":"!"},"node":{"code":1,"stderr":"","stdout":"!"},"packageManager":{"code":0,"stderr":"","stdout":""},"agentCli":{"code":0,"stderr":"","stdout":"!"},"playwrightCheck"…`

### 4e9ee92a-1: OpenCode model aliases rejected by both validators

- Fix: [`4e9ee92a`](https://github.com/anantjain-xyz/wallie-dev/commit/4e9ee92a9c20f1a6e9b36f9761d8b8fe2f46cd4b) ([#969](https://github.com/anantjain-xyz/wallie-dev/pull/969))
- Invariant: For every well-formed OpenCode id with one ~ at the start of its model part, the TypeScript parser, the SQL provider function and the database CHECK accept it with the same provider, and a ~ anywhere else is refused.
- Root cause: validator-stricter-than-provider
- Test: `src/lib/agent-config/contracts.invariants.test.ts`, “agent config contracts accepts an alias marker only at the start of the model part, and keeps it in the parsed id”
  - With the bug back: `Counterexample: [{"providerId":"opencode","modelId":"a"},"a",false]`
- Test: `supabase/tests/agent_config_value_invariants.sql`, “an OpenCode model id with any provider, any segments and an optional alias marker yields its provider”
  - With the bug back: `(provider,bzya9_8_c-9/~bx9cc9b,"read as null") (provider,1ya899/~19a8b0y._b,"read as null")`
- Test: `supabase/tests/agent_config_value_invariants.sql`, “an OpenCode model id with any provider, any segments and an optional alias marker can be stored”
  - With the bug back: `(model,bzya9_8_c-9/~bx9cc9b,refused) (model,1ya899/~19a8b0y._b,refused)`

### 4f6dd052-1: Expired or malformed sessions were treated as server errors

- Fix: [`4f6dd052`](https://github.com/anantjain-xyz/wallie-dev/commit/4f6dd0522e2b70604ced908d57dcd1eae0a559ed) ([#274](https://github.com/anantjain-xyz/wallie-dev/pull/274))
- Invariant: For each of seven listed error codes, five message phrases and two error class names that mean an unusable session, that signal alone makes both session lookups return null; listed outage codes and neutral errors are rethrown.
- Root cause: enum-not-exhaustive
- Test: `src/lib/supabase/auth.invariants.test.ts`, “Supabase session lookup errors > signs out on every unusable-session error code alone, and surfaces outage codes”
  - With the bug back: `Counterexample: ["",400]`
- Test: `src/lib/supabase/auth.invariants.test.ts`, “Supabase session lookup errors > signs out on every unusable-session message alone, whatever text surrounds it”
  - With the bug back: `Counterexample: ["","",400]`
- Test: `src/lib/supabase/auth.invariants.test.ts`, “Supabase session lookup errors > signs out on every unusable-session error class alone, even when its code and message are lost”
  - With the bug back: `Counterexample: [""]`

### 4fc30fdf-1: Telemetry reported every Workspace page as /redacted

- Fix: [`4fc30fdf`](https://github.com/anantjain-xyz/wallie-dev/commit/4fc30fdf0d56791aba3fd80142bd0cef2ec5ac57) ([#1226](https://github.com/anantjain-xyz/wallie-dev/pull/1226))
- Invariant: For every page under src/app/w/[workspaceSlug]/(app)/workspace and every workspace slug, routeTemplateForPath returns that page's template with the slug replaced; every other path of one to three non-empty segments below /workspace/ is redacted.
- Root cause: route-allowlist-not-updated
- Test: `src/lib/telemetry/privacy.invariants.test.ts`, “telemetry routes of the Workspace area > reports every Workspace area page as its own template for every workspace slug”
  - With the bug back: `Counterexample: ["workspace",""]`

### 5129ee7c-1: Session creation can commit against a different factory activation than the one it validated

- Fix: [`5129ee7c`](https://github.com/anantjain-xyz/wallie-dev/commit/5129ee7c8fe2cb780223eed08ecd352c626dc56c) ([#669](https://github.com/anantjain-xyz/wallie-dev/pull/669))
- Invariant: For every pair of the definition validated by createSessionCommand and the one active when the row is inserted (none, or any digest), with or without a request id, the default factory admits the session exactly when both are the same.
- Root cause: check-then-act-race
- Test: `src/lib/sessions/creation-command-admission.invariants.test.ts`, “createSessionCommand > admits a session only under the factory definition it validated, no active definition included, whatever is published before the insert”
  - With the bug back: `AssertionError: {"atCommit":"digest-a","entry":{"factory":false,"request":false},"validated":null}: expected { admitted: [ 'digest-a' ], ok: true } to deeply equal { admitted: [], ok: false }`
- Test: `supabase/tests/session_definition_confirmation_invariants.sql`, “a session is created when the definition active at commit, or its absence, is the one the caller validated”
  - With the bug back: `(1,"","","P0003 The active factory definition changed.") Looks like you failed 1 test of 2`
- Note: The commit side is supabase/tests/session_definition_confirmation_invariants.sql, which confirms every published, foreign and empty digest against workspaces with zero to three activations.

### 59078752-1: Saving agent settings pinned today's recommended model and stopped the workspace following it

- Fix: [`59078752`](https://github.com/anantjain-xyz/wallie-dev/commit/5907875205fe48944a3c7b5def2cf27e6e21e598) ([#1248](https://github.com/anantjain-xyz/wallie-dev/pull/1248))
- Invariant: For every provider and draft model with no stored model, the draft counts as following the recommendation, and is not saved, exactly when it equals that provider's recommended id; saving recommended defaults never writes a model.
- Root cause: default-persisted-as-user-choice
- Test: `src/lib/agent-config/drafts.invariants.test.ts`, “agent config drafts treats a draft as following the recommendation exactly when no model is stored and it shows that provider's recommended one”
  - With the bug back: `Counterexample: [undefined,"auto","","cursor"]`
- Test: `src/features/settings/agent-config-section.invariants.test.tsx`, “agent settings model field saves a model only when it differs from the chosen provider's recommendation, if none was saved”
  - With the bug back: `Counterexample: ["codex","claude-code",undefined]`
- Test: `src/features/onboarding/steps/runtime-step-model.invariants.test.tsx`, “runtime step follows the recommendation through every provider change and never saves it when no model was saved”
  - With the bug back: `Counterexample: ["codex",["claude-code"]]`
- Test: `src/app/api/agent-config/route.invariants.test.ts`, “agent-config route saves recommended defaults without ever writing a model”
  - With the bug back: `Counterexample: [{},undefined]`

### 595ab79b-2: Nested conditionals in prompt templates leaked raw syntax

- Fix: [`595ab79b`](https://github.com/anantjain-xyz/wallie-dev/commit/595ab79bee3c62d55790be4519ee71d1b86ecb15) ([#1143](https://github.com/anantjain-xyz/wallie-dev/pull/1143))
- Invariant: For every well-nested conditional template, the output is exactly the enabled branches in order and contains no conditional tag.
- Root cause: regex-parses-nested-structure
- Test: `src/lib/prompt-templates/render.invariants.test.ts`, “renderTemplate invariants > renders exactly the enabled branches of every well-nested conditional and leaves no conditional tag”
  - With the bug back: `Counterexample: [{"source":"{{#if no}}{{#if no}}<0>{{/if}}<0>{{/if}}","expected":""}]`

### 5b1848f8-2: Settings baseline picks a repository or pipeline that belongs to another factory

- Fix: [`5b1848f8`](https://github.com/anantjain-xyz/wallie-dev/commit/5b1848f8fc858bc1f8afdfe86d1378094b7c843f) ([#670](https://github.com/anantjain-xyz/wallie-dev/pull/670))
- Invariant: For every workspace with several factories and no stored definition, each factory's settings baseline names a pipeline of that factory with its live stages (the default factory: its default pipeline) and a connected, unarchived repository of that factory; it is absent when either is missing.
- Root cause: missing-factory-scope
- Test: `src/lib/factory-definitions/settings.invariants.test.ts`, “factory settings baseline invariants > starts every factory without a stored definition from its own connected repository and a pipeline with a live stage, or not at all”
  - With the bug back: `Counterexample: [[{"repositories":[],"pipelines":[[false]]},{"repositories":[],"pipelines":[[]]},{"repositories":[{"name":"api","archived":false,"connected":true}],"pipelines":[[]]}],{"primary":0,"selected":0}]`

### 5cb4f7de-1: Credential removal deletes a newer credential saved elsewhere

- Fix: [`5cb4f7de`](https://github.com/anantjain-xyz/wallie-dev/commit/5cb4f7de22f2b9fa68eedfefaadd8fd8e4e7e7d6) ([#927](https://github.com/anantjain-xyz/wallie-dev/pull/927))
- Invariant: For every sequence of saves, Codex refreshes, opened dialogs and removals across tabs, each of the five personal credential DELETE routes deletes the row only if the request names exactly the stored generation (and version for Codex).
- Root cause: missing-optimistic-concurrency
- Test: `src/lib/agent-credentials/remove-personal.invariants.test.ts`, “removing a personal credential deletes the stored Claude Code credential only when it is the exact one the person confirmed”
  - With the bug back: `Counterexample: [[{"kind":"open","tab":0},{"kind":"save"},{"kind":"remove","tab":0}]]`
- Test: `src/lib/agent-credentials/remove-personal.invariants.test.ts`, “removing a personal credential deletes the stored Codex credential only when it is the exact one the person confirmed”
  - With the bug back: `Counterexample: [[{"kind":"open","tab":0},{"kind":"save"},{"kind":"remove","tab":0}]]`
- Test: `src/lib/agent-credentials/remove-personal.invariants.test.ts`, “removing a personal credential deletes the stored Cursor credential only when it is the exact one the person confirmed”
  - With the bug back: `Counterexample: [[{"kind":"open","tab":0},{"kind":"save"},{"kind":"remove","tab":0}]]`
- Test: `src/lib/agent-credentials/remove-personal.invariants.test.ts`, “removing a personal credential deletes the stored OpenCode credential only when it is the exact one the person confirmed”
  - With the bug back: `Counterexample: [[{"kind":"open","tab":0},{"kind":"save"},{"kind":"remove","tab":0}]]`
- Test: `src/lib/agent-credentials/remove-personal.invariants.test.ts`, “removing a personal credential deletes the stored OpenCode provider credential only when it is the exact one the person confirmed”
  - With the bug back: `Counterexample: [[{"kind":"open","tab":0},{"kind":"save"},{"kind":"remove","tab":0}]]`
- Note: Covers the DELETE routes. That the database gives every replaced API key a new generation, which the in-memory table assumes, is proven for the same commit in the personal credential pgTAP file.

### 5d6452b7-1: Git fixture tests rewrote the real repository during a push

- Fix: [`5d6452b7`](https://github.com/anantjain-xyz/wallie-dev/commit/5d6452b7e1ae3b71035cd4a4cdb59250289d15dc) ([#1216](https://github.com/anantjain-xyz/wallie-dev/pull/1216))
- Invariant: For every subset of the variables that git rev-parse --local-env-vars lists, except the three that inject configuration (GIT_CONFIG, GIT_CONFIG_COUNT, GIT_CONFIG_PARAMETERS), a git fixture run in a temp directory by a Vitest test or a check:changed step leaves the repository those variables name unchanged.
- Root cause: inherited-environment-leak
- Test: `src/lib/verification/git-environment.invariants.test.ts`, “git fixtures under a hook's environment > a Vitest fixture leaves the pushed repository unchanged for every repository-binding variable, alone or combined”
  - With the bug back: `Counterexample: [["GIT_DIR"]]`
- Test: `src/lib/verification/git-environment.invariants.test.ts`, “git fixtures under a hook's environment > a check:changed step leaves the pushed repository unchanged for every inherited binding”
  - With the bug back: `Counterexample: [[]]`

### 64bb3455-4: The preview of a short secret was the secret itself

- Fix: [`64bb3455`](https://github.com/anantjain-xyz/wallie-dev/commit/64bb345533e5fe063364812057160e004c2cf55d) ([#554](https://github.com/anantjain-xyz/wallie-dev/pull/554))
- Invariant: For every non-blank secret of at most six characters (UTF-16 units, after trimming) the preview is one fixed mask, and for every longer secret the preview depends only on its last six characters.
- Root cause: sensitive-data-in-preview
- Test: `src/lib/secrets/crypto.invariants.test.ts`, “buildSecretPreview > never tells a secret apart from others: all of up to six characters share one mask, and longer ones differ only by their last six”
  - With the bug back: `Counterexample: ["\u0000","\u000e",""]`
- Note: Stated as indistinguishability because 'the preview never contains the secret' is literally false at HEAD for a value such as '.abcdef' (preview '...abcdef'), which still does not reveal which secret it was.

### 66e300de-2: Capability check failed on probes the workspace did not need

- Fix: [`66e300de`](https://github.com/anantjain-xyz/wallie-dev/commit/66e300de157857e53912719f889c3aee36e65242) ([#312](https://github.com/anantjain-xyz/wallie-dev/pull/312))
- Invariant: For every provider, agent and report over the eight probes (ok, failed or missing), the report succeeds exactly when the seven common probes are ok and, for Codex, the external sandbox probe is ok too.
- Root cause: overbroad-requirement
- Test: `src/lib/sandbox-capabilities/probe-results.invariants.test.ts`, “capabilityReportSucceeded > depends only on the seven common probes, plus the external sandbox probe for Codex, for every provider, agent and report”
  - With the bug back: `AssertionError: expected [ Array(3) ] to deeply equal []`
- Note: Exhaustive: 3^8 reports x 3 providers x 5 agents.

### 6722ccf3-1: Turn context counted instructions in UTF-16 units while the database counts characters

- Fix: [`6722ccf3`](https://github.com/anantjain-xyz/wallie-dev/commit/6722ccf3e55a03bee7c3ab604e71908e4d4fbade) ([#1294](https://github.com/anantjain-xyz/wallie-dev/pull/1294))
- Invariant: For any instructions, the bot turn context schema accepts them if and only if they have at most 20,000 characters, whatever their UTF-16 length.
- Root cause: length-unit-mismatch-db-vs-app
- Test: `src/lib/bots/contracts.invariants.test.ts`, “bot turn context invariants > accepts instructions of up to 20,000 characters and refuses longer ones, whatever their UTF-16 length”
  - With the bug back: `Counterexample: [["😀"],20000]`

### 68389271-1: Factory judge requests fail on Cloudflare because of an unsupported redirect mode

- Fix: [`68389271`](https://github.com/anantjain-xyz/wallie-dev/commit/68389271dd134537d1e46411f59faa1e3c985f69) ([#719](https://github.com/anantjain-xyz/wallie-dev/pull/719))
- Invariant: Under Workerd, for every boolean verdict and every redirect status, the judge sends exactly one request, returns the score of a good reply and refuses a redirect as provider_unavailable.
- Root cause: runtime-unsupported-api-option
- Test: `cloudflare/tests/redirects.invariants.test.ts`, “redirects under Workerd > sends every judge request once, returns the score it gets, and refuses every redirect”
  - With the bug back: `Counterexample: [{"score":false,"explanation":"Met."}]`
- Test: `src/worker/cloudflare/redirect-mode.invariants.test.ts`, “redirect modes in the Cloudflare worker > gives every `redirect` option in a module the worker can load the literal "manual" or "follow"”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`

### 68c67523-1: Manual maintenance reaped sandboxes in every workspace

- Fix: [`68c67523`](https://github.com/anantjain-xyz/wallie-dev/commit/68c67523f03c8ffa9fcaa6853c290ed8fd2bbb35) ([#814](https://github.com/anantjain-xyz/wallie-dev/pull/814))
- Invariant: For every set of workspaces that each hold a stalled run, a linked session and a connected sandbox provider, a manual maintenance tick reads, writes and stops only what belongs to the requested workspace; an id that is not a UUID starts nothing.
- Root cause: missing-workspace-scope
- Test: `src/lib/maintenance/service.invariants.test.ts`, “runMaintenanceTick invariants > touches only the requested workspace's rows, jobs and sandboxes, whatever other workspaces hold”
  - With the bug back: `Counterexample: [["00000000-0000-1000-8000-000000000000","00000000-0000-1000-8000-000000000001"]]`
- Test: `src/lib/maintenance/service.invariants.test.ts`, “runMaintenanceTick invariants > rejects every workspace id that is not a UUID before reading or writing anything”
  - With the bug back: `Counterexample: [["00000000-0000-1000-8000-000000000000","00000000-0000-1000-8000-000000000001"],""]`

### 68c67523-2: One failed maintenance check discarded the results of the others

- Fix: [`68c67523`](https://github.com/anantjain-xyz/wallie-dev/commit/68c67523f03c8ffa9fcaa6853c290ed8fd2bbb35) ([#814](https://github.com/anantjain-xyz/wallie-dev/pull/814))
- Invariant: For all eight combinations of failing checks and any results, the tick returns the real result of each finished check and null for each failed one.
- Root cause: partial-failure-not-isolated
- Test: `src/lib/maintenance/service.invariants.test.ts`, “runMaintenanceTick invariants > reports the result of every finished check and null for every failed one, for all combinations of failures”
  - With the bug back: `Counterexample: [{"run":[],"retried":[],"terminal":[],"sandbox":[]},{"checked":0,"canceled":0,"rateLimited":false},{"checked":0,"refreshed":0,"failed":0},"00000000-0000-1000-8000-000000000000"]`

### 6a1eabb2-1: Browser-safe Supabase config imported the server environment

- Fix: [`6a1eabb2`](https://github.com/anantjain-xyz/wallie-dev/commit/6a1eabb2c3c0847037c59561db4a1954666efa01) ([#313](https://github.com/anantjain-xyz/wallie-dev/pull/313))
- Invariant: No module marked "use client" in src has a runtime import path to the admin client, its config, the server environment, secret crypto or any other server-only module; those privileged modules and their direct importers outside route handlers and the worker are marked server-only.
- Root cause: missing-server-only-boundary
- Test: `src/lib/supabase/config.invariants.test.ts`, “browser import graph > has no runtime import path from any client module to a privileged or server-only module”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Test: `src/lib/supabase/config.invariants.test.ts`, “browser import graph > marks every privileged module, and every importer outside route handlers and the worker, as server-only”
  - With the bug back: `AssertionError: expected [ 'src/env/server.ts' ] to deeply equal []`

### 6ad52846-5: A failed setup retry erased the link to the existing setup pull request

- Fix: [`6ad52846`](https://github.com/anantjain-xyz/wallie-dev/commit/6ad528462f1ea95e19acae6eae256d8eb0495645) ([#561](https://github.com/anantjain-xyz/wallie-dev/pull/561))
- Invariant: For every stored onboarding status, with no setup branch, a reserved branch or a setup pull request, with or without a concurrent save, and a single failure of any request, read or write after the repository files are read, the stored setup branch, pull request number and URL are those last saved, never erased. Since #1345 reserving a branch for the next pull request is such a save: it deliberately replaces an earlier pull request that is no longer in flight.
- Root cause: error-path-overwrites-state
- Test: `src/lib/repo-onboarding/server.invariants.test.ts`, “startRepositoryOnboarding invariants > keeps the last saved setup branch and pull request, or the branch reserved for the next one, when any step after reading the repository's files fails”
  - With the bug back: `AssertionError: GET /repos/{owner}/{repo}/git/ref/{ref} (step 1), stored null, concurrent false: expected { conflict_report: [], …(9) } to deeply equal null`

### 71398acd-1: Slack, GitHub, event relay and foreman calls also threw on Cloudflare

- Fix: [`71398acd`](https://github.com/anantjain-xyz/wallie-dev/commit/71398acd4c0b7fad9b098e83406631df680b6677) ([#1036](https://github.com/anantjain-xyz/wallie-dev/pull/1036))
- Invariant: Every `redirect` option in a module reachable at runtime from the Wrangler entry is the literal "manual" or "follow", and under Workerd fetchRefusingRedirects sends every request once and throws on every redirect.
- Root cause: runtime-unsupported-api-option
- Test: `src/worker/cloudflare/redirect-mode.invariants.test.ts`, “redirect modes in the Cloudflare worker > gives every `redirect` option in a module the worker can load the literal "manual" or "follow"”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Test: `cloudflare/tests/redirects.invariants.test.ts`, “redirects under Workerd > sends every request of fetchRefusingRedirects once, returns each other response, and throws on every redirect”
  - With the bug back: `Counterexample: ["https://a.aa","GET",300,"https://a.aa"]`

### 713e139a-2: The sandbox check failed on pnpm repositories because it installed Playwright into the checkout

- Fix: [`713e139a`](https://github.com/anantjain-xyz/wallie-dev/commit/713e139ad5fe02c98685f94cac63d9a38ac773e6) ([#564](https://github.com/anantjain-xyz/wallie-dev/pull/564))
- Invariant: For every agent, checkout path and combination of command results, no npm, pnpm, yarn or bun install run by the capability probe targets the repository checkout.
- Root cause: tool-install-pollutes-checkout
- Test: `src/lib/sandbox-capabilities/probe-results.invariants.test.ts`, “probeSandboxCapabilities > installs packages only into a directory outside the repository checkout, whatever the commands return”
  - With the bug back: `Counterexample: [{"git":{"code":0,"stderr":"","stdout":""},"node":{"code":0,"stderr":"","stdout":"!"},"packageManager":{"code":0,"stderr":"","stdout":""},"agentCli":{"code":0,"stderr":"","stdout":""},"playwrightCheck":{…`

### 713e139a-3: Cursor sign-in continued after losing its claim or failing to publish its login URL

- Fix: [`713e139a`](https://github.com/anantjain-xyz/wallie-dev/commit/713e139ad5fe02c98685f94cac63d9a38ac773e6) ([#564](https://github.com/anantjain-xyz/wallie-dev/pull/564))
- Invariant: For any timing and result of claim renewals, a sign-in is not completed once its claim is lost or has gone a whole 15-second lease without a successful renewal, is completed when renewals fail but the lease keeps more than two seconds, and leaves no request in flight when the processor returns.
- Root cause: untracked-async-write
- Test: `src/lib/cursor/auth-processor.invariants.test.ts`, “Cursor sign-in invariants > completes a sign-in through failed claim renewals, but not once its claim is lost or has gone a whole lease unrenewed, and has no request in flight when it returns”
  - With the bug back: `Counterexample: [0,[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],{"from":0,"count":16,"result":"refused"},null,17050]`

### 72c6039f-3: Wallie's own old files are reported as user conflicts

- Fix: [`72c6039f`](https://github.com/anantjain-xyz/wallie-dev/commit/72c6039f24e2cbc4ebeddc33015ef0658e814a70) ([#175](https://github.com/anantjain-xyz/wallie-dev/pull/175))
- Invariant: For every repository tree mixing absent files, every body Wallie shipped in skill versions 1-7 (LF or CRLF) and one-character edits of them, the planner updates each outdated Wallie body, reports a conflict for each edited skill file, and leaves an edited AGENTS.md alone.
- Root cause: ownership-not-recognized
- Test: `src/lib/repo-onboarding/planner.invariants.test.ts`, “repository onboarding planner invariants > updates every outdated body Wallie ever shipped, and reports a conflict only for an edited skill file”
  - With the bug back: `Counterexample: [{".agents/skills/workpad/SKILL.md":{"kind":"shipped","content":"---\nname: workpad\ndescription: Manage the single Wallie Workpad comment on a Linear issue.\n---\n\n# Workpad\n\nUse the Wallie Workpad a…`

### 75b009e3-1: Login redirect accepted a path that starts with two slashes

- Fix: [`75b009e3`](https://github.com/anantjain-xyz/wallie-dev/commit/75b009e383b490609d7c687fe455d135380347a5) ([#816](https://github.com/anantjain-xyz/wallie-dev/pull/816))
- Invariant: For every input string, the path normalizeNextPath returns stays on the app origin when it is resolved against it.
- Root cause: open-redirect
- Test: `src/lib/auth.invariants.test.ts`, “normalizeNextPath returns a path that stays on the app origin for every input”
  - With the bug back: `Counterexample: ["/../%2E./\\"]`

### 75b009e3-3: Sign-in lost the workspace page the user came from

- Fix: [`75b009e3`](https://github.com/anantjain-xyz/wallie-dev/commit/75b009e383b490609d7c687fe455d135380347a5) ([#816](https://github.com/anantjain-xyz/wallie-dev/pull/816))
- Invariant: For every workspace page with any of its supported parameters (within the 4,096-character limit), the login next value is that page with exactly those parameters, the list a session page links back to included, without the free-text search; a page of another workspace is never used.
- Root cause: state-lost-on-navigation
- Test: `src/features/workspaces/authenticated-context.invariants.test.ts`, “signing in from a workspace page returns to the visited page with its supported parameters and never the free-text search”
  - With the bug back: `Counterexample: ["acme",{"path":"/runs","supported":[]},null,null]`

### 75c66ee7-2: Cursor sign-in failure to record its status was silent

- Fix: [`75c66ee7`](https://github.com/anantjain-xyz/wallie-dev/commit/75c66ee7fa807a033038d0df13132b50c11b0b67) ([#1156](https://github.com/anantjain-xyz/wallie-dev/pull/1156))
- Invariant: For any incomplete sign-in, released, expired or failed, a failed write of how it ended is warned about exactly once with the flow id.
- Root cause: ignored-supabase-error
- Test: `src/lib/cursor/auth-processor.invariants.test.ts`, “Cursor sign-in invariants > warns once with the flow id when it cannot record how an incomplete sign-in ended, whether released, expired or failed”
  - With the bug back: `Counterexample: ["released",{"result":"refused","latencyMs":0}]`

### 75c66ee7-3: check:changed skipped the full lint after a tsconfig change

- Fix: [`75c66ee7`](https://github.com/anantjain-xyz/wallie-dev/commit/75c66ee7fa807a033038d0df13132b50c11b0b67) ([#1156](https://github.com/anantjain-xyz/wallie-dev/pull/1156))
- Invariant: For every repository file that eslint.config.mjs reads through imports, file URLs or tsconfig extends, directly or through those files, changing or deleting it makes planChangedChecks lint the whole repository, whatever else changed.
- Root cause: incomplete-config-trigger
- Test: `src/lib/verification/changed-checks.invariants.test.ts`, “changed-file lint plan > lints the whole repository when any file that the ESLint configuration reads changes or is deleted, whatever else changed”
  - With the bug back: `Counterexample: [[],false]`

### 7815c691-1: Every automatic repair run failed before the agent started

- Fix: [`7815c691`](https://github.com/anantjain-xyz/wallie-dev/commit/7815c6910439d95e5e57a12a931269a38aa84df7) ([#1128](https://github.com/anantjain-xyz/wallie-dev/pull/1128))
- Invariant: For every feedback object, including ones with extra properties, the required run context inputs parse with runContextRequiredInputsSchema and carry its key and body.
- Root cause: extra-fields-passed-to-strict-schema
- Test: `src/lib/run-context/server.invariants.test.ts`, “requiredRunContextInputs > builds inputs the strict run context schema accepts from any feedback, with or without extra fields”
  - With the bug back: `Counterexample: [{"title":"","promptMd":""},"batch","00000000-0000-1000-8000-000000000000","",{" ":{}}]`

### 7942ae52-1: The recommended Codex model could not run the workflow foreman

- Fix: [`7942ae52`](https://github.com/anantjain-xyz/wallie-dev/commit/7942ae52e3087668987f35e411d7d91300144df8) ([#1279](https://github.com/anantjain-xyz/wallie-dev/pull/1279))
- Invariant: The recommended model of each provider the foreman supports passes the TypeScript gate and is not on the database denylist, and every Codex model that is recommended, listed or registered is in FOREMAN_MODELS, the transport rate table and the registry the migrations build.
- Root cause: recommended-default-unsupported
- Test: `src/lib/factory-workflows/foreman-provider-route.definitions.invariants.test.ts`, “foreman model invariants > runs the recommended model of every provider the foreman supports, and lists the same Codex models in TypeScript, the rate table and the database”
  - With the bug back: `AssertionError: expected { provider: 'codex', …(2) } to deeply equal { provider: 'codex', …(2) }`

### 7c6dccb4-1: Workspace error boundary pulled Zod schemas into the Settings bundle

- Fix: [`7c6dccb4`](https://github.com/anantjain-xyz/wallie-dev/commit/7c6dccb4aa719044eb9350b792c17f52832a547f) ([#843](https://github.com/anantjain-xyz/wallie-dev/pull/843))
- Invariant: For every error boundary under src/app except the run detail one, no module reached through static, non-type imports imports zod or a zod subpath.
- Root cause: client-bundle-bloat
- Test: `src/features/workspaces/workspace-failure-destination.invariants.test.ts`, “error boundary bundles loads no Zod schema with an error boundary other than run detail: src/app/w/[workspaceSlug]/(app)/error.tsx”
  - With the bug back: `AssertionError: import chain to zod: expected [ [ 'zod', [ …(4) ] ] ] to deeply equal []`
- Note: Finite domain: every error.tsx and global-error.tsx is enumerated. The bundle size itself stays with check:route-budgets.

### 83c53d0d-1: Saving an E2B or Daytona connection left the never-connected Vercel default in place

- Fix: [`83c53d0d`](https://github.com/anantjain-xyz/wallie-dev/commit/83c53d0d15879fd945e90312f817a2fb5e07c1e3) ([#1243](https://github.com/anantjain-xyz/wallie-dev/pull/1243))
- Invariant: For every combination of stored connections (none, connected, failing) of the three providers, current default and saved provider, a successful save makes that provider the default exactly when the current default has no stored connection and no concurrent change or active work blocks the switch.
- Root cause: seeded-default-blocks-real-choice
- Test: `src/app/api/workspaces/[workspaceId]/sandbox-connections/[provider]/route.invariants.test.ts`, “saving a sandbox connection > makes the provider the workspace default exactly when the current default has no saved connection and nothing blocks the switch”
  - With the bug back: `AssertionError: expected [ { active: 'vercel', …(6) }, …(2) ] to deeply equal []`
- Note: All 729 combinations are enumerated through the real PUT route over an in-memory database that, like the RPC, refuses the switch while a connection mutation is locked.

### 8810ba7c-4: Toolchain receipts were matched by definition id without its digest

- Fix: [`8810ba7c`](https://github.com/anantjain-xyz/wallie-dev/commit/8810ba7c0a4a8632893341dd118cc0d7541226a8) ([#832](https://github.com/anantjain-xyz/wallie-dev/pull/832))
- Invariant: For any stored definition revisions and toolchain receipts, the comparison catalog offers a receipt for a definition exactly when that revision's text still matches its digest and the receipt was recorded for that digest.
- Root cause: identity-without-digest
- Test: `src/lib/factory-benchmarks/experiment-axes.invariants.test.ts`, “benchmark comparison choice invariants > offers a toolchain receipt for a definition only when it was recorded for that definition's verified content”
  - With the bug back: `Counterexample: [[{"content":0,"intact":true}],[{"receipt":0,"definition":0,"content":1}]]`

### 8a85bec3-3: Incomplete recovery sweeps left no trace

- Fix: [`8a85bec3`](https://github.com/anantjain-xyz/wallie-dev/commit/8a85bec305c2f3aea911bf43ac178acc7ed60ecf) ([#1162](https://github.com/anantjain-xyz/wallie-dev/pull/1162))
- Invariant: For every stall sweep, each step it could not finish yields exactly one sweep_incomplete event with its reason and attempt; for every reaper sweep, each abandoned sandbox yields a reaped or stop-failed event, or its connection yields one event saying why it was not checked; and workspace maintenance and Cloudflare maintenance log every event these sweeps return.
- Root cause: silent-partial-recovery
- Test: `src/lib/worker/recovery-events.invariants.test.ts`, “recovery sweeps report what they could not finish > a stall sweep logs one event naming the attempt and the reason for every recovery step it could not finish”
  - With the bug back: `Counterexample: [[{"fault":"none","retried":false,"attempt":1}],"agent_jobs",false]`
- Test: `src/lib/worker/recovery-events.invariants.test.ts`, “recovery sweeps report what they could not finish > a reaper sweep has one event for every abandoned sandbox, or one naming why its connection was not checked”
  - With the bug back: `Counterexample: [[{"fault":"codex_device_auth_flows","stops":[false]},{"fault":"listing","stops":[]}]]`
- Test: `cloudflare/tests/maintenance-reporting.invariants.test.ts`, “Cloudflare maintenance reporting > logs every recovery event a stall sweep returns”
  - With the bug back: `Counterexample: [[{"event":"sweep_incomplete","sweep":"stall","reason":"stall_recovery_failed","workspaceId":"workspace","sessionId":"00000000-0000-1000-8000-000000000000","jobId":"00000000-0000-1000-8000-000000000000",…`
- Test: `cloudflare/tests/maintenance-reporting.invariants.test.ts`, “Cloudflare maintenance reporting > logs every recovery event a sandbox reaper sweep returns”
  - With the bug back: `Counterexample: [[{"event":"sweep_incomplete","sweep":"reaper","reason":"sandbox_ownership_unreadable","workspaceId":"workspace","provider":"e2b"}]]`
- Note: The two interval callbacks inside main() of src/worker/index.ts, which also emit these events for the Node worker, are not reachable from a test: main() starts the whole daemon and exports nothing.

### 9337075d-1: Two migrations shared one version

- Fix: [`9337075d`](https://github.com/anantjain-xyz/wallie-dev/commit/9337075db860ee850dc788794d19bee9a54fddb0) ([#253](https://github.com/anantjain-xyz/wallie-dev/pull/253))
- Invariant: For every list of well-formed migration file names, checkMigrationNames reports exactly the files whose 14-digit version another file in the list shares; the files in supabase/migrations share none.
- Root cause: duplicate-identifier
- Test: `src/lib/verification/migration-hygiene.storage.invariants.test.ts`, “migration version uniqueness > reports every migration whose version another file shares, and no other, in any directory listing”
  - With the bug back: `Counterexample: [[{"name":"20260606000001_add_vercel_sandbox_connections.sql","shared":true},{"name":"20260606000001_no_screenshot_commits.sql","shared":true}]]`
- Note: The migration files of this fix were squashed into the baseline 20260422000000_init.sql. The test covers the guard that replaced the manual rename: the hygiene rule run by pnpm check:migrations.

### 93d67a05-2: Sandbox with a lost create response was released without being stopped

- Fix: [`93d67a05`](https://github.com/anantjain-xyz/wallie-dev/commit/93d67a053b3a3bfd2b14906eb40753a4e9ab76a5) ([#775](https://github.com/anantjain-xyz/wallie-dev/pull/775))
- Invariant: For every sandbox reservation that names its provider connection, deletion or maintenance releases it only once every sandbox the provider reports under its acquisition identity, or the recorded sandbox, is stopped.
- Root cause: orphaned-remote-resource
- Test: `src/lib/workspaces/deletion.invariants.test.ts`, “workspace deletion > releases a sandbox reservation only once every sandbox created under its acquisition identity is stopped”
  - With the bug back: `Counterexample: [[{"provider":"e2b","recorded":false,"settled":false,"due":true,"started":0,"fault":"lookup"},{"provider":"e2b","recorded":false,"settled":false,"due":false,"started":0,"fault":null}],"deletion"]`

### 9e530929-2: Deleting a workspace left avatars and attachments in storage

- Fix: [`9e530929`](https://github.com/anantjain-xyz/wallie-dev/commit/9e530929be67d5c29fc336fc1149bec61a185218) ([#560](https://github.com/anantjain-xyz/wallie-dev/pull/560))
- Invariant: For every set of objects under the workspace prefix of the eight workspace buckets, of any size and nesting, a deletion that finishes leaves none of them and touches no other workspace, and any Storage list or remove error stops it before the workspace row is deleted.
- Root cause: unpaginated-list
- Test: `src/lib/workspaces/deletion.invariants.test.ts`, “workspace deletion > leaves no stored object under the workspace prefix, however many and however nested, and stops at any Storage error”
  - With the bug back: `Counterexample: [[]]`

### 9e530929-3: Sandbox teardown skipped sandboxes owned by finished checks or older credentials

- Fix: [`9e530929`](https://github.com/anantjain-xyz/wallie-dev/commit/9e530929be67d5c29fc336fc1149bec61a185218) ([#560](https://github.com/anantjain-xyz/wallie-dev/pull/560))
- Invariant: For every set of capability checks and auth flows of a workspace, across statuses, ages, providers, revisions and pages, teardown stops each distinct (provider, revision, sandbox id) without a cleanup receipt, and fails when the credentials for one of them are gone.
- Root cause: incomplete-cleanup-scan
- Test: `src/lib/vercel-sandbox/teardown.invariants.test.ts`, “workspace sandbox teardown > stops every recorded sandbox that has no cleanup receipt, for every status, age, provider and page, or fails when its credentials are gone”
  - With the bug back: `Counterexample: [[{"ageDays":0,"provider":"vercel","receipt":false,"revision":"older","sandboxId":"sandbox-1","status":"running","table":"codex_device_auth_flows","workspace":"workspace-1"},{"ageDays":0,"provider":"verc…`

### a1cdbea3-1: OpenCode models from other providers are rejected in the app

- Fix: [`a1cdbea3`](https://github.com/anantjain-xyz/wallie-dev/commit/a1cdbea36f129ffa72fa3bb0f124e58b3dd6f2b2) ([#395](https://github.com/anantjain-xyz/wallie-dev/pull/395))
- Invariant: For every lowercase &lt;provider>/&lt;model segments> id of up to 100 characters, validation accepts it, OpenCode and Pi match it, no other provider does, and the database stores it.
- Root cause: allowlist-too-narrow
- Test: `src/lib/agent-config/contracts.invariants.test.ts`, “agent config contracts accepts every &lt;provider>/&lt;model segments> id of up to 100 characters for OpenCode and Pi, and for no other provider”
  - With the bug back: `Counterexample: [{"providerId":"opencode","modelId":"aa/a"},false]`
- Test: `supabase/tests/agent_config_value_invariants.sql`, “an OpenCode model id with any provider, any segments and an optional alias marker can be stored”
  - With the bug back: `(model,bzya9_8_c-9/~bx9cc9b,refused) (model,b.89.88x/z/1/zxxxc080x1,refused)`
- Note: Pi was added later and shares the OpenCode id syntax, so it also accepts these ids.

### a38e7ac1-1: Session-refresh middleware was never loaded

- Fix: [`a38e7ac1`](https://github.com/anantjain-xyz/wallie-dev/commit/a38e7ac1b0e8d1cbc03451442898c3d2efc940ac) ([#924](https://github.com/anantjain-xyz/wallie-dev/pull/924))
- Invariant: For every file in the repository written as a Next.js request interceptor (proxy or middleware), it sits in the directory Next.js loads it from, beside the app directory; there is exactly one, and it refreshes the session on every page and API path.
- Root cause: framework-file-location
- Test: `src/proxy.invariants.test.ts`, “request interception > has every interceptor file beside the app directory, where Next.js loads it, and refreshes the session on every page and API path”
  - With the bug back: `AssertionError: expected [] to deeply equal [ 'src' ]`

### a4493d43-1: A status poll that raced settlement canceled a finished response

- Fix: [`a4493d43`](https://github.com/anantjain-xyz/wallie-dev/commit/a4493d432e66fe777a79ebba5c993d9288e3d226) ([#1026](https://github.com/anantjain-xyz/wallie-dev/pull/1026))
- Invariant: For any timing of status reads and settlement, a relayed request is canceled exactly when a read finds it closed, or fails, before the request is settled, and it is settled once.
- Root cause: state-not-rechecked-after-await
- Test: `src/lib/factory-benchmarks/inference-relay-scope.invariants.test.ts`, “inference relay invariants > cancels a request only when a status read finds it closed, or fails, before the request is settled”
  - With the bug back: `Counterexample: [[{"answer":"closed","takes":2},{"answer":"open","takes":2}],1001,"completed"]`

### a4493d43-2: Buffered SSE frames were forwarded after the relay was aborted

- Fix: [`a4493d43`](https://github.com/anantjain-xyz/wallie-dev/commit/a4493d432e66fe777a79ebba5c993d9288e3d226) ([#1026](https://github.com/anantjain-xyz/wallie-dev/pull/1026))
- Invariant: For any SSE body, any split of its bytes and an abort after any number of frames, the relay yields every frame that came before the abort and none after it.
- Root cause: abort-not-checked-between-yields
- Test: `src/lib/factory-benchmarks/inference-relay-scope.invariants.test.ts`, “inference relay invariants > yields every frame that came before an abort and none after it, however the bytes were split”
  - With the bug back: `Counterexample: [[{"text":"é","before":""},{"text":"é","before":""}],[],1]`

### a4493d43-3: Cancellation dropped the model an unpinned response had already reported (latent)

- Fix: [`a4493d43`](https://github.com/anantjain-xyz/wallie-dev/commit/a4493d432e66fe777a79ebba5c993d9288e3d226) ([#1026](https://github.com/anantjain-xyz/wallie-dev/pull/1026))
- Invariant: For any OpenRouter stream that reported a model, the requested one or another, and was then cut off, by the client, the upstream, the deadline or a closed request, the recorded settlement carries the reported model, even when the first settlement call fails.
- Root cause: late-data-dropped
- Test: `src/lib/factory-benchmarks/inference-relay-scope.invariants.test.ts`, “inference relay invariants > records the model an unpinned stream reported before it was cut off, even when the first settlement call fails”
  - With the bug back: `Counterexample: [1,"deepseek/deepseek-chat-v3.1","reader canceled",false]`

### a4d955cc-1: The image optimizer proxies any Supabase project

- Fix: [`a4d955cc`](https://github.com/anantjain-xyz/wallie-dev/commit/a4d955cc2f1e28e26c0bbd4bd1f63cdfcacfd963) ([#466](https://github.com/anantjain-xyz/wallie-dev/pull/466))
- Invariant: For every value of NEXT_PUBLIC_SUPABASE_URL, the image optimizer accepts a remote URL only if that value is one plain http(s) origin, the URL has the same origin and no query string, and its path is inside the workspace-avatars or profile-avatars public bucket; it follows no redirect and reaches local addresses only for a configured localhost or 127.0.0.1 origin.
- Root cause: overbroad-allowlist
- Test: `src/lib/storage/image-optimizer-config.invariants.test.ts`, “image optimizer source boundary > optimizes a remote image exactly when it is a query-free object of the two avatar buckets on the configured origin”
  - With the bug back: `Counterexample: [{"plain":true,"value":"https://localhost"},[[null,"/storage/v1/object/public/workspace-avatars/a"],[null,"/storage/v1/object/public/session-attachments/0"],[null,"/storage/v1/object/public/workspace-ava…`
- Test: `src/lib/storage/image-optimizer-config.invariants.test.ts`, “image optimizer source boundary > never follows a redirect and reaches local addresses only for a configured loopback origin”
  - With the bug back: `Counterexample: ["https://a.supabase.co"]`

### ab549b49-1: The token limit made the 128 KiB run context limit unreachable

- Fix: [`ab549b49`](https://github.com/anantjain-xyz/wallie-dev/commit/ab549b49153c93c9dd7eb8de8cb3a8a56e855bec) ([#1031](https://github.com/anantjain-xyz/wallie-dev/pull/1031))
- Invariant: For every split of required inputs, packing succeeds with a valid manifest exactly when they total at most 128 KiB of UTF-8; and Postgres accepts a version 1 or 2 manifest of required inputs with both limits at 128 KiB exactly when they total at most 128 KiB.
- Root cause: duplicated-limit-disagrees
- Test: `src/lib/run-context/packing.invariants.test.ts`, “packRunContext required inputs > packs required inputs into a valid manifest exactly when they total at most 128 KiB of UTF-8, however they are split”
  - With the bug back: `Counterexample: [32769,[],false]`
- Test: `supabase/tests/run_context_invariants.sql`, “a manifest of either version whose required inputs total at most 128 KiB is accepted, whatever the split”
  - With the bug back: `have: 460 want: 0`
- Note: The SQL half is supabase/tests/run_context_invariants.sql; each of the five low limits has its own proof.

### ab549b49-2: A stage could publish an artifact no later attempt can carry

- Fix: [`ab549b49`](https://github.com/anantjain-xyz/wallie-dev/commit/ab549b49153c93c9dd7eb8de8cb3a8a56e855bec) ([#1031](https://github.com/anantjain-xyz/wallie-dev/pull/1031))
- Invariant: For every pinned stage that is not the last one, its artifact is published exactly when the title, the prompt, the other approved artifacts and that artifact still pack into one run context as required inputs.
- Root cause: limit-checked-only-downstream
- Test: `src/lib/pipeline/processor-context-budget.invariants.test.ts`, “a pinned stage whose artifact a later stage carries > publishes its artifact exactly when the title, prompt, other approved artifacts and it still pack into one run context”
  - With the bug back: `Counterexample: [{"artifactBytes":131068,"state":{"artifactIsWide":false,"earlierDraft":undefined,"promptMd":"Do ","sizes":[],"stagesAfter":1,"title":"a"}}]`
- Note: Runs the real processor; the oracle is the real packing of the next stage's required inputs. Read-context repositories, delegated scope, feedback and clarifications are outside the invariant (see elsewhere).

### ad11305b-1: A transcript failure hid all benchmark trial evidence

- Fix: [`ad11305b`](https://github.com/anantjain-xyz/wallie-dev/commit/ad11305b39d957be20b67737208b171d897db217) ([#836](https://github.com/anantjain-xyz/wallie-dev/pull/836))
- Invariant: For any transcript read that is denied or temporarily unavailable, the trial page still returns the trial's diff and scores; when the trial itself is refused or belongs to another suite, at any read, the page fails with 403 or 404.
- Root cause: partial-failure-not-isolated
- Test: `src/lib/factory-benchmarks/trial-evidence.invariants.test.ts`, “benchmark trial page invariants > keeps the diff and scores when the transcript is unavailable or denied, and fails closed when the trial itself is”
  - With the bug back: `Counterexample: [{"events":{"kind":"read","answer":{"status":200}},"refused":undefined,"settlesMidRead":true}]`

### ad54f2a7-2: Long workspace names produced slugs longer than a 63-character label

- Fix: [`ad54f2a7`](https://github.com/anantjain-xyz/wallie-dev/commit/ad54f2a7fbcb2bb2ad304d48e66b2b8130f37822) ([#1251](https://github.com/anantjain-xyz/wallie-dev/pull/1251))
- Invariant: For every workspace name, the derived and the allocated slug match ^[a-z0-9]+(-[a-z0-9]+)\*$ and are at most 63 characters; the allocated one, collision suffix included, is also not taken.
- Root cause: unbounded-derived-identifier
- Test: `src/lib/workspaces.invariants.test.ts`, “slugifyWorkspaceName derives an address of at most 63 characters that the create form accepts from every name”
  - With the bug back: `Counterexample: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 00a"]`
- Test: `supabase/tests/workspace_slug_invariants.sql`, “every allocated workspace address is well formed, free and at most 63 characters, collision suffix included”
  - With the bug back: `("ah fd1g hhb0g90_ aeebÉcdg 1-9ggÉdce_0ac_eacÉ9_e9g9É a00eÉ9 cÉ1ah eee aÉ","68 characters: ah-fd1g-hhb0g90-aeeb-cdg-1-9gg-dce-0ac-eac-9-e9g9-a00e-9-c-1ah-eee-a") ("fffffffffffffffffffffffffffffffffffffffffffffffffffffff…`

### af7f094f-1: Missing Storage object classified as unavailable

- Fix: [`af7f094f`](https://github.com/anantjain-xyz/wallie-dev/commit/af7f094f43c411c4faac5567fe5663f776ee97bd) ([#645](https://github.com/anantjain-xyz/wallie-dev/pull/645))
- Invariant: For every HTTP error status from 400 to 599 except 401 and 403, a Storage answer whose code is 404, not_found or NoSuchKey is classified as missing; of the other listed codes, AccessDenied and InvalidJWT are inaccessible and the rest are unavailable, and an answer without a code is missing only for status 404.
- Root cause: error-code-misclassified
- Test: `src/lib/storage/private-object.invariants.test.ts`, “private object failures > reports an object as missing for every HTTP error status that carries a not-found code, except 401 and 403, and as inaccessible or unavailable for every other code”
  - With the bug back: `AssertionError: expected [ …(197) ] to deeply equal []`

### b86893ed-1: HMAC skew test computed timestamps from a second clock and flaked at second boundaries

- Fix: [`b86893ed`](https://github.com/anantjain-xyz/wallie-dev/commit/b86893ed1781d4a448f024e12f7b76875ea6a653) ([#1221](https://github.com/anantjain-xyz/wallie-dev/pull/1221))
- Invariant: For each tested offset between the test process's clock and the receiver's (200 s and 1 s, behind and ahead), every test of the event receiver suite passes; a second boundary between the two clock reads is the offset of 1 s.
- Root cause: test-reads-two-clocks
- Test: `src/lib/factory-client-examples/event-receiver.invariants.test.ts`, “event receiver suite with its own clock -1 seconds off > verifies HMAC over exact bytes, rejects invalid deliveries, and bounds the body”
  - With the bug back: `AssertionError: expected 204 to be 401 // Object.is equality`
- Note: The bug was in the test, not in the receiver, so the property runs the existing suite itself with this process's clock shifted, over a fixed set of offsets.

### bb1dc9ec-3: Storage uploads ignore the attempt's abort signal

- Fix: [`bb1dc9ec`](https://github.com/anantjain-xyz/wallie-dev/commit/bb1dc9ecd1be781797217d24adc0f519befe7542) ([#930](https://github.com/anantjain-xyz/wallie-dev/pull/930))
- Invariant: For every set of concurrent uploadWorkspaceObject calls and every abort order, the open storage or settlement request is aborted for exactly the uploads whose own signal aborted.
- Root cause: abort-signal-not-propagated
- Test: `src/lib/workspaces/resource-operations.storage.invariants.test.ts`, “workspace object upload cancellation > aborts the open storage or settlement request of exactly the uploads whose signal aborted, in every abort order”
  - With the bug back: `Counterexample: [{"aborts":["368"],"paths":["xd38mi1","441k6","3","368"],"phases":["transfer","transfer","transfer","transfer"],"unsignalled":false}]`

### bc6968d5-1: Reconciler never recognised Done issues

- Fix: [`bc6968d5`](https://github.com/anantjain-xyz/wallie-dev/commit/bc6968d5079179b72e4db87a515388b969a21748) ([#68](https://github.com/anantjain-xyz/wallie-dev/pull/68))
- Invariant: For every workspace mapping, every spelling (letter case, spacing) of a configured status name and every Linear state type, the sweep classifies the issue by Linear's state name: done and canceled close the session, rework starts a run, the rest do neither.
- Root cause: wrong-vocabulary-comparison
- Test: `src/worker/reconciler.definitions.invariants.test.ts`, “reconcileLinearState invariants > routes an issue by its status name, matched to the workspace's mapping regardless of case, spacing and Linear's state type”
  - With the bug back: `Counterexample: [[{"mappings":{"backlog":["Ship 0-0","0-0 alias"],"todo":["Ship 0-1","0-1 alias"],"in_progress":["Ship 0-2","0-2 alias"],"in_review":["Ship 0-3","0-3 alias"],"rework":["Ship 0-4","0-4 alias"],"merging":[…`

### bcd766c8-1: Default model did not match the provider

- Fix: [`bcd766c8`](https://github.com/anantjain-xyz/wallie-dev/commit/bcd766c8b3b1b477e43db89fd3633881f026ac74) ([#107](https://github.com/anantjain-xyz/wallie-dev/pull/107))
- Invariant: For every provider and each accepted spelling of its name, a workspace with no saved model gets a default model of that provider's family, both when a run loads its configuration and in the onboarding readiness check.
- Root cause: default-ignores-context
- Test: `src/lib/agent-config/contracts.invariants.test.ts`, “agent config contracts gives a claude-code workspace without a saved model one of that provider's models”
  - With the bug back: `AssertionError: expected { effort: 'xhigh', …(2) } to match object { provider: 'claude-code', …(1) }`
- Note: Finite domain: all providers are enumerated.

### bcd766c8-2: Switching provider kept the old model

- Fix: [`bcd766c8`](https://github.com/anantjain-xyz/wallie-dev/commit/bcd766c8b3b1b477e43db89fd3633881f026ac74) ([#107](https://github.com/anantjain-xyz/wallie-dev/pull/107))
- Invariant: For every sequence of draft edits, the model draft right after a provider change is one the chosen provider accepts, in the shared helper, Settings and onboarding.
- Root cause: dependent-field-not-reset
- Test: `src/lib/agent-config/drafts.invariants.test.ts`, “agent config drafts leaves the draft with a model of the chosen provider after every provider change”
  - With the bug back: `Counterexample: [{"agent_provider":"codex","agent_model":"","agent_effort":"low","concurrency_limit":"0","max_retries":"0","stall_timeout_ms":"0"},[{"key":"max_retries","next":"gpt-5"}],"codex"]`
- Test: `src/features/settings/agent-config-section.invariants.test.tsx`, “agent settings model field shows the chosen provider's recommended model after every provider change, whatever was saved”
  - With the bug back: `Counterexample: ["codex",undefined,["claude-code"]]`
- Test: `src/features/onboarding/steps/runtime-step-model.invariants.test.tsx`, “runtime step follows the recommendation through every provider change and never saves it when no model was saved”
  - With the bug back: `Counterexample: ["codex",["claude-code"]]`

### c4f1053b-5: Canceling one run canceled newer work and always reported success

- Fix: [`c4f1053b`](https://github.com/anantjain-xyz/wallie-dev/commit/c4f1053b441b64d987036386076067808c9c7bf5) ([#541](https://github.com/anantjain-xyz/wallie-dev/pull/541))
- Invariant: For every cancel request naming run r and every change of the queue between its read and the cancel, no other run is canceled, and the response says canceled exactly when r itself was canceled.
- Root cause: wrong-scope-mutation
- Test: `src/lib/wallie/service.invariants.test.ts`, “cancelWallieRun invariants > cancels a session's active run only when the request names it, and says canceled exactly then”
  - With the bug back: `Counterexample: [[],"queued","finish-and-start-newer","queued",0]`

### c4f1053b-6: Workspace deletion ignored failed sandbox cleanup and orphaned running sandboxes

- Fix: [`c4f1053b`](https://github.com/anantjain-xyz/wallie-dev/commit/c4f1053b441b64d987036386076067808c9c7bf5) ([#541](https://github.com/anantjain-xyz/wallie-dev/pull/541))
- Invariant: For every workspace deletion during which a recorded sandbox of a connected provider cannot be stopped, or the active work, an ownership table or the provider connection cannot be canceled or read, the workspace row is not deleted, and a retry after recovery stops the rest and deletes it.
- Root cause: cleanup-error-swallowed
- Test: `src/lib/workspaces/deletion.invariants.test.ts`, “workspace deletion > keeps the workspace while active work, a sandbox of a connected provider or its ownership could not be canceled, stopped or read, and a retry finishes the cleanup”
  - With the bug back: `Counterexample: [[]]`

### c4f1053b-7: Sandbox cleanup stopped sandboxes still used for delivery

- Fix: [`c4f1053b`](https://github.com/anantjain-xyz/wallie-dev/commit/c4f1053b441b64d987036386076067808c9c7bf5) ([#541](https://github.com/anantjain-xyz/wallie-dev/pull/541))
- Invariant: For every set of jobs, attempts and worker heartbeats of one workspace, with sandboxes past the reaper's five-minute grace period and no run held for source recovery: the reaper stops the sandbox of every ended run except a successful one whose exact attempt is the current one of an open job, or of a succeeded job a worker heartbeat of the last 60 seconds lists; retiring an E2B or Vercel connection refuses and stops nothing while such a successful run exists (E2B also while any run is open).
- Root cause: missing-ownership-fence
- Test: `src/worker/sandbox-cleanup-ownership.invariants.test.ts`, “sandbox cleanup of finished runs > past its grace period and with no source to recover, the reaper stops the sandbox of every ended run except a successful one whose exact attempt an open job, or a succeeded job with a fresh worker heartbeat, still claims”
  - With the bug back: `Counterexample: [[{"heartbeatAge":60000,"jobStatus":"success","runs":["success"]}]]`
- Test: `src/worker/sandbox-cleanup-ownership.invariants.test.ts`, “sandbox cleanup of finished runs > with no source to recover, retiring a Vercel connection refuses, stopping nothing, exactly while a successful run of the workspace is still claimed that way, and otherwise stops every sandbox of an ended run”
  - With the bug back: `Counterexample: [[{"heartbeatAge":0,"jobStatus":"success","runs":["success"]}]]`
- Test: `src/worker/sandbox-cleanup-ownership.invariants.test.ts`, “sandbox cleanup of finished runs > with no source to recover, retiring an E2B connection refuses, stopping nothing, exactly while a run is open or a successful one is still claimed that way, and otherwise stops every recorded sandbox”
  - With the bug back: `Counterexample: [[{"heartbeatAge":60000,"jobStatus":"success","runs":["success"]}]]`
- Note: Three tests, one per cleanup path; eight proof entries put back each faulty part alone. A run that ended in error or was canceled is never protected at HEAD, nor is any run of a canceled or failed job; the generator covers those statuses. Runs held for source recovery, capability checks and sign-in flows are protected by other rules and are outside the invariant.

### c7810831-1: Two migrations share version 20260607000002

- Fix: [`c7810831`](https://github.com/anantjain-xyz/wallie-dev/commit/c7810831f560af6a632a6b673a447fa789ed1488) ([#199](https://github.com/anantjain-xyz/wallie-dev/pull/199))
- Invariant: For every list of well-formed migration file names, checkMigrationNames reports exactly the files whose 14-digit version another file in the list shares; the files in supabase/migrations share none.
- Root cause: duplicate-identifier
- Test: `src/lib/verification/migration-hygiene.storage.invariants.test.ts`, “migration version uniqueness > reports every migration whose version another file shares, and no other, in any directory listing”
  - With the bug back: `Counterexample: [[{"name":"20260606000001_add_vercel_sandbox_connections.sql","shared":true},{"name":"20260606000001_no_screenshot_commits.sql","shared":true}]]`
- Note: The migration files of this fix were squashed into the baseline 20260422000000_init.sql. The test covers the guard that replaced the manual rename: the hygiene rule run by pnpm check:migrations.

### caa19e1a-1: Slack app uninstall and token revocation events were ignored

- Fix: [`caa19e1a`](https://github.com/anantjain-xyz/wallie-dev/commit/caa19e1a65321b3c0512b055e22e0bcbce78578c) ([#1284](https://github.com/anantjain-xyz/wallie-dev/pull/1284))
- Invariant: For any signed event of the configured Slack app that names a team, the route asks the database to revoke that team's installations exactly when the event is app_uninstalled or a tokens_revoked that names bot tokens.
- Root cause: unhandled-lifecycle-event
- Test: `src/app/api/slack/events/route.invariants.test.ts`, “Slack event invariants > asks the database to revoke the team's installations for app_uninstalled and for tokens_revoked naming bot tokens, and for no other event”
  - With the bug back: `Counterexample: [{"body":{"type":"app_uninstalled"},"revokes":null},"T00",undefined,false]`

### cc71710d-1: Invalid or expired Supabase refresh token broke every page

- Fix: [`cc71710d`](https://github.com/anantjain-xyz/wallie-dev/commit/cc71710d3f0705efe1f207bd1e9c935502f1bd12)
- Invariant: For every refresh-token failure in the tested set of Auth server answers (missing, not found, revoked, malformed), both session lookups return null and the middleware expires every auth cookie of this project and no other cookie; outages are still thrown.
- Root cause: expected-error-treated-as-fatal
- Test: `src/lib/supabase/auth.invariants.test.ts`, “Supabase session lookup errors > treats a visitor with any missing, revoked or malformed refresh token as signed out, and surfaces outages”
  - With the bug back: `Counterexample: [new Error("Invalid Refresh Token: Refresh Token Not Found"),new Error("")]`
- Test: `src/lib/supabase/middleware.invariants.test.ts`, “Supabase session middleware cookies > clears every auth cookie of this project, and no other cookie, exactly when the session is dead”
  - With the bug back: `Counterexample: [new Error("Auth session missing!"),[],"sb-example-auth-token",[],false]`

### cc71710d-2: Supabase cookie refresh threw in Server Components

- Fix: [`cc71710d`](https://github.com/anantjain-xyz/wallie-dev/commit/cc71710d3f0705efe1f207bd1e9c935502f1bd12)
- Invariant: For every set of cookies Supabase writes, the read-only cookie store of a Next.js Server Component never makes the server client throw; any other error that also stops a write without cookie options is thrown, and every other store receives each cookie name and value.
- Root cause: write-to-readonly-context
- Test: `src/lib/supabase/server.invariants.test.ts`, “Supabase server client cookie writes > never throws for any cookies Supabase writes to a Server Component's read-only store”
  - With the bug back: `Counterexample: [[{"name":"sb-example-auth-token.0","value":""}]]`

### cd899a7d-1: Summing model costs in floating point stored noise

- Fix: [`cd899a7d`](https://github.com/anantjain-xyz/wallie-dev/commit/cd899a7da654b3930dbf6f01e3c329fc7a73dc78) ([#1290](https://github.com/anantjain-xyz/wallie-dev/pull/1290))
- Invariant: For any list of model costs with at most 12 decimals and a total under $1,000, addBotUsage returns the exact decimal sum of the costs in any order.
- Root cause: float-accumulation-error
- Test: `src/lib/bots/openrouter.invariants.test.ts`, “bot usage invariants > adds model costs of at most 12 decimals to their exact decimal sum in any order, for totals under $1,000”
  - With the bug back: `Counterexample: [[[190000000000n,3990000000000n],[3990000000000n,190000000000n]]]`

### cd899a7d-2: Bot answers linked sessions with invented absolute URLs

- Fix: [`cd899a7d`](https://github.com/anantjain-xyz/wallie-dev/commit/cd899a7da654b3930dbf6f01e3c329fc7a73dc78) ([#1290](https://github.com/anantjain-xyz/wallie-dev/pull/1290))
- Invariant: For any workspace slug and either turn mode, the bot's system prompt tells the model to link sessions with relative links and shows an example link in that workspace.
- Root cause: underspecified-prompt-contract
- Test: `src/lib/bots/prompt.invariants.test.ts`, “bot prompt invariants > tells every turn, read-only or proposing, to link sessions relatively and shows a link of its own workspace”
  - With the bug back: `Counterexample: ["a",true,false]`

### cef80b59-1: Vercel errors were reduced to "Can't parse JSON"

- Fix: [`cef80b59`](https://github.com/anantjain-xyz/wallie-dev/commit/cef80b592e468ea6964e3aeb0f41321bc09f03c4) ([#569](https://github.com/anantjain-xyz/wallie-dev/pull/569))
- Invariant: For each of seven Vercel sandbox operations (create, exec, list, list with logging, readFile, stop, writeFile) and each of 13 HTTP error statuses, except 404 and 410 for stop and 404 for readFile, which are answers and not failures, the reported message contains the status, the request path and the start of any body, and never the token or its first 12 characters.
- Root cause: error-context-dropped
- Test: `src/lib/sandbox/vercel.storage.invariants.test.ts`, “Vercel Sandbox provider errors > list: every response that counts as a failure reports its HTTP status, request path and body, and never the token”
  - With the bug back: `Counterexample: [400,{"filler":1960,"kind":"html","leaksToken":false},"aaAa0aaaa000aaa0AA0Aa0AA"]`
- Test: `src/lib/sandbox/vercel.storage.invariants.test.ts`, “Vercel Sandbox provider errors > stop: every response that counts as a failure reports its HTTP status, request path and body, and never the token”
  - With the bug back: `Counterexample: [400,{"filler":0,"kind":"html","leaksToken":false},"a0aaa00AaaAAaAaAAA00A0aa"]`
- Test: `src/lib/sandbox/vercel.storage.invariants.test.ts`, “Vercel Sandbox provider errors > exec: every response that counts as a failure reports its HTTP status, request path and body, and never the token”
  - With the bug back: `Counterexample: [400,{"filler":0,"kind":"html","leaksToken":false},"00AAAAA00aA00AA0a0aa0aAA"]`
- Test: `src/lib/sandbox/vercel.storage.invariants.test.ts`, “Vercel Sandbox provider errors > writeFile: every response that counts as a failure reports its HTTP status, request path and body, and never the token”
  - With the bug back: `Counterexample: [400,{"filler":0,"kind":"html","leaksToken":false},"aAAAAaaaaAaA00aaAaAaaAa0"]`
- Test: `src/lib/sandbox/vercel.storage.invariants.test.ts`, “Vercel Sandbox provider errors > readFile: every response that counts as a failure reports its HTTP status, request path and body, and never the token”
  - With the bug back: `Counterexample: [400,{"filler":1960,"kind":"html","leaksToken":false},"a0AaaA0AaaA00AAaAa0aAA0a"]`
- Test: `src/lib/sandbox/vercel.storage.invariants.test.ts`, “Vercel Sandbox provider errors > create: every response that counts as a failure reports its HTTP status, request path and body, and never the token”
  - With the bug back: `Counterexample: [400,{"filler":0,"kind":"html","leaksToken":false},"aAAaA0A0aaaaa0AAAa0AA00A"]`

### cfa1705e-2: Reruns credited to the system user

- Fix: [`cfa1705e`](https://github.com/anantjain-xyz/wallie-dev/commit/cfa1705e830c2dc9332c4479ef3261982d4b3731) ([#125](https://github.com/anantjain-xyz/wallie-dev/pull/125))
- Invariant: For every reviewer, session creator and state of the previous job, the job a rejection newly queues and every run of it carry the reviewer's member id, and the requester of a run is shown by full name, username, kind or role, never blank.
- Root cause: lost-actor-attribution
- Test: `supabase/tests/rejection_requester_invariants.sql`, “the job and run a rejection queues belong to the member who rejected, whoever created the session”
  - With the bug back: `(3,t,t,cfa1705e-0003-4000-8000-000000000003,,cfa1705e-0003-4000-8000-000000000003) (4,t,t,cfa1705e-0003-4000-8000-000000000003,,cfa1705e-0003-4000-8000-000000000003)`
- Test: `supabase/tests/rejection_requester_invariants.sql`, “every attempt at the work a rejection queued belongs to the member who rejected”
  - With the bug back: `(14,cfa1705e-0003-4000-8000-000000000004,2,) (34,cfa1705e-0003-4000-8000-000000000001,2,)`
- Test: `src/lib/sessions/follow-up-requester.invariants.test.ts`, “followUpSessionCommand > queues the rerun in the name of the member who rejected, for a plain rejection, a keyed one and its retry”
  - With the bug back: `Counterexample: ["00000000-0000-1000-8000-000000000000",undefined," "]`
- Test: `src/features/wallie/run-requester.invariants.test.tsx`, “the requester of a run > is shown by full name, else username, else kind or role, and is never blank or unknown”
  - With the bug back: `Counterexample: [{"avatarUrl":null,"fullName":" ","id":"member","isActive":true,"kind":"human","role":"member","userId":null,"username":""}]`
- Note: The two places that queue a job and the one that queues its run each have their own proof. The command that passes the id is covered by src/lib/sessions/follow-up-requester.invariants.test.ts and the label by src/features/wallie/run-requester.invariants.test.tsx. A rejection that adopts an already queued manual retry keeps that retry's requester by design and is outside the invariant.

### d06a04d2-1: Schema added to an already-applied migration never reaches production

- Fix: [`d06a04d2`](https://github.com/anantjain-xyz/wallie-dev/commit/d06a04d2dcd66bcb9e9a521414f8f9c9dad35b3d) ([#167](https://github.com/anantjain-xyz/wallie-dev/pull/167))
- Invariant: For every set of base-branch migrations and every set of edits, deletions, renames and additions, when no squash is in progress, exactly the base files whose bytes changed are reported as modified.
- Root cause: applied-migration-edited
- Test: `src/lib/verification/migration-hygiene.storage.invariants.test.ts`, “migrations that exist on the base branch > reports as modified every base migration whose bytes changed, and no other file”
  - With the bug back: `Counterexample: [{"added":[{"name":"20260501000002_added.sql","version":"20260501000002"},{"name":"20260501000000_added.sql","version":"20260501000000"},{"name":"20260501000001_added.sql","version":"20260501000001"}],"b…`
- Note: The migration files of this fix were squashed into the baseline 20260422000000_init.sql. The test covers the guard that replaced the manual rename: the hygiene rule run by pnpm check:migrations.

### d5ba6e1f-5: Realtime channels joined before the user's token was set

- Fix: [`d5ba6e1f`](https://github.com/anantjain-xyz/wallie-dev/commit/d5ba6e1fac0028daef65f150310aca05f89b48fd) ([#559](https://github.com/anantjain-xyz/wallie-dev/pull/559))
- Invariant: For every channel opened through subscribeAuthenticatedChannel and every completion order of session loading, setAuth and cancellation, subscribe runs only after setAuth resolved with that session's token, never without a session and never after cancellation.
- Root cause: missing-await-ordering
- Test: `src/lib/supabase/realtime-subscription.invariants.test.ts`, “authenticated channel subscription > joins each channel only after its current token reached the realtime client, and never once cancelled, in every completion order”
  - With the bug back: `Counterexample: [schedulerFor()'`

### d6b794cd-1: Provider name lookup returned inherited object members

- Fix: [`d6b794cd`](https://github.com/anantjain-xyz/wallie-dev/commit/d6b794cd86d9f759cdede0a4187b23c30bbbdd42) ([#649](https://github.com/anantjain-xyz/wallie-dev/pull/649))
- Invariant: For every string, normalizeAgentProviderName returns null or a supported provider, inherited Object.prototype names included.
- Root cause: prototype-key-lookup
- Test: `src/lib/agent-config/contracts.invariants.test.ts`, “agent config contracts normalizes every string to null or a supported provider”
  - With the bug back: `Counterexample: ["constructor"]`

### daeb4989-2: OpenRouter could route a foreman call to an endpoint that ignores max_tokens

- Fix: [`daeb4989`](https://github.com/anantjain-xyz/wallie-dev/commit/daeb4989fd44f2459f026373190e3e8cb7d6eefc) ([#1266](https://github.com/anantjain-xyz/wallie-dev/pull/1266))
- Invariant: For every endpoint list, a paid foreman request is sent only if some endpoint supports max_tokens; it always sets require_parameters and its max_price is the dearest price among the endpoints that support every parameter sent.
- Root cause: limit-not-enforced-by-provider
- Test: `src/lib/factory-workflows/foreman-openrouter.invariants.test.ts`, “OpenRouter foreman invariants > pays only for endpoints that honour every parameter it sends, max_tokens included, and caps the price at the dearest of them”
  - With the bug back: `Counterexample: [[{"pricing":{"prompt":"0.000000000","completion":"0.000000000"}}]]`

### e3a2e0d8-1: Cursor login URL is never written, popup stays blank

- Fix: [`e3a2e0d8`](https://github.com/anantjain-xyz/wallie-dev/commit/e3a2e0d822d86ec82b4100776a9ade7f06dc9e18) ([#386](https://github.com/anantjain-xyz/wallie-dev/pull/386))
- Invariant: For any login URL and any answer to its write, the URL is written to the claimed flow before the login handler settles, and the sign-in ends as an error when that write fails or finds the claim lost.
- Root cause: unawaited-lazy-query
- Test: `src/lib/cursor/auth-processor.invariants.test.ts`, “Cursor sign-in invariants > stores every login URL on the claimed flow before its handler settles, and ends the sign-in as an error when that write fails or finds the claim lost”
  - With the bug back: `Counterexample: ["http://a.aa",{"result":"done","latencyMs":0}]`

### e5eeab5c-1: Sessions could be created before onboarding finished

- Fix: [`e5eeab5c`](https://github.com/anantjain-xyz/wallie-dev/commit/e5eeab5c750635575bcd14be62d57874ed9655c3) ([#89](https://github.com/anantjain-xyz/wallie-dev/pull/89))
- Invariant: For every onboarding status other than completed, a missing row included, createSessionCommand (the one path of the session API and the browser) refuses with the setup message and calls no creating function; with a completed one it creates the session.
- Root cause: missing-precondition-check
- Test: `src/lib/sessions/creation-command-admission.invariants.test.ts`, “createSessionCommand > creates a session only in a workspace whose onboarding is completed, for every other status, a missing row and every way to submit”
  - With the bug back: `AssertionError: {"active":null,"entry":{"factory":false,"request":false},"status":null}: expected { message: null, ok: true, writes: 1 } to deeply equal { …(3) }`
- Note: The client guard and the RLS insert policy of the original fix are gone: browsers no longer insert sessions, POST /api/sessions runs this command. Sessions from Linear, Slack, GitHub and service principals do not pass through it and are outside the invariant.

### eca37af3-2: All-factories views returned data of archived factories

- Fix: [`eca37af3`](https://github.com/anantjain-xyz/wallie-dev/commit/eca37af3385d3caccf73fe3b8f5214a2ab437792) ([#922](https://github.com/anantjain-xyz/wallie-dev/pull/922))
- Invariant: For any mix of active and archived factories, the all-factories Inbox, Board, Sessions and Runs views each show exactly the rows of the active factories.
- Root cause: missing-status-filter
- Test: `src/app/api/factories/all-factories.invariants.test.ts`, “All-factories invariants > Inbox across all factories shows exactly the rows of the active factories, none of an archived one”
  - With the bug back: `Counterexample: [[{"status":"archived","rows":1,"id":"57300001-0000-4000-8000-000000000001","name":"Factory 1"}]]`
- Test: `src/app/api/factories/all-factories.invariants.test.ts`, “All-factories invariants > Board across all factories shows exactly the rows of the active factories, none of an archived one”
  - With the bug back: `Counterexample: [[{"status":"archived","rows":1,"id":"57300001-0000-4000-8000-000000000001","name":"Factory 1"}]]`
- Test: `src/app/api/factories/all-factories.invariants.test.ts`, “All-factories invariants > Sessions across all factories shows exactly the rows of the active factories, none of an archived one”
  - With the bug back: `Counterexample: [[{"status":"archived","rows":1,"id":"57300001-0000-4000-8000-000000000001","name":"Factory 1"}]]`
- Test: `src/app/api/factories/all-factories.invariants.test.ts`, “All-factories invariants > Runs across all factories shows exactly the rows of the active factories, none of an archived one”
  - With the bug back: `Counterexample: [[{"status":"archived","rows":1,"id":"57300001-0000-4000-8000-000000000001","name":"Factory 1"}]]`

### ed49dc99-1: The bot could not see its own cards, their outcomes or the notices in its thread

- Fix: [`ed49dc99`](https://github.com/anantjain-xyz/wallie-dev/commit/ed49dc9926a654656c44eb2f5b05cc1a444de453) ([#1295](https://github.com/anantjain-xyz/wallie-dev/pull/1295))
- Invariant: For any thread of at most 46 rows that opens with a member message, the prompt shows each card an earlier turn stored, before or after the answered message, with its current outcome (waiting, expired, confirmed, dismissed or failed), each notice an earlier turn stored, and each resolution and session event before the answered message once, or counts it as left out; and for any thread it states the exact number of messages stored before the answered message that are not shown (a reply stored after it that does not fit is not counted).
- Root cause: incomplete-context-projection
- Test: `src/lib/bots/worker.invariants.test.ts`, “bot turn context invariants > shows each earlier turn's card with its current outcome, each notice an earlier turn stored, and each resolution and session event before the answered message once, or counts it as left out, in logs of up to 46 rows”
  - With the bug back: `Counterexample: [[{"do":"notice","ofTurn":false}],[],0]`
- Test: `src/lib/bots/worker.invariants.test.ts`, “bot turn context invariants > tells the model exactly how many messages stored before the one it answers it is not shown, for every thread length and size, but does not count a later reply that does not fit”
  - With the bug back: `Counterexample: [[{"author":"bot","size":0}],[]]`

### ed4b3a80-1: Template placeholders for hyphenated stage slugs never rendered

- Fix: [`ed4b3a80`](https://github.com/anantjain-xyz/wallie-dev/commit/ed4b3a80ccba9165a247e00afcb94cf75497282a) ([#374](https://github.com/anantjain-xyz/wallie-dev/pull/374))
- Invariant: For every stage slug allowed by pipeline_stages_slug_format, {{artifact.previousStages.&lt;slug>}} renders its value and {{#if artifact.previousStages.&lt;slug>}} is evaluated (slugs that name an Object.prototype member and have no artifact excepted, see elsewhere).
- Root cause: input-format-not-normalized
- Test: `src/lib/prompt-templates/render.invariants.test.ts`, “renderTemplate invariants > replaces the artifact placeholder of every valid stage slug, hyphenated or not”
  - With the bug back: `Counterexample: ["a-a",""]`
- Test: `src/lib/prompt-templates/render.invariants.test.ts`, “renderTemplate invariants > evaluates a conditional on the artifact of every valid stage slug, hyphenated or not”
  - With the bug back: `Counterexample: ["a-a",false]`

### ef0b496c-1: Applied migrations could be edited or renamed without any check failing

- Fix: [`ef0b496c`](https://github.com/anantjain-xyz/wallie-dev/commit/ef0b496cc516d923488beb9d772e868dc489b627) ([#1146](https://github.com/anantjain-xyz/wallie-dev/pull/1146))
- Invariant: For every set of base-branch migrations and every set of edits, deletions, renames and additions, when no squash is in progress, each edited, deleted or renamed base file and each new file whose version is not after the latest base version is reported, and pnpm check:migrations applies the edit and deletion rules to a real checkout.
- Root cause: documented-rule-not-enforced
- Test: `src/lib/verification/migration-hygiene.storage.invariants.test.ts`, “migrations that exist on the base branch > reports as modified every base migration whose bytes changed, and no other file”
  - With the bug back: `Counterexample: [{"added":[{"name":"20260501000003_added.sql","version":"20260501000003"},{"name":"20260501000000_added.sql","version":"20260501000000"}],"base":[{"change":"keep","content":"","name":"20260501000001_base…`
- Test: `src/lib/verification/migration-hygiene.storage.invariants.test.ts`, “migrations that exist on the base branch > reports as deleted every base migration that was deleted or renamed, and no other file”
  - With the bug back: `Counterexample: [{"added":[{"name":"20260501000000_added.sql","version":"20260501000000"},{"name":"20260501000002_added.sql","version":"20260501000002"},{"name":"20260501000001_added.sql","version":"20260501000001"}],"b…`
- Test: `src/lib/verification/migration-hygiene.storage.invariants.test.ts`, “migrations that exist on the base branch > reports as out of order every new file name whose version is not after the latest base version”
  - With the bug back: `Counterexample: [{"added":[{"name":"20260501000003_added.sql","version":"20260501000003"},{"name":"20260501000002_added.sql","version":"20260501000002"},{"name":"20260501000000_added.sql","version":"20260501000000"}],"b…`
- Test: `src/lib/verification/migration-hygiene.storage.invariants.test.ts`, “pnpm check:migrations > fails in a real checkout for every edited, deleted or renamed base migration, and passes when all are untouched”
  - With the bug back: `Counterexample: [["keep","edit","keep"]]`

### f163957d-1: Capability check ran against the fake sandbox

- Fix: [`f163957d`](https://github.com/anantjain-xyz/wallie-dev/commit/f163957db21fb6af2ac7e3bc12632e6f20e37c8d) ([#119](https://github.com/anantjain-xyz/wallie-dev/pull/119))
- Invariant: For every value of WALLIE_SANDBOX_IMPL (unset, empty, fake, each provider, unknown) and every provider, a capability check creates its sandbox through the driver and connection of the selected workspace connection.
- Root cause: test-double-in-verification
- Test: `src/lib/sandbox-capabilities/server-provider.invariants.test.ts`, “the provider of a capability check > is the 'e2b' workspace connection when WALLIE_SANDBOX_IMPL is 'fake'”
  - With the bug back: `AssertionError: expected [ 'fake-sandbox-2' ] to deeply equal [ 'e2b-1' ]`
- Note: All 7 x 3 combinations are enumerated with it.each; the real @/lib/sandbox dispatch runs, only the SDK drivers are mocked.

### f163957d-3: Probe output capture was unreliable

- Fix: [`f163957d`](https://github.com/anantjain-xyz/wallie-dev/commit/f163957db21fb6af2ac7e3bc12632e6f20e37c8d) ([#119](https://github.com/anantjain-xyz/wallie-dev/pull/119))
- Invariant: For every probe command whose capture files are readable, the git, node, package manager and agent CLI results are judged by what the command wrote to its own two files, whatever part of the output the SDK reports; no two commands share a file.
- Root cause: unreliable-output-channel
- Test: `src/lib/sandbox-capabilities/probe-results.invariants.test.ts`, “probeSandboxCapabilities > judges each command by the files it alone wrote, however much of its output the SDK lost”
  - With the bug back: `Counterexample: [{"git":{"code":0,"stderr":"","stdout":"!"},"node":{"code":0,"stderr":"","stdout":"!"},"packageManager":{"code":0,"stderr":"","stdout":"!"},"agentCli":{"code":0,"stderr":"","stdout":"!"},"playwrightCheck…`

### f2da2c0e-1: Retry silently fell back to an enqueue that drops the checkpoint

- Fix: [`f2da2c0e`](https://github.com/anantjain-xyz/wallie-dev/commit/f2da2c0e0ccab0a020d7423574cf15d16f046e50) ([#908](https://github.com/anantjain-xyz/wallie-dev/pull/908))
- Invariant: For every retry of an unpinned session and every error of enqueue_session_retry_with_checkpoint, that error is thrown and no other enqueue RPC is called.
- Root cause: fallback-hides-error
- Test: `src/lib/wallie/service.invariants.test.ts`, “queued run invariants > surfaces every checkpoint RPC error of an unpinned retry without calling another enqueue RPC”
  - With the bug back: `Counterexample: [{"code":"PGRST202","details":"","hint":"","message":""},"00000000-0000-1000-8000-000000000000",{"saved":"claude_code","canonical":"claude-code"}]`

### fbb271c6-2: Template values were expanded a second time

- Fix: [`fbb271c6`](https://github.com/anantjain-xyz/wallie-dev/commit/fbb271c6ef5e2c36908f16b995358b3cf9905f39) ([#307](https://github.com/anantjain-xyz/wallie-dev/pull/307))
- Invariant: For every sequence of text, placeholders and un-nested conditional blocks, each inserted value appears verbatim, including values that contain template syntax.
- Root cause: double-evaluation
- Test: `src/lib/prompt-templates/render.invariants.test.ts`, “renderTemplate invariants > inserts every value verbatim, inside or outside a conditional block, even when it contains template syntax”
  - With the bug back: `Counterexample: [{"values":{"first":"{{secret}}\n{{$&","second":"x$&"},"source":"{{#if yes}}{{first}}{{/if}}","expected":"{{secret}}\n{{$&"}]`
