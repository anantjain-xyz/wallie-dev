begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();
set local request.jwt.claim.role = 'service_role';

insert into auth.users(id, email) values
  ('55b00000-0000-4000-8000-000000000001', 'member-removal-owner@example.test'),
  ('55b00000-0000-4000-8000-000000000002', 'member-removal-creator@example.test');
insert into public.workspaces(id, name, slug)
values ('55b00000-0001-4000-8000-000000000001', 'Member removal lock ordering', 'member-removal-locks');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  ('55b00000-0002-4000-8000-000000000001', '55b00000-0001-4000-8000-000000000001',
    '55b00000-0000-4000-8000-000000000001', 'human', 'owner'),
  ('55b00000-0002-4000-8000-000000000002', '55b00000-0001-4000-8000-000000000001',
    '55b00000-0000-4000-8000-000000000002', 'human', 'member');
insert into public.pipelines(id, workspace_id, name, is_default)
values ('55b00000-0003-4000-8000-000000000001', '55b00000-0001-4000-8000-000000000001', 'Default', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, approver_member_ids)
values ('55b00000-0004-4000-8000-000000000001', '55b00000-0003-4000-8000-000000000001',
  '55b00000-0001-4000-8000-000000000001', 1, 'plan', 'Plan', array['55b00000-0002-4000-8000-000000000002']::uuid[]);
commit;

create function pg_temp.wait_until_blocked(p_application text) returns boolean language plpgsql as $$
declare deadline timestamptz := clock_timestamp() + interval '8 seconds';
begin
  while not exists (select 1 from pg_stat_activity waiter
    where waiter.datname = current_database() and waiter.application_name = p_application
      and cardinality(pg_blocking_pids(waiter.pid)) > 0) loop
    if clock_timestamp() >= deadline then return false; end if;
    perform pg_sleep(0.02);
  end loop;
  return true;
end;
$$;
-- Returns the reply, or the error that the connection received.
create function pg_temp.reply_of(p_connection text) returns text language plpgsql as $$
declare reply text;
begin
  select result.value into reply from extensions.dblink_get_result(p_connection, false) result(value text);
  reply := coalesce(reply, extensions.dblink_error_message(p_connection));
  perform * from extensions.dblink_get_result(p_connection, false) result(value text);
  return reply;
end;
$$;

select extensions.dblink_connect(name, coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'))
from unnest(array['removal_blocker', 'removal_admin', 'removal_creator']) connection(name);
select extensions.dblink_exec(name, format(
  'set application_name = %L; set statement_timeout = ''15s''; set request.jwt.claim.role = ''service_role''', name))
from unnest(array['removal_blocker', 'removal_admin', 'removal_creator']) connection(name);

-- A pipeline edit makes the removal wait first and the member's own session
-- creation second. Creation then holds the member row that the removal needs.
select extensions.dblink_exec('removal_blocker', 'begin');
select count(*) from extensions.dblink('removal_blocker', $sql$
  select id from public.pipelines where workspace_id = '55b00000-0001-4000-8000-000000000001' for update
$sql$) edited(id uuid);
select extensions.dblink_send_query('removal_admin', $sql$
  select id::text from public.remove_workspace_member(
    '55b00000-0002-4000-8000-000000000002', '55b00000-0001-4000-8000-000000000001')
$sql$);
select ok(pg_temp.wait_until_blocked('removal_admin'), 'removal waits for the pipeline edit');
select extensions.dblink_send_query('removal_creator', $sql$
  select session_number::text from public.create_session_command_once(
    '55b00000-0001-4000-8000-000000000001', '55b00000-0002-4000-8000-000000000002',
    '55b00000-0005-4000-8000-000000000001', repeat('a', 64), null, 'Created during removal', 'Prompt',
    'codex', 'gpt-5.5', '{}')
$sql$);
select ok(pg_temp.wait_until_blocked('removal_creator'), 'session creation waits for the pipeline edit');
select extensions.dblink_exec('removal_blocker', 'commit');
select is(pg_temp.reply_of('removal_admin'), '55b00000-0002-4000-8000-000000000002', 'the removal completes');
select is(pg_temp.reply_of('removal_creator'), '1', 'the session that the member started first is created');
select ok(not member.is_active and not (member.id = any(stage.approver_member_ids)),
  'the member is inactive and no longer an approver')
from public.workspace_members member cross join public.pipeline_stages stage
where member.id = '55b00000-0002-4000-8000-000000000002' and stage.id = '55b00000-0004-4000-8000-000000000001';

-- Factory settings lock the factory before a pipeline, which is the reverse of
-- the removal and its suspension audit.
update public.workspace_members set is_active = true where id = '55b00000-0002-4000-8000-000000000002';
select extensions.dblink_exec('removal_blocker', 'begin');
select count(*) from extensions.dblink('removal_blocker', $sql$
  select id from public.factories where workspace_id = '55b00000-0001-4000-8000-000000000001' for update
$sql$) locked(id uuid);
select extensions.dblink_send_query('removal_admin', $sql$
  select id::text from public.remove_workspace_member(
    '55b00000-0002-4000-8000-000000000002', '55b00000-0001-4000-8000-000000000001')
$sql$);
select pg_sleep(0.3);
select is((select count(*) from extensions.dblink('removal_blocker', $sql$
  select id from public.pipelines where workspace_id = '55b00000-0001-4000-8000-000000000001' for share
$sql$) locked(id uuid)), 1::bigint, 'a factory command reaches the pipeline while a removal is pending');
select extensions.dblink_exec('removal_blocker', 'commit');
select is(pg_temp.reply_of('removal_admin'), '55b00000-0002-4000-8000-000000000002',
  'the removal completes after the factory command');

-- A lock that outlasts the retries delays the removal and does not fail it.
update public.workspace_members set is_active = true where id = '55b00000-0002-4000-8000-000000000002';
select extensions.dblink_exec('removal_blocker', 'begin');
select count(*) from extensions.dblink('removal_blocker', $sql$
  select id from public.workspace_members where id = '55b00000-0002-4000-8000-000000000002' for share
$sql$) locked(id uuid);
select extensions.dblink_send_query('removal_admin', $sql$
  select id::text from public.remove_workspace_member(
    '55b00000-0002-4000-8000-000000000002', '55b00000-0001-4000-8000-000000000001')
$sql$);
select ok(pg_temp.wait_until_blocked('removal_admin'), 'the removal waits in line for a long member lock');
select extensions.dblink_exec('removal_blocker', 'commit');
select is(pg_temp.reply_of('removal_admin'), '55b00000-0002-4000-8000-000000000002',
  'the removal completes after the long lock');

select extensions.dblink_disconnect(name)
from unnest(array['removal_blocker', 'removal_admin', 'removal_creator']) connection(name);

begin;
set local request.jwt.claim.role = 'service_role';
delete from public.workspaces where id = '55b00000-0001-4000-8000-000000000001';
delete from auth.users where id in ('55b00000-0000-4000-8000-000000000001', '55b00000-0000-4000-8000-000000000002');
select * from finish();
commit;
