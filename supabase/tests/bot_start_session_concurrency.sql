-- start_bot_session under concurrency (docs/architecture/bots.md "Starting a
-- session"): a second send of the same step waits and replays, and a start
-- whose lease ends while it waits for the bot row leaves no session behind.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();

insert into auth.users(id, email) values ('b0740000-0000-4000-8000-000000000001', 'bot-start-twice@example.test');
insert into public.workspaces(id, slug, name) values
  ('b0740000-0000-4000-8000-000000000101', 'bot-start-twice', 'Bot start twice');
insert into public.workspace_members(id, workspace_id, user_id, kind, role) values
  ('b0740000-0000-4000-8000-000000000201', 'b0740000-0000-4000-8000-000000000101',
    'b0740000-0000-4000-8000-000000000001', 'human', 'owner');
insert into public.pipelines(id, workspace_id, name, is_default) values
  ('b0740000-0000-4000-8000-000000000401', 'b0740000-0000-4000-8000-000000000101', 'Race pipeline', true);
insert into public.pipeline_stages(id, pipeline_id, workspace_id, position, slug, name, prompt_template_md) values
  ('b0740000-0000-4000-8000-000000000402', 'b0740000-0000-4000-8000-000000000401',
    'b0740000-0000-4000-8000-000000000101', 1, 'plan', 'Plan', 'Plan it.');
-- Joining gave the member a default bot; this replaces it with a known id.
delete from public.bots where owner_member_id = 'b0740000-0000-4000-8000-000000000201';
insert into public.bots(id, workspace_id, owner_member_id, is_default) values
  ('b0740000-0000-4000-8000-000000000301', 'b0740000-0000-4000-8000-000000000101',
    'b0740000-0000-4000-8000-000000000201', true);
commit;
begin;

create function pg_temp.connect(p_name text) returns void language plpgsql as $$
begin
  perform extensions.dblink_connect(p_name, coalesce(nullif(current_setting('wallie.test_db_connection', true), ''),
    'host=supabase_db_wallie-dev port=5432 dbname=postgres user=supabase_admin password=postgres'));
  perform extensions.dblink_exec(p_name, format('set application_name = %L; set statement_timeout = ''15s''', p_name));
end;
$$;
select pg_temp.connect('start_first');
select pg_temp.connect('start_second');
select extensions.dblink_exec('start_first', 'set request.jwt.claim.role = ''authenticated''; '
  || 'set request.jwt.claim.sub = ''b0740000-0000-4000-8000-000000000001''; set role authenticated');
select ok((select turn_id is not null from extensions.dblink('start_first', $$select turn_id from public.post_bot_message(
  'b0740000-0000-4000-8000-000000000301', 'Start a session.', 'b0740000-0000-4000-8000-000000000302')$$)
  as result(turn_id uuid)), 'fixture: the member asks for a session');
select extensions.dblink_exec('start_first', 'reset role; set request.jwt.claim.sub = ''''; '
  || 'set request.jwt.claim.role = ''service_role''; set role service_role');
select extensions.dblink_exec('start_second', 'set request.jwt.claim.role = ''service_role''; set role service_role');
create temp table claim as
select * from extensions.dblink('start_first', 'select turn_id, attempt_id, lease_id from public.claim_bot_turn()')
  as result(turn_id uuid, attempt_id uuid, lease_id uuid);

create function pg_temp.start_sql(p_step integer) returns text language sql as $$
  select format('select public.start_bot_session(%L, %L, %L, %s, %L, ''default'', ''Raced work.'', null, null, ''codex'', ''fixture-model'')',
    turn_id, attempt_id, lease_id, p_step, internal.bot_step_uuid('wallie.bot-turn-message.v1', turn_id, p_step))
  from claim
$$;
create function pg_temp.wait_blocked(p_name text) returns boolean language plpgsql as $$
declare deadline timestamptz := clock_timestamp() + interval '5 seconds';
begin
  loop
    perform pg_stat_clear_snapshot();
    if exists(select 1 from pg_stat_activity where application_name = p_name
      and wait_event_type = 'Lock') then return true; end if;
    if clock_timestamp() >= deadline then return false; end if;
    perform pg_sleep(0.01);
  end loop;
end;
$$;

-- The same step sent twice, the first still open.
select extensions.dblink_exec('start_first', 'begin');
create temp table first_start as
select body from extensions.dblink('start_first', pg_temp.start_sql(0)) as result(body jsonb);
select is((select body->>'status' from first_start), 'started', 'the first send starts the session');
select extensions.dblink_send_query('start_second', pg_temp.start_sql(0));
select ok(pg_temp.wait_blocked('start_second'), 'the second send waits for the first');
select extensions.dblink_exec('start_first', 'commit');
select is((select body from extensions.dblink_get_result('start_second') as result(body jsonb)),
  (select body || '{"replayed":true}'::jsonb from first_start), 'and then returns the same session');
select is_empty($$select body from extensions.dblink_get_result('start_second') as result(body jsonb)$$,
  'fixture: the second connection is free again');
select is((select count(*)::integer from public.sessions
  where workspace_id = 'b0740000-0000-4000-8000-000000000101'), 1, 'one session exists');

-- The lease ends while a start, its session already created, waits for the bot row.
select extensions.dblink_exec('start_first', 'reset role; begin');
select extensions.dblink_exec('start_first', $$update public.bots set updated_at = updated_at
  where id = 'b0740000-0000-4000-8000-000000000301'$$);
select extensions.dblink_send_query('start_second', pg_temp.start_sql(1));
select ok(pg_temp.wait_blocked('start_second'), 'a start waits for the bot row');
select extensions.dblink_exec('start_first', (select format(
  'update public.bot_turns set lease_expires_at = clock_timestamp() where id = %L', turn_id) from claim));
select extensions.dblink_exec('start_first', 'commit');
select throws_ok($$select body from extensions.dblink_get_result('start_second') as result(body jsonb)$$,
  'PT409', 'Bot turn lease is no longer held.', 'the start reports the lost lease');
select is((select count(*)::integer from public.sessions
  where workspace_id = 'b0740000-0000-4000-8000-000000000101'), 1, 'and its session is rolled back');
select is((select count(*)::integer from public.bot_messages
  where bot_id = 'b0740000-0000-4000-8000-000000000301' and author <> 'user'), 1, 'with no message left either');

select extensions.dblink_disconnect('start_first');
select extensions.dblink_disconnect('start_second');
delete from public.workspaces where id = 'b0740000-0000-4000-8000-000000000101';
delete from auth.users where id = 'b0740000-0000-4000-8000-000000000001';
select * from finish();
commit;
