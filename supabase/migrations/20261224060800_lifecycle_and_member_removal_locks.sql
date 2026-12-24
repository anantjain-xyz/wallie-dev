-- Migration: lifecycle_and_member_removal_locks
--
-- Two commands could deadlock with ordinary concurrent work.
--
-- * `control_factory_workflow_lifecycle_for_user` locked the factory for update
--   and then waited for member sessions. A checkpoint adoption that held one of
--   them could not insert its outcome rows, which reference the factory.
-- * `internal.remove_workspace_member` locked the pipelines and then waited for
--   the member, while that member's session creation waited for a pipeline.
--
-- Both functions keep their signatures, results and errors.

set lock_timeout = '5s';

create or replace function public.control_factory_workflow_lifecycle_for_user(p_root_session_id uuid, p_workspace_id uuid, p_factory_id uuid, p_actor_user_id uuid, p_expected_generation bigint, p_request_id uuid, p_action text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor public.workspace_members;
begin
  perform internal.assert_checkpoint_publication_service();

  -- These are the checks, lock order and errors of internal.assert_factory_manager
  -- with a shared factory lock. A worker that publishes a member session holds
  -- that session and then inserts outcome rows that reference the factory. An
  -- update lock on the factory would block it while this command waits for the
  -- session. A shared lock still conflicts with revocation and archival.
  perform 1 from public.workspaces workspace
  where workspace.id = p_workspace_id and workspace.deletion_requested_at is null
  for share;
  if not found then
    raise exception 'Factory workspace is unavailable.' using errcode = 'P0002';
  end if;
  select member.* into actor from public.workspace_members member
  where (member.workspace_id, member.user_id) = (p_workspace_id, p_actor_user_id)
    and member.kind = 'human' and member.is_active
  for share;
  if not found then
    raise exception 'Active workspace member required.' using errcode = '42501';
  end if;
  perform 1 from public.factories factory
  where (factory.workspace_id, factory.id) = (p_workspace_id, p_factory_id)
  for share;
  if not found then
    raise exception 'Factory is unavailable.' using errcode = 'P0002';
  end if;
  -- Read the grant after the lock, so a revocation that won it is visible.
  if actor.role not in ('owner', 'admin') and not exists (
    select 1 from public.factory_members membership
    where (membership.workspace_id, membership.factory_id, membership.member_id) =
      (p_workspace_id, p_factory_id, actor.id)
      and membership.role = 'manager' and membership.revoked_at is null
  ) then
    raise exception 'Factory manager access is required.' using errcode = '42501';
  end if;

  return public.control_factory_workflow_lifecycle(
    p_root_session_id, p_workspace_id, p_factory_id, p_expected_generation, p_request_id, p_action
  );
end;
$function$;

create or replace function internal.remove_workspace_member(target_member_id uuid, expected_workspace_id uuid)
 RETURNS TABLE(id uuid, full_name text, email text, role member_role)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  removed_id uuid;
  removed_full_name text;
  removed_email text;
  removed_role public.member_role;
begin
  -- Removal needs the pipelines, the member and the member's factories. Session
  -- creation and factory settings hold a member or factory lock while they wait
  -- for a pipeline, so waiting here with the pipelines locked would deadlock.
  -- Take the whole set without waiting past the pipelines. The rolled-back block
  -- releases every lock of a failed try and lets the other transaction finish.
  for attempt in 1..20 loop
    begin
      perform pipeline.id from public.pipelines pipeline
      where pipeline.workspace_id = expected_workspace_id
      order by pipeline.id
      for update;
      perform 1 from public.workspace_members wm
      where wm.id = target_member_id and wm.workspace_id = expected_workspace_id
      for no key update nowait;
      -- The suspension audit trigger locks the same factories.
      perform 1 from public.factories factory
      where factory.workspace_id = expected_workspace_id
        and (factory.is_default or exists (
          select 1 from public.factory_members membership
          where membership.workspace_id = expected_workspace_id
            and membership.factory_id = factory.id
            and membership.member_id = target_member_id
            and membership.revoked_at is null
        ))
      order by factory.id
      for update nowait;
      exit;
    exception when lock_not_available then
      perform pg_catalog.pg_sleep(0.05);
    end;
  end loop;

  -- Serialize pruning with pipeline rewrites before changing membership. An
  -- editor that read an earlier member list must revalidate after this lock.
  -- After a second of lock contention this waits like any other writer.
  perform pipeline.id from public.pipelines pipeline
  where pipeline.workspace_id = expected_workspace_id
  order by pipeline.id
  for update;

  update public.workspace_members wm
  set is_active = false
  where wm.id = target_member_id
    and wm.workspace_id = expected_workspace_id
    and wm.kind = 'human'
    and wm.is_active = true
    and wm.role <> 'owner'
  returning wm.id, wm.full_name, wm.email, wm.role
  into removed_id, removed_full_name, removed_email, removed_role;

  if removed_id is null then
    return;
  end if;

  update public.pipeline_stages ps
  set approver_member_ids = array_remove(ps.approver_member_ids, target_member_id)
  where ps.workspace_id = expected_workspace_id
    and target_member_id = any(ps.approver_member_ids);

  return query
    select removed_id, removed_full_name, removed_email, removed_role;
end;
$function$;
