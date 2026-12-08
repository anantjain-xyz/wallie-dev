-- Settle each automatic repair in its own subtransaction. The batch used to
-- run in one transaction, so an exception on one row (a broken message
-- append, a constraint on one session) aborted the whole batch on every tick
-- and stranded every other finished repair behind it. Each candidate now has
-- its own exception block: a failing row is rolled back to its savepoint,
-- reported as a warning with its id only, and left `started` for the next
-- tick; the rest of the batch settles normally.
--
-- Copied exactly from 20261217120000_automatic_ci_repair.sql; the only change
-- is the `begin ... exception ... end` around the per-candidate body.
create or replace function public.settle_session_review_repairs(p_limit integer default 20)
returns integer language plpgsql security definer set search_path='' as $$
declare candidate record; repair public.session_review_repairs; owner public.sessions; job public.agent_jobs;
  run public.agent_runs; message public.session_conversation_messages; producer uuid; result text; settled integer := 0;
begin
  perform internal.assert_checkpoint_publication_service();
  for candidate in
    -- Repairs whose session still has active work are not candidates, so a
    -- batch of long-running repairs cannot starve the finished ones.
    select r.id, r.session_id from public.session_review_repairs r
    where r.outcome='started' and not exists (select 1 from public.agent_jobs pending
      where pending.session_id=r.session_id and pending.status in ('queued','started','running'))
    order by r.created_at, r.id limit least(greatest(coalesce(p_limit,20),1),100)
  loop
    begin
      perform 1 from public.sessions where id=candidate.session_id for no key update skip locked;
      if not found then continue; end if;
      select * into repair from public.session_review_repairs where id=candidate.id for update;
      if not found or repair.outcome <> 'started' then continue; end if;
      select * into owner from public.sessions where id=repair.session_id;
      if exists (select 1 from public.agent_jobs active where active.session_id=owner.id
        and active.status in ('queued','started','running')) then continue; end if;
      select * into job from public.agent_jobs where id=repair.job_id;
      result := null;
      producer := null;
      if owner.current_artifact_id is distinct from repair.artifact_id then
        select c.job_id into producer from public.session_git_checkpoints c where c.artifact_id=owner.current_artifact_id;
        result := case when producer is not distinct from repair.job_id then 'completed' else 'superseded' end;
      elsif owner.archived_at is not null or owner.phase_status in ('approved','awaiting_review') then
        result := 'superseded';
      elsif owner.phase_status in ('in_progress','rejected') then
        update public.sessions set phase_status='awaiting_review' where id=owner.id;
        perform internal.clear_session_pending_review(owner.id);
        select * into run from public.agent_runs where id=repair.source_run_id;
        if found then
          message := null;
          message.body_md := 'An artifact is ready for review.';
          message.kind := 'review_ready';
          message.author_kind := 'agent';
          message.author_label := coalesce((select agent.name from public.factory_agents agent
            where (agent.workspace_id, agent.factory_id, agent.id) = (owner.workspace_id, owner.factory_id, run.agent_id)), 'Wallie');
          message.originating_member_id := run.triggered_by_member_id;
          message.run_id := run.id;
          message.attempt_count := run.attempt_count;
          message.artifact_id := repair.artifact_id;
          message.body_truncated := false;
          perform internal.append_session_conversation_message(owner, message, 'review_ready:' || repair.artifact_id::text);
        end if;
        result := case when job.status = 'canceled' then 'run_canceled' else 'run_failed' end;
      else
        result := 'superseded';
      end if;
      update public.session_review_repairs set outcome=result,finished_at=clock_timestamp() where id=repair.id;
      settled := settled + 1;
    exception when others then
      -- Only the row's own work is undone. Identities only: the error text
      -- can quote untrusted values.
      raise warning 'Automatic repair % could not be settled (%).', candidate.id, sqlstate;
    end;
  end loop;
  return settled;
end;
$$;
revoke all on function public.settle_session_review_repairs(integer) from public,anon,authenticated,service_role;
grant execute on function public.settle_session_review_repairs(integer) to service_role;
