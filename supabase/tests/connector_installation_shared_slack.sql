-- Two Wallie workspaces that installed the Slack app into one Slack team: the
-- first installs as before, a second needs a verified Slack admin or owner, each
-- keeps its own token, events reach the one workspace that maps the channel,
-- and Slack's uninstall and token revocation reach every matching row.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.fixture_id(slot integer) returns uuid
language sql immutable as $$
  select ('4c133000-0000-4000-8000-' || lpad(slot::text, 12, '0'))::uuid
$$;

insert into auth.users(id, email) values
  (pg_temp.fixture_id(1), 'shared-slack-a@example.test'),
  (pg_temp.fixture_id(2), 'shared-slack-b@example.test');
insert into public.workspaces(id, slug, name) values
  (pg_temp.fixture_id(11), 'shared-slack-a', 'Shared Slack A'),
  (pg_temp.fixture_id(12), 'shared-slack-b', 'Shared Slack B');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  (pg_temp.fixture_id(21), pg_temp.fixture_id(11), pg_temp.fixture_id(1), 'human', 'owner'),
  (pg_temp.fixture_id(22), pg_temp.fixture_id(12), pg_temp.fixture_id(2), 'human', 'owner');

create temp table scope as
select case factory.workspace_id when pg_temp.fixture_id(11) then 'a' else 'b' end as label,
  factory.workspace_id, factory.id as factory_id,
  case factory.workspace_id when pg_temp.fixture_id(11) then pg_temp.fixture_id(1) else pg_temp.fixture_id(2) end as actor_id
from public.factories factory
where factory.workspace_id in (pg_temp.fixture_id(11), pg_temp.fixture_id(12)) and factory.slug = 'default';
grant select on scope to service_role;

set local role service_role;
set local request.jwt.claim.role = 'service_role';

create function pg_temp.configure_slack(p_label text, p_admin boolean, p_bot text)
returns table(installation_id uuid, generation bigint) language sql as $$
  select configured.* from scope
  cross join lateral public.configure_slack_connector_installation(scope.workspace_id, scope.factory_id,
    scope.actor_id, 'T99013301', 'Shared Slack', 'A99013301', p_bot, 0,
    'v2.AAAAAAAAAAAAAAAA.QQ.AAAAAAAAAAAAAAAAAAAAAA', array['chat:write', 'users:read'],
    p_slack_admin_verified => p_admin) configured
  where scope.label = p_label
$$;
create temp table slack_rows(label text primary key, installation_id uuid, generation bigint);
create function pg_temp.publish(p_label text, p_channel text)
returns table(resource_id uuid, revision bigint) language sql as $$
  select mapping.* from scope join slack_rows installation using (label)
  cross join lateral public.publish_connector_resource_mapping(scope.workspace_id, scope.factory_id, scope.actor_id,
    installation.installation_id, installation.generation, 'channel', p_channel, 0, true) mapping
  where scope.label = p_label
$$;
create function pg_temp.subscriptions(p_label text, p_resource_id uuid) returns bigint language sql as $$
  select count(*) from scope
  cross join lateral public.read_connector_subscription(scope.workspace_id, scope.factory_id, p_resource_id)
  where scope.label = p_label
$$;
create function pg_temp.deleted_event(p_event text, p_channel text) returns text language sql as $$
  select public.enqueue_slack_connector_event('T99013301', 'A99013301', p_channel, p_event, 'deleted',
    '1700000000.000100', '1700000001.000100')
$$;

insert into slack_rows select 'a', * from pg_temp.configure_slack('a', false, 'U99013301');
select is((select generation from slack_rows where label = 'a'), 1::bigint,
  'the first workspace installs Slack without an admin proof');
select throws_ok($$select * from pg_temp.configure_slack('b', false, 'U99013302')$$, 'PT403', null,
  'a second workspace without a verified Slack admin or owner is refused');
insert into slack_rows select 'b', * from pg_temp.configure_slack('b', true, 'U99013302');
select ok((select count(distinct installation_id) = 2 from slack_rows),
  'a second workspace with a verified Slack admin gets its own connector row');
reset role;
select is((select count(distinct credential.credential_id) from internal.slack_connector_credentials credential
  join slack_rows installation using (installation_id) where credential.encrypted_token is not null), 2::bigint,
  'each workspace stores its own encrypted token');
set local role service_role;

-- A channel maps to one workspace; events route to that workspace only.
create temp table channel_a as select * from pg_temp.publish('a', 'C99013301');
create temp table channel_b as select * from pg_temp.publish('b', 'C99013302');
select throws_ok($$select * from pg_temp.publish('b', 'C99013301')$$, 'P0002', null,
  'a channel mapped in workspace A is refused in workspace B');
select is(pg_temp.deleted_event('Ev99013301', 'C99013301'), 'queued', 'an event for workspace A''s channel is queued');
select is(pg_temp.deleted_event('Ev99013302', 'C99013302'), 'queued', 'an event for workspace B''s channel is queued');
reset role;
select results_eq($$select receipt.event_id, receipt.workspace_id, receipt.installation_id = installation.installation_id
  from internal.slack_connector_event_receipts receipt
  join slack_rows installation on installation.label = case receipt.workspace_id
    when pg_temp.fixture_id(11) then 'a' else 'b' end
  where receipt.event_id in ('Ev99013301', 'Ev99013302') order by receipt.event_id$$,
  $$values ('Ev99013301'::text, pg_temp.fixture_id(11), true), ('Ev99013302'::text, pg_temp.fixture_id(12), true)$$,
  'each event resolves the one mapped channel and that workspace''s own installation');
set local role service_role;

-- Slack lifecycle events reach every matching row.
select throws_ok($$select public.revoke_slack_connector_installations('T99013301', 'A99013301', array['bad'])$$,
  '22023', null, 'revocation validates bot user IDs');
select is(public.revoke_slack_connector_installations('T99013301', 'A99013301', array['U99013399']), 0,
  'revoking an unknown bot token changes nothing');
select is(public.revoke_slack_connector_installations('T99013301', 'A99013301', array['U99013301']), 1,
  'tokens_revoked disconnects the rows that use the revoked bot token');
select is(pg_temp.subscriptions('a', (select resource_id from channel_a)), 0::bigint,
  'workspace A loses its subscription');
select is(pg_temp.subscriptions('b', (select resource_id from channel_b)), 1::bigint,
  'workspace B keeps its subscription when its token was not revoked');
select is(public.revoke_slack_connector_installations('T99013301', 'A99013301'), 1,
  'app_uninstalled disconnects every remaining row for the team and app');
select is(pg_temp.subscriptions('b', (select resource_id from channel_b)), 0::bigint,
  'workspace B loses its subscription after the uninstall');
select is(public.revoke_slack_connector_installations('T99013301', 'A99013301'), 0,
  'a repeated uninstall is a no-op');
reset role;
select ok((select bool_and(installation.disconnected_at is not null and installation.legacy_credential_id is null
    and installation.generation = 2 and credential.encrypted_token is null and credential.credential_id is null)
  from internal.connector_installations installation
  join internal.slack_connector_credentials credential on credential.installation_id = installation.id
  where installation.id in (select installation_id from slack_rows)),
  'revocation clears each token, removes the credential pointer and advances the generation');
select is((select count(*) from public.factory_connector_resources
  where id in ((select resource_id from channel_a), (select resource_id from channel_b))), 2::bigint,
  'revocation keeps mappings and their history');

-- Slack retries events. A revocation sent before a reconnect must not clear the new token.
create temp table uninstall_sent as select clock_timestamp() as sent_at;
grant select on uninstall_sent to service_role;
set local role service_role;
select is((select configured.generation from scope
  cross join lateral public.configure_slack_connector_installation(scope.workspace_id, scope.factory_id,
    scope.actor_id, 'T99013301', 'Shared Slack', 'A99013301', 'U99013301', 2,
    'v2.BBBBBBBBBBBBBBBB.QQ.BBBBBBBBBBBBBBBBBBBBBB', array['chat:write', 'users:read'],
    p_slack_admin_verified => true) configured
  where scope.label = 'a'), 3::bigint, 'workspace A reconnects Slack after the uninstall');
select is(public.revoke_slack_connector_installations('T99013301', 'A99013301', null,
    (select sent_at from uninstall_sent)), 0,
  'a retried uninstall sent before the reconnect leaves the new token alone');
select is(public.revoke_slack_connector_installations('T99013301', 'A99013301', array['U99013301'],
    (select sent_at from uninstall_sent)), 0,
  'a retried token revocation sent before the reconnect leaves the new token alone');
reset role;
select ok((select installation.disconnected_at is null and credential.encrypted_token is not null
  from internal.connector_installations installation
  join internal.slack_connector_credentials credential on credential.installation_id = installation.id
  where installation.id = (select installation_id from slack_rows where label = 'a')),
  'the reconnected installation keeps its token');
set local role service_role;
select is(public.revoke_slack_connector_installations('T99013301', 'A99013301', null, clock_timestamp()), 1,
  'an uninstall sent after the reconnect still disconnects it');
reset role;

select ok(has_function_privilege('service_role', 'public.revoke_slack_connector_installations(text,text,text[],timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'public.revoke_slack_connector_installations(text,text,text[],timestamptz)', 'execute')
  and not has_function_privilege('anon', 'public.revoke_slack_connector_installations(text,text,text[],timestamptz)', 'execute')
  and has_function_privilege('service_role',
    'public.configure_slack_connector_installation(uuid,uuid,uuid,text,text,text,text,bigint,text,text[],boolean)', 'execute')
  and not has_function_privilege('authenticated',
    'public.configure_slack_connector_installation(uuid,uuid,uuid,text,text,text,text,bigint,text,text[],boolean)', 'execute'),
  'Slack installation and revocation stay service-role only');
select ok(not exists (select 1 from pg_catalog.pg_proc
  where proname = 'configure_slack_connector_installation' and pronargs = 10),
  'the old Slack configure signature is gone');

select * from finish();
rollback;
