create table public.session_attempt_phase_timings (
  run_id uuid not null references public.agent_runs(id) on delete cascade,
  job_id uuid not null,
  attempt_count integer not null check (attempt_count > 0),
  workspace_id uuid not null,
  phase text not null,
  ordinal integer not null,
  budget_ms integer not null check (budget_ms between 1 and 1800000),
  started_at timestamptz not null default clock_timestamp(),
  ended_at timestamptz,
  outcome text,
  primary key (run_id, phase, ordinal),
  check (
    (phase in ('agent', 'validation', 'finalization') and ordinal = 0)
    or (phase = 'command' and ordinal between 1 and 20)
    or (phase = 'browser' and ordinal between 1 and 10)
  ),
  check ((ended_at is null) = (outcome is null)),
  check (outcome in ('completed', 'failed', 'timeout', 'interrupted', 'insufficient_runway', 'unavailable'))
);

alter table public.session_attempt_phase_timings enable row level security;
revoke all on public.session_attempt_phase_timings from public, anon, authenticated, service_role;
grant select on public.session_attempt_phase_timings to service_role;

create function public.record_session_attempt_timing(
  p_job_id uuid, p_run_id uuid, p_attempt_count integer, p_phase text, p_ordinal integer,
  p_budget_ms integer default null, p_outcome text default null
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  j public.agent_jobs;
  s public.sessions;
  r public.agent_runs;
begin
  if (p_budget_ms is null) = (p_outcome is null) then
    raise exception 'Specify either a timing budget or a terminal outcome.' using errcode = '23514';
  end if;
  select * into j from public.agent_jobs where id = p_job_id;
  if not found then return false; end if;
  select * into s from public.sessions where id = j.session_id and workspace_id = j.workspace_id for no key update;
  if not found or s.archived_at is not null or s.phase_status <> 'in_progress' then return false; end if;
  select * into j from public.agent_jobs where id = p_job_id for update;
  if not found or j.session_id is distinct from s.id or j.workspace_id is distinct from s.workspace_id
    or j.attempt_count is distinct from p_attempt_count or j.status <> 'running'
    or j.stage_id is distinct from s.current_stage_id then return false; end if;
  select * into r from public.agent_runs where id = p_run_id for update;
  if not found or r.agent_job_id is distinct from j.id or r.attempt_count is distinct from j.attempt_count
    or r.workspace_id is distinct from s.workspace_id or r.session_id is distinct from s.id
    or r.stage_id is distinct from j.stage_id or r.status <> 'running' then return false; end if;

  if p_budget_ms is not null then
    insert into public.session_attempt_phase_timings(run_id, job_id, attempt_count, workspace_id, phase, ordinal, budget_ms)
    values (r.id, j.id, j.attempt_count, s.workspace_id, p_phase, p_ordinal, p_budget_ms)
    on conflict (run_id, phase, ordinal) do nothing;
  else
    update public.session_attempt_phase_timings
      set ended_at = clock_timestamp(), outcome = p_outcome
      where run_id = r.id and job_id = j.id and attempt_count = j.attempt_count
        and phase = p_phase and ordinal = p_ordinal and ended_at is null;
  end if;
  return found;
end;
$$;

revoke all on function public.record_session_attempt_timing(uuid, uuid, integer, text, integer, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_session_attempt_timing(uuid, uuid, integer, text, integer, integer, text)
  to service_role;

create function internal.finish_session_attempt_timings()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.session_attempt_phase_timings
    set ended_at = clock_timestamp(),
      outcome = case when new.status = 'success' and phase = 'finalization' then 'completed' else 'interrupted' end
    where run_id = new.id and attempt_count = new.attempt_count and ended_at is null;
  return new;
end;
$$;

revoke all on function internal.finish_session_attempt_timings() from public, anon, authenticated, service_role;

create trigger finish_session_attempt_timings
  after update of status on public.agent_runs for each row
  when (old.status = 'running' and new.status is distinct from old.status)
  execute function internal.finish_session_attempt_timings();
