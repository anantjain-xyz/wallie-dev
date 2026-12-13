-- Two workspaces that each hold a LINEAR_API_KEY for one Linear organization:
-- the first configures the connector as before, a second workspace needs the
-- server's Linear admin proof, and each workspace keeps its own row and key.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.fixture_id(slot integer) returns uuid
language sql immutable as $$
  select ('4c132000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

insert into auth.users(id, email) values
  (pg_temp.fixture_id(1), 'shared-linear-a@example.test'),
  (pg_temp.fixture_id(2), 'shared-linear-b@example.test');
insert into public.workspaces(id, slug, name) values
  (pg_temp.fixture_id(11), 'shared-linear-a', 'Shared Linear A'),
  (pg_temp.fixture_id(12), 'shared-linear-b', 'Shared Linear B');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.fixture_id(21), pg_temp.fixture_id(11), pg_temp.fixture_id(1), 'human', 'owner'),
  (pg_temp.fixture_id(22), pg_temp.fixture_id(12), pg_temp.fixture_id(2), 'human', 'owner');

create temp table scope as
select case factory.workspace_id when pg_temp.fixture_id(11) then 'a' else 'b' end as label,
  factory.workspace_id, factory.id as factory_id,
  case factory.workspace_id when pg_temp.fixture_id(11) then pg_temp.fixture_id(1) else pg_temp.fixture_id(2) end as actor_id,
  case factory.workspace_id when pg_temp.fixture_id(11) then pg_temp.fixture_id(31) else pg_temp.fixture_id(32) end as secret_id
from public.factories factory
where factory.workspace_id in (pg_temp.fixture_id(11), pg_temp.fixture_id(12)) and factory.slug = 'default';
grant select on scope to service_role;
insert into public.workspace_secrets(id, workspace_id, key, encrypted_value)
select secret_id, workspace_id, 'LINEAR_API_KEY', 'v2.AAAAAAAAAAAAAAAA.QQ.AAAAAAAAAAAAAAAAAAAAAA' from scope;

set local role service_role;
set local request.jwt.claim.role = 'service_role';

create function pg_temp.configure_linear(p_label text, p_generation bigint, p_material_revision bigint,
  p_admin boolean) returns table(installation_id uuid, generation bigint)
language sql as $$
  select configured.* from scope
  cross join lateral public.configure_connector_installation(scope.workspace_id, scope.factory_id, scope.actor_id,
    'linear', pg_temp.fixture_id(40)::text, pg_temp.fixture_id(40)::text, p_generation,
    p_linear_secret_id => scope.secret_id, p_linear_material_revision => p_material_revision,
    p_linear_admin_verified => p_admin) configured
  where scope.label = p_label
$$;
create function pg_temp.publish(p_label text, p_installation_id uuid, p_generation bigint, p_team integer)
returns table(resource_id uuid, revision bigint) language sql as $$
  select mapping.* from scope
  cross join lateral public.publish_connector_resource_mapping(scope.workspace_id, scope.factory_id, scope.actor_id,
    p_installation_id, p_generation, 'team', pg_temp.fixture_id(p_team)::text, 0, true) mapping
  where scope.label = p_label
$$;
create function pg_temp.subscription(p_label text, p_resource_id uuid)
returns table(credential_ref uuid, installation_id uuid) language sql as $$
  select subscription.credential_ref, subscription.installation_id from scope
  cross join lateral public.read_connector_subscription(scope.workspace_id, scope.factory_id, p_resource_id) subscription
  where scope.label = p_label
$$;

create temp table linear_a as select * from pg_temp.configure_linear('a', 0, 1, false);
select is((select generation from linear_a), 1::bigint,
  'the first workspace configures a Linear organization without an admin key');
select throws_ok($$select * from pg_temp.configure_linear('b', 0, 1, false)$$, 'PT403', null,
  'a second workspace without a Linear admin key is refused');
select throws_ok($$
  select public.configure_connector_installation(scope.workspace_id, scope.factory_id, scope.actor_id,
    'github', '1', '1', 0, p_linear_admin_verified => true) from scope where label = 'b'
$$, '22023', null, 'the Linear admin flag is rejected for other providers');
create temp table linear_b as select * from pg_temp.configure_linear('b', 0, 1, true);
select ok((select b.installation_id <> a.installation_id and b.generation = 1 from linear_b b cross join linear_a a),
  'a second workspace with a verified Linear admin key gets its own connector row');
select throws_ok($$select * from pg_temp.configure_linear('a', 1, 1, false)$$, 'PT403', null,
  'once the organization is shared, reconfiguring any workspace needs an admin key');
select is((select generation from pg_temp.configure_linear('a', 1, 1, true)), 2::bigint,
  'reconfiguring with an admin key advances only that workspace''s generation');
select is((select generation from linear_b), 1::bigint, 'the other workspace keeps its generation');

-- Each workspace maps different teams and resolves its own key.
create temp table team_a as select * from pg_temp.publish('a', (select installation_id from linear_a), 2, 41);
create temp table team_b as select * from pg_temp.publish('b', (select installation_id from linear_b), 1, 42);
select throws_ok($$select * from pg_temp.publish('b', (select installation_id from linear_b), 1, 41)$$, 'P0002', null,
  'a team mapped in workspace A is refused in workspace B');
select results_eq($$select credential_ref, installation_id from pg_temp.subscription('a', (select resource_id from team_a))$$,
  $$select pg_temp.fixture_id(31), installation_id from linear_a$$,
  'workspace A''s team resolves workspace A''s key and installation');
select results_eq($$select credential_ref, installation_id from pg_temp.subscription('b', (select resource_id from team_b))$$,
  $$select pg_temp.fixture_id(32), installation_id from linear_b$$,
  'workspace B''s team resolves workspace B''s key and installation');

-- Rotating or disconnecting one workspace's key affects only that workspace.
reset role;
update public.workspace_secrets set encrypted_value = 'v2.BBBBBBBBBBBBBBBB.Qg.BBBBBBBBBBBBBBBBBBBBBA'
where id = pg_temp.fixture_id(31);
set local role service_role;
select is((select count(*) from pg_temp.subscription('a', (select resource_id from team_a))), 0::bigint,
  'rotating workspace A''s key fences only workspace A');
select is((select count(*) from pg_temp.subscription('b', (select resource_id from team_b))), 1::bigint,
  'workspace B keeps its subscription');
select is(public.disconnect_connector_installation(scope.workspace_id, scope.factory_id, scope.actor_id,
  installation.installation_id, 2), 3::bigint, 'workspace A disconnects')
from scope cross join linear_a installation where scope.label = 'a';
select is((select count(*) from pg_temp.subscription('b', (select resource_id from team_b))), 1::bigint,
  'disconnecting workspace A leaves workspace B connected');

reset role;
select ok(not exists (select 1 from pg_catalog.pg_indexes
    where schemaname = 'internal' and indexname = 'connector_installations_exclusive_tenant_key')
  and exists (select 1 from pg_catalog.pg_indexes
    where schemaname = 'internal' and indexname = 'connector_installations_exclusive_slack_key'),
  'only Slack keeps a cross-workspace installation key');
select ok(has_function_privilege('service_role',
    'public.configure_connector_installation(uuid,uuid,uuid,public.connector_provider,text,text,bigint,uuid,bigint,boolean)', 'execute')
  and not has_function_privilege('authenticated',
    'public.configure_connector_installation(uuid,uuid,uuid,public.connector_provider,text,text,bigint,uuid,bigint,boolean)', 'execute')
  and not has_function_privilege('anon',
    'public.configure_connector_installation(uuid,uuid,uuid,public.connector_provider,text,text,bigint,uuid,bigint,boolean)', 'execute'),
  'configuring a connector stays service-role only');
select ok(not exists (select 1 from pg_catalog.pg_proc
  where proname = 'configure_connector_installation' and pronargs = 9),
  'the old configure signature is gone');

select * from finish();
rollback;
