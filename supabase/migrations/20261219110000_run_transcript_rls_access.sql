-- Run transcript RLS: evaluate access per returned row instead of per run in the database.
--
-- The previous policies on agent_run_events and agent_run_messages were
--   exists (select 1 from agent_runs run
--           where run.id = <row>.agent_run_id and internal.can_access_session(run.session_id))
-- RLS sublinks are not pulled up into joins, so the planner chose a hashed
-- subplan that evaluated internal.can_access_session for every row of
-- agent_runs (twice: once here and once more through agent_runs' own RLS,
-- because the subquery runs as the caller). Each call also re-planned the
-- nested SQL function internal.can_access_factory (about 0.5 ms per call on
-- PG17), so one 200-row transcript page cost O(all runs).
--
-- The policies now call one definer helper per row. The helper resolves
-- run -> session with primary-key lookups and then calls the unchanged
-- internal.can_access_factory from a PL/pgSQL simple expression, whose
-- executor state (and therefore the SQL function's cached plan) is reused for
-- the rest of the transaction. Access semantics are unchanged:
--   * internal.can_access_agent_run(run) is exactly
--     exists(run r where r.id = run and internal.can_access_session(r.session_id)),
--     with internal.can_access_session's session step
--     (execution_purpose = 'production', then can_access_factory(session.workspace_id,
--     session.factory_id)) written out in place.
--   * internal.can_read_agent_run_events(run, workspace) additionally reproduces
--     the former NOT EXISTS over agent_run_transcript_expirations. That subquery
--     ran under the expirations table's own RLS policy, which only exposes an
--     expiry whose workspace matches its run's workspace (its can_access_session
--     conjunct is already implied by the access check), so the helper requires
--     expiry.workspace_id = run.workspace_id as well.
--
-- internal.can_access_session and internal.can_access_factory are not changed.

-- Replacing a policy takes an ACCESS EXCLUSIVE lock on a table the worker
-- appends to continuously. Fail fast and retry instead of queueing event
-- appends and transcript reads behind a long wait for that lock.
set local lock_timeout = '5s';

create or replace function internal.can_access_agent_run(target_run_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  run_workspace_id uuid;
  run_factory_id uuid;
begin
  select session.workspace_id, session.factory_id
    into run_workspace_id, run_factory_id
  from public.agent_runs run
  join public.sessions session on session.id = run.session_id
  where run.id = target_run_id
    and session.execution_purpose = 'production';

  if not found then
    return false;
  end if;

  -- Keep this a bare expression: PL/pgSQL evaluates it as a simple expression,
  -- so the SQL helper's plan is cached across rows instead of re-planned.
  return internal.can_access_factory(run_workspace_id, run_factory_id);
end;
$$;

comment on function internal.can_access_agent_run(uuid) is
  'RLS helper: true when the caller may read the run, identical to '
  'exists(agent_runs r where r.id = target_run_id and internal.can_access_session(r.session_id)). '
  'Constant cost per call; used by run transcript policies.';

revoke all on function internal.can_access_agent_run(uuid) from public, anon, authenticated, service_role;
grant execute on function internal.can_access_agent_run(uuid) to authenticated;

create or replace function internal.can_read_agent_run_events(target_run_id uuid, target_workspace_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from public.agent_run_transcript_expirations expiry
    join public.agent_runs run
      on run.id = expiry.run_id and run.workspace_id = expiry.workspace_id
    where expiry.run_id = target_run_id
      and expiry.workspace_id = target_workspace_id
  ) then
    return false;
  end if;

  return internal.can_access_agent_run(target_run_id);
end;
$$;

comment on function internal.can_read_agent_run_events(uuid, uuid) is
  'RLS helper for agent_run_events: run access (internal.can_access_agent_run) and no visible '
  'transcript expiration for the event''s run and workspace.';

revoke all on function internal.can_read_agent_run_events(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function internal.can_read_agent_run_events(uuid, uuid) to authenticated;

-- Replace both policies in this transaction; readers never observe the table
-- without a select policy because DROP/CREATE POLICY hold an ACCESS EXCLUSIVE
-- lock until commit.
drop policy if exists agent_run_events_select_membership on public.agent_run_events;
create policy agent_run_events_select_membership on public.agent_run_events
  for select to authenticated
  using (internal.can_read_agent_run_events(agent_run_id, workspace_id));

drop policy if exists agent_run_messages_select_membership on public.agent_run_messages;
create policy agent_run_messages_select_membership on public.agent_run_messages
  for select to authenticated
  using (internal.can_access_agent_run(agent_run_id));
