# Bug-fix invariants: Scripts, CI and configuration

How to read this: [README](README.md).

### 075d6fdb-1: The pgTAP suite never ran in CI

- Fix: [`075d6fdb`](https://github.com/anantjain-xyz/wallie-dev/commit/075d6fdbab343e0ecbe8b1b4949dc13dc7101042) ([#417](https://github.com/anantjain-xyz/wallie-dev/pull/417))
- Invariant: Every .sql or .pg file under supabase/tests is selected by exactly one shard of a job that the database-tests gate needs, and that gate runs on every pull request into main.
- Root cause: gate-not-wired
- Test: `src/lib/verification/ci-workflows.invariants.test.ts`, “required CI gates > every pgTAP file runs in exactly one shard of a job that database-tests waits for on every pull request into main”
  - With the bug back: `AssertionError: expected [ [ …(2) ], …(296) ] to deeply equal []`
- Note: A second test runs the gate script for all 16 result pairs and passes only on success/success. That database-tests is a required check is a GitHub setting outside the repository.

### 0f476f40-1: Settings specs did not expect the lazily loaded Bot spending section

- Fix: [`0f476f40`](https://github.com/anantjain-xyz/wallie-dev/commit/0f476f407f0e1a3e0efa9815331c5d4bc4968024) ([#1301](https://github.com/anantjain-xyz/wallie-dev/pull/1301))
- Invariant: For the usage page as owner and as member at two widths, and for the settings workbench usage page, the section headings each spec lists equal the headings of the fully loaded page, including the lazy Bot spending section.
- Root cause: async-content-missing-from-test-expectation
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > the Usage section list each settings spec expects is the fully loaded page, for every role and width”
  - With the bug back: `AssertionError: page #workspace-sections h2[data-settings-heading] toHaveText(Usage,Run exports,Maintenance); found ["Usage","Bot spending","Run exports","Maintenance"]: expected false to be true // Object.is equality`
- Note: The spec enumerates its roles; both specs run in full against the real fixture page.

### 13cfc028-1: The iOS page ran under the home indicator and rounded corners

- Fix: [`13cfc028`](https://github.com/anantjain-xyz/wallie-dev/commit/13cfc0280b14fc887b64d7bece7af18c0797454f) ([#1322](https://github.com/anantjain-xyz/wallie-dev/pull/1322))
- Invariant: For every screen size and safe-area inset, the anchor constraints that the iOS root controller puts on the web view place it on exactly the safe area.
- Root cause: safe-area-not-applied
- Test: `src/lib/verification/ios-shell.invariants.test.ts`, “iOS shell web views > are laid out on exactly the safe area, for every screen size and inset”
  - With the bug back: `Counterexample: [320,320,{"top":0,"bottom":0,"leading":0,"trailing":1}]`
- Note: The constraints and the hosted controller are read from the Swift source and solved for generated geometry; UIKit itself runs only in the ios.yml simulator check. The contentInset change of the same fix is harmless alone (a pinned web view has no inset left to add) and is not covered.

### 13cfc028-2: The iOS app showed an empty canvas while the first page loaded

- Fix: [`13cfc028`](https://github.com/anantjain-xyz/wallie-dev/commit/13cfc0280b14fc887b64d7bece7af18c0797454f) ([#1322](https://github.com/anantjain-xyz/wallie-dev/pull/1322))
- Invariant: For every cold start, the launch image covers the web view until the first load ends or 10 seconds pass, and it is then removed.
- Root cause: missing-loading-state
- Outcome: **no-test**
- Reason: The behaviour is a private Swift state machine over WKWebView.isLoading, the main dispatch queue and UIView animation. Running it needs UIKit and WebKit on a macOS simulator (the xcode-27 GitHub-hosted runner); there is no Swift toolchain here, and the logic has no JavaScript part to extract. Only a check that the showLaunchCover() line still exists would be possible, which is a change detector.

### 13cfc028-3: The iOS app had no way back to the previous page

- Fix: [`13cfc028`](https://github.com/anantjain-xyz/wallie-dev/commit/13cfc0280b14fc887b64d7bece7af18c0797454f) ([#1322](https://github.com/anantjain-xyz/wallie-dev/pull/1322))
- Invariant: For every web view the iOS shell creates (the main one and the same-site sheet), back and forward swipe gestures are on.
- Root cause: missing-navigation-affordance
- Test: `src/lib/verification/ios-shell.invariants.test.ts`, “iOS shell web views > can all be swiped back and forward”
  - With the bug back: `AssertionError: expected [ 'WallieBridgeViewController' ] to deeply equal []`
- Note: All Swift classes that own a web view are enumerated from source; the gesture itself needs a device.

### 13cfc028-4: Downloads did nothing in the iOS app

- Fix: [`13cfc028`](https://github.com/anantjain-xyz/wallie-dev/commit/13cfc0280b14fc887b64d7bece7af18c0797454f) ([#1322](https://github.com/anantjain-xyz/wallie-dev/pull/1322))
- Invariant: For every sequence of taps on, and click() calls on, links with a download attribute and a blob: or data: URL, attached to the page or not, the iOS page script posts each file's exact name and bytes (or the read error) to the app once, and it leaves every other link to the page.
- Root cause: webview-unsupported-browser-feature
- Test: `src/lib/verification/ios-shell.invariants.test.ts`, “iOS shell downloads > post the exact name and bytes of every in-memory file whose link is tapped or click()ed, once, and leave other links alone”
  - With the bug back: `Counterexample: [[{"how":"attached","link":"blob","download":"export.csv","bytes":Uint8Array.from([]),"readable":true,"pageStopsEvent":false}]]`
- Note: The script is taken from the Swift source of the plugins the main web view registers and run in jsdom; the native share sheet is checked only in ios.yml.

### 1643f1be-2: Late-identity pgTAP test could not fail

- Fix: [`1643f1be`](https://github.com/anantjain-xyz/wallie-dev/commit/1643f1befef5c06438177cc5ec9508819a0220b6) ([#1025](https://github.com/anantjain-xyz/wallie-dev/pull/1025))
- Invariant: In every statement of supabase/tests, no argument of is(), isnt(), ok(), is_deeply(), jsonb_build_object() or jsonb_build_array() reads a table that the body of a public or internal RPC called directly in a sibling argument writes, except two named sites.
- Root cause: stale-snapshot-read
- Test: `src/lib/verification/pgtap-suite.invariants.test.ts`, “pgTAP suite > never reads a table in the same assertion or JSON value as a product RPC call that writes it, outside two named places”
  - With the bug back: `AssertionError: expected [ …(2) ] to deeply equal []`

### 18b6bb55-3: Keystrokes from a timed-out test leaked into the next one

- Fix: [`18b6bb55`](https://github.com/anantjain-xyz/wallie-dev/commit/18b6bb55a0d03f3c862e0392ac87d9e969756135) ([#1174](https://github.com/anantjain-xyz/wallie-dev/pull/1174))
- Invariant: For every text and every keystroke at which a test ends before its user-event typing does, through setup() or the direct API, none of the remaining keystrokes reach the next test's focused field.
- Root cause: cross-test-state-leak
- Test: `src/lib/verification/user-event-isolation.invariants.test.ts`, “user input a finished test left behind > never reaches the next test's focused field, whatever the text, the point it stopped at and the API”
  - With the bug back: `AssertionError: [{"after":1,"direct":true,"text":" "},{"after":3,"direct":false,"text":" r b"},{"after":1,"direct":true,"text":"kgN"},{"after":1,"direct":true,"text":" z.d...h"},{"after":1,"direct":false,"text":".dtlAz"…`

### 18b6bb55-4: First Cloudflare sandbox test paid the SDK import in its own timeout

- Fix: [`18b6bb55`](https://github.com/anantjain-xyz/wallie-dev/commit/18b6bb55a0d03f3c862e0392ac87d9e969756135) ([#1174](https://github.com/anantjain-xyz/wallie-dev/pull/1174))
- Invariant: Every workerd test file that imports an unmocked exported async function of the sandbox index or the provider contract, which load adapters lazily, statically imports, directly or through one local helper, every provider adapter it names, or all of them when it names none or takes the whole provider list.
- Root cause: lazy-import-in-test-budget
- Test: `src/lib/verification/cloudflare-adapter-imports.invariants.test.ts`, “Cloudflare runtime tests > every workerd test file that calls a lazy sandbox loader imports each adapter it can reach during collection”
  - With the bug back: `AssertionError: expected [ …(3) ] to deeply equal []`
- Note: Scan over every cloudflare/tests/\*.test.ts file; the loader functions are read from the two modules, so a new one is covered. Loads that production code triggers indirectly are not traced.

### 18b6bb55-5: Maintenance tests passed while their tasks were failing

- Fix: [`18b6bb55`](https://github.com/anantjain-xyz/wallie-dev/commit/18b6bb55a0d03f3c862e0392ac87d9e969756135) ([#1174](https://github.com/anantjain-xyz/wallie-dev/pull/1174))
- Invariant: For two full monitor periods of consecutive ticks, a maintenance pass over a healthy empty database logs no retry and calls the invariant monitor exactly when the tick is a multiple of the monitor period; and for any subset of eleven named maintenance RPCs failing, at any tick, exactly the tasks that need them log a retry.
- Root cause: incomplete-test-double
- Test: `cloudflare/tests/github-maintenance.test.ts`, “runs independent maintenance when 'all tasks succeed'”
  - With the bug back: `AssertionError: expected [ 'plan auto-approval' ] to deeply equal []`
- Test: `cloudflare/tests/maintenance.invariants.test.ts`, “at every tick, a maintenance pass over a healthy empty database retries no task, and calls the invariant monitor exactly on its own ticks”
  - With the bug back: `AssertionError: expected { tick: 29934720, retried: [ …(2) ] } to deeply equal { tick: 29934720, retried: [] }`
- Note: The original defect was in a test file. Three proofs put it back there, one for each missing query method (is, not, range), and the assertions the fix added report it; a fourth puts it in the stub of the new test. The clock half (tick: Date.now()) has no mutation: the new test enumerates the ticks instead of reading the clock.

### 23544aec-1: Worker startup crashes print no stack trace

- Fix: [`23544aec`](https://github.com/anantjain-xyz/wallie-dev/commit/23544aecd3d5bde53f0568794fdf2a17a351dcd7) ([#170](https://github.com/anantjain-xyz/wallie-dev/pull/170))
- Invariant: For every value thrown (Error with stack, 300 kB message, string, undefined) while the entry's module graph loads, while the entry is evaluated, after start, or in a floating promise, the package.json worker command, run on a stand-in entry module, writes a `[worker]` line with the stack or value to stderr and exits 1.
- Root cause: handler-installed-too-late
- Test: `src/lib/verification/worker-crash-handlers.invariants.test.ts`, “worker start command > logs a [worker] line with the stack or thrown value and exits 1 for any failure while the module graph loads”
  - With the bug back: `AssertionError: an Error: .env.local not found. Continuing without it.`
- Test: `src/lib/verification/worker-crash-handlers.invariants.test.ts`, “worker start command > logs a [worker] line with the stack or thrown value and exits 1 for any failure after start”
  - With the bug back: `AssertionError: an Error: .env.local not found. Continuing without it.`
- Test: `src/lib/verification/worker-crash-handlers.invariants.test.ts`, “worker start command > logs a [worker] line with the stack or thrown value and exits 1 for any failure in a floating promise”
  - With the bug back: `AssertionError: an Error: .env.local not found. Continuing without it.`
- Test: `src/lib/verification/worker-crash-handlers.invariants.test.ts`, “worker start command > logs a [worker] line with the stack or thrown value and exits 1 for any failure while the entry is evaluated”
  - With the bug back: `AssertionError: an Error: .env.local not found. Continuing without it.`
- Note: The domain is the finite product of failure moment and thrown value kind, enumerated in full. The pre-fix command also exited 1 through the Node default; what it lacked was the worker-labelled report.

### 251d42b7-2: 16 of 24 factory-reference e2e tests failed on main because the spec was stale

- Fix: [`251d42b7`](https://github.com/anantjain-xyz/wallie-dev/commit/251d42b76b7b880ed526f94ff9a8cd369b73427a) ([#1272](https://github.com/anantjain-xyz/wallie-dev/pull/1272))
- Invariant: For both viewports (1440 and 390 px, light theme), the reference suite Pipeline, Review, Workspace and Settings, and Onboarding tests pass against the real fixture pages, its Sessions test finds the scope control shown at that width, and the Pipeline, Workspace, Settings and Onboarding pages make no request the suite leaves unstubbed.
- Root cause: stale-test-after-ui-change
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > the reference suite stubs every request its Pipeline, Settings and Onboarding pages make and names what they show, at every width”
  - With the bug back: `AssertionError: Unstubbed fixture requests: expected [ …(2) ] to deeply equal []`
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > the reference suite finds the Sessions scope and the focused feedback field where the app puts them, at every width”
  - With the bug back: `Error: no element for page role=radio[/^All/]`
- Note: Enumerates the page tests at both widths. The Sessions test runs up to its row links, which the phone ledger hides by container width, a rule jsdom cannot evaluate; every line the fix changed there comes before that point. The dark theme repeats the same steps and is not run.

### 2bc0eb91-1: Codex environment setup failed on Corepack signatures

- Fix: [`2bc0eb91`](https://github.com/anantjain-xyz/wallie-dev/commit/2bc0eb9148de1ff53ca7f0fdc3fef5f061af86ed)
- Invariant: For every environment file under .codex/environments, with or without a Corepack pnpm shim, with or without a local env file and for any worktree folder name of letters, digits, spaces and common punctuation, the setup script installs the lockfile in the worktree with the pnpm version package.json pins, even when every Corepack command fails on stale signing keys.
- Root cause: stale-tool-dependency
- Test: `src/lib/verification/codex-environment.invariants.test.ts`, “Codex environment setup > every Codex environment installs the lockfile with the pinned pnpm when Corepack's signing keys are stale, with or without a Corepack pnpm shim”
  - With the bug back: `Counterexample: [{"path":".codex/environments/environment.toml","script":"cd \"$CODEX_WORKTREE_PATH\"\n\ncorepack enable\ncorepack prepare pnpm@10.15.0 --activate\npnpm install --frozen-lockfile\n\n# For Codex-created l…`
- Note: The old Corepack is a stub that fails as the real one did ("Cannot find matching keyid"); npm is a stub that records the package it is asked to run.

### 2bf5a42d-1: Debian 13 runtime base still failed the release vulnerability gate

- Fix: [`2bf5a42d`](https://github.com/anantjain-xyz/wallie-dev/commit/2bf5a42d50d881c76706cbd16521ccdb1ff7aca4) ([#492](https://github.com/anantjain-xyz/wallie-dev/pull/492))
- Invariant: Every tracked Dockerfile except the benchmark replay image starts only from a digest-pinned minimal Amazon Linux release, copies from no other image, and installs system packages only through dnf pinned to that same release.
- Root cause: vulnerable-base-image
- Test: `src/lib/verification/container-images.invariants.test.ts`, “runtime container images > every deployed Dockerfile builds only on a digest-pinned minimal Amazon Linux release and installs system packages only from that same release”
  - With the bug back: `AssertionError: expected { …(2) } to deeply equal { 'docker/web.Dockerfile': [], …(1) }`
- Note: Scan over every Dockerfile and every install command.

### 2ebb96d5-1: Seeded capability payload has the wrong shape

- Fix: [`2ebb96d5`](https://github.com/anantjain-xyz/wallie-dev/commit/2ebb96d5e979cdcbbc593d35d75f8590aa170aed) ([#224](https://github.com/anantjain-xyz/wallie-dev/pull/224))
- Invariant: For every capability of every sandbox check the seed records for the demo workspace, the name is one the probe reports and the value holds a boolean ok and a text detail.
- Root cause: seed-data-wrong-shape
- Test: `supabase/tests/demo_seed_invariants.sql`, “every capability of every seeded check is a probed capability with a boolean ok and a text detail”
  - With the bug back: `(18b2c3d4-0001-4000-8000-000000000001,test) (18b2c3d4-0001-4000-8000-000000000001,build)`

### 2ebb96d5-2: Seeded sessions have no matching run history

- Fix: [`2ebb96d5`](https://github.com/anantjain-xyz/wallie-dev/commit/2ebb96d5e979cdcbbc593d35d75f8590aa170aed) ([#224](https://github.com/anantjain-xyz/wallie-dev/pull/224))
- Invariant: For every seeded demo session: it has a run; each stage with an artifact or approval has a successful run; if it is in progress, its current stage has a queued run without a job; and none of its runs is running.
- Root cause: seed-data-inconsistent
- Test: `supabase/tests/demo_seed_invariants.sql`, “every seeded session has runs, and every stage with an artifact or an approval has a successful one”
  - With the bug back: `(18,build) (18,land)`
- Test: `supabase/tests/demo_seed_invariants.sql`, “every seeded session in progress has a queued run without a job for its stage, and no seeded run is running”
  - With the bug back: `(2) (2)`

### 3a1fa312-2: Live-finish pgTAP test passed on the wrong error

- Fix: [`3a1fa312`](https://github.com/anantjain-xyz/wallie-dev/commit/3a1fa312e2c6d26c96b3c0c1a64f200dd81ffbe4) ([#1011](https://github.com/anantjain-xyz/wallie-dev/pull/1011))
- Invariant: For every throws_ok in supabase/tests whose SQLSTATE a called product RPC (directly or through one pg_temp helper) raises from more than one check, the expected message is given, except for at most the frozen number of older assertions per file.
- Root cause: assertion-too-weak
- Test: `src/lib/verification/pgtap-suite.invariants.test.ts`, “pgTAP suite > gives the expected message in throws_ok when the called RPC raises that SQLSTATE from several checks, beyond the frozen per-file counts”
  - With the bug back: `AssertionError: expected [ [ …(2) ] ] to deeply equal []`
- Note: A ratchet: 49 older files hold assertions without a message. Those in files that roll back were run once with a wrong expected message to print the error they catch; each caught the check its description names. 0ef759aeb (#1345) raised factory_benchmarks.sql from 2 to 9: five new assertions, and two old ones whose RPC now raises PT409 from a second check; all nine were run the same way and catch the check they name.

### 3c191cc0-1: PR checks did not run typecheck or the privileged-import check

- Fix: [`3c191cc0`](https://github.com/anantjain-xyz/wallie-dev/commit/3c191cc0185b87acfa1127d41199bbaf910ed4cc) ([#314](https://github.com/anantjain-xyz/wallie-dev/pull/314))
- Invariant: For every set of failing checks, every command of the check:fast script runs in the lint-and-format job, which runs on every pull request into main and fails if any of them failed.
- Root cause: ci-gate-drift
- Test: `src/lib/verification/ci-workflows.invariants.test.ts`, “required CI gates > every command of check:fast runs in lint-and-format on every pull request into main, whichever other commands fail”
  - With the bug back: `Counterexample: [[]]`
- Note: The workflow is parsed and played by a small evaluator of the step conditions; an unknown condition fails the test.

### 3e2dc560-1: Email links land on the app root without sign-in parameters

- Fix: [`3e2dc560`](https://github.com/anantjain-xyz/wallie-dev/commit/3e2dc56058d842a2ab43547bc0815f3130be48ff) ([#181](https://github.com/anantjain-xyz/wallie-dev/pull/181))
- Invariant: For every return path outside /w/ or invitation token and every emailed token hash, each link and each printed address in the magic-link and invitation emails opens /auth/confirm on the app origin, which verifies that hash with the right type and redirects to the requested page.
- Root cause: callback-parameters-lost
- Test: `src/lib/verification/auth-email-links.invariants.test.ts`, “auth email links > signs in from every link and printed address of the magic-link email with the emailed token hash and returns to the requested page”
  - With the bug back: `Counterexample: ["/0","00a00a000aa00a0a0a00aa00a000aa0aaa00aaa0a0aaa0a0aaa0a000"]`
- Test: `src/lib/verification/auth-email-links.invariants.test.ts`, “auth email links > accepts every link and printed address of the invitation email with the emailed token hash and opens that invitation”
  - With the bug back: `Counterexample: ["--aaa---aa--a-a-aa--a-aa---a-------a-a----a","0a00aaa0aaa0a0aa0aaaaa0aa0000aa0000aaa0aa00a00aa0a000a00"]`

### 3e2dc560-4: Local auth config rejects redirects with a path

- Fix: [`3e2dc560`](https://github.com/anantjain-xyz/wallie-dev/commit/3e2dc56058d842a2ab43547bc0815f3130be48ff) ([#181](https://github.com/anantjain-xyz/wallie-dev/pull/181))
- Invariant: For every origin in additional_redirect_urls and every return path, Supabase Auth's glob rules accept the /auth/confirm URL on that origin.
- Root cause: allowlist-too-narrow
- Test: `src/lib/verification/auth-email-links.invariants.test.ts`, “auth email links > allows a confirmation redirect with any return path from every local origin Supabase Auth lists”
  - With the bug back: `Counterexample: ["/0"]`

### 41a704a8-7: Cloudflare dispatcher ignored wake-up read errors

- Fix: [`41a704a8`](https://github.com/anantjain-xyz/wallie-dev/commit/41a704a82899978c210589f85a37a0e7b389d553) ([#1163](https://github.com/anantjain-xyz/wallie-dev/pull/1163))
- Invariant: For every subset of the Dispatcher's four wake-up reads that returns an error, in both dispatch and sign-in-only mode, exactly the failing reads that mode performs are logged, each with its error message.
- Root cause: ignored-supabase-error
- Test: `cloudflare/tests/dispatcher.invariants.test.ts`, “every subset of the dispatcher's wake-up reads that fails is logged, each read once with its error, and no other read is”
  - With the bug back: `Counterexample: [[{"table":"bot_turns","read":"bot turns","always":false}],"statement timeout",true]`

### 4479c60e-1: Network apply policy lacked the Elastic IP attribute read

- Fix: [`4479c60e`](https://github.com/anantjain-xyz/wallie-dev/commit/4479c60eda989c40c9d60a861ba5268bcc7fe7b6) ([#532](https://github.com/anantjain-xyz/wallie-dev/pull/532))
- Invariant: For every resource and data source type declared in the staging-network Terraform, the network and private-connectivity policies together allow every read the provider makes to refresh it.
- Root cause: iam-missing-permission
- Test: `src/lib/aws/iam-policy-templates.invariants.test.ts`, “IAM policy templates > let the operator refresh every resource type the staging-network Terraform declares”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: The map from type to reads is hand kept from the provider's read functions; a type without an entry fails the test.

### 465f5607-1: A failed dispatch batch skipped Cloudflare maintenance

- Fix: [`465f5607`](https://github.com/anantjain-xyz/wallie-dev/commit/465f5607af3b9dc392c25b2357108f40dffa94fc) ([#790](https://github.com/anantjain-xyz/wallie-dev/pull/790))
- Invariant: For every outcome of the dispatch batch (success, returned error, rejection, hang) at any of its first three database steps, the first dispatch-enabled Dispatcher alarm of a minute starts one maintenance pass before a hanging batch finishes, unless the previous pass is still running; the previous pass's status can be read.
- Root cause: failure-coupled-tasks
- Test: `cloudflare/tests/dispatcher.invariants.test.ts`, “however the dispatch batch ends, the first dispatch-enabled alarm of a minute schedules maintenance once, before a slow batch finishes, unless an earlier pass is still running”
  - With the bug back: `Counterexample: ["returns an error","worker_dispatches",undefined]`

### 4940e003-1: ui-proof skill led sessions to garble Greptile's review in PR descriptions

- Fix: [`4940e003`](https://github.com/anantjain-xyz/wallie-dev/commit/4940e003c72d0b987cc29046d050a71f744d60ab) ([#1325](https://github.com/anantjain-xyz/wallie-dev/pull/1325))
- Invariant: For every PR description made of Greptile badge headings, prioritised findings and lines without Greptile markup, running the ui-proof skill's re-save commands stores each heading and finding as plain Markdown (title, priority, comment link kept) and leaves every other line unchanged.
- Root cause: agent-instructions-omit-lossy-round-trip
- Test: `src/lib/verification/agent-skills.invariants.test.ts`, “ui-proof skill, re-saving a PR description > turns every Greptile heading and finding into plain Markdown and leaves every other line alone”
  - With the bug back: `Counterexample: [[],{"html":"<h2>Confidence Score: 0/5<a href=\"https://app.greptile.com/Retrigger?id=1&amp;sig=a\"><picture><source media=\"(prefers-color-scheme: dark)\" srcset=\"https://greptile-static-assets.s3.amaz…`
- Note: The commands are extracted from SKILL.md and run with bash and perl against a stub gh. That GitHub garbles raw HTML on write is outside the repository and not reproduced; the test checks that no such HTML is written back.

### 4fc30fdf-3: factory-navigation e2e expected a legacy ?category=personal URL the page no longer emits

- Fix: [`4fc30fdf`](https://github.com/anantjain-xyz/wallie-dev/commit/4fc30fdf0d56791aba3fd80142bd0cef2ec5ac57) ([#1226](https://github.com/anantjain-xyz/wallie-dev/pull/1226))
- Invariant: Every href expectation (toHaveAttribute) in a browser spec whose written value names Settings or Workspace matches a URL the current section homes table produces, except two named stale expectations.
- Root cause: stale-test-after-ui-change
- Test: `src/lib/verification/e2e-spec-sources.invariants.test.ts`, “destinations the browser specs expect > every Settings or Workspace href a spec expects is one the current route helpers can produce, outside the named exceptions”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: Scan over every spec, checked against the real route helpers; a matching value the scan cannot turn into a pattern fails. Values held in variables that name neither area are not recognised as Settings links.

### 50014cdc-1: Creating a tagged CloudWatch log group was denied

- Fix: [`50014cdc`](https://github.com/anantjain-xyz/wallie-dev/commit/50014cdc672f06a98e7860d14db8a7bdb77988dc) ([#496](https://github.com/anantjain-xyz/wallie-dev/pull/496))
- Invariant: For every log group an infra/aws policy template allows to be created with tags, and every permitted tag set, the same template allows logs:TagResource on both the bare log-group ARN and its :\* form.
- Root cause: iam-resource-arn-mismatch
- Test: `src/lib/aws/iam-policy-templates.invariants.test.ts`, “IAM policy templates > let every log group a template may create with tags be tagged under both forms of its ARN”
  - With the bug back: `Counterexample: [[]," "]`
- Note: Requests are evaluated by a small model of IAM in the test; which ARN form AWS checks comes from the live denial in the fix.

### 51c372aa-1: Any server module could import the service-role client

- Fix: [`51c372aa`](https://github.com/anantjain-xyz/wallie-dev/commit/51c372aa657f9b176d727c629509d54cd82c5f0a) ([#1151](https://github.com/anantjain-xyz/wallie-dev/pull/1151))
- Invariant: For every production module outside src/worker and cloudflare that value-imports src/lib/supabase/admin.ts by an import or export declaration, require() or import() of a literal path, whether or not it is a route handler or imports "server-only", the check rejects it unless its exact path is in the allowlist; and every allowlist entry without such an import is reported as stale.
- Root cause: over-broad-allow-rule
- Test: `src/lib/verification/privileged-imports.invariants.test.ts`, “service-role client import boundary > rejects exactly the value importers of the admin client that are neither worker modules nor allowlisted by path”
  - With the bug back: `Counterexample: [[{"importsAdmin":"value","path":"src/app/api/agent-config/route.ts","source":"import { admin } from \"@/lib/supabase/admin\";\nvoid admin;\n"},{"importsAdmin":"value","path":"src/lib/a/server.ts","sourc…`
- Test: `src/lib/verification/privileged-imports.invariants.test.ts`, “service-role client import boundary > reports exactly the allowlist entries whose module does not value-import the admin client as stale”
  - With the bug back: `Counterexample: [[{"importsAdmin":"value","path":"src/app/api/agent-config/route-copy.ts","source":"import { admin } from \"@/lib/supabase/admin\";\nvoid admin;\n"},{"importsAdmin":"value","path":"src/features/a/data.ts…`

### 51c372aa-2: Any module could mark any string as trusted prompt text

- Fix: [`51c372aa`](https://github.com/anantjain-xyz/wallie-dev/commit/51c372aa657f9b176d727c629509d54cd82c5f0a) ([#1151](https://github.com/anantjain-xyz/wallie-dev/pull/1151))
- Invariant: For every direct trustedPromptValue(source, value) call, the check passes only if the source is mapped to the calling module and every part of the value is a literal, an unmutated const built from such parts, or an expression allowlisted for that source and module.
- Root cause: missing-trust-check
- Test: `src/lib/verification/trusted-prompts.invariants.test.ts`, “trusted prompt minting > rejects exactly the values with a part that is not a literal or an unmutated const”
  - With the bug back: `Counterexample: [[{"module":"src/module-0.ts","value":{"text":"session.prompt","trusted":false}},{"module":"src/module-1.ts","value":{"text":"'plain template'","trusted":true}},{"module":"src/module-2.ts","value":{"text…`
- Test: `src/lib/verification/trusted-prompts.invariants.test.ts`, “trusted prompt minting > rejects exactly the calls whose source is unmapped or not mapped to the calling module”
  - With the bug back: `Counterexample: [[["wallie.policy","wallie.policy"],["wallie.policy","wallie.policy"],["wallie.policy","wallie.policy"],["wallie.policy","wallie.policy"],["wallie.policy","wallie.policy"],["wallie.policy","wallie.policy…`
- Test: `src/lib/verification/trusted-prompts.invariants.test.ts`, “trusted prompt minting > accepts an allowlisted expression only for its own source, module and exact text”
  - With the bug back: `Counterexample: [[{"expression":"session.reviewed","module":"src/module-0.ts","source":"wallie.policy"},{"expression":"session.reviewed","module":"src/module-11.ts","source":"wallie.policy"},{"expression":"session.revie…`

### 5327ea1d-1: Evidence e2e specs clicked a hidden button on phones

- Fix: [`5327ea1d`](https://github.com/anantjain-xyz/wallie-dev/commit/5327ea1d6a339d25fdec2c0fddeea83c05eaff4d) ([#1124](https://github.com/anantjain-xyz/wallie-dev/pull/1124))
- Invariant: On both device profiles (desktop and 390 px phone), both evidence specs open the evidence panel through a control the compiled styles show at that width, and reach their screenshot or recording content.
- Root cause: test-uses-hidden-control
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > both evidence specs open evidence through a control that is visible on every device profile”
  - With the bug back: `Error: page text=Evidence is hidden`
- Note: Enumerates both specs and both profiles; visibility comes from the compiled Tailwind classes, not from assumptions in the test.

### 54a0e99c-4: Typed ESLint exceeded Node's default heap

- Fix: [`54a0e99c`](https://github.com/anantjain-xyz/wallie-dev/commit/54a0e99cf1137bde47cc965d76a1ee39ea8bc080) ([#1062](https://github.com/anantjain-xyz/wallie-dev/pull/1062))
- Invariant: For every tracked TypeScript file, the ESLint config asks the parser for a program exactly when a type-aware rule is on for the file, and for every generated file whose rpc references are direct calls or members of local objects, linting starts no TypeScript program.
- Root cause: resource-use-above-default-limit
- Test: `src/lib/verification/eslint-config.invariants.test.ts`, “ESLint type information > asks the parser for a TypeScript program for a tracked file exactly when a type-aware rule is on for it”
  - With the bug back: `AssertionError: expected [ 'cloudflare/index.ts', …(4) ] to deeply equal []`
- Test: `src/lib/verification/eslint-config.invariants.test.ts`, “ESLint type information > starts no TypeScript program for a file whose every rpc reference is a direct call or a member of a local object”
  - With the bug back: `Counterexample: [["export const NAME = () => client.rpc(\"f\", {});"]]`
- Note: Peak memory itself depends on the machine; the tests cover its cause, which files get a TypeScript program.

### 54a0e99c-5: Supabase lint rule missed destructuring in a for-of loop

- Fix: [`54a0e99c`](https://github.com/anantjain-xyz/wallie-dev/commit/54a0e99cf1137bde47cc965d76a1ee39ea8bc080) ([#1062](https://github.com/anantjain-xyz/wallie-dev/pull/1062))
- Invariant: In 15 parameter, declaration, loop declaration and assignment expression positions and 4 key spellings, destructuring rpc is reported when the value is a Supabase client and never when it is another object.
- Root cause: ast-shape-not-handled
- Test: `src/verifiers/wallie-supabase.invariants.test.ts`, “no-unbound-client-methods > taking rpc off a Supabase client by an identifier or computed key is reported in every parameter, declaration, loop declaration and assignment expression, and never for another object”
  - With the bug back: `AssertionError: expected [ 'for-await loop: { rpc }', …(7) ] to deeply equal []`
- Note: Enumerates every position and key spelling through the real ESLint configuration.

### 575740cd-7: Production worker cannot start without devDependencies

- Fix: [`575740cd`](https://github.com/anantjain-xyz/wallie-dev/commit/575740cd1cf098fae89aadab669d245fadad2f92) ([#168](https://github.com/anantjain-xyz/wallie-dev/pull/168))
- Invariant: For every package that the worker start commands (package.json and docker/worker.Dockerfile) preload, or that a preload file imports, the package is in dependencies.
- Root cause: runtime-dependency-misclassified
- Test: `src/worker/start-command.invariants.test.ts`, “pnpm worker > has every package that its preloads are, or import, in production dependencies”
  - With the bug back: `AssertionError: expected [ 'tsx' ] to deeply equal []`
- Note: Limited to the preloads: the wider claim, for every package the worker imports, is enforced by `pnpm check:deps` (`no-dev-dependencies-at-runtime`).

### 61d06dbd-1: The iOS app quit at launch because its start path had no bundled file

- Fix: [`61d06dbd`](https://github.com/anantjain-xyz/wallie-dev/commit/61d06dbd02ae5407301b1622fa83b17d6df5092f) ([#1320](https://github.com/anantjain-xyz/wallie-dev/pull/1320))
- Invariant: For every bundle path capacitor.config.json names under server (appStartPath, errorPath), a file exists at that path in the bundled web directory.
- Root cause: config-references-missing-asset
- Test: `src/lib/verification/ios-shell.invariants.test.ts`, “iOS shell bundle > holds the file that capacitor.config.json names in server.appStartPath”
  - With the bug back: `AssertionError: /tmp/claude-0/s/640064930391/scratchpad/wt/tooling-3/mobile/www/sign-in: expected false to be true // Object.is equality`
- Note: The config keys are enumerated, one case per path.

### 62dcc2f0-1: b4a browser build wrote zeroed tar headers in workerd

- Fix: [`62dcc2f0`](https://github.com/anantjain-xyz/wallie-dev/commit/62dcc2f05397099bcd03d112788c8c313074348e) ([#603](https://github.com/anantjain-xyz/wallie-dev/pull/603))
- Invariant: For every file path, content and mode, the archive the Vercel sandbox driver uploads from the Workers runtime is a valid tar archive that unpacks to the same name, size, mode and bytes.
- Root cause: runtime-specific-dependency-build
- Test: `cloudflare/tests/vercel-upload.invariants.test.ts`, “Vercel file upload under workerd > sends every file as a tar archive that unpacks to the same name, size, mode and bytes”
  - With the bug back: `Counterexample: [["résumé.md"],Buffer.from([7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7…`
- Note: Runs in workerd through the real driver, SDK and tar-stream; only fetch is replaced.

### 651fc967-1: Deployment backfill read a single page

- Fix: [`651fc967`](https://github.com/anantjain-xyz/wallie-dev/commit/651fc9679e3bedbdcafb9c0482997bcdec4932a1) ([#1199](https://github.com/anantjain-xyz/wallie-dev/pull/1199))
- Invariant: For every deployment history, --days window and cap, a dry run of the backfill visits exactly the newest deployments inside the window up to the cap, oldest first; its summary says truncated when more than the cap were in the window and not truncated when fewer were; and every GitHub read carries a token less than an hour old.
- Root cause: missing-pagination
- Test: `src/lib/factory-deployments/backfill-script.invariants.test.ts`, “GitHub deployment backfill script > visits every deployment inside the --days window up to the cap, oldest first, and says when the cap cut it short”
  - With the bug back: `Counterexample: [{"maxDeployments":3000,"requestMs":0,"ages":[427722.7722772277,1283168.316831683,2138613.861386139,2994059.405940594,3849504.9504950494,4704950.495049505,5560396.039603961,6415841.584158416,7271287.1287…`
- Test: `src/lib/factory-deployments/backfill-script.invariants.test.ts`, “GitHub deployment backfill script > keeps a valid token for a backfill of any length”
  - With the bug back: `Counterexample: [{"ages":[30000,90000,150000,210000,270000,330000,390000,450000,510000,570000,630000,690000,750000,810000,870000,930000,990000,1050000,1110000,1170000,1230000,1290000,1350000,1410000,1470000,1530000,1590…`
- Note: The script's own main() runs as a dry run against a stub GitHub that pages like the real one.

### 6877ff03-1: Fixture e2e specs ran nowhere in CI and drifted from the app

- Fix: [`6877ff03`](https://github.com/anantjain-xyz/wallie-dev/commit/6877ff03edd007ae122bfd3c0744088997209912) ([#1283](https://github.com/anantjain-xyz/wallie-dev/pull/1283))
- Invariant: For every Playwright spec in e2e/, a CI workflow runs it unless it imports the sign-in helper, is a benchmark, or is one of five specs left out by name with a reason.
- Root cause: test-suite-not-wired-into-ci
- Test: `src/lib/verification/e2e-ci-coverage.invariants.test.ts`, “Playwright specs in CI > run every spec that needs no sign-in, except benchmarks and the ones left out by name”
  - With the bug back: `AssertionError: expected [ …(21) ] to deeply equal []`
- Note: All specs and all workflow steps are enumerated, following pnpm scripts.

### 6877ff03-2: Settings heading spec used a page-wide text locator that matched two elements

- Fix: [`6877ff03`](https://github.com/anantjain-xyz/wallie-dev/commit/6877ff03edd007ae122bfd3c0744088997209912) ([#1283](https://github.com/anantjain-xyz/wallie-dev/pull/1283))
- Invariant: For each of the three Settings and Workspace pages with an empty state (integrations, members, usage), the spec test locates exactly one visible title inside the owning section of the real fixture page.
- Root cause: unscoped-test-locator
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > the empty-state title of every settings page is exactly one element inside its own section”
  - With the bug back: `Error: strict mode violation: page text=No repositories available resolved to 2 elements`
- Note: Runs the real spec against the rendered fixture for all three pages; the domain is finite and fully enumerated.

### 6877ff03-3: Shell entry spec walked a sibling that no longer exists

- Fix: [`6877ff03`](https://github.com/anantjain-xyz/wallie-dev/commit/6877ff03edd007ae122bfd3c0744088997209912) ([#1283](https://github.com/anantjain-xyz/wallie-dev/pull/1283))
- Invariant: The shell entry spec reaches the send button on the rendered login page through the parent group of the delivery note, and its text contains "Send sign-in email".
- Root cause: test-coupled-to-dom-structure
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > the shell entry spec finds the send button through the email field group the login page renders”
  - With the bug back: `AssertionError: the given combination of arguments (undefined and string) is invalid for this assertion. You can use an array, a map, an object, a set, a string, or a weakset instead of a string`
- Outcome: **example**
- Reason: One spec step reads one form, so there is no input to vary; the test runs the whole first test of the spec against the real login page.

### 6877ff03-4: Three fixture specs asserted copy and styles the app no longer had

- Fix: [`6877ff03`](https://github.com/anantjain-xyz/wallie-dev/commit/6877ff03edd007ae122bfd3c0744088997209912) ([#1283](https://github.com/anantjain-xyz/wallie-dev/pull/1283))
- Invariant: The failure guidance and stage startup specs pass against their fixture pages at desktop and phone width, and the resting color tokens, font weights and corner radius token in the review-ready hold spec equal what the stylesheet declares for .ui-button-primary and .ui-button.
- Root cause: stale-test-expectation
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > every step of the failure guidance spec finds the text the app shows, at every width”
  - With the bug back: `AssertionError: page [data-failure-scenario="configuration"] text=/Provider request failed/ toHaveText(Provider request failed (403). Authorization: Bearer [redacted]; api_key=[redacted]); found ["Provider request faile…`
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > every step of the stage startup spec finds the stage label the app shows, at every width”
  - With the bug back: `Error: no element for page role=navigation[Pipeline stages] role=button[Plan: Not running]`
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “button paint > every resting color token, font weight and corner radius the review-ready hold spec expects of a button is what the stylesheet declares”
  - With the bug back: `AssertionError: expected { background: 'var(--ink)', …(2) } to deeply equal { background: 'var(--accent)', …(2) }`
- Outcome: **example**
- Reason: Each expected value is one literal in one spec, so the test runs those specs and compares those literals; hover colors, padding and font size of the hold spec need browser layout and are not compared.

### 6ad52846-4: Repository setup could create branches and pull requests for a workspace being deleted

- Fix: [`6ad52846`](https://github.com/anantjain-xyz/wallie-dev/commit/6ad528462f1ea95e19acae6eae256d8eb0495645) ([#561](https://github.com/anantjain-xyz/wallie-dev/pull/561))
- Invariant: For every saved setup state (none, a reserved branch with or without its pull request, or a tracked pull request) and every step at which workspace deletion is requested before setup is saved, the request starts no GitHub creation or onboarding write except one whose deletion check had just passed, and leaves no branch or open pull request that it created; and the database refuses every onboarding write once deletion is requested.
- Root cause: check-then-act-race
- Test: `supabase/tests/repository_onboarding_invariants.sql`, “once deletion is requested, every service-role insert, upsert or update of setup state is refused and changes no row”
  - With the bug back: `Looks like you failed 1 test of 1`
- Test: `src/lib/repo-onboarding/workspace-deletion.invariants.test.ts`, “repository setup during workspace deletion > leaves no branch or pull request of its own and starts at most the write already past its check, at whatever step before setup is saved deletion is requested”
  - With the bug back: `Counterexample: [{"files":["current","current","current","current","missing"],"retired":[false,false,false,false,false],"saved":"nothing","tiedSnapshot":false}]`

### 749d011e-2: Browser specs assert copy and links the app no longer renders

- Fix: [`749d011e`](https://github.com/anantjain-xyz/wallie-dev/commit/749d011ef5beecb71cc9d7fb616b2ff88a86ac98) ([#933](https://github.com/anantjain-xyz/wallie-dev/pull/933))
- Invariant: Every text or accessible name written as a literal in an e2e spec locator or text matcher that expects it to be shown comes from application source, database copy or fixture data, outside the named exceptions in the test; and the peer navigation spec expects of each unavailable run or factory what that route's own page shows.
- Root cause: stale-test-locator
- Test: `src/lib/verification/e2e-spec-copy.invariants.test.ts`, “copy the browser specs expect > every literal text or accessible name an e2e spec expects to see comes from application source or fixture data, outside the named exceptions”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Test: `src/app/dev/e2e-signed-in-specs.invariants.test.tsx`, “unavailable selections > the peer navigation spec expects of each unavailable run or factory what that route's own page shows”
  - With the bug back: `Error: no element for page role=main[] role=heading[This page isn’t available]`
- Note: Scan over all specs, plus the whole unavailable-selections test of the peer navigation spec run against the real Runs, run not-found and scope recovery components inside a stand-in shell. Names held in variables, regular expressions or templates are not scanned. Copy the app composes from templates and numbers is listed by name as an exception, and an exception that is no longer needed fails the test.

### 75697bdd-1: Cloud container snapshots left origin/main and node_modules stale, so changed-file checks reported untouched files

- Fix: [`75697bdd`](https://github.com/anantjain-xyz/wallie-dev/commit/75697bddd2d8bcd850e8e92cd47c7c469c77140b) ([#1229](https://github.com/anantjain-xyz/wallie-dev/pull/1229))
- Invariant: For every sequence of cloud session starts (startup or resume, base branch moved or not, remote reachable or not, dependency files edited or not, node_modules lost or not, install succeeding or not), the SessionStart command registered in .claude/settings.json leaves origin/main at the remote tip or reports that it could not refresh it, and for a fixed version of the hook, runs pnpm install exactly when node_modules was lost, the last install failed, or package.json, pnpm-lock.yaml or pnpm-workspace.yaml differ from the last successful install.
- Root cause: stale-environment-assumed-fresh
- Test: `src/lib/verification/agent-hooks.invariants.test.ts`, “cloud session start > every session start brings origin/main to the remote tip or says it could not, and installs exactly when node_modules is not from a good install of the current dependency files”
  - With the bug back: `Counterexample: ["startup",[{"source":"startup","baseMoves":0,"remoteDown":false,"edited":"package.json","nodeModulesLost":false,"installSucceeds":false}]]`
- Note: Runs the registered hook command in real temporary Git repositories; pnpm is a stub that records its calls.

### 75c66ee7-4: .env.example missed keys the environment schemas read

- Fix: [`75c66ee7`](https://github.com/anantjain-xyz/wallie-dev/commit/75c66ee7fa807a033038d0df13132b50c11b0b67) ([#1156](https://github.com/anantjain-xyz/wallie-dev/pull/1156))
- Invariant: Every environment variable that non-test code in src/, cloudflare/ or next.config.ts reads as process.env.KEY, and every upper-case key of a Zod object schema exported from src/env, has a (possibly commented) assignment in .env.example or is a named platform variable (NODE_ENV, PATH, WALLIE_RUN_ENV_FILE).
- Root cause: config-doc-drift
- Test: `src/env/env-example.invariants.test.ts`, “.env.example > documents every environment variable that application code reads directly or a src/env schema validates, except the named platform variables”
  - With the bug back: `AssertionError: expected [ { …(2) } ] to deeply equal []`
- Note: The entry was wrong: CODEX_DEVICE_AUTH_MODE and VERCEL_REGION were and are read straight from process.env, not through a src/env schema, so the existing env-example.test.ts does not catch this fix being undone. The new test covers direct reads too.

### 786dae2b-1: create_session_with_first_job.sql left a committed session behind and broke the next pgTAP file

- Fix: [`786dae2b`](https://github.com/anantjain-xyz/wallie-dev/commit/786dae2ba577d8c5e0b664e8c2fc7d51873ea992) ([#1224](https://github.com/anantjain-xyz/wallie-dev/pull/1224))
- Invariant: For every pgTAP file that commits after rewinding the seeded workspace's session counter to a recorded value, each session it creates at the top level goes into a temp table, and each such table is named in its DELETE from public.sessions; every other counter write in a committing file follows the highest session number.
- Root cause: missing-cleanup
- Test: `src/lib/verification/pgtap-suite.invariants.test.ts`, “pgTAP suite > deletes every session it created before a committed file rewinds the seeded session counter”
  - With the bug back: `AssertionError: create_session_with_first_job.sql rewinds the counter but keeps the sessions of selected_result: expected false to be true // Object.is equality`
- Note: A static rule over all such files (3 at HEAD): the harness cannot run one committing file after another, and an assertion inside a pgTAP file cannot see what a later file finds.

### 79166541-1: Postgres image mirror demanded a credential lifetime no operator session has

- Fix: [`79166541`](https://github.com/anantjain-xyz/wallie-dev/commit/79166541638308699ae34fa5fa99fbd150d6e9c6) ([#531](https://github.com/anantjain-xyz/wallie-dev/pull/531))
- Invariant: For every login lifetime above the time its identity check takes plus the 150 s one AWS call needs, every duration of AWS calls within their 120 s timeout, and every copy duration up to the 30-minute copy timeout, the mirror completes with a confirmed receipt.
- Root cause: wrong-precondition
- Test: `src/lib/aws/postgres-image-mirror.invariants.test.ts`, “PostgreSQL ECR image mirror credentials > completes with every login that outlives its identity check and one AWS call, however long the registry copy takes”
  - With the bug back: `Counterexample: [[720000],{"call":0,"copy":1000,"identity":0}]`

### 81fdc07f-1: A timed-out dependency install left apt-get holding the package lock

- Fix: [`81fdc07f`](https://github.com/anantjain-xyz/wallie-dev/commit/81fdc07fd2b6fb50b386fcabeec5f1916fcf4ca4) ([#1326](https://github.com/anantjain-xyz/wallie-dev/pull/1326))
- Invariant: For every workflow job with a step that mentions apt, playwright or scripts/ci/, on a runner image that already has psql, for any set of missing packages and up to two stalled apt-get runs, no root apt-get runs beneath a timeout that is not itself root.
- Root cause: timeout-cannot-kill-privileged-child
- Test: `src/lib/verification/ci-workflows.invariants.test.ts`, “root commands in CI steps > no job that provisions packages puts a root apt-get under an unprivileged timeout, whatever is missing and however often apt stalls”
  - With the bug back: `Counterexample: [[],0]`
- Note: Runs the real step scripts and scripts/ci/\*.sh with stub sudo, timeout, apt-get and pnpm that record where the timeout sits. The kill itself is not reproduced (needs an unprivileged runner user and a stalled mirror).

### 82419b4e-1: Cloud dev setup could not start Supabase on Docker's vfs driver

- Fix: [`82419b4e`](https://github.com/anantjain-xyz/wallie-dev/commit/82419b4eafc182aef30023bcb8930174a4b185c5) ([#1246](https://github.com/anantjain-xyz/wallie-dev/pull/1246))
- Invariant: For every WALLIE_SUPABASE_MODE override, Docker storage driver (none included), target, subcommand, saved mode and system name, supabase_mode prints an explicit native or docker override, otherwise the saved mode on any subcommand but setup, otherwise native on Amp, on vfs, or for a non-root Linux x86_64 user without a driver, and docker in all other cases.
- Root cause: environment-capability-not-detected
- Test: `src/lib/verification/native-supabase-mode.invariants.test.ts`, “supabase_mode > picks native or docker as documented for every override, storage driver, target, subcommand, saved mode and system, as root”
  - With the bug back: `AssertionError: expected [ …(28) ] to deeply equal []`
- Test: `src/lib/verification/native-supabase-mode.invariants.test.ts`, “supabase_mode > picks native or docker as documented for every override, storage driver, target, subcommand, saved mode and system, as a non-root user”
  - With the bug back: `AssertionError: expected [ …(14) ] to deeply equal []`
- Note: All 1,200 combinations are enumerated in one shell per user. Root (this machine) runs them as root and as uid 65534; a non-root CI runner covers only the non-root case.

### 8ee6b1ad-1: Apple signing secrets were visible to every step of the release job

- Fix: [`8ee6b1ad`](https://github.com/anantjain-xyz/wallie-dev/commit/8ee6b1adb26e3750c199ce370785c88e7b9be7b8) ([#1342](https://github.com/anantjain-xyz/wallie-dev/pull/1342))
- Invariant: Every use of secrets.\* in every workflow is a value in the env of a step whose own script names that variable and which neither uses an action nor runs a package manager.
- Root cause: secret-scope-too-wide
- Test: `src/lib/verification/ci-workflows.invariants.test.ts`, “secrets in CI workflows > every secret reaches only the env of a step that names it, never a workflow, a job or a step that runs third-party setup”
  - With the bug back: `AssertionError: expected [ …(4) ] to deeply equal []`

### 924e28b8-1: ECS service-role bootstrap could not prove the role was absent

- Fix: [`924e28b8`](https://github.com/anantjain-xyz/wallie-dev/commit/924e28b8beb88b3b6c6da23d4898bcfeafb11de4) ([#494](https://github.com/anantjain-xyz/wallie-dev/pull/494))
- Invariant: For every service-linked role an infra/aws policy template allows to be created, the same template allows iam:GetRole on both the pathless and the service-role-path ARN.
- Root cause: iam-resource-arn-mismatch
- Test: `src/lib/aws/iam-policy-templates.invariants.test.ts`, “IAM policy templates > let every service-linked role a template may create be looked up before and after it exists”
  - With the bug back: `AssertionError: ecs-service-role-bootstrap-policy.template.json: iam:GetRole on arn:aws:iam::<ACCOUNT_ID>:role/AWSServiceRoleForECS: expected false to be true // Object.is equality`
- Note: All matching statements are enumerated (one role today).

### 93887585-2: Browser tests used selectors the interface no longer had

- Fix: [`93887585`](https://github.com/anantjain-xyz/wallie-dev/commit/938875854ac3ebf6a03cb8e0229c843237ae1181) ([#628](https://github.com/anantjain-xyz/wallie-dev/pull/628))
- Invariant: Every control the navigation-continuity filter test and the pipeline-layout status tests look up by a written-out role and name (text or pattern) exists on the Sessions and Pipeline fixture pages they filter, and the short desktop test measures the one container that fills the window below the header on the loading and loaded Pipeline page.
- Root cause: stale-test-selector
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “filter controls > every control 'e2e/navigation-continuity.spec.ts' filters with has that role and name on the page it filters”
  - With the bug back: `AssertionError: expected [ 'button Archived' ] to deeply equal []`
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “filter controls > every control 'e2e/pipeline-layout.spec.ts' filters with has that role and name on the page it filters”
  - With the bug back: `AssertionError: expected [ 'button All statuses' ] to deeply equal []`
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > the short desktop spec measures the container that fills the window below the header, loading and loaded”
  - With the bug back: `AssertionError: expected NaN to be 432 // Object.is equality`
- Outcome: **example**
- Reason: Limited to the lookups of two specs because names built at run time cannot be resolved from source. The scroll-overlay-shell part needs a signed-in browser with real document scrolling and history restoration and is not covered.

### 9693e1f2-1: Signing policy put an unsupported tag condition on revocation checks

- Fix: [`9693e1f2`](https://github.com/anantjain-xyz/wallie-dev/commit/9693e1f2880ff3693f4522941f7a7299ce9adaa7) ([#495](https://github.com/anantjain-xyz/wallie-dev/pull/495))
- Invariant: For every statement in the infra/aws IAM policy templates that requires an aws:ResourceTag key, every action in it is one known to supply resource tags to IAM.
- Root cause: iam-condition-key-unsupported-by-action
- Test: `src/lib/aws/iam-policy-templates.invariants.test.ts`, “IAM policy templates > require resource tags only for actions known to supply them”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: The table of tag-supplying actions is hand kept and was checked against the AWS service reference JSON for all 65 actions; an action missing from it fails the test. Grants built inside scripts/\*.mjs are not scanned.

### 9779d92e-1: Proof screenshots are left on main

- Fix: [`9779d92e`](https://github.com/anantjain-xyz/wallie-dev/commit/9779d92e390501ed602f24b043d6b2c8e1cf13fe) ([#174](https://github.com/anantjain-xyz/wallie-dev/pull/174))
- Invariant: No file under .wallie/ is tracked, and no file written there becomes committable, whatever its depth and extension.
- Root cause: temporary-artifact-committed
- Test: `src/lib/verification/ignored-files.invariants.test.ts`, “files that tools write into the checkout > no file below .wallie/ is tracked, and none written there becomes committable, at any depth or extension”
  - With the bug back: `Counterexample: [["a.png"]]`
- Note: The fix only deleted the four files; the .wallie/ ignore rule came later (29020200f, #400) and is what the proof removes.

### 980924c5-1: Checkpoint and fence bookkeeping refs were published as Git branches

- Fix: [`980924c5`](https://github.com/anantjain-xyz/wallie-dev/commit/980924c5007830396806c678a406d79a31f52d0d) ([#623](https://github.com/anantjain-xyz/wallie-dev/pull/623))
- Invariant: For every mix of attempts with and without new code, and every pull request that stays open, closes or merges, each checkpoint ref and each fence ref Wallie allocates is under refs/wallie/, never under refs/heads/.
- Root cause: internal-state-in-user-namespace
- Test: `supabase/tests/internal_git_ref_invariants.sql`, “no allocated checkpoint ref is a branch in the customer repository”
  - With the bug back: `(checkpoint,refs/heads/wallie/checkpoints/4bfa400a-2df6-4ad4-b182-df38e3b5fb99/9180eb38a6399c37803035432bb58697451a737a) (checkpoint,refs/heads/wallie/checkpoints/a495cb89-cece-4d67-8557-1c1e8dc5bc69/94a21a7bc13638154e2…`
- Test: `supabase/tests/internal_git_ref_invariants.sql`, “no fence ref allocated for a first pull request is a branch in the customer repository”
  - With the bug back: `(fence,refs/heads/wallie/session-fences/fe473b6d-bd4e-4b97-ba46-03017af08ad2) (fence,refs/heads/wallie/session-fences/ee0038d4-d211-442c-a095-62b9e28ec70e)`
- Test: `supabase/tests/internal_git_ref_invariants.sql`, “no fence ref allocated for a successor pull request is a branch in the customer repository”
  - With the bug back: `("successor fence",refs/heads/wallie/session-fences/bd023628-cec1-462c-9f4a-30a213194f2a) ("successor fence",refs/heads/wallie/session-fences/afb402bd-be39-4b15-9862-899e321a0fb5)`

### 99886f1a-1: A silent apt mirror could hang the browser job to its time limit

- Fix: [`99886f1a`](https://github.com/anantjain-xyz/wallie-dev/commit/99886f1a37dcd7938d25bb5aaf1938364abe38bd) ([#1013](https://github.com/anantjain-xyz/wallie-dev/pull/1013))
- Invariant: For every apt-get call made by a workflow job with a step that mentions apt, playwright or scripts/ci/, on a runner image that already has psql, apt configuration limiting it to 2 retries and 15-second HTTP and HTTPS timeouts was written before the call.
- Root cause: unbounded-wait
- Test: `src/lib/verification/ci-workflows.invariants.test.ts`, “root commands in CI steps > every apt-get a provisioning job runs finds at most 3 tries and 15-second mirror timeouts already configured”
  - With the bug back: `Counterexample: [[]]`
- Note: The stalled mirror itself is not reproduced; the test reads the configuration present at each stubbed apt-get call.

### 9a67bf67-1: Screenshot skill could destroy uncommitted work

- Fix: [`9a67bf67`](https://github.com/anantjain-xyz/wallie-dev/commit/9a67bf6728639c2ec0c5897f86b2a9e708dae2a0) ([#1154](https://github.com/anantjain-xyz/wallie-dev/pull/1154))
- Invariant: No command in a fenced block of a tracked SKILL.md matches the repository's own list of denied commands (guards.mjs: --no-verify, git reset --hard, git clean -f, forced or direct pushes to main), and every `git reset` a skill runs keeps every uncommitted edit, for any set of staged, unstaged and untracked changes.
- Root cause: destructive-command-in-agent-instructions
- Test: `src/lib/verification/agent-skills.invariants.test.ts`, “agent skill commands > no fenced command in any tracked skill matches the repository's denied commands: --no-verify, hard resets, forced cleans and forced pushes”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Test: `src/lib/verification/agent-skills.invariants.test.ts`, “agent skill commands > every git reset a skill runs keeps all uncommitted work, whatever is dirty”
  - With the bug back: `Counterexample: ["git reset --hard HEAD~1",{"app.ts":["edited \n",false]},undefined]`
- Note: Two tests: the reset commands are executed in a real repository with generated dirty states; the rest is a scan over every fenced block of every tracked skill. Prose that forbids a command is not scanned, and a spelling the list does not know (git commit -n, git restore .) is not caught.

### 9a67bf67-2: Web design guidelines skill loaded instructions from an unpinned branch

- Fix: [`9a67bf67`](https://github.com/anantjain-xyz/wallie-dev/commit/9a67bf6728639c2ec0c5897f86b2a9e708dae2a0) ([#1154](https://github.com/anantjain-xyz/wallie-dev/pull/1154))
- Invariant: Every URL in every tracked SKILL.md either names a repository file at a full 40-character commit SHA or is in the named list of URLs that are not instructions.
- Root cause: unpinned-remote-instructions
- Test: `src/lib/verification/agent-skills.invariants.test.ts`, “remote sources in agent skills > every URL in a tracked skill is pinned to a full commit SHA or is a named non-instruction URL”
  - With the bug back: `AssertionError: expected [ { …(2) } ] to deeply equal []`

### 9d7ec3b6-1: ESLint linted other branches' agent worktrees

- Fix: [`9d7ec3b6`](https://github.com/anantjain-xyz/wallie-dev/commit/9d7ec3b6436ac17a2a04b506451ca274a56bf197) ([#1164](https://github.com/anantjain-xyz/wallie-dev/pull/1164))
- Invariant: For every lintable file at any depth below .claude/worktrees, ESLint ignores the file, and it ignores no such file below .claude/hooks.
- Root cause: tool-scans-nested-checkout
- Test: `src/lib/verification/eslint-config.invariants.test.ts`, “ESLint scope > ignores every file of every checkout below .claude/worktrees, and no file below .claude/hooks”
  - With the bug back: `Counterexample: ["src.js"]`

### 9d7ec3b6-2: Type drift failure hid the database test results

- Fix: [`9d7ec3b6`](https://github.com/anantjain-xyz/wallie-dev/commit/9d7ec3b6436ac17a2a04b506451ca274a56bf197) ([#1164](https://github.com/anantjain-xyz/wallie-dev/pull/1164))
- Invariant: For every set of other failing script steps in database-checks that still lets the type check run, a stale database.types.ts stops no step that would otherwise run, and the step that regenerates the file runs, followed by the step that uploads it.
- Root cause: early-exit-masks-later-checks
- Test: `src/lib/verification/ci-workflows.invariants.test.ts`, “CI step failures > a stale database type file never stops a step that would otherwise run, and always uploads the regenerated file”
  - With the bug back: `Counterexample: [[]]`
- Note: A second test checks for every job of every workflow and every set of failing steps that the job fails, so continue-on-error cannot hide the drift.

### 9ddeaab2-1: Navigation bench waited for a URL and link it could never or wrongly match

- Fix: [`9ddeaab2`](https://github.com/anantjain-xyz/wallie-dev/commit/9ddeaab23d3e16389caf95ed21505604b5d7e361) ([#870](https://github.com/anantjain-xyz/wallie-dev/pull/870))
- Invariant: For generated session numbers and query strings, the navigation bench readiness checks accept exactly the seeded session pathname, and a Pipeline board that links it, and reject every other session.
- Root cause: over-loose-test-selector
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “readiness checks > the navigation benchmark accepts the seeded session's URL with any query and no other session's URL”
  - With the bug back: `Counterexample: ["1001","?returnTo=%2Fw%2Facme-corp"]`
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “readiness checks > the navigation benchmark calls the Pipeline ready only when its board links the seeded session”
  - With the bug back: `Counterexample: [[["1002",""]]]`
- Note: Runs the real waitForSession and waitForPipeline of the benchmark against generated URLs and boards.

### 9ddeaab2-2: Navigation bench wrote signed-in storage state to a predictable /tmp file

- Fix: [`9ddeaab2`](https://github.com/anantjain-xyz/wallie-dev/commit/9ddeaab23d3e16389caf95ed21505604b5d7e361) ([#870](https://github.com/anantjain-xyz/wallie-dev/pull/870))
- Invariant: Every storageState call in e2e/ and scripts/bench/ is made without arguments or with a testInfo.outputPath path; nothing else is accepted.
- Root cause: credential-written-to-shared-path
- Test: `src/lib/verification/e2e-spec-sources.invariants.test.ts`, “signed-in browser state > no browser spec or benchmark writes storage state to a file outside the test's own output folder”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: Source scan over every call; any argument it cannot classify fails.

### a0fc9bc0-1: E2B SDK cannot load in the bundled Cloudflare Worker

- Fix: [`a0fc9bc0`](https://github.com/anantjain-xyz/wallie-dev/commit/a0fc9bc078d4dd76ff3e3dcae7c28f932e700264) ([#966](https://github.com/anantjain-xyz/wallie-dev/pull/966))
- Invariant: For every tracked Wrangler config and each of its environments, import.meta.url is defined as a string that createRequire accepts as a file URL.
- Root cause: bundled-runtime-global-missing
- Test: `src/worker/deployment-config.invariants.test.ts`, “Worker deployment configs > give bundled SDKs an import.meta.url that createRequire accepts, in every config and environment”
  - With the bug back: `AssertionError: wrangler.jsonc: expected [Function] to not throw an error but 'TypeError [ERR_INVALID_ARG_VALUE]: Th…' was thrown`

### aaf96916-1: supabase start failures in CI printed no output

- Fix: [`aaf96916`](https://github.com/anantjain-xyz/wallie-dev/commit/aaf96916a2ba53b14b88cd4f733f0d45e24bccd4) ([#1138](https://github.com/anantjain-xyz/wallie-dev/pull/1138))
- Invariant: For every output and exit status of `supabase start`, each step that runs it in a workflow other than authenticated-performance.yml fails exactly when the start fails, and then prints every captured line.
- Root cause: ci-failure-output-discarded
- Test: `src/lib/verification/ci-workflows.invariants.test.ts`, “CI steps that explain a failure > every supabase start outside authenticated-performance.yml fails its step exactly when the start fails, and then prints all captured output”
  - With the bug back: `Counterexample: [{"name":"database-test-shard","step":{"name":"Start isolated local Supabase","run":"supabase start --exclude studio,edge-runtime,logflare,vector,supavisor > \"$RUNNER_TEMP/supabase-start.log\" 2>&1"}},[…`

### aaf96916-2: Database diagnostics step failed on a container that did not exist

- Fix: [`aaf96916`](https://github.com/anantjain-xyz/wallie-dev/commit/aaf96916a2ba53b14b88cd4f733f0d45e24bccd4) ([#1138](https://github.com/anantjain-xyz/wallie-dev/pull/1138))
- Invariant: For every set of existing containers, every step script with an `if: failure()` condition exits 0, and prints the database container logs when that container exists.
- Root cause: diagnostic-step-assumes-success
- Test: `src/lib/verification/ci-workflows.invariants.test.ts`, “CI steps that explain a failure > every diagnostics script that runs on failure succeeds whichever containers exist, and prints the database container's logs if it exists”
  - With the bug back: `Counterexample: [{"name":"database-test-shard","step":{"name":"Print database diagnostics on failure","if":"failure()","run":"docker ps -a\ndocker logs supabase_db_wallie-dev --tail 100\n"}},[],["log"]]`

### ac2dabca-1: Database test suite was killed at its normal duration without a message

- Fix: [`ac2dabca`](https://github.com/anantjain-xyz/wallie-dev/commit/ac2dabcafe1b740cba4d5008e3769a5339d1b1a6) ([#1020](https://github.com/anantjain-xyz/wallie-dev/pull/1020))
- Invariant: For every pgTAP suite duration and exit code, the runner exits 1 and prints after how many minutes it stopped the suite exactly when its time limit stopped it, and otherwise exits with the suite's own code; and a passing suite that takes up to 1.5 times the recorded timings is not stopped.
- Root cause: timeout-below-normal-duration
- Test: `src/lib/verification/check-db-tests.invariants.test.ts`, “pgTAP suite runner > fails and says after how many minutes it stopped the suite, for exactly the runs the limit stopped”
  - With the bug back: `Counterexample: [{"exitCode":0,"minutes":20}]`
- Test: `src/lib/verification/check-db-tests.invariants.test.ts`, “pgTAP suite runner > lets a passing suite finish when it takes up to half again as long as the recorded timings”
  - With the bug back: `Counterexample: [1.5]`
- Note: The Supabase CLI is replaced at execFile by a model of Node's timeout. The factor 1.5 is the test's choice of headroom for a slow machine.

### ac2dabca-4: Canary routing tests depended on a random bucket

- Fix: [`ac2dabca`](https://github.com/anantjain-xyz/wallie-dev/commit/ac2dabcafe1b740cba4d5008e3769a5339d1b1a6) ([#1020](https://github.com/anantjain-xyz/wallie-dev/pull/1020))
- Invariant: In stage_routing_admission.sql, every assertion about the canary stage of a canary session takes its expectation from the recorded arm or bucket, and every parity comparison made while a canary is active names the arm both sessions must have drawn.
- Root cause: test-depends-on-random-value
- Test: `src/lib/verification/pgtap-suite.invariants.test.ts`, “pgTAP suite > takes the expected arm of every canary-stage assertion in stage_routing_admission.sql from the recorded arm or bucket”
  - With the bug back: `AssertionError: expected '\nselect is(pg_temp.effective(\'canar…' to match /\bcase\s+when\s+\(pg_temp\.decision\(…/`
- Test: `src/lib/verification/pgtap-suite.invariants.test.ts`, “pgTAP suite > names the arm of every parity comparison stage_routing_admission.sql makes while a canary is active”
  - With the bug back: `AssertionError: expected '\'canary-candidate\'' to match /^(?:p_arm\s*=>\s*)?'(?:candidate|base…/`
- Note: The defect is in the test file, whose session ids are random; the rule enumerates all of its canary assertions and parity comparisons.

### ace7dc53-1: Cloudflare maintenance never reconciled PR readiness

- Fix: [`ace7dc53`](https://github.com/anantjain-xyz/wallie-dev/commit/ace7dc53d42923853e4fb3eecf25c10871d0af0a) ([#600](https://github.com/anantjain-xyz/wallie-dev/pull/600))
- Invariant: Every imported function that src/worker/index.ts or src/worker/reconciliation.ts calls with the service-role client as its first argument (any other use of that client fails the test) is also called in cloudflare/index.ts, directly or through one of four named counterparts.
- Root cause: runtime-parity-gap
- Test: `src/worker/runtime-parity.invariants.test.ts`, “Node and Cloudflare worker parity > the Cloudflare worker calls every database task of the Node worker's loops and reconciliation sweep, or its named counterpart”
  - With the bug back: `AssertionError: expected [ 'reconcilePrReadiness' ] to deeply equal []`
- Note: Reads the three files with the TypeScript parser. It proves the call exists, not its cadence.

### b1977eaf-1: Two migrations shared one version

- Fix: [`b1977eaf`](https://github.com/anantjain-xyz/wallie-dev/commit/b1977eaf7a493baae864ab9d19d1b335f838436a) ([#70](https://github.com/anantjain-xyz/wallie-dev/pull/70))
- Invariant: For every set of well-named migration files, with or without the repository's own, check:migrations reports a duplicate version for exactly the files that share a version prefix; the repository's own files have none.
- Root cause: duplicate-identifier
- Test: `src/lib/verification/migration-hygiene.invariants.test.ts`, “migration version prefixes > are reported as duplicated for exactly the files that share one, in any set of migration files”
  - With the bug back: `Counterexample: [["20260101000000_a.sql","20260101000000_second_file.sql"],false]`
- Note: The original fix only renamed a file; the checker is its successor, and the existing migration-versions.test.ts scans the real files too.

### b3a748df-2: The interaction benchmark hangs and matches the wrong headings

- Fix: [`b3a748df`](https://github.com/anantjain-xyz/wallie-dev/commit/b3a748df50719b97dfc730a699126cae99e229b2) ([#414](https://github.com/anantjain-xyz/wallie-dev/pull/414))
- Invariant: For any mix of finished, failed and never-ending requests, a measurement completes and reports exact completed, failed and pending counts and sizes only completed requests; the benchmark also recognises the opened session for any title its row had.
- Root cause: unbounded-wait
- Test: `src/lib/verification/e2e-spec-sources.invariants.test.ts`, “interaction benchmark > a measurement ends with every request counted, whichever requests are still open”
  - With the bug back: `Counterexample: [[{"bytes":0,"ends":"during the click","outcome":"open"}]]`
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “readiness checks > the interaction benchmark recognises the session it opened by whatever title its row had”
  - With the bug back: `Counterexample: ["Aa",1]`
- Note: Runs the real measureClickToVisible and the whole benchmark body with a fake page. The Pipeline and Sessions heading matchers of the fix were later replaced by the Sessions views check, so only the detail heading is proved.

### c0211e3f-2: Cloudflare Workflow retried an attempt whose deadline had already expired

- Fix: [`c0211e3f`](https://github.com/anantjain-xyz/wallie-dev/commit/c0211e3ffaf075f2578feeae809bf6a68ae35072) ([#732](https://github.com/anantjain-xyz/wallie-dev/pull/732))
- Invariant: For every moment before execution at which the deadline can pass (before the claim, during it, while loading the job), with or without a running run and for any retry limit, a Cloudflare attempt is settled once as failed, never queued again and never run.
- Root cause: runtime-parity-gap
- Test: `cloudflare/tests/session-attempt.invariants.test.ts`, “whenever the deadline passes before execution, a Cloudflare attempt fails for good without running, and is retried only when interrupted in time”
  - With the bug back: `Counterexample: ["before the claim",false,{"hasRun":false,"maxRetries":0}]`
- Note: Proven on the Workflow in workerd, the only path that had the bug. A second property test covers dispatchWork, which already settled expiry without a retry before the fix, so it has no proof entry. The Node worker loop, which the entry also names, never retried and is not covered here.

### c4dcb1dd-1: Worker could not start outside Next

- Fix: [`c4dcb1dd`](https://github.com/anantjain-xyz/wallie-dev/commit/c4dcb1dd987b4e94ad7b709df1dfb8513f1b705d) ([#69](https://github.com/anantjain-xyz/wallie-dev/pull/69))
- Invariant: For every module that src/worker/index.ts reaches at run time, statically or by dynamic import, plain Node with the worker script's own flags can load it, and for every .env.local of plain KEY=value lines, present or not, those flags hand its variables to the process.
- Root cause: runtime-only-import
- Test: `src/worker/start-command.invariants.test.ts`, “pnpm worker > can load every module the worker entry point reaches in plain Node with the script's own flags”
  - With the bug back: `AssertionError: expected { failed: 197, first: [ …(3) ] } to deeply equal { failed: +0, first: [] }`
- Test: `src/worker/start-command.invariants.test.ts`, “pnpm worker > local environment > hands the worker every variable in .env.local, and starts without that file”
  - With the bug back: `Counterexample: [{"WALLIE_T_A":"1"}]`
- Note: The entry point itself is not loaded because loading it starts the daemon.

### c502dbfd-2: Database type drift was guessed from Git timestamps

- Fix: [`c502dbfd`](https://github.com/anantjain-xyz/wallie-dev/commit/c502dbfd943d9ffb0642c9637cfc51b183fa487c) ([#556](https://github.com/anantjain-xyz/wallie-dev/pull/556))
- Invariant: For every pair of a valid committed types file and a valid generated projection, the check passes if and only if the two are identical.
- Root cause: heuristic-instead-of-comparison
- Test: `src/lib/supabase/db-types-drift.invariants.test.ts`, “generated database types check > passes exactly when the committed file is identical to the types generated from the schema”
  - With the bug back: `Counterexample: ["export type Database = {\n Row: {\n };\n};\n","a changed character",0,"Z",false]`

### ca3ef936-1: Two e2e specs asserted onboarding copy that had been removed

- Fix: [`ca3ef936`](https://github.com/anantjain-xyz/wallie-dev/commit/ca3ef936513cb0f4f0a08de0f51e8dbdeed025e8) ([#1252](https://github.com/anantjain-xyz/wallie-dev/pull/1252))
- Invariant: Every text or accessible name written as a literal in an e2e spec locator or text matcher that expects it to be shown comes from application source, database copy or fixture data, outside the named exceptions in the test.
- Root cause: stale-test-after-ui-change
- Test: `src/lib/verification/e2e-spec-copy.invariants.test.ts`, “copy the browser specs expect > every literal text or accessible name an e2e spec expects to see comes from application source or fixture data, outside the named exceptions”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: Scan over all specs, which includes both onboarding messages this fix changed.

### d2841540-1: AWS image publishing reused credentials resolved before a long push

- Fix: [`d2841540`](https://github.com/anantjain-xyz/wallie-dev/commit/d2841540638349fa5ce47f1e87df9d7a7b10b898) ([#485](https://github.com/anantjain-xyz/wallie-dev/pull/485))
- Invariant: For every sequence of login lifetimes above the time an identity check takes plus 150 s, and every duration of the build, smoke test, push and AWS calls within their timeouts, each AWS call of an unsigned publish starts with credentials whose remaining lifetime exceeds its timeout, and the pushed digest is verified; the publish also completes when AWS ends the login early at any subset of the registry calls.
- Root cause: stale-credentials
- Test: `src/lib/aws/image-publishing.invariants.test.ts`, “AWS image publishing > starts every AWS call with credentials that outlive its timeout, however long earlier steps take, and verifies the push”
  - With the bug back: `Counterexample: [[1],{"batch-get-image":0,"batch-get-repository-scanning-configuration":0,"buildx":0,"describe-image-scan-findings":0,"describe-images":0,"describe-repositories":0,"get-caller-identity":0,"get-login-pass…`
- Test: `src/lib/aws/image-publishing.invariants.test.ts`, “AWS image publishing > verifies the push when AWS ends the login early at any registry calls, whichever expiry code it answers”
  - With the bug back: `Counterexample: ["ExpiredToken",["list-tags-for-resource"]]`

### d2841540-2: Docker subprocesses inherited content-trust variables and passphrases

- Fix: [`d2841540`](https://github.com/anantjain-xyz/wallie-dev/commit/d2841540638349fa5ce47f1e87df9d7a7b10b898) ([#485](https://github.com/anantjain-xyz/wallie-dev/pull/485))
- Invariant: For every parent environment, no docker subprocess of the image publisher receives a variable whose upper-cased name starts with DOCKER_CONTENT_TRUST.
- Root cause: inherited-environment
- Test: `src/lib/aws/image-publishing.invariants.test.ts`, “AWS image publishing > gives no docker subprocess a DOCKER_CONTENT_TRUST\* variable, in any letter case, and keeps the others”
  - With the bug back: `Counterexample: [{"docker_content_trust_a":" "},{}]`

### d4c28423-1: Production attempt deadline exceeded what the sandbox plan allows

- Fix: [`d4c28423`](https://github.com/anantjain-xyz/wallie-dev/commit/d4c2842334cc363b20dd27892f3ceb6a444d8ad1) ([#1037](https://github.com/anantjain-xyz/wallie-dev/pull/1037))
- Invariant: For every tracked Wrangler config and each of its environments, the attempt deadline is at most one hour, the longest sandbox lifetime the connected E2B Hobby plan grants.
- Root cause: config-exceeds-provider-limit
- Test: `src/worker/deployment-config.invariants.test.ts`, “Worker deployment configs > give an attempt no longer than the hour the connected E2B Hobby plan allows, in every config and environment”
  - With the bug back: `AssertionError: wrangler.jsonc: expected 86400000 to be less than or equal to 3600000`
- Outcome: **example**
- Reason: The one-hour limit is a fact about the connected provider account that the repository only states in a comment, and there is one deployed value to compare with it, so there is no input to generate.

### dab455e3-1: E2E specs and the settings fixture still described the removed Settings categories

- Fix: [`dab455e3`](https://github.com/anantjain-xyz/wallie-dev/commit/dab455e300526bce2204b25cbe50308700e28826) ([#1225](https://github.com/anantjain-xyz/wallie-dev/pull/1225))
- Invariant: Every #anchor written into a /dev/settings URL of a browser spec is a section that page renders, and every step of five settings scope tests, both settings workbench Workspace tests and the reference suite Settings test succeeds against the real fixture.
- Root cause: stale-test-after-ui-change
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > the reference suite stubs every request its Pipeline, Settings and Onboarding pages make and names what they show, at every width”
  - With the bug back: `AssertionError: Unstubbed fixture requests: expected [ …(2) ] to deeply equal []`
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > every Settings and Workspace link the settings scope spec follows lands on the page and section it expects”
  - With the bug back: `Error: no element for page role=heading[Agent runtime]`
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “settings anchors > every section anchor a spec opens on the settings fixture is a section that page renders”
  - With the bug back: `AssertionError: page #pipeline toHaveCount(1); found []: expected false to be true // Object.is equality`
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > the empty-state title of every settings page is exactly one element inside its own section”
  - With the bug back: `Error: no element for page #workspace-sections section#members text=No pending invitations`
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “browser specs run against the fixture pages they open > the settings workbench spec names the page and every section the Workspace fixture shows, at every phone width”
  - With the bug back: `AssertionError: page role=heading[] toHaveText(Workspace); found ["General"]: expected false to be true // Object.is equality`
- Note: Scans every spec for /dev/settings URLs with an anchor and renders each; a URL built from a value the scan cannot resolve must be a named exception. The settings fixture's own Workspace frame has a separate proof. The changes to factory-oauth and workspace-factories run only signed in against a database and are not covered. The missing-usage URL the fix also rewrote (?category=advanced) is a working alias on the fixture, so its old form is no defect and has no proof.

### de91d057-1: Lint fails on untracked local plugin files

- Fix: [`de91d057`](https://github.com/anantjain-xyz/wallie-dev/commit/de91d057884d517781efe2a94ddd120e862f9402) ([#173](https://github.com/anantjain-xyz/wallie-dev/pull/173))
- Invariant: For every lintable file at any depth below .codex, ESLint ignores the file, and it ignores no such file below src/features.
- Root cause: tooling-scope-too-wide
- Test: `src/lib/verification/eslint-config.invariants.test.ts`, “ESLint scope > ignores every file below .codex, whatever its depth and extension, and no file below src/features”
  - With the bug back: `Counterexample: ["_.js"]`

### e59148b0-1: Staging task definition accepted a hosted Supabase project

- Fix: [`e59148b0`](https://github.com/anantjain-xyz/wallie-dev/commit/e59148b0df6da8d6c78e5cf38952a5413ca580c3) ([#515](https://github.com/anantjain-xyz/wallie-dev/pull/515))
- Invariant: For every schemaVersion 1 (self-hosted) staging manifest, an NEXT_PUBLIC_SUPABASE_URL whose hostname is supabase.co or any subdomain of it is rejected, and other domains, including lookalikes, are accepted.
- Root cause: missing-validation
- Test: `src/lib/aws/app-task-definition.invariants.test.ts`, “self-hosted staging task definitions > reject every origin at or below supabase.co and accept every other domain, lookalikes included”
  - With the bug back: `Counterexample: [{"hosted":true,"host":"supabase.co"},"web"]`

### e598b96d-1: A trickling mirror escaped the inactivity timeouts

- Fix: [`e598b96d`](https://github.com/anantjain-xyz/wallie-dev/commit/e598b96d4e5697a785affe7239adbac6429bac9b) ([#1015](https://github.com/anantjain-xyz/wallie-dev/pull/1015))
- Invariant: For every sequence of command durations and exit codes, bounded-retry.sh (with or without --sudo) ends each attempt within its limit plus the 15 s kill grace and before the shared deadline, and otherwise exits 1 with its own ::error::; and the browser provisioning steps of test.yml browser-screenshot-runtime and e2e.yml e2e-fixtures together end before the job timeout.
- Root cause: unbounded-wait
- Test: `src/lib/validation/ci-provisioning.invariants.test.ts`, “CI provisioning time limits > the browser provisioning steps of test.yml browser-screenshot-runtime end before the job timeout however slowly a mirror sends”
  - With the bug back: `Counterexample: [[{"exit":0,"seconds":1000,"stubborn":false},{"exit":0,"seconds":0,"stubborn":false},{"exit":0,"seconds":0,"stubborn":false},{"exit":0,"seconds":1000,"stubborn":false},{"exit":0,"seconds":0,"stubborn":fa…`
- Test: `src/lib/validation/ci-provisioning.invariants.test.ts`, “CI provisioning time limits > bounded-retry.sh stops every attempt at its limit and inside the shared deadline, and reports its own error”
  - With the bug back: `Counterexample: [{"attempts":1,"budget":25,"limits":[1],"queue":[{"exit":0,"seconds":1000,"stubborn":false},{"exit":0,"seconds":1000,"stubborn":false},{"exit":0,"seconds":1000,"stubborn":false},{"exit":0,"seconds":1000,…`

### eba7625e-2: The responsive suite waits forever on pages with an active run

- Fix: [`eba7625e`](https://github.com/anantjain-xyz/wallie-dev/commit/eba7625e3ab58603a4cba3f80229a88f324850d8) ([#430](https://github.com/anantjain-xyz/wallie-dev/pull/430))
- Invariant: The responsive suite readiness check passes on the session page in every phase of the startup fixture and fails while the settings and loading-continuity skeletons show; for any routes and any reads they start, the route matrix leaves or reloads a page only once its reads ended; and the keyboard check moves focus onto every page with the tab key each browser uses.
- Root cause: overbroad-selector
- Test: `src/app/dev/e2e-specs.invariants.test.tsx`, “readiness checks > the responsive suite treats a page as ready through every phase of a live run, and never while a loading skeleton shows”
  - With the bug back: `AssertionError: page [role="status"][aria-busy="true"] toHaveCount(0); found ["Plan · Run in progress"]: expected false to be true // Object.is equality`
- Test: `src/app/dev/e2e-signed-in-specs.invariants.test.tsx`, “responsive suite > the route matrix never leaves or reloads a page whose reads are still in flight”
  - With the bug back: `Counterexample: [["a"],[]]`
- Test: `src/app/dev/e2e-signed-in-specs.invariants.test.tsx`, “responsive suite > the keyboard check moves focus onto every page in 'webkit'”
  - With the bug back: `AssertionError: expected false to be true // Object.is equality`
- Outcome: **example**
- Reason: The readiness check is one selector run on one live-run fixture and two skeletons, not a generated domain; the run-progress element it excludes was later removed from the app, so the proof puts its attributes back. The route matrix part is a generated property. The Safari part models which key reaches links, since no WebKit runs here.

### fc8b4abb-1: Generated next-env.d.ts was tracked

- Fix: [`fc8b4abb`](https://github.com/anantjain-xyz/wallie-dev/commit/fc8b4abbe855cdc54ec4e931b393b4db59376ac8) ([#74](https://github.com/anantjain-xyz/wallie-dev/pull/74))
- Invariant: No path that next dev or next build writes (next-env.d.ts and anything under .next/) is tracked or becomes committable, for any generated content and file set.
- Root cause: generated-file-tracked
- Test: `src/lib/verification/ignored-files.invariants.test.ts`, “files that tools write into the checkout > whatever next dev or next build writes to next-env.d.ts and .next/, nothing becomes committable and nothing there is tracked”
  - With the bug back: `Counterexample: ["./.next/types/routes.d.ts",[]]`

### fe83e230-2: Data health spec drained the queue before Resume had landed

- Fix: [`fe83e230`](https://github.com/anantjain-xyz/wallie-dev/commit/fe83e23082968b0bb3bdd36f682980005cd08413) ([#1200](https://github.com/anantjain-xyz/wallie-dev/pull/1200))
- Invariant: For each projection action and any other responses around it, confirmProjection clicks both controls and returns only after a POST to /projection-control is answered.
- Root cause: test-race-on-optimistic-ui
- Test: `src/lib/verification/e2e-spec-sources.invariants.test.ts`, “Data health controls > confirming any projection action returns only once its own control request is answered”
  - With the bug back: `Counterexample: ["Pause data updates",[],[]]`
- Note: Runs the real helper of the spec with a fake page over generated unrelated responses.

### fea06d7f-1: Bundle analyzer mistook the create-session loading skeleton for the dialog

- Fix: [`fea06d7f`](https://github.com/anantjain-xyz/wallie-dev/commit/fea06d7f9aa727fe78582cd2b3169e8ee26ca447) ([#581](https://github.com/anantjain-xyz/wallie-dev/pull/581))
- Invariant: For every layout of shell, route and lazy chunks, the analyzer treats as dialog chunks exactly those that hold both form markers, never one that holds a single marker or only the loading skeleton with the same title, and it fails if the shell or a route loads one.
- Root cause: ambiguous-marker-match
- Test: `src/lib/verification/authenticated-bundle.invariants.test.ts`, “authenticated bundle analyzer > treats exactly the chunks that hold the create-session form as dialog chunks, not those with its loading skeleton”
  - With the bug back: `Counterexample: [{"lazy":["form"],"routes":["other","other","other","other"],"shell":["skeleton"]}]`
