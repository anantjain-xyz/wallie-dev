-- One GitHub App installation linked to two workspaces: both can configure the
-- factory connector, a repository still maps to one factory, and the owning
-- workspace can release a disabled mapping so the other workspace can claim it.
-- Slack still allows one workspace per team and app; a second workspace needs a
-- Linear admin key to share a Linear organization.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.fixture_id(slot integer) returns uuid
language sql immutable as $$
  select ('4c130000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

insert into auth.users(id, email) values
  (pg_temp.fixture_id(1), 'shared-connector-a@example.test'),
  (pg_temp.fixture_id(2), 'shared-connector-b@example.test'),
  (pg_temp.fixture_id(3), 'shared-connector-a-member@example.test');
insert into public.workspaces(id, slug, name) values
  (pg_temp.fixture_id(11), 'shared-connector-a', 'Shared connector A'),
  (pg_temp.fixture_id(12), 'shared-connector-b', 'Shared connector B');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.fixture_id(21), pg_temp.fixture_id(11), pg_temp.fixture_id(1), 'human', 'owner'),
  (pg_temp.fixture_id(22), pg_temp.fixture_id(12), pg_temp.fixture_id(2), 'human', 'owner'),
  (pg_temp.fixture_id(23), pg_temp.fixture_id(11), pg_temp.fixture_id(3), 'human', 'member');

create temp table scope as
select case factory.workspace_id when pg_temp.fixture_id(11) then 'a' else 'b' end as label,
  factory.workspace_id, factory.id as factory_id,
  case factory.workspace_id when pg_temp.fixture_id(11) then pg_temp.fixture_id(1) else pg_temp.fixture_id(2) end as actor_id
from public.factories factory
where factory.workspace_id in (pg_temp.fixture_id(11), pg_temp.fixture_id(12)) and factory.slug = 'default';
grant select on scope to service_role, authenticated;

-- Each workspace linked the same GitHub App installation (9901300001) for the
-- same organization (9901300000) and installed the same repository.
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id,
  target_type, target_name, permissions)
select case label when 'a' then pg_temp.fixture_id(31) else pg_temp.fixture_id(32) end, workspace_id, 9901300001,
  'https://github.com/settings/installations/9901300001', 9913, 'Organization', 'shared-connector-org',
  '{"contents":"read","issues":"write","pull_requests":"write"}'
from scope;
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id,
  name, full_name, private, html_url)
select case label when 'a' then pg_temp.fixture_id(33) else pg_temp.fixture_id(34) end, workspace_id, factory_id,
  case label when 'a' then pg_temp.fixture_id(31) else pg_temp.fixture_id(32) end, 9901300002,
  'shared-repo', 'shared-connector-org/shared-repo', true, 'https://github.com/shared-connector-org/shared-repo'
from scope;

set local role service_role;
set local request.jwt.claim.role = 'service_role';

create function pg_temp.configure_github(p_label text, p_generation bigint)
returns table(installation_id uuid, generation bigint) language sql as $$
  select configured.* from scope
  cross join lateral public.configure_connector_installation(scope.workspace_id, scope.factory_id, scope.actor_id,
    'github', '9901300000', '9901300001', p_generation) configured
  where scope.label = p_label
$$;
create temp table github_rows(label text primary key, installation_id uuid not null);
create function pg_temp.publish(p_label text, p_generation bigint, p_revision bigint, p_enabled boolean)
returns table(resource_id uuid, revision bigint) language sql as $$
  select mapping.* from scope join github_rows installation using (label)
  cross join lateral public.publish_connector_resource_mapping(scope.workspace_id, scope.factory_id, scope.actor_id,
    installation.installation_id, p_generation, 'repository', '9901300002', p_revision, p_enabled) mapping
  where scope.label = p_label
$$;
create function pg_temp.release(p_label text, p_resource_id uuid, p_generation bigint, p_revision bigint,
  p_actor uuid default null)
returns table(resource_id uuid, released_at timestamptz) language sql as $$
  select released.* from scope
  cross join lateral public.release_connector_resource(scope.workspace_id, scope.factory_id,
    coalesce(p_actor, scope.actor_id), p_resource_id, p_generation, p_revision) released
  where scope.label = p_label
$$;
create function pg_temp.subscriptions(p_label text, p_resource_id uuid) returns bigint language sql as $$
  select count(*) from scope
  cross join lateral public.read_connector_subscription(scope.workspace_id, scope.factory_id, p_resource_id)
  where scope.label = p_label
$$;
create function pg_temp.deliver_deleted_issue(p_delivery integer) returns jsonb language sql as $$
  select public.ingest_github_connector_work(9901300001, 9901300002, 9901300000, pg_temp.fixture_id(p_delivery),
    'issue', 9901300100 + p_delivery, p_delivery, 'deleted', 'closed', clock_timestamp() - interval '1 minute',
    9901300003, 'human')
$$;

-- Both workspaces configure the connector for the shared installation.
create temp table github_a as select * from pg_temp.configure_github('a', 0);
create temp table github_b as select * from pg_temp.configure_github('b', 0);
insert into github_rows select 'a', installation_id from github_a
  union all select 'b', installation_id from github_b;
select ok((select a.installation_id <> b.installation_id and a.generation = 1 and b.generation = 1
  from github_a a cross join github_b b),
  'two workspaces that linked one GitHub installation each configure their own connector row');
reset role;
select results_eq($$select workspace_id, legacy_credential_id from internal.connector_installations
  where (provider, external_tenant_id, external_installation_id) = ('github', '9901300000', '9901300001')
  order by workspace_id$$,
  $$values (pg_temp.fixture_id(11), pg_temp.fixture_id(31)), (pg_temp.fixture_id(12), pg_temp.fixture_id(32))$$,
  'each connector row points at its own workspace''s GitHub installation');
set local role service_role;
select throws_ok($$select * from pg_temp.configure_github('a', 0)$$, 'PT409', null,
  'a workspace still has one connector row per tenant');

reset role;
update public.github_installations set suspended = true where id = pg_temp.fixture_id(32);
set local role service_role;
select throws_ok($$select * from pg_temp.configure_github('b', 1)$$, 'P0002', 'GitHub installation is unavailable.',
  'configuring still requires the workspace''s own unsuspended GitHub installation');
reset role;
update public.github_installations set suspended = false where id = pg_temp.fixture_id(32);
set local role service_role;

-- The repository maps to one factory across both workspaces.
create temp table resource_a as select * from pg_temp.publish('a', 1, 0, true);
grant select on resource_a to authenticated;
select is((select revision from resource_a), 1::bigint, 'workspace A maps the shared repository');
select throws_ok($$select * from pg_temp.publish('b', 1, 0, true)$$, 'P0002', 'Connector resource is unavailable.',
  'workspace B cannot map a repository that workspace A has mapped');
select is((pg_temp.deliver_deleted_issue(41))->>'status', 'deleted', 'a webhook for the repository is ingested');
reset role;
select is((select resource_id from internal.github_connector_work_deliveries where delivery_id = pg_temp.fixture_id(41)),
  (select resource_id from resource_a), 'the webhook routes to workspace A''s mapping');
set local role service_role;

-- Release preconditions.
select throws_ok($$select * from pg_temp.release('a', (select resource_id from resource_a), 1, 1)$$, 'PT409',
  'Disable the mapping or disconnect the connector before releasing the resource.',
  'an enabled mapping on a connected installation cannot be released');
select is((select revision from pg_temp.publish('a', 1, 1, false)), 2::bigint, 'workspace A disables the mapping');
select throws_ok($$select * from pg_temp.publish('b', 1, 0, true)$$, 'P0002', null,
  'a disabled mapping still reserves the repository');
select throws_ok($$select * from pg_temp.release('a', (select resource_id from resource_a), 1, 1)$$, 'PT409',
  'Connector mapping changed.', 'release checks the expected mapping revision');
select throws_ok($$select * from pg_temp.release('a', (select resource_id from resource_a), 2, 2)$$, 'PT409',
  'Connector installation changed.', 'release checks the expected installation generation');
select throws_ok($$select * from pg_temp.release('a', (select resource_id from resource_a), 1, 2, pg_temp.fixture_id(3))$$,
  '42501', null, 'a workspace member who is not an owner or admin cannot release');
select throws_ok($$select * from pg_temp.release('b', (select resource_id from resource_a), 1, 2)$$, 'P0002', null,
  'another workspace cannot release the resource');

create temp table released_a as select * from pg_temp.release('a', (select resource_id from resource_a), 1, 2);
select ok((select released.resource_id = resource.resource_id and released.released_at is not null
  from released_a released cross join resource_a resource), 'workspace A releases its disabled mapping');
select throws_ok($$select * from pg_temp.release('a', (select resource_id from resource_a), 1, 2)$$, 'PT409', null,
  'a released resource cannot be released again');
select is(pg_temp.deliver_deleted_issue(42), null::jsonb, 'a late webhook for the released mapping is ignored');
select is(pg_temp.subscriptions('a', (select resource_id from resource_a)), 0::bigint,
  'a released mapping has no subscription');

-- Workspace B claims the released repository as a new row.
create temp table resource_b as select * from pg_temp.publish('b', 1, 0, true);
grant select on resource_b to authenticated;
select ok((select b.resource_id <> a.resource_id and b.revision = 1 from resource_b b cross join resource_a a),
  'workspace B claims the released repository as a new resource row');
select throws_ok($$select * from pg_temp.publish('a', 1, 0, true)$$, 'P0002', null,
  'workspace A cannot map the repository again while workspace B holds it');
select throws_ok($$select * from pg_temp.publish('a', 1, 2, true)$$, 'P0002', null,
  'workspace A cannot re-enable its released row either');
select is((pg_temp.deliver_deleted_issue(43))->>'status', 'deleted', 'a later webhook is ingested');
reset role;
select is((select resource_id from internal.github_connector_work_deliveries where delivery_id = pg_temp.fixture_id(43)),
  (select resource_id from resource_b), 'the webhook routes only to workspace B''s active row');
set local role service_role;
select results_eq($$select workspace_id, released_at is not null from public.factory_connector_resources
  where (provider, external_tenant_id, external_resource_id) = ('github', '9901300000', '9901300002')
  order by workspace_id$$,
  $$values (pg_temp.fixture_id(11), true), (pg_temp.fixture_id(12), false)$$,
  'the released row keeps its history and one active row remains');

-- Re-enabling the released row's installation does not revive it.
select is(public.disconnect_connector_installation(scope.workspace_id, scope.factory_id, scope.actor_id,
  installation.installation_id, 1), 2::bigint, 'workspace A disconnects its connector')
from scope cross join github_a installation where scope.label = 'a';
select is(pg_temp.subscriptions('b', (select resource_id from resource_b)), 1::bigint,
  'disconnecting in workspace A leaves workspace B''s subscription available');
select is((select state.status from scope cross join github_b installation
  cross join lateral public.read_connector_installation_state(scope.workspace_id, scope.factory_id, scope.actor_id,
    installation.installation_id) state where scope.label = 'b'), 'connected',
  'workspace B''s connector stays connected');
select is((select generation from pg_temp.configure_github('a', 2)), 3::bigint, 'workspace A reconnects');
select is(pg_temp.subscriptions('a', (select resource_id from resource_a)), 0::bigint,
  'reconnecting does not revive the released mapping');
select is((select jsonb_array_length(public.list_factory_connector_resources(scope.workspace_id, scope.factory_id,
  scope.actor_id)->'resources') from scope where label = 'a'), 0,
  'the factory connector list omits released rows');

-- History stays with workspace A and is visible only to its factory members.
set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
select set_config('request.jwt.claim.sub', pg_temp.fixture_id(1)::text, true);
select results_eq($$select revision, enabled from public.factory_connector_mapping_revisions
  where resource_id = (select resource_id from resource_a) order by revision$$,
  $$values (1::bigint, true), (2::bigint, false)$$,
  'workspace A''s members still read the released mapping history');
select is((select count(*) from public.factory_connector_resources where released_at is not null),
  1::bigint, 'workspace A''s members read the released resource row');
select is((select count(*) from public.factory_connector_resources where workspace_id = pg_temp.fixture_id(12)),
  0::bigint, 'workspace A''s members cannot read workspace B''s claim');
select set_config('request.jwt.claim.sub', pg_temp.fixture_id(2)::text, true);
select results_eq($$select workspace_id, released_at is null from public.factory_connector_resources$$,
  $$values (pg_temp.fixture_id(12), true)$$, 'workspace B''s members read only their own active row');
select is((select count(*) from public.factory_connector_mapping_revisions
  where resource_id = (select resource_id from resource_a)), 0::bigint,
  'workspace B''s members cannot read workspace A''s mapping history');
select throws_ok($$select * from public.release_connector_resource(pg_temp.fixture_id(12),
  (select factory_id from scope where label = 'b'), pg_temp.fixture_id(2), (select resource_id from resource_b), 1, 1)$$,
  '42501', null, 'browser callers cannot release a resource');

-- A second workspace needs a Linear admin key; Slack still allows one workspace.
reset role;
insert into public.workspace_secrets(id, workspace_id, key, encrypted_value)
select case label when 'a' then pg_temp.fixture_id(51) else pg_temp.fixture_id(52) end, workspace_id,
  'LINEAR_API_KEY', 'v2.AAAAAAAAAAAAAAAA.QQ.AAAAAAAAAAAAAAAAAAAAAA' from scope;
set local role service_role;
set local request.jwt.claim.role = 'service_role';
create function pg_temp.configure_linear(p_label text) returns table(installation_id uuid, generation bigint)
language sql as $$
  select configured.* from scope
  cross join lateral public.configure_connector_installation(scope.workspace_id, scope.factory_id, scope.actor_id,
    'linear', pg_temp.fixture_id(53)::text, pg_temp.fixture_id(53)::text, 0,
    p_linear_secret_id => case p_label when 'a' then pg_temp.fixture_id(51) else pg_temp.fixture_id(52) end,
    p_linear_material_revision => 1) configured
  where scope.label = p_label
$$;
select is((select generation from pg_temp.configure_linear('a')), 1::bigint, 'workspace A configures Linear');
select throws_ok($$select * from pg_temp.configure_linear('b')$$, 'PT403', null,
  'a second workspace cannot configure the same Linear organization without a Linear admin key');
create function pg_temp.configure_slack(p_label text) returns table(installation_id uuid, generation bigint)
language sql as $$
  select configured.* from scope
  cross join lateral public.configure_slack_connector_installation(scope.workspace_id, scope.factory_id,
    scope.actor_id, 'T99013001', 'Shared Slack', 'A99013001', 'U99013001', 0,
    'v2.AAAAAAAAAAAAAAAA.QQ.AAAAAAAAAAAAAAAAAAAAAA', array['chat:write']) configured
  where scope.label = p_label
$$;
select is((select generation from pg_temp.configure_slack('a')), 1::bigint, 'workspace A configures Slack');
select throws_ok($$select * from pg_temp.configure_slack('b')$$, 'P0002',
  'Slack connector installation is unavailable.',
  'a second workspace still cannot configure the same Slack team and app');
reset role;
select throws_ok($$insert into internal.connector_installations(workspace_id, provider, external_tenant_id,
    external_installation_id, generation, legacy_credential_id)
  values (pg_temp.fixture_id(12), 'slack', 'T99013001', 'A99013001', 1, pg_temp.fixture_id(54))$$, '23505', null,
  'the database still keeps one Slack installation row per team and app');

-- Grants and RLS are unchanged; the release RPC is service-role only.
select ok(has_function_privilege('service_role', 'public.release_connector_resource(uuid,uuid,uuid,uuid,bigint,bigint)', 'execute')
  and not has_function_privilege('authenticated', 'public.release_connector_resource(uuid,uuid,uuid,uuid,bigint,bigint)', 'execute')
  and not has_function_privilege('anon', 'public.release_connector_resource(uuid,uuid,uuid,uuid,bigint,bigint)', 'execute'),
  'only the service role can release a connector resource');
select ok(has_table_privilege('authenticated', 'public.factory_connector_resources', 'select')
  and not has_table_privilege('authenticated', 'public.factory_connector_resources', 'insert,update,delete')
  and not has_table_privilege('anon', 'public.factory_connector_resources', 'select')
  and not has_table_privilege('authenticated', 'internal.connector_installations', 'select')
  and not has_table_privilege('service_role', 'internal.connector_installations', 'select'),
  'table grants are unchanged');
select ok((select bool_and(relrowsecurity) from pg_catalog.pg_class
  where oid in ('public.factory_connector_resources'::regclass, 'internal.connector_installations'::regclass)),
  'row-level security stays on for resources and installations');
select is((select string_agg(policyname::text, ',') from pg_catalog.pg_policies
  where schemaname = 'public' and tablename = 'factory_connector_resources'),
  'factory_connector_resources_read', 'resources keep their single factory-scoped read policy');
select is((select count(*) from pg_catalog.pg_policies
  where schemaname = 'internal' and tablename = 'connector_installations'), 0::bigint,
  'installations have no policies');

select * from finish();
rollback;
