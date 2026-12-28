-- Migration: record_run_requester_kind
--
-- `agent_runs.triggered_by_member_id` is null for three different requesters: a
-- service account (it is not a member), a person whose account was deleted since
-- (the foreign key clears the column), and Wallie itself (a Linear status, a
-- workflow or an automatic review repair). The run card showed all three as
-- "Wallie".
--
-- A run now records what kind of requester it had when it was queued, and which
-- service account. Deleting the member later leaves the kind in place. Both
-- columns stay null when the requester was not recorded; the next migration fills
-- earlier runs. Writers do not change: triggers derive the values from the rows
-- that already name the requester.

set lock_timeout = '5s';

alter table public.agent_runs
  add column requester_kind text,
  add column requester_service_principal_id uuid;

-- The next migration validates both, after this one released its table lock.
alter table public.agent_runs
  add constraint agent_runs_requester_kind_check
    check (requester_kind in ('human', 'service', 'system')) not valid,
  add constraint agent_runs_requester_service_check
    check ((requester_kind is not distinct from 'service') = (requester_service_principal_id is not null)) not valid;

create function internal.record_agent_run_requester() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  if tg_op = 'UPDATE' then
    -- Only a run from before this migration has no kind here.
    if new.triggered_by_member_id is null and old.triggered_by_member_id is not null then
      new.requester_kind := coalesce(old.requester_kind, 'human');
    end if;
    return new;
  end if;

  new.requester_service_principal_id := null;
  if new.triggered_by_member_id is not null then
    select case when member.kind = 'human' then 'human' else 'system' end into new.requester_kind
    from public.workspace_members member where member.id = new.triggered_by_member_id;
    return new;
  end if;

  -- A later attempt of a job has the requester of the job's earlier attempts,
  -- including a member who was deleted in between.
  select case when earlier.triggered_by_member_id is null then earlier.requester_kind
      else coalesce(earlier.requester_kind, 'human') end,
    earlier.requester_service_principal_id
  into new.requester_kind, new.requester_service_principal_id
  from public.agent_runs earlier
  where earlier.agent_job_id = new.agent_job_id
  order by earlier.created_at desc, earlier.id desc
  limit 1;
  if found then return new; end if;

  -- A service account that creates a session requests its first job, and only
  -- that one. Its later feedback is recorded with the feedback batch below.
  select session.creator_service_principal_id into new.requester_service_principal_id
  from public.sessions session
  where session.id = new.session_id and new.agent_job_id is not null
    and not exists (
      select 1 from public.agent_jobs other
      where other.session_id = new.session_id and other.id <> new.agent_job_id
    );
  new.requester_kind := case when new.requester_service_principal_id is null then 'system' else 'service' end;
  return new;
end;
$$;

revoke all on function internal.record_agent_run_requester() from public;

create trigger record_agent_run_requester
  before insert or update of triggered_by_member_id on public.agent_runs
  for each row execute function internal.record_agent_run_requester();

-- Feedback from a service account queues the run before it stores the batch that
-- names the account. Both happen in one transaction.
create function internal.record_service_feedback_run_requester() returns trigger
    language plpgsql
    set search_path to ''
    as $$
begin
  update public.agent_runs run
  set requester_kind = 'service', requester_service_principal_id = new.requested_by_service_principal_id
  where run.id = new.run_id and run.triggered_by_member_id is null;
  return new;
end;
$$;

revoke all on function internal.record_service_feedback_run_requester() from public;

create trigger record_service_feedback_run_requester
  after insert on public.artifact_feedback_batches
  for each row when (new.requested_by_service_principal_id is not null and new.job_created and new.run_id is not null)
  execute function internal.record_service_feedback_run_requester();
