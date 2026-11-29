alter table public.session_retry_checkpoints add column handoff_snapshot boolean not null default false;

create function internal.store_session_retry_checkpoint(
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
        and t.ordinal=0 and t.phase in ('validation','finalization')
        and t.outcome in ('timeout','failed','insufficient_runway','unavailable'))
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

create or replace function internal.save_session_retry_checkpoint(
  p_job_id uuid,p_attempt_count integer,p_run_id uuid,p_input_sha text,p_head_sha text,p_bundle_sha256 text,
  p_deadline_at timestamptz,p_upload_operation_id uuid,p_checkpoint_path text
) returns boolean language sql security definer set search_path='' as $$
  select internal.store_session_retry_checkpoint(p_job_id,p_attempt_count,p_run_id,p_input_sha,p_head_sha,
    p_bundle_sha256,p_deadline_at,p_upload_operation_id,p_checkpoint_path,false);
$$;

create function public.save_session_retry_handoff_checkpoint(
  p_job_id uuid,p_attempt_count integer,p_run_id uuid,p_input_sha text,p_head_sha text,p_bundle_sha256 text,
  p_deadline_at timestamptz,p_upload_operation_id uuid,p_checkpoint_path text
) returns boolean language sql security definer set search_path='' as $$
  select internal.store_session_retry_checkpoint(p_job_id,p_attempt_count,p_run_id,p_input_sha,p_head_sha,
    p_bundle_sha256,p_deadline_at,p_upload_operation_id,p_checkpoint_path,true);
$$;

revoke all on function internal.store_session_retry_checkpoint(uuid,integer,uuid,text,text,text,timestamptz,uuid,text,boolean),
  public.save_session_retry_handoff_checkpoint(uuid,integer,uuid,text,text,text,timestamptz,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.save_session_retry_handoff_checkpoint(uuid,integer,uuid,text,text,text,timestamptz,uuid,text)
  to service_role;
