-- Read-only queries for the diagnose-session skill. Replace the :placeholders
-- before running; every table and column here exists in
-- src/lib/supabase/database.types.ts.

-- 1. The session. Keep its id (:session_id) for the queries below.
select s.id, s.number, s.title, s.phase_status, s.rejection_count, s.execution_repair_attempts,
       s.execution_exhaustion_code, s.execution_exhaustion_detail, s.execute_pinned_definition,
       s.current_stage_id, s.current_artifact_version, s.created_at, s.updated_at, s.archived_at
from sessions s join workspaces w on w.id = s.workspace_id
where w.slug = :workspace_slug and s.number = :session_number;

-- 2. Jobs: one row per enqueued unit of work.
select j.id, j.stage_slug, j.status, j.trigger_type, j.is_repair, j.attempt_count,
       j.claimed_worker_runtime, j.scheduled_at, j.started_at, j.finished_at, left(j.last_error, 600) as last_error
from agent_jobs j where j.session_id = :session_id order by j.created_at;

-- 3. Runs: one row per agent execution.
select r.id, r.agent_job_id, r.stage_slug, r.run_type, r.status, r.attempt_count, r.model_provider, r.model_name,
       r.sandbox_provider, r.sandbox_id, r.started_at, r.last_activity_at, r.finished_at,
       r.input_tokens, r.output_tokens, r.total_cost_usd, r.usage_unavailable_reason, r.source_recovery_required
from agent_runs r where r.session_id = :session_id order by r.created_at;

-- 4a/4b. The last events and messages of one run (:run_id).
select e.sequence, e.attempt_count, e.kind, e.created_at, left(e.payload::text, 400) as payload
from agent_run_events e where e.agent_run_id = :run_id order by e.sequence desc limit 40;
select m.kind, m.created_at, left(m.message_md, 600) as message
from agent_run_messages m where m.agent_run_id = :run_id order by m.created_at desc limit 20;

-- 5a/5b. Phase timings against budgets, and the manifest the attempt ran with (:run_id).
select t.attempt_count, t.ordinal, t.phase, t.outcome, t.started_at, t.ended_at, t.budget_ms,
       round(extract(epoch from (t.ended_at - t.started_at)) * 1000) as elapsed_ms
from session_attempt_phase_timings t where t.run_id = :run_id order by t.attempt_count, t.ordinal;
select m.attempt_count, m.worker_runtime, m.sandbox_provider, m.model_provider, m.model_name, m.agent_effort, m.max_turns,
       m.base_branch, m.checkout_sha, m.input_ref, m.input_sha, m.definition_revision_id, m.execution_policy_revision_id, m.created_at
from session_attempt_manifests m where m.run_id = :run_id order by m.attempt_count;

-- 6a/6b. Dispatch of one job (:job_id), and the most recent worker heartbeats.
select d.attempt_count, d.workflow_id, d.created_at, d.dispatched_at, d.execution_started_at, d.deadline_at
from worker_dispatches d where d.job_id = :job_id order by d.attempt_count;
select h.worker_id, h.started_at, h.last_heartbeat_at, h.active_job_ids, h.metadata
from worker_heartbeats h order by h.last_heartbeat_at desc limit 5;

-- 7a/7b/7c. Checkpoint publication, validation plans and accepted artifact versions.
select p.attempt_count, p.status, p.last_error_code, p.publication_attempt_count, p.retained_ref, p.remote_verified_sha,
       p.remote_verified_at, p.adopted_at, p.deadline_at, p.next_attempt_at, p.lease_expires_at
from session_checkpoint_publications p where p.session_id = :session_id order by p.created_at;
select v.attempt_count, v.commit_sha, v.validation_tree_sha, v.created_at, left(v.plan::text, 400) as plan
from session_validation_plans v where v.session_id = :session_id order by v.created_at;
select a.stage_slug, a.version, a.created_at from session_artifacts a where a.session_id = :session_id order by a.created_at;
