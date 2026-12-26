-- Migration: resolve_factory_access_once_per_statement
--
-- The SELECT policies on sessions and agent_runs called an access helper with
-- the row's own ids, so every statement authorized every row it scanned: one
-- usage report over 60,000 runs made 60,000 helper calls. The answer depends
-- only on the few factories the caller can see, so both policies now compare
-- the row with that set, which Postgres resolves once per statement.
--
-- Visible rows do not change.
--
-- Both policy changes need an exclusive lock, held until commit. While one waits
-- for running queries, new reads of that table wait too, and once sessions is
-- locked its reads also wait for agent_runs. Apply this at a quiet time. Sessions
-- goes first because the session RPCs lock a session before its runs; the
-- reverse order could deadlock with them.

set lock_timeout = '5s';

create function internal.current_user_factory_ids() returns uuid[]
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.role() = 'service_role' then
    return array(select factory.id from public.factories factory);
  end if;

  -- Realtime runs this once per subscriber and change, so keep it cheap:
  -- (select auth.uid()) parses the claims once, a bare auth.uid() once per row.
  return array(
    -- Owners and admins: every factory of the workspace.
    select factory.id
    from public.workspace_members workspace_member
    join public.workspaces workspace on workspace.id = workspace_member.workspace_id
    join public.factories factory on factory.workspace_id = workspace.id
    where workspace_member.user_id = (select auth.uid())
      and workspace_member.kind = 'human'
      and workspace_member.is_active
      and workspace_member.role in ('owner', 'admin')
      and workspace.deletion_requested_at is null
    union
    -- Everyone else: factories with a live grant.
    select member.factory_id
    from public.workspace_members workspace_member
    join public.factory_members member on member.member_id = workspace_member.id
    join public.workspaces workspace on workspace.id = member.workspace_id
    where workspace_member.user_id = (select auth.uid())
      and workspace_member.kind = 'human'
      and workspace_member.is_active
      and member.revoked_at is null
      and workspace.deletion_requested_at is null
  );
end;
$$;

comment on function internal.current_user_factory_ids() is
  'RLS helper: the ids of every factory for which internal.can_access_factory is true for the caller. Call it as "= any ((select internal.current_user_factory_ids())::uuid[])" so it runs once per statement. Keep its rules identical to internal.can_access_factory.';

revoke all on function internal.current_user_factory_ids() from public;
grant execute on function internal.current_user_factory_ids() to authenticated, service_role;

-- factory_id alone identifies the workspace: (workspace_id, factory_id) is a
-- foreign key to factories, and factories.id is its primary key.
alter policy sessions_select_membership on public.sessions using (
  execution_purpose = 'production'
  and factory_id = any ((select internal.current_user_factory_ids())::uuid[])
);

-- Keep the scalar subquery: it stays a primary-key probe per run. As EXISTS or
-- IN, the planner may hash every tenant's sessions instead.
alter policy agent_runs_select_membership on public.agent_runs using (
  (
    select session.factory_id
    from public.sessions session
    where session.id = agent_runs.session_id
      and session.execution_purpose = 'production'
  ) = any ((select internal.current_user_factory_ids())::uuid[])
);
