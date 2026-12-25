# Bug-fix invariants: Worker daemon and Cloudflare dispatch

How to read this: [README](README.md).

### 04fd262f-1: Sandboxes leaked when a worker crashed

- Fix: [`04fd262f`](https://github.com/anantjain-xyz/wallie-dev/commit/04fd262f34818611fe62de1f1705832fd97ad06f) ([#42](https://github.com/anantjain-xyz/wallie-dev/pull/42))
- Invariant: A reaper sweep over readable owner tables stops exactly the listed sandboxes at least 5 minutes old that a run, capability check or Codex sign-in recorded for that workspace, provider and credential revision and that none of them still needs; an unreadable owner table stops nothing. The stall sweep also stops the sandbox of each attempt it retires, unless that sandbox is still needed to recover the source, and of no other.
- Root cause: cleanup skipped on crash
- Test: `src/worker/sandbox-reaper.invariants.test.ts`, “sandbox reaper invariants > a sweep stops exactly the sandboxes past the grace window that Wallie recorded and no run, check or sign-in still needs”
  - With the bug back: `Counterexample: [[{"name":"vercel","sandboxes":[{"age":300001,"owners":[{"table":"sandbox_capability_checks","status":"success","checkedAgo":0}],"recordedFor":"this connection"}]}],[]]`
- Test: `src/worker/heartbeat.invariants.test.ts`, “heartbeat job ownership invariants > the stall sweep retires a stalled attempt, and stops its sandbox unless the source needs it, exactly when no recent worker heartbeat lists it and it is not publishing”
  - With the bug back: `Counterexample: [[{"idle":300000,"sourceNeeded":false,"publication":null}],[]]`

### 04fd262f-2: Stalled jobs failed permanently with attempts left

- Fix: [`04fd262f`](https://github.com/anantjain-xyz/wallie-dev/commit/04fd262f34818611fe62de1f1705832fd97ad06f) ([#42](https://github.com/anantjain-xyz/wallie-dev/pull/42))
- Invariant: For every stalled attempt the sweep recovers, the job is requeued when attempts used are below the retry limit in force (pinned settings, then workspace setting, then 3) and ends in error otherwise; the database applies the limit it is given this way to every live, unpinned session within its execution budget.
- Root cause: retry-budget-ignored
- Test: `src/worker/stall-detector.invariants.test.ts`, “stall sweep > requeues a stalled attempt while attempts used are below its retry limit, and ends the job otherwise”
  - With the bug back: `Counterexample: [[{"workspace":0,"status":"started","attempt":1,"advertised":false,"pinned":null,"overdue":true,"margin":0,"run":null,"history":[]}],[{"timeout":null,"retries":null},{"timeout":null,"retries":null},{"tim…`
- Test: `supabase/tests/stall_recovery_invariants.sql`, “a stalled attempt of a live session is requeued while attempts used are below the retry limit, and ends the job otherwise”
  - With the bug back: `("(1,2,t)","expected queued, job became error") ("(1,2,f)","expected queued, job became error")`
- Note: Two halves: the Vitest property checks the retry request and limit the sweep sends, against a fake of the RPC; the pgTAP loop (supabase/tests/stall_recovery_invariants.sql) checks the decision the real RPC makes. For a pinned session the RPC takes the limit from the pinned definition itself; the loop does not cover that.

### 0566fa3e-3: The sandbox reaper never looked at Codex sign-in sandboxes

- Fix: [`0566fa3e`](https://github.com/anantjain-xyz/wallie-dev/commit/0566fa3e77cc862b12bdcde38185abaa0601ea8d) ([#1268](https://github.com/anantjain-xyz/wallie-dev/pull/1268))
- Invariant: A reaper sweep also stops every listed sandbox at least 5 minutes old whose only owner is a Codex sign-in flow that is finished or expired, and never one whose sign-in is still starting or prompted and unexpired; if the sign-in table cannot be read it stops nothing and reports itself incomplete.
- Root cause: owner table missing from the cleanup sweep
- Test: `src/worker/sandbox-reaper.invariants.test.ts`, “sandbox reaper invariants > a sweep stops exactly the sandboxes past the grace window that Wallie recorded and no run, check or sign-in still needs”
  - With the bug back: `Counterexample: [[{"name":"vercel","sandboxes":[{"age":7200000,"owners":[{"table":"codex_device_auth_flows","status":"starting","expiresIn":-3600000}],"recordedFor":"this connection"}]}],[]]`

### 075d4cad-1: Shutdown could deregister the worker while its last heartbeat write was still in flight

- Fix: [`075d4cad`](https://github.com/anantjain-xyz/wallie-dev/commit/075d4cad7e63b656193b3f26f31b4489c01b9cbf) ([#477](https://github.com/anantjain-xyz/wallie-dev/pull/477))
- Invariant: Once the claim loop has stopped, waitForIdle resolves exactly when no claimed job and no heartbeat write is still pending, for every order in which jobs and heartbeat writes finish.
- Root cause: untracked background work at shutdown
- Test: `src/worker/scheduler.invariants.test.ts`, “scheduler invariants > once the claim loop has stopped, waitForIdle resolves exactly when no claimed job and no heartbeat write is pending”
  - With the bug back: `Counterexample: [1,0,[0,0,0,0,0,0,0,0]]`

### 09a9ca11-1: One long job blocks every other workspace

- Fix: [`09a9ca11`](https://github.com/anantjain-xyz/wallie-dev/commit/09a9ca11216f21cba87d2685662333db15d77d5e) ([#192](https://github.com/anantjain-xyz/wallie-dev/pull/192))
- Invariant: After every scheduler poll, no production job is left ready while the worker has a free slot, and no benchmark trial is left ready while a second slot (or the only slot of a one-slot worker) is free, however long the in-flight jobs keep running.
- Root cause: serial await blocks independent work
- Test: `src/worker/scheduler.invariants.test.ts`, “scheduler invariants > after every poll no production job waits while a slot is free and no benchmark waits beside a second free slot”
  - With the bug back: `Counterexample: [2,[{"kind":"arrive","benchmark":false},{"kind":"arrive","benchmark":false}]]`

### 23a31f13-1: Reconciler skipped sessions waiting for review and queued jobs

- Fix: [`23a31f13`](https://github.com/anantjain-xyz/wallie-dev/commit/23a31f137f03586a424b92d694687ef8769ea04b) ([#57](https://github.com/anantjain-xyz/wallie-dev/pull/57))
- Invariant: When Linear answers for every issue, one reconciliation sweep routes every unarchived linked session exactly once whatever its phase (in_progress, awaiting_review, approved, rejected), and routing a canceled issue, or a done issue with no landing stage configured, to a session leaves no job or run queued, started or running and the session archived, for every combination of phase, job status and run status.
- Root cause: filter narrower than the state machine
- Test: `src/worker/reconciler.requests.invariants.test.ts`, “Linear reconciliation sweep invariants > a sweep routes a linked session whatever its phase”
  - With the bug back: `Counterexample: [[{"workspace":0,"phase":"in_progress","archived":false,"linked":true,"createdAt":"2026-10-02T00:00:00Z","status":"Backlog","id":"session-00000"}]]`
- Test: `supabase/tests/linear_terminal_status_invariants.sql`, “a canceled or done Linear issue leaves no job or run active, whatever the phase and status it met”
  - With the bug back: `have: 48 want: 0`
- Test: `supabase/tests/linear_terminal_status_invariants.sql`, “a canceled or done Linear issue leaves no session open, whatever its phase”
  - With the bug back: `have: 54 want: 0`

### 2f9e0d55-5: Stall sweep used default thresholds when settings could not be read

- Fix: [`2f9e0d55`](https://github.com/anantjain-xyz/wallie-dev/commit/2f9e0d555b8392220abd5067e38babb524dc9fb1) ([#1172](https://github.com/anantjain-xyz/wallie-dev/pull/1172))
- Invariant: For every all-workspace sweep in which any non-empty subset of the recovery-settings reads fails, no attempt changes, no sandbox is stopped, and the result is marked incomplete.
- Root cause: fail-open-on-read-error
- Test: `src/worker/stall-detector.invariants.test.ts`, “stall sweep > changes no attempt in an all-workspace sweep when any recovery setting cannot be read, and says it is incomplete”
  - With the bug back: `Counterexample: [["max_retries"],[],{"workspace":0,"status":"started","attempt":1,"advertised":false,"pinned":null,"overdue":true,"margin":0,"run":null,"history":[]},[{"timeout":null,"retries":null},{"timeout":null,"ret…`
- Note: The one-workspace half of the same rule is the 68c67523-5 test.

### 3ff6f36b-2: Heartbeat erases job ownership and the stall sweep ignores live workers

- Fix: [`3ff6f36b`](https://github.com/anantjain-xyz/wallie-dev/commit/3ff6f36b36f03a3dbd911e076c51d06d4bf44ed5) ([#142](https://github.com/anantjain-xyz/wallie-dev/pull/142))
- Invariant: A running worker's stored heartbeat always lists exactly the jobs it is running, across every interval tick, and the stall sweep retires a running attempt idle for at least its stall timeout exactly when no worker heartbeat from the last 60 seconds lists its job and no pending or claimed checkpoint publication of it is still inside its deadline.
- Root cause: liveness signal overwritten and not consulted
- Test: `src/worker/heartbeat.invariants.test.ts`, “heartbeat job ownership invariants > the stall sweep retires a stalled attempt, and stops its sandbox unless the source needs it, exactly when no recent worker heartbeat lists it and it is not publishing”
  - With the bug back: `Counterexample: [[{"idle":300001,"sourceNeeded":false,"publication":null}],[{"age":0,"jobs":["job-0"]}]]`
- Test: `src/worker/heartbeat.invariants.test.ts`, “heartbeat job ownership invariants > running worker > a live worker's heartbeat always lists exactly its running jobs, so no sweep retires one of them”
  - With the bug back: `Counterexample: [[{"arrive":0,"finish":null,"wait":2000},{"arrive":0,"finish":null,"wait":2000}]]`

### 4056c414-4: Reconciler paging by created_at skipped sessions with equal timestamps

- Fix: [`4056c414`](https://github.com/anantjain-xyz/wallie-dev/commit/4056c414fa32dcfe80589434bb3fd014da5cd88d) ([#543](https://github.com/anantjain-xyz/wallie-dev/pull/543))
- Invariant: When Linear answers for every issue, a reconciliation sweep over any number of pages routes every unarchived linked session exactly once, including when many sessions share one creation time.
- Root cause: pagination cursor on a non-unique column
- Test: `src/worker/reconciler.requests.invariants.test.ts`, “Linear reconciliation sweep invariants > a sweep of many pages routes every linked session once, even when many share a creation time”
  - With the bug back: `Counterexample: [[],[{"workspace":0,"phase":"in_progress","archived":false,"linked":true,"createdAt":"2026-10-02T00:00:00Z","status":"Backlog","id":"session-00000"},{"workspace":0,"phase":"in_progress","archived":false,…`

### 41a704a8-2: One failed sandbox stop aborted the whole stall sweep

- Fix: [`41a704a8`](https://github.com/anantjain-xyz/wallie-dev/commit/41a704a82899978c210589f85a37a0e7b389d553) ([#1163](https://github.com/anantjain-xyz/wallie-dev/pull/1163))
- Invariant: For every set of stalled attempts and every subset whose sandbox stop or connection read fails, in a one-workspace or all-workspace sweep, every attempt is still recovered and every other sandbox is stopped in the same sweep.
- Root cause: one-failure-aborts-batch
- Test: `src/worker/stall-detector.invariants.test.ts`, “stall sweep > recovers every stalled attempt and stops every other sandbox when any subset of sandbox stops fails”
  - With the bug back: `Counterexample: [false,[[{"workspace":1,"status":"started","attempt":1,"advertised":false,"pinned":null,"overdue":true,"margin":0,"run":{"status":"running","hasActivity":false,"hasSandbox":true,"publication":"none"},"hi…`

### 472e8e15-1: A finished old attempt removed its replacement from worker tracking

- Fix: [`472e8e15`](https://github.com/anantjain-xyz/wallie-dev/commit/472e8e15e047dc396fdc164b7d0bed5013b8cd85) ([#536](https://github.com/anantjain-xyz/wallie-dev/pull/536))
- Invariant: While attempts overlap, the scheduler's advertised job ids equal the distinct job ids of all attempts still running, running attempts never exceed the configured maximum, and shutdown is not idle until every attempt has ended, even when two attempts belong to the same job.
- Root cause: identity key too coarse
- Test: `src/worker/scheduler.invariants.test.ts`, “scheduler invariants > counts and advertises every attempt still running, even when a newer attempt of the same job overlaps it”
  - With the bug back: `Counterexample: [2,[{"claim":"a"},{"claim":"a"},{"finish":0},{"claim":"a"},{"finish":0},{"finish":0}]]`

### 575740cd-1: Stage runs execute inside request callbacks and die with the function

- Fix: [`575740cd`](https://github.com/anantjain-xyz/wallie-dev/commit/575740cd1cf098fae89aadab669d245fadad2f92) ([#168](https://github.com/anantjain-xyz/wallie-dev/pull/168))
- Invariant: No file under src/app, nor a top-level src file such as the proxy, reaches through runtime imports any code that claims a queued job (claimNextJob, createScheduler, the claim_next_agent_job RPC) or runs one (runClaimedJob, processPipelineJob, processFactoryWorkflowJoinJob).
- Root cause: long work in a request lifecycle
- Test: `src/app/api/stage-execution.invariants.test.ts`, “stage execution stays in the worker > no route handler, page or server action can reach code that claims or runs a queued job”
  - With the bug back: `AssertionError: expected [ …(4) ] to deeply equal []`

### 575740cd-3: A rejected interval task crashes the worker

- Fix: [`575740cd`](https://github.com/anantjain-xyz/wallie-dev/commit/575740cd1cf098fae89aadab669d245fadad2f92) ([#168](https://github.com/anantjain-xyz/wallie-dev/pull/168))
- Invariant: For every sequence of tasks that worker timers hand to the timer task tracker, each one that rejects or throws is reported once with its label, no unhandled rejection escapes, and later ticks still run.
- Root cause: unhandled-promise-rejection
- Test: `src/worker/shutdown.invariants.test.ts`, “timer task tracker > reports every failed timer task once, lets no rejection escape, and keeps running later ticks”
  - With the bug back: `Counterexample: [[{"durationMs":0,"ends":"rejects","reason":""}],1] Got AssertionError: unhandled rejections: expected [ '' ] to deeply equal []`

### 575740cd-4: Only the oldest 100 active runs are checked for stalls

- Fix: [`575740cd`](https://github.com/anantjain-xyz/wallie-dev/commit/575740cd1cf098fae89aadab669d245fadad2f92) ([#168](https://github.com/anantjain-xyz/wallie-dev/pull/168))
- Invariant: For every number of claimed jobs up to 230, with up to four runs each, every claimed attempt past its stall timeout that has no run or an active run, and that no live worker advertises and no live publication holds, is recovered in one sweep.
- Root cause: missing-pagination
- Test: `src/worker/stall-detector.invariants.test.ts`, “stall sweep > recovers every stalled attempt in one sweep, however many jobs and runs are active”
  - With the bug back: `Counterexample: [101,[{"workspace":0,"status":"started","attempt":1,"advertised":false,"pinned":null,"overdue":true,"margin":0,"run":null,"history":[]},{"workspace":0,"status":"started","attempt":1,"advertised":false,"p…`

### 575740cd-5: Queued runs are swept as stalled

- Fix: [`575740cd`](https://github.com/anantjain-xyz/wallie-dev/commit/575740cd1cf098fae89aadab669d245fadad2f92) ([#168](https://github.com/anantjain-xyz/wallie-dev/pull/168))
- Invariant: For every job that is not started or running, whatever the age and status of its runs, the stall sweep leaves the job and its runs unchanged.
- Root cause: wrong-state-predicate
- Test: `src/worker/stall-detector.invariants.test.ts`, “stall sweep > leaves a job that is not claimed, and its runs, unchanged however old they are”
  - With the bug back: `Counterexample: [[{"workspace":0,"status":"queued","attempt":1,"advertised":false,"pinned":null,"overdue":true,"margin":0,"run":null,"history":[]}],[{"timeout":null,"retries":0},{"timeout":null,"retries":null},{"timeout…`

### 575740cd-6: Stalled runs end without any visible reason

- Fix: [`575740cd`](https://github.com/anantjain-xyz/wallie-dev/commit/575740cd1cf098fae89aadab669d245fadad2f92) ([#168](https://github.com/anantjain-xyz/wallie-dev/pull/168))
- Invariant: For every run the stall sweep retires, exactly one worker_error message naming the stall is written for that run, and none for any other run; for the run of the current attempt it gives the idle time and the timeout.
- Root cause: error-not-surfaced
- Test: `src/worker/stall-detector.invariants.test.ts`, “stall sweep > writes one error message with the stall reason for every run it retires, and none for other runs”
  - With the bug back: `Counterexample: [[{"workspace":0,"status":"started","attempt":1,"advertised":false,"pinned":null,"overdue":true,"margin":0,"run":{"status":"running","hasActivity":false,"hasSandbox":true,"publication":"none"},"history":…`
- Note: The message insert always succeeds in the generated cases; a failed insert is reported as an incomplete sweep and is not covered here.

### 67a6e579-1: Worker exited on SIGTERM while jobs were running

- Fix: [`67a6e579`](https://github.com/anantjain-xyz/wallie-dev/commit/67a6e5798baf94b893940e248bc31915e48ead7d) ([#346](https://github.com/anantjain-xyz/wallie-dev/pull/346))
- Invariant: For every set of jobs the scheduler holds at the stop signal, including one whose claim is still in flight, finishWorkerShutdown deregisters the worker only after each job has settled, whether it succeeds or fails.
- Root cause: abandoned-in-flight-work
- Test: `src/worker/shutdown.invariants.test.ts`, “graceful shutdown > deregisters the worker only after every job in flight at the stop signal has settled”
  - With the bug back: `Counterexample: [[{"durationMs":2,"fails":false}],0,0,[0]] Got AssertionError: jobs still running at deregistration: expected [ 'job-0' ] to deeply equal []`

### 67a6e579-2: Heartbeat callbacks could outlive worker deregistration

- Fix: [`67a6e579`](https://github.com/anantjain-xyz/wallie-dev/commit/67a6e5798baf94b893940e248bc31915e48ead7d) ([#346](https://github.com/anantjain-xyz/wallie-dev/pull/346))
- Invariant: For every set of timer tasks started before the timers are stopped, whether they resolve or fail, each has settled before the worker is deregistered: heartbeats through finishWorkerShutdown, maintenance tasks through the lifecycle drain, whether or not a drain request came before the stop.
- Root cause: untracked-async-task
- Test: `src/worker/shutdown.invariants.test.ts`, “graceful shutdown > deregisters the worker only after every timer task started before the timers stop has settled”
  - With the bug back: `Counterexample: [[],[1],0,0] Got AssertionError: timer tasks still running at deregistration: expected [ 'heartbeat 0' ] to deeply equal []`
- Test: `src/worker/shutdown.invariants.test.ts`, “graceful shutdown > deregisters a drained worker only after every maintenance task started before the drain has settled”
  - With the bug back: `Counterexample: [[{"durationMs":1,"ends":"resolves","reason":""}],0,null,0] Got AssertionError: maintenance tasks still running at deregistration: expected [ +0 ] to deeply equal []`
- Note: Tasks started by another task while shutdown is already waiting are outside this invariant; HEAD does not wait for them (see elsewhere).

### 68c67523-4: Unread Linear issues were counted as checked

- Fix: [`68c67523`](https://github.com/anantjain-xyz/wallie-dev/commit/68c67523f03c8ffa9fcaa6853c290ed8fd2bbb35) ([#814](https://github.com/anantjain-xyz/wallie-dev/pull/814))
- Invariant: The checked count of a reconciliation sweep equals the number of linked sessions whose issue Linear answered for, and the sweep is marked incomplete exactly when an issue went unread in a workspace that is neither throttled (reported as rateLimited) nor without a saved credential (reported as skipped).
- Root cause: success counted before the work is confirmed
- Test: `src/worker/reconciler.requests.invariants.test.ts`, “Linear reconciliation sweep invariants > a sweep counts exactly the sessions Linear answered for, and says whether the rest were unread, throttled or without a key”
  - With the bug back: `Counterexample: [[{"workspace":0,"phase":"in_progress","archived":false,"linked":true,"createdAt":"2026-10-02T00:00:00Z","status":null,"id":"session-00000"}],["answers","answers","answers"]]`

### 68c67523-5: Workspace recovery used default limits when settings could not be read

- Fix: [`68c67523`](https://github.com/anantjain-xyz/wallie-dev/commit/68c67523f03c8ffa9fcaa6853c290ed8fd2bbb35) ([#814](https://github.com/anantjain-xyz/wallie-dev/pull/814))
- Invariant: For every one-workspace sweep in which any non-empty subset of the recovery-settings reads (pinned settings, stall_timeout_ms, max_retries) fails, no attempt changes, no sandbox is stopped, and the result is marked incomplete.
- Root cause: error-treated-as-empty
- Test: `src/worker/stall-detector.invariants.test.ts`, “stall sweep > changes no attempt in a one-workspace sweep when any recovery setting cannot be read, and says it is incomplete”
  - With the bug back: `Counterexample: [["stall_timeout_ms"],[],{"workspace":0,"status":"started","attempt":1,"advertised":false,"pinned":null,"overdue":true,"margin":0,"run":null,"history":[]},[{"timeout":null,"retries":null},{"timeout":null…`

### 8cf0e217-1: Reconciler sent one Linear request per session and ignored 429

- Fix: [`8cf0e217`](https://github.com/anantjain-xyz/wallie-dev/commit/8cf0e2178dca5c93b610271ba1f5ae5a5e1baab7) ([#41](https://github.com/anantjain-xyz/wallie-dev/pull/41))
- Invariant: Observing a non-empty list of Linear issues costs one request plus one per older state-history page an issue needs, whatever the list length, and a reconciliation sweep makes at most one such observation per workspace on each page of 50 sessions, plus one for its automation page. A rate-limited request (HTTP 429 or a RATELIMITED GraphQL error) is repeated at most once, only when the caller can wait, after the Retry-After time capped at 30 s, and then ends as LinearRateLimitedError with nothing more sent, after which the sweep sends that workspace nothing.
- Root cause: per-item external requests and ignored rate limit
- Test: `src/lib/linear-routing/observations.invariants.test.ts`, “Linear observation request invariants > observing a list of issues costs one request, plus one per older history page an issue needs”
  - With the bug back: `Counterexample: [[0,0],[]]`
- Test: `src/lib/linear-routing/observations.invariants.test.ts`, “Linear observation request invariants > a rate-limited request is repeated at most once, after the wait Linear asked for, and then nothing more is sent”
  - With the bug back: `Counterexample: [[0],[{"limited":true,"by":"status","retryAfter":null}],false]`
- Test: `src/worker/reconciler.requests.invariants.test.ts`, “Linear reconciliation sweep invariants > a workspace Linear is throttling gets one request per sweep and never costs another workspace a transition”
  - With the bug back: `Counterexample: [[{"workspace":0,"phase":"in_progress","archived":false,"linked":true,"createdAt":"2026-10-02T00:00:00Z","status":"Backlog","id":"session-00000"},{"workspace":0,"phase":"in_progress","archived":false,"li…`
- Test: `src/worker/reconciler.requests.invariants.test.ts`, “Linear reconciliation sweep invariants > a sweep asks Linear at most once per workspace on each page of sessions, plus once for its automation page”
  - With the bug back: `Counterexample: [[{"workspace":0,"phase":"in_progress","archived":false,"linked":true,"createdAt":"2026-10-02T00:00:00Z","status":"Backlog","id":"session-00000"},{"workspace":0,"phase":"in_progress","archived":false,"li…`

### c4f1053b-2: Stall detector judged a new attempt by an older attempt's run

- Fix: [`c4f1053b`](https://github.com/anantjain-xyz/wallie-dev/commit/c4f1053b441b64d987036386076067808c9c7bf5) ([#541](https://github.com/anantjain-xyz/wallie-dev/pull/541))
- Invariant: For every claimed job, of all its runs only the run of the current attempt (or the claim time when it has none) affects the sweep's decision to acknowledge, retire or leave it; and for every moment a job is reclaimed mid-sweep, the replacement attempt is left alone and a sandbox is stopped only after its run was retired.
- Root cause: missing-ownership-fence
- Test: `src/worker/stall-detector.invariants.test.ts`, “stall sweep > judges a claimed attempt only by its own run and timestamps, whatever runs other attempts left”
  - With the bug back: `Counterexample: [[{"workspace":0,"status":"started","attempt":1,"advertised":false,"pinned":null,"overdue":true,"margin":0,"run":null,"history":[{"attempt":0,"status":"success","age":0}]}],[{"timeout":null,"retries":nul…`
- Test: `src/worker/stall-detector.invariants.test.ts`, “stall sweep > leaves a replacement attempt claimed mid-sweep alone, and stops only sandboxes of runs it already retired”
  - With the bug back: `Counterexample: [[[{"workspace":0,"status":"started","attempt":1,"advertised":false,"pinned":null,"overdue":true,"margin":0,"run":null,"history":[]},{"beforeCall":1,"started":false}]],[{"timeout":null,"retries":null},{"…`
- Note: Five parts of the original bug, each with its own proof: another attempt's success, another attempt's active run, no ageing after older failures, late attempt re-read, sandbox stopped before the job was resolved.

### c4f1053b-3: A failed heartbeat read made every live job look abandoned

- Fix: [`c4f1053b`](https://github.com/anantjain-xyz/wallie-dev/commit/c4f1053b441b64d987036386076067808c9c7bf5) ([#541](https://github.com/anantjain-xyz/wallie-dev/pull/541))
- Invariant: For every one-workspace or all-workspace sweep in which the heartbeat read or any page of the claimed-job or attempt-run reads fails, no job is failed and no sandbox is stopped.
- Root cause: error-treated-as-empty
- Test: `src/worker/stall-detector.invariants.test.ts`, “stall sweep > fails no job and stops no sandbox when the claimed jobs, heartbeats or attempt runs cannot all be read”
  - With the bug back: `Counterexample: [{"table":"worker_heartbeats","nth":0},101,[],{"workspace":0,"status":"started","attempt":1,"advertised":false,"pinned":null,"overdue":true,"margin":0,"run":null,"history":[]},[{"timeout":null,"retries":…`

### de94f57a-1: A hung attempt with a healthy heartbeat ran forever

- Fix: [`de94f57a`](https://github.com/anantjain-xyz/wallie-dev/commit/de94f57a62116af9bc91e778456c626299a3755e) ([#558](https://github.com/anantjain-xyz/wallie-dev/pull/558))
- Invariant: runClaimedJob settles no later than its attempt deadline plus the recovery limit for every processor behaviour (resolves, rejects, never settles, settles only on abort) and every database behaviour, aborts the attempt's signal unless the work succeeded in time, and recovers only that job and attempt, as a deadline failure when the deadline passed.
- Root cause: unbounded await on external work
- Test: `src/worker/loop.invariants.test.ts`, “runClaimedJob invariants > releases its slot by the attempt deadline plus the recovery limit, whatever the processor or the database does”
  - With the bug back: `Counterexample: [{"timeoutMs":2,"recoveryMs":1,"absoluteAfter":undefined,"stage":"workflow join","work":{"ends":"resolves","at":2},"runId":null,"steps":{"lookup":"fails","retire":"answers","history":"fails"}}]`

### e2cec773-2: Reconciler acted on archived sessions

- Fix: [`e2cec773`](https://github.com/anantjain-xyz/wallie-dev/commit/e2cec773eb32422a1555bc233dd34607cd802e6e) ([#101](https://github.com/anantjain-xyz/wallie-dev/pull/101))
- Invariant: When every workspace has a working Linear key, a Linear reconciliation sweep requests from Linear, and routes, exactly the linked sessions that are not archived.
- Root cause: missing lifecycle filter
- Test: `src/worker/reconciler.requests.invariants.test.ts`, “Linear reconciliation sweep invariants > a sweep never asks Linear about, or routes, an archived session”
  - With the bug back: `Counterexample: [[{"workspace":0,"phase":"in_progress","archived":false,"linked":true,"createdAt":"2026-10-02T00:00:00Z","status":"Backlog","id":"session-00000"}],0]`

### f88aa0be-1: Sandbox reaper counted a failed stop as reaped

- Fix: [`f88aa0be`](https://github.com/anantjain-xyz/wallie-dev/commit/f88aa0be94e6c3c115f9c241985de8b8903999a1) ([#1147](https://github.com/anantjain-xyz/wallie-dev/pull/1147))
- Invariant: A reaper sweep lists a sandbox as reaped exactly when the provider confirmed its stop; every stop that rejects or never answers is counted and reported as failed instead, without the connection secret.
- Root cause: swallowed error reported as success
- Test: `src/worker/sandbox-reaper.invariants.test.ts`, “sandbox reaper invariants > a sandbox is reported reaped exactly when its provider confirmed the stop, and every other attempt is reported failed”
  - With the bug back: `Counterexample: ["vercel",["rejects","answers"]]`

### f88aa0be-2: A failed sandbox listing looked like nothing was running

- Fix: [`f88aa0be`](https://github.com/anantjain-xyz/wallie-dev/commit/f88aa0be94e6c3c115f9c241985de8b8903999a1) ([#1147](https://github.com/anantjain-xyz/wallie-dev/pull/1147))
- Invariant: A connection whose sandbox listing rejects or never answers is reported as list_failed with a sandbox_list_failed event, never as listed, and the other connections' orphans are still stopped.
- Root cause: error state collapsed into empty state
- Test: `src/worker/sandbox-reaper.invariants.test.ts`, “sandbox reaper invariants > a connection whose listing fails is reported as failed, never as listed with nothing running”
  - With the bug back: `Counterexample: [[{"name":"vercel","how":"rejects","running":0}]]`

### f88aa0be-3: One failing reconciliation step skipped all later steps

- Fix: [`f88aa0be`](https://github.com/anantjain-xyz/wallie-dev/commit/f88aa0be94e6c3c115f9c241985de8b8903999a1) ([#1147](https://github.com/anantjain-xyz/wallie-dev/pull/1147))
- Invariant: In the Node worker's reconciliation sweep each of the 16 jobs runs exactly once per sweep whichever subset of them throws or rejects, and every failure is reported.
- Root cause: one step failure aborts independent steps
- Test: `src/worker/reconciliation.invariants.test.ts`, “reconciliation sweep invariants > every reconciliation job runs once per sweep whichever other jobs fail, and each failure is reported”
  - With the bug back: `Counterexample: [["drainCheckpointCleanup"],false]`

### fb40275a-1: One rate-limited Linear workspace stopped the sweep for all others

- Fix: [`fb40275a`](https://github.com/anantjain-xyz/wallie-dev/commit/fb40275a690f531c4e3bff44f0273fe5589cb86a) ([#787](https://github.com/anantjain-xyz/wallie-dev/pull/787))
- Invariant: In one reconciliation sweep a workspace whose Linear key is being throttled gets exactly one Linear request if it has linked sessions, and every linked session of every other workspace is still routed, for any set of throttled workspaces and any page layout.
- Root cause: one tenant failure aborts work for all tenants
- Test: `src/worker/reconciler.requests.invariants.test.ts`, “Linear reconciliation sweep invariants > a workspace Linear is throttling gets one request per sweep and never costs another workspace a transition”
  - With the bug back: `Counterexample: [[{"workspace":0,"phase":"in_progress","archived":false,"linked":true,"createdAt":"2026-10-02T00:00:00Z","status":"Backlog","id":"session-00000"},{"workspace":0,"phase":"in_progress","archived":false,"li…`

### fb40275a-2: Undecryptable Linear credential was silently treated as not configured

- Fix: [`fb40275a`](https://github.com/anantjain-xyz/wallie-dev/commit/fb40275a690f531c4e3bff44f0273fe5589cb86a) ([#787](https://github.com/anantjain-xyz/wallie-dev/pull/787))
- Invariant: A Linear credential that cannot be decrypted, or a credential table that cannot be read, makes the sweep incomplete and logs an error, and the affected workspaces get no transition and no automation commit; only a workspace that never saved a credential counts as skipped.
- Root cause: error state collapsed into empty state
- Test: `src/worker/reconciler.requests.invariants.test.ts`, “Linear reconciliation sweep invariants > workspace credentials > a credential that cannot be decrypted is reported and holds its workspace, unlike one never saved”
  - With the bug back: `Counterexample: [[{"workspace":2,"phase":"in_progress","archived":false,"linked":true,"createdAt":"2026-10-02T00:00:00Z","status":"Backlog","id":"session-00000"},{"workspace":0,"phase":"in_progress","archived":false,"li…`
- Test: `src/worker/reconciler.requests.invariants.test.ts`, “Linear reconciliation sweep invariants > workspace credentials > credentials that cannot be read hold every workspace instead of passing for never saved”
  - With the bug back: `Counterexample: [[{"workspace":0,"phase":"in_progress","archived":false,"linked":true,"createdAt":"2026-10-02T00:00:00Z","status":"Backlog","id":"session-00000"}],["valid","valid","valid","valid"]]`
