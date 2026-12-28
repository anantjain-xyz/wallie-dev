begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(16);
set local request.jwt.claim.role = 'service_role';

create function pg_temp.own_id(slot integer) returns uuid language sql immutable as $$
  select ('67640000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

insert into auth.users(id, email) values
  (pg_temp.own_id(1), 'own-slack-owner@example.test'),
  (pg_temp.own_id(2), 'own-slack-member@example.test'),
  (pg_temp.own_id(3), 'own-slack-outsider@example.test');
insert into public.workspaces(id, slug, name) values
  (pg_temp.own_id(11), 'own-slack-fixture', 'Own Slack links'),
  (pg_temp.own_id(12), 'own-slack-outside', 'Outside workspace');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.own_id(21), pg_temp.own_id(11), pg_temp.own_id(1), 'human', 'owner'),
  (pg_temp.own_id(22), pg_temp.own_id(11), pg_temp.own_id(2), 'human', 'member'),
  (pg_temp.own_id(23), pg_temp.own_id(12), pg_temp.own_id(3), 'human', 'owner');

create temp table own_factory as
select id from public.factories where workspace_id = pg_temp.own_id(11) and is_default;
create temp table own_install as
select configured.* from own_factory cross join lateral public.configure_slack_connector_installation(
  pg_temp.own_id(11), own_factory.id, pg_temp.own_id(1), 'T67640001', 'North Slack', 'A67640001',
  'U67640001', 0, 'v2.AAAAAAAAAAAAAAAA.QQ.AAAAAAAAAAAAAAAAAAAAAA', array['chat:write']) configured;
create temp table own_link as
select person.name, public.link_connector_actor(pg_temp.own_id(11), own_factory.id, person.user_id,
  own_install.installation_id, 1, 'slack', 'T67640001', person.slack_id, 'human') as id
from own_factory cross join own_install
cross join (values ('owner', pg_temp.own_id(1), 'U67640011'), ('member', pg_temp.own_id(2), 'U67640012'))
  person(name, user_id, slack_id);
grant select on own_link, own_factory, own_install to authenticated, service_role;

-- The member loses their only factory and keeps the link.
select public.revoke_factory_membership(pg_temp.own_id(11), id, pg_temp.own_id(1), pg_temp.own_id(22))
from own_factory;

create function pg_temp.act_as(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claim.sub', p_user::text, true),
    set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;

select ok(has_function_privilege('authenticated', 'public.list_own_slack_links(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.revoke_own_slack_link(uuid,uuid)', 'execute')
  and not has_function_privilege('anon', 'public.list_own_slack_links(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.revoke_own_slack_link(uuid,uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.revoke_connector_actor_link(uuid,uuid,uuid)', 'execute'),
  'signed-in people reach only their own Slack links');
select throws_ok($$select * from own_factory cross join lateral
    public.read_slack_connector_setup(pg_temp.own_id(11), own_factory.id, pg_temp.own_id(2))$$,
  '42501', null, 'the factory-scoped read refuses the member who lost the factory');

select pg_temp.act_as(pg_temp.own_id(2));
set local role authenticated;
select results_eq($$select * from public.list_own_slack_links(pg_temp.own_id(11))$$,
  $$select link.id, 'U67640012', installed.installation_id, 'T67640001', 'North Slack'
    from own_link link cross join own_install installed where link.name = 'member'$$,
  'a member with no factory sees their own link and nobody else’s');
select throws_ok($$select public.revoke_own_slack_link(pg_temp.own_id(11), id) from own_link where name = 'owner'$$,
  'P0002', null, 'a member cannot unlink another person');
select throws_ok($$select * from public.list_own_slack_links(pg_temp.own_id(12))$$,
  '42501', null, 'a member cannot read another workspace');
select throws_ok($$select public.revoke_own_slack_link(pg_temp.own_id(12), id) from own_link where name = 'member'$$,
  '42501', null, 'a link is not reachable through another workspace');

select pg_temp.act_as(pg_temp.own_id(3));
select throws_ok($$select public.revoke_own_slack_link(pg_temp.own_id(11), id) from own_link where name = 'member'$$,
  '42501', null, 'an outsider cannot unlink a member');
select throws_ok($$select public.revoke_own_slack_link(pg_temp.own_id(12), id) from own_link where name = 'member'$$,
  'P0002', null, 'an owner elsewhere cannot unlink a member of this workspace');

select pg_temp.act_as(pg_temp.own_id(1));
select throws_ok($$select public.revoke_own_slack_link(pg_temp.own_id(11), id) from own_link where name = 'member'$$,
  'P0002', null, 'a workspace owner cannot unlink someone else through the personal path');

reset role;
select public.disconnect_connector_installation(pg_temp.own_id(11), own_factory.id, pg_temp.own_id(1),
  own_install.installation_id, 1) from own_factory cross join own_install;
select pg_temp.act_as(pg_temp.own_id(2));
set local role authenticated;
select is((select count(*) from public.list_own_slack_links(pg_temp.own_id(11))), 1::bigint,
  'the link stays visible after the Slack workspace is disconnected');
select ok((select public.revoke_own_slack_link(pg_temp.own_id(11), id) from own_link where name = 'member'),
  'the member unlinks their own Slack account without a factory');
select is((select count(*) from public.list_own_slack_links(pg_temp.own_id(11))), 0::bigint,
  'the revoked link leaves the list');
select ok((select not public.revoke_own_slack_link(pg_temp.own_id(11), id) from own_link where name = 'member'),
  'unlinking twice changes nothing');
reset role;
select ok((select (link.revoked_at is not null) and link.revoked_by_member_id = pg_temp.own_id(22)
    from internal.connector_actor_links link join own_link using (id) where own_link.name = 'member')
  and (select link.revoked_at is null
    from internal.connector_actor_links link join own_link using (id) where own_link.name = 'owner'),
  'the revocation names the member and leaves the owner’s link active');

update public.workspace_members set is_active = false where id = pg_temp.own_id(22);
select pg_temp.act_as(pg_temp.own_id(2));
set local role authenticated;
select throws_ok($$select * from public.list_own_slack_links(pg_temp.own_id(11))$$,
  '42501', null, 'a removed member no longer reads links');
select throws_ok($$select public.revoke_own_slack_link(pg_temp.own_id(11), id) from own_link where name = 'member'$$,
  '42501', null, 'a removed member no longer changes links');

reset role;
select * from finish();
rollback;
