-- Migration: session_sidebar_pins
--
-- The desktop sidebar lists every unarchived session the viewer can open,
-- with the viewer's own pins above the rest (Pinned, then Recents).
--
-- 1. `public.session_pins`: one row per (member, session) the member pinned.
--    Pins are personal: members read only their own rows, and nobody writes
--    the table directly; `set_session_pin` is the only writer. A pin is kept
--    when its session is archived (the list hides archived sessions), so an
--    unarchive or Undo brings it back without another write. Deleting the
--    session, the member or the workspace deletes its pins.
-- 2. `public.set_session_pin(p_session_id, p_pinned)`: pins or unpins a
--    production session for the caller's active human member in its
--    workspace. A session the caller cannot open (missing, benchmark, or a
--    factory they cannot access) is P0002, the same as a missing one, so the
--    answer does not reveal that it exists. Idempotent: pinning twice keeps
--    the first pinned_at; unpinning a session that is not pinned is a no-op.
--    A member keeps at most 50 live pins per workspace (pins on unarchived
--    production sessions they can open): a new pin past that is PT409.
-- 3. `public.list_sidebar_sessions(p_workspace_id, p_limit, p_cursor_*)`:
--    {pinned, recent, hasMore}. Security invoker: the sessions and pins RLS
--    policies decide what the caller sees, so benchmark sessions and
--    factories the caller cannot access never appear. `pinned` is every one
--    of the caller's unarchived pinned sessions, newest pin first. It has no
--    limit of its own: `recent` leaves out every pinned session, so a pin
--    missing from `pinned` would be in neither section and could not be
--    unpinned. The pin cap keeps it short; an unarchive or two concurrent
--    pins can take it a little past 50, and those all show;
--    `recent` is one page of the other unarchived sessions by
--    (updated_at desc, id desc), continuing after the cursor when one is
--    given. The page reads sessions_workspace_active_updated_at_id_desc_idx.

set lock_timeout = '5s';

create table public.session_pins (
  member_id uuid not null references public.workspace_members(id) on delete cascade,
  session_id uuid not null references public.sessions(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  pinned_at timestamptz not null default now(),
  primary key (member_id, session_id)
);

comment on table public.session_pins is
  'Sessions a member pinned to the top of their sidebar. Personal: RLS shows members only their own pins; written only by public.set_session_pin.';

create index session_pins_session_idx on public.session_pins (session_id);
create index session_pins_workspace_member_idx
  on public.session_pins (workspace_id, member_id, pinned_at desc);

alter table public.session_pins enable row level security;

revoke all on table public.session_pins from public, anon, authenticated, service_role;
grant select on table public.session_pins to authenticated;
grant select, insert, update, delete on table public.session_pins to service_role;

-- A member reads a pin only while it is theirs and they can still open its
-- session (internal.can_access_session: production, factory access).
create policy session_pins_owner_read on public.session_pins
  for select to authenticated using (
    internal.can_access_session(session_id)
    and exists (
      select 1
      from public.workspace_members member
      where member.id = session_pins.member_id
        and member.workspace_id = session_pins.workspace_id
        and member.user_id = (select auth.uid())
        and member.kind = 'human'
        and member.is_active
    )
  );

create function public.set_session_pin(p_session_id uuid, p_pinned boolean) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_workspace_id uuid;
  v_factory_id uuid;
  v_member_id uuid;
  v_pinned_at timestamptz;
  v_live_pins integer;
begin
  if p_pinned is null then
    raise exception 'Choose whether to pin the session.' using errcode = '22023';
  end if;
  if auth.uid() is null or p_session_id is null then
    raise exception 'Session not found.' using errcode = 'P0002';
  end if;

  select session.workspace_id, session.factory_id
    into v_workspace_id, v_factory_id
  from public.sessions session
  where session.id = p_session_id
    and session.execution_purpose = 'production';
  if not found or not internal.can_access_factory(v_workspace_id, v_factory_id) then
    raise exception 'Session not found.' using errcode = 'P0002';
  end if;

  select member.id into v_member_id
  from public.workspace_members member
  where member.workspace_id = v_workspace_id
    and member.user_id = auth.uid()
    and member.kind = 'human'
    and member.is_active;
  if not found then
    raise exception 'Session not found.' using errcode = 'P0002';
  end if;

  if p_pinned then
    if not exists (
      select 1 from public.session_pins pin
      where pin.member_id = v_member_id and pin.session_id = p_session_id
    ) then
      select count(*) into v_live_pins
      from public.session_pins pin
      join public.sessions session on session.id = pin.session_id
      where pin.member_id = v_member_id
        and pin.workspace_id = v_workspace_id
        and session.archived_at is null
        and session.execution_purpose = 'production'
        and internal.can_access_factory(session.workspace_id, session.factory_id);
      if v_live_pins >= 50 then
        raise exception 'You can pin up to 50 sessions. Unpin one first.' using errcode = 'PT409';
      end if;
    end if;
    insert into public.session_pins (member_id, session_id, workspace_id)
    values (v_member_id, p_session_id, v_workspace_id)
    on conflict (member_id, session_id) do nothing;
    select pin.pinned_at into strict v_pinned_at
    from public.session_pins pin
    where pin.member_id = v_member_id and pin.session_id = p_session_id;
  else
    delete from public.session_pins pin
    where pin.member_id = v_member_id and pin.session_id = p_session_id;
  end if;

  return jsonb_build_object('sessionId', p_session_id, 'pinnedAt', v_pinned_at);
end;
$$;

revoke all on function public.set_session_pin(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_session_pin(uuid, boolean) to authenticated;

create function public.list_sidebar_sessions(
  p_workspace_id uuid,
  p_limit integer default 30,
  p_cursor_updated_at timestamptz default null,
  p_cursor_id uuid default null
) returns jsonb
    language plpgsql stable security invoker
    set search_path to ''
    as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_member_id uuid;
  v_pinned jsonb := '[]'::jsonb;
  v_recent jsonb;
  v_has_more boolean;
begin
  if (p_cursor_updated_at is null) <> (p_cursor_id is null) then
    raise exception 'A cursor needs both updated_at and id.' using errcode = '22023';
  end if;
  if auth.uid() is null or p_workspace_id is null then
    return jsonb_build_object('pinned', '[]'::jsonb, 'recent', '[]'::jsonb, 'hasMore', false);
  end if;

  select member.id into v_member_id
  from public.workspace_members member
  where member.workspace_id = p_workspace_id
    and member.user_id = auth.uid()
    and member.kind = 'human'
    and member.is_active;
  if not found then
    return jsonb_build_object('pinned', '[]'::jsonb, 'recent', '[]'::jsonb, 'hasMore', false);
  end if;

  select coalesce(jsonb_agg(pinned.item order by pinned.pinned_at desc, pinned.id desc), '[]'::jsonb)
    into v_pinned
  from (
    select session.id, pin.pinned_at,
      jsonb_build_object(
        'id', session.id, 'number', session.number, 'title', session.title,
        'factoryId', session.factory_id, 'phaseStatus', session.phase_status,
        'updatedAt', session.updated_at, 'pinnedAt', pin.pinned_at
      ) as item
    from public.session_pins pin
    join public.sessions session on session.id = pin.session_id
    where pin.workspace_id = p_workspace_id
      and pin.member_id = v_member_id
      and session.workspace_id = p_workspace_id
      and session.archived_at is null
      and session.execution_purpose = 'production'
  ) pinned;

  with page as (
    select session.id, session.updated_at,
      jsonb_build_object(
        'id', session.id, 'number', session.number, 'title', session.title,
        'factoryId', session.factory_id, 'phaseStatus', session.phase_status,
        'updatedAt', session.updated_at, 'pinnedAt', null
      ) as item
    from public.sessions session
    where session.workspace_id = p_workspace_id
      and session.archived_at is null
      and session.execution_purpose = 'production'
      and (
        p_cursor_updated_at is null
        or (session.updated_at, session.id) < (p_cursor_updated_at, p_cursor_id)
      )
      and not exists (
        select 1 from public.session_pins pin
        where pin.member_id = v_member_id and pin.session_id = session.id
      )
    order by session.updated_at desc, session.id desc
    limit v_limit + 1
  ), numbered as (
    select page.*, row_number() over (order by page.updated_at desc, page.id desc) as position
    from page
  )
  select
    coalesce(jsonb_agg(numbered.item order by numbered.position)
      filter (where numbered.position <= v_limit), '[]'::jsonb),
    count(*) > v_limit
    into v_recent, v_has_more
  from numbered;

  return jsonb_build_object('pinned', v_pinned, 'recent', v_recent, 'hasMore', v_has_more);
end;
$$;

revoke all on function public.list_sidebar_sessions(uuid, integer, timestamptz, uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_sidebar_sessions(uuid, integer, timestamptz, uuid) to authenticated;
