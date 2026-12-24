# Bug-fix invariants: Scripts, CI and configuration

How to read this: [README](README.md).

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

### 4479c60e-1: Network apply policy lacked the Elastic IP attribute read

- Fix: [`4479c60e`](https://github.com/anantjain-xyz/wallie-dev/commit/4479c60eda989c40c9d60a861ba5268bcc7fe7b6) ([#532](https://github.com/anantjain-xyz/wallie-dev/pull/532))
- Invariant: For every resource and data source type declared in the staging-network Terraform, the network and private-connectivity policies together allow every read the provider makes to refresh it.
- Root cause: iam-missing-permission
- Test: `src/lib/aws/iam-policy-templates.invariants.test.ts`, “IAM policy templates > let the operator refresh every resource type the staging-network Terraform declares”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: The map from type to reads is hand kept from the provider's read functions; a type without an entry fails the test.

### 50014cdc-1: Creating a tagged CloudWatch log group was denied

- Fix: [`50014cdc`](https://github.com/anantjain-xyz/wallie-dev/commit/50014cdc672f06a98e7860d14db8a7bdb77988dc) ([#496](https://github.com/anantjain-xyz/wallie-dev/pull/496))
- Invariant: For every log group an infra/aws policy template allows to be created with tags, and every permitted tag set, the same template allows logs:TagResource on both the bare log-group ARN and its :\* form.
- Root cause: iam-resource-arn-mismatch
- Test: `src/lib/aws/iam-policy-templates.invariants.test.ts`, “IAM policy templates > let every log group a template may create with tags be tagged under both forms of its ARN”
  - With the bug back: `Counterexample: [[]," "]`
- Note: Requests are evaluated by a small model of IAM in the test; which ARN form AWS checks comes from the live denial in the fix.

### 54a0e99c-4: Typed ESLint exceeded Node's default heap

- Fix: [`54a0e99c`](https://github.com/anantjain-xyz/wallie-dev/commit/54a0e99cf1137bde47cc965d76a1ee39ea8bc080) ([#1062](https://github.com/anantjain-xyz/wallie-dev/pull/1062))
- Invariant: For every tracked TypeScript file, the ESLint config asks the parser for a program exactly when a type-aware rule is on for the file, and for every generated file whose rpc references are direct calls or members of local objects, linting starts no TypeScript program.
- Root cause: resource-use-above-default-limit
- Test: `src/lib/verification/eslint-config.invariants.test.ts`, “ESLint type information > asks the parser for a TypeScript program for a tracked file exactly when a type-aware rule is on for it”
  - With the bug back: `AssertionError: expected [ 'cloudflare/index.ts', …(4) ] to deeply equal []`
- Test: `src/lib/verification/eslint-config.invariants.test.ts`, “ESLint type information > starts no TypeScript program for a file whose every rpc reference is a direct call or a member of a local object”
  - With the bug back: `Counterexample: [["export const NAME = () => client.rpc(\"f\", {});"]]`
- Note: Peak memory itself depends on the machine; the tests cover its cause, which files get a TypeScript program.

### 575740cd-7: Production worker cannot start without devDependencies

- Fix: [`575740cd`](https://github.com/anantjain-xyz/wallie-dev/commit/575740cd1cf098fae89aadab669d245fadad2f92) ([#168](https://github.com/anantjain-xyz/wallie-dev/pull/168))
- Invariant: For every package that the worker start commands (package.json and docker/worker.Dockerfile) preload, or that a preload file imports, the package is in dependencies.
- Root cause: runtime-dependency-misclassified
- Test: `src/worker/start-command.invariants.test.ts`, “pnpm worker > has every package that its preloads are, or import, in production dependencies”
  - With the bug back: `AssertionError: expected [ 'tsx' ] to deeply equal []`
- Note: Limited to the preloads: the wider claim, for every package the worker imports, is false at HEAD (see elsewhere).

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

### 82419b4e-1: Cloud dev setup could not start Supabase on Docker's vfs driver

- Fix: [`82419b4e`](https://github.com/anantjain-xyz/wallie-dev/commit/82419b4eafc182aef30023bcb8930174a4b185c5) ([#1246](https://github.com/anantjain-xyz/wallie-dev/pull/1246))
- Invariant: For every WALLIE_SUPABASE_MODE override, Docker storage driver (none included), target, subcommand, saved mode and system name, supabase_mode prints an explicit native or docker override, otherwise the saved mode on any subcommand but setup, otherwise native on Amp, on vfs, or for a non-root Linux x86_64 user without a driver, and docker in all other cases.
- Root cause: environment-capability-not-detected
- Test: `src/lib/verification/native-supabase-mode.invariants.test.ts`, “supabase_mode > picks native or docker as documented for every override, storage driver, target, subcommand, saved mode and system, as root”
  - With the bug back: `AssertionError: expected [ …(28) ] to deeply equal []`
- Test: `src/lib/verification/native-supabase-mode.invariants.test.ts`, “supabase_mode > picks native or docker as documented for every override, storage driver, target, subcommand, saved mode and system, as a non-root user”
  - With the bug back: `AssertionError: expected [ …(14) ] to deeply equal []`
- Note: All 1,200 combinations are enumerated in one shell per user. Root (this machine) runs them as root and as uid 65534; a non-root CI runner covers only the non-root case.

### 924e28b8-1: ECS service-role bootstrap could not prove the role was absent

- Fix: [`924e28b8`](https://github.com/anantjain-xyz/wallie-dev/commit/924e28b8beb88b3b6c6da23d4898bcfeafb11de4) ([#494](https://github.com/anantjain-xyz/wallie-dev/pull/494))
- Invariant: For every service-linked role an infra/aws policy template allows to be created, the same template allows iam:GetRole on both the pathless and the service-role-path ARN.
- Root cause: iam-resource-arn-mismatch
- Test: `src/lib/aws/iam-policy-templates.invariants.test.ts`, “IAM policy templates > let every service-linked role a template may create be looked up before and after it exists”
  - With the bug back: `AssertionError: ecs-service-role-bootstrap-policy.template.json: iam:GetRole on arn:aws:iam::<ACCOUNT_ID>:role/AWSServiceRoleForECS: expected false to be true // Object.is equality`
- Note: All matching statements are enumerated (one role today).

### 9693e1f2-1: Signing policy put an unsupported tag condition on revocation checks

- Fix: [`9693e1f2`](https://github.com/anantjain-xyz/wallie-dev/commit/9693e1f2880ff3693f4522941f7a7299ce9adaa7) ([#495](https://github.com/anantjain-xyz/wallie-dev/pull/495))
- Invariant: For every statement in the infra/aws IAM policy templates that requires an aws:ResourceTag key, every action in it is one known to supply resource tags to IAM.
- Root cause: iam-condition-key-unsupported-by-action
- Test: `src/lib/aws/iam-policy-templates.invariants.test.ts`, “IAM policy templates > require resource tags only for actions known to supply them”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: The table of tag-supplying actions is hand kept and was checked against the AWS service reference JSON for all 65 actions; an action missing from it fails the test. Grants built inside scripts/\*.mjs are not scanned.

### 9d7ec3b6-1: ESLint linted other branches' agent worktrees

- Fix: [`9d7ec3b6`](https://github.com/anantjain-xyz/wallie-dev/commit/9d7ec3b6436ac17a2a04b506451ca274a56bf197) ([#1164](https://github.com/anantjain-xyz/wallie-dev/pull/1164))
- Invariant: For every lintable file at any depth below .claude/worktrees, ESLint ignores the file, and it ignores no such file below .claude/hooks.
- Root cause: tool-scans-nested-checkout
- Test: `src/lib/verification/eslint-config.invariants.test.ts`, “ESLint scope > ignores every file of every checkout below .claude/worktrees, and no file below .claude/hooks”
  - With the bug back: `Counterexample: ["src.js"]`

### ac2dabca-1: Database test suite was killed at its normal duration without a message

- Fix: [`ac2dabca`](https://github.com/anantjain-xyz/wallie-dev/commit/ac2dabcafe1b740cba4d5008e3769a5339d1b1a6) ([#1020](https://github.com/anantjain-xyz/wallie-dev/pull/1020))
- Invariant: For every pgTAP suite duration and exit code, the runner exits 1 and prints after how many minutes it stopped the suite exactly when its time limit stopped it, and otherwise exits with the suite's own code; and a passing suite that takes up to 1.5 times the recorded timings is not stopped.
- Root cause: timeout-below-normal-duration
- Test: `src/lib/verification/check-db-tests.invariants.test.ts`, “pgTAP suite runner > fails and says after how many minutes it stopped the suite, for exactly the runs the limit stopped”
  - With the bug back: `Counterexample: [{"exitCode":0,"minutes":20}]`
- Test: `src/lib/verification/check-db-tests.invariants.test.ts`, “pgTAP suite runner > lets a passing suite finish when it takes up to half again as long as the recorded timings”
  - With the bug back: `Counterexample: [1.5]`
- Note: The Supabase CLI is replaced at execFile by a model of Node's timeout. The factor 1.5 is the test's choice of headroom for a slow machine.

### b1977eaf-1: Two migrations shared one version

- Fix: [`b1977eaf`](https://github.com/anantjain-xyz/wallie-dev/commit/b1977eaf7a493baae864ab9d19d1b335f838436a) ([#70](https://github.com/anantjain-xyz/wallie-dev/pull/70))
- Invariant: For every set of well-named migration files, with or without the repository's own, check:migrations reports a duplicate version for exactly the files that share a version prefix; the repository's own files have none.
- Root cause: duplicate-identifier
- Test: `src/lib/verification/migration-hygiene.invariants.test.ts`, “migration version prefixes > are reported as duplicated for exactly the files that share one, in any set of migration files”
  - With the bug back: `Counterexample: [["20260101000000_a.sql","20260101000000_second_file.sql"],false]`
- Note: The original fix only renamed a file; the checker is its successor, and the existing migration-versions.test.ts scans the real files too.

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

### de91d057-1: Lint fails on untracked local plugin files

- Fix: [`de91d057`](https://github.com/anantjain-xyz/wallie-dev/commit/de91d057884d517781efe2a94ddd120e862f9402) ([#173](https://github.com/anantjain-xyz/wallie-dev/pull/173))
- Invariant: For every lintable file at any depth below .codex, ESLint ignores the file, and it ignores no such file below src/features.
- Root cause: tooling-scope-too-wide
- Test: `src/lib/verification/eslint-config.invariants.test.ts`, “ESLint scope > ignores every file below .codex, whatever its depth and extension, and no file below src/features”
  - With the bug back: `Counterexample: ["_.js"]`
