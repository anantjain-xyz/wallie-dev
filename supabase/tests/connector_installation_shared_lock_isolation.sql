-- Two workspaces that configured the connector for one GitHub installation:
-- a lock held on workspace A's connector row must not block workspace B from
-- reconfiguring its connector, mapping a repository or ingesting a webhook.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

-- Committed fixtures, so a second session can lock workspace A's row.
insert into auth.users(id, email) values
  ('4c131000-0000-4000-8000-0000000000a0', 'shared-connector-lock-a@example.test'),
  ('4c131000-0000-4000-8000-0000000000b0', 'shared-connector-lock-b@example.test');
insert into public.workspaces(id, name, slug) values
  ('4c131000-0000-4000-8000-0000000000a1', 'Shared connector lock A', 'shared-connector-lock-a'),
  ('4c131000-0000-4000-8000-0000000000b1', 'Shared connector lock B', 'shared-connector-lock-b');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  ('4c131000-0000-4000-8000-0000000000a2', '4c131000-0000-4000-8000-0000000000a1',
    '4c131000-0000-4000-8000-0000000000a0', 'human', 'owner'),
  ('4c131000-0000-4000-8000-0000000000b2', '4c131000-0000-4000-8000-0000000000b1',
    '4c131000-0000-4000-8000-0000000000b0', 'human', 'owner');
insert into public.github_installations(id, workspace_id, installation_id, installation_url, app_id, target_type,
  target_name, permissions) values
  ('4c131000-0000-4000-8000-0000000000a5', '4c131000-0000-4000-8000-0000000000a1', 9901310001,
    'https://github.com/settings/installations/9901310001', 1, 'Organization', 'shared-connector-lock-org', '{}'),
  ('4c131000-0000-4000-8000-0000000000b5', '4c131000-0000-4000-8000-0000000000b1', 9901310001,
    'https://github.com/settings/installations/9901310001', 1, 'Organization', 'shared-connector-lock-org', '{}');
insert into public.github_repositories(id, workspace_id, factory_id, github_installation_id, repo_id, name, full_name,
  private, html_url)
select ('4c131000-0000-4000-8000-0000000000' || suffix || '6')::uuid, factory.workspace_id, factory.id,
  ('4c131000-0000-4000-8000-0000000000' || suffix || '5')::uuid, repository.repo_id, repository.name,
  'shared-connector-lock-org/' || repository.name,
  true, 'https://github.com/shared-connector-lock-org/' || repository.name
from (values ('a', 9901310002, 'repo-a'), ('b', 9901310003, 'repo-b')) repository(suffix, repo_id, name)
join public.factories factory on factory.slug = 'default'
  and factory.workspace_id = ('4c131000-0000-4000-8000-0000000000' || suffix || '1')::uuid;
select public.configure_connector_installation(factory.workspace_id, factory.id, member.user_id, 'github',
  '9901310000', '9901310001', 0)
from public.factories factory join public.workspace_members member on member.workspace_id = factory.workspace_id
where factory.slug = 'default' and factory.workspace_id in
  ('4c131000-0000-4000-8000-0000000000a1', '4c131000-0000-4000-8000-0000000000b1');
commit;

begin;
set local role service_role;
set local request.jwt.claim.role = 'service_role';
set local lock_timeout = '2s';

create temp table b_scope as
select factory.workspace_id, factory.id as factory_id, '4c131000-0000-4000-8000-0000000000b0'::uuid as actor_id
from public.factories factory
where factory.workspace_id = '4c131000-0000-4000-8000-0000000000b1' and factory.slug = 'default';

select extensions.dblink_connect('shared_connector_lock_holder',
  coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_exec('shared_connector_lock_holder',
  'set application_name=''shared_connector_lock_holder''; set statement_timeout=''15s''');
select extensions.dblink_exec('shared_connector_lock_holder', 'begin');
select is((select generation from extensions.dblink('shared_connector_lock_holder', $q$
  select generation from internal.connector_installations
  where workspace_id = '4c131000-0000-4000-8000-0000000000a1' and provider = 'github' for update
$q$) as result(generation bigint)), 1::bigint, 'another session holds workspace A''s connector row');

select is((select configured.generation from b_scope scope
  cross join lateral public.configure_connector_installation(scope.workspace_id, scope.factory_id, scope.actor_id,
    'github', '9901310000', '9901310001', 1) configured), 2::bigint,
  'workspace B reconfigures its connector while workspace A''s row is locked');
create temp table b_resource(resource_id uuid, revision bigint);
select lives_ok($$
  insert into b_resource
  select mapping.* from b_scope scope
  cross join lateral public.list_factory_connector_resources(scope.workspace_id, scope.factory_id, scope.actor_id) inventory
  cross join lateral jsonb_array_elements(inventory->'installations') installation
  cross join lateral public.publish_connector_resource_mapping(scope.workspace_id, scope.factory_id, scope.actor_id,
    (installation->>'id')::uuid, 2, 'repository', '9901310003', 0, true) mapping
$$, 'workspace B maps a repository while workspace A''s row is locked');
select is((select revision from b_resource), 1::bigint, 'workspace B''s mapping is published');
select is((public.ingest_github_connector_work(9901310001, 9901310003, 9901310000,
    '4c131000-0000-4000-8000-0000000000c1', 'issue', 9901310100, 7, 'deleted', 'closed',
    clock_timestamp() - interval '1 minute', 9901310004, 'human'))->>'status', 'deleted',
  'a webhook for workspace B''s repository is ingested while workspace A''s row is locked');

select extensions.dblink_exec('shared_connector_lock_holder', 'rollback');
select extensions.dblink_disconnect('shared_connector_lock_holder');
select * from finish();
rollback;

begin;
delete from public.workspaces where id in ('4c131000-0000-4000-8000-0000000000a1', '4c131000-0000-4000-8000-0000000000b1');
delete from auth.users where id in ('4c131000-0000-4000-8000-0000000000a0', '4c131000-0000-4000-8000-0000000000b0');
commit;
