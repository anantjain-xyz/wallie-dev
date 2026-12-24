begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
\set op651_fixture_namespace 65220000
\set op651_open_groups true
\set op651_parallel_only true
\ir fixtures/factory_workflow_branch.psql

-- A child can reach its elapsed budget while its job is still active, for
-- example when its worker died before the stall sweep.
create temp table paused_child as select slot.* from pg_temp.admit_slot('parallel','run.required') slot;
create function pg_temp.start_paused_child() returns uuid language plpgsql as $$
declare job public.agent_jobs; started uuid;
begin
  update public.agent_jobs set created_at = '2000-01-01' where id = (select job_id from paused_child);
  select * into strict job from public.claim_next_agent_job(false, 1000, 'node');
  if job.id is distinct from (select job_id from paused_child) then raise exception 'Claimed an unrelated job'; end if;
  started := public.start_session_job_attempt(job.id, job.attempt_count, job.stage_id, 0,
    'codex', 'gpt-5.5', 'code', 'wallie/op651-resume');
  if started is null then raise exception 'The child did not start'; end if;
  return started;
end;
$$;
-- Cancellation stamps the transaction time, so the run is aged from that time too.
create temp table started_child as select pg_temp.start_paused_child() as run_id;
update public.agent_runs run set started_at = now()
  - ((policy.requirements->>'maxExecutionMs')::bigint + 1000) * interval '1 millisecond'
from public.sessions session join public.execution_policy_revisions policy on policy.id = session.execution_policy_revision_id
where run.id = (select run_id from started_child) and session.id = run.session_id;

create function pg_temp.control_branch_workflow(p_request_slot integer, p_action text) returns jsonb language sql as $$
  select public.control_factory_workflow_lifecycle_for_user(root."sessionId", root.workspace_id, root.factory_id,
    pg_temp.op651_id(1), workflow.generation, pg_temp.op651_id(p_request_slot), p_action)
  from branch_owner root join internal.factory_workflow_executions workflow on workflow.root_session_id = root."sessionId"
  where root.scenario = 'parallel'
$$;
create function pg_temp.advance_branches() returns jsonb language sql as $$
  select public.advance_factory_workflow_branch_occurrence(root."sessionId", root.workspace_id, root.factory_id,
    workflow.generation, workflow.ownership_token, root.entry_occurrence_id)
  from branch_owner root join internal.factory_workflow_executions workflow on workflow.root_session_id = root."sessionId"
  where root.scenario = 'parallel'
$$;

select is(pg_temp.control_branch_workflow(341, 'pause')->>'lifecycleStatus', 'paused', 'a manager pauses the running child');
create temp table resumed as select pg_temp.control_branch_workflow(342, 'resume') as receipt;
select ok((select receipt->>'lifecycleStatus' = 'running' and receipt->'resumed' = '[]'::jsonb from resumed),
  'resume cannot restart a child that used its own budget');
select isnt((select session.phase_status::text from public.sessions session join paused_child on child_session_id = session.id),
  'in_progress', 'the skipped child does not stay in progress without a job');
select is(pg_temp.advance_branches()->>'joinStatus', 'required_blocked',
  'the join reports the required branch that can no longer finish');
select is((select outcome.outcome::text from internal.factory_workflow_branch_outcomes outcome
  join paused_child child on (child.child_session_id, child.job_id) = (outcome.child_session_id, outcome.job_id)),
  'canceled', 'the skipped attempt settles as canceled');

select * from finish();
rollback;
