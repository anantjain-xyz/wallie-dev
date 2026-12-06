-- Accepted code checkpoints stay `in_progress` until the canonical PR branch is
-- pushed and the GitHub PR is created/updated. A bounded fallback releases the
-- session to `awaiting_review` when PR synchronization cannot settle promptly so
-- completed agent work is never lost or permanently stuck behind a PR outage.

alter table public.session_pr_sync
  add column pending_review_artifact_id uuid,
  add column pending_review_run_id uuid,
  add column pending_review_since timestamptz,
  add constraint session_pr_sync_pending_review_pair check (
    (pending_review_artifact_id is null) = (pending_review_run_id is null)
    and (pending_review_artifact_id is null) = (pending_review_since is null)
  );
create index session_pr_sync_pending_review_idx
  on public.session_pr_sync(pending_review_since, session_id)
  where pending_review_artifact_id is not null;
alter table public.session_pr_sync replica identity full;
do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime')
    and not exists(select 1 from pg_publication_tables where pubname='supabase_realtime'
      and schemaname='public' and tablename='session_pr_sync') then
    alter publication supabase_realtime add table public.session_pr_sync;
  end if;
end; $$;

-- Only a production, enrolled, code-producing, PR-capable run whose current
-- epoch is still open defers review. A paired claimed checkpoint publication is
-- required so direct publication callers (and non-canonical writers) keep the
-- historical immediate-review behavior.
create function internal.should_defer_review_for_pr_sync(
  p_session_id uuid, p_run_id uuid, p_job_id uuid
) returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1
    from public.sessions s
    join public.agent_runs r on r.id = p_run_id and r.session_id = s.id
    join public.session_source_deliveries d on d.run_id = p_run_id and d.job_id = p_job_id and d.session_id = s.id
    join public.session_job_git_inputs i on i.job_id = p_job_id and i.session_id = s.id
    join internal.git_continuity_release_control control on control.singleton
    where s.id = p_session_id
      and control.enabled
      -- Canonical publication always runs through the service-role API. Direct
      -- administrative SQL (migrations, pgTAP fixtures, operator repair) keeps
      -- explicit control over the review transition instead of inheriting the
      -- runtime gate.
      and not (
        coalesce(current_setting('role', true), 'none') in ('none','postgres','supabase_admin')
        and session_user in ('postgres','supabase_admin')
      )
      and s.execution_purpose = 'production'
      and s.specification_stage_id is distinct from r.stage_id
      and internal.workflow_session_can_publish_pull_request(s.id)
      and (d.base_sha <> d.head_sha or i.input_ref is not null)
      and exists (
        select 1 from public.session_checkpoint_publications p
        where p.run_id = p_run_id and p.job_id = p_job_id and p.status = 'claimed'
      )
      and not exists (
        select 1 from public.session_pr_sync sync
        join public.session_pr_epochs e on e.id = sync.current_epoch_id
        where sync.session_id = s.id and e.pr_state in ('closed','merged')
      )
  );
$$;
revoke all on function internal.should_defer_review_for_pr_sync(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function internal.should_defer_review_for_pr_sync(uuid,uuid,uuid) to service_role;

create function internal.ensure_session_pending_review(p_session_id uuid,p_run_id uuid,p_artifact_id uuid)
returns void language sql security definer set search_path='' as $$
  update public.session_pr_sync sync set
    pending_review_artifact_id=coalesce(sync.pending_review_artifact_id,p_artifact_id),
    pending_review_run_id=coalesce(sync.pending_review_run_id,p_run_id),
    pending_review_since=coalesce(sync.pending_review_since,clock_timestamp())
  from public.sessions s
  where sync.session_id=p_session_id and s.id=p_session_id
    and sync.status in ('pending','error') and s.phase_status='in_progress'
    and s.current_artifact_id=p_artifact_id;
$$;
revoke all on function internal.ensure_session_pending_review(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function internal.ensure_session_pending_review(uuid,uuid,uuid) to service_role;

-- Caller holds the canonical session -> sync locks. Promotion fires the normal
-- review connector notices only now, after the PR row committed in the same
-- transaction that records `synced`.
create function internal.promote_session_pending_review(p_session_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare session public.sessions; sync public.session_pr_sync; run public.agent_runs;
  message public.session_conversation_messages; artifact_id uuid;
begin
  select * into sync from public.session_pr_sync where session_id=p_session_id;
  if not found or sync.pending_review_artifact_id is null then return false; end if;
  select * into session from public.sessions where id=p_session_id;
  if not found then return false; end if;
  if session.phase_status='in_progress' and session.archived_at is null
    and session.current_artifact_id = sync.pending_review_artifact_id then
    artifact_id := sync.pending_review_artifact_id;
    update public.sessions set phase_status='awaiting_review' where id=session.id;
    select * into run from public.agent_runs where id=sync.pending_review_run_id;
    if found then
      message.body_md := 'An artifact is ready for review.';
      if exists (select 1 from internal.factory_workflow_join_attempts attempt where attempt.run_id = run.id) then
        message.body_md := 'A workflow join is ready for review.';
      elsif exists (select 1 from internal.factory_workflow_review_repairs repair where repair.job_id = run.agent_job_id) then
        message.body_md := 'A workflow repair is ready for review.';
      end if;
      message.kind := 'review_ready';
      message.author_kind := 'agent';
      message.author_label := coalesce((select agent.name from public.factory_agents agent
        where (agent.workspace_id, agent.factory_id, agent.id) = (session.workspace_id, session.factory_id, run.agent_id)), 'Wallie');
      message.originating_member_id := run.triggered_by_member_id;
      message.run_id := run.id;
      message.attempt_count := run.attempt_count;
      message.artifact_id := artifact_id;
      message.body_truncated := false;
      perform internal.append_session_conversation_message(session, message, 'review_ready:' || artifact_id::text);
    end if;
    update public.session_pr_sync set pending_review_artifact_id=null,pending_review_run_id=null,
      pending_review_since=null,updated_at=clock_timestamp() where session_id=p_session_id;
    return true;
  end if;
  update public.session_pr_sync set pending_review_artifact_id=null,pending_review_run_id=null,
    pending_review_since=null,updated_at=clock_timestamp() where session_id=p_session_id;
  return false;
end;
$$;
revoke all on function internal.promote_session_pending_review(uuid) from public,anon,authenticated,service_role;
grant execute on function internal.promote_session_pending_review(uuid) to service_role;

-- Publication keeps the session in progress and skips the immediate review
-- message when canonical PR synchronization must settle first.
create or replace function internal.publish_session_job_attempt_without_conversation(
  p_job_id uuid, p_attempt_count integer, p_run_id uuid, p_expected_artifact_version integer,
  p_artifact_json text, p_deadline_at timestamptz default null
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare s public.sessions%rowtype; j public.agent_jobs%rowtype; r public.agent_runs%rowtype;
  next_version integer; published_artifact_id uuid; defer_review boolean;
begin
  if nullif(btrim(p_artifact_json), '') is null then
    raise exception 'Artifact markdown must not be blank' using errcode = '23514';
  end if;
  select owner.* into s from public.sessions owner
  join public.agent_jobs candidate on candidate.session_id = owner.id
  where candidate.id = p_job_id for no key update of owner;
  if not found then return false; end if;
  select * into j from public.agent_jobs where id = p_job_id for update;
  if not found or p_attempt_count is null or j.attempt_count <> p_attempt_count
     or j.status not in ('started', 'running') or j.session_id <> s.id or j.workspace_id <> s.workspace_id
     or s.archived_at is not null or s.current_stage_id is distinct from j.stage_id
     or s.phase_status <> 'in_progress' or p_expected_artifact_version is null
     or s.current_artifact_version <> p_expected_artifact_version then return false; end if;
  select * into r from public.agent_runs where id = p_run_id for update;
  if not found or r.agent_job_id is distinct from j.id or r.attempt_count is distinct from p_attempt_count
     or r.workspace_id <> s.workspace_id or r.session_id <> s.id
     or r.stage_id is distinct from j.stage_id or r.status <> 'running' then return false; end if;
  if p_deadline_at is not null and clock_timestamp() >= p_deadline_at then
    raise exception 'Worker attempt exceeded its publication deadline.' using errcode = '57014';
  end if;
  select greatest(p_expected_artifact_version, coalesce(max(artifact.version), 0)) + 1
  into next_version from public.session_artifacts artifact
  where artifact.session_id = s.id and (artifact.stage_id = j.stage_id or artifact.stage_slug = j.stage_slug);
  insert into public.session_artifacts(workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
  values(s.workspace_id, s.id, j.stage_id, j.stage_slug, next_version, to_jsonb(p_artifact_json))
  returning session_artifacts.id into published_artifact_id;
  defer_review := internal.should_defer_review_for_pr_sync(s.id, r.id, j.id);
  update public.sessions set
    phase_status = case when defer_review then 'in_progress'::public.pipeline_phase_status else 'awaiting_review'::public.pipeline_phase_status end,
    current_artifact_version = next_version,
    current_artifact_id = published_artifact_id
  where id = s.id;
  update public.agent_runs set status = 'success', finished_at = now(), last_activity_at = now()
  where id = r.id;
  if p_deadline_at is not null and clock_timestamp() >= p_deadline_at then
    raise exception 'Worker attempt exceeded its publication deadline.' using errcode = '57014';
  end if;
  return true;
end;
$$;
revoke all on function internal.publish_session_job_attempt_without_conversation(uuid,integer,uuid,integer,text,timestamptz)
  from public,anon,authenticated,service_role;

-- Latest conversation wrapper (join/repair/specification aware). The review
-- message is deferred when publication intentionally kept the session open.
create or replace function internal.publish_session_job_attempt_with_conversation(
  p_job_id uuid, p_attempt_count integer, p_run_id uuid, p_expected_artifact_version integer,
  p_artifact_json text, p_deadline_at timestamptz
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  session public.sessions;
  run public.agent_runs;
  message public.session_conversation_messages;
  question text;
  question_ordinal integer;
  is_repair boolean;
begin
  select exists (select 1 from internal.factory_workflow_review_repairs repair where repair.job_id = p_job_id)
    into is_repair;
  if is_repair and not exists (
    select 1 from internal.factory_workflow_join_adoption_fences fence
    where (fence.run_id, fence.transaction_id) = (p_run_id, pg_current_xact_id_if_assigned())
  ) then raise exception 'A repaired artifact requires atomic checkpoint adoption.' using errcode = '42501'; end if;
  if exists (select 1 from internal.factory_workflow_join_attempts attempt where attempt.run_id = p_run_id)
    and not exists (
      select 1 from internal.factory_workflow_join_adoption_fences fence
      where fence.run_id = p_run_id and fence.transaction_id = pg_current_xact_id_if_assigned()
    ) then
    raise exception 'A joined artifact requires atomic checkpoint adoption.' using errcode = '42501';
  end if;
  if not internal.publish_session_job_attempt_without_conversation(
    p_job_id, p_attempt_count, p_run_id, p_expected_artifact_version, p_artifact_json, p_deadline_at) then
    return false;
  end if;
  select * into strict run from public.agent_runs where id = p_run_id;
  select * into strict session from public.sessions where id = run.session_id;
  message.body_md := 'An artifact is ready for review.';
  if exists (select 1 from internal.factory_workflow_join_attempts attempt where attempt.run_id = p_run_id) then
    message.body_md := 'A workflow join is ready for review.';
  elsif is_repair then
    message.body_md := 'A workflow repair is ready for review.';
  elsif run.stage_id = session.specification_stage_id then
    if not exists (
      select 1 from public.session_source_deliveries delivery
      join public.session_job_git_inputs input on (input.job_id, input.workspace_id, input.session_id,
        input.pinned_run_id, input.pinned_attempt_count, input.repository_id, input.input_sha) =
        (delivery.job_id, delivery.workspace_id, delivery.session_id, delivery.run_id,
          delivery.attempt_count, delivery.repository_id, delivery.base_sha)
      where (delivery.run_id, delivery.job_id, delivery.attempt_count, delivery.session_id, delivery.workspace_id) =
        (run.id, p_job_id, p_attempt_count, session.id, session.workspace_id)
        and delivery.base_sha = delivery.head_sha
    ) then
      raise exception 'Specification publication requires unchanged source from the exact execution attempt.' using errcode = '23514';
    end if;
    message.body_md := 'A specification is ready for review.';
    question := internal.checked_session_specification_question(session.id, p_artifact_json);
    if question is not null then
      select coalesce(max(clarification.ordinal), 0) + 1 into question_ordinal
      from public.session_specification_clarifications clarification where clarification.session_id = session.id;
      insert into public.session_specification_clarifications (
        workspace_id, factory_id, session_id, stage_id, artifact_id, artifact_version, run_id, attempt_count, ordinal, question
      ) values (
        session.workspace_id, session.factory_id, session.id, run.stage_id, session.current_artifact_id,
        session.current_artifact_version, run.id, run.attempt_count, question_ordinal, question
      );
      message.body_md := 'Clarification needed: ' || question;
    end if;
  end if;
  -- Canonical PR publication promotes the review later, after the branch and PR
  -- exist. Skipping the message here avoids a premature review-ready notice.
  if session.phase_status = 'in_progress' then
    if p_deadline_at is not null and clock_timestamp() >= p_deadline_at then
      raise exception 'Worker attempt exceeded its publication deadline.' using errcode = '57014';
    end if;
    return true;
  end if;
  message.kind := 'review_ready';
  message.author_kind := 'agent';
  message.author_label := coalesce((select agent.name from public.factory_agents agent
    where (agent.workspace_id, agent.factory_id, agent.id) = (session.workspace_id, session.factory_id, run.agent_id)), 'Wallie');
  message.originating_member_id := run.triggered_by_member_id;
  message.run_id := run.id;
  message.attempt_count := run.attempt_count;
  message.artifact_id := session.current_artifact_id;
  message.body_truncated := false;
  perform internal.append_session_conversation_message(session, message, 'review_ready:' || session.current_artifact_id::text);
  if p_deadline_at is not null and clock_timestamp() >= p_deadline_at then
    raise exception 'Worker attempt exceeded its publication deadline.' using errcode = '57014';
  end if;
  return true;
end;
$$;
revoke all on function internal.publish_session_job_attempt_with_conversation(uuid,integer,uuid,integer,text,timestamptz)
  from public,anon,authenticated,service_role;
grant execute on function internal.publish_session_job_attempt_with_conversation(uuid,integer,uuid,integer,text,timestamptz)
  to service_role;

create or replace function public.publish_session_job_with_source(
  p_job_id uuid,p_attempt_count integer,p_run_id uuid,p_expected_artifact_version integer,p_artifact_json text,
  p_deadline_at timestamptz default null
) returns boolean language plpgsql security invoker set search_path='' as $$
declare pinned public.session_job_git_inputs%rowtype; d public.session_source_deliveries%rowtype;
  accepted_artifact uuid; proof public.session_checkpoint_publications%rowtype;
begin
  if not exists(select 1 from public.session_source_deliveries where run_id=p_run_id
    and job_id=p_job_id and attempt_count=p_attempt_count) then
    raise exception 'Source checkpoint is required before publication.' using errcode='23514';
  end if;
  select * into d from public.session_source_deliveries where run_id=p_run_id;
  select * into proof from public.session_checkpoint_publications where run_id=p_run_id;
  if d.base_sha<>d.head_sha or found then
    if proof.run_id is null or proof.status<>'claimed' or proof.claim_id is null
      or (d.base_sha<>d.head_sha and (proof.remote_verified_ref is distinct from proof.retained_ref
        or proof.remote_verified_sha is distinct from d.head_sha or proof.remote_verified_at is null))
      or proof.lease_expires_at<=clock_timestamp() or proof.deadline_at<=clock_timestamp()
      or proof.job_id is distinct from p_job_id or proof.attempt_count is distinct from p_attempt_count
      or proof.expected_artifact_version is distinct from p_expected_artifact_version
      or proof.artifact_md is distinct from p_artifact_json
      or not internal.checkpoint_publication_is_current(proof) then
      raise exception 'Exact retained remote checkpoint proof is required.' using errcode='23514';
    end if;
  end if;
  if not public.publish_session_job_attempt(p_job_id,p_attempt_count,p_run_id,p_expected_artifact_version,p_artifact_json,p_deadline_at) then
    return false;
  end if;
  select * into pinned from public.session_job_git_inputs where job_id=p_job_id;
  select * into d from public.session_source_deliveries where run_id=p_run_id for update;
  if pinned.job_id is null or d.repository_id is distinct from pinned.repository_id
    or d.base_sha is distinct from pinned.input_sha or d.base_branch is distinct from pinned.base_branch then
    raise exception 'Source does not match the pinned Git input.' using errcode='23514';
  end if;
  select current_artifact_id into accepted_artifact from public.sessions where id=pinned.session_id;
  insert into public.session_git_checkpoints(run_id,workspace_id,session_id,job_id,attempt_count,repository_id,
    repository_full_name,initial_base_sha,input_sha,output_sha,output_kind,artifact_id,output_ref,checkpoint_path,bundle_sha256)
  values(p_run_id,pinned.workspace_id,pinned.session_id,p_job_id,p_attempt_count,pinned.repository_id,
    pinned.repository_full_name,pinned.initial_base_sha,pinned.input_sha,d.head_sha,
    case when pinned.input_sha=d.head_sha then 'no-code' else 'code' end,accepted_artifact,
    case when pinned.input_sha<>d.head_sha then proof.retained_ref end,d.checkpoint_path,d.bundle_sha256);
  -- Defense in depth: ensure a session that publication kept in progress always
  -- carries a pending gate. Do not recompute the release-control decision here;
  -- it can be toggled between the publication decision and this check, and the
  -- release sweep must still be able to find the gate when the control is off.
  if exists (select 1 from public.sessions where id=pinned.session_id
    and phase_status='in_progress' and current_artifact_id=accepted_artifact) then
    perform internal.ensure_session_pending_review(pinned.session_id,p_run_id,accepted_artifact);
  end if;
  if p_deadline_at is not null and clock_timestamp()>=p_deadline_at then
    raise exception 'Worker attempt exceeded its publication deadline.' using errcode='57014';
  end if;
  return true;
end;
$$;

-- Record the pending-review gate exactly when the accepted checkpoint advances a
-- session that publication deliberately kept in progress.
create or replace function internal.enqueue_session_pr_sync()
returns trigger language plpgsql security definer set search_path='' as $$
declare checkpoint public.session_git_checkpoints; producer public.session_job_git_inputs; effective_ref text;
  resulting_status text; session_phase public.pipeline_phase_status; session_artifact uuid; defer boolean;
begin
  if not internal.workflow_session_can_publish_pull_request(new.session_id) then return new; end if;
  select * into strict checkpoint from public.session_git_checkpoints where run_id=new.checkpoint_run_id;
  select * into strict producer from public.session_job_git_inputs where job_id=checkpoint.job_id;
  effective_ref:=case when checkpoint.output_kind='code' then checkpoint.output_ref else producer.input_ref end;
  insert into public.session_pr_sync(session_id,workspace_id,desired_checkpoint_run_id,status)
  values(new.session_id,new.workspace_id,new.checkpoint_run_id,case when effective_ref is null then 'not_needed' else 'pending' end)
  on conflict(session_id) do update set desired_checkpoint_run_id=excluded.desired_checkpoint_run_id,
    target_generation=session_pr_sync.target_generation+1,
    status=case when exists(select 1 from public.session_pr_epochs e where e.id=session_pr_sync.current_epoch_id and e.pr_state in ('closed','merged'))
      then 'successor_required' when effective_ref is null and session_pr_sync.current_epoch_id is null then 'not_needed' else 'pending' end,
    last_error_code=null,next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
  returning status into resulting_status;
  select phase_status,current_artifact_id into session_phase,session_artifact
  from public.sessions where id=new.session_id;
  -- The session is still in progress only because publication deliberately
  -- deferred review. Gate on that observed state (not a fresh release-control
  -- read) so toggling continuity mid-transaction can never strand the session
  -- without a marker the bounded release sweep can find.
  defer := resulting_status='pending' and session_phase='in_progress'
    and session_artifact=checkpoint.artifact_id;
  update public.session_pr_sync sync set
    pending_review_artifact_id=case when defer then checkpoint.artifact_id else null end,
    pending_review_run_id=case when defer then checkpoint.run_id else null end,
    pending_review_since=case when defer then clock_timestamp() else null end
  where sync.session_id=new.session_id;
  return new;
end;
$$;
revoke all on function internal.enqueue_session_pr_sync() from public,anon,authenticated,service_role;

-- Promotion on every settled canonical state that should surface review.
create or replace function internal.finish_session_pr_sync_before_release(
  p_operation_id uuid,p_claim_id uuid,p_observed_head_sha text,p_observed_fence_sha text,
  p_pr_number integer,p_pr_url text,p_pr_state text,p_is_draft boolean,p_pr_head_sha text,p_pr_updated_at timestamptz,
  p_observation_id uuid default null
) returns boolean language plpgsql security definer set search_path='' as $$
declare operation public.session_pr_operations; epoch public.session_pr_epochs; sync public.session_pr_sync; terminal boolean;
begin
  operation:=internal.lock_session_pr_operation(p_operation_id);
  if operation.id is null then return false; end if;
  if operation.receipted_at is not null then
    return operation.claim_id is not distinct from p_claim_id and p_claim_id is not null
      and operation.receipt_head_sha is not distinct from p_observed_head_sha
      and operation.receipt_fence_sha is not distinct from p_observed_fence_sha
      and operation.receipt_pr_number is not distinct from p_pr_number
      and operation.receipt_pr_state is not distinct from p_pr_state
      and operation.receipt_pr_head_sha is not distinct from p_pr_head_sha
      and p_observation_id is not null and operation.receipt_observation_id=p_observation_id;
  end if;
  select * into sync from public.session_pr_sync where session_id=operation.session_id;
  select * into epoch from public.session_pr_epochs where id=operation.epoch_id;
  if operation.status<>'claimed' or operation.claim_id is distinct from p_claim_id or p_claim_id is null
    or operation.lease_expires_at<=clock_timestamp() or sync.current_epoch_id is distinct from epoch.id
    or not internal.session_pr_is_eligible(operation.session_id,operation.workspace_id) then return false; end if;
  if p_pr_number is null or p_pr_number<=0 or p_pr_url is null
    or lower(p_pr_url)<>lower('https://github.com/'||epoch.repository_full_name||'/pull/'||p_pr_number::text)
    or p_pr_state is null or p_pr_state not in ('open','closed','merged') or p_is_draft is null
    or p_pr_updated_at is null or not isfinite(p_pr_updated_at)
    or (p_pr_head_sha is not null and p_pr_head_sha !~ '^[a-f0-9]{40}$') then
    raise exception 'Invalid canonical PR snapshot.' using errcode='22023';
  end if;
  if epoch.pr_number is not null and (epoch.pr_number<>p_pr_number or epoch.pr_url<>p_pr_url) then
    raise exception 'Canonical PR identity does not match the pinned epoch.' using errcode='23514';
  end if;
  if epoch.pr_state='merged' and p_pr_state<>'merged' then return false; end if;
  if epoch.pr_state='closed' and p_pr_state='open' then return false; end if;
  if p_observation_id is null or epoch.observation_id is distinct from p_observation_id
    or p_pr_updated_at<epoch.pr_updated_at then return false; end if;
  terminal:=p_pr_state in ('closed','merged');
  if not terminal and (p_observed_head_sha is distinct from operation.desired_sha
    or p_observed_fence_sha is distinct from operation.desired_fence_sha) then
    raise exception 'Exact canonical head and operation fence proof are required.' using errcode='23514';
  end if;
  if not terminal and p_pr_head_sha is null then
    raise exception 'Exact canonical PR head observation is required.' using errcode='23514';
  end if;
  update public.session_pr_epochs set pr_number=p_pr_number,pr_url=p_pr_url,pr_state=p_pr_state,is_draft=p_is_draft,
    pr_updated_at=greatest(pr_updated_at,p_pr_updated_at),pr_head_sha=p_pr_head_sha,observation_id=null,
    acknowledged_head_sha=case when terminal then acknowledged_head_sha else p_observed_head_sha end,
    acknowledged_fence_sha=case when terminal then acknowledged_fence_sha else p_observed_fence_sha end
    where id=epoch.id;
  insert into public.session_pull_requests(session_id,workspace_id,github_repository_id,branch_name,pull_request_number,
    pull_request_url,pull_request_state,is_draft,github_updated_at)
  values(operation.session_id,operation.workspace_id,epoch.repository_id,epoch.branch_name,p_pr_number,p_pr_url,p_pr_state,p_is_draft,p_pr_updated_at)
  on conflict(workspace_id,branch_name) do update set pull_request_number=excluded.pull_request_number,
    pull_request_url=excluded.pull_request_url,pull_request_state=excluded.pull_request_state,is_draft=excluded.is_draft,
    github_updated_at=greatest(session_pull_requests.github_updated_at,excluded.github_updated_at)
    where session_pull_requests.session_id=excluded.session_id
      and session_pull_requests.github_repository_id is not distinct from excluded.github_repository_id;
  if not found then raise exception 'Canonical PR metadata belongs to another session.' using errcode='23514'; end if;
  update public.session_pr_operations set status=case when terminal then 'terminal' else 'succeeded' end,
    receipt_head_sha=p_observed_head_sha,receipt_fence_sha=p_observed_fence_sha,receipt_pr_number=p_pr_number,
    receipt_pr_head_sha=p_pr_head_sha,receipt_pr_state=p_pr_state,receipt_observation_id=p_observation_id,receipted_at=clock_timestamp()
    where id=operation.id;
  update public.session_pr_sync set observed_head_sha=p_observed_head_sha,observed_fence_sha=p_observed_fence_sha,
    observed_pr_head_sha=p_pr_head_sha,
    status=case when terminal then 'successor_required'
      when p_pr_head_sha<>operation.desired_sha then 'conflict'
      when target_generation=operation.target_generation and desired_checkpoint_run_id=operation.checkpoint_run_id then 'synced'
      else 'pending' end,
    last_error_code=case when terminal then 'successor_required' when p_pr_head_sha<>operation.desired_sha then 'pr_head_mismatch' else null end,
    next_attempt_at=clock_timestamp(),updated_at=clock_timestamp() where session_id=operation.session_id;
  if clock_timestamp()>=operation.lease_expires_at then
    raise exception 'Canonical PR operation lease expired before receipt.' using errcode='57014';
  end if;
  if terminal or p_pr_head_sha<>operation.desired_sha
    or (sync.target_generation=operation.target_generation and sync.desired_checkpoint_run_id=operation.checkpoint_run_id) then
    perform internal.promote_session_pending_review(operation.session_id);
  end if;
  return true;
end;
$$;

create or replace function internal.fail_session_pr_sync(
  p_operation_id uuid,p_claim_id uuid,p_error_code text,p_is_conflict boolean default false,p_retry_creation_safe boolean default false
) returns boolean language plpgsql security definer set search_path='' as $$
declare operation public.session_pr_operations; sync public.session_pr_sync; terminal boolean;
begin
  operation:=internal.lock_session_pr_operation(p_operation_id);
  if operation.id is null or operation.status<>'claimed' or operation.claim_id is distinct from p_claim_id
    or p_claim_id is null or operation.lease_expires_at<=clock_timestamp()
    or not internal.assert_session_pr_sync_claim(p_operation_id,p_claim_id) then return false; end if;
  if p_error_code is null or p_error_code !~ '^[a-z][a-z0-9_]{0,63}$' then
    raise exception 'A safe canonical PR error code is required.' using errcode='22023';
  end if;
  if p_retry_creation_safe and p_error_code='pr_creation_rejected' then
    update public.session_pr_epochs set create_attempted=false where id=operation.epoch_id and pr_number is null and pr_state is null;
  end if;
  select * into sync from public.session_pr_sync where session_id=operation.session_id;
  terminal := p_is_conflict or p_error_code in ('pr_creation_uncertain','repository_unavailable','legacy_pr_cutover_required')
    or operation.attempt_count >= 5
    or (sync.pending_review_since is not null and clock_timestamp() - sync.pending_review_since >= interval '5 minutes');
  update public.session_pr_operations set status=case when p_is_conflict then 'conflict' else 'pending' end,
    claim_id=null,lease_expires_at=null,last_error_code=p_error_code,
    next_attempt_at=clock_timestamp()+make_interval(secs=>least(300,5*power(2,least(attempt_count,6)))::integer)
    where id=operation.id;
  update public.session_pr_sync set status=case when p_is_conflict then 'conflict' else 'error' end,last_error_code=p_error_code,
    next_attempt_at=clock_timestamp()+make_interval(secs=>least(300,5*power(2,least(operation.attempt_count,6)))::integer),
    updated_at=clock_timestamp() where session_id=operation.session_id;
  if terminal and operation.target_generation = sync.target_generation then
    perform internal.promote_session_pending_review(operation.session_id);
  end if;
  return true;
end;
$$;

-- Short-circuited claims release the gate deterministically instead of leaving a
-- code session parked in progress with no operation to run.
create or replace function internal.claim_session_pr_sync_before_release(p_session_id uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare candidate record; sync public.session_pr_sync; epoch public.session_pr_epochs; operation public.session_pr_operations;
  selected record; operation_id uuid; new_epoch_id uuid; claim uuid; body text; number integer;
begin
  perform internal.assert_checkpoint_publication_service();
  for candidate in select session_id,workspace_id from public.session_pr_sync
    where (p_session_id is null or session_id=p_session_id) and status in ('pending','error') and next_attempt_at<=clock_timestamp()
    order by next_attempt_at,session_id
  loop
    perform 1 from public.workspaces where id=candidate.workspace_id and deletion_requested_at is null for share skip locked;
    if not found then continue; end if;
    perform 1 from public.sessions where id=candidate.session_id for no key update skip locked;
    if not found then continue; end if;
    select * into sync from public.session_pr_sync where session_id=candidate.session_id for update skip locked;
    if not found or sync.status not in ('pending','error') or sync.next_attempt_at>clock_timestamp()
      or not internal.session_pr_is_eligible(sync.session_id,sync.workspace_id) then continue; end if;
    if exists(select 1 from public.session_source_deliveries d where d.session_id=sync.session_id
      and d.status='claimed' and d.lease_expires_at>clock_timestamp()) then continue; end if;
    select * into selected from internal.checkpoint_execution_input(sync.desired_checkpoint_run_id,sync.session_id,sync.workspace_id);
    if selected.input_ref is null then
      if sync.current_epoch_id is null then
        update public.session_pr_sync set status='not_needed' where session_id=sync.session_id;
        perform internal.promote_session_pending_review(sync.session_id);
      end if;
      continue;
    end if;
    if not exists(select 1 from public.github_repositories r join public.github_installations i on i.id=r.github_installation_id
      where r.id=selected.repository_id and r.workspace_id=sync.workspace_id and not r.is_archived
        and r.full_name=selected.repository_full_name and i.workspace_id=sync.workspace_id and not i.suspended) then
      update public.session_pr_sync set status='error',last_error_code='repository_unavailable',next_attempt_at=clock_timestamp()+interval '1 minute'
        where session_id=sync.session_id;
      perform internal.promote_session_pending_review(sync.session_id);
      continue;
    end if;
    if sync.current_epoch_id is null then
      if exists(select 1 from public.session_pull_requests link where link.session_id=sync.session_id
        and link.workspace_id=sync.workspace_id and (link.pull_request_state is null or link.pull_request_state not in ('closed','merged'))
        and not exists(select 1 from public.session_pr_epochs known where known.session_id=sync.session_id and known.branch_name=link.branch_name))
        or exists(select 1 from public.session_source_deliveries d where d.session_id=sync.session_id and d.workspace_id=sync.workspace_id
          and d.delivery_attempt_count>0 and d.status<>'delivered') then
        update public.session_pr_sync set status='error',last_error_code='legacy_pr_cutover_required',
          next_attempt_at=clock_timestamp()+interval '1 minute',updated_at=clock_timestamp() where session_id=sync.session_id;
        perform internal.promote_session_pending_review(sync.session_id);
        continue;
      end if;
      select coalesce(max(epoch_number),0)+1 into number from public.session_pr_epochs where session_id=sync.session_id;
      new_epoch_id:=pg_catalog.gen_random_uuid();
      insert into public.session_pr_epochs(id,session_id,workspace_id,epoch_number,repository_id,github_repository_id,repository_full_name,
        base_branch,branch_name,fence_branch)
      values(new_epoch_id,sync.session_id,sync.workspace_id,number,selected.repository_id,
        (select repo_id from public.github_repositories where id=selected.repository_id),selected.repository_full_name,
        selected.base_branch,'wallie/sessions/'||sync.session_id::text||'/'||new_epoch_id::text,
        'refs/wallie/fences/'||new_epoch_id::text) returning * into epoch;
      update public.session_pr_sync set current_epoch_id=epoch.id where session_id=sync.session_id;
    else
      select * into epoch from public.session_pr_epochs where id=sync.current_epoch_id for update;
    end if;
    if epoch.pr_state in ('closed','merged') then
      update public.session_pr_sync set status='successor_required' where session_id=sync.session_id;
      perform internal.promote_session_pending_review(sync.session_id);
      continue;
    end if;
    select * into operation from public.session_pr_operations where epoch_id=epoch.id and status in ('pending','claimed') for update;
    if found then
      if operation.next_attempt_at>clock_timestamp() or (operation.status='claimed' and operation.lease_expires_at>clock_timestamp()) then continue; end if;
    else
      operation_id:=pg_catalog.gen_random_uuid();
      body:='tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904'||chr(10)
        ||case when epoch.acknowledged_fence_sha is null then '' else 'parent '||epoch.acknowledged_fence_sha||chr(10) end
        ||'author Wallie <noreply@wallie.dev> 946684800 +0000'||chr(10)
        ||'committer Wallie <noreply@wallie.dev> 946684800 +0000'||chr(10)||chr(10)
        ||'Wallie canonical publication '||operation_id::text||chr(10);
      insert into public.session_pr_operations(id,session_id,workspace_id,epoch_id,checkpoint_run_id,target_generation,
        desired_sha,source_ref,expected_head_sha,expected_fence_sha,desired_fence_sha,fence_commit_body)
      values(operation_id,sync.session_id,sync.workspace_id,epoch.id,sync.desired_checkpoint_run_id,sync.target_generation,
        selected.input_sha,selected.input_ref,epoch.acknowledged_head_sha,epoch.acknowledged_fence_sha,
        encode(extensions.digest(convert_to('commit '||octet_length(convert_to(body,'UTF8'))::text,'UTF8')||decode('00','hex')||convert_to(body,'UTF8'),'sha1'),'hex'),body)
      returning * into operation;
    end if;
    claim:=pg_catalog.gen_random_uuid();
    update public.session_pr_operations set status='claimed',claim_id=claim,lease_expires_at=clock_timestamp()+interval '2 minutes',
      attempt_count=attempt_count+1,last_error_code=null where id=operation.id;
    return claim;
  end loop;
  return null;
end;
$$;

create or replace function internal.finish_session_pr_observation(
  p_observation_id uuid,p_pr_url text,p_pr_state text,p_is_draft boolean,p_pr_head_sha text,p_pr_updated_at timestamptz
) returns boolean language plpgsql security definer set search_path='' as $$
declare identity record; epoch public.session_pr_epochs;
begin
  perform internal.assert_checkpoint_publication_service();
  select id,session_id into identity from public.session_pr_epochs where observation_id=p_observation_id;
  if not found or p_observation_id is null then return false; end if;
  perform 1 from public.sessions where id=identity.session_id for no key update;
  if not found then return false; end if;
  perform 1 from public.session_pr_sync where session_id=identity.session_id for update;
  select * into epoch from public.session_pr_epochs where id=identity.id for update;
  if epoch.observation_id is distinct from p_observation_id then return false; end if;
  if p_pr_url is distinct from epoch.pr_url or p_pr_state is null or p_pr_state not in ('open','closed','merged')
    or p_is_draft is null or p_pr_updated_at is null or not isfinite(p_pr_updated_at)
    or (p_pr_head_sha is not null and p_pr_head_sha !~ '^[a-f0-9]{40}$')
    or (p_pr_state='open' and p_pr_head_sha is null) then
    raise exception 'Invalid canonical PR snapshot.' using errcode='22023';
  end if;
  if p_pr_updated_at<epoch.pr_updated_at or (epoch.pr_state='merged' and p_pr_state<>'merged')
    or (epoch.pr_state='closed' and p_pr_state='open') then return false; end if;
  update public.session_pr_epochs set pr_state=p_pr_state,is_draft=p_is_draft,pr_updated_at=p_pr_updated_at,
    pr_head_sha=p_pr_head_sha,observation_id=null where id=epoch.id;
  update public.session_pull_requests set pull_request_state=p_pr_state,is_draft=p_is_draft,github_updated_at=p_pr_updated_at
    where session_id=epoch.session_id and workspace_id=epoch.workspace_id and branch_name=epoch.branch_name
      and pull_request_number=epoch.pr_number;
  update public.session_pr_sync set observed_pr_head_sha=p_pr_head_sha,
    status=case when p_pr_state in ('closed','merged') then 'successor_required' else 'pending' end,
    last_error_code=case when p_pr_state in ('closed','merged') then 'successor_required' else 'pr_observation_changed' end,
    next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
    where session_id=epoch.session_id and current_epoch_id=epoch.id;
  if p_pr_state in ('closed','merged') then
    perform 1 from public.session_pr_operations where epoch_id=epoch.id and status in ('pending','claimed') order by id for update;
    update public.session_pr_operations set status='terminal',claim_id=null,lease_expires_at=null,last_error_code='successor_required'
      where epoch_id=epoch.id and status in ('pending','claimed');
    perform internal.promote_session_pending_review(epoch.session_id);
  end if;
  return true;
end;
$$;

-- Service-role cancel/archive paths run as invoker and only have SELECT on
-- session_pr_sync, so clear the gate through a definer helper.
create function internal.clear_session_pending_review(p_session_id uuid)
returns void language sql security definer set search_path='' as $$
  update public.session_pr_sync set pending_review_artifact_id=null,pending_review_run_id=null,
    pending_review_since=null,updated_at=clock_timestamp() where session_id=p_session_id;
$$;
revoke all on function internal.clear_session_pending_review(uuid) from public,anon,authenticated,service_role;
grant execute on function internal.clear_session_pending_review(uuid) to service_role;

-- A canceled or archived session must never be resurrected by a late PR sync.
create or replace function public.cancel_session_job_attempts(p_session_id uuid, p_workspace_id uuid, p_reason text, p_expected_run_id uuid DEFAULT NULL::uuid, p_park_phase_status boolean DEFAULT true)
 RETURNS TABLE(job_ids uuid[], run_ids uuid[])
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
declare s public.sessions%rowtype; canceled_jobs uuid[]; canceled_runs uuid[];
begin
  select * into s from public.sessions
  where id = p_session_id and workspace_id = p_workspace_id for no key update;
  if not found then return query select '{}'::uuid[], '{}'::uuid[]; return; end if;
  perform 1 from public.agent_jobs where session_id = s.id order by id for update;
  perform 1 from public.agent_runs where session_id = s.id order by id for update;
  if p_expected_run_id is not null and not exists (
    select 1 from public.agent_runs r join public.agent_jobs j on j.id = r.agent_job_id
    where r.id = p_expected_run_id and r.session_id = s.id and r.workspace_id = s.workspace_id
      and j.session_id = s.id and j.workspace_id = s.workspace_id
      and r.status in ('queued', 'started', 'running') and j.status in ('queued', 'started', 'running')
      and ((r.attempt_count is not null and r.attempt_count = j.attempt_count)
        or (r.attempt_count is null and r.status = 'queued' and not exists (
          select 1 from public.agent_runs owned where owned.agent_job_id = j.id
            and owned.attempt_count = j.attempt_count)))
  ) then return query select '{}'::uuid[], '{}'::uuid[]; return; end if;
  with canceled as (
    update public.agent_jobs set status = 'canceled', finished_at = now(), last_error = p_reason, scheduled_at = null
    where session_id = s.id and workspace_id = s.workspace_id
      and status in ('queued', 'started', 'running') returning id
  ) select coalesce(array_agg(id order by id), '{}') into canceled_jobs from canceled;
  with canceled as (
    update public.agent_runs set status = 'canceled', finished_at = now()
    where session_id = s.id and workspace_id = s.workspace_id
      and status in ('queued', 'started', 'running') returning id
  ) select coalesce(array_agg(id order by id), '{}') into canceled_runs from canceled;
  select coalesce(array_agg(target.id order by target.id), '{}') into canceled_runs
  from (
    select unnest(canceled_runs) as id
    union
    select r.id from public.agent_runs r join public.agent_jobs j on j.id = r.agent_job_id
    where j.id = any(canceled_jobs) and r.attempt_count = j.attempt_count
      and r.session_id = s.id and r.workspace_id = s.workspace_id and r.status = 'success'
  ) target;
  if p_park_phase_status and s.phase_status = 'in_progress' then
    update public.sessions set phase_status = 'rejected' where id = s.id;
    perform internal.clear_session_pending_review(s.id);
  end if;
  return query select canceled_jobs, canceled_runs;
end;
$function$
;

create or replace function public.archive_session_job_attempts(p_session_id uuid, p_workspace_id uuid, p_reason text, p_completed boolean DEFAULT false)
 RETURNS TABLE(job_ids uuid[], run_ids uuid[])
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
declare s public.sessions%rowtype; canceled_jobs uuid[]; canceled_runs uuid[];
begin
  select * into s from public.sessions
  where id = p_session_id and workspace_id = p_workspace_id for no key update;
  if not found then return query select '{}'::uuid[], '{}'::uuid[]; return; end if;
  select canceled.job_ids, canceled.run_ids into canceled_jobs, canceled_runs
  from public.cancel_session_job_attempts(s.id, s.workspace_id, p_reason, null, false) canceled;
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
$function$
;

-- Bounded fallback sweep: no session can remain in progress behind a PR outage.
create function public.release_expired_pending_pr_reviews()
returns integer language plpgsql security definer set search_path='' as $$
declare candidate record; released integer := 0;
begin
  perform internal.assert_checkpoint_publication_service();
  for candidate in
    select sync.session_id
    from public.session_pr_sync sync
    join public.sessions s on s.id = sync.session_id
    cross join internal.git_continuity_release_control control
    where control.singleton and sync.pending_review_artifact_id is not null
      and (not control.enabled
        or sync.pending_review_since <= clock_timestamp() - interval '5 minutes')
    order by sync.pending_review_since, sync.session_id
  loop
    perform 1 from public.sessions where id = candidate.session_id for no key update skip locked;
    if not found then continue; end if;
    -- Recheck the expiry after locking: a newer run may have replaced the
    -- expired gate while we waited, and that fresh gate must keep its full
    -- fallback window.
    perform 1 from public.session_pr_sync sync
      where sync.session_id = candidate.session_id
        and sync.pending_review_artifact_id is not null
        and (not (select control.enabled from internal.git_continuity_release_control control where control.singleton)
          or sync.pending_review_since <= clock_timestamp() - interval '5 minutes')
      for update skip locked;
    if not found then continue; end if;
    if internal.promote_session_pending_review(candidate.session_id) then
      released := released + 1;
    end if;
  end loop;
  return released;
end;
$$;
revoke all on function public.release_expired_pending_pr_reviews() from public,anon,authenticated,service_role;
grant execute on function public.release_expired_pending_pr_reviews() to service_role;
