--------------------------- MODULE SessionLifecycle ---------------------------
(***************************************************************************)
(* One Wallie session: its phase, its job queue, its runs, its artifact    *)
(* pointer, and the pending-review gate that holds review until the        *)
(* canonical pull request is synchronized.                                 *)
(*                                                                         *)
(* Each action is one database transaction and transcribes the guards of   *)
(* the function named in its comment, as applied by every migration.  A    *)
(* worker is a captured (job, attempt) claim that keeps acting on the      *)
(* snapshot it read, so stale workers and the stall detector are covered.  *)
(*                                                                         *)
(* Left out: Linear rerouting, workflow joins, execution budgets, the      *)
(* continuity release switch, leases and deadlines, and sandbox cleanup.   *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS
  MaxJobs,       \* jobs ever inserted for the session
  MaxArtifacts,  \* artifacts ever published
  MaxAttempts,   \* claims of one job (the workspace retry limit)
  NumStages,     \* selected stages in the pinned pipeline
  ClearGateOnStart  \* TRUE is the shipped behavior; FALSE replays the race it closed

VARIABLES
  phase,     \* sessions.phase_status
  archived,  \* sessions.archived_at is not null
  stage,     \* position of sessions.current_stage_id
  ver,       \* sessions.current_artifact_version
  curArt,    \* sessions.current_artifact_id, 0 when null
  maxVer,    \* highest artifact version retained per stage
  nArt,      \* artifacts published so far; the next artifact id is nArt + 1
  jobs,      \* agent_jobs rows, by insertion order
  runs,      \* agent_runs rows; attempt 0 is the unbound queued placeholder
  gate,      \* session_pr_sync.pending_review_artifact_id, 0 when null
  wk         \* worker claims: <<job, attempt>> -> captured snapshot and pc

vars == <<phase, archived, stage, ver, curArt, maxVer, nArt, jobs, runs, gate, wk>>

JobIds == 1..Len(jobs)
RunIds == 1..Len(runs)
ActiveStatus == {"queued", "running"}
ActiveJobs == {j \in JobIds : jobs[j].status \in ActiveStatus}
RunsOf(j) == {r \in RunIds : runs[r].job = j}
HasSuccessRun(j) == \E r \in RunsOf(j) : runs[r].status = "success"
Placeholders(j) == {r \in RunsOf(j) : runs[r].attempt = 0 /\ runs[r].status = "queued"}

\* Insert a queued job for stage `st` with its unbound queued run.
WithNewJob(js, rs, st) ==
  <<Append(js, [status |-> "queued", attempt |-> 0, stage |-> st]),
    Append(rs, [job |-> Len(js) + 1, attempt |-> 0, status |-> "queued"])>>

SetWk(k, rec) == [x \in DOMAIN wk \cup {k} |-> IF x = k THEN rec ELSE wk[x]]

\* A finished worker never acts again, so its snapshot is dropped to keep
\* equivalent states identical.
Finished == [stage |-> 0, ver |-> 0, run |-> 0, pc |-> "done"]

Init ==
  /\ phase = "in_progress" /\ archived = FALSE /\ stage = 1
  /\ ver = 0 /\ curArt = 0 /\ nArt = 0
  /\ maxVer = [s \in 1..NumStages |-> 0]
  /\ jobs = <<[status |-> "queued", attempt |-> 0, stage |-> 1]>>
  /\ runs = <<[job |-> 1, attempt |-> 0, status |-> "queued"]>>
  /\ gate = 0
  /\ wk = <<>>

-----------------------------------------------------------------------------
(* Worker                                                                  *)

\* claim_next_agent_job: queued -> running, attempt + 1.  No session check.
Claim(j) ==
  /\ jobs[j].status = "queued"
  /\ jobs' = [jobs EXCEPT ![j].status = "running", ![j].attempt = @ + 1]
  /\ wk' = SetWk(<<j, jobs[j].attempt + 1>>,
                 [stage |-> 0, ver |-> 0, run |-> 0, pc |-> "claimed"])
  /\ UNCHANGED <<phase, archived, stage, ver, curArt, maxVer, nArt, runs, gate>>

\* processPipelineJob reads the session in a separate request after the claim.
Load(k) ==
  /\ wk[k].pc = "claimed"
  /\ wk' = SetWk(k, [wk[k] EXCEPT !.stage = stage, !.ver = ver, !.pc = "loaded"])
  /\ UNCHANGED <<phase, archived, stage, ver, curArt, maxVer, nArt, jobs, runs, gate>>

StartAllowed(k) ==
  LET j == k[1] a == k[2] IN
  /\ jobs[j].attempt = a /\ jobs[j].status = "running"
  /\ ~archived
  /\ stage = wk[k].stage /\ ver = wk[k].ver
  /\ phase \in {"in_progress", "rejected", "awaiting_review"}
  /\ jobs[j].stage = stage
  /\ ~\E r \in RunsOf(j) :
        \/ runs[r].attempt = a
        \/ runs[r].status \in ActiveStatus /\ runs[r].attempt > a
  /\ ~(phase = "awaiting_review" /\ HasSuccessRun(j))

\* start_session_job_attempt: bind the run, move the session to in_progress,
\* and clear a pending-review gate left by an earlier run.  Without the clear,
\* Promote opens that run's review while this attempt is still running.
Start(k) ==
  LET j == k[1] a == k[2]
      superseded == [r \in RunIds |->
        IF runs[r].job = j /\ runs[r].attempt > 0 /\ runs[r].attempt < a
           /\ runs[r].status \in ActiveStatus
        THEN [runs[r] EXCEPT !.status = "error"] ELSE runs[r]]
  IN
  /\ wk[k].pc = "loaded"
  /\ IF StartAllowed(k)
     THEN /\ IF Placeholders(j) # {}
             THEN LET p == CHOOSE r \in Placeholders(j) : TRUE IN
                  /\ runs' = [superseded EXCEPT ![p].attempt = a, ![p].status = "running"]
                  /\ wk' = SetWk(k, [wk[k] EXCEPT !.run = p, !.pc = "started"])
             ELSE /\ runs' = Append(superseded, [job |-> j, attempt |-> a, status |-> "running"])
                  /\ wk' = SetWk(k, [wk[k] EXCEPT !.run = Len(runs) + 1, !.pc = "started"])
          /\ phase' = "in_progress"
          /\ gate' = IF ClearGateOnStart THEN 0 ELSE gate
     ELSE \* No authority acquired; the worker fails the job without retry.
          /\ wk' = SetWk(k, [wk[k] EXCEPT !.pc = "refused"])
          /\ UNCHANGED <<phase, runs, gate>>
  /\ UNCHANGED <<archived, stage, ver, curArt, maxVer, nArt, jobs>>

\* adopt_session_checkpoint_publication -> publish_session_job_attempt and
\* complete_session_job_attempt in one transaction.  `defer` is the outcome of
\* should_defer_review_for_pr_sync: a code-producing run keeps the session
\* in_progress and records the gate.
Adopt(k, defer) ==
  LET j == k[1] a == k[2] r == wk[k].run IN
  /\ wk[k].pc = "started"
  /\ nArt < MaxArtifacts
  /\ jobs[j].attempt = a /\ jobs[j].status = "running"
  /\ ~archived /\ stage = jobs[j].stage
  /\ phase = "in_progress" /\ ver = wk[k].ver
  /\ runs[r].status = "running"
  /\ LET next == (IF ver > maxVer[stage] THEN ver ELSE maxVer[stage]) + 1 IN
     /\ ver' = next
     /\ maxVer' = [maxVer EXCEPT ![stage] = next]
  /\ nArt' = nArt + 1
  /\ curArt' = nArt + 1
  /\ runs' = [runs EXCEPT ![r].status = "success"]
  /\ jobs' = [jobs EXCEPT ![j].status = "success"]
  /\ phase' = IF defer THEN "in_progress" ELSE "awaiting_review"
  /\ gate' = IF defer THEN nArt + 1 ELSE 0
  /\ wk' = SetWk(k, Finished)
  /\ UNCHANGED <<archived, stage>>

\* fail_session_job_attempt, called by the owning worker or by the stall
\* detector with the same captured (job, attempt, run).  Only the worker
\* stops acting afterwards.
Fail(k, retry, byWorker) ==
  LET j == k[1] a == k[2] r == wk[k].run
      done == IF byWorker THEN SetWk(k, Finished) ELSE wk
      stageMatches == jobs[j].stage = stage
      owner == ~archived /\ stageMatches /\ phase \in {"in_progress", "rejected"}
      retrying ==
        /\ retry /\ a < MaxAttempts /\ ~archived /\ stageMatches
        /\ \/ phase \in {"in_progress", "rejected"}
           \/ r = 0 /\ phase = "awaiting_review" /\ ~HasSuccessRun(j)
      stale ==
        \/ jobs[j].attempt # a
        \/ jobs[j].status \notin {"running", "success"}
        \/ r # 0 /\ runs[r].status \notin ActiveStatus \cup {"success"}
        \/ r = 0 /\ \E x \in RunsOf(j) : runs[x].attempt = a
        \/ jobs[j].status = "success" /\ (r = 0 \/ runs[r].status # "success")
  IN
  /\ wk[k].pc \in {"claimed", "loaded", "started", "refused"}
  /\ wk[k].pc = "refused" => (byWorker /\ ~retry)
  /\ wk' = done
  /\ IF stale
     THEN UNCHANGED <<phase, jobs, runs>>
     ELSE IF r # 0 /\ runs[r].status = "success"
     THEN \* The run already published: only close its job.
          /\ jobs' = [jobs EXCEPT ![j].status = "success"]
          /\ UNCHANGED <<phase, runs>>
     ELSE /\ runs' = [x \in RunIds |->
               IF (r # 0 /\ x = r) \/ (r = 0 /\ x \in Placeholders(j))
               THEN [runs[x] EXCEPT !.status = "error"] ELSE runs[x]]
          /\ jobs' = [jobs EXCEPT ![j].status = IF retrying THEN "queued" ELSE "error"]
          /\ phase' = IF owner THEN "rejected" ELSE phase
  /\ UNCHANGED <<archived, stage, ver, curArt, maxVer, nArt, gate>>

-----------------------------------------------------------------------------
(* Pending-review gate                                                     *)

\* promote_session_pending_review_now, reached from finish_session_pr_sync,
\* fail_session_pr_sync, the review-hold release, and the 5-minute sweep.
Promote ==
  /\ gate # 0
  /\ phase' = IF phase = "in_progress" /\ ~archived /\ curArt = gate
              THEN "awaiting_review" ELSE phase
  /\ gate' = 0
  /\ UNCHANGED <<archived, stage, ver, curArt, maxVer, nArt, jobs, runs, wk>>

\* start_session_review_repair: queue a repair behind the held artifact and
\* clear the gate in the same transaction.
AutoRepair ==
  /\ gate # 0 /\ curArt = gate
  /\ phase = "in_progress" /\ ~archived
  /\ ActiveJobs = {}
  /\ Len(jobs) < MaxJobs
  /\ LET n == WithNewJob(jobs, runs, stage) IN jobs' = n[1] /\ runs' = n[2]
  /\ gate' = 0
  /\ UNCHANGED <<phase, archived, stage, ver, curArt, maxVer, nArt, wk>>

-----------------------------------------------------------------------------
(* People                                                                  *)

\* retryWallieRun -> enqueue_session_job_with_run.  Allowed in every phase
\* except approved; adopts the active job when one exists.
ManualRetry ==
  /\ ~archived /\ phase # "approved"
  /\ \E r \in RunIds : runs[r].status \notin ActiveStatus
  /\ ActiveJobs = {}
  /\ Len(jobs) < MaxJobs
  /\ LET n == WithNewJob(jobs, runs, stage) IN jobs' = n[1] /\ runs' = n[2]
  /\ UNCHANGED <<phase, archived, stage, ver, curArt, maxVer, nArt, gate, wk>>

\* approve_session_stage with the displayed stage, artifact, and version.
Approve(archiveOnFinal) ==
  /\ phase = "awaiting_review" /\ ~archived /\ curArt # 0
  /\ \A j \in ActiveJobs :
       /\ jobs[j].status = "running" /\ jobs[j].stage = stage
       /\ \E r \in RunsOf(j) : runs[r].attempt = jobs[j].attempt /\ runs[r].status = "success"
  /\ LET closed == [j \in JobIds |->
           IF j \in ActiveJobs THEN [jobs[j] EXCEPT !.status = "success"] ELSE jobs[j]]
     IN
     IF stage < NumStages
     THEN /\ Len(jobs) < MaxJobs
          /\ LET n == WithNewJob(closed, runs, stage + 1) IN jobs' = n[1] /\ runs' = n[2]
          /\ stage' = stage + 1
          /\ curArt' = 0
          /\ ver' = maxVer[stage + 1]
          /\ phase' = "in_progress"
          /\ UNCHANGED archived
     ELSE /\ jobs' = closed
          /\ phase' = "approved"
          /\ archived' = archiveOnFinal
          /\ UNCHANGED <<stage, curArt, ver, runs>>
  /\ UNCHANGED <<maxVer, nArt, gate, wk>>

\* reject_session_stage.  With an active job it adopts a queued run;
\* otherwise it cancels the live run, closes that job, and queues a
\* replacement.
Reject ==
  /\ phase = "awaiting_review" /\ ~archived
  /\ IF ActiveJobs = {}
     THEN /\ Len(jobs) < MaxJobs
          /\ LET n == WithNewJob(jobs, runs, stage) IN jobs' = n[1] /\ runs' = n[2]
     ELSE LET j == CHOOSE x \in ActiveJobs : TRUE
              live == {r \in RunsOf(j) : runs[r].status \in ActiveStatus}
          IN
          IF \E r \in live : runs[r].status = "queued"
          THEN UNCHANGED <<jobs, runs>>
          ELSE /\ Len(jobs) < MaxJobs
               /\ LET canceled == [r \in RunIds |->
                        IF r \in live THEN [runs[r] EXCEPT !.status = "canceled"] ELSE runs[r]]
                      closed == [jobs EXCEPT ![j].status =
                        IF live # {} \/ HasSuccessRun(j) THEN "success" ELSE "error"]
                      n == WithNewJob(closed, canceled, stage)
                  IN jobs' = n[1] /\ runs' = n[2]
  /\ phase' = "rejected"
  /\ UNCHANGED <<archived, stage, ver, curArt, maxVer, nArt, gate, wk>>

CancelAll(js, rs) ==
  <<[j \in DOMAIN js |-> IF js[j].status \in ActiveStatus
                         THEN [js[j] EXCEPT !.status = "canceled"] ELSE js[j]],
    [r \in DOMAIN rs |-> IF rs[r].status \in ActiveStatus
                         THEN [rs[r] EXCEPT !.status = "canceled"] ELSE rs[r]]>>

\* cancel_session_job_attempts with p_park_phase_status.
Cancel ==
  /\ ActiveJobs # {}
  /\ LET c == CancelAll(jobs, runs) IN jobs' = c[1] /\ runs' = c[2]
  /\ phase' = IF phase = "in_progress" THEN "rejected" ELSE phase
  /\ gate' = IF phase = "in_progress" THEN 0 ELSE gate
  /\ UNCHANGED <<archived, stage, ver, curArt, maxVer, nArt, wk>>

\* archive_session_job_attempts (not the Linear "completed" variant).
Archive ==
  /\ ~archived
  /\ LET c == CancelAll(jobs, runs) IN jobs' = c[1] /\ runs' = c[2]
  /\ archived' = TRUE
  /\ phase' = IF phase = "in_progress" THEN "rejected" ELSE phase
  /\ gate' = 0
  /\ UNCHANGED <<stage, ver, curArt, maxVer, nArt, wk>>

\* unarchiveSession: one guarded UPDATE that restores the prior phase.
Unarchive ==
  /\ archived
  /\ archived' = FALSE
  /\ UNCHANGED <<phase, stage, ver, curArt, maxVer, nArt, jobs, runs, gate, wk>>

-----------------------------------------------------------------------------
Next ==
  \/ \E j \in JobIds : Claim(j)
  \/ \E k \in DOMAIN wk :
       \/ Load(k)
       \/ Start(k)
       \/ \E defer \in BOOLEAN : Adopt(k, defer)
       \/ \E retry \in BOOLEAN, byWorker \in BOOLEAN : Fail(k, retry, byWorker)
  \/ Promote
  \/ AutoRepair
  \/ ManualRetry
  \/ \E archiveOnFinal \in BOOLEAN : Approve(archiveOnFinal)
  \/ Reject
  \/ Cancel
  \/ Archive
  \/ Unarchive

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Properties                                                              *)

Phases == {"in_progress", "awaiting_review", "rejected", "approved"}
Statuses == {"queued", "running", "success", "error", "canceled"}

TypeOK ==
  /\ phase \in Phases /\ archived \in BOOLEAN /\ stage \in 1..NumStages
  /\ curArt \in 0..MaxArtifacts /\ gate \in 0..MaxArtifacts
  /\ \A j \in JobIds : jobs[j].status \in Statuses /\ jobs[j].attempt \in 0..MaxAttempts
  /\ \A r \in RunIds : runs[r].status \in Statuses /\ runs[r].job \in JobIds

\* The partial unique index agent_jobs_active_dedupe_key_idx.
OneActiveJob == Cardinality(ActiveJobs) <= 1

\* A reviewer is never shown an artifact while a generation is running.
NoReviewWhileGenerating ==
  phase = "awaiting_review" =>
    ~\E r \in RunIds : runs[r].attempt > 0 /\ runs[r].status = "running"

\* A session waiting for review always has something to review.
ReviewHasArtifact == phase = "awaiting_review" => curArt # 0

\* A successful job has a successful run for the attempt that closed it.
SuccessJobHasSuccessRun ==
  \A j \in JobIds : jobs[j].status = "success" =>
    \E r \in RunsOf(j) : runs[r].attempt = jobs[j].attempt /\ runs[r].status = "success"

\* An unarchived in_progress session has queued or running work, or a gate
\* that a sweep will release.  Otherwise nothing can move it again.
NoStrandedInProgress ==
  (phase = "in_progress" /\ ~archived) => (ActiveJobs # {} \/ gate # 0)

\* Archived and approved sessions hold no queue slot.
FrozenHasNoWork == (archived \/ phase = "approved") => ActiveJobs = {}

\* A run that is still executing belongs to a job that still owns the queue.
RunningRunHasRunningJob ==
  \A r \in RunIds : runs[r].status = "running" => jobs[runs[r].job].status = "running"

\* approved is terminal -- only within this model's scope.  The Linear
\* Rework route, left out above, intentionally moves an unarchived approved
\* session back to rejected (apply_linear_session_transition), so do not
\* read this property as a system-wide guarantee.
ApprovedIsTerminal == [][phase = "approved" => phase' = "approved"]_vars

=============================================================================
