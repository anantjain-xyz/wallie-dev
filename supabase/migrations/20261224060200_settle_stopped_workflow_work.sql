-- Migration: settle_stopped_workflow_work
--
-- Work that a workflow stopped must settle, and a workflow that cannot be
-- served must not hold up the shared maintenance queues.
--
-- * `claim_factory_workflow_accepted_triage_route` reads only running
--   workflows. Paused and canceled ones keep their row, and twelve of them
--   filled every batch.
-- * `dispatch_next_factory_workflow_review_repair` records `stale_review` for a
--   workflow without execution authority instead of aborting the whole pass.
-- * `dispatch_next_factory_workflow_exact_review` orders occurrences by their
--   last unsuccessful attempt, so sixteen blocked ones no longer fill every
--   batch.
-- * `control_factory_workflow_lifecycle` parks members that a cancel or a resume
--   leaves in progress without a job, and closes a validation session with the
--   job it retires, because resume admits a new one.
-- * `record_factory_workflow_branch_outcome` settles an attempt that a later
--   resume did not requeue.
-- * `cancel_session_mutation` and `archive_session_job_attempts` restore the
--   review or approval that a running join had reopened.
--
-- All functions keep their signatures. The updates at the end settle rows that
-- the earlier behavior left in progress.

set lock_timeout = '5s';

create table internal.factory_workflow_exact_review_dispatches (
  root_session_id uuid not null,
  workspace_id uuid not null,
  factory_id uuid not null,
  occurrence_id uuid not null,
  last_attempted_at timestamptz not null,
  primary key (root_session_id, occurrence_id),
  foreign key (root_session_id, occurrence_id)
    references internal.factory_workflow_node_occurrences (root_session_id, occurrence_id) on delete cascade,
  foreign key (root_session_id, workspace_id, factory_id)
    references public.sessions (id, workspace_id, factory_id) on delete cascade
);
comment on table internal.factory_workflow_exact_review_dispatches is
  'When maintenance last tried a due review occurrence without claiming it. Orders the shared dispatcher; it is not a review outcome.';
alter table internal.factory_workflow_exact_review_dispatches enable row level security;
revoke all on table internal.factory_workflow_exact_review_dispatches from public, anon, authenticated, service_role;

create or replace function public.claim_factory_workflow_accepted_triage_route(p_candidate_token uuid)
 RETURNS TABLE(root_session_id uuid, workspace_id uuid, factory_id uuid, occurrence_id uuid, node_id text, workflow_digest text, execution_generation bigint, ownership_token uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  pending internal.factory_workflow_triage_route_dispatches;
  binding internal.factory_workflow_triage_bindings;
  saved internal.factory_workflow_accepted_scopes;
  execution internal.factory_workflow_executions;
  adopted record;
  checked_at timestamptz := clock_timestamp();
begin
  perform internal.assert_checkpoint_publication_service();
  if p_candidate_token is null then return; end if;

  -- A retry after a lost HTTP reply reuses the exact current lease.
  return query
  select queued.root_session_id, queued.workspace_id, queued.factory_id, queued.occurrence_id,
    route.node_id, workflow.workflow_digest, workflow.generation, workflow.ownership_token
  from internal.factory_workflow_triage_route_dispatches queued
  join internal.factory_workflow_executions workflow
    on (workflow.root_session_id, workflow.generation, workflow.ownership_token) =
      (queued.root_session_id, queued.lease_generation, queued.lease_token)
  join internal.factory_workflow_node_occurrences route
    on (route.root_session_id, route.occurrence_id) = (queued.root_session_id, queued.occurrence_id)
  where queued.lease_token = p_candidate_token and queued.lease_expires_at > checked_at;
  if found then return; end if;
  if exists (select 1 from internal.factory_workflow_triage_route_dispatches leased
    where leased.lease_token = p_candidate_token) then return; end if;

  for pending in
    select queued.* from internal.factory_workflow_triage_route_dispatches queued
    join public.workspaces workspace on workspace.id = queued.workspace_id and workspace.deletion_requested_at is null
    join public.factories factory on (factory.id,factory.workspace_id,factory.status) =
      (queued.factory_id,queued.workspace_id,'active')
    join public.sessions root on (root.id,root.workspace_id,root.factory_id,root.phase_status) =
      (queued.root_session_id,queued.workspace_id,queued.factory_id,'approved')
    -- Only a running workflow can take ownership below. Others keep their row for
    -- a resume and must not fill the batch.
    join internal.factory_workflow_executions runnable on (runnable.root_session_id,runnable.lifecycle_status) =
      (queued.root_session_id,'running')
    where queued.finished_at is null and queued.due_at <= checked_at
      and (queued.lease_expires_at is null or queued.lease_expires_at <= checked_at)
    order by queued.due_at, queued.root_session_id limit 12
  loop
    -- Keep the same root-first order as approval, route admission and execution.
    perform 1 from public.workspaces workspace where workspace.id = pending.workspace_id
      and workspace.deletion_requested_at is null for share skip locked;
    if not found then continue; end if;
    perform 1 from public.factories factory
    where (factory.id,factory.workspace_id,factory.status) = (pending.factory_id,pending.workspace_id,'active')
    for share skip locked;
    if not found then continue; end if;
    perform 1 from public.sessions root
    where (root.id,root.workspace_id,root.factory_id,root.phase_status) =
      (pending.root_session_id,pending.workspace_id,pending.factory_id,'approved')
    for no key update skip locked;
    if not found then continue; end if;

    select workflow.* into execution from internal.factory_workflow_executions workflow
    where (workflow.root_session_id,workflow.workspace_id,workflow.factory_id) =
      (pending.root_session_id,pending.workspace_id,pending.factory_id)
    for no key update skip locked;
    if not found then continue; end if;
    select queued.* into pending from internal.factory_workflow_triage_route_dispatches queued
    where queued.root_session_id = pending.root_session_id and queued.finished_at is null
      and queued.due_at <= checked_at and (queued.lease_expires_at is null or queued.lease_expires_at <= checked_at)
    for update skip locked;
    if not found then continue; end if;

    -- If a manual owner began the same inference, leave its permit untouched.
    if exists (select 1 from internal.factory_workflow_foreman_runs invocation
      where (invocation.root_session_id,invocation.route_occurrence_id,invocation.status) =
        (pending.root_session_id,pending.occurrence_id,'issued') and invocation.deadline_at > checked_at)
    then continue; end if;

    select pinned.* into strict binding from internal.factory_workflow_triage_bindings pinned
    where (pinned.session_id,pinned.workspace_id,pinned.factory_id) =
      (pending.root_session_id,pending.workspace_id,pending.factory_id);
    select receipt.* into strict saved from internal.factory_workflow_accepted_scopes receipt
    where (receipt.receipt_id,receipt.session_id,receipt.graph_revision_id,receipt.workflow_digest,receipt.run_id) =
      (pending.scope_receipt_id,pending.root_session_id,execution.graph_revision_id,execution.workflow_digest,execution.graph_input_run_id);
    if internal.read_factory_workflow_current_scope_artifact(binding,saved) is null then
      update internal.factory_workflow_triage_route_dispatches queued
      set due_at = clock_timestamp() + interval '30 seconds' where queued.root_session_id = pending.root_session_id;
      continue;
    end if;

    select * into adopted from public.acquire_factory_workflow_ownership(pending.root_session_id,pending.workspace_id,
      pending.factory_id,execution.generation,p_candidate_token);
    if not found then continue; end if;
    update internal.factory_workflow_triage_route_dispatches queued
    set lease_token = adopted.ownership_token, lease_generation = adopted.execution_generation,
      lease_expires_at = clock_timestamp() + interval '90 seconds'
    where queued.root_session_id = pending.root_session_id;
    return query select pending.root_session_id,pending.workspace_id,pending.factory_id,pending.occurrence_id,
      route.node_id,execution.workflow_digest,adopted.execution_generation,adopted.ownership_token
    from internal.factory_workflow_node_occurrences route
    where (route.root_session_id,route.occurrence_id) = (pending.root_session_id,pending.occurrence_id);
    return;
  end loop;
end;
$$;

create or replace function public.dispatch_next_factory_workflow_review_repair()
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  due record;
  execution internal.factory_workflow_executions;
  progress jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  perform 1 from internal.git_continuity_release_control where singleton for share;
  -- Polling idle guard: see the comment above this function.
  if not exists (select 1 from internal.factory_workflow_exact_review_reports report
      join internal.factory_workflow_executions workflow using (root_session_id)
      where report.report->>'verdict' = 'findings' and workflow.lifecycle_status = 'running'
        and not exists (select 1 from internal.factory_workflow_repair_dispatch_outcomes outcome
          where (outcome.root_session_id,outcome.review_id) = (report.root_session_id,report.review_id))) then
    return false;
  end if;
  for due in
    select review.root_session_id,review.workspace_id,review.factory_id,review.review_id,report.receipt_id,review.checkpoint_run_id
    from internal.factory_workflow_exact_review_reports report
    join internal.factory_workflow_exact_reviews review using (root_session_id,review_id)
    join internal.factory_workflow_executions workflow on workflow.root_session_id = review.root_session_id
    join public.workspaces workspace on workspace.id = review.workspace_id and workspace.deletion_requested_at is null
    join public.factories factory on (factory.workspace_id,factory.id,factory.status) =
      (review.workspace_id,review.factory_id,'active')
    where report.report->>'verdict' = 'findings' and workflow.lifecycle_status = 'running'
      and not exists (select 1 from internal.factory_workflow_repair_dispatch_outcomes outcome
        where (outcome.root_session_id,outcome.review_id) = (review.root_session_id,review.review_id))
      and not exists (select 1 from internal.factory_workflow_review_repairs admitted
        where (admitted.root_session_id,admitted.review_id) = (review.root_session_id,review.review_id))
      and not exists (select 1 from public.agent_jobs job where (job.session_id,job.workspace_id) =
        (review.parent_session_id,review.workspace_id) and job.status in ('queued','started','running'))
    order by report.recorded_at,report.root_session_id,report.review_id
    limit 16
  loop
    perform 1 from public.workspaces workspace where workspace.id = due.workspace_id and workspace.deletion_requested_at is null
    for share skip locked;
    if not found then continue; end if;
    perform 1 from public.factories factory where (factory.workspace_id,factory.id,factory.status) =
      (due.workspace_id,due.factory_id,'active') for share skip locked;
    if not found then continue; end if;
    perform 1 from public.sessions root where (root.id,root.workspace_id,root.factory_id) =
      (due.root_session_id,due.workspace_id,due.factory_id) for no key update skip locked;
    if not found then continue; end if;
    select workflow.* into execution from internal.factory_workflow_executions workflow
    where workflow.root_session_id = due.root_session_id and workflow.lifecycle_status = 'running'
    for no key update skip locked;
    if not found then continue; end if;

    begin
      progress := public.admit_factory_workflow_review_repair(due.root_session_id,due.workspace_id,due.factory_id,
        execution.generation,execution.ownership_token,due.review_id,due.receipt_id,due.checkpoint_run_id);
    exception when insufficient_privilege or sqlstate 'PT422' then
      -- Admission returns the same result for an unusable lineage. Recording it
      -- lets the next pass reach other workflows.
      progress := jsonb_build_object('status','stale_review');
    end;
    insert into internal.factory_workflow_repair_dispatch_outcomes(root_session_id,review_id,progress)
    values (due.root_session_id,due.review_id,progress) on conflict do nothing;
    return true;
  end loop;
  return false;
end;
$$;

create or replace function public.dispatch_next_factory_workflow_exact_review(p_permit uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  due record;
  execution internal.factory_workflow_executions;
  claim jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_permit is null then return null; end if;
  -- Polling idle guard: see the comment above this function.
  if not exists (select 1 from internal.factory_workflow_node_occurrences occurrence
      join internal.factory_workflow_executions workflow using (root_session_id)
      where occurrence.node_kind = 'review' and workflow.lifecycle_status = 'running') then
    return null;
  end if;
  for due in
    select occurrence.root_session_id, occurrence.occurrence_id, workflow.workspace_id, workflow.factory_id
    from internal.factory_workflow_node_occurrences occurrence
    join internal.factory_workflow_executions workflow using (root_session_id)
    join public.workspaces workspace on workspace.id = workflow.workspace_id and workspace.deletion_requested_at is null
    join public.factories factory on (factory.id,factory.workspace_id,factory.status) =
      (workflow.factory_id,workflow.workspace_id,'active')
    left join internal.factory_workflow_exact_reviews review on (review.root_session_id,review.review_occurrence_id) =
      (occurrence.root_session_id,occurrence.occurrence_id)
    left join internal.factory_workflow_exact_review_dispatches dispatch on (dispatch.root_session_id,dispatch.occurrence_id) =
      (occurrence.root_session_id,occurrence.occurrence_id)
    where occurrence.node_kind = 'review' and workflow.lifecycle_status = 'running'
      and not exists (select 1 from internal.factory_workflow_exact_review_failures failure
        where (failure.root_session_id, failure.review_id) = (review.root_session_id, review.review_id))
      and not exists (select 1 from internal.factory_workflow_review_attempts attempt
        where (attempt.root_session_id,attempt.review_id) = (review.root_session_id,review.review_id))
      and (not exists (select 1 from internal.factory_workflow_review_repairs repair
          where (repair.root_session_id,repair.next_review_occurrence_id) = (occurrence.root_session_id,occurrence.occurrence_id))
        or exists (select 1 from internal.factory_workflow_review_repairs repair
          join internal.factory_workflow_exact_reviews prior on (prior.root_session_id,prior.review_id) = (repair.root_session_id,repair.review_id)
          join public.session_git_heads head on (head.session_id,head.workspace_id) = (prior.parent_session_id,prior.workspace_id)
          join public.session_git_checkpoints checkpoint on (checkpoint.run_id,checkpoint.job_id) = (head.checkpoint_run_id,repair.job_id)
          where (repair.root_session_id,repair.next_review_occurrence_id) = (occurrence.root_session_id,occurrence.occurrence_id)))
    order by dispatch.last_attempted_at nulls first,occurrence.admitted_at,occurrence.root_session_id,occurrence.occurrence_id
    limit 16
  loop
    perform 1 from public.workspaces workspace where workspace.id = due.workspace_id and workspace.deletion_requested_at is null
    for share skip locked;
    if not found then continue; end if;
    perform 1 from public.factories factory where (factory.workspace_id,factory.id,factory.status) =
      (due.workspace_id,due.factory_id,'active') for share skip locked;
    if not found then continue; end if;
    perform 1 from public.sessions session where (session.id,session.workspace_id,session.factory_id) =
      (due.root_session_id,due.workspace_id,due.factory_id) for no key update skip locked;
    if not found then continue; end if;
    select workflow.* into execution from internal.factory_workflow_executions workflow
    where workflow.root_session_id = due.root_session_id and workflow.lifecycle_status = 'running'
    for no key update skip locked;
    if not found then continue; end if;
    begin
      claim := public.claim_factory_workflow_exact_review(due.root_session_id,due.workspace_id,due.factory_id,
        execution.generation,execution.ownership_token,due.occurrence_id,p_permit);
    exception when sqlstate 'PT422' or insufficient_privilege then
      claim := null;
    end;
    if claim is not null then
      return claim || jsonb_build_object('rootSessionId',due.root_session_id,'workspaceId',due.workspace_id,
        'factoryId',due.factory_id,'occurrenceId',due.occurrence_id,'generation',execution.generation,
        'ownershipToken',execution.ownership_token);
    end if;
    -- The blocker can clear, for example when a member unarchives the session,
    -- so try this occurrence again after the others.
    insert into internal.factory_workflow_exact_review_dispatches(
      root_session_id,workspace_id,factory_id,occurrence_id,last_attempted_at)
    values (due.root_session_id,due.workspace_id,due.factory_id,due.occurrence_id,clock_timestamp())
    on conflict (root_session_id,occurrence_id) do update set last_attempted_at = excluded.last_attempted_at;
  end loop;
  return null;
end;
$$;

create or replace function public.record_factory_workflow_branch_outcome(p_root_session_id uuid, p_workspace_id uuid, p_factory_id uuid, p_expected_generation bigint, p_ownership_token uuid, p_group_id uuid, p_branch_edge_id text, p_job_id uuid, p_attempt_count integer, p_run_id uuid)
 RETURNS TABLE(outcome_id uuid, outcome factory_workflow_node_outcome, created boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  execution internal.factory_workflow_executions;
  manifest internal.factory_workflow_branch_groups;
  slot internal.factory_workflow_branch_slots;
  marker internal.factory_workflow_delegations;
  receipt internal.factory_workflow_branch_outcomes;
  child public.sessions;
  job public.agent_jobs;
  run public.agent_runs;
  terminal_run_id uuid;
  checkpoint public.session_git_checkpoints;
  verified_retained_ref text;
  completion_ref text;
  branch_outcome public.factory_workflow_node_outcome;
begin
  execution := internal.lock_factory_workflow_owner(p_root_session_id, p_workspace_id, p_factory_id,
    p_expected_generation, p_ownership_token);
  select groups.* into manifest from internal.factory_workflow_branch_groups groups
  where (groups.root_session_id, groups.workspace_id, groups.factory_id, groups.group_id) =
    (p_root_session_id, p_workspace_id, p_factory_id, p_group_id);
  if not found then raise exception 'The workflow branch group is unavailable.' using errcode = 'PT404'; end if;
  select slots.* into slot from internal.factory_workflow_branch_slots slots
  where (slots.root_session_id, slots.group_id, slots.branch_edge_id) =
    (p_root_session_id, p_group_id, p_branch_edge_id);
  if not found then raise exception 'The workflow branch slot is unavailable.' using errcode = 'PT404'; end if;

  select stored.* into receipt from internal.factory_workflow_branch_outcomes stored
  where (stored.root_session_id, stored.slot_id) = (p_root_session_id, slot.slot_id);
  if found then
    if (receipt.job_id, receipt.attempt_count, receipt.run_id) is distinct from (p_job_id, p_attempt_count, p_run_id) then
      raise exception 'The branch slot already has a different terminal attempt.' using errcode = 'PT409';
    end if;
    return query select receipt.outcome_id, receipt.outcome, false;
    return;
  end if;

  select delegation.* into marker from internal.factory_workflow_delegations delegation
  where (delegation.root_session_id, delegation.workspace_id, delegation.factory_id, delegation.source_branch_slot_id) =
    (p_root_session_id, p_workspace_id, p_factory_id, slot.slot_id);
  if not found then return; end if;
  if not internal.recheck_factory_workflow_delegation_lineage(p_root_session_id, p_workspace_id, p_factory_id, manifest.parent_session_id) then
    raise exception 'The branch parent is unavailable.' using errcode = 'PT409';
  end if;
  select session.* into strict child from public.sessions session
  where (session.id, session.workspace_id, session.factory_id) = (marker.child_session_id, p_workspace_id, p_factory_id)
  for no key update;
  select current_job.* into job from public.agent_jobs current_job
  where current_job.id = (internal.factory_workflow_branch_current_job(p_root_session_id, p_workspace_id, child.id)).id
  for update;
  if not found or (job.id, job.attempt_count) is distinct from (p_job_id, p_attempt_count) then
    raise exception 'The exact current branch attempt is unavailable.' using errcode = 'PT409';
  end if;
  terminal_run_id := (internal.factory_workflow_branch_terminal_run(p_root_session_id, job)).id;
  if terminal_run_id is distinct from p_run_id or
    (terminal_run_id is null and job.status not in ('error', 'canceled')) then
    raise exception 'The exact current branch attempt is unavailable.' using errcode = 'PT409';
  end if;
  if terminal_run_id is not null then
    select exact_run.* into run from public.agent_runs exact_run where exact_run.id = terminal_run_id for share;
    if not found then raise exception 'The exact current branch attempt is unavailable.' using errcode = 'PT409'; end if;
  end if;

  if job.status = 'success' and run.status = 'success' then
    perform internal.recheck_session_execution_grant(child);
    completion_ref := internal.factory_workflow_delegated_completion_ref(marker);
    if completion_ref is distinct from 'delegated-checkpoint:' || run.id then return; end if;
    select accepted.* into strict checkpoint from public.session_git_checkpoints accepted
    where (accepted.run_id, accepted.session_id, accepted.workspace_id) = (run.id, child.id, p_workspace_id);
    select source.input_ref into strict verified_retained_ref
    from internal.checkpoint_execution_input(run.id, child.id, p_workspace_id) source;
    branch_outcome := 'succeeded';
  elsif (job.status = 'error' and (run.id is null or run.status = 'error'))
    or (job.status = 'canceled' and (run.id is null or run.status = 'canceled')) then
    -- Pause retirement is provisional until the resume that follows it. A child
    -- that resume did not requeue, for example because its own budget is
    -- exhausted, cannot start again. An explicit archive also prevents resume.
    -- Both leave the exact retired cancellation final.
    if child.phase_status = 'approved' or (
      child.archived_at is null
      and not internal.factory_workflow_branch_resume_waits_for_claim(p_root_session_id, job) and exists (
        select 1 from internal.factory_workflow_lifecycle_commands command
        cross join lateral jsonb_array_elements(command.receipt->'retired') retired
        cross join lateral jsonb_array_elements(retired->'jobs') attempt
        where command.root_session_id = p_root_session_id and command.action = 'pause'
          and (attempt->>'jobId', attempt->>'attemptCount') = (job.id::text, job.attempt_count::text)
          and not exists (select 1 from internal.factory_workflow_lifecycle_commands resumed
            where (resumed.root_session_id, resumed.action, resumed.expected_generation) =
              (command.root_session_id, 'resume', command.applied_generation))
      )
    ) then return; end if;
    branch_outcome := case when job.status = 'error' then 'failed' else 'canceled' end;
  else
    return;
  end if;

  insert into internal.factory_workflow_branch_outcomes(
    root_session_id, slot_id, outcome, child_session_id, job_id, attempt_count, run_id, run_started,
    checkpoint_run_id, artifact_id, attempt_input_sha, output_sha, retained_ref, recorded_generation
  ) values (
    p_root_session_id, slot.slot_id, branch_outcome, child.id, job.id, p_attempt_count, run.id,
    run.attempt_count is not null, checkpoint.run_id, checkpoint.artifact_id, checkpoint.input_sha, checkpoint.output_sha,
    verified_retained_ref, execution.generation
  ) returning * into receipt;
  perform internal.insert_factory_workflow_node_result(execution, marker.target_occurrence_id,
    branch_outcome, 'branch-outcome:' || receipt.outcome_id);
  return query select receipt.outcome_id, receipt.outcome, true;
end;
$$;

create or replace function public.control_factory_workflow_lifecycle(p_root_session_id uuid, p_workspace_id uuid, p_factory_id uuid, p_expected_generation bigint, p_request_id uuid, p_action text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  execution internal.factory_workflow_executions;
  prior internal.factory_workflow_lifecycle_commands;
  owner public.sessions;
  parent_id uuid;
  member_ids uuid[];
  settled_ids uuid[];
  prior_state text;
  next_state text;
  pause_receipt jsonb;
  retired jsonb := '[]'::jsonb;
  resumed jsonb := '[]'::jsonb;
  retirement record;
  restart record;
  resume_input jsonb;
  receipt jsonb;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_request_id is null or coalesce(p_action, '') not in ('pause', 'resume', 'cancel')
    or p_expected_generation is null or p_expected_generation not between 1 and 9007199254740990 then
    raise exception 'Invalid workflow lifecycle command.' using errcode = '22023';
  end if;

  perform internal.lock_factory_workflow_root(p_root_session_id, p_workspace_id, p_factory_id);
  select workflow.* into execution from internal.factory_workflow_executions workflow
  where (workflow.root_session_id, workflow.workspace_id, workflow.factory_id) =
    (p_root_session_id, p_workspace_id, p_factory_id) and workflow.graph_revision_id is not null
  for no key update;
  if not found then raise exception 'Workflow graph is unavailable.' using errcode = 'PT404'; end if;
  select command.* into prior from internal.factory_workflow_lifecycle_commands command
  where (command.root_session_id, command.request_id) = (p_root_session_id, p_request_id);
  if found then
    if (prior.expected_generation, prior.action) is distinct from (p_expected_generation, p_action) then
      raise exception 'The workflow request was already used with different intent.' using errcode = 'PT409';
    end if;
    return prior.receipt;
  end if;
  if execution.generation is distinct from p_expected_generation then
    raise exception 'Workflow generation is stale.' using errcode = 'PT409';
  end if;
  prior_state := execution.lifecycle_status;
  if prior_state = 'canceled' or (p_action = 'pause' and prior_state <> 'running')
    or (p_action = 'resume' and prior_state <> 'paused') then
    raise exception 'The workflow lifecycle transition is unavailable.' using errcode = 'PT409';
  end if;
  next_state := case p_action when 'pause' then 'paused' when 'resume' then 'running' else 'canceled' end;

  select array_prepend(p_root_session_id, coalesce(array_agg(member.session_id order by member.session_id), '{}'::uuid[]))
  into member_ids from (
    select marker.child_session_id as session_id from internal.factory_workflow_delegations marker
    where (marker.root_session_id, marker.workspace_id, marker.factory_id) = (p_root_session_id, p_workspace_id, p_factory_id)
    union all
    select validation.session_id from internal.factory_workflow_repository_validation_jobs validation
    join internal.factory_workflow_repository_delivery_targets target using (root_session_id, join_id, repository_id)
    where (validation.root_session_id, target.workspace_id, target.factory_id) = (p_root_session_id, p_workspace_id, p_factory_id)
  ) member;
  perform 1 from public.sessions session
  where (session.workspace_id, session.factory_id) = (p_workspace_id, p_factory_id) and session.id = any(member_ids)
  order by session.id <> p_root_session_id, session.id for no key update;

  if p_action = 'resume' then
    select root.* into owner from public.sessions root
    join public.session_factory_admission_inputs pin
      on (pin.session_id, pin.workspace_id, pin.factory_id, pin.definition_revision_id) =
        (root.id, root.workspace_id, root.factory_id, root.factory_definition_revision_id)
    where (root.id, root.workspace_id, root.factory_id) = (p_root_session_id, p_workspace_id, p_factory_id)
      and (pin.definition_revision_id, pin.definition_digest) =
        (execution.definition_revision_id, execution.definition_digest)
      and root.execute_pinned_definition and (root.archived_at is null or root.phase_status = 'approved')
      and root.execution_policy_revision_id is not distinct from pin.execution_policy_revision_id;
    if not found then
      raise exception 'The workflow root cannot resume its pinned execution.' using errcode = 'PT409';
    end if;
    perform internal.recheck_session_execution_grant(owner);
    if not internal.session_execution_admissible(owner.id, owner.workspace_id) then
      raise exception 'The workflow root execution budget is exhausted.' using errcode = 'PT409';
    end if;

    select command.receipt into strict pause_receipt from internal.factory_workflow_lifecycle_commands command
    where (command.root_session_id, command.applied_generation, command.action) =
      (p_root_session_id, p_expected_generation, 'pause');
  end if;

  update internal.factory_workflow_executions workflow
  set lifecycle_status = next_state, generation = workflow.generation + 1, ownership_token = gen_random_uuid()
  where workflow.root_session_id = p_root_session_id returning * into execution;

  if p_action = 'resume' then
    for resume_input in select value from jsonb_array_elements(pause_receipt->'retired')
      where value->'restartRequired' = 'true'::jsonb
    loop
      select session.* into owner from public.sessions session
      where (session.id::text, session.workspace_id, session.factory_id, session.current_stage_id::text,
        session.current_artifact_version) = (resume_input->>'sessionId', p_workspace_id, p_factory_id,
        resume_input->>'stageId', (resume_input->>'artifactVersion')::integer)
        and session.id = any(member_ids) and session.archived_at is null
        and session.current_artifact_id::text is not distinct from resume_input->>'artifactId'
        and session.phase_status in ('in_progress', 'rejected', 'awaiting_review');
      if not found or not internal.session_execution_admissible(owner.id, owner.workspace_id) then continue; end if;

      if owner.id <> p_root_session_id then
        select marker.parent_session_id into parent_id from internal.factory_workflow_delegations marker
        where (marker.root_session_id, marker.workspace_id, marker.factory_id, marker.child_session_id) =
          (p_root_session_id, p_workspace_id, p_factory_id, owner.id);
        if not found or not internal.recheck_factory_workflow_delegation_lineage(
          p_root_session_id, p_workspace_id, p_factory_id, parent_id
        ) then continue; end if;
      end if;
      perform internal.recheck_session_execution_grant(owner);

      -- The job already owns the exact feedback, retry origin, and Git
      -- input. The queue assigns a fresh attempt and run on its next claim.
      update public.agent_jobs job
      set status = 'queued', finished_at = null, scheduled_at = null, started_at = null, last_error = null,
        claimed_worker_runtime = null, git_continuity_release_revision = null
      where (job.id::text, job.workspace_id, job.session_id, job.stage_id, job.attempt_count) =
        (resume_input#>>'{jobs,0,jobId}', owner.workspace_id, owner.id, owner.current_stage_id,
          (resume_input#>>'{jobs,0,attemptCount}')::integer)
        and job.status = 'canceled'
      returning job.id, job.attempt_count + 1 as next_attempt into restart;
      if found then
        if execution.workflow_json::jsonb ? 'delegationPolicy'
          and not internal.reserve_factory_workflow_attempt(execution, owner.id, restart.id, restart.next_attempt) then
          raise exception 'The workflow budget cannot restart the paused attempt.' using errcode = 'PT409';
        end if;
        resumed := resumed || jsonb_build_array(jsonb_build_object(
          'sessionId', owner.id, 'jobId', restart.id, 'attemptCount', restart.next_attempt));
      end if;
    end loop;
    select coalesce(array_agg((value->>'sessionId')::uuid), '{}') into settled_ids
    from jsonb_array_elements(pause_receipt->'retired') where value->'restartRequired' = 'true'::jsonb;
  else
    for owner in select session.* from public.sessions session
      where (session.workspace_id, session.factory_id) = (p_workspace_id, p_factory_id)
        and session.id = any(member_ids)
        and exists (select 1 from public.agent_jobs job
          where (job.session_id, job.workspace_id) = (session.id, session.workspace_id)
            and (job.status in ('started', 'running') or (job.status = 'queued' and (
              p_action = 'cancel' or internal.is_factory_workflow_join_job(job.id)
              or internal.is_factory_workflow_repository_validation_job(job.id)))))
      order by session.id <> p_root_session_id, session.id
    loop
      select * into strict retirement from public.cancel_session_job_attempts(owner.id, owner.workspace_id,
        case p_action when 'pause' then 'Workflow paused.' else 'Workflow canceled.' end,
        null, p_action = 'cancel');
      if cardinality(retirement.job_ids) > 0 then
        perform internal.park_factory_workflow_join_review(retirement.job_ids);
        -- Resume admits a new session for an unfinished repository validation.
        if exists (select 1 from unnest(retirement.job_ids) exact(id)
          where internal.is_factory_workflow_repository_validation_job(exact.id)) then
          update public.sessions session set phase_status = 'rejected', archived_at = clock_timestamp()
          where session.id = owner.id;
        end if;
        retired := retired || jsonb_build_array(jsonb_build_object(
          'sessionId', owner.id, 'jobIds', retirement.job_ids, 'runIds', retirement.run_ids,
          'jobs', (select jsonb_agg(jsonb_build_object('jobId', job.id, 'attemptCount', job.attempt_count) order by job.id)
            from public.agent_jobs job where job.id = any(retirement.job_ids)),
          'stageId', owner.current_stage_id, 'artifactId', owner.current_artifact_id,
          'artifactVersion', owner.current_artifact_version,
          'restartRequired', p_action = 'pause' and owner.archived_at is null
            and not exists (select 1 from unnest(retirement.job_ids) exact(id)
              where internal.is_factory_workflow_join_job(exact.id) or internal.is_factory_workflow_repository_validation_job(exact.id))
            and owner.phase_status in ('in_progress', 'rejected', 'awaiting_review')
            and not exists (select 1 from public.agent_runs run
              where run.id = any(retirement.run_ids) and run.status = 'success')
        ));
      end if;
    end loop;
    if p_action = 'cancel' then settled_ids := member_ids; end if;
  end if;

  -- Pause keeps a retired stage in progress for its resume. Park it once that
  -- resume skipped it or the workflow is canceled, because no job is left to
  -- move it. This runs after the resume loop, whose lineage check refuses a
  -- rejected ancestor. A stage that waits for its pull request sync has no job
  -- either and still finishes by itself.
  update public.sessions session set phase_status = 'rejected'
  where (session.workspace_id, session.factory_id) = (p_workspace_id, p_factory_id)
    and session.id = any(settled_ids) and session.id = any(member_ids)
    and session.phase_status = 'in_progress' and session.archived_at is null
    and not exists (select 1 from public.agent_jobs job
      where (job.session_id, job.workspace_id) = (session.id, session.workspace_id)
        and job.status in ('queued', 'started', 'running'))
    and not exists (select 1 from public.session_pr_sync sync
      where sync.session_id = session.id and sync.pending_review_artifact_id is not null);

  receipt := jsonb_build_object('requestId', p_request_id, 'action', p_action,
    'generation', execution.generation, 'lifecycleStatus', execution.lifecycle_status, 'retired', retired, 'resumed', resumed);
  insert into internal.factory_workflow_lifecycle_commands(root_session_id, request_id, expected_generation, action, applied_generation, receipt)
  values (p_root_session_id, p_request_id, p_expected_generation, p_action, execution.generation, receipt);
  return receipt;
end;
$$;

create or replace function internal.cancel_session_mutation(p_actor internal.session_mutation_actor, p_intent jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $$
declare
  target public.sessions;
  expected_run_id uuid := (p_intent->>'expectedRunId')::uuid;
  target_session_id uuid := (p_intent->>'sessionId')::uuid;
  canceled record;
  reason text;
begin
  if p_actor.service_principal_id is not null then
    target := internal.lock_machine_session_mutation_target(p_actor, target_session_id);
    reason := 'Stage canceled by an authorized factory client.';
  else
    select * into target from public.sessions session
    where (session.id, session.workspace_id, session.factory_id) =
      (target_session_id, p_actor.workspace_id, p_actor.factory_id)
      and session.github_repository_id is not distinct from p_actor.writer_repository_id
    for no key update;
    if not found then raise exception 'Session not found.' using errcode = 'PT404'; end if;
    reason := 'Stage canceled by a workspace member.';
  end if;

  if target.phase_status <> 'in_progress' or target.archived_at is not null then
    raise exception 'Session is not generating.' using errcode = 'P0003';
  end if;
  select * into strict canceled from public.cancel_session_job_attempts(
    target.id, target.workspace_id, reason, expected_run_id, true);
  if not (expected_run_id = any(canceled.run_ids)) then
    raise exception 'Session generation changed.' using errcode = 'P0003';
  end if;
  -- A join reopens a reviewed or approved stage. Canceling it returns the stage
  -- to that state, as every other join retirement does.
  perform internal.park_factory_workflow_join_review(canceled.job_ids);

  insert into public.agent_run_messages (workspace_id, agent_run_id, kind, message_md)
  select target.workspace_id, run.id, 'worker_error', '**Canceled:** ' || reason
  from public.agent_runs run
  where run.workspace_id = target.workspace_id and run.id = any(canceled.run_ids) and run.status = 'canceled';
  return jsonb_build_object('sessionId', target.id, 'jobIds', canceled.job_ids, 'runIds', canceled.run_ids);
end;
$$;

create or replace function public.archive_session_job_attempts(p_session_id uuid, p_workspace_id uuid, p_reason text, p_completed boolean DEFAULT false)
 RETURNS TABLE(job_ids uuid[], run_ids uuid[])
 LANGUAGE plpgsql
 SET search_path TO ''
AS $$
declare s public.sessions%rowtype; canceled_jobs uuid[]; canceled_runs uuid[];
begin
  select * into s from public.sessions
  where id = p_session_id and workspace_id = p_workspace_id for no key update;
  if not found then return query select '{}'::uuid[], '{}'::uuid[]; return; end if;
  select canceled.job_ids, canceled.run_ids into canceled_jobs, canceled_runs
  from public.cancel_session_job_attempts(s.id, s.workspace_id, p_reason, null, false) canceled;
  -- Restore the review or approval that a running join reopened before the
  -- archive below decides which phase to keep.
  perform internal.park_factory_workflow_join_review(canceled_jobs);
  select * into strict s from public.sessions where id = p_session_id;
  if s.archived_at is null or p_completed then
    update public.sessions set archived_at = coalesce(s.archived_at, now()),
      phase_status = case when p_completed then 'approved'::public.pipeline_phase_status
        when s.phase_status = 'in_progress' then 'rejected'::public.pipeline_phase_status
        else s.phase_status end
    where id = s.id;
  end if;
  perform internal.clear_session_pending_review(s.id);
  return query select canceled_jobs, canceled_runs;
end;
$$;

-- Close validation sessions that a pause retired and a resume replaced.
update public.sessions session set phase_status = 'rejected', archived_at = clock_timestamp()
where session.phase_status = 'in_progress' and session.archived_at is null
  and exists (select 1 from internal.factory_workflow_repository_validation_jobs validation
    where validation.session_id = session.id)
  and not exists (select 1 from public.agent_jobs job
    where job.session_id = session.id and job.status in ('queued', 'started', 'running'))
  and not exists (select 1 from public.session_pr_sync sync
    where sync.session_id = session.id and sync.pending_review_artifact_id is not null);

-- Park members of canceled workflows, and members that a later resume skipped.
update public.sessions session set phase_status = 'rejected'
where session.phase_status = 'in_progress' and session.archived_at is null
  and exists (
    select 1 from internal.factory_workflow_executions workflow
    where (workflow.root_session_id = session.id or exists (
        select 1 from internal.factory_workflow_delegations member
        where (member.root_session_id, member.child_session_id) = (workflow.root_session_id, session.id)))
      and (workflow.lifecycle_status = 'canceled' or (workflow.lifecycle_status = 'running' and exists (
        select 1 from internal.factory_workflow_lifecycle_commands paused
        join internal.factory_workflow_lifecycle_commands resumed
          on (resumed.root_session_id, resumed.action, resumed.expected_generation) =
            (paused.root_session_id, 'resume', paused.applied_generation)
        cross join lateral jsonb_array_elements(paused.receipt->'retired') retired
        where paused.root_session_id = workflow.root_session_id and paused.action = 'pause'
          and retired->>'sessionId' = session.id::text and retired->'restartRequired' = 'true'::jsonb))))
  and not exists (select 1 from public.agent_jobs job
    where job.session_id = session.id and job.status in ('queued', 'started', 'running'))
  and not exists (select 1 from public.session_pr_sync sync
    where sync.session_id = session.id and sync.pending_review_artifact_id is not null);
