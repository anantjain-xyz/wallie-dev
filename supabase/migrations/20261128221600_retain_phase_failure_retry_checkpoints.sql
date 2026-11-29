create or replace function internal.enqueue_session_retry_with_checkpoint_before_context(
  p_session_id uuid,p_workspace_id uuid,p_expected_stage_id uuid,p_requested_by_member_id uuid,p_retry_run_id uuid,
  p_agent_model_provider text,p_agent_model_name text,p_run_type text
) returns table(job_id uuid,run_id uuid,created boolean) language plpgsql security definer set search_path='' as $$
declare queued record;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_requested_by_member_id is null or not exists(select 1 from public.agent_runs r where r.id=p_retry_run_id
    and r.workspace_id=p_workspace_id and r.session_id=p_session_id and r.status in ('success','error','canceled')) then
    raise exception 'Retry requires a workspace member and a terminal session run.' using errcode='42501';
  end if;
  select * into queued from public.enqueue_session_job_with_run(p_session_id,p_workspace_id,p_expected_stage_id,
    p_requested_by_member_id,'manual_retry',p_agent_model_provider,p_agent_model_name,p_run_type);
  if queued.created then
    insert into public.session_retry_checkpoint_jobs(job_id,workspace_id,source_run_id)
    select target.job_id,target.workspace_id,c.source_run_id
    from public.session_job_git_inputs target
    join public.sessions s on s.id=target.session_id and s.workspace_id=target.workspace_id
    join public.agent_runs failed on failed.id=p_retry_run_id and failed.session_id=s.id and failed.workspace_id=s.workspace_id
    join public.agent_jobs prior on prior.id=failed.agent_job_id and prior.session_id=s.id and prior.workspace_id=s.workspace_id
    left join public.session_retry_checkpoints captured on captured.source_run_id=failed.id
      and captured.workspace_id=s.workspace_id and captured.source_attempt_count=failed.attempt_count
    left join public.session_retry_checkpoint_jobs inherited on inherited.job_id=prior.id and inherited.workspace_id=s.workspace_id
    join public.session_retry_checkpoints c on c.source_run_id=coalesce(captured.source_run_id,inherited.source_run_id)
      and c.workspace_id=s.workspace_id
    join public.agent_runs producer on producer.id=c.source_run_id and producer.session_id=s.id
      and producer.workspace_id=s.workspace_id and producer.stage_id=s.current_stage_id
      and producer.attempt_count=c.source_attempt_count
    join public.session_job_git_inputs source on source.job_id=producer.agent_job_id
      and source.session_id=s.id and source.workspace_id=s.workspace_id
    where target.job_id=queued.job_id and s.phase_status='rejected'
      and failed.stage_id=s.current_stage_id and prior.stage_id=s.current_stage_id
      and failed.status='error' and prior.status='error' and failed.attempt_count=prior.attempt_count
      and (prior.last_error ~ '^Worker attempt exceeded its [0-9]+ms deadline\.$'
        or exists(select 1 from public.session_attempt_phase_timings t
          where t.run_id=failed.id and t.job_id=prior.id and t.attempt_count=failed.attempt_count and t.ordinal=0
            and ((t.phase='agent' and t.outcome='timeout') or
                 (t.phase in ('validation','finalization') and t.outcome in ('timeout','failed','insufficient_runway','unavailable')))))
      and c.rejection_count=s.rejection_count and c.input_sha=source.input_sha and c.input_sha=target.input_sha
      and source.repository_id=target.repository_id and source.repository_full_name=target.repository_full_name
      and source.base_branch=target.base_branch and source.initial_base_sha=target.initial_base_sha
      and source.source_checkpoint_run_id is not distinct from target.source_checkpoint_run_id
      and source.input_ref is not distinct from target.input_ref;
  end if;
  return query select queued.job_id,queued.run_id,queued.created;
end;
$$;
