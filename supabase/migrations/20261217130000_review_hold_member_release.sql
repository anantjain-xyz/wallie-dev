-- "Open for review now": a person who may approve the held stage can end an
-- active review-ready hold early. The hold closes as `released_by_member`,
-- distinct from every automatic outcome, and the member is recorded in an
-- append-only audit row. Authorization is the approval rule, enforced here;
-- the route's own check only shapes the error message.

alter table public.session_pr_sync
  drop constraint session_pr_sync_review_hold_shape,
  add constraint session_pr_sync_review_hold_shape check (
    (review_hold_started_at is null) = (review_hold_artifact_id is null)
    and (review_hold_started_at is null) = (review_hold_deadline_at is null)
    and (review_hold_released_at is null) = (review_hold_outcome is null)
    and (review_hold_released_at is null or review_hold_started_at is not null)
    and (review_hold_outcome is null
      or review_hold_outcome in ('review_ready','not_waiting','timed_out','fail_open','canceled',
        'repair_started','repair_skipped','released_by_member'))
    and jsonb_typeof(review_hold_blockers) = 'array'
    and pg_column_size(review_hold_blockers) <= 16384
    and (review_hold_started_at is null or review_hold_released_at is not null
      or review_hold_artifact_id is not distinct from pending_review_artifact_id)
  );

create table public.session_review_hold_releases (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  session_id uuid not null references public.sessions(id) on delete cascade,
  artifact_id uuid not null references public.session_artifacts(id) on delete cascade,
  member_id uuid not null references public.workspace_members(id) on delete restrict,
  hold_started_at timestamptz not null,
  released_at timestamptz not null default clock_timestamp(),
  -- One hold per artifact gate; it can be released early at most once.
  unique (session_id, artifact_id, hold_started_at)
);
create index session_review_hold_releases_session_idx
  on public.session_review_hold_releases(session_id, released_at desc);
create index session_review_hold_releases_member_idx
  on public.session_review_hold_releases(member_id);
alter table public.session_review_hold_releases enable row level security;
create policy session_review_hold_releases_read on public.session_review_hold_releases
  for select to authenticated using (workspace_id in (select internal.current_user_workspace_ids()));
revoke all on table public.session_review_hold_releases from public, anon, authenticated, service_role;
grant select on table public.session_review_hold_releases to authenticated, service_role;

-- Releases are append-only audit history; nothing updates them.
create function internal.guard_session_review_hold_release()
returns trigger language plpgsql set search_path='' as $$
begin
  raise exception 'Review hold releases are immutable.' using errcode='23514';
end;
$$;
create trigger session_review_hold_releases_immutable
  before update on public.session_review_hold_releases
  for each row execute function internal.guard_session_review_hold_release();

-- Outcomes: released | not_held | forbidden.
--   released   the hold closed as `released_by_member` and the gate promoted
--   not_held   no active hold for exactly this artifact (already released,
--              repairing, canceled, archived, superseded)
--   forbidden  the member may not approve the held stage
create function public.release_session_review_hold(
  p_session_id uuid,p_workspace_id uuid,p_artifact_id uuid,p_member_id uuid
) returns text language plpgsql security definer set search_path='' as $$
declare v_owner public.sessions; v_sync public.session_pr_sync; v_stage public.pipeline_stages;
  v_member public.workspace_members; v_factory_id uuid;
begin
  perform internal.assert_checkpoint_publication_service();
  if p_session_id is null or p_workspace_id is null or p_artifact_id is null or p_member_id is null then
    raise exception 'Invalid review hold release.' using errcode='22023';
  end if;
  -- approve_session_stage's access fences, in its order and before the
  -- session lock: a production session, an active human member, a workspace
  -- not being deleted, and a live grant on the session's factory.
  select s.factory_id into v_factory_id from public.sessions s
  where s.id=p_session_id and s.workspace_id=p_workspace_id and s.execution_purpose='production';
  if not found then return 'not_held'; end if;
  if not exists (select 1 from public.workspace_members wm
    where wm.workspace_id=p_workspace_id and wm.id=p_member_id and wm.kind='human' and wm.is_active) then
    return 'forbidden';
  end if;
  begin
    perform internal.assert_session_mutation_human_access(p_workspace_id,v_factory_id,p_member_id);
  exception
    when sqlstate '42501' then return 'forbidden';
    when sqlstate 'PT404' then return 'not_held';
  end;
  -- Same session -> sync order as the hold reconciler and the repair start.
  select * into v_owner from public.sessions s
  where s.id=p_session_id and s.workspace_id=p_workspace_id for no key update;
  if not found then return 'not_held'; end if;
  select * into v_sync from public.session_pr_sync ps where ps.session_id=p_session_id for update;
  if not found or v_sync.review_hold_started_at is null or v_sync.review_hold_released_at is not null
    or v_sync.review_hold_artifact_id is distinct from p_artifact_id
    or v_sync.pending_review_artifact_id is distinct from p_artifact_id
    or v_owner.phase_status <> 'in_progress' or v_owner.archived_at is not null
    or v_owner.current_artifact_id is distinct from p_artifact_id then
    return 'not_held';
  end if;

  -- The approval rule for the held stage, exactly as approve_session_stage.
  select st.* into v_stage from internal.session_execution_stages(v_owner) st
  where st.id = v_owner.current_stage_id;
  if not found or not exists (
    select 1 from public.session_selected_stages selection
    where selection.session_id = v_owner.id and selection.workspace_id = v_owner.workspace_id
      and selection.stage_id = v_stage.id
  ) then return 'forbidden'; end if;
  select wm.* into v_member from public.workspace_members wm
  where wm.id = p_member_id and wm.workspace_id = p_workspace_id and wm.is_active and wm.kind = 'human';
  if not found then return 'forbidden'; end if;
  if coalesce(v_stage.anyone_can_approve, false) then
    null;
  elsif coalesce(array_length(v_stage.approver_member_ids, 1), 0) > 0 then
    if not (v_member.id = any(v_stage.approver_member_ids)) then return 'forbidden'; end if;
  elsif v_member.role not in ('owner', 'admin') then
    return 'forbidden';
  end if;

  insert into public.session_review_hold_releases(workspace_id,session_id,artifact_id,member_id,hold_started_at)
  values (v_owner.workspace_id,v_owner.id,p_artifact_id,v_member.id,v_sync.review_hold_started_at);
  update public.session_pr_sync ps set review_hold_released_at=clock_timestamp(),
    review_hold_outcome='released_by_member',updated_at=clock_timestamp()
  where ps.session_id=p_session_id;
  perform internal.promote_session_pending_review_now(p_session_id);
  return 'released';
end;
$$;
revoke all on function public.release_session_review_hold(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.release_session_review_hold(uuid,uuid,uuid,uuid) to service_role;
