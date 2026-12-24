# Bug-fix invariants: Pipeline, agent runners, sandboxes and evidence

How to read this: [README](README.md).

### 01bd65a4-1: Agents were never told the validation command length limit

- Fix: [`01bd65a4`](https://github.com/anantjain-xyz/wallie-dev/commit/01bd65a4be1f124560db6645869e435e5d5aa956) ([#1185](https://github.com/anantjain-xyz/wallie-dev/pull/1185))
- Invariant: The plan instructions state the largest number of commands, command length, command timeout, browser check timeout and number of browser interactions that the plan schema accepts.
- Root cause: undocumented-limit-in-prompt
- Test: `src/lib/validation-evidence/plan.invariants.test.ts`, “the validation plan instructions > state the largest command length that the plan schema accepts”
  - With the bug back: `Counterexample: ["00000000-0000-1000-8000-000000000000",undefined,0,1]`

### 01bd65a4-2: Manual Retry did not tell the agent why the last attempt failed

- Fix: [`01bd65a4`](https://github.com/anantjain-xyz/wallie-dev/commit/01bd65a4be1f124560db6645869e435e5d5aa956) ([#1185](https://github.com/anantjain-xyz/wallie-dev/pull/1185))
- Invariant: For every job history, the prompt of a manual Retry quotes the error of the stage's immediately preceding job when that job failed with one, shortened, once and only inside an untrusted block; for any other history or trigger no earlier error appears.
- Root cause: missing-context-on-retry
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the stage prompt > of a manual Retry quotes the preceding failed job's error only as untrusted data, and no other trigger sees it”
  - With the bug back: `Counterexample: ["manual_retry",[{"error":"earlier failure: aaa","minutesBefore":1,"status":"error"}]]`
- Test: `src/lib/pipeline/retry-failure.invariants.test.ts`, “the failure a manual Retry is told about > is the error of the job right before it on the same stage, shortened, and nothing when that job did not fail with one”
  - With the bug back: `Counterexample: [[{"last_error":"!","minutes":-1,"session_id":"sess-1","stage_id":"stage-build","status":"error"}]]`

### 036bc144-1: Agent runs load MCP servers and agent configuration from the repository or sandbox machine

- Fix: [`036bc144`](https://github.com/anantjain-xyz/wallie-dev/commit/036bc144165460430c8eec2c75c0b6a00abef5aa) ([#666](https://github.com/anantjain-xyz/wallie-dev/pull/666))
- Invariant: An MCP server declared on the machine or in the checkout is never active in a run: Codex stops before loading a credential when a config file is in the checkout, a parent directory or /etc/codex, and always has plugins and skill-installed tools off; Cursor does not start when an mcp.json in the checkout or a parent directory declares anything, and otherwise uses only its run directory; OpenCode does not start when managed configuration exists and reads no global, project or inherited one.
- Root cause: untrusted-repo-config-loaded
- Test: `src/lib/agent-runner/codex.invariants.test.ts`, “the Codex command line > turns off plugins and tools installed by skills for every configuration”
  - With the bug back: `Counterexample: [{"effort":undefined,"kind":"personal","late":false,"model":"a","servers":0,"type":"platform_api_key"}]`
- Test: `src/lib/agent-runner/codex.invariants.test.ts`, “Codex configuration found on the machine > in the checkout, any parent directory or /etc/codex stops the run before a credential is loaded”
  - With the bug back: `Counterexample: [{"file":"config.toml","where":0},[],"file"]`
- Test: `src/lib/agent-runner/cursor.invariants.test.ts`, “Cursor MCP configuration found on the machine > keeps Cursor from starting when it declares anything, and a started Cursor reads only the run directory”
  - With the bug back: `AssertionError: expected { file: { …(3) }, read: [] } to deeply equal { file: { …(3) }, read: undefined }`
- Test: `src/lib/agent-runner/opencode-mcp-config.invariants.test.ts`, “OpenCode MCP configuration found on the machine > either is not read by the started OpenCode or, when managed, keeps it from starting”
  - With the bug back: `AssertionError: expected { place: 'project', read: true } to deeply equal { place: 'project', read: false }`

### 04081a4b-1: Agent-written screenshot proof keys rendered as trusted instructions

- Fix: [`04081a4b`](https://github.com/anantjain-xyz/wallie-dev/commit/04081a4b4046e89e162055132fa724471855563e) ([#1155](https://github.com/anantjain-xyz/wallie-dev/pull/1155))
- Invariant: For every version-1 plan carried into an automatic CI repair, no command, command key, report key or report path of that plan appears in the rendered prompt outside an untrusted-data envelope.
- Root cause: untrusted-data-in-trusted-prompt
- Test: `src/lib/pipeline/processor-carried-plan.invariants.test.ts`, “the prompt of an automatic CI repair > shows text of the failed version's validation plan only inside untrusted data”
  - With the bug back: `Counterexample: [[{"command":"aaaaaaaaaaaa","key":"aaaaaaaaaaaa","reports":[{"key":"aaaaaaaaaaaa","kind":"screenshot","path":"aaaaaaaaaaaa","required":false}],"timeoutSeconds":1}]]`

### 04a0d1c4-1: Codex events not parsed

- Fix: [`04a0d1c4`](https://github.com/anantjain-xyz/wallie-dev/commit/04a0d1c40f098e5f0fa8ac75c8e639f7110306ff) ([#126](https://github.com/anantjain-xyz/wallie-dev/pull/126))
- Invariant: The Codex runner yields every non-empty agent message and every usage record in stream order, whatever other event types surround them.
- Root cause: event-type-not-handled
- Test: `src/lib/agent-runner/codex.invariants.test.ts`, “the Codex event stream > yields every agent message and usage record in order, whatever other event types surround them”
  - With the bug back: `Counterexample: [[{"message":"aa","wire":{"item":{"id":"item-1","text":"aa","type":"agent_message"},"type":"item.completed"}}],{"cuts":[],"finalNewline":false},"platform_api_key"]`

### 04a0d1c4-2: Runners used a fixed /vercel/sandbox path

- Fix: [`04a0d1c4`](https://github.com/anantjain-xyz/wallie-dev/commit/04a0d1c40f098e5f0fa8ac75c8e639f7110306ff) ([#126](https://github.com/anantjain-xyz/wallie-dev/pull/126))
- Invariant: Every agent CLI is started in the sandbox's own checkout, and no argument or environment value it gets, and no file its runner writes, is an absolute path outside that checkout and the run directory, wherever the checkout is.
- Root cause: hardcoded-path
- Test: `src/lib/agent-runner/runner-launch.invariants.test.ts`, “the launch of an agent CLI > keeps claude-code inside the sandbox's own checkout and run directory, wherever the checkout is”
  - With the bug back: `Counterexample: ["/mnt/a",false]`
- Test: `src/lib/agent-runner/runner-launch.invariants.test.ts`, “the launch of an agent CLI > keeps codex with platform_api_key inside the sandbox's own checkout and run directory, wherever the checkout is”
  - With the bug back: `Counterexample: ["/home/user/wallie/repo",false]`
- Test: `src/lib/agent-runner/runner-launch.invariants.test.ts`, “the launch of an agent CLI > keeps codex with chatgpt_auth_json inside the sandbox's own checkout and run directory, wherever the checkout is”
  - With the bug back: `Counterexample: ["/mnt/a",false]`

### 04a0d1c4-3: CODEX_HOME missing for API-key runs

- Fix: [`04a0d1c4`](https://github.com/anantjain-xyz/wallie-dev/commit/04a0d1c40f098e5f0fa8ac75c8e639f7110306ff) ([#126](https://github.com/anantjain-xyz/wallie-dev/pull/126))
- Invariant: The Codex CLI starts only after its CODEX_HOME directory was created, for every kind of run and credential.
- Root cause: setup-skipped-on-branch
- Test: `src/lib/agent-runner/codex.invariants.test.ts`, “the Codex command line > starts only after CODEX_HOME was created: personal run, platform_api_key loaded late”
  - With the bug back: `AssertionError: expected [ Array(1) ] to include '/tmp/wallie-codex-53e105b1-5a09-41e7-…'`
- Test: `src/lib/agent-runner/codex.invariants.test.ts`, “the Codex command line > starts only after CODEX_HOME was created: personal run, platform_api_key known up front”
  - With the bug back: `AssertionError: expected [ Array(1) ] to include '/tmp/wallie-codex-7f39a3d8-d8a0-41ae-…'`

### 04a0d1c4-4: Fake sandbox hid unscripted commands

- Fix: [`04a0d1c4`](https://github.com/anantjain-xyz/wallie-dev/commit/04a0d1c40f098e5f0fa8ac75c8e639f7110306ff) ([#126](https://github.com/anantjain-xyz/wallie-dev/pull/126))
- Invariant: A command that the local fake session sandbox has no script for ends with the same exit code, stdout and stderr as the same process run directly, for output short enough to arrive in one piece and commands that do not read the environment.
- Root cause: false-success
- Test: `src/lib/sandbox/fake.invariants.test.ts`, “a command the local fake sandbox has no script for > ends with the exit code, stdout and stderr of the same process run directly, for short output”
  - With the bug back: `Counterexample: [{"args":["%s"," "],"cmd":"printf"}]`

### 0566fa3e-1: Creating or attaching a sign-in sandbox could hang forever

- Fix: [`0566fa3e`](https://github.com/anantjain-xyz/wallie-dev/commit/0566fa3e77cc862b12bdcde38185abaa0601ea8d) ([#1268](https://github.com/anantjain-xyz/wallie-dev/pull/1268))
- Invariant: Creating a detached sandbox settles within 90 seconds and reattaching to one within 30 seconds; a sandbox that arrives after a refused create is stopped, and one that arrives after a refused reattach is only closed.
- Root cause: missing-deadline
- Test: `src/lib/sandbox/index.invariants.test.ts`, “a detached sandbox > is delivered within 90 seconds or refused then, and is stopped if it arrives later”
  - With the bug back: `Counterexample: ["vercel",90001]`
- Test: `src/lib/sandbox/index.invariants.test.ts`, “a detached sandbox > is reattached within 30 seconds or refused then, and is only closed if it arrives later”
  - With the bug back: `Counterexample: ["vercel",30001]`

### 0566fa3e-2: Deleting a sign-in flow lost the only record of a sandbox that failed to stop

- Fix: [`0566fa3e`](https://github.com/anantjain-xyz/wallie-dev/commit/0566fa3e77cc862b12bdcde38185abaa0601ea8d) ([#1268](https://github.com/anantjain-xyz/wallie-dev/pull/1268))
- Invariant: For every flow with a stored workspace, provider and connection revision, and every stop outcome (confirmed, already gone, failed, no usable connection), after delete either the provider confirmed the stop and the row is gone, or a row naming the sandbox remains without its auth cache.
- Root cause: cleanup-record-deleted-before-cleanup
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the sandbox of a device sign-in flow > is confirmed stopped or still named by a stored row without its auth cache after delete”
  - With the bug back: `Counterexample: [{"alreadyGone":false,"connection":"connected","provider":"vercel","status":"starting","stopFails":true}]`

### 0663efba-1: Transient 5xx while waiting failed a healthy Vercel command

- Fix: [`0663efba`](https://github.com/anantjain-xyz/wallie-dev/commit/0663efbad479f52ff27a3bbe6b697a426a786444) ([#604](https://github.com/anantjain-xyz/wallie-dev/pull/604))
- Invariant: For every finite run of 5xx wait failures, a Vercel command started with exec() returns its real exit code once a wait succeeds, and the first failure that is not 5xx rejects without another wait.
- Root cause: transient-error-treated-as-terminal
- Test: `src/lib/sandbox/vercel.invariants.test.ts`, “Vercel command wait > returns the exit code after any run of 5xx wait failures and rejects on the first other failure”
  - With the bug back: `Counterexample: [[500],{"exitCode":0}]`

### 0663efba-2: Vercel command wait ignored cancellation and could reject unhandled

- Fix: [`0663efba`](https://github.com/anantjain-xyz/wallie-dev/commit/0663efbad479f52ff27a3bbe6b697a426a786444) ([#604](https://github.com/anantjain-xyz/wallie-dev/pull/604))
- Invariant: For every point at which a running Vercel exec() command is aborted (after output, after gateway failures, during a retry pause), its log stream and exit code settle with the abort reason without waiting on a timer, and no rejection is left unhandled.
- Root cause: abort-signal-not-propagated
- Test: `src/lib/sandbox/vercel.invariants.test.ts`, “Vercel command wait > settles logs and exit code at once and leaves no unhandled rejection, wherever a running command is aborted”
  - With the bug back: `Counterexample: [[],false,"run cancelled"]`

### 06722b25-4: Missing GitHub context left the run active

- Fix: [`06722b25`](https://github.com/anantjain-xyz/wallie-dev/commit/06722b25265a062746f000674acecca379a74449) ([#122](https://github.com/anantjain-xyz/wallie-dev/pull/122))
- Invariant: For every single step an otherwise undisturbed attempt takes after its run started, and every way its GitHub context can be missing, a failure there still ends the run and takes the session out of the generating state.
- Root cause: cleanup-skipped-on-error
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “a started run that hits an error > always ends the run and takes the session out of generating, whichever step fails”
  - With the bug back: `AssertionError: expected [ 'archived repository', …(3) ] to deeply equal []`

### 06722b25-5: Database errors lost their message

- Fix: [`06722b25`](https://github.com/anantjain-xyz/wallie-dev/commit/06722b25265a062746f000674acecca379a74449) ([#122](https://github.com/anantjain-xyz/wallie-dev/pull/122))
- Invariant: For every step after a run started and every value with a plain-text message that it throws, Error instance or not, the failure reported for that step contains the message, except for the four steps that report fixed words (delivery policy, workspace secrets, source capture, delivery preparation); preparing an approval or follow-up reports the message in the same way.
- Root cause: error-shape-not-handled
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the reported failure > contains the message of whatever a step threw, Error instance or not, unless that step has a fixed report”
  - With the bug back: `Counterexample: [{"message":"aaa","value":{"message":"aaa"}},{"index":13,"name":"select agent_runs"}]`
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the reported failure > contains the message of whatever preparing the next run threw (approval)”
  - With the bug back: `Counterexample: [{"message":"aaa","value":{"message":"aaa"}}]`
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the reported failure > contains the message of whatever preparing the next run threw (follow-up)”
  - With the bug back: `Counterexample: [{"message":"aaa","value":{"message":"aaa"}}]`

### 0826c783-1: Validation plans were rejected for the sum of their timeouts

- Fix: [`0826c783`](https://github.com/anantjain-xyz/wallie-dev/commit/0826c7830fdb0a2befc1c17b20955ab214d45334) ([#1033](https://github.com/anantjain-xyz/wallie-dev/pull/1033))
- Invariant: For every plan without browser checks, commands that finish in time all run whatever their declared timeouts add up to; each command runs for at most the smaller of its timeout and the time left in the window, a launch that never answers is awaited for at most that time plus one I/O allowance, and running out of the window ends the attempt as insufficient_runway.
- Root cause: declared-cap-treated-as-estimate
- Test: `src/lib/validation-evidence/capture.invariants.test.ts`, “the time a validation command gets > is the smaller of its declared timeout and the time left in the window, and only running out ends the attempt”
  - With the bug back: `Counterexample: [[{"launchDelayMs":10,"runMs":505,"timeoutSeconds":86400},{"launchDelayMs":0,"runMs":5,"timeoutSeconds":86400}],1000]`
- Test: `src/lib/validation-evidence/service.invariants.test.ts`, “validateCheckpoint in an attempt with a handoff deadline > runs every command of a plan that finishes in time, whatever its declared timeouts add up to”
  - With the bug back: `Counterexample: [[1],52000]`
- Note: Also covered by: src/lib/validation-evidence/service.invariants.test.ts :: validateCheckpoint in an attempt with a handoff deadline > runs every command of a plan that finishes in time, whatever its declared timeouts add up to

### 0a1dd24e-1: The validation harness leaked GIT_NO_REPLACE_OBJECTS into repository commands

- Fix: [`0a1dd24e`](https://github.com/anantjain-xyz/wallie-dev/commit/0a1dd24ed86c5716c7d1c6b67f72cd6d26f8fa8c) ([#1060](https://github.com/anantjain-xyz/wallie-dev/pull/1060))
- Invariant: For every sandbox environment, optional workspace-secret file and handoff setting, a validation command sees the sandbox's own variables, the workspace secrets and WALLIE_EVIDENCE_DIR, and no variable that the harness set for its own probes.
- Root cause: harness-env-leaks-to-user-command
- Test: `src/lib/validation-evidence/capture.invariants.test.ts`, “the processes of a validation command > see the sandbox's own variables, the workspace secrets and the evidence directory, and nothing else from the harness”
  - With the bug back: `Counterexample: [{},null,false,false]`

### 0a1dd24e-2: A passing command with a long log was recorded as an error

- Fix: [`0a1dd24e`](https://github.com/anantjain-xyz/wallie-dev/commit/0a1dd24ed86c5716c7d1c6b67f72cd6d26f8fa8c) ([#1060](https://github.com/anantjain-xyz/wallie-dev/pull/1060))
- Invariant: For every exit code, output size and stream, and required report of a command that ends before its timeout and leaves the checkout unchanged, the recorded status follows from the exit code and the required report and is the same whether or not the log was truncated.
- Root cause: diagnostic-limit-changes-verdict
- Test: `src/lib/validation-evidence/capture.invariants.test.ts`, “the verdict on a validation command > depends on its exit code and required report, never on how much it printed”
  - With the bug back: `Counterexample: [[{"exitCode":0,"output":[{"bytes":262144,"stream":"stdout"}],"report":false,"requiresReport":false}],false]`

### 0c6842dd-2: Checkpoint publication failures discarded their cause

- Fix: [`0c6842dd`](https://github.com/anantjain-xyz/wallie-dev/commit/0c6842dd9d5bf4076c8448e21dde4e0dc284bbe7) ([#607](https://github.com/anantjain-xyz/wallie-dev/pull/607))
- Invariant: For every step that can fail a checkpoint publication drain, whether it rejects, returns an error or loses its response (a push that landed is verified instead, so it does not fail), exactly one "retry scheduled" entry is logged; it names that step's operation and contains no credential from the error.
- Root cause: swallowed-exception
- Test: `src/lib/pipeline/checkpoint-publication.invariants.test.ts`, “checkpoint publication > logs each failed publication once, naming the operation that failed and none of the error's credentials, at every step that can fail it”
  - With the bug back: `Counterexample: [new Error(" https://x-access-token:ghp_0123456789abcdefghijABCDEFGHIJ012345@github.com/acme/app.git"),"lost"]`

### 0e5f5afe-1: Runs that fail before agent output show no reason

- Fix: [`0e5f5afe`](https://github.com/anantjain-xyz/wallie-dev/commit/0e5f5afe90408897bb765cd3638eec4484248fd7) ([#194](https://github.com/anantjain-xyz/wallie-dev/pull/194))
- Invariant: For every single step an otherwise undisturbed attempt takes after its run started, and every way its GitHub context can be missing, an attempt that fails there leaves an error entry with the failure reason in run history.
- Root cause: error-not-surfaced
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “a started run that hits an error > always leaves an error with the reason in run history when the attempt fails, whichever step fails”
  - With the bug back: `AssertionError: expected [ '13 select agent_runs', …(36) ] to deeply equal []`

### 133a1387-1: Cursor tool calls appear as 'Tool_use' with empty payloads

- Fix: [`133a1387`](https://github.com/anantjain-xyz/wallie-dev/commit/133a138702ca140c0c4dbabe3770017ea760763b) ([#388](https://github.com/anantjain-xyz/wallie-dev/pull/388))
- Invariant: A Cursor tool call nested under a &lt;name>ToolCall key is reported with that name and its arguments.
- Root cause: nested-payload-not-parsed
- Test: `src/lib/agent-runner/cursor.invariants.test.ts`, “a Cursor tool call > nested under a &lt;name>ToolCall key is reported with that name and its arguments”
  - With the bug back: `Counterexample: [["aa"],{},{},undefined,false]`
- Note: The fix also relabelled 'Tool_use' as 'Tool use' in activity-summary.ts. That part has no test: since 453565121 (#647) previewMessage() returns 'Using a tool' or a named action before it reaches the label, so no run row shows it.

### 133a1387-2: Secrets can land in Cursor run history

- Fix: [`133a1387`](https://github.com/anantjain-xyz/wallie-dev/commit/133a138702ca140c0c4dbabe3770017ea760763b) ([#388](https://github.com/anantjain-xyz/wallie-dev/pull/388))
- Invariant: No secret of 4 or more characters known to a Cursor run, the GitHub installation token included, that Cursor echoes in its text, results, tool arguments, tool results or stderr is in the run's events, reported failure or stored history, not even cut short by a length limit.
- Root cause: secret-not-redacted
- Test: `src/lib/agent-runner/cursor.invariants.test.ts`, “a secret echoed by Cursor > is in no event parsed from its assistant text, not even cut short by a length limit”
  - With the bug back: `Counterexample: [["AAAAAAAAAAAAAAAAAAAA"],3900,"aa"]`
- Test: `src/lib/agent-runner/cursor.invariants.test.ts`, “a secret echoed by Cursor > is in no event parsed from its many tool arguments, not even cut short by a length limit”
  - With the bug back: `Counterexample: [["AAAAAAAAAAAAAAAAAAAA"],0,"aa"]`
- Test: `src/lib/agent-runner/cursor.invariants.test.ts`, “a secret echoed by Cursor > is in no event parsed from its plain output, not even cut short by a length limit”
  - With the bug back: `Counterexample: [["AAAAAAAAAAAAAAAAAAAA"],0,"aa"]`
- Test: `src/lib/agent-runner/cursor.invariants.test.ts`, “a secret echoed by Cursor > is in no event parsed from its result summary, not even cut short by a length limit”
  - With the bug back: `Counterexample: [["AAAAAAAAAAAAAAAAAAAA"],440,"aa"]`
- Test: `src/lib/agent-runner/cursor.invariants.test.ts`, “a secret echoed by Cursor > is in no event parsed from its tool output, not even cut short by a length limit”
  - With the bug back: `Counterexample: [["AAAAAAAAAAAAAAAAAAAA"],440,"aa"]`
- Test: `src/lib/agent-runner/cursor.invariants.test.ts`, “a secret echoed by Cursor > on stderr is not in the reported failure, wherever the length limit falls”
  - With the bug back: `AssertionError: expected { before: 476, leaked: true } to deeply equal { before: 476, leaked: false }`
- Test: `src/lib/pipeline/processor-agent-runners.invariants.test.ts`, “a Cursor run > stores the GitHub installation token nowhere, wherever Cursor echoes it”
  - With the bug back: `Counterexample: ["AAAAAAAAAAAAAAAAAAAA",(text) => [finished(text)],470]`

### 13cdf35b-1: Redaction took seconds on adversarial agent output

- Fix: [`13cdf35b`](https://github.com/anantjain-xyz/wallie-dev/commit/13cdf35bbe161e8a2dfb87fa84df44b2b78cbc33) ([#1150](https://github.com/anantjain-xyz/wallie-dev/pull/1150))
- Invariant: Redaction CPU time stays within a linear budget however any recognized fragment is repeated.
- Root cause: superlinear-regex
- Test: `src/lib/agent-runner/redact-sensitive-text.invariants.test.ts`, “redaction cost > stays within a linear budget however any fragment is repeated”
  - With the bug back: `AssertionError: expected 1696.955 to be less than 1000`
- Note: The same-output half is covered by the existing differential test against test/support/legacy-run-redaction.ts.

### 16a06cc8-1: Working-tree capture inherits exit codes and output from shell startup files

- Fix: [`16a06cc8`](https://github.com/anantjain-xyz/wallie-dev/commit/16a06cc8101d21a59f78cddcee92fc02ef8e88ce) ([#986](https://github.com/anantjain-xyz/wallie-dev/pull/986))
- Invariant: For every content of ~/.bash_profile, ~/.bashrc, ~/.bash_logout and the ambient BASH_ENV file, a working-tree capture ends with the same result, commit or refusal, as with empty files.
- Root cause: ambient-shell-profile-dependency
- Test: `src/lib/pipeline/source-checkpoint.invariants.test.ts`, “shell startup files > bash startup and logout files of the sandbox image change neither the outcome nor the output of a capture”
  - With the bug back: `Counterexample: ["bundle","echo vref; exit 1\n",""]`

### 1dc1e5fd-1: ChatGPT sign-in runs in Wallie's own sandbox account

- Fix: [`1dc1e5fd`](https://github.com/anantjain-xyz/wallie-dev/commit/1dc1e5fdd7b639d270138e8190cae02034f2be5e) ([#186](https://github.com/anantjain-xyz/wallie-dev/pull/186))
- Invariant: For every workspace, provider and sequence of start, poll and cancel, each sandbox call uses an account of the requested workspace, and without an enabled connected provider no sandbox is created.
- Root cause: ambient-credential-fallback
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the sandbox account device sign-in uses > is the requesting workspace's for every start, poll and cancel, never the deployment's”
  - With the bug back: `AssertionError: expected [ { …(3) }, { …(3) }, { …(3) }, …(27) ] to deeply equal []`
- Test: `src/app/auth/codex/route.invariants.test.ts`, “starting ChatGPT sign-in for a workspace > only ever uses that workspace's accounts, and no sandbox at all when none is connected”
  - With the bug back: `AssertionError: expected [ { foreign: [ …(2) ], …(2) }, …(566) ] to deeply equal []`
- Note: Enumerated: two workspaces, each provider or none, and every sequence of up to three polls and cancels; the route adds every default, enabled set and connected, errored or missing connection. The rule that the route requires access to the requested workspace is not part of this invariant; it is covered by the example tests of the two routes. Also proven by: src/app/auth/codex/route.invariants.test.ts :: starting ChatGPT sign-in for a workspace > only ever uses that workspace's accounts, and no sandbox at all when none is connected

### 21de1508-2: Agent credentials were authorized before slow sandbox setup

- Fix: [`21de1508`](https://github.com/anantjain-xyz/wallie-dev/commit/21de1508bb29a6a95a30d135e246c6fc547e945c) ([#534](https://github.com/anantjain-xyz/wallie-dev/pull/534))
- Invariant: A creator's credential withdrawn at any step before the runner delivers it never reaches the sandbox, for Claude Code, Codex, Cursor, OpenCode and Pi runs.
- Root cause: check-then-act-race
- Test: `src/lib/pipeline/processor-agent-runners.invariants.test.ts`, “a creator's credential > withdrawn at any step before its delivery never reaches the sandbox of a claude-code run (platform_api_key)”
  - With the bug back: `AssertionError: expected [ 'sandbox exec mkdir', …(1) ] to deeply equal []`
- Test: `src/lib/pipeline/processor-agent-runners.invariants.test.ts`, “a creator's credential > withdrawn at any step before its delivery never reaches the sandbox of a cursor run (platform_api_key)”
  - With the bug back: `AssertionError: expected [ 'sandbox exec mkdir', …(1) ] to deeply equal []`
- Test: `src/lib/pipeline/processor-agent-runners.invariants.test.ts`, “a creator's credential > withdrawn at any step before its delivery never reaches the sandbox of a codex run (platform_api_key)”
  - With the bug back: `AssertionError: expected [ 'sandbox exec mkdir', …(2) ] to deeply equal []`
- Test: `src/lib/pipeline/processor-agent-runners.invariants.test.ts`, “a creator's credential > withdrawn at any step before its delivery never reaches the sandbox of a codex run (chatgpt_auth_json)”
  - With the bug back: `AssertionError: expected [ 'sandbox exec mkdir', …(2) ] to deeply equal []`
- Test: `src/lib/pipeline/processor-agent-runners.invariants.test.ts`, “a creator's credential > withdrawn at any step before its delivery never reaches the sandbox of a opencode run (platform_api_key)”
  - With the bug back: `AssertionError: expected [ 'sandbox exec mkdir', …(2) ] to deeply equal []`

### 2e379914-1: Output of fast commands was lost

- Fix: [`2e379914`](https://github.com/anantjain-xyz/wallie-dev/commit/2e3799147d4c1c206b2b6996570b25686ebb2ce5) ([#117](https://github.com/anantjain-xyz/wallie-dev/pull/117))
- Invariant: For every sequence of output chunks and exit code, output() on the Vercel, E2B, Daytona and fake adapters returns everything the command wrote whether it is called before, during or after the command's exit. For every agent CLI, the capability probe reports each version command's trimmed output (generated below its 500-character limit) even when the log stream has nothing left.
- Root cause: late-subscription-loses-events
- Test: `src/lib/sandbox/provider-contract.invariants.test.ts`, “sandbox provider adapters > returns everything a vercel command wrote from output(), whenever the caller asks for it”
  - With the bug back: `Counterexample: [[],[{"data":" ","stream":"stdout"}],1,0]`
- Test: `src/lib/sandbox-capabilities/probe.invariants.test.ts`, “probeSandboxCapabilities output > reports what each version command printed, for every agent, although every command ends before its live log stream is read”
  - With the bug back: `Counterexample: [{"agentCli":"!","git":"!","node":"!","packageManager":"!"},"stdout",false,"claude-code"]`

### 2e83c3e8-1: Agent progress narration published as the artifact

- Fix: [`2e83c3e8`](https://github.com/anantjain-xyz/wallie-dev/commit/2e83c3e815a4ad7fb2289887e3fa19bc786982d3) ([#614](https://github.com/anantjain-xyz/wallie-dev/pull/614))
- Invariant: For every event stream, the published artifact is exactly the last non-blank final output of a completed turn when the run succeeds, and no artifact is published otherwise.
- Root cause: fallback-publishes-unverified-data
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the agent's output > is published only as the deliverable the agent declared, and never when it declared none”
  - With the bug back: `Counterexample: [[{"finalOutput":undefined,"summary":"","taskComplete":true,"type":"completion"},{"text":"aaa","type":"text"}]]`

### 2e83c3e8-2: Codex failure reported as a completed task

- Fix: [`2e83c3e8`](https://github.com/anantjain-xyz/wallie-dev/commit/2e83c3e815a4ad7fb2289887e3fa19bc786982d3) ([#614](https://github.com/anantjain-xyz/wallie-dev/pull/614))
- Invariant: A Codex run whose stream reports no error event is a completed task only with exit code 0, no turn.failed and a non-blank final deliverable; otherwise it ends in an error.
- Root cause: failure-reported-as-success
- Test: `src/lib/agent-runner/codex.invariants.test.ts`, “the Codex event stream > is a completed task only with exit code 0, no failed turn and a final deliverable”
  - With the bug back: `Counterexample: [[],{"error":{"message":"aa"},"type":"turn.failed"},[],0,"aa",[{"cuts":[],"finalNewline":false},"platform_api_key"]]`
- Note: The invariant leaves out bare error events: Codex also prints them for connection drops that it retries, see elsewhere.

### 2e83c3e8-3: Cursor error or missing result treated as success

- Fix: [`2e83c3e8`](https://github.com/anantjain-xyz/wallie-dev/commit/2e83c3e815a4ad7fb2289887e3fa19bc786982d3) ([#614](https://github.com/anantjain-xyz/wallie-dev/pull/614))
- Invariant: A Cursor run is a completed task only with exit code 0 and a result that carries no error flag or failure subtype.
- Root cause: failure-reported-as-success
- Test: `src/lib/agent-runner/cursor.invariants.test.ts`, “the Cursor event stream > is a completed task only with exit code 0 and a result that carries no error flag or failure subtype”
  - With the bug back: `Counterexample: [[],[{"failed":true,"output":"aa","wire":{"is_error":undefined,"result":"aa","subtype":"error","type":"result"}}],0,{"cuts":[],"finalNewline":false}]`

### 2e83c3e8-4: Incomplete completion threw before later events were stored

- Fix: [`2e83c3e8`](https://github.com/anantjain-xyz/wallie-dev/commit/2e83c3e815a4ad7fb2289887e3fa19bc786982d3) ([#614](https://github.com/anantjain-xyz/wallie-dev/pull/614))
- Invariant: For every stream of text, progress, tool, usage, completion and error events, the events up to its end or its first error event are recorded in order, whether or not the run fails.
- Root cause: early-exit-loses-remaining-events
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the agent's output > is recorded in order up to the end of the stream or its first error, whether or not the run fails”
  - With the bug back: `Counterexample: [[{"finalOutput":"# Plan\n\naaa","summary":"","taskComplete":false,"type":"completion"},{"finalOutput":"# Plan\n\naaa","summary":"","taskComplete":false,"type":"completion"}]]`

### 2f9e0d55-3: Best-effort follow-ups failed without a log

- Fix: [`2f9e0d55`](https://github.com/anantjain-xyz/wallie-dev/commit/2f9e0d555b8392220abd5067e38babb524dc9fb1) ([#1172](https://github.com/anantjain-xyz/wallie-dev/pull/1172))
- Invariant: For each of these follow-ups, any thrown or returned error is logged once without its credentials and leaves the counted result unchanged: the canonical pull request drain and plan auto-approval after a recovered adoption, the claim release after a failed publication, plan auto-approval after a synchronized pull request or released review hold, and the canonical pull request drain after a workflow join.
- Root cause: silent-best-effort-failure
- Test: `src/lib/pipeline/checkpoint-publication.invariants.test.ts`, “checkpoint publication > logs each failed follow-up of a recovered adoption once and still reports the adoption”
  - With the bug back: `Counterexample: [new Error(" https://x-access-token:ghp_0123456789abcdefghijABCDEFGHIJ012345@github.com/acme/app.git"),undefined,"rejection"]`
- Test: `src/lib/pipeline/checkpoint-publication.invariants.test.ts`, “checkpoint publication > logs a claim release that fails after a failed publication, whether it rejects or returns an error”
  - With the bug back: `Counterexample: ["rejection",new Error(" https://x-access-token:ghp_0123456789abcdefghijABCDEFGHIJ012345@github.com/acme/app.git")]`
- Test: `src/lib/pipeline/canonical-pr-publisher.invariants.test.ts`, “canonical pull request publication > logs every failed plan auto-approval after a synchronized pull request, without its credentials, and still counts the synchronization”
  - With the bug back: `Counterexample: ["error result","Error",""]`
- Test: `src/lib/pipeline/review-ready-hold.invariants.test.ts`, “review-ready hold reconciliation > logs every failed plan auto-approval after a released hold, without its credentials, and still counts the release”
  - With the bug back: `Counterexample: [[{"release":"repair","approval":"rejection","shape":"Error","text":""},{"release":"settlement","approval":"rejection","shape":"Error","text":""}]]`
- Test: `src/lib/factory-workflows/join-worker-runtime.invariants.test.ts`, “canonical pull request sync after a workflow join > logs whatever the drain throws once, without its credentials, and never fails the join”
  - With the bug back: `Counterexample: [{"error":{"message":" Authorization: Bearer ghp_0123456789abcdefghijABCDEFGHIJ012345","code":"XX000"}},false]`

### 323899aa-1: A failed installation read was reported as no GitHub installation

- Fix: [`323899aa`](https://github.com/anantjain-xyz/wallie-dev/commit/323899aa7fad6cfe707d7ef9e5c98a643cd9b2cb) ([#1148](https://github.com/anantjain-xyz/wallie-dev/pull/1148))
- Invariant: For every database error while loading the GitHub installation, the run fails with that load error and never says there is no installation.
- Root cause: query-error-ignored
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “a failed read > of the GitHub installation is the reported failure and never a missing installation”
  - With the bug back: `Counterexample: ["aaa",""]`

### 323899aa-2: A failed retry-limit read used a guessed limit

- Fix: [`323899aa`](https://github.com/anantjain-xyz/wallie-dev/commit/323899aa7fad6cfe707d7ef9e5c98a643cd9b2cb) ([#1148](https://github.com/anantjain-xyz/wallie-dev/pull/1148))
- Invariant: For every error reading max_retries no failure is recorded and the error reaches the caller; for every successful read the failure is recorded with the configured limit, or 3 when none is set.
- Root cause: query-error-ignored
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “a failed read > of the retry limit records no failure, and a successful read records the configured limit”
  - With the bug back: `Counterexample: [undefined,{"code":"","message":"aaa"}]`

### 323899aa-3: Failure to record a late sandbox was silent

- Fix: [`323899aa`](https://github.com/anantjain-xyz/wallie-dev/commit/323899aa7fad6cfe707d7ef9e5c98a643cd9b2cb) ([#1148](https://github.com/anantjain-xyz/wallie-dev/pull/1148))
- Invariant: For every error from record_late_factory_workflow_sandbox, one log entry names the run, the sandbox and the reason, and the sandbox is stopped.
- Root cause: query-error-ignored
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “a sandbox whose run is canceled while it is created > is stopped with a log naming the run, the sandbox and the reason when the database cannot record it”
  - With the bug back: `Counterexample: [{"code":"","message":" "}]`

### 34a24a89-1: OpenCode config isolation can be bypassed through inherited environment variables and home

- Fix: [`34a24a89`](https://github.com/anantjain-xyz/wallie-dev/commit/34a24a896406c633cef82951cce1fe7fd607c134) ([#668](https://github.com/anantjain-xyz/wallie-dev/pull/668))
- Invariant: Every OpenCode home, config, data, cache and state directory is inside the run directory whatever the process inherits, and the managed-preferences check uses the actual user.
- Root cause: incomplete-environment-isolation
- Test: `src/lib/agent-runner/opencode.invariants.test.ts`, “OpenCode environment isolation > keeps every OpenCode directory in the run directory and checks the actual user's managed preferences, whatever it inherits”
  - With the bug back: `Counterexample: [{__proto__:null,"USER":"","OPENCODE_TEST_HOME":"elsewhere/test-home","TMPDIR":"elsewhere/tmp","XDG_CACHE_HOME":"elsewhere/xdg-cache"},"another user",false]`

### 34a24a89-2: MCP bridge program and readiness markers stay in the sandbox after the run

- Fix: [`34a24a89`](https://github.com/anantjain-xyz/wallie-dev/commit/34a24a896406c633cef82951cce1fe7fd607c134) ([#668](https://github.com/anantjain-xyz/wallie-dev/pull/668))
- Invariant: The MCP bridge program, server configurations and readiness markers of a Claude Code, Codex or OpenCode run are gone once it ends, whichever sandbox operation before their removal fails or is canceled.
- Root cause: untracked-temp-file
- Test: `src/lib/agent-runner/mcp-runtime.invariants.test.ts`, “the MCP bridge program, server configurations and readiness markers > of a Claude Code run are all gone once it ends, whichever sandbox operation before their removal fails or is canceled”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Test: `src/lib/agent-runner/mcp-runtime.invariants.test.ts`, “the MCP bridge program, server configurations and readiness markers > of a Codex run are all gone once it ends, whichever sandbox operation before their removal fails or is canceled”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Test: `src/lib/agent-runner/mcp-runtime.invariants.test.ts`, “the MCP bridge program, server configurations and readiness markers > of a OpenCode run are all gone once it ends, whichever sandbox operation before their removal fails or is canceled”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`

### 34d15467-1: Parallel runs sharing ChatGPT sign-in failed as already in use

- Fix: [`34d15467`](https://github.com/anantjain-xyz/wallie-dev/commit/34d154678f2161a33dea219df7e53b470efd824c) ([#330](https://github.com/anantjain-xyz/wallie-dev/pull/330))
- Invariant: For every number (2 to 5) and interleaving of runs that use one saved ChatGPT credential, whether loaded eagerly or at launch, whichever of them refresh it and however often the user reconnects meanwhile, every run completes and every refresh is handed to the database with the credential generation and version that run last read.
- Root cause: over-exclusive-lock
- Test: `src/lib/codex/tokens.invariants.test.ts`, “runs that share one ChatGPT sign-in > all complete, however many overlap and whichever of them refresh it”
  - With the bug back: `Counterexample: [schedulerFor()'`
- Note: Whether a refresh is still current is decided in persist_codex_auth_json; the fix kept that check, it was not the bug, so it is not proven here.

### 37f627ba-1: Custom OpenCode provider sessions fail to authenticate

- Fix: [`37f627ba`](https://github.com/anantjain-xyz/wallie-dev/commit/37f627ba8691e1437d38b6d46cea27665f72e608) ([#397](https://github.com/anantjain-xyz/wallie-dev/pull/397))
- Invariant: auth.json stores the key of the model's provider under that provider's id; the only other entry is the Zen key under opencode; with no key for the provider the run is refused and the message names it.
- Root cause: wrong-lookup-key
- Test: `src/lib/agent-runner/opencode.invariants.test.ts`, “OpenCode credentials > stores the provider's key under its own id, plus only the Zen key, or refuses, naming that provider”
  - With the bug back: `Counterexample: ["aa","aa",undefined,{},"key-AAAAAAAAAAAAAAAA",false]`

### 3ea0c14b-1: Sessions shared one committed validation plan file

- Fix: [`3ea0c14b`](https://github.com/anantjain-xyz/wallie-dev/commit/3ea0c14be7ac7695d3fa2999433130a4d0e44a20) ([#627](https://github.com/anantjain-xyz/wallie-dev/pull/627))
- Invariant: For every set of distinct run ids and every order of writes, each run reads back its own validation plan, and its plan path lies outside the repository checkout.
- Root cause: shared-mutable-path
- Test: `src/lib/validation-evidence/plan.invariants.test.ts`, “the validation plan file > belongs to one run and lies outside the checkout, whatever other runs write and in whatever order”
  - With the bug back: `Counterexample: [[["00000000-0000-1000-8000-000000000000","00000000-0000-1000-8000-000000000001"],[0,1,0,1]],"/vercel/sandbox"]`

### 3ea0c14b-2: Environment references in validation commands were redacted

- Fix: [`3ea0c14b`](https://github.com/anantjain-xyz/wallie-dev/commit/3ea0c14be7ac7695d3fa2999433130a4d0e44a20) ([#627](https://github.com/anantjain-xyz/wallie-dev/pull/627))
- Invariant: For every planned command whose only credential text is NAME=$VAR assignments (bare or quoted, $VAR or ${VAR}) and quoted "Authorization: $VAR" or "Authorization: Bearer $VAR" headers, redaction, the evidence record and plan admission leave it unchanged; a literal in one of those forms is removed from the recorded command, even when Wallie does not know it as a secret, and makes the plan inadmissible.
- Root cause: over-broad-redaction
- Test: `src/lib/validation-evidence/capture.invariants.test.ts`, “credentials in a validation command > keeps a command whose credential assignments and Authorization headers each hold one environment reference, and removes a literal credential in every recognized form”
  - With the bug back: `Counterexample: [["curl -H \"Authorization: $A\" https://example.test"],[" "," "," "," "," "," "," "],{"secrets":[],"text":"TOKEN=00a0aa0a00aaaaa0","value":"00a0aa0a00aaaaa0"},0]`
- Test: `src/lib/validation-evidence/capture.invariants.test.ts`, “credentials in a validation command > records such a planned command with only environment references exactly as planned”
  - With the bug back: `Counterexample: [["TOKEN=$A"]]`
- Test: `src/lib/validation-evidence/plan.invariants.test.ts`, “the validation plan file > is accepted when every credential assignment and Authorization header holds one environment reference, and refused when any holds a literal”
  - With the bug back: `Counterexample: [[{"command":"TOKEN=$A pnpm test","isLiteral":false}],"00000000-0000-1000-8000-000000000000"]`
- Note: Also covered by: src/lib/validation-evidence/capture.invariants.test.ts :: credentials in a validation command > records such a planned command with only environment references exactly as planned; src/lib/validation-evidence/plan.invariants.test.ts :: the validation plan file > is accepted when every credential assignment and Authorization header holds one environment reference, and refused when any holds a literal

### 3ff6f36b-1: Active runs are killed as stalled because activity is never recorded

- Fix: [`3ff6f36b`](https://github.com/anantjain-xyz/wallie-dev/commit/3ff6f36b36f03a3dbd911e076c51d06d4bf44ed5) ([#142](https://github.com/anantjain-xyz/wallie-dev/pull/142))
- Invariant: For every event the agent emits, whether ordered capture is on or off, the run's last activity time is refreshed before the next event is read.
- Root cause: liveness-signal-not-updated
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the agent's output > refreshes the run's activity before the next event is read (ordered capture false)”
  - With the bug back: `Counterexample: [[[{"finalOutput":undefined,"summary":"aaa","taskComplete":false,"type":"completion"},1]]]`
- Test: `supabase/tests/attempt_progress_invariants.sql`, “every kind of event a running attempt records refreshes its last activity”
  - With the bug back: `have: {text,progress,tool_call,tool_result,terminal,usage,capture_gap,capture_end} want: NULL`

### 4056c414-5: Invalidated artifacts were still injected into stage prompts

- Fix: [`4056c414`](https://github.com/anantjain-xyz/wallie-dev/commit/4056c414fa32dcfe80589434bb3fd014da5cd88d) ([#543](https://github.com/anantjain-xyz/wallie-dev/pull/543))
- Invariant: For every generated history of publications, approvals, rejections, reopened completions and stage re-entries of a session that runs the live stage list, the stages given to an attempt as approved predecessors are exactly those with a current completion other than the stage being run.
- Root cause: stale-history-not-filtered
- Test: `supabase/tests/attempt_input_invariants.sql`, “an attempt that runs the live stage list is given a stage as approved context exactly when the session has a current completion of it and it is not the stage being run”
  - With the bug back: `have: 1/2: stages {} are complete, the attempt was given {4056c414-0000-4000-8000-000000000012} 10/2: stages {} are complete, the attempt was given {4056c414-0000-4000-8000-000000000011}`
- Note: The filter the fix added in stages.ts now lives in load_attempt_predecessor_approvals(), the only source of the loader's rows, so the property is in SQL. Sessions that run a pinned definition also drop later stages, a rule added after this fix, and are outside the invariant.

### 41a704a8-3: Validation evidence read errors looked like missing evidence

- Fix: [`41a704a8`](https://github.com/anantjain-xyz/wallie-dev/commit/41a704a82899978c210589f85a37a0e7b389d553) ([#1163](https://github.com/anantjain-xyz/wallie-dev/pull/1163))
- Invariant: If any of the six tables that readRetainedRunValidationEvidence reads returns an error, it rejects; it never returns the result it gives for a run without evidence.
- Root cause: ignored-supabase-error
- Test: `src/lib/validation-evidence/read-run-evidence.invariants.test.ts`, “readRetainedRunValidationEvidence > rejects when any of its six evidence tables cannot be read, and never reports the failed read as missing evidence”
  - With the bug back: `Counterexample: [{"code":"57014","message":"","status":400}]`

### 422f5a04-1: Only the first page of provider sandboxes is listed

- Fix: [`422f5a04`](https://github.com/anantjain-xyz/wallie-dev/commit/422f5a04f618aace320e6b7bc19aa25ed073a42c) ([#178](https://github.com/anantjain-xyz/wallie-dev/pull/178))
- Invariant: For every split of a Vercel project's sandboxes into pages, including empty and short ones, the running list contains each pending or running sandbox exactly once and no other.
- Root cause: missing-pagination
- Test: `src/lib/sandbox/vercel.invariants.test.ts`, “Vercel sandbox listing > lists every pending or running sandbox once, however the provider splits the project into pages”
  - With the bug back: `Counterexample: [[[],["pending"]]]`

### 422f5a04-2: Sandbox id is saved only after setup finishes

- Fix: [`422f5a04`](https://github.com/anantjain-xyz/wallie-dev/commit/422f5a04f618aace320e6b7bc19aa25ed073a42c) ([#178](https://github.com/anantjain-xyz/wallie-dev/pull/178))
- Invariant: For every hosted provider, checkout mode, failing setup command and outcome of the ownership write, createWorkspaceSessionSandbox has finished saving the sandbox id (workspace operation and caller callback) before any command runs in the sandbox; if the save is refused no command runs and the sandbox is stopped. For every hosted provider, the callbacks of the stage processor and of the capability check have written the id, provider and connection to agent_runs and sandbox_capability_checks when they return, which is before setup starts.
- Root cause: resource-not-recorded-before-use
- Test: `src/lib/sandbox/provider-contract.invariants.test.ts`, “sandbox provider adapters > records the owner of a vercel session sandbox before any setup command runs in it”
  - With the bug back: `Counterexample: [{"kind":"fresh-branch"},null,"saved",0]`
- Test: `src/lib/sandbox/provider-contract.invariants.test.ts`, “sandbox provider adapters > records the owner of a e2b session sandbox before any setup command runs in it”
  - With the bug back: `Counterexample: [{"kind":"fresh-branch"},null,"saved",0]`
- Test: `src/lib/sandbox/provider-contract.invariants.test.ts`, “sandbox provider adapters > records the owner of a daytona session sandbox before any setup command runs in it”
  - With the bug back: `Counterexample: [{"kind":"fresh-branch"},null,"saved",0]`
- Test: `src/lib/pipeline/processor-sandbox-owner.invariants.test.ts`, “the run that owns a stage sandbox > names the sandbox, its provider and its connection before setup starts, for every hosted provider”
  - With the bug back: `Counterexample: ["vercel","00000000-0000-1000-8000-000000000000",0]`
- Test: `src/lib/sandbox-capabilities/server.invariants.test.ts`, “the sandbox of a capability check > is named on the check row with its provider and connection before setup starts, for every hosted provider”
  - With the bug back: `Counterexample: ["vercel","00000000-0000-1000-8000-000000000000",0]`

### 43b4c232-1: Agent commits can carry a non-Wallie git identity

- Fix: [`43b4c232`](https://github.com/anantjain-xyz/wallie-dev/commit/43b4c2321012f9575fcc9068b575aa309d156ab7) ([#352](https://github.com/anantjain-xyz/wallie-dev/pull/352))
- Invariant: For all five agent providers, every credential kind that Codex accepts, and scoped keys, the process that runs the agent CLI has GIT*AUTHOR*_ and GIT*COMMITTER*_ set to one GitHub App bot account, for new and (Claude Code, Cursor, OpenCode) resumed conversations. Launches with MCP servers and sealed benchmark replays are not covered.
- Root cause: wrong-identity
- Test: `src/lib/agent-runner/index.invariants.test.ts`, “the environment of an agent process > makes the commits the agent creates itself authored and committed by a GitHub App bot account (codex, API key)”
  - With the bug back: `Counterexample: ["",undefined]`
- Test: `src/lib/agent-runner/index.invariants.test.ts`, “the environment of an agent process > makes the commits the agent creates itself authored and committed by a GitHub App bot account (codex, ChatGPT sign-in)”
  - With the bug back: `Counterexample: ["",undefined]`
- Test: `src/lib/agent-runner/index.invariants.test.ts`, “the environment of an agent process > makes the commits the agent creates itself authored and committed by a GitHub App bot account (claude-code)”
  - With the bug back: `Counterexample: ["",undefined]`

### 43b4c232-2: Connected GitHub apps and MCP servers can act outside the sandbox token

- Fix: [`43b4c232`](https://github.com/anantjain-xyz/wallie-dev/commit/43b4c2321012f9575fcc9068b575aa309d156ab7) ([#352](https://github.com/anantjain-xyz/wallie-dev/pull/352))
- Invariant: Every Claude Code and non-replay Codex command ignores ambient configuration (Codex also the connected GitHub app) and names no MCP server except the approved ones; and a stage prompt (outside specification mode) states the Git publication policy after the template, however that was customized.
- Root cause: ambient-config-inherited
- Test: `src/lib/agent-runner/claude-code.invariants.test.ts`, “the Claude Code command line > ignores ambient configuration and names no MCP server except the approved ones”
  - With the bug back: `Counterexample: [{},{"mcp":{"loadCredentials":async () => new Map(manifest.servers.map(({ toolRevisionId }, index) => [toolRevisionId, 'mcp-bearer-fixture-${index}'])),"manifest":{"agentId":"00000000-0000-4000-8000-0000…`
- Test: `src/lib/agent-runner/codex.invariants.test.ts`, “the Codex command line > of a run that is not a replay ignores user configuration, connected apps and every MCP server except the approved ones”
  - With the bug back: `Counterexample: [{"effort":undefined,"kind":"personal","late":false,"model":"a","servers":0,"type":"platform_api_key"}]`
- Test: `src/lib/prompt-templates/index.invariants.test.ts`, “a stage prompt > states the Git publication policy after the template, however the template was customized”
  - With the bug back: `Counterexample: [[],"a",null,1]`

### 452ddf5a-1: Readiness accepted evidence files it had not verified

- Fix: [`452ddf5a`](https://github.com/anantjain-xyz/wallie-dev/commit/452ddf5af54091c8654f0d9c3a0e288e35369520) ([#644](https://github.com/anantjain-xyz/wallie-dev/pull/644))
- Invariant: For every required command whose run has a frozen plan, readiness counts its evidence exactly when each of its stored reports can be read, is not withheld and matches the recorded size and digest, the receipt and plan carry the job, attempt, repository and commit of the accepted checkpoint, and receipt, plan and command records name the same tree.
- Root cause: metadata-trusted-without-verification
- Test: `src/lib/pipeline/pr-readiness.invariants.test.ts`, “required validation evidence with a frozen plan > passes exactly when every stored report matches its recorded size and digest and the receipt and plan belong to the accepted run and commit and to one tree”
  - With the bug back: `Counterexample: [[[[{"bytes":Uint8Array.from([0]),"defect":"altered byte"}]],null]]`

### 463233cf-2: Expired Codex credential shown as connected

- Fix: [`463233cf`](https://github.com/anantjain-xyz/wallie-dev/commit/463233cf8ad898d2ab74471f4a01cd1250c5e5d7) ([#108](https://github.com/anantjain-xyz/wallie-dev/pull/108))
- Invariant: For every current time, expiry time (or none), credential type and reconnect flag, a saved Codex credential is reported connected exactly when its expiry is absent or still ahead and no reconnect is required.
- Root cause: expiry-not-checked
- Test: `src/lib/codex/contracts.invariants.test.ts`, “the connection status of a saved Codex credential > is connected exactly when it is unexpired and needs no reconnect”
  - With the bug back: `Counterexample: [1577836800000,-1,"Z","chatgpt_auth_json",false]`

### 4e9ee92a-2: Unknown OpenCode model reported as a generic failure

- Fix: [`4e9ee92a`](https://github.com/anantjain-xyz/wallie-dev/commit/4e9ee92a9c20f1a6e9b36f9761d8b8fe2f46cd4b) ([#969](https://github.com/anantjain-xyz/wallie-dev/pull/969))
- Invariant: When the provider listing omits the configured model, the failure names that model, and its alias when the alias is listed.
- Root cause: opaque-error
- Test: `src/lib/agent-runner/opencode.invariants.test.ts`, “OpenCode unknown models > names a configured model the provider listing omits, and its alias when listed”
  - With the bug back: `Counterexample: ["opencode","aa",[],{"listed":false,"alias":true,"exitCode":0},[]]`

### 4fa14699-1: Every accepted revision could open another pull request for the same session

- Fix: [`4fa14699`](https://github.com/anantjain-xyz/wallie-dev/commit/4fa14699c8b9cdd215553c0124327cd3d08cc4d6) ([#580](https://github.com/anantjain-xyz/wallie-dev/pull/580))
- Invariant: For every sequence of accepted commits, retried drains with lost or failed push, lookup, creation and receipt responses, and closures by a person, one publication epoch never has more than one pull request, and once drains succeed an open one's branch is at the last accepted commit.
- Root cause: duplicate-side-effect
- Test: `src/lib/pipeline/canonical-pr-publisher.invariants.test.ts`, “canonical pull request publication > opens at most one pull request per epoch over any revisions, retries and lost responses, and moves an open one to the last commit”
  - With the bug back: `Counterexample: [[[{"faults":[],"closed":false}],[{"faults":[],"closed":false}]],0]`

### 524638b3-2: Open Comments opened the selected artifact instead of the blocking one

- Fix: [`524638b3`](https://github.com/anantjain-xyz/wallie-dev/commit/524638b3ac2c6da4a796e26403a1a0ea02ae1a1c) ([#599](https://github.com/anantjain-xyz/wallie-dev/pull/599))
- Invariant: For every set of review threads, the readiness details name the oldest open blocking thread of the session with its own artifact, version and stage; and for every such target, both "Open blocking request" buttons of the Delivery readiness section open that thread on that artifact and version, whatever thread the page URL selects.
- Root cause: action-targets-ambient-selection
- Test: `src/lib/pipeline/pr-readiness.invariants.test.ts`, “the blocking request the review page can open > is the oldest open blocking thread of the session, with its own artifact, version and stage”
  - With the bug back: `Counterexample: [[{"artifact_id":"artifact-1","artifact_version":1,"created_at":"2026-12-01","id":"50000000-0000-4000-8000-000000000000","kind":"blocking","session_id":"session-1","stage_slug":"plan","status":"open","wo…`
- Test: `src/features/sessions/detail/session-review-evidence.invariants.test.tsx`, “delivery readiness on the session page > opens the blocking request the server named, on its own artifact and version, whichever thread is selected on the page”
  - With the bug back: `Counterexample: [[{"artifactVersion":6,"stageSlug":"build","artifactId":"40000000-0000-4000-8000-000000000002","threadId":"50000000-0000-4000-8000-000000000020"}],{"artifactVersion":8,"stageSlug":"plan","artifactId":"40…`

### 53e0554f-1: Device-auth parser reports an ordinary word as the sign-in code

- Fix: [`53e0554f`](https://github.com/anantjain-xyz/wallie-dev/commit/53e0554ffe2db2a1879e18b088d5ca5536316c1b) ([#132](https://github.com/anantjain-xyz/wallie-dev/pull/132))
- Invariant: For every CLI output in which "code" or "token" is followed directly by digit-free prose that does not begin with "is", or a labeled or "enter the code" prompt is followed by one of the 29 listed sign-in words, no code is reported; a stored sign-in word is never shown as a code; and terminal colours around a labeled code change neither the code nor the instructions.
- Root cause: overbroad-pattern-match
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the code read from codex login output > is null when unlabeled prose or a sign-in word follows “code” or “token””
  - With the bug back: `Counterexample: ["code: above"]`
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the code read from codex login output > is not taken from a stored sign-in word”
  - With the bug back: `Counterexample: ["above","authenticated"]`
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the code read from codex login output > is the same with and without terminal colours around it”
  - With the bug back: `Counterexample: ["BBB0","\u001b[1m","\u001b[1m"]`
- Note: The invariant is limited to what HEAD guarantees. The wider sentence "no ordinary word is ever a code" is false at HEAD, see elsewhere. Also proven by: src/lib/codex/device-auth.invariants.test.ts :: the code read from codex login output > is not taken from a stored sign-in word; src/lib/codex/device-auth.invariants.test.ts :: the code read from codex login output > is the same with and without terminal colours around it

### 54a0e99c-1: OpenCode refused any directory outside the checkout and /tmp

- Fix: [`54a0e99c`](https://github.com/anantjain-xyz/wallie-dev/commit/54a0e99cf1137bde47cc965d76a1ee39ea8bc080) ([#1062](https://github.com/anantjain-xyz/wallie-dev/pull/1062))
- Invariant: Every directory outside the checkout is decided without asking: allowed in a run, denied in a replay.
- Root cause: prompt-in-noninteractive-run
- Test: `src/lib/agent-runner/opencode.invariants.test.ts`, “OpenCode permissions > decides every directory outside the checkout without asking: allow in a run, deny in a replay”
  - With the bug back: `Counterexample: [null,"opencode",["aa",["/aa"]]]`
- Note: See f801e1a0-1 for the remaining doom_loop candidate.

### 54a0e99c-2: A rejected OpenCode permission looked like a missing artifact

- Fix: [`54a0e99c`](https://github.com/anantjain-xyz/wallie-dev/commit/54a0e99cf1137bde47cc965d76a1ee39ea8bc080) ([#1062](https://github.com/anantjain-xyz/wallie-dev/pull/1062))
- Invariant: A run that ends on a rejected permission fails, names the permission and keeps its measured usage.
- Root cause: error-detail-swallowed
- Test: `src/lib/agent-runner/opencode.invariants.test.ts`, “OpenCode rejected permissions > fails a run that ends on a rejected permission, naming it and keeping its usage”
  - With the bug back: `Counterexample: [[],undefined,"aa",false]`

### 54a0e99c-3: pnpm was not on PATH in sandboxes

- Fix: [`54a0e99c`](https://github.com/anantjain-xyz/wallie-dev/commit/54a0e99cf1137bde47cc965d76a1ee39ea8bc080) ([#1062](https://github.com/anantjain-xyz/wallie-dev/pull/1062))
- Invariant: For every hosted provider whose image has sudo, session setup in every checkout mode (run with the Codex agent) and utility Node setup succeed and leave pnpm on PATH exactly when the image already had pnpm or has Corepack, including when enabling it needs root.
- Root cause: missing-tool-in-environment
- Test: `src/lib/sandbox/setup-bootstrap.invariants.test.ts`, “session sandbox bootstrap > leaves pnpm on PATH on vercel images with sudo that have pnpm or Corepack, in every checkout mode and utility setup”
  - With the bug back: `AssertionError: {"corepack":true,"corepackNeedsRoot":false,"name":"fresh-branch","oldNode":false,"pnpm":false}: expected { error: null, pnpm: false } to deeply equal { error: null, pnpm: true }`
- Test: `src/lib/sandbox/setup-bootstrap.invariants.test.ts`, “session sandbox bootstrap > leaves pnpm on PATH on daytona images with sudo that have pnpm or Corepack, in every checkout mode and utility setup”
  - With the bug back: `AssertionError: {"corepack":true,"corepackNeedsRoot":false,"name":"fresh-branch","oldNode":false,"pnpm":false}: expected { error: null, pnpm: false } to deeply equal { error: null, pnpm: true }`
- Test: `src/lib/sandbox/setup-bootstrap.invariants.test.ts`, “session sandbox bootstrap > leaves pnpm on PATH on e2b images with sudo that have pnpm or Corepack, in every checkout mode and utility setup”
  - With the bug back: `AssertionError: {"corepack":true,"corepackNeedsRoot":false,"name":"fresh-branch","oldNode":false,"pnpm":false}: expected { error: null, pnpm: false } to deeply equal { error: null, pnpm: true }`
- Note: The fix also preinstalled pnpm in scripts/build-e2b-template.ts. That step is not tested on its own: it only speeds up custom E2B images, and the setup tested here enables pnpm on images built without it.

### 54a0e99c-6: A command that hit its own timeout gave no diagnostic

- Fix: [`54a0e99c`](https://github.com/anantjain-xyz/wallie-dev/commit/54a0e99cf1137bde47cc965d76a1ee39ea8bc080) ([#1062](https://github.com/anantjain-xyz/wallie-dev/pull/1062))
- Invariant: For every position in the plan of an attempt with a handoff deadline, a command that reaches its own timeout inside the window ends the attempt with a diagnostic of stage commands, failure command_timeout and path commands.&lt;index>.timeoutSeconds.
- Root cause: error-detail-swallowed
- Test: `src/lib/validation-evidence/capture.invariants.test.ts`, “the time a validation command gets > names the command that reached its own timeout, at any position in the plan”
  - With the bug back: `Counterexample: [[],1,[]]`

### 56dc9a32-1: Setup step text in capitals is accepted as a device code

- Fix: [`56dc9a32`](https://github.com/anantjain-xyz/wallie-dev/commit/56dc9a32209d6ae4d5c1c43c59a00a35352302c6) ([#161](https://github.com/anantjain-xyz/wallie-dev/pull/161))
- Invariant: For every CLI output with no code label or prompt, neither a hyphenated token nor a whole line of words is returned as the sign-in code unless it contains a digit.
- Root cause: overbroad-pattern-match
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the code read from codex login output > is never an unlabeled hyphenated token without a digit”
  - With the bug back: `Counterexample: ["VERIFY-DEPS-BEFORE","[setup] ",""]`
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the code read from codex login output > is never a whole line of words without a digit”
  - With the bug back: `Counterexample: ["aaaaaa"]`
- Note: Digit-free words after a label or prompt are a different path; see the live bugs under 53e0554f-1. Also proven by: src/lib/codex/device-auth.invariants.test.ts :: the code read from codex login output > is never a whole line of words without a digit

### 56dc9a32-2: Real one-time code on the line after its prompt is missed

- Fix: [`56dc9a32`](https://github.com/anantjain-xyz/wallie-dev/commit/56dc9a32209d6ae4d5c1c43c59a00a35352302c6) ([#161](https://github.com/anantjain-xyz/wallie-dev/pull/161))
- Invariant: For every vowel-free code of a shape the parser accepts, printed after an "Enter ... code" or "... code:" prompt on the same line, or alone below an "Enter ... code" line with at most a blank line or a short "(do not share it)" note between, with or without "one-time", a parenthetical note and earlier setup output, the parser returns exactly that code.
- Root cause: multiline-input-not-handled
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the code read from codex login output > is the code printed after “Enter … code” on the same line”
  - With the bug back: `Counterexample: [["","Enter ","one-time "],""," ","BBBB-BBBB","\n"]`
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the code read from codex login output > is the code printed after a “… code (note):” label”
  - With the bug back: `Counterexample: [["","Your ","one-time "]," (valid once)",": ","BBBB-BBBB","\n"]`
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the code read from codex login output > is the code printed on one of the two lines below an “Enter … code” line”
  - With the bug back: `Counterexample: [["[setup] INSTALL-CODEX-CLI ok\n","Enter ","one-time "],["",""],"\n","","BBBB-BBBB","\n"]`
- Note: Also proven by: src/lib/codex/device-auth.invariants.test.ts :: the code read from codex login output > is the code printed after a “… code (note):” label; src/lib/codex/device-auth.invariants.test.ts :: the code read from codex login output > is the code printed on one of the two lines below an “Enter … code” line

### 59503f56-1: Sandbox commits use an author without a GitHub account

- Fix: [`59503f56`](https://github.com/anantjain-xyz/wallie-dev/commit/59503f56e368c38c566bee92723fb206ceedf72d) ([#179](https://github.com/anantjain-xyz/wallie-dev/pull/179))
- Invariant: In a session sandbox of any provider (fresh branch, pull request checkout or checkpoint) and in the local fake with a fresh branch, a git commit that names no identity is authored and committed by a GitHub App bot account, "&lt;slug>[bot] &lt;id+slug[bot]@users.noreply.github.com>". So is the first commit that the fake makes in its own checkout.
- Root cause: wrong-identity
- Test: `src/lib/sandbox/setup.invariants.test.ts`, “a session sandbox > commits as a GitHub App bot account when the command names no identity (vercel, fresh-branch)”
  - With the bug back: `AssertionError: expected 'wallie-dev[bot] <wallie@wallie.dev>' to match /^([a-z0-9-]+\[bot\]) <\d+\+\1@users\.…/`
- Test: `src/lib/sandbox/setup.invariants.test.ts`, “a session sandbox > commits as a GitHub App bot account when the command names no identity (e2b, checkpoint)”
  - With the bug back: `AssertionError: expected 'Wallie <wallie@wallie.dev>' to match /^([a-z0-9-]+\[bot\]) <\d+\+\1@users\.…/`
- Test: `src/lib/sandbox/setup.invariants.test.ts`, “a session sandbox > commits as a GitHub App bot account when the command names no identity (fake, fresh-branch)”
  - With the bug back: `AssertionError: expected 'wallie-dev[bot] <wallie@example.local>' to match /^([a-z0-9-]+\[bot\]) <\d+\+\1@users\.…/`

### 595ab79b-1: Several secret formats passed through redaction

- Fix: [`595ab79b`](https://github.com/anantjain-xyz/wallie-dev/commit/595ab79bee3c62d55790be4519ee71d1b86ecb15) ([#1143](https://github.com/anantjain-xyz/wallie-dev/pull/1143))
- Invariant: A secret given as a secret CLI option, mysql -pVALUE, sshpass -p VALUE, an Authorization header with any scheme, an Authorization JSON field, escaped or plain JSON under a secret key, an assignment or URL credentials never appears in redacted output.
- Root cause: incomplete-redaction-patterns
- Test: `src/lib/agent-runner/redact-sensitive-text.test.ts`, “redactRunSensitiveText properties > never outputs a secret from a recognized context”
  - With the bug back: `Counterexample: [{"secret":"AAAAAAAAAAAA==","render":(secret) => {`
- Test: `src/lib/agent-runner/redact-sensitive-text.test.ts`, “redactRunToolText properties > never outputs a secret from a recognized context”
  - With the bug back: `Counterexample: [{"secret":"AAAAAAAAAAAA==","render":(secret) => {`
- Note: The property test already existed (added by the same PR); it is reused unchanged and proved here. Assignments and URL credentials already worked before the fix. The Authorization JSON field half is proved by the same property for redactRunToolText.

### 5cb4f7de-5: Canceling a completed Codex sign-in reports success

- Fix: [`5cb4f7de`](https://github.com/anantjain-xyz/wallie-dev/commit/5cb4f7de22f2b9fa68eedfefaadd8fd8e4e7e7d6) ([#927](https://github.com/anantjain-xyz/wallie-dev/pull/927))
- Invariant: For every flow status, login result (waiting, signed in, finished without credentials, failed), and other request that ends or removes the flow before any one database or sandbox call, cancel returns true exactly when the stored flow is canceled.
- Root cause: wrong-success-result
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “canceling a device sign-in flow > returns true exactly when the stored flow ends up canceled”
  - With the bug back: `AssertionError: expected [ …(208) ] to deeply equal []`
- Note: All combinations and call positions are enumerated.

### 5ed4d0b8-1: Code was lost when the push to GitHub failed after the artifact was published

- Fix: [`5ed4d0b8`](https://github.com/anantjain-xyz/wallie-dev/commit/5ed4d0b8a7c0e7a0925b0301e2d625eee1fa5f95) ([#562](https://github.com/anantjain-xyz/wallie-dev/pull/562))
- Invariant: For every subset of refused or lost provider and database calls after the agent reported completed changed source, the attempt stops its sandbox exactly when the database confirmed that it holds the source, and publishes an artifact only then.
- Root cause: resource-released-before-durable
- Test: `src/lib/pipeline/processor-source-preservation.invariants.test.ts`, “an attempt whose agent completed changed source > stops its sandbox or publishes an artifact only once the database confirmed it holds the source, whichever calls fail”
  - With the bug back: `Counterexample: [{"events":[{"finalOutput":"The deliverable","summary":"Done","taskComplete":true,"type":"completion"}],"faults":(_name, index) => faults[index],"publication":"adopted"}]`

### 5ed4d0b8-2: Force pushes overwrote commits already on the session branch

- Fix: [`5ed4d0b8`](https://github.com/anantjain-xyz/wallie-dev/commit/5ed4d0b8a7c0e7a0925b0301e2d625eee1fa5f95) ([#562](https://github.com/anantjain-xyz/wallie-dev/pull/562))
- Invariant: For every checkpoint head and every remote state (absent, ancestor, same, descendant, diverged or unrelated, including one written while delivery runs or a lost push response), every commit reachable from a remote ref stays reachable from it, and a ref reported as delivered contains the checkpoint.
- Root cause: destructive-overwrite
- Test: `src/lib/pipeline/source-delivery-git-core.invariants.test.ts`, “delivering a checkpoint to GitHub > never drops a commit from any remote ref, even one pushed while delivery runs, and reports only refs that hold the checkpoint”
  - With the bug back: `Counterexample: [1,"beside-head-0",null,false]`
- Note: Covers both targets of restoreAndPushSourceWithWorkspace: the attempt branch and its live successor, the retained checkpoint ref.

### 61eff9b3-1: Source checkpoint missed edits hidden by index flags and stat caches

- Fix: [`61eff9b3`](https://github.com/anantjain-xyz/wallie-dev/commit/61eff9b3d5a6003bf4f26c8d8e30353d97ff5cef) ([#596](https://github.com/anantjain-xyz/wallie-dev/pull/596))
- Invariant: For every file whose edit is hidden from git status by assume-unchanged, skip-worktree, core.ignoreStat, matching cached stat data, a silent filesystem monitor or the untracked cache, the captured checkpoint has the file's exact bytes or capture fails.
- Root cause: cached-state-treated-as-truth
- Test: `src/lib/pipeline/source-checkpoint.invariants.test.ts`, “source hidden from git > an edit hidden by index flags, cached stat data, a filesystem monitor or the untracked cache is captured exactly or capture fails”
  - With the bug back: `Counterexample: [{"before":Uint8Array.from([191,36,72]),"after":Uint8Array.from([191,200,72])},"gkey"]`
- Note: The status, index refresh and index-flag guards overlap at HEAD: the overrides alone, or the flag check alone, can be removed without losing an edit, so the proofs remove them with the guard that hides the loss.

### 61eff9b3-2: Source checkpoint altered bytes through git content transforms

- Fix: [`61eff9b3`](https://github.com/anantjain-xyz/wallie-dev/commit/61eff9b3d5a6003bf4f26c8d8e30353d97ff5cef) ([#596](https://github.com/anantjain-xyz/wallie-dev/pull/596))
- Invariant: For every text content and each of the attributes text, eol, crlf, ident, working-tree-encoding and filter, the captured blob is byte-identical to the file or capture is refused with UnsupportedSourceTransformError; under core.autocrlf and core.eol it is always captured byte-identical.
- Root cause: implicit-content-transform
- Test: `src/lib/pipeline/source-checkpoint.invariants.test.ts`, “source hidden from git > a captured file is byte-identical under every line-ending setting and content-changing attribute, or the attribute is refused”
  - With the bug back: `Counterexample: ["a\r\nb\n$Id: 0a1b $\ntext\rtext$Id: 1f $é\r\n\r\n\n\t",".git/info/attributes"]`

### 64bb3455-2: Agent prompt and auth files were written inside the checkout

- Fix: [`64bb3455`](https://github.com/anantjain-xyz/wallie-dev/commit/64bb345533e5fe063364812057160e004c2cf55d) ([#554](https://github.com/anantjain-xyz/wallie-dev/pull/554))
- Invariant: Every file a runner creates is outside the checkout and readable only by its owner, for every runner.
- Root cause: secret-written-into-repository
- Test: `src/lib/agent-runner/safety.invariants.test.ts`, “runner files > are all created outside the checkout and readable only by the owner, for every runner”
  - With the bug back: `Counterexample: ["/vercel/dad",{"type":"platform_api_key","expiresAt":null,"secret":"synthetic-provider-credential"},false,""]`

### 64bb3455-3: Provider output could persist credentials in run history

- Fix: [`64bb3455`](https://github.com/anantjain-xyz/wallie-dev/commit/64bb345533e5fe063364812057160e004c2cf55d) ([#554](https://github.com/anantjain-xyz/wallie-dev/pull/554))
- Invariant: However text is split and interleaved across events, no registered secret survives and all other text is kept.
- Root cause: missing-output-redaction
- Test: `src/lib/agent-runner/safety.invariants.test.ts`, “runner events > hide every secret however the text is split and interleaved, and keep all other text”
  - With the bug back: `Counterexample: [{"values":["QAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","ZAAAAAAAAAAAAAAAAAAAAAAAA"],"registered":["QAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","ZAAAAAAAAAAAAAAAAAAAAAAAA"]},{"text":{"piec…`
- Note: The test generates secrets that are not prefixes of each other, so the live case in elsewhere does not fail it.

### 65c5734c-1: Manual retry of a failed feedback revision lost its submitted inline feedback

- Fix: [`65c5734c`](https://github.com/anantjain-xyz/wallie-dev/commit/65c5734c5c5a6b221a0c69eeb7e72df9d6b60eb4) ([#586](https://github.com/anantjain-xyz/wallie-dev/pull/586))
- Invariant: For every set of submitted feedback batches, whole-stage notes and retry counts, the original job and each retry bound to a batch load exactly that batch's text (an error if it is gone); and every attempt started after a change request, manual retries included, is bound to the batch of the latest request, or to none if that request submitted no batch. Histories with automatic repairs are not covered.
- Root cause: lookup-by-non-inherited-key
- Test: `src/lib/pipeline/job-feedback.invariants.test.ts`, “feedback for a job of a submitted revision > is exactly the submitted batch for the original job and every retry bound to it, and an error once the batch is gone”
  - With the bug back: `Counterexample: [[{"text":" ","retries":1,"batchMissing":false}],[]]`
- Test: `supabase/tests/attempt_input_invariants.sql`, “every attempt after a change request, manual retries included, starts with exactly the feedback batch of the latest request”
  - With the bug back: `have: 1/2/1: the round submitted batch a572a22f-2fc2-44fb-b32b-6b8e64ed8d20, its job started with 1/3/1: the round submitted batch faf80636-11be-4a80-9332-189720d4b69e, its job started with`
- Note: Two halves: the TypeScript test covers the loader, supabase/tests/attempt_input_invariants.sql covers the binding made at attempt start.

### 66e300de-1: Sandbox provider calls could hang without a deadline

- Fix: [`66e300de`](https://github.com/anantjain-xyz/wallie-dev/commit/66e300de157857e53912719f889c3aee36e65242) ([#312](https://github.com/anantjain-xyz/wallie-dev/pull/312))
- Invariant: A bounded provider call settles at the first of its answer, its deadline and its cancellation, and a value that arrives after it was abandoned is cleaned up exactly once. Creating session and utility sandboxes, listing, stopping and validating a connection all settle by the provider's contract deadline when the provider never answers.
- Root cause: missing-deadline
- Test: `src/lib/sandbox/lifecycle.invariants.test.ts`, “a provider call > settles at its answer, its deadline or its cancellation, whichever is first, and a value that arrives later is cleaned up once”
  - With the bug back: `Counterexample: [{"abortMs":2,"answerMs":11,"deadlineMs":1},"value",false,false,false]`
- Test: `src/lib/sandbox/index.invariants.test.ts`, “a provider that never answers > cannot hold up creating a session sandbox past the provider's deadline”
  - With the bug back: `AssertionError: vercel: expected Infinity to be less than or equal to 1800000`
- Test: `src/lib/sandbox/index.invariants.test.ts`, “a provider that never answers > cannot hold up validating a connection past the provider's deadline”
  - With the bug back: `AssertionError: vercel: expected Infinity to be less than or equal to 15000`
- Test: `src/lib/sandbox/index.invariants.test.ts`, “a provider that never answers > cannot hold up stopping a sandbox past the provider's deadline”
  - With the bug back: `AssertionError: vercel: expected Infinity to be less than or equal to 30000`
- Test: `src/lib/sandbox/index.invariants.test.ts`, “a provider that never answers > cannot hold up listing sandboxes past the provider's deadline”
  - With the bug back: `AssertionError: vercel: expected Infinity to be less than or equal to 30000`

### 66e300de-3: A failing sandbox stop hid the original setup error

- Fix: [`66e300de`](https://github.com/anantjain-xyz/wallie-dev/commit/66e300de157857e53912719f889c3aee36e65242) ([#312](https://github.com/anantjain-xyz/wallie-dev/pull/312))
- Invariant: When preparing a sandbox the provider already created fails, the sandbox is stopped and the caller gets the preparation error, whether or not the stop fails too.
- Root cause: masked-error
- Test: `src/lib/sandbox/lifecycle.invariants.test.ts`, “a sandbox the provider created > whose setup fails is stopped and rejects with that setup error, whether or not the stop fails too”
  - With the bug back: `Counterexample: ["vercel","recording the sandbox","rejects",[]]`

### 67859396-1: E2B sandboxes were always the 512 MB base size, so Build stages ran out of memory

- Fix: [`67859396`](https://github.com/anantjain-xyz/wallie-dev/commit/6785939642574a4919d8b9f03ac97761785acfee) ([#1030](https://github.com/anantjain-xyz/wallie-dev/pull/1030))
- Invariant: Session and utility sandboxes of a workspace's E2B connection are created from the template saved with that connection, and from E2B's base template only when none is saved.
- Root cause: ignored-setting
- Test: `src/lib/sandbox/e2b.invariants.test.ts`, “the size of a workspace's E2B sandboxes > is that of its saved template for session and utility sandboxes, and the base template only when none is saved”
  - With the bug back: `Counterexample: ["a","00000000-0000-1000-8000-000000000000"]`

### 709a7ddf-1: ChatGPT sign-in was refused unless the workspace default sandbox was the connected one

- Fix: [`709a7ddf`](https://github.com/anantjain-xyz/wallie-dev/commit/709a7ddff4416415df922da64e97233ec45e5da8) ([#1256](https://github.com/anantjain-xyz/wallie-dev/pull/1256))
- Invariant: For every workspace default provider, set of enabled providers and mix of connected (with a readable key), errored and missing connections, ChatGPT sign-in starts exactly when some enabled provider is connected, on the default when that one qualifies and otherwise on the first in the order vercel, e2b, daytona; settings and onboarding offer it in the same cases; and begin_codex_device_auth_flow reserves every connected provider at its current revision, whatever the default is, while no connection change is in progress.
- Root cause: over-strict-precondition
- Test: `src/lib/codex/auth-sandbox-selection.invariants.test.ts`, “the sandbox provider for ChatGPT sign-in > is the default provider when usable, else the first enabled connected one, for all settings”
  - With the bug back: `AssertionError: expected [ { actual: null, …(3) }, …(164) ] to deeply equal []`
- Test: `src/app/auth/codex/route.invariants.test.ts`, “starting ChatGPT sign-in for a workspace > works for every mix of connections with an enabled connected one, on the default or else the first”
  - With the bug back: `AssertionError: expected [ { accounts: [], …(2) }, …(164) ] to deeply equal []`
- Test: `src/features/onboarding/steps/runtime-step.invariants.test.tsx`, “the onboarding Agent step > offers ChatGPT sign-in exactly when some provider is connected, whichever is the default”
  - With the bug back: `AssertionError: expected [ …(9) ] to deeply equal []`
- Test: `supabase/tests/codex_device_auth_invariants.sql`, “device sign-in can reserve every connected provider and no other, whatever the workspace default is”
  - With the bug back: `have: [{"n": 0, "rank": 1, "state": "connected", "answer": "inactive", "provider": "e2b", "default_provider": "vercel"}, {"n": 0, "rank": 2, "state": "connected", "answer": "inactive", "provider": "daytona", "default_pr…`
- Test: `supabase/tests/codex_device_auth_invariants.sql`, “exactly the connected providers get a provisioning flow row of their own”
  - With the bug back: `have: 72 want: 0`
- Test: `src/features/settings/data.sandbox-ready.invariants.test.ts`, “the personal settings page > reports a sandbox for ChatGPT sign-in exactly when some enabled provider is connected”
  - With the bug back: `AssertionError: expected [ Array(165) ] to deeply equal []`
- Note: All domains are finite and enumerated: 648 settings for the selector, 567 workspaces each for the route and the settings loader, 24 for the onboarding button (all providers enabled), 324 reservations in SQL. Also proven by: src/app/auth/codex/route.invariants.test.ts :: starting ChatGPT sign-in for a workspace > works for every mix of connections with an enabled connected one, on the default or else the first; src/features/settings/data.sandbox-ready.invariants.test.ts :: the personal settings page > reports a sandbox for ChatGPT sign-in exactly when some enabled provider is connected; src/features/onboarding/steps/runtime-step.invariants.test.tsx :: the onboarding Agent step > offers ChatGPT sign-in exactly when some provider is connected, whichever is the default; supabase/tests/codex_device_auth_invariants.sql :: device sign-in can reserve every connected provider and no other, whatever the workspace default is; supabase/tests/codex_device_auth_invariants.sql :: exactly the connected providers get a provisioning flow row of their own

### 709a7ddf-2: A sign-in flow could not be cancelled once its sandbox connection stopped loading

- Fix: [`709a7ddf`](https://github.com/anantjain-xyz/wallie-dev/commit/709a7ddff4416415df922da64e97233ec45e5da8) ([#1256](https://github.com/anantjain-xyz/wallie-dev/pull/1256))
- Invariant: For every active flow (a signed-in one only once it has expired, except for delete) and every state of its sandbox connection (connected, errored, missing, undecryptable, unreadable), including one that changes while the request runs, cancel, polling after expiry and a new sign-in complete without an error and leave the flow terminal, and delete removes the row or keeps it without its auth cache; and for a waiting flow the callback route answers 200 to cancel and poll whatever the saved connections look like.
- Root cause: cleanup-depends-on-failed-resource
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the sandbox of a device sign-in flow > does not have to be reachable for cancel, delete, expiry or a new sign-in to end the flow”
  - With the bug back: `Counterexample: [{"by":"cancel","provider":"vercel","readsBeforeChange":0,"state":"undecryptable","status":"starting"}]`
- Test: `src/app/auth/callback/codex/route.invariants.test.ts`, “an open ChatGPT sign-in whose workspace connections changed > can always be canceled, whatever state the saved connections are in”
  - With the bug back: `Counterexample: [{"defaultProvider":"vercel","provider":"vercel","states":{"daytona":"connected","e2b":"connected","vercel":"undecryptable"},"status":"starting"}]`
- Test: `src/app/auth/callback/codex/route.invariants.test.ts`, “an open ChatGPT sign-in whose workspace connections changed > can always be polled: it is still waiting, or its own connection is gone and it failed”
  - With the bug back: `Counterexample: [{"defaultProvider":"daytona","provider":"vercel","states":{"daytona":"undecryptable","e2b":"connected","vercel":"connected"},"status":"starting"}]`
- Note: Also proven by: src/app/auth/callback/codex/route.invariants.test.ts :: an open ChatGPT sign-in whose workspace connections changed > can always be canceled, whatever state the saved connections are in; src/app/auth/callback/codex/route.invariants.test.ts :: an open ChatGPT sign-in whose workspace connections changed > can always be polled: it is still waiting, or its own connection is gone and it failed

### 75133791-1: GitHub CLI cannot be installed in Vercel sandboxes

- Fix: [`75133791`](https://github.com/anantjain-xyz/wallie-dev/commit/75133791bb08a20c13dab6761e43ef469ef56262) ([#376](https://github.com/anantjain-xyz/wallie-dev/pull/376))
- Invariant: For every hosted provider, agent CLI and checkout mode, and whether or not the image already has gh, session setup succeeds and leaves gh on PATH when dnf serves gh only from the registered gh-cli repository and apt only after an index update.
- Root cause: missing-package-source
- Test: `src/lib/sandbox/setup-bootstrap.invariants.test.ts`, “session sandbox bootstrap > puts gh on PATH from a source that carries it, for every provider, agent, checkout mode and image”
  - With the bug back: `AssertionError: vercel, codex, fresh-branch, gh in image: false: expected 'Sandbox setup failed (exit 1): stderr…' to be null`

### 75c66ee7-1: Review repair reported database failures as an unavailable repository

- Fix: [`75c66ee7`](https://github.com/anantjain-xyz/wallie-dev/commit/75c66ee7fa807a033038d0df13132b50c11b0b67) ([#1156](https://github.com/anantjain-xyz/wallie-dev/pull/1156))
- Invariant: For every error of the epoch, repository or installation read during a repair that includes failed CI, the repair evidence says github_evidence_unavailable, never the code given when that row is absent.
- Root cause: ignored-supabase-error
- Test: `src/lib/pipeline/review-repair.invariants.test.ts`, “review repair evidence > a CI repair never reports a failed epoch, repository or installation read as the row being absent”
  - With the bug back: `Counterexample: [{"message":""},["ci_failure"],"a000000a0000aa0a00000a000aaa0a0a00000a0a"]`
- Note: A repair with review threads only starts nothing in either case (not_applicable), so the invariant is limited to repairs that include failed CI.

### 771e3355-1: OpenCode runs failed on models missing from the bundled catalog

- Fix: [`771e3355`](https://github.com/anantjain-xyz/wallie-dev/commit/771e33554f4add79aa100dc0eb455ab4b6097a81) ([#1088](https://github.com/anantjain-xyz/wallie-dev/pull/1088))
- Invariant: Before every launch except a replay, a refresh of the provider's model catalog into the run's own cache has exited, successfully or not, or been killed at its deadline.
- Root cause: stale-bundled-catalog
- Test: `src/lib/agent-runner/opencode.invariants.test.ts`, “OpenCode model catalog > refreshes the provider's catalog, until it exits or is stopped at its deadline, before every launch except a replay”
  - With the bug back: `Counterexample: ["aa","aa","run",0,0]`
- Note: The refresh is advisory: a failed or stopped refresh does not block the run, so the invariant does not promise that it succeeded.

### 79906d2b-1: Failed git status treated as a clean checkout

- Fix: [`79906d2b`](https://github.com/anantjain-xyz/wallie-dev/commit/79906d2b27ce94f7434e1edc62c6c4bbb5396ae5) ([#605](https://github.com/anantjain-xyz/wallie-dev/pull/605))
- Invariant: When a checkpoint is restored, the checkout step runs only if git status exited 0 and listed nothing; a failing git status is reported as checkpoint_command_failed whatever it printed, and a successful one with output as dirty_checkout.
- Root cause: swallowed-error
- Test: `src/lib/sandbox/checkout.invariants.test.ts`, “restoring a checkpoint > goes on to the checkout only if git status succeeded and listed nothing, whatever a failing one printed”
  - With the bug back: `Counterexample: [128,"",false]`

### 79906d2b-2: Every checkout failure reported as checkpoint_unavailable

- Fix: [`79906d2b`](https://github.com/anantjain-xyz/wallie-dev/commit/79906d2b27ce94f7434e1edc62c6c4bbb5396ae5) ([#605](https://github.com/anantjain-xyz/wallie-dev/pull/605))
- Invariant: While a checkpoint is restored, a failing git init, remote or config is reported as repository_setup_failed with its own exit code, a failing status as checkpoint_command_failed (75), a failing fetch as checkpoint_unavailable (71) and a failing checkout as checkout_failed (74). Any shell exit code from 1 to 255 other than 70-74 is reported as checkpoint_command_failed with that code.
- Root cause: wrong-error-label
- Test: `src/lib/sandbox/checkout.invariants.test.ts`, “restoring a checkpoint > names the step that failed (repository setup, status, fetch, checkout) and keeps the command's exit code”
  - With the bug back: `Counterexample: [1,false]`
- Test: `src/lib/sandbox/checkout.invariants.test.ts`, “restoring a checkpoint > reports every exit code its script does not assign, such as a killed shell's, as a failed command with that code”
  - With the bug back: `AssertionError: expected SandboxCheckpointRecoveryError: Fetching … { …(2) } to match object { …(2) }`

### 7b699201-1: Claude CLI started with flags it does not support

- Fix: [`7b699201`](https://github.com/anantjain-xyz/wallie-dev/commit/7b699201d6a3557c77421a5add33dc397a96520d) ([#110](https://github.com/anantjain-xyz/wallie-dev/pull/110))
- Invariant: For every runner input, the Claude Code command has only flags the CLI supports, bypasses permission prompts, passes a session to continue as --resume &lt;id> and carries the API key.
- Root cause: invalid-cli-arguments
- Test: `src/lib/agent-runner/claude-code.invariants.test.ts`, “the Claude Code command line > has only supported flags, bypasses permission prompts, resumes by id and carries the API key”
  - With the bug back: `Counterexample: [{},{"continueSessionId":"00000000-0000-1000-8000-000000000000","prompt":"","servers":0}]`

### 7b699201-2: Final stdout line without newline was lost

- Fix: [`7b699201`](https://github.com/anantjain-xyz/wallie-dev/commit/7b699201d6a3557c77421a5add33dc397a96520d) ([#110](https://github.com/anantjain-xyz/wallie-dev/pull/110))
- Invariant: The Claude Code runner yields the same events however its output is split into chunks and whether or not the output ends with a newline.
- Root cause: trailing-buffer-not-flushed
- Test: `src/lib/agent-runner/claude-code.invariants.test.ts`, “the Claude Code event stream > gives the same events however it is split into chunks and whether or not it ends with a newline”
  - With the bug back: `Counterexample: [[],"{\"result\":\"aa\",\"subtype\":\"success\",\"type\":\"result\"}",0,{"cuts":[],"finalNewline":false}]`
- Note: The fix list says the last unterminated line was dropped. The old code did yield its events but skipped the session bookkeeping for it, so the proof restores that symptom.

### 81823bcc-2: Released hold note listed cleared checks as still running

- Fix: [`81823bcc`](https://github.com/anantjain-xyz/wallie-dev/commit/81823bccbc25f0861ec4123a4d82eb6e60c561cd) ([#1118](https://github.com/anantjain-xyz/wallie-dev/pull/1118))
- Invariant: For every released hold, a recorded check or draft blocker is marked resolved exactly when the current head was observed, fewer than 64 items are open and it is not among them; a blocker that no evaluation reports is never marked; and the review page lists exactly the unmarked items as open.
- Root cause: snapshot-shown-as-current-state
- Test: `src/lib/pipeline/pr-readiness.invariants.test.ts`, “the note on a review that opened early > marks a recorded check or draft blocker resolved exactly when the current head was observed without it and under 64 items are open”
  - With the bug back: `Counterexample: [[{"code":"github_check_pending","kind":"check_run","outcome":"pending","requirement":"CI"}],[],0,"this head","released"]`
- Test: `src/features/sessions/detail/session-review-evidence.invariants.test.tsx`, “delivery readiness on the session page > lists exactly the unresolved items of a released hold as open”
  - With the bug back: `Counterexample: [[{"class":"wait","code":"github_check_pending","requirement":"check-aaaa","resolved":true}],"timed_out"]`

### 864d3b0b-1: Payment-required failures surface as a raw status string

- Fix: [`864d3b0b`](https://github.com/anantjain-xyz/wallie-dev/commit/864d3b0b204f928597e26189c4c397aa9fbef7f2) ([#183](https://github.com/anantjain-xyz/wallie-dev/pull/183))
- Invariant: For every create, command, attach, command lookup, log read or file read of the sandbox that fails during start or a poll, and every failed codex login, that reports 402 through an API response status (sandbox calls only) or in text that also says "payment required", "status code" or "not ok", the returned error is the matching payment-required message without the raw provider text (and for start the stored one too).
- Root cause: raw-error-leaked
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “a payment-required failure of device sign-in > is explained when any provider call of start fails”
  - With the bug back: `Counterexample: [new Error("Status code 402 is not ok"),"sandbox:create"]`
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “a payment-required failure of device sign-in > is explained when polling cannot reach the sandbox, and only then”
  - With the bug back: `Counterexample: [{"error":new Error("provider-internal-detail"),"payment":true},"sandbox:attach","vercel"]`
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “a payment-required failure of device sign-in > is explained when codex login itself exits with it”
  - With the bug back: `Counterexample: ["Status code 402 is not ok","",1]`
- Note: Also proven by: src/lib/codex/device-auth.invariants.test.ts :: a payment-required failure of device sign-in > is explained when polling cannot reach the sandbox, and only then; src/lib/codex/device-auth.invariants.test.ts :: a payment-required failure of device sign-in > is explained when codex login itself exits with it

### 8707ce9b-6: The dedupe lookup misses started jobs

- Fix: [`8707ce9b`](https://github.com/anantjain-xyz/wallie-dev/commit/8707ce9b903468a1f757e86eec04b09b3b115d54) ([#408](https://github.com/anantjain-xyz/wallie-dev/pull/408))
- Invariant: For every job status and run status, enqueue_session_job_with_run adopts the session's existing job exactly when the predicate of agent_jobs_active_dedupe_key_idx covers that job, and otherwise creates a new one; it never surfaces a unique violation.
- Root cause: enum-set-drift
- Test: `supabase/tests/session_enqueue_active_status_invariants.sql`, “for every job and run status, enqueue adopts the existing job exactly when the active dedupe index covers it, and never fails on it”
  - With the bug back: `have: started job with queued run: 23505 duplicate key value violates unique constraint "agent_jobs_active_dedupe_key_idx"; started job with started run: 23505 duplicate key value violates unique constraint "agent_jobs_…`

### 8a36b309-1: Plans with a slow check were refused for a 300-second ceiling

- Fix: [`8a36b309`](https://github.com/anantjain-xyz/wallie-dev/commit/8a36b3097ffccbece991c969e9f69147938ab6b9) ([#1043](https://github.com/anantjain-xyz/wallie-dev/pull/1043))
- Invariant: For every numeric command timeout, the TypeScript plan schema and the SQL pin function accept it if and only if it is a whole number of seconds from 1 to 86400, the longest worker attempt.
- Root cause: duplicated-limit-disagrees
- Test: `src/lib/validation-evidence/contracts.invariants.test.ts`, “validationPlanSchema > accepts a command timeout if and only if it is a whole number of seconds from 1 to the longest worker attempt”
  - With the bug back: `Counterexample: [301,0]`
- Test: `supabase/tests/validation_plan_invariants.sql`, “a plan pins if and only if every command timeout is a whole number of seconds from 1 to 86400”
  - With the bug back: `have: {"301 in command 0: 23514","301 in command 1: 23514","301 in command 2: 23514","301 in command 3: 23514","302 in command 0: 23514","302 in command 1: 23514","302 in command 2: 23514","302 in command 3: 23514","324…`
- Note: Also covered by: supabase/tests/validation_plan_invariants.sql :: a plan pins if and only if every command timeout is a whole number of seconds from 1 to 86400

### 8a36b309-2: Validation failures were reported without a reason

- Fix: [`8a36b309`](https://github.com/anantjain-xyz/wallie-dev/commit/8a36b3097ffccbece991c969e9f69147938ab6b9) ([#1043](https://github.com/anantjain-xyz/wallie-dev/pull/1043))
- Invariant: For each of the 22 listed validation failure points (plan, admission, commands, browser check, final checkpoint, evidence write), the surfaced AttemptHandoffError and one log entry name the stage and failure; any invalid field of a plan that uses every kind of field is named by its exact path; no injected value or plan text appears.
- Root cause: error-detail-swallowed
- Test: `src/lib/pipeline/attempt-handoff.invariants.test.ts`, “validation failure diagnostics > names the stage and failure in the error and the log at every listed validation failure point, without plan text or a secret”
  - With the bug back: `Counterexample: ["zqaaaaaaaaaaaaaaaa","zqaaaaaaaaaaaaaaaa"]`
- Test: `src/lib/pipeline/attempt-handoff.invariants.test.ts`, “validation failure diagnostics > names the exact path of any invalid plan field and never the rejected value”
  - With the bug back: `Counterexample: [["version"],0,"zqaaaaaaaaaaaaaaaa"]`

### 8a85bec3-1: Failed sandbox stop counted as stopped

- Fix: [`8a85bec3`](https://github.com/anantjain-xyz/wallie-dev/commit/8a85bec305c2f3aea911bf43ac178acc7ed60ecf) ([#1162](https://github.com/anantjain-xyz/wallie-dev/pull/1162))
- Invariant: For a run with no cleanup receipt, stopping its sandbox answers true only when the provider confirmed the stop before its deadline; a refused or unanswered stop is never reported as stopped. A local sandbox is reported stopped only when it was.
- Root cause: false-success
- Test: `src/lib/pipeline/cancel-sandbox-stop.invariants.test.ts`, “stopping a run's sandbox > reports the sandbox stopped only when the provider confirmed the stop in time”
  - With the bug back: `Counterexample: ["vercel",true,false,"never answers",0,""]`
- Test: `src/lib/pipeline/cancel-sandbox-stop.invariants.test.ts`, “stopping a run's sandbox > reports a local sandbox stopped only when it is (WALLIE_SANDBOX_IMPL undefined)”
  - With the bug back: `AssertionError: expected true to be false // Object.is equality`

### 8a85bec3-2: Listing running sandboxes returned an empty list on failure

- Fix: [`8a85bec3`](https://github.com/anantjain-xyz/wallie-dev/commit/8a85bec305c2f3aea911bf43ac178acc7ed60ecf) ([#1162](https://github.com/anantjain-xyz/wallie-dev/pull/1162))
- Invariant: Listing running sandboxes either returns every running sandbox or rejects: a provider request that fails or stalls on any page, or a missing connection, never yields a shorter or empty list.
- Root cause: false-success
- Test: `src/lib/sandbox/index.invariants.test.ts`, “listing running sandboxes > answers with every running sandbox or fails, whichever provider request fails or stalls”
  - With the bug back: `Counterexample: ["vercel",[["a"]],{"failure":400,"page":0}]`
- Test: `src/lib/sandbox/index.invariants.test.ts`, “listing running sandboxes > fails without a connection (WALLIE_SANDBOX_IMPL undefined)”
  - With the bug back: `Error: promise resolved "[]" instead of rejecting`

### 8cd66791-1: Unclosed Markdown in stage output swallowed the pull request footer

- Fix: [`8cd66791`](https://github.com/anantjain-xyz/wallie-dev/commit/8cd6679126cb4794b27ad05c066d72ce45672f95) ([#1106](https://github.com/anantjain-xyz/wallie-dev/pull/1106))
- Invariant: When stage output has no lists or block quotes and each of its blocks follows a blank line, the pull request body stays within GitHub's 65,536 characters and shows its session footer (or managed proof and validation sections) outside every code fence, HTML comment, raw HTML block (pre, style, script, &lt;?, CDATA) and details element, also when the output leaves one open or the size limit cuts anywhere in or around one.
- Root cause: unbalanced-markup-truncation
- Test: `src/lib/pipeline/canonical-pr-body.invariants.test.ts`, “canonical pull request body > keeps the session footer visible after stage output without lists or quotes that leaves fences, comments, raw HTML blocks or details open”
  - With the bug back: `Counterexample: ["'''"]`
- Test: `src/lib/pipeline/canonical-pr-body.invariants.test.ts`, “canonical pull request body > keeps the session footer visible when the size limit cuts the stage output anywhere in or around any of them”
  - With the bug back: `Counterexample: ["~~~\nxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\nxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\nxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\nxxxxxxxxxxxxx…`
- Test: `src/lib/pipeline/canonical-pr-body.invariants.test.ts`, “canonical pull request body > keeps the managed sections visible after stage output without lists or quotes that leaves fences, comments, raw HTML blocks or details open”
  - With the bug back: `Counterexample: ["'''"]`
- Test: `src/lib/pipeline/canonical-pr-body.invariants.test.ts`, “canonical pull request body > keeps the managed sections visible when the size limit cuts the stage output anywhere in or around any of them”
  - With the bug back: `Counterexample: ["~~~\nxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\nxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\nxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\nxxxxxxxxxxxxx…`

### 8f359e35-1: Failed run-message writes are ignored

- Fix: [`8f359e35`](https://github.com/anantjain-xyz/wallie-dev/commit/8f359e359145d09402a8afd3cc0e3e0ddf22c94b) ([#176](https://github.com/anantjain-xyz/wallie-dev/pull/176))
- Invariant: For every database error returned while the agent's events are recorded, at any position and with ordered capture on or off, the run fails with that error and nothing is published.
- Root cause: ignored-db-error
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the agent's output > is never published after the database refused to record 'the event'”
  - With the bug back: `Counterexample: [[],0,"aaa"]`
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the agent's output > is never published after the database refused to record 'only the activity'”
  - With the bug back: `Counterexample: [[],0,"aaa"]`

### 8f359e35-2: Successful runs show no completion message

- Fix: [`8f359e35`](https://github.com/anantjain-xyz/wallie-dev/commit/8f359e359145d09402a8afd3cc0e3e0ddf22c94b) ([#176](https://github.com/anantjain-xyz/wallie-dev/pull/176))
- Invariant: For every stage name and runner summary, a successful run stores exactly one completion message, and it names the stage.
- Root cause: filtered-without-replacement
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “a successful run > stores one completion message naming the stage, whatever the runner's summary says”
  - With the bug back: `Counterexample: [" ","",false]`

### 9164bb9f-1: Codex tries to nest a sandbox inside the provider sandbox

- Fix: [`9164bb9f`](https://github.com/anantjain-xyz/wallie-dev/commit/9164bb9f90ae3f9cf0695c663321dca872dfeb3d) ([#139](https://github.com/anantjain-xyz/wallie-dev/pull/139))
- Invariant: Every Codex command turns off Codex's inner sandbox and works in the sandbox's checkout.
- Root cause: wrong-cli-flags
- Test: `src/lib/agent-runner/codex.invariants.test.ts`, “the Codex command line > turns off the inner sandbox and works in the sandbox's checkout for every configuration”
  - With the bug back: `Counterexample: [{"effort":undefined,"kind":"personal","late":false,"model":".","servers":0,"type":"platform_api_key"},"/vercel/sandbox"]`

### 93887585-3: Checkpoint test raced git background maintenance

- Fix: [`93887585`](https://github.com/anantjain-xyz/wallie-dev/commit/938875854ac3ebf6a03cb8e0229c843237ae1181) ([#628](https://github.com/anantjain-xyz/wallie-dev/pull/628))
- Invariant: Every literal git fetch or pull in a test or fixture file turns automatic maintenance off in the same call, except the 14 listed sites (a mock, a permission name, and twelve real fetches that predate the rule).
- Root cause: background-process-race
- Test: `src/lib/verification/test-git-fetch-maintenance.invariants.test.ts`, “git fetches in tests > every git fetch or pull a test runs turns background maintenance off, outside the listed older sites”
  - With the bug back: `AssertionError: expected [ Array(1) ] to deeply equal []`
- Note: The race itself depends on the Git version and timing, so the test enumerates every fetch literal from the syntax tree; one it cannot tie to a call counts as a violation. The unrestricted rule is false at HEAD: twelve older real fetches have no opt-out and are listed by file and count.

### 93d67a05-1: Sandbox id lost when an attempt was aborted during acquisition

- Fix: [`93d67a05`](https://github.com/anantjain-xyz/wallie-dev/commit/93d67a053b3a3bfd2b14906eb40753a4e9ab76a5) ([#775](https://github.com/anantjain-xyz/wallie-dev/pull/775))
- Invariant: A sandbox the provider created has its id recorded before a cancellation is honored, at whatever step the cancellation comes, and is then stopped. In a pipeline attempt aborted before or after delivery, the id is saved on the run, or in the late-sandbox record if the run was already canceled.
- Root cause: leaked-resource
- Test: `src/lib/sandbox/lifecycle.invariants.test.ts`, “a sandbox the provider created > has its id recorded before a cancellation is honored, whenever that comes, and is then stopped”
  - With the bug back: `Counterexample: ["vercel",-1,"stops"]`
- Test: `src/lib/pipeline/processor-sandbox-acquisition.invariants.test.ts`, “the sandbox of an attempt > has its id recorded for cleanup even if the attempt was aborted before the provider delivered it”
  - With the bug back: `Counterexample: ["00000000-0000-1000-8000-000000000000","before delivery",false]`

### 9411e1b4-1: Manual retry can run with feedback read before the attempt was claimed

- Fix: [`9411e1b4`](https://github.com/anantjain-xyz/wallie-dev/commit/9411e1b4c5bae9c70c84dd5ad1f2fbfc313e3d56) ([#690](https://github.com/anantjain-xyz/wallie-dev/pull/690))
- Invariant: For every trigger and every change of the stored feedback batch or note at the moment the attempt starts, the prompt shows the feedback that applies to the job after the start and none of the earlier text.
- Root cause: stale-read-before-claim
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the stage prompt > uses the feedback bound to the job once the attempt has started, not what was stored before”
  - With the bug back: `Counterexample: ["manual_run",{"batch":false,"note":true,"text":"aaa"},{"batch":false,"note":false,"text":"aaa"}]`

### 9675f38a-3: Sandbox attached after a cancel keeps running

- Fix: [`9675f38a`](https://github.com/anantjain-xyz/wallie-dev/commit/9675f38a247eea98ff90e6ceba8828acf474cf6a) ([#198](https://github.com/anantjain-xyz/wallie-dev/pull/198))
- Invariant: For every step of sandbox setup at which a cancel lands, the canceled run never receives a sandbox id afterwards, and every sandbox created is stopped or retained by the database for recovery.
- Root cause: check-then-act-race
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “a sandbox whose run is canceled while it is created > is never attached to the ended run and is stopped or kept for recovery (vercel)”
  - With the bug back: `AssertionError: canceled before rpc begin_workspace_resource_operation: expected { workspace_id: 'ws-1', …(12) } to match object { Object (sandbox_id, status) }`
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “a sandbox whose run is canceled while it is created > is never attached to the ended run and is stopped or kept for recovery (fake)”
  - With the bug back: `AssertionError: canceled before rpc begin_workspace_resource_operation: expected { workspace_id: 'ws-1', …(12) } to match object { Object (sandbox_id, status) }`

### 9675f38a-4: Linear-driven cancel does not stop the sandbox

- Fix: [`9675f38a`](https://github.com/anantjain-xyz/wallie-dev/commit/9675f38a247eea98ff90e6ceba8828acf474cf6a) ([#198](https://github.com/anantjain-xyz/wallie-dev/pull/198))
- Invariant: For user cancel, the idempotent cancel command, archive and a Linear status that archives the session: every run canceled by that action that has a sandbox and a still-connected provider gets a stop request, even when another stop fails, and no other sandbox does.
- Root cause: cleanup-skipped
- Test: `src/lib/pipeline/cancel.invariants.test.ts`, “session cancellation cleanup > requests a stop for the sandbox of every run it canceled whose provider is still connected, and no other (Linear status)”
  - With the bug back: `Counterexample: [[{"status":"queued","sandbox_provider":"vercel","sandbox_id":"sandbox-0"}],["vercel"],[]]`

### a89e53b4-2: Abort after checkpoint adoption hid the committed publication

- Fix: [`a89e53b4`](https://github.com/anantjain-xyz/wallie-dev/commit/a89e53b4262466fcf0f9178140c67c1f148179d2) ([#1047](https://github.com/anantjain-xyz/wallie-dev/pull/1047))
- Invariant: At whatever instant the caller aborts, publishSessionCheckpoint returns "adopted" if the publication row has been adopted, and fails otherwise.
- Root cause: abort-hides-committed-outcome
- Test: `src/lib/pipeline/checkpoint-publication.invariants.test.ts`, “checkpoint publication > reports an adopted checkpoint as adopted at whatever instant the caller aborts”
  - With the bug back: `AssertionError: abort after 27 microtasks: expected Error: Attempt deadline. to be 'adopted' // Object.is equality`

### a9aadc5f-1: Retries ran against whatever the default branch had become

- Fix: [`a9aadc5f`](https://github.com/anantjain-xyz/wallie-dev/commit/a9aadc5f693232f8e48d7a159653f7e3efaf5b7e) ([#570](https://github.com/anantjain-xyz/wallie-dev/pull/570))
- Invariant: For every sequence of default-branch moves (forward, backward or to unrelated history) between two or three attempts of one job, the agent of each attempt starts on the commit the first attempt started from.
- Root cause: moving-reference-not-pinned
- Test: `src/lib/pipeline/processor-attempt.invariants.test.ts`, “the source of a job's attempts > is the commit the first attempt started from, however the default branch moves before each retry”
  - With the bug back: `Counterexample: [[0,1]]`

### ab74360e-1: Cursor artifacts contain progress chatter

- Fix: [`ab74360e`](https://github.com/anantjain-xyz/wallie-dev/commit/ab74360ed7f915254465b58f3ecdc1d882a40318) ([#434](https://github.com/anantjain-xyz/wallie-dev/pull/434))
- Invariant: The artifact of a successful Cursor run whose result has text is exactly that text, whatever Cursor narrated before.
- Root cause: wrong-output-source
- Test: `src/lib/pipeline/processor-agent-runners.invariants.test.ts`, “a Cursor run > publishes exactly Cursor's result as the artifact, whatever it narrated before”
  - With the bug back: `Counterexample: [["aa"],"# aa\n\naa",{"cuts":[],"finalNewline":false}]`

### ab8c5f8e-1: Retry sandboxes were still set up from the current default branch

- Fix: [`ab8c5f8e`](https://github.com/anantjain-xyz/wallie-dev/commit/ab8c5f8eb9694800d1809fa5812aa93cf5a30d24) ([#572](https://github.com/anantjain-xyz/wallie-dev/pull/572))
- Invariant: On every sandbox provider, whether the default branch is unchanged, moved, rewritten, renamed or deleted, a session sandbox requested at a pinned commit (with or without its retained ref) runs its setup commands on that commit and ends on the session branch at it. A pipeline attempt whose job has a pinned Git input requests its sandbox at exactly that commit and ref, and at the default branch only when nothing is pinned. The attempt then keeps the base branch its job was pinned with, even if the default branch was renamed since.
- Root cause: stale-reference
- Test: `src/lib/sandbox/setup.invariants.test.ts`, “a session sandbox > pinned to a commit runs every setup command on that commit (daytona, default branch moved on)”
  - With the bug back: `AssertionError: expected Set{ '8081eaf3d84531cd326cc5e3a15a4f…' } to deeply equal Set{ '4904002fc0c4dea025a1a82e5e8ecf…' }`
- Test: `src/lib/sandbox/setup.invariants.test.ts`, “a session sandbox > pinned to a commit runs every setup command on that commit (vercel, default branch was deleted)”
  - With the bug back: `Error: warning: Could not find remote branch main to clone.`
- Test: `src/lib/pipeline/processor-sandbox-acquisition.invariants.test.ts`, “the sandbox of an attempt > is requested at the job's pinned commit whatever the default branch is now, and at the default branch only when nothing is pinned”
  - With the bug back: `Counterexample: [{"base":"main","ref":false,"sha":"0a00000aaaa0a000a00aa0aa0aaaaa0aaaaaa00a"},null]`
- Test: `src/lib/pipeline/processor-sandbox-acquisition.invariants.test.ts`, “the sandbox of an attempt > keeps the base branch its job was pinned with, even if the default branch was renamed since”
  - With the bug back: `Counterexample: ["main","develop"]`

### ab8c5f8e-2: Listing Vercel sandboxes always failed because the page size exceeded the provider limit

- Fix: [`ab8c5f8e`](https://github.com/anantjain-xyz/wallie-dev/commit/ab8c5f8eb9694800d1809fa5812aa93cf5a30d24) ([#572](https://github.com/anantjain-xyz/wallie-dev/pull/572))
- Invariant: For every number of sandboxes, every Vercel driver call that lists (running list, source check, reservation lookup, validation) requests a page size from 1 to 50, and the running list and source check reach every sandbox.
- Root cause: provider-limit-exceeded
- Test: `src/lib/sandbox/vercel.invariants.test.ts`, “Vercel sandbox listing > never asks for a page the API rejects and still finds every sandbox, for every driver call that lists”
  - With the bug back: `Counterexample: [0,0]`

### ab8c5f8e-3: The local fake sandbox wrote Git credentials into the checkout or the shared temp directory

- Fix: [`ab8c5f8e`](https://github.com/anantjain-xyz/wallie-dev/commit/ab8c5f8eb9694800d1809fa5812aa93cf5a30d24) ([#572](https://github.com/anantjain-xyz/wallie-dev/pull/572))
- Invariant: Unscripted commands of a local fake sandbox run with a home directory that is outside the checkout, is used by no other sandbox, and is deleted by stop().
- Root cause: leaked-state
- Test: `src/lib/sandbox/fake.invariants.test.ts`, “a command the local fake sandbox has no script for > gets a home directory that only its sandbox uses, outside the checkout, and that stop deletes”
  - With the bug back: `Counterexample: [[["default"],["default"]]]`

### b6858fad-1: Overlapping retries wrote to the same Git branch

- Fix: [`b6858fad`](https://github.com/anantjain-xyz/wallie-dev/commit/b6858fade7a643a70d5288053b2045282d2f4780) ([#537](https://github.com/anantjain-xyz/wallie-dev/pull/537))
- Invariant: For every two different (session, job, attempt) executions with UUID ids and kebab-case stage slugs, buildStageBranchName returns different names made only of characters Git accepts.
- Root cause: identity-key-too-coarse
- Test: `src/lib/pipeline/branch-name.invariants.test.ts`, “stage branch names > gives any two different session, job and attempt combinations different valid Git branches”
  - With the bug back: `Counterexample: [["job","job"],["00000000-0000-1000-8000-000000000000","00000000-0000-1000-8000-000000000000"],["00000000-0000-1000-8000-000000000000","00000000-0000-1000-8000-000000000000"],[{"stage":0,"session":0,"job…`

### bb1dc9ec-1: Agent can use the entire attempt deadline and leave no time to save its work

- Fix: [`bb1dc9ec`](https://github.com/anantjain-xyz/wallie-dev/commit/bb1dc9ecd1be781797217d24adc0f519befe7542) ([#930](https://github.com/anantjain-xyz/wallie-dev/pull/930))
- Invariant: For every attempt with time left, now &lt;= agent deadline &lt;= validation deadline &lt;= attempt deadline; with 6 s or more left at least 1 s is held for finalization (and more for validation when the stage validates), and from 30 minutes up the reserves are exactly 2 and 10 minutes. For every attempt of 1 minute to 3 hours, processPipelineJob stops an agent that is still working when that reserve begins.
- Root cause: no-reserved-cleanup-time
- Test: `src/lib/pipeline/attempt-handoff.invariants.test.ts`, “attempt deadline reserve > ends the agent before validation and validation before the deadline, for every remaining time and profile”
  - With the bug back: `Counterexample: [0,1800000,false]`
- Test: `src/lib/pipeline/processor-attempt.invariants.test.ts`, “an agent that is still working when time to save its work must begin > is stopped with a sixth of the attempt or two minutes left, or a third or ten minutes when the stage validates, even if it ignores abort”
  - With the bug back: `Counterexample: [60000,false,false,1000,0]`

### bb1dc9ec-2: Incomplete or failed required validation still adopts the checkpoint

- Fix: [`bb1dc9ec`](https://github.com/anantjain-xyz/wallie-dev/commit/bb1dc9ecd1be781797217d24adc0f519befe7542) ([#930](https://github.com/anantjain-xyz/wallie-dev/pull/930))
- Invariant: With a handoff deadline, validateCheckpoint returns a checkpoint if and only if the plan was read and pinned, every command ran, the checkout stayed clean and unchanged, the evidence and browser receipts were saved, and every required command, report and browser screenshot is present, whether the plan or the policy requires it; otherwise it rejects with AttemptHandoffError.
- Root cause: swallowed-error
- Test: `src/lib/validation-evidence/service.invariants.test.ts`, “validateCheckpoint in an attempt with a handoff deadline > returns a checkpoint if and only if validation completed and every required command, report and browser screenshot is there”
  - With the bug back: `Counterexample: [[{"exitCode":1,"reports":[],"requiredByPolicy":false,"timeoutSeconds":1}],undefined,{"capture":"failed","recorded":false,"requiredBy":"nobody"}]`

### bb1dc9ec-4: Source reported durable before its database record exists

- Fix: [`bb1dc9ec`](https://github.com/anantjain-xyz/wallie-dev/commit/bb1dc9ecd1be781797217d24adc0f519befe7542) ([#930](https://github.com/anantjain-xyz/wallie-dev/pull/930))
- Invariant: For every bundle checkpoint and every outcome of its upload and database call, onDurable runs exactly when the call returned true, once, right after it, and a preservation error says the sandbox is retained, never that a durable checkpoint is.
- Root cause: success-reported-before-commit
- Test: `src/lib/pipeline/source-delivery.invariants.test.ts`, “a prepared source bundle > is reported durable exactly when its database record was confirmed, and a refused record says the sandbox is retained”
  - With the bug back: `Counterexample: [{"bytes":Uint8Array.from([0]),"upload":"stored","recorded":{"data":true,"error":null},"abortDuring":undefined}]`

### bb1dc9ec-5: Execution budget RPCs are not bounded by the attempt signal

- Fix: [`bb1dc9ec`](https://github.com/anantjain-xyz/wallie-dev/commit/bb1dc9ecd1be781797217d24adc0f519befe7542) ([#930](https://github.com/anantjain-xyz/wallie-dev/pull/930))
- Invariant: For the execution budget lookup, every usage write and the final usage write of an attempt with a deadline, a call that stalls never keeps processPipelineJob running past that deadline, even if the transport ignores abort; and each call given a signal ends with the abort reason at the instant of the abort when the HTTP client honors it.
- Root cause: abort-signal-not-propagated
- Test: `src/lib/pipeline/processor-attempt.invariants.test.ts`, “the execution budget calls of an attempt > never hold it past its deadline, whichever of them stalls and even if the transport ignores abort”
  - With the bug back: `Counterexample: [0,"ignores abort",60000]`
- Test: `src/lib/pipeline/execution-budget.invariants.test.ts`, “execution budget calls given an attempt signal > end the budget lookup with the abort reason at the instant of the abort, unless the server answered first”
  - With the bug back: `Counterexample: [null,0]`
- Test: `src/lib/pipeline/execution-budget.invariants.test.ts`, “execution budget calls given an attempt signal > end the usage write with the abort reason at the instant of the abort, unless the server answered first”
  - With the bug back: `Counterexample: [null,0]`
- Test: `src/lib/pipeline/execution-budget.invariants.test.ts`, “execution budget calls given an attempt signal > end the final usage write with the abort reason at the instant of the abort, unless the server answered first”
  - With the bug back: `Counterexample: [null,0]`

### bb1dc9ec-6: Optional evidence is uploaded before required evidence

- Fix: [`bb1dc9ec`](https://github.com/anantjain-xyz/wallie-dev/commit/bb1dc9ecd1be781797217d24adc0f519befe7542) ([#930](https://github.com/anantjain-xyz/wallie-dev/pull/930))
- Invariant: When persistValidationEvidence has a finalization deadline, it uploads every required report and screenshot before any optional one, for every capture order and every set of storage failures.
- Root cause: priority-inversion
- Test: `src/lib/validation-evidence/service.invariants.test.ts`, “persistValidationEvidence before a finalization deadline > uploads every required report and screenshot before any optional one, in whatever order they were captured”
  - With the bug back: `Counterexample: [[{"id":"00000000-0000-1000-8000-000000000000","isStored":false,"required":false}],[{"id":"00000000-0000-1000-8000-000000000000","isStored":false,"required":false}]]`

### bb1dc9ec-8: Agent stream that ignores abort is not stopped at handoff

- Fix: [`bb1dc9ec`](https://github.com/anantjain-xyz/wallie-dev/commit/bb1dc9ecd1be781797217d24adc0f519befe7542) ([#930](https://github.com/anantjain-xyz/wallie-dev/pull/930))
- Invariant: For every agent iterator, including one whose next() or return() never settles or that ignores abort, consumption through observeAgent settles by the handoff deadline, and events that arrived earlier are delivered in order; processPipelineJob reads the runner that way, so an agent that goes silent and ignores abort never holds an attempt past its deadline.
- Root cause: abort-signal-not-propagated
- Test: `src/lib/pipeline/attempt-handoff.invariants.test.ts`, “agent stream at handoff > stops consuming any agent stream by the handoff deadline, even when next() or return() never settles”
  - With the bug back: `Counterexample: [{"gaps":[],"end":"ignores-abort-then-yields","close":"resolves","breakAfter":undefined,"budget":1}]`
- Test: `src/lib/pipeline/processor-attempt.invariants.test.ts`, “an agent that is still working when time to save its work must begin > is stopped with a sixth of the attempt or two minutes left, or a third or ten minutes when the stage validates, even if it ignores abort”
  - With the bug back: `Counterexample: [60000,false,false,1000,0]`

### bb1dc9ec-9: Timed-out validation command keeps running in the sandbox

- Fix: [`bb1dc9ec`](https://github.com/anantjain-xyz/wallie-dev/commit/bb1dc9ecd1be781797217d24adc0f519befe7542) ([#930](https://github.com/anantjain-xyz/wallie-dev/pull/930))
- Invariant: For every generated process tree of a validation command run with a handoff, no process that stayed in the command's process group survives after the command is canceled, reaches its own timeout or reaches the end of the window.
- Root cause: orphaned-child-process
- Test: `src/lib/validation-evidence/capture.invariants.test.ts`, “the processes of a validation command > all end, if they stayed in its process group, when the command is canceled, times out or reaches the end of the window”
  - With the bug back: `Counterexample: [{__proto__:null,"children":[{"children":[{"children":[],"ends":false,"ignoresTerm":true}],"ends":true,"ignoresTerm":true},{__proto__:null,"children":[{"children":[],"ends":false,"ignoresTerm":true}],"en…`

### bc3d6577-1: Untyped source checkpoint failure names no step or cause

- Fix: [`bc3d6577`](https://github.com/anantjain-xyz/wallie-dev/commit/bc3d65778b079fa30ba912c2a60a2c4bf804b2ad) ([#985](https://github.com/anantjain-xyz/wallie-dev/pull/985))
- Invariant: For every untyped capture or record failure (directory, script exit, transport error, malformed output, refused database call), the recorded failure names the preservation stage, the failing part and its exit code, error class or SQLSTATE, and contains none of the provider's or database's own text.
- Root cause: diagnostic-discarded
- Test: `src/lib/pipeline/source-checkpoint.invariants.test.ts`, “a capture that fails without a typed reason > is recorded with its stage, failing part and exit code or error class, and none of the sandbox's own text”
  - With the bug back: `Counterexample: ["secret aaaa00000000","TypeError","script",undefined,1]`
- Test: `src/lib/pipeline/source-checkpoint.invariants.test.ts`, “a capture that fails without a typed reason > names the step in which any git command of the real capture script failed, and repeats none of its output”
  - With the bug back: `Counterexample: [208,"kbin59272201"]`
- Test: `src/lib/pipeline/source-delivery.invariants.test.ts`, “a prepared source bundle > whose record is refused fails with the prepare stage and the database code, never the database's own text”
  - With the bug back: `Counterexample: [Uint8Array.from([0]),"stored","PGRST000","aaaaaaaa00000000"]`
- Test: `src/lib/pipeline/processor-source-preservation.invariants.test.ts`, “an attempt whose agent completed changed source > records which preservation stage failed, and none of the provider's own text”
  - With the bug back: `Counterexample: [["exec mkdir","capture"],"refused",{"events":[{"finalOutput":"The deliverable","summary":"Done","taskComplete":true,"type":"completion"}],"faults":(_name, index) => faults[index],"publication":"adopted"…`
- Note: The step names are checked against the real script with each git command failing in turn. Also covered at the record call in src/lib/pipeline/source-delivery.invariants.test.ts and through a whole attempt in src/lib/pipeline/processor-source-preservation.invariants.test.ts.

### bca957c7-1: Source-capture cleanup had no timeout

- Fix: [`bca957c7`](https://github.com/anantjain-xyz/wallie-dev/commit/bca957c70d22de281a29bcdf46e07e07580c4373) ([#622](https://github.com/anantjain-xyz/wallie-dev/pull/622))
- Invariant: For every way a source capture ends (success, refused directory, failed script, bad output), capture settles within ten seconds even if starting or finishing the cleanup command only ends when its signal aborts.
- Root cause: unbounded-wait
- Test: `src/lib/pipeline/source-checkpoint.invariants.test.ts`, “cleanup after capture > capture settles within ten seconds of its last step when the cleanup command never returns”
  - With the bug back: `Counterexample: ["nothing",false,false,false,1,"a0aaaa000aaaa0aaaa0aa0aaa0aaa00aa00aa0a0","0a00a0aaaa000a000a000a00aa000a0aa0aa0000"]`
- Note: Checked against a fake clock; the sandbox is assumed to honour an abort signal, as the provider adapters do. The other removal commands (retry-checkpoint-git.ts, run-environment.ts, scoped-credentials.ts, replay-sandbox.ts, join-validation-source.ts, qualified-sandbox-binding.ts) were read and all pass an abort signal or a deadline.

### bcd766c8-3: Claude runner ignored the configured model

- Fix: [`bcd766c8`](https://github.com/anantjain-xyz/wallie-dev/commit/bcd766c8b3b1b477e43db89fd3633881f026ac74) ([#107](https://github.com/anantjain-xyz/wallie-dev/pull/107))
- Invariant: Every agent CLI launched by a runner gets exactly the configured model in its arguments.
- Root cause: config-not-forwarded
- Test: `src/lib/agent-runner/runner-launch.invariants.test.ts`, “the launch of an agent CLI > passes claude-code exactly the configured model”
  - With the bug back: `Counterexample: ["claude-opus-5-5x",false]`

### c4f1053b-4: Cancel and archive parked the session after provider awaits

- Fix: [`c4f1053b`](https://github.com/anantjain-xyz/wallie-dev/commit/c4f1053b441b64d987036386076067808c9c7bf5) ([#541](https://github.com/anantjain-xyz/wallie-dev/pull/541))
- Invariant: For user cancel, the idempotent cancel command, archive and a Linear status that archives the session: every canceled run is terminal before the first provider call, and a job, run and session phase the user restarts before any later database request or sandbox stop of that action are left unchanged and unstopped.
- Root cause: stale-write-after-await
- Test: `src/lib/pipeline/cancel.invariants.test.ts`, “session cancellation cleanup > never changes or stops work the user restarts at any request after the cancel took effect (cancel)”
  - With the bug back: `Counterexample: [[{"status":"queued","sandbox_provider":"vercel","sandbox_id":"sandbox-0"}],0,"queued"]`
- Test: `src/lib/pipeline/cancel.invariants.test.ts`, “session cancellation cleanup > never changes or stops work the user restarts at any request after the cancel took effect (archive)”
  - With the bug back: `Counterexample: [[{"status":"queued","sandbox_provider":"vercel","sandbox_id":"sandbox-0"}],0,"queued"]`

### c4f1053b-8: Stopping an already gone sandbox was reported as a failure

- Fix: [`c4f1053b`](https://github.com/anantjain-xyz/wallie-dev/commit/c4f1053b441b64d987036386076067808c9c7bf5) ([#541](https://github.com/anantjain-xyz/wallie-dev/pull/541))
- Invariant: On every provider, stopping a sandbox by id succeeds when the provider says the sandbox is gone, rejects on every other error status, and never connects to or resumes the sandbox.
- Root cause: wrong-api-semantics
- Test: `src/lib/sandbox/index.invariants.test.ts`, “stopping a sandbox by id > succeeds on e2b when the provider says it is gone, fails on every other error status, and never resumes it”
  - With the bug back: `AssertionError: expected [ 'delete 404: failed' ] to deeply equal []`
- Test: `src/lib/sandbox/index.invariants.test.ts`, “stopping a sandbox by id > succeeds on vercel when the provider says it is gone, fails on every other error status, and never resumes it”
  - With the bug back: `AssertionError: expected [ 'look up 404: failed', …(3) ] to deeply equal []`

### ca5eb529-1: A PR first seen closed was recorded as closed even when the fenced re-read said merged

- Fix: [`ca5eb529`](https://github.com/anantjain-xyz/wallie-dev/commit/ca5eb529b654bdc55c115a46b49f8d9f1daffd48) ([#700](https://github.com/anantjain-xyz/wallie-dev/pull/700))
- Invariant: For every pair of earlier and fenced pull request observations, the receipt records the fenced one when the earlier one was open or the fenced one is a qualified merge (not a draft, with its commit, merged no later than its update time) that is not older; otherwise it keeps the earlier terminal one.
- Root cause: stale-derived-state
- Test: `src/lib/pipeline/canonical-pr-publisher.invariants.test.ts`, “canonical pull request publication > records the fenced observation when the earlier one was open or the fenced one is a merge no older, and otherwise keeps the earlier one”
  - With the bug back: `Counterexample: [{"number":17,"html_url":"https://github.com/acme/app/pull/17","state":"closed","draft":false,"merged_at":null,"merge_commit_sha":null,"updated_at":"2026-11-05T12:10:00.000Z","body":"","head":{"ref":"wal…`

### cc80dc46-1: An agent stopped at the cutoff lost its uncommitted work

- Fix: [`cc80dc46`](https://github.com/anantjain-xyz/wallie-dev/commit/cc80dc46580a84ee012b6d54878bc8801dad6942) ([#1034](https://github.com/anantjain-xyz/wallie-dev/pull/1034))
- Invariant: For every combination of committed, late and uncommitted edits at the agent cutoff, the Retry checkpoint holds the whole tree when the runner confirmed it stopped, and the last committed backup when the runner reported a failed stop or never answered.
- Root cause: work-lost-on-timeout
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “an agent stopped at its cutoff > leaves its whole tree for Retry once it confirmed it stopped, and otherwise the last committed backup”
  - With the bug back: `Counterexample: [{"early":"a","late":"","uncommitted":"a"},"confirms"]`
- Test: `supabase/tests/attempt_progress_invariants.sql`, “Retry keeps the snapshot of an attempt that was cut off, and otherwise only the committed backup”
  - With the bug back: `have: {"agent timeout, backup t","agent timeout, backup f"} want: NULL`

### cef80b59-2: Stopping an already stopped Vercel sandbox failed

- Fix: [`cef80b59`](https://github.com/anantjain-xyz/wallie-dev/commit/cef80b592e468ea6964e3aeb0f41321bc09f03c4) ([#569](https://github.com/anantjain-xyz/wallie-dev/pull/569))
- Invariant: For every HTTP status from 400 to 599 on lookup or on stop, stopping a Vercel sandbox by id resolves if the status is 404 or 410 and rejects otherwise.
- Root cause: idempotent-cleanup-error
- Test: `src/lib/sandbox/vercel.invariants.test.ts`, “Vercel sandbox stop > resolves when lookup or stop answers 404 or 410 and rejects on every other error status”
  - With the bug back: `AssertionError: lookup answered 410: expected 'rejected' to be 'stopped' // Object.is equality`

### cfa1705e-1: Artifact created from runner bookkeeping

- Fix: [`cfa1705e`](https://github.com/anantjain-xyz/wallie-dev/commit/cfa1705e830c2dc9332c4479ef3261982d4b3731) ([#125](https://github.com/anantjain-xyz/wallie-dev/pull/125))
- Invariant: For every completed event stream without a non-blank final output, no artifact is created and the stage fails once, without a retry, saying it supplied no final deliverable.
- Root cause: fallback-masks-failure
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the agent's output > without a deliverable fails the stage for missing output, whatever the runner's summaries say”
  - With the bug back: `Counterexample: [[],{"finalOutput":undefined,"summary":"aaa","taskComplete":true,"type":"completion"}]`

### d48bd775-2: Runner usage malformed, incomplete or lost on failed runs

- Fix: [`d48bd775`](https://github.com/anantjain-xyz/wallie-dev/commit/d48bd775244ef2441fe2c1af55b44fdafb716674) ([#601](https://github.com/anantjain-xyz/wallie-dev/pull/601))
- Invariant: Reported usage is the exact sum of the counts of every step, or absent when a step has no counts or an invalid one; an absent cache count (or null, for Claude Code and OpenCode) means no cache use; a failed run reports the same usage.
- Root cause: invalid-number-coerced-to-zero
- Test: `src/lib/agent-runner/usage.invariants.test.ts`, “reported usage > is the exact sum of valid counts, or absent when any step has none, in failed runs too”
  - With the bug back: `Counterexample: ["opencode",[{"input":0,"output":0,"cacheRead":undefined,"cacheWrite":1}],"success"]`

### d49fbc2e-1: Source delivery never disposed its sandbox client

- Fix: [`d49fbc2e`](https://github.com/anantjain-xyz/wallie-dev/commit/d49fbc2e22cf043879c2e0a97a5ba399736faf5f) ([#780](https://github.com/anantjain-xyz/wallie-dev/pull/780))
- Invariant: For every provider, delivery or retained-ref read, and failing step (command, upload, stop, settlement or the disposal itself), the acquired sandbox handle is disposed exactly once by the time the operation settles.
- Root cause: resource-not-disposed
- Test: `src/lib/pipeline/source-delivery-sandbox.invariants.test.ts`, “the sandbox a source delivery uses > is disposed exactly once by the time delivery settles, whichever command, upload, stop, settlement or disposal fails”
  - With the bug back: `Counterexample: [{"provider":"vercel","operation":"push","failingCall":99,"failsBy":"exit","stopFails":false,"settleFails":false,"disposeFails":false}]`

### d9f058c4-1: Restarting Codex sign-in leaked the previous sandbox

- Fix: [`d9f058c4`](https://github.com/anantjain-xyz/wallie-dev/commit/d9f058c45077dd8a898e31203ecb641728b6243d) ([#291](https://github.com/anantjain-xyz/wallie-dev/pull/291))
- Invariant: For every flow with a stored provider and workspace whose connection can be loaded, and every way it ends (canceled, deleted, polled after expiry, or replaced or expired by a new sign-in from another workspace), its sandbox is stopped once with the credentials of its own workspace and provider.
- Root cause: missing-credential-propagation
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the sandbox of a device sign-in flow > is stopped with its own workspace's credentials when the flow is canceled, deleted, expired or replaced”
  - With the bug back: `Counterexample: ["vercel","replaced by a new sign-in","starting","live"]`

### d9f058c4-2: Codex sign-in created a sandbox before recording the flow

- Fix: [`d9f058c4`](https://github.com/anantjain-xyz/wallie-dev/commit/d9f058c45077dd8a898e31203ecb641728b6243d) ([#291](https://github.com/anantjain-xyz/wallie-dev/pull/291))
- Invariant: For every database call and every sandbox call except the stop itself during start at which the process could crash, the call could fail, or the flow could be canceled, every running sandbox belongs to an already stored flow row, and once start returns every running sandbox is named by a row's sandbox id.
- Root cause: create-before-record
- Test: `src/lib/codex/device-auth.invariants.test.ts`, “the sandbox of a device sign-in flow > always belongs to a stored flow, and is stopped or named by it once start returns”
  - With the bug back: `AssertionError: expected [ …(80) ] to deeply equal []`
- Note: Every call position is enumerated for a failure and a cancel, with a running, finished and failed login command.

### de94f57a-2: Failed Claude Code results were published as completed artifacts

- Fix: [`de94f57a`](https://github.com/anantjain-xyz/wallie-dev/commit/de94f57a62116af9bc91e778456c626299a3755e) ([#558](https://github.com/anantjain-xyz/wallie-dev/pull/558))
- Invariant: A Claude Code run is a completed task only when a success result was seen, no result failed and the exit code is 0; and a stage publishes only if the agent's last completion says the task is complete.
- Root cause: error-treated-as-success
- Test: `src/lib/agent-runner/claude-code.invariants.test.ts`, “the Claude Code event stream > is a completed task only when a success result was seen, no result failed and the exit code is 0”
  - With the bug back: `Counterexample: [[],[{"failed":true,"line":"{\"is_error\":true,\"result\":\"aa\",\"subtype\":\"success\",\"type\":\"result\"}","output":"aa"}],0,{"cuts":[],"finalNewline":false}]`
- Test: `src/lib/pipeline/processor-agent-runners.invariants.test.ts`, “a stage > publishes nothing unless the agent's last completion says the task is complete”
  - With the bug back: `Counterexample: [[{"finalOutput":"aa","summary":"aa","taskComplete":true,"type":"completion"},{"finalOutput":"aa","summary":"aa","taskComplete":false,"type":"completion"}]]`

### de94f57a-3: Only the first block of a Claude message was recorded

- Fix: [`de94f57a`](https://github.com/anantjain-xyz/wallie-dev/commit/de94f57a62116af9bc91e778456c626299a3755e) ([#558](https://github.com/anantjain-xyz/wallie-dev/pull/558))
- Invariant: A Claude Code assistant message yields one event per non-empty text or tool block, in order.
- Root cause: early-return-drops-items
- Test: `src/lib/agent-runner/claude-code.invariants.test.ts`, “the Claude Code event stream > yields one event per non-empty text or tool block of an assistant message, in order”
  - With the bug back: `Counterexample: [[{"event":{"text":"aa","type":"progress"},"wire":{"text":"aa","type":"text"}},{"event":{"callId":"call-1","input":"{}","tool":"Bash","type":"tool_use"},"wire":{"id":"call-1","input":{},"name":"Bash","ty…`

### de94f57a-5: A failed agent settings read ran the stage with the default provider

- Fix: [`de94f57a`](https://github.com/anantjain-xyz/wallie-dev/commit/de94f57a62116af9bc91e778456c626299a3755e) ([#558](https://github.com/anantjain-xyz/wallie-dev/pull/558))
- Invariant: loadWorkspaceAgentConfig rejects on every database error; defaults apply only to settings that a successful read omits.
- Root cause: error-treated-as-default
- Test: `src/lib/agent-runner/workspace-config.invariants.test.ts`, “loadWorkspaceAgentConfig > rejects on every database error and uses defaults only for settings a successful read omits”
  - With the bug back: `Counterexample: [{"message":""},null,"00000000-0000-1000-8000-000000000000"]`

### de94f57a-6: Documented repository variables rendered blank in stage prompts

- Fix: [`de94f57a`](https://github.com/anantjain-xyz/wallie-dev/commit/de94f57a62116af9bc91e778456c626299a3755e) ([#558](https://github.com/anantjain-xyz/wallie-dev/pull/558))
- Invariant: For every template variable documented in docs/architecture/agent-harness.md and every repository, default branch, title, prompt, feedback, previous artifact and rejection count of a session on a live pipeline, the prompt the processor gives the agent renders that variable with the session's own value.
- Root cause: documented-variable-not-wired
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the stage prompt > renders every documented template variable with the session's own value”
  - With the bug back: `Counterexample: [["aaaaaaaaaaaa","aaaaaaaaaaba","aaaaaaaaaaab","aaaaaaaaaaac","aaaaaaaaaaad","aaaaaaaaaabb","aaaaaaaaaaae"],0]`

### e9e5312d-3: GitHub 422 details are not read from errors[]

- Fix: [`e9e5312d`](https://github.com/anantjain-xyz/wallie-dev/commit/e9e5312db9d33cfde0cc243ef35297c5b7556b0a) ([#182](https://github.com/anantjain-xyz/wallie-dev/pull/182))
- Invariant: A 422 answer to pull request creation is a definite refusal (safe to retry) exactly when the message is "Validation Failed", errors[] is not empty and every entry is a recognized refusal; an "already exists" or unknown entry anywhere makes the outcome uncertain.
- Root cause: nested-error-ignored
- Test: `src/lib/pipeline/canonical-pr-api.invariants.test.ts`, “pull request creation refused with HTTP 422 > is a definite refusal exactly when GitHub reports Validation Failed and every errors[] entry proves one”
  - With the bug back: `Counterexample: [[{"entry":{"resource":"PullRequest","code":"missing","field":"head"},"proves":true}],"Validation Failed"]`

### ea034db8-1: Stage failure messages are stored and logged without redacting secrets

- Fix: [`ea034db8`](https://github.com/anantjain-xyz/wallie-dev/commit/ea034db897ef643ead83f1243d099dbcb68566b1) ([#665](https://github.com/anantjain-xyz/wallie-dev/pull/665))
- Invariant: For every error thrown or reported while a stage runs, the stored failure message and run diagnostic never contain the repository token, a workspace secret or an agent credential, and the sandbox stop log never contains a workspace secret or an agent credential, wherever the value appears in the error.
- Root cause: secret-in-error-message
- Test: `src/lib/pipeline/processor.invariants.test.ts`, “the reported failure > and the sandbox stop log never contain a secret the run holds, wherever it appears in an error”
  - With the bug back: `Counterexample: [["0aAa0AA0a000","A0aa0AaAaAaA","A00000Aa0A00","0AA0aaAA0A0A"],["aaa"],false]`

### eabaf3e5-1: Unknown credentials kept in stderr and tool input

- Fix: [`eabaf3e5`](https://github.com/anantjain-xyz/wallie-dev/commit/eabaf3e51883e7fed81c2d360ef91d601eb83b90) ([#639](https://github.com/anantjain-xyz/wallie-dev/pull/639))
- Invariant: A bounded excerpt in a runner event never contains part of an unregistered credential that has a recognizable shape or is the value of a secret-named tool-input field, wherever the cut falls.
- Root cause: missing-redaction
- Test: `src/lib/agent-runner/safety.invariants.test.ts`, “runner excerpts > never contain part of an unregistered credential, wherever the excerpt is cut”
  - With the bug back: `Counterexample: [(value) => 'sb_${value}',"NNYJGLPZL67QXUZJ7T01QGRN8CS",460,9,null]`
- Note: Claude tool input is forwarded uncut and redacted in src/lib/pipeline/run-events.ts, so for Claude the test covers stderr only.

### f0ffe04a-1: A review could open before its code had reached GitHub

- Fix: [`f0ffe04a`](https://github.com/anantjain-xyz/wallie-dev/commit/f0ffe04a4e0b0c0893647bceb16a209cbdf08297) ([#575](https://github.com/anantjain-xyz/wallie-dev/pull/575))
- Invariant: For every sequence of publication retries with failed or lost responses at any step, and every earlier or concurrent content of the retained ref, the publication of a code checkpoint is adopted only when that ref holds exactly the checkpoint commit.
- Root cause: state-advanced-before-side-effect
- Test: `src/lib/pipeline/checkpoint-publication.invariants.test.ts`, “checkpoint publication > moves a session to review only once the retained ref holds exactly the checkpoint commit”
  - With the bug back: `Counterexample: [[],"absent"]`

### f0ffe04a-2: Prompts and credentials could be committed to the customer's repository

- Fix: [`f0ffe04a`](https://github.com/anantjain-xyz/wallie-dev/commit/f0ffe04a4e0b0c0893647bceb16a209cbdf08297) ([#575](https://github.com/anantjain-xyz/wallie-dev/pull/575))
- Invariant: For every new file that git does not ignore at a reserved runtime path, whether untracked, staged, committed or reverted since the base, and for every registered value of at least 8 characters copied raw, URL-encoded or JSON-escaped into a new file (also one reverted since), or raw into a file name or commit message, capture is refused with UnsafeRuntimeCheckpointError.
- Root cause: secret-in-committed-output
- Test: `src/lib/pipeline/source-checkpoint.invariants.test.ts`, “runtime material in a source checkpoint > a new file at any reserved runtime path is refused, untracked, staged, committed or reverted, and ordinary paths are not”
  - With the bug back: `Counterexample: [["prompt.txt","auth.json","codex/auth.json","data/opencode/auth.json","p71fj/.git-credentials",".env",".env.local",".env.production.local","ecm/ux/.wallie-runner-copy/izona","da06io/wallie-codex-x/izona…`
- Test: `src/lib/pipeline/source-checkpoint.invariants.test.ts`, “runtime material in a source checkpoint > a registered value of 8 or more characters is refused raw, URL-encoded or JSON-escaped, in any new file, name or commit”
  - With the bug back: `Counterexample: ["kéarguments7Z","arguments","raw",[Uint8Array.from([150,242,204,92,75,233,92,203,209]),Uint8Array.from([250,43,250])]]`
- Note: Two tests, one per guard; test_name lists both. An ignored file is not captured at all, so it is not refused.

### f163957d-2: Chromium failed for missing system libraries

- Fix: [`f163957d`](https://github.com/anantjain-xyz/wallie-dev/commit/f163957db21fb6af2ac7e3bc12632e6f20e37c8d) ([#119](https://github.com/anantjain-xyz/wallie-dev/pull/119))
- Invariant: For every hosted provider, agent CLI and checkout mode, when session setup succeeds Chromium is installed and every library in the test's list of 15 Chromium shared objects is provided by an installed package (dnf on Vercel, playwright install-deps elsewhere). Whether that list is complete is not covered.
- Root cause: missing-runtime-dependency
- Test: `src/lib/sandbox/setup-bootstrap.invariants.test.ts`, “session sandbox bootstrap > leaves every listed Chromium library installed next to the browser, for every provider, agent and checkout mode”
  - With the bug back: `AssertionError: vercel, codex, fresh-branch: expected 'libasound.so.2: cannot open shared ob…' to be '' // Object.is equality`

### f2da2c0e-2: Unreadable retry checkpoint was treated as no checkpoint

- Fix: [`f2da2c0e`](https://github.com/anantjain-xyz/wallie-dev/commit/f2da2c0e0ccab0a020d7423574cf15d16f046e50) ([#908](https://github.com/anantjain-xyz/wallie-dev/pull/908))
- Invariant: For every result of reading a Retry checkpoint, an error makes both the restore and the save reject with that read failure and touch no storage; the restore reports no checkpoint only for a successful empty read.
- Root cause: error-treated-as-absent
- Test: `src/lib/pipeline/retry-checkpoint.invariants.test.ts`, “reading a Retry checkpoint > fails a restore on every read error and starts clean only after a successful empty read”
  - With the bug back: `Counterexample: [{"data":null,"error":{"code":"PGRST202","message":""}}]`
- Test: `src/lib/pipeline/retry-checkpoint.invariants.test.ts`, “reading a Retry checkpoint > fails a save on every read error and stores the work after every successful read”
  - With the bug back: `Counterexample: [{"data":null,"error":{"code":"PGRST202","message":""}}]`

### f7c75696-1: Daytona setup depends on the log WebSocket

- Fix: [`f7c75696`](https://github.com/anantjain-xyz/wallie-dev/commit/f7c75696153e1d8c2e3128104e2cc8bf67916226) ([#935](https://github.com/anantjain-xyz/wallie-dev/pull/935))
- Invariant: Creating a Daytona session sandbox (fresh branch or checkpoint) and then reading its HEAD commit gives the same commit or the same error whether command-log WebSockets open, are refused, break or hang.
- Root cause: fragile-transport
- Test: `src/lib/sandbox/daytona.invariants.test.ts`, “preparing a Daytona session sandbox > and reading its source commit come to the same result whether log WebSockets open, are refused, break or hang”
  - With the bug back: `Counterexample: ["checkpoint",{"checkout":0,"probe":0,"setup":0,"start":1},0,"","refused"]`

### f7c75696-2: Raw Daytona errors can expose response bodies and URLs

- Fix: [`f7c75696`](https://github.com/anantjain-xyz/wallie-dev/commit/f7c75696153e1d8c2e3128104e2cc8bf67916226) ([#935](https://github.com/anantjain-xyz/wallie-dev/pull/935))
- Invariant: When a Daytona command request fails (session create, submit, status, output or log stream), the message of every error and warning the command produces consists of the operation, its route template and numeric HTTP and close codes. Of the SDK error only its name and status code are kept, not its text, cause or any other property. A log WebSocket that broke after it opened is only logged once and does not fail the command.
- Root cause: secret-leak
- Test: `src/lib/sandbox/daytona.invariants.test.ts`, “a failed Daytona command request > is reported, or only logged when an open log stream broke, with only the operation, its route and numeric codes, never the SDK's own text”
  - With the bug back: `Counterexample: ["buffered","create",new Error("https://22222-sandbox.proxy.test/?token=CANARY"),undefined]`

### f7c75696-3: Derived exitCode promise rejects without a handler

- Fix: [`f7c75696`](https://github.com/anantjain-xyz/wallie-dev/commit/f7c75696153e1d8c2e3128104e2cc8bf67916226) ([#935](https://github.com/anantjain-xyz/wallie-dev/pull/935))
- Invariant: A Daytona command whose status, output or log-stream request fails causes no unhandled promise rejection, whichever of exitCode, output() and logs() its caller reads, including none.
- Root cause: unhandled-rejection
- Test: `src/lib/sandbox/daytona.invariants.test.ts`, “a failed Daytona command request > never surfaces as an unhandled rejection, whichever members of the command handle its caller reads”
  - With the bug back: `Counterexample: ["status",[]]`

### f7c75696-4: Missing Daytona command id is accepted

- Fix: [`f7c75696`](https://github.com/anantjain-xyz/wallie-dev/commit/f7c75696153e1d8c2e3128104e2cc8bf67916226) ([#935](https://github.com/anantjain-xyz/wallie-dev/pull/935))
- Invariant: When Daytona answers a command submission without a non-empty string command id, running the command rejects as a failed submit, no status, output or log request is made for it, and its session is deleted.
- Root cause: unvalidated-response
- Test: `src/lib/sandbox/daytona.invariants.test.ts`, “a failed Daytona command request > ends at submission when the response carries no command id, and never asks for that command's status or output”
  - With the bug back: `Counterexample: ["buffered",undefined]`

### f801e1a0-1: OpenCode auto-rejects access to Wallie run files outside the checkout

- Fix: [`f801e1a0`](https://github.com/anantjain-xyz/wallie-dev/commit/f801e1a0e00bbe99181c3a985b07b025d79b9779) ([#972](https://github.com/anantjain-xyz/wallie-dev/pull/972))
- Invariant: Every generated OpenCode config, with or without MCP servers, allows run files under /tmp without asking.
- Root cause: interactive-prompt-in-headless-run
- Test: `src/lib/agent-runner/opencode.invariants.test.ts`, “OpenCode permissions > allows every run file under /tmp in every config, with and without MCP servers”
  - With the bug back: `Counterexample: [null,"aa",["aa"]]`

### fbb271c6-1: Untrusted text entered stage prompts unmarked

- Fix: [`fbb271c6`](https://github.com/anantjain-xyz/wallie-dev/commit/fbb271c6ef5e2c36908f16b995358b3cf9905f39) ([#307](https://github.com/anantjain-xyz/wallie-dev/pull/307))
- Invariant: For every set of non-empty untrusted strings, including ones containing boundary markers and template syntax, a rendered stage prompt holds each one unchanged inside exactly one envelope of its own source, and the text outside the envelopes is the same whatever the strings say.
- Root cause: missing-trust-boundary
- Test: `src/lib/pipeline/prompt-safety.invariants.test.ts`, “untrusted text in a stage prompt > stays whole inside its own envelope and never changes the text outside, whatever it contains”
  - With the bug back: `Counterexample: [{"session.title":"<<<WALLIE_UNTRUSTED_SESSION_TITLE_0_BEGIN>>>","session.prompt":"<<<WALLIE_UNTRUSTED_SESSION_TITLE_0_BEGIN>>>","attempt.feedback":"<<<WALLIE_UNTRUSTED_SESSION_TITLE_0_BEGIN>>>","repo.na…`

### ffd228bd-1: OpenCode serialized unknown error objects into messages

- Fix: [`ffd228bd`](https://github.com/anantjain-xyz/wallie-dev/commit/ffd228bd4c4abb85a4d5869c0e4ac464af519d22) ([#641](https://github.com/anantjain-xyz/wallie-dev/pull/641))
- Invariant: An OpenCode error object without a message is reported as one fixed text and never as its serialized contents.
- Root cause: raw-error-object-exposed
- Test: `src/lib/agent-runner/opencode.invariants.test.ts`, “OpenCode error events > reports an error object without a message as one fixed text, never its contents”
  - With the bug back: `Counterexample: [{},false]`
