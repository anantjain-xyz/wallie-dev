-- Every active human member has their default bot from joining, not from the
-- first visit to the Wallie tab (migration bots_for_new_members,
-- docs/architecture/bots.md). Joining goes through the real workspace creation
-- and invitation RPCs, and nothing here calls ensure_my_bot before the notices.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('b0760000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
\ir fixtures/bot_login.psql
-- Invites user n to the workspace and accepts as them; returns the member id.
create function pg_temp.join_workspace(n integer, target uuid, token text) returns uuid language plpgsql as $$
declare answer jsonb;
begin
  insert into public.workspace_invitations(workspace_id, email, token_hash, expires_at)
  values (target, 'bot-join-' || n || '@example.test', token, now() + interval '1 day');
  perform pg_temp.as_service();
  set local role service_role;
  answer := public.accept_workspace_invitation(token, pg_temp.id(n), 'bot-join-' || n || '@example.test', 'Joiner ' || n);
  reset role;
  return (answer->'member'->>'id')::uuid;
end;
$$;
-- A member's bots as "name:default:status", oldest first.
create function pg_temp.bots_of(member uuid) returns text[] language sql as $$
  select coalesce(array_agg(bot.name || ':' || bot.is_default || ':' || bot.status order by bot.created_at), '{}')
  from public.bots bot where bot.owner_member_id = member
$$;

insert into auth.users(id, email)
select pg_temp.id(n), 'bot-join-' || n || '@example.test' from generate_series(1, 4) n;

-- ===========================================================================
-- Joining
-- ===========================================================================
select pg_temp.as_service();
set local role service_role;
create temp table w as
select id from public.create_workspace(pg_temp.id(1), 'Bot join', 'bot-join', 'bot-join-1@example.test', 'Owner One');
reset role;
grant select on w to authenticated;
create temp table joined as
select n, pg_temp.join_workspace(n, w.id, 'bot-join-token-' || n) as member_id from w, generate_series(2, 3) n;

select is((select pg_temp.bots_of(member.id) from public.workspace_members member, w
    where member.workspace_id = w.id and member.user_id = pg_temp.id(1)),
  array['Wallie:true:active'], 'the member who creates a workspace has their default bot');
select is(pg_temp.bots_of(member_id), array['Wallie:true:active'], 'an invited member has their default bot from accepting')
from joined where n = 2;
select is((select count(*)::integer from public.bots bot join public.workspace_members member on member.id = bot.owner_member_id, w
    where member.workspace_id = w.id and member.kind = 'system'),
  0, 'the system member has no bot');

-- ===========================================================================
-- The first notice reaches a member who never opened Wallie
-- ===========================================================================
create temp table factory as select f.id from public.factories f, w where f.workspace_id = w.id and f.is_default;
select pg_temp.as_service();
insert into public.pipelines(id, workspace_id, factory_id, name)
select pg_temp.id(201), w.id, factory.id, 'Join pipeline' from w, factory;
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, anyone_can_approve)
select pg_temp.id(211), w.id, pg_temp.id(201), 1, 'plan', 'Plan', true from w;
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id,
  creator_member_id)
select pg_temp.id(301), w.id, factory.id, 1, 'First', 'p', pg_temp.id(201), pg_temp.id(211), joined.member_id
from w, factory, joined where joined.n = 2;
insert into public.session_selected_stages(session_id, workspace_id, stage_id)
select pg_temp.id(301), w.id, pg_temp.id(211) from w on conflict do nothing;
insert into public.session_artifacts(id, workspace_id, session_id, stage_id, stage_slug, version, artifact_json)
select pg_temp.id(401), w.id, pg_temp.id(301), pg_temp.id(211), 'plan', 1, to_jsonb('Artifact'::text) from w;
delete from internal.bot_session_events;
update public.sessions set phase_status = 'awaiting_review', current_artifact_id = pg_temp.id(401),
  current_artifact_version = 1
where id = pg_temp.id(301);
set local role service_role;
select is(public.drain_bot_session_events(100)->>'failed', '0', 'the review event is delivered');
reset role;
select pg_temp.login(2);
set local role authenticated;
select is((select array_agg(listed.name || ':' || listed.unread) from w, public.list_my_bots(w.id) listed),
  array['Wallie:1'], 'the invited member has an unread notice for the stage waiting for their review');
reset role;

-- ===========================================================================
-- Removal and return
-- ===========================================================================
create temp table first_bot as select bot.id from public.bots bot join joined on joined.member_id = bot.owner_member_id
where joined.n = 3;
update public.workspace_members set is_active = false where id = (select member_id from joined where n = 3);
select is(pg_temp.join_workspace(3, w.id, 'bot-join-token-3b'), (select member_id from joined where n = 3),
  'fixture: a removed member who is invited again keeps their membership row') from w;
select is((select array_agg(bot.id) from public.bots bot join joined on joined.member_id = bot.owner_member_id
    where joined.n = 3),
  (select array_agg(id) from first_bot), 'and keeps the bot they had');

insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active)
select pg_temp.id(504), w.id, pg_temp.id(4), 'human', 'member', false from w;
select is(pg_temp.bots_of(pg_temp.id(504)), '{}', 'an inactive member gets no bot');
select lives_ok($$select pg_temp.join_workspace(4, w.id, 'bot-join-token-4') from w$$,
  'fixture: a member without a bot is invited back');
select is(pg_temp.bots_of(pg_temp.id(504)), array['Wallie:true:active'], 'and gets their default bot on return');

-- ===========================================================================
-- A workspace being deleted
-- ===========================================================================
insert into public.workspaces(id, slug, name, deletion_requested_at)
values (pg_temp.id(102), 'bot-join-deleting', 'Bot join deleting', now());
select lives_ok($$insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  ('b0760000-0000-4000-8000-000000000505', 'b0760000-0000-4000-8000-000000000102',
    'b0760000-0000-4000-8000-000000000004', 'human', 'owner')$$,
  'a membership can still be written while the workspace is being deleted');
select is(pg_temp.bots_of(pg_temp.id(505)), '{}', 'without starting a bot there');

select ok(not has_function_privilege(role, 'internal.create_default_bot_for_member()', 'EXECUTE'),
  role || ' cannot call the trigger function')
from unnest(array['authenticated', 'anon', 'service_role']) role;

select * from finish();
rollback;
