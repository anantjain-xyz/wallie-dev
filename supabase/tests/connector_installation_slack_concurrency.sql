-- A Slack revocation event that waits on a reauthorization must judge the token
-- stored by that reauthorization, not the one visible when the event arrived.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();

insert into auth.users(id, email) values ('4c133100-0000-4000-8000-000000000001', 'slack-late-revocation@example.test');
insert into public.workspaces(id, slug, name) values
  ('4c133100-0000-4000-8000-000000000011', 'slack-late-revocation', 'Slack late revocation');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  ('4c133100-0000-4000-8000-000000000021', '4c133100-0000-4000-8000-000000000011',
    '4c133100-0000-4000-8000-000000000001', 'human', 'owner');
create temp table slack_race_scope as
select factory.workspace_id, factory.id as factory_id, '4c133100-0000-4000-8000-000000000001'::uuid as user_id
from public.factories factory
where factory.workspace_id = '4c133100-0000-4000-8000-000000000011' and factory.slug = 'default';
create function pg_temp.reauthorize_sql(p_expected_generation bigint, p_token text) returns text language sql as $$
  select format('select generation from public.configure_slack_connector_installation(%L,%L,%L,%L,%L,%L,%L,%s,%L,%L::text[])',
    workspace_id, factory_id, user_id, 'T99013311', 'Slack late revocation', 'A99013311', 'U99013311',
    p_expected_generation, p_token, '{chat:write}') from slack_race_scope
$$;
create function pg_temp.live_installation() returns jsonb language sql as $$
  select jsonb_build_object('generation', installation.generation, 'connected', installation.disconnected_at is null,
    'token', credential.encrypted_token)
  from slack_race_scope scope
  join internal.connector_installations installation on installation.workspace_id = scope.workspace_id
  join internal.slack_connector_credentials credential on credential.installation_id = installation.id
$$;
create function pg_temp.wait_slack_lock(target_application text) returns void language plpgsql as $$
declare deadline timestamptz := clock_timestamp() + interval '5 seconds';
begin
  while not exists (select 1 from pg_catalog.pg_stat_activity
    where application_name = target_application and wait_event_type = 'Lock') loop
    if clock_timestamp() > deadline then raise exception 'Expected lock boundary not reached by %', target_application; end if;
    perform pg_catalog.pg_stat_clear_snapshot();
    perform pg_catalog.pg_sleep(0.01);
  end loop;
end;
$$;
commit;

begin;
select extensions.dblink_connect('slack_oauth', coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_connect('slack_webhook', coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
select extensions.dblink_exec('slack_oauth', 'set application_name=''slack_oauth''; set statement_timeout=''15s'';
  set request.jwt.claim.role=''service_role''');
select extensions.dblink_exec('slack_webhook', 'set application_name=''slack_webhook''; set statement_timeout=''15s'';
  set request.jwt.claim.role=''service_role''');

select is((select generation from extensions.dblink('slack_oauth',
  pg_temp.reauthorize_sql(0, 'v2.AAAAAAAAAAAAAAAA.QQ.AAAAAAAAAAAAAAAAAAAAAA')) as result(generation bigint)), 1::bigint,
  'the workspace connects Slack');

-- For an uninstall and for a token revocation: Slack sends the event for the
-- stored token, and the owner's reauthorization is still uncommitted when it arrives.
create function pg_temp.race_revocation(p_expected_generation bigint, p_token text, p_bots text) returns setof text
language plpgsql as $$
declare
  event_time timestamptz := clock_timestamp();
  revoked integer;
begin
  perform pg_catalog.pg_sleep(0.01);
  perform extensions.dblink_exec('slack_oauth', 'begin');
  perform * from extensions.dblink('slack_oauth', pg_temp.reauthorize_sql(p_expected_generation, p_token))
    as result(generation bigint);
  perform extensions.dblink_send_query('slack_webhook', format(
    'select public.revoke_slack_connector_installations(%L,%L,%L::text[],%L::timestamptz)',
    'T99013311', 'A99013311', p_bots, event_time));
  perform pg_temp.wait_slack_lock('slack_webhook');
  perform extensions.dblink_exec('slack_oauth', 'commit');
  select result.count into revoked from extensions.dblink_get_result('slack_webhook') as result(count integer);
  perform * from extensions.dblink_get_result('slack_webhook') as result(count integer);
  return next is(revoked, 0, 'an event older than the committed token revokes nothing');
  return next is(pg_temp.live_installation(),
    jsonb_build_object('generation', p_expected_generation + 1, 'connected', true, 'token', p_token),
    'the reauthorized installation stays connected with its new token');
end;
$$;
select * from pg_temp.race_revocation(1, 'v2.BBBBBBBBBBBBBBBB.QQ.AAAAAAAAAAAAAAAAAAAAAA', null);
select * from pg_temp.race_revocation((pg_temp.live_installation()->>'generation')::bigint,
  'v2.CCCCCCCCCCCCCCCC.QQ.AAAAAAAAAAAAAAAAAAAAAA', '{U99013311}');
select is((select count from extensions.dblink('slack_webhook', format(
  'select public.revoke_slack_connector_installations(%L,%L,%L::text[],%L::timestamptz)',
  'T99013311', 'A99013311', '{U99013311}', clock_timestamp())) as result(count integer)), 1,
  'an event sent after the reauthorization still disconnects it');

select extensions.dblink_disconnect('slack_oauth');
select extensions.dblink_disconnect('slack_webhook');
select * from finish();
commit;

begin;
delete from public.workspaces where id = '4c133100-0000-4000-8000-000000000011';
delete from auth.users where id = '4c133100-0000-4000-8000-000000000001';
commit;
