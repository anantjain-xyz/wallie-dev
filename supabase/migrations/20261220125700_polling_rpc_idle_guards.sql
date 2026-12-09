-- The worker polls the RPCs below many times a minute. On a mostly idle
-- database each call spends almost all of its time planning a wide candidate
-- query (and loading the catalog entries of every relation it joins) that then
-- finds no row. This migration adds a cheap EXISTS guard to each one, in the
-- style of 20261219100000_guard_benchmark_evaluation_reconcile.sql.
--
-- Rules every guard follows:
-- * Authorization, argument validation, locks and housekeeping writes that ran
--   before the candidate query still run first, in the same order.
-- * The guard's predicate is implied by every row the candidate query can
--   return: it uses a subset of the same tables and conditions. When the guard
--   finds nothing, the candidate query would find nothing, the loop body (the
--   only place that writes) would not run, and the function would return the
--   same value it returns below.
-- * When the guard finds something, the original body runs unchanged.
-- * Signatures, return types, volatility, SECURITY DEFINER, search_path and
--   grants do not change. Each body is otherwise byte-for-byte the previous
--   definition.
--
-- Under READ COMMITTED each statement takes a fresh snapshot, so a row that
-- commits between the guard and the place where the candidate query used to
-- run now waits for the next poll. That is the same outcome as the poll having
-- arrived a moment earlier, which callers already handle.
--
-- claim_next_agent_job and claim_next_worker_dispatch are deliberately left
-- alone: the job claim is redefined often, and restating its whole body here
-- could overwrite a concurrent change for a small saving.

-- enqueue_due_github_pr_refreshes: when idle it validates the limit, prunes
-- delivery IDs older than seven days, then runs an eight-relation candidate
-- query that evaluates internal.github_pr_refresh_context per queued session.
-- Every candidate is an unarchived session (in p_workspace_id when given) whose
-- PR sync row points at a current epoch, of the same session, with a PR number.
-- With no such session the loop cannot run, nothing is enqueued, and the
-- function returns 0. The guard checks exactly those three tables after the
-- prune, which still runs on every call.
create or replace function public.enqueue_due_github_pr_refreshes(p_limit integer DEFAULT 20, p_workspace_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare target record; queued integer:=0;
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'Invalid refresh limit.' using errcode='22023'; end if;
  -- Retain delivery IDs for seven days; deleting a bounded old batch is safe:
  -- a very late redelivery merely schedules another authoritative GET.
  delete from internal.github_pr_refresh_deliveries where (installation_id,github_repository_id,delivery_id) in
    (select installation_id,github_repository_id,delivery_id from internal.github_pr_refresh_deliveries
      where received_at<clock_timestamp()-interval '7 days' order by received_at limit 1000);
  -- Polling idle guard: see the comment above this function.
  if not exists (select 1 from public.session_pr_sync sync
      join public.session_pr_epochs e on e.id=sync.current_epoch_id and e.session_id=sync.session_id
      join public.sessions s on s.id=sync.session_id and s.workspace_id=sync.workspace_id
      where s.archived_at is null and e.pr_number is not null
        and (p_workspace_id is null or s.workspace_id=p_workspace_id)) then
    return 0;
  end if;
  for target in select s.id,s.workspace_id from public.sessions s
    join public.workspaces workspace on workspace.id=s.workspace_id and workspace.deletion_requested_at is null
    left join public.delivery_policies p on p.pipeline_id=s.pipeline_id and p.workspace_id=s.workspace_id
      and not s.execute_pinned_definition
    join public.delivery_policy_revisions revision on revision.id=case when s.execute_pinned_definition then s.pinned_delivery_policy_revision_id else p.current_revision_id end
      and revision.workspace_id=s.workspace_id and revision.pipeline_id=s.pipeline_id
    join public.session_pr_sync sync on sync.session_id=s.id and sync.workspace_id=s.workspace_id
    join public.session_pr_epochs e on e.id=sync.current_epoch_id and e.session_id=s.id
    left join public.session_pr_refresh_queue q on q.session_id=s.id
    where s.archived_at is null and e.pr_number is not null and revision.requirements->>'deliveryMode'='code'
      and (p_workspace_id is null or s.workspace_id=p_workspace_id)
      and (q.session_id is null or (q.status='current' and (q.next_attempt_at<=clock_timestamp()
        or q.context is distinct from internal.github_pr_refresh_context(s.id))))
    order by q.next_attempt_at nulls first,s.id limit p_limit
  loop
    perform 1 from public.workspaces where id=target.workspace_id and deletion_requested_at is null for share skip locked;
    if not found then continue; end if;
    if public.enqueue_session_pr_refresh(target.workspace_id,target.id) then queued:=queued+1; end if;
  end loop;
  return queued;
end;
$function$;

revoke all on function public.enqueue_due_github_pr_refreshes(integer,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.enqueue_due_github_pr_refreshes(integer,uuid) to service_role;

-- list_factory_workflow_branch_repository_bases: when idle it checks the
-- caller, then plans a twelve-relation candidate query. Rows are returned and
-- writer locks taken only inside the loop. Every candidate has an incomplete
-- branch dispatch whose root workflow execution is running. With no such pair
-- the loop cannot run, nothing is locked, and the function returns no rows.
create or replace function public.list_factory_workflow_branch_repository_bases()
 RETURNS TABLE(root_session_id uuid, workspace_id uuid, factory_id uuid, group_id uuid, generation bigint, repository_id uuid, repository_full_name text, repository_numeric_id bigint, installation_id uuid, installation_numeric_id bigint, base_branch text, requires_observation boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  candidate record;
  observations integer := 0;
  checked_at timestamptz := clock_timestamp();
begin
  perform internal.assert_checkpoint_publication_service();
  -- Polling idle guard: see the comment above this function.
  if not exists (select 1 from internal.factory_workflow_branch_dispatches dispatch
      join internal.factory_workflow_executions workflow using (root_session_id)
      where dispatch.completed_at is null and workflow.lifecycle_status = 'running') then
    return;
  end if;
  -- Skip unavailable writers before locking. Only observations that survive
  -- the authoritative recheck count against the returned batch.
  for candidate in
    select workflow as execution, manifest as branch_group, writer.repository_id as repo_id
    from internal.factory_workflow_branch_groups manifest
    join internal.factory_workflow_executions workflow using (root_session_id)
    join internal.factory_workflow_repository_writers writer
      on (writer.graph_revision_id, writer.join_node_id) = (workflow.graph_revision_id, manifest.join_node_id)
    join internal.factory_workflow_branch_dispatches dispatch
      on (dispatch.root_session_id, dispatch.branch_occurrence_id) = (manifest.root_session_id, manifest.branch_occurrence_id)
    join public.workspaces workspace on workspace.id = workflow.workspace_id
    join public.factories factory on (factory.workspace_id, factory.id) = (workflow.workspace_id, workflow.factory_id)
    join public.session_factory_admission_inputs parent
      on (parent.session_id, parent.workspace_id, parent.factory_id) =
        (manifest.parent_session_id, manifest.workspace_id, manifest.factory_id)
    join public.factory_execution_grants available
      on (available.workspace_id, available.factory_id, available.id, available.version, available.github_repository_id) =
        (manifest.workspace_id, manifest.factory_id, writer.grant_id, writer.grant_version, writer.repository_id)
      and (available.service_principal_id, available.budget_payer_member_id, available.execution_policy_revision_id) =
        (parent.credential_owner_service_principal_id, parent.budget_payer_member_id, parent.execution_policy_revision_id)
    join public.workspace_members payer
      on (payer.workspace_id, payer.id) = (available.workspace_id, available.budget_payer_member_id)
    join public.github_repositories repository
      on (repository.workspace_id, repository.factory_id, repository.id) =
        (manifest.workspace_id, manifest.factory_id, writer.repository_id)
    join public.github_installations installation
      on (installation.workspace_id, installation.id) = (repository.workspace_id, repository.github_installation_id)
    where workflow.lifecycle_status = 'running' and workspace.deletion_requested_at is null and factory.status = 'active'
      and available.revoked_at is null and available.expires_at > checked_at
      and payer.kind = 'human' and payer.is_active and not repository.is_archived and not installation.suspended
      and installation.permissions->>'contents' in ('write', 'admin')
      and dispatch.completed_at is null
      and not exists (select 1 from internal.factory_workflow_branch_repository_bases prior
        where (prior.root_session_id, prior.group_id, prior.repository_id) =
          (manifest.root_session_id, manifest.group_id, writer.repository_id))
    order by dispatch.due_at, manifest.root_session_id, writer.repository_id
  loop
    begin
      if (internal.lock_factory_workflow_branch_repository_writer(candidate.execution, candidate.branch_group,
        candidate.repo_id)).grant_id is null then continue; end if;
      return query select (candidate.branch_group).root_session_id, (candidate.branch_group).workspace_id,
        (candidate.branch_group).factory_id, (candidate.branch_group).group_id, (candidate.execution).generation,
        candidate.repo_id, connection.repository_full_name, connection.repository_numeric_id, connection.installation_id,
        connection.installation_numeric_id, coalesce(head.base_branch, repo.default_branch), head.receipt_id is null
      from internal.read_factory_workflow_repository_installation((candidate.branch_group).workspace_id,
        (candidate.branch_group).factory_id, candidate.repo_id) connection
      join public.github_repositories repo on repo.id = candidate.repo_id
      left join internal.factory_workflow_secondary_repository_heads head
        on (head.root_session_id, head.parent_session_id, head.repository_id) =
          ((candidate.branch_group).root_session_id, (candidate.branch_group).parent_session_id, candidate.repo_id)
      where coalesce(head.base_branch, repo.default_branch) is not null;
      if found then
        observations := observations + 1;
        exit when observations = 16;
      end if;
    exception when lock_not_available or sqlstate 'PT409' then
      continue;
    end;
  end loop;
end;
$function$;

revoke all on function public.list_factory_workflow_branch_repository_bases()
  from public, anon, authenticated, service_role;
grant execute on function public.list_factory_workflow_branch_repository_bases() to service_role;

-- dispatch_next_factory_workflow_review_repair: when idle it checks the caller,
-- takes a share lock on the release-control row, then plans a candidate query
-- over reviews, reports, workflows, workspaces, factories and jobs. Admission
-- and the outcome insert happen only inside the loop. Every candidate is a
-- 'findings' report of a running workflow with no recorded dispatch outcome
-- (the query joins the review on the report's own key). With no such report
-- the function returns false and writes nothing. The guard runs after the
-- release-control lock, which is kept.
create or replace function public.dispatch_next_factory_workflow_review_repair()
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

    progress := public.admit_factory_workflow_review_repair(due.root_session_id,due.workspace_id,due.factory_id,
      execution.generation,execution.ownership_token,due.review_id,due.receipt_id,due.checkpoint_run_id);
    insert into internal.factory_workflow_repair_dispatch_outcomes(root_session_id,review_id,progress)
    values (due.root_session_id,due.review_id,progress) on conflict do nothing;
    return true;
  end loop;
  return false;
end;
$function$;

revoke all on function public.dispatch_next_factory_workflow_review_repair()
  from public, anon, authenticated, service_role;
grant execute on function public.dispatch_next_factory_workflow_review_repair() to service_role;

-- claim_factory_workflow_authoring_dispatch: when idle it checks the caller,
-- returns null for a null lease, takes the per-lease advisory lock, then plans
-- a candidate query over dispatches, workspaces, factories, sessions and
-- workflow executions. Every write (completion, backoff, graph start, lease)
-- happens inside the loop. Every candidate is an incomplete dispatch that
-- either already holds this lease or is due and unleased (or its lease has
-- expired); the guard repeats exactly that single-table predicate. With no such
-- dispatch the function returns null and writes nothing.
create or replace function public.claim_factory_workflow_authoring_dispatch(p_lease_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  candidate record;
  selected internal.factory_workflow_authoring_dispatches;
  pin internal.factory_workflow_authoring_session_pins;
  execution internal.factory_workflow_executions;
  occurrence internal.factory_workflow_node_occurrences;
  claimed_at timestamptz;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_lease_id is null then return null; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'factory-workflow-authoring-lease:' || p_lease_id::text, 0));
  -- Polling idle guard: see the comment above this function.
  if not exists (select 1 from internal.factory_workflow_authoring_dispatches dispatch
      where dispatch.completed_at is null and (dispatch.lease_id = p_lease_id or
        (dispatch.next_attempt_at <= clock_timestamp()
          and (dispatch.lease_id is null or dispatch.lease_expires_at <= clock_timestamp())))) then
    return null;
  end if;
  for candidate in
    select dispatch.dispatch_id,dispatch.workspace_id,dispatch.factory_id,dispatch.session_id
    from internal.factory_workflow_authoring_dispatches dispatch
    join public.workspaces workspace on workspace.id = dispatch.workspace_id
    join public.factories factory on (factory.workspace_id,factory.id) = (dispatch.workspace_id,dispatch.factory_id)
    join public.sessions session on (session.id,session.workspace_id,session.factory_id) =
      (dispatch.session_id,dispatch.workspace_id,dispatch.factory_id)
    left join internal.factory_workflow_executions owner on owner.root_session_id = dispatch.session_id
    where dispatch.completed_at is null and workspace.deletion_requested_at is null and factory.status = 'active'
      and (owner.lifecycle_status = 'running' or (owner.root_session_id is null and session.archived_at is null))
      and (dispatch.lease_id = p_lease_id or
        (dispatch.next_attempt_at <= clock_timestamp()
          and (dispatch.lease_id is null or dispatch.lease_expires_at <= clock_timestamp())))
    order by (dispatch.lease_id is not distinct from p_lease_id) desc,dispatch.next_attempt_at,dispatch.session_id,dispatch.dispatch_id
    limit 16
  loop
    -- Match the root lock order, skipping busy candidates before taking their lease.
    perform 1 from public.workspaces workspace
    where workspace.id = candidate.workspace_id and workspace.deletion_requested_at is null
    for share skip locked;
    if not found then continue; end if;
    perform 1 from public.factories factory
    where (factory.workspace_id,factory.id,factory.status) = (candidate.workspace_id,candidate.factory_id,'active')
    for share skip locked;
    if not found then continue; end if;
    perform 1 from public.sessions session
    where (session.id,session.workspace_id,session.factory_id) =
      (candidate.session_id,candidate.workspace_id,candidate.factory_id)
    for no key update skip locked;
    if not found then continue; end if;
    select dispatch.* into selected from internal.factory_workflow_authoring_dispatches dispatch
    where dispatch.dispatch_id = candidate.dispatch_id
    for update skip locked;
    claimed_at := clock_timestamp();
    if not found or selected.completed_at is not null
      or (selected.lease_id = p_lease_id and selected.lease_expires_at <= claimed_at)
      or (selected.lease_id is distinct from p_lease_id and
        (selected.next_attempt_at > claimed_at or selected.lease_expires_at > claimed_at
          or exists (select 1 from internal.factory_workflow_authoring_dispatches where lease_id = p_lease_id)))
    then continue; end if;
    select * into strict pin from internal.factory_workflow_authoring_session_pins where session_id = selected.session_id;
    select * into execution from internal.factory_workflow_executions where root_session_id = selected.session_id;
    if not found then
      if not internal.factory_workflow_authoring_checkpoint_is_ready(
        selected.workspace_id,selected.factory_id,selected.session_id,selected.input_run_id
      ) then
        update internal.factory_workflow_authoring_dispatches
        set completed_at = claimed_at, lease_id = null, lease_expires_at = null,
          lease_generation = null, lease_ownership_token = null
        where dispatch_id = selected.dispatch_id;
        return null;
      end if;
      begin
        perform public.start_factory_workflow_graph_execution(
          selected.session_id,selected.workspace_id,selected.factory_id,pin.graph_revision_id,selected.input_run_id
        );
      exception when sqlstate 'PT409' or sqlstate 'PT422' or insufficient_privilege then
        -- A live prerequisite can change after publication. Yield to other
        -- sessions while preserving the reviewable source and its pending handoff.
        update internal.factory_workflow_authoring_dispatches
        set next_attempt_at = claimed_at + interval '1 minute', lease_id = null, lease_expires_at = null,
          lease_generation = null, lease_ownership_token = null
        where dispatch_id = selected.dispatch_id;
        return null;
      end;
      select * into strict execution from internal.factory_workflow_executions where root_session_id = selected.session_id;
    end if;
    if (execution.workspace_id,execution.factory_id,execution.graph_revision_id,execution.workflow_digest,
        execution.graph_input_run_id,execution.lifecycle_status) is distinct from
      (pin.workspace_id,pin.factory_id,pin.graph_revision_id,pin.workflow_digest,selected.input_run_id,'running') then
      return null;
    end if;
    select * into strict occurrence from internal.factory_workflow_node_occurrences target
    where target.root_session_id = selected.session_id
      and case when selected.occurrence_id is null then target.is_entry
        else target.occurrence_id = selected.occurrence_id end;

    if selected.lease_id is distinct from p_lease_id then
      update internal.factory_workflow_authoring_dispatches dispatch
      set occurrence_id = occurrence.occurrence_id, lease_id = p_lease_id,
        lease_expires_at = clock_timestamp() + interval '75 seconds',
        lease_generation = execution.generation, lease_ownership_token = execution.ownership_token
      where dispatch.dispatch_id = selected.dispatch_id
      returning dispatch.* into selected;
    end if;
    return jsonb_build_object(
      'leaseId',p_lease_id,'leaseExpiresAt',selected.lease_expires_at,'rootSessionId',selected.session_id,'workspaceId',selected.workspace_id,
      'factoryId',selected.factory_id,'inputRunId',selected.input_run_id,'workflowDigest',execution.workflow_digest,
      'occurrenceId',occurrence.occurrence_id,'nodeId',occurrence.node_id,
      'generation',selected.lease_generation,'ownershipToken',selected.lease_ownership_token
    );
  end loop;
  return null;
end;
$function$;

revoke all on function public.claim_factory_workflow_authoring_dispatch(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_factory_workflow_authoring_dispatch(uuid) to service_role;

-- dispatch_next_factory_workflow_repository_validation: when idle it checks the
-- caller, share-locks the release-control row, then plans a candidate query
-- over delivery targets, delivery state, join outcomes, workflows, workspaces,
-- factories and validation jobs. Every write is inside the loop. Every
-- candidate has delivery state 'awaiting_validation' in a running workflow.
-- With no such row the function returns false and writes nothing.
create or replace function public.dispatch_next_factory_workflow_repository_validation()
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target internal.factory_workflow_repository_delivery_targets;
  execution internal.factory_workflow_executions;
  manifest internal.factory_workflow_joins;
  profile public.factory_definition_revisions;
  definition jsonb;
  grant_row public.factory_execution_grants;
  actor internal.session_mutation_actor;
  queued record;
  prior internal.factory_workflow_repository_validation_jobs;
  current_job public.agent_jobs;
  retirement record;
  paused_attempt boolean;
  blocked_by text;
  admission_detail text;
  candidate record;
  checked_at timestamptz := clock_timestamp();
begin
  perform internal.assert_checkpoint_publication_service();
  perform 1 from internal.git_continuity_release_control where singleton for share;
  -- Polling idle guard: see the comment above this function.
  if not exists (select 1 from internal.factory_workflow_repository_delivery_state state
      join internal.factory_workflow_executions workflow using (root_session_id)
      where state.status = 'awaiting_validation' and workflow.lifecycle_status = 'running') then
    return false;
  end if;
  for candidate in
    select delivery as pinned
    from internal.factory_workflow_repository_delivery_targets delivery
    join internal.factory_workflow_repository_delivery_state state using (root_session_id, join_id, repository_id)
    join internal.factory_workflow_join_outcomes terminal using (root_session_id, join_id)
    join internal.factory_workflow_executions workflow using (root_session_id)
    join public.workspaces workspace on workspace.id = delivery.workspace_id
    join public.factories factory on (factory.workspace_id, factory.id) = (delivery.workspace_id, delivery.factory_id)
    left join lateral (
      select marker.job_id from internal.factory_workflow_repository_validation_jobs marker
      where (marker.root_session_id, marker.join_id, marker.repository_id) =
        (delivery.root_session_id, delivery.join_id, delivery.repository_id)
      order by marker.admitted_generation desc limit 1
    ) latest on true
    left join public.agent_jobs job on job.id = latest.job_id
    where state.status = 'awaiting_validation' and terminal.outcome = 'adopted'
      and workflow.lifecycle_status = 'running' and workspace.deletion_requested_at is null and factory.status = 'active'
      and (latest.job_id is null or job.status in ('error', 'canceled')
        or delivery.deadline_at <= checked_at)
    order by delivery.deadline_at, delivery.root_session_id, delivery.repository_id limit 16
  loop
    target := candidate.pinned;
    perform 1 from public.workspaces workspace where workspace.id = target.workspace_id
      and workspace.deletion_requested_at is null for share skip locked;
    if not found then continue; end if;
    perform 1 from public.factories fac
    where (fac.workspace_id, fac.id, fac.status) = (target.workspace_id, target.factory_id, 'active') for share skip locked;
    if not found then continue; end if;
    perform 1 from public.sessions owner
    where (owner.id, owner.workspace_id, owner.factory_id) = (target.root_session_id, target.workspace_id, target.factory_id)
    for no key update skip locked;
    if not found then continue; end if;
    select workflow.* into execution from internal.factory_workflow_executions workflow
    where workflow.root_session_id = target.root_session_id and workflow.lifecycle_status = 'running'
    for no key update skip locked;
    if not found then continue; end if;
    perform 1 from internal.factory_workflow_repository_delivery_state state
    where (state.root_session_id, state.join_id, state.repository_id, state.status) =
      (target.root_session_id, target.join_id, target.repository_id, 'awaiting_validation') for update skip locked;
    if not found then continue; end if;
    select * into strict manifest from internal.factory_workflow_joins
    where (root_session_id, join_id) = (target.root_session_id, target.join_id);

    begin
      current_job := null;
      select marker.* into prior from internal.factory_workflow_repository_validation_jobs marker
      where (marker.root_session_id, marker.join_id, marker.repository_id) =
        (target.root_session_id, target.join_id, target.repository_id)
      order by marker.admitted_generation desc limit 1;
      if found then
        perform 1 from public.sessions subject
        where (subject.id, subject.workspace_id, subject.factory_id) =
          (prior.session_id, target.workspace_id, target.factory_id) for no key update;
        select * into strict current_job from public.agent_jobs job
        where (job.id, job.workspace_id, job.session_id) =
          (prior.job_id, target.workspace_id, prior.session_id) for update;
        if current_job.status in ('queued', 'started', 'running') and target.deadline_at > clock_timestamp()
          then continue; end if;
      end if;

      blocked_by := internal.factory_workflow_repository_authority_blocker(execution, manifest, target);
      if blocked_by = 'deadline_expired' and current_job.status in ('queued', 'started', 'running') then
        select * into strict retirement from public.cancel_session_job_attempts(prior.session_id, target.workspace_id,
          'Repository validation deadline expired.', prior.queued_run_id);
        if not prior.job_id = any(retirement.job_ids) then continue; end if;
      end if;
      if blocked_by is null and prior.job_id is not null then
        -- A canceled job can restart only when an actual workflow pause retired
        -- that precise job and attempt. Each resumed generation owns a fresh job
        -- and Git input; earlier jobs, runs, and proof remain immutable.
        select current_job.status = 'canceled' and prior.admitted_generation < execution.generation and exists (
          select 1 from internal.factory_workflow_lifecycle_commands command
          cross join lateral jsonb_array_elements(command.receipt->'retired') member
          cross join lateral jsonb_array_elements(member->'jobs') attempt
          where (command.root_session_id, command.expected_generation, command.action) =
            (target.root_session_id, prior.admitted_generation, 'pause')
            and member->>'sessionId' = prior.session_id::text
            and (attempt->>'jobId', attempt->>'attemptCount') =
              (prior.job_id::text, current_job.attempt_count::text)
        ) into paused_attempt;
        if not paused_attempt then blocked_by := 'validation_unavailable'; end if;
      end if;
      if blocked_by is null then
        select revision.* into strict profile
        from internal.factory_workflow_join_inputs input
        join internal.factory_workflow_branch_slots slot using (root_session_id, slot_id)
        join internal.factory_workflow_repository_writers writer
          on (writer.graph_revision_id, writer.repository_id) = (execution.graph_revision_id, target.repository_id)
          and slot.branch_edge_id = any(writer.branch_edge_ids)
        join internal.factory_workflow_node_occurrences occurrence
          on (occurrence.root_session_id, occurrence.occurrence_id, occurrence.node_id) =
            (manifest.root_session_id, manifest.join_occurrence_id, writer.join_node_id)
        join public.factory_definition_revisions revision
          on (revision.workspace_id, revision.factory_id, revision.id, revision.canonical_digest) =
            (target.workspace_id, target.factory_id, slot.child_definition_revision_id, slot.child_definition_digest)
        where (input.root_session_id, input.join_id) = (target.root_session_id, target.join_id)
          and input.selected and slot.required
        order by input.branch_edge_id limit 1;

        definition := profile.definition_json::jsonb;
        grant_row := internal.resolve_definition_execution_grant(target.workspace_id, target.factory_id,
          definition, target.repository_id, (definition->>'executionPolicyRevisionId')::uuid);
        if (grant_row.id, grant_row.version) is distinct from (target.grant_id, target.grant_version) then
          raise exception 'The integration profile has a different writer.' using errcode = '42501';
        end if;
        actor := row(target.workspace_id, target.factory_id, null, grant_row.service_principal_id, null,
          grant_row.id, grant_row.version, target.repository_id, null)::internal.session_mutation_actor;
        select * into strict queued from internal.create_attributed_session_from_profile(
          target.workspace_id, null, 'Workflow repository validation', 'Validate the integrated repository tree.',
          definition#>>'{agent,provider}', definition#>>'{agent,model}', null, null, target.repository_id, null, null,
          actor, (definition#>>'{implementationAgent,agentId}')::uuid, profile.canonical_digest, profile.id);
        insert into public.session_git_roots (session_id, workspace_id, repository_id, repository_full_name, base_branch, initial_base_sha)
        values (queued.session_id, target.workspace_id, target.repository_id, target.repository_full_name, target.base_branch, target.base_sha);
        perform internal.prepare_session_job_git_input(queued.job_id);
        if not internal.reserve_factory_workflow_attempt(execution, queued.session_id, queued.job_id, 1) then
          raise exception 'No capacity is available for repository validation.'
            using errcode = 'PT409', detail = 'workflow_child_attempt_limit';
        end if;
        insert into internal.factory_workflow_repository_validation_jobs
          (job_id, session_id, queued_run_id, root_session_id, join_id, repository_id, admitted_generation)
        values (queued.job_id, queued.session_id, queued.run_id, target.root_session_id, target.join_id, target.repository_id, execution.generation);
        return true;
      end if;
    exception when insufficient_privilege then
      blocked_by := 'authority_unavailable';
    when sqlstate 'PT409' then
      get stacked diagnostics admission_detail = pg_exception_detail;
      if admission_detail = 'workflow_child_attempt_limit'
        and not internal.factory_workflow_branch_attempt_budget_exhausted(execution) then continue; end if;
      blocked_by := 'validation_unavailable';
    when no_data_found or sqlstate 'PT422' then
      blocked_by := 'validation_unavailable';
    when lock_not_available then
      continue;
    end;

    update internal.factory_workflow_repository_delivery_state
    set status = 'blocked', blocker = blocked_by
    where (root_session_id, join_id, repository_id) = (target.root_session_id, target.join_id, target.repository_id);
    return true;
  end loop;
  return false;
end;
$function$;

revoke all on function public.dispatch_next_factory_workflow_repository_validation()
  from public, anon, authenticated, service_role;
grant execute on function public.dispatch_next_factory_workflow_repository_validation() to service_role;

-- dispatch_next_factory_workflow_exact_review: when idle it checks the caller,
-- returns null for a null permit, then plans a candidate query with several
-- correlated subqueries over reviews, attempts, failures, repairs and Git
-- heads. Claims happen only inside the loop. Every candidate is a review node
-- occurrence of a running workflow. With none, the function returns null and
-- writes nothing.
create or replace function public.dispatch_next_factory_workflow_exact_review(p_permit uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    order by occurrence.admitted_at,occurrence.root_session_id,occurrence.occurrence_id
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
      continue;
    end;
    if claim is not null then
      return claim || jsonb_build_object('rootSessionId',due.root_session_id,'workspaceId',due.workspace_id,
        'factoryId',due.factory_id,'occurrenceId',due.occurrence_id,'generation',execution.generation,
        'ownershipToken',execution.ownership_token);
    end if;
  end loop;
  return null;
end;
$function$;

revoke all on function public.dispatch_next_factory_workflow_exact_review(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.dispatch_next_factory_workflow_exact_review(uuid) to service_role;
