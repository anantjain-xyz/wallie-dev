-- Migration: bots_for_new_members
--
-- A member's default bot ("Wallie") was only created when they first opened
-- the Wallie tab (`ensure_my_bot`) or added another bot (`create_bot`).
-- Session-event notices go to existing default bots, so a member who joined by
-- invitation and had not opened that tab got no notice or unread badge for a
-- stage waiting for their review or for a failed run of their session.
--
-- The default bot is now created with the membership: when an active human
-- member is added, or an inactive one without a bot comes back. The insert at
-- the end gives a bot to every current member who has none. `ensure_my_bot`
-- and `create_bot` are unchanged and find the existing row.

set lock_timeout = '5s';

-- SECURITY DEFINER: no API role may insert bots, and the service role can add
-- members.
create function internal.create_default_bot_for_member() returns trigger
    language plpgsql security definer
    set search_path to ''
    as $$
begin
  if new.kind <> 'human' or not new.is_active then return null; end if;
  if exists (
    select 1 from public.bots bot
    where (bot.workspace_id, bot.owner_member_id) = (new.workspace_id, new.id) and bot.is_default
  ) then
    return null;
  end if;
  -- A workspace being deleted takes no new bots (bots_workspace_admission).
  -- That must not fail the membership change. SHARE conflicts with the
  -- deletion request, so the workspace cannot start deleting in between.
  perform 1 from public.workspaces workspace
  where workspace.id = new.workspace_id and workspace.deletion_requested_at is null for share;
  if not found then return null; end if;

  insert into public.bots (workspace_id, owner_member_id, is_default)
  values (new.workspace_id, new.id, true)
  on conflict (workspace_id, owner_member_id) where is_default do nothing;
  return null;
end;
$$;

comment on function internal.create_default_bot_for_member() is
  'Trigger: gives an active human member their default bot when they join or come back, so session-event notices reach them before they open the Wallie tab.';

revoke all on function internal.create_default_bot_for_member() from public, anon, authenticated, service_role;

create trigger workspace_members_create_default_bot after insert or update of is_active on public.workspace_members
  for each row execute function internal.create_default_bot_for_member();

comment on table public.bots is
  'Persistent bots. Private to owner_member_id: only that active human member can read the bot, its messages and its turns. The default bot is created with the membership (internal.create_default_bot_for_member); every other write goes through ensure_my_bot and the bot RPCs.';

-- Current members. The trigger above blocks membership writes until this
-- commits, so nobody can join in between. Locking the workspaces keeps one
-- that starts deleting now from failing the insert.
with open_workspaces as materialized (
  select workspace.id from public.workspaces workspace
  where workspace.deletion_requested_at is null
  order by workspace.id
  for share
)
insert into public.bots (workspace_id, owner_member_id, is_default)
select member.workspace_id, member.id, true
from public.workspace_members member
join open_workspaces on open_workspaces.id = member.workspace_id
where member.kind = 'human' and member.is_active
  and not exists (
    select 1 from public.bots bot
    where (bot.workspace_id, bot.owner_member_id) = (member.workspace_id, member.id) and bot.is_default
  )
on conflict (workspace_id, owner_member_id) where is_default do nothing;
