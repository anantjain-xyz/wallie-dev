# Bug-fix invariants: Fixes to code that no longer exists

How to read this: [README](README.md).

### 00c0cac9-1: Container base image shipped critical and high CVEs

- Fix: [`00c0cac9`](https://github.com/anantjain-xyz/wallie-dev/commit/00c0cac923299c94f47aad1c0c9f3c6ee423e8f8) ([#486](https://github.com/anantjain-xyz/wallie-dev/pull/486))
- Invariant: Every deployed Dockerfile builds only on a digest-pinned minimal Amazon Linux release.
- Root cause: vulnerable-base-image
- Test: `src/lib/verification/container-images.invariants.test.ts`, “runtime container images > every deployed Dockerfile builds only on a digest-pinned minimal Amazon Linux release and installs system packages only from that same release”
  - With the bug back: `AssertionError: expected { …(2) } to deeply equal { 'docker/web.Dockerfile': [], …(1) }`
- Note: The committed test from 2bf5a42d (#492) covers this; both Dockerfiles have their own proof.

### 040f729c-1: Superseded source deliveries stayed pending forever

- Fix: [`040f729c`](https://github.com/anantjain-xyz/wallie-dev/commit/040f729c1170a7793a7709e76ac377b29890c762) ([#1136](https://github.com/anantjain-xyz/wallie-dev/pull/1136))
- Invariant: For each of 11 changes that supersede a waiting, claimed or lease-expired checkpoint publication, one claim of that publication marks it stale; without such a change it stays claimable.
- Root cause: unclaimable-row-never-settled
- Test: `supabase/tests/superseded_work_invariants.sql`, “one claim of a checkpoint publication that something has superseded settles it for good, and a current one stays claimable”
  - With the bug back: `(settle,"(canceled,waiting)","one claim left it pending") (settle,"(archived,waiting)","one claim left it pending")`
- Note: The source delivery queue was removed in e56fbc8b (#1139); session_checkpoint_publications and its claim replaced it.

### 043b58c3-1: OpenAI verify probe sends max_output_tokens below the API minimum

- Fix: [`043b58c3`](https://github.com/anantjain-xyz/wallie-dev/commit/043b58c36762ba3d4e058444f9adf6b855bcd1b7) ([#131](https://github.com/anantjain-xyz/wallie-dev/pull/131))
- Invariant: For every requested output, token reservation and spend reservation, the OpenAI foreman sends a request limited to the smallest of the three when that is at least 16 and the requested output fits the reservation, and sends no inference request otherwise.
- Root cause: provider-limit-violated
- Test: `src/lib/factory-workflows/foreman-openai.invariants.test.ts`, “OpenAI foreman inference > asks for at least the provider's minimum output, or asks for nothing, whichever budget is smallest”
  - With the bug back: `Counterexample: ["gpt-5.4-mini",1,{"requested":15,"tokensLeft":14,"affordable":15},0.1]`
- Note: The validation route of the fix was deleted by ed3ef48a (#133); the foreman's inference is the only code that still chooses max_output_tokens itself (the benchmark relay forwards the caller's value).

### 0ccfbb82-1: PR descriptions embed images that private repositories cannot show

- Fix: [`0ccfbb82`](https://github.com/anantjain-xyz/wallie-dev/commit/0ccfbb826eb5bad002bb6c083638259e00c8a0a6) ([#197](https://github.com/anantjain-xyz/wallie-dev/pull/197))
- Invariant: For every set of visual and browser proofs, the pull request description Wallie writes has exactly one link per proof, every link points into the Wallie app and no image is embedded.
- Root cause: unauthorized-asset-link
- Test: `src/lib/pipeline/canonical-pr-body.proofs.invariants.test.ts`, “proofs in the pull request description > are each one link into Wallie, and never an embedded image or a link to a raw GitHub file”
  - With the bug back: `Counterexample: [[{"id":"00000000-0000-1000-8000-000000000000","label":"![shot](docs/shot.png)","evidenceKey":"a","widthPx":1,"heightPx":1,"sha256":"aa0a000a0aaaaa0aa000aaa0aa00aaaa0a00a00aa000000aa0000aa0aaa0000a"}],[]]`
- Test: `src/lib/repo-onboarding/skills.invariants.test.ts`, “guidance for agents about screenshots > never points to a raw GitHub file as the way to show an image”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: Agents no longer write proof links; Wallie's publisher does. A second proof covers the guidance itself, which must not name raw GitHub files.

### 12218569-1: Linear routing shows Saved before Linear is configured

- Fix: [`12218569`](https://github.com/anantjain-xyz/wallie-dev/commit/12218569950ae249acd25a53112c9ed2b275e5e9) ([#211](https://github.com/anantjain-xyz/wallie-dev/pull/211))
- Invariant: For every setup state without a Linear key, whichever steps were completed or skipped, the Linear row of the onboarding checks is not done, not success-toned and does not say that anything is saved, and the Settings checks do not show Linear as done.
- Root cause: seeded-default-shown-as-configured
- Test: `src/features/onboarding/setup-check-rows.invariants.test.tsx`, “Linear in the setup checks > is never shown as done or saved without a Linear key, whatever steps were completed”
  - With the bug back: `Counterexample: [{"agentConfig":{"agent_model":"gpt-5.6-sol","agent_provider":"codex"},"canManage":true,"currentMember":{"id":"member-1","role":"owner"},"github":{"installation":null,"missingAppKeys":[],"missingWebhookK…`
- Note: fad7b389 (#872) removed the health panel and its routing badge; Linear readiness now comes only from linearConnected.

### 12218569-2: Unfinished onboarding steps are labelled Blocked

- Fix: [`12218569`](https://github.com/anantjain-xyz/wallie-dev/commit/12218569950ae249acd25a53112c9ed2b275e5e9) ([#211](https://github.com/anantjain-xyz/wallie-dev/pull/211))
- Root cause: negation-conflates-states
- Outcome: **no-test**
- Reason: The setup check tables name their own statuses, so the "Not finished" and "Done" labels of the checklist never reached the screen and were removed. No step is shown as "Blocked" any more; `getSetupVerificationChecklist` still sets that label, unrendered, when the server refuses to finish setup.

### 124d6430-1: OAuth state cookie Secure flag tied to NODE_ENV

- Fix: [`124d6430`](https://github.com/anantjain-xyz/wallie-dev/commit/124d64304bcdee40705c4463a1589a29fc45ad0a) ([#46](https://github.com/anantjain-xyz/wallie-dev/pull/46))
- Invariant: For every app address and NODE_ENV, the GitHub OAuth state cookie is Secure exactly when the address is https.
- Root cause: node-env-as-security-switch
- Test: `src/features/github/state.invariants.test.ts`, “the GitHub connection's OAuth state cookie > is Secure exactly when the app is served over HTTPS, whatever NODE_ENV is”
  - With the bug back: `Counterexample: ["staging",true,"localhost",undefined]`
- Note: The Codex redirect flow was removed in 463233cf8 (#108); the GitHub flow holds the OAuth state cookie whose Secure flag depends on the address.

### 15ace9ba-1: Tool calls show raw markdown in run messages

- Fix: [`15ace9ba`](https://github.com/anantjain-xyz/wallie-dev/commit/15ace9ba686220f678bb5cfe843bbe88eea6ba0e) ([#391](https://github.com/anantjain-xyz/wallie-dev/pull/391))
- Invariant: For every tool name and non-empty input, the transcript line of a tool call shows the name in its heading and the input unchanged as its text, with no added markdown.
- Root cause: raw-markup-shown
- Test: `src/features/wallie/run-transcript-live.lines.invariants.test.tsx`, “run transcript lines > show a tool call's name and input exactly as recorded, with no markup added around either”
  - With the bug back: `Counterexample: [[{"tool":"Bash","input":" "}]]`

### 1ac8f7be-1: Lint and format gate failing on main

- Fix: [`1ac8f7be`](https://github.com/anantjain-xyz/wallie-dev/commit/1ac8f7be2c4d1b6780c91c068a6a58b9a1073ff1) ([#5](https://github.com/anantjain-xyz/wallie-dev/pull/5))
- Root cause: broken-ci-gate
- Outcome: **no-test**
- Reason: The defect was two unused imports and unformatted files on main. The required lint-and-format check (pnpm check:fast: ESLint with zero warnings and prettier --check over the whole tree) already is the test for every file, and it fails if either is put back. A Vitest copy would only run the same commands again.

### 237783e2-1: Verify route errors lacked ok:false

- Fix: [`237783e2`](https://github.com/anantjain-xyz/wallie-dev/commit/237783e2a9a7e3a2b7cabda8b2ba06ebcffb90fb) ([#66](https://github.com/anantjain-xyz/wallie-dev/pull/66))
- Invariant: For every request body, sign-in state, stored credential or load failure and provider verdict, the Test key route answers either a 2xx with a verification the page can read or a failure status with a non-empty error.
- Root cause: response-contract-mismatch
- Test: `src/app/api/provider-access/verify/route.answers.invariants.test.ts`, “Test key > answers every request with a verdict the page can read, or with a failure status and a message, never with neither”
  - With the bug back: `Counterexample: ["{\"provider\":\"openai\"}",{"secret":"stored","type":"platform_api_key"},true,"verified"]`
- Note: agent-config/verify was removed in ed3ef48a0 (#133); provider-access/verify replaced it for provider keys and signals failure by HTTP status.

### 24febae2-2: A job canceled between claim and run start still opens a sandbox

- Fix: [`24febae2`](https://github.com/anantjain-xyz/wallie-dev/commit/24febae22ef14f7165b98bef044369637dc7330e) ([#229](https://github.com/anantjain-xyz/wallie-dev/pull/229))
- Invariant: For every job status, and a run that is queued, canceled or missing, start_session_job_attempt starts a run exactly while the job is started or running and otherwise writes nothing; when it refuses, the processor creates no sandbox and runs no agent.
- Root cause: check-then-act-race
- Test: `supabase/tests/superseded_work_invariants.sql`, “a claimed job starts a run exactly while it is still started or running; after any other change nothing starts and nothing is written”
  - With the bug back: `(start,"(queued,queued)","a run started") (start,"(success,queued)","a run started")`
- Test: `src/lib/pipeline/processor-canceled-start.invariants.test.ts`, “a claimed job > gets a sandbox and an agent only if it is still started or running when its run starts, whenever before that it changed”
  - With the bug back: `Counterexample: ["queued",0,true]`

### 2e7ea5eb-1: Linear stage mapping kept old stages after a pipeline save

- Fix: [`2e7ea5eb`](https://github.com/anantjain-xyz/wallie-dev/commit/2e7ea5ebad9ad6028ef72727eebf8953c10afc2b) ([#302](https://github.com/anantjain-xyz/wallie-dev/pull/302))
- Invariant: For every sequence of published pipelines in which stages are renamed, reordered, added or removed, the Rework and landing selectors offer exactly the stages of the latest one whenever the routing opens, and after a save refused for a changed pipeline is reloaded.
- Root cause: stale-props
- Test: `src/features/settings/factory-linear-stage-routing.removed-code.invariants.test.tsx`, “the Linear stage routing of a factory > offers exactly the stages of the latest published pipeline each time it opens, and again after a refused save is reloaded”
  - With the bug back: `Counterexample: [[[{"id":"00000000-0000-4000-8000-000000000000","name":"Stage 0a","slug":"stage-0-a"},{"id":"00000000-0000-4000-8000-000000000001","name":"Stage 1a","slug":"stage-1-a"}],[{"id":"00000000-0000-4000-8000-0…`
- Note: fcb12677 (#936) removed the Settings pipeline editor and its cross-island event. The factory stage routing form succeeds it; an already open form learns of a change only when a save is refused as stale (409).

### 30dbe056-1: Codex OAuth URL missed required parameters

- Fix: [`30dbe056`](https://github.com/anantjain-xyz/wallie-dev/commit/30dbe056589d61d36d19333a3d16edc15dbde22a) ([#33](https://github.com/anantjain-xyz/wallie-dev/pull/33))
- Root cause: missing-required-parameter
- Outcome: **no-test**
- Reason: 463233cf8 (#108) removed the redirect sign-in with buildCodexAuthorizeUrl and CODEX_SCOPES. Its successor src/lib/codex/device-auth.ts runs the pinned Codex CLI, which composes the authorization request itself, so no Wallie code holds an authorize URL, scope or originator parameter that could be missing.

### 3169f203-1: Repository row action wraps to the left under long descriptions

- Fix: [`3169f203`](https://github.com/anantjain-xyz/wallie-dev/commit/3169f203ef3fedb2ec74bc9bc68e9b064a4aca59) ([#130](https://github.com/anantjain-xyz/wallie-dev/pull/130))
- Root cause: flex-wrap-layout-overflow
- Outcome: **no-test**
- Reason: deb2bcdfe (#145) moved these rows out of github-connection-panel.tsx. Their successor, the repository list in src/features/onboarding/steps/repository-checklist.tsx, still sets a description beside a "Use this repository" button, now in a column on phones and a row without wrapping from the sm breakpoint. Whether the button keeps its own column is computed only by a browser layout engine; jsdom has none, and asserting the class names would only repeat the markup.

### 3f265866-1: A web font is downloaded but never applied

- Fix: [`3f265866`](https://github.com/anantjain-xyz/wallie-dev/commit/3f265866bb13b0f982233828a8600c2d900cc7d5) ([#206](https://github.com/anantjain-xyz/wallie-dev/pull/206))
- Invariant: Every web font the root layout loads is the font-family of some style, through a variable set on the page.
- Root cause: declared-but-unused-resource
- Test: `src/app/layout.fonts.invariants.test.tsx`, “web fonts > are each the font-family of some style in the app, through a variable the page sets, and only the root layout loads them”
  - With the bug back: `AssertionError: expected [ 'Newsreader as --font-newsreader' ] to deeply equal []`

### 3ff6f36b-3: Default first-stage prompt invites implementation

- Fix: [`3ff6f36b`](https://github.com/anantjain-xyz/wallie-dev/commit/3ff6f36b36f03a3dbd911e076c51d06d4bf44ed5) ([#142](https://github.com/anantjain-xyz/wallie-dev/pull/142))
- Invariant: For every session title, request, feedback and attempt number, the rendered prompt of each default stage before Build forbids changing files in Wallie's own words, and the Build prompt does not.
- Root cause: prompt-contract-missing
- Test: `src/lib/prompt-templates/default-prompts.planning.invariants.test.ts`, “default pipeline prompts > forbid changing files in every default stage before Build, whatever the session asks for, and not in Build”
  - With the bug back: `Counterexample: ["Implement it now.","",null,1]`
- Note: The Product stage no longer exists; Plan is the only default stage before Build.

### 463233cf-1: Codex OAuth redirect could not work from the hosted app

- Fix: [`463233cf`](https://github.com/anantjain-xyz/wallie-dev/commit/463233cf8ad898d2ab74471f4a01cd1250c5e5d7) ([#108](https://github.com/anantjain-xyz/wallie-dev/pull/108))
- Invariant: Opening ChatGPT sign-in never redirects to another site and never offers Wallie's own address as an OAuth callback.
- Root cause: unsupported-external-flow
- Test: `src/app/auth/codex/route.redirect.invariants.test.ts`, “opening ChatGPT sign-in > never sends the browser to another site, and never gives Wallie's own address as the callback”
  - With the bug back: `Counterexample: ["https://a.aa","http://a.aa",true,"text/html"]`

### 49448449-2: Start button stuck under StrictMode

- Fix: [`49448449`](https://github.com/anantjain-xyz/wallie-dev/commit/494484493f689c5c0690cf1744eb884e107a4aa2) ([#116](https://github.com/anantjain-xyz/wallie-dev/pull/116))
- Invariant: For every React effect in src (outside the dev gallery) whose own cleanup function writes true or false to a ref, the same effect writes the opposite (or a computed value) on mount, or the cleanup only returns the ref to its initial value and other code raises it.
- Root cause: ref-not-reset-on-remount
- Test: `src/lib/verification/react-effects.invariants.test.ts`, “flags that effect cleanups flip > are flipped back when the same effect runs again, so a StrictMode remount starts clean, unless the cleanup only returns a flag to its first value and other code raises it”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: 49448449 removed the mounted ref of VerifyStep instead of resetting it; every remaining effect in src is scanned. Cleanups built by another module's call are not followed: they cannot name the component's refs.

### 4fee73f2-1: Missing default pipeline gave the Slack user silence

- Fix: [`4fee73f2`](https://github.com/anantjain-xyz/wallie-dev/commit/4fee73f2769b146c807c5c31818c26740d94d4d3) ([#58](https://github.com/anantjain-xyz/wallie-dev/pull/58))
- Invariant: For each of 11 obstacles that arise before or after an acknowledged Slack mention is claimed, one attempt leaves it denied or failed with a reason in the connector history a factory manager reads, or pending with its next attempt if the obstacle is temporary; without an obstacle it shows the session.
- Root cause: response-from-background-task
- Test: `supabase/tests/slack_request_outcome_invariants.sql`, “whatever stops an acknowledged Slack mention, one attempt leaves its outcome in the connector history that a factory manager reads”
  - With the bug back: `("no active definition","before the claim",pending,retry_pending,1) ("no active definition","after the claim",pending,retry_pending,1)`
- Note: a265929a2 (#67) removed the handler that finished work in after(). Slack came back in a7936509c (#808): the event is stored before the acknowledgement and settled later, so the place a person sees a failure is now the connector history instead of a reply in the thread.

### 4fee73f2-2: Malformed app_mention payloads were cast unvalidated

- Fix: [`4fee73f2`](https://github.com/anantjain-xyz/wallie-dev/commit/4fee73f2769b146c807c5c31818c26740d94d4d3) ([#58](https://github.com/anantjain-xyz/wallie-dev/pull/58))
- Invariant: For every mention or message event with any subset of channel, user, text and timestamp missing or not a string, the Slack events route acknowledges it without a database call; the same event with all four intact is stored with them.
- Root cause: missing-input-validation
- Test: `src/app/api/slack/events/route.payload.invariants.test.ts`, “Slack event payloads > of a mention or message are stored only when channel, user, text and timestamp are all strings, and otherwise reach no query”
  - With the bug back: `Counterexample: ["app_mention",{"user":true}]`
- Note: a265929a2 (#67) removed the original handler; the route added in a7936509c (#808) is its successor.

### 50b65470-6: Failed progress update after a pipeline save repeated the whole save

- Fix: [`50b65470`](https://github.com/anantjain-xyz/wallie-dev/commit/50b654709f47f7a408e8dd50fe1a4e4a8e4b694b) ([#929](https://github.com/anantjain-xyz/wallie-dev/pull/929))
- Invariant: In the setup pipeline step, for every sequence of edits, save outcomes and failed progress updates, Continue writes the pipeline only when the draft has unsaved edits; and for every order of refreshes, step completions and answers, at most one onboarding request is in flight.
- Root cause: retry-repeats-completed-write
- Test: `src/features/onboarding/onboarding-page-client.save-sequence.invariants.test.tsx`, “saving the pipeline step of setup > writes the pipeline once per edited draft, and a Continue after a failed progress update sends only the progress update”
  - With the bug back: `Counterexample: [[{"edits":false,"progress":"refused","save":"saved"},{"edits":false,"progress":"refused","save":"refused"}]]`
- Test: `src/features/onboarding/onboarding-page-client.save-sequence.invariants.test.tsx`, “saving the pipeline step of setup > never has a setup refresh in flight together with a progress update or another refresh, for every order of requests and answers”
  - With the bug back: `Counterexample: [["refresh"]]`
- Note: 1ecddd2f (#1265) removed the dedicated "Retry updating progress" button; the shared footer Continue is its successor.

### 53bd8a26-1: Clicking a session cancelled its own prefetch

- Fix: [`53bd8a26`](https://github.com/anantjain-xyz/wallie-dev/commit/53bd8a2603a070bacab90715b7cde71997fe9a07) ([#579](https://github.com/anantjain-xyz/wallie-dev/pull/579))
- Invariant: For every hover, focus or mouse press followed by an unmodified click within 15 seconds, a session link opens exactly the address it is prefetching in full, not before that page has arrived or two seconds have passed since the click, and issues no second prefetch. Holds for bursts whose responses are less than 80 ms apart.
- Root cause: click-races-own-prefetch
- Test: `src/features/sessions/components/session-detail-link.prefetch-wait.invariants.test.tsx`, “a click on a session link > opens the page already being prefetched, once it has arrived or after two seconds, and never requests it again, for every click within 15 seconds”
  - With the bug back: `Counterexample: ["focus",[5],0]`
- Note: The entry is wrong that the wait is gone: waitForSessionDetailPrefetch is still used by session-detail-link.tsx. The router's own request handling needs a browser (e2e/session-detail-prefetch.spec.ts); the test checks what the link asks of it.

### 575740cd-8: A failed first heartbeat leaves the job marked as owned

- Fix: [`575740cd`](https://github.com/anantjain-xyz/wallie-dev/commit/575740cd1cf098fae89aadab669d245fadad2f92) ([#168](https://github.com/anantjain-xyz/wallie-dev/pull/168))
- Invariant: For every set of claimed jobs, the worker's reported jobs are exactly those whose processing has not ended, whether the first heartbeat after a claim is written or throws and whether the job succeeds or fails.
- Root cause: cleanup-skipped-on-early-failure
- Test: `src/worker/scheduler.ownership.invariants.test.ts`, “jobs a worker reports as its own > are exactly the jobs still being processed, whichever first heartbeat or job fails”
  - With the bug back: `Counterexample: [[{"heartbeatFails":true,"jobFails":false}],1,[0,0,0,0,0,0]]`
- Note: The single active-job field became the scheduler's in-flight map.

### 5774b82a-1: agent_jobs accepted job types no worker dispatches

- Fix: [`5774b82a`](https://github.com/anantjain-xyz/wallie-dev/commit/5774b82ab4da5b02cacc53cb66260a0de1f31a60) ([#38](https://github.com/anantjain-xyz/wallie-dev/pull/38))
- Root cause: unconstrained-enum-column
- Outcome: **no-test**
- Reason: 11577978b (#358) dropped agent_jobs.job_type, so a job of an unhandled type cannot be stored. src/worker/loop.ts sends every claimed job through processFactoryWorkflowJoinJob and then processPipelineJob, with no type switch that could lack a branch.

### 598544d9-1: Failed health shown as neutral

- Fix: [`598544d9`](https://github.com/anantjain-xyz/wallie-dev/commit/598544d957eb5519386fbef463d668abede357b4) ([#118](https://github.com/anantjain-xyz/wallie-dev/pull/118))
- Invariant: With the rest of setup ready, for every result of the last sandbox check (none, running, passed, failed), the setup row is rendered as danger exactly when the check failed and as success exactly when it passed; the danger badge differs from the neutral one in both themes.
- Root cause: tone-lost-in-badge-class-map
- Test: `src/components/ui/status.tones.invariants.test.tsx`, “status badge tones > give any two of success, warning, danger, neutral and in-progress a different text color and background in the light theme”
  - With the bug back: `AssertionError: failed and not_started: color: expected '#54534e' not to be '#54534e' // Object.is equality`
- Test: `src/features/onboarding/setup-check-rows.invariants.test.tsx`, “the sandbox check in setup > is danger exactly when the last check failed and success exactly when it passed”
  - With the bug back: `AssertionError: error: expected [ 'neutral' ] to deeply equal [ 'danger' ]`
- Note: 864994ac (#255) replaced the Health badge with Status, and the setup check table (#1257, #1259) replaced the panel. The fix's other half, a neutral tone for a check that never ran, was deliberately reversed there: that row reads "Needs action" (warning) with a button to run the check.

### 5d75a988-1: Settings anchors scroll the whole document

- Fix: [`5d75a988`](https://github.com/anantjain-xyz/wallie-dev/commit/5d75a988fd65d18bc0a687f174cbae291f433e32) ([#238](https://github.com/anantjain-xyz/wallie-dev/pull/238))
- Invariant: On every screen, no box around a Settings section scrolls or hides overflow, so section links move only the document.
- Root cause: competing-scroll-containers
- Test: `src/features/settings/settings-frame.scroll.invariants.test.tsx`, “scrolling in Settings > moves only the document when a link reaches a section, on every screen: no box around a section scrolls or hides what overflows it”
  - With the bug back: `Counterexample: [{"id":"profile","label":"Profile"},{"coarsePointer":false,"height":320,"width":320}]`

### 67ddb11b-1: Users could not create sessions because of RLS

- Fix: [`67ddb11b`](https://github.com/anantjain-xyz/wallie-dev/commit/67ddb11b5c139bb764e5f494d588d9b47d2ea0f0) ([#76](https://github.com/anantjain-xyz/wallie-dev/pull/76))
- Invariant: For every role, membership state and target workspace, create_session_command_once run as service_role creates one session exactly when the member is active in that workspace.
- Root cause: missing-rls-policy
- Test: `supabase/tests/session_creation_membership_invariants.sql`, “the server creates a session for every active member in their own workspace, and for no removed member or other workspace”
  - With the bug back: `(server,1,owner,t,1,"42501 permission denied for function create_session_command_once",0) (server,2,owner,t,2,"42501 permission denied for function create_session_command_once",0)`
- Note: Creation moved from a direct authenticated insert to this server command. The same file also checks that no signed-in browser role can insert the row directly.

### 6c6b7883-4: Decorative landing mockups added nested landmarks

- Fix: [`6c6b7883`](https://github.com/anantjain-xyz/wallie-dev/commit/6c6b788344fcd342fd958d3fe82e6cadd7655594) ([#242](https://github.com/anantjain-xyz/wallie-dev/pull/242))
- Invariant: For every sequence of button clicks on the landing page, no landmark is inside a figure, svg, image or hidden element, and no main, complementary, banner or contentinfo landmark written as such is inside another landmark.
- Root cause: decorative-landmark
- Test: `src/components/landing/landing-page.landmarks.invariants.test.tsx`, “the landing page's product mockups > never put a landmark in a picture or a complementary landmark inside another, whatever was clicked in the tour”
  - With the bug back: `Counterexample: [[]]`
- Note: product-mockups.tsx was deleted in c210c1612 (#895); the session tour and the improve and configure chapters replaced it.

### 72c6039f-1: Generated skills tell agents to leave screenshots in the PR

- Fix: [`72c6039f`](https://github.com/anantjain-xyz/wallie-dev/commit/72c6039f24e2cbc4ebeddc33015ef0658e814a70) ([#175](https://github.com/anantjain-xyz/wallie-dev/pull/175))
- Invariant: In every instruction Wallie gives an agent today (default skills, AGENTS.md and each rendered default stage prompt), every sentence about screenshots and commits forbids committing them without exception, and every text that asks for screenshot captures also forbids committing them.
- Root cause: contradictory-agent-guidance
- Test: `src/lib/repo-onboarding/skills.invariants.test.ts`, “guidance for agents about screenshots > never asks for a screenshot in a commit, and forbids one wherever it asks for a capture”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: Temporary screenshot commits were later dropped entirely: Wallie's publisher retains the proofs, so the rule is now that no guidance asks for one.

### 77f2f29c-1: New session created in the default factory while another factory was on screen

- Fix: [`77f2f29c`](https://github.com/anantjain-xyz/wallie-dev/commit/77f2f29c426b72ad8bd2cbdd4385078e29a96169) ([#742](https://github.com/anantjain-xyz/wallie-dev/pull/742))
- Invariant: From the header button (on the Board, Sessions, Inbox, Factory and Settings pages) and from a create=1 link to the Board or the Sessions list, a session is requested only for the active factory in view, else for the only active factory of a page that shows all, else for the factory the person picked; with none of these nothing is requested. A create=1 link opens the dialog only on those two pages, and only when an active factory or all factories are in view.
- Root cause: action-ignores-visible-scope
- Test: `src/components/app-shell/shell-header.creation-scope.invariants.test.tsx`, “the factory a new session starts in > is the active factory in view, else the only active one of a page that shows all, else one the person picks, from the header and from a create=1 link”
  - With the bug back: `Counterexample: [{"opensFrom":"header","page":"board","choice":0,"factories":[{"canManage":true,"id":"00000000-0000-4000-8000-000000000001","isDefault":true,"name":"Factory 1","status":"active"}],"view":"unavailable"}]`
- Test: `src/components/app-shell/shell-header.creation-scope.invariants.test.tsx`, “the factory a new session starts in > is the active factory in view for every create=1 link to the Board or the Sessions list”
  - With the bug back: `Counterexample: [{"opensFrom":"link","page":"board","choice":0,"factories":[{"canManage":true,"id":"00000000-0000-4000-8000-000000000001","isDefault":true,"name":"Factory 1","status":"active"},{"canManage":true,"id":"00…`

### 7a4e2558-1: Maintenance feedback banner touched the panel above it

- Fix: [`7a4e2558`](https://github.com/anantjain-xyz/wallie-dev/commit/7a4e2558d8206b9440b01dadea46afbf1f676d83) ([#332](https://github.com/anantjain-xyz/wallie-dev/pull/332))
- Invariant: For every way a maintenance run can end (finished, partly finished, refused, unreadable or offline) and every width from 320px, the feedback banner has at least 8px of compiled vertical margin or gap on each side that has a neighbour.
- Root cause: missing-layout-spacing
- Test: `src/features/settings/maintenance-panel.removed-code.invariants.test.tsx`, “maintenance feedback > stands at least 8px clear of everything above and below it, for every way a maintenance run can end and at every width”
  - With the bug back: `Counterexample: [() => new Response("not json"),320]`
- Note: The Advanced island was deleted; MaintenanceIsland in setup-usage-islands.tsx and the banner inside maintenance-panel.tsx succeed it. The gap is computed from the compiled stylesheet, since jsdom has no layout.

### 7cb0a2bb-1: Main fails its format check

- Fix: [`7cb0a2bb`](https://github.com/anantjain-xyz/wallie-dev/commit/7cb0a2bbccec27c52e8538692293365cc0d1fdf7) ([#205](https://github.com/anantjain-xyz/wallie-dev/pull/205))
- Invariant: For every tracked source file, prettier --check passes.
- Root cause: unformatted-commit
- Outcome: **no-test**
- Reason: A unit test cannot state this: the invariant is one formatter run over the whole tree, which would format several thousand files inside one test. That run already exists as pnpm format:check, part of check:fast, in the required lint-and-format job, and it is what reported the bug; ci-workflows.invariants.test.ts keeps every check:fast command in that job. The reflowed paragraph itself was later rewritten with the landing page.

### 821e34b0-1: Logo shows a white box in dark mode

- Fix: [`821e34b0`](https://github.com/anantjain-xyz/wallie-dev/commit/821e34b067654277c77d6d9cde328dad9e500afc) ([#226](https://github.com/anantjain-xyz/wallie-dev/pull/226))
- Invariant: The Wallie mark has no rectangular tile, no bitmap and only theme colours, and dark: utilities follow the app's own theme, not the system's.
- Root cause: asset-without-transparency
- Test: `src/components/shared/wallie-mark.invariants.test.tsx`, “the Wallie mark > has no tile behind it: no rectangle covers the canvas above or below the head, no bitmap is in it, and every colour in it follows the theme”
  - With the bug back: `Counterexample: [0,0,false]`
- Test: `src/components/shared/wallie-mark.invariants.test.tsx`, “dark: utilities > apply exactly to what is inside, or is, an element in the dark theme, whatever the system prefers”
  - With the bug back: `Counterexample: [["dark"]]`
- Note: The PNG logo was replaced by an inline drawing; the test guards that drawing and the dark: variant the fix added.

### 82ae8dd9-1: Settings outline linked to sections that were not on the page

- Fix: [`82ae8dd9`](https://github.com/anantjain-xyz/wallie-dev/commit/82ae8dd95b0ae8d5ccdbdcd809fde683336743d6) ([#902](https://github.com/anantjain-xyz/wallie-dev/pull/902))
- Invariant: For every combination of Settings sections that are shown, not offered or replaced by a load error, and every change between combinations, the outline links to exactly the sections present on the page, in page order.
- Root cause: static-list-out-of-sync
- Test: `src/features/settings/settings-outline.invariants.test.tsx`, “Settings outline > links to exactly the sections on the page, in page order, also after the sections change”
  - With the bug back: `Counterexample: [[{"profile":"shown","providerAccess":"shown","archivedBots":"shown","slack":"shown","connections":"shown","leave":"failed"}]]`

### 8707ce9b-3: A retry after a crash fails on the artifact version constraint

- Fix: [`8707ce9b`](https://github.com/anantjain-xyz/wallie-dev/commit/8707ce9b903468a1f757e86eec04b09b3b115d54) ([#408](https://github.com/anantjain-xyz/wallie-dev/pull/408))
- Invariant: For every retained artifact history of a stage or label, publishing succeeds with a version above both the session pointer and every retained version of that stage or label.
- Root cause: non-idempotent-retry
- Test: `supabase/tests/stage_publication_invariants.sql`, “publishing succeeds over any retained history, with a version above the session pointer and every version kept for that stage or label”
  - With the bug back: `(version,24,"pointer 0, highest retained 7: duplicate key value violates unique constraint ""session_artifacts_unique_version""") (version,40,"pointer 3, highest retained 4: duplicate key value violates unique constrain…`
- Note: A committed test covers the successor, publish_session_job_attempt_without_conversation; the proof is this cluster's own.

### 8707ce9b-4: The session is reviewable before its final markdown is stored, and losers push the branch

- Fix: [`8707ce9b`](https://github.com/anantjain-xyz/wallie-dev/commit/8707ce9b903468a1f757e86eec04b09b3b115d54) ([#408](https://github.com/anantjain-xyz/wallie-dev/pull/408))
- Invariant: Whenever a generation is canceled, archived or replaced before any database call or Git command of its checkpoint publication, up to and including the call that adopts it, that publication changes no remote ref except the run's own checkpoint ref, starts no pull request synchronization and leaves the session as the loss left it; when nothing interrupts it, the session opens for review with the markdown it was given and the shared branch is still untouched.
- Root cause: side-effect-before-claim
- Test: `src/lib/pipeline/checkpoint-publication.lost-claim.invariants.test.ts`, “checkpoint publication > never moves the shared branch, and starts no pull request or review for a generation canceled, archived or replaced before any step up to its adoption”
  - With the bug back: `Counterexample: [{"sharedBranchHead":null,"otherRefs":{},"artifactMarkdown":"!","maintained":false}] Got AssertionError: remote refs, canceled before step 13: expected { …(1) } to deeply equal {}`
- Note: openSessionPullRequest and publishArtifact's branch push were removed in 5ed4d0b8 (#562); the successor is checkpoint-publication.ts, which pushes a ref private to the run before the claim is decided and leaves the shared branch to the canonical pull request outbox after adoption. The entry's second half was not a bug on main: before #408 a plain insert stored the markdown before the session pointer moved, and a conflicting row made the retry fail (8707ce9b-3) instead of exposing stale text. Its successor, one transaction for artifact and pointer, is covered by supabase/tests/stage_publication_invariants.sql ('publishing stores the artifact, session pointer, review status and run result together, or changes nothing, whichever write fails').

### 8707ce9b-5: A losing generation deletes the published artifact

- Fix: [`8707ce9b`](https://github.com/anantjain-xyz/wallie-dev/commit/8707ce9b903468a1f757e86eec04b09b3b115d54) ([#408](https://github.com/anantjain-xyz/wallie-dev/pull/408))
- Invariant: After one worker publishes a job attempt's artifact, a late worker of the same attempt that publishes again with any nearby version, publishes under another run, fails, fails with a retry or is canceled leaves every stored artifact unchanged and the session pointing to the published one.
- Root cause: compensation-deletes-winner
- Test: `supabase/tests/artifact_retention_invariants.sql`, “a published artifact stays stored, unchanged and current however a late worker of the same attempt finishes”
  - With the bug back: `("publish after 0 rejections, settled f, version 0","0 of 1 artifacts are left") ("publish after 0 rejections, settled t, version 0","0 of 1 artifacts are left")`
- Note: c4f1053b (#541) removed the compensating delete with deleteUnpublishedArtifact; the publication function now refuses the losing worker in the same transaction.

### 8707ce9b-7: A crash after success leaves the job running forever

- Fix: [`8707ce9b`](https://github.com/anantjain-xyz/wallie-dev/commit/8707ce9b903468a1f757e86eec04b09b3b115d54) ([#408](https://github.com/anantjain-xyz/wallie-dev/pull/408))
- Invariant: For every set of claimed jobs, a stall sweep asks the database to complete exactly the jobs that no live worker reports and whose current attempt's own run succeeded, whatever their age, and to fail (requeue or end) exactly those that no live worker reports, whose current attempt has an active run or no run at all, is past its stall timeout and has no publication still within its deadline; it touches no other job.
- Root cause: orphaned-state-after-crash
- Test: `src/worker/stall-detector.invariants.test.ts`, “stall sweep > judges a claimed attempt only by its own run and timestamps, whatever runs other attempts left”
  - With the bug back: `Counterexample: [[{"workspace":0,"status":"started","attempt":1,"advertised":false,"pinned":null,"overdue":true,"margin":0,"run":{"status":"success","hasActivity":false,"hasSandbox":false,"publication":"none"},"history"…`
- Note: sweepRunningJobsWithTerminalRuns was replaced in c4f1053b (#541) by the attempt-scoped sweep, and a committed test already covers it; the two proofs are this cluster's own: one for claimed jobs whose run succeeded, one for claimed jobs without a run, which the sweep before #408 did not see either. A current run that ended in error or was canceled needs no sweep: every database function that ends a run that way settles its claimed job in the same transaction (all functions that update agent_runs were read).

### 88621eb0-1: Worker deploys kill running jobs

- Fix: [`88621eb0`](https://github.com/anantjain-xyz/wallie-dev/commit/88621eb0910b7b3a74481588b5f91ff3c9968136) ([#443](https://github.com/anantjain-xyz/wallie-dev/pull/443))
- Invariant: The start command of the worker image, run as it stands, makes the daemon the process that receives the image's stop signal, and that process ends only after the daemon has finished its running job.
- Root cause: signal-not-forwarded
- Test: `src/worker/container-stop.invariants.test.ts`, “stopping the worker container > signals the daemon itself, which finishes its running job before the container's process ends”
  - With the bug back: `AssertionError:`
- Outcome: **example**
- Reason: railway.json was deleted in 713e139ad (#564); docker/worker.Dockerfile holds the remaining start command. There is one image and one command, so there is no domain to generate over. The drain time is no longer in code: docs/deployment/worker-container.md tells the operator to pass --stop-timeout 2700.

### 8f0dc9f7-1: Browser bundle had no Supabase env

- Fix: [`8f0dc9f7`](https://github.com/anantjain-xyz/wallie-dev/commit/8f0dc9f73d3c92f5fdb27e7ec57cff7148e20669)
- Invariant: Every module loaded at runtime by a "use client" module (outside the dev gallery) touches process.env only as a literal process.env.NEXT*PUBLIC*\* or process.env.NODE_ENV property access.
- Root cause: env-not-inlined-in-client
- Test: `src/env/client-bundle.invariants.test.ts`, “environment variables in browser code > are read as a literal process.env.NAME that Next.js inlines, or not at all, in every module a client component loads”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: Static import graph over src: local imports, re-exports and literal dynamic imports; packages are not followed. An import that cannot be followed fails the test.

### 8f359e35-3: Run is marked successful before its artifact is durable

- Fix: [`8f359e35`](https://github.com/anantjain-xyz/wallie-dev/commit/8f359e359145d09402a8afd3cc0e3e0ddf22c94b) ([#176](https://github.com/anantjain-xyz/wallie-dev/pull/176))
- Invariant: Whichever write of a publication fails, the artifact, session pointer, review status and run result are either all stored or all unchanged.
- Root cause: success-recorded-before-commit
- Test: `supabase/tests/stage_publication_invariants.sql`, “publishing stores the artifact, session pointer, review status and run result together, or changes nothing, whichever write fails”
  - With the bug back: `(publish,false/false/2,"returned false with session in_progress, run success and 0 artifacts") (publish,false/false,"never published")`
- Note: A committed test covers the successor, which publishes in one transaction; the proof is this cluster's own.

### 93887585-1: Pipeline board shifted when loaded at 320px

- Fix: [`93887585`](https://github.com/anantjain-xyz/wallie-dev/commit/938875854ac3ebf6a03cb8e0229c843237ae1181) ([#628](https://github.com/anantjain-xyz/wallie-dev/pull/628))
- Invariant: For every set of lane statuses and every screen showing one stage at a time (narrower than 48rem or shorter than 32rem), nothing is shown above the first card of a lane and its spacing is the same on the loaded board as in the loading skeleton.
- Root cause: skeleton-layout-drift
- Test: `src/features/pipeline/layout.first-card.invariants.test.tsx`, “the first card of a stage > starts at the same height in its lane on the loaded board as in the loading skeleton, whatever the lane's status counts say, on every screen showing one stage”
  - With the bug back: `Counterexample: [[{"cards":[{"createdAt":"2026-07-17T00:00:00.000Z","currentStageId":"stage-0","id":"session-0-0","latestRunId":null,"latestRunStatus":null,"linearIssueId":null,"linearIssueUrl":null,"number":1,"phaseSta…`
- Note: 5d075f920 (#941) removed the reserved second line; fc8c37c43 (#1068) then hid the lane header on these screens, so the summary cannot shift the cards. Desktop lanes show the header and are outside this claim (see elsewhere).

### 940aef5d-1: Shell navigation pages unreachable at compact widths

- Fix: [`940aef5d`](https://github.com/anantjain-xyz/wallie-dev/commit/940aef5dd65f6b95c9f2be7431c2dd49e9c66e47) ([#619](https://github.com/anantjain-xyz/wallie-dev/pull/619))
- Invariant: At every viewport width and on every workspace page, each navigation destination and each page of the current destination is linked from a displayed list that is not a clipped single row, either in the rail or in the drawer whose button is displayed at that width; the reserved scroll padding equals the measured header height, and no box around the header controls has a fixed height.
- Root cause: content-clipped-at-narrow-width
- Test: `src/components/app-shell/shell-header.reachability.invariants.test.tsx`, “application shell on every screen width > links every workspace destination and every page of the current one from a visible list that is not a clipped row, in the rail or in the drawer a visible button opens”
  - With the bug back: `Counterexample: ["/w/acme",false,[320,280]]`
- Test: `src/components/app-shell/shell-header.reachability.invariants.test.tsx`, “application shell on every screen width > reserves exactly the header's height above scrolled content whenever the header is resized, and never fixes that height”
  - With the bug back: `Counterexample: ["/w/acme",[0.25],280]`
- Note: Real clipping needs a layout engine; the test evaluates the compiled stylesheet (display, flex direction, wrap, overflow, height) on the rendered shell instead.

### 95264ff1-1: Activity showed member UUIDs as actor names

- Fix: [`95264ff1`](https://github.com/anantjain-xyz/wallie-dev/commit/95264ff1d6759ba3fe266415cc93d0b4a1e10c73) ([#839](https://github.com/anantjain-xyz/wallie-dev/pull/839))
- Invariant: For every combination of session, stage and prompt-revision filters whose record has a name or none, no text, field value, label, title or placeholder of the Runs filters contains a UUID.
- Root cause: raw-id-as-label
- Test: `src/features/wallie/runs-list-filters.invariants.test.tsx`, “the Runs filters > never show an ID, whether or not the filtered session, stage and prompt revision still have a name”
  - With the bug back: `Counterexample: [{"id":"00000000-0000-1000-8000-000000000000","name":null},null,null]`
- Note: Activity was removed in ea37697b (#905); Runs replaced it. Requester names are covered by run-requester.invariants.test.tsx.

### 95264ff1-2: Activity lists were capped with no way to older rows

- Fix: [`95264ff1`](https://github.com/anantjain-xyz/wallie-dev/commit/95264ff1d6759ba3fe266415cc93d0b4a1e10c73) ([#839](https://github.com/anantjain-xyz/wallie-dev/pull/839))
- Invariant: For every run history (tied and sub-millisecond timestamps included), filter, factory scope and page size, following Older to the end lists each matching run once, newest first.
- Root cause: truncated-without-paging
- Test: `src/features/wallie/run-catalog.paging.invariants.test.ts`, “the Runs list > reaches every matching run exactly once, newest first, by following Older from any filter, factory scope and page size”
  - With the bug back: `Counterexample: [[{"created_at":"2026-11-14T19:01:10.123455+00:00","factory_id":"b1b2c3d4-0002-4000-8000-000000000001","model_provider":"codex","run_id":"b1b2c3d4-0003-4000-8000-000000000001","status":"success"},{"creat…`
- Note: Activity was removed in ea37697b (#905); the Runs catalog replaced its fixed-length list of runs. The list of sessions beside it went with the page.

### 95b3e4c1-1: Rejecting an artifact swapped the review Brief for the full artifact

- Fix: [`95b3e4c1`](https://github.com/anantjain-xyz/wallie-dev/commit/95b3e4c11b044870b8aa87c01a7230b2455a32ee) ([#866](https://github.com/anantjain-xyz/wallie-dev/pull/866))
- Invariant: For every answer to a rejection (accepted, refused, server error or lost) at any stage and version, the artifact element shown when Queue rerun was clicked stays on the page while the request is pending, and after every answer but an accepted one.
- Root cause: optimistic-update-unmounts-view
- Test: `src/features/sessions/detail/session-detail-page-client.rejection.invariants.test.tsx`, “the artifact under review > stays the same element on the page while a rejection is pending, and after any answer but an accepted one”
  - With the bug back: `Counterexample: ["accepted",0,1]`
- Note: The Brief tab was removed in 7ec98c3b (#1098); the artifact view under review is what is left of it.

### a183d38a-1: Pending checks counted as blocked in the summary pill

- Fix: [`a183d38a`](https://github.com/anantjain-xyz/wallie-dev/commit/a183d38aade4f67ed49d7c050c511a1d9d55a2f5) ([#159](https://github.com/anantjain-xyz/wallie-dev/pull/159))
- Invariant: For every combination of setup states, the Verify setup summary counts as passing exactly the rows shown as Done or Skipped, and any number it calls blocked is the number of rows shown as blocked.
- Root cause: count-disagrees-with-rows
- Test: `src/features/settings/verify-setup-section.invariants.test.tsx`, “Verify setup section > counts as passing exactly the checks shown as done or skipped, and as blocked only checks shown as blocked”
  - With the bug back: `Counterexample: [{"provider":"codex","credentials":false,"github":true,"profile":false,"repositorySetup":"pr_open","pipeline":true,"linear":"saved","agent":"configured","sandbox":"error","check":"none"}]`

### a3063915-1: Duplicate enqueue surfaced a unique violation

- Fix: [`a3063915`](https://github.com/anantjain-xyz/wallie-dev/commit/a3063915480b93d6895917826154231775ab8eb0) ([#59](https://github.com/anantjain-xyz/wallie-dev/pull/59))
- Invariant: For 2 to 4 callers that enqueue the same session at once, after a canceled or failed job, and whether the first commits or rolls back, every caller that commits gets the same single active job and its single queued run.
- Root cause: bounded-poll-for-concurrent-write
- Test: `supabase/tests/session_enqueue_race_invariants.sql`, “however many callers enqueue one session at once, each that commits gets the same single active job and its single queued run”
  - With the bug back: `("(2,commit,canceled)",2,"ERROR: duplicate key value violates unique constraint ""agent_jobs_active_dedupe_key_idx""",,"[""3492cc45-a6c1-4b22-b266-e63858598695""]","[""b309293f-b169-4afa-aa86-9bf95d52cbf4""]") ("(2,comm…`

### a31e3188-1: Linear routing headings in Settings were inverted (h3 inside an h4 group)

- Fix: [`a31e3188`](https://github.com/anantjain-xyz/wallie-dev/commit/a31e318890a1972bfe369cb9ad07982fc69b93f1) ([#1197](https://github.com/anantjain-xyz/wallie-dev/pull/1197))
- Invariant: For every Linear routing, saved or missing key and viewer role, each heading in the Linear settings section has the level of its place: h2 for the section, h3 for a group in it and h4 for a part of a group.
- Root cause: heading-order-inverted
- Test: `src/features/settings/linear-configuration-section.invariants.test.tsx`, “Linear configuration section > gives every heading the level of its place: section, then group, then part of a group”
  - With the bug back: `Counterexample: [{"canManage":false,"isLoadingSecrets":false,"routing":{"landStageSlug":null,"reworkStageSlug":"build","statusMappings":{"backlog":[],"todo":[],"in_progress":[],"in_review":[],"rework":[],"merging":[],"d…`

### ada91ccb-1: Slack events did their work before the acknowledgement

- Fix: [`ada91ccb`](https://github.com/anantjain-xyz/wallie-dev/commit/ada91ccbe41065103beb20d9153b25ddea0da7a3) ([#14](https://github.com/anantjain-xyz/wallie-dev/pull/14))
- Invariant: The Slack events route answers within 3 seconds and as soon as the event is stored, however long the database, Slack or later work takes.
- Root cause: work-before-ack
- Test: `src/app/api/slack/events/route.ack.invariants.test.ts`, “Slack event acknowledgement > reaches Slack within 3 seconds and as soon as the event is stored, however long the database, Slack and any later work take”
  - With the bug back: `Counterexample: [{"channel":"CTEST01","text":"!","ts":"1783900010.000001","user":"UREQUESTER","type":"app_mention","thread_ts":undefined},0,2700]`
- Note: The original Slack integration was removed in a265929a2 (#67); the test guards the events route added in a7936509c (#808).

### ada91ccb-2: Stale Slack buttons gave a dead or generic error

- Fix: [`ada91ccb`](https://github.com/anantjain-xyz/wallie-dev/commit/ada91ccbe41065103beb20d9153b25ddea0da7a3) ([#14](https://github.com/anantjain-xyz/wallie-dev/pull/14))
- Invariant: A person whose clarification answer was not taken, because the review moved on or access was denied, is told so in the modal.
- Root cause: stale-action-not-reported
- Test: `src/app/api/slack/interactions/route.invariants.test.ts`, “Slack clarification answers > tell the person in the modal to open Wallie whenever the answer was not taken because the review moved on or access was denied”
  - With the bug back: `Counterexample: ["!","stale"]`
- Note: The original Slack actions were removed in a265929a2 (#67); the test guards the clarification answers of the route added in a7936509c (#808). “Slack approvals” in the same file states the rule for its Approve button.

### ae4acf3a-2: Optional Linear setup is reported as a missing requirement

- Fix: [`ae4acf3a`](https://github.com/anantjain-xyz/wallie-dev/commit/ae4acf3a68701fa8c656a1e96077f6c2b4d1bdf1) ([#416](https://github.com/anantjain-xyz/wallie-dev/pull/416))
- Invariant: For every setup state in which Linear has no key and was skipped, the Linear row is labelled optional, reads as skipped in a neutral tone in the onboarding checks and as skipped in the Settings checks, no other onboarding row differs from what it shows with Linear connected, and no agent requirement mentions Linear.
- Root cause: optional-shown-as-required
- Test: `src/features/onboarding/setup-check-rows.invariants.test.tsx`, “Linear in the setup checks > never warns about or waits for a Linear that was skipped, in the setup checks and the agent requirements”
  - With the bug back: `Counterexample: [{"agentConfig":{"agent_model":"gpt-5.6-sol","agent_provider":"codex"},"canManage":true,"currentMember":{"id":"member-1","role":"owner"},"github":{"installation":null,"missingAppKeys":[],"missingWebhookK…`
- Test: `src/features/onboarding/setup-check-rows.invariants.test.tsx`, “Linear in the setup checks > never warns in the Settings checks about a Linear that was skipped”
  - With the bug back: `Counterexample: [{"agentConfig":{"agent_model":"gpt-5.6-sol","agent_provider":"codex"},"canManage":true,"currentMember":{"id":"member-1","role":"owner"},"github":{"installation":null,"missingAppKeys":[],"missingWebhookK…`
- Note: fad7b389 (#872) removed the setup overview (setupHealthItems); the setup check table and the Settings readiness table succeed it.

### bdb3cc2f-1: Dev-only login gated on NODE_ENV

- Fix: [`bdb3cc2f`](https://github.com/anantjain-xyz/wallie-dev/commit/bdb3cc2f0a03fc534c843682309202f394a3d19c) ([#49](https://github.com/anantjain-xyz/wallie-dev/pull/49))
- Invariant: For every combination of NODE_ENV with a supported, empty or missing VERCEL_ENV and WALLIE_DEPLOY_ENV, the deployment environment is the explicit setting, else the one Vercel reports, and NODE_ENV decides only when neither is set.
- Root cause: env-detection-by-node-env
- Test: `src/env/deploy.removed-code.invariants.test.ts`, “deployment environment > is the explicit setting, else what the platform reports, whatever NODE_ENV says, and is read from NODE_ENV only off the platform”
  - With the bug back: `AssertionError: {"VERCEL_ENV":"production"}: expected 'development' to be 'production' // Object.is equality`
- Note: c3e53b0f (#298) removed the password form and isLocalDev; getDeploymentEnvironment in the same file is the successor every dev-only page uses.

### bdb3cc2f-2: Rejection tests failing because the mock lacked a table

- Fix: [`bdb3cc2f`](https://github.com/anantjain-xyz/wallie-dev/commit/bdb3cc2f0a03fc534c843682309202f394a3d19c) ([#49](https://github.com/anantjain-xyz/wallie-dev/pull/49))
- Root cause: stale-test-mock
- Outcome: **no-test**
- Reason: The defect was only in the hand-written rejection mock of processor.test.ts, which lacked a table added by a pull request merged in parallel; no product code was wrong. 954f14507 (#542) removed buildRejectionMock when rejection moved into the reject_session_stage database function, whose committed tests (review_decision_invariants.sql) run against the real schema, so a table cannot be missing from them. The required test check on main now stops such a break.

### bf495cd9-1: Two migrations shared one version and production migration failed

- Fix: [`bf495cd9`](https://github.com/anantjain-xyz/wallie-dev/commit/bf495cd904135056497e816f4a7a7007dba96a23) ([#1134](https://github.com/anantjain-xyz/wallie-dev/pull/1134))
- Invariant: For every set of migration files, the hygiene check reports exactly the files that share a version prefix, and the repository's own migrations have none.
- Root cause: duplicate-identifier
- Test: `src/lib/verification/migration-hygiene.invariants.test.ts`, “migration version prefixes > are reported as duplicated for exactly the files that share one, in any set of migration files”
  - With the bug back: `Counterexample: [["20260101000000_a.sql","20260101000000_second_file.sql"],false]`
- Note: The renamed file was squashed into the baseline; the committed test of the check that now guards every new migration covers the class.

### c41838bb-1: Repository env suggestions shown as missing secrets

- Fix: [`c41838bb`](https://github.com/anantjain-xyz/wallie-dev/commit/c41838bbf08b7f978915af70d64cb2feee1e76c7) ([#96](https://github.com/anantjain-xyz/wallie-dev/pull/96))
- Root cause: misclassified-suggestion
- Outcome: **no-test**
- Reason: The Public and Missing labels were removed in 03504b208 (#105), and the onboarding rows that offered each suggested name as a secret in c4568d1cf (#1264). Suggestions are now only an editable list in repository-profile-editor.tsx, and the secrets form of Settings starts empty and is given no suggestions.

### c41838bb-2: Success and warning badges rendered neutral

- Fix: [`c41838bb`](https://github.com/anantjain-xyz/wallie-dev/commit/c41838bbf08b7f978915af70d64cb2feee1e76c7) ([#96](https://github.com/anantjain-xyz/wallie-dev/pull/96))
- Invariant: In both themes, every status badge has the text color and background of the tone it claims, and success, warning, danger, neutral and in-progress differ from each other in both.
- Root cause: tone-lost-in-badge-class-map
- Test: `src/components/ui/status.tones.invariants.test.tsx`, “status badge tones > give any two of success, warning, danger, neutral and in-progress a different text color and background in the light theme”
  - With the bug back: `AssertionError: approved and not_started: color: expected '#54534e' not to be '#54534e' // Object.is equality`
- Note: 864994ac (#255) replaced the onboarding Badge with the shared Status component. Neutral and subdued share colors at HEAD by design and are treated as one look, as are attention and progress.

### c4568d1c-1: Onboarding collected repository environment variables that no run ever read

- Fix: [`c4568d1c`](https://github.com/anantjain-xyz/wallie-dev/commit/c4568d1cf70579473e52f5554d4312cba5f98d61) ([#1264](https://github.com/anantjain-xyz/wallie-dev/pull/1264))
- Invariant: For every set of saved workspace secrets with project names or names Wallie withholds, each project-named secret reaches the run's commands with its exact value, each withheld name is listed as reserved and its value not passed, and no other workspace's secret is passed.
- Root cause: collected-but-unused
- Test: `src/lib/pipeline/run-environment.invariants.test.ts`, “workspace secrets in a run > each reach the run's commands with their exact value, or are reported as withheld”
  - With the bug back: `Counterexample: [[{"key":"DATABASE_URL","value":"it's \"quoted\" $HOME 'id'"}],[],[]]`
- Note: The fix hid the unused form; 58459e44 (#1275) then made runs receive the saved values, which is the behavior tested here.

### c502dbfd-1: Worker deployment ignored changes to modules it runs

- Fix: [`c502dbfd`](https://github.com/anantjain-xyz/wallie-dev/commit/c502dbfd943d9ffb0642c9637cfc51b183fa487c) ([#556](https://github.com/anantjain-xyz/wallie-dev/pull/556))
- Invariant: The worker image is built from every repository module its command loads.
- Root cause: incomplete-allowlist
- Test: `src/worker/image-contents.invariants.test.ts`, “the worker image > is built from every repository module its command loads, so a change to any of them changes the image”
  - With the bug back: `AssertionError: expected [ 'src/lib/app-url.ts', …(201) ] to deeply equal []`
- Note: railway.json was removed in 713e139ad (#564) and Cloudflare keeps its watch paths in its dashboard; the test guards the build context of the self-hosted worker image, the source list left in the repository.

### c94c84ef-1: Sessions empty state told members to resume a setup they cannot manage

- Fix: [`c94c84ef`](https://github.com/anantjain-xyz/wallie-dev/commit/c94c84ef5ee918aacac7e5b0658640c39c0ff74f) ([#1236](https://github.com/anantjain-xyz/wallie-dev/pull/1236))
- Invariant: For every onboarding status, a missing onboarding row included, and every member role, active or not, the empty board, the empty sessions list and the header offer the same setup action: none once setup is completed, "Resume setup" to active owners and admins, "View setup" to everyone else.
- Root cause: ui-action-ignores-viewer-capability
- Test: `src/features/sessions/components/sessions-zero-state.invariants.test.tsx`, “the setup action of a workspace without sessions > is the same on the board, in the sessions list and in the header, and only owners and admins resume setup, while setup is in_progress”
  - With the bug back: `AssertionError: {"id":"member-1","is_active":false,"kind":"human","role":"owner"}: expected { board: [ 'Resume setup' ], …(2) } to deeply equal { board: [ 'View setup' ], …(2) }`
- Note: The entry says no action is offered without an onboarding row; at HEAD the loaders read a missing row as setup not started, so the action is offered.

### ca5eb529-2: A terminal PR whose head repository was deleted still reported a head SHA as verified

- Fix: [`ca5eb529`](https://github.com/anantjain-xyz/wallie-dev/commit/ca5eb529b654bdc55c115a46b49f8d9f1daffd48) ([#700](https://github.com/anantjain-xyz/wallie-dev/pull/700))
- Invariant: For every state and head repository a get or body update can answer with, the pull request is accepted with a head commit exactly when its head repository is still the configured one, with a null head commit when the repository of a finished one is deleted, and refused otherwise.
- Root cause: unverified-identity-trusted
- Test: `src/lib/pipeline/canonical-pr-api.identity.invariants.test.ts`, “canonical pull request identity > an accepted pull request carries a head commit exactly when its head repository is still the configured one”
  - With the bug back: `AssertionError: get deleted closed: expected { number: 5, …(6) } to deeply equal ObjectContaining{…}`

### d3b8a8be-1: Inline Linear feedback does not fill its row

- Fix: [`d3b8a8be`](https://github.com/anantjain-xyz/wallie-dev/commit/d3b8a8bee1c37bf0d568a0993ff471617ba2cf15) ([#172](https://github.com/anantjain-xyz/wallie-dev/pull/172))
- Root cause: redundant-layout-change
- Outcome: **not-a-bug**
- Reason: The feedback box already had w-full inside the same flex column (items-end), so adding self-stretch changed nothing: measured in Chromium at 900px with and without it for four text lengths. 9779d92e (#174) reverted the class a minute later and HEAD has only w-full again.

### dc9311d8-1: Session titles were cut to one line and numbers misaligned

- Fix: [`dc9311d8`](https://github.com/anantjain-xyz/wallie-dev/commit/dc9311d844e193b1291d28d23d357a26b0ebfbd4) ([#347](https://github.com/anantjain-xyz/wallie-dev/pull/347))
- Invariant: For every listed session and every width of the sessions table above 53rem, the title link wraps, is clamped and boxed at no fewer than two lines, and is baseline-aligned with its session number.
- Root cause: over-truncation
- Test: `src/features/sessions/list/session-row-actions.title-lines.invariants.test.tsx`, “the title of a session in the wide sessions table > wraps onto at least two lines and shares its first baseline with the session number at every table width above 53rem”
  - With the bug back: `Counterexample: [{"archivedAt":null,"createdAt":"2026-12-01T10:00:00.000Z","currentArtifactVersion":1,"currentStageId":"stage","currentStageName":"0","currentStagePosition":1,"currentStageSlug":"build","id":"session","l…`
- Note: At 53rem and below HEAD deliberately uses compact rows with a one-line title and no separate number, so the claim covers the wide table. jsdom has no layout: the test evaluates the compiled stylesheet, not painted lines.

### de72c359-3: Sidebar Search and Create buttons did nothing

- Fix: [`de72c359`](https://github.com/anantjain-xyz/wallie-dev/commit/de72c35942274aa8d891ce615ab54287640dbf5a)
- Invariant: Every shipped &lt;button> and &lt;Button> element has a handler, submits a form, opens or closes an overlay, or is always disabled.
- Root cause: control-without-handler
- Test: `src/components/ui/button-actions.invariants.test.ts`, “buttons > all do something: every &lt;button> and &lt;Button> outside the /dev galleries has a click handler, submits a form, opens or closes an overlay, or is always disabled”
  - With the bug back: `AssertionError: expected [ …(2) ] to deeply equal []`

### de91d057-2: Progress row is shown above older messages

- Fix: [`de91d057`](https://github.com/anantjain-xyz/wallie-dev/commit/de91d057884d517781efe2a94ddd120e862f9402) ([#173](https://github.com/anantjain-xyz/wallie-dev/pull/173))
- Invariant: For every mix of messages, progress lines and tool calls split over a first page and an earlier page, the transcript shows its lines in recorded sequence order, so no progress line stands above an earlier message.
- Root cause: live-status-detached-from-order
- Test: `src/features/wallie/run-transcript-live.lines.invariants.test.tsx`, “run transcript lines > stand in the order they were recorded, so no progress line is above an earlier message”
  - With the bug back: `Counterexample: [{"activities":[{"kind":"text","text":"a"},{"kind":"progress","text":"A"}],"older":0}]`

### de94f57a-4: Claude Code always stopped after one turn regardless of the workspace setting

- Fix: [`de94f57a`](https://github.com/anantjain-xyz/wallie-dev/commit/de94f57a62116af9bc91e778456c626299a3755e) ([#558](https://github.com/anantjain-xyz/wallie-dev/pull/558))
- Invariant: For every model, effort, resume id and approved MCP set, the Claude Code command line holds only the flags in the test's supported list, which has no --max-turns, so no launch limits the agent's turns.
- Root cause: hard-coded-limit
- Test: `src/lib/agent-runner/claude-code.invariants.test.ts`, “the Claude Code command line > has only supported flags, bypasses permission prompts, resumes by id and carries the API key”
  - With the bug back: `Counterexample: [{},{"continueSessionId":undefined,"prompt":"","servers":0}]`
- Note: The maxTurns option was removed by 0d33b058 (#1131); the committed command-line test covers its successor, the fixed argument list, and fails when a turn limit is added back.

### dfe28aa0-3: Settings anchor rail captures vertical scroll on mobile

- Fix: [`dfe28aa0`](https://github.com/anantjain-xyz/wallie-dev/commit/dfe28aa059275bd26b84b12601f59d38bf35cb92) ([#157](https://github.com/anantjain-xyz/wallie-dev/pull/157))
- Invariant: Below 1024px the Settings section list has no sideways scroller and is not sticky, open or closed.
- Root cause: nested-scroll-conflict
- Test: `src/features/settings/settings-frame.scroll.invariants.test.tsx`, “scrolling in Settings > has no sideways scroller or sticky bar in its section list on screens narrower than 1024px, with the list open or closed”
  - With the bug back: `Counterexample: [false,320,320]`

### e18ae465-1: Landing mockups show stages and URLs that do not exist

- Fix: [`e18ae465`](https://github.com/anantjain-xyz/wallie-dev/commit/e18ae46569ec1a3ab17d88ada0d08f89567ab177) ([#230](https://github.com/anantjain-xyz/wallie-dev/pull/230))
- Invariant: Every Wallie address in the app's source strings names wallie.dev or www.wallie.dev, and the landing page's sample factory has exactly the stages new workspaces are seeded with, in order.
- Root cause: marketing-copy-drifts-from-product
- Test: `src/components/landing/landing-page.mockups.invariants.test.tsx`, “Wallie addresses in the interface > name wallie.dev or www.wallie.dev, never another subdomain, in every string and text of the app's source”
  - With the bug back: `AssertionError: expected [ { …(2) } ] to deeply equal []`
- Test: `src/components/landing/scenario.invariants.test.tsx`, “default stage names in product copy > are the seeded stages in the sample factory and in any list of stages in the landing page”
  - With the bug back: `AssertionError: expected [ 'product', 'engineering' ] to deeply equal [ 'plan', 'build' ]`
- Note: c210c161 (#895) deleted product-mockups.tsx; the stage half is proven with the committed scenario.invariants.test.tsx.

### e2cec773-1: Done issues never reached the monitor stage

- Fix: [`e2cec773`](https://github.com/anantjain-xyz/wallie-dev/commit/e2cec773eb32422a1555bc233dd34607cd802e6e) ([#101](https://github.com/anantjain-xyz/wallie-dev/pull/101))
- Invariant: For every routing config, Done and Merging go to the landing stage when there is one, and Rework to the rework stage.
- Root cause: null-default-disables-feature
- Test: `src/lib/linear-routing/contracts.invariants.test.ts`, “Linear statuses that have a stage > go to it: Done and Merging to the landing stage and Rework to the rework stage, and without a landing stage Done archives and Merging waits”
  - With the bug back: `Counterexample: [{"landStageSlug":"a","reworkStageSlug":"a","statusMappings":{"backlog":["Aaa"],"todo":["Aaa Aaa"],"in_progress":["Aab"],"in_review":["Aac"],"rework":["Aad"],"merging":["Aae"],"done":["Aaa Aab"],"cancele…`
- Note: The monitor stage was removed in 5c28bcaa4 (#158); the landing stage has the same role in the same function. Its default is null on purpose, because the pipeline of a new workspace has no landing stage.

### e3005de6-1: Slack Enterprise Grid events without team_id dropped

- Fix: [`e3005de6`](https://github.com/anantjain-xyz/wallie-dev/commit/e3005de6e1a000d30a56c9de5bddf2c20ec4baf0)
- Invariant: A Slack clarification answer belongs to the team named by any of Slack's three team fields, and to none when none is set.
- Root cause: input-variant-not-handled
- Test: `src/app/api/slack/interactions/route.invariants.test.ts`, “Slack clarification answers > belong to the workspace's team whichever of Slack's three team fields names it, and to no team when none does”
  - With the bug back: `Counterexample: ["TA0",{"installed":"named","payload":undefined,"view":"named"},undefined]`
- Note: The original mention parser was removed in a265929a2 (#67); the test guards the current Slack interaction parser.

### e3005de6-3: Re-mention of a rejected issue silently dropped

- Fix: [`e3005de6`](https://github.com/anantjain-xyz/wallie-dev/commit/e3005de6e1a000d30a56c9de5bddf2c20ec4baf0)
- Invariant: Moving a Linear issue to Todo or In Progress again leaves its rejected session with exactly one job, while its budget lasts.
- Root cause: silent-noop-on-existing-state
- Test: `supabase/tests/linear_restart_invariants.sql`, “moving a Linear issue to Todo or In Progress again leaves its rejected session with one job for its stage, however the last attempt ended, while its budget lasts”
  - With the bug back: `("(error,none,Todo,1)",observed,0,t) ("(error,none,Todo,2)",observed,0,t)`
- Note: The Slack mention that restarted issues was removed in a265929a2 (#67); the test guards the Linear status transition that restarts them now.

### e3a2e0d8-2: Worker is not redeployed when Cursor auth code changes

- Fix: [`e3a2e0d8`](https://github.com/anantjain-xyz/wallie-dev/commit/e3a2e0d822d86ec82b4100776a9ade7f06dc9e18) ([#386](https://github.com/anantjain-xyz/wallie-dev/pull/386))
- Invariant: The worker image is built from every repository module its command loads.
- Root cause: deploy-watch-list-incomplete
- Test: `src/worker/image-contents.invariants.test.ts`, “the worker image > is built from every repository module its command loads, so a change to any of them changes the image”
  - With the bug back: `AssertionError: expected [ …(3) ] to deeply equal []`
- Note: railway.json was removed in 713e139ad (#564); the test guards the build context of the self-hosted worker image, the source list left in the repository.

### e8bc8140-1: Invalid Overview filters dropped the factory

- Fix: [`e8bc8140`](https://github.com/anantjain-xyz/wallie-dev/commit/e8bc8140eb70020d346b7e0af192f1ce94720f43) ([#812](https://github.com/anantjain-xyz/wallie-dev/pull/812))
- Invariant: With any invalid Analytics filter, the picker, the filter form and every repair link keep the factory the request names.
- Root cause: state-lost-on-recovery
- Test: `src/app/w/[workspaceSlug]/(app)/analytics/page.recovery.invariants.test.tsx`, “Analytics with an invalid reporting filter > keeps the factory the request names in its picker, its form and every link that repairs the filters”
  - With the bug back: `Counterexample: [[{"canManage":true,"id":"00000000-0000-1000-8000-000000000000","isDefault":true,"name":"Factory 0","status":"active"},{"canManage":true,"id":"00000000-0000-1000-8000-000000000001","isDefault":false,"nam…`
- Note: Overview was folded into Analytics in a2034958 (#876); the test guards the Analytics page.

### e8e74a4c-1: useEffectEvent callback listed as an effect dependency

- Fix: [`e8e74a4c`](https://github.com/anantjain-xyz/wallie-dev/commit/e8e74a4c9458999512a8061b0a0f8403d70aeb2e) ([#4](https://github.com/anantjain-xyz/wallie-dev/pull/4))
- Invariant: For every named useEffectEvent result in src (outside the dev gallery), its identifier appears in no dependency array of any hook call in the function that declares it.
- Root cause: unstable-effect-dependency
- Test: `src/lib/verification/react-effects.invariants.test.ts`, “effect events > never appear in a dependency array of any hook, in every module that uses useEffectEvent”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: The faulty array was on main in 8d45eff1a; #3 had already shortened it and #4 removed the events. The dropdown component no longer exists.

### e9e5312d-1: Commit count error in a shallow clone is read as no commits

- Fix: [`e9e5312d`](https://github.com/anantjain-xyz/wallie-dev/commit/e9e5312db9d33cfde0cc243ef35297c5b7556b0a) ([#182](https://github.com/anantjain-xyz/wallie-dev/pull/182))
- Invariant: For a checkout with a new, staged or committed change, no single failing git call of the source checkpoint capture makes it report the checkout as unchanged: the capture yields a bundle or fails.
- Root cause: failure-read-as-empty
- Test: `src/lib/pipeline/source-checkpoint.comparison.invariants.test.ts`, “source checkpoint of a changed checkout > is never reported as unchanged, whichever git command fails and on whichever call”
  - With the bug back: `Counterexample: ["staged",436]`
- Note: pull-request.ts and its commit count were removed by 5ed4d0b8 (#562); the checkpoint capture now decides whether a stage changed the code.

### e9e5312d-2: Retried work is attached to a closed or merged PR

- Fix: [`e9e5312d`](https://github.com/anantjain-xyz/wallie-dev/commit/e9e5312db9d33cfde0cc243ef35297c5b7556b0a) ([#182](https://github.com/anantjain-xyz/wallie-dev/pull/182))
- Invariant: For every paginated listing in which each pull request of the branch still names its head repository, find() returns the only one from the configured repository, null when there is none, and throws pr_multiple_matches when there are several; a branch pull request whose head repository is deleted or renamed makes it throw instead.
- Root cause: first-of-many-picked
- Test: `src/lib/pipeline/canonical-pr-api.identity.invariants.test.ts`, “canonical pull request identity > find returns the branch's only pull request and refuses to choose between two, in any listing”
  - With the bug back: `Counterexample: [[[{"number":2,"branch":"wallie/session-7","head":"own","state":"open"},{"number":1,"branch":"wallie/session-7","head":"own","state":"open"}]]]`

### e9e5312d-4: No-commits outcome is silent

- Fix: [`e9e5312d`](https://github.com/anantjain-xyz/wallie-dev/commit/e9e5312db9d33cfde0cc243ef35297c5b7556b0a) ([#182](https://github.com/anantjain-xyz/wallie-dev/pull/182))
- Invariant: Wherever a pull request synchronization stops before any pull request is found (claim, operation, epoch, claim check, repository, GitHub lookup or git promotion), the drain counts it as failed, logs it once with the operation id when that is known, records an error code for a known operation, and never logs or records the error's credentials.
- Root cause: silent-failure
- Test: `src/lib/pipeline/canonical-pr-publisher.failures.invariants.test.ts`, “pull request synchronization that opened nothing > is counted and logged once with its operation, and never with the error's credentials, wherever it stopped”
  - With the bug back: `Counterexample: ["rejects","ghp_aAaa0AAa00aA0a00A0Aaa00AAaa0aAA0a0Aa"]`
- Note: pull-request.ts and its no_commits outcome were removed by 5ed4d0b8 (#562); the canonical pull request drain now decides whether a stage gets a pull request.

### ecfc2e61-1: Landing mockups contained focusable fake buttons

- Fix: [`ecfc2e61`](https://github.com/anantjain-xyz/wallie-dev/commit/ecfc2e61174bb63f1c76a34c3287cffc0d6e67ca) ([#265](https://github.com/anantjain-xyz/wallie-dev/pull/265))
- Invariant: In every state of the landing tour, no keyboard-focusable control sits in a decorative, inert or pointer-events-none subtree, every link leads to a section of the page, a page the app serves or an https address, and every unpressed button changes what the page shows.
- Root cause: decoration-built-from-real-controls
- Test: `src/components/landing/landing-page.mockups.invariants.test.tsx`, “the landing page's example artwork > holds no keyboard stop that is decorative or ignores the pointer, and every button and link does something, in every state of the tour”
  - With the bug back: `Counterexample: [[]]`
- Note: product-mockups.tsx was deleted by c210c161; the scenario-driven landing that replaced it must obey the same rule.

### f777cfce-1: Raw enum values are shown as status labels

- Fix: [`f777cfce`](https://github.com/anantjain-xyz/wallie-dev/commit/f777cfce269f19e4e56b5af4aaeefa1d3bb2bb4f) ([#160](https://github.com/anantjain-xyz/wallie-dev/pull/160))
- Invariant: For every status value, session phase and agent_run_status enum value, compact or not, the text the shared Status component shows, unless its caller passes a label of its own, is words in sentence case without underscores.
- Root cause: raw-enum-in-ui
- Test: `src/components/ui/status.labels.invariants.test.tsx`, “status labels > are words in sentence case, never a stored value, for every status, session phase and run status, compact: true”
  - With the bug back: `AssertionError: status awaiting_review: expected 'awaiting_review' to match /^[A-Z][a-z]*(?: [a-z]+)*$/`
- Note: src/lib/labels.ts was deleted in c935221e; the typed STATUS_DEFINITIONS map of components/ui/status.tsx succeeds it.

### f789017e-2: Sandbox change made before the runtime panel subscribed was lost

- Fix: [`f789017e`](https://github.com/anantjain-xyz/wallie-dev/commit/f789017e6d17e9ff1ee4fa1675b7bab9bd94db51) ([#871](https://github.com/anantjain-xyz/wallie-dev/pull/871))
- Invariant: For every sequence of settings changes in two workspaces, the Verify setup island shows each change of its own workspace exactly once and in order, whether the change was dispatched before the island first rendered or after its effects ran. (A change between the two is still lost; see elsewhere.)
- Root cause: event-lost-before-subscribe
- Test: `src/features/settings/islands/setup-usage-islands.invariants.test.tsx`, “Verify setup island > shows every settings change of its workspace once and in order, made before or after it mounted”
  - With the bug back: `Counterexample: [[{"do":"change","side":"a"},{"do":"mount","side":"a"},{"do":"mount","side":"b"}]]`
- Note: 97823440 (#939) removed the sandbox-only event; settings-island-events.ts replays the general settings changes instead.

### f789017e-3: Settings sandbox event was applied to a different workspace

- Fix: [`f789017e`](https://github.com/anantjain-xyz/wallie-dev/commit/f789017e6d17e9ff1ee4fa1675b7bab9bd94db51) ([#871](https://github.com/anantjain-xyz/wallie-dev/pull/871))
- Invariant: For every sequence of settings changes in two workspaces whose islands share one document, neither Verify setup island ever shows a change made for the other workspace.
- Root cause: missing-tenant-scope
- Test: `src/features/settings/islands/setup-usage-islands.invariants.test.tsx`, “Verify setup island > never shows a settings change of another workspace in the same document”
  - With the bug back: `Counterexample: [[{"do":"mount","side":"a"},{"do":"change","side":"b"},{"do":"mount","side":"a"},{"do":"mount","side":"b"}]]`
- Note: The sandbox event was removed by 97823440 (#939); its successor, the settings data event, carries the workspace id.

### f789017e-5: A failed automations lookup took down the connectors settings section

- Fix: [`f789017e`](https://github.com/anantjain-xyz/wallie-dev/commit/f789017e6d17e9ff1ee4fa1675b7bab9bd94db51) ([#871](https://github.com/anantjain-xyz/wallie-dev/pull/871))
- Invariant: The Factories and Integrations pages of Workspace still show their own controls when the factory lookup fails, whatever the failure.
- Root cause: unhandled-loader-rejection
- Test: `src/features/settings/workspace-area-page.invariants.test.tsx`, “a Workspace page whose factory lookup fails > factories still shows its own controls, whatever the failure”
  - With the bug back: `Counterexample: [new Error("down"),"00000000-0000-1000-8000-000000000000",false]`
- Test: `src/features/settings/workspace-area-page.invariants.test.tsx`, “a Workspace page whose factory lookup fails > integrations still shows its own controls, whatever the failure”
  - With the bug back: `Counterexample: [new Error("down"),undefined,false]`
- Note: The page of the fix was deleted in 80202eb1 (#1207); the test guards the Workspace pages that make the same optional lookup.

### f789017e-7: Provider-credentials check linked to the wrong settings section

- Fix: [`f789017e`](https://github.com/anantjain-xyz/wallie-dev/commit/f789017e6d17e9ff1ee4fa1675b7bab9bd94db51) ([#871](https://github.com/anantjain-xyz/wallie-dev/pull/871))
- Invariant: For an owner or admin and every combination of setup states and agent provider, each readiness row that needs action or failed links only to the section that fixes that check, the sandbox check (run from the box above) and all other rows link nowhere, and the viewer's agent credentials are linked to Settings provider access for the configured provider.
- Root cause: link-to-wrong-owner
- Test: `src/features/settings/verify-setup-section.invariants.test.tsx`, “Verify setup section > links every check that needs work to the section that fixes it, if it has one, and agent credentials to provider access”
  - With the bug back: `Counterexample: [{"provider":"codex","credentials":false,"github":true,"profile":true,"repositorySetup":"pr_open","pipeline":true,"linear":"saved","agent":"configured","sandbox":"error","check":"none"}]`

### f8232234-1: Build failed when Google Fonts was unreachable

- Fix: [`f8232234`](https://github.com/anantjain-xyz/wallie-dev/commit/f8232234fabfbd8c12d0c06ccae17cfd8dc07c69) ([#44](https://github.com/anantjain-xyz/wallie-dev/pull/44))
- Root cause: build-depends-on-network
- Outcome: **no-test**
- Reason: Builds need Google Fonts again on purpose: 0485e87b0 (#250) brought next/font/google back, and docs/deployment/web-container.md says the build needs network access for font downloads.

### f8232234-2: Sandbox-less runner crashed the stage runner

- Fix: [`f8232234`](https://github.com/anantjain-xyz/wallie-dev/commit/f8232234fabfbd8c12d0c06ccae17cfd8dc07c69) ([#44](https://github.com/anantjain-xyz/wallie-dev/pull/44))
- Root cause: unconditional-dereference
- Outcome: **no-test**
- Reason: The only runner that worked without a sandbox was removed in 4a006f114 (#95). All five current runners declare requiresSandbox: true, so the wrong case cannot occur. Nothing reads that flag any more.
