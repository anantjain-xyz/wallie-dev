begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();
set local "request.jwt.claim.role"='service_role';

-- Fixtures are committed so two connections can race for the last pin. A
-- workspace of its own keeps the seeded member's pins untouched.
create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('5e5c0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email) values (pg_temp.id(1), 'session-pins-race@example.test');
insert into public.workspaces(id, slug, name) values (pg_temp.id(101), 'session-pins-race', 'Session pins race');
insert into public.workspace_members(id, workspace_id, user_id, kind, role, is_active)
values (pg_temp.id(1), pg_temp.id(101), pg_temp.id(1), 'human', 'owner', true);
insert into public.pipelines(id, workspace_id, factory_id, name)
select pg_temp.id(201), pg_temp.id(101), factory.id, 'Pins race pipeline'
from public.factories factory where factory.workspace_id = pg_temp.id(101) and factory.slug = 'default';
insert into public.pipeline_stages(id, workspace_id, pipeline_id, position, slug, name, anyone_can_approve)
values (pg_temp.id(211), pg_temp.id(101), pg_temp.id(201), 1, 'plan', 'Plan', true);
insert into public.sessions(id, workspace_id, factory_id, number, title, prompt_md, pipeline_id, current_stage_id)
select pg_temp.id(300 + n), pg_temp.id(101), pipeline.factory_id, n, 'Pin race ' || n, 'p',
  pipeline.id, pg_temp.id(211)
from public.pipelines pipeline cross join generate_series(1, 51) n where pipeline.id = pg_temp.id(201);
select set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claim.sub', pg_temp.id(1)::text, true);
select count(public.set_session_pin(pg_temp.id(300 + n), true)) from generate_series(1, 49) n;
select is((select count(*) from public.session_pins where member_id = pg_temp.id(1)), 49::bigint,
  'the member is one pin below the limit');
commit;

begin;
select extensions.dblink_connect(name, coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
  'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'))
from unnest(array['pin_owner', 'pin_contender']) name;
select extensions.dblink_exec(name, format(
  'begin; set local statement_timeout = ''15s''; set local role authenticated; '
  'set local "request.jwt.claim.role" = ''authenticated''; set local "request.jwt.claim.sub" = %L',
  pg_temp.id(1)::text))
from unnest(array['pin_owner', 'pin_contender']) name;
create temp table contender(pid integer);
insert into contender select pid from extensions.dblink('pin_contender', 'select pg_backend_pid()') as t(pid integer);
select ok((select pinned from extensions.dblink('pin_owner', format(
  'select public.set_session_pin(%L, true) ->> ''pinnedAt'' is not null', pg_temp.id(350))) as t(pinned boolean)),
  'the first pin takes the last place and stays uncommitted');
select extensions.dblink_send_query('pin_contender',
  format('select public.set_session_pin(%L, true)::text', pg_temp.id(351)));
-- Continue once the second pin waits for the first one or has finished without waiting.
do $$
declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
begin
  while extensions.dblink_is_busy('pin_contender') = 1 and not exists (
    select 1 from pg_catalog.pg_stat_activity activity
    where activity.pid = (select contender.pid from contender) and activity.wait_event_type = 'Lock'
  ) loop
    if clock_timestamp() > deadline then raise exception 'The second pin neither waited nor finished'; end if;
    perform pg_sleep(0.02);
    perform pg_stat_clear_snapshot();
  end loop;
end;
$$;
select extensions.dblink_exec('pin_owner', 'commit');
create temp table contender_result as
select * from extensions.dblink_get_result('pin_contender', false) as t(result text);
select is((select count(*) from contender_result), 0::bigint, 'the second concurrent pin is refused');
select matches(extensions.dblink_error_message('pin_contender'), 'You can pin up to 50 sessions',
  'the refusal names the limit');
select count(*) from extensions.dblink_get_result('pin_contender', false) as t(result text);
select extensions.dblink_exec('pin_contender', 'commit', false);
select is((select count(*) from public.session_pins where member_id = pg_temp.id(1)), 50::bigint,
  'concurrent pins stay within the limit');
select extensions.dblink_disconnect(name) from unnest(array['pin_owner', 'pin_contender']) name;
select * from finish();
commit;

begin;
set local "request.jwt.claim.role"='service_role';
delete from public.sessions where workspace_id = pg_temp.id(101);
delete from public.workspaces where id = pg_temp.id(101);
delete from auth.users where id = pg_temp.id(1);
commit;
