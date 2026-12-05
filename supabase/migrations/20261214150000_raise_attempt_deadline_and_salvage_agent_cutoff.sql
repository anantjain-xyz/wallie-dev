-- Attempts may run up to the longest lifetime every supported sandbox provider
-- offers on a paid plan (24 hours). The worker still chooses the deadline; these
-- are the database ceilings it has to fit under.
create or replace function public.claim_next_worker_dispatch(
  accept_benchmark_trials boolean,
  p_max_concurrent integer default 10,
  p_default_workspace_limit integer default 2,
  p_timeout_ms integer default 1800000
) returns setof public.worker_dispatches
language plpgsql security definer set search_path = '' as $$
declare
  claimed public.agent_jobs%rowtype;
  running_count integer;
begin
  if p_max_concurrent is null or p_default_workspace_limit is null or p_timeout_ms is null
    or p_max_concurrent < 1 or p_default_workspace_limit < 1
    or p_timeout_ms < 1 or p_timeout_ms > 86400000 then
    raise exception 'Invalid worker dispatch limits';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('wallie/cloudflare/dispatch', 0));
  select count(*) into running_count from public.agent_jobs where status in ('started', 'running');
  if running_count >= p_max_concurrent then return; end if;
  select * into claimed from public.claim_next_agent_job(
    accept_benchmark_trials and (p_max_concurrent = 1 or running_count < p_max_concurrent - 1),
    p_default_workspace_limit, 'workerd'
  );
  if claimed.id is null then return; end if;
  return query insert into public.worker_dispatches(job_id, attempt_count, workspace_id, workflow_id, deadline_at)
  values (claimed.id, claimed.attempt_count, claimed.workspace_id,
    'job-' || claimed.id::text || '-' || claimed.attempt_count::text,
    now() + p_timeout_ms * interval '1 millisecond') returning *;
end;
$$;

alter table public.session_attempt_phase_timings
  drop constraint session_attempt_phase_timings_budget_ms_check,
  add constraint session_attempt_phase_timings_budget_ms_check check (budget_ms between 1 and 86400000);

-- A sandbox reservation without a provider ID is recoverable only after
-- acquisition plus the provider-enforced sandbox lifetime and its buffer.
create or replace function public.begin_workspace_resource_operation(
  p_workspace_id uuid, p_kind text, p_provider text, p_resource_id text,
  p_storage_bucket text, p_recovery_after timestamptz, p_connection_revision uuid default null
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare operation_id uuid; current_revision uuid;
begin
  perform 1 from public.workspaces where id=p_workspace_id for update;
  perform internal.assert_workspace_accepts_work(p_workspace_id);
  if p_recovery_after <= now() or p_recovery_after > now()
    + (case when p_kind='sandbox' then interval '26 hours' else interval '3 hours' end) then
    raise exception 'Invalid resource recovery deadline.' using errcode = '22023';
  end if;
  if p_kind='sandbox' and p_provider<>'fake' then
    case p_provider
      when 'vercel' then select connection_revision into current_revision from public.workspace_vercel_sandbox_connections where workspace_id=p_workspace_id;
      when 'e2b' then select connection_revision into current_revision from public.workspace_e2b_sandbox_connections where workspace_id=p_workspace_id;
      when 'daytona' then select connection_revision into current_revision from public.workspace_daytona_sandbox_connections where workspace_id=p_workspace_id;
      else raise exception 'Invalid sandbox provider.' using errcode='22023';
    end case;
    if current_revision is null or current_revision is distinct from p_connection_revision then
      raise exception 'Sandbox connection changed. Refresh and try again.' using errcode='P0011';
    end if;
  end if;
  insert into public.workspace_resource_operations(workspace_id,kind,provider,connection_revision,resource_id,storage_bucket,recovery_after)
  values(p_workspace_id,p_kind,nullif(p_provider,''),p_connection_revision,nullif(p_resource_id,''),nullif(p_storage_bucket,''),p_recovery_after)
  returning id into operation_id;
  return operation_id;
end;
$$;

-- An agent stopped at its handoff cutoff has settled nothing, but its working
-- tree may hold the whole attempt. Accept the snapshot Wallie takes at that
-- cutoff as the Retry checkpoint, replacing an earlier committed-only backup.
create or replace function internal.store_session_retry_checkpoint(
  p_job_id uuid,p_attempt_count integer,p_run_id uuid,p_input_sha text,p_head_sha text,p_bundle_sha256 text,
  p_deadline_at timestamptz,p_upload_operation_id uuid,p_checkpoint_path text,p_handoff boolean
) returns boolean language plpgsql security definer set search_path='' as $$
declare s public.sessions; j public.agent_jobs; r public.agent_runs; deadline_at timestamptz;
  upload public.workspace_resource_operations; prior public.session_retry_checkpoints;
begin
  perform internal.assert_checkpoint_publication_service();
  select * into j from public.agent_jobs where id=p_job_id;
  if not found then return false; end if;
  perform internal.assert_workspace_accepts_work(j.workspace_id);
  select * into s from public.sessions where id=j.session_id and workspace_id=j.workspace_id for no key update;
  if not found then return false; end if;
  select * into j from public.agent_jobs where id=p_job_id for update;
  if not found or j.session_id is distinct from s.id or j.workspace_id is distinct from s.workspace_id
    or j.attempt_count is distinct from p_attempt_count or j.status not in ('started','running')
    or s.archived_at is not null or s.phase_status<>'in_progress'
    or j.stage_id is distinct from s.current_stage_id then return false; end if;
  select * into r from public.agent_runs where id=p_run_id for update;
  if not found or r.agent_job_id is distinct from j.id or r.attempt_count is distinct from j.attempt_count
    or r.workspace_id is distinct from s.workspace_id or r.session_id is distinct from s.id
    or r.stage_id is distinct from j.stage_id or r.status<>'running' then return false; end if;
  deadline_at:=least(p_deadline_at,(select d.deadline_at from public.worker_dispatches d
    where d.job_id=j.id and d.attempt_count=j.attempt_count));
  if p_deadline_at is null or deadline_at<=clock_timestamp() then return false; end if;
  if p_input_sha is null or p_head_sha is null or p_bundle_sha256 is null
    or p_head_sha=p_input_sha or not exists(select 1 from public.session_job_git_inputs i
      where i.job_id=j.id and i.workspace_id=s.workspace_id and i.session_id=s.id
        and i.input_sha=p_input_sha and i.pinned_run_id is not null) then
    raise exception 'Retry checkpoint does not match the owned Git input.' using errcode='23514';
  end if;
  if not coalesce(internal.is_retry_checkpoint_path(p_checkpoint_path,s.workspace_id,r.id,j.attempt_count),false) then
    raise exception 'Retry checkpoint path does not match the owned attempt.' using errcode='23514';
  end if;
  if p_handoff and (
    not exists(select 1 from public.session_attempt_phase_timings t
      where (t.run_id,t.job_id,t.attempt_count,t.workspace_id)=(r.id,j.id,j.attempt_count,s.workspace_id)
        and t.ordinal=0 and ((t.phase='agent' and t.outcome='timeout')
          or (t.phase in ('validation','finalization')
            and t.outcome in ('timeout','failed','insufficient_runway','unavailable'))))
    or exists(select 1 from public.session_validation_plans p where p.run_id=r.id
      and (p.job_id,p.attempt_count,p.workspace_id,p.commit_sha)
        is distinct from (j.id,j.attempt_count,s.workspace_id,p_head_sha))
  ) then return false; end if;
  select * into prior from public.session_retry_checkpoints where source_run_id=r.id;
  if found then
    if (prior.workspace_id,prior.source_attempt_count,prior.rejection_count,prior.input_sha)
      is distinct from (s.workspace_id,j.attempt_count,s.rejection_count,p_input_sha) then return false; end if;
    if (prior.head_sha,prior.checkpoint_path,prior.bundle_sha256)=(p_head_sha,p_checkpoint_path,p_bundle_sha256) then
      return exists(select 1 from storage.objects where bucket_id='session-source-checkpoints' and name=p_checkpoint_path);
    end if;
    if not p_handoff or prior.handoff_snapshot
      or exists(select 1 from public.session_retry_checkpoint_jobs b where b.source_run_id=r.id)
      then return false; end if;
  end if;
  select * into upload from public.workspace_resource_operations op
  where op.id=p_upload_operation_id and op.workspace_id=s.workspace_id and op.kind='upload'
    and op.storage_bucket='session-source-checkpoints' and op.resource_id=p_checkpoint_path for update;
  if not found or upload.settled_at is not null or upload.recovery_after<=clock_timestamp()
    or deadline_at<=clock_timestamp() then return false; end if;
  if not exists(select 1 from storage.objects where bucket_id='session-source-checkpoints' and name=p_checkpoint_path) then
    raise exception 'Retry checkpoint is not durable.' using errcode='23514';
  end if;
  if prior.source_run_id is null then
    insert into public.session_retry_checkpoints(source_run_id,workspace_id,source_attempt_count,rejection_count,input_sha,
      head_sha,checkpoint_path,bundle_sha256,handoff_snapshot)
    values(r.id,s.workspace_id,j.attempt_count,s.rejection_count,p_input_sha,p_head_sha,p_checkpoint_path,p_bundle_sha256,p_handoff);
    delete from public.workspace_resource_operations where id=upload.id;
  else
    update public.session_retry_checkpoints set head_sha=p_head_sha,checkpoint_path=p_checkpoint_path,
      bundle_sha256=p_bundle_sha256,handoff_snapshot=true where source_run_id=r.id;
    update public.workspace_resource_operations set resource_id=prior.checkpoint_path,settled_at=clock_timestamp()
      where id=upload.id;
  end if;
  return true;
end;
$$;
